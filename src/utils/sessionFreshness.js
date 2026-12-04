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
