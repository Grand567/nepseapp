/**
 * src/utils/technicalEdgeEngine.js
 *
 * Unified Technical Edge Read Engine for Drabyashree NEPSE.
 * Shared Single Source of Truth between `proxy/server.mjs` (/api/pro/technical-edge/:symbol)
 * and frontend `TechnicalEdgeTab.jsx`.
 *
 * Synthesizes:
 * 1. Live breakout, swing structure & algorithmic diagonal trendline signals
 * 2. Support, resistance confluence, prior-session classic pivots & 3M/52W Fibonacci
 * 3. Price-Volume confirmation read (RVOL, Z-Score, OBV, MFI 14, ADX 14)
 * 4. 3-month (~65 trading sessions) chart dataset with pre-computed key-level overlays
 */

import {
  calculatePivotPoints,
  calculateFibonacci,
  calculateOBV,
  calculateMFI,
  calculateADX,
} from './indicators.js';
import { adjustPricesForCorporateActions } from './priceAdjustment.js';
import { analyzeTechnical } from './technicalAnalysisEngine.js';
import { analyzePriceAction } from './priceActionEngine.js';
import { detectTrendlines } from './trendlineEngine.js';
import { getCircuitLimits } from './nepseRules.js';

function normalizeAscendingCandles(rawCandles = []) {
  if (!Array.isArray(rawCandles)) return [];
  const map = new Map();
  for (const c of rawCandles) {
    if (!c || typeof c !== 'object') continue;
    const date = String(c.date ?? c.businessDate ?? c.t ?? c.time ?? '').slice(0, 10);
    const close = Number(c.close ?? c.c ?? c.ltp ?? 0);
    if (!date || !Number.isFinite(close) || close <= 0) continue;
    const open = Number(c.open ?? c.o ?? close);
    const high = Math.max(open, close, Number(c.high ?? c.h ?? close));
    const lowRaw = Number(c.low ?? c.l ?? close);
    const low = lowRaw > 0 ? Math.min(open, close, lowRaw) : Math.min(open, close);
    const volume = Math.max(0, Number(c.volume ?? c.v ?? 0));
    map.set(date, { date, open, high, low, close, volume });
  }
  return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
}

function computeWindowFibonacci(candles, windowBars = 65) {
  const slice = candles.slice(-windowBars);
  if (slice.length < 2) return null;

  let highVal = -Infinity;
  let highIdx = 0;
  let lowVal = Infinity;
  let lowIdx = 0;

  slice.forEach((c, idx) => {
    if (c.high > highVal) {
      highVal = c.high;
      highIdx = idx;
    }
    if (c.low < lowVal) {
      lowVal = c.low;
      lowIdx = idx;
    }
  });

  if (!Number.isFinite(highVal) || !Number.isFinite(lowVal) || highVal <= lowVal) return null;
  const levels = calculateFibonacci(highVal, lowVal);
  return {
    windowBars: slice.length,
    high: +highVal.toFixed(2),
    highDate: slice[highIdx]?.date || null,
    low: +lowVal.toFixed(2),
    lowDate: slice[lowIdx]?.date || null,
    swingDirection: highIdx >= lowIdx ? 'upswing' : 'downswing',
    levels,
  };
}

function buildPriceVolumeConfirmation({ candles, volumeAnalysis, obvData, mfi14, adxData }) {
  const n = candles.length;
  const curr = candles[n - 1];
  const prev = candles[n - 2] || curr;
  const dayChangePct = prev.close > 0 ? +(((curr.close - prev.close) / prev.close) * 100).toFixed(2) : 0;
  const rvol = Number(volumeAnalysis?.rvol ?? 1.0);
  const zScore = Number(volumeAnalysis?.zScore ?? 0);
  const avgVolume20 = Number(volumeAnalysis?.avgVolume20 ?? 0);
  const currentVolume = Number(volumeAnalysis?.currentVolume ?? curr.volume ?? 0);
  const obvTrendingUp = Boolean(obvData?.isObvTrendingUp);

  let verdict = 'NEUTRAL_FLOW';
  let label = 'Neutral Price–Volume Flow';
  let tone = 'neutral';
  let confirmed = false;
  let convictionScore = 52;
  let summary = `Volume is near its 20-session baseline (${rvol}x avg) with no extreme accumulation or distribution divergence.`;

  if (dayChangePct >= 0.8 && rvol >= 1.3 && obvTrendingUp) {
    verdict = 'CONFIRMED_ACCUMULATION';
    label = 'Bullish Price–Volume Confirmation';
    tone = 'bullish';
    confirmed = true;
    convictionScore = Math.min(95, Math.round(74 + Math.min(15, (rvol - 1.3) * 12) + (mfi14 != null && mfi14 > 55 ? 6 : 0)));
    summary = `Price gained +${dayChangePct}% backed by ${rvol}x 20-day volume and rising OBV — buyers are confirming the move with real participation.`;
  } else if (dayChangePct >= 1.2 && rvol < 0.85) {
    verdict = 'WEAK_UNCONFIRMED_MOVE';
    label = 'Weak / Low-Volume Advance';
    tone = 'warning';
    confirmed = false;
    convictionScore = 40;
    summary = `Price rose +${dayChangePct}%, but volume was light (${rvol}x avg). Lack of volume confirmation raises pullback or bull-trap risk.`;
  } else if (dayChangePct <= -0.8 && rvol >= 1.3 && !obvTrendingUp) {
    verdict = 'CONFIRMED_DISTRIBUTION';
    label = 'Confirmed Selling Pressure';
    tone = 'bearish';
    confirmed = true;
    convictionScore = Math.max(15, Math.round(30 - Math.min(12, (rvol - 1.3) * 8)));
    summary = `Price fell ${dayChangePct}% on heavy ${rvol}x volume with declining OBV — sellers are actively pressing supply.`;
  } else if (Math.abs(dayChangePct) <= 1.2 && rvol <= 0.7) {
    verdict = 'VOLUME_DRY_UP';
    label = 'Volume Dry-Up (Coiling Base)';
    tone = 'info';
    confirmed = false;
    convictionScore = 60;
    summary = `Tight price action (${dayChangePct >= 0 ? '+' : ''}${dayChangePct}%) on contracting volume (${rvol}x avg) suggests supply dry-up before a directional break.`;
  } else if (rvol >= 1.3 && obvTrendingUp) {
    verdict = 'HIGH_VOLUME_ABSORPTION';
    label = 'Elevated Volume Accumulation / Absorption';
    tone = 'bullish';
    confirmed = true;
    convictionScore = Math.min(86, Math.round(66 + Math.min(14, (rvol - 1.3) * 10)));
    summary = `Volume is elevated (${rvol}x 20-day avg) while OBV trends up with contained price (${dayChangePct >= 0 ? '+' : ''}${dayChangePct}%) — consistent with active institutional absorption.`;
  } else if (rvol >= 1.3 && !obvTrendingUp) {
    verdict = 'HIGH_VOLUME_CHURN';
    label = 'Elevated Volume Churn / Distribution Risk';
    tone = 'warning';
    confirmed = false;
    convictionScore = 42;
    summary = `Volume spiked (${rvol}x 20-day avg) without rising OBV confirmation (${dayChangePct >= 0 ? '+' : ''}${dayChangePct}%). Watch for overhead supply or churn before chasing.`;
  } else if (obvTrendingUp && mfi14 != null && mfi14 >= 55 && dayChangePct >= 0) {
    verdict = 'STEADY_DEMAND';
    label = 'Steady Buying Participation';
    tone = 'bullish';
    confirmed = true;
    convictionScore = 68;
    summary = `OBV remains above its 20-day average and MFI (${mfi14}) confirms steady positive money flow into the stock.`;
  } else if (!obvTrendingUp && mfi14 != null && mfi14 <= 42 && dayChangePct <= 0) {
    verdict = 'STEADY_OUTFLOW';
    label = 'Gradual Supply Outflow';
    tone = 'bearish';
    confirmed = true;
    convictionScore = 36;
    summary = `OBV is trailing its 20-day average with weak MFI (${mfi14}), indicating persistent supply overhang.`;
  }

  return {
    verdict,
    label,
    tone,
    confirmed,
    convictionScore,
    summary,
    metrics: {
      dayChangePct,
      rvol,
      zScore,
      avgVolume20,
      currentVolume,
      isVolumeExpansion: Boolean(volumeAnalysis?.isVolumeExpansion),
      isVolumeShocker: Boolean(volumeAnalysis?.isVolumeShocker),
      obv: obvData?.obv ?? null,
      obvSma20: obvData?.obvSma20 ?? null,
      obvTrend: obvData?.obv != null ? (obvTrendingUp ? 'RISING' : 'FALLING') : 'UNAVAILABLE',
      mfi14: mfi14 ?? null,
      adx14: adxData?.adx ?? null,
      adxTrending: Boolean(adxData?.isTrending),
    },
  };
}

/**
 * Builds the complete Technical Edge report for a NEPSE symbol.
 */
export function buildTechnicalEdgeReport(rawCandles = [], options = {}) {
  const symbol = String(options.symbol || options.stock?.symbol || '').toUpperCase().trim();
  const corporateActions = Array.isArray(options.corporateActions) ? options.corporateActions : [];
  const baseCandles = normalizeAscendingCandles(rawCandles);

  if (baseCandles.length < 20) {
    return {
      supported: false,
      symbol,
      reason: 'Need at least 20 trading sessions of OHLCV history to generate Technical Edge signals and the 3-month key-levels chart.',
      candleCount: baseCandles.length,
    };
  }

  const adjustedCandles =
    corporateActions.length > 0
      ? adjustPricesForCorporateActions(baseCandles, corporateActions)
      : baseCandles;

  const n = adjustedCandles.length;
  const latestBar = adjustedCandles[n - 1];
  const prevBar = adjustedCandles[n - 2] || latestBar;
  const ltp = Number(options.stock?.ltp || latestBar.close);

  // 1. Technical analysis suite (uses >= 30 candles when available; safe fallback for 20-29 candles)
  const techReport =
    adjustedCandles.length >= 30
      ? analyzeTechnical(adjustedCandles)
      : {
          supported: false,
          score: 50,
          trend: null,
          momentum: null,
          volume: null,
          volatility: null,
        };

  const rvol = Number(techReport?.volume?.rvol ?? 1.0);
  const atr14 = Number(techReport?.volatility?.atr14 ?? 0) || null;

  // 2. Price Action: Market Structure (Swings), Candlestick, Clustered S/R, Breakout/Retest/Trap
  const priceAction = analyzePriceAction(adjustedCandles, rvol, atr14);

  // 3. Geometric Diagonal Trendlines over 3M window (~65 trading sessions)
  const trendlines = detectTrendlines(adjustedCandles, {
    lookbackBars: 65,
    atr: atr14,
    rvol,
  });

  // 4. Classic Pivot Points from prior completed session + NEPSE ±15% circuit bounds
  const pivots = calculatePivotPoints(prevBar.high, prevBar.low, prevBar.close);
  const circuitLimits = getCircuitLimits(prevBar.close);

  // 5. Fibonacci Retracements (3M chart-aligned default + 52W macro reference)
  const fibonacci3M = computeWindowFibonacci(adjustedCandles, 65);
  const fibonacci52W = computeWindowFibonacci(adjustedCandles, Math.min(250, n));

  // 6. Price-Volume Confirmation Read (RVOL + OBV + MFI + ADX)
  const obvData = calculateOBV(adjustedCandles);
  const mfi14 = calculateMFI(adjustedCandles, 14);
  const adxData = calculateADX(adjustedCandles, 14);
  const priceVolumeRead = buildPriceVolumeConfirmation({
    candles: adjustedCandles,
    volumeAnalysis: techReport?.volume,
    obvData,
    mfi14,
    adxData,
  });

  // 7. Synthesized Edge Score & Overall Verdict
  const techScore = Number(techReport?.score ?? 50);
  const paScore = Number(priceAction?.score ?? 50);
  const pvScore = Number(priceVolumeRead?.convictionScore ?? 50);
  let edgeScore = Math.round(techScore * 0.35 + paScore * 0.4 + pvScore * 0.25);

  if (trendlines?.primarySignal?.type === 'trendline_breakout') edgeScore = Math.min(96, edgeScore + 7);
  if (trendlines?.primarySignal?.type === 'trendline_breakdown') edgeScore = Math.max(8, edgeScore - 7);
  if (priceAction?.breakout?.bullTrapRisk) edgeScore = Math.min(48, edgeScore);

  let overallStance = 'NEUTRAL_WATCH';
  let overallLabel = 'Neutral / Range-Bound';
  let overallTone = 'neutral';
  if (priceAction?.breakout?.bullTrapRisk) {
    overallStance = 'TRAP_CAUTION';
    overallLabel = 'Bull-Trap Caution';
    overallTone = 'warning';
  } else if (edgeScore >= 72) {
    overallStance = 'BULLISH_EDGE';
    overallLabel = 'Strong Bullish Edge';
    overallTone = 'bullish';
  } else if (edgeScore >= 58) {
    overallStance = 'CONSTRUCTIVE_BULLISH';
    overallLabel = 'Constructive Bullish';
    overallTone = 'bullish';
  } else if (edgeScore <= 32) {
    overallStance = 'BEARISH_PRESSURE';
    overallLabel = 'Bearish Technical Pressure';
    overallTone = 'bearish';
  } else if (edgeScore <= 44) {
    overallStance = 'CAUTIOUS_BEARISH';
    overallLabel = 'Weak / Defensive';
    overallTone = 'bearish';
  }

  // 8. 3-Month Chart Dataset (~65 sessions) + Plot Overlays
  const candles3M = adjustedCandles.slice(-65);
  const signalMarkers = [];
  if (priceAction?.breakout?.detected) {
    signalMarkers.push({
      date: latestBar.date,
      position: priceAction.breakout.direction === 'bearish' ? 'aboveBar' : 'belowBar',
      color: priceAction.breakout.direction === 'bearish' ? '#f43f5e' : '#10b981',
      shape: priceAction.breakout.direction === 'bearish' ? 'arrowDown' : 'arrowUp',
      text: priceAction.breakout.type === 'breakout_retest' ? 'Retest' : priceAction.breakout.direction === 'bearish' ? 'Break' : 'BO',
    });
  } else if (trendlines?.primarySignal?.detected) {
    const dir = trendlines.primarySignal.direction;
    signalMarkers.push({
      date: latestBar.date,
      position: dir === 'bearish' ? 'aboveBar' : 'belowBar',
      color: dir === 'bearish' ? '#f43f5e' : dir === 'bullish' ? '#10b981' : '#f59e0b',
      shape: dir === 'bearish' ? 'arrowDown' : 'arrowUp',
      text: dir === 'bearish' ? 'TL Break' : 'TL Signal',
    });
  }

  return {
    supported: true,
    symbol,
    asOfDate: latestBar.date,
    ltp: +ltp.toFixed(2),
    prevClose: +prevBar.close.toFixed(2),
    candleCount: n,
    circuitLimits,
    summary: {
      edgeScore,
      stance: overallStance,
      label: overallLabel,
      tone: overallTone,
    },
    signals: {
      breakout: priceAction?.breakout || null,
      swingStructure: priceAction?.structure
        ? {
            structure: priceAction.structure.structure,
            direction: priceAction.structure.direction,
            strength: priceAction.structure.strength,
            consolidation: Boolean(priceAction.structure.consolidation),
            description: priceAction.structure.description,
            latestSwingHigh: priceAction.structure.swingHighs?.slice(-1)[0] || null,
            latestSwingLow: priceAction.structure.swingLows?.slice(-1)[0] || null,
          }
        : null,
      candlestick: priceAction?.candlestick || null,
      trendline: trendlines?.primarySignal || null,
    },
    levels: {
      support: priceAction?.supportResistance?.support || [],
      resistance: priceAction?.supportResistance?.resistance || [],
      pivots,
      fibonacci3M,
      fibonacci52W,
    },
    priceVolumeRead,
    trendlines: {
      supportTrendline: trendlines?.supportTrendline || null,
      resistanceTrendline: trendlines?.resistanceTrendline || null,
    },
    indicators: {
      rsi14: techReport?.momentum?.rsi14 ?? null,
      macd: techReport?.momentum?.macd ?? null,
      ema20: techReport?.trend?.ema?.ema20 ?? null,
      ema50: techReport?.trend?.ema?.ema50 ?? null,
      ema200: techReport?.trend?.ema?.ema200 ?? null,
      atr14: techReport?.volatility?.atr14 ?? null,
      atrPct: techReport?.volatility?.atrPct ?? null,
      isSqueeze: Boolean(techReport?.volatility?.isSqueeze),
      trendClassification: techReport?.trend?.classification || 'neutral',
    },
    chart3M: {
      candles: candles3M,
      signalMarkers,
    },
  };
}
