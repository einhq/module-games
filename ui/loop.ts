import { type RefObject, useEffect, useRef, useState } from 'react';
import type { RunningGame } from './adapter.ts';

/**
 * Run `running` while it is set: `step()` on every animation frame, then its frame onto `canvas`
 * when it has drawn a new one, copied (`draw`) or painted (`paint`), the canvas as large as the
 * frame, which a game's video options may change; `onSize` hears each new size. A game that shows
 * its frames on an element of its own (`element`) is only stepped and sized. `onEnd` hears what
 * `step` threw when the game ended, Quit included, and the loop stops. A hidden page draws no
 * frames, so the game stands still while it is hidden.
 */
export function useGameLoop(
  running: RunningGame | null,
  canvas: RefObject<HTMLCanvasElement | null>,
  onEnd: (error: unknown) => void,
  onSize?: (width: number, height: number) => void,
): void {
  // The latest render's, so the loop is not started again for a callback written inline.
  const handlers = useRef({ onEnd, onSize });
  handlers.current = { onEnd, onSize };

  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!running || !context) return;
    // The canvas's size, and the image a game that draws copies its frame into.
    let shown: { width: number; height: number } | undefined;
    let image: ImageData | undefined;
    let drawn = -1;
    let request = 0;
    const step = () => {
      try {
        running.step();
      } catch (error) {
        handlers.current.onEnd(error);
        return;
      }
      const frames = running.frames();
      if (frames !== drawn) {
        drawn = frames;
        const [width, height] = [running.width(), running.height()];
        if (shown?.width !== width || shown?.height !== height) {
          shown = { width, height };
          handlers.current.onSize?.(width, height);
          if (!running.element) {
            context.canvas.width = width;
            context.canvas.height = height;
            image = running.paint ? undefined : context.createImageData(width, height);
          }
        }
        if (running.element) {
          // The game shows its frames itself.
        } else if (running.paint) running.paint(context);
        else if (image) {
          running.draw?.(image);
          context.putImageData(image, 0, 0);
        }
      }
      request = requestAnimationFrame(step);
    };
    request = requestAnimationFrame(step);
    return () => cancelAnimationFrame(request);
  }, [running]);
}

/** Show `running`'s own element (`RunningGame.element`) in `holder` while it runs, filling it. */
export function useGameElement(running: RunningGame | null, holder: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = running?.element;
    const node = holder.current;
    if (!element || !node) return;
    element.style.position = 'absolute';
    element.style.inset = '0';
    element.style.width = '100%';
    element.style.height = '100%';
    node.append(element);
    return () => element.remove();
  }, [running]);
}

/** A part of a frame, in its pixels. */
export type FrameView = { x: number; y: number; width: number; height: number };

/** How often the page asks a running game which part of its frame it shows (`RunningGame.view`), in milliseconds. */
const VIEW_MS = 200;

/**
 * The part of its frame `running` shows while `active` (`RunningGame.view`): none for the whole
 * frame, and none while not active. Asked every `VIEW_MS`, and given anew only when it changes.
 */
export function useGameView(running: RunningGame | null, active: boolean): FrameView | undefined {
  const [view, setView] = useState<FrameView>();
  useEffect(() => {
    if (!running?.view || !active) return void setView(undefined);
    const ask = () => {
      const now = running.view?.();
      setView((before) => now?.x === before?.x && now?.y === before?.y && now?.width === before?.width && now?.height === before?.height ? before : now && { ...now });
    };
    ask();
    const timer = setInterval(ask, VIEW_MS);
    return () => clearInterval(timer);
  }, [running, active]);
  return view;
}

/**
 * The style that shows `view` of a frame `frame` in an element that has the view's shape: the frame
 * as large as that makes it, moved so the view fills the element; the whole frame without a view.
 */
export function viewStyle(frame: { width: number; height: number }, view: FrameView | undefined): { left: string; top: string; width: string; height: string } {
  if (!view) return { left: '0', top: '0', width: '100%', height: '100%' };
  const percent = (value: number) => `${value * 100}%`;
  return {
    left: percent(-view.x / view.width),
    top: percent(-view.y / view.height),
    width: percent(frame.width / view.width),
    height: percent(frame.height / view.height),
  };
}

/**
 * Put `running`'s controls of its own (`RunningGame.overlay`) over `holder` while `shown`, filling
 * it above the frame and the sides' controls; hidden otherwise. Fingers go through it but for the
 * parts the game lets take them.
 */
export function useGameOverlay(running: RunningGame | null, holder: RefObject<HTMLElement | null>, shown: boolean): void {
  useEffect(() => {
    const overlay = running?.overlay;
    const node = holder.current;
    if (!overlay || !node) return;
    Object.assign(overlay.style, { position: 'absolute', inset: '0', zIndex: '2', pointerEvents: 'none' });
    node.append(overlay);
    return () => overlay.remove();
  }, [running]);
  useEffect(() => {
    const overlay = running?.overlay;
    if (overlay) overlay.style.display = shown ? '' : 'none';
  }, [running, shown]);
}
