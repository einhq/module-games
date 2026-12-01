/**
 * Files dropped on the Games page: grouped by what was dropped, tried against every module's rules
 * (name, a file at a folder's top, magic bytes, all that a rule gives), placed as a new game of a
 * module, each of a folder's games one, or into an installed game of the rule's families, and asked
 * about when nothing recognises them; a new game named after what was dropped.
 */
import { assertEquals, assertThrows } from '@std/assert';
import { type CatalogGame, type GameModule, gameNameOf } from '@games/api';
import {
  anyPlacement,
  choicesOf,
  choiceText,
  type Dropped,
  eachFile,
  groupDropped,
  magicLength,
  placementsOf,
  recognised,
  ruleMatches,
  targetDir,
  topFiles,
} from '../ui/drops.ts';

const blocks: GameModule = {
  name: 'blocks',
  title: 'Blocks',
  route: '/blocks',
  list: 'blocks-list',
  drops: [
    { place: 'new', label: 'a game', contains: 'DATA0.PAK' },
    { place: 'game', label: 'a map', name: '\\.map$', magic: [{ at: 0, text: 'MAP1' }, { at: 0, hex: '4d415032' }], into: 'maps', families: ['blocks2'] },
  ],
};
const tiles: GameModule = {
  name: 'tiles',
  title: 'Tiles',
  route: '/tiles',
  list: 'tiles-list',
  drops: [
    { place: 'new', label: 'a game', name: '\\.tile$' },
    { place: 'each', label: "a box's games", name: '^box$' },
    { place: 'game', label: 'a level', name: '\\.map$' },
  ],
};
const modules = [blocks, tiles];

const game = (module: string, id: string, extra: Partial<CatalogGame> = {}): CatalogGame => ({
  id,
  title: `Game ${id}`,
  state: 'installed',
  module,
  path: `/archive/games/${id}`,
  ...extra,
});
const games = [
  game('blocks', 'one', { family: 'blocks1' }),
  game('blocks', 'two', { family: 'blocks2' }),
  game('blocks', 'three', { family: 'blocks2', path: undefined }),
  game('blocks', 'four', { family: 'blocks2', state: 'offered' }),
  game('tiles', 'sky'),
];

const ascii = (text: string, pad = 0) => new Uint8Array([...text].map((char) => char.charCodeAt(0)).concat(Array(pad).fill(0)));
const file = (name: string, head?: Uint8Array): Dropped => ({ name, kind: 'file', ...(head ? { head } : {}) });

Deno.test('a drop is grouped by what was dropped: lone files, and folders with the files at their top', () => {
  const files = [
    { name: 'a.map', relativePath: '/a.map' },
    { name: 'b.map', relativePath: './b.map' },
    { name: 'data0.pak', relativePath: '/pack/data0.pak' },
    { name: 'x.map', relativePath: '/pack/maps/x.map' },
    { name: 'c.map', webkitRelativePath: 'picked/c.map' },
  ];
  const groups = groupDropped(files);
  assertEquals(groups.map((group) => [group.kind, group.name, group.files.length]), [['file', 'a.map', 1], ['file', 'b.map', 1], ['folder', 'pack', 2], [
    'folder',
    'picked',
    1,
  ]]);
  assertEquals(topFiles(groups[2]), ['data0.pak']);
});

Deno.test('magic is read as far as the furthest reaches', () => {
  assertEquals(magicLength(modules), 4);
  assertEquals(magicLength([{ ...blocks, drops: [{ place: 'new', label: 'x', magic: [{ at: 10, hex: '0102' }] }] }]), 12);
  assertEquals(magicLength([tiles]), 0);
});

Deno.test('every condition a rule gives must hold, without regard to case', () => {
  const map = blocks.drops![1];
  assertEquals(ruleMatches(map, file('E1.MAP', ascii('MAP1'))), true);
  assertEquals(ruleMatches(map, file('e1.map', ascii('MAP2'))), true, 'any one magic');
  assertEquals(ruleMatches(map, file('e1.map', ascii('MAP3'))), false, 'no magic holds');
  assertEquals(ruleMatches(map, file('e1.map')), false, 'no bytes read');
  assertEquals(ruleMatches(map, file('e1.txt', ascii('MAP1'))), false, 'the name does not');
  assertEquals(ruleMatches(map, file('e1.map', ascii('MA'))), false, 'too short to hold it');
  const game = blocks.drops![0];
  assertEquals(ruleMatches(game, { name: 'pack', kind: 'folder', files: ['data0.pak', 'readme.txt'] }), true);
  assertEquals(ruleMatches(game, { name: 'pack', kind: 'folder', files: ['data1.pak'] }), false);
  assertEquals(ruleMatches(game, file('data0.pak')), false, 'a file is no folder');
});

Deno.test("a map goes into the installed games of the rule's families that have a path, and any game of a module whose rule names none", () => {
  const placements = placementsOf(file('e1.map', ascii('MAP1')), modules, games);
  assertEquals(placements.map((each) => [each.module.name, each.rule.label, each.games.map((game) => game.id)]), [['blocks', 'a map', ['two']], ['tiles', 'a level', [
    'sky',
  ]]]);
  const choices = choicesOf(placements, { name: 'e1.map', kind: 'file' });
  assertEquals(choices.map((choice) => targetDir(choice, { name: 'e1.map', kind: 'file' })), ['/archive/games/two/maps', '/archive/games/sky']);
  assertEquals(choices.map(choiceText), ['Game two › maps', 'Game sky']);
  assertEquals(choices.every(recognised), true);
});

Deno.test('a sealed game is never where a dropped thing goes', () => {
  const sealed = games.map((each) => each.id === 'two' ? { ...each, sealed: true } : each);
  assertEquals(placementsOf(file('e1.map', ascii('MAP1')), [blocks], sealed), []);
  assertEquals(anyPlacement([blocks], sealed).flatMap((each) => each.games.map((game) => game.id)), ['one']);
});

Deno.test('a game rule with no game to go into is no place to go', () => {
  assertEquals(placementsOf(file('e1.map', ascii('MAP1')), [blocks], games.filter((each) => each.id !== 'two')), []);
});

Deno.test('a game dropped is a new game of its module, which has no directory until it is made', () => {
  const pack = { name: 'pack', kind: 'folder' as const };
  const [choice] = choicesOf(placementsOf({ ...pack, files: ['data0.pak'] }, modules, games), pack);
  assertEquals([choice.module.name, choice.rule.place, targetDir(choice, pack)], ['blocks', 'new', undefined]);
  assertEquals(choiceText(choice), 'Blocks');
  const lone = { name: 'castle.v2.tile', kind: 'file' as const };
  const [own] = choicesOf(placementsOf(lone, modules, games), lone);
  assertEquals([own.module.name, own.rule.place], ['tiles', 'new']);
});

Deno.test('a new game is named after what was dropped: a file without its extension, a folder as it is', () => {
  assertEquals(gameNameOf('castle.v2.tile', 'file'), 'castle.v2');
  assertEquals(gameNameOf('Super Rover (E) [!].smc', 'file'), 'Super Rover (E) [!]');
  assertEquals(gameNameOf('ID1', 'folder'), 'ID1');
  assertEquals(gameNameOf('.hidden', 'folder'), 'hidden');
  assertEquals(gameNameOf('.tile', 'file'), 'game');
});

Deno.test("a folder of games an each rule takes is the files at its top the module's new rules take", () => {
  const files = [
    { name: 'one.tile', relativePath: '/box/one.tile' },
    { name: 'two.TILE', relativePath: '/box/two.TILE' },
    { name: 'list.xml', relativePath: '/box/list.xml' },
    { name: 'deep.tile', relativePath: '/box/art/deep.tile' },
  ];
  const [group] = groupDropped(files);
  const [choice] = choicesOf(placementsOf({ name: 'box', kind: 'folder', files: topFiles(group) }, modules, games), group);
  assertEquals(choice.rule.place, 'each');
  assertEquals(eachFile(tiles, group).map((file) => file.name), ['one.tile', 'two.TILE']);
});

Deno.test('what nothing recognises may be a new game of any module or go into any installed game with a path', () => {
  const thing = { name: 'notes.txt', kind: 'file' as const };
  assertEquals(placementsOf({ ...thing }, modules, games), []);
  const choices = choicesOf(anyPlacement(modules, games), thing);
  assertEquals(choices.map((choice) => targetDir(choice, thing) ?? `new ${choice.module.name}`), [
    'new blocks',
    'new tiles',
    '/archive/games/one',
    '/archive/games/two',
    '/archive/games/sky',
  ]);
  assertEquals(choices.some(recognised), false);
});

Deno.test('two rules that make a thing a new game of one module are one choice', () => {
  const twice: GameModule = { ...tiles, drops: [{ place: 'new', label: 'a game', name: 'x' }, { place: 'new', label: 'a pack', name: 'x' }] };
  assertEquals(choicesOf(placementsOf(file('x'), [twice], []), { name: 'x', kind: 'file' }).map((choice) => choice.rule.label), ['a game']);
});

Deno.test('a game placement needs its game', () => {
  assertThrows(() => targetDir({ module: blocks, rule: blocks.drops![1] }, { name: 'e1.map', kind: 'file' }), Error, 'none was chosen');
});
