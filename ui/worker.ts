/**
 * A game whose engine runs in its module's Web Worker, as every game's does (`@games/worker`): the
 * page starts the worker and drives it as a `RunningGame`. The worker runs the engine with
 * `serveEngine` (`@games/engine`).
 */
import { fileUrl, moduleWorker } from '@ein/ui/lib';
import type { RunningGame } from './adapter.ts';
import { driveWorker, type EngineStart, type WorkerGameOptions } from './engine/page.ts';

export type { Controls, EngineStart, PostInput, WorkerGameOptions } from './engine/page.ts';
export { keyControls } from './engine/page.ts';
export type { InputMessage, LazyFile, WholeFile } from './engine/messages.ts';

/**
 * Start a game in the worker `worker` of the module `module` (`mod.json` `ui.workers`), with
 * `start`, what its engine is started with and how it takes the keys, and the parts of the games
 * page's `StartOptions` it uses: a module's adapter passes its own on. Answers the game once its
 * engine has started; throws, and ends the worker, when it does not.
 */
export function startWorkerGame<P>(module: string, worker: string, start: EngineStart<P>, options: WorkerGameOptions): Promise<RunningGame> {
  return driveWorker(moduleWorker(module, worker), start, options, {
    width: Math.round(screen.width * devicePixelRatio),
    height: Math.round(screen.height * devicePixelRatio),
  });
}

/** Fetch the file at `path` in EiN as bytes, as the person on the page. */
export async function fetchFile(path: string): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(fileUrl(path));
  if (!response.ok) throw new Error(`${path}: ${response.status} ${response.statusText}`);
  return new Uint8Array(await response.arrayBuffer());
}
