// proxy/utils/nepseIndexFallback.mjs
// Authentic local NEPSE Index historical baseline loader for offline/sandbox fallback.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_BASELINE_PATH = path.resolve(__dirname, '../../src/data/nepse_index_baseline.json');

let _cachedBaselineBars = null;

function readJsonSafe(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (_) {}
  return null;
}

/**
 * Loads authentic historical NEPSE index daily OHLCV bars from the verified
 * local baseline dataset and optionally appends the latest verified cached
 * index session if newer than the baseline file's trailing date.
 */
export function loadLocalNepseIndexHistory({
  length = 220,
  baselinePath = DEFAULT_BASELINE_PATH,
  lastKnownMarketPath = null,
  lastGoodNepse = null,
} = {}) {
  const safeLen = Math.min(Math.max(parseInt(String(length || '220'), 10) || 220, 1), 1000);

  let bars = _cachedBaselineBars;
  if (!bars || baselinePath !== DEFAULT_BASELINE_PATH) {
    const raw = readJsonSafe(baselinePath);
    const list = Array.isArray(raw) ? raw : [];
    const normalized = list
      .map((item) => ({
        date: String(item.date || '').slice(0, 10),
        open: Number(item.open || item.close || 0),
        high: Number(item.high || item.close || 0),
        low: Number(item.low || item.close || 0),
        close: Number(item.close || 0),
        volume: Number(item.volume || 0),
        turnover: Number(item.turnover || 0),
        trades: Number(item.trades || 0),
        change: Number(item.change || 0),
        pChange: Number(item.pChange || 0),
        source: 'LOCAL_INDEX_BASELINE_CACHE',
        isCachedFallback: true,
      }))
      .filter((b) => /^\d{4}-\d{2}-\d{2}$/.test(b.date) && b.close > 0)
      .sort((a, b) => a.date.localeCompare(b.date));

    if (baselinePath === DEFAULT_BASELINE_PATH) {
      _cachedBaselineBars = normalized;
    }
    bars = normalized;
  }

  const out = [...bars];
  const lastBaselineDate = out.length > 0 ? out[out.length - 1].date : '';

  // Append verified last_known_market index bar if newer than baseline
  const lkm = readJsonSafe(lastKnownMarketPath);
  const lkmDate = lkm?.date ? String(lkm.date).slice(0, 10) : '';
  if (lkmDate && /^\d{4}-\d{2}-\d{2}$/.test(lkmDate) && lkmDate > lastBaselineDate && Array.isArray(lkm?.indices)) {
    const nep = lkm.indices.find((x) => x.index === 'NEPSE Index' || Number(x.id) === 58);
    const closeVal = Number(nep?.currentValue || nep?.close || 0);
    if (closeVal > 0) {
      out.push({
        date: lkmDate,
        open: Number(nep?.open || nep?.previousClose || closeVal),
        high: Number(nep?.high || closeVal),
        low: Number(nep?.low || closeVal),
        close: closeVal,
        volume: 0,
        turnover: Number(lkm?.turnover || lkm?.totalTurnover || 0),
        trades: 0,
        change: Number(nep?.change || 0),
        pChange: Number(nep?.perChange || 0),
        source: 'LOCAL_INDEX_BASELINE_CACHE',
        isCachedFallback: true,
      });
    }
  } else if (
    lastGoodNepse &&
    Number(lastGoodNepse.value) > 0 &&
    lastGoodNepse.asOfDate &&
    /^\d{4}-\d{2}-\d{2}$/.test(String(lastGoodNepse.asOfDate).slice(0, 10)) &&
    String(lastGoodNepse.asOfDate).slice(0, 10) > lastBaselineDate
  ) {
    const dt = String(lastGoodNepse.asOfDate).slice(0, 10);
    if (!out.some((b) => b.date === dt)) {
      out.push({
        date: dt,
        open: Number(lastGoodNepse.open || lastGoodNepse.prevClose || lastGoodNepse.value),
        high: Number(lastGoodNepse.high || lastGoodNepse.value),
        low: Number(lastGoodNepse.low || lastGoodNepse.value),
        close: Number(lastGoodNepse.value),
        volume: 0,
        turnover: Number(lastGoodNepse.turnover || 0),
        trades: 0,
        change: Number(lastGoodNepse.change || 0),
        pChange: Number(lastGoodNepse.pChange || 0),
        source: 'LOCAL_INDEX_BASELINE_CACHE',
        isCachedFallback: true,
      });
    }
  }

  return out.slice(-safeLen);
}
