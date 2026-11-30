/** The phone's keyboard: what its field gains and loses, and the keys that reach the game. */
import { assertEquals } from '@std/assert';
import { typedChange, Typist } from '../ui/typist.ts';

Deno.test('what a field gains is typed, what it loses erased, and a corrected word is both', () => {
  assertEquals(typedChange('  ', '  hi'), { erase: 0, text: 'hi' });
  assertEquals(typedChange('  hi', '  h'), { erase: 1, text: '' });
  assertEquals(typedChange('  teh', '  the '), { erase: 2, text: 'he ' });
  assertEquals(typedChange('  ', ' '), { erase: 1, text: '' });
});

Deno.test('the keys are pressed one after the other, Shift around a capital, and a character no key types is left out', async () => {
  const pressed: string[] = [];
  const typist = new Typist((down, code) => pressed.push(`${down ? '+' : '-'}${code}`));
  typist.type('A€b');
  typist.press('Backspace');
  const wanted = ['+ShiftLeft', '+KeyA', '-KeyA', '-ShiftLeft', '+KeyB', '-KeyB', '+Backspace', '-Backspace'];
  for (let waited = 0; pressed.length < wanted.length && waited < 2000; waited += 10) await new Promise((done) => setTimeout(done, 10));
  typist.stop();
  assertEquals(pressed, wanted);
});
