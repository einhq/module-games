/**
 * Where the games are: one `game` node each under `/archive/games`, named as the game is known
 * everywhere (its route, its saves, its servers), holding the module's files of it, its
 * `coverPhoto`, its touch layout and its `.servers`; what is known of it in attributes on the node
 * (`GameAttrs`). What a module keeps that is no game is in its folder under `/var/lib/games`, and
 * the hosted games in `/var/lib/games/servers` (the paths are in `./api.ts`, which the pages read too).
 */

import type { Command, NodeAttrs } from '@ein/client';
import { GAME_TYPE, type GameAttrs, gameName, gamePath, GAMES_ROOT } from './api.ts';

/**
 * A game's mode, which what is put in it takes: everyone in its group, `users`, plays it and adds to
 * it; everyone else only passes through, to what a share link opens.
 */
const GAME_MODE = 0o771;

/** A game node: its name, its path, and what is known of it. */
export type GameNode = { name: string; path: string; attrs: GameAttrs & NodeAttrs };

/**
 * The games of `module` the caller reads, by name; with `path`, the one game there when it is one of
 * the module's (as a share link reads its game), else none.
 */
export async function gameNodes(cmd: Command, module: string, path?: string): Promise<GameNode[]> {
  if (path !== undefined) {
    const name = gameName(path);
    if (!name) return [];
    const node = await cmd.sys.vfs.get<GameAttrs & NodeAttrs>(cmd.access, gamePath(name)).catch(() => undefined);
    return node?.type === GAME_TYPE && node.attrs.module === module ? [{ name, path: gamePath(name), attrs: node.attrs }] : [];
  }
  const children = await cmd.sys.vfs.children<GameAttrs & NodeAttrs>(cmd.access, GAMES_ROOT).catch(() => []);
  return children
    .filter((child) => child.node.type === GAME_TYPE && child.node.attrs.module === module && !child.name.startsWith('.'))
    .map((child) => ({ name: child.name, path: gamePath(child.name), attrs: child.node.attrs }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The first of `names` that no node under `GAMES_ROOT` has, or else of `name (2)`, `name (3)` … after the last of them. */
async function freeGameName(cmd: Command, names: readonly string[]): Promise<string> {
  const taken = new Set((await cmd.sys.vfs.children(cmd.access, GAMES_ROOT).catch(() => [])).map((child) => child.name));
  const free = names.find((name) => !taken.has(name));
  if (free !== undefined) return free;
  const name = names[names.length - 1];
  for (let n = 2;; n++) {
    if (!taken.has(`${name} (${n})`)) return `${name} (${n})`;
  }
}

/**
 * Make a game of `module` named `name`, or the first free name after it (`free`; one of `or`
 * before a numbered one), and answer its path. Without `free`, a node at the name already is an error.
 */
export async function newGame(cmd: Command, module: string, name: string, opts: { free?: boolean; or?: string[]; attrs?: GameAttrs } = {}): Promise<string> {
  const chosen = opts.free ? await freeGameName(cmd, [name, ...opts.or ?? []]) : name;
  if (!gameName(gamePath(chosen))) throw new Error(`${name} is not a game's name`);
  await cmd.sys.vfs.create(cmd.access, GAME_TYPE, GAMES_ROOT, chosen, { attrs: { ...opts.attrs, module }, props: { mode: GAME_MODE } });
  return gamePath(chosen);
}
