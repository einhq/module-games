/**
 * The pieces of lazily read files (`lazyFile`) kept in this browser, in IndexedDB, so a game's
 * next start reads from here what it read before and fetches from EiN only what is new. A file is
 * known by its URL and size, and its pieces by their size and number: a file of another size, or
 * read in other pieces, drops what was kept of it. Nothing here throws: a browser that keeps
 * nothing, or a full store, leaves the pieces to be fetched as they are without it.
 */

/** A kept piece: its file, its size in bytes, its number in the file, and its bytes. */
type Piece = { url: string; size: number; chunk: number; index: number; bytes: Uint8Array<ArrayBuffer> };

const NAME = 'games-lazy-files';
const STORE = 'pieces';

const done = (request: IDBRequest | IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    if ('oncomplete' in request) {
      request.oncomplete = () => resolve();
      request.onerror = () => reject(request.error);
      request.onabort = () => reject(request.error);
    } else {
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    }
  });

/** The store of kept pieces, open; `open` answers none where the browser keeps nothing. */
export class KeptPieces {
  private constructor(private readonly db: IDBDatabase) {}

  static async open(): Promise<KeptPieces | undefined> {
    try {
      const request = indexedDB.open(NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: ['url', 'size', 'chunk', 'index'] });
      await done(request);
      return new KeptPieces(request.result);
    } catch {
      return undefined;
    }
  }

  /** The pieces kept of the file at `url`, `size` bytes, read in pieces of `chunk` bytes, by number; those kept of it at another size or in other pieces are dropped. */
  async load(url: string, size: number, chunk: number): Promise<Map<number, Uint8Array>> {
    const pieces = new Map<number, Uint8Array>();
    try {
      const transaction = this.db.transaction(STORE, 'readwrite');
      const store = transaction.objectStore(STORE);
      const cursor = store.openCursor(IDBKeyRange.bound([url], [url, []]));
      cursor.onsuccess = () => {
        const at = cursor.result;
        if (!at) return;
        const piece = at.value as Piece;
        if (piece.size === size && piece.chunk === chunk) pieces.set(piece.index, piece.bytes);
        else at.delete();
        at.continue();
      };
      await done(transaction);
    } catch {
      pieces.clear();
    }
    return pieces;
  }

  /** Keep a piece fetched; written as the browser gets to it, the game going on meanwhile. */
  keep(url: string, size: number, chunk: number, index: number, bytes: Uint8Array): void {
    try {
      this.db.transaction(STORE, 'readwrite').objectStore(STORE).put({ url, size, chunk, index, bytes: bytes.slice() } satisfies Piece);
    } catch {
      // Kept or not, the piece is the game's now.
    }
  }
}

/** The size of the file at `url`, from a request of its first byte; none when EiN does not say. */
export async function sizeOf(url: string): Promise<number | undefined> {
  try {
    const response = await fetch(url, { headers: { Range: 'bytes=0-0' } });
    const size = response.status === 206 ? Number(/\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '')?.[1]) : Number(response.headers.get('Content-Length'));
    await response.body?.cancel();
    return Number.isFinite(size) && size > 0 ? size : undefined;
  } catch {
    return undefined;
  }
}
