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
import { getEvaluatedPromoterLockinList } from './promoterLockinEngine.mjs';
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
const DEFAULT_TRACKER_PATH = path.join(ROOT_DIR, 'public', 'data', 'empirical_dots_tracker.json');
const ROUND_TRIP_FEE_PCT = 0.85;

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

  // Build Promoter Lock-In map once per snapshot (0 file reads inside per-symbol loop)
  const lockinMap = new Map();
  try {
    const lockinList = getEvaluatedPromoterLockinList(asOfDate || undefined);
    for (const item of lockinList) {
      const sym = sanitizeSymbol(item?.symbol);
      if (sym && item?.isThreat && Number.isFinite(Number(item.daysRemaining)) && Number(item.daysRemaining) > 0) {
        lockinMap.set(sym, {
          daysToUnlock: Number(item.daysRemaining),
          unlockSharesPct: Number(item.unlockSupplyRatio || 0),
          status: item.riskCategory || 'EXPIRING_SOON',
        });
      }
    }
  } catch (_) {}

  // Build NEPSE close map for historical repeatDefyCount calculation
  const nepseCloseMap = new Map(nepse.candles.map((c) => [c.date, c.close]));

  const allPredictions = [];
  const stocksMap = {};
  const counts = {
    scannedCount: 0,
    aPlusCount: 0,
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

    // Count non-overlapping +20% 60d runs while NEPSE <= +2% within loaded window
    let repeatDefyCount = 0;
    let lastDefyIdx = -999;
    const adj = item.adjusted;
    for (let k = 0; k < adj.length - 60; k++) {
      if (k - lastDefyIdx < 50) continue;
      const n0 = nepseCloseMap.get(adj[k].date);
      const n60 = nepseCloseMap.get(adj[k + 60].date);
      if (!n0 || !n60 || adj[k].close <= 0) continue;
      const stRet = ((adj[k + 60].close - adj[k].close) / adj[k].close) * 100;
      const idxRet = ((n60 - n0) / n0) * 100;
      if (stRet >= 20 && idxRet <= 2 && adj[k].turnover >= 1500000) {
        repeatDefyCount += 1;
        lastDefyIdx = k;
      }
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
      promoterLockIn: lockinMap.get(item.sym) || null,
      repeatDefyCount,
    });

    const record = {
      ...pred,
      sector: item.sector,
      sectorAlpha20Pct: sectorAlphaMap[item.sector] ?? 0,
    };

    counts.scannedCount += 1;
    if (record.convictionTier === 'A+') counts.aPlusCount += 1;
    if (record.stance === 'STRONG_BUY') counts.strongBuyCount += 1;
    else if (record.stance === 'BUY_SETUP') counts.buySetupCount += 1;
    else if (record.stance === 'WATCH') counts.watchCount += 1;
    else if (record.stance === 'EXIT_DISTRIBUTION') counts.exitDistributionCount += 1;
    else counts.avoidCount += 1;

    stocksMap[item.sym] = record;
    allPredictions.push(record);
  }

  allPredictions.sort((a, b) => {
    const aPlusDiff = (b.convictionTier === 'A+' ? 1 : 0) - (a.convictionTier === 'A+' ? 1 : 0);
    return aPlusDiff || (STANCE_RANK[b.stance] - STANCE_RANK[a.stance]) || (b.dotScore - a.dotScore);
  });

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

function ensureEmpiricalDotSignalsTable(activeDb) {
  activeDb.exec(`
    CREATE TABLE IF NOT EXISTS empirical_dot_signals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      entry_date TEXT NOT NULL,
      entry_price REAL NOT NULL,
      chase_cap_price REAL DEFAULT 0,
      matched_patterns TEXT DEFAULT '[]',
      conviction_tier TEXT DEFAULT 'A',
      market_regime TEXT DEFAULT 'NEUTRAL',
      dot_score INTEGER DEFAULT 0,
      sector TEXT DEFAULT 'Other',
      status TEXT NOT NULL DEFAULT 'OPEN',
      peak_price REAL DEFAULT 0,
      current_price REAL DEFAULT 0,
      current_pnl_net_pct REAL DEFAULT 0,
      sessions_held INTEGER DEFAULT 0,
      be_ratchet_armed INTEGER DEFAULT 0,
      trail_armed INTEGER DEFAULT 0,
      exit_date TEXT,
      exit_price REAL,
      exit_reason TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_emp_dot_signals_status_sym ON empirical_dot_signals (status, symbol);
  `);
}

/**
 * Daily state-machine reconciler for Empirical Dot Predictor positions:
 *  - Opens new OPEN positions for A+ / STRONG_BUY / VCP_ALLWEATHER setups
 *  - Respects NEPSE T+2 Demat lock (no exits before sessions_held >= 3)
 *  - Applies adaptive +7.5% -> +1.5% BE ratchet (Bear/Neutral), +12%/-7% trail, +20% TP, -12% SL, & live EXIT_DISTRIBUTION
 */
export function reconcileEmpiricalDotSignals(options = {}) {
  const activeDb = options.db || defaultDb;
  ensureEmpiricalDotSignalsTable(activeDb);

  const snapshot = options.snapshot || buildEmpiricalDotsSnapshot(options);
  const asOfDate = snapshot?.asOfDate || new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();
  const opened = [];
  const closed = [];
  const ratchetArmedEvents = [];

  // 1. Reconcile existing OPEN signals
  const openRows = activeDb.prepare(`SELECT * FROM empirical_dot_signals WHERE status = 'OPEN'`).all();
  const openSymbolSet = new Set(openRows.map((r) => r.symbol));

  const stmtUpdateOpen = activeDb.prepare(`
    UPDATE empirical_dot_signals
    SET peak_price = ?, current_price = ?, current_pnl_net_pct = ?, sessions_held = ?,
        be_ratchet_armed = ?, trail_armed = ?, updated_at = ?
    WHERE id = ?
  `);
  const stmtClose = activeDb.prepare(`
    UPDATE empirical_dot_signals
    SET status = ?, peak_price = ?, current_price = ?, current_pnl_net_pct = ?, sessions_held = ?,
        be_ratchet_armed = ?, trail_armed = ?, exit_date = ?, exit_price = ?, exit_reason = ?, updated_at = ?
    WHERE id = ?
  `);

  for (const row of openRows) {
    const pred = snapshot?.stocks?.[row.symbol];
    if (!pred || !Number.isFinite(Number(pred.ltp)) || Number(pred.ltp) <= 0) continue;

    const ltp = Number(pred.ltp);
    const entry = Number(row.entry_price);
    const peak = Math.max(Number(row.peak_price || entry), ltp);
    const sessionsHeld = asOfDate > row.entry_date ? Math.max(Number(row.sessions_held || 0) + (row.updated_at?.slice(0, 10) !== asOfDate ? 1 : 0), Number(row.sessions_held || 0)) : Number(row.sessions_held || 0);
    const useRatchet = row.market_regime !== 'BULL';

    let beArmed = Number(row.be_ratchet_armed || 0);
    if (useRatchet && !beArmed && peak >= entry * 1.075) {
      beArmed = 1;
      ratchetArmedEvents.push({ symbol: row.symbol, entryPrice: entry, peakPrice: peak, breakevenStop: +(entry * 1.015).toFixed(2) });
    }
    const trailArmed = Number(row.trail_armed || 0) || (peak >= entry * 1.12 ? 1 : 0);
    const netPnlPct = +((((ltp - entry) / entry) * 100) - ROUND_TRIP_FEE_PCT).toFixed(2);

    let closeStatus = null;
    let closeReason = null;

    // Enforce NEPSE T+2 Demat Settlement Lock before allowing any sell exit
    if (sessionsHeld >= 3) {
      if (ltp >= entry * 1.20) {
        closeStatus = 'CLOSED_TP';
        closeReason = 'Target Profit (+20%) reached';
      } else if (trailArmed && ltp <= peak * 0.93) {
        closeStatus = 'CLOSED_TRAIL';
        closeReason = `Trailing stop (-7% from peak Rs. ${peak.toFixed(1)}) triggered`;
      } else if (beArmed && ltp <= entry * 1.015) {
        closeStatus = 'CLOSED_BE_RATCHET';
        closeReason = `Breakeven Ratchet (+1.5% lock after +7.5% peak) triggered`;
      } else if (ltp <= entry * 0.88) {
        closeStatus = 'CLOSED_SL';
        closeReason = 'Hard Stop-Loss (-12%) triggered';
      } else if (pred.distributionExit?.shouldExit) {
        closeStatus = 'CLOSED_WHALE_EXIT';
        closeReason = (pred.distributionExit.reasons || ['Institutional whale distribution detected']).join(' • ');
      } else if (sessionsHeld >= 90) {
        closeStatus = 'CLOSED_TIMEOUT';
        closeReason = '90-session maximum hold horizon reached';
      }
    }

    if (closeStatus) {
      stmtClose.run(closeStatus, peak, ltp, netPnlPct, sessionsHeld, beArmed, trailArmed, asOfDate, ltp, closeReason, nowIso, row.id);
      closed.push({ ...row, status: closeStatus, peak_price: peak, current_price: ltp, current_pnl_net_pct: netPnlPct, exit_date: asOfDate, exit_price: ltp, exit_reason: closeReason });
      openSymbolSet.delete(row.symbol);
    } else {
      stmtUpdateOpen.run(peak, ltp, netPnlPct, sessionsHeld, beArmed, trailArmed, nowIso, row.id);
    }
  }

  // 2. Open new positions for A+ / STRONG_BUY / VCP_ALLWEATHER signals not currently open
  const stmtInsert = activeDb.prepare(`
    INSERT INTO empirical_dot_signals (
      symbol, entry_date, entry_price, chase_cap_price, matched_patterns, conviction_tier,
      market_regime, dot_score, sector, status, peak_price, current_price, current_pnl_net_pct,
      sessions_held, be_ratchet_armed, trail_armed, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, 0, 0, 0, ?)
  `);

  const candidates = (snapshot?.topSignals || []).filter((s) =>
    s.stance === 'STRONG_BUY' || s.convictionTier === 'A+' || (Array.isArray(s.matchedPatterns) && s.matchedPatterns.includes('VCP_ALLWEATHER'))
  );

  for (const sig of candidates) {
    if (!sig?.symbol || openSymbolSet.has(sig.symbol) || !Number(sig.ltp)) continue;
    const entryPx = Number(sig.ltp);
    const chaseCap = Number(sig.tradePlan?.chaseCapPrice || +(entryPx * 1.04).toFixed(2));
    const patternsJson = JSON.stringify(sig.matchedPatterns || []);
    const tier = sig.convictionTier || 'A';
    stmtInsert.run(
      sig.symbol, asOfDate, entryPx, chaseCap, patternsJson, tier,
      snapshot.marketRegime || 'NEUTRAL', Number(sig.dotScore || 0), sig.sector || 'Other',
      entryPx, entryPx, -ROUND_TRIP_FEE_PCT, nowIso
    );
    openSymbolSet.add(sig.symbol);
    opened.push({ symbol: sig.symbol, entryDate: asOfDate, entryPrice: entryPx, convictionTier: tier, matchedPatterns: sig.matchedPatterns || [], dotScore: sig.dotScore });
  }

  return { asOfDate, opened, closed, ratchetArmedEvents };
}

export function getEmpiricalDotTrackerSummary(options = {}) {
  const activeDb = options.db || defaultDb;
  ensureEmpiricalDotSignalsTable(activeDb);

  const openRows = activeDb.prepare(`SELECT * FROM empirical_dot_signals WHERE status = 'OPEN' ORDER BY dot_score DESC, entry_date DESC`).all();
  const closedRows = activeDb.prepare(`SELECT * FROM empirical_dot_signals WHERE status != 'OPEN' ORDER BY exit_date DESC, id DESC LIMIT 100`).all();

  const parseRow = (r) => {
    let patterns = [];
    try { patterns = JSON.parse(r.matched_patterns || '[]'); } catch (_) {}
    return {
      ...r,
      matchedPatterns: patterns,
      beRatchetArmed: Boolean(r.be_ratchet_armed),
      trailArmed: Boolean(r.trail_armed),
    };
  };

  const openSignals = openRows.map(parseRow);
  const closedSignals = closedRows.map(parseRow);
  const wins = closedSignals.filter((c) => Number(c.current_pnl_net_pct) > 0).length;
  const liveWinRatePct = closedSignals.length > 0 ? +((wins / closedSignals.length) * 100).toFixed(1) : null;
  const avgNetPnlPct = closedSignals.length > 0
    ? +(closedSignals.reduce((a, b) => a + Number(b.current_pnl_net_pct || 0), 0) / closedSignals.length).toFixed(2)
    : null;

  return {
    success: true,
    generatedAt: new Date().toISOString(),
    summary: {
      openCount: openSignals.length,
      closedCount: closedSignals.length,
      winsCount: wins,
      liveWinRatePct,
      avgNetPnlPct,
    },
    openSignals,
    closedSignals,
  };
}

export function exportEmpiricalDotTrackerSnapshot(options = {}) {
  const outputPath = options.outputPath || DEFAULT_TRACKER_PATH;
  const tracker = getEmpiricalDotTrackerSummary(options);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  atomicWriteFileSync(outputPath, JSON.stringify(tracker));
  return {
    outputPath,
    openCount: tracker.summary.openCount,
    closedCount: tracker.summary.closedCount,
    liveWinRatePct: tracker.summary.liveWinRatePct,
  };
}
