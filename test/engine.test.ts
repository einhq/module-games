/**
 * The engine-worker kit without a browser: the sound's timing and queue, which written files are
 * handed over and by what name, the worker's message loop around an engine, and the page's side of
 * it, each driven through a stand-in for the other end; and a lazily read file's pieces.
 */
import { assert, assertEquals, assertFalse, assertRejects, assertThrows } from '@std/assert';
import type { GameLobby, RunningGame, Sound } from '../ui/adapter.ts';
import { type EmscriptenFS, fetchAhead, lazyFile } from '../ui/engine/emscripten.ts';
import { ChangedFiles, keptPath } from '../ui/engine/files.ts';
import type { FromEngine, ToEngine } from '../ui/engine/messages.ts';
import { driveWorker, keyControls, type WorkerPort } from '../ui/engine/page.ts';
import { type Boot, type Engine, EngineNetwork, type EnginePort, exitStatus, outcome, serveEngine } from '../ui/engine/serve.ts';
import { SoundClock, SoundQueue } from '../ui/engine/sound.ts';
import type { ServerInfo } from '../lib/api.ts';
import { controlFrame, type Network, RelayNetwork, type RelayRoster } from '../lib/net.ts';

/** The hosted game a player joins. */
const SERVER: ServerInfo = {
  id: 'k3x9',
  module: 'blocks',
  game: 'demo',
  path: '/groups/users/blocks/demo',
  servers: '/groups/users/blocks/demo/.servers',
  title: 'Blocks (demo)',
  map: 'start',
  mode: 'coop',
  maxPlayers: 4,
  startedBy: 'anna',
  startedAt: '2026-11-27T18:00:00.000Z',
  state: 'running',
  players: [],
};

/** Let every message and promise in flight settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

Deno.test('the sound due at a tick is the time since the last, at the rate, and no more than the most', () => {
  const clock = new SoundClock(48000, 0);
  assertEquals(clock.due(10), 480);
  assertEquals(clock.due(10), 0);
  // A fraction of a frame is owed to the next tick, not lost.
  assertEquals(clock.due(10.03), 1);
  assertEquals(clock.due(10.04), 0);
  // After a long pause only a quarter second is due, and the clock goes on from then.
  assertEquals(clock.due(5000), 12000);
  assertEquals(clock.due(5010), 480);
});

const stereo = (...frames: number[]) => new Int16Array(frames.flatMap((value) => [value, -value]));

Deno.test('the sound queue starts playing once more than a buffer waits, and plays it in order', () => {
  const queue = new SoundQueue(1000);
  const left = new Float32Array(2);
  const right = new Float32Array(2);
  queue.push(stereo(16384, 16384, 16384));
  queue.pull(left, right);
  // Three frames are less than twice the two pulled: silence, and nothing taken.
  assertEquals([...left], [0, 0]);
  assertEquals(queue.queued, 3);
  queue.push(stereo(8192, 8192));
  queue.pull(left, right);
  assertEquals([...left], [0.5, 0.5]);
  assertEquals([...right], [-0.5, -0.5]);
  // A pull that crosses from one push into the next.
  queue.pull(left, right);
  assertEquals([...left], [0.5, 0.25]);
  assertEquals(queue.queued, 1);
});

Deno.test('the sound queue that runs dry plays silence and waits for a buffer again', () => {
  const queue = new SoundQueue(1000);
  const left = new Float32Array(2);
  const right = new Float32Array(2);
  queue.push(stereo(16384, 16384, 16384, 16384, 16384));
  queue.pull(left, right);
  queue.pull(left, right);
  queue.pull(left, right);
  assertEquals([...left], [0.5, 0]);
  queue.push(stereo(16384, 16384));
  queue.pull(left, right);
  assertEquals([...left], [0, 0]);
  assertEquals(queue.queued, 2);
});

Deno.test('the sound queue keeps no more than its most, dropping the oldest', () => {
  const queue = new SoundQueue(4);
  queue.push(stereo(1, 1, 1));
  queue.push(stereo(2, 2, 2));
  assertEquals(queue.queued, 3);
  const left = new Float32Array(1);
  queue.pull(left, new Float32Array(1));
  assertEquals(left[0], 2 / 32768);
  queue.clear();
  assertEquals(queue.queued, 0);
});

Deno.test('a file written again unchanged is not handed over again; one the game started with counts as handed over', () => {
  const files = new ChangedFiles();
  const bytes = (...values: number[]) => new Uint8Array(values);
  files.seen('/home/game.cfg', bytes(1, 2));
  assertFalse(files.changed('/home/game.cfg', bytes(1, 2)));
  assert(files.changed('/home/game.cfg', bytes(1, 3)));
  assertFalse(files.changed('/home/game.cfg', bytes(1, 3)));
  assert(files.changed('/home/game.cfg', bytes(1, 3, 0)));
  assert(files.changed('/home/s0.sav', bytes()));
});

Deno.test('a written path is named without its leading ./ and its first folders', () => {
  assertEquals(keptPath('./id1/s0.sav', 1), 's0.sav');
  assertEquals(keptPath('./baseq2/save/s1', 1), 'save/s1');
  assertEquals(keptPath('/home/baseq3/q3config.cfg', 2), 'q3config.cfg');
  assertEquals(keptPath('doomsav0.dsg'), 'doomsav0.dsg');
  // The file itself is never skipped.
  assertEquals(keptPath('./game.cfg', 3), 'game.cfg');
});

Deno.test('an error ends a game as Quit only for nothing or an exit of 0', () => {
  assertEquals(outcome(undefined), { quit: true });
  assertEquals(outcome(exitStatus(0)), { quit: true });
  assertEquals(outcome(exitStatus(1)), { error: 'the game exited with status 1' });
  assertEquals(outcome(new Error('no map')), { error: 'no map' });
});

Deno.test('a trap in the engine says the frames it was in, by name or by index, innermost first', () => {
  const trap = (stack: string) => Object.assign(new Error('memory access out of bounds'), { stack });
  assertEquals(
    outcome(trap(
      'RuntimeError: memory access out of bounds\n' +
        '    at S_PaintChannels (wasm://wasm/18ce1bce:wasm-function[812]:0x6a1f3)\n' +
        '    at wasm://wasm/18ce1bce:wasm-function[790]:0x69c02\n' +
        '    at Object.tick (https://ein.example/engine-worker.js:12:7)',
    )),
    { error: 'memory access out of bounds\nin S_PaintChannels 0x6a1f3 < wasm-function[790] 0x69c02' },
  );
  assertEquals(
    outcome(trap('S_PaintChannels@https://ein.example/quake2.wasm:wasm-function[812]:0x6a1f3\ntick@https://ein.example/engine-worker.js:12:7')),
    { error: 'memory access out of bounds\nin S_PaintChannels 0x6a1f3' },
  );
});

/** A worker's scope stand-in: what the engine's loop told the page, and a way to send it messages. */
function workerScope() {
  const told: FromEngine[] = [];
  let closed = false;
  const port: EnginePort = { postMessage: (message) => told.push(message), onmessage: null, close: () => closed = true };
  return {
    port,
    told,
    closed: () => closed,
    send: (message: ToEngine) => port.onmessage!({ data: message } as MessageEvent<ToEngine>),
  };
}

const START: ToEngine = { type: 'start', payload: { level: 1 }, lazy: [], files: [], screen: { width: 1920, height: 1080 }, sampleRate: 48000, music: true, online: true };

Deno.test('the worker boots the engine, ticks it and hands on its input in order', async () => {
  const calls: string[] = [];
  let menu = false;
  let booted: Boot<{ level: number }> | undefined;
  const engine: Engine<{ level: number }> = {
    boot(boot) {
      booted = boot;
      calls.push(`boot ${boot.payload.level} ${boot.screen.width}`);
      boot.log('hello');
    },
    tick: () => void calls.push('tick'),
    frame: () => undefined,
    sound: (frames) => new Int16Array(frames * 2),
    key: (pressed, key) => void calls.push(`key ${key} ${pressed}`),
    char: (character) => void calls.push(`char ${character}`),
    mouse: (dx, dy) => void calls.push(`mouse ${dx} ${dy}`),
    button: (pressed, button) => void calls.push(`button ${button} ${pressed}`),
    input: (data) => void calls.push(`input ${JSON.stringify(data)}`),
    menu: () => menu,
    keep: () => void calls.push('keep'),
    disconnect: () => void calls.push('disconnect'),
    setFullscreen: (on) => void calls.push(`fullscreen ${on}`),
  };
  const scope = workerScope();
  serveEngine(engine, scope.port);
  scope.send(START);
  scope.send({ type: 'key', pressed: true, key: 13 });
  scope.send({ type: 'char', character: 65 });
  scope.send({ type: 'mouse', dx: 1, dy: -2 });
  scope.send({ type: 'button', pressed: false, button: 1 });
  scope.send({ type: 'input', data: { pad: 3 } });
  scope.send({ type: 'fullscreen', on: true });
  scope.send({ type: 'tick', datagrams: [] });
  await settle();
  assertEquals(calls, ['boot 1 1920', 'key 13 true', 'char 65', 'mouse 1 -2', 'button 1 false', 'input {"pad":3}', 'fullscreen true', 'tick']);
  assertEquals(scope.told.slice(0, 2), [{ type: 'log', line: 'hello' }, { type: 'started', fullscreen: true }]);
  // The sound is what the time since the start makes due, a whole number of stereo frames.
  const { sound, ...ticked } = scope.told.at(-1) as Extract<FromEngine, { type: 'ticked' }>;
  assertEquals(ticked, { type: 'ticked', menu: false, fullscreen: false });
  assertEquals((sound?.length ?? 0) % 2, 0);
  assert(booted?.music && booted.network);

  // A menu that closes writes the player's settings.
  menu = true;
  scope.send({ type: 'tick', datagrams: [] });
  await settle();
  menu = false;
  scope.send({ type: 'tick', datagrams: [] });
  await settle();
  assertEquals(calls.slice(-3), ['tick', 'tick', 'keep']);

  booted!.music!.play(2, true);
  booted!.keep({ files: [{ name: 'a.cfg', data: new Uint8Array([1]) }] });
  assertEquals(scope.told.slice(-2), [
    { type: 'music', call: 'play', track: 2, looping: true },
    { type: 'wrote', files: [{ name: 'a.cfg', data: new Uint8Array([1]) }] },
  ]);

  scope.send({ type: 'keep' });
  scope.send({ type: 'disconnect' });
  scope.send({ type: 'stop' });
  await settle();
  assertEquals(calls.slice(-2), ['keep', 'disconnect']);
  assertEquals(scope.told.at(-1), { type: 'stopped' });
  assert(scope.closed());
});

Deno.test('the worker tells the page what the engine says while it starts, at once when it says something new', async () => {
  const engine: Engine<{ level: number }> = {
    boot(boot) {
      boot.progress({ label: 'Reading the maps' });
      boot.progress({ fraction: 0.5 });
      boot.progress({ fetched: 1000 });
      boot.progress({ label: 'Starting' });
    },
    tick: () => undefined,
    frame: () => undefined,
  };
  const scope = workerScope();
  serveEngine(engine, scope.port);
  scope.send(START);
  await settle();
  assertEquals(scope.told.filter((message) => message.type === 'progress'), [
    { type: 'progress', label: 'Reading the maps' },
    { type: 'progress', label: 'Starting', fraction: 0.5, fetched: 1000 },
  ]);
});

Deno.test('the worker tells the page each line the engine says of the game while it runs', async () => {
  let said: ((line: string) => void) | undefined;
  const engine: Engine<{ level: number }> = {
    boot(boot) {
      said = boot.status;
    },
    tick: () => said?.('Player 1: anna (you) · Player 2: bo'),
    frame: () => undefined,
  };
  const scope = workerScope();
  serveEngine(engine, scope.port);
  scope.send(START);
  await settle();
  scope.send({ type: 'tick', datagrams: [] });
  await settle();
  assertEquals(scope.told.filter((message) => message.type === 'status'), [{ type: 'status', line: 'Player 1: anna (you) · Player 2: bo' }]);
});

Deno.test('a tick that answers a promise holds the input that came after it until it is done', async () => {
  const calls: string[] = [];
  let resume: (() => void) | undefined;
  const scope = workerScope();
  serveEngine({
    boot: () => undefined,
    tick: () => new Promise<void>((resolve) => resume = () => (calls.push('tick done'), resolve())),
    frame: () => undefined,
    key: (_pressed, key) => void calls.push(`key ${key}`),
  }, scope.port);
  scope.send(START);
  scope.send({ type: 'tick', datagrams: [] });
  scope.send({ type: 'key', pressed: true, key: 1 });
  await settle();
  assertEquals(calls, []);
  resume!();
  await settle();
  assertEquals(calls, ['tick done', 'key 1']);
});

Deno.test('the game ends on Quit, on an error, and when its engine says so outside a tick', async () => {
  const quits = workerScope();
  serveEngine({
    boot: () => undefined,
    tick: () => {
      throw exitStatus(0);
    },
    frame: () => undefined,
  }, quits.port);
  quits.send(START);
  quits.send({ type: 'tick', datagrams: [] });
  quits.send({ type: 'tick', datagrams: [] });
  await settle();
  assertEquals(quits.told.filter((message) => message.type === 'ended'), [{ type: 'ended', quit: true }]);

  const fails = workerScope();
  serveEngine({ boot: () => Promise.reject(new Error('no wasm')), tick: () => undefined, frame: () => undefined }, fails.port);
  fails.send(START);
  await settle();
  assertEquals(fails.told, [{ type: 'ended', error: 'no wasm' }]);

  let end: ((error?: unknown) => void) | undefined;
  const exits = workerScope();
  serveEngine({ boot: (boot) => void (end = boot.end), tick: () => undefined, frame: () => undefined }, exits.port);
  exits.send(START);
  await settle();
  end!(exitStatus(3));
  end!(exitStatus(0));
  assertEquals(exits.told.at(-1), { type: 'ended', error: 'the game exited with status 3' });
  assertEquals(exits.told.filter((message) => message.type === 'ended').length, 1);
});

Deno.test("the worker's network hands datagrams to their sockets and sends the engine's", () => {
  const told: FromEngine[] = [];
  const network = new EngineNetwork((message) => told.push(message));
  assertEquals(network.open(27960), 27960);
  const free = network.open(0);
  assert(free >= 50000);
  network.deliver({ ip: 1, port: 2, to: 27960, data: new Uint8Array([9]) });
  network.deliver({ ip: 1, port: 2, to: 1234, data: new Uint8Array([8]) });
  assertEquals(network.waiting(27960), 1);
  assertEquals(network.recv(27960), { ip: 1, port: 2, data: new Uint8Array([9]) });
  assertEquals(network.recv(1234), undefined);
  const buffer = new Uint8Array([1, 2]);
  network.send(27960, 3, 4, buffer);
  buffer[0] = 7;
  network.close(free);
  assertEquals(told, [
    { type: 'net-open', port: 27960 },
    { type: 'net-open', port: free },
    { type: 'net-send', from: 27960, ip: 3, to: 4, data: new Uint8Array([1, 2]) },
    { type: 'net-close', port: free },
  ]);
});

/** A page's worker stand-in: what the page posted, a way to answer it, and whether it was ended. */
function pageWorker() {
  const posted: ToEngine[] = [];
  let terminated = false;
  const worker: WorkerPort = {
    postMessage: (message) => posted.push(message),
    terminate: () => terminated = true,
    onmessage: null,
    onerror: null,
    onmessageerror: null,
  };
  return {
    worker,
    posted,
    terminated: () => terminated,
    answer: (message: FromEngine) => worker.onmessage!({ data: message } as MessageEvent<FromEngine>),
  };
}

/** A games page's sound stand-in: its rate, what it pulls the effects with, and the music played. */
function pageSound() {
  const played: string[] = [];
  let render: ((left: Float32Array, right: Float32Array) => void) | undefined;
  const sound = {
    context: { sampleRate: 1000 },
    effects: (given: typeof render) => render = given,
    music: (folder: string) => ({
      play: (track: number) => played.push(`${folder} ${track}`),
      stop: () => played.push('stop'),
      pause: () => undefined,
      volume: () => undefined,
    }),
  } as unknown as Sound;
  return { sound, played, pull: (left: Float32Array, right: Float32Array) => render?.(left, right) };
}

Deno.test('the page starts the worker, ticks it one at a time, plays its sound and music, and stops it', async () => {
  const page = pageWorker();
  const audio = pageSound();
  const kept: unknown[] = [];
  const logged: string[] = [];
  const starting = driveWorker(
    page.worker,
    {
      payload: { level: 2 },
      files: [{ path: '/home/a.cfg', data: new Uint8Array([1]) }],
      music: { folder: '/music', tracks: { 2: 'track02.ogg' } },
      controls: (post) => keyControls(post, { key: (code) => code === 'KeyA' ? 97 : undefined, wheel: { up: 1, down: 2 } }),
    },
    { sound: audio.sound, log: (line) => logged.push(line), onKeep: (written) => kept.push(written) },
    { width: 800, height: 600 },
  );
  assertEquals(page.posted[0], {
    type: 'start',
    payload: { level: 2 },
    lazy: [],
    files: [{ path: '/home/a.cfg', data: new Uint8Array([1]) }],
    screen: { width: 800, height: 600 },
    sampleRate: 1000,
    music: true,
    online: false,
  });
  page.answer({ type: 'log', line: 'booting' });
  page.answer({ type: 'started', fullscreen: true });
  const running: RunningGame = await starting;
  assertEquals(logged, ['booting']);

  running.step();
  running.step();
  assertEquals(page.posted.filter((message) => message.type === 'tick').length, 1);
  page.answer({ type: 'ticked', sound: new Int16Array([16384, 16384, 16384, 16384, 16384, 16384]), menu: true, fullscreen: true });
  assert(running.menu!());
  assert(running.fullscreen!());
  running.step();
  assertEquals(page.posted.filter((message) => message.type === 'tick').length, 2);
  const left = new Float32Array(1);
  audio.pull(left, new Float32Array(1));
  assertEquals(left[0], 0.5);

  assert(running.key(true, 'KeyA'));
  assertFalse(running.key(true, 'KeyB'));
  running.wheel(false);
  running.mouse(3, 4);
  assertEquals(page.posted.slice(-4), [
    { type: 'key', pressed: true, key: 97 },
    { type: 'key', pressed: true, key: 2 },
    { type: 'key', pressed: false, key: 2 },
    { type: 'mouse', dx: 3, dy: 4 },
  ]);

  page.answer({ type: 'music', call: 'play', track: 2, looping: false });
  page.answer({ type: 'wrote', files: [{ name: 'a.cfg', data: new Uint8Array([2]) }] });
  assertEquals(audio.played, ['/music 2']);
  assertEquals(kept, [{ files: [{ name: 'a.cfg', data: new Uint8Array([2]) }] }]);

  running.keep!();
  running.stop!();
  assertEquals(page.posted.slice(-2), [{ type: 'keep' }, { type: 'stop' }]);
  assertFalse(page.terminated());
  page.answer({ type: 'stopped' });
  assert(page.terminated());
});

Deno.test('a game that ends throws from its next step: Quit as quitted recognises it', async () => {
  const page = pageWorker();
  const starting = driveWorker(page.worker, { payload: null, controls: (post) => keyControls(post, { key: () => undefined }) }, { log: () => undefined }, {
    width: 1,
    height: 1,
  });
  page.answer({ type: 'started', fullscreen: false });
  const running = await starting;
  // An engine without a fullscreen of its own leaves it to the page.
  assertEquals([running.fullscreen, running.setFullscreen], [undefined, undefined]);
  running.step();
  page.answer({ type: 'ended', quit: true });
  const error = assertThrows(() => running.step()) as { name: string; status: number };
  assertEquals([error.name, error.status], ['ExitStatus', 0]);
});

Deno.test('a game that fails to start throws and its worker is ended', async () => {
  const page = pageWorker();
  const starting = driveWorker(page.worker, { payload: null, controls: (post) => keyControls(post, { key: () => undefined }) }, { log: () => undefined }, {
    width: 1,
    height: 1,
  });
  page.answer({ type: 'ended', error: 'no such map' });
  await assertRejects(() => starting, Error, 'no such map');
  assert(page.terminated());
});

Deno.test("the page carries the game's datagrams both ways through its network", async () => {
  const page = pageWorker();
  const sent: unknown[] = [];
  const opened: number[] = [];
  const waiting = [{ ip: 5, port: 6, data: new Uint8Array([1]) }];
  const network = {
    open: (port: number) => (opened.push(port), port),
    close: () => undefined,
    send: (from: number, ip: number, to: number, data: Uint8Array) => sent.push({ from, ip, to, data }),
    recv: (port: number) => port === 27960 ? waiting.shift() : undefined,
  } as unknown as Network;
  const starting = driveWorker(page.worker, { payload: null, controls: (post) => keyControls(post, { key: () => undefined }) }, {
    log: () => undefined,
    online: { network, address: '10.66.0.1', server: SERVER },
  }, { width: 1, height: 1 });
  assertEquals((page.posted[0] as { online: boolean }).online, true);
  page.answer({ type: 'started', fullscreen: false });
  const running = await starting;
  page.answer({ type: 'net-open', port: 27960 });
  page.answer({ type: 'net-send', from: 27960, ip: 7, to: 8, data: new Uint8Array([2]) });
  assertEquals(opened, [27960]);
  assertEquals(sent, [{ from: 27960, ip: 7, to: 8, data: new Uint8Array([2]) }]);
  running.step();
  assertEquals(page.posted.at(-1), { type: 'tick', datagrams: [{ ip: 5, port: 6, data: new Uint8Array([1]), to: 27960 }] });
});

Deno.test("a relayed game's engine is told who plays as it starts, and again with the next tick after that changes", async () => {
  const anna = { address: '10.66.0.2', seat: 'anna' };
  const bo = { address: '10.66.0.3', seat: 'bo' };
  const network = new RelayNetwork(() => undefined);
  network.receive(controlFrame({ type: 'roster', you: bo.address, host: anna.address, players: [anna, bo] }));
  const page = pageWorker();
  const starting = driveWorker(page.worker, { payload: null, controls: (post) => keyControls(post, { key: () => undefined }) }, {
    log: () => undefined,
    online: { network, address: '10.66.0.1', server: SERVER },
  }, { width: 1, height: 1 });
  const first: RelayRoster = { you: bo.address, host: anna.address, players: [anna, bo] };
  assertEquals((page.posted[0] as { relay?: RelayRoster }).relay, first);
  page.answer({ type: 'started', fullscreen: false });
  const running = await starting;
  running.step();
  assertEquals(page.posted.at(-1), { type: 'tick', datagrams: [] });

  // Anna leaves: Bo hosts, and hears it with the next tick, once.
  network.receive(controlFrame({ type: 'roster', you: bo.address, host: bo.address, players: [bo] }));
  page.answer({ type: 'ticked', menu: false, fullscreen: false });
  running.step();
  assertEquals(page.posted.at(-1), { type: 'tick', datagrams: [], relay: { you: bo.address, host: bo.address, players: [bo] } });
  page.answer({ type: 'ticked', menu: false, fullscreen: false });
  running.step();
  assertEquals(page.posted.at(-1), { type: 'tick', datagrams: [] });

  // The worker's network has the roster from the start, and each one a tick brings, before its datagrams.
  let booted: Boot | undefined;
  const heard: string[] = [];
  const scope = workerScope();
  serveEngine({
    boot(boot) {
      booted = boot;
      boot.network!.onRoster((roster) => heard.push(`${roster?.host} ${boot.network!.waiting(5000)}`));
      boot.network!.open(5000);
    },
    tick: () => undefined,
    frame: () => undefined,
  }, scope.port);
  scope.send({ ...START, relay: first });
  await settle();
  assertEquals(booted!.network!.relay, first);
  scope.send({ type: 'tick', datagrams: [{ ip: 1, port: 5000, to: 5000, data: new Uint8Array([1]) }], relay: { you: bo.address, host: bo.address, players: [bo] } });
  await settle();
  assertEquals(heard, [`${bo.address} 0`]);
  assertEquals(booted!.network!.relay?.host, bo.address);
});

Deno.test("a relayed game's own menus join a hosted game of its lobby and leave it, and its engine hears each", async () => {
  const anna = { address: '10.66.0.2', seat: 'anna' };
  const bo = { address: '10.66.0.3', seat: 'bo' };
  const other: ServerInfo = { ...SERVER, id: 'z9q2', map: 'cave' };
  // The lobby as the page keeps it: its games, and the network of the one joined.
  const listeners = new Set<(servers: ServerInfo[]) => void>();
  let list = [SERVER];
  const joined = new RelayNetwork(() => undefined);
  joined.receive(controlFrame({ type: 'roster', you: bo.address, host: anna.address, players: [anna, bo] }));
  const opened: number[] = [];
  const open = joined.open.bind(joined);
  joined.open = (port: number) => (opened.push(port), open(port));
  let left = 0;
  const lobby: GameLobby = {
    servers: () => list,
    onServers: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    join: (id) => id === SERVER.id ? Promise.resolve({ network: joined, server: SERVER }) : Promise.reject(new Error('the game is full')),
    leave: () => void left++,
  };
  const page = pageWorker();
  const starting = driveWorker(page.worker, { payload: null, controls: (post) => keyControls(post, { key: () => undefined }) }, { log: () => undefined, lobby }, {
    width: 1,
    height: 1,
  });
  const first = page.posted[0] as { online: boolean; lobby?: ServerInfo[]; joined?: ServerInfo };
  assertEquals([first.online, first.lobby, first.joined], [true, [SERVER], undefined]);
  page.answer({ type: 'started', fullscreen: false });
  const running = await starting;
  page.answer({ type: 'net-open', port: 5000 });

  // A game hosted since is in the next tick, once.
  list = [SERVER, other];
  for (const listener of listeners) listener(list);
  running.step();
  assertEquals(page.posted.at(-1), { type: 'tick', datagrams: [], lobby: [SERVER, other] });

  // Joined: its network has the game's sockets, and the next tick says the game and who plays.
  page.answer({ type: 'lobby-join', id: SERVER.id });
  await settle();
  assertEquals(opened, [5000]);
  page.answer({ type: 'ticked', menu: false, fullscreen: false });
  running.step();
  assertEquals(page.posted.at(-1), { type: 'tick', datagrams: [], joined: SERVER, relay: { you: bo.address, host: anna.address, players: [anna, bo] } });

  // One that cannot be joined says why; leaving says the game plays in none.
  page.answer({ type: 'lobby-join', id: other.id });
  await settle();
  page.answer({ type: 'ticked', menu: false, fullscreen: false });
  running.step();
  assertEquals(page.posted.at(-1), { type: 'tick', datagrams: [], failed: 'the game is full' });
  page.answer({ type: 'lobby-leave' });
  page.answer({ type: 'ticked', menu: false, fullscreen: false });
  running.step();
  assertEquals(page.posted.at(-1), { type: 'tick', datagrams: [], joined: null, relay: null });
  assertEquals(left, 1);

  // The worker's lobby and network hear the same, in order, before the tick's datagrams.
  let booted: Boot | undefined;
  const heard: string[] = [];
  const scope = workerScope();
  serveEngine({
    boot(boot) {
      booted = boot;
      boot.lobby!.onServers((servers) => heard.push(`servers ${servers.length}`));
      boot.lobby!.onJoined((server, failed) => heard.push(`joined ${server?.id} ${failed ?? ''} ${boot.network!.relay?.host}`));
    },
    tick: () => undefined,
    frame: () => undefined,
  }, scope.port);
  scope.send({ ...START, online: true, lobby: [SERVER] });
  await settle();
  assertEquals([booted!.lobby!.servers, booted!.lobby!.joined, booted!.network!.relay], [[SERVER], undefined, undefined]);
  booted!.lobby!.join(SERVER.id);
  assertEquals(scope.told.at(-1), { type: 'lobby-join', id: SERVER.id });
  scope.send({ type: 'tick', datagrams: [], lobby: [SERVER, other], joined: SERVER, relay: { you: bo.address, host: anna.address, players: [anna, bo] } });
  await settle();
  scope.send({ type: 'tick', datagrams: [], joined: null, relay: null });
  await settle();
  assertEquals(heard, ['servers 2', `joined ${SERVER.id}  ${anna.address}`, 'joined undefined  undefined']);
  assertEquals(booted!.network!.relay, undefined);
});

Deno.test('a lazy file reads the pieces kept from earlier starts without a request, and keeps each piece it fetches', () => {
  const data = new Uint8Array(10_000).map((_, i) => i % 251);
  const requested: string[] = [];
  const Original = globalThis.XMLHttpRequest;
  // A stand-in for EiN answering range requests of `data`, as a worker's synchronous XHR sees it.
  globalThis.XMLHttpRequest = class {
    status = 0;
    statusText = '';
    response: ArrayBuffer = new ArrayBuffer(0);
    responseType = '';
    #range = '';
    open() {}
    setRequestHeader(_name: string, value: string) {
      this.#range = value;
    }
    send() {
      requested.push(this.#range);
      const [start, end] = /bytes=(\d+)-(\d+)/.exec(this.#range)!.slice(1).map(Number);
      this.status = 206;
      this.response = data.slice(start, Math.min(end + 1, data.length)).buffer;
    }
    getResponseHeader() {
      return `bytes 0-0/${data.length}`;
    }
  } as unknown as typeof XMLHttpRequest;
  try {
    const node = { usedBytes: 0, stream_ops: {} as { read: (s: unknown, b: Int8Array, o: number, l: number, p: number) => number } };
    const fs = { mkdirTree() {}, writeFile() {}, lookupPath: () => ({ node }) } as unknown as EmscriptenFS;
    const kept: [number, Uint8Array][] = [];
    lazyFile(fs, '/game/data.grp', '/file/data.grp', data.length, 4096, {
      pieces: new Map([[0, data.slice(0, 4096)]]),
      keep: (index, bytes) => kept.push([index, bytes]),
    });
    const read = (position: number, length: number) => {
      const buffer = new Int8Array(length);
      node.stream_ops.read(null, buffer, 0, length, position);
      return new Uint8Array(buffer.buffer);
    };
    assertEquals(read(100, 50), data.slice(100, 150));
    assertEquals(requested, []);
    assertEquals(read(8500, 100), data.slice(8500, 8600));
    assertEquals(requested, ['bytes=8192-9999']);
    assertEquals(kept.map(([index, bytes]) => [index, bytes.length]), [[2, 1808]]);
  } finally {
    globalThis.XMLHttpRequest = Original;
  }
});

Deno.test('a lazy file read as a stream fetches its next piece in the background, and a burst of reads fetches nothing ahead', async () => {
  const data = new Uint8Array(10_000).map((_, i) => i % 251);
  const requested: string[] = [];
  const ahead: { range: string; signal: AbortSignal }[] = [];
  const answers: (() => void)[] = [];
  const Original = globalThis.XMLHttpRequest;
  const originalFetch = globalThis.fetch;
  const now = Object.getOwnPropertyDescriptor(performance, 'now');
  let clock = 0;
  const slice = (range: string) => {
    const [start, end] = /bytes=(\d+)-(\d+)/.exec(range)!.slice(1).map(Number);
    return data.slice(start, Math.min(end + 1, data.length));
  };
  globalThis.XMLHttpRequest = class {
    status = 0;
    statusText = '';
    response: ArrayBuffer = new ArrayBuffer(0);
    responseType = '';
    #range = '';
    open() {}
    setRequestHeader(_name: string, value: string) {
      this.#range = value;
    }
    send() {
      requested.push(this.#range);
      this.status = 206;
      this.response = slice(this.#range).buffer;
    }
    getResponseHeader() {
      return `bytes 0-0/${data.length}`;
    }
  } as unknown as typeof XMLHttpRequest;
  // EiN answering a background fetch once the test lets it, or never once it is given up.
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    const range = new Headers(init.headers).get('Range')!;
    const signal = init.signal!;
    ahead.push({ range, signal });
    return new Promise<Response>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('given up', 'AbortError')));
      answers.push(() => resolve(new Response(slice(range), { status: 206 })));
    });
  }) as typeof fetch;
  Object.defineProperty(performance, 'now', { value: () => clock, configurable: true });
  try {
    const node = { usedBytes: 0, stream_ops: {} as { read: (s: unknown, b: Int8Array, o: number, l: number, p: number) => number } };
    const fs = { mkdirTree() {}, writeFile() {}, lookupPath: () => ({ node }) } as unknown as EmscriptenFS;
    const kept: number[] = [];
    lazyFile(fs, '/game/music.pk3', '/file/music.pk3', data.length, 4096, { keep: (index) => kept.push(index) });
    const read = (position: number, length: number, at: number) => {
      clock = at;
      const buffer = new Int8Array(length);
      node.stream_ops.read(null, buffer, 0, length, position);
      return new Uint8Array(buffer.buffer);
    };
    // Read on at once, a level's file is: past the middle of the piece, but nothing fetched ahead.
    read(0, 1000, 0);
    read(1000, 1500, 1);
    assertEquals(ahead, []);
    // A while later the stream goes on, as C's fread reads it after a seek: from within the last
    // read, which went on into fread's own buffer. The next piece is fetched in the background, and
    // once it is in, the stream reads it without a request of its own.
    read(2499, 1, 1.5);
    read(2500, 1024, 1.6);
    read(2600, 400, 20);
    assertEquals(ahead.map(({ range }) => range), ['bytes=4096-8191']);
    answers.shift()!();
    await settle();
    assertEquals(kept, [0, 1]);
    assertEquals(read(3000, 2000, 40), data.slice(3000, 5000));
    assertEquals(requested, ['bytes=0-4095']);
    // A piece read before its background fetch is in is fetched at once, and the background one given up.
    read(5000, 2000, 60);
    assertEquals(ahead.map(({ range }) => range), ['bytes=4096-8191', 'bytes=8192-9999']);
    assertEquals(read(8000, 500, 60.001), data.slice(8000, 8500));
    assertEquals(requested, ['bytes=0-4095', 'bytes=8192-9999']);
    assert(ahead[1].signal.aborted);
    await settle();
    assertEquals(kept, [0, 1, 2]);
  } finally {
    globalThis.XMLHttpRequest = Original;
    globalThis.fetch = originalFetch;
    if (now) Object.defineProperty(performance, 'now', now);
    else delete (performance as { now?: unknown }).now;
  }
});

Deno.test("fetchAhead fetches in the background the pieces holding a lazy file's bytes, which the engine then reads without a request", async () => {
  const data = new Uint8Array(10_000).map((_, i) => i % 251);
  const requested: string[] = [];
  const fetched: string[] = [];
  const Original = globalThis.XMLHttpRequest;
  const originalFetch = globalThis.fetch;
  const slice = (range: string) => {
    const [start, end] = /bytes=(\d+)-(\d+)/.exec(range)!.slice(1).map(Number);
    return data.slice(start, Math.min(end + 1, data.length));
  };
  globalThis.XMLHttpRequest = class {
    status = 0;
    statusText = '';
    response: ArrayBuffer = new ArrayBuffer(0);
    responseType = '';
    #range = '';
    open() {}
    setRequestHeader(_name: string, value: string) {
      this.#range = value;
    }
    send() {
      requested.push(this.#range);
      this.status = 206;
      this.response = slice(this.#range).buffer;
    }
    getResponseHeader() {
      return `bytes 0-0/${data.length}`;
    }
  } as unknown as typeof XMLHttpRequest;
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    const range = new Headers(init.headers).get('Range')!;
    fetched.push(range);
    return Promise.resolve(new Response(slice(range), { status: 206 }));
  }) as typeof fetch;
  try {
    const node = { usedBytes: 0, stream_ops: {} as { read: (s: unknown, b: Int8Array, o: number, l: number, p: number) => number } };
    const fs = { mkdirTree() {}, writeFile() {}, lookupPath: () => ({ node }) } as unknown as EmscriptenFS;
    const kept: number[] = [];
    lazyFile(fs, '/game/players.pk3', '/file/players.pk3', data.length, 4096, { pieces: new Map([[1, data.slice(4096, 8192)]]), keep: (index) => kept.push(index) });
    // The bytes 3000 to 9000 are in pieces 0, 1 and 2, of which 1 is here.
    await fetchAhead('/game/players.pk3', 3000, 9000);
    assertEquals(fetched, ['bytes=0-4095', 'bytes=8192-9999']);
    assertEquals(kept, [0, 2]);
    const buffer = new Int8Array(6000);
    node.stream_ops.read(null, buffer, 0, 6000, 3000);
    assertEquals(new Uint8Array(buffer.buffer), data.slice(3000, 9000));
    assertEquals(requested, []);
    // Nothing more to fetch for what is here, nor for a file that is no lazy one.
    await fetchAhead('/game/players.pk3', 0, 10_000);
    await fetchAhead('/game/elsewhere.pk3', 0, 10);
    assertEquals(fetched.length, 2);
  } finally {
    globalThis.XMLHttpRequest = Original;
    globalThis.fetch = originalFetch;
  }
});
