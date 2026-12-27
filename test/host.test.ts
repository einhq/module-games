/**
 * `GameServers` on an in-memory VFS with live socket nodes, as a module's service or games-relay
 * runs it: it makes each of the module's games' servers folders open to every account and empty, the
 * game's folder in /var/lib/games/servers and the `.servers` softlink in the game that leads to it,
 * and says it runs the module's games; starts a game whose `server.json` says `starting`, makes its socket and
 * seats whoever connects under their account's name (`visitor` for a share link's, `-2` for a second
 * of the same), at an address their name keeps; writes who plays into `server.json`; stops a game
 * asked to stop, ending every link; lists a game that did not start, or failed, with why; passes over
 * a game whose `.servers` leads anywhere else, and makes it anew in one renamed or copied; lets a
 * game's own share links and no others read who hosts and plays it; and no longer says it runs the module's games when it stops.
 */
import { assert, assertEquals, assertRejects } from '@std/assert';
import type { Access, SocketConnection } from '@ein/client';
import { ADMIN_ACCESS, type NodeVFS, PATIENCE_MS } from '@ein/testing';
import { gamePath, type ServerInfo, SERVERS_ROOT } from '@games/api';
import { GameServers, type ServerEngine, SHELL_SETUP } from '@games/host';
import { addressNumber, frame, MAX_DATAGRAM, RELAY_HEADER, RelayNetwork, unframe } from '@games/net';
import { relayEngine } from '@games/relay';
import { gameServers, listServers, moduleService, newId, readServer, serverPath, serverSocket, writeServer } from '@games/servers';
import { addGame, ANNA, BO, fakeCommand, gameModule, householdVfs, installWorkers } from './fake-command.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder().decode(data);

/** Wait until `done` says yes; fails the test with `what` after a while. */
async function until(what: string, done: () => Promise<boolean>, forMs = PATIENCE_MS): Promise<void> {
  const end = Date.now() + forMs;
  while (!(await done())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Host `module`'s game `game` on `map` as Anna does with games-host: her own folder in the game's servers folder, and its server.json saying `starting`. */
async function host(vfs: NodeVFS, module: string, map: string, maxPlayers = 3, game = 'demo'): Promise<ServerInfo> {
  const anna = fakeCommand(vfs, ANNA, 'games-host', 'anna');
  const path = gamePath(game);
  const servers = gameServers(path);
  await until("the game's servers folder", () => exists(vfs, servers));
  const id = await newId(anna);
  await vfs.create(ANNA, 'directory', servers, id, { props: { mode: 0o755 } });
  const info: ServerInfo = {
    id,
    module,
    game,
    path,
    servers,
    title: `Blocks (${game})`,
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
  await installWorkers(vfs);
  const service = fakeCommand(vfs, ADMIN_ACCESS, 'games-relay');
  const demo = `${await gameModule(vfs, 'blocks')}/demo`;
  await service.execute(`mkdir -p '${SERVERS_ROOT}/demo/left-from-before'`);
  await service.execute(`mkdir -p '/archive/letters/summer'`);
  await vfs.create(ADMIN_ACCESS, 'softlink', `${SERVERS_ROOT}/demo`, 'a-link', { props: { mode: 0o777, softlink: '/archive/letters' } });
  const stopped = Promise.withResolvers<void>();
  const running = new GameServers(service, () => Promise.resolve(['blocks']), relayEngine(service)).run(stopped.promise);
  try {
    await t.step("the game's servers folder is linked to from the game, emptied, and the service says it runs the module's games", async () => {
      await until('the folder emptied', async () => !(await exists(vfs, `${SERVERS_ROOT}/demo/left-from-before`)));
      await until('a link in it to go', async () => (await vfs.children(ADMIN_ACCESS, `${SERVERS_ROOT}/demo`)).length === 0);
      assert(await exists(vfs, '/archive/letters/summer'), 'what the link led to stays');
      assertEquals((await vfs.get(ADMIN_ACCESS, gameServers(demo), { follow: false })).props.softlink, `${SERVERS_ROOT}/demo`);
      await until("the module's folder in the services folder", () => exists(vfs, moduleService('blocks')));
    });

    await t.step("the module's list command runs with the shell setup as it is now", () => {
      const listed = service.scripts.filter((script) => script.includes('blocks-games'));
      assert(listed.length > 0 && listed.every((script) => script.startsWith(SHELL_SETUP)), listed.join('\n'));
    });

    await t.step('a game added since gets a servers folder open to every account', async () => {
      await vfs.ensure(ADMIN_ACCESS, 'game', '/archive/games', 'added', { attrs: { module: 'blocks' }, props: { mode: 0o775 } });
      addGame(vfs, 'blocks', gamePath('added'));
      await until('its servers folder', () => exists(vfs, gameServers(gamePath('added'))));
      assertEquals((await vfs.get(ADMIN_ACCESS, gameServers(gamePath('added')))).props.mode & 0o7777, 0o1770);
      assertEquals((await vfs.get(ADMIN_ACCESS, `${SERVERS_ROOT}/added`)).props.mode & 0o7777, 0o1770);
      assert(await vfs.exists(ANNA, gameServers(gamePath('added'))));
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

    await t.step('one refused in another thread hears why over their port', async () => {
      const { port1, port2 } = new MessageChannel();
      const network = new RelayNetwork((framed) => port2.postMessage(framed));
      port2.onmessage = ({ data }) => network.receive(data);
      await vfs.open(BO, serverSocket(info.servers, info.id), { mode: 'w', port: port1 });
      const why = await network.seated.then(() => 'seated', (error) => String(error));
      assertEquals(why, 'Error: the game has room for 3 players, and that many play');
      port2.close();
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
 * An engine of a module's own, played against a server: it echoes each datagram over the port it came by,
 * says who plays by the addresses that sent anything, and fails to start on the map `missing` and
 * fails by itself on the map `crash`.
 */
const echoEngine: ServerEngine = {
  start(info, io) {
    if (info.map === 'missing') return Promise.reject(new Error('the game has no map missing'));
    const heard = new Set<number>();
    if (info.map === 'crash') setTimeout(() => io.ended('the engine ran out of memory'), 50);
    return Promise.resolve({
      carry(ip, port) {
        port.onmessage = ({ data }) => {
          heard.add(ip);
          const datagram = unframe(data)!;
          port.postMessage(frame(datagram.to, datagram.from, datagram.data));
          io.status(info.map, [...heard].map((from, n) => ({ name: `player ${n + 1}`, frags: 0, address: `10.66.0.${from & 255}` })));
        };
      },
      stop: () => undefined,
    });
  },
};

Deno.test({ name: 'GameServers hands a game each player over a port, a player in this thread too', sanitizeOps: false, sanitizeResources: false }, async () => {
  const { vfs, dispose } = await householdVfs();
  const service = fakeCommand(vfs, ADMIN_ACCESS, 'cards-server');
  await gameModule(vfs, 'cards');
  const stopped = Promise.withResolvers<void>();
  const running = new GameServers(service, ['cards'], echoEngine).run(stopped.promise);
  try {
    const info = await host(vfs, 'cards', 'start');
    assertEquals((await settled(vfs, info))?.state, 'running');
    const path = serverSocket(info.servers, info.id);

    const here = await vfs.open(BO, path, { mode: 'w' }) as SocketConnection;
    await here.write(frame(27001, 26000, bytes('ping')));
    const answer = unframe(await here.read(RELAY_HEADER + MAX_DATAGRAM))!;
    assertEquals([answer.from, answer.to, text(answer.data)], [26000, 27001, 'ping']);
    await here.close();

    const { port1, port2 } = new MessageChannel();
    const elsewhere = await vfs.open(BO, path, { mode: 'w', port: port1 }) as SocketConnection;
    const heard = new Promise<Uint8Array>((resolve) => port2.onmessage = ({ data }) => resolve(data));
    port2.postMessage(frame(27001, 26000, bytes('pong')));
    assertEquals(text(unframe(await heard)!.data), 'pong');
    await elsewhere.close();
    port2.close();
  } finally {
    stopped.resolve();
    await running;
    await dispose();
  }
});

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

Deno.test({ name: "a game's hosted games are read by accounts and by the links to it alone", sanitizeOps: false, sanitizeResources: false }, async (t) => {
  const { vfs, dispose } = await householdVfs();
  await installWorkers(vfs);
  const service = fakeCommand(vfs, ADMIN_ACCESS, 'games-relay');
  await gameModule(vfs, 'blocks', ['star', 'moon']);
  const visitorOf = (uid: number): Access => ({ uid, gid: uid, gids: [], link: { id: `${uid}`, uid } });
  const [starVisitor, moonVisitor, passing] = [visitorOf(0x40000001), visitorOf(0x40000002), visitorOf(0x40000003)];
  /** Let the links of `visitors` into `game`, each with `mode`, as `share-link create` does. */
  const letIn = (game: string, ...entries: { uid: number; mode: number }[]) => vfs.update(ADMIN_ACCESS, gamePath(game), { props: { acl: entries } });
  // As an earlier release left them, of a game that is gone and of one that is there.
  await service.execute(`mkdir -p '${SERVERS_ROOT}/gone/k3x9'`);
  await service.execute(`mkdir -p '${SERVERS_ROOT}/star'`);
  for (const name of ['gone', 'star']) await vfs.update(ADMIN_ACCESS, `${SERVERS_ROOT}/${name}`, { props: { mode: 0o1777 } });
  await letIn('star', { uid: starVisitor.uid, mode: 0o5 }, { uid: passing.uid, mode: 0o1 });

  const stopped = Promise.withResolvers<void>();
  const running = new GameServers(service, () => Promise.resolve(['blocks']), relayEngine(service)).run(stopped.promise);
  const reads = async (access: Access, info: ServerInfo) =>
    [
      await readServer(fakeCommand(vfs, access), info.servers, info.id),
      await readServer(fakeCommand(vfs, access), `${SERVERS_ROOT}/${info.game}`, info.id),
      (await listServers(fakeCommand(vfs, access), { game: info.path }))[0],
    ].map((read) => read?.startedBy);
  const [read, refused] = [['anna', 'anna', 'anna'], [undefined, undefined, undefined]];
  try {
    const star = await host(vfs, 'blocks', 'start', 3, 'star');
    const moon = await host(vfs, 'blocks', 'start', 3, 'moon');
    for (const info of [star, moon]) assertEquals((await settled(vfs, info))?.state, 'running');

    await t.step("a link's visitor reads those of its game, and no other link's does", async () => {
      assertEquals([await reads(starVisitor, star), await reads(starVisitor, moon)], [read, refused]);
      assertEquals([await reads(moonVisitor, star), await reads(passing, star)], [refused, refused]);
      assertEquals([await reads(BO, star), await reads(BO, moon)], [read, read]);
    });

    await t.step('nobody but the administrator lists the folders, and one left from before is closed', async () => {
      for (const access of [starVisitor, BO]) await assertRejects(() => vfs.children(access, SERVERS_ROOT));
      await assertRejects(() => vfs.children(starVisitor, `${SERVERS_ROOT}/gone`));
      await assertRejects(() => vfs.get(starVisitor, `${SERVERS_ROOT}/gone/k3x9`));
    });

    await t.step('an account outside everyone the game is shared with, or whose group it is, reads and hosts', async () => {
      const [kim, club]: Access[] = [{ uid: 2003, gid: 2003, gids: [2003] }, { uid: 2004, gid: 300, gids: [300] }];
      assertEquals([await reads(kim, moon), await reads(club, moon)], [refused, refused]);
      await vfs.update(ADMIN_ACCESS, gamePath('moon'), { props: { gid: 300, acl: [{ uid: kim.uid, mode: 0o5 }] } });
      for (const access of [kim, club]) {
        await until('them to read it', async () => (await reads(access, moon))[0] === 'anna');
        await vfs.create(access, 'directory', moon.servers, `of-${access.uid}`, { props: { mode: 0o755 } });
      }
      assertEquals(await reads(BO, moon), read);
      await vfs.update(ADMIN_ACCESS, gamePath('moon'), { props: { gid: ANNA.gid } });
    });

    await t.step('a link made while a game is hosted reads it, until it is turned off', async () => {
      await letIn('moon', { uid: moonVisitor.uid, mode: 0o5 });
      await until('the link to read the hosted game', async () => (await reads(moonVisitor, moon))[0] === 'anna');
      assertEquals([await reads(moonVisitor, moon), await reads(moonVisitor, star)], [read, refused]);
      await letIn('moon');
      await until('the link to be closed out', async () => (await reads(moonVisitor, moon))[0] === undefined);
      assertEquals(await reads(moonVisitor, moon), refused);
    });
  } finally {
    stopped.resolve();
    await running;
    await dispose();
  }
});

Deno.test({ name: 'GameServers passes over a game whose .servers is not its own', sanitizeOps: false, sanitizeResources: false }, async (t) => {
  const { vfs, dispose } = await householdVfs();
  const service = fakeCommand(vfs, ADMIN_ACCESS, 'games-relay');
  await gameModule(vfs, 'cards', ['admins', 'annas', 'copy', 'folder', 'good', 'new-name', 'own']);
  await service.execute(`mkdir -p '/etc/kept'`);
  await service.execute(`mkdir -p '${SERVERS_ROOT}'`);
  const link = (access: Access, game: string, softlink: string) => vfs.create(access, 'softlink', gamePath(game), '.servers', { props: { mode: 0o777, softlink } });
  const leads = async (game: string) => (await vfs.get(ADMIN_ACCESS, gameServers(gamePath(game)), { readlink: true })).props.softlink;
  for (const game of ['annas', 'copy', 'folder', 'own']) await vfs.update(ADMIN_ACCESS, gamePath(game), { props: { uid: ANNA.uid } });
  await link(ANNA, 'annas', '/etc');
  await link(ADMIN_ACCESS, 'admins', '/etc');
  await vfs.create(ANNA, 'directory', gamePath('folder'), '.servers', {});
  await vfs.create(ANNA, 'directory', gameServers(gamePath('folder')), 'kept', {});
  await link(ANNA, 'own', `${SERVERS_ROOT}/own`);
  await link(ANNA, 'copy', `${SERVERS_ROOT}/good`);
  await link(ADMIN_ACCESS, 'new-name', `${SERVERS_ROOT}/old-name`);
  const said = (game: string) => service.lines.filter((line) => line.includes(`does not run the games hosted of ${gamePath(game)}:`)).length;

  const stopped = Promise.withResolvers<void>();
  const running = new GameServers(service, () => Promise.resolve(['cards']), echoEngine).run(stopped.promise);
  try {
    await t.step('the module is taken up, its other games hosted', async () => {
      await until("the module's folder in the services folder", () => exists(vfs, moduleService('cards')));
      assertEquals((await settled(vfs, await host(vfs, 'cards', 'start', 3, 'good')))?.state, 'running');
    });

    await t.step('a wrong link and a folder stay as they were, with what they lead to, each said once', async () => {
      assertEquals([await leads('annas'), await leads('admins'), await leads('folder')], ['/etc', '/etc', undefined]);
      assert(await exists(vfs, '/etc/kept'));
      assert(await exists(vfs, `${gameServers(gamePath('folder'))}/kept`));
      assert((await vfs.get(ADMIN_ACCESS, '/etc')).props.mode !== 0o1777);
      assertEquals(['annas', 'admins', 'folder', 'good'].map(said), [1, 1, 1, 0]);
    });

    await t.step("a member's link that leads to the game's folder is made the administrator's", async () => {
      assertEquals((await vfs.get(ADMIN_ACCESS, gameServers(gamePath('own')), { readlink: true })).props.uid, ADMIN_ACCESS.uid);
      assertEquals((await settled(vfs, await host(vfs, 'cards', 'start', 3, 'own')))?.state, 'running');
    });

    await t.step("the link in a member's game that is a file is the administrator's too", async () => {
      addGame(vfs, 'cards', gamePath('rom'));
      await vfs.create(ADMIN_ACCESS, 'file', '/archive/games', 'rom', { props: { uid: ANNA.uid } });
      assertEquals((await settled(vfs, await host(vfs, 'cards', 'start', 3, 'rom')))?.state, 'running');
      assertEquals((await vfs.get(ADMIN_ACCESS, gameServers(gamePath('rom')), { readlink: true })).props.uid, ADMIN_ACCESS.uid);
    });

    await t.step("a link that came from the game's old name or the game copied is made anew", async () => {
      assertEquals([await leads('copy'), await leads('new-name')], [`${SERVERS_ROOT}/copy`, `${SERVERS_ROOT}/new-name`]);
      assertEquals((await settled(vfs, await host(vfs, 'cards', 'start', 3, 'copy')))?.state, 'running');
    });

    await t.step('a game under two names is hosted by the one its link has', async () => {
      addGame(vfs, 'cards', gamePath('twin'));
      await vfs.link(ADMIN_ACCESS, gamePath('good'), '/archive/games', 'twin');
      await until('the second name passed over', () => Promise.resolve(said('twin') === 1));
      assertEquals(await leads('good'), `${SERVERS_ROOT}/good`);
    });

    await t.step('a link replaced while its game runs stops the game and is followed nowhere', async () => {
      const info = await host(vfs, 'cards', 'start', 3, 'copy');
      assertEquals((await settled(vfs, info))?.state, 'running');
      await vfs.unlink(ANNA, gameServers(info.path), info.path, { readlink: true });
      await link(ANNA, 'copy', '/etc');
      await until('the game to stop', async () => !(await exists(vfs, `${SERVERS_ROOT}/copy/${info.id}`)));
      assert(await exists(vfs, '/etc/kept'));
    });

    await t.step('the game is hosted once the wrong link is removed', async () => {
      await vfs.unlink(ANNA, gameServers(gamePath('annas')), gamePath('annas'), { readlink: true });
      assertEquals((await settled(vfs, await host(vfs, 'cards', 'start', 3, 'annas')))?.state, 'running');
      assertEquals(await leads('annas'), `${SERVERS_ROOT}/annas`);
      assertEquals(said('annas'), 1);
    });
  } finally {
    stopped.resolve();
    await running;
    await dispose();
  }
});
