/**
 * How the page keeps the player's kept files of a game as the game and the Keys dialog write them,
 * which the keys' drawing reads.
 */
import { assertEquals } from '@std/assert';
import { keptFiles, withWritten } from '../ui/kept.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

Deno.test('a written file replaces its old bytes and leaves the others', () => {
  const files = new Map([['config.cfg', bytes('bind w +forward')], ['s0.sav', bytes('save')]]);
  const next = withWritten(files, { files: [{ name: 'config.cfg', data: bytes('bind e +forward') }] });
  assertEquals(new TextDecoder().decode(next.get('config.cfg')), 'bind e +forward');
  assertEquals(new TextDecoder().decode(next.get('s0.sav')), 'save');
  assertEquals(new TextDecoder().decode(files.get('config.cfg')), 'bind w +forward');
});

Deno.test("a slot's folder written replaces every file that was in it", () => {
  const files = new Map([['save/s1/game.ssv', bytes('old')], ['save/s1/base1.sav', bytes('old')], ['save/s2/game.ssv', bytes('other')]]);
  const next = withWritten(files, { folder: 'save/s1', files: [{ name: 'save/s1/game.ssv', data: bytes('new') }] });
  assertEquals([...next.keys()].sort(), ['save/s1/game.ssv', 'save/s2/game.ssv']);
});

Deno.test('files not read yet are undefined, then a missing one is null', () => {
  const write = () => {};
  const unread = keptFiles(undefined, write);
  assertEquals([unread.read, unread.file('keys.json'), unread.text('keys.json')], [false, undefined, undefined]);
  const read = keptFiles(new Map([['keys.json', bytes('{"a":"KeyX"}')]]), write);
  assertEquals([read.read, read.text('keys.json'), read.file('other.cfg'), read.text('other.cfg')], [true, '{"a":"KeyX"}', null, null]);
});
