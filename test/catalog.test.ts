/**
 * A game module's drop-in as `games-list` reads it: a whole one is a `GameModule`, any part of it
 * wrong makes the module a problem; list entries keep only what a `GameEntry` holds; the Games page
 * shows installed games first, then by module and title.
 */
import { assertEquals } from '@std/assert';
import type { CatalogGame, GameModule } from '@games/api';
import { byShelf, readDropIn, readEntry } from '@games/catalog';

const DROP_IN = {
  title: 'Blocks',
  icon: 'cube',
  route: '/blocks',
  list: 'blocks-list',
  fetch: 'blocks-fetch',
  folder: '/groups/users/games/blocks',
  drops: [
    { place: 'module', label: 'a game', contains: 'data0.pak' },
    { place: 'game', label: 'a map', name: '\\.map$', magic: [{ at: 0, text: 'MAP1' }, { at: 4, hex: 'CAFE' }], into: 'maps', families: ['blocks2'] },
  ],
  multiplayer: { modes: [{ value: 'coop', label: 'Together' }], maxPlayers: 8, defaultPlayers: 4, defaultMaps: ['start'], transport: 'relay' },
};

Deno.test('a whole drop-in is the module, named, its hex in lower case', () => {
  const module = readDropIn('blocks', DROP_IN) as GameModule;
  assertEquals(module.name, 'blocks');
  assertEquals(module.title, 'Blocks');
  assertEquals(module.fetch, 'blocks-fetch');
  assertEquals(module.drops?.[1].magic, [{ at: 0, text: 'MAP1' }, { at: 4, hex: 'cafe' }]);
  assertEquals(module.drops?.[1].families, ['blocks2']);
  assertEquals(module.multiplayer?.transport, 'relay');
});

Deno.test('the least drop-in is a title, a route, a list command and a folder', () => {
  const least = { title: 'Blocks', route: '/blocks', list: 'blocks-list', folder: '/groups/users/games/blocks' };
  assertEquals(readDropIn('blocks', least), { name: 'blocks', ...least });
});

Deno.test('a drop-in with a part wrong is said, not read', () => {
  const wrong = (change: Record<string, unknown>) => readDropIn('blocks', { ...DROP_IN, ...change });
  const rule = (change: Record<string, unknown>) => wrong({ drops: [{ place: 'game', label: 'a map', name: 'x', ...change }] });
  assertEquals(readDropIn('blocks', 'not an object'), 'games.json is not an object');
  assertEquals(wrong({ title: '' }), 'title is missing');
  assertEquals(wrong({ route: 'blocks' }), 'route is a path, without a query or a slash at its end');
  assertEquals(wrong({ route: '/blocks/' }), 'route is a path, without a query or a slash at its end');
  assertEquals(wrong({ list: 3 }), 'list is the command that lists its games');
  assertEquals(wrong({ folder: '/games/../etc' }), 'folder is an absolute path');
  assertEquals(wrong({ drops: {} }), 'drops is a list of rules');
  assertEquals(rule({ place: 'anywhere' }), 'drops[0]: place is one of module, own-folder, game');
  assertEquals(rule({ name: '(' }).toString().startsWith('drops[0]: name is not a regular expression'), true);
  assertEquals(rule({ name: undefined }), 'drops[0]: a rule names at least one of name, contains and magic');
  assertEquals(rule({ magic: [{ at: 0, text: 'A', hex: '41' }] }), 'drops[0]: each magic has either text or hex');
  assertEquals(rule({ magic: [{ at: 0, hex: 'abc' }] }), 'drops[0]: a magic hex is bytes in hexadecimal');
  assertEquals(rule({ magic: [{ at: -1, text: 'A' }] }), 'drops[0]: each magic has an offset, at');
  assertEquals(rule({ into: '../up' }), "drops[0]: into is a folder under a game's, for place game");
  assertEquals(rule({ place: 'module', into: 'maps' }), "drops[0]: into is a folder under a game's, for place game");
  assertEquals(rule({ contains: 'a/b' }), "drops[0]: contains is a file's name");
  assertEquals(wrong({ multiplayer: { ...DROP_IN.multiplayer, transport: 'udp' } }), 'multiplayer: transport is server or relay');
  assertEquals(wrong({ multiplayer: { ...DROP_IN.multiplayer, defaultPlayers: 9 } }), 'multiplayer: defaultPlayers is a whole number from 2 to maxPlayers');
  assertEquals(wrong({ multiplayer: { ...DROP_IN.multiplayer, transport: 'server', watchers: 2 } }), 'multiplayer: watchers is a whole number, for a relayed game');
  assertEquals(wrong({ multiplayer: { ...DROP_IN.multiplayer, watchers: -1 } }), 'multiplayer: watchers is a whole number, for a relayed game');
});

Deno.test("an entry keeps what a GameEntry holds, of the right kinds, and nothing of the module's own", () => {
  assertEquals(
    readEntry({ id: 'one', title: 'Game One', state: 'installed', size: 1024, cover: 'data:image/png;base64,AA==', maps: ['start', 'end'], paks: ['x'], hostable: 'yes' }),
    { id: 'one', title: 'Game One', state: 'installed', size: 1024, cover: 'data:image/png;base64,AA==', maps: ['start', 'end'] },
  );
  assertEquals(
    readEntry({ id: 'two', title: 'Game Two', state: 'installed', cover: '/games/blocks/images/two.png', coverPath: '/games/blocks/images/two.png' }),
    { id: 'two', title: 'Game Two', state: 'installed', cover: '/games/blocks/images/two.png', coverPath: '/games/blocks/images/two.png' },
  );
  assertEquals(readEntry({ title: 'Game One', state: 'installed' }), 'a game has no id');
  assertEquals(readEntry({ id: 'one', title: 'Game One', state: 'broken' }), 'one: state is installed or offered');
});

Deno.test('the shelf: installed games first, then by module title, then by title', () => {
  const modules = [{ name: 'a', title: 'Zebra' }, { name: 'b', title: 'Apple' }] as GameModule[];
  const game = (module: string, title: string, state: 'installed' | 'offered'): CatalogGame => ({ id: title, title, state, module });
  const shelf = byShelf([game('a', 'Two', 'installed'), game('b', 'Free', 'offered'), game('a', 'One', 'installed'), game('b', 'Three', 'installed')], modules);
  assertEquals(shelf.map((each) => each.title), ['Three', 'One', 'Two', 'Free']);
});
