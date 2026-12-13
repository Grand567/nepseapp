// scripts/discover6YearRegimeMathV2.mjs
/**
 * 6-Year Deep Feature & Exit-Geometry Discovery (2020 - 2026)
 * Tests:
 *   - ATR-calibrated stops/targets (avoiding -5% noise stop-outs)
 *   - Multi-day Broker Accumulation Persistence (2022 - 2026)
 *   - Pure Alpha + Trend + Pullback + Compression combinations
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

const MIN_TURNOVER_NPR = 2_500_000;
const MIN_VOLUME = 5000;
const HOLD_DAYS = 25;
const COOLDOWN_DAYS = 8;

function loadGzipJson(filePath) {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8'));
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
    const c = closes[i], e20 = ema20[i], e50 = ema50[i], e200 = ema200[i];
    let regime = 'NEUTRAL';
    if (e20 && e50 && e200) {
      if (c > e50 && e20 > e50 && c > e200 * 0.98) regime = 'BULL';
      else if (c < e50 && e20 < e50 && c < e200 * 1.02) regime = 'BEAR';
    }
    regimeByDate.set(sorted[i].date, regime);
    if (i >= 20 && closes[i - 20] > 0) idxRet20ByDate.set(sorted[i].date, (c - closes[i - 20]) / closes[i - 20]);
  }
  return { regimeByDate, idxRet20ByDate };
}

function buildBrokerFeatures(rollupObj) {
  if (!rollupObj || !rollupObj.dailyRollup) return new Map();
  const dates = Object.keys(rollupObj.dailyRollup).sort();
  const out = new Map();

  // Compute daily top3 net & 5d/10d rolling net persistence
  const dailySummaries = dates.map((dt) => {
    const day = rollupObj.dailyRollup[dt];
    let grossBuy = 0;
    const nets = [];
    for (const bId in day) {
      const [bQ, sQ] = day[bId];
      grossBuy += bQ;
      nets.push([bId, bQ - sQ]);
    }
    const top3Buy = nets.filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).reduce((s, x) => s + x[1], 0);
    const top3Sell = nets.filter((x) => x[1] < 0).sort((a, b) => a[1] - b[1]).slice(0, 3).reduce((s, x) => s + Math.abs(x[1]), 0);
    return { dt, day, grossBuy, dailyNetEdge: top3Buy > top3Sell * 1.2 };
  });

  for (let i = 9; i < dates.length; i++) {
    const net10 = new Map();
    let gross10 = 0;
    let posDays5 = 0;
    for (let k = i - 9; k <= i; k++) {
      const day = dailySummaries[k].day;
      gross10 += dailySummaries[k].grossBuy;
      if (k >= i - 4 && dailySummaries[k].dailyNetEdge) posDays5++;
      for (const bId in day) {
        const [bQ, sQ] = day[bId];
        net10.set(bId, (net10.get(bId) || 0) + (bQ - sQ));
      }
    }
    const nets = Array.from(net10.values());
    const top3Buy10 = nets.filter((v) => v > 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
    const top3Sell10 = nets.filter((v) => v < 0).sort((a, b) => a - b).slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
    const bcr3Net10Pct = gross10 > 0 ? ((top3Buy10 - top3Sell10) / gross10) * 100 : 0;
    const buyDom10 = top3Sell10 > 0 ? top3Buy10 / top3Sell10 : top3Buy10 > 0 ? 5 : 1;
    out.set(dates[i], { bcr3Net10Pct, buyDom10, posDays5 });
  }
  return out;
}

function simulateAtrTrade(candles, signalIdx, atrVal, stopMult = 2.0, targetMult = 3.5) {
  const entryIdx = signalIdx + 1;
  if (entryIdx >= candles.length - 2) return null;
  const sig = candles[signalIdx];
  const entry = candles[entryIdx];
  if (entry.volume <= 0 || entry.open <= 0) return null;

  const openGapPct = (entry.open - sig.close) / sig.close;
  if (openGapPct >= 0.095 && Math.abs(entry.high - entry.low) < 1e-6) return null;

  const entryPrice = entry.open;
  const stopDist = Math.max(entryPrice * 0.06, Math.min(entryPrice * 0.14, atrVal * stopMult));
  const targetDist = Math.max(entryPrice * 0.10, Math.min(entryPrice * 0.30, atrVal * targetMult));
  const stopPrice = entryPrice - stopDist;
  const targetPrice = entryPrice + targetDist;

  let exitPrice = null;
  let trailStop = stopPrice;
  const endIdx = Math.min(candles.length - 1, entryIdx + HOLD_DAYS);

  for (let j = entryIdx; j <= endIdx; j++) {
    const bar = candles[j];
    if (j > entryIdx && bar.open <= trailStop) {
      exitPrice = bar.open;
      break;
    }
    if (bar.low <= trailStop) {
      exitPrice = trailStop;
      break;
    }
    if (bar.high >= targetPrice) {
      exitPrice = targetPrice;
      break;
    }
    // Ratchet stop to breakeven+1.5% once unrealized gain hits +8%
    if (bar.high >= entryPrice * 1.08) {
      trailStop = Math.max(trailStop, entryPrice * 1.015);
    }
  }
  if (exitPrice === null) exitPrice = candles[endIdx].close;

  const { netReturnPct } = calculateNepseNetReturn(entryPrice, exitPrice, 250000, 0.05);
  return { netReturnPct, isWin: netReturnPct > 0 };
}

function summarize(trades) {
  const n = trades.length;
  if (!n) return { n: 0, win: 0, avg: 0, pf: 0 };
  let w = 0, s = 0, gw = 0, gl = 0;
  for (const t of trades) {
    if (t.isWin) { w++; gw += t.netReturnPct; }
    else { gl += Math.abs(t.netReturnPct); }
    s += t.netReturnPct;
  }
  return {
    n,
    win: +((w / n) * 100).toFixed(1),
    avg: +(s / n).toFixed(2),
    pf: +(gl > 0 ? gw / gl : gw > 0 ? 99 : 0).toFixed(2)
  };
}

function main() {
  const ohlcv = loadGzipJson(OHLCV_GZ);
  const broker = loadGzipJson(BROKER_GZ);
  const divs = fs.existsSync(DIV_PATH) ? JSON.parse(fs.readFileSync(DIV_PATH, 'utf8')) : {};
  const stocks = ohlcv.stocks || {};
  const { regimeByDate, idxRet20ByDate } = buildNepseRegimeMap(stocks.NEPSE || []);

  const names = [
    'A_UptrendPullback_NoBroker',
    'B_UptrendPullback_10dBroker',
    'C_10dBrokerAccumOnly_AboveEMA50',
    'D_10dBrokerAccum_QuietCoil',
    'E_BearAlpha_10dBrokerAccum',
    'F_WeeklyOversoldBounce_10dBroker'
  ];

  const stats = {};
  for (const nm of names) stats[nm] = { BEAR: [], NEUTRAL: [], BULL: [] };

  const eqSyms = Object.keys(stocks).filter((s) => s !== 'NEPSE' && isPureNepseEquity(s));

  for (const sym of eqSyms) {
    const raw = (stocks[sym] || []).map((c) => ({
      date: c.d, open: Number(c.o || c.c), high: Number(c.h || c.c), low: Number(c.l || c.c),
      close: Number(c.c), volume: Number(c.v || 0), turnover: Number(c.a || 0)
    }));
    if (raw.length < 220) continue;

    const candles = adjustPricesForCorporateActions(raw, normalizeCorporateActions(divs[sym] || []));
    const closes = candles.map((c) => c.close);
    const vols = candles.map((c) => c.volume);
    const ema20 = computeEMA(closes, 20);
    const ema50 = computeEMA(closes, 50);
    const ema200 = computeEMA(closes, 200);
    const volSma20 = computeSMA(vols, 20);
    const tr = candles.map((c, i) => i === 0 ? c.high - c.low : Math.max(c.high - c.low, Math.abs(c.high - candles[i - 1].close), Math.abs(c.low - candles[i - 1].close)));
    const atr14 = computeSMA(tr, 14);
    const atr50 = computeSMA(tr, 50);

    const bMap = buildBrokerFeatures(broker.stocks?.[sym]);
    const lastFired = {};

    for (let i = 205; i < candles.length - HOLD_DAYS - 2; i++) {
      const c = candles[i];
      if (c.volume < MIN_VOLUME || c.turnover < MIN_TURNOVER_NPR || !atr14[i] || !ema50[i] || !ema200[i]) continue;
      const reg = regimeByDate.get(c.date);
      if (!reg) continue;

      const bf = bMap.get(c.date);
      const hasBroker10 = Boolean(bf && bf.bcr3Net10Pct >= 10 && bf.buyDom10 >= 1.5 && bf.posDays5 >= 3);
      const rvol = volSma20[i] > 0 ? c.volume / volSma20[i] : 1;
      const ret20 = candles[i - 20].close > 0 ? (c.close - candles[i - 20].close) / candles[i - 20].close : 0;
      const alpha20 = ret20 - (idxRet20ByDate.get(c.date) ?? 0);
      const ret5 = candles[i - 5].close > 0 ? (c.close - candles[i - 5].close) / candles[i - 5].close : 0;
      const atrRatio = atr50[i] > 0 ? atr14[i] / atr50[i] : 1;
      const inUptrend = ema20[i] > ema50[i] && ema50[i] > ema200[i] && c.close > ema50[i];
      const nearEma20 = Math.abs(c.low - ema20[i]) / ema20[i] <= 0.02 && c.close > c.open;

      const trig = {
        'A_UptrendPullback_NoBroker': inUptrend && nearEma20,
        'B_UptrendPullback_10dBroker': inUptrend && nearEma20 && hasBroker10,
        'C_10dBrokerAccumOnly_AboveEMA50': c.close > ema50[i] && hasBroker10 && rvol >= 1.1 && c.close >= c.open,
        'D_10dBrokerAccum_QuietCoil': c.close > ema50[i] && hasBroker10 && atrRatio < 0.85 && c.close > candles[i - 1].close,
        'E_BearAlpha_10dBrokerAccum': alpha20 >= 0.04 && c.close > ema50[i] && hasBroker10 && c.close >= c.open,
        'F_WeeklyOversoldBounce_10dBroker': ret5 <= -0.06 && c.close > c.open && hasBroker10
      };

      for (const [nm, ok] of Object.entries(trig)) {
        if (!ok) continue;
        if (nm !== 'A_UptrendPullback_NoBroker' && c.date < '2022-02-01') continue;
        if (lastFired[nm] !== undefined && i - lastFired[nm] < COOLDOWN_DAYS) continue;
        const trRes = simulateAtrTrade(candles, i, atr14[i]);
        if (!trRes) continue;
        lastFired[nm] = i;
        stats[nm][reg].push(trRes);
      }
    }
  }

  console.log('\n═══════════════════════════════════════════════════════════════════════════════════════════');
  console.log(' V2 ATR-SCALED + 10-DAY BROKER PERSISTENCE RESULTS (Net after Fees | Hold <= 25d)');
  console.log('═══════════════════════════════════════════════════════════════════════════════════════════');
  for (const nm of names) {
    const b = summarize(stats[nm].BEAR);
    const n = summarize(stats[nm].NEUTRAL);
    const u = summarize(stats[nm].BULL);
    console.log(
      `▶ ${nm.padEnd(33)}\n` +
      `   BEAR:    n=${String(b.n).padStart(4)} Win=${String(b.win).padStart(5)}% Avg=${(b.avg>=0?'+':'')+b.avg}% PF=${b.pf}\n` +
      `   NEUTRAL: n=${String(n.n).padStart(4)} Win=${String(n.win).padStart(5)}% Avg=${(n.avg>=0?'+':'')+n.avg}% PF=${n.pf}\n` +
      `   BULL:    n=${String(u.n).padStart(4)} Win=${String(u.win).padStart(5)}% Avg=${(u.avg>=0?'+':'')+u.avg}% PF=${u.pf}`
    );
  }
}

main();
