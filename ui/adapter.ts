import type { ComponentType } from 'react';
import type { GameEntry, ServerInfo } from '../lib/api.ts';
import type { Network, RelayNetwork } from '../lib/net.ts';
import type { Kept, MusicSink, Progress, Written } from './engine/messages.ts';

export type { Kept, MusicSink, Progress, Written } from './engine/messages.ts';

/**
 * What a game module gives the games module to play its games with: its engine behind one
 * interface, which the play page (`GamePage`) and the dashboard's demo card (`DemoCard`) drive. The
 * page is the same for every game; the adapter says what differs. The games, `G`, are what the
 * module's list command answers, whole (`games-of`): all the adapter needs to start one.
 */
export type GameAdapter<G extends GameEntry = GameEntry> = {
  /** The module's name, as its drop-in's folder in `/etc/games.d` is named. */
  module: string;
  /** The module's name for its games, what the page says before it knows the game: `Star Rover`. */
  title: string;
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
  /**
   * The game's controls on a touch screen, drawn left and right of the game where a touch screen
   * plays it fullscreen in landscape, as it plays every game (`GameTouch`). None for a game that
   * needs a keyboard, or that a tap plays as a click.
   */
  touch?: GameTouch<G>;
  /**
   * Whether a click on the game hands it the mouse (the browser's pointer lock), for a game the mouse
   * plays; with `'fullscreen'`, only while the game is shown fullscreen, where its frame may be
   * narrower than the screen: the game then moves its own pointer by the mouse (`RunningGame.mouse`)
   * and keeps it to its frame, so it stops at the frame's edge as at a screen's. A game may decline
   * the mouse for a while (`RunningGame.takesMouse`).
   */
  pointer?: boolean | 'fullscreen';
  /**
   * The files of the player's own the game keeps in their saves folder (`savesFolder`): saved games
   * and settings, by their paths in it, which `pattern` matches, found `depth` folders deep. Those
   * `shared` matches as well are kept once for every game of the module, in the module's folder
   * of the player's (`~/.games/<module>`), as settings a player has whatever they play. None for a
   * game that keeps nothing.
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
  /** The module's dialogs of its own for a game, an entry each in the ⋮ menu of the game's page (`GameDialog`). */
  dialogs?: GameDialog<G>[];
};

/**
 * A dialog of the module's own for a game, which an entry of the ⋮ menu of the game's page opens:
 * `{ label: 'Packs', icon: 'package', Dialog }`. What it shows and does is the module's.
 */
export type GameDialog<G extends GameEntry = GameEntry> = {
  /** The menu entry's text, and a Tabler icon's name. */
  label: string;
  icon: string;
  /** Whether `game` has the dialog; every game when left out. */
  has?(game: G): boolean;
  /**
   * The dialog, open while `opened`, which calls `onClose` to close. A dialog that changed what the
   * module lists of the game, its title or its picture, calls `onChanged`, and the page reads the
   * module's games again.
   */
  Dialog: ComponentType<{ game: G; opened: boolean; onClose(): void; onChanged(): void }>;
};

/**
 * A game's keys as the page shows them where a keyboard plays: in a panel at the header's top right,
 * above its buttons, its controller drawn with the player's keys on its buttons, then the module's keys of its
 * own a row each, then the page's F8 Screenshot, for a player with an account, and F11 Fullscreen,
 * whose rows are the screenshot and fullscreen buttons; and in the
 * dialog Keys under ⋮ opens, where the controller is `editable`. Which keys the player has, and where
 * they keep them, is the module's.
 */
export type GameKeys<G extends GameEntry = GameEntry> = {
  /**
   * The controller: to look at (`editable` false), or to change the keys in, a click on a button and
   * then a key giving it that key. The player's keys are in their kept files of the game (`kept`),
   * which it reads them from and writes a change to.
   */
  Pad: ComponentType<{ game: G; editable: boolean; kept: KeptFiles }>;
  /** Whether `game` has a controller to draw; every game when left out. */
  has?(game: G): boolean;
  /** The module's keys of its own, beside the controller's: `{ key: 'F2', icon: 'device-floppy', label: 'Save state' }`. */
  shortcuts?: Shortcut[];
};

/** A key of the module's own, a row of the keys' panel: the key, a Tabler icon's name, and what it does. */
type Shortcut = { key: string; icon: string; label: string };

/**
 * The player's kept files of a game (`GameAdapter.kept`) as its page has them now, the same the game
 * starts with and writes: what the controller (`GameKeys.Pad`) and the touch controls show the
 * player's keys from. The page reads them from the player's saves folder as it shows the game, and
 * draws the controller again as the game writes one.
 */
export type KeptFiles = {
  /** Whether they are read: until then every file is undefined. */
  read: boolean;
  /** The file at `name`, a path in the saves folder as `kept` matches it: its bytes, `null` when the player has none. */
  file(name: string): Uint8Array<ArrayBuffer> | null | undefined;
  /** The same file as text. */
  text(name: string): string | null | undefined;
  /**
   * Keep `data` as the file `name`: written to the saves folder after whatever the game wrote before
   * it, and handed to the game running (`RunningGame.changed`), which then plays with it. Without an
   * account it lasts as long as the page.
   */
  write(name: string, data: Uint8Array<ArrayBuffer> | string): void;
};

/**
 * A game's controls on a touch screen: a d-pad and buttons on either side of the game, each pressing
 * a key the game takes (`RunningGame.key`), as long as a finger is on it. A finger slid from one
 * button onto another presses that one instead, and one between two close buttons presses both.
 */
export type GameTouch<G extends GameEntry = GameEntry> = {
  /** Whether `game` has touch controls; every game when left out. */
  has?(game: G): boolean;
  /** The controls for `game`, left of the game and right of it, pressing the player's keys as their kept files (`kept`) have them. */
  controls(game: G, kept: KeptFiles): { left: TouchControl[]; right: TouchControl[] };
  /**
   * For a game that turns and looks with the mouse: a finger dragged over the game, between the
   * controls, moves the mouse (`RunningGame.mouse`) this far for each pixel it moves. Without it,
   * dragging over the game does nothing.
   */
  look?: number;
  /**
   * The game takes text from the keyboard, a player's name, a saved game's or a chat line: a button
   * at the top shows and hides the phone's keyboard, whose typing reaches the game as the keys of a
   * US keyboard, and it comes up by itself while the game waits for text (`RunningGame.typing`).
   */
  keyboard?: boolean;
};

/**
 * One of a side's controls, placed on a side 100 wide and 200 high, which is drawn as large as fits
 * beside the game: its centre at `x`,`y`, `size` across. A d-pad presses the key of each direction a
 * finger points it in, two at a diagonal; with `turn`, for a game that turns with the mouse, its left
 * and right move the mouse instead, slowly near its middle and up to `turn` a second at its rim, so
 * a thumb aims as finely as it likes; with `center`, a quick tap in its middle presses that key, its
 * label in the knob. A slider, for a game that looks with the mouse, stands upright, `size` high: a
 * thumb on it looks up and down by the mouse, slowly near its middle and up to `look` a second at
 * its ends, its knob going back to the middle as the thumb lets go; slid a little aside from where
 * it was put down, the thumb also holds the `left` or the `right` key, Jump and Fire say; letting go
 * presses its `center`, a key that levels the view. A button presses its `key`, shows its `label`, and is round,
 * or a pill as a console's Start is; with `toggle` a tap holds its key down and the next lets it go, as
 * running on and off. A spot is a part of the game's frame, `spot` in the frame's pixels, brought out
 * to the side: its face is that part as the game draws it, `size` wide at its shape, and a tap on it
 * clicks the game there (`RunningGame.click`), as a game's own small buttons are played on a phone;
 * its `label` says what it is. With `through`, the spot is a window onto that part, for one a finger
 * plays in rather than taps, as a map in a corner: the finger is the game's at the place on the
 * part it is over, put down, moved and lifted there (`RunningGame.finger`), or for a game without
 * that a click where it was put down. Its `id`, the same whatever key it presses (`a`, `start`,
 * `dpad`), is what a game's touch layout names it by: the players of a game may hide it, move it,
 * size it and name it for that game (Edit controls), a control without one being as the module
 * draws it.
 */
export type TouchControl =
  | {
    kind: 'dpad';
    id?: string;
    x: number;
    y: number;
    size: number;
    keys: { up: string; down: string; left: string; right: string };
    turn?: number;
    center?: { key: string; label: string };
  }
  | {
    kind: 'slider';
    id?: string;
    x: number;
    y: number;
    size: number;
    look: number;
    keys: { left: string; right: string };
    labels: { left: string; right: string };
    center?: string;
  }
  | { kind: 'button'; id?: string; x: number; y: number; size: number; key: string; label: string; shape?: 'round' | 'pill'; color?: string; toggle?: boolean }
  | { kind: 'spot'; id?: string; x: number; y: number; size: number; spot: { x: number; y: number; width: number; height: number }; label: string; through?: boolean };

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
  /** What the game says while it starts (`Progress`), which the page shows until its first frame. */
  onProgress?(progress: Progress): void;
  /**
   * A line the game says of itself while it runs, which the page shows in the header's line: in a
   * hosted game, who plays which controller. Empty takes it back.
   */
  onStatus?(status: string): void;
  /** The player's account's name, to play under when they have no name of their own in the game; none for a share link's visitor. */
  name?: string;
  /** The map to start on, one of the game's `maps`, when the adapter `startsOnMap`. */
  map?: string;
  /**
   * A hosted game to play in from the start: the network to its server, the address the game
   * connects to, and the hosted game (`server`), its map and mode among the rest. For a module whose
   * players are relayed, `network` is a `RelayNetwork` (`@games/net`), which says the player's own
   * address, the host's and who else plays; `address` is the relay's. For one played against
   * servers, `network` is `servers`.
   */
  online?: { network: Network; address: string; server: ServerInfo };
  /**
   * For a module whose players are relayed: the games hosted of the game, which its own menus list,
   * join and leave while it runs (`GameLobby`); the one joined from the start is `online`'s.
   */
  lobby?: GameLobby;
  /**
   * For a module whose games are played against servers: the network every running server of the
   * game is on, each at an address of its own, whether or not the game joins one as it starts. The
   * game's own search for local games, a datagram to `BROADCAST_ADDRESS` (`@games/net`), reaches
   * every one and hears each answer from its address, and connecting to that address plays there.
   */
  servers?: Network;
  /** Play the game's own demos, as it does when nobody plays, for the dashboard's card: no keys, no mouse. */
  demo?: boolean;
};

/**
 * The games hosted of a relayed game, as its own menus see them while it runs: `servers()`, the
 * running ones as the page last heard them, and `onServers` each change; `join(id)` plays in one,
 * answering its network once the relay has seated the player, or rejecting with why, and leaves the
 * one played in before; `leave()` leaves it. The page shows the game joined as it shows one joined
 * from the start, and stops the game when its relay ends.
 */
export type GameLobby = {
  servers(): ServerInfo[];
  onServers(listener: (servers: ServerInfo[]) => void): () => void;
  join(id: string): Promise<{ network: RelayNetwork; server: ServerInfo }>;
  leave(): void;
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
   * of `draw`, `paint` and `element`: `draw` when its frame is pixels it can copy at once.
   */
  draw?(image: ImageData): void;
  /**
   * Draw the current frame onto `context`, whose canvas is already `width()` by `height()`: for a
   * game that has its frame as something drawable, an `ImageBitmap` a worker's `OffscreenCanvas`
   * gave or a canvas of its own. A game gives exactly one of `draw`, `paint` and `element`.
   */
  paint?(context: CanvasRenderingContext2D): void;
  /**
   * The element the game shows its frames on itself, for an engine that draws on a canvas of its own
   * that cannot be copied from (WebGL that keeps no frame once shown): the page puts it in its
   * frame, filling it, in place of its canvas, and draws nothing. The mouse over it is the game's
   * to listen to on it, as a position on the frame. Use this frame as cover takes the element's
   * picture: the element when it is a canvas, else the canvas in it. A game gives exactly one of
   * `draw`, `paint` and `element`.
   */
  element?: HTMLElement;
  /**
   * Run the game on, once each animation frame. Throws when the game ends: what `quitted`
   * recognises when the player chose Quit, anything else when it failed.
   */
  step(): void;
  /**
   * The page holds the game (`true`), or lets it go on (`false`): it is paused, or the page is
   * hidden. It is told again each time either changes, the same twice too. A game that runs only as
   * `step` runs it stands still without it; one whose engine runs on by itself, on a main loop of
   * its own, stops that here, its sound with it, and goes on where it was.
   */
  pause?(paused: boolean): void;
  /** A key (`KeyboardEvent.code`) went down or up; answers whether the game takes that key, which the page then keeps from the shell. */
  key(pressed: boolean, code: string): boolean;
  /** A mouse button (`MouseEvent.button`) went down or up while the game has the mouse; answers whether the game takes it. */
  button(pressed: boolean, button: number): boolean;
  /** The mouse moved while the game has it. */
  mouse(dx: number, dy: number): void;
  /** The wheel turned while the game has the mouse, up or down. */
  wheel(up: boolean): void;
  /** Click the game's left button at `x`,`y` on its frame: a touch control that is that part of the frame was tapped (`TouchControl` `spot`). */
  click?(x: number, y: number): void;
  /**
   * A finger on a `spot` touch control that passes it `through`, at `x`,`y` on the game's frame,
   * within the part the spot shows: put down (`down`), moved, and lifted or taken by the browser
   * (`up`), `id` telling the fingers apart. The game plays it as a finger on its frame there.
   */
  finger?(id: number, phase: 'down' | 'move' | 'up', x: number, y: number): void;
  /**
   * Where the game draws the part of its frame a `spot` touch control shows, by the spot's id, as it
   * draws it now, for a game whose buttons move (a strategy game's command card, drawn elsewhere for
   * each side); none while it draws it nowhere, as in its menus, which hides the spot. Without it,
   * each spot shows the part its control names.
   */
  spot?(id: string): { x: number; y: number; width: number; height: number } | undefined;
  /**
   * The part of its frame the game shows while it is played, in the frame's pixels, as large as fits
   * (between the sides on a touch screen): a strategy game's map without the console its own controls
   * stand in for (`overlay`). None shows the whole frame, as in the game's menus. Asked as the page
   * draws, so it may change as the game goes. On a touch screen it is asked only while the game is
   * played there, fullscreen on its side; elsewhere while the game is not paused.
   */
  view?(): { x: number; y: number; width: number; height: number } | undefined;
  /**
   * Controls of the game's own while it is played (as for `view`), drawn over the game's whole area,
   * the game and the sides beside it, above the frame and the sides' controls: the page puts the
   * element there, filling it, and hides it otherwise. What it shows and where is the game's; the
   * element lets fingers and the mouse through, so only the parts the game makes take them
   * (`pointer-events`).
   */
  overlay?: HTMLElement;
  /**
   * Whether the game waits for text now, for a game that knows: a field for a name or a saved game's
   * is up, or its chat line. On a touch screen the phone's keyboard comes up as it starts to and goes
   * as it stops (`GameTouch.keyboard`); asked a few times a second while the game is played there.
   */
  typing?(): boolean;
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
   * Whether the game takes the mouse now, for one the browser's pointer lock hands it
   * (`GameAdapter.pointer`): while it does not, the page lets the mouse go, and the pointer works the
   * page, the game's `overlay` among it. Asked as the page goes; without it the game takes it whenever
   * it may.
   */
  takesMouse?(): boolean;
  /**
   * Whether the game is to be shown fullscreen, which its own video menu may set; the page follows
   * it, and sets it (`setFullscreen`) for F11, its button, or the browser leaving fullscreen itself.
   */
  fullscreen?(): boolean;
  setFullscreen?(on: boolean): void;
  /** The page wrote the player's kept file `file` (`KeptFiles.write`), a key changed in the Keys dialog: the game plays with it from now on. */
  changed?(file: Kept): void;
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
