/**
 * The page's side of a game whose engine runs in its module's worker (`serveEngine`): the
 * `RunningGame` the games page drives, made of messages to and from the worker. Nothing here
 * imports the shell's kit, so tests drive it with a stand-in worker.
 */
import type { RunningGame, StartOptions } from '../adapter.ts';
import type { Delivered, FromEngine, InputMessage, LazyFile, MusicSink, StartMessage, ToEngine, WholeFile } from './messages.ts';
import { SoundQueue } from './sound.ts';

/** The sound kept waiting to be played, at most, in seconds: more is late, and the oldest is dropped. */
const MAX_QUEUED = 0.2;

/** How long a worker told to stop has to finish what it was asked before it, in milliseconds; then it is ended. */
const STOP_GRACE = 5000;

/** The frame's size until the engine has drawn one. */
const FIRST_SIZE = { width: 640, height: 480 };

/** Post an input message to the engine, transferring `transfer`. */
export type PostInput = (message: InputMessage, transfer?: Transferable[]) => void;

/**
 * How the game takes the keys, the mouse's buttons and its wheel: what it posts to its engine for
 * each, and whether it takes it, as `RunningGame` answers. `mouse` posts the movement as it is
 * unless given. `step`, when given, is called each animation frame before the tick is sent, to post
 * what the engine reads at each frame rather than as it happens, such as a gamepad's buttons.
 */
export type Controls = Pick<RunningGame, 'key' | 'button' | 'wheel'> & { mouse?(dx: number, dy: number): void; step?(): void };

/**
 * What a game module starts its engine's worker with: `payload`, its own start message for its
 * engine (`Boot.payload` there); the game's files, `lazy` ones read from EiN as the engine asks
 * and `files` handed over whole, the player's kept ones among them; its music, the files of a CD's
 * tracks (`Sound.music`), when it has any; and its `controls`.
 */
export type EngineStart<P = unknown> = {
  payload: P;
  lazy?: LazyFile[];
  files?: WholeFile[];
  music?: { folder: string; tracks: Record<number, string> };
  controls(post: PostInput): Controls;
};

/** What of the games page's `StartOptions` a worker's game uses. */
export type WorkerGameOptions = Pick<StartOptions, 'sound' | 'log' | 'onKeep' | 'online'>;

/** The page's end of the worker: a `Worker`, or a stand-in. */
export type WorkerPort = {
  postMessage(message: ToEngine, transfer: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<FromEngine>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
};

/** What Quit ends a game with, as `quitted` recognises it: Emscripten's `ExitStatus` for exit(0). */
const quit = () => Object.assign(new Error('the game quit'), { name: 'ExitStatus', status: 0 });

/**
 * Start a game in `worker` and answer it running once the engine has started; a game that fails to
 * start throws, and the worker is ended.
 *
 * Each animation frame the page sends the worker a tick, with the datagrams that came for the
 * game's sockets through `online.network`, but never a second before the first is answered, so a
 * slow engine is not flooded; the frame it answers with is painted (`paint`), and `menu()` and
 * `fullscreen()` say what the last answer did, for an engine that keeps fullscreen itself; for one
 * that does not, the page does (`useGameInput`). The sound it mixes is played from a short queue
 * (`SoundQueue`), its music by the page's player, and the files it writes go to `onKeep`. `stop()`
 * tells the worker to end once it has done what it was asked before, `keep()` and `disconnect()`
 * among them.
 */
export async function driveWorker<P>(
  worker: WorkerPort,
  start: EngineStart<P>,
  { sound, log, onKeep, online }: WorkerGameOptions,
  screen: { width: number; height: number },
): Promise<RunningGame> {
  const post = (message: ToEngine<P>, transfer: Transferable[] = []) => worker.postMessage(message as ToEngine, transfer);
  const started = Promise.withResolvers<void>();
  const player: MusicSink | undefined = start.music && sound?.music(start.music.folder, start.music.tracks);
  const queue = new SoundQueue(Math.round((sound?.context.sampleRate ?? 0) * MAX_QUEUED));
  /** The sockets the game opened, whose datagrams each tick hands over. */
  const ports = new Set<number>();
  let frame: ImageBitmap | undefined;
  let frames = 0;
  let ticking = false;
  let menu = false;
  let fullscreen = false;
  // Whether the engine keeps fullscreen itself, as its own video menu sets it; else the page does.
  let ownFullscreen = false;
  let ended: Error | undefined;
  let stopped = false;
  let grace: ReturnType<typeof setTimeout> | undefined;

  const finish = (error: Error) => {
    ended ??= error;
    ticking = false;
    started.reject(error);
  };
  const close = () => {
    clearTimeout(grace);
    worker.terminate();
  };
  worker.onmessage = ({ data: message }) => {
    switch (message.type) {
      case 'started':
        ownFullscreen = message.fullscreen;
        started.resolve();
        break;
      case 'log':
        log(message.line);
        break;
      case 'wrote':
        onKeep?.({ files: message.files, ...(message.folder !== undefined ? { folder: message.folder } : {}) });
        break;
      case 'net-open':
        online?.network.open(message.port);
        ports.add(message.port);
        break;
      case 'net-close':
        online?.network.close(message.port);
        ports.delete(message.port);
        break;
      case 'net-send':
        online?.network.send(message.from, message.ip, message.to, message.data);
        break;
      case 'music':
        if (message.call === 'play') player?.play(message.track, message.looping);
        else if (message.call === 'stop') player?.stop();
        else if (message.call === 'pause') player?.pause(message.paused);
        else player?.volume(message.level);
        break;
      case 'ticked':
        ticking = false;
        menu = message.menu;
        fullscreen = message.fullscreen;
        if (message.frame) {
          if (stopped) message.frame.close();
          else {
            frame?.close();
            frame = message.frame;
            frames++;
          }
        }
        if (message.sound && !stopped) queue.push(message.sound);
        break;
      case 'ended':
        finish(message.quit ? quit() : new Error(message.error ?? 'the game stopped'));
        break;
      case 'stopped':
        close();
        break;
    }
  };
  worker.onerror = (event) => {
    event.preventDefault();
    finish(new Error(event.message || 'the game stopped'));
  };
  worker.onmessageerror = () => finish(new Error('the game sent what the page cannot read'));

  const message: StartMessage<P> = {
    type: 'start',
    payload: start.payload,
    lazy: start.lazy ?? [],
    files: start.files ?? [],
    screen,
    ...(sound ? { sampleRate: sound.context.sampleRate } : {}),
    music: !!player,
    online: !!online,
  };
  post(message);
  try {
    await started.promise;
  } catch (error) {
    close();
    throw error;
  }

  sound?.effects((left, right) => queue.pull(left, right));
  const controls = start.controls((input, transfer) => post(input, transfer));

  return {
    width: () => frame?.width ?? FIRST_SIZE.width,
    height: () => frame?.height ?? FIRST_SIZE.height,
    frames: () => frames,
    paint(context) {
      if (frame) context.drawImage(frame, 0, 0);
    },
    step() {
      if (ended) throw ended;
      if (ticking || stopped) return;
      controls.step?.();
      ticking = true;
      const datagrams: Delivered[] = [];
      for (const port of online ? ports : []) {
        for (let datagram = online!.network.recv(port); datagram; datagram = online!.network.recv(port)) datagrams.push({ ...datagram, to: port });
      }
      post({ type: 'tick', datagrams });
    },
    key: controls.key,
    button: controls.button,
    wheel: controls.wheel,
    mouse: controls.mouse ?? ((dx, dy) => post({ type: 'mouse', dx, dy })),
    keep: () => post({ type: 'keep' }),
    disconnect: () => post({ type: 'disconnect' }),
    stop() {
      if (stopped) return;
      stopped = true;
      post({ type: 'stop' });
      grace = setTimeout(() => worker.terminate(), STOP_GRACE);
      player?.stop();
      queue.clear();
      frame?.close();
      frame = undefined;
    },
    menu: () => menu,
    ...(ownFullscreen ? { fullscreen: () => fullscreen, setFullscreen: (on: boolean) => post({ type: 'fullscreen', on }) } : {}),
  };
}

/**
 * Controls for an engine that takes everything as its keys: a key by `key(code)`, a mouse button
 * by `button(button)`, each its engine's number for it or nothing for one it does not take, and the
 * wheel as its keys `wheel.up` and `wheel.down` pressed and let go.
 */
export function keyControls(
  post: PostInput,
  map: { key(code: string): number | undefined; button?(button: number): number | undefined; wheel?: { up: number; down: number } },
): Controls {
  const press = (pressed: boolean, key: number | undefined): boolean => {
    if (key === undefined) return false;
    post({ type: 'key', pressed, key });
    return true;
  };
  return {
    key: (pressed, code) => press(pressed, map.key(code)),
    button: (pressed, button) => press(pressed, map.button?.(button)),
    wheel(up) {
      const key = map.wheel && (up ? map.wheel.up : map.wheel.down);
      press(true, key);
      press(false, key);
    },
  };
}
