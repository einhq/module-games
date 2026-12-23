/**
 * Hosted games' folders: a game's in its game's servers folder, by its id, which is reached from
 * inside the game; a module's games are those its list command answers; an id is new across
 * every module's games; a game is found by its id alone, or in one game's alone, and listed with the others by when it was hosted, of every
 * module a service runs, of one, or of one game.
 */
import { assertEquals, assertNotEquals } from '@std/assert';
import { ADMIN_ACCESS, type NodeVFS } from '@ein/testing';
import { HOSTED_EACH, HOSTED_MOST, type ServerInfo } from '@games/api';
import { readModules } from '@games/catalog';
import { SERVER_ADDRESS } from '@games/net';
import {
  findServer,
  gamePlaces,
  gameServers,
  hostingRefused,
  listServers,
  moduleService,
  newId,
  readServer,
  seatOf,
  serverFile,
  serverPath,
  serverSocket,
  serviceModules,
  writeServer,
} from '@games/servers';
import { ANNA, fakeCommand, gameModule, householdVfs } from './fake-command.ts';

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

Deno.test("a hosted game's paths are in its game's servers folder, reached from inside the game", () => {
  assertEquals(gameServers('/archive/games/demo'), '/archive/games/demo/.servers');
  assertEquals(serverFile('/archive/games/demo/.servers', 'k3x9'), '/archive/games/demo/.servers/k3x9/server.json');
  assertEquals(serverSocket('/archive/games/demo/.servers', 'k3x9'), '/archive/games/demo/.servers/k3x9/socket');
  assertEquals(moduleService('blocks'), '/var/lib/games/services/blocks');
});

Deno.test('a person hosts a few games at once, and the household a few more, a failed one not counted', () => {
  const hosted = (count: number, startedBy: string, state: ServerInfo['state'] = 'running') =>
    Array.from({ length: count }, (_, at) => ({ ...info('blocks', '/archive/games/demo', `${startedBy.slice(0, 2)}${at}`, '2026-11-27T18:00:00Z'), startedBy, state }));
  assertEquals(hostingRefused([], 'anna'), undefined);
  assertEquals(hostingRefused(hosted(HOSTED_EACH - 1, 'anna'), 'anna'), undefined);
  assertEquals(hostingRefused([...hosted(HOSTED_EACH - 1, 'anna'), ...hosted(1, 'anna', 'failed')], 'anna'), undefined);
  assertEquals(hostingRefused(hosted(HOSTED_EACH, 'anna'), 'anna')?.startsWith(`you host ${HOSTED_EACH} games already (an0, `), true);
  assertEquals(hostingRefused(hosted(HOSTED_EACH, 'anna'), 'bo'), undefined);
  assertEquals(hostingRefused(hosted(HOSTED_MOST, 'carl'), 'bo')?.startsWith(`${HOSTED_MOST} games are hosted here already`), true);
  assertEquals(hostingRefused([...hosted(HOSTED_MOST - 1, 'carl'), ...hosted(1, 'carl', 'starting')], 'bo')?.startsWith(`${HOSTED_MOST} games`), true);
});

Deno.test('the way into a game is its socket and the server address', () => {
  assertEquals(seatOf(info('blocks', '/archive/games/demo', 'k3x9', '2026-11-27T18:00:00Z', 'blocks2')), {
    server: 'k3x9',
    module: 'blocks',
    game: 'demo',
    title: 'Blocks (demo)',
    family: 'blocks2',
    map: 'start',
    socket: '/archive/games/demo/.servers/k3x9/socket',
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

Deno.test("ids are new across modules' games, and a game is found and listed by its id alone, or in its game's", async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    const admin = fakeCommand(vfs);
    const blocks = await gameModule(vfs, 'blocks', ['demo', 'full']);
    const cards = await gameModule(vfs, 'cards', ['solitaire']);
    await admin.execute(`mkdir -p '${moduleService('blocks')}'`);
    await admin.execute(`mkdir -p '${moduleService('cards')}'`);
    assertEquals(await serviceModules(admin), ['blocks', 'cards']);

    // The id taken in another module's game is not given again.
    await hosted(vfs, 'cards', `${cards}/solitaire`, 'aaaa', '2026-11-27T18:05:00Z');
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
    assertEquals((await listServers(anna, { game: `${cards}/solitaire` })).map((found) => found.id), ['aaaa']);
    assertEquals(await vfs.exists(ADMIN_ACCESS, serverPath(gameServers(`${cards}/solitaire`), 'aaaa')), true);
  } finally {
    await dispose();
  }
});

Deno.test("a module's games are its game nodes, each with its servers folder in it", async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    const admin = fakeCommand(vfs);
    const games = await gameModule(vfs, 'roms', ['tetris', 'pinball']);
    await gameModule(vfs, 'cards', ['solitaire']);
    await admin.execute(`mkdir -p '${moduleService('roms')}'`);
    const module = (await readModules(admin)).modules.find((found) => found.name === 'roms')!;
    assertEquals(await gamePlaces(admin, module), [
      { path: `${games}/pinball`, servers: `${games}/pinball/.servers` },
      { path: `${games}/tetris`, servers: `${games}/tetris/.servers` },
    ]);

    const anna = fakeCommand(vfs, ANNA, 'games-servers', 'anna');
    await hosted(vfs, 'roms', `${games}/tetris`, 'k3x9', '2026-11-27T18:00:00Z');
    assertEquals((await findServer(anna, 'k3x9', `${games}/tetris`))?.path, `${games}/tetris`);
    assertEquals((await listServers(anna, { module: 'roms' })).map((found) => found.id), ['k3x9']);
    assertEquals(seatOf((await findServer(anna, 'k3x9'))!).socket, `${games}/tetris/.servers/k3x9/socket`);
  } finally {
    await dispose();
  }
});

Deno.test("a reader finds a hosted game's server.json as it was or as it is now while it is written again", async () => {
  const { vfs, dispose } = await householdVfs();
  try {
    const anna = fakeCommand(vfs, ANNA);
    const path = `${await gameModule(vfs, 'blocks')}/demo`;
    await fakeCommand(vfs, ADMIN_ACCESS).execute(`mkdir -p '${gameServers(path)}'`);
    await vfs.update(ADMIN_ACCESS, gameServers(path), { props: { mode: 0o777 } });
    await vfs.create(ANNA, 'directory', gameServers(path), 'k3x9', { props: { mode: 0o755 } });
    const demo = info('blocks', path, 'k3x9', '2026-11-27T18:00:00Z');
    await writeServer(anna, demo);
    // Readers that start one turn after another, so one of them reads at every point of the write.
    const readAfter = async (turns: number) => {
      for (let turn = 0; turn < turns; turn++) await Promise.resolve();
      return (await readServer(anna, demo.servers, demo.id))?.map;
    };
    const [, ...maps] = await Promise.all([writeServer(anna, { ...demo, map: 'end' }), ...Array.from({ length: 200 }, (_, turns) => readAfter(turns))]);
    assertEquals([...new Set(maps)].sort(), ['end', 'start']);
  } finally {
    await dispose();
  }
});
