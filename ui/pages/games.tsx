import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Center,
  Divider,
  getDefaultZIndex,
  Group,
  Loader,
  Paper,
  Portal,
  Radio,
  SimpleGrid,
  Stack,
  Text,
  Title,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import { useSignals } from '@preact/signals-react/runtime';
import {
  CardGrid,
  Dialog,
  DialogActions,
  EmptyState,
  EntityCard,
  EntityDetailHeader,
  HeaderChoice,
  HeaderChoices,
  HeaderFilterBar,
  HeaderStats,
  ListFilterInput,
  Markdown,
  PageLoader,
  TablerIcon,
} from '@ein/ui/components';
import { useCommand, usePolledCommand, useUrlParam } from '@ein/ui/hooks';
import { countOf, fileUrl, formatBytes, matchesText, shq } from '@ein/ui/lib';
import {
  addToQueue,
  currentUser,
  execCommand,
  loadStars,
  mayWrite,
  notify,
  readDroppedFiles,
  setStarred,
  starredPaths,
  uploadBatchDone,
  uploadReading,
} from '@ein/ui/signals';
import { type ComponentProps, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { type AddedGames, type CatalogGame, type GameModule, gameNameOf, type GamesCatalog, type ServerInfo } from '../../lib/api.ts';
import {
  anyPlacement,
  type Choice,
  choicesOf,
  choiceText,
  type DropGroup,
  type Dropped,
  eachFile,
  groupDropped,
  magicLength,
  placementsOf,
  recognised,
  targetDir,
  topFiles,
} from '../drops.ts';
import { addedGames, gamesJoinState, gamesListState, gameSort, genreOf, genresOf, ofGenre, opening, ordered } from '../list.ts';
import { fetchable, fetchCommand, joinable, serverLine } from '../play.ts';

/** The command that answers the games hosted here, of every game module. */
const SERVERS_COMMAND = 'games-servers';

/** How often the games hosted are asked for again: each asking reads every game module's games. */
const SERVERS_POLL_MS = 15_000;

/** The page draws its own band edge to edge. */
export const handle = { fullBleed: true };

/** The icon a game without a cover stands with: its module's, a Tabler icon's name or a picture in EiN's tree. */
function ModuleIcon({ module, size = 40 }: { module?: GameModule; size?: number }) {
  const icon = module?.icon;
  // A picture in EiN's tree is drawn as a mask in the text's colour, as the sidebar draws one.
  return <TablerIcon name={icon ?? 'device-gamepad-2'} size={size} />;
}

/** A game's cover, a path in EiN's tree, as an image's source: its file. */
const coverUrl = (cover?: string): string | undefined => cover ? fileUrl(cover) : undefined;

/**
 * A thing dropped that more than one place, or none, could take, and the place chosen for it: the
 * index of one of its choices, `LEAVE_OUT`, or nothing yet.
 */
type Question = { group: DropGroup<File>; matched: boolean; choices: Choice[]; picked: string | null };

/** The chooser's answer that uploads a thing nowhere. */
const LEAVE_OUT = 'none';

/** The Genre choice for games of every genre, those that say none too, which the address leaves out. */
const ALL_GENRES = 'all';

/** An `<input>` that picks a folder, with everything in it, rather than files. */
const FOLDER_INPUT = { webkitdirectory: '' } as ComponentProps<'input'>;

const carriesFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') ?? false;

/**
 * `/games`: a card for each game the installed game modules have, the installed ones first, each
 * opening the page its module plays it on; then the games offered free, which an administrator
 * fetches. Files and folders dropped anywhere on the page are tried against every module's rules
 * (`drops.ts`) and uploaded as the one that holds says, a new game or into a game; when several could take one, or
 * none recognises it, a dialog asks where it goes. **Upload files** and **Upload folder** pick files
 * or a folder that go the same way. Nothing dropped starts by itself. The header's ?
 * says how each module wants its games put together before they are dropped (`GamesHelp`).
 *
 * **Genre** on the right of the filter box narrows the cards to the games of one genre, of those the
 * games say, when there is more than one way to narrow them; **Sort** orders the installed ones by
 * title, A to Z, or the games added last first. The free downloads stay by title. Both are in the
 * page's address (`genre`, `sort`), with the filter's text (`q`), which narrows what the genre shows
 * and matches a game's genre and module too, and a game opened here links back to the page as it stood.
 *
 * Above the cards, **Playing now** lists the games hosted here that run, of every module: a row each,
 * whose game, whose server and how it is played, which opens the game's page with that server's Join
 * first at its frame's foot (`gamesJoinState`).
 *
 * As the page opens, without a genre and with nothing typed, it shows the reader's favourite games
 * (`opening`), those they starred with the heart over a card's picture (`FavouriteButton`); with
 * none, every game. A genre or typing finds every game. The grid draws only the cards near the
 * screen, so a long list of games costs a screenful.
 */
export default function GamesPage() {
  useSignals();
  const navigate = useNavigate();
  const location = useLocation();
  const catalog = useCommand<GamesCatalog>('games-list');
  const servers = usePolledCommand<ServerInfo[]>(SERVERS_COMMAND, true, SERVERS_POLL_MS);
  const [text, setText] = useUrlParam('q');
  const [genreParam, setGenre] = useUrlParam('genre');
  const [sortParam, setSort] = useUrlParam('sort');
  const sort = gameSort(sortParam);
  const admin = currentUser.value?.admin === true;

  const modules = catalog.data?.modules ?? [];
  const moduleOf = useMemo(() => new Map(modules.map((module) => [module.name, module])), [catalog.data]);
  useEffect(() => void loadStars(), []);
  const favourites = starredPaths.value;
  const games = catalog.data?.games ?? [];
  // A genre no game has any more is every genre.
  const genres = genresOf(games);
  const choosesGenre = genres.length > 1 || (genres.length === 1 && games.some((game) => !game.genre));
  const shownGenre = choosesGenre ? genreOf(genres, genreParam) : '';
  const narrowed = Boolean(text.trim()) || shownGenre !== '';
  const pool = narrowed ? games : opening(games, favourites);
  const shown = pool.filter((game) => ofGenre(game, shownGenre) && matchesText([game.title, game.detail, game.genre, game.about, moduleOf.get(game.module)?.title], text));
  const installed = ordered(shown.filter((game) => game.state === 'installed'), sort);
  const offered = ordered(shown.filter((game) => game.state === 'offered'), 'name');
  // The installed games the page leaves out as it opens on the favourites, which a genre or the filter finds.
  const isInstalled = (game: CatalogGame) => game.state === 'installed';
  const others = games.filter(isInstalled).length - pool.filter(isInstalled).length;
  const anyGames = games.length > 0;
  const offeredCount = games.filter((game) => game.state === 'offered').length;

  // The offered games being fetched, by module and id: each is a command that runs as long as its download.
  const [fetching, setFetching] = useState<string[]>([]);
  const fetchGame = useCallback(async (game: CatalogGame) => {
    if (!fetchable(moduleOf.get(game.module), game.id)) return;
    const key = `${game.module}/${game.id}`;
    setFetching((keys) => [...keys, key]);
    try {
      await execCommand(fetchCommand(game.module, game.id));
      notify({ message: `${game.title} was downloaded`, color: 'green' });
    } catch (error) {
      notify({ message: `${game.title} was not downloaded: ${error instanceof Error ? error.message : String(error)}`, color: 'red' });
    } finally {
      setFetching((keys) => keys.filter((each) => each !== key));
      void catalog.refetch();
    }
  }, [moduleOf, catalog.refetch]);

  const { dragging, question, setQuestion, place, dropped } = useGameDrops(catalog.data, catalog.refetch);
  const [helping, setHelping] = useState(false);
  const pickFiles = useRef<HTMLInputElement>(null);
  const pickFolder = useRef<HTMLInputElement>(null);
  const picked = (input: HTMLInputElement) => {
    void dropped([...input.files ?? []]);
    // The same files picked again are a change too.
    input.value = '';
  };
  const upload = () => pickFiles.current?.click();
  const uploadFolder = () => pickFolder.current?.click();

  return (
    <Box>
      <EntityDetailHeader
        title='Games'
        pattern='mixed'
        flowContent
        meta={catalog.data && (
          <HeaderStats
            items={[
              countOf(games.filter((game) => game.state === 'installed').length, 'game', 'games'),
              offeredCount > 0 && countOf(offeredCount, 'free download', 'free downloads'),
            ]}
          />
        )}
        controls={anyGames
          ? (
            <HeaderFilterBar input={<ListFilterInput value={text} onChange={setText} what='games' />}>
              <HeaderChoices>
                {choosesGenre && (
                  <HeaderChoice
                    label='Genre'
                    value={shownGenre || ALL_GENRES}
                    onChange={(value) => setGenre(value === ALL_GENRES ? '' : value)}
                    options={[
                      { value: ALL_GENRES, label: 'Every genre', icon: <TablerIcon name='category' size={18} /> },
                      ...genres.map((genre) => ({ value: genre, label: genre, icon: <TablerIcon name='category-filled' size={18} /> })),
                    ]}
                  />
                )}
                <HeaderChoice
                  label='Sort'
                  value={sort}
                  onChange={(value) => setSort(value === 'name' ? '' : value)}
                  options={[
                    { value: 'name', label: 'Name (A-Z)', icon: <TablerIcon name='sort-ascending-letters' size={18} /> },
                    { value: 'added', label: 'Newest added', icon: <TablerIcon name='sort-descending' size={18} /> },
                  ]}
                />
              </HeaderChoices>
            </HeaderFilterBar>
          )
          : undefined}
        actions={modules.length > 0
          ? {
            items: [
              { label: 'Upload files', icon: 'upload', lead: true, onClick: upload },
              { label: 'Upload folder', icon: 'folder-up', lead: true, onClick: uploadFolder },
              { label: 'How to add games', icon: 'question-mark', button: true, iconOnly: true, stays: true, onClick: () => setHelping(true) },
            ],
          }
          : undefined}
      />

      <Box px='md' py='lg'>
        {catalog.error && <Text c='red' mb='md'>{catalog.error.message}</Text>}
        {!catalog.data ? (catalog.loading ? <PageLoader /> : null) : modules.length === 0
          ? (
            <EmptyState title='No game module is installed'>
              The Games page shows the games of the game modules an administrator installs. Each brings its engine, and the games it plays are downloaded or dropped here.
            </EmptyState>
          )
          : (
            <Stack gap='xl'>
              <PlayingNow
                servers={joinable(servers.data ?? [])}
                games={games}
                moduleOf={moduleOf}
                onOpen={(server, module) => navigate(`${module.route}/${encodeURIComponent(server.game)}`, { state: gamesJoinState(location.search, server.id) })}
              />
              {installed.length > 0 && (
                <CardGrid
                  items={installed}
                  itemKey={(game) => `${game.module}/${game.id}`}
                  textParts={(game) => ({ description: Boolean(game.detail), badges: modules.length > 1 })}
                >
                  {(game) => {
                    const card = (
                      <EntityCard
                        title={game.title}
                        description={game.detail}
                        coverUrl={coverUrl(game.cover)}
                        icon={<ModuleIcon module={moduleOf.get(game.module)} />}
                        badges={modules.length > 1 && <Badge size='xs' variant='light' color='gray'>{moduleOf.get(game.module)?.title ?? game.module}</Badge>}
                        onClick={() => {
                          const module = moduleOf.get(game.module);
                          if (module) navigate(`${module.route}/${encodeURIComponent(game.id)}`, { state: gamesListState(location.search) });
                        }}
                      />
                    );
                    if (game.state !== 'installed' || !game.path) return card;
                    return (
                      <Box pos='relative' h='100%'>
                        {card}
                        <FavouriteButton path={game.path} title={game.title} />
                      </Box>
                    );
                  }}
                </CardGrid>
              )}
              {others > 0 && (
                <Text size='sm' c='dimmed' ta='center' data-games-others>
                  These are your favourites; {countOf(others, 'more game is', 'more games are')}{' '}
                  here. Choose a genre or type in the filter to find one, and the heart over its picture makes it a favourite.
                </Text>
              )}
              {others > 0 ? null : !anyGames || (installed.length === 0 && !narrowed)
                ? (
                  <EmptyState
                    title='No games yet'
                    actions={
                      <>
                        <Button leftSection={<TablerIcon name='upload' size={16} />} onClick={upload}>Upload files</Button>
                        <Button leftSection={<TablerIcon name='folder-up' size={16} />} onClick={uploadFolder}>Upload folder</Button>
                        <Button variant='default' leftSection={<TablerIcon name='question-mark' size={16} />} onClick={() => setHelping(true)}>
                          How to add games
                        </Button>
                      </>
                    }
                  >
                    {offered.length > 0 ? 'Download one of the free games below, or drop' : 'Drop'} a game's files or folder anywhere on this page to add it.
                  </EmptyState>
                )
                : installed.length === 0 && offered.length === 0 && (
                  <Box ta='center' py='xl'>
                    <Text c='dimmed'>No games match</Text>
                  </Box>
                )}
              {offered.length > 0 && (
                <Stack gap='sm'>
                  <Title order={2} size='h4'>Free downloads</Title>
                  <CardGrid items={offered} itemKey={(game) => `${game.module}/${game.id}`} textParts={(game) => ({ description: Boolean(game.about), badges: true })}>
                    {(game) => {
                      const module = moduleOf.get(game.module);
                      return (
                        <EntityCard
                          title={game.title}
                          description={game.about}
                          icon={<ModuleIcon module={module} />}
                          // Download stands where the picture of an installed game is.
                          coverArt={fetchable(module, game.id) && (
                            <Center h='100%' p='md'>
                              {admin
                                ? (
                                  <Button
                                    leftSection={<TablerIcon name='download' size={16} />}
                                    loading={fetching.includes(`${game.module}/${game.id}`)}
                                    onClick={() => void fetchGame(game)}
                                    data-game-download
                                  >
                                    Download{game.download !== undefined ? ` · ${formatBytes(game.download)}` : ''}
                                  </Button>
                                )
                                : (
                                  <Text size='sm' c='dimmed' fs='italic' ta='center'>
                                    An administrator can download it{game.download !== undefined ? ` (${formatBytes(game.download)})` : ''}.
                                  </Text>
                                )}
                            </Center>
                          )}
                          badges={modules.length > 1 && <Badge size='xs' variant='light' color='gray'>{module?.title ?? game.module}</Badge>}
                        />
                      );
                    }}
                  </CardGrid>
                </Stack>
              )}
            </Stack>
          )}
        {admin && (catalog.data?.problems.length ?? 0) > 0 && (
          <Stack gap={2} mt='xl'>
            <Group gap={6} c='dimmed'>
              <TablerIcon name='alert-triangle' size={14} />
              <Text size='xs' c='dimmed'>What the game modules could not answer</Text>
            </Group>
            {catalog.data!.problems.map((problem) => <Text key={problem} size='xs' c='dimmed' ff='monospace'>{problem}</Text>)}
          </Stack>
        )}
      </Box>

      <DropOverlay dragging={dragging} />
      <DropQuestion question={question} onChange={setQuestion} onPlace={place} />
      <GamesHelp opened={helping} onClose={() => setHelping(false)} modules={modules} />
      <input ref={pickFiles} type='file' multiple hidden onChange={(event) => picked(event.currentTarget)} />
      <input ref={pickFolder} type='file' hidden {...FOLDER_INPUT} onChange={(event) => picked(event.currentTarget)} />
    </Box>
  );
}

/**
 * The games hosted here that run, of every module, by when they were hosted: a row each with the
 * game's picture, its title, whose server it is and how it is played, which `onOpen`s the game's
 * page; nothing while none runs. A server of a module no longer installed is left out.
 */
function PlayingNow({ servers, games, moduleOf, onOpen }: {
  servers: ServerInfo[];
  games: CatalogGame[];
  moduleOf: Map<string, GameModule>;
  onOpen: (server: ServerInfo, module: GameModule) => void;
}) {
  const shown = servers.flatMap((server) => {
    const module = moduleOf.get(server.module);
    return module ? [{ server, module, game: games.find((game) => game.module === server.module && game.id === server.game) }] : [];
  });
  if (shown.length === 0) return null;
  return (
    <Stack gap='sm' data-games-playing>
      <Title order={2} size='h4'>Playing now</Title>
      <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing='sm'>
        {shown.map(({ server, module, game }) => (
          <UnstyledButton
            key={server.id}
            onClick={() => onOpen(server, module)}
            aria-label={`${server.title}: open ${server.startedBy}'s server`}
            data-games-server={server.id}
          >
            <Paper withBorder p='xs' radius='md'>
              <Group gap='sm' wrap='nowrap'>
                <Center w={48} h={48} style={{ flex: 'none', overflow: 'hidden', borderRadius: 'var(--mantine-radius-sm)', background: 'var(--mantine-color-default-hover)' }}>
                  {game?.cover
                    ? <img src={coverUrl(game.cover)} alt='' style={{ width: '100%', height: '100%', objectFit: 'cover', imageRendering: 'pixelated' }} />
                    : <ModuleIcon module={module} size={24} />}
                </Center>
                <Stack gap={0} style={{ minWidth: 0, flex: 1 }}>
                  <Text size='sm' fw={600} truncate='end'>{game?.title ?? server.title}</Text>
                  <Text size='xs' c='dimmed' truncate='end'>{server.startedBy}'s server · {serverLine(server, module.multiplayer)}</Text>
                </Stack>
                <TablerIcon name='chevron-right' size={18} style={{ flex: 'none' }} />
              </Group>
            </Paper>
          </UnstyledButton>
        ))}
      </SimpleGrid>
    </Stack>
  );
}

/**
 * Over the picture of an installed game: the heart that makes it one of the reader's favourites,
 * which the page opens on, or takes it out; filled while it is one. Its click does not open the
 * game. The guest has no favourites, which are kept in the reader's home, and no heart; nor has a
 * sign-in shown as a group, which writes nothing.
 */
function FavouriteButton({ path, title }: { path: string; title: string }) {
  useSignals();
  const [busy, setBusy] = useState(false);
  if (!mayWrite.value) return null;
  const liked = starredPaths.value.has(path);
  const toggle = () => {
    setBusy(true);
    setStarred([path], !liked)
      .catch((error) =>
        notify({ message: `${title} was not ${liked ? 'taken out of' : 'added to'} your favourites: ${error instanceof Error ? error.message : String(error)}`, color: 'red' })
      )
      .finally(() => setBusy(false));
  };
  return (
    <Box pos='absolute' top={6} right={6} onClick={(event) => event.stopPropagation()}>
      <Tooltip label={liked ? 'A favourite: take it out' : 'Add to your favourites'}>
        <ActionIcon
          variant={liked ? 'filled' : 'default'}
          color={liked ? 'red' : undefined}
          loading={busy}
          aria-label={liked ? 'Take it out of your favourites' : 'Add it to your favourites'}
          aria-pressed={liked}
          onClick={toggle}
          data-game-favourite
        >
          <TablerIcon name={liked ? 'heart-filled' : 'heart'} size={16} />
        </ActionIcon>
      </Tooltip>
    </Box>
  );
}

/**
 * The page's drops: files dragged over the window raise the overlay, and a drop is read, matched
 * against the modules' rules and uploaded, or put to the person as a `Question` when it is not
 * plain where it goes. A thing that is a new game is a game made for it first (`games-new`, which
 * takes a free name), and uploaded into it; a folder of games, one for each. When an upload lands,
 * the catalog is read again and a notice says what went where. The games an upload made are sorted
 * by `games-added`, which removes those that are copies of a game already here, says which were here
 * already, and keeps on each new one what its module says of it.
 */
function useGameDrops(catalog: GamesCatalog | null, refresh: () => Promise<void>) {
  // How many elements the drag is over: the overlay goes when it has left the last of them.
  const [depth, setDepth] = useState(0);
  const [question, setQuestion] = useState<Question[] | null>(null);
  const current = useRef(catalog);
  current.current = catalog;
  // What was uploaded into each directory and is still on its way, said once it lands.
  const landing = useRef(new Map<string, string[]>());
  // The directories games, not maps, were uploaded into and are still on their way, and the games' paths before the first of them.
  const gameDirs = useRef(new Set<string>());
  const before = useRef(new Set<string>());

  /** Upload `files` into `dir`, a game's, said as `what` once they land; `made`, a game the upload makes. */
  const send = useCallback((files: File[], dir: string, what: string, choice: Choice, made: boolean) => {
    if (made) gameDirs.current.add(dir);
    // The queue makes the folders a dropped folder brings, which it keeps.
    addToQueue(files, dir, { keepFolders: true, label: choiceText(choice) });
    landing.current.set(dir, [...landing.current.get(dir) ?? [], what]);
  }, []);

  const upload = useCallback(async (group: DropGroup<File>, choice: Choice) => {
    const what = `${recognised(choice) ? `${group.name}, ${choice.rule.label},` : group.name} into ${choiceText(choice)}`;
    const into = targetDir(choice, group);
    if (into !== undefined) return send(group.files, into, what, choice, false);
    const games = current.current?.games ?? [];
    if (gameDirs.current.size === 0) before.current = new Set(games.flatMap((game) => game.path ? [game.path] : []));
    // The games it makes: the thing dropped, its folder's files below the folder; or a game of each file of a folder `each` takes.
    const made = choice.rule.place === 'each'
      ? eachFile(choice.module, group).map((file) => ({ name: gameNameOf(file.name, 'file'), files: [belowTop(file)] }))
      : [{ name: gameNameOf(group.name, group.kind), files: group.files.map(belowTop) }];
    if (made.length === 0) throw new Error(`${group.name} holds no game of ${choice.module.title}`);
    for (const game of made) {
      const { path } = await execCommand<{ path: string }>(`games-new ${shq(choice.module.name)} ${shq(game.name)}`);
      send(game.files, path, what, choice, true);
    }
  }, [send]);

  // The games an upload into `dirs` added, the copies of a game already here removed.
  const landed = useCallback(async (dirs: string[]) => {
    const { games } = await execCommand<GamesCatalog>('games-list');
    const paths = addedGames(games, before.current, dirs).map((game) => game.path!);
    if (paths.length === 0) return;
    const sorted = await execCommand<AddedGames>(`games-added ${paths.map(shq).join(' ')}`);
    const gameAt = (path: string) => games.find((game) => game.path === path);
    const already = [...new Set(sorted.copies.map((copy) => copy.game))].flatMap((path) => gameAt(path) ?? []);
    if (already.length > 0) {
      notify({ message: `${already.map((game) => game.title).join(', ')} ${already.length === 1 ? 'was' : 'were'} here already`, color: 'blue' });
    }
  }, []);

  const dropped = useCallback(async (files: File[]) => {
    const found = current.current;
    if (!found || files.length === 0) return;
    if (found.modules.length === 0) {
      notify({ message: 'No game module is installed to take what was dropped', color: 'yellow' });
      return;
    }
    const length = magicLength(found.modules);
    const asked: Question[] = [];
    const nowhere: string[] = [];
    for (const group of groupDropped(files)) {
      const seen: Dropped = group.kind === 'folder'
        ? { name: group.name, kind: 'folder', files: topFiles(group) }
        : { name: group.name, kind: 'file', ...(length > 0 ? { head: new Uint8Array(await group.files[0].slice(0, length).arrayBuffer()) } : {}) };
      const matched = placementsOf(seen, found.modules, found.games);
      const choices = choicesOf(matched.length > 0 ? matched : anyPlacement(found.modules, found.games), group);
      if (matched.length > 0 && choices.length === 1) await upload(group, choices[0]).catch(uploadFailed);
      else if (choices.length > 0) asked.push({ group, matched: matched.length > 0, choices, picked: matched.length > 0 ? '0' : null });
      else nowhere.push(group.name);
    }
    if (nowhere.length > 0) notify({ message: `Nowhere to put ${nowhere.join(', ')}`, color: 'yellow' });
    if (asked.length > 0) setQuestion((before) => [...before ?? [], ...asked]);
  }, [upload]);

  useEffect(() => {
    const enter = (event: DragEvent) => {
      if (carriesFiles(event)) setDepth((value) => value + 1);
    };
    const leave = (event: DragEvent) => {
      if (carriesFiles(event)) setDepth((value) => Math.max(0, value - 1));
    };
    const over = (event: DragEvent) => {
      if (carriesFiles(event)) event.preventDefault();
    };
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      setDepth(0);
      // Read at once: a drop's files can be read only while its event is being handled.
      readDroppedFiles(event)
        .then((items) => dropped(items.filter((item): item is File => item instanceof File)))
        .catch((error) => notify({ message: `The dropped files could not be read: ${error instanceof Error ? error.message : String(error)}`, color: 'red' }));
    };
    document.addEventListener('dragenter', enter);
    document.addEventListener('dragleave', leave);
    document.addEventListener('dragover', over);
    document.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('dragenter', enter);
      document.removeEventListener('dragleave', leave);
      document.removeEventListener('dragover', over);
      document.removeEventListener('drop', drop);
    };
  }, [dropped]);

  // A batch that landed in a directory this page uploaded into; the signal keeps its last batch, which came before the page.
  useEffect(() => {
    let last = uploadBatchDone.peek()?.at;
    return uploadBatchDone.subscribe((batch) => {
      if (!batch || batch.at === last) return;
      last = batch.at;
      const said = batch.dirs.flatMap((dir) => {
        const what = landing.current.get(dir) ?? [];
        landing.current.delete(dir);
        return what;
      });
      if (said.length === 0) return;
      notify({ message: `Uploaded ${said.join('; ')}`, color: 'green' });
      const dirs = batch.dirs.filter((dir) => gameDirs.current.delete(dir));
      void (dirs.length > 0 ? landed(dirs) : Promise.resolve())
        .catch((error) => notify({ message: `The games added could not be read: ${error instanceof Error ? error.message : String(error)}`, color: 'red' }))
        .finally(() => void refresh());
    });
  }, [refresh, landed]);

  const place = useCallback((answered: Question[] | null) => {
    for (const each of answered ?? []) {
      if (each.picked !== null && each.picked !== LEAVE_OUT) void upload(each.group, each.choices[Number(each.picked)]).catch(uploadFailed);
    }
    setQuestion(null);
  }, [upload]);

  return { dragging: depth > 0, question, setQuestion, place, dropped };
}

/** Where a choice puts a thing, as the chooser says it below the choice: into a game's directory, or as a new game, one for each of a folder's games. */
const placeText = (choice: Choice, group: { name: string; kind: 'file' | 'folder' }): string =>
  choice.rule.place === 'game' ? `into ${targetDir(choice, group)}` : choice.rule.place === 'each' ? 'each a new game' : 'a new game';

/** A thing dropped whose upload could not be started, said. */
const uploadFailed = (error: unknown) => notify({ message: `Not uploaded: ${error instanceof Error ? error.message : String(error)}`, color: 'red' });

/** `file`, as if it had been dropped without the folder it was in at the top: by its path below it. A file dropped by itself is as it was. */
function belowTop(file: File): File {
  const path = (file as File & { relativePath?: string }).relativePath || file.webkitRelativePath || '';
  const parts = path.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (parts.length < 2) return file;
  const renamed = new File([file], file.name, { type: file.type, lastModified: file.lastModified });
  Object.defineProperty(renamed, 'relativePath', { value: `/${parts.slice(1).join('/')}` });
  return renamed;
}

/** Over the page while files are dragged over it, or a drop is being read. */
function DropOverlay({ dragging }: { dragging: boolean }) {
  useSignals();
  const reading = uploadReading.value > 0;
  if (!dragging && !reading) return null;
  return (
    <Portal>
      <Stack
        align='center'
        justify='center'
        gap='md'
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: getDefaultZIndex('max'),
          background: 'color-mix(in srgb, var(--mantine-color-body) 92%, transparent)',
          pointerEvents: 'none',
        }}
      >
        {reading ? <Loader size={52} /> : <TablerIcon name='upload' size={52} stroke={1.5} />}
        <Text size='xl'>{reading ? 'Reading the dropped files…' : 'Drop games and maps to add them'}</Text>
        {!reading && <Text size='sm' c='dimmed'>Each goes where a game module recognises it; when more than one could take it, you choose.</Text>}
      </Stack>
    </Portal>
  );
}

/** Asks where each dropped thing goes that several places could take, or none recognised: one of its choices, or none to leave it out. */
function DropQuestion(
  { question, onChange, onPlace }: { question: Question[] | null; onChange: (question: Question[] | null) => void; onPlace: (question: Question[] | null) => void },
) {
  const items = question ?? [];
  return (
    <Dialog opened={question !== null} onClose={() => onChange(null)} title='Where do they go?' icon='file-upload' size='md' floating>
      <Stack gap='lg'>
        {items.map((item, index) => (
          <Radio.Group
            key={`${item.group.kind}:${item.group.name}:${index}`}
            label={item.group.kind === 'folder' ? `${item.group.name}/` : item.group.name}
            description={item.matched ? 'More than one game could take it.' : 'No game module recognises it. Choose where it goes.'}
            value={item.picked}
            onChange={(picked) => onChange(items.map((each, at) => at === index ? { ...each, picked } : each))}
          >
            <Stack gap={6} mt='xs'>
              {item.choices.map((choice, at) => (
                <Radio
                  key={at}
                  value={String(at)}
                  label={choiceText(choice)}
                  description={recognised(choice) ? `${choice.rule.label}, ${placeText(choice, item.group)}` : placeText(choice, item.group)}
                />
              ))}
              <Radio value={LEAVE_OUT} label='Leave it out' />
            </Stack>
          </Radio.Group>
        ))}
      </Stack>
      <DialogActions>
        <Button variant='default' onClick={() => onChange(null)}>Cancel</Button>
        <Button disabled={items.every((item) => item.picked === null || item.picked === LEAVE_OUT)} onClick={() => onPlace(question)}>Upload</Button>
      </DialogActions>
    </Dialog>
  );
}

/**
 * The colours of the help's cards, in turn: those the dialog's `mixed` field runs through, in its
 * order (`HatField`), so the cards follow its header.
 */
const HELP_COLORS = ['blue', 'grape', 'teal', 'cyan', 'green', 'pink'] as const;

/**
 * How games are added: dropped on the page, and what each installed game module wants dropped, a
 * card each, tinted in turn (`HELP_COLORS`): its icon, title and the folder its games are in, over the help its drop-in has beside
 * it (`GameModule.help`), its examples of folders as they are dropped.
 */
function GamesHelp({ opened, onClose, modules }: { opened: boolean; onClose: () => void; modules: GameModule[] }) {
  return (
    <Dialog opened={opened} onClose={onClose} title='How to add games' icon='question-mark' pattern='mixed' size='lg' ground='base'>
      <Stack gap='md' data-games-help>
        <Text size='sm'>
          Drop a game's folder or files anywhere on the Games page, or pick them with Upload files or Upload folder. When more than one game could take something, or none
          recognises it, you choose where it goes.
        </Text>
        {modules.map((module, index) => {
          const color = HELP_COLORS[index % HELP_COLORS.length];
          return (
            <Paper
              key={module.name}
              radius='md'
              p='md'
              bg={`var(--mantine-color-${color}-light)`}
              style={{ border: `1px solid var(--mantine-color-${color}-outline)` }}
              data-games-help-module={module.name}
            >
              <Group gap='sm' wrap='nowrap'>
                <Box c={`var(--mantine-color-${color}-light-color)`} style={{ display: 'flex' }}>
                  <ModuleIcon module={module} size={32} />
                </Box>
                <Title order={3} size='h2'>{module.title}</Title>
              </Group>
              <Divider my='sm' color={`var(--mantine-color-${color}-outline)`} />
              {module.help
                ? (
                  <Box fz='sm'>
                    <Markdown content={module.help} />
                  </Box>
                )
                : <Text size='sm' c='dimmed' fs='italic'>The module says no more on how its games are added.</Text>}
            </Paper>
          );
        })}
      </Stack>
    </Dialog>
  );
}
