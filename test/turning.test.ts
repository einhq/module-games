/**
 * How fast a d-pad that turns (`turn`) turns the game as a thumb is held on it: not in its middle,
 * then faster the further out, the square of it, to its `turn` where the knob stops and past it; and
 * a slider, which looks up and down the same way and holds its side keys once slid a little aside.
 */
import { assertAlmostEquals, assertEquals } from '@std/assert';
import type { TouchControl } from '@games/adapter';
import { slidAside, sliding, turning } from '../ui/touch.tsx';

const dpad: Extract<TouchControl, { kind: 'dpad' }> = {
  kind: 'dpad',
  x: 50,
  y: 100,
  size: 80,
  keys: { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' },
  turn: 1000,
};

// The d-pad's knob stops 22 from its middle (0.55 of its radius of 40).
Deno.test('none in the middle, nor straight up', () => {
  assertEquals(turning(dpad, { x: 53, y: 100 }), 0);
  assertEquals(turning(dpad, { x: 50, y: 60 }), 0);
});

Deno.test('faster the further out, right positive and left negative, all of it where the knob stops', () => {
  // Halfway between the still middle (0.15 of the knob's way) and its stop: a quarter of the speed.
  assertAlmostEquals(turning(dpad, { x: 50 + 22 * 0.575, y: 100 }), 250);
  assertAlmostEquals(turning(dpad, { x: 50 - 22 * 0.575, y: 100 }), -250);
  assertEquals(turning(dpad, { x: 72, y: 100 }), 1000);
  assertEquals(turning(dpad, { x: 120, y: 100 }), 1000);
});

Deno.test('towards a corner it turns as far as it is out sideways', () => {
  const corner = 22 * Math.SQRT1_2;
  assertAlmostEquals(turning(dpad, { x: 50 - corner, y: 100 - corner }), -1000 * ((Math.SQRT1_2 - 0.15) / 0.85) ** 2);
});

Deno.test('a d-pad without turn turns nothing', () => {
  assertEquals(turning({ ...dpad, turn: undefined }, { x: 90, y: 100 }), 0);
});

const slider: Extract<TouchControl, { kind: 'slider' }> = {
  kind: 'slider',
  x: 50,
  y: 100,
  size: 100,
  look: 800,
  keys: { left: 'Space', right: 'ControlLeft' },
  labels: { left: 'Jump', right: 'Fire' },
};

// The slider's knob stops 33 from its middle (half its height of 100, less half its width of 34).
Deno.test('a slider looks faster the further from its middle, down positive', () => {
  assertEquals(sliding(slider, { x: 50, y: 104 }), 0);
  assertAlmostEquals(sliding(slider, { x: 50, y: 100 + 33 * 0.575 }), 200);
  assertAlmostEquals(sliding(slider, { x: 50, y: 100 - 33 * 0.575 }), -200);
  assertEquals(sliding(slider, { x: 50, y: 133 }), 800);
  assertEquals(sliding(slider, { x: 50, y: 170 }), 800);
});

Deno.test('a slider holds its side keys once slid a little aside from where it was put down', () => {
  const from = { x: 45, y: 100 };
  assertEquals(slidAside(slider, from, { x: 50, y: 120 }), []);
  assertEquals(slidAside(slider, from, { x: 60, y: 120 }), ['ControlLeft']);
  assertEquals(slidAside(slider, from, { x: 30, y: 80 }), ['Space']);
});
