/**
 * What an engine built with Emscripten needs in its worker, beside `serveEngine`: its glue and wasm
 * loaded, the game's files in its file system, some read from EiN as it asks, the page's services
 * on `Module` where the engine's platform layer calls them, and its command line, sound and frames
 * from its memory.
 *
 * The engine is built as an ES module (`-sMODULARIZE -sEXPORT_ES6`) without running its `main`
 * (`-sINVOKE_RUN=0`), with `FS` and the heap views it uses exported, and a platform layer of its
 * own: SDL's browser port listens to the page's DOM events, which a worker has none of.
 */
import type { Boot } from './serve.ts';
import { exitStatus } from './serve.ts';
import { ChangedFiles } from './files.ts';
import { KeptPieces, sizeOf } from './pieces.ts';

/** A read of Emscripten's file system: into `buffer` at `offset`, `length` bytes from `position`; answers how many it read. */
type StreamRead = (stream: unknown, buffer: Int8Array, offset: number, length: number, position: number) => number;

/** The part of Emscripten's `FS` the kit uses. */
export type EmscriptenFS = {
  writeFile(path: string, data: Uint8Array): void;
  readFile(path: string): Uint8Array<ArrayBuffer>;
  readdir(path: string): string[];
  mkdirTree(path: string): void;
  isDir(mode: number): boolean;
  stat(path: string): { mode: number };
  lookupPath(path: string): { node: { usedBytes: number; stream_ops: { read: StreamRead } } };
};

/** What an Emscripten build gives back once its wasm runs, as far as the kit uses it. */
export type EmscriptenModule = {
  FS: EmscriptenFS;
  HEAPU8: Uint8Array<ArrayBuffer>;
  HEAP16: Int16Array<ArrayBuffer>;
  HEAPU32: Uint32Array<ArrayBuffer>;
  _malloc(bytes: number): number;
  _free?(at: number): void;
  stringToNewUTF8(text: string): number;
};

/** An Emscripten build by the URLs of its ES-module glue and its wasm (`fileUrl` of their EiN paths). */
export type EmscriptenBuild = { glue: string; wasm: string };

/** The bytes a lazily read file is fetched in, unless told otherwise. */
export const CHUNK = 1 << 20;

/** How long after a read one that goes on from it is a stream's, played as it is read, rather than the same read's next part. */
const PACED_MS = 10;

/** How many reads a lazy file remembers, for a stream's next read to go on from among others'. */
const RECENT = 8;

/** Each lazy file's background fetch of the pieces holding a range of its bytes, by its path in the engine's file system. */
const lazyFiles = new Map<string, (from: number, to: number) => Promise<void>>();

/**
 * Fetch in the background, between the engine's ticks, the pieces of the lazy file at `path` that
 * hold its bytes from `from` up to `to` and are not here yet, so the engine finds them here when it
 * reads them: for an engine that knows what it will read soon, a player's model it has been told of.
 * Resolves once each is in, or given up, read by the engine first or failed; a path that is no lazy
 * file has nothing to fetch.
 */
export function fetchAhead(path: string, from: number, to: number): Promise<void> {
  return lazyFiles.get(path)?.(from, to) ?? Promise.resolve();
}

/**
 * The file at `url` as a file at `path` of the engine's file system that is read from EiN: each
 * read takes the pieces of `chunk` bytes it falls in, each fetched once with a synchronous range
 * request, which only a worker may make, and kept. Only what the game reads is downloaded. Without
 * `size`, the first piece is fetched now and its `Content-Range` says it; a server that answers
 * with the whole file gives it all at once. `hooks` may have the pieces read before, which need no
 * request, keep each piece fetched, and hear how many bytes each fetch brought.
 *
 * The engine waits for each synchronous request, the whole game with it, so a stream it plays as it
 * reads, a game's music say, would stop the game each time it reached a piece not here yet. A read
 * that goes on, a while later (`PACED_MS`), from an earlier one, past the middle of its piece,
 * fetches the next piece in the background, between the engine's ticks, so the stream finds it
 * here. It goes on from the earlier read when it starts after that one's start and no further than
 * its end: C's `fread` reads ahead into a buffer of its own, which a seek drops, so a stream's next
 * read starts within the last one rather than at its end. A piece read before its background fetch
 * is in is fetched at once, and that one given up; the reads a level loads in a burst fetch nothing
 * ahead.
 */
export function lazyFile(
  fs: EmscriptenFS,
  path: string,
  url: string,
  size?: number,
  chunk = CHUNK,
  hooks?: { pieces?: Map<number, Uint8Array>; keep?(index: number, bytes: Uint8Array): void; fetched?(bytes: number): void },
): void {
  const chunks = hooks?.pieces ?? new Map<number, Uint8Array>();
  let total = size;
  // The pieces fetched ahead in the background, until each is in, and the last reads: where each started and ended, and when.
  const ahead = new Map<number, { controller: AbortController; done: Promise<void> }>();
  const recent: { from: number; to: number; time: number }[] = [];
  const piece = (index: number): Uint8Array => {
    const held = chunks.get(index);
    if (held) return held;
    ahead.get(index)?.controller.abort();
    const start = index * chunk;
    const request = new XMLHttpRequest();
    request.open('GET', url, false);
    request.responseType = 'arraybuffer';
    request.setRequestHeader('Range', `bytes=${start}-${(total === undefined ? start + chunk : Math.min(total, start + chunk)) - 1}`);
    request.send();
    if (request.status === 200) {
      const whole = new Uint8Array(request.response);
      total = whole.length;
      hooks?.fetched?.(whole.length);
      for (let at = 0; at < whole.length; at += chunk) {
        chunks.set(at / chunk, whole.subarray(at, at + chunk));
        hooks?.keep?.(at / chunk, whole.subarray(at, at + chunk));
      }
      return chunks.get(index) ?? new Uint8Array(0);
    }
    if (request.status !== 206) throw new Error(`${url}: ${request.status} ${request.statusText}`);
    total ??= Number(/\/(\d+)$/.exec(request.getResponseHeader('Content-Range') ?? '')?.[1]);
    const bytes = new Uint8Array(request.response);
    chunks.set(index, bytes);
    hooks?.fetched?.(bytes.length);
    hooks?.keep?.(index, bytes);
    return bytes;
  };
  if (total === undefined) piece(0);
  if (total === undefined || Number.isNaN(total)) throw new Error(`${url}: EiN did not say how large it is`);
  const length = total;
  const fetchPiece = (index: number): Promise<void> => {
    const start = index * chunk;
    if (start >= length || chunks.has(index)) return Promise.resolve();
    const fetching = ahead.get(index);
    if (fetching) return fetching.done;
    const end = Math.min(length, start + chunk);
    const controller = new AbortController();
    const done = fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` }, signal: controller.signal })
      .then(async (response) => {
        if (response.status !== 206) return await response.body?.cancel();
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (chunks.has(index) || bytes.length !== end - start) return;
        chunks.set(index, bytes);
        hooks?.fetched?.(bytes.length);
        hooks?.keep?.(index, bytes);
      })
      // A piece not fetched ahead is fetched when it is read.
      .catch(() => {})
      .finally(() => ahead.delete(index));
    ahead.set(index, { controller, done });
    return done;
  };
  lazyFiles.set(path, async (from, to) => {
    const pieces = [];
    for (let index = Math.floor(Math.max(0, from) / chunk); index * chunk < Math.min(to, length); index++) pieces.push(fetchPiece(index));
    await Promise.all(pieces);
  });
  fs.mkdirTree(path.slice(0, path.lastIndexOf('/')) || '/');
  fs.writeFile(path, new Uint8Array(0));
  const node = fs.lookupPath(path).node;
  node.usedBytes = length;
  node.stream_ops = {
    ...node.stream_ops,
    read(_stream, buffer, offset, count, position) {
      const reading = Math.max(0, Math.min(count, length - position));
      for (let done = 0; done < reading;) {
        const at = position + done;
        const bytes = piece(Math.floor(at / chunk));
        const from = at % chunk;
        const part = Math.min(reading - done, bytes.length - from);
        if (part <= 0) throw new Error(`${url}: EiN gave fewer bytes than it said it has`);
        buffer.set(bytes.subarray(from, from + part), offset + done);
        done += part;
      }
      const now = performance.now();
      const end = position + reading;
      const streamed = recent.some(({ from, to, time }) => from < position && position <= to && now - time >= PACED_MS);
      if (reading > 0 && streamed && end % chunk >= chunk / 2) void fetchPiece(Math.floor(end / chunk) + 1);
      recent.push({ from: position, to: end, time: now });
      if (recent.length > RECENT) recent.shift();
      return reading;
    },
  };
}

/** Write `data` at `path`, making its folders. */
export function writeFile(fs: EmscriptenFS, path: string, data: Uint8Array): void {
  fs.mkdirTree(path.slice(0, path.lastIndexOf('/')) || '/');
  fs.writeFile(path, data);
}

/** Fetch `url` as bytes. */
export async function fetchBytes(url: string): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** How `startEmscripten` loads a build, beside its `Boot`. */
export type EmscriptenOptions = {
  /** The canvas the engine draws on with WebGL, as `Module.canvas`: a `FrameCanvas`'s. */
  canvas?: OffscreenCanvas;
  /**
   * Where a path the engine's `ein_wrote` names (as the game names it, `./id1/s0.sav`) is in its
   * file system, and the file's name among the player's kept ones; nothing to ignore it. Without
   * it, `Module.einWrote` is not given.
   */
  written?(path: string): { path: string; name: string } | undefined;
  /** More of `Module`'s options: the engine's own callbacks, such as one asking for the screen's size. */
  module?: Record<string, unknown>;
  /** The bytes a lazily read file is fetched in. */
  chunk?: number;
};

/**
 * Load the Emscripten build `build` and put the game's files in its file system: `boot.lazy` read
 * from EiN as the engine asks (`lazyFile`), the pieces read at earlier starts from this browser
 * (`KeptPieces`), `boot.files` whole. Answers the module, with its `main`
 * not run yet; the engine's `boot` then starts the game, by `callMain` or an entry of its own.
 *
 * `Module` is given the page's services where the engine's platform layer calls them: `print` and
 * `printErr` (`boot.log`), `einNet` (`boot.network`) when the game plays online, `einMusic`
 * (`boot.music`) when the page plays its music, and `einWrote(path)` with `options.written`: the
 * file the game wrote, handed to the page when it changed (`ChangedFiles`; the files it was started
 * with count as handed over), or a folder, a save slot, with all its files. `onExit` and `onAbort`
 * end the game, for an engine that exits outside a tick.
 */
export async function startEmscripten<M extends EmscriptenModule>(boot: Boot, build: EmscriptenBuild, options: EmscriptenOptions = {}): Promise<M> {
  const [glue, wasm] = await Promise.all([
    import(build.glue) as Promise<{ default: (options: object) => Promise<M> }>,
    fetchBytes(build.wasm),
  ]);
  const changed = new ChangedFiles();
  // The module, once it is made: the engine writes no file before.
  const made: { module?: M } = {};
  const einWrote = (path: string) => {
    const where = made.module && options.written?.(path);
    if (!made.module || !where) return;
    const fs = made.module.FS;
    if (!fs.isDir(fs.stat(where.path).mode)) {
      const data = fs.readFile(where.path);
      if (changed.changed(where.path, data)) boot.keep({ files: [{ name: where.name, data }] });
      return;
    }
    const inside = fs.readdir(where.path).filter((file) => file !== '.' && file !== '..');
    boot.keep({ folder: where.name, files: inside.map((file) => ({ name: `${where.name}/${file}`, data: fs.readFile(`${where.path}/${file}`) })) });
  };
  // The wasm is compiled from its bytes, so how EiN labels a `.wasm` does not matter; a build that
  // fails to compile fails the start, which Emscripten's own promise would never say.
  const failed = Promise.withResolvers<never>();
  const instantiateWasm = (imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance) => void) => {
    WebAssembly.instantiate(wasm, imports).then(({ instance }) => receive(instance), failed.reject);
    return {};
  };
  const running = made.module = await Promise.race([
    glue.default({
      ...(options.canvas ? { canvas: options.canvas } : {}),
      instantiateWasm,
      print: boot.log,
      printErr: boot.log,
      onExit: (status: number) => boot.end(exitStatus(status)),
      onAbort: (what: unknown) => boot.end(what instanceof Error ? what : new Error(`the engine aborted: ${String(what)}`)),
      ...(options.written ? { einWrote } : {}),
      ...(boot.network ? { einNet: boot.network } : {}),
      ...(boot.music ? { einMusic: boot.music } : {}),
      ...options.module,
    }),
    failed.promise,
  ]);
  // The pieces of the lazy files kept here from earlier starts, by each file's URL and size.
  const store = boot.lazy.length > 0 ? await KeptPieces.open() : undefined;
  const chunk = options.chunk ?? CHUNK;
  // The page hears how much the lazy files have fetched from EiN, which a first start in a browser waits for.
  let fetchedBytes = 0;
  const fetched = (bytes: number) => boot.progress({ fetched: fetchedBytes += bytes });
  for (const file of boot.lazy) {
    const size = file.size ?? (store ? await sizeOf(file.url) : undefined);
    const kept = store && size
      ? { pieces: await store.load(file.url, size, chunk), keep: (index: number, bytes: Uint8Array) => store.keep(file.url, size, chunk, index, bytes) }
      : {};
    lazyFile(running.FS, file.path, file.url, size, chunk, { ...kept, fetched });
  }
  for (const file of boot.files) {
    writeFile(running.FS, file.path, file.data);
    changed.seen(file.path, file.data);
  }
  return running;
}

/** `args` as a C program's `argv` in `module`'s memory, for an entry that takes `argc` and `argv`. */
export function argv(module: EmscriptenModule, args: string[]): number {
  const at = module._malloc(args.length * 4);
  args.forEach((arg, i) => module.HEAPU32[(at >> 2) + i] = module.stringToNewUTF8(arg));
  return at;
}

/**
 * An `Engine.sound` from the engine's mixer: `render(at, frames)` mixes `frames` frames of
 * interleaved 16-bit stereo into its memory at `at`, a buffer kept for it, which is copied out.
 */
export function heapSound(module: EmscriptenModule, render: (at: number, frames: number) => void): (frames: number) => Int16Array<ArrayBuffer> {
  let buffer = 0;
  let room = 0;
  return (frames) => {
    if (frames > room) {
      if (buffer) module._free?.(buffer);
      room = frames;
      buffer = module._malloc(frames * 4);
    }
    render(buffer, frames);
    // The heap is looked up after the call: memory growth replaces it.
    return module.HEAP16.slice(buffer >> 1, (buffer >> 1) + frames * 2);
  };
}
