# Genre Map

Your Spotify top songs drawn as a living, draggable graph: each song links to its genres, and genres pull their songs together. Paper look, physics like Obsidian's graph view.

Live at https://bhar8at.github.io/music-taste/ (or run locally with `start.command` at http://127.0.0.1:8888/).

## How it works

- **Spotify**: your top 99 songs for 4 weeks, 6 months or 1 year. Spotify no longer gives out genres, so:
- **MusicBrainz**: genre tags for each artist, about one lookup a second. The first visit on a device takes a few minutes; after that it's cached in the browser.
- Song bubbles are bigger the higher they sit in your top list (Spotify ranks by plays but doesn't share counts).

## Using it

Drag nodes, scroll or pinch to zoom (song titles appear when zoomed in), hover to highlight connections, tap a genre to see its songs, tap the background to reset.

## Full listening history

Spotify's API only shows top lists and your last 50 plays. For everything, request your data at spotify.com/account/privacy ("Extended streaming history", up to 30 days; or "Account data", up to 5 days, covering the past year). When the email arrives, download the zip and use **Import history** on the page: you can pick the zip itself or the JSON files inside. It adds an **All time** view sized by real play counts (a play counts from 30 seconds). The data stays in your browser.

## Discover
Focus a genre and the card lists 10 popular songs in it that aren't already in your top lists. They're the songs that show up most across public Deezer playlists named after that genre (at most two per artist), each matched to Spotify for a direct link and cover. Results are cached for two weeks per genre.

## Per-song genres
Each song is looked up on MusicBrainz (about one a second, first time only), then ListenBrainz gives the genre tags people put on that song and on its album. Song tags count double; weak one-off tags are dropped. Songs with no tags of their own fall back to their artist's genres, and the song card says which source it used.

## Genre mixes
Type two or more genres in the find box, joined by "and", "+", "&" or commas (for example "rock and electronic"). Enter focuses all of them and lights up the songs tagged with every one, and the card lists those songs plus 10 popular songs from playlists that mix the genres.
