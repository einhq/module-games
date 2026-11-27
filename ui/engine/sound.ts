/**
 * The timing of a game's sound between its worker and its page, as pure arithmetic: how much the
 * worker mixes at each tick (`SoundClock`), and the short queue the page plays it from
 * (`SoundQueue`). Sound is interleaved 16-bit stereo: a frame is two samples, left then right.
 */

/**
 * How many frames of sound are due at each tick: those of the wall-clock time since the last, at
 * `rate` frames a second, so the engine mixes as much as the page plays whatever the frame rate.
 * After a pause longer than `most` seconds (a hidden page) only `most` is due, and the clock goes
 * on from now.
 */
export class SoundClock {
  #at: number;

  constructor(readonly rate: number, start: number, readonly most = 0.25) {
    this.#at = start;
  }

  /** The frames due at `now` (milliseconds, as `performance.now()`), counted as mixed. */
  due(now: number): number {
    const most = Math.floor(this.rate * this.most);
    const count = Math.max(0, Math.min(Math.floor((now - this.#at) * this.rate / 1000), most));
    this.#at = count === most ? now : this.#at + count * 1000 / this.rate;
    return count;
  }
}

/**
 * The sound a page has from its game's worker and has not played yet. At most `most` frames are
 * kept: more would be late, and the oldest is dropped. Playing starts once a whole buffer more than
 * the page pulls at once is waiting, so a tick a little late leaves no gap, and stops again when
 * the queue runs dry, to wait for that much once more.
 */
export class SoundQueue {
  readonly #queue: Int16Array[] = [];
  #queued = 0;
  #playing = false;

  constructor(readonly most: number) {}

  /** The frames waiting. */
  get queued(): number {
    return this.#queued;
  }

  /** Add `samples`, interleaved stereo, dropping the oldest while more than `most` frames wait. */
  push(samples: Int16Array): void {
    if (samples.length === 0) return;
    this.#queue.push(samples);
    this.#queued += samples.length / 2;
    while (this.#queued > this.most) this.#queued -= this.#queue.shift()!.length / 2;
  }

  /** Fill `left` and `right` with the next frames, silence where there are none to play. */
  pull(left: Float32Array, right: Float32Array): void {
    if (!this.#playing && this.#queued >= left.length * 2) this.#playing = true;
    let i = 0;
    while (this.#playing && i < left.length && this.#queue.length > 0) {
      const head = this.#queue[0];
      const count = Math.min(left.length - i, head.length / 2);
      for (let j = 0; j < count; j++, i++) {
        left[i] = head[j * 2] / 32768;
        right[i] = head[j * 2 + 1] / 32768;
      }
      this.#queued -= count;
      if (count === head.length / 2) this.#queue.shift();
      else this.#queue[0] = head.subarray(count * 2);
    }
    if (i < left.length) this.#playing = false;
    left.fill(0, i);
    right.fill(0, i);
  }

  /** Drop everything waiting. */
  clear(): void {
    this.#queue.length = 0;
    this.#queued = 0;
    this.#playing = false;
  }
}
