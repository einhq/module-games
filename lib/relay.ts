/**
 * Relayed games: no game runs on the server, which passes each player's datagrams on to the others.
 * Each game's relay runs in a worker of its own (`relay-worker.ts`), which is given each player's
 * port as they sit down, so a busy EiN never holds up a game. Here, in EiN's thread, is what the
 * service decides: who has room to play, and who does.
 *
 * What a relay does with a datagram is its code's, a file that default-exports a `MakeRelay`: games'
 * own (`peers.ts`), or another module's for a network its games already speak. The worker is handed
 * the code by its path in EiN's tree and runs that file alone, so it imports nothing but types; the
 * network's functions (`@games/net`) come to it as an argument.
 */
import type { Command } from '@ein/client';
import type { ServerInfo } from './api.ts';
import type { HostedGame, ServerEngine, ServerIo } from './host.ts';
import { addressText, controlFrame } from './net.ts';
import { codeUrl, LIB } from './worker-code.ts';

/** The network's functions, as a relay is handed them. */
export type RelayNet = typeof import('./net.ts');

/** One game's relay, in its worker. */
type Relay = {
  /** The player at `ip` sat down in seat `seat`; nothing they sent has been delivered yet. */
  sat?(ip: number, seat: string): void;
  /** A frame the player at `ip` sent: the relay's to keep and to change. */
  deliver(ip: number, framed: Uint8Array): void;
  /** The player at `ip` left, everything they sent delivered. */
  left?(ip: number): void;
};

/** Makes a game's relay; `send` sends a frame to the player at `ip`, and drops it when nobody plays there. */
export type MakeRelay = (net: RelayNet, send: (ip: number, framed: Uint8Array) => void) => Relay;

/** A relay's code: its path in EiN's tree, and the frame that tells a player they may not play, for a game that can read one. */
type RelayCode = { path: string; refusal?: (reason: string) => Uint8Array };

/** What the service tells the worker: to start, that the player at `ip` sat down in seat `seat`, their frames over `port`, or that they left. */
export type ToRelay =
  | { type: 'start'; net: string; code: string }
  | { type: 'sat'; ip: number; seat: string; port: MessagePort }
  | { type: 'left'; ip: number };

/** What the worker tells the service: that the relay runs. */
export type FromRelay = { type: 'started' };

/** The relay of games whose players play peer to peer (`transport: 'relay'`). */
const PEERS: RelayCode = { path: `${LIB}/peers.ts`, refusal: (reason) => controlFrame({ type: 'refused', reason }) };

/** How often the service is told who plays. */
const STATUS_MS = 2_000;

/**
 * Runs each game with a relay of `code`. It seats as many players as the game was hosted for, and as
 * many more to watch as its module says (`watchers`).
 */
export function relayEngine(cmd: Command, code: RelayCode = PEERS): ServerEngine {
  return { start: (info, io) => startRelay(cmd, code, info, io) };
}

/** Start a relay of `code` in its worker for the game `info`; resolves once it runs, rejects with why it did not start. */
async function startRelay(cmd: Command, code: RelayCode, info: ServerInfo, io: ServerIo): Promise<HostedGame> {
  const urls: string[] = [];
  try {
    const [net, relay, own] = await Promise.all([codeUrl(cmd, `${LIB}/net.ts`, urls), codeUrl(cmd, code.path, urls), codeUrl(cmd, `${LIB}/relay-worker.ts`, urls)]);
    const worker = new Worker(own, { type: 'module' });
    const tell = (message: ToRelay, transfer: Transferable[] = []) => worker.postMessage(message, transfer);
    const started = Promise.withResolvers<void>();
    worker.onmessage = (_: MessageEvent<FromRelay>) => started.resolve();
    worker.onerror = (event) => {
      event.preventDefault();
      worker.terminate();
      started.reject(new Error(event.message));
    };
    tell({ type: 'start', net, code: relay });
    await started.promise;

    /** Who plays, by address, in the order they sat down. */
    const seats = new Map<number, string>();
    const status = () => io.status(info.map, [...seats].sort(([a], [b]) => a - b).map(([ip, seat]) => ({ name: seat, address: addressText(ip) })));
    const timer = setInterval(status, STATUS_MS);
    const stop = () => {
      clearInterval(timer);
      worker.terminate();
    };
    worker.onerror = (event) => {
      event.preventDefault();
      stop();
      io.ended(event.message);
    };
    return {
      seated: (ip, seat) => {
        if (seats.size >= info.maxPlayers + (info.watchers ?? 0)) {
          const reason = info.watchers
            ? `the game has room for ${info.maxPlayers} players and ${info.watchers} more to watch, and that many are in it`
            : `the game has room for ${info.maxPlayers} players, and that many play`;
          if (code.refusal) io.send(ip, code.refusal(reason));
          return reason;
        }
        seats.set(ip, seat);
        status();
        return undefined;
      },
      carry: (ip, port) => tell({ type: 'sat', ip, seat: seats.get(ip) ?? '', port }, [port]),
      left: (ip) => {
        if (!seats.delete(ip)) return;
        tell({ type: 'left', ip });
        status();
      },
      stop,
    };
  } finally {
    // The worker has imported them by the time it says it started, or failed.
    urls.forEach((url) => URL.revokeObjectURL(url));
  }
}
