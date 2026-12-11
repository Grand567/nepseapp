#!/usr/bin/env node
/**
 * Head-to-Head Backtest: Live Empirical Dots (Combo B3/A1) vs. Dots + S_SD + FastGate_MA20 vs. Pure S_SD
 * ---------------------------------------------------------------------------------------------------------
 * Directly imports production `evaluateEmpiricalStockPrediction` from `src/utils/empiricalDotPredictor.js`,
 * `adjustPricesForCorporateActions`, `isPureNepseEquity`, and `calculateEMA` on unified 2022–2026
 * corporate-action-adjusted OHLCV + 5-year `broker_alltime/*.json` rollups + SQLite `daily_stock_summary`.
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
const OUT_DIR = path.join(ROOT_DIR, 'backtest', 'results_dots_vs_ssd');

const INITIAL_CAPITAL = 2_000_000;
const SHORT_TERM_CGT_RATE = 0.075; // 7.5% statutory short-term CGT

function calcNepseLegFee(amountNpr, isSell) {
  if (amountNpr <= 0) return 0;
  let rate = 0.0024;
  if (amountNpr <= 50_000) rate = 0.0036;
  else if (amountNpr <= 500_000) rate = 0.0033;
  else if (amountNpr <= 2_000_000) rate = 0.0031;
  else if (amountNpr <= 10_000_000) rate = 0.0027;
  const comm = Math.max(10, amountNpr * rate);
  const sebon = amountNpr * 0.00015;
  const dp = isSell ? 25 : 0;
  return comm + sebon + dp;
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

function loadMergedData() {
  const t0 = Date.now();
  const db = new Database(DB_PATH, { readonly: true });

  // 1. Fundamentals
  const fundMap = {};
  const fundRows = db.prepare(`
    SELECT UPPER(TRIM(symbol)) AS symbol, TRIM(sector) AS sector,
           eps_ttm, roe_pct, npl_pct, updated_at
    FROM scrip_fundamentals
  `).all();
  for (const r of fundRows) {
    const sec = r.sector === 'Hydropower' ? 'Hydro Power' : (r.sector || 'Unknown');
    fundMap[r.symbol] = {
      sector: sec,
      eps: r.eps_ttm,
      roe: r.roe_pct,
      npl: r.npl_pct,
    };
  }

  // 2. Corporate Actions
  const actionsMap = {};
  const addAct = (sym, act) => {
    if (!sym || !act?.date) return;
    (actionsMap[sym] ||= []).push(act);
  };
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
  const dbActs = db.prepare(`
    SELECT UPPER(TRIM(symbol)) AS symbol, bonus_share_pct, cash_dividend_pct, right_share_ratio, book_close_date
    FROM scrip_corporate_actions WHERE book_close_date IS NOT NULL
  `).all();
  for (const r of dbActs) {
    const dt = normalizeDate(r.book_close_date);
    if (!dt) continue;
    const b = Number(r.bonus_share_pct || 0) || 0;
    const c = Number(r.cash_dividend_pct || 0) || 0;
    const right = parseRightPct(r.right_share_ratio);
    addAct(r.symbol, { date: dt, bonusPercent: b, cashDividendPercent: c, rightPercent: right, totalYield: b + c });
  }
  for (const sym of Object.keys(actionsMap)) {
    const m = new Map();
    for (const a of actionsMap[sym]) {
      const p = m.get(a.date);
      if (!p || a.totalYield > p.totalYield || a.rightPercent > p.rightPercent) m.set(a.date, a);
    }
    actionsMap[sym] = Array.from(m.values()).sort((a, b) => a.date.localeCompare(b.date));
  }

  // 3. 6-year OHLCV + SQLite extension to 2026-12-08
  const histGz = JSON.parse(zlib.gunzipSync(fs.readFileSync(HIST_GZ_PATH)).toString('utf8'));
  const rawStockMap = new Map();

  const upsertCandle = (sym, bar) => {
    const dt = String(bar.date || bar.d || '').slice(0, 10);
    const close = Number(bar.close ?? bar.c ?? 0);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dt) || close <= 0) return;
    let m = rawStockMap.get(sym);
    if (!m) { m = new Map(); rawStockMap.set(sym, m); }
    m.set(dt, {
      date: dt,
      open: Number(bar.open ?? bar.o ?? close) || close,
      high: Number(bar.high ?? bar.h ?? close) || close,
      low: Number(bar.low ?? bar.l ?? close) || close,
      close,
      volume: Math.max(0, Number(bar.volume ?? bar.v ?? 0)),
      turnover: Math.max(0, Number(bar.turnover ?? bar.a ?? 0)) || Math.max(0, Number(bar.volume ?? bar.v ?? 0)) * close,
    });
  };

  for (const [symRaw, arr] of Object.entries(histGz.stocks || {})) {
    const sym = symRaw.toUpperCase().trim();
    if (sym !== 'NEPSE' && !isPureNepseEquity(sym, fundMap[sym]?.sector || '')) continue;
    for (const b of arr || []) upsertCandle(sym, b);
  }

  const dbCandles = db.prepare(`
    SELECT UPPER(TRIM(symbol)) AS symbol, trade_date AS date,
           open_price AS open, high_price AS high, low_price AS low,
           close_price AS close, total_volume AS volume, total_turnover AS turnover
    FROM daily_stock_summary
    WHERE COALESCE(is_quarantined, 0) = 0 AND close_price > 0
  `).all();
  for (const r of dbCandles) {
    const sym = r.symbol;
    if (sym !== 'NEPSE' && !isPureNepseEquity(sym, fundMap[sym]?.sector || '')) continue;
    upsertCandle(sym, r);
  }
  db.close();

  // 4. Broker Alltime Rollups
  const brokerFiles = fs.readdirSync(ALLTIME_DIR).filter((f) => f.endsWith('.json') && !f.endsWith('.gz'));
  const brokerMap = new Map();
  for (const fname of brokerFiles) {
    const sym = fname.slice(0, -5).toUpperCase().trim();
    if (!isPureNepseEquity(sym, fundMap[sym]?.sector || '')) continue;
    const obj = JSON.parse(fs.readFileSync(path.join(ALLTIME_DIR, fname), 'utf8'));
    const dr = obj?.dailyRollup || {};
    const dates = Object.keys(dr).filter((d) => dr[d] && Object.keys(dr[d]).length > 0).sort();
    if (dates.length >= 20) {
      brokerMap.set(sym, { dr, dates });
    }
  }

  // 5. Adjust equity candles for corporate actions & keep symbols with broker history
  const equities = new Map();
  const allDatesSet = new Set();

  for (const [sym, cMap] of rawStockMap.entries()) {
    if (sym === 'NEPSE' || !brokerMap.has(sym)) continue;
    const raw = Array.from(cMap.values()).sort((a, b) => a.date.localeCompare(b.date));
    if (raw.length < 60) continue;
    const adjusted = adjustPricesForCorporateActions(raw, actionsMap[sym] || []);
    const idxByDate = new Map();
    for (let i = 0; i < adjusted.length; i++) {
      idxByDate.set(adjusted[i].date, i);
      if (adjusted[i].date >= '2022-01-25') allDatesSet.add(adjusted[i].date);
    }
    equities.set(sym, {
      sym,
      sector: fundMap[sym]?.sector || 'Unknown',
      fund: fundMap[sym] || {},
      actions: actionsMap[sym] || [],
      candles: adjusted,
      idxByDate,
      broker: brokerMap.get(sym),
    });
  }

  // NEPSE Index candles
  const nepseRaw = Array.from((rawStockMap.get('NEPSE') || new Map()).values()).sort((a, b) => a.date.localeCompare(b.date));
  const marketDates = Array.from(allDatesSet).sort();

  // Extend NEPSE index past 2026-12-01 if needed via median liquid equity return
  const nepseMap = new Map(nepseRaw.map((c) => [c.date, c]));
  let lastNepse = nepseRaw[nepseRaw.length - 1];
  for (const dt of marketDates) {
    if (dt <= lastNepse.date && nepseMap.has(dt)) continue;
    if (dt > lastNepse.date) {
      const rets = [];
      for (const eq of equities.values()) {
        const idx = eq.idxByDate.get(dt);
        if (idx !== undefined && idx >= 1 && eq.candles[idx - 1].close > 0 && eq.candles[idx].turnover >= 500_000) {
          const r = eq.candles[idx].close / eq.candles[idx - 1].close - 1;
          if (Math.abs(r) <= 0.165) rets.push(r);
        }
      }
      rets.sort((a, b) => a - b);
      const med = rets.length ? rets[Math.floor(rets.length / 2)] : 0;
      const newC = +(lastNepse.close * (1 + med)).toFixed(2);
      const bar = { date: dt, open: newC, high: newC, low: newC, close: newC, volume: 0, turnover: 0 };
      nepseRaw.push(bar);
      nepseMap.set(dt, bar);
      lastNepse = bar;
    }
  }

  console.log(`Loaded ${equities.size} equities, ${marketDates.length} marketDates (2022–2026), ${nepseRaw.length} NEPSE bars in ${((Date.now() - t0) / 1000).toFixed(1)}s.`);
  return { equities, nepseRaw, marketDates };
}

function rankPctMap(valuesBySym, descending = false) {
  const arr = [];
  for (const [sym, v] of valuesBySym.entries()) {
    if (Number.isFinite(v)) arr.push([sym, v]);
  }
  arr.sort((a, b) => (descending ? b[1] - a[1] : a[1] - b[1]));
  const n = arr.length;
  const out = new Map();
  if (n === 0) return out;
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && arr[j + 1][1] === arr[i][1]) j++;
    const avgRank = (i + j) / 2 + 1;
    const pct = avgRank / n;
    for (let k = i; k <= j; k++) out.set(arr[k][0], pct);
    i = j + 1;
  }
  return out;
}

function precomputeSignalsAndRegimes({ equities, nepseRaw, marketDates }) {
  const t0 = Date.now();
  const dateToMktIdx = new Map(marketDates.map((d, i) => [d, i]));

  // 1. Equal-weight liquid market index & FastGate_MA20
  const mktIdxArr = new Array(marketDates.length).fill(1);
  const mktRetArr = new Array(marketDates.length).fill(0);
  const mktTurnoverArr = new Array(marketDates.length).fill(0);
  const breadthMa20Arr = new Array(marketDates.length).fill(0);

  // Precompute per-equity rolling metrics cleanly
  for (const eq of equities.values()) {
    const cs = eq.candles;
    const n = cs.length;
    const turn20 = new Array(n).fill(0);
    const ma20 = new Array(n).fill(NaN);
    const high60 = new Array(n).fill(NaN);
    const isCircuit = new Array(n).fill(false);

    // Precompute broker daily stats aligned to eq.candles dates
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
          const bq = Number(arr[0]) || 0;
          const sq = Number(arr[1]) || 0;
          const tr = Number(arr[4]) || 0;
          bVol += bq;
          ov += Math.min(bq, sq);
          trds += tr;
          const nq = bq - sq;
          if (nq > 0) pos.push(nq);
          else if (nq < 0) neg.push(-nq);
        }
        if (bVol > 0) {
          pos.sort((a, b) => b - a);
          neg.sort((a, b) => b - a);
          brkOverlap[i] = ov / bVol;
          brkTop1Net[i] = (pos[0] || 0) / bVol;
          const t5b = pos.slice(0, 5).reduce((a, b) => a + b, 0);
          const t5s = neg.slice(0, 5).reduce((a, b) => a + b, 0);
          brkTop5Net[i] = (t5b - t5s) / bVol;
          if (trds > 0) brkAvgQty[i] = bVol / trds;
        }
      }
    }

    // Rolling 5d/10d/30d microstructure features per equity
    const cleanAccum10 = new Array(n).fill(NaN);
    const overlap5 = new Array(n).fill(NaN);
    const top1Whale5 = new Array(n).fill(NaN);
    const ticketZ5 = new Array(n).fill(NaN);
    const ticketZ = new Array(n).fill(NaN);

    for (let i = 0; i < n; i++) {
      // 30d ticket Z
      let qSum = 0, qCnt = 0;
      for (let k = Math.max(0, i - 29); k <= i; k++) {
        if (Number.isFinite(brkAvgQty[k])) { qSum += brkAvgQty[k]; qCnt++; }
      }
      if (qCnt >= 15 && Number.isFinite(brkAvgQty[i])) {
        const mean = qSum / qCnt;
        let sq = 0;
        for (let k = Math.max(0, i - 29); k <= i; k++) {
          if (Number.isFinite(brkAvgQty[k])) sq += (brkAvgQty[k] - mean) ** 2;
        }
        const sd = Math.sqrt(sq / (qCnt - 1));
        if (sd > 0) ticketZ[i] = Math.max(-5, Math.min(5, (brkAvgQty[i] - mean) / sd));
      }
      // 5d rolling
      let ovS = 0, ovC = 0, t1S = 0, t1C = 0, tzS = 0, tzC = 0;
      for (let k = Math.max(0, i - 4); k <= i; k++) {
        if (Number.isFinite(brkOverlap[k])) { ovS += brkOverlap[k]; ovC++; }
        if (Number.isFinite(brkTop1Net[k])) { t1S += brkTop1Net[k]; t1C++; }
        if (Number.isFinite(ticketZ[k])) { tzS += ticketZ[k]; tzC++; }
      }
      if (ovC >= 3) overlap5[i] = ovS / ovC;
      if (t1C >= 3) top1Whale5[i] = t1S / t1C;
      if (tzC >= 3) ticketZ5[i] = tzS / tzC;

      // 10d clean accum
      let aS = 0, aC = 0;
      for (let k = Math.max(0, i - 9); k <= i; k++) {
        if (Number.isFinite(brkTop5Net[k])) { aS += brkTop5Net[k]; aC++; }
      }
      if (aC >= 5 && Number.isFinite(brkOverlap[i])) {
        cleanAccum10[i] = (aS / aC) * (1 - Math.max(0, Math.min(1, brkOverlap[i])));
      }
    }

    // Precompute exact broker crossRatio per broker date for O(1) exact pre-filtering
    const bDates = eq.broker.dates;
    const bCross = new Array(bDates.length).fill(0);
    for (let bi = 0; bi < bDates.length; bi++) {
      const dayB = eq.broker.dr[bDates[bi]];
      let dBuy = 0, dCross = 0;
      for (const arr of Object.values(dayB)) {
        const bq = Number(arr[0]) || 0;
        const sq = Number(arr[1]) || 0;
        dBuy += bq;
        dCross += bq < sq ? bq : sq;
      }
      bCross[bi] = dBuy > 0 ? dCross / dBuy : 1;
    }
    eq.broker.bCross = bCross;

    eq.feat = { turn20, ma20, high60, isCircuit, cleanAccum10, overlap5, top1Whale5, ticketZ5 };
  }

  // Compute daily equal-weight mktIdx, breadthMa20, turnoverRatio, and leave-one-out sectorRet10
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
        liqCnt++;
        totTurn += c.turnover;
        if (Number.isFinite(eq.feat.ma20[i]) && c.close > eq.feat.ma20[i]) abv20++;
      }
    }
    rets.sort((a, b) => a - b);
    const med = rets.length ? rets[Math.floor(rets.length / 2)] : 0;
    mktRetArr[dIdx] = med;
    mktIdxArr[dIdx] = dIdx === 0 ? (1 + med) : mktIdxArr[dIdx - 1] * (1 + med);
    mktTurnoverArr[dIdx] = totTurn;
    breadthMa20Arr[dIdx] = liqCnt > 0 ? abv20 / liqCnt : 0.5;
  }

  // Rolling MA20/MA50 on mktIdx & 10/60 turnover ratio -> FastGate_MA20
  const fastGateArr = new Array(marketDates.length).fill(1.0);
  for (let dIdx = 0; dIdx < marketDates.length; dIdx++) {
    let s20 = 0, c20 = 0, s50 = 0, c50 = 0, to10 = 0, ct10 = 0, to60 = 0, ct60 = 0;
    for (let k = Math.max(0, dIdx - 59); k <= dIdx; k++) {
      to60 += mktTurnoverArr[k]; ct60++;
      if (k >= dIdx - 49) { s50 += mktIdxArr[k]; c50++; }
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

  // NEPSE index regime per date (matching empiricalDotsService.mjs)
  const nepseCloses = nepseRaw.map((c) => c.close);
  const nepseEma50 = calculateEMA(nepseCloses, 50);
  const nepseEma200 = calculateEMA(nepseCloses, 200);
  const nepseIdxByDate = new Map();
  const nepseRegimeByDate = new Map();
  for (let i = 0; i < nepseRaw.length; i++) {
    nepseIdxByDate.set(nepseRaw[i].date, i);
    let reg = 'NEUTRAL';
    if (i >= 49) {
      const c = nepseCloses[i];
      const e50 = nepseEma50[i] || c;
      const e200 = i >= 199 ? (nepseEma200[i] || e50) : e50;
      const r20 = i >= 20 && nepseCloses[i - 20] > 0 ? ((c - nepseCloses[i - 20]) / nepseCloses[i - 20]) * 100 : 0;
      if (c > e50 * 1.01 && e50 >= e200 * 0.99 && r20 > 1.5) reg = 'BULL';
      else if (c < e50 * 0.985 && r20 < -2.0) reg = 'BEAR';
    }
    nepseRegimeByDate.set(nepseRaw[i].date, reg);
  }

  // Precompute equity rsRatio & 10d sector return per equity-date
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
          prev[0] += r; prev[1] += 1;
          secDailySum.set(key, prev);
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
      const key = `${cs[i].date}|${eq.sector}`;
      const st = secDailySum.get(key);
      if (st && st[1] >= 5 && i >= 1 && cs[i - 1].close > 0) {
        const ownR = cs[i].close / cs[i - 1].close - 1;
        const loo = Math.abs(ownR) <= 0.165 ? (st[0] - ownR) / (st[1] - 1) : st[0] / st[1];
        looLog[i] = Math.log1p(Math.max(-0.5, Math.min(0.5, loo)));
      }
      let ls = 0, lc = 0;
      for (let k = Math.max(0, i - 9); k <= i; k++) {
        if (Number.isFinite(looLog[k])) { ls += looLog[k]; lc++; }
      }
      if (lc >= 5) eq.feat.secRet10[i] = Math.expm1(ls);

      if (i >= 19) {
        let maxRs = -Infinity;
        for (let k = Math.max(0, i - 59); k <= i; k++) {
          if (Number.isFinite(eq.feat.rsRatio[k]) && eq.feat.rsRatio[k] > maxRs) maxRs = eq.feat.rsRatio[k];
        }
        if (maxRs > 0 && Number.isFinite(eq.feat.rsRatio[i])) eq.feat.rsDist60[i] = eq.feat.rsRatio[i] / maxRs - 1;
        if (eq.feat.high60[i] > 0) eq.feat.dist60[i] = cs[i].close / eq.feat.high60[i] - 1;
      }
    }
  }

  // Evaluate S_SD & Production `evaluateEmpiricalStockPrediction` for every date >= 2023-01-01
  const dailyRecords = new Map(); // date -> { bars: Map, signals: Array }
  let dotEvalCount = 0;

  for (let dIdx = 0; dIdx < marketDates.length; dIdx++) {
    const dt = marketDates[dIdx];
    if (dt < '2023-01-01') continue;
    if (dIdx % 100 === 0) {
      console.log(`  Processing ${dt} (${dIdx}/${marketDates.length}, evals=${dotEvalCount})...`);
    }

    // 1. Collect eligible stocks for S_SD cross-sectional rank
    const fMaps = {
      rsDist60: new Map(),
      dist60: new Map(),
      cleanAccum10: new Map(),
      ticketZ5: new Map(),
      secRet10: new Map(),
      overlap5: new Map(),
      logTurn20: new Map(),
      top1Whale5: new Map(),
    };

    const dayBars = new Map();
    const activeEquities = [];

    for (const eq of equities.values()) {
      const i = eq.idxByDate.get(dt);
      if (i === undefined) continue;
      const c = eq.candles[i];
      dayBars.set(eq.sym, {
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        turnover: c.turnover,
        isCircuit: eq.feat.isCircuit[i],
        turn20: eq.feat.turn20[i],
      });
      activeEquities.push({ eq, i, c });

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

    const rMaps = {
      rsDist60: rankPctMap(fMaps.rsDist60),
      dist60: rankPctMap(fMaps.dist60),
      cleanAccum10: rankPctMap(fMaps.cleanAccum10),
      ticketZ5: rankPctMap(fMaps.ticketZ5),
      secRet10: rankPctMap(fMaps.secRet10),
      overlap5: rankPctMap(fMaps.overlap5),
      logTurn20: rankPctMap(fMaps.logTurn20),
      top1Whale5: rankPctMap(fMaps.top1Whale5),
    };

    const ssdRawMap = new Map();
    const ssdWeights = [
      ['rsDist60', 0.28],
      ['dist60', 0.20],
      ['cleanAccum10', 0.14],
      ['ticketZ5', 0.10],
      ['secRet10', 0.10],
      ['overlap5', -0.14],
      ['logTurn20', -0.12],
      ['top1Whale5', -0.08],
    ];
    for (const sym of fMaps.rsDist60.keys()) {
      let s = 0;
      for (const [k, w] of ssdWeights) {
        const p = rMaps[k].get(sym);
        const r = p !== undefined ? 2 * p - 1 : 0;
        s += w * r;
      }
      ssdRawMap.set(sym, s);
    }
    const ssdPctMap = rankPctMap(ssdRawMap);

    // Slice NEPSE candles up to dt
    const nIdx = nepseIdxByDate.get(dt);
    const nepseSlice = nIdx !== undefined ? nepseRaw.slice(Math.max(0, nIdx - 25), nIdx + 1) : [];
    const mktRegime = nepseRegimeByDate.get(dt) || 'NEUTRAL';

    // Sector 20d alpha for Dots
    const secR20 = new Map();
    const idxR20 = (nIdx !== undefined && nIdx >= 20 && nepseRaw[nIdx - 20].close > 0)
      ? ((nepseRaw[nIdx].close - nepseRaw[nIdx - 20].close) / nepseRaw[nIdx - 20].close) * 100
      : 0;
    for (const { eq, i, c } of activeEquities) {
      if (i >= 20 && eq.candles[i - 20].close > 0) {
        const r20 = ((c.close - eq.candles[i - 20].close) / eq.candles[i - 20].close) * 100;
        const arr = secR20.get(eq.sector) || [];
        arr.push(r20);
        secR20.set(eq.sector, arr);
      }
    }
    const secAlphaMap = new Map();
    for (const [sec, arr] of secR20.entries()) {
      secAlphaMap.set(sec, arr.reduce((a, b) => a + b, 0) / arr.length - idxR20);
    }

    // 2. Run live production `evaluateEmpiricalStockPrediction` for liquid stocks
    const signals = [];
    for (const { eq, i, c } of activeEquities) {
      const ssdRaw = ssdRawMap.get(eq.sym);
      const ssdPct = ssdPctMap.has(eq.sym) ? ssdPctMap.get(eq.sym) * 100 : null;
      const isEligSsd = ssdPct !== null;

      let dotRes = null;
      if (i >= 19 && eq.feat.turn20[i] >= 1_500_000 && !eq.feat.isCircuit[i]) {
        // Slice last 40 broker rollup days <= dt
        const bDates = eq.broker.dates;
        // Binary search last date <= dt
        let lo = 0, hi = bDates.length - 1, pos = -1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (bDates[mid] <= dt) { pos = mid; lo = mid + 1; }
          else hi = mid - 1;
        }
        if (pos >= 19) {
          // Exact prerequisite check: all 6 core STRONG_BUY / BUY_SETUP patterns require crossRatio10Pct <= 28
          let crSum = 0;
          for (let k = pos - 9; k <= pos; k++) crSum += eq.broker.bCross[k];
          const cross10Pct = (crSum / 10) * 100;
          if (cross10Pct <= 28.05 || (isEligSsd && ssdPct >= 85)) {
            const rollupSlice = {};
            for (let k = Math.max(0, pos - 39); k <= pos; k++) {
              rollupSlice[bDates[k]] = eq.broker.dr[bDates[k]];
            }
            const candleSlice = eq.candles.slice(Math.max(0, i - 254), i + 1);
            dotRes = evaluateEmpiricalStockPrediction({
              symbol: eq.sym,
              candles: candleSlice,
              dailyRollup: rollupSlice,
              nepseCandles: nepseSlice,
              corporateActions: eq.actions,
              fundamentals: eq.fund,
              sectorAlpha20Pct: secAlphaMap.get(eq.sector) || 0,
              marketRegime: mktRegime,
            });
            dotEvalCount++;
          }
        }
      }

      if (isEligSsd || (dotRes && (dotRes.stance === 'STRONG_BUY' || dotRes.stance === 'BUY_SETUP'))) {
        const tp = dotRes?.tradePlan;
        const entryRef = tp?.entryPrice || c.close;
        signals.push({
          symbol: eq.sym,
          signalClose: c.close,
          isEligSsd,
          ssdRaw: ssdRaw ?? -99,
          ssdPct: ssdPct ?? 0,
          stance: dotRes?.stance || 'NONE',
          tier: dotRes?.convictionTier || 'NONE',
          dotScore: dotRes?.dotScore ?? 0,
          wrPct: Number(dotRes?.historicalWinRatePct) || 0,
          isTrapSpike: Boolean(dotRes?.isTrapSpike),
          tpPct: tp && entryRef > 0 ? (tp.targetPrice / entryRef - 1) : 0.18,
          trailArmPct: tp && entryRef > 0 ? (tp.trailArmPrice / entryRef - 1) : 0.10,
          trailDropPct: tp ? (tp.trailDropPct / 100) : 0.05,
          stopPct: tp && entryRef > 0 ? (1 - tp.stopLossPrice / entryRef) : 0.09,
          maxHoldDays: tp?.maxHoldDays || 45,
        });
      }
    }

    dailyRecords.set(dt, {
      fastGate: fastGateArr[dIdx],
      bars: dayBars,
      signals,
    });
  }

  console.log(`Precomputed signals in ${((Date.now() - t0) / 1000).toFixed(1)}s (${dotEvalCount.toLocaleString()} live Dots evaluations).`);
  return { dailyRecords, nepseRaw };
}

function simulateVariant({ dailyRecords, nepseRaw }, config, startDate, endDate) {
  const dates = Array.from(dailyRecords.keys()).filter((d) => d >= startDate && d <= endDate).sort();
  let cash = INITIAL_CAPITAL;
  const positions = new Map();
  const lastExitIdx = new Map();
  let pending = [];

  const equitySeries = [];
  const dateSeries = [];
  const expSeries = [];
  const closedTrades = [];

  const sellLeg = (pos, sellQty, sellPrice) => {
    const gross = sellQty * sellPrice;
    const fee = calcNepseLegFee(gross, true);
    const basis = pos.remBuyCost * (sellQty / pos.qty);
    const preCgt = (gross - fee) - basis;
    const cgt = Math.max(0, preCgt) * SHORT_TERM_CGT_RATE;
    cash += gross - fee - cgt;
    pos.realizedNetPnl += preCgt - cgt;
    pos.remBuyCost -= basis;
    pos.qty -= sellQty;
  };

  for (let dIdx = 0; dIdx < dates.length; dIdx++) {
    const dt = dates[dIdx];
    const rec = dailyRecords.get(dt);
    const bars = rec.bars;
    const gate = config.useFastGate ? rec.fastGate : 1.0;

    // Target slots
    const targetSlots = gate === 0 ? 0 : Math.max(1, Math.round(config.maxSlots * gate));
    let openSlots = Math.max(0, targetSlots - positions.size);

    // 1. T+1 Open Entries
    if (openSlots > 0 && pending.length > 0) {
      let mtm = 0;
      for (const [sym, p] of positions.entries()) {
        const b = bars.get(sym);
        mtm += p.qty * (b ? b.open : p.lastClose);
      }
      const curEq = cash + mtm;
      const slotBudget = (curEq * gate) / Math.max(targetSlots, 1);

      for (const sig of pending) {
        if (openSlots <= 0) break;
        if (positions.has(sig.symbol)) continue;
        if (lastExitIdx.has(sig.symbol) && (dIdx - lastExitIdx.get(sig.symbol)) < 5) continue;

        const bar = bars.get(sig.symbol);
        if (!bar || bar.isCircuit || bar.open <= 0) continue;
        if (bar.open > sig.signalClose * (1 + config.chaseCap)) continue;

        let qty = Math.floor((Math.min(slotBudget, cash) * 0.994) / bar.open);
        if (qty < 10) continue;
        let fee = calcNepseLegFee(qty * bar.open, false);
        let cost = qty * bar.open + fee;
        if (cost > cash) {
          qty = Math.floor((cash * 0.99) / bar.open);
          if (qty < 10) continue;
          fee = calcNepseLegFee(qty * bar.open, false);
          cost = qty * bar.open + fee;
        }
        if (cost > cash) continue;
        cash -= cost;

        const entryP = bar.open;
        let stopP = 0, tpP = Infinity, trailArmP = Infinity, trailDrop = 0, maxHold = 20;
        if (config.exitStyle === 'DOTS') {
          stopP = entryP * (1 - sig.stopPct);
          tpP = entryP * (1 + sig.tpPct);
          trailArmP = entryP * (1 + sig.trailArmPct);
          trailDrop = sig.trailDropPct;
          maxHold = sig.maxHoldDays;
        } else if (config.exitStyle === 'FIXED_20D') {
          maxHold = 20;
        } else if (config.exitStyle === 'SSD_DOTS_EXIT') {
          stopP = entryP * 0.91;
          tpP = entryP * 1.18;
          trailArmP = entryP * 1.10;
          trailDrop = 0.05;
          maxHold = 45;
        }

        positions.set(sig.symbol, {
          symbol: sig.symbol,
          entryDate: dt,
          entryPrice: entryP,
          qty,
          origBuyCost: cost,
          remBuyCost: cost,
          realizedNetPnl: 0,
          stopP,
          tpP,
          trailArmP,
          trailDrop,
          trailArmed: false,
          peakPrice: entryP,
          lastClose: entryP,
          maxHold,
          sessionsHeld: 0,
        });
        openSlots--;
      }
    }

    // 2. Manage Open Positions (CDSC T+2 Demat lock: sessionsHeld >= 2)
    for (const [sym, pos] of Array.from(positions.entries())) {
      const bar = bars.get(sym);
      if (!bar) {
        pos.sessionsHeld++;
        continue;
      }
      if (bar.high > pos.peakPrice) pos.peakPrice = bar.high;
      pos.lastClose = bar.close;

      let exited = false;
      if (pos.sessionsHeld >= 2) {
        if (pos.stopP > 0 && bar.low <= pos.stopP) {
          const fill = Math.max(bar.low, Math.min(bar.high, bar.open <= pos.stopP ? bar.open : pos.stopP));
          sellLeg(pos, pos.qty, fill);
          exited = true;
        } else if (bar.high >= pos.tpP) {
          const fill = Math.min(bar.high, Math.max(bar.open, pos.tpP));
          sellLeg(pos, pos.qty, fill);
          exited = true;
        } else if (pos.sessionsHeld >= pos.maxHold - 1) {
          sellLeg(pos, pos.qty, bar.close);
          exited = true;
        }
      }

      if (!exited && pos.trailDrop > 0) {
        if (!pos.trailArmed && pos.peakPrice >= pos.trailArmP) pos.trailArmed = true;
        if (pos.trailArmed) {
          pos.stopP = Math.max(pos.stopP, pos.peakPrice * (1 - pos.trailDrop));
        }
      }

      if (exited) {
        positions.delete(sym);
        lastExitIdx.set(sym, dIdx);
        closedTrades.push({
          netRetPct: (pos.realizedNetPnl / pos.origBuyCost) * 100,
          netPnlNpr: pos.realizedNetPnl,
        });
      } else {
        pos.sessionsHeld++;
      }
    }

    // 3. EOD Mark-to-Market
    let posVal = 0;
    for (const p of positions.values()) posVal += p.qty * p.lastClose;
    const eq = cash + posVal;
    equitySeries.push(eq);
    dateSeries.push(dt);
    expSeries.push(eq > 0 ? posVal / eq : 0);

    // 4. Filter & Rank next-day candidates
    pending = rec.signals.filter(config.filterFn).sort(config.sortFn);
  }

  return computePerformanceStats(config.name, equitySeries, dateSeries, expSeries, closedTrades);
}

function simulateRegimeSwitched({ dailyRecords, nepseRaw }, config, startDate, endDate) {
  const dates = Array.from(dailyRecords.keys()).filter((d) => d >= startDate && d <= endDate).sort();
  let cash = INITIAL_CAPITAL;
  const positions = new Map();
  const lastExitIdx = new Map();
  let pendingDots = [];
  let pendingSsd = [];

  const equitySeries = [];
  const dateSeries = [];
  const expSeries = [];
  const closedTrades = [];

  const sellLeg = (pos, sellQty, sellPrice) => {
    const gross = sellQty * sellPrice;
    const fee = calcNepseLegFee(gross, true);
    const basis = pos.remBuyCost * (sellQty / pos.qty);
    const preCgt = (gross - fee) - basis;
    const cgt = Math.max(0, preCgt) * SHORT_TERM_CGT_RATE;
    cash += gross - fee - cgt;
    pos.realizedNetPnl += preCgt - cgt;
    pos.remBuyCost -= basis;
    pos.qty -= sellQty;
  };

  for (let dIdx = 0; dIdx < dates.length; dIdx++) {
    const dt = dates[dIdx];
    const rec = dailyRecords.get(dt);
    const bars = rec.bars;
    const gate = rec.fastGate;

    let targetDots = 0;
    let targetSsd = 0;
    let dotsAllocFrac = 0;
    let ssdAllocFrac = 0;
    if (gate >= 1.0) {
      targetDots = config.bullDotsSlots;
      targetSsd = config.bullSsdSlots;
      dotsAllocFrac = config.bullDotsWeight;
      ssdAllocFrac = 1 - config.bullDotsWeight;
    } else if (gate >= 0.5) {
      targetDots = config.selectiveDotsSlots;
      targetSsd = 0;
      dotsAllocFrac = 0.50;
      ssdAllocFrac = 0;
    }

    let curDotsCount = 0;
    let curSsdCount = 0;
    let mtm = 0;
    for (const [sym, p] of positions.entries()) {
      if (p.sleeve === 'DOTS') curDotsCount++;
      else curSsdCount++;
      const b = bars.get(sym);
      mtm += p.qty * (b ? b.open : p.lastClose);
    }
    const curEq = cash + mtm;

    const openDotsSlots = Math.max(0, targetDots - curDotsCount);
    const openSsdSlots = Math.max(0, targetSsd - curSsdCount);

    const tryEnterSleeve = (candidates, sleeve, maxNew, budgetPerSlot, chaseCap) => {
      let opened = 0;
      for (const sig of candidates) {
        if (opened >= maxNew) break;
        if (positions.has(sig.symbol)) continue;
        if (lastExitIdx.has(sig.symbol) && (dIdx - lastExitIdx.get(sig.symbol)) < 5) continue;

        const bar = bars.get(sig.symbol);
        if (!bar || bar.isCircuit || bar.open <= 0) continue;
        if (bar.open > sig.signalClose * (1 + chaseCap)) continue;

        let qty = Math.floor((Math.min(budgetPerSlot, cash) * 0.994) / bar.open);
        if (qty < 10) continue;
        let fee = calcNepseLegFee(qty * bar.open, false);
        let cost = qty * bar.open + fee;
        if (cost > cash) {
          qty = Math.floor((cash * 0.99) / bar.open);
          if (qty < 10) continue;
          fee = calcNepseLegFee(qty * bar.open, false);
          cost = qty * bar.open + fee;
        }
        if (cost > cash) continue;
        cash -= cost;

        const entryP = bar.open;
        let stopP = 0, tpP = Infinity, trailArmP = Infinity, trailDrop = 0, maxHold = 20;
        if (sleeve === 'DOTS') {
          stopP = entryP * (1 - sig.stopPct);
          tpP = entryP * (1 + sig.tpPct);
          trailArmP = entryP * (1 + sig.trailArmPct);
          trailDrop = sig.trailDropPct;
          maxHold = sig.maxHoldDays;
        }

        positions.set(sig.symbol, {
          symbol: sig.symbol,
          sleeve,
          entryDate: dt,
          entryPrice: entryP,
          qty,
          origBuyCost: cost,
          remBuyCost: cost,
          realizedNetPnl: 0,
          stopP,
          tpP,
          trailArmP,
          trailDrop,
          trailArmed: false,
          peakPrice: entryP,
          lastClose: entryP,
          maxHold,
          sessionsHeld: 0,
        });
        opened++;
      }
    };

    if (openDotsSlots > 0 && pendingDots.length > 0 && targetDots > 0) {
      const dotsBudget = (curEq * dotsAllocFrac) / targetDots;
      tryEnterSleeve(pendingDots, 'DOTS', openDotsSlots, dotsBudget, config.dotsChaseCap ?? 0.04);
    }
    if (openSsdSlots > 0 && pendingSsd.length > 0 && targetSsd > 0) {
      const ssdBudget = (curEq * ssdAllocFrac) / targetSsd;
      tryEnterSleeve(pendingSsd, 'SSD', openSsdSlots, ssdBudget, config.ssdChaseCap ?? 0.018);
    }

    // 2. Manage Open Positions (CDSC T+2 Demat lock: sessionsHeld >= 2)
    for (const [sym, pos] of Array.from(positions.entries())) {
      const bar = bars.get(sym);
      if (!bar) {
        pos.sessionsHeld++;
        continue;
      }
      if (bar.high > pos.peakPrice) pos.peakPrice = bar.high;
      pos.lastClose = bar.close;

      let exited = false;
      if (pos.sessionsHeld >= 2) {
        if (pos.stopP > 0 && bar.low <= pos.stopP) {
          const fill = Math.max(bar.low, Math.min(bar.high, bar.open <= pos.stopP ? bar.open : pos.stopP));
          sellLeg(pos, pos.qty, fill);
          exited = true;
        } else if (bar.high >= pos.tpP) {
          const fill = Math.min(bar.high, Math.max(bar.open, pos.tpP));
          sellLeg(pos, pos.qty, fill);
          exited = true;
        } else if (pos.sessionsHeld >= pos.maxHold - 1) {
          sellLeg(pos, pos.qty, bar.close);
          exited = true;
        }
      }

      if (!exited && pos.trailDrop > 0) {
        if (!pos.trailArmed && pos.peakPrice >= pos.trailArmP) pos.trailArmed = true;
        if (pos.trailArmed) {
          pos.stopP = Math.max(pos.stopP, pos.peakPrice * (1 - pos.trailDrop));
        }
      }

      if (exited) {
        positions.delete(sym);
        lastExitIdx.set(sym, dIdx);
        closedTrades.push({
          netRetPct: (pos.realizedNetPnl / pos.origBuyCost) * 100,
          netPnlNpr: pos.realizedNetPnl,
        });
      } else {
        pos.sessionsHeld++;
      }
    }

    // 3. EOD Mark-to-Market
    let posVal = 0;
    for (const p of positions.values()) posVal += p.qty * p.lastClose;
    const eq = cash + posVal;
    equitySeries.push(eq);
    dateSeries.push(dt);
    expSeries.push(eq > 0 ? posVal / eq : 0);

    // 4. Filter & Rank next-day candidates per sleeve
    pendingDots = rec.signals.filter(config.dotsFilterFn).sort(config.dotsSortFn);
    pendingSsd = rec.signals.filter(config.ssdFilterFn).sort(config.ssdSortFn);
  }

  return computePerformanceStats(config.name, equitySeries, dateSeries, expSeries, closedTrades);
}

function computePerformanceStats(name, eqSeries, dtSeries, expSeries, trades) {
  const n = eqSeries.length;
  const nYears = n / 240;
  const totalRet = eqSeries[n - 1] / eqSeries[0] - 1;
  const cagr = nYears > 0 ? Math.pow(eqSeries[n - 1] / eqSeries[0], 1 / nYears) - 1 : 0;

  const rets = [];
  for (let i = 1; i < n; i++) rets.push(eqSeries[i] / eqSeries[i - 1] - 1);
  const meanR = rets.reduce((a, b) => a + b, 0) / Math.max(1, rets.length);
  const varR = rets.reduce((a, b) => a + (b - meanR) ** 2, 0) / Math.max(1, rets.length - 1);
  const annVol = Math.sqrt(varR) * Math.sqrt(240);
  const sharpe = annVol > 0 ? (meanR * 240) / annVol : 0;

  let peak = eqSeries[0], maxDd = 0;
  for (const e of eqSeries) {
    if (e > peak) peak = e;
    const dd = e / peak - 1;
    if (dd < maxDd) maxDd = dd;
  }
  const calmar = maxDd < 0 ? cagr / Math.abs(maxDd) : 0;

  const wins = trades.filter((t) => t.netRetPct > 0);
  const losses = trades.filter((t) => t.netRetPct <= 0);
  const winRate = trades.length ? (wins.length / trades.length) * 100 : null;
  const gw = wins.reduce((s, t) => s + t.netPnlNpr, 0);
  const gl = Math.abs(losses.reduce((s, t) => s + t.netPnlNpr, 0));
  const pf = gl > 0 ? gw / gl : (gw > 0 ? 99 : null);
  const avgWin = wins.length ? wins.reduce((s, t) => s + t.netRetPct, 0) / wins.length : null;
  const avgLoss = losses.length ? losses.reduce((s, t) => s + t.netRetPct, 0) / losses.length : null;
  const rr = avgWin !== null && avgLoss !== null && avgLoss < 0 ? avgWin / Math.abs(avgLoss) : null;
  const avgExp = expSeries.reduce((a, b) => a + b, 0) / Math.max(1, expSeries.length) * 100;

  const yrRets = {};
  for (let i = 1; i < n; i++) {
    const yr = dtSeries[i].slice(0, 4);
    (yrRets[yr] ||= []).push(eqSeries[i] / eqSeries[i - 1]);
  }
  const yrPct = {};
  for (const [yr, facs] of Object.entries(yrRets)) {
    yrPct[`yr_${yr}_%`] = +((facs.reduce((a, b) => a * b, 1) - 1) * 100).toFixed(2);
  }

  return {
    variant: name,
    total_net_ret_pct: +(totalRet * 100).toFixed(2),
    cagr_pct: +(cagr * 100).toFixed(2),
    ann_vol_pct: +(annVol * 100).toFixed(2),
    daily_sharpe: +sharpe.toFixed(2),
    max_dd_pct: +(maxDd * 100).toFixed(2),
    calmar: +calmar.toFixed(2),
    trades: trades.length,
    net_win_rate_pct: winRate !== null ? +winRate.toFixed(1) : '',
    profit_factor: pf !== null ? +pf.toFixed(2) : '',
    avg_win_pct: avgWin !== null ? +avgWin.toFixed(2) : '',
    avg_loss_pct: avgLoss !== null ? +avgLoss.toFixed(2) : '',
    realized_rr: rr !== null ? +rr.toFixed(2) : '',
    avg_exp_pct: +avgExp.toFixed(1),
    ...yrPct,
  };
}

function benchmarkIndexStats(nepseRaw, startDate, endDate) {
  const sub = nepseRaw.filter((c) => c.date >= startDate && c.date <= endDate);
  const eq = sub.map((c) => c.close);
  const dt = sub.map((c) => c.date);
  const exp = sub.map(() => 1.0);
  return computePerformanceStats('0_NEPSE_Official_Index', eq, dt, exp, []);
}

function saveCsv(filePath, rows) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const lines = [cols.join(',')];
  for (const r of rows) {
    lines.push(cols.map((c) => r[c] ?? '').join(','));
  }
  fs.writeFileSync(filePath, lines.join('\n'), 'utf8');
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const data = loadMergedData();
  const pre = precomputeSignalsAndRegimes(data);

  const wrFirstSort = (a, b) =>
    ((b.stance === 'STRONG_BUY' ? 1 : 0) - (a.stance === 'STRONG_BUY' ? 1 : 0)) ||
    (b.wrPct - a.wrPct) ||
    (b.ssdPct - a.ssdPct) ||
    (b.dotScore - a.dotScore);

  const ssdPctDescSort = (a, b) => (b.ssdPct - a.ssdPct) || (b.ssdRaw - a.ssdRaw);

  const variants = [
    {
      name: '1_Dots_Current_APlus_A',
      maxSlots: 5,
      useFastGate: false,
      chaseCap: 0.04,
      exitStyle: 'DOTS',
      filterFn: (s) => s.stance === 'STRONG_BUY',
      sortFn: (a, b) => b.dotScore - a.dotScore,
    },
    {
      name: '2_Dots_Current_APlus_Only',
      maxSlots: 5,
      useFastGate: false,
      chaseCap: 0.04,
      exitStyle: 'DOTS',
      filterFn: (s) => s.tier === 'A+',
      sortFn: (a, b) => b.dotScore - a.dotScore,
    },
    {
      name: '3_Dots_Plus_FastGate_MA20',
      maxSlots: 5,
      useFastGate: true,
      chaseCap: 0.04,
      exitStyle: 'DOTS',
      filterFn: (s) => s.stance === 'STRONG_BUY',
      sortFn: (a, b) => b.dotScore - a.dotScore,
    },
    {
      name: '4_Dots_A_B_Plus_SSD75_FastGate',
      maxSlots: 5,
      useFastGate: true,
      chaseCap: 0.04,
      exitStyle: 'DOTS',
      filterFn: (s) => (s.stance === 'STRONG_BUY' || (s.stance === 'BUY_SETUP' && s.dotScore >= 65)) && s.isEligSsd && s.ssdPct >= 75,
      sortFn: (a, b) => (0.5 * b.dotScore + 0.5 * b.ssdPct) - (0.5 * a.dotScore + 0.5 * a.ssdPct),
    },
    {
      name: '5_Dots_Strong_Plus_SSD70_FastGate',
      maxSlots: 5,
      useFastGate: true,
      chaseCap: 0.04,
      exitStyle: 'DOTS',
      filterFn: (s) => s.stance === 'STRONG_BUY' && s.isEligSsd && s.ssdPct >= 70,
      sortFn: (a, b) => (0.5 * b.dotScore + 0.5 * b.ssdPct) - (0.5 * a.dotScore + 0.5 * a.ssdPct),
    },
    {
      name: '6_Pure_SSD_FastGate_20d',
      maxSlots: 10,
      useFastGate: true,
      chaseCap: 0.018,
      exitStyle: 'FIXED_20D',
      filterFn: (s) => s.isEligSsd && s.ssdPct >= 85,
      sortFn: (a, b) => b.ssdRaw - a.ssdRaw,
    },
    {
      name: '7_Pure_SSD_FastGate_DotsExit',
      maxSlots: 10,
      useFastGate: true,
      chaseCap: 0.018,
      exitStyle: 'SSD_DOTS_EXIT',
      filterFn: (s) => s.isEligSsd && s.ssdPct >= 85,
      sortFn: (a, b) => b.ssdRaw - a.ssdRaw,
    },
    {
      name: '8_Dots_5B_TierAB_SSD85_FastGate',
      maxSlots: 5,
      useFastGate: true,
      chaseCap: 0.04,
      exitStyle: 'DOTS',
      filterFn: (s) => s.isEligSsd && ((s.stance === 'STRONG_BUY' && s.ssdPct >= 70) || (s.stance === 'BUY_SETUP' && s.ssdPct >= 85)),
      sortFn: wrFirstSort,
    },
    {
      name: '9_Clean_SSD_NotAvoid_FastGate_20d',
      maxSlots: 10,
      useFastGate: true,
      chaseCap: 0.018,
      exitStyle: 'FIXED_20D',
      filterFn: (s) => s.isEligSsd && s.ssdPct >= 85 && s.stance !== 'AVOID' && s.stance !== 'EXIT_DISTRIBUTION' && !s.isTrapSpike,
      sortFn: ssdPctDescSort,
    },
    {
      name: '10_RegimeSwitched_5_CleanSSD',
      mode: 'REGIME_SWITCHED',
      selectiveDotsSlots: 3,
      bullDotsSlots: 3,
      bullSsdSlots: 5,
      bullDotsWeight: 0.5,
      dotsChaseCap: 0.04,
      ssdChaseCap: 0.018,
      dotsFilterFn: (s) => s.stance === 'STRONG_BUY' && s.isEligSsd && s.ssdPct >= 70,
      dotsSortFn: wrFirstSort,
      ssdFilterFn: (s) => s.isEligSsd && s.ssdPct >= 85 && s.stance !== 'AVOID' && s.stance !== 'EXIT_DISTRIBUTION' && !s.isTrapSpike,
      ssdSortFn: ssdPctDescSort,
    },
    {
      name: '11_RegimeSwitched_5B_CleanSSD',
      mode: 'REGIME_SWITCHED',
      selectiveDotsSlots: 3,
      bullDotsSlots: 3,
      bullSsdSlots: 5,
      bullDotsWeight: 0.5,
      dotsChaseCap: 0.04,
      ssdChaseCap: 0.018,
      dotsFilterFn: (s) => s.isEligSsd && ((s.stance === 'STRONG_BUY' && s.ssdPct >= 70) || (s.stance === 'BUY_SETUP' && s.ssdPct >= 85)),
      dotsSortFn: wrFirstSort,
      ssdFilterFn: (s) => s.isEligSsd && s.ssdPct >= 85 && s.stance !== 'AVOID' && s.stance !== 'EXIT_DISTRIBUTION' && !s.isTrapSpike,
      ssdSortFn: ssdPctDescSort,
    },
    {
      name: '12_RegimeSwitched_5B_PureSSD',
      mode: 'REGIME_SWITCHED',
      selectiveDotsSlots: 3,
      bullDotsSlots: 3,
      bullSsdSlots: 5,
      bullDotsWeight: 0.5,
      dotsChaseCap: 0.04,
      ssdChaseCap: 0.018,
      dotsFilterFn: (s) => s.isEligSsd && ((s.stance === 'STRONG_BUY' && s.ssdPct >= 70) || (s.stance === 'BUY_SETUP' && s.ssdPct >= 85)),
      dotsSortFn: wrFirstSort,
      ssdFilterFn: (s) => s.isEligSsd && s.ssdPct >= 85,
      ssdSortFn: ssdPctDescSort,
    },
  ];

  const windows = [
    ['FULL_2023_2026', '2023-01-01', '2026-12-08', 'head_to_head_full_2023_2026.csv'],
    ['BLIND_OOS_2024_10_TO_2026_12', '2024-10-01', '2026-12-08', 'head_to_head_blind_oos_2024_2026.csv'],
    ['RECENT_2026_BEAR_CHOP', '2026-01-01', '2026-12-08', 'head_to_head_2026_recent.csv'],
  ];

  for (const [label, sDt, eDt, fname] of windows) {
    const rows = [benchmarkIndexStats(pre.nepseRaw, sDt, eDt)];
    for (const v of variants) {
      rows.push(v.mode === 'REGIME_SWITCHED' ? simulateRegimeSwitched(pre, v, sDt, eDt) : simulateVariant(pre, v, sDt, eDt));
    }
    saveCsv(path.join(OUT_DIR, fname), rows);
    console.log(`\n=== ${label} (${sDt} to ${eDt}) ===`);
    console.table(rows);
  }
}

main();
