// proxy/utils/tradersZoneEngine.mjs
/**
 * Drabyashree NEPSE — Precomputed Traders Zone & Institutional Analytics Engine
 * ──────────────────────────────────────────────────────────────────────────────
 * Powered directly by the live SQLite ledger (`drabyashree_ledger.db`):
 *   - `daily_stock_summary` (250d OHLCV across ~420 symbols)
 *   - `daily_broker_ledger` (72d broker-by-scrip ledger with cross_vol)
 *   - `floorsheet_contracts` (rolling 5d tick-level contracts)
 *   - `scrip_fundamentals` + `nepse_all_dividends.json` + lock-in registries
 *
 * Zero mock data. Zero synthetic Z-scores. Ex-corporate-action adjusted multi-bar
 * indicators. Self-cross stripped by default on all institutional order-flow tools.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { isPureNepseEquity } from '../../src/utils/nepseEquityFilter.js';
import { isMarketOpen, formatNptDateIso } from '../../src/utils/nepseCalendar.js';
import { getDistinctTradeDatesFast } from './sqliteFastQueries.mjs';
import {
  calculateEMA,
  calculateSMA,
  calculateMACD,
  calculateRSI,
  calculateATR,
  calculateBollingerBands,
  calculateMFI,
} from '../../src/utils/indicators.js';
import { getBrokerName } from '../../src/utils/sharedBrokerAggregationEngine.js';
import { getEvaluatedPromoterLockinList } from './promoterLockinEngine.mjs';
import { NEPSE_CIRCUIT_BAND_PCT, NEPSE_CIRCUIT_SHIFT_DATE } from './nepseRules.mjs';

const resolveEffectiveCircuitPct = (dateIso) => {
  const d = String(dateIso || '').slice(0, 10);
  if (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && d < (NEPSE_CIRCUIT_SHIFT_DATE || '2026-04-20')) {
    return 10.0;
  }
  return Number(NEPSE_CIRCUIT_BAND_PCT || 15.0);
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const DIVIDENDS_JSON = path.join(DATA_DIR, 'nepse_all_dividends.json');
const MF_LOCKIN_JSON = path.join(DATA_DIR, 'mf_lockin_registry.json');
const PROMOTER_LOCKIN_JSON = path.join(DATA_DIR, 'promoter_lockin_registry.json');

let _dividendsCache = null;
let _dividendsMtime = 0;

export function loadAllDividendsMap() {
  try {
    if (!fs.existsSync(DIVIDENDS_JSON)) return {};
    const st = fs.statSync(DIVIDENDS_JSON);
    if (_dividendsCache && st.mtimeMs === _dividendsMtime) return _dividendsCache;
    _dividendsCache = JSON.parse(fs.readFileSync(DIVIDENDS_JSON, 'utf8')) || {};
    _dividendsMtime = st.mtimeMs;
    return _dividendsCache;
  } catch (_) {
    return {};
  }
}

export function loadMfLockinRegistry() {
  try {
    if (!fs.existsSync(MF_LOCKIN_JSON)) return [];
    const parsed = JSON.parse(fs.readFileSync(MF_LOCKIN_JSON, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function extractTimeOfDay(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const tIdx = s.indexOf('T');
  const part = tIdx >= 0 ? s.slice(tIdx + 1) : s;
  const m = part.match(/^(\d{2}:\d{2}(?::\d{2})?)/);
  return m ? m[1] : part.slice(0, 8);
}

/**
 * Corporate-action backward price adjustment on OHLC bars using verified book-closure dates.
 * Prevents fake RSI/MACD divergences and fake RS drops on Nepal bonus/right share ex-dates.
 */
export function adjustCandlesForBookClosures(candles, dividendEvents = []) {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  if (!Array.isArray(dividendEvents) || dividendEvents.length === 0) return candles;

  const firstDate = String(candles[0]?.trade_date || candles[0]?.date || '').slice(0, 10);
  const lastDate = String(candles[candles.length - 1]?.trade_date || candles[candles.length - 1]?.date || '').slice(0, 10);

  const relevantEvents = dividendEvents
    .map(ev => {
      const bc = String(ev?.bookClosure || ev?.book_close_date || '').slice(0, 10);
      const bonusPct = Number(ev?.bonusShare || ev?.bonus_share_pct || 0);
      const rightPct = Number(ev?.rightShare || ev?.right_share_pct || 0);
      return { bc, bonusPct, rightPct };
    })
    .filter(ev => /^\d{4}-\d{2}-\d{2}$/.test(ev.bc) && ev.bc > firstDate && ev.bc <= lastDate && (ev.bonusPct > 0 || ev.rightPct > 0))
    .sort((a, b) => a.bc.localeCompare(b.bc));

  if (relevantEvents.length === 0) return candles;

  // Verify actual ex-date gap before adjusting (skip if SQLite series is already exchange-adjusted)
  const adjusted = candles.map(c => ({ ...c }));
  for (const ev of relevantEvents) {
    const idx = adjusted.findIndex(c => String(c.trade_date || c.date || '').slice(0, 10) >= ev.bc);
    if (idx <= 0) continue;
    const prevClose = Number(adjusted[idx - 1].close_price ?? adjusted[idx - 1].close ?? 0);
    const exOpen = Number(adjusted[idx].open_price ?? adjusted[idx].open ?? adjusted[idx].close_price ?? adjusted[idx].close ?? 0);
    if (prevClose <= 0 || exOpen <= 0) continue;

    const B = ev.bonusPct / 100;
    const R = ev.rightPct / 100;
    const theoreticalEx = (prevClose + R * 100) / (1 + B + R);
    const expectedDropPct = ((prevClose - theoreticalEx) / prevClose) * 100;
    const actualDropPct = ((prevClose - exOpen) / prevClose) * 100;

    // Only apply backward multiplier if raw price actually dropped by >= 55% of the theoretical ex-date drop
    if (expectedDropPct >= 3 && actualDropPct >= expectedDropPct * 0.55) {
      const factor = theoreticalEx / prevClose;
      for (let i = 0; i < idx; i++) {
        const bar = adjusted[i];
        if (bar.open_price != null) bar.open_price = +(Number(bar.open_price) * factor).toFixed(2);
        if (bar.high_price != null) bar.high_price = +(Number(bar.high_price) * factor).toFixed(2);
        if (bar.low_price != null) bar.low_price = +(Number(bar.low_price) * factor).toFixed(2);
        if (bar.close_price != null) bar.close_price = +(Number(bar.close_price) * factor).toFixed(2);
        if (bar.open != null) bar.open = +(Number(bar.open) * factor).toFixed(2);
        if (bar.high != null) bar.high = +(Number(bar.high) * factor).toFixed(2);
        if (bar.low != null) bar.low = +(Number(bar.low) * factor).toFixed(2);
        if (bar.close != null) bar.close = +(Number(bar.close) * factor).toFixed(2);
      }
    }
  }
  return adjusted;
}

function calcRsiSeries(closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  if (closes.length < period + 1) return out;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gains += d; else losses -= d;
  }
  let ag = gains / period;
  let al = losses / period;
  out[period] = (ag === 0 && al === 0) ? 50 : (al === 0 ? 100 : +(100 - 100 / (1 + ag / al)).toFixed(2));
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + (d > 0 ? d : 0)) / period;
    al = (al * (period - 1) + (d < 0 ? -d : 0)) / period;
    out[i] = (ag === 0 && al === 0) ? 50 : (al === 0 ? 100 : +(100 - 100 / (1 + ag / al)).toFixed(2));
  }
  return out;
}

function calcMacdHistSeries(closes, shortP = 12, longP = 26, signalP = 9) {
  const n = closes.length;
  const hist = new Array(n).fill(null);
  const macdLine = new Array(n).fill(null);
  const signalLine = new Array(n).fill(null);
  if (n < longP + signalP) return { macdLine, signalLine, hist };
  const emaFast = calculateEMA(closes, shortP);
  const emaSlow = calculateEMA(closes, longP);
  const validMacd = [];
  const validIdx = [];
  for (let i = longP - 1; i < n; i++) {
    if (emaFast[i] != null && emaSlow[i] != null) {
      const m = emaFast[i] - emaSlow[i];
      macdLine[i] = m;
      validMacd.push(m);
      validIdx.push(i);
    }
  }
  const sig = calculateEMA(validMacd, signalP);
  for (let k = 0; k < validIdx.length; k++) {
    const idx = validIdx[k];
    if (sig[k] != null) {
      signalLine[idx] = sig[k];
      hist[idx] = +(macdLine[idx] - sig[k]).toFixed(3);
    }
  }
  return { macdLine, signalLine, hist };
}

function calcMfiSeries(bars, period = 14) {
  const n = bars.length;
  const out = new Array(n).fill(null);
  if (n < period + 1) return out;
  const tp = bars.map(b => (b.high + b.low + b.close) / 3);
  const posFlow = new Array(n).fill(0);
  const negFlow = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const mf = tp[i] * Math.max(0, bars[i].volume || 0);
    if (tp[i] > tp[i - 1]) posFlow[i] = mf;
    else if (tp[i] < tp[i - 1]) negFlow[i] = mf;
  }
  for (let i = period; i < n; i++) {
    let pSum = 0, nSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      pSum += posFlow[j];
      nSum += negFlow[j];
    }
    if (pSum === 0 && nSum === 0) out[i] = 50;
    else if (nSum === 0) out[i] = 100;
    else out[i] = +(100 - 100 / (1 + pSum / nSum)).toFixed(2);
  }
  return out;
}

function calcStochSeries(bars, period = 14) {
  const n = bars.length;
  const kArr = new Array(n).fill(null);
  const dArr = new Array(n).fill(null);
  if (n < period + 3) return { kArr, dArr };
  for (let i = period - 1; i < n; i++) {
    let hi = -Infinity, lo = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      if (bars[j].high > hi) hi = bars[j].high;
      if (bars[j].low < lo) lo = bars[j].low;
    }
    if (hi > lo) {
      kArr[i] = +(((bars[i].close - lo) / (hi - lo)) * 100).toFixed(2);
    }
  }
  for (let i = period + 1; i < n; i++) {
    if (kArr[i] != null && kArr[i - 1] != null && kArr[i - 2] != null) {
      dArr[i] = +((kArr[i] + kArr[i - 1] + kArr[i - 2]) / 3).toFixed(2);
    }
  }
  return { kArr, dArr };
}

/**
 * Detects confirmed swing pivots (left=3, right=2) and identifies Regular & Hidden
 * Bullish/Bearish divergences across RSI(14), MACD Histogram, and MFI(14).
 */
export function detectOscillatorDivergences(bars, rsiSeries, macdHistSeries, mfiSeries) {
  const n = bars.length;
  if (n < 30) return [];
  const startIdx = Math.max(20, n - 45);
  const left = 3;
  const right = 2;

  const swingLows = [];
  const swingHighs = [];

  for (let i = startIdx; i <= n - 1 - right; i++) {
    const lowI = bars[i].low;
    const highI = bars[i].high;
    let isLow = true;
    let isHigh = true;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i || j < 0 || j >= n) continue;
      if (bars[j].low <= lowI) isLow = false;
      if (bars[j].high >= highI) isHigh = false;
    }
    if (isLow) swingLows.push(i);
    if (isHigh) swingHighs.push(i);
  }

  const results = [];
  const checkOscillator = (name, series, minDiff) => {
    // Check Bullish (swing lows) — recent second pivot must be within last 12 bars
    if (swingLows.length >= 2) {
      const i2 = swingLows[swingLows.length - 1];
      const i1 = swingLows[swingLows.length - 2];
      if (n - 1 - i2 <= 12 && i2 - i1 >= 4 && i2 - i1 <= 35) {
        const p1 = bars[i1].low, p2 = bars[i2].low;
        const o1 = series[i1], o2 = series[i2];
        if (o1 != null && o2 != null) {
          const priceDiffPct = ((p2 - p1) / Math.max(1e-6, p1)) * 100;
          const oscDiff = o2 - o1;
          if (priceDiffPct <= -1.2 && oscDiff >= minDiff) {
            results.push({
              oscillator: name,
              kind: 'REGULAR_BULL',
              direction: 'BULL',
              label: `Regular Bullish ${name} Divergence`,
              pivot1Date: bars[i1].date,
              pivot2Date: bars[i2].date,
              pivot1Price: p1,
              pivot2Price: p2,
              pivot1Osc: +Number(o1).toFixed(2),
              pivot2Osc: +Number(o2).toFixed(2),
              strength: +Math.min(99, Math.round(55 + Math.abs(oscDiff) * (name === 'MACD' ? 6 : 2.2) + Math.abs(priceDiffPct) * 1.5)).toFixed(0),
            });
          } else if (priceDiffPct >= 1.2 && oscDiff <= -minDiff) {
            results.push({
              oscillator: name,
              kind: 'HIDDEN_BULL',
              direction: 'BULL',
              label: `Hidden Bullish ${name} Divergence`,
              pivot1Date: bars[i1].date,
              pivot2Date: bars[i2].date,
              pivot1Price: p1,
              pivot2Price: p2,
              pivot1Osc: +Number(o1).toFixed(2),
              pivot2Osc: +Number(o2).toFixed(2),
              strength: +Math.min(95, Math.round(50 + Math.abs(oscDiff) * (name === 'MACD' ? 5 : 1.8) + Math.abs(priceDiffPct) * 1.2)).toFixed(0),
            });
          }
        }
      }
    }

    // Check Bearish (swing highs) — recent second pivot must be within last 12 bars
    if (swingHighs.length >= 2) {
      const i2 = swingHighs[swingHighs.length - 1];
      const i1 = swingHighs[swingHighs.length - 2];
      if (n - 1 - i2 <= 12 && i2 - i1 >= 4 && i2 - i1 <= 35) {
        const p1 = bars[i1].high, p2 = bars[i2].high;
        const o1 = series[i1], o2 = series[i2];
        if (o1 != null && o2 != null) {
          const priceDiffPct = ((p2 - p1) / Math.max(1e-6, p1)) * 100;
          const oscDiff = o2 - o1;
          if (priceDiffPct >= 1.2 && oscDiff <= -minDiff) {
            results.push({
              oscillator: name,
              kind: 'REGULAR_BEAR',
              direction: 'BEAR',
              label: `Regular Bearish ${name} Divergence`,
              pivot1Date: bars[i1].date,
              pivot2Date: bars[i2].date,
              pivot1Price: p1,
              pivot2Price: p2,
              pivot1Osc: +Number(o1).toFixed(2),
              pivot2Osc: +Number(o2).toFixed(2),
              strength: +Math.min(99, Math.round(55 + Math.abs(oscDiff) * (name === 'MACD' ? 6 : 2.2) + Math.abs(priceDiffPct) * 1.5)).toFixed(0),
            });
          } else if (priceDiffPct <= -1.2 && oscDiff >= minDiff) {
            results.push({
              oscillator: name,
              kind: 'HIDDEN_BEAR',
              direction: 'BEAR',
              label: `Hidden Bearish ${name} Divergence`,
              pivot1Date: bars[i1].date,
              pivot2Date: bars[i2].date,
              pivot1Price: p1,
              pivot2Price: p2,
              pivot1Osc: +Number(o1).toFixed(2),
              pivot2Osc: +Number(o2).toFixed(2),
              strength: +Math.min(95, Math.round(50 + Math.abs(oscDiff) * (name === 'MACD' ? 5 : 1.8) + Math.abs(priceDiffPct) * 1.2)).toFixed(0),
            });
          }
        }
      }
    }
  };

  checkOscillator('RSI', rsiSeries, 3.0);
  checkOscillator('MACD', macdHistSeries, 0.35);
  checkOscillator('MFI', mfiSeries, 5.0);
  return results;
}

/**
 * Detects genuine yesterday (T-1) -> today (T) fresh indicator crossovers/inflections.
 */
export function detectFreshIndicatorSignals(bars, rsiSeries, macdObj, ema20Arr, sma50Arr, stochObj, rvol20) {
  const n = bars.length;
  if (n < 22) return [];
  const i = n - 1;
  const p = n - 2;
  const signals = [];
  const volConfirmed = rvol20 != null && rvol20 >= 1.2;

  // 1. RSI-14 fresh threshold crosses
  const rPrev = rsiSeries[p], rCurr = rsiSeries[i];
  if (rPrev != null && rCurr != null) {
    if (rPrev < 30 && rCurr >= 30) {
      signals.push({ id: 'RSI_OVERSOLD_CROSS', indicator: 'RSI(14)', direction: 'BULL', label: 'RSI Crossed Above 30 (Oversold Reversal)', prevVal: rPrev, currVal: rCurr, confirmedByVolume: volConfirmed });
    } else if (rPrev < 50 && rCurr >= 50) {
      signals.push({ id: 'RSI_BULL_ZONE', indicator: 'RSI(14)', direction: 'BULL', label: 'RSI Crossed Above 50 (Bull Momentum)', prevVal: rPrev, currVal: rCurr, confirmedByVolume: volConfirmed });
    } else if (rPrev > 70 && rCurr <= 70) {
      signals.push({ id: 'RSI_OVERBOUGHT_EXIT', indicator: 'RSI(14)', direction: 'BEAR', label: 'RSI Dropped Below 70 (Overbought Exit)', prevVal: rPrev, currVal: rCurr, confirmedByVolume: volConfirmed });
    } else if (rPrev > 50 && rCurr <= 50) {
      signals.push({ id: 'RSI_BEAR_ZONE', indicator: 'RSI(14)', direction: 'BEAR', label: 'RSI Crossed Below 50 (Bear Momentum)', prevVal: rPrev, currVal: rCurr, confirmedByVolume: volConfirmed });
    }
  }

  // 2. MACD signal line fresh crossover
  const hPrev = macdObj.hist[p], hCurr = macdObj.hist[i];
  if (hPrev != null && hCurr != null) {
    if (hPrev <= 0 && hCurr > 0) {
      signals.push({ id: 'MACD_BULL_CROSS', indicator: 'MACD(12,26,9)', direction: 'BULL', label: 'Fresh MACD Bullish Crossover', prevVal: hPrev, currVal: hCurr, confirmedByVolume: volConfirmed });
    } else if (hPrev >= 0 && hCurr < 0) {
      signals.push({ id: 'MACD_BEAR_CROSS', indicator: 'MACD(12,26,9)', direction: 'BEAR', label: 'Fresh MACD Bearish Crossover', prevVal: hPrev, currVal: hCurr, confirmedByVolume: volConfirmed });
    }
  }

  // 3. EMA-20 / SMA-50 Golden / Death Cross
  const e20P = ema20Arr[p], e20C = ema20Arr[i], s50P = sma50Arr[p], s50C = sma50Arr[i];
  if (e20P != null && e20C != null && s50P != null && s50C != null) {
    if (e20P <= s50P && e20C > s50C) {
      signals.push({ id: 'EMA20_SMA50_GOLDEN', indicator: 'EMA20/SMA50', direction: 'BULL', label: 'EMA-20 Crossed Above SMA-50', prevVal: +(e20P - s50P).toFixed(2), currVal: +(e20C - s50C).toFixed(2), confirmedByVolume: volConfirmed });
    } else if (e20P >= s50P && e20C < s50C) {
      signals.push({ id: 'EMA20_SMA50_DEATH', indicator: 'EMA20/SMA50', direction: 'BEAR', label: 'EMA-20 Crossed Below SMA-50', prevVal: +(e20P - s50P).toFixed(2), currVal: +(e20C - s50C).toFixed(2), confirmedByVolume: volConfirmed });
    }
  }

  // 4. Price crossing EMA-20 fresh
  if (e20P != null && e20C != null) {
    if (bars[p].close <= e20P && bars[i].close > e20C && bars[i].close > bars[i].open) {
      signals.push({ id: 'PRICE_ABOVE_EMA20', indicator: 'Price/EMA20', direction: 'BULL', label: 'Reclaimed EMA-20 Today', prevVal: bars[p].close, currVal: bars[i].close, confirmedByVolume: volConfirmed });
    } else if (bars[p].close >= e20P && bars[i].close < e20C && bars[i].close < bars[i].open) {
      signals.push({ id: 'PRICE_BELOW_EMA20', indicator: 'Price/EMA20', direction: 'BEAR', label: 'Lost EMA-20 Today', prevVal: bars[p].close, currVal: bars[i].close, confirmedByVolume: volConfirmed });
    }
  }

  // 5. Bollinger Band (20, 2) fresh breakout
  if (n >= 22) {
    const closes = bars.map(b => b.close);
    const bbPrev = calculateBollingerBands(closes.slice(0, -1), 20, 2);
    const bbCurr = calculateBollingerBands(closes, 20, 2);
    if (bbPrev?.upper && bbCurr?.upper) {
      if (bars[p].close <= bbPrev.upper && bars[i].close > bbCurr.upper) {
        signals.push({ id: 'BB_UPPER_BREAK', indicator: 'BB(20,2)', direction: 'BULL', label: 'Fresh Upper Bollinger Band Breakout', prevVal: bars[p].close, currVal: bars[i].close, confirmedByVolume: volConfirmed });
      } else if (bars[p].close >= bbPrev.lower && bars[i].close < bbCurr.lower) {
        signals.push({ id: 'BB_LOWER_BREAK', indicator: 'BB(20,2)', direction: 'BEAR', label: 'Fresh Lower Bollinger Band Breakdown', prevVal: bars[p].close, currVal: bars[i].close, confirmedByVolume: volConfirmed });
      }
    }
  }

  // 6. Stochastic (14, 3) fresh oversold/overbought crossover
  const kP = stochObj.kArr[p], kC = stochObj.kArr[i], dP = stochObj.dArr[p], dC = stochObj.dArr[i];
  if (kP != null && kC != null && dP != null && dC != null) {
    if (kP <= dP && kC > dC && kC < 30) {
      signals.push({ id: 'STOCH_BULL_CROSS', indicator: 'Stoch(14,3)', direction: 'BULL', label: 'Oversold Stochastic Bullish Cross (<30)', prevVal: kP, currVal: kC, confirmedByVolume: volConfirmed });
    } else if (kP >= dP && kC < dC && kC > 75) {
      signals.push({ id: 'STOCH_BEAR_CROSS', indicator: 'Stoch(14,3)', direction: 'BEAR', label: 'Overbought Stochastic Bearish Cross (>75)', prevVal: kP, currVal: kC, confirmedByVolume: volConfirmed });
    }
  }

  return signals;
}

// Memoized cross-sectional cache keyed by latest trade_date in SQLite
let _crossSectionalCache = { asOfDate: null, computedAt: 0, payload: null };

export function invalidateTradersZoneCache() {
  _crossSectionalCache = { asOfDate: null, computedAt: 0, payload: null };
}

/**
 * Computes full-board cross-sectional NEPSE analytics in one fast server-side pass (~200-400ms)
 * and caches by latest SQLite `trade_date`:
 *   - IBD 1-99 RS Rating + 5D RS Delta + Mansfield RS vs NEPSE
 *   - Regular & Hidden RSI/MACD/MFI Divergences (ex-CA adjusted)
 *   - Fresh Indicator Signals (T-1 -> T crossovers)
 *   - Multi-day Volatility (ATR14%, HV20%, ADR20%), Consolidation (NR7, BBW, range5/10/20%),
 *     True 20D Volume Z-Score (excluding today), Up/Down Vol Ratio, Consecutive Circuit Streak
 */
export function computeCrossSectionalAnalytics(db) {
  const latestRow = db.prepare(`SELECT MAX(trade_date) AS d FROM daily_stock_summary WHERE is_quarantined = 0`).get();
  const asOfDate = latestRow?.d || null;
  if (!asOfDate) {
    return { asOfDate: null, bySymbol: {}, rsRatings: [], divergences: [], freshSignals: [], circuitStreakMap: {} };
  }

  if (_crossSectionalCache.asOfDate === asOfDate && _crossSectionalCache.payload && (Date.now() - _crossSectionalCache.computedAt < 10 * 60 * 1000)) {
    return _crossSectionalCache.payload;
  }

  const startedAt = Date.now();
  const dividendsMap = loadAllDividendsMap();

  // Load sector map from scrip_fundamentals
  const sectorMap = new Map();
  try {
    const fundRows = db.prepare(`SELECT symbol, sector FROM scrip_fundamentals`).all();
    for (const r of fundRows) {
      if (r.symbol) sectorMap.set(String(r.symbol).toUpperCase(), r.sector || 'Others');
    }
  } catch (_) {}

  // Fetch 260 sessions of OHLCV in one indexed sequential scan
  const rows = db.prepare(`
    SELECT symbol, trade_date, open_price, high_price, low_price, close_price, total_volume, total_turnover
    FROM daily_stock_summary
    WHERE is_quarantined = 0 AND close_price > 0
    ORDER BY symbol ASC, trade_date ASC
  `).all();

  const grouped = new Map();
  for (const r of rows) {
    const sym = String(r.symbol || '').toUpperCase().trim();
    if (!sym) continue;
    let arr = grouped.get(sym);
    if (!arr) { arr = []; grouped.set(sym, arr); }
    arr.push(r);
  }

  // Compute proxy NEPSE equal-weighted / benchmark curve from NEPSE symbol if stored, else median market return
  const nepseRaw = grouped.get('NEPSE') || null;
  const nepseCloseByDate = new Map();
  if (nepseRaw && nepseRaw.length >= 20) {
    for (const b of nepseRaw) nepseCloseByDate.set(b.trade_date, Number(b.close_price));
  }

  // Also fetch 5-session cross-stripped broker concentration (BCR3, NBAR, lead broker) for screener & stock modal
  const brokerFlow5dMap = new Map();
  try {
    const bDates = getDistinctTradeDatesFast(db, 'daily_broker_ledger', { limit: 5, nonQuarantined: true });
    if (bDates.length > 0) {
      const ph = bDates.map(() => '?').join(',');
      const bRows = db.prepare(`
        SELECT symbol, broker_id, SUM(buy_vol) AS buy_vol, SUM(sell_vol) AS sell_vol, SUM(cross_vol) AS cross_vol, SUM(buy_amt - sell_amt) AS net_amt
        FROM daily_broker_ledger
        WHERE trade_date IN (${ph}) AND is_quarantined = 0
        GROUP BY symbol, broker_id
      `).all(...bDates);
      const perSym = new Map();
      for (const r of bRows) {
        const sym = String(r.symbol || '').toUpperCase().trim();
        if (!sym) continue;
        let arr = perSym.get(sym);
        if (!arr) { arr = []; perSym.set(sym, arr); }
        arr.push(r);
      }
      for (const [sym, list] of perSym.entries()) {
        let extBuyTotal = 0;
        let churnTotal = 0;
        const netBuyers = [];
        const netSellers = [];
        const byExtBuy = [];
        for (const r of list) {
          const extBuy = Math.max(0, Number(r.buy_vol || 0) - Number(r.cross_vol || 0));
          const extSell = Math.max(0, Number(r.sell_vol || 0) - Number(r.cross_vol || 0));
          const netVol = Number(r.buy_vol || 0) - Number(r.sell_vol || 0);
          extBuyTotal += extBuy;
          churnTotal += Math.min(extBuy, extSell);
          byExtBuy.push({ brokerId: r.broker_id, extBuy });
          if (netVol > 0) netBuyers.push({ brokerId: r.broker_id, netVol, netAmt: Number(r.net_amt || 0) });
          else if (netVol < 0) netSellers.push({ brokerId: r.broker_id, netVol: Math.abs(netVol) });
        }
        if (extBuyTotal <= 0 || netBuyers.length === 0) continue;
        byExtBuy.sort((a, b) => b.extBuy - a.extBuy);
        netBuyers.sort((a, b) => b.netVol - a.netVol);
        netSellers.sort((a, b) => b.netVol - a.netVol);
        const top3ExtBuy = byExtBuy.slice(0, 3).reduce((s, x) => s + x.extBuy, 0);
        const top3NetBuy = netBuyers.slice(0, 3).reduce((s, x) => s + x.netVol, 0);
        const top3NetSell = netSellers.slice(0, 3).reduce((s, x) => s + x.netVol, 0);
        const lead = netBuyers[0];
        brokerFlow5dMap.set(sym, {
          bcr3BuyPct: +Math.min(100, (top3ExtBuy / extBuyTotal) * 100).toFixed(1),
          nbar5d: top3NetSell > 0 ? +(top3NetBuy / top3NetSell).toFixed(2) : (top3NetBuy > 0 ? 3.0 : 1.0),
          brokerChurn5dPct: +Math.min(100, (churnTotal / extBuyTotal) * 100).toFixed(1),
          leadBrokerId: lead.brokerId,
          leadBrokerName: getBrokerName(lead.brokerId),
          leadNetAmt5d: Math.round(lead.netAmt),
          brokerWindowDays: bDates.length,
        });
      }
    }
  } catch (_) {}

  const bySymbol = {};
  const rsCandidates = [];
  const rsCandidates5dAgo = [];
  const allDivergences = [];
  const allFreshSignals = [];
  const circuitStreakMap = {};

  for (const [sym, rawBars] of grouped.entries()) {
    if (sym === 'NEPSE' || rawBars.length < 5) continue;
    const sector = sectorMap.get(sym) || 'Others';
    if (!isPureNepseEquity({ symbol: sym, sector })) continue;

    // Only keep last 260 bars and apply ex-book-closure adjustment
    const trimmed = rawBars.length > 260 ? rawBars.slice(-260) : rawBars;
    const adjRaw = adjustCandlesForBookClosures(trimmed, dividendsMap[sym] || []);

    const rawBarsTrimmed = trimmed.map(b => ({
      date: String(b.trade_date).slice(0, 10),
      open: Number(b.open_price || b.close_price || 0),
      high: Number(b.high_price || b.close_price || 0),
      low: Number(b.low_price || b.close_price || 0),
      close: Number(b.close_price || 0),
      volume: Number(b.total_volume || 0),
      turnover: Number(b.total_turnover || 0),
    })).filter(b => b.close > 0);
    const rawN = rawBarsTrimmed.length;
    const rawLtp = rawN > 0 ? rawBarsTrimmed[rawN - 1].close : 0;
    const rawPrevClose = rawN >= 2 ? rawBarsTrimmed[rawN - 2].close : rawLtp;
    const rawPChange = rawPrevClose > 0 ? +(((rawLtp - rawPrevClose) / rawPrevClose) * 100).toFixed(2) : 0;

    const bars = adjRaw.map(b => ({
      date: String(b.trade_date).slice(0, 10),
      open: Number(b.open_price || b.close_price || 0),
      high: Number(b.high_price || b.close_price || 0),
      low: Number(b.low_price || b.close_price || 0),
      close: Number(b.close_price || 0),
      volume: Number(b.total_volume || 0),
      turnover: Number(b.total_turnover || 0),
    })).filter(b => b.close > 0);

    const n = bars.length;
    if (n < 5) continue;

    // Implicit ex-book-closure / corporate-action cliff guard for unrecorded bonus/right adjustments
    // (e.g. MHL -29.4% or MSHL 15% bonus ex-date gap opening >= 10% below prevClose & staying <99% of prevClose)
    let exCaDetectedOnLatest = false;
    for (let idx = 5; idx < n; idx++) {
      const pc = bars[idx - 1].close;
      if (pc <= 0) continue;
      const lim = resolveEffectiveCircuitPct(bars[idx].date);
      const exOpen = bars[idx].open > 0 ? bars[idx].open : bars[idx].close;
      const gapPct = ((exOpen - pc) / pc) * 100;
      const stayBelow = bars[idx].high < pc * 0.99;
      const barPChg = ((bars[idx].close - pc) / pc) * 100;
      // NEPSE normal opening pre-open price change cap is ±2% vs prevClose; an opening gap <= -10% is almost always ex-bonus/right adjustment
      const isStrongExGap = gapPct <= -(lim + 1.0) || (gapPct <= -10.0 && barPChg <= -(lim - 0.5));
      if (isStrongExGap && stayBelow) {
        const factor = exOpen / pc;
        for (let k = 0; k < idx; k++) {
          bars[k].open = +(bars[k].open * factor).toFixed(2);
          bars[k].high = +(bars[k].high * factor).toFixed(2);
          bars[k].low = +(bars[k].low * factor).toFixed(2);
          bars[k].close = +(bars[k].close * factor).toFixed(2);
        }
        if (idx === n - 1) exCaDetectedOnLatest = true;
      }
    }

    const last = bars[n - 1];
    const prev = bars[n - 2];
    const ltp = last.close;
    const prevClose = prev.close;
    const pChange = exCaDetectedOnLatest
      ? (last.open > 0 ? +(((ltp - last.open) / last.open) * 100).toFixed(2) : 0)
      : (prevClose > 0 ? +(((ltp - prevClose) / prevClose) * 100).toFixed(2) : 0);
    if (!exCaDetectedOnLatest && n >= 6) {
      const latestLim = resolveEffectiveCircuitPct(last.date);
      if (Math.abs(rawPChange) > latestLim + 0.75) {
        exCaDetectedOnLatest = true;
      }
    }

    // 20D baseline liquidity & true sample stdDev volume Z-score (strictly excluding today!)
    const prev20Bars = bars.slice(Math.max(0, n - 21), n - 1);
    const avgTurnover20 = prev20Bars.length > 0
      ? prev20Bars.reduce((s, b) => s + b.turnover, 0) / prev20Bars.length
      : last.turnover;
    const avgVol20 = prev20Bars.length > 0
      ? prev20Bars.reduce((s, b) => s + b.volume, 0) / prev20Bars.length
      : last.volume;
    const rvol20 = avgVol20 > 0 ? +(last.volume / avgVol20).toFixed(2) : null;

    let volZScore20 = null;
    if (prev20Bars.length >= 5) {
      const variance = prev20Bars.reduce((s, b) => s + Math.pow(b.volume - avgVol20, 2), 0) / Math.max(1, prev20Bars.length - 1);
      const std = Math.sqrt(Math.max(0, variance));
      volZScore20 = std > 1e-6 ? +((last.volume - avgVol20) / std).toFixed(2) : 0;
    }

    // Up-Vol / Down-Vol ratio (10D) + Volume Dry-Up (VCP prep)
    const last10 = bars.slice(-10);
    let upVol = 0, downVol = 0;
    for (let k = 1; k < last10.length; k++) {
      if (last10[k].close >= last10[k - 1].close) upVol += last10[k].volume;
      else downVol += last10[k].volume;
    }
    const upDownVolRatio10 = downVol > 0 ? +(upVol / downVol).toFixed(2) : (upVol > 0 ? 5.0 : 1.0);
    const avgVol5 = bars.slice(-5).reduce((s, b) => s + b.volume, 0) / Math.min(5, n);
    const isVolumeDryUp = avgVol20 > 0 && avgVol5 < avgVol20 * 0.65;

    // Multi-day volatility: ATR(14)%, HV20 (annualized 250 sessions), ADR(20)%
    const atr14 = n >= 15 ? calculateATR(bars, 14) : null;
    const atr14Pct = (atr14 != null && ltp > 0) ? +((atr14 / ltp) * 100).toFixed(2) : null;

    let hv20Pct = null;
    if (n >= 21) {
      const logRets = [];
      for (let k = n - 20; k < n; k++) {
        if (bars[k - 1].close > 0 && bars[k].close > 0) {
          logRets.push(Math.log(bars[k].close / bars[k - 1].close));
        }
      }
      if (logRets.length >= 15) {
        const meanR = logRets.reduce((a, b) => a + b, 0) / logRets.length;
        const varR = logRets.reduce((s, r) => s + Math.pow(r - meanR, 2), 0) / Math.max(1, logRets.length - 1);
        hv20Pct = +(Math.sqrt(Math.max(0, varR)) * Math.sqrt(250) * 100).toFixed(2);
      }
    }

    const adrWin = bars.slice(-Math.min(20, n));
    const adr20Pct = adrWin.length >= 5
      ? +((adrWin.reduce((s, b) => s + (b.low > 0 ? ((b.high - b.low) / b.low) * 100 : 0), 0)) / adrWin.length).toFixed(2)
      : null;

    // Multi-day consolidation: range5/10/20%, BBW(20,2)%, NR7
    const rangePct = (k) => {
      const sl = bars.slice(-Math.min(k, n));
      const hi = Math.max(...sl.map(b => b.high));
      const lo = Math.min(...sl.map(b => b.low).filter(v => v > 0));
      return lo > 0 ? +(((hi - lo) / lo) * 100).toFixed(2) : null;
    };
    const range5Pct = rangePct(5);
    const range10Pct = rangePct(10);
    const range20Pct = rangePct(20);
    const closes = bars.map(b => b.close);
    const bbCurr = n >= 20 ? calculateBollingerBands(closes, 20, 2) : null;
    const bbw20Pct = (bbCurr?.upper && bbCurr?.lower && bbCurr?.middle > 0)
      ? +(((bbCurr.upper - bbCurr.lower) / bbCurr.middle) * 100).toFixed(2)
      : null;
    let isNr7 = false;
    if (n >= 7) {
      const todayRange = last.high - last.low;
      const prior6Min = Math.min(...bars.slice(-7, -1).map(b => b.high - b.low));
      isNr7 = todayRange >= 0 && todayRange <= prior6Min;
    }

    // Consecutive circuit streak (regime-aware: ±15% post-2026-04-20, ±10% prior)
    let posCircuitStreak = 0;
    let negCircuitStreak = 0;
    for (let k = n - 1; k >= 1; k--) {
      const pc = bars[k - 1].close;
      if (pc <= 0) break;
      const chgPct = ((bars[k].close - pc) / pc) * 100;
      const lim = resolveEffectiveCircuitPct(bars[k].date);
      const thresh = lim - 0.6; // e.g. >= 14.4% on 15% band, >= 9.4% on 10% band
      if (chgPct >= thresh && negCircuitStreak === 0) posCircuitStreak++;
      else if (chgPct <= -thresh && posCircuitStreak === 0) negCircuitStreak++;
      else break;
    }
    circuitStreakMap[sym] = { posCircuitStreak, negCircuitStreak };

    // Multi-horizon returns for IBD 1-99 RS Rating
    const retN = (offset) => {
      if (n <= offset) return null;
      const baseC = bars[n - 1 - offset].close;
      return baseC > 0 ? +(((ltp - baseC) / baseC) * 100).toFixed(2) : null;
    };
    const ret1w = retN(5);
    const ret1m = retN(22);
    const ret3m = retN(63);
    const ret6m = retN(126);
    const ret9m = retN(189);
    const ret1y = retN(Math.min(249, n - 1));

    // Weighted IBD RS raw score (exclude ultra-new IPOs <40 bars & skip debut circuit lock bars)
    const calcWeightedRawRs = (endIdx) => {
      if (n < 40) return null;
      const cEnd = bars[endIdx]?.close || 0;
      if (cEnd <= 0) return null;
      let minAnchorIdx = n < 235 ? Math.min(10, Math.floor(n / 4)) : 0;
      if (n < 295) {
        // Advance past extended IPO upper-circuit lock runs before true price discovery
        const maxSkip = Math.min(45, Math.floor(n / 3));
        let lastLockIdx = -1;
        let lockCount = 0;
        for (let i = 1; i <= maxSkip; i++) {
          const prevC = bars[i - 1]?.close || 0;
          const curC = bars[i]?.close || 0;
          if (prevC <= 0 || curC <= 0) break;
          const chg = ((curC - prevC) / prevC) * 100;
          const lim = resolveEffectiveCircuitPct(bars[i].date);
          if (chg >= lim - 1.5) {
            lastLockIdx = i;
            lockCount++;
          } else if (i - lastLockIdx > 2) {
            break;
          }
        }
        if (lockCount >= 3 && lastLockIdx >= minAnchorIdx) {
          minAnchorIdx = Math.min(maxSkip, lastLockIdx + 1);
        }
      }
      const legs = [
        { off: 63, w: 0.40 },
        { off: 126, w: 0.20 },
        { off: 189, w: 0.20 },
        { off: 249, w: 0.20 },
      ];
      let wSum = 0, valSum = 0;
      for (const leg of legs) {
        const anchorIdx = endIdx - leg.off;
        if (anchorIdx >= minAnchorIdx && bars[anchorIdx]?.close > 0) {
          const r = ((cEnd - bars[anchorIdx].close) / bars[anchorIdx].close) * 100;
          valSum += r * leg.w;
          wSum += leg.w;
        }
      }
      if (wSum === 0 && endIdx - 20 >= minAnchorIdx && bars[endIdx - 20]?.close > 0) {
        return ((cEnd - bars[endIdx - 20].close) / bars[endIdx - 20].close) * 100;
      }
      return wSum > 0 ? valSum / wSum : null;
    };

    const rawRsNow = calcWeightedRawRs(n - 1);
    const rawRs5dAgo = n >= 26 ? calcWeightedRawRs(n - 6) : null;

    // Indicators for Fresh Signals & Divergences
    const rsiSeries = calcRsiSeries(closes, 14);
    const macdObj = calcMacdHistSeries(closes, 12, 26, 9);
    const mfiSeries = calcMfiSeries(bars, 14);
    const ema20Arr = calculateEMA(closes, 20);
    const sma50Arr = calculateSMA(closes, 50);
    const stochObj = calcStochSeries(bars, 14);

    const rsi14 = rsiSeries[n - 1];
    const ema20 = ema20Arr[n - 1] != null ? +ema20Arr[n - 1].toFixed(2) : null;
    const sma50 = sma50Arr[n - 1] != null ? +sma50Arr[n - 1].toFixed(2) : null;
    const trendContext = (ema20 && sma50)
      ? (ltp > ema20 && ema20 > sma50 ? 'UPTREND' : (ltp < ema20 && ema20 < sma50 ? 'DOWNTREND' : 'SIDEWAYS'))
      : 'NEUTRAL';

    // Liquidity gate for divergences & fresh signals (avoid 10-kitta illiquid noise)
    const isLiquidForSignals = avgTurnover20 >= 1_000_000 || last.turnover >= 1_500_000;
    const divergences = isLiquidForSignals
      ? detectOscillatorDivergences(bars, rsiSeries, macdObj.hist, mfiSeries)
      : [];
    const freshSignals = isLiquidForSignals
      ? detectFreshIndicatorSignals(bars, rsiSeries, macdObj, ema20Arr, sma50Arr, stochObj, rvol20)
      : [];

    if (rawRsNow != null && (avgTurnover20 >= 500_000 || last.turnover >= 1_000_000)) {
      rsCandidates.push({ sym, rawRs: rawRsNow });
    }
    if (rawRs5dAgo != null && (avgTurnover20 >= 500_000 || last.turnover >= 1_000_000)) {
      rsCandidates5dAgo.push({ sym, rawRs: rawRs5dAgo });
    }

    const bf5 = brokerFlow5dMap.get(sym) || null;
    const entry = {
      symbol: sym,
      sector,
      asOfDate: last.date,
      ltp,
      prevClose,
      rawPrevClose,
      pChange,
      rawPChange,
      exCaDetectedOnLatest,
      bcr3BuyPct: bf5?.bcr3BuyPct ?? null,
      nbar5d: bf5?.nbar5d ?? null,
      brokerChurn5dPct: bf5?.brokerChurn5dPct ?? null,
      leadBrokerId: bf5?.leadBrokerId ?? null,
      leadBrokerName: bf5?.leadBrokerName ?? null,
      leadNetAmt5d: bf5?.leadNetAmt5d ?? null,
      brokerWindowDays: bf5?.brokerWindowDays ?? null,
      volume: last.volume,
      turnover: last.turnover,
      avgTurnover20: Math.round(avgTurnover20),
      avgVol20: Math.round(avgVol20),
      rvol20,
      volZScore20,
      upDownVolRatio10,
      isVolumeDryUp,
      atr14,
      atr14Pct,
      hv20Pct,
      adr20Pct,
      range5Pct,
      range10Pct,
      range20Pct,
      bbw20Pct,
      isNr7,
      posCircuitStreak,
      negCircuitStreak,
      ret1w,
      ret1m,
      ret3m,
      ret6m,
      ret9m,
      ret1y,
      rsi14,
      ema20,
      sma50,
      trendContext,
      historyBars: n,
      rsRating: null,
      rsRating5dAgo: null,
      rsDelta5d: null,
      mansfieldRsNepse: null,
      freshSignals,
      divergences,
    };

    bySymbol[sym] = entry;

    for (const d of divergences) {
      allDivergences.push({
        symbol: sym,
        sector,
        ltp,
        pChange,
        turnover: last.turnover,
        rvol20,
        rsi14,
        trendContext,
        exBookClosureAdjusted: true,
        ...d,
      });
    }
    for (const f of freshSignals) {
      allFreshSignals.push({
        symbol: sym,
        sector,
        ltp,
        pChange,
        turnover: last.turnover,
        rvol20,
        rsi14,
        trendContext,
        ...f,
      });
    }
  }

  // Assign cross-sectional 1–99 IBD percentile RS Ratings
  const assignPercentiles = (list, field) => {
    list.sort((a, b) => a.rawRs - b.rawRs);
    const total = list.length;
    if (total === 0) return;
    for (let idx = 0; idx < total; idx++) {
      const pct = total === 1 ? 50 : Math.max(1, Math.min(99, Math.round(1 + (idx / (total - 1)) * 98)));
      if (bySymbol[list[idx].sym]) bySymbol[list[idx].sym][field] = pct;
    }
  };
  assignPercentiles(rsCandidates, 'rsRating');
  assignPercentiles(rsCandidates5dAgo, 'rsRating5dAgo');

  // Compute Mansfield RS approximation vs median 3M market return (or NEPSE index when present)
  const validRet3m = Object.values(bySymbol).map(x => x.ret3m).filter(v => v != null).sort((a, b) => a - b);
  const medianMarketRet3m = validRet3m.length > 0 ? validRet3m[Math.floor(validRet3m.length / 2)] : 0;

  const rsRatings = [];
  for (const s of Object.values(bySymbol)) {
    if (s.rsRating != null) {
      s.rsDelta5d = s.rsRating5dAgo != null ? s.rsRating - s.rsRating5dAgo : null;
      s.mansfieldRsNepse = s.ret3m != null ? +(s.ret3m - medianMarketRet3m).toFixed(2) : null;
      rsRatings.push({
        symbol: s.symbol,
        sector: s.sector,
        ltp: s.ltp,
        pChange: s.pChange,
        turnover: s.turnover,
        avgTurnover20: s.avgTurnover20,
        rsRating: s.rsRating,
        rsRating5dAgo: s.rsRating5dAgo,
        rsDelta5d: s.rsDelta5d,
        mansfieldRsNepse: s.mansfieldRsNepse,
        ret1w: s.ret1w,
        ret1m: s.ret1m,
        ret3m: s.ret3m,
        ret6m: s.ret6m,
        ret1y: s.ret1y,
        rsi14: s.rsi14,
        rvol20: s.rvol20,
        trendContext: s.trendContext,
        partialHistory: s.historyBars < 240,
      });
    }
  }
  rsRatings.sort((a, b) => (b.rsRating - a.rsRating) || ((b.rsDelta5d || 0) - (a.rsDelta5d || 0)));
  allDivergences.sort((a, b) => b.strength - a.strength);
  allFreshSignals.sort((a, b) => (Number(b.confirmedByVolume) - Number(a.confirmedByVolume)) || ((b.rvol20 || 0) - (a.rvol20 || 0)));

  const payload = {
    asOfDate,
    computedMs: Date.now() - startedAt,
    universeCount: Object.keys(bySymbol).length,
    rsRankedCount: rsRatings.length,
    bySymbol,
    rsRatings,
    divergences: allDivergences,
    freshSignals: allFreshSignals,
    circuitStreakMap,
  };

  _crossSectionalCache = { asOfDate, computedAt: Date.now(), payload };
  return payload;
}

/**
 * Queries market-wide Bulk Market Transactions from `floorsheet_contracts` with Self-Cross guard.
 */
export function queryBulkTransactions(db, opts = {}) {
  const latestFsDate = db.prepare(`SELECT MAX(trade_date) AS d FROM floorsheet_contracts WHERE is_quarantined = 0`).get()?.d;
  const targetDate = (opts.date && /^\d{4}-\d{2}-\d{2}$/.test(opts.date)) ? opts.date : latestFsDate;
  if (!targetDate) {
    return { asOfDate: null, isLiveBrokerMasked: isMarketOpen(), rows: [], summary: { totalCount: 0, totalAmount: 0, selfCrossCount: 0, selfCrossAmount: 0 } };
  }

  const minAmt = Math.max(100_000, Number(opts.minAmt || 2_500_000));
  const minKitta = Math.max(0, Number(opts.minKitta || 0));
  const excludeCross = opts.excludeCross !== false && String(opts.excludeCross) !== 'false';
  const symbol = opts.symbol ? String(opts.symbol).toUpperCase().trim() : '';
  const broker = opts.broker ? parseInt(String(opts.broker).replace(/^0+/, ''), 10) : 0;
  const limit = Math.min(300, Math.max(10, Number(opts.limit || 150)));

  // Daily volume & average ticket baseline per symbol for context
  const scripStatsRows = db.prepare(`
    SELECT symbol, COUNT(*) AS trades, SUM(kitta) AS total_kitta, SUM(amount) AS total_amt, AVG(amount) AS avg_ticket
    FROM floorsheet_contracts
    WHERE trade_date = ? AND is_quarantined = 0
    GROUP BY symbol
  `).all(targetDate);
  const scripStatMap = new Map();
  for (const r of scripStatsRows) scripStatMap.set(r.symbol, r);

  // Summary across all prints >= minAmt (including self-crosses so users see exact wash share)
  const sumRow = db.prepare(`
    SELECT
      COUNT(*) AS total_cnt,
      COALESCE(SUM(amount), 0) AS total_amt,
      COALESCE(SUM(CASE WHEN buyer_broker = seller_broker THEN 1 ELSE 0 END), 0) AS cross_cnt,
      COALESCE(SUM(CASE WHEN buyer_broker = seller_broker THEN amount ELSE 0 END), 0) AS cross_amt
    FROM floorsheet_contracts
    WHERE trade_date = ? AND is_quarantined = 0 AND amount >= ? AND kitta >= ?
  `).get(targetDate, minAmt, minKitta);

  const whereParts = [`trade_date = ?`, `is_quarantined = 0`, `amount >= ?`, `kitta >= ?`];
  const params = [targetDate, minAmt, minKitta];
  if (excludeCross) whereParts.push(`buyer_broker != seller_broker`);
  if (symbol) { whereParts.push(`symbol = ?`); params.push(symbol); }
  if (broker > 0) { whereParts.push(`(buyer_broker = ? OR seller_broker = ?)`); params.push(broker, broker); }
  params.push(limit);

  const rawRows = db.prepare(`
    SELECT contract_no, symbol, trade_date, trade_time, buyer_broker, seller_broker, kitta, rate, amount, aggressor_side
    FROM floorsheet_contracts
    WHERE ${whereParts.join(' AND ')}
    ORDER BY amount DESC
    LIMIT ?
  `).all(...params);

  const availableDates = getDistinctTradeDatesFast(db, 'floorsheet_contracts', { limit: 10, nonQuarantined: true });

  const rows = rawRows.map(r => {
    const st = scripStatMap.get(r.symbol);
    const dailyKitta = Number(st?.total_kitta || 0);
    const avgTicket = Number(st?.avg_ticket || 0);
    const isSelfCross = Number(r.buyer_broker) > 0 && Number(r.buyer_broker) === Number(r.seller_broker);
    const tier = r.amount >= 10_000_000 ? 'MEGA_BLOCK_1CR' : (r.amount >= 5_000_000 ? 'INSTITUTIONAL_50L' : (r.amount >= 2_500_000 ? 'BULK_25L' : 'LARGE_PRINT'));
    return {
      contractNo: r.contract_no,
      symbol: r.symbol,
      tradeDate: r.trade_date,
      tradeTime: extractTimeOfDay(r.trade_time),
      buyerBroker: r.buyer_broker,
      buyerName: getBrokerName(r.buyer_broker),
      sellerBroker: r.seller_broker,
      sellerName: getBrokerName(r.seller_broker),
      kitta: r.kitta,
      rate: r.rate,
      amount: r.amount,
      aggressorSide: r.aggressor_side || 'NEUTRAL',
      isSelfCross,
      flowType: isSelfCross ? 'SELF_CROSS_TRANSFER' : 'ARMS_LENGTH_BLOCK',
      tier,
      pctOfDailyVol: dailyKitta > 0 ? +((r.kitta / dailyKitta) * 100).toFixed(2) : null,
      ticketMultiple: avgTicket > 0 ? +(r.amount / avgTicket).toFixed(1) : null,
    };
  });

  return {
    asOfDate: targetDate,
    availableDates,
    isLiveBrokerMasked: isMarketOpen(),
    excludeCross,
    minAmt,
    summary: {
      totalCount: Number(sumRow?.total_cnt || 0),
      totalAmount: Number(sumRow?.total_amt || 0),
      selfCrossCount: Number(sumRow?.cross_cnt || 0),
      selfCrossAmount: Number(sumRow?.cross_amt || 0),
      selfCrossValuePct: sumRow?.total_amt > 0 ? +((sumRow.cross_amt / sumRow.total_amt) * 100).toFixed(1) : 0,
      armsLengthCount: Number(sumRow?.total_cnt || 0) - Number(sumRow?.cross_cnt || 0),
      armsLengthAmount: Number(sumRow?.total_amt || 0) - Number(sumRow?.cross_amt || 0),
    },
    rows,
  };
}

/**
 * Detects genuine Unusual Trades from tick-level floorsheet contracts + 20D turnover baselines
 * (replaces the buggy `turnover > 1Cr` filter).
 */
export function queryUnusualTrades(db, opts = {}) {
  const latestFsDate = db.prepare(`SELECT MAX(trade_date) AS d FROM floorsheet_contracts WHERE is_quarantined = 0`).get()?.d;
  const targetDate = (opts.date && /^\d{4}-\d{2}-\d{2}$/.test(opts.date)) ? opts.date : latestFsDate;
  if (!targetDate) {
    return { asOfDate: null, isLiveBrokerMasked: isMarketOpen(), anomalies: [] };
  }

  const excludeCross = opts.excludeCross !== false && String(opts.excludeCross) !== 'false';
  const minZ = Math.max(1.5, Number(opts.minZ || 2.5));
  const cs = computeCrossSectionalAnalytics(db);

  // Per-scrip ticket distribution on targetDate
  const contracts = db.prepare(`
    SELECT contract_no, symbol, trade_time, buyer_broker, seller_broker, kitta, rate, amount, aggressor_side
    FROM floorsheet_contracts
    WHERE trade_date = ? AND is_quarantined = 0
  `).all(targetDate);

  const bySym = new Map();
  for (const c of contracts) {
    let arr = bySym.get(c.symbol);
    if (!arr) { arr = []; bySym.set(c.symbol, arr); }
    arr.push(c);
  }

  const anomalies = [];
  for (const [sym, list] of bySym.entries()) {
    if (list.length < 8) continue;
    const csEntry = cs.bySymbol[sym];
    if (csEntry && !isPureNepseEquity({ symbol: sym, sector: csEntry.sector })) continue;

    const amts = list.map(c => Number(c.amount || 0));
    const totalKitta = list.reduce((s, c) => s + Number(c.kitta || 0), 0);
    const totalAmt = amts.reduce((a, b) => a + b, 0);
    const mean = totalAmt / list.length;
    const variance = amts.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / Math.max(1, list.length - 1);
    const std = Math.sqrt(Math.max(0, variance));

    // Find top anomalous arm's-length print in this symbol
    let bestPrint = null;
    let bestZ = 0;
    let bestMult = 0;
    let closing15Kitta = 0;

    for (const c of list) {
      const isCross = Number(c.buyer_broker) > 0 && Number(c.buyer_broker) === Number(c.seller_broker);
      const hhmm = extractTimeOfDay(c.trade_time).slice(0, 5);
      if (hhmm >= '14:45' && hhmm <= '15:05') closing15Kitta += Number(c.kitta || 0);
      if (excludeCross && isCross) continue;
      if (c.amount < 500_000) continue;
      const z = std > 1 ? (c.amount - mean) / std : 0;
      const mult = mean > 0 ? c.amount / mean : 0;
      if ((z >= minZ || mult >= 5.0) && z > bestZ) {
        bestZ = z;
        bestMult = mult;
        bestPrint = c;
      }
    }

    const closingSharePct = totalKitta > 0 ? +((closing15Kitta / totalKitta) * 100).toFixed(1) : 0;
    const turnoverMult = (csEntry?.avgTurnover20 > 0) ? +(totalAmt / csEntry.avgTurnover20).toFixed(2) : null;

    const flags = [];
    if (bestPrint && bestZ >= minZ) flags.push(`Ticket ${bestZ.toFixed(1)}σ`);
    if (bestPrint && bestMult >= 5.0) flags.push(`${bestMult.toFixed(1)}× Avg Print`);
    if (closingSharePct >= 30 && totalAmt >= 2_500_000) flags.push(`Closing 15m Surge (${closingSharePct}%)`);
    if (turnoverMult != null && turnoverMult >= 3.0 && totalAmt >= 2_500_000) flags.push(`Turnover ${turnoverMult}× 20D Avg`);

    if (flags.length > 0 && bestPrint) {
      const anomalyScore = Math.min(99, Math.round(
        Math.min(45, bestZ * 8) +
        Math.min(25, bestMult * 2.5) +
        Math.min(20, (turnoverMult || 1) * 5) +
        (closingSharePct >= 30 ? 12 : 0)
      ));
      anomalies.push({
        symbol: sym,
        sector: csEntry?.sector || 'Others',
        ltp: csEntry?.ltp || bestPrint.rate,
        pChange: csEntry?.pChange ?? 0,
        contractNo: bestPrint.contract_no,
        tradeTime: extractTimeOfDay(bestPrint.trade_time),
        buyerBroker: bestPrint.buyer_broker,
        buyerName: getBrokerName(bestPrint.buyer_broker),
        sellerBroker: bestPrint.seller_broker,
        sellerName: getBrokerName(bestPrint.seller_broker),
        printKitta: bestPrint.kitta,
        printAmount: bestPrint.amount,
        scripAvgTicket: Math.round(mean),
        ticketZScore: +bestZ.toFixed(2),
        ticketMultiple: +bestMult.toFixed(1),
        pctOfDailyVol: totalKitta > 0 ? +((bestPrint.kitta / totalKitta) * 100).toFixed(2) : null,
        closingSharePct,
        turnoverMult20D: turnoverMult,
        dailyTurnover: Math.round(totalAmt),
        anomalyScore,
        flags,
      });
    }
  }

  anomalies.sort((a, b) => (b.anomalyScore - a.anomalyScore) || (b.printAmount - a.printAmount));
  return {
    asOfDate: targetDate,
    isLiveBrokerMasked: isMarketOpen(),
    excludeCross,
    count: anomalies.length,
    anomalies: anomalies.slice(0, 100),
  };
}

/**
 * Exact Zero-Sum Exchange Conservation Proof from `daily_broker_ledger`.
 */
export function queryZeroSumAudit(db, date = null) {
  const latestDate = db.prepare(`SELECT MAX(trade_date) AS d FROM daily_broker_ledger WHERE is_quarantined = 0`).get()?.d;
  const targetDate = (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) ? date : latestDate;
  if (!targetDate) {
    return { asOfDate: null, verified: false, sumBuyKitta: 0, sumSellKitta: 0, kittaDelta: 0, sumBuyAmt: 0, sumSellAmt: 0, amtDelta: 0, topAccumulators: [], topDistributors: [] };
  }

  const agg = db.prepare(`
    SELECT
      COALESCE(SUM(buy_vol), 0) AS sum_buy_kitta,
      COALESCE(SUM(sell_vol), 0) AS sum_sell_kitta,
      COALESCE(SUM(buy_amt), 0) AS sum_buy_amt,
      COALESCE(SUM(sell_amt), 0) AS sum_sell_amt,
      COALESCE(SUM(cross_vol), 0) AS sum_cross_kitta,
      COUNT(DISTINCT broker_id) AS active_brokers,
      COUNT(DISTINCT symbol) AS active_scrips
    FROM daily_broker_ledger
    WHERE trade_date = ? AND is_quarantined = 0
  `).get(targetDate);

  const kittaDelta = Number(agg.sum_buy_kitta) - Number(agg.sum_sell_kitta);
  const amtDelta = +(Number(agg.sum_buy_amt) - Number(agg.sum_sell_amt)).toFixed(2);
  const selfCrossPct = agg.sum_buy_kitta > 0 ? +((agg.sum_cross_kitta / agg.sum_buy_kitta) * 100).toFixed(2) : 0;

  // Broker-level net position (external arm's length buy & sell)
  const brokerRows = db.prepare(`
    SELECT
      broker_id,
      SUM(buy_vol) AS buy_vol,
      SUM(sell_vol) AS sell_vol,
      SUM(cross_vol) AS cross_vol,
      SUM(buy_vol - sell_vol) AS net_vol,
      SUM(buy_amt) AS buy_amt,
      SUM(sell_amt) AS sell_amt,
      SUM(buy_amt - sell_amt) AS net_amt,
      COUNT(DISTINCT symbol) AS scrips_traded
    FROM daily_broker_ledger
    WHERE trade_date = ? AND is_quarantined = 0
    GROUP BY broker_id
  `).all(targetDate);

  const formatted = brokerRows.map(b => ({
    brokerId: b.broker_id,
    brokerName: getBrokerName(b.broker_id),
    buyVol: b.buy_vol,
    sellVol: b.sell_vol,
    crossVol: b.cross_vol,
    externalBuyVol: Math.max(0, b.buy_vol - b.cross_vol),
    netVol: b.net_vol,
    buyAmt: Math.round(b.buy_amt),
    sellAmt: Math.round(b.sell_amt),
    netAmt: Math.round(b.net_amt),
    scripsTraded: b.scrips_traded,
  }));

  const topAccumulators = [...formatted].filter(b => b.netAmt > 0).sort((a, b) => b.netAmt - a.netAmt).slice(0, 15);
  const topDistributors = [...formatted].filter(b => b.netAmt < 0).sort((a, b) => a.netAmt - b.netAmt).slice(0, 15);

  return {
    asOfDate: targetDate,
    isLiveBrokerMasked: isMarketOpen(),
    verified: Math.abs(kittaDelta) === 0 && Math.abs(amtDelta) < 1.0,
    sumBuyKitta: Number(agg.sum_buy_kitta),
    sumSellKitta: Number(agg.sum_sell_kitta),
    kittaDelta,
    sumBuyAmt: +Number(agg.sum_buy_amt).toFixed(2),
    sumSellAmt: +Number(agg.sum_sell_amt).toFixed(2),
    amtDelta,
    sumCrossKitta: Number(agg.sum_cross_kitta),
    selfCrossPct,
    armsLengthKitta: Math.max(0, Number(agg.sum_buy_kitta) - Number(agg.sum_cross_kitta)),
    activeBrokers: Number(agg.active_brokers),
    activeScrips: Number(agg.active_scrips),
    topAccumulators,
    topDistributors,
  };
}

/**
 * Per-Broker Favourites (#1-#101) across strict Mon–Fri trading sessions (5D / 22D / 66D).
 */
export function queryBrokerFavourites(db, brokerId, opts = {}) {
  const bid = parseInt(String(brokerId || '').replace(/^0+/, ''), 10);
  const sessions = Math.min(72, Math.max(1, parseInt(opts.sessions || opts.days || 5, 10) || 5));

  const sessionDates = getDistinctTradeDatesFast(db, 'daily_broker_ledger', { limit: sessions, nonQuarantined: true });

  if (sessionDates.length === 0 || !bid) {
    return { brokerId: bid || null, brokerName: bid ? getBrokerName(bid) : '', sessionsRequested: sessions, sessionsLoaded: 0, asOfDate: null, favourites: [], dumps: [] };
  }

  const placeholders = sessionDates.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT
      symbol,
      SUM(buy_vol) AS buy_vol,
      SUM(sell_vol) AS sell_vol,
      SUM(cross_vol) AS cross_vol,
      SUM(buy_vol - sell_vol) AS net_vol,
      SUM(buy_amt) AS buy_amt,
      SUM(sell_amt) AS sell_amt,
      SUM(buy_amt - sell_amt) AS net_amt,
      SUM(CASE WHEN buy_vol > sell_vol THEN 1 ELSE 0 END) AS active_buy_days,
      SUM(CASE WHEN sell_vol > buy_vol THEN 1 ELSE 0 END) AS active_sell_days,
      COUNT(DISTINCT trade_date) AS active_days
    FROM daily_broker_ledger
    WHERE broker_id = ? AND trade_date IN (${placeholders}) AND is_quarantined = 0
    GROUP BY symbol
  `).all(bid, ...sessionDates);

  const cs = computeCrossSectionalAnalytics(db);
  const latestDate = sessionDates[0];

  const mapped = rows.map(r => {
    const sym = String(r.symbol).toUpperCase();
    const csEntry = cs.bySymbol[sym];
    const buyVwap = r.buy_vol > 0 ? +(r.buy_amt / r.buy_vol).toFixed(2) : null;
    const sellVwap = r.sell_vol > 0 ? +(r.sell_amt / r.sell_vol).toFixed(2) : null;
    const ltp = csEntry?.ltp || null;
    const ltpVsVwapPct = (ltp && buyVwap && buyVwap > 0) ? +(((ltp - buyVwap) / buyVwap) * 100).toFixed(2) : null;
    const externalBuyVol = Math.max(0, r.buy_vol - r.cross_vol);
    const retentionPct = externalBuyVol > 0 ? +Math.max(0, Math.min(100, (r.net_vol / externalBuyVol) * 100)).toFixed(1) : 0;
    return {
      symbol: sym,
      sector: csEntry?.sector || 'Others',
      ltp,
      pChange: csEntry?.pChange ?? null,
      rsRating: csEntry?.rsRating ?? null,
      buyVol: r.buy_vol,
      sellVol: r.sell_vol,
      crossVol: r.cross_vol,
      externalBuyVol,
      netVol: r.net_vol,
      buyAmt: Math.round(r.buy_amt),
      sellAmt: Math.round(r.sell_amt),
      netAmt: Math.round(r.net_amt),
      buyVwap,
      sellVwap,
      ltpVsVwapPct,
      retentionPct,
      activeBuyDays: r.active_buy_days,
      activeSellDays: r.active_sell_days,
      activeDays: r.active_days,
      windowSessions: sessionDates.length,
    };
  });

  const favourites = mapped.filter(m => m.netAmt > 0).sort((a, b) => b.netAmt - a.netAmt).slice(0, 40);
  const dumps = mapped.filter(m => m.netAmt < 0).sort((a, b) => a.netAmt - b.netAmt).slice(0, 40);

  return {
    brokerId: bid,
    brokerName: getBrokerName(bid),
    asOfDate: latestDate,
    fromDate: sessionDates[sessionDates.length - 1],
    sessionsRequested: sessions,
    sessionsLoaded: sessionDates.length,
    isLiveBrokerMasked: isMarketOpen(),
    favourites,
    dumps,
  };
}

/**
 * Multi-Session Players Choices: institutional persistence (5D/15D), cross-stripped BCR3,
 * operator VWAP cushion, and low-float cornering risk tag.
 */
export function queryPlayersChoices(db, opts = {}) {
  const sessions = Math.min(30, Math.max(3, parseInt(opts.sessions || opts.days || 5, 10) || 5));
  const minAvgTurnover = Math.max(500_000, Number(opts.minAvgTurnover || 5_000_000));

  const sessionDates = getDistinctTradeDatesFast(db, 'daily_broker_ledger', { limit: sessions, nonQuarantined: true });

  if (sessionDates.length === 0) {
    return { asOfDate: null, sessionsLoaded: 0, choices: [] };
  }

  const placeholders = sessionDates.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT
      symbol,
      broker_id,
      SUM(buy_vol) AS buy_vol,
      SUM(sell_vol) AS sell_vol,
      SUM(cross_vol) AS cross_vol,
      SUM(buy_amt) AS buy_amt,
      SUM(sell_amt) AS sell_amt,
      SUM(CASE WHEN buy_vol > sell_vol THEN 1 ELSE 0 END) AS buy_days
    FROM daily_broker_ledger
    WHERE trade_date IN (${placeholders}) AND is_quarantined = 0
    GROUP BY symbol, broker_id
  `).all(...sessionDates);

  const bySym = new Map();
  for (const r of rows) {
    const sym = String(r.symbol).toUpperCase();
    let list = bySym.get(sym);
    if (!list) { list = []; bySym.set(sym, list); }
    list.push(r);
  }

  const cs = computeCrossSectionalAnalytics(db);
  const fundMap = new Map();
  try {
    const fRows = db.prepare(`SELECT symbol, eps_ttm, book_value_per_share, roe_pct, npl_pct, car_pct FROM scrip_fundamentals`).all();
    for (const r of fRows) fundMap.set(String(r.symbol).toUpperCase(), r);
  } catch (_) {}
  const includeLossMakers = Boolean(opts.includeLossMakers);
  const choices = [];

  for (const [sym, brokers] of bySym.entries()) {
    const csEntry = cs.bySymbol[sym];
    if (!csEntry || !isPureNepseEquity({ symbol: sym, sector: csEntry.sector })) continue;
    if ((csEntry.avgTurnover20 || 0) < minAvgTurnover && (csEntry.turnover || 0) < minAvgTurnover) continue;
    const fund = fundMap.get(sym) || null;
    const epsVal = fund?.eps_ttm != null && Number.isFinite(Number(fund.eps_ttm)) ? Number(fund.eps_ttm) : null;
    const nplVal = fund?.npl_pct != null && Number.isFinite(Number(fund.npl_pct)) ? Number(fund.npl_pct) : null;
    const carVal = fund?.car_pct != null && Number.isFinite(Number(fund.car_pct)) ? Number(fund.car_pct) : null;
    // Hard solvency gate: exclude verified loss-making scrips from Players Choices
    if (!includeLossMakers && epsVal !== null && epsVal < 0) continue;

    const extBuyTotal = brokers.reduce((s, b) => s + Math.max(0, b.buy_vol - b.cross_vol), 0);
    const extSellTotal = brokers.reduce((s, b) => s + Math.max(0, b.sell_vol - b.cross_vol), 0);
    if (extBuyTotal < 5000) continue;

    // Cross-stripped broker churn %: high churn (>=35%) indicates two-way broker flipping/wash noise
    const totalChurnVol = brokers.reduce((s, b) => {
      const eb = Math.max(0, b.buy_vol - b.cross_vol);
      const es = Math.max(0, b.sell_vol - b.cross_vol);
      return s + Math.min(eb, es);
    }, 0);
    const brokerChurnPct = extBuyTotal > 0 ? +Math.min(100, (totalChurnVol / extBuyTotal) * 100).toFixed(1) : null;
    const churnRisk = brokerChurnPct != null && brokerChurnPct >= 45
      ? 'HIGH_CHURN_TRAP'
      : (brokerChurnPct != null && brokerChurnPct >= 35 ? 'ELEVATED_CHURN' : 'CLEAN_ACCUMULATION');

    const sortedNetBuyers = brokers
      .map(b => ({
        brokerId: b.broker_id,
        brokerName: getBrokerName(b.broker_id),
        extBuy: Math.max(0, b.buy_vol - b.cross_vol),
        netVol: b.buy_vol - b.sell_vol,
        netAmt: b.buy_amt - b.sell_amt,
        buyVwap: b.buy_vol > 0 ? +(b.buy_amt / b.buy_vol).toFixed(2) : null,
        buyDays: b.buy_days,
      }))
      .filter(b => b.netVol > 0)
      .sort((a, b) => b.netAmt - a.netAmt);

    if (sortedNetBuyers.length === 0) continue;
    const top3BuyVol = sortedNetBuyers.slice(0, 3).reduce((s, b) => s + b.extBuy, 0);
    const top3NetVol = sortedNetBuyers.slice(0, 3).reduce((s, b) => s + b.netVol, 0);
    const bcr3BuyPct = extBuyTotal > 0 ? +((top3BuyVol / extBuyTotal) * 100).toFixed(1) : 0;

    const sortedNetSellers = brokers
      .map(b => ({ extSell: Math.max(0, b.sell_vol - b.cross_vol), netVol: b.sell_vol - b.buy_vol }))
      .filter(b => b.netVol > 0)
      .sort((a, b) => b.netVol - a.netVol);
    const top3SellVol = sortedNetSellers.slice(0, 3).reduce((s, b) => s + b.extSell, 0);
    const top3SellNet = sortedNetSellers.slice(0, 3).reduce((s, b) => s + b.netVol, 0);
    const scr3SellPct = extSellTotal > 0 ? +((top3SellVol / extSellTotal) * 100).toFixed(1) : 0;
    const nbar = top3SellNet > 0 ? +(top3NetVol / top3SellNet).toFixed(2) : (top3NetVol > 0 ? 3.0 : 1.0);

    const lead = sortedNetBuyers[0];
    const persistencePct = +((lead.buyDays / sessionDates.length) * 100).toFixed(0);
    const ltpVsVwapPct = (lead.buyVwap && lead.buyVwap > 0) ? +(((csEntry.ltp - lead.buyVwap) / lead.buyVwap) * 100).toFixed(2) : null;

    // Require genuine net accumulation dominance + multi-day persistence
    if (nbar < 1.1 || bcr3BuyPct < 22 || lead.buyDays < Math.min(2, sessionDates.length)) continue;

    // Distinguish true low-float / high-churn operator cornering from liquid institutional conviction (e.g., SCB/GBBL)
    const avgTurn20 = Number(csEntry.avgTurnover20 || 0);
    const isThinOrSpeculative = (avgTurn20 > 0 && avgTurn20 < 5_000_000) || (epsVal !== null && epsVal < 5);
    const isHighChurn = brokerChurnPct != null && brokerChurnPct >= 35;
    const corneringRisk =
      bcr3BuyPct >= 75 || (bcr3BuyPct >= 60 && (isHighChurn || isThinOrSpeculative))
        ? 'HIGH_CORNERING_RISK'
        : bcr3BuyPct >= 60
          ? 'INSTITUTIONAL_CONCENTRATION'
          : (bcr3BuyPct >= 48 ? 'MODERATE_CONCENTRATION' : 'HEALTHY_INSTITUTIONAL');
    const nplPenalty = nplVal !== null && nplVal > 5.0 ? -12 : 0;
    const lowEpsPenalty = epsVal !== null && epsVal < 5 ? -6 : 0;
    const strongFundBonus = epsVal !== null && epsVal >= 20 && (nplVal === null || nplVal <= 4.5) ? 6 : 0;
    const playerScore = Math.max(10, Math.min(99, Math.round(
      Math.min(35, bcr3BuyPct * 0.6) +
      Math.min(25, (nbar - 0.8) * 18) +
      Math.min(25, persistencePct * 0.25) +
      (ltpVsVwapPct != null && ltpVsVwapPct >= -3 && ltpVsVwapPct <= 5 ? 14 : 4) +
      nplPenalty +
      lowEpsPenalty +
      strongFundBonus
    )));

    choices.push({
      symbol: sym,
      sector: csEntry.sector,
      ltp: csEntry.ltp,
      pChange: csEntry.pChange,
      avgTurnover20: csEntry.avgTurnover20,
      rsRating: csEntry.rsRating,
      eps: epsVal,
      npl: nplVal,
      car: carVal,
      nplWarning: nplVal !== null && nplVal > 5.0,
      leadBrokerId: lead.brokerId,
      leadBrokerName: lead.brokerName,
      leadNetAmt: Math.round(lead.netAmt),
      leadNetVol: lead.netVol,
      leadBuyVwap: lead.buyVwap,
      ltpVsVwapPct,
      leadPersistenceDays: lead.buyDays,
      windowSessions: sessionDates.length,
      bcr3BuyPct,
      scr3SellPct,
      nbar,
      brokerChurnPct,
      churnRisk,
      corneringRisk,
      playerScore,
      top3Brokers: sortedNetBuyers.slice(0, 3).map(b => ({ id: b.brokerId, name: b.brokerName, netAmt: Math.round(b.netAmt), buyDays: b.buyDays })),
    });
  }

  choices.sort((a, b) => (b.playerScore - a.playerScore) || (b.leadNetAmt - a.leadNetAmt));
  return {
    asOfDate: sessionDates[0],
    fromDate: sessionDates[sessionDates.length - 1],
    sessionsLoaded: sessionDates.length,
    isLiveBrokerMasked: isMarketOpen(),
    count: choices.length,
    choices: choices.slice(0, 60),
  };
}

/**
 * Dividend Kings powered by proxy/data/nepse_all_dividends.json (197 scrips) + live SQLite LTP & fundamentals.
 */
export function queryDividendKings(db) {
  const divMap = loadAllDividendsMap();
  const cs = computeCrossSectionalAnalytics(db);
  const fundMap = new Map();
  try {
    const fRows = db.prepare(`SELECT symbol, sector, eps_ttm, book_value_per_share, roe_pct, npl_pct, car_pct, distributable_eps FROM scrip_fundamentals`).all();
    for (const r of fRows) fundMap.set(String(r.symbol).toUpperCase(), r);
  } catch (_) {}

  const FD_BENCHMARK_PCT = 7.5;
  const kings = [];

  for (const [rawSym, history] of Object.entries(divMap)) {
    if (!Array.isArray(history) || history.length === 0) continue;
    const sym = String(rawSym).toUpperCase().trim();
    const csEntry = cs.bySymbol[sym];
    const fund = fundMap.get(sym);
    const sector = csEntry?.sector || fund?.sector || 'Others';
    if (!isPureNepseEquity({ symbol: sym, sector })) continue;

    // Sort newest fiscal year first
    const sorted = [...history].sort((a, b) => String(b.fiscalYear || '').localeCompare(String(a.fiscalYear || '')));
    const recent5 = sorted.slice(0, 5);

    let consecutiveYearsPaid = 0;
    for (const row of sorted) {
      const tot = Number(row.bonusShare || 0) + Number(row.cashDividend || 0);
      if (tot > 0) consecutiveYearsPaid++;
      else break;
    }

    const avg5YBonusPct = +(recent5.reduce((s, r) => s + Number(r.bonusShare || 0), 0) / recent5.length).toFixed(2);
    const avg5YCashPct = +(recent5.reduce((s, r) => s + Number(r.cashDividend || 0), 0) / recent5.length).toFixed(2);
    const avg5YTotalDivPct = +(avg5YBonusPct + avg5YCashPct).toFixed(2);

    const latest = sorted[0];
    const latestBonus = Number(latest?.bonusShare || 0);
    const latestCash = Number(latest?.cashDividend || 0);
    const latestTotal = +(latestBonus + latestCash).toFixed(2);
    const ltp = csEntry?.ltp || null;
    // Nepal cash dividend % is on Rs. 100 par value => Cash Rs = cashPct
    const cashYieldPct = (ltp && ltp > 0) ? +((latestCash / ltp) * 100).toFixed(2) : null;
    // Total dividend score balances consistency + 5Y payout + live cash yield
    const kingScore = Math.min(99, Math.round(
      Math.min(40, consecutiveYearsPaid * 8) +
      Math.min(40, avg5YTotalDivPct * 1.4) +
      Math.min(20, (cashYieldPct || 0) * 3.0)
    ));

    // NRB dividend eligibility check for BFIs when CAR/NPL available
    const isBfi = /bank|finance|micro/i.test(sector);
    let nrbEligibility = 'N/A';
    if (isBfi) {
      if (fund?.npl_pct != null && fund.npl_pct > 5.0) nrbEligibility = 'AT_RISK_HIGH_NPL';
      else if (fund?.car_pct != null && fund.car_pct < (sector.toLowerCase().includes('micro') ? 8 : (sector.toLowerCase().includes('commercial') ? 11 : 10))) nrbEligibility = 'AT_RISK_LOW_CAR';
      else if (fund?.car_pct != null || fund?.npl_pct != null) nrbEligibility = 'COMPLIANT';
      else nrbEligibility = 'UNVERIFIED';
    }

    kings.push({
      symbol: sym,
      sector,
      ltp,
      pChange: csEntry?.pChange ?? null,
      eps: fund?.eps_ttm ?? null,
      roe: fund?.roe_pct ?? null,
      consecutiveYearsPaid,
      yearsTracked: sorted.length,
      avg5YTotalDivPct,
      avg5YBonusPct,
      avg5YCashPct,
      latestFiscalYear: latest?.fiscalYear || null,
      latestBonusPct: latestBonus,
      latestCashPct: latestCash,
      latestTotalDivPct: latestTotal,
      latestBookClosure: latest?.bookClosure || null,
      cashYieldPct,
      beatsFd: cashYieldPct != null ? cashYieldPct >= FD_BENCHMARK_PCT : false,
      nrbEligibility,
      kingScore,
      history: sorted.slice(0, 6),
    });
  }

  kings.sort((a, b) => (b.kingScore - a.kingScore) || (b.avg5YTotalDivPct - a.avg5YTotalDivPct));
  return {
    asOfDate: cs.asOfDate,
    fdBenchmarkPct: FD_BENCHMARK_PCT,
    count: kings.length,
    kings,
  };
}

/**
 * Unified Lock-In Calendar combining 3-Year Promoter/Local/Employee Lock-Ins
 * AND 6-Month SEBON 5% Mutual Fund IPO Quota Lock-Ins.
 */
export function queryLockinCalendar(db, opts = {}) {
  const typeFilter = String(opts.type || 'ALL').toUpperCase();
  const cs = computeCrossSectionalAnalytics(db);
  const now = new Date();

  const promoterItems = getEvaluatedPromoterLockinList(now).map(item => {
    const sym = String(item.symbol || '').toUpperCase();
    const csEntry = cs.bySymbol[sym];
    const avgVol20 = csEntry?.avgVol20 || null;
    const lockedKitta = Number(item.promoterShares || 0);
    return {
      symbol: sym,
      name: item.name || sym,
      sector: item.sector || csEntry?.sector || 'Others',
      lockinCategory: 'PROMOTER_3Y',
      lockinLabel: 'Promoter 3-Year SEBON Lock-In',
      lockinExpiry: item.lockinExpiry,
      daysRemaining: item.daysRemaining,
      isExpired: item.isExpired,
      lockedKitta: lockedKitta > 0 ? lockedKitta : null,
      publicFloatKitta: Number(item.publicShares || 0) > 0 ? Number(item.publicShares) : null,
      unlockSupplyRatio: item.unlockSupplyRatio,
      daysOfAvgVol: (avgVol20 && avgVol20 > 0 && lockedKitta > 0) ? +(lockedKitta / avgVol20).toFixed(1) : null,
      riskCategory: item.riskCategory,
      riskLevel: item.riskLevel,
      status: item.status,
      ltp: csEntry?.ltp ?? null,
      pChange: csEntry?.pChange ?? null,
      source: 'promoter_lockin_registry.json',
      warningNp: item.warningNp,
    };
  });

  const mfItems = loadMfLockinRegistry().map(item => {
    const sym = String(item.symbol || '').toUpperCase();
    const csEntry = cs.bySymbol[sym];
    const avgVol20 = csEntry?.avgVol20 || null;
    const lockedKitta = Number(item.lockedKitta || 0);
    const exp = item.lockinExpiry ? new Date(item.lockinExpiry) : null;
    let daysRemaining = exp && !isNaN(exp.getTime()) ? Math.ceil((exp.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)) : null;
    let isExpired = daysRemaining != null && daysRemaining <= 0;
    if (isExpired) daysRemaining = 0;

    const riskCategory = isExpired ? 'UNLOCKED_FREE_FLOAT'
      : (daysRemaining <= 30 ? 'CRITICAL_SUPPLY_SHOCK' : (daysRemaining <= 90 ? 'EXPIRING_SOON' : 'LOCKED_SAFE'));
    const riskLevel = isExpired ? 'Low' : (daysRemaining <= 30 ? 'High' : (daysRemaining <= 90 ? 'Medium' : 'Low'));

    return {
      symbol: sym,
      name: item.name || sym,
      sector: item.sector || csEntry?.sector || 'Others',
      lockinCategory: 'MUTUAL_FUND_6M',
      lockinLabel: 'Mutual Fund 5% IPO Quota (6-Month Lock-In)',
      ipoAllotmentDate: item.ipoAllotmentDate || null,
      lockinExpiry: item.lockinExpiry || null,
      daysRemaining,
      isExpired,
      lockedKitta: lockedKitta > 0 ? lockedKitta : null,
      publicFloatKitta: null,
      unlockSupplyRatio: null,
      daysOfAvgVol: (avgVol20 && avgVol20 > 0 && lockedKitta > 0) ? +(lockedKitta / avgVol20).toFixed(1) : null,
      riskCategory,
      riskLevel,
      status: isExpired ? 'Unlocked (MF Quota Free)' : (daysRemaining <= 30 ? 'MF Unlock Imminent (<30d)' : (daysRemaining <= 90 ? 'MF Unlock Soon (<90d)' : 'MF 6M Lock-In Active')),
      ltp: csEntry?.ltp ?? null,
      pChange: csEntry?.pChange ?? null,
      source: item.source || 'mf_lockin_registry.json',
      warningNp: isExpired
        ? 'म्युचुअल फण्डको ५% आइपीओ कोटा ६ महिने लकिङ समाप्त भइसकेको छ।'
        : `म्युचुअल फण्डको ५% कोटा ${daysRemaining} दिनमा (${item.lockinExpiry}) अनलक हुँदैछ — अल्पकालीन आपूर्ति दबाब आउन सक्छ।`,
    };
  });

  let combined = [...promoterItems, ...mfItems];
  if (typeFilter === 'PROMOTER' || typeFilter === 'PROMOTER_3Y') combined = promoterItems;
  else if (typeFilter === 'MF' || typeFilter === 'MUTUAL_FUND_6M') combined = mfItems;

  combined.sort((a, b) => {
    if (a.isExpired !== b.isExpired) return a.isExpired ? 1 : -1;
    return (a.daysRemaining ?? 9999) - (b.daysRemaining ?? 9999);
  });

  return {
    asOfDate: cs.asOfDate || formatNptDateIso(now),
    promoterCount: promoterItems.length,
    mfCount: mfItems.length,
    items: combined,
  };
}

/**
 * Circuit Setup (±15% post-April 2026) with consecutive circuit streak & cached 5-depth queue ratio.
 */
export function queryCircuitSetup(db) {
  const cs = computeCrossSectionalAnalytics(db);
  const depthMap = new Map();
  try {
    const dRows = db.prepare(`SELECT symbol, updated_at, total_bid_kitta, total_ask_kitta FROM market_depth_cache`).all();
    for (const r of dRows) depthMap.set(String(r.symbol).toUpperCase(), r);
  } catch (_) {}

  const limitPct = resolveEffectiveCircuitPct(cs.asOfDate);
  const items = [];
  const exCaExcluded = [];

  for (const s of Object.values(cs.bySymbol)) {
    // Exclude ex-book-closure / corporate-action adjustment gaps (> statutory circuit limit)
    const rawAbs = Math.abs(s.rawPChange ?? s.pChange ?? 0);
    if (s.exCaDetectedOnLatest || rawAbs > limitPct + 0.75) {
      if (rawAbs >= 7.5 || s.exCaDetectedOnLatest) {
        exCaExcluded.push({
          symbol: s.symbol,
          sector: s.sector,
          ltp: s.ltp,
          prevClose: s.rawPrevClose ?? s.prevClose,
          rawPChange: s.rawPChange ?? s.pChange,
          reason: 'Ex-Book-Closure / Corporate Action Adjustment',
        });
      }
      continue;
    }

    const absChg = Math.abs(s.pChange || 0);
    if (absChg < 7.5 && s.posCircuitStreak === 0 && s.negCircuitStreak === 0) continue;

    let zone = 'APPROACHING_POS';
    if (s.pChange >= limitPct - 0.6) zone = 'POS_CIRCUIT_LOCK';
    else if (s.pChange >= 8.0) zone = 'APPROACHING_POS';
    else if (s.pChange <= -(limitPct - 0.6)) zone = 'NEG_CIRCUIT_LOCK';
    else if (s.pChange <= -8.0) zone = 'APPROACHING_NEG';
    else continue;

    const depth = depthMap.get(s.symbol);
    const buyQueue = depth ? Number(depth.total_bid_kitta || 0) : null;
    const sellQueue = depth ? Number(depth.total_ask_kitta || 0) : null;
    const queueToAvgVol = (s.avgVol20 > 0 && (buyQueue || sellQueue))
      ? +(((zone.startsWith('POS') ? buyQueue : sellQueue) / s.avgVol20)).toFixed(2)
      : null;

    const streak = zone.startsWith('POS') || zone === 'APPROACHING_POS' ? s.posCircuitStreak : s.negCircuitStreak;
    const t2TrapRisk = streak >= 2 ? 'HIGH_T2_GAP_TRAP' : (zone === 'POS_CIRCUIT_LOCK' ? 'MODERATE_LOCK_CHASE' : 'WATCH_MOMENTUM');

    items.push({
      symbol: s.symbol,
      sector: s.sector,
      ltp: s.ltp,
      prevClose: s.prevClose,
      pChange: s.pChange,
      volume: s.volume,
      turnover: s.turnover,
      avgVol20: s.avgVol20,
      rvol20: s.rvol20,
      rsRating: s.rsRating,
      zone,
      circuitLimitPct: limitPct,
      consecutiveCircuitDays: streak,
      t2TrapRisk,
      buyQueueKitta: buyQueue,
      sellQueueKitta: sellQueue,
      queueToAvgVol,
      depthUpdatedAt: depth?.updated_at || null,
    });
  }

  items.sort((a, b) => Math.abs(b.pChange) - Math.abs(a.pChange));
  return {
    asOfDate: cs.asOfDate,
    circuitLimitPct: limitPct,
    count: items.length,
    items,
    exCaExcluded,
  };
}

/**
 * Updates metadata registries (Promoter 3Y, MF 6M Unlock, or SQLite scrip_fundamentals BFI NPL/CAR/float)
 * cleanly via admin API or CLI enrichment script.
 */
export function upsertMetadataEnrichment(db, payload = {}) {
  const results = { promoterUpdated: 0, mfUpdated: 0, fundamentalsUpdated: 0 };

  if (Array.isArray(payload.mfLockins) && payload.mfLockins.length > 0) {
    const existing = loadMfLockinRegistry();
    const byKey = new Map(existing.map(x => [`${String(x.symbol).toUpperCase()}_${x.lockinExpiry || ''}`, x]));
    for (const item of payload.mfLockins) {
      if (!item?.symbol || !item?.lockinExpiry) continue;
      const norm = { ...item, symbol: String(item.symbol).toUpperCase().trim(), lockinType: 'MUTUAL_FUND_6M' };
      byKey.set(`${norm.symbol}_${norm.lockinExpiry}`, norm);
      results.mfUpdated++;
    }
    fs.writeFileSync(MF_LOCKIN_JSON, JSON.stringify(Array.from(byKey.values()), null, 2), 'utf8');
  }

  if (Array.isArray(payload.promoterLockins) && payload.promoterLockins.length > 0) {
    let existing = [];
    try { existing = JSON.parse(fs.readFileSync(PROMOTER_LOCKIN_JSON, 'utf8')) || []; } catch (_) {}
    const bySym = new Map(existing.map(x => [String(x.symbol).toUpperCase(), x]));
    for (const item of payload.promoterLockins) {
      if (!item?.symbol) continue;
      const sym = String(item.symbol).toUpperCase().trim();
      bySym.set(sym, { ...(bySym.get(sym) || {}), ...item, symbol: sym });
      results.promoterUpdated++;
    }
    fs.writeFileSync(PROMOTER_LOCKIN_JSON, JSON.stringify(Array.from(bySym.values()), null, 2), 'utf8');
  }

  if (Array.isArray(payload.fundamentals) && payload.fundamentals.length > 0 && db) {
    const upsertStmt = db.prepare(`
      INSERT INTO scrip_fundamentals (
        symbol, sector, fiscal_quarter, paid_up_capital, public_float_kitta,
        promoter_share_pct, public_share_pct, eps_ttm, book_value_per_share,
        roe_pct, npl_pct, car_pct, distributable_eps, promoter_unlock_date, promoter_locked_kitta, updated_at
      ) VALUES (
        @symbol, @sector, @fiscal_quarter, @paid_up_capital, @public_float_kitta,
        @promoter_share_pct, @public_share_pct, @eps_ttm, @book_value_per_share,
        @roe_pct, @npl_pct, @car_pct, @distributable_eps, @promoter_unlock_date, @promoter_locked_kitta, datetime('now')
      )
      ON CONFLICT(symbol) DO UPDATE SET
        sector = COALESCE(excluded.sector, scrip_fundamentals.sector),
        fiscal_quarter = COALESCE(excluded.fiscal_quarter, scrip_fundamentals.fiscal_quarter),
        paid_up_capital = COALESCE(excluded.paid_up_capital, scrip_fundamentals.paid_up_capital),
        public_float_kitta = COALESCE(excluded.public_float_kitta, scrip_fundamentals.public_float_kitta),
        promoter_share_pct = COALESCE(excluded.promoter_share_pct, scrip_fundamentals.promoter_share_pct),
        public_share_pct = COALESCE(excluded.public_share_pct, scrip_fundamentals.public_share_pct),
        eps_ttm = COALESCE(excluded.eps_ttm, scrip_fundamentals.eps_ttm),
        book_value_per_share = COALESCE(excluded.book_value_per_share, scrip_fundamentals.book_value_per_share),
        roe_pct = COALESCE(excluded.roe_pct, scrip_fundamentals.roe_pct),
        npl_pct = COALESCE(excluded.npl_pct, scrip_fundamentals.npl_pct),
        car_pct = COALESCE(excluded.car_pct, scrip_fundamentals.car_pct),
        distributable_eps = COALESCE(excluded.distributable_eps, scrip_fundamentals.distributable_eps),
        promoter_unlock_date = COALESCE(excluded.promoter_unlock_date, scrip_fundamentals.promoter_unlock_date),
        promoter_locked_kitta = COALESCE(excluded.promoter_locked_kitta, scrip_fundamentals.promoter_locked_kitta),
        updated_at = datetime('now')
    `);
    const tx = db.transaction((items) => {
      for (const f of items) {
        if (!f?.symbol) continue;
        upsertStmt.run({
          symbol: String(f.symbol).toUpperCase().trim(),
          sector: f.sector ?? null,
          fiscal_quarter: f.fiscal_quarter ?? f.fiscalQuarter ?? null,
          paid_up_capital: f.paid_up_capital ?? f.paidUpCapital ?? null,
          public_float_kitta: f.public_float_kitta ?? f.publicFloatKitta ?? null,
          promoter_share_pct: f.promoter_share_pct ?? f.promoterSharePct ?? null,
          public_share_pct: f.public_share_pct ?? f.publicSharePct ?? null,
          eps_ttm: f.eps_ttm ?? f.eps ?? null,
          book_value_per_share: f.book_value_per_share ?? f.bvps ?? null,
          roe_pct: f.roe_pct ?? f.roe ?? null,
          npl_pct: f.npl_pct ?? f.npl ?? null,
          car_pct: f.car_pct ?? f.car ?? null,
          distributable_eps: f.distributable_eps ?? f.distributableEps ?? null,
          promoter_unlock_date: f.promoter_unlock_date ?? f.promoterUnlockDate ?? null,
          promoter_locked_kitta: f.promoter_locked_kitta ?? f.promoterLockedKitta ?? null,
        });
        results.fundamentalsUpdated++;
      }
    });
    tx(payload.fundamentals);
  }

  invalidateTradersZoneCache();
  return results;
}
