/**
 * `GameServers` on an in-memory VFS with live socket nodes, as a module's service or games-relay
 * runs it: it makes each of the module's games' servers folders open to everyone and empty, in a
 * game that is a folder and in one that is a file, wherever its list command says the game is, and
 * says it runs the module's games; starts a game whose `server.json` says `starting`, makes its socket and
 * seats whoever connects under their account's name (`visitor` for a share link's, `-2` for a second
 * of the same), at an address their name keeps; writes who plays into `server.json`; stops a game
 * asked to stop, ending every link; lists a game that did not start, or failed, with why; and no
 * longer says it runs the module's games when it stops.
 */
import { assert, assertEquals } from '@std/assert';
import type { Access, SocketConnection } from '@ein/client';
import { ADMIN_ACCESS, type NodeVFS } from '@ein/testing';
import type { ServerInfo } from '@games/api';
import { GameServers, type HostedGame, relayEngine, type ServerEngine } from '@games/host';
import { addressNumber, frame, MAX_DATAGRAM, RELAY_HEADER, RelayNetwork, unframe } from '@games/net';
import { gameServers, moduleService, newId, readServer, serverPath, serverSocket, writeServer } from '@games/servers';
import { addGame, ANNA, BO, fakeCommand, gameModule, householdVfs } from './fake-command.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder().decode(data);

/** Wait until `done` says yes; fails the test with `what` after a while. */
async function until(what: string, done: () => Promise<boolean>, forMs = 10_000): Promise<void> {
  const end = Date.now() + forMs;
  while (!(await done())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Host `module`'s game `demo` on `map` as Anna does with games-host: her own folder in the game's servers folder, and its server.json saying `starting`. */
async function host(vfs: NodeVFS, module: string, map: string, maxPlayers = 3): Promise<ServerInfo> {
  const anna = fakeCommand(vfs, ANNA, 'games-host', 'anna');
  const path = `/groups/users/${module}/demo`;
  const servers = gameServers(path);
  await until("the game's servers folder", () => exists(vfs, servers));
  const id = await newId(anna);
  await vfs.create(ANNA, 'directory', servers, id, { props: { mode: 0o755 } });
  const info: ServerInfo = {
    id,
    module,
    game: 'demo',
    path,
    servers,
    title: 'Blocks (demo)',
    map,
    mode: 'coop',
    maxPlayers,
    startedBy: 'anna',
    startedAt: new Date().toISOString(),
    state: 'starting',
    players: [],
  };
  await writeServer(anna, info);
  return info;
}

/** The hosted game's `server.json` once it no longer says `starting`. */
async function settled(vfs: NodeVFS, info: ServerInfo): Promise<ServerInfo | undefined> {
  const reader = fakeCommand(vfs, ANNA);
  let now: ServerInfo | undefined;
  await until(`${info.id} to start or fail`, async () => (now = await readServer(reader, info.servers, info.id))?.state !== 'starting');
  return now;
}

const exists = (vfs: NodeVFS, path: string) => vfs.exists(ADMIN_ACCESS, path);

/** A player's link to a relayed game: their connection to its socket, with a `RelayNetwork` on it. */
async function relayLink(vfs: NodeVFS, info: ServerInfo, access: Access) {
  const connection = await vfs.open(access, serverSocket(info.servers, info.id), { mode: 'w' }) as SocketConnection;
  const network = new RelayNetwork((framed) => void connection.write(framed).catch(() => undefined));
  const ended = (async () => {
    for (let message = await connection.read(RELAY_HEADER + MAX_DATAGRAM); message.length > 0; message = await connection.read(RELAY_HEADER + MAX_DATAGRAM)) {
      network.receive(message);
    }
  })().catch(() => undefined);
  return { connection, network, ended };
}

Deno.test({ name: 'GameServers runs relayed games over their socket nodes', sanitizeOps: false, sanitizeResources: false }, async (t) => {
  const { vfs, dispose } = await householdVfs();
  const service = fakeCommand(vfs, ADMIN_ACCESS, 'games-relay');
  const demo = `${await gameModule(vfs, 'blocks')}/demo`;
  await service.execute(`mkdir -p '${serverPath(gameServers(demo), 'left-from-before')}'`);
  const stopped = Promise.withResolvers<void>();
  const running = new GameServers(service, () => Promise.resolve(['blocks']), relayEngine()).run(stopped.promise);
  try {
    await t.step("the game's servers folder is emptied, and the service says it runs the module's games", async () => {
      await until('the folder emptied', async () => !(await exists(vfs, serverPath(gameServers(demo), 'left-from-before'))));
      await until("the module's folder in the services folder", () => exists(vfs, moduleService('blocks')));
    });

    await t.step('a game added since gets a servers folder open to everyone', async () => {
      addGame(vfs, 'blocks', '/groups/users/blocks/added');
      await service.execute(`mkdir -p '/groups/users/blocks/added'`);
      await until('its servers folder', () => exists(vfs, gameServers('/groups/users/blocks/added')));
      assertEquals((await vfs.get(ADMIN_ACCESS, gameServers('/groups/users/blocks/added'))).props.mode & 0o7777, 0o1777);
    });

    await t.step('a game that is a file, a folder down, gets one in it', async () => {
      await service.execute(`mkdir -p '/groups/users/blocks/nes'`);
      addGame(vfs, 'blocks', '/groups/users/blocks/nes/level.nes');
      // A file in a household's folder is searchable as its folder is, which reaching its servers folder needs.
      await vfs.ensure(ADMIN_ACCESS, 'file', '/groups/users/blocks/nes', 'level.nes', { props: { tier: 'db', mode: 0o775 } });
      await until('its servers folder', () => exists(vfs, gameServers('/groups/users/blocks/nes/level.nes')));
      assertEquals((await vfs.get(ADMIN_ACCESS, '/groups/users/blocks/nes/level.nes/.servers')).props.mode & 0o7777, 0o1777);
      assert(await vfs.exists(ANNA, gameServers('/groups/users/blocks/nes/level.nes')));
      assertEquals(await exists(vfs, gameServers('/groups/users/blocks/nes')), false);
    });

    const info = await host(vfs, 'blocks', 'start');
    await t.step('a game hosted starts, with its socket', async () => {
      assertEquals((await settled(vfs, info))?.state, 'running');
      assert(await exists(vfs, serverSocket(info.servers, info.id)));
    });

    const anna = await relayLink(vfs, info, ANNA);
    const bo = await relayLink(vfs, info, BO);
    // A share link's visitor connects as the link's maker, Bo, through the link.
    const visitor = await relayLink(vfs, info, { ...BO, viaLink: '0123456789abcdef' });
    await t.step('each player sits under their name at an address of the game, and hears who plays', async () => {
      assertEquals(await anna.network.seated, addressNumber('10.66.0.2'));
      assertEquals(await bo.network.seated, addressNumber('10.66.0.3'));
      assertEquals(await visitor.network.seated, addressNumber('10.66.0.4'));
      await until('the roster to reach Anna', () => Promise.resolve(anna.network.players.length === 3));
      assertEquals(anna.network.players, [{ address: '10.66.0.2', seat: 'anna' }, { address: '10.66.0.3', seat: 'bo' }, { address: '10.66.0.4', seat: 'visitor' }]);
    });

    await t.step('a datagram goes to the player it is for, from whom it came', async () => {
      const annaPort = anna.network.open(5000);
      const boPort = bo.network.open(6000);
      anna.network.send(annaPort, bo.network.self!, boPort, bytes('hello bo'));
      await until('the datagram to reach Bo', () => Promise.resolve(bo.network.waiting(boPort) > 0));
      const got = bo.network.recv(boPort)!;
      assertEquals([got.ip, got.port, text(got.data)], [anna.network.self, annaPort, 'hello bo']);
    });

    await t.step('server.json says who plays, by seat', async () => {
      const reader = fakeCommand(vfs, ANNA);
      await until('the players in server.json', async () => (await readServer(reader, info.servers, info.id))?.players.length === 3);
      assertEquals((await readServer(reader, info.servers, info.id))?.players, [{ name: 'anna', seat: 'anna' }, { name: 'bo', seat: 'bo' }, {
        name: 'visitor',
        seat: 'visitor',
      }]);
    });

    await t.step('one past the room the game was hosted for is refused, under a name of their own', async () => {
      const again = await relayLink(vfs, info, ANNA);
      const why = await again.network.seated.then(() => 'seated', (error) => String(error));
      assertEquals(why, 'Error: the game has room for 3 players, and that many play');
      await again.ended;
      assert(service.lines.some((line) => line.includes('anna-2 may not play')));
    });

    await t.step('a player who comes back has the address they had', async () => {
      await anna.connection.close();
      await anna.ended;
      await until('Anna to leave', () => Promise.resolve(bo.network.players.length === 2));
      const back = await relayLink(vfs, info, ANNA);
      assertEquals(await back.network.seated, addressNumber('10.66.0.2'));
      await back.connection.close();
    });

    await t.step('a game asked to stop is stopped, though who plays keeps changing: its links end and its folder goes', async () => {
      // What the service writes as players come and go never writes over the request.
      await vfs.ensure(ANNA, 'file', serverPath(info.servers, info.id), 'stop', { props: { tier: 'db', mode: 0o644 } });
      await until('the folder to go', async () => !(await exists(vfs, serverPath(info.servers, info.id))));
      await bo.ended;
      await visitor.ended;
    });
  } finally {
    stopped.resolve();
    await running;
    await dispose();
  }
});

/**
 * An engine of a module's own, played against a server: it echoes each datagram to whoever sent it,
 * says who plays by the addresses that sent anything, and fails to start on the map `missing` and
 * fails by itself on the map `crash`.
 */
const echoEngine: ServerEngine = {
  start(info, io) {
    if (info.map === 'missing') return Promise.reject(new Error('the game has no map missing'));
    const heard = new Set<number>();
    const game: HostedGame = {
      deliver(ip, framed) {
        heard.add(ip);
        const datagram = unframe(framed)!;
        io.send(ip, frame(datagram.to, datagram.from, datagram.data));
        io.status(info.map, [...heard].map((from, n) => ({ name: `player ${n + 1}`, frags: 0, address: `10.66.0.${from & 255}` })));
      },
      stop: () => undefined,
    };
    if (info.map === 'crash') setTimeout(() => io.ended('the engine ran out of memory'), 50);
    return Promise.resolve(game);
  },
};

Deno.test({ name: 'GameServers runs games against a server of the module', sanitizeOps: false, sanitizeResources: false }, async (t) => {
  const { vfs, dispose } = await householdVfs();
  const service = fakeCommand(vfs, ADMIN_ACCESS, 'cards-server');
  await gameModule(vfs, 'cards');
  const stopped = Promise.withResolvers<void>();
  const running = new GameServers(service, ['cards'], echoEngine).run(stopped.promise);
  try {
    await until("the module's folder in the services folder", () => exists(vfs, moduleService('cards')));

    await t.step('a datagram goes to the server and its answer back; server.json names the seat', async () => {
      const info = await host(vfs, 'cards', 'start');
      assertEquals((await settled(vfs, info))?.state, 'running');
      const connection = await vfs.open(BO, serverSocket(info.servers, info.id), { mode: 'w' }) as SocketConnection;
      await connection.write(frame(27001, 26000, bytes('ping')));
      const answer = unframe(await connection.read(RELAY_HEADER + MAX_DATAGRAM))!;
      assertEquals([answer.from, answer.to, text(answer.data)], [26000, 27001, 'ping']);
      const reader = fakeCommand(vfs, ANNA);
      await until('the player in server.json', async () => (await readServer(reader, info.servers, info.id))?.players.length === 1);
      assertEquals((await readServer(reader, info.servers, info.id))?.players, [{ name: 'player 1', frags: 0, seat: 'bo' }]);
      await connection.close();
    });

    await t.step('a game that does not start is listed with why', async () => {
      const info = await host(vfs, 'cards', 'missing');
      const now = await settled(vfs, info);
      assertEquals([now?.state, now?.error], ['failed', 'the game has no map missing']);
      assert(await exists(vfs, serverPath(info.servers, info.id)));
    });

    await t.step('a game that fails by itself is listed with why, and nobody in it', async () => {
      const info = await host(vfs, 'cards', 'crash');
      const reader = fakeCommand(vfs, ANNA);
      await until('the game to fail', async () => (await readServer(reader, info.servers, info.id))?.state === 'failed');
      assertEquals((await readServer(reader, info.servers, info.id))?.error, 'the engine ran out of memory');
    });
  } finally {
    stopped.resolve();
    await running;
  }
  try {
    await t.step("stopping the service takes the module's folder in the services folder away", async () => {
      assertEquals(await exists(vfs, moduleService('cards')), false);
    });
  } finally {
    await dispose();
  }
});
