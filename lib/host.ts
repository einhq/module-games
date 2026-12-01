/**
 * Running hosted games, for the service that runs a module's: `GameServers` does all that is not
 * the engine, and a `ServerEngine` runs each game. A module whose games play against a server
 * (`transport: 'server'`) gives an engine of its own, which runs a dedicated server, in a worker so
 * a slow frame never holds up EiN (`startWasmServer` runs one built with Emscripten); games' own service runs every relayed game (`transport:
 * 'relay'`) with `relayEngine`, which runs no game and passes each player's datagrams to the others.
 *
 * `GameServers` keeps a servers folder in each game of its modules that can be hosted
 * (`gameServers`), a folder or a file, open to every account, and watches them: the games are those
 * the module's list command answers, asked again when anything in the module's folder but a hosted
 * game changes. A game whose `server.json` says `starting` is started, one with
 * a stop request (`serverStop`) or whose folder has gone is stopped, one nobody has played for five
 * minutes is stopped, and one that failed stays listed a minute with why before its folder goes. It
 * makes each running game's socket node and listens on it: whoever connects sits down at an address
 * of the game's (`playerAddress`), which their seat's name keeps while the game runs, so a player who
 * comes back (a page reloaded) is the same player to the game. Every frame a player sends goes to the
 * engine with their address; every frame the engine sends for an address goes to that player. It runs
 * as the administrator, who owns each socket and so listens on it. A module's folder in `SERVICES`
 * says the service runs its games.
 */
import { type Command, isSocketListener, shq, type SocketConnection, type SocketListener, type SocketPeer, type UserAttrs } from '@ein/client';
import { USERS_PATH } from '@ein/paths';
import type { ServerInfo, ServerPlayer } from './api.ts';
import {
  addressNumber,
  addressText,
  BROADCAST_ADDRESS,
  controlFrame,
  MAX_DATAGRAM,
  playerAddress,
  RELAY_HEADER,
  relayAddress,
  type RelayPeer,
  setRelayAddress,
} from './net.ts';
import type { GameModule } from './api.ts';
import { readModules } from './catalog.ts';
import { gameName, GAMES_ROOT, SERVERS_ROOT } from './api.ts';
import {
  type GamePlace,
  gamePlaces,
  messageOf,
  moduleService,
  readServer,
  serverPath,
  SERVERS_FOLDER,
  serverSocket,
  serverStop,
  SERVICES,
  SHARED_FOLDER_MODE,
  writeServer,
} from './servers.ts';

/** Someone in a game as its engine sees them: by the address they play from, which `GameServers` turns into their seat. */
type HostedPlayer = Omit<ServerPlayer, 'seat'> & { address: string };

/** What a running game has of the service that runs it. */
export type ServerIo = {
  /** A framed datagram for the player at `ip`; dropped when nobody plays there, as the network drops it. */
  send(ip: number, framed: Uint8Array): void;
  /** A line for the service's log. */
  log(line: string): void;
  /** Who plays now and on which map, each player by the address they play from; said every few seconds, written into `server.json` when it changed. */
  status(map: string, players: HostedPlayer[]): void;
  /** The game ended by itself: quit, or failed with `error`. */
  ended(error?: string): void;
};

/** A game running, as its engine gives it. */
export type HostedGame = {
  /** A frame the player at `ip` sent, as it came: the engine's to keep and to change. */
  deliver(ip: number, framed: Uint8Array): void;
  /**
   * The player of seat `seat` sat down at `ip`, before anything they send is delivered. Answers why
   * they may not play, when they may not, and the service then closes their link.
   */
  seated?(ip: number, seat: string): string | undefined;
  /** The player at `ip` left: their link closed. */
  left?(ip: number): void;
  stop(): void;
};

/** Starts the game `info` asks for; resolves once it runs, rejects with why it did not start. */
export type ServerEngine = { start(info: ServerInfo, io: ServerIo): Promise<HostedGame> };

/** A game nobody has played in this long stops. */
const EMPTY_MS = 5 * 60_000;

/** A game that failed stays listed this long, with why, before its folder goes. */
const FAILED_MS = 60_000;

/** How long an engine may take to load its game and start. */
const START_MS = 120_000;

/** How often the service looks over the games even when nothing in their folders changed: for games left empty. */
const SCAN_MS = 2_000;

/** How often the service asks again which modules it runs the games of, when it is given a way to ask. */
const MODULES_MS = 30_000;

/** How much of a player's link is read at once: a whole frame of either transport, so each read is one datagram. */
const CHUNK = RELAY_HEADER + MAX_DATAGRAM;

/** Who may connect to a game's socket: every account, which the service, its owner, listens for. */
const SOCKET_MODE = 0o666;

/** A seat being played from: its name, its address in the game, and the link its player plays over. */
type Seat = { name: string; ip: number; connection: SocketConnection };

/**
 * A game the service runs: its module and the servers folder of the game it is of, its engine's game
 * once it runs, the listener on its socket, the seats played from now by address, the address each seat's
 * name has had, when someone last played, and the last write of its `server.json`, which the next
 * waits for.
 */
type Running = {
  id: string;
  module: string;
  servers: string;
  info: ServerInfo;
  hosted?: HostedGame;
  started: boolean;
  listener?: SocketListener;
  seats: Map<number, Seat>;
  addresses: Map<string, number>;
  nextSeat: number;
  playedAt: number;
  writing: Promise<void>;
};

/**
 * A module whose games the service runs: its drop-in, its games that can be hosted as its list
 * command last answered (none, to be listed again, when something in its folder changed since), and
 * what tells of changes there.
 */
type Watched = { module: GameModule; places?: GamePlace[]; subscription?: { unsubscribe(): Promise<void> } };

/**
 * Runs the games hosted in the servers folders of `modules`' games with `engine`. `modules` is the
 * modules' names, or a function that answers them, asked again every half minute: a module that comes
 * has its games' servers folders made, one that goes has its games stopped. Where each module's games
 * are is its drop-in's `folder`.
 */
export class GameServers {
  readonly #games = new Map<string, Running>();
  /** Account names by uid, for naming the seats their connections play from. */
  readonly #names = new Map<number, string>();
  /** When each game this service saw fail failed, by id. */
  readonly #failedAt = new Map<string, number>();
  readonly #listModules?: () => Promise<string[]>;
  /** The modules whose games it runs, by name. */
  readonly #folders = new Map<string, Watched>();
  /** Servers folders that could not be made, said once. */
  readonly #unmade = new Set<string>();
  #modules = new Set<string>();
  #modulesAt = 0;
  #scanning?: Promise<void>;
  #again = false;
  #stopped = false;

  constructor(private readonly cmd: Command, modules: string[] | (() => Promise<string[]>), private readonly engine: ServerEngine) {
    if (typeof modules === 'function') this.#listModules = modules;
    else this.#modules = new Set(modules);
  }

  /** Run until `stopped`, then stop every game and say no more that it runs its modules' games. */
  async run(stopped: Promise<void>): Promise<void> {
    await this.#prepare();
    const timer = setInterval(() => this.#schedule(), SCAN_MS);
    this.#schedule();
    await stopped;
    this.#stopped = true;
    clearInterval(timer);
    await this.#scanning;
    for (const running of [...this.#games.values()]) await this.#stop(running);
    for (const module of this.#modules) await this.#forget(module);
  }

  async #log(line: string): Promise<void> {
    await this.cmd.writeLn(`${this.cmd.name}: ${line}`).catch(() => undefined);
  }

  /** The services folder, the hosted games' folder, and each module's games' servers folders. */
  async #prepare(): Promise<void> {
    for (const folder of [SERVICES, SERVERS_ROOT]) {
      if (await this.cmd.sys.vfs.exists(this.cmd.access, folder)) continue;
      const made = await this.cmd.execute(`mkdir -p ${shq(folder)}`);
      if (made.code !== 0) throw new Error(`${folder} not made: ${made.stderr.trim()}`);
    }
    if (this.#listModules) await this.#refreshModules();
    else {
      for (const module of [...this.#modules]) {
        try {
          await this.#prepareModule(module);
        } catch (error) {
          this.#modules.delete(module);
          await this.#log(`does not run the games of ${module}: ${messageOf(error)}`);
        }
      }
    }
  }

  /**
   * A module's games' servers folders, each open to every account and empty, since no game outlives
   * the service; told of what changes among the games; and its folder in `SERVICES`, which says the
   * service runs its games.
   */
  async #prepareModule(module: string): Promise<void> {
    const vfs = this.cmd.sys.vfs;
    const found = (await readModules(this.cmd)).modules.find((each) => each.name === module);
    if (!found) throw new Error(`${module} has no drop-in in /etc/games.d`);
    const places = await gamePlaces(this.cmd, found);
    for (const game of places) {
      if (!(await this.#servers(game))) continue;
      await vfs.update(this.cmd.access, game.servers, { props: { mode: SHARED_FOLDER_MODE } });
      for (const child of await vfs.children(this.cmd.access, game.servers)) await this.#remove(serverPath(game.servers, child.name));
    }
    const watched: Watched = { module: found, places };
    // A game added, changed or gone is listed again; a hosted game's comings and goings are only looked over.
    const subscription = await vfs.subscribe?.(() => this.cmd.access, (event) => {
      if (!event.path.split('/').includes(SERVERS_FOLDER)) watched.places = undefined;
      this.#schedule();
    }, { pathPrefix: GAMES_ROOT });
    if (subscription) watched.subscription = subscription;
    this.#folders.set(module, watched);
    if (!(await vfs.exists(this.cmd.access, moduleService(module)))) await vfs.create(this.cmd.access, 'directory', SERVICES, module, { props: { mode: 0o755 } });
  }

  /** The service no longer runs `module`'s games: nothing more is heard of its folder, and its folder in `SERVICES` goes. */
  async #forget(module: string): Promise<void> {
    await this.#folders.get(module)?.subscription?.unsubscribe();
    this.#folders.delete(module);
    await this.#remove(moduleService(module));
  }

  /**
   * The servers folder of `game`, made when it is not there, as for a game added since: its folder
   * in `SERVERS_ROOT`, open to every account, and the softlink in the game that leads to it, made as
   * the administrator so a share link to the game reaches the sockets in it. Answers whether it is there.
   */
  async #servers(game: GamePlace): Promise<boolean> {
    const vfs = this.cmd.sys.vfs;
    if (await vfs.exists(this.cmd.access, game.servers).catch(() => false)) return true;
    try {
      const name = gameName(game.path);
      if (!name) throw new Error(`${game.path} is no game in ${GAMES_ROOT}`);
      await vfs.ensure(this.cmd.access, 'directory', SERVERS_ROOT, name, { props: { mode: SHARED_FOLDER_MODE } });
      if (!(await vfs.exists(this.cmd.access, game.servers, { follow: false }).catch(() => false))) {
        await vfs.create(this.cmd.access, 'softlink', game.path, SERVERS_FOLDER, { props: { mode: 0o777, softlink: `${SERVERS_ROOT}/${name}` } });
      }
      this.#unmade.delete(game.servers);
      return true;
    } catch (error) {
      if (!this.#unmade.has(game.servers)) await this.#log(`${game.servers} not made: ${messageOf(error)}`);
      this.#unmade.add(game.servers);
      return false;
    }
  }

  /** Ask which modules to run the games of, and make or take away their folders. */
  async #refreshModules(): Promise<void> {
    this.#modulesAt = Date.now();
    const wanted = new Set(await this.#listModules!());
    // Without word of what changes in a module's folder, its games are listed again each time.
    for (const watched of this.#folders.values()) if (!watched.subscription) watched.places = undefined;
    for (const module of this.#modules) {
      if (wanted.has(module)) continue;
      this.#modules.delete(module);
      for (const running of [...this.#games.values()]) if (running.module === module) await this.#stop(running);
      await this.#forget(module);
      await this.#log(`no longer runs the games of ${module}`);
    }
    for (const module of wanted) {
      if (this.#modules.has(module)) continue;
      try {
        await this.#prepareModule(module);
        this.#modules.add(module);
        await this.#log(`runs the games of ${module}`);
      } catch (error) {
        await this.#log(`does not run the games of ${module}: ${messageOf(error)}`);
      }
    }
  }

  /** Look the games over soon; a look asked for while one runs runs once more after it. */
  #schedule(): void {
    if (this.#stopped) return;
    if (this.#scanning) {
      this.#again = true;
      return;
    }
    this.#scanning = (async () => {
      do {
        this.#again = false;
        await this.#scan().catch((error) => this.#log(`looking over the games failed: ${messageOf(error)}`));
      } while (this.#again && !this.#stopped);
    })().finally(() => this.#scanning = undefined);
  }

  async #scan(): Promise<void> {
    if (this.#listModules && Date.now() - this.#modulesAt > MODULES_MS) await this.#refreshModules();
    const vfs = this.cmd.sys.vfs;
    const seen = new Set<string>();
    for (const [module, watched] of this.#folders) {
      if (!watched.places) {
        try {
          watched.places = await gamePlaces(this.cmd, watched.module);
        } catch (error) {
          // Its games are listed again at the next look; those it ran run on meanwhile.
          await this.#log(`${module}'s games were not listed: ${messageOf(error)}`);
          for (const running of this.#games.values()) if (running.module === module) seen.add(running.id);
          continue;
        }
      }
      for (const game of watched.places) {
        if (!(await this.#servers(game))) continue;
        const children = await vfs.children(this.cmd.access, game.servers).catch(() => []);
        for (const id of children.filter((child) => child.node.type === 'directory').map((child) => child.name)) {
          seen.add(id);
          await this.#look(module, game, id);
        }
      }
    }
    for (const running of [...this.#games.values()]) if (!seen.has(running.id)) await this.#stop(running);
  }

  /** What the game `id` in the servers folder of `module`'s game `game` needs: to start, to stop, or to go. */
  async #look(module: string, game: GamePlace, id: string): Promise<void> {
    const info = await readServer(this.cmd, game.servers, id);
    const running = this.#games.get(id);
    if (running) {
      // A server.json read while it is written again (a player came or left) is empty: only a stop request, or the folder gone, stops the game.
      if (await this.cmd.sys.vfs.exists(this.cmd.access, serverStop(game.servers, id)).catch(() => false)) await this.#stop(running);
      else if (running.started && Date.now() - running.playedAt > EMPTY_MS) {
        await this.#log(`${id}: nobody has played for ${EMPTY_MS / 60_000} minutes`);
        await this.#stop(running);
      }
    } else if (info?.state === 'starting' && info.id === id && info.module === module && info.path === game.path && info.servers === game.servers) {
      void this.#start(module, game, id, info);
    } else if (info?.state !== 'failed' || Date.now() - (this.#failedAt.get(id) ?? Date.parse(info.startedAt)) > FAILED_MS) {
      // Stopped, failed a while ago, left from before, or not a game at all; a folder without its server.json yet is given a while.
      const born = info ? 0 : (await this.cmd.sys.vfs.get(this.cmd.access, serverPath(game.servers, id)).catch(() => undefined))?.props.birthtime.timestamp ?? 0;
      if (Date.now() - born > FAILED_MS) {
        this.#failedAt.delete(id);
        await this.#remove(serverPath(game.servers, id));
      }
    }
  }

  /** Start the game `info` asks for with the engine, then listen on its socket. */
  async #start(module: string, game: GamePlace, id: string, info: ServerInfo): Promise<void> {
    const running: Running = {
      id,
      module,
      servers: game.servers,
      info,
      started: false,
      seats: new Map(),
      addresses: new Map(),
      nextSeat: 1,
      playedAt: Date.now(),
      writing: Promise.resolve(),
    };
    this.#games.set(id, running);
    const gaveUp = Promise.withResolvers<never>();
    const io: ServerIo = {
      send: (ip, framed) => void running.seats.get(ip)?.connection.write(framed).catch(() => undefined),
      log: (line) => void (line.trim() && this.#log(`${id}: ${line}`)),
      status: (map, players) => void this.#status(running, map, players),
      ended: (error) => {
        if (!running.started) gaveUp.reject(new Error(error ?? 'the game quit as it started'));
        else if (this.#games.get(id) === running) void (error ? this.#failed(running, error) : this.#stop(running));
      },
    };
    const timeout = setTimeout(() => gaveUp.reject(new Error(`the game did not start within ${START_MS / 1000} s`)), START_MS);
    const starting = this.engine.start(info, io);
    try {
      running.hosted = await Promise.race([starting, gaveUp.promise]);
      // Stopped while it started: its folder is gone already.
      if (this.#games.get(id) !== running) return running.hosted.stop();
      await this.#listen(running);
      running.started = true;
      running.playedAt = Date.now();
      running.info = { ...info, state: 'running' };
      await this.#write(running);
      await this.#log(`${id}: ${info.title} on ${info.map}, ${info.mode}, hosted by ${info.startedBy}`);
    } catch (error) {
      if (running.hosted) running.hosted.stop();
      else void starting.then((late) => late.stop(), () => undefined);
      await running.listener?.close();
      if (this.#games.get(id) !== running) return;
      this.#games.delete(id);
      this.#failedAt.set(id, Date.now());
      await this.#log(`${id}: did not start: ${messageOf(error)}`);
      await writeServer(this.cmd, { ...info, state: 'failed', error: messageOf(error) }).catch(() => undefined);
    } finally {
      clearTimeout(timeout);
    }
  }

  /** Write the game's `server.json` as `running.info` has it, after the write before; none once the game is gone. */
  #write(running: Running): Promise<void> {
    running.writing = running.writing.then(async () => {
      if (this.#games.get(running.id) === running) await writeServer(this.cmd, running.info);
    }).catch((error) => this.#log(`${running.id}: server.json not written: ${messageOf(error)}`));
    return running.writing;
  }

  /** Who plays, from the engine, into `server.json` when it changed. */
  async #status(running: Running, map: string, found: HostedPlayer[]): Promise<void> {
    if (this.#games.get(running.id) !== running || !running.started) return;
    const names = new Map([...running.addresses].map(([name, ip]) => [ip, name]));
    const players = found.map(({ address, ...player }) => {
      const seat = names.get(addressNumber(address));
      return { ...player, ...(seat ? { seat } : {}) };
    });
    if (players.length > 0) running.playedAt = Date.now();
    if (JSON.stringify(players) === JSON.stringify(running.info.players) && (map || running.info.map) === running.info.map) return;
    running.info = { ...running.info, map: map || running.info.map, players };
    await this.#write(running);
  }

  /** Make the game's socket and listen on it, seating each player who connects until the listener closes. */
  async #listen(running: Running): Promise<void> {
    const vfs = this.cmd.sys.vfs;
    const path = serverSocket(running.servers, running.id);
    await vfs.create(this.cmd.access, 'socket', serverPath(running.servers, running.id), 'socket', { props: { mode: SOCKET_MODE } });
    const listener = await vfs.open(this.cmd.access, path, { mode: 'r' });
    if (!isSocketListener(listener)) {
      await listener.close();
      throw new Error(`${path} is not a socket`);
    }
    running.listener = listener;
    void (async () => {
      for (let connection = await listener.accept(); connection; connection = await listener.accept()) void this.#seat(running, connection);
    })().catch(() => undefined);
  }

  /**
   * Seat the player of `connection`: under their account's name, or `visitor` for a share link's, the
   * first of it, `-2`, `-3` and on that nobody plays from now, at the address that name had. Pass
   * what they send to the engine until the connection ends.
   */
  async #seat(running: Running, connection: SocketConnection): Promise<void> {
    const base = await this.#nameOf(connection.peer);
    const playing = new Set([...running.seats.values()].map((seat) => seat.name));
    let name = base;
    for (let n = 2; playing.has(name); n++) name = `${base}-${n}`;
    const ip = running.addresses.get(name) ?? addressNumber(playerAddress(running.nextSeat++));
    running.addresses.set(name, ip);
    const seat: Seat = { name, ip, connection };
    running.seats.set(ip, seat);
    const refused = running.hosted?.seated?.(ip, name);
    if (refused) {
      running.seats.delete(ip);
      await this.#log(`${running.id}: ${name} may not play: ${refused}`);
      await connection.close().catch(() => undefined);
      return;
    }
    await this.#log(`${running.id}: ${name} sits at ${addressText(ip)}`);
    try {
      for (;;) {
        const framed = await connection.read(CHUNK);
        if (framed.length === 0) break;
        running.hosted?.deliver(ip, framed);
      }
    } catch {
      // Closed under the read.
    } finally {
      if (running.seats.get(ip) === seat) {
        running.seats.delete(ip);
        if (this.#games.get(running.id) === running) running.hosted?.left?.(ip);
      }
      await connection.close().catch(() => undefined);
      await this.#log(`${running.id}: ${name} left`);
    }
  }

  /**
   * The name a connection's seat goes by: `visitor` for one through a share link, which connects as
   * the link's maker, else the name of the account that connected.
   */
  async #nameOf(peer: SocketPeer): Promise<string> {
    if (peer.link) return 'visitor';
    if (!this.#names.has(peer.uid)) {
      for (const child of await this.cmd.sys.vfs.children<UserAttrs>(this.cmd.access, USERS_PATH).catch(() => [])) {
        if (typeof child.node.attrs.uid === 'number') this.#names.set(child.node.attrs.uid, child.name);
      }
    }
    return this.#names.get(peer.uid) ?? `player${peer.uid}`;
  }

  /** The game failed: it stays listed a while with why, then goes. */
  async #failed(running: Running, error: string): Promise<void> {
    await this.#log(`${running.id}: failed: ${error}`);
    await this.#end(running);
    this.#failedAt.set(running.id, Date.now());
    await running.writing;
    await writeServer(this.cmd, { ...running.info, state: 'failed', error, players: [] }).catch(() => undefined);
  }

  /** Stop the game: its engine's game, its seats, and its folder. */
  async #stop(running: Running): Promise<void> {
    if (this.#games.get(running.id) === running) {
      await this.#end(running);
      await this.#log(`${running.id}: stopped`);
    }
    await this.#remove(serverPath(running.servers, running.id));
  }

  /** The game ends: its engine's game, and its listener, which ends every player's connection. */
  async #end(running: Running): Promise<void> {
    this.#games.delete(running.id);
    try {
      running.hosted?.stop();
    } catch (error) {
      await this.#log(`${running.id}: did not stop cleanly: ${messageOf(error)}`);
    }
    await running.listener?.close().catch(() => undefined);
  }

  async #remove(path: string): Promise<void> {
    const result = await this.cmd.execute(`rm -r ${shq(path)}`);
    if (result.code !== 0 && await this.cmd.sys.vfs.exists(this.cmd.access, path).catch(() => false)) await this.#log(`${path} not removed: ${result.stderr.trim()}`);
  }
}

/** How often the relay says who plays. */
const STATUS_MS = 2_000;

/**
 * The relay, the engine games' own service runs every relayed game with: no game runs on the
 * server. It seats as many players as the game was hosted for, and as many more to watch as its
 * module says (`watchers`), tells each who plays and who hosts, the player seated longest, when
 * anyone sits down or leaves, and passes each datagram on to the player it is for, or to every other
 * one when it is for `BROADCAST_ADDRESS`, with the address it is from in place of the one it was for
 * (the framing in `@games/net`).
 */
export function relayEngine(): ServerEngine {
  return { start: (info, io) => Promise.resolve(new Relay(info, io)) };
}

/** One relayed game: the seats played from, by address, in the order they sat down. */
class Relay implements HostedGame {
  readonly #seats = new Map<number, string>();
  readonly #timer: ReturnType<typeof setInterval>;
  readonly #broadcast = addressNumber(BROADCAST_ADDRESS);

  constructor(private readonly info: ServerInfo, private readonly io: ServerIo) {
    this.#timer = setInterval(() => this.#status(), STATUS_MS);
  }

  seated(ip: number, seat: string): string | undefined {
    if (this.#seats.size >= this.info.maxPlayers + (this.info.watchers ?? 0)) {
      const reason = this.info.watchers
        ? `the game has room for ${this.info.maxPlayers} players and ${this.info.watchers} more to watch, and that many are in it`
        : `the game has room for ${this.info.maxPlayers} players, and that many play`;
      this.io.send(ip, controlFrame({ type: 'refused', reason }));
      return reason;
    }
    this.#seats.set(ip, seat);
    this.#changed();
    return undefined;
  }

  left(ip: number): void {
    if (this.#seats.delete(ip)) this.#changed();
  }

  deliver(ip: number, framed: Uint8Array): void {
    const to = relayAddress(framed);
    if (to === undefined || !this.#seats.has(ip)) return;
    setRelayAddress(framed, ip);
    if (to === this.#broadcast) {
      for (const other of this.#seats.keys()) if (other !== ip) this.io.send(other, framed);
    } else if (to !== ip && this.#seats.has(to)) {
      this.io.send(to, framed);
    }
  }

  stop(): void {
    clearInterval(this.#timer);
  }

  /** Who plays, by address. */
  #players(): RelayPeer[] {
    return [...this.#seats].sort(([a], [b]) => a - b).map(([ip, seat]) => ({ address: addressText(ip), seat }));
  }

  /** Someone sat down or left: every player is told who plays now and who hosts, and the service too. */
  #changed(): void {
    const players = this.#players();
    const [host] = this.#seats.keys();
    if (host !== undefined) {
      for (const ip of this.#seats.keys()) this.io.send(ip, controlFrame({ type: 'roster', you: addressText(ip), host: addressText(host), players }));
    }
    this.#status();
  }

  #status(): void {
    this.io.status(this.info.map, this.#players().map(({ address, seat }) => ({ name: seat, address })));
  }
}
