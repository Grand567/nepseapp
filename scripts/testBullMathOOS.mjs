// scripts/testBullMathOOS.mjs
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
    if (/^20[789]\d-\d{2}-\d{2}$/.test(ad)) {
      const c = bsToAd(ad);
      if (c) ad = c.toISOString().slice(0, 10);
    }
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
const regMap = new Map(), idxExtMap = new Map(), idxPosMap = new Map();
for (let i = 0; i < nepse.length; i++) {
  let reg = 'NEUTRAL';
  if (n20[i] && n50[i] && n200[i]) {
    if (nc[i] > n50[i] && n20[i] > n50[i] && nc[i] > n200[i] * 0.98) reg = 'BULL';
    else if (nc[i] < n50[i] && n20[i] < n50[i] && nc[i] < n200[i] * 1.02) reg = 'BEAR';
  }
  regMap.set(nepse[i].d, reg);
  idxExtMap.set(nepse[i].d, n200[i] ? (nc[i] - n200[i]) / n200[i] : 0);
  idxPosMap.set(nepse[i].d, i);
}

function buildBroker(rollupObj) {
  if (!rollupObj?.dailyRollup) return new Map();
  const dts = Object.keys(rollupObj.dailyRollup).sort();
  const out = new Map();
  const daily = dts.map((dt) => {
    const day = rollupObj.dailyRollup[dt];
    let gb = 0;
    const rows = [];
    for (const b in day) { gb += day[b][0]; rows.push([b, day[b][0], day[b][1]]); }
    return { dt, gb, rows };
  });
  for (let i = 39; i < daily.length; i++) {
    const a10 = new Map(), a40 = new Map();
    let v10 = 0, v40 = 0;
    for (let k = i - 39; k <= i; k++) {
      v40 += daily[k].gb;
      if (k >= i - 9) v10 += daily[k].gb;
      for (const [b, bq, sq] of daily[k].rows) {
        a40.set(b, (a40.get(b) || 0) + (bq - sq));
        if (k >= i - 9) a10.set(b, (a10.get(b) || 0) + (bq - sq));
      }
    }
    const calc = (m, tot) => {
      const vals = Array.from(m.values());
      const tb = vals.filter((x) => x > 0).sort((a, b) => b - a).slice(0, 3).reduce((s, x) => s + x, 0);
      const ts = vals.filter((x) => x < 0).sort((a, b) => a - b).slice(0, 3).reduce((s, x) => s + Math.abs(x), 0);
      return { net: tot > 0 ? ((tb - ts) / tot) * 100 : 0, dom: ts > 0 ? tb / ts : tb > 0 ? 5 : 1 };
    };
    out.set(daily[i].dt, { b10: calc(a10, v10), b40: calc(a40, v40) });
  }
  return out;
}

const candidates = {
  B1_PullbackEMA20_10dBkr_TP15: {},
  B2_NotExt_40dBkr_TP15_Trail: {},
  B3_Alpha120_OBV_40dBkr_TP20: {},
  B4_DeepPullback_20dLow_40dBkr_TP15: {}
};

for (const sym of Object.keys(ohlcv.stocks).filter((s) => s !== 'NEPSE' && isPureNepseEquity(s))) {
  const raw = (ohlcv.stocks[sym] || []).map((c) => ({ date: c.d, open: +c.o || +c.c, high: +c.h || +c.c, low: +c.l || +c.c, close: +c.c, volume: +c.v || 0, turnover: +c.a || 0 }));
  if (raw.length < 280) continue;
  const candles = adjustPricesForCorporateActions(raw, normalizeActions(rawDivs[sym]));
  const closes = candles.map((c) => c.close);
  const e20 = ema(closes, 20), e50 = ema(closes, 50), e200 = ema(closes, 200);
  const bMap = buildBroker(broker.stocks?.[sym]);
  const obv = new Array(candles.length).fill(0);
  for (let i = 1; i < candles.length; i++) obv[i] = candles[i].close > candles[i - 1].close ? obv[i - 1] + candles[i].volume : candles[i].close < candles[i - 1].close ? obv[i - 1] - candles[i].volume : obv[i - 1];

  for (let i = 252; i < candles.length - 45; i += 5) {
    const c = candles[i], ent = candles[i + 1];
    if (!ent || ent.open <= 0 || ent.volume <= 0 || c.date < '2022-03-01') continue;
    if (regMap.get(c.date) !== 'BULL') continue;
    let turn20 = 0; for (let k = i - 19; k <= i; k++) turn20 += candles[k].turnover;
    if (turn20 / 20 < 2_000_000) continue;
    const bf = bMap.get(c.date);
    const idxPos = idxPosMap.get(ent.date);
    if (!bf || !e20[i] || !e50[i] || !e200[i] || idxPos === undefined || idxPos < 120) continue;

    let pv120 = 0, v120 = 0, low20 = Infinity;
    for (let k = i - 119; k <= i; k++) {
      pv120 += ((candles[k].high + candles[k].low + candles[k].close) / 3) * candles[k].volume;
      v120 += candles[k].volume;
      if (k >= i - 20 && k < i && candles[k].low < low20) low20 = candles[k].low;
    }
    const vwap120 = v120 > 0 ? pv120 / v120 : c.close;
    const vwapDist = (c.close - vwap120) / vwap120;
    const ret120 = (c.close - candles[i - 120].close) / candles[i - 120].close;
    const idxRet120 = (nc[idxPos] - nc[idxPos - 120]) / nc[idxPos - 120];
    const alpha120 = ret120 - idxRet120;
    const idxExt = idxExtMap.get(c.date) ?? 0;
    const yr = c.date.slice(0, 4);

    const runSim = (tp, arm, drop, maxD = 120) => {
      const end = Math.min(candles.length - 1, i + 1 + maxD);
      let peak = ent.open, exP = candles[end].close;
      for (let m = i + 1; m <= end; m++) {
        if (candles[m].high > peak) peak = candles[m].high;
        if (candles[m].high >= ent.open * (1 + tp)) { exP = ent.open * (1 + tp); break; }
        if (peak >= ent.open * (1 + arm) && candles[m].close <= peak * (1 - drop)) { exP = candles[m].close; break; }
      }
      return calculateNepseNetReturn(ent.open, exP, 500000, 0.05).netReturnPct;
    };

    if (c.close > e50[i] && c.close > e200[i] && Math.abs(c.low - e20[i]) / e20[i] <= 0.025 && c.close > c.open && bf.b10.net >= 8 && bf.b10.dom >= 1.35) {
      (candidates.B1_PullbackEMA20_10dBkr_TP15[yr] ||= []).push(runSim(0.15, 0.10, 0.06, 120));
    }
    if (idxExt <= 0.12 && bf.b40.net >= 8 && bf.b40.dom >= 1.35 && vwapDist >= -0.05 && vwapDist <= 0.12) {
      (candidates.B2_NotExt_40dBkr_TP15_Trail[yr] ||= []).push(runSim(0.15, 0.10, 0.06, 120));
    }
    if (alpha120 >= 0.08 && obv[i] > obv[i - 60] && bf.b40.net >= 8 && bf.b40.dom >= 1.35 && vwapDist <= 0.15) {
      (candidates.B3_Alpha120_OBV_40dBkr_TP20[yr] ||= []).push(runSim(0.20, 0.12, 0.07, 150));
    }
    if (c.close > e200[i] && (c.close - low20) / low20 <= 0.03 && c.close > c.open && bf.b40.net >= 8 && bf.b40.dom >= 1.35) {
      (candidates.B4_DeepPullback_20dLow_40dBkr_TP15[yr] ||= []).push(runSim(0.15, 0.10, 0.06, 120));
    }
  }
}

for (const [name, map] of Object.entries(candidates)) {
  console.log(`\n▶ ${name}`);
  const all = [];
  for (const yr of Object.keys(map).sort()) {
    const arr = map[yr]; all.push(...arr);
    const s = [...arr].sort((a, b) => a - b);
    const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
    console.log(`   ${yr}: n=${String(arr.length).padStart(3)} | Win=${((arr.filter((x) => x > 0).length / arr.length) * 100).toFixed(1)}% | Mean=${(mean >= 0 ? '+' : '') + mean.toFixed(1)}% | Med=${(s[Math.floor(s.length / 2)] >= 0 ? '+' : '') + s[Math.floor(s.length / 2)].toFixed(1)}%`);
  }
  if (all.length > 0) {
    const s = [...all].sort((a, b) => a - b);
    const mean = all.reduce((a, b) => a + b, 0) / all.length;
    console.log(`   ALL : n=${String(all.length).padStart(3)} | Win=${((all.filter((x) => x > 0).length / all.length) * 100).toFixed(1)}% | Mean=${(mean >= 0 ? '+' : '') + mean.toFixed(1)}% | Med=${(s[Math.floor(s.length / 2)] >= 0 ? '+' : '') + s[Math.floor(s.length / 2)].toFixed(1)}%`);
  }
}
