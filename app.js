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
const INKS = ["#2f4b7c", "#a04a2f", "#4c7a46", "#a8801f", "#76507d", "#2c7472", "#8a6a45"];
const PENCIL = "#9b9180";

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
const genresOf = id => {
  const out = [];
  for (const t of (S.tags[id] || [])) if (isGenre(t) && !out.includes(t)) out.push(t);
  return out.slice(0, 2);
};

// ---------------- State & loading ----------------
const S = { top: {}, tags: jget("mb_tags", {}), range: "medium_term", focus: null };

function progress(frac, text) {
  $("progress").hidden = frac === null;
  if (frac !== null) { $("progBar").style.width = Math.round(frac * 100) + "%"; $("progText").textContent = text; }
}

async function loadAll() {
  progress(0.05, "Loading your top songs…");
  await Promise.all(RANGES.map(r => topTracks(r).then(v => S.top[r] = v)));
  draw();
  const seen = new Map();
  // Current range first, so its graph fills in soonest.
  for (const r of [S.range, ...RANGES.filter(x => x !== S.range)])
    S.top[r].forEach(t => seen.set(t.artists[0].id, t.artists[0].name));
  const todo = [...seen].filter(([id]) => !(id in S.tags));
  for (let i = 0; i < todo.length; i++) {
    const [id, name] = todo[i];
    const [tags] = await Promise.all([mbLookup(name), sleep(1100)]); // MusicBrainz allows about 1 request a second
    S.tags[id] = tags;
    progress((i + 1) / todo.length, `Finding genres: ${i + 1} of ${todo.length} artists (first visit only)`);
    if ((i + 1) % 10 === 0 || i === todo.length - 1) { jset("mb_tags", S.tags); draw(); }
  }
  progress(null);
}

// ---------------- Graph ----------------
let sim, posCache = new Map();

function buildGraph(range) {
  const tracks = S.top[range] || [];
  const n = tracks.length || 1;
  const count = {}, weight = {};
  const songs = tracks.map((t, i) => {
    const g = genresOf(t.artists[0].id);
    const w = (n - i) / n;
    g.forEach(x => { count[x] = (count[x] || 0) + 1; weight[x] = (weight[x] || 0) + w; });
    return { id: "s:" + t.id, type: "song", t, rank: i + 1, w, genres: g };
  });
  // Keep genres shared by at least 2 songs (max 30) as hubs so the graph stays readable.
  const hubs = Object.keys(count).filter(g => count[g] >= 2).sort((a, b) => weight[b] - weight[a]).slice(0, 30);
  const hubSet = new Set(hubs);
  const colour = {}; hubs.slice(0, INKS.length).forEach((g, i) => colour[g] = INKS[i]);
  const genreNodes = hubs.map(g => ({ id: "g:" + g, type: "genre", name: g, count: count[g], weight: weight[g] }));
  const links = [];
  songs.forEach(s => {
    s.genres = s.genres.filter(g => hubSet.has(g));
    s.colour = colour[s.genres[0]] || PENCIL;
    s.genres.forEach((g, j) => links.push({ source: s.id, target: "g:" + g, strength: j === 0 ? 0.7 : 0.3 }));
  });
  const nodes = [...genreNodes, ...songs];
  nodes.forEach(d => { const p = posCache.get(d.id); if (p) { d.x = p.x; d.y = p.y; } });
  const totalW = Object.values(weight).reduce((a, b) => a + b, 0) || 1;
  return { nodes, links, hubs, weight, totalW, colour };
}

function draw() {
  const svg = d3.select("#graph");
  const W = svg.node().clientWidth, H = svg.node().clientHeight;
  if (sim) { sim.nodes().forEach(d => posCache.set(d.id, { x: d.x, y: d.y })); sim.stop(); }
  const G = buildGraph(S.range);
  S.graph = G;
  svg.selectAll("*").remove();
  const root = svg.append("g");
  const rOf = d => d.type === "genre" ? 5 + 2.4 * Math.sqrt(d.count) : 3.5 + 5 * d.w;

  const link = root.append("g").selectAll("line").data(G.links).join("line").attr("class", "link");
  const node = root.append("g").selectAll("g").data(G.nodes, d => d.id).join("g").attr("class", d => "node " + d.type);
  node.append("circle").attr("r", rOf).attr("fill", d => d.type === "song" ? d.colour : null);
  node.filter(d => d.type === "genre").append("text")
    .attr("dy", d => -rOf(d) - 5).attr("text-anchor", "middle")
    .style("font-size", d => Math.min(20, 12 + d.count * 0.6) + "px").text(d => d.name);
  const songLabels = node.filter(d => d.type === "song").append("text")
    .attr("x", d => rOf(d) + 4).attr("dy", "0.35em").text(d => d.t.name).style("opacity", 0);

  // Who is connected to whom, for hover highlighting.
  const nb = new Map(G.nodes.map(d => [d.id, new Set([d.id])]));
  G.links.forEach(l => { nb.get(l.source).add(l.target); nb.get(l.target).add(l.source); });

  // Obsidian-like physics: repelling nodes, springy links, gentle pull to the centre.
  sim = d3.forceSimulation(G.nodes)
    .force("link", d3.forceLink(G.links).id(d => d.id).distance(l => 30 + rOf(l.target)).strength(l => l.strength))
    .force("charge", d3.forceManyBody().strength(d => d.type === "genre" ? -150 : -40).distanceMax(500))
    .force("collide", d3.forceCollide(d => rOf(d) + 2))
    .force("x", d3.forceX(W / 2).strength(0.045))
    .force("y", d3.forceY(H / 2).strength(0.06))
    .alphaDecay(0.02).velocityDecay(0.35)
    .alpha(posCache.size ? 0.5 : 1)
    .on("tick", () => {
      link.attr("x1", d => d.source.x).attr("y1", d => d.source.y).attr("x2", d => d.target.x).attr("y2", d => d.target.y);
      node.attr("transform", d => `translate(${d.x},${d.y})`);
    });

  // Zoom & pan; song titles fade in as you zoom.
  let k = 1;
  const zoom = d3.zoom().scaleExtent([0.25, 5]).on("zoom", e => {
    root.attr("transform", e.transform); k = e.transform.k;
    songLabels.style("opacity", d => labelOpacity(d));
  });
  svg.call(zoom).on("dblclick.zoom", null);
  const labelOpacity = d => (S.hot && S.hot.has(d.id)) ? 1 : k > 1.8 ? Math.min(1, (k - 1.8) * 2) : 0;

  // Drag: pin while dragging, let go and it springs back into the web.
  node.call(d3.drag()
    .on("start", (e, d) => { if (!e.active) sim.alphaTarget(0.25).restart(); d.fx = d.x; d.fy = d.y; })
    .on("drag", (e, d) => { d.fx = e.x; d.fy = e.y; })
    .on("end", (e, d) => { if (!e.active) sim.alphaTarget(0); d.fx = null; d.fy = null; }));

  function highlight(id) {
    S.hot = id ? nb.get(id) : null;
    node.classed("dim", d => S.hot && !S.hot.has(d.id)).classed("hot", d => S.hot && d.id === id);
    link.classed("dim", l => S.hot && !(l.source.id === id || l.target.id === id))
        .classed("hot", l => S.hot && (l.source.id === id || l.target.id === id));
    songLabels.style("opacity", d => labelOpacity(d));
  }
  node.on("pointerenter", (e, d) => { if (!S.focus) highlight(d.id); })
      .on("pointerleave", () => { if (!S.focus) highlight(null); })
      .on("click", (e, d) => { e.stopPropagation(); S.focus = d.id; highlight(d.id); showCard(d); });
  svg.on("click", () => { S.focus = null; highlight(null); showCard(null); });

  if (S.focus && nb.has(S.focus)) { highlight(S.focus); showCard(G.nodes.find(d => d.id === S.focus)); }
  else { S.focus = null; showCard(null); }
}

function showCard(d) {
  const card = $("card"), G = S.graph;
  if (!G || !G.nodes.length) { card.hidden = true; return; }
  card.hidden = false;
  if (!d) {
    const top = G.hubs.slice(0, 5);
    card.innerHTML = top.length
      ? `<h2>Mostly ${esc(top[0])}</h2><p class="meta">Your biggest genres, weighted by how high songs sit in your top list:</p><ol>${top.map(g => `<li><span style="color:${G.colour[g] || "inherit"}">●</span> ${esc(g)} · ${Math.round(G.weight[g] / G.totalW * 100)}%</li>`).join("")}</ol>`
      : `<h2>Finding genres…</h2><p class="meta">Songs are linking up to their genres as they're found.</p>`;
  } else if (d.type === "genre") {
    const songs = G.nodes.filter(s => s.type === "song" && s.genres.includes(d.name)).sort((a, b) => a.rank - b.rank);
    card.innerHTML = `<h2>${esc(d.name)}</h2><p class="meta">${songs.length} of your top songs · ${Math.round(d.weight / G.totalW * 100)}% of your listening</p><ol>${songs.slice(0, 8).map(s => `<li><a href="${esc(s.t.external_urls.spotify)}" target="_blank" rel="noopener">${esc(s.t.name)}</a> · ${esc(s.t.artists[0].name)}</li>`).join("")}</ol>`;
  } else {
    const t = d.t;
    card.innerHTML = `<h2>${esc(t.name)}</h2><p class="meta">${esc(t.artists.map(a => a.name).join(", "))} · #${d.rank} in your top songs</p><p class="meta">${d.genres.length ? "Genres: " + esc(d.genres.join(", ")) : "No genre tags found for this artist."}</p><a href="${esc(t.external_urls.spotify)}" target="_blank" rel="noopener">Open in Spotify</a>`;
  }
}

// ---------------- Wiring ----------------
$("loginBtn").onclick = login;
$("logout").onclick = logout;
$("range").onclick = e => {
  const b = e.target.closest("button"); if (!b) return;
  document.querySelectorAll("#range button").forEach(x => x.classList.toggle("on", x === b));
  S.range = b.dataset.r; S.focus = null; posCache = new Map(); draw();
};
let resizeT;
addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(() => S.top[S.range] && draw(), 250); });

(async function start() {
  try { await handleRedirect(); } catch (e) { $("loginErr").textContent = e.message; }
  const loggedIn = !!store.getItem("refresh_token");
  $("login").hidden = loggedIn;
  $("stage").hidden = $("controls").hidden = !loggedIn;
  if (!loggedIn) return;
  try { await loadAll(); }
  catch (e) { progress(null); $("sub").textContent = e.message; }
})();
}
