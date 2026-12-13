// scripts/findRegimeAgnosticWinners.mjs
/**
 * Regime-Independent Winner Forensics & Present-Day Dot Scanner (2022 - 2026-12-01)
 * ----------------------------------------------------------------------------------
 * Searches for stocks that go up REGARDLESS of Bull, Bear, or Neutral market regime by testing:
 *   1. Whale Retention Ratio: Did top-3 buyers from [t-40..t-20] KEEP/ADD shares in [t-19..t]?
 *   2. Index-Red Decoupling Rate: How often did stock close green when NEPSE fell >= -0.4%?
 *   3. Sector Rotation Alpha: Is the stock's sector outperforming NEPSE over last 20 sessions?
 *   4. Low Broker Churn (crossRatio10), Persistent Net Buying (posDays10, bcr3Net40),
 *      Buy Ticket Size (NPR/trade), Quiet Liquidity, Tight Volatility Coil, Dividend Floor.
 *
 * Validates strictly on:
 *   - IS (2022-03..2024-09) vs Blind OOS (2024-10..2026-09)
 *   - Year-by-Year (2022, 2023, 2024, 2025, 2026) & Regime-by-Regime (BEAR, NEUTRAL, BULL)
 *   - Live Present-Day Scan on the latest available session (2026-12-01)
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
  const regMap = new Map(), idxPosMap = new Map(), idxDayRetMap = new Map();
  for (let i = 0; i < sorted.length; i++) {
    idxPosMap.set(sorted[i].d, i);
    const prevC = i > 0 ? closes[i - 1] : closes[i];
    idxDayRetMap.set(sorted[i].d, prevC > 0 ? ((closes[i] - prevC) / prevC) * 100 : 0);
    let reg = 'NEUTRAL';
    if (e20[i] && e50[i] && e200[i]) {
      if (closes[i] > e50[i] && e20[i] > e50[i] && closes[i] > e200[i] * 0.98) reg = 'BULL';
      else if (closes[i] < e50[i] && e20[i] < e50[i] && closes[i] < e200[i] * 1.02) reg = 'BEAR';
    }
    regMap.set(sorted[i].d, reg);
  }
  return { sorted, closes, regMap, idxPosMap, idxDayRetMap };
}

function buildBrokerFeaturesFast(rollupObj) {
  if (!rollupObj?.dailyRollup) return new Map();
  const dts = Object.keys(rollupObj.dailyRollup).sort();
  const out = new Map();

  // Precompute per-day sparse arrays + cross/net stats
  const daily = dts.map((dt) => {
    const day = rollupObj.dailyRollup[dt];
    let gb = 0, gba = 0, bt = 0, crossQty = 0;
    const netEntries = [];
    for (const b in day) {
      const [bq, sq, ba, _sa, trades = 0] = day[b];
      gb += bq; gba += ba; bt += trades;
      crossQty += Math.min(bq, sq);
      netEntries.push([b, bq - sq]);
    }
    const pos = netEntries.filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]);
    const neg = netEntries.filter((x) => x[1] < 0).sort((a, b) => a[1] - b[1]);
    const tb = pos.slice(0, 3).reduce((s, x) => s + x[1], 0);
    const ts = neg.slice(0, 3).reduce((s, x) => s + Math.abs(x[1]), 0);
    return { dt, gb, gba, bt, crossRatio: gb > 0 ? crossQty / gb : 0, netEntries, hasPosEdge: tb > ts * 1.15 };
  });

  // Maintain sliding 10d/20d/40d maps for fast O(N) scan
  for (let i = 39; i < daily.length; i++) {
    // Only compute full feature dict every day near end OR for dates >= 2022-03-01
    const prev20Net = new Map();
    const curr20Net = new Map();
    const net10 = new Map();
    let vol20Prev = 0, vol20Curr = 0, vol10 = 0, amt10 = 0, trades10 = 0, crossSum10 = 0, posDays10 = 0;

    for (let k = i - 39; k <= i; k++) {
      const d = daily[k];
      if (k <= i - 20) {
        vol20Prev += d.gb;
        for (const [b, nq] of d.netEntries) prev20Net.set(b, (prev20Net.get(b) || 0) + nq);
      } else {
        vol20Curr += d.gb;
        for (const [b, nq] of d.netEntries) curr20Net.set(b, (curr20Net.get(b) || 0) + nq);
      }
      if (k >= i - 9) {
        vol10 += d.gb; amt10 += d.gba; trades10 += d.bt; crossSum10 += d.crossRatio;
        if (d.hasPosEdge) posDays10++;
        for (const [b, nq] of d.netEntries) net10.set(b, (net10.get(b) || 0) + nq);
      }
    }

    // 40d combined
    const net40 = new Map(prev20Net);
    for (const [b, nq] of curr20Net) net40.set(b, (net40.get(b) || 0) + nq);
    const vol40 = vol20Prev + vol20Curr;

    const calcMetrics = (m, totVol) => {
      const vals = Array.from(m.values());
      const pos = vals.filter((v) => v > 0).sort((a, b) => b - a);
      const neg = vals.filter((v) => v < 0).sort((a, b) => a - b);
      const tb = pos.slice(0, 3).reduce((a, b) => a + b, 0);
      const ts = neg.slice(0, 3).reduce((a, b) => a + Math.abs(b), 0);
      return {
        bcr3Net: totVol > 0 ? ((tb - ts) / totVol) * 100 : 0,
        top1Share: totVol > 0 ? ((pos[0] || 0) / totVol) * 100 : 0,
        buyDom: ts > 0 ? tb / ts : tb > 0 ? 5 : 1
      };
    };

    const m10 = calcMetrics(net10, vol10);
    const m20 = calcMetrics(curr20Net, vol20Curr);
    const m40 = calcMetrics(net40, vol40);

    // Whale Retention: Take top-3 net buyers in [t-39..t-20]. What % of their accumulated qty did they STILL hold/add in [t-19..t]?
    const priorTop3 = Array.from(prev20Net.entries()).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, 3);
    let priorBought = 0, retainedAfter = 0;
    for (const [bId, q] of priorTop3) {
      priorBought += q;
      retainedAfter += q + (curr20Net.get(bId) || 0);
    }
    const whaleRetentionPct = priorBought > 0 ? Math.max(-50, Math.min(200, (retainedAfter / priorBought) * 100)) : 50;

    out.set(daily[i].dt, {
      bcr3Net10: m10.bcr3Net,
      bcr3Net20: m20.bcr3Net,
      bcr3Net40: m40.bcr3Net,
      top1Share20: m20.top1Share,
      buyDom20: m20.buyDom,
      buyDom40: m40.buyDom,
      cross10: (crossSum10 / 10) * 100,
      posDays10,
      avgBuyTicketNpr: trades10 > 0 ? amt10 / trades10 : 0,
      whaleRetentionPct
    });
  }
  return out;
}

function cohenD(w, l) {
  if (w.length < 15 || l.length < 15) return 0;
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const m1 = mean(w), m2 = mean(l);
  const v1 = w.reduce((s, x) => s + (x - m1) ** 2, 0) / w.length;
  const v2 = l.reduce((s, x) => s + (x - m2) ** 2, 0) / l.length;
  const sd = Math.sqrt((v1 + v2) / 2);
  return sd > 1e-8 ? (m1 - m2) / sd : 0;
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function main() {
  console.log('Loading 6Y OHLCV, corporate actions, fundamentals, and all-time broker archives...');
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

  // Pre-build adjusted candles & sector 20d return map
  const prepared = [];
  const sectorDateRet20 = new Map(); // `${sector}|${date}` -> [rets]

  for (const sym of eqSyms) {
    const raw = (stocks[sym] || []).map((c) => ({
      date: c.d, open: +c.o || +c.c, high: +c.h || +c.c, low: +c.l || +c.c,
      close: +c.c, volume: +c.v || 0, turnover: +c.a || 0
    }));
    if (raw.length < 260) continue;
    const actions = normalizeActions(rawDivs[sym]);
    const candles = adjustPricesForCorporateActions(raw, actions);
    const f = fundMap[sym] || {};
    const sector = String(f.sector || 'Unknown');
    for (let i = 20; i < candles.length; i++) {
      if (candles[i - 20].close > 0) {
        const r20 = (candles[i].close - candles[i - 20].close) / candles[i - 20].close * 100;
        const key = `${sector}|${candles[i].date}`;
        let arr = sectorDateRet20.get(key);
        if (!arr) { arr = []; sectorDateRet20.set(key, arr); }
        arr.push(r20);
      }
    }
    prepared.push({ sym, sector, fund: f, actions, candles });
  }

  const obs = [];
  const liveCandidates = [];
  const latestDate = idx.sorted[idx.sorted.length - 1].d;

  for (const item of prepared) {
    const { sym, sector, fund, actions, candles } = item;
    const closes = candles.map((c) => c.close);
    const e20 = ema(closes, 20), e50 = ema(closes, 50), e200 = ema(closes, 200);
    const bMap = buildBrokerFeaturesFast(broker.stocks?.[sym]);
    const obv = new Array(candles.length).fill(0);
    for (let i = 1; i < candles.length; i++) {
      obv[i] = candles[i].close > candles[i - 1].close ? obv[i - 1] + candles[i].volume
        : candles[i].close < candles[i - 1].close ? obv[i - 1] - candles[i].volume : obv[i - 1];
    }

    // Build indices: sample every 5 days for backtest PLUS always include the very latest bar!
    const indices = [];
    for (let i = 252; i < candles.length - 1; i += 5) indices.push(i);
    if (candles.length - 1 >= 252 && indices[indices.length - 1] !== candles.length - 1) {
      indices.push(candles.length - 1);
    }

    for (const i of indices) {
      const c = candles[i];
      if (c.date < '2022-03-01') continue;
      const bf = bMap.get(c.date);
      const reg = idx.regMap.get(c.date);
      const idxPos = idx.idxPosMap.get(c.date);
      if (!bf || !reg || idxPos === undefined || !e20[i] || !e50[i] || !e200[i]) continue;

      let turn20 = 0, vol20 = 0, upVol = 0, dnVol = 0, pv60 = 0, v60 = 0, high10 = 0, low10 = Infinity;
      let redIdxDays = 0, decoupleGreenDays = 0, hhCount = 0;
      for (let k = i - 59; k <= i; k++) {
        pv60 += ((candles[k].high + candles[k].low + candles[k].close) / 3) * candles[k].volume;
        v60 += candles[k].volume;
        if (k >= i - 19) {
          turn20 += candles[k].turnover; vol20 += candles[k].volume;
          if (candles[k].close >= candles[k - 1].close) upVol += candles[k].volume; else dnVol += candles[k].volume;
          if (candles[k].high > candles[k - 1].high && candles[k].low >= candles[k - 1].low) hhCount++;
          const idxR = idx.idxDayRetMap.get(candles[k].date) ?? 0;
          const stR = candles[k - 1].close > 0 ? ((candles[k].close - candles[k - 1].close) / candles[k - 1].close) * 100 : 0;
          if (idxR <= -0.35) {
            redIdxDays++;
            if (stR >= 0.25) decoupleGreenDays++;
          }
        }
        if (k >= i - 9) {
          if (candles[k].high > high10) high10 = candles[k].high;
          if (candles[k].low < low10) low10 = candles[k].low;
        }
      }
      const turnCr = (turn20 / 20) / 1e7;
      if (turnCr < 0.15) continue;

      const ret20 = ((c.close - candles[i - 20].close) / candles[i - 20].close) * 100;
      const ret60 = ((c.close - candles[i - 60].close) / candles[i - 60].close) * 100;
      const idxRet20 = idxPos >= 20 ? ((idx.closes[idxPos] - idx.closes[idxPos - 20]) / idx.closes[idxPos - 20]) * 100 : 0;
      const idxRet60 = idxPos >= 60 ? ((idx.closes[idxPos] - idx.closes[idxPos - 60]) / idx.closes[idxPos - 60]) * 100 : 0;
      const alpha20 = ret20 - idxRet20;
      const alpha60 = ret60 - idxRet60;

      const secArr = sectorDateRet20.get(`${sector}|${c.date}`) || [];
      const secAvg20 = secArr.length > 0 ? secArr.reduce((a, b) => a + b, 0) / secArr.length : idxRet20;
      const sectorAlpha20 = secAvg20 - idxRet20;

      const vwap60 = v60 > 0 ? pv60 / v60 : c.close;
      const distVwap60 = ((c.close - vwap60) / vwap60) * 100;
      const range10 = ((high10 - low10) / c.close) * 100;
      const upDnVol = dnVol > 0 ? upVol / dnVol : 2;
      const obvLead20 = vol20 > 0 ? ((obv[i] - obv[i - 20]) / vol20) * 100 : 0;
      const decoupleRate = redIdxDays >= 3 ? (decoupleGreenDays / redIdxDays) * 100 : 0;

      const dObj = new Date(c.date);
      const d2yAgo = new Date(dObj.getTime() - 730 * 86400000).toISOString().slice(0, 10);
      const pitActions = actions.filter((a) => a.date < c.date && a.date >= d2yAgo);
      const pitYield = pitActions.length > 0 ? pitActions.reduce((s, a) => s + a.totalYield, 0) / pitActions.length : 0;

      const feats = {
        cross10: bf.cross10,
        turnCr,
        whaleRetentionPct: bf.whaleRetentionPct,
        bcr3Net10: bf.bcr3Net10,
        bcr3Net20: bf.bcr3Net20,
        bcr3Net40: bf.bcr3Net40,
        top1Share20: bf.top1Share20,
        buyDom20: bf.buyDom20,
        buyDom40: bf.buyDom40,
        posDays10: bf.posDays10,
        avgBuyTicketLakh: bf.avgBuyTicketNpr / 1e5,
        decoupleRate,
        sectorAlpha20,
        alpha20,
        alpha60,
        obvLead20,
        upDnVol,
        range10,
        distVwap60,
        hhCount,
        pitYield,
        above200: c.close > e200[i] ? 1 : 0,
        above50: c.close > e50[i] ? 1 : 0,
        nearEma20Bounce: Math.abs(c.low - e20[i]) / e20[i] <= 0.025 && c.close > c.open ? 1 : 0
      };

      // If this is the latest live date (2026-12-01 / 2026-11-30), store for live present scan
      if (c.date >= '2026-11-30' && i === candles.length - 1) {
        liveCandidates.push({ sym, sector, date: c.date, close: c.rawClose || c.close, reg, fund, feats });
      }

      // Evaluate forward 60d/90d outcomes for historical backtest
      if (i + 1 + 60 >= candles.length) continue;
      const ent = candles[i + 1];
      if (!ent || ent.open <= 0 || ent.volume <= 0) continue;

      const ex60 = candles[i + 1 + 60];
      const net60 = calculateNepseNetReturn(ent.open, ex60.close, 500000, 0.05).netReturnPct;
      const idxEnd = idx.idxPosMap.get(ex60.date);
      const idxFwd60 = idxEnd !== undefined && idx.closes[idxPos] > 0 ? ((idx.closes[idxEnd] - idx.closes[idxPos]) / idx.closes[idxPos]) * 100 : 0;

      // Realistic investment profit-lock exit over 120d:
      // Take profit +20% OR trail 7% from peak once +12% reached; hard stop -12% only if broken
      const end120 = Math.min(candles.length - 1, i + 1 + 120);
      let pk = ent.open, minL = ent.open, exInv = candles[end120].close;
      for (let m = i + 1; m <= end120; m++) {
        const b = candles[m];
        if (b.low < minL) minL = b.low;
        if (b.high > pk) pk = b.high;
        if (b.low <= ent.open * 0.88) { exInv = ent.open * 0.88; break; }
        if (b.high >= ent.open * 1.20) { exInv = ent.open * 1.20; break; }
        if (pk >= ent.open * 1.12 && b.close <= pk * 0.93) { exInv = b.close; break; }
      }
      const netInv120 = calculateNepseNetReturn(ent.open, exInv, 500000, 0.05).netReturnPct;

      let maxH60 = ent.open, minL60 = ent.open;
      for (let m = i + 1; m <= i + 1 + 60; m++) {
        if (candles[m].high > maxH60) maxH60 = candles[m].high;
        if (candles[m].low < minL60) minL60 = candles[m].low;
      }
      const maxGain60 = ((maxH60 - ent.open) / ent.open) * 100;
      const maxDD60 = ((minL60 - ent.open) / ent.open) * 100;

      const isWinnerAllMkt = (net60 >= 18 || (maxGain60 >= 22 && net60 >= 12)) && maxDD60 >= -12 && (net60 - idxFwd60) >= 12;

      obs.push({
        sym, sector, date: c.date, year: c.date.slice(0, 4), reg,
        isOOS: c.date >= '2024-10-01',
        net60, alpha60: net60 - idxFwd60, netInv120, maxGain60, maxDD60,
        isWinnerAllMkt, isLoser: net60 <= 0,
        feats
      });
    }
  }

  // 1. Regime-Agnostic Forensic Feature Separation (ALL Markets Combined 2022-2024)
  const isObs = obs.filter((o) => !o.isOOS);
  const wins = isObs.filter((o) => o.isWinnerAllMkt);
  const loses = isObs.filter((o) => o.isLoser);
  console.log(`\n═════════════════════════════════════════════════════════════════════════════════════════════`);
  console.log(` REGIME-AGNOSTIC FORENSIC SEPARATION (ALL MARKETS COMBINED 2022-2024)`);
  console.log(` Obs=${isObs.length} | Winners=${wins.length} | Losers=${loses.length}`);
  console.log(`═════════════════════════════════════════════════════════════════════════════════════════════`);

  const featNames = Object.keys(obs[0].feats);
  const ranked = featNames.map((fn) => ({
    fn,
    d: cohenD(wins.map((w) => w.feats[fn]), loses.map((l) => l.feats[fn])),
    wMed: median(wins.map((w) => w.feats[fn])),
    lMed: median(loses.map((l) => l.feats[fn]))
  })).sort((a, b) => Math.abs(b.d) - Math.abs(a.d));

  for (const r of ranked.slice(0, 15)) {
    console.log(`  ${r.fn.padEnd(20)} | Effect d=${(r.d >= 0 ? '+' : '') + r.d.toFixed(3)} | WinnerMed=${r.wMed.toFixed(2).padStart(7)} vs LoserMed=${r.lMed.toFixed(2).padStart(7)}`);
  }

  // 2. Test Unified Regime-Agnostic Mathematical Models (IS 22-24 vs Blind OOS 24-26, AND across Bear/Neutral/Bull!)
  const models = [
    ['0_MarketBaseline', () => true],
    ['M1_CoreDots_Accum+LowChurn+Tight+Div', (f) =>
      f.posDays10 >= 6 && f.bcr3Net40 >= 10 && f.buyDom40 >= 1.4 && f.cross10 <= 28 && f.range10 <= 12 && f.pitYield >= 10 && f.distVwap60 <= 10
    ],
    ['M2_CoreDots_+WhaleRetained>=80%_Decouple', (f) =>
      f.posDays10 >= 5 && f.bcr3Net40 >= 8 && f.buyDom40 >= 1.35 && f.whaleRetentionPct >= 80 && f.cross10 <= 27 && f.range10 <= 12 && f.distVwap60 <= 10 && (f.decoupleRate >= 30 || f.pitYield >= 8)
    ],
    ['M3_UptrendPullback_LowChurn_10dAccum', (f) =>
      f.above50 === 1 && f.above200 === 1 && f.nearEma20Bounce === 1 && f.bcr3Net10 >= 8 && f.cross10 <= 28 && f.buyDom20 >= 1.25
    ],
    ['M4_ALL_MARKET_UNION (M1 or M2 or M3)', (f) =>
      (f.posDays10 >= 6 && f.bcr3Net40 >= 10 && f.buyDom40 >= 1.4 && f.cross10 <= 28 && f.range10 <= 12 && f.pitYield >= 10 && f.distVwap60 <= 10) ||
      (f.posDays10 >= 5 && f.bcr3Net40 >= 8 && f.buyDom40 >= 1.35 && f.whaleRetentionPct >= 80 && f.cross10 <= 27 && f.range10 <= 12 && f.distVwap60 <= 10 && (f.decoupleRate >= 30 || f.pitYield >= 8)) ||
      (f.above50 === 1 && f.above200 === 1 && f.nearEma20Bounce === 1 && f.bcr3Net10 >= 8 && f.cross10 <= 28 && f.buyDom20 >= 1.25)
    ]
  ];

  const summarize = (arr) => {
    if (!arr.length) return { n: 0, w60: 0, m60: 0, wInv: 0, mInv: 0, medInv: 0, worstInv: 0 };
    const sInv = arr.map((x) => x.netInv120).sort((a, b) => a - b);
    return {
      n: arr.length,
      w60: +((arr.filter((x) => x.net60 > 0).length / arr.length) * 100).toFixed(1),
      m60: +(arr.reduce((s, x) => s + x.net60, 0) / arr.length).toFixed(1),
      wInv: +((arr.filter((x) => x.netInv120 > 0).length / arr.length) * 100).toFixed(1),
      mInv: +(arr.reduce((s, x) => s + x.netInv120, 0) / arr.length).toFixed(1),
      medInv: +sInv[Math.floor(sInv.length / 2)].toFixed(1),
      worstInv: +sInv[0].toFixed(1)
    };
  };

  console.log(`\n═════════════════════════════════════════════════════════════════════════════════════════════`);
  console.log(` REGIME-AGNOSTIC INVESTMENT MODELS (60d Hold vs 120d Profit-Trail + -12% Stop)`);
  console.log(`═════════════════════════════════════════════════════════════════════════════════════════════`);
  for (const [nm, pred] of models) {
    const isS = summarize(obs.filter((o) => !o.isOOS && pred(o.feats)));
    const ooS = summarize(obs.filter((o) => o.isOOS && pred(o.feats)));
    console.log(
      `▶ ${nm.padEnd(42)}\n` +
      `   IS (22-24): n=${String(isS.n).padStart(5)} | 60dWin=${isS.w60}% M60=${(isS.m60>=0?'+':'')+isS.m60}% | Inv120: Win=${isS.wInv}% Mean=${(isS.mInv>=0?'+':'')+isS.mInv}% Med=${(isS.medInv>=0?'+':'')+isS.medInv}%\n` +
      `   OOS(24-26): n=${String(ooS.n).padStart(5)} | 60dWin=${ooS.w60}% M60=${(ooS.m60>=0?'+':'')+ooS.m60}% | Inv120: Win=${ooS.wInv}% Mean=${(ooS.mInv>=0?'+':'')+ooS.mInv}% Med=${(ooS.medInv>=0?'+':'')+ooS.medInv}%`
    );
  }

  // Year-by-year + Regime-by-regime breakdown of M4_ALL_MARKET_UNION
  const m4 = models[4][1];
  const m4Obs = obs.filter((o) => m4(o.feats));
  console.log(`\n▶ M4_ALL_MARKET_UNION Breakdown By REGIME (All 2022-2026) & By YEAR:`);
  for (const r of ['BEAR', 'NEUTRAL', 'BULL']) {
    const s = summarize(m4Obs.filter((o) => o.reg === r));
    console.log(`   Regime ${r.padEnd(7)}: n=${String(s.n).padStart(3)} | 60dWin=${s.w60}% M60=${(s.m60>=0?'+':'')+s.m60}% | Inv120: Win=${s.wInv}% Mean=${(s.mInv>=0?'+':'')+s.mInv}% Med=${(s.medInv>=0?'+':'')+s.medInv}%`);
  }
  for (const yr of ['2022', '2023', '2024', '2025', '2026']) {
    const s = summarize(m4Obs.filter((o) => o.year === yr));
    console.log(`   Year   ${yr.padEnd(7)}: n=${String(s.n).padStart(3)} | 60dWin=${s.w60}% M60=${(s.m60>=0?'+':'')+s.m60}% | Inv120: Win=${s.wInv}% Mean=${(s.mInv>=0?'+':'')+s.mInv}% Med=${(s.medInv>=0?'+':'')+s.medInv}%`);
  }

  // 3. LIVE PRESENT-DAY SCAN (2026-12-01)
  console.log(`\n═════════════════════════════════════════════════════════════════════════════════════════════`);
  console.log(` PRESENT-DAY LIVE DOT SCAN (Latest Session: ${latestDate} | Evaluated Stocks: ${liveCandidates.length})`);
  console.log(`═════════════════════════════════════════════════════════════════════════════════════════════`);

  const liveMatches = liveCandidates
    .map((c) => {
      const f = c.feats;
      const m1 = models[1][1](f);
      const m2 = models[2][1](f);
      const m3 = models[3][1](f);
      // Score continuous dot-strength for visibility even if close to threshold
      const dotScore =
        (f.cross10 <= 26 ? 20 : f.cross10 <= 30 ? 10 : 0) +
        (f.bcr3Net40 >= 10 ? 20 : f.bcr3Net40 >= 5 ? 10 : 0) +
        (f.whaleRetentionPct >= 80 ? 15 : f.whaleRetentionPct >= 60 ? 8 : 0) +
        (f.posDays10 >= 6 ? 15 : f.posDays10 >= 4 ? 8 : 0) +
        (f.decoupleRate >= 40 ? 10 : f.decoupleRate >= 25 ? 5 : 0) +
        (f.pitYield >= 10 ? 10 : f.pitYield >= 5 ? 5 : 0) +
        (f.range10 <= 12 && f.distVwap60 >= -4 && f.distVwap60 <= 10 ? 10 : 0);
      return { ...c, m1, m2, m3, anyExact: m1 || m2 || m3, dotScore };
    })
    .sort((a, b) => (Number(b.anyExact) - Number(a.anyExact)) || (b.dotScore - a.dotScore));

  const exactHits = liveMatches.filter((x) => x.anyExact);
  console.log(`Exact Mathematical Dot Matches (M1/M2/M3) as of ${latestDate}: ${exactHits.length}`);
  for (const h of exactHits.slice(0, 15)) {
    const f = h.feats;
    const tags = [h.m1 ? 'M1_Core' : '', h.m2 ? 'M2_WhaleRetain' : '', h.m3 ? 'M3_Pullback' : ''].filter(Boolean).join('+');
    console.log(
      `  [EXACT ${tags.padEnd(28)}] ${h.sym.padEnd(7)} (${h.sector.slice(0, 16).padEnd(16)}) LTP=Rs.${h.close} | ` +
      `Churn=${f.cross10.toFixed(1)}% | 40dBkr=${f.bcr3Net40.toFixed(1)}% | Retain=${f.whaleRetentionPct.toFixed(0)}% | ` +
      `Pos10d=${f.posDays10}/10 | Decouple=${f.decoupleRate.toFixed(0)}% | Div2Y=${f.pitYield.toFixed(1)}% | EPS=${h.fund.eps_ttm ?? 'N/A'}`
    );
  }

  console.log(`\nTop Watchlist Ranked by Dot-Strength Score (even if 1 criterion short):`);
  for (const h of liveMatches.slice(0, 10)) {
    const f = h.feats;
    console.log(
      `  Score=${String(h.dotScore).padStart(3)}/100 ${h.anyExact ? '[MATCH]' : '       '} | ${h.sym.padEnd(7)} (${h.sector.slice(0, 16).padEnd(16)}) LTP=Rs.${h.close} | ` +
      `Churn=${f.cross10.toFixed(1)}% 40dBkr=${f.bcr3Net40.toFixed(1)}% Retain=${f.whaleRetentionPct.toFixed(0)}% Pos10d=${f.posDays10}/10 Decouple=${f.decoupleRate.toFixed(0)}% Div=${f.pitYield.toFixed(1)}% EPS=${h.fund.eps_ttm ?? 'N/A'}`
    );
  }
}

main();
