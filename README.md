# Genre Map

Your Spotify top songs drawn as a living, draggable graph: each song links to its genres, and genres pull their songs together. Paper look, physics like Obsidian's graph view.

Live at https://bhar8at.github.io/music-taste/ (or run locally with `start.command` at http://127.0.0.1:8888/).

## How it works

- **Spotify**: your top 99 songs for 4 weeks, 6 months or 1 year. Spotify no longer gives out genres, so:
- **MusicBrainz**: genre tags for each artist, about one lookup a second. The first visit on a device takes a few minutes; after that it's cached in the browser.
- Song bubbles are bigger the higher they sit in your top list (Spotify ranks by plays but doesn't share counts).

## Using it

Drag nodes, scroll or pinch to zoom (song titles appear when zoomed in), hover to highlight connections, tap a genre to see its songs, tap the background to reset.
