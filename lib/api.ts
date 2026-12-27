/**
 * The contract between the games module and the game modules: what a game module's drop-in says
 * (`etc/games.d/games.json`, linked as `/etc/games.d/<module>/games.json`), what its list command
 * answers, and what the games commands answer. Import-free, so the UI, the commands and the game
 * modules all read it.
 */

/**
 * What is known of a game, kept as attributes on its node (`@games/nodes`): the module that plays it,
 * and what anyone may ask of a game whatever plays it, which search finds it by. `games-describe`
 * writes them from what the module's list answers (`GameEntry`); a module may write them itself.
 */
export type GameAttrs = {
  /** The game module that plays it, by its name. */
  module?: string;
  /** The offer of its module's it was fetched as (`Offer.id`), whatever the game is named. */
  offer?: string;
  /** Its title, as it is shown and found by name. */
  name?: string;
  genre?: string;
  description?: string;
  /** The year it came out. */
  year?: number;
  developer?: string;
  publisher?: string;
  /** The most who play it at once. */
  players?: number;
  /** What it was made for: `snes`, `megadrive`, `dos`, `windows`. */
  platform?: string;
  /** The name of another game it is played with: a Doom PWAD's IWAD, an expansion's game. */
  needs?: string;
};

/**
 * A game a game module has, as its list command answers it (`--json`): installed and playable, or
 * offered, free to fetch with the module's fetch command. A module with several engines lists the
 * games of each; each is a card on the Games page. A module's own list may answer more about a
 * game than this; the Games page reads only this.
 */
export type GameEntry = {
  /**
   * Which game it is: an installed game's node's name, which is also the last part of its page's
   * route (`<route>/<id>`) and names its saves; an offered game's offer's.
   */
  id: string;
  title: string;
  state: 'installed' | 'offered';
  /** A line under the title: what it is, how large, whether it has music. */
  detail?: string;
  /** What the game is, a sentence or two, shown under its title on its page: one the module knows the game by. */
  description?: string;
  /**
   * Its genre, as libretro's database names genres (`Shooter`, `Strategy`, `Platform`,
   * `Role-playing (RPG)`), so the Games page's **Genre** puts one genre's games of every module together.
   */
  genre?: string;
  /** What is known of it beside, as its node keeps it (`GameAttrs`). */
  year?: number;
  developer?: string;
  publisher?: string;
  players?: number;
  platform?: string;
  needs?: string;
  /** An offered game: what it is, and the bytes fetching it downloads. */
  about?: string;
  download?: number;
  /** An installed game's bytes. */
  size?: number;
  /**
   * Its picture, at the game's own shape: a path in EiN's tree, which the browser caches, as
   * `@games/cover`'s `keepCover` writes it beneath the game (`<path>/coverPhoto`).
   */
  cover?: string;
  /**
   * An installed game: where a picture of it taken on its page goes, a PNG in EiN's tree its module
   * reads its `cover` from from then on, `<path>/coverPhoto` for a cover `keepCover` keeps. The page
   * offers to take the frame on the screen as its picture only when the module says where it goes.
   */
  coverPath?: string;
  /**
   * An installed game: its node, `/archive/games/<id>`. Deleting the game removes it, and a dropped
   * file a game takes (a map) goes into it.
   */
  path?: string;
  /**
   * What plays it, when the module has more than one engine (`rover`, `rover2`): a dropped file is
   * offered to the games of the families its rule names.
   */
  family?: string;
  /** An installed game's maps by name (`level1`, `arena3`): what a game is hosted on, or started on. */
  maps?: string[];
  /** The titles of its maps the game itself shows, by the maps' names (`e1m1`: `The Slipgate Complex`): what the page lists beside the names. */
  mapTitles?: Record<string, string>;
  /** Whether it can be hosted for others to join: the module plays together, and the game has maps. */
  hostable?: boolean;
  /** A game that reads nothing but its own files, as a shareware episode does: dropped files are never put into it. */
  sealed?: boolean;
  /**
   * Whether its module's bots (`MultiplayerSpec.bots`) play it, for a module with games of
   * more than one engine: false for a game hosted without them. True when left out.
   */
  bots?: boolean;
  /**
   * Whether its module's limits (`MultiplayerSpec.limits`) end a match in it, for a module with
   * games of more than one engine: false for a game whose engine has none. True when left out.
   */
  limits?: boolean;
  /**
   * An installed game whose player's files are another game's of its module, by that game's id: its
   * saves folder is that game's (`~/.games/<module>/<saves>`), as an expansion set up over its game
   * shares the game's saved games. Its own id when left out.
   */
  saves?: string;
};

/**
 * A rule a game module recognises dropped files by, in its drop-in's `drops`: tried on each thing
 * dropped on the Games page, a file or a folder, without running the module. Every condition given
 * must hold.
 */
export type DropRule = {
  /**
   * Where a match goes: `new`, a new game of the module named after it (a file without its
   * extension), a dropped file into it and a dropped folder's files below the folder; `each`, a
   * dropped folder whose every file one of the module's `new` rules takes, each of those files a new
   * game (a console's folder of games); `game`, into an installed game's `path`, under `into` when
   * given (a map into `maps`).
   */
  place: 'new' | 'each' | 'game';
  /** What the match is called in the upload list and the chooser: `a Star Rover map`. */
  label: string;
  /** A regular expression the file's name, or the folder's, matches, without regard to case. */
  name?: string;
  /** A dropped folder: the name of a file at its top, without regard to case (`pak0.pak`). */
  contains?: string;
  /** A dropped file: bytes it starts with, at an offset; any one of them. `text` is ASCII, `hex` bytes as hexadecimal. */
  magic?: { at: number; text?: string; hex?: string }[];
  /** `place: 'game'`: the folder of the game's `path` the file goes into. */
  into?: string;
  /** `place: 'game'`: the families of the games that take it; every game of the module's when not given. */
  families?: string[];
};

/**
 * Where the games are: a `game` node each under `GAMES_ROOT`, named as the game is known everywhere,
 * its route, its saves and its servers. What the games module and the game modules keep that is no
 * game is in `GAMES_DATA`, a module's in its `dataFolder`, the hosted games in `SERVERS_ROOT`.
 */
/** The games, a `game` node each. */
export const GAMES_ROOT = '/archive/games';

/** The node type of a game. */
export const GAME_TYPE = 'game';

/** What the games module and the game modules keep that is no game. */
export const GAMES_DATA = '/var/lib/games';

/** The hosted games, a folder for each game that has any (`<name>`), which its `.servers` links to. */
export const SERVERS_ROOT = `${GAMES_DATA}/servers`;

/** What the game module `module` keeps that is no game: a download every game plays on, a cache. */
export const dataFolder = (module: string): string => `${GAMES_DATA}/${module}`;

/** The path of the game named `name`. */
export const gamePath = (name: string): string => `${GAMES_ROOT}/${name}`;

/** The name of the game at `path`, a node right under `GAMES_ROOT`; undefined for any other path. */
export function gameName(path: string): string | undefined {
  const name = path.startsWith(`${GAMES_ROOT}/`) ? path.slice(GAMES_ROOT.length + 1) : '';
  return name !== '' && !name.includes('/') && !name.startsWith('.') ? name : undefined;
}

/**
 * The name a game made from a dropped thing called `dropped` takes: a file's name without its
 * extension, a folder's as it is, with what a name cannot hold made `_`.
 */
export function gameNameOf(dropped: string, kind: 'file' | 'folder'): string {
  const base = kind === 'file' ? dropped.replace(/\.[^.]+$/, '') : dropped;
  const name = base.replace(/[/\\]/g, '_').replace(/^\.+/, '').trim();
  return name || 'game';
}

/** What ends a match where the module's engine has it, unless its host says otherwise: 20 frags, and no time limit. */
export const MATCH_LIMITS = { frags: 20, minutes: 0 } as const;

/** The most frags or minutes a match is set to end at, which every engine's settings hold. */
export const MATCH_LIMIT_MOST = 255;

/** How many hosted games one person may have starting or running at once. */
export const HOSTED_EACH = 3;

/** How many hosted games may be starting or running at once here, of every module: each runs on this machine for as long as it is played. */
export const HOSTED_MOST = 8;

/** How a module's games are played together: the modes a game is hosted in, how many may play and watch, and which map a host is offered first. */
export type MultiplayerSpec = {
  /** What the modes are called, by what the module's server takes: `deathmatch` → `Deathmatch`. The first is the default. */
  modes: { value: string; label: string }[];
  maxPlayers: number;
  defaultPlayers: number;
  /** The maps offered first when a game has them, in order; else the game's first. */
  defaultMaps?: string[];
  /**
   * How many more than play a relayed game may join it to watch: the relay seats them too, and who
   * of those seated plays and who watches is the module's engine's to say.
   */
  watchers?: number;
  /**
   * The bots the module's engine plays, when it has them: the skills they play at, worst
   * first, by what the module's engine takes, and the modes they play in, by value, every mode when
   * not given. Who hosts a game chooses one, or none, and how many play while nobody else has
   * joined (`ServerInfo.bots`). A game says when its module's bots do not play it
   * (`GameEntry.bots`).
   */
  bots?: { skills: { value: string; label: string }[]; modes?: string[] };
  /**
   * What ends a match, when the module's engine has it: a player's frags reaching a number
   * (`frags`), minutes played (`minutes`), or both, in the modes listed by value, every mode when not
   * given. Who hosts a game sets each, from `MATCH_LIMITS`, 0 for none (`ServerInfo.limits`). A game
   * says when they do not hold in it (`GameEntry.limits`).
   */
  limits?: { frags?: boolean; minutes?: boolean; modes?: string[] };
  /**
   * How the players' datagrams travel: `server`, to a server the module's own service runs, which
   * answers each player (`GameServers` with the module's `ServerEngine`); `relay`, between the
   * players themselves, passed on by the games module's own service, for an engine whose players
   * play peer to peer.
   */
  transport: 'server' | 'relay';
};

/**
 * A free game a module offers, in its drop-in's `offers`: what the Games page says of it, and where
 * its release is and what of it is kept, for `games-fetch` to fetch it. An offer without `url` is
 * fetched by the module's own `fetch` command, given its id.
 */
export type Offer = {
  id: string;
  title: string;
  /** What the game is, and the bytes fetching it downloads. */
  about: string;
  download: number;
  /** What plays it, as the module's list names its games' families. */
  family?: string;
  /** Its genre, as its game's entry says it (`GameEntry.genre`). */
  genre?: string;
  /** The release, which is checked against its SHA-256 before anything of it is kept. */
  url?: string;
  sha256?: string;
  /**
   * What of the release is kept: each a file or a folder, by its path in the game made of it (`to`),
   * and, from a zip, its path in the zip (`from`); without `from`, the release itself, whole. The game
   * is named as the offer, or, while another game has that name, `<module>-<id>`; it is offered while
   * the module has no game fetched as it (`GameAttrs.offer`) or by its name.
   */
  keep: { from?: string; to: string }[];
  /**
   * What is kept is no game but what the module's games play on, kept in the module's data folder
   * (`/var/lib/games/<module>`) by the same paths: offered while the first of them is not there.
   */
  data?: boolean;
  /**
   * Whether what is kept is readable by everyone, the folders it is in too: something every game of
   * the module plays on, which someone who opened a share link to a game reads beside it.
   */
  public?: boolean;
};

/** A game module's drop-in, `etc/games.d/games.json`. */
type GamesDropIn = {
  /** The module's name for its games, as the chooser of a dropped file says it: `Star Rover`. */
  title: string;
  /** Its icon: a Tabler icon's name or a path in EiN's tree. */
  icon?: string;
  /** The route its games are played on: a game's page is `<route>/<id>`, which the module's `mod.json` routes. */
  route: string;
  /** The command that lists its games (`GameEntry[]` with `--json`). */
  list: string;
  /** The command that fetches an offered game that has no `url`, given its id; an administrator's, since it downloads. */
  fetch?: string;
  /** The free games it offers, which `games-fetch` fetches. */
  offers?: Offer[];
  drops?: DropRule[];
  /** How its games are played together, when they can be; its own service runs the games hosted. */
  multiplayer?: MultiplayerSpec;
};

/**
 * A game module as `games-list` answers it: its drop-in, by the module's name, and how to add its
 * games, the Markdown of `etc/games.d/help.md` beside its drop-in when it has one: which files a
 * game is, how its folder is laid out, where its music goes and in which format. The Games page's
 * help shows it under the module's title, so it has no title of its own, and its headings start at `####`.
 */
export type GameModule = GamesDropIn & { name: string; help?: string };

/**
 * A game on the Games page: the entry, the module it is from, and, for an installed game with a
 * `path`, when it was added, as the node at its path was made (ISO 8601).
 */
export type CatalogGame = GameEntry & { module: string; added?: string };

/**
 * What `games-added` made of the games an upload added: those that are new, by their paths, and
 * those that were copies of a game of their module already here, removed, each by the path it had
 * and the path of the game it copied.
 */
export type AddedGames = { added: string[]; copies: { path: string; game: string }[] };

/**
 * What `games-list` answers: the game modules, their games, installed ones first, and what could
 * not be read: a drop-in that is not JSON, a list command that failed.
 */
export type GamesCatalog = { modules: GameModule[]; games: CatalogGame[]; problems: string[] };

/** Someone in a hosted game, as its server sees them. */
export type ServerPlayer = {
  /** The name they play under, their game's own. */
  name: string;
  frags?: number;
  /** Milliseconds a datagram takes there and back, as the server measures it. */
  ping?: number;
  /** The seat they play from: the name of the account that connected, or `visitor` for a share link's, with `-2`, `-3` and on for another of the same. */
  seat?: string;
};

/**
 * A game someone hosts, its `server.json`, as `games-host` writes it and the module's service keeps
 * it: `starting` until the service runs it, then `running`, or
 * `failed` with the reason.
 */
export type ServerInfo = {
  /** The server's folder's name in its game's servers folder. */
  id: string;
  module: string;
  /** The game's id, its node (`path`), its title and family. */
  game: string;
  path: string;
  /** The game's servers folder, which the hosted game's own folder is in (`<servers>/<id>`). */
  servers: string;
  title: string;
  family?: string;
  map: string;
  mode: string;
  maxPlayers: number;
  /** How many more may join it to watch, the module's `multiplayer.watchers`. */
  watchers?: number;
  /**
   * The bots in it, when its host chose them: they take the seats nobody has until `fill`
   * play, from 2 to `maxPlayers`, at `skill`, one of the module's `multiplayer.bots.skills`, and
   * each gives up their seat as someone joins. `players` lists the people alone.
   */
  bots?: { skill: string; fill: number };
  /**
   * What ends a match in it, each the module's `multiplayer.limits` has for its mode: the frags a
   * player reaches, the minutes played; 0 for none. The match ends at whichever comes first.
   */
  limits?: { frags?: number; minutes?: number };
  /** Who hosted it, and when (ISO 8601). */
  startedBy: string;
  startedAt: string;
  state: 'starting' | 'running' | 'failed';
  error?: string;
  players: ServerPlayer[];
};

/**
 * A way into a hosted game, as `games-join` answers: the server's socket node,
 * which a player's page connects to and carries their datagrams both ways over, and the address
 * their game connects to.
 */
export type Seat = {
  server: string;
  module: string;
  game: string;
  title: string;
  family?: string;
  map: string;
  socket: string;
  address: string;
};

/** What `games-repair` found open to whoever is not signed in: how many games, files and folders, and whether they are closed now. */
export type GamesRepairAnswer = { open: number; applied: boolean };
