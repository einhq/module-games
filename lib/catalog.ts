/**
 * The game modules and their games: each module's drop-in, `etc/games.d/games.json`, which
 * `mod setup` links as `/etc/games.d/<module>/games.json`, and what its list command answers, run
 * as the caller. The games module names no game module itself.
 */

import { type Command, shq } from '@ein/client';
import type { CatalogGame, DropRule, GameEntry, GameModule, GamesCatalog, MultiplayerSpec, Offer } from './api.ts';
import { shelvesOf } from './shelves.ts';

/** Where the game modules' drop-ins are, a folder each. */
const DROP_INS = '/etc/games.d';

/** The name of a module's drop-in in its folder. */
const DROP_IN = 'games.json';

/** How to add a module's games, Markdown beside its drop-in. */
const HELP = 'help.md';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);
/** Whether `raw` is a list of at least one `{value, label}`, as a drop-in's modes and skills are. */
const isChoices = (raw: unknown): raw is { value: string; label: string }[] =>
  Array.isArray(raw) && raw.length > 0 && raw.every((choice) => isRecord(choice) && isText(choice.value) && isText(choice.label));
/** The `{value, label}` of each of `list`, without anything else a drop-in gave them. */
const choices = (list: { value: string; label: string }[]) => list.map(({ value, label }) => ({ value, label }));
/** A folder under a game's own: relative, without `.` or `..` parts. */
const isSubfolder = (value: unknown): value is string =>
  isText(value) && !value.startsWith('/') && value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

const PLACES: readonly DropRule['place'][] = ['module', 'own-folder', 'game'];

/** The rule `raw`, the `index`th of a drop-in's `drops`, or what is wrong with it. */
const readRule = (raw: unknown, index: number): DropRule | string => {
  const where = `drops[${index}]`;
  if (!isRecord(raw)) return `${where} is not an object`;
  const { place, label, name, contains, magic, into, families } = raw;
  if (!PLACES.includes(place as DropRule['place'])) return `${where}: place is one of ${PLACES.join(', ')}`;
  if (!isText(label)) return `${where}: label is missing`;
  const rule: DropRule = { place: place as DropRule['place'], label };
  if (name !== undefined) {
    if (!isText(name)) return `${where}: name is a regular expression`;
    try {
      new RegExp(name, 'i');
    } catch (error) {
      return `${where}: name is not a regular expression: ${error instanceof Error ? error.message : String(error)}`;
    }
    rule.name = name;
  }
  if (contains !== undefined) {
    if (!isText(contains) || contains.includes('/')) return `${where}: contains is a file's name`;
    rule.contains = contains;
  }
  if (magic !== undefined) {
    if (!Array.isArray(magic) || magic.length === 0) return `${where}: magic is a list of {at, text} or {at, hex}`;
    rule.magic = [];
    for (const each of magic) {
      if (!isRecord(each) || !isCount(each.at)) return `${where}: each magic has an offset, at`;
      const { at, text, hex } = each;
      if ((text === undefined) === (hex === undefined)) return `${where}: each magic has either text or hex`;
      if (text !== undefined && (!isText(text) || !/^[\x20-\x7e]+$/.test(text))) return `${where}: a magic text is printable ASCII`;
      if (hex !== undefined && (typeof hex !== 'string' || !/^([0-9a-f]{2})+$/i.test(hex))) return `${where}: a magic hex is bytes in hexadecimal`;
      rule.magic.push(text !== undefined ? { at, text: text as string } : { at, hex: (hex as string).toLowerCase() });
    }
  }
  if (rule.name === undefined && rule.contains === undefined && rule.magic === undefined) return `${where}: a rule names at least one of name, contains and magic`;
  if (into !== undefined) {
    if (rule.place !== 'game' || !isSubfolder(into)) return `${where}: into is a folder under a game's, for place game`;
    rule.into = into;
  }
  if (families !== undefined) {
    if (rule.place !== 'game' || !isTexts(families)) return `${where}: families is a list of names, for place game`;
    rule.families = families;
  }
  return rule;
};

/** How the module plays together, `raw`, or what is wrong with it. */
const readMultiplayer = (raw: unknown): MultiplayerSpec | string => {
  if (!isRecord(raw)) return 'multiplayer is not an object';
  const { modes, maxPlayers, defaultPlayers, defaultMaps, watchers, bots, limits, transport } = raw;
  if (!isChoices(modes)) return 'multiplayer: modes is a list of {value, label}';
  if (!isCount(maxPlayers) || maxPlayers < 2) return 'multiplayer: maxPlayers is a whole number from 2';
  if (!isCount(defaultPlayers) || defaultPlayers < 2 || defaultPlayers > maxPlayers) return 'multiplayer: defaultPlayers is a whole number from 2 to maxPlayers';
  if (defaultMaps !== undefined && !isTexts(defaultMaps)) return 'multiplayer: defaultMaps is a list of names';
  if (transport !== 'server' && transport !== 'relay') return 'multiplayer: transport is server or relay';
  if (watchers !== undefined && (!isCount(watchers) || transport !== 'relay')) return 'multiplayer: watchers is a whole number, for a relayed game';
  const skills = isRecord(bots) && isChoices(bots.skills) ? choices(bots.skills) : undefined;
  if (bots !== undefined && !skills) return 'multiplayer: bots is {skills}, a list of {value, label}';
  const botModes = isRecord(bots) ? bots.modes : undefined;
  if (botModes !== undefined && !(isTexts(botModes) && botModes.every((mode) => modes.some((found) => found.value === mode)))) {
    return "multiplayer: bots' modes are a list of the modes' values";
  }
  if (limits !== undefined) {
    if (!isRecord(limits) || !(limits.frags === true || limits.minutes === true)) return 'multiplayer: limits is {frags, minutes}, at least one of them true';
    if ([limits.frags, limits.minutes].some((each) => each !== undefined && typeof each !== 'boolean')) return 'multiplayer: limits says frags and minutes as true or false';
    if (limits.modes !== undefined && !(isTexts(limits.modes) && limits.modes.every((mode) => modes.some((found) => found.value === mode)))) {
      return "multiplayer: limits' modes are a list of the modes' values";
    }
  }
  return {
    modes: choices(modes),
    maxPlayers,
    defaultPlayers,
    ...(defaultMaps ? { defaultMaps } : {}),
    ...(watchers ? { watchers } : {}),
    ...(skills ? { bots: { skills, ...(botModes ? { modes: botModes } : {}) } } : {}),
    ...(isRecord(limits)
      ? {
        limits: {
          ...(limits.frags ? { frags: true } : {}),
          ...(limits.minutes ? { minutes: true } : {}),
          ...(limits.modes ? { modes: limits.modes as string[] } : {}),
        },
      }
      : {}),
    transport,
  };
};

/**
 * The drop-in of `module`, `json` as its `games.json` parses, as a `GameModule`; or what is wrong
 * with it, a drop-in with one bad part being wrong as a whole.
 */
export function readDropIn(module: string, json: unknown): GameModule | string {
  if (!isRecord(json)) return 'games.json is not an object';
  const { title, icon, route, list, fetch, folder, drops, multiplayer, offers, shelf } = json;
  if (!isText(title)) return 'title is missing';
  if (icon !== undefined && !isText(icon)) return 'icon is a name or a path';
  if (!isText(route) || !route.startsWith('/') || route.includes('?') || route.includes('#') || (route.length > 1 && route.endsWith('/'))) {
    return 'route is a path, without a query or a slash at its end';
  }
  if (!isText(list)) return 'list is the command that lists its games';
  if (fetch !== undefined && !isText(fetch)) return 'fetch is the command that fetches a game';
  if (!isText(folder) || !folder.startsWith('/') || folder.split('/').slice(1).some((part) => part === '' || part === '.' || part === '..')) {
    return 'folder is an absolute path';
  }
  const found: GameModule = { name: module, title, route, list, folder };
  if (icon !== undefined) found.icon = icon;
  if (fetch !== undefined) found.fetch = fetch;
  if (shelf !== undefined && typeof shelf !== 'boolean') return 'shelf is true or false';
  if (shelf) found.shelf = true;
  if (drops !== undefined) {
    if (!Array.isArray(drops)) return 'drops is a list of rules';
    const rules: DropRule[] = [];
    for (const [index, raw] of drops.entries()) {
      const rule = readRule(raw, index);
      if (typeof rule === 'string') return rule;
      rules.push(rule);
    }
    found.drops = rules;
  }
  if (multiplayer !== undefined) {
    const spec = readMultiplayer(multiplayer);
    if (typeof spec === 'string') return spec;
    found.multiplayer = spec;
  }
  if (offers !== undefined) {
    if (!Array.isArray(offers)) return 'offers is a list of free games';
    const read: Offer[] = [];
    for (const raw of offers) {
      const offer = readOffer(raw);
      if (typeof offer === 'string') return offer;
      if (read.some((each) => each.id === offer.id)) return `offers: ${offer.id} is offered twice`;
      read.push(offer);
    }
    found.offers = read;
  }
  return found;
}

/** A path in a folder: relative, without `.` or `..` parts. */
const isInside = (path: unknown): path is string => isText(path) && !path.startsWith('/') && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

/** An offer of a drop-in's, or what is wrong with it. */
function readOffer(raw: unknown): Offer | string {
  if (!isRecord(raw)) return 'an offer is not an object';
  const { id, title, about, download, family, url, sha256, keep, public: open } = raw;
  if (!isText(id) || id.includes('/')) return 'an offer has no id';
  if (!isText(title) || !isText(about)) return `offers: ${id} has no title or about`;
  if (!isCount(download)) return `offers: ${id}'s download is its bytes`;
  if (family !== undefined && !isText(family)) return `offers: ${id}'s family is a name`;
  if ((url === undefined) !== (sha256 === undefined)) return `offers: ${id} has both a url and its sha256, or neither`;
  if (url !== undefined && (!isText(url) || !/^https:\/\//.test(url))) return `offers: ${id}'s url is an https address`;
  if (sha256 !== undefined && (!isText(sha256) || !/^[0-9a-f]{64}$/.test(sha256))) return `offers: ${id}'s sha256 is 64 hexadecimal digits`;
  if (!Array.isArray(keep) || keep.length === 0) return `offers: ${id} keeps something`;
  const kept: Offer['keep'] = [];
  for (const each of keep) {
    if (!isRecord(each) || !isInside(each.to) || (each.from !== undefined && !isInside(each.from))) return `offers: ${id} keeps paths in the module's folder and its zip`;
    kept.push(each.from === undefined ? { to: each.to } : { from: each.from, to: each.to });
  }
  if (kept.filter((each) => each.from === undefined).length > (kept.length === 1 ? 1 : 0)) return `offers: ${id} keeps the release whole, or files of its zip`;
  if (open !== undefined && typeof open !== 'boolean') return `offers: ${id}'s public is true or false`;
  const offer: Offer = { id, title, about, download, keep: kept };
  if (family !== undefined) offer.family = family;
  if (open) offer.public = true;
  if (url !== undefined && sha256 !== undefined) Object.assign(offer, { url, sha256 });
  return offer;
}

/** The game module `name`, as its drop-in says, or what is wrong with it. */
export async function readModule(cmd: Command, name: string): Promise<GameModule | string> {
  let json: unknown;
  try {
    json = JSON.parse(await readText(cmd, `${DROP_INS}/${name}/${DROP_IN}`));
  } catch (error) {
    return error instanceof SyntaxError ? `${name}: ${DROP_IN} is not JSON: ${error.message}` : `${name} is no game module: it has no ${DROP_INS}/${name}/${DROP_IN}`;
  }
  return readDropIn(name, json);
}

/** The text of the file at `path`. */
const readText = async (cmd: Command, path: string): Promise<string> => {
  const handle = await cmd.sys.vfs.open(cmd.access, path, { mode: 'r' });
  try {
    return await new Response(handle.readable).text();
  } finally {
    await handle.close();
  }
};

/** The game modules installed, in the order of their names, and what in their drop-ins could not be read. */
export async function readModules(cmd: Command): Promise<{ modules: GameModule[]; problems: string[] }> {
  const modules: GameModule[] = [];
  const problems: string[] = [];
  // No folder is no game module installed.
  const names = (await cmd.sys.vfs.children(cmd.access, DROP_INS).catch(() => [])).map((child) => child.name).sort();
  for (const name of names) {
    let json: unknown;
    try {
      json = JSON.parse(await readText(cmd, `${DROP_INS}/${name}/${DROP_IN}`));
    } catch (error) {
      // A folder without a drop-in in it is no game module; one that is not JSON is its module's to fix.
      if (error instanceof SyntaxError) problems.push(`${name}: ${DROP_IN} is not JSON: ${error.message}`);
      continue;
    }
    const module = readDropIn(name, json);
    if (typeof module === 'string') {
      problems.push(`${name}: ${module}`);
      continue;
    }
    // A module without help says nothing on how to add its games.
    const help = (await readText(cmd, `${DROP_INS}/${name}/${HELP}`).catch(() => '')).trim();
    if (help !== '') module.help = help;
    modules.push(module);
  }
  return { modules, problems };
}

/** The entry `raw` of a list command's answer, with only what a `GameEntry` holds, or what is wrong with it. */
export function readEntry(raw: unknown): GameEntry | string {
  if (!isRecord(raw)) return 'a game is not an object';
  const { id, title, state } = raw;
  if (!isText(id)) return 'a game has no id';
  if (!isText(title)) return `${id}: title is missing`;
  if (state !== 'installed' && state !== 'offered') return `${id}: state is installed or offered`;
  const entry: GameEntry = { id, title, state };
  for (const key of ['detail', 'description', 'about', 'cover', 'coverPath', 'path', 'family'] as const) {
    if (isText(raw[key])) entry[key] = raw[key];
  }
  for (const key of ['download', 'size'] as const) {
    if (isCount(raw[key])) entry[key] = raw[key];
  }
  if (isTexts(raw.maps)) entry.maps = raw.maps;
  if (typeof raw.hostable === 'boolean') entry.hostable = raw.hostable;
  if (typeof raw.sealed === 'boolean') entry.sealed = raw.sealed;
  if (typeof raw.bots === 'boolean') entry.bots = raw.bots;
  if (typeof raw.limits === 'boolean') entry.limits = raw.limits;
  return entry;
}

/**
 * Whether `path` is a game's path in `folder`, as a share link to a game is: below it, each part
 * neither empty nor hidden, `..` and `.` among them.
 */
export const inFolder = (folder: string, path: string): boolean =>
  path.startsWith(`${folder}/`) && path.slice(folder.length + 1).split('/').every((part) => part !== '' && !part.startsWith('.'));

/**
 * The games of `module`, as its list command answers them run as the caller in JSON mode, each as
 * it answered it (`raw`, with all the module's own page needs) and as a `GameEntry`; with `path`,
 * only the game at that path, which the command is given. Entries that are not games, or repeat an
 * id, are left out and said in `problems`. Throws when the command fails or does not answer a list.
 */
export async function moduleGames(
  cmd: Command,
  module: GameModule,
  problems: string[] = [],
  path?: string,
): Promise<{ entry: GameEntry; raw: Record<string, unknown> }[]> {
  const command = path === undefined ? module.list : `${module.list} ${shq(path)}`;
  const result = await cmd.execute(`JSON_OUTPUT=1 ${command}`);
  if (result.code !== 0) throw new Error(`${module.list} failed: ${result.stderr.trim() || `exit status ${result.code}`}`);
  let answer: unknown;
  try {
    answer = JSON.parse(result.stdout);
  } catch {
    throw new Error(`${module.list} did not answer JSON`);
  }
  if (!Array.isArray(answer)) throw new Error(`${module.list} did not answer a list`);
  const games: { entry: GameEntry; raw: Record<string, unknown> }[] = [];
  for (const raw of answer) {
    const entry = readEntry(raw);
    if (typeof entry === 'string') problems.push(`${module.name}: ${entry}`);
    else if (games.some((game) => game.entry.id === entry.id)) problems.push(`${module.name}: ${entry.id} is listed twice`);
    else games.push({ entry, raw: raw as Record<string, unknown> });
  }
  return games;
}

/** The games of `module` as `GameEntry`s, as its list command answers them (`moduleGames`). */
export async function listGames(cmd: Command, module: GameModule, problems: string[] = []): Promise<GameEntry[]> {
  return (await moduleGames(cmd, module, problems)).map((game) => game.entry);
}

/** `games` in the order of the Games page: installed first, then by their module's title, then by their own. */
export function byShelf(games: CatalogGame[], modules: GameModule[]): CatalogGame[] {
  const titleOf = new Map(modules.map((module) => [module.name, module.title]));
  return [...games].sort((a, b) =>
    Number(a.state !== 'installed') - Number(b.state !== 'installed') ||
    (titleOf.get(a.module) ?? a.module).localeCompare(titleOf.get(b.module) ?? b.module) ||
    a.title.localeCompare(b.title)
  );
}

/**
 * When each installed game at a path the caller can read was added, its node's creation time (ISO
 * 8601), by its path: one read of the folders the games are in.
 */
async function addedOf(cmd: Command, games: CatalogGame[]): Promise<Map<string, string>> {
  const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
  const parents = [...new Set(games.flatMap((game) => game.state === 'installed' && game.path ? [parentOf(game.path)] : []))];
  const added = new Map<string, string>();
  const listings = await cmd.sys.vfs.childrenMany(cmd.access, parents, { follow: false });
  listings.forEach((listing, index) => {
    if (listing.status !== 'fulfilled') return;
    for (const child of listing.value) {
      const at = child.node.props.birthtime?.timestamp;
      if (at) added.set(`${parents[index] === '/' ? '' : parents[index]}/${child.name}`, new Date(at).toISOString());
    }
  });
  return added;
}

/**
 * Every game module, every game each lists, and what could not be read: a drop-in that is wrong,
 * a list command that failed, an entry that is not a game. A module whose list fails lists no games.
 * An installed game at a path has when it was added, and one of a module with `shelf` the shelves
 * it is on (`shelvesOf`).
 */
export async function readCatalog(cmd: Command): Promise<GamesCatalog> {
  const { modules, problems } = await readModules(cmd);
  const [listed, shelves] = await Promise.all([
    Promise.all(modules.map(async (module) => {
      const found: string[] = [];
      try {
        const games = await listGames(cmd, module, found);
        return { games: games.map((game): CatalogGame => ({ ...game, module: module.name })), found };
      } catch (error) {
        return { games: [], found: [...found, `${module.name}: ${error instanceof Error ? error.message : String(error)}`] };
      }
    })),
    shelvesOf(cmd, modules),
  ]);
  const games = listed.flatMap((each) => each.games);
  const added = await addedOf(cmd, games);
  const shelved = new Set(modules.filter((module) => module.shelf).map((module) => module.name));
  return {
    modules,
    games: byShelf(
      games.map((game) => {
        const at = game.path && added.get(game.path);
        const on = shelved.has(game.module) && game.state === 'installed' && game.path ? shelves.get(game.path) : undefined;
        return { ...game, ...(at ? { added: at } : {}), ...(on ? { shelves: on } : {}) };
      }),
      modules,
    ),
    problems: [...problems, ...listed.flatMap((each) => each.found)],
  };
}
