/**
 * stockMetrics.js
 * Comprehensive stock valuation, capital structure, and moving average metrics.
 * Computes exact Float Market Cap, 120D/180D Averages (raw & adjusted), ATH, and Market Cap tiers.
 */

import { getCachedStockFundamentals } from './historyCache.js';
import { guessScripBasePrice } from './calculations.js';

/**
 * Computes percentage return over an actual calendar-day lookback (e.g. 365 calendar days = 1 Year),
 * rather than stepping back 365 array indices (which equals ~1.5 years on NEPSE's ~235-session calendar).
 * Expects chronological ascending candles [{ date, close }].
 */
export function computeCalendarPeriodReturn(candles = [], calendarDays = 365) {
  if (!Array.isArray(candles) || candles.length < 2) return null;
  const sorted = [...candles]
    .filter(c => c && Number(c.close || c.ltp || 0) > 0 && (c.date || c.businessDate || c.time))
    .sort((a, b) => String(a.date || a.businessDate || a.time).slice(0, 10).localeCompare(String(b.date || b.businessDate || b.time).slice(0, 10)));
  if (sorted.length < 2) return null;

  const latestBar = sorted[sorted.length - 1];
  const latestClose = Number(latestBar.close || latestBar.ltp || 0);
  const latestIso = String(latestBar.date || latestBar.businessDate || latestBar.time).slice(0, 10);
  const latestMs = Date.parse(`${latestIso}T12:00:00Z`);
  if (!Number.isFinite(latestMs) || latestClose <= 0) return null;

  const targetMs = latestMs - Math.max(1, Number(calendarDays)) * 86400000;
  // Find the closest candle on or before targetMs (if series starts after targetMs, use oldest available only if within 80% coverage)
  let pastBar = null;
  for (let i = sorted.length - 2; i >= 0; i--) {
    const dIso = String(sorted[i].date || sorted[i].businessDate || sorted[i].time).slice(0, 10);
    const ms = Date.parse(`${dIso}T12:00:00Z`);
    if (Number.isFinite(ms) && ms <= targetMs) {
      pastBar = sorted[i];
      break;
    }
  }
  if (!pastBar) {
    // Fallback to earliest available bar only when history covers at least 75% of the requested calendar span
    const firstIso = String(sorted[0].date || sorted[0].businessDate || sorted[0].time).slice(0, 10);
    const firstMs = Date.parse(`${firstIso}T12:00:00Z`);
    const spanDays = Number.isFinite(firstMs) ? (latestMs - firstMs) / 86400000 : 0;
    if (spanDays >= calendarDays * 0.75) {
      pastBar = sorted[0];
    } else {
      return null;
    }
  }

  const pastClose = Number(pastBar.close || pastBar.ltp || 0);
  if (pastClose <= 0) return null;
  const pct = ((latestClose - pastClose) / pastClose) * 100;
  return { pct: Number(pct.toFixed(2)), bull: pct >= 0 };
}

export function calculateStockMetrics(stock = {}, priceHistory = [], adjustedHistory = null) {
  const s = stock || {};
  const ltp = Number(s.ltp || s.marketPrice || s.close || 0);
  const cachedFund = s.symbol ? getCachedStockFundamentals(s.symbol) : null;
  const faceValue = Number(s.faceValue || cachedFund?.faceValue || guessScripBasePrice(s.symbol, 100));
  const rawListed = s.listedShares || s.sharesOutstanding || cachedFund?.listedShares || 0;
  const parsedListed = Number(typeof rawListed === 'string' ? rawListed.replace(/,/g, '').trim() : rawListed) || 0;
  const explicitPubRaw = Number(s.publicShares || cachedFund?.publicShares || 0);
  const explicitPromRaw = Number(s.promoterShares || cachedFund?.promoterShares || 0);
  const rawPaidUp = Number(s.paidUpCapital || cachedFund?.paidUpCapital || 0);
  const sumSplitShares = (explicitPubRaw > 0 && explicitPromRaw > 0) ? Math.round(explicitPubRaw + explicitPromRaw) : 0;
  const paidUpShares = rawPaidUp > 0 && faceValue > 0 ? Math.round(rawPaidUp / faceValue) : 0;
  // Equity shares are whole kitta units; fix fractional API ratios (e.g. marketCap/LTP float math)
  const listedShares = parsedListed > 0
    ? (Number.isInteger(parsedListed)
        ? parsedListed
        : (sumSplitShares > 0 && Math.abs(sumSplitShares - parsedListed) / sumSplitShares < 0.01
            ? sumSplitShares
            : (paidUpShares > 0 && Math.abs(paidUpShares - parsedListed) / paidUpShares < 0.01
                ? paidUpShares
                : Math.round(parsedListed))))
    : (sumSplitShares || paidUpShares || 0);

  // Cascade through all variants of promoter & public float percentages.
  // Never fabricate 0% promoter / 100% public float when promoter filings are missing (null).
  const rawPromoter =
    s.promoterPercentage ??
    s.promoterPct ??
    s.promoter_pct ??
    s.promoterSharePct ??
    s.promoter_share_pct ??
    cachedFund?.promoterPercentage ??
    cachedFund?.promoterSharePct;
  const rawPublic =
    s.publicPercentage ??
    s.publicFloatPct ??
    s.publicPct ??
    s.public_pct ??
    s.publicSharePct ??
    s.public_share_pct ??
    cachedFund?.publicPercentage ??
    cachedFund?.publicSharePct;

  const hasExplicitPromoter =
    rawPromoter !== undefined && rawPromoter !== null && rawPromoter !== '' && !isNaN(Number(rawPromoter));
  const hasExplicitPublic =
    rawPublic !== undefined && rawPublic !== null && rawPublic !== '' && !isNaN(Number(rawPublic)) && Number(rawPublic) > 0;

  let promoterPct = hasExplicitPromoter
    ? Number(rawPromoter)
    : (hasExplicitPublic ? +(100 - Number(rawPublic)).toFixed(2) : null);
  let publicPct = hasExplicitPublic
    ? Number(rawPublic)
    : (promoterPct !== null ? +(100 - promoterPct).toFixed(2) : null);

  // Public float units & promoter units (null when unknown)
  const explicitPubShares = Number(s.publicShares || cachedFund?.publicShares || 0);
  const explicitPromShares = Number(s.promoterShares || cachedFund?.promoterShares || 0);
  const publicShares = explicitPubShares > 0
    ? explicitPubShares
    : (publicPct !== null && listedShares > 0 ? Math.round(listedShares * (publicPct / 100)) : null);
  const promoterShares = hasExplicitPromoter && explicitPromShares > 0
    ? explicitPromShares
    : (promoterPct !== null && listedShares > 0 ? Math.round(listedShares * (promoterPct / 100)) : null);

  // Market Cap (compute dynamically from ltp * listedShares to ensure consistent price basis)
  const dynamicMarketCap = (ltp > 0 && listedShares > 0) ? ltp * listedShares : Number(s.marketCap || 0);
  const marketCap = dynamicMarketCap > 0 ? dynamicMarketCap : Number(s.marketCap || 0);

  // Float Market Cap = Public Shares * LTP (null if public float % is unknown)
  const rawFloatMarketCap =
    publicPct === null
      ? null
      : (publicShares != null && publicShares > 0 && ltp > 0 ? publicShares * ltp : (marketCap * (publicPct / 100)));
  const floatMarketCap =
    rawFloatMarketCap === null ? null : (marketCap > 0 ? Math.min(rawFloatMarketCap, marketCap) : rawFloatMarketCap);

  // Cap Category
  let capCategory = 'Low Cap';
  if (marketCap >= 50000000000) {
    capCategory = 'Large Cap';
  } else if (marketCap >= 10000000000) {
    capCategory = 'Mid Cap';
  }

  // Paid Up Capital (uses dynamic scrip faceValue: Rs. 10 Mutual Funds, Rs. 100 Equities, Rs. 1,000 Debentures)
  const paidUpCapital = Number(s.paidUpCapital || (listedShares * faceValue));

  // PBV (Price to Book Value)
  const bookValue = Number(s.bookValue || s.bv || s.bvps || cachedFund?.bookValue || cachedFund?.bvps || 0);
  const pbv = bookValue > 0 && ltp > 0 ? Number((ltp / bookValue).toFixed(2)) : Number(s.pbv || s.pb || cachedFund?.pbv || 0);

  // PE Ratio
  const eps = Number(s.eps || cachedFund?.eps || 0);
  const pe = eps > 0 && ltp > 0 ? Number((ltp / eps).toFixed(2)) : Number(s.pe || cachedFund?.pe || 0);
  const roe = Number(s.roe || cachedFund?.roe || (bookValue > 0 && eps > 0 ? +((eps / bookValue) * 100).toFixed(2) : 0));

  // Moving Averages from History (120D & 180D)
  const history = Array.isArray(priceHistory) ? [...priceHistory].sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0)) : [];
  const closes = history.map(h => Number(h.close || h.ltp || 0)).filter(c => c > 0);

  const closes120 = closes.slice(0, 120);
  const avg120d = closes120.length > 0 ? Number((closes120.reduce((a, b) => a + b, 0) / closes120.length).toFixed(1)) : null;

  const closes180 = closes.slice(0, 180);
  const avg180d = closes180.length > 0 ? Number((closes180.reduce((a, b) => a + b, 0) / closes180.length).toFixed(1)) : null;

  // Authentic corporate-action-adjusted series when provided
  const hasRealAdjSeries = Array.isArray(adjustedHistory) && adjustedHistory.length > 0;
  const adjHistSorted = hasRealAdjSeries
    ? [...adjustedHistory].sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0))
    : [];
  const adjCloses = adjHistSorted.map(h => Number(h.close || h.ltp || 0)).filter(c => c > 0);
  const adjFactor = s.priceAdjustmentFactor || 1.0;

  const avg120dAdj = hasRealAdjSeries && adjCloses.length > 0
    ? Number((adjCloses.slice(0, 120).reduce((a, b) => a + b, 0) / Math.min(120, adjCloses.length)).toFixed(1))
    : (avg120d !== null ? Number((avg120d * adjFactor).toFixed(1)) : null);
  const avg180dAdj = hasRealAdjSeries && adjCloses.length > 0
    ? Number((adjCloses.slice(0, 180).reduce((a, b) => a + b, 0) / Math.min(180, adjCloses.length)).toFixed(1))
    : (avg180d !== null ? Number((avg180d * adjFactor).toFixed(1)) : null);

  // 52-Week High & Low — always reconcile cached metadata with actual 52W intraday highs/lows
  let high52w = Number(s.high52w || s.high52 || 0);
  let low52w = Number(s.low52w || s.low52 || 0);

  if (history.length > 0) {
    const window52w = history.slice(0, 260);
    const highs52 = window52w.map(h => Number(h.high || h.close || h.ltp || 0)).filter(v => v > 0);
    const lows52 = window52w.map(h => Number(h.low || h.close || h.ltp || 0)).filter(v => v > 0);
    if (highs52.length > 0) {
      const histHigh52 = Math.max(...highs52);
      high52w = high52w > 0 ? Math.max(high52w, histHigh52) : histHigh52;
    }
    if (lows52.length > 0) {
      const histLow52 = Math.min(...lows52);
      low52w = low52w > 0 ? Math.min(low52w, histLow52) : histLow52;
    }
  }
  const todayHighVal = Number(s.high || 0);
  const todayLowVal = Number(s.low || 0);
  if (todayHighVal > 0 && (!high52w || todayHighVal > high52w)) high52w = todayHighVal;
  if (todayLowVal > 0 && (!low52w || todayLowVal < low52w)) low52w = todayLowVal;

  let high52wAdj = high52w > 0 ? Number((high52w * adjFactor).toFixed(1)) : null;
  let low52wAdj = low52w > 0 ? Number((low52w * adjFactor).toFixed(1)) : null;
  if (hasRealAdjSeries) {
    const adjWin52 = adjHistSorted.slice(0, 260);
    const adjHighs = adjWin52.map(h => Number(h.high || h.close || h.ltp || 0)).filter(v => v > 0);
    const adjLows = adjWin52.map(h => Number(h.low || h.close || h.ltp || 0)).filter(v => v > 0);
    if (adjHighs.length > 0) high52wAdj = Number(Math.max(...adjHighs).toFixed(1));
    if (adjLows.length > 0) low52wAdj = Number(Math.min(...adjLows).toFixed(1));
  }

  // All-Time High (ATH) — Must mathematically be >= 52W High and LTP
  let ath = Number(s.allTimeHigh || s.ath || 0);
  let athDate = s.athDate || s.allTimeHighDate || '';
  if (!ath && history.length > 0) {
    let maxClose = 0;
    let maxDate = '';
    for (const h of history) {
      const c = Number(h.close || h.high || 0);
      if (c > maxClose) {
        maxClose = c;
        maxDate = h.date || '';
      }
    }
    ath = maxClose || high52w || ltp || 0;
    athDate = maxDate || '';
  } else if (!ath && high52w > 0) {
    ath = high52w;
    athDate = '';
  } else if (!ath) {
    ath = null;
    athDate = '';
  }

  // Critical Mathematical Consistency: ATH cannot be strictly lower than 52-Week High or current LTP
  if (ath !== null) {
    if (high52w > ath) {
      ath = high52w;
    }
    if (ltp > ath) {
      ath = ltp;
    }
  }
  let athAdj = ath !== null ? Number((ath * adjFactor).toFixed(1)) : null;
  if (hasRealAdjSeries) {
    const adjAllHighs = adjHistSorted.map(h => Number(h.high || h.close || h.ltp || 0)).filter(v => v > 0);
    if (adjAllHighs.length > 0) {
      athAdj = Number(Math.max(...adjAllHighs, high52wAdj || 0, ltp || 0).toFixed(1));
    }
  }

  return {
    ltp,
    listedShares,
    promoterShares,
    promoterPct,
    publicShares,
    publicPct,
    marketCap,
    floatMarketCap,
    capCategory,
    paidUpCapital,
    faceValue,
    hasCorporateActionAdjustment: Boolean(hasRealAdjSeries && adjHistSorted.some(h => h.isAdjusted)),
    bookValue,
    pbv,
    eps,
    pe,
    roe,
    avg120d,
    avg120dAdj,
    avg180d,
    avg180dAdj,
    high52w,
    low52w,
    high52wAdj,
    low52wAdj,
    ath,
    athDate,
    athAdj
  };
}

export function formatNprMoney(val) {
  if (val == null || isNaN(val) || val === 0) return '—';
  const n = Number(val);
  if (n >= 1000000000) return `Rs ${(n / 1000000000).toFixed(2)} Arba`;
  if (n >= 10000000) return `Rs ${(n / 10000000).toFixed(2)} Cr`;
  if (n >= 100000) return `Rs ${(n / 100000).toFixed(2)} Lkh`;
  return `Rs ${n.toLocaleString('en-IN')}`;
}
