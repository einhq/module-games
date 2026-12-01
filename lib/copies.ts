/**
 * Copies of games: what a game's files are, as their SHA-256s, which EiN keeps of every file it
 * writes, so a game uploaded again is known as the one already here whatever it is called.
 */

import type { Command } from '@ein/client';
import { GAME_TYPE } from './api.ts';

/** A game's picture, which is no part of what the game is. */
const COVER = 'coverPhoto';

/** The SHA-256 of `text`, in hexadecimal. */
async function sha256Of(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The files below the folder `path` other than hidden ones (a game's `.servers`) and its picture, by
 * their paths in it, each with its SHA-256; undefined when one has none, as a file still being written.
 */
async function filesIn(cmd: Command, path: string, prefix = ''): Promise<[string, string][] | undefined> {
  const found: [string, string][] = [];
  for (const child of await cmd.sys.vfs.children(cmd.access, prefix ? `${path}/${prefix}` : path, { follow: false })) {
    if (child.name.startsWith('.') || (!prefix && child.name === COVER)) continue;
    const name = prefix ? `${prefix}/${child.name}` : child.name;
    if (child.node.type === 'directory') {
      const below = await filesIn(cmd, path, name);
      if (!below) return undefined;
      found.push(...below);
    } else if (child.node.type === 'file') {
      const sha256 = (child.node.attrs as { sha256?: string | null }).sha256;
      if (!sha256) return undefined;
      found.push([name, sha256]);
    }
  }
  return found;
}

/**
 * What the game at `path` is: one that is a single file (a ROM, a WAD) by that file's SHA-256,
 * whatever it is called; one of more files by one over their paths and SHA-256s, so two are the same
 * game only when they hold the same files. Undefined for one that cannot be told: a file without its
 * SHA-256 yet, an empty game, or nothing there.
 */
export async function fingerprintOf(cmd: Command, path: string): Promise<string | undefined> {
  const node = await cmd.sys.vfs.get(cmd.access, path).catch(() => undefined);
  if (node?.type === 'file') {
    const sha256 = (node.attrs as { sha256?: string | null }).sha256;
    return sha256 ? `file:${sha256}` : undefined;
  }
  if (node?.type !== GAME_TYPE && node?.type !== 'directory') return undefined;
  const files = await filesIn(cmd, path);
  if (!files || files.length === 0) return undefined;
  if (files.length === 1) return `file:${files[0][1]}`;
  files.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return `folder:${await sha256Of(files.map(([name, sha256]) => `${name}\t${sha256}`).join('\n'))}`;
}
