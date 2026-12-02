import { shq } from '@ein/ui/lib';
import { execCommand } from '@ein/ui/signals';
import type { GameModule, MultiplayerSpec, ServerInfo } from '../lib/api.ts';
import type { RunningGame } from './adapter.ts';

/** Whether `module` fetches its offered game `id`: one of its drop-in's offers, or with a fetch command of its own. */
export const fetchable = (module: GameModule | undefined, id: string): boolean => !!module && (!!module.fetch || !!module.offers?.some((offer) => offer.id === id));

/**
 * The games of the module `module` as its list command answers them (`games-of`); with `path`, only
 * the game there: what someone who opened a share link to it plays, who reads that game and nothing
 * else of the module's folder.
 */
export const gamesOf = <G>(module: string, path?: string): Promise<G[]> => execCommand<G[]>(`games-of ${shq(module)}${path === undefined ? '' : ` ${shq(path)}`}`);

/** The command that fetches the offered game `id` of the module `module` (`games-fetch`). */
export const fetchCommand = (module: string, id: string): string => `games-fetch ${shq(module)} ${shq(id)}`;

/**
 * What the play page decides without the browser: the map a host is offered first, the frame's
 * shape, what a game that stopped says, and telling a game it is paused or stopped. Import-free but
 * for the contract's types, so tests read it as it is.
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

/** The map a host is offered first for a game that has `maps`: the first of the module's `defaultMaps` it has, else its first. */
export function firstMap(maps: string[], spec?: Pick<MultiplayerSpec, 'defaultMaps'>): string | undefined {
  return spec?.defaultMaps?.find((map) => maps.includes(map)) ?? maps[0];
}

/** What the module calls the mode `mode`; the mode as it is when the module does not name it. */
export function modeLabel(spec: Pick<MultiplayerSpec, 'modes'> | undefined, mode: string): string {
  return spec?.modes.find((each) => each.value === mode)?.label ?? mode;
}

/** What ends a match in a hosted game, as its join button says it: `to 20 frags`, `15 min`, `to 20 frags or 15 min`; nothing when nothing does. */
export function limitsLine(limits: ServerInfo['limits']): string {
  const frags = limits?.frags ? `to ${limits.frags} frag${limits.frags === 1 ? '' : 's'}` : '';
  const minutes = limits?.minutes ? `${limits.minutes} min` : '';
  return frags && minutes ? `${frags} or ${minutes}` : frags || minutes;
}

/**
 * What the frame's join button says of a hosted game under whose it is: its map, how it is played,
 * what ends a match, how many play, and how many watch, those in it past as many as play; and
 * whether bots play too, who are not among those counted.
 */
export function serverLine(server: ServerInfo, spec?: Pick<MultiplayerSpec, 'modes'>): string {
  const playing = Math.min(server.players.length, server.maxPlayers);
  const watching = server.players.length - playing;
  const ends = limitsLine(server.limits);
  return `${server.map} · ${modeLabel(spec, server.mode).toLowerCase()}${ends ? ` ${ends}` : ''} · ${playing}/${server.maxPlayers} playing${
    watching > 0 ? ` · ${watching} watching` : ''
  }${server.bots ? ' · with bots' : ''}`;
}

/** The most hosted games the frame's foot has a join button of; the rest are under Multiplayer. */
export const JOINS_SHOWN = 3;

/** The height of the frame's play button and its padding, with the line saying how many more servers there are: what the join buttons leave room for. */
const JOINS_ROOM = 190;

/** The height a join button takes at the frame's foot, the gap above it included. */
const JOIN_HEIGHT = 60;

/** How many join buttons the frame's foot has in a frame `height` pixels high: as many as fit under the play button, at least one, at most `JOINS_SHOWN`. */
export function joinsFitting(height: number): number {
  return Math.max(1, Math.min(JOINS_SHOWN, Math.floor((height - JOINS_ROOM) / JOIN_HEIGHT)));
}

/**
 * The hosted games of `servers` there is a join button of, at the frame's foot and under
 * Multiplayer: those running, by when they were hosted, `first`, the one the page was opened to
 * join, before the rest.
 */
export function joinable(servers: ServerInfo[], first?: string): ServerInfo[] {
  const running = servers.filter((server) => server.state === 'running');
  return [...running.filter((server) => server.id === first), ...running.filter((server) => server.id !== first)];
}

/** Tell `running`, if any, whether the page holds it (`RunningGame.pause`); a game that fails to say so on the console. */
export function holdGame(running: RunningGame | null | undefined, held: boolean): void {
  try {
    running?.pause?.(held);
  } catch (error) {
    console.warn(`the game did not ${held ? 'pause' : 'go on'}`, error);
  }
}

/** Tell `running`, if any, that it is stopped (`RunningGame.stop`); a game that fails to stop says so on the console. */
export function stopGame(running: RunningGame | null | undefined): void {
  try {
    running?.stop?.();
  } catch (error) {
    console.warn('the game did not stop', error);
  }
}
