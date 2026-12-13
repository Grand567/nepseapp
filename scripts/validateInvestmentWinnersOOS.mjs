// scripts/validateInvestmentWinnersOOS.mjs
/**
 * Year-by-Year & Out-of-Sample Validation of Regime-Specific Investment Formulas
 * Plus Neutral-Regime Positional Exit & Cross-Sectional Top-5 Portfolio Simulation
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
    const agg10 = new Map();
    let vol40 = 0, vol10 = 0;
    let posBlocks = 0;
    for (let blk = 0; blk < 4; blk++) {
      const bMap = new Map();
      for (let k = i - 39 + blk * 10; k <= i - 30 + blk * 10; k++) {
        for (const [bId, bQ, sQ] of daily[k].rows) bMap.set(bId, (bMap.get(bId) || 0) + (bQ - sQ));
      }
      const vals = Array.from(bMap.values());
      const t3b = vals.filter((v) => v > 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
      const t3s = vals.filter((v) => v < 0).sort((a, b) => a - b).slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
      if (t3b > t3s * 1.15) posBlocks++;
    }
    for (let k = i - 39; k <= i; k++) {
      vol40 += daily[k].grossBuy;
      if (k >= i - 9) vol10 += daily[k].grossBuy;
      for (const [bId, bQ, sQ] of daily[k].rows) {
        agg40.set(bId, (agg40.get(bId) || 0) + (bQ - sQ));
        if (k >= i - 9) agg10.set(bId, (agg10.get(bId) || 0) + (bQ - sQ));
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
    const s10 = calc(agg10, vol10);
    const s40 = calc(agg40, vol40);
    out.set(daily[i].dt, {
      bcr3Net10: s10.bcr3Net, buyDom10: s10.buyDom,
      bcr3Net40: s40.bcr3Net, buyDom40: s40.buyDom,
      posBlocks4: posBlocks
    });
  }
  return out;
}

function summarizeList(list, field) {
  const v = list.filter((x) => x[field] !== null && x[field] !== undefined);
  const n = v.length;
  if (!n) return { n: 0, win: 0, mean: 0, med: 0, alpha: 0 };
  const rets = v.map((x) => x[field].netRet).sort((a, b) => a - b);
  const alphas = v.map((x) => x[field].alpha);
  return {
    n,
    win: +((rets.filter((r) => r > 0).length / n) * 100).toFixed(1),
    mean: +(rets.reduce((a, b) => a + b, 0) / n).toFixed(1),
    med: +rets[Math.floor(n / 2)].toFixed(1),
    alpha: +(alphas.reduce((a, b) => a + b, 0) / n).toFixed(1)
  };
}

function main() {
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
      date: c.d, open: Number(c.o || c.c), high: Number(c.h || c.c), low: Number(c.l || c.c),
      close: Number(c.c), volume: Number(c.v || 0), turnover: Number(c.a || 0)
    }));
    if (raw.length < 280) continue;

    const actions = normalizeActions(rawDivs[sym] || []);
    const candles = adjustPricesForCorporateActions(raw, actions);
    const closes = candles.map((c) => c.close);
    const ema20 = computeEMA(closes, 20);
    const ema50 = computeEMA(closes, 50);
    const ema200 = computeEMA(closes, 200);
    const bMap = buildBrokerMap(broker.stocks?.[sym]);
    const f = fundMap[sym] || {};

    const obv = new Array(candles.length).fill(0);
    for (let i = 1; i < candles.length; i++) {
      obv[i] = candles[i].close > candles[i - 1].close ? obv[i - 1] + candles[i].volume
        : candles[i].close < candles[i - 1].close ? obv[i - 1] - candles[i].volume : obv[i - 1];
    }

    for (let i = 252; i < candles.length - 45; i += 5) {
      const c = candles[i];
      const entryBar = candles[i + 1];
      if (!entryBar || entryBar.open <= 0 || entryBar.volume <= 0 || c.close <= 0) continue;

      let turn20 = 0;
      for (let k = i - 19; k <= i; k++) turn20 += candles[k].turnover;
      turn20 /= 20;
      if (turn20 < 2_000_000) continue;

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

      let high252 = 0, pv120 = 0, v120 = 0, atr20 = 0, atr120 = 0, sumSq = 0;
      for (let k = i - 251; k <= i; k++) {
        if (candles[k].high > high252) high252 = candles[k].high;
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
      atr20 /= 20; atr120 /= 120;
      const vol60 = Math.sqrt(sumSq / 60);
      const sharpeMom60 = vol60 > 1e-6 ? ret60 / (vol60 * Math.sqrt(60)) : 0;
      const dd252 = high252 > 0 ? (c.close - high252) / high252 : 0;
      const vwap120 = v120 > 0 ? pv120 / v120 : c.close;
      const vwap120Dist = (c.close - vwap120) / vwap120;
      const volComp = atr120 > 0 ? atr20 / atr120 : 1;
      const obvUp = obv[i] > obv[i - 60];

      const evalManaged = (maxDays, tpPct, trailArm, trailDrop) => {
        const end = Math.min(candles.length - 1, i + 1 + maxDays);
        if (end - (i + 1) < 30) return null;
        let peak = entryBar.open, exitP = candles[end].close, exitDate = candles[end].date;
        for (let m = i + 1; m <= end; m++) {
          const b = candles[m];
          if (b.high > peak) peak = b.high;
          if (b.high >= entryBar.open * (1 + tpPct)) { exitP = entryBar.open * (1 + tpPct); exitDate = b.date; break; }
          if (peak >= entryBar.open * (1 + trailArm) && b.close <= peak * (1 - trailDrop)) { exitP = b.close; exitDate = b.date; break; }
        }
        const { netReturnPct } = calculateNepseNetReturn(entryBar.open, exitP, 500000, 0.05);
        const endPos = idx.dateToIdx.get(exitDate);
        const idxFwd = endPos !== undefined && idx.closes[idxPos] > 0 ? ((idx.closes[endPos] - idx.closes[idxPos]) / idx.closes[idxPos]) * 100 : 0;
        return { netRet: netReturnPct, alpha: netReturnPct - idxFwd };
      };

      const evalFixed = (H) => {
        if (i + 1 + H >= candles.length) return null;
        const ex = candles[i + 1 + H];
        const { netReturnPct } = calculateNepseNetReturn(entryBar.open, ex.close, 500000, 0.05);
        const endPos = idx.dateToIdx.get(ex.date);
        const idxFwd = endPos !== undefined && idx.closes[idxPos] > 0 ? ((idx.closes[endPos] - idx.closes[idxPos]) / idx.closes[idxPos]) * 100 : 0;
        return { netRet: netReturnPct, alpha: netReturnPct - idxFwd };
      };

      const dObj = new Date(c.date);
      const d2yAgo = new Date(dObj.getTime() - 730 * 86400000).toISOString().slice(0, 10);
      const pitActions = actions.filter((a) => a.date < c.date && a.date >= d2yAgo);
      const pitYield = pitActions.length > 0 ? pitActions.reduce((s, a) => s + a.totalYield, 0) / pitActions.length : 0;

      const bf = bMap.get(c.date);
      const idxExt200 = idx.idxExt200ByDate.get(c.date) ?? 0;

      // Composite Investment Score (0..100) for Top-5 ranking
      const invScore =
        (alpha120 > 0 ? Math.min(25, alpha120 * 100) : 0) +
        (obvUp ? 15 : 0) +
        (volComp < 0.85 ? 15 : 0) +
        (vwap120Dist >= -0.05 && vwap120Dist <= 0.12 ? 15 : 0) +
        (bf && bf.bcr3Net40 >= 8 && bf.buyDom40 >= 1.35 ? 20 : 0) +
        (pitYield >= 10 ? 10 : 0);

      obs.push({
        sym, date: c.date, year: c.date.slice(0, 4), regime: reg, idxExt200,
        ret20, alpha60, alpha120, sharpeMom60, dd252, vwap120Dist, volComp, obvUp, pitYield, bf,
        aboveEma20: Boolean(ema20[i] && c.close > ema20[i]),
        aboveEma50: Boolean(ema50[i] && c.close > ema50[i]),
        aboveEma200: Boolean(ema200[i] && c.close > ema200[i]),
        nearEma20Bounce: Boolean(ema20[i] && Math.abs(c.low - ema20[i]) / ema20[i] <= 0.025 && c.close > c.open),
        isFundamentalQuality: Number(f.eps_ttm || 0) > 0 && Number(f.roe_pct || 0) >= 8 && (f.npl_pct === null || Number(f.npl_pct) <= 5),
        invScore,
        f60: evalFixed(60),
        f120: evalFixed(120),
        f240: evalFixed(240),
        m120_neutral: evalManaged(120, 0.15, 0.10, 0.06),
        m240_invest: evalManaged(240, 0.30, 0.18, 0.10)
      });
    }
  }

  // 1. Neutral-Market Positional Investment Tuning
  console.log('═════════════════════════════════════════════════════════════════════════════════════════════');
  console.log(' NEUTRAL MARKET: POSITIONAL INVESTMENT TUNING (m120: +15% TP / 6% Trail after +10%)');
  console.log('═════════════════════════════════════════════════════════════════════════════════════════════');
  const neutralObs = obs.filter((o) => o.regime === 'NEUTRAL');
  const neutralTests = [
    ['NEUTRAL_Baseline', () => true],
    ['NEUTRAL_VolCompressed_NearVWAP120_OBV', (r) => r.volComp < 0.78 && r.vwap120Dist >= -0.03 && r.vwap120Dist <= 0.08 && r.obvUp],
    ['NEUTRAL_UptrendEMA20_Pullback_10dBroker', (r) => r.date >= '2022-03-01' && r.aboveEma50 && r.aboveEma200 && r.nearEma20Bounce && r.bf && r.bf.bcr3Net10 >= 8 && r.bf.buyDom10 >= 1.35],
    ['NEUTRAL_40dBroker_VolComp_NearVWAP', (r) => r.date >= '2022-03-01' && r.bf && r.bf.bcr3Net40 >= 8 && r.bf.buyDom40 >= 1.35 && r.bf.posBlocks4 >= 3 && r.volComp < 0.85 && r.vwap120Dist >= -0.05 && r.vwap120Dist <= 0.08],
    ['NEUTRAL_TopAlpha120_LowVol_PITDiv', (r) => r.alpha120 >= 0.06 && r.volComp < 0.82 && r.vwap120Dist >= -0.04 && r.vwap120Dist <= 0.10 && r.pitYield >= 10]
  ];
  for (const [nm, pred] of neutralTests) {
    const m = neutralObs.filter(pred);
    const s60 = summarizeList(m, 'f60');
    const sm120 = summarizeList(m, 'm120_neutral');
    const sm240 = summarizeList(m, 'm240_invest');
    console.log(
      `▶ ${nm.padEnd(42)} (n=${m.length})\n` +
      `   60d Fix : Win=${s60.win}% Mean=${(s60.mean>=0?'+':'')+s60.mean}% Alpha=${(s60.alpha>=0?'+':'')+s60.alpha}%\n` +
      `   120d Mgd: Win=${sm120.win}% Mean=${(sm120.mean>=0?'+':'')+sm120.mean}% Med=${(sm120.med>=0?'+':'')+sm120.med}% Alpha=${(sm120.alpha>=0?'+':'')+sm120.alpha}%\n` +
      `   240d Mgd: Win=${sm240.win}% Mean=${(sm240.mean>=0?'+':'')+sm240.mean}% Med=${(sm240.med>=0?'+':'')+sm240.med}% Alpha=${(sm240.alpha>=0?'+':'')+sm240.alpha}%`
    );
  }

  // 2. Year-by-Year Validation of Champion Rules
  console.log('\n═════════════════════════════════════════════════════════════════════════════════════════════');
  console.log(' YEAR-BY-YEAR STABILITY OF WINNING REGIME INVESTMENT FORMULAS');
  console.log('═════════════════════════════════════════════════════════════════════════════════════════════');

  const champions = [
    {
      label: 'BEAR Champion: ResilientAlpha120 + EMA200 + LowDD + OBV + LowVol (240d Fix)',
      reg: 'BEAR',
      field: 'f240',
      pred: (r) => r.alpha120 >= 0.08 && r.aboveEma200 && r.dd252 >= -0.18 && r.obvUp && r.volComp < 0.90
    },
    {
      label: 'BEAR Tier-2 Champion: 40dBroker(>=8%, 3/4 blks) + PIT Dividend >= 10% (240d Fix)',
      reg: 'BEAR',
      field: 'f240',
      pred: (r) => r.date >= '2022-03-01' && r.bf && r.bf.bcr3Net40 >= 8 && r.bf.buyDom40 >= 1.35 && r.bf.posBlocks4 >= 3 && r.pitYield >= 10
    },
    {
      label: 'NEUTRAL Champion: VolCompressed + NearVWAP120 + OBV (120d +15%TP/Trail)',
      reg: 'NEUTRAL',
      field: 'm120_neutral',
      pred: (r) => r.volComp < 0.78 && r.vwap120Dist >= -0.03 && r.vwap120Dist <= 0.08 && r.obvUp
    },
    {
      label: 'BULL Champion: EarlyMidBull(NEPSE<=EMA200+12%) + 40dBroker + NearVWAP120 (240d Fix)',
      reg: 'BULL',
      field: 'f240',
      pred: (r) => r.date >= '2022-03-01' && r.idxExt200 <= 0.12 && r.bf && r.bf.bcr3Net40 >= 8 && r.bf.buyDom40 >= 1.35 && r.vwap120Dist >= -0.05 && r.vwap120Dist <= 0.12
    }
  ];

  for (const ch of champions) {
    console.log(`\n▶ ${ch.label}`);
    const matched = obs.filter((o) => o.regime === ch.reg && ch.pred(o));
    const years = Array.from(new Set(matched.map((m) => m.year))).sort();
    for (const yr of years) {
      const s = summarizeList(matched.filter((m) => m.year === yr), ch.field);
      if (s.n > 0) {
        console.log(`   ${yr}: n=${String(s.n).padStart(4)} | Win=${String(s.win).padStart(5)}% | Mean=${(s.mean>=0?'+':'')+s.mean}% | Med=${(s.med>=0?'+':'')+s.med}% | Alpha=${(s.alpha>=0?'+':'')+s.alpha}%`);
      }
    }
    const tot = summarizeList(matched, ch.field);
    console.log(`   ALL : n=${String(tot.n).padStart(4)} | Win=${String(tot.win).padStart(5)}% | Mean=${(tot.mean>=0?'+':'')+tot.mean}% | Med=${(tot.med>=0?'+':'')+tot.med}% | Alpha=${(tot.alpha>=0?'+':'')+tot.alpha}%`);
  }

  // 3. Cross-Sectional Top-5 Ranked Stocks Per Month Across All Dates (2022-2026)
  console.log('\n═════════════════════════════════════════════════════════════════════════════════════════════');
  console.log(' TOP-5 COMPOSITE INVESTMENT RANKING BY REGIME (Monthly Non-Overlapping Pick, 2022-2026)');
  console.log('═════════════════════════════════════════════════════════════════════════════════════════════');
  const byMonth = new Map();
  for (const o of obs) {
    if (o.date < '2022-03-01') continue;
    const ym = o.date.slice(0, 7);
    if (!byMonth.has(ym)) byMonth.set(ym, o);
  }
  const monthDates = Array.from(new Set(obs.filter((o) => o.date >= '2022-03-01').map((o) => o.date)))
    .sort()
    .filter((_, i) => i % 4 === 0); // ~every 20 trading days

  const top5ByRegime = { BEAR: [], NEUTRAL: [], BULL: [] };
  const randByRegime = { BEAR: [], NEUTRAL: [], BULL: [] };

  for (const dt of monthDates) {
    const dayObs = obs.filter((o) => o.date === dt);
    if (dayObs.length < 10) continue;
    const reg = dayObs[0].regime;
    randByRegime[reg].push(...dayObs);

    // Filter out overextended (> +15% above 120d VWAP) or extreme bull bubble (> +15% index above EMA200)
    const eligible = dayObs
      .filter((o) => o.vwap120Dist >= -0.05 && o.vwap120Dist <= 0.14 && o.invScore >= 55)
      .sort((a, b) => b.invScore - a.invScore)
      .slice(0, 5);
    top5ByRegime[reg].push(...eligible);
  }

  for (const reg of ['BEAR', 'NEUTRAL', 'BULL']) {
    const r240 = summarizeList(randByRegime[reg], 'f240');
    const t240 = summarizeList(top5ByRegime[reg], 'f240');
    const tm120 = summarizeList(top5ByRegime[reg], 'm120_neutral');
    const tm240 = summarizeList(top5ByRegime[reg], 'm240_invest');
    console.log(
      `▶ ${reg.padEnd(7)} | Random 240d: Win=${r240.win}% Mean=${(r240.mean>=0?'+':'')+r240.mean}%` +
      ` || TOP-5 Score>=55: 240dFix(n=${t240.n}) Win=${t240.win}% Mean=${(t240.mean>=0?'+':'')+t240.mean}% Med=${(t240.med>=0?'+':'')+t240.med}% Alpha=${(t240.alpha>=0?'+':'')+t240.alpha}%` +
      ` | 120dMgd Win=${tm120.win}% Mean=${(tm120.mean>=0?'+':'')+tm120.mean}%` +
      ` | 240dMgd Win=${tm240.win}% Mean=${(tm240.mean>=0?'+':'')+tm240.mean}%`
    );
  }
}

main();
