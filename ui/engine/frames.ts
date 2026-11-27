/**
 * A game's frames in its worker: the `OffscreenCanvas` it draws on, taken as an `ImageBitmap` to
 * hand the page (transferred, not copied), whether the engine draws on it itself with WebGL or
 * leaves its frame as R, G, B, A bytes in its memory.
 */
export class FrameCanvas {
  readonly canvas: OffscreenCanvas;
  #pixels: OffscreenCanvasRenderingContext2D | undefined;

  constructor(width = 640, height = 480) {
    this.canvas = new OffscreenCanvas(width, height);
  }

  /** What the engine drew on `canvas` with a context of its own, WebGL or 2D: the canvas starts over for the next frame. */
  take(): ImageBitmap {
    return this.canvas.transferToImageBitmap();
  }

  /**
   * A frame of `width` by `height` whose R, G, B, A bytes start where `pixels` does, such as a view
   * of an engine's heap at its screen buffer (`new Uint8Array(HEAPU8.buffer, at)`): put on the
   * canvas, which takes its size, and taken. The bytes are read at once, so the heap may change
   * after.
   */
  rgba(pixels: ArrayBufferView<ArrayBuffer>, width: number, height: number): ImageBitmap {
    this.#pixels ??= this.canvas.getContext('2d') ?? undefined;
    if (!this.#pixels) throw new Error('the frame canvas has a context of another kind');
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    const bytes = new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, width * height * 4);
    this.#pixels.putImageData(new ImageData(bytes, width, height), 0, 0);
    return this.take();
  }
}
