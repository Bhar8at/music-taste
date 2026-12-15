"use strict";
{
// ============================================================
// Genre Map: your Spotify top songs as a force-directed graph,
// linked to genre hubs (genres from MusicBrainz tags).
// ============================================================

const CLIENT_ID = "c47190b153684f78985cc3ea9cae1806";
const REDIRECT_URI = location.origin + location.pathname.replace(/index\.html$/, "");
const SCOPES = "user-top-read";
const RANGES = ["short_term", "medium_term", "long_term"];
// Muted "ink" colours for the biggest genres; everything else is pencil grey.
const INKS = ["#1ed760", "#509bf5", "#f573a0", "#ffc862", "#af8cff", "#2dd4bf", "#ff8a4c"];
const PENCIL = "#5e5e5e";

const $ = id => document.getElementById(id);
const store = localStorage;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const jget = (k, d) => { try { return JSON.parse(store.getItem(k)) ?? d; } catch { return d; } };
const jset = (k, v) => { try { store.setItem(k, JSON.stringify(v)); } catch {} };

// ---------------- Auth (PKCE) ----------------
function randomString(len) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  return Array.from(crypto.getRandomValues(new Uint8Array(len)), v => chars[v % chars.length]).join("");
}
async function challengeFor(v) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
  return btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function login() {
  const verifier = randomString(64), state = randomString(16);
  store.setItem("pkce_verifier", verifier);
  store.setItem("pkce_state", state);
  location.href = "https://accounts.spotify.com/authorize?" + new URLSearchParams({
    client_id: CLIENT_ID, response_type: "code", redirect_uri: REDIRECT_URI, scope: SCOPES,
    code_challenge_method: "S256", code_challenge: await challengeFor(verifier), state,
  });
}
async function tokenRequest(body) {
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, ...body }),
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.error_description || d.error || "Token request failed");
  store.setItem("access_token", d.access_token);
  if (d.refresh_token) store.setItem("refresh_token", d.refresh_token);
  store.setItem("expires_at", Date.now() + d.expires_in * 1000 - 60000);
}
async function handleRedirect() {
  const q = new URLSearchParams(location.search);
  if (!q.has("code") && !q.has("error")) return;
  history.replaceState({}, "", REDIRECT_URI);
  if (q.get("error")) throw new Error("Spotify login was cancelled: " + q.get("error"));
  if (q.get("state") !== store.getItem("pkce_state")) throw new Error("Login state did not match. Please try again.");
  await tokenRequest({ grant_type: "authorization_code", code: q.get("code"), redirect_uri: REDIRECT_URI, code_verifier: store.getItem("pkce_verifier") });
}
async function token() {
  if (Date.now() > Number(store.getItem("expires_at") || 0)) {
    await tokenRequest({ grant_type: "refresh_token", refresh_token: store.getItem("refresh_token") });
  }
  return store.getItem("access_token");
}
function logout() {
  ["access_token", "refresh_token", "expires_at", "granted_scopes"].forEach(k => store.removeItem(k));
  location.reload();
}

// ---------------- Spotify ----------------
async function sp(path) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch("https://api.spotify.com/v1" + path, { headers: { Authorization: "Bearer " + await token() } });
    if (res.status === 429) { await sleep((Number(res.headers.get("Retry-After")) || 2) * 1000); continue; }
    if (res.status === 401) { store.removeItem("expires_at"); continue; }
    if (!res.ok) throw new Error(`Spotify error ${res.status}`);
    return res.json();
  }
  throw new Error("Spotify kept refusing requests. Try again in a minute.");
}
async function topTracks(range) {
  const a = await sp(`/me/top/tracks?limit=50&offset=0&time_range=${range}`);
  if (a.total <= 50) return a.items;
  const b = await sp(`/me/top/tracks?limit=50&offset=49&time_range=${range}`);
  return a.items.concat(b.items.slice(1));
}

// ---------------- Genres (MusicBrainz tags) ----------------
const NOT_GENRE = new Set(["seen live", "british", "english", "american", "usa", "uk", "united kingdom", "united states", "canadian", "australian", "irish", "scottish", "french", "german", "swedish", "korean", "japanese", "indian", "nigerian", "south african", "jamaican", "brazilian", "spanish", "italian", "dutch", "norwegian", "london", "new york", "los angeles", "atlanta", "toronto", "female vocalists", "male vocalists", "female vocalist", "male vocalist", "female", "male", "singer-songwriter", "singer", "songwriter", "rapper", "producer", "dj", "composer", "favorites", "favourite", "favorite", "favourites", "awesome", "beautiful", "cool", "good", "love", "spotify", "musician", "band", "duo", "group", "vocalist", "instrumental", "remix", "cover", "covers", "live", "actor", "actress", "tiktok", "viral", "youtube", "best", "top 100", "top 10", "top 5", "sxsw", "chill", "sad", "happy", "party", "summer"]);
const normTag = t => t.toLowerCase().trim().replace(/\s+/g, " ").replace(/^hip-hop$/, "hip hop");
const isGenre = t => !NOT_GENRE.has(t) && !/^\d/.test(t) && !/\d0s$/.test(t) && t.length > 1 && t.length < 32;

async function mbLookup(name) {
  const url = "https://musicbrainz.org/ws/2/artist/?fmt=json&limit=5&query=" + encodeURIComponent(`artist:"${name.replace(/"/g, "")}"`);
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try { res = await fetch(url); } catch { await sleep(2000); continue; }
    if (res.status === 503 || res.status === 429) { await sleep(2500); continue; }
    if (!res.ok) return [];
    const d = await res.json(), lc = name.toLowerCase();
    const c = (d.artists || []).filter(a => a.score >= 80);
    const best = c.find(a => a.name.toLowerCase() === lc && (a.tags || []).length) || c.find(a => a.name.toLowerCase() === lc) || c[0];
    return (best?.tags || []).filter(t => t.count > 0).sort((a, b) => b.count - a.count).map(t => normTag(t.name));
  }
  return [];
}
const genresOf = (id, n = 3) => {
  const out = [];
  for (const t of (S.tags[id] || [])) if (isGenre(t) && !out.includes(t)) out.push(t);
  return out.slice(0, n);
};
// Genres for one song: its own MusicBrainz/ListenBrainz tags (song + its album) when it has any,
// otherwise the artist's tags as a fallback.
const songGenres = (t, n = 3) => {
  const own = S.songTags[t.id];
  if (own && own.g.length) return own.g.slice(0, n);
  return genresOf(t.artists[0].id, n);
};
const genreSource = t => (S.songTags[t.id]?.g.length ? S.songTags[t.id].src : "artist");

// ---------------- State & loading ----------------
const S = { top: {}, tags: jget("mb_tags", {}), songTags: jget("song_tags3", {}), range: "medium_term", focus: null };

function progress(frac, text) {
  $("progress").hidden = frac === null;
  if (frac !== null) { $("progBar").style.width = Math.round(frac * 100) + "%"; $("progText").textContent = text; }
}

async function loadAll() {
  progress(0.05, "Loading your top songs…");
  await Promise.all(RANGES.map(r => topTracks(r).then(v => S.top[r] = v)));
  draw();
  // Current view first, so its graph fills in soonest.
  const order = [S.range, ...RANGES.filter(x => x !== S.range), "history"];
  await enrich(order.flatMap(r => (S.top[r] || []).map(t => t.artists[0])));
  await enrichSongs(order.flatMap(r => S.top[r] || []));
}

// Look up genres for artists we haven't seen, one at a time (MusicBrainz allows about 1 request a second).
let enrichQueue = [], enriching = false;
async function enrich(artists) {
  const seen = new Set(enrichQueue.map(a => a.id));
  for (const a of artists) if (!(a.id in S.tags) && !seen.has(a.id)) { enrichQueue.push(a); seen.add(a.id); }
  if (enriching) return;
  enriching = true;
  let done = 0;
  while (enrichQueue.length) {
    const a = enrichQueue.shift();
    const [tags] = await Promise.all([mbLookup(a.name), sleep(1100)]);
    S.tags[a.id] = tags; done++;
    progress(done / (done + enrichQueue.length), `Finding genres: ${done} of ${done + enrichQueue.length} artists (first time only)`);
    if (done % 10 === 0 || !enrichQueue.length) { jset("mb_tags", S.tags); draw(); }
  }
  enriching = false;
  progress(null);
}

// ---------------- Per-song genres ----------------
// 1) Find the song on MusicBrainz (about 1 request a second), preferring the recording on the same album as on Spotify.
// 2) Ask ListenBrainz for that recording's tags, in batches. It returns tags on the song itself and on its album,
//    and marks which tags are real genres. Song tags count double; album tags fill in where songs have few.
const cleanTitle = n => String(n).replace(/\s+-\s+.*$/, "").replace(/\s*[\(\[](feat|ft|with|remaster|live|from|bonus|deluxe|explicit|radio|single|album|mono|stereo|\d{4})[^\)\]]*[\)\]]/gi, "").trim();
async function mbRecording(t) {
  const name = cleanTitle(t.name), artist = t.artists[0].name, album = t.album?.name ? norm(t.album.name) : null;
  const q = `recording:"${name.replace(/["\\]/g, "")}" AND artist:"${artist.replace(/["\\]/g, "")}"`;
  for (let attempt = 0; attempt < 3; attempt++) {
    let res;
    try { res = await fetch("https://musicbrainz.org/ws/2/recording/?fmt=json&limit=15&query=" + encodeURIComponent(q)); } catch { await sleep(2000); continue; }
    if (res.status === 503 || res.status === 429) { await sleep(2500); continue; }
    if (!res.ok) return null;
    const c = ((await res.json()).recordings || []).filter(r => r.score >= 85 && !r.video && norm(r.title) === norm(name));
    const rels = r => r.releases || [];
    const best = (album && c.find(r => rels(r).some(x => norm(x.title) === album)))
      || c.find(r => rels(r).some(x => x["release-group"]?.["primary-type"] === "Album" && !(x["release-group"]["secondary-types"] || []).length))
      || c[0];
    return best ? best.id : null;
  }
  return null;
}
async function lbTags(mbids) {
  try {
    const res = await fetch("https://api.listenbrainz.org/1/metadata/recording/?" + new URLSearchParams({ recording_mbids: mbids.join(","), inc: "tag" }));
    return res.ok ? await res.json() : {};
  } catch { return {}; }
}
function pickSongGenres(tag) {
  const score = {};
  const add = (list, w) => (list || []).forEach(x => { if (!x.genre_mbid || x.count < 1) return; const g = normTag(x.tag); if (isGenre(g)) score[g] = (score[g] || 0) + x.count * w; });
  add(tag?.recording, 2);
  const songOnly = Object.keys(score).length;
  add(tag?.release_group, 1);
  const ranked = Object.keys(score).sort((a, b) => score[b] - score[a]);
  // Drop one-off tags: keep those at least a third as strong as the top tag (one-count tags only when nothing stronger exists).
  const top = score[ranked[0]] || 0;
  const g = ranked.filter(x => score[x] >= Math.max(1, top / 3)).slice(0, 6);
  return { g, src: songOnly ? "song" : g.length ? "album" : "none" };
}
let songQueue = [], songBusy = false;
async function enrichSongs(tracks) {
  const seen = new Set(songQueue.map(t => t.id));
  for (const t of tracks) if (!(t.id in S.songTags) && !t.id.startsWith("h:") && !seen.has(t.id)) { songQueue.push(t); seen.add(t.id); }
  if (songBusy) return;
  songBusy = true;
  let done = 0, pending = [];
  const flush = async () => {
    if (!pending.length) return;
    const meta = await lbTags(pending.map(p => p.mbid));
    for (const p of pending) S.songTags[p.id] = pickSongGenres(meta[p.mbid]?.tag);
    pending = [];
    jset("song_tags3", S.songTags); draw();
  };
  while (songQueue.length) {
    const t = songQueue.shift();
    const [mbid] = await Promise.all([mbRecording(t), sleep(1600)]); // slower than 1/s: MusicBrainz 503s a lot at exactly 1/s
    if (mbid) pending.push({ id: t.id, mbid }); else S.songTags[t.id] = { g: [], src: "none" };
    done++;
    progress(done / (done + songQueue.length), `Tagging songs one by one: ${done} of ${done + songQueue.length} (first time only)`);
    if (pending.length >= 10 || !songQueue.length) await flush();
  }
  await flush();
  songBusy = false;
  progress(null);
}

// ---------------- Full listening history (Spotify data export) ----------------
// Works with both "Extended streaming history" (Streaming_History_Audio_*.json) and
// the yearly account data (StreamingHistory_music_*.json). A play counts from 30 seconds, like Spotify's own stream count.
async function readHistoryFiles(files) {
  const jsons = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      const zip = await JSZip.loadAsync(f);
      for (const [path, entry] of Object.entries(zip.files))
        if (/Streaming_?History.*\.json$/i.test(path) && !/video/i.test(path)) jsons.push(await entry.async("string"));
    } else jsons.push(await f.text());
  }
  const agg = new Map();
  let plays = 0, from = null, to = null;
  for (const text of jsons) {
    let rows; try { rows = JSON.parse(text); } catch { continue; }
    if (!Array.isArray(rows)) continue;
    for (const r of rows) {
      const name = r.master_metadata_track_name ?? r.trackName, artist = r.master_metadata_album_artist_name ?? r.artistName;
      const ms = r.ms_played ?? r.msPlayed ?? 0, when = r.ts ?? r.endTime;
      if (!name || !artist || ms < 30000) continue;
      const uri = r.spotify_track_uri || "";
      const key = uri || (artist + "|" + name).toLowerCase();
      const e = agg.get(key) || { uri, name, artist, plays: 0, ms: 0 };
      e.plays++; e.ms += ms; agg.set(key, e); plays++;
      if (when) { if (!from || when < from) from = when; if (!to || when > to) to = when; }
    }
  }
  if (!agg.size) throw new Error("No song plays found. Pick the JSON files (or the zip) from your Spotify data export.");
  const all = [...agg.values()].sort((a, b) => b.plays - a.plays);
  const keep = all.slice(0, 400).map(e => ({ u: e.uri, n: e.name, a: e.artist, p: e.plays, m: e.ms }));
  jset("history_tracks", keep);
  jset("history_meta", { plays, songs: all.length, from, to });
  return keep;
}
function historyToTracks(keep) {
  return (keep || []).map(e => {
    const tid = e.u.startsWith("spotify:track:") ? e.u.split(":")[2] : null;
    return {
      id: tid || "h:" + (e.a + "|" + e.n).toLowerCase(), name: e.n, plays: e.p, minutes: Math.round(e.m / 60000),
      artists: [{ id: "a:" + e.a.toLowerCase(), name: e.a }],
      external_urls: { spotify: tid ? "https://open.spotify.com/track/" + tid : "https://open.spotify.com/search/" + encodeURIComponent(e.n + " " + e.a) },
    };
  }).slice(0, 150);
}
function loadSavedHistory() {
  const keep = jget("history_tracks", null);
  if (!keep) return;
  S.top.history = historyToTracks(keep);
  $("histBtn").hidden = false;
}

// ---------------- Graph settings (like Obsidian's graph view) ----------------
const DEFAULTS = { search: "", orphans: true, textFade: 1.8, nodeSize: 1, linkWidth: 1, center: 0.05, repel: 6, linkForce: 0.6, linkDist: 40 };
const CFG = Object.assign({}, DEFAULTS, jget("graph_cfg", {}));
CFG.search = "";
const saveCfg = () => { const { search, ...rest } = CFG; jset("graph_cfg", rest); };

// Song titles without "- 2009 Remaster", "(feat. …)" and the like, so labels stay short.
function shortTitle(name) {
  let s = name.replace(/\s*[-–]\s*(\d{4}\s+)?(remaster(ed)?|live|mono|stereo|single version|radio edit|edit|version)\b.*$/i, "")
              .replace(/\s*[([](feat\.?|ft\.?|with)\s[^)\]]*[)\]]/i, "").trim();
  return s.length > 26 ? s.slice(0, 25).trim() + "…" : s;
}

// ---------------- Graph ----------------
let sim, posCache = new Map(), V = null;

function buildGraph(range) {
  const tracks = S.top[range] || [];
  const n = tracks.length || 1;
  const maxPlays = Math.max(1, ...tracks.map(t => t.plays || 0));
  const count = {}, weight = {};
  let songs = tracks.map((t, i) => {
    const g = songGenres(t);
    const w = t.plays ? Math.sqrt(t.plays / maxPlays) : (n - i) / n; // real play counts when we have them
    g.forEach(x => { count[x] = (count[x] || 0) + 1; weight[x] = (weight[x] || 0) + w; });
    return { id: "s:" + t.id, type: "song", t, label: shortTitle(t.name), rank: i + 1, w, genres: g, allGenres: songGenres(t, 6), src: genreSource(t) };
  });
  // Genres shared by at least 2 songs (max 30) become hubs so the graph stays readable.
  const hubs = Object.keys(count).filter(g => count[g] >= 2).sort((a, b) => weight[b] - weight[a]).slice(0, 30);
  const hubSet = new Set(hubs);
  const colour = {}; hubs.slice(0, INKS.length).forEach((g, i) => colour[g] = INKS[i]);
  songs.forEach(s => { s.genres = s.allGenres.filter(g => hubSet.has(g)).slice(0, 3); s.colour = colour[s.genres[0]] || PENCIL; });
  if (!CFG.orphans) songs = songs.filter(s => s.genres.length);
  let genreNodes = hubs.map(g => ({ id: "g:" + g, type: "genre", name: g, label: g, count: count[g], weight: weight[g] }));
  // Search filter: keep matching songs/genres plus whatever they connect to.
  const q = CFG.search.trim().toLowerCase();
  if (q) {
    const hitG = new Set(hubs.filter(g => g.includes(q)));
    songs = songs.filter(s => s.t.name.toLowerCase().includes(q) || s.t.artists.some(a => a.name.toLowerCase().includes(q)) || s.genres.some(g => hitG.has(g)));
    const keepG = new Set([...hitG, ...songs.flatMap(s => s.genres)]);
    genreNodes = genreNodes.filter(g => keepG.has(g.name));
  }
  const links = [];
  songs.forEach(s => s.genres.forEach((g, j) => links.push({ source: s.id, target: "g:" + g, strength: j === 0 ? 1 : 0.45 })));
  const nodes = [...genreNodes, ...songs];
  nodes.forEach(d => { const p = posCache.get(d.id); if (p) { d.x = p.x; d.y = p.y; } });
  const totalW = Object.values(weight).reduce((a, b) => a + b, 0) || 1;
  return { nodes, links, hubs, weight, totalW, colour };
}

const baseR = d => d.type === "genre" ? 5 + 2.4 * Math.sqrt(d.count) : 3.5 + 5 * d.w;
const rOf = d => baseR(d) * CFG.nodeSize;

function draw() {
  const svg = d3.select("#graph");
  const W = svg.node().clientWidth, H = svg.node().clientHeight;
  if (sim) { sim.nodes().forEach(d => posCache.set(d.id, { x: d.x, y: d.y })); sim.stop(); }
  const G = buildGraph(S.range);
  S.graph = G;
  const prevT = V ? V.transform : d3.zoomIdentity;
  svg.selectAll("*").remove();
  const root = svg.append("g").attr("transform", prevT);

  const link = root.append("g").selectAll("line").data(G.links).join("line").attr("class", "link");
  const node = root.append("g").selectAll("g").data(G.nodes, d => d.id).join("g").attr("class", d => "node " + d.type);
  const circles = node.append("circle").attr("fill", d => d.type === "song" ? d.colour : null);
  const labels = node.append("text").attr("dy", "0.35em").text(d => d.label);
  const gLabels = labels.filter(d => d.type === "genre").style("font-size", d => Math.min(20, 12 + d.count * 0.6) + "px");
  const sLabels = labels.filter(d => d.type === "song");

  const nb = new Map(G.nodes.map(d => [d.id, new Set([d.id])]));
  G.links.forEach(l => { nb.get(l.source).add(l.target); nb.get(l.target).add(l.source); });

  sim = d3.forceSimulation(G.nodes)
    .force("link", d3.forceLink(G.links).id(d => d.id))
    .force("charge", d3.forceManyBody().distanceMax(600))
    .force("collide", d3.forceCollide())
    .force("x", d3.forceX(W / 2)).force("y", d3.forceY(H / 2))
    .force("ring", null)
    .alphaDecay(0.02).velocityDecay(0.35)
    .alpha(posCache.size ? 0.5 : 1);

  V = { svg, root, node, link, circles, labels, gLabels, sLabels, nb, G, transform: prevT, k: prevT.k, tick: 0, W, H };

  sim.on("tick", () => {
    link.attr("x1", d => d.source.x).attr("y1", d => d.source.y).attr("x2", d => d.target.x).attr("y2", d => d.target.y);
    node.attr("transform", d => `translate(${d.x},${d.y})`);
    if (++V.tick % 6 === 0) placeLabels();
  }).on("end", placeLabels);

  applyDisplay();
  applyForces(false);

  const zoom = d3.zoom().scaleExtent([0.2, 6]).on("zoom", e => {
    root.attr("transform", e.transform); V.transform = e.transform; V.k = e.transform.k; placeLabels();
  });
  svg.call(zoom).on("dblclick.zoom", null);
  V.zoom = zoom;

  node.call(d3.drag()
    .on("start", (e, d) => { if (!e.active) sim.alphaTarget(0.25).restart(); d.fx = d.x; d.fy = d.y; })
    .on("drag", (e, d) => { d.fx = e.x; d.fy = e.y; })
    .on("end", (e, d) => { if (!e.active) sim.alphaTarget(0); d.fx = null; d.fy = null; }));

  node.on("pointerenter", (e, d) => { if (!S.focus) highlight(d.id); })
      .on("pointerleave", () => { if (!S.focus) highlight(null); })
      .on("click", (e, d) => { e.stopPropagation(); setFocus(d.id); });
  svg.on("click", () => setFocus(null));

  if (S.focus && (nb.has(S.focus) || (isCombo(S.focus) && comboGenres(S.focus).every(g => nb.has("g:" + g))))) setFocus(S.focus, true); else { S.focus = null; showCard(null); }
}

function applyDisplay() {
  if (!V) return;
  V.circles.attr("r", rOf);
  V.gLabels.attr("y", d => -rOf(d) - 9).attr("dy", 0).attr("text-anchor", "middle");
  V.link.style("stroke-width", CFG.linkWidth);
  placeLabels();
}

function applyForces(kick = true) {
  if (!sim) return;
  sim.force("link").distance(l => CFG.linkDist + rOf(l.target)).strength(l => CFG.linkForce * l.strength);
  sim.force("charge").strength(d => -CFG.repel * (d.type === "genre" ? 25 : 7));
  sim.force("collide").radius(d => rOf(d) + 2);
  sim.force("x").strength(CFG.center); sim.force("y").strength(CFG.center * 1.3);
  if (kick) sim.alpha(Math.max(sim.alpha(), 0.35)).restart();
}

// Focus: fan the neighbours out in a ring around the focused node so their labels have room.
// ---- Genre combos: "rock and electronic" focuses both genres and the songs tagged with all of them ----
const isCombo = id => typeof id === "string" && id.startsWith("combo:");
const comboGenres = id => id.slice(6).split("|");
const comboSongs = names => V.G.nodes.filter(n => n.type === "song" && names.every(g => n.genres.includes(g))).sort((a, b) => a.rank - b.rank);
function setCombo(id, keepCamera) {
  const names = comboGenres(id), gids = names.map(g => "g:" + g);
  const gnodes = gids.map(g => V.G.nodes.find(n => n.id === g)).filter(Boolean);
  const shared = comboSongs(names), sharedIds = new Set(shared.map(n => n.id));
  S.focus = id;
  highlight(id);
  showComboCard(names, shared);
  // Pull the shared songs into a ring between the genres.
  const mid = () => [d3.mean(gnodes, n => n.x), d3.mean(gnodes, n => n.y)];
  const [cx, cy] = mid();
  const R = Math.max(60, shared.length * 9);
  sim.force("ring", d3.forceRadial(R, cx, cy).strength(n => sharedIds.has(n.id) ? 0.5 : 0));
  sim.force("link").strength(l => (sharedIds.has(l.source.id) || sharedIds.has(l.target.id)) ? 0.05 : CFG.linkForce * l.strength);
  const f = sim.force("ring");
  sim.on("tick.ring", () => { const [x, y] = mid(); f.x(x).y(y); });
  if (!keepCamera) {
    const t = V.transform, k = Math.max(t.k, 1);
    V.svg.transition().duration(600).call(V.zoom.transform, d3.zoomIdentity.translate(V.W / 2 - cx * k, V.H / 2 - cy * k).scale(k));
  }
  sim.alpha(Math.max(sim.alpha(), 0.4)).restart();
}
function setFocus(id, keepCamera) {
  if (!V) return;
  if (isCombo(id)) return setCombo(id, keepCamera);
  S.focus = id;
  highlight(id);
  const d = id ? V.G.nodes.find(n => n.id === id) : null;
  showCard(d);
  if (d) {
    const ring = V.nb.get(id);
    const n = ring.size - 1;
    const R = Math.max(90, n * 11) * Math.max(1, CFG.nodeSize * 0.8);
    sim.force("ring", d3.forceRadial(R, d.x, d.y).strength(n2 => ring.has(n2.id) && n2.id !== id ? 0.6 : 0));
    // Loosen the focused node's own links so the ring can open up.
    sim.force("link").strength(l => (l.source.id === id || l.target.id === id) ? 0.03 : CFG.linkForce * l.strength);
    // Keep the ring centred on the focused node as it moves.
    const f = sim.force("ring");
    sim.on("tick.ring", () => f.x(d.x).y(d.y));
    if (!keepCamera) {
      const t = V.transform, k = Math.max(t.k, 1.1);
      V.svg.transition().duration(600).call(V.zoom.transform, d3.zoomIdentity.translate(V.W / 2 - d.x * k, V.H / 2 - d.y * k).scale(k));
    }
  } else {
    sim.force("ring", null); sim.on("tick.ring", null);
    applyForces(false);
  }
  sim.alpha(Math.max(sim.alpha(), 0.4)).restart();
}

function highlight(id) {
  if (!V) return;
  if (isCombo(id)) {
    const names = comboGenres(id), gids = new Set(names.map(g => "g:" + g)), shared = new Set(comboSongs(names).map(n => n.id));
    S.hot = new Set([...gids, ...shared]);
    V.node.classed("dim", d => !S.hot.has(d.id)).classed("hot", d => gids.has(d.id));
    const on = l => (shared.has(l.source.id) && gids.has(l.target.id)) || (shared.has(l.target.id) && gids.has(l.source.id));
    V.link.classed("dim", l => !on(l)).classed("hot", on);
    placeLabels();
    return;
  }
  S.hot = id ? V.nb.get(id) : null;
  V.node.classed("dim", d => S.hot && !S.hot.has(d.id)).classed("hot", d => !!S.hot && d.id === id);
  V.link.classed("dim", l => S.hot && !(l.source.id === id || l.target.id === id))
        .classed("hot", l => !!S.hot && (l.source.id === id || l.target.id === id));
  placeLabels();
}

// Decide which labels show and where: radial around a focused node, then hide any that overlap
// a more important label (genres first, then songs by rank).
function placeLabels() {
  if (!V) return;
  const focusNode = S.focus ? V.G.nodes.find(n => n.id === S.focus) : null;
  V.sLabels.each(function (d) {
    const el = d3.select(this), r = rOf(d) + 5;
    if (focusNode && S.hot.has(d.id) && d.id !== focusNode.id) {
      const right = d.x >= focusNode.x;
      el.attr("x", right ? r : -r).attr("text-anchor", right ? "start" : "end");
    } else el.attr("x", r).attr("text-anchor", "start");
  });
  const want = d => d.type === "genre" ? true : (S.hot ? S.hot.has(d.id) : V.k >= CFG.textFade);
  const items = [];
  V.labels.each(function (d) {
    const show = want(d) && (!S.hot || S.hot.has(d.id) || d.type === "genre");
    this.style.display = show ? "" : "none";
    if (show) items.push({ el: this, d, pri: d.id === S.focus ? -1e6 : d.type === "genre" ? -d.count * 1000 + (S.hot && S.hot.has(d.id) ? -1e5 : 0) : d.rank });
  });
  items.sort((a, b) => a.pri - b.pri);
  const placed = [];
  for (const it of items) {
    if (S.hot && !S.hot.has(it.d.id)) continue; // faded labels never block highlighted ones
    const b = it.el.getBoundingClientRect();
    if (!b.width) continue;
    const pad = 2;
    const hit = placed.some(p => b.left < p.right + pad && b.right > p.left - pad && b.top < p.bottom + pad && b.bottom > p.top - pad);
    if (hit && it.d.id !== S.focus) it.el.style.display = "none"; else placed.push(b);
  }
}

// ---------------- Genre descriptions (Wikipedia) ----------------
const descCache = jget("genre_desc", {});
const musicish = d => /music|genre|subgenre|style|hip.?hop|rock|rap|song/i.test((d.description || "") + " " + (d.extract || "").slice(0, 200));
async function wikiSummary(title) {
  try {
    const r = await fetch("https://en.wikipedia.org/api/rest_v1/page/summary/" + encodeURIComponent(title.replace(/ /g, "_")) + "?redirect=true");
    if (!r.ok) return null;
    const d = await r.json();
    return d.type === "disambiguation" || !d.extract || /^list of/i.test(d.title) || !musicish(d) ? null : d;
  } catch { return null; }
}
async function wikiSearchTitle(q) {
  try {
    const r = await fetch("https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=1&srsearch=" + encodeURIComponent(q));
    return (await r.json()).query?.search?.[0]?.title || null;
  } catch { return null; }
}
async function genreDescription(g) {
  if (g in descCache) return descCache[g];
  let d = await wikiSummary(g + " music") || await wikiSummary(g);
  const parts = g.split(" ");
  if (!d && parts.length === 2) d = await wikiSummary((parts[1] + " " + parts[0]).replace(/\blatino\b/, "latin")); // "trap latino" -> "latin trap"
  if (!d) { const t = await wikiSearchTitle(g + " music genre"); if (t) d = await wikiSummary(t); }
  // First two sentences are plenty for the side card.
  const out = d ? { text: (d.extract.match(/[^.!?]+[.!?]+/g) || [d.extract]).slice(0, 2).join("").trim(), url: d.content_urls?.desktop?.page || "" } : null;
  descCache[g] = out; jset("genre_desc", descCache);
  return out;
}
function fillDescription(g) {
  const el = $("gdesc"); if (!el) return;
  const put = d => {
    if (!$("gdesc") || S.focus !== "g:" + g) return;
    $("gdesc").innerHTML = d ? `${esc(d.text)} ${d.url ? `<a href="${esc(d.url)}" target="_blank" rel="noopener">Wikipedia</a>` : ""}` : `<span class="meta">No description found for this genre.</span>`;
  };
  if (g in descCache) put(descCache[g]); else genreDescription(g).then(put);
}


// ---- Discover: popular songs in a genre you don't already have ----
// Deezer has many user and editorial playlists named after each genre. Songs that turn up across
// several of them are the genre's well-known tracks. Deezer only allows JSONP from the browser.
function jsonp(url) {
  return new Promise((res, rej) => {
    const cb = "dz" + Math.random().toString(36).slice(2), s = document.createElement("script");
    const done = () => { delete window[cb]; s.remove(); clearTimeout(timer); };
    const timer = setTimeout(() => { done(); rej(new Error("timeout")); }, 10000);
    window[cb] = d => { done(); d && d.error ? rej(new Error(d.error.message)) : res(d); };
    s.onerror = () => { done(); rej(new Error("load")); };
    s.src = url + (url.includes("?") ? "&" : "?") + "output=jsonp&callback=" + cb;
    document.head.appendChild(s);
  });
}
const norm = s => String(s).toLowerCase().replace(/\s*[\(\[].*?[\)\]]/g, "").replace(/\s+-\s+.*$/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const DISC = jget("discover2", {});
const DISC_N = 10;
function knownSongs() {
  const k = new Set();
  Object.values(S.top).forEach(list => (list || []).forEach(t => k.add(norm(t.name) + "|" + norm(t.artists[0].name))));
  return k;
}
async function discover(genre) {
  const hit = DISC[genre];
  if (hit && Date.now() - hit.at < 14 * 864e5) return hit.list;
  const pl = await jsonp(`https://api.deezer.com/search/playlist?q=${encodeURIComponent(genre)}&limit=12`);
  const words = norm(genre).split(" ");
  const lists = (pl.data || []).filter(p => p.nb_tracks >= 12 && words.every(w => norm(p.title).includes(w))).slice(0, 6);
  if (!lists.length) return [];
  const score = new Map();
  for (const p of lists) {
    const t = await jsonp(`https://api.deezer.com/playlist/${p.id}/tracks?limit=100`).catch(() => ({ data: [] }));
    const seenHere = new Set();
    (t.data || []).forEach(x => {
      const key = norm(x.title_short || x.title) + "|" + norm(x.artist.name);
      if (seenHere.has(key)) return; seenHere.add(key);
      const e = score.get(key) || { key, n: x.title_short || x.title, a: x.artist.name, c: 0, r: x.rank || 0, pv: x.preview || "", cover: x.album?.cover_medium || "" };
      e.c++; score.set(key, e);
    });
  }
  const mine = knownSongs(), perArtist = {}, picks = [];
  for (const e of [...score.values()].sort((a, b) => b.c - a.c || b.r - a.r)) {
    if (mine.has(e.key) || (perArtist[e.a] || 0) >= 2) continue;
    perArtist[e.a] = (perArtist[e.a] || 0) + 1;
    picks.push(e);
    if (picks.length >= DISC_N) break;
  }
  // Match each pick on Spotify for a direct link and cover.
  for (const e of picks) {
    e.url = "https://open.spotify.com/search/" + encodeURIComponent(e.n + " " + e.a);
    try {
      const r = await sp(`/search?type=track&limit=1&q=${encodeURIComponent(`track:${e.n} artist:${e.a}`)}`);
      const t = r.tracks?.items?.[0];
      if (t && norm(t.artists[0].name) === norm(e.a)) { e.url = t.external_urls.spotify; e.cover = t.album?.images?.at(-2)?.url || t.album?.images?.[0]?.url || e.cover; e.n = t.name; }
    } catch {}
    delete e.key; delete e.r;
  }
  if (picks.length) { DISC[genre] = { at: Date.now(), list: picks }; jset("discover2", DISC); }
  return picks;
}
const player = new Audio();
player.addEventListener("ended", () => document.querySelectorAll(".pv.on").forEach(b => { b.classList.remove("on"); b.textContent = "▶"; }));
async function fillDiscover(genre) {
  const box = $("disc");
  if (!box) return;
  let list;
  try { list = await discover(genre); } catch { list = null; }
  if ($("disc") !== box || box.dataset.g !== genre) return;
  if (!list) { box.innerHTML = `<p class="meta">Couldn't reach the song source. Try again in a moment.</p>`; return; }
  if (!list.length) { box.innerHTML = `<p class="meta">No playlists found for this genre yet.</p>`; return; }
  box.innerHTML = `<ol class="disc">${list.map((e, i) => `<li><img src="${esc(e.cover)}" alt="" loading="lazy"><span class="t"><a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(shortTitle(e.n))}</a><span class="a">${esc(e.a)}</span></span>${e.pv ? `<button class="pv" data-i="${i}" aria-label="Play a 30 second preview of ${esc(e.n)}">▶</button>` : ""}</li>`).join("")}</ol><p class="meta small">Picked from the songs that show up most across ${esc(genre)} playlists, leaving out ones already in your top lists.</p>`;
  box.querySelectorAll(".pv").forEach(b => b.onclick = () => {
    const e = list[+b.dataset.i], playing = b.classList.contains("on");
    document.querySelectorAll(".pv.on").forEach(x => { x.classList.remove("on"); x.textContent = "▶"; });
    if (playing) { player.pause(); return; }
    player.src = e.pv; player.play().catch(() => {});
    b.classList.add("on"); b.textContent = "❚❚";
  });
}

const ART = {};
async function artFor(t) {
  const imgs = t.album?.images;
  if (imgs?.length) return imgs[0].url;
  if (t.id in ART) return ART[t.id];
  let url = null;
  if (!t.id.startsWith("h:")) {
    try { const full = await sp(`/tracks/${t.id}`); url = full.album?.images?.[0]?.url || null; if (full.album) t.album = full.album; } catch {}
    if (!url) try { const o = await (await fetch("https://open.spotify.com/oembed?url=" + encodeURIComponent("https://open.spotify.com/track/" + t.id))).json(); url = o.thumbnail_url || null; } catch {}
  }
  return ART[t.id] = url;
}
async function fillArt(t) {
  const url = await artFor(t), img = $("artImg");
  if (!img) return;
  if (!url) { img.closest(".art").remove(); $("card").classList.remove("has-art"); return; }
  img.onload = () => img.classList.add("ok");
  img.src = url;
}
function showComboCard(names, shared) {
  const card = $("card");
  card.hidden = false; card.classList.remove("has-art");
  if (!player.paused) player.pause();
  const title = names.join(" + "), key = names.join(" ");
  card.innerHTML = `<h2>${esc(title)}</h2><p class="meta">${shared.length ? `${shared.length} of your songs are tagged with ${names.length > 2 ? "all of these" : "both"}:` : `None of your top songs are tagged with ${names.length > 2 ? "all of these" : "both"} yet.`}</p>${shared.length ? `<ol>${shared.slice(0, 15).map(s => `<li><a href="${esc(s.t.external_urls.spotify)}" target="_blank" rel="noopener">${esc(s.label)}</a> · ${esc(s.t.artists[0].name)}</li>`).join("")}</ol>${shared.length > 15 ? `<p class="meta">+${shared.length - 15} more</p>` : ""}` : ""}<h3 class="dh">Discover ${DISC_N} more</h3><div id="disc" data-g="${esc(key)}"><p class="meta">Looking for playlists that mix ${esc(title)}…</p></div>`;
  fillDiscover(key);
}
function showCard(d) {
  const card = $("card"), G = S.graph;
  if (!G || !G.nodes.length) { card.hidden = true; return; }
  card.hidden = false;
  card.classList.remove("has-art");
  if (!player.paused) player.pause();
  if (!d) {
    const top = G.hubs.slice(0, 5);
    card.innerHTML = top.length
      ? `<h2>Mostly ${esc(top[0])}</h2><p class="meta">Your biggest genres, weighted by ${S.range === "history" ? "how often you played each song" : "how high songs sit in your top list"}:</p><ol>${top.map(g => `<li><span style="color:${G.colour[g] || "inherit"}">●</span> ${esc(g)} · ${Math.round(G.weight[g] / G.totalW * 100)}%</li>`).join("")}</ol>`
      : `<h2>Finding genres…</h2><p class="meta">Songs are linking up to their genres as they're found.</p>`;
  } else if (d.type === "genre") {
    const songs = G.nodes.filter(s => s.type === "song" && s.genres.includes(d.name)).sort((a, b) => a.rank - b.rank);
    card.innerHTML = `<h2>${esc(d.name)}</h2><p class="desc" id="gdesc"><span class="meta">Looking up what this genre is…</span></p><p class="meta">${songs.length} of your top songs · ${Math.round(d.weight / G.totalW * 100)}% of your listening</p><ol>${songs.slice(0, 8).map(s => `<li><a href="${esc(s.t.external_urls.spotify)}" target="_blank" rel="noopener">${esc(s.label)}</a> · ${esc(s.t.artists[0].name)}</li>`).join("")}</ol>${songs.length > 8 ? `<p class="meta">+${songs.length - 8} more</p>` : ""}<h3 class="dh">Discover ${DISC_N} more</h3><div id="disc" data-g="${esc(d.name)}"><p class="meta">Finding popular ${esc(d.name)} songs you don't have yet…</p></div>`;
    fillDescription(d.name);
    fillDiscover(d.name);
  } else {
    const t = d.t, artists = t.artists.map(a => a.name).join(", ");
    card.classList.add("has-art");
    card.innerHTML = `<div class="art"><img alt="Cover of ${esc(t.album?.name || t.name)}" id="artImg"></div><div class="body"><h2>${esc(t.name)}</h2><p class="meta">${esc(artists)}${t.album?.name ? " · " + esc(t.album.name) : ""}</p><p class="meta">${t.plays ? `${t.plays} plays · ${t.minutes} min listened` : `#${d.rank} in your top songs`}</p>${(d.allGenres || d.genres).length ? `<div class="tags">${d.genres.map(g => `<span>${esc(g)}</span>`).join("")}${(d.allGenres || []).filter(g => !d.genres.includes(g)).map(g => `<span class="minor" title="Not on the map: fewer than 2 of your songs have it">${esc(g)}</span>`).join("")}</div>` : `<p class="meta">No genre tags found for this artist.</p>`}<p class="meta small">${{ song: "Genres tagged on this song", album: "Genres tagged on this song's album", artist: "No song tags yet, so these are the artist's genres", none: "" }[d.src] || ""}</p><a class="play" href="${esc(t.external_urls.spotify)}" target="_blank" rel="noopener">▶ Play in Spotify</a></div>`;
    fillArt(t);
  }
}

// ---------------- Settings panel ----------------
const SLIDERS = [
  ["Display", [["textFade", "Text fade threshold", 0.5, 4, 0.1], ["nodeSize", "Node size", 0.4, 3, 0.1], ["linkWidth", "Link thickness", 0.2, 4, 0.1]]],
  ["Forces", [["center", "Center force", 0, 0.3, 0.005], ["repel", "Repel force", 0, 20, 0.5], ["linkForce", "Link force", 0, 1, 0.05], ["linkDist", "Link distance", 5, 200, 1]]],
];
function buildSettings() {
  const p = $("panel");
  p.innerHTML = `<details open><summary>Filters</summary>
      <input type="search" id="q" placeholder="Search songs, artists, genres" autocomplete="off">
      <label class="tog"><input type="checkbox" id="orph"> Show orphans <span class="muted">(songs with no shared genre)</span></label></details>` +
    SLIDERS.map(([sec, rows]) => `<details${sec === "Forces" ? " open" : ""}><summary>${sec}</summary>${rows.map(([k, label, min, max, step]) =>
      `<label class="sl"><span>${label}</span><input type="range" id="c_${k}" min="${min}" max="${max}" step="${step}"></label>`).join("")}</details>`).join("") +
    `<button class="link" id="resetCfg">Restore defaults</button>`;
  const sync = () => { $("orph").checked = CFG.orphans; SLIDERS.forEach(([, rows]) => rows.forEach(([k]) => $("c_" + k).value = CFG[k])); };
  sync();
  SLIDERS.forEach(([sec, rows]) => rows.forEach(([k]) => $("c_" + k).addEventListener("input", e => {
    CFG[k] = Number(e.target.value); saveCfg();
    if (sec === "Forces" || k === "nodeSize") applyForces();
    applyDisplay();
  })));
  $("orph").onchange = e => { CFG.orphans = e.target.checked; saveCfg(); draw(); };
  let qt; $("q").oninput = e => { clearTimeout(qt); qt = setTimeout(() => { CFG.search = e.target.value; S.focus = null; draw(); }, 200); };
  $("resetCfg").onclick = () => { Object.assign(CFG, DEFAULTS); saveCfg(); sync(); $("q").value = ""; draw(); };
}

// ---------------- Jump-to search (above the card) ----------------
function bestGenre(q) {
  let best = null, bs = 9;
  for (const d of S.graph.nodes) if (d.type === "genre") {
    const t = d.name, sc = t === q ? 0 : t.startsWith(q) ? 1 : t.includes(" " + q) ? 2 : t.includes(q) ? 3 : 9;
    if (sc < bs || (sc === bs && best && d.count > best.count)) { best = d; bs = sc; }
  }
  return best;
}
function comboMatch(q) {
  const parts = q.split(/\s*(?:\+|&|,|\/|\band\b|\bwith\b|\bplus\b)\s*/).map(x => x.trim()).filter(Boolean);
  if (parts.length < 2 || !V) return null;
  const gs = [];
  for (const p of parts) { const g = bestGenre(p); if (!g) return { d: null, sc: -1, title: `No "${p}" genre on this map`, sub: "try another range or spelling", kind: "" }; if (!gs.includes(g.name)) gs.push(g.name); }
  if (gs.length < 2) return null;
  const n = comboSongs(gs).length;
  return { d: { id: "combo:" + gs.join("|") }, sc: -1, title: gs.join(" + "), sub: n ? `${n} song${n === 1 ? "" : "s"} in ${gs.length > 2 ? "all" : "both"}` : "no shared songs yet", kind: "mix" };
}
function jumpMatches(q) {
  q = q.trim().toLowerCase();
  if (!q || !S.graph) return [];
  const combo = comboMatch(q);
  if (combo) return [combo];
  const score = (text) => { const t = text.toLowerCase(); return t === q ? 0 : t.startsWith(q) ? 1 : t.includes(" " + q) ? 2 : t.includes(q) ? 3 : 9; };
  const out = [];
  for (const d of S.graph.nodes) {
    if (d.type === "genre") { const sc = score(d.name); if (sc < 9) out.push({ d, sc, title: d.name, sub: `${d.count} songs`, kind: "genre" }); }
    else {
      const sc = Math.min(score(d.label), score(d.t.name), score(d.t.artists[0].name) + 0.5);
      if (sc < 9) out.push({ d, sc: sc + 0.2, title: d.label, sub: d.t.artists[0].name, kind: "song" });
    }
  }
  return out.sort((a, b) => a.sc - b.sc || (a.d.rank || 0) - (b.d.rank || 0)).slice(0, 7);
}
function setupJump() {
  const input = $("jump"), list = $("sugg");
  let items = [], sel = 0;
  const render = () => {
    list.hidden = !items.length;
    list.innerHTML = items.map((m, i) => `<li role="option" data-i="${i}" class="${i === sel ? "on" : ""}" aria-selected="${i === sel}"><span>${esc(m.title)}${m.sub ? ` <span class="sub">· ${esc(m.sub)}</span>` : ""}</span><span class="kind">${m.kind}</span></li>`).join("");
  };
  const go = m => { if (!m || !m.d) return; setFocus(m.d.id); input.value = m.title; items = []; render(); input.blur(); };
  input.addEventListener("input", () => { items = jumpMatches(input.value); sel = 0; render(); });
  input.addEventListener("keydown", e => {
    if (e.key === "ArrowDown" && items.length) { sel = (sel + 1) % items.length; render(); e.preventDefault(); }
    else if (e.key === "ArrowUp" && items.length) { sel = (sel - 1 + items.length) % items.length; render(); e.preventDefault(); }
    else if (e.key === "Enter") { e.preventDefault(); go(items[sel] || jumpMatches(input.value)[0]); }
    else if (e.key === "Escape") { items = []; render(); }
  });
  list.addEventListener("pointerdown", e => { const li = e.target.closest("li"); if (li) { e.preventDefault(); go(items[+li.dataset.i]); } });
  input.addEventListener("blur", () => setTimeout(() => { items = []; render(); }, 150));
}

// ---------------- Wiring ----------------
$("loginBtn").onclick = login;
$("logout").onclick = logout;
$("histFile").onchange = async e => {
  const files = [...e.target.files]; if (!files.length) return;
  progress(0.3, "Reading your listening history…");
  try {
    const keep = await readHistoryFiles(files);
    S.top.history = historyToTracks(keep);
    const m = jget("history_meta", {});
    $("histBtn").hidden = false;
    $("histBtn").click();
    progress(null);
    $("sub").textContent = `${m.plays.toLocaleString()} plays of ${m.songs.toLocaleString()} songs${m.from ? `, ${m.from.slice(0, 4)}–${m.to.slice(0, 4)}` : ""}. Showing your 150 most played.`;
    enrich(S.top.history.map(t => t.artists[0])).then(() => enrichSongs(S.top.history));
  } catch (err) { progress(null); $("sub").textContent = err.message; }
  e.target.value = "";
};
$("gear").onclick = () => { const p = $("panel"); p.hidden = !p.hidden; $("gear").setAttribute("aria-expanded", String(!p.hidden)); };
$("range").onclick = e => {
  const b = e.target.closest("button"); if (!b) return;
  document.querySelectorAll("#range button").forEach(x => x.classList.toggle("on", x === b));
  S.range = b.dataset.r; S.focus = null; posCache = new Map(); V = null; draw();
};
let resizeT;
addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(() => S.top[S.range] && draw(), 250); });

// Open Spotify links straight in the Spotify app (spotify: URIs) instead of the website.
// Cmd/Ctrl-click still opens the web page.
function appUri(href) {
  const m = href.match(/open\.spotify\.com\/(track|album|artist|playlist)\/([A-Za-z0-9]+)/);
  if (m) return `spotify:${m[1]}:${m[2]}`;
  const q = href.match(/open\.spotify\.com\/search\/([^?#]+)/);
  return q ? "spotify:search:" + q[1] : null;
}
document.addEventListener("click", ev => {
  const a = ev.target.closest && ev.target.closest('a[href*="open.spotify.com"]');
  if (!a || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button) return;
  const uri = appUri(a.href);
  if (!uri) return;
  ev.preventDefault();
  location.href = uri;
}, true);

(async function start() {
  try { await handleRedirect(); } catch (e) { $("loginErr").textContent = e.message; }
  const loggedIn = !!store.getItem("refresh_token");
  $("login").hidden = loggedIn;
  $("stage").hidden = $("controls").hidden = !loggedIn;
  if (!loggedIn) return;
  buildSettings();
  loadSavedHistory();
  setupJump();
  try { await loadAll(); }
  catch (e) { progress(null); $("sub").textContent = e.message; }
})();
}
