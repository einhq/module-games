/**
 * Where hosted games are, and reading and writing them. A game hosted is a folder in its game's
 * servers folder (`gameServers`), `<servers>/<id>`, with its `server.json` (`ServerInfo`) and the
 * socket node its players connect to (`socket`). Every game reaches its servers folder from inside
 * it, `<game>/.servers`, a softlink the service makes to the game's folder in `SERVERS_ROOT`, so the
 * hosted games are kept apart from the game in the archive and still shared with it: a share link to
 * the game reaches their sockets through the link, and reads who plays by its entry on the servers
 * folder, which the service keeps as the game has it. A module's games are those its list command
 * answers. Ids are unique across the modules, so a game is found by its id alone. A module whose
 * service runs its games has a folder of its own in `SERVICES` for as long as the service runs.
 */
import type { Command } from '@ein/client';
import type { GameModule, Seat, ServerInfo } from './api.ts';
import { listGames, readModules } from './catalog.ts';
import { SERVER_ADDRESS, serverPath, serverSocket } from './net.ts';
import { gameName, GAMES_DATA, HOSTED_EACH, HOSTED_MOST, SERVERS_ROOT } from './api.ts';

export { serverPath, serverSocket };

/** Where each module whose games a service runs now has a folder, while the service runs. */
export const SERVICES = `${GAMES_DATA}/services`;

/** A module's folder in `SERVICES`, which is there while the service that runs its games is. */
export const moduleService = (module: string): string => `${SERVICES}/${module}`;

/** The name of a game's servers folder in it: hidden, so a module that reads its game passes over it. */
export const SERVERS_FOLDER = '.servers';

/** A game of a module: where it is, and its servers folder. */
export type GamePlace = { path: string; servers: string };

/** The servers folder of the game at `game`, as it is reached from inside the game. */
export const gameServers = (game: string): string => `${game}/${SERVERS_FOLDER}`;

/** The administrator's uid, whose softlink to a game's servers folder the service makes. */
export const ADMIN_UID = 0;

/** The game at `game`'s own folder in `SERVERS_ROOT`, which its `.servers` leads to; undefined for a path that is no game's. */
export function hostedFolder(game: string): string | undefined {
  const name = gameName(game);
  return name && `${SERVERS_ROOT}/${name}`;
}

/**
 * Whether the game at `game`'s `.servers` is there as the service makes it: the administrator's
 * softlink to the game's own folder. Someone else's lets neither an administrator's write nor a share
 * link's visitor through.
 */
export async function serversLinked(cmd: Command, game: string): Promise<boolean> {
  const link = await cmd.sys.vfs.get(cmd.access, gameServers(game), { readlink: true }).catch(() => undefined);
  return link?.props.softlink !== undefined && link.props.uid === ADMIN_UID && link.props.softlink === hostedFolder(game);
}

/** A hosted game's `server.json`. */
export const serverFile = (servers: string, id: string): string => `${serverPath(servers, id)}/server.json`;

/**
 * A game's stop request: a file `games-stop` makes in its folder. The service, which writes
 * `server.json` whenever who plays changes, never writes it, so a request is never written over.
 */
export const serverStop = (servers: string, id: string): string => `${serverPath(servers, id)}/stop`;

/** `SERVERS_ROOT`'s mode: everyone passes through to a game's servers folder, and only the administrator lists them. */
export const SERVERS_ROOT_MODE = 0o711;

/**
 * A game's servers folder's mode. Sticky and open to its group, every account: anyone of it makes a
 * folder there, and only its owner (or the administrator) removes it. Everyone else is kept out here,
 * for all that is in it: whoever opened a share link reads as everyone else does, and only those the
 * game's own links let in, by the folder's access list, come to its hosted games, which are readable.
 */
export const SERVERS_FOLDER_MODE = 0o1770;

/**
 * Why `user` may not host one more game beside `servers`, the games hosted now, or undefined when
 * they may: at most `HOSTED_EACH` of their own and `HOSTED_MOST` in all, a failed one not counted.
 */
export function hostingRefused(servers: ServerInfo[], user: string): string | undefined {
  const live = servers.filter((server) => server.state !== 'failed');
  if (live.length >= HOSTED_MOST) return `${live.length} games are hosted here already, the most there may be at once; games-stop stops one`;
  const own = live.filter((server) => server.startedBy === user);
  if (own.length >= HOSTED_EACH) {
    return `you host ${own.length} games already (${own.map((server) => server.id).join(', ')}), the most one person may at once; games-stop stops one`;
  }
  return undefined;
}

/** What a new id is made of: letters and digits that are not read for one another. */
const ID_LETTERS = 'abcdefghijkmnpqrstuvwxyz23456789';

/** The file at `path`, as text. */
async function readText(cmd: Command, path: string): Promise<string> {
  const handle = await cmd.sys.vfs.open(cmd.access, path, { mode: 'r' });
  try {
    return await new Response(handle.readable).text();
  } finally {
    await handle.close();
  }
}

/** The names of the folders in `path`, none when it is not there or the caller may not list it. */
async function foldersIn(cmd: Command, path: string): Promise<string[]> {
  const children = await cmd.sys.vfs.children(cmd.access, path).catch(() => []);
  return children.filter((child) => child.node.type === 'directory').map((child) => child.name);
}

/** The games of `module` that can be hosted, as its list command answers them, run after `setup` (`moduleGames`), with their servers folders. */
export async function gamePlaces(cmd: Command, module: GameModule, setup = ''): Promise<GamePlace[]> {
  return (await listGames(cmd, module, [], setup))
    .filter((game) => game.state === 'installed' && game.hostable && game.path)
    .map((game) => ({ path: game.path!, servers: gameServers(game.path!) }))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

/**
 * A hosted game's `server.json`, in the servers folder `servers`, or undefined when it is not there
 * or cannot be read, as before it is first written.
 */
export async function readServer(cmd: Command, servers: string, id: string): Promise<ServerInfo | undefined> {
  try {
    return JSON.parse(await readText(cmd, serverFile(servers, id))) as ServerInfo;
  } catch {
    return undefined;
  }
}

/**
 * Write a hosted game's `server.json`, made when it is not there yet; its folder must be. It is in the
 * servers folder `servers`: reached from inside the game (`info.servers`), or the folder in `SERVERS_ROOT` itself.
 */
export async function writeServer(cmd: Command, info: ServerInfo, servers = info.servers): Promise<void> {
  const vfs = cmd.sys.vfs;
  // Its writer's, whose it would not be in a game that is a file: what is made under a file is the file's owner's.
  const props = { tier: 'db' as const, mode: 0o644, uid: cmd.access.uid };
  await vfs.ensure(cmd.access, 'file', serverPath(servers, info.id), 'server.json', { props, attrs: { mimetype: 'application/json' } });
  await vfs.rewrite(cmd.access, serverFile(servers, info.id), () => `${JSON.stringify(info, null, 2)}\n`);
}

/** The modules whose games a service runs now: those with a folder in `SERVICES`. */
export async function serviceModules(cmd: Command): Promise<string[]> {
  return (await foldersIn(cmd, SERVICES)).sort();
}

/** Which games to look in: the game at `game` alone, or every game of `module` or of every module a service runs. */
type Where = { module?: string; game?: string };

/** The servers folders of the games to look for hosted games in. */
async function serversFolders(cmd: Command, { module, game }: Where): Promise<string[]> {
  if (game !== undefined) return [gameServers(game)];
  const running = new Set(await serviceModules(cmd));
  const modules = (await readModules(cmd)).modules.filter((found) => running.has(found.name) && (module === undefined || found.name === module));
  // A module whose list fails has no games to look in.
  return (await Promise.all(modules.map((found) => gamePlaces(cmd, found).catch(() => [])))).flat().map((place) => place.servers);
}

/**
 * The games hosted, by when they were hosted: of the game at `game` alone, which is all a share
 * link's visitor reads, else of `module`'s games or of every module's.
 */
export async function listServers(cmd: Command, where: Where = {}): Promise<ServerInfo[]> {
  const folders = await serversFolders(cmd, where);
  const found = await Promise.all(folders.map(async (servers) => await Promise.all((await foldersIn(cmd, servers)).map((id) => readServer(cmd, servers, id)))));
  return found.flat().filter((info): info is ServerInfo => !!info).sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
}

/** The servers folder that holds a game `id`, whether or not its `server.json` reads yet. */
async function serversOfId(cmd: Command, id: string, where: Where = {}): Promise<string | undefined> {
  for (const servers of await serversFolders(cmd, where)) {
    if (await cmd.sys.vfs.exists(cmd.access, serverPath(servers, id)).catch(() => false)) return servers;
  }
  return undefined;
}

/** The hosted game `id`, in whichever game's servers folder it is: the game at `game`'s alone, when given. */
export async function findServer(cmd: Command, id: string, game?: string): Promise<ServerInfo | undefined> {
  if (!validId(id)) return undefined;
  const found = await serversOfId(cmd, id, game === undefined ? {} : { game });
  return found === undefined ? undefined : await readServer(cmd, found, id);
}

/** Whether `id` could be a hosted game's: a folder's name, not a path. */
const validId = (id: string): boolean => id.length > 0 && !id.includes('/') && id !== '.' && id !== '..';

/** A new id, four letters and digits, that no module's hosted game has; `random` gives `count` bytes to make it of, `crypto`'s when not given. */
export async function newId(cmd: Command, random: (count: number) => Uint8Array = (count) => crypto.getRandomValues(new Uint8Array(count))): Promise<string> {
  for (;;) {
    const id = Array.from(random(4), (byte) => ID_LETTERS[byte % ID_LETTERS.length]).join('');
    if ((await serversOfId(cmd, id)) === undefined) return id;
  }
}

/** The way into the running game `info`: its socket, and the address a player's engine connects to. */
export const seatOf = (info: ServerInfo): Seat => ({
  server: info.id,
  module: info.module,
  game: info.game,
  title: info.title,
  ...(info.family ? { family: info.family } : {}),
  map: info.map,
  socket: serverSocket(info.servers, info.id),
  address: SERVER_ADDRESS,
});

/** Wait until `done` says yes, asking every `everyMs`, for at most `forMs`; answers whether it did. */
export async function waitFor(done: () => Promise<boolean>, forMs: number, everyMs = 250): Promise<boolean> {
  const until = Date.now() + forMs;
  for (;;) {
    if (await done()) return true;
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}

/** The error's message, for a line on stderr. */
export const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
