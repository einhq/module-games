/**
 * Playing together, as a game's page does it: hosting a game, joining one, stopping a game, the
 * network every server of a game is on for a game played against servers (`ServersNetwork`), the
 * link a relayed game is played over, and the games hosted a relayed game's own menus join
 * (`RelayLobby`).
 */
import { NODE_SOCKET_CLOSE, openNodeSocket, shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import type { ServerInfo } from '@games/api';
import type { GameLobby } from './adapter.ts';
import { addressNumber, addressText, BROADCAST_ADDRESS, Network, RelayNetwork, SERVER_ADDRESS, serverSocket, unframe } from '@games/net';

/** The games people host here, as `games-servers` lists them. */
const SERVERS_COMMAND = 'games-servers';

/** How long a relayed game's player waits for the relay to seat them. */
const SEAT_MS = 15_000;

/** How a game is hosted: on which map, for how many, in which mode, with which bots, and what ends a match. */
export type Hosting = Pick<ServerInfo, 'map' | 'maxPlayers' | 'mode' | 'bots' | 'limits'>;

/** Host `module`'s `game` as `hosting` says (`games-host`), which answers once it runs. */
export async function hostServer(module: string, game: string, { map, maxPlayers, mode, bots, limits }: Hosting): Promise<ServerInfo> {
  const cpu = bots ? ` --bots ${shq(bots.skill)} --fill ${bots.fill}` : '';
  const ends = `${limits?.frags === undefined ? '' : ` --frags ${limits.frags}`}${limits?.minutes === undefined ? '' : ` --minutes ${limits.minutes}`}`;
  return await execCommand<ServerInfo>(`games-host ${shq(module)} ${shq(game)} ${shq(map)} --max ${maxPlayers} --mode ${shq(mode)}${cpu}${ends}`);
}

/** The command that lists the games hosted of the game in the folder `game`, which a page asks again and again. */
export const serversCommand = (game: string): string => `${SERVERS_COMMAND} --game ${shq(game)}`;

/** Stop the hosted game `id` (`games-stop`), which drops everyone in it. */
export async function stopServer(id: string): Promise<void> {
  await execCommand(`games-stop ${shq(id)}`);
}

/**
 * A connection to a relayed game held open: the `RelayNetwork` the game plays on, whose datagrams go
 * both ways over it. `ended` settles with why when it closes, which the game's stopping does too;
 * `close` lets go of it.
 */
export type Link = { network: RelayNetwork; ended: Promise<string>; close(): void };

/** How many datagrams wait for a server's link to open before the oldest is dropped, as the network drops it. */
const OPENING_QUEUE = 64;

/** A server on a `ServersNetwork`: its address there, and its link once the game has sent it anything. */
type OnNetwork = { info: ServerInfo; address: number; socket?: WebSocket; waiting: Uint8Array[] };

/**
 * The network a game played against servers is given as it starts: every running server of the game
 * is on it, each at an address of its own (`10.66.1.1`, `10.66.2.1` and on, kept while the game
 * runs), so the game's own search for local games, a broadcast, reaches every one and hears each
 * answer from its address, and connecting to an address plays on that server. A server's link is
 * opened when the game first sends it anything, and closed when the server is no longer running or
 * the network is closed, as the game stops; one that closed under it is opened again by the next
 * datagram.
 */
export class ServersNetwork {
  readonly network: Network;
  readonly #servers = new Map<string, OnNetwork>();
  readonly #byAddress = new Map<number, string>();
  readonly #broadcast = addressNumber(BROADCAST_ADDRESS);
  #next = 1;
  #closed = false;

  constructor() {
    this.network = new Network((ip) => this.#route(ip));
  }

  /** The servers running now, as the page asks for them: one new comes on the network, one gone leaves it. */
  update(servers: ServerInfo[]): void {
    if (this.#closed) return;
    const running = new Map(servers.filter((info) => info.state === 'running').map((info) => [info.id, info]));
    for (const [id, server] of this.#servers) {
      if (running.has(id)) continue;
      server.socket?.close();
      this.#servers.delete(id);
      this.#byAddress.delete(server.address);
    }
    for (const [id, info] of running) {
      const known = this.#servers.get(id);
      if (known) {
        known.info = info;
        continue;
      }
      const address = addressNumber(SERVER_ADDRESS) + 256 * this.#next++;
      this.#servers.set(id, { info, address, waiting: [] });
      this.#byAddress.set(address, id);
    }
  }

  /** The address the server `id` is at on the network, while it runs. */
  addressOf(id: string): string | undefined {
    const server = this.#servers.get(id);
    return server && addressText(server.address);
  }

  /** Close every server's link; the network takes no more. */
  close(): void {
    this.#closed = true;
    for (const server of this.#servers.values()) server.socket?.close();
    this.#servers.clear();
    this.#byAddress.clear();
  }

  /** Where a datagram for `ip` goes: every server for a broadcast, the server at `ip`, or nowhere. */
  #route(ip: number): ((framed: Uint8Array) => void) | undefined {
    if (ip === this.#broadcast) return (framed) => this.#servers.forEach((server) => this.#send(server, framed));
    const id = this.#byAddress.get(ip);
    const server = id === undefined ? undefined : this.#servers.get(id);
    return server && ((framed) => this.#send(server, framed));
  }

  /** Send `framed` up `server`'s link, opening it first when it is not open. */
  #send(server: OnNetwork, framed: Uint8Array): void {
    if (this.#closed) return;
    if (server.socket?.readyState === WebSocket.OPEN) return server.socket.send(framed as Uint8Array<ArrayBuffer>);
    if (server.waiting.length >= OPENING_QUEUE) server.waiting.shift();
    server.waiting.push(framed.slice());
    if (server.socket) return;
    const socket = openNodeSocket(serverSocket(server.info.servers, server.info.id), 'rw');
    server.socket = socket;
    socket.addEventListener('open', () => {
      for (const waiting of server.waiting.splice(0)) socket.send(waiting as Uint8Array<ArrayBuffer>);
    }, { once: true });
    socket.addEventListener('message', (event) => {
      const datagram = unframe(new Uint8Array(event.data as ArrayBuffer));
      if (datagram) this.network.deliver(server.address, datagram);
    });
    socket.addEventListener('close', () => {
      if (server.socket === socket) server.socket = undefined;
      server.waiting = [];
    }, { once: true });
  }
}

/** Wait until `socket` is open; rejects with why when it closes first. */
function opened(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener('close', (event) => reject(new Error(closedWhy(event, 'the game is not running'))), { once: true });
  });
}

/** Why a link closed, by its close code; `unavailable` says what nobody listening means. */
function closedWhy(event: CloseEvent, unavailable: string): string {
  if (event.code === NODE_SOCKET_CLOSE.unavailable) return unavailable;
  if (event.code === NODE_SOCKET_CLOSE.ended) return 'the game stopped';
  if (event.code === NODE_SOCKET_CLOSE.gone) return 'the link to the game was turned off';
  return event.reason || `the connection to the game closed (${event.code})`;
}

/**
 * Connect to the relayed game `info` over a WebSocket to its socket, as the network the game plays
 * on: each datagram goes to the player it is for, and the link is answered once the relay has seated
 * the player, so the network knows its own address and who plays.
 */
export async function openRelay(info: ServerInfo): Promise<Link> {
  const socket = openNodeSocket(serverSocket(info.servers, info.id), 'rw');
  await opened(socket);
  const send = (framed: Uint8Array) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(framed as Uint8Array<ArrayBuffer>);
  };
  const ended = new Promise<string>((resolve) => socket.addEventListener('close', (event) => resolve(closedWhy(event, 'the game stopped')), { once: true }));
  const network = new RelayNetwork(send);
  socket.addEventListener('message', (event) => network.receive(new Uint8Array(event.data as ArrayBuffer)));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      network.seated,
      ended.then((why) => Promise.reject(new Error(why))),
      new Promise((_, reject) => timer = setTimeout(() => reject(new Error('the relay did not seat this player')), SEAT_MS)),
    ]);
  } catch (error) {
    socket.close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return { network, ended, close: () => socket.close() };
}

/** What of a hosted game a lobby's listener hears a change of: which it is, its state, map and players. */
const shownOf = (servers: ServerInfo[]): string => JSON.stringify(servers.map(({ id, state, map, mode, players }) => [id, state, map, mode, players.length]));

/**
 * The games hosted of a relayed game, for its own menus (`GameLobby`): the running ones, as the page
 * hears them (`update`), and the link to the one played in, which `played` hears of as it changes,
 * the link and the game, or nothing once left. A link the game started on is `adopt`ed, so leaving
 * leaves it too.
 */
export class RelayLobby implements GameLobby {
  #servers: ServerInfo[] = [];
  #shown = '';
  readonly #listeners = new Set<(servers: ServerInfo[]) => void>();
  #link?: Link;

  constructor(private readonly played: (link?: Link, server?: ServerInfo) => void, servers: ServerInfo[] = []) {
    this.update(servers);
  }

  /** The games hosted now, as the page asked for them: the running ones are the lobby's. */
  update(servers: ServerInfo[]): void {
    const running = servers.filter((info) => info.state === 'running');
    const shown = shownOf(running);
    this.#servers = running;
    if (shown === this.#shown) return;
    this.#shown = shown;
    for (const listener of this.#listeners) listener(running);
  }

  servers(): ServerInfo[] {
    return this.#servers;
  }

  onServers(listener: (servers: ServerInfo[]) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The link the game started on, in the hosted game `server`. */
  adopt(link: Link, server: ServerInfo): void {
    this.#link = link;
    this.played(link, server);
  }

  async join(id: string): Promise<{ network: RelayNetwork; server: ServerInfo }> {
    this.leave();
    const server = this.#servers.find((info) => info.id === id);
    if (!server) throw new Error(`no game ${id} is running`);
    const link = await openRelay(server);
    this.#link = link;
    this.played(link, server);
    return { network: link.network, server };
  }

  leave(): void {
    const link = this.#link;
    if (!link) return;
    this.#link = undefined;
    this.played();
    link.close();
  }
}
