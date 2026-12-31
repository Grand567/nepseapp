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

const S = {
  'A_BASELINE_all_liquid': () => true,
  'B_MOMENTUM_RS>=67': (f) => f.rs >= 0.67,
  'C_MOMENTUM_STRICT(RS>=80,>SMA50)': (f) => f.rs >= 0.8 && f.eq.candles[f.i].close > f.sma50,
  'D_SECTOR_LEADERS(top3 sectors)': (f) => f.topSector,
  'E_QUALITY(EPS>0,ROE>=12,NPL<3)*': (f) => f.quality,
  'F_BROKER_FLOW(NB3>=10%,churn<35%)': (f) => f.bf && f.bf.nb3 >= 0.10 && f.bf.churn < 0.35,
  'G_SECTOR+MOMENTUM': (f) => f.topSector && f.rs >= 0.67,
  'H_QUALITY+MOMENTUM*': (f) => f.quality && f.rs >= 0.67,
  'I_MOMENTUM+BROKER': (f) => f.rs >= 0.67 && f.bf && f.bf.nb3 >= 0.10 && f.bf.churn < 0.35,
  'J_FULL_NO_FUNDAMENTALS(sector+RS+broker+timing)': (f) => f.topSector && f.rs >= 0.67 && f.bf && f.bf.nb3 >= 0.10 && f.bf.churn < 0.35 && f.rsi <= 70 && f.offHigh >= 0.02 && f.offHigh <= 0.12 && f.eq.candles[f.i].close > f.sma50,
  'K_FULL_STRATEGY*(J + quality)': (f) => f.quality && f.topSector && f.rs >= 0.67 && f.bf && f.bf.nb3 >= 0.10 && f.bf.churn < 0.35 && f.rsi <= 70 && f.offHigh >= 0.02 && f.offHigh <= 0.12 && f.eq.candles[f.i].close > f.sma50,
  'L_QUALITY+SECTOR+MOM_noTiming*': (f) => f.quality && f.topSector && f.rs >= 0.67,
};
const CAP = 5; // max picks per signal date, ranked by RS

function stats(list) {
  const n = list.length; if (!n) return { n: 0 };
  const w = list.filter((x) => x > 0), l = list.filter((x) => x <= 0);
  const avg = list.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(list.reduce((a, b) => a + (b - avg) ** 2, 0) / Math.max(1, n - 1));
  const pf = l.length ? w.reduce((a, b) => a + b, 0) / -l.reduce((a, b) => a + b, 0) : 99;
  return { n, wr: +(100 * w.length / n).toFixed(1), avg: +avg.toFixed(2), med: +median(list).toFixed(2), pf: +pf.toFixed(2), worst: +Math.min(...list).toFixed(1), se: +(sd / Math.sqrt(n)).toFixed(2) };
}

const results = [];
const base = {};
for (const H of HORIZONS) {
  const byDate = new Map();
  for (const f of rows) { (byDate.get(f.d) || byDate.set(f.d, []).get(f.d)).push(f); }
  for (const [name, fn] of Object.entries(S)) {
    const all = [], oos = [];
    for (const [d, fs_] of byDate) {
      let picks = fs_.filter(fn);
      if (name !== 'A_BASELINE_all_liquid') picks = picks.sort((a, b) => b.turn - a.turn).slice(0, CAP);
      for (const f of picks) {
        const r = simulate(f.eq, f.i, H); if (r === null) continue;
        all.push(r); if (d >= OOS) oos.push(r);
      }
    }
    const st = stats(all), so = stats(oos);
    if (name.startsWith('A_')) base[H] = { all: st.avg, oos: so.avg };
    results.push({ H, name, ...st, oosN: so.n, oosWr: so.wr, oosAvg: so.avg, oosPf: so.pf,
      excess: +(st.avg - base[H].all).toFixed(2), oosExcess: so.n ? +(so.avg - base[H].oos).toFixed(2) : null });
  }
}
fs.mkdirSync(path.join(__dirname, 'results_research_tournament'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'results_research_tournament', 'results.json'), JSON.stringify(results, null, 1));
let md = `# Research Strategy Tournament (${START} to latest, signals every ${STEP} sessions, top ${CAP}/date by liquidity, not RS)\n\nCosts: SEBON brokerage+DP+7.5% CGT, T+1 open, T+2 lock, -${STOP * 100}% stop. OOS = signals from ${OOS}. \`*\` = uses current fundamentals snapshot (look-ahead bias). Overlapping signals => t-stats overstated; SE shown for guidance.\n`;
for (const H of HORIZONS) {
  md += `\n## Horizon ${H} sessions\n| Strategy | N | Win% | Avg net% | Med% | PF | Worst% | SE | Excess vs base | OOS N | OOS Win% | OOS Avg% | OOS PF | OOS excess |\n|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|\n`;
  for (const r of results.filter((x) => x.H === H)) md += `| ${r.name} | ${r.n} | ${r.wr} | ${r.avg} | ${r.med} | ${r.pf} | ${r.worst} | ${r.se} | ${r.excess} | ${r.oosN} | ${r.oosWr} | ${r.oosAvg} | ${r.oosPf} | ${r.oosExcess} |\n`;
}
fs.writeFileSync(path.join(__dirname, 'RESEARCH_STRATEGY_TOURNAMENT.md'), md);
fs.unlinkSync(tmp);
console.log(md);
