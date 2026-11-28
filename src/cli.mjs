#!/usr/bin/env node
// open-world-cams CLI. Commands: near, cam, search, cone, sources, health, serve; flags: --mcp, --json.
import { CamIndex, loadSources, coneGeometry, checkCamHealth, CATEGORIES } from './index.mjs';

const HELP = `open-world-cams — officially published public cameras

Usage:
  open-world-cams near <lat> <lon> [--radius <km>] [--category <CAT>] [--limit <n>]
  open-world-cams cam <id>
  open-world-cams search [query] [--category <CAT>] [--country <CC>] [--limit <n>]
  open-world-cams cone <id> [--range <km>]        GeoJSON viewing cone
  open-world-cams sources
  open-world-cams health <id>                     probe operator image URL (status only)
  open-world-cams serve [--port <n>] [--host <h>] REST API (default 127.0.0.1:8787)
  open-world-cams --mcp                           MCP server on stdio

Flags: --json (machine-readable output)   Categories: ${CATEGORIES.join(' ')}
Imagery is never re-hosted: every record links to the operator's own page/URL.
`;

function parseArgs(argv) {
  const pos = [], opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) opts[k] = v;
      else if (['json', 'mcp', 'help'].includes(k) || i + 1 >= argv.length || argv[i + 1].startsWith('--')) opts[k] = true;
      else opts[k] = argv[++i];
    } else pos.push(a);
  }
  return { pos, opts };
}

const fmt = (c) => `${c.id.padEnd(16)} ${c.category.padEnd(11)} ${c.country}  ${c.name}${c.distanceKm !== undefined ? `  [${c.distanceKm} km]` : ''}\n${' '.repeat(17)}${c.operator} · ${c.license}\n${' '.repeat(17)}${c.imageUrl ?? c.pageUrl}`;

export async function run(argv, { out = (s) => process.stdout.write(s + '\n'), errOut = (s) => process.stderr.write(s + '\n'), index } = {}) {
  const { pos, opts } = parseArgs(argv);
  if (opts.mcp) { const { serveStdio } = await import('./mcp.mjs'); serveStdio(); return -1; }
  const [cmd, ...rest] = pos;
  if (!cmd || opts.help || cmd === 'help') { out(HELP); return cmd || opts.help ? 0 : 1; }
  const idx = index ?? new CamIndex();
  const emit = (data, human) => out(opts.json ? JSON.stringify(data, null, 2) : human);
  const limit = Number.isFinite(Number(opts.limit)) && Number(opts.limit) > 0 ? Math.trunc(Number(opts.limit)) : 10;

  switch (cmd) {
    case 'near': {
      const lat = Number(rest[0]), lon = Number(rest[1]);
      if (rest.length < 2 || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) { errOut('usage: near <lat> <lon> [--radius km]'); return 2; }
      const radiusKm = opts.radius === undefined ? 50 : Number(opts.radius);
      if (!Number.isFinite(radiusKm) || radiusKm < 0) { errOut('invalid --radius'); return 2; }
      const hits = idx.near(lat, lon, { radiusKm, category: opts.category, limit });
      emit(hits, hits.length ? hits.map(fmt).join('\n') : 'no cameras in range');
      return 0;
    }
    case 'cam': {
      const c = idx.get(rest[0]);
      if (!c) { errOut(`camera not found: ${rest[0] ?? ''}`); return 1; }
      emit(c, fmt(c) + `\n${' '.repeat(17)}attribution: ${c.attribution}`);
      return 0;
    }
    case 'search': {
      const hits = idx.search(rest.join(' '), { category: opts.category, country: opts.country, limit });
      emit(hits, hits.length ? hits.map(fmt).join('\n') : 'no matches');
      return 0;
    }
    case 'cone': {
      const c = idx.get(rest[0]);
      if (!c) { errOut(`camera not found: ${rest[0] ?? ''}`); return 1; }
      out(JSON.stringify(coneGeometry(c, opts.range === undefined ? 1 : Number(opts.range)), null, opts.json ? 2 : 0));
      return 0;
    }
    case 'sources': {
      const s = loadSources();
      emit(s, s.sources.map((x) => `${x.id.padEnd(18)} ${x.country}  ${x.operator} · ${x.license}`).join('\n'));
      return 0;
    }
    case 'health': {
      const c = idx.get(rest[0]);
      if (!c) { errOut(`camera not found: ${rest[0] ?? ''}`); return 1; }
      const h = await checkCamHealth(c);
      emit(h, `${h.ok ? 'OK ' : 'FAIL'} ${c.id} status=${h.status ?? '-'} ${h.error ?? h.contentType ?? ''}`);
      return h.ok ? 0 : 1;
    }
    case 'serve': {
      const { listen } = await import('./server.mjs');
      const port = opts.port === undefined ? 8787 : Number(opts.port);
      const host = typeof opts.host === 'string' ? opts.host : '127.0.0.1';
      const srv = await listen({ port, host, index: idx });
      errOut(`open-world-cams listening on http://${host}:${srv.address().port}`);
      return -1;
    }
    default: errOut(`unknown command: ${cmd}\n`); errOut(HELP); return 2;
  }
}

if (process.argv[1] && /cli\.mjs$|open-world-cams$/.test(process.argv[1])) {
  run(process.argv.slice(2)).then((code) => { if (code >= 0) process.exitCode = code; }, (e) => { console.error(String(e?.message ?? e)); process.exitCode = 1; });
}
