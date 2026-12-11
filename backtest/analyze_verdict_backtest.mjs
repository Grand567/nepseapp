#!/usr/bin/env node
/**
 * Verdict-Level Backtest: OLD /analyze Verdict Tree vs. NEW Validated /analyze Verdict Tree
 * -----------------------------------------------------------------------------------------
 * Replays both verdict trees across 278 pure NEPSE equities (2023-01-01 to 2026-11-10,
 * sampled every 5 trading sessions for clean forward-window statistics, plus Blind OOS
 * 2024-10-01 to 2026-11-10).
 *
 * Forward return = exact T+1 Open entry -> T+21 Close exit (20 sessions) net of
 * 5-tier SEBON brokerage, 0.015% SEBON fee, Rs. 25 DP charge, and 7.5% short-term CGT
 * (corporate-action-adjusted OHLCV, skipping circuit-locked T+1 opens).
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
import { evaluateEmpiricalStockPrediction } from '../src/utils/empiricalDotPredictor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const DB_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'drabyashree_ledger.db');
const HIST_GZ_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'nepse-6year-market-history.json.gz');
const DIVS_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'nepse_all_dividends.json');
const ALLTIME_DIR = path.join(ROOT_DIR, 'proxy', 'data', 'broker_alltime');
const OUT_DIR = path.join(ROOT_DIR, 'backtest', 'results_analyze_verdict');

const SHORT_TERM_CGT_RATE = 0.075;
const SAMPLE_NOTIONAL = 200_000;

function calcNet20dReturnPct(entryOpen, exitClose) {
  if (!entryOpen || !exitClose || entryOpen <= 0 || exitClose <= 0) return null;
  const qty = Math.max(10, Math.floor(SAMPLE_NOTIONAL / entryOpen));
  const buyGross = qty * entryOpen;
  const sellGross = qty * exitClose;
  const legFee = (amt, isSell) => {
    let rate = 0.0024;
    if (amt <= 50_000) rate = 0.0036;
    else if (amt <= 500_000) rate = 0.0033;
    else if (amt <= 2_000_000) rate = 0.0031;
    else if (amt <= 10_000_000) rate = 0.0027;
    return Math.max(10, amt * rate) + amt * 0.00015 + (isSell ? 25 : 0);
  };
  const buyCost = buyGross + legFee(buyGross, false);
  const sellNetPreCgt = sellGross - legFee(sellGross, true);
  const preCgtPnl = sellNetPreCgt - buyCost;
  const cgt = Math.max(0, preCgtPnl) * SHORT_TERM_CGT_RATE;
  const netPnl = preCgtPnl - cgt;
  return (netPnl / buyCost) * 100;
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

function rankPctMap(valMap) {
  const arr = [];
  for (const [k, v] of valMap.entries()) {
    if (Number.isFinite(v)) arr.push([k, v]);
  }
  arr.sort((a, b) => a[1] - b[1]);
  const n = arr.length;
  const out = new Map();
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && arr[j + 1][1] === arr[i][1]) j++;
    const pct = ((i + j) / 2 + 1) / n;
    for (let k = i; k <= j; k++) out.set(arr[k][0], pct);
    i = j + 1;
  }
  return out;
}

function loadMergedData() {
  const t0 = Date.now();
  const db = new Database(DB_PATH, { readonly: true });

  const fundMap = {};
  for (const r of db.prepare(`SELECT UPPER(TRIM(symbol)) AS symbol, TRIM(sector) AS sector, eps_ttm, roe_pct, npl_pct FROM scrip_fundamentals`).all()) {
    fundMap[r.symbol] = {
      sector: r.sector === 'Hydropower' ? 'Hydro Power' : (r.sector || 'Unknown'),
      eps: r.eps_ttm,
      roe: r.roe_pct,
      npl: r.npl_pct,
    };
  }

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
    const right = parseRightPct(r.right_share_ratio);
    addAct(r.symbol, { date: dt, bonusPercent: b, cashDividendPercent: c, rightPercent: right, totalYield: b + c });
  }

  const histRaw = JSON.parse(zlib.gunzipSync(fs.readFileSync(HIST_GZ_PATH)).toString('utf8'));
  const nepseRaw = (histRaw.nepse || [])
    .map((b) => ({
      date: String(b.d || b.date || '').slice(0, 10),
      open: Number(b.o ?? b.open ?? b.c ?? 0),
      high: Number(b.h ?? b.high ?? b.c ?? 0),
      low: Number(b.l ?? b.low ?? b.c ?? 0),
      close: Number(b.c ?? b.close ?? 0),
      volume: Number(b.v ?? b.volume ?? 0),
    }))
    .filter((b) => b.date >= '2022-01-01' && b.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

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

  const equities = new Map();
  const marketDateSet = new Set();
  for (const [sym, barMap] of rawBarsBySym.entries()) {
    const broker = brokerBySym.get(sym);
    if (!broker) continue;
    const sorted = Array.from(barMap.values()).sort((a, b) => a.date.localeCompare(b.date));
    if (sorted.length < 60) continue;
    const acts = actionsMap[sym] || [];
    const adjusted = adjustPricesForCorporateActions(sorted, acts);
    const candles = adjusted.map((c, idx) => ({
      date: c.date,
      open: Number(c.open) || Number(c.close),
      high: Number(c.high) || Number(c.close),
      low: Number(c.low) || Number(c.close),
      close: Number(c.close),
      volume: Number(sorted[idx].volume) || 0,
      turnover: Number(sorted[idx].turnover) || 0,
    }));
    const idxByDate = new Map();
    candles.forEach((c, idx) => { idxByDate.set(c.date, idx); marketDateSet.add(c.date); });
    equities.set(sym, {
      sym,
      sector: fundMap[sym]?.sector || 'Unknown',
      fund: fundMap[sym] || null,
      actions: acts,
      candles,
      idxByDate,
      broker,
    });
  }

  const marketDates = Array.from(marketDateSet).sort();
  console.log(`Loaded ${equities.size} equities, ${marketDates.length} marketDates in ${((Date.now() - t0) / 1000).toFixed(1)}s.`);
  return { equities, nepseRaw, marketDates };
}

function summarizeBucket(label, rets) {
  const n = rets.length;
  if (n === 0) return { verdict: label, samples: 0, net_wr_pct: '', mean_20d_pct: '', median_20d_pct: '', profit_factor: '', avg_win_pct: '', avg_loss_pct: '' };
  const sorted = [...rets].sort((a, b) => a - b);
  const wins = rets.filter((r) => r > 0);
  const losses = rets.filter((r) => r <= 0);
  const mean = rets.reduce((a, b) => a + b, 0) / n;
  const median = sorted[Math.floor(n / 2)];
  const gw = wins.reduce((a, b) => a + b, 0);
  const gl = Math.abs(losses.reduce((a, b) => a + b, 0));
  const pf = gl > 0 ? gw / gl : 99;
  const avgW = wins.length ? gw / wins.length : 0;
  const avgL = losses.length ? losses.reduce((a, b) => a + b, 0) / losses.length : 0;
  return {
    verdict: label,
    samples: n,
    net_wr_pct: +((wins.length / n) * 100).toFixed(1),
    mean_20d_pct: +mean.toFixed(2),
    median_20d_pct: +median.toFixed(2),
    profit_factor: +pf.toFixed(2),
    avg_win_pct: +avgW.toFixed(2),
    avg_loss_pct: +avgL.toFixed(2),
  };
}

function saveCsv(filePath, rows) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const lines = [cols.join(','), ...rows.map((r) => cols.map((c) => r[c] ?? '').join(','))];
  fs.writeFileSync(filePath, lines.join('\n'), 'utf8');
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const { equities, nepseRaw, marketDates } = loadMergedData();

  // Precompute rolling features per equity
  for (const eq of equities.values()) {
    const cs = eq.candles;
    const n = cs.length;
    const turn20 = new Array(n).fill(0);
    const ma20 = new Array(n).fill(NaN);
    const high60 = new Array(n).fill(NaN);
    const isCircuit = new Array(n).fill(false);
    const brkOverlap = new Array(n).fill(NaN);
    const brkTop5Net = new Array(n).fill(NaN);
    const brkTop1Net = new Array(n).fill(NaN);
    const brkAvgQty = new Array(n).fill(NaN);

    for (let i = 0; i < n; i++) {
      let tSum = 0, cSum = 0, cnt = 0;
      for (let k = Math.max(0, i - 19); k <= i; k++) { tSum += cs[k].turnover; cSum += cs[k].close; cnt++; }
      turn20[i] = cnt >= 10 ? tSum / cnt : 0;
      ma20[i] = cnt >= 10 ? cSum / cnt : NaN;
      if (i >= 19) {
        let h = 0;
        for (let k = Math.max(0, i - 59); k <= i; k++) if (cs[k].close > h) h = cs[k].close;
        high60[i] = h;
      }
      if (i >= 1 && cs[i - 1].close > 0) {
        const ret = cs[i].close / cs[i - 1].close - 1;
        const cThr = cs[i].date >= '2026-04-01' ? 0.140 : 0.092;
        if (ret >= cThr && cs[i].close >= cs[i].high * 0.999) isCircuit[i] = true;
      }
      const dayB = eq.broker.dr[cs[i].date];
      if (dayB) {
        let bVol = 0, ov = 0, trds = 0;
        const pos = [], neg = [];
        for (const arr of Object.values(dayB)) {
          const bq = Number(arr[0]) || 0, sq = Number(arr[1]) || 0, tr = Number(arr[4]) || 0;
          bVol += bq; ov += Math.min(bq, sq); trds += tr;
          const nq = bq - sq;
          if (nq > 0) pos.push(nq); else if (nq < 0) neg.push(-nq);
        }
        if (bVol > 0) {
          pos.sort((a, b) => b - a); neg.sort((a, b) => b - a);
          brkOverlap[i] = ov / bVol;
          brkTop1Net[i] = (pos[0] || 0) / bVol;
          brkTop5Net[i] = (pos.slice(0, 5).reduce((a, b) => a + b, 0) - neg.slice(0, 5).reduce((a, b) => a + b, 0)) / bVol;
          if (trds > 0) brkAvgQty[i] = bVol / trds;
        }
      }
    }

    const cleanAccum10 = new Array(n).fill(NaN), overlap5 = new Array(n).fill(NaN);
    const top1Whale5 = new Array(n).fill(NaN), ticketZ5 = new Array(n).fill(NaN), ticketZ = new Array(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      let qSum = 0, qCnt = 0;
      for (let k = Math.max(0, i - 29); k <= i; k++) if (Number.isFinite(brkAvgQty[k])) { qSum += brkAvgQty[k]; qCnt++; }
      if (qCnt >= 15 && Number.isFinite(brkAvgQty[i])) {
        const mean = qSum / qCnt;
        let sq = 0;
        for (let k = Math.max(0, i - 29); k <= i; k++) if (Number.isFinite(brkAvgQty[k])) sq += (brkAvgQty[k] - mean) ** 2;
        const sd = Math.sqrt(sq / (qCnt - 1));
        if (sd > 0) ticketZ[i] = Math.max(-5, Math.min(5, (brkAvgQty[i] - mean) / sd));
      }
      let ovS = 0, ovC = 0, t1S = 0, t1C = 0, tzS = 0, tzC = 0;
      for (let k = Math.max(0, i - 4); k <= i; k++) {
        if (Number.isFinite(brkOverlap[k])) { ovS += brkOverlap[k]; ovC++; }
        if (Number.isFinite(brkTop1Net[k])) { t1S += brkTop1Net[k]; t1C++; }
        if (Number.isFinite(ticketZ[k])) { tzS += ticketZ[k]; tzC++; }
      }
      if (ovC >= 3) overlap5[i] = ovS / ovC;
      if (t1C >= 3) top1Whale5[i] = t1S / t1C;
      if (tzC >= 3) ticketZ5[i] = tzS / tzC;
      let aS = 0, aC = 0;
      for (let k = Math.max(0, i - 9); k <= i; k++) if (Number.isFinite(brkTop5Net[k])) { aS += brkTop5Net[k]; aC++; }
      if (aC >= 5 && Number.isFinite(brkOverlap[i])) cleanAccum10[i] = (aS / aC) * (1 - Math.max(0, Math.min(1, brkOverlap[i])));
    }

    const bDates = eq.broker.dates;
    const bCross = new Array(bDates.length).fill(0);
    for (let bi = 0; bi < bDates.length; bi++) {
      let dBuy = 0, dCross = 0;
      for (const arr of Object.values(eq.broker.dr[bDates[bi]])) {
        const bq = Number(arr[0]) || 0, sq = Number(arr[1]) || 0;
        dBuy += bq; dCross += bq < sq ? bq : sq;
      }
      bCross[bi] = dBuy > 0 ? dCross / dBuy : 1;
    }
    eq.broker.bCross = bCross;
    eq.feat = { turn20, ma20, high60, isCircuit, cleanAccum10, overlap5, top1Whale5, ticketZ5 };
  }

  // Market index & FastGate_MA20
  const mktIdxArr = new Array(marketDates.length).fill(1);
  const mktTurnoverArr = new Array(marketDates.length).fill(0);
  const breadthMa20Arr = new Array(marketDates.length).fill(0);
  const mktByDate = new Map();
  for (let dIdx = 0; dIdx < marketDates.length; dIdx++) {
    const dt = marketDates[dIdx];
    const rets = [];
    let abv20 = 0, liqCnt = 0, totTurn = 0;
    for (const eq of equities.values()) {
      const i = eq.idxByDate.get(dt);
      if (i === undefined) continue;
      const c = eq.candles[i];
      if (i >= 1 && eq.candles[i - 1].close > 0) {
        const r = c.close / eq.candles[i - 1].close - 1;
        if (Math.abs(r) <= 0.165) rets.push(r);
      }
      if (eq.feat.turn20[i] >= 2_000_000) {
        liqCnt++; totTurn += c.turnover;
        if (Number.isFinite(eq.feat.ma20[i]) && c.close > eq.feat.ma20[i]) abv20++;
      }
    }
    rets.sort((a, b) => a - b);
    const med = rets.length ? rets[Math.floor(rets.length / 2)] : 0;
    mktIdxArr[dIdx] = dIdx === 0 ? (1 + med) : mktIdxArr[dIdx - 1] * (1 + med);
    mktTurnoverArr[dIdx] = totTurn;
    breadthMa20Arr[dIdx] = liqCnt > 0 ? abv20 / liqCnt : 0.5;
  }

  const fastGateArr = new Array(marketDates.length).fill(1.0);
  for (let dIdx = 0; dIdx < marketDates.length; dIdx++) {
    let s20 = 0, c20 = 0, to10 = 0, ct10 = 0, to60 = 0, ct60 = 0;
    for (let k = Math.max(0, dIdx - 59); k <= dIdx; k++) {
      to60 += mktTurnoverArr[k]; ct60++;
      if (k >= dIdx - 19) { s20 += mktIdxArr[k]; c20++; }
      if (k >= dIdx - 9) { to10 += mktTurnoverArr[k]; ct10++; }
    }
    const ma20 = c20 >= 10 ? s20 / c20 : mktIdxArr[dIdx];
    const br20 = breadthMa20Arr[dIdx];
    const tRatio = (ct60 >= 20 && to60 > 0) ? (to10 / ct10) / (to60 / ct60) : 1.0;
    let exp = 0.0;
    if (mktIdxArr[dIdx] > ma20 && br20 >= 0.45) exp = 1.0;
    else if (mktIdxArr[dIdx] > ma20 || br20 >= 0.40 || tRatio >= 1.10) exp = 0.5;
    fastGateArr[dIdx] = exp;
    mktByDate.set(marketDates[dIdx], { mktIdx: mktIdxArr[dIdx], fastGate: exp });
  }

  // NEPSE regime & sector returns
  const nepseCloses = nepseRaw.map((c) => c.close);
  const nepseEma50 = calculateEMA(nepseCloses, 50);
  const nepseEma200 = calculateEMA(nepseCloses, 200);
  const nepseIdxByDate = new Map();
  const nepseRegimeByDate = new Map();
  for (let i = 0; i < nepseRaw.length; i++) {
    nepseIdxByDate.set(nepseRaw[i].date, i);
    let reg = 'NEUTRAL';
    if (i >= 49) {
      const c = nepseCloses[i], e50 = nepseEma50[i] || c, e200 = i >= 199 ? (nepseEma200[i] || e50) : e50;
      const r20 = i >= 20 && nepseCloses[i - 20] > 0 ? ((c - nepseCloses[i - 20]) / nepseCloses[i - 20]) * 100 : 0;
      if (c > e50 * 1.01 && e50 >= e200 * 0.99 && r20 > 1.5) reg = 'BULL';
      else if (c < e50 * 0.985 && r20 < -2.0) reg = 'BEAR';
    }
    nepseRegimeByDate.set(nepseRaw[i].date, reg);
  }

  const secDailySum = new Map();
  for (const eq of equities.values()) {
    const cs = eq.candles;
    eq.feat.rsRatio = new Array(cs.length).fill(NaN);
    for (let i = 0; i < cs.length; i++) {
      const mInfo = mktByDate.get(cs[i].date);
      if (mInfo) eq.feat.rsRatio[i] = cs[i].close / mInfo.mktIdx;
      if (i >= 1 && cs[i - 1].close > 0 && eq.sector !== 'Unknown') {
        const r = cs[i].close / cs[i - 1].close - 1;
        if (Math.abs(r) <= 0.165) {
          const key = `${cs[i].date}|${eq.sector}`;
          const prev = secDailySum.get(key) || [0, 0];
          prev[0] += r; prev[1] += 1; secDailySum.set(key, prev);
        }
      }
    }
  }
  for (const eq of equities.values()) {
    const cs = eq.candles;
    const looLog = new Array(cs.length).fill(NaN);
    eq.feat.secRet10 = new Array(cs.length).fill(NaN);
    eq.feat.rsDist60 = new Array(cs.length).fill(NaN);
    eq.feat.dist60 = new Array(cs.length).fill(NaN);
    for (let i = 0; i < cs.length; i++) {
      const st = secDailySum.get(`${cs[i].date}|${eq.sector}`);
      if (st && st[1] >= 5 && i >= 1 && cs[i - 1].close > 0) {
        const ownR = cs[i].close / cs[i - 1].close - 1;
        const loo = Math.abs(ownR) <= 0.165 ? (st[0] - ownR) / (st[1] - 1) : st[0] / st[1];
        looLog[i] = Math.log1p(Math.max(-0.5, Math.min(0.5, loo)));
      }
      let ls = 0, lc = 0;
      for (let k = Math.max(0, i - 9); k <= i; k++) if (Number.isFinite(looLog[k])) { ls += looLog[k]; lc++; }
      if (lc >= 5) eq.feat.secRet10[i] = Math.expm1(ls);
      if (i >= 19) {
        let maxRs = -Infinity;
        for (let k = Math.max(0, i - 59); k <= i; k++) if (Number.isFinite(eq.feat.rsRatio[k]) && eq.feat.rsRatio[k] > maxRs) maxRs = eq.feat.rsRatio[k];
        if (maxRs > 0 && Number.isFinite(eq.feat.rsRatio[i])) eq.feat.rsDist60[i] = eq.feat.rsRatio[i] / maxRs - 1;
        if (eq.feat.high60[i] > 0) eq.feat.dist60[i] = cs[i].close / eq.feat.high60[i] - 1;
      }
    }
  }

  const oldBucketsFull = new Map();
  const newBucketsFull = new Map();
  const oldBucketsOos = new Map();
  const newBucketsOos = new Map();
  const pushBucket = (map, key, val) => { if (!map.has(key)) map.set(key, []); map.get(key).push(val); };

  const ssdWeights = [
    ['rsDist60', 0.28], ['dist60', 0.20], ['cleanAccum10', 0.14], ['ticketZ5', 0.10],
    ['secRet10', 0.10], ['overlap5', -0.14], ['logTurn20', -0.12], ['top1Whale5', -0.08],
  ];

  let sampledDates = 0;
  let evals = 0;
  for (let dIdx = 0; dIdx < marketDates.length - 21; dIdx++) {
    const dt = marketDates[dIdx];
    if (dt < '2023-01-01' || dt > '2026-11-10') continue;
    if (dIdx % 5 !== 0) continue; // Every 5th trading day -> ~175 sessions, ~38k stock-date audits
    sampledDates++;

    const fMaps = {
      rsDist60: new Map(), dist60: new Map(), cleanAccum10: new Map(), ticketZ5: new Map(),
      secRet10: new Map(), overlap5: new Map(), logTurn20: new Map(), top1Whale5: new Map(),
    };
    const activeEquities = [];
    for (const eq of equities.values()) {
      const i = eq.idxByDate.get(dt);
      if (i === undefined || i < 20 || i + 21 >= eq.candles.length) continue;
      activeEquities.push({ eq, i, c: eq.candles[i] });
      if (eq.feat.turn20[i] >= 2_000_000 && !eq.feat.isCircuit[i]) {
        fMaps.rsDist60.set(eq.sym, eq.feat.rsDist60[i]);
        fMaps.dist60.set(eq.sym, eq.feat.dist60[i]);
        fMaps.cleanAccum10.set(eq.sym, eq.feat.cleanAccum10[i]);
        fMaps.ticketZ5.set(eq.sym, eq.feat.ticketZ5[i]);
        fMaps.secRet10.set(eq.sym, eq.feat.secRet10[i]);
        fMaps.overlap5.set(eq.sym, eq.feat.overlap5[i]);
        fMaps.logTurn20.set(eq.sym, Math.log1p(eq.feat.turn20[i]));
        fMaps.top1Whale5.set(eq.sym, eq.feat.top1Whale5[i]);
      }
    }

    const rMaps = {};
    for (const k of Object.keys(fMaps)) rMaps[k] = rankPctMap(fMaps[k]);
    const ssdRawMap = new Map();
    for (const sym of fMaps.rsDist60.keys()) {
      let s = 0;
      for (const [k, w] of ssdWeights) {
        const p = rMaps[k].get(sym);
        s += w * (p !== undefined ? 2 * p - 1 : 0);
      }
      ssdRawMap.set(sym, s);
    }
    const ssdPctMap = rankPctMap(ssdRawMap);

    const nIdx = nepseIdxByDate.get(dt);
    const nepseSlice = nIdx !== undefined ? nepseRaw.slice(Math.max(0, nIdx - 25), nIdx + 1) : [];
    const mktRegime = nepseRegimeByDate.get(dt) || 'NEUTRAL';
    const gate = fastGateArr[dIdx];

    const secR20 = new Map();
    const idxR20 = (nIdx !== undefined && nIdx >= 20 && nepseRaw[nIdx - 20].close > 0)
      ? ((nepseRaw[nIdx].close - nepseRaw[nIdx - 20].close) / nepseRaw[nIdx - 20].close) * 100 : 0;
    for (const { eq, i, c } of activeEquities) {
      if (i >= 20 && eq.candles[i - 20].close > 0) {
        const r20 = ((c.close - eq.candles[i - 20].close) / eq.candles[i - 20].close) * 100;
        (secR20.get(eq.sector) || (secR20.set(eq.sector, []), secR20.get(eq.sector))).push(r20);
      }
    }
    const secAlphaMap = new Map();
    for (const [sec, arr] of secR20.entries()) secAlphaMap.set(sec, arr.reduce((a, b) => a + b, 0) / arr.length - idxR20);

    for (const { eq, i, c } of activeEquities) {
      const nextBar = eq.candles[i + 1];
      const exitBar = eq.candles[i + 21];
      if (!nextBar || !exitBar || eq.feat.isCircuit[i + 1]) continue;
      const fwdNetRet = calcNet20dReturnPct(nextBar.open, exitBar.close);
      if (fwdNetRet === null) continue;

      const ltp = c.close;
      const ssdPct = ssdPctMap.has(eq.sym) ? ssdPctMap.get(eq.sym) * 100 : null;
      const isEligSsd = ssdPct !== null;

      // 5D broker flow for OLD /analyze rules
      const bDates = eq.broker.dates;
      let lo = 0, hi = bDates.length - 1, pos = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (bDates[mid] <= dt) { pos = mid; lo = mid + 1; } else hi = mid - 1;
      }
      if (pos < 4) continue;

      const agg5 = new Map();
      for (let k = Math.max(0, pos - 4); k <= pos; k++) {
        const dayB = eq.broker.dr[bDates[k]];
        for (const [br, arr] of Object.entries(dayB)) {
          const prev = agg5.get(br) || { buy: 0, sell: 0, buyAmt: 0 };
          prev.buy += Number(arr[0]) || 0;
          prev.sell += Number(arr[1]) || 0;
          prev.buyAmt += Number(arr[2]) || 0;
          agg5.set(br, prev);
        }
      }
      const bList = Array.from(agg5.values());
      const buyers = bList.filter((x) => x.buy > 0).sort((a, b) => (b.buy - b.sell) - (a.buy - a.sell));
      const sellers = bList.filter((x) => x.sell > 0).sort((a, b) => (b.sell - b.buy) - (a.sell - a.buy));
      const top3B = buyers.slice(0, 3);
      const top3S = sellers.slice(0, 3);
      const top3GrossB = top3B.reduce((a, x) => a + x.buy, 0);
      const top3NetB = top3B.reduce((a, x) => a + Math.max(0, x.buy - x.sell), 0);
      const top3GrossS = top3S.reduce((a, x) => a + x.sell, 0);
      const top3NetS = top3S.reduce((a, x) => a + Math.max(0, x.sell - x.buy), 0);
      const totB = bList.reduce((a, x) => a + x.buy, 0);
      const totS = bList.reduce((a, x) => a + x.sell, 0);
      const bcr3Buy = totB > 0 ? (top3GrossB / totB) * 100 : null;
      const bcr3Sell = totS > 0 ? (top3GrossS / totS) * 100 : null;
      const top3RetPct = top3GrossB > 0 ? (top3NetB / top3GrossB) * 100 : 0;
      const leadNetB = top3B[0] ? (top3B[0].buy - top3B[0].sell) : 0;
      const leadSellNet = top3S[0] ? (top3S[0].sell - top3S[0].buy) : 0;
      const leadChurn5D = top3B[0] && top3B[0].buy > 0 ? (top3B[0].sell / top3B[0].buy) * 100 : null;
      const avgBrokerPx = top3GrossB > 0 ? (top3B.reduce((a, x) => a + x.buyAmt, 0) / top3GrossB) : ltp;
      const distBroker = avgBrokerPx > 0 ? ((ltp - avgBrokerPx) / avgBrokerPx) * 100 : 0;

      // Run live Dots when needed (cross10 <= 28.05 or ssdPct >= 85)
      let dotRes = null;
      if (pos >= 19 && eq.feat.turn20[i] >= 1_500_000 && !eq.feat.isCircuit[i]) {
        let crSum = 0;
        for (let k = pos - 9; k <= pos; k++) crSum += eq.broker.bCross[k];
        if ((crSum / 10) * 100 <= 28.05 || (isEligSsd && ssdPct >= 85)) {
          const rollupSlice = {};
          for (let k = Math.max(0, pos - 39); k <= pos; k++) rollupSlice[bDates[k]] = eq.broker.dr[bDates[k]];
          dotRes = evaluateEmpiricalStockPrediction({
            symbol: eq.sym,
            candles: eq.candles.slice(Math.max(0, i - 254), i + 1),
            dailyRollup: rollupSlice,
            nepseCandles: nepseSlice,
            corporateActions: eq.actions,
            fundamentals: eq.fund,
            sectorAlpha20Pct: secAlphaMap.get(eq.sector) || 0,
            marketRegime: mktRegime,
          });
          evals++;
        }
      }

      // === OLD /analyze VERDICT TREE ===
      const oldIlliquid = c.turnover < 1_500_000;
      const isHighSellConc = bcr3Sell !== null && bcr3Sell >= 55;
      const isSevereDumping = (top3NetS > top3NetB * 1.15) || (leadSellNet > top3NetB * 0.6) || (bcr3Sell !== null && bcr3Buy !== null && bcr3Sell > 45 && bcr3Buy < bcr3Sell);
      const isHeavyChurn = (leadChurn5D !== null && leadChurn5D > 50) || top3RetPct < 40;
      const rng = Math.max(0, c.high - c.low);
      const clvPct = rng > 0 ? ((c.close - c.low) / rng) * 100 : 50;
      const wickPct = rng > 0 ? ((c.high - Math.max(c.open, c.close)) / rng) * 100 : 0;
      const isDistCandle = wickPct > 45 && clvPct < 35;
      const oldPChange = c.open > 0 ? ((ltp - c.open) / c.open) * 100 : 0;
      const isExtended = distBroker > 4.5 || oldPChange > 6.0;
      const isNearBasis = distBroker >= -4.5 && distBroker <= 3.8;
      const isTrendSafe = Number.isFinite(eq.feat.ma20[i]) && ltp >= eq.feat.ma20[i] * 0.96;
      const isNetInstPos = (top3NetB > top3NetS) && (leadNetB > 0);
      const isDotStrong = Boolean(dotRes && (dotRes.convictionTier === 'A+' || dotRes.convictionTier === 'A'));
      const isOldTrackApproved = isNetInstPos && ltp >= (eq.feat.ma20[i] || ltp) && !isHeavyChurn && !isDistCandle && (c.close >= eq.candles[i - 1].close);

      let oldVerdict = 'OLD_NEUTRAL';
      if (oldIlliquid) oldVerdict = 'OLD_AVOID_ILLIQUID';
      else if (isDotStrong && !isSevereDumping) oldVerdict = 'OLD_STRONG_BUY_DOT';
      else if (isSevereDumping || isHighSellConc) oldVerdict = 'OLD_AVOID_DUMP_SCR3';
      else if (isDistCandle || (isHeavyChurn && !isOldTrackApproved)) oldVerdict = 'OLD_AVOID_CHURN';
      else if (isExtended) oldVerdict = 'OLD_WATCHLIST_EXTENDED';
      else if (isNetInstPos && isNearBasis && isTrendSafe && isOldTrackApproved) oldVerdict = 'OLD_APPROPRIATE_FLOWCHART';
      else if (isNetInstPos && isNearBasis && isTrendSafe) oldVerdict = 'OLD_ACCUM_RADAR';

      // === NEW VALIDATED /analyze VERDICT TREE ===
      const newIlliquid = eq.feat.turn20[i] < 1_500_000 || c.turnover < 500_000;
      const dotAvoidOrTrap = Boolean(dotRes && (dotRes.stance === 'AVOID' || dotRes.stance === 'EXIT_DISTRIBUTION' || dotRes.isTrapSpike));
      const qual5 = Boolean(dotRes && dotRes.stance === 'STRONG_BUY' && isEligSsd && ssdPct >= 70);
      const qual8 = Boolean(dotRes && dotRes.stance === 'BUY_SETUP' && isEligSsd && ssdPct >= 85);
      const qual9 = Boolean(isEligSsd && ssdPct >= 85 && !dotAvoidOrTrap);

      let newVerdict = 'NEW_WATCHLIST';
      if (newIlliquid) newVerdict = 'NEW_AVOID_ILLIQUID';
      else if (dotAvoidOrTrap || isHighSellConc || isSevereDumping) newVerdict = 'NEW_AVOID_DUMP_TRAP';
      else if (qual5 || qual8 || qual9) {
        if (gate === 0) newVerdict = 'NEW_CASH_GATE_STANDBY';
        else if (qual5) newVerdict = 'NEW_STRONG_BUY_5';
        else if (qual8) newVerdict = 'NEW_HIGH_DEMAND_8';
        else if (qual9 && gate >= 1.0) newVerdict = 'NEW_CLEAN_SSD_9';
        else newVerdict = 'NEW_CHOP_GATE_STANDBY';
      }

      pushBucket(oldBucketsFull, oldVerdict, fwdNetRet);
      pushBucket(newBucketsFull, newVerdict, fwdNetRet);
      if (dt >= '2024-10-01') {
        pushBucket(oldBucketsOos, oldVerdict, fwdNetRet);
        pushBucket(newBucketsOos, newVerdict, fwdNetRet);
      }
    }
  }

  console.log(`Evaluated ${sampledDates} sampled sessions (${evals.toLocaleString()} live Dots calls).`);

  const toRows = (map, order) => order.map((k) => summarizeBucket(k, map.get(k) || []));
  const oldOrder = [
    'OLD_STRONG_BUY_DOT', 'OLD_APPROPRIATE_FLOWCHART', 'OLD_ACCUM_RADAR',
    'OLD_WATCHLIST_EXTENDED', 'OLD_NEUTRAL', 'OLD_AVOID_CHURN', 'OLD_AVOID_DUMP_SCR3', 'OLD_AVOID_ILLIQUID',
  ];
  const newOrder = [
    'NEW_STRONG_BUY_5', 'NEW_HIGH_DEMAND_8', 'NEW_CLEAN_SSD_9',
    'NEW_CASH_GATE_STANDBY', 'NEW_CHOP_GATE_STANDBY', 'NEW_WATCHLIST', 'NEW_AVOID_DUMP_TRAP', 'NEW_AVOID_ILLIQUID',
  ];

  const oldFullRows = toRows(oldBucketsFull, oldOrder);
  const newFullRows = toRows(newBucketsFull, newOrder);
  const oldOosRows = toRows(oldBucketsOos, oldOrder);
  const newOosRows = toRows(newBucketsOos, newOrder);

  saveCsv(path.join(OUT_DIR, 'old_analyze_full_4y.csv'), oldFullRows);
  saveCsv(path.join(OUT_DIR, 'new_analyze_full_4y.csv'), newFullRows);
  saveCsv(path.join(OUT_DIR, 'old_analyze_blind_oos.csv'), oldOosRows);
  saveCsv(path.join(OUT_DIR, 'new_analyze_blind_oos.csv'), newOosRows);

  console.log('\n=== OLD /analyze VERDICTS — FULL 4Y (20d Net Return after NEPSE Fees/CGT) ===');
  console.table(oldFullRows);
  console.log('\n=== NEW /analyze VERDICTS — FULL 4Y (20d Net Return after NEPSE Fees/CGT) ===');
  console.table(newFullRows);
  console.log('\n=== OLD /analyze VERDICTS — BLIND OOS (2024-10 to 2026-11) ===');
  console.table(oldOosRows);
  console.log('\n=== NEW /analyze VERDICTS — BLIND OOS (2024-10 to 2026-11) ===');
  console.table(newOosRows);
}

main();
