/**
 * `keepFromMediaWork` gives each game module's folder an empty `processing` attribute, so the media
 * work leaves the pictures in it alone (ein/core#1662), and says which folders it kept, which were
 * kept already and which are not there yet; with a folder, only that one.
 */
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS } from '@ein/testing';
import { PROCESSING_ATTR } from '@ein/client';
import { keepFromMediaWork } from '@games/folders';
import { fakeCommand, householdVfs } from './fake-command.ts';

Deno.test('every game module folder there is kept out of the media work, once', async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    const admin = fakeCommand(vfs);
    for (const [module, folder] of [['blocks', '/games/blocks'], ['tiles', '/games/tiles']]) {
      await admin.execute(`mkdir -p '/etc/games.d/${module}'`);
      await vfs.create(ADMIN_ACCESS, 'file', `/etc/games.d/${module}`, 'games.json', { props: { tier: 'db' } });
      const handle = await vfs.open(ADMIN_ACCESS, `/etc/games.d/${module}/games.json`, { mode: 'w' });
      await handle.write(new TextEncoder().encode(JSON.stringify({ title: module, route: `/${module}`, list: `${module}-list`, folder })));
      await handle.close();
    }
    await admin.execute(`mkdir -p '/games/blocks'`);

    assertEquals(await keepFromMediaWork(admin), [
      { module: 'blocks', folder: '/games/blocks', outcome: 'kept' },
      { module: 'tiles', folder: '/games/tiles', outcome: 'missing' },
    ]);
    assertEquals((await vfs.get(ADMIN_ACCESS, '/games/blocks')).attrs[PROCESSING_ATTR], []);

    await admin.execute(`mkdir -p '/games/tiles'`);
    assertEquals(await keepFromMediaWork(admin, '/games/tiles'), [{ module: 'tiles', folder: '/games/tiles', outcome: 'kept' }]);
    assertEquals(await keepFromMediaWork(admin, '/games/other'), []);
    assertEquals((await keepFromMediaWork(admin)).map((done) => done.outcome), ['already', 'already']);
  } finally {
    await dispose();
  }
});
