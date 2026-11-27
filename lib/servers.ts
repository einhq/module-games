/**
 * Where hosted games are, and reading and writing them: a folder for each game module that plays
 * together, `SERVERS/<module>`, made by the service that runs its games, and in it a folder for each
 * game hosted, by its id, with its `server.json` (`ServerInfo`) and the socket node its players
 * connect to (`socket`). Ids are unique across the modules, so a game is found by its id alone.
 */
import type { Command } from '@ein/client';
import type { Seat, ServerInfo } from './api.ts';
import { SERVER_ADDRESS } from './net.ts';

/** The games module's folder in the household's shared home. */
const GAMES_FOLDER = '/groups/users/games';

/** Where hosted games are: a folder for each module whose games a service runs. */
export const SERVERS = `${GAMES_FOLDER}/servers`;

/** A module's servers folder, which is there while the service that runs its games is. */
export const moduleServers = (module: string): string => `${SERVERS}/${module}`;

/** A hosted game's folder. */
export const serverPath = (module: string, id: string): string => `${moduleServers(module)}/${id}`;

/** A hosted game's `server.json`. */
export const serverFile = (module: string, id: string): string => `${serverPath(module, id)}/server.json`;

/** A hosted game's socket node, which the service running it listens on and each player connects to. */
export const serverSocket = (module: string, id: string): string => `${serverPath(module, id)}/socket`;

/**
 * A game's stop request: a file `games-stop` makes in its folder. The service, which writes
 * `server.json` whenever who plays changes, never writes it, so a request is never written over.
 */
export const serverStop = (module: string, id: string): string => `${serverPath(module, id)}/stop`;

/** Sticky and open to every account, as `/tmp` is: anyone makes a folder in it, and only its owner (or the administrator) removes it. */
export const SHARED_FOLDER_MODE = 0o1777;

/** How long a reader waits before it reads a `server.json` again that it caught while it was written. */
const REREAD_MS = 150;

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

/** The names of the folders in `path`, none when it is not there. */
async function foldersIn(cmd: Command, path: string): Promise<string[]> {
  const children = await cmd.sys.vfs.children(cmd.access, path).catch(() => []);
  return children.filter((child) => child.node.type === 'directory').map((child) => child.name);
}

/**
 * A hosted game's `server.json`, or undefined when it is not there or cannot be read. Writing it
 * empties it first, so one read empty or cut short is read once more a moment later.
 */
export async function readServer(cmd: Command, module: string, id: string): Promise<ServerInfo | undefined> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, REREAD_MS));
    try {
      return JSON.parse(await readText(cmd, serverFile(module, id))) as ServerInfo;
    } catch {
      if (!(await cmd.sys.vfs.exists(cmd.access, serverFile(module, id)).catch(() => false))) return undefined;
    }
  }
  return undefined;
}

/** Write a hosted game's `server.json`, made when it is not there yet; its folder must be. */
export async function writeServer(cmd: Command, info: ServerInfo): Promise<void> {
  const vfs = cmd.sys.vfs;
  await vfs.ensure(cmd.access, 'file', serverPath(info.module, info.id), 'server.json', { props: { tier: 'db', mode: 0o644 }, attrs: { mimetype: 'application/json' } });
  const handle = await vfs.open(cmd.access, serverFile(info.module, info.id), { mode: 'w' });
  try {
    await handle.write(new TextEncoder().encode(JSON.stringify(info, null, 2) + '\n'));
  } finally {
    await handle.close();
  }
}

/** The modules whose games a service runs now: those with a servers folder. */
export async function serverModules(cmd: Command): Promise<string[]> {
  return (await foldersIn(cmd, SERVERS)).sort();
}

/** The games hosted, of `module` or of every module, by when they were hosted. */
export async function listServers(cmd: Command, module?: string): Promise<ServerInfo[]> {
  const modules = module === undefined ? await serverModules(cmd) : [module];
  const found = await Promise.all(modules.map(async (name) => await Promise.all((await foldersIn(cmd, moduleServers(name))).map((id) => readServer(cmd, name, id)))));
  return found.flat().filter((info): info is ServerInfo => !!info).sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
}

/** The module whose servers folder holds a game `id`, whether or not its `server.json` reads yet. */
async function moduleOf(cmd: Command, id: string): Promise<string | undefined> {
  for (const module of await serverModules(cmd)) {
    if (await cmd.sys.vfs.exists(cmd.access, serverPath(module, id)).catch(() => false)) return module;
  }
  return undefined;
}

/** The hosted game `id`, in whichever module's servers folder it is. */
export async function findServer(cmd: Command, id: string): Promise<ServerInfo | undefined> {
  if (!validId(id)) return undefined;
  const module = await moduleOf(cmd, id);
  return module === undefined ? undefined : await readServer(cmd, module, id);
}

/** Whether `id` could be a hosted game's: a folder's name, not a path. */
const validId = (id: string): boolean => id.length > 0 && !id.includes('/') && id !== '.' && id !== '..';

/** A new id, four letters and digits, that no module's hosted game has; `random` gives `count` bytes to make it of, `crypto`'s when not given. */
export async function newId(cmd: Command, random: (count: number) => Uint8Array = (count) => crypto.getRandomValues(new Uint8Array(count))): Promise<string> {
  for (;;) {
    const id = Array.from(random(4), (byte) => ID_LETTERS[byte % ID_LETTERS.length]).join('');
    if ((await moduleOf(cmd, id)) === undefined) return id;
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
  socket: serverSocket(info.module, info.id),
  address: SERVER_ADDRESS,
});

/**
 * What an invitation's link says after `#` of the game it is into: `<module>:<family>:<game>:<map>`,
 * each part URI-encoded, the family empty when the game has none.
 */
export const inviteFragment = (info: Pick<ServerInfo, 'module' | 'family' | 'game' | 'map'>): string =>
  [info.module, info.family ?? '', info.game, info.map].map(encodeURIComponent).join(':');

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
