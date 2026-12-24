#!/usr/bin/env node
/**
 * NEPSE Index Bounce-Back Signal Backtest (causal, no look-ahead)
 * ─────────────────────────────────────────────────────────────────────────────
 * Tests candidate "index bounce" detectors on 2017–2026 NEPSE index OHLC+turnover
 * (src/data/nepse_index_baseline.json) and 2022–2026 pure-equity breadth
 * (6-year history gz + SQLite daily_stock_summary).
 *
 * For each signal fired at close of day t (10-session cooldown):
 *   fwd 5/10/20d index return, 10d/20d win rate, max adverse excursion (next 10d),
 *   % of signals followed by a LOWER low within 10d (false bottom rate),
 *   sessions until index reclaims MA20 (lead vs FastGate "Index > MA20" unlock).
 *
 * Run: node backtest/nepse_bounce_backtest.mjs
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { isPureNepseEquity } from '../src/utils/nepseEquityFilter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(__dirname, 'results_bounce');
const REPORT = path.join(__dirname, 'NEPSE_BOUNCE_BACKTEST_REPORT.md');
const COOLDOWN = 10;

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const median = (a) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');

function ema(vals, p) {
  const out = new Array(vals.length).fill(null);
  if (vals.length < p) return out;
  let e = vals.slice(0, p).reduce((a, b) => a + b, 0) / p;
  out[p - 1] = e;
  const k = 2 / (p + 1);
  for (let i = p; i < vals.length; i++) { e = vals[i] * k + e * (1 - k); out[i] = e; }
  return out;
}
function sma(vals, p) {
  const out = new Array(vals.length).fill(null);
  let s = 0;
  for (let i = 0; i < vals.length; i++) {
    s += vals[i];
    if (i >= p) s -= vals[i - p];
    if (i >= p - 1) out[i] = s / p;
  }
  return out;
}
function rsiSeries(c, p = 14) {
  const out = new Array(c.length).fill(null);
  if (c.length <= p) return out;
  let g = 0, l = 0;
  for (let i = 1; i <= p; i++) { const d = c[i] - c[i - 1]; if (d > 0) g += d; else l -= d; }
  let ag = g / p, al = l / p;
  out[p] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  for (let i = p + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    ag = (ag * (p - 1) + (d > 0 ? d : 0)) / p;
    al = (al * (p - 1) + (d < 0 ? -d : 0)) / p;
    out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return out;
}
function stdev(vals, end, p) {
  if (end < p - 1) return null;
  const sl = vals.slice(end - p + 1, end + 1);
  const m = mean(sl);
  return Math.sqrt(sl.reduce((s, x) => s + (x - m) ** 2, 0) / p);
}

// ── Load index ───────────────────────────────────────────────────────────────
const idx = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'nepse_index_baseline.json'), 'utf8'))
  .map((b) => ({ date: String(b.date).slice(0, 10), o: +b.open, h: +b.high, l: +b.low, c: +b.close, t: +b.turnover || 0 }))
  .filter((b) => b.c > 0)
  .sort((a, b) => a.date.localeCompare(b.date));
const N = idx.length;
const C = idx.map((b) => b.c);
const T = idx.map((b) => b.t);
const ma20 = sma(C, 20);
const ema5 = ema(C, 5);
const rsi = rsiSeries(C, 14);
const t20 = sma(T, 20);

// ── Load breadth (2022+) ─────────────────────────────────────────────────────
function loadBreadth() {
  const bySym = new Map();
  const put = (sym, d, c) => {
    if (!bySym.has(sym)) bySym.set(sym, new Map());
    bySym.get(sym).set(d, c);
  };
  const gz = path.join(ROOT, 'proxy', 'data', 'nepse-6year-market-history.json.gz');
  if (fs.existsSync(gz)) {
    const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(gz)).toString('utf8'));
    for (const [s, arr] of Object.entries(raw.stocks || {})) {
      const sym = s.toUpperCase().trim();
      if (!isPureNepseEquity(sym) || !Array.isArray(arr)) continue;
      for (const b of arr) {
        const d = String(b.d || b.date || '').slice(0, 10);
        const c = Number(b.c ?? b.close ?? 0);
        if (d >= '2021-10-01' && c > 0) put(sym, d, c);
      }
    }
  }
  const db = new Database(path.join(ROOT, 'proxy', 'data', 'drabyashree_ledger.db'), { readonly: true });
  for (const r of db.prepare(`SELECT UPPER(TRIM(symbol)) s, trade_date d, close_price c FROM daily_stock_summary
    WHERE close_price > 0 AND COALESCE(is_quarantined,0)=0 AND COALESCE(calendar_status,'NORMAL') != 'PARTIAL_SESSION'`).all()) {
    if (isPureNepseEquity(r.s)) put(r.s, String(r.d).slice(0, 10), Number(r.c));
  }
  db.close();

  // per-symbol sorted closes -> MA20 flags
  const advPct = new Map();
  const abv20 = new Map();
  const agg = new Map(); // date -> {adv, dec, abv, n}
  for (const m of bySym.values()) {
    const ds = [...m.keys()].sort();
    const cs = ds.map((d) => m.get(d));
    const ma = sma(cs, 20);
    for (let i = 1; i < ds.length; i++) {
      const d = ds[i];
      const r = cs[i] / cs[i - 1] - 1;
      if (Math.abs(r) > 0.165) continue; // skip corporate-action artefacts
      const a = agg.get(d) || { adv: 0, dec: 0, abv: 0, n: 0 };
      if (r > 0) a.adv++; else if (r < 0) a.dec++;
      if (ma[i] !== null) { a.n++; if (cs[i] > ma[i]) a.abv++; }
      agg.set(d, a);
    }
  }
  for (const [d, a] of agg.entries()) {
    if (a.adv + a.dec >= 50) advPct.set(d, (a.adv / (a.adv + a.dec)) * 100);
    if (a.n >= 50) abv20.set(d, (a.abv / a.n) * 100);
  }
  return { advPct, abv20 };
}
const { advPct, abv20 } = loadBreadth();
const ADV = idx.map((b) => advPct.get(b.date) ?? null);
const ABV = idx.map((b) => abv20.get(b.date) ?? null);
const advEma10 = (() => {
  const out = new Array(N).fill(null);
  let e = null;
  const k = 2 / 11;
  for (let i = 0; i < N; i++) {
    if (ADV[i] === null) { out[i] = e; continue; }
    e = e === null ? ADV[i] : ADV[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
})();
const breadthStart = idx.findIndex((b) => b.date >= '2022-01-01' && ADV[idx.indexOf(b)] !== null);

// ── Signal definitions (all use only data <= i) ──────────────────────────────
const lowN = (i, n) => Math.min(...idx.slice(Math.max(0, i - n + 1), i + 1).map((b) => b.l));
const highN = (i, n) => Math.max(...idx.slice(Math.max(0, i - n + 1), i + 1).map((b) => b.h));
const ddFromHigh = (i, n) => (C[i] / highN(i, n) - 1) * 100;

const SIGNALS = [
  { id: 'S1', label: 'RSI14 crosses up through 30', breadth: false,
    fn: (i) => rsi[i - 1] !== null && rsi[i - 1] < 30 && rsi[i] >= 30 },
  { id: 'S2', label: 'Close back inside lower Bollinger (20,2)', breadth: false,
    fn: (i) => {
      const s0 = stdev(C, i, 20), s1 = stdev(C, i - 1, 20);
      if (!s0 || !s1 || ma20[i] === null || ma20[i - 1] === null) return false;
      return C[i - 1] < ma20[i - 1] - 2 * s1 && C[i] > ma20[i] - 2 * s0;
    } },
  { id: 'S3', label: 'Oversold reclaim: DD ≥ 8% from 60d high + close crosses above EMA5', breadth: false,
    fn: (i) => ema5[i - 1] !== null && ddFromHigh(i, 60) <= -8 && C[i - 1] < ema5[i - 1] && C[i] > ema5[i] },
  { id: 'S4', label: 'Selling-climax reversal: 20d low + close top 30% of range + turnover ≥ 1.2x', breadth: false,
    fn: (i) => {
      const b = idx[i], rng = b.h - b.l;
      return rng > 0 && b.l <= lowN(i - 1, 19) && (b.c - b.l) / rng >= 0.7 && t20[i - 1] && b.t >= 1.2 * t20[i - 1];
    } },
  { id: 'S5', label: 'Thrust day below MA20: +1.5% & turnover ≥ 1.3x', breadth: false,
    fn: (i) => ma20[i] !== null && C[i] < ma20[i] && C[i] / C[i - 1] - 1 >= 0.015 && t20[i - 1] && T[i] >= 1.3 * t20[i - 1] },
  { id: 'S6', label: 'Higher-low confirm: 20d low in last 5d + close > prior 3d high', breadth: false,
    fn: (i) => {
      const recentLow = Math.min(...idx.slice(i - 4, i + 1).map((b) => b.l));
      return recentLow <= lowN(i - 5, 15) && C[i] > Math.max(...idx.slice(i - 3, i).map((b) => b.h));
    } },
  { id: 'S7', label: 'Index crosses above MA20 (current FastGate leg)', breadth: false,
    fn: (i) => ma20[i - 1] !== null && C[i - 1] <= ma20[i - 1] && C[i] > ma20[i] },
  { id: 'B1', label: 'Breadth thrust: adv% EMA10 from < 40% to > 60% within 10d', breadth: true,
    fn: (i) => {
      if (advEma10[i] === null || advEma10[i] <= 60 || advEma10[i - 1] > 60) return false;
      for (let k = i - 10; k < i; k++) if (advEma10[k] !== null && advEma10[k] < 40) return true;
      return false;
    } },
  { id: 'B2', label: '% above MA20 crosses up 30% after < 20% within 10d', breadth: true,
    fn: (i) => {
      if (ABV[i] === null || ABV[i - 1] === null || !(ABV[i - 1] < 30 && ABV[i] >= 30)) return false;
      for (let k = i - 10; k < i; k++) if (ABV[k] !== null && ABV[k] < 20) return true;
      return false;
    } },
  { id: 'B3', label: 'Capitulation → reversal: adv% < 20% then > 65% within 3d', breadth: true,
    fn: (i) => {
      if (ADV[i] === null || ADV[i] <= 65) return false;
      for (let k = i - 3; k < i; k++) if (ADV[k] !== null && ADV[k] < 20) return true;
      return false;
    } },
  { id: 'C1', label: 'Combo: S3 or S6 AND % above MA20 rising 3d', breadth: true,
    fn: (i) => {
      const s = SIGNALS.find((x) => x.id === 'S3').fn(i) || SIGNALS.find((x) => x.id === 'S6').fn(i);
      return s && ABV[i] !== null && ABV[i - 3] !== null && ABV[i] > ABV[i - 3] && ABV[i] < 40;
    } },
];

// ── Evaluate ─────────────────────────────────────────────────────────────────
function fwdStats(i) {
  const r = (h) => (i + h < N ? (C[i + h] / C[i] - 1) * 100 : null);
  let mae = null, lowerLow = null, reclaim = null;
  if (i + 10 < N) {
    const lows = idx.slice(i + 1, i + 11).map((b) => b.l);
    mae = (Math.min(...lows) / C[i] - 1) * 100;
    lowerLow = Math.min(...lows) < lowN(i, 10);
  }
  for (let k = i; k < Math.min(N, i + 60); k++) {
    if (ma20[k] !== null && C[k] > ma20[k]) { reclaim = k - i; break; }
  }
  return { f5: r(5), f10: r(10), f20: r(20), mae, lowerLow, reclaim };
}

function summarize(label, events) {
  const pick = (k) => events.map((e) => e[k]).filter((v) => v !== null && v !== undefined);
  const f10 = pick('f10'), f20 = pick('f20');
  const ll = events.filter((e) => e.lowerLow !== null);
  const rc = pick('reclaim');
  return {
    signal: label,
    n: events.length,
    f5: mean(pick('f5')),
    f10: mean(f10),
    f20: mean(f20),
    med20: median(f20),
    wr10: f10.length ? (f10.filter((x) => x > 0).length / f10.length) * 100 : NaN,
    wr20: f20.length ? (f20.filter((x) => x > 0).length / f20.length) * 100 : NaN,
    mae: mean(pick('mae')),
    falseBottom: ll.length ? (ll.filter((e) => e.lowerLow).length / ll.length) * 100 : NaN,
    reclaimMed: median(rc.filter((x) => x > 0)),
  };
}

function run(startDate, endDate, includeBreadthOnly) {
  const rows = [];
  const inRange = (i) => idx[i].date >= startDate && idx[i].date <= endDate && i >= 70;
  // Baselines
  const all = [], below = [];
  for (let i = 70; i < N; i++) {
    if (!inRange(i)) continue;
    const s = fwdStats(i);
    all.push(s);
    if (ma20[i] !== null && C[i] < ma20[i]) below.push(s);
  }
  rows.push(summarize('BASE: All days', all));
  rows.push(summarize('BASE: Index below MA20', below));
  for (const sig of SIGNALS) {
    if (sig.breadth && !includeBreadthOnly) continue;
    const ev = [];
    let last = -999;
    for (let i = 70; i < N; i++) {
      if (!inRange(i)) continue;
      if (sig.breadth && (ADV[i] === null || i < breadthStart)) continue;
      if (i - last < COOLDOWN) continue;
      let hit = false;
      try { hit = sig.fn(i); } catch (_) { hit = false; }
      if (hit) { ev.push({ ...fwdStats(i), date: idx[i].date }); last = i; }
    }
    rows.push({ ...summarize(`${sig.id}: ${sig.label}`, ev), dates: ev.slice(-3).map((e) => e.date).join(' ') });
  }
  return rows;
}

const windows = [
  ['FULL_2017_2026 (index-only signals)', '2017-10-01', '2026-12-23', false],
  ['BREADTH_ERA_2022_2026 (all signals)', '2022-02-01', '2026-12-23', true],
  ['BLIND_OOS_2024_10_2026 (all signals)', '2024-10-01', '2026-12-23', true],
];

fs.mkdirSync(OUT_DIR, { recursive: true });
const md = ['# NEPSE Index Bounce-Back Signal Backtest', '',
  `Index: ${idx[0].date} → ${idx[N - 1].date} (${N} sessions). Breadth from 2022 (pure equities). Signals evaluated at close, ${COOLDOWN}-session cooldown, forward returns are NEPSE index close-to-close.`,
  '', '- **False bottom %** = signal followed by a lower 10-session low within the next 10 sessions.',
  '- **Reclaim (med)** = median sessions until index closes above MA20 (FastGate "Index > MA20" leg).', ''];

for (const [label, s, e, br] of windows) {
  const rows = run(s, e, br);
  const cols = ['signal', 'n', 'f5', 'f10', 'f20', 'med20', 'wr10', 'wr20', 'mae', 'falseBottom', 'reclaimMed'];
  fs.writeFileSync(path.join(OUT_DIR, `${label.split(' ')[0].toLowerCase()}.csv`),
    [cols.join(','), ...rows.map((r) => cols.map((c) => (typeof r[c] === 'number' ? r[c].toFixed(2) : `"${r[c]}"`)).join(','))].join('\n'));
  console.log(`\n=== ${label} ===`);
  console.table(rows.map((r) => ({
    Signal: r.signal.slice(0, 58), N: r.n, '5d%': fmt(r.f5), '10d%': fmt(r.f10), '20d%': fmt(r.f20),
    'WR10%': fmt(r.wr10, 1), 'WR20%': fmt(r.wr20, 1), 'MAE10%': fmt(r.mae), 'FalseBtm%': fmt(r.falseBottom, 1), Reclaim: fmt(r.reclaimMed, 0),
  })));
  md.push(`## ${label}`, '',
    '| Signal | N | 5d% | 10d% | 20d% | Med 20d% | WR 10d | WR 20d | MAE 10d% | False Bottom | Reclaim MA20 (med) |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...rows.map((r) => `| ${r.signal} | ${r.n} | ${fmt(r.f5)} | ${fmt(r.f10)} | ${fmt(r.f20)} | ${fmt(r.med20)} | ${fmt(r.wr10, 1)}% | ${fmt(r.wr20, 1)}% | ${fmt(r.mae)} | ${fmt(r.falseBottom, 1)}% | ${fmt(r.reclaimMed, 0)} |`),
    '');
}

// Current state snapshot (latest session)
const i = N - 1;
const snap = {
  date: idx[i].date, close: C[i], ma20: ma20[i], rsi14: rsi[i], ddFrom60dHigh: ddFromHigh(i, 60),
  low20: lowN(i, 20), advPct: ADV[i], advEma10: advEma10[i], pctAboveMa20: ABV[i],
  turnoverVs20d: t20[i - 1] ? T[i] / t20[i - 1] : null,
};
console.log('\n=== CURRENT STATE ===');
console.log(snap);
md.push('## Current State (latest session)', '', '```json', JSON.stringify(snap, null, 2), '```', '');
fs.writeFileSync(REPORT, md.join('\n'));
console.log(`\nSaved ${REPORT}`);
