// Canvas world map for the static explorer: equirectangular, zero dependencies.
// Handles pan, pinch, wheel, keyboard, stable clusters and view cones for the whole catalog.
const RAD = Math.PI / 180;
const MAX_Z = 6000;
const CELL = 38;          // cluster distance in CSS px at the start of a zoom level
const SINGLES_FROM = 1500; // from this zoom on every camera is drawn on its own

export function createMap(canvas, { colors, onSelect, onView }) {
  const ctx = canvas.getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const view = { cx: 0, cy: 20, z: 1 };
  let w = 1, h = 1, dpr = 1, land = null, cams = [], sel = null, hover = null;
  let places = [];
  let raf = 0, flight = 0, cache = { cams: null, level: -1 }, hits = [];

  const scale = () => Math.max(w / 360, h / 180) * view.z; // px per degree; the map always fills the frame
  const toX = (lon) => (lon - view.cx) * scale() + w / 2;
  const toY = (lat) => (view.cy - lat) * scale() + h / 2;

  function clamp() {
    if (!Number.isFinite(view.z)) view.z = 1;
    if (!Number.isFinite(view.cx)) view.cx = 0;
    if (!Number.isFinite(view.cy)) view.cy = 20;
    view.z = Math.min(MAX_Z, Math.max(1, view.z));
    const hw = Math.min(180, w / scale() / 2), hh = Math.min(90, h / scale() / 2);
    view.cx = Math.min(180 - hw, Math.max(hw - 180, view.cx));
    view.cy = Math.min(90 - hh, Math.max(hh - 90, view.cy));
  }

  // Clusters are built once per zoom level in map coordinates, so they never jump while panning.
  function layout() {
    const level = view.z >= SINGLES_FROM ? 99 : Math.floor(Math.log2(view.z) + 1e-6);
    if (cache.cams === cams && cache.level === level && cache.w === w) return cache.groups;
    const groups = [];
    if (level === 99) {
      const spots = new Map();
      for (const c of cams) {
        const k = `${c.lat},${c.lon}`;
        if (spots.has(k)) spots.get(k).push(c); else spots.set(k, [c]);
      }
      // One station often carries several cameras at one point: fan them out so each can be picked.
      for (const l of spots.values()) l.forEach((c, i) => {
        const r = l.length > 1 ? Math.max(14, l.length * 3.4) : 0, a = (i / l.length) * 2 * Math.PI - Math.PI / 2;
        groups.push({ lon: c.lon, lat: c.lat, dx: Math.cos(a) * r, dy: Math.sin(a) * r, cams: [c] });
      });
    } else {
      const cell = CELL / (Math.max(w / 360, h / 180) * 2 ** level), grid = new Map();
      for (const c of cams) {
        const gx = Math.floor(c.lon / cell), gy = Math.floor(c.lat / cell);
        let best = null, bestD = cell * cell;
        for (let x = gx - 1; x <= gx + 1; x++) for (let y = gy - 1; y <= gy + 1; y++) {
          for (const g of grid.get(`${x}:${y}`) || []) {
            const d = (g.ax - c.lon) ** 2 + (g.ay - c.lat) ** 2;
            if (d < bestD) { bestD = d; best = g; }
          }
        }
        if (!best) {
          best = { ax: c.lon, ay: c.lat, sx: 0, sy: 0, dx: 0, dy: 0, cams: [] };
          groups.push(best);
          const k = `${gx}:${gy}`;
          if (grid.has(k)) grid.get(k).push(best); else grid.set(k, [best]);
        }
        best.sx += c.lon; best.sy += c.lat; best.cams.push(c);
      }
      for (const g of groups) { g.lon = g.sx / g.cams.length; g.lat = g.sy / g.cams.length; }
    }
    cache = { cams, level, w, groups };
    return groups;
  }

  function cone(x, y, c, strong) {
    const col = colors[c.category] || '#fff';
    ctx.globalAlpha = strong ? 0.6 : 0.3;
    ctx.beginPath();
    if (typeof c.azimuthDeg === 'number') {
      const a = (c.azimuthDeg - 90) * RAD, f = ((Number(c.fovDeg) || 60) / 2) * RAD;
      ctx.moveTo(x, y); ctx.arc(x, y, strong ? 40 : 24, a - f, a + f); ctx.closePath();
      ctx.fillStyle = col; ctx.fill();
    } else {
      ctx.arc(x, y, strong ? 12 : 8, 0, 2 * Math.PI);
      ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  function dot(x, y, c, strong) {
    ctx.beginPath(); ctx.arc(x, y, strong ? 6 : 4, 0, 2 * Math.PI);
    ctx.fillStyle = colors[c.category] || '#fff'; ctx.fill();
    ctx.lineWidth = strong ? 2 : 1.2; ctx.strokeStyle = strong ? '#fff' : '#07090E'; ctx.stroke();
  }

  // City names for orientation: biggest first, only where they collide with nothing drawn so far.
  function labels() {
    const taken = [], max = view.z < 2 ? 14 : 40;
    ctx.font = '11px ui-monospace,Menlo,Consolas,monospace'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (const [name, lat, lon] of places) {
      if (taken.length >= max) break;
      const x = toX(lon), y = toY(lat);
      if (x < 4 || x > w - 20 || y < 10 || y > h - 24) continue;
      const box = [x - 6, y - 9, x + 10 + name.length * 6.7, y + 9];
      if (box[2] > w - 44 || taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1])) continue;
      if (hits.some((p) => p.x + p.r > box[0] && p.x - p.r < box[2] && p.y + p.r > box[1] && p.y - p.r < box[3])) continue;
      taken.push(box);
      ctx.fillStyle = 'rgba(207,232,238,.5)'; ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
      ctx.fillStyle = 'rgba(207,232,238,.72)'; ctx.fillText(name, x + 6, y);
    }
  }

  function draw() {
    raf = 0; clamp();
    const s = scale();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0a121b'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(0,240,255,.09)'; ctx.lineWidth = 1; ctx.beginPath();
    const step = view.z > 60 ? 1 : view.z > 8 ? 10 : 30;
    for (let lon = Math.ceil((view.cx - w / s / 2) / step) * step; toX(lon) < w; lon += step) { ctx.moveTo(toX(lon), 0); ctx.lineTo(toX(lon), h); }
    for (let lat = Math.ceil((view.cy - h / s / 2) / step) * step; toY(lat) > 0; lat += step) { ctx.moveTo(0, toY(lat)); ctx.lineTo(w, toY(lat)); }
    ctx.stroke();
    if (land) {
      ctx.setTransform(dpr * s, 0, 0, -dpr * s, dpr * toX(0), dpr * toY(0));
      ctx.fillStyle = '#15293a'; ctx.fill(land);
      ctx.strokeStyle = 'rgba(120,200,215,.38)'; ctx.lineWidth = 0.8 / s; ctx.stroke(land);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    hits = [];
    for (const g of layout()) {
      const x = toX(g.lon) + g.dx, y = toY(g.lat) + g.dy;
      if (x < -40 || x > w + 40 || y < -40 || y > h + 40) continue;
      hits.push({ x, y, g, r: g.cams.length > 1 ? Math.min(19, 9 + Math.log2(g.cams.length)) : 5 });
    }
    labels();
    for (const p of hits) if (p.g.cams.length === 1) cone(p.x, p.y, p.g.cams[0], false);
    for (const p of hits) if (p.g.cams.length === 1) dot(p.x, p.y, p.g.cams[0], p === hover);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const p of hits) {
      const n = p.g.cams.length;
      if (n === 1) continue;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 2 * Math.PI);
      ctx.fillStyle = 'rgba(7,12,20,.92)'; ctx.fill();
      ctx.lineWidth = 1.6; ctx.strokeStyle = '#00F0FF'; ctx.stroke();
      ctx.fillStyle = '#e8f6f9'; ctx.font = '600 11px ui-monospace,Menlo,Consolas,monospace';
      ctx.fillText(n > 999 ? `${(n / 1000).toFixed(1)}k` : String(n), p.x, p.y + 0.5);
    }
    if (sel) {
      const p = hits.find((q) => q.g.cams.length === 1 && q.g.cams[0] === sel);
      const x = p ? p.x : toX(sel.lon), y = p ? p.y : toY(sel.lat);
      cone(x, y, sel, true); dot(x, y, sel, true);
    }
    onView?.({ zoom: view.z, lat: view.cy, lon: view.cx });
  }
  const redraw = () => { if (!raf) raf = requestAnimationFrame(draw); };

  function flyTo(lon, lat, z, ms = 380) {
    cancelAnimationFrame(flight);
    const a = { ...view }, b = { cx: lon, cy: lat, z: Math.min(MAX_Z, Math.max(1, z)) }, t0 = performance.now();
    if (reduce || document.hidden) { Object.assign(view, b); redraw(); return; }
    const tick = (now) => {
      const u = Math.min(1, Math.max(0, (now - t0) / ms)), e = 1 - (1 - u) ** 3;
      view.cx = a.cx + (b.cx - a.cx) * e; view.cy = a.cy + (b.cy - a.cy) * e;
      view.z = Math.exp(Math.log(a.z) + (Math.log(b.z) - Math.log(a.z)) * e);
      redraw();
      if (u < 1) flight = requestAnimationFrame(tick);
    };
    flight = requestAnimationFrame(tick);
  }
  function fit(list, minZ = 1) {
    if (!list.length) return;
    let x0 = 180, x1 = -180, y0 = 90, y1 = -90;
    for (const c of list) { x0 = Math.min(x0, c.lon); x1 = Math.max(x1, c.lon); y0 = Math.min(y0, c.lat); y1 = Math.max(y1, c.lat); }
    const base = Math.max(w / 360, h / 180);
    const z = Math.min((w * 0.72) / Math.max(1e-4, x1 - x0), (h * 0.72) / Math.max(1e-4, y1 - y0)) / base;
    flyTo((x0 + x1) / 2, (y0 + y1) / 2, Math.max(minZ, Math.min(z, SINGLES_FROM * 1.2)));
  }
  function zoomAt(f, x = w / 2, y = h / 2) {
    cancelAnimationFrame(flight);
    const before = view.z, s0 = scale();
    const lon = view.cx + (x - w / 2) / s0, lat = view.cy - (y - h / 2) / s0;
    view.z = Math.min(MAX_Z, Math.max(1, view.z * f));
    const s1 = scale();
    view.cx = lon - (x - w / 2) / s1; view.cy = lat + (y - h / 2) / s1;
    redraw();
    return view.z !== before;
  }

  // ── input ──
  const pts = new Map();
  let moved = false, pinch = 0;
  const at = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const gap = () => { const [a, b] = [...pts.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]); };
  function hit(x, y, touch) {
    let best = null, bestD = Infinity;
    for (const p of hits) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d <= Math.max(touch ? 22 : 10, p.r + 3) && d < bestD) { bestD = d; best = p; }
    }
    return best;
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    cancelAnimationFrame(flight);
    try { canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    if (!pts.size) moved = false;
    pts.set(e.pointerId, at(e));
    if (pts.size === 2) { moved = true; pinch = gap(); }
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = at(e), old = pts.get(e.pointerId);
    if (!old) {
      const n = hit(p[0], p[1], false);
      if (n?.g !== hover?.g) { hover = n; canvas.style.cursor = n ? 'pointer' : ''; canvas.title = n ? (n.g.cams.length > 1 ? `${n.g.cams.length} cameras – click to zoom in` : n.g.cams[0].name) : ''; redraw(); }
      return;
    }
    if (pts.size === 1) {
      const dx = p[0] - old[0], dy = p[1] - old[1];
      if (!moved && Math.hypot(dx, dy) < 5) return;
      moved = true; canvas.classList.add('drag');
      view.cx -= dx / scale(); view.cy += dy / scale();
      pts.set(e.pointerId, p); redraw();
    } else {
      pts.set(e.pointerId, p);
      if (pts.size !== 2) return;
      const d = gap(), [a, b] = [...pts.values()];
      if (pinch > 8 && d > 8) zoomAt(d / pinch, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      pinch = d;
    }
  });
  const end = (e) => {
    if (!pts.delete(e.pointerId)) return;
    if (pts.size === 2) pinch = gap();
    if (pts.size) return;
    canvas.classList.remove('drag');
    if (moved || e.type !== 'pointerup') return;
    const p = hit(...at(e), e.pointerType !== 'mouse');
    if (!p) return;
    if (p.g.cams.length === 1) onSelect(p.g.cams[0]); else fit(p.g.cams, view.z * 1.8);
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('wheel', (e) => {
    // At the outermost zoom, scrolling out moves the page instead of trapping the reader on the map.
    if (e.deltaY > 0 && view.z <= 1) return;
    e.preventDefault();
    const [x, y] = at(e);
    zoomAt(Math.exp(-Math.max(-180, Math.min(180, e.deltaY)) * 0.0028), x, y);
  }, { passive: false });
  canvas.addEventListener('keydown', (e) => {
    const d = 60 / scale();
    if (e.key === '+' || e.key === '=') zoomAt(1.6);
    else if (e.key === '-') zoomAt(1 / 1.6);
    else if (e.key === 'ArrowLeft') view.cx -= d;
    else if (e.key === 'ArrowRight') view.cx += d;
    else if (e.key === 'ArrowUp') view.cy += d;
    else if (e.key === 'ArrowDown') view.cy -= d;
    else return;
    e.preventDefault(); redraw();
  });

  function resize() {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    w = r.width; h = r.height; dpr = Math.min(2.5, devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    draw();
  }
  new ResizeObserver(resize).observe(canvas);
  resize();

  return {
    setLand(rings) {
      land = new Path2D();
      for (const r of rings) {
        for (let i = 0; i < r.length; i += 2) land[i ? 'lineTo' : 'moveTo'](r[i], r[i + 1]);
        land.closePath();
      }
      redraw();
    },
    setPlaces(list) { places = list; redraw(); },
    setCams(list) { cams = list.filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon)); hover = null; redraw(); },
    setSelected(c) { sel = c; redraw(); },
    show(c) { flyTo(c.lon, c.lat, Math.max(view.z, 24)); },
    fit, zoomAt, reset() { flyTo(0, 20, 1); },
    state: () => ({ ...view, clusters: hits.filter((p) => p.g.cams.length > 1).map((p) => p.g.cams.length), singles: hits.filter((p) => p.g.cams.length === 1).length }),
  };
}
