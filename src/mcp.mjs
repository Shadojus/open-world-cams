// Zero-dependency MCP server: JSON-RPC 2.0 over stdio (newline-delimited).
import { realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { CamIndex, getLiveIndex, coneGeometry, checkCamHealth, loadSources, CATEGORIES } from './index.mjs';

export const PROTOCOL_VERSION = '2024-11-05';

const catProp = { type: 'string', enum: CATEGORIES, description: 'Optional category filter' };
const liveProp = { type: 'boolean', default: false, description: 'Merge live Digitraffic stations (5-minute cache)' };
const clampLimit = (v) => { const n = Math.trunc(Number(v ?? 10)); return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 10; };
export const TOOLS = [
  { name: 'cams_near', description: 'Find officially published public cameras near a coordinate, nearest first.', inputSchema: { type: 'object', properties: { lat: { type: 'number' }, lon: { type: 'number' }, radius_km: { type: 'number', default: 50 }, category: catProp, limit: { type: 'integer', default: 10 }, live: liveProp }, required: ['lat', 'lon'] } },
  { name: 'cams_search', description: 'Search cameras by name, category, country, region, operator or sourceId.', inputSchema: { type: 'object', properties: { q: { type: 'string' }, category: catProp, country: { type: 'string' }, limit: { type: 'integer', default: 10 }, live: liveProp } } },
  { name: 'cam_get', description: 'Get one camera record (operator, licence, attribution, official page URL).', inputSchema: { type: 'object', properties: { id: { type: 'string' }, live: liveProp }, required: ['id'] } },
  { name: 'cam_cone', description: 'GeoJSON viewing-cone polygon for a camera.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, range_km: { type: 'number', default: 1 }, live: liveProp }, required: ['id'] } },
  { name: 'cam_health', description: 'Probe the operator image URL (status only; nothing is stored or re-hosted).', inputSchema: { type: 'object', properties: { id: { type: 'string' }, live: liveProp }, required: ['id'] } },
  { name: 'cam_sources', description: 'List data sources, operators, licences and allowed hosts.', inputSchema: { type: 'object', properties: {} } },
];

export function createHandler({ index = new CamIndex(), healthImpl = checkCamHealth, liveIndexImpl = getLiveIndex } = {}) {
  const text = (obj, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }], ...(isError ? { isError: true } : {}) });
  const resolveIndex = async (a) => (a?.live ? liveIndexImpl({ baseIndex: index }) : index);
  const callTool = async (name, a = {}) => {
    switch (name) {
      case 'cams_near': {
        if (![a.lat, a.lon].every((v) => typeof v === 'number' && Number.isFinite(v)) || Math.abs(a.lat) > 90 || Math.abs(a.lon) > 180) return text({ error: 'lat and lon must be numbers in range' }, true);
        const idx = await resolveIndex(a);
        return text(idx.near(a.lat, a.lon, { radiusKm: a.radius_km ?? 50, category: a.category, limit: clampLimit(a.limit) }));
      }
      case 'cams_search': {
        const idx = await resolveIndex(a);
        return text(idx.search(a.q ?? '', { category: a.category, country: a.country, limit: clampLimit(a.limit) }));
      }
      case 'cam_get': { const idx = await resolveIndex(a); const c = idx.get(a.id); return c ? text(c) : text({ error: 'camera not found' }, true); }
      case 'cam_cone': { const idx = await resolveIndex(a); const c = idx.get(a.id); return c ? text(coneGeometry(c, Math.min(500, Math.max(0.01, a.range_km ?? 1)))) : text({ error: 'camera not found' }, true); }
      case 'cam_health': { const idx = await resolveIndex(a); const c = idx.get(a.id); return c ? text(await healthImpl(c)) : text({ error: 'camera not found' }, true); }
      case 'cam_sources': return text(loadSources());
      default: return null;
    }
  };
  return async function handle(msg) {
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid Request' } };
    const isNote = msg.id === undefined || msg.id === null;
    const ok = (result) => (isNote ? null : { jsonrpc: '2.0', id: msg.id, result });
    const fail = (code, message) => (isNote ? null : { jsonrpc: '2.0', id: msg.id, error: { code, message } });
    switch (msg.method) {
      case 'initialize': return ok({ protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'open-world-cams', version: '1.0.0' } });
      case 'ping': return ok({});
      case 'tools/list': return ok({ tools: TOOLS });
      case 'tools/call': {
        const r = await callTool(msg.params?.name, msg.params?.arguments);
        return r ? ok(r) : fail(-32602, `Unknown tool: ${msg.params?.name}`);
      }
      default: return msg.method.startsWith('notifications/') ? null : fail(-32601, `Method not found: ${msg.method}`);
    }
  };
}

export function serveStdio({ input = process.stdin, output = process.stdout, ...opts } = {}) {
  const handle = createHandler(opts);
  const rl = createInterface({ input });
  const send = (o) => output.write(JSON.stringify(o) + '\n');
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    try { const r = await handle(msg); if (r) send(r); } catch { send({ jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32603, message: 'Internal error' } }); }
  });
  return rl;
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(realpathSync(process.argv[1])).href === pathToFileURL(realpathSync(fileURLToPath(import.meta.url))).href;
  } catch {
    return false;
  }
}

if (isMain()) serveStdio();
