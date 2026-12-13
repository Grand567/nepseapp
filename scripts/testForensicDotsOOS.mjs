// scripts/testForensicDotsOOS.mjs
/**
 * Connects the Top Forensic Dots Discovered from 2022-2024 Winners:
 *   1. Low Broker Churn / Wash Trading (crossRatio10 <= 26%) [Cohen's d = -0.69!]
 *   2. Quiet Pre-Crowd Liquidity (turnoverCr 0.15 .. 0.95 Cr) [Cohen's d = -0.47!]
 *   3. Single-Whale + Top-3 Directional Accumulation (top1Share20, bcr3Net10/40, posDays10)
 *   4. Up-Volume > Down-Volume Absorption (upDnVolRatio20, obvLead20)
 *   5. Non-Overextended Position (ret60 reasonable, distVwap60Pct near cost basis)
 * Tests BLINDLY on Out-of-Sample 2024-10-01 .. 2026-09-30 across BEAR, NEUTRAL, BULL!
 */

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
    for (const b in day) {
      const [bq, sq] = day[b];
      gb += bq;
      crossQty += Math.min(bq, sq);
      rows.push([b, bq, sq]);
    }
    return { dt, gb, crossRatio: gb > 0 ? crossQty / gb : 0, rows };
  });

  const aggW = (end, win) => {
    const netM = new Map();
    let tot = 0, cSum = 0;
    for (let k = end - win + 1; k <= end; k++) {
      tot += daily[k].gb;
      cSum += daily[k].crossRatio;
      for (const [b, bq, sq] of daily[k].rows) netM.set(b, (netM.get(b) || 0) + (bq - sq));
    }
    const vals = Array.from(netM.values());
    const pos = vals.filter((v) => v > 0).sort((a, b) => b - a);
    const neg = vals.filter((v) => v < 0).sort((a, b) => a - b);
    const tb = pos.slice(0, 3).reduce((a, b) => a + b, 0);
    const ts = neg.slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
    return {
      bcr3Net: tot > 0 ? ((tb - ts) / tot) * 100 : 0,
      top1Share: tot > 0 ? ((pos[0] || 0) / tot) * 100 : 0,
      buyDom: ts > 0 ? tb / ts : tb > 0 ? 5 : 1,
      crossPct: (cSum / win) * 100
    };
  };

  for (let i = 39; i < daily.length; i++) {
    const w10 = aggW(i, 10), w20 = aggW(i, 20), w40 = aggW(i, 40);
    let posDays10 = 0;
    for (let k = i - 9; k <= i; k++) {
      const vals = daily[k].rows.map((r) => r[1] - r[2]);
      const tb = vals.filter((v) => v > 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
      const ts = vals.filter((v) => v < 0).sort((a, b) => a - b).slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
      if (tb > ts * 1.15) posDays10++;
    }
    out.set(daily[i].dt, {
      bcr3Net10: w10.bcr3Net, bcr3Net20: w20.bcr3Net, bcr3Net40: w40.bcr3Net,
      top1Share20: w20.top1Share, buyDom20: w20.buyDom, buyDom40: w40.buyDom,
      cross10: w10.crossPct, posDays10
    });
  }
  return out;
}

const obs = [];
for (const sym of Object.keys(ohlcv.stocks).filter((s) => s !== 'NEPSE' && isPureNepseEquity(s))) {
  const raw = (ohlcv.stocks[sym] || []).map((c) => ({ date: c.d, open: +c.o || +c.c, high: +c.h || +c.c, low: +c.l || +c.c, close: +c.c, volume: +c.v || 0, turnover: +c.a || 0 }));
  if (raw.length < 280) continue;
  const actions = normalizeActions(rawDivs[sym]);
  const candles = adjustPricesForCorporateActions(raw, actions);
  const closes = candles.map((c) => c.close);
  const e200 = ema(closes, 200);
  const bMap = buildBroker(broker.stocks?.[sym]);
  const obv = new Array(candles.length).fill(0);
  for (let i = 1; i < candles.length; i++) obv[i] = candles[i].close > candles[i - 1].close ? obv[i - 1] + candles[i].volume : candles[i].close < candles[i - 1].close ? obv[i - 1] - candles[i].volume : obv[i - 1];

  for (let i = 252; i < candles.length - 62; i += 5) {
    const c = candles[i], ent = candles[i + 1];
    if (!ent || ent.open <= 0 || ent.volume <= 0 || c.date < '2022-03-01') continue;
    let turn20 = 0, vol20 = 0, upVol = 0, dnVol = 0, pv60 = 0, v60 = 0, high10 = 0, low10 = Infinity;
    for (let k = i - 59; k <= i; k++) {
      pv60 += ((candles[k].high + candles[k].low + candles[k].close) / 3) * candles[k].volume;
      v60 += candles[k].volume;
      if (k >= i - 19) {
        turn20 += candles[k].turnover; vol20 += candles[k].volume;
        if (candles[k].close >= candles[k - 1].close) upVol += candles[k].volume; else dnVol += candles[k].volume;
      }
      if (k >= i - 9) { if (candles[k].high > high10) high10 = candles[k].high; if (candles[k].low < low10) low10 = candles[k].low; }
    }
    const turnCr = (turn20 / 20) / 1e7;
    if (turnCr < 0.15) continue;
    const reg = regMap.get(c.date), idxPos = idxPosMap.get(ent.date), bf = bMap.get(c.date);
    if (!reg || idxPos === undefined || !bf || !e200[i]) continue;

    const ex60 = candles[i + 1 + 60];
    const net60 = calculateNepseNetReturn(ent.open, ex60.close, 500000, 0.05).netReturnPct;
    const idxEnd = idxPosMap.get(ex60.date);
    const idxFwd60 = idxEnd !== undefined && nc[idxPos] > 0 ? ((nc[idxEnd] - nc[idxPos]) / nc[idxPos]) * 100 : 0;

    // Also managed 90d exit: +18% TP or 7% trail once +10% reached
    const end90 = Math.min(candles.length - 1, i + 1 + 90);
    let pk = ent.open, exM = candles[end90].close;
    for (let m = i + 1; m <= end90; m++) {
      if (candles[m].high > pk) pk = candles[m].high;
      if (candles[m].high >= ent.open * 1.18) { exM = ent.open * 1.18; break; }
      if (pk >= ent.open * 1.10 && candles[m].close <= pk * 0.93) { exM = candles[m].close; break; }
    }
    const netM90 = calculateNepseNetReturn(ent.open, exM, 500000, 0.05).netReturnPct;

    let maxH60 = ent.open;
    for (let m = i + 1; m <= i + 1 + 60; m++) if (candles[m].high > maxH60) maxH60 = candles[m].high;
    const maxGain60 = ((maxH60 - ent.open) / ent.open) * 100;

    const vwap60 = v60 > 0 ? pv60 / v60 : c.close;
    const distVwap60 = ((c.close - vwap60) / vwap60) * 100;
    const range10 = ((high10 - low10) / c.close) * 100;
    const upDnVol = dnVol > 0 ? upVol / dnVol : 2;
    const obvLead20 = vol20 > 0 ? ((obv[i] - obv[i - 20]) / vol20) * 100 : 0;
    const ret60 = ((c.close - candles[i - 60].close) / candles[i - 60].close) * 100;

    const dObj = new Date(c.date);
    const d2yAgo = new Date(dObj.getTime() - 730 * 86400000).toISOString().slice(0, 10);
    const pitActions = actions.filter((a) => a.date < c.date && a.date >= d2yAgo);
    const pitYield = pitActions.length > 0 ? pitActions.reduce((s, a) => s + a.totalYield, 0) / pitActions.length : 0;

    obs.push({
      sym, date: c.date, reg, isOOS: c.date >= '2024-10-01',
      net60, alpha60: net60 - idxFwd60, netM90, maxGain60,
      cross10: bf.cross10, turnCr, top1Share20: bf.top1Share20,
      bcr3Net10: bf.bcr3Net10, bcr3Net20: bf.bcr3Net20, bcr3Net40: bf.bcr3Net40,
      buyDom20: bf.buyDom20, buyDom40: bf.buyDom40, posDays10: bf.posDays10,
      distVwap60, range10, upDnVol, obvLead20, ret60, pitYield,
      above200: c.close > e200[i]
    });
  }
}

const formulas = [
  ['0_Baseline', () => true],
  ['D1_LowChurn<=25%_Quiet<=0.9Cr_Whale>=6%', (o) => o.cross10 <= 25 && o.turnCr <= 0.90 && o.top1Share20 >= 6 && o.buyDom20 >= 1.25],
  ['D2_LowChurn<=25%_Quiet<=0.9Cr_BCR10>=8%_UpVol>=1.1', (o) => o.cross10 <= 25 && o.turnCr <= 0.90 && o.bcr3Net10 >= 8 && o.upDnVol >= 1.1 && o.distVwap60 <= 10],
  ['D3_LowChurn<=26%_PersistentAccum_Div>=8%', (o) => o.cross10 <= 26 && o.posDays10 >= 5 && o.bcr3Net40 >= 8 && o.buyDom40 >= 1.35 && o.pitYield >= 8 && o.distVwap60 <= 12],
  ['D4_LowChurn<=25%_NonChased_OBVLead_WhaleAccum', (o) => o.cross10 <= 25 && o.turnCr <= 1.0 && o.ret60 <= 12 && o.obvLead20 >= 5 && o.bcr3Net20 >= 6 && o.upDnVol >= 1.15],
  ['D5_AllRegime_DotUnion (D1 or D2 or D3 or D4)', (o) =>
    (o.cross10 <= 25 && o.turnCr <= 0.90 && o.top1Share20 >= 6 && o.buyDom20 >= 1.25) ||
    (o.cross10 <= 25 && o.turnCr <= 0.90 && o.bcr3Net10 >= 8 && o.upDnVol >= 1.1 && o.distVwap60 <= 10) ||
    (o.cross10 <= 26 && o.posDays10 >= 5 && o.bcr3Net40 >= 8 && o.buyDom40 >= 1.35 && o.pitYield >= 8 && o.distVwap60 <= 12) ||
    (o.cross10 <= 25 && o.turnCr <= 1.0 && o.ret60 <= 12 && o.obvLead20 >= 5 && o.bcr3Net20 >= 6 && o.upDnVol >= 1.15)
  ]
];

const sum = (arr) => {
  if (!arr.length) return { n: 0, w60: 0, m60: 0, a60: 0, pk20: 0, wM90: 0, mM90: 0 };
  return {
    n: arr.length,
    w60: +((arr.filter((x) => x.net60 > 0).length / arr.length) * 100).toFixed(1),
    m60: +(arr.reduce((s, x) => s + x.net60, 0) / arr.length).toFixed(1),
    a60: +(arr.reduce((s, x) => s + x.alpha60, 0) / arr.length).toFixed(1),
    pk20: +((arr.filter((x) => x.maxGain60 >= 20).length / arr.length) * 100).toFixed(1),
    wM90: +((arr.filter((x) => x.netM90 > 0).length / arr.length) * 100).toFixed(1),
    mM90: +(arr.reduce((s, x) => s + x.netM90, 0) / arr.length).toFixed(1)
  };
};

for (const reg of ['BEAR', 'NEUTRAL', 'BULL']) {
  console.log(`\n═════════════════════════════════════════════════════════════════════════════════════════════`);
  console.log(` FORENSIC DOTS VALIDATION — ${reg} MARKET (IS: 2022-03..2024-09 | BLIND OOS: 2024-10..2026-09)`);
  console.log(`═════════════════════════════════════════════════════════════════════════════════════════════`);
  for (const [nm, pred] of formulas) {
    const isS = sum(obs.filter((o) => !o.isOOS && o.reg === reg && pred(o)));
    const ooS = sum(obs.filter((o) => o.isOOS && o.reg === reg && pred(o)));
    console.log(
      `▶ ${nm.padEnd(47)}\n` +
      `   IS (22-24): n=${String(isS.n).padStart(4)} | 60dWin=${isS.w60}% M60=${(isS.m60>=0?'+':'')+isS.m60}% >=20%Pk=${isS.pk20}% | 90dMgd: Win=${isS.wM90}% Mean=${(isS.mM90>=0?'+':'')+isS.mM90}%\n` +
      `   OOS(24-26): n=${String(ooS.n).padStart(4)} | 60dWin=${ooS.w60}% M60=${(ooS.m60>=0?'+':'')+ooS.m60}% Alpha=${(ooS.a60>=0?'+':'')+ooS.a60}% >=20%Pk=${ooS.pk20}% | 90dMgd: Win=${ooS.wM90}% Mean=${(ooS.mM90>=0?'+':'')+ooS.mM90}%`
    );
  }
}
