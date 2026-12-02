/**
 * What the play page decides without a browser: the map a host is offered first, the frame's shape
 * and pixels, what a stopped game says, when a game ended on Quit, the keys and buttons a game holds,
 * each going up to it once and all let go of at once, the steps a turn of the wheel takes, and
 * telling a game it is stopped.
 */
import { assert, assertEquals, assertFalse } from '@std/assert';
import type { ServerInfo } from '../lib/api.ts';
import { quitted, type RunningGame } from '../ui/adapter.ts';
import { HeldInput, WheelSteps } from '../ui/input.ts';
import { describe, firstMap, frameWidth, holdGame, joinable, JOINS_SHOWN, joinsFitting, limitsLine, modeLabel, pixelated, serverLine, stopGame } from '../ui/play.ts';

Deno.test('a host is offered the first of the default maps the game has, else its first map', () => {
  assertEquals(firstMap(['m1', 'dm2', 'dm1'], { defaultMaps: ['dm1', 'dm2'] }), 'dm1');
  assertEquals(firstMap(['m1', 'm2'], { defaultMaps: ['dm1'] }), 'm1');
  assertEquals(firstMap(['m1'], undefined), 'm1');
  assertEquals(firstMap([], { defaultMaps: ['dm1'] }), undefined);
});

Deno.test("a mode is shown by the module's name for it, and a hosted game's line says whose, where, how and how many", () => {
  const spec = { modes: [{ value: 'deathmatch', label: 'Deathmatch' }, { value: 'coop', label: 'Cooperative' }] };
  assertEquals(modeLabel(spec, 'coop'), 'Cooperative');
  assertEquals(modeLabel(spec, 'other'), 'other');
  const server = { startedBy: 'anna', map: 'm1', mode: 'coop', maxPlayers: 8, players: [{ name: 'a' }, { name: 'b' }] } as ServerInfo;
  assertEquals(serverLine(server, spec), 'm1 · cooperative · 2/8 playing');
  // Those in it past as many as play watch.
  const watched = { ...server, maxPlayers: 2, watchers: 4, players: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] } as ServerInfo;
  assertEquals(serverLine(watched, spec), 'm1 · cooperative · 2/2 playing · 1 watching');
  // Bots are not counted among those who play.
  assertEquals(serverLine({ ...server, bots: { skill: 'hard', fill: 4 } }, spec), 'm1 · cooperative · 2/8 playing · with bots');
});

Deno.test('every running hosted game of a game has a join button, by when it was hosted, the one the page was opened to join first', () => {
  const server = (id: string, state: ServerInfo['state']) => ({ id, state } as ServerInfo);
  const servers = [server('aaaa', 'running'), server('bbbb', 'starting'), server('cccc', 'running'), server('dddd', 'failed'), server('eeee', 'running')];
  assertEquals(joinable(servers).map((found) => found.id), ['aaaa', 'cccc', 'eeee']);
  assertEquals(joinable(servers, 'eeee').map((found) => found.id), ['eeee', 'aaaa', 'cccc']);
  // One no longer running is not joined, however the page was opened.
  assertEquals(joinable(servers, 'bbbb').map((found) => found.id), ['aaaa', 'cccc', 'eeee']);
  assertEquals(joinable([]), []);
});

Deno.test("the frame's foot has as many join buttons as fit under the play button, one at least and a few at most", () => {
  assertEquals(joinsFitting(270), 1);
  assertEquals(joinsFitting(100), 1);
  assertEquals(joinsFitting(320), 2);
  assertEquals(joinsFitting(568), JOINS_SHOWN);
  assertEquals(joinsFitting(2000), JOINS_SHOWN);
});

Deno.test('a hosted game says what ends a match in it, after its mode: a frag limit, a time limit, either, or none', () => {
  assertEquals(limitsLine({ frags: 20, minutes: 0 }), 'to 20 frags');
  assertEquals(limitsLine({ frags: 1 }), 'to 1 frag');
  assertEquals(limitsLine({ minutes: 15 }), '15 min');
  assertEquals(limitsLine({ frags: 30, minutes: 15 }), 'to 30 frags or 15 min');
  assertEquals(limitsLine({ frags: 0, minutes: 0 }), '');
  assertEquals(limitsLine(undefined), '');
  const server = { map: 'dm1', mode: 'deathmatch', maxPlayers: 8, players: [{ name: 'a' }], limits: { frags: 20, minutes: 0 } } as ServerInfo;
  assertEquals(serverLine(server, { modes: [{ value: 'deathmatch', label: 'Deathmatch' }] }), 'dm1 · deathmatch to 20 frags · 1/8 playing');
});

Deno.test('the frame is as wide as its container, or as its height less the line under it allows at its shape', () => {
  assertEquals(frameWidth({ width: 640, height: 480 }), 'min(100cqw, calc(100cqh * 640 / 480))');
  assertEquals(frameWidth({ width: 16, height: 9 }), 'min(100cqw, calc(100cqh * 16 / 9))');
});

Deno.test('a frame shown larger than it is keeps its pixels square, and one shown smaller is smoothed', () => {
  assert(pixelated({ width: 320, height: 200 }, 1280));
  assert(pixelated({ width: 640, height: 480 }, 640));
  assertFalse(pixelated({ width: 1280, height: 960 }, 640));
});

Deno.test('a stopped game says its error, then the last lines it printed; an exit says its status', () => {
  assertEquals(describe(new Error('no such file'), ['loading', 'failed']), 'no such file\nloading\nfailed');
  assertEquals(describe({ name: 'ExitStatus', status: 1 }, ['out of memory']), 'The game exited with status 1\nout of memory');
  assertEquals(describe('gone', []), 'gone');
});

Deno.test('a game ended on Quit is told from one that failed', () => {
  assert(quitted({ name: 'ExitStatus', status: 0 }));
  assertFalse(quitted({ name: 'ExitStatus', status: 1 }));
  assertFalse(quitted(new Error('failed')));
  assertFalse(quitted(null));
});

/** A game that takes the keys and buttons in `takes`, and says what it was handed. */
const fakeGame = (takes: (string | number)[]) => {
  const handed: string[] = [];
  const running: RunningGame = {
    width: () => 640,
    height: () => 480,
    frames: () => 0,
    draw: () => undefined,
    step: () => undefined,
    key: (pressed, code) => {
      if (!takes.includes(code)) return false;
      handed.push(`${code} ${pressed ? 'down' : 'up'}`);
      return true;
    },
    button: (pressed, button) => {
      if (!takes.includes(button)) return false;
      handed.push(`button ${button} ${pressed ? 'down' : 'up'}`);
      return true;
    },
    mouse: () => undefined,
    wheel: () => undefined,
  };
  return { running, handed };
};

Deno.test('a key the game takes is kept from the shell going down, held, and going up, and handed to the game once each way', () => {
  const { running, handed } = fakeGame(['KeyW']);
  const held = new HeldInput(() => running);
  assert(held.key(true, 'KeyW'));
  // The browser's repeat is kept from the shell too, and not handed again.
  assert(held.key(true, 'KeyW'));
  assert(held.key(false, 'KeyW'));
  assertFalse(held.key(false, 'KeyW'));
  assertEquals(handed, ['KeyW down', 'KeyW up']);
});

Deno.test("a key the game does not take stays the shell's, going down and up", () => {
  const { running, handed } = fakeGame([]);
  const held = new HeldInput(() => running);
  assertFalse(held.key(true, 'KeyK'));
  assertFalse(held.key(false, 'KeyK'));
  assertEquals(handed, []);
});

Deno.test('letting go releases every key and button held, once', () => {
  const { running, handed } = fakeGame(['KeyW', 'ShiftLeft', 0]);
  const held = new HeldInput(() => running);
  held.key(true, 'KeyW');
  held.key(true, 'ShiftLeft');
  held.button(true, 0);
  assertFalse(held.button(true, 2));
  held.release();
  held.release();
  // Going up after the release is the shell's again.
  assertFalse(held.key(false, 'KeyW'));
  assertEquals(handed, ['KeyW down', 'ShiftLeft down', 'button 0 down', 'KeyW up', 'ShiftLeft up', 'button 0 up']);
});

Deno.test('without a game running nothing is held', () => {
  const held = new HeldInput(() => null);
  assertFalse(held.key(true, 'KeyW'));
  assertFalse(held.button(true, 0));
});

Deno.test('a game is told it is stopped, and one that fails to stop, or has no stop, is let go of all the same', () => {
  const { running } = fakeGame([]);
  let stopped = 0;
  stopGame({ ...running, stop: () => stopped++ });
  assertEquals(stopped, 1);
  stopGame({
    ...running,
    stop: () => {
      throw new Error('gone');
    },
  });
  stopGame(running);
  stopGame(null);
});

Deno.test('a game is told whether it is held, and one that fails to pause, or has no pause, is left as it is', () => {
  const { running } = fakeGame([]);
  const told: boolean[] = [];
  const pausing = { ...running, pause: (paused: boolean) => told.push(paused) };
  holdGame(pausing, true);
  holdGame(pausing, false);
  assertEquals(told, [true, false]);
  holdGame({
    ...running,
    pause: () => {
      throw new Error('gone');
    },
  }, true);
  holdGame(running, true);
  holdGame(null, false);
});

Deno.test('a notch of the wheel split into several events is one step, and a long turn a step for each 150 pixels after the first', () => {
  let now = 0;
  const wheel = new WheelSteps(() => now);
  const turn = (deltaY: number, deltaMode = 0, after = 10) => {
    now += after;
    return wheel.turn(deltaY, deltaMode);
  };
  assertEquals([turn(40), turn(40), turn(40)], [1, 0, 0]);
  assertEquals([turn(120, 0, 200), turn(120, 0, 30), turn(120, 0, 30)], [1, 0, 1]);
  assertEquals([turn(-40), turn(-40)], [1, 0], 'turned the other way');
  assertEquals([turn(-3, 1, 200), turn(-3, 1), turn(-3, 1)], [1, 0, 1], 'counted in lines');
  assertEquals([turn(1, 2, 200), turn(1, 2)], [1, 1], 'counted in pages');
});
