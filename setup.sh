# Run by EiN at each setup of the module, as it is installed, updated and at every start: keeps the
# games in /archive/games out of the library's views and the media work but their renditions, as
# their pictures are no photos of the household's while a game's card still draws its cover's, and
# makes the folder in /var/lib/games where the hosted games and what the game modules keep that is
# no game go.
attrs -J 'unlisted=true' /archive/games
attrs -J 'processing=["renditions"]' /archive/games
mkdir -p /var/lib/games
