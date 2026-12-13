// scripts/winrateBacktestV2.mjs
/**
 * Multi-Year NEPSE Win-Rate % & Expectancy Backtest (V2 Risk-First Rules)
 * -------------------------------------------------------------------------
 * Evaluates 4-Gate setup archetypes across 2020-2026 NEPSE data with:
 * - Corporate-action-adjusted OHLCV (bonus/rights/dividend adjusted)
 * - Strict T+2 settlement lock (buy T+1 open; earliest legal sell T+3)
 * - Lower-circuit (-15%) exit lockout carry-over when high === low at limit down
 * - Conservative intra-bar ordering (stop-loss triggers before target on same bar)
 * - Exact NEPSE fees (5-tier brokerage min Rs 10, 0.015% SEBON, Rs 25 DP/side, 5%/3.75% CGT)
 * - 10-kitta regular board lot sizing & promoter lock-in expiry proximity check
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath, pathToFileURL } from 'url';
import { adjustPricesForCorporateActions } from '../src/utils/priceAdjustment.js';
import { bsToAd } from '../src/utils/bikramSambat.js';
import { isPureNepseEquity } from '../src/utils/nepseEquityFilter.js';
import { calculateNepseNetReturn } from '../proxy/db/signalTrackerStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Normalizes dividend/corporate action records to chronological AD dates.
 * @param {Array<object>} list
 * @returns {Array<object>}
 */
export function normalizeCorporateActions(list = []) {
  return (list || [])
    .map((item) => {
      let bc = String(item.bookClosure || item.bookCloseDate || item.exDate || item.date || '').slice(0, 10);
      if (/^20[789]\d-\d{2}-\d{2}$/.test(bc)) {
        const converted = bsToAd(bc);
        if (converted) bc = converted.toISOString().slice(0, 10);
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(bc)) return null;
      const bonusPercent = Number(item.bonusShare) || 0;
      const rightPercent = Number(item.rightShare) || 0;
      const cashDividendPercent = Number(item.cashDividend) || 0;
      return {
        date: bc,
        bonusPercent,
        rightPercent,
        cashDividendPercent,
        totalYield: bonusPercent + cashDividendPercent
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Calculates exponential moving average array matching standard bar lengths.
 * @param {number[]} values
 * @param {number} period
 * @returns {(number|null)[]}
 */
export function calcEma(values, period) {
  const out = new Array(values.length).fill(null);
  if (!Array.isArray(values) || values.length < period || period <= 0) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let emaVal = sum / period;
  out[period - 1] = emaVal;
  for (let i = period; i < values.length; i++) {
    emaVal = values[i] * k + emaVal * (1 - k);
    out[i] = emaVal;
  }
  return out;
}

/**
 * Checks if a date falls within +/- windowDays of a known promoter lock-in expiry.
 * @param {string} symbol
 * @param {string} isoDate
 * @param {Map<string, string>} lockinMap
 * @param {number} [windowDays=30]
 * @returns {boolean}
 */
export function isNearPromoterLockin(symbol, isoDate, lockinMap, windowDays = 30) {
  const expiry = lockinMap?.get(String(symbol || '').toUpperCase());
  if (!expiry || !isoDate) return false;
  const diffDays = Math.abs((new Date(isoDate) - new Date(expiry)) / 86400000);
  return Number.isFinite(diffDays) && diffDays <= windowDays;
}

/**
 * Computes rolling 10-session broker accumulation metrics from a symbol's dailyRollup.
 * @param {Record<string, Record<string, number[]>>} dailyRollup
 * @returns {Map<string, {bcr3Net10: number, buyDom10: number, cross10: number, posDays10: number}>}
 */
export function computeBrokerMetricsForDates(dailyRollup) {
  const out = new Map();
  if (!dailyRollup || typeof dailyRollup !== 'object') return out;
  const dates = Object.keys(dailyRollup).sort();
  if (dates.length < 10) return out;

  const daily = dates.map((dt) => {
    const day = dailyRollup[dt] || {};
    let grossBuy = 0;
    let crossQty = 0;
    const rows = [];
    for (const brokerId in day) {
      const entry = day[brokerId];
      const bq = Number(entry?.[0]) || 0;
      const sq = Number(entry?.[1]) || 0;
      grossBuy += bq;
      crossQty += Math.min(bq, sq);
      rows.push([brokerId, bq - sq]);
    }
    const pos = rows.filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]);
    const neg = rows.filter((x) => x[1] < 0).sort((a, b) => a[1] - b[1]);
    const topBuy = pos.slice(0, 3).reduce((s, x) => s + x[1], 0);
    const topSell = neg.slice(0, 3).reduce((s, x) => s + Math.abs(x[1]), 0);
    return {
      dt,
      grossBuy,
      crossRatio: grossBuy > 0 ? crossQty / grossBuy : 0,
      rows,
      hasPosDay: topBuy > topSell * 1.15
    };
  });

  for (let i = 9; i < daily.length; i++) {
    const net10 = new Map();
    let vol10 = 0;
    let crossSum10 = 0;
    let posDays10 = 0;
    for (let k = i - 9; k <= i; k++) {
      vol10 += daily[k].grossBuy;
      crossSum10 += daily[k].crossRatio;
      if (daily[k].hasPosDay) posDays10++;
      for (const [b, netQty] of daily[k].rows) {
        net10.set(b, (net10.get(b) || 0) + netQty);
      }
    }
    const vals = Array.from(net10.values());
    const top3Buy = vals.filter((v) => v > 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
    const top3Sell = vals.filter((v) => v < 0).sort((a, b) => a - b).slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
    const bcr3Net10 = vol10 > 0 ? ((top3Buy - top3Sell) / vol10) * 100 : 0;
    const buyDom10 = top3Sell > 0 ? top3Buy / top3Sell : top3Buy > 0 ? 5 : 1;
    out.set(daily[i].dt, {
      bcr3Net10,
      buyDom10,
      cross10: (crossSum10 / 10) * 100,
      posDays10
    });
  }
  return out;
}

function isLockedLowerCircuit(bar, prevClose) {
  if (!bar || !prevClose || prevClose <= 0) return false;
  const pctDrop = (bar.close - prevClose) / prevClose;
  return pctDrop <= -0.142 && Math.abs(bar.high - bar.low) <= Math.max(0.2, bar.close * 0.002);
}

/**
 * Simulates a single NEPSE trade from signal index i under T+2 settlement lock.
 * Enters at T+1 open; earliest sellable bar is T+3 (i + 3).
 * @param {object} params
 * @returns {object|null}
 */
export function simulateNepseTrade({
  candles,
  signalIdx,
  stopPct = 8,
  tpPct = 16,
  horizon = 30,
  capitalNpr = 250000,
  cgtRate = 0.05,
  symbol = ''
}) {
  const sigBar = candles[signalIdx];
  const entryBar = candles[signalIdx + 1];
  const firstSellIdx = signalIdx + 3;
  if (!sigBar || !entryBar || firstSellIdx >= candles.length) return null;
  if (entryBar.open <= 0 || entryBar.volume <= 0 || sigBar.close <= 0) return null;

  // Skip untradable circuit-locked opens at T+1
  const openGap = (entryBar.open - sigBar.close) / sigBar.close;
  if (Math.abs(openGap) >= 0.145 && Math.abs(entryBar.high - entryBar.low) <= 0.2) return null;

  const entryPrice = entryBar.open;
  const kitta = Math.floor(capitalNpr / entryPrice / 10) * 10;
  if (kitta < 10) return null;
  const effectiveCapital = kitta * entryPrice;

  const stopPrice = entryPrice * (1 - stopPct / 100);
  const tpPrice = entryPrice * (1 + tpPct / 100);
  const maxEndIdx = Math.min(candles.length - 1, signalIdx + 1 + Math.max(3, horizon));

  let t2Breached = false;
  for (let k = signalIdx + 1; k < firstSellIdx; k++) {
    if (candles[k].low <= stopPrice) {
      t2Breached = true;
      break;
    }
  }

  let exitIdx = maxEndIdx;
  let exitPrice = candles[maxEndIdx].close;
  let outcome = 'TIME';
  let circuitLockedExit = false;

  for (let m = firstSellIdx; m <= maxEndIdx; m++) {
    const bar = candles[m];
    const prevClose = candles[m - 1]?.close || entryPrice;

    if (isLockedLowerCircuit(bar, prevClose)) {
      circuitLockedExit = true;
      continue;
    }

    if (bar.open <= stopPrice) {
      exitIdx = m;
      exitPrice = bar.open;
      outcome = m === firstSellIdx && t2Breached ? 'STOP_GAP' : 'STOP';
      break;
    }

    if (bar.low <= stopPrice) {
      exitIdx = m;
      exitPrice = stopPrice;
      outcome = 'STOP';
      break;
    }

    if (bar.open >= tpPrice) {
      exitIdx = m;
      exitPrice = bar.open;
      outcome = 'TP';
      break;
    }

    if (bar.high >= tpPrice) {
      exitIdx = m;
      exitPrice = tpPrice;
      outcome = 'TP';
      break;
    }

    if (m === maxEndIdx) {
      exitIdx = m;
      exitPrice = bar.close;
      outcome = 'TIME';
    }
  }

  // If still locked at maxEndIdx, carry to first unlocked bar
  if (exitIdx === maxEndIdx && isLockedLowerCircuit(candles[maxEndIdx], candles[maxEndIdx - 1]?.close)) {
    circuitLockedExit = true;
    for (let m = maxEndIdx + 1; m < candles.length; m++) {
      if (!isLockedLowerCircuit(candles[m], candles[m - 1]?.close)) {
        exitIdx = m;
        exitPrice = candles[m].open > 0 ? candles[m].open : candles[m].close;
        outcome = 'CIRCUIT_UNLOCK';
        break;
      }
    }
  }

  const net = calculateNepseNetReturn(entryPrice, exitPrice, effectiveCapital, cgtRate);
  return {
    symbol,
    signalDate: sigBar.date,
    entryDate: entryBar.date,
    exitDate: candles[exitIdx].date,
    entryIdx: signalIdx + 1,
    exitIdx,
    entryPrice,
    exitPrice,
    kitta,
    outcome,
    t2Breached,
    circuitLockedExit,
    grossReturnPct: net.grossReturnPct,
    netReturnPct: net.netReturnPct
  };
}

/**
 * Aggregates win-rate %, profit factor, expectancy, and yearly stability breakdown.
 * @param {Array<object>} trades
 * @returns {object}
 */
export function computeBacktestStats(trades = []) {
  const totalTrades = trades.length;
  if (totalTrades === 0) {
    return {
      totalTrades: 0,
      wins: 0,
      losses: 0,
      winRatePct: 0,
      avgWinPct: 0,
      avgLossPct: 0,
      profitFactor: 0,
      expectancyPct: 0,
      t2BreachRatePct: 0,
      circuitLockedCount: 0,
      byYear: {}
    };
  }

  const winList = trades.filter((t) => t.netReturnPct > 0);
  const lossList = trades.filter((t) => t.netReturnPct <= 0);
  const sumWin = winList.reduce((s, t) => s + t.netReturnPct, 0);
  const sumLossAbs = Math.abs(lossList.reduce((s, t) => s + t.netReturnPct, 0));
  const totalNet = trades.reduce((s, t) => s + t.netReturnPct, 0);
  const t2Breaches = trades.filter((t) => t.t2Breached).length;
  const circuitLockedCount = trades.filter((t) => t.circuitLockedExit).length;

  const byYear = {};
  for (const t of trades) {
    const yr = String(t.entryDate || '').slice(0, 4) || 'UNKNOWN';
    if (!byYear[yr]) byYear[yr] = [];
    byYear[yr].push(t);
  }
  const yearSummary = {};
  for (const yr of Object.keys(byYear).sort()) {
    const arr = byYear[yr];
    const w = arr.filter((x) => x.netReturnPct > 0).length;
    const avg = arr.reduce((s, x) => s + x.netReturnPct, 0) / arr.length;
    yearSummary[yr] = {
      totalTrades: arr.length,
      winRatePct: (w / arr.length) * 100,
      expectancyPct: avg
    };
  }

  return {
    totalTrades,
    wins: winList.length,
    losses: lossList.length,
    winRatePct: (winList.length / totalTrades) * 100,
    avgWinPct: winList.length > 0 ? sumWin / winList.length : 0,
    avgLossPct: lossList.length > 0 ? -(sumLossAbs / lossList.length) : 0,
    profitFactor: sumLossAbs > 0 ? sumWin / sumLossAbs : winList.length > 0 ? Infinity : 0,
    expectancyPct: totalNet / totalTrades,
    t2BreachRatePct: (t2Breaches / totalTrades) * 100,
    circuitLockedCount,
    byYear: yearSummary
  };
}

function loadBrokerRollupForSymbol(symbol) {
  const gzPath = path.join(ROOT_DIR, 'proxy', 'data', 'broker_alltime', `${symbol}.json.gz`);
  const jsonPath = path.join(ROOT_DIR, 'proxy', 'data', 'broker_alltime', `${symbol}.json`);
  try {
    if (fs.existsSync(jsonPath)) {
      const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      return computeBrokerMetricsForDates(parsed?.dailyRollup);
    }
    if (fs.existsSync(gzPath)) {
      const parsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8'));
      return computeBrokerMetricsForDates(parsed?.dailyRollup);
    }
  } catch {
    return null;
  }
  return null;
}

export function parseCliArgs(argv = []) {
  const opts = {
    symbols: null,
    stopPct: 8,
    tpPct: 16,
    horizon: 30,
    capitalNpr: 250000,
    cgtRate: 0.05,
    fromDate: '2020-01-01',
    toDate: '2026-12-31'
  };
  for (const arg of argv) {
    if (arg.startsWith('--symbol=')) opts.symbols = [arg.split('=')[1].toUpperCase()];
    else if (arg.startsWith('--symbols=')) opts.symbols = arg.split('=')[1].toUpperCase().split(',').filter(Boolean);
    else if (arg.startsWith('--stop=')) opts.stopPct = Number(arg.split('=')[1]) || 8;
    else if (arg.startsWith('--tp1=')) opts.tpPct = Number(arg.split('=')[1]) || 16;
    else if (arg.startsWith('--horizon=')) opts.horizon = Number(arg.split('=')[1]) || 30;
    else if (arg.startsWith('--capital=')) opts.capitalNpr = Number(arg.split('=')[1]) || 250000;
    else if (arg.startsWith('--cgt=')) opts.cgtRate = Number(arg.split('=')[1]) || 0.05;
    else if (arg.startsWith('--from=')) opts.fromDate = arg.split('=')[1];
    else if (arg.startsWith('--to=')) opts.toDate = arg.split('=')[1];
  }
  return opts;
}

/**
 * Computes rolling FastGate_MA20 exposure (0.0, 0.5, 1.0) per date from adjusted pure-equity series.
 * Matches canonical logic: RISK_ON (1.0) if mktIdx > MA20 && breadth >= 45%;
 * SELECTIVE (0.5) if mktIdx > MA20 || breadth >= 40% || 10D/60D turnover >= 1.10x; else 0.0.
 */
export function computeFastGateByDate(seriesBySym) {
  const dateSet = new Set();
  const symData = [];
  for (const candles of seriesBySym.values()) {
    if (!Array.isArray(candles) || candles.length < 25) continue;
    const idxByDate = new Map();
    const ma20 = new Array(candles.length).fill(NaN);
    const turn20 = new Array(candles.length).fill(0);
    for (let i = 0; i < candles.length; i++) {
      dateSet.add(candles[i].date);
      idxByDate.set(candles[i].date, i);
      let cSum = 0, tSum = 0, cnt = 0;
      for (let k = Math.max(0, i - 19); k <= i; k++) {
        cSum += candles[k].close;
        tSum += candles[k].turnover;
        cnt++;
      }
      if (cnt >= 10) {
        ma20[i] = cSum / cnt;
        turn20[i] = tSum / cnt;
      }
    }
    symData.push({ candles, idxByDate, ma20, turn20 });
  }

  const dates = Array.from(dateSet).sort();
  const mktIdx = new Array(dates.length).fill(1);
  const mktTurn = new Array(dates.length).fill(0);
  const breadth = new Array(dates.length).fill(0.5);

  for (let d = 0; d < dates.length; d++) {
    const dt = dates[d];
    const rets = [];
    let abv = 0, liq = 0, turnSum = 0;
    for (const s of symData) {
      const i = s.idxByDate.get(dt);
      if (i === undefined) continue;
      const bar = s.candles[i];
      if (i >= 1 && s.candles[i - 1].close > 0) {
        const r = bar.close / s.candles[i - 1].close - 1;
        if (Math.abs(r) <= 0.165) rets.push(r);
      }
      if (s.turn20[i] >= 2_000_000) {
        liq++;
        turnSum += bar.turnover;
        if (Number.isFinite(s.ma20[i]) && bar.close > s.ma20[i]) abv++;
      }
    }
    rets.sort((a, b) => a - b);
    const med = rets.length ? rets[Math.floor(rets.length / 2)] : 0;
    mktIdx[d] = d === 0 ? 1 + med : mktIdx[d - 1] * (1 + med);
    mktTurn[d] = turnSum;
    breadth[d] = liq > 0 ? abv / liq : 0.5;
  }

  const out = new Map();
  for (let d = 0; d < dates.length; d++) {
    let s20 = 0, c20 = 0, to10 = 0, ct10 = 0, to60 = 0, ct60 = 0;
    for (let k = Math.max(0, d - 59); k <= d; k++) {
      to60 += mktTurn[k]; ct60++;
      if (k >= d - 19) { s20 += mktIdx[k]; c20++; }
      if (k >= d - 9) { to10 += mktTurn[k]; ct10++; }
    }
    const ma = c20 >= 10 ? s20 / c20 : mktIdx[d];
    const br = breadth[d];
    const tRatio = (ct60 >= 20 && to60 > 0) ? (to10 / ct10) / (to60 / ct60) : 1.0;
    let exp = 0;
    if (mktIdx[d] > ma && br >= 0.45) exp = 1.0;
    else if (mktIdx[d] > ma || br >= 0.40 || tRatio >= 1.10) exp = 0.5;
    out.set(dates[d], exp);
  }
  return out;
}

function runMultiyearWinrateCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  const histPath = path.join(ROOT_DIR, 'proxy', 'data', 'nepse-6year-market-history.json.gz');
  const divsPath = path.join(ROOT_DIR, 'proxy', 'data', 'nepse_all_dividends.json');
  const lockinPath = path.join(ROOT_DIR, 'proxy', 'data', 'promoter_lockin_registry.json');

  const ohlcv = JSON.parse(zlib.gunzipSync(fs.readFileSync(histPath)).toString('utf8'));
  const rawDivs = fs.existsSync(divsPath) ? JSON.parse(fs.readFileSync(divsPath, 'utf8')) : {};
  const lockinList = fs.existsSync(lockinPath) ? JSON.parse(fs.readFileSync(lockinPath, 'utf8')) : [];
  const lockinMap = new Map(lockinList.map((r) => [String(r.symbol || '').toUpperCase(), String(r.lockinExpiry || '').slice(0, 10)]));

  const allSymbols = Object.keys(ohlcv.stocks || {}).filter((sym) => {
    if (opts.symbols && !opts.symbols.includes(sym)) return false;
    const bars = ohlcv.stocks[sym] || [];
    const lastPrice = bars.length ? Number(bars[bars.length - 1].c) : 100;
    return isPureNepseEquity({ symbol: sym, ltp: lastPrice });
  });

  const buckets = {
    A_TrendPullback: [],
    B_VolBreakout: [],
    C_PullbackPlusBroker: [],
    D_BreakoutPlusBrokerSafe: [],
    E_PullbackBroker_FastGate50: [],
    F_BreakoutBroker_RiskOn100: []
  };

  // Preload adjusted OHLCV once so we can compute canonical FastGate_MA20 across the universe
  const adjustedBySym = new Map();
  for (const sym of allSymbols) {
    const rawBars = (ohlcv.stocks[sym] || []).map((c) => ({
      date: c.d,
      open: Number(c.o) || Number(c.c),
      high: Number(c.h) || Number(c.c),
      low: Number(c.l) || Number(c.c),
      close: Number(c.c),
      volume: Number(c.v) || 0,
      turnover: Number(c.a) || (Number(c.c) * (Number(c.v) || 0))
    }));
    if (rawBars.length < 220) continue;
    const actions = normalizeCorporateActions(rawDivs[sym]);
    adjustedBySym.set(sym, adjustPricesForCorporateActions(rawBars, actions));
  }
  const fastGateMap = computeFastGateByDate(adjustedBySym);

  for (const [sym, candles] of adjustedBySym.entries()) {
    const closes = candles.map((c) => c.close);
    const e20 = calcEma(closes, 20);
    const e50 = calcEma(closes, 50);
    const e200 = calcEma(closes, 200);

    let bMap = null;
    const getBrokerMap = () => {
      if (bMap === null) bMap = loadBrokerRollupForSymbol(sym) || new Map();
      return bMap;
    };

    const nextAllowed = { A: 205, B: 205, C: 205, D: 205, E: 205, F: 205 };

    for (let i = 205; i < candles.length - 4; i++) {
      const c = candles[i];
      if (c.date < opts.fromDate || c.date > opts.toDate) continue;
      if (!e20[i] || !e50[i] || !e200[i] || c.close <= 0) continue;

      let vol20 = 0;
      let turn20 = 0;
      let high20 = 0;
      for (let k = i - 20; k < i; k++) {
        vol20 += candles[k].volume;
        turn20 += candles[k].turnover;
        if (candles[k].high > high20) high20 = candles[k].high;
      }
      const avgVol20 = vol20 / 20;
      const avgTurn20 = turn20 / 20;
      if (avgTurn20 < 2_000_000 || avgVol20 <= 0) continue; // Rs 20L min daily liquidity

      const avgVol3 = (candles[i - 1].volume + candles[i - 2].volume + candles[i - 3].volume) / 3;
      const isPullback =
        c.close > e50[i] &&
        e50[i] > e200[i] &&
        Math.abs(c.low - e20[i]) / e20[i] <= 0.025 &&
        avgVol3 < avgVol20 * 0.9 &&
        c.close > c.open;

      const isBreakout =
        c.close > high20 &&
        c.volume >= avgVol20 * 1.5 &&
        c.close > e50[i] &&
        c.close / e20[i] <= 1.12;

      const simArgs = {
        candles,
        signalIdx: i,
        stopPct: opts.stopPct,
        tpPct: opts.tpPct,
        horizon: opts.horizon,
        capitalNpr: opts.capitalNpr,
        cgtRate: opts.cgtRate,
        symbol: sym
      };

      if (isPullback && i >= nextAllowed.A) {
        const tr = simulateNepseTrade(simArgs);
        if (tr) {
          buckets.A_TrendPullback.push(tr);
          nextAllowed.A = tr.exitIdx + 1;
        }
      }

      if (isBreakout && i >= nextAllowed.B) {
        const tr = simulateNepseTrade(simArgs);
        if (tr) {
          buckets.B_VolBreakout.push(tr);
          nextAllowed.B = tr.exitIdx + 1;
        }
      }

      if (isPullback || isBreakout) {
        const bf = getBrokerMap().get(c.date);
        const hasBrokerAccum = bf && bf.bcr3Net10 >= 8 && bf.buyDom10 >= 1.25 && bf.cross10 <= 30;
        const lockinSafe = !isNearPromoterLockin(sym, c.date, lockinMap, 30);
        const fgExp = fastGateMap.get(c.date) ?? 1.0;

        if (isPullback && hasBrokerAccum && i >= nextAllowed.C) {
          const tr = simulateNepseTrade(simArgs);
          if (tr) {
            buckets.C_PullbackPlusBroker.push(tr);
            nextAllowed.C = tr.exitIdx + 1;
          }
        }
        if (isBreakout && hasBrokerAccum && lockinSafe && i >= nextAllowed.D) {
          const tr = simulateNepseTrade(simArgs);
          if (tr) {
            buckets.D_BreakoutPlusBrokerSafe.push(tr);
            nextAllowed.D = tr.exitIdx + 1;
          }
        }
        if (isPullback && hasBrokerAccum && lockinSafe && fgExp >= 0.5 && i >= nextAllowed.E) {
          const tr = simulateNepseTrade(simArgs);
          if (tr) {
            buckets.E_PullbackBroker_FastGate50.push(tr);
            nextAllowed.E = tr.exitIdx + 1;
          }
        }
        if (isBreakout && hasBrokerAccum && lockinSafe && fgExp >= 1.0 && i >= nextAllowed.F) {
          const tr = simulateNepseTrade(simArgs);
          if (tr) {
            buckets.F_BreakoutBroker_RiskOn100.push(tr);
            nextAllowed.F = tr.exitIdx + 1;
          }
        }
      }
    }
  }

  console.log(`\n=== NEPSE MULTI-YEAR WIN-RATE % TEST (${opts.fromDate} to ${opts.toDate}) ===`);
  console.log(`Params: Stop=-${opts.stopPct}%, TP=+${opts.tpPct}%, Horizon=${opts.horizon}d, Cap=Rs ${opts.capitalNpr.toLocaleString()}, CGT=${(opts.cgtRate * 100).toFixed(2)}%, Symbols=${allSymbols.length}`);
  console.log('Rules: Adj OHLCV | T+2 Lockout Enforced | -15% Circuit Carry | Exact Fees | Non-Overlapping\n');

  for (const [name, trades] of Object.entries(buckets)) {
    const s = computeBacktestStats(trades);
    console.log(
      `${name.padEnd(26)} | N=${String(s.totalTrades).padStart(4)} | WinRate=${s.winRatePct.toFixed(1)}% | Exp=${s.expectancyPct >= 0 ? '+' : ''}${s.expectancyPct.toFixed(2)}% | PF=${Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : 'INF'} | AvgW=+${s.avgWinPct.toFixed(1)}% | AvgL=${s.avgLossPct.toFixed(1)}% | T+2_Breach=${s.t2BreachRatePct.toFixed(1)}%`
    );
    const years = Object.entries(s.byYear)
      .map(([y, st]) => `${y}:${st.winRatePct.toFixed(0)}%(${st.totalTrades})`)
      .join('  ');
    if (years) console.log(`   Years: ${years}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runMultiyearWinrateCli();
}
