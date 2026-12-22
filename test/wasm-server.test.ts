/**
 * A hosted game's server built with Emscripten runs in a worker of its own: it is given its files
 * at their paths and its command line, says it runs and who plays, hears a player leave, talks with
 * each player over a port of theirs without EiN's own thread, is given files as it runs, and a server that quits as it starts is a start that failed.
 */
import { assert, assertEquals, assertRejects } from '@std/assert';
import type { ServerIo } from '../lib/host.ts';
import { addressNumber, frame, unframe } from '../lib/net.ts';
import { startWasmServer } from '../lib/wasm-server.ts';
import { fakeCommand, householdVfs, installWorkers, put } from './fake-command.ts';

/**
 * A stand-in for a server's Emscripten glue: it takes the wasm as the glue does, writes its files
 * into a file system of its own, and says in its status the command line it was started with, the
 * files it was given and the players who left. It answers each datagram to port 27960 with the same
 * bytes, to whoever sent it. Started with `quit`, it exits as it starts.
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
    _ein_tick() {
      options.einNet.open(27960);
      for (let got = options.einNet.recv(27960); got; got = options.einNet.recv(27960)) options.einNet.send(27960, got.ip, got.port, got.data);
    },
    _ein_status: () => strings.push(JSON.stringify({ map: args.join(' '), players: [{ name: files.join(','), address: left.join(',') }] })) - 1,
    _ein_left: (ip) => left.push(ip),
  };
  return module;
}
`;

/** An empty WebAssembly module: the smallest the glue's `instantiateWasm` takes. */
const WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

/** The games module's server kit and a module's stand-in server, where `startWasmServer` reads them. */
async function installed() {
  const { vfs, dispose } = await householdVfs();
  await installWorkers(vfs);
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
    game.left(42);
    await said.promise;
    assertEquals(statuses.at(-1), 'rover-server +map arena3 | /base/pak0.pak:3 42');
  } finally {
    game.stop();
    await dispose();
  }
});

Deno.test("a player's datagrams go to the server and back over their port while EiN's thread is held, and stop as they leave", async () => {
  const { cmd, dispose } = await installed();
  const io: ServerIo = { send() {}, log() {}, status() {}, ended() {} };
  const game = await startWasmServer(cmd, server(['rover-server']), io);
  // A page in a worker of its own: it sends a datagram as each answer comes and says how long the answers took.
  const page = new Worker(
    URL.createObjectURL(
      new Blob([`onmessage = ({ data: { port, framed } }) => {
        const waits = [];
        let sent = 0;
        port.onmessage = ({ data }) => { waits.push(performance.now() - sent); if (waits.length === 20) postMessage({ waits, last: data }); else ask(); };
        const ask = () => { sent = performance.now(); port.postMessage(framed); };
        ask();
        postMessage('asked');
      };`]),
    ),
    { type: 'module' },
  );
  try {
    const [anna, bo] = [addressNumber('10.66.0.2'), addressNumber('10.66.0.3')];
    const [hers, his] = [new MessageChannel(), new MessageChannel()];
    game.carry(anna, hers.port2);
    game.carry(bo, his.port2);
    const heard: Uint8Array[] = [];
    his.port1.onmessage = ({ data }) => heard.push(data);

    const asked = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<{ waits: number[]; last: Uint8Array }>();
    page.onmessage = ({ data }) => data === 'asked' ? asked.resolve() : answered.resolve(data);
    page.postMessage({ port: hers.port1, framed: frame(50000, 27960, new Uint8Array([1, 2])) }, [hers.port1]);
    await asked.promise;
    for (const until = performance.now() + 1000; performance.now() < until;);
    const { waits, last } = await answered.promise;
    assert(Math.max(...waits) < 500, `an answer took ${Math.max(...waits)} ms`);
    assertEquals(unframe(last), { from: 27960, to: 50000, data: new Uint8Array([1, 2]) });
    assertEquals(heard, [], "nobody hears another player's");

    game.left(bo);
    his.port1.postMessage(frame(50000, 27960, new Uint8Array([3])));
    await new Promise((resolve) => setTimeout(resolve, 100));
    assertEquals(heard, []);
    his.port1.close();
  } finally {
    page.terminate();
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
