import { assertEquals } from '@std/assert';
import { mayHaveMouse } from '../ui/input.ts';

Deno.test('mayHaveMouse: a game the mouse plays has it always, unless it declines it', () => {
  assertEquals([mayHaveMouse(true, false, undefined), mayHaveMouse(true, true, undefined)], [true, true]);
  assertEquals(mayHaveMouse(true, true, false), false);
});

Deno.test('mayHaveMouse: a game that keeps its pointer to its frame has it only fullscreen, and while it takes it', () => {
  assertEquals(mayHaveMouse('fullscreen', false, undefined), false);
  assertEquals(mayHaveMouse('fullscreen', true, undefined), true);
  assertEquals(mayHaveMouse('fullscreen', true, true), true);
  // Its own controls over the screen, worked by the pointer itself.
  assertEquals(mayHaveMouse('fullscreen', true, false), false);
});

Deno.test('mayHaveMouse: a game without the pointer lock never has the mouse', () => {
  assertEquals(mayHaveMouse(false, true, true), false);
});
