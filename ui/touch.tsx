import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react';
import type { RunningGame, TouchControl } from './adapter.ts';
import { type Box, sideBoxes, type Sides } from './layout.ts';

/** How far from a button's middle a finger still presses it, in its radii: a finger between two close buttons presses both. */
const REACH = 1.3;

/** How far from a d-pad's middle a finger points it nowhere, in its half-size. */
const DEAD = 0.25;

/** How far along a direction a finger points the d-pad for that direction to be pressed: sin 22.5°, so each of the eight is a 45° slice. */
const SLICE = 0.383;

/** Whether `query` matches, rendering again as it changes; `fallback` where the browser cannot say. */
export function useMedia(query: string, fallback: boolean): boolean {
  const [list] = useState(() => globalThis.matchMedia?.(query));
  const [matches, setMatches] = useState(list?.matches ?? fallback);
  useEffect(() => {
    if (!list) return;
    const onChange = () => setMatches(list.matches);
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [list]);
  return matches;
}

/** Whether the page is played on a touch screen: its pointer is a finger, which does not hover. */
export const useTouchScreen = (): boolean => useMedia('(hover: none) and (pointer: coarse)', false);

/** Whether the window is wider than tall, as a phone turned on its side. */
export const useLandscape = (): boolean => useMedia('(orientation: landscape)', false);

/** Whether the screen stands landscape now: `screen.orientation`'s word, else the window's shape. */
const landscapeNow = (): boolean => screen.orientation?.type.startsWith('landscape') ?? innerWidth > innerHeight;

/** Turn the screen to landscape, where the browser lets a page while it is fullscreen (Chrome on Android); elsewhere nothing happens. */
export function lockLandscape(): void {
  const orientation = screen.orientation as (ScreenOrientation & { lock?(to: string): Promise<void> }) | undefined;
  void orientation?.lock?.('landscape').catch(() => undefined);
}

/**
 * Show `node` fullscreen and turn the screen to landscape, in the tap or the turn of the screen a
 * browser goes fullscreen in. `onRefused` hears when the browser refuses; a browser without
 * fullscreen for a page (Safari on an iPhone) leaves the page as it is.
 */
export function landscapeFullscreen(node: HTMLElement, onRefused?: () => void): void {
  if (document.fullscreenElement === node) return lockLandscape();
  void node.requestFullscreen?.({ navigationUI: 'hide' }).then(lockLandscape, () => onRefused?.());
}

/**
 * Call `onTurn` as the screen is turned, with whether it now stands landscape, in the event a
 * browser lets a page go fullscreen in without a tap: the window's `orientationchange`, where there
 * is one, else the screen's own. A change that leaves it as it was (portrait again) is no turn.
 */
export function useTurned(onTurn: (landscape: boolean) => void): void {
  const handler = useRef(onTurn);
  handler.current = onTurn;
  useEffect(() => {
    let was = landscapeNow();
    const onChange = () => {
      const now = landscapeNow();
      if (now === was) return;
      was = now;
      handler.current(now);
    };
    if ('onorientationchange' in globalThis) {
      globalThis.addEventListener('orientationchange', onChange);
      return () => globalThis.removeEventListener('orientationchange', onChange);
    }
    screen.orientation?.addEventListener('change', onChange);
    return () => screen.orientation?.removeEventListener('change', onChange);
  }, []);
}

/** How much of gravity, in m/s², lies along the screen's width when the phone is held upright against a screen kept landscape. */
const UPRIGHT = 7;

/** How long the phone is held so before it counts, so a tilt in play does not. */
const UPRIGHT_MS = 400;

/**
 * While `active`, call `onUpright` when the phone is held upright against its screen, which stays
 * landscape while the game is fullscreen (`lockLandscape`): gravity along the screen's width, by the
 * phone's motion sensors. Answers whether the phone says how it is held, which a browser tells a
 * page only over HTTPS and Safari only when asked; without it, turning the phone pauses nothing.
 */
export function useHeldUpright(active: boolean, onUpright: () => void): boolean {
  const handler = useRef(onUpright);
  handler.current = onUpright;
  const [sensed, setSensed] = useState(false);
  useEffect(() => {
    if (!active) return;
    let since = 0;
    const onMotion = (event: DeviceMotionEvent) => {
      const gravity = event.accelerationIncludingGravity;
      if (gravity?.x == null || gravity.y == null) return;
      setSensed(true);
      // The sensors' axes are the phone's own; a screen turned a quarter has its width along the phone's height.
      const turned = (screen.orientation?.angle ?? 0) % 180 !== 0;
      const [across, along] = turned ? [gravity.y, gravity.x] : [gravity.x, gravity.y];
      if (Math.abs(across) < UPRIGHT || Math.abs(along) > UPRIGHT / 2) return void (since = 0);
      since ||= event.timeStamp;
      if (event.timeStamp - since < UPRIGHT_MS) return;
      since = 0;
      handler.current();
    };
    globalThis.addEventListener('devicemotion', onMotion);
    return () => globalThis.removeEventListener('devicemotion', onMotion);
  }, [active]);
  return sensed;
}

export type Point = { x: number; y: number };
type Dpad = Extract<TouchControl, { kind: 'dpad' }>;

/** The keys of the directions a finger at `at` points `dpad` in: none in its middle, two at a diagonal; left and right none where the d-pad turns (`turning`). */
function directions(dpad: Dpad, at: Point): string[] {
  const dx = at.x - dpad.x;
  const dy = at.y - dpad.y;
  const length = Math.hypot(dx, dy);
  if (length < DEAD * dpad.size / 2) return [];
  const pressed: string[] = [];
  if (dx / length > SLICE && !dpad.turn) pressed.push(dpad.keys.right);
  if (dx / length < -SLICE && !dpad.turn) pressed.push(dpad.keys.left);
  if (dy / length > SLICE) pressed.push(dpad.keys.down);
  if (dy / length < -SLICE) pressed.push(dpad.keys.up);
  return pressed;
}

/** How far from its middle a turning d-pad or a slider does nothing, of how far its knob goes. */
const STILL = 0.15;

/** How fast a control goes with its knob `out` of the way to where it stops, either way: none within `STILL`, then the square of the rest, to all of `most` where the knob stops and past it. */
function speed(out: number, most: number): number {
  const past = Math.min(1, Math.max(0, (Math.abs(out) - STILL) / (1 - STILL)));
  return Math.sign(out) * past * past * most;
}

/**
 * How fast a finger at `at` turns `dpad`, in the mouse's movement a second, right positive: none
 * in its middle, then faster the further out (`speed`), its `turn` where the knob stops, so that
 * near the middle it turns slowly enough to aim; a finger towards a corner turns as far as it is out
 * sideways while it walks.
 */
export function turning(dpad: Dpad, at: Point): number {
  if (!dpad.turn) return 0;
  return speed((at.x - dpad.x) / ((dpad.size / 2) * KNOB_TRAVEL), dpad.turn);
}

type Slider = Extract<TouchControl, { kind: 'slider' }>;

/** A slider's width, of its height. */
export const SLIDER_WIDTH = 0.34;

/** How far aside from where it was put down a finger on a slider holds its `left` or `right` key, of the slider's width. */
const SLIDER_ASIDE = 0.35;

/** How far a slider's knob goes from its middle, either way. */
const sliderTravel = (slider: Slider): number => slider.size / 2 - (slider.size * SLIDER_WIDTH) / 2;

/**
 * How fast a finger at `at` looks with `slider`, in the mouse's movement a second, down positive:
 * none in its middle, then faster the further towards an end (`speed`), its `look` where the knob
 * stops.
 */
export function sliding(slider: Slider, at: Point): number {
  return speed((at.y - slider.y) / sliderTravel(slider), slider.look);
}

/** The key a finger on `slider` holds, put down at `from` and now at `at`: `left` or `right` once slid a little aside, else none. */
export function slidAside(slider: Slider, from: Point, at: Point): string[] {
  const aside = (at.x - from.x) / (slider.size * SLIDER_WIDTH);
  return aside > SLIDER_ASIDE ? [slider.keys.right] : aside < -SLIDER_ASIDE ? [slider.keys.left] : [];
}

/** The slider a finger put down at `at` is on: within its upright pill, a little past its edge. */
const sliderAt = (controls: TouchControl[], at: Point): Slider | undefined =>
  controls.find((control): control is Slider =>
    control.kind === 'slider' && Math.abs(at.x - control.x) <= (control.size * SLIDER_WIDTH / 2) * RIM && Math.abs(at.y - control.y) <= (control.size / 2) * RIM
  );

/** Keep finger `id`'s moves on `node` wherever it slides, where the browser lets it: it refuses while the pointer is locked, and the finger then still presses what it was put down on. */
export function capture(node: Element, id: number): void {
  try {
    node.setPointerCapture(id);
  } catch {
    // Refused: the moves go where the finger is.
  }
}

/** How long a finger may rest in a d-pad's middle and still tap its `center`, in milliseconds. */
const TAP_MS = 300;

/** How long a tap holds a d-pad's `center` key down, in milliseconds: long enough for a game's tic to see it. */
const TAP_HOLD_MS = 100;

/** How far past a d-pad's rim a finger put down still takes it, of its radius. */
const RIM = 1.1;

/** How far from its middle a d-pad's knob follows the finger, of its radius. */
export const KNOB_TRAVEL = 0.55;

/** The d-pad a finger put down at `at` is on: within its round. */
const dpadAt = (controls: TouchControl[], at: Point): Dpad | undefined =>
  controls.find((control): control is Dpad => control.kind === 'dpad' && Math.hypot(at.x - control.x, at.y - control.y) <= (control.size / 2) * RIM);

/** The finger a toggled-on button's `key` is held by: one of its own, below every pointer's. */
const toggleFinger = (key: string): number => -1_000_000 - [...key].reduce((sum, char, index) => sum + char.charCodeAt(0) * (index + 1), 0);

/** A slider's key among the knobs. */
const sliderKey = (slider: Slider): string => slider.id ?? `${slider.x},${slider.y}`;

/** Where a slider's knob is with the finger put down at `from` now at `at`: along it under the finger, aside as far as it was slid, within the slider. */
function sliderKnobAt(slider: Slider, from: Point, at: Point): Point {
  const half = sliderTravel(slider);
  const aside = (slider.size * SLIDER_WIDTH) / 2;
  return {
    x: slider.x + Math.min(aside, Math.max(-aside, at.x - from.x)),
    y: Math.min(slider.y + half, Math.max(slider.y - half, at.y)),
  };
}

/** A d-pad's key among the knobs. */
const dpadKey = (dpad: Dpad): string => dpad.id ?? `${dpad.x},${dpad.y}`;

/** Where a d-pad's knob is with the finger at `at`: under it, as far from the middle as the knob goes. */
function knobAt(dpad: Dpad, at: Point): Point {
  const [dx, dy] = [at.x - dpad.x, at.y - dpad.y];
  const length = Math.hypot(dx, dy);
  const most = (dpad.size / 2) * KNOB_TRAVEL;
  const k = length > most ? most / length : 1;
  return { x: dpad.x + dx * k, y: dpad.y + dy * k };
}

/**
 * The frame the sides are drawn over, measured from the element `measure` is given (one in the
 * frame), and how the sides are laid out over it for a game of `shape` (`sideBoxes`).
 */
export function useSideBoxes(shape: { width: number; height: number }): [(node: HTMLElement | null) => void, ReturnType<typeof sideBoxes> | undefined] {
  const [frame, setFrame] = useState<{ width: number; height: number }>();
  const [node, setNode] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const parent = node?.parentElement;
    if (!parent) return;
    const observer = new ResizeObserver(() => setFrame({ width: parent.clientWidth, height: parent.clientHeight }));
    observer.observe(parent);
    return () => observer.disconnect();
  }, [node]);
  const boxes = frame && frame.width > 0 && frame.height > 0 ? sideBoxes(frame.width, frame.height, shape) : undefined;
  return [setNode, boxes];
}

/** A side's view as a `viewBox`. */
export const viewBoxOf = (box: Box): string => `${box.x} ${box.y} ${box.width} ${box.height}`;

type Spot = Extract<TouchControl, { kind: 'spot' }>;

/** A spot's height, for its width `size`: its part of the frame's shape. */
export const spotHeight = (spot: Spot): number => spot.size * spot.spot.height / spot.spot.width;

/** How far past a spot's edge a finger still taps it, of its half-size: spots stand close, as a game's own buttons do. */
const SPOT_REACH = 1.15;

/** The spot a finger put down at `at` taps: the nearest one shown (`shown`) it is within reach of. */
export function spotAt(controls: TouchControl[], at: Point, shown: (spot: Spot) => boolean = () => true): Spot | undefined {
  let nearest: Spot | undefined;
  let best = Infinity;
  for (const control of controls) {
    if (control.kind !== 'spot' || !shown(control)) continue;
    const dx = Math.abs(at.x - control.x) / (control.size / 2);
    const dy = Math.abs(at.y - control.y) / (spotHeight(control) / 2);
    const far = Math.max(dx, dy);
    if (far <= SPOT_REACH && far < best) [nearest, best] = [control, far];
  }
  return nearest;
}

/** A spot's key among the lit ones. */
const spotKey = (spot: Spot): string => spot.id ?? `${spot.x},${spot.y}`;

type Rect = Spot['spot'];

/** Where `running` draws a spot's part of the frame now (`RunningGame.spot`): none while it draws it nowhere; the part its control names for a game that does not say. */
const spotNow = (running: RunningGame, spot: Spot): Rect | undefined => spot.id && running.spot ? running.spot(spot.id) : spot.spot;

/** The place on the frame a finger at `at` is over on `spot`, which shows `part` of it: kept within the part, the spot's edges its first and last pixels. */
export function spotPoint(spot: Spot, part: Rect, at: Point): Point {
  const along = (from: number, size: number) => Math.min(1, Math.max(0, from / size));
  return {
    x: part.x + along(at.x - (spot.x - spot.size / 2), spot.size) * (part.width - 1),
    y: part.y + along(at.y - (spot.y - spotHeight(spot) / 2), spotHeight(spot)) * (part.height - 1),
  };
}

/** The keys of the buttons a finger at `at` presses: each one it is within reach of. */
const buttonsAt = (controls: TouchControl[], at: Point, toggles = false): string[] =>
  controls.flatMap((control) => {
    if (control.kind !== 'button' || !!control.toggle !== toggles) return [];
    // A pill is as wide as its size and half as high, and reached as far past its ends as a round button's edge.
    const [rx, ry] = control.shape === 'pill' ? [control.size / 2, control.size / 4] : [control.size / 2, control.size / 2];
    const dx = (at.x - control.x) / (rx * REACH);
    const dy = (at.y - control.y) / (ry * REACH);
    return dx * dx + dy * dy <= 1 ? [control.key] : [];
  });

/**
 * The keys the fingers on the controls hold down: each finger's, a key held by two going up only
 * once both have let go, every one let go of at once when the controls go.
 */
class Fingers {
  readonly #held = new Map<number, string[]>();
  readonly #count = new Map<string, number>();

  constructor(private readonly running: RunningGame, private readonly onChange: (held: Set<string>) => void) {}

  /** Finger `id` now holds `keys`. */
  hold(id: number, keys: string[]): void {
    const before = this.#held.get(id) ?? [];
    for (const key of before) if (!keys.includes(key)) this.#up(key);
    let pressed = false;
    for (const key of keys) {
      if (before.includes(key)) continue;
      pressed = true;
      this.#count.set(key, (this.#count.get(key) ?? 0) + 1);
      if (this.#count.get(key) === 1) this.running.key(true, key);
    }
    if (keys.length) this.#held.set(id, keys);
    else this.#held.delete(id);
    // A short buzz for each press, where the phone has one.
    if (pressed) navigator.vibrate?.(10);
    this.onChange(new Set(this.#count.keys()));
  }

  release(): void {
    for (const id of [...this.#held.keys()]) this.hold(id, []);
  }

  #up(key: string): void {
    const count = (this.#count.get(key) ?? 1) - 1;
    if (count > 0) return void this.#count.set(key, count);
    this.#count.delete(key);
    this.running.key(false, key);
  }
}

/**
 * A game's touch controls (`GameTouch`), left and right of its frame: each side drawn over its half
 * of the frame (`sideBoxes`), its controls as large as fit in the strip beside the game, and one
 * placed past the strip standing over the game. The strips take every finger put down on them; over
 * the game only the controls do, the rest being the game's. A finger put down on a d-pad steers it
 * until it is lifted, wherever it slides, its knob following it, and turns the game by the mouse at
 * each animation frame where the d-pad says `turn` (`turning`); one put down on a spot clicks the
 * game there, or is the game's on a spot that passes it through until it is lifted, and presses
 * nothing else until then; elsewhere it presses the buttons under it
 * as it slides. With `look`, a finger dragged over the game between the strips moves the mouse that
 * far for each pixel (`GameTouch.look`). The spots' faces are copied from `frame`, the canvas the
 * game's frame is on.
 */
export function TouchSides({ controls, running, shape, look, frame }: {
  controls: Sides;
  running: RunningGame;
  shape: { width: number; height: number };
  look?: number;
  frame(): CanvasImageSource | null;
}) {
  const [held, setHeld] = useState<Set<string>>(() => new Set());
  // The spot each finger was put down on, lit until it is lifted; and where on the frame each one on a
  // spot that passes it through was last (`RunningGame.finger`).
  const spotting = useRef(new Map<number, Spot>());
  const passing = useRef(new Map<number, Point>());
  const [lit, setLit] = useState<ReadonlySet<string>>(() => new Set());
  // Where each d-pad's knob is while a finger steers it, by the d-pad's id or place: the controls are given afresh each render.
  const [knobs, setKnobs] = useState<ReadonlyMap<string, Point>>(() => new Map());
  const [measure, boxes] = useSideBoxes(shape);
  const fingers = useRef<Fingers | null>(null);
  // The d-pad each finger was put down on, and how fast each turns the game by the mouse; when one
  // put down in a d-pad's middle was, while it stays there; the slider each finger was put down on,
  // and where; and how fast each looks.
  const steering = useRef(new Map<number, Dpad>());
  const turns = useRef(new Map<number, number>());
  const tapping = useRef(new Map<number, number>());
  const sliders = useRef(new Map<number, { slider: Slider; from: Point }>());
  const looks = useRef(new Map<number, number>());
  // Where each slider's knob is while a finger is on it.
  const [sliderKnobs, setSliderKnobs] = useState<ReadonlyMap<string, Point>>(() => new Map());
  useEffect(() => {
    const now = new Fingers(running, setHeld);
    fingers.current = now;
    let last = performance.now();
    let frame = requestAnimationFrame(function turn(time) {
      const seconds = Math.min(time - last, 100) / 1000;
      const across = [...turns.current.values()].reduce((sum, each) => sum + each, 0);
      const along = [...looks.current.values()].reduce((sum, each) => sum + each, 0);
      if (across || along) running.mouse(across * seconds, along * seconds);
      last = time;
      frame = requestAnimationFrame(turn);
    });
    return () => {
      cancelAnimationFrame(frame);
      now.release();
      fingers.current = null;
      steering.current.clear();
      turns.current.clear();
      tapping.current.clear();
      sliders.current.clear();
      looks.current.clear();
      spotting.current.clear();
      for (const [id, at] of passing.current) running.finger?.(id, 'up', at.x, at.y);
      passing.current.clear();
      setKnobs(new Map());
      setSliderKnobs(new Map());
      setLit(new Set());
    };
  }, [running]);
  const lightSpots = () => setLit(new Set([...spotting.current.values()].map(spotKey)));
  const knob = (dpad: Dpad, at: Point | undefined) =>
    setKnobs((now) => {
      const next = new Map(now);
      if (at) next.set(dpadKey(dpad), knobAt(dpad, at));
      else next.delete(dpadKey(dpad));
      return next;
    });

  const side = (which: 'left' | 'right', box: Box, strip: number) => {
    const placed = controls[which];
    const at = (event: ReactPointerEvent<SVGSVGElement>): Point => {
      const matrix = event.currentTarget.getScreenCTM()?.inverse();
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix);
      return { x: point.x, y: point.y };
    };
    const press = (event: ReactPointerEvent<SVGSVGElement>, down: boolean) => {
      event.preventDefault();
      const point = at(event);
      const id = event.pointerId;
      if (down) {
        capture(event.currentTarget, id);
        const spot = spotAt(placed, point, (each) => !!spotNow(running, each));
        const rect = spot && spotNow(running, spot);
        if (spot && rect) {
          spotting.current.set(id, spot);
          lightSpots();
          navigator.vibrate?.(10);
          if (!spot.through) return running.click?.(rect.x + rect.width / 2, rect.y + rect.height / 2);
          const on = spotPoint(spot, rect, point);
          if (!running.finger) return running.click?.(on.x, on.y);
          passing.current.set(id, on);
          return running.finger(id, 'down', on.x, on.y);
        }
      }
      const spotted = spotting.current.get(id);
      if (spotted) {
        const rect = passing.current.has(id) && spotNow(running, spotted);
        if (rect) {
          const on = spotPoint(spotted, rect, point);
          passing.current.set(id, on);
          running.finger?.(id, 'move', on.x, on.y);
        }
        return;
      }
      if (down) {
        const dpad = dpadAt(placed, point);
        const slider = dpad ? undefined : sliderAt(placed, point);
        if (dpad) steering.current.set(id, dpad);
        if (dpad?.center && directions({ ...dpad, turn: undefined }, point).length === 0) tapping.current.set(id, event.timeStamp);
        if (slider) sliders.current.set(id, { slider, from: point });
      }
      const dpad = steering.current.get(id);
      const slid = sliders.current.get(id);
      if (dpad) {
        knob(dpad, point);
        if (dpad.turn) turns.current.set(id, turning(dpad, point));
        if (directions({ ...dpad, turn: undefined }, point).length) tapping.current.delete(id);
        return fingers.current?.hold(id, directions(dpad, point));
      }
      if (slid) {
        setSliderKnobs((now) => new Map(now).set(sliderKey(slid.slider), sliderKnobAt(slid.slider, slid.from, point)));
        looks.current.set(id, sliding(slid.slider, point));
        return fingers.current?.hold(id, slidAside(slid.slider, slid.from, point));
      }
      // A toggle flips as a finger is put down on it, its key held by a finger of its own while on.
      if (down) {
        for (const key of buttonsAt(placed, point, true)) fingers.current?.hold(toggleFinger(key), held.has(key) ? [] : [key]);
      }
      fingers.current?.hold(id, buttonsAt(placed, point));
    };
    const lift = (event: ReactPointerEvent<SVGSVGElement>) => {
      const id = event.pointerId;
      const spotted = spotting.current.get(id);
      if (spotted) {
        spotting.current.delete(id);
        const last = passing.current.get(id);
        if (last) {
          passing.current.delete(id);
          // Lifted where it is, or where it was last should the game have hidden the spot meanwhile.
          const rect = spotNow(running, spotted);
          const on = rect ? spotPoint(spotted, rect, at(event)) : last;
          running.finger?.(id, 'up', on.x, on.y);
        }
        return lightSpots();
      }
      const dpad = steering.current.get(id);
      const slid = sliders.current.get(id);
      if (dpad) knob(dpad, undefined);
      if (slid) {
        setSliderKnobs((now) => {
          const next = new Map(now);
          next.delete(sliderKey(slid.slider));
          return next;
        });
      }
      const tapped = tapping.current.get(id);
      steering.current.delete(id);
      turns.current.delete(id);
      tapping.current.delete(id);
      sliders.current.delete(id);
      looks.current.delete(id);
      fingers.current?.hold(id, []);
      // A quick tap that stayed in a d-pad's middle presses its `center`, and a slider let go its own,
      // each held a moment for the game to see.
      const center = dpad?.center && tapped !== undefined && event.timeStamp - tapped <= TAP_MS ? dpad.center.key : slid?.slider.center;
      if (center) {
        const tap = -1 - id;
        fingers.current?.hold(tap, [center]);
        setTimeout(() => fingers.current?.hold(tap, []), TAP_HOLD_MS);
      }
    };
    return (
      <svg
        key={which}
        viewBox={viewBoxOf(box)}
        preserveAspectRatio='none'
        data-game-touch={which}
        onPointerDown={(event) => press(event, true)}
        onPointerMove={(event) => event.buttons && press(event, false)}
        onPointerUp={lift}
        onPointerCancel={lift}
        style={{
          position: 'absolute',
          top: 0,
          [which]: 0,
          width: '50%',
          height: '100%',
          overflow: 'visible',
          // Over the game only the controls take a finger; the strip beside it takes every one.
          pointerEvents: 'none',
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          WebkitTouchCallout: 'none',
          zIndex: 1,
        }}
      >
        <rect
          x={which === 'left' ? box.x : box.x + box.width - strip}
          y={box.y}
          width={strip}
          height={box.height}
          fill='transparent'
          pointerEvents='all'
        />
        {placed.map((control, index) =>
          control.kind === 'dpad'
            ? <DpadShape key={index} dpad={control} held={held} knob={knobs.get(dpadKey(control))} />
            : control.kind === 'slider'
            ? <SliderShape key={index} slider={control} held={held} knob={sliderKnobs.get(sliderKey(control))} />
            : control.kind === 'spot'
            ? <SpotShape key={index} spot={control} lit={lit.has(spotKey(control))} frame={frame} where={() => spotNow(running, control)} />
            : <ButtonShape key={index} button={control} lit={held.has(control.key)} />
        )}
      </svg>
    );
  };
  return (
    <>
      <span ref={measure} style={{ position: 'absolute', width: 0, height: 0 }} />
      {look !== undefined && boxes && <TouchLook running={running} width={`${boxes.strip}px`} look={look} />}
      {boxes && side('left', boxes.left, boxes.stripUnits)}
      {boxes && side('right', boxes.right, boxes.stripUnits)}
    </>
  );
}

/** Between the sides, over the game: each finger dragged there moves the mouse `look` for each pixel it moves. */
function TouchLook({ running, width, look }: { running: RunningGame; width: string; look: number }) {
  // Where each finger on it was last.
  const last = useRef(new Map<number, Point>());
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const before = last.current.get(event.pointerId);
    if (!before) return;
    last.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const dx = (event.clientX - before.x) * look;
    const dy = (event.clientY - before.y) * look;
    if (dx || dy) running.mouse(dx, dy);
  };
  const lift = (event: ReactPointerEvent<HTMLDivElement>) => void last.current.delete(event.pointerId);
  return (
    <div
      data-game-touch='look'
      onPointerDown={(event) => {
        // Kept from the game as a click, which would ask for the mouse.
        event.preventDefault();
        capture(event.currentTarget, event.pointerId);
        last.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      }}
      onPointerMove={move}
      onPointerUp={lift}
      onPointerCancel={lift}
      style={{
        position: 'absolute',
        top: 0,
        bottom: 0,
        left: width,
        right: width,
        touchAction: 'none',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        WebkitTouchCallout: 'none',
      }}
    />
  );
}

const STROKE = 'rgba(255, 255, 255, 0.45)';
const FILL = 'rgba(255, 255, 255, 0.12)';
const LIT = 'rgba(255, 255, 255, 0.45)';

/**
 * A d-pad as a joystick: a round pad with an arrow towards each direction, lit while held, and a
 * knob in its middle, at `knob` while a finger steers it.
 */
export function DpadShape({ dpad, held, knob }: { dpad: Dpad; held: Set<string>; knob?: Point }) {
  const { x, y, size } = dpad;
  const r = size / 2;
  const reach = r * 0.74;
  const arrows: { key: string; ax: number; ay: number; glyph: string }[] = [
    { key: dpad.keys.up, ax: x, ay: y - reach, glyph: '▲' },
    { key: dpad.keys.down, ax: x, ay: y + reach, glyph: '▼' },
    { key: dpad.keys.left, ax: x - reach, ay: y, glyph: '◀' },
    { key: dpad.keys.right, ax: x + reach, ay: y, glyph: '▶' },
  ];
  const at = knob ?? { x, y };
  return (
    <g>
      <circle cx={x} cy={y} r={r} fill={FILL} stroke={STROKE} strokeWidth={1} pointerEvents='visiblePainted' />
      {arrows.map(({ key, ax, ay, glyph }) => (
        <text key={glyph} x={ax} y={ay} fill={held.has(key) ? '#fff' : STROKE} fontSize={size * 0.15} textAnchor='middle' dominantBaseline='central' pointerEvents='none'>
          {glyph}
        </text>
      ))}
      <circle cx={at.x} cy={at.y} r={r * 0.4} fill={knob ? LIT : 'rgba(255, 255, 255, 0.22)'} stroke={STROKE} strokeWidth={1} pointerEvents='none' />
      {dpad.center && (
        <text
          x={at.x}
          y={at.y}
          fill={held.has(dpad.center.key) ? '#fff' : STROKE}
          fontSize={labelSize(dpad.center.label, r * 0.8, size * 0.13)}
          fontWeight={600}
          textAnchor='middle'
          dominantBaseline='central'
          fontFamily='system-ui, sans-serif'
          pointerEvents='none'
        >
          {dpad.center.label}
        </text>
      )}
    </g>
  );
}

/**
 * A slider: an upright pill with an arrow up and down, its knob at `knob` while a finger is on it,
 * else in its middle, and the names of its `left` and `right` keys small at its sides, lit while held.
 */
export function SliderShape({ slider, held, knob }: { slider: Slider; held: Set<string>; knob?: Point }) {
  const { x, y, size, labels, keys } = slider;
  const w = size * SLIDER_WIDTH;
  const at = knob ?? { x, y };
  const side = (which: 'left' | 'right') => (
    <text
      x={x + (which === 'left' ? -1 : 1) * (w / 2 + 2)}
      y={y}
      fill={held.has(keys[which]) ? '#fff' : STROKE}
      fontSize={labelSize(labels[which], w * 1.2, w * 0.26)}
      fontWeight={600}
      textAnchor={which === 'left' ? 'end' : 'start'}
      dominantBaseline='central'
      fontFamily='system-ui, sans-serif'
      pointerEvents='none'
    >
      {labels[which]}
    </text>
  );
  return (
    <g>
      <rect x={x - w / 2} y={y - size / 2} width={w} height={size} rx={w / 2} fill={FILL} stroke={STROKE} strokeWidth={1} pointerEvents='visiblePainted' />
      <text x={x} y={y - size / 2 + w * 0.5} fill={STROKE} fontSize={w * 0.4} textAnchor='middle' dominantBaseline='central' pointerEvents='none'>▲</text>
      <text x={x} y={y + size / 2 - w * 0.5} fill={STROKE} fontSize={w * 0.4} textAnchor='middle' dominantBaseline='central' pointerEvents='none'>▼</text>
      <circle cx={at.x} cy={at.y} r={w * 0.42} fill={knob ? LIT : 'rgba(255, 255, 255, 0.22)'} stroke={STROKE} strokeWidth={1} pointerEvents='none' />
      {side('left')}
      {side('right')}
    </g>
  );
}

/** The size of a button's name: `most`, or smaller for a name too long for the button's width `w`. */
const labelSize = (label: string, w: number, most: number): number => Math.min(most, (w * 1.1) / Math.max(1, label.length));

/** A button: round or a pill, in its colour, with its name; full and ringed while held. */
export function ButtonShape({ button, lit }: { button: Extract<TouchControl, { kind: 'button' }>; lit: boolean }) {
  const { x, y, size, label, shape, color } = button;
  const pill = shape === 'pill';
  const [w, h] = pill ? [size, size / 2] : [size, size];
  return (
    <g pointerEvents='visiblePainted' opacity={lit ? 1 : 0.7}>
      <rect
        x={x - w / 2}
        y={y - h / 2}
        width={w}
        height={h}
        rx={h / 2}
        // Held, a button keeps its colour and is ringed, so it shows over the game as well as beside it.
        fill={color ?? (lit ? LIT : FILL)}
        stroke={lit ? '#fff' : STROKE}
        strokeWidth={lit ? 2.5 : 1}
      />
      <text
        x={x}
        y={y}
        fill='#fff'
        fontSize={labelSize(label, w, pill ? h * 0.55 : size * 0.4)}
        fontWeight={600}
        textAnchor='middle'
        dominantBaseline='central'
        fontFamily='system-ui, sans-serif'
      >
        {label}
      </text>
    </g>
  );
}

/**
 * A spot: its part of the game's frame, copied from `frame` at each animation frame and drawn
 * pixelated at the spot's size, edged, and ringed while a finger is on it. With `where`, the part is
 * where the game draws it now, and the spot is hidden while that is nowhere.
 */
export function SpotShape({ spot, lit, frame, where }: { spot: Spot; lit: boolean; frame(): CanvasImageSource | null; where?(): Rect | undefined }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const group = useRef<SVGGElement>(null);
  const { width, height } = spot.spot;
  useEffect(() => {
    let request = requestAnimationFrame(function copy() {
      const part = where ? where() : spot.spot;
      if (group.current) group.current.style.display = part ? '' : 'none';
      const source = frame();
      const context = canvas.current?.getContext('2d');
      if (part && source && context) context.drawImage(source, part.x, part.y, part.width, part.height, 0, 0, width, height);
      request = requestAnimationFrame(copy);
    });
    return () => cancelAnimationFrame(request);
  }, [frame, where, spot.spot, width, height]);
  const h = spotHeight(spot);
  const [left, top] = [spot.x - spot.size / 2, spot.y - h / 2];
  return (
    <g ref={group} pointerEvents='visiblePainted' opacity={lit ? 1 : 0.85}>
      <foreignObject x={left} y={top} width={spot.size} height={h} pointerEvents='none'>
        <canvas ref={canvas} width={width} height={height} aria-label={spot.label} style={{ display: 'block', width: '100%', height: '100%', imageRendering: 'pixelated' }} />
      </foreignObject>
      <rect x={left} y={top} width={spot.size} height={h} rx={2} fill='transparent' stroke={lit ? '#fff' : STROKE} strokeWidth={lit ? 2.5 : 1} />
    </g>
  );
}
