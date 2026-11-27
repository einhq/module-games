/**
 * Playing together, as a game's page does it: hosting a game, joining one here, inviting a guest
 * from another EiN and accepting such an invitation, stopping a game, and the link a joined game is
 * played over, for either transport.
 */
import { fetchInvitation, NODE_SOCKET_CLOSE, type NodeSocketMode, openNodeSocket, shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import type { Invite, Seat, ServerInfo } from '@games/api';
import { addressNumber, Network, RelayNetwork, SERVER_ADDRESS, unframe } from '@games/net';

/** The games people host here, as `games-servers` lists them. */
export const SERVERS_COMMAND = 'games-servers';

/** How long a relayed game's player waits for the relay to seat them. */
const SEAT_MS = 15_000;

/** Host `module`'s `game` on `map` for `maxPlayers` in `mode` (`games-host`), which answers once it runs. */
export async function hostServer(module: string, game: string, map: string, maxPlayers: number, mode: string): Promise<ServerInfo> {
  return await execCommand<ServerInfo>(`games-host ${shq(module)} ${shq(game)} ${shq(map)} --max ${maxPlayers} --mode ${shq(mode)}`);
}

/** The way into the hosted game `id` (`games-join`). */
export async function joinServer(id: string): Promise<Seat> {
  return await execCommand<Seat>(`games-join ${shq(id)}`);
}

/** Invite a guest from another EiN into the hosted game `id` (`games-invite`): the link, made whole with this EiN's origin. */
export async function inviteToServer(id: string): Promise<Invite> {
  const invite = await execCommand<Invite>(`games-invite ${shq(id)}`);
  return { ...invite, link: new URL(invite.link, globalThis.location.origin).href };
}

/** Stop the hosted game `id` (`games-stop`), which drops everyone in it. */
export async function stopServer(id: string): Promise<void> {
  await execCommand(`games-stop ${shq(id)}`);
}

/** What an invitation's link says of its game after `#`: `<module>:<family>:<game>:<map>`, as `games-invite` writes it. */
export type InvitedGame = { module: string; family?: string; game: string; map: string };

/** The game an invitation's link names, when it names one. */
export function invitedGame(link: string): InvitedGame | undefined {
  const at = link.indexOf('#');
  if (at < 0) return undefined;
  const parts = link.slice(at + 1).trim().split(':');
  if (parts.length !== 4) return undefined;
  let module: string, family: string, game: string, map: string;
  try {
    [module, family, game, map] = parts.map(decodeURIComponent);
  } catch {
    return undefined;
  }
  if (!module || !game || !map) return undefined;
  return { module, ...(family ? { family } : {}), game, map };
}

/** Whether an invitation's `link` still connects to a game; the EiN it is from, by its host. Throws why not. */
export async function checkInvitation(link: string): Promise<string> {
  const invitation = await fetchInvitation(link);
  if (!invitation.nodes.some((node) => node.mode === 'rw')) throw new Error('The invitation does not connect to a game.');
  return new URL(invitation.origin).host;
}

/** Opens a socket on a node: `openNodeSocket` on this instance's own. */
type OpenSocket = (path: string, mode: NodeSocketMode) => WebSocket;

/** A game joined, here or with an invitation on another EiN, and how its socket is opened. */
export type Joined = { seat: Seat; open?: OpenSocket };

/**
 * The game an invitation's `link` connects to on the EiN it is from, played with this EiN's game
 * `invited` names, and how its socket is opened there: with the invitation's token, from this page.
 */
export async function acceptInvitation(link: string, invited: InvitedGame): Promise<Joined> {
  const invitation = await fetchInvitation(link);
  const socket = invitation.nodes.find((node) => node.mode === 'rw');
  if (!socket) throw new Error('the invitation does not connect to a game');
  const server = /\/servers\/[^/]+\/([^/]+)\/socket$/.exec(socket.path)?.[1] ?? new URL(invitation.origin).host;
  return {
    seat: {
      server,
      module: invited.module,
      game: invited.game,
      title: invited.game,
      ...(invited.family ? { family: invited.family } : {}),
      map: invited.map,
      socket: socket.path,
      address: SERVER_ADDRESS,
    },
    open: (path, mode) => openNodeSocket(path, mode, { origin: invitation.origin, invite: invitation.token }),
  };
}

/**
 * A connection to a hosted game held open: the network the game plays on, whose datagrams go both
 * ways over it, a `RelayNetwork` for a relayed game. `ended` settles with why when it closes, which
 * the game's stopping does too; `close` lets go of it.
 */
export type Link = { network: Network; ended: Promise<string>; close(): void };

/** Wait until `socket` is open; rejects with why when it closes first. */
function opened(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener('close', (event) => reject(new Error(closedWhy(event, 'the game is not running'))), { once: true });
  });
}

/** Why a link closed, by its close code; `unavailable` says what nobody listening means. */
function closedWhy(event: CloseEvent, unavailable: string): string {
  if (event.code === NODE_SOCKET_CLOSE.unavailable) return unavailable;
  if (event.code === NODE_SOCKET_CLOSE.ended) return 'the game stopped';
  if (event.code === NODE_SOCKET_CLOSE.gone) return 'its invitation ran out';
  return event.reason || `the connection to the game closed (${event.code})`;
}

/**
 * Connect to `seat`'s socket over a WebSocket, as the network the game plays on. A game played
 * against a server (`server`) sends every datagram to it, whatever address it is for, since the link
 * reaches only it. A relayed game (`relay`) sends each to the player it is for, and the link is
 * answered once the relay has seated the player, so the network knows its own address and who plays.
 */
export async function openLink(seat: Seat, transport: 'server' | 'relay', open: OpenSocket = openNodeSocket): Promise<Link> {
  const socket = open(seat.socket, 'rw');
  await opened(socket);
  const send = (framed: Uint8Array) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(framed as Uint8Array<ArrayBuffer>);
  };
  const ended = new Promise<string>((resolve) => socket.addEventListener('close', (event) => resolve(closedWhy(event, 'the game stopped')), { once: true }));
  if (transport === 'server') {
    const network = new Network(() => send);
    const server = addressNumber(SERVER_ADDRESS);
    socket.addEventListener('message', (event) => {
      const datagram = unframe(new Uint8Array(event.data as ArrayBuffer));
      if (datagram) network.deliver(server, datagram);
    });
    return { network, ended, close: () => socket.close() };
  }
  const network = new RelayNetwork(send);
  socket.addEventListener('message', (event) => network.receive(new Uint8Array(event.data as ArrayBuffer)));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      network.seated,
      ended.then((why) => Promise.reject(new Error(why))),
      new Promise((_, reject) => timer = setTimeout(() => reject(new Error('the relay did not seat this player')), SEAT_MS)),
    ]);
  } catch (error) {
    socket.close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return { network, ended, close: () => socket.close() };
}
