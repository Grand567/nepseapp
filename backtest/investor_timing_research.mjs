#!/usr/bin/env node
/**
 * Clean Investor Timing & NEPSE Bounce-Back Research (2023–2026)
 * ─────────────────────────────────────────────────────────────────────────────
 * Goes beyond index-only bounce stats to answer the real investor question:
 *   "What market-wide bounce & traffic-light gate actually produces the highest
 *    NET-OF-FEE profit, win rate, Sharpe, and lowest drawdown when deploying real
 *    money into Drabyashree NEPSE's #5 Dots, #8 Tier-B, and #9 Clean S_SD?"
 *
 * Part 1: Event study of NEW NEPSE bounce detectors (2022–2026 & Blind OOS):
 *   - Official NEPSE 2-Day Confirmed MA20 Reclaim
 *   - O'Neil Follow-Through Day (FTD) adapted for NEPSE
 *   - Breadth Thrust B1 (<40 -> >60) & B1b (<40 -> >55)
 *   - 2-Day Broad Green Persistence (adv% >= 58% x 2d below MA20)
 *   - Up-Day vs Down-Day Turnover Ratio (5d UpTO / TotTO >= 65% below MA20)
 *   - Market-Wide Broker Smart-Money Diffusion (% liquid stocks net Top-5 broker accum)
 *
 * Part 2: Real Stock Portfolio Backtest (T+1 Open, CDSC T+2 lock, 5-tier SEBON fee,
 *         0.015% SEBON, Rs.25 DP, 7.5% CGT) comparing 8 Investor Traffic-Light Gates
 *         on #5 Dots, #8 Tier-B, #9 Clean S_SD (<=1000), and a Combined Investor Book.
 *
 * Run: node backtest/investor_timing_research.mjs
 */

import fs from 'fs';
import path from 'path';
import { pathToFileURL, fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_PATH = path.join(__dirname, 'dots_vs_ssd_head_to_head.mjs');
const OUT_DIR = path.join(__dirname, 'results_investor_timing');
const REPORT_PATH = path.join(__dirname, 'INVESTOR_TIMING_RESEARCH_REPORT.md');

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const median = (a) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');

// Derive an importable module from dots_vs_ssd_head_to_head.mjs with ZERO drift
const rawSrc = fs.readFileSync(SRC_PATH, 'utf8');

let patched = rawSrc
  .replace(
    `if (bar.open > sig.signalClose * (1 + config.chaseCap)) continue;`,
    `const effCap = (config.yellowDipMult && gate > 0 && gate < 1) ? config.yellowDipMult : (1 + config.chaseCap);
        if (bar.open > sig.signalClose * effCap) continue;`
  )
  .replace(
    `if (lastExitIdx.has(sig.symbol) && (dIdx - lastExitIdx.get(sig.symbol)) < 5) continue;`,
    `if (lastExitIdx.has(sig.symbol) && (dIdx - lastExitIdx.get(sig.symbol)) < 5) continue;
        if (config.maxLtp && sig.signalClose > config.maxLtp) continue;`
  )
  .replace(
    `const gate = config.useFastGate ? rec.fastGate : 1.0;`,
    `const gate = config.gateFn ? config.gateFn(dt, rec) : (config.useFastGate ? rec.fastGate : 1.0);`
  )
  .replace(
    `const gate = rec.fastGate;`,
    `const gate = config.gateFn ? config.gateFn(dt, rec) : rec.fastGate;`
  )
  .replace(
    `tryEnterSleeve(pendingDots, 'DOTS', openDotsSlots, dotsBudget, config.dotsChaseCap ?? 0.04);`,
    `tryEnterSleeve(pendingDots, 'DOTS', openDotsSlots, dotsBudget, (config.yellowDipCap !== undefined && gate > 0 && gate < 1) ? config.yellowDipCap : (config.dotsChaseCap ?? 0.04));`
  );

const mainIdx = patched.indexOf('function main() {');
if (mainIdx < 0) throw new Error('Could not find main() in dots_vs_ssd_head_to_head.mjs');
patched = patched.slice(0, mainIdx) + `
export { loadMergedData, precomputeSignalsAndRegimes, simulateVariant, simulateRegimeSwitched, benchmarkIndexStats };
`;

const tmpPath = path.join(__dirname, '._tmp_investor_timing_engine.mjs');
fs.writeFileSync(tmpPath, patched, 'utf8');

try {
  const mod = await import(pathToFileURL(tmpPath).href);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const data = mod.loadMergedData();
  const pre = mod.precomputeSignalsAndRegimes(data);

  // ── Compute Official NEPSE Index + Market-Wide Broker Diffusion + Breadth Indicators ──
  const nepseRaw = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'src', 'data', 'nepse_index_baseline.json'), 'utf8'))
    .map((b) => ({
      date: String(b.date).slice(0, 10),
      o: Number(b.open) || Number(b.close),
      h: Number(b.high) || Number(b.close),
      l: Number(b.low) || Number(b.close),
      c: Number(b.close),
      t: Number(b.turnover) || 0,
    }))
    .filter((b) => b.c > 0 && b.date >= '2021-10-01')
    .sort((a, b) => a.date.localeCompare(b.date));

  const N = nepseRaw.length;
  const C = nepseRaw.map((b) => b.c);
  const T = nepseRaw.map((b) => b.t);
  const nepseMa20 = new Array(N).fill(null);
  const nepseMa50 = new Array(N).fill(null);
  const nepseT20 = new Array(N).fill(null);
  const upToRatio5 = new Array(N).fill(null);
  const ftdFlag = new Array(N).fill(false);

  for (let i = 0; i < N; i++) {
    if (i >= 19) {
      let s = 0, ts = 0;
      for (let k = i - 19; k <= i; k++) { s += C[k]; ts += T[k]; }
      nepseMa20[i] = s / 20;
      nepseT20[i] = ts / 20;
    }
    if (i >= 49) {
      let s = 0;
      for (let k = i - 49; k <= i; k++) s += C[k];
      nepseMa50[i] = s / 50;
    }
    if (i >= 5) {
      let upT = 0, totT = 0;
      for (let k = i - 4; k <= i; k++) {
        totT += T[k];
        if (C[k] > C[k - 1]) upT += T[k];
      }
      upToRatio5[i] = totT > 0 ? (upT / totT) * 100 : 50;
    }
  }

  // Compute daily pure-equity advance% & Market-Wide Top-5 Broker Accumulation Diffusion
  const advPctByDate = new Map();
  const brokerDiffByDate = new Map(); // % of liquid stocks with positive 5D Top-5 net broker flow
  const brokerNetRatioByDate = new Map(); // market-wide avg top5Net / totalVol across liquid stocks
  const aggAdv = new Map();
  const aggBrk = new Map();

  for (const eq of data.equities.values()) {
    const cs = eq.candles;
    const bDr = eq.broker.dr;
    const bDates = eq.broker.dates;
    let bp = 0;
    for (let i = 1; i < cs.length; i++) {
      const dt = cs[i].date;
      if (dt < '2022-01-01') continue;
      const r = cs[i - 1].close > 0 ? cs[i].close / cs[i - 1].close - 1 : 0;
      if (Math.abs(r) <= 0.165) {
        const a = aggAdv.get(dt) || { adv: 0, dec: 0 };
        if (r > 0) a.adv++;
        else if (r < 0) a.dec++;
        aggAdv.set(dt, a);
      }
      while (bp < bDates.length && bDates[bp] <= dt) bp++;
      const pos = bp - 1;
      if (pos >= 4 && bDates[pos] === dt && cs[i].turnover >= 1_500_000) {
        const net = new Map();
        let totV = 0;
        for (let k = pos - 4; k <= pos; k++) {
          const dayB = bDr[bDates[k]];
          if (!dayB) continue;
          for (const [br, arr] of Object.entries(dayB)) {
            const bq = Number(arr[0]) || 0;
            const sq = Number(arr[1]) || 0;
            totV += bq;
            net.set(br, (net.get(br) || 0) + (bq - sq));
          }
        }
        if (totV > 0) {
          const vals = Array.from(net.values());
          const posTop5 = vals.filter((v) => v > 0).sort((a, b) => b - a).slice(0, 5).reduce((a, b) => a + b, 0);
          const negTop5 = vals.filter((v) => v < 0).map((v) => -v).sort((a, b) => b - a).slice(0, 5).reduce((a, b) => a + b, 0);
          const brImb = (posTop5 - negTop5) / totV; // > 0 means buyer concentration beats seller concentration!
          const b = aggBrk.get(dt) || { accum: 0, tot: 0, sumImb: 0 };
          b.tot++;
          if (brImb > 0.03) b.accum++;
          b.sumImb += brImb;
          aggBrk.set(dt, b);
        }
      }
    }
  }
  for (const [dt, a] of aggAdv.entries()) {
    if (a.adv + a.dec >= 50) advPctByDate.set(dt, (a.adv / (a.adv + a.dec)) * 100);
  }
  for (const [dt, b] of aggBrk.entries()) {
    if (b.tot >= 25) {
      brokerDiffByDate.set(dt, (b.accum / b.tot) * 100);
      brokerNetRatioByDate.set(dt, (b.sumImb / b.tot) * 100);
    }
  }

  // Align series to nepseRaw dates
  const ADV = nepseRaw.map((b) => advPctByDate.get(b.date) ?? null);
  const BRK_DIFF = nepseRaw.map((b) => brokerDiffByDate.get(b.date) ?? null);
  const BRK_IMB = nepseRaw.map((b) => brokerNetRatioByDate.get(b.date) ?? null);
  const advEma10 = new Array(N).fill(null);
  let e10 = null;
  for (let i = 0; i < N; i++) {
    if (ADV[i] !== null) e10 = e10 === null ? ADV[i] : ADV[i] * (2 / 11) + e10 * (9 / 11);
    advEma10[i] = e10;
  }

  // O'Neil Follow-Through Day (FTD): Day 4-10 after a 20d low, close >= +1.2%, T[i] > T[i-1], adv% >= 60%, low hasn't broken pivot low
  for (let i = 25; i < N; i++) {
    const ret = C[i] / C[i - 1] - 1;
    if (ret < 0.012 || T[i] <= T[i - 1] || (ADV[i] ?? 0) < 60) continue;
    // Was there a 20d swing low 4..10 sessions ago that has held?
    for (let p = i - 10; p <= i - 4; p++) {
      let is20Low = true;
      for (let k = p - 19; k <= p; k++) {
        if (nepseRaw[k].l < nepseRaw[p].l) { is20Low = false; break; }
      }
      if (!is20Low) continue;
      let held = true;
      for (let k = p + 1; k <= i; k++) {
        if (nepseRaw[k].l < nepseRaw[p].l) { held = false; break; }
      }
      if (held) { ftdFlag[i] = true; break; }
    }
  }

  // Breadth Thrust flags: B1 (<40 -> >60 in 10d) and B1b (<40 -> >55 in 10d)
  const bt60Flag = new Array(N).fill(false);
  const bt55Flag = new Array(N).fill(false);
  for (let i = 15; i < N; i++) {
    if (advEma10[i] !== null && advEma10[i - 1] !== null) {
      if (advEma10[i] > 60 && advEma10[i - 1] <= 60) {
        for (let k = i - 10; k < i; k++) if (advEma10[k] !== null && advEma10[k] < 40) { bt60Flag[i] = true; break; }
      }
      if (advEma10[i] > 55 && advEma10[i - 1] <= 55) {
        for (let k = i - 10; k < i; k++) if (advEma10[k] !== null && advEma10[k] < 40) { bt55Flag[i] = true; break; }
      }
    }
  }

  // ── PART 1: New Bounce Signal Event Study (2022–2026 & Blind OOS) ───────────
  const newSignals = [
    { id: 'N1', label: 'NEPSE 2-Day Confirmed Close > MA20',
      fn: (i) => i >= 22 && nepseMa20[i] && nepseMa20[i - 1] && nepseMa20[i - 2]
        && C[i] > nepseMa20[i] && C[i - 1] > nepseMa20[i - 1] && C[i - 2] <= nepseMa20[i - 2] },
    { id: 'N2', label: "O'Neil FTD (Day 4-10 after 20d low, +1.2%, Vol↑, Adv≥60%)",
      fn: (i) => ftdFlag[i] },
    { id: 'N3', label: 'Breadth Thrust B1 (adv% EMA10 <40% → >60% in 10d)',
      fn: (i) => bt60Flag[i] },
    { id: 'N4', label: 'Breadth Thrust B1b (adv% EMA10 <40% → >55% in 10d)',
      fn: (i) => bt55Flag[i] },
    { id: 'N5', label: '2-Day Broad Green below MA20 (adv% ≥ 58% x 2d)',
      fn: (i) => nepseMa20[i] && C[i] < nepseMa20[i] && (ADV[i] ?? 0) >= 58 && (ADV[i - 1] ?? 0) >= 58 },
    { id: 'N6', label: 'Up-Day Turnover Dominance below MA20 (5d UpTO ≥ 65%)',
      fn: (i) => nepseMa20[i] && C[i] < nepseMa20[i] && (upToRatio5[i] ?? 0) >= 65 && (upToRatio5[i - 1] ?? 0) < 65 },
    { id: 'N7', label: 'Market Broker Smart-Money Surge below MA20 (Diff ≥ 55%)',
      fn: (i) => nepseMa20[i] && C[i] < nepseMa20[i] && (BRK_DIFF[i] ?? 0) >= 55 && (BRK_DIFF[i - 1] ?? 0) < 55 },
    { id: 'N8', label: 'Market Broker Net Imbalance > +3% + NEPSE > MA20',
      fn: (i) => nepseMa20[i] && C[i] > nepseMa20[i] && C[i - 1] <= nepseMa20[i - 1] && (BRK_IMB[i] ?? -99) > 0 },
  ];

  const evalEventWindow = (sDate, eDate) => {
    const rows = [];
    for (const sig of newSignals) {
      let last = -999;
      const f5 = [], f10 = [], f20 = [], maes = [], fbs = [];
      for (let i = 25; i < N; i++) {
        if (nepseRaw[i].date < sDate || nepseRaw[i].date > eDate) continue;
        if (i - last < 10) continue;
        if (!sig.fn(i)) continue;
        last = i;
        if (i + 5 < N) f5.push((C[i + 5] / C[i] - 1) * 100);
        if (i + 10 < N) {
          f10.push((C[i + 10] / C[i] - 1) * 100);
          const minLow10 = Math.min(...nepseRaw.slice(i + 1, i + 11).map((b) => b.l));
          const priorLow10 = Math.min(...nepseRaw.slice(i - 9, i + 1).map((b) => b.l));
          maes.push((minLow10 / C[i] - 1) * 100);
          fbs.push(minLow10 < priorLow10 ? 1 : 0);
        }
        if (i + 20 < N) f20.push((C[i + 20] / C[i] - 1) * 100);
      }
      rows.push({
        signal: `${sig.id}: ${sig.label}`,
        n: f10.length,
        f5: fmt(mean(f5)),
        f10: fmt(mean(f10)),
        f20: fmt(mean(f20)),
        med20: fmt(median(f20)),
        wr10: f10.length ? fmt((f10.filter((x) => x > 0).length / f10.length) * 100, 1) : '—',
        wr20: f20.length ? fmt((f20.filter((x) => x > 0).length / f20.length) * 100, 1) : '—',
        mae10: fmt(mean(maes)),
        falseBtm: fbs.length ? fmt(mean(fbs) * 100, 1) : '—',
      });
    }
    return rows;
  };

  const evFull = evalEventWindow('2022-02-01', '2026-12-23');
  const evOos = evalEventWindow('2024-10-01', '2026-12-23');

  // ── Build Daily Gate Lookup Maps (Strictly Causal <= dt) ───────────────────
  const nepseMetaByDate = new Map();
  let daysSinceBt60 = 999;
  let daysSinceBt55 = 999;
  let daysSinceFtd = 999;
  let consecNepseAbv20 = 0;
  for (let i = 0; i < N; i++) {
    const abv20 = nepseMa20[i] !== null && C[i] > nepseMa20[i];
    const abv50 = nepseMa50[i] !== null && C[i] > nepseMa50[i];
    consecNepseAbv20 = abv20 ? consecNepseAbv20 + 1 : 0;
    if (bt60Flag[i]) daysSinceBt60 = 0; else daysSinceBt60++;
    if (bt55Flag[i]) daysSinceBt55 = 0; else daysSinceBt55++;
    if (ftdFlag[i]) daysSinceFtd = 0; else daysSinceFtd++;
    nepseMetaByDate.set(nepseRaw[i].date, {
      abv20,
      abv20_2d: consecNepseAbv20 >= 2,
      abv50,
      bt60Active: daysSinceBt60 <= 15,
      bt55Active: daysSinceBt55 <= 15,
      ftdActive: daysSinceFtd <= 15,
      brkDiff: BRK_DIFF[i],
      brkImb: BRK_IMB[i],
      advEma10: advEma10[i],
    });
  }

  // Also precompute 2-day confirmed FastGate (>0 for 2 consecutive days)
  const sortedRecDates = Array.from(pre.dailyRecords.keys()).sort();
  const fg2dByDate = new Map();
  for (let i = 0; i < sortedRecDates.length; i++) {
    const d = sortedRecDates[i];
    const g0 = pre.dailyRecords.get(d).fastGate;
    const g1 = i > 0 ? pre.dailyRecords.get(sortedRecDates[i - 1]).fastGate : g0;
    // Require 2 consecutive sessions to upgrade exposure; instant downgrade to protect capital
    fg2dByDate.set(d, Math.min(g0, g1));
  }

  // ── PART 2: Real Stock Portfolio Backtest Across 8 Investor Traffic-Light Gates ──
  const gateDefs = [
    {
      id: 'G0_FastGate_Live',
      desc: 'Current FastGate_MA20 (Baseline)',
      fn: (dt, rec) => rec.fastGate,
    },
    {
      id: 'G1_FastGate_2DayConfirm',
      desc: 'FastGate + 2-Day Upgrade Confirm (instant downgrade)',
      fn: (dt, rec) => fg2dByDate.get(dt) ?? rec.fastGate,
    },
    {
      id: 'G2_FastGate_AND_NepseMA20',
      desc: 'FastGate capped at 50% unless Official NEPSE > MA20',
      fn: (dt, rec) => {
        const m = nepseMetaByDate.get(dt);
        if (!m) return rec.fastGate;
        if (rec.fastGate >= 1.0 && !m.abv20) return 0.5;
        return rec.fastGate;
      },
    },
    {
      id: 'G3_FastGate_OR_NepseMA20_2d',
      desc: 'FastGate OR Official NEPSE 2d > MA20 unlocks 50%+',
      fn: (dt, rec) => {
        const m = nepseMetaByDate.get(dt);
        if (!m) return rec.fastGate;
        if (rec.fastGate === 0 && m.abv20_2d) return 0.5;
        return rec.fastGate;
      },
    },
    {
      id: 'G4_FastGate_Plus_BT60',
      desc: 'FastGate + Breadth Thrust B1 (<40→>60) boosts to 100% (15d)',
      fn: (dt, rec) => {
        const m = nepseMetaByDate.get(dt);
        if (m?.bt60Active) return 1.0;
        return rec.fastGate;
      },
    },
    {
      id: 'G5_FastGate_Plus_BT55_FTD',
      desc: 'FastGate + B1b (<40→>55) or FTD unlocks >= 50% (15d)',
      fn: (dt, rec) => {
        const m = nepseMetaByDate.get(dt);
        if (m?.bt60Active) return 1.0;
        if ((m?.bt55Active || m?.ftdActive) && rec.fastGate === 0) return 0.5;
        return rec.fastGate;
      },
    },
    {
      id: 'G6_Strict_GreenOnly',
      desc: 'GREEN ONLY (100% when FastGate=1.0 or B1 Thrust; 0% in chop)',
      fn: (dt, rec) => {
        const m = nepseMetaByDate.get(dt);
        if (m?.bt60Active || rec.fastGate >= 1.0) return 1.0;
        return 0.0;
      },
    },
    {
      id: 'G7_TrafficLight_YellowDip',
      desc: '3-State Traffic Light: RED 0% | YELLOW 50% (-1.5% Dip Limit) | GREEN 100% (+B1)',
      fn: (dt, rec) => {
        const m = nepseMetaByDate.get(dt);
        if (m?.bt60Active) return 1.0;
        return rec.fastGate;
      },
      yellowDipMult: 0.985,
      yellowDipCap: -0.015,
    },
  ];

  const wrFirstSort = (a, b) =>
    ((b.stance === 'STRONG_BUY' ? 1 : 0) - (a.stance === 'STRONG_BUY' ? 1 : 0)) ||
    (b.wrPct - a.wrPct) ||
    (b.ssdPct - a.ssdPct) ||
    (b.dotScore - a.dotScore);
  const ssdPctDescSort = (a, b) => (b.ssdPct - a.ssdPct) || (b.ssdRaw - a.ssdRaw);
  const blendSort = (a, b) => (0.5 * b.dotScore + 0.5 * b.ssdPct) - (0.5 * a.dotScore + 0.5 * a.ssdPct);

  const filter5 = (s) => s.stance === 'STRONG_BUY' && s.isEligSsd && s.ssdPct >= 70;
  const filter8 = (s) => s.isEligSsd && ((s.stance === 'STRONG_BUY' && s.ssdPct >= 70) || (s.stance === 'BUY_SETUP' && s.ssdPct >= 85));
  const filter9 = (s) => s.isEligSsd && s.ssdPct >= 85 && s.stance !== 'AVOID' && s.stance !== 'EXIT_DISTRIBUTION' && !s.isTrapSpike;

  const tracks = [
    {
      id: 'Track5_Dots',
      title: '#5 Dots STRONG_BUY + S_SD>=70 (Uncapped)',
      run: (g, sDt, eDt) => mod.simulateVariant(pre, {
        name: g.id, maxSlots: 5, useFastGate: true, chaseCap: 0.04, exitStyle: 'DOTS',
        gateFn: g.fn, yellowDipMult: g.yellowDipMult, filterFn: filter5, sortFn: blendSort,
      }, sDt, eDt),
    },
    {
      id: 'Track8_TierB',
      title: '#8 Dots + Tier-B S_SD>=85 (Uncapped)',
      run: (g, sDt, eDt) => mod.simulateVariant(pre, {
        name: g.id, maxSlots: 5, useFastGate: true, chaseCap: 0.04, exitStyle: 'DOTS',
        gateFn: g.fn, yellowDipMult: g.yellowDipMult, filterFn: filter8, sortFn: wrFirstSort,
      }, sDt, eDt),
    },
    {
      id: 'Track9_CleanSSD',
      title: '#9 Clean S_SD 20d (<=Rs.1000)',
      run: (g, sDt, eDt) => mod.simulateVariant(pre, {
        name: g.id, maxSlots: 10, useFastGate: true, chaseCap: 0.018, exitStyle: 'FIXED_20D',
        maxLtp: 1000, gateFn: g.fn, filterFn: filter9, sortFn: ssdPctDescSort,
      }, sDt, eDt),
    },
    {
      id: 'Unified_Investor_Book',
      title: 'Combined Investor Book (YELLOW=3 Dots / GREEN=3 Dots + 5 Clean S_SD)',
      run: (g, sDt, eDt) => mod.simulateRegimeSwitched(pre, {
        name: g.id,
        selectiveDotsSlots: 3, bullDotsSlots: 3, bullSsdSlots: 5, bullDotsWeight: 0.5,
        dotsChaseCap: 0.04, ssdChaseCap: 0.018,
        gateFn: g.fn, yellowDipCap: g.yellowDipCap,
        dotsFilterFn: filter8, dotsSortFn: wrFirstSort,
        ssdFilterFn: (s) => filter9(s) && s.signalClose <= 1000, ssdSortFn: ssdPctDescSort,
      }, sDt, eDt),
    },
  ];

  const windows = [
    ['FULL_4Y', '2023-01-01', '2026-12-08'],
    ['BLIND_OOS', '2024-10-01', '2026-12-08'],
    ['CHOP_2026', '2026-01-01', '2026-12-08'],
  ];

  const md = [
    '# Clean Investor Timing & NEPSE Bounce-Back Research (2022–2026)',
    '',
    'Tests both **index-level bounce signals** and their **actual net-of-fee stock portfolio impact** (`T+1 Open`, CDSC `T+2` lock, 5-tier SEBON brokerage, `0.015%` SEBON, Rs. 25 DP, `7.5%` short-term CGT).',
    '',
    '## Part 1: New NEPSE Bounce & Confirmation Signals (Index Close-to-Close)',
    '',
    '### Breadth Era (`2022-02-01` to `2026-12-23`)',
    '| Signal | N | 5d% | 10d% | 20d% | Med 20d% | WR 10d | WR 20d | MAE 10d% | False Bottom |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...evFull.map((r) => `| ${r.signal} | ${r.n} | ${r.f5} | ${r.f10} | ${r.f20} | ${r.med20} | ${r.wr10}% | ${r.wr20}% | ${r.mae10} | ${r.falseBtm}% |`),
    '',
    '### Blind OOS (`2024-10-01` to `2026-12-23`)',
    '| Signal | N | 5d% | 10d% | 20d% | Med 20d% | WR 10d | WR 20d | MAE 10d% | False Bottom |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...evOos.map((r) => `| ${r.signal} | ${r.n} | ${r.f5} | ${r.f10} | ${r.f20} | ${r.med20} | ${r.wr10}% | ${r.wr20}% | ${r.mae10} | ${r.falseBtm}% |`),
    '',
    '## Part 2: Real Money Stock Portfolio Impact Across Traffic-Light Gates',
    '',
  ];

  console.log('\n=== PART 1: NEW BOUNCE SIGNALS (2022-2026) ===');
  console.table(evFull);
  console.log('\n=== PART 1: NEW BOUNCE SIGNALS (BLIND OOS 2024-10-2026) ===');
  console.table(evOos);

  for (const tr of tracks) {
    md.push(`### ${tr.title}`, '');
    const mergedRows = [];
    for (const g of gateDefs) {
      const rFull = tr.run(g, '2023-01-01', '2026-12-08');
      const rOos = tr.run(g, '2024-10-01', '2026-12-08');
      const r26 = tr.run(g, '2026-01-01', '2026-12-08');
      mergedRows.push({
        Gate: g.id,
        '4Y_Ret%': rFull.total_net_ret_pct,
        '4Y_WR%': rFull.net_win_rate_pct,
        '4Y_Shrp': rFull.daily_sharpe,
        '4Y_DD%': rFull.max_dd_pct,
        '4Y_N': rFull.trades,
        'OOS_Ret%': rOos.total_net_ret_pct,
        'OOS_WR%': rOos.net_win_rate_pct,
        'OOS_Shrp': rOos.daily_sharpe,
        'OOS_DD%': rOos.max_dd_pct,
        '26_Ret%': r26.total_net_ret_pct,
        '26_WR%': r26.net_win_rate_pct,
        '26_DD%': r26.max_dd_pct,
      });
    }
    const cols = Object.keys(mergedRows[0]);
    fs.writeFileSync(path.join(OUT_DIR, `${tr.id.toLowerCase()}.csv`),
      [cols.join(','), ...mergedRows.map((r) => cols.map((c) => r[c] ?? '').join(','))].join('\n'));
    console.log(`\n=== PART 2: ${tr.title} ===`);
    console.table(mergedRows);

    md.push(
      '| Gate | 4Y Net% | 4Y WR% | 4Y Sharpe | 4Y MaxDD | 4Y N | OOS Net% | OOS WR% | OOS Sharpe | OOS DD | 2026 Net% | 2026 WR% | 2026 DD |',
      '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
      ...mergedRows.map((r) => `| ${r.Gate} | ${r['4Y_Ret%']}% | ${r['4Y_WR%']}% | ${r['4Y_Shrp']} | ${r['4Y_DD%']}% | ${r['4Y_N']} | ${r['OOS_Ret%']}% | ${r['OOS_WR%']}% | ${r['OOS_Shrp']} | ${r['OOS_DD%']}% | ${r['26_Ret%']}% | ${r['26_WR%']}% | ${r['26_DD%']}% |`),
      ''
    );
  }

  fs.writeFileSync(REPORT_PATH, md.join('\n'), 'utf8');
  console.log(`\nSaved full report to ${REPORT_PATH}`);
} finally {
  if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
}
