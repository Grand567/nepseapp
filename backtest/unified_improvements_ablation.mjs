#!/usr/bin/env node
/**
 * Empirical Backtest: /unified Proposed Improvements Ablation (2023–2026)
 * ───────────────────────────────────────────────────────────────────────────
 * Directly extends `dots_vs_ssd_head_to_head.mjs` (same 278 pure NEPSE equities,
 * same corporate-action-adjusted OHLCV, same live `evaluateEmpiricalStockPrediction`,
 * same T+1 Open + CDSC T+2 Demat lock + 5-tier SEBON fee + 0.015% SEBON + Rs.25 DP
 * + 7.5% short-term CGT) to measure the EXACT win-rate, return, drawdown, and Sharpe
 * impact of every proposed rule-change to `/unified`:
 *
 *   1. maxLtp <= 1000 (live /unified cap vs uncapped report baseline)
 *   2. Sector Concentration Cap (max 1 or max 2 open positions per sector)
 *   3. Bearish CHoCH Trailing Exit (strictly causal L=5, R=3 pivot break)
 *   4. Overhead Non-Circuit Bearish FVG Take-Profit Target
 *   5. Pullback Entry Cap (0.985 * signalClose) vs standard chase cap
 *
 * Run: node backtest/unified_improvements_ablation.mjs
 */

import fs from 'fs';
import path from 'path';
import { pathToFileURL, fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_PATH = path.join(__dirname, 'dots_vs_ssd_head_to_head.mjs');
const OUT_DIR = path.join(__dirname, 'results_unified_ablation');
const REPORT_PATH = path.join(__dirname, 'UNIFIED_IMPROVEMENTS_ABLATION.md');

// Build a derived module in scratch (inside backtest/) that exports exact loader & simulator
const rawSrc = fs.readFileSync(SRC_PATH, 'utf8');

const smcHelper = `
function computeCausalSmcForEquity(candles, ema50Arr) {
  const n = candles.length;
  const bearChoch = new Uint8Array(n);
  const overheadFvg = new Float64Array(n); // 0 = none
  const PIVOT_L = 5, PIVOT_R = 3;
  let lastSwingLow = null;
  const activeBearFvgs = [];

  for (let i = 30; i < n; i++) {
    const c = candles[i];
    const prev = candles[i - 1];
    const prev2 = candles[i - 2];
    const p = i - PIVOT_R;
    if (p >= PIVOT_L) {
      let isSL = true;
      const pl = candles[p].low;
      for (let k = p - PIVOT_L; k <= i; k++) {
        if (k === p) continue;
        if (k < p ? candles[k].low <= pl : candles[k].low < pl) { isSL = false; break; }
      }
      if (isSL) lastSwingLow = { idx: p, price: pl, broken: false };
    }

    const gThr = c.date >= '2026-04-01' ? 0.145 : 0.095;
    const midRet = candles[i - 2].close > 0 ? Math.abs(prev.close / candles[i - 2].close - 1) : 0;
    const curRet = prev.close > 0 ? Math.abs(c.close / prev.close - 1) : 0;
    const isGapCircuit = midRet >= gThr || curRet >= gThr || prev.high === prev.low || c.high === c.low;
    if (!isGapCircuit && c.high < prev2.low && c.high > 0) {
      const gapPct = ((prev2.low - c.high) / c.high) * 100;
      if (gapPct >= 0.3) activeBearFvgs.push({ idx: i, low: c.high, high: prev2.low });
    }
    let nearestOH = 0;
    for (let k = activeBearFvgs.length - 1; k >= 0; k--) {
      const g = activeBearFvgs[k];
      if ((g.idx < i && c.high >= g.high) || i - g.idx > 80) {
        activeBearFvgs.splice(k, 1);
      } else if (g.low > c.close * 1.02) {
        if (nearestOH === 0 || g.low < nearestOH) nearestOH = g.low;
      }
    }
    overheadFvg[i] = nearestOH;

    if (lastSwingLow && !lastSwingLow.broken && i > lastSwingLow.idx + PIVOT_R) {
      if (c.close < lastSwingLow.price && prev.close >= lastSwingLow.price) {
        lastSwingLow.broken = true;
        const e50 = ema50Arr[i];
        if (e50 !== null && prev.close >= e50 * 0.96) bearChoch[i] = 1;
      }
    }
  }
  return { bearChoch, overheadFvg };
}
`;

// Patch source purely in-memory -> temp file in same dir so relative imports resolve identically
let patched = rawSrc
  .replace(
    'function precomputeSignalsAndRegimes({ equities, nepseRaw, marketDates }) {',
    `${smcHelper}\nfunction precomputeSignalsAndRegimes({ equities, nepseRaw, marketDates }) {\n  for (const eq of equities.values()) {\n    const cls = eq.candles.map(x => x.close);\n    const e50 = calculateEMA(cls, 50);\n    eq.smc = computeCausalSmcForEquity(eq.candles, e50);\n  }`
  )
  .replace(
    `dayBars.set(eq.sym, {
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        isCircuit: eq.feat.isCircuit[i],
      });`,
    `dayBars.set(eq.sym, {
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        isCircuit: eq.feat.isCircuit[i],
        bearChoch: eq.smc.bearChoch[i] === 1,
      });`
  )
  .replace(
    `symbol: eq.sym,
          signalClose: c.close,`,
    `symbol: eq.sym,
          sector: eq.sector || 'Unknown',
          signalClose: c.close,
          overheadFvg: eq.smc.overheadFvg[i] || 0,`
  )
  .replace(
    `if (lastExitIdx.has(sig.symbol) && (dIdx - lastExitIdx.get(sig.symbol)) < 5) continue;`,
    `if (lastExitIdx.has(sig.symbol) && (dIdx - lastExitIdx.get(sig.symbol)) < 5) continue;
        if (config.maxLtp && sig.signalClose > config.maxLtp) continue;
        if (config.maxPerSector) {
          let secCnt = 0;
          for (const p of positions.values()) if (p.sector === sig.sector) secCnt++;
          if (secCnt >= config.maxPerSector) continue;
        }`
  )
  .replace(
    `const bar = bars.get(sig.symbol);
        if (!bar || bar.isCircuit || bar.open <= 0) continue;
        if (bar.open > sig.signalClose * (1 + config.chaseCap)) continue;`,
    `const bar = bars.get(sig.symbol);
        if (!bar || bar.isCircuit || bar.open <= 0) continue;
        const maxEntry = config.pullbackMult ? sig.signalClose * config.pullbackMult : sig.signalClose * (1 + config.chaseCap);
        if (bar.open > maxEntry) continue;`
  )
  .replace(
    `        } else if (config.exitStyle === 'FIXED_20D') {
          maxHold = 20;`,
    `        } else if (config.exitStyle === 'FIXED_20D') {
          maxHold = 20;`
  )
  .replace(
    `        positions.set(sig.symbol, {
          symbol: sig.symbol,
          entryDate: dt,`,
    `        if (config.useOverheadFvgTp && sig.overheadFvg > entryP * 1.04) {
          tpP = Math.min(tpP, sig.overheadFvg);
        }
        positions.set(sig.symbol, {
          symbol: sig.symbol,
          sector: sig.sector,
          entryDate: dt,`
  )
  .replace(
    `        } else if (pos.sessionsHeld >= pos.maxHold - 1) {
          sellLeg(pos, pos.qty, bar.close);
          exited = true;
        }`,
    `        } else if (config.useChochExit && pos.pendingChochExit) {
          sellLeg(pos, pos.qty, bar.open > 0 ? bar.open : bar.close);
          exited = true;
        } else if (pos.sessionsHeld >= pos.maxHold - 1) {
          sellLeg(pos, pos.qty, bar.close);
          exited = true;
        }
        if (!exited && config.useChochExit && bar.bearChoch) {
          pos.pendingChochExit = true;
        }`
  )
  .replace(
    `        positions.delete(sym);`,
    `        positions.delete(sym);`
  );

// Verify all critical replacements actually applied!
if (!patched.includes('computeCausalSmcForEquity') || !patched.includes('pendingChochExit') || !patched.includes('config.maxPerSector') || !patched.includes('config.useOverheadFvgTp')) {
  throw new Error('One or more ablation patches failed to apply to dots_vs_ssd_head_to_head.mjs');
}

// Replace main() cleanly with exportable runner
const mainIdx = patched.indexOf('function main() {');
if (mainIdx < 0) throw new Error('Could not find main() in dots_vs_ssd_head_to_head.mjs');
patched = patched.slice(0, mainIdx) + `
export { loadMergedData, precomputeSignalsAndRegimes, simulateVariant, benchmarkIndexStats };
`;

const tmpPath = path.join(__dirname, '._tmp_unified_ablation_engine.mjs');
fs.writeFileSync(tmpPath, patched, 'utf8');

try {
  const mod = await import(pathToFileURL(tmpPath).href);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const data = mod.loadMergedData();
  const pre = mod.precomputeSignalsAndRegimes(data);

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

  const variants = [
    // #5 Dots Strong + S_SD >= 70
    { name: '5_Base (Report Baseline)', maxSlots: 5, useFastGate: true, chaseCap: 0.04, exitStyle: 'DOTS', filterFn: filter5, sortFn: blendSort },
    { name: '5_MaxLtp1000 (Live /unified Cap)', maxSlots: 5, useFastGate: true, chaseCap: 0.04, exitStyle: 'DOTS', maxLtp: 1000, filterFn: filter5, sortFn: blendSort },
    { name: '5_SectorCap1', maxSlots: 5, useFastGate: true, chaseCap: 0.04, exitStyle: 'DOTS', maxPerSector: 1, filterFn: filter5, sortFn: blendSort },
    { name: '5_ChochExit', maxSlots: 5, useFastGate: true, chaseCap: 0.04, exitStyle: 'DOTS', useChochExit: true, filterFn: filter5, sortFn: blendSort },
    { name: '5_FvgTp', maxSlots: 5, useFastGate: true, chaseCap: 0.04, exitStyle: 'DOTS', useOverheadFvgTp: true, filterFn: filter5, sortFn: blendSort },
    { name: '5_Pullback985', maxSlots: 5, useFastGate: true, chaseCap: 0.04, exitStyle: 'DOTS', pullbackMult: 0.985, filterFn: filter5, sortFn: blendSort },
    { name: '5_Ltp1000_Sec1_Choch', maxSlots: 5, useFastGate: true, chaseCap: 0.04, exitStyle: 'DOTS', maxLtp: 1000, maxPerSector: 1, useChochExit: true, filterFn: filter5, sortFn: blendSort },
    // #8 Tier-B S_SD >= 85
    { name: '8_Base (Report Baseline)', maxSlots: 5, useFastGate: true, chaseCap: 0.04, exitStyle: 'DOTS', filterFn: filter8, sortFn: wrFirstSort },
    { name: '8_MaxLtp1000', maxSlots: 5, useFastGate: true, chaseCap: 0.04, exitStyle: 'DOTS', maxLtp: 1000, filterFn: filter8, sortFn: wrFirstSort },
    { name: '8_SectorCap1', maxSlots: 5, useFastGate: true, chaseCap: 0.04, exitStyle: 'DOTS', maxPerSector: 1, filterFn: filter8, sortFn: wrFirstSort },
    { name: '8_ChochExit', maxSlots: 5, useFastGate: true, chaseCap: 0.04, exitStyle: 'DOTS', useChochExit: true, filterFn: filter8, sortFn: wrFirstSort },
    // #9 Clean S_SD 20d
    { name: '9_Base (Report Baseline)', maxSlots: 10, useFastGate: true, chaseCap: 0.018, exitStyle: 'FIXED_20D', filterFn: filter9, sortFn: ssdPctDescSort },
    { name: '9_MaxLtp1000', maxSlots: 10, useFastGate: true, chaseCap: 0.018, exitStyle: 'FIXED_20D', maxLtp: 1000, filterFn: filter9, sortFn: ssdPctDescSort },
    { name: '9_SectorCap2', maxSlots: 10, useFastGate: true, chaseCap: 0.018, exitStyle: 'FIXED_20D', maxPerSector: 2, filterFn: filter9, sortFn: ssdPctDescSort },
    { name: '9_SectorCap1', maxSlots: 10, useFastGate: true, chaseCap: 0.018, exitStyle: 'FIXED_20D', maxPerSector: 1, filterFn: filter9, sortFn: ssdPctDescSort },
    { name: '9_ChochExit', maxSlots: 10, useFastGate: true, chaseCap: 0.018, exitStyle: 'FIXED_20D', useChochExit: true, filterFn: filter9, sortFn: ssdPctDescSort },
    { name: '9_FvgTp', maxSlots: 10, useFastGate: true, chaseCap: 0.018, exitStyle: 'FIXED_20D', useOverheadFvgTp: true, filterFn: filter9, sortFn: ssdPctDescSort },
  ];

  const windows = [
    ['FULL_2023_2026', '2023-01-01', '2026-12-08'],
    ['BLIND_OOS_2024_10_TO_2026_12', '2024-10-01', '2026-12-08'],
    ['RECENT_2026_CHOP', '2026-01-01', '2026-12-08'],
  ];

  const results = {};
  for (const [label, sDt, eDt] of windows) {
    const rows = variants.map((v) => mod.simulateVariant(pre, v, sDt, eDt));
    results[label] = rows;
    const cols = Object.keys(rows[0]);
    fs.writeFileSync(path.join(OUT_DIR, `${label.toLowerCase()}.csv`), [cols.join(','), ...rows.map((r) => cols.map((c) => r[c] ?? '').join(','))].join('\n'));
    console.log(`\n=== ${label} (${sDt} to ${eDt}) ===`);
    console.table(rows.map((r) => ({
      Variant: r.variant,
      N: r.trades,
      'WR%': r.net_win_rate_pct,
      'Ret%': r.total_net_ret_pct,
      'CAGR%': r.cagr_pct,
      Shrp: r.daily_sharpe,
      'MaxDD%': r.max_dd_pct,
      PF: r.profit_factor,
      'Win%': r.avg_win_pct,
      'Loss%': r.avg_loss_pct,
    })));
  }

  // Write concise markdown report
  const mkTable = (rows) => [
    '| Variant | Trades | Win% | Total Net% | CAGR% | Sharpe | MaxDD% | PF | Avg Win / Loss |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---|',
    ...rows.map((r) => `| ${r.variant} | ${r.trades} | **${r.net_win_rate_pct}%** | ${r.total_net_ret_pct}% | ${r.cagr_pct}% | ${r.daily_sharpe} | ${r.max_dd_pct}% | ${r.profit_factor}x | +${r.avg_win_pct}% / ${r.avg_loss_pct}% |`),
  ].join('\n');

  const md = [
    '# `/unified` Proposed Improvements — Backtest Ablation (2023–2026)',
    '',
    'Engine: Identical dataset, live `evaluateEmpiricalStockPrediction`, `T+1 Open`, CDSC `T+2` lock, 5-tier SEBON brokerage + 0.015% SEBON + Rs. 25 DP + 7.5% CGT from [dots_vs_ssd_head_to_head.mjs](file:///c:/Users/Hp/Desktop/Software/nepse%20app/backtest/dots_vs_ssd_head_to_head.mjs).',
    '',
    '## Full 4-Year (`2023-01-01` to `2026-12-08`)',
    mkTable(results.FULL_2023_2026),
    '',
    '## Blind Out-of-Sample (`2024-10-01` to `2026-12-08`)',
    mkTable(results.BLIND_OOS_2024_10_TO_2026_12),
    '',
    '## Recent `2026` Bear/Chop (`2026-01-01` to `2026-12-08`)',
    mkTable(results.RECENT_2026_CHOP),
    '',
  ].join('\n');
  fs.writeFileSync(REPORT_PATH, md, 'utf8');
  console.log(`\nSaved report: ${REPORT_PATH}`);
} finally {
  if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
}
