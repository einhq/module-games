/**
 * `games-added` sorts the games an upload made into new ones and copies of a game of their module
 * already here, which it removes: a game of one file by that file's SHA-256 whatever it is called, one
 * of more files by their paths and SHA-256s. A second copy in one upload is a copy of the first. A
 * path that is no game of a module's changes nothing. `games-new` makes each game, under a free name.
 */
import { assertEquals, assertRejects } from '@std/assert';
import { createTestContext } from '@ein/testing';
import type { AddedGames } from '@games/api';

const testCtx = createTestContext({ modules: ['games'], boot: true });

Deno.test({ name: 'games-added', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  await testCtx.setup();
  const admin = await testCtx.server.createShellClient();
  const put = (path: string, text: string) => admin.execString(`cat > '${path}'`, { stdin: text });
  const there = async (path: string) => (await admin.execString(`test -e '${path}' && echo yes || echo no`, { json: false })).trim() === 'yes';
  const listing = (paths: string[]) =>
    put('/tmp/games/rover.json', JSON.stringify(paths.map((path) => ({ id: path.slice(path.lastIndexOf('/') + 1), title: path, state: 'installed', path }))));
  /** A new game of Rover's named `name`, or the first free name after it, holding `files`: where it is. */
  const game = async (name: string, files: Record<string, string>) => {
    const { path } = await admin.execJson<{ path: string }>(`games-new rover '${name}'`);
    for (const [file, text] of Object.entries(files)) {
      if (file.includes('/')) await admin.execString(`mkdir -p '${path}/${file.slice(0, file.lastIndexOf('/'))}'`);
      await put(`${path}/${file}`, text);
    }
    return path;
  };

  try {
    await admin.execString('mkdir -p /etc/games.d/rover /tmp/games');
    await put('/etc/games.d/rover/games.json', JSON.stringify({ title: 'Rover', route: '/rover', list: 'cat /tmp/games/rover.json' }));
    const star = await game('star', { 'star.rvr': 'a star rover' });
    const one = await game('one', { 'data.pak': 'data', 'maps/e1.map': 'map' });

    await t.step('games-new takes a free name: the name given, else the first numbered one', async () => {
      assertEquals([star, one], ['/archive/games/star', '/archive/games/one']);
      assertEquals((await admin.execJson<{ path: string }>("games-new rover 'star'")).path, '/archive/games/star (2)');
      await admin.execString("rm -r '/archive/games/star (2)'");
    });

    await t.step('a copy of a one-file game, by any name, is removed; a new one is kept', async () => {
      const again = await game('star', { 'star (2).rvr': 'a star rover' });
      const renamed = await game('Renamed', { 'Renamed.rvr': 'a star rover' });
      const moon = await game('moon', { 'moon.rvr': 'a moon rover' });
      await listing([star, one, again, renamed, moon]);
      const sorted = await admin.execJson<AddedGames>(`games-added '${again}' '${renamed}' '${moon}'`);
      assertEquals(sorted, { added: [moon], copies: [{ path: again, game: star }, { path: renamed, game: star }] });
      assertEquals([await there(again), await there(renamed), await there(moon)], [false, false, true]);
    });

    await t.step('two of the same new game in one upload: the second is a copy of the first', async () => {
      const sun = await game('sun', { 'sun.rvr': 'a sun rover' });
      const sunAgain = await game('sun', { 'sun.rvr': 'a sun rover' });
      await listing([star, sun, sunAgain]);
      assertEquals(await admin.execJson<AddedGames>(`games-added '${sun}' '${sunAgain}'`), { added: [sun], copies: [{ path: sunAgain, game: sun }] });
    });

    await t.step('a game of more files is a copy when it holds the same files; one file more or other is new', async () => {
      const oneAgain = await game('one-again', { 'data.pak': 'data', 'maps/e1.map': 'map' });
      const other = await game('other', { 'data.pak': 'data', 'maps/e1.map': 'another map' });
      await listing([one, oneAgain, other]);
      assertEquals(await admin.execJson<AddedGames>(`games-added '${oneAgain}' '${other}'`), { added: [other], copies: [{ path: oneAgain, game: one }] });
      assertEquals([await there(oneAgain), await there(other)], [false, true]);
    });

    await t.step("a path that is no game of a module's changes nothing", async () => {
      await assertRejects(() => admin.execJson('games-added /archive/games/moon /tmp/games/rover.json'), Error, "no game of a game module's");
      assertEquals(await there('/archive/games/moon'), true);
    });
  } finally {
    admin.close();
    await testCtx.teardown();
  }
});
