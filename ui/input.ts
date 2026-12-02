import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import type { RunningGame } from './adapter.ts';
import { lockLandscape } from './touch.tsx';

/**
 * The keys and mouse buttons a game holds down: each one the game took going down, so it goes up to
 * the game too, and every one of them let go of at once when the game loses the focus or the mouse,
 * where its own going up would never reach the game.
 */
export class HeldInput {
  readonly #keys = new Set<string>();
  readonly #buttons = new Set<number>();

  constructor(private readonly game: () => RunningGame | null) {}

  /**
   * The key `code` went down or up. Answers whether the game has it, which the page then keeps
   * from the shell: a key going down that the game takes, again while it is held (the browser's
   * repeat), and going up once held.
   */
  key(pressed: boolean, code: string): boolean {
    const game = this.game();
    if (!game) return false;
    if (!pressed) {
      if (!this.#keys.delete(code)) return false;
      game.key(false, code);
      return true;
    }
    if (this.#keys.has(code)) return true;
    if (!game.key(true, code)) return false;
    this.#keys.add(code);
    return true;
  }

  /** The mouse button `button` went down or up while the game has the mouse; answers whether the game has it, as `key` does. */
  button(pressed: boolean, button: number): boolean {
    const game = this.game();
    if (!game) return false;
    if (!pressed) {
      if (!this.#buttons.delete(button)) return false;
      game.button(false, button);
      return true;
    }
    if (this.#buttons.has(button)) return true;
    if (!game.button(true, button)) return false;
    this.#buttons.add(button);
    return true;
  }

  /** Let go of every key and button held. */
  release(): void {
    const game = this.game();
    for (const code of this.#keys) game?.key(false, code);
    for (const button of this.#buttons) game?.button(false, button);
    this.#keys.clear();
    this.#buttons.clear();
  }
}

/** How far, in pixels, the wheel turns between its steps after the first of a turn, as `WheelSteps` adds it up. */
const WHEEL_STEP_PX = 150;

/** How long without a `wheel` event ends a turn of the wheel, so the next event is a step of its own. */
const WHEEL_PAUSE_MS = 100;

/** The pixels of a line and of a page, for a `wheel` event that counts its turn in those (`deltaMode` 1 and 2). */
const WHEEL_MODE_PX = [1, 40, WHEEL_STEP_PX];

/**
 * The steps a game takes from the wheel's `wheel` events. Many wheels and browsers split one notch
 * into several events (a high-resolution wheel, smooth scrolling, a touchpad), so the first event of
 * a turn is a step and the ones after it add up to `WHEEL_STEP_PX` for each further step. A turn
 * ends when the wheel turns the other way or rests for `WHEEL_PAUSE_MS`.
 */
export class WheelSteps {
  #up = false;
  #at = -Infinity;
  #turned = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** The wheel turned `deltaY` in `deltaMode`'s unit, up for one below 0; answers how many steps the game takes from it. */
  turn(deltaY: number, deltaMode: number): number {
    const up = deltaY < 0;
    const time = this.now();
    const begins = up !== this.#up || time - this.#at > WHEEL_PAUSE_MS;
    this.#up = up;
    this.#at = time;
    if (begins) {
      this.#turned = 0;
      return 1;
    }
    this.#turned += Math.abs(deltaY) * (WHEEL_MODE_PX[deltaMode] ?? 1);
    const steps = Math.floor(this.#turned / WHEEL_STEP_PX);
    this.#turned -= steps * WHEEL_STEP_PX;
    return steps;
  }
}

/**
 * How long after the page itself went fullscreen or left it, or took or gave back the mouse, the
 * browser's own changes to them are the page's doing.
 */
const OWN_CHANGE_MS = 1000;

/**
 * How close to the browser taking the mouse back or leaving fullscreen an Escape the game had
 * counts as the one that did it, and how long the page waits for it.
 */
const ESCAPE_MS = 150;

/** Chromium's keyboard lock, which hands a fullscreen page keys the browser would take: Escape and F11 for the game. */
const keyboard = (navigator as Navigator & { keyboard?: { lock(codes?: string[]): Promise<void>; unlock(): void } }).keyboard;

/** What `useGameInput` answers: the line under the frame's states, and fullscreen. */
type GameInput = {
  /** Whether the game has the mouse. */
  locked: boolean;
  /** Whether the frame has the focus. */
  focused: boolean;
  /** Whether the frame is fullscreen. */
  fullscreen: boolean;
  /** Turn fullscreen on or off, in the click or key press a browser goes fullscreen in. */
  toggleFullscreen(): void;
};

/**
 * Whether a game may have the mouse (the browser's pointer lock): always with `pointer` true, only
 * `fullscreen` with `'fullscreen'`, and in either only while it `takes` it, as it does when it does
 * not say.
 */
export function mayHaveMouse(pointer: boolean | 'fullscreen', fullscreen: boolean, takes: boolean | undefined): boolean {
  return (pointer === true || (pointer === 'fullscreen' && fullscreen)) && (takes ?? true);
}

/**
 * Hand `running` the keys while `frame` has the focus, and with `pointer` the mouse while the game
 * has it (the browser's pointer lock), and show it fullscreen while it is to be.
 *
 * Fullscreen follows the game's `fullscreen()`, which its own video menu may set, or the page's own
 * wish for a game without one; F11 and `toggleFullscreen` turn it on and off. A browser goes
 * fullscreen only on a key or a click, so a game starts in the page, and a browser that leaves
 * fullscreen itself (Escape where there is no keyboard lock, Escape held down where there is) turns
 * the wish off. Fullscreen, Escape and F11 are the game's (the keyboard lock), and the game keeps the
 * mouse, its menus up or not, until fullscreen is turned off or the game ends.
 *
 * In the page a click on the frame gives the game the mouse, and the browser's Escape takes it back.
 * A game that says when its menu is up (`menu()`) has the mouse only while none is: the page gives
 * it back as a menu opens and takes it again as the menu closes, a click hands it over only then,
 * and an Escape the browser kept to take the mouse back, or to leave fullscreen, opens the game's
 * menu as the game's own Escape would.
 *
 * With `pointer` `'fullscreen'` the game has the mouse only while it is shown fullscreen: handed it as
 * it goes fullscreen, and in the page clicks are its own. A game that declines the mouse for a while
 * (`takesMouse`) is let go of it then, and handed it again fullscreen as it takes it.
 *
 * With `landscape`, a game played on a touch screen, going fullscreen turns the screen to landscape
 * too, where the browser lets a page, and the game never takes the mouse: a finger has none to lock,
 * and a locked pointer would keep the touch controls from following their fingers. A game the page showed fullscreen as it started (a tap on Play
 * on a touch screen) starts fullscreen.
 *
 * The listeners are on the window in the capture phase, so the shell's own (on the document, and
 * the window's bubbling phase) never see a key or button the game takes. A key with Meta held down
 * stays the browser's. Every key and button held is let go of when the window loses the focus, the
 * frame does, or the game the mouse.
 *
 * With `screenshot`, F8 is the page's, never the game's, and takes one as it goes down: of the
 * keys no browser or desktop takes, the one the games miss least (ein/core#1836).
 */
export function useGameInput(
  running: RunningGame | null,
  frame: RefObject<HTMLElement | null>,
  pointer: boolean | 'fullscreen',
  landscape = false,
  screenshot?: () => void,
): GameInput {
  const [locked, setLocked] = useState(false);
  const [focused, setFocused] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const toggle = useRef<(() => void) | null>(null);
  // Read as the key goes up, so the listeners stay as they are while the page's handler changes.
  const shoot = useRef(screenshot);
  shoot.current = screenshot;
  // Read as fullscreen is asked for, so a page that stops being a touch screen keeps the game as it is.
  const turns = useRef(landscape);
  turns.current = landscape;

  useEffect(() => {
    const node = frame.current;
    if (!running || !node) return;
    const held = new HeldInput(() => running);
    const wheel = new WheelSteps();
    const captured = () => document.pointerLockElement === node;
    const fullscreened = () => document.fullscreenElement === node;
    const inside = () => captured() || node.contains(document.activeElement);
    // The page's own wish for a game that has none.
    let wish = false;
    const wanted = () => running.fullscreen?.() ?? wish;
    const want = (on: boolean) => running.setFullscreen ? running.setFullscreen(on) : wish = on;
    // Until when the browser's changes to the pointer lock and fullscreen are the page's own doing.
    let own = 0;
    const ownChange = () => own = performance.now() + OWN_CHANGE_MS;
    // When the game last had Escape pressed.
    let escaped = -Infinity;
    // Whether a menu was up at the last look, whether the page has asked for fullscreen, and whether the game could have the mouse.
    let menu: boolean | undefined;
    let asked = false;
    let could: boolean | undefined;
    // Fullscreen counts from when the page asks for it: the browser hands over the mouse only in the click that asks.
    const lockable = () => mayHaveMouse(pointer, fullscreened() || asked, running.takesMouse?.());
    const capture = () => {
      if (lockable() && !turns.current && !captured()) void Promise.resolve(node.requestPointerLock()).catch(() => undefined);
    };
    const uncapture = () => {
      if (!captured()) return;
      ownChange();
      document.exitPointerLock();
    };
    // Bring the browser's fullscreen and pointer lock in line with the game.
    const sync = () => {
      if (wanted() !== asked) {
        asked = wanted();
        if (asked && !fullscreened()) {
          ownChange();
          // A browser takes up the key or click it goes fullscreen in, so the mouse is taken first.
          capture();
          node.requestFullscreen().then(() => {
            void keyboard?.lock(['Escape', 'F11']).catch(() => undefined);
            if (turns.current) lockLandscape();
            capture();
          }, () => {
            asked = false;
            want(false);
            if (running.menu?.()) uncapture();
          });
        } else if (!asked && fullscreened()) {
          ownChange();
          keyboard?.unlock();
          void document.exitFullscreen().catch(() => undefined);
        }
      }
      // A game that has the mouse only fullscreen, or not for a while, is handed it and lets it go as
      // that changes: fullscreen at once, in the page by a click.
      if (pointer === 'fullscreen' || running.takesMouse) {
        const now = lockable();
        if (now !== could) {
          could = now;
          if (!now) uncapture();
          else if (fullscreened()) capture();
        }
      }
      if (!running.menu) return;
      const up = running.menu();
      if (up === menu) return;
      // The mouse is handed over first by a click.
      const first = menu === undefined;
      menu = up;
      if (first || fullscreened()) return;
      if (up) uncapture();
      else if (inside()) capture();
    };
    toggle.current = () => {
      want(!wanted());
      sync();
      node.focus();
    };
    // The browser took the mouse back or left fullscreen on an Escape the game did not have, or as
    // the window lost the focus: the game opens its menu, as Escape would.
    const tookEscape = () => {
      const at = performance.now();
      if (!running.menu || at < own) return;
      setTimeout(() => {
        if (running.menu?.() || escaped > at - ESCAPE_MS) return;
        running.key(true, 'Escape');
        running.key(false, 'Escape');
      }, ESCAPE_MS);
    };
    const keep = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (!inside() || event.metaKey) return;
      // F11 shows the game fullscreen rather than the browser's window, and back.
      if (event.code === 'F11') {
        keep(event);
        if (!event.repeat) toggle.current?.();
        return;
      }
      // F8 takes a screenshot, when the player can take one, in place of the game's own F8.
      if (event.code === 'F8' && shoot.current) {
        keep(event);
        if (!event.repeat) shoot.current();
        return;
      }
      if (event.code === 'Escape') escaped = performance.now();
      if (held.key(true, event.code)) keep(event);
    };
    // A key the game holds goes up to it wherever the focus is by then.
    const onKeyUp = (event: KeyboardEvent) => {
      if ((event.code === 'F11' || (event.code === 'F8' && shoot.current)) && inside()) return keep(event);
      if (held.key(false, event.code)) keep(event);
    };
    const onMouseDown = (event: MouseEvent) => {
      if (!node.contains(event.target as Node)) return;
      if (!lockable()) return node.focus();
      // A click hands the game the mouse, in the page once its menus are closed; while it has the mouse the buttons are the game's.
      if (!captured()) {
        node.focus();
        if (fullscreened() || !running.menu?.()) capture();
        return;
      }
      if (held.button(true, event.button)) event.preventDefault();
    };
    const onMouseUp = (event: MouseEvent) => {
      if (held.button(false, event.button)) event.preventDefault();
    };
    const onMouseMove = (event: MouseEvent) => {
      if (captured()) running.mouse(event.movementX, event.movementY);
    };
    const onWheel = (event: WheelEvent) => {
      if (!captured() || event.deltaY === 0) return;
      event.preventDefault();
      for (let step = wheel.turn(event.deltaY, event.deltaMode); step > 0; step--) running.wheel(event.deltaY < 0);
    };
    const onContextMenu = (event: MouseEvent) => {
      if (node.contains(event.target as Node)) event.preventDefault();
    };
    const release = () => held.release();
    const onFocusIn = () => setFocused(true);
    const onFocusOut = () => {
      setFocused(false);
      release();
    };
    const onLockChange = () => {
      setLocked(captured());
      if (captured()) return;
      release();
      // Leaving fullscreen, the browser lets go of the mouse too, which in the page stays the game's
      // while no menu is up.
      if (performance.now() < own) {
        if (!running.menu?.()) capture();
        return;
      }
      tookEscape();
    };
    const onFullscreenChange = () => {
      setFullscreen(fullscreened());
      if (fullscreened()) return;
      keyboard?.unlock();
      // The browser left fullscreen itself: the game goes on in the page.
      if (asked) {
        asked = false;
        want(false);
      }
      tookEscape();
      if (running.menu?.()) uncapture();
      else if (performance.now() < own) capture();
    };
    // Shown fullscreen as it started, the game is to be.
    if (fullscreened()) {
      want(true);
      asked = true;
    }
    setFullscreen(fullscreened());
    let request = 0;
    const look = () => {
      sync();
      request = requestAnimationFrame(look);
    };
    request = requestAnimationFrame(look);
    setFocused(node.contains(document.activeElement));
    globalThis.addEventListener('keydown', onKeyDown, { capture: true });
    globalThis.addEventListener('keyup', onKeyUp, { capture: true });
    globalThis.addEventListener('contextmenu', onContextMenu, { capture: true });
    globalThis.addEventListener('blur', release);
    node.addEventListener('focusin', onFocusIn);
    node.addEventListener('focusout', onFocusOut);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    if (pointer) {
      document.addEventListener('pointerlockchange', onLockChange);
      globalThis.addEventListener('mousemove', onMouseMove, { capture: true });
      globalThis.addEventListener('wheel', onWheel, { capture: true, passive: false });
      globalThis.addEventListener('mouseup', onMouseUp, { capture: true });
    }
    globalThis.addEventListener('mousedown', onMouseDown, { capture: true });
    return () => {
      cancelAnimationFrame(request);
      globalThis.removeEventListener('keydown', onKeyDown, { capture: true });
      globalThis.removeEventListener('keyup', onKeyUp, { capture: true });
      globalThis.removeEventListener('contextmenu', onContextMenu, { capture: true });
      globalThis.removeEventListener('blur', release);
      node.removeEventListener('focusin', onFocusIn);
      node.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('pointerlockchange', onLockChange);
      globalThis.removeEventListener('mousemove', onMouseMove, { capture: true });
      globalThis.removeEventListener('wheel', onWheel, { capture: true });
      globalThis.removeEventListener('mouseup', onMouseUp, { capture: true });
      globalThis.removeEventListener('mousedown', onMouseDown, { capture: true });
      toggle.current = null;
      // The game has ended, or another one starts: the mouse and the screen go back to the page.
      if (captured()) document.exitPointerLock();
      if (fullscreened()) {
        keyboard?.unlock();
        void document.exitFullscreen().catch(() => undefined);
      }
      setLocked(false);
      setFullscreen(false);
    };
  }, [running, pointer]);

  const toggleFullscreen = useCallback(() => toggle.current?.(), []);
  return { locked, focused, fullscreen, toggleFullscreen };
}
