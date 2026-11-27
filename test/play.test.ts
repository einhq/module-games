/**
 * What the play page decides without a browser: the game an invitation is played with, the map a
 * host is offered first, the frame's shape and pixels, what a stopped game says, when a game ended
 * on Quit, the keys and buttons a game holds, each going up to it once and all let go of at once, and
 * telling a game it is stopped.
 */
import { assert, assertEquals, assertFalse } from '@std/assert';
import type { GameEntry, ServerInfo } from '../lib/api.ts';
import { quitted, type RunningGame } from '../ui/adapter.ts';
import { HeldInput } from '../ui/input.ts';
import { describe, firstMap, frameWidth, gamePath, modeLabel, pixelated, playedWith, serverLine, stopGame } from '../ui/play.ts';

const game = (id: string, more: Partial<GameEntry> = {}): GameEntry => ({ id, title: id, state: 'installed', ...more });

Deno.test('an invitation is played with the game of its id, of the same family', () => {
  const games = [game('first', { family: 'a', maps: ['m1'] }), game('second', { family: 'a', maps: ['m1', 'm2'] })];
  assertEquals(playedWith(games, { family: 'a', game: 'second', map: 'm1' })?.id, 'second');
});

Deno.test('without the game of its id, an invitation is played with a game of its family that has its map', () => {
  const games = [
    game('other-family', { family: 'b', maps: ['m2'] }),
    game('no-map', { family: 'a', maps: ['m1'] }),
    game('has-map', { family: 'a', maps: ['m1', 'm2'] }),
  ];
  assertEquals(playedWith(games, { family: 'a', game: 'theirs', map: 'm2' })?.id, 'has-map');
  // The game of its id in another family is not it.
  assertEquals(playedWith(games, { family: 'a', game: 'other-family', map: 'm2' })?.id, 'has-map');
});

Deno.test('an invitation is not played with a game only offered, nor with none that has its map', () => {
  const games = [game('offered', { state: 'offered', maps: ['m1'] }), game('installed', { maps: ['m2'] })];
  assertEquals(playedWith(games, { game: 'offered', map: 'm1' }), undefined);
  assertEquals(playedWith(games, { game: 'theirs', map: 'm3' }), undefined);
});

Deno.test('a game without a family is of the family of an invitation without one', () => {
  const games = [game('only', { maps: ['m1'] })];
  assertEquals(playedWith(games, { game: 'theirs', map: 'm1' })?.id, 'only');
  assertEquals(playedWith(games, { family: 'a', game: 'only', map: 'm1' }), undefined);
});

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
  assertEquals(serverLine(server, spec), "On anna's server, m1, cooperative, 2/8 playing");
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

Deno.test("another game's page is the same route with its id last", () => {
  assertEquals(gamePath('/a-module/first', 'second one'), '/a-module/second%20one');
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
