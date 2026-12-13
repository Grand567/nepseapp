// scripts/discover6YearRegimeMath.mjs
/**
 * 6-Year Empirical Mathematical Entry Discovery Engine (2020 - 2026)
 * ------------------------------------------------------------------
 * Tests candidate mathematical entry conditions across BULL, NEUTRAL, and BEAR
 * NEPSE regimes with:
 *   - Corporate-action back-adjustment (nepseDividends.json + BS->AD conversion)
 *   - Zero-lookahead T+1 open execution + circuit-lock skip
 *   - Exact NEPSE transaction fees (broker commission, SEBON, DP, 5% CGT)
 *   - Walk-forward split: In-Sample (2020-2023) vs Out-of-Sample (2024-2026)
 *   - Tier-2 2022-2026 Broker Floorsheet Accumulation overlay
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { isPureNepseEquity } from '../src/utils/nepseEquityFilter.js';
import { adjustPricesForCorporateActions } from '../src/utils/priceAdjustment.js';
import { bsToAd } from '../src/utils/bikramSambat.js';
import { calculateNepseNetReturn } from '../proxy/db/signalTrackerStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OHLCV_GZ = path.join(ROOT_DIR, 'proxy', 'data', 'nepse-6year-market-history.json.gz');
const BROKER_GZ = path.join(ROOT_DIR, 'proxy', 'data', 'nepse-alltime-broker-rollup.json.gz');
const DIV_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'nepseDividends.json');

const MIN_TURNOVER_NPR = 2_000_000; // Rs 20L liquidity gate
const MIN_VOLUME = 5000;
const HOLD_DAYS = 15;
const TARGET_PCT = 0.10; // +10%
const STOP_PCT = 0.05;   // -5%
const COOLDOWN_DAYS = 5; // avoid overlapping duplicate signals on consecutive days

function loadGzipJson(filePath) {
  const gz = fs.readFileSync(filePath);
  const raw = zlib.gunzipSync(gz);
  return JSON.parse(raw.toString('utf8'));
}

function normalizeCorporateActions(rawList = []) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const item of rawList) {
    const rawDate = String(item.bookClosure || item.bookCloseDate || item.exDate || item.date || '').slice(0, 10);
    let adDate = rawDate;
    if (/^20[789]\d-\d{2}-\d{2}$/.test(rawDate)) {
      const converted = bsToAd(rawDate);
      if (converted) adDate = converted.toISOString().slice(0, 10);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(adDate)) continue;
    out.push({
      date: adDate,
      bonusPercent: Number(item.bonusShare ?? item.bonusPercent ?? 0) || 0,
      rightPercent: Number(item.rightShare ?? item.rightPercent ?? 0) || 0,
      cashDividendPercent: Number(item.cashDividend ?? item.cashDividendPercent ?? 0) || 0
    });
  }
  return out;
}

function computeEMA(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function computeSMA(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function buildNepseRegimeMap(nepseCandles) {
  const sorted = [...nepseCandles]
    .map((c) => ({ date: c.d, close: Number(c.c) }))
    .filter((c) => c.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  const closes = sorted.map((c) => c.close);
  const ema20 = computeEMA(closes, 20);
  const ema50 = computeEMA(closes, 50);
  const ema200 = computeEMA(closes, 200);

  const regimeByDate = new Map();
  const idxRet20ByDate = new Map();

  for (let i = 0; i < sorted.length; i++) {
    const c = closes[i];
    const e20 = ema20[i];
    const e50 = ema50[i];
    const e200 = ema200[i];
    let regime = 'NEUTRAL';
    if (e20 && e50 && e200) {
      if (c > e50 && e20 > e50 && c > e200 * 0.98) regime = 'BULL';
      else if (c < e50 && e20 < e50 && c < e200 * 1.02) regime = 'BEAR';
    } else if (e20 && e50) {
      if (c > e50 && e20 > e50) regime = 'BULL';
      else if (c < e50 && e20 < e50) regime = 'BEAR';
    }
    regimeByDate.set(sorted[i].date, regime);

    if (i >= 20 && closes[i - 20] > 0) {
      idxRet20ByDate.set(sorted[i].date, (c - closes[i - 20]) / closes[i - 20]);
    }
  }
  return { regimeByDate, idxRet20ByDate };
}

function build5DayBrokerMap(rollupObj) {
  if (!rollupObj || !rollupObj.dailyRollup) return new Map();
  const dates = Object.keys(rollupObj.dailyRollup).sort();
  const out = new Map();
  for (let i = 4; i < dates.length; i++) {
    const netByBroker = new Map();
    let grossBuy = 0;
    let grossSell = 0;
    for (let k = i - 4; k <= i; k++) {
      const day = rollupObj.dailyRollup[dates[k]];
      for (const bId in day) {
        const [bQ, sQ] = day[bId];
        grossBuy += bQ;
        grossSell += sQ;
        netByBroker.set(bId, (netByBroker.get(bId) || 0) + (bQ - sQ));
      }
    }
    const totalVol = Math.max(1, grossBuy);
    const nets = Array.from(netByBroker.values());
    const top3BuyNet = nets.filter((v) => v > 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
    const top3SellNet = nets.filter((v) => v < 0).sort((a, b) => a - b).slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
    const bcr3NetPct = ((top3BuyNet - top3SellNet) / totalVol) * 100;
    const buyDomRatio = top3SellNet > 0 ? top3BuyNet / top3SellNet : top3BuyNet > 0 ? 5 : 1;
    out.set(dates[i], { bcr3NetPct, buyDomRatio, totalVol });
  }
  return out;
}

function simulateTrade(candles, signalIdx) {
  const entryIdx = signalIdx + 1;
  if (entryIdx >= candles.length - 2) return null;
  const sigCandle = candles[signalIdx];
  const entryCandle = candles[entryIdx];
  if (entryCandle.volume <= 0 || entryCandle.open <= 0) return null;

  // Circuit lock guard: if T+1 opens >= +9.5% above prev close and H == L (locked), skip
  const openGapPct = (entryCandle.open - sigCandle.close) / sigCandle.close;
  if (openGapPct >= 0.095 && Math.abs(entryCandle.high - entryCandle.low) < 1e-6) return null;

  const entryPrice = entryCandle.open;
  const targetPrice = entryPrice * (1 + TARGET_PCT);
  const stopPrice = entryPrice * (1 - STOP_PCT);

  let exitPrice = null;
  let outcome = 'TIME';
  const endIdx = Math.min(candles.length - 1, entryIdx + HOLD_DAYS);

  for (let j = entryIdx; j <= endIdx; j++) {
    const bar = candles[j];
    // Conservative ordering: if gap down below stop at open, exit at open
    if (j > entryIdx && bar.open <= stopPrice) {
      exitPrice = bar.open;
      outcome = 'LOSS';
      break;
    }
    // Same-bar conservative tie-breaker: check stop before target
    if (bar.low <= stopPrice) {
      exitPrice = stopPrice;
      outcome = 'LOSS';
      break;
    }
    if (bar.high >= targetPrice) {
      exitPrice = targetPrice;
      outcome = 'WIN';
      break;
    }
  }

  if (exitPrice === null) {
    exitPrice = candles[endIdx].close;
    outcome = exitPrice > entryPrice ? 'TIME_WIN' : 'TIME_LOSS';
  }

  const { netReturnPct } = calculateNepseNetReturn(entryPrice, exitPrice, 250000, 0.05);
  return {
    netReturnPct,
    isWin: netReturnPct > 0,
    hitTarget: outcome === 'WIN',
    hitStop: outcome === 'LOSS'
  };
}

function summarizeTrades(trades) {
  const n = trades.length;
  if (n === 0) return { n: 0, winRate: 0, targetRate: 0, avgNet: 0, pf: 0, ev: 0 };
  let wins = 0;
  let targets = 0;
  let sumNet = 0;
  let grossWin = 0;
  let grossLoss = 0;
  for (const t of trades) {
    if (t.isWin) {
      wins++;
      grossWin += t.netReturnPct;
    } else {
      grossLoss += Math.abs(t.netReturnPct);
    }
    if (t.hitTarget) targets++;
    sumNet += t.netReturnPct;
  }
  const pf = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? 99 : 0;
  return {
    n,
    winRate: +((wins / n) * 100).toFixed(1),
    targetRate: +((targets / n) * 100).toFixed(1),
    avgNet: +(sumNet / n).toFixed(2),
    pf: +pf.toFixed(2),
    ev: +(sumNet / n).toFixed(2)
  };
}

function main() {
  console.log('Loading 6-year OHLCV and all-time broker archives...');
  const ohlcvArchive = loadGzipJson(OHLCV_GZ);
  const brokerArchive = loadGzipJson(BROKER_GZ);
  const dividendsMap = fs.existsSync(DIV_PATH) ? JSON.parse(fs.readFileSync(DIV_PATH, 'utf8')) : {};

  const stocks = ohlcvArchive.stocks || {};
  const nepseCandles = stocks.NEPSE || [];
  const { regimeByDate, idxRet20ByDate } = buildNepseRegimeMap(nepseCandles);

  const strategies = [
    '1_NaiveSupportBounce',
    '2_NaiveResBreakout',
    '3_SqueezeVolExpansion',
    '4_BearNeutralIdioAlpha',
    '5_PanicOvershootSnapback',
    '6_VWAP20Reclaim',
    '7_DryUpHigherLow',
    '8_TrendPullbackEMA20'
  ];

  // Store trades by [strategy][regime][split] -> trades[]
  const results = {};
  const tier2Results = {};
  for (const s of strategies) {
    results[s] = {
      BEAR: { IS: [], OOS: [] },
      NEUTRAL: { IS: [], OOS: [] },
      BULL: { IS: [], OOS: [] }
    };
    tier2Results[s] = {
      BEAR: [],
      NEUTRAL: [],
      BULL: []
    };
  }

  const equitySymbols = Object.keys(stocks).filter((sym) => sym !== 'NEPSE' && isPureNepseEquity(sym));
  console.log(`Evaluating ${equitySymbols.length} pure NEPSE equities across ${nepseCandles.length} index sessions...`);

  for (const sym of equitySymbols) {
    const raw = (stocks[sym] || []).map((c) => ({
      date: c.d,
      open: Number(c.o || c.c),
      high: Number(c.h || c.c),
      low: Number(c.l || c.c),
      close: Number(c.c),
      volume: Number(c.v || 0),
      turnover: Number(c.a || 0)
    }));
    if (raw.length < 220) continue;

    const actions = normalizeCorporateActions(dividendsMap[sym] || []);
    const candles = adjustPricesForCorporateActions(raw, actions);
    const closes = candles.map((c) => c.close);
    const vols = candles.map((c) => c.volume);

    const ema20 = computeEMA(closes, 20);
    const ema50 = computeEMA(closes, 50);
    const ema200 = computeEMA(closes, 200);
    const volSma20 = computeSMA(vols, 20);
    const volSma5 = computeSMA(vols, 5);

    // Compute True Range series for ATR10 & ATR50
    const tr = candles.map((c, i) => {
      if (i === 0) return c.high - c.low;
      const pc = candles[i - 1].close;
      return Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
    });
    const atr10 = computeSMA(tr, 10);
    const atr50 = computeSMA(tr, 50);

    const broker5dMap = build5DayBrokerMap(brokerArchive.stocks?.[sym]);
    const lastFired = {};

    for (let i = 205; i < candles.length - HOLD_DAYS - 2; i++) {
      const c = candles[i];
      if (c.volume < MIN_VOLUME || c.turnover < MIN_TURNOVER_NPR || c.close <= 0) continue;
      const regime = regimeByDate.get(c.date);
      if (!regime) continue;

      const split = c.date < '2024-01-01' ? 'IS' : 'OOS';
      const range = Math.max(1e-6, c.high - c.low);
      const clv = ((c.close - c.low) - (c.high - c.close)) / range; // -1 to +1
      const rvol = volSma20[i] > 0 ? c.volume / volSma20[i] : 1;

      // 20-day high/low strictly prior to bar i (t-20 .. t-1)
      let high20Prev = 0;
      let low20Prev = Infinity;
      let pvSum = 0;
      let vSum = 0;
      let mean20 = 0;
      for (let k = i - 20; k < i; k++) {
        if (candles[k].high > high20Prev) high20Prev = candles[k].high;
        if (candles[k].low < low20Prev) low20Prev = candles[k].low;
        mean20 += candles[k].close;
      }
      mean20 /= 20;
      for (let k = i - 19; k <= i; k++) {
        const typ = (candles[k].high + candles[k].low + candles[k].close) / 3;
        pvSum += typ * candles[k].volume;
        vSum += candles[k].volume;
      }
      const vwap20 = vSum > 0 ? pvSum / vSum : c.close;

      let var20 = 0;
      for (let k = i - 19; k <= i; k++) {
        var20 += Math.pow(candles[k].close - mean20, 2);
      }
      const std20 = Math.sqrt(var20 / 20);
      const zScore20 = std20 > 1e-6 ? (c.close - mean20) / std20 : 0;

      const ret20 = candles[i - 20].close > 0 ? (c.close - candles[i - 20].close) / candles[i - 20].close : 0;
      const ret3 = candles[i - 3].close > 0 ? (c.close - candles[i - 3].close) / candles[i - 3].close : 0;
      const idxRet20 = idxRet20ByDate.get(c.date) ?? 0;
      const excessAlpha20 = ret20 - idxRet20;

      const atrRatio = atr50[i] > 0 && atr10[i] ? atr10[i] / atr50[i] : 1;
      const volDryRatio = volSma20[i - 1] > 0 && volSma5[i - 1] ? volSma5[i - 1] / volSma20[i - 1] : 1;

      const triggers = {
        '1_NaiveSupportBounce':
          low20Prev < Infinity && Math.abs(c.low - low20Prev) / low20Prev <= 0.02 && c.close >= c.open,
        '2_NaiveResBreakout':
          high20Prev > 0 && c.close > high20Prev,
        '3_SqueezeVolExpansion':
          atrRatio < 0.78 && volDryRatio < 0.85 && rvol >= 1.6 && clv >= 0.4 && c.close > (ema20[i] || 0),
        '4_BearNeutralIdioAlpha':
          excessAlpha20 >= 0.05 && ema50[i] && c.close > ema50[i] && rvol >= 1.2 && clv >= 0.2,
        '5_PanicOvershootSnapback':
          zScore20 <= -2.2 && ret3 <= -0.07 && clv >= 0.35 && c.close > c.open && c.turnover >= 5_000_000,
        '6_VWAP20Reclaim':
          candles[i - 1].close < vwap20 && candles[i - 2].close < vwap20 && c.close > vwap20 && rvol >= 1.4 && clv >= 0.25,
        '7_DryUpHigherLow':
          atrRatio < 0.72 && volDryRatio < 0.70 && c.low > low20Prev && ema20[i] && c.close > ema20[i],
        '8_TrendPullbackEMA20':
          ema20[i] && ema50[i] && ema200[i] && ema20[i] > ema50[i] && ema50[i] > ema200[i] &&
          Math.abs(c.low - ema20[i]) / ema20[i] <= 0.015 && c.close > c.open && clv >= 0.25
      };

      const bFlow = broker5dMap.get(c.date);
      const hasSmartAccum = Boolean(bFlow && bFlow.bcr3NetPct >= 8 && bFlow.buyDomRatio >= 1.35);

      for (const [name, active] of Object.entries(triggers)) {
        if (!active) continue;
        if (lastFired[name] !== undefined && i - lastFired[name] < COOLDOWN_DAYS) continue;
        const trade = simulateTrade(candles, i);
        if (!trade) continue;
        lastFired[name] = i;
        results[name][regime][split].push(trade);
        if (c.date >= '2022-02-01' && hasSmartAccum) {
          tier2Results[name][regime].push(trade);
        }
      }
    }
  }

  console.log('\n═════════════════════════════════════════════════════════════════════════════════════════════');
  console.log(' TIER 1: 6-YEAR EMPIRICAL RESULTS BY REGIME (IS: 2020-2023 | OOS: 2024-2026 | Net after Fees)');
  console.log('═════════════════════════════════════════════════════════════════════════════════════════════');

  for (const s of strategies) {
    console.log(`\n▶ ${s}`);
    for (const reg of ['BEAR', 'NEUTRAL', 'BULL']) {
      const isStats = summarizeTrades(results[s][reg].IS);
      const oosStats = summarizeTrades(results[s][reg].OOS);
      const allStats = summarizeTrades([...results[s][reg].IS, ...results[s][reg].OOS]);
      console.log(
        `  [${reg.padEnd(7)}] ALL: n=${String(allStats.n).padStart(4)} Win=${String(allStats.winRate).padStart(5)}% AvgNet=${(allStats.avgNet >= 0 ? '+' : '') + allStats.avgNet}% PF=${allStats.pf}` +
        `  |  IS: n=${String(isStats.n).padStart(4)} Win=${isStats.winRate}% Avg=${(isStats.avgNet >= 0 ? '+' : '') + isStats.avgNet}%` +
        `  |  OOS: n=${String(oosStats.n).padStart(4)} Win=${oosStats.winRate}% Avg=${(oosStats.avgNet >= 0 ? '+' : '') + oosStats.avgNet}%`
      );
    }
  }

  console.log('\n═════════════════════════════════════════════════════════════════════════════════════════════');
  console.log(' TIER 2: + 5-DAY BROKER ACCUMULATION OVERLAY (2022-2026: BCR3 Net >= +8%, BuyDom >= 1.35x)');
  console.log('═════════════════════════════════════════════════════════════════════════════════════════════');
  for (const s of strategies) {
    const b = summarizeTrades(tier2Results[s].BEAR);
    const n = summarizeTrades(tier2Results[s].NEUTRAL);
    const u = summarizeTrades(tier2Results[s].BULL);
    console.log(
      `▶ ${s.padEnd(26)} | BEAR: n=${String(b.n).padStart(3)} Win=${b.winRate}% Avg=${(b.avgNet >= 0 ? '+' : '') + b.avgNet}% PF=${b.pf}` +
      ` | NEUTRAL: n=${String(n.n).padStart(3)} Win=${n.winRate}% Avg=${(n.avgNet >= 0 ? '+' : '') + n.avgNet}% PF=${n.pf}` +
      ` | BULL: n=${String(u.n).padStart(3)} Win=${u.winRate}% Avg=${(u.avgNet >= 0 ? '+' : '') + u.avgNet}% PF=${u.pf}`
    );
  }
}

main();
