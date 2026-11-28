import type { ComponentType } from 'react';
import type { GameEntry } from '../lib/api.ts';
import type { Network } from '../lib/net.ts';
import type { Kept, MusicSink, Written } from './engine/messages.ts';

export type { Kept, MusicSink, Written } from './engine/messages.ts';

/**
 * What a game module gives the games module to play its games with: its engine behind one
 * interface, which the play page (`GamePage`) and the dashboard's demo card (`DemoCard`) drive. The
 * page is the same for every game; the adapter says what differs.
 */
export type GameAdapter<G extends GameEntry = GameEntry> = {
  /** The module's name, as its drop-in's folder in `/etc/games.d` is named. */
  module: string;
  /** The module's name for its games, what the page says before it knows the game: `Star Rover`. */
  title: string;
  /** The module's games, with all the adapter needs to start one: its list command's answer. */
  list(): Promise<G[]>;
  /** Load the game's engine and files and start it. */
  start(options: StartOptions<G>): Promise<RunningGame>;
  /**
   * The line under the game's description, how the game is played: `The mouse looks and fires,
   * WASD moves, …`. Left out while the page shows the keys' panel (`keys`), which says the same.
   */
  help: string;
  /**
   * The game's controller with the player's keys on it, and the module's keys of its own, which the
   * page shows where a keyboard plays (`GameKeys`). None for a game whose keys `help` says.
   */
  keys?: GameKeys<G>;
  /** Whether a click on the game hands it the mouse (the browser's pointer lock), for a game the mouse plays. */
  pointer?: boolean;
  /**
   * The files of the player's own the game keeps in their saves folder (`savesFolder`): saved games
   * and settings, by their paths in it, which `pattern` matches, found `depth` folders deep. Those
   * `shared` matches as well are kept once for every game of the module, in the module's folder
   * of the player's (`~/.<module>`), as settings a player has whatever they play. None for a game
   * that keeps nothing.
   */
  kept?: { pattern: RegExp; depth: number; shared?: RegExp };
  /** Whether a game can be started on one of its maps (`StartOptions.map`), which the page then offers. */
  startsOnMap?: boolean;
  /**
   * The shape the game is always shown at, whatever size it draws at: an engine drawing 320 by 200
   * for a 4:3 screen gives 640 by 480. Without it the shape is each frame's own, starting at 640 by
   * 480, so a wider video mode the player picks shows wider.
   */
  frame?: { width: number; height: number };
};

/**
 * A game's keys as the page shows them where a keyboard plays: in a panel at the header's top right,
 * above its buttons, its controller drawn with the player's keys on its buttons, then the module's keys of its
 * own a row each, then the page's F11 Fullscreen, whose row is the fullscreen button; and in the
 * dialog Keys under ⋮ opens, where the controller is `editable`. Which keys the player has, and where
 * they keep them, is the module's.
 */
export type GameKeys<G extends GameEntry = GameEntry> = {
  /** The controller: to look at (`editable` false), or to change the keys in, a click on a button and then a key giving it that key. */
  Pad: ComponentType<{ game: G; editable: boolean }>;
  /** Whether `game` has a controller to draw; every game when left out. */
  has?(game: G): boolean;
  /** The module's keys of its own, beside the controller's: `{ key: 'F2', icon: 'device-floppy', label: 'Save state' }`. */
  shortcuts?: Shortcut[];
};

/** A key of the module's own, a row of the keys' panel: the key, a Tabler icon's name, and what it does. */
type Shortcut = { key: string; icon: string; label: string };

/** How a game is started. */
export type StartOptions<G extends GameEntry = GameEntry> = {
  game: G;
  /** The game's sound; without it the game is silent, as the dashboard's demo card is. */
  sound?: Sound;
  /** What the game prints, line by line. */
  log(line: string): void;
  /** The player's files of the game (`kept`), which it reads as it starts and lists in its menus. */
  kept: Kept[];
  /** Each file the game writes that is to be kept, a save or its settings. */
  onKeep?(written: Written): void;
  /** The player's account's name, to play under when they have no name of their own in the game. */
  name?: string;
  /** The map to start on, one of the game's `maps`, when the adapter `startsOnMap`. */
  map?: string;
  /**
   * A hosted game to play in: the network to its server, and the address the game connects to. For
   * a module whose players are relayed, `network` is a `RelayNetwork` (`@games/net`), which says
   * the player's own address and who else plays; `address` is the relay's.
   */
  online?: { network: Network; address: string };
  /** Play the game's own demos, as it does when nobody plays, for the dashboard's card: no keys, no mouse. */
  demo?: boolean;
};

/** A game running: the page runs it on, shows its frames and hands it the keys and the mouse. */
export type RunningGame = {
  /** The frame's size, which the game's video options may change. */
  width(): number;
  height(): number;
  /** How many frames the game has drawn: a new number means a new frame to show. */
  frames(): number;
  /**
   * Copy the current frame into `image`, which is `width()` by `height()`. A game gives exactly one
   * of `draw` and `paint`: `draw` when its frame is pixels it can copy at once.
   */
  draw?(image: ImageData): void;
  /**
   * Draw the current frame onto `context`, whose canvas is already `width()` by `height()`: for a
   * game that has its frame as something drawable, an `ImageBitmap` a worker's `OffscreenCanvas`
   * gave or a canvas of its own. A game gives exactly one of `draw` and `paint`.
   */
  paint?(context: CanvasRenderingContext2D): void;
  /**
   * Run the game on, once each animation frame. Throws when the game ends: what `quitted`
   * recognises when the player chose Quit, anything else when it failed.
   */
  step(): void;
  /** A key (`KeyboardEvent.code`) went down or up; answers whether the game takes that key, which the page then keeps from the shell. */
  key(pressed: boolean, code: string): boolean;
  /** A mouse button (`MouseEvent.button`) went down or up while the game has the mouse; answers whether the game takes it. */
  button(pressed: boolean, button: number): boolean;
  /** The mouse moved while the game has it. */
  mouse(dx: number, dy: number): void;
  /** The wheel turned while the game has the mouse, up or down. */
  wheel(up: boolean): void;
  /** Write the player's settings now, as the game does on Quit: the page is closing, or stops the game. */
  keep?(): void;
  /** Leave the hosted game played in, telling its server. */
  disconnect?(): void;
  /**
   * The page or card is done with the game: it was stopped, it ended (`step` threw, Quit
   * included), or another game took its place. Called once, after `keep` and `disconnect`; not when
   * the tab is closed, since the browser may bring the page back. A game whose engine runs in a
   * worker ends the worker.
   */
  stop?(): void;
  /**
   * Whether a menu of the game's or its console is up, which the player works without the mouse:
   * on the page, the game has the mouse only while none is.
   */
  menu?(): boolean;
  /**
   * Whether the game is to be shown fullscreen, which its own video menu may set; the page follows
   * it, and sets it (`setFullscreen`) for F11, its button, or the browser leaving fullscreen itself.
   */
  fullscreen?(): boolean;
  setFullscreen?(on: boolean): void;
};

/** Whether `error`, thrown by `step`, is the game ending on Quit: Emscripten's `ExitStatus` for exit(0). */
export function quitted(error: unknown): boolean {
  const exit = error as { name?: string; status?: number } | null;
  return exit?.name === 'ExitStatus' && exit.status === 0;
}

/**
 * A game's sound on Web Audio, opened by the page in the click that starts the game (a browser lets
 * a page make sound only then): the effects the engine mixes, pulled as they are needed, music from
 * files, and the page's controls. An engine with sound of its own to make connects it to `output`.
 */
export type Sound = {
  context: AudioContext;
  /** Where everything the game plays goes: muting and holding act on it. */
  output: AudioNode;
  /** Pull the effects from `render`, which fills `left` and `right` with the next samples. */
  effects(render: (left: Float32Array, right: Float32Array) => void): void;
  /** Music from the files in `folder`, the file of each track by its number; silence for a track without one. */
  music(folder: string, tracks: Record<number, string>): MusicSink;
  muted(): boolean;
  setMuted(muted: boolean): void;
  /** Hold everything while the page is hidden, and go on when it shows again. */
  hold(held: boolean): void;
  close(): void;
};
