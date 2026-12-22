/**
 * The code of the workers hosted games run in, read from EiN's tree. A worker made from a file's
 * text has nothing beside it to import, so whatever else it runs is handed to it as URLs too.
 */
import type { Command } from '@ein/client';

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

/** A URL of the JavaScript or TypeScript at `path`, added to `urls`, which the caller revokes once it is imported. */
export async function codeUrl(cmd: Command, path: string, urls: string[]): Promise<string> {
  const type = path.endsWith('.ts') ? 'application/typescript' : 'text/javascript';
  const url = URL.createObjectURL(new Blob([await readWhole(cmd, path)], { type }));
  urls.push(url);
  return url;
}
