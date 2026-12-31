#!/usr/bin/env node
/**
 * Master Unified Strategy Comparison (Previous vs Present Dec 30 vs Today's Research vs Hybrids)
 * ────────────────────────────────────────────────────────────────────────────────────────────
 * Runs ALL strategies through the EXACT SAME capital-constrained portfolio simulator:
 *   - Rs. 2,000,000 starting capital, realistic slot sizing, 5-session per-symbol cooldown
 *   - T+1 Open entry with gap/chase cap & circuit guard, CDSC T+2 Demat lock (no exit before T+3)
 *   - Full NEPSE friction: 5-tier SEBON brokerage + 0.015% SEBON + Rs. 25 DP + 7.5% CGT
 *   - Windows:
 *       1. Full 4-Year Cycle:       2023-01-01 to latest (2026-12-29)
 *       2. Blind Out-of-Sample:     2024-10-01 to latest (2026-12-29)
 *       3. Recent 2026 Bear/Chop:   2026-01-01 to latest (2026-12-29)
 *
 * Run: node backtest/master_unified_strategy_comparison.mjs
 */

import fs from 'fs';
import path from 'path';
import { pathToFileURL, fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(__dirname, 'results_master_unified');
const REPORT_PATH = path.join(__dirname, 'MASTER_UNIFIED_STRATEGY_COMPARISON.md');

// Build a clean importable helper from dots_vs_ssd_head_to_head.mjs so we share 100% identical data & Dots engine
const baseSrc = fs.readFileSync(path.join(__dirname, 'dots_vs_ssd_head_to_head.mjs'), 'utf8')
  .replace(
    'return { equities, nepseRaw, marketDates };',
    'return { equities, nepseRaw, marketDates, rawStockMap };'
  )
  .replace(
    'return { dailyRecords, nepseRaw };',
    'return { dailyRecords, nepseRaw, breadthMa20Arr, marketDates };'
  )
  .replace(
    /\nmain\(\);\s*$/,
    '\nexport { loadMergedData, precomputeSignalsAndRegimes, calcNepseLegFee, computePerformanceStats, benchmarkIndexStats, INITIAL_CAPITAL, SHORT_TERM_CGT_RATE };\n'
  );

const tmpPath = path.join(__dirname, '_master_base_tmp.mjs');
fs.writeFileSync(tmpPath, baseSrc, 'utf8');
const base = await import(pathToFileURL(tmpPath).href);
const {
  loadMergedData,
  precomputeSignalsAndRegimes,
  calcNepseLegFee,
  computePerformanceStats,
  benchmarkIndexStats,
  INITIAL_CAPITAL,
  SHORT_TERM_CGT_RATE,
} = base;

// Load static fundamentals snapshot for Graham intrinsic (flagged with * in report for look-ahead caveat)
function loadGrahamMap() {
  const p = path.join(ROOT_DIR, 'src', 'data', 'nepse_fundamentals_latest.json');
  const map = new Map();
  if (!fs.existsSync(p)) return map;
  const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  for (const [k, v] of Object.entries(raw || {})) {
    if (!k || !v) continue;
    const sym = String(k).toUpperCase().trim();
    const eps = Number(v.eps ?? v.epsTtm ?? NaN);
    const bvps = Number(v.bvps ?? v.bookValue ?? NaN);
    const roe = Number(v.roe ?? v.roePct ?? NaN);
    const graham = (Number.isFinite(eps) && eps > 0 && Number.isFinite(bvps) && bvps > 0)
      ? Math.sqrt(22.5 * eps * bvps)
      : null;
    map.set(sym, { eps: Number.isFinite(eps) ? eps : null, bvps: Number.isFinite(bvps) ? bvps : null, roe: Number.isFinite(roe) ? roe : null, graham });
  }
  return map;
}

// Compute 5D or 15D broker metrics (exact cross-stripped BCR3, NBAR, Churn%, Lead persistence, VWAP diff vs raw close, NB3)
function computeBrokerWindow(eq, dt, winDays, rawClose) {
  const bDates = eq.broker.dates;
  let lo = 0, hi = bDates.length - 1, pos = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bDates[mid] <= dt) { pos = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  if (pos < winDays - 1) return null;

  const agg = new Map(); // brokerId -> { buyVol, sellVol, crossVol, buyAmt, sellAmt, buyDays }
  for (let k = pos - winDays + 1; k <= pos; k++) {
    const dayObj = eq.broker.dr[bDates[k]];
    if (!dayObj) continue;
    for (const [bid, arr] of Object.entries(dayObj)) {
      const bq = Number(arr[0]) || 0;
      const sq = Number(arr[1]) || 0;
      const ba = Number(arr[2]) || 0;
      const sa = Number(arr[3]) || 0;
      const cv = bq < sq ? bq : sq;
      let st = agg.get(bid);
      if (!st) { st = { buyVol: 0, sellVol: 0, crossVol: 0, buyAmt: 0, sellAmt: 0, buyDays: 0 }; agg.set(bid, st); }
      st.buyVol += bq;
      st.sellVol += sq;
      st.crossVol += cv;
      st.buyAmt += ba;
      st.sellAmt += sa;
      if (bq > sq && bq > 0) st.buyDays += 1;
    }
  }

  let extBuyTotal = 0, extSellTotal = 0, churnTotal = 0, rawBuyTotal = 0, rawMatched = 0;
  const buyers = [];
  const sellers = [];
  const allNets = [];

  for (const [bid, b] of agg.entries()) {
    const eb = Math.max(0, b.buyVol - b.crossVol);
    const es = Math.max(0, b.sellVol - b.crossVol);
    extBuyTotal += eb;
    extSellTotal += es;
    churnTotal += Math.min(eb, es);
    rawBuyTotal += b.buyVol;
    rawMatched += Math.min(b.buyVol, b.sellVol);
    const netVol = b.buyVol - b.sellVol;
    const netAmt = b.buyAmt - b.sellAmt;
    allNets.push(netVol);
    if (netVol > 0) {
      buyers.push({ bid, extBuy: eb, netVol, netAmt, buyDays: b.buyDays, buyVwap: b.buyVol > 0 ? b.buyAmt / b.buyVol : null });
    } else if (netVol < 0) {
      sellers.push({ bid, extSell: es, netVol: -netVol });
    }
  }
  if (extBuyTotal < 1000 || rawBuyTotal <= 0) return null;

  buyers.sort((a, b) => b.netAmt - a.netAmt);
  sellers.sort((a, b) => b.netVol - a.netVol);
  allNets.sort((a, b) => b - a);

  const top3ExtBuy = buyers.slice(0, 3).reduce((s, b) => s + b.extBuy, 0);
  const top3NetBuy = buyers.slice(0, 3).reduce((s, b) => s + b.netVol, 0);
  const top3NetSell = sellers.slice(0, 3).reduce((s, b) => s + b.netVol, 0);
  const bcr3 = Math.min(100, (top3ExtBuy / extBuyTotal) * 100);
  const nbar = top3NetSell > 0 ? top3NetBuy / top3NetSell : (top3NetBuy > 0 ? 3.0 : 1.0);
  const churnCrossStripped = Math.min(100, (churnTotal / extBuyTotal) * 100);
  const churnRaw = Math.min(100, (rawMatched / rawBuyTotal) * 100);
  const nb3Raw = Math.max(0, (allNets[0] || 0) + (allNets[1] || 0) + (allNets[2] || 0)) / rawBuyTotal;

  const lead = buyers[0];
  const leadDays = lead ? lead.buyDays : 0;
  const vwapDiffPct = (lead && lead.buyVwap && lead.buyVwap > 0 && rawClose > 0)
    ? ((rawClose - lead.buyVwap) / lead.buyVwap) * 100
    : null;

  return { bcr3, nbar, churn: churnCrossStripped, churnRaw, nb3: nb3Raw, leadDays, vwapDiffPct };
}

function enrichDailyRecords(data, pre) {
  const t0 = Date.now();
  const { equities, rawStockMap, marketDates } = data;
  const { dailyRecords, breadthMa20Arr } = pre;
  const grahamMap = loadGrahamMap();

  const breadthByDate = new Map();
  for (let i = 0; i < marketDates.length; i++) breadthByDate.set(marketDates[i], (breadthMa20Arr[i] ?? 0.5) * 100);

  // Precompute technical arrays per equity
  for (const eq of equities.values()) {
    const cs = eq.candles;
    const n = cs.length;
    const ema20 = new Float64Array(n);
    const sma50 = new Float64Array(n);
    const rsi14 = new Float64Array(n);
    const rvol20 = new Float64Array(n);
    const vdu = new Uint8Array(n);
    const bbw20 = new Float64Array(n);
    const atr14Pct = new Float64Array(n);
    const ret63 = new Float64Array(n);
    const posCircStreak = new Uint8Array(n);

    const k20 = 2 / 21;
    let avgG = 0, avgL = 0, trSum = 0;
    for (let i = 0; i < n; i++) {
      const c = cs[i];
      ema20[i] = i === 0 ? c.close : c.close * k20 + ema20[i - 1] * (1 - k20);

      if (i >= 49) {
        let s = 0; for (let j = i - 49; j <= i; j++) s += cs[j].close;
        sma50[i] = s / 50;
      }
      if (i >= 63 && cs[i - 63].close > 0) ret63[i] = c.close / cs[i - 63].close - 1;
      else ret63[i] = NaN;

      // Wilder RSI14
      if (i > 0) {
        const diff = c.close - cs[i - 1].close;
        const g = diff > 0 ? diff : 0;
        const l = diff < 0 ? -diff : 0;
        if (i <= 14) { avgG += g / 14; avgL += l / 14; }
        else { avgG = (avgG * 13 + g) / 14; avgL = (avgL * 13 + l) / 14; }
        rsi14[i] = i >= 14 ? (avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL)) : 50;
      } else rsi14[i] = 50;

      // ATR14%
      const tr = i === 0 ? (c.high - c.low) : Math.max(c.high - c.low, Math.abs(c.high - cs[i - 1].close), Math.abs(c.low - cs[i - 1].close));
      if (i < 14) trSum += tr;
      else trSum = trSum - trSum / 14 + tr;
      atr14Pct[i] = (i >= 13 && c.close > 0) ? ((trSum / 14) / c.close) * 100 : 3.0;

      // Volume / RVOL / VDU / BBW20
      if (i >= 19) {
        let v20 = 0, v5 = 0, m20 = 0;
        for (let j = i - 19; j <= i; j++) { v20 += cs[j].volume; m20 += cs[j].close; if (j >= i - 4) v5 += cs[j].volume; }
        const avgV20 = v20 / 20;
        const avgV5 = v5 / 5;
        rvol20[i] = avgV20 > 0 ? c.volume / avgV20 : 1;
        vdu[i] = (avgV20 > 0 && avgV5 < avgV20 * 0.65) ? 1 : 0;
        const mean = m20 / 20;
        let sq = 0; for (let j = i - 19; j <= i; j++) sq += (cs[j].close - mean) ** 2;
        const sd = Math.sqrt(sq / 20);
        bbw20[i] = mean > 0 ? ((4 * sd) / mean) * 100 : 20;
      } else { rvol20[i] = 1; bbw20[i] = 20; }

      // Positive circuit streak
      const prevC = i > 0 ? cs[i - 1].close : 0;
      const pct = prevC > 0 ? (c.close / prevC - 1) : 0;
      const circThr = c.date >= '2026-04-01' ? 0.145 : 0.095;
      posCircStreak[i] = pct >= circThr ? (i > 0 ? posCircStreak[i - 1] + 1 : 1) : 0;
    }

    eq.extra = { ema20, sma50, rsi14, rvol20, vdu, bbw20, atr14Pct, ret63, posCircStreak };
    eq.graham = grahamMap.get(eq.sym) || null;
  }

  // Enrich each dailyRecord with all-liquid candidates + alpha sniper + momentum + broker features
  const dates = Array.from(dailyRecords.keys()).sort();
  for (const dt of dates) {
    const rec = dailyRecords.get(dt);
    rec.breadthPct = breadthByDate.get(dt) ?? 50;

    // Cross-sectional 63d RS percentile among liquid equities
    const retList = [];
    for (const eq of equities.values()) {
      const i = eq.idxByDate.get(dt);
      if (i === undefined || i < 65) continue;
      if (eq.feat.turn20[i] < 1_500_000 || eq.candles[i].close < 50) continue;
      const r63 = eq.extra.ret63[i];
      if (Number.isFinite(r63)) retList.push([eq.sym, r63]);
    }
    retList.sort((a, b) => a[1] - b[1]);
    const rsMap = new Map();
    const rn = Math.max(1, retList.length - 1);
    for (let k = 0; k < retList.length; k++) rsMap.set(retList[k][0], (k / rn) * 100);

    // Index existing signals by symbol
    const sigBySym = new Map();
    for (const s of rec.signals) sigBySym.set(s.symbol, s);

    const allCandidates = [];
    for (const eq of equities.values()) {
      const i = eq.idxByDate.get(dt);
      if (i === undefined || i < 65) continue;
      const c = eq.candles[i];
      const turn20 = eq.feat.turn20[i];
      if (turn20 < 1_500_000 || c.close < 50) continue;

      const rawBar = rawStockMap.get(eq.sym)?.get(dt);
      const rawClose = rawBar?.close || c.close;
      const bf5 = computeBrokerWindow(eq, dt, 5, rawClose);
      const bf15 = computeBrokerWindow(eq, dt, 15, rawClose);
      const rs = rsMap.get(eq.sym) ?? 0;
      const ex = eq.extra;
      const g = eq.graham;

      const existing = sigBySym.get(eq.sym);

      // Alpha Sniper Track 1 / Track 2 / Track 3 qualification (exact rules from alphaSniperEngine.mjs)
      const commonOk =
        turn20 >= 2_500_000 &&
        ex.rvol20[i] < 1.5 &&
        ex.rsi14[i] <= 70 &&
        ex.posCircStreak[i] < 2 &&
        !eq.feat.isCircuit[i];

      const inst5Ok = Boolean(
        bf5 &&
        bf5.bcr3 >= 28 && bf5.bcr3 < 58 &&
        bf5.nbar >= 1.3 &&
        bf5.leadDays >= 3 &&
        bf5.churn < 35 &&
        bf5.vwapDiffPct !== null && bf5.vwapDiffPct >= -4.0 && bf5.vwapDiffPct <= 2.5
      );
      const inst15Ok = Boolean(
        bf15 &&
        bf15.bcr3 >= 25 && bf15.bcr3 < 58 &&
        bf15.nbar >= 1.25 &&
        bf15.churn < 35 &&
        bf15.vwapDiffPct !== null && bf15.vwapDiffPct >= -5.0 && bf15.vwapDiffPct <= 3.0
      );
      const isGraham115 = Boolean(g?.graham && rawClose <= g.graham * 1.15 && (g.eps ?? 0) >= 10);
      const isGraham120 = Boolean(g?.graham && rawClose <= g.graham * 1.20 && (g.eps ?? 0) >= 10);
      const passesQuiet = ex.vdu[i] === 1 || ex.bbw20[i] <= 9.5;

      const asT1 = commonOk && inst5Ok && isGraham115 && rs >= 75 && passesQuiet;
      const asT2 = commonOk && inst5Ok && rs >= 80 && ex.vdu[i] === 1;
      const asT3 = commonOk && inst15Ok && isGraham120;

      // ATR-based Alpha Sniper plan (exact buildExecutionPlan formula)
      const atr = ex.atr14Pct[i] || 3.0;
      const asSlPct = Math.min(8.5, Math.max(4.5, atr * 1.75)) / 100;
      const asT2Pct = Math.min(18.0, asSlPct * 100 * 2.0) / 100;

      const merged = {
        symbol: eq.sym,
        sector: eq.sector,
        signalClose: c.close,
        turn20,
        rs,
        ema20: ex.ema20[i],
        sma50: ex.sma50[i],
        rsi14: ex.rsi14[i],
        rvol20: ex.rvol20[i],
        vdu: ex.vdu[i] === 1,
        atr14Pct: atr,
        asSlPct,
        asT2Pct,
        // Broker 5D / 15D
        nb3_5: bf5?.nb3 ?? 0,
        churn_5: bf5?.churnRaw ?? 100,
        churnCS_5: bf5?.churn ?? 100,
        bcr3_5: bf5?.bcr3 ?? 0,
        nbar_5: bf5?.nbar ?? 0,
        churnCS_15: bf15?.churn ?? 100,
        // Alpha Sniper tracks
        asT1,
        asT2,
        asT3,
        asScore: rs * 0.4 + (asT1 ? 25 : 0) + (asT2 ? 20 : 0) + (asT3 ? 22 : 0) + Math.min(15, (bf5?.nbar || bf15?.nbar || 0) * 5),
        // Existing Dots + S_SD fields (if present)
        isEligSsd: existing?.isEligSsd ?? false,
        ssdRaw: existing?.ssdRaw ?? -99,
        ssdPct: existing?.ssdPct ?? 0,
        stance: existing?.stance ?? 'NONE',
        tier: existing?.tier ?? 'NONE',
        dotScore: existing?.dotScore ?? 0,
        wrPct: existing?.wrPct ?? 0,
        isTrapSpike: existing?.isTrapSpike ?? false,
        tpPct: existing?.tpPct ?? 0.18,
        trailArmPct: existing?.trailArmPct ?? 0.10,
        trailDropPct: existing?.trailDropPct ?? 0.05,
        stopPct: existing?.stopPct ?? 0.09,
        maxHoldDays: existing?.maxHoldDays ?? 45,
      };
      allCandidates.push(merged);
    }
    rec.allCandidates = allCandidates;
  }
  console.log(`Enriched ${dates.length} daily records with Alpha Sniper, Momentum & Broker metrics in ${((Date.now() - t0) / 1000).toFixed(1)}s.`);
}

// Unified Portfolio Simulator supporting all exit archetypes cleanly
function simulatePortfolio(pre, cfg, startDate, endDate) {
  const { dailyRecords } = pre;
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

    let gate = 1.0;
    if (cfg.useFastGate) gate = rec.fastGate;
    if (cfg.maxBreadthPct !== undefined && rec.breadthPct > cfg.maxBreadthPct) gate = 0.0;

    const targetSlots = gate === 0 ? 0 : Math.max(1, Math.round(cfg.maxSlots * gate));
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

        const maxOpen = cfg.pullbackCap !== undefined
          ? sig.signalClose * cfg.pullbackCap
          : sig.signalClose * (1 + (cfg.chaseCap ?? 0.04));
        if (bar.open > maxOpen) continue;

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
        let stopP = 0, tpP = Infinity, trailArmP = Infinity, trailDrop = 0, maxHold = 20, beLockPct = 0;
        const ex = cfg.exit;
        if (ex.type === 'DOTS') {
          stopP = entryP * (1 - sig.stopPct);
          tpP = entryP * (1 + sig.tpPct);
          trailArmP = entryP * (1 + sig.trailArmPct);
          trailDrop = sig.trailDropPct;
          maxHold = sig.maxHoldDays;
        } else if (ex.type === 'ALPHA_SNIPER') {
          stopP = entryP * (1 - sig.asSlPct);
          tpP = entryP * (1 + sig.asT2Pct);
          trailArmP = entryP * (1 + sig.asSlPct * 1.5); // T1 locks BE+1.2%
          beLockPct = 0.012;
          maxHold = ex.maxHold ?? 20;
        } else if (ex.type === 'FIXED') {
          stopP = ex.stop ? entryP * (1 - ex.stop) : 0;
          tpP = ex.tp ? entryP * (1 + ex.tp) : Infinity;
          trailArmP = ex.trailArm ? entryP * (1 + ex.trailArm) : Infinity;
          trailDrop = ex.trailDrop ?? 0;
          beLockPct = ex.beLockPct ?? 0;
          maxHold = ex.maxHold ?? 40;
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
          beLockPct,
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
      if (!bar) { pos.sessionsHeld++; continue; }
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

      if (!exited && (pos.trailDrop > 0 || pos.beLockPct > 0)) {
        if (!pos.trailArmed && pos.peakPrice >= pos.trailArmP) pos.trailArmed = true;
        if (pos.trailArmed) {
          if (pos.trailDrop > 0) pos.stopP = Math.max(pos.stopP, pos.peakPrice * (1 - pos.trailDrop));
          if (pos.beLockPct > 0) pos.stopP = Math.max(pos.stopP, pos.entryPrice * (1 + pos.beLockPct));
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
    pending = rec.allCandidates.filter(cfg.filterFn).sort(cfg.sortFn);
  }

  return computePerformanceStats(cfg.name, equitySeries, dateSeries, expSeries, closedTrades);
}

const wrFirstSort = (a, b) => (b.wrPct - a.wrPct) || (b.dotScore - a.dotScore) || (b.ssdPct - a.ssdPct);
const byTurnDesc = (a, b) => b.turn20 - a.turn20;
const byAsScore = (a, b) => (b.asScore - a.asScore) || (b.rs - a.rs);
const isDots8 = (s) => s.isEligSsd && ((s.stance === 'STRONG_BUY' && s.ssdPct >= 70) || (s.stance === 'BUY_SETUP' && s.ssdPct >= 85));
const isDots5 = (s) => s.stance === 'STRONG_BUY' && s.isEligSsd && s.ssdPct >= 70;
const isMomE0 = (s) => s.rs >= 67 && s.nb3_5 >= 0.10 && s.churn_5 < 35;
const isMomE1 = (s) => s.rs >= 67 && s.nb3_5 >= 0.15 && s.churn_5 < 30;

const STRATEGIES = [
  // ERA 1: Previous App Strategies
  {
    era: 'Previous',
    name: 'P1_Dots_StrongBuy_Legacy',
    maxSlots: 5, useFastGate: false, chaseCap: 0.04, exit: { type: 'DOTS' },
    filterFn: (s) => s.stance === 'STRONG_BUY',
    sortFn: (a, b) => b.dotScore - a.dotScore,
  },
  {
    era: 'Previous',
    name: 'P2_Dots_5_Strong_SSD70',
    maxSlots: 5, useFastGate: true, chaseCap: 0.04, exit: { type: 'DOTS' },
    filterFn: isDots5,
    sortFn: (a, b) => (0.5 * b.dotScore + 0.5 * b.ssdPct) - (0.5 * a.dotScore + 0.5 * a.ssdPct),
  },
  {
    era: 'Previous',
    name: 'P3_Dots_8_TierAB_SSD85',
    maxSlots: 5, useFastGate: true, chaseCap: 0.04, exit: { type: 'DOTS' },
    filterFn: isDots8,
    sortFn: wrFirstSort,
  },
  {
    era: 'Previous',
    name: 'P4_Clean_SSD85_20d',
    maxSlots: 10, useFastGate: true, chaseCap: 0.018, exit: { type: 'FIXED', maxHold: 20 },
    filterFn: (s) => s.isEligSsd && s.ssdPct >= 85 && s.stance !== 'AVOID' && s.stance !== 'EXIT_DISTRIBUTION' && !s.isTrapSpike,
    sortFn: (a, b) => b.ssdPct - a.ssdPct,
  },
  {
    era: 'Previous',
    name: 'P5_StrategyLab_EMA20_50',
    maxSlots: 5, useFastGate: false, chaseCap: 0.04, exit: { type: 'FIXED', stop: 0.06, tp: 0.12, maxHold: 40 },
    filterFn: (s) => s.signalClose > s.ema20 && s.ema20 > s.sma50 && s.rsi14 >= 45 && s.rsi14 <= 68,
    sortFn: byTurnDesc,
  },

  // ERA 2: Present Integration (Dec 30 Triple-Track Alpha Sniper)
  {
    era: 'Present (Dec 30)',
    name: 'C1_AlphaSniper_T1_Graham*',
    maxSlots: 5, useFastGate: false, maxBreadthPct: 50, chaseCap: 0.04, exit: { type: 'ALPHA_SNIPER', maxHold: 20 },
    filterFn: (s) => s.asT1,
    sortFn: byAsScore,
  },
  {
    era: 'Present (Dec 30)',
    name: 'C2_AlphaSniper_T2_QuietAlpha',
    maxSlots: 5, useFastGate: false, maxBreadthPct: 50, chaseCap: 0.04, exit: { type: 'ALPHA_SNIPER', maxHold: 20 },
    filterFn: (s) => s.asT2,
    sortFn: byAsScore,
  },
  {
    era: 'Present (Dec 30)',
    name: 'C3_AlphaSniper_T3_15D_SM13*',
    maxSlots: 5, useFastGate: false, maxBreadthPct: 50, chaseCap: 0.04, exit: { type: 'ALPHA_SNIPER', maxHold: 20 },
    filterFn: (s) => s.asT3,
    sortFn: byAsScore,
  },
  {
    era: 'Present (Dec 30)',
    name: 'C4_AlphaSniper_TripleTrack_20d*',
    maxSlots: 5, useFastGate: false, maxBreadthPct: 50, chaseCap: 0.04, exit: { type: 'ALPHA_SNIPER', maxHold: 20 },
    filterFn: (s) => s.asT1 || s.asT2 || s.asT3,
    sortFn: byAsScore,
  },
  {
    era: 'Present (Dec 30)',
    name: 'C5_AlphaSniper_Triple_NoBrCap_40d*',
    maxSlots: 5, useFastGate: false, chaseCap: 0.04, exit: { type: 'ALPHA_SNIPER', maxHold: 40 },
    filterFn: (s) => s.asT1 || s.asT2 || s.asT3,
    sortFn: byAsScore,
  },

  // ERA 3: Today's Research Strategies (Zero Look-Ahead)
  {
    era: 'Research (Today)',
    name: 'R1_MomRS67_BrokerE0_Hold60',
    maxSlots: 5, useFastGate: false, chaseCap: 0.04, exit: { type: 'FIXED', stop: 0.10, maxHold: 60 },
    filterFn: isMomE0,
    sortFn: byTurnDesc,
  },
  {
    era: 'Research (Today)',
    name: 'R2_MomRS67_BrokerE1_TP6_SL10',
    maxSlots: 5, useFastGate: false, chaseCap: 0.04, exit: { type: 'FIXED', stop: 0.10, tp: 0.06, maxHold: 40 },
    filterFn: isMomE1,
    sortFn: byTurnDesc,
  },
  {
    era: 'Research (Today)',
    name: 'R3_MomRS67_BrokerE0_TP6_SL10',
    maxSlots: 5, useFastGate: false, chaseCap: 0.04, exit: { type: 'FIXED', stop: 0.10, tp: 0.06, maxHold: 40 },
    filterFn: isMomE0,
    sortFn: byTurnDesc,
  },
  {
    era: 'Research (Today)',
    name: 'R4_MomRS67_BrokerE0_TP15_SL10',
    maxSlots: 5, useFastGate: false, chaseCap: 0.04, exit: { type: 'FIXED', stop: 0.10, tp: 0.15, maxHold: 60 },
    filterFn: isMomE0,
    sortFn: byTurnDesc,
  },

  // ERA 4: NEW Hybrid Combinations (Previous + Present + Research)
  {
    era: 'Hybrid (New)',
    name: 'H1_Dots8_Plus_Churn35',
    maxSlots: 5, useFastGate: true, chaseCap: 0.04, exit: { type: 'DOTS' },
    filterFn: (s) => isDots8(s) && s.churn_5 < 35,
    sortFn: wrFirstSort,
  },
  {
    era: 'Hybrid (New)',
    name: 'H2_Dots8_Plus_NB3_10_Churn35',
    maxSlots: 5, useFastGate: true, chaseCap: 0.04, exit: { type: 'DOTS' },
    filterFn: (s) => isDots8(s) && s.nb3_5 >= 0.10 && s.churn_5 < 35,
    sortFn: wrFirstSort,
  },
  {
    era: 'Hybrid (New)',
    name: 'H3_Dots8_Churn35_HighWR_TP6',
    maxSlots: 5, useFastGate: true, chaseCap: 0.04, exit: { type: 'FIXED', stop: 0.10, tp: 0.06, maxHold: 40 },
    filterFn: (s) => isDots8(s) && s.churn_5 < 35,
    sortFn: wrFirstSort,
  },
  {
    era: 'Hybrid (New)',
    name: 'H4_Dots8_Churn35_TP10_SL8_Trail',
    maxSlots: 5, useFastGate: true, chaseCap: 0.04, exit: { type: 'FIXED', stop: 0.08, tp: 0.10, trailArm: 0.06, beLockPct: 0.012, maxHold: 45 },
    filterFn: (s) => isDots8(s) && s.churn_5 < 35,
    sortFn: wrFirstSort,
  },
  {
    era: 'Hybrid (New)',
    name: 'H5_Dots5_Pullback985_Churn35',
    maxSlots: 5, useFastGate: true, pullbackCap: 0.985, exit: { type: 'DOTS' },
    filterFn: (s) => isDots5(s) && s.churn_5 < 35,
    sortFn: wrFirstSort,
  },
  {
    era: 'Hybrid (New)',
    name: 'H6_MomBrokerE0_FastGate_TP6',
    maxSlots: 5, useFastGate: true, chaseCap: 0.04, exit: { type: 'FIXED', stop: 0.10, tp: 0.06, maxHold: 40 },
    filterFn: isMomE0,
    sortFn: byTurnDesc,
  },
  {
    era: 'Hybrid (New)',
    name: 'H7_MomBrokerE0_FastGate_TP12_SL8',
    maxSlots: 5, useFastGate: true, chaseCap: 0.04, exit: { type: 'FIXED', stop: 0.08, tp: 0.12, trailArm: 0.06, beLockPct: 0.012, maxHold: 50 },
    filterFn: isMomE0,
    sortFn: byTurnDesc,
  },
  {
    era: 'Hybrid (New)',
    name: 'H8_GrandHybrid_Dots8_OR_MomE1_TP8',
    maxSlots: 5, useFastGate: true, chaseCap: 0.04, exit: { type: 'FIXED', stop: 0.08, tp: 0.08, maxHold: 40 },
    filterFn: (s) => (isDots8(s) && s.churn_5 < 35) || isMomE1(s),
    sortFn: (a, b) => ((isDots8(b) ? 100 : 0) - (isDots8(a) ? 100 : 0)) || (b.wrPct - a.wrPct) || (b.turn20 - a.turn20),
  },
];

function formatTable(rows) {
  let out = '| Era | Strategy | Trades | Net Win% | Total Net% | CAGR% | Sharpe | MaxDD% | PF | AvgWin / AvgLoss | Exp% |\n';
  out += '|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|\n';
  for (const r of rows) {
    const wl = r.avg_win_pct !== '' ? `+${r.avg_win_pct}% / ${r.avg_loss_pct}%` : '—';
    out += `| ${r.era} | ${r.variant} | ${r.trades} | ${r.net_win_rate_pct === '' ? '—' : `**${r.net_win_rate_pct}%**`} | ${r.total_net_ret_pct}% | ${r.cagr_pct}% | ${r.daily_sharpe} | ${r.max_dd_pct}% | ${r.profit_factor === '' ? '—' : `${r.profit_factor}x`} | ${wl} | ${r.avg_exp_pct}% |\n`;
  }
  return out;
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const data = loadMergedData();
  const pre = precomputeSignalsAndRegimes(data);
  enrichDailyRecords(data, pre);

  const lastDate = Array.from(pre.dailyRecords.keys()).sort().slice(-1)[0];
  const windows = [
    { key: 'FULL_4YR', title: `Full 4-Year Cycle (2023-01-01 to ${lastDate})`, start: '2023-01-01', end: lastDate },
    { key: 'BLIND_OOS', title: `Blind Out-of-Sample (2024-10-01 to ${lastDate})`, start: '2024-10-01', end: lastDate },
    { key: 'RECENT_2026', title: `Recent 2026 Bear/Chop (2026-01-01 to ${lastDate})`, start: '2026-01-01', end: lastDate },
  ];

  const allOut = {};
  let md = `# Master Unified Strategy Backdate Test (Previous vs Present vs Research vs Hybrids)\n\n`;
  md += `**Generated:** ${new Date().toISOString()} | **Universe:** ${data.equities.size} corporate-action-adjusted pure NEPSE equities | **End Date:** ${lastDate}\n\n`;
  md += `**Identical Portfolio Simulation Rules:** Rs. 2,000,000 starting capital, capital-constrained non-overlapping slots, 5-session per-symbol cooldown, T+1 Open entry with chase/circuit guards, CDSC T+2 Demat lock, 5-tier SEBON brokerage + 0.015% SEBON + Rs. 25 DP + 7.5% CGT.\n\n`;
  md += `> \`*\` Strategies marked with \`*\` use the current fundamentals snapshot (\`nepse_fundamentals_latest.json\`) for Graham intrinsic values, so historical backtests carry static-fundamental look-ahead bias. All unmarked strategies are 100% strictly causal.\n`;

  for (const w of windows) {
    const bench = { era: 'Benchmark', ...benchmarkIndexStats(pre.nepseRaw, w.start, w.end) };
    const rows = [bench];
    for (const s of STRATEGIES) {
      const res = simulatePortfolio(pre, s, w.start, w.end);
      rows.push({ era: s.era, ...res });
    }
    allOut[w.key] = rows;
    md += `\n## ${w.title}\n\n` + formatTable(rows);
  }

  fs.writeFileSync(path.join(OUT_DIR, 'master_comparison.json'), JSON.stringify(allOut, null, 2));
  fs.writeFileSync(REPORT_PATH, md, 'utf8');
  try { fs.unlinkSync(tmpPath); } catch (_) {}

  console.log('\n=== DONE ===');
  console.log(`Report saved to ${REPORT_PATH}`);
  for (const w of windows) {
    console.log(`\n### ${w.title}`);
    for (const r of allOut[w.key]) {
      console.log(`${r.variant.padEnd(36)} | N=${String(r.trades).padStart(3)} | WR=${String(r.net_win_rate_pct).padStart(5)}% | Net=${String(r.total_net_ret_pct).padStart(7)}% | Sh=${String(r.daily_sharpe).padStart(5)} | DD=${String(r.max_dd_pct).padStart(6)}% | PF=${String(r.profit_factor).padStart(5)}`);
    }
  }
}

main();
