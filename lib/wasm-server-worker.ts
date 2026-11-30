/**
 * A hosted game's server, in a worker of EiN's process of its own (`wasm-server.ts`): started with
 * the server's glue and the network (`net.ts`) as URLs it imports, its wasm, the files it reads, its
 * command line, and the memory the service writes each player's frames into (a `Ring`), which the
 * server reads whenever it reads. It sends each frame the server sends for a player to the service,
 * and runs the server every `TICK_MS`. It imports nothing itself, so it runs as it is.
 */

/** Start the server: its glue and the network as URLs, its wasm, its files by their paths in its file system, its command line, and the `Ring` the players' frames come through. */
type StartServer = {
  type: 'start';
  glue: string;
  net: string;
  wasm: Uint8Array;
  files: { path: string; data: Uint8Array }[];
  args: string[];
  ring: SharedArrayBuffer;
};

/**
 * What the service tells the worker: to start, that the player at `ip` left, their link to the game
 * closed, and a file for the running server at `path` in its file system, written in place of any
 * there.
 */
export type ToWorker = StartServer | { type: 'left'; ip: number } | { type: 'write'; path: string; data: Uint8Array };

/**
 * What the worker tells the service: a framed datagram for the player at `ip`, a line the server
 * printed, who plays (`ein_status`'s JSON), that the server runs, or that it ended, with why when it
 * failed.
 */
export type FromWorker =
  | { type: 'send'; ip: number; framed: Uint8Array }
  | { type: 'log'; line: string }
  | { type: 'status'; status: string }
  | { type: 'started' }
  | { type: 'ended'; error?: string };

/** How often the server runs: it reads what came, and moves the game on when its frame is due. */
const TICK_MS = 5;

/** How often the worker says who plays. */
const STATUS_MS = 2000;

/** The server's exports. */
type ServerModule = {
  FS: { mkdirTree(path: string): void; writeFile(path: string, data: Uint8Array): void };
  HEAPU32: Uint32Array;
  stringToNewUTF8(text: string): number;
  UTF8ToString(at: number): string;
  _malloc(bytes: number): number;
  _ein_start(argc: number, argv: number): void;
  _ein_tick(): void;
  _ein_status(): number;
  _ein_left?(ip: number): void;
};

/** A datagram, which the worker hands from the ring to the network as it is. */
type Datagram = unknown;

/** What the worker takes of the network it is handed (`net.ts`), which it cannot name by its path: a blob's URL has nothing beside it. */
type Net = {
  Network: new (route: (ip: number) => ((framed: Uint8Array) => void) | undefined, pump?: () => void) => { deliver(ip: number, datagram: Datagram): void };
  Ring: new (shared: SharedArrayBuffer) => { read(each: (ip: number, datagram: Datagram) => void): void };
  addressNumber(address: string): number;
  SERVER_ADDRESS: string;
};

type Scope = { onmessage: ((event: MessageEvent<ToWorker>) => void) | null; postMessage(message: FromWorker, transfer?: Transferable[]): void };
const scope = globalThis as unknown as Scope;
const tell = (message: FromWorker, transfer: Transferable[] = []) => scope.postMessage(message, transfer);

let server: ServerModule | undefined;

/** The server ended: it quit, or `error` stopped it. The service ends the worker. */
function end(error?: unknown) {
  const exit = error as { name?: string; status?: number } | undefined;
  const failed = error !== undefined && !(exit?.name === 'ExitStatus' && exit.status === 0);
  tell({ type: 'ended', ...(failed ? { error: exit?.name === 'ExitStatus' ? `the server exited with status ${exit.status}` : String(error) } : {}) });
}

/** Write `data` at `path` in the server's file system, making its folder. */
function write(engine: ServerModule, path: string, data: Uint8Array) {
  const folder = path.slice(0, path.lastIndexOf('/'));
  if (folder) engine.FS.mkdirTree(folder);
  engine.FS.writeFile(path, data);
}

async function start({ glue, net, wasm, files, args, ring: shared }: StartServer) {
  const [{ default: create }, { Network, Ring, addressNumber, SERVER_ADDRESS }] = await Promise.all([
    import(glue) as Promise<{ default: (options: object) => Promise<ServerModule> }>,
    import(net) as Promise<Net>,
  ]);
  const own = addressNumber(SERVER_ADDRESS);
  const ring = new Ring(shared);
  const pump = () => ring.read((ip, datagram) => network.deliver(ip, datagram));
  // Every player's datagrams go back to them; none goes to the server's own address.
  const network = new Network((ip) => ip === own ? undefined : (framed) => tell({ type: 'send', ip, framed }, [framed.buffer as ArrayBuffer]), pump);
  const log = (line: string) => tell({ type: 'log', line });
  // The wasm is handed over, so the glue never looks for it: its own URL, a blob's, has nothing beside it.
  const instantiateWasm = (imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance) => void) => {
    WebAssembly.instantiate(wasm as Uint8Array<ArrayBuffer>, imports).then(({ instance }) => receive(instance), end);
    return {};
  };
  const engine = await create({ instantiateWasm, print: log, printErr: log, einNet: network });
  for (const { path, data } of files) write(engine, path, data);
  const argv = engine._malloc(args.length * 4);
  args.forEach((arg, i) => engine.HEAPU32[(argv >> 2) + i] = engine.stringToNewUTF8(arg));
  try {
    engine._ein_start(args.length, argv);
  } catch (error) {
    end(error);
    return;
  }
  server = engine;
  tell({ type: 'started' });

  const ticking = setInterval(() => {
    try {
      engine._ein_tick();
    } catch (error) {
      clearInterval(ticking);
      clearInterval(reporting);
      end(error);
    }
  }, TICK_MS);
  const reporting = setInterval(() => tell({ type: 'status', status: engine.UTF8ToString(engine._ein_status()) }), STATUS_MS);
}

scope.onmessage = ({ data: message }) => {
  if (message.type === 'start') start(message).catch(end);
  else if (message.type === 'left') server?._ein_left?.(message.ip);
  else if (message.type === 'write' && server) write(server, message.path, message.data);
};
