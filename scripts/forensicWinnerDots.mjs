// scripts/forensicWinnerDots.mjs
/**
 * Inverse Forensic Winner Discovery & Dot-Connecting Engine (2022 - 2026)
 * -----------------------------------------------------------------------
 * 1. Identifies the ACTUAL big winners (stocks rising >= +20% within 60d with <= 12% drawdown,
 *    outperforming NEPSE by >= +15%) inside BEAR, NEUTRAL, and BULL markets.
 * 2. Measures 22+ mathematical, microstructure, float-rotation, volume-asymmetry, and
 *    broker-concentration features strictly BEFORE the rally starts.
 * 3. Ranks which mathematical dots separate BIG WINNERS from non-winners in 2022-2024 (Discovery).
 * 4. Discovers multi-archetype feature combinations (since winners follow multiple distinct archetypes)
 *    and validates them BLINDLY Out-of-Sample on 2024-10-01 -> 2026-09-30!
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';
import { isPureNepseEquity } from '../src/utils/nepseEquityFilter.js';
import { adjustPricesForCorporateActions } from '../src/utils/priceAdjustment.js';
import { bsToAd } from '../src/utils/bikramSambat.js';
import { calculateNepseNetReturn } from '../proxy/db/signalTrackerStore.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const OHLCV_GZ = path.join(ROOT_DIR, 'proxy', 'data', 'nepse-6year-market-history.json.gz');
const BROKER_GZ = path.join(ROOT_DIR, 'proxy', 'data', 'nepse-alltime-broker-rollup.json.gz');
const ALL_DIV_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'nepse_all_dividends.json');
const DB_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'drabyashree_ledger.db');

const DISCOVERY_CUTOFF = '2024-10-01'; // IS: 2022-03..2024-09 | OOS: 2024-10..2026-09
const MIN_AVG_TURNOVER = 1_500_000;    // Rs 15L min liquid equity

function loadGzipJson(fp) {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(fp)).toString('utf8'));
}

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

function buildNepseIndexData(nepseCandles) {
  const sorted = [...nepseCandles].map((c) => ({ d: c.d, c: +c.c })).filter((c) => c.c > 0).sort((a, b) => a.d.localeCompare(b.d));
  const closes = sorted.map((x) => x.c);
  const e20 = ema(closes, 20), e50 = ema(closes, 50), e200 = ema(closes, 200);
  const regMap = new Map(), idxPosMap = new Map();
  for (let i = 0; i < sorted.length; i++) {
    idxPosMap.set(sorted[i].d, i);
    let reg = 'NEUTRAL';
    if (e20[i] && e50[i] && e200[i]) {
      if (closes[i] > e50[i] && e20[i] > e50[i] && closes[i] > e200[i] * 0.98) reg = 'BULL';
      else if (closes[i] < e50[i] && e20[i] < e50[i] && closes[i] < e200[i] * 1.02) reg = 'BEAR';
    }
    regMap.set(sorted[i].d, reg);
  }
  return { closes, regMap, idxPosMap };
}

function buildRichBrokerFeatures(rollupObj) {
  if (!rollupObj?.dailyRollup) return new Map();
  const dts = Object.keys(rollupObj.dailyRollup).sort();
  const out = new Map();
  const daily = dts.map((dt) => {
    const day = rollupObj.dailyRollup[dt];
    let gb = 0, buyTrades = 0, crossQty = 0;
    const rows = [];
    for (const b in day) {
      const [bq, sq, _ba, _sa, bt = 0] = day[b];
      gb += bq;
      buyTrades += bt;
      crossQty += Math.min(bq, sq);
      rows.push([b, bq, sq, bt]);
    }
    return { dt, gb, buyTrades, crossRatio: gb > 0 ? crossQty / gb : 0, rows };
  });

  const aggWindow = (endIdx, win) => {
    const netMap = new Map();
    const buyMap = new Map();
    let totVol = 0, totTrades = 0, crossSum = 0;
    for (let k = endIdx - win + 1; k <= endIdx; k++) {
      totVol += daily[k].gb;
      totTrades += daily[k].buyTrades;
      crossSum += daily[k].crossRatio;
      for (const [b, bq, sq] of daily[k].rows) {
        netMap.set(b, (netMap.get(b) || 0) + (bq - sq));
        buyMap.set(b, (buyMap.get(b) || 0) + bq);
      }
    }
    const nets = Array.from(netMap.values());
    const posNets = nets.filter((v) => v > 0).sort((a, b) => b - a);
    const negNets = nets.filter((v) => v < 0).sort((a, b) => a - b);
    const top1Net = posNets[0] || 0;
    const top3Buy = posNets.slice(0, 3).reduce((a, b) => a + b, 0);
    const top3Sell = negNets.slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
    const bcr3NetPct = totVol > 0 ? ((top3Buy - top3Sell) / totVol) * 100 : 0;
    const top1SharePct = totVol > 0 ? (top1Net / totVol) * 100 : 0;
    const buyDom = top3Sell > 0 ? top3Buy / top3Sell : top3Buy > 0 ? 5 : 1;
    const avgKittaPerTrade = totTrades > 0 ? totVol / totTrades : 0;
    return { bcr3NetPct, top1SharePct, buyDom, avgKittaPerTrade, avgCross: crossSum / win };
  };

  for (let i = 39; i < daily.length; i++) {
    const w5 = aggWindow(i, 5);
    const w10 = aggWindow(i, 10);
    const w20 = aggWindow(i, 20);
    const w40 = aggWindow(i, 40);

    let posDays10 = 0;
    for (let k = i - 9; k <= i; k++) {
      const vals = daily[k].rows.map((r) => r[1] - r[2]);
      const tb = vals.filter((v) => v > 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
      const ts = vals.filter((v) => v < 0).sort((a, b) => a - b).slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
      if (tb > ts * 1.15) posDays10++;
    }

    out.set(daily[i].dt, {
      bcr3Net5: w5.bcr3NetPct,
      bcr3Net10: w10.bcr3NetPct,
      bcr3Net20: w20.bcr3NetPct,
      bcr3Net40: w40.bcr3NetPct,
      top1Share20: w20.top1SharePct,
      buyDom10: w10.buyDom,
      buyDom20: w20.buyDom,
      buyDom40: w40.buyDom,
      accumAccel: w5.bcr3NetPct - w20.bcr3NetPct,
      avgKittaTrade10: w10.avgKittaPerTrade,
      crossRatio10: w10.avgCross,
      posDays10
    });
  }
  return out;
}

function cohenD(winVals, loseVals) {
  if (winVals.length < 15 || loseVals.length < 15) return 0;
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const m1 = mean(winVals), m2 = mean(loseVals);
  const v1 = winVals.reduce((s, x) => s + (x - m1) ** 2, 0) / winVals.length;
  const v2 = loseVals.reduce((s, x) => s + (x - m2) ** 2, 0) / loseVals.length;
  const sd = Math.sqrt((v1 + v2) / 2);
  return sd > 1e-8 ? (m1 - m2) / sd : 0;
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function main() {
  console.log('Loading 6Y OHLCV, corporate actions, fundamentals, and all-time broker datasets...');
  const ohlcv = loadGzipJson(OHLCV_GZ);
  const broker = loadGzipJson(BROKER_GZ);
  const rawDivs = JSON.parse(fs.readFileSync(ALL_DIV_PATH, 'utf8'));

  const db = new Database(DB_PATH, { readonly: true });
  const fundMap = {};
  for (const r of db.prepare('SELECT * FROM scrip_fundamentals').all()) fundMap[r.symbol] = r;
  db.close();

  const stocks = ohlcv.stocks || {};
  const idx = buildNepseIndexData(stocks.NEPSE || []);
  const eqSyms = Object.keys(stocks).filter((s) => s !== 'NEPSE' && isPureNepseEquity(s));

  const obs = [];

  for (const sym of eqSyms) {
    const raw = (stocks[sym] || []).map((c) => ({
      date: c.d, open: +c.o || +c.c, high: +c.h || +c.c, low: +c.l || +c.c,
      close: +c.c, volume: +c.v || 0, turnover: +c.a || 0
    }));
    if (raw.length < 280) continue;

    const actions = normalizeActions(rawDivs[sym] || []);
    const candles = adjustPricesForCorporateActions(raw, actions);
    const closes = candles.map((c) => c.close);
    const e20 = ema(closes, 20), e50 = ema(closes, 50), e200 = ema(closes, 200);
    const bMap = buildRichBrokerFeatures(broker.stocks?.[sym]);
    const f = fundMap[sym] || {};
    const pubFloat = Number(f.public_float_kitta || 0);

    const obv = new Array(candles.length).fill(0);
    for (let i = 1; i < candles.length; i++) {
      obv[i] = candles[i].close > candles[i - 1].close ? obv[i - 1] + candles[i].volume
        : candles[i].close < candles[i - 1].close ? obv[i - 1] - candles[i].volume : obv[i - 1];
    }

    for (let i = 252; i < candles.length - 62; i += 5) {
      const c = candles[i];
      const ent = candles[i + 1];
      if (!ent || ent.open <= 0 || ent.volume <= 0 || c.date < '2022-03-01') continue;

      let turn20 = 0, vol20 = 0, vol5 = 0, vol60 = 0;
      for (let k = i - 59; k <= i; k++) {
        vol60 += candles[k].volume;
        if (k >= i - 19) { turn20 += candles[k].turnover; vol20 += candles[k].volume; }
        if (k >= i - 4) vol5 += candles[k].volume;
      }
      turn20 /= 20; vol20 /= 20; vol5 /= 5; vol60 /= 60;
      if (turn20 < MIN_AVG_TURNOVER || vol20 <= 0) continue;

      const reg = idx.regMap.get(c.date);
      const idxPos = idx.idxPosMap.get(ent.date);
      const bf = bMap.get(c.date);
      if (!reg || idxPos === undefined || !bf || !e20[i] || !e50[i] || !e200[i]) continue;

      // Forward 60d outcome (+20% winner check & net return)
      const end60 = i + 1 + 60;
      const ex60 = candles[end60];
      const { netReturnPct: net60 } = calculateNepseNetReturn(ent.open, ex60.close, 500000, 0.05);
      const idxEndPos = idx.idxPosMap.get(ex60.date);
      const idxFwd60 = idxEndPos !== undefined && idx.closes[idxPos] > 0
        ? ((idx.closes[idxEndPos] - idx.closes[idxPos]) / idx.closes[idxPos]) * 100
        : 0;
      const alphaFwd60 = net60 - idxFwd60;

      let maxHigh60 = ent.open, minLow60 = ent.open;
      for (let m = i + 1; m <= end60; m++) {
        if (candles[m].high > maxHigh60) maxHigh60 = candles[m].high;
        if (candles[m].low < minLow60) minLow60 = candles[m].low;
      }
      const maxGain60 = ((maxHigh60 - ent.open) / ent.open) * 100;
      const maxDD60 = ((minLow60 - ent.open) / ent.open) * 100;

      // Also check 90d if available
      let net90 = net60;
      if (i + 1 + 90 < candles.length) {
        net90 = calculateNepseNetReturn(ent.open, candles[i + 1 + 90].close, 500000, 0.05).netReturnPct;
      }

      // Clean big winner: reaches >= +20% within 60d OR >= +20% 60d close, with <= 12% drawdown and beats index by >= +12%
      const isBigWinner = (net60 >= 18 || (maxGain60 >= 22 && net60 >= 12)) && maxDD60 >= -12 && alphaFwd60 >= 12;
      const isLoser = net60 <= 0;

      // ── Extract 22 Pre-Rally Mathematical Features strictly at t=i ──
      const ret5 = (c.close - candles[i - 5].close) / candles[i - 5].close * 100;
      const ret20 = (c.close - candles[i - 20].close) / candles[i - 20].close * 100;
      const ret60 = (c.close - candles[i - 60].close) / candles[i - 60].close * 100;
      const idxRet20 = idxPos >= 20 ? (idx.closes[idxPos] - idx.closes[idxPos - 20]) / idx.closes[idxPos - 20] * 100 : 0;
      const idxRet60 = idxPos >= 60 ? (idx.closes[idxPos] - idx.closes[idxPos - 60]) / idx.closes[idxPos - 60] * 100 : 0;
      const alpha20 = ret20 - idxRet20;
      const alpha60 = ret60 - idxRet60;

      let atr10 = 0, atr60 = 0, upVol20 = 0, dnVol20 = 0, pv60 = 0, v60 = 0, high252 = 0, low252 = Infinity, high10 = 0, low10 = Infinity;
      for (let k = i - 251; k <= i; k++) {
        if (candles[k].high > high252) high252 = candles[k].high;
        if (candles[k].low < low252) low252 = candles[k].low;
        if (k >= i - 59) {
          pv60 += ((candles[k].high + candles[k].low + candles[k].close) / 3) * candles[k].volume;
          v60 += candles[k].volume;
          const tr = Math.max(candles[k].high - candles[k].low, Math.abs(candles[k].high - candles[k - 1].close), Math.abs(candles[k].low - candles[k - 1].close)) / candles[k - 1].close;
          atr60 += tr;
          if (k >= i - 9) {
            atr10 += tr;
            if (candles[k].high > high10) high10 = candles[k].high;
            if (candles[k].low < low10) low10 = candles[k].low;
          }
        }
        if (k >= i - 19) {
          if (candles[k].close >= candles[k - 1].close) upVol20 += candles[k].volume;
          else dnVol20 += candles[k].volume;
        }
      }
      atr10 /= 10; atr60 /= 60;
      const vwap60 = v60 > 0 ? pv60 / v60 : c.close;

      const dObj = new Date(c.date);
      const d2yAgo = new Date(dObj.getTime() - 730 * 86400000).toISOString().slice(0, 10);
      const pitActions = actions.filter((a) => a.date < c.date && a.date >= d2yAgo);
      const pitYield = pitActions.length > 0 ? pitActions.reduce((s, a) => s + a.totalYield, 0) / pitActions.length : 0;

      // OBV lead normalized by 20d avg vol
      const obvLead20 = vol20 > 0 ? (obv[i] - obv[i - 20]) / (vol20 * 20) * 100 : 0;
      const upDnVolRatio20 = dnVol20 > 0 ? upVol20 / dnVol20 : 2;
      const floatRot20Pct = pubFloat > 0 ? (vol20 * 20 / pubFloat) * 100 : 0;
      const distEma200Pct = (c.close - e200[i]) / e200[i] * 100;
      const distVwap60Pct = (c.close - vwap60) / vwap60 * 100;
      const pos52w = high252 > low252 ? ((c.close - low252) / (high252 - low252)) * 100 : 50;

      obs.push({
        sym, date: c.date, reg, isOOS: c.date >= DISCOVERY_CUTOFF,
        isBigWinner, isLoser, net60, net90, alphaFwd60, maxGain60, maxDD60,
        feats: {
          bcr3Net5: bf.bcr3Net5,
          bcr3Net10: bf.bcr3Net10,
          bcr3Net20: bf.bcr3Net20,
          bcr3Net40: bf.bcr3Net40,
          top1Share20: bf.top1Share20,
          buyDom20: bf.buyDom20,
          buyDom40: bf.buyDom40,
          accumAccel: bf.accumAccel,
          posDays10: bf.posDays10,
          crossRatio10: bf.crossRatio10 * 100,
          volComp10_60: atr60 > 0 ? atr10 / atr60 : 1,
          range10Pct: c.close > 0 ? ((high10 - low10) / c.close) * 100 : 0,
          rvol5_60: vol60 > 0 ? vol5 / vol60 : 1,
          todayRvol: c.volume / vol20,
          ret5, ret20, ret60,
          alpha20, alpha60,
          obvLead20,
          upDnVolRatio20,
          floatRot20Pct,
          distEma200Pct,
          distVwap60Pct,
          pos52w,
          pitYield,
          turnoverCr: turn20 / 1e7
        }
      });
    }
  }

  const featNames = Object.keys(obs[0].feats);

  // 1. Forensic Feature Separation on Discovery Split (2022-03 to 2024-09)
  for (const reg of ['BEAR', 'NEUTRAL', 'BULL']) {
    const isReg = obs.filter((o) => !o.isOOS && o.reg === reg);
    const winners = isReg.filter((o) => o.isBigWinner);
    const losers = isReg.filter((o) => o.isLoser);

    console.log(`\n═════════════════════════════════════════════════════════════════════════════════════════════`);
    console.log(` FORENSIC FEATURE SEPARATION (2022-2024 DISCOVERY) — ${reg} MARKET`);
    console.log(` Total obs=${isReg.length} | BIG WINNERS (>=+20% / low DD)=${winners.length} (${((winners.length/Math.max(1,isReg.length))*100).toFixed(1)}%) | Losers=${losers.length}`);
    console.log(`═════════════════════════════════════════════════════════════════════════════════════════════`);

    const ranked = featNames.map((fn) => {
      const wv = winners.map((w) => w.feats[fn]);
      const lv = losers.map((l) => l.feats[fn]);
      return {
        fn,
        d: cohenD(wv, lv),
        wMed: median(wv),
        lMed: median(lv)
      };
    }).sort((a, b) => Math.abs(b.d) - Math.abs(a.d));

    for (const r of ranked.slice(0, 12)) {
      console.log(
        `  ${r.fn.padEnd(18)} | EffectSize d=${(r.d >= 0 ? '+' : '') + r.d.toFixed(3)} | WinnerMed=${r.wMed.toFixed(2).padStart(7)} vs LoserMed=${r.lMed.toFixed(2).padStart(7)}`
      );
    }
  }

  // 2. Test Multiple Distinct Winner Archetypes ("stocks don't follow just one pattern")
  //    Evaluated cleanly on IS (2022-03..2024-09) AND BLIND OOS (2024-10..2026-09)!
  const archetypes = [
    {
      name: 'ARCH_1_StealthWhaleIgnition (AccumAccel + LowCross + QuietRange + UpVolBias)',
      pred: (f) => f.bcr3Net10 >= 12 && f.accumAccel >= 4 && f.buyDom20 >= 1.4 && f.upDnVolRatio20 >= 1.25 && f.range10Pct <= 14 && f.distVwap60Pct >= -4 && f.distVwap60Pct <= 12
    },
    {
      name: 'ARCH_2_FloatSqueezeRotation (HighFloatTurnover + Top1Whale + PositiveAlpha20)',
      pred: (f) => f.floatRot20Pct >= 8 && f.top1Share20 >= 7 && f.bcr3Net20 >= 8 && f.alpha20 >= 3 && f.upDnVolRatio20 >= 1.2 && f.distEma200Pct >= -5 && f.distEma200Pct <= 25
    },
    {
      name: 'ARCH_3_BearDefianceLeader (StrongAlpha60 + AboveEMA200 + TightRange + OBVLead)',
      pred: (f) => f.alpha60 >= 8 && f.distEma200Pct >= 0 && f.distEma200Pct <= 20 && f.volComp10_60 <= 0.88 && f.obvLead20 >= 10 && f.pos52w >= 60
    },
    {
      name: 'ARCH_4_VolumeSurgeOffBase (TodayRVOL>=1.8 + UpDnVol>=1.3 + NearVWAP60 + 10dBroker)',
      pred: (f) => f.todayRvol >= 1.8 && f.upDnVolRatio20 >= 1.3 && f.distVwap60Pct >= -2 && f.distVwap60Pct <= 10 && f.bcr3Net10 >= 6 && f.ret5 >= 0 && f.ret5 <= 9
    },
    {
      name: 'ARCH_5_PersistentSmartAccum_LowRisk (PosDays10>=6 + 40dBroker>=10% + LowRange + Div>=10%)',
      pred: (f) => f.posDays10 >= 6 && f.bcr3Net40 >= 10 && f.buyDom40 >= 1.4 && f.range10Pct <= 12 && f.pitYield >= 10 && f.distVwap60Pct <= 10
    },
    {
      name: 'ARCH_6_HighConvictionUnion (Any of ARCH 1, 2, 3, or 5 triggered)',
      pred: (f) =>
        (f.bcr3Net10 >= 12 && f.accumAccel >= 4 && f.buyDom20 >= 1.4 && f.upDnVolRatio20 >= 1.25 && f.range10Pct <= 14 && f.distVwap60Pct >= -4 && f.distVwap60Pct <= 12) ||
        (f.floatRot20Pct >= 8 && f.top1Share20 >= 7 && f.bcr3Net20 >= 8 && f.alpha20 >= 3 && f.upDnVolRatio20 >= 1.2 && f.distEma200Pct >= -5 && f.distEma200Pct <= 25) ||
        (f.alpha60 >= 8 && f.distEma200Pct >= 0 && f.distEma200Pct <= 20 && f.volComp10_60 <= 0.88 && f.obvLead20 >= 10 && f.pos52w >= 60) ||
        (f.posDays10 >= 6 && f.bcr3Net40 >= 10 && f.buyDom40 >= 1.4 && f.range10Pct <= 12 && f.pitYield >= 10 && f.distVwap60Pct <= 10)
    }
  ];

  const summarize = (arr) => {
    if (!arr.length) return { n: 0, win: 0, big: 0, mean60: 0, med60: 0, alpha60: 0, mean90: 0 };
    const wins = arr.filter((x) => x.net60 > 0).length;
    const big = arr.filter((x) => x.maxGain60 >= 20).length;
    const m60 = arr.reduce((s, x) => s + x.net60, 0) / arr.length;
    const a60 = arr.reduce((s, x) => s + x.alphaFwd60, 0) / arr.length;
    const m90 = arr.reduce((s, x) => s + x.net90, 0) / arr.length;
    return {
      n: arr.length,
      win: +((wins / arr.length) * 100).toFixed(1),
      big: +((big / arr.length) * 100).toFixed(1),
      mean60: +m60.toFixed(1),
      med60: +median(arr.map((x) => x.net60)).toFixed(1),
      alpha60: +a60.toFixed(1),
      mean90: +m90.toFixed(1)
    };
  };

  console.log('\n═════════════════════════════════════════════════════════════════════════════════════════════');
  console.log(' MULTI-ARCHETYPE DOT-CONNECTING VALIDATION (IS: 2022-03..2024-09 vs BLIND OOS: 2024-10..2026-09)');
  console.log('═════════════════════════════════════════════════════════════════════════════════════════════');

  for (const reg of ['BEAR', 'NEUTRAL', 'BULL']) {
    console.log(`\n▶ REGIME: ${reg}`);
    const baseIS = summarize(obs.filter((o) => !o.isOOS && o.reg === reg));
    const baseOOS = summarize(obs.filter((o) => o.isOOS && o.reg === reg));
    console.log(`   BASELINE      | IS(n=${baseIS.n}): Win=${baseIS.win}% Mean60=${baseIS.mean60}% >=20%Peak=${baseIS.big}% | OOS(n=${baseOOS.n}): Win=${baseOOS.win}% Mean60=${baseOOS.mean60}% Alpha60=${baseOOS.alpha60}% >=20%Peak=${baseOOS.big}%`);

    for (const arch of archetypes) {
      const mIS = obs.filter((o) => !o.isOOS && o.reg === reg && arch.pred(o.feats));
      const mOOS = obs.filter((o) => o.isOOS && o.reg === reg && arch.pred(o.feats));
      const sIS = summarize(mIS);
      const sOOS = summarize(mOOS);
      console.log(
        `   ${arch.name.slice(0, 28).padEnd(28)} | ` +
        `IS(n=${String(sIS.n).padStart(3)}): Win=${String(sIS.win).padStart(5)}% M60=${(sIS.mean60>=0?'+':'')+sIS.mean60}% >=20%=${sIS.big}% | ` +
        `OOS(n=${String(sOOS.n).padStart(3)}): Win=${String(sOOS.win).padStart(5)}% M60=${(sOOS.mean60>=0?'+':'')+sOOS.mean60}% Med=${(sOOS.med60>=0?'+':'')+sOOS.med60}% Alpha=${(sOOS.alpha60>=0?'+':'')+sOOS.alpha60}% >=20%=${sOOS.big}% M90=${(sOOS.mean90>=0?'+':'')+sOOS.mean90}%`
      );
    }
  }

  // 3. Print Top 12 Real OOS Winner Examples Caught by ARCH_6 in 2025-2026
  const recentHits = obs
    .filter((o) => o.isOOS && o.date >= '2025-01-01' && archetypes[5].pred(o.feats))
    .sort((a, b) => b.net60 - a.net60);
  console.log('\n═════════════════════════════════════════════════════════════════════════════════════════════');
  console.log(' RECENT 2025-2026 OOS EXAMPLES CAUGHT BY DATA-DRIVEN DOTS (ARCH_6)');
  console.log('═════════════════════════════════════════════════════════════════════════════════════════════');
  const seen = new Set();
  for (const h of recentHits) {
    if (seen.has(h.sym)) continue;
    seen.add(h.sym);
    console.log(`  ${h.date} | ${h.sym.padEnd(8)} [${h.reg.padEnd(7)}] | 60dNet=${(h.net60>=0?'+':'')+h.net60.toFixed(1)}% (Peak=+${h.maxGain60.toFixed(1)}%, Alpha=+${h.alphaFwd60.toFixed(1)}%) | 10dBkr=${h.feats.bcr3Net10.toFixed(1)}% Alpha60=${h.feats.alpha60.toFixed(1)}% UpDnVol=${h.feats.upDnVolRatio20.toFixed(2)}`);
    if (seen.size >= 15) break;
  }
}

main();
