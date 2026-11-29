/**
 * The Games page's cards narrowed to a module and ordered: by title by default, or the games added
 * last first with those that have no time after them, and a sort the page does not know read as the default;
 * and the page as it stood, which a game opened from it links back to.
 */
import { assertEquals } from '@std/assert';
import type { CatalogGame } from '@games/api';
import { gamesListOf, gamesListState, gameSort, shelve } from '../ui/shelf.ts';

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
  assertEquals(titles(shelve(games, '', 'name')), ['Ash Tiles', 'Moon Tiles', 'Rover Two', 'Sky Tiles', 'Star Rover']);
});

Deno.test('the games added last first, then those without a time by title', () => {
  assertEquals(titles(shelve(games, '', 'added')), ['Rover Two', 'Moon Tiles', 'Star Rover', 'Ash Tiles', 'Sky Tiles']);
});

Deno.test("one module's games", () => {
  assertEquals(titles(shelve(games, 'rover', 'name')), ['Rover Two', 'Star Rover']);
  assertEquals(titles(shelve(games, 'tiles', 'added')), ['Moon Tiles', 'Ash Tiles', 'Sky Tiles']);
});

Deno.test('a sort from the address', () => {
  assertEquals([gameSort(''), gameSort('added'), gameSort('size')], ['name', 'added', 'name']);
});

Deno.test('the list given is left as it was', () => {
  const before = titles(games);
  shelve(games, '', 'name');
  assertEquals(titles(games), before);
});

Deno.test('a game links back to the page narrowed as it was opened from', () => {
  assertEquals(gamesListOf(gamesListState('?module=retro&sort=added')), '/games?module=retro&sort=added');
  assertEquals(gamesListOf(gamesListState('')), '/games');
});

Deno.test('a game opened some other way links back to every game', () => {
  for (const state of [null, undefined, {}, { gamesList: 7 }, { gamesList: '/elsewhere' }]) assertEquals(gamesListOf(state), '/games');
});
