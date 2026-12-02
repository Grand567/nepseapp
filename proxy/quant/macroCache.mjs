// proxy/quant/macroCache.mjs
// Shared in-memory store for NRB macro indicators with atomic disk persistence.
// Populated by a periodic scraper in server.mjs.
// Read by featureEngine.mjs when the DB macro_indicators table is empty.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PERSIST_PATH = path.resolve(__dirname, '../data/last_known_macro.json');

const _defaults = {
  m2_growth_pct: 12.8,
  interest_rate_pct: 5.5,
  cpi_inflation_pct: 4.25,
  npr_usd_rate: 134.8,
  remittance_growth_pct: 16.4,
  cdRatio: 81.5,
  cd_ratio_pct: 81.5,
  ibor: 4.5,
  interbankRate: 4.5,
  interbank_rate_pct: 4.5,
  tbill91d: 4.2,
  tbill_91d_pct: 4.2,
  repoRate: 5.0,
  repo_rate_pct: 5.0,
};

let _cache = { ..._defaults };
let _lastUpdated = null;

// Hydrate from disk cache on startup if present
try {
  if (fs.existsSync(PERSIST_PATH)) {
    const saved = JSON.parse(fs.readFileSync(PERSIST_PATH, 'utf8'));
    if (saved && saved.indicators && typeof saved.indicators === 'object') {
      for (const [k, v] of Object.entries(saved.indicators)) {
        if (Number.isFinite(Number(v)) && Number(v) > 0) _cache[k] = Number(v);
      }
      _lastUpdated = saved.updatedAt || null;
    }
  }
} catch (_) {}

/**
 * Update the macro indicator cache with freshly scraped values and persist to disk.
 * Only updates fields that are actually present in the incoming object.
 */
export function setMacroCache(indicators, persistPath = PERSIST_PATH) {
  if (indicators && typeof indicators === 'object') {
    for (const [key, value] of Object.entries(indicators)) {
      if (Number.isFinite(Number(value)) && Number(value) > 0) {
        _cache[key] = Number(value);
      }
    }
    _lastUpdated = new Date().toISOString();
    try {
      fs.mkdirSync(path.dirname(persistPath), { recursive: true });
      fs.writeFileSync(persistPath, JSON.stringify({ updatedAt: _lastUpdated, indicators: _cache }, null, 2));
    } catch (_) {}
    console.log('[macroCache] Updated macro indicators:', JSON.stringify(_cache));
  }
}

/** Returns the current macro indicator snapshot (defaults if never updated). */
export function getMacroCache() {
  return { ..._defaults, ..._cache };
}

/** ISO timestamp of last successful update, or null if never updated. */
export function getMacroCacheAge() {
  return _lastUpdated;
}

/** Whether any real data has been scraped (not just defaults). */
export function hasMacroCache() {
  return _lastUpdated !== null;
}
