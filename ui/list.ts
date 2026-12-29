/**
 * How the Games page narrows, orders and shelves its games: by genre, and by title, by the year it
 * is from or by when it was added; and the facts a card says of one.
 */
import { compareNames } from '@ein/ui/lib';
import type { CatalogGame } from '../lib/api.ts';

/** The orders the page offers, the first its default: by title, the latest made first, or the games added last first. */
const GAME_SORTS = ['name', 'made', 'added'] as const;

export type GameSort = typeof GAME_SORTS[number];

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
 * `games` in the order `sort`: by title, A to Z, or the latest made or added first, those that say
 * no year, or no time of being added, after them by title.
 */
export function ordered(games: readonly CatalogGame[], sort: GameSort): CatalogGame[] {
  const byTitle = (a: CatalogGame, b: CatalogGame) => compareNames(a.title, b.title);
  if (sort === 'name') return games.toSorted(byTitle);
  const at = (game: CatalogGame) => (sort === 'made' ? game.year : game.added && Date.parse(game.added)) || -Infinity;
  return games.toSorted((a, b) => (at(a) === at(b) ? 0 : at(b) - at(a)) || byTitle(a, b));
}

/** What a genre is known by whatever its case and spacing: `Beat'em Up` and `Beat 'em up` are one. */
const genreKey = (genre: string): string => genre.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The genres `games` have, each once as the first of them says it, by name. */
export function genresOf(games: readonly CatalogGame[]): string[] {
  const found = new Map<string, string>();
  for (const { genre } of games) {
    if (genre && !found.has(genreKey(genre))) found.set(genreKey(genre), genre);
  }
  return [...found.values()].sort(compareNames);
}

/** The one of `genres` that `value`, a genre from the page's address, names; empty for none. */
export const genreOf = (genres: string[], value: string): string => !value ? '' : genres.find((genre) => genreKey(genre) === genreKey(value)) ?? '';

/** Whether `game` is of `genre`; every game is of the empty one. */
export const ofGenre = (game: CatalogGame, genre: string): boolean => !genre || (game.genre !== undefined && genreKey(game.genre) === genreKey(genre));

/** How many games a genre needs for a shelf of its own. */
const SHELF_LEAST = 2;

/** Some of the games as the page starts with them, by title; `genre` when they are one's. */
type GameShelf = { title: string; genre?: string; games: CatalogGame[] };

/**
 * `games` on shelves: one for each genre more than one is of, the fullest first, and what is left on
 * a last one, so that each of them is on one.
 */
export function genreShelves(games: readonly CatalogGame[]): GameShelf[] {
  const shelves: GameShelf[] = genresOf(games)
    .map((genre) => ({ title: genre, genre, games: ordered(games.filter((game) => ofGenre(game, genre)), 'name') }))
    .filter((shelf) => shelf.games.length >= SHELF_LEAST)
    .sort((a, b) => b.games.length - a.games.length);
  const shelved = new Set(shelves.flatMap((shelf) => shelf.games));
  const left = ordered(games.filter((game) => !shelved.has(game)), 'name');
  return left.length > 0 ? [...shelves, { title: shelves.length > 0 ? 'Other games' : 'Games', games: left }] : shelves;
}

/** What a game was made for, in words. One not here is said as the module says it. */
const PLATFORMS: Record<string, string> = { dos: 'DOS', megadrive: 'Mega Drive', snes: 'SNES', windows: 'Windows' };

/** The line under a game's name: when it is from and what it was made for, or, with neither, `otherwise`. */
export const gameFacts = ({ year, platform }: CatalogGame, otherwise = ''): string =>
  [year, platform && (PLATFORMS[platform] ?? platform)].filter(Boolean).join(', ') || otherwise;

/**
 * The games an upload into `dirs` added: those of `games` installed at a path in one of them, or
 * at one of them, that is not among the paths `before` had.
 */
export const addedGames = (games: CatalogGame[], before: ReadonlySet<string>, dirs: readonly string[]): CatalogGame[] =>
  games.filter((game) => game.state === 'installed' && game.path && !before.has(game.path) && dirs.some((dir) => game.path === dir || game.path!.startsWith(`${dir}/`)));
