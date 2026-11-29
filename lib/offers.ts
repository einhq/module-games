/**
 * The free games a game module offers (its drop-in's `offers`), for its list command to answer
 * beside the games it has: each that is not there yet, by its first kept path in the module's folder.
 */
import type { Command } from '@ein/client';
import type { GameEntry } from './api.ts';
import { readModule } from './catalog.ts';

/** A game offered, as a list command answers it. */
type OfferedEntry = Pick<GameEntry, 'id' | 'title' | 'family'> & { state: 'offered'; about: string; download: number };

/** The games the module `name` offers that are not in its folder yet, as offered entries; none when its drop-in cannot be read. */
export async function offeredGames(cmd: Command, name: string): Promise<OfferedEntry[]> {
  const module = await readModule(cmd, name);
  if (typeof module === 'string') return [];
  const offered: OfferedEntry[] = [];
  for (const offer of module.offers ?? []) {
    if (!await cmd.sys.vfs.exists(cmd.access, `${module.folder}/${offer.keep[0].to}`)) {
      offered.push({ id: offer.id, title: offer.title, state: 'offered', about: offer.about, download: offer.download, ...offer.family ? { family: offer.family } : {} });
    }
  }
  return offered;
}
