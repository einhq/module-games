/**
 * `games-fetch` makes a game of each offer, also when two modules offer one by the same id: the
 * second is named after its module as well, or numbered when that name is taken too. What an offer
 * was fetched as is kept on the game, so it is not fetched twice, whatever the game is named since;
 * a game fetched before that was kept is known by its name. A game the module's own command fetches
 * is kept the same.
 */
import { assertEquals, assertRejects } from '@std/assert';
import { ADMIN_ACCESS, createTestContext } from '@ein/testing';
import type { GameAttrs } from '@games/api';

const testCtx = createTestContext({ modules: ['games'], boot: true });
const RELEASE = 'https://example.com/release.pak';
const DATA = new TextEncoder().encode('the first episode');

Deno.test({ name: 'games-fetch', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { vfs } = await testCtx.setup();
  const admin = await testCtx.server.createShellClient();
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', DATA)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const put = (path: string, text: string) => admin.execString(`cat > '${path}'`, { stdin: text });
  const offer = (id: string) => ({ id, title: id, about: 'Free to play.', download: DATA.length, url: RELEASE, sha256, keep: [{ to: 'data.pak' }] });
  /** A game module offering `offers`, whose list command answers the game it is asked for. */
  const module = async (name: string, offers: unknown[]) => {
    await admin.execString(`mkdir -p /etc/games.d/${name} /tmp/games`);
    await put(`/tmp/games/${name}.sh`, `#!bash\necho "[{\\"id\\":\\"\${1##*/}\\",\\"title\\":\\"${name}'s game\\",\\"state\\":\\"installed\\",\\"path\\":\\"$1\\"}]"\n`);
    await put(`/tmp/games/${name}-fetch.sh`, `#!bash\ngames-new ${name} "$1"\necho data > "/tmp/games/$1" && mv "/tmp/games/$1" "/archive/games/$1/data.pak"\n`);
    await admin.execString(`chmod +x /tmp/games/${name}.sh /tmp/games/${name}-fetch.sh`);
    await put(
      `/etc/games.d/${name}/games.json`,
      JSON.stringify({ title: name, route: `/${name}`, list: `/tmp/games/${name}.sh`, fetch: `/tmp/games/${name}-fetch.sh`, offers }),
    );
  };
  const fetchGame = async (name: string, id: string) => (await admin.execJson<{ path: string }>(`games-fetch ${name} ${id}`)).path;
  /** The mode and group of the file fetched into the game at `path`, and of the game. */
  const accessOf = async (path: string) =>
    (await Promise.all([`${path}/data.pak`, path].map((each) => vfs.get(ADMIN_ACCESS, each)))).map(({ props }) => [props.mode, props.gid]);
  const attrsOf = (path: string) => admin.execJson<GameAttrs>(`attrs '${path}'`);

  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => String(input instanceof Request ? input.url : input) === RELEASE ? Promise.resolve(new Response(DATA)) : realFetch(input, init);
  try {
    const { url: _url, sha256: _sha256, ...own } = offer('classic');
    await module('rover', [offer('demo'), own, { ...own, id: 'own' }]);
    await module('lander', [offer('demo'), offer('rover-demo')]);

    await t.step('two modules offering one id: the second game is named after its module too', async () => {
      assertEquals(await fetchGame('rover', 'demo'), '/archive/games/demo');
      assertEquals(await fetchGame('lander', 'demo'), '/archive/games/lander-demo');
      const { module, offer, name } = await attrsOf('/archive/games/lander-demo');
      assertEquals({ module, offer, name }, { module: 'lander', offer: 'demo', name: "lander's game" });
      assertEquals(await admin.execString("cat '/archive/games/lander-demo/data.pak'", { json: false }), 'the first episode');
    });

    await t.step("what is fetched takes the game's access, whichever command fetched it", async () => {
      await fetchGame('rover', 'own');
      for (const path of ['/archive/games/demo', '/archive/games/own']) {
        const [file, game] = await accessOf(path);
        assertEquals([file, game[0]], [game, 0o771]);
      }
    });

    await t.step('an offer is fetched once, whatever its game is named since', async () => {
      await assertRejects(() => fetchGame('lander', 'demo'), Error, 'there is a game lander-demo already, /archive/games/lander-demo');
      await admin.execString('mv /archive/games/demo /archive/games/first');
      await assertRejects(() => fetchGame('rover', 'demo'), Error, 'there is a game first already, /archive/games/first');
    });

    await t.step('a game fetched before its offer was kept on it is known by its name', async () => {
      await admin.execString('rm -r /archive/games/first && games-new rover demo');
      await assertRejects(() => fetchGame('rover', 'demo'), Error, 'there is a game demo already, /archive/games/demo');
    });

    await t.step("both names taken: the module's is numbered", async () => {
      await admin.execString('rm -r /archive/games/lander-demo && games-new rover lander-demo');
      assertEquals(await fetchGame('lander', 'demo'), '/archive/games/lander-demo (2)');
    });

    await t.step("a game the module's own command fetches keeps its offer", async () => {
      assertEquals(await fetchGame('rover', 'classic'), '/archive/games/classic');
      assertEquals((await attrsOf('/archive/games/classic')).offer, 'classic');
    });
  } finally {
    admin.close();
    globalThis.fetch = realFetch;
    await testCtx.teardown();
  }
});
