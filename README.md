# My Music Taste

A local dashboard of your Spotify listening: genres, moods, a genre map, taste shift, era, loyalty vs variety, a listening clock, liked-but-forgotten songs, and mainstream vs niche.

## Running it

1. Double-click `start.command`. (The first time, macOS may block it: right-click it, choose **Open**, then **Open** again.)
2. Your browser opens http://127.0.0.1:8888/. Click **Log in with Spotify**.
3. To stop, close the Terminal window.

Use `127.0.0.1`, not `localhost`: Spotify only accepts the IP form for local redirect URIs.

## Where the data comes from

- **Spotify**: top tracks and artists (up to 99 each, for 4 weeks / 6 months / a year), your last 50 plays, and your Liked Songs. Spotify no longer shares genres, popularity or play counts with personal apps.
- **MusicBrainz**: genre tags for each artist (free, no key). Limited to about one lookup per second, so the first run takes several minutes; results are cached in the browser.
- **Deezer**: fan counts per artist, used for "mainstream vs niche".
- **Last.fm** (optional): paste a free API key in Settings for mood tags, better genre coverage and listener counts.
- **Listening clock**: Spotify only shares your last 50 plays, so the page saves them each time you open it and the clock fills up over time.

## Files

- `index.html`, `style.css`, `app.js`: the page.
- `start.command`: starts a tiny local web server on port 8888.

## Spotify app setup (already done)

The app "My Music Taste" (Personal tier) is on your Spotify developer dashboard, with redirect URI `http://127.0.0.1:8888/`. Its Client ID is in `app.js`.
