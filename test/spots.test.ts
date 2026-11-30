/**
 * A spot, a part of the game's frame brought out to a side: drawn at its part's shape, tapped by the
 * nearest finger within a little of its edge, and laid out as the other controls are, by its id; one
 * that passes the finger through puts it over the place on the frame under it.
 */
import { assertEquals } from '@std/assert';
import type { TouchControl } from '../ui/adapter.ts';
import { laidOut, shown } from '../ui/layout.ts';
import { spotAt, spotHeight, spotPoint } from '../ui/touch.tsx';

const spot = (id: string, x: number, y: number): Extract<TouchControl, { kind: 'spot' }> => ({
  kind: 'spot',
  id,
  label: id,
  x,
  y,
  size: 44,
  spot: { x: 506, y: 358, width: 49, height: 41 },
});

Deno.test("a spot is as high as its part of the frame's shape", () => {
  assertEquals(spotHeight(spot('a', 50, 50)), 44 * 41 / 49);
});

Deno.test('a finger taps the nearest spot it is within reach of, and none past it', () => {
  const controls = [spot('a', 27, 85), spot('b', 73, 85), spot('c', 27, 132)];
  assertEquals(spotAt(controls, { x: 30, y: 90 })?.id, 'a');
  // Between two spots side by side, nearer the right one.
  assertEquals(spotAt(controls, { x: 52, y: 85 })?.id, 'b');
  // Just past the left one's edge, within its reach.
  assertEquals(spotAt(controls, { x: 3, y: 85 })?.id, 'a');
  assertEquals(spotAt(controls, { x: 27, y: 170 }), undefined);
  // A spot the game draws nowhere now (`RunningGame.spot`) is hidden, and tapped by no finger.
  assertEquals(spotAt(controls, { x: 30, y: 90 }, (spot) => spot.id !== 'a'), undefined);
});

Deno.test('a layout moves, sizes and hides a spot by its id, and leaves its name', () => {
  const placed = laidOut({ left: [spot('menu', 50, 24)], right: [spot('command-2', 27, 85)] }, {
    menu: { side: 'right', size: 60, label: 'Options' },
    'command-2': { hidden: true },
  });
  const { left, right } = shown(placed);
  assertEquals(left, []);
  assertEquals(right.map((each) => [each.id, each.size, each.kind === 'spot' ? each.label : '']), [['menu', 60, 'menu']]);
});

Deno.test("a finger on a spot that passes it through is over the place on the frame under it, kept within the spot's part", () => {
  const minimap: Extract<TouchControl, { kind: 'spot' }> = {
    kind: 'spot',
    id: 'minimap',
    label: 'Minimap',
    x: 50,
    y: 60,
    size: 80,
    spot: { x: 24, y: 24, width: 128, height: 128 },
    through: true,
  };
  const part = minimap.spot;
  // The spot's middle, its top left corner, and past its bottom right one.
  assertEquals(spotPoint(minimap, part, { x: 50, y: 60 }), { x: 24 + 63.5, y: 24 + 63.5 });
  assertEquals(spotPoint(minimap, part, { x: 10, y: 20 }), { x: 24, y: 24 });
  assertEquals(spotPoint(minimap, part, { x: 95, y: 110 }), { x: 151, y: 151 });
  // Where the game draws the part now, elsewhere on its frame.
  assertEquals(spotPoint(minimap, { ...part, x: 200 }, { x: 10, y: 20 }), { x: 200, y: 24 });
});
