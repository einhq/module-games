import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GameEntry } from '../lib/api.ts';
import type { GameAdapter, Kept, KeptFiles, RunningGame, Written } from './adapter.ts';
import { keeper, loadKept, savesFolder } from './saves.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The player's files of a game by their names, `written` put in: a slot's folder replaced whole, the other files one by one. */
export function withWritten(files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>, { files: written, folder }: Written): Map<string, Uint8Array<ArrayBuffer>> {
  const next = new Map(folder ? [...files].filter(([name]) => !name.startsWith(`${folder}/`)) : files);
  for (const { name, data } of written) next.set(name, data);
  return next;
}

/** `files`, read or not, as the keys drawing and the touch controls are given them. */
export function keptFiles(files: ReadonlyMap<string, Uint8Array<ArrayBuffer>> | undefined, write: KeptFiles['write']): KeptFiles {
  return {
    read: files !== undefined,
    file: (name) => files === undefined ? undefined : files.get(name) ?? null,
    text(name) {
      const data = files === undefined ? undefined : files.get(name) ?? null;
      return data ? decoder.decode(data) : data;
    },
    write,
  };
}

/**
 * The player's kept files of `game` on its page (`adapter.kept`), the same ones the game starts
 * with: read from their saves folder as the page shows the game and again as the game starts
 * (`load`), and changed as the game writes them (`onKeep`) and as the page writes one (`write`),
 * both written one after the other to the folder. A file the page writes is handed to the game
 * running (`RunningGame.changed`). Without an account, or for a module that keeps nothing, there is
 * no folder: the files start as none, and what is written lasts as long as the page.
 */
export function useKept<G extends GameEntry>(
  adapter: GameAdapter<G>,
  game: G | undefined,
  username: string | undefined,
  running: () => RunningGame | null,
  onError: (error: unknown) => void,
): { files: KeptFiles; load(): Promise<Kept[]>; onKeep(written: Written): void } {
  const installed = game?.state === 'installed' ? game.id : undefined;
  const folder = username && adapter.kept && installed ? savesFolder(username, adapter.module, game?.saves ?? installed) : undefined;
  const key = `${adapter.module}/${installed ?? ''}/${folder ?? ''}`;
  const [state, setState] = useState<{ key: string; files: Map<string, Uint8Array<ArrayBuffer>> }>();
  const errors = useRef(onError);
  errors.current = onError;
  const keep = useMemo(() => folder && adapter.kept ? keeper(folder, adapter.kept, (error) => errors.current(error)) : undefined, [folder, adapter.kept]);

  useEffect(() => {
    if (!installed) return;
    if (!folder || !adapter.kept) return setState({ key, files: new Map() });
    let current = true;
    loadKept(folder, adapter.kept)
      .then((kept) => current && setState({ key, files: new Map(kept.map((file) => [file.name, file.data])) }))
      .catch((error) => current && (setState({ key, files: new Map() }), errors.current(error)));
    return () => {
      current = false;
    };
  }, [key, folder, installed, adapter.kept]);

  const heard = useCallback((written: Written) => {
    setState((now) => now?.key === key ? { key, files: withWritten(now.files, written) } : now);
    keep?.(written);
  }, [key, keep]);
  const write = useCallback((name: string, data: Uint8Array<ArrayBuffer> | string) => {
    const file = { name, data: typeof data === 'string' ? encoder.encode(data) : data };
    heard({ files: [file] });
    running()?.changed?.(file);
  }, [heard, running]);
  const files = useMemo(() => keptFiles(state?.key === key ? state.files : undefined, write), [state, key, write]);
  // What the game starts with: the folder's files as they are now, which another page may have
  // written since; without a folder, what this page has.
  const now = useRef<Map<string, Uint8Array<ArrayBuffer>>>(undefined);
  now.current = state?.key === key ? state.files : undefined;
  const load = useCallback(async (): Promise<Kept[]> => {
    if (!folder || !adapter.kept) return [...now.current ?? []].map(([name, data]) => ({ name, data }));
    const kept = await loadKept(folder, adapter.kept);
    setState({ key, files: new Map(kept.map((file) => [file.name, file.data])) });
    return kept;
  }, [folder, adapter.kept, key]);
  return { files, load, onKeep: heard };
}
