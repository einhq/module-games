/**
 * A game from where it was before games were nodes made a game node (`games-adopt`): a file game's
 * file in it, with its cover and touch layout, its old servers folder gone; a folder game's files in
 * it and the folder gone; a favourite that led to the game led to it; each player's saves named as
 * the game. What everyone else could read there they no longer do.
 */
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS } from '@ein/testing';
import { adoptGame } from '@games/adopt';
import { ANNA, fakeCommand, gameModule, householdVfs } from './fake-command.ts';

Deno.test('a file game and a folder game become game nodes, their favourites and saves with them', async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    const admin = fakeCommand(vfs);
    await gameModule(vfs, 'rover', []);
    await admin.execute(`mkdir -p '/groups/users/rover/STAR'`);
    await admin.execute(`mkdir -p '/groups/users/rover/moon.rvr/.servers'`);
    await admin.execute(`mkdir -p '/home/anna/stars'`);
    await admin.execute(`mkdir -p '/home/anna/.games/rover/moon-rover'`);
    // A file game is a file; mkdir made the path above it as a directory, so it is made again as one.
    await vfs.unlink(ADMIN_ACCESS, '/groups/users/rover/moon.rvr', '/groups/users/rover', { recursive: true });
    await vfs.create(ADMIN_ACCESS, 'file', '/groups/users/rover', 'moon.rvr');
    await vfs.create(ADMIN_ACCESS, 'file', '/groups/users/rover/moon.rvr', 'coverPhoto');
    await vfs.create(ADMIN_ACCESS, 'file', '/groups/users/rover/moon.rvr', '.touch.json');
    await admin.execute(`mkdir -p '/groups/users/rover/moon.rvr/.servers'`);
    await vfs.create(ADMIN_ACCESS, 'file', '/groups/users/rover/STAR', 'data.pak', { props: { mode: 0o775 } });
    await vfs.create(ADMIN_ACCESS, 'softlink', '/home/anna/stars', 'moon.rvr', {
      props: { uid: ANNA.uid, gid: ANNA.gid, mode: 0o777, softlink: '/groups/users/rover/moon.rvr' },
    });

    const moon = await adoptGame(admin, 'rover', '/groups/users/rover/moon.rvr', 'moon', 'moon-rover');
    assertEquals(moon, { path: '/archive/games/moon', files: 1, links: 1, saves: 1 });
    assertEquals((await vfs.children(ADMIN_ACCESS, '/archive/games/moon')).map((child) => child.name).sort(), ['.touch.json', 'coverPhoto', 'moon.rvr']);
    assertEquals(await vfs.exists(ADMIN_ACCESS, '/archive/games/moon/moon.rvr/.servers'), false);
    assertEquals((await vfs.get(ADMIN_ACCESS, '/home/anna/stars/moon.rvr', { follow: false })).props.softlink, '/archive/games/moon');
    assertEquals([await vfs.exists(ADMIN_ACCESS, '/home/anna/.games/rover/moon'), await vfs.exists(ADMIN_ACCESS, '/home/anna/.games/rover/moon-rover')], [true, false]);
    assertEquals((await vfs.get(ADMIN_ACCESS, '/archive/games/moon')).attrs.module, 'rover');

    // A game made and left empty, as by a setup cut short, is the game it is adopted as.
    await vfs.ensure(ADMIN_ACCESS, 'game', '/archive/games', 'star', { attrs: { module: 'rover' } });
    const star = await adoptGame(admin, 'rover', '/groups/users/rover/STAR', 'star');
    assertEquals(star, { path: '/archive/games/star', files: 1, links: 0, saves: 0 });
    assertEquals((await vfs.children(ADMIN_ACCESS, '/archive/games/star')).map((child) => child.name), ['data.pak']);
    assertEquals((await vfs.get(ADMIN_ACCESS, '/archive/games/star/data.pak')).props.mode & 0o006, 0);
    assertEquals(await vfs.exists(ADMIN_ACCESS, '/groups/users/rover/STAR'), false);
  } finally {
    await dispose();
  }
});
