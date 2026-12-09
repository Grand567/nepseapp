/**
 * Pure quote reconciliation utilities for preventing SSE/poll millisecond flicker
 * (0 vs non-zero point change) and stale prior-session leakage into live views.
 */

export function mergeSseQuoteTick(prevQuote, sseQuote, fallbackStock = null) {
  if (!sseQuote || !(Number(sseQuote.ltp) > 0)) return prevQuote || null;

  const ltp = Number(sseQuote.ltp);
  const sseVol = Number(sseQuote.total_volume ?? 0);
  const sseTurn = Number(sseQuote.total_turnover ?? 0);
  const sseTrades = Number(sseQuote.total_trades ?? 0);
  const sseOpen = Number(sseQuote.open || 0);
  const sseHigh = Number(sseQuote.high || 0);
  const sseLow = Number(sseQuote.low || 0);

  const ssePrevRaw = Number(sseQuote.prev_close || 0);
  const sseChangeRaw = Number(sseQuote.point_change ?? 0);
  const knownPrev = Number(
    (prevQuote?.previousClose > 0 ? prevQuote.previousClose : 0) ||
    (prevQuote?.prevClose > 0 ? prevQuote.prevClose : 0) ||
    (fallbackStock?.prevClose > 0 ? fallbackStock.prevClose : 0) ||
    (fallbackStock?.previousClose > 0 ? fallbackStock.previousClose : 0) ||
    0
  );

  const isSyntheticDepthPrev =
    sseQuote.has_prev_close === false ||
    (ssePrevRaw > 0 && ssePrevRaw === ltp && sseChangeRaw === 0 && knownPrev > 0 && knownPrev !== ltp);

  const resolvedPrevClose = !isSyntheticDepthPrev && ssePrevRaw > 0
    ? ssePrevRaw
    : (knownPrev > 0 ? knownPrev : (ssePrevRaw > 0 ? ssePrevRaw : ltp));

  const resolvedChange = resolvedPrevClose > 0
    ? Number((ltp - resolvedPrevClose).toFixed(2))
    : Number((sseQuote.point_change ?? prevQuote?.change ?? 0));
  const resolvedPChange = resolvedPrevClose > 0
    ? Number(((resolvedChange / resolvedPrevClose) * 100).toFixed(2))
    : Number((sseQuote.p_change ?? prevQuote?.pChange ?? 0));

  const mergedVol = sseVol > 0 ? sseVol : Number(prevQuote?.volume || 0);
  const mergedTurn = sseTurn > 0 ? sseTurn : Number(prevQuote?.turnover || 0);
  const mergedTrades = sseTrades > 0 ? sseTrades : Number(prevQuote?.trades || 0);
  const mergedOpen = sseOpen > 0 ? sseOpen : Number(prevQuote?.open || ltp);
  const mergedHigh = sseHigh > 0 ? Math.max(sseHigh, Number(prevQuote?.high || 0), ltp) : Number(prevQuote?.high || ltp);
  const mergedLow = sseLow > 0
    ? (prevQuote?.low > 0 ? Math.min(sseLow, Number(prevQuote.low), ltp) : Math.min(sseLow, ltp))
    : Number(prevQuote?.low || ltp);

  if (
    prevQuote &&
    prevQuote.ltp === ltp &&
    prevQuote.previousClose === resolvedPrevClose &&
    prevQuote.change === resolvedChange &&
    prevQuote.volume === mergedVol &&
    prevQuote.high === mergedHigh &&
    prevQuote.low === mergedLow
  ) {
    return prevQuote;
  }

  return {
    ...(prevQuote || {}),
    symbol: prevQuote?.symbol || fallbackStock?.symbol || '',
    ltp,
    closePrice: ltp,
    open: mergedOpen,
    high: mergedHigh,
    low: mergedLow,
    prevClose: resolvedPrevClose,
    previousClose: resolvedPrevClose,
    change: resolvedChange,
    pointChange: resolvedChange,
    pChange: resolvedPChange,
    percentageChange: resolvedPChange,
    volume: mergedVol,
    turnover: mergedTurn,
    trades: mergedTrades,
    source: 'sse_live_tick',
    lastUpdatedMs: Date.now()
  };
}

export function reconcileDisplayQuote({
  ltp = 0,
  prevClose = 0,
  change = 0,
  pChange = 0,
  businessDate = '',
  activeSessionDate = '',
  isMarketOpen = false,
} = {}) {
  const cleanLtp = Number(ltp || 0);
  const rawPrev = Number(prevClose || 0);
  const cleanPrev = rawPrev > 0 ? rawPrev : (cleanLtp > 0 ? Number((cleanLtp - Number(change || 0)).toFixed(2)) : 0);

  let resolvedChange = Number(change || 0);
  let resolvedPChange = Number(pChange || 0);
  if (cleanLtp > 0 && cleanPrev > 0) {
    resolvedChange = Number((cleanLtp - cleanPrev).toFixed(2));
    resolvedPChange = Number(((resolvedChange / cleanPrev) * 100).toFixed(2));
  }

  const rowDate = String(businessDate || '').trim().slice(0, 10);
  const sessionDate = String(activeSessionDate || '').trim().slice(0, 10);
  const isStaleSession = Boolean(
    isMarketOpen &&
    /^\d{4}-\d{2}-\d{2}$/.test(rowDate) &&
    /^\d{4}-\d{2}-\d{2}$/.test(sessionDate) &&
    rowDate < sessionDate
  );

  return {
    ltp: cleanLtp,
    prevClose: cleanPrev,
    change: resolvedChange,
    pChange: resolvedPChange,
    businessDate: rowDate,
    isStaleSession,
  };
}

function extractIsoDate(obj) {
  if (!obj || typeof obj !== 'object') return '';
  const raw = obj.asOfDate || obj.date || obj.businessDate || obj.sessionDate || '';
  const s = String(raw).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

export function reconcileMarketIndicesCandidates({
  authoritativeCandidates = [],
  intradayFeed = null,
  todayIso = '',
  isMarketOpen = false,
  cachedIndices = null,
} = {}) {
  const cleanToday = String(todayIso || '').trim().slice(0, 10);

  let authBest = null;
  let authBestDate = '';
  for (const cand of (Array.isArray(authoritativeCandidates) ? authoritativeCandidates : [])) {
    if (!cand || typeof cand !== 'object' || !(Number(cand?.nepse?.value) > 0)) continue;
    const cDate = extractIsoDate(cand);
    if (!authBest || (cDate && (!authBestDate || cDate > authBestDate))) {
      authBest = cand;
      authBestDate = cDate;
    }
  }

  const intradayVal = Number(intradayFeed?.nepse?.value || 0);
  const intradayDate = extractIsoDate(intradayFeed);
  const hasTodayIntraday = Boolean(intradayVal > 0 && (!cleanToday || !intradayDate || intradayDate === cleanToday));

  // If we have a same-day authoritative live or official closing feed, NEVER overwrite value/prevClose/change with intradayFeed
  if (authBest && (!cleanToday || !authBestDate || authBestDate >= cleanToday)) {
    const authNepse = authBest.nepse;
    const authVal = Number(authNepse.value);
    const authHigh = Number(authNepse.high || authVal);
    const authLow = Number(authNepse.low || authVal);
    const mergedHigh = hasTodayIntraday
      ? Math.max(authHigh, Number(intradayFeed.nepse.high || authVal), authVal)
      : authHigh;
    const mergedLow = hasTodayIntraday
      ? Math.min(
          authLow > 0 ? authLow : authVal,
          Number(intradayFeed.nepse.low || authVal) > 0 ? Number(intradayFeed.nepse.low || authVal) : authVal,
          authVal
        )
      : authLow;
    return {
      ...authBest,
      nepse: {
        ...authNepse,
        high: mergedHigh,
        low: mergedLow,
      },
    };
  }

  // Fallback when only intradayFeed exists for today: anchor prevClose to yesterday's close (never today's open if prior close is known)
  if (hasTodayIntraday) {
    const cachedDate = extractIsoDate(cachedIndices);
    const cachedPrevClose = Number(cachedIndices?.nepse?.prevClose || 0);
    const cachedValue = Number(cachedIndices?.nepse?.value || 0);

    let prevClose = 0;
    if (cleanToday && cachedDate === cleanToday && cachedPrevClose > 0) {
      prevClose = cachedPrevClose;
    } else if (authBest && (!cleanToday || (authBestDate && authBestDate < cleanToday)) && Number(authBest.nepse?.value) > 0) {
      prevClose = Number(authBest.nepse.value);
    } else if (cleanToday && cachedDate && cachedDate < cleanToday && cachedValue > 0) {
      prevClose = cachedValue;
    } else {
      prevClose = Number(intradayFeed.nepse.prevClose || 0);
    }

    const change = prevClose > 0
      ? +(intradayVal - prevClose).toFixed(2)
      : Number(intradayFeed.nepse.change || 0);
    const pChange = prevClose > 0
      ? +((change / prevClose) * 100).toFixed(2)
      : Number(intradayFeed.nepse.pChange || 0);

    return {
      ...(authBest || {}),
      ...intradayFeed,
      nepse: {
        ...intradayFeed.nepse,
        value: intradayVal,
        prevClose,
        change,
        pChange,
        high: Math.max(Number(intradayFeed.nepse.high || intradayVal), intradayVal),
        low: Math.min(Number(intradayFeed.nepse.low || intradayVal), intradayVal),
        reconciledWithIntraday: true,
      },
      asOfDate: cleanToday || intradayDate,
      isClosing: !isMarketOpen,
      timestamp: Date.now(),
    };
  }

  return authBest || null;
}
