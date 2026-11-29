/**
 * The free games a module's drop-in offers: an offer is read whole or the drop-in is wrong, and a
 * module's list answers each that is not in its folder yet as an offered game.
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
    keep: [{ from: 'ROVER/DATA0.PAK', to: 'demo/data0.pak' }, { from: 'ROVER/LICENSE.TXT', to: 'demo/license.txt' }],
  },
  {
    id: 'engine',
    title: 'Rover engine',
    about: 'What every game runs on.',
    download: 900,
    url: 'https://example.com/engine.zip',
    sha256: SHA,
    keep: [{ to: '.engine/engine.zip' }],
  },
  { id: 'classic', title: 'Star Rover (classic)', about: 'An old release, fetched by the module.', download: 4000, keep: [{ to: 'classic/data0.pak' }] },
];
const DROP_IN = { title: 'Star Rover', route: '/rover', list: 'rover-games', fetch: 'rover-fetch', folder: '/groups/users/rover', offers: OFFERS };

Deno.test('a drop-in with offers is read with them, family, release and what is kept', () => {
  const module = readDropIn('rover', DROP_IN) as GameModule;
  assertEquals(module.offers?.map((offer) => [offer.id, offer.family, offer.url !== undefined, offer.keep.length]), [
    ['demo', 'rover', true, 2],
    ['engine', undefined, true, 1],
    ['classic', undefined, false, 1],
  ]);
});

Deno.test('an offer that is wrong makes the drop-in wrong', () => {
  const wrong = (offer: Record<string, unknown>) => readDropIn('rover', { ...DROP_IN, offers: [{ ...OFFERS[0], ...offer }] });
  assertEquals(wrong({ sha256: undefined }), 'offers: demo has both a url and its sha256, or neither');
  assertEquals(wrong({ url: 'http://example.com/a.zip' }), "offers: demo's url is an https address");
  assertEquals(wrong({ keep: [{ from: 'a', to: '../elsewhere' }] }), "offers: demo keeps paths in the module's folder and its zip");
  assertEquals(wrong({ keep: [{ to: 'a' }, { from: 'b', to: 'c' }] }), 'offers: demo keeps the release whole, or files of its zip');
  assertEquals(readDropIn('rover', { ...DROP_IN, offers: [OFFERS[0], OFFERS[0]] }), 'offers: demo is offered twice');
});

Deno.test("a module's list offers each game whose first kept path is not in its folder", async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    const admin = fakeCommand(vfs);
    await admin.execute(`mkdir -p '/etc/games.d/rover'`);
    await vfs.ensure(ADMIN_ACCESS, 'file', '/etc/games.d/rover', 'games.json', { props: { tier: 'db', mode: 0o644 } });
    const handle = await vfs.open(ADMIN_ACCESS, '/etc/games.d/rover/games.json', { mode: 'w' });
    await handle.write(new TextEncoder().encode(JSON.stringify(DROP_IN)));
    await handle.close();
    await admin.execute(`mkdir -p '/groups/users/rover/demo'`);
    await vfs.ensure(ADMIN_ACCESS, 'file', '/groups/users/rover/demo', 'data0.pak', { props: { mode: 0o644 } });
    const offered = await offeredGames(admin, 'rover');
    assertEquals(offered.map((game) => [game.id, game.state, game.download]), [['engine', 'offered', 900], ['classic', 'offered', 4000]]);
    assertEquals(await offeredGames(admin, 'nothing'), []);
  } finally {
    await dispose();
  }
});
