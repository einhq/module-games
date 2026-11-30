/**
 * A hosted game's server built with Emscripten, run for a module's `ServerEngine` in a worker of
 * EiN's process of its own (`wasm-server-worker.ts`), so a slow frame never holds up EiN. The worker
 * is made from that file's text and imports nothing itself: it is handed the server's glue and the
 * network (`net.ts`) as URLs it imports, the server's wasm, its files and its command line, and the
 * memory it shares with the service (a `Ring`), which each player's frames are written into and the
 * server reads whenever it reads. Each frame the server sends goes to its player.
 *
 * The server exports `ein_start(argc, argv)`, `ein_tick()`, run every few milliseconds, and
 * `ein_status()`, a JSON `{ map, players: [{ name, address, … }] }` asked for every few seconds;
 * and `ein_left(ip)` when it is to hear that a player's link closed. A file made while it runs is
 * written into its file system (`write`), for it to read when it looks. Its glue is made with
 * `MODULARIZE` and `EXPORT_ES6`, and is given the network as `einNet`.
 */
import type { Command } from '@ein/client';
import type { HostedGame, ServerIo } from './host.ts';
import { FRAME_HEADER, Ring } from './net.ts';
import type { FromWorker, ToWorker } from './wasm-server-worker.ts';

/** Where the module is in EiN's tree: the worker and the network beside each other in `lib/`. */
const LIB = '/usr/modules/games/lib';

/** The server a hosted game runs on: its build's glue and wasm by their paths in EiN's tree, its command line, and the files it reads, by their paths in its file system. */
type WasmServer = {
  glue: string;
  wasm: string;
  args: string[];
  files?: { path: string; data: Uint8Array }[];
};

/** The file at `path`, whole. */
async function readWhole(cmd: Command, path: string): Promise<Uint8Array<ArrayBuffer>> {
  const handle = await cmd.sys.vfs.open(cmd.access, path, { mode: 'r' });
  try {
    return new Uint8Array(await new Response(handle.readable).arrayBuffer());
  } finally {
    await handle.close();
  }
}

/** A server running in its worker: a hosted game, which is given files as it runs. */
export type WasmHostedGame = HostedGame & {
  /** Write `data` at `path` in the server's file system, in place of any file there. */
  write(path: string, data: Uint8Array): void;
};

/** Start `server` in a worker of its own, which `io` hears; resolves once it runs, rejects with why it did not start. */
export async function startWasmServer(cmd: Command, server: WasmServer, io: ServerIo): Promise<WasmHostedGame> {
  const urls: string[] = [];
  const blob = async (path: string, type: string) => {
    const url = URL.createObjectURL(new Blob([await readWhole(cmd, path)], { type }));
    urls.push(url);
    return url;
  };
  try {
    const [wasm, glue, net, code] = await Promise.all([
      readWhole(cmd, server.wasm),
      blob(server.glue, 'text/javascript'),
      blob(`${LIB}/net.ts`, 'application/typescript'),
      blob(`${LIB}/wasm-server-worker.ts`, 'application/typescript'),
    ]);
    const files = server.files ?? [];
    const ring = new Ring();
    const worker = new Worker(code, { type: 'module' });
    const started = Promise.withResolvers<void>();
    let running = false;
    const ended = (error?: string) => {
      if (!running) started.reject(new Error(error ?? 'the server quit as it started'));
      else io.ended(error);
    };
    worker.onmessage = ({ data: message }: MessageEvent<FromWorker>) => {
      switch (message.type) {
        case 'send':
          io.send(message.ip, message.framed);
          break;
        case 'log':
          io.log(message.line);
          break;
        case 'started':
          running = true;
          started.resolve();
          break;
        case 'status': {
          const { map, players } = JSON.parse(message.status) as { map: string; players: Parameters<ServerIo['status']>[1] };
          io.status(map, players);
          break;
        }
        case 'ended':
          worker.terminate();
          ended(message.error);
          break;
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      worker.terminate();
      ended(event.message);
    };
    const start: ToWorker = { type: 'start', glue, net, wasm, files, args: server.args, ring: ring.buffer };
    worker.postMessage(start, [wasm.buffer, ...files.map((file) => file.data.buffer as ArrayBuffer)]);
    try {
      await started.promise;
    } catch (error) {
      worker.terminate();
      throw error;
    }
    return {
      // A server too far behind to take more drops what does not fit, as the network would.
      deliver: (ip, framed) => void (framed.length >= FRAME_HEADER && ring.write(ip, framed)),
      left: (ip) => worker.postMessage({ type: 'left', ip } satisfies ToWorker),
      write: (path, data) => {
        const copy = data.slice();
        worker.postMessage({ type: 'write', path, data: copy } satisfies ToWorker, [copy.buffer as ArrayBuffer]);
      },
      stop: () => worker.terminate(),
    };
  } finally {
    // The worker has imported them by the time it says it started, or failed.
    urls.forEach((url) => URL.revokeObjectURL(url));
  }
}
