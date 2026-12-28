/**
 * src/utils/trendlineEngine.js
 *
 * Algorithmic Geometric Trendline Detector for NEPSE Equities.
 * Connects fractal swing lows (ascending support) and fractal swing highs (descending resistance)
 * over a recent lookback window (default 3M = 65 trading sessions), validates touch count &
 * non-violation tolerances, and emits both live breakout/breakdown signals and exact chart
 * coordinate endpoints for `lightweight-charts` LineSeries overlays.
 */

import { identifySwings } from './priceActionEngine.js';

function normalizeCandles(rawCandles) {
  if (!Array.isArray(rawCandles)) return [];
  return [...rawCandles]
    .map((c) => {
      const close = Number(c?.close ?? c?.c ?? c?.ltp ?? 0);
      const open = Number(c?.open ?? c?.o ?? close);
      const high = Math.max(open, close, Number(c?.high ?? c?.h ?? close));
      const lowRaw = Number(c?.low ?? c?.l ?? close);
      const low = lowRaw > 0 ? Math.min(open, close, lowRaw) : Math.min(open, close);
      return {
        date: String(c?.date ?? c?.businessDate ?? c?.t ?? c?.time ?? '').slice(0, 10),
        open,
        high,
        low,
        close,
        volume: Math.max(0, Number(c?.volume ?? c?.v ?? 0)),
      };
    })
    .filter((c) => c.date && Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
}

function fitBestTrendline(candles, swings, type, atr) {
  const n = candles.length;
  if (!Array.isArray(swings) || swings.length < 2 || n < 15) return null;

  const isSupport = type === 'support';
  const minSpan = Math.max(5, Math.floor(n * 0.12));
  let best = null;

  for (let a = 0; a < swings.length - 1; a++) {
    for (let b = a + 1; b < swings.length; b++) {
      const p1 = swings[a];
      const p2 = swings[b];
      const dx = p2.index - p1.index;
      if (dx < minSpan) continue;

      const slope = (p2.price - p1.price) / dx;
      // Ascending support requires positive slope; descending resistance requires negative slope
      if (isSupport && slope <= 0) continue;
      if (!isSupport && slope >= 0) continue;

      // Reject absurdly steep vertical lines (> 3% per bar average slope)
      const slopePctPerBar = Math.abs(slope) / Math.max(1, p1.price);
      if (slopePctPerBar > 0.03) continue;

      const lineAt = (idx) => p1.price + slope * (idx - p1.index);
      const latestProjected = lineAt(n - 1);
      const latestClose = candles[n - 1].close;

      // Reject lines projected wildly far away from current price (> 45% away)
      if (!Number.isFinite(latestProjected) || latestProjected <= 0) continue;
      if (Math.abs(latestProjected - latestClose) / latestClose > 0.45) continue;

      // Check interior violations from p1.index to n - 2 (latest bar n-1 is evaluated for breakout/breakdown)
      let violations = 0;
      let touches = 0;
      const touchIndices = new Set([p1.index, p2.index]);

      for (let i = p1.index; i <= n - 2; i++) {
        const y = lineAt(i);
        const tolViolation = Math.max(y * 0.005, (atr || y * 0.015) * 0.25);
        const tolTouch = Math.max(y * 0.01, (atr || y * 0.015) * 0.45);
        const bar = candles[i];

        if (isSupport) {
          if (bar.close < y - tolViolation) {
            violations++;
            if (violations > 1) break;
          }
          if (Math.abs(bar.low - y) <= tolTouch) {
            touchIndices.add(i);
          }
        } else {
          if (bar.close > y + tolViolation) {
            violations++;
            if (violations > 1) break;
          }
          if (Math.abs(bar.high - y) <= tolTouch) {
            touchIndices.add(i);
          }
        }
      }

      if (violations > 1) continue;

      touches = touchIndices.size;
      const spanRatio = (n - 1 - p1.index) / n;
      const recencyBonus = (p2.index / n) * 20;
      const score = touches * 28 + spanRatio * 24 + recencyBonus - violations * 12;

      if (!best || score > best.score) {
        best = {
          type,
          direction: isSupport ? 'ascending' : 'descending',
          startIndex: p1.index,
          anchor2Index: p2.index,
          startDate: candles[p1.index].date,
          startPrice: +p1.price.toFixed(2),
          anchor2Date: candles[p2.index].date,
          anchor2Price: +p2.price.toFixed(2),
          endDate: candles[n - 1].date,
          endPrice: +latestProjected.toFixed(2),
          slopePerBar: +slope.toFixed(4),
          touches,
          violations,
          score: +score.toFixed(1),
          points: [
            { date: candles[p1.index].date, price: +p1.price.toFixed(2) },
            { date: candles[n - 1].date, price: +latestProjected.toFixed(2) },
          ],
        };
      }
    }
  }

  return best;
}

/**
 * Detects ascending support and descending resistance trendlines over the recent 3M window
 * and evaluates live breakout/breakdown/bounce signals on the latest session.
 */
export function detectTrendlines(rawCandles, options = {}) {
  const allCandles = normalizeCandles(rawCandles);
  const lookbackBars = Math.max(20, Number(options.lookbackBars) || 65);
  const candles = allCandles.slice(-lookbackBars);

  if (candles.length < 15) {
    return {
      supported: false,
      supportTrendline: null,
      resistanceTrendline: null,
      primarySignal: {
        detected: false,
        type: 'none',
        direction: 'neutral',
        label: 'Insufficient History',
        description: 'Need at least 15 sessions to detect geometric trendlines.',
      },
      signals: [],
    };
  }

  const atr = Number(options.atr) || null;
  const rvol = Number(options.rvol) || 1.0;

  // Use window=2 fractal swings; fall back to window=1 if few swings exist
  let swings = identifySwings(candles, 2);
  if (swings.swingHighs.length < 2 || swings.swingLows.length < 2) {
    const tighter = identifySwings(candles, 1);
    swings = {
      swingHighs: swings.swingHighs.length >= 2 ? swings.swingHighs : tighter.swingHighs,
      swingLows: swings.swingLows.length >= 2 ? swings.swingLows : tighter.swingLows,
    };
  }

  const supportTrendline = fitBestTrendline(candles, swings.swingLows, 'support', atr);
  const resistanceTrendline = fitBestTrendline(candles, swings.swingHighs, 'resistance', atr);

  const curr = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const signals = [];

  if (resistanceTrendline) {
    const projCurr = resistanceTrendline.endPrice;
    const projPrev = resistanceTrendline.startPrice + resistanceTrendline.slopePerBar * (candles.length - 2 - resistanceTrendline.startIndex);
    const distPct = +(((curr.close - projCurr) / projCurr) * 100).toFixed(2);
    resistanceTrendline.distancePct = distPct;

    if (prev.close <= projPrev * 1.004 && curr.close > projCurr * 1.003) {
      const volConfirmed = rvol >= 1.25;
      resistanceTrendline.status = 'breakout';
      signals.push({
        detected: true,
        type: 'trendline_breakout',
        direction: 'bullish',
        level: projCurr,
        volumeConfirmed: volConfirmed,
        touches: resistanceTrendline.touches,
        label: volConfirmed ? 'Trendline Breakout (Vol Confirmed)' : 'Trendline Breakout',
        description: `Price broke above descending resistance trendline at Rs. ${projCurr} (${resistanceTrendline.touches} touches${volConfirmed ? `, ${rvol}x RVOL` : ''}).`,
      });
    } else if (curr.high >= projCurr * 0.992 && curr.close <= projCurr * 1.003) {
      resistanceTrendline.status = 'testing';
      signals.push({
        detected: true,
        type: 'trendline_resistance_test',
        direction: 'neutral',
        level: projCurr,
        volumeConfirmed: rvol >= 1.15,
        touches: resistanceTrendline.touches,
        label: 'Testing Falling Trendline',
        description: `Price is pressing against descending trendline resistance near Rs. ${projCurr}.`,
      });
    } else {
      resistanceTrendline.status = 'active';
    }
  }

  if (supportTrendline) {
    const projCurr = supportTrendline.endPrice;
    const projPrev = supportTrendline.startPrice + supportTrendline.slopePerBar * (candles.length - 2 - supportTrendline.startIndex);
    const distPct = +(((curr.close - projCurr) / projCurr) * 100).toFixed(2);
    supportTrendline.distancePct = distPct;

    if (prev.close >= projPrev * 0.996 && curr.close < projCurr * 0.997) {
      supportTrendline.status = 'breakdown';
      signals.push({
        detected: true,
        type: 'trendline_breakdown',
        direction: 'bearish',
        level: projCurr,
        volumeConfirmed: rvol >= 1.25,
        touches: supportTrendline.touches,
        label: 'Rising Trendline Breakdown',
        description: `Price closed below rising support trendline at Rs. ${projCurr} (${supportTrendline.touches} touches).`,
      });
    } else if (curr.low <= projCurr * 1.012 && curr.close >= projCurr * 0.997) {
      supportTrendline.status = 'bouncing';
      signals.push({
        detected: true,
        type: 'trendline_support_bounce',
        direction: 'bullish',
        level: projCurr,
        volumeConfirmed: rvol >= 1.1,
        touches: supportTrendline.touches,
        label: 'Holding Rising Trendline',
        description: `Price tested and held ascending support trendline near Rs. ${projCurr}.`,
      });
    } else {
      supportTrendline.status = 'active';
    }
  }

  // Prioritize breakout / breakdown over passive tests
  const priorityOrder = {
    trendline_breakout: 1,
    trendline_breakdown: 2,
    trendline_support_bounce: 3,
    trendline_resistance_test: 4,
  };
  signals.sort((a, b) => (priorityOrder[a.type] || 99) - (priorityOrder[b.type] || 99));

  const primarySignal =
    signals[0] || {
      detected: false,
      type: 'none',
      direction: supportTrendline && !resistanceTrendline ? 'bullish' : !supportTrendline && resistanceTrendline ? 'bearish' : 'neutral',
      label:
        supportTrendline && resistanceTrendline
          ? 'Inside Converging Trendlines'
          : supportTrendline
          ? 'Respecting Rising Trendline'
          : resistanceTrendline
          ? 'Below Falling Trendline'
          : 'No Active Trendline Breach',
      description:
        supportTrendline && resistanceTrendline
          ? `Price is trading between rising support (Rs. ${supportTrendline.endPrice}) and falling resistance (Rs. ${resistanceTrendline.endPrice}).`
          : supportTrendline
          ? `Ascending trendline support sits at Rs. ${supportTrendline.endPrice} (${supportTrendline.touches} touches).`
          : resistanceTrendline
          ? `Descending trendline resistance sits overhead at Rs. ${resistanceTrendline.endPrice} (${resistanceTrendline.touches} touches).`
          : 'No clear diagonal trendline structure detected in the 3-month window.',
    };

  return {
    supported: true,
    lookbackBars: candles.length,
    supportTrendline,
    resistanceTrendline,
    primarySignal,
    signals,
  };
}
