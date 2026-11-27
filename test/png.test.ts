/**
 * A picture encoded as PNG reads back as one: the signature, a header of its size as 8-bit RGBA,
 * every chunk's CRC right, and the image data inflating to each row's filter byte 0 and its pixels.
 */
import { assertEquals, assertRejects } from '@std/assert';
import { crc32, encodePng, PNG_SIGNATURE, pngDataUrl } from '@games/png';

type Chunk = { type: string; data: Uint8Array; crc: number };

const chunksOf = (png: Uint8Array): Chunk[] => {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: Chunk[] = [];
  for (let at = PNG_SIGNATURE.length; at < png.length;) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    chunks.push({ type, data: png.subarray(at + 8, at + 8 + length), crc: view.getUint32(at + 8 + length) });
    assertEquals(view.getUint32(at + 8 + length), crc32(png.subarray(at + 4, at + 8 + length)), `${type}'s CRC`);
    at += 12 + length;
  }
  return chunks;
};

const inflate = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await new Response(new Blob([bytes.slice()]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());

Deno.test("CRC-32 is PNG's", () => {
  assertEquals(crc32(new TextEncoder().encode('IEND')), 0xae426082);
  assertEquals(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

Deno.test('a picture reads back from its PNG', async () => {
  const width = 3;
  const height = 2;
  const rgba = new Uint8Array(width * height * 4).map((_, index) => (index * 37) & 255);
  const png = await encodePng(width, height, rgba);
  assertEquals(png.subarray(0, 8), PNG_SIGNATURE);
  const chunks = chunksOf(png);
  assertEquals(chunks.map((chunk) => chunk.type), ['IHDR', 'IDAT', 'IEND']);
  const header = new DataView(chunks[0].data.buffer, chunks[0].data.byteOffset, 13);
  assertEquals([header.getUint32(0), header.getUint32(4)], [width, height]);
  assertEquals([...chunks[0].data.subarray(8)], [8, 6, 0, 0, 0]);
  const rows = await inflate(chunks[1].data);
  assertEquals(rows.length, height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    const row = rows.subarray(y * (width * 4 + 1));
    assertEquals(row[0], 0, `row ${y}'s filter`);
    assertEquals(row.subarray(1, 1 + width * 4), rgba.subarray(y * width * 4, (y + 1) * width * 4));
  }
  assertEquals(chunks[2].data.length, 0);
});

Deno.test('a data URL carries the same PNG', async () => {
  const rgba = new Uint8Array([255, 0, 0, 255]);
  const url = await pngDataUrl(1, 1, rgba);
  assertEquals(url.startsWith('data:image/png;base64,'), true);
  const bytes = Uint8Array.from(atob(url.slice('data:image/png;base64,'.length)), (char) => char.charCodeAt(0));
  assertEquals(bytes, await encodePng(1, 1, rgba));
});

Deno.test('pixels that are not the picture are refused', async () => {
  await assertRejects(() => encodePng(2, 2, new Uint8Array(15)), Error, 'has 16 bytes of pixels, not 15');
  await assertRejects(() => encodePng(0, 2, new Uint8Array()), Error, 'has no pixels');
});
