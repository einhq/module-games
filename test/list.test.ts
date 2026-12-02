/**
 * The Games page's cards narrowed to a module and ordered: by title by default, or the games added
 * last first with those that have no time after them, and a sort the page does not know read as the default;
 * and the page as it stood, which a game opened from it links back to.
 */
import { assertEquals } from '@std/assert';
import type { CatalogGame } from '@games/api';
import { addedGames, gamesJoinState, gamesListOf, gamesListState, gameSort, genreOf, genresOf, joinOf, ofGenre, opening, ordered } from '../ui/list.ts';

const game = (module: string, title: string, added?: string): CatalogGame => ({ id: title, title, state: 'installed', module, ...(added ? { added } : {}) });

const games = [
  game('rover', 'Star Rover', '2026-01-02T00:00:00.000Z'),
  game('tiles', 'Sky Tiles'),
  game('rover', 'Rover Two', '2026-03-01T00:00:00.000Z'),
  game('tiles', 'Moon Tiles', '2026-02-01T00:00:00.000Z'),
  game('tiles', 'Ash Tiles'),
];
const titles = (shown: CatalogGame[]) => shown.map((each) => each.title);

Deno.test('by title, A to Z, from every module', () => {
  assertEquals(titles(ordered(games, 'name')), ['Ash Tiles', 'Moon Tiles', 'Rover Two', 'Sky Tiles', 'Star Rover']);
});

Deno.test('the games added last first, then those without a time by title', () => {
  assertEquals(titles(ordered(games, 'added')), ['Rover Two', 'Moon Tiles', 'Star Rover', 'Ash Tiles', 'Sky Tiles']);
});

Deno.test('the genres games say, each once whatever its spelling, by name', () => {
  const of = (genre?: string) => ({ ...game('tiles', genre ?? 'none'), ...(genre ? { genre } : {}) });
  const said = [of("Beat'em Up"), of('Shooter'), of(), of("Beat 'em up"), of('Platform')];
  assertEquals(genresOf(said), ["Beat'em Up", 'Platform', 'Shooter']);
  assertEquals([genreOf(genresOf(said), "beat 'em up"), genreOf(genresOf(said), 'Racing'), genreOf(genresOf(said), '')], ["Beat'em Up", '', '']);
  assertEquals(said.filter((each) => ofGenre(each, "Beat'em Up")).length, 2);
  assertEquals(said.filter((each) => ofGenre(each, '')).length, 5);
});

Deno.test('a sort from the address', () => {
  assertEquals([gameSort(''), gameSort('added'), gameSort('size')], ['name', 'added', 'name']);
});

Deno.test('the list given is left as it was', () => {
  const before = titles(games);
  ordered(games, 'name');
  assertEquals(titles(games), before);
});

Deno.test('a game links back to the page narrowed as it was opened from', () => {
  assertEquals(gamesListOf(gamesListState('?module=retro&sort=added')), '/games?module=retro&sort=added');
  assertEquals(gamesListOf(gamesListState('')), '/games');
});

Deno.test('a game opened some other way links back to every game', () => {
  for (const state of [null, undefined, {}, { gamesList: 7 }, { gamesList: '/elsewhere' }]) assertEquals(gamesListOf(state), '/games');
});

Deno.test("the page opens on the reader's favourites, and on every game while none is", () => {
  const at = (title: string): CatalogGame => ({ ...game('rover', title), path: `/games/rover/${title}` });
  const offered: CatalogGame = { ...game('tiles', 'Free Tiles'), state: 'offered' };
  const all = [at('One'), at('Two'), offered];
  assertEquals(titles(opening(all, new Set())), ['One', 'Two', 'Free Tiles']);
  assertEquals(titles(opening(all, new Set(['/games/rover/Two', '/elsewhere']))), ['Two']);
  // Favourites that are no game here leave every game.
  assertEquals(titles(opening(all, new Set(['/elsewhere']))), ['One', 'Two', 'Free Tiles']);
});

Deno.test('the games an upload added: installed in a directory it went into, and not there before', () => {
  const at = (title: string, path: string, state: CatalogGame['state'] = 'installed'): CatalogGame => ({ ...game('rover', title), path, state });
  const games = [
    at('Old', '/games/rover/old.rvr'),
    at('New', '/games/rover/new.rvr'),
    at('Inside', '/games/rover/pack/one.rvr'),
    at('Own', '/games/rover/own'),
    at('Elsewhere', '/games/tiles/sky'),
    at('Offered', '/games/rover/free', 'offered'),
    at('Prefix', '/games/rover/owner/x'),
  ];
  const before = new Set(['/games/rover/old.rvr']);
  assertEquals(titles(addedGames(games, before, ['/games/rover'])), ['New', 'Inside', 'Own', 'Prefix']);
  assertEquals(titles(addedGames(games, before, ['/games/rover/own'])), ['Own']);
  assertEquals(titles(addedGames(games, before, [])), []);
});

Deno.test('a game opened from the games played now joins the one chosen, and links back to the page as it stood', () => {
  const state = gamesJoinState('?genre=Shooter', 'k3x9');
  assertEquals(gamesListOf(state), '/games?genre=Shooter');
  assertEquals(joinOf(state), 'k3x9');
  for (const other of [null, undefined, {}, gamesListState(''), { join: 7 }]) assertEquals(joinOf(other), undefined);
});
