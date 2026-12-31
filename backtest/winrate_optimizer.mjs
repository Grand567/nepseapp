#!/usr/bin/env node
/**
 * Research-Strategy Tournament (2023-2026)
 * Tests the strategies claimed best for NEPSE (momentum, sector rotation, quality/value,
 * broker flow, combined) on the same data + cost model as dots_vs_ssd_head_to_head.mjs.
 * Signal at close of day T (data <= T only), entry T+1 open, CDSC T+2 lock before any exit,
 * -10% stop (checked from T+3), fixed-horizon exit, SEBON fees + DP + 7.5% CGT.
 * Run: node backtest/research_strategy_tournament.mjs
 * CAVEAT: fundamentals (eps/roe) are a current snapshot => quality filters carry look-ahead bias.
 */
import fs from 'fs';
import path from 'path';
import { pathToFileURL, fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(__dirname, 'dots_vs_ssd_head_to_head.mjs'), 'utf8')
  .replace(/\nmain\(\);\s*$/, '\nexport { loadMergedData, calcNepseLegFee };\n');
const tmp = path.join(__dirname, '_loader_tmp.mjs');
fs.writeFileSync(tmp, src);
const { loadMergedData, calcNepseLegFee } = await import(pathToFileURL(tmp).href);

const CGT = 0.075, STOP = 0.10, STEP = 5, NOTIONAL = 100000;
const START = '2023-01-01', OOS = '2024-10-01';
const HORIZONS = [20, 60, 120];
const { equities, marketDates } = loadMergedData();
const dates = marketDates.filter((d) => d >= START);

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
function rsi14(c, i) {
  if (i < 15) return 50;
  let g = 0, l = 0;
  for (let k = i - 13; k <= i; k++) { const d = c[k].close - c[k - 1].close; if (d > 0) g += d; else l -= d; }
  return l === 0 ? 100 : 100 - 100 / (1 + g / l);
}
function sma(c, i, n) { let s = 0; for (let k = i - n + 1; k <= i; k++) s += c[k].close; return s / n; }
function brokerFeat(eq, d) {
  const ds = eq.broker.dates; let hi = ds.length - 1;
  while (hi >= 0 && ds[hi] > d) hi--;
  if (hi < 4) return null;
  const agg = {};
  for (let k = hi - 4; k <= hi; k++) {
    for (const [b, v] of Object.entries(eq.broker.dr[ds[k]])) {
      const a = (agg[b] ||= [0, 0]); a[0] += v[0]; a[1] += v[1];
    }
  }
  let tb = 0, matched = 0; const nets = [];
  for (const [b, a] of Object.entries(agg)) { tb += a[0]; matched += Math.min(a[0], a[1]); nets.push(a[0] - a[1]); }
  if (tb <= 0) return null;
  nets.sort((x, y) => y - x);
  const nb3 = Math.max(0, nets[0] + (nets[1] || 0) + (nets[2] || 0)) / tb;
  return { nb3, churn: matched / tb };
}

function simulate(eq, i, H) {
  const c = eq.candles; const e = i + 1;
  if (e + H + 1 >= c.length) return null;
  const entry = c[e].open;
  if (!(entry > 0) || entry / c[i].close > 1.04 || c[e].high === c[e].low) return null;
  const stopPx = entry * (1 - STOP);
  let exitPx = null;
  for (let j = e + 2; j <= e + H; j++) {
    if (c[j].open <= stopPx) { exitPx = c[j].open; break; }
    if (c[j].low <= stopPx) { exitPx = stopPx; break; }
  }
  if (exitPx === null) exitPx = c[e + H].close;
  const qty = Math.floor(NOTIONAL / entry); if (qty < 1) return null;
  const buy = qty * entry, buyFee = calcNepseLegFee(buy, false), basis = buy + buyFee;
  const gross = qty * exitPx, sFee = calcNepseLegFee(gross, true);
  const pre = gross - sFee - basis; const net = pre - Math.max(0, pre) * CGT;
  return (net / basis) * 100;
}

// Build feature rows
const rows = [];
for (let di = 0; di < dates.length; di += STEP) {
  const d = dates[di];
  const feats = [];
  for (const eq of equities.values()) {
    const i = eq.idxByDate.get(d);
    if (i === undefined || i < 70) continue;
    const c = eq.candles;
    let t = 0; for (let k = i - 19; k <= i; k++) t += c[k].turnover || 0;
    if (t / 20 < 1_500_000 || c[i].close < 50) continue;
    feats.push({ eq, i, d, turn: t / 20, ret63: c[i].close / c[i - 63].close - 1, ret10: c[i].close / c[i - 10].close - 1 });
  }
  if (feats.length < 30) continue;
  const sorted = [...feats].sort((a, b) => a.ret63 - b.ret63);
  sorted.forEach((f, k) => { f.rs = k / (sorted.length - 1); });
  const bySec = {};
  for (const f of feats) if (f.eq.sector !== 'Unknown') (bySec[f.eq.sector] ||= []).push(f.ret63);
  const topSectors = Object.entries(bySec).filter(([, v]) => v.length >= 4)
    .map(([s, v]) => [s, median(v)]).sort((a, b) => b[1] - a[1]).slice(0, 3).map((x) => x[0]);
  for (const f of feats) {
    const c = f.eq.candles, i = f.i;
    f.topSector = topSectors.includes(f.eq.sector);
    f.rsi = rsi14(c, i);
    f.sma50 = sma(c, i, 50);
    let h20 = 0; for (let k = i - 19; k <= i; k++) h20 = Math.max(h20, c[k].high);
    f.offHigh = 1 - c[i].close / h20;
    f.quality = (f.eq.fund.eps > 0) && (f.eq.fund.roe >= 12) && !(f.eq.fund.npl >= 3);
    f.bf = brokerFeat(f.eq, d);
    rows.push(f);
  }
}
console.log(`Feature rows: ${rows.length}`);


// ===== Win-rate optimizer tail =====
// Exit config: stop (fraction), tp (fraction or null), trail (fraction or null, activates after +trailAct), H max hold
function simX(eq, i, X) {
  const c = eq.candles; const e = i + 1;
  if (e + X.H + 1 >= c.length) return null;
  const entry = c[e].open;
  if (!(entry > 0) || entry / c[i].close > (X.chase ?? 1.04) || c[e].high === c[e].low) return null;
  let stopPx = entry * (1 - X.stop); let peak = entry; let exitPx = null;
  for (let j = e + 2; j <= e + X.H; j++) {
    const b = c[j];
    if (b.open <= stopPx) { exitPx = b.open; break; }
    if (b.low <= stopPx) { exitPx = stopPx; break; }
    if (X.tp && b.open >= entry * (1 + X.tp)) { exitPx = b.open; break; }
    if (X.tp && b.high >= entry * (1 + X.tp)) { exitPx = entry * (1 + X.tp); break; }
    peak = Math.max(peak, b.high);
    if (X.trail && peak >= entry * (1 + X.trailAct)) stopPx = Math.max(stopPx, peak * (1 - X.trail), entry * 1.01);
  }
  if (exitPx === null) exitPx = c[e + X.H].close;
  const qty = Math.floor(NOTIONAL / entry); if (qty < 1) return null;
  const buy = qty * entry, basis = buy + calcNepseLegFee(buy, false);
  const gross = qty * exitPx, pre = gross - calcNepseLegFee(gross, true) - basis;
  return ((pre - Math.max(0, pre) * CGT) / basis) * 100;
}

const bfOk = (f, nb, ch) => f.bf && f.bf.nb3 >= nb && f.bf.churn < ch;
const ENTRY = {
  'E0 Mom67+Broker(10%,35%)': (f) => f.rs >= 0.67 && bfOk(f, 0.10, 0.35),
  'E1 Mom67+Broker(15%,30%)': (f) => f.rs >= 0.67 && bfOk(f, 0.15, 0.30),
  'E2 Mom67+Broker(20%,30%)': (f) => f.rs >= 0.67 && bfOk(f, 0.20, 0.30),
  'E3 Mom50+Broker(15%,30%)': (f) => f.rs >= 0.50 && bfOk(f, 0.15, 0.30),
  'E4 E1 + >SMA50 + RSI<=70': (f) => f.rs >= 0.67 && bfOk(f, 0.15, 0.30) && f.eq.candles[f.i].close > f.sma50 && f.rsi <= 70,
  'E5 E1 + pullback 2-10% off 20d high': (f) => f.rs >= 0.67 && bfOk(f, 0.15, 0.30) && f.offHigh >= 0.02 && f.offHigh <= 0.10,
  'E6 E1 + quality*': (f) => f.rs >= 0.67 && bfOk(f, 0.15, 0.30) && f.quality,
  'E7 E4 + not overextended(ret10<15%)': (f) => f.rs >= 0.67 && bfOk(f, 0.15, 0.30) && f.eq.candles[f.i].close > f.sma50 && f.rsi <= 70 && f.ret10 < 0.15,
};
const EXITS = {
  'X0 hold60, SL10': { H: 60, stop: 0.10 },
  'X1 hold60, SL8, TP10': { H: 60, stop: 0.08, tp: 0.10 },
  'X2 hold40, SL8, TP8': { H: 40, stop: 0.08, tp: 0.08 },
  'X3 hold60, SL10, TP15': { H: 60, stop: 0.10, tp: 0.15 },
  'X4 hold60, SL8, trail8 after +6%': { H: 60, stop: 0.08, trail: 0.08, trailAct: 0.06 },
  'X5 hold40, SL10, TP6': { H: 40, stop: 0.10, tp: 0.06 },
  'X6 hold90, SL10, TP20, trail10 after +10%': { H: 90, stop: 0.10, tp: 0.20, trail: 0.10, trailAct: 0.10 },
};

function st(list) {
  const n = list.length; if (!n) return { n: 0, wr: 0, avg: 0, pf: 0 };
  const w = list.filter((x) => x > 0), l = list.filter((x) => x <= 0);
  const avg = list.reduce((a, b) => a + b, 0) / n;
  const pf = l.length ? w.reduce((a, b) => a + b, 0) / -l.reduce((a, b) => a + b, 0) : 99;
  return { n, wr: +(100 * w.length / n).toFixed(1), avg: +avg.toFixed(2), pf: +pf.toFixed(2), worst: +Math.min(...list).toFixed(1) };
}
const byDate = new Map();
for (const f of rows) (byDate.get(f.d) || byDate.set(f.d, []).get(f.d)).push(f);

const out = [];
for (const [en, fn] of Object.entries(ENTRY)) {
  for (const [xn, X] of Object.entries(EXITS)) {
    const ins = [], oos = [];
    for (const [d, list] of byDate) {
      const picks = list.filter(fn).sort((a, b) => b.turn - a.turn).slice(0, 5);
      for (const f of picks) { const r = simX(f.eq, f.i, X); if (r === null) continue; (d >= OOS ? oos : ins).push(r); }
    }
    const a = st(ins), b = st(oos);
    out.push({ entry: en, exit: xn, inN: a.n, inWr: a.wr, inAvg: a.avg, inPf: a.pf, oosN: b.n, oosWr: b.wr, oosAvg: b.avg, oosPf: b.pf, oosWorst: b.worst });
  }
}
// Baseline for same exits
const baseOut = {};
for (const [xn, X] of Object.entries(EXITS)) {
  const oos = [];
  for (const [d, list] of byDate) if (d >= OOS) for (const f of list) { const r = simX(f.eq, f.i, X); if (r !== null) oos.push(r); }
  baseOut[xn] = st(oos);
}
// Select on IN-SAMPLE only: rank by inWr among inPf>=1.3 & inN>=80
const eligible = out.filter((r) => r.inN >= 80 && r.inPf >= 1.3).sort((a, b) => b.inWr - a.inWr);
fs.mkdirSync(path.join(__dirname, 'results_winrate_optimizer'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'results_winrate_optimizer', 'grid.json'), JSON.stringify({ out, baseOut }, null, 1));
let md = `# Win-Rate Optimizer (Momentum + Broker family)\n\nSelection uses IN-SAMPLE only (signals ${START} to ${OOS}); OOS = ${OOS} onward. Top 5 picks/date by liquidity, signals every ${STEP} sessions, full NEPSE costs + 7.5% CGT, T+1 open, T+2 lock. \`*\` = current fundamentals snapshot (look-ahead).\n\n## OOS baseline (all liquid stocks) per exit\n| Exit | N | Win% | Avg% | PF |\n|---|--:|--:|--:|--:|\n`;
for (const [k, v] of Object.entries(baseOut)) md += `| ${k} | ${v.n} | ${v.wr} | ${v.avg} | ${v.pf} |\n`;
md += `\n## Top 15 by in-sample win rate (in-sample PF>=1.3, N>=80)\n| Entry | Exit | In N | In Win% | In Avg% | In PF | OOS N | OOS Win% | OOS Avg% | OOS PF | OOS worst% |\n|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|\n`;
for (const r of eligible.slice(0, 15)) md += `| ${r.entry} | ${r.exit} | ${r.inN} | ${r.inWr} | ${r.inAvg} | ${r.inPf} | ${r.oosN} | ${r.oosWr} | ${r.oosAvg} | ${r.oosPf} | ${r.oosWorst} |\n`;
md += `\n## Full grid\n| Entry | Exit | In N | In Win% | In Avg% | In PF | OOS N | OOS Win% | OOS Avg% | OOS PF |\n|---|---|--:|--:|--:|--:|--:|--:|--:|--:|\n`;
for (const r of out) md += `| ${r.entry} | ${r.exit} | ${r.inN} | ${r.inWr} | ${r.inAvg} | ${r.inPf} | ${r.oosN} | ${r.oosWr} | ${r.oosAvg} | ${r.oosPf} |\n`;
fs.writeFileSync(path.join(__dirname, 'WINRATE_OPTIMIZER_REPORT.md'), md);
fs.unlinkSync(tmp);
console.log(md);
