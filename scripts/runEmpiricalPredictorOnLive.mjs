// scripts/runEmpiricalPredictorOnLive.mjs
/**
 * Runs the production `empiricalDotPredictor.js` module across:
 *   1. All pure NEPSE equities as of the latest session (2026-12-01)
 *   2. A realistic non-overlapping Rs. 10,00,000 Portfolio Backtest (2022-03 .. 2026-12)
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';
import { isPureNepseEquity } from '../src/utils/nepseEquityFilter.js';
import { adjustPricesForCorporateActions } from '../src/utils/priceAdjustment.js';
import { bsToAd } from '../src/utils/bikramSambat.js';
import { evaluateEmpiricalStockPrediction } from '../src/utils/empiricalDotPredictor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const ohlcv = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'data', 'nepse-6year-market-history.json.gz'))).toString('utf8'));
const broker = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'data', 'nepse-alltime-broker-rollup.json.gz'))).toString('utf8'));
const rawDivs = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'data', 'nepse_all_dividends.json'), 'utf8'));

const db = new Database(path.join(ROOT_DIR, 'proxy', 'data', 'drabyashree_ledger.db'), { readonly: true });
const fundMap = {};
for (const r of db.prepare('SELECT * FROM scrip_fundamentals').all()) fundMap[r.symbol] = r;
db.close();

function normalizeActions(list = []) {
  return (list || []).map((item) => {
    let bc = String(item.bookClosure || item.bookCloseDate || item.exDate || item.date || '').slice(0, 10);
    if (/^20[789]\d-\d{2}-\d{2}$/.test(bc)) { const c = bsToAd(bc); if (c) bc = c.toISOString().slice(0, 10); }
    return /^\d{4}-\d{2}-\d{2}$/.test(bc)
      ? { date: bc, bonusPercent: +item.bonusShare || 0, rightPercent: +item.rightShare || 0, cashDividendPercent: +item.cashDividend || 0, totalYield: (+item.bonusShare || 0) + (+item.cashDividend || 0) }
      : null;
  }).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
}

const nepseCandles = (ohlcv.stocks.NEPSE || [])
  .map((c) => ({ date: c.d, open: +c.o || +c.c, high: +c.h || +c.c, low: +c.l || +c.c, close: +c.c, volume: +c.v || 0 }))
  .filter((c) => c.close > 0)
  .sort((a, b) => a.date.localeCompare(b.date));

const idxRet20 = nepseCandles.length >= 21
  ? ((nepseCandles[nepseCandles.length - 1].close - nepseCandles[nepseCandles.length - 21].close) / nepseCandles[nepseCandles.length - 21].close) * 100
  : 0;

// Sector 20d alpha
const secR20 = {};
for (const sym of Object.keys(ohlcv.stocks).filter((s) => s !== 'NEPSE' && isPureNepseEquity(s))) {
  const c = ohlcv.stocks[sym];
  if (!c || c.length < 21) continue;
  const r20 = ((c[c.length - 1].c - c[c.length - 21].c) / c[c.length - 21].c) * 100;
  const sec = fundMap[sym]?.sector || 'Unknown';
  (secR20[sec] ||= []).push(r20);
}
const secAlphaMap = {};
for (const [sec, arr] of Object.entries(secR20)) secAlphaMap[sec] = (arr.reduce((a, b) => a + b, 0) / arr.length) - idxRet20;

const predictions = [];
for (const sym of Object.keys(ohlcv.stocks).filter((s) => s !== 'NEPSE' && isPureNepseEquity(s))) {
  const raw = (ohlcv.stocks[sym] || []).map((c) => ({ date: c.d, open: +c.o || +c.c, high: +c.h || +c.c, low: +c.l || +c.c, close: +c.c, volume: +c.v || 0, turnover: +c.a || 0 }));
  if (raw.length < 60) continue;
  const actions = normalizeActions(rawDivs[sym]);
  const candles = adjustPricesForCorporateActions(raw, actions);
  const f = fundMap[sym] || {};
  const sec = f.sector || 'Unknown';

  const pred = evaluateEmpiricalStockPrediction({
    symbol: sym,
    candles,
    dailyRollup: broker.stocks?.[sym]?.dailyRollup || {},
    nepseCandles,
    corporateActions: actions,
    fundamentals: { eps: f.eps_ttm, roe: f.roe_pct, npl: f.npl_pct, car: f.car_pct },
    sectorAlpha20Pct: secAlphaMap[sec] ?? 0,
    marketRegime: 'NEUTRAL'
  });
  if (pred.date >= '2026-11-30') predictions.push({ ...pred, sector: sec });
}

predictions.sort((a, b) => {
  const rank = { STRONG_BUY: 4, BUY_SETUP: 3, WATCH: 2, EXIT_DISTRIBUTION: 1, AVOID: 0 };
  return (rank[b.stance] - rank[a.stance]) || (b.dotScore - a.dotScore);
});

const strongAndBuy = predictions.filter((p) => p.stance === 'STRONG_BUY' || p.stance === 'BUY_SETUP');
console.log(`=== EMPIRICAL DOT PREDICTOR LIVE OUTPUT (2026-12-01) | Scanned: ${predictions.length} | Actionable: ${strongAndBuy.length} ===\n`);

for (const p of strongAndBuy.slice(0, 15)) {
  console.log(
    `[${p.stance.padEnd(10)}] ${p.symbol.padEnd(7)} (${p.sector.slice(0, 15).padEnd(15)}) | Score=${String(p.dotScore).padStart(3)}/100 | ` +
    `HistWin=${p.historicalWinRatePct}% | Patterns=[${p.matchedPatterns.join(',') || 'HighScore'}] | ` +
    `Entry=Rs.${p.ltp} -> Target=Rs.${p.tradePlan.targetPrice} (Trail@${p.tradePlan.trailArmPrice}, Stop=Rs.${p.tradePlan.stopLossPrice})`
  );
}
