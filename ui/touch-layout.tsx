import { ActionIcon, Box, Button, Group, Paper, Text, TextInput } from '@mantine/core';
import { TablerIcon } from '@ein/ui/components';
import { fileUrl, shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { TouchControl } from './adapter.ts';
import { type Box as SideBox, changesOf, laidOut, layoutPath, parsed, type Placed, type Side, type Sides, SIZE, type TouchLayout } from './layout.ts';
import { ButtonShape, capture, DpadShape, type Point, SLIDER_WIDTH, SliderShape, spotHeight, SpotShape, useSideBoxes, viewBoxOf } from './touch.tsx';

/**
 * The layout of the game at `path` (`GameEntry.path`), read as the page shows the game, and `save`,
 * which keeps another for everyone: none when the layout changes nothing. Without a path, as for a
 * game not here yet, there is none.
 */
export function useTouchLayout(path: string | undefined): { layout: TouchLayout; save(layout: TouchLayout): Promise<void> } {
  const [layout, setLayout] = useState<TouchLayout>({});
  useEffect(() => {
    setLayout({});
    if (!path) return;
    let current = true;
    fetch(fileUrl(layoutPath(path)))
      .then((response) => response.ok ? response.text() : '{}')
      .then((text) => current && setLayout(parsed(text)))
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [path]);
  const save = useCallback(async (next: TouchLayout) => {
    if (!path) return;
    const file = layoutPath(path);
    await execCommand(`rm -f ${shq(file)}`);
    if (Object.keys(next).length) {
      const response = await fetch(fileUrl(file), { method: 'PUT', body: JSON.stringify(next, null, 2) + '\n' });
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    }
    setLayout(next);
  }, [path]);
  return { layout, save };
}

/** How far past a control's edge a tap still picks it in the editor, of its size. */
const PICK = 1.15;

/** The longest name a button is given. */
const NAME_MAX = 12;

/** Whether `at` is on `control`, as the editor picks one: within its round, its pill, its upright slider, or its spot of the frame. */
function onControl(control: TouchControl, at: Point): boolean {
  const dx = Math.abs(at.x - control.x);
  const dy = Math.abs(at.y - control.y);
  if (control.kind === 'dpad') return Math.hypot(dx, dy) <= (control.size / 2) * PICK;
  if (control.kind === 'slider') return dx <= (control.size * SLIDER_WIDTH / 2) * PICK && dy <= (control.size / 2) * PICK;
  if (control.kind === 'spot') return dx <= (control.size / 2) * PICK && dy <= (spotHeight(control) / 2) * PICK;
  const [rx, ry] = control.shape === 'pill' ? [control.size / 2, control.size / 4] : [control.size / 2, control.size / 2];
  return (dx / (rx * PICK)) ** 2 + (dy / (ry * PICK)) ** 2 <= 1;
}

/** The point on a side's drawing under a finger. */
function sidePoint(svg: SVGSVGElement, clientX: number, clientY: number): Point {
  const point = new DOMPoint(clientX, clientY).matrixTransform(svg.getScreenCTM()?.inverse());
  return { x: point.x, y: point.y };
}

/**
 * The game's touch controls laid out for everyone who plays it (`TouchLayout`), over the paused
 * game, each side over its half of the frame as it is played (`sideBoxes`): a finger drags a control
 * to another place on its half, beside the game or over it, and a tap picks one, which a panel
 * at the top then names (a button), sizes, hides or shows, and moves to the other side. Hidden
 * controls are drawn faint, to be shown again. **Done** hands the layout over, **Reset** goes back to
 * the module's, **Cancel** leaves it as it was. A control the module gives no `id` stays as it is.
 * Spots show their part of the paused game's frame, from `frame`.
 */
export function TouchEditor({ sides, layout, shape, frame, onDone, onCancel }: {
  sides: Sides;
  layout: TouchLayout;
  shape: { width: number; height: number };
  frame(): CanvasImageSource | null;
  onDone(layout: TouchLayout): void;
  onCancel(): void;
}) {
  const [placed, setPlaced] = useState<Placed[]>(() => laidOut(sides, layout));
  const [picked, setPicked] = useState<number | null>(null);
  const [measure, boxes] = useSideBoxes(shape);
  const drag = useRef<{ pointer: number; index: number; dx: number; dy: number } | null>(null);
  const change = (index: number, update: (each: Placed) => Placed) => setPlaced((now) => now.map((each, at) => at === index ? update(each) : each));
  const original = (id: string | undefined) => [...sides.left, ...sides.right].find((control) => control.id && control.id === id);

  const side = (which: Side, box: SideBox, strip: number) => {
    const onDown = (event: ReactPointerEvent<SVGSVGElement>) => {
      event.preventDefault();
      const at = sidePoint(event.currentTarget, event.clientX, event.clientY);
      // The topmost control under the finger: the last drawn.
      const index = placed.findLastIndex((each) => each.side === which && !!each.control.id && onControl(each.control, at));
      setPicked(index < 0 ? null : index);
      if (index < 0) return;
      capture(event.currentTarget, event.pointerId);
      drag.current = { pointer: event.pointerId, index, dx: placed[index].control.x - at.x, dy: placed[index].control.y - at.y };
    };
    const onMove = (event: ReactPointerEvent<SVGSVGElement>) => {
      const now = drag.current;
      if (!now || now.pointer !== event.pointerId) return;
      const at = sidePoint(event.currentTarget, event.clientX, event.clientY);
      change(now.index, (each) => ({
        ...each,
        control: {
          ...each.control,
          x: Math.min(box.x + box.width, Math.max(box.x, at.x + now.dx)),
          y: Math.min(box.y + box.height, Math.max(box.y, at.y + now.dy)),
        },
      }));
    };
    const onUp = (event: ReactPointerEvent<SVGSVGElement>) => {
      if (drag.current?.pointer === event.pointerId) drag.current = null;
    };
    return (
      <svg
        key={which}
        viewBox={viewBoxOf(box)}
        preserveAspectRatio='none'
        data-game-touch-edit={which}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        style={{
          position: 'absolute',
          top: 0,
          [which]: 0,
          width: '50%',
          height: '100%',
          overflow: 'visible',
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          WebkitTouchCallout: 'none',
          zIndex: 1,
        }}
      >
        {/* The strip beside the game, where the controls stand unless moved over it. */}
        <rect
          x={which === 'left' ? box.x : box.x + box.width - strip}
          y={box.y}
          width={strip}
          height={box.height}
          fill='none'
          stroke='rgba(255, 255, 255, 0.25)'
          strokeDasharray='3 3'
          vectorEffect='non-scaling-stroke'
          pointerEvents='none'
        />
        {placed.map((each, index) =>
          each.side !== which ? null : (
            <g key={index} opacity={each.hidden ? 0.3 : 1}>
              {each.control.kind === 'dpad'
                ? <DpadShape dpad={each.control} held={new Set()} />
                : each.control.kind === 'slider'
                ? <SliderShape slider={each.control} held={new Set()} />
                : each.control.kind === 'spot'
                ? <SpotShape spot={each.control} lit={false} frame={frame} />
                : <ButtonShape button={each.control} lit={false} />}
              {index === picked && <Ring control={each.control} />}
            </g>
          )
        )}
      </svg>
    );
  };

  const chosen = picked === null ? undefined : placed[picked];
  const before = original(chosen?.control.id);
  const resize = (by: number) =>
    picked !== null && change(picked, (each) => ({ ...each, control: { ...each.control, size: Math.min(SIZE.max, Math.max(SIZE.min, each.control.size + by)) } }));
  return (
    <>
      <span ref={measure} style={{ position: 'absolute', width: 0, height: 0 }} />
      {boxes && side('left', boxes.left, boxes.stripUnits)}
      {boxes && side('right', boxes.right, boxes.stripUnits)}
      {/* Not in a portal: only what is in the frame shows while it is fullscreen. */}
      <Box
        pos='absolute'
        top='max(8px, env(safe-area-inset-top))'
        left='50%'
        style={{ transform: 'translateX(-50%)', zIndex: 2, width: 'min(420px, 60%)' }}
        data-game-touch-editor
      >
        <Paper p='xs' radius='md' bg='rgba(20, 20, 24, 0.92)' withBorder>
          <Group gap='xs' justify='space-between' wrap='nowrap'>
            <Text size='sm' fw={600} c='gray.2'>Controls</Text>
            <Group gap={6} wrap='nowrap'>
              <Button size='compact-sm' variant='subtle' onClick={() => (setPlaced(laidOut(sides, {})), setPicked(null))} data-game-touch-reset>Reset</Button>
              <Button size='compact-sm' variant='default' onClick={onCancel}>Cancel</Button>
              <Button size='compact-sm' onClick={() => onDone(changesOf(sides, placed))} data-game-touch-done>Done</Button>
            </Group>
          </Group>
          {chosen && picked !== null
            ? (
              <Group gap={6} mt='xs' wrap='nowrap' data-game-touch-picked>
                {chosen.control.kind === 'button' && (
                  <TextInput
                    size='xs'
                    style={{ flex: 1 }}
                    aria-label='Name'
                    placeholder={before?.kind === 'button' ? before.label : ''}
                    maxLength={NAME_MAX}
                    value={chosen.control.label}
                    onChange={(event) => {
                      const label = event.currentTarget.value;
                      change(picked, (each) => each.control.kind === 'button' ? { ...each, control: { ...each.control, label } } : each);
                    }}
                    onBlur={() =>
                      // A name left empty is the module's again.
                      change(picked, (each) =>
                        each.control.kind === 'button' && !each.control.label.trim() && before?.kind === 'button'
                          ? { ...each, control: { ...each.control, label: before.label } }
                          : each)}
                    data-game-touch-name
                  />
                )}
                {chosen.control.kind === 'dpad' && <Text size='xs' c='gray.4' style={{ flex: 1 }}>D-pad</Text>}
                {chosen.control.kind === 'slider' && <Text size='xs' c='gray.4' style={{ flex: 1 }}>Slider</Text>}
                {chosen.control.kind === 'spot' && <Text size='xs' c='gray.4' style={{ flex: 1 }}>{chosen.control.label}</Text>}
                <ActionIcon variant='default' aria-label='Smaller' onClick={() => resize(-4)}>
                  <TablerIcon name='minus' size={16} />
                </ActionIcon>
                <ActionIcon variant='default' aria-label='Larger' onClick={() => resize(4)}>
                  <TablerIcon name='plus' size={16} />
                </ActionIcon>
                <ActionIcon
                  variant='default'
                  aria-label={chosen.hidden ? 'Show' : 'Hide'}
                  onClick={() => change(picked, (each) => ({ ...each, hidden: !each.hidden }))}
                  data-game-touch-hide
                >
                  <TablerIcon name={chosen.hidden ? 'eye' : 'eye-off'} size={16} />
                </ActionIcon>
                <ActionIcon
                  variant='default'
                  aria-label='To the other side'
                  onClick={() => change(picked, (each) => ({ ...each, side: each.side === 'left' ? 'right' : 'left' }))}
                >
                  <TablerIcon name='arrows-left-right' size={16} />
                </ActionIcon>
              </Group>
            )
            : <Text size='xs' c='gray.4' mt={4}>Drag a control to move it; tap one to name, size, hide or move it to the other side.</Text>}
        </Paper>
      </Box>
    </>
  );
}

/** The ring around the control picked in the editor. */
function Ring({ control }: { control: TouchControl }) {
  const pill = control.kind === 'button' && control.shape === 'pill';
  const [w, h] = pill
    ? [control.size, control.size / 2]
    : control.kind === 'slider'
    ? [control.size * SLIDER_WIDTH, control.size]
    : control.kind === 'spot'
    ? [control.size, spotHeight(control)]
    : [control.size, control.size];
  const pad = 3;
  return (
    <rect
      x={control.x - w / 2 - pad}
      y={control.y - h / 2 - pad}
      width={w + 2 * pad}
      height={h + 2 * pad}
      rx={control.kind === 'spot' ? pad : (h + 2 * pad) / 2}
      fill='none'
      stroke='var(--mantine-primary-color-filled)'
      strokeWidth={2}
      pointerEvents='none'
    />
  );
}
