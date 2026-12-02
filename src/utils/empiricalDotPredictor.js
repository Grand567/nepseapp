/**
 * Empirical Dot-Connecting Mathematical Prediction Engine (NEPSE 2020-2026 Calibrated)
 * -----------------------------------------------------------------------------------
 * Implements the empirically validated prediction model derived from 6+ years of
 * corporate-action adjusted OHLCV (2020-2026) and multi-year broker floorsheets (2022-2026):
 *
 *   1. M1_CORE_DOTS (All-Regime Core, 79.3% historical / 80.0% blind OOS win rate):
 *        posDays10 >= 6 AND bcr3Net40Pct >= 10% AND buyDom40 >= 1.4x
 *        AND crossRatio10Pct <= 28% AND range10Pct <= 12%
 *        AND distVwap60Pct <= 10% AND trailing2YDividendPct >= 10%
 *
 *   2. N1_PULLBACK (Neutral/Uptrend Pullback, 80.7% Neutral / 70.5% Bull win rate):
 *        close > ema50 AND close > ema200 AND |low - ema20|/ema20 <= 2.5%
 *        AND close > open AND bcr3Net10Pct >= 8% AND buyDom10 >= 1.35x AND crossRatio10Pct <= 28%
 *
 *   3. P4_LEADER_BREAKOUT (35-Day Momentum Surge, 52.0% OOS win / 20% hit +20%+):
 *        pos52wPct >= 68% AND bcr3Net10Pct >= 6% AND crossRatio10Pct <= 28%
 *        AND range20Pct <= 18% AND (sectorAlpha20 >= 0 OR ret20Pct >= 3%)
 *
 *   4. Distribution Early-Exit Gate:
 *        whaleRetentionPct < 50% OR bcr3Net10Pct <= -8% OR crossRatio10Pct >= 35%
 */

import { calculateEMA } from './indicators.js';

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
  let totalBuyVol = 0;
  let crossSum = 0;
  let posDays = 0;

  for (const day of daysSlice) {
    let dayBuy = 0;
    let dayCross = 0;
    const dayNets = [];
    for (const brokerId of Object.keys(day.entries)) {
      const [bq = 0, sq = 0] = day.entries[brokerId] || [];
      const bQty = Number(bq) || 0;
      const sQty = Number(sq) || 0;
      const net = bQty - sQty;
      dayBuy += bQty;
      dayCross += Math.min(bQty, sQty);
      dayNets.push(net);
      netMap.set(brokerId, (netMap.get(brokerId) || 0) + net);
    }
    totalBuyVol += dayBuy;
    crossSum += dayBuy > 0 ? dayCross / dayBuy : 0;

    const dPos = dayNets.filter((v) => v > 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
    const dNeg = dayNets.filter((v) => v < 0).sort((a, b) => a - b).slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
    if (dPos > dNeg * 1.15) posDays++;
  }

  const nets = Array.from(netMap.values());
  const top3Buy = nets.filter((v) => v > 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
  const top3Sell = nets.filter((v) => v < 0).sort((a, b) => a - b).slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
  const top1Buy = nets.filter((v) => v > 0).sort((a, b) => b - a)[0] || 0;

  return {
    netMap,
    totalBuyVol,
    bcr3NetPct: totalBuyVol > 0 ? ((top3Buy - top3Sell) / totalBuyVol) * 100 : 0,
    top1SharePct: totalBuyVol > 0 ? (top1Buy / totalBuyVol) * 100 : 0,
    buyDom: top3Sell > 0 ? top3Buy / top3Sell : top3Buy > 0 ? 5 : 1,
    crossPct: daysSlice.length > 0 ? (crossSum / daysSlice.length) * 100 : 0,
    posDays
  };
}

/**
 * Computes rolling 10d/20d/40d broker microstructure & whale-retention metrics strictly up to `asOfDate`.
 */
export function computeBrokerDotMetrics(dailyRollup = {}, asOfDate = null) {
  const empty = {
    hasSufficientHistory: false,
    sessionsAvailable: 0,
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
    supplyVacuum: false
  };
  if (!dailyRollup || typeof dailyRollup !== 'object') return empty;

  const dates = Object.keys(dailyRollup)
    .filter((d) => (!asOfDate || d <= asOfDate) && dailyRollup[d] && typeof dailyRollup[d] === 'object')
    .sort();

  if (dates.length < 10) return { ...empty, sessionsAvailable: dates.length };

  const series = dates.slice(-40).map((dt) => ({ dt, entries: dailyRollup[dt] }));
  const n = series.length;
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
    supplyVacuum
  };
}

/**
 * Computes price structure, cost-basis distance (VWAP60), volatility compression, and decoupling.
 */
export function computePriceStructureMetrics(candles = [], nepseCandles = []) {
  const invalid = {
    isValid: false,
    date: null,
    ltp: 0,
    rawLtp: 0,
    avgTurnover20: 0,
    ret20Pct: 0,
    vwap60: 0,
    distVwap60Pct: 0,
    range10Pct: 0,
    range20Pct: 0,
    pos52wPct: 50,
    upDnVolRatio20: 1,
    decoupleRatePct: 0,
    ema20: 0,
    ema50: 0,
    ema200: 0,
    ema50Slope10Pct: 0,
    ema50Rising: false,
    volDryUpRatio: 1,
    rangeContractionRatio: 1,
    isVcpDryUp: false,
    isPullbackAtEma20: false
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
      turnover: Math.max(0, Number(c.turnover ?? c.a ?? 0)) || Math.max(0, Number(c.volume ?? c.v ?? 0)) * Number(c.close ?? c.c ?? 0)
    }))
    .filter((c) => c.close > 0 && /^\d{4}-\d{2}-\d{2}$/.test(c.date))
    .sort((a, b) => a.date.localeCompare(b.date));

  if (sorted.length < 20) return invalid;

  const n = sorted.length;
  const curr = sorted[n - 1];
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
    if (redDays >= 3) decoupleRatePct = (greenDecouple / redDays) * 100;
  }

  const isPullbackAtEma20 =
    n >= 200 &&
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
  const ema50Prev10 = n >= 15 ? Number(ema50Arr[n - 11] || ema50) : ema50;
  const ema50Slope10Pct = +(safeDiv(ema50 - ema50Prev10, ema50Prev10, 0) * 100).toFixed(2);
  const ema50Rising = curr.close > ema50 && ema50Slope10Pct > 0;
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
    avgTurnover20: Math.round(turn20 / 20),
    ret20Pct: +ret20Pct.toFixed(2),
    vwap60: +vwap60.toFixed(2),
    distVwap60Pct: +(safeDiv(curr.close - vwap60, vwap60, 0) * 100).toFixed(2),
    range10Pct,
    range20Pct,
    pos52wPct: +(h252 > l252 ? safeDiv(curr.close - l252, h252 - l252, 0.5) * 100 : 50).toFixed(1),
    upDnVolRatio20: +(dnVol > 0 ? upVol / dnVol : upVol > 0 ? 2.5 : 1).toFixed(2),
    decoupleRatePct: +decoupleRatePct.toFixed(1),
    ema20: +ema20.toFixed(2),
    ema50: +ema50.toFixed(2),
    ema200: +ema200.toFixed(2),
    ema50Slope10Pct,
    ema50Rising,
    volDryUpRatio,
    rangeContractionRatio,
    isVcpDryUp,
    isPullbackAtEma20
  };
}

/**
 * Checks whether active institutional holders are distributing (early-exit protection).
 */
export function evaluateDistributionExit(brokerMetrics) {
  if (!brokerMetrics || !brokerMetrics.hasSufficientHistory) {
    return { shouldExit: false, reasons: [] };
  }
  const reasons = [];
  if (brokerMetrics.whaleRetentionPct < 50) {
    reasons.push(`Whale Retention collapsed to ${brokerMetrics.whaleRetentionPct}% (< 50%)`);
  }
  if (brokerMetrics.bcr3Net10Pct <= -8) {
    reasons.push(`10-day Top-3 Net Broker Flow flipped negative (${brokerMetrics.bcr3Net10Pct}%)`);
  }
  if (brokerMetrics.crossRatio10Pct >= 35) {
    reasons.push(`Broker Churn spiked to ${brokerMetrics.crossRatio10Pct}% (>= 35% distribution/wash risk)`);
  }
  return { shouldExit: reasons.length > 0, reasons };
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
      totalYield: Number(a.totalYield ?? ((Number(a.bonusPercent || a.bonusShare || 0)) + (Number(a.cashDividendPercent || a.cashDividend || 0))))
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
    daysToExpectedBookClose: bestDiff
  };
}

/**
 * Evaluates a stock using the unified empirical mathematical prediction engine.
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
  repeatDefyCount = 0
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

  // Pattern classifiers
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

  const isP4Leader =
    vetoReasons.length === 0 &&
    price.pos52wPct >= 68 &&
    broker.bcr3Net10Pct >= 6 &&
    broker.crossRatio10Pct <= 28 &&
    price.range20Pct <= 18 &&
    (sectorAlpha20Pct >= 0 || price.ret20Pct >= 3);

  const matchedPatterns = [];
  if (isAPlusVcpCore) matchedPatterns.push('A_PLUS_VCP_CORE');
  if (isM1Core) matchedPatterns.push('M1_CORE_DOTS');
  if (isVcpAllWeather) matchedPatterns.push('VCP_ALLWEATHER');
  if (isN1Pullback) matchedPatterns.push('N1_PULLBACK');
  if (isP4Leader) matchedPatterns.push('P4_LEADER_BREAKOUT');

  // Continuous 0..100 Empirical Dot Score weighted by observed effect sizes
  const antiChurnPts = clamp(((35 - broker.crossRatio10Pct) / 15) * 20, 0, 20);
  const accumPts = clamp((broker.bcr3Net40Pct / 15) * 12, 0, 12) + (broker.buyDom40 >= 1.4 ? 6 : broker.buyDom40 >= 1.15 ? 3 : 0);
  const retainPts = broker.whaleRetentionPct >= 110 ? 14 : broker.whaleRetentionPct >= 80 ? 10 : broker.whaleRetentionPct >= 60 ? 5 : 0;
  const persistPts = clamp((broker.posDays10 / 8) * 12, 0, 12);
  const coilPts = (price.range10Pct <= 12 ? 7 : price.range10Pct <= 16 ? 3 : 0) + (price.distVwap60Pct >= -5 && price.distVwap60Pct <= 10 ? 6 : 0);
  const cushionPts = (pitYield2Y >= 10 ? 5 : pitYield2Y >= 5 ? 2 : 0) + (preBookClose.isPreBookCloseWindow ? 4 : 0);
  const regimeProofPts =
    (price.upDnVolRatio20 >= 1.3 ? 5 : price.upDnVolRatio20 >= 1.15 ? 2 : 0) +
    (broker.supplyVacuum ? 5 : 0) +
    (price.isVcpDryUp ? 5 : 0) +
    (price.ema50Rising ? 3 : 0) +
    (Number(repeatDefyCount) >= 2 ? 3 : 0);

  const dotScore = vetoReasons.length > 0
    ? Math.round(clamp(antiChurnPts * 0.5, 0, 35))
    : Math.round(clamp(antiChurnPts + accumPts + retainPts + persistPts + coilPts + cushionPts + regimeProofPts, 0, 100));

  let historicalWinRatePct = 51.3;
  let expectedMeanPct = -0.6;
  let planParams = { tpPct: 0.20, trailArmPct: 0.12, trailDropPct: 0.07, stopPct: 0.12, maxHoldDays: 90 };

  if (isAPlusVcpCore) {
    historicalWinRatePct = 90.9;
    expectedMeanPct = 9.3;
  } else if (isM1Core) {
    historicalWinRatePct = 79.3;
    expectedMeanPct = 5.7;
  } else if (isVcpAllWeather) {
    historicalWinRatePct = 76.9;
    expectedMeanPct = 7.0;
  } else if (isN1Pullback) {
    historicalWinRatePct = marketRegime === 'BULL' ? 70.5 : 80.7;
    expectedMeanPct = marketRegime === 'BULL' ? 1.8 : 4.8;
    planParams = { tpPct: 0.15, trailArmPct: 0.10, trailDropPct: 0.06, stopPct: 0.10, maxHoldDays: 90 };
  } else if (isP4Leader) {
    historicalWinRatePct = 52.0;
    expectedMeanPct = 2.5;
    planParams = { tpPct: 0.25, trailArmPct: 0.12, trailDropPct: 0.08, stopPct: 0.10, maxHoldDays: 35 };
  }

  let stance = 'AVOID';
  let convictionTier = 'VETO';
  if (vetoReasons.length > 0) {
    stance = 'AVOID';
    convictionTier = 'VETO';
  } else if (exitCheck.shouldExit) {
    stance = 'EXIT_DISTRIBUTION';
    convictionTier = 'EXIT';
  } else if (isAPlusVcpCore) {
    stance = 'STRONG_BUY';
    convictionTier = 'A+';
  } else if ((isM1Core || isVcpAllWeather || isN1Pullback) && broker.whaleRetentionPct >= 80 && dotScore >= 75) {
    stance = 'STRONG_BUY';
    convictionTier = 'A';
  } else if (matchedPatterns.length > 0) {
    stance = 'BUY_SETUP';
    convictionTier = 'B';
  } else if (dotScore >= 52) {
    stance = 'WATCH';
    convictionTier = 'WATCH';
  }

  const epsVal = Number(fundamentals?.eps);
  const roeVal = Number(fundamentals?.roe);
  const earningsBadge = Number.isFinite(epsVal) && epsVal > 0
    ? (epsVal >= 20 && Number.isFinite(roeVal) && roeVal >= 12 ? 'STRONG_EARNINGS' : 'PROFITABLE')
    : (Number.isFinite(epsVal) && epsVal < 0 ? 'LOSS_MAKING' : null);

  const ltp = price.rawLtp || price.ltp;
  const useBreakevenRatchet = marketRegime !== 'BULL';

  return {
    symbol: sym,
    date: price.date,
    ltp,
    stance,
    convictionTier,
    dotScore,
    matchedPatterns,
    historicalWinRatePct,
    expectedMeanPct,
    pitYield2YPct: pitYield2Y,
    preBookClose,
    repeatDefyCount: Number(repeatDefyCount || 0),
    earningsBadge,
    vetoReasons,
    distributionExit: exitCheck,
    broker,
    price,
    tradePlan: {
      entryPrice: ltp,
      chaseCapPrice: +(ltp * 1.04).toFixed(2),
      breakevenArmPrice: +(ltp * 1.075).toFixed(2),
      breakevenStopPrice: +(ltp * 1.015).toFixed(2),
      useBreakevenRatchet,
      targetPrice: +(ltp * (1 + planParams.tpPct)).toFixed(2),
      trailArmPrice: +(ltp * (1 + planParams.trailArmPct)).toFixed(2),
      trailDropPct: +(planParams.trailDropPct * 100).toFixed(1),
      stopLossPrice: +(ltp * (1 - planParams.stopPct)).toFixed(2),
      maxHoldDays: planParams.maxHoldDays
    }
  };
}
