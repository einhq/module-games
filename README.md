# EiN Games

An [EiN](https://einhq.eu) module: the Games page under Browse, a card for each game the installed
game modules have, and what those modules share, so that each brings only its engine.

A game module drops in `etc/games.d/games.json`, which says how its games are listed and fetched,
where they are played, and which dropped files are its own, and beside it `etc/games.d/help.md`,
which the Games page's **How to add games** shows: how its games are put together to be dropped. Games gives it the rest: the page a
game is played on, saved games in the player's home, sound, keys and the mouse, and playing
together over one socket node per hosted game.

It is developed inside a checkout of EiN core, as `modules/games`.

A game's engine runs in a Web Worker of its module, never on the page: the page asks it for a frame
at each animation frame and paints what it answers. Games gives both ends: `@games/worker`
(`startWorkerGame`) starts the worker from the module's adapter and drives it as the page's
`RunningGame`, and `@games/engine` (`serveEngine`, with helpers for an engine built with
Emscripten) runs the engine in the worker. The engine reads the game's files from EiN as it asks,
with synchronous range requests, the pieces read kept in the browser's IndexedDB for its next
start, draws on an `OffscreenCanvas`, and mixes its sound for the page to
play. Everything goes by `postMessage`, without shared memory, and the engine has a platform layer
of its own rather than SDL, whose browser port needs the page's DOM. How to write one is on
[einhq.eu](https://einhq.eu/docs/develop/modules.html#offer-games).
