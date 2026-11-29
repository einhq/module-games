import { Box, Group, Text, UnstyledButton } from '@mantine/core';
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useState } from 'react';

/**
 * The pieces a game module draws its controller with (`GameKeys.Pad`): the drawing, 320 by 124,
 * its key caps, the names under them and the mouse; and for a controller whose keys change in the
 * Keys dialog, a key picked by a click and then given the next key pressed (`useKeyPicker`), and the
 * line under the drawing that says so.
 */

/** The size of the drawing, in the units its pieces are placed in. */
export const PAD_WIDTH = 320;
const PAD_HEIGHT = 124;

/** The attribute a piece the player picks to change its key carries, which a click elsewhere lets go of. */
const PICK = 'data-pad-pick';

/** A key's or a button's name in the drawing, in capitals, over whatever is behind it. */
export function PadName({ x, y, anchor = 'middle', children }: { x: number; y: number; anchor?: 'start' | 'middle' | 'end'; children: string }) {
  return (
    <text
      x={x}
      y={y}
      textAnchor={anchor}
      fontSize={8}
      fontWeight={700}
      fill='#c4c4d0'
      style={{ pointerEvents: 'none', letterSpacing: 0.4, paintOrder: 'stroke', stroke: 'rgba(0,0,0,0.55)', strokeWidth: 2.5 }}
    >
      {children.toUpperCase()}
    </text>
  );
}

/**
 * What makes an SVG group a piece the player picks to change its key, with `onPick`: a button they
 * click, or reach with Tab and press Enter or Space on, while no key is awaited for it. Nothing
 * without `onPick`.
 */
export function pickProps(onPick: (() => void) | undefined, waiting: boolean) {
  if (!onPick) return {};
  return {
    [PICK]: '',
    role: 'button',
    tabIndex: 0,
    style: { cursor: 'pointer', outline: 'none' },
    onClick: onPick,
    onKeyDown: (event: ReactKeyboardEvent<SVGGElement>) => {
      if (!waiting && (event.code === 'Enter' || event.code === 'Space')) {
        event.preventDefault();
        onPick();
      }
    },
  };
}

/**
 * A key cap at `x`,`y`, `w` wide: `label` on it (`—` without one, `?` while it waits for its new
 * key), `name` under it unless left out, `title` its tooltip. Dim when `dim`; lit while `waiting`;
 * with `onPick`, a button that picks it (`pickProps`).
 */
export function KeyCap(
  { id, x, y, w, label, name, title, dim, waiting = false, onPick }: {
    id: string;
    x: number;
    y: number;
    w: number;
    label: string | undefined;
    name?: string;
    title: string;
    dim?: boolean;
    waiting?: boolean;
    onPick?(): void;
  },
) {
  const shown = waiting ? '?' : label ?? '—';
  return (
    <g data-pad-key={id} opacity={dim && !waiting ? 0.5 : 1} aria-label={title} {...pickProps(onPick, waiting)}>
      <title>{onPick ? `${title}, click to change` : title}</title>
      <rect
        className='pad-shape'
        x={x}
        y={y}
        width={w}
        height={24}
        rx={4}
        fill='#2b2b30'
        stroke={waiting ? 'var(--mantine-primary-color-filled)' : '#55555e'}
        strokeWidth={waiting ? 3 : 1.5}
      />
      <text
        x={x + w / 2}
        y={y + 12}
        dy='0.36em'
        textAnchor='middle'
        fontSize={shown.length > 2 ? 9 : 13}
        fontWeight={700}
        fill='#fff'
        style={{ pointerEvents: 'none', fontFamily: 'var(--mantine-font-family-monospace)' }}
      >
        {shown}
      </text>
      {name !== undefined && <PadName x={x + w / 2} y={y + 33}>{name}</PadName>}
    </g>
  );
}

/**
 * The mouse at `x`,`y`, 86 by 116: what its left and right buttons do on them, and under them, with
 * `wheel`, its wheel and what turning it up and down does, the middle button's click (`middle`),
 * and `notes`, a line each; `foot` at its foot. Only what is given is drawn; `title` is its tooltip.
 */
export function MouseDrawing(
  { x, y, left, right, wheel, middle, notes = [], foot, title }: {
    x: number;
    y: number;
    left: string;
    right: string;
    wheel?: { up: string; down: string };
    middle?: string;
    notes?: string[];
    foot?: string;
    title: string;
  },
) {
  const w = 86;
  const h = 116;
  const mid = x + w / 2;
  const lines = [...wheel?.up ? [`▲ ${wheel.up}`] : [], ...wheel?.down ? [`▼ ${wheel.down}`] : [], ...notes];
  return (
    <g data-pad-mouse>
      <title>{title}</title>
      <rect x={x} y={y} width={w} height={h} rx={40} fill='#1f1f23' stroke='#55555e' strokeWidth={1.5} />
      <path d={`M ${x} ${y + 50} H ${x + w} M ${mid} ${y} V ${y + 50}`} stroke='#55555e' strokeWidth={1.5} />
      {wheel && <rect x={mid - 5} y={y + 12} width={10} height={24} rx={5} fill='#55555e' />}
      <PadName x={x + 21} y={y + 32}>{left}</PadName>
      <PadName x={x + w - 21} y={y + 32}>{right}</PadName>
      {lines.map((line, at) => <PadName key={line} x={mid} y={y + 66 + 13 * at}>{line}</PadName>)}
      {middle && <PadName x={mid} y={y + 95}>{`● ${middle}`}</PadName>}
      {foot && <PadName x={mid} y={y + 109}>{foot}</PadName>}
    </g>
  );
}

/** The drawing, `children` placed in its 320 by 124, and `below` it what an editable one says. A picked piece and one under the pointer are drawn brighter. */
export function PadDrawing({ children, below }: { children: ReactNode; below?: ReactNode }) {
  return (
    <Box data-game-pad style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
      <style>{`[${PICK}]:hover .pad-shape, [${PICK}]:focus-visible .pad-shape { filter: brightness(1.35); }`}</style>
      <svg
        viewBox={`0 0 ${PAD_WIDTH} ${PAD_HEIGHT}`}
        width='100%'
        style={{ display: 'block', overflow: 'visible', filter: 'drop-shadow(0 4px 10px rgba(0,0,0,0.45))' }}
      >
        {children}
      </svg>
      {below}
    </Box>
  );
}

/**
 * The piece picked to change its key, and `pick` to pick one or none. While one is picked the next key
 * pressed is its own, kept from the game and the page: Escape lets go, a key `takes` refuses is
 * passed over, and any other is handed to `onKey` with the piece, which is let go of. A click on
 * anything but a piece (`pickProps`) lets go as well.
 */
export function useKeyPicker<T>(onKey: (picked: T, code: string) => void, takes: (code: string) => boolean): [T | undefined, (picked: T | undefined) => void] {
  const [waiting, setWaiting] = useState<T>();
  useEffect(() => {
    if (waiting === undefined) return;
    const onDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.code === 'Escape') return setWaiting(undefined);
      if (!takes(event.code)) return;
      setWaiting(undefined);
      onKey(waiting, event.code);
    };
    const onPointer = (event: MouseEvent) => {
      if (!(event.target as Element).closest?.(`[${PICK}]`)) setWaiting(undefined);
    };
    globalThis.addEventListener('keydown', onDown, { capture: true });
    globalThis.addEventListener('mousedown', onPointer, { capture: true });
    return () => {
      globalThis.removeEventListener('keydown', onDown, { capture: true });
      globalThis.removeEventListener('mousedown', onPointer, { capture: true });
    };
  }, [waiting, onKey, takes]);
  return [waiting, setWaiting];
}

/**
 * The line under an editable drawing: while a key is awaited, for which piece (`waiting.name`) and the
 * key Escape keeps (`waiting.keeps`); else `idle`, how to change one, and Reset, with `onReset`, for
 * keys that differ from the game's own.
 */
export function PickerLine({ waiting, idle, onReset }: { waiting?: { name: string; keeps: string }; idle: string; onReset?(): void }) {
  return (
    <Group gap={8} wrap='nowrap' justify='center' style={{ minHeight: 18 }}>
      <Text
        size='xs'
        c={waiting ? 'white' : 'gray.3'}
        fw={waiting ? 600 : undefined}
        style={{ whiteSpace: 'nowrap', textShadow: '0 1px 3px rgba(0,0,0,0.9)' }}
        data-pad-hint
      >
        {waiting ? `Press the key for ${waiting.name}. Escape keeps ${waiting.keeps}.` : idle}
      </Text>
      {onReset && !waiting && (
        <UnstyledButton onClick={onReset} data-pad-reset>
          <Text size='xs' c='blue.3' td='underline'>Reset</Text>
        </UnstyledButton>
      )}
    </Group>
  );
}

/** The line under a drawing whose keys change in the game itself: where. */
export function PadNote({ children }: { children: ReactNode }) {
  return <Text size='xs' c='gray.3' ta='center' data-pad-hint>{children}</Text>;
}
