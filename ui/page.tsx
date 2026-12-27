import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Combobox,
  Group,
  Loader,
  Menu,
  NumberInput,
  Paper,
  Progress,
  ScrollArea,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Text,
  Tooltip,
  UnstyledButton,
  useCombobox,
} from '@mantine/core';
import { AccessButton, Dialog, DialogActions, EntityDetailHeader, HeaderTrail, TablerIcon } from '@ein/ui/components';
import { usePhone, useWakeLock } from '@ein/ui/hooks';
import { homePath } from '@ein/paths';
import { fileUrl, formatBytes, shq } from '@ein/ui/lib';
import { currentUser, execCommand, heldLinks, notify } from '@ein/ui/signals';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  type GameEntry,
  type GameModule,
  gameName,
  type GamesCatalog,
  HOSTED_EACH,
  MATCH_LIMIT_MOST,
  MATCH_LIMITS,
  type MultiplayerSpec,
  type ServerInfo,
} from '../lib/api.ts';
import { type GameAdapter, type Progress as StartProgress, quitted, type RunningGame, type Sound } from './adapter.ts';
import { useGameInput } from './input.ts';
import { KEYS_PANEL_MAX, KEYS_PANEL_MIN, KEYS_PANEL_MIN_HEADER, KeysDialog, KeysPanel, useKeyboard, useWidth } from './keys.tsx';
import { useGameElement, useGameLoop, useGameOverlay, useGameView, viewStyle } from './loop.ts';
import { SERVER_ADDRESS } from '@games/net';
import { type Hosting, hostServer, type Link, openRelay, RelayLobby, ServersNetwork, stopServer } from './multiplayer.ts';
import {
  DEFAULT_FRAME,
  describe,
  fetchable,
  fetchCommand,
  firstMap,
  type FrameSize,
  frameWidth,
  gamesOf,
  holdGame,
  joinable,
  joinsFitting,
  LOG_TAIL,
  pixelated,
  serverLine,
  stopGame,
} from './play.ts';
import { gamesListOf, joinOf } from './list.ts';
import { AskServers, useServers } from './ask-servers.ts';
import { useKept } from './kept.ts';
import { screenshotName, screenshotsFolder } from './saves.ts';
import { PageServers } from './servers.ts';
import { openSound } from './sound.ts';
import { laidOut, shown } from './layout.ts';
import { TouchEditor, useTouchLayout } from './touch-layout.tsx';
import { landscapeFullscreen, TouchSides, useHeldUpright, useLandscape, useTouchScreen, useTurned } from './touch.tsx';
import { TouchKeyboard } from './touch-keyboard.tsx';

/** How long after leaving fullscreen the screen's turns are the browser letting go of landscape, not the player turning it. */
const LET_GO_MS = 1000;

/** The narrowest header whose buttons stand at its right, beside the title rather than under it. */
const ASIDE_MIN_HEADER = 900;

/** The room above and below what stands at the header's right: the keys' panel and the buttons. */
const SIDE_INSET = 16;

/**
 * What stands at the header's right, measured: its width, and the height it needs, its keys' panel
 * and its buttons one above the other with the gap between, so the header is made at least as high
 * and its buttons stay inside it, whatever the module's panel is. Measured again when `content`
 * changes, which the panel's coming or going does.
 */
function useSide(content: unknown): [(node: HTMLElement | null) => void, number, number] {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [size, setSize] = useState({ width: 0, needed: 0 });
  useEffect(() => {
    if (!node) return setSize({ width: 0, needed: 0 });
    const measure = () => {
      const children = [...node.children] as HTMLElement[];
      const gap = parseFloat(getComputedStyle(node).rowGap) || 0;
      const needed = children.reduce((sum, child) => sum + child.offsetHeight, 0) + gap * Math.max(0, children.length - 1);
      setSize({ width: node.clientWidth, needed: Math.ceil(needed) });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    for (const child of node.children) observer.observe(child);
    measure();
    return () => observer.disconnect();
  }, [node, content]);
  return [setNode, size.width, size.needed];
}
/**
 * The route handle of a game's page, which the game module's route file exports as its own
 * (`export { gamePageHandle as handle } from '@games/page'`): drawn edge to edge, a dialog of it in
 * the pages' mixed colours. The document's title is the game's, which the header declares.
 */
export const gamePageHandle = { fullBleed: true, pattern: 'mixed' };

/** Where the game is: waiting for the click that starts it, loading, playing (on a server, from a seat there), or stopped by an error. */
type State =
  | { kind: 'idle' }
  | { kind: 'loading'; online: boolean }
  | { kind: 'running'; running: RunningGame; server?: ServerInfo }
  | { kind: 'error'; message: string };

/** Something that cannot be taken back, asked for first: what the confirmation says, and what doing it runs. */
type Confirmation = { title: string; icon: string; text: string; action: string; run: () => Promise<void> };

/** How a game is started from the page: alone, or on the hosted game `join`; on `map`. */
type Play = { join?: ServerInfo; map?: string };

/** The command that answers every game module and its games. */
const CATALOG_COMMAND = 'games-list';

/** The browser remembers whether the sound was off, for every game. */
const MUTED_KEY = 'games.muted';

const remembered = (key: string): string | null => {
  try {
    return globalThis.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const remember = (key: string, value: string) => {
  try {
    globalThis.localStorage.setItem(key, value);
  } catch {
    // A browser that keeps nothing starts with the sound on next time.
  }
};

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** A notice of what failed and why, for a `.catch`. */
const failed = (what: string) => (error: unknown) => notify({ message: `${what}: ${messageOf(error)}`, color: 'red' });

/** The picture on `canvas` as a PNG, as it is at the call: the browser copies it at once and encodes it after. */
const framePng = (canvas: HTMLCanvasElement): Promise<Blob> =>
  new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('the frame could not be read')), 'image/png'));

/**
 * A game's picture, a path in EiN's tree, as an image's source: through `/file`, with `taken` after
 * it once the page has taken a new picture to the same path, so the browser fetches it again rather
 * than show the one it has.
 */
const coverSource = (cover: string, taken = 0): string => `${fileUrl(cover)}${taken ? `?taken=${taken}` : ''}`;

/**
 * The page a game of `adapter`'s module is played on, the module's route `<route>/:game`: the same
 * for every game. Each game is its own page; another game's is drawn afresh, the one before stopped.
 */
export function GamePage<G extends GameEntry>({ adapter }: { adapter: GameAdapter<G> }) {
  const { game = '' } = useParams();
  return <GameView key={game} adapter={adapter} id={game} />;
}

/**
 * The game `id` of `adapter`'s module. The header has the trail back to Games, the game's picture,
 * its title and description and how it is played at its foot, and at its bottom right its controls:
 * playing together, Play on a map, mute,
 * fullscreen, and ⋮ with Keys, Access, for a game at a path in its module's folder, Take
 * screenshot, while the game runs, Use this frame as cover, while the game runs and its module says
 * where a picture of it goes (`GameEntry.coverPath`), and Delete game. Where a keyboard plays a game whose
 * module draws its keys (`adapter.keys`), a wide header has them in a panel above the controls, whose F11
 * row is the fullscreen button then, and Keys opens a dialog to change them in. Until the game runs, and after it ends, its cover stands
 * dimmed in the frame behind the play button. A
 * click on Play starts the game, which is also the click a browser wants before a page may make
 * sound; with `adapter.pointer` a click on the running game hands it the mouse, and while the game
 * has the mouse or the focus it takes every key it knows before the shell does; fullscreen follows
 * the game's own menu, F11 and the header's button (`useGameInput`). A
 * game an administrator may download, not here yet, says what it is and offers Download in Play's place.
 *
 * The player's files of the game are kept in their home (`savesFolder`): read as the page shows the
 * game and again as it starts, and written as the game writes them and as the Keys dialog changes a
 * key (`useKept`); the keys' drawing shows the player's keys from them. Their screenshots, which
 * F8 and Take screenshot take, go to a folder of their home of their own
 * (`screenshotsFolder`). Without an account nothing is kept past the page, and no screenshot taken.
 *
 * Share makes a share link to the game's folder, which opens this page for someone without an
 * account: they play the game alone, or on a server of it, under the name they give in the game, and
 * nothing of theirs is kept. Playing together is under Multiplayer in the header, for a game its
 * module hosts: Start a server there has EiN run one more server of the game, for an account, and
 * each server that runs is joined there and by its button at the frame's foot. Play starts the game
 * alone, whose own menus find every server.
 */
function GameView<G extends GameEntry>({ adapter, id }: { adapter: GameAdapter<G>; id: string }) {
  const phone = usePhone();
  const navigate = useNavigate();
  const location = useLocation();
  // The Games page this game was opened from, narrowed as it was.
  const gamesList = gamesListOf(location.state);
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  // Where a game that shows its frames itself (`RunningGame.element`) has its element.
  const holder = useRef<HTMLDivElement>(null);
  // Inside the holder, what the frame is drawn on, moved so the part of it the game shows fills the holder (`RunningGame.view`).
  const layer = useRef<HTMLDivElement>(null);
  const engine = useRef<RunningGame | null>(null);
  const sound = useRef<Sound | null>(null);
  // The connection to the relay, while a relayed game is played, and the network of the game's
  // servers, while a game played against servers runs.
  const link = useRef<Link | null>(null);
  const lan = useRef<ServersNetwork | null>(null);
  // The games hosted of a relayed game, which its own menus join while it runs.
  const lobby = useRef<RelayLobby | null>(null);
  // The servers of the game, asked for again every few seconds while it can be played together (`AskServers`).
  const [servers] = useState(() => new PageServers());
  const log = useRef<string[]>([]);
  const [games, setGames] = useState<G[] | null>(null);
  const [listError, setListError] = useState<string>();
  const [catalog, setCatalog] = useState<GamesCatalog | null>(null);
  // The catalog as last asked for, which Play waits for: whether a game plays on its servers' network is in it.
  const catalogAsked = useRef<Promise<GamesCatalog> | undefined>(undefined);
  const [state, setState] = useState<State>({ kind: 'idle' });
  // What the game says while it starts, and whether it has drawn its first frame: until then the
  // spinner stays over the frame, with what it says under it.
  const [progress, setProgress] = useState<StartProgress>();
  const [drawnFirst, setDrawnFirst] = useState(false);
  // What the running game says of itself, such as who plays which controller.
  const [status, setStatus] = useState('');
  const [muted, setMuted] = useState(() => remembered(MUTED_KEY) === '1');
  // Paused: the game stands still, its sound with it, until Play goes on with it.
  const [paused, setPaused] = useState(false);

  const game = games?.find((each) => each.id === id);
  const installed = game?.state === 'installed';
  // A game played on a touch screen, which is shown fullscreen in landscape, and its module's controls for it (`adapter.touch`).
  const handheld = useTouchScreen() && !!game;
  const touch = adapter.touch && game && handheld && (adapter.touch.has?.(game) ?? true) ? adapter.touch : undefined;
  // The module's drop-in, for how its games are fetched and played together.
  const module: GameModule | undefined = catalog?.modules.find((each) => each.name === adapter.module);
  const spec = installed && game.hostable ? module?.multiplayer : undefined;
  const user = currentUser.value;
  // The player's saves and settings of the game, which the keys' drawing shows their keys from.
  const runningNow = useCallback(() => engine.current, []);
  const kept = useKept(adapter, game, user?.username, runningNow, failed('The game was not saved'));
  // Someone without an account who opened a share link to the game: its folder, which is all of the
  // module's they read, so the game is listed from it alone.
  const shared = user ? undefined : heldLinks.value[0]?.path;

  const refresh = useCallback(() => {
    gamesOf<G>(adapter.module, shared).then((found) => {
      setGames(found);
      setListError(undefined);
    }, (error) => setListError(messageOf(error)));
    // Without the catalog the game is still played, alone, and nothing is fetched.
    const asked = execCommand<GamesCatalog>(CATALOG_COMMAND).catch((): GamesCatalog => ({ modules: [], games: [], problems: [] }));
    catalogAsked.current = asked;
    void asked.then(setCatalog);
  }, [adapter, shared]);
  useEffect(refresh, [refresh]);

  const [fetching, setFetching] = useState(false);
  const fetchGame = useCallback(async () => {
    if (!game || !fetchable(module, game.id)) return;
    setFetching(true);
    try {
      const { path } = await execCommand<{ path: string }>(fetchCommand(adapter.module, game.id));
      // The game's page is by its name, which is another than the offer's when that was taken.
      const name = gameName(path);
      if (name && name !== game.id) navigate(`${module!.route}/${encodeURIComponent(name)}`, { replace: true, state: location.state });
    } catch (error) {
      failed(`${game.title} was not downloaded`)(error);
    } finally {
      setFetching(false);
      refresh();
    }
  }, [adapter.module, game, module, refresh, navigate, location.state]);

  // Done with the game: `ended` when it has ended itself, Quit included, and wrote its settings
  // then if it could. Otherwise the player's settings are kept as Quit keeps them, while the game is
  // still there to write them; and a server is told the player has gone, before the connection to it
  // closes. The game hears last that it is stopped.
  const stop = useCallback((ended = false) => {
    const playing = engine.current;
    engine.current = null;
    if (!ended) {
      try {
        playing?.keep?.();
        if (link.current || lan.current) playing?.disconnect?.();
      } catch {
        // A game that already ended wrote them when it did.
      }
    }
    stopGame(playing);
    link.current?.close();
    link.current = null;
    lan.current?.close();
    lan.current = null;
    lobby.current = null;
    sound.current?.close();
    sound.current = null;
    if (frame.current && document.pointerLockElement === frame.current) document.exitPointerLock();
  }, []);
  useEffect(() => () => stop(), [stop]);
  // Closing or reloading the tab unmounts nothing, so the player's settings are written as the page
  // goes, and a server is told the player has gone rather than keep them until it gives up on them;
  // the game runs on in a page the browser keeps in its cache to bring back.
  useEffect(() => {
    const onHide = (event: PageTransitionEvent) => {
      try {
        engine.current?.keep?.();
        if ((link.current || lan.current) && !event.persisted) engine.current?.disconnect?.();
      } catch {
        // A game that already ended wrote them when it did.
      }
    };
    globalThis.addEventListener('pagehide', onHide);
    return () => globalThis.removeEventListener('pagehide', onHide);
  }, []);

  const play = useCallback(async ({ join, map }: Play = {}) => {
    if (!game || game.state !== 'installed') return;
    // On a touch screen the game is shown fullscreen in landscape, asked for in the tap, before anything is awaited.
    // Refused, the game waits paused for a tap on Play, in which the browser lets it.
    if (handheld && frame.current) landscapeFullscreen(frame.current, () => setPaused(true));
    setPaused(false);
    stop();
    log.current = [];
    setState({ kind: 'loading', online: !!join });
    setProgress(undefined);
    setStatus('');
    setDrawnFirst(false);
    frame.current?.focus();
    // Opened in the click, before anything is awaited: a browser lets a page make sound only then.
    const audio = openSound();
    audio.setMuted(muted);
    sound.current = audio;
    try {
      // Someone signed in plays with their saves and settings of this game; without an account they
      // last as long as the page.
      const username = currentUser.value?.username;
      const files = await kept.load();
      // How the game is played together, once the catalog has said: Play pressed before it had is
      // played on the game's network all the same.
      const known = catalog ?? await catalogAsked.current;
      const multiplayer = known?.modules.find((each) => each.name === adapter.module)?.multiplayer;
      const spec = game.hostable ? multiplayer : undefined;
      const transport = multiplayer?.transport ?? 'server';
      // A relayed game is played over its one link; a game played against servers is on the network of
      // all the game's servers, which its own menus find and join, joining `join` from the start.
      const relayed = join && transport === 'relay' ? await openRelay(join) : undefined;
      const network = spec && transport === 'server' ? new ServersNetwork() : undefined;
      network?.update(servers.now());
      const at = join && network?.addressOf(join.id);
      const online = relayed && join
        ? { network: relayed.network, address: SERVER_ADDRESS, server: join }
        : network && at && join
        ? { network: network.network, address: at, server: join }
        : undefined;
      // Another start, or leaving, while this one waited.
      if (sound.current !== audio) {
        relayed?.close();
        network?.close();
        return;
      }
      // The hosted game a relayed game plays in, from the start or as its own menus join one, is
      // shown in the header; when its relay stops, or the connection to it breaks, the game has
      // nobody to play with. A game played against servers hears it from its server, as it would
      // over a network.
      const played = (playing?: Link, server?: ServerInfo) => {
        link.current = playing ?? null;
        setState((now) => {
          if (now.kind !== 'running') return now;
          const { server: _, ...rest } = now;
          return server ? { ...rest, server } : rest;
        });
        void playing?.ended.then((reason) => {
          if (link.current !== playing) return;
          stop();
          setState({ kind: 'error', message: `The game on the server ${server?.id} ended: ${reason}` });
        });
      };
      const relay = transport === 'relay' && (spec || relayed) ? new RelayLobby(played, servers.now()) : undefined;
      link.current = null;
      if (relayed && join) relay?.adopt(relayed, join);
      lobby.current = relay ?? null;
      lan.current = network ?? null;
      const started = await adapter.start({
        game,
        sound: audio,
        kept: files,
        onKeep: kept.onKeep,
        // Someone without a name of their own in the game plays under their account's.
        ...(username ? { name: username } : {}),
        ...(map ? { map } : {}),
        ...(online ? { online } : {}),
        ...(network ? { servers: network.network } : {}),
        ...(relay ? { lobby: relay } : {}),
        onProgress: setProgress,
        onStatus: setStatus,
        log: (line) => {
          log.current = [...log.current.slice(-(LOG_TAIL - 1)), line];
          console.info(`[${adapter.module}] ${line}`);
        },
      });
      if (sound.current !== audio) {
        stopGame(started);
        return;
      }
      engine.current = started;
      setState({ kind: 'running', running: started, ...(join && online ? { server: join } : {}) });
      frame.current?.focus();
    } catch (error) {
      if (sound.current !== audio) return;
      stop();
      setState({ kind: 'error', message: describe(error, log.current) });
    }
  }, [adapter, catalog, game, handheld, kept.load, kept.onKeep, muted, stop]);

  // The frame the game draws, and the shape it is shown at: the adapter's when it gives one, which
  // holds whatever size the game draws at (a game whose pixels are not square), else each frame's
  // own while the game runs, and the first shape before and after, which the cover is drawn at. How
  // many of the screen's pixels it is shown across says whether its pixels stay square.
  const running = state.kind === 'running' ? state.running : null;
  useEffect(() => {
    if (!running || drawnFirst) return;
    const watch = setInterval(() => running.frames() > 0 && setDrawnFirst(true), 200);
    return () => clearInterval(watch);
  }, [running, drawnFirst]);
  const waiting = !!running && !drawnFirst;
  const [drawn, setDrawn] = useState<FrameSize>(adapter.frame ?? DEFAULT_FRAME);
  const shape = adapter.frame ?? (running ? drawn : DEFAULT_FRAME);
  useGameLoop(paused ? null : running, canvas, (error) => {
    // A game stopped before the loop let go of it is not the game on the page.
    if (engine.current !== running) return;
    // The game has ended: it wrote its settings itself on Quit, and can write nothing after an error.
    stop(true);
    // Quit from the game's menu leaves the page as it was before Play.
    setState(quitted(error) ? { kind: 'idle' } : { kind: 'error', message: describe(error, log.current) });
  }, (width, height) => setDrawn({ width, height }));
  useGameElement(running, layer);
  // A game played with a gamepad, or watched, gets no touches, so the screen is kept awake while it runs.
  useWakeLock(!!running && !paused);
  // The canvas the game's frame is on, as the game drew it last: the game's own when it shows its
  // frames itself (`RunningGame.element`), else the page's.
  const frameCanvas = useCallback((): HTMLCanvasElement | null => {
    const own = running?.element;
    return own ? (own instanceof HTMLCanvasElement ? own : own.querySelector('canvas')) : canvas.current;
  }, [running]);
  // The second the screenshot taken last was taken in, by its first's name, and how many were taken
  // in it, so a second one in the same second is not written over it.
  const lastShot = useRef({ name: '', count: 0 });
  // The frame on the screen as a screenshot in the player's home (`screenshotsFolder`), at the
  // game's own size, while the game goes on: for a player with an account, while the game runs.
  const takeScreenshot = useCallback(async () => {
    const node = frameCanvas();
    const username = user?.username;
    if (!game || !node || !username) return;
    try {
      // Read now, in the key press or click, before the game draws on.
      const png = framePng(node);
      const folder = screenshotsFolder(username, adapter.module, game.id);
      const at = new Date();
      const first = screenshotName(at);
      const count = lastShot.current.name === first ? lastShot.current.count + 1 : 1;
      lastShot.current = { name: first, count };
      const name = screenshotName(at, count);
      await execCommand(`mkdir -p ${shq(folder)}`);
      // PUT stores the body at the path as it is.
      const response = await fetch(fileUrl(`${folder}/${name}`), { method: 'PUT', body: await png });
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      notify({ message: `Screenshot saved: ~/${folder.slice(homePath(username).length + 1)}/${name}` });
    } catch (error) {
      failed('The screenshot was not saved')(error);
    }
  }, [adapter.module, game, user?.username, frameCanvas]);
  const screenshot = user && running ? takeScreenshot : undefined;
  const { locked, focused, fullscreen, toggleFullscreen } = useGameInput(running, frame, adapter.pointer ?? false, handheld, screenshot);

  // On a touch screen a game is shown fullscreen in landscape, with its controls beside it where its
  // module has them; where a
  // browser shows no page fullscreen (Safari on an iPhone) it covers the page instead. Leaving
  // fullscreen pauses it, as a phone's Back does, holding the phone upright, turning the screen to
  // portrait, or the pause button a phone without motion sensors has: unless it is played
  // together, which goes on for the others. Turning the screen from portrait to landscape shows it
  // fullscreen again, starting it or going on.
  const landscape = useLandscape();
  const held = paused && !!running;
  const touchPlay = handheld && !!running && !held && landscape && (fullscreen || !document.fullscreenEnabled);
  // Played, so on a touch screen, the game may show only a part of its frame (`RunningGame.view`), at that part's shape, and controls of its own over it.
  const inPlay = handheld ? touchPlay : !!running && !held;
  const view = useGameView(running, inPlay);
  const showing = view ?? shape;
  useGameOverlay(running, frame, inPlay);
  // The game's touch layout, kept with it for everyone (`useTouchLayout`), and laid out over the paused
  // game, fullscreen in landscape as it is played, by whoever is signed in (Edit controls).
  const touchLayout = useTouchLayout(installed ? game.path : undefined);
  const [editing, setEditing] = useState(false);
  const editView = editing && !!touch && held && landscape && (fullscreen || !document.fullscreenEnabled);
  const covering = (touchPlay || editView) && !fullscreen;
  const startEditing = () => {
    if (frame.current) landscapeFullscreen(frame.current);
    setEditing(true);
  };
  const resume = () => {
    if (handheld && frame.current) landscapeFullscreen(frame.current, () => setPaused(true));
    setPaused(false);
    frame.current?.focus();
  };
  const stateNow = useRef(state);
  stateNow.current = state;
  const pause = () => {
    const now = stateNow.current;
    if (!link.current && !lan.current && (now.kind === 'running' || (now.kind === 'loading' && !now.online))) setPaused(true);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  };
  // When the page last left fullscreen: the screen turning back as the browser lets go of landscape is no turn of the player's.
  const leftFullscreen = useRef(-Infinity);
  useEffect(() => {
    if (!handheld) return;
    const onChange = () => {
      if (document.fullscreenElement) return;
      leftFullscreen.current = performance.now();
      setEditing(false);
      pause();
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [handheld]);
  useTurned((turnedLandscape) => {
    if (!handheld || !frame.current) return;
    if (!turnedLandscape) return pause();
    if (document.fullscreenElement || performance.now() - leftFullscreen.current < LET_GO_MS) return;
    if (running) resume();
    else if (installed && (state.kind === 'idle' || state.kind === 'error')) void play();
  });
  const sensed = useHeldUpright(touchPlay, pause);

  // The game's keys where a keyboard plays: in a panel at the header's top right, above its buttons,
  // where it is wide enough, and in the dialog Keys under ⋮ opens.
  const keyboard = useKeyboard();
  const [top, topWidth] = useWidth();
  const [keysOpen, setKeysOpen] = useState(false);
  // The module's dialogs of its own the game has, an entry each in ⋮; which one is open.
  const dialogs = game ? (adapter.dialogs ?? []).filter((dialog) => dialog.has?.(game) ?? true) : [];
  const [dialogOpen, setDialogOpen] = useState<number | null>(null);
  const keys = adapter.keys && game && keyboard && !phone && (adapter.keys.has?.(game) ?? true) ? adapter.keys : undefined;
  const panel = !!keys && topWidth >= KEYS_PANEL_MIN_HEADER;
  const panelWidth = Math.round(Math.min(KEYS_PANEL_MAX, Math.max(KEYS_PANEL_MIN, topWidth * 0.38)));
  // In a header wide enough, the buttons stand at its bottom right, under the keys' panel, and the
  // title and the lines under it at its foot on the left, clear of them; a narrower one, a phone's
  // too, keeps them under the title, as every page's does.
  const aside = !phone && topWidth >= ASIDE_MIN_HEADER;
  const [side, sideWidth, sideHeight] = useSide(panel);
  const clear = aside && sideWidth ? Math.max(240, topWidth - sideWidth - 64) : undefined;

  // A hidden page draws no frames, so the game stands still; its sound and music wait with it, as they
  // do while it is paused. A game that runs on by itself is told to stand still (`RunningGame.pause`).
  useEffect(() => {
    const hold = () => {
      const still = document.hidden || paused;
      sound.current?.hold(still);
      holdGame(running, still);
    };
    hold();
    document.addEventListener('visibilitychange', hold);
    return () => document.removeEventListener('visibilitychange', hold);
  }, [paused, running]);

  const toggleMuted = () => {
    const next = !muted;
    setMuted(next);
    remember(MUTED_KEY, next ? '1' : '0');
    sound.current?.setMuted(next);
    frame.current?.focus();
  };

  const [shownPixels, setShownPixels] = useState(0);
  // How high the frame is shown, which says how many join buttons fit at its foot.
  const [shownHeight, setShownHeight] = useState(0);
  const framed = !!game;
  useEffect(() => {
    const node = canvas.current;
    const box = holder.current;
    if (!node || !box) return;
    const observer = new ResizeObserver(() => {
      setShownPixels(node.clientWidth * devicePixelRatio);
      setShownHeight(box.clientHeight);
    });
    observer.observe(node);
    observer.observe(box);
    return () => observer.disconnect();
  }, [framed]);

  // How many pictures the page has taken of the game, which its cover's address carries.
  const [taken, setTaken] = useState(0);
  // The frame on the screen as the game's picture, at the game's own size (`frameCanvas`), and the
  // game goes on running while it is written to the module's `coverPath`, in place of what was there.
  const takeCover = useCallback(async () => {
    const node = frameCanvas();
    const path = game?.coverPath;
    if (!game || !node || !path) return;
    try {
      const png = await framePng(node);
      // A picture put there before is an upload, frozen, so it is removed, with what EiN keeps
      // beneath it, rather than written over.
      await execCommand(`rm -rf ${shq(path)}`);
      await execCommand(`mkdir -p ${shq(path.slice(0, path.lastIndexOf('/')))}`);
      // PUT stores the body at the path as it is.
      const response = await fetch(fileUrl(path), { method: 'PUT', body: png });
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      notify({ message: `${game.title}'s picture is this frame now` });
      setTaken((count) => count + 1);
      refresh();
    } catch (error) {
      failed(`${game.title}'s picture was not taken`)(error);
    }
  }, [game, refresh, frameCanvas]);

  const [confirming, setConfirming] = useState<Confirmation | null>(null);
  const remove = useCallback(() => {
    const path = game?.path;
    if (!game || !path) return;
    setConfirming({
      title: `Delete ${game.title}?`,
      icon: 'trash',
      text: `The game, ${path}, is deleted for everyone who plays here. Their saves stay in their homes.`,
      action: 'Delete game',
      run: async () => {
        stop();
        setState({ kind: 'idle' });
        try {
          await execCommand(`rm -r ${shq(path)}`);
          navigate(gamesList);
        } catch (error) {
          failed(`${game.title} was not deleted`)(error);
          refresh();
        }
      },
    });
  }, [game, stop, navigate, gamesList, refresh]);

  // The game running hears of each server started and stopped.
  useEffect(() =>
    servers.subscribe(() => {
      lan.current?.update(servers.now());
      lobby.current?.update(servers.now());
    }), [servers]);
  // The server the page was opened to join, whose Join is first.
  const joinFirst = joinOf(location.state);
  const [hosting, setHosting] = useState(false);
  // How many servers this page asked for that have not started yet.
  const [starting, setStarting] = useState(0);
  const [serversOpen, setServersOpen] = useState(false);

  // A server of the game, which runs until it is stopped or nobody plays on it.
  const startServer = useCallback((hosting: Hosting) => {
    setHosting(false);
    setStarting((count) => count + 1);
    hostServer(adapter.module, id, hosting).then(() => servers.refetch(), failed('The server did not start')).finally(() => setStarting((count) => count - 1));
  }, [adapter.module, id, servers]);
  const stopHosted = useCallback((server: ServerInfo) => {
    const playing = server.players.length;
    setConfirming({
      title: 'Stop the server?',
      icon: 'server-off',
      text: `${server.startedBy}'s server of ${server.title} on ${server.map} stops${
        playing ? `, and the ${playing === 1 ? 'one who plays' : `${playing} who play`} on it ${playing === 1 ? 'is' : 'are'} dropped` : ''
      }.`,
      action: 'Stop server',
      run: async () => {
        // Whoever stops the game they play in leaves it first, rather than be told it stopped.
        if (state.kind === 'running' && state.server?.id === server.id) {
          stop();
          setState({ kind: 'idle' });
        }
        await stopServer(server.id).catch(failed('The server was not stopped'));
        void servers.refetch();
      },
    });
  }, [state, stop, servers]);
  const title = game?.title ?? adapter.title;
  const offered = game?.state === 'offered';
  // Before Play and after the game stopped, a Join of each server at the frame's foot.
  const footed = !!spec && !offered && !held && (state.kind === 'idle' || state.kind === 'error');
  const foot = useServers(servers, (now) => footed && joinable(now).length > 0);
  const map = game && installed && adapter.startsOnMap && game.maps?.length
    ? <MapChoice maps={game.maps} titles={game.mapTitles} disabled={state.kind === 'loading'} onChoose={(chosen) => void play({ map: chosen })} />
    : undefined;

  // How the game is played, and what a click does now: the header's line under the description. The
  // keys' panel, where it is shown, says the keys in place of the module's line.
  const help = (
    <Text size='xs' c='gray.4' lineClamp={2} data-game-help>
      {state.kind === 'running' && state.server ? `On ${state.server.id}, ${state.server.title} on ${state.server.map}. ` : ''}
      {state.kind === 'running' && status ? `${status} ` : ''}
      {state.kind !== 'running' || handheld
        ? ''
        : adapter.pointer === true
        ? locked
          ? 'Escape gives the mouse back. '
          : state.running.menu
          ? 'Click the game to give it the keyboard, and the mouse while none of its menus is up. '
          : 'Click the game to give it the mouse and the keyboard. '
        : focused
        ? ''
        : 'Click the game to give it the keyboard. '}
      {touch
        ? 'Turn the phone on its side to play, with the controls beside the game; Back, or holding it upright, pauses it.'
        : handheld
        ? 'Turn the phone on its side to play on the whole screen; Back, or holding it upright, pauses it.'
        : panel
        ? ''
        : `${adapter.help} ${user ? 'F8 takes a screenshot, ' : ''}F11 toggles fullscreen.`}
    </Text>
  );

  // The header's buttons: under the title on a phone, else at the header's bottom right.
  const controls = game && (
    <Group gap='xs' wrap={phone ? 'wrap' : 'nowrap'} justify='flex-end' data-game-controls>
      {spec && (
        <Multiplayer
          servers={servers}
          first={joinFirst}
          spec={spec}
          playing={state.kind === 'running' ? state.server?.id : undefined}
          busy={state.kind === 'loading'}
          starting={starting}
          opened={serversOpen}
          onOpened={setServersOpen}
          onStart={() => setHosting(true)}
          onJoin={(server) => void play({ join: server })}
          onStop={stopHosted}
        />
      )}
      {map}
      <Tooltip label={muted ? 'Sound on' : 'Sound off'}>
        <ActionIcon variant='light' size='input-xs' onClick={toggleMuted} aria-label={muted ? 'Sound on' : 'Sound off'} data-game-mute>
          <TablerIcon name={muted ? 'volume-off' : 'volume'} size={18} />
        </ActionIcon>
      </Tooltip>
      {!panel && (
        <Tooltip label='Fullscreen'>
          <ActionIcon
            variant='light'
            size='input-xs'
            onClick={toggleFullscreen}
            disabled={state.kind !== 'running'}
            aria-label='Fullscreen'
            data-game-fullscreen
          >
            <TablerIcon name='maximize' size={18} />
          </ActionIcon>
        </Tooltip>
      )}
      {((installed && game.path && user) || keys || dialogs.length > 0 || screenshot) && (
        <GameMenu
          onKeys={keys && (() => setKeysOpen(true))}
          dialogs={dialogs.map(({ label, icon }, index) => ({ label, icon, open: () => setDialogOpen(index) }))}
          // Shared at this page, with its servers to join when it can be played together.
          share={user && installed && game.path ? { path: game.path, page: location.pathname, sockets: !!spec } : undefined}
          onScreenshot={screenshot}
          onCover={user && state.kind === 'running' && game.coverPath ? takeCover : undefined}
          onDelete={user && installed && game.path ? remove : undefined}
        />
      )}
    </Group>
  );

  return (
    <Paper
      radius={0}
      bg='var(--mrx-surface-base)'
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: 'calc(100dvh - var(--app-shell-header-offset, 48px))',
        minHeight: phone ? undefined : 420,
        overflow: 'hidden',
      }}
    >
      <Box ref={top} pos='relative' style={{ flex: 'none' }} data-game-top data-game-header={panel ? 'keys' : undefined}>
        {/* Room in the header for the keys' panel above the buttons at its right. */}
        {aside && sideHeight > 0 && <style>{`[data-game-top] .mrx-entity-header { min-height: ${sideHeight + 2 * SIDE_INSET}px; }`}</style>}
        <EntityDetailHeader
          // A share link's visitor sees this game and no other.
          eyebrow={user ? <HeaderTrail steps={[{ label: 'Games', to: gamesList }]} /> : undefined}
          title={clear ? <Box component='span' display='inline-block' maw={clear}>{title}</Box> : title}
          name={title}
          subtitle={game && (
            <Stack gap={4} maw={clear}>
              {game.description && <Text size='sm' c='gray.2' lineClamp={3} data-game-description>{game.description}</Text>}
              {help}
            </Stack>
          )}
          pattern='mixed'
          flowContent
          coverArt={game?.cover
            ? <img src={coverSource(game.cover, taken)} alt='' style={{ width: '100%', height: '100%', objectFit: 'cover', imageRendering: 'pixelated' }} />
            : undefined}
          controls={aside ? undefined : controls}
        />
        {aside && game && (
          <Box
            ref={side}
            data-game-side
            style={{
              position: 'absolute',
              top: SIDE_INSET,
              right: 'var(--mantine-spacing-md)',
              bottom: SIDE_INSET,
              // Over the header, which sticks at 99.
              zIndex: 100,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-end',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            {panel
              ? (
                <KeysPanel
                  keys={keys}
                  game={game}
                  kept={kept.files}
                  width={panelWidth}
                  fullscreen={{ disabled: state.kind !== 'running', toggle: toggleFullscreen }}
                  screenshot={user ? { disabled: !screenshot, take: () => void takeScreenshot() } : undefined}
                />
              )
              : <span />}
            {controls}
          </Box>
        )}
      </Box>
      {keys && game && <KeysDialog keys={keys} game={game} kept={kept.files} screenshot={!!user} opened={keysOpen} onClose={() => setKeysOpen(false)} />}
      {game &&
        dialogs.map(({ label, Dialog }, index) => <Dialog key={label} game={game} opened={dialogOpen === index} onClose={() => setDialogOpen(null)} onChanged={refresh} />)}
      {spec && game?.path && <AskServers servers={servers} module={adapter.module} id={id} path={game.path} />}
      <ConfirmDialog confirmation={confirming} onClose={() => setConfirming(null)} />
      {spec && game && <StartDialog opened={hosting} game={game} spec={spec} onClose={() => setHosting(false)} onStart={startServer} />}
      {!game ? <Absent listing={!games && !listError} error={listError} /> : (
        <Box
          ref={frame}
          tabIndex={0}
          data-game-state={offered ? 'offered' : held ? 'paused' : state.kind}
          onMouseDown={() => frame.current?.focus()}
          p={fullscreen || touchPlay || editView ? 0 : 'md'}
          style={{
            ...(covering ? { position: 'fixed', inset: 0, zIndex: 1000 } : { position: 'relative' }),
            flex: 1,
            minHeight: 0,
            outline: 'none',
            containerType: 'size',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 'var(--mantine-spacing-xs)',
            background: fullscreen || touchPlay ? '#000' : undefined,
          }}
        >
          {/* As large as fits, at the frame's shape: a frame drawn at another shape (a console's 8:7) is stretched to it, not let grow taller. */}
          <Box
            ref={holder}
            pos='relative'
            style={{
              width: frameWidth(showing),
              aspectRatio: `${showing.width} / ${showing.height}`,
              minHeight: 0,
              background: '#000',
              flex: 'none',
              overflow: 'hidden',
            }}
          >
            <div ref={layer} style={{ position: 'absolute', ...viewStyle(shape, view) }}>
              <canvas
                ref={canvas}
                width={drawn.width}
                height={drawn.height}
                // The pointer would stand over the game's view; once the game has the mouse the browser hides it anyway.
                style={{
                  width: '100%',
                  height: '100%',
                  imageRendering: pixelated(drawn, shownPixels) ? 'pixelated' : 'auto',
                  display: running?.element ? 'none' : 'block',
                  cursor: state.kind === 'running' ? 'none' : undefined,
                }}
              />
            </div>
            {(state.kind !== 'running' || waiting || held) && !editView && (
              <Stack
                pos='absolute'
                inset={0}
                align='center'
                justify='center'
                gap='md'
                p='md'
                // Before Play, while the game loads, and after it quit or stopped, the game's cover stands dimmed behind,
                // whole and at the game's shape, as the game draws it: a 320 by 200 title picture fills a 4:3 frame.
                style={{
                  overflow: 'auto',
                  background: held
                    ? 'rgba(0, 0, 0, 0.5)'
                    : game.cover
                    ? `linear-gradient(rgba(0, 0, 0, 0.6), rgba(0, 0, 0, 0.6)), center / 100% 100% no-repeat url("${coverSource(game.cover, taken)}") #000`
                    : 'rgba(0, 0, 0, 0.75)',
                  imageRendering: 'pixelated',
                }}
              >
                {
                  // With servers to join at its foot, the space above them is split evenly about what stands in the middle.
                  foot && <Box aria-hidden style={{ flex: '1 0 0' }} />
                }
                {offered ? <Offer game={game} admin={user?.admin === true} canFetch={fetchable(module, game.id)} fetching={fetching} onFetch={() => void fetchGame()} /> : (
                  <>
                    {state.kind === 'error' && (
                      <Stack gap={4} maw={640} w='100%' data-game-error>
                        <Text c='red.5' fw={600}>{title} stopped</Text>
                        <Text c='gray.3' size='sm' style={{ whiteSpace: 'pre-wrap', fontFamily: 'monospace' }}>{state.message}</Text>
                      </Stack>
                    )}
                    {held
                      ? (
                        <Stack gap='sm' align='center'>
                          <UnstyledButton onClick={resume} aria-label={`Go on with ${title}`} data-game-resume>
                            <Stack gap={4} align='center'>
                              <TablerIcon name='player-play-filled' size={112} color='#fff' style={{ filter: 'drop-shadow(0 2px 8px rgba(0, 0, 0, 0.6))' }} />
                              <Text c='gray.2' fw={600}>Paused</Text>
                            </Stack>
                          </UnstyledButton>
                          {touch && user && game.path && (
                            editing ? <Text c='gray.3' size='sm'>Turn the phone on its side to edit the controls</Text> : (
                              <Button
                                size='xs'
                                variant='default'
                                leftSection={<TablerIcon name='adjustments' size={14} />}
                                onClick={startEditing}
                                data-game-touch-edit-start
                              >
                                Edit controls
                              </Button>
                            )
                          )}
                        </Stack>
                      )
                      : state.kind === 'loading' || waiting
                      ? <Starting progress={progress} joining={state.kind === 'loading' && state.online} />
                      : (
                        <>
                          <UnstyledButton onClick={() => void play()} aria-label={`Play ${title}`} data-game-play>
                            <TablerIcon name='player-play-filled' size={112} color='#fff' style={{ filter: 'drop-shadow(0 2px 8px rgba(0, 0, 0, 0.6))' }} />
                          </UnstyledButton>
                          {foot && (
                            <JoinServers
                              servers={servers}
                              first={joinFirst}
                              shown={joinsFitting(shownHeight)}
                              spec={spec}
                              onJoin={(server) => void play({ join: server })}
                              onMore={() => setServersOpen(true)}
                            />
                          )}
                        </>
                      )}
                  </>
                )}
              </Stack>
            )}
          </Box>
          {touchPlay && touch && game && running && (
            <TouchSides
              controls={shown(laidOut(touch.controls(game, kept.files), touchLayout.layout))}
              running={running}
              shape={showing}
              look={touch.look}
              frame={frameCanvas}
            />
          )}
          {editView && touch && game && (
            <TouchEditor
              sides={touch.controls(game, kept.files)}
              layout={touchLayout.layout}
              shape={shape}
              frame={frameCanvas}
              onCancel={() => setEditing(false)}
              onDone={(next) => {
                setEditing(false);
                touchLayout.save(next).then(
                  () => notify({ message: `${game.title}'s controls are kept for everyone who plays it` }),
                  failed(`${game.title}'s controls were not kept`),
                );
              }}
            />
          )}
          {touchPlay && (!sensed || (touch?.keyboard && running)) && (
            // At the top, over the game's edge: where the phone does not say how it is held, the way to pause
            // besides Back; and for a game that takes text, the phone's keyboard (`TouchKeyboard`).
            <div
              style={{
                position: 'absolute',
                top: 'max(8px, env(safe-area-inset-top))',
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 2,
                display: 'flex',
                gap: 12,
              }}
            >
              {!sensed && (
                <UnstyledButton
                  onClick={pause}
                  aria-label='Pause'
                  data-game-pause
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: '50%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: 'rgba(0, 0, 0, 0.35)',
                    border: '1px solid rgba(255, 255, 255, 0.45)',
                  }}
                >
                  <TablerIcon name='player-pause-filled' size={20} color='rgba(255, 255, 255, 0.85)' />
                </UnstyledButton>
              )}
              {touch?.keyboard && running && <TouchKeyboard running={running} />}
            </div>
          )}
        </Box>
      )}
    </Paper>
  );
}

/**
 * At the frame's foot while servers of the game run: a button for each of the first `shown`, as
 * many as fit the frame (`joinsFitting`), the server `first` before the rest, which starts the game on it at once, saying whose it is, its map and mode and how many play, and
 * under them how many more there are, which opens Multiplayer. The play button above starts the game
 * alone, whose own menus find every server too.
 */
function JoinServers({ servers, first, shown, spec, onJoin, onMore }: {
  servers: PageServers;
  first?: string;
  shown: number;
  spec?: MultiplayerSpec;
  onJoin: (server: ServerInfo) => void;
  onMore: () => void;
}) {
  const joins = joinable(useServers(servers, (now) => now), first);
  const more = joins.length - shown;
  return (
    <Stack gap={6} align='center' justify='flex-end' w='100%' style={{ flex: '1 0 0' }} data-game-joins>
      {/* Buttons by their look too: the pointer, and lighter on hover and on keyboard focus. */}
      <style>
        {`[data-game-join], [data-game-join-more] { cursor: pointer; background: rgba(0, 0, 0, 0.55); border: 1px solid rgba(255, 255, 255, 0.25); transition: background 120ms, border-color 120ms; }
[data-game-join]:hover, [data-game-join]:focus-visible, [data-game-join-more]:hover, [data-game-join-more]:focus-visible { background: rgba(255, 255, 255, 0.16); border-color: rgba(255, 255, 255, 0.6); }`}
      </style>
      {joins.slice(0, shown).map((server) => (
        <UnstyledButton
          key={server.id}
          onClick={() => onJoin(server)}
          data-game-join={server.id}
          aria-label={`Join ${server.startedBy}'s server on ${server.map}`}
          w={360}
          maw='100%'
          px='md'
          py='xs'
          style={{ flex: 'none', borderRadius: 'var(--mantine-radius-md)', backdropFilter: 'blur(4px)' }}
        >
          <Group gap='sm' wrap='nowrap'>
            <TablerIcon name='users' size={22} color='#fff' style={{ flex: 'none' }} />
            <Stack gap={0} style={{ minWidth: 0, flex: 1 }}>
              <Text c='white' fw={600} size='sm' truncate='end'>Join {server.startedBy}'s server</Text>
              <Text c='gray.3' size='xs' truncate='end'>{serverLine(server, spec)}</Text>
            </Stack>
            <TablerIcon name='player-play-filled' size={22} color='#fff' style={{ flex: 'none', marginLeft: 'var(--mantine-spacing-xs)' }} />
          </Group>
        </UnstyledButton>
      ))}
      {more > 0 && (
        <UnstyledButton onClick={onMore} px='sm' py={4} style={{ flex: 'none', borderRadius: 'var(--mantine-radius-xl)' }} data-game-join-more>
          <Text c='gray.2' size='xs'>{more === 1 ? '1 more server' : `${more} more servers`}</Text>
        </UnstyledButton>
      )}
    </Stack>
  );
}

/**
 * In the frame while a game starts, until it draws its first frame: the spinner, and under it what
 * the game says it is doing, how far it has come as a bar, and what it has fetched from EiN.
 */
function Starting({ progress, joining }: { progress?: StartProgress; joining: boolean }) {
  const fetched = progress?.fetched ? `${formatBytes(progress.fetched)} fetched` : undefined;
  return (
    <Stack align='center' gap={6} w='100%' maw={360} data-game-starting>
      <Loader />
      {joining && <Text c='gray.4' size='sm'>Joining the game…</Text>}
      {progress?.label && <Text c='gray.3' size='sm' ta='center' data-game-progress>{progress.label}</Text>}
      {progress?.fraction !== undefined && <Progress value={Math.round(progress.fraction * 100)} w='100%' size='sm' animated />}
      {fetched && <Text c='gray.5' size='xs'>{fetched}</Text>}
    </Stack>
  );
}

/** In the frame of a game offered, not here yet: what it is, and Download for an administrator, whom only the module's fetch command is for. */
function Offer({ game, admin, canFetch, fetching, onFetch }: { game: GameEntry; admin: boolean; canFetch: boolean; fetching: boolean; onFetch: () => void }) {
  return (
    <Stack align='center' gap='sm' maw={480} ta='center'>
      {game.about && <Text c='gray.2' size='sm'>{game.about}</Text>}
      {!canFetch ? null : admin
        ? (
          <Button leftSection={<TablerIcon name='download' size={16} />} loading={fetching} onClick={onFetch} data-game-download>
            {game.download ? `Download · ${formatBytes(game.download)}` : 'Download'}
          </Button>
        )
        : <Text c='gray.2' size='sm' fs='italic'>An administrator can download it.</Text>}
    </Stack>
  );
}

/** In place of the frame: the games being listed, why they could not be, or that this one is not among them, with the way back to Games. */
function Absent({ listing, error }: { listing: boolean; error?: string }) {
  const gamesList = gamesListOf(useLocation().state);
  return (
    <Stack flex={1} align='center' justify='center' gap='md' p='md' data-game-state={listing ? 'listing' : 'missing'}>
      {listing ? <Loader /> : (
        <>
          <Text c={error ? 'red' : 'dimmed'} ta='center'>
            {error ?? 'This game is not here: it may have been deleted, or its module no longer has it.'}
          </Text>
          <Button component={RouterLink} to={gamesList} variant='light' leftSection={<TablerIcon name='arrow-left' size={16} />}>
            Back to Games
          </Button>
        </>
      )}
    </Stack>
  );
}

/** Play on a map: a button whose dropdown lists the game's maps, by their titles where the game has them, under a filter of names and titles; the one chosen starts the game on it. */
function MapChoice({ maps, titles, disabled, onChoose }: { maps: string[]; titles?: Record<string, string>; disabled: boolean; onChoose: (map: string) => void }) {
  const combobox = useCombobox({
    onDropdownClose: () => {
      combobox.resetSelectedOption();
      setFilter('');
    },
    onDropdownOpen: () => combobox.focusSearchInput(),
  });
  const [filter, setFilter] = useState('');
  const shown = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return maps.filter((name) => words.every((word) => `${name} ${titles?.[name] ?? ''}`.toLowerCase().includes(word)));
  }, [maps, titles, filter]);
  return (
    <Combobox
      store={combobox}
      width={300}
      position='bottom-end'
      withinPortal
      onOptionSubmit={(chosen) => {
        combobox.closeDropdown();
        onChoose(chosen);
      }}
    >
      <Combobox.Target withAriaAttributes={false}>
        <Tooltip label='Play on a map' disabled={combobox.dropdownOpened}>
          <ActionIcon variant='light' size='input-xs' disabled={disabled} onClick={() => combobox.toggleDropdown()} aria-label='Play on a map' data-game-map>
            <TablerIcon name='map' size={18} />
          </ActionIcon>
        </Tooltip>
      </Combobox.Target>
      <Combobox.Dropdown>
        <Combobox.Search value={filter} onChange={(event) => setFilter(event.currentTarget.value)} placeholder='Play on a map' data-game-map-filter />
        <Combobox.Options>
          <ScrollArea.Autosize mah={320} type='scroll'>
            {shown.length === 0 ? <Combobox.Empty>No such map</Combobox.Empty> : shown.map((name) => (
              <Combobox.Option value={name} key={name} data-game-map-option={name}>
                <Group gap={8} wrap='nowrap' justify='space-between'>
                  <Text size='sm' truncate='end'>{titles?.[name] ?? name}</Text>
                  {titles?.[name] && <Text size='xs' c='dimmed' ff='monospace' style={{ flex: 'none' }}>{name}</Text>}
                </Group>
              </Combobox.Option>
            ))}
          </ScrollArea.Autosize>
        </Combobox.Options>
      </Combobox.Dropdown>
    </Combobox>
  );
}

/**
 * ⋮ with the game's Keys, where its module draws them and a keyboard plays, the module's dialogs of its
 * own (`GameAdapter.dialogs`), and what is done to the game itself: Access, with a link to its folder that opens it at `page` and joins its servers with
 * `sockets`; Take screenshot, while it runs for a player with an account; Use this frame as cover,
 * while it runs and its module takes one; and Delete game, for a
 * game whose files are here.
 */
function GameMenu({ onKeys, dialogs, share, onScreenshot, onCover, onDelete }: {
  onKeys?: () => void;
  dialogs: { label: string; icon: string; open: () => void }[];
  share?: { path: string; page: string; sockets: boolean };
  onScreenshot?: () => void;
  onCover?: () => void;
  onDelete?: () => void;
}) {
  return (
    <Menu position='bottom-end' shadow='md' withinPortal>
      <Menu.Target>
        <ActionIcon variant='light' size='input-xs' aria-label='More actions'>
          <TablerIcon name='dots-vertical' size={18} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {onKeys && (
          <Menu.Item leftSection={<TablerIcon name='keyboard' size={16} />} onClick={onKeys} data-game-keys>
            Keys
          </Menu.Item>
        )}
        {dialogs.map(({ label, icon, open }) => (
          <Menu.Item key={label} leftSection={<TablerIcon name={icon} size={16} />} onClick={open} data-game-dialog={label}>
            {label}
          </Menu.Item>
        ))}
        {share && <AccessButton menuItem path={share.path} link={{ page: share.page, sockets: share.sockets, noun: 'game' }} />}
        {onScreenshot && (
          <Menu.Item leftSection={<TablerIcon name='camera' size={16} />} onClick={onScreenshot} data-game-screenshot>
            Take screenshot
          </Menu.Item>
        )}
        {onCover && (
          <Menu.Item leftSection={<TablerIcon name='photo' size={16} />} onClick={onCover} data-game-cover>
            Use this frame as cover
          </Menu.Item>
        )}
        {onDelete && (
          <Menu.Item color='red' leftSection={<TablerIcon name='trash' size={16} />} onClick={onDelete} data-game-delete>
            Delete game
          </Menu.Item>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

/**
 * Multiplayer, in the header of a game played together, with the number of servers of it running:
 * its menu has Start a server, for an account and never for a share link's visitor, while they host
 * fewer than `HOSTED_EACH`; each server running, which joins it, the one played in marked, and each
 * starting; and Stop for each the reader hosted, or every one for an administrator. A share link's
 * visitor sees it only while a server runs. The server `first` is listed before the rest. `opened` is the menu's, which the frame's foot opens too.
 */
function Multiplayer({ servers, first, spec, playing, busy, starting, opened, onOpened, onStart, onJoin, onStop }: {
  servers: PageServers;
  first?: string;
  spec: MultiplayerSpec;
  playing?: string;
  busy: boolean;
  starting: number;
  opened: boolean;
  onOpened: (opened: boolean) => void;
  onStart: () => void;
  onJoin: (server: ServerInfo) => void;
  onStop: (server: ServerInfo) => void;
}) {
  const user = currentUser.value;
  const hosted = useServers(servers, (now) => now);
  const joins = joinable(hosted, first);
  const coming = hosted.filter((server) => server.state === 'starting');
  const stoppable = [...joins, ...coming].filter((server) => server.startedBy === user?.username || user?.admin === true);
  const hosting = hosted.filter((server) => server.state !== 'failed' && server.startedBy === user?.username).length;
  const waiting = starting > 0 || coming.length > 0;
  if (!user && joins.length === 0) return null;
  return (
    <Menu opened={opened} onChange={onOpened} position='bottom-end' shadow='md' width={340} withinPortal>
      <Menu.Target>
        <Button
          size='xs'
          variant='light'
          leftSection={<TablerIcon name='users' size={16} />}
          rightSection={waiting
            ? <Loader size={12} />
            : joins.length > 0
            ? <Badge size='xs' circle variant='filled' data-game-servers-count>{joins.length}</Badge>
            : <TablerIcon name='chevron-down' size={14} />}
          data-game-multiplayer
        >
          Multiplayer
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        {user && (
          <Menu.Item
            leftSection={<TablerIcon name='server' size={16} />}
            onClick={onStart}
            disabled={hosting >= HOSTED_EACH}
            data-game-start
          >
            {hosting >= HOSTED_EACH ? `Start a server: you host ${HOSTED_EACH}, the most at once` : 'Start a server…'}
          </Menu.Item>
        )}
        <Menu.Label>{joins.length + coming.length > 0 ? 'Servers of this game' : 'No server of this game runs'}</Menu.Label>
        {joins.map((server) => (
          <Menu.Item
            key={server.id}
            leftSection={<TablerIcon name={server.id === playing ? 'check' : 'player-play'} size={16} />}
            onClick={() => onJoin(server)}
            disabled={busy || server.id === playing}
            data-game-server={server.id}
          >
            <Text size='sm' truncate='end'>{server.id === playing ? `Playing on ${server.startedBy}'s server` : `Join ${server.startedBy}'s server`}</Text>
            <Text size='xs' c='dimmed' truncate='end'>{serverLine(server, spec)}</Text>
          </Menu.Item>
        ))}
        {coming.map((server) => (
          <Menu.Item key={server.id} leftSection={<Loader size={14} />} disabled data-game-server={server.id}>
            <Text size='sm' truncate='end'>{server.startedBy}'s server is starting</Text>
            <Text size='xs' c='dimmed' truncate='end'>{server.map}</Text>
          </Menu.Item>
        ))}
        {stoppable.length > 0 && <Menu.Divider />}
        {stoppable.map((server) => (
          <Menu.Item
            key={server.id}
            color='red'
            leftSection={<TablerIcon name='server-off' size={16} />}
            onClick={() => onStop(server)}
            data-game-stop={server.id}
          >
            Stop {server.startedBy === user?.username ? 'your' : `${server.startedBy}'s`} server on {server.map}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

/** Ask before `confirmation` is done, as EiN's other pages ask before deleting: Cancel, or its action in red. */
function ConfirmDialog({ confirmation, onClose }: { confirmation: Confirmation | null; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  // The last one asked stays drawn while the dialog closes.
  const [shown, setShown] = useState<Confirmation | null>(null);
  useEffect(() => {
    if (confirmation) setShown(confirmation);
  }, [confirmation]);
  const confirm = () => {
    if (!confirmation || busy) return;
    setBusy(true);
    confirmation.run().finally(() => {
      setBusy(false);
      onClose();
    });
  };
  return (
    <Dialog opened={!!confirmation} onClose={onClose} title={shown?.title ?? ''} icon={shown?.icon} pattern='danger' size='sm' floating>
      <Text size='sm'>{shown?.text}</Text>
      <DialogActions>
        <Button variant='default' onClick={onClose}>Cancel</Button>
        <Button color='red' loading={busy} onClick={confirm} data-game-confirm>{shown?.action}</Button>
      </DialogActions>
    </Dialog>
  );
}

/** The most modes, or bots' skills, the start dialog shows side by side; more are a list. */
const MODES_SIDE_BY_SIDE = 3;

/**
 * Start a server of `game`: on which map, in which of the module's modes, for how many, with
 * bots or not, at which skill and up to how many, where the module's play the game and the
 * mode, and at how many frags or minutes a match ends, where the module's engine has such limits
 * in the mode; each asked only when there is a choice.
 */
function StartDialog({ opened, game, spec, onClose, onStart }: {
  opened: boolean;
  game: GameEntry;
  spec: MultiplayerSpec;
  onClose: () => void;
  onStart: (hosting: Hosting) => void;
}) {
  const maps = game.maps ?? [];
  const skills = game.bots === false ? [] : spec.bots?.skills ?? [];
  const [map, setMap] = useState<string | null>(null);
  const [mode, setMode] = useState(spec.modes[0]?.value ?? '');
  // Bots for the mode chosen, when they play it.
  const bots = skills.length > 0 && (!spec.bots?.modes || spec.bots.modes.includes(mode));
  const [maxPlayers, setMaxPlayers] = useState<number>(spec.defaultPlayers);
  const [cpu, setCpu] = useState(false);
  const [skill, setSkill] = useState(skills[0]?.value ?? '');
  const [fill, setFill] = useState<number>(spec.defaultPlayers);
  // As many as may play at most: fewer seats leave fewer to fill.
  const filled = Math.min(fill, maxPlayers);
  // The limits the module's engine has in the mode chosen.
  const limited = spec.limits && game.limits !== false && (!spec.limits.modes || spec.limits.modes.includes(mode)) ? spec.limits : undefined;
  const [frags, setFrags] = useState<number>(MATCH_LIMITS.frags);
  const [minutes, setMinutes] = useState<number>(MATCH_LIMITS.minutes);
  const limits = limited && { ...(limited.frags ? { frags } : {}), ...(limited.minutes ? { minutes } : {}) };
  useEffect(() => {
    if (opened) setMap(firstMap(maps, spec) ?? null);
  }, [opened, game.id]);
  return (
    <Dialog
      opened={opened}
      onClose={onClose}
      title='Start a server'
      icon='server'
      subtitle={game.title}
      size='md'
      floating
      onSubmit={() => map && onStart({ map, maxPlayers, mode, ...(bots && cpu ? { bots: { skill, fill: filled } } : {}), ...(limits ? { limits } : {}) })}
    >
      {maps.length > 1 && (
        <Select
          label='Map'
          data={maps.map((name) => ({ value: name, label: game.mapTitles?.[name] ? `${game.mapTitles[name]} (${name})` : name }))}
          value={map}
          onChange={setMap}
          searchable
          nothingFoundMessage='No map by that name'
          allowDeselect={false}
        />
      )}
      {
        // A few modes side by side; more in a list, where they fit.
        spec.modes.length > MODES_SIDE_BY_SIDE
          ? <Select label='Mode' data={spec.modes} value={mode} onChange={(value) => value && setMode(value)} allowDeselect={false} />
          : spec.modes.length > 1 && <SegmentedControl value={mode} onChange={setMode} data={spec.modes} />
      }
      {spec.maxPlayers > 2 && (
        <NumberInput
          label='Players'
          min={2}
          max={spec.maxPlayers}
          value={maxPlayers}
          onChange={(value) => setMaxPlayers(Math.min(spec.maxPlayers, Number(value) || spec.defaultPlayers))}
        />
      )}
      {bots && (
        <Switch
          label='Bots'
          description='They take the seats nobody has, and give each up as someone joins.'
          checked={cpu}
          onChange={(event) => setCpu(event.currentTarget.checked)}
          data-game-start-bots
        />
      )}
      {bots && cpu && (skills.length > MODES_SIDE_BY_SIDE
        ? <Select label='Skill' data={skills} value={skill} onChange={(value) => value && setSkill(value)} allowDeselect={false} />
        : skills.length > 1 && <SegmentedControl value={skill} onChange={setSkill} data={skills} />)}
      {bots && cpu && maxPlayers > 2 && (
        <NumberInput
          label='Fill up to'
          suffix=' players'
          min={2}
          max={maxPlayers}
          value={filled}
          onChange={(value) => setFill(Math.min(maxPlayers, Number(value) || maxPlayers))}
        />
      )}
      {limited && (
        <Group grow align='flex-start'>
          {limited.frags && (
            <NumberInput
              label='Frag limit'
              description='0 for none'
              min={0}
              max={MATCH_LIMIT_MOST}
              value={frags}
              onChange={(value) => setFrags(Math.min(MATCH_LIMIT_MOST, Math.max(0, Math.round(Number(value) || 0))))}
              data-game-start-frags
            />
          )}
          {limited.minutes && (
            <NumberInput
              label='Time limit'
              description='0 for none'
              suffix=' min'
              min={0}
              max={MATCH_LIMIT_MOST}
              value={minutes}
              onChange={(value) => setMinutes(Math.min(MATCH_LIMIT_MOST, Math.max(0, Math.round(Number(value) || 0))))}
              data-game-start-minutes
            />
          )}
        </Group>
      )}
      <Text size='xs' c='dimmed'>
        EiN runs the server until you stop it or nobody plays on it for a while, beside any others of the game. Its Join, at the foot of the game's frame and under
        Multiplayer, enters it, for everyone here who has the game and anyone with a share link to it. You may host {HOSTED_EACH} at once.
      </Text>
      <DialogActions>
        <Button variant='default' onClick={onClose}>Cancel</Button>
        <Button type='submit' disabled={!map} data-game-start-submit>Start server</Button>
      </DialogActions>
    </Dialog>
  );
}
