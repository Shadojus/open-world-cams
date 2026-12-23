// Open World Cams — Global Optical Telemetry explorer. No deps, no innerHTML with data.
import { createMap } from "./map.js";

export const ALLOWED_CAM_HOSTS = ["tie.digitraffic.fi","weathercam.digitraffic.fi","liikennetilanne.fintraffic.fi","cwwp2.dot.ca.gov","wzmedia.dot.ca.gov","volcanoes.usgs.gov","www.usgs.gov","www.ndbc.noaa.gov","gml.noaa.gov","www.glerl.noaa.gov","www.nps.gov","www.eso.org","archive.eso.org","images.geonet.org.nz","www.geonet.org.nz"];

export function isApprovedMediaUrl(u) {
  if (typeof u !== "string") return false;
  let p;
  try { p = new URL(u); } catch { return false; }
  if (p.protocol !== "https:") return false;
  if (p.username || p.password) return false;
  if (p.port) return false;
  const h = p.hostname;
  if (h.includes(":") || /^\[/.test(h) || /^\d+(\.\d+){0,3}$/.test(h)) return false;
  return ALLOWED_CAM_HOSTS.includes(h);
}

// Open-licensed image feeds of the world catalog, pinned to the operator's own path on shared hosts.
const IMAGE_FEEDS = [
  /^https:\/\/s3-eu-west-1\.amazonaws\.com\/jamcams\.tfl\.gov\.uk\/[\w.-]+\.jpg$/,
  /^https:\/\/www\.hko\.gov\.hk\/wxinfo\/[\w./-]+\.jpg$/,
  /^https:\/\/images\.data\.gov\.sg\/api\/traffic-images\/[\w./-]+\.jpg$/
];
/** Images the page may show: approved hosts plus the pinned open-data feeds. */
export function isEmbeddableImageUrl(u) {
  return isApprovedMediaUrl(u) || (typeof u === "string" && !u.includes("..") && IMAGE_FEEDS.some((re) => re.test(u)));
}

/** A link a visitor may click (never fetched or embedded): public https host, no credentials, port or IP literal. */
export function isSafeExternalUrl(u) {
  if (typeof u !== "string" || u.length > 2048 || /[\x00-\x20\x7f\\]/.test(u)) return false;
  let p;
  try { p = new URL(u); } catch { return false; }
  if (p.protocol !== "https:" || p.username || p.password || p.port) return false;
  const h = p.hostname;
  return h.includes(".") && !/^\[/.test(h) && !/^[\d.]+$/.test(h) && !/\.(localhost|local|internal|lan)\.?$/.test(h);
}

const CATS = ["TRAFFIC","MOUNTAIN","VOLCANO","COAST","OBSERVATORY","PARK","WATERWAY","OTHER"];
const COLORS = {TRAFFIC:"#00F0FF",MOUNTAIN:"#A78BFA",VOLCANO:"#F97316",COAST:"#38BDF8",OBSERVATORY:"#F472B6",PARK:"#10B981",WATERWAY:"#FACC15",OTHER:"#A8B6BF"};
const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, text) => {
  const e = document.createElement(tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text != null) e.textContent = text;
  return e;
};
const LIST_STEP = 200;
const state = { cams: [], filtered: [], places: [], near: null, cats: new Set(), withImage: false, withBearing: false, listMax: LIST_STEP, q: "", country: "", sel: null,
  tab: "npx", refreshTimer: null, live: null, ctl: null };
let map = null;

function initMap() {
  map = createMap($("map"), {
    colors: COLORS,
    onSelect: (c) => select(c, false),
    onView: (v) => { $("readout").textContent = `ZOOM ${v.zoom < 10 ? v.zoom.toFixed(1) : Math.round(v.zoom)}× · ${v.lat.toFixed(1)}°, ${v.lon.toFixed(1)}°`; }
  });
  $("zin").addEventListener("click", () => map.zoomAt(1.8));
  $("zout").addEventListener("click", () => map.zoomAt(1 / 1.8));
  $("zreset").addEventListener("click", () => map.reset());
}

// filters
function buildChips() {
  const box = $("chips");
  // Nothing picked means every category; picking one or more narrows the view to those.
  for (const c of ["ALL", ...CATS]) {
    const b = el("button", { type: "button", class: "chip", "aria-pressed": String(c === "ALL"), "data-cat": c });
    b.style.setProperty("--c", COLORS[c] || "#cfe8ee");
    b.appendChild(el("span", {}, c + " "));
    b.appendChild(el("span", { class: "n" }, "0"));
    b.addEventListener("click", () => {
      if (c === "ALL") state.cats.clear(); else if (!state.cats.delete(c)) state.cats.add(c);
      refilter();
    });
    box.appendChild(b);
  }
}
/** Chip numbers follow the other filters, so they always say what a click would show. */
function updateChips(pool) {
  const counts = { ALL: pool.length };
  for (const c of pool) counts[c.category] = (counts[c.category] || 0) + 1;
  for (const b of $("chips").children) {
    const k = b.dataset.cat;
    b.setAttribute("aria-pressed", String(k === "ALL" ? !state.cats.size : state.cats.has(k)));
    b.querySelector(".n").textContent = (counts[k] || 0).toLocaleString("en");
  }
}
const isSg = (c) => /^sg-lta-\d{4}$/.test(c.id);
const hasImage = (c) => isSg(c) || isEmbeddableImageUrl(c.imageUrl);
const plain = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const NEAR_KM = 100, NEAREST = 12;
function distanceKm(la1, lo1, la2, lo2) {
  const r = Math.PI / 180, a = Math.sin((la2 - la1) * r / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin((lo2 - lo1) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}
function refilter() {
  const words = plain(state.q).split(/\s+/).filter(Boolean);
  const passes = (c) => (!state.country || c.country === state.country) && (!state.withImage || hasImage(c)) &&
    (!state.withBearing || typeof c.azimuthDeg === "number");
  const pool = state.cams.filter((c) => {
    if (!passes(c)) return false;
    if (!words.length) return true;
    c.hay ??= plain(`${c.name} ${c.country} ${countryName(c.country)} ${c.operator}`);
    return words.every((w) => c.hay.includes(w));
  });
  // No camera carries that name, but it may be a city: show what stands around it.
  state.near = null;
  if (words.length && !pool.length) {
    const needle = plain(state.q).trim();
    const hit = state.places.find((p) => plain(p[0]) === needle || plain(p[3]) === needle) || state.places.find((p) => needle.length > 2 && plain(p[0]).startsWith(needle));
    if (hit) {
      const near = state.cams.filter((c) => passes(c)).map((c) => [distanceKm(hit[1], hit[2], c.lat, c.lon), c]).sort((a, b) => a[0] - b[0]);
      const inside = near.filter((x) => x[0] <= NEAR_KM), shown = inside.length ? inside : near.slice(0, NEAREST);
      state.near = inside.length ? `within ${NEAR_KM} km of ${hit[0]}` : shown.length ? `nearest to ${hit[0]}, from ${Math.round(shown[0][0])} km` : null;
      pool.push(...shown.map((x) => x[1]));
    }
  }
  state.filtered = state.cats.size ? pool.filter((c) => state.cats.has(c.category)) : pool;
  state.listMax = LIST_STEP;
  updateChips(pool);
  $("clear").hidden = !(words.length || state.country || state.cats.size || state.withImage || state.withBearing);
  const n = state.filtered.length;
  $("count").textContent = `${n.toLocaleString("en")} / ${state.cams.length.toLocaleString("en")} cameras` + (state.near ? ` · ${state.near}` : "");
  renderList(); map.setCams(state.filtered);
}
function renderList() {
  const ul = $("list"); ul.textContent = "";
  if (!state.filtered.length) ul.append(el("li", { class: "muted note" }, "No camera matches these filters."));
  for (const c of state.filtered.slice(0, state.listMax)) {
    const li = el("li");
    const b = el("button", { type: "button" });
    b.dataset.id = c.id;
    if (c === state.sel) b.setAttribute("aria-current", "true");
    const sw = el("span", { class: "sw" }); sw.style.background = COLORS[c.category] || "#fff";
    b.append(sw, el("span", {}, `${c.name} — ${countryName(c.country)}`));
    b.addEventListener("click", () => select(c, true));
    li.appendChild(b); ul.appendChild(li);
  }
  const rest = state.filtered.length - state.listMax;
  if (rest > 0) {
    const li = el("li"), b = el("button", { type: "button", class: "more" }, `Show ${Math.min(rest, LIST_STEP)} more of ${rest.toLocaleString("en")}`);
    b.addEventListener("click", () => {
      const next = state.listMax, top = ul.scrollTop;
      state.listMax += LIST_STEP; renderList();
      ul.scrollTop = top; ul.children[next]?.firstChild.focus({ preventScroll: true });
    });
    li.appendChild(b); ul.appendChild(li);
  }
}

// inspector
function select(c, center) {
  state.sel = c;
  map.setSelected(c);
  if (center) map.show(c);
  for (const b of $("list").querySelectorAll("button[data-id]")) {
    if (b.dataset.id === c.id) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current");
  }
  renderInspector(); renderSnippet();
  history.replaceState(null, "", `#cam=${encodeURIComponent(c.id)}`);
  // On a phone the details sit above the list: bring them into view after a tap further down.
  const r = $("inspector").getBoundingClientRect();
  if (r.top < 0 || r.top > innerHeight - 160) $("inspector").scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}
/** Opens the camera named in a shared link (#cam=<id>). */
function openFromHash() {
  const id = new URLSearchParams(location.hash.slice(1)).get("cam");
  const c = id && id !== state.sel?.id && state.cams.find((x) => x.id === id);
  if (c) select(c, true);
}
function stopRefresh() { clearInterval(state.refreshTimer); state.refreshTimer = null; if (state.ctl) state.ctl.abort(); }
function bust(u) { return u + (u.includes("?") ? "&" : "?") + "t=" + Date.now(); }

function externalHost(u) { try { return new URL(u).hostname; } catch { return ""; } }

const POINTS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
const compass = (deg) => POINTS[Math.round(deg / 22.5) % 16];

/** Singapore stores every image under a new address, so the current one has to be looked up. */
async function singaporeImage(c) {
  const r = await fetch("https://api.data.gov.sg/v1/transport/traffic-images", { signal: AbortSignal.timeout(10000) });
  const u = (await r.json()).items?.[0]?.cameras?.find((x) => `sg-lta-${x.camera_id}` === c.id)?.image;
  if (!isEmbeddableImageUrl(u)) throw new Error("no current image");
  return u;
}

function renderInspector(fresh = false) {
  const c = state.sel; stopRefresh();
  $("insp-empty").hidden = !!c; $("insp-body").hidden = !c;
  if (!c) return;
  $("i-name").textContent = c.name;
  const tag = $("i-cat"); tag.textContent = c.category; tag.style.setProperty("--c", COLORS[c.category] || "#fff");
  const rows = [["Country", countryName(c.country)], ["Coords", `${c.lat}, ${c.lon}`],
    ["Direction", typeof c.azimuthDeg === "number" ? `${compass(c.azimuthDeg)} (${c.azimuthDeg}°)` : "not published"],
    ...(typeof c.azimuthDeg === "number" ? [["View angle", `${Number(c.fovDeg) || 60}° (assumed)`]] : []),
    ["Operator", c.operator], ["License", c.license], ["Media", c.mediaType]];
  const dl = $("i-dl"); dl.textContent = "";
  for (const [k, v] of rows) { dl.append(el("dt", {}, k), el("dd", {}, v == null ? "—" : String(v))); }
  $("i-attr").textContent = c.attribution || "—";
  const a = $("i-link"); const official = isApprovedMediaUrl(c.pageUrl);
  a.textContent = official ? "Open official page ↗" : `Open external site: ${externalHost(c.pageUrl)} ↗`;
  if (official || isSafeExternalUrl(c.pageUrl)) { a.href = c.pageUrl; a.hidden = false; } else { a.removeAttribute("href"); a.hidden = true; }
  const pv = $("i-preview"); pv.textContent = ""; pv.hidden = true;
  const badge = $("i-badge"), live = $("i-live"); badge.hidden = true; live.hidden = true; live.textContent = "";
  let img = null;
  $("i-refresh").hidden = !hasImage(c);
  if (hasImage(c)) {
    const failed = () => { if (state.sel === c) pv.replaceChildren(el("p", { class: "muted note" }, "The operator's image is not reachable right now. Try the link below.")); };
    img = el("img", { referrerpolicy: "no-referrer", alt: `Current image: ${c.name}`, hidden: "" });
    img.addEventListener("error", failed, { once: true });
    if (isSg(c)) singaporeImage(c).then((u) => { img.src = u; }, failed); else img.src = fresh ? bust(c.imageUrl) : c.imageUrl;
    const wait = el("p", { class: "muted note" }, "Loading image…");
    img.addEventListener("load", () => { wait.remove(); img.hidden = false; }, { once: true });
    pv.append(wait, img); pv.hidden = false;
  } else {
    pv.appendChild(el("p", { class: "muted note" }, "This operator shows the image on its own page only.")); pv.hidden = false;
  }
  if (c.sourceId === "digitraffic-fi" && /^fi-C\d{7}$/.test(c.id)) {
    liveDigitraffic(c, img);
  }
}

async function liveDigitraffic(c, img) {
  const station = c.id.slice(3, 9), preset = c.id.slice(3);
  const ctl = new AbortController(); state.ctl = ctl;
  const to = setTimeout(() => ctl.abort(), 6000);
  const badge = $("i-badge"), live = $("i-live");
  try {
    const r = await fetch(`https://tie.digitraffic.fi/api/weathercam/v1/stations/${station}`, { headers: { "Digitraffic-User": "open-world-cams" }, signal: ctl.signal });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const j = await r.json();
    if (state.sel !== c) return;
    const p = j.properties || {};
    setLed(true);
    badge.className = "badge ok"; badge.textContent = "LIVE — Digitraffic API"; badge.hidden = false;
    live.textContent = "";
    live.append(el("div", {}, `dataUpdatedTime: ${j.dataUpdatedTime || p.dataUpdatedTime || "—"}`),
      el("div", {}, `collectionStatus: ${p.collectionStatus || "—"}`),
      el("div", {}, `presets: ${(p.presets || []).map((x) => x.presentationName || x.name || x.id).filter(Boolean).join(", ") || "—"}`));
    live.hidden = false;
    if (img) {
      const base = c.imageUrl;
      state.refreshTimer = setInterval(() => { img.src = bust(base); }, (Number(c.refreshSeconds) || 600) * 1000);
    }
  } catch (e) {
    if (state.sel !== c) return;
    setLed(false);
    badge.className = "badge"; badge.textContent = "OFFLINE — showing bundled directory"; badge.hidden = false;
  } finally { clearTimeout(to); }
}

function setLed(on) {
  state.live = on;
  $("led").className = "led " + (on ? "on" : "off");
  $("led-text").textContent = on ? "LIVE DATA" : "LIVE DATA OFFLINE";
}
async function probe() {
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch("https://tie.digitraffic.fi/api/weathercam/v1/stations/C01503", { headers: { "Digitraffic-User": "open-world-cams" }, signal: ctl.signal });
    setLed(r.ok);
  } catch { setLed(false); } finally { clearTimeout(to); }
}

// snippets
function snippets() {
  const c = state.sel;
  const lat = c ? c.lat : 60.17, lon = c ? c.lon : 24.94;
  return {
    npx: `npx github:Shadojus/open-world-cams near ${lat} ${lon} --radius 50`,
    curl: `curl "http://localhost:8787/v1/cams/near?lat=${lat}&lon=${lon}&radius_km=50"`,
    MCP: JSON.stringify({ mcpServers: { "world-cams": { command: "npx", args: ["-y", "github:Shadojus/open-world-cams", "--mcp"] } } }, null, 2),
    Python: `pip install "git+https://github.com/Shadojus/open-world-cams#subdirectory=python"\n\nfrom shadojus_world_cams import WorldCams\nprint(WorldCams().near(${lat}, ${lon}, radius_km=50))`
  };
}
function renderSnippet() {
  $("snip").textContent = snippets()[state.tab];
  for (const b of $("tabs").children) b.setAttribute("aria-selected", String(b.dataset.tab === state.tab));
}
function buildTabs() {
  for (const t of ["npx", "curl", "MCP", "Python"]) {
    const b = el("button", { type: "button", role: "tab", "data-tab": t }, t);
    b.addEventListener("click", () => { state.tab = t; renderSnippet(); });
    $("tabs").appendChild(b);
  }
  $("copy").addEventListener("click", async () => {
    const text = $("snip").textContent;
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch {
      const ta = el("textarea"); ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      try { ok = document.execCommand("copy"); } catch { ok = false; }
      ta.remove();
    }
    $("copied").textContent = ok ? "Copied ✓" : "Copy failed";
    setTimeout(() => { $("copied").textContent = ""; }, 2000);
  });
}

const regions = typeof Intl.DisplayNames === "function" ? new Intl.DisplayNames(["en"], { type: "region" }) : null;
function countryName(cc) {
  try { return (/^[A-Z]{2}$/.test(cc) && regions?.of(cc)) || cc || "—"; } catch { return cc; }
}

/** Full catalog (gzipped rows); falls back to the small verified seed when gunzip is unavailable. */
async function loadCatalog() {
  try {
    const r = await fetch("cameras-world.json.gz");
    if (!r.ok) throw new Error("HTTP " + r.status);
    const blob = await r.blob();
    const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
    // Some servers already unpack .gz files on the way, so look at the bytes instead of the name.
    const raw = head[0] === 0x1f && head[1] === 0x8b ? blob.stream().pipeThrough(new DecompressionStream("gzip")) : blob;
    const doc = await new Response(raw).json();
    return doc.cams.map((row) => Object.fromEntries(doc.fields.map((f, i) => [f, row[i]])));
  } catch {
    const r = await fetch("cams.json");
    if (!r.ok) throw new Error("HTTP " + r.status);
    return (await r.json()).cams;
  }
}

async function init() {
  initMap(); buildChips(); buildTabs(); renderSnippet();
  let typing = 0;
  const show = () => { refilter(); if (state.q.trim() || state.country) map.fit(state.filtered); else map.reset(); };
  $("q").addEventListener("input", (e) => { clearTimeout(typing); typing = setTimeout(() => { state.q = e.target.value; show(); }, 180); });
  $("country").addEventListener("change", (e) => { state.country = e.target.value; show(); });
  $("with-image").addEventListener("change", (e) => { state.withImage = e.target.checked; refilter(); });
  $("with-bearing").addEventListener("change", (e) => { state.withBearing = e.target.checked; refilter(); });
  $("clear").addEventListener("click", () => {
    Object.assign(state, { q: "", country: "", withImage: false, withBearing: false }); state.cats.clear();
    $("q").value = ""; $("country").value = ""; $("with-image").checked = false; $("with-bearing").checked = false;
    refilter(); map.reset(); $("q").focus();
  });
  $("i-refresh").addEventListener("click", () => renderInspector(true));
  addEventListener("hashchange", openFromHash);
  fetch("land.json").then((r) => r.json()).then((j) => map.setLand(j.rings)).catch(() => {});
  fetch("places.json").then((r) => r.json()).then((j) => { state.places = j.places; map.setPlaces(j.places); }).catch(() => {});
  probe();
  try {
    state.cams = await loadCatalog();
  } catch (e) {
    $("count").textContent = "Could not load the camera catalog";
    return;
  }
  const sel = $("country");
  for (const k of [...new Set(state.cams.map((c) => c.country).filter(Boolean))].map((k) => [k, countryName(k)]).sort((a, b) => a[1].localeCompare(b[1], "en"))) sel.appendChild(el("option", { value: k[0] }, k[1]));
  refilter(); openFromHash();
}
init();
