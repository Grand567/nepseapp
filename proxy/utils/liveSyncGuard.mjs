/**
 * Shared backend invariants for session date truth, broker ID sanitization,
 * persistent SQLite bootstrap safety, and cold-boot cache guards.
 */

export function getNptDateIso(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' });
}

export function parseValidBrokerId(val) {
  if (typeof val === 'number') {
    return Number.isFinite(val) && val > 0 ? Math.round(val) : 0;
  }
  const str = String(val ?? '').trim();
  if (!str || !/\d/.test(str)) return 0;
  // Reject values containing non-digit mask tokens like "***" or "--"
  if (/[^0-9]/.test(str)) return 0;
  const parsed = parseInt(str, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function shouldRestoreBootstrapGz({
  existingDbSize = 0,
  existingLatestDate = null,
  seedLatestDate = null,
  appliedStamp = '',
  targetGzSig = '',
  hasPersistentDisk = false,
} = {}) {
  if (existingDbSize < 100_000) return true;
  if (hasPersistentDisk && existingLatestDate && seedLatestDate && existingLatestDate >= seedLatestDate) {
    return false;
  }
  if (!appliedStamp || appliedStamp !== targetGzSig) return true;
  return false;
}

export function shouldSeedBootPriceCache({
  fallbackTradeDate = '',
  currentSessionDate = '',
  isMarketOpenNow = false,
} = {}) {
  const fb = String(fallbackTradeDate || '').slice(0, 10);
  const cur = String(currentSessionDate || '').slice(0, 10);
  if (!fb) return false;
  if (isMarketOpenNow && cur && fb < cur) return false;
  return true;
}

export function isStaleMarketSnapshot(items, todayIso = '') {
  if (!Array.isArray(items) || items.length === 0) return true;
  if (items.every(s => s?.source === 'drabyashree_ledger_db')) return true;
  const cleanToday = String(todayIso || '').trim().slice(0, 10);
  if (!cleanToday) return false;
  let datedCount = 0;
  let hasTodayOrNewer = false;
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const d = String(item.businessDate || item.date || '').trim().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
      datedCount++;
      if (d >= cleanToday) {
        hasTodayOrNewer = true;
        break;
      }
    }
  }
  return datedCount > 0 && !hasTodayOrNewer;
}

export function reconcileLiveQuoteRow(item = {}, {
  todayIso = '',
  isMarketOpen = false,
  resetUntradedPriorSession = false,
} = {}) {
  if (!item || typeof item !== 'object') return item;
  const cleanToday = String(todayIso || '').trim().slice(0, 10);
  const rawDate = String(item.businessDate || item.date || '').trim().slice(0, 10);
  const hasIsoDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate);

  const ltp = Number(item.lastTradedPrice ?? item.lastUpdatedPrice ?? item.ltp ?? item.closePrice ?? 0) || 0;
  const rawPrevClose = Number(item.previousClose ?? item.previousDayClosePrice ?? item.prevClose ?? 0) || 0;
  const isPriorSessionRow = Boolean(isMarketOpen && resetUntradedPriorSession && cleanToday && hasIsoDate && rawDate < cleanToday);

  if (isPriorSessionRow) {
    const settledPrev = ltp > 0 ? ltp : rawPrevClose;
    return {
      ...item,
      ltp: settledPrev,
      closePrice: settledPrev,
      lastTradedPrice: settledPrev,
      lastUpdatedPrice: settledPrev,
      open: settledPrev,
      openPrice: settledPrev,
      high: settledPrev,
      highPrice: settledPrev,
      low: settledPrev,
      lowPrice: settledPrev,
      prevClose: settledPrev,
      previousClose: settledPrev,
      previousDayClosePrice: settledPrev,
      change: 0,
      pointChange: 0,
      pChange: 0,
      percentageChange: 0,
      volume: 0,
      totalTradeQuantity: 0,
      totalTradedQuantity: 0,
      turnover: 0,
      totalTradeValue: 0,
      totalTradedValue: 0,
      trades: 0,
      totalTrades: 0,
      totalTransactions: 0,
      transactions: 0,
      isUntraded: true,
      businessDate: cleanToday,
    };
  }

  const prevClose = rawPrevClose > 0 ? rawPrevClose : ltp;
  const change = (prevClose > 0 && ltp > 0) ? Number((ltp - prevClose).toFixed(2)) : 0;
  const pChange = (prevClose > 0 && ltp > 0) ? Number(((change / prevClose) * 100).toFixed(2)) : 0;
  const vol = Number(item.totalTradeQuantity ?? item.totalTradedQuantity ?? item.volume ?? item.totalVolume ?? 0) || 0;
  const turnover = Number(item.totalTradeValue ?? item.totalTradedValue ?? item.turnover ?? (ltp * vol)) || 0;
  const trades = Number(item.totalTrades ?? item.totalTransactions ?? item.transactions ?? 0) || 0;
  const open = Number(item.openPrice ?? item.open ?? ltp) || ltp;
  const high = Number(item.highPrice ?? item.high ?? ltp) || ltp;
  const low = Number(item.lowPrice ?? item.low ?? ltp) || ltp;

  return {
    ...item,
    ltp,
    closePrice: ltp,
    lastTradedPrice: ltp,
    lastUpdatedPrice: ltp,
    open,
    openPrice: open,
    high,
    highPrice: high,
    low,
    lowPrice: low,
    prevClose,
    previousClose: prevClose,
    previousDayClosePrice: prevClose,
    change,
    pointChange: change,
    pChange,
    percentageChange: pChange,
    volume: vol,
    totalTradeQuantity: vol,
    totalTradedQuantity: vol,
    turnover,
    totalTradeValue: turnover,
    totalTradedValue: turnover,
    trades,
    totalTrades: trades,
    totalTransactions: trades,
    transactions: trades,
    businessDate: hasIsoDate ? rawDate : (cleanToday || rawDate),
  };
}
