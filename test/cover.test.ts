/**
 * A game's cover is written once, as `coverPhoto` beneath the game, by whoever lists it first and may
 * write there, and read from there from then on; a picture already there, one taken on the game's
 * page, is kept.
 */
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS } from '@ein/testing';
import { coverPathOf, keepCover, type Picture } from '@games/cover';
import { ANNA, BO, fakeCommand, householdVfs } from './fake-command.ts';

const PNG: Picture = { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), mimetype: 'image/png' };

const read = async (vfs: Awaited<ReturnType<typeof householdVfs>>['vfs'], path: string): Promise<Uint8Array> => {
  const handle = await vfs.open(ADMIN_ACCESS, path, { mode: 'r' });
  try {
    return new Uint8Array(await new Response(handle.readable).arrayBuffer());
  } finally {
    await handle.close();
  }
};

/** A game of Anna's in /archive/games, as an upload of hers makes one, with its file in it. */
async function sharedGame(vfs: Awaited<ReturnType<typeof householdVfs>>['vfs']): Promise<string> {
  await fakeCommand(vfs).execute(`mkdir -p '/archive/games'`);
  await vfs.update(ADMIN_ACCESS, '/archive/games', { props: { mode: 0o1775, gid: 100 } });
  await vfs.create(ANNA, 'game', '/archive/games', 'rover', { attrs: { module: 'rover' }, props: { mode: 0o775, gid: 100 } });
  await vfs.create(ANNA, 'file', '/archive/games/rover', 'rover.dat');
  return '/archive/games/rover';
}

Deno.test('a cover is written beneath the game once, and read from there after', async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    const game = await sharedGame(vfs);
    let made = 0;
    const make = () => Promise.resolve(void made++).then(() => PNG);
    // Bo lists a game of Anna's file: the folder is the household's, so Bo may write beneath it.
    assertEquals(await keepCover(fakeCommand(vfs, BO), game, make), `${game}/coverPhoto`);
    assertEquals(await keepCover(fakeCommand(vfs, ANNA), game, make), `${game}/coverPhoto`);
    assertEquals(made, 1);
    assertEquals(await read(vfs, coverPathOf(game)), PNG.bytes);
    assertEquals((await vfs.get(ADMIN_ACCESS, coverPathOf(game))).attrs.mimetype, 'image/png');
  } finally {
    await dispose();
  }
});

Deno.test('a picture already there is the cover, and none is made', async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    const game = await sharedGame(vfs);
    await keepCover(fakeCommand(vfs, ANNA), game, () => Promise.resolve({ bytes: new Uint8Array([7]), mimetype: 'image/png' }));
    assertEquals(await keepCover(fakeCommand(vfs, BO), game, () => Promise.resolve(PNG)), coverPathOf(game));
    assertEquals(await read(vfs, coverPathOf(game)), new Uint8Array([7]));
  } finally {
    await dispose();
  }
});

Deno.test('no picture, or none that may be written, is no cover, and leaves nothing', async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    const game = await sharedGame(vfs);
    assertEquals(await keepCover(fakeCommand(vfs, BO), game, () => Promise.resolve(undefined)), undefined);
    assertEquals(await keepCover(fakeCommand(vfs, BO), game, () => Promise.reject(new Error('unreadable'))), undefined);
    // Someone outside the household's group may read the game but not write beneath it.
    await vfs.update(ADMIN_ACCESS, game, { props: { mode: 0o755 } });
    const guest = { uid: 3001, gid: 300, gids: [300] };
    assertEquals(await keepCover(fakeCommand(vfs, guest), game, () => Promise.resolve(PNG)), undefined);
    assertEquals(await vfs.stat(ADMIN_ACCESS, coverPathOf(game)).then(() => true, () => false), false);
  } finally {
    await dispose();
  }
});
