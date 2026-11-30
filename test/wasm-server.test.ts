/**
 * A hosted game's server built with Emscripten runs in a worker of its own: it is given its files
 * at their paths and its command line, says it runs and who plays, hears a player leave, is given
 * files as it runs, and a server that quits as it starts is a start that failed.
 */
import { assertEquals, assertRejects } from '@std/assert';
import { ADMIN_ACCESS, type NodeVFS } from '@ein/testing';
import type { ServerIo } from '../lib/host.ts';
import { startWasmServer } from '../lib/wasm-server.ts';
import { fakeCommand, householdVfs } from './fake-command.ts';

/**
 * A stand-in for a server's Emscripten glue: it takes the wasm as the glue does, writes its files
 * into a file system of its own, and says in its status the command line it was started with, the
 * files it was given and the players who left. Started with `quit`, it exits as it starts.
 */
const GLUE = `
export default async function create(options) {
  await new Promise((done) => options.instantiateWasm({}, done));
  const strings = [];
  const files = [];
  const left = [];
  let args = [];
  const module = {
    HEAPU32: new Uint32Array(64),
    FS: { mkdirTree() {}, writeFile(path, data) { files.push(path + ':' + data.length); } },
    stringToNewUTF8: (text) => strings.push(text) - 1,
    UTF8ToString: (at) => strings[at],
    _malloc: () => 0,
    _ein_start(argc, argv) {
      args = [...module.HEAPU32.slice(argv >> 2, (argv >> 2) + argc)].map((at) => strings[at]);
      if (args.includes('quit')) throw { name: 'ExitStatus', status: 0 };
    },
    _ein_tick() {},
    _ein_status: () => strings.push(JSON.stringify({ map: args.join(' '), players: [{ name: files.join(','), address: left.join(',') }] })) - 1,
    _ein_left: (ip) => left.push(ip),
  };
  return module;
}
`;

/** An empty WebAssembly module: the smallest the glue's `instantiateWasm` takes. */
const WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

async function put(vfs: NodeVFS, path: string, data: Uint8Array) {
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

/** The games module's server kit and a module's stand-in server, where `startWasmServer` reads them. */
async function installed() {
  const { vfs, dispose } = await householdVfs();
  for (const name of ['net.ts', 'wasm-server-worker.ts']) {
    await put(vfs, `/usr/modules/games/lib/${name}`, await Deno.readFile(new URL(`../lib/${name}`, import.meta.url)));
  }
  await put(vfs, '/usr/modules/rover/assets/rover-server.js', new TextEncoder().encode(GLUE));
  await put(vfs, '/usr/modules/rover/assets/rover-server.wasm', WASM);
  return { cmd: fakeCommand(vfs), dispose };
}

const server = (args: string[]) => ({
  glue: '/usr/modules/rover/assets/rover-server.js',
  wasm: '/usr/modules/rover/assets/rover-server.wasm',
  args,
  files: [{ path: '/base/pak0.pak', data: new Uint8Array(3) }],
});

Deno.test('a server is started with its files and its command line, says who plays, and hears a player leave', async () => {
  const { cmd, dispose } = await installed();
  const statuses: string[] = [];
  const said = Promise.withResolvers<void>();
  const io: ServerIo = {
    send() {},
    log() {},
    status(map, players) {
      statuses.push(`${map} | ${players.map((player) => `${player.name} ${player.address}`).join(';')}`);
      if (players[0]?.address) said.resolve();
    },
    ended() {},
  };
  const game = await startWasmServer(cmd, server(['rover-server', '+map', 'arena3']), io);
  try {
    game.left?.(42);
    await said.promise;
    assertEquals(statuses.at(-1), 'rover-server +map arena3 | /base/pak0.pak:3 42');
  } finally {
    game.stop();
    await dispose();
  }
});

Deno.test('a running server is given a file at its path', async () => {
  const { cmd, dispose } = await installed();
  const statuses: string[] = [];
  const said = Promise.withResolvers<void>();
  const io: ServerIo = {
    send() {},
    log() {},
    status(_map, players) {
      statuses.push(players[0].name);
      if (players[0].name.includes('/base/maps/arena3.aas')) said.resolve();
    },
    ended() {},
  };
  const game = await startWasmServer(cmd, server(['rover-server', '+map', 'arena3']), io);
  try {
    game.write('/base/maps/arena3.aas', new Uint8Array(5));
    await said.promise;
    assertEquals(statuses.at(-1), '/base/pak0.pak:3,/base/maps/arena3.aas:5');
  } finally {
    game.stop();
    await dispose();
  }
});

Deno.test('a server that quits as it starts is a start that failed', async () => {
  const { cmd, dispose } = await installed();
  const io: ServerIo = { send() {}, log() {}, status() {}, ended() {} };
  try {
    await assertRejects(() => startWasmServer(cmd, server(['quit']), io), Error, 'the server quit as it started');
  } finally {
    await dispose();
  }
});
