import {
  isMarketOpen,
  latestTradingSession,
  formatNptDateIso,
  getAppNow,
} from './nepseCalendar.js';

export function getExpectedSessionDate(date = getAppNow()) {
  const d = date instanceof Date ? date : new Date(date);
  return isMarketOpen(d)
    ? formatNptDateIso(d)
    : latestTradingSession(d, true);
}

/**
 * Verifies that a cached price-history array is both up-to-date (before any synthetic
 * today candle is appended) and free of multi-week gaps from previously stitched caches.
 * @param {Array} cachedHistory
 * @param {string} expectedMinDate
 * @returns {boolean}
 */
export function isCachedPriceHistoryFresh(cachedHistory, expectedMinDate = getExpectedSessionDate()) {
  if (!Array.isArray(cachedHistory) || cachedHistory.length === 0) return false;
  const lastCandle = cachedHistory[cachedHistory.length - 1];
  const lastCachedDate = String(lastCandle?.date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lastCachedDate)) return false;
  if (expectedMinDate && lastCachedDate < expectedMinDate) return false;

  // Reject caches with a >12-day calendar gap in the recent tail (e.g. 2026-10-30 -> 2026-12-11)
  const tailStart = Math.max(0, cachedHistory.length - 10);
  for (let i = tailStart + 1; i < cachedHistory.length; i++) {
    const prevStr = String(cachedHistory[i - 1]?.date || '').slice(0, 10);
    const currStr = String(cachedHistory[i]?.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(prevStr) || !/^\d{4}-\d{2}-\d{2}$/.test(currStr)) continue;
    const prevMs = Date.parse(`${prevStr}T00:00:00Z`);
    const currMs = Date.parse(`${currStr}T00:00:00Z`);
    if (Number.isFinite(prevMs) && Number.isFinite(currMs) && (currMs - prevMs) > 12 * 86400000) {
      return false;
    }
  }
  return true;
}

export function extractPayloadDate(payload) {
  if (!payload || typeof payload !== 'object') return '';
  const raw =
    payload.businessDate ||
    payload.session_date ||
    payload.sessionDate ||
    payload.asOfDate ||
    payload.toDate ||
    payload.date ||
    '';
  const s = String(raw).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

export function isSessionPayloadFresh(
  payload,
  {
    expectedDate = getExpectedSessionDate(),
    allowUndated = false,
    explicitDate = '',
  } = {}
) {
  if (!payload || typeof payload !== 'object') return false;
  const pDate = extractPayloadDate(payload);
  if (explicitDate) {
    const cleanExp = String(explicitDate).trim().slice(0, 10);
    return pDate ? pDate === cleanExp : Boolean(allowUndated);
  }
  if (!pDate) return Boolean(allowUndated);
  return expectedDate ? pDate >= expectedDate : true;
}

export function pickNewestIndicesPayload(candidates = []) {
  if (!Array.isArray(candidates)) return null;
  let best = null;
  let bestDate = '';
  for (const cand of candidates) {
    if (!cand || typeof cand !== 'object' || !(Number(cand?.nepse?.value) > 0)) continue;
    const cDate = extractPayloadDate(cand);
    if (!best) {
      best = cand;
      bestDate = cDate;
      continue;
    }
    if (cDate && (!bestDate || cDate > bestDate)) {
      best = cand;
      bestDate = cDate;
    }
  }
  return best;
}
