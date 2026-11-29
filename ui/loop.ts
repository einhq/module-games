import { type RefObject, useEffect, useRef } from 'react';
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
