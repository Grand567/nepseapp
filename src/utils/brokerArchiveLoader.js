/**
 * Universal Runtime Loader for Large Broker Archive Seeds
 * ─────────────────────────────────────────────────────────────────────────────
 * Eliminates ~21.5 MB of static JSON JS-bundle bloat from Vite & Capacitor APK
 * while preserving:
 *   1. Instant O(1) in-memory cache after first load
 *   2. Persistent IndexedDB offline cache (24h TTL + stale fallback) in Browser/APK
 *   3. Gzip-compressed runtime fetch from `/api/static-seed/:name`
 *   4. Synchronous/async local disk fallback in Node.js unit test environments
 */

import { idbGet, idbSet } from './indexedDb.js';

const ALLOWED_ARCHIVES = new Set([
  'broker_matrix_latest',
  'broker_matrices_historical',
  'nepse_cumulative_broker_ledger',
  'broker_holdings_alltime',
]);

const memCache = new Map();
const inflight = new Map();
const IDB_TTL_MS = 24 * 60 * 60 * 1000;

function isNodeRuntime() {
  return typeof window === 'undefined' && typeof process !== 'undefined' && Boolean(process.versions?.node);
}

function resolveProxyBaseSafe() {
  if (typeof window === 'undefined') return 'http://127.0.0.1:5000';
  try {
    const lsOverride = window.localStorage?.getItem('nepse_proxy_base');
    if (lsOverride && /^https?:\/\//i.test(lsOverride)) return lsOverride.replace(/\/+$/, '');
  } catch (_) {}
  try {
    const envBase = import.meta?.env?.VITE_PROXY_URL || import.meta?.env?.VITE_API_BASE_URL;
    if (envBase && /^https?:\/\//i.test(envBase)) return String(envBase).replace(/\/+$/, '');
  } catch (_) {}
  try {
    const loc = window.location;
    if (loc && (loc.protocol === 'http:' || loc.protocol === 'https:')) {
      if (loc.hostname === 'localhost' || loc.hostname === '127.0.0.1') {
        return '';
      }
      return loc.origin.replace(/\/+$/, '');
    }
  } catch (_) {}
  return 'https://nepse-proxy-backend.onrender.com';
}

/**
 * Synchronous disk read (Node.js test environment only; returns null in Browser/APK).
 */
export function readArchiveNodeSync(name) {
  if (!ALLOWED_ARCHIVES.has(name)) return null;
  if (memCache.has(name)) return memCache.get(name);
  if (!isNodeRuntime()) return null;
  try {
    const getBuiltin = globalThis.process?.getBuiltinModule;
    if (typeof getBuiltin !== 'function') return null;
    const fsMod = getBuiltin('fs');
    const pathMod = getBuiltin('path');
    const urlMod = getBuiltin('url');
    const filePath = pathMod.resolve(
      pathMod.dirname(urlMod.fileURLToPath(import.meta.url)),
      '..',
      'data',
      `${name}.json`
    );
    if (!fsMod.existsSync(filePath)) return null;
    const parsed = JSON.parse(fsMod.readFileSync(filePath, 'utf8'));
    memCache.set(name, parsed);
    return parsed;
  } catch (_) {
    return null;
  }
}

export function getLoadedArchiveSync(name) {
  if (!ALLOWED_ARCHIVES.has(name)) return null;
  if (memCache.has(name)) return memCache.get(name);
  return readArchiveNodeSync(name);
}

/**
 * Asynchronously loads a broker archive via Memory -> IndexedDB -> Gzipped Express API.
 */
export async function loadBrokerArchive(name) {
  if (!ALLOWED_ARCHIVES.has(name)) return null;
  if (memCache.has(name)) return memCache.get(name);
  if (inflight.has(name)) return inflight.get(name);

  const task = (async () => {
    // 1. Node.js unit-test / SSR fast path
    if (isNodeRuntime()) {
      return readArchiveNodeSync(name);
    }

    const idbKey = `drabyashree_seed_${name}_v1`;
    let staleCached = null;

    // 2. IndexedDB persistent cache (instant offline hydration in Web/APK)
    try {
      const rec = await idbGet(idbKey);
      if (rec && rec.data) {
        staleCached = rec.data;
        const ageMs = Date.now() - Number(rec.ts || 0);
        if (ageMs < IDB_TTL_MS) {
          memCache.set(name, rec.data);
          return rec.data;
        }
      }
    } catch (_) {}

    // 3. Gzip-compressed runtime fetch from Express proxy
    try {
      const base = resolveProxyBaseSafe();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      const res = await fetch(`${base}/api/static-seed/${name}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data === 'object') {
          memCache.set(name, data);
          idbSet(idbKey, { ts: Date.now(), data }).catch(() => {});
          return data;
        }
      }
    } catch (_) {}

    if (staleCached) {
      memCache.set(name, staleCached);
      return staleCached;
    }
    return null;
  })();

  inflight.set(name, task);
  try {
    return await task;
  } finally {
    inflight.delete(name);
  }
}

export const getLoadedBrokerMatrixLatest = () => getLoadedArchiveSync('broker_matrix_latest');
export const loadBrokerMatrixLatest = () => loadBrokerArchive('broker_matrix_latest');
export const loadHistoricalMatrices = () => loadBrokerArchive('broker_matrices_historical');
export const loadCumulativeBrokerLedger = () => loadBrokerArchive('nepse_cumulative_broker_ledger');
export const loadAllTimeHoldings = () => loadBrokerArchive('broker_holdings_alltime');
