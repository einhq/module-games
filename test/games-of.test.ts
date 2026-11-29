/**
 * One game module's games as its page reads them (`games-of`): whole, the module's own fields kept;
 * with a path, the game there alone, and none for a path that is no game's in the module's folder.
 */
import { assertEquals } from '@std/assert';
import { inFolder, moduleGames, readModule } from '@games/catalog';
import type { GameModule } from '@games/api';
import { fakeCommand, gameModule, householdVfs } from './fake-command.ts';

Deno.test("a shared path is a game's below the module's folder, without hidden or empty parts", () => {
  const folder = '/groups/users/rover';
  assertEquals(
    [
      '/groups/users/rover/demo',
      '/groups/users/rover/nes/a.nes',
      '/groups/users/rover',
      '/groups/users/rover/../x',
      '/groups/users/rover/.fetch-demo',
      '/groups/users/roverx/demo',
      '/groups/users/rover//demo',
    ]
      .map((path) => inFolder(folder, path)),
    [true, true, false, false, false, false, false],
  );
});

Deno.test("a module's games come whole, or the one game at a path", async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    await gameModule(vfs, 'rover', ['demo', 'full']);
    const cmd = fakeCommand(vfs);
    const module = await readModule(cmd, 'rover') as GameModule;
    const all = await moduleGames(cmd, module);
    assertEquals(all.map((game) => [game.entry.id, game.raw.maps]), [['demo', ['start']], ['full', ['start']]]);
    const one = await moduleGames(cmd, module, [], '/groups/users/rover/full');
    assertEquals(one.map((game) => game.entry.id), ['full']);
  } finally {
    await dispose();
  }
});
