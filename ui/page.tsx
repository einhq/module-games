import {
  ActionIcon,
  Box,
  Button,
  Combobox,
  CopyButton,
  Group,
  Loader,
  Menu,
  NumberInput,
  Paper,
  ScrollArea,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
  Tooltip,
  UnstyledButton,
  useCombobox,
} from '@mantine/core';
import { Dialog, DialogActions, EntityDetailHeader, HeaderTrail, TablerIcon } from '@ein/ui/components';
import { usePhone, usePolledCommand } from '@ein/ui/hooks';
import { fileUrl, formatBytes, formatDateTime, shq } from '@ein/ui/lib';
import { currentUser, execCommand, notify } from '@ein/ui/signals';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import type { GameEntry, GameModule, GamesCatalog, Invite, MultiplayerSpec, Seat, ServerInfo } from '../lib/api.ts';
import { type GameAdapter, quitted, type RunningGame, type Sound } from './adapter.ts';
import { useGameInput } from './input.ts';
import { KEYS_PANEL_MAX, KEYS_PANEL_MIN, KEYS_PANEL_MIN_HEADER, KeysDialog, KeysPanel, useKeyboard, useWidth } from './keys.tsx';
import { useGameLoop } from './loop.ts';
import {
  acceptInvitation,
  checkInvitation,
  hostServer,
  type InvitedGame,
  invitedGame,
  inviteToServer,
  type Joined,
  joinServer,
  type Link,
  openLink,
  SERVERS_COMMAND,
  stopServer,
} from './multiplayer.ts';
import { DEFAULT_FRAME, describe, firstMap, type FrameSize, frameWidth, gamePath, LOG_TAIL, pixelated, playedWith, serverLine, stopGame } from './play.ts';
import { keeper, loadKept, savesFolder } from './saves.ts';
import { openSound } from './sound.ts';

/** The narrowest header whose buttons stand at its right, beside the title rather than under it. */
const ASIDE_MIN_HEADER = 900;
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
  | { kind: 'running'; running: RunningGame; seat?: Seat }
  | { kind: 'error'; message: string };

/** A game on another EiN, which an invitation's link opens: played with this game, from its host, once Play is clicked. */
type Remote = { link: string; invited: InvitedGame; host: string };

/** Something that cannot be taken back, asked for first: what the confirmation says, and what doing it runs. */
type Confirmation = { title: string; icon: string; text: string; action: string; run: () => Promise<void> };

/** How a game is started from the page: alone, or in the seat `sit` takes on a server, whose game ending under the player `onEnded` hears; on `map`. */
type Play = { sit?: () => Promise<Joined>; onEnded?: () => void; map?: string };

/** What another game's page is handed in its location's state when an invitation is played with that game: the link, to connect with there. */
type Handed = { invitation?: string };

/** The command that answers every game module and its games. */
const CATALOG_COMMAND = 'games-list';

/** How often the games hosted are asked for again. */
const SERVERS_POLL_MS = 3000;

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

/**
 * A game's picture as an image's source: a `data:` URL as it is, a path in EiN's tree through
 * `/file`, with `taken` after it once the page has taken a new picture to the same path, so the
 * browser fetches it again rather than show the one it has.
 */
const coverSource = (cover: string, taken = 0): string => cover.startsWith('data:') ? cover : `${fileUrl(cover)}${taken ? `?taken=${taken}` : ''}`;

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
 * fullscreen, and ⋮ with Keys, Use this frame as cover, while the game runs and its module says where
 * a picture of it goes (`GameEntry.coverPath`), and Delete game. Where a keyboard plays a game whose
 * module draws its keys (`adapter.keys`), a wide header has them in a panel above the controls, whose F11
 * row is the fullscreen button then, and Keys opens a dialog to change them in. Until the game runs, and after it ends, its cover stands
 * dimmed in the frame behind the play button. A
 * click on Play starts the game, which is also the click a browser wants before a page may make
 * sound; with `adapter.pointer` a click on the running game hands it the mouse, and while the game
 * has the mouse or the focus it takes every key it knows before the shell does; fullscreen follows
 * the game's own menu, F11 and the header's button (`useGameInput`). A
 * game an administrator may download, not here yet, says what it is and offers Download in Play's place.
 *
 * The player's files of the game are kept in their home (`savesFolder`): read before the game
 * starts, and written as the game writes them. Without an account nothing is kept.
 *
 * Playing together is in the header, for a game its module hosts: Start server has EiN run a server
 * of the game, Invite gives a link to it for someone on another EiN, and Connect takes such a link
 * from another EiN. Play then enters the game on that server, else plays alone.
 */
function GameView<G extends GameEntry>({ adapter, id }: { adapter: GameAdapter<G>; id: string }) {
  const phone = usePhone();
  const navigate = useNavigate();
  const location = useLocation();
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<RunningGame | null>(null);
  const sound = useRef<Sound | null>(null);
  // The connection to the server, while the game is played on one.
  const link = useRef<Link | null>(null);
  const log = useRef<string[]>([]);
  const [games, setGames] = useState<G[] | null>(null);
  const [listError, setListError] = useState<string>();
  const [catalog, setCatalog] = useState<GamesCatalog | null>(null);
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [muted, setMuted] = useState(() => remembered(MUTED_KEY) === '1');

  const game = games?.find((each) => each.id === id);
  const installed = game?.state === 'installed';
  // The module's drop-in, for how its games are fetched and played together.
  const module: GameModule | undefined = catalog?.modules.find((each) => each.name === adapter.module);
  const spec = installed && game.hostable ? module?.multiplayer : undefined;
  const user = currentUser.value;

  const refresh = useCallback(() => {
    adapter.list().then((found) => {
      setGames(found);
      setListError(undefined);
    }, (error) => setListError(messageOf(error)));
    // Without the catalog the game is still played, alone, and nothing is fetched.
    execCommand<GamesCatalog>(CATALOG_COMMAND).then(setCatalog, () => setCatalog({ modules: [], games: [], problems: [] }));
  }, [adapter]);
  useEffect(refresh, [refresh]);

  const [fetching, setFetching] = useState(false);
  const fetchGame = useCallback(async () => {
    if (!game || !module?.fetch) return;
    setFetching(true);
    try {
      await execCommand(`${module.fetch} ${shq(game.id)}`);
    } catch (error) {
      failed(`${game.title} was not downloaded`)(error);
    } finally {
      setFetching(false);
      refresh();
    }
  }, [game, module?.fetch, refresh]);

  // Done with the game: `ended` when it has ended itself, Quit included, and wrote its settings
  // then if it could. Otherwise the player's settings are kept as Quit keeps them, while the game is
  // still there to write them; and a server is told the player has gone, before the connection to it
  // closes. The game hears last that it is stopped.
  const stop = useCallback((ended = false) => {
    const running = engine.current;
    engine.current = null;
    if (!ended) {
      try {
        running?.keep?.();
        if (link.current) running?.disconnect?.();
      } catch {
        // A game that already ended wrote them when it did.
      }
    }
    stopGame(running);
    link.current?.close();
    link.current = null;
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
        if (link.current && !event.persisted) engine.current?.disconnect?.();
      } catch {
        // A game that already ended wrote them when it did.
      }
    };
    globalThis.addEventListener('pagehide', onHide);
    return () => globalThis.removeEventListener('pagehide', onHide);
  }, []);

  const transport = module?.multiplayer?.transport ?? 'server';
  const play = useCallback(async ({ sit, onEnded, map }: Play = {}) => {
    if (!game || game.state !== 'installed') return;
    stop();
    log.current = [];
    setState({ kind: 'loading', online: !!sit });
    frame.current?.focus();
    // Opened in the click, before anything is awaited: a browser lets a page make sound only then.
    const audio = openSound();
    audio.setMuted(muted);
    sound.current = audio;
    try {
      // Someone signed in plays with their saves and settings of this game; without an account they
      // last as long as the page.
      const username = currentUser.value?.username;
      const folder = username && adapter.kept ? savesFolder(username, adapter.module, game.id) : undefined;
      const kept = folder && adapter.kept ? await loadKept(folder, adapter.kept) : [];
      const joined = sit ? await sit() : undefined;
      const seat = joined && { ...joined.seat, title: game.title };
      const online = joined && seat ? await openLink(seat, transport, joined.open) : undefined;
      // Another start, or leaving, while this one waited.
      if (sound.current !== audio) {
        online?.close();
        return;
      }
      link.current = online ?? null;
      const running = await adapter.start({
        game,
        sound: audio,
        kept,
        ...(folder && adapter.kept ? { onKeep: keeper(folder, adapter.kept, failed('The game was not saved')) } : {}),
        // Someone without a name of their own in the game plays under their account's.
        ...(username ? { name: username } : {}),
        ...(map ? { map } : {}),
        ...(online && seat ? { online: { network: online.network, address: seat.address } } : {}),
        log: (line) => {
          log.current = [...log.current.slice(-(LOG_TAIL - 1)), line];
          console.info(`[${adapter.module}] ${line}`);
        },
      });
      if (sound.current !== audio) {
        stopGame(running);
        return;
      }
      engine.current = running;
      setState({ kind: 'running', running, ...(seat ? { seat } : {}) });
      frame.current?.focus();
      // The server stopped, or the connection to it broke: the game has nobody to play with.
      void online?.ended.then((reason) => {
        if (link.current !== online) return;
        stop();
        onEnded?.();
        setState({ kind: 'error', message: `The game on the server ${seat?.server} ended: ${reason}` });
      });
    } catch (error) {
      if (sound.current !== audio) return;
      stop();
      setState({ kind: 'error', message: describe(error, log.current) });
    }
  }, [adapter, game, muted, stop, transport]);

  // The frame the game draws, and the shape it is shown at: the adapter's when it gives one, which
  // holds whatever size the game draws at (a game whose pixels are not square), else each frame's
  // own while the game runs, and the first shape before and after, which the cover is drawn at. How
  // many of the screen's pixels it is shown across says whether its pixels stay square.
  const running = state.kind === 'running' ? state.running : null;
  const [drawn, setDrawn] = useState<FrameSize>(adapter.frame ?? DEFAULT_FRAME);
  const shape = adapter.frame ?? (running ? drawn : DEFAULT_FRAME);
  useGameLoop(running, canvas, (error) => {
    // A game stopped before the loop let go of it is not the game on the page.
    if (engine.current !== running) return;
    // The game has ended: it wrote its settings itself on Quit, and can write nothing after an error.
    stop(true);
    // Quit from the game's menu leaves the page as it was before Play.
    setState(quitted(error) ? { kind: 'idle' } : { kind: 'error', message: describe(error, log.current) });
  }, (width, height) => setDrawn({ width, height }));
  const { locked, focused, fullscreen, toggleFullscreen } = useGameInput(running, frame, adapter.pointer === true);

  // The game's keys where a keyboard plays: in a panel at the header's top right, above its buttons,
  // where it is wide enough, and in the dialog Keys under ⋮ opens.
  const keyboard = useKeyboard();
  const [top, topWidth] = useWidth();
  const [keysOpen, setKeysOpen] = useState(false);
  const keys = adapter.keys && game && keyboard && !phone && (adapter.keys.has?.(game) ?? true) ? adapter.keys : undefined;
  const panel = !!keys && topWidth >= KEYS_PANEL_MIN_HEADER;
  const panelWidth = Math.round(Math.min(KEYS_PANEL_MAX, Math.max(KEYS_PANEL_MIN, topWidth * 0.38)));
  // In a header wide enough, the buttons stand at its bottom right, under the keys' panel, and the
  // title and the lines under it at its foot on the left, clear of them; a narrower one, a phone's
  // too, keeps them under the title, as every page's does.
  const aside = !phone && topWidth >= ASIDE_MIN_HEADER;
  const [side, sideWidth] = useWidth();
  const clear = aside && sideWidth ? Math.max(240, topWidth - sideWidth - 64) : undefined;

  // A hidden page draws no frames, so the game stands still; its sound and music wait with it.
  useEffect(() => {
    const onVisibility = () => sound.current?.hold(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  const toggleMuted = () => {
    const next = !muted;
    setMuted(next);
    remember(MUTED_KEY, next ? '1' : '0');
    sound.current?.setMuted(next);
    frame.current?.focus();
  };

  const [shownPixels, setShownPixels] = useState(0);
  const framed = !!game;
  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setShownPixels(node.clientWidth * devicePixelRatio));
    observer.observe(node);
    return () => observer.disconnect();
  }, [framed]);

  // How many pictures the page has taken of the game, which its cover's address carries.
  const [taken, setTaken] = useState(0);
  // The frame on the screen as the game's picture, at the game's own size: the canvas holds it as
  // the game drew it last, and the game goes on running while it is written to the module's
  // `coverPath`, in place of what was there.
  const takeCover = useCallback(async () => {
    const node = canvas.current;
    const path = game?.coverPath;
    if (!game || !node || !path) return;
    try {
      const png = await new Promise<Blob>((resolve, reject) => node.toBlob((blob) => blob ? resolve(blob) : reject(new Error('the frame could not be read')), 'image/png'));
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
  }, [game, refresh]);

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
          navigate('/games');
        } catch (error) {
          failed(`${game.title} was not deleted`)(error);
          refresh();
        }
      },
    });
  }, [game, stop, navigate, refresh]);

  // The games hosted of this one, asked for again every few seconds while it can be played together.
  const servers = usePolledCommand<ServerInfo[]>(SERVERS_COMMAND, !!spec, SERVERS_POLL_MS);
  const ours = spec ? (servers.data ?? []).filter((server) => server.module === adapter.module && server.game === id) : [];
  const [remote, setRemote] = useState<Remote | null>(null);
  // The server hosted here for the game, which Play joins; a game played on another EiN has none here.
  const hosted = remote ? undefined : ours.find((server) => server.state === 'running' || server.state === 'starting');
  const [hosting, setHosting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [invite, setInvite] = useState<Invite>();

  /** Enter the game: on the other EiN it is connected to, on the server hosted here for it, else alone. */
  const enter = useCallback(() => {
    if (remote) {
      const { link, invited } = remote;
      return void play({ sit: () => acceptInvitation(link, invited), onEnded: () => setRemote(null) });
    }
    const server = ours.find((found) => found.state === 'running');
    if (server) return void play({ sit: async () => ({ seat: await joinServer(server.id) }) });
    void play();
  }, [remote, ours, play]);

  // A server of the game, which runs until it is stopped or nobody plays on it.
  const startServer = useCallback((map: string, maxPlayers: number, mode: string) => {
    setHosting(false);
    setStarting(true);
    hostServer(adapter.module, id, map, maxPlayers, mode).then(() => servers.refetch(), failed('The server did not start')).finally(() => setStarting(false));
  }, [adapter.module, id, servers.refetch]);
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
        if (state.kind === 'running' && state.seat?.server === server.id) {
          stop();
          setState({ kind: 'idle' });
        }
        await stopServer(server.id).catch(failed('The server was not stopped'));
        void servers.refetch();
      },
    });
  }, [state, stop, servers.refetch]);
  const inviteGuest = useCallback((server: ServerInfo) => {
    inviteToServer(server.id).then(setInvite, failed('Nobody was invited'));
  }, []);

  /**
   * Connect to the game an invitation's `link` opens on another EiN; throws why not. It is played
   * with the game here that `playedWith` chooses: this one, or another game's page, which connects
   * once it is open.
   */
  const connect = useCallback(async (raw: string) => {
    const link = raw.trim();
    const invited = invitedGame(link);
    if (!invited) throw new Error(`the link does not say which game it is for: it ends in #${adapter.module}:…`);
    if (invited.module !== adapter.module) {
      const other = catalog?.modules.find((each) => each.name === invited.module)?.title ?? invited.module;
      throw new Error(`the link is for a game of ${other}, not of ${adapter.title}: connect from that game's page`);
    }
    const chosen = playedWith(games ?? [], invited);
    if (!chosen) throw new Error(`there is no ${adapter.title} game here with the map ${invited.map}`);
    const host = await checkInvitation(link);
    setConnecting(false);
    if (chosen.id !== id) {
      navigate(gamePath(location.pathname, chosen.id), { state: { invitation: link } satisfies Handed });
      return;
    }
    if (state.kind === 'loading' || state.kind === 'running') {
      stop();
      setState({ kind: 'idle' });
    }
    setRemote({ link, invited, host });
  }, [adapter, catalog, games, id, location.pathname, navigate, state.kind, stop]);
  const disconnect = useCallback(() => {
    if (remote && (state.kind === 'loading' || state.kind === 'running')) {
      stop();
      setState({ kind: 'idle' });
    }
    setRemote(null);
  }, [state.kind, remote, stop]);

  // An invitation another game's page handed this one: connected to once the games are known.
  const handed = (location.state as Handed | null)?.invitation;
  useEffect(() => {
    if (!handed || !games) return;
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
    connect(handed).catch(failed('Not connected'));
  }, [handed, games]);

  const title = game?.title ?? adapter.title;
  const offered = game?.state === 'offered';
  const map = game && installed && adapter.startsOnMap && game.maps?.length
    ? <MapChoice maps={game.maps} titles={game.mapTitles} disabled={state.kind === 'loading'} onChoose={(chosen) => void play({ map: chosen })} />
    : undefined;

  // How the game is played, and what a click does now: the header's line under the description. The
  // keys' panel, where it is shown, says the keys in place of the module's line.
  const help = (
    <Text size='xs' c='gray.4' lineClamp={2} data-game-help>
      {state.kind === 'running' && state.seat ? `On ${state.seat.server}, ${state.seat.title} on ${state.seat.map}. ` : ''}
      {state.kind !== 'running'
        ? ''
        : adapter.pointer
        ? locked
          ? 'Escape gives the mouse back. '
          : state.running.menu
          ? 'Click the game to give it the keyboard, and the mouse while none of its menus is up. '
          : 'Click the game to give it the mouse and the keyboard. '
        : focused
        ? ''
        : 'Click the game to give it the keyboard. '}
      {panel ? '' : `${adapter.help} F11 toggles fullscreen.`}
    </Text>
  );

  // The header's buttons: under the title on a phone, else at the header's bottom right.
  const controls = game && (
    <Group gap='xs' wrap={phone ? 'wrap' : 'nowrap'} justify='flex-end' data-game-controls>
      {spec && (
        <Multiplayer
          hosted={hosted}
          remote={remote}
          starting={starting}
          onStart={() => setHosting(true)}
          onStop={stopHosted}
          onInvite={inviteGuest}
          onConnect={() => setConnecting(true)}
          onDisconnect={disconnect}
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
      {((installed && game.path) || keys) && (
        <GameMenu
          onKeys={keys && (() => setKeysOpen(true))}
          onCover={state.kind === 'running' && game.coverPath ? takeCover : undefined}
          onDelete={installed && game.path ? remove : undefined}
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
      <Box ref={top} pos='relative' style={{ flex: 'none' }} data-game-header={panel ? 'keys' : undefined}>
        {/* Room in the header for the keys' panel above the buttons at its right. */}
        <style>{"[data-game-header='keys'] .mrx-entity-header { min-height: 236px; }"}</style>
        <EntityDetailHeader
          eyebrow={<HeaderTrail steps={[{ label: 'Games', to: '/games' }]} />}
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
              top: 16,
              right: 'var(--mantine-spacing-md)',
              bottom: 'var(--mantine-spacing-md)',
              // Over the header, which sticks at 99.
              zIndex: 100,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-end',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            {panel ? <KeysPanel keys={keys} game={game} width={panelWidth} fullscreen={{ disabled: state.kind !== 'running', toggle: toggleFullscreen }} /> : <span />}
            {controls}
          </Box>
        )}
      </Box>
      {keys && game && <KeysDialog keys={keys} game={game} opened={keysOpen} onClose={() => setKeysOpen(false)} />}
      <ConfirmDialog confirmation={confirming} onClose={() => setConfirming(null)} />
      {spec && game && (
        <>
          <InviteDialog invite={invite} onClose={() => setInvite(undefined)} />
          <ConnectDialog opened={connecting} module={adapter.module} onClose={() => setConnecting(false)} onConnect={connect} />
          <StartDialog opened={hosting} game={game} spec={spec} onClose={() => setHosting(false)} onStart={startServer} />
        </>
      )}
      {!game ? <Absent listing={!games && !listError} error={listError} /> : (
        <Box
          ref={frame}
          tabIndex={0}
          data-game-state={offered ? 'offered' : state.kind}
          onMouseDown={() => frame.current?.focus()}
          p={fullscreen ? 0 : 'md'}
          style={{
            flex: 1,
            minHeight: 0,
            outline: 'none',
            containerType: 'size',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 'var(--mantine-spacing-xs)',
            background: fullscreen ? '#000' : undefined,
          }}
        >
          {/* As large as fits, at the frame's shape: a frame drawn at another shape (a console's 8:7) is stretched to it, not let grow taller. */}
          <Box
            pos='relative'
            style={{
              width: frameWidth(shape),
              aspectRatio: `${shape.width} / ${shape.height}`,
              minHeight: 0,
              background: '#000',
              flex: 'none',
            }}
          >
            <canvas
              ref={canvas}
              width={drawn.width}
              height={drawn.height}
              // The pointer would stand over the game's view; once the game has the mouse the browser hides it anyway.
              style={{
                width: '100%',
                height: '100%',
                imageRendering: pixelated(drawn, shownPixels) ? 'pixelated' : 'auto',
                display: 'block',
                cursor: state.kind === 'running' ? 'none' : undefined,
              }}
            />
            {state.kind !== 'running' && (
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
                  background: game.cover
                    ? `linear-gradient(rgba(0, 0, 0, 0.6), rgba(0, 0, 0, 0.6)), center / 100% 100% no-repeat url("${coverSource(game.cover, taken)}") #000`
                    : 'rgba(0, 0, 0, 0.75)',
                  imageRendering: 'pixelated',
                }}
              >
                {offered ? <Offer game={game} admin={user?.admin === true} canFetch={!!module?.fetch} fetching={fetching} onFetch={() => void fetchGame()} /> : (
                  <>
                    {state.kind === 'error' && (
                      <Stack gap={4} maw={640} w='100%' data-game-error>
                        <Text c='red.5' fw={600}>{title} stopped</Text>
                        <Text c='gray.3' size='sm' style={{ whiteSpace: 'pre-wrap', fontFamily: 'monospace' }}>{state.message}</Text>
                      </Stack>
                    )}
                    {state.kind === 'loading'
                      ? (
                        <Stack align='center' gap={6}>
                          <Loader />
                          {state.online && <Text c='gray.4' size='sm'>Joining the game…</Text>}
                        </Stack>
                      )
                      : (
                        <UnstyledButton onClick={enter} aria-label={`Play ${title}`} data-game-play style={{ textAlign: 'center' }}>
                          <Stack align='center' gap={6}>
                            <TablerIcon name='player-play-filled' size={112} color='#fff' style={{ filter: 'drop-shadow(0 2px 8px rgba(0, 0, 0, 0.6))' }} />
                            {remote && <Text c='gray.2' size='sm'>On the server at {remote.host}</Text>}
                            {hosted?.state === 'running' && <Text c='gray.2' size='sm'>{serverLine(hosted, spec)}</Text>}
                          </Stack>
                        </UnstyledButton>
                      )}
                  </>
                )}
              </Stack>
            )}
          </Box>
        </Box>
      )}
    </Paper>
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
  return (
    <Stack flex={1} align='center' justify='center' gap='md' p='md' data-game-state={listing ? 'listing' : 'missing'}>
      {listing ? <Loader /> : (
        <>
          <Text c={error ? 'red' : 'dimmed'} ta='center'>
            {error ?? 'This game is not here: it may have been deleted, or its module no longer has it.'}
          </Text>
          <Button component={RouterLink} to='/games' variant='light' leftSection={<TablerIcon name='arrow-left' size={16} />}>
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
 * ⋮ with the game's Keys, where its module draws them and a keyboard plays, and what is done to the
 * game itself: Use this frame as cover, while it runs and its module takes one, and Delete game, for
 * a game whose files are here.
 */
function GameMenu({ onKeys, onCover, onDelete }: { onKeys?: () => void; onCover?: () => void; onDelete?: () => void }) {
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
 * The header's buttons for playing together. Start server, or Stop server for the one who started it
 * and an administrator, while the game is not connected to another EiN; Invite while a server of it
 * runs here; and Connect, or Disconnect once connected, while none runs here.
 */
function Multiplayer({ hosted, remote, starting, onStart, onStop, onInvite, onConnect, onDisconnect }: {
  hosted?: ServerInfo;
  remote: Remote | null;
  starting: boolean;
  onStart: () => void;
  onStop: (server: ServerInfo) => void;
  onInvite: (server: ServerInfo) => void;
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  const user = currentUser.value;
  const mine = !!hosted && (hosted.startedBy === user?.username || user?.admin === true);
  return (
    <>
      {!remote && (!hosted || hosted.state === 'starting') && (
        <Button
          size='xs'
          variant='light'
          leftSection={<TablerIcon name='server' size={16} />}
          loading={starting || hosted?.state === 'starting'}
          disabled={!user}
          onClick={onStart}
          data-game-start
        >
          Start server
        </Button>
      )}
      {!remote && hosted?.state === 'running' && mine && (
        <Button
          size='xs'
          variant='light'
          color='red'
          leftSection={<TablerIcon name='server-off' size={16} />}
          onClick={() => onStop(hosted)}
          data-game-stop
        >
          Stop server
        </Button>
      )}
      {hosted?.state === 'running' && user && (
        <Button
          size='xs'
          variant='light'
          leftSection={<TablerIcon name='user-plus' size={16} />}
          onClick={() => onInvite(hosted)}
          data-game-invite
        >
          Invite
        </Button>
      )}
      {!hosted && (remote
        ? (
          <Button size='xs' variant='light' leftSection={<TablerIcon name='plug-connected-x' size={16} />} onClick={onDisconnect} data-game-disconnect>
            Disconnect
          </Button>
        )
        : (
          <Button size='xs' variant='light' leftSection={<TablerIcon name='plug-connected' size={16} />} onClick={onConnect} data-game-connect>
            Connect
          </Button>
        ))}
    </>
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

/** A guest's invitation, to pass on: the link opens their seat in the game, played with their own EiN's copy of it. */
function InviteDialog({ invite, onClose }: { invite?: Invite; onClose: () => void }) {
  return (
    <Dialog
      opened={!!invite}
      onClose={onClose}
      title='Invite someone from another EiN'
      icon='user-plus'
      subtitle={invite && `${invite.title} on ${invite.map}`}
      size='md'
      floating
    >
      {invite && (
        <>
          <Text size='sm'>
            Send this link to someone on another EiN. On the game's page there they choose Connect, paste it, and play {invite.title}{' '}
            with their own copy of the game. Anyone with the link can join, until {formatDateTime(invite.expires)}.
          </Text>
          <Group gap='xs' wrap='nowrap'>
            <TextInput style={{ flex: 1 }} readOnly value={invite.link} onFocus={(event) => event.currentTarget.select()} data-game-invite-link />
            <CopyButton value={invite.link}>
              {({ copied, copy }) => <Button variant='light' onClick={copy}>{copied ? 'Copied' : 'Copy'}</Button>}
            </CopyButton>
          </Group>
          <DialogActions>
            <Button onClick={onClose}>Done</Button>
          </DialogActions>
        </>
      )}
    </Dialog>
  );
}

/** Connect to a game on another EiN with the link its invitation gave; `onConnect` throws why it could not. */
function ConnectDialog({ opened, module, onClose, onConnect }: {
  opened: boolean;
  module: string;
  onClose: () => void;
  onConnect: (link: string) => Promise<void>;
}) {
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!opened) return;
    setLink('');
    setError(undefined);
  }, [opened]);
  const submit = () => {
    if (!link.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    onConnect(link).catch((reason) => {
      const message = messageOf(reason);
      setError(message.charAt(0).toUpperCase() + message.slice(1));
    }).finally(() => setBusy(false));
  };
  return (
    <Dialog opened={opened} onClose={onClose} title='Connect to another EiN' icon='plug-connected' size='md' floating onSubmit={submit}>
      <Text size='sm'>
        Paste the link someone on another EiN invited you with. Play then enters their game, played with the copy of the game here.
      </Text>
      <TextInput
        label='Invitation link'
        placeholder={`https://…/__invite/…#${module}:…`}
        value={link}
        onChange={(event) => setLink(event.currentTarget.value)}
        error={error}
        data-autofocus
        data-game-invitation
      />
      <DialogActions>
        <Button variant='default' onClick={onClose}>Cancel</Button>
        <Button type='submit' loading={busy} disabled={!link.trim()} data-game-connect-submit>Connect</Button>
      </DialogActions>
    </Dialog>
  );
}

/** Start a server of `game`: on which map, in which of the module's modes, and for how many. */
function StartDialog({ opened, game, spec, onClose, onStart }: {
  opened: boolean;
  game: GameEntry;
  spec: MultiplayerSpec;
  onClose: () => void;
  onStart: (map: string, maxPlayers: number, mode: string) => void;
}) {
  const maps = game.maps ?? [];
  const [map, setMap] = useState<string | null>(null);
  const [mode, setMode] = useState(spec.modes[0]?.value ?? '');
  const [maxPlayers, setMaxPlayers] = useState<number>(spec.defaultPlayers);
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
      onSubmit={() => map && onStart(map, maxPlayers, mode)}
    >
      <Select
        label='Map'
        data={maps.map((name) => ({ value: name, label: game.mapTitles?.[name] ? `${game.mapTitles[name]} (${name})` : name }))}
        value={map}
        onChange={setMap}
        searchable
        allowDeselect={false}
      />
      {spec.modes.length > 1 && <SegmentedControl value={mode} onChange={setMode} data={spec.modes} />}
      <NumberInput
        label='Players'
        min={2}
        max={spec.maxPlayers}
        value={maxPlayers}
        onChange={(value) => setMaxPlayers(Math.min(spec.maxPlayers, Number(value) || spec.defaultPlayers))}
      />
      <Text size='xs' c='dimmed'>
        EiN runs the server until you stop it or nobody plays on it for a while. Play enters it, here and for everyone else here who has the game, and Invite lets someone from
        another EiN in.
      </Text>
      <DialogActions>
        <Button variant='default' onClick={onClose}>Cancel</Button>
        <Button type='submit' disabled={!map} data-game-start-submit>Start server</Button>
      </DialogActions>
    </Dialog>
  );
}
