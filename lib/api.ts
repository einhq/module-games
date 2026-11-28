/**
 * The contract between the games module and the game modules: what a game module's drop-in says
 * (`etc/games.d/games.json`, linked as `/etc/games.d/<module>/games.json`), what its list command
 * answers, and what the games commands answer. Import-free, so the UI, the commands and the game
 * modules all read it.
 */

/**
 * A game a game module has, as its list command answers it (`--json`): installed and playable, or
 * offered, free to fetch with the module's fetch command. A module with several engines lists the
 * games of each; each is a card on the Games page. A module's own list may answer more about a
 * game than this; the Games page reads only this.
 */
export type GameEntry = {
  /** Which game it is in its module, also the last part of its page's route: `<route>/<id>`. */
  id: string;
  title: string;
  state: 'installed' | 'offered';
  /** A line under the title: what it is, how large, whether it has music. */
  detail?: string;
  /** What the game is, a sentence or two, shown under its title on its page: one the module knows the game by. */
  description?: string;
  /** An offered game: what it is, and the bytes fetching it downloads. */
  about?: string;
  download?: number;
  /** An installed game's bytes. */
  size?: number;
  /** Its picture, at the game's own shape: a path in EiN's tree, or a `data:` URL. */
  cover?: string;
  /**
   * An installed game: where a picture of it taken on its page goes, a PNG in EiN's tree its module
   * reads its `cover` from from then on. The page offers to take the frame on the screen as its
   * picture only when the module says where it goes.
   */
  coverPath?: string;
  /**
   * An installed game: where it is, its folder or its file. Deleting the game removes it, and a
   * dropped file a game takes (a map) goes into it.
   */
  path?: string;
  /**
   * What plays it, when the module has more than one engine (`rover`, `rover2`): a dropped file is
   * offered to the games of the families its rule names, and an invitation's link is played with a
   * game of the same family that has its map.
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
};

/**
 * A rule a game module recognises dropped files by, in its drop-in's `drops`: tried on each thing
 * dropped on the Games page, a file or a folder, without running the module. Every condition given
 * must hold.
 */
export type DropRule = {
  /**
   * Where a match goes: `module`, into the module's `folder` as it was dropped, a folder by its
   * name; `own-folder`, a file into a folder of its own in `folder` named after the file without
   * its extension (a game that is one file, kept in a folder by itself); `game`, into an installed
   * game's `path`, under `into` when given (a map into `maps`).
   */
  place: 'module' | 'own-folder' | 'game';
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

/** How a module's games are played together: the modes a game is hosted in, how many may play, and which map a host is offered first. */
export type MultiplayerSpec = {
  /** What the modes are called, by what the module's server takes: `deathmatch` → `Deathmatch`. The first is the default. */
  modes: { value: string; label: string }[];
  maxPlayers: number;
  defaultPlayers: number;
  /** The maps offered first when a game has them, in order; else the game's first. */
  defaultMaps?: string[];
  /**
   * How the players' datagrams travel: `server`, to a server the module's own service runs, which
   * answers each player (`GameServers` with the module's `ServerEngine`); `relay`, between the
   * players themselves, passed on by the games module's own service, for an engine whose players
   * play peer to peer.
   */
  transport: 'server' | 'relay';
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
  /** The command that fetches an offered game, given its id; an administrator's, since it downloads. */
  fetch?: string;
  /** Where its games are, a folder in the household's shared home: drops with `place: 'module'` or `'own-folder'` go into it. */
  folder: string;
  drops?: DropRule[];
  /** How its games are played together, when they can be; its own service runs the games hosted. */
  multiplayer?: MultiplayerSpec;
};

/**
 * A game module as `games-list` answers it: its drop-in, by the module's name, and how to add its
 * games, the Markdown of `etc/games.d/help.md` beside its drop-in when it has one: which files a
 * game is, how its folder is laid out, where its music goes and in which format. The Games page's
 * help shows it under the module's title and its `folder`, so it has no title of its own, and its headings start at `####`.
 */
export type GameModule = GamesDropIn & { name: string; help?: string };

/** A game on the Games page: the entry and the module it is from. */
export type CatalogGame = GameEntry & { module: string };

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
  /** The seat they play from: the name of the account that connected, or `guest` for an invitation's, with `-2`, `-3` and on for another of the same. */
  seat?: string;
};

/**
 * A game someone hosts, its `server.json`, as `games-host` writes it and the module's service keeps
 * it: `starting` until the service runs it, then `running`, or
 * `failed` with the reason.
 */
export type ServerInfo = {
  /** The server's folder's name in its module's servers folder. */
  id: string;
  module: string;
  /** The game's id in its module, its title and family. */
  game: string;
  title: string;
  family?: string;
  map: string;
  mode: string;
  maxPlayers: number;
  /** Who hosted it, and when (ISO 8601). */
  startedBy: string;
  startedAt: string;
  state: 'starting' | 'running' | 'failed';
  error?: string;
  players: ServerPlayer[];
};

/**
 * A way into a hosted game, as `games-join` and `games-invite` answer: the server's socket node,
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

/**
 * A guest's way in, as `games-invite` answers: the seat, and the invitation that connects to its
 * socket from another EiN, until `expires` (ISO 8601). `link` is the invitation's path on this
 * EiN's own address, `/__invite/<token>`, followed by `#<module>:<family>:<game>:<map>`, each part
 * URI-encoded, which tells the guest's page which of its own games to play.
 */
export type Invite = Seat & { link: string; expires: string };

/** What `games-folders` did with a game module's folder: gave it an empty `processing` attribute (`kept`), found it had one (`already`), or found no folder (`missing`). */
export type FolderKept = { module: string; folder: string; outcome: 'kept' | 'already' | 'missing' };
