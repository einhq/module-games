/**
 * A game's share link opens that game, its files and what is added to them, and none of the others;
 * and what an earlier release left open to anyone who is not signed in is closed,
 * with the game's own links still opening all of it.
 */
import { assert, assertEquals } from '@std/assert';
import type { ShareLinkCreated } from '@ein/api';
import { ADMIN_ACCESS, createTestContext } from '@ein/testing';
import type { GamesRepairAnswer } from '@games/api';

const testCtx = createTestContext({ modules: ['games'], boot: true });
const ROOT = '/archive/games';

Deno.test({ name: 'games and share links', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const admin = await testCtx.server.createShellClient();
  await admin.execString('for name in anna bo; do user-create $name && user-passwd $name --new-password hunter2; done');
  await admin.execString('mkdir -p /etc/games.d/rover');
  await admin.execString('cat > /etc/games.d/rover/games.json', { stdin: JSON.stringify({ title: 'Rover', route: '/rover', list: 'rover-games' }) });
  const anna = await testCtx.server.createShellClient({ username: 'anna', password: 'hunter2' });
  const bo = await testCtx.server.createShellClient({ username: 'bo', password: 'hunter2' });
  const visitor = await testCtx.server.createShellClient({ login: false });
  const may = async (command: string) => (await visitor.exec(command)).success;
  const add = async (name: string) => {
    await anna.execJson(`games-new rover ${name}`);
    await anna.execString(`mkdir ${ROOT}/${name}/maps && echo ${name} > ${ROOT}/${name}/maps/one.map`);
    return `${ROOT}/${name}`;
  };
  try {
    const star = await add('star');
    const moon = await add('moon');

    await t.step('a link opens its game and no other', async () => {
      const { link } = await anna.execJson<ShareLinkCreated>(`share-link create ${star}`);
      await visitor.execJson(`share-link open ${link.token} --session`);
      assert(await may(`cat ${star}/maps/one.map`));
      for (const command of [`stat ${moon}`, `ls ${moon}`, `ls ${moon}/maps`, `cat ${moon}/maps/one.map`, `ls ${ROOT}`]) assertEquals(await may(command), false, command);
      assertEquals((await bo.execString(`cat ${moon}/maps/one.map`)).trim(), 'moon');
      // What is added to the game since, its touch layout say, is opened too.
      await bo.execString(`echo layout > ${star}/.touch.json`);
      assert(await may(`cat ${star}/.touch.json`));
    });

    await t.step('what everyone else could read is closed to them, and left to accounts and to the links of the game', async () => {
      await admin.execString(`chmod 775 ${moon} ${moon}/maps ${moon}/maps/one.map`);
      // As a fetched release was, the administrator's own, which a member's link was not let into.
      await admin.execString(`echo pak > ${star}/pak0.pak`);
      await vfs.update(ADMIN_ACCESS, `${star}/pak0.pak`, { props: { mode: 0o755, gid: 0, acl: [] } });
      assert(await may(`cat ${moon}/maps/one.map`));
      assertEquals(await admin.execJson<GamesRepairAnswer>('games-repair'), { open: 4, applied: false });
      assertEquals(await admin.execJson<GamesRepairAnswer>('games-repair --apply'), { open: 4, applied: true });
      assertEquals(await admin.execJson<GamesRepairAnswer>('games-repair'), { open: 0, applied: false });
      assertEquals([await may(`cat ${moon}/maps/one.map`), await may(`stat ${moon}`)], [false, false]);
      assert(await may(`cat ${star}/pak0.pak`));
      for (const path of [`${moon}/maps/one.map`, `${star}/pak0.pak`]) assert((await bo.exec(`cat ${path}`)).success, path);
      assertEquals((await anna.exec('games-repair --apply')).success, false);
    });

    await t.step('what is mounted among them is closed too', async () => {
      const mnt = `${ROOT}/mnt`;
      await admin.execString(`mkdir ${mnt} && mount ${mnt} memory && mkdir ${mnt}/sub && echo a > ${mnt}/a.txt && echo b > ${mnt}/sub/b.txt`);
      const mounted = [mnt, `${mnt}/a.txt`, `${mnt}/sub`, `${mnt}/sub/b.txt`];
      for (const path of mounted) await vfs.update(ADMIN_ACCESS, path, { props: { mode: 0o775 } });
      assert((await admin.execJson<GamesRepairAnswer>('games-repair --apply')).open >= mounted.length);
      for (const path of mounted) assertEquals((await vfs.get(ADMIN_ACCESS, path)).props.mode & 0o006, 0, path);
      assertEquals(await admin.execJson<GamesRepairAnswer>('games-repair'), { open: 0, applied: false });
      await admin.execString(`unmount ${mnt}`);
    });

    await t.step('what cannot be closed without taking it from accounts is left as it is and told of, and the rest is closed', async () => {
      const host = await Deno.makeTempDir();
      const last = `${ROOT}/zz`;
      const locked = `${ROOT}/locked`;
      const kept = `${ROOT}/kept`;
      try {
        await Deno.writeTextFile(`${host}/a.txt`, 'a');
        await Deno.chmod(`${host}/a.txt`, 0o644);
        await Deno.chmod(host, 0o755);
        await admin.execString(`mkdir ${kept} ${locked} ${last} && mount ${kept} filesystem filesPath=${host} && mount ${locked} filesystem filesPath=${host},readonly`);
        await vfs.update(ADMIN_ACCESS, last, { props: { mode: 0o775 } });
        const { success, error } = await admin.exec('games-repair --apply');
        assertEquals(success, false);
        assert(String(error).includes(`4 could not be closed or looked through, the first ${kept}: `), String(error));
        assertEquals((await Deno.stat(`${host}/a.txt`)).mode! & 0o777, 0o644);
        assertEquals((await bo.execString(`cat ${kept}/a.txt`)).trim(), 'a');
        assertEquals((await vfs.get(ADMIN_ACCESS, last)).props.mode & 0o006, 0);
      } finally {
        for (const path of [kept, locked]) await admin.exec(`unmount ${path}`);
        await Deno.remove(host, { recursive: true });
      }
      // As EiN runs it by itself after an update.
      await admin.execString('repairs run games/others');
    });

    await t.step('a mount whose folder is gone is told of, and all beside it is closed', async () => {
      const host = await Deno.makeTempDir();
      const [holder, other] = [`${ROOT}/holder`, `${ROOT}/other`];
      await admin.execString(`mkdir -p ${holder}/gone ${holder}/beside ${other}/sub && mount ${holder}/gone filesystem filesPath=${host}`);
      await Deno.remove(host);
      try {
        for (const path of [`${holder}/beside`, other, `${other}/sub`]) await vfs.update(ADMIN_ACCESS, path, { props: { mode: 0o775 } });
        const { success, error } = await admin.exec('games-repair --apply');
        assertEquals(success, false);
        assert(String(error).includes(`the first ${holder}/gone: `), String(error));
        for (const path of [`${holder}/beside`, other, `${other}/sub`]) assertEquals((await vfs.get(ADMIN_ACCESS, path)).props.mode & 0o006, 0, path);
      } finally {
        await admin.exec(`unmount ${holder}/gone`);
      }
    });

    await t.step('what is made in their folder while it runs is closed too', async () => {
      await vfs.update(ADMIN_ACCESS, ROOT, { props: { mode: 0o775 } });
      const late = `${ROOT}/late`;
      const updateEach = vfs.updateEach.bind(vfs);
      vfs.updateEach = (async (...args: Parameters<typeof updateEach>) => {
        // As late as can be: the folder is about to be closed.
        if (args[1].some(({ ref }) => typeof ref === 'object' && ref.absPath === ROOT)) {
          await vfs.create(ADMIN_ACCESS, 'directory', ROOT, 'late');
          assert((await vfs.get(ADMIN_ACCESS, late)).props.mode & 0o004);
        }
        return await updateEach(...args);
      }) as typeof vfs.updateEach;
      try {
        await admin.execJson<GamesRepairAnswer>('games-repair --apply');
      } finally {
        vfs.updateEach = updateEach;
      }
      for (const path of [ROOT, late]) assertEquals((await vfs.get(ADMIN_ACCESS, path)).props.mode & 0o006, 0, path);
    });

    await t.step('a folder that cannot be listed fails it, so that it is not taken for done', async () => {
      const childrenMany = vfs.childrenMany.bind(vfs);
      vfs.childrenMany = ((_access, refs) => Promise.resolve(refs.map(() => ({ status: 'rejected', reason: new Error('no answer') })))) as typeof vfs.childrenMany;
      try {
        const { success, error } = await admin.exec('games-repair --apply');
        assertEquals(success, false);
        assert(String(error).includes('no answer'), String(error));
      } finally {
        vfs.childrenMany = childrenMany;
      }
    });
  } finally {
    for (const client of [admin, anna, bo, visitor]) client.close();
    await testCtx.teardown();
  }
});
