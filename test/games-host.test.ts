/**
 * A game module installed while a service of Games runs: `SHELL_SETUP` gives a line already running
 * the commands of a module set up since, one kept to a group too, and prints nothing of its own; the
 * folder that says the service runs a module's games is there only while it does; and `games-host`
 * says whether the games-relay service is stopped or runs without the module yet.
 */
import { assertEquals, assertStringIncludes } from '@std/assert';
import { createTestContext, PATIENCE_MS } from '@ein/testing';
import { SHELL_SETUP } from '@games/host';
import { moduleService, SERVICES } from '@games/servers';

const testCtx = createTestContext({ modules: ['games'], boot: true });

/** Wait until `done` says yes; fails the test with `what` after a while. */
async function until(what: string, done: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + PATIENCE_MS;
  while (!(await done())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const MULTIPLAYER = { transport: 'relay', modes: [{ value: 'coop', label: 'Together' }], maxPlayers: 4, defaultPlayers: 2 };
const GAMES = [{ id: 'one', title: 'Blocks One', state: 'installed', path: '/archive/games/one', maps: ['start'], hostable: true }];

Deno.test({ name: 'games-host for a module installed since', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  await testCtx.setup();
  const admin = await testCtx.server.createShellClient();
  const put = (path: string, text: string) => admin.execString(`cat > ${path}`, { stdin: text });

  /** A game module `name` in the modules' folder, not set up yet; `before` is run by its list command first. */
  const place = async (name: string, before = '') => {
    const at = `/usr/modules/${name}`;
    await admin.execString(`mkdir -p ${at}/bin ${at}/etc/games.d`);
    await put(`${at}/mod.json`, JSON.stringify({ name, version: '1.0.0', description: name }));
    await put(`${at}/etc/games.d/games.json`, JSON.stringify({ title: name, route: `/${name}`, list: `${name}-games`, multiplayer: MULTIPLAYER }));
    await put(`${at}/bin/${name}-games`, `#!bash\n${before}\necho '${JSON.stringify(GAMES)}'\n`);
    await admin.execString(`chmod +x ${at}/bin/${name}-games`);
  };

  /** Whether the service says it runs the games of `module`. */
  const there = async (module: string) => (await admin.exec(`[ -d ${moduleService(module)} ]`)).success;

  try {
    await t.step('a line that runs already finds the commands of a module set up since', async () => {
      await place('blocks');
      const said = await admin.execString(`mod setup blocks >/dev/null; blocks-games 2>/dev/null; echo "alone $?"; (${SHELL_SETUP}blocks-games)`, { json: false });
      assertEquals(said.trim().split('\n'), ['alone 127', JSON.stringify(GAMES)]);
    });

    await t.step('and of one kept to a group', async () => {
      await admin.execString('group-create players');
      await place('tiles');
      const said = await admin.execString(
        `mod groups tiles players >/dev/null; mod setup tiles >/dev/null; tiles-games 2>/dev/null; echo "alone $?"; (${SHELL_SETUP}tiles-games)`,
        { json: false },
      );
      assertEquals(said.trim().split('\n'), ['alone 127', JSON.stringify(GAMES)]);
    });

    await t.step('a service that stops no longer says it runs its modules, and one that starts says so of none it has not taken up', async () => {
      // A module whose list fails for the service alone, which so never runs its games.
      await place('cards', '[ "$SERVICE_NAME" = games-relay ] && exit 1');
      await admin.execString('mod setup cards');
      await admin.execString('service stop games-relay');
      await admin.execString(`mkdir -p ${SERVICES}/cards`);
      await admin.execString('service start games-relay');
      await until('the service to run blocks', () => there('blocks'));
      await until('the folder left of cards to go', async () => !(await there('cards')));
    });

    await t.step('games-host tells a member whether the service is stopped or runs without the module', async () => {
      await admin.execString('user-create anna && user-passwd anna --new-password secret-anna');
      const anna = await testCtx.server.createShellClient({ username: 'anna', password: 'secret-anna' });
      const refused = async (module: string) => (await anna.exec(`games-host ${module} one`)).error ?? '';
      try {
        assertStringIncludes(await refused('cards'), "the games-relay service does not run cards's games yet");
        await admin.execString('service stop games-relay');
        for (const module of ['blocks', 'cards']) assertStringIncludes(await refused(module), 'the games-relay service is not running');
      } finally {
        anna.close();
      }
    });
  } finally {
    admin.close();
    await testCtx.teardown();
  }
});
