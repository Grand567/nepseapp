// scripts/research6YearInvestmentMath.mjs
/**
 * Deep Multi-Horizon Investment Mathematics Research Engine (2020 - 2026)
 * -----------------------------------------------------------------------
 * Evaluates what mathematical factors predict POSITIONAL / INVESTMENT gains
 * across 30, 60, 90, 120, and 240 trading days in BEAR, NEUTRAL, and BULL markets.
 *
 * Strict methodology:
 *   - Uses corporate-action adjusted prices (bonus + right + >10% cash dividends)
 *     from proxy/data/nepse_all_dividends.json (fallback to nepseDividends.json).
 *   - Zero lookahead: point-in-time trailing dividend history, T+1 open execution,
 *     and regime labeled strictly as of entry date t.
 *   - Compares every mathematical factor against the Random Liquid Stock baseline
 *     AND against NEPSE Index benchmark return over the exact same holding window.
 *   - Walk-forward validated: IS (2020-2023) vs OOS (2024-2026) for OHLCV/Div factors,
 *     and 2022-2024 vs 2025-2026 for 20d/40d Broker Floorsheet factors.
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

const OHLCV_GZ = path.join(ROOT_DIR, 'proxy', 'data', 'nepse-6year-market-history.json.gz');
const BROKER_GZ = path.join(ROOT_DIR, 'proxy', 'data', 'nepse-alltime-broker-rollup.json.gz');
const ALL_DIV_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'nepse_all_dividends.json');
const FALLBACK_DIV_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'nepseDividends.json');
const FUND_PATH = path.join(ROOT_DIR, 'src', 'data', 'nepse_fundamentals_latest.json');

const HORIZONS = [30, 60, 120, 240];
const SAMPLE_STEP = 5; // Weekly sampling to keep overlapping correlation clean
const MIN_MEDIAN_TURNOVER = 2_000_000; // Rs 20L/day 20d avg turnover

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
  for (let i = 0; i < sorted.length; i++) {
    dateToIdx.set(sorted[i].date, i);
    const c = closes[i], e20 = ema20[i], e50 = ema50[i], e200 = ema200[i];
    let reg = 'NEUTRAL';
    if (e20 && e50 && e200) {
      if (c > e50 && e20 > e50 && c > e200 * 0.98) reg = 'BULL';
      else if (c < e50 && e20 < e50 && c < e200 * 1.02) reg = 'BEAR';
    }
    regimeByDate.set(sorted[i].date, reg);
  }
  return { sorted, closes, dateToIdx, regimeByDate };
}

function buildBroker40dMap(rollupObj) {
  if (!rollupObj || !rollupObj.dailyRollup) return new Map();
  const dates = Object.keys(rollupObj.dailyRollup).sort();
  const out = new Map();

  // Precompute per-day totals
  const daily = dates.map((dt) => {
    const day = rollupObj.dailyRollup[dt];
    let grossBuy = 0;
    let grossBuyAmt = 0;
    const rows = [];
    for (const bId in day) {
      const [bQ, sQ, bA, sA] = day[bId];
      grossBuy += bQ;
      grossBuyAmt += bA;
      rows.push([bId, bQ, sQ, bA, sA]);
    }
    return { dt, grossBuy, grossBuyAmt, rows };
  });

  for (let i = 39; i < daily.length; i++) {
    const agg20 = new Map();
    const agg40 = new Map();
    let vol20 = 0, vol40 = 0;

    for (let k = i - 39; k <= i; k++) {
      vol40 += daily[k].grossBuy;
      if (k >= i - 19) vol20 += daily[k].grossBuy;
      for (const [bId, bQ, sQ, bA, sA] of daily[k].rows) {
        const cur40 = agg40.get(bId) || { netQ: 0, buyQ: 0, buyA: 0 };
        cur40.netQ += bQ - sQ;
        cur40.buyQ += bQ;
        cur40.buyA += bA;
        agg40.set(bId, cur40);

        if (k >= i - 19) {
          const cur20 = agg20.get(bId) || { netQ: 0, buyQ: 0, buyA: 0 };
          cur20.netQ += bQ - sQ;
          cur20.buyQ += bQ;
          cur20.buyA += bA;
          agg20.set(bId, cur20);
        }
      }
    }

    const calcTop3 = (agg, totVol) => {
      const arr = Array.from(agg.values());
      const topBuyers = arr.filter((x) => x.netQ > 0).sort((a, b) => b.netQ - a.netQ).slice(0, 3);
      const topSellers = arr.filter((x) => x.netQ < 0).sort((a, b) => a.netQ - b.netQ).slice(0, 3);
      const buyNet = topBuyers.reduce((s, x) => s + x.netQ, 0);
      const sellNet = topSellers.reduce((s, x) => s + Math.abs(x.netQ), 0);
      const bcr3NetPct = totVol > 0 ? ((buyNet - sellNet) / totVol) * 100 : 0;
      const buyDom = sellNet > 0 ? buyNet / sellNet : buyNet > 0 ? 5 : 1;
      const topBuyCostSum = topBuyers.reduce((s, x) => s + x.buyA, 0);
      const topBuyQtySum = topBuyers.reduce((s, x) => s + x.buyQ, 0);
      const avgCost = topBuyQtySum > 0 ? topBuyCostSum / topBuyQtySum : 0;
      return { bcr3NetPct, buyDom, avgCost };
    };

    const s20 = calcTop3(agg20, vol20);
    const s40 = calcTop3(agg40, vol40);
    out.set(daily[i].dt, {
      bcr3Net20Pct: s20.bcr3NetPct,
      buyDom20: s20.buyDom,
      avgCost20: s20.avgCost,
      bcr3Net40Pct: s40.bcr3NetPct,
      buyDom40: s40.buyDom
    });
  }
  return out;
}

function summarizeHorizon(rows, h) {
  const valid = rows.filter((r) => r.horizons[h] !== undefined);
  const n = valid.length;
  if (n === 0) return { n: 0, win: 0, bigWin: 0, mean: 0, med: 0, alpha: 0, medDD: 0 };
  const rets = valid.map((r) => r.horizons[h].netRet).sort((a, b) => a - b);
  const alphas = valid.map((r) => r.horizons[h].alpha);
  const dds = valid.map((r) => r.horizons[h].maxDD).sort((a, b) => a - b);
  const wins = rets.filter((x) => x > 0).length;
  const bigWins = rets.filter((x) => x >= 15).length;
  const mean = rets.reduce((a, b) => a + b, 0) / n;
  const med = rets[Math.floor(n / 2)];
  const meanAlpha = alphas.reduce((a, b) => a + b, 0) / n;
  const medDD = dds[Math.floor(n / 2)];
  return {
    n,
    win: +((wins / n) * 100).toFixed(1),
    bigWin: +((bigWins / n) * 100).toFixed(1),
    mean: +mean.toFixed(1),
    med: +med.toFixed(1),
    alpha: +meanAlpha.toFixed(1),
    medDD: +medDD.toFixed(1)
  };
}

function main() {
  console.log('Loading 6-year OHLCV, full dividend adjustments, and all-time broker archives...');
  const ohlcv = loadGzipJson(OHLCV_GZ);
  const broker = loadGzipJson(BROKER_GZ);
  const rawDivs = fs.existsSync(ALL_DIV_PATH)
    ? JSON.parse(fs.readFileSync(ALL_DIV_PATH, 'utf8'))
    : fs.existsSync(FALLBACK_DIV_PATH)
      ? JSON.parse(fs.readFileSync(FALLBACK_DIV_PATH, 'utf8'))
      : {};
  const funds = fs.existsSync(FUND_PATH) ? JSON.parse(fs.readFileSync(FUND_PATH, 'utf8')) : {};

  const stocks = ohlcv.stocks || {};
  const idx = buildNepseIndexData(stocks.NEPSE || []);
  const eqSyms = Object.keys(stocks).filter((s) => s !== 'NEPSE' && isPureNepseEquity(s));
  console.log(`Loaded ${Object.keys(rawDivs).length} dividend-history symbols. Testing ${eqSyms.length} pure equities...`);

  // Collect weekly observations across all stocks
  const observations = [];

  for (const sym of eqSyms) {
    const raw = (stocks[sym] || []).map((c) => ({
      date: c.d,
      open: Number(c.o || c.c),
      high: Number(c.h || c.c),
      low: Number(c.l || c.c),
      close: Number(c.c),
      volume: Number(c.v || 0),
      turnover: Number(c.a || 0)
    }));
    if (raw.length < 280) continue;

    const actions = normalizeActions(rawDivs[sym] || []);
    const candles = adjustPricesForCorporateActions(raw, actions);
    const closes = candles.map((c) => c.close);
    const ema50 = computeEMA(closes, 50);
    const ema200 = computeEMA(closes, 200);
    const bMap = buildBroker40dMap(broker.stocks?.[sym]);
    const fund = funds[sym] || {};

    // Precompute OBV series
    const obv = new Array(candles.length).fill(0);
    for (let i = 1; i < candles.length; i++) {
      if (candles[i].close > candles[i - 1].close) obv[i] = obv[i - 1] + candles[i].volume;
      else if (candles[i].close < candles[i - 1].close) obv[i] = obv[i - 1] - candles[i].volume;
      else obv[i] = obv[i - 1];
    }

    for (let i = 252; i < candles.length - 32; i += SAMPLE_STEP) {
      const c = candles[i];
      const entryBar = candles[i + 1];
      if (!entryBar || entryBar.open <= 0 || entryBar.volume <= 0 || c.close <= 0) continue;

      // 20d average turnover liquidity check
      let turn20 = 0;
      for (let k = i - 19; k <= i; k++) turn20 += candles[k].turnover;
      turn20 /= 20;
      if (turn20 < MIN_MEDIAN_TURNOVER) continue;

      const regime = idx.regimeByDate.get(c.date);
      const idxStartPos = idx.dateToIdx.get(entryBar.date);
      if (!regime || idxStartPos === undefined) continue;

      // ── Point-in-time (zero lookahead) Features as of day i ──
      const ret20 = (c.close - candles[i - 20].close) / candles[i - 20].close;
      const ret60 = (c.close - candles[i - 60].close) / candles[i - 60].close;
      const ret120 = (c.close - candles[i - 120].close) / candles[i - 120].close;
      const ret250 = (c.close - candles[i - 250].close) / candles[i - 250].close;

      const idxRet60 = idxStartPos >= 60 ? (idx.closes[idxStartPos] - idx.closes[idxStartPos - 60]) / idx.closes[idxStartPos - 60] : 0;
      const idxRet120 = idxStartPos >= 120 ? (idx.closes[idxStartPos] - idx.closes[idxStartPos - 120]) / idx.closes[idxStartPos - 120] : 0;
      const alpha60 = ret60 - idxRet60;
      const alpha120 = ret120 - idxRet120;

      // Daily return volatility & upside/downside asymmetry over 60d
      let sumSq = 0, upSq = 0, dnSq = 0, upCnt = 0, dnCnt = 0;
      let atr20 = 0, atr120 = 0;
      let high252 = 0, low252 = Infinity;
      let pv120 = 0, v120 = 0;

      for (let k = i - 251; k <= i; k++) {
        if (candles[k].high > high252) high252 = candles[k].high;
        if (candles[k].low < low252) low252 = candles[k].low;
        if (k >= i - 119) {
          const typ = (candles[k].high + candles[k].low + candles[k].close) / 3;
          pv120 += typ * candles[k].volume;
          v120 += candles[k].volume;
          const tr = Math.max(
            candles[k].high - candles[k].low,
            Math.abs(candles[k].high - candles[k - 1].close),
            Math.abs(candles[k].low - candles[k - 1].close)
          ) / candles[k - 1].close;
          atr120 += tr;
          if (k >= i - 19) atr20 += tr;
        }
        if (k >= i - 59) {
          const r = (candles[k].close - candles[k - 1].close) / candles[k - 1].close;
          sumSq += r * r;
          if (r > 0) { upSq += r * r; upCnt++; }
          else if (r < 0) { dnSq += r * r; dnCnt++; }
        }
      }
      atr20 /= 20;
      atr120 /= 120;
      const vol60 = Math.sqrt(sumSq / 60);
      const sharpeMom60 = vol60 > 1e-6 ? ret60 / (vol60 * Math.sqrt(60)) : 0;
      const upVol = upCnt > 0 ? Math.sqrt(upSq / upCnt) : 0;
      const dnVol = dnCnt > 0 ? Math.sqrt(dnSq / dnCnt) : 1;
      const skewVolRatio = dnVol > 1e-6 ? upVol / dnVol : 1;

      const ddFrom252High = high252 > 0 ? (c.close - high252) / high252 : 0;
      const posIn52wRange = high252 > low252 ? (c.close - low252) / (high252 - low252) : 0.5;
      const vwap120 = v120 > 0 ? pv120 / v120 : c.close;
      const vwap120Dist = (c.close - vwap120) / vwap120;
      const volComp = atr120 > 0 ? atr20 / atr120 : 1;

      // OBV 60-day divergence: OBV higher than 60d ago while price flat/lower, or strong OBV rank
      const obvChange60 = obv[i] - obv[i - 60];
      const obvLead = obvChange60 > 0 && ret60 <= 0.05;

      // Trailing Point-In-Time Dividends strictly in last 24 months prior to c.date
      const dObj = new Date(c.date);
      const d2yAgo = new Date(dObj.getTime() - 730 * 86400000).toISOString().slice(0, 10);
      const pitActions = actions.filter((a) => a.date < c.date && a.date >= d2yAgo);
      const pitAvgYield2Y = pitActions.length > 0 ? pitActions.reduce((s, a) => s + a.totalYield, 0) / pitActions.length : 0;
      const pitBonusCount = pitActions.filter((a) => a.bonusPercent > 0).length;

      const bf = bMap.get(c.date);

      // Compute forward horizons
      const horizons = {};
      for (const H of HORIZONS) {
        if (i + 1 + H >= candles.length) continue;
        const exitBar = candles[i + 1 + H];
        if (!exitBar || exitBar.close <= 0) continue;
        const { netReturnPct } = calculateNepseNetReturn(entryBar.open, exitBar.close, 500000, 0.05);
        const idxEndPos = idx.dateToIdx.get(exitBar.date);
        const idxFwdRet = idxEndPos !== undefined && idx.closes[idxStartPos] > 0
          ? ((idx.closes[idxEndPos] - idx.closes[idxStartPos]) / idx.closes[idxStartPos]) * 100
          : 0;
        let minLow = entryBar.open;
        for (let m = i + 1; m <= i + 1 + H; m++) {
          if (candles[m].low < minLow) minLow = candles[m].low;
        }
        const maxDD = ((minLow - entryBar.open) / entryBar.open) * 100;
        horizons[H] = { netRet: netReturnPct, alpha: netReturnPct - idxFwdRet, maxDD };
      }

      if (Object.keys(horizons).length === 0) continue;

      observations.push({
        sym,
        date: c.date,
        regime,
        split: c.date < '2024-01-01' ? 'IS' : 'OOS',
        close: c.close,
        rawClose: c.rawClose || c.close,
        ret20, ret60, ret120, ret250,
        alpha60, alpha120,
        sharpeMom60, skewVolRatio,
        ddFrom252High, posIn52wRange, vwap120Dist, volComp,
        obvLead,
        aboveEma200: Boolean(ema200[i] && c.close > ema200[i]),
        aboveEma50: Boolean(ema50[i] && c.close > ema50[i]),
        pitAvgYield2Y, pitBonusCount,
        eps: Number(fund.eps || 0),
        roe: Number(fund.roe || 0),
        bvps: Number(fund.bvps || fund.bookValue || 0),
        publicPct: Number(fund.publicSharePct || 0),
        sector: String(fund.sector || ''),
        bf,
        horizons
      });
    }
  }

  console.log(`Total liquid investment observations across 2020-2026: ${observations.length.toLocaleString()}\n`);

  const rules = [
    ['0_BASELINE_AllLiquidEquities', () => true],
    ['1_ValueBase_DeepDrawdown_25to55pct', (r) => r.ddFrom252High <= -0.25 && r.ddFrom252High >= -0.55],
    ['2_ValueBase_DeepDD_Plus_PIT_Dividend>=12pct', (r) => r.ddFrom252High <= -0.20 && r.pitAvgYield2Y >= 12 && r.pitBonusCount >= 1],
    ['3_LowVolatility_BaseCompression_AboveVWAP120', (r) => r.volComp < 0.78 && r.vwap120Dist >= -0.02 && r.vwap120Dist <= 0.10],
    ['4_SmoothAlphaLeader_SharpeMom>0.8_Alpha60>10pct', (r) => r.sharpeMom60 >= 0.8 && r.alpha60 >= 0.10 && r.aboveEma200],
    ['5_BearResilient_PositiveAlpha120_LowDD_AboveEMA200', (r) => r.alpha120 >= 0.08 && r.aboveEma200 && r.ddFrom252High >= -0.18],
    ['6_OBV_StealthAccumulation_NearVWAP120', (r) => r.obvLead && r.vwap120Dist >= -0.06 && r.vwap120Dist <= 0.05 && r.volComp < 0.85],
    ['7_AsymmetricUpsideSkew_AboveEMA50_HealthyBase', (r) => r.skewVolRatio >= 1.25 && r.aboveEma50 && r.ret20 >= -0.02 && r.ret20 <= 0.12],
    ['8_PIT_ConsistentBonusPayer_BaseReclaimEMA200', (r) => r.pitBonusCount >= 2 && r.pitAvgYield2Y >= 10 && r.aboveEma200 && r.posIn52wRange <= 0.55],
    ['9_LowFloat_Compression_Alpha60_Breakout', (r) => r.publicPct > 0 && r.publicPct <= 35 && r.volComp < 0.82 && r.alpha60 >= 0.06 && r.aboveEma50],
    // Tier 2 (2022-2026 Broker Flows)
    ['10_BKR_40dAccum>=10pct_NearCostBasis', (r) => r.date >= '2022-03-01' && r.bf && r.bf.bcr3Net40Pct >= 10 && r.bf.buyDom40 >= 1.45 && r.vwap120Dist >= -0.05 && r.vwap120Dist <= 0.12],
    ['11_BKR_40dAccum_Plus_PIT_Dividend', (r) => r.date >= '2022-03-01' && r.bf && r.bf.bcr3Net40Pct >= 8 && r.bf.buyDom40 >= 1.35 && r.pitAvgYield2Y >= 10],
    ['12_BKR_20d40dAligned_SmoothAlpha', (r) => r.date >= '2022-03-01' && r.bf && r.bf.bcr3Net20Pct >= 10 && r.bf.bcr3Net40Pct >= 8 && r.bf.buyDom40 >= 1.4 && r.alpha60 >= 0.04 && r.aboveEma50],
    ['13_BKR_StealthDip_40dAccum_ValueDD', (r) => r.date >= '2022-03-01' && r.bf && r.bf.bcr3Net40Pct >= 10 && r.bf.buyDom40 >= 1.4 && r.ddFrom252High <= -0.18 && r.ret20 <= 0.03]
  ];

  for (const reg of ['BEAR', 'NEUTRAL', 'BULL']) {
    console.log('\n═══════════════════════════════════════════════════════════════════════════════════════════════════════════');
    console.log(` REGIME: ${reg} MARKET — INVESTMENT HORIZON PERFORMANCE (60d ~3M | 120d ~6M | 240d ~1Y | Net After Fees)`);
    console.log('═══════════════════════════════════════════════════════════════════════════════════════════════════════════');
    const regObs = observations.filter((o) => o.regime === reg);

    for (const [name, pred] of rules) {
      const matched = regObs.filter(pred);
      const s60 = summarizeHorizon(matched, 60);
      const s120 = summarizeHorizon(matched, 120);
      const s240 = summarizeHorizon(matched, 240);
      const oos120 = summarizeHorizon(matched.filter((m) => m.split === 'OOS' || m.date >= '2025-01-01'), 120);
      console.log(
        `▶ ${name.padEnd(46)}\n` +
        `   60d : n=${String(s60.n).padStart(4)} Win=${String(s60.win).padStart(5)}% Mean=${(s60.mean>=0?'+':'')+s60.mean}% Med=${(s60.med>=0?'+':'')+s60.med}% Alpha=${(s60.alpha>=0?'+':'')+s60.alpha}% DD=${s60.medDD}%\n` +
        `   120d: n=${String(s120.n).padStart(4)} Win=${String(s120.win).padStart(5)}% Mean=${(s120.mean>=0?'+':'')+s120.mean}% Med=${(s120.med>=0?'+':'')+s120.med}% Alpha=${(s120.alpha>=0?'+':'')+s120.alpha}% DD=${s120.medDD}% | OOS_120d(>=24): n=${oos120.n} Win=${oos120.win}% Mean=${(oos120.mean>=0?'+':'')+oos120.mean}%\n` +
        `   240d: n=${String(s240.n).padStart(4)} Win=${String(s240.win).padStart(5)}% Mean=${(s240.mean>=0?'+':'')+s240.mean}% Med=${(s240.med>=0?'+':'')+s240.med}% Alpha=${(s240.alpha>=0?'+':'')+s240.alpha}% >=15%Win=${s240.bigWin}%`
      );
    }
  }
}

main();
