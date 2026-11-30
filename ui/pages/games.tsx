import { ActionIcon, Badge, Box, Button, Center, Code, Divider, getDefaultZIndex, Group, Loader, Paper, Portal, Radio, Stack, Text, Title, Tooltip } from '@mantine/core';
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
import { useCommand, useUrlParam } from '@ein/ui/hooks';
import { countOf, fileUrl, formatBytes, matchesText } from '@ein/ui/lib';
import { addToQueue, currentUser, execCommand, notify, readDroppedFiles, uploadBatchDone, uploadReading } from '@ein/ui/signals';
import { type ComponentProps, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { CatalogGame, GameModule, GamesCatalog, Shelf } from '../../lib/api.ts';
import {
  anyPlacement,
  type Choice,
  choicesOf,
  choiceText,
  type DropGroup,
  type Dropped,
  groupDropped,
  magicLength,
  placementsOf,
  recognised,
  targetDir,
  topFiles,
} from '../drops.ts';
import { gamesListState, gameSort, onPage, shelfCommand, shelve, shelvesWith } from '../shelf.ts';
import { fetchable, fetchCommand } from '../play.ts';

/** The page draws its own band edge to edge. */
export const handle = { fullBleed: true };

/** The icon a game without a cover stands with: its module's, a Tabler icon's name or a picture in EiN's tree. */
function ModuleIcon({ module, size = 40 }: { module?: GameModule; size?: number }) {
  const icon = module?.icon;
  // A picture in EiN's tree is drawn as a mask in the text's colour, as the sidebar draws one.
  return <TablerIcon name={icon ?? 'device-gamepad-2'} size={size} />;
}

/** A game's cover as an image's source: a `data:` URL as it is, a path in EiN's tree as its file. */
const coverUrl = (cover?: string): string | undefined => cover ? (cover.startsWith('data:') ? cover : fileUrl(cover)) : undefined;

/**
 * A thing dropped that more than one place, or none, could take, and the place chosen for it: the
 * index of one of its choices, `LEAVE_OUT`, or nothing yet.
 */
type Question = { group: DropGroup<File>; matched: boolean; choices: Choice[]; picked: string | null };

/** The chooser's answer that uploads a thing nowhere. */
const LEAVE_OUT = 'none';

/** The Show choice for every module's games, which the address leaves out. */
const ALL_MODULES = 'all';

/** An `<input>` that picks a folder, with everything in it, rather than files. */
const FOLDER_INPUT = { webkitdirectory: '' } as ComponentProps<'input'>;

const carriesFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') ?? false;

/**
 * `/games`: a card for each game the installed game modules have, the installed ones first, each
 * opening the page its module plays it on; then the games offered free, which an administrator
 * fetches. Files and folders dropped anywhere on the page are tried against every module's rules
 * (`drops.ts`) and uploaded where the one that holds puts them; when several could take one, or
 * none recognises it, a dialog asks where it goes. **Upload files** and **Upload folder** pick files
 * or a folder that go the same way. Nothing dropped starts by itself. The header's ?
 * says how each module wants its games put together before they are dropped (`GamesHelp`).
 *
 * With more than one game module, **Show** on the right of the filter box narrows the cards to one
 * module's; **Sort** orders the installed ones by title, A to Z, or the games added last first. The
 * free downloads stay by title. Both are in the page's address (`module`, `sort`), with the filter's
 * text (`q`), and a game opened here links back to the page as it stood.
 *
 * A module with a shelf (`GameModule.shelf`) has only the games on a shelf shown while nothing is
 * typed in the filter: the module's, which the administrator fills for everyone, and the person's
 * own. Typing finds the rest, and the buttons over a card's picture put it on a shelf or take it off
 * (`ShelfButtons`).
 */
export default function GamesPage() {
  useSignals();
  const navigate = useNavigate();
  const location = useLocation();
  const catalog = useCommand<GamesCatalog>('games-list');
  const [text, setText] = useUrlParam('q');
  const [moduleParam, setModule] = useUrlParam('module');
  const [sortParam, setSort] = useUrlParam('sort');
  const sort = gameSort(sortParam);
  const admin = currentUser.value?.admin === true;

  const modules = catalog.data?.modules ?? [];
  const moduleOf = useMemo(() => new Map(modules.map((module) => [module.name, module])), [catalog.data]);
  const shelved = useMemo(() => new Set(modules.filter((module) => module.shelf).map((module) => module.name)), [catalog.data]);
  // A module no longer installed, or a page of one module only, is every module's games.
  const shownModule = modules.length > 1 && moduleOf.has(moduleParam) ? moduleParam : '';
  // The shelves changed here since the catalog was read, by game; the next read has them.
  const [changed, setChanged] = useState(new Map<string, Shelf[]>());
  useEffect(() => setChanged(new Map()), [catalog.data]);
  const games = (catalog.data?.games ?? []).map((game) => {
    const shelves = changed.get(`${game.module}/${game.id}`);
    return shelves ? { ...game, shelves } : game;
  });
  const searching = Boolean(text.trim());
  const shown = games.filter((game) => (searching || onPage(game, shelved)) && matchesText([game.title, game.detail, game.about, moduleOf.get(game.module)?.title], text));
  const installed = shelve(shown.filter((game) => game.state === 'installed'), shownModule, sort);
  const offered = shelve(shown.filter((game) => game.state === 'offered'), shownModule, 'name');
  // The games the filter finds that the page leaves out while it is empty, of the module shown.
  const unshelved = searching ? 0 : shelve(games.filter((game) => !onPage(game, shelved)), shownModule, 'name').length;
  const narrowed = searching || shownModule !== '';
  const anyGames = games.length > 0;
  const offeredCount = games.filter((game) => game.state === 'offered').length;

  const setShelf = useCallback(async (game: CatalogGame, shelf: Shelf, on: boolean) => {
    if (!game.path) return;
    try {
      await execCommand(shelfCommand(game.path, shelf, on));
      setChanged((before) => new Map(before).set(`${game.module}/${game.id}`, shelvesWith(game, shelf, on)));
    } catch (error) {
      notify({ message: `${game.title} was not ${on ? 'put on' : 'taken off'} the shelf: ${error instanceof Error ? error.message : String(error)}`, color: 'red' });
    }
  }, []);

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
                {modules.length > 1 && (
                  <HeaderChoice
                    label='Show'
                    variant='segmented'
                    value={shownModule || ALL_MODULES}
                    onChange={(value) => setModule(value === ALL_MODULES ? '' : value)}
                    options={[
                      { value: ALL_MODULES, label: 'All', icon: <TablerIcon name='layout-grid' size={18} /> },
                      ...modules.map((module) => ({ value: module.name, label: module.title, icon: <ModuleIcon module={module} size={18} /> })),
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
                    if (!shelved.has(game.module) || !game.path) return card;
                    return (
                      <Box pos='relative' h='100%'>
                        {card}
                        <ShelfButtons game={game} admin={admin} onChange={setShelf} />
                      </Box>
                    );
                  }}
                </CardGrid>
              )}
              {unshelved > 0 && (
                installed.length === 0 && offered.length === 0
                  ? (
                    <EmptyState title='Nothing on a shelf'>
                      {countOf(unshelved, 'game is', 'games are')} on no shelf. Type in the filter to find one, and pin it to show it here.
                    </EmptyState>
                  )
                  : (
                    <Text size='sm' c='dimmed' ta='center' data-games-unshelved>
                      {countOf(unshelved, 'more game is', 'more games are')} on no shelf. Type in the filter to find one, and pin it to show it here.
                    </Text>
                  )
              )}
              {unshelved > 0 ? null : !anyGames || (installed.length === 0 && !narrowed)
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
 * Over the picture of a game of a module with a shelf: the pin that puts it on the person's own
 * shelf or takes it off, and, for the administrator, the button that shows it to everyone, the
 * module's shelf. Each is filled while the game is on its shelf. Their clicks do not open the game.
 */
function ShelfButtons({ game, admin, onChange }: { game: CatalogGame; admin: boolean; onChange: (game: CatalogGame, shelf: Shelf, on: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState<Shelf>();
  const toggle = (shelf: Shelf, on: boolean) => {
    setBusy(shelf);
    void onChange(game, shelf, on).finally(() => setBusy(undefined));
  };
  const everyone = game.shelves?.includes('everyone') ?? false;
  const own = game.shelves?.includes('own') ?? false;
  return (
    <Group gap={4} pos='absolute' top={6} right={6} onClick={(event) => event.stopPropagation()}>
      {admin && (
        <Tooltip label={everyone ? 'Shown to everyone: stop showing it' : 'Show it to everyone'}>
          <ActionIcon
            variant={everyone ? 'filled' : 'default'}
            loading={busy === 'everyone'}
            aria-label={everyone ? 'Stop showing it to everyone' : 'Show it to everyone'}
            aria-pressed={everyone}
            onClick={() => toggle('everyone', !everyone)}
            data-game-shelf='everyone'
          >
            <TablerIcon name='users' size={16} />
          </ActionIcon>
        </Tooltip>
      )}
      <Tooltip label={own ? 'On your shelf: take it off' : 'Put it on your shelf'}>
        <ActionIcon
          variant={own ? 'filled' : 'default'}
          loading={busy === 'own'}
          aria-label={own ? 'Take it off your shelf' : 'Put it on your shelf'}
          aria-pressed={own}
          onClick={() => toggle('own', !own)}
          data-game-shelf='own'
        >
          <TablerIcon name={own ? 'pinned-filled' : 'pin'} size={16} />
        </ActionIcon>
      </Tooltip>
    </Group>
  );
}

/**
 * The page's drops: files dragged over the window raise the overlay, and a drop is read, matched
 * against the modules' rules and uploaded, or put to the person as a `Question` when it is not
 * plain where it goes. When an upload lands, the catalog is read again and a notice says what went
 * where.
 */
function useGameDrops(catalog: GamesCatalog | null, refresh: () => Promise<void>) {
  // How many elements the drag is over: the overlay goes when it has left the last of them.
  const [depth, setDepth] = useState(0);
  const [question, setQuestion] = useState<Question[] | null>(null);
  const current = useRef(catalog);
  current.current = catalog;
  // What was uploaded into each directory and is still on its way, said once it lands.
  const landing = useRef(new Map<string, string[]>());

  const upload = useCallback((group: DropGroup<File>, choice: Choice) => {
    const dir = targetDir(choice, group);
    const what = recognised(choice) ? `${group.name}, ${choice.rule.label},` : group.name;
    // The queue makes the directory first, with the folders a dropped folder brings, which it keeps.
    addToQueue(group.files, dir, { keepFolders: true, label: choiceText(choice) });
    landing.current.set(dir, [...landing.current.get(dir) ?? [], `${what} into ${choiceText(choice)}`]);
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
      if (matched.length > 0 && choices.length === 1) upload(group, choices[0]);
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
      void refresh();
    });
  }, [refresh]);

  const place = useCallback((answered: Question[] | null) => {
    for (const each of answered ?? []) {
      if (each.picked !== null && each.picked !== LEAVE_OUT) upload(each.group, each.choices[Number(each.picked)]);
    }
    setQuestion(null);
  }, [upload]);

  return { dragging: depth > 0, question, setQuestion, place, dropped };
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
                  description={recognised(choice) ? `${choice.rule.label}, into ${targetDir(choice, item.group)}` : `into ${targetDir(choice, item.group)}`}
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
                <Stack gap={0}>
                  <Title order={3} size='h2'>{module.title}</Title>
                  <Text size='xs' c='dimmed'>
                    Goes into <Code>{module.folder}</Code>
                  </Text>
                </Stack>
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
