/** The player's files as an engine's worker hands them to the page: which changed, and their names. */

/**
 * The bytes last handed over of each of the player's files, by its path in the engine's file
 * system, so a file the game writes again unchanged, as an engine writing its settings each time a
 * menu closes does, is not handed over again.
 */
export class ChangedFiles {
  readonly #handed = new Map<string, Uint8Array>();

  /** `data` is what the page already has at `path`: a kept file the game was started with. */
  seen(path: string, data: Uint8Array): void {
    this.#handed.set(path, data);
  }

  /** Whether `data` differs from what was last handed over at `path`; it is counted as handed over. */
  changed(path: string, data: Uint8Array): boolean {
    const before = this.#handed.get(path);
    this.#handed.set(path, data);
    return !before || before.length !== data.length || before.some((byte, i) => byte !== data[i]);
  }
}

/**
 * A path as a game names a file it wrote (`./id1/s0.sav`, `/home/baseq3/q3config.cfg`), without its
 * leading `./` or `/` and its first `skip` folders: its name among the player's kept files (`s0.sav`,
 * `q3config.cfg` with `skip` 2).
 */
export function keptPath(path: string, skip = 0): string {
  const parts = path.replace(/^(\.?\/)+/, '').split('/').filter((part) => part !== '' && part !== '.');
  return parts.slice(Math.min(skip, parts.length - 1)).join('/');
}
