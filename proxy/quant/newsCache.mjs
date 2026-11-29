// proxy/quant/newsCache.mjs
// Shared store for scraped news sentiment items.
// Persists real scraped headlines to proxy/data/last_known_news.json when available
// so offline/sandboxed restarts retain authentic previously scraped articles.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const NEWS_SNAPSHOT_PATH = path.resolve(__dirname, '../data/last_known_news.json');

let _cache = [];
let _lastScraped = null;

// Hydrate once on startup from previous real scrape snapshot if present on disk
try {
  if (fs.existsSync(NEWS_SNAPSHOT_PATH)) {
    const parsed = JSON.parse(fs.readFileSync(NEWS_SNAPSHOT_PATH, 'utf8'));
    if (Array.isArray(parsed?.items) && parsed.items.length > 0) {
      _cache = parsed.items;
      _lastScraped = parsed.savedAt || null;
    } else if (Array.isArray(parsed) && parsed.length > 0) {
      _cache = parsed;
    }
  }
} catch (_) {}

/**
 * Replaces the in-memory cache with newly scraped items and persists to disk.
 * @param {object[]} items  Array of news sentiment objects.
 */
export function setNewsCache(items) {
  if (Array.isArray(items) && items.length > 0) {
    _cache = items;
    _lastScraped = new Date().toISOString();
    try {
      fs.mkdirSync(path.dirname(NEWS_SNAPSHOT_PATH), { recursive: true });
      fs.writeFileSync(
        NEWS_SNAPSHOT_PATH,
        JSON.stringify({ savedAt: _lastScraped, count: items.length, items: items.slice(0, 50) }, null, 2),
        'utf8'
      );
    } catch (_) {}
    console.log(`[newsCache] Stored ${items.length} scraped news items (${_lastScraped})`);
  }
}

/**
 * Returns cached news items, newest-first, limited to limit.
 * @param {number} limit
 * @returns {object[]}
 */
export function getNewsCache(limit = 30) {
  return _cache.slice(0, limit);
}

/** True if at least one news item has been scraped or hydrated. */
export function hasNewsCache() {
  return _cache.length > 0;
}

/** ISO timestamp of the last successful scrape, or null if never scraped. */
export function getNewsCacheAge() {
  return _lastScraped;
}
