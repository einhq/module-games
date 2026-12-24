/**
 * The code of the workers hosted games run in, read from EiN's tree. A worker made from a file's
 * text has nothing beside it to import, so whatever else it runs is handed to it as URLs too.
 */
import * as nodeModule from 'node:module';
import type { Command } from '@ein/client';

/** Deno has this function and its types do not. */
const { stripTypeScriptTypes } = nodeModule as unknown as { stripTypeScriptTypes(source: string, options: { mode: 'transform'; sourceMap: boolean }): string };

/** Where the module's own code is in EiN's tree. */
export const LIB = '/usr/modules/games/lib';

/** The file at `path`, whole. */
export async function readWhole(cmd: Command, path: string): Promise<Uint8Array<ArrayBuffer>> {
  const handle = await cmd.sys.vfs.open(cmd.access, path, { mode: 'r' });
  try {
    return new Uint8Array(await new Response(handle.readable).arrayBuffer());
  } finally {
    await handle.close();
  }
}

/**
 * A URL of the JavaScript or TypeScript at `path`, added to `urls`, which the caller revokes once it is imported.
 * TypeScript is handed over as JavaScript: Deno keeps what it compiles from TypeScript in its cache folder under
 * the module's URL, for good, and a blob's URL is new every time. A source map keeps the lines of its stack traces.
 */
export async function codeUrl(cmd: Command, path: string, urls: string[]): Promise<string> {
  const code = await readWhole(cmd, path);
  const js = path.endsWith('.ts') ? stripTypeScriptTypes(new TextDecoder().decode(code), { mode: 'transform', sourceMap: true }) : code;
  const url = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }));
  urls.push(url);
  return url;
}
