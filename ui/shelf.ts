/** How the Games page narrows and orders its cards: by the module a game is from, and by title or by when it was added. */
import type { CatalogGame } from '../lib/api.ts';

/** The orders the page offers, the first its default: by title, or the games added last first. */
const GAME_SORTS = ['name', 'added'] as const;

type GameSort = typeof GAME_SORTS[number];

/** `value`, a sort from the page's address, as one of `GAME_SORTS`: the default for anything else. */
export const gameSort = (value: string): GameSort => (GAME_SORTS as readonly string[]).includes(value) ? value as GameSort : GAME_SORTS[0];

/**
 * The history state a game opened from the Games page is given: the page's address as it stood,
 * `search` its filter, module and sort, for the game's page to link back to (`gamesListOf`).
 */
export const gamesListState = (search: string) => ({ gamesList: `/games${search}` });

/** The Games page a game's history `state` names (`gamesListState`), else the page unnarrowed. */
export const gamesListOf = (state: unknown): string => {
  const list = (state as { gamesList?: unknown } | null)?.gamesList;
  return typeof list === 'string' && list.startsWith('/games') ? list : '/games';
};

/**
 * `games` from `module` (every module's when empty), in the order `sort`: by title, A to Z, or the
 * games added last first, those with no time of being added after them by title.
 */
export function shelve(games: CatalogGame[], module: string, sort: GameSort): CatalogGame[] {
  const byTitle = (a: CatalogGame, b: CatalogGame) => a.title.localeCompare(b.title);
  const shown = games.filter((game) => !module || game.module === module);
  if (sort === 'name') return shown.sort(byTitle);
  const at = (game: CatalogGame) => game.added ? Date.parse(game.added) : -Infinity;
  return shown.sort((a, b) => at(b) - at(a) || byTitle(a, b));
}
