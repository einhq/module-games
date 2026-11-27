import type { GameEntry, MultiplayerSpec, ServerInfo } from '../lib/api.ts';
import type { RunningGame } from './adapter.ts';

/**
 * What the play page decides without the browser: the game an invitation is played with, the map a
 * host is offered first, the frame's shape, what a game that stopped says, and telling a game it is
 * stopped. Import-free but for the contract's types, so tests read it as it is.
 */

/** How many of the game's last printed lines an error shows: an engine that gives up prints why before it exits. */
export const LOG_TAIL = 6;

/** A frame's size in pixels, or the shape it is shown at. */
export type FrameSize = { width: number; height: number };

/** The frame's size before a game has drawn one, and its shape, when the adapter gives none (`GameAdapter.frame`). */
export const DEFAULT_FRAME: FrameSize = { width: 640, height: 480 };

/**
 * The width of a frame of `shape` as large as fits in its box (`container-type: size`): its whole
 * width, or its height times the shape. The frame's height follows from its `aspect-ratio`.
 */
export function frameWidth(shape: FrameSize): string {
  return `min(100cqw, calc(100cqh * ${shape.width} / ${shape.height}))`;
}

/**
 * Whether a frame `drawn` pixels wide, shown across `shownPixels` of the screen's, is drawn with
 * square pixels: shown larger than it is it keeps them, and a frame shown smaller is smoothed.
 */
export function pixelated(drawn: FrameSize, shownPixels: number): boolean {
  return drawn.width <= shownPixels;
}

/** An error a game stopped with and the last lines it printed, which say why when the game itself gave up. */
export function describe(error: unknown, lines: string[]): string {
  // An engine built with Emscripten that gives up ends with exit(1), which throws its ExitStatus,
  // not an Error; the lines before it say why.
  const exit = error as { name?: string; status?: number } | null;
  const message = error instanceof Error ? error.message : exit?.name === 'ExitStatus' ? `The game exited with status ${exit.status}` : String(error);
  return [message, ...lines].join('\n');
}

/**
 * The game here an invitation is played with, of the games of the module it names: the installed
 * game with the id the invitation names, of the same family; else an installed game of the same
 * family that has the invitation's map. A game without a family is of the same family as an
 * invitation without one.
 */
export function playedWith<G extends GameEntry>(games: G[], invited: { family?: string; game: string; map: string }): G | undefined {
  const candidates = games.filter((game) => game.state === 'installed' && (game.family ?? '') === (invited.family ?? ''));
  return candidates.find((game) => game.id === invited.game) ?? candidates.find((game) => game.maps?.includes(invited.map));
}

/** The map a host is offered first for a game that has `maps`: the first of the module's `defaultMaps` it has, else its first. */
export function firstMap(maps: string[], spec?: Pick<MultiplayerSpec, 'defaultMaps'>): string | undefined {
  return spec?.defaultMaps?.find((map) => maps.includes(map)) ?? maps[0];
}

/** What the module calls the mode `mode`; the mode as it is when the module does not name it. */
export function modeLabel(spec: Pick<MultiplayerSpec, 'modes'> | undefined, mode: string): string {
  return spec?.modes.find((each) => each.value === mode)?.label ?? mode;
}

/** The line Play says of a hosted game it enters: whose, on which map, how, and how many play. */
export function serverLine(server: ServerInfo, spec?: Pick<MultiplayerSpec, 'modes'>): string {
  return `On ${server.startedBy}'s server, ${server.map}, ${modeLabel(spec, server.mode).toLowerCase()}, ${server.players.length}/${server.maxPlayers} playing`;
}

/** The game whose id is `id` in the route of the page at `pathname`, `<route>/<id>`: the same route with `id` last. */
export function gamePath(pathname: string, id: string): string {
  return pathname.replace(/[^/]*$/, encodeURIComponent(id));
}

/** Tell `running`, if any, that it is stopped (`RunningGame.stop`); a game that fails to stop says so on the console. */
export function stopGame(running: RunningGame | null | undefined): void {
  try {
    running?.stop?.();
  } catch (error) {
    console.warn('the game did not stop', error);
  }
}
