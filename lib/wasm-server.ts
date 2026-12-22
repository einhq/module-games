/**
 * A hosted game's server built with Emscripten, run for a module's `ServerEngine` in a worker of
 * EiN's process of its own (`wasm-server-worker.ts`), so a slow frame never holds up EiN. The worker
 * is made from that file's text and imports nothing itself: it is handed the server's glue and the
 * network (`net.ts`) as URLs it imports, the server's wasm, its files and its command line, and each
 * player's port as they sit down (`carry`), which their frames come and go over with no turn of
 * EiN's own thread: a busy EiN never holds up a game.
 *
 * The server exports `ein_start(argc, argv)`, `ein_tick()`, run every few milliseconds, and
 * `ein_status()`, a JSON `{ map, players: [{ name, address, … }] }` asked for every few seconds;
 * and `ein_left(ip)` when it is to hear that a player's link closed. A file made while it runs is
 * written into its file system (`write`), for it to read when it looks. Its glue is made with
 * `MODULARIZE` and `EXPORT_ES6`, and is given the network as `einNet`.
 */
import type { Command } from '@ein/client';
import type { HostedGame, ServerIo } from './host.ts';
import { codeUrl, LIB, readWhole } from './worker-code.ts';
import type { FromWorker, SeatNews, ToWorker } from './wasm-server-worker.ts';

/** The server a hosted game runs on: its build's glue and wasm by their paths in EiN's tree, its command line, and the files it reads, by their paths in its file system. */
type WasmServer = {
  glue: string;
  wasm: string;
  args: string[];
  files?: { path: string; data: Uint8Array }[];
};

/** A server running in its worker: a hosted game, which is given files as it runs. */
export type WasmHostedGame = HostedGame & Required<Pick<HostedGame, 'left'>> & {
  /** Write `data` at `path` in the server's file system, in place of any file there. */
  write(path: string, data: Uint8Array): void;
};

/** Start `server` in a worker of its own, which `io` hears; resolves once it runs, rejects with why it did not start. */
export async function startWasmServer(cmd: Command, server: WasmServer, io: ServerIo): Promise<WasmHostedGame> {
  const urls: string[] = [];
  try {
    const [wasm, glue, net, code] = await Promise.all([
      readWhole(cmd, server.wasm),
      codeUrl(cmd, server.glue, urls),
      codeUrl(cmd, `${LIB}/net.ts`, urls),
      codeUrl(cmd, `${LIB}/wasm-server-worker.ts`, urls),
    ]);
    const files = server.files ?? [];
    const seats = new MessageChannel();
    const worker = new Worker(code, { type: 'module' });
    const started = Promise.withResolvers<void>();
    let running = false;
    const ended = (error?: string) => {
      if (!running) started.reject(new Error(error ?? 'the server quit as it started'));
      else io.ended(error);
    };
    worker.onmessage = ({ data: message }: MessageEvent<FromWorker>) => {
      switch (message.type) {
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
    const start: ToWorker = { type: 'start', glue, net, wasm, files, args: server.args, seats: seats.port2 };
    worker.postMessage(start, [seats.port2, wasm.buffer, ...files.map((file) => file.data.buffer as ArrayBuffer)]);
    try {
      await started.promise;
    } catch (error) {
      worker.terminate();
      throw error;
    }
    return {
      carry: (ip, port) => seats.port1.postMessage({ type: 'sat', ip, port } satisfies SeatNews, [port]),
      left: (ip) => seats.port1.postMessage({ type: 'left', ip } satisfies SeatNews),
      write: (path, data) => {
        const copy = data.slice();
        worker.postMessage({ type: 'write', path, data: copy } satisfies ToWorker, [copy.buffer as ArrayBuffer]);
      },
      stop: () => {
        worker.terminate();
        seats.port1.close();
      },
    };
  } finally {
    // The worker has imported them by the time it says it started, or failed.
    urls.forEach((url) => URL.revokeObjectURL(url));
  }
}
