import { formatNptDateIso, getDetailedMarketStatus, getNptMinutesOfDay } from '../../src/utils/nepseCalendar.js';

/**
 * Extracts YYYY-MM-DD from an index array's generatedTime (or fallback date).
 */
export function extractIndexSnapshotDate(items) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const nep = items.find((x) => x?.index === 'NEPSE Index' || x?.id === 58) || items[0];
  const gen = String(nep?.generatedTime || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(gen)) return gen.slice(0, 10);
  const bDate = String(nep?.businessDate || nep?.asOfDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(bDate)) return bDate.slice(0, 10);
  return null;
}

/**
 * Checks whether an index snapshot is stale for `sessionDate` (either from a prior
 * session date or generated before 15:00 NPT on a post-close trading session).
 */
export function isStaleMiddayIndexSnapshot(idx, sessionDate, options = {}) {
  if (!idx || !idx.nepse || !(Number(idx.nepse.value) > 0)) return true;

  const appNow = options.now instanceof Date ? options.now : new Date();
  const todayIso = formatNptDateIso(appNow);
  const targetDate = String(sessionDate || idx.asOfDate || todayIso).slice(0, 10);

  const idxDate = idx.asOfDate ? String(idx.asOfDate).slice(0, 10) : '';
  if (!idxDate || idxDate !== targetDate) {
    return true;
  }

  const ts = idx.timestamp || idx.nepse.timestamp || (idx.updatedAt ? new Date(idx.updatedAt).getTime() : 0);
  if (ts > 0) {
    const tsDate = formatNptDateIso(new Date(ts));
    if (tsDate !== targetDate) {
      return true;
    }
  }

  if (targetDate !== todayIso) return false;

  const currentStatus = options.marketStatus || getDetailedMarketStatus(appNow);
  const nptMinutes = getNptMinutesOfDay(appNow);
  const isPostClose = nptMinutes >= 15 * 60 || (!currentStatus?.isOpen && !currentStatus?.isPreOpen && nptMinutes >= 11 * 60);

  if (isPostClose) {
    if (idx.isIntradayFallback === true && nptMinutes >= 15 * 60 + 5) {
      return true;
    }
    if (idx.isClosing === true) {
      if (ts > 0) {
        const tsMinutes = getNptMinutesOfDay(new Date(ts));
        if (nptMinutes >= 15 * 60 + 5 && tsMinutes < 15 * 60 + 5) {
          return true;
        }
      }
      return false;
    }
    if (ts > 0) {
      const tsMinutes = getNptMinutesOfDay(new Date(ts));
      if (tsMinutes < 15 * 60) {
        return true;
      }
    } else {
      return true;
    }
  }
  return false;
}
