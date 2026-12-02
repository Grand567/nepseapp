// proxy/utils/empiricalDotsService.mjs
// Memory-safe backend service compiling the 6-year Empirical Dot Predictor
// snapshot directly from SQLite (daily_stock_summary, scrip_fundamentals,
// scrip_corporate_actions, daily_broker_ledger) + per-symbol broker_alltime files.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { db as defaultDb } from '../db/ledgerStore.js';
import { loadLocalNepseIndexHistory } from './nepseIndexFallback.mjs';
import { atomicWriteFileSync } from './snapshotGuard.mjs';
import { isPureNepseEquity } from '../../src/utils/nepseEquityFilter.js';
import { adjustPricesForCorporateActions } from '../../src/utils/priceAdjustment.js';
import { bsToAd } from '../../src/utils/bikramSambat.js';
import { calculateEMA } from '../../src/utils/indicators.js';
import { evaluateEmpiricalStockPrediction } from '../../src/utils/empiricalDotPredictor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

const DEFAULT_BROKER_ALLTIME_DIR = path.join(ROOT_DIR, 'proxy', 'data', 'broker_alltime');
const DEFAULT_DIVIDENDS_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'nepse_all_dividends.json');
const DEFAULT_NEPSE_BASELINE_PATH = path.join(ROOT_DIR, 'src', 'data', 'nepse_index_baseline.json');
const DEFAULT_SNAPSHOT_PATH = path.join(ROOT_DIR, 'public', 'data', 'empirical_dots_latest.json');

const SNAPSHOT_TTL_MS = 10 * 60 * 1000;
let _snapshotCache = { key: '', expiresAt: 0, data: null };

const STANCE_RANK = {
  STRONG_BUY: 4,
  BUY_SETUP: 3,
  WATCH: 2,
  EXIT_DISTRIBUTION: 1,
  AVOID: 0,
};

function sanitizeSymbol(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const clean = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length < 1 || clean.length > 12) return null;
  return clean;
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (_) {}
  return fallback;
}

function normalizeCorporateDate(rawDate) {
  const s = String(rawDate || '').trim().slice(0, 10);
  if (!s) return null;
  if (/^20[789]\d-\d{2}-\d{2}$/.test(s)) {
    const converted = bsToAd(s);
    if (converted && !Number.isNaN(converted.getTime())) {
      return converted.toISOString().slice(0, 10);
    }
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function parseRightRatioPct(ratioRaw) {
  if (typeof ratioRaw === 'number' && Number.isFinite(ratioRaw)) return ratioRaw;
  const s = String(ratioRaw || '').trim();
  if (!s) return 0;
  if (s.includes(':')) {
    const [a, b] = s.split(':').map(Number);
    if (Number.isFinite(a) && Number.isFinite(b) && a > 0) {
      return Number(((b / a) * 100).toFixed(2));
    }
  }
  const num = Number(s.replace('%', ''));
  return Number.isFinite(num) ? num : 0;
}

function loadMergedCorporateActionsMap(db, dividendsPath) {
  const bySymbol = {};
  const addAction = (sym, action) => {
    if (!sym || !action?.date) return;
    (bySymbol[sym] ||= []).push(action);
  };

  // 1. Static scraped dividend archive
  const rawDivs = readJsonSafe(dividendsPath, {});
  if (rawDivs && typeof rawDivs === 'object') {
    for (const [symRaw, list] of Object.entries(rawDivs)) {
      const sym = sanitizeSymbol(symRaw);
      if (!sym || !Array.isArray(list)) continue;
      for (const item of list) {
        const dt = normalizeCorporateDate(item.bookClosure || item.bookCloseDate || item.exDate || item.date);
        if (!dt) continue;
        const bonus = Number(item.bonusShare || item.bonusPercent || 0) || 0;
        const cash = Number(item.cashDividend || item.cashDividendPercent || 0) || 0;
        const right = Number(item.rightShare || item.rightPercent || 0) || 0;
        addAction(sym, {
          date: dt,
          bonusPercent: bonus,
          rightPercent: right,
          cashDividendPercent: cash,
          totalYield: Number((bonus + cash).toFixed(2)),
        });
      }
    }
  }

  // 2. Live SQLite scrip_corporate_actions rows
  try {
    const rows = db.prepare(`
      SELECT symbol, bonus_share_pct, cash_dividend_pct, right_share_ratio, book_close_date
      FROM scrip_corporate_actions
      WHERE book_close_date IS NOT NULL
    `).all();
    for (const r of rows) {
      const sym = sanitizeSymbol(r.symbol);
      const dt = normalizeCorporateDate(r.book_close_date);
      if (!sym || !dt) continue;
      const bonus = Number(r.bonus_share_pct || 0) || 0;
      const cash = Number(r.cash_dividend_pct || 0) || 0;
      const right = parseRightRatioPct(r.right_share_ratio);
      addAction(sym, {
        date: dt,
        bonusPercent: bonus,
        rightPercent: right,
        cashDividendPercent: cash,
        totalYield: Number((bonus + cash).toFixed(2)),
      });
    }
  } catch (_) {}

  // Deduplicate by (symbol, date) keeping highest yield record
  for (const sym of Object.keys(bySymbol)) {
    const dedup = new Map();
    for (const a of bySymbol[sym]) {
      const prev = dedup.get(a.date);
      if (!prev || a.totalYield > prev.totalYield || a.rightPercent > prev.rightPercent) {
        dedup.set(a.date, a);
      }
    }
    bySymbol[sym] = Array.from(dedup.values()).sort((a, b) => a.date.localeCompare(b.date));
  }

  return bySymbol;
}

function loadFundamentalsMap(db) {
  const fundMap = {};
  try {
    const rows = db.prepare(`
      SELECT symbol, sector, eps_ttm, roe_pct, npl_pct, car_pct
      FROM scrip_fundamentals
    `).all();
    for (const r of rows) {
      const sym = sanitizeSymbol(r.symbol);
      if (sym) fundMap[sym] = r;
    }
  } catch (_) {}
  return fundMap;
}

function loadNepseCandlesAndRegime(db, nepseBaselinePath, lookbackSessions, asOfDate) {
  let rows = [];
  try {
    const sql = asOfDate
      ? `SELECT trade_date as date, open_price as open, high_price as high, low_price as low, close_price as close, total_volume as volume
         FROM daily_stock_summary
         WHERE symbol = 'NEPSE' AND is_quarantined = 0 AND close_price > 0 AND trade_date <= ?
         ORDER BY trade_date DESC LIMIT ?`
      : `SELECT trade_date as date, open_price as open, high_price as high, low_price as low, close_price as close, total_volume as volume
         FROM daily_stock_summary
         WHERE symbol = 'NEPSE' AND is_quarantined = 0 AND close_price > 0
         ORDER BY trade_date DESC LIMIT ?`;
    rows = (asOfDate ? db.prepare(sql).all(asOfDate, lookbackSessions) : db.prepare(sql).all(lookbackSessions)).reverse();
  } catch (_) {}

  if (rows.length < 30) {
    const fallback = loadLocalNepseIndexHistory({ length: lookbackSessions, baselinePath: nepseBaselinePath });
    const filtered = asOfDate ? fallback.filter((b) => b.date <= asOfDate) : fallback;
    if (filtered.length > rows.length) rows = filtered;
  }

  const candles = rows
    .map((c) => ({
      date: String(c.date || '').slice(0, 10),
      open: Number(c.open || c.close || 0),
      high: Number(c.high || c.close || 0),
      low: Number(c.low || c.close || 0),
      close: Number(c.close || 0),
      volume: Number(c.volume || 0),
    }))
    .filter((c) => /^\d{4}-\d{2}-\d{2}$/.test(c.date) && c.close > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  const closes = candles.map((c) => c.close);
  const lastClose = closes.length > 0 ? closes[closes.length - 1] : 0;
  const idxRet20 = closes.length >= 21 && closes[closes.length - 21] > 0
    ? Number((((lastClose - closes[closes.length - 21]) / closes[closes.length - 21]) * 100).toFixed(2))
    : 0;

  let marketRegime = 'NEUTRAL';
  if (closes.length >= 50) {
    const ema50Arr = calculateEMA(closes, 50);
    const ema50 = ema50Arr[ema50Arr.length - 1] || lastClose;
    const ema200Arr = closes.length >= 200 ? calculateEMA(closes, 200) : null;
    const ema200 = ema200Arr ? (ema200Arr[ema200Arr.length - 1] || ema50) : ema50;
    if (lastClose > ema50 * 1.01 && ema50 >= ema200 * 0.99 && idxRet20 > 1.5) {
      marketRegime = 'BULL';
    } else if (lastClose < ema50 * 0.985 && idxRet20 < -2.0) {
      marketRegime = 'BEAR';
    }
  }

  return { candles, lastClose, idxRet20, marketRegime };
}

function loadRecentDailyRollup(symbol, brokerAllTimeDir, db, brokerLookbackDates, asOfDate) {
  const trimmed = {};
  const filePath = path.join(brokerAllTimeDir, `${symbol}.json`);
  const payload = readJsonSafe(filePath, null);
  let latestFileDate = '';

  if (payload && payload.dailyRollup && typeof payload.dailyRollup === 'object') {
    const dates = Object.keys(payload.dailyRollup)
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && (!asOfDate || d <= asOfDate))
      .sort()
      .slice(-brokerLookbackDates);
    for (const d of dates) {
      trimmed[d] = payload.dailyRollup[d];
      if (d > latestFileDate) latestFileDate = d;
    }
  }

  // Merge any newer daily_broker_ledger sessions from SQLite (live/EOD sync delta)
  try {
    const sql = asOfDate
      ? `SELECT trade_date, broker_id, buy_vol, sell_vol, buy_amt, sell_amt, trades_count
         FROM daily_broker_ledger
         WHERE symbol = ? AND trade_date > ? AND trade_date <= ?`
      : `SELECT trade_date, broker_id, buy_vol, sell_vol, buy_amt, sell_amt, trades_count
         FROM daily_broker_ledger
         WHERE symbol = ? AND trade_date > ?`;
    const rows = asOfDate
      ? db.prepare(sql).all(symbol, latestFileDate || '1900-01-01', asOfDate)
      : db.prepare(sql).all(symbol, latestFileDate || '1900-01-01');
    for (const r of rows) {
      const dt = String(r.trade_date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) continue;
      (trimmed[dt] ||= {})[String(r.broker_id)] = [
        Number(r.buy_vol || 0),
        Number(r.sell_vol || 0),
        Number(r.buy_amt || 0),
        Number(r.sell_amt || 0),
        Number(r.trades_count || 0),
      ];
    }
  } catch (_) {}

  // Re-trim to last brokerLookbackDates keys
  const finalDates = Object.keys(trimmed).sort().slice(-brokerLookbackDates);
  const out = {};
  for (const d of finalDates) out[d] = trimmed[d];
  return out;
}

export function clearEmpiricalDotsCache() {
  _snapshotCache = { key: '', expiresAt: 0, data: null };
}

/**
 * Builds the full Empirical Dot Predictor snapshot across all pure NEPSE equities.
 * Reads sequentially per symbol so peak memory remains Render-safe (<512 MB).
 */
export function buildEmpiricalDotsSnapshot(options = {}) {
  const {
    db = defaultDb,
    brokerAllTimeDir = DEFAULT_BROKER_ALLTIME_DIR,
    dividendsPath = DEFAULT_DIVIDENDS_PATH,
    nepseBaselinePath = DEFAULT_NEPSE_BASELINE_PATH,
    lookbackSessions = 270,
    brokerLookbackDates = 45,
    asOfDate = null,
    forceRefresh = false,
  } = options;

  const isDefaultDb = db === defaultDb;
  const cacheKey = `${asOfDate || 'latest'}:${brokerAllTimeDir}`;
  if (!forceRefresh && isDefaultDb && _snapshotCache.data && _snapshotCache.key === cacheKey && _snapshotCache.expiresAt > Date.now()) {
    return _snapshotCache.data;
  }

  const nepse = loadNepseCandlesAndRegime(db, nepseBaselinePath, lookbackSessions, asOfDate);
  const fundMap = loadFundamentalsMap(db);
  const actionsMap = loadMergedCorporateActionsMap(db, dividendsPath);

  let rawSymbols = [];
  try {
    const rows = db.prepare(`
      SELECT DISTINCT symbol
      FROM daily_stock_summary
      WHERE is_quarantined = 0 AND close_price > 0 AND symbol != 'NEPSE'
      ORDER BY symbol ASC
    `).all();
    rawSymbols = rows.map((r) => sanitizeSymbol(r.symbol)).filter((s) => s && isPureNepseEquity(s));
  } catch (_) {
    rawSymbols = [];
  }

  const stmtCandles = asOfDate
    ? db.prepare(`
        SELECT trade_date as date, open_price as open, high_price as high, low_price as low,
               close_price as close, total_volume as volume, total_turnover as turnover
        FROM daily_stock_summary
        WHERE symbol = ? AND is_quarantined = 0 AND close_price > 0 AND trade_date <= ?
        ORDER BY trade_date DESC LIMIT ?
      `)
    : db.prepare(`
        SELECT trade_date as date, open_price as open, high_price as high, low_price as low,
               close_price as close, total_volume as volume, total_turnover as turnover
        FROM daily_stock_summary
        WHERE symbol = ? AND is_quarantined = 0 AND close_price > 0
        ORDER BY trade_date DESC LIMIT ?
      `);

  // Pass 1: Load adjusted price series briefly only to derive sector 20d alpha,
  // or store compact raw series for pure equities (280 * 270 bars ≈ 75k objects, ~12 MB total).
  const stockSeries = [];
  const sectorRet20 = {};
  let maxSessionDate = '';

  for (const sym of rawSymbols) {
    const rows = (asOfDate ? stmtCandles.all(sym, asOfDate, lookbackSessions) : stmtCandles.all(sym, lookbackSessions)).reverse();
    if (!rows || rows.length < 60) continue;

    const raw = rows.map((c) => ({
      date: String(c.date || '').slice(0, 10),
      open: Number(c.open || c.close || 0),
      high: Number(c.high || c.close || 0),
      low: Number(c.low || c.close || 0),
      close: Number(c.close || 0),
      volume: Number(c.volume || 0),
      turnover: Number(c.turnover || 0),
    })).filter((c) => c.close > 0);
    if (raw.length < 60) continue;

    const actions = actionsMap[sym] || [];
    const adjusted = adjustPricesForCorporateActions(raw, actions);
    const lastDate = adjusted[adjusted.length - 1].date;
    if (lastDate > maxSessionDate) maxSessionDate = lastDate;

    const sector = fundMap[sym]?.sector || 'Other';
    if (adjusted.length >= 21 && adjusted[adjusted.length - 21].close > 0) {
      const r20 = ((adjusted[adjusted.length - 1].close - adjusted[adjusted.length - 21].close) / adjusted[adjusted.length - 21].close) * 100;
      (sectorRet20[sector] ||= []).push(r20);
    }

    stockSeries.push({ sym, sector, adjusted, actions, fund: fundMap[sym] || {} });
  }

  const sectorAlphaMap = {};
  for (const [sec, arr] of Object.entries(sectorRet20)) {
    const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
    sectorAlphaMap[sec] = Number((avg - nepse.idxRet20).toFixed(2));
  }

  // Keep only actively trading equities whose latest quote is within 14 calendar days of maxSessionDate
  const staleCutoffMs = maxSessionDate ? new Date(`${maxSessionDate}T00:00:00Z`).getTime() - (14 * 86400 * 1000) : 0;

  const allPredictions = [];
  const stocksMap = {};
  const counts = {
    scannedCount: 0,
    strongBuyCount: 0,
    buySetupCount: 0,
    watchCount: 0,
    exitDistributionCount: 0,
    avoidCount: 0,
  };

  for (const item of stockSeries) {
    const lastDate = item.adjusted[item.adjusted.length - 1].date;
    if (staleCutoffMs > 0 && new Date(`${lastDate}T00:00:00Z`).getTime() < staleCutoffMs) {
      continue;
    }

    const dailyRollup = loadRecentDailyRollup(item.sym, brokerAllTimeDir, db, brokerLookbackDates, asOfDate);
    const pred = evaluateEmpiricalStockPrediction({
      symbol: item.sym,
      candles: item.adjusted,
      dailyRollup,
      nepseCandles: nepse.candles,
      corporateActions: item.actions,
      fundamentals: {
        eps: item.fund.eps_ttm,
        roe: item.fund.roe_pct,
        npl: item.fund.npl_pct,
        car: item.fund.car_pct,
      },
      sectorAlpha20Pct: sectorAlphaMap[item.sector] ?? 0,
      marketRegime: nepse.marketRegime,
    });

    const record = {
      ...pred,
      sector: item.sector,
      sectorAlpha20Pct: sectorAlphaMap[item.sector] ?? 0,
    };

    counts.scannedCount += 1;
    if (record.stance === 'STRONG_BUY') counts.strongBuyCount += 1;
    else if (record.stance === 'BUY_SETUP') counts.buySetupCount += 1;
    else if (record.stance === 'WATCH') counts.watchCount += 1;
    else if (record.stance === 'EXIT_DISTRIBUTION') counts.exitDistributionCount += 1;
    else counts.avoidCount += 1;

    stocksMap[item.sym] = record;
    allPredictions.push(record);
  }

  allPredictions.sort((a, b) => (STANCE_RANK[b.stance] - STANCE_RANK[a.stance]) || (b.dotScore - a.dotScore));

  const topSignals = allPredictions.filter((p) => p.stance === 'STRONG_BUY' || p.stance === 'BUY_SETUP');
  const watchList = allPredictions.filter((p) => p.stance === 'WATCH' && p.dotScore >= 60).slice(0, 15);
  const distributionWarnings = allPredictions
    .filter((p) => p.stance === 'EXIT_DISTRIBUTION')
    .sort((a, b) => (a.broker?.bcr3Net10Pct ?? 0) - (b.broker?.bcr3Net10Pct ?? 0))
    .slice(0, 25);

  const snapshot = {
    success: true,
    modelVersion: 'empirical-dots-v1',
    asOfDate: maxSessionDate || (nepse.candles[nepse.candles.length - 1]?.date || null),
    generatedAt: new Date().toISOString(),
    marketRegime: nepse.marketRegime,
    nepseClose: nepse.lastClose || null,
    nepseRet20Pct: nepse.idxRet20,
    summary: counts,
    topSignals,
    watchList,
    distributionWarnings,
    stocks: stocksMap,
  };

  if (isDefaultDb) {
    _snapshotCache = { key: cacheKey, expiresAt: Date.now() + SNAPSHOT_TTL_MS, data: snapshot };
  }

  return snapshot;
}

/**
 * Returns the cached/live snapshot, falling back to static EOD JSON snapshot
 * only when the runtime DB has zero scannable equities (e.g. cold Render deploy).
 */
export function getEmpiricalDotsSnapshotWithFallback(options = {}) {
  const staticPath = options.staticFallbackPath || DEFAULT_SNAPSHOT_PATH;
  const snapshot = buildEmpiricalDotsSnapshot(options);
  if (snapshot.summary.scannedCount === 0) {
    const staticSnap = readJsonSafe(staticPath, null);
    if (staticSnap && staticSnap.success && staticSnap.stocks) {
      return { ...staticSnap, source: 'static_eod_snapshot' };
    }
  }
  return { ...snapshot, source: 'live_sqlite_broker_alltime' };
}

export function getEmpiricalDotForSymbol(rawSymbol, options = {}) {
  const symbol = sanitizeSymbol(rawSymbol);
  if (!symbol) {
    return { success: false, found: false, symbol: null, prediction: null, error: 'Invalid symbol' };
  }

  const snapshot = options.staticFallbackPath
    ? getEmpiricalDotsSnapshotWithFallback(options)
    : buildEmpiricalDotsSnapshot(options);
  const prediction = snapshot.stocks?.[symbol] || null;

  return {
    success: true,
    found: Boolean(prediction),
    symbol,
    asOfDate: snapshot.asOfDate,
    marketRegime: snapshot.marketRegime,
    prediction,
  };
}

export function exportEmpiricalDotsSnapshot(options = {}) {
  const outputPath = options.outputPath || DEFAULT_SNAPSHOT_PATH;
  const snapshot = buildEmpiricalDotsSnapshot({ ...options, forceRefresh: true });
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  atomicWriteFileSync(outputPath, JSON.stringify(snapshot));
  return {
    outputPath,
    asOfDate: snapshot.asOfDate,
    scannedCount: snapshot.summary.scannedCount,
    actionableCount: snapshot.topSignals.length,
    exitWarningsCount: snapshot.distributionWarnings.length,
  };
}
