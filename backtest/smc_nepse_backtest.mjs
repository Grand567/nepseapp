#!/usr/bin/env node
/**
 * Deterministic SMC / ICT Backtest for NEPSE (Zero Look-Ahead Bias)
 * ─────────────────────────────────────────────────────────────────────────────
 * Empirically tests whether the 3 candidate concepts from the SMC/ICT research:
 *   1. Deterministic Daily BOS / CHoCH (continuation + exit warning)
 *   2. Daily FVG (Fair Value Gap) magnet/fill rate + overhead TP target
 *   3. Floorsheet-Confirmed Bullish AMD Sweep (Wyckoff Spring + broker flow)
 *   (+ bonus: Bullish Order Block retest raw vs volume/broker filtered)
 *
 * ...actually improve expectancy, profit factor, and Sharpe ratio over
 * Drabyashree NEPSE's existing baselines (EMA+RSI trend & Broker Accumulation).
 *
 * Execution & Cost Realism:
 *   • Strictly causal: swing pivots (L=5, R=3) are confirmed ONLY at bar p + 3
 *   • Entry: T+1 Open (+0.15% slippage); skips upper-circuit-locked opens & zero volume
 *   • Pre-April 2026 circuit limit ±10% (threshold 9.2% / 9.5%), Post-April 2026 ±15% (14.0% / 14.5%)
 *   • T+2 settlement lock: cannot exit before entryIdx + 2
 *   • Lower-circuit exit lock guard: defers exit to next tradeable open
 *   • Full NEPSE costs: 5-tier SEBON brokerage, 0.015% SEBON fee, Rs.25 DP sell fee,
 *     7.5% short-term CGT, Rs.200,000 notional rounded down to 10-share NEPSE lots
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { isPureNepseEquity } from '../src/utils/nepseEquityFilter.js';
import { adjustPricesForCorporateActions } from '../src/utils/priceAdjustment.js';
import { bsToAd } from '../src/utils/bikramSambat.js';
import { calculateEMA } from '../src/utils/indicators.js';

function calculateRSISeries(closes, period = 14) {
  const n = closes.length;
  const out = new Array(n).fill(null);
  if (n <= period) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gainSum += diff;
    else lossSum -= diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < n; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const DB_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'drabyashree_ledger.db');
const HIST_GZ_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'nepse-6year-market-history.json.gz');
const DIVS_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'nepse_all_dividends.json');
const ALLTIME_DIR = path.join(ROOT_DIR, 'proxy', 'data', 'broker_alltime');
const OUT_DIR = path.join(ROOT_DIR, 'backtest', 'results_smc');
const REPORT_PATH = path.join(ROOT_DIR, 'backtest', 'SMC_NEPSE_BACKTEST_REPORT.md');

// ── Config ───────────────────────────────────────────────────────────────────
const START_DATE = '2023-01-01';
const OOS_SPLIT_DATE = '2024-10-01';
const MIN_TURNOVER_20D = 1_500_000; // NPR 15 Lakhs avg daily turnover (tradeable universe)
const NOTIONAL = 200_000;           // Rs. 200k per trade
const SLIPPAGE = 0.0015;            // 0.15% per leg
const SHORT_TERM_CGT = 0.075;       // 7.5% individual short-term CGT
const RISK_FREE_RATE = 0.065;       // 6.5% annualised Nepal treasury proxy
const PIVOT_L = 5;
const PIVOT_R = 3;
const COOLDOWN_BARS = 5;            // avoid stacking duplicate signals inside 1 week
const PORT_SLOTS = 10;              // 10 equal-weight slots for portfolio Sharpe
const PORT_INIT_CAPITAL = 2_000_000; // Rs. 20 Lakhs (Rs. 200k x 10 slots)

// ── Helpers ──────────────────────────────────────────────────────────────────
function circuitThr(date) {
  return date >= '2026-04-01' ? 0.140 : 0.092;
}
function gapCircuitThr(date) {
  return date >= '2026-04-01' ? 0.145 : 0.095;
}

function legFee(amt, isSell) {
  let rate = 0.0024;
  if (amt <= 50_000) rate = 0.0036;
  else if (amt <= 500_000) rate = 0.0033;
  else if (amt <= 2_000_000) rate = 0.0031;
  else if (amt <= 10_000_000) rate = 0.0027;
  return Math.max(10, amt * rate) + amt * 0.00015 + (isSell ? 25 : 0);
}

function calcNetReturn(rawEntry, rawExit, notional = NOTIONAL) {
  if (!rawEntry || !rawExit || rawEntry <= 0 || rawExit <= 0) return null;
  const entry = rawEntry * (1 + SLIPPAGE);
  const exit = rawExit * (1 - SLIPPAGE);
  const qty = Math.max(10, Math.floor(notional / entry / 10) * 10);
  const buyGross = qty * entry;
  const sellGross = qty * exit;
  const buyCost = buyGross + legFee(buyGross, false);
  const sellNetPreCgt = sellGross - legFee(sellGross, true);
  const preCgtPnl = sellNetPreCgt - buyCost;
  const cgt = Math.max(0, preCgtPnl) * SHORT_TERM_CGT;
  const netPnl = preCgtPnl - cgt;
  return {
    netPct: (netPnl / buyCost) * 100,
    netPnl,
    buyCost,
    grossPct: ((rawExit - rawEntry) / rawEntry) * 100,
    qty,
  };
}

function normalizeDate(rawDate) {
  const s = String(rawDate || '').trim().slice(0, 10);
  if (!s) return null;
  if (/^20[789]\d-\d{2}-\d{2}$/.test(s)) {
    const c = bsToAd(s);
    if (c && !Number.isNaN(c.getTime())) return c.toISOString().slice(0, 10);
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function parseRightPct(ratioRaw) {
  if (typeof ratioRaw === 'number' && Number.isFinite(ratioRaw)) return ratioRaw;
  const s = String(ratioRaw || '').trim();
  if (!s) return 0;
  if (s.includes(':')) {
    const [a, b] = s.split(':').map(Number);
    if (Number.isFinite(a) && Number.isFinite(b) && a > 0) return +((b / a) * 100).toFixed(2);
  }
  const num = Number(s.replace('%', ''));
  return Number.isFinite(num) ? num : 0;
}

function mean(arr) {
  if (!arr.length) return 0;
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  return s / arr.length;
}
function std(arr) {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += (arr[i] - m) ** 2;
  return Math.sqrt(s / (arr.length - 1));
}
function median(arr) {
  if (!arr.length) return 0;
  const a = [...arr].sort((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}
function toCsv(rows, headers) {
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n');
}
function fmt(v, d = 2) {
  return Number.isFinite(v) ? v.toFixed(d) : 'N/A';
}

// ── Data Loading ─────────────────────────────────────────────────────────────
function loadDataset() {
  const t0 = Date.now();
  const db = new Database(DB_PATH, { readonly: true });

  const actionsMap = {};
  const addAct = (sym, act) => { if (sym && act?.date) (actionsMap[sym] ||= []).push(act); };
  if (fs.existsSync(DIVS_PATH)) {
    const rawDivs = JSON.parse(fs.readFileSync(DIVS_PATH, 'utf8'));
    for (const [symRaw, list] of Object.entries(rawDivs)) {
      const sym = symRaw.toUpperCase().trim();
      if (!Array.isArray(list)) continue;
      for (const it of list) {
        const dt = normalizeDate(it.bookClosure || it.bookCloseDate || it.exDate || it.date);
        if (!dt) continue;
        const b = Number(it.bonusShare || it.bonusPercent || 0) || 0;
        const c = Number(it.cashDividend || it.cashDividendPercent || 0) || 0;
        const r = Number(it.rightShare || it.rightPercent || 0) || 0;
        addAct(sym, { date: dt, bonusPercent: b, cashDividendPercent: c, rightPercent: r, totalYield: b + c });
      }
    }
  }
  for (const r of db.prepare(`SELECT UPPER(TRIM(symbol)) AS symbol, bonus_share_pct, cash_dividend_pct, right_share_ratio, book_close_date FROM scrip_corporate_actions WHERE book_close_date IS NOT NULL`).all()) {
    const dt = normalizeDate(r.book_close_date);
    if (!dt) continue;
    const b = Number(r.bonus_share_pct || 0) || 0;
    const c = Number(r.cash_dividend_pct || 0) || 0;
    addAct(r.symbol, { date: dt, bonusPercent: b, cashDividendPercent: c, rightPercent: parseRightPct(r.right_share_ratio), totalYield: b + c });
  }

  const histRaw = JSON.parse(zlib.gunzipSync(fs.readFileSync(HIST_GZ_PATH)).toString('utf8'));
  const nepseMap = new Map();
  for (const b of (histRaw.nepse || [])) {
    const date = String(b.d || b.date || '').slice(0, 10);
    const close = Number(b.c ?? b.close ?? 0);
    if (!date || date < '2022-01-01' || close <= 0) continue;
    nepseMap.set(date, { date, close });
  }
  const nepseSeries = Array.from(nepseMap.values()).sort((a, b) => a.date.localeCompare(b.date));
  const nepseEma50 = calculateEMA(nepseSeries.map((x) => x.close), 50);
  const nepseBullByDate = new Map();
  nepseSeries.forEach((x, idx) => {
    const e50 = nepseEma50[idx];
    nepseBullByDate.set(x.date, e50 !== null ? x.close > e50 : null);
  });

  const rawBarsBySym = new Map();
  for (const [symRaw, arr] of Object.entries(histRaw.stocks || {})) {
    const sym = symRaw.toUpperCase().trim();
    if (!isPureNepseEquity(sym) || !Array.isArray(arr)) continue;
    const m = new Map();
    for (const b of arr) {
      const dt = String(b.d || b.date || '').slice(0, 10);
      const cl = Number(b.c ?? b.close ?? 0);
      if (!dt || dt < '2022-01-01' || cl <= 0) continue;
      m.set(dt, {
        date: dt,
        open: Number(b.o ?? b.open ?? cl) || cl,
        high: Number(b.h ?? b.high ?? cl) || cl,
        low: Number(b.l ?? b.low ?? cl) || cl,
        close: cl,
        volume: Number(b.v ?? b.volume ?? 0) || 0,
        turnover: Number(b.t ?? b.turnover ?? 0) || (Number(b.v ?? 0) * cl),
      });
    }
    rawBarsBySym.set(sym, m);
  }

  for (const r of db.prepare(`
    SELECT UPPER(TRIM(symbol)) AS symbol, trade_date AS date,
           open_price AS open, high_price AS high, low_price AS low,
           close_price AS close, total_volume AS volume, total_turnover AS turnover
    FROM daily_stock_summary
    WHERE trade_date >= '2022-01-01' AND close_price > 0
      AND COALESCE(is_quarantined, 0) = 0
      AND COALESCE(calendar_status, 'NORMAL') != 'PARTIAL_SESSION'
  `).all()) {
    if (!isPureNepseEquity(r.symbol)) continue;
    if (!rawBarsBySym.has(r.symbol)) rawBarsBySym.set(r.symbol, new Map());
    rawBarsBySym.get(r.symbol).set(String(r.date).slice(0, 10), {
      date: String(r.date).slice(0, 10),
      open: Number(r.open) || Number(r.close),
      high: Number(r.high) || Number(r.close),
      low: Number(r.low) || Number(r.close),
      close: Number(r.close),
      volume: Number(r.volume) || 0,
      turnover: Number(r.turnover) || (Number(r.volume) * Number(r.close)),
    });
  }
  db.close();

  const brokerBySym = new Map();
  for (const f of fs.readdirSync(ALLTIME_DIR)) {
    if (!f.endsWith('.json') || f.startsWith('_')) continue;
    const sym = f.slice(0, -5).toUpperCase();
    if (!isPureNepseEquity(sym)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(ALLTIME_DIR, f), 'utf8'));
      const dr = parsed?.dailyRollup || parsed;
      if (dr && typeof dr === 'object') {
        const dates = Object.keys(dr).filter((d) => d >= '2022-01-01').sort();
        if (dates.length >= 25) brokerBySym.set(sym, { dr, dates });
      }
    } catch (_) {}
  }

  const equities = [];
  const allDatesSet = new Set();
  for (const [sym, barMap] of rawBarsBySym.entries()) {
    const broker = brokerBySym.get(sym);
    if (!broker) continue;
    const sorted = Array.from(barMap.values()).sort((a, b) => a.date.localeCompare(b.date));
    if (sorted.length < 80) continue;
    const acts = actionsMap[sym] || [];
    const adjusted = adjustPricesForCorporateActions(sorted, acts);
    const candles = adjusted.map((c, idx) => {
      const cl = Number(c.close);
      const op = Number(c.open) || cl;
      const hi = Math.max(Number(c.high) || cl, op, cl);
      const lo = Math.min(Number(c.low) || cl, op, cl);
      allDatesSet.add(c.date);
      return {
        date: c.date,
        open: op,
        high: hi,
        low: lo,
        close: cl,
        volume: Number(sorted[idx].volume) || 0,
        turnover: Number(sorted[idx].turnover) || 0,
      };
    });
    equities.push({ sym, candles, broker });
  }

  const marketDates = Array.from(allDatesSet).filter((d) => d >= START_DATE).sort();

  // Build synthetic equal-weight median-return market index (mirrors analyze_verdict_backtest.mjs)
  const allDatesFrom2022 = Array.from(allDatesSet).filter((d) => d >= '2022-01-01').sort();
  const idxMaps = equities.map((eq) => {
    const m = new Map();
    eq.candles.forEach((c, i) => m.set(c.date, i));
    return m;
  });
  const mktIdx = [];
  for (let dIdx = 0; dIdx < allDatesFrom2022.length; dIdx++) {
    const dt = allDatesFrom2022[dIdx];
    const rets = [];
    for (let eIdx = 0; eIdx < equities.length; eIdx++) {
      const i = idxMaps[eIdx].get(dt);
      if (i === undefined || i < 1) continue;
      const cs = equities[eIdx].candles;
      if (cs[i - 1].close > 0) {
        const r = cs[i].close / cs[i - 1].close - 1;
        if (Math.abs(r) <= 0.165) rets.push(r);
      }
    }
    const med = rets.length ? median(rets) : 0;
    const prev = dIdx === 0 ? 1000 : mktIdx[dIdx - 1];
    mktIdx.push(prev * (1 + med));
  }
  const mktEma50 = calculateEMA(mktIdx, 50);
  const bullByDate = new Map();
  allDatesFrom2022.forEach((dt, i) => {
    bullByDate.set(dt, mktEma50[i] !== null ? mktIdx[i] > mktEma50[i] : null);
  });

  console.log(`Loaded ${equities.length} pure liquid-candidate equities | ${marketDates.length} sessions (${marketDates[0]} to ${marketDates[marketDates.length - 1]}) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return { equities, nepseBullByDate: bullByDate, marketDates };
}

// ── Per-Equity Causal Feature Builder ────────────────────────────────────────
function computeBrokerWindow(dr, bDates, endIdx, win) {
  const agg = new Map();
  let start = Math.max(0, endIdx - win + 1);
  for (let k = start; k <= endIdx; k++) {
    const dayB = dr[bDates[k]];
    if (!dayB) continue;
    for (const [br, arr] of Object.entries(dayB)) {
      const bq = Number(arr[0]) || 0;
      const sq = Number(arr[1]) || 0;
      const prev = agg.get(br);
      if (prev) { prev.buy += bq; prev.sell += sq; }
      else agg.set(br, { buy: bq, sell: sq });
    }
  }
  let totB = 0, totS = 0, totCross = 0;
  const buyers = [];
  const sellers = [];
  for (const x of agg.values()) {
    totB += x.buy;
    totS += x.sell;
    totCross += Math.min(x.buy, x.sell);
    buyers.push(x);
    sellers.push(x);
  }
  if (totB <= 0 || totS <= 0) return null;
  buyers.sort((a, b) => (b.buy - b.sell) - (a.buy - a.sell));
  sellers.sort((a, b) => (b.sell - b.buy) - (a.sell - a.buy));
  const grossBuyers = [...buyers].sort((a, b) => b.buy - a.buy);
  const grossSellers = [...sellers].sort((a, b) => b.sell - a.sell);

  const top3GrossB = grossBuyers.slice(0, 3).reduce((s, x) => s + x.buy, 0);
  const top3GrossS = grossSellers.slice(0, 3).reduce((s, x) => s + x.sell, 0);
  const top5GrossB = grossBuyers.slice(0, 5).reduce((s, x) => s + x.buy, 0);
  const top3NetB = buyers.slice(0, 3).reduce((s, x) => s + Math.max(0, x.buy - x.sell), 0);
  const top3NetS = sellers.slice(0, 3).reduce((s, x) => s + Math.max(0, x.sell - x.buy), 0);
  const top5NetB = buyers.slice(0, 5).reduce((s, x) => s + (x.buy - x.sell), 0);

  return {
    bcr3Gross: (top3GrossB / totB) * 100,
    scr3Gross: (top3GrossS / totS) * 100,
    bcr5Gross: (top5GrossB / totB) * 100,
    bcr3Net: (top3NetB / totB) * 100,
    scr3Net: (top3NetS / totS) * 100,
    top5NetRatio: (top5NetB / totB) * 100,
    crossPct: (totCross / totB) * 100,
    totB,
  };
}

function buildEquitySignals(eq) {
  const cs = eq.candles;
  const n = cs.length;
  const closes = cs.map((c) => c.close);

  const ema20 = calculateEMA(closes, 20);
  const ema50 = calculateEMA(closes, 50);
  const rsi14 = calculateRSISeries(closes, 14);

  // Rolling 20-day avg turnover & volume
  const turn20 = new Array(n).fill(0);
  const vol20 = new Array(n).fill(0);
  const isUpCircuit = new Array(n).fill(false);
  const isDnCircuit = new Array(n).fill(false);

  let tSum = 0, vSum = 0;
  for (let i = 0; i < n; i++) {
    tSum += cs[i].turnover;
    vSum += cs[i].volume;
    if (i >= 20) {
      tSum -= cs[i - 20].turnover;
      vSum -= cs[i - 20].volume;
    }
    const denom = Math.min(20, i + 1);
    turn20[i] = tSum / denom;
    vol20[i] = vSum / denom;
    if (i >= 1 && cs[i - 1].close > 0) {
      const thr = circuitThr(cs[i].date);
      const ret = cs[i].close / cs[i - 1].close - 1;
      if (ret >= thr && cs[i].close >= cs[i].high * 0.999) isUpCircuit[i] = true;
      if (ret <= -thr && cs[i].close <= cs[i].low * 1.001) isDnCircuit[i] = true;
    }
  }

  // Build date -> broker index lookup (causal)
  const bDates = eq.broker.dates;
  const bIdxByCandle = new Array(n).fill(-1);
  let bp = 0;
  for (let i = 0; i < n; i++) {
    while (bp < bDates.length && bDates[bp] <= cs[i].date) bp++;
    bIdxByCandle[i] = bp - 1; // strictly <= cs[i].date
  }

  // Causal broker metrics cache
  const br5Cache = new Array(n).fill(null);
  const br1Cache = new Array(n).fill(null);
  const getBr5 = (i) => {
    if (br5Cache[i] !== null) return br5Cache[i];
    const bi = bIdxByCandle[i];
    if (bi < 0 || bDates[bi] !== cs[i].date) return null;
    const res = computeBrokerWindow(eq.broker.dr, bDates, bi, 5);
    br5Cache[i] = res;
    return res;
  };
  const getBr1 = (i) => {
    if (br1Cache[i] !== null) return br1Cache[i];
    const bi = bIdxByCandle[i];
    if (bi < 0 || bDates[bi] !== cs[i].date) return null;
    const res = computeBrokerWindow(eq.broker.dr, bDates, bi, 1);
    br1Cache[i] = res;
    return res;
  };

  // Track confirmed swing pivots, active FVGs, active Order Blocks strictly causally
  let lastSwingHigh = null; // { idx, price, broken }
  let prevSwingHigh = null;
  let lastSwingLow = null;  // { idx, price, broken, swept }
  let prevSwingLow = null;

  const activeBullFVGs = []; // { idx, low, high, isCircuit, touched }
  const activeBearFVGs = []; // { idx, low, high, isCircuit, filled }
  const fvgRecords = [];     // for Part 2 FVG fill-rate study
  const activeBullOBs = [];  // { idx, low, high, rvol, brOk, used }

  const signals = {
    baseTrend: [],
    baseBroker: [],
    bosRaw: [],
    bosBroker: [],
    bosDump: [],
    chochBull: [],
    chochBear: [],
    amdRaw: [],
    amdBroker: [],
    amdDump: [],
    fvgRetest: [],
    obRaw: [],
    obFiltered: [],
  };

  const bearishChochFlag = new Array(n).fill(false);
  const nearestOverheadFvg = new Array(n).fill(null); // price (bottom edge of nearest unfilled bearish FVG above close)

  const lastFired = {};
  const canFire = (key, i) => {
    if (lastFired[key] !== undefined && i - lastFired[key] < COOLDOWN_BARS) return false;
    lastFired[key] = i;
    return true;
  };

  for (let i = 30; i < n; i++) {
    const c = cs[i];
    const prev = cs[i - 1];
    const prev2 = cs[i - 2];

    // 1. Confirm pivot at p = i - PIVOT_R (strictly causal: uses [p-L .. p+R == i])
    const p = i - PIVOT_R;
    if (p >= PIVOT_L) {
      let isSH = true;
      let isSL = true;
      const ph = cs[p].high;
      const pl = cs[p].low;
      for (let k = p - PIVOT_L; k <= i; k++) {
        if (k === p) continue;
        if (k < p) {
          if (cs[k].high >= ph) isSH = false;
          if (cs[k].low <= pl) isSL = false;
        } else {
          if (cs[k].high > ph) isSH = false;
          if (cs[k].low < pl) isSL = false;
        }
        if (!isSH && !isSL) break;
      }
      if (isSH) {
        prevSwingHigh = lastSwingHigh;
        lastSwingHigh = { idx: p, price: ph, broken: false };
      }
      if (isSL) {
        prevSwingLow = lastSwingLow;
        lastSwingLow = { idx: p, price: pl, broken: false, swept: false };
      }
    }

    // 2. Detect new Daily FVGs at close of bar i (3-candle sequence i-2, i-1, i)
    const gThr = gapCircuitThr(c.date);
    const barMidRet = cs[i - 2].close > 0 ? Math.abs(prev.close / cs[i - 2].close - 1) : 0;
    const barCurRet = prev.close > 0 ? Math.abs(c.close / prev.close - 1) : 0;
    const isGapCircuit =
      barMidRet >= gThr || barCurRet >= gThr ||
      prev.high === prev.low || c.high === c.low;

    if (c.low > prev2.high && prev2.high > 0) {
      const gapPct = ((c.low - prev2.high) / prev2.high) * 100;
      if (gapPct >= 0.3) { // ignore tiny noise <0.3%
        activeBullFVGs.push({ idx: i, low: prev2.high, high: c.low, isCircuit: isGapCircuit, touched: false });
        if (c.date >= START_DATE && turn20[i] >= MIN_TURNOVER_20D && i + 60 < n) {
          fvgRecords.push({ sym: eq.sym, date: c.date, idx: i, dir: 'BULL', low: prev2.high, high: c.low, gapPct, isCircuit: isGapCircuit });
        }
      }
    } else if (c.high < prev2.low && c.high > 0) {
      const gapPct = ((prev2.low - c.high) / c.high) * 100;
      if (gapPct >= 0.3) {
        activeBearFVGs.push({ idx: i, low: c.high, high: prev2.low, isCircuit: isGapCircuit, filled: false });
        if (c.date >= START_DATE && turn20[i] >= MIN_TURNOVER_20D && i + 60 < n) {
          fvgRecords.push({ sym: eq.sym, date: c.date, idx: i, dir: 'BEAR', low: c.high, high: prev2.low, gapPct, isCircuit: isGapCircuit });
        }
      }
    }

    // Prune filled / old (>80 bars) bearish FVGs & find nearest unfilled overhead
    let nearestOH = null;
    for (let k = activeBearFVGs.length - 1; k >= 0; k--) {
      const g = activeBearFVGs[k];
      if (g.idx < i && c.high >= g.high) {
        activeBearFVGs.splice(k, 1); // completely filled
      } else if (i - g.idx > 80) {
        activeBearFVGs.splice(k, 1);
      } else if (g.low > c.close * 1.02) { // at least +2% above close to be a useful TP target
        if (nearestOH === null || g.low < nearestOH) nearestOH = g.low;
      }
    }
    nearestOverheadFvg[i] = nearestOH;

    // 3. Check BOS / CHoCH / Order Block creation / AMD Liquidity Sweep
    const inPeriod = c.date >= START_DATE && i >= 60 && turn20[i] >= MIN_TURNOVER_20D && c.volume > 0;
    const e20 = ema20[i];
    const e50 = ema50[i];
    const rsi = rsi14[i];
    const rvol = vol20[i] > 0 ? c.volume / vol20[i] : 1;

    // Bearish CHoCH (tracked for ALL dates so active trades can use it as trailing exit!)
    let bearChochNow = false;
    if (lastSwingLow && !lastSwingLow.broken && i > lastSwingLow.idx + PIVOT_R) {
      if (c.close < lastSwingLow.price && prev.close >= lastSwingLow.price) {
        lastSwingLow.broken = true;
        if (e50 !== null && prev.close >= e50 * 0.96) {
          bearChochNow = true;
          bearishChochFlag[i] = true;
        }
      }
    }

    // Bullish BOS / Bullish CHoCH
    let bosNow = false;
    let bullChochNow = false;
    if (lastSwingHigh && !lastSwingHigh.broken && i > lastSwingHigh.idx + PIVOT_R) {
      if (c.close > lastSwingHigh.price && prev.close <= lastSwingHigh.price) {
        lastSwingHigh.broken = true;
        const wasDowntrend = e50 !== null && prev.close < e50 && prevSwingHigh && lastSwingHigh.price < prevSwingHigh.price;
        if (wasDowntrend) {
          bullChochNow = true;
        } else {
          bosNow = true;
        }
        // Record Bullish Order Block: last bearish candle within last 10 bars before impulse
        let obIdx = -1;
        for (let k = i - 1; k >= Math.max(0, i - 10); k--) {
          if (cs[k].close < cs[k].open) { obIdx = k; break; }
        }
        if (obIdx >= 0) {
          const obBr = getBr5(i);
          const brOk = Boolean(obBr && obBr.bcr5Gross >= 45 && obBr.scr3Net < 35 && obBr.top5NetRatio > 0);
          activeBullOBs.push({
            idx: i,
            low: cs[obIdx].low,
            high: cs[obIdx].high,
            rvol,
            brOk,
            used: false,
          });
        }
      }
    }

    // Check active Bullish FVG retest (pullback touches zone & closes bullish/above bottom)
    let fvgRetestNow = false;
    for (let k = activeBullFVGs.length - 1; k >= 0; k--) {
      const g = activeBullFVGs[k];
      if (i - g.idx > 60) { activeBullFVGs.splice(k, 1); continue; }
      if (g.idx < i - 1 && c.close < g.low) { activeBullFVGs.splice(k, 1); continue; } // invalidated
      if (g.idx < i - 1 && !g.touched && c.low <= g.high && c.low >= g.low * 0.99 && c.close >= g.low) {
        g.touched = true;
        if (!g.isCircuit && c.close >= c.open) fvgRetestNow = true;
      }
    }

    // Check active Bullish OB retest
    let obRawNow = false;
    let obFiltNow = false;
    for (let k = activeBullOBs.length - 1; k >= 0; k--) {
      const ob = activeBullOBs[k];
      if (i - ob.idx > 50 || ob.used) { activeBullOBs.splice(k, 1); continue; }
      if (c.close < ob.low * 0.985) { activeBullOBs.splice(k, 1); continue; } // invalidated
      if (i > ob.idx + 1 && c.low <= ob.high && c.low >= ob.low * 0.985 && c.close >= ob.low && c.close >= c.open) {
        ob.used = true;
        obRawNow = true;
        if (ob.rvol >= 1.3 && ob.brOk) obFiltNow = true;
      }
    }

    // Check Bullish AMD Sweep (Wyckoff Spring / ICT Judas Swing proxy)
    let amdSweepNow = false;
    if (lastSwingLow && !lastSwingLow.broken && !lastSwingLow.swept && i > lastSwingLow.idx + PIVOT_R) {
      const range = c.high - c.low;
      const lowerWick = Math.min(c.open, c.close) - c.low;
      const closePos = range > 0 ? (c.close - c.low) / range : 0.5;
      if (c.low < lastSwingLow.price && c.close > lastSwingLow.price && range > 0 && (lowerWick / range >= 0.35 || closePos >= 0.55)) {
        lastSwingLow.swept = true;
        amdSweepNow = true;
      }
    }

    if (!inPeriod) continue;

    // 4. Evaluate broker metrics lazily only when a candidate signal triggers (fast!)
    // Baseline A is handled in main loop directly.
    if (e20 !== null && e50 !== null && rsi !== null && e20 > e50 && c.close > e20 && rsi >= 45 && rsi <= 70) {
      if (canFire('baseTrend', i)) signals.baseTrend.push(i);
    }

    if (bosNow) {
      const b5 = getBr5(i);
      if (canFire('bosRaw', i)) signals.bosRaw.push(i);
      if (b5 && b5.bcr5Gross >= 45 && b5.scr3Net < 35 && b5.top5NetRatio > 0) {
        if (canFire('bosBroker', i)) signals.bosBroker.push(i);
      } else if (b5 && b5.scr3Net >= 35) {
        if (canFire('bosDump', i)) signals.bosDump.push(i);
      }
    }

    if (bullChochNow && canFire('chochBull', i)) signals.chochBull.push(i);
    if (bearChochNow && canFire('chochBear', i)) signals.chochBear.push(i);

    if (amdSweepNow) {
      const b5 = getBr5(i);
      const b1 = getBr1(i);
      if (canFire('amdRaw', i)) signals.amdRaw.push(i);
      const brAccum = b5 && b5.bcr5Gross >= 42 && b5.scr3Net < 35 && b5.top5NetRatio > 0;
      const daySupport = b1 && b1.top5NetRatio > 0 && b1.scr3Net < 35;
      if (brAccum || (b5 && b5.top5NetRatio > 5 && daySupport)) {
        if (canFire('amdBroker', i)) signals.amdBroker.push(i);
      } else if (b5 && b5.scr3Net >= 35) {
        if (canFire('amdDump', i)) signals.amdDump.push(i);
      }
    }

    if (fvgRetestNow && canFire('fvgRetest', i)) signals.fvgRetest.push(i);
    if (obRawNow && canFire('obRaw', i)) signals.obRaw.push(i);
    if (obFiltNow && canFire('obFiltered', i)) signals.obFiltered.push(i);

    // Baseline C: Pure Broker Smart Money Accumulation (matches signalArbitrationEngine.js spirit)
    // Sample every 5 bars max to avoid flooding
    if (lastFired['baseBroker'] === undefined || i - lastFired['baseBroker'] >= COOLDOWN_BARS) {
      const b5 = getBr5(i);
      if (b5 && b5.bcr3Gross >= 48 && b5.scr3Net < 30 && b5.top5NetRatio > 5 && b5.crossPct <= 35 && !isUpCircuit[i]) {
        lastFired['baseBroker'] = i;
        signals.baseBroker.push(i);
      }
    }
  }

  return { signals, fvgRecords, bearishChochFlag, nearestOverheadFvg, isUpCircuit, isDnCircuit, turn20 };
}

// ── Entry Guard & Fixed-Horizon Evaluator ────────────────────────────────────
function getValidEntryIdx(cs, isUpCircuit, sigIdx) {
  const ei = sigIdx + 1;
  if (ei >= cs.length) return -1;
  const open = cs[ei].open;
  const prevClose = cs[sigIdx].close;
  if (!open || open <= 0 || cs[ei].volume <= 0) return -1;
  const thr = circuitThr(cs[ei].date);
  if (prevClose > 0 && open >= prevClose * (1 + thr)) return -1; // upper circuit locked open
  if (isUpCircuit[ei] && cs[ei].low >= cs[ei].high * 0.999) return -1; // locked all day
  return ei;
}

function summarizeReturns(label, rets) {
  if (!rets.length) return { label, n: 0, winRate: 0, avg: 0, med: 0, pf: 0, sharpe: 0 };
  const wins = rets.filter((r) => r > 0);
  const losses = rets.filter((r) => r <= 0);
  const sumW = wins.reduce((a, b) => a + b, 0);
  const sumL = Math.abs(losses.reduce((a, b) => a + b, 0));
  const avg = mean(rets);
  const sd = std(rets);
  return {
    label,
    n: rets.length,
    winRate: (wins.length / rets.length) * 100,
    avg,
    med: median(rets),
    pf: sumL > 0 ? sumW / sumL : (sumW > 0 ? 99 : 0),
    avgWin: wins.length ? mean(wins) : 0,
    avgLoss: losses.length ? mean(losses) : 0,
    maxLoss: losses.length ? Math.min(...losses) : 0,
    sharpe: sd > 0 ? ((avg - (RISK_FREE_RATE * 100) / (252 / 20)) / sd) * Math.sqrt(252 / 20) : 0,
  };
}

// ── Trade-Level Simulator (T+2 Lock + Circuit Guard + Optional Exits) ────────
function simulateTrade(eq, feats, sigIdx, opts = {}) {
  const {
    slPct = 8,
    tpPct = 20,
    maxHold = 20,
    useChochExit = false,
    useOverheadFvgTp = false,
  } = opts;
  const cs = eq.candles;
  const ei = getValidEntryIdx(cs, feats.isUpCircuit, sigIdx);
  if (ei < 0) return null;

  const entryPrice = cs[ei].open;
  const slPrice = entryPrice * (1 - slPct / 100);
  let tpPrice = entryPrice * (1 + tpPct / 100);

  if (useOverheadFvgTp) {
    const ohFvg = feats.nearestOverheadFvg[sigIdx];
    if (ohFvg && ohFvg > entryPrice * 1.04 && ohFvg < tpPrice) {
      tpPrice = ohFvg;
    }
  }

  let exitIdx = -1;
  let exitPrice = null;
  let exitReason = 'TIME';
  const minExitIdx = ei + 2; // NEPSE T+2 settlement lock: cannot sell before Demat credit
  const endIdx = Math.min(cs.length - 1, ei + maxHold);

  for (let i = minExitIdx; i <= endIdx; i++) {
    const bar = cs[i];
    const lockedDown = feats.isDnCircuit[i] && bar.high <= bar.low * 1.001;
    if (lockedDown || bar.volume <= 0) continue; // cannot fill exit on lower circuit lock

    // Check gap-down / intraday SL
    if (bar.low <= slPrice) {
      exitIdx = i;
      exitPrice = Math.min(slPrice, bar.open > 0 ? bar.open : slPrice);
      exitReason = 'SL';
      break;
    }
    // Check TP (normal or overhead FVG)
    if (bar.high >= tpPrice) {
      exitIdx = i;
      exitPrice = Math.max(tpPrice, bar.open > tpPrice ? bar.open : tpPrice);
      exitReason = useOverheadFvgTp && tpPrice < entryPrice * (1 + tpPct / 100) ? 'FVG_TP' : 'TP';
      break;
    }
    // Check Bearish CHoCH trailing exit (close of bar i -> exit next tradeable open)
    if (useChochExit && feats.bearishChochFlag[i] && i + 1 < cs.length) {
      for (let nx = i + 1; nx < cs.length; nx++) {
        if (!(feats.isDnCircuit[nx] && cs[nx].high <= cs[nx].low * 1.001) && cs[nx].volume > 0) {
          exitIdx = nx;
          exitPrice = cs[nx].open;
          exitReason = 'CHOCH_EXIT';
          break;
        }
      }
      if (exitIdx >= 0) break;
    }
  }

  if (exitIdx < 0) {
    // Exit at endIdx close (or next tradeable day if lower-circuit locked)
    for (let i = endIdx; i < cs.length; i++) {
      if (!(feats.isDnCircuit[i] && cs[i].high <= cs[i].low * 1.001) && cs[i].volume > 0) {
        exitIdx = i;
        exitPrice = cs[i].close;
        exitReason = 'TIME';
        break;
      }
    }
  }
  if (exitIdx < 0 || !exitPrice) return null;

  const res = calcNetReturn(entryPrice, exitPrice, NOTIONAL);
  if (!res) return null;
  return {
    sym: eq.sym,
    sigDate: cs[sigIdx].date,
    entryDate: cs[ei].date,
    exitDate: cs[exitIdx].date,
    holdDays: exitIdx - ei,
    exitReason,
    ...res,
  };
}

function summarizeTrades(label, trades) {
  if (!trades.length) return { label, n: 0, winRate: 0, avgNet: 0, medNet: 0, pf: 0, avgWin: 0, avgLoss: 0, maxLoss: 0, avgHold: 0, tradeSharpe: 0 };
  const rets = trades.map((t) => t.netPct);
  const wins = rets.filter((r) => r > 0);
  const losses = rets.filter((r) => r <= 0);
  const sumW = wins.reduce((a, b) => a + b, 0);
  const sumL = Math.abs(losses.reduce((a, b) => a + b, 0));
  const avgHold = Math.max(1, mean(trades.map((t) => t.holdDays)));
  const avg = mean(rets);
  const sd = std(rets);
  const rfPerTrade = (RISK_FREE_RATE * 100) / (252 / avgHold);
  const tradeSharpe = sd > 0 ? ((avg - rfPerTrade) / sd) * Math.sqrt(252 / avgHold) : 0;
  return {
    label,
    n: trades.length,
    winRate: (wins.length / trades.length) * 100,
    avgNet: avg,
    medNet: median(rets),
    pf: sumL > 0 ? sumW / sumL : (sumW > 0 ? 99 : 0),
    avgWin: wins.length ? mean(wins) : 0,
    avgLoss: losses.length ? mean(losses) : 0,
    maxLoss: losses.length ? Math.min(...losses) : 0,
    avgHold,
    tradeSharpe,
  };
}

function simulatePortfolio(label, trades, marketDates, startDate = START_DATE) {
  const dates = marketDates.filter((d) => d >= startDate);
  if (!dates.length || !trades.length) {
    return { label, startDate, taken: 0, totalRetPct: 0, maxDDPct: 0, portSharpe: 0 };
  }
  const filtered = trades
    .filter((t) => t.entryDate >= startDate)
    .sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.sym.localeCompare(b.sym));

  const byEntry = new Map();
  for (const t of filtered) {
    if (!byEntry.has(t.entryDate)) byEntry.set(t.entryDate, []);
    byEntry.get(t.entryDate).push(t);
  }

  let cash = PORT_INIT_CAPITAL;
  const openPos = []; // { exitDate, sym, alloc, netPct }
  let taken = 0;
  const dailyEquities = [];
  let peak = PORT_INIT_CAPITAL;
  let maxDD = 0;

  for (const d of dates) {
    // 1. Close positions exiting today
    for (let k = openPos.length - 1; k >= 0; k--) {
      if (openPos[k].exitDate <= d) {
        const p = openPos[k];
        cash += p.alloc * (1 + p.netPct / 100);
        openPos.splice(k, 1);
      }
    }
    // 2. Enter new positions if slots available
    const cands = byEntry.get(d) || [];
    for (const t of cands) {
      if (openPos.length >= PORT_SLOTS) break;
      if (openPos.some((p) => p.sym === t.sym)) continue;
      const alloc = Math.min(cash, PORT_INIT_CAPITAL / PORT_SLOTS);
      if (alloc < 25_000) break;
      cash -= alloc;
      openPos.push({ exitDate: t.exitDate, sym: t.sym, alloc, netPct: t.netPct });
      taken++;
    }
    // 3. Mark equity (realized cash + allocated cost basis for conservative flat MTM)
    // Spread expected trade pnl linearly? Keep strictly cash + principal (realized curve) OR linear accrue:
    const eq = cash + openPos.reduce((s, p) => s + p.alloc, 0);
    dailyEquities.push(eq);
    if (eq > peak) peak = eq;
    const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
    if (dd > maxDD) maxDD = dd;
  }
  // Realize any remaining open trades at end
  for (const p of openPos) cash += p.alloc * (1 + p.netPct / 100);
  const finalEq = cash;
  dailyEquities[dailyEquities.length - 1] = finalEq;

  const dailyRets = [];
  for (let i = 1; i < dailyEquities.length; i++) {
    dailyRets.push(dailyEquities[i - 1] > 0 ? (dailyEquities[i] / dailyEquities[i - 1] - 1) : 0);
  }
  const avgD = mean(dailyRets);
  const sdD = std(dailyRets);
  const portSharpe = sdD > 0 ? ((avgD - RISK_FREE_RATE / 252) / sdD) * Math.sqrt(252) : 0;

  return {
    label,
    startDate,
    taken,
    finalEq: Math.round(finalEq),
    totalRetPct: ((finalEq / PORT_INIT_CAPITAL) - 1) * 100,
    maxDDPct: maxDD,
    portSharpe,
  };
}

// ── Main Execution ───────────────────────────────────────────────────────────
function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { equities, nepseBullByDate, marketDates } = loadDataset();

  const allFeats = new Map();
  const fvgAll = [];

  for (const eq of equities) {
    const f = buildEquitySignals(eq);
    allFeats.set(eq.sym, f);
    for (const r of f.fvgRecords) {
      const cs = eq.candles;
      const fill = (horizon) => {
        const end = Math.min(cs.length - 1, r.idx + horizon);
        for (let k = r.idx + 1; k <= end; k++) {
          if (r.dir === 'BULL' && cs[k].low <= r.high) return { touched: true, fullFill: cs[k].low <= r.low, bars: k - r.idx };
          if (r.dir === 'BEAR' && cs[k].high >= r.low) return { touched: true, fullFill: cs[k].high >= r.high, bars: k - r.idx };
        }
        return { touched: false, fullFill: false, bars: null };
      };
      const f20 = fill(20);
      const f40 = fill(40);
      const f60 = fill(60);
      fvgAll.push({
        sym: r.sym, date: r.date, dir: r.dir, isCircuit: r.isCircuit, gapPct: r.gapPct,
        t20: f20.touched, ff20: f20.fullFill,
        t40: f40.touched, ff40: f40.fullFill,
        t60: f60.touched, ff60: f60.fullFill,
      });
    }
  }

  // ── Part 1: Fixed-Horizon Event Study (10d / 20d / 40d) ────────────────────
  const signalDefs = [
    ['baseAll', 'Baseline A: All Liquid Stocks (5d sample)'],
    ['baseTrend', 'Baseline B: EMA20>EMA50 + RSI(45-70)'],
    ['baseBroker', 'Baseline C: Broker Accum (BCR3>=48, SCR3<30)'],
    ['bosRaw', 'SMC: Raw Bullish BOS'],
    ['bosBroker', 'SMC: Bullish BOS + Broker Accum'],
    ['bosDump', 'Control: Bullish BOS + Broker Dump'],
    ['chochBull', 'SMC: Counter-Trend Bullish CHoCH (<EMA50)'],
    ['chochBear', 'Warning: Bearish CHoCH (Exit Signal)'],
    ['amdRaw', 'SMC: Raw Bullish AMD Sweep (Spring)'],
    ['amdBroker', 'SMC: Bullish AMD Sweep + Broker Flow'],
    ['amdDump', 'Control: Bullish AMD Sweep + Broker Dump'],
    ['fvgRetest', 'SMC: Bullish FVG Pullback Retest'],
    ['obRaw', 'SMC: Raw Bullish Order Block Retest'],
    ['obFiltered', 'SMC: Vol+Broker Filtered OB Retest'],
  ];

  const eventRows = [];
  for (const [key, label] of signalDefs) {
    const r10 = [], r20 = [], r40 = [], r20Oos = [], r20Bull = [], r20Bear = [];
    for (const eq of equities) {
      const f = allFeats.get(eq.sym);
      const cs = eq.candles;
      let idxs;
      if (key === 'baseAll') {
        idxs = [];
        for (let i = 60; i < cs.length; i += 5) {
          if (cs[i].date >= START_DATE && f.turn20[i] >= MIN_TURNOVER_20D && cs[i].volume > 0) idxs.push(i);
        }
      } else {
        idxs = f.signals[key] || [];
      }
      for (const si of idxs) {
        const ei = getValidEntryIdx(cs, f.isUpCircuit, si);
        if (ei < 0) continue;
        const entry = cs[ei].open;
        const dt = cs[si].date;
        const bull = nepseBullByDate.get(dt);
        if (ei + 10 < cs.length) {
          const x = calcNetReturn(entry, cs[ei + 10].close);
          if (x) r10.push(x.netPct);
        }
        if (ei + 20 < cs.length) {
          const x = calcNetReturn(entry, cs[ei + 20].close);
          if (x) {
            r20.push(x.netPct);
            if (dt >= OOS_SPLIT_DATE) r20Oos.push(x.netPct);
            if (bull === true) r20Bull.push(x.netPct);
            if (bull === false) r20Bear.push(x.netPct);
          }
        }
        if (ei + 40 < cs.length) {
          const x = calcNetReturn(entry, cs[ei + 40].close);
          if (x) r40.push(x.netPct);
        }
      }
    }
    const s10 = summarizeReturns(label, r10);
    const s20 = summarizeReturns(label, r20);
    const s40 = summarizeReturns(label, r40);
    const sOos = summarizeReturns(label, r20Oos);
    const sBull = summarizeReturns(label, r20Bull);
    const sBear = summarizeReturns(label, r20Bear);
    eventRows.push({
      signal: label,
      n_20d: s20.n,
      wr_20d: +s20.winRate.toFixed(2),
      avg_10d: +s10.avg.toFixed(2),
      avg_20d: +s20.avg.toFixed(2),
      avg_40d: +s40.avg.toFixed(2),
      med_20d: +s20.med.toFixed(2),
      pf_20d: +s20.pf.toFixed(2),
      sharpe_20d: +s20.sharpe.toFixed(2),
      n_oos: sOos.n,
      avg_oos_20d: +sOos.avg.toFixed(2),
      wr_oos_20d: +sOos.winRate.toFixed(2),
      avg_bull_20d: +sBull.avg.toFixed(2),
      avg_bear_20d: +sBear.avg.toFixed(2),
    });
  }

  // ── Part 2: FVG Fill-Rate Study ────────────────────────────────────────────
  const fvgGroups = [
    ['BULL_NORMAL', 'Bullish FVG — Normal', (r) => r.dir === 'BULL' && !r.isCircuit],
    ['BULL_CIRCUIT', 'Bullish FVG — Circuit/Big Gap', (r) => r.dir === 'BULL' && r.isCircuit],
    ['BEAR_NORMAL', 'Bearish FVG — Normal', (r) => r.dir === 'BEAR' && !r.isCircuit],
    ['BEAR_CIRCUIT', 'Bearish FVG — Circuit/Big Gap', (r) => r.dir === 'BEAR' && r.isCircuit],
  ];
  const fvgRows = fvgGroups.map(([id, label, pred]) => {
    const arr = fvgAll.filter(pred);
    const n = arr.length;
    const pct = (fn) => n ? +((arr.filter(fn).length / n) * 100).toFixed(2) : 0;
    return {
      group: label,
      n,
      avg_gap_pct: n ? +mean(arr.map((x) => x.gapPct)).toFixed(2) : 0,
      touch_20d_pct: pct((x) => x.t20),
      full_fill_20d_pct: pct((x) => x.ff20),
      touch_40d_pct: pct((x) => x.t40),
      full_fill_40d_pct: pct((x) => x.ff40),
      touch_60d_pct: pct((x) => x.t60),
      full_fill_60d_pct: pct((x) => x.ff60),
    };
  });

  // ── Part 3: Trade-Level & Portfolio Simulation ─────────────────────────────
  const stratDefs = [
    { key: 'baseTrend', label: 'Base: EMA+RSI Trend (8/20/20d)', opts: { slPct: 8, tpPct: 20, maxHold: 20 } },
    { key: 'baseBroker', label: 'Base: Broker Accum (8/20/20d)', opts: { slPct: 8, tpPct: 20, maxHold: 20 } },
    { key: 'bosRaw', label: 'SMC: Raw BOS (8/20/20d)', opts: { slPct: 8, tpPct: 20, maxHold: 20 } },
    { key: 'bosBroker', label: 'SMC: BOS + Broker (8/20/20d)', opts: { slPct: 8, tpPct: 20, maxHold: 20 } },
    { key: 'bosBroker', label: 'SMC: BOS + Broker + CHoCH Exit', opts: { slPct: 8, tpPct: 20, maxHold: 20, useChochExit: true } },
    { key: 'bosBroker', label: 'SMC: BOS + Broker + FVG TP', opts: { slPct: 8, tpPct: 20, maxHold: 20, useOverheadFvgTp: true } },
    { key: 'amdRaw', label: 'SMC: Raw Bullish AMD (8/20/20d)', opts: { slPct: 8, tpPct: 20, maxHold: 20 } },
    { key: 'amdBroker', label: 'SMC: AMD + Broker Flow (8/20/20d)', opts: { slPct: 8, tpPct: 20, maxHold: 20 } },
    { key: 'amdDump', label: 'Control: AMD + Broker Dump', opts: { slPct: 8, tpPct: 20, maxHold: 20 } },
    { key: 'fvgRetest', label: 'SMC: Bullish FVG Retest (8/20/20d)', opts: { slPct: 8, tpPct: 20, maxHold: 20 } },
    { key: 'obRaw', label: 'SMC: Raw Bullish OB (8/20/20d)', opts: { slPct: 8, tpPct: 20, maxHold: 20 } },
    { key: 'obFiltered', label: 'SMC: Vol+Broker OB (8/20/20d)', opts: { slPct: 8, tpPct: 20, maxHold: 20 } },
  ];

  const tradeRows = [];
  const portRows = [];
  for (const s of stratDefs) {
    const trades = [];
    for (const eq of equities) {
      const f = allFeats.get(eq.sym);
      const idxs = f.signals[s.key] || [];
      for (const si of idxs) {
        const t = simulateTrade(eq, f, si, s.opts);
        if (t) trades.push(t);
      }
    }
    const full = summarizeTrades(s.label, trades);
    const oos = summarizeTrades(s.label, trades.filter((t) => t.sigDate >= OOS_SPLIT_DATE));
    const exitCounts = trades.reduce((m, t) => { m[t.exitReason] = (m[t.exitReason] || 0) + 1; return m; }, {});
    tradeRows.push({
      strategy: s.label,
      n: full.n,
      wr: +full.winRate.toFixed(2),
      avg_net: +full.avgNet.toFixed(2),
      med_net: +full.medNet.toFixed(2),
      pf: +full.pf.toFixed(2),
      avg_win: +full.avgWin.toFixed(2),
      avg_loss: +full.avgLoss.toFixed(2),
      max_loss: +full.maxLoss.toFixed(2),
      avg_hold: +full.avgHold.toFixed(1),
      trade_sharpe: +full.tradeSharpe.toFixed(2),
      n_oos: oos.n,
      wr_oos: +oos.winRate.toFixed(2),
      avg_oos: +oos.avgNet.toFixed(2),
      pf_oos: +oos.pf.toFixed(2),
      sharpe_oos: +oos.tradeSharpe.toFixed(2),
      exits: Object.entries(exitCounts).map(([k, v]) => `${k}:${v}`).join(' '),
    });

    const pFull = simulatePortfolio(s.label, trades, marketDates, START_DATE);
    const pOos = simulatePortfolio(s.label, trades, marketDates, OOS_SPLIT_DATE);
    portRows.push({
      strategy: s.label,
      full_taken: pFull.taken,
      full_ret_pct: +pFull.totalRetPct.toFixed(2),
      full_max_dd_pct: +pFull.maxDDPct.toFixed(2),
      full_sharpe: +pFull.portSharpe.toFixed(2),
      oos_taken: pOos.taken,
      oos_ret_pct: +pOos.totalRetPct.toFixed(2),
      oos_max_dd_pct: +pOos.maxDDPct.toFixed(2),
      oos_sharpe: +pOos.portSharpe.toFixed(2),
    });
  }

  // Write CSVs
  fs.writeFileSync(path.join(OUT_DIR, 'event_study_summary.csv'), toCsv(eventRows, Object.keys(eventRows[0])));
  fs.writeFileSync(path.join(OUT_DIR, 'fvg_fill_study.csv'), toCsv(fvgRows, Object.keys(fvgRows[0])));
  fs.writeFileSync(path.join(OUT_DIR, 'trade_sim_summary.csv'), toCsv(tradeRows, Object.keys(tradeRows[0])));
  fs.writeFileSync(path.join(OUT_DIR, 'portfolio_sim_summary.csv'), toCsv(portRows, Object.keys(portRows[0])));

  // Write Markdown Report
  const md = [
    '# SMC / ICT Concepts Deterministic Backtest — Drabyashree NEPSE',
    '',
    `- **Period:** \`${START_DATE}\` to \`${marketDates[marketDates.length - 1]}\` (${marketDates.length} trading sessions)`,
    `- **Blind OOS Split:** \`${OOS_SPLIT_DATE}\` onwards`,
    `- **Universe:** ${equities.length} pure NEPSE equities with avg 20d turnover ≥ NPR 15 Lakhs`,
    `- **Execution:** Strictly causal pivots (\`L=${PIVOT_L}, R=${PIVOT_R}\`), \`T+1 Open\` fill (+0.15% slippage each leg), circuit-lock entry & exit guards (±10% pre-2026-04-01, ±15% post-2026-04-01), **T+2 settlement exit lock**, 5-tier SEBON brokerage + 0.015% SEBON fee + Rs. 25 DP charge + 7.5% short-term CGT`,
    `- **Portfolio Sim:** 10 equal-weight slots, Rs. 20,00,000 starting capital, risk-free rate 6.5%`,
    '',
    '## 1. Fixed-Horizon Event Study (Net % Returns After All Fees & CGT)',
    '',
    '| Signal | N (20d) | Win% | Avg 10d | Avg 20d | Avg 40d | Med 20d | PF | Sharpe | OOS N | OOS 20d% | Bull 20d% | Bear 20d% |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...eventRows.map((r) => `| ${r.signal} | ${r.n_20d} | ${fmt(r.wr_20d, 1)}% | ${fmt(r.avg_10d)}% | ${fmt(r.avg_20d)}% | ${fmt(r.avg_40d)}% | ${fmt(r.med_20d)}% | ${fmt(r.pf_20d)} | ${fmt(r.sharpe_20d)} | ${r.n_oos} | ${fmt(r.avg_oos_20d)}% | ${fmt(r.avg_bull_20d)}% | ${fmt(r.avg_bear_20d)}% |`),
    '',
    '## 2. Daily Fair Value Gap (FVG) Fill-Rate Study',
    '',
    '| Group | Count | Avg Gap% | Touch 20d% | Full Fill 20d% | Touch 40d% | Full Fill 40d% | Touch 60d% | Full Fill 60d% |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...fvgRows.map((r) => `| ${r.group} | ${r.n} | ${fmt(r.avg_gap_pct)}% | ${fmt(r.touch_20d_pct, 1)}% | ${fmt(r.full_fill_20d_pct, 1)}% | ${fmt(r.touch_40d_pct, 1)}% | ${fmt(r.full_fill_40d_pct, 1)}% | ${fmt(r.touch_60d_pct, 1)}% | ${fmt(r.full_fill_60d_pct, 1)}% |`),
    '',
    '## 3. Trade-Level Simulation (8% SL / 20% TP / 20d Max Hold, T+2 Locked)',
    '',
    '| Strategy | N | Win% | Avg Net% | Med% | PF | Avg Win% | Avg Loss% | Max Loss% | Avg Hold | Trade Sharpe | OOS N | OOS Avg% | OOS PF | OOS Sharpe | Exits |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|',
    ...tradeRows.map((r) => `| ${r.strategy} | ${r.n} | ${fmt(r.wr, 1)}% | ${fmt(r.avg_net)}% | ${fmt(r.med_net)}% | ${fmt(r.pf)} | ${fmt(r.avg_win)}% | ${fmt(r.avg_loss)}% | ${fmt(r.max_loss)}% | ${fmt(r.avg_hold, 1)} | ${fmt(r.trade_sharpe)} | ${r.n_oos} | ${fmt(r.avg_oos)}% | ${fmt(r.pf_oos)} | ${fmt(r.sharpe_oos)} | \`${r.exits}\` |`),
    '',
    '## 4. 10-Slot Equal-Weight Portfolio Simulation (Realized Equity Curve)',
    '',
    '| Strategy | Full Trades | Full Ret% | Full MaxDD% | Full Sharpe | OOS Trades | OOS Ret% | OOS MaxDD% | OOS Sharpe |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...portRows.map((r) => `| ${r.strategy} | ${r.full_taken} | ${fmt(r.full_ret_pct)}% | ${fmt(r.full_max_dd_pct)}% | ${fmt(r.full_sharpe)} | ${r.oos_taken} | ${fmt(r.oos_ret_pct)}% | ${fmt(r.oos_max_dd_pct)}% | ${fmt(r.oos_sharpe)} |`),
    '',
  ].join('\n');

  fs.writeFileSync(REPORT_PATH, md);
  console.log(`\nSaved report to ${REPORT_PATH}`);
  console.log('\n=== EVENT STUDY (20d NET %) ===');
  console.table(eventRows.map((r) => ({ Signal: r.signal, N: r.n_20d, 'WR%': r.wr_20d, '10d%': r.avg_10d, '20d%': r.avg_20d, '40d%': r.avg_40d, PF: r.pf_20d, Shrp: r.sharpe_20d, 'OOS20%': r.avg_oos_20d, 'Bull%': r.avg_bull_20d, 'Bear%': r.avg_bear_20d })));
  console.log('\n=== FVG FILL STUDY ===');
  console.table(fvgRows);
  console.log('\n=== TRADE SIMULATION (8% SL / 20% TP / 20d, T+2 LOCK) ===');
  console.table(tradeRows.map((r) => ({ Strategy: r.strategy, N: r.n, 'WR%': r.wr, 'Avg%': r.avg_net, PF: r.pf, Shrp: r.trade_sharpe, 'OOS_N': r.n_oos, 'OOS%': r.avg_oos, 'OOS_PF': r.pf_oos, 'OOS_Shrp': r.sharpe_oos })));
  console.log('\n=== PORTFOLIO SIMULATION (10 SLOTS, Rs 20L) ===');
  console.table(portRows);
}

main();
