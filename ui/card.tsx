import { Box, Text } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { GameEntry } from '../lib/api.ts';
import type { GameAdapter, RunningGame } from './adapter.ts';
import { useGameElement, useGameLoop } from './loop.ts';
import { DEFAULT_FRAME, type FrameSize, frameWidth, gamesOf, stopGame } from './play.ts';

/**
 * A dashboard card of a game module's: a game of `adapter`'s (the `game` search parameter, else the
 * first one installed) on its own, as it plays when nobody does, its own demos one after the other.
 * Silent, since a page may make sound only after someone has clicked on it, and it takes no keys
 * and no mouse. A game that stops says so rather than freeze.
 */
export function DemoCard<G extends GameEntry>({ adapter }: { adapter: GameAdapter<G> }) {
  const [params] = useSearchParams();
  const id = params.get('game');
  const canvas = useRef<HTMLCanvasElement>(null);
  const [running, setRunning] = useState<RunningGame | null>(null);
  // The game the card plays until it stops it: when it ends, or the card plays another or goes.
  const owned = useRef<RunningGame | null>(null);
  const release = () => {
    stopGame(owned.current);
    owned.current = null;
  };
  const [problem, setProblem] = useState<string>();
  const [drawn, setDrawn] = useState<FrameSize>(adapter.frame ?? DEFAULT_FRAME);
  // The adapter's shape when it gives one, else each frame's own, as on the game's page.
  const shape = adapter.frame ?? drawn;

  useEffect(() => {
    let current = true;
    setRunning(null);
    setProblem(undefined);
    (async () => {
      const installed = (await gamesOf<G>(adapter.module)).filter((game) => game.state === 'installed');
      const game = id ? installed.find((each) => each.id === id) : installed[0];
      if (!game) {
        if (current) setProblem(id ? `There is no game ${id} here` : 'No games yet');
        return;
      }
      const started = await adapter.start({ game, log: () => undefined, kept: [], demo: true });
      if (!current) {
        stopGame(started);
        return;
      }
      owned.current = started;
      setRunning(started);
    })().catch((error) => {
      if (current) setProblem(error instanceof Error ? error.message : String(error));
    });
    return () => {
      current = false;
      release();
    };
  }, [adapter, id]);

  const holder = useRef<HTMLDivElement>(null);
  useGameElement(running, holder);
  useGameLoop(running, canvas, () => {
    // A game stopped before the loop let go of it is not the card's any more.
    if (owned.current !== running) return;
    release();
    setRunning(null);
    setProblem('The game stopped');
  }, (width, height) => setDrawn({ width, height }));

  return (
    <Box
      w='100%'
      h='100%'
      bg='#000'
      style={{ containerType: 'size', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', position: 'relative' }}
      data-game-state={problem ? 'error' : running ? 'running' : 'loading'}
    >
      {/* As large as the tile holds, at the frame's shape. */}
      <Box ref={holder} pos='relative' style={{ width: frameWidth(shape), aspectRatio: `${shape.width} / ${shape.height}`, flex: 'none' }}>
        <canvas
          ref={canvas}
          width={drawn.width}
          height={drawn.height}
          style={{ width: '100%', height: '100%', imageRendering: 'pixelated', display: running?.element ? 'none' : 'block' }}
        />
      </Box>
      {problem && <Text pos='absolute' c='gray.4' size='sm' ta='center' p='md' data-game-error>{problem}</Text>}
    </Box>
  );
}
