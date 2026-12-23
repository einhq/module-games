/**
 * How the page keeps what a game writes: one write after the other, each answer read to its end
 * before the next goes out, so the browser's 64 KiB of keepalive writes in flight is never taken up
 * by writes already done (ein/core#1669). And where a screenshot of a game goes, by what name.
 */
import { assertEquals } from '@std/assert';
import { keeper, screenshotName, screenshotsFolder } from '../ui/saves.ts';
import { PATIENCE_MS } from '@ein/testing';

Deno.test("a screenshot goes to the game's folder of the home's .games/.screenshots, named by its local time without spaces", () => {
  assertEquals(screenshotsFolder('wren', 'doom', 'doom2'), '/home/wren/.games/.screenshots/doom/doom2');
  assertEquals(screenshotName(new Date(2026, 0, 5, 9, 3, 7)), '2026-01-05_09-03-07.png');
  assertEquals(screenshotName(new Date(2026, 0, 5, 9, 3, 7), 2), '2026-01-05_09-03-07_2.png');
});

Deno.test('keeper reads each answer before the next write', async () => {
  const events: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (input: RequestInfo | URL) => {
    const name = String(input).slice(String(input).lastIndexOf('/') + 1);
    events.push(`put ${name}`);
    const response = new Response('');
    const read = response.arrayBuffer.bind(response);
    response.arrayBuffer = () => (events.push(`read ${name}`), read());
    return Promise.resolve(response);
  };
  try {
    const errors: unknown[] = [];
    const keep = keeper('/home/x/.game/a', { pattern: /./, depth: 0 }, (error) => errors.push(error));
    keep({ files: [{ name: 'one.cfg', data: new Uint8Array(2016) }, { name: 'two.cfg', data: new Uint8Array(5138) }] });
    keep({ files: [{ name: 'save0.dsg', data: new Uint8Array(61384) }] });
    // The queue settles once both writes are kept, however busy the machine running the test is.
    for (const until = Date.now() + PATIENCE_MS; events.length < 6 && Date.now() < until;) await new Promise((done) => setTimeout(done, 10));
    assertEquals(errors, []);
    assertEquals(events, ['put one.cfg', 'read one.cfg', 'put two.cfg', 'read two.cfg', 'put save0.dsg', 'read save0.dsg']);
  } finally {
    globalThis.fetch = original;
  }
});
