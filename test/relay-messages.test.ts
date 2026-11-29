/**
 * Whole messages between two players' engines over the relay: a short one is a datagram, a long
 * one goes in parts and comes out whole, the parts of two senders kept apart, and parts left
 * behind are let go of.
 */
import { assertEquals } from '@std/assert';
import { EngineNetwork, PART, relayMessage, RelayMessages } from '@games/engine';
import type { FromEngine } from '@games/engine';

const PORT = 7001;

/** Two players' networks, `a` at 1 and `b` at 2, with what each sends for the other kept until `carry` hands it over. */
function players() {
  const sent: { from: number; message: FromEngine }[] = [];
  const network = (self: number) => new EngineNetwork((message) => sent.push({ from: self, message }));
  const a = network(1);
  const b = network(2);
  const carry = () => {
    for (const { from, message } of sent.splice(0)) {
      if (message.type !== 'net-send') continue;
      (message.ip === 1 ? a : b).deliver({ ip: from, port: message.from, to: message.to, data: message.data });
    }
  };
  return { a: new RelayMessages(a, PORT), b: new RelayMessages(b, PORT), sent, carry };
}

const heard = (messages: RelayMessages) => {
  const got: [number, number, number][] = [];
  messages.receive((address, message) => got.push([address, message[0], message.length]));
  return got;
};

Deno.test('a short message is one datagram, and comes out as it went', () => {
  const { a, b, sent, carry } = players();
  a.send(2, relayMessage(3, new Uint8Array([1, 2, 3])));
  assertEquals(sent.filter(({ message }) => message.type === 'net-send').length, 1);
  carry();
  assertEquals(heard(b), [[1, 3, 4]]);
});

Deno.test('a long message goes in parts and comes out whole, after what was sent before it', () => {
  const { a, b, sent, carry } = players();
  a.send(2, relayMessage(1, new Uint8Array(4)));
  const long = relayMessage(2, new Uint8Array(150_000).map((_, at) => at % 251));
  a.send(2, long);
  const datagrams = sent.flatMap(({ message }) => message.type === 'net-send' ? [message.data] : []);
  assertEquals(datagrams.slice(1).map((data) => [data[0], data[1]]), [[PART, 0], [PART, 0], [PART, 1]]);
  carry();
  const got: Uint8Array[] = [];
  b.receive((_, message) => got.push(message));
  assertEquals(got.map((message) => message[0]), [1, 2]);
  assertEquals(got[1], long);
});

Deno.test("two senders' parts are kept apart, and forget lets go of a message not yet whole", () => {
  const sent: FromEngine[] = [];
  const network = new EngineNetwork((message) => sent.push(message));
  const messages = new RelayMessages(network, PORT);
  const part = (last: number, byte: number) => new Uint8Array([PART, last, byte]);
  network.deliver({ ip: 1, port: PORT, to: PORT, data: part(0, 10) });
  network.deliver({ ip: 2, port: PORT, to: PORT, data: part(0, 20) });
  network.deliver({ ip: 1, port: PORT, to: PORT, data: part(1, 11) });
  const got: [number, number[]][] = [];
  messages.receive((address, message) => got.push([address, [...message]]));
  assertEquals(got, [[1, [10, 11]]]);
  messages.forget();
  network.deliver({ ip: 2, port: PORT, to: PORT, data: part(1, 21) });
  got.length = 0;
  messages.receive((address, message) => got.push([address, [...message]]));
  assertEquals(got, [[2, [21]]]);
});
