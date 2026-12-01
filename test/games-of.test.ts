/**
 * One game module's games as its page reads them (`games-of`): whole, the module's own fields kept;
 * with a path, the game there alone, and none for a path that is no game of the module's.
 */
import { assertEquals } from '@std/assert';
import { moduleGames, readModule } from '@games/catalog';
import { type GameModule, gameName } from '@games/api';
import { gameNodes } from '@games/nodes';
import { fakeCommand, gameModule, householdVfs } from './fake-command.ts';

Deno.test("a game's path is a node right below /archive/games, without hidden or empty parts", () => {
  assertEquals(
    ['/archive/games/demo', '/archive/games/Star Rover (2)', '/archive/games', '/archive/games/demo/maps', '/archive/games/.fetch', '/archive/gamesx/demo', '/archive/games/']
      .map(gameName),
    ['demo', 'Star Rover (2)', undefined, undefined, undefined, undefined, undefined],
  );
});

Deno.test("a module's game nodes are its own, and a path is one of them or none", async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    await gameModule(vfs, 'rover', ['demo', 'full']);
    await gameModule(vfs, 'tiles', ['sky']);
    const cmd = fakeCommand(vfs);
    assertEquals((await gameNodes(cmd, 'rover')).map((game) => game.path), ['/archive/games/demo', '/archive/games/full']);
    assertEquals((await gameNodes(cmd, 'rover', '/archive/games/full')).map((game) => game.name), ['full']);
    assertEquals(await gameNodes(cmd, 'rover', '/archive/games/sky'), [], "another module's");
    assertEquals(await gameNodes(cmd, 'rover', '/archive/games/full/maps'), [], 'no game');
  } finally {
    await dispose();
  }
});

Deno.test("a module's games come whole, or the one game at a path", async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    await gameModule(vfs, 'rover', ['demo', 'full']);
    const cmd = fakeCommand(vfs);
    const module = await readModule(cmd, 'rover') as GameModule;
    const all = await moduleGames(cmd, module);
    assertEquals(all.map((game) => [game.entry.id, game.raw.maps]), [['demo', ['start']], ['full', ['start']]]);
    const one = await moduleGames(cmd, module, [], '/archive/games/full');
    assertEquals(one.map((game) => game.entry.id), ['full']);
  } finally {
    await dispose();
  }
});
