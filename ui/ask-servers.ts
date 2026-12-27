import { useLayoutEffect, useSyncExternalStore } from 'react';
import { usePolledCommand } from '@ein/ui/hooks';
import type { ServerInfo } from '../lib/api.ts';
import { serversCommand } from './multiplayer.ts';
import type { PageServers } from './servers.ts';

/** How often the games hosted are asked for again. */
const SERVERS_POLL_MS = 3000;

/** What `select` takes of the servers, rendering when that changes: a plain value, or the array it is given. */
export function useServers<T>(servers: PageServers, select: (servers: ServerInfo[]) => T): T {
  return useSyncExternalStore(servers.subscribe, () => select(servers.now()));
}

/** Asks for the servers of `module`'s game `id`, in the folder `path`, every few seconds while it is mounted, into `servers`. Draws nothing. */
export function AskServers({ servers, module, id, path }: { servers: PageServers; module: string; id: string; path: string }): null {
  const { data, refetch } = usePolledCommand<ServerInfo[]>(serversCommand(path), true, SERVERS_POLL_MS);
  // Before the browser paints, so a server just started shows as its button stops waiting for it.
  useLayoutEffect(() => {
    if (data) servers.update(data.filter((server) => server.module === module && server.game === id));
  }, [data, servers, module, id]);
  useLayoutEffect(() => {
    servers.refetch = refetch;
  }, [servers, refetch]);
  return null;
}
