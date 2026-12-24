/**
 * The free games a module's drop-in offers: an offer is read whole or the drop-in is wrong, and a
 * module's list answers each that is not there yet as an offered game: a game by what the module's
 * own games were fetched as, or by their names, what is no game by its first kept path in the
 * module's data folder.
 */
import { assertEquals } from '@std/assert';
import { ADMIN_ACCESS } from '@ein/testing';
import type { GameModule } from '@games/api';
import { readDropIn } from '@games/catalog';
import { offeredGames } from '../lib/offers.ts';
import { fakeCommand, householdVfs } from './fake-command.ts';

const SHA = 'ab'.repeat(32);
const OFFERS = [
  {
    id: 'demo',
    title: 'Star Rover (demo)',
    about: 'The first three levels.',
    download: 1200,
    family: 'rover',
    url: 'https://example.com/rover-demo.zip',
    sha256: SHA,
    keep: [{ from: 'ROVER/DATA0.PAK', to: 'data0.pak' }, { from: 'ROVER/LICENSE.TXT', to: 'license.txt' }],
  },
  {
    id: 'engine',
    title: 'Rover engine',
    about: 'What every game runs on.',
    download: 900,
    url: 'https://example.com/engine.zip',
    sha256: SHA,
    keep: [{ to: 'engine/engine.zip' }],
    data: true,
  },
  { id: 'classic', title: 'Star Rover (classic)', about: 'An old release, fetched by the module.', download: 4000, genre: 'Shooter', keep: [{ to: 'data0.pak' }] },
];
const DROP_IN = { title: 'Star Rover', route: '/rover', list: 'rover-games', fetch: 'rover-fetch', offers: OFFERS };

Deno.test('a drop-in with offers is read with them, family, genre, release, what is kept and whether it is data', () => {
  const module = readDropIn('rover', DROP_IN) as GameModule;
  assertEquals(module.offers?.map((offer) => [offer.id, offer.family, offer.genre, offer.url !== undefined, offer.keep.length, offer.data]), [
    ['demo', 'rover', undefined, true, 2, undefined],
    ['engine', undefined, undefined, true, 1, true],
    ['classic', undefined, 'Shooter', false, 1, undefined],
  ]);
});

Deno.test('an offer that is wrong makes the drop-in wrong', () => {
  const wrong = (offer: Record<string, unknown>) => readDropIn('rover', { ...DROP_IN, offers: [{ ...OFFERS[0], ...offer }] });
  assertEquals(wrong({ sha256: undefined }), 'offers: demo has both a url and its sha256, or neither');
  assertEquals(wrong({ url: 'http://example.com/a.zip' }), "offers: demo's url is an https address");
  assertEquals(wrong({ genre: 7 }), "offers: demo's genre is a name");
  assertEquals(wrong({ keep: [{ from: 'a', to: '../elsewhere' }] }), 'offers: demo keeps paths in its game and its zip');
  assertEquals(wrong({ data: 'yes' }), "offers: demo's data is true or false");
  assertEquals(wrong({ id: '.demo' }), 'an offer has no id, a name a game can take');
  assertEquals(wrong({ keep: [{ to: 'a' }, { from: 'b', to: 'c' }] }), 'offers: demo keeps the release whole, or files of its zip');
  assertEquals(readDropIn('rover', { ...DROP_IN, offers: [OFFERS[0], OFFERS[0]] }), 'offers: demo is offered twice');
});

Deno.test("a module's list offers each game the module has no game of, and data whose first kept path is not there", async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    const admin = fakeCommand(vfs);
    await admin.execute(`mkdir -p '/etc/games.d/rover'`);
    await vfs.ensure(ADMIN_ACCESS, 'file', '/etc/games.d/rover', 'games.json', { props: { tier: 'db', mode: 0o644 } });
    const handle = await vfs.open(ADMIN_ACCESS, '/etc/games.d/rover/games.json', { mode: 'w' });
    await handle.write(new TextEncoder().encode(JSON.stringify(DROP_IN)));
    await handle.close();
    await admin.execute(`mkdir -p '/archive/games'`);
    await vfs.ensure(ADMIN_ACCESS, 'game', '/archive/games', 'demo', { attrs: { module: 'rover' } });
    const offered = await offeredGames(admin, 'rover');
    assertEquals(offered.map((game) => [game.id, game.state, game.download, game.genre]), [['engine', 'offered', 900, undefined], ['classic', 'offered', 4000, 'Shooter']]);
    assertEquals(await offeredGames(admin, 'nothing'), []);
    // Another module's game by an offer's name is not the offer's; one of the module's fetched as it is, by any name.
    await vfs.ensure(ADMIN_ACCESS, 'game', '/archive/games', 'classic', { attrs: { module: 'lander' } });
    assertEquals((await offeredGames(admin, 'rover')).map((game) => game.id), ['engine', 'classic']);
    await vfs.ensure(ADMIN_ACCESS, 'game', '/archive/games', 'Old Rover', { attrs: { module: 'rover', offer: 'classic' } });
    assertEquals((await offeredGames(admin, 'rover')).map((game) => game.id), ['engine']);
  } finally {
    await dispose();
  }
});
