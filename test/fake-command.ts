/**
 * A command on an in-memory VFS, for testing what runs as one without a shell: the services and the
 * games' servers folders. Its `execute` runs the lines they run: `mkdir -p` and `rm -r` of a quoted
 * path, and a game module's list command, after `SHELL_SETUP` or alone, which answers the games
 * `gameModule` and `addGame` made, or with a quoted path the one there.
 */
import type { Access, Command } from '@ein/client';
import { ADMIN_ACCESS, createTestVfs, type NodeVFS } from '@ein/testing';
import { GAME_TYPE, gamePath, GAMES_ROOT } from '@games/api';
import { SHELL_SETUP } from '@games/host';

export type FakeCommand = Command & { lines: string[]; scripts: string[] };

/** The games of each game module made on a VFS, by the module's name: their paths, in the order they were made. */
const listed = new WeakMap<NodeVFS, Map<string, string[]>>();

/** What `module`'s list command answers on `vfs`: each of its games, installed and hostable, at its path. */
const listOf = (vfs: NodeVFS, module: string) =>
  (listed.get(vfs)?.get(module) ?? []).map((path) => ({ id: path.slice(path.lastIndexOf('/') + 1), title: path, state: 'installed', path, maps: ['start'], hostable: true }));

/** Anna and Bo, two members, and the access each acts with. */
export const ANNA: Access = { uid: 2001, gid: 100, gids: [100] };
export const BO: Access = { uid: 2002, gid: 100, gids: [100] };

/** A command `name` acting with `access` on `vfs`, as `user`; what it writes is kept in `lines`, what it runs in `scripts`. */
export function fakeCommand(vfs: NodeVFS, access: Access = ADMIN_ACCESS, name = 'games-relay', user = 'admin'): FakeCommand {
  const lines: string[] = [];
  const scripts: string[] = [];
  const execute = async (line: string) => {
    scripts.push(line);
    const script = line.startsWith(SHELL_SETUP) ? line.slice(SHELL_SETUP.length) : line;
    const list = /^JSON_OUTPUT=1 (\S+)-games(?: '([^']*)')?$/.exec(script);
    if (list) return { code: 0, stdout: JSON.stringify(listOf(vfs, list[1]).filter((game) => list[2] === undefined || game.path === list[2])), stderr: '' };
    const match = /^(mkdir -p|rm -r) '([^']*)'$/.exec(script);
    if (!match) return { code: 1, stdout: '', stderr: `not faked: ${script}` };
    try {
      if (match[1] === 'mkdir -p') {
        let parent = '/';
        for (const part of match[2].split('/').filter(Boolean)) {
          await vfs.ensure(access, 'directory', parent, part, { props: { mode: 0o755 } });
          parent = `${parent === '/' ? '' : parent}/${part}`;
        }
      } else {
        const path = match[2];
        await vfs.unlink(access, path, path.slice(0, path.lastIndexOf('/')) || '/', { recursive: true });
      }
      return { code: 0, stdout: '', stderr: '' };
    } catch (error) {
      return { code: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) };
    }
  };
  return {
    sys: { vfs },
    access,
    name,
    args: [],
    env: { USER: user },
    json: false,
    lines,
    scripts,
    execute,
    writeLn: (line: string) => Promise.resolve(void lines.push(line)),
    writeError: (line: string) => Promise.resolve(void lines.push(line)),
  } as unknown as FakeCommand;
}

/** Put `data` in the file at `path` on `vfs`, making its folder. */
export async function put(vfs: NodeVFS, path: string, data: Uint8Array): Promise<void> {
  const folder = path.slice(0, path.lastIndexOf('/'));
  await fakeCommand(vfs).execute(`mkdir -p '${folder}'`);
  await vfs.ensure(ADMIN_ACCESS, 'file', folder, path.slice(folder.length + 1), { props: { mode: 0o644 } });
  const handle = await vfs.open(ADMIN_ACCESS, path, { mode: 'w' });
  try {
    await handle.write(data);
  } finally {
    await handle.close();
  }
}

/** The games module's code its workers run, where they are started from. */
export async function installWorkers(vfs: NodeVFS): Promise<void> {
  for (const name of ['net.ts', 'peers.ts', 'relay-worker.ts', 'wasm-server-worker.ts']) {
    await put(vfs, `/usr/modules/games/lib/${name}`, await Deno.readFile(new URL(`../lib/${name}`, import.meta.url)));
  }
}

/** An in-memory VFS with Anna and Bo's accounts in `/etc/users`. */
export async function householdVfs(): Promise<{ vfs: NodeVFS; dispose(): Promise<void> }> {
  const { vfs, dispose } = await createTestVfs();
  await fakeCommand(vfs).execute(`mkdir -p '/etc/users'`);
  await vfs.create(ADMIN_ACCESS, 'directory', '/etc/users', 'anna', { attrs: { uid: ANNA.uid } });
  await vfs.create(ADMIN_ACCESS, 'directory', '/etc/users', 'bo', { attrs: { uid: BO.uid } });
  return { vfs, dispose };
}

/**
 * A game module `module` on `vfs`: its drop-in in `/etc/games.d`, and a game of it in
 * `/archive/games` for each of `games`, which its list command answers. Answers where the games are.
 */
export async function gameModule(vfs: NodeVFS, module: string, games = ['demo']): Promise<string> {
  const admin = fakeCommand(vfs);
  await admin.execute(`mkdir -p '/etc/games.d/${module}'`);
  await vfs.ensure(ADMIN_ACCESS, 'file', `/etc/games.d/${module}`, 'games.json', { props: { tier: 'db', mode: 0o644 } });
  const handle = await vfs.open(ADMIN_ACCESS, `/etc/games.d/${module}/games.json`, { mode: 'w' });
  try {
    await handle.write(new TextEncoder().encode(JSON.stringify({ title: module, route: `/games/${module}`, list: `${module}-games` })));
  } finally {
    await handle.close();
  }
  await admin.execute(`mkdir -p '${GAMES_ROOT}'`);
  // Everyone with an account is in the group of the games, as in an EiN that has booted.
  await vfs.update(ADMIN_ACCESS, GAMES_ROOT, { props: { gid: ANNA.gid, mode: 0o1771 } });
  for (const game of games) {
    await vfs.ensure(ADMIN_ACCESS, GAME_TYPE, GAMES_ROOT, game, { attrs: { module }, props: { mode: 0o775 } });
    addGame(vfs, module, gamePath(game));
  }
  return GAMES_ROOT;
}

/** `module`'s list command answers the game at `path` too, from now on. */
export function addGame(vfs: NodeVFS, module: string, path: string): void {
  const modules = listed.get(vfs) ?? new Map<string, string[]>();
  listed.set(vfs, modules);
  modules.set(module, [...modules.get(module) ?? [], path]);
}

/** Milliseconds EiN's thread is held at most, for answers that never need it. */
const HOLD_MS = 20_000;

/** Holds this thread until `done` is set from another, and says whether it was. */
export const heldUntil = (done: Int32Array): boolean => {
  for (const until = performance.now() + HOLD_MS; performance.now() < until;) if (Atomics.load(done, 0)) return true;
  return false;
};
