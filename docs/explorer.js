// Open World Cams — Global Optical Telemetry explorer. No deps, no innerHTML with data.
export const ALLOWED_CAM_HOSTS = ["tie.digitraffic.fi","weathercam.digitraffic.fi","liikennetilanne.fintraffic.fi","cwwp2.dot.ca.gov","wzmedia.dot.ca.gov","volcanoes.usgs.gov","www.usgs.gov","www.ndbc.noaa.gov","gml.noaa.gov","www.glerl.noaa.gov","www.nps.gov","www.wsv.de","www.elwis.de","www.eso.org","archive.eso.org","webkamera.atlas.vegvesen.no","www.vegvesen.no","images.geonet.org.nz","www.geonet.org.nz","www.data.jma.go.jp","www.jma.go.jp","images.drivebc.ca","www.drivebc.ca","www.antarctica.gov.au","images.antarctica.gov.au"];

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

const CATS = ["TRAFFIC","MOUNTAIN","VOLCANO","COAST","OBSERVATORY","PARK","WATERWAY"];
const COLORS = {TRAFFIC:"#00F0FF",MOUNTAIN:"#A78BFA",VOLCANO:"#F97316",COAST:"#38BDF8",OBSERVATORY:"#F472B6",PARK:"#10B981",WATERWAY:"#FACC15"};
const NS = "http://www.w3.org/2000/svg";
const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, text) => {
  const e = document.createElement(tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text != null) e.textContent = text;
  return e;
};
const sv = (tag, attrs = {}) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
};

// Coarse continents [lon,lat]
const LAND = [
  [[-168,66],[-156,71],[-140,70],[-120,70],[-95,72],[-80,70],[-62,60],[-56,52],[-66,44],[-76,38],[-81,31],[-80,25],[-90,29],[-97,26],[-98,18],[-88,16],[-83,9],[-78,8],[-86,13],[-105,20],[-112,29],[-118,34],[-124,40],[-124,48],[-135,58],[-150,60],[-165,60]],
  [[-73,-52],[-70,-18],[-81,-5],[-78,8],[-62,10],[-50,0],[-35,-6],[-40,-22],[-58,-38],[-65,-42],[-68,-54]],
  [[-52,60],[-30,68],[-20,80],[-60,82],[-72,77],[-56,68]],
  [[-10,36],[-9,43],[-2,48],[4,52],[8,56],[12,56],[20,60],[22,66],[30,70],[40,68],[60,70],[100,76],[140,72],[170,70],[180,66],[160,58],[142,52],[130,42],[122,38],[122,30],[110,20],[106,10],[100,14],[104,2],[98,8],[90,22],[80,14],[72,20],[58,24],[48,30],[36,36],[28,36],[22,38],[14,44],[5,43],[-2,37]],
  [[-17,21],[-6,36],[10,37],[32,31],[44,12],[51,12],[40,-4],[40,-15],[33,-26],[20,-35],[12,-18],[9,4],[-8,5],[-17,14]],
  [[114,-22],[130,-12],[142,-11],[153,-26],[147,-38],[135,-35],[115,-34]],
  [[-180,-85],[180,-85],[180,-70],[-180,-70]],
  [[130,31],[142,40],[145,44],[140,36]],
  [[-10,50],[2,51],[-3,58],[-6,56]],
  [[166,-46],[174,-35],[178,-38],[170,-46]]
];

const state = { cams: [], filtered: [], cats: new Set(CATS), q: "", country: "", sel: null,
  view: { cx: 180, cy: 90, z: 1 }, tab: "npx", refreshTimer: null, live: null, ctl: null };
const map = $("map");
const gMk = sv("g");
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

function px(lon, lat) { return [lon + 180, 90 - lat]; }

function buildMap() {
  const gl = sv("g");
  for (const poly of LAND) gl.appendChild(sv("polygon", { class: "land", points: poly.map(([a, b]) => px(a, b).join(",")).join(" ") }));
  for (let lon = -180; lon <= 180; lon += 30) gl.appendChild(sv("line", { class: "grat", x1: lon + 180, x2: lon + 180, y1: 0, y2: 180 }));
  for (let lat = -90; lat <= 90; lat += 30) gl.appendChild(sv("line", { class: "grat" + (lat === 0 ? " eq" : ""), x1: 0, x2: 360, y1: 90 - lat, y2: 90 - lat }));
  map.append(gl, gMk);
  applyView();
}

function clampView() {
  const v = state.view;
  v.z = Math.min(60, Math.max(1, v.z));
  const w = 360 / v.z, h = 180 / v.z;
  v.cx = Math.min(360 - w / 2, Math.max(w / 2, v.cx));
  v.cy = Math.min(180 - h / 2, Math.max(h / 2, v.cy));
}
function applyView() {
  clampView();
  const v = state.view, w = 360 / v.z, h = 180 / v.z;
  map.setAttribute("viewBox", `${v.cx - w / 2} ${v.cy - h / 2} ${w} ${h}`);
  const s = 1 / Math.pow(v.z, 0.6);
  for (const g of gMk.children) {
    g.setAttribute("transform", `translate(${g.dataset.x} ${g.dataset.y}) scale(${s})`);
  }
  $("readout").textContent = `ZOOM ${v.z.toFixed(1)}×`;
}

function wedge(az, fov, r) {
  const t1 = (az - fov / 2) * Math.PI / 180, t2 = (az + fov / 2) * Math.PI / 180;
  const f = (t) => `${(r * Math.sin(t)).toFixed(3)},${(-r * Math.cos(t)).toFixed(3)}`;
  if (fov >= 360) return `M0,${-r} A${r} ${r} 0 1 1 0,${r} A${r} ${r} 0 1 1 0,${-r}Z`;
  return `M0,0 L${f(t1)} A${r} ${r} 0 ${fov > 180 ? 1 : 0} 1 ${f(t2)} Z`;
}

function renderMarkers() {
  gMk.textContent = "";
  for (const c of state.filtered) {
    if (typeof c.lat !== "number" || typeof c.lon !== "number") continue;
    const [x, y] = px(c.lon, c.lat), col = COLORS[c.category] || "#fff";
    const g = sv("g", { class: "mk" + (state.sel === c ? " sel" : ""), tabindex: "0", role: "button", "aria-label": `${c.name}, ${c.country}, ${c.category}` });
    g.dataset.x = x; g.dataset.y = y;
    if (typeof c.azimuthDeg === "number") {
      g.appendChild(sv("path", { class: "cone", d: wedge(c.azimuthDeg, Number(c.fovDeg) || 60, 9), fill: col, stroke: col }));
    } else {
      g.appendChild(sv("circle", { class: "ring", r: 2.6, stroke: col }));
    }
    g.appendChild(sv("circle", { class: "dot", r: 0.9, fill: col }));
    const t = sv("title"); t.textContent = c.name; g.appendChild(t);
    g.addEventListener("click", (e) => { if (!dragMoved) select(c, false); });
    g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(c, false); } });
    gMk.appendChild(g);
  }
  applyView();
}

// pan / zoom
let dragging = false, dragMoved = false, last = null;
function unitsPerPx() {
  const r = map.getBoundingClientRect(), v = state.view;
  return Math.max((360 / v.z) / r.width, (180 / v.z) / r.height);
}
function zoomAt(f, clientX, clientY) {
  const v = state.view, r = map.getBoundingClientRect();
  if (clientX != null) {
    const u = unitsPerPx();
    const mx = v.cx + (clientX - r.left - r.width / 2) * u, my = v.cy + (clientY - r.top - r.height / 2) * u;
    const nz = Math.min(60, Math.max(1, v.z * f)), k = v.z / nz;
    v.cx = mx - (mx - v.cx) * k; v.cy = my - (my - v.cy) * k; v.z = nz;
  } else v.z *= f;
  applyView();
}
function initMapInput() {
  map.addEventListener("wheel", (e) => { e.preventDefault(); zoomAt(e.deltaY < 0 ? 1.25 : 0.8, e.clientX, e.clientY); }, { passive: false });
  map.addEventListener("pointerdown", (e) => { dragging = true; dragMoved = false; last = [e.clientX, e.clientY]; });
  window.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - last[0], dy = e.clientY - last[1];
    if (Math.abs(dx) + Math.abs(dy) > 2) { dragMoved = true; map.classList.add("drag"); }
    if (!dragMoved) return;
    const u = unitsPerPx();
    state.view.cx -= dx * u; state.view.cy -= dy * u; last = [e.clientX, e.clientY]; applyView();
  });
  window.addEventListener("pointerup", () => { dragging = false; map.classList.remove("drag"); setTimeout(() => { dragMoved = false; }, 0); });
  $("zin").addEventListener("click", () => zoomAt(1.5));
  $("zout").addEventListener("click", () => zoomAt(1 / 1.5));
  $("zreset").addEventListener("click", () => { state.view = { cx: 180, cy: 90, z: 1 }; applyView(); });
  map.addEventListener("keydown", (e) => {
    if (e.target !== map) return;
    const u = 20 / state.view.z;
    if (e.key === "+" || e.key === "=") zoomAt(1.5);
    else if (e.key === "-") zoomAt(1 / 1.5);
    else if (e.key === "ArrowLeft") { state.view.cx -= u; applyView(); }
    else if (e.key === "ArrowRight") { state.view.cx += u; applyView(); }
    else if (e.key === "ArrowUp") { state.view.cy -= u; applyView(); }
    else if (e.key === "ArrowDown") { state.view.cy += u; applyView(); }
  });
  map.setAttribute("tabindex", "0");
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
    (!q || [c.name, c.country, c.operator].some((s) => String(s || "").toLowerCase().includes(q))));
  $("count").textContent = `${state.filtered.length} / ${state.cams.length} CAMS`;
  renderList(); renderMarkers();
}
function renderList() {
  const ul = $("list"); ul.textContent = "";
  for (const c of state.filtered.slice(0, 300)) {
    const li = el("li");
    const b = el("button", { type: "button" });
    if (c === state.sel) b.setAttribute("aria-current", "true");
    const sw = el("span", { class: "sw" }); sw.style.background = COLORS[c.category] || "#fff";
    b.append(sw, el("span", {}, `${c.name} — ${c.country}`));
    b.addEventListener("click", () => select(c, true));
    li.appendChild(b); ul.appendChild(li);
  }
}

// inspector
function select(c, center) {
  state.sel = c;
  if (center && typeof c.lat === "number") {
    const [x, y] = px(c.lon, c.lat); state.view.cx = x; state.view.cy = y; if (state.view.z < 4) state.view.z = 4; applyView();
  }
  for (const g of gMk.children) g.classList.toggle("sel", false);
  renderList(); renderMarkers(); renderInspector(); renderSnippet();
}
function stopRefresh() { clearInterval(state.refreshTimer); state.refreshTimer = null; if (state.ctl) state.ctl.abort(); }
function bust(u) { return u + (u.includes("?") ? "&" : "?") + "t=" + Date.now(); }

function renderInspector() {
  const c = state.sel; stopRefresh();
  $("insp-empty").hidden = !!c; $("insp-body").hidden = !c;
  if (!c) return;
  $("i-name").textContent = c.name;
  const tag = $("i-cat"); tag.textContent = c.category; tag.style.setProperty("--c", COLORS[c.category] || "#fff");
  const rows = [["Country", c.country], ["Coords", `${c.lat}, ${c.lon}`],
    ["Azimuth", typeof c.azimuthDeg === "number" ? `${c.azimuthDeg}°` : "n/a"], ["FOV", `${Number(c.fovDeg) || 60}°`],
    ["Operator", c.operator], ["License", c.license], ["Media", c.mediaType]];
  const dl = $("i-dl"); dl.textContent = "";
  for (const [k, v] of rows) { dl.append(el("dt", {}, k), el("dd", {}, v == null ? "—" : String(v))); }
  $("i-attr").textContent = c.attribution || "—";
  const a = $("i-link"); a.textContent = "Open official page ↗";
  if (typeof c.pageUrl === "string" && c.pageUrl.startsWith("https://")) { a.href = c.pageUrl; a.hidden = false; } else { a.removeAttribute("href"); a.hidden = true; }
  const pv = $("i-preview"); pv.textContent = ""; pv.hidden = true;
  const badge = $("i-badge"), live = $("i-live"); badge.hidden = true; live.hidden = true; live.textContent = "";
  let img = null;
  if (isApprovedMediaUrl(c.imageUrl)) {
    img = el("img", { referrerpolicy: "no-referrer", loading: "lazy", alt: `Preview: ${c.name}`, src: c.imageUrl });
    pv.appendChild(img); pv.hidden = false;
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
    npx: `npx @shadojus/open-world-cams near ${lat} ${lon} --radius 50`,
    curl: `curl "http://localhost:8787/v1/cams/near?lat=${lat}&lon=${lon}&radius_km=50"`,
    MCP: JSON.stringify({ mcpServers: { "world-cams": { command: "npx", args: ["-y", "@shadojus/open-world-cams", "--mcp"] } } }, null, 2),
    Python: `pip install shadojus-world-cams\n\nfrom shadojus_world_cams import WorldCams\nprint(WorldCams().near(${lat}, ${lon}, radius_km=50))`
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

async function init() {
  buildMap(); initMapInput(); buildChips(); buildTabs(); renderSnippet();
  $("q").addEventListener("input", (e) => { state.q = e.target.value; refilter(); });
  $("country").addEventListener("change", (e) => { state.country = e.target.value; refilter(); });
  probe();
  try {
    const r = await fetch("cams.json");
    if (!r.ok) throw new Error("HTTP " + r.status);
    const j = await r.json();
    state.cams = Array.isArray(j.cams) ? j.cams : [];
  } catch (e) {
    $("count").textContent = "Could not load cams.json";
    return;
  }
  const sel = $("country");
  for (const k of [...new Set(state.cams.map((c) => c.country).filter(Boolean))].sort()) sel.appendChild(el("option", { value: k }, k));
  updateCounts(); refilter();
}
init();
