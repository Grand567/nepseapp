// scripts/checkM1YearByYear.mjs
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { isPureNepseEquity } from '../src/utils/nepseEquityFilter.js';
import { adjustPricesForCorporateActions } from '../src/utils/priceAdjustment.js';
import { bsToAd } from '../src/utils/bikramSambat.js';
import { calculateNepseNetReturn } from '../proxy/db/signalTrackerStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const ohlcv = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'data', 'nepse-6year-market-history.json.gz'))).toString('utf8'));
const broker = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'data', 'nepse-alltime-broker-rollup.json.gz'))).toString('utf8'));
const rawDivs = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'data', 'nepse_all_dividends.json'), 'utf8'));

function normalizeActions(list = []) {
  return (list || []).map((item) => {
    let ad = String(item.bookClosure || item.bookCloseDate || item.exDate || item.date || '').slice(0, 10);
    if (/^20[789]\d-\d{2}-\d{2}$/.test(ad)) { const c = bsToAd(ad); if (c) ad = c.toISOString().slice(0, 10); }
    return /^\d{4}-\d{2}-\d{2}$/.test(ad)
      ? { date: ad, bonusPercent: +item.bonusShare || 0, rightPercent: +item.rightShare || 0, cashDividendPercent: +item.cashDividend || 0, totalYield: (+item.bonusShare || 0) + (+item.cashDividend || 0) }
      : null;
  }).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
}
function ema(vals, p) {
  const out = new Array(vals.length).fill(null);
  if (vals.length < p) return out;
  const k = 2 / (p + 1);
  let s = vals.slice(0, p).reduce((a, b) => a + b, 0) / p;
  out[p - 1] = s;
  for (let i = p; i < vals.length; i++) { s = vals[i] * k + s * (1 - k); out[i] = s; }
  return out;
}

const nepse = (ohlcv.stocks.NEPSE || []).map((c) => ({ d: c.d, c: +c.c })).filter((c) => c.c > 0).sort((a, b) => a.d.localeCompare(b.d));
const nc = nepse.map((x) => x.c);
const n20 = ema(nc, 20), n50 = ema(nc, 50), n200 = ema(nc, 200);
const regMap = new Map(), idxPosMap = new Map();
for (let i = 0; i < nepse.length; i++) {
  idxPosMap.set(nepse[i].d, i);
  let reg = 'NEUTRAL';
  if (n20[i] && n50[i] && n200[i]) {
    if (nc[i] > n50[i] && n20[i] > n50[i] && nc[i] > n200[i] * 0.98) reg = 'BULL';
    else if (nc[i] < n50[i] && n20[i] < n50[i] && nc[i] < n200[i] * 1.02) reg = 'BEAR';
  }
  regMap.set(nepse[i].d, reg);
}

function buildBroker(rollupObj) {
  if (!rollupObj?.dailyRollup) return new Map();
  const dts = Object.keys(rollupObj.dailyRollup).sort();
  const out = new Map();
  const daily = dts.map((dt) => {
    const day = rollupObj.dailyRollup[dt];
    let gb = 0, crossQty = 0;
    const rows = [];
    for (const b in day) { const [bq, sq] = day[b]; gb += bq; crossQty += Math.min(bq, sq); rows.push([b, bq - sq]); }
    const pos = rows.filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]);
    const neg = rows.filter((x) => x[1] < 0).sort((a, b) => a[1] - b[1]);
    const tb = pos.slice(0, 3).reduce((s, x) => s + x[1], 0);
    const ts = neg.slice(0, 3).reduce((s, x) => s + Math.abs(x[1]), 0);
    return { dt, gb, crossRatio: gb > 0 ? crossQty / gb : 0, rows, hasPos: tb > ts * 1.15 };
  });
  for (let i = 39; i < daily.length; i++) {
    const net40 = new Map(), prev20 = new Map(), curr20 = new Map();
    let vol40 = 0, crossSum10 = 0, posDays10 = 0;
    for (let k = i - 39; k <= i; k++) {
      vol40 += daily[k].gb;
      for (const [b, nq] of daily[k].rows) {
        net40.set(b, (net40.get(b) || 0) + nq);
        if (k <= i - 20) prev20.set(b, (prev20.get(b) || 0) + nq); else curr20.set(b, (curr20.get(b) || 0) + nq);
      }
      if (k >= i - 9) { crossSum10 += daily[k].crossRatio; if (daily[k].hasPos) posDays10++; }
    }
    const vals = Array.from(net40.values());
    const tb = vals.filter((v) => v > 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
    const ts = vals.filter((v) => v < 0).sort((a, b) => a - b).slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
    const top3P = Array.from(prev20.entries()).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 3);
    let pb = 0, ret = 0;
    for (const [b, q] of top3P) { pb += q; ret += q + (curr20.get(b) || 0); }
    out.set(daily[i].dt, {
      bcr3Net40: vol40 > 0 ? ((tb - ts) / vol40) * 100 : 0,
      buyDom40: ts > 0 ? tb / ts : tb > 0 ? 5 : 1,
      cross10: (crossSum10 / 10) * 100,
      posDays10,
      whaleRetain: pb > 0 ? (ret / pb) * 100 : 50
    });
  }
  return out;
}

const m1Hits = [], m1RetainHits = [];
for (const sym of Object.keys(ohlcv.stocks).filter((s) => s !== 'NEPSE' && isPureNepseEquity(s))) {
  const raw = (ohlcv.stocks[sym] || []).map((c) => ({ date: c.d, open: +c.o || +c.c, high: +c.h || +c.c, low: +c.l || +c.c, close: +c.c, volume: +c.v || 0, turnover: +c.a || 0 }));
  if (raw.length < 260) continue;
  const actions = normalizeActions(rawDivs[sym]);
  const candles = adjustPricesForCorporateActions(raw, actions);
  const bMap = buildBroker(broker.stocks?.[sym]);

  for (let i = 252; i < candles.length - 62; i += 5) {
    const c = candles[i], ent = candles[i + 1];
    if (!ent || ent.open <= 0 || ent.volume <= 0 || c.date < '2022-03-01') continue;
    let turn20 = 0, pv60 = 0, v60 = 0, h10 = 0, l10 = Infinity;
    for (let k = i - 59; k <= i; k++) {
      pv60 += ((candles[k].high + candles[k].low + candles[k].close) / 3) * candles[k].volume;
      v60 += candles[k].volume;
      if (k >= i - 19) turn20 += candles[k].turnover;
      if (k >= i - 9) { if (candles[k].high > h10) h10 = candles[k].high; if (candles[k].low < l10) l10 = candles[k].low; }
    }
    if ((turn20 / 20) < 1_500_000) continue;
    const bf = bMap.get(c.date), reg = regMap.get(c.date);
    if (!bf || !reg) continue;

    const vwap60 = v60 > 0 ? pv60 / v60 : c.close;
    const distVwap60 = ((c.close - vwap60) / vwap60) * 100;
    const range10 = ((h10 - l10) / c.close) * 100;
    const d2yAgo = new Date(new Date(c.date).getTime() - 730 * 86400000).toISOString().slice(0, 10);
    const pitActions = actions.filter((a) => a.date < c.date && a.date >= d2yAgo);
    const pitYield = pitActions.length > 0 ? pitActions.reduce((s, a) => s + a.totalYield, 0) / pitActions.length : 0;

    if (bf.posDays10 >= 6 && bf.bcr3Net40 >= 10 && bf.buyDom40 >= 1.4 && bf.cross10 <= 28 && range10 <= 12 && pitYield >= 10 && distVwap60 <= 10) {
      const net60 = calculateNepseNetReturn(ent.open, candles[i + 1 + 60].close, 500000, 0.05).netReturnPct;
      const end120 = Math.min(candles.length - 1, i + 1 + 120);
      let pk = ent.open, exInv = candles[end120].close;
      for (let m = i + 1; m <= end120; m++) {
        if (candles[m].high > pk) pk = candles[m].high;
        if (candles[m].low <= ent.open * 0.88) { exInv = ent.open * 0.88; break; }
        if (candles[m].high >= ent.open * 1.20) { exInv = ent.open * 1.20; break; }
        if (pk >= ent.open * 1.12 && candles[m].close <= pk * 0.93) { exInv = candles[m].close; break; }
      }
      const netInv = calculateNepseNetReturn(ent.open, exInv, 500000, 0.05).netReturnPct;
      const rec = { yr: c.date.slice(0, 4), reg, net60, netInv };
      m1Hits.push(rec);
      if (bf.whaleRetain >= 100) m1RetainHits.push(rec);
    }
  }
}

const show = (label, arr) => {
  console.log(`\n▶ ${label} (Total n=${arr.length})`);
  const s = (sub) => {
    if (!sub.length) return 'n=0';
    const inv = sub.map((x) => x.netInv).sort((a, b) => a - b);
    const w60 = ((sub.filter((x) => x.net60 > 0).length / sub.length) * 100).toFixed(1);
    const m60 = (sub.reduce((a, b) => a + b.net60, 0) / sub.length).toFixed(1);
    const wI = ((sub.filter((x) => x.netInv > 0).length / sub.length) * 100).toFixed(1);
    const mI = (sub.reduce((a, b) => a + b.netInv, 0) / sub.length).toFixed(1);
    return `n=${String(sub.length).padStart(3)} | 60dWin=${w60}% M60=${(+m60>=0?'+':'')+m60}% | Inv120: Win=${wI}% Mean=${(+mI>=0?'+':'')+mI}% Med=${(inv[Math.floor(inv.length/2)]>=0?'+':'')+inv[Math.floor(inv.length/2)].toFixed(1)}%`;
  };
  for (const r of ['BEAR', 'NEUTRAL', 'BULL']) console.log(`   ${r.padEnd(7)}: ${s(arr.filter((x) => x.reg === r))}`);
  for (const y of ['2022', '2023', '2024', '2025', '2026']) console.log(`   ${y.padEnd(7)}: ${s(arr.filter((x) => x.yr === y))}`);
  console.log(`   ALL    : ${s(arr)}`);
};

show('M1_CoreDots (All Regimes)', m1Hits);
show('M1_CoreDots + WhaleRetain >= 100%', m1RetainHits);
