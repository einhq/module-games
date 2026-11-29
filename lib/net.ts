/**
 * The network games play on, over EiN's socket nodes in place of UDP. A game's sockets (in its
 * engine's C) hand their datagrams to a `Network`, which sends each down the
 * link to the address it is for, and keeps those that come up a link for the socket they are for
 * until the game reads them.
 *
 * A link is one player's connection to a hosted game's socket node, which carries whole messages
 * both ways, so each datagram is one message, framed: the port it is from and the port it is for
 * (two bytes each, big-endian), then its bytes.
 *
 * Addresses are fake: the server gives each player one of its own (`playerAddress`), which tells it
 * which link a datagram goes down, and a player sees the server at `SERVER_ADDRESS`, whatever
 * instance it is on. Ports tell an end's sockets apart, as a game's own UDP ports do.
 */

/** What the server is to its players: the address their engine connects to. */
export const SERVER_ADDRESS = '10.66.0.1';

/** The bytes before a datagram's own: the port it is from and the port it is for. */
export const FRAME_HEADER = 4;

/** The longest datagram a frame carries, UDP's. */
export const MAX_DATAGRAM = 65535;

/** How many datagrams a socket keeps unread before it drops the oldest: a game that stopped reading (a hidden page) falls behind no further. */
const SOCKET_QUEUE = 256;

/**
 * How many a relayed game's socket keeps: its datagrams come over one link that loses none, and a
 * peer-to-peer engine counts on all of them arriving, those sent while it loads a level too.
 */
const RELAY_QUEUE = 16384;

/** A datagram as an engine sends and reads it. */
type Datagram = { from: number; to: number; data: Uint8Array };

/** `address`, `a.b.c.d`, as the one number the engines pass it as. */
export const addressNumber = (address: string): number => address.split('.').reduce((number, part) => number * 256 + Number(part), 0) >>> 0;

/** The number an engine passes an address as, as `a.b.c.d`. */
export const addressText = (number: number): string => [24, 16, 8, 0].map((shift) => (number >>> shift) & 255).join('.');

/**
 * The address the server gives its `index`th player, from 1 on: 10.66.0.2, 10.66.0.3 and on, past
 * the server's own.
 */
export const playerAddress = (index: number): string => addressText(addressNumber(SERVER_ADDRESS) + index);

/** The datagram `data` from port `from` to port `to`, framed for a link. */
export function frame(from: number, to: number, data: Uint8Array): Uint8Array {
  if (data.length > MAX_DATAGRAM) throw new Error(`a datagram of ${data.length} bytes is longer than a frame carries`);
  const framed = new Uint8Array(FRAME_HEADER + data.length);
  framed.set([from >> 8, from & 255, to >> 8, to & 255]);
  framed.set(data, FRAME_HEADER);
  return framed;
}

/** The datagram a link's message `framed` carries, or undefined for one too short to be a frame. */
export function unframe(framed: Uint8Array): Datagram | undefined {
  if (framed.length < FRAME_HEADER) return undefined;
  return { from: (framed[0] << 8) | framed[1], to: (framed[2] << 8) | framed[3], data: framed.subarray(FRAME_HEADER) };
}

/** A datagram waiting for its socket: from whom, the address and port, and its bytes. */
export type Received = { ip: number; port: number; data: Uint8Array };

/**
 * An engine's network: `Module.einNet`, which `net_ein.c` calls. `route` finds the link to an
 * address, a function that sends a framed datagram down it, or nothing when there is none: the
 * datagram is dropped, as UDP drops it.
 */
export class Network {
  readonly #sockets = new Map<number, Received[]>();
  #nextPort = 50000;

  /**
   * `pump`, when given, is called before every read, to deliver what came since: the server's worker
   * takes its players' datagrams from a `Ring` there, so they reach a game that reads in a loop
   * without returning, as a server that waits for its players' answers in one does. `queue` is how
   * many datagrams a socket keeps unread.
   */
  constructor(
    private readonly route: (ip: number) => ((framed: Uint8Array) => void) | undefined,
    private readonly pump?: () => void,
    private readonly queue = SOCKET_QUEUE,
  ) {}

  /** Open the socket at `port`, or at a free port when it is 0; answers its port. */
  open(port: number): number {
    if (port === 0) {
      while (this.#sockets.has(this.#nextPort)) this.#nextPort = this.#nextPort >= 65000 ? 50000 : this.#nextPort + 1;
      port = this.#nextPort++;
    }
    if (!this.#sockets.has(port)) this.#sockets.set(port, []);
    return port;
  }

  close(port: number): void {
    this.#sockets.delete(port);
  }

  /** The engine sends `data` from its socket at `from` to `ip`'s port `to`. */
  send(from: number, ip: number, to: number, data: Uint8Array): void {
    this.route(ip)?.(frame(from, to, data));
  }

  /** The next datagram for the socket at `port`, if one waits. */
  recv(port: number): Received | undefined {
    this.pump?.();
    return this.#sockets.get(port)?.shift();
  }

  /** How many datagrams wait for the socket at `port`. */
  waiting(port: number): number {
    this.pump?.();
    return this.#sockets.get(port)?.length ?? 0;
  }

  /** A datagram came up the link from `ip`: kept for its socket when that is open, else dropped. */
  deliver(ip: number, datagram: Datagram): void {
    const queue = this.#sockets.get(datagram.to);
    if (!queue) return;
    if (queue.length >= this.queue) queue.shift();
    queue.push({ ip, port: datagram.from, data: datagram.data });
  }
}

/** What a `Ring` holds before its writer drops what does not fit: a few seconds of every player's datagrams. */
const RING_BYTES = 1 << 22;

/**
 * The players' datagrams on their way to the server's worker, in memory both share: the service
 * writes each frame a player's connection gives with the player's address, and the worker reads them
 * whenever its game reads, even while it runs without returning, when no message could reach it. One
 * writer, one reader. A record is the address, the length of the frame, and the frame; one that does
 * not fit is dropped, as the network drops a datagram.
 */
export class Ring {
  readonly #positions: Int32Array;
  readonly #bytes: Uint8Array;

  constructor(readonly buffer: SharedArrayBuffer = new SharedArrayBuffer(8 + RING_BYTES)) {
    this.#positions = new Int32Array(buffer, 0, 2);
    this.#bytes = new Uint8Array(buffer, 8);
  }

  /** Write the frame `framed` from the player at `ip`; answers whether there was room. */
  write(ip: number, framed: Uint8Array): boolean {
    return this.#put(ip, framed);
  }

  /** Each datagram written since the last read, in order, with the address of the player it is from. */
  read(each: (ip: number, datagram: Datagram) => void): void {
    const end = Atomics.load(this.#positions, 0) >>> 0;
    let at = Atomics.load(this.#positions, 1) >>> 0;
    while (at !== end) {
      const header = this.#take(at, 8);
      const view = new DataView(header.buffer);
      const ip = view.getUint32(0);
      const length = view.getUint32(4);
      at = (at + 8) >>> 0;
      const datagram = unframe(this.#take(at, length));
      if (datagram) each(ip, datagram);
      at = (at + length) >>> 0;
    }
    Atomics.store(this.#positions, 1, at | 0);
  }

  #put(ip: number, bytes: Uint8Array): boolean {
    const at = Atomics.load(this.#positions, 0) >>> 0;
    const read = Atomics.load(this.#positions, 1) >>> 0;
    const size = 8 + bytes.length;
    if (((at - read) >>> 0) + size > this.#bytes.length) return false;
    const header = new Uint8Array(8);
    const view = new DataView(header.buffer);
    view.setUint32(0, ip);
    view.setUint32(4, bytes.length);
    this.#copyIn(at, header);
    this.#copyIn((at + 8) >>> 0, bytes);
    Atomics.store(this.#positions, 0, (at + size) | 0);
    return true;
  }

  #copyIn(at: number, bytes: Uint8Array): void {
    const start = at % this.#bytes.length;
    const first = Math.min(bytes.length, this.#bytes.length - start);
    this.#bytes.set(bytes.subarray(0, first), start);
    this.#bytes.set(bytes.subarray(first), 0);
  }

  #take(at: number, length: number): Uint8Array {
    const start = at % this.#bytes.length;
    const first = Math.min(length, this.#bytes.length - start);
    const out = new Uint8Array(length);
    out.set(this.#bytes.subarray(start, start + first));
    out.set(this.#bytes.subarray(0, length - first), first);
    return out;
  }
}

/*
 * The relay.
 *
 * A game whose engine plays peer to peer (`transport: 'relay'`) has no server: the games module's
 * relay seats its players as a server would, and passes each player's datagrams to the player they
 * are for. So a frame on a relayed game's link starts with an address, four bytes, big-endian, then
 * is a frame as above: the ports, then the datagram (`RELAY_HEADER` bytes before its own).
 *
 * - Up a link, from a player, the address is whom the datagram is for: another player's address, or
 *   `BROADCAST_ADDRESS` for every other player. The relay drops one for any other address.
 * - Down a link, to a player, the address is whom the datagram is from. The relay passes the ports
 *   and the bytes on as they came.
 *
 * Each player has an address of the relay's (`playerAddress`), kept by their seat's name as a
 * server keeps it. The relay tells each player who plays (`RelayControl`, its bytes JSON) in a frame
 * from `SERVER_ADDRESS`, port `CONTROL_PORT` to port `CONTROL_PORT`: a roster when they sit down,
 * which says their own address first of all, and again each time someone sits down or leaves. The
 * roster lists the players by address, the same order for everyone, so peers that number their
 * players agree on the numbers, and names the host: the player seated longest, whom an engine whose
 * peers play through one of them (a star, as Build's engines play) plays through. The host changes
 * only when they leave. A player the game has no room for is told why (`refused`), and the relay
 * closes their link.
 *
 * `RelayNetwork` is a player's end: an engine sends each datagram to the address it is for, reads
 * each with the address it is from, and asks the network its own address, the host's and who else
 * plays.
 */

/** Whom a player sends a datagram to for every other player in the game. */
export const BROADCAST_ADDRESS = '255.255.255.255';

/** The bytes before a relayed datagram's own: the address it is for or from, then the ports. */
export const RELAY_HEADER = 4 + FRAME_HEADER;

/** The port the relay's word comes from and goes to; an engine's sockets are never at it. */
export const CONTROL_PORT = 0;

/** A player in a relayed game: their address, and the seat they play from, the account's name or `guest`. */
export type RelayPeer = { address: string; seat: string };

/**
 * Who plays in a relayed game, as the relay says it to a player: their own address (`you`), the
 * host's, the player seated longest (`host`), and every player, them too, by address.
 */
export type RelayRoster = { you: string; host: string; players: RelayPeer[] };

/** What the relay tells a player: who plays (`roster`), or that they may not play, and why (`refused`). */
type RelayControl = ({ type: 'roster' } & RelayRoster) | { type: 'refused'; reason: string };

/** The datagram `data` from port `from` to port `to`, framed for a relayed game's link with the address `ip`: whom it is for, or from. */
export function relayFrame(ip: number, from: number, to: number, data: Uint8Array): Uint8Array {
  if (data.length > MAX_DATAGRAM) throw new Error(`a datagram of ${data.length} bytes is longer than a frame carries`);
  const framed = new Uint8Array(RELAY_HEADER + data.length);
  new DataView(framed.buffer).setUint32(0, ip >>> 0);
  framed.set([from >> 8, from & 255, to >> 8, to & 255], 4);
  framed.set(data, RELAY_HEADER);
  return framed;
}

/** The address a relayed game's frame starts with, or undefined for one too short to be a frame. */
export function relayAddress(framed: Uint8Array): number | undefined {
  return framed.length < RELAY_HEADER ? undefined : new DataView(framed.buffer, framed.byteOffset, 4).getUint32(0);
}

/** Set the address a relayed game's frame starts with, in place: the relay turns whom a datagram is for into whom it is from. */
export function setRelayAddress(framed: Uint8Array, ip: number): void {
  new DataView(framed.buffer, framed.byteOffset, 4).setUint32(0, ip >>> 0);
}

/** The address and the datagram a relayed game's frame carries, or undefined for one too short to be a frame. */
export function unrelayFrame(framed: Uint8Array): { ip: number; datagram: Datagram } | undefined {
  const ip = relayAddress(framed);
  const datagram = ip === undefined ? undefined : unframe(framed.subarray(4));
  return ip === undefined || !datagram ? undefined : { ip, datagram };
}

/** The relay's word `control` to a player, framed for their link. */
export const controlFrame = (control: RelayControl): Uint8Array =>
  relayFrame(addressNumber(SERVER_ADDRESS), CONTROL_PORT, CONTROL_PORT, new TextEncoder().encode(JSON.stringify(control)));

/**
 * A player's network in a relayed game. `link` sends a frame up the player's link to the relay;
 * each message that comes down it is handed to `receive`. It is a `Network` an engine sends and reads
 * on as on any other, with the player's own address (`self`), the host's (`host`) and who plays
 * (`players`), which the relay's roster says (`roster`): `seated` settles once the first one has
 * come, or the relay refused the player. A datagram the engine sends to its own address comes back to
 * it without leaving. Its sockets keep what comes until the engine reads it, as many datagrams as a
 * level's loading takes (`RELAY_QUEUE`).
 */
export class RelayNetwork extends Network {
  readonly #link: (framed: Uint8Array) => void;
  #roster?: RelayRoster;
  readonly #listeners = new Set<(players: RelayPeer[]) => void>();
  readonly #seated = Promise.withResolvers<number>();

  constructor(link: (framed: Uint8Array) => void, pump?: () => void) {
    super(() => undefined, pump, RELAY_QUEUE);
    this.#link = link;
    // Nobody need wait for it; whoever does sees the refusal.
    this.#seated.promise.catch(() => undefined);
  }

  /** The player's own address, once the relay has said it. */
  get self(): number | undefined {
    return this.#roster && addressNumber(this.#roster.you);
  }

  /** The host's address, the player seated longest, once the relay has said it. */
  get host(): number | undefined {
    return this.#roster && addressNumber(this.#roster.host);
  }

  /** Who plays, the player too, by address, as the relay's last roster said. */
  get players(): RelayPeer[] {
    return this.#roster?.players ?? [];
  }

  /** The relay's last roster, once it has said one. */
  get roster(): RelayRoster | undefined {
    return this.#roster;
  }

  /** Settles with the player's own address once the relay has seated them; rejects with why when it refused them. */
  get seated(): Promise<number> {
    return this.#seated.promise;
  }

  /** Call `listener` with who plays each time someone sits down or leaves; answers a function that stops it. */
  onRoster(listener: (players: RelayPeer[]) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The engine sends `data` from its socket at `from` to `ip`'s port `to`: another player's address, or `BROADCAST_ADDRESS`. */
  override send(from: number, ip: number, to: number, data: Uint8Array): void {
    const self = this.self;
    if (self !== undefined && ip >>> 0 === self) this.deliver(self, { from, to, data: data.slice() });
    else this.#link(relayFrame(ip, from, to, data));
  }

  /** A message came down the link: a datagram from another player, for its socket, or the relay's word. */
  receive(framed: Uint8Array): void {
    const relayed = unrelayFrame(framed);
    if (!relayed) return;
    const { ip, datagram } = relayed;
    if (ip === addressNumber(SERVER_ADDRESS) && datagram.from === CONTROL_PORT && datagram.to === CONTROL_PORT) this.#heard(datagram.data);
    else this.deliver(ip, datagram);
  }

  #heard(data: Uint8Array): void {
    let control: RelayControl;
    try {
      control = JSON.parse(new TextDecoder().decode(data)) as RelayControl;
    } catch {
      return;
    }
    if (control.type === 'refused') {
      this.#seated.reject(new Error(control.reason));
      return;
    }
    if (control.type !== 'roster') return;
    const { type: _, ...roster } = control;
    this.#roster = roster;
    this.#seated.resolve(addressNumber(roster.you));
    for (const listener of this.#listeners) listener(roster.players);
  }
}

/** A hosted game's folder, in the servers folder `servers`. */
export const serverPath = (servers: string, id: string): string => `${servers}/${id}`;

/**
 * A hosted game's socket node, which the service running it listens on and each player connects to:
 * here, where a game's page reads it, rather than with the rest of a hosted game's files
 * (`servers.ts`), which read the game modules with the server's commands.
 */
export const serverSocket = (servers: string, id: string): string => `${serverPath(servers, id)}/socket`;
