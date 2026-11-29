import type { EngineNetwork } from './serve.ts';

/**
 * Whole messages between the players of a relayed game, on one port of the engine's network: each
 * datagram is a message whose first byte says what it is, the module's own kinds, all but `PART`.
 * A message longer than a datagram carries goes in parts, `PART` datagrams one after the other,
 * each with whether it is the last, and comes out put together again; parts are kept for each
 * sender. The relay's link loses nothing and keeps the order, so nothing is acknowledged or sent
 * again.
 */

/** The kind of datagram a part of a longer message is: no module's message is of it. */
export const PART = 0xff;

/** The longest message a datagram carries whole, less than a relayed frame's room. */
const DATAGRAM = 60_000;

/** A message of `kind`, `body` after its first byte. */
export function relayMessage(kind: number, body: Uint8Array): Uint8Array {
  const whole = new Uint8Array(1 + body.length);
  whole[0] = kind;
  whole.set(body, 1);
  return whole;
}

/** The messages on the port `port` of `network`, which it opens. */
export class RelayMessages {
  /** The parts of a long message from each address, until its last. */
  readonly #parts = new Map<number, Uint8Array[]>();

  constructor(private readonly network: EngineNetwork, private readonly port: number) {
    network.open(port);
  }

  /** Send `message`, its kind its first byte, to `address`: in parts when it is longer than a datagram carries. */
  send(address: number, message: Uint8Array): void {
    if (message.length <= DATAGRAM) return this.network.send(this.port, address, this.port, message);
    for (let at = 0; at < message.length; at += DATAGRAM) {
      const part = message.subarray(at, at + DATAGRAM);
      const datagram = new Uint8Array(2 + part.length);
      datagram[0] = PART;
      datagram[1] = at + DATAGRAM >= message.length ? 1 : 0;
      datagram.set(part, 2);
      this.network.send(this.port, address, this.port, datagram);
    }
  }

  /** Hand `each` every whole message that has come, in order, with the address it came from; an empty datagram is none. */
  receive(each: (address: number, message: Uint8Array) => void): void {
    for (let datagram = this.network.recv(this.port); datagram; datagram = this.network.recv(this.port)) {
      const { ip, data } = datagram;
      if (data.length === 0) continue;
      if (data[0] !== PART) {
        each(ip, data);
        continue;
      }
      const parts = this.#parts.get(ip) ?? [];
      parts.push(data.slice(2));
      if (data[1] === 0) {
        this.#parts.set(ip, parts);
        continue;
      }
      this.#parts.delete(ip);
      const whole = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
      let at = 0;
      for (const part of parts) {
        whole.set(part, at);
        at += part.length;
      }
      each(ip, whole);
    }
  }

  /** Let go of the parts of messages not yet whole: the players changed. */
  forget(): void {
    this.#parts.clear();
  }
}
