/**
 * The worker a relayed game is passed on in (`relay.ts`): started with the network (`net.ts`) and
 * the relay's code as URLs it imports, then given each player's port as they sit down. What a player
 * sends is handed to the relay as it comes, and what the relay sends goes down the port of the
 * player it is for. It imports nothing of the module's itself, so it runs as it is.
 */
import { receiveMessageOnPort } from 'node:worker_threads';
import type { FromRelay, MakeRelay, RelayNet, ToRelay } from './relay.ts';

type Scope = { onmessage: ((event: MessageEvent<ToRelay>) => void) | null; postMessage(message: FromRelay): void };
const scope = globalThis as unknown as Scope;

/** Each player's port, by their address. */
const ports = new Map<number, MessagePort>();
let relay: ReturnType<MakeRelay> | undefined;

async function start(net: string, code: string) {
  const [network, { default: make }] = await Promise.all([import(net) as Promise<RelayNet>, import(code) as Promise<{ default: MakeRelay }>]);
  relay = make(network, (ip, framed) => ports.get(ip)?.postMessage(framed));
  scope.postMessage({ type: 'started' });
}

/** The player at `ip` left: what they sent before that is passed on first. */
function left(ip: number) {
  const port = ports.get(ip);
  if (!port) return;
  for (let next = receiveMessageOnPort(port as never); next; next = receiveMessageOnPort(port as never)) relay?.deliver(ip, next.message as Uint8Array);
  port.close();
  ports.delete(ip);
  relay?.left?.(ip);
}

scope.onmessage = ({ data: message }) => {
  if (message.type === 'start') {
    // A relay that does not load fails the worker, which the service hears.
    void start(message.net, message.code);
  } else if (message.type === 'left') {
    left(message.ip);
  } else {
    const { ip, seat, port } = message;
    ports.set(ip, port);
    relay?.sat?.(ip, seat);
    port.onmessage = ({ data }: MessageEvent<Uint8Array>) => relay?.deliver(ip, data);
  }
};
