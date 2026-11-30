/**
 * The shelves of a module with `shelf` (`Shelf`): folders of softlinks to its games, the module's
 * in its folder and each person's in their home, read and written as the caller. A link follows
 * its game when the game is moved or renamed.
 */

import { type Command, isVisitor } from '@ein/client';
import type { GameModule, Shelf } from './api.ts';

/** A shelf's folder's name, hidden, so the module's list of its games leaves it out. */
const SHELF = '.shelf';

/** A game on a shelf: the softlink's name in the shelf's folder, and the game's path. */
type Link = { name: string; target: string };

/** The module's shelf, which shows its games to everyone who reads its folder. */
export const everyoneShelf = (module: GameModule): string => `${module.folder}/${SHELF}`;

/** The caller's own shelf, in their home's `.games` beside their saves; none for a visitor, or a caller without a home. */
export const ownShelf = (cmd: Command): string | undefined => {
  const home = cmd.env.HOME;
  return home && home !== '/' && !isVisitor(cmd.access) ? `${home}/.games/${SHELF}` : undefined;
};

/** The games on the shelf in `folder`; none when it does not exist yet, or the caller cannot read it. */
export async function readShelf(cmd: Command, folder: string): Promise<Link[]> {
  const children = await cmd.sys.vfs.children(cmd.access, folder, { follow: false }).catch(() => []);
  return children.filter((child) => child.node.props.softlink).map((child) => ({ name: child.name, target: child.node.props.softlink! }));
}

/** The shelves each game of `modules` with `shelf` is on, by the game's path: the module's, then the caller's own. */
export async function shelvesOf(cmd: Command, modules: GameModule[]): Promise<Map<string, Shelf[]>> {
  const shelved = modules.filter((module) => module.shelf);
  const on = new Map<string, Shelf[]>();
  if (shelved.length === 0) return on;
  const put = (target: string, shelf: Shelf) => on.set(target, [...on.get(target) ?? [], shelf]);
  const own = ownShelf(cmd);
  const [everyone, mine] = await Promise.all([
    Promise.all(shelved.map((module) => readShelf(cmd, everyoneShelf(module)))),
    own ? readShelf(cmd, own) : [],
  ]);
  for (const link of everyone.flat()) put(link.target, 'everyone');
  for (const link of mine) put(link.target, 'own');
  return on;
}

/**
 * Puts the games at `targets` on the shelf in `folder`, making it, and its parent when it is the
 * caller's `.games`, as the caller with `mode`; a game on it already stays as it is. Each link is
 * named after its game, with `-2`, `-3` and on for another of the same name.
 */
export async function putOnShelf(cmd: Command, folder: string, targets: string[], mode: number): Promise<void> {
  const { vfs } = cmd.sys;
  const owner = { uid: cmd.access.uid, gid: cmd.access.gid };
  const parent = folder.slice(0, folder.lastIndexOf('/'));
  if (parent.endsWith('/.games')) {
    await vfs.ensure(cmd.access, 'directory', parent.slice(0, parent.lastIndexOf('/')), '.games', { props: { ...owner, mode } });
  }
  await vfs.ensure(cmd.access, 'directory', parent, SHELF, { props: { ...owner, mode } });
  const links = await readShelf(cmd, folder);
  const names = new Set(links.map((link) => link.name));
  for (const target of targets) {
    if (links.some((link) => link.target === target)) continue;
    const base = target.slice(target.lastIndexOf('/') + 1);
    let name = base;
    for (let at = 2; names.has(name); at++) name = `${base}-${at}`;
    names.add(name);
    // Writable by everyone, as a link itself is: a move of its game re-points it, whoever moves it.
    await vfs.create(cmd.access, 'softlink', folder, name, { props: { ...owner, mode: 0o777, softlink: target } });
  }
}

/** Takes the games at `targets` off the shelf in `folder`; one not on it is left alone. */
export async function takeOffShelf(cmd: Command, folder: string, targets: string[]): Promise<void> {
  for (const link of await readShelf(cmd, folder)) {
    if (targets.includes(link.target)) await cmd.sys.vfs.unlink(cmd.access, `${folder}/${link.name}`, folder, { readlink: true });
  }
}
