/**
 * The relay's framing and a relayed game: a relayed frame is an address and a frame; the relay
 * seats players up to the game's room and tells each who plays, by address, their own address first,
 * and who hosts, the player seated longest;
 * passes each datagram to the player it is for, or to every other one, with the address it is from;
 * and the players' `RelayNetwork`s deliver what came to the sockets it is for.
 */
import { assert, assertEquals, assertRejects } from '@std/assert';
import type { ServerInfo } from '@games/api';
import type { ServerIo } from '@games/host';
import { relayEngine } from '@games/relay';
import {
  addressNumber,
  addressText,
  BROADCAST_ADDRESS,
  CONTROL_PORT,
  controlFrame,
  playerAddress,
  RELAY_HEADER,
  relayAddress,
  relayFrame,
  RelayNetwork,
  type RelayPeer,
  SERVER_ADDRESS,
  setRelayAddress,
  unrelayFrame,
} from '@games/net';
import { fakeCommand, householdVfs, installWorkers, put } from './fake-command.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder().decode(data);

const INFO: ServerInfo = {
  id: 'k3x9',
  module: 'blocks',
  game: 'demo',
  path: '/archive/games/demo',
  servers: '/archive/games/demo/.servers',
  title: 'Blocks (demo)',
  map: 'start',
  mode: 'coop',
  maxPlayers: 2,
  startedBy: 'anna',
  startedAt: '2026-11-27T18:00:00.000Z',
  state: 'running',
  players: [],
};

Deno.test('a relayed frame is the address, the ports and the datagram', () => {
  const framed = relayFrame(addressNumber('10.66.0.3'), 5029, 27000, bytes('hello'));
  assertEquals(framed.length, RELAY_HEADER + 5);
  assertEquals([...framed.subarray(0, RELAY_HEADER)], [10, 66, 0, 3, 5029 >> 8, 5029 & 255, 27000 >> 8, 27000 & 255]);
  assertEquals(relayAddress(framed), addressNumber('10.66.0.3'));
  const { ip, datagram } = unrelayFrame(framed)!;
  assertEquals(addressText(ip), '10.66.0.3');
  assertEquals([datagram.from, datagram.to, text(datagram.data)], [5029, 27000, 'hello']);

  setRelayAddress(framed, addressNumber('10.66.0.2'));
  assertEquals(addressText(unrelayFrame(framed)!.ip), '10.66.0.2');
  assertEquals(text(unrelayFrame(framed)!.datagram.data), 'hello');

  assertEquals(unrelayFrame(framed.subarray(0, RELAY_HEADER - 1)), undefined);
  assertEquals(relayAddress(new Uint8Array(3)), undefined);
  assertEquals(addressText(relayAddress(relayFrame(addressNumber(BROADCAST_ADDRESS), 1, 2, new Uint8Array()))!), BROADCAST_ADDRESS);
});

Deno.test("the relay's word comes from the server's address, port 0 to port 0", () => {
  const { ip, datagram } = unrelayFrame(controlFrame({ type: 'refused', reason: 'full' }))!;
  assertEquals(addressText(ip), SERVER_ADDRESS);
  assertEquals([datagram.from, datagram.to], [CONTROL_PORT, CONTROL_PORT]);
  assertEquals(JSON.parse(text(datagram.data)), { type: 'refused', reason: 'full' });
});

/** Wait until `done` says yes; fails the test with `what` after a while. */
async function until(what: string, done: () => boolean): Promise<void> {
  const end = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** A relayed game with no sockets: each player's network talks with the relay's worker over a port of theirs. */
async function relayedGame(info: ServerInfo = INFO) {
  const { vfs, dispose } = await householdVfs();
  await installWorkers(vfs);
  const networks = new Map<number, RelayNetwork>();
  const statuses: { map: string; players: { name: string; address: string }[] }[] = [];
  const io: ServerIo = {
    send: (ip, framed) => networks.get(ip)?.receive(framed),
    log: () => undefined,
    status: (map, players) => statuses.push({ map, players: players.map(({ name, address }) => ({ name, address })) }),
    ended: () => undefined,
  };
  const game = await relayEngine(fakeCommand(vfs)).start(info, io);
  const ports: MessagePort[] = [];
  const seat = (index: number, name: string) => {
    const ip = addressNumber(playerAddress(index));
    const { port1, port2 } = new MessageChannel();
    ports.push(port1);
    const network = new RelayNetwork((framed) => port1.postMessage(framed));
    port1.onmessage = ({ data }) => network.receive(data);
    networks.set(ip, network);
    const refused = game.seated?.(ip, name);
    if (!refused) game.carry(ip, port2);
    return { ip, network, refused, port: port1 };
  };
  const stop = async () => {
    game.stop();
    ports.forEach((port) => port.close());
    await dispose();
  };
  return { game, seat, statuses, stop };
}

/** The datagram that comes next to `network`'s socket at `port`: the address and port it is from, and its text. */
async function next(network: RelayNetwork, port: number): Promise<[string, number, string]> {
  await until('a datagram', () => network.waiting(port) > 0);
  const got = network.recv(port)!;
  return [addressText(got.ip), got.port, text(got.data)];
}

Deno.test('the relay seats players, tells each who plays, and passes datagrams between them', async () => {
  const { game, seat, statuses, stop } = await relayedGame({ ...INFO, maxPlayers: 3 });
  try {
    const anna = seat(1, 'anna');
    assertEquals(await anna.network.seated, addressNumber('10.66.0.2'));
    assertEquals(anna.network.roster, { you: '10.66.0.2', host: '10.66.0.2', players: [{ address: '10.66.0.2', seat: 'anna' }] });

    const rosters: RelayPeer[][] = [];
    anna.network.onRoster((players) => rosters.push(players));
    const bo = seat(2, 'bo');
    const guest = seat(3, 'guest');
    assertEquals(addressText(await bo.network.seated), '10.66.0.3');
    assertEquals(addressText(await guest.network.seated), '10.66.0.4');
    const everyone = [{ address: '10.66.0.2', seat: 'anna' }, { address: '10.66.0.3', seat: 'bo' }, { address: '10.66.0.4', seat: 'guest' }];
    await until('both rosters to reach Anna', () => rosters.length === 2);
    assertEquals(anna.network.players, everyone);
    assertEquals(guest.network.players, everyone);
    assertEquals([guest.network.self, guest.network.host], [guest.ip, anna.ip]);
    assertEquals(statuses.at(-1), { map: 'start', players: everyone.map(({ address, seat }) => ({ name: seat, address })) });

    // Each end's sockets are its own ports; a datagram to one player reaches only them, from the sender's address. Those
    // that would go astray are sent first, so the one after them that arrives says they did not.
    const annaPort = anna.network.open(5000);
    const boPort = bo.network.open(5000);
    const guestPort = guest.network.open(5000);
    anna.network.send(annaPort, addressNumber('10.66.0.9'), 5000, bytes('lost'));
    anna.network.send(annaPort, addressNumber(SERVER_ADDRESS), 5000, bytes('lost'));
    anna.port.postMessage(new Uint8Array([10, 66]));
    anna.network.send(annaPort, bo.ip, boPort, bytes('to bo'));
    assertEquals(await next(bo.network, boPort), ['10.66.0.2', annaPort, 'to bo']);

    // One for every other player reaches each of them once, and not the sender.
    guest.network.send(guestPort, addressNumber(BROADCAST_ADDRESS), 5000, bytes('to all'));
    assertEquals(await next(anna.network, annaPort), ['10.66.0.4', guestPort, 'to all']);
    assertEquals(await next(bo.network, boPort), ['10.66.0.4', guestPort, 'to all']);
    anna.network.send(annaPort, guest.ip, guestPort, bytes('to guest'));
    assertEquals(await next(guest.network, guestPort), ['10.66.0.2', annaPort, 'to guest']);

    // One to the sender's own address comes back without leaving.
    anna.network.send(annaPort, anna.ip, annaPort, bytes('to myself'));
    assertEquals(text(anna.network.recv(annaPort)!.data), 'to myself');

    // Someone leaving is told to those who stay, after the last they sent, and hears no more.
    bo.network.send(boPort, anna.ip, annaPort, bytes('bye'));
    game.left?.(bo.ip);
    assertEquals(await next(anna.network, annaPort), ['10.66.0.3', boPort, 'bye']);
    await until('the roster without Bo', () => rosters.length === 3);
    assertEquals(anna.network.players, [{ address: '10.66.0.2', seat: 'anna' }, { address: '10.66.0.4', seat: 'guest' }]);
    anna.network.send(annaPort, bo.ip, boPort, bytes('gone'));
    anna.network.send(annaPort, guest.ip, guestPort, bytes('still here'));
    assertEquals((await next(guest.network, guestPort))[2], 'still here');
    assertEquals([anna, bo, guest].map(({ network }) => network.waiting(5000)), [0, 0, 0]);
  } finally {
    await stop();
  }
});

Deno.test('the host is the player seated longest, and changes only when they leave', async () => {
  const { game, seat, stop } = await relayedGame({ ...INFO, maxPlayers: 3 });
  try {
    // Bo sits down first at a later address than Anna's: the order they sat down in, not their addresses, says who hosts.
    const bo = seat(2, 'bo');
    const anna = seat(1, 'anna');
    await anna.network.seated;
    assertEquals(anna.network.roster?.host, '10.66.0.3');
    const guest = seat(3, 'guest');
    await guest.network.seated;
    assertEquals(guest.network.host, bo.ip);

    // Anna leaving changes nobody's host; once she is back, Bo leaving hands it to the guest, seated
    // longest of those left, since Anna sat down again after them.
    game.left?.(anna.ip);
    await until('the guest to hear Anna left', () => guest.network.players.length === 2);
    assertEquals(guest.network.host, bo.ip);
    const again = seat(1, 'anna');
    await again.network.seated;
    game.left?.(bo.ip);
    await until('both to hear Bo left', () => [guest, again].every(({ network }) => network.players.length === 2));
    assertEquals([guest.network.roster?.host, again.network.roster?.host], ['10.66.0.4', '10.66.0.4']);
  } finally {
    await stop();
  }
});

Deno.test('a player the game has no room for is told why, and their network is not seated', async () => {
  const { game, seat, stop } = await relayedGame();
  try {
    seat(1, 'anna');
    const bo = seat(2, 'bo');
    const third = seat(3, 'guest');
    assertEquals(third.refused, 'the game has room for 2 players, and that many play');
    await assertRejects(() => third.network.seated, Error, 'room for 2 players');
    assertEquals(third.network.self, undefined);

    game.left?.(bo.ip);
    assertEquals(seat(4, 'cy').refused, undefined);
  } finally {
    await stop();
  }
});

Deno.test('a game with room to watch seats that many more, and says so when it is full', async () => {
  const { seat, stop } = await relayedGame({ ...INFO, maxPlayers: 2, watchers: 1 });
  try {
    seat(1, 'anna');
    seat(2, 'bo');
    const watcher = seat(3, 'guest');
    await watcher.network.seated;
    assertEquals(watcher.network.players.length, 3);
    assertEquals(seat(4, 'cy').refused, 'the game has room for 2 players and 1 more to watch, and that many are in it');
  } finally {
    await stop();
  }
});

Deno.test("players' datagrams are passed on while EiN's thread is held", async () => {
  const { game, stop } = await relayedGame();
  // Two pages in a worker of their own: one sends the other a datagram, which it sends back, twenty times over.
  const pages = new Worker(
    URL.createObjectURL(
      new Blob([`onmessage = ({ data: { anna, bo, there, back } }) => {
        const waits = [];
        let sent = 0;
        const ask = () => { sent = performance.now(); anna.postMessage(there); };
        const relayed = (data) => data.length === there.length;
        bo.onmessage = ({ data }) => { if (relayed(data)) bo.postMessage(back); };
        anna.onmessage = ({ data }) => {
          if (!relayed(data)) return;
          waits.push(performance.now() - sent);
          if (waits.length === 20) postMessage(waits); else ask();
        };
        ask();
        postMessage('asked');
      };`]),
    ),
    { type: 'module' },
  );
  try {
    const [anna, bo] = [addressNumber(playerAddress(1)), addressNumber(playerAddress(2))];
    const [hers, his] = [new MessageChannel(), new MessageChannel()];
    game.seated?.(anna, 'anna');
    game.carry(anna, hers.port2);
    game.seated?.(bo, 'bo');
    game.carry(bo, his.port2);
    const asked = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<number[]>();
    pages.onmessage = ({ data }) => data === 'asked' ? asked.resolve() : answered.resolve(data);
    const [there, back] = [relayFrame(bo, 5000, 5000, bytes('x')), relayFrame(anna, 5000, 5000, bytes('x'))];
    pages.postMessage({ anna: hers.port1, bo: his.port1, there, back }, [hers.port1, his.port1]);
    await asked.promise;
    for (const until = performance.now() + 1000; performance.now() < until;);
    const waits = await answered.promise;
    assert(Math.max(...waits) < 500, `a datagram and its answer took ${Math.max(...waits)} ms`);
  } finally {
    pages.terminate();
    await stop();
  }
});

Deno.test("another module's relay runs from its own file; one that does not load does not start, one that fails ends the game", async () => {
  const { vfs, dispose } = await householdVfs();
  await installWorkers(vfs);
  const cmd = fakeCommand(vfs);
  const ended = Promise.withResolvers<string | undefined>();
  const io: ServerIo = { send() {}, log() {}, status() {}, ended: ended.resolve };
  try {
    await put(vfs, '/usr/modules/rover/lib/broken.ts', bytes("throw new Error('no such network');"));
    await assertRejects(() => relayEngine(cmd, { path: '/usr/modules/rover/lib/broken.ts' }).start(INFO, io), Error, 'no such network');

    const relay = `export default (net: { addressNumber(address: string): number }, send: (ip: number, framed: Uint8Array) => void) => ({
      deliver(ip: number, framed: Uint8Array) {
        if (framed[0] === 0) throw new Error('a frame it cannot read');
        send(net.addressNumber('10.66.0.2'), framed);
      },
    });`;
    await put(vfs, '/usr/modules/rover/lib/echo.ts', bytes(relay));
    const game = await relayEngine(cmd, { path: '/usr/modules/rover/lib/echo.ts' }).start(INFO, io);
    const { port1, port2 } = new MessageChannel();
    const heard = new Promise<Uint8Array>((resolve) => port1.onmessage = ({ data }) => resolve(data));
    game.seated?.(addressNumber('10.66.0.2'), 'anna');
    game.carry(addressNumber('10.66.0.2'), port2);
    port1.postMessage(new Uint8Array([7]));
    assertEquals(await heard, new Uint8Array([7]));
    port1.postMessage(new Uint8Array([0]));
    assert((await ended.promise)?.includes('a frame it cannot read'));
    port1.close();
  } finally {
    await dispose();
  }
});
