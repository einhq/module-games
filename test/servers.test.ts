/**
 * Hosted games' folders: a game's in its game's servers folder, by its id, which is in the game,
 * its folder or its file; a module's games are those its list command answers; an id is new across
 * every module's games; a game is found by its id alone, or in one game's alone, and listed with the others by when it was hosted, of every
 * module a service runs, of one, or of one game.
 */
import { assertEquals, assertNotEquals } from '@std/assert';
import { ADMIN_ACCESS, type NodeVFS } from '@ein/testing';
import type { ServerInfo } from '@games/api';
import { readModules } from '@games/catalog';
import { SERVER_ADDRESS } from '@games/net';
import {
  findServer,
  gamePlaces,
  gameServers,
  listServers,
  moduleService,
  newId,
  seatOf,
  serverFile,
  serverPath,
  serverSocket,
  serviceModules,
  writeServer,
} from '@games/servers';
import { addGame, ANNA, fakeCommand, gameModule, householdVfs } from './fake-command.ts';

const info = (module: string, path: string, id: string, startedAt: string, family?: string): ServerInfo => ({
  id,
  module,
  game: 'demo',
  path,
  servers: gameServers(path),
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

Deno.test("a hosted game's paths are in its game's servers folder, in the game's folder or file", () => {
  assertEquals(gameServers('/groups/users/blocks/demo'), '/groups/users/blocks/demo/.servers');
  assertEquals(gameServers('/groups/users/blocks/demo.wad'), '/groups/users/blocks/demo.wad/.servers');
  assertEquals(serverFile('/groups/users/blocks/demo/.servers', 'k3x9'), '/groups/users/blocks/demo/.servers/k3x9/server.json');
  assertEquals(serverSocket('/groups/users/blocks/demo.wad/.servers', 'k3x9'), '/groups/users/blocks/demo.wad/.servers/k3x9/socket');
  assertEquals(moduleService('blocks'), '/groups/users/games/services/blocks');
});

Deno.test('the way into a game is its socket and the server address', () => {
  assertEquals(seatOf(info('blocks', '/groups/users/blocks/demo', 'k3x9', '2026-11-27T18:00:00Z', 'blocks2')), {
    server: 'k3x9',
    module: 'blocks',
    game: 'demo',
    title: 'Blocks (demo)',
    family: 'blocks2',
    map: 'start',
    socket: '/groups/users/blocks/demo/.servers/k3x9/socket',
    address: SERVER_ADDRESS,
  });
});

/** Host the game at `path` in its servers folder as Anna does, which the service has made open to every account. */
async function hosted(vfs: NodeVFS, module: string, path: string, id: string, startedAt: string): Promise<void> {
  const admin = fakeCommand(vfs);
  const servers = gameServers(path);
  if (!(await vfs.exists(ADMIN_ACCESS, servers))) {
    await admin.execute(`mkdir -p '${servers}'`);
    await vfs.update(ADMIN_ACCESS, servers, { props: { mode: 0o1777 } });
  }
  await vfs.create(ANNA, 'directory', servers, id, { props: { mode: 0o755 } });
  await writeServer(fakeCommand(vfs, ANNA, 'games-host', 'anna'), info(module, path, id, startedAt));
}

Deno.test("ids are new across modules' games, and a game is found and listed by its id alone, or in its game's folder", async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    const admin = fakeCommand(vfs);
    const blocks = await gameModule(vfs, 'blocks', ['demo', 'full']);
    const cards = await gameModule(vfs, 'cards');
    await admin.execute(`mkdir -p '${moduleService('blocks')}'`);
    await admin.execute(`mkdir -p '${moduleService('cards')}'`);
    assertEquals(await serviceModules(admin), ['blocks', 'cards']);

    // The id taken in another module's game is not given again.
    await hosted(vfs, 'cards', `${cards}/demo`, 'aaaa', '2026-11-27T18:05:00Z');
    const draws = [[0, 0, 0, 0], [0, 0, 0, 0], [1, 2, 3, 4]];
    const id = await newId(admin, () => new Uint8Array(draws.shift()!));
    assertEquals(id, 'bcde');
    assertEquals(draws.length, 0);
    await hosted(vfs, 'blocks', `${blocks}/full`, id, '2026-11-27T18:00:00Z');

    const anna = fakeCommand(vfs, ANNA, 'games-servers', 'anna');
    assertEquals((await findServer(anna, 'aaaa'))?.module, 'cards');
    assertEquals((await findServer(anna, id))?.path, `${blocks}/full`);
    assertEquals((await findServer(anna, id, `${blocks}/full`))?.id, id);
    assertEquals(await findServer(anna, id, `${blocks}/demo`), undefined);
    assertEquals(await findServer(anna, 'zzzz'), undefined);
    assertEquals(await findServer(anna, '../aaaa'), undefined);
    assertEquals((await listServers(anna)).map((found) => found.id), [id, 'aaaa']);
    assertEquals((await listServers(anna, { module: 'cards' })).map((found) => found.id), ['aaaa']);
    assertEquals((await listServers(anna, { game: `${blocks}/full` })).map((found) => found.id), [id]);
    assertNotEquals(await newId(admin), 'aaaa');

    // A module no service runs has no games hosted, whatever its folders hold.
    await fakeCommand(vfs).execute(`rm -r '${moduleService('cards')}'`);
    assertEquals((await listServers(anna)).map((found) => found.id), [id]);
    assertEquals((await listServers(anna, { game: `${cards}/demo` })).map((found) => found.id), ['aaaa']);
    assertEquals(await vfs.exists(ADMIN_ACCESS, serverPath(gameServers(`${cards}/demo`), 'aaaa')), true);
  } finally {
    await dispose();
  }
});

Deno.test("a game that is a file has its servers folder in it, and a module's games are those it lists, wherever they are", async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    const admin = fakeCommand(vfs);
    const roms = await gameModule(vfs, 'roms', ['maps']);
    await admin.execute(`mkdir -p '${roms}/nes'`);
    await vfs.ensure(ADMIN_ACCESS, 'file', `${roms}/nes`, 'tetris.nes', { props: { tier: 'db', mode: 0o775 } });
    addGame(vfs, 'roms', `${roms}/nes/tetris.nes`);
    await admin.execute(`mkdir -p '${moduleService('roms')}'`);
    const module = (await readModules(admin)).modules.find((found) => found.name === 'roms')!;
    assertEquals(await gamePlaces(admin, module), [
      { path: `${roms}/maps`, servers: `${roms}/maps/.servers` },
      { path: `${roms}/nes/tetris.nes`, servers: `${roms}/nes/tetris.nes/.servers` },
    ]);

    const anna = fakeCommand(vfs, ANNA, 'games-servers', 'anna');
    await hosted(vfs, 'roms', `${roms}/nes/tetris.nes`, 'k3x9', '2026-11-27T18:00:00Z');
    assertEquals((await findServer(anna, 'k3x9'))?.servers, `${roms}/nes/tetris.nes/.servers`);
    assertEquals((await findServer(anna, 'k3x9', `${roms}/nes/tetris.nes`))?.path, `${roms}/nes/tetris.nes`);
    assertEquals((await listServers(anna, { game: `${roms}/nes/tetris.nes` })).map((found) => found.id), ['k3x9']);
    assertEquals((await listServers(anna, { module: 'roms' })).map((found) => found.id), ['k3x9']);
    assertEquals(seatOf((await findServer(anna, 'k3x9'))!).socket, `${roms}/nes/tetris.nes/.servers/k3x9/socket`);
  } finally {
    await dispose();
  }
});
