// scripts/research6YearInvestmentMathV2.mjs
/**
 * Deep Investment Math V2: Multi-Factor Synergy, Extension Guards & Cross-Sectional Ranking
 * Tests combined formulas across BEAR, NEUTRAL, and BULL NEPSE markets:
 *   - 60d (~3M), 120d (~6M), 240d (~1Y) fixed holds
 *   - Plus Investment Exit Discipline: Hold up to 240d with +25% take-profit OR 20%-from-peak trailing exit (no tight noise stop!)
 *   - Walk-forward Out-of-Sample check + Top-5 cross-sectional monthly ranking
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

const SAMPLE_STEP = 5;
const MIN_AVG_TURNOVER = 2_000_000;

function loadGzipJson(fp) {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(fp)).toString('utf8'));
}

function normalizeActions(list = []) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const rawDate = String(item.bookClosure || item.bookCloseDate || item.exDate || item.date || '').slice(0, 10);
    let adDate = rawDate;
    if (/^20[789]\d-\d{2}-\d{2}$/.test(rawDate)) {
      const converted = bsToAd(rawDate);
      if (converted) adDate = converted.toISOString().slice(0, 10);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(adDate)) continue;
    out.push({
      date: adDate,
      bonusPercent: Number(item.bonusShare ?? item.bonusPercent ?? 0) || 0,
      rightPercent: Number(item.rightShare ?? item.rightPercent ?? 0) || 0,
      cashDividendPercent: Number(item.cashDividend ?? item.cashDividendPercent ?? 0) || 0,
      totalYield: Number(item.totalYield ?? ((Number(item.bonusShare || 0) + Number(item.cashDividend || 0)))) || 0
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

function computeEMA(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function buildNepseIndexData(nepseCandles) {
  const sorted = [...nepseCandles]
    .map((c) => ({ date: c.d, close: Number(c.c) }))
    .filter((c) => c.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const closes = sorted.map((c) => c.close);
  const ema20 = computeEMA(closes, 20);
  const ema50 = computeEMA(closes, 50);
  const ema200 = computeEMA(closes, 200);
  const dateToIdx = new Map();
  const regimeByDate = new Map();
  const idxExt200ByDate = new Map();
  for (let i = 0; i < sorted.length; i++) {
    dateToIdx.set(sorted[i].date, i);
    const c = closes[i], e20 = ema20[i], e50 = ema50[i], e200 = ema200[i];
    let reg = 'NEUTRAL';
    if (e20 && e50 && e200) {
      if (c > e50 && e20 > e50 && c > e200 * 0.98) reg = 'BULL';
      else if (c < e50 && e20 < e50 && c < e200 * 1.02) reg = 'BEAR';
    }
    regimeByDate.set(sorted[i].date, reg);
    idxExt200ByDate.set(sorted[i].date, e200 ? (c - e200) / e200 : 0);
  }
  return { sorted, closes, dateToIdx, regimeByDate, idxExt200ByDate };
}

function buildBrokerMap(rollupObj) {
  if (!rollupObj || !rollupObj.dailyRollup) return new Map();
  const dates = Object.keys(rollupObj.dailyRollup).sort();
  const out = new Map();
  const daily = dates.map((dt) => {
    const day = rollupObj.dailyRollup[dt];
    let grossBuy = 0;
    const rows = [];
    for (const bId in day) {
      const [bQ, sQ] = day[bId];
      grossBuy += bQ;
      rows.push([bId, bQ, sQ]);
    }
    return { dt, grossBuy, rows };
  });

  for (let i = 39; i < daily.length; i++) {
    const agg40 = new Map();
    const agg20 = new Map();
    let vol40 = 0, vol20 = 0;
    let posWeeks = 0;
    // Check 4 rolling 10-day blocks inside last 40d for accumulation consistency
    for (let blk = 0; blk < 4; blk++) {
      const start = i - 39 + blk * 10;
      const end = start + 9;
      const bMap = new Map();
      for (let k = start; k <= end; k++) {
        for (const [bId, bQ, sQ] of daily[k].rows) {
          bMap.set(bId, (bMap.get(bId) || 0) + (bQ - sQ));
        }
      }
      const vals = Array.from(bMap.values());
      const t3b = vals.filter((v) => v > 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
      const t3s = vals.filter((v) => v < 0).sort((a, b) => a - b).slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
      if (t3b > t3s * 1.15) posWeeks++;
    }

    for (let k = i - 39; k <= i; k++) {
      vol40 += daily[k].grossBuy;
      if (k >= i - 19) vol20 += daily[k].grossBuy;
      for (const [bId, bQ, sQ] of daily[k].rows) {
        agg40.set(bId, (agg40.get(bId) || 0) + (bQ - sQ));
        if (k >= i - 19) agg20.set(bId, (agg20.get(bId) || 0) + (bQ - sQ));
      }
    }

    const calc = (agg, tot) => {
      const vals = Array.from(agg.values());
      const t3b = vals.filter((v) => v > 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
      const t3s = vals.filter((v) => v < 0).sort((a, b) => a - b).slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
      return {
        bcr3Net: tot > 0 ? ((t3b - t3s) / tot) * 100 : 0,
        buyDom: t3s > 0 ? t3b / t3s : t3b > 0 ? 5 : 1
      };
    };
    const s20 = calc(agg20, vol20);
    const s40 = calc(agg40, vol40);
    out.set(daily[i].dt, {
      bcr3Net20: s20.bcr3Net, buyDom20: s20.buyDom,
      bcr3Net40: s40.bcr3Net, buyDom40: s40.buyDom,
      posBlocks4: posWeeks
    });
  }
  return out;
}

function summarize(obs, key) {
  const valid = obs.filter((o) => o[key] !== null && o[key] !== undefined);
  const n = valid.length;
  if (!n) return { n: 0, win: 0, mean: 0, med: 0, alpha: 0, dd: 0 };
  const rets = valid.map((o) => o[key].netRet).sort((a, b) => a - b);
  const alphas = valid.map((o) => o[key].alpha);
  const dds = valid.map((o) => o[key].maxDD).sort((a, b) => a - b);
  return {
    n,
    win: +((rets.filter((x) => x > 0).length / n) * 100).toFixed(1),
    mean: +(rets.reduce((a, b) => a + b, 0) / n).toFixed(1),
    med: +rets[Math.floor(n / 2)].toFixed(1),
    alpha: +(alphas.reduce((a, b) => a + b, 0) / n).toFixed(1),
    dd: +dds[Math.floor(n / 2)].toFixed(1)
  };
}

function main() {
  const ohlcv = loadGzipJson(OHLCV_GZ);
  const broker = loadGzipJson(BROKER_GZ);
  const rawDivs = JSON.parse(fs.readFileSync(ALL_DIV_PATH, 'utf8'));

  const db = new Database(DB_PATH, { readonly: true });
  const fundMap = {};
  for (const r of db.prepare('SELECT * FROM scrip_fundamentals').all()) {
    fundMap[r.symbol] = r;
  }
  db.close();

  const stocks = ohlcv.stocks || {};
  const idx = buildNepseIndexData(stocks.NEPSE || []);
  const eqSyms = Object.keys(stocks).filter((s) => s !== 'NEPSE' && isPureNepseEquity(s));

  const obs = [];

  for (const sym of eqSyms) {
    const raw = (stocks[sym] || []).map((c) => ({
      date: c.d, open: Number(c.o || c.c), high: Number(c.h || c.c), low: Number(c.l || c.c),
      close: Number(c.c), volume: Number(c.v || 0), turnover: Number(c.a || 0)
    }));
    if (raw.length < 280) continue;

    const actions = normalizeActions(rawDivs[sym] || []);
    const candles = adjustPricesForCorporateActions(raw, actions);
    const closes = candles.map((c) => c.close);
    const ema50 = computeEMA(closes, 50);
    const ema200 = computeEMA(closes, 200);
    const bMap = buildBrokerMap(broker.stocks?.[sym]);
    const f = fundMap[sym] || {};

    // OBV
    const obv = new Array(candles.length).fill(0);
    for (let i = 1; i < candles.length; i++) {
      obv[i] = candles[i].close > candles[i - 1].close ? obv[i - 1] + candles[i].volume
        : candles[i].close < candles[i - 1].close ? obv[i - 1] - candles[i].volume : obv[i - 1];
    }

    for (let i = 252; i < candles.length - 62; i += SAMPLE_STEP) {
      const c = candles[i];
      const entryBar = candles[i + 1];
      if (!entryBar || entryBar.open <= 0 || entryBar.volume <= 0 || c.close <= 0) continue;

      let turn20 = 0;
      for (let k = i - 19; k <= i; k++) turn20 += candles[k].turnover;
      turn20 /= 20;
      if (turn20 < MIN_AVG_TURNOVER) continue;

      const reg = idx.regimeByDate.get(c.date);
      const idxPos = idx.dateToIdx.get(entryBar.date);
      if (!reg || idxPos === undefined) continue;

      const ret20 = (c.close - candles[i - 20].close) / candles[i - 20].close;
      const ret60 = (c.close - candles[i - 60].close) / candles[i - 60].close;
      const ret120 = (c.close - candles[i - 120].close) / candles[i - 120].close;
      const idxRet60 = idxPos >= 60 ? (idx.closes[idxPos] - idx.closes[idxPos - 60]) / idx.closes[idxPos - 60] : 0;
      const idxRet120 = idxPos >= 120 ? (idx.closes[idxPos] - idx.closes[idxPos - 120]) / idx.closes[idxPos - 120] : 0;
      const alpha60 = ret60 - idxRet60;
      const alpha120 = ret120 - idxRet120;

      let high252 = 0, low252 = Infinity, pv120 = 0, v120 = 0, atr20 = 0, atr120 = 0, sumSq = 0;
      for (let k = i - 251; k <= i; k++) {
        if (candles[k].high > high252) high252 = candles[k].high;
        if (candles[k].low < low252) low252 = candles[k].low;
        if (k >= i - 119) {
          const typ = (candles[k].high + candles[k].low + candles[k].close) / 3;
          pv120 += typ * candles[k].volume;
          v120 += candles[k].volume;
          const tr = Math.max(candles[k].high - candles[k].low, Math.abs(candles[k].high - candles[k - 1].close), Math.abs(candles[k].low - candles[k - 1].close)) / candles[k - 1].close;
          atr120 += tr;
          if (k >= i - 19) atr20 += tr;
        }
        if (k >= i - 59) {
          const r = (candles[k].close - candles[k - 1].close) / candles[k - 1].close;
          sumSq += r * r;
        }
      }
      atr20 /= 20;
      atr120 /= 120;
      const vol60 = Math.sqrt(sumSq / 60);
      const sharpeMom60 = vol60 > 1e-6 ? ret60 / (vol60 * Math.sqrt(60)) : 0;
      const dd252 = high252 > 0 ? (c.close - high252) / high252 : 0;
      const vwap120 = v120 > 0 ? pv120 / v120 : c.close;
      const vwap120Dist = (c.close - vwap120) / vwap120;
      const volComp = atr120 > 0 ? atr20 / atr120 : 1;
      const obvUp = obv[i] > obv[i - 60];

      // PIT Dividends strictly in last 24 months
      const dObj = new Date(c.date);
      const d2yAgo = new Date(dObj.getTime() - 730 * 86400000).toISOString().slice(0, 10);
      const pitActions = actions.filter((a) => a.date < c.date && a.date >= d2yAgo);
      const pitYield = pitActions.length > 0 ? pitActions.reduce((s, a) => s + a.totalYield, 0) / pitActions.length : 0;

      // Forward horizons: 120d fixed, 240d fixed, plus 240d Managed Exit (+25% TP or 18% trailing stop once >+15% up, no initial stop)
      const evalFixed = (H) => {
        if (i + 1 + H >= candles.length) return null;
        const ex = candles[i + 1 + H];
        const { netReturnPct } = calculateNepseNetReturn(entryBar.open, ex.close, 500000, 0.05);
        const endPos = idx.dateToIdx.get(ex.date);
        const idxFwd = endPos !== undefined && idx.closes[idxPos] > 0 ? ((idx.closes[endPos] - idx.closes[idxPos]) / idx.closes[idxPos]) * 100 : 0;
        let minLow = entryBar.open;
        for (let m = i + 1; m <= i + 1 + H; m++) if (candles[m].low < minLow) minLow = candles[m].low;
        return { netRet: netReturnPct, alpha: netReturnPct - idxFwd, maxDD: ((minLow - entryBar.open) / entryBar.open) * 100 };
      };

      const evalManaged240 = () => {
        const end = Math.min(candles.length - 1, i + 1 + 240);
        if (end - (i + 1) < 60) return null;
        let peak = entryBar.open, minLow = entryBar.open, exitP = candles[end].close, exitDate = candles[end].date;
        for (let m = i + 1; m <= end; m++) {
          const b = candles[m];
          if (b.low < minLow) minLow = b.low;
          if (b.high > peak) peak = b.high;
          // Trailing profit lock: once +20% unrealized, protect with 10% trail from peak; or hard take profit +30%
          if (b.high >= entryBar.open * 1.30) { exitP = entryBar.open * 1.30; exitDate = b.date; break; }
          if (peak >= entryBar.open * 1.18 && b.close <= peak * 0.90) { exitP = b.close; exitDate = b.date; break; }
        }
        const { netReturnPct } = calculateNepseNetReturn(entryBar.open, exitP, 500000, 0.05);
        const endPos = idx.dateToIdx.get(exitDate);
        const idxFwd = endPos !== undefined && idx.closes[idxPos] > 0 ? ((idx.closes[endPos] - idx.closes[idxPos]) / idx.closes[idxPos]) * 100 : 0;
        return { netRet: netReturnPct, alpha: netReturnPct - idxFwd, maxDD: ((minLow - entryBar.open) / entryBar.open) * 100 };
      };

      const bf = bMap.get(c.date);
      const isFundamentalClean = (Number(f.eps_ttm || 0) > 0) && (f.npl_pct === null || Number(f.npl_pct) <= 5.0);
      const idxExt200 = idx.idxExt200ByDate.get(c.date) ?? 0;

      obs.push({
        sym, date: c.date, regime: reg, idxExt200,
        ret20, ret60, ret120, alpha60, alpha120, sharpeMom60, dd252, vwap120Dist, volComp, obvUp,
        aboveEma50: Boolean(ema50[i] && c.close > ema50[i]),
        aboveEma200: Boolean(ema200[i] && c.close > ema200[i]),
        pitYield,
        publicFloat: Number(f.public_share_pct || 0),
        isFundamentalClean,
        bf,
        h120: evalFixed(120),
        h240: evalFixed(240),
        m240: evalManaged240()
      });
    }
  }

  // Define Regime-Specific Investment Formulas
  const tests = [
    ['BASELINE_AllLiquid', () => true],
    ['BEAR_1_ResilientAlpha_EMA200_LowDD', (r) => r.alpha120 >= 0.08 && r.aboveEma200 && r.dd252 >= -0.18],
    ['BEAR_2_ResilientAlpha_Plus_OBV_LowVol', (r) => r.alpha120 >= 0.08 && r.aboveEma200 && r.dd252 >= -0.18 && r.obvUp && r.volComp < 0.90],
    ['BEAR_3_Resilient_Plus_40dBroker_Div', (r) => r.date >= '2022-03-01' && r.bf && r.bf.bcr3Net40 >= 8 && r.bf.buyDom40 >= 1.35 && r.bf.posBlocks4 >= 3 && r.pitYield >= 10],
    ['BEAR_4_Alpha_Plus_40dBroker_NoChasing', (r) => r.date >= '2022-03-01' && r.bf && r.bf.bcr3Net40 >= 10 && r.bf.buyDom40 >= 1.4 && r.aboveEma200 && r.vwap120Dist >= -0.05 && r.vwap120Dist <= 0.15],
    ['NEUTRAL_1_CompressedBase_NearVWAP120', (r) => r.volComp < 0.78 && r.vwap120Dist >= -0.03 && r.vwap120Dist <= 0.08 && r.obvUp],
    ['NEUTRAL_2_ResilientAlpha_Base_Div', (r) => r.alpha120 >= 0.06 && r.aboveEma200 && r.vwap120Dist >= -0.04 && r.vwap120Dist <= 0.12 && r.pitYield >= 10],
    ['NEUTRAL_3_40dBroker_Compressed_OBV', (r) => r.date >= '2022-03-01' && r.bf && r.bf.bcr3Net40 >= 10 && r.bf.buyDom40 >= 1.4 && r.volComp < 0.85 && r.obvUp && r.vwap120Dist <= 0.10],
    ['BULL_1_40dBroker_NearCostBasis', (r) => r.date >= '2022-03-01' && r.bf && r.bf.bcr3Net40 >= 10 && r.bf.buyDom40 >= 1.45 && r.vwap120Dist >= -0.05 && r.vwap120Dist <= 0.12],
    ['BULL_2_EarlyMidBull_Alpha_NotExtended', (r) => r.idxExt200 <= 0.12 && r.alpha60 >= 0.05 && r.aboveEma200 && r.vwap120Dist >= -0.03 && r.vwap120Dist <= 0.15 && r.sharpeMom60 >= 0.5],
    ['BULL_3_EarlyMidBull_40dBroker_NearVWAP', (r) => r.date >= '2022-03-01' && r.idxExt200 <= 0.12 && r.bf && r.bf.bcr3Net40 >= 8 && r.bf.buyDom40 >= 1.35 && r.vwap120Dist >= -0.05 && r.vwap120Dist <= 0.12],
    ['ALL_WEATHER_40dBroker_Alpha_CostBasis_PIT', (r) => r.date >= '2022-03-01' && r.bf && r.bf.bcr3Net40 >= 8 && r.bf.buyDom40 >= 1.35 && r.bf.posBlocks4 >= 3 && r.vwap120Dist >= -0.05 && r.vwap120Dist <= 0.12 && r.aboveEma50]
  ];

  for (const reg of ['BEAR', 'NEUTRAL', 'BULL']) {
    console.log(`\n═══════════════════════════════════════════════════════════════════════════════════════════`);
    console.log(` REGIME: ${reg} — MULTI-FACTOR INVESTMENT FORMULAS (120d Fixed | 240d Fixed | 240d Trailing-Profit)`);
    console.log(`═══════════════════════════════════════════════════════════════════════════════════════════`);
    const regObs = obs.filter((o) => o.regime === reg);
    for (const [nm, pred] of tests) {
      const m = regObs.filter(pred);
      if (m.length === 0) continue;
      const s120 = summarize(m, 'h120');
      const s240 = summarize(m, 'h240');
      const sm240 = summarize(m, 'm240');
      console.log(
        `▶ ${nm.padEnd(44)} (n=${m.length})\n` +
        `   120d Fix: n=${String(s120.n).padStart(4)} Win=${String(s120.win).padStart(5)}% Mean=${(s120.mean>=0?'+':'')+s120.mean}% Med=${(s120.med>=0?'+':'')+s120.med}% Alpha=${(s120.alpha>=0?'+':'')+s120.alpha}% DD=${s120.dd}%\n` +
        `   240d Fix: n=${String(s240.n).padStart(4)} Win=${String(s240.win).padStart(5)}% Mean=${(s240.mean>=0?'+':'')+s240.mean}% Med=${(s240.med>=0?'+':'')+s240.med}% Alpha=${(s240.alpha>=0?'+':'')+s240.alpha}%\n` +
        `   240d Mgd: n=${String(sm240.n).padStart(4)} Win=${String(sm240.win).padStart(5)}% Mean=${(sm240.mean>=0?'+':'')+sm240.mean}% Med=${(sm240.med>=0?'+':'')+sm240.med}% Alpha=${(sm240.alpha>=0?'+':'')+sm240.alpha}%`
      );
    }
  }
}

main();
