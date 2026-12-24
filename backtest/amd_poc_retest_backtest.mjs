#!/usr/bin/env node
/**
 * Deterministic Backtest: Facebook Reel Strategy
 * "Accumulation -> Manipulation -> Fixed Range Volume Profile POC Retest"
 * (Source: Arthur Feyman Reel - https://www.facebook.com/share/r/1BFxwkxPxR/)
 * ─────────────────────────────────────────────────────────────────────────────
 * Strictly causal (ZERO look-ahead bias) backtest across 6+ years of NEPSE
 * corporate-action-adjusted daily OHLCV + 3+ years of broker floorsheet data.
 *
 * Tests BOTH:
 *   1. Ideal Pattern Edge (Limit fill near POC / Next Open, 0% fees, no T+2 lock)
 *      -> Tests whether the chart pattern itself has genuine edge (vs 90% claim)
 *   2. Realistic NEPSE Execution (T+1 Open + 0.15% slippage, SEBON brokerage,
 *      0.015% SEBON fee, Rs.25 DP fee, 7.5% CGT, T+2 lock, circuit guards)
 *   3. Exact Video Rules (SL below manip low, TP = nearest swing high or 2.6 R:R)
 *      vs 1.5R / 2.0R / Fixed 8% SL / 20% TP / 20d Max Hold
 *   4. Confluence Filters: Bullish retest candle, Trend (>EMA50), Bull Regime,
 *      Broker Accumulation (BCR5>=42, SCR3<35, top5NetRatio>0)
 *   5. Bearish Setup (Upward manipulation -> Break below POC -> POC retest):
 *      measured as theoretical short winrate AND NEPSE exit/avoid warning.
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const DB_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'drabyashree_ledger.db');
const HIST_GZ_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'nepse-6year-market-history.json.gz');
const DIVS_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'nepse_all_dividends.json');
const ALLTIME_DIR = path.join(ROOT_DIR, 'proxy', 'data', 'broker_alltime');
const OUT_DIR = path.join(ROOT_DIR, 'backtest', 'results_amd_poc');
const REPORT_PATH = path.join(ROOT_DIR, 'backtest', 'AMD_POC_RETEST_BACKTEST_REPORT.md');

// ── Config ───────────────────────────────────────────────────────────────────
const FULL_START_DATE = '2020-06-01';  // 6+ years of NEPSE data (bull + bear + chop)
const BROKER_START_DATE = '2023-01-01';
const OOS_SPLIT_DATE = '2024-10-01';
const MIN_TURNOVER_20D = 1_500_000;    // NPR 15 Lakhs avg daily turnover
const NOTIONAL = 200_000;
const SLIPPAGE = 0.0015;               // 0.15% per leg
const SHORT_TERM_CGT = 0.075;          // 7.5% short-term CGT
const RISK_FREE_RATE = 0.065;
const PIVOT_L = 5;
const PIVOT_R = 3;
const COOLDOWN_BARS = 5;
const PORT_SLOTS = 10;
const PORT_INIT_CAPITAL = 2_000_000;
const FRVP_BINS = 24;                  // Standard TradingView Fixed Range Volume Profile bins

// ── Helpers ──────────────────────────────────────────────────────────────────
function circuitThr(date) {
  return date >= '2026-04-01' ? 0.140 : 0.092;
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
    grossPct: ((rawExit - rawEntry) / rawEntry) * 100,
    netPnl,
    buyCost,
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
function fmt(v, d = 2) {
  return Number.isFinite(v) ? v.toFixed(d) : 'N/A';
}
function toCsv(rows, headers) {
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n');
}

// ── Fixed Range Volume Profile (FRVP) POC Calculator ─────────────────────────
function calcFixedRangePOC(cs, startIdx, endIdx, numBins = FRVP_BINS) {
  let boxLow = Infinity;
  let boxHigh = -Infinity;
  let totalVol = 0;
  let zeroBars = 0;
  for (let k = startIdx; k <= endIdx; k++) {
    if (cs[k].low < boxLow) boxLow = cs[k].low;
    if (cs[k].high > boxHigh) boxHigh = cs[k].high;
    totalVol += cs[k].volume;
    if (cs[k].volume <= 0) zeroBars++;
  }
  const range = boxHigh - boxLow;
  if (range <= 0 || boxLow <= 0 || totalVol <= 0) return null;
  if (zeroBars > (endIdx - startIdx + 1) * 0.2) return null;

  const binSize = range / numBins;
  const bins = new Float64Array(numBins);

  for (let k = startIdx; k <= endIdx; k++) {
    const b = cs[k];
    if (b.volume <= 0) continue;
    const barRange = b.high - b.low;
    if (barRange <= 1e-9) {
      const idx = Math.min(numBins - 1, Math.max(0, Math.floor((b.close - boxLow) / binSize)));
      bins[idx] += b.volume;
    } else {
      const firstBin = Math.max(0, Math.floor((b.low - boxLow) / binSize));
      const lastBin = Math.min(numBins - 1, Math.floor((b.high - boxLow) / binSize));
      for (let bi = firstBin; bi <= lastBin; bi++) {
        const bLo = boxLow + bi * binSize;
        const bHi = bLo + binSize;
        const overlap = Math.max(0, Math.min(b.high, bHi) - Math.max(b.low, bLo));
        bins[bi] += b.volume * (overlap / barRange);
      }
    }
  }

  let maxIdx = 0;
  let maxVol = -1;
  for (let bi = 0; bi < numBins; bi++) {
    if (bins[bi] > maxVol) {
      maxVol = bins[bi];
      maxIdx = bi;
    }
  }

  const poc = boxLow + (maxIdx + 0.5) * binSize;
  const pocRelPos = (poc - boxLow) / range;
  return {
    boxLow,
    boxHigh,
    range,
    rangePct: (range / boxLow) * 100,
    poc,
    pocRelPos,
    pocVolShare: maxVol / totalVol,
  };
}

// ── Data Loader ──────────────────────────────────────────────────────────────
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
  const rawBarsBySym = new Map();
  for (const [symRaw, arr] of Object.entries(histRaw.stocks || {})) {
    const sym = symRaw.toUpperCase().trim();
    if (!isPureNepseEquity(sym) || !Array.isArray(arr)) continue;
    const m = new Map();
    for (const b of arr) {
      const dt = String(b.d || b.date || '').slice(0, 10);
      const cl = Number(b.c ?? b.close ?? 0);
      if (!dt || dt < '2019-01-01' || cl <= 0) continue;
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
    WHERE trade_date >= '2019-01-01' AND close_price > 0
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
  if (fs.existsSync(ALLTIME_DIR)) {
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
  }

  const equities = [];
  const allDatesSet = new Set();
  for (const [sym, barMap] of rawBarsBySym.entries()) {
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
    equities.push({ sym, candles, broker: brokerBySym.get(sym) || null });
  }

  // Synthetic equal-weight NEPSE market trend index (strictly causal)
  const allDates = Array.from(allDatesSet).sort();
  const idxMaps = equities.map((eq) => {
    const m = new Map();
    eq.candles.forEach((c, i) => m.set(c.date, i));
    return m;
  });
  const mktIdx = [];
  for (let dIdx = 0; dIdx < allDates.length; dIdx++) {
    const dt = allDates[dIdx];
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
  allDates.forEach((dt, i) => {
    bullByDate.set(dt, mktEma50[i] !== null ? mktIdx[i] > mktEma50[i] : null);
  });

  const marketDates = allDates.filter((d) => d >= FULL_START_DATE);
  console.log(`Loaded ${equities.length} pure NEPSE equities | ${marketDates.length} sessions (${marketDates[0]} to ${marketDates[marketDates.length - 1]}) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return { equities, bullByDate, marketDates };
}

function computeBrokerWindow(dr, bDates, endIdx, win) {
  const agg = new Map();
  const start = Math.max(0, endIdx - win + 1);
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
  let totB = 0, totS = 0;
  const arr = [];
  for (const x of agg.values()) {
    totB += x.buy;
    totS += x.sell;
    arr.push(x);
  }
  if (totB <= 0 || totS <= 0) return null;
  const grossB = [...arr].sort((a, b) => b.buy - a.buy);
  const netB = [...arr].sort((a, b) => (b.buy - b.sell) - (a.buy - a.sell));
  const netS = [...arr].sort((a, b) => (b.sell - b.buy) - (a.sell - a.buy));
  const top5GrossB = grossB.slice(0, 5).reduce((s, x) => s + x.buy, 0);
  const top3NetS = netS.slice(0, 3).reduce((s, x) => s + Math.max(0, x.sell - x.buy), 0);
  const top5NetB = netB.slice(0, 5).reduce((s, x) => s + (x.buy - x.sell), 0);
  return {
    bcr5Gross: (top5GrossB / totB) * 100,
    scr3Net: (top3NetS / totB) * 100,
    top5NetRatio: (top5NetB / totB) * 100,
  };
}

// ── Causal Signal Scanner: Accumulation -> Manipulation -> FRVP POC Retest ───
function scanEquity(eq, bullByDate) {
  const cs = eq.candles;
  const n = cs.length;
  const closes = cs.map((c) => c.close);
  const ema20 = calculateEMA(closes, 20);
  const ema50 = calculateEMA(closes, 50);

  const turn20 = new Float64Array(n);
  const vol20 = new Float64Array(n);
  const isUpCircuit = new Uint8Array(n);
  const isDnCircuit = new Uint8Array(n);

  let tSum = 0, vSum = 0;
  for (let i = 0; i < n; i++) {
    tSum += cs[i].turnover;
    vSum += cs[i].volume;
    if (i >= 20) {
      tSum -= cs[i - 20].turnover;
      vSum -= cs[i - 20].volume;
    }
    const d = Math.min(20, i + 1);
    turn20[i] = tSum / d;
    vol20[i] = vSum / d;
    if (i >= 1 && cs[i - 1].close > 0) {
      const chg = cs[i].close / cs[i - 1].close - 1;
      const thr = circuitThr(cs[i].date);
      if (chg >= thr) isUpCircuit[i] = 1;
      if (chg <= -thr) isDnCircuit[i] = 1;
    }
  }

  // Broker date lookup
  const bDateToIdx = new Map();
  if (eq.broker) eq.broker.dates.forEach((d, idx) => bDateToIdx.set(d, idx));
  const getBroker5 = (i) => {
    if (!eq.broker) return null;
    const bi = bDateToIdx.get(cs[i].date);
    if (bi === undefined || bi < 4) return null;
    return computeBrokerWindow(eq.broker.dr, eq.broker.dates, bi, 5);
  };

  // Strictly causal swing highs & lows (confirmed ONLY at p + PIVOT_R)
  const swingHighs = []; // { idx, price }
  const swingLows = [];

  const bullSetups = []; // active pending bullish AMD setups
  const bearSetups = []; // active pending bearish AMD setups

  const bullSignals = []; // confirmed POC retest signals (close holds above POC -> T+1 Open entry)
  const bullLimitSignals = []; // strictly causal resting Limit @ POC fills (triggers on ANY touch low <= poc)
  const bearSignals = [];
  const randomBaselineSignals = [];

  let lastBullSigIdx = -999;
  let lastBullLimIdx = -999;
  let lastBearSigIdx = -999;
  const ACC_WINDOWS = [10, 15, 20];

  for (let i = 30; i < n; i++) {
    // 1. Update causal pivots confirmed at bar i (pivot at p = i - PIVOT_R)
    const p = i - PIVOT_R;
    if (p >= PIVOT_L) {
      let isHi = true, isLo = true;
      for (let k = p - PIVOT_L; k <= p + PIVOT_R; k++) {
        if (k === p) continue;
        if (cs[k].high >= cs[p].high) isHi = false;
        if (cs[k].low <= cs[p].low) isLo = false;
      }
      if (isHi) swingHighs.push({ idx: p, price: cs[p].high });
      if (isLo) swingLows.push({ idx: p, price: cs[p].low });
    }

    const c = cs[i];
    const liquid = turn20[i] >= MIN_TURNOVER_20D && c.volume > 0;

    // 2. Advance existing BULLISH AMD setups (strictly causal)
    for (let s = bullSetups.length - 1; s >= 0; s--) {
      const st = bullSetups[s];
      const ageSinceManip = i - st.manipIdx;

      // Invalidate if too old or collapses far below manipulation low
      if (ageSinceManip > 15 || c.close < st.boxLow * 0.85) {
        bullSetups.splice(s, 1);
        continue;
      }

      if (st.stage === 'MANIP') {
        // Still sweeping below boxLow; track deepest sweep low
        if (c.low < st.manipLow) st.manipLow = c.low;
        // Did price break back through and close above POC?
        if (c.close > st.poc) {
          st.stage = 'BROKE_POC';
          st.brokePocIdx = i;
        } else if (ageSinceManip >= 7) {
          bullSetups.splice(s, 1);
        }
      } else if (st.stage === 'BROKE_POC') {
        const barsSinceBreak = i - st.brokePocIdx;
        if (barsSinceBreak > 8) {
          bullSetups.splice(s, 1);
          continue;
        }

        // Strictly causal resting Limit Order @ POC: fills on ANY bar after BROKE_POC where low <= poc
        // (Does NOT peek at bar close!)
        if (!st.limitTriggered && c.low <= st.poc) {
          st.limitTriggered = true;
          if (c.date >= FULL_START_DATE && liquid && i - lastBullLimIdx >= COOLDOWN_BARS) {
            lastBullLimIdx = i;
            let nearestHigh = st.boxHigh;
            for (let sh = swingHighs.length - 1; sh >= 0 && sh >= swingHighs.length - 8; sh--) {
              const hp = swingHighs[sh].price;
              if (hp > st.poc * 1.02 && (nearestHigh <= st.poc * 1.02 || hp < nearestHigh)) nearestHigh = hp;
            }
            if (nearestHigh <= st.poc * 1.02) {
              let h40 = st.boxHigh;
              for (let k = Math.max(0, i - 40); k < i; k++) if (cs[k].high > h40) h40 = cs[k].high;
              nearestHigh = Math.max(st.boxHigh, h40);
            }
            bullLimitSignals.push({
              sym: eq.sym,
              sigIdx: i,
              date: c.date,
              boxLow: st.boxLow,
              boxHigh: st.boxHigh,
              poc: st.poc,
              manipLow: st.manipLow,
              nearestHigh,
              bullMarket: bullByDate.get(c.date) === true,
            });
          }
        }

        // Invalidate confirmed retest setup if price closes below manipulation low
        if (c.close < st.manipLow) {
          bullSetups.splice(s, 1);
          continue;
        }
        // Check POC retest & hold (confirmed at close -> enter T+1 Open):
        // Low pulls back to POC zone (<= poc * 1.015) AND closes holding POC (>= poc * 0.995) and above manipLow
        if (c.low <= st.poc * 1.015 && c.close >= st.poc * 0.995 && c.close > st.manipLow) {
          if (c.date >= FULL_START_DATE && liquid && i - lastBullSigIdx >= COOLDOWN_BARS) {
            lastBullSigIdx = i;
            // Find nearest causal swing high above entry/POC
            let nearestHigh = st.boxHigh;
            for (let sh = swingHighs.length - 1; sh >= 0 && sh >= swingHighs.length - 8; sh--) {
              const hp = swingHighs[sh].price;
              if (hp > c.close * 1.02 && (nearestHigh <= c.close * 1.02 || hp < nearestHigh)) {
                nearestHigh = hp;
              }
            }
            // If boxHigh is already below/at close, search higher causal swing high or 40d high
            if (nearestHigh <= c.close * 1.02) {
              let h40 = c.high;
              for (let k = Math.max(0, i - 40); k < i; k++) if (cs[k].high > h40) h40 = cs[k].high;
              nearestHigh = Math.max(st.boxHigh, h40);
            }

            const br5 = getBroker5(i);
            const brokerAccum = !!(br5 && br5.bcr5Gross >= 42 && br5.scr3Net < 35 && br5.top5NetRatio > 0);
            const rvol = vol20[i] > 0 ? c.volume / vol20[i] : 1;

            bullSignals.push({
              sym: eq.sym,
              sigIdx: i,
              date: c.date,
              win: st.win,
              boxLow: st.boxLow,
              boxHigh: st.boxHigh,
              rangePct: st.rangePct,
              poc: st.poc,
              pocVolShare: st.pocVolShare,
              manipLow: st.manipLow,
              nearestHigh,
              isBullCandle: c.close >= c.open,
              aboveEma50: ema50[i] !== null && c.close > ema50[i],
              uptrend: ema20[i] !== null && ema50[i] !== null && ema20[i] > ema50[i],
              bullMarket: bullByDate.get(c.date) === true,
              hasBroker: !!br5,
              brokerAccum,
              rvol,
            });
          }
          bullSetups.splice(s, 1);
        }
      }
    }

    // 3. Advance existing BEARISH AMD setups (symmetric mirror for short/warning test)
    for (let s = bearSetups.length - 1; s >= 0; s--) {
      const st = bearSetups[s];
      const ageSinceManip = i - st.manipIdx;

      if (ageSinceManip > 15 || c.close > st.boxHigh * 1.15) {
        bearSetups.splice(s, 1);
        continue;
      }

      if (st.stage === 'MANIP') {
        if (c.high > st.manipHigh) st.manipHigh = c.high;
        if (c.close < st.poc) {
          st.stage = 'BROKE_POC';
          st.brokePocIdx = i;
        } else if (ageSinceManip >= 7) {
          bearSetups.splice(s, 1);
        }
      } else if (st.stage === 'BROKE_POC') {
        if (c.close > st.manipHigh) {
          bearSetups.splice(s, 1);
          continue;
        }
        const barsSinceBreak = i - st.brokePocIdx;
        if (barsSinceBreak > 8) {
          bearSetups.splice(s, 1);
          continue;
        }
        if (c.high >= st.poc * 0.985 && c.close <= st.poc * 1.005 && c.close < st.manipHigh) {
          if (c.date >= FULL_START_DATE && liquid && i - lastBearSigIdx >= COOLDOWN_BARS) {
            lastBearSigIdx = i;
            let nearestLow = st.boxLow;
            for (let sl = swingLows.length - 1; sl >= 0 && sl >= swingLows.length - 8; sl--) {
              const lp = swingLows[sl].price;
              if (lp < c.close * 0.98 && (nearestLow >= c.close * 0.98 || lp > nearestLow)) {
                nearestLow = lp;
              }
            }
            if (nearestLow >= c.close * 0.98) {
              let l40 = c.low;
              for (let k = Math.max(0, i - 40); k < i; k++) if (cs[k].low < l40) l40 = cs[k].low;
              nearestLow = Math.min(st.boxLow, l40);
            }
            bearSignals.push({
              sym: eq.sym,
              sigIdx: i,
              date: c.date,
              win: st.win,
              boxLow: st.boxLow,
              boxHigh: st.boxHigh,
              poc: st.poc,
              manipHigh: st.manipHigh,
              nearestLow,
              isBearCandle: c.close <= c.open,
              belowEma50: ema50[i] !== null && c.close < ema50[i],
              bullMarket: bullByDate.get(c.date) === true,
            });
          }
          bearSetups.splice(s, 1);
        }
      }
    }

    // 4. Detect NEW Accumulation Box -> Manipulation Sweep starting at bar i
    // Only check if liquid to avoid illiquid penny noise
    if (liquid && c.date >= '2020-04-01') {
      for (const W of ACC_WINDOWS) {
        if (i < W + 5) continue;
        const start = i - W;
        const end = i - 1;

        // Fast range check before computing FRVP
        let bLo = Infinity, bHi = -Infinity;
        for (let k = start; k <= end; k++) {
          if (cs[k].low < bLo) bLo = cs[k].low;
          if (cs[k].high > bHi) bHi = cs[k].high;
        }
        if (bLo <= 0) continue;
        const rPct = ((bHi - bLo) / bLo) * 100;
        // Genuine accumulation consolidation box: 3% to 20% total range
        if (rPct < 3.0 || rPct > 20.0) continue;

        // Sideways check: net directional drift inside box <= 65% of box height
        const drift = Math.abs(cs[end].close - cs[start].open) / (bHi - bLo);
        if (drift > 0.65) continue;

        // Check downward manipulation sweep (Bullish setup)
        const isBullSweep = c.low < bLo * 0.998 && c.low >= bLo * 0.85;
        // Check upward manipulation sweep (Bearish setup)
        const isBearSweep = c.high > bHi * 1.002 && c.high <= bHi * 1.15;

        if (!isBullSweep && !isBearSweep) continue;

        const frvp = calcFixedRangePOC(cs, start, end, FRVP_BINS);
        if (!frvp) continue;
        // POC must sit in the interior of the accumulation box (not glued to extreme edge)
        if (frvp.pocRelPos < 0.12 || frvp.pocRelPos > 0.88) continue;

        if (isBullSweep && !bullSetups.some((x) => i - x.manipIdx <= 2)) {
          const st = {
            win: W,
            boxLow: frvp.boxLow,
            boxHigh: frvp.boxHigh,
            rangePct: frvp.rangePct,
            poc: frvp.poc,
            pocVolShare: frvp.pocVolShare,
            manipLow: c.low,
            manipIdx: i,
            stage: c.close > frvp.poc ? 'BROKE_POC' : 'MANIP',
            brokePocIdx: c.close > frvp.poc ? i : -1,
          };
          bullSetups.push(st);
        }

        if (isBearSweep && !bearSetups.some((x) => i - x.manipIdx <= 2)) {
          const st = {
            win: W,
            boxLow: frvp.boxLow,
            boxHigh: frvp.boxHigh,
            poc: frvp.poc,
            manipHigh: c.high,
            manipIdx: i,
            stage: c.close < frvp.poc ? 'BROKE_POC' : 'MANIP',
            brokePocIdx: c.close < frvp.poc ? i : -1,
          };
          bearSetups.push(st);
        }
      }
    }

    // 5. Random/Unconditional Liquid Baseline (every 10th liquid trading bar)
    if (c.date >= FULL_START_DATE && liquid && i % 10 === 0) {
      randomBaselineSignals.push({
        sym: eq.sym,
        sigIdx: i,
        date: c.date,
        poc: c.close,
        manipLow: c.close * 0.94, // ~6% typical structure stop proxy
        nearestHigh: c.close * 1.12,
        bullMarket: bullByDate.get(c.date) === true,
      });
    }
  }

  return { bullSignals, bullLimitSignals, bearSignals, randomBaselineSignals, isUpCircuit, isDnCircuit, turn20 };
}

// ── Entry Guard & Trade Simulators ───────────────────────────────────────────
function getValidEntryIdx(cs, isUpCircuit, sigIdx) {
  const ei = sigIdx + 1;
  if (ei >= cs.length) return -1;
  const open = cs[ei].open;
  const prevClose = cs[sigIdx].close;
  if (!open || open <= 0 || cs[ei].volume <= 0) return -1;
  const thr = circuitThr(cs[ei].date);
  if (prevClose > 0 && open >= prevClose * (1 + thr)) return -1;
  if (isUpCircuit[ei] && cs[ei].low >= cs[ei].high * 0.999) return -1;
  return ei;
}

/**
 * Simulate LONG trade under EITHER:
 *  - realisticNepse = true : T+1 Open fill, T+2 settlement lock, circuit guards, full SEBON/DP/CGT/slippage
 *  - realisticNepse = false: Idealized zero-fee test (T+1 Open OR exact POC entry, no T+2 lock, 0% fees)
 *    to test whether the raw chart pattern itself has win-rate edge!
 */
function simLongTrade(eq, scan, sig, opts) {
  const {
    mode = 'STRUCT_SWING', // 'STRUCT_SWING' | 'FIXED_RR' | 'FIXED_PCT'
    rr = 2.6,
    slPct = 8,
    tpPct = 20,
    maxHold = 30,
    realisticNepse = true,
    idealPocEntry = false,
  } = opts;

  const cs = eq.candles;
  let ei, entryPrice;
  if (idealPocEntry && !realisticNepse) {
    ei = sig.sigIdx;
    // Strictly causal resting limit order fill: if open gaps below POC, fills at open; otherwise at POC
    entryPrice = Math.min(cs[ei].open, sig.poc);
    if (entryPrice <= 0 || ei + 1 >= cs.length) return null;
  } else {
    ei = getValidEntryIdx(cs, scan.isUpCircuit, sig.sigIdx);
    if (ei < 0) return null;
    entryPrice = cs[ei].open;
  }

  let slPrice, tpPrice;
  if (mode === 'FIXED_PCT') {
    slPrice = entryPrice * (1 - slPct / 100);
    tpPrice = entryPrice * (1 + tpPct / 100);
  } else {
    slPrice = sig.manipLow * 0.995;
    const risk = entryPrice - slPrice;
    // Skip invalid/degenerate risk (< 1% or > 18%)
    const riskPct = (risk / entryPrice) * 100;
    if (risk <= 0 || riskPct < 1.0 || riskPct > 18.0) return null;

    if (mode === 'FIXED_RR') {
      tpPrice = entryPrice + risk * rr;
    } else {
      // STRUCT_SWING: nearest swing high (minimum 1.2R, else fallback to 1.5R)
      tpPrice = sig.nearestHigh;
      if (!tpPrice || (tpPrice - entryPrice) / risk < 1.0) {
        tpPrice = Math.max(sig.boxHigh, entryPrice + risk * 1.5);
      }
    }
  }

  const startCheck = realisticNepse ? ei + 2 : (idealPocEntry ? ei : ei + 1);
  const endIdx = Math.min(cs.length - 1, ei + maxHold);
  let exitIdx = -1;
  let exitPrice = null;
  let exitReason = 'TIME';

  for (let i = startCheck; i <= endIdx; i++) {
    const bar = cs[i];
    if (realisticNepse) {
      const lockedDown = scan.isDnCircuit[i] && bar.high <= bar.low * 1.001;
      if (lockedDown || bar.volume <= 0) continue;
    }
    // Conservative intrabar tie-break: check SL before TP if both touched on same daily candle
    if (bar.low <= slPrice) {
      exitIdx = i;
      exitPrice = realisticNepse ? Math.min(slPrice, bar.open > 0 ? bar.open : slPrice) : Math.min(slPrice, i === ei ? slPrice : bar.open);
      exitReason = 'SL';
      break;
    }
    if (i > ei && bar.high >= tpPrice) {
      exitIdx = i;
      exitPrice = Math.max(tpPrice, bar.open > tpPrice ? bar.open : tpPrice);
      exitReason = 'TP';
      break;
    }
  }

  if (exitIdx < 0) {
    for (let i = endIdx; i < cs.length; i++) {
      if (realisticNepse && ((scan.isDnCircuit[i] && cs[i].high <= cs[i].low * 1.001) || cs[i].volume <= 0)) continue;
      exitIdx = i;
      exitPrice = cs[i].close;
      exitReason = 'TIME';
      break;
    }
  }
  if (exitIdx < 0 || !exitPrice) return null;

  const riskPct = ((entryPrice - slPrice) / entryPrice) * 100;
  const rewardPct = ((tpPrice - entryPrice) / entryPrice) * 100;
  const plannedRR = riskPct > 0 ? rewardPct / riskPct : 0;

  if (realisticNepse) {
    const res = calcNetReturn(entryPrice, exitPrice, NOTIONAL);
    if (!res) return null;
    return {
      sym: eq.sym,
      sigDate: sig.date,
      entryDate: cs[ei].date,
      exitDate: cs[exitIdx].date,
      holdDays: exitIdx - ei,
      exitReason,
      plannedRR,
      riskPct,
      netPct: res.netPct,
      grossPct: res.grossPct,
      bullMarket: sig.bullMarket,
    };
  } else {
    const grossPct = ((exitPrice - entryPrice) / entryPrice) * 100;
    return {
      sym: eq.sym,
      sigDate: sig.date,
      entryDate: cs[ei].date,
      exitDate: cs[exitIdx].date,
      holdDays: exitIdx - ei,
      exitReason,
      plannedRR,
      riskPct,
      netPct: grossPct,
      grossPct,
      bullMarket: sig.bullMarket,
    };
  }
}

/**
 * Simulate theoretical SHORT trade (zero-fee chart pattern test, since NEPSE bans shorting)
 */
function simShortTrade(eq, sig, opts) {
  const { mode = 'FIXED_RR', rr = 2.6, maxHold = 30 } = opts;
  const cs = eq.candles;
  const ei = sig.sigIdx + 1;
  if (ei >= cs.length) return null;
  const entryPrice = cs[ei].open;
  if (!entryPrice || entryPrice <= 0) return null;

  const slPrice = sig.manipHigh * 1.005;
  const risk = slPrice - entryPrice;
  const riskPct = (risk / entryPrice) * 100;
  if (risk <= 0 || riskPct < 1.0 || riskPct > 18.0) return null;

  let tpPrice;
  if (mode === 'FIXED_RR') {
    tpPrice = entryPrice - risk * rr;
  } else {
    tpPrice = sig.nearestLow;
    if (!tpPrice || (entryPrice - tpPrice) / risk < 1.0) {
      tpPrice = Math.min(sig.boxLow, entryPrice - risk * 1.5);
    }
  }
  if (tpPrice <= 0) return null;

  const endIdx = Math.min(cs.length - 1, ei + maxHold);
  let exitIdx = -1, exitPrice = null, exitReason = 'TIME';
  for (let i = ei + 1; i <= endIdx; i++) {
    const bar = cs[i];
    if (bar.high >= slPrice) {
      exitIdx = i;
      exitPrice = Math.max(slPrice, bar.open);
      exitReason = 'SL';
      break;
    }
    if (bar.low <= tpPrice) {
      exitIdx = i;
      exitPrice = Math.min(tpPrice, bar.open < tpPrice ? bar.open : tpPrice);
      exitReason = 'TP';
      break;
    }
  }
  if (exitIdx < 0) {
    exitIdx = endIdx;
    exitPrice = cs[endIdx].close;
  }
  const grossPct = ((entryPrice - exitPrice) / entryPrice) * 100;
  return {
    sym: eq.sym,
    sigDate: sig.date,
    entryDate: cs[ei].date,
    exitDate: cs[exitIdx].date,
    holdDays: exitIdx - ei,
    exitReason,
    netPct: grossPct,
    grossPct,
  };
}

function summarize(label, trades) {
  if (!trades.length) {
    return {
      label, n: 0, winRate: 0, tpRate: 0, slRate: 0, avgNet: 0, medNet: 0,
      pf: 0, avgWin: 0, avgLoss: 0, avgRR: 0, avgRisk: 0, avgHold: 0, sharpe: 0,
      oosN: 0, oosWinRate: 0, oosAvgNet: 0, oosPf: 0,
    };
  }
  const rets = trades.map((t) => t.netPct);
  const wins = rets.filter((r) => r > 0);
  const losses = rets.filter((r) => r <= 0);
  const tpCount = trades.filter((t) => t.exitReason === 'TP').length;
  const slCount = trades.filter((t) => t.exitReason === 'SL').length;
  const sumW = wins.reduce((a, b) => a + b, 0);
  const sumL = Math.abs(losses.reduce((a, b) => a + b, 0));
  const avg = mean(rets);
  const sd = std(rets);
  const avgHold = Math.max(1, mean(trades.map((t) => t.holdDays)));
  const rfPerTrade = (RISK_FREE_RATE * 100) / (252 / avgHold);
  const sharpe = sd > 0 ? ((avg - rfPerTrade) / sd) * Math.sqrt(252 / avgHold) : 0;

  const oos = trades.filter((t) => t.sigDate >= OOS_SPLIT_DATE);
  const oosRets = oos.map((t) => t.netPct);
  const oosWins = oosRets.filter((r) => r > 0);
  const oosLosses = oosRets.filter((r) => r <= 0);
  const oosSumW = oosWins.reduce((a, b) => a + b, 0);
  const oosSumL = Math.abs(oosLosses.reduce((a, b) => a + b, 0));

  return {
    label,
    n: trades.length,
    winRate: (wins.length / trades.length) * 100,
    tpRate: (tpCount / trades.length) * 100,
    slRate: (slCount / trades.length) * 100,
    avgNet: avg,
    medNet: median(rets),
    pf: sumL > 0 ? sumW / sumL : (sumW > 0 ? 99 : 0),
    avgWin: wins.length ? mean(wins) : 0,
    avgLoss: losses.length ? mean(losses) : 0,
    avgRR: mean(trades.map((t) => t.plannedRR || 0)),
    avgRisk: mean(trades.map((t) => t.riskPct || 0)),
    avgHold,
    sharpe,
    oosN: oos.length,
    oosWinRate: oos.length ? (oosWins.length / oos.length) * 100 : 0,
    oosAvgNet: oos.length ? mean(oosRets) : 0,
    oosPf: oosSumL > 0 ? oosSumW / oosSumL : (oosSumW > 0 ? 99 : 0),
  };
}

function simulatePortfolio(label, trades, marketDates, startDate) {
  const dates = marketDates.filter((d) => d >= startDate);
  if (!dates.length || !trades.length) return { label, taken: 0, totalRetPct: 0, maxDDPct: 0, portSharpe: 0 };
  const filtered = trades
    .filter((t) => t.entryDate >= startDate)
    .sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.sym.localeCompare(b.sym));
  const byEntry = new Map();
  for (const t of filtered) {
    if (!byEntry.has(t.entryDate)) byEntry.set(t.entryDate, []);
    byEntry.get(t.entryDate).push(t);
  }
  let cash = PORT_INIT_CAPITAL;
  const openPos = [];
  let taken = 0;
  let peak = PORT_INIT_CAPITAL;
  let maxDD = 0;
  const dailyEq = [];

  for (const d of dates) {
    for (let k = openPos.length - 1; k >= 0; k--) {
      if (openPos[k].exitDate <= d) {
        cash += openPos[k].alloc * (1 + openPos[k].netPct / 100);
        openPos.splice(k, 1);
      }
    }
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
    const eq = cash + openPos.reduce((s, p) => s + p.alloc, 0);
    dailyEq.push(eq);
    if (eq > peak) peak = eq;
    const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
    if (dd > maxDD) maxDD = dd;
  }
  for (const p of openPos) cash += p.alloc * (1 + p.netPct / 100);
  dailyEq[dailyEq.length - 1] = cash;

  const dr = [];
  for (let i = 1; i < dailyEq.length; i++) dr.push(dailyEq[i - 1] > 0 ? dailyEq[i] / dailyEq[i - 1] - 1 : 0);
  const sdD = std(dr);
  const portSharpe = sdD > 0 ? ((mean(dr) - RISK_FREE_RATE / 252) / sdD) * Math.sqrt(252) : 0;
  return {
    label,
    taken,
    totalRetPct: ((cash / PORT_INIT_CAPITAL) - 1) * 100,
    maxDDPct: maxDD,
    portSharpe,
  };
}

// ── Main ─────────────────────────────────────────────────────────────────────
function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { equities, bullByDate, marketDates } = loadDataset();

  const scans = new Map();
  let totalBull = 0, totalBear = 0;
  for (const eq of equities) {
    const s = scanEquity(eq, bullByDate);
    scans.set(eq.sym, s);
    totalBull += s.bullSignals.length;
    totalBear += s.bearSignals.length;
  }
  console.log(`Detected ${totalBull} causal Bullish AMD+POC Retest setups and ${totalBear} Bearish setups across ${equities.length} stocks.`);

  // Helper to run any config across all equities
  const runLongConfig = (filterFn, simOpts, source = 'bull') => {
    const trades = [];
    for (const eq of equities) {
      const scan = scans.get(eq.sym);
      const list = source === 'random' ? scan.randomBaselineSignals : (source === 'limit' ? scan.bullLimitSignals : scan.bullSignals);
      for (const sig of list) {
        if (!filterFn(sig)) continue;
        const tr = simLongTrade(eq, scan, sig, simOpts);
        if (tr) trades.push(tr);
      }
    }
    return trades;
  };

  // ── 1. Ideal Pattern Edge (0% Fee, No T+2 Lock) — Tests the Chart Pattern Itself ──
  const idealRows = [];
  const idealSpecs = [
    ['Reel Exact: Structure SL + Nearest Swing High TP (Next Open, 0-Fee)', () => true, { mode: 'STRUCT_SWING', maxHold: 30, realisticNepse: false }, 'bull'],
    ['Reel Exact: Structure SL + Nearest Swing High TP (Causal Limit @ POC, 0-Fee)', () => true, { mode: 'STRUCT_SWING', maxHold: 30, realisticNepse: false, idealPocEntry: true }, 'limit'],
    ['Reel Video R:R (2.6R): SL below Manip Low, TP = 2.6R (0-Fee)', () => true, { mode: 'FIXED_RR', rr: 2.6, maxHold: 40, realisticNepse: false }, 'bull'],
    ['Reel Modified (2.0R): SL below Manip Low, TP = 2.0R (0-Fee)', () => true, { mode: 'FIXED_RR', rr: 2.0, maxHold: 35, realisticNepse: false }, 'bull'],
    ['Reel Modified (1.5R): SL below Manip Low, TP = 1.5R (0-Fee)', () => true, { mode: 'FIXED_RR', rr: 1.5, maxHold: 30, realisticNepse: false }, 'bull'],
    ['Reel Modified (1.0R): SL below Manip Low, TP = 1.0R (0-Fee)', () => true, { mode: 'FIXED_RR', rr: 1.0, maxHold: 30, realisticNepse: false }, 'bull'],
    ['Random Liquid Baseline: 2.6R (6% SL / 15.6% TP, 0-Fee)', () => true, { mode: 'FIXED_RR', rr: 2.6, maxHold: 40, realisticNepse: false }, 'random'],
    ['Random Liquid Baseline: 1.5R (6% SL / 9.0% TP, 0-Fee)', () => true, { mode: 'FIXED_RR', rr: 1.5, maxHold: 30, realisticNepse: false }, 'random'],
    ['Random Liquid Baseline: 1.0R (6% SL / 6.0% TP, 0-Fee)', () => true, { mode: 'FIXED_RR', rr: 1.0, maxHold: 30, realisticNepse: false }, 'random'],
  ];
  for (const [label, fn, opts, src] of idealSpecs) {
    idealRows.push(summarize(label, runLongConfig(fn, opts, src)));
  }

  // ── 2. Realistic NEPSE Execution (T+1 Open, Slippage, SEBON/DP/CGT, T+2 Lock) ──
  const nepseRows = [];
  const nepseTradesMap = new Map();
  const nepseSpecs = [
    ['NEPSE Baseline: Random Liquid (8% SL / 20% TP / 20d)', () => true, { mode: 'FIXED_PCT', slPct: 8, tpPct: 20, maxHold: 20, realisticNepse: true }, 'random'],
    ['NEPSE Reel Exact: Structure SL + Nearest Swing High TP', () => true, { mode: 'STRUCT_SWING', maxHold: 30, realisticNepse: true }, 'bull'],
    ['NEPSE Reel Video 2.6R: Structure SL + 2.6R TP', () => true, { mode: 'FIXED_RR', rr: 2.6, maxHold: 40, realisticNepse: true }, 'bull'],
    ['NEPSE Reel 2.0R: Structure SL + 2.0R TP', () => true, { mode: 'FIXED_RR', rr: 2.0, maxHold: 35, realisticNepse: true }, 'bull'],
    ['NEPSE Reel 1.5R: Structure SL + 1.5R TP', () => true, { mode: 'FIXED_RR', rr: 1.5, maxHold: 30, realisticNepse: true }, 'bull'],
    ['NEPSE Reel Standard Swing (8% SL / 20% TP / 20d)', () => true, { mode: 'FIXED_PCT', slPct: 8, tpPct: 20, maxHold: 20, realisticNepse: true }, 'bull'],
    ['Filter: Reel + Bullish Retest Candle (Close >= Open)', (s) => s.isBullCandle, { mode: 'STRUCT_SWING', maxHold: 30, realisticNepse: true }, 'bull'],
    ['Filter: Reel + Stock Uptrend (Close > EMA50)', (s) => s.aboveEma50, { mode: 'STRUCT_SWING', maxHold: 30, realisticNepse: true }, 'bull'],
    ['Filter: Reel + NEPSE Bull Market Regime', (s) => s.bullMarket, { mode: 'STRUCT_SWING', maxHold: 30, realisticNepse: true }, 'bull'],
    ['Filter: Reel + Stock > EMA50 + Bull Market + Bull Candle', (s) => s.aboveEma50 && s.bullMarket && s.isBullCandle, { mode: 'STRUCT_SWING', maxHold: 30, realisticNepse: true }, 'bull'],
    ['Filter: Reel + High Volume Retest (RVOL >= 1.2)', (s) => s.rvol >= 1.2, { mode: 'STRUCT_SWING', maxHold: 30, realisticNepse: true }, 'bull'],
    ['Filter: Reel + NEPSE Broker Accum (2023+ Floorsheet)', (s) => s.date >= BROKER_START_DATE && s.brokerAccum, { mode: 'STRUCT_SWING', maxHold: 30, realisticNepse: true }, 'bull'],
    ['Filter: Reel + Broker Accum + Bull Regime (2023+)', (s) => s.date >= BROKER_START_DATE && s.brokerAccum && s.bullMarket, { mode: 'STRUCT_SWING', maxHold: 30, realisticNepse: true }, 'bull'],
    ['Filter: Reel + NEPSE Bear Market Regime (Control)', (s) => !s.bullMarket, { mode: 'STRUCT_SWING', maxHold: 30, realisticNepse: true }, 'bull'],
  ];
  for (const [label, fn, opts, src] of nepseSpecs) {
    const trs = runLongConfig(fn, opts, src);
    nepseTradesMap.set(label, trs);
    nepseRows.push(summarize(label, trs));
  }

  // ── 3. Fixed-Horizon Event Study (5d / 10d / 20d / 40d Net & Gross) ────────
  const horizonStats = (sigList, isShortWarning = false) => {
    const h5 = [], h10 = [], h20 = [], h40 = [], h20Gross = [], h20Bull = [], h20Bear = [];
    for (const eq of equities) {
      const scan = scans.get(eq.sym);
      const cs = eq.candles;
      const list = sigList(scan);
      for (const sig of list) {
        const ei = getValidEntryIdx(cs, scan.isUpCircuit, sig.sigIdx);
        if (ei < 0) continue;
        const entry = cs[ei].open;
        const evalH = (days, arr, grossArr = null) => {
          if (ei + days >= cs.length) return;
          const exit = cs[ei + days].close;
          const net = calcNetReturn(entry, exit);
          if (!net) return;
          arr.push(isShortWarning ? -net.grossPct : net.netPct);
          if (grossArr) grossArr.push(net.grossPct);
        };
        evalH(5, h5);
        evalH(10, h10);
        evalH(20, h20, h20Gross);
        evalH(40, h40);
        if (ei + 20 < cs.length) {
          const net = calcNetReturn(entry, cs[ei + 20].close);
          if (net) {
            if (sig.bullMarket) h20Bull.push(net.netPct);
            else h20Bear.push(net.netPct);
          }
        }
      }
    }
    const wr = (a) => a.length ? (a.filter((x) => x > 0).length / a.length) * 100 : 0;
    return {
      n: h20.length,
      wr5: wr(h5), avg5: mean(h5),
      wr10: wr(h10), avg10: mean(h10),
      wr20: wr(h20), avg20: mean(h20), med20: median(h20),
      wr20Gross: wr(h20Gross), avg20Gross: mean(h20Gross),
      wr40: wr(h40), avg40: mean(h40),
      wr20Bull: wr(h20Bull), avg20Bull: mean(h20Bull),
      wr20Bear: wr(h20Bear), avg20Bear: mean(h20Bear),
    };
  };

  const evAll = horizonStats((s) => s.randomBaselineSignals);
  const evBull = horizonStats((s) => s.bullSignals);
  const evBullTrend = horizonStats((s) => s.bullSignals.filter((x) => x.aboveEma50 && x.bullMarket));
  const evBullBroker = horizonStats((s) => s.bullSignals.filter((x) => x.date >= BROKER_START_DATE && x.brokerAccum));
  const evBearAsLong = horizonStats((s) => s.bearSignals, false);

  // ── 4. Bearish Setup (Theoretical Short Winrate, 0-Fee) ────────────────────
  const shortRows = [];
  for (const [label, opts] of [
    ['Bearish AMD+POC Short: Structure SL + Nearest Swing Low (0-Fee)', { mode: 'STRUCT_SWING', maxHold: 30 }],
    ['Bearish AMD+POC Short: 2.6R Target (0-Fee)', { mode: 'FIXED_RR', rr: 2.6, maxHold: 40 }],
    ['Bearish AMD+POC Short: 1.5R Target (0-Fee)', { mode: 'FIXED_RR', rr: 1.5, maxHold: 30 }],
    ['Bearish AMD+POC Short: 1.0R Target (0-Fee)', { mode: 'FIXED_RR', rr: 1.0, maxHold: 30 }],
  ]) {
    const trs = [];
    for (const eq of equities) {
      for (const sig of scans.get(eq.sym).bearSignals) {
        const tr = simShortTrade(eq, sig, opts);
        if (tr) trs.push(tr);
      }
    }
    shortRows.push(summarize(label, trs));
  }

  // ── 5. Yearly Stability Breakdown (Exact Reel Structure on NEPSE) ──────────
  const exactTrades = nepseTradesMap.get('NEPSE Reel Exact: Structure SL + Nearest Swing High TP') || [];
  const byYear = new Map();
  for (const t of exactTrades) {
    const y = t.sigDate.slice(0, 4);
    if (!byYear.has(y)) byYear.set(y, []);
    byYear.get(y).push(t);
  }
  const yearRows = Array.from(byYear.keys()).sort().map((y) => summarize(y, byYear.get(y)));

  // ── 6. 10-Slot Portfolio Simulation (Full 6yr & 2023+ & Blind OOS 2024-10+) ─
  const portRows = [];
  const portKeys = [
    'NEPSE Baseline: Random Liquid (8% SL / 20% TP / 20d)',
    'NEPSE Reel Exact: Structure SL + Nearest Swing High TP',
    'NEPSE Reel Video 2.6R: Structure SL + 2.6R TP',
    'NEPSE Reel 1.5R: Structure SL + 1.5R TP',
    'Filter: Reel + NEPSE Bull Market Regime',
    'Filter: Reel + Stock > EMA50 + Bull Market + Bull Candle',
    'Filter: Reel + NEPSE Broker Accum (2023+ Floorsheet)',
  ];
  for (const k of portKeys) {
    const trs = nepseTradesMap.get(k) || [];
    const pFull = simulatePortfolio(k, trs, marketDates, FULL_START_DATE);
    const p2023 = simulatePortfolio(k, trs, marketDates, BROKER_START_DATE);
    const pOos = simulatePortfolio(k, trs, marketDates, OOS_SPLIT_DATE);
    portRows.push({ label: k, pFull, p2023, pOos });
  }

  // ── Write CSVs & Markdown Report ───────────────────────────────────────────
  const summaryHeaders = ['label', 'n', 'winRate', 'tpRate', 'slRate', 'avgNet', 'medNet', 'pf', 'avgWin', 'avgLoss', 'avgRR', 'avgRisk', 'avgHold', 'sharpe', 'oosN', 'oosWinRate', 'oosAvgNet', 'oosPf'];
  fs.writeFileSync(path.join(OUT_DIR, 'ideal_pattern_0fee.csv'), toCsv(idealRows, summaryHeaders));
  fs.writeFileSync(path.join(OUT_DIR, 'nepse_realistic_net.csv'), toCsv(nepseRows, summaryHeaders));
  fs.writeFileSync(path.join(OUT_DIR, 'bearish_short_0fee.csv'), toCsv(shortRows, summaryHeaders));
  fs.writeFileSync(path.join(OUT_DIR, 'yearly_breakdown.csv'), toCsv(yearRows, summaryHeaders));

  const md = [];
  md.push('# Backtest Report: Accumulation → Manipulation → FRVP POC Retest Strategy');
  md.push('');
  md.push('- **Source Reel:** Arthur Feyman — *"The Easiest Way to Find High-Probability Entries"* (`https://www.facebook.com/share/r/1BFxwkxPxR/`)');
  md.push('- **Claimed Win Rate in Reel Promo:** `90%` (Gold / Forex Telegram CTA)');
  md.push(`- **Dataset:** ${equities.length} corporate-action-adjusted pure NEPSE equities (avg 20d turnover ≥ NPR 15 Lakhs)`);
  md.push(`- **Full Backtest Window:** \`${FULL_START_DATE}\` to \`${marketDates[marketDates.length - 1]}\` (${marketDates.length} trading sessions, 6+ years covering bull, bear, and sideways cycles)`);
  md.push(`- **Blind OOS Split:** \`${OOS_SPLIT_DATE}\` onwards`);
  md.push(`- **Detected Setups:** **${totalBull}** strictly causal Bullish AMD+POC Retests, **${totalBear}** Bearish AMD+POC Retests`);
  md.push('- **Methodology:** 24-bin Fixed Range Volume Profile across 10/15/20-day accumulation box (3–20% range, low drift), downward sweep below box low, close back above POC, then pullback retest & hold at POC. Zero look-ahead bias.');
  md.push('');

  md.push('## 1. Raw Chart Pattern Win Rate (0% Fees, No T+2 Lock — Pure Pattern Edge Test)');
  md.push('');
  md.push('| Variant | N | Win% | TP% | SL% | Avg% | Med% | PF | Avg Win% | Avg Loss% | Avg R:R | Avg Risk% | OOS Win% | OOS Avg% |');
  md.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of idealRows) {
    md.push(`| ${r.label} | ${r.n} | ${fmt(r.winRate, 1)}% | ${fmt(r.tpRate, 1)}% | ${fmt(r.slRate, 1)}% | ${fmt(r.avgNet, 2)}% | ${fmt(r.medNet, 2)}% | ${fmt(r.pf, 2)} | ${fmt(r.avgWin, 2)}% | ${fmt(r.avgLoss, 2)}% | ${fmt(r.avgRR, 2)} | ${fmt(r.avgRisk, 2)}% | ${fmt(r.oosWinRate, 1)}% | ${fmt(r.oosAvgNet, 2)}% |`);
  }
  md.push('');

  md.push('## 2. Realistic NEPSE Execution (T+1 Open + 0.15% Slippage + SEBON/DP/CGT + T+2 Lock + Circuit Guards)');
  md.push('');
  md.push('| Strategy / Filter | N | Win% | TP% | SL% | Avg Net% | Med% | PF | Avg Win% | Avg Loss% | Hold(d) | Sharpe | OOS N | OOS Win% | OOS Net% | OOS PF |');
  md.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of nepseRows) {
    md.push(`| ${r.label} | ${r.n} | ${fmt(r.winRate, 1)}% | ${fmt(r.tpRate, 1)}% | ${fmt(r.slRate, 1)}% | ${fmt(r.avgNet, 2)}% | ${fmt(r.medNet, 2)}% | ${fmt(r.pf, 2)} | ${fmt(r.avgWin, 2)}% | ${fmt(r.avgLoss, 2)}% | ${fmt(r.avgHold, 1)} | ${fmt(r.sharpe, 2)} | ${r.oosN} | ${fmt(r.oosWinRate, 1)}% | ${fmt(r.oosAvgNet, 2)}% | ${fmt(r.oosPf, 2)} |`);
  }
  md.push('');

  md.push('## 3. Fixed-Horizon Event Study (Forward Net Returns After Entry)');
  md.push('');
  md.push('| Group | N (20d) | 5d Win% | 5d Avg% | 10d Win% | 10d Avg% | 20d Win% (Net) | 20d Avg (Net) | 20d Win% (Gross) | 40d Avg% | Bull 20d% | Bear 20d% |');
  md.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const [lbl, ev] of [
    ['Baseline: All Liquid Stocks (10d sample)', evAll],
    ['Reel Bullish AMD+POC Retest (Raw)', evBull],
    ['Reel Bullish AMD+POC + >EMA50 + Bull Market', evBullTrend],
    ['Reel Bullish AMD+POC + Broker Accum (2023+)', evBullBroker],
    ['Reel Bearish AMD+POC (Long Holder Forward Return)', evBearAsLong],
  ]) {
    md.push(`| ${lbl} | ${ev.n} | ${fmt(ev.wr5, 1)}% | ${fmt(ev.avg5, 2)}% | ${fmt(ev.wr10, 1)}% | ${fmt(ev.avg10, 2)}% | ${fmt(ev.wr20, 1)}% | ${fmt(ev.avg20, 2)}% | ${fmt(ev.wr20Gross, 1)}% | ${fmt(ev.avg40, 2)}% | ${fmt(ev.avg20Bull, 2)}% | ${fmt(ev.avg20Bear, 2)}% |`);
  }
  md.push('');

  md.push('## 4. Bearish AMD+POC Setup (Theoretical Short-Side Win Rate, 0% Fees)');
  md.push('');
  md.push('| Variant | N | Win% | TP% | SL% | Avg% | Med% | PF | OOS Win% | OOS Avg% |');
  md.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of shortRows) {
    md.push(`| ${r.label} | ${r.n} | ${fmt(r.winRate, 1)}% | ${fmt(r.tpRate, 1)}% | ${fmt(r.slRate, 1)}% | ${fmt(r.avgNet, 2)}% | ${fmt(r.medNet, 2)}% | ${fmt(r.pf, 2)} | ${fmt(r.oosWinRate, 1)}% | ${fmt(r.oosAvgNet, 2)}% |`);
  }
  md.push('');

  md.push('## 5. Year-by-Year Stability (NEPSE Reel Exact Structure SL/TP)');
  md.push('');
  md.push('| Year | N | Win% | TP% | SL% | Avg Net% | Med% | PF |');
  md.push('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of yearRows) {
    md.push(`| ${r.label} | ${r.n} | ${fmt(r.winRate, 1)}% | ${fmt(r.tpRate, 1)}% | ${fmt(r.slRate, 1)}% | ${fmt(r.avgNet, 2)}% | ${fmt(r.medNet, 2)}% | ${fmt(r.pf, 2)} |`);
  }
  md.push('');

  md.push('## 6. 10-Slot Equal-Weight Portfolio Simulation (Rs. 20 Lakhs Starting Capital)');
  md.push('');
  md.push('| Strategy | 6Yr Trades | 6Yr Ret% | 6Yr MaxDD% | 6Yr Sharpe | 2023+ Ret% | OOS (2024-10+) Trades | OOS Ret% | OOS MaxDD% |');
  md.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const p of portRows) {
    md.push(`| ${p.label} | ${p.pFull.taken} | ${fmt(p.pFull.totalRetPct, 1)}% | ${fmt(p.pFull.maxDDPct, 1)}% | ${fmt(p.pFull.portSharpe, 2)} | ${fmt(p.p2023.totalRetPct, 1)}% | ${p.pOos.taken} | ${fmt(p.pOos.totalRetPct, 1)}% | ${fmt(p.pOos.maxDDPct, 1)}% |`);
  }
  md.push('');

  fs.writeFileSync(REPORT_PATH, md.join('\n'), 'utf8');
  console.log(`\nReport written to ${REPORT_PATH}`);
  console.log('\n=== QUICK SUMMARY ===');
  console.log('\n[0-FEE PATTERN EDGE]');
  for (const r of idealRows) {
    console.log(`${r.label.padEnd(68)} | N=${String(r.n).padStart(5)} | Win=${fmt(r.winRate, 1).padStart(5)}% (TP=${fmt(r.tpRate, 1)}%, SL=${fmt(r.slRate, 1)}%) | Avg=${fmt(r.avgNet, 2).padStart(6)}% | PF=${fmt(r.pf, 2)}`);
  }
  console.log('\n[REALISTIC NEPSE NET]');
  for (const r of nepseRows) {
    console.log(`${r.label.padEnd(60)} | N=${String(r.n).padStart(5)} | Win=${fmt(r.winRate, 1).padStart(5)}% | Avg=${fmt(r.avgNet, 2).padStart(6)}% | PF=${fmt(r.pf, 2)} | OOS Win=${fmt(r.oosWinRate, 1)}% OOS Avg=${fmt(r.oosAvgNet, 2)}%`);
  }
  console.log('\n[SHORT SIDE 0-FEE]');
  for (const r of shortRows) {
    console.log(`${r.label.padEnd(64)} | N=${String(r.n).padStart(5)} | Win=${fmt(r.winRate, 1).padStart(5)}% | Avg=${fmt(r.avgNet, 2).padStart(6)}% | PF=${fmt(r.pf, 2)}`);
  }
}

main();
