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

/** A link a visitor may click (never fetched or embedded): public https host, no credentials, port or IP literal. */
export function isSafeExternalUrl(u) {
  if (typeof u !== "string" || u.length > 2048 || /[\x00-\x20\x7f\\]/.test(u)) return false;
  let p;
  try { p = new URL(u); } catch { return false; }
  if (p.protocol !== "https:" || p.username || p.password || p.port) return false;
  const h = p.hostname;
  return h.includes(".") && !/^\[/.test(h) && !/^[\d.]+$/.test(h) && !/\.(localhost|local|internal|lan)\.?$/.test(h);
}

const CATS = ["TRAFFIC","MOUNTAIN","VOLCANO","COAST","OBSERVATORY","PARK","WATERWAY"];
const COLORS = {TRAFFIC:"#00F0FF",MOUNTAIN:"#A78BFA",VOLCANO:"#F97316",COAST:"#38BDF8",OBSERVATORY:"#F472B6",PARK:"#10B981",WATERWAY:"#FACC15"};
const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, text) => {
  const e = document.createElement(tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text != null) e.textContent = text;
  return e;
};
const LIST_MAX = 300;
const state = { cams: [], filtered: [], cats: new Set(CATS), q: "", country: "", sel: null,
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
  for (const c of CATS) {
    const b = el("button", { type: "button", class: "chip", "aria-pressed": "true", "data-cat": c });
    b.style.setProperty("--c", COLORS[c]);
    b.appendChild(el("span", {}, c + " "));
    b.appendChild(el("span", { class: "n" }, "0"));
    b.addEventListener("click", () => {
      if (state.cats.has(c)) state.cats.delete(c); else state.cats.add(c);
      b.setAttribute("aria-pressed", String(state.cats.has(c)));
      refilter();
    });
    box.appendChild(b);
  }
}
function updateCounts() {
  const counts = {};
  for (const c of state.cams) counts[c.category] = (counts[c.category] || 0) + 1;
  for (const b of $("chips").children) b.querySelector(".n").textContent = `(${counts[b.dataset.cat] || 0})`;
}
function refilter() {
  const q = state.q.trim().toLowerCase();
  state.filtered = state.cams.filter((c) =>
    state.cats.has(c.category) && (!state.country || c.country === state.country) &&
    (!q || [c.name, c.country, countryName(c.country), c.operator].some((s) => String(s || "").toLowerCase().includes(q))));
  const n = state.filtered.length;
  $("count").textContent = `${n.toLocaleString("en")} / ${state.cams.length.toLocaleString("en")} CAMS` + (n > LIST_MAX ? ` · first ${LIST_MAX} listed, all on the map` : "");
  renderList(); map.setCams(state.filtered);
}
function renderList() {
  const ul = $("list"); ul.textContent = "";
  for (const c of state.filtered.slice(0, LIST_MAX)) {
    const li = el("li");
    const b = el("button", { type: "button" });
    if (c === state.sel) b.setAttribute("aria-current", "true");
    const sw = el("span", { class: "sw" }); sw.style.background = COLORS[c.category] || "#fff";
    b.append(sw, el("span", {}, `${c.name} — ${countryName(c.country)}`));
    b.addEventListener("click", () => select(c, true));
    li.appendChild(b); ul.appendChild(li);
  }
}

// inspector
function select(c, center) {
  state.sel = c;
  map.setSelected(c);
  if (center) map.show(c);
  renderList(); renderInspector(); renderSnippet();
}
function stopRefresh() { clearInterval(state.refreshTimer); state.refreshTimer = null; if (state.ctl) state.ctl.abort(); }
function bust(u) { return u + (u.includes("?") ? "&" : "?") + "t=" + Date.now(); }

function externalHost(u) { try { return new URL(u).hostname; } catch { return ""; } }

function renderInspector() {
  const c = state.sel; stopRefresh();
  $("insp-empty").hidden = !!c; $("insp-body").hidden = !c;
  if (!c) return;
  $("i-name").textContent = c.name;
  const tag = $("i-cat"); tag.textContent = c.category; tag.style.setProperty("--c", COLORS[c.category] || "#fff");
  const rows = [["Country", countryName(c.country)], ["Coords", `${c.lat}, ${c.lon}`],
    ["Azimuth", typeof c.azimuthDeg === "number" ? `${c.azimuthDeg}°` : "n/a"], ["FOV", `${Number(c.fovDeg) || 60}°`],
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
  if (isApprovedMediaUrl(c.imageUrl)) {
    img = el("img", { referrerpolicy: "no-referrer", loading: "lazy", alt: `Preview: ${c.name}`, src: c.imageUrl });
    img.addEventListener("error", () => { pv.textContent = ""; pv.appendChild(el("p", { class: "muted note" }, "The operator's image is not reachable right now. Try the link below.")); }, { once: true });
    pv.appendChild(img); pv.hidden = false;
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
  $("led-text").textContent = on ? "LIVE" : "OFFLINE";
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
  fetch("land.json").then((r) => r.json()).then((j) => map.setLand(j.rings)).catch(() => {});
  probe();
  try {
    state.cams = await loadCatalog();
  } catch (e) {
    $("count").textContent = "Could not load the camera catalog";
    return;
  }
  const sel = $("country");
  for (const k of [...new Set(state.cams.map((c) => c.country).filter(Boolean))].map((k) => [k, countryName(k)]).sort((a, b) => a[1].localeCompare(b[1], "en"))) sel.appendChild(el("option", { value: k[0] }, k[1]));
  updateCounts(); refilter();
}
init();
