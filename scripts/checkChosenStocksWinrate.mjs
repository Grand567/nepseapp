// scripts/checkChosenStocksWinrate.mjs
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { adjustPricesForCorporateActions } from '../src/utils/priceAdjustment.js';
import { bsToAd } from '../src/utils/bikramSambat.js';
import { calculateNepseNetReturn } from '../proxy/db/signalTrackerStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const ohlcv = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'data', 'nepse-6year-market-history.json.gz'))).toString('utf8'));
const broker = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'data', 'nepse-alltime-broker-rollup.json.gz'))).toString('utf8'));
const rawDivs = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'data', 'nepse_all_dividends.json'), 'utf8'));

const TARGETS = ['NTC', 'STC', 'EBL', 'SHINE', 'MANDU', 'CZBIL', 'TRH', 'PCBL', 'MHL', 'SAGAR', 'KSBBL', 'NHDL', 'SLBBL'];

function normalizeActions(list = []) {
  return (list || []).map((item) => {
    let bc = String(item.bookClosure || item.bookCloseDate || item.exDate || item.date || '').slice(0, 10);
    if (/^20[789]\d-\d{2}-\d{2}$/.test(bc)) { const c = bsToAd(bc); if (c) bc = c.toISOString().slice(0, 10); }
    return /^\d{4}-\d{2}-\d{2}$/.test(bc)
      ? { date: bc, bonusPercent: +item.bonusShare || 0, rightPercent: +item.rightShare || 0, cashDividendPercent: +item.cashDividend || 0, totalYield: (+item.bonusShare || 0) + (+item.cashDividend || 0) }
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
    const net10 = new Map(), net40 = new Map(), prev20 = new Map(), curr20 = new Map();
    let v10 = 0, v40 = 0, crossSum10 = 0, posDays10 = 0;
    for (let k = i - 39; k <= i; k++) {
      v40 += daily[k].gb;
      for (const [b, nq] of daily[k].rows) {
        net40.set(b, (net40.get(b) || 0) + nq);
        if (k >= i - 9) net10.set(b, (net10.get(b) || 0) + nq);
        if (k <= i - 20) prev20.set(b, (prev20.get(b) || 0) + nq); else curr20.set(b, (curr20.get(b) || 0) + nq);
      }
      if (k >= i - 9) { v10 += daily[k].gb; crossSum10 += daily[k].crossRatio; if (daily[k].hasPos) posDays10++; }
    }
    const calc = (m, tot) => {
      const vals = Array.from(m.values());
      const tb = vals.filter((v) => v > 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
      const ts = vals.filter((v) => v < 0).sort((a, b) => a - b).slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
      return { net: tot > 0 ? ((tb - ts) / tot) * 100 : 0, dom: ts > 0 ? tb / ts : tb > 0 ? 5 : 1 };
    };
    const m10 = calc(net10, v10), m40 = calc(net40, v40);
    const top3P = Array.from(prev20.entries()).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 3);
    let pb = 0, ret = 0;
    for (const [b, q] of top3P) { pb += q; ret += q + (curr20.get(b) || 0); }
    out.set(daily[i].dt, {
      bcr3Net10: m10.net, buyDom10: m10.dom,
      bcr3Net40: m40.net, buyDom40: m40.dom,
      cross10: (crossSum10 / 10) * 100, posDays10,
      whaleRetain: pb > 0 ? (ret / pb) * 100 : 50
    });
  }
  return out;
}

console.log('=== HISTORICAL WIN RATE PER CHOSEN STOCK (2022 - 2026, Net After Fees) ===');
for (const sym of TARGETS) {
  const raw = (ohlcv.stocks[sym] || []).map((c) => ({ date: c.d, open: +c.o || +c.c, high: +c.h || +c.c, low: +c.l || +c.c, close: +c.c, volume: +c.v || 0, turnover: +c.a || 0 }));
  const actions = normalizeActions(rawDivs[sym]);
  const candles = adjustPricesForCorporateActions(raw, actions);
  const closes = candles.map((c) => c.close);
  const e20 = ema(closes, 20), e50 = ema(closes, 50), e200 = ema(closes, 200);
  const bMap = buildBroker(broker.stocks?.[sym]);

  const m1Trades = [], m3Trades = [], p4Trades = [];
  for (let i = 60; i < candles.length - 36; i += 5) {
    const c = candles[i], ent = candles[i + 1];
    if (!ent || ent.open <= 0 || ent.volume <= 0 || c.date < '2022-03-01') continue;
    const bf = bMap.get(c.date);
    if (!bf) continue;

    let pv60 = 0, v60 = 0, h10 = 0, l10 = Infinity, h20 = 0, l20 = Infinity, h252 = 0, l252 = Infinity;
    for (let k = Math.max(0, i - 251); k <= i; k++) {
      if (candles[k].high > h252) h252 = candles[k].high;
      if (candles[k].low < l252) l252 = candles[k].low;
      if (k >= i - 59) { pv60 += ((candles[k].high + candles[k].low + candles[k].close) / 3) * candles[k].volume; v60 += candles[k].volume; }
      if (k >= i - 19 && k < i) { if (candles[k].high > h20) h20 = candles[k].high; if (candles[k].low < l20) l20 = candles[k].low; }
      if (k >= i - 9) { if (candles[k].high > h10) h10 = candles[k].high; if (candles[k].low < l10) l10 = candles[k].low; }
    }
    const vwap60 = v60 > 0 ? pv60 / v60 : c.close;
    const distVwap60 = ((c.close - vwap60) / vwap60) * 100;
    const range10 = ((h10 - l10) / c.close) * 100;
    const range20 = ((h20 - l20) / c.close) * 100;
    const pos52w = h252 > l252 ? ((c.close - l252) / (h252 - l252)) * 100 : 50;
    const d2yAgo = new Date(new Date(c.date).getTime() - 730 * 86400000).toISOString().slice(0, 10);
    const pitActions = actions.filter((a) => a.date < c.date && a.date >= d2yAgo);
    const pitYield = pitActions.length > 0 ? pitActions.reduce((s, a) => s + a.totalYield, 0) / pitActions.length : 0;

    // 120d Inv exit (+20% TP, 7% trail after +12%, -12% stop)
    const simInv = () => {
      const end = Math.min(candles.length - 1, i + 1 + 120);
      let pk = ent.open, exP = candles[end].close;
      for (let m = i + 1; m <= end; m++) {
        if (candles[m].high > pk) pk = candles[m].high;
        if (candles[m].low <= ent.open * 0.88) { exP = ent.open * 0.88; break; }
        if (candles[m].high >= ent.open * 1.20) { exP = ent.open * 1.20; break; }
        if (pk >= ent.open * 1.12 && candles[m].close <= pk * 0.93) { exP = candles[m].close; break; }
      }
      return calculateNepseNetReturn(ent.open, exP, 500000, 0.05).netReturnPct;
    };
    const sim35 = () => {
      let pk = ent.open, exP = candles[i + 35].close;
      for (let m = i + 1; m <= i + 35; m++) {
        if (candles[m].high > pk) pk = candles[m].high;
        if (candles[m].low <= ent.open * 0.90) { exP = ent.open * 0.90; break; }
        if (candles[m].high >= ent.open * 1.25) { exP = ent.open * 1.25; break; }
        if (pk >= ent.open * 1.12 && candles[m].close <= pk * 0.92) { exP = candles[m].close; break; }
      }
      return calculateNepseNetReturn(ent.open, exP, 500000, 0.05).netReturnPct;
    };

    if (bf.posDays10 >= 6 && bf.bcr3Net40 >= 10 && bf.buyDom40 >= 1.4 && bf.cross10 <= 28 && range10 <= 12 && pitYield >= 10 && distVwap60 <= 10) {
      m1Trades.push(simInv());
    }
    if (e20[i] && e50[i] && e200[i] && c.close > e50[i] && c.close > e200[i] && Math.abs(c.low - e20[i]) / e20[i] <= 0.025 && c.close > c.open && bf.bcr3Net10 >= 8 && bf.cross10 <= 28) {
      m3Trades.push(simInv());
    }
    if (pos52w >= 68 && bf.bcr3Net10 >= 6 && bf.cross10 <= 28 && range20 <= 18) {
      p4Trades.push(sim35());
    }
  }
  const fmt = (arr) => arr.length ? `${arr.length}tr (${((arr.filter((x) => x > 0).length / arr.length) * 100).toFixed(0)}% win, avg ${((arr.reduce((a, b) => a + b, 0) / arr.length) >= 0 ? '+' : '') + (arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1)}%)` : '0 past signals';
  console.log(`${sym.padEnd(7)} | M1_Core: ${fmt(m1Trades).padEnd(28)} | Pullback: ${fmt(m3Trades).padEnd(28)} | P4_52wHigh: ${fmt(p4Trades)}`);
}
