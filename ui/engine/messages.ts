/**
 * What a game's page and its engine's worker tell each other: the protocol between `@games/worker`,
 * which the page uses, and `@games/engine`, which the worker runs. Everything goes by
 * `postMessage`, with buffers and frames transferred; nothing is shared memory, so a game runs the
 * same whether or not the page is cross-origin isolated.
 *
 * Import-free but for types, and free of the DOM's, so the page, the worker and the tests read it
 * alike; the files and music of `@games/adapter`'s contract are defined here for that.
 */
import type { ServerInfo } from '../../lib/api.ts';
import type { Received, RelayRoster } from '../../lib/net.ts';

/** One of the files a game keeps: its path in the player's saves folder of the game (`s0.sav`, `save/s1/game.ssv`), and its bytes. */
export type Kept = { name: string; data: Uint8Array<ArrayBuffer> };

/**
 * What the game wrote at once: a file, or a save slot's folder (`folder`, `save/s1`) with all its
 * files, which replace whatever was kept of the slot before.
 */
export type Written = { files: Kept[]; folder?: string };

/** What a game's engine calls to play music from files, a track at a time. */
export type MusicSink = {
  play(track: number, looping: boolean): void;
  stop(): void;
  pause(paused: boolean): void;
  volume(level: number): void;
};

/** A file the engine is given whole: its path in the engine's file system, and its bytes. */
export type WholeFile = { path: string; data: Uint8Array<ArrayBuffer> };

/**
 * A file the engine reads from EiN as it asks, a piece at a time: its path in the engine's file
 * system, its URL (`fileUrl` of its EiN path) and its size in bytes, which is asked of EiN when not
 * given.
 */
export type LazyFile = { path: string; url: string; size?: number };

/** A datagram for one of the game's sockets: who sent it (`ip`, `port`), the socket's port (`to`), and its bytes. */
export type Delivered = Received & { to: number };

/** A call of the game's to the page's music player (`MusicSink`). */
export type MusicCall =
  | { call: 'play'; track: number; looping: boolean }
  | { call: 'stop' }
  | { call: 'pause'; paused: boolean }
  | { call: 'volume'; level: number };

/**
 * Start the engine. `payload` is the game module's own, what its engine needs to start the game:
 * its build's URLs, its command line, whether it plays its demos. `lazy` and `files` are the game's
 * files and the player's kept ones; `screen` is the screen's size in its pixels, for an engine
 * that draws at it; `sampleRate` the page's, when the game has sound; `music` whether the page plays
 * its music, and `online` whether it has a network, the page's: a server it joins, or every server of the game.
 * `relay` is who plays, for a relayed game. `lobby`, for a relayed game whose own menus join the
 * games hosted of it, is the running ones, and `joined` the one it plays in from the start.
 */
export type StartMessage<P = unknown> = {
  type: 'start';
  payload: P;
  lazy: LazyFile[];
  files: WholeFile[];
  screen: { width: number; height: number };
  sampleRate?: number;
  music: boolean;
  online: boolean;
  relay?: RelayRoster;
  lobby?: ServerInfo[];
  joined?: ServerInfo;
};

/**
 * What a tick brings beside its datagrams, each only when it changed since the last: in a relayed
 * game, who plays (`relay`; `null` once the game plays in none); the games hosted of a game with a
 * lobby (`lobby`); the hosted game it plays in now (`joined`; `null` once it left), or why the one it
 * asked to join could not be joined (`failed`).
 */
export type TickNews = { relay?: RelayRoster | null; lobby?: ServerInfo[]; joined?: ServerInfo | null; failed?: string };

/**
 * What the page's controls tell the engine between ticks, in order: a key of the engine's (`key`,
 * its own number for it), a character typed, the mouse moved or a button of it, or anything else
 * the module's engine takes (`input`, such as a gamepad's buttons).
 */
export type InputMessage =
  | { type: 'key'; pressed: boolean; key: number }
  | { type: 'char'; character: number }
  | { type: 'mouse'; dx: number; dy: number }
  | { type: 'button'; pressed: boolean; button: number }
  | { type: 'input'; data: unknown };

/**
 * What the page tells the worker: start; run a frame (`tick`), with the datagrams that came for
 * the game since the last and, in a relayed game, who plays now when that changed since (`relay`);
 * input; write the player's settings now (`keep`); leave the hosted game (`disconnect`); go
 * fullscreen or not; stop, once all that came before is done.
 */
export type ToEngine<P = unknown> =
  | StartMessage<P>
  | ({ type: 'tick'; datagrams: Delivered[] } & TickNews)
  | InputMessage
  | { type: 'keep' }
  | { type: 'disconnect' }
  | { type: 'fullscreen'; on: boolean }
  | { type: 'stop' };

/**
 * What a tick came to: the frame drawn, when a new one was; the sound mixed since the last tick,
 * interleaved 16-bit stereo at the page's sample rate; and whether a menu or the console is up and
 * the frame fullscreen.
 */
export type Ticked = { type: 'ticked'; frame?: ImageBitmap; sound?: Int16Array<ArrayBuffer>; menu: boolean; fullscreen: boolean };

/**
 * What the worker tells the page: the engine started, and whether it keeps a fullscreen setting of its
 * own (`Engine.setFullscreen`); what it is doing while it starts; its line of itself while it runs (`status`); a line the game printed; files of the
 * player's it wrote, one or a save slot's `folder` with all of its; a socket it opened or closed,
 * and a datagram it sends; that it joins a hosted game of its lobby, or leaves the one it plays in; a music call; a tick's outcome; or that the game ended, on Quit
 * (`quit`) or with an error; or that it has done all it was asked before `stop` and ends.
 */
/** What a game says while it starts: what it is doing, how far it has come (0 to 1), and the bytes it has fetched from EiN. */
export type Progress = { label?: string; fraction?: number; fetched?: number };

export type FromEngine =
  | { type: 'started'; fullscreen: boolean }
  | ({ type: 'progress' } & Progress)
  | { type: 'status'; line: string }
  | { type: 'log'; line: string }
  | { type: 'wrote'; files: Kept[]; folder?: string }
  | { type: 'net-open'; port: number }
  | { type: 'net-close'; port: number }
  | { type: 'net-send'; from: number; ip: number; to: number; data: Uint8Array }
  | { type: 'lobby-join'; id: string }
  | { type: 'lobby-leave' }
  | ({ type: 'music' } & MusicCall)
  | Ticked
  | { type: 'ended'; quit?: boolean; error?: string }
  | { type: 'stopped' };
