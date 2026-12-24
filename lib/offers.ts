/**
 * The free games a game module offers (its drop-in's `offers`), for its list command to answer
 * beside the games it has: each that is not there yet, a game among the module's own games
 * (`fetchedGame`), what is no game (`data`) by its first kept path in the module's data folder.
 */
import type { Command } from '@ein/client';
import { dataFolder, type GameEntry } from './api.ts';
import { readModule } from './catalog.ts';
import { type GameNode, gameNodes } from './nodes.ts';

/** A game offered, as a list command answers it. */
type OfferedEntry = Pick<GameEntry, 'id' | 'title' | 'family' | 'genre'> & { state: 'offered'; about: string; download: number };

/**
 * The game among `games`, a module's own, that its offer `id` was fetched as, whatever it is named
 * now, or else the one by the offer's name: a game fetched without the attribute `offer` kept on it, and
 * any other by that name, since a module lists one game by an id, installed or offered.
 */
export const fetchedGame = (games: readonly GameNode[], id: string): GameNode | undefined =>
  games.find((game) => game.attrs.offer === id) ?? games.find((game) => game.name === id);

/** The games the module `name` offers that are not there yet, as offered entries; none when its drop-in cannot be read. */
export async function offeredGames(cmd: Command, name: string): Promise<OfferedEntry[]> {
  const module = await readModule(cmd, name);
  if (typeof module === 'string') return [];
  const games = await gameNodes(cmd, name);
  const offered: OfferedEntry[] = [];
  for (const offer of module.offers ?? []) {
    const there = offer.data ? await cmd.sys.vfs.exists(cmd.access, `${dataFolder(name)}/${offer.keep[0].to}`) : fetchedGame(games, offer.id) !== undefined;
    if (!there) {
      offered.push({
        id: offer.id,
        title: offer.title,
        state: 'offered',
        about: offer.about,
        download: offer.download,
        ...offer.family ? { family: offer.family } : {},
        ...offer.genre ? { genre: offer.genre } : {},
      });
    }
  }
  return offered;
}
