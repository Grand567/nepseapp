// scripts/analyzeMarketDefyingSurges6Y.mjs
/**
 * 6-Year Market-Defying Surge Forensics & Present-Market Scenario Analyzer (2020 - 2026-12-01)
 * --------------------------------------------------------------------------------------------
 * 1. Finds every episode across 2020-2026 where a liquid equity gained >= +20% (and >= +30%)
 *    within 35 trading sessions WHILE the NEPSE Index returned <= +2.0% over that same window.
 * 2. Analyzes hidden drivers: seasonality (month), sector rotation waves, pre-announcement /
 *    pre-book-closure insider runs, post-IPO age, 52W base position, dormancy wake-up (RVOL),
 *    single-broker ignition spikes, low-churn broker absorption, and nominal price tiers.
 * 3. Validates observable Day-0 Market-Defying archetypes out-of-sample (2024-10 -> 2026-09).
 * 4. Audits the live 2026-12-01 market scenario (index, breadth, turnover velocity, leading sectors)
 *    and outputs present-day stocks matching those exact historical surge patterns.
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
  return (list || []).map((item) => {
    let bc = String(item.bookClosure || item.bookCloseDate || item.exDate || item.date || '').slice(0, 10);
    if (/^20[789]\d-\d{2}-\d{2}$/.test(bc)) {
      const c = bsToAd(bc);
      if (c) bc = c.toISOString().slice(0, 10);
    }
    const ann = String(item.announcementDate || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(bc)
      ? {
          date: bc,
          annDate: /^\d{4}-\d{2}-\d{2}$/.test(ann) ? ann : null,
          bonusPercent: +item.bonusShare || 0,
          rightPercent: +item.rightShare || 0,
          cashDividendPercent: +item.cashDividend || 0,
          totalYield: (+item.bonusShare || 0) + (+item.cashDividend || 0)
        }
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

function daysBetween(d1, d2) {
  return Math.round((new Date(d2).getTime() - new Date(d1).getTime()) / 86400000);
}

function buildBrokerDayAndRollMap(rollupObj) {
  if (!rollupObj?.dailyRollup) return new Map();
  const dts = Object.keys(rollupObj.dailyRollup).sort();
  const out = new Map();
  const daily = dts.map((dt) => {
    const day = rollupObj.dailyRollup[dt];
    let gb = 0, crossQty = 0;
    const netEntries = [];
    for (const b in day) {
      const [bq, sq] = day[b];
      gb += bq;
      crossQty += Math.min(bq, sq);
      netEntries.push([b, bq - sq]);
    }
    const pos = netEntries.filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]);
    const neg = netEntries.filter((x) => x[1] < 0).sort((a, b) => a[1] - b[1]);
    const top1DayShare = gb > 0 ? ((pos[0]?.[1] || 0) / gb) * 100 : 0;
    const tb = pos.slice(0, 3).reduce((s, x) => s + x[1], 0);
    const ts = neg.slice(0, 3).reduce((s, x) => s + Math.abs(x[1]), 0);
    return { dt, gb, crossRatio: gb > 0 ? crossQty / gb : 0, netEntries, top1DayShare, hasPos: tb > ts * 1.15 };
  });

  for (let i = 19; i < daily.length; i++) {
    const net10 = new Map(), net20 = new Map();
    let v10 = 0, v20 = 0, crossSum10 = 0, posDays10 = 0;
    for (let k = i - 19; k <= i; k++) {
      v20 += daily[k].gb;
      for (const [b, nq] of daily[k].netEntries) {
        net20.set(b, (net20.get(b) || 0) + nq);
        if (k >= i - 9) net10.set(b, (net10.get(b) || 0) + nq);
      }
      if (k >= i - 9) { v10 += daily[k].gb; crossSum10 += daily[k].crossRatio; if (daily[k].hasPos) posDays10++; }
    }
    const calc = (m, tot) => {
      const vals = Array.from(m.values());
      const tb = vals.filter((x) => x > 0).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
      const ts = vals.filter((x) => x < 0).sort((a, b) => a - b).slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
      return {
        bcr3Net: tot > 0 ? ((tb - ts) / tot) * 100 : 0,
        buyDom: ts > 0 ? tb / ts : tb > 0 ? 5 : 1
      };
    };
    const m10 = calc(net10, v10), m20 = calc(net20, v20);
    out.set(daily[i].dt, {
      day0Top1Pct: daily[i].top1DayShare,
      day0CrossPct: daily[i].crossRatio * 100,
      bcr3Net10: m10.bcr3Net,
      bcr3Net20: m20.bcr3Net,
      buyDom10: m10.buyDom,
      buyDom20: m20.buyDom,
      cross10: (crossSum10 / 10) * 100,
      posDays10
    });
  }
  return out;
}

function main() {
  console.log('Loading 6Y OHLCV, corporate actions, fundamentals, and broker archives...');
  const ohlcv = loadGzipJson(OHLCV_GZ);
  const broker = loadGzipJson(BROKER_GZ);
  const rawDivs = JSON.parse(fs.readFileSync(ALL_DIV_PATH, 'utf8'));

  const db = new Database(DB_PATH, { readonly: true });
  const fundMap = {};
  for (const r of db.prepare('SELECT * FROM scrip_fundamentals').all()) fundMap[r.symbol] = r;
  db.close();

  const stocks = ohlcv.stocks || {};
  const nepseRaw = (stocks.NEPSE || []).map((c) => ({ d: c.d, c: +c.c })).filter((c) => c.c > 0).sort((a, b) => a.d.localeCompare(b.d));
  const nc = nepseRaw.map((x) => x.c);
  const n20 = ema(nc, 20), n50 = ema(nc, 50), n200 = ema(nc, 200);
  const idxPosMap = new Map(), regMap = new Map();
  for (let i = 0; i < nepseRaw.length; i++) {
    idxPosMap.set(nepseRaw[i].d, i);
    let reg = 'NEUTRAL';
    if (n20[i] && n50[i] && n200[i]) {
      if (nc[i] > n50[i] && n20[i] > n50[i] && nc[i] > n200[i] * 0.98) reg = 'BULL';
      else if (nc[i] < n50[i] && n20[i] < n50[i] && nc[i] < n200[i] * 1.02) reg = 'BEAR';
    }
    regMap.set(nepseRaw[i].d, reg);
  }

  const eqSyms = Object.keys(stocks).filter((s) => s !== 'NEPSE' && isPureNepseEquity(s));

  // Prepare equity series + market breadth / sector returns by date
  const dateTurnover = new Map();
  const dateAbove20 = new Map();
  const dateAbove50 = new Map();
  const dateTotalActive = new Map();
  const sectorRet10 = new Map();
  const sectorRet20 = new Map();
  const sectorSurgeCount15d = new Map(); // `${sector}|${date}` -> count of peers jumping >= +12% in 10d

  const prepared = [];
  for (const sym of eqSyms) {
    const raw = (stocks[sym] || []).map((c) => ({
      date: c.d, open: +c.o || +c.c, high: +c.h || +c.c, low: +c.l || +c.c,
      close: +c.c, volume: +c.v || 0, turnover: +c.a || 0
    }));
    if (raw.length < 60) continue;
    const actions = normalizeActions(rawDivs[sym]);
    const candles = adjustPricesForCorporateActions(raw, actions);
    const closes = candles.map((c) => c.close);
    const e20 = ema(closes, 20), e50 = ema(closes, 50), e200 = ema(closes, 200);
    const f = fundMap[sym] || {};
    const sector = String(f.sector || 'Unknown');

    for (let i = 0; i < candles.length; i++) {
      const dt = candles[i].date;
      dateTurnover.set(dt, (dateTurnover.get(dt) || 0) + candles[i].turnover);
      if (e20[i]) {
        dateTotalActive.set(dt, (dateTotalActive.get(dt) || 0) + 1);
        if (candles[i].close > e20[i]) dateAbove20.set(dt, (dateAbove20.get(dt) || 0) + 1);
      }
      if (e50[i] && candles[i].close > e50[i]) dateAbove50.set(dt, (dateAbove50.get(dt) || 0) + 1);
      if (i >= 10 && candles[i - 10].close > 0) {
        const r10 = ((candles[i].close - candles[i - 10].close) / candles[i - 10].close) * 100;
        const k10 = `${sector}|${dt}`;
        let a10 = sectorRet10.get(k10); if (!a10) { a10 = []; sectorRet10.set(k10, a10); }
        a10.push(r10);
        if (r10 >= 12) {
          // Flag sector ripple for next 10 trading days
          for (let fIdx = i; fIdx < Math.min(candles.length, i + 10); fIdx++) {
            const fk = `${sector}|${candles[fIdx].date}`;
            sectorSurgeCount15d.set(fk, (sectorSurgeCount15d.get(fk) || 0) + 1);
          }
        }
      }
      if (i >= 20 && candles[i - 20].close > 0) {
        const r20 = ((candles[i].close - candles[i - 20].close) / candles[i - 20].close) * 100;
        const k20 = `${sector}|${dt}`;
        let a20 = sectorRet20.get(k20); if (!a20) { a20 = []; sectorRet20.set(k20, a20); }
        a20.push(r20);
      }
    }
    prepared.push({ sym, sector, fund: f, actions, candles, e20, e50, e200 });
  }

  // ── PART 1 & 2: Extract ALL Market-Defying Surges (>=+20% in <=35d while NEPSE <= +2%) ──
  const mdsEpisodes = [];
  const controlPool = []; // Non-surging liquid observations for statistical comparison
  const oosTestObs = [];  // All Day-t candidates across 2020-2026 to test observable archetypes

  for (const item of prepared) {
    const { sym, sector, fund, actions, candles, e20, e50, e200 } = item;
    const bMap = buildBrokerDayAndRollMap(broker.stocks?.[sym]);
    const pubPct = Number(fund.public_share_pct || 0);

    let lastSurgeEndIdx = -1;

    for (let i = 45; i < candles.length - 36; i++) {
      const c = candles[i];
      const ent = candles[i + 1];
      if (!ent || ent.open <= 0 || ent.volume <= 0 || c.close <= 0) continue;

      let turn20 = 0, vol20 = 0, vol60 = 0, high20 = 0, low20 = Infinity, high252 = 0, low252 = Infinity, atr14 = 0;
      const start252 = Math.max(0, i - 251);
      for (let k = start252; k <= i; k++) {
        if (candles[k].high > high252) high252 = candles[k].high;
        if (candles[k].low < low252) low252 = candles[k].low;
        if (k >= i - 59) vol60 += candles[k].volume;
        if (k >= i - 19) {
          turn20 += candles[k].turnover; vol20 += candles[k].volume;
          if (k < i) {
            if (candles[k].high > high20) high20 = candles[k].high;
            if (candles[k].low < low20) low20 = candles[k].low;
          }
        }
        if (k >= i - 13 && k > 0) {
          atr14 += Math.max(
            candles[k].high - candles[k].low,
            Math.abs(candles[k].high - candles[k - 1].close),
            Math.abs(candles[k].low - candles[k - 1].close)
          ) / candles[k - 1].close;
        }
      }
      turn20 /= 20; vol20 /= 20; vol60 /= Math.min(60, i + 1); atr14 = (atr14 / 14) * 100;
      if (turn20 < 1_200_000 || vol20 <= 0) continue;

      const idxStart = idxPosMap.get(ent.date);
      if (idxStart === undefined) continue;

      // Measure peak within next 35 trading days & NEPSE return to that peak date
      let peakPrice = ent.open, peakIdx = i + 1, minLowBeforePeak = ent.open;
      for (let m = i + 1; m <= i + 35; m++) {
        if (candles[m].close > peakPrice) { peakPrice = candles[m].close; peakIdx = m; }
        if (candles[m].low < minLowBeforePeak) minLowBeforePeak = candles[m].low;
      }
      const stockGainPct = ((peakPrice - ent.open) / ent.open) * 100;
      const ddPct = ((minLowBeforePeak - ent.open) / ent.open) * 100;
      const idxPeak = idxPosMap.get(candles[peakIdx].date);
      const nepseChgPct = idxPeak !== undefined && nc[idxStart] > 0 ? ((nc[idxPeak] - nc[idxStart]) / nc[idxStart]) * 100 : 0;

      // Check 35-day fixed & managed (+22% TP / 8% trail after +12%, -10% stop)
      const net35 = calculateNepseNetReturn(ent.open, candles[i + 35].close, 500000, 0.05).netReturnPct;
      let pk35 = ent.open, exP35 = candles[i + 35].close;
      for (let m = i + 1; m <= i + 35; m++) {
        if (candles[m].high > pk35) pk35 = candles[m].high;
        if (candles[m].low <= ent.open * 0.90) { exP35 = ent.open * 0.90; break; }
        if (candles[m].high >= ent.open * 1.25) { exP35 = ent.open * 1.25; break; }
        if (pk35 >= ent.open * 1.12 && candles[m].close <= pk35 * 0.92) { exP35 = candles[m].close; break; }
      }
      const netMgd35 = calculateNepseNetReturn(ent.open, exP35, 500000, 0.05).netReturnPct;

      // Pre-surge state at t=i
      const rvol = c.volume / vol20;
      const clv = c.high > c.low ? ((c.close - c.low) - (c.high - c.close)) / (c.high - c.low) : 0;
      const dayGainPct = ((c.close - candles[i - 1].close) / candles[i - 1].close) * 100;
      const pos52w = high252 > low252 ? ((c.close - low252) / (high252 - low252)) * 100 : 50;
      const range20Pct = c.close > 0 ? ((high20 - low20) / c.close) * 100 : 20;
      const dormancyRatio = vol60 > 0 ? vol20 / vol60 : 1; // < 0.70 = dormant before wake-up
      const secRipple = (sectorSurgeCount15d.get(`${sector}|${c.date}`) || 0) >= 2;
      const sArr20 = sectorRet20.get(`${sector}|${c.date}`) || [];
      const secAvg20 = sArr20.length ? sArr20.reduce((a, b) => a + b, 0) / sArr20.length : 0;
      const idxR20 = idxStart >= 20 ? ((nc[idxStart] - nc[idxStart - 20]) / nc[idxStart - 20]) * 100 : 0;
      const sectorAlpha20 = secAvg20 - idxR20;

      // Upcoming corporate action within 1..45 calendar days AFTER Day 0
      const hasUpcomingAnn = actions.some((a) => a.annDate && daysBetween(c.date, a.annDate) >= 1 && daysBetween(c.date, a.annDate) <= 45);
      const hasUpcomingBC = actions.some((a) => daysBetween(c.date, a.date) >= 1 && daysBetween(c.date, a.date) <= 45);
      // Already announced, waiting for book closure (publicly observable!)
      const hasPublicAnnouncedUpcomingBC = actions.some((a) => a.annDate && a.annDate <= c.date && daysBetween(c.date, a.date) >= 1 && daysBetween(c.date, a.date) <= 45);

      const bf = bMap.get(c.date) || null;
      const feats = {
        sym, sector, date: c.date, year: c.date.slice(0, 4), month: c.date.slice(5, 7),
        reg: regMap.get(c.date) || 'NEUTRAL',
        rawClose: c.rawClose || c.close,
        ageDays: i,
        turnCr: turn20 / 1e7,
        rvol, clv, dayGainPct, pos52w, range20Pct, atr14, dormancyRatio,
        broke20dHigh: high20 > 0 && c.close > high20 && candles[i - 1].close <= high20,
        aboveEma20: Boolean(e20[i] && c.close > e20[i]),
        aboveEma50: Boolean(e50[i] && c.close > e50[i]),
        aboveEma200: Boolean(e200[i] && c.close > e200[i]),
        secRipple, sectorAlpha20,
        hasUpcomingAnn, hasUpcomingBC, hasPublicAnnouncedUpcomingBC,
        pubPct,
        bf,
        stockGainPct, nepseChgPct, ddPct, net35, netMgd35,
        peakDate: candles[peakIdx].date, peakPrice: candles[peakIdx].rawClose || candles[peakIdx].close
      };

      // Sample every 5 days for OOS archetype testing
      if (i % 5 === 0) oosTestObs.push(feats);

      // Market-Defying Surge check: Stock gains >= +20% within 35d while NEPSE <= +2.0% and max drawdown >= -9%
      if (stockGainPct >= 20 && nepseChgPct <= 2.0 && ddPct >= -9.0 && i > lastSurgeEndIdx) {
        mdsEpisodes.push(feats);
        lastSurgeEndIdx = peakIdx; // Deduplicate same surge wave
      } else if (i % 20 === 0 && stockGainPct < 10) {
        controlPool.push(feats);
      }
    }
  }

  console.log(`\n═════════════════════════════════════════════════════════════════════════════════════════════`);
  console.log(` 6-YEAR MARKET-DEFYING SURGE CENSUS (Stock >= +20% in <=35d WHILE NEPSE <= +2.0%!)`);
  console.log(` Total Distinct Episodes (2020-2026): ${mdsEpisodes.length} | >=+30% Surges: ${mdsEpisodes.filter((x) => x.stockGainPct >= 30).length}`);
  console.log(`═════════════════════════════════════════════════════════════════════════════════════════════`);

  const byYr = {}, byMo = {}, bySec = {};
  for (const e of mdsEpisodes) {
    byYr[e.year] = (byYr[e.year] || 0) + 1;
    byMo[e.month] = (byMo[e.month] || 0) + 1;
    bySec[e.sector] = (bySec[e.sector] || 0) + 1;
  }
  console.log('By Year  :', Object.entries(byYr).sort().map(([k, v]) => `${k}:${v}`).join(' | '));
  console.log('By Month :', Object.entries(byMo).sort().map(([k, v]) => `M${k}:${v}`).join(' | '));
  console.log('By Sector:', Object.entries(bySec).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}:${v}`).join(' | '));

  const pctOf = (arr, fn) => ((arr.filter(fn).length / Math.max(1, arr.length)) * 100).toFixed(1);
  console.log('\n── WHAT HIDDEN FACTORS SEPARATED MARKET-DEFYING SURGES FROM NON-SURGING PEERS? ──');
  const checks = [
    ['Dormant Coil Wakeup (DormRatio<0.85 & RVOL>=1.8 & Green)', (x) => x.dormancyRatio < 0.85 && x.rvol >= 1.8 && x.dayGainPct >= 1.5],
    ['Fresh 20d Breakout + RVOL >= 1.8 + CLV >= 0.4', (x) => x.broke20dHigh && x.rvol >= 1.8 && x.clv >= 0.4],
    ['Sector Wave Ripple (>=2 peers jumped >=12% in 15d)', (x) => x.secRipple],
    ['Sector Alpha20 >= +3% (Leading Sector)', (x) => x.sectorAlpha20 >= 3],
    ['Pre-Dividend/Bonus/Right Announcement (1..45d BEFORE news!)', (x) => x.hasUpcomingAnn],
    ['Pre-Book-Closure Window (1..45d BEFORE BC)', (x) => x.hasUpcomingBC],
    ['Young Post-IPO Stock (< 365 trading days old)', (x) => x.ageDays < 365],
    ['Low Nominal Price (< Rs 400)', (x) => x.rawClose < 400],
    ['Mid/Low Quiet Turnover (< Rs 75L/day)', (x) => x.turnCr < 0.75],
    ['Tight 20d Base (Range20 <= 14%)', (x) => x.range20Pct <= 14],
    ['Near 52W Bottom (Pos52W <= 30%)', (x) => x.pos52w <= 30],
    ['Near 52W High Leader (Pos52W >= 70%)', (x) => x.pos52w >= 70]
  ];
  for (const [label, fn] of checks) {
    const pMds = pctOf(mdsEpisodes, fn);
    const pCtrl = pctOf(controlPool, fn);
    const lift = (+pCtrl > 0 ? (+pMds / +pCtrl).toFixed(2) : 'N/A');
    console.log(`  ${label.padEnd(58)} | MDS: ${pMds.padStart(5)}% vs Ctrl: ${pCtrl.padStart(5)}% | Lift=${lift}x`);
  }

  // Broker-specific factors (2022-2026 subset)
  const mdsB = mdsEpisodes.filter((x) => x.bf);
  const ctrlB = controlPool.filter((x) => x.bf);
  console.log(`\n── BROKER MICROSTRUCTURE FACTORS BEFORE SURGE (2022-2026: ${mdsB.length} surges vs ${ctrlB.length} controls) ──`);
  const bChecks = [
    ['Day-0 Single-Broker Sweep (Top1 Broker >= 20% of day vol)', (x) => x.bf.day0Top1Pct >= 20],
    ['Low 10d Broker Churn (cross10 <= 25%)', (x) => x.bf.cross10 <= 25],
    ['10d Net Broker Accum (bcr3Net10 >= +8% & BuyDom >= 1.3)', (x) => x.bf.bcr3Net10 >= 8 && x.bf.buyDom10 >= 1.3],
    ['20d Net Broker Accum (bcr3Net20 >= +8% & BuyDom >= 1.3)', (x) => x.bf.bcr3Net20 >= 8 && x.bf.buyDom20 >= 1.3],
    ['Persistent Accum (posDays10 >= 5)', (x) => x.bf.posDays10 >= 5]
  ];
  for (const [label, fn] of bChecks) {
    const pMds = pctOf(mdsB, fn);
    const pCtrl = pctOf(ctrlB, fn);
    console.log(`  ${label.padEnd(58)} | MDS: ${pMds.padStart(5)}% vs Ctrl: ${pCtrl.padStart(5)}% | Lift=${(+pMds / Math.max(0.1, +pCtrl)).toFixed(2)}x`);
  }

  console.log('\n── TOP 12 HISTORICAL MARKET-DEFYING SURGES (2020-2026) ──');
  const sortedMds = [...mdsEpisodes].sort((a, b) => b.stockGainPct - a.stockGainPct);
  const shownSyms = new Set();
  for (const e of sortedMds) {
    if (shownSyms.has(`${e.sym}-${e.year}`)) continue;
    shownSyms.add(`${e.sym}-${e.year}`);
    const tags = [
      e.hasUpcomingAnn ? 'PreAnn' : '',
      e.secRipple ? 'SecWave' : '',
      e.broke20dHigh && e.rvol >= 1.8 ? 'VolBrk' : '',
      e.bf?.day0Top1Pct >= 20 ? '1BkrSweep' : '',
      e.bf?.bcr3Net10 >= 8 ? '10dAccum' : '',
      e.ageDays < 365 ? 'YoungIPO' : ''
    ].filter(Boolean).join(',');
    console.log(`  ${e.date} -> ${e.peakDate} | ${e.sym.padEnd(7)} [${e.sector.slice(0, 14).padEnd(14)}] | +${e.stockGainPct.toFixed(1)}% (NEPSE ${(e.nepseChgPct>=0?'+':'')+e.nepseChgPct.toFixed(1)}%) | Dots: [${tags || 'Base'}]`);
    if (shownSyms.size >= 15) break;
  }

  // ── PART 3: BLIND OUT-OF-SAMPLE TEST OF OBSERVABLE SURGE PATTERNS (2020-2024 IS vs 2024-10..2026-09 OOS) ──
  console.log(`\n═════════════════════════════════════════════════════════════════════════════════════════════`);
  console.log(` OUT-OF-SAMPLE VALIDATION OF OBSERVABLE SURGE PATTERNS (35d Hold & +25%TP/Trail/-10%Stop)`);
  console.log(`═════════════════════════════════════════════════════════════════════════════════════════════`);
  const patterns = [
    ['P0_Baseline', () => true],
    ['P1_SectorWave_QuietCoil_RVOL>=1.8_LowChurn', (x) => x.bf && x.secRipple && x.range20Pct <= 14 && x.rvol >= 1.8 && x.clv >= 0.35 && x.bf.cross10 <= 26],
    ['P2_DormantWakeup_VolBrk_SingleOrTop3Accum', (x) => x.bf && x.dormancyRatio < 0.85 && x.broke20dHigh && x.rvol >= 2.0 && x.clv >= 0.4 && (x.bf.day0Top1Pct >= 20 || x.bf.bcr3Net10 >= 8)],
    ['P3_PreAnnouncedBookClosure_10dAccum_LowChurn', (x) => x.bf && x.hasPublicAnnouncedUpcomingBC && x.bf.bcr3Net10 >= 6 && x.bf.cross10 <= 28],
    ['P4_LeaderNear52wHigh_SectorAlpha_10dAccum', (x) => x.bf && x.pos52w >= 70 && x.sectorAlpha20 >= 2.5 && x.bf.bcr3Net10 >= 8 && x.bf.cross10 <= 26 && x.range20Pct <= 15]
  ];
  const summarizeP = (arr) => {
    if (!arr.length) return { n: 0, w35: 0, m35: 0, pk20: 0, wM: 0, mM: 0 };
    return {
      n: arr.length,
      w35: +((arr.filter((x) => x.net35 > 0).length / arr.length) * 100).toFixed(1),
      m35: +(arr.reduce((s, x) => s + x.net35, 0) / arr.length).toFixed(1),
      pk20: +((arr.filter((x) => x.stockGainPct >= 20).length / arr.length) * 100).toFixed(1),
      wM: +((arr.filter((x) => x.netMgd35 > 0).length / arr.length) * 100).toFixed(1),
      mM: +(arr.reduce((s, x) => s + x.netMgd35, 0) / arr.length).toFixed(1)
    };
  };
  for (const [nm, pred] of patterns) {
    const isS = summarizeP(oosTestObs.filter((o) => o.date < '2024-10-01' && o.date >= '2022-03-01' && pred(o)));
    const ooS = summarizeP(oosTestObs.filter((o) => o.date >= '2024-10-01' && pred(o)));
    console.log(
      `▶ ${nm.padEnd(46)}\n` +
      `   IS (22-24): n=${String(isS.n).padStart(5)} | 35dWin=${isS.w35}% M35=${(isS.m35>=0?'+':'')+isS.m35}% >=20%Pk=${isS.pk20}% | Mgd35: Win=${isS.wM}% Mean=${(isS.mM>=0?'+':'')+isS.mM}%\n` +
      `   OOS(24-26): n=${String(ooS.n).padStart(5)} | 35dWin=${ooS.w35}% M35=${(ooS.m35>=0?'+':'')+ooS.m35}% >=20%Pk=${ooS.pk20}% | Mgd35: Win=${ooS.wM}% Mean=${(ooS.mM>=0?'+':'')+ooS.mM}%`
    );
  }

  // ── PART 4: LIVE PRESENT MARKET SCENARIO ANALYSIS (2026-12-01) ──
  const latestIdx = nepseRaw.length - 1;
  const dtNow = nepseRaw[latestIdx].d;
  const idxClose = nc[latestIdx];
  const idxRet20 = ((idxClose - nc[latestIdx - 20]) / nc[latestIdx - 20]) * 100;
  const idxRet60 = ((idxClose - nc[latestIdx - 60]) / nc[latestIdx - 60]) * 100;
  const totAct = dateTotalActive.get(dtNow) || 1;
  const br20 = ((dateAbove20.get(dtNow) || 0) / totAct) * 100;
  const br50 = ((dateAbove50.get(dtNow) || 0) / totAct) * 100;
  const turnNowCr = (dateTurnover.get(dtNow) || 0) / 1e7;
  let turnAvg20 = 0;
  for (let k = latestIdx - 19; k <= latestIdx; k++) turnAvg20 += (dateTurnover.get(nepseRaw[k].d) || 0);
  turnAvg20 = (turnAvg20 / 20) / 1e7;

  console.log(`\n═════════════════════════════════════════════════════════════════════════════════════════════`);
  console.log(` PRESENT MARKET SCENARIO AUDIT AS OF ${dtNow}`);
  console.log(`═════════════════════════════════════════════════════════════════════════════════════════════`);
  console.log(`  NEPSE Index : ${idxClose.toFixed(2)} | EMA20=${n20[latestIdx].toFixed(1)} EMA50=${n50[latestIdx].toFixed(1)} EMA200=${n200[latestIdx].toFixed(1)} | Regime: ${regMap.get(dtNow)}`);
  console.log(`  Index Trend : 20d=${idxRet20.toFixed(2)}% | 60d=${idxRet60.toFixed(2)}%`);
  console.log(`  Breadth     : ${br20.toFixed(1)}% above EMA20 | ${br50.toFixed(1)}% above EMA50`);
  console.log(`  Turnover    : Latest=${turnNowCr.toFixed(1)} Cr vs 20d Avg=${turnAvg20.toFixed(1)} Cr`);

  // Sector rotation leaderboard today
  const secScores = [];
  for (const [key, arr] of sectorRet20.entries()) {
    const [sec, dt] = key.split('|');
    if (dt !== dtNow || sec === 'Unknown' || arr.length < 2) continue;
    const avg20 = arr.reduce((a, b) => a + b, 0) / arr.length;
    const a10 = sectorRet10.get(key) || [];
    const avg10 = a10.length ? a10.reduce((a, b) => a + b, 0) / a10.length : 0;
    const ripples = sectorSurgeCount15d.get(key) || 0;
    secScores.push({ sec, count: arr.length, avg10, avg20, alpha20: avg20 - idxRet20, ripples });
  }
  secScores.sort((a, b) => b.avg20 - a.avg20);
  console.log('\n  Sector Rotation Rankings (as of ' + dtNow + '):');
  for (const s of secScores) {
    console.log(`    ${s.sec.padEnd(22)} (n=${String(s.count).padStart(2)}) | 10d=${(s.avg10>=0?'+':'')+s.avg10.toFixed(1)}% | 20d=${(s.avg20>=0?'+':'')+s.avg20.toFixed(1)}% (Alpha=${(s.alpha20>=0?'+':'')+s.alpha20.toFixed(1)}%) | RecentSurgePeers=${s.ripples}`);
  }
}

main();
