import type { GameTouch, TouchControl } from './adapter.ts';

/**
 * A game's touch layout: what the players of a game changed of its module's touch controls
 * (`GameTouch`), kept with the game for everyone who plays it, as its cover is. Each change is to
 * one control, by its `id`: hidden, on the other side, at another place, of another size, or named
 * for what it does in the game ("Jump" rather than "A").
 */

/** What a game's layout changes of one control. */
type ControlChange = { hidden?: boolean; side?: Side; x?: number; y?: number; size?: number; label?: string };

/** A game's layout: the changes by the controls' ids. */
export type TouchLayout = Record<string, ControlChange>;

export type Side = 'left' | 'right';

/** The controls of both sides, as the module gives them. */
export type Sides = ReturnType<GameTouch['controls']>;

/** A control as a game's layout has it: on its side, and whether it is hidden. */
export type Placed = { control: TouchControl; side: Side; hidden: boolean };

/** A side's width and height, which controls are placed on. */
const SIDE = { width: 100, height: 200 };

/** The smallest and largest a control is sized to. */
export const SIZE = { min: 16, max: 160 };

/**
 * How far from its side a layout may place a control, in the side's units: past the side's edge
 * towards the middle it stands over the game, as far as half the frame reaches on a wide screen.
 */
const PLACE = { x: { min: -200, max: SIDE.width + 200 }, y: { min: -100, max: SIDE.height + 100 } };

/** The narrowest strip beside the game a side is drawn in, in pixels: over the game's edge where the screen has less room beside it, as a tablet's 4:3 has. */
const TOUCH_SIDE_MIN = 150;

/** A side's view of the frame, in the side's units. */
export type Box = { x: number; y: number; width: number; height: number };

/**
 * How the sides are drawn over a frame `width` by `height` pixels for a game of `shape`: the strip
 * beside the game each side has (`strip` pixels, `stripUnits` in the side's units), and each side's view of its half of the frame,
 * its 100 by 200 side as large as fits in its strip and in the strip's middle, so a control placed
 * past the side's edge towards the middle stands over the game.
 */
export function sideBoxes(width: number, height: number, shape: { width: number; height: number }): { strip: number; stripUnits: number; left: Box; right: Box } {
  const game = Math.min(width, (height * shape.width) / shape.height);
  const strip = Math.min(width / 2, Math.max(TOUCH_SIDE_MIN, (width - game) / 2));
  const scale = Math.min(strip / SIDE.width, height / SIDE.height);
  const [w, h] = [width / 2 / scale, height / scale];
  // From the strip's outer edge to the side's, and from the frame's top to the side's.
  const inset = (strip / scale - SIDE.width) / 2;
  const y = -(h - SIDE.height) / 2;
  return { strip, stripUnits: strip / scale, left: { x: -inset, y, width: w, height: h }, right: { x: SIDE.width + inset - w, y, width: w, height: h } };
}

/** Where a game's layout is kept: in the game, beside its hosted games, so a share link to the game reaches it too. */
export const layoutPath = (game: string): string => `${game}/.touch.json`;

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** `sides` as `layout` has them: every control on its side, at its place and size, with its name. */
export function laidOut(sides: Sides, layout: TouchLayout): Placed[] {
  return (['left', 'right'] as const).flatMap((side) =>
    sides[side].map((control): Placed => {
      const change = control.id ? layout[control.id] : undefined;
      if (!change) return { control, side, hidden: false };
      const placed = {
        ...control,
        x: clamp(change.x ?? control.x, PLACE.x.min, PLACE.x.max),
        y: clamp(change.y ?? control.y, PLACE.y.min, PLACE.y.max),
        size: clamp(change.size ?? control.size, SIZE.min, SIZE.max),
      };
      if (placed.kind === 'button' && change.label) placed.label = change.label;
      return { control: placed, side: change.side ?? side, hidden: change.hidden === true };
    })
  );
}

/** The controls shown, by side. */
export function shown(placed: Placed[]): Sides {
  const visible = placed.filter((each) => !each.hidden);
  return {
    left: visible.filter((each) => each.side === 'left').map((each) => each.control),
    right: visible.filter((each) => each.side === 'right').map((each) => each.control),
  };
}

/** What `placed`, edited from `sides`, changes of them: only what differs, so a control left as it was has no change. */
export function changesOf(sides: Sides, placed: Placed[]): TouchLayout {
  const given = new Map((['left', 'right'] as const).flatMap((side) => sides[side].map((control) => [control.id, { control, side }] as const)));
  const layout: TouchLayout = {};
  for (const { control, side, hidden } of placed) {
    const before = control.id ? given.get(control.id) : undefined;
    if (!control.id || !before) continue;
    const change: ControlChange = {};
    if (hidden) change.hidden = true;
    if (side !== before.side) change.side = side;
    if (control.x !== before.control.x) change.x = Math.round(control.x);
    if (control.y !== before.control.y) change.y = Math.round(control.y);
    if (control.size !== before.control.size) change.size = control.size;
    if (control.kind === 'button' && before.control.kind === 'button' && control.label !== before.control.label) change.label = control.label;
    if (Object.keys(change).length) layout[control.id] = change;
  }
  return layout;
}

/** A layout read from its file, keeping only the changes it can make: a file someone wrote by hand may say anything. */
export function parsed(text: string): TouchLayout {
  const raw = JSON.parse(text) as unknown;
  const layout: TouchLayout = {};
  if (!raw || typeof raw !== 'object') return layout;
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const { hidden, side, x, y, size, label } = value as Record<string, unknown>;
    const change: ControlChange = {};
    if (hidden === true) change.hidden = true;
    if (side === 'left' || side === 'right') change.side = side;
    if (typeof x === 'number') change.x = x;
    if (typeof y === 'number') change.y = y;
    if (typeof size === 'number') change.size = size;
    if (typeof label === 'string' && label.trim()) change.label = label.trim();
    layout[id] = change;
  }
  return layout;
}
