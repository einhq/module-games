# EiN Games

An [EiN](https://einhq.eu) module: the Games page under Browse, a card for each game the installed
game modules have, and what those modules share, so that each brings only its engine.

A game module drops in `etc/games.d/games.json`, which says how its games are listed and fetched,
where they are played, and which dropped files are its own. Games gives it the rest: the page a
game is played on, saved games in the player's home, sound, keys and the mouse, and playing
together over one socket node per hosted game.

It is developed inside a checkout of EiN core, as `modules/games`.
