/**
 * How the Games page narrows and orders its cards: by the reader's favourites as it opens, by
 * genre, and by title or by when it was added.
 */
import type { CatalogGame } from '../lib/api.ts';

/** The orders the page offers, the first its default: by title, or the games added last first. */
const GAME_SORTS = ['name', 'added'] as const;

type GameSort = typeof GAME_SORTS[number];

/** `value`, a sort from the page's address, as one of `GAME_SORTS`: the default for anything else. */
export const gameSort = (value: string): GameSort => (GAME_SORTS as readonly string[]).includes(value) ? value as GameSort : GAME_SORTS[0];

/**
 * The history state a game opened from the Games page is given: the page's address as it stood,
 * `search` its filter, genre and sort, for the game's page to link back to (`gamesListOf`).
 */
export const gamesListState = (search: string) => ({ gamesList: `/games${search}` });

/** The Games page a game's history `state` names (`gamesListState`), else the page unnarrowed. */
export const gamesListOf = (state: unknown): string => {
  const list = (state as { gamesList?: unknown } | null)?.gamesList;
  return typeof list === 'string' && list.startsWith('/games') ? list : '/games';
};

/** The history state of a game opened from the Games page's games played now to join its hosted game `id`: the page as it stood, and the game to join. */
export const gamesJoinState = (search: string, id: string) => ({ ...gamesListState(search), join: id });

/** The hosted game a game's history `state` was opened to join (`gamesJoinState`), if any. */
export const joinOf = (state: unknown): string | undefined => {
  const join = (state as { join?: unknown } | null)?.join;
  return typeof join === 'string' ? join : undefined;
};

/**
 * `games` in the order `sort`: by title, A to Z, or the games added last first, those with no time
 * of being added after them by title.
 */
export function ordered(games: CatalogGame[], sort: GameSort): CatalogGame[] {
  const byTitle = (a: CatalogGame, b: CatalogGame) => a.title.localeCompare(b.title);
  const shown = [...games];
  if (sort === 'name') return shown.sort(byTitle);
  const at = (game: CatalogGame) => game.added ? Date.parse(game.added) : -Infinity;
  return shown.sort((a, b) => at(b) - at(a) || byTitle(a, b));
}

/** What a genre is known by whatever its case and spacing: `Beat'em Up` and `Beat 'em up` are one. */
const genreKey = (genre: string): string => genre.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The genres `games` have, each once as the first of them says it, by name. */
export function genresOf(games: CatalogGame[]): string[] {
  const found = new Map<string, string>();
  for (const { genre } of games) {
    if (genre && !found.has(genreKey(genre))) found.set(genreKey(genre), genre);
  }
  return [...found.values()].sort((a, b) => a.localeCompare(b));
}

/** The one of `genres` that `value`, a genre from the page's address, names; empty for none. */
export const genreOf = (genres: string[], value: string): string => !value ? '' : genres.find((genre) => genreKey(genre) === genreKey(value)) ?? '';

/** Whether `game` is of `genre`; every game is of the empty one. */
export const ofGenre = (game: CatalogGame, genre: string): boolean => !genre || (game.genre !== undefined && genreKey(game.genre) === genreKey(genre));

/**
 * The games the page shows as it opens, without a genre and with nothing typed: the reader's
 * favourites (`favourites`, the paths they starred) when a game is among them, else every game. A
 * genre or the filter's text finds the rest.
 */
export const opening = (games: CatalogGame[], favourites: ReadonlySet<string>): CatalogGame[] => {
  const liked = games.filter((game) => game.path !== undefined && favourites.has(game.path));
  return liked.length > 0 ? liked : games;
};

/**
 * The games an upload into `dirs` added: those of `games` installed at a path in one of them, or
 * at one of them, that is not among the paths `before` had.
 */
export const addedGames = (games: CatalogGame[], before: ReadonlySet<string>, dirs: readonly string[]): CatalogGame[] =>
  games.filter((game) => game.state === 'installed' && game.path && !before.has(game.path) && dirs.some((dir) => game.path === dir || game.path!.startsWith(`${dir}/`)));
