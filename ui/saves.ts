import { homePath } from '@ein/paths';
import { fileUrl, type NodeChildEntry, shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import type { GameAdapter, Kept, Written } from './adapter.ts';

/**
 * Where `username` keeps what they have of the game `game` of the module `module`: its saved games
 * and settings, the files the adapter's `kept` names. A folder of their home's `.games`, one for each
 * game, so a save is only ever loaded into the game it was made in, or into one that shares the
 * game's folder (`GameEntry.saves`): `game` is the folder's game. Nobody else sees it.
 */
export const savesFolder = (username: string, module: string, game: string): string => `${moduleFolder(username, module)}/${game}`;

/** Where `username` keeps what they have of every game of the module `module`, in their home's `.games` beside the other modules': the saves folders, and the files kept for all of them (`kept.shared`). */
const moduleFolder = (username: string, module: string): string => `${homePath(username)}/.games/${module}`;

/**
 * Where `username` keeps the screenshots they take of the game `game` of the module `module`
 * (`screenshotName`): in their home's `.games`, apart from the modules' saves.
 */
export const screenshotsFolder = (username: string, module: string, game: string): string => `${homePath(username)}/.games/.screenshots/${module}/${game}`;

/**
 * A screenshot's file name, by the second it was taken in, in local time, without spaces:
 * `2026-12-01_14-03-22.png`, and `2026-12-01_14-03-22_2.png` for the `count`th taken in that second
 * after the first.
 */
export function screenshotName(at: Date, count = 1): string {
  const two = (value: number) => String(value).padStart(2, '0');
  const stamp = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}_${two(at.getHours())}-${two(at.getMinutes())}-${two(at.getSeconds())}`;
  return `${stamp}${count > 1 ? `_${count}` : ''}.png`;
}

/** The module's folder a game's saves folder `folder` is in. */
const parentOf = (folder: string): string => folder.slice(0, folder.lastIndexOf('/'));

/** The folder a kept file `name` of the game's goes into: the module's for one kept for every game, else the game's own. */
const folderOf = (name: string, folder: string, kept: NonNullable<GameAdapter['kept']>): string => kept.shared?.test(name) ? parentOf(folder) : folder;

/** The files in `folder` and its folders `depth` deep, by their paths in it. */
async function filesIn(folder: string, depth: number, prefix = ''): Promise<string[]> {
  const entries = await execCommand<NodeChildEntry[]>(`ls -l ${shq(prefix ? `${folder}/${prefix}` : folder)}`);
  const found: string[] = [];
  for (const entry of entries) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.node.type !== 'directory') found.push(name);
    else if (depth > 0) found.push(...await filesIn(folder, depth - 1, name));
  }
  return found;
}

/**
 * What the player keeps in the game's saves folder `folder`: the files `kept` matches, found as deep
 * as it says, and those kept for every game of the module (`kept.shared`) from the module's folder
 * above it. The folder is made when it is not there yet, so a first save has somewhere to go.
 */
export async function loadKept(folder: string, kept: NonNullable<GameAdapter['kept']>): Promise<Kept[]> {
  await execCommand(`mkdir -p ${shq(folder)}`);
  const own = (await filesIn(folder, kept.depth)).filter((name) => kept.pattern.test(name) && !kept.shared?.test(name));
  const shared = kept.shared ? (await filesIn(parentOf(folder), 0)).filter((name) => kept.pattern.test(name) && kept.shared!.test(name)) : [];
  return await Promise.all([...own, ...shared].map(async (name) => {
    const response = await fetch(fileUrl(`${folderOf(name, folder, kept)}/${name}`));
    if (!response.ok) throw new Error(`${name}: ${response.status} ${response.statusText}`);
    return { name, data: new Uint8Array(await response.arrayBuffer()) };
  }));
}

/**
 * The most a write may send and still be finished by the browser after the page has gone (`keepalive`,
 * which allows 64 KiB in flight): a game's settings, which the page has it write as it goes, are a few.
 */
const KEEPALIVE_MAX = 60 * 1024;

/**
 * Keep what the game writes in `folder`, one write after the other, in the order the game wrote them,
 * so a slot saved twice in quick succession ends with the later save. `onError` hears a write that
 * could not be kept. A save slot's folder is emptied before its files are written. A file in `folder`
 * itself goes out at once, with nothing to wait for first: `loadKept` made the folder.
 */
export function keeper(folder: string, kept: NonNullable<GameAdapter['kept']>, onError: (error: unknown) => void): (written: Written) => void {
  let queue = Promise.resolve();
  const keep = async ({ files, folder: slot }: Written) => {
    if (slot) {
      const path = `${folder}/${slot}`;
      // Made first, so there is always something to remove.
      await execCommand(`mkdir -p ${shq(path)}`);
      await execCommand(`rm -r ${shq(path)}`);
    }
    for (const { name, data } of files) {
      const path = `${folderOf(name, folder, kept)}/${name}`;
      if (name.includes('/')) await execCommand(`mkdir -p ${shq(path.slice(0, path.lastIndexOf('/')))}`);
      // PUT stores the body at the path as it is, binary or not, making the file or replacing it.
      const response = await fetch(fileUrl(path), { method: 'PUT', body: data, keepalive: data.length <= KEEPALIVE_MAX });
      // Read to its end: until then the browser counts a keepalive write as still in flight, and
      // the writes before it would take up its 64 KiB.
      await response.arrayBuffer();
      if (!response.ok) throw new Error(`${name}: ${response.status} ${response.statusText}`);
    }
  };
  return (written) => {
    queue = queue.then(() => keep(written)).then(() => undefined, onError);
  };
}
