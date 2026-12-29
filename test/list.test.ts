/**
 * The Games page's cards narrowed to a genre and ordered: by title by default, or the games made or
 * added last first with those that say no time after them, and a sort the page does not know read as
 * the default; the shelves it starts with; and the page as it stood, which a game opened from it
 * links back to.
 */
import { assertEquals } from '@std/assert';
import type { CatalogGame } from '@games/api';
import { addedGames, gameFacts, gamesJoinState, gamesListOf, gamesListState, gameSort, genreOf, genreShelves, genresOf, joinOf, ofGenre, ordered } from '../ui/list.ts';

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

Deno.test('the latest made first, then those that say no year by title', () => {
  const from = (title: string, year?: number): CatalogGame => ({ ...game('tiles', title), ...(year ? { year } : {}) });
  assertEquals(titles(ordered([from('Old', 1981), from('Undated'), from('New', 1997), from('Also new', 1997), from('Blank')], 'made')), [
    'Also new',
    'New',
    'Old',
    'Blank',
    'Undated',
  ]);
});

Deno.test("each game stands on one shelf: its genre's, where another is of it, or the last", () => {
  const of = (title: string, genre?: string): CatalogGame => ({ ...game('tiles', title), ...(genre ? { genre } : {}) });
  const shelves = (games: CatalogGame[]) => genreShelves(games).map((shelf) => [shelf.title, shelf.genre, titles(shelf.games)]);
  assertEquals(
    shelves([of('Ash', 'Racing'), of('Moon', "Beat'em Up"), of('Sky', 'Shooter'), of('Bell', "Beat 'em up"), of('Dune', 'Shooter'), of('Cove', 'Shooter'), of('Elm')]),
    [
      ['Shooter', 'Shooter', ['Cove', 'Dune', 'Sky']],
      ["Beat'em Up", "Beat'em Up", ['Bell', 'Moon']],
      ['Other games', undefined, ['Ash', 'Elm']],
    ],
  );
  assertEquals(shelves([of('Ash', 'Racing'), of('Elm')]), [['Games', undefined, ['Ash', 'Elm']]]);
  assertEquals(shelves([]), []);
});

Deno.test('the facts of a game: its year and what it was made for, or what is said without them', () => {
  assertEquals(gameFacts({ ...game('rover', 'One'), year: 1993, platform: 'megadrive' }, 'Star Rover'), '1993, Mega Drive');
  assertEquals(gameFacts({ ...game('rover', 'One'), platform: 'Amiga' }, 'Star Rover'), 'Amiga');
  assertEquals([gameFacts(game('rover', 'One'), 'Star Rover'), gameFacts(game('rover', 'One'))], ['Star Rover', '']);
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
  assertEquals([gameSort(''), gameSort('added'), gameSort('made'), gameSort('size')], ['name', 'added', 'made', 'name']);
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
