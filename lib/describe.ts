/**
 * What is known of a game, kept on its node (`GameAttrs`): read from what its module's list command
 * answers for it, so search and the other modules find it by its title, genre and the rest whatever
 * module plays it.
 */

import type { Command, NodeAttrs } from '@ein/client';
import { GAME_TYPE, type GameAttrs, type GameEntry } from './api.ts';
import { moduleGames, readModule } from './catalog.ts';

/** What of a game's entry its node keeps, by the attribute it is kept as. */
export function attrsOf(entry: GameEntry): GameAttrs {
  const { title, genre, description, year, developer, publisher, players, platform, needs } = entry;
  const found: GameAttrs = { name: title, genre, description, year, developer, publisher, players, platform, needs };
  return Object.fromEntries(Object.entries(found).filter(([, value]) => value !== undefined)) as GameAttrs;
}

/** A game described, or why one was not. */
export type Described = { path: string; attrs?: GameAttrs; error?: string };

/**
 * Write on each game node at `paths` what its module's list command answers for it (`attrsOf`), as
 * the caller. A path that is no game, of a module not installed or that its module does not answer,
 * is said and left as it is.
 */
export async function describeGames(cmd: Command, paths: readonly string[]): Promise<Described[]> {
  const described: Described[] = [];
  for (const path of paths) {
    try {
      const node = await cmd.sys.vfs.get<GameAttrs & NodeAttrs>(cmd.access, path);
      if (node.type !== GAME_TYPE || !node.attrs.module) throw new Error('no game');
      const module = await readModule(cmd, node.attrs.module);
      if (typeof module === 'string') throw new Error(`its module ${node.attrs.module}: ${module}`);
      const [game] = await moduleGames(cmd, module, [], path);
      if (!game || game.entry.state !== 'installed') throw new Error(`${module.list} does not answer it`);
      const attrs = attrsOf(game.entry);
      await cmd.sys.vfs.update(cmd.access, path, { attrs });
      described.push({ path, attrs });
    } catch (error) {
      described.push({ path, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return described;
}
