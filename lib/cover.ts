/**
 * A game's cover as a file: `coverPhoto` beneath the game, in its folder or under its file, as an
 * album's or a person's cover is the `coverPhoto` beneath them. A game module names it as the game's
 * `cover` and `coverPath`: the Games page reads it by its address, which the browser caches, and a
 * picture taken on the game's page takes its place.
 */
import { type Command, COVER_LINK_NAME } from '@ein/client';

/** Where the cover of the game at `path` is. */
export const coverPathOf = (path: string): string => `${path}/${COVER_LINK_NAME}`;

/** A picture as a file's bytes, and its media type: `image/png`. */
export type Picture = { bytes: Uint8Array; mimetype: string };

/**
 * The cover of the installed game at `path`, as its entry's `cover` names it: the one there, else
 * the picture `make` decodes from the game, written there first, so the game's files are read for
 * it once. Undefined when there is none and `make` gives none, or when it may not be written there.
 */
export async function keepCover(cmd: Command, path: string, make: () => Promise<Picture | undefined>): Promise<string | undefined> {
  const vfs = cmd.sys.vfs;
  const cover = coverPathOf(path);
  if (await vfs.stat(cmd.access, cover).then(() => true, () => false)) return cover;
  const picture = await make().catch(() => undefined);
  if (!picture) return undefined;
  try {
    await vfs.ensure(cmd.access, 'file', path, COVER_LINK_NAME, { attrs: { mimetype: picture.mimetype } });
  } catch {
    return undefined;
  }
  try {
    const handle = await vfs.open(cmd.access, cover, { mode: 'w' });
    try {
      await handle.write(picture.bytes);
    } finally {
      await handle.close();
    }
    return cover;
  } catch {
    // An empty file would stand for the cover from then on.
    await vfs.unlink(cmd.access, cover, path).catch(() => {});
    return undefined;
  }
}
