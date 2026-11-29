/**
 * The relay's framing and a relayed game: a relayed frame is an address and a frame; the relay
 * seats players up to the game's room and tells each who plays, by address, their own address first,
 * and who hosts, the player seated longest;
 * passes each datagram to the player it is for, or to every other one, with the address it is from;
 * and the players' `RelayNetwork`s deliver what came to the sockets it is for.
 */
import { assertEquals, assertRejects } from '@std/assert';
import type { ServerInfo } from '@games/api';
import { relayEngine, type ServerIo } from '@games/host';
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

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (data: Uint8Array) => new TextDecoder().decode(data);

const INFO: ServerInfo = {
  id: 'k3x9',
  module: 'blocks',
  game: 'demo',
  path: '/groups/users/blocks/demo',
  servers: '/groups/users/blocks/demo/.servers',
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

/**
 * A relayed game with no sockets: each player's network sends straight into the relay, and the
 * relay's `send` straight into the network of the player at that address.
 */
async function relayedGame(info: ServerInfo = INFO) {
  const networks = new Map<number, RelayNetwork>();
  const statuses: { map: string; players: { name: string; address: string }[] }[] = [];
  const io: ServerIo = {
    send: (ip, framed) => networks.get(ip)?.receive(framed.slice()),
    log: () => undefined,
    status: (map, players) => statuses.push({ map, players: players.map(({ name, address }) => ({ name, address })) }),
    ended: () => undefined,
  };
  const game = await relayEngine().start(info, io);
  const seat = (index: number, name: string) => {
    const ip = addressNumber(playerAddress(index));
    const network = new RelayNetwork((framed) => game.deliver(ip, framed));
    networks.set(ip, network);
    const refused = game.seated?.(ip, name);
    return { ip, network, refused };
  };
  return { game, seat, statuses, networks };
}

Deno.test('the relay seats players, tells each who plays, and passes datagrams between them', async () => {
  const { game, seat, statuses } = await relayedGame({ ...INFO, maxPlayers: 3 });
  try {
    const anna = seat(1, 'anna');
    assertEquals(await anna.network.seated, addressNumber('10.66.0.2'));
    assertEquals(anna.network.players, [{ address: '10.66.0.2', seat: 'anna' }]);
    assertEquals(anna.network.roster, { you: '10.66.0.2', host: '10.66.0.2', players: [{ address: '10.66.0.2', seat: 'anna' }] });

    const rosters: RelayPeer[][] = [];
    anna.network.onRoster((players) => rosters.push(players));
    const bo = seat(2, 'bo');
    const guest = seat(3, 'guest');
    assertEquals(addressText(await bo.network.seated), '10.66.0.3');
    assertEquals(addressText(await guest.network.seated), '10.66.0.4');
    const everyone = [{ address: '10.66.0.2', seat: 'anna' }, { address: '10.66.0.3', seat: 'bo' }, { address: '10.66.0.4', seat: 'guest' }];
    assertEquals(anna.network.players, everyone);
    assertEquals(guest.network.players, everyone);
    assertEquals([guest.network.self, guest.network.host], [guest.ip, anna.ip]);
    assertEquals(rosters.length, 2);
    assertEquals(statuses.at(-1), { map: 'start', players: everyone.map(({ address, seat }) => ({ name: seat, address })) });

    // Each end's sockets are its own ports; a datagram to one player reaches only them, from the sender's address.
    const annaPort = anna.network.open(5000);
    const boPort = bo.network.open(5000);
    const guestPort = guest.network.open(5000);
    anna.network.send(annaPort, bo.ip, boPort, bytes('to bo'));
    const got = bo.network.recv(boPort)!;
    assertEquals([addressText(got.ip), got.port, text(got.data)], ['10.66.0.2', annaPort, 'to bo']);
    assertEquals(guest.network.waiting(guestPort), 0);
    assertEquals(anna.network.waiting(annaPort), 0);

    // One for every other player reaches each of them once, and not the sender.
    guest.network.send(guestPort, addressNumber(BROADCAST_ADDRESS), 5000, bytes('to all'));
    assertEquals(text(anna.network.recv(annaPort)!.data), 'to all');
    assertEquals(addressText(bo.network.recv(boPort)!.ip), '10.66.0.4');
    assertEquals(guest.network.waiting(guestPort), 0);

    // One for an address nobody plays at, or the server's, goes nowhere; one to the sender's own comes back without leaving.
    anna.network.send(annaPort, addressNumber('10.66.0.9'), 5000, bytes('lost'));
    anna.network.send(annaPort, addressNumber(SERVER_ADDRESS), 5000, bytes('lost'));
    assertEquals([bo.network.waiting(boPort), guest.network.waiting(guestPort)], [0, 0]);
    anna.network.send(annaPort, anna.ip, annaPort, bytes('to myself'));
    assertEquals(text(anna.network.recv(annaPort)!.data), 'to myself');

    // Someone leaving is told to those who stay.
    game.left?.(bo.ip);
    assertEquals(anna.network.players, [{ address: '10.66.0.2', seat: 'anna' }, { address: '10.66.0.4', seat: 'guest' }]);
    assertEquals(rosters.length, 3);
    anna.network.send(annaPort, bo.ip, boPort, bytes('gone'));
    assertEquals(bo.network.waiting(boPort), 0);
  } finally {
    game.stop();
  }
});

Deno.test('the host is the player seated longest, and changes only when they leave', async () => {
  const { game, seat } = await relayedGame({ ...INFO, maxPlayers: 3 });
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
    assertEquals(guest.network.host, bo.ip);
    const again = seat(1, 'anna');
    await again.network.seated;
    game.left?.(bo.ip);
    assertEquals([guest.network.roster?.host, again.network.roster?.host], ['10.66.0.4', '10.66.0.4']);
  } finally {
    game.stop();
  }
});

Deno.test('a player the game has no room for is told why, and their network is not seated', async () => {
  const { game, seat } = await relayedGame();
  try {
    seat(1, 'anna');
    seat(2, 'bo');
    const third = seat(3, 'guest');
    assertEquals(third.refused, 'the game has room for 2 players, and that many play');
    await assertRejects(() => third.network.seated, Error, 'room for 2 players');
    assertEquals(third.network.self, undefined);
  } finally {
    game.stop();
  }
});

Deno.test('a game with room to watch seats that many more, and says so when it is full', async () => {
  const { game, seat } = await relayedGame({ ...INFO, maxPlayers: 2, watchers: 1 });
  try {
    seat(1, 'anna');
    seat(2, 'bo');
    const watcher = seat(3, 'guest');
    await watcher.network.seated;
    assertEquals(watcher.network.players.length, 3);
    assertEquals(seat(4, 'cy').refused, 'the game has room for 2 players and 1 more to watch, and that many are in it');
  } finally {
    game.stop();
  }
});

Deno.test('the relay passes nothing from a seat it has not seated, nor a frame too short to be one', async () => {
  const { game, seat } = await relayedGame();
  try {
    const anna = seat(1, 'anna');
    const port = anna.network.open(5000);
    game.deliver(addressNumber('10.66.0.7'), relayFrame(anna.ip, 1, port, bytes('stranger')));
    game.deliver(addressNumber('10.66.0.3'), new Uint8Array([10, 66]));
    assertEquals(anna.network.waiting(port), 0);
  } finally {
    game.stop();
  }
});
