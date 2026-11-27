/**
 * Hosted games' folders: each module's in the servers folder, a game's by its id; an id is new
 * across every module; a game is found by its id alone and listed with the others by when it was
 * hosted; and an invitation's link names its game in a fragment that reads back the same.
 */
import { assertEquals, assertNotEquals } from '@std/assert';
import { ADMIN_ACCESS } from '@ein/testing';
import type { ServerInfo } from '@games/api';
import { SERVER_ADDRESS } from '@games/net';
import { findServer, inviteFragment, listServers, moduleServers, newId, seatOf, serverFile, serverModules, serverSocket, writeServer } from '@games/servers';
import { invitedGame } from '../ui/multiplayer.ts';
import { ANNA, fakeCommand, householdVfs } from './fake-command.ts';

const info = (module: string, id: string, startedAt: string, family?: string): ServerInfo => ({
  id,
  module,
  game: 'demo',
  title: 'Blocks (demo)',
  ...(family ? { family } : {}),
  map: 'start',
  mode: 'coop',
  maxPlayers: 4,
  startedBy: 'anna',
  startedAt,
  state: 'running',
  players: [],
});

Deno.test("a hosted game's paths are in its module's servers folder", () => {
  assertEquals(moduleServers('blocks'), '/groups/users/games/servers/blocks');
  assertEquals(serverFile('blocks', 'k3x9'), '/groups/users/games/servers/blocks/k3x9/server.json');
  assertEquals(serverSocket('blocks', 'k3x9'), '/groups/users/games/servers/blocks/k3x9/socket');
});

Deno.test('the way into a game is its socket and the server address', () => {
  assertEquals(seatOf(info('blocks', 'k3x9', '2026-11-27T18:00:00Z', 'blocks2')), {
    server: 'k3x9',
    module: 'blocks',
    game: 'demo',
    title: 'Blocks (demo)',
    family: 'blocks2',
    map: 'start',
    socket: '/groups/users/games/servers/blocks/k3x9/socket',
    address: SERVER_ADDRESS,
  });
});

Deno.test("an invitation's fragment names the module, the family, the game and the map, and reads back", () => {
  const fragment = inviteFragment({ module: 'blocks', family: 'blocks2', game: 'my game', map: 'e1:m1' });
  assertEquals(fragment, 'blocks:blocks2:my%20game:e1%3Am1');
  assertEquals(invitedGame(`https://ein.example/__invite/abc123#${fragment}`), { module: 'blocks', family: 'blocks2', game: 'my game', map: 'e1:m1' });
  assertEquals(invitedGame(`/__invite/abc123#${inviteFragment({ module: 'blocks', game: 'demo', map: 'start' })}`), { module: 'blocks', game: 'demo', map: 'start' });
  assertEquals(invitedGame('https://ein.example/__invite/abc123'), undefined);
  assertEquals(invitedGame('https://ein.example/__invite/abc123#blocks:demo:start'), undefined);
  assertEquals(invitedGame('https://ein.example/__invite/abc123#blocks::demo:'), undefined);
  assertEquals(invitedGame('https://ein.example/__invite/abc123#blocks::%E0%A4%A:start'), undefined);
});

Deno.test('ids are new across modules, and a game is found and listed by its id alone', async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    const admin = fakeCommand(vfs);
    await admin.execute(`mkdir -p '/groups/users/games/servers/blocks'`);
    await admin.execute(`mkdir -p '/groups/users/games/servers/cards'`);
    await vfs.update(ADMIN_ACCESS, moduleServers('cards'), { props: { mode: 0o1777 } });
    assertEquals(await serverModules(admin), ['blocks', 'cards']);

    // Anna hosts in a folder open to every account; the id taken in another module is not given again.
    const anna = fakeCommand(vfs, ANNA, 'games-host', 'anna');
    await vfs.create(ANNA, 'directory', moduleServers('cards'), 'aaaa', { props: { mode: 0o755 } });
    await writeServer(anna, info('cards', 'aaaa', '2026-11-27T18:05:00Z'));
    const draws = [[0, 0, 0, 0], [0, 0, 0, 0], [1, 2, 3, 4]];
    const id = await newId(admin, () => new Uint8Array(draws.shift()!));
    assertEquals(id, 'bcde');
    assertEquals(draws.length, 0);

    await admin.execute(`mkdir -p '/groups/users/games/servers/blocks/${id}'`);
    await writeServer(admin, info('blocks', id, '2026-11-27T18:00:00Z'));
    assertEquals((await findServer(anna, 'aaaa'))?.module, 'cards');
    assertEquals((await findServer(anna, id))?.module, 'blocks');
    assertEquals(await findServer(anna, 'zzzz'), undefined);
    assertEquals(await findServer(anna, '../cards'), undefined);
    assertEquals((await listServers(anna)).map((found) => found.id), [id, 'aaaa']);
    assertEquals((await listServers(anna, 'cards')).map((found) => found.id), ['aaaa']);
    assertNotEquals(await newId(admin), 'aaaa');
  } finally {
    await dispose();
  }
});
