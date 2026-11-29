/**
 * A game's touch layout: the module's controls with the layout's changes (hidden, side, place,
 * size, name), the changes an edit makes and nothing for what it left as it was, and a layout file
 * read keeping only what it can change.
 */
import { assertEquals } from '@std/assert';
import type { TouchControl } from '../ui/adapter.ts';
import { changesOf, laidOut, parsed, shown, sideBoxes, type Sides } from '../ui/layout.ts';

const button = (id: string, x: number, label = id.toUpperCase()): TouchControl => ({ kind: 'button', id, x, y: 100, size: 36, key: `Key${label}`, label });

const sides: Sides = {
  left: [{ kind: 'dpad', id: 'dpad', x: 50, y: 96, size: 84, keys: { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' } }, button('select', 50)],
  right: [button('b', 30), button('a', 72), { kind: 'button', x: 50, y: 188, size: 30, key: 'F4', label: 'Load' }],
};

Deno.test('a layout hides, moves, sizes and names the controls it names, and leaves the rest', () => {
  const placed = laidOut(sides, { select: { hidden: true }, b: { label: 'Jump', size: 44 }, a: { side: 'left', y: 40 } });
  const { left, right } = shown(placed);
  assertEquals(left.map((each) => each.id), ['dpad', 'a']);
  assertEquals(right.map((each) => each.kind === 'button' ? each.label : ''), ['Jump', 'Load']);
  assertEquals(right[0].size, 44);
  assertEquals(left[1].y, 40);
});

Deno.test('a layout may place a control past its side, over the game, but not off the frame, and at a size it can be drawn at', () => {
  const [, , b, a] = laidOut(sides, { b: { x: -150, y: 260, size: 140 }, a: { x: 900, y: -900, size: 400 } });
  assertEquals([b.control.x, b.control.y, b.control.size], [-150, 260, 140]);
  assertEquals([a.control.x, a.control.y, a.control.size], [300, -100, 160]);
});

Deno.test("each side sees its half of the frame, its side in the strip beside the game at the strip's scale", () => {
  // A phone on its side, a 4:3 game: strips of 183 pixels, the side 100 units across them.
  const phone = sideBoxes(915, 412, { width: 640, height: 480 });
  assertEquals(Math.round(phone.strip), 183);
  assertEquals(Math.round(phone.stripUnits), 100);
  assertEquals(phone.left.x, 0);
  assertEquals(Math.round(phone.left.width), 250);
  assertEquals(Math.round(phone.right.x), -150);
  // A 4:3 tablet: no room beside the game, so the strips stand over its edges, the side as tall as fits.
  const tablet = sideBoxes(1024, 768, { width: 640, height: 480 });
  assertEquals(tablet.strip, 150);
  assertEquals(tablet.left.x, 0);
  assertEquals(Math.round(tablet.left.y), -156);
});

Deno.test('an edit changes only what differs from the module, and a control without an id not at all', () => {
  const placed = laidOut(sides, {});
  placed[1] = { ...placed[1], hidden: true };
  placed[2] = { ...placed[2], control: { ...placed[2].control, x: 33.4, label: 'Jump' } as TouchControl };
  placed[4] = { ...placed[4], hidden: true };
  assertEquals(changesOf(sides, placed), { select: { hidden: true }, b: { x: 33, label: 'Jump' } });
  assertEquals(changesOf(sides, laidOut(sides, {})), {});
});

Deno.test('a layout file keeps only the changes it can make', () => {
  assertEquals(parsed('{"a":{"hidden":true,"side":"up","x":"3","label":"  Fire "},"b":7,"c":{"size":20}}'), { a: { hidden: true, label: 'Fire' }, c: { size: 20 } });
  assertEquals(parsed('[]'), {});
});
