// Shared helpers for the live adapters: every upstream response is untrusted input.
import { isApprovedMediaUrl } from '../policy.mjs';

export const MAX_JSON_BYTES = 32 * 1024 * 1024;
const MAX_REDIRECTS = 3;

/** Upstream text as one plain line: no control, bidi-override or line-separator characters. */
export function cleanText(value, max = 200) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ')
    .trim()
    .slice(0, max);
}

async function readJson(res, maxBytes) {
  const reader = res.body?.getReader?.();
  if (!reader) return res.json();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error('response too large');
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * GET a JSON document from an allow-listed host. Redirects are followed only
 * while every hop stays on the allow-list; the (decompressed) body is capped.
 */
export async function fetchJson(url, { headers = {}, fetchImpl = fetch, timeoutMs = 10000, maxBytes = MAX_JSON_BYTES } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    let current = url;
    for (let hop = 0; ; hop++) {
      if (!isApprovedMediaUrl(current)) throw new Error('url not approved');
      const res = await fetchImpl(current, { headers, signal: ctl.signal, redirect: 'manual' });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers?.get?.('location');
        await res.body?.cancel?.().catch(() => {});
        if (!loc || hop >= MAX_REDIRECTS) throw new Error(`HTTP ${res.status} for ${url}`);
        current = new URL(loc, current).toString();
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await readJson(res, maxBytes);
    }
  } finally { clearTimeout(t); }
}
