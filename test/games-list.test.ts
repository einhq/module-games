/**
 * `games-list` reads every game module's drop-in in /etc/games.d, runs each list command as the
 * caller in JSON mode, and answers the modules, their games (installed first, each with its module,
 * and an installed one at a path with when it was added) and what could not be read: a drop-in that
 * is wrong, a list command that failed, an entry that is not a game; and each module's help, the
 * `help.md` beside its drop-in. Without a game module it answers nothing, and says so in text.
 */
import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { createTestContext } from '@ein/testing';
import type { GamesCatalog } from '@games/api';

const testCtx = createTestContext({ modules: ['games'], boot: true });

Deno.test({ name: 'games-list', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  await testCtx.setup();
  const admin = await testCtx.server.createShellClient();
  const put = (path: string, value: unknown) => admin.execString(`cat > ${path}`, { stdin: JSON.stringify(value) });

  try {
    await t.step('no game module is no games', async () => {
      assertEquals(await admin.execJson<GamesCatalog>('games-list'), { modules: [], games: [], problems: [] });
      assertStringIncludes(await admin.execString('games-list', { json: false }), 'No game module is installed.');
    });

    await t.step("each module's games, installed first, and what could not be read", async () => {
      await admin.execString('mkdir -p /etc/games.d/blocks /etc/games.d/tiles /etc/games.d/broken /etc/games.d/silent /tmp/games');
      await put('/tmp/games/blocks.json', [
        { id: 'free', title: 'Free Blocks', state: 'offered', download: 2048, about: 'A game free to fetch' },
        { id: 'one', title: 'Blocks One', state: 'installed', path: '/games/blocks/one', size: 4096, paks: ['data0.pak'] },
        { title: 'No id', state: 'installed' },
      ]);
      await put('/tmp/games/tiles.json', [{ id: 'sky', title: 'Sky Tiles', state: 'installed' }]);
      await admin.execString('mkdir -p /games/blocks/one');
      await put('/etc/games.d/blocks/games.json', { title: 'Blocks', route: '/blocks', list: 'cat /tmp/games/blocks.json', fetch: 'blocks-fetch', folder: '/games/blocks' });
      await admin.execString('cat > /etc/games.d/blocks/help.md', { stdin: '\nDrop a folder holding `data0.pak`.\n' });
      await put('/etc/games.d/tiles/games.json', { title: 'Tiles', route: '/tiles', list: 'cat /tmp/games/tiles.json', folder: '/games/tiles' });
      await put('/etc/games.d/broken/games.json', { title: 'Broken', route: 'nowhere', list: 'x', folder: '/games/broken' });
      await put('/etc/games.d/silent/games.json', { title: 'Silent', route: '/silent', list: 'cat /tmp/games/missing.json', folder: '/games/silent' });

      const catalog = await admin.execJson<GamesCatalog>('games-list');
      assertEquals(catalog.modules.map((module) => module.name), ['blocks', 'silent', 'tiles']);
      assertEquals(catalog.games.map((game) => [game.module, game.id, game.state]), [['blocks', 'one', 'installed'], ['tiles', 'sky', 'installed'], [
        'blocks',
        'free',
        'offered',
      ]]);
      // An installed game at a path was added as its node was made; one without a path has no time.
      const { added, ...one } = catalog.games[0];
      assertEquals(one, { id: 'one', title: 'Blocks One', state: 'installed', path: '/games/blocks/one', size: 4096, module: 'blocks' });
      assert(added && Math.abs(Date.parse(added) - Date.now()) < 60_000, `added ${added}`);
      assertEquals(catalog.games[1].added, undefined);
      assertEquals(catalog.modules.map((module) => module.help), ['Drop a folder holding `data0.pak`.', undefined, undefined]);
      assertEquals(catalog.problems.length, 3);
      assertStringIncludes(catalog.problems[0], 'broken: route is a path');
      assertStringIncludes(catalog.problems.join('\n'), 'blocks: a game has no id');
      assertStringIncludes(catalog.problems.join('\n'), 'silent: cat /tmp/games/missing.json failed');

      const text = await admin.execString('games-list', { json: false });
      assertStringIncludes(text, 'Blocks (blocks), played at /blocks/<id>, in /games/blocks');
      assertStringIncludes(text, '  one  Blocks One  4.0 KB');
      assertStringIncludes(text, '  free  Free Blocks  free to fetch  2.0 KB');
    });
  } finally {
    admin.close();
    await testCtx.teardown();
  }
});
