import { typingKeys } from './key-names.ts';

/**
 * What a phone's keyboard types into the page's field for a game (`TouchKeyboard`), pressed on the
 * game as the keys of a US keyboard.
 */

/** How long each key of what is typed is held, and the pause after it, in milliseconds: a game that looks at its keys once a frame sees each. */
const KEY_MS = 20;

/**
 * What changed from `before` to `after` in a field typed into at its end: how many characters were
 * taken off it, and what was added after them. A word the keyboard corrects is the old word taken
 * off and the new one added.
 */
export function typedChange(before: string, after: string): { erase: number; text: string } {
  const [was, now] = [[...before], [...after]];
  let same = 0;
  while (same < was.length && same < now.length && was[same] === now[same]) same++;
  return { erase: was.length - same, text: now.slice(same).join('') };
}

/** The keys of what is typed, pressed in turn on the game (`key`): each with Shift where it takes it, and characters no key types left out. */
export class Typist {
  readonly #queue: string[][] = [];
  #timer: ReturnType<typeof setTimeout> | undefined;
  #held: string[] = [];

  constructor(private readonly key: (pressed: boolean, code: string) => void) {}

  /** Type `text`. */
  type(text: string): void {
    for (const character of text) {
      const keys = typingKeys(character);
      if (keys) this.#queue.push(keys);
    }
    this.#next();
  }

  /** Press `code` alone, `count` times: Backspace, Enter. */
  press(code: string, count = 1): void {
    for (let i = 0; i < count; i++) this.#queue.push([code]);
    this.#next();
  }

  /** Let go of a key held and type nothing more. */
  stop(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#queue.length = 0;
    this.#letGo();
  }

  #letGo(): void {
    for (const code of this.#held.toReversed()) this.key(false, code);
    this.#held = [];
  }

  #next(): void {
    if (this.#timer !== undefined) return;
    const keys = this.#queue.shift();
    if (!keys) return;
    this.#held = keys;
    for (const code of keys) this.key(true, code);
    this.#timer = setTimeout(() => {
      this.#letGo();
      this.#timer = setTimeout(() => {
        this.#timer = undefined;
        this.#next();
      }, KEY_MS);
    }, KEY_MS);
  }
}
