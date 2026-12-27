/**
 * Running hosted games, for the service that runs a module's: `GameServers` does all that is not
 * the engine, and a `ServerEngine` runs each game. A module whose games play against a server
 * (`transport: 'server'`) gives an engine of its own, which runs a dedicated server, in a worker so
 * a slow frame never holds up EiN (`startWasmServer` runs one built with Emscripten); games' own service runs every relayed game (`transport:
 * 'relay'`) with `relayEngine` (`relay.ts`), which runs no game and passes each player's datagrams to the others.
 *
 * `GameServers` keeps a servers folder in each game of its modules that can be hosted
 * (`gameServers`), a folder or a file, open to every account and to the game's own share links, and watches them, in `SERVERS_ROOT`
 * itself and never through the game's link, which whoever may write in the game can replace: the games are those
 * the module's list command answers, asked again when anything in the module's folder but a hosted
 * game changes. A game whose `server.json` says `starting` is started, one with
 * a stop request (`serverStop`) or whose folder has gone is stopped, one nobody has played for five
 * minutes is stopped, and one that failed stays listed a minute with why before its folder goes. It
 * makes each running game's socket node and listens on it: whoever connects sits down at an address
 * of the game's (`playerAddress`), which their seat's name keeps while the game runs, so a player who
 * comes back (a page reloaded) is the same player to the game. The engine is given the port each
 * player's frames come and go over, to pass to its worker, which then talks with the player without a
 * turn of EiN's thread. It runs
 * as the administrator, who owns each socket and so listens on it. A module's folder in `SERVICES`
 * says the service runs its games.
 */
import {
  type Command,
  isSocketListener,
  NodeAccessDeniedError,
  NodeNotFoundError,
  shq,
  type SocketConnection,
  type SocketListener,
  type SocketPeer,
  type UserAttrs,
} from '@ein/client';
import { USERS_PATH } from '@ein/paths';
import type { ServerInfo, ServerPlayer } from './api.ts';
import { addressNumber, addressText, MAX_DATAGRAM, playerAddress, RELAY_HEADER } from './net.ts';
import type { GameModule } from './api.ts';
import { serversAccess } from './access.ts';
import { readModules } from './catalog.ts';
import { gameName, gamePath, GAMES_ROOT, SERVERS_ROOT } from './api.ts';
import {
  ADMIN_UID,
  type GamePlace,
  gamePlaces,
  hostedFolder,
  messageOf,
  moduleService,
  readServer,
  serverPath,
  SERVERS_FOLDER,
  SERVERS_FOLDER_MODE,
  SERVERS_ROOT_MODE,
  serversLinked,
  serverSocket,
  serverStop,
  SERVICES,
  writeServer,
} from './servers.ts';

/** Someone in a game as its engine sees them: by the address they play from, which `GameServers` turns into their seat. */
type HostedPlayer = Omit<ServerPlayer, 'seat'> & { address: string };

/** What a running game has of the service that runs it. */
export type ServerIo = {
  /**
   * A framed datagram for the player at `ip`, whose port the engine has not been given: one `seated`
   * refuses. Dropped when nobody is there, as the network drops it.
   */
  send(ip: number, framed: Uint8Array): void;
  /** A line for the service's log. */
  log(line: string): void;
  /** Who plays now and on which map, each player by the address they play from; said every few seconds, written into `server.json` when it changed. */
  status(map: string, players: HostedPlayer[]): void;
  /** The game ended by itself: quit, or failed with `error`. */
  ended(error?: string): void;
};

/** A game running, as its engine gives it, in a worker of its own. */
export type HostedGame = {
  /**
   * The port the frames of the player at `ip` come and go over, each a `Uint8Array`: the engine's to
   * pass to its worker, which then reaches the player without a turn of EiN's thread.
   */
  carry(ip: number, port: MessagePort): void;
  /**
   * The player of seat `seat` sat down at `ip`, before their port is handed over. Answers why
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

/** How often who reads each game's servers folder is settled again, beside when the games are listed. */
const SHARE_MS = 30_000;

/** How much of a player's link is read at once: a whole frame of either transport, so each read is one datagram. */
const CHUNK = RELAY_HEADER + MAX_DATAGRAM;

/** Who may connect to a game's socket: every account, which the service, its owner, listens for. */
const SOCKET_MODE = 0o666;

/**
 * Reads the shell setup of the administrator again, as a shell that opens does. The service is one
 * command that runs on, with the `PATH` and settings of when it started: a module installed since
 * has its commands and its settings in these files only.
 */
export const SHELL_SETUP = 'for f in /etc/bashrc /etc/bashrc.d/admin; do [ -r "$f" ] && source "$f" >/dev/null 2>&1; done; ';

/** A seat being played from: its name, its address in the game, and the link its player plays over. */
type Seat = { name: string; ip: number; connection: SocketConnection };

/**
 * A game the service runs: its module and the folder in `SERVERS_ROOT` of the game it is of, its engine's game
 * once it runs, the listener on its socket, the seats played from now by address, the address each seat's
 * name has had, when someone last played, and the last write of its `server.json`, which the next
 * waits for.
 */
type Running = {
  id: string;
  module: string;
  folder: string;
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
 * command last answered, whether they are to be listed again, as when something in its folder changed
 * since, and what tells of changes there.
 */
type Watched = { module: GameModule; places: GamePlace[]; stale: boolean; subscription?: { unsubscribe(): Promise<void> } };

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
  /** The `.servers` of games passed over, each said once. */
  readonly #unused = new Set<string>();
  #modules = new Set<string>();
  #modulesAt = 0;
  #sharedAt = Date.now();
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

  /**
   * The services folder, the hosted games' folder, which nobody lists, with every game's servers
   * folder in it closed to other links' visitors, those of games no service runs too, and each
   * module's games' servers folders.
   */
  async #prepare(): Promise<void> {
    const vfs = this.cmd.sys.vfs;
    for (const folder of [SERVICES, SERVERS_ROOT]) {
      if (await vfs.exists(this.cmd.access, folder)) continue;
      const made = await this.cmd.execute(`mkdir -p ${shq(folder)}`);
      if (made.code !== 0) throw new Error(`${folder} not made: ${made.stderr.trim()}`);
    }
    await vfs.update(this.cmd.access, SERVERS_ROOT, { props: { mode: SERVERS_ROOT_MODE } });
    for (const { name, node } of await vfs.children(this.cmd.access, SERVERS_ROOT)) {
      if (node.type !== 'directory' || node.props.softlink !== undefined) continue;
      await this.#share(`${SERVERS_ROOT}/${name}`).catch((error) => this.#log(`${SERVERS_ROOT}/${name} not closed: ${messageOf(error)}`));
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
   * service runs its games, made last and none left from a service that ended without stopping.
   */
  async #prepareModule(module: string): Promise<void> {
    const vfs = this.cmd.sys.vfs;
    await this.#remove(moduleService(module));
    const found = (await readModules(this.cmd)).modules.find((each) => each.name === module);
    if (!found) throw new Error(`${module} has no drop-in in /etc/games.d`);
    const watched: Watched = { module: found, places: [], stale: false };
    // A game added, changed or gone is listed again, one that a share link was made to too; a hosted
    // game's comings and goings are only looked over.
    const subscription = await vfs.subscribe?.(() => this.cmd.access, (event) => {
      if (!event.path.split('/').includes(SERVERS_FOLDER)) watched.stale = true;
      this.#schedule();
    }, { pathPrefix: GAMES_ROOT });
    if (subscription) watched.subscription = subscription;
    try {
      watched.places = await gamePlaces(this.cmd, found, SHELL_SETUP);
    } catch (error) {
      await subscription?.unsubscribe();
      throw error;
    }
    for (const game of watched.places) {
      const folder = await this.#servers(game, true);
      if (!folder) continue;
      try {
        for (const child of await vfs.children(this.cmd.access, folder)) await this.#remove(serverPath(folder, child.name));
      } catch (error) {
        await this.#log(`${folder} not emptied: ${messageOf(error)}`);
      }
    }
    this.#folders.set(module, watched);
    await vfs.ensure(this.cmd.access, 'directory', SERVICES, module, { props: { mode: 0o755 } });
  }

  /** The service no longer runs `module`'s games: nothing more is heard of its folder, and its folder in `SERVICES` goes. */
  async #forget(module: string): Promise<void> {
    await this.#folders.get(module)?.subscription?.unsubscribe();
    this.#folders.delete(module);
    await this.#remove(moduleService(module));
  }

  /**
   * The servers folder of `game`, made when it is not there, as for a game added since: its folder
   * in `SERVERS_ROOT`, with the softlink in the game that leads to it. Who reads it is settled as it
   * is made, and with `share`. Undefined for a game passed over, which is said once: its `.servers` is something else.
   */
  async #servers(game: GamePlace, share: boolean): Promise<string | undefined> {
    const vfs = this.cmd.sys.vfs;
    try {
      const folder = hostedFolder(game.path);
      if (!folder) throw new Error(`${game.path} is no game in ${GAMES_ROOT}`);
      const there = await vfs.exists(this.cmd.access, folder);
      if (!there) await vfs.ensure(this.cmd.access, 'directory', SERVERS_ROOT, folder.slice(SERVERS_ROOT.length + 1), { props: { mode: SERVERS_FOLDER_MODE } });
      if (share || !there) {
        // One that fails is settled at the next turn; the games that run there run on.
        await this.#share(folder).catch((error) => this.#log(`who reads ${folder} not settled: ${messageOf(error)}`));
      }
      if (!(await serversLinked(this.cmd, game.path))) await this.#link(game, folder);
      this.#unused.delete(game.servers);
      return folder;
    } catch (error) {
      if (!this.#unused.has(game.servers)) await this.#log(`does not run the games hosted of ${game.path}: ${messageOf(error)}`);
      this.#unused.add(game.servers);
      return undefined;
    }
  }

  /**
   * Settle who reads the servers folder `folder` and what is in it: everyone with an account, by the
   * group the games are in, who host in it too, and whoever its game is shared with (`serversAccess`),
   * its share links among them, since the softlink that leads there grants nothing. A folder whose
   * game is gone, or hidden, is nobody else's.
   */
  async #share(folder: string): Promise<void> {
    const { vfs } = this.cmd.sys;
    const { gid } = (await vfs.get(this.cmd.access, GAMES_ROOT)).props;
    const game = await vfs.get(this.cmd.access, gamePath(folder.slice(SERVERS_ROOT.length + 1))).catch((error) => {
      if (error instanceof NodeNotFoundError || error instanceof NodeAccessDeniedError) return undefined;
      throw error;
    });
    const acl = game ? serversAccess(game.props, gid) : [];
    const { props } = await vfs.get(this.cmd.access, folder);
    if (props.mode === SERVERS_FOLDER_MODE && props.gid === gid && JSON.stringify(props.acl ?? []) === JSON.stringify(acl)) return;
    await vfs.update(this.cmd.access, folder, { props: { mode: SERVERS_FOLDER_MODE, gid, acl } });
  }

  /**
   * Make `game`'s softlink to `folder`, as the administrator so a share link to the game reaches the
   * sockets in it, in place of someone else's to the same folder, or one that came with the game from another name. Anything else there is
   * someone's own, and stays.
   */
  async #link(game: GamePlace, folder: string): Promise<void> {
    const vfs = this.cmd.sys.vfs;
    if (await vfs.exists(this.cmd.access, game.servers, { readlink: true })) {
      if (!(await this.#replaceable(game, folder))) throw new Error(`${game.servers} is not the softlink to ${folder}; the service makes it once what is there is removed`);
      await vfs.unlink(this.cmd.access, game.servers, game.path, { readlink: true });
    }
    // The administrator's by name: what is made under a file, as in a game that is one, is its owner's.
    await vfs.create(this.cmd.access, 'softlink', game.path, SERVERS_FOLDER, { props: { mode: 0o777, uid: ADMIN_UID, softlink: folder } });
  }

  /**
   * Whether `game`'s `.servers` leads to its own servers folder `folder`, or to that of another name, as after the game was
   * renamed or copied: one of a game that is gone, or is another. Not when that name is this same
   * game's too, which is hosted by one of its names.
   */
  async #replaceable(game: GamePlace, folder: string): Promise<boolean> {
    const vfs = this.cmd.sys.vfs;
    const { softlink } = (await vfs.get(this.cmd.access, game.servers, { readlink: true })).props;
    if (softlink === folder) return true;
    const other = softlink?.startsWith(`${SERVERS_ROOT}/`) ? gamePath(softlink.slice(SERVERS_ROOT.length + 1)) : undefined;
    if (!other || !gameName(other)) return false;
    if (!(await vfs.exists(this.cmd.access, other))) return true;
    return (await vfs.get(this.cmd.access, other)).id !== (await vfs.get(this.cmd.access, game.path)).id;
  }

  /** Ask which modules to run the games of, and make or take away their folders. */
  async #refreshModules(): Promise<void> {
    this.#modulesAt = Date.now();
    const wanted = new Set(await this.#listModules!());
    // Without word of what changes in a module's folder, its games are listed again each time.
    for (const watched of this.#folders.values()) if (!watched.subscription) watched.stale = true;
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
    // A game shared by a name it has elsewhere is no change in its module's folder, so who reads is looked at now and then too.
    const due = Date.now() - this.#sharedAt > SHARE_MS;
    if (due) this.#sharedAt = Date.now();
    for (const [module, watched] of this.#folders) {
      const share = watched.stale || due;
      if (watched.stale) {
        // First, so that what changes while they are listed has them listed once more.
        watched.stale = false;
        try {
          watched.places = await gamePlaces(this.cmd, watched.module, SHELL_SETUP);
        } catch (error) {
          // Its games are listed again at the next look; those it ran run on meanwhile.
          watched.stale = true;
          await this.#log(`${module}'s games were not listed: ${messageOf(error)}`);
          for (const running of this.#games.values()) if (running.module === module) seen.add(running.id);
          continue;
        }
      }
      for (const game of watched.places) {
        const folder = await this.#servers(game, share);
        if (!folder) continue;
        const children = await vfs.children(this.cmd.access, folder).catch(() => []);
        for (const id of children.filter((child) => child.node.type === 'directory').map((child) => child.name)) {
          seen.add(id);
          await this.#look(module, game, folder, id);
        }
      }
    }
    for (const running of [...this.#games.values()]) if (!seen.has(running.id)) await this.#stop(running);
  }

  /** What the game `id` in `folder`, the servers folder of `module`'s game `game`, needs: to start, to stop, or to go. */
  async #look(module: string, game: GamePlace, folder: string, id: string): Promise<void> {
    const info = await readServer(this.cmd, folder, id);
    const running = this.#games.get(id);
    if (running) {
      // Only a stop request, nobody playing for long, or the folder gone (`#scan`) stops a game that runs.
      if (await this.cmd.sys.vfs.exists(this.cmd.access, serverStop(folder, id)).catch(() => false)) await this.#stop(running);
      else if (running.started && Date.now() - running.playedAt > EMPTY_MS) {
        await this.#log(`${id}: nobody has played for ${EMPTY_MS / 60_000} minutes`);
        await this.#stop(running);
      }
    } else if (info?.state === 'starting' && info.id === id && info.module === module && info.path === game.path && info.servers === game.servers) {
      void this.#start(module, folder, id, info);
    } else if (info?.state !== 'failed' || Date.now() - (this.#failedAt.get(id) ?? Date.parse(info.startedAt)) > FAILED_MS) {
      // Stopped, failed a while ago, left from before, or not a game at all; a folder without its server.json yet is given a while.
      const born = info ? 0 : (await this.cmd.sys.vfs.get(this.cmd.access, serverPath(folder, id)).catch(() => undefined))?.props.birthtime.timestamp ?? 0;
      if (Date.now() - born > FAILED_MS) {
        this.#failedAt.delete(id);
        await this.#remove(serverPath(folder, id));
      }
    }
  }

  /** Start the game `info` asks for, whose own folder is in `folder`, with the engine, then listen on its socket. */
  async #start(module: string, folder: string, id: string, info: ServerInfo): Promise<void> {
    const running: Running = {
      id,
      module,
      folder,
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
      send: (ip, framed) => {
        const connection = running.seats.get(ip)?.connection;
        if (connection?.port) connection.port.postMessage(framed);
        else void connection?.write(framed).catch(() => undefined);
      },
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
      await writeServer(this.cmd, { ...info, state: 'failed', error: messageOf(error) }, folder).catch(() => undefined);
    } finally {
      clearTimeout(timeout);
    }
  }

  /** Write the game's `server.json` as `running.info` has it, after the write before; none once the game is gone. */
  #write(running: Running): Promise<void> {
    running.writing = running.writing.then(async () => {
      if (this.#games.get(running.id) === running) await writeServer(this.cmd, running.info, running.folder);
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
    const path = serverSocket(running.folder, running.id);
    await vfs.create(this.cmd.access, 'socket', serverPath(running.folder, running.id), 'socket', { props: { mode: SOCKET_MODE } });
    const listener = await vfs.open(this.cmd.access, path, { mode: 'r' });
    if (!isSocketListener(listener)) {
      await listener.close();
      throw new Error(`${path} is not a socket`);
    }
    running.listener = listener;
    void (async () => {
      const next = () => listener.accept(undefined, { handOn: true });
      for (let connection = await next(); connection; connection = await next()) void this.#seat(running, connection);
    })().catch(() => undefined);
  }

  /**
   * Seat the player of `connection`: under their account's name, or `visitor` for a share link's, the
   * first of it, `-2`, `-3` and on that nobody plays from now, at the address that name had. The
   * engine has their port until the connection ends.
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
    // A player in EiN's own thread has no port to hand on, so the game is given one made here.
    const link = connection.port ? undefined : new MessageChannel();
    if (link) link.port1.onmessage = ({ data }: MessageEvent<Uint8Array>) => void connection.write(data).catch(() => undefined);
    running.hosted?.carry(ip, connection.port ?? link!.port2);
    try {
      for (;;) {
        const framed = await connection.read(CHUNK);
        if (framed.length === 0) break;
        link?.port1.postMessage(framed);
      }
    } catch {
      // Closed under the read.
    } finally {
      link?.port1.close();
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
    await writeServer(this.cmd, { ...running.info, state: 'failed', error, players: [] }, running.folder).catch(() => undefined);
  }

  /** Stop the game: its engine's game, its seats, and its folder. */
  async #stop(running: Running): Promise<void> {
    if (this.#games.get(running.id) === running) {
      await this.#end(running);
      await this.#log(`${running.id}: stopped`);
    }
    await this.#remove(serverPath(running.folder, running.id));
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

  /**
   * Remove what is at `path`, a link itself and never what it leads to, since anyone may put one in a
   * servers folder. Not with a command: a service told to stop runs no more of them.
   */
  async #remove(path: string): Promise<void> {
    const vfs = this.cmd.sys.vfs;
    try {
      await vfs.unlink(this.cmd.access, path, path.slice(0, path.lastIndexOf('/')), { recursive: true, readlink: true });
    } catch (error) {
      if (await vfs.exists(this.cmd.access, path).catch(() => false)) await this.#log(`${path} not removed: ${messageOf(error)}`);
    }
  }
}
