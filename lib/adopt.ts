/**
 * A game of a game module's from where it was before games were nodes, `/groups/users/<module>`,
 * made a game node (`@games/nodes`): what a module's setup runs once over its old folder.
 */

import type { Command } from '@ein/client';
import { HOMES_PATH, USERS_PATH } from '@ein/paths';
import { closeToOthers } from './access.ts';
import { GAME_TYPE, type GameAttrs, gamePath } from './api.ts';
import { describeGames } from './describe.ts';
import { newGame } from './nodes.ts';

/** What adopting a game did: where it is now, and how many of its files, links and players' saves folders moved. */
export type Adopted = { path: string; files: number; links: number; saves: number };

/** The folder a player keeps a module's games' saves in, in their home: `~/.games/<module>`. */
const savesOf = (home: string, module: string) => `${home}/.games/${module}`;

/** The parent and name of `path`. */
const split = (path: string): [string, string] => [path.slice(0, path.lastIndexOf('/')) || '/', path.slice(path.lastIndexOf('/') + 1)];

/**
 * Make the game at `from`, a file (a WAD, a ROM) or a folder (a game's files), a game of `module`
 * named `name`: the file, or the folder's files but its old `.servers`, moved into it and the folder
 * removed; a softlink that led to `from`, a player's favourite, led to the game; and each player's
 * saves folder of the game, named by its old id (`id`), named as the game is. What the module says
 * of the game is kept on it (`describeGames`). As the administrator, who reaches every home. A game
 * of the module's by the name with nothing in it yet, as a setup cut short leaves one, is the game.
 */
export async function adoptGame(cmd: Command, module: string, from: string, name: string, id = name): Promise<Adopted> {
  const vfs = cmd.sys.vfs;
  const old = await vfs.get(cmd.access, from, { follow: false });
  const links = await vfs.findLinks(cmd.access, from);
  const there = await vfs.get<GameAttrs>(cmd.access, gamePath(name)).catch(() => undefined);
  const empty = there?.type === GAME_TYPE && there.attrs.module === module &&
    (await vfs.children(cmd.access, gamePath(name), { follow: false })).every((child) => child.name.startsWith('.'));
  const path = empty ? gamePath(name) : await newGame(cmd, module, name);
  let files = 0;
  if (old.type === 'directory') {
    const moves = (await vfs.children(cmd.access, from, { follow: false })).filter((child) => child.name !== '.servers').map((child) => ({
      from: `${from}/${child.name}`,
      to: `${path}/${child.name}`,
    }));
    for (const result of await vfs.renameMany(cmd.access, moves, { failIfExists: true })) if (result.status === 'rejected') throw result.reason;
    files = moves.length;
    await vfs.unlink(cmd.access, from, split(from)[0], { recursive: true });
  } else {
    const [, file] = split(from);
    const [moved] = await vfs.renameMany(cmd.access, [{ from, to: `${path}/${file}` }], { failIfExists: true });
    if (moved.status === 'rejected') throw moved.reason;
    files = 1;
    // What was beneath the file moved with it: its cover and touch layout are the game's now, its old servers folder goes.
    const beneath = await vfs.children(cmd.access, `${path}/${file}`, { follow: false }).catch(() => []);
    const up = beneath.filter((child) => child.name !== '.servers').map((child) => ({ from: `${path}/${file}/${child.name}`, to: `${path}/${child.name}` }));
    for (const result of await vfs.renameMany(cmd.access, up, { failIfExists: true })) if (result.status === 'rejected') throw result.reason;
    if (beneath.some((child) => child.name === '.servers')) await vfs.unlink(cmd.access, `${path}/${file}/.servers`, `${path}/${file}`, { recursive: true });
  }

  // The links that led to the game lead to it again, where they are and whose they are.
  for (const link of links) {
    const [parent, linkName] = split(link.absPath);
    const { uid, gid, mode } = link.node.props;
    await vfs.unlink(cmd.access, link.absPath, parent, { readlink: true });
    await vfs.create(cmd.access, 'softlink', parent, linkName, { props: { uid, gid, mode, softlink: path } });
  }

  // Each player's saves of the game, named by its old id, are named as the game.
  let saves = 0;
  if (id !== name) {
    for (const user of await vfs.children(cmd.access, USERS_PATH).catch(() => [])) {
      const folder = savesOf(`${HOMES_PATH}/${user.name}`, module);
      if (!(await vfs.exists(cmd.access, `${folder}/${id}`)) || await vfs.exists(cmd.access, `${folder}/${name}`)) continue;
      const [moved] = await vfs.renameMany(cmd.access, [{ from: `${folder}/${id}`, to: `${folder}/${name}` }], { failIfExists: true });
      if (moved.status === 'fulfilled') saves++;
    }
  }

  await describeGames(cmd, [path]);

  // What was moved in keeps the access it had, which let everyone else read it. Last, so that the
  // game is whole when this is cut short, and games-repair does the rest.
  const { left, why } = await closeToOthers(cmd, path, true);
  if (cmd.interrupted) throw new Error('interrupted before all of it was closed to whoever is not signed in; games-repair --apply does the rest');
  if (left) throw new Error(`${left} of it could not be closed to whoever is not signed in, the first ${why}`);
  return { path: gamePath(name), files, links: links.length, saves };
}
