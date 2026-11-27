/**
 * `GameServers` on an in-memory VFS with live socket nodes, as a module's service or games-relay
 * runs it: it makes each module's servers folder open to everyone and empty; starts a game whose
 * `server.json` says `starting`, makes its socket and seats whoever connects under their account's
 * name (`guest` for an invitation's, `-2` for a second of the same), at an address their name keeps;
 * writes who plays into `server.json`; stops a game asked to stop, ending every link; lists a
 * game that did not start, or failed, with why; and takes the folders away when it stops.
 */
import { assert, assertEquals } from '@std/assert';
import type { Access, SocketConnection } from '@ein/client';
import { ADMIN_ACCESS, type NodeVFS } from '@ein/testing';
import type { ServerInfo } from '@games/api';
import { GameServers, type HostedGame, relayEngine, type ServerEngine } from '@games/host';
import { addressNumber, frame, MAX_DATAGRAM, RELAY_HEADER, RelayNetwork, unframe } from '@games/net';
import { moduleServers, newId, readServer, serverPath, serverSocket, writeServer } from '@games/servers';
import { ANNA, BO, fakeCommand, householdVfs } from './fake-command.ts';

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

/** Host `game` of `module` on `map` as Anna does with games-host: her own folder in the module's, and its server.json saying `starting`. */
async function host(vfs: NodeVFS, module: string, map: string, maxPlayers = 3): Promise<ServerInfo> {
  const anna = fakeCommand(vfs, ANNA, 'games-host', 'anna');
  const id = await newId(anna);
  await vfs.create(ANNA, 'directory', moduleServers(module), id, { props: { mode: 0o755 } });
  const info: ServerInfo = {
    id,
    module,
    game: 'demo',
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
  await until(`${info.id} to start or fail`, async () => (now = await readServer(reader, info.module, info.id))?.state !== 'starting');
  return now;
}

const exists = (vfs: NodeVFS, path: string) => vfs.exists(ADMIN_ACCESS, path);

/** A player's link to a relayed game: their connection to its socket, with a `RelayNetwork` on it. */
async function relayLink(vfs: NodeVFS, info: ServerInfo, access: Access) {
  const connection = await vfs.open(access, serverSocket(info.module, info.id), { mode: 'w' }) as SocketConnection;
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
  await service.execute(`mkdir -p '/groups/users/games/servers/blocks/left-from-before'`);
  const stopped = Promise.withResolvers<void>();
  const running = new GameServers(service, () => Promise.resolve(['blocks']), relayEngine()).run(stopped.promise);
  try {
    await t.step("the module's folder is open to everyone, and emptied", async () => {
      await until('the folder emptied', async () => !(await exists(vfs, serverPath('blocks', 'left-from-before'))));
      assertEquals((await vfs.get(ADMIN_ACCESS, moduleServers('blocks'))).props.mode & 0o7777, 0o1777);
    });

    const info = await host(vfs, 'blocks', 'start');
    await t.step('a game hosted starts, with its socket', async () => {
      assertEquals((await settled(vfs, info))?.state, 'running');
      assert(await exists(vfs, serverSocket('blocks', info.id)));
    });

    const anna = await relayLink(vfs, info, ANNA);
    const bo = await relayLink(vfs, info, BO);
    const guest = await relayLink(vfs, info, { ...BO, invitation: 'inv0123456789abc' });
    await t.step('each player sits under their name at an address of the game, and hears who plays', async () => {
      assertEquals(await anna.network.seated, addressNumber('10.66.0.2'));
      assertEquals(await bo.network.seated, addressNumber('10.66.0.3'));
      assertEquals(await guest.network.seated, addressNumber('10.66.0.4'));
      await until('the roster to reach Anna', () => Promise.resolve(anna.network.players.length === 3));
      assertEquals(anna.network.players, [{ address: '10.66.0.2', seat: 'anna' }, { address: '10.66.0.3', seat: 'bo' }, { address: '10.66.0.4', seat: 'guest' }]);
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
      await until('the players in server.json', async () => (await readServer(reader, 'blocks', info.id))?.players.length === 3);
      assertEquals((await readServer(reader, 'blocks', info.id))?.players, [{ name: 'anna', seat: 'anna' }, { name: 'bo', seat: 'bo' }, { name: 'guest', seat: 'guest' }]);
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
      await vfs.ensure(ANNA, 'file', serverPath('blocks', info.id), 'stop', { props: { tier: 'db', mode: 0o644 } });
      await until('the folder to go', async () => !(await exists(vfs, serverPath('blocks', info.id))));
      await bo.ended;
      await guest.ended;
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
  const stopped = Promise.withResolvers<void>();
  const running = new GameServers(service, ['cards'], echoEngine).run(stopped.promise);
  try {
    await until("the module's folder", () => exists(vfs, moduleServers('cards')));

    await t.step('a datagram goes to the server and its answer back; server.json names the seat', async () => {
      const info = await host(vfs, 'cards', 'start');
      assertEquals((await settled(vfs, info))?.state, 'running');
      const connection = await vfs.open(BO, serverSocket('cards', info.id), { mode: 'w' }) as SocketConnection;
      await connection.write(frame(27001, 26000, bytes('ping')));
      const answer = unframe(await connection.read(RELAY_HEADER + MAX_DATAGRAM))!;
      assertEquals([answer.from, answer.to, text(answer.data)], [26000, 27001, 'ping']);
      const reader = fakeCommand(vfs, ANNA);
      await until('the player in server.json', async () => (await readServer(reader, 'cards', info.id))?.players.length === 1);
      assertEquals((await readServer(reader, 'cards', info.id))?.players, [{ name: 'player 1', frags: 0, seat: 'bo' }]);
      await connection.close();
    });

    await t.step('a game that does not start is listed with why', async () => {
      const info = await host(vfs, 'cards', 'missing');
      const now = await settled(vfs, info);
      assertEquals([now?.state, now?.error], ['failed', 'the game has no map missing']);
      assert(await exists(vfs, serverPath('cards', info.id)));
    });

    await t.step('a game that fails by itself is listed with why, and nobody in it', async () => {
      const info = await host(vfs, 'cards', 'crash');
      const reader = fakeCommand(vfs, ANNA);
      await until('the game to fail', async () => (await readServer(reader, 'cards', info.id))?.state === 'failed');
      assertEquals((await readServer(reader, 'cards', info.id))?.error, 'the engine ran out of memory');
    });
  } finally {
    stopped.resolve();
    await running;
  }
  try {
    await t.step("stopping the service takes the module's folder away", async () => {
      assertEquals(await exists(vfs, moduleServers('cards')), false);
    });
  } finally {
    await dispose();
  }
});
