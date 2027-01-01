/**
 * Empirical Dot-Connecting Mathematical Prediction Engine (NEPSE 2020-2026 Calibrated · Combo B3/A1)
 * ---------------------------------------------------------------------------------------------------
 * Empirically calibrated & Blind-OOS verified across 4.7Y of corporate-action adjusted OHLCV and
 * broker floorsheets (T+2 settlement lock, +4% chase cap, 5.0% ST-CGT, non-overlapping 5-slot):
 *
 *   1. Combo B3 Core Leaders (72.7% Full / 75.0% Blind OOS win rate, PF 3.74, -6.1% MaxDD):
 *        D5_RESILIENT_LEADER / TRUE_ALIGNED_PULLBACK / M1_CORE / A+ VCP
 *        + Fresh 3d Whale Pulse (bcr3Net3Pct >= 3% & crossRatio3Pct <= 22%)
 *        + Seller Dispersion / Repeat Whale (sbRatio3 >= 1.25x || repeatTop1Count5 >= 2) & CLV >= 0
 *        + Tight Anti-Chase Coil (distEma20Pct <= 7% & range10Pct <= 12%) & Decouple >= 20%
 *        + Payoff: +15% TP / +8.5% -> -4.5% Trail / -9% SL / 45d (no premature +4%/+7.5% BE shakeout)
 *
 *   2. Combo A1 Balanced Engine (64.1% Full / 56.9% OOS win rate, +88.7% equity, -9.9% MaxDD):
 *        Core setup + Fresh 3d Whale Pulse (bcr3Net3Pct >= 3% & crossRatio3Pct <= 25%)
 *        + Payoff: +18% TP / +10% -> -5% Trail / -9% SL / 50d
 *
 *   3. H2_REPEAT_WHALE Early Stealth Radar (50.0% OOS win rate, +1.62% avg without 40d history):
 *        repeatTop1Count5 >= 2 & bcr3Net5Pct >= 12% & sbRatio3 >= 1.4x & crossRatio3Pct <= 25% & close > ema50
 *
 *   4. Strict Institutional Dump Exit Gate (eliminates 42.9% false rotation blocks):
 *        (whaleRetentionPct < 45% && bcr3Net10Pct <= -8%) OR bcr3Net10Pct <= -14% OR (crossRatio10Pct >= 40% && bcr3Net10Pct < 0)
 */

import { calculateEMA } from './indicators.js';
import { SSD_DOTS_MIN_PCT } from './supplyDemandAlpha.js';

const EPSILON = 1e-8;
export const MIN_DAILY_TURNOVER_NPR = 1_500_000;

function safeDiv(num, den, fallback = 0) {
  const n = Number(num);
  const d = Number(den);
  if (!Number.isFinite(n) || !Number.isFinite(d) || Math.abs(d) < EPSILON) return fallback;
  const r = n / d;
  return Number.isFinite(r) ? r : fallback;
}

function clamp(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function aggregateBrokerWindow(daysSlice) {
  const netMap = new Map();
  const top1Counts = new Map();
  let totalBuyVol = 0;
  let totalBuyTrades = 0;
  let crossSum = 0;
  let posDays = 0;
  const dailyBrokerStats = [];

  for (const day of daysSlice) {
    let dayBuy = 0;
    let dayCross = 0;
    let dayBuyTrades = 0;
    let top1Id = null;
    let top1Net = -Infinity;
    const dayNets = [];
    const dayRows = [];

    for (const brokerId of Object.keys(day.entries)) {
      const tup = day.entries[brokerId] || [];
      const bQty = Number(tup[0]) || 0;
      const sQty = Number(tup[1]) || 0;
      const bTrd = Number(tup[4]) || 0;
      const net = bQty - sQty;
      dayBuy += bQty;
      dayBuyTrades += bTrd;
      dayCross += Math.min(bQty, sQty);
      dayNets.push(net);
      dayRows.push([brokerId, net, bQty, bTrd]);
      netMap.set(brokerId, (netMap.get(brokerId) || 0) + net);
      if (net > top1Net) {
        top1Net = net;
        top1Id = brokerId;
      }
    }
    totalBuyVol += dayBuy;
    totalBuyTrades += dayBuyTrades;
    crossSum += dayBuy > 0 ? dayCross / dayBuy : 0;

    if (dayBuy > 0 && top1Id && (top1Net / dayBuy) * 100 >= 12) {
      top1Counts.set(top1Id, (top1Counts.get(top1Id) || 0) + 1);
    }

    const dPos = dayNets.filter((v) => v > 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
    const dNeg = dayNets.filter((v) => v < 0).sort((a, b) => a - b).slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
    if (dPos > dNeg * 1.15) posDays++;
    dailyBrokerStats.push(dayRows);
  }

  const netEntries = Array.from(netMap.entries());
  const posEntries = netEntries.filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]);
  const negEntries = netEntries.filter((x) => x[1] < 0).sort((a, b) => a[1] - b[1]);
  const top3Buy = posEntries.slice(0, 3).reduce((a, x) => a + x[1], 0);
  const top3Sell = negEntries.slice(0, 3).reduce((a, x) => a + Math.abs(x[1]), 0);
  const top1Buy = posEntries[0]?.[1] || 0;
  const netBuyerCount = posEntries.length;
  const netSellerCount = negEntries.length;

  let maxRepeatTop1 = 0;
  for (const cnt of top1Counts.values()) {
    if (cnt > maxRepeatTop1) maxRepeatTop1 = cnt;
  }

  // Average Buy Kitta Ratio when buy_trades metadata is populated
  let top3BuyKittaRatio = null;
  if (totalBuyTrades >= 15) {
    const top3Ids = new Set(posEntries.slice(0, 3).map((x) => x[0]));
    let tQty = 0, tTrd = 0, rQty = 0, rTrd = 0;
    for (const rows of dailyBrokerStats) {
      for (const [bId, , bQty, bTrd] of rows) {
        if (top3Ids.has(bId)) { tQty += bQty; tTrd += bTrd; }
        else { rQty += bQty; rTrd += bTrd; }
      }
    }
    if (tTrd >= 5 && rTrd >= 10 && rQty > 0) {
      top3BuyKittaRatio = +(((tQty / tTrd) / (rQty / rTrd))).toFixed(2);
    }
  }

  return {
    netMap,
    totalBuyVol,
    bcr3NetPct: totalBuyVol > 0 ? ((top3Buy - top3Sell) / totalBuyVol) * 100 : 0,
    top1SharePct: totalBuyVol > 0 ? (top1Buy / totalBuyVol) * 100 : 0,
    buyDom: top3Sell > 0 ? top3Buy / top3Sell : top3Buy > 0 ? 5 : 1,
    crossPct: daysSlice.length > 0 ? (crossSum / daysSlice.length) * 100 : 0,
    posDays,
    netBuyerCount,
    netSellerCount,
    sbRatio: netSellerCount / Math.max(1, netBuyerCount),
    maxRepeatTop1,
    top3BuyKittaRatio,
  };
}

/**
 * Computes rolling 1d/3d/5d/10d/20d/40d broker microstructure & whale-retention metrics strictly up to `asOfDate`.
 */
export function computeBrokerDotMetrics(dailyRollup = {}, asOfDate = null) {
  const empty = {
    hasSufficientHistory: false,
    sessionsAvailable: 0,
    bcr3Net1Pct: 0,
    crossRatio1Pct: 100,
    bcr3Net3Pct: 0,
    crossRatio3Pct: 100,
    sbRatio3: 1,
    top3BuyKittaRatio3: null,
    bcr3Net5Pct: 0,
    repeatTop1Count5: 0,
    bcr3Net10Pct: 0,
    buyDom10: 1,
    crossRatio10Pct: 100,
    posDays10: 0,
    bcr3Net20Pct: 0,
    buyDom20: 1,
    top1Share20Pct: 0,
    bcr3Net40Pct: 0,
    buyDom40: 1,
    whaleRetentionPct: 0,
    buyerSellerHhiRatio: 1,
    netBuyerCount: 0,
    netSellerCount: 0,
    supplyVacuum: false,
  };
  if (!dailyRollup || typeof dailyRollup !== 'object') return empty;

  const dates = Object.keys(dailyRollup)
    .filter((d) => (!asOfDate || d <= asOfDate) && dailyRollup[d] && typeof dailyRollup[d] === 'object')
    .sort();

  if (dates.length < 10) return { ...empty, sessionsAvailable: dates.length };

  const series = dates.slice(-40).map((dt) => ({ dt, entries: dailyRollup[dt] }));
  const n = series.length;
  const w1 = aggregateBrokerWindow(series.slice(n - 1));
  const w3 = aggregateBrokerWindow(series.slice(Math.max(0, n - 3)));
  const w5 = aggregateBrokerWindow(series.slice(Math.max(0, n - 5)));
  const w10 = aggregateBrokerWindow(series.slice(Math.max(0, n - 10)));
  const w20 = aggregateBrokerWindow(series.slice(Math.max(0, n - 20)));
  const w40 = aggregateBrokerWindow(series);

  let whaleRetentionPct = 50;
  if (n >= 30) {
    const splitIdx = Math.max(10, n - 20);
    const prior = aggregateBrokerWindow(series.slice(0, splitIdx));
    const recent = aggregateBrokerWindow(series.slice(splitIdx));
    const priorTop3 = Array.from(prior.netMap.entries())
      .filter((x) => x[1] > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);

    let priorQty = 0;
    let retainedQty = 0;
    for (const [bId, q] of priorTop3) {
      priorQty += q;
      retainedQty += q + (recent.netMap.get(bId) || 0);
    }
    if (priorQty > 0) {
      whaleRetentionPct = clamp((retainedQty / priorQty) * 100, -50, 200);
    }
  }

  // Retail-to-Whale Supply Vacuum (20-session Buyer vs Seller HHI dispersion)
  const buyers20 = Array.from(w20.netMap.values()).filter((v) => v > 0);
  const sellers20 = Array.from(w20.netMap.values()).filter((v) => v < 0).map((v) => Math.abs(v));
  const sumB20 = buyers20.reduce((a, b) => a + b, 0) || 1;
  const sumS20 = sellers20.reduce((a, b) => a + b, 0) || 1;
  const hhiB20 = buyers20.reduce((a, v) => a + Math.pow(v / sumB20, 2), 0);
  const hhiS20 = sellers20.reduce((a, v) => a + Math.pow(v / sumS20, 2), 0) || 0.01;
  const buyerSellerHhiRatio = +(hhiB20 / hhiS20).toFixed(2);
  const netBuyerCount = buyers20.length;
  const netSellerCount = sellers20.length;
  const supplyVacuum = buyerSellerHhiRatio >= 1.6 && netSellerCount >= netBuyerCount * 1.25;

  return {
    hasSufficientHistory: n >= 20,
    sessionsAvailable: n,
    bcr3Net1Pct: +w1.bcr3NetPct.toFixed(2),
    crossRatio1Pct: +w1.crossPct.toFixed(2),
    bcr3Net3Pct: +w3.bcr3NetPct.toFixed(2),
    crossRatio3Pct: +w3.crossPct.toFixed(2),
    sbRatio3: +w3.sbRatio.toFixed(2),
    top3BuyKittaRatio3: w3.top3BuyKittaRatio,
    bcr3Net5Pct: +w5.bcr3NetPct.toFixed(2),
    repeatTop1Count5: w5.maxRepeatTop1,
    bcr3Net10Pct: +w10.bcr3NetPct.toFixed(2),
    buyDom10: +w10.buyDom.toFixed(2),
    crossRatio10Pct: +w10.crossPct.toFixed(2),
    posDays10: w10.posDays,
    bcr3Net20Pct: +w20.bcr3NetPct.toFixed(2),
    buyDom20: +w20.buyDom.toFixed(2),
    top1Share20Pct: +w20.top1SharePct.toFixed(2),
    bcr3Net40Pct: +w40.bcr3NetPct.toFixed(2),
    buyDom40: +w40.buyDom.toFixed(2),
    whaleRetentionPct: +whaleRetentionPct.toFixed(1),
    buyerSellerHhiRatio,
    netBuyerCount,
    netSellerCount,
    supplyVacuum,
  };
}

/**
 * Computes price structure, cost-basis distance (VWAP60), EMA alignment, volatility compression, and decoupling.
 */
export function computePriceStructureMetrics(candles = [], nepseCandles = []) {
  const invalid = {
    isValid: false,
    date: null,
    ltp: 0,
    rawLtp: 0,
    dayRetPct: 0,
    clv1: 0,
    avgTurnover20: 0,
    ret20Pct: 0,
    vwap60: 0,
    distVwap60Pct: 0,
    distEma20Pct: 0,
    range10Pct: 0,
    range20Pct: 0,
    pos52wPct: 50,
    upDnVolRatio20: 1,
    hasIndexData: false,
    decoupleRatePct: 0,
    ema20: 0,
    ema50: 0,
    ema200: 0,
    ema50Slope10Pct: 0,
    ema50Rising: false,
    emaAligned: false,
    volDryUpRatio: 1,
    rangeContractionRatio: 1,
    isVcpDryUp: false,
    isPullbackAtEma20: false,
  };
  if (!Array.isArray(candles) || candles.length < 20) return invalid;

  const sorted = [...candles]
    .map((c) => ({
      date: String(c.date || c.d || '').slice(0, 10),
      open: Number(c.open ?? c.o ?? c.close ?? c.c ?? 0),
      high: Number(c.high ?? c.h ?? c.close ?? c.c ?? 0),
      low: Number(c.low ?? c.l ?? c.close ?? c.c ?? 0),
      close: Number(c.close ?? c.c ?? 0),
      rawClose: Number(c.rawClose ?? c.close ?? c.c ?? 0),
      volume: Math.max(0, Number(c.volume ?? c.v ?? 0)),
      turnover: Math.max(0, Number(c.turnover ?? c.a ?? 0)) || Math.max(0, Number(c.volume ?? c.v ?? 0)) * Number(c.close ?? c.c ?? 0),
    }))
    .filter((c) => c.close > 0 && /^\d{4}-\d{2}-\d{2}$/.test(c.date))
    .sort((a, b) => a.date.localeCompare(b.date));

  if (sorted.length < 20) return invalid;

  const n = sorted.length;
  const curr = sorted[n - 1];
  const prev1 = sorted[n - 2];
  const dayRetPct = prev1 ? +(safeDiv(curr.close - prev1.close, prev1.close, 0) * 100).toFixed(2) : 0;
  const clv1 = curr.high > curr.low
    ? +((((curr.close - curr.low) - (curr.high - curr.close)) / (curr.high - curr.low)).toFixed(2))
    : 0;

  const closes = sorted.map((c) => c.close);
  const ema20Arr = calculateEMA(closes, 20);
  const ema50Arr = calculateEMA(closes, 50);
  const ema200Arr = calculateEMA(closes, 200);
  const ema20 = Number(ema20Arr[n - 1] || curr.close);
  const ema50 = Number(ema50Arr[n - 1] || ema20);
  const ema200 = Number(ema200Arr[n - 1] || ema50);

  let pv60 = 0, v60 = 0, turn20 = 0, upVol = 0, dnVol = 0;
  let h10 = 0, l10 = Infinity, h20 = 0, l20 = Infinity, h252 = 0, l252 = Infinity;

  for (let k = Math.max(0, n - 252); k < n; k++) {
    const b = sorted[k];
    if (b.high > h252) h252 = b.high;
    if (b.low < l252) l252 = b.low;
    if (k >= n - 60) {
      pv60 += ((b.high + b.low + b.close) / 3) * b.volume;
      v60 += b.volume;
    }
    if (k >= n - 20) {
      turn20 += b.turnover;
      if (b.high > h20) h20 = b.high;
      if (b.low < l20) l20 = b.low;
      if (k > 0) {
        if (b.close >= sorted[k - 1].close) upVol += b.volume;
        else dnVol += b.volume;
      }
    }
    if (k >= n - 10) {
      if (b.high > h10) h10 = b.high;
      if (b.low < l10) l10 = b.low;
    }
  }

  const vwap60 = v60 > 0 ? pv60 / v60 : curr.close;
  const prev20Close = sorted[Math.max(0, n - 21)].close;
  const ret20Pct = safeDiv(curr.close - prev20Close, prev20Close, 0) * 100;

  let decoupleRatePct = 0;
  let hasIndexData = false;
  if (Array.isArray(nepseCandles) && nepseCandles.length >= 21) {
    const idxSorted = [...nepseCandles]
      .map((x) => ({ date: String(x.date || x.d || '').slice(0, 10), close: Number(x.close ?? x.c ?? 0) }))
      .filter((x) => x.close > 0)
      .sort((a, b) => a.date.localeCompare(b.date));
    const idxRetMap = new Map();
    for (let k = 1; k < idxSorted.length; k++) {
      idxRetMap.set(idxSorted[k].date, safeDiv(idxSorted[k].close - idxSorted[k - 1].close, idxSorted[k - 1].close, 0) * 100);
    }
    let redDays = 0, greenDecouple = 0;
    for (let k = Math.max(1, n - 20); k < n; k++) {
      const idxR = idxRetMap.get(sorted[k].date);
      const stR = safeDiv(sorted[k].close - sorted[k - 1].close, sorted[k - 1].close, 0) * 100;
      if (idxR !== undefined && idxR <= -0.35) {
        redDays++;
        if (stR >= 0.25) greenDecouple++;
      }
    }
    if (redDays >= 3) {
      hasIndexData = true;
      decoupleRatePct = (greenDecouple / redDays) * 100;
    }
  }

  const ema20Prev5 = n >= 10 ? Number(ema20Arr[n - 6] || ema20) : ema20;
  const ema20Slope5Pct = safeDiv(ema20 - ema20Prev5, ema20Prev5, 0) * 100;
  const ema50Prev10 = n >= 15 ? Number(ema50Arr[n - 11] || ema50) : ema50;
  const ema50Slope10Pct = +(safeDiv(ema50 - ema50Prev10, ema50Prev10, 0) * 100).toFixed(2);
  const ema50Rising = curr.close > ema50 && ema50Slope10Pct > 0;
  const emaAligned = ema20 > ema50 && ema50 > ema200 && ema20Slope5Pct > 0;

  // Strictly enforce full Stage-2 alignment (EMA20 > EMA50 > EMA200) on N1 pullback bounces
  const isPullbackAtEma20 =
    n >= 200 &&
    emaAligned &&
    curr.close > ema50 &&
    curr.close > ema200 &&
    Math.abs(curr.low - ema20) / Math.max(EPSILON, ema20) <= 0.025 &&
    curr.close > curr.open;

  const range10Pct = +(safeDiv(h10 - l10, curr.close, 0) * 100).toFixed(2);
  const range20Pct = +(safeDiv(h20 - l20, curr.close, 0) * 100).toFixed(2);
  const vol5 = sorted.slice(-5).reduce((a, b) => a + b.volume, 0) / Math.min(5, n);
  const vol20 = sorted.slice(-20).reduce((a, b) => a + b.volume, 0) / Math.min(20, n);
  const volDryUpRatio = +(vol20 > 0 ? vol5 / vol20 : 1).toFixed(2);
  const rangeContractionRatio = +(range20Pct > 0 ? range10Pct / range20Pct : 1).toFixed(2);
  const isVcpDryUp =
    range10Pct <= 11 &&
    range20Pct > 0 &&
    range10Pct <= range20Pct * 0.75 &&
    vol20 > 0 &&
    vol5 <= vol20 * 0.88;

  return {
    isValid: true,
    date: curr.date,
    ltp: curr.close,
    rawLtp: curr.rawClose,
    dayRetPct,
    clv1,
    avgTurnover20: Math.round(turn20 / 20),
    ret20Pct: +ret20Pct.toFixed(2),
    vwap60: +vwap60.toFixed(2),
    distVwap60Pct: +(safeDiv(curr.close - vwap60, vwap60, 0) * 100).toFixed(2),
    distEma20Pct: +(safeDiv(curr.close - ema20, ema20, 0) * 100).toFixed(2),
    range10Pct,
    range20Pct,
    pos52wPct: +(h252 > l252 ? safeDiv(curr.close - l252, h252 - l252, 0.5) * 100 : 50).toFixed(1),
    upDnVolRatio20: +(dnVol > 0 ? upVol / dnVol : upVol > 0 ? 2.5 : 1).toFixed(2),
    hasIndexData,
    decoupleRatePct: +decoupleRatePct.toFixed(1),
    ema20: +ema20.toFixed(2),
    ema50: +ema50.toFixed(2),
    ema200: +ema200.toFixed(2),
    ema50Slope10Pct,
    ema50Rising,
    emaAligned,
    volDryUpRatio,
    rangeContractionRatio,
    isVcpDryUp,
    isPullbackAtEma20,
  };
}

/**
 * Checks whether active institutional holders are distributing (strict multi-factor dump gate).
 * Avoids false vetoes when prior whales rotated out >15d ago while fresh whales stepped in.
 */
export function evaluateDistributionExit(brokerMetrics) {
  if (!brokerMetrics || !brokerMetrics.hasSufficientHistory) {
    return { shouldExit: false, reasons: [], softWarnings: [] };
  }
  const reasons = [];
  const softWarnings = [];
  const retain = Number(brokerMetrics.whaleRetentionPct ?? 50);
  const bcr10 = Number(brokerMetrics.bcr3Net10Pct ?? 0);
  const bcr3 = Number(brokerMetrics.bcr3Net3Pct ?? 0);
  const churn10 = Number(brokerMetrics.crossRatio10Pct ?? 0);

  if (retain < 45 && bcr10 <= -8) {
    reasons.push(`Whale Retention collapsed (${retain}%) with negative 10d flow (${bcr10}%)`);
  }
  if (bcr10 <= -14) {
    reasons.push(`Heavy 10-day institutional selling (${bcr10}% <= -14%)`);
  }
  if (churn10 >= 40 && bcr10 < 0) {
    reasons.push(`High wash/distribution churn (${churn10}% with ${bcr10}% net outflow)`);
  }

  if (reasons.length === 0 && retain < 50 && bcr3 >= 3) {
    softWarnings.push(`Prior whales rotated out (${retain}% ret), fresh 3d inflow +${bcr3}% active`);
  }

  return { shouldExit: reasons.length > 0, reasons, softWarnings };
}

function computeTrailing2YDividendYield(corporateActions = [], asOfDate) {
  if (!Array.isArray(corporateActions) || corporateActions.length === 0 || !asOfDate) return 0;
  const cutoff = new Date(new Date(asOfDate).getTime() - 730 * 86400000).toISOString().slice(0, 10);
  const recent = corporateActions.filter((a) => {
    const dt = String(a.date || a.bookClosure || '').slice(0, 10);
    return dt && dt <= asOfDate && dt >= cutoff;
  });
  if (recent.length === 0) return 0;
  const sum = recent.reduce((acc, a) => {
    const y = Number(a.totalYield ?? ((Number(a.bonusPercent || a.bonusShare || 0)) + (Number(a.cashDividendPercent || a.cashDividend || 0))));
    return acc + (Number.isFinite(y) ? y : 0);
  }, 0);
  return +(sum / recent.length).toFixed(2);
}

function computePreBookCloseWindow(corporateActions = [], asOfDate) {
  if (!Array.isArray(corporateActions) || corporateActions.length === 0 || !asOfDate) {
    return { isPreBookCloseWindow: false, daysToExpectedBookClose: null };
  }
  const eligible = corporateActions
    .map((a) => ({
      date: String(a.date || a.bookClosure || '').slice(0, 10),
      totalYield: Number(a.totalYield ?? ((Number(a.bonusPercent || a.bonusShare || 0)) + (Number(a.cashDividendPercent || a.cashDividend || 0)))),
    }))
    .filter((a) => /^\d{4}-\d{2}-\d{2}$/.test(a.date) && a.date < asOfDate && a.totalYield >= 10)
    .sort((a, b) => a.date.localeCompare(b.date));

  const prev = eligible[eligible.length - 1];
  if (!prev) return { isPreBookCloseWindow: false, daysToExpectedBookClose: null };

  const prevMD = prev.date.slice(5);
  const curYear = Number(asOfDate.slice(0, 4));
  const curMs = new Date(`${asOfDate}T00:00:00Z`).getTime();
  let bestDiff = null;
  for (const y of [curYear, curYear + 1]) {
    const expMs = new Date(`${y}-${prevMD}T00:00:00Z`).getTime();
    if (!Number.isFinite(expMs)) continue;
    const diffDays = Math.round((expMs - curMs) / 86400000);
    if (diffDays >= 0 && (bestDiff === null || diffDays < bestDiff)) bestDiff = diffDays;
  }
  return {
    isPreBookCloseWindow: bestDiff !== null && bestDiff >= 20 && bestDiff <= 75,
    daysToExpectedBookClose: bestDiff,
  };
}

/**
 * Evaluates a stock using the Combo B3/A1 empirical mathematical prediction engine + H2 Stealth Radar.
 */
export function evaluateEmpiricalStockPrediction({
  symbol = '',
  candles = [],
  dailyRollup = {},
  nepseCandles = [],
  corporateActions = [],
  fundamentals = {},
  sectorAlpha20Pct = 0,
  marketRegime = 'NEUTRAL',
  promoterLockIn = null,
  repeatDefyCount = 0,
  ssdRank = null,
  fastGate = null,
} = {}) {
  const sym = String(symbol || '').toUpperCase().trim();
  const price = computePriceStructureMetrics(candles, nepseCandles);
  const broker = computeBrokerDotMetrics(dailyRollup, price.date);
  const pitYield2Y = computeTrailing2YDividendYield(corporateActions, price.date);
  const preBookClose = computePreBookCloseWindow(corporateActions, price.date);
  const exitCheck = evaluateDistributionExit(broker);

  const vetoReasons = [];
  if (!price.isValid) vetoReasons.push('Insufficient price history (< 20 sessions)');
  if (price.avgTurnover20 < MIN_DAILY_TURNOVER_NPR) {
    vetoReasons.push(`Illiquid turnover (Rs. ${(price.avgTurnover20 / 1e5).toFixed(1)}L < Rs. 15L/day)`);
  }
  if (!broker.hasSufficientHistory) vetoReasons.push('Insufficient broker floorsheet history (< 20 sessions)');
  if (fundamentals?.npl !== undefined && fundamentals?.npl !== null && Number(fundamentals.npl) > 5.0) {
    vetoReasons.push(`BFI NPL ${Number(fundamentals.npl).toFixed(2)}% exceeds 5.0% ceiling`);
  }
  const daysToUnlock = promoterLockIn?.daysToUnlock !== undefined && promoterLockIn?.daysToUnlock !== null
    ? Number(promoterLockIn.daysToUnlock)
    : null;
  if (daysToUnlock !== null && Number.isFinite(daysToUnlock) && daysToUnlock >= 0 && daysToUnlock <= 90) {
    vetoReasons.push(`Promoter/Local lock-in unlock in ${Math.round(daysToUnlock)}d (<= 90d supply risk)`);
  }

  // Fresh 3-day whale continuity + strict quality gates (Combo B3 & A1)
  const hasFreshWhalePulse = broker.bcr3Net3Pct >= 3 && broker.crossRatio3Pct <= 25;
  const hasStrictB3Quality =
    broker.bcr3Net3Pct >= 3 &&
    broker.crossRatio3Pct <= 22 &&
    (broker.sbRatio3 >= 1.25 || broker.repeatTop1Count5 >= 2) &&
    price.clv1 >= 0 &&
    price.distEma20Pct <= 7 &&
    price.range10Pct <= 12 &&
    (!price.hasIndexData || price.decoupleRatePct >= 20);

  const isTrapSpike =
    price.isValid &&
    broker.hasSufficientHistory &&
    price.dayRetPct >= 3 &&
    (broker.bcr3Net1Pct < 5 || broker.crossRatio1Pct >= 35);

  // Structural Stage-2 trend guard prevents beaten Stage-4 stocks leaking into VCP/Pullback
  const inUptrendBase = price.ltp > price.ema50 && price.ltp > price.ema200;

  const isM1Core =
    vetoReasons.length === 0 &&
    broker.posDays10 >= 6 &&
    broker.bcr3Net40Pct >= 10 &&
    broker.buyDom40 >= 1.4 &&
    broker.crossRatio10Pct <= 28 &&
    price.range10Pct <= 12 &&
    price.distVwap60Pct <= 10 &&
    pitYield2Y >= 10;

  const isAPlusVcpCore =
    isM1Core &&
    price.isVcpDryUp &&
    broker.whaleRetentionPct >= 90;

  const isVcpAllWeather =
    vetoReasons.length === 0 &&
    inUptrendBase &&
    price.isVcpDryUp &&
    broker.bcr3Net40Pct >= 10 &&
    broker.buyDom40 >= 1.4 &&
    broker.crossRatio10Pct <= 25 &&
    broker.whaleRetentionPct >= 95 &&
    price.upDnVolRatio20 >= 1.2 &&
    price.distVwap60Pct <= 9;

  const isN1Pullback =
    vetoReasons.length === 0 &&
    price.isPullbackAtEma20 &&
    broker.bcr3Net10Pct >= 8 &&
    broker.buyDom10 >= 1.35 &&
    broker.crossRatio10Pct <= 28;

  const isD5Leader =
    vetoReasons.length === 0 &&
    price.pos52wPct >= 65 &&
    inUptrendBase &&
    price.ema50Rising &&
    broker.crossRatio10Pct <= 25 &&
    broker.bcr3Net10Pct >= 7 &&
    broker.buyDom10 >= 1.3 &&
    broker.whaleRetentionPct >= 80 &&
    (!price.hasIndexData || price.decoupleRatePct >= 15) &&
    price.range20Pct <= 18 &&
    price.distVwap60Pct <= 12 &&
    price.avgTurnover20 <= 18_000_000;

  const isP4Leader =
    vetoReasons.length === 0 &&
    price.ltp > price.ema50 &&
    price.pos52wPct >= 68 &&
    broker.bcr3Net10Pct >= 6 &&
    broker.crossRatio10Pct <= 28 &&
    price.range20Pct <= 18 &&
    (sectorAlpha20Pct >= 0 || price.ret20Pct >= 3);

  // Early 3-5d Stealth Whale Radar (no 40d history needed)
  const isH2RepeatWhale =
    vetoReasons.length === 0 &&
    broker.repeatTop1Count5 >= 2 &&
    broker.bcr3Net5Pct >= 12 &&
    broker.sbRatio3 >= 1.4 &&
    broker.crossRatio3Pct <= 25 &&
    price.ltp > price.ema50 &&
    price.ema50Rising &&
    price.clv1 >= 0;

  const matchedPatterns = [];
  if (isAPlusVcpCore) matchedPatterns.push('A_PLUS_VCP_CORE');
  if (isD5Leader) matchedPatterns.push('D5_RESILIENT_LEADER');
  if (isM1Core) matchedPatterns.push('M1_CORE_DOTS');
  if (isVcpAllWeather) matchedPatterns.push('VCP_ALLWEATHER');
  if (isN1Pullback) matchedPatterns.push('N1_PULLBACK');
  if (isP4Leader) matchedPatterns.push('P4_LEADER_BREAKOUT');
  if (isH2RepeatWhale) matchedPatterns.push('H2_REPEAT_WHALE');

  const coreMatchedCount =
    (isAPlusVcpCore ? 1 : 0) +
    (isD5Leader ? 1 : 0) +
    (isM1Core ? 1 : 0) +
    (isVcpAllWeather ? 1 : 0) +
    (isN1Pullback ? 1 : 0) +
    (isP4Leader ? 1 : 0);

  // Continuous 0..100 Empirical Dot Score weighted by observed IS/OOS effect sizes
  const antiChurnPts = clamp(((35 - broker.crossRatio3Pct) / 15) * 18, 0, 18);
  const freshFlowPts = clamp((broker.bcr3Net3Pct / 15) * 14, 0, 14) + (broker.sbRatio3 >= 1.25 ? 4 : 0);
  const accumPts = clamp((broker.bcr3Net40Pct / 15) * 10, 0, 10) + (broker.buyDom40 >= 1.4 ? 5 : broker.buyDom40 >= 1.15 ? 2 : 0);
  const retainPts = broker.whaleRetentionPct >= 110 ? 12 : broker.whaleRetentionPct >= 80 ? 9 : broker.whaleRetentionPct >= 60 ? 4 : 0;
  const persistPts = clamp((broker.posDays10 / 8) * 10, 0, 10) + (broker.repeatTop1Count5 >= 2 ? 4 : 0);
  const coilPts = (price.range10Pct <= 12 ? 6 : 2) + (price.distEma20Pct >= -3 && price.distEma20Pct <= 7 ? 5 : 0);
  const cushionPts = (pitYield2Y >= 10 ? 4 : pitYield2Y >= 5 ? 2 : 0) + (preBookClose.isPreBookCloseWindow ? 3 : 0);
  const regimeProofPts =
    (price.decoupleRatePct >= 20 ? 5 : 0) +
    (price.isVcpDryUp ? 4 : 0) +
    (price.emaAligned ? 4 : price.ema50Rising ? 2 : 0) +
    (Number(repeatDefyCount) >= 2 ? 3 : 0);

  const dotScore = vetoReasons.length > 0
    ? Math.round(clamp(antiChurnPts * 0.5, 0, 35))
    : Math.round(clamp(antiChurnPts + freshFlowPts + accumPts + retainPts + persistPts + coilPts + cushionPts + regimeProofPts, 0, 100));

  let historicalWinRatePct = 51.3;
  let expectedMeanPct = -0.6;
  // Default Combo A1/B3 peak-MFE swing plan (replaces premature +4%/+7.5% BE ratchet)
  let planParams = { tpPct: 0.18, trailArmPct: 0.10, trailDropPct: 0.05, stopPct: 0.09, maxHoldDays: 50 };

  if (isAPlusVcpCore) {
    historicalWinRatePct = 90.9;
    expectedMeanPct = 9.3;
    planParams = { tpPct: 0.15, trailArmPct: 0.085, trailDropPct: 0.045, stopPct: 0.09, maxHoldDays: 45 };
  } else if (isM1Core) {
    historicalWinRatePct = 79.3;
    expectedMeanPct = 5.7;
  } else if (isVcpAllWeather) {
    historicalWinRatePct = 76.9;
    expectedMeanPct = 7.0;
  } else if (isN1Pullback) {
    historicalWinRatePct = marketRegime === 'BULL' ? 70.5 : 80.7;
    expectedMeanPct = marketRegime === 'BULL' ? 1.8 : 4.8;
    planParams = { tpPct: 0.15, trailArmPct: 0.085, trailDropPct: 0.045, stopPct: 0.09, maxHoldDays: 45 };
  } else if (isD5Leader) {
    historicalWinRatePct = hasStrictB3Quality ? 75.0 : 64.1;
    expectedMeanPct = hasStrictB3Quality ? 3.5 : 3.3;
    planParams = hasStrictB3Quality
      ? { tpPct: 0.15, trailArmPct: 0.085, trailDropPct: 0.045, stopPct: 0.09, maxHoldDays: 45 }
      : { tpPct: 0.18, trailArmPct: 0.10, trailDropPct: 0.05, stopPct: 0.09, maxHoldDays: 50 };
  } else if (isP4Leader) {
    historicalWinRatePct = 52.0;
    expectedMeanPct = 2.5;
  } else if (isH2RepeatWhale) {
    historicalWinRatePct = 50.0;
    expectedMeanPct = 1.6;
  }

  let stance = 'AVOID';
  let convictionTier = 'VETO';

  const qualifiesCoreStrong = isAPlusVcpCore || isD5Leader || isM1Core || isVcpAllWeather || isN1Pullback;

  if (vetoReasons.length > 0) {
    stance = 'AVOID';
    convictionTier = 'VETO';
  } else if (exitCheck.shouldExit) {
    stance = 'EXIT_DISTRIBUTION';
    convictionTier = 'EXIT';
  } else if (isTrapSpike && !hasFreshWhalePulse) {
    stance = 'AVOID';
    convictionTier = 'TRAP';
  } else if ((isAPlusVcpCore && hasFreshWhalePulse) || (qualifiesCoreStrong && hasStrictB3Quality)) {
    stance = 'STRONG_BUY';
    convictionTier = 'A+';
    planParams = { tpPct: 0.15, trailArmPct: 0.085, trailDropPct: 0.045, stopPct: 0.09, maxHoldDays: 45 };
  } else if ((isM1Core || isVcpAllWeather || isN1Pullback || isD5Leader) && broker.whaleRetentionPct >= 80 && dotScore >= 75 && hasFreshWhalePulse) {
    stance = 'STRONG_BUY';
    convictionTier = 'A';
    planParams = { tpPct: 0.18, trailArmPct: 0.10, trailDropPct: 0.05, stopPct: 0.09, maxHoldDays: 50 };
  } else if (coreMatchedCount > 0 && hasFreshWhalePulse) {
    stance = 'BUY_SETUP';
    convictionTier = 'B';
  } else if (coreMatchedCount > 0 && broker.bcr3Net3Pct >= 0) {
    stance = 'BUY_SETUP';
    convictionTier = 'B';
  } else if (isH2RepeatWhale || dotScore >= 52) {
    stance = 'WATCH';
    convictionTier = isH2RepeatWhale ? 'RADAR' : 'WATCH';
  }

  // S_SD >= 70th percentile cross-sectional gate (#5 Empirical Dots + S_SD Upgrade)
  const ssdPctVal = ssdRank && Number.isFinite(Number(ssdRank.ssdPct)) ? Number(ssdRank.ssdPct) : null;
  const ssdRawVal = ssdRank && Number.isFinite(Number(ssdRank.ssdRaw)) ? Number(ssdRank.ssdRaw) : null;
  let ssdGatedFromStrongBuy = false;
  let ssdDowngradeReason = null;

  if (stance === 'STRONG_BUY' && ssdPctVal !== null && ssdPctVal < SSD_DOTS_MIN_PCT) {
    stance = 'BUY_SETUP';
    convictionTier = 'B';
    ssdGatedFromStrongBuy = true;
    ssdDowngradeReason = `S_SD rank ${ssdPctVal.toFixed(1)}% < ${SSD_DOTS_MIN_PCT}% threshold`;
  }

  const blendedScore = ssdPctVal !== null
    ? Math.round(0.5 * dotScore + 0.5 * ssdPctVal)
    : dotScore;

  const epsVal = Number(fundamentals?.eps);
  const roeVal = Number(fundamentals?.roe);
  const isFundamentalsStale = Boolean(fundamentals?.isStale);
  const fundamentalsFreshness = fundamentals?.fiscalQuarter
    ? {
        fiscalQuarter: fundamentals.fiscalQuarter,
        ageDays: fundamentals.ageDays ?? null,
        ageMonths: fundamentals.ageMonths ?? null,
        isStale: isFundamentalsStale,
        label: fundamentals.freshnessLabel || fundamentals.fiscalQuarter,
      }
    : null;
  const earningsBadge = isFundamentalsStale
    ? 'FUNDAMENTALS_STALE'
    : (Number.isFinite(epsVal) && epsVal > 0
      ? (epsVal >= 20 && Number.isFinite(roeVal) && roeVal >= 12 ? 'STRONG_EARNINGS' : 'PROFITABLE')
      : (Number.isFinite(epsVal) && epsVal < 0 ? 'LOSS_MAKING' : null));

  const ltp = price.rawLtp || price.ltp;
  // Tight +4%/+7.5% BE ratchet empirically shook out OOS winners; disabled in Combo B3/A1
  const useBreakevenRatchet = false;

  return {
    symbol: sym,
    date: price.date,
    ltp,
    stance,
    convictionTier,
    dotScore,
    blendedScore,
    ssd: ssdPctVal !== null ? {
      ssdPct: ssdPctVal,
      ssdRaw: ssdRawVal,
      isPureSsdEligible: Boolean(ssdRank?.isPureSsdEligible),
      gatedFromStrongBuy: ssdGatedFromStrongBuy,
      downgradeReason: ssdDowngradeReason,
      components: ssdRank?.components || null,
    } : null,
    fastGateExposure: fastGate && Number.isFinite(Number(fastGate.exposure)) ? Number(fastGate.exposure) : null,
    matchedPatterns,
    isStealthRadar: isH2RepeatWhale,
    isTrapSpike,
    hasFreshWhalePulse,
    historicalWinRatePct,
    expectedMeanPct,
    pitYield2YPct: pitYield2Y,
    preBookClose,
    repeatDefyCount: Number(repeatDefyCount || 0),
    earningsBadge,
    fundamentalsFreshness,
    vetoReasons,
    distributionExit: exitCheck,
    broker,
    price,
    tradePlan: {
      entryPrice: ltp,
      dipLimitPrice: +(ltp * 0.985).toFixed(2),
      chaseCapPrice: +(ltp * 1.04).toFixed(2),
      breakevenArmPrice: +(ltp * 1.075).toFixed(2),
      breakevenStopPrice: +(ltp * 1.015).toFixed(2),
      useBreakevenRatchet,
      targetPrice: +(ltp * (1 + planParams.tpPct)).toFixed(2),
      trailArmPrice: +(ltp * (1 + planParams.trailArmPct)).toFixed(2),
      trailArmPct: +(planParams.trailArmPct * 100).toFixed(1),
      trailDropPct: +(planParams.trailDropPct * 100).toFixed(1),
      stopLossPrice: +(ltp * (1 - planParams.stopPct)).toFixed(2),
      maxHoldDays: planParams.maxHoldDays,
    },
  };
}
