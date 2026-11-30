/** The keys as a game's drawing names them, and the characters a US keyboard types. */
import { assertEquals } from '@std/assert';
import { keyLabel, keyName, typedCharacter, typingKeys } from '../ui/key-names.ts';

Deno.test('a key cap names a key shortly, and a tooltip in full', () => {
  const codes = ['KeyW', 'Digit7', 'ArrowUp', 'ShiftRight', 'ControlLeft', 'Numpad8', 'Enter', 'Space', 'Minus', 'F11'];
  assertEquals(codes.map(keyLabel), ['W', '7', '↑', '⇧', 'Ctrl', 'N8', '⏎', 'Space', '-', 'F11']);
  assertEquals(codes.map(keyName), ['W', '7', 'up arrow', 'right Shift', 'left Ctrl', 'numpad 8', 'Enter', 'Space', '-', 'F11']);
});

Deno.test('a key types its character, with Shift its other one, and the keypad and the console key type none', () => {
  assertEquals([typedCharacter('KeyA', false), typedCharacter('KeyA', true), typedCharacter('Digit2', true), typedCharacter('Space', true)], ['a', 'A', '@', ' ']);
  assertEquals([typedCharacter('Numpad5', false), typedCharacter('Backquote', false), typedCharacter('Enter', false)], [undefined, undefined, undefined]);
});

Deno.test("a character is typed by its key, with Shift for a capital or the key's other one, and an accent is left off", () => {
  assertEquals(['a', 'A', '7', '@', ' ', '_', 'é', 'Ö'].map(typingKeys), [
    ['KeyA'],
    ['ShiftLeft', 'KeyA'],
    ['Digit7'],
    ['ShiftLeft', 'Digit2'],
    ['Space'],
    ['ShiftLeft', 'Minus'],
    ['KeyE'],
    ['ShiftLeft', 'KeyO'],
  ]);
  assertEquals(['€', '😀', '\n'].map(typingKeys), [undefined, undefined, undefined]);
});
