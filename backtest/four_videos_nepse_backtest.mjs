#!/usr/bin/env node
/**
 * Deterministic 6-Year Backtest of 4 Facebook Trading Videos on NEPSE
 * ─────────────────────────────────────────────────────────────────────────────
 * Video 1 (19vA7sBU69 - AbdiKani Mohamed):
 *   AMD + FRVP POC Retest WITH full Distribution breakout above Accumulation Box
 *   + Bullish Rejection/Pin-bar Reaction at POC (SL below box/mid-manip, TP > dist high)
 *
 * Video 2 (18uzAEb39d - AbdiKani Mohamed):
 *   AMD + FRVP POC Retest WITH Tight SL right below the POC retest candle wick
 *   (instead of below manipulation low), TP at prior/distribution highs (~3.7R)
 *
 * Video 3 (1D693YYjAv - Markets Coach / Dr. David Paul):
 *   H.M. Gartley 222 (1935, p.222):
 *     - Bullish Gartley 222 (Long): Impulsive thrust up (X->A) + 3-wave pullback
 *       (A->B down, B->C bounce, C->D second leg down into 38.2%-78.6% retracement
 *       holding above X) -> Buy on bullish turn at D, SL below X (or D), TP at A / 2R.
 *     - Bearish Gartley 222 (Short / Exit Warning): Thrust down + 3-wave bounce.
 *     - Wyckoff Upthrust (Short / Exit Warning): Fakeout above resistance high that
 *       closes back below resistance.
 *
 * Video 4 (1ELThWNkam - Harlan Trades / GenWealth Gold 90% CTA):
 *   AMD + FRVP POC Retest after Aggressive Distribution outside opposite side of
 *   the consolidation box (both Bullish Long & Bearish Short/Exit Warning).
 *
 * Strictly causal (ZERO look-ahead bias). Tests BOTH:
 *   - 0% Fee Ideal Pattern Edge (no T+2 lock) vs Random Baseline
 *   - Realistic NEPSE Net Execution (T+1 Open, 0.15% slippage/leg, SEBON/DP/CGT, T+2 lock)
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
const OUT_DIR = path.join(ROOT_DIR, 'backtest', 'results_four_videos');
const REPORT_PATH = path.join(ROOT_DIR, 'backtest', 'FOUR_VIDEOS_NEPSE_BACKTEST_REPORT.md');

const FULL_START_DATE = '2020-06-01';
const BROKER_START_DATE = '2023-01-01';
const OOS_SPLIT_DATE = '2024-10-01';
const MIN_TURNOVER_20D = 1_500_000;
const NOTIONAL = 200_000;
const SLIPPAGE = 0.0015;
const SHORT_TERM_CGT = 0.075;
const RISK_FREE_RATE = 0.065;
const COOLDOWN_BARS = 5;
const PORT_SLOTS = 10;
const PORT_INIT_CAPITAL = 2_000_000;
const FRVP_BINS = 24;

function circuitThr(date) { return date >= '2026-04-01' ? 0.140 : 0.092; }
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
  return { netPct: (netPnl / buyCost) * 100, grossPct: ((rawExit - rawEntry) / rawEntry) * 100 };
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
function mean(a) { return a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0; }
function std(a) {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}
function median(a) {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
function fmt(v, d = 2) { return Number.isFinite(v) ? v.toFixed(d) : 'N/A'; }
function toCsv(rows, headers) {
  const esc = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n');
}

function calcFixedRangePOC(cs, startIdx, endIdx, numBins = FRVP_BINS) {
  let boxLow = Infinity, boxHigh = -Infinity, totalVol = 0, zeroBars = 0;
  for (let k = startIdx; k <= endIdx; k++) {
    if (cs[k].low < boxLow) boxLow = cs[k].low;
    if (cs[k].high > boxHigh) boxHigh = cs[k].high;
    totalVol += cs[k].volume;
    if (cs[k].volume <= 0) zeroBars++;
  }
  const range = boxHigh - boxLow;
  if (range <= 0 || boxLow <= 0 || totalVol <= 0 || zeroBars > (endIdx - startIdx + 1) * 0.2) return null;
  const binSize = range / numBins;
  const bins = new Float64Array(numBins);
  for (let k = startIdx; k <= endIdx; k++) {
    const b = cs[k];
    if (b.volume <= 0) continue;
    const br = b.high - b.low;
    if (br <= 1e-9) {
      bins[Math.min(numBins - 1, Math.max(0, Math.floor((b.close - boxLow) / binSize)))] += b.volume;
    } else {
      const fb = Math.max(0, Math.floor((b.low - boxLow) / binSize));
      const lb = Math.min(numBins - 1, Math.floor((b.high - boxLow) / binSize));
      for (let bi = fb; bi <= lb; bi++) {
        const bLo = boxLow + bi * binSize;
        const ov = Math.max(0, Math.min(b.high, bLo + binSize) - Math.max(b.low, bLo));
        bins[bi] += b.volume * (ov / br);
      }
    }
  }
  let maxIdx = 0, maxVol = -1;
  for (let bi = 0; bi < numBins; bi++) if (bins[bi] > maxVol) { maxVol = bins[bi]; maxIdx = bi; }
  const poc = boxLow + (maxIdx + 0.5) * binSize;
  return { boxLow, boxHigh, range, poc, pocRelPos: (poc - boxLow) / range };
}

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
    addAct(r.symbol, { date: dt, bonusPercent: Number(r.bonus_share_pct || 0) || 0, cashDividendPercent: Number(r.cash_dividend_pct || 0) || 0, rightPercent: parseRightPct(r.right_share_ratio), totalYield: (Number(r.bonus_share_pct || 0) || 0) + (Number(r.cash_dividend_pct || 0) || 0) });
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
    const adjusted = adjustPricesForCorporateActions(sorted, actionsMap[sym] || []);
    const candles = adjusted.map((c, idx) => {
      const cl = Number(c.close);
      const op = Number(c.open) || cl;
      allDatesSet.add(c.date);
      return {
        date: c.date, open: op,
        high: Math.max(Number(c.high) || cl, op, cl),
        low: Math.min(Number(c.low) || cl, op, cl),
        close: cl,
        volume: Number(sorted[idx].volume) || 0,
        turnover: Number(sorted[idx].turnover) || 0,
      };
    });
    equities.push({ sym, candles, broker: brokerBySym.get(sym) || null });
  }

  const allDates = Array.from(allDatesSet).sort();
  const idxMaps = equities.map((eq) => { const m = new Map(); eq.candles.forEach((c, i) => m.set(c.date, i)); return m; });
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
    const prev = dIdx === 0 ? 1000 : mktIdx[dIdx - 1];
    mktIdx.push(prev * (1 + (rets.length ? median(rets) : 0)));
  }
  const mktEma50 = calculateEMA(mktIdx, 50);
  const bullByDate = new Map();
  allDates.forEach((dt, i) => bullByDate.set(dt, mktEma50[i] !== null ? mktIdx[i] > mktEma50[i] : null));
  const marketDates = allDates.filter((d) => d >= FULL_START_DATE);
  console.log(`Loaded ${equities.length} equities | ${marketDates.length} sessions (${marketDates[0]} to ${marketDates[marketDates.length - 1]}) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return { equities, bullByDate, marketDates };
}

function computeBroker5(broker, dateIdx) {
  const agg = new Map();
  const start = Math.max(0, dateIdx - 4);
  for (let k = start; k <= dateIdx; k++) {
    const dayB = broker.dr[broker.dates[k]];
    if (!dayB) continue;
    for (const [br, arr] of Object.entries(dayB)) {
      const bq = Number(arr[0]) || 0, sq = Number(arr[1]) || 0;
      const prev = agg.get(br);
      if (prev) { prev.buy += bq; prev.sell += sq; } else agg.set(br, { buy: bq, sell: sq });
    }
  }
  let totB = 0, totS = 0;
  const arr = [];
  for (const x of agg.values()) { totB += x.buy; totS += x.sell; arr.push(x); }
  if (totB <= 0 || totS <= 0) return null;
  const gB = [...arr].sort((a, b) => b.buy - a.buy);
  const nB = [...arr].sort((a, b) => (b.buy - b.sell) - (a.buy - a.sell));
  const nS = [...arr].sort((a, b) => (b.sell - b.buy) - (a.sell - a.buy));
  return {
    bcr5Gross: (gB.slice(0, 5).reduce((s, x) => s + x.buy, 0) / totB) * 100,
    scr3Net: (nS.slice(0, 3).reduce((s, x) => s + Math.max(0, x.sell - x.buy), 0) / totB) * 100,
    top5NetRatio: (nB.slice(0, 5).reduce((s, x) => s + (x.buy - x.sell), 0) / totB) * 100,
  };
}

// ── Strictly Causal Signal Scanner for All 4 Videos ──────────────────────────
function scanEquity(eq, bullByDate) {
  const cs = eq.candles;
  const n = cs.length;
  const closes = cs.map((c) => c.close);
  const ema20 = calculateEMA(closes, 20);
  const ema50 = calculateEMA(closes, 50);

  const turn20 = new Float64Array(n);
  const isUpCircuit = new Uint8Array(n);
  const isDnCircuit = new Uint8Array(n);
  let tSum = 0;
  for (let i = 0; i < n; i++) {
    tSum += cs[i].turnover;
    if (i >= 20) tSum -= cs[i - 20].turnover;
    turn20[i] = tSum / Math.min(20, i + 1);
    if (i >= 1 && cs[i - 1].close > 0) {
      const chg = cs[i].close / cs[i - 1].close - 1;
      const thr = circuitThr(cs[i].date);
      if (chg >= thr) isUpCircuit[i] = 1;
      if (chg <= -thr) isDnCircuit[i] = 1;
    }
  }

  const bDateToIdx = new Map();
  if (eq.broker) eq.broker.dates.forEach((d, idx) => bDateToIdx.set(d, idx));
  const hasBrokerAccum = (i) => {
    if (!eq.broker || cs[i].date < BROKER_START_DATE) return false;
    const bi = bDateToIdx.get(cs[i].date);
    if (bi === undefined || bi < 4) return false;
    const b5 = computeBroker5(eq.broker, bi);
    return !!(b5 && b5.bcr5Gross >= 42 && b5.scr3Net < 35 && b5.top5NetRatio > 0);
  };

  // Signals per video
  const vid1DistPocSignals = [];     // Video 1 & 4 (Bullish): Accum -> Manip -> FULL Distribution (> boxHigh) -> POC pullback + bullish reaction
  const vid2TightSlSignals = [];     // Video 2: Accum -> Manip -> Break POC -> POC retest + bullish pin/reaction (SL = retest candle low!)
  const vid3GartleyBullSignals = []; // Video 3: Gartley 222 Bullish (Thrust Up X->A + 3-wave pullback A->B->C->D in 38.2-78.6% Fib)
  const vid3GartleyBearSignals = []; // Video 3: Gartley 222 Bearish (Short / Exit Warning)
  const vid3UpthrustSignals = [];    // Video 3: Wyckoff Upthrust (Short / Exit Warning)
  const vid4BearDistPocSignals = []; // Video 4 (Bearish): Accum -> Upward Manip -> FULL Bearish Dist (< boxLow) -> Pullback to POC
  const randomBaseline = [];

  // Strictly causal pivots (L=3, R=2 for responsive Gartley 3-wave swing legs; L=5, R=3 for major S/R)
  const pivots = []; // { type: 'H'|'L', idx, price }
  const majorHighs = [];

  const bullAmdSetups = [];
  const bearAmdSetups = [];
  let lastV1 = -999, lastV2 = -999, lastG3Bull = -999, lastG3Bear = -999, lastUpth = -999, lastV4Bear = -999;
  const ACC_WINS = [10, 15, 20];

  for (let i = 30; i < n; i++) {
    const c = cs[i];
    const liquid = turn20[i] >= MIN_TURNOVER_20D && c.volume > 0;
    const bullMkt = bullByDate.get(c.date) === true;
    const aboveEma50 = ema50[i] !== null && c.close > ema50[i];

    // 1. Causal Swing Pivots (L=3, R=2 -> confirmed strictly at p + 2 = i)
    const p = i - 2;
    if (p >= 3) {
      let isH = true, isL = true;
      for (let k = p - 3; k <= p + 2; k++) {
        if (k === p) continue;
        if (cs[k].high >= cs[p].high) isH = false;
        if (cs[k].low <= cs[p].low) isL = false;
      }
      if (isH) {
        if (!pivots.length || pivots[pivots.length - 1].type === 'L') pivots.push({ type: 'H', idx: p, price: cs[p].high });
        else if (cs[p].high > pivots[pivots.length - 1].price) pivots[pivots.length - 1] = { type: 'H', idx: p, price: cs[p].high };
      } else if (isL) {
        if (!pivots.length || pivots[pivots.length - 1].type === 'H') pivots.push({ type: 'L', idx: p, price: cs[p].low });
        else if (cs[p].low < pivots[pivots.length - 1].price) pivots[pivots.length - 1] = { type: 'L', idx: p, price: cs[p].low };
      }
    }
    // Major resistance highs (L=5, R=3 -> confirmed at i)
    const pm = i - 3;
    if (pm >= 5) {
      let isMH = true;
      for (let k = pm - 5; k <= pm + 3; k++) if (k !== pm && cs[k].high >= cs[pm].high) { isMH = false; break; }
      if (isMH) majorHighs.push({ idx: pm, price: cs[pm].high, tested: false });
    }

    // ── VIDEO 3A: BULLISH GARTLEY 222 (Thrust Up X->A + 3-Wave Pullback A->B->C->D) ──
    // Strictly causal: X (L), A (H), B (L), C (H) are ALREADY confirmed pivots, and current bar i forms wave D turn!
    if (liquid && c.date >= FULL_START_DATE && pivots.length >= 4 && i - lastG3Bull >= COOLDOWN_BARS) {
      const P4 = pivots[pivots.length - 1]; // C (High)
      const P3 = pivots[pivots.length - 2]; // B (Low)
      const P2 = pivots[pivots.length - 3]; // A (High)
      const P1 = pivots[pivots.length - 4]; // X (Low)
      if (P1.type === 'L' && P2.type === 'H' && P3.type === 'L' && P4.type === 'H') {
        const thrustXA = P2.price - P1.price;
        const thrustPct = P1.price > 0 ? (thrustXA / P1.price) * 100 : 0;
        const spanBars = i - P1.idx;
        // 1. Strong thrust up X->A (>= 8% rally, within reasonable 60-bar pattern window)
        if (thrustPct >= 8.0 && spanBars <= 65 && i - P4.idx <= 12) {
          // 2. Wave 1 pullback A->B retraces 20%..65% of XA
          const retB = (P2.price - P3.price) / thrustXA;
          // 3. Wave 2 bounce B->C stays below A (lower high) and retraces 25%..95% of AB
          const abLeg = P2.price - P3.price;
          const retC = abLeg > 0 ? (P4.price - P3.price) / abLeg : 0;
          if (retB >= 0.20 && retB <= 0.65 && P4.price < P2.price && retC >= 0.25 && retC <= 0.95) {
            // 4. Wave 3 pullback C->D: current bar dips below B (completing 3-wave A-B-C pullback)
            //    into the classic Gartley 38.2%..85% retracement zone of XA, holding above X,
            //    with a bullish turn candle (close > open and close > prior close or lower-wick rejection)
            let dLow = c.low;
            for (let k = P4.idx + 1; k <= i; k++) if (cs[k].low < dLow) dLow = cs[k].low;
            const retD = (P2.price - dLow) / thrustXA;
            const bullTurn = c.close > c.open && c.close > P1.price && c.low <= P3.price * 1.015;
            if (dLow < P3.price * 1.01 && dLow > P1.price * 1.005 && retD >= 0.382 && retD <= 0.85 && bullTurn) {
              lastG3Bull = i;
              vid3GartleyBullSignals.push({
                sym: eq.sym, sigIdx: i, date: c.date,
                slStruct: P1.price * 0.995,       // Classic Gartley stop below X
                slTight: dLow * 0.995,            // Tight stop below D
                tpTarget: P2.price,               // Target thrust high A
                bullMarket: bullMkt, aboveEma50,
                brokerAccum: hasBrokerAccum(i),
              });
            }
          }
        }
      }
    }

    // ── VIDEO 3B: BEARISH GARTLEY 222 (Thrust Down X->A + 3-Wave Bounce A->B->C->D) ──
    if (liquid && c.date >= FULL_START_DATE && pivots.length >= 4 && i - lastG3Bear >= COOLDOWN_BARS) {
      const P4 = pivots[pivots.length - 1]; // C (Low)
      const P3 = pivots[pivots.length - 2]; // B (High)
      const P2 = pivots[pivots.length - 3]; // A (Low)
      const P1 = pivots[pivots.length - 4]; // X (High)
      if (P1.type === 'H' && P2.type === 'L' && P3.type === 'H' && P4.type === 'L') {
        const thrustXA = P1.price - P2.price;
        const thrustPct = P1.price > 0 ? (thrustXA / P1.price) * 100 : 0;
        if (thrustPct >= 8.0 && i - P1.idx <= 65 && i - P4.idx <= 12) {
          const retB = (P3.price - P2.price) / thrustXA;
          const abLeg = P3.price - P2.price;
          const retC = abLeg > 0 ? (P3.price - P4.price) / abLeg : 0;
          if (retB >= 0.20 && retB <= 0.65 && P4.price > P2.price && retC >= 0.25 && retC <= 0.95) {
            let dHigh = c.high;
            for (let k = P4.idx + 1; k <= i; k++) if (cs[k].high > dHigh) dHigh = cs[k].high;
            const retD = (dHigh - P2.price) / thrustXA;
            const bearTurn = c.close < c.open && c.close < P1.price && c.high >= P3.price * 0.985;
            if (dHigh > P3.price * 0.99 && dHigh < P1.price * 0.995 && retD >= 0.382 && retD <= 0.85 && bearTurn) {
              lastG3Bear = i;
              vid3GartleyBearSignals.push({
                sym: eq.sym, sigIdx: i, date: c.date,
                slStruct: P1.price * 1.005,
                tpTarget: P2.price,
                bullMarket: bullMkt,
              });
            }
          }
        }
      }
    }

    // ── VIDEO 3C: WYCKOFF UPTHRUST (False breakout above major resistance high, closes back below) ──
    if (liquid && c.date >= FULL_START_DATE && i - lastUpth >= COOLDOWN_BARS) {
      for (let m = majorHighs.length - 1; m >= Math.max(0, majorHighs.length - 4); m--) {
        const mh = majorHighs[m];
        if (mh.tested || i - mh.idx > 50 || i - mh.idx < 5) continue;
        const barRng = c.high - c.low;
        const upperWick = c.high - Math.max(c.open, c.close);
        if (c.high > mh.price * 1.003 && c.close < mh.price * 0.998 && barRng > 0 && upperWick / barRng >= 0.35) {
          mh.tested = true;
          lastUpth = i;
          vid3UpthrustSignals.push({
            sym: eq.sym, sigIdx: i, date: c.date,
            slStruct: c.high * 1.005,
            tpTarget: c.close * 0.90,
            bullMarket: bullMkt,
          });
          break;
        }
      }
    }

    // ── VIDEOS 1, 2, 4: AMD + FRVP POC RETEST VARIANTS ───────────────────────
    for (let s = bullAmdSetups.length - 1; s >= 0; s--) {
      const st = bullAmdSetups[s];
      const age = i - st.manipIdx;
      if (age > 22 || c.close < st.boxLow * 0.85) { bullAmdSetups.splice(s, 1); continue; }

      if (st.stage === 'MANIP') {
        if (c.low < st.manipLow) st.manipLow = c.low;
        if (c.close > st.poc) {
          st.stage = 'BROKE_POC';
          st.brokePocIdx = i;
          st.distHigh = c.high;
          if (c.close > st.boxHigh) st.brokeBoxHigh = true;
        } else if (age >= 7) {
          bullAmdSetups.splice(s, 1);
        }
      } else if (st.stage === 'BROKE_POC') {
        if (c.close < st.manipLow) { bullAmdSetups.splice(s, 1); continue; }
        if (c.high > st.distHigh) st.distHigh = c.high;
        if (c.close > st.boxHigh) st.brokeBoxHigh = true;
        if (i - st.brokePocIdx > 12) { bullAmdSetups.splice(s, 1); continue; }

        // Check POC Retest + Bullish Reaction / Rejection Candle (lower wick or bullish close holding POC)
        const barRng = c.high - c.low;
        const lowerWick = Math.min(c.open, c.close) - c.low;
        const bullishReaction = (c.close > c.open) || (barRng > 0 && lowerWick / barRng >= 0.40 && c.close >= st.poc * 0.995);
        const touchedPoc = c.low <= st.poc * 1.015 && c.close >= st.poc * 0.995 && c.close > st.manipLow;

        if (touchedPoc && bullishReaction && c.date >= FULL_START_DATE && liquid) {
          const brAcc = hasBrokerAccum(i);
          // Video 2: Tight SL below retest candle wick (doesn't require full boxHigh breakout)
          if (i - lastV2 >= COOLDOWN_BARS) {
            lastV2 = i;
            vid2TightSlSignals.push({
              sym: eq.sym, sigIdx: i, date: c.date,
              slStruct: c.low * 0.995,      // Video 2 exact: stop below deepest wick of POC retest candle!
              slManip: st.manipLow * 0.995,
              tpTarget: Math.max(st.boxHigh, st.distHigh),
              bullMarket: bullMkt, aboveEma50, brokerAccum: brAcc,
            });
          }
          // Video 1 & 4 (Bullish): Requires FULL Distribution breakout above Accumulation boxHigh first!
          if (st.brokeBoxHigh && i - lastV1 >= COOLDOWN_BARS) {
            lastV1 = i;
            vid1DistPocSignals.push({
              sym: eq.sym, sigIdx: i, date: c.date,
              slStruct: st.boxLow * 0.995,  // Video 1/4: SL below box / mid-manip
              slManip: st.manipLow * 0.995,
              tpTarget: st.distHigh * 1.03, // Target new highs above distribution high
              bullMarket: bullMkt, aboveEma50, brokerAccum: brAcc,
            });
          }
          bullAmdSetups.splice(s, 1);
        }
      }
    }

    // Bearish Video 4 (Accum -> Upward Manip -> Full Bearish Distribution < boxLow -> Pullback to POC)
    for (let s = bearAmdSetups.length - 1; s >= 0; s--) {
      const st = bearAmdSetups[s];
      const age = i - st.manipIdx;
      if (age > 22 || c.close > st.boxHigh * 1.15) { bearAmdSetups.splice(s, 1); continue; }
      if (st.stage === 'MANIP') {
        if (c.high > st.manipHigh) st.manipHigh = c.high;
        if (c.close < st.poc) {
          st.stage = 'BROKE_POC';
          st.brokePocIdx = i;
          st.distLow = c.low;
          if (c.close < st.boxLow) st.brokeBoxLow = true;
        } else if (age >= 7) bearAmdSetups.splice(s, 1);
      } else if (st.stage === 'BROKE_POC') {
        if (c.close > st.manipHigh) { bearAmdSetups.splice(s, 1); continue; }
        if (c.low < st.distLow) st.distLow = c.low;
        if (c.close < st.boxLow) st.brokeBoxLow = true;
        if (i - st.brokePocIdx > 12) { bearAmdSetups.splice(s, 1); continue; }
        if (st.brokeBoxLow && c.high >= st.poc * 0.985 && c.close <= st.poc * 1.005 && c.close < st.manipHigh) {
          if (c.date >= FULL_START_DATE && liquid && i - lastV4Bear >= COOLDOWN_BARS) {
            lastV4Bear = i;
            vid4BearDistPocSignals.push({
              sym: eq.sym, sigIdx: i, date: c.date,
              slStruct: st.boxHigh * 1.005,
              tpTarget: st.distLow * 0.97,
              bullMarket: bullMkt,
            });
          }
          bearAmdSetups.splice(s, 1);
        }
      }
    }

    // Detect new Accumulation -> Manipulation sweeps
    if (liquid && c.date >= '2020-04-01') {
      for (const W of ACC_WINS) {
        if (i < W + 5) continue;
        let bLo = Infinity, bHi = -Infinity;
        for (let k = i - W; k <= i - 1; k++) {
          if (cs[k].low < bLo) bLo = cs[k].low;
          if (cs[k].high > bHi) bHi = cs[k].high;
        }
        if (bLo <= 0) continue;
        const rPct = ((bHi - bLo) / bLo) * 100;
        if (rPct < 3.0 || rPct > 20.0) continue;
        if (Math.abs(cs[i - 1].close - cs[i - W].open) / (bHi - bLo) > 0.65) continue;

        const isBull = c.low < bLo * 0.998 && c.low >= bLo * 0.85;
        const isBear = c.high > bHi * 1.002 && c.high <= bHi * 1.15;
        if (!isBull && !isBear) continue;

        const frvp = calcFixedRangePOC(cs, i - W, i - 1, FRVP_BINS);
        if (!frvp || frvp.pocRelPos < 0.12 || frvp.pocRelPos > 0.88) continue;

        if (isBull && !bullAmdSetups.some((x) => i - x.manipIdx <= 2)) {
          bullAmdSetups.push({
            boxLow: frvp.boxLow, boxHigh: frvp.boxHigh, poc: frvp.poc,
            manipLow: c.low, manipIdx: i, distHigh: c.high,
            brokeBoxHigh: c.close > frvp.boxHigh,
            stage: c.close > frvp.poc ? 'BROKE_POC' : 'MANIP',
            brokePocIdx: c.close > frvp.poc ? i : -1,
          });
        }
        if (isBear && !bearAmdSetups.some((x) => i - x.manipIdx <= 2)) {
          bearAmdSetups.push({
            boxLow: frvp.boxLow, boxHigh: frvp.boxHigh, poc: frvp.poc,
            manipHigh: c.high, manipIdx: i, distLow: c.low,
            brokeBoxLow: c.close < frvp.boxLow,
            stage: c.close < frvp.poc ? 'BROKE_POC' : 'MANIP',
            brokePocIdx: c.close < frvp.poc ? i : -1,
          });
        }
      }
    }

    if (c.date >= FULL_START_DATE && liquid && i % 10 === 0) {
      randomBaseline.push({ sym: eq.sym, sigIdx: i, date: c.date, slStruct: c.close * 0.93, tpTarget: c.close * 1.14, bullMarket: bullMkt });
    }
  }

  return {
    vid1DistPocSignals, vid2TightSlSignals,
    vid3GartleyBullSignals, vid3GartleyBearSignals, vid3UpthrustSignals,
    vid4BearDistPocSignals, randomBaseline,
    isUpCircuit, isDnCircuit,
  };
}

function getValidEntryIdx(cs, isUpCircuit, sigIdx) {
  const ei = sigIdx + 1;
  if (ei >= cs.length) return -1;
  const open = cs[ei].open;
  if (!open || open <= 0 || cs[ei].volume <= 0) return -1;
  if (cs[sigIdx].close > 0 && open >= cs[sigIdx].close * (1 + circuitThr(cs[ei].date))) return -1;
  if (isUpCircuit[ei] && cs[ei].low >= cs[ei].high * 0.999) return -1;
  return ei;
}

function simLong(eq, scan, sig, opts) {
  const { mode = 'STRUCT', rr = 2.0, slPct = 8, tpPct = 20, maxHold = 30, realisticNepse = true, slKey = 'slStruct' } = opts;
  const cs = eq.candles;
  const ei = getValidEntryIdx(cs, scan.isUpCircuit, sig.sigIdx);
  if (ei < 0) return null;
  const entry = cs[ei].open;

  let sl, tp;
  if (mode === 'FIXED_PCT') {
    sl = entry * (1 - slPct / 100);
    tp = entry * (1 + tpPct / 100);
  } else {
    sl = sig[slKey];
    const risk = entry - sl;
    const riskPct = (risk / entry) * 100;
    if (risk <= 0 || riskPct < 0.8 || riskPct > 22.0) return null;
    if (mode === 'FIXED_RR') tp = entry + risk * rr;
    else {
      tp = sig.tpTarget;
      if (!tp || (tp - entry) / risk < 1.0) tp = entry + risk * 1.5;
    }
  }

  const startCheck = realisticNepse ? ei + 2 : ei + 1;
  const endIdx = Math.min(cs.length - 1, ei + maxHold);
  let exitIdx = -1, exitPrice = null, exitReason = 'TIME';

  for (let i = startCheck; i <= endIdx; i++) {
    const bar = cs[i];
    if (realisticNepse && ((scan.isDnCircuit[i] && bar.high <= bar.low * 1.001) || bar.volume <= 0)) continue;
    if (bar.low <= sl) { exitIdx = i; exitPrice = Math.min(sl, bar.open > 0 ? bar.open : sl); exitReason = 'SL'; break; }
    if (bar.high >= tp) { exitIdx = i; exitPrice = Math.max(tp, bar.open > tp ? bar.open : tp); exitReason = 'TP'; break; }
  }
  if (exitIdx < 0) {
    for (let i = endIdx; i < cs.length; i++) {
      if (realisticNepse && ((scan.isDnCircuit[i] && cs[i].high <= cs[i].low * 1.001) || cs[i].volume <= 0)) continue;
      exitIdx = i; exitPrice = cs[i].close; break;
    }
  }
  if (exitIdx < 0 || !exitPrice) return null;

  const grossPct = ((exitPrice - entry) / entry) * 100;
  let netPct = grossPct;
  if (realisticNepse) {
    const r = calcNetReturn(entry, exitPrice);
    if (!r) return null;
    netPct = r.netPct;
  }
  return {
    sym: eq.sym, sigDate: sig.date, entryDate: cs[ei].date, exitDate: cs[exitIdx].date,
    holdDays: exitIdx - ei, exitReason, netPct, grossPct,
    plannedRR: (tp - entry) / Math.max(1e-6, entry - sl),
  };
}

function simShort0Fee(eq, sig, opts) {
  const { mode = 'STRUCT', rr = 2.0, maxHold = 30 } = opts;
  const cs = eq.candles;
  const ei = sig.sigIdx + 1;
  if (ei >= cs.length) return null;
  const entry = cs[ei].open;
  if (!entry || entry <= 0) return null;
  const sl = sig.slStruct;
  const risk = sl - entry;
  const riskPct = (risk / entry) * 100;
  if (risk <= 0 || riskPct < 0.8 || riskPct > 22.0) return null;
  let tp = mode === 'FIXED_RR' ? entry - risk * rr : sig.tpTarget;
  if (!tp || (entry - tp) / risk < 1.0) tp = entry - risk * 1.5;
  if (tp <= 0) return null;

  const endIdx = Math.min(cs.length - 1, ei + maxHold);
  let exitIdx = -1, exitPrice = null, exitReason = 'TIME';
  for (let i = ei + 1; i <= endIdx; i++) {
    const bar = cs[i];
    if (bar.high >= sl) { exitIdx = i; exitPrice = Math.max(sl, bar.open); exitReason = 'SL'; break; }
    if (bar.low <= tp) { exitIdx = i; exitPrice = Math.min(tp, bar.open < tp ? bar.open : tp); exitReason = 'TP'; break; }
  }
  if (exitIdx < 0) { exitIdx = endIdx; exitPrice = cs[endIdx].close; }
  const grossPct = ((entry - exitPrice) / entry) * 100;
  return { sym: eq.sym, sigDate: sig.date, entryDate: cs[ei].date, exitDate: cs[exitIdx].date, holdDays: exitIdx - ei, exitReason, netPct: grossPct, grossPct };
}

function summarize(label, trades) {
  if (!trades.length) return { label, n: 0, winRate: 0, tpRate: 0, slRate: 0, avgNet: 0, medNet: 0, pf: 0, avgRR: 0, avgHold: 0, sharpe: 0, oosN: 0, oosWinRate: 0, oosAvgNet: 0, oosPf: 0 };
  const rets = trades.map((t) => t.netPct);
  const wins = rets.filter((r) => r > 0);
  const losses = rets.filter((r) => r <= 0);
  const sumW = wins.reduce((a, b) => a + b, 0);
  const sumL = Math.abs(losses.reduce((a, b) => a + b, 0));
  const avg = mean(rets), sd = std(rets), avgHold = Math.max(1, mean(trades.map((t) => t.holdDays)));
  const sharpe = sd > 0 ? ((avg - (RISK_FREE_RATE * 100) / (252 / avgHold)) / sd) * Math.sqrt(252 / avgHold) : 0;

  const oos = trades.filter((t) => t.sigDate >= OOS_SPLIT_DATE);
  const oosR = oos.map((t) => t.netPct);
  const oW = oosR.filter((r) => r > 0), oL = oosR.filter((r) => r <= 0);
  const oSW = oW.reduce((a, b) => a + b, 0), oSL = Math.abs(oL.reduce((a, b) => a + b, 0));
  return {
    label, n: trades.length,
    winRate: (wins.length / trades.length) * 100,
    tpRate: (trades.filter((t) => t.exitReason === 'TP').length / trades.length) * 100,
    slRate: (trades.filter((t) => t.exitReason === 'SL').length / trades.length) * 100,
    avgNet: avg, medNet: median(rets),
    pf: sumL > 0 ? sumW / sumL : (sumW > 0 ? 99 : 0),
    avgRR: mean(trades.map((t) => t.plannedRR || 0)),
    avgHold, sharpe,
    oosN: oos.length,
    oosWinRate: oos.length ? (oW.length / oos.length) * 100 : 0,
    oosAvgNet: oos.length ? mean(oosR) : 0,
    oosPf: oSL > 0 ? oSW / oSL : (oSW > 0 ? 99 : 0),
  };
}

function simPortfolio(trades, marketDates, startDate) {
  const dates = marketDates.filter((d) => d >= startDate);
  if (!dates.length || !trades.length) return { taken: 0, retPct: 0, maxDD: 0 };
  const byEntry = new Map();
  for (const t of trades.filter((x) => x.entryDate >= startDate).sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.sym.localeCompare(b.sym))) {
    if (!byEntry.has(t.entryDate)) byEntry.set(t.entryDate, []);
    byEntry.get(t.entryDate).push(t);
  }
  let cash = PORT_INIT_CAPITAL, peak = PORT_INIT_CAPITAL, maxDD = 0, taken = 0;
  const openPos = [];
  for (const d of dates) {
    for (let k = openPos.length - 1; k >= 0; k--) {
      if (openPos[k].exitDate <= d) { cash += openPos[k].alloc * (1 + openPos[k].netPct / 100); openPos.splice(k, 1); }
    }
    for (const t of (byEntry.get(d) || [])) {
      if (openPos.length >= PORT_SLOTS) break;
      if (openPos.some((p) => p.sym === t.sym)) continue;
      const alloc = Math.min(cash, PORT_INIT_CAPITAL / PORT_SLOTS);
      if (alloc < 25_000) break;
      cash -= alloc; openPos.push({ exitDate: t.exitDate, sym: t.sym, alloc, netPct: t.netPct }); taken++;
    }
    const eq = cash + openPos.reduce((s, p) => s + p.alloc, 0);
    if (eq > peak) peak = eq;
    maxDD = Math.max(maxDD, peak > 0 ? ((peak - eq) / peak) * 100 : 0);
  }
  for (const p of openPos) cash += p.alloc * (1 + p.netPct / 100);
  return { taken, retPct: ((cash / PORT_INIT_CAPITAL) - 1) * 100, maxDD };
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { equities, bullByDate, marketDates } = loadDataset();
  const scans = new Map();
  let cV1 = 0, cV2 = 0, cG3B = 0, cG3S = 0, cUp = 0, cV4S = 0;
  for (const eq of equities) {
    const s = scanEquity(eq, bullByDate);
    scans.set(eq.sym, s);
    cV1 += s.vid1DistPocSignals.length;
    cV2 += s.vid2TightSlSignals.length;
    cG3B += s.vid3GartleyBullSignals.length;
    cG3S += s.vid3GartleyBearSignals.length;
    cUp += s.vid3UpthrustSignals.length;
    cV4S += s.vid4BearDistPocSignals.length;
  }
  console.log(`Detected Signals -> Vid1/4 Bull Dist+POC: ${cV1} | Vid2 Tight-SL POC: ${cV2} | Vid3 Gartley222 Bull: ${cG3B} | Vid3 Gartley222 Bear: ${cG3S} | Vid3 Wyckoff Upthrust: ${cUp} | Vid4 Bear Dist+POC: ${cV4S}`);

  const runLong = (sigKey, filterFn, opts) => {
    const out = [];
    for (const eq of equities) {
      const sc = scans.get(eq.sym);
      for (const sig of sc[sigKey]) {
        if (!filterFn(sig)) continue;
        const tr = simLong(eq, sc, sig, opts);
        if (tr) out.push(tr);
      }
    }
    return out;
  };
  const runShort = (sigKey, opts) => {
    const out = [];
    for (const eq of equities) {
      for (const sig of scans.get(eq.sym)[sigKey]) {
        const tr = simShort0Fee(eq, sig, opts);
        if (tr) out.push(tr);
      }
    }
    return out;
  };

  // 1. 0% Fee Pure Pattern Edge Comparison
  const idealSpecs = [
    ['Baseline: Random Liquid Stock (2.0R, 0-Fee)', 'randomBaseline', () => true, { mode: 'FIXED_RR', rr: 2.0, maxHold: 35, realisticNepse: false }],
    ['Video 1 & 4 (Bull): Full Distribution + POC Pullback (Struct SL/TP, 0-Fee)', 'vid1DistPocSignals', () => true, { mode: 'STRUCT', maxHold: 35, realisticNepse: false }],
    ['Video 1 & 4 (Bull): Full Distribution + POC Pullback (2.0R, 0-Fee)', 'vid1DistPocSignals', () => true, { mode: 'FIXED_RR', rr: 2.0, maxHold: 35, realisticNepse: false }],
    ['Video 2: AMD + POC Retest w/ Tight Wick SL (Struct TP, 0-Fee)', 'vid2TightSlSignals', () => true, { mode: 'STRUCT', maxHold: 30, realisticNepse: false }],
    ['Video 2: AMD + POC Retest w/ Tight Wick SL (3.7R Video Target, 0-Fee)', 'vid2TightSlSignals', () => true, { mode: 'FIXED_RR', rr: 3.7, maxHold: 40, realisticNepse: false }],
    ['Video 3: Gartley 222 Bullish (SL below X, TP at Thrust High A, 0-Fee)', 'vid3GartleyBullSignals', () => true, { mode: 'STRUCT', maxHold: 40, realisticNepse: false }],
    ['Video 3: Gartley 222 Bullish (Tight SL below D, TP at High A, 0-Fee)', 'vid3GartleyBullSignals', () => true, { mode: 'STRUCT', maxHold: 40, realisticNepse: false, slKey: 'slTight' }],
    ['Video 3: Gartley 222 Bullish (2.0R Target, 0-Fee)', 'vid3GartleyBullSignals', () => true, { mode: 'FIXED_RR', rr: 2.0, maxHold: 40, realisticNepse: false }],
  ];
  const idealRows = idealSpecs.map(([lbl, k, fn, o]) => summarize(lbl, runLong(k, fn, o)));

  // 2. Realistic NEPSE Execution (T+1 Open, Fees, CGT, T+2 Lock, Circuit Guards)
  const nepseSpecs = [
    ['NEPSE Baseline: Random Liquid (8% SL / 20% TP / 20d)', 'randomBaseline', () => true, { mode: 'FIXED_PCT', slPct: 8, tpPct: 20, maxHold: 20, realisticNepse: true }],
    ['Video 1 & 4 (Bull): Full Dist + POC Pullback (Struct SL/TP)', 'vid1DistPocSignals', () => true, { mode: 'STRUCT', maxHold: 35, realisticNepse: true }],
    ['Video 1 & 4 (Bull): Full Dist + POC Pullback (8/20/20d Swing)', 'vid1DistPocSignals', () => true, { mode: 'FIXED_PCT', slPct: 8, tpPct: 20, maxHold: 20, realisticNepse: true }],
    ['Video 2: AMD + POC w/ Tight Wick SL (Struct TP)', 'vid2TightSlSignals', () => true, { mode: 'STRUCT', maxHold: 30, realisticNepse: true }],
    ['Video 2: AMD + POC w/ Tight Wick SL (3.7R Target)', 'vid2TightSlSignals', () => true, { mode: 'FIXED_RR', rr: 3.7, maxHold: 40, realisticNepse: true }],
    ['Video 3: Gartley 222 Bullish (SL < X, TP = High A)', 'vid3GartleyBullSignals', () => true, { mode: 'STRUCT', maxHold: 40, realisticNepse: true }],
    ['Video 3: Gartley 222 Bullish (Tight SL < D, TP = High A)', 'vid3GartleyBullSignals', () => true, { mode: 'STRUCT', maxHold: 40, realisticNepse: true, slKey: 'slTight' }],
    ['Video 3: Gartley 222 Bullish (8% SL / 20% TP / 20d Swing)', 'vid3GartleyBullSignals', () => true, { mode: 'FIXED_PCT', slPct: 8, tpPct: 20, maxHold: 20, realisticNepse: true }],
    ['Video 3: Gartley 222 Bullish + Uptrend (>EMA50)', 'vid3GartleyBullSignals', (s) => s.aboveEma50, { mode: 'STRUCT', maxHold: 40, realisticNepse: true }],
    ['Video 3: Gartley 222 Bullish + NEPSE Bull Regime', 'vid3GartleyBullSignals', (s) => s.bullMarket, { mode: 'STRUCT', maxHold: 40, realisticNepse: true }],
    ['Video 3: Gartley 222 Bullish + Broker Accum (2023+)', 'vid3GartleyBullSignals', (s) => s.brokerAccum, { mode: 'STRUCT', maxHold: 40, realisticNepse: true }],
  ];
  const nepseRows = [];
  const portRows = [];
  for (const [lbl, k, fn, o] of nepseSpecs) {
    const trs = runLong(k, fn, o);
    nepseRows.push(summarize(lbl, trs));
    const p6 = simPortfolio(trs, marketDates, FULL_START_DATE);
    const pO = simPortfolio(trs, marketDates, OOS_SPLIT_DATE);
    portRows.push({ label: lbl, p6, pO });
  }

  // 3. Bearish / Short Side (0-Fee Short Winrate + NEPSE Long-Holder Forward Return Warning)
  const shortRows = [
    summarize('Video 3: Gartley 222 Bearish Short (SL > X, TP = Low A, 0-Fee)', runShort('vid3GartleyBearSignals', { mode: 'STRUCT', maxHold: 40 })),
    summarize('Video 3: Wyckoff Upthrust Short (SL > Wick, 2.0R, 0-Fee)', runShort('vid3UpthrustSignals', { mode: 'FIXED_RR', rr: 2.0, maxHold: 30 })),
    summarize('Video 4 (Bear): Full Bear Dist + POC Pullback Short (Struct, 0-Fee)', runShort('vid4BearDistPocSignals', { mode: 'STRUCT', maxHold: 35 })),
  ];

  // Forward 5d/10d/20d return for NEPSE long holders when bearish warning fires
  const warnRows = [];
  for (const [lbl, key] of [
    ['Baseline: All Liquid Stocks (Long Forward)', 'randomBaseline'],
    ['Video 3: Bearish Gartley 222 (Long Holder Forward)', 'vid3GartleyBearSignals'],
    ['Video 3: Wyckoff Upthrust (Long Holder Forward)', 'vid3UpthrustSignals'],
    ['Video 4: Bearish Dist + POC Pullback (Long Holder Forward)', 'vid4BearDistPocSignals'],
  ]) {
    const h5 = [], h10 = [], h20 = [];
    for (const eq of equities) {
      const sc = scans.get(eq.sym);
      const cs = eq.candles;
      for (const sig of sc[key]) {
        const ei = getValidEntryIdx(cs, sc.isUpCircuit, sig.sigIdx);
        if (ei < 0) continue;
        const entry = cs[ei].open;
        if (ei + 5 < cs.length) { const r = calcNetReturn(entry, cs[ei + 5].close); if (r) h5.push(r.netPct); }
        if (ei + 10 < cs.length) { const r = calcNetReturn(entry, cs[ei + 10].close); if (r) h10.push(r.netPct); }
        if (ei + 20 < cs.length) { const r = calcNetReturn(entry, cs[ei + 20].close); if (r) h20.push(r.netPct); }
      }
    }
    const wr = (a) => a.length ? (a.filter((x) => x > 0).length / a.length) * 100 : 0;
    warnRows.push({ label: lbl, n: h20.length, avg5: mean(h5), avg10: mean(h10), avg20: mean(h20), wr20: wr(h20) });
  }

  // Write Report & CSVs
  const hdrs = ['label', 'n', 'winRate', 'tpRate', 'slRate', 'avgNet', 'medNet', 'pf', 'avgRR', 'avgHold', 'sharpe', 'oosN', 'oosWinRate', 'oosAvgNet', 'oosPf'];
  fs.writeFileSync(path.join(OUT_DIR, 'ideal_0fee.csv'), toCsv(idealRows, hdrs));
  fs.writeFileSync(path.join(OUT_DIR, 'nepse_realistic.csv'), toCsv(nepseRows, hdrs));
  fs.writeFileSync(path.join(OUT_DIR, 'short_0fee.csv'), toCsv(shortRows, hdrs));

  const md = [];
  md.push('# 6-Year NEPSE Backtest: 4 Facebook Trading Videos Comparison');
  md.push('');
  md.push(`- **Dataset:** ${equities.length} liquid pure NEPSE equities (\`${FULL_START_DATE}\` to \`${marketDates[marketDates.length - 1]}\`, ${marketDates.length} sessions) | **Blind OOS:** \`${OOS_SPLIT_DATE}+\``);
  md.push(`- **Signals Detected:** Video 1/4 Bull Dist+POC: **${cV1}** | Video 2 Tight-SL POC: **${cV2}** | Video 3 Gartley 222 Bull: **${cG3B}** | Video 3 Gartley 222 Bear: **${cG3S}** | Video 3 Wyckoff Upthrust: **${cUp}** | Video 4 Bear Dist+POC: **${cV4S}**`);
  md.push('');
  md.push('## 1. Pure Pattern Edge (0% Fees, No T+2 Lock)');
  md.push('| Strategy | N | Win% | TP% | SL% | Avg% | Med% | PF | Avg R:R | OOS Win% | OOS Avg% |');
  md.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of idealRows) md.push(`| ${r.label} | ${r.n} | ${fmt(r.winRate, 1)}% | ${fmt(r.tpRate, 1)}% | ${fmt(r.slRate, 1)}% | ${fmt(r.avgNet, 2)}% | ${fmt(r.medNet, 2)}% | ${fmt(r.pf, 2)} | ${fmt(r.avgRR, 2)} | ${fmt(r.oosWinRate, 1)}% | ${fmt(r.oosAvgNet, 2)}% |`);
  md.push('');
  md.push('## 2. Realistic NEPSE Net Execution (T+1 Open, Fees, CGT, T+2 Lock)');
  md.push('| Strategy | N | Win% | TP% | SL% | Avg Net% | Med% | PF | Hold(d) | Sharpe | OOS N | OOS Win% | OOS Net% | 6Yr Port% | OOS Port% |');
  md.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  nepseRows.forEach((r, idx) => {
    const p = portRows[idx];
    md.push(`| ${r.label} | ${r.n} | ${fmt(r.winRate, 1)}% | ${fmt(r.tpRate, 1)}% | ${fmt(r.slRate, 1)}% | ${fmt(r.avgNet, 2)}% | ${fmt(r.medNet, 2)}% | ${fmt(r.pf, 2)} | ${fmt(r.avgHold, 1)} | ${fmt(r.sharpe, 2)} | ${r.oosN} | ${fmt(r.oosWinRate, 1)}% | ${fmt(r.oosAvgNet, 2)}% | ${fmt(p.p6.retPct, 1)}% | ${fmt(p.pO.retPct, 1)}% |`);
  });
  md.push('');
  md.push('## 3. Bearish / Short Side (0% Fee Theoretical Short)');
  md.push('| Strategy | N | Win% | TP% | SL% | Avg% | PF | OOS Win% | OOS Avg% |');
  md.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of shortRows) md.push(`| ${r.label} | ${r.n} | ${fmt(r.winRate, 1)}% | ${fmt(r.tpRate, 1)}% | ${fmt(r.slRate, 1)}% | ${fmt(r.avgNet, 2)}% | ${fmt(r.pf, 2)} | ${fmt(r.oosWinRate, 1)}% | ${fmt(r.oosAvgNet, 2)}% |`);
  md.push('');
  md.push('## 4. Bearish Pattern as NEPSE Exit / Avoid Warning (Forward Long Net Returns)');
  md.push('| Warning Signal | N | 5d Avg% | 10d Avg% | 20d Avg% | 20d Win% |');
  md.push('|---|---:|---:|---:|---:|---:|');
  for (const w of warnRows) md.push(`| ${w.label} | ${w.n} | ${fmt(w.avg5, 2)}% | ${fmt(w.avg10, 2)}% | ${fmt(w.avg20, 2)}% | ${fmt(w.wr20, 1)}% |`);

  fs.writeFileSync(REPORT_PATH, md.join('\n'), 'utf8');
  console.log(`\nReport written to ${REPORT_PATH}\n`);
  console.log('[0-FEE PATTERN EDGE]');
  for (const r of idealRows) console.log(`${r.label.padEnd(74)} | N=${String(r.n).padStart(5)} | Win=${fmt(r.winRate, 1).padStart(5)}% | Avg=${fmt(r.avgNet, 2).padStart(6)}% | PF=${fmt(r.pf, 2)} | OOS=${fmt(r.oosWinRate, 1)}% (${fmt(r.oosAvgNet, 2)}%)`);
  console.log('\n[REALISTIC NEPSE NET]');
  nepseRows.forEach((r, idx) => console.log(`${r.label.padEnd(60)} | N=${String(r.n).padStart(5)} | Win=${fmt(r.winRate, 1).padStart(5)}% | Avg=${fmt(r.avgNet, 2).padStart(6)}% | PF=${fmt(r.pf, 2)} | OOS=${fmt(r.oosWinRate, 1)}% (${fmt(r.oosAvgNet, 2)}%) | 6YrPort=${fmt(portRows[idx].p6.retPct, 1)}%`));
  console.log('\n[SHORT SIDE 0-FEE]');
  for (const r of shortRows) console.log(`${r.label.padEnd(66)} | N=${String(r.n).padStart(5)} | Win=${fmt(r.winRate, 1).padStart(5)}% | Avg=${fmt(r.avgNet, 2).padStart(6)}% | PF=${fmt(r.pf, 2)}`);
  console.log('\n[NEPSE EXIT WARNING — FORWARD LONG RETURNS]');
  for (const w of warnRows) console.log(`${w.label.padEnd(56)} | N=${String(w.n).padStart(5)} | 5d=${fmt(w.avg5, 2)}% | 10d=${fmt(w.avg10, 2)}% | 20d=${fmt(w.avg20, 2)}% (Win=${fmt(w.wr20, 1)}%)`);
}

main();
