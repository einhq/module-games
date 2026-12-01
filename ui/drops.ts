/**
 * Where files dropped on the Games page go: each thing dropped, a file or a folder, is tried
 * against the rules of every game module's drop-in (`DropRule`), and each rule that holds is a
 * place it can go, a new game of the module or one of its installed games. Pure: the page reads the
 * files, makes the new games and uploads into them.
 */

import type { CatalogGame, DropRule, GameModule } from '../lib/api.ts';

/** What the page reads of a file dropped: a browser `File`, with the path the drop gave it. */
type DroppedFile = { readonly name: string; readonly relativePath?: string; readonly webkitRelativePath?: string };

/**
 * One thing dropped, as the rules see it: a file, with its first bytes (as many as `magicLength`
 * asks), or a folder, with the names of the files at its top.
 */
export type Dropped = { name: string; kind: 'file'; head?: Uint8Array } | { name: string; kind: 'folder'; files: string[] };

/** One thing dropped and its files: the one file, or every file in the folder and its folders. */
export type DropGroup<F extends DroppedFile> = { name: string; kind: 'file' | 'folder'; files: F[] };

/** A place where a thing dropped can go by one of a module's rules, and for `place: 'game'` the games it can go into. */
type Placement = { module: GameModule; rule: DropRule; games: CatalogGame[] };

/** One place a thing dropped goes: by a module's rule, a new game of it (or one for each file, `each`), or one game. */
export type Choice = { module: GameModule; rule: DropRule; game?: CatalogGame };

/**
 * The parts of `file`'s path below what was dropped: `['x.map']` for a file dropped by itself,
 * `['pack', 'maps', 'a.map']` for a file in a dropped folder. A drop names them from a leading `/`,
 * or as `./x.map` for a lone file; a picked folder without either.
 */
const partsOf = (file: DroppedFile): string[] => {
  const path = file.relativePath || file.webkitRelativePath || file.name;
  const parts = path.split('/').filter((part) => part !== '' && part !== '.');
  return parts.length > 0 ? parts : [file.name];
};

/** The files of a drop by the thing they were dropped as, a lone file or a folder, in the order the drop gave them. */
export function groupDropped<F extends DroppedFile>(files: readonly F[]): DropGroup<F>[] {
  const groups = new Map<string, DropGroup<F>>();
  for (const file of files) {
    const parts = partsOf(file);
    const kind = parts.length > 1 ? 'folder' : 'file';
    const key = `${kind}:${parts[0]}`;
    const group = groups.get(key) ?? { name: parts[0], kind, files: [] };
    group.files.push(file);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** The names of the files at a dropped folder's top. */
export const topFiles = (group: DropGroup<DroppedFile>): string[] => group.files.filter((file) => partsOf(file).length === 2).map((file) => partsOf(file)[1]);

/** How many of a dropped file's first bytes the modules' rules read: as far as the furthest magic reaches. */
export function magicLength(modules: readonly GameModule[]): number {
  let length = 0;
  for (const module of modules) {
    for (const rule of module.drops ?? []) {
      for (const magic of rule.magic ?? []) length = Math.max(length, magic.at + (magic.text?.length ?? 0) + (magic.hex?.length ?? 0) / 2);
    }
  }
  return length;
}

/** Whether `head` holds `magic`'s bytes at its offset. */
const holds = (head: Uint8Array, magic: NonNullable<DropRule['magic']>[number]): boolean => {
  const bytes = magic.text !== undefined ? [...magic.text].map((char) => char.charCodeAt(0)) : (magic.hex ?? '').match(/../g)?.map((pair) => parseInt(pair, 16)) ?? [];
  if (bytes.length === 0 || magic.at + bytes.length > head.length) return false;
  return bytes.every((byte, at) => head[magic.at + at] === byte);
};

/** Whether every condition `rule` gives holds for `dropped`. */
export function ruleMatches(rule: DropRule, dropped: Dropped): boolean {
  if (rule.name !== undefined && !new RegExp(rule.name, 'i').test(dropped.name)) return false;
  if (rule.contains !== undefined) {
    const wanted = rule.contains.toLowerCase();
    if (dropped.kind !== 'folder' || !dropped.files.some((file) => file.toLowerCase() === wanted)) return false;
  }
  if (rule.magic !== undefined) {
    const head = dropped.kind === 'file' ? dropped.head : undefined;
    if (!head || !rule.magic.some((magic) => holds(head, magic))) return false;
  }
  return true;
}

/** The installed games of `module` that a dropped thing can go into by `rule`: those with a path, not sealed, of the rule's families when it names them. */
const gamesFor = (module: GameModule, rule: DropRule, games: readonly CatalogGame[]): CatalogGame[] =>
  games.filter((game) =>
    game.module === module.name && game.state === 'installed' && game.path !== undefined && !game.sealed &&
    (!rule.families || (game.family !== undefined && rule.families.includes(game.family)))
  );

/**
 * Where `dropped` can go: each rule of each module that holds for it, in the modules' order and
 * their rules', with for `place: 'game'` the installed games it can go into. A `game` rule no game
 * is there for is no place to go.
 */
export function placementsOf(dropped: Dropped, modules: readonly GameModule[], games: readonly CatalogGame[]): Placement[] {
  const placements: Placement[] = [];
  for (const module of modules) {
    for (const rule of module.drops ?? []) {
      if (!ruleMatches(rule, dropped)) continue;
      const into = rule.place === 'game' ? gamesFor(module, rule, games) : [];
      if (rule.place === 'game' && into.length === 0) continue;
      placements.push({ module, rule, games: into });
    }
  }
  return placements;
}

/**
 * Where a thing no rule holds for can go: a new game of any module, and into any installed game
 * with a path.
 */
export function anyPlacement(modules: readonly GameModule[], games: readonly CatalogGame[]): Placement[] {
  const placements: Placement[] = modules.map((module) => ({ module, rule: { place: 'new', label: `a game of ${module.title}` }, games: [] }));
  for (const module of modules) {
    const rule: DropRule = { place: 'game', label: `a file of a game of ${module.title}` };
    const into = gamesFor(module, rule, games);
    if (into.length > 0) placements.push({ module, rule, games: into });
  }
  return placements;
}

/**
 * The directory a thing dropped is uploaded into by `choice`, for one going into a game (a map into
 * its `maps`, say); undefined for one that makes a new game, whose directory is the game made as it
 * is uploaded.
 */
export function targetDir(choice: Choice, dropped: { name: string; kind: 'file' | 'folder' }): string | undefined {
  const { rule, game } = choice;
  if (rule.place !== 'game') return undefined;
  if (!game?.path) throw new Error(`${dropped.name} goes into a game, and none was chosen`);
  return rule.into ? `${game.path}/${rule.into}` : game.path;
}

/**
 * The files of a folder dropped by an `each` rule of `module` that are games of their own: those at
 * its top whose names one of the module's `new` rules for a file takes. Its other files, a
 * scraper's list or pictures, are no games.
 */
export function eachFile<F extends DroppedFile>(module: GameModule, group: DropGroup<F>): F[] {
  const names = (module.drops ?? []).filter((rule) => rule.place === 'new' && rule.name !== undefined && rule.contains === undefined).map((rule) =>
    new RegExp(rule.name!, 'i')
  );
  return group.files.filter((file) => partsOf(file).length === 2 && names.some((name) => name.test(partsOf(file)[1])));
}

/**
 * Each place a thing dropped can go by `placements`, one for each game of a `game` placement, and
 * one only for each directory and each module's new games, the first that goes there.
 */
export function choicesOf(placements: readonly Placement[], dropped: { name: string; kind: 'file' | 'folder' }): Choice[] {
  const choices: Choice[] = [];
  const places = new Set<string>();
  for (const { module, rule, games } of placements) {
    for (const choice of rule.place === 'game' ? games.map((game) => ({ module, rule, game })) : [{ module, rule }]) {
      const place = targetDir(choice, dropped) ?? `${rule.place}:${module.name}`;
      if (places.has(place)) continue;
      places.add(place);
      choices.push(choice);
    }
  }
  return choices;
}

/** Where a choice puts a thing, as the chooser and the notice say it: `Game One › maps`, or the module's title for a new game of it. */
export function choiceText(choice: Choice): string {
  const { module, rule, game } = choice;
  if (game) return rule.into ? `${game.title} › ${rule.into}` : game.title;
  return module.title;
}

/** Whether `choice` is by one of its module's own rules, which then says what the thing is (`rule.label`), rather than one of `anyPlacement`'s. */
export const recognised = (choice: Choice): boolean => choice.module.drops?.includes(choice.rule) ?? false;
