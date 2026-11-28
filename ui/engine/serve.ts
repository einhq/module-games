/**
 * A game's engine in its module's Web Worker: `serveEngine` runs the worker's side of the protocol
 * (`messages.ts`) around an `Engine` the game module writes, so the engine only starts, runs a
 * frame, draws, mixes and takes input. Nothing here touches the DOM or shared memory.
 */
import type { Received } from '../../lib/net.ts';
import type { Delivered, FromEngine, MusicSink, StartMessage, ToEngine, Written } from './messages.ts';
import { SoundClock } from './sound.ts';

/** The worker's end of the channel to its page: the worker's global scope, or a stand-in. */
export type EnginePort = {
  postMessage(message: FromEngine, transfer: Transferable[]): void;
  onmessage: ((event: MessageEvent<ToEngine>) => void) | null;
  close(): void;
};

/**
 * The game's network in the worker, as `Network` from `@games/net` is on the page: the page
 * carries the datagrams, handing over at each tick those that came for the game's sockets, which
 * wait here until the engine reads them, and sending what the engine sends. An Emscripten engine's
 * `net_ein.c` calls it as `Module.einNet`.
 */
export class EngineNetwork {
  readonly #sockets = new Map<number, Received[]>();
  #nextPort = 50000;

  constructor(private readonly tell: (message: FromEngine, transfer?: Transferable[]) => void) {}

  /** Open the socket at `port`, or at a free port when it is 0; answers its port. */
  open(port: number): number {
    if (port === 0) {
      while (this.#sockets.has(this.#nextPort)) this.#nextPort = this.#nextPort >= 65000 ? 50000 : this.#nextPort + 1;
      port = this.#nextPort++;
    }
    if (!this.#sockets.has(port)) {
      this.#sockets.set(port, []);
      this.tell({ type: 'net-open', port });
    }
    return port;
  }

  close(port: number): void {
    if (this.#sockets.delete(port)) this.tell({ type: 'net-close', port });
  }

  /** Send `data` from the socket at `from` to `ip`'s port `to`. The bytes are copied, so the engine may reuse its buffer. */
  send(from: number, ip: number, to: number, data: Uint8Array): void {
    const copy = data.slice();
    this.tell({ type: 'net-send', from, ip, to, data: copy }, [copy.buffer]);
  }

  /** The next datagram for the socket at `port`, if one waits. */
  recv(port: number): Received | undefined {
    return this.#sockets.get(port)?.shift();
  }

  /** How many datagrams wait for the socket at `port`. */
  waiting(port: number): number {
    return this.#sockets.get(port)?.length ?? 0;
  }

  /** A datagram the page handed over: kept for its socket when that is open, else dropped. */
  deliver({ to, ...datagram }: Delivered): void {
    this.#sockets.get(to)?.push(datagram);
  }
}

/**
 * What an engine is started with: the start message's files and settings, with the module's own
 * `payload`, and the page's services. `log` prints a line; `keep` hands the page files of the
 * player's the game wrote; `network` is there when the game plays online, and `music` when the
 * page plays the game's music. `end` says the game ended outside a tick, as an engine whose main
 * loop runs on its own does: with nothing or Emscripten's `ExitStatus` of 0 on Quit, with the error
 * otherwise.
 */
export type Boot<P = unknown> = Omit<StartMessage<P>, 'type' | 'music' | 'online'> & {
  log(line: string): void;
  keep(written: Written): void;
  network?: EngineNetwork;
  music?: MusicSink;
  end(error?: unknown): void;
};

/**
 * A game's engine, as its module writes it for `serveEngine`. The worker runs one game: `boot`
 * once, then a `tick` each time the page asks, at most one at a time, with the input in between,
 * in the order it came. Calls are never made while a `tick` that answers a promise is running, so
 * an engine that yields with ASYNCIFY until its next frame is not called while it is unwound.
 * Anything that throws, `ExitStatus` included, ends the game.
 */
export type Engine<P = unknown> = {
  /** Load the engine and start the game; the page is told it started once this resolves. */
  boot(boot: Boot<P>): void | Promise<void>;
  /** Run the game on by a frame, or by the time since the last tick. */
  tick(): void | Promise<void>;
  /** The frame drawn since the last time it was asked, as a picture to hand over; nothing when none was. */
  frame(): ImageBitmap | undefined;
  /** The next `frames` frames of sound at the page's sample rate (`Boot.sampleRate`), interleaved 16-bit stereo. */
  sound?(frames: number): Int16Array<ArrayBuffer> | undefined;
  /** A key of the engine's own numbering went down or up. */
  key?(pressed: boolean, key: number): void;
  /** A character was typed, for a game's text fields and console. */
  char?(character: number): void;
  mouse?(dx: number, dy: number): void;
  /** A mouse button of the engine's own numbering went down or up. */
  button?(pressed: boolean, button: number): void;
  /** Whatever else the module's page posts (`{ type: 'input', data }`), such as a gamepad's buttons. */
  input?(data: unknown): void;
  /** Whether a menu of the game's or its console is up. */
  menu?(): boolean;
  /** Whether the game is to be shown fullscreen, as its own video menu sets it. */
  fullscreen?(): boolean;
  setFullscreen?(on: boolean): void;
  /**
   * Write the player's settings: the page asks as it closes or stops the game, and the worker does
   * each time a menu or the console closes, where settings change.
   */
  keep?(): void;
  /** Leave the hosted game, telling its server. */
  disconnect?(): void;
};

/** Emscripten's end of a program, which it throws from `exit()`: `status` 0 is Quit. */
export type ExitStatus = { name: 'ExitStatus'; status: number };

export const isExitStatus = (error: unknown): error is ExitStatus => (error as ExitStatus | null)?.name === 'ExitStatus';

/** An `ExitStatus` of `status`, as an engine's `onExit` hands `Boot.end`. */
export const exitStatus = (status: number): ExitStatus => ({ name: 'ExitStatus', status });

/** What an error ends a game with: Quit, or the message to show. */
export function outcome(error: unknown): { quit: true } | { error: string } {
  if (error === undefined || (isExitStatus(error) && error.status === 0)) return { quit: true };
  if (isExitStatus(error)) return { error: `the game exited with status ${error.status}` };
  return { error: String((error as Error | null)?.message ?? error) };
}

/**
 * Run `engine` in this worker until the page stops it: each message from the page, in order, the
 * next only once the one before is done. A `tick` delivers the datagrams that came, runs the engine
 * a frame, and answers with the frame, the sound due since the last tick (`SoundClock`), and the
 * state of its menus and fullscreen; as a menu closes, the player's settings are written (`keep`).
 * `stop` ends the worker. `port` is the worker's own scope unless given.
 */
export function serveEngine<P>(engine: Engine<P>, port: EnginePort = globalThis as unknown as EnginePort): void {
  const tell = (message: FromEngine, transfer: Transferable[] = []) => port.postMessage(message, transfer);
  let running = false;
  let ended = false;
  let clock: SoundClock | undefined;
  let network: EngineNetwork | undefined;
  let inMenu = false;

  const end = (error?: unknown) => {
    if (ended) return;
    ended = true;
    running = false;
    tell({ type: 'ended', ...outcome(error) });
  };

  const start = async (message: StartMessage<P>) => {
    const { type: _, music, online, ...given } = message;
    network = online ? new EngineNetwork(tell) : undefined;
    const sink: MusicSink | undefined = music
      ? {
        play: (track, looping) => tell({ type: 'music', call: 'play', track, looping }),
        stop: () => tell({ type: 'music', call: 'stop' }),
        pause: (paused) => tell({ type: 'music', call: 'pause', paused }),
        volume: (level) => tell({ type: 'music', call: 'volume', level }),
      }
      : undefined;
    await engine.boot({
      ...given,
      log: (line) => tell({ type: 'log', line }),
      keep: ({ files, folder }) => tell({ type: 'wrote', files, ...(folder !== undefined ? { folder } : {}) }),
      ...(network ? { network } : {}),
      ...(sink ? { music: sink } : {}),
      end,
    });
    if (ended) return;
    if (given.sampleRate) clock = new SoundClock(given.sampleRate, performance.now());
    running = true;
    tell({ type: 'started', fullscreen: !!engine.setFullscreen });
  };

  const tick = async (datagrams: Delivered[]) => {
    for (const datagram of datagrams) network?.deliver(datagram);
    await engine.tick();
    if (!running) return;
    const transfer: Transferable[] = [];
    const frame = engine.frame();
    if (frame) transfer.push(frame);
    const due = clock?.due(performance.now()) ?? 0;
    const sound = due > 0 ? engine.sound?.(due) : undefined;
    if (sound) transfer.push(sound.buffer);
    const menu = engine.menu?.() ?? false;
    tell({ type: 'ticked', ...(frame ? { frame } : {}), ...(sound ? { sound } : {}), menu, fullscreen: engine.fullscreen?.() ?? false }, transfer);
    if (inMenu && !menu) engine.keep?.();
    inMenu = menu;
  };

  const handle = async (message: ToEngine<P>) => {
    if (message.type === 'stop') {
      tell({ type: 'stopped' });
      port.close();
      return;
    }
    if (message.type === 'start') {
      await start(message);
      return;
    }
    if (!running) return;
    switch (message.type) {
      case 'tick':
        return await tick(message.datagrams);
      case 'key':
        return engine.key?.(message.pressed, message.key);
      case 'char':
        return engine.char?.(message.character);
      case 'mouse':
        return engine.mouse?.(message.dx, message.dy);
      case 'button':
        return engine.button?.(message.pressed, message.button);
      case 'input':
        return engine.input?.(message.data);
      case 'keep':
        return engine.keep?.();
      case 'disconnect':
        return engine.disconnect?.();
      case 'fullscreen':
        return engine.setFullscreen?.(message.on);
    }
  };

  let queue = Promise.resolve();
  port.onmessage = ({ data }) => {
    queue = queue.then(() => handle(data as ToEngine<P>)).catch(end);
  };
}
