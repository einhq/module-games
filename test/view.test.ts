import { assertEquals } from '@std/assert';
import { viewStyle } from '../ui/loop.ts';

Deno.test('viewStyle: the whole frame without a view', () => {
  assertEquals(viewStyle({ width: 640, height: 480 }, undefined), { left: '0', top: '0', width: '100%', height: '100%' });
});

Deno.test('viewStyle: a strategy game’s map, its top 376 rows of 480, fills the holder', () => {
  const style = viewStyle({ width: 640, height: 480 }, { x: 0, y: 0, width: 640, height: 376 });
  assertEquals([style.left, style.top, style.width], ['0%', '0%', '100%']);
  // 480 rows over 376 of them: the frame reaches past the holder's bottom, where it is cut.
  assertEquals(Number.parseFloat(style.height).toFixed(2), (480 / 376 * 100).toFixed(2));
});

Deno.test('viewStyle: a view away from the corner moves the frame up and left', () => {
  assertEquals(viewStyle({ width: 400, height: 300 }, { x: 100, y: 50, width: 200, height: 100 }), { left: '-50%', top: '-50%', width: '200%', height: '300%' });
});
