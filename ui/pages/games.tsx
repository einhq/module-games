import { Badge, Box, Button, Center, getDefaultZIndex, Group, Loader, Portal, Radio, Stack, Text, Title } from '@mantine/core';
import { useSignals } from '@preact/signals-react/runtime';
import {
  CardGrid,
  Dialog,
  DialogActions,
  EmptyState,
  EntityCard,
  EntityDetailHeader,
  HeaderFilterBar,
  HeaderStats,
  ListFilterInput,
  PageLoader,
  TablerIcon,
} from '@ein/ui/components';
import { useCommand, useUrlParam } from '@ein/ui/hooks';
import { countOf, fileUrl, formatBytes, matchesText, shq } from '@ein/ui/lib';
import { addToQueue, currentUser, execCommand, notify, readDroppedFiles, uploadBatchDone, uploadReading } from '@ein/ui/signals';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { CatalogGame, GameModule, GamesCatalog } from '../../lib/api.ts';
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

/** The page draws its own band edge to edge. */
export const handle = { fullBleed: true };

/** The icon a game without a cover stands with: its module's, a Tabler icon's name or a picture in EiN's tree. */
function ModuleIcon({ module }: { module?: GameModule }) {
  const icon = module?.icon;
  // A picture in EiN's tree is drawn as a mask in the text's colour, as the sidebar draws one.
  return <TablerIcon name={icon ?? 'device-gamepad-2'} size={40} />;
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

const carriesFiles = (event: DragEvent): boolean => event.dataTransfer?.types.includes('Files') ?? false;

/**
 * `/games`: a card for each game the installed game modules have, the installed ones first, each
 * opening the page its module plays it on; then the games offered free, which an administrator
 * fetches. Files and folders dropped anywhere on the page are tried against every module's rules
 * (`drops.ts`) and uploaded where the one that holds puts them; when several could take one, or
 * none recognises it, a dialog asks where it goes. Nothing dropped starts by itself.
 */
export default function GamesPage() {
  useSignals();
  const navigate = useNavigate();
  const catalog = useCommand<GamesCatalog>('games-list');
  const [text, setText] = useUrlParam('q');
  const admin = currentUser.value?.admin === true;

  const modules = catalog.data?.modules ?? [];
  const moduleOf = useMemo(() => new Map(modules.map((module) => [module.name, module])), [catalog.data]);
  const shown = (catalog.data?.games ?? []).filter((game) => matchesText([game.title, game.detail, game.about, moduleOf.get(game.module)?.title], text));
  const installed = shown.filter((game) => game.state === 'installed');
  const offered = shown.filter((game) => game.state === 'offered');
  const anyGames = (catalog.data?.games ?? []).length > 0;
  const offeredCount = (catalog.data?.games ?? []).filter((game) => game.state === 'offered').length;

  // The offered games being fetched, by module and id: each is a command that runs as long as its download.
  const [fetching, setFetching] = useState<string[]>([]);
  const fetchGame = useCallback(async (game: CatalogGame) => {
    const fetch = moduleOf.get(game.module)?.fetch;
    if (!fetch) return;
    const key = `${game.module}/${game.id}`;
    setFetching((keys) => [...keys, key]);
    try {
      await execCommand(`${fetch} ${shq(game.id)}`);
      notify({ message: `${game.title} was downloaded`, color: 'green' });
    } catch (error) {
      notify({ message: `${game.title} was not downloaded: ${error instanceof Error ? error.message : String(error)}`, color: 'red' });
    } finally {
      setFetching((keys) => keys.filter((each) => each !== key));
      void catalog.refetch();
    }
  }, [moduleOf, catalog.refetch]);

  const { dragging, question, setQuestion, place } = useGameDrops(catalog.data, catalog.refetch);

  return (
    <Box>
      <EntityDetailHeader
        title='Games'
        pattern='mixed'
        flowContent
        meta={catalog.data && (
          <HeaderStats
            items={[
              countOf(catalog.data.games.filter((game) => game.state === 'installed').length, 'game', 'games'),
              offeredCount > 0 && countOf(offeredCount, 'free download', 'free downloads'),
            ]}
          />
        )}
        controls={anyGames ? <HeaderFilterBar input={<ListFilterInput value={text} onChange={setText} what='games' />}>{null}</HeaderFilterBar> : undefined}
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
                  {(game) => (
                    <EntityCard
                      title={game.title}
                      description={game.detail}
                      coverUrl={coverUrl(game.cover)}
                      icon={<ModuleIcon module={moduleOf.get(game.module)} />}
                      badges={modules.length > 1 && <Badge size='xs' variant='light' color='gray'>{moduleOf.get(game.module)?.title ?? game.module}</Badge>}
                      onClick={() => {
                        const module = moduleOf.get(game.module);
                        if (module) navigate(`${module.route}/${encodeURIComponent(game.id)}`);
                      }}
                    />
                  )}
                </CardGrid>
              )}
              {!anyGames || (installed.length === 0 && !text.trim())
                ? (
                  <EmptyState title='No games yet'>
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
                          coverArt={module?.fetch && (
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
    </Box>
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

  return { dragging: depth > 0, question, setQuestion, place };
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
