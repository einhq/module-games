import type { ServerInfo } from '../lib/api.ts';

/** The servers as far as the page shows them: of its players their names alone, since their pings and frags are others at nearly every answer. */
const shownOf = (servers: ServerInfo[]): string => JSON.stringify(servers.map((server) => ({ ...server, players: server.players.map(({ name }) => name) })));

/**
 * The servers of the game on a page, as last asked for (`AskServers`). They are kept outside the
 * page's own state because the page's thread also steps the game and takes its datagrams, and
 * rendering the whole page for each answer holds it for longer than a frame: only what shows the
 * servers renders as they change (`useServers`), and an answer that shows the same changes nothing.
 */
export class PageServers {
  #servers: ServerInfo[] = [];
  #shown = '[]';
  readonly #listeners = new Set<() => void>();

  /** Ask for them now rather than at the next poll; settles once they are answered, just before they are taken here. */
  refetch: () => Promise<void> = () => Promise.resolve();

  /** The servers, the same array until they change. */
  readonly now = (): ServerInfo[] => this.#servers;

  /** Take an answer; it is kept, and the listeners hear it, when the page shows something else for it than for the one before. */
  update(servers: ServerInfo[]): void {
    const shown = shownOf(servers);
    if (shown === this.#shown) return;
    this.#shown = shown;
    this.#servers = servers;
    for (const listener of this.#listeners) listener();
  }

  /** Hear each change, until the function it returns is called. */
  readonly subscribe = (listener: () => void): () => void => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
}
