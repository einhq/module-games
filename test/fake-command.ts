/**
 * A command on an in-memory VFS, for testing what runs as one without a shell: the services and the
 * servers folder. Its `execute` runs the two lines they run, `mkdir -p` and `rm -r` of a quoted path.
 */
import type { Access, Command } from '@ein/client';
import { ADMIN_ACCESS, createTestVfs, type NodeVFS } from '@ein/testing';

export type FakeCommand = Command & { lines: string[] };

/** Anna and Bo, two members, and the access each acts with. */
export const ANNA: Access = { uid: 2001, gid: 100, gids: [100] };
export const BO: Access = { uid: 2002, gid: 100, gids: [100] };

/** A command `name` acting with `access` on `vfs`, as `user`; what it writes is kept in `lines`. */
export function fakeCommand(vfs: NodeVFS, access: Access = ADMIN_ACCESS, name = 'games-relay', user = 'admin'): FakeCommand {
  const lines: string[] = [];
  const execute = async (script: string) => {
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
    execute,
    writeLn: (line: string) => Promise.resolve(void lines.push(line)),
    writeError: (line: string) => Promise.resolve(void lines.push(line)),
  } as unknown as FakeCommand;
}

/** An in-memory VFS with Anna and Bo's accounts in `/etc/users`. */
export async function householdVfs(): Promise<{ vfs: NodeVFS; dispose(): Promise<void> }> {
  const { vfs, dispose } = await createTestVfs();
  await fakeCommand(vfs).execute(`mkdir -p '/etc/users'`);
  await vfs.create(ADMIN_ACCESS, 'directory', '/etc/users', 'anna', { attrs: { uid: ANNA.uid } });
  await vfs.create(ADMIN_ACCESS, 'directory', '/etc/users', 'bo', { attrs: { uid: BO.uid } });
  return { vfs, dispose };
}
