/**
 * `games-shelf` puts a game of a module with a shelf on the caller's own shelf, shown to them
 * alone, or, for the administrator with `--everyone`, on the module's, shown to everyone; `-d` takes
 * it off, and without a path it lists both. `games-list` answers the shelves each of the module's
 * games is on, and a game moved keeps its place on them. A path that is no game of such a module
 * changes nothing.
 */
import { assertEquals, assertRejects, assertStringIncludes } from '@std/assert';
import { createTestContext, type ShellClient } from '@ein/testing';
import type { GamesCatalog, ShelfEntry } from '@games/api';

const testCtx = createTestContext({ modules: ['games'], boot: true });

Deno.test({ name: 'games-shelf', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  await testCtx.setup();
  const admin = await testCtx.server.createShellClient();
  const clients: ShellClient[] = [admin];
  const put = (path: string, value: unknown) => admin.execString(`cat > ${path} && chmod 644 ${path}`, { stdin: JSON.stringify(value) });
  const listRover = (paths: string[]) =>
    put('/tmp/games/rover.json', paths.map((path) => ({ id: path.slice(path.lastIndexOf('/') + 1), title: path, state: 'installed', path })));
  const shelvesIn = async (client: ShellClient) => Object.fromEntries((await client.execJson<GamesCatalog>('games-list')).games.map((game) => [game.id, game.shelves ?? []]));

  try {
    for (const name of ['anna', 'bo']) await admin.execString(`user-create ${name} && user-passwd ${name} --new-password hunter2`);
    await admin.execString(
      'mkdir -p /etc/games.d/rover /etc/games.d/tiles /tmp/games /games/rover/one /games/rover/two /games/tiles/sky && chmod 755 /tmp/games /games /games/rover /games/rover/one /games/rover/two /games/tiles /games/tiles/sky',
    );
    await put('/etc/games.d/rover/games.json', { title: 'Rover', route: '/rover', list: 'cat /tmp/games/rover.json', folder: '/games/rover', shelf: true });
    await put('/etc/games.d/tiles/games.json', { title: 'Tiles', route: '/tiles', list: 'cat /tmp/games/tiles.json', folder: '/games/tiles' });
    await listRover(['/games/rover/one', '/games/rover/two']);
    await put('/tmp/games/tiles.json', [{ id: 'sky', title: 'Sky Tiles', state: 'installed', path: '/games/tiles/sky' }]);
    const signIn = async (username: string) => {
      const client = await testCtx.server.createShellClient({ username, password: 'hunter2' });
      clients.push(client);
      return client;
    };
    const anna = await signIn('anna');
    const bo = await signIn('bo');

    await t.step('a game on no shelf is on none', async () => {
      assertEquals(await shelvesIn(anna), { one: [], two: [], sky: [] });
      assertEquals(await anna.execJson<ShelfEntry[]>('games-shelf'), []);
    });

    await t.step("a member's own shelf is theirs alone", async () => {
      assertEquals(await anna.execJson('games-shelf /games/rover/one'), { ok: true });
      // Put on again, it stays on once.
      await anna.execJson('games-shelf /games/rover/one');
      assertEquals(await shelvesIn(anna), { one: ['own'], two: [], sky: [] });
      assertEquals(await shelvesIn(bo), { one: [], two: [], sky: [] });
      assertEquals(await anna.execJson<ShelfEntry[]>('games-shelf'), [{ shelf: 'own', module: 'rover', path: '/games/rover/one' }]);
    });

    await t.step("the module's shelf is the administrator's, and shows its games to everyone", async () => {
      await assertRejects(() => anna.execJson('games-shelf --everyone /games/rover/two'), Error, 'only the administrator');
      await admin.execJson('games-shelf --everyone /games/rover/two');
      assertEquals(await shelvesIn(anna), { one: ['own'], two: ['everyone'], sky: [] });
      assertEquals(await shelvesIn(bo), { one: [], two: ['everyone'], sky: [] });
      // Nobody but the administrator changes it.
      await assertRejects(() => anna.execString('rm /games/rover/.shelf/two'));
    });

    await t.step('a game moved keeps its place on the shelves', async () => {
      await admin.execString('mv /games/rover/one /games/rover/uno && mv /games/rover/two /games/rover/dos');
      await listRover(['/games/rover/uno', '/games/rover/dos']);
      assertEquals(await shelvesIn(anna), { uno: ['own'], dos: ['everyone'], sky: [] });
      assertEquals(await anna.execJson<ShelfEntry[]>('games-shelf'), [
        { shelf: 'everyone', module: 'rover', path: '/games/rover/dos' },
        { shelf: 'own', module: 'rover', path: '/games/rover/uno' },
      ]);
    });

    await t.step('-d takes a game off', async () => {
      await anna.execJson('games-shelf -d /games/rover/uno');
      await admin.execJson('games-shelf --everyone -d /games/rover/dos');
      assertEquals(await shelvesIn(anna), { uno: [], dos: [], sky: [] });
      assertStringIncludes(await anna.execString('games-shelf', { json: false }), 'No game is on a shelf.');
    });

    await t.step('a path that is no game of a module with a shelf changes nothing', async () => {
      await assertRejects(() => anna.execJson('games-shelf /games/tiles/sky'), Error, 'no game of a module with a shelf');
      await assertRejects(() => anna.execJson('games-shelf /games/rover/uno /games/rover/none'), Error, 'there is no such game');
      assertEquals(await anna.execJson<ShelfEntry[]>('games-shelf'), []);
    });
  } finally {
    for (const client of clients) client.close();
    await testCtx.teardown();
  }
});
