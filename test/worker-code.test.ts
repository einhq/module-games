/** A worker's code is handed over as JavaScript, whichever it is written in: Deno keeps a file for good for each TypeScript blob it runs. */
import { assertEquals } from '@std/assert';
import { codeUrl } from '../lib/worker-code.ts';
import { fakeCommand, householdVfs, put } from './fake-command.ts';

Deno.test("TypeScript's URL is one of JavaScript, its types gone, and JavaScript's is the file as it is", async () => {
  const { vfs, dispose } = await householdVfs();
  const urls: string[] = [];
  try {
    const cmd = fakeCommand(vfs);
    await put(vfs, '/usr/modules/rover/lib/typed.ts', new TextEncoder().encode("import type { Nothing } from './nowhere.ts';\nexport const seats: number = 4;\n"));
    await put(vfs, '/usr/modules/rover/lib/plain.js', new TextEncoder().encode('export const seats = 5;\n'));

    const typed = await codeUrl(cmd, '/usr/modules/rover/lib/typed.ts', urls);
    const plain = await codeUrl(cmd, '/usr/modules/rover/lib/plain.js', urls);
    assertEquals(urls, [typed, plain]);
    for (const url of urls) assertEquals((await (await fetch(url)).blob()).type, 'text/javascript');
    assertEquals((await import(typed)).seats, 4);
    assertEquals(await (await fetch(plain)).text(), 'export const seats = 5;\n');
  } finally {
    urls.forEach((url) => URL.revokeObjectURL(url));
    await dispose();
  }
});
