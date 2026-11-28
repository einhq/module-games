import { type Command, PROCESSING_ATTR } from '@ein/client';
import type { FolderKept } from './api.ts';
import { readModules } from './catalog.ts';

/**
 * Keep the game modules' folders out of the media work, which would take every picture in them, a
 * game's cover or a scraper's box art, for a photo of the family's: its sizes, its faces, its text
 * and a caption, found by search. A folder whose `processing` is an empty list wants none of it, for
 * everything under it (ein/core#1662). With `only`, the one folder of a module's at that path, when
 * it is one; else every module's that is there.
 */
export async function keepFromMediaWork(cmd: Command, only?: string): Promise<FolderKept[]> {
  const { modules } = await readModules(cmd);
  const done: FolderKept[] = [];
  for (const { name, folder } of modules) {
    if (only !== undefined && folder !== only) continue;
    const node = await cmd.sys.vfs.get(cmd.access, folder).catch(() => undefined);
    if (!node) {
      done.push({ module: name, folder, outcome: 'missing' });
      continue;
    }
    const families = node.attrs[PROCESSING_ATTR];
    if (Array.isArray(families) && families.length === 0) {
      done.push({ module: name, folder, outcome: 'already' });
      continue;
    }
    await cmd.sys.vfs.update(cmd.access, folder, { attrs: { [PROCESSING_ATTR]: [] } });
    done.push({ module: name, folder, outcome: 'kept' });
  }
  return done;
}
