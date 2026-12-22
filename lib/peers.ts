/**
 * The relay of games whose players play peer to peer, run in the game's worker (`relay.ts`), which
 * hands it the network: it imports nothing but types. It tells each player who plays and who hosts,
 * the player seated longest, when anyone sits down or leaves, and passes each datagram on to the
 * player it is for, or to every other one when it is for `BROADCAST_ADDRESS`, with the address it is
 * from in place of the one it was for (the framing in `@games/net`).
 */
import type { MakeRelay } from './relay.ts';

const peers: MakeRelay = (net, send) => {
  const broadcast = net.addressNumber(net.BROADCAST_ADDRESS);
  /** The seats played from, by address, in the order they sat down. */
  const seats = new Map<number, string>();

  /** Someone sat down or left: every player is told who plays now, by address, and who hosts. */
  const changed = () => {
    const [host] = seats.keys();
    const players = [...seats].sort(([a], [b]) => a - b).map(([ip, seat]) => ({ address: net.addressText(ip), seat }));
    for (const ip of seats.keys()) send(ip, net.controlFrame({ type: 'roster', you: net.addressText(ip), host: net.addressText(host), players }));
  };

  return {
    sat(ip, seat) {
      seats.set(ip, seat);
      changed();
    },
    left(ip) {
      if (seats.delete(ip)) changed();
    },
    deliver(ip, framed) {
      const to = net.relayAddress(framed);
      if (to === undefined || !seats.has(ip)) return;
      net.setRelayAddress(framed, ip);
      if (to === broadcast) {
        for (const other of seats.keys()) if (other !== ip) send(other, framed);
      } else if (to !== ip && seats.has(to)) {
        send(to, framed);
      }
    },
  };
};

export default peers;
