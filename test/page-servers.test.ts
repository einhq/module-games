/** The servers a game's page keeps, which render only what shows them, and only when they change. */
import { assertEquals, assertStrictEquals } from '@std/assert';
import type { ServerInfo } from '../lib/api.ts';
import { PageServers } from '../ui/servers.ts';

const server = (id: string, players: string[] = [], ping = 20) =>
  ({ id, state: 'running', players: players.map((name) => ({ name, ping, frags: ping })) }) as unknown as ServerInfo;

Deno.test('an answer that shows the same changes nothing, another ping and score included', () => {
  const servers = new PageServers();
  let heard = 0;
  servers.subscribe(() => heard++);
  servers.update([]);
  assertEquals(heard, 0);
  servers.update([server('a', ['Anna'])]);
  const kept = servers.now();
  servers.update([server('a', ['Anna'], 35)]);
  assertEquals(heard, 1);
  assertStrictEquals(servers.now(), kept);
});

Deno.test('a server that comes, one somebody joins and one that goes are heard, until the listener stops', () => {
  const servers = new PageServers();
  const heard: number[] = [];
  const stop = servers.subscribe(() => heard.push(servers.now().length));
  servers.update([server('a')]);
  servers.update([server('a', ['Anna'])]);
  servers.update([]);
  stop();
  servers.update([server('b')]);
  assertEquals(heard, [1, 1, 0]);
});
