"use strict";
// ============================================================
// My Music Taste: everything runs in the browser.
// Data: Spotify (top items, recent plays, saved tracks),
// MusicBrainz (genre tags), Deezer (fan counts),
// Last.fm (optional: moods, genres, listener counts).
// ============================================================

const CLIENT_ID = "c47190b153684f78985cc3ea9cae1806";
const REDIRECT_URI = location.origin + location.pathname.replace(/index\.html$/, "");
const SCOPES = "user-top-read user-read-recently-played user-library-read";
const RANGES = ["short_term", "medium_term", "long_term"];
const RANGE_LABEL = { short_term: "Last 4 weeks", medium_term: "Last 6 months", long_term: "Last year" };
const SERIES = [1, 2, 3, 4, 5, 6, 7, 8].map(i => `var(--series-${i})`);

const $ = id => document.getElementById(id);
const store = localStorage;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const jget = (k, d) => { try { return JSON.parse(store.getItem(k)) ?? d; } catch { return d; } };
const jset = (k, v) => store.setItem(k, JSON.stringify(v));
const pct = x => (x * 100).toFixed(x < 0.1 ? 1 : 0) + "%";
const fmtNum = n => n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(n);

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
  if (d.scope) store.setItem("granted_scopes", d.scope);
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
const hasScope = s => (store.getItem("granted_scopes") || "").split(" ").includes(s);
function logout() {
  ["access_token", "refresh_token", "expires_at", "granted_scopes"].forEach(k => store.removeItem(k));
  location.reload();
}

// ---------------- Spotify API ----------------
async function sp(path) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch("https://api.spotify.com/v1" + path, { headers: { Authorization: "Bearer " + await token() } });
    if (res.status === 429) { await sleep((Number(res.headers.get("Retry-After")) || 2) * 1000); continue; }
    if (res.status === 401) { store.removeItem("expires_at"); continue; }
    if (!res.ok) { const e = new Error(`Spotify ${res.status} on ${path.split("?")[0]}`); e.status = res.status; throw e; }
    return res.json();
  }
  throw new Error("Spotify kept refusing requests. Try again in a minute.");
}
async function topItems(type, range) {
  const a = await sp(`/me/top/${type}?limit=50&offset=0&time_range=${range}`);
  let items = a.items;
  if (a.total > 50) { const b = await sp(`/me/top/${type}?limit=50&offset=49&time_range=${range}`); items = items.concat(b.items.slice(1)); }
  return items;
}
async function savedTracks(max = 1000) {
  let out = [], url = "/me/tracks?limit=50";
  while (url && out.length < max) {
    const d = await sp(url);
    out = out.concat(d.items);
    url = d.next ? d.next.replace("https://api.spotify.com/v1", "") : null;
  }
  return out;
}

// ---------------- Play history (built up from recent plays) ----------------
function mergeHistory(recent) {
  const hist = jget("play_history", []);
  const seen = new Set(hist.map(h => h.at));
  for (const p of recent) {
    if (seen.has(p.played_at)) continue;
    hist.push({ at: p.played_at, id: p.track.id, name: p.track.name, artists: p.track.artists.map(a => ({ id: a.id, name: a.name })) });
  }
  hist.sort((a, b) => a.at < b.at ? -1 : 1);
  const trimmed = hist.slice(-20000);
  jset("play_history", trimmed);
  return trimmed;
}

// ---------------- Tag sources ----------------
// Tags that describe place, gender, era etc. rather than a sound.
const NOT_GENRE = new Set(["seen live", "british", "english", "american", "usa", "uk", "united kingdom", "united states", "canadian", "australian", "irish", "scottish", "french", "german", "swedish", "korean", "japanese", "indian", "nigerian", "south african", "jamaican", "brazilian", "spanish", "italian", "dutch", "norwegian", "london", "new york", "los angeles", "atlanta", "toronto", "female vocalists", "male vocalists", "female vocalist", "male vocalist", "female", "male", "singer-songwriter", "singer", "songwriter", "rapper", "producer", "dj", "composer", "multiple personalities", "favorites", "favourite", "favorite", "favourites", "awesome", "beautiful", "cool", "good", "love", "under 2000 listeners", "spotify", "musician", "band", "duo", "group", "american rapper", "ambient-ish", "vocalist", "instrumental", "remix", "cover", "covers", "live", "soundtrack composer", "actor", "actress", "tiktok", "viral", "youtube", "best", "hip hop artist", "rnb artist"]);
const MOODS = new Set(["chill", "chillout", "chill out", "sad", "melancholic", "melancholy", "happy", "energetic", "dark", "romantic", "mellow", "aggressive", "uplifting", "atmospheric", "dreamy", "calm", "relaxing", "relax", "party", "emotional", "angry", "upbeat", "sexy", "epic", "peaceful", "nostalgic", "moody", "feel good", "feelgood", "groovy", "hype", "smooth", "intense", "heartbreak", "summer", "night", "late night", "sensual", "fun", "catchy", "haunting", "ethereal", "soothing", "depressing"]);
function normTag(t) { return t.toLowerCase().trim().replace(/\s+/g, " "); }
function looksLikeGenre(t) { return !NOT_GENRE.has(t) && !MOODS.has(t) && !/^\d/.test(t) && !/\d0s$/.test(t) && t.length > 1 && t.length < 32; }

if (store.getItem("cache_v") !== "2") { store.removeItem("dz_fans"); store.setItem("cache_v", "2"); } // v2: better Deezer name matching
const mbCache = () => jget("mb_tags", {});
const dzCache = () => jget("dz_fans", {});
const lfCache = () => jget("lf_info", {});

async function mbLookup(name) {
  const url = "https://musicbrainz.org/ws/2/artist/?fmt=json&limit=5&query=" + encodeURIComponent(`artist:"${name.replace(/"/g, "")}"`);
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url);
    if (res.status === 503 || res.status === 429) { await sleep(2500); continue; }
    if (!res.ok) return { tags: [] };
    const d = await res.json();
    const lc = name.toLowerCase();
    const cands = (d.artists || []).filter(a => a.score >= 80);
    const best = cands.find(a => a.name.toLowerCase() === lc && (a.tags || []).length) || cands.find(a => a.name.toLowerCase() === lc) || cands[0];
    const tags = (best?.tags || []).filter(t => t.count > 0).sort((a, b) => b.count - a.count).map(t => normTag(t.name));
    return { tags };
  }
  return { tags: [] };
}
function dzLookup(name) {
  return new Promise(resolve => {
    const cb = "dz_" + randomString(10);
    const s = document.createElement("script");
    const done = v => { delete window[cb]; s.remove(); resolve(v); };
    window[cb] = d => {
      const lc = name.toLowerCase();
      // Several artists can share a name: take the biggest exact match, else the top search result.
      const exact = (d.data || []).filter(a => a.name.toLowerCase() === lc).sort((a, b) => b.nb_fan - a.nb_fan);
      const hit = exact[0] || (d.data || [])[0];
      done(hit ? hit.nb_fan : null);
    };
    s.onerror = () => done(null);
    s.src = "https://api.deezer.com/search/artist?limit=5&output=jsonp&callback=" + cb + "&q=" + encodeURIComponent(name);
    document.body.appendChild(s);
    setTimeout(() => window[cb] && done(null), 10000);
  });
}
async function lfLookup(name, key) {
  const base = "https://ws.audioscrobbler.com/2.0/?format=json&autocorrect=1&api_key=" + encodeURIComponent(key) + "&artist=" + encodeURIComponent(name);
  try {
    const [tags, info] = await Promise.all([
      fetch(base + "&method=artist.gettoptags").then(r => r.json()),
      fetch(base + "&method=artist.getinfo").then(r => r.json()),
    ]);
    const t = (tags.toptags?.tag || []).filter(x => Number(x.count) >= 10).map(x => normTag(x.name));
    return { tags: t, listeners: Number(info.artist?.stats?.listeners) || null };
  } catch { return { tags: [], listeners: null }; }
}

// Fetch tags/popularity for every artist we care about, with caching and progress.
async function enrichArtists(artists, onProgress) {
  const mb = mbCache(), dz = dzCache(), lf = lfCache();
  const key = store.getItem("lastfm_key");
  const todo = artists.filter(a => !(a.id in mb) || !(a.id in dz) || (key && !(a.id in lf)));
  let done = 0;
  for (const a of todo) {
    const jobs = [];
    if (!(a.id in dz)) jobs.push(dzLookup(a.name).then(v => { dz[a.id] = v; }));
    if (key && !(a.id in lf)) jobs.push(lfLookup(a.name, key).then(v => { lf[a.id] = v; }));
    if (!(a.id in mb)) { jobs.push(mbLookup(a.name).then(v => { mb[a.id] = v.tags; })); jobs.push(sleep(1100)); } // MusicBrainz allows ~1 request/second
    await Promise.all(jobs);
    done++;
    if (done % 10 === 0 || done === todo.length) { jset("mb_tags", mb); jset("dz_fans", dz); jset("lf_info", lf); }
    onProgress(done, todo.length);
  }
  jset("mb_tags", mb); jset("dz_fans", dz); jset("lf_info", lf);
}

// Genre and mood tags for one artist, best source first.
function artistTags(id) {
  const lf = lfCache()[id], mb = mbCache()[id] || [];
  const all = (lf && lf.tags.length ? lf.tags : []).concat(mb);
  const genres = [], moods = [];
  for (const t of all) {
    if (MOODS.has(t)) { if (!moods.includes(t)) moods.push(t); }
    else if (looksLikeGenre(t) && !genres.includes(t)) genres.push(t);
  }
  return { genres: genres.slice(0, 3), moods: moods.slice(0, 3) };
}
const primaryGenre = id => artistTags(id).genres[0] || "untagged";
const artistFans = id => { const lf = lfCache()[id]; return lf?.listeners ?? dzCache()[id] ?? null; };
const fanSource = () => store.getItem("lastfm_key") ? "Last.fm listeners" : "Deezer fans";

// ---------------- Data load ----------------
const S = { top: {}, artists: {}, recent: [], history: [], saved: null, savedErr: null, range: "medium_term", view: "overview", enriched: false };

async function loadAll() {
  progress(0.05, "Loading your Spotify data…");
  const jobs = [];
  for (const r of RANGES) {
    jobs.push(topItems("tracks", r).then(v => S.top[r] = v));
    jobs.push(topItems("artists", r).then(v => S.artists[r] = v));
  }
  jobs.push(sp("/me/player/recently-played?limit=50").then(d => { S.recent = d.items; S.history = mergeHistory(d.items); }));
  await Promise.all(jobs);
  render();

  if (hasScope("user-library-read")) {
    savedTracks().then(v => { S.saved = v; if (S.view === "habits") render(); })
      .catch(e => { S.savedErr = e.message; if (S.view === "habits") render(); });
  }

  // Artists to tag: every top artist plus the main artist of every top track and recent play.
  const map = new Map();
  for (const r of RANGES) {
    S.artists[r].forEach(a => map.set(a.id, { id: a.id, name: a.name }));
    S.top[r].forEach(t => map.set(t.artists[0].id, { id: t.artists[0].id, name: t.artists[0].name }));
  }
  S.recent.forEach(p => map.set(p.track.artists[0].id, { id: p.track.artists[0].id, name: p.track.artists[0].name }));
  const list = [...map.values()];
  const missing = list.filter(a => !(a.id in mbCache())).length;
  if (missing) progress(0.1, `Looking up genres for ${missing} artists. The first time takes a few minutes; after that it's cached.`);
  await enrichArtists(list, (d, n) => {
    progress(0.1 + 0.9 * d / n, `Looking up genres and popularity: ${d} of ${n} artists`);
    if (d % 20 === 0 && !["lists", "habits"].includes(S.view)) render();
  });
  S.enriched = true;
  progress(null);
  render();
}
function progress(frac, text) {
  $("progress").hidden = frac === null;
  if (frac !== null) { $("progBar").style.width = Math.round(frac * 100) + "%"; $("progText").textContent = text; }
}

// ---------------- Analysis ----------------
const rankWeight = (i, n) => (n - i) / n; // #1 = 1.0, last = ~0

function genreShares(range) {
  const arts = S.artists[range] || [];
  const w = {}; let total = 0;
  arts.forEach((a, i) => {
    const g = artistTags(a.id).genres;
    if (!g.length) return;
    const rw = rankWeight(i, arts.length), split = [1, 0.6, 0.4].slice(0, g.length), ss = split.reduce((x, y) => x + y, 0);
    g.forEach((name, j) => { w[name] = (w[name] || 0) + rw * split[j] / ss; total += rw * split[j] / ss; });
  });
  return Object.entries(w).map(([name, v]) => ({ name, share: v / total })).sort((a, b) => b.share - a.share);
}
function moodShares(range) {
  const arts = S.artists[range] || [];
  const w = {}; let total = 0;
  arts.forEach((a, i) => artistTags(a.id).moods.forEach(m => { const rw = rankWeight(i, arts.length); w[m] = (w[m] || 0) + rw; total += rw; }));
  return Object.entries(w).map(([name, v]) => ({ name, share: v / total })).sort((a, b) => b.share - a.share);
}
function taggedCoverage(range) {
  const arts = S.artists[range] || [];
  return arts.length ? arts.filter(a => artistTags(a.id).genres.length).length / arts.length : 0;
}

// ---------------- Rendering helpers ----------------
const tipEl = () => $("tip");
function bindTips(root) {
  root.querySelectorAll("[data-tip]").forEach(el => {
    el.addEventListener("mousemove", e => { const t = tipEl(); t.hidden = false; t.innerHTML = el.dataset.tip; t.style.left = Math.min(e.clientX + 14, innerWidth - 300) + "px"; t.style.top = (e.clientY + 14) + "px"; });
    el.addEventListener("mouseleave", () => tipEl().hidden = true);
  });
}
function hbars(rows, { fmt = pct, max } = {}) {
  const m = max ?? Math.max(...rows.map(r => r.value), 1e-9);
  return `<div class="hbars">${rows.map(r => `
    <div class="name" title="${esc(r.name)}">${esc(r.name)}</div>
    <div class="track" data-tip="${esc(r.tip || `<b>${esc(r.name)}</b><br>${fmt(r.value)}`)}"><div class="fill" style="width:${(r.value / m * 100).toFixed(1)}%;${r.color ? "background:" + r.color : ""}"></div></div>
    <div class="val">${fmt(r.value)}</div>`).join("")}</div>`;
}
function tiles(list) { return `<div class="tiles">${list.map(t => `<div class="tile"><div class="l">${esc(t.l)}</div><div class="v">${esc(t.v)}</div>${t.s ? `<div class="l">${esc(t.s)}</div>` : ""}</div>`).join("")}</div>`; }
function trackRow(n, t, right) {
  const img = t.album?.images?.at(-1)?.url || "";
  return `<li><span class="n">${n}</span><img src="${esc(img)}" alt=""><div style="min-width:0"><div class="t"><a href="${esc(t.external_urls?.spotify || "#")}" target="_blank">${esc(t.name)}</a></div><div class="a">${esc(t.artists.map(a => a.name).join(", "))} · ${esc(t.album?.name || "")}</div></div><span class="r">${right}</span></li>`;
}
function artistChip(a, extra = "") {
  const img = a.images?.at(-1)?.url;
  return `<span class="chip">${img ? `<img src="${esc(img)}" alt="">` : ""}${esc(a.name)}${extra ? `<span class="muted small">${esc(extra)}</span>` : ""}</span>`;
}
const waiting = what => `<p class="muted">${what} will appear once the genre lookup finishes.</p>`;

// ---------------- Views ----------------
function viewOverview() {
  const r = S.range, g = genreShares(r).slice(0, 15), m = moodShares(r).slice(0, 10);
  const cov = taggedCoverage(r);
  const hasLf = !!store.getItem("lastfm_key");
  let h = `<div class="grid2"><div class="card"><h3>Your top genres · ${RANGE_LABEL[r]}</h3>`;
  h += g.length ? hbars(g.map(x => ({ name: x.name, value: x.share }))) : waiting("Genres");
  h += `<p class="note">Each of your top artists adds weight to its genres, with higher-ranked artists counting more. ${pct(cov)} of your top artists have genre tags.</p></div>`;
  h += `<div class="card"><h3>Moods</h3>`;
  if (m.length) h += hbars(m.map(x => ({ name: x.name, value: x.share, color: "var(--series-7)" })));
  else h += `<p class="muted">${hasLf ? (S.enriched ? "No mood tags found for these artists." : waiting("Moods")) : "Moods come from Last.fm tags. Add a free Last.fm API key in Settings to turn this on."}</p>`;
  h += `</div></div>`;

  // Genre families: which of your top artists sit in each top genre.
  const arts = S.artists[r] || [];
  const top6 = g.slice(0, 6);
  if (top6.length) {
    h += `<div class="card"><h3>Who's behind each genre</h3><div class="grid3">`;
    for (const x of top6) {
      const who = arts.filter(a => artistTags(a.id).genres.includes(x.name)).slice(0, 6);
      h += `<div><b>${esc(x.name)}</b> <span class="muted small">${pct(x.share)}</span><div class="chips" style="margin-top:8px">${who.map(a => artistChip(a)).join("")}</div></div>`;
    }
    h += `</div></div>`;
  }
  return h;
}

function viewMap() {
  const r = S.range, tracks = S.top[r] || [];
  if (!tracks.length) return `<p class="muted">No top tracks for this period.</p>`;
  // Group tracks by the main artist's primary genre. Bubble size = rank weight (Spotify doesn't share play counts).
  const groups = {};
  tracks.forEach((t, i) => {
    const g = primaryGenre(t.artists[0].id);
    (groups[g] ||= []).push({ t, rank: i + 1, value: 0.15 + rankWeight(i, tracks.length) });
  });
  const ordered = Object.entries(groups).sort((a, b) => b[1].reduce((s, x) => s + x.value, 0) - a[1].reduce((s, x) => s + x.value, 0));
  const named = ordered.filter(([g]) => g !== "untagged");
  const colorOf = {}; named.slice(0, 7).forEach(([g], i) => colorOf[g] = SERIES[i]);
  const legend = named.slice(0, 7).map(([g]) => `<span><i class="dot" style="background:${colorOf[g]}"></i>${esc(g)}</span>`).join("") + `<span><i class="dot" style="background:var(--other)"></i>Other / untagged</span>`;
  setTimeout(() => drawPack(ordered, colorOf), 0);
  return `<div class="card"><h3>Your top ${tracks.length} songs, grouped by genre · ${RANGE_LABEL[r]}</h3>
    <div class="legend">${legend}</div><svg id="mapSvg"></svg>
    <p class="note">Each bubble is a song. Bigger bubbles are higher in your top list, because Spotify ranks by how much you play but doesn't share exact play counts. Hover a bubble for details.</p></div>`;
}
function drawPack(ordered, colorOf) {
  if (typeof d3 === "undefined") return;
  const svg = d3.select("#mapSvg"); if (svg.empty()) return;
  const W = svg.node().clientWidth || 900, H = Math.max(520, W * 0.7);
  svg.attr("viewBox", `0 0 ${W} ${H}`);
  const root = d3.hierarchy({ children: ordered.map(([g, items]) => ({ genre: g, children: items })) }).sum(d => d.value || 0);
  d3.pack().size([W, H]).padding(d => d.depth === 0 ? 10 : 2)(root);
  const tip = tipEl();
  svg.selectAll("circle.group").data(root.children).join("circle").attr("class", "group").attr("cx", d => d.x).attr("cy", d => d.y).attr("r", d => d.r);
  svg.selectAll("circle.leaf").data(root.leaves()).join("circle").attr("class", "leaf")
    .attr("cx", d => d.x).attr("cy", d => d.y).attr("r", d => Math.max(d.r, 4))
    .attr("fill", d => colorOf[d.parent.data.genre] || "var(--other)")
    .on("mousemove", (e, d) => { tip.hidden = false; tip.innerHTML = `<b>${esc(d.data.t.name)}</b><br>${esc(d.data.t.artists.map(a => a.name).join(", "))}<br>#${d.data.rank} in your top list<br><span class="muted">${esc(d.parent.data.genre)}</span>`; tip.style.left = Math.min(e.clientX + 14, innerWidth - 300) + "px"; tip.style.top = (e.clientY + 14) + "px"; })
    .on("mouseleave", () => tip.hidden = true)
    .on("click", (e, d) => window.open(d.data.t.external_urls.spotify, "_blank"));
  svg.selectAll("text").data(root.children.filter(d => d.r > 45)).join("text").attr("x", d => d.x).attr("y", d => d.y - d.r + 16).text(d => d.data.genre);
}

function viewShift() {
  const [sa, ma, la] = RANGES.map(r => S.artists[r] || []);
  const ids = arr => new Set(arr.map(a => a.id));
  const sIds = ids(sa), lIds = ids(la), s50 = ids(sa.slice(0, 50)), m50 = ids(ma.slice(0, 50)), l50 = ids(la.slice(0, 50));
  const newObs = sa.slice(0, 50).filter(a => !lIds.has(a.id)).slice(0, 12);
  const fading = la.slice(0, 50).filter(a => !sIds.has(a.id)).slice(0, 12);
  const staples = la.filter(a => s50.has(a.id) && m50.has(a.id) && l50.has(a.id)).slice(0, 12);
  let h = `<div class="grid3">
    <div class="card"><h3>New obsessions</h3><p class="muted small">In your last-4-weeks top 50, but not in your top 100 for the year.</p><div class="chips">${newObs.map(a => artistChip(a)).join("") || '<span class="muted">None. Your taste is steady!</span>'}</div></div>
    <div class="card"><h3>Fading out</h3><p class="muted small">In your top 50 for the year, but not in your top 100 for the last 4 weeks.</p><div class="chips">${fading.map(a => artistChip(a)).join("") || '<span class="muted">None.</span>'}</div></div>
    <div class="card"><h3>All-time staples</h3><p class="muted small">In your top 50 for all three periods.</p><div class="chips">${staples.map(a => artistChip(a)).join("") || '<span class="muted">None yet.</span>'}</div></div>
  </div>`;
  const gs = Object.fromEntries(genreShares("short_term").map(x => [x.name, x.share]));
  const gl = Object.fromEntries(genreShares("long_term").map(x => [x.name, x.share]));
  const names = [...new Set([...Object.keys(gs), ...Object.keys(gl)])];
  const deltas = names.map(n => ({ name: n, d: (gs[n] || 0) - (gl[n] || 0) })).filter(x => Math.abs(x.d) >= 0.005).sort((a, b) => b.d - a.d);
  const shown = deltas.slice(0, 8).concat(deltas.slice(-8).filter(x => x.d < 0 && !deltas.slice(0, 8).includes(x)));
  h += `<div class="card"><h3>Genres rising and falling</h3><p class="muted small">Share of your listening in the last 4 weeks minus your share over the year, in percentage points.</p>`;
  if (!shown.length) h += S.enriched ? `<p class="muted">Your genre mix hasn't shifted much.</p>` : waiting("Genre changes");
  else {
    const m = Math.max(...shown.map(x => Math.abs(x.d)));
    h += `<div class="legend"><span><i class="dot" style="background:var(--up)"></i>More lately</span><span><i class="dot" style="background:var(--down)"></i>Less lately</span></div><div class="dbars">` + shown.map(x => `
      <div class="name">${esc(x.name)}</div>
      <div class="neg" data-tip="<b>${esc(x.name)}</b><br>4 weeks: ${pct(gs[x.name] || 0)}<br>Year: ${pct(gl[x.name] || 0)}">${x.d < 0 ? `<i style="width:${(-x.d / m * 100).toFixed(1)}%"></i>` : ""}</div>
      <div class="pos" data-tip="<b>${esc(x.name)}</b><br>4 weeks: ${pct(gs[x.name] || 0)}<br>Year: ${pct(gl[x.name] || 0)}">${x.d > 0 ? `<i style="width:${(x.d / m * 100).toFixed(1)}%"></i>` : ""}</div>
      <div class="val">${x.d > 0 ? "+" : "−"}${(Math.abs(x.d) * 100).toFixed(1)}</div>`).join("") + `</div>`;
  }
  return h + `</div>`;
}

function viewEra() {
  const r = S.range, tracks = S.top[r] || [];
  const years = tracks.map(t => parseInt((t.album?.release_date || "").slice(0, 4))).filter(y => y > 1900);
  let h = "";
  if (years.length) {
    const sorted = [...years].sort((a, b) => a - b), median = sorted[Math.floor(sorted.length / 2)];
    const nowY = new Date().getFullYear(), recent = years.filter(y => y >= nowY - 1).length / years.length;
    const span = sorted.at(-1) - sorted[0];
    const step = span > 30 ? 10 : span > 12 ? 5 : 1;
    const bins = {};
    years.forEach(y => { const b = Math.floor(y / step) * step; bins[b] = (bins[b] || 0) + 1; });
    const keys = []; for (let b = Math.floor(sorted[0] / step) * step; b <= sorted.at(-1); b += step) keys.push(b);
    const max = Math.max(...Object.values(bins));
    const label = b => step === 10 ? `${b}s` : step === 5 ? `${b}–${String(b + 4).slice(2)}` : String(b);
    h += tiles([
      { l: "Typical release year", v: median, s: "median of your top songs" },
      { l: "Brand new", v: pct(recent), s: `released ${nowY - 1} or later` },
      { l: "Oldest song in your top list", v: sorted[0] },
    ]);
    h += `<div class="card"><h3>When your music is from · ${RANGE_LABEL[r]}</h3><div class="cols">${keys.map(b => `<div class="c" style="height:${((bins[b] || 0) / max * 100).toFixed(1)}%" data-tip="<b>${label(b)}</b><br>${bins[b] || 0} songs"></div>`).join("")}</div><div class="cols-x">${keys.map(b => `<span>${label(b)}</span>`).join("")}</div></div>`;
  }
  // Loyalty vs variety per time range.
  const rows = RANGES.map(rg => {
    const t = S.top[rg] || [];
    const counts = {}; t.forEach(x => counts[x.artists[0].name] = (counts[x.artists[0].name] || 0) + 1);
    const sortedA = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    return { rg, n: t.length, uniq: sortedA.length, top: sortedA[0], top5: sortedA.slice(0, 5).reduce((s, x) => s + x[1], 0) / (t.length || 1) };
  });
  const cur = rows.find(x => x.rg === r);
  if (cur && cur.n) {
    const variety = cur.uniq / cur.n;
    const verdict = variety > 0.75 ? "Explorer: you spread your listening across lots of artists." : variety > 0.5 ? "Balanced: a core of favourites plus plenty of variety." : "Loyalist: you go deep on a few artists.";
    h += `<div class="card"><h3>Loyalty vs variety</h3><p>${esc(verdict)}</p>` + tiles([
      { l: "Different artists in your top songs", v: `${cur.uniq} / ${cur.n}` },
      { l: "Songs by your top 5 artists", v: pct(cur.top5) },
      { l: "Your most repeated artist", v: cur.top ? cur.top[0] : "-", s: cur.top ? `${cur.top[1]} of your top ${cur.n} songs` : "" },
    ]);
    h += `<h3 style="margin-top:6px">Variety over time</h3>` + hbars(rows.map(x => ({ name: RANGE_LABEL[x.rg], value: x.uniq / (x.n || 1), tip: `<b>${RANGE_LABEL[x.rg]}</b><br>${x.uniq} different artists in ${x.n} top songs` })), { max: 1 });
    h += `<p class="note">Variety = different artists ÷ songs in your top list. Higher means more spread out.</p></div>`;
  }
  return h;
}

function viewHabits() {
  const hist = S.history;
  let h = "";
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
  hist.forEach(p => { const d = new Date(p.at); grid[(d.getDay() + 6) % 7][d.getHours()]++; });
  const max = Math.max(1, ...grid.flat());
  const ramp = typeof d3 !== "undefined" ? d3.interpolateRgb("#21252b", "#338ced") : null;
  const since = hist.length ? new Date(hist[0].at).toLocaleDateString() : "-";
  const hourTotals = Array(24).fill(0); grid.forEach(r => r.forEach((v, i) => hourTotals[i] += v));
  const peakH = hourTotals.indexOf(Math.max(...hourTotals));
  const dayTotals = grid.map(r => r.reduce((a, b) => a + b, 0)), peakD = dayTotals.indexOf(Math.max(...dayTotals));
  const fmtH = x => `${(x % 12) || 12}${x < 12 ? "am" : "pm"}`;
  h += tiles([
    { l: "Plays logged", v: hist.length, s: `since ${since}` },
    { l: "Peak hour", v: hist.length ? fmtH(peakH) : "-" },
    { l: "Busiest day", v: hist.length ? days[peakD] : "-" },
  ]);
  h += `<div class="card"><h3>Listening clock</h3><div class="heat"><div></div>${Array.from({ length: 24 }, (_, i) => `<div class="hl">${i % 3 === 0 ? fmtH(i) : ""}</div>`).join("")}`;
  grid.forEach((row, di) => {
    h += `<div class="lab">${days[di]}</div>` + row.map((v, hi) => `<div class="cell" style="background:${v ? (ramp ? ramp(0.15 + 0.85 * v / max) : "#338ced") : "#1f2023"}" data-tip="<b>${days[di]} ${fmtH(hi)}</b><br>${v} plays"></div>`).join("");
  });
  h += `</div><p class="note">Spotify only shares your last 50 plays, so this page saves them each time you open it. The more often you open it, the fuller this gets. Darker blue means more plays.</p></div>`;

  // Liked but forgotten
  h += `<div class="card"><h3>Liked but forgotten</h3>`;
  if (!hasScope("user-library-read")) {
    h += `<p class="muted">This needs permission to read your Liked Songs.</p><button class="btn" onclick="login()">Grant access</button>`;
  } else if (S.savedErr) {
    h += `<p class="err">Couldn't load your Liked Songs (${esc(S.savedErr)}).</p>`;
  } else if (!S.saved) {
    h += `<p class="muted">Loading your Liked Songs…</p>`;
  } else {
    const active = new Set();
    RANGES.forEach(rg => (S.top[rg] || []).forEach(t => active.add(t.id)));
    hist.forEach(p => active.add(p.id));
    const forgotten = S.saved.filter(s => !active.has(s.track.id)).sort((a, b) => a.added_at < b.added_at ? -1 : 1);
    h += `<p class="muted">${forgotten.length} of your ${S.saved.length} Liked Songs aren't in any of your top lists or recent plays. These are the ones you liked longest ago:</p>`;
    h += `<ol class="tracks">${forgotten.slice(0, 30).map((s, i) => trackRow(i + 1, s.track, "liked " + new Date(s.added_at).toLocaleDateString(undefined, { month: "short", year: "numeric" }))).join("")}</ol>`;
  }
  return h + `</div>`;
}

function viewNiche() {
  const r = S.range, arts = S.artists[r] || [];
  const withFans = arts.map((a, i) => ({ a, i, fans: artistFans(a.id) })).filter(x => x.fans != null);
  if (!withFans.length) return `<div class="card">${waiting("Popularity data")}</div>`;
  const src = fanSource();
  const buckets = [["Under 10k", 0, 1e4], ["10k – 100k", 1e4, 1e5], ["100k – 1M", 1e5, 1e6], ["1M – 10M", 1e6, 1e7], ["Over 10M", 1e7, Infinity]];
  const counts = buckets.map(([name, lo, hi]) => ({ name, value: withFans.filter(x => x.fans >= lo && x.fans < hi).length }));
  const sorted = [...withFans].sort((a, b) => a.fans - b.fans);
  const median = sorted[Math.floor(sorted.length / 2)].fans;
  const nicheShare = withFans.filter(x => x.fans < 1e5).length / withFans.length;
  const verdict = median < 1e5 ? "Underground: most of your artists are small." : median < 1e6 ? "Off the beaten path: mostly mid-sized artists." : median < 5e6 ? "Mix of big names and smaller artists." : "Mainstream: mostly big artists.";
  let h = tiles([
    { l: "Typical artist size", v: fmtNum(median), s: `${src}, median` },
    { l: "Small artists (under 100k)", v: pct(nicheShare), s: "of your top artists" },
    { l: "Verdict", v: verdict.split(":")[0], s: verdict.split(": ")[1] },
  ]);
  h += `<div class="grid2"><div class="card"><h3>Your top artists by size · ${RANGE_LABEL[r]}</h3>${hbars(counts, { fmt: v => String(v) })}<p class="note">Artist size is measured in ${src}.</p></div>`;
  h += `<div class="card"><h3>Your most underground artists</h3><div class="chips">${sorted.slice(0, 10).map(x => artistChip(x.a, fmtNum(x.fans))).join("")}</div>
    <h3 style="margin-top:16px">Your biggest artists</h3><div class="chips">${sorted.slice(-6).reverse().map(x => artistChip(x.a, fmtNum(x.fans))).join("")}</div></div></div>`;
  return h;
}

let listView = "top";
function viewLists() {
  const r = S.range;
  let h = `<div class="seg" style="margin-bottom:12px"><button data-l="top" class="${listView === "top" ? "on" : ""}">Top tracks</button><button data-l="artists" class="${listView === "artists" ? "on" : ""}">Top artists</button><button data-l="recent" class="${listView === "recent" ? "on" : ""}">Last 50 plays</button></div><div class="card">`;
  const ago = iso => { const m = Math.round((Date.now() - new Date(iso)) / 60000); return m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " d ago"; };
  if (listView === "top") h += `<ol class="tracks">${(S.top[r] || []).map((t, i) => trackRow(i + 1, t, esc(primaryGenre(t.artists[0].id)))).join("")}</ol>`;
  else if (listView === "recent") h += `<ol class="tracks">${S.recent.map((p, i) => trackRow(i + 1, p.track, ago(p.played_at))).join("")}</ol>`;
  else h += `<ol class="tracks">${(S.artists[r] || []).map((a, i) => `<li><span class="n">${i + 1}</span><img src="${esc(a.images?.at(-1)?.url || "")}" alt="" style="border-radius:50%"><div style="min-width:0"><div class="t"><a href="${esc(a.external_urls?.spotify || "#")}" target="_blank">${esc(a.name)}</a></div><div class="a">${esc(artistTags(a.id).genres.join(", ") || "no genre tags yet")}</div></div><span class="r">${artistFans(a.id) != null ? fmtNum(artistFans(a.id)) + " fans" : ""}</span></li>`).join("")}</ol>`;
  return h + `</div>`;
}

const VIEWS = { overview: viewOverview, map: viewMap, shift: viewShift, era: viewEra, habits: viewHabits, niche: viewNiche, lists: viewLists };
function render() {
  $("rangeRow").hidden = ["shift", "habits"].includes(S.view);
  try { $("view").innerHTML = VIEWS[S.view](); }
  catch (e) { console.error(e); $("view").innerHTML = `<p class="err">Something went wrong drawing this view: ${esc(e.message)}</p>`; }
  bindTips($("view"));
  $("view").querySelectorAll("[data-l]").forEach(b => b.onclick = () => { listView = b.dataset.l; render(); });
}

// ---------------- Wiring ----------------
$("loginBtn").onclick = login;
$("logout").onclick = logout;
$("settingsBtn").onclick = () => { $("settings").hidden = false; $("lfmKey").value = store.getItem("lastfm_key") || ""; };
$("closeSettings").onclick = () => $("settings").hidden = true;
$("saveSettings").onclick = () => { const v = $("lfmKey").value.trim(); v ? store.setItem("lastfm_key", v) : store.removeItem("lastfm_key"); location.reload(); };
$("clearCache").onclick = () => { ["mb_tags", "dz_fans", "lf_info"].forEach(k => store.removeItem(k)); location.reload(); };
$("tabs").onclick = e => { const b = e.target.closest(".tab"); if (!b) return; document.querySelectorAll(".tab").forEach(x => x.classList.toggle("active", x === b)); S.view = b.dataset.view; tipEl().hidden = true; render(); };
$("range").onclick = e => { const b = e.target.closest("button"); if (!b) return; document.querySelectorAll("#range button").forEach(x => x.classList.toggle("on", x === b)); S.range = b.dataset.r; render(); };
window.addEventListener("resize", () => { if (S.view === "map") render(); });

(async function start() {
  try { await handleRedirect(); } catch (e) { $("loginErr").textContent = e.message; }
  const loggedIn = !!store.getItem("refresh_token");
  $("login").hidden = loggedIn;
  $("app").hidden = $("logout").hidden = $("settingsBtn").hidden = !loggedIn;
  if (!loggedIn) return;
  try { const me = await sp("/me"); $("who").textContent = me.display_name; } catch {}
  try { await loadAll(); }
  catch (e) { progress(null); $("view").innerHTML = `<p class="err">${esc(e.message)}</p>`; }
})();
