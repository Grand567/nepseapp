// proxy/utils/empiricalDotsService.mjs
// Memory-safe backend service compiling the 6-year Empirical Dot Predictor (Combo B3/A1 + H2 Stealth Radar)
// directly from SQLite (daily_stock_summary, scrip_fundamentals, scrip_corporate_actions, daily_broker_ledger)
// plus multi-source NEPSE index candles (SQLite + 6Y gzip archive + baseline + last_known_market + cross-sectional proxy).

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { db as defaultDb } from '../db/ledgerStore.js';
import { calculateNepseNetReturn } from '../db/signalTrackerStore.js';
import { loadLocalNepseIndexHistory } from './nepseIndexFallback.mjs';
import { atomicWriteFileSync } from './snapshotGuard.mjs';
import { getEvaluatedPromoterLockinList } from './promoterLockinEngine.mjs';
import { evaluateFundamentalFreshness } from './liveFundamentalsFetcher.mjs';
import {
  detectDefendingBrokerFlip,
  detectExtremeCapitulationSqueeze,
  evaluateCorporateSwapParity,
} from './capitulationAndFlipDetector.mjs';
import { getTelegramStatus, sendTelegramMessage, sendTelegramExitAlert } from '../telegramNotifier.mjs';
import { isPureNepseEquity } from '../../src/utils/nepseEquityFilter.js';
import { adjustPricesForCorporateActions } from '../../src/utils/priceAdjustment.js';
import { bsToAd } from '../../src/utils/bikramSambat.js';
import { formatNptDateIso } from '../../src/utils/nepseCalendar.js';
import { calculateEMA } from '../../src/utils/indicators.js';
import { evaluateEmpiricalStockPrediction } from '../../src/utils/empiricalDotPredictor.js';
import {
  SSD_PURE_TRACK_MIN_PCT,
  computeFastGateMa20,
  computeLeaveOneOutSectorRet10,
  computeStockSupplyDemandFeatures,
  rankCrossSectionalSupplyDemand,
} from '../../src/utils/supplyDemandAlpha.js';

const ENGINE_REVISION = 'combo-b3-a1-ssd-v2';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

const DEFAULT_BROKER_ALLTIME_DIR = path.join(ROOT_DIR, 'proxy', 'data', 'broker_alltime');
const DEFAULT_DIVIDENDS_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'nepse_all_dividends.json');
const DEFAULT_NEPSE_BASELINE_PATH = path.join(ROOT_DIR, 'src', 'data', 'nepse_index_baseline.json');
const DEFAULT_HISTORY_ARCHIVE_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'nepse-6year-market-history.json.gz');
const DEFAULT_LAST_KNOWN_MARKET_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'last_known_market.json');
const DEFAULT_SNAPSHOT_PATH = path.join(ROOT_DIR, 'public', 'data', 'empirical_dots_latest.json');
const DEFAULT_TRACKER_PATH = path.join(ROOT_DIR, 'public', 'data', 'empirical_dots_tracker.json');
const SHORT_TERM_CGT_RATE = 0.05; // Canonical FY 2082/83 statutory short-term CGT (5.0%)

const SNAPSHOT_TTL_MS = 10 * 60 * 1000;
let _snapshotCache = { key: '', expiresAt: 0, data: null };
const _ledgerColCache = new WeakMap();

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

/**
 * Computes 5-session broker churn % (matched two-way broker volume / total buy volume)
 * and top-3 net buyer accumulation share % (NB3) from a stock's dailyRollup.
 * Validated in 4Y portfolio backtest: Churn < 35% cuts Dots #8 MaxDD from -16.4% to -10.9%
 * and lifts 4Y WR from 64.5% -> 70.8% (2026 WR: 62.5% -> 76.2%).
 */
export function compute5dBrokerChurnMetrics(dailyRollup, asOfDate = null) {
  if (!dailyRollup || typeof dailyRollup !== 'object') {
    return { brokerChurn5dPct: null, nb3_5dPct: null, sessionsUsed: 0 };
  }
  const dates = Object.keys(dailyRollup)
    .filter((d) => (!asOfDate || d <= asOfDate) && dailyRollup[d] && Object.keys(dailyRollup[d]).length > 0)
    .sort()
    .slice(-5);
  if (dates.length < 3) {
    return { brokerChurn5dPct: null, nb3_5dPct: null, sessionsUsed: dates.length };
  }
  const agg = new Map();
  for (const dt of dates) {
    const dayObj = dailyRollup[dt];
    for (const [bid, arr] of Object.entries(dayObj || {})) {
      const bq = Number(arr?.[0] ?? arr?.buyQty ?? 0) || 0;
      const sq = Number(arr?.[1] ?? arr?.sellQty ?? 0) || 0;
      const prev = agg.get(bid) || [0, 0];
      prev[0] += bq;
      prev[1] += sq;
      agg.set(bid, prev);
    }
  }
  let totalBuy = 0;
  let matchedVol = 0;
  const nets = [];
  for (const [bq, sq] of agg.values()) {
    totalBuy += bq;
    matchedVol += bq < sq ? bq : sq;
    nets.push(bq - sq);
  }
  if (totalBuy <= 0) {
    return { brokerChurn5dPct: null, nb3_5dPct: null, sessionsUsed: dates.length };
  }
  nets.sort((a, b) => b - a);
  const top3Net = Math.max(0, nets[0] || 0) + Math.max(0, nets[1] || 0) + Math.max(0, nets[2] || 0);
  return {
    brokerChurn5dPct: +Math.min(100, (matchedVol / totalBuy) * 100).toFixed(1),
    nb3_5dPct: +Math.min(100, (top3Net / totalBuy) * 100).toFixed(1),
    sessionsUsed: dates.length,
  };
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (_) {}
  return fallback;
}

function readGzipJsonSafe(filePath, fallback = null) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      return JSON.parse(zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8'));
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
      SELECT symbol, sector, fiscal_quarter, eps_ttm, roe_pct, npl_pct, car_pct
      FROM scrip_fundamentals
    `).all();
    for (const r of rows) {
      const sym = sanitizeSymbol(r.symbol);
      if (sym) fundMap[sym] = r;
    }
  } catch (_) {}
  return fundMap;
}

function loadNepseCandlesAndRegime(
  db,
  nepseBaselinePath,
  lookbackSessions,
  asOfDate,
  historyArchivePath = DEFAULT_HISTORY_ARCHIVE_PATH,
  lastKnownMarketPath = DEFAULT_LAST_KNOWN_MARKET_PATH
) {
  const merged = new Map();
  const upsert = (bar) => {
    const dt = String(bar?.date || bar?.d || '').slice(0, 10);
    const close = Number(bar?.close ?? bar?.c ?? 0);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dt) || close <= 0) return;
    if (asOfDate && dt > asOfDate) return;
    merged.set(dt, {
      date: dt,
      open: Number(bar?.open ?? bar?.o ?? close) || close,
      high: Number(bar?.high ?? bar?.h ?? close) || close,
      low: Number(bar?.low ?? bar?.l ?? close) || close,
      close,
      volume: Number(bar?.volume ?? bar?.v ?? 0) || 0,
    });
  };

  // 1. Static baseline JSON (oldest fallback base)
  const fallback = loadLocalNepseIndexHistory({
    length: lookbackSessions,
    baselinePath: nepseBaselinePath,
    lastKnownMarketPath,
  });
  for (const b of fallback) upsert(b);

  // 2. 6-year gzip archive NEPSE bars (only when baseline lacks sufficient bars or a custom fixture archive is passed,
  //    avoiding a +200MB RSS decompression spike on 512MB Render containers)
  const needsArchiveFallback =
    historyArchivePath !== DEFAULT_HISTORY_ARCHIVE_PATH ||
    merged.size < Math.min(220, lookbackSessions);
  if (needsArchiveFallback) {
    const gz = readGzipJsonSafe(historyArchivePath, null);
    const gzNepse = gz?.stocks?.NEPSE;
    if (Array.isArray(gzNepse)) {
      for (const b of gzNepse.slice(-Math.max(lookbackSessions, 300))) upsert(b);
    }
  }

  // 3. SQLite official NEPSE rows (highest precedence if populated)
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
    const dbRows = (asOfDate ? db.prepare(sql).all(asOfDate, lookbackSessions) : db.prepare(sql).all(lookbackSessions)).reverse();
    for (const b of dbRows) upsert(b);
  } catch (_) {}

  const candles = Array.from(merged.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-Math.max(lookbackSessions, 220));

  return computeRegimeFromNepseCandles(candles);
}

function computeRegimeFromNepseCandles(candles = []) {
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

function appendMissingTrailingIndexBars(nepseCandles = [], stockSeries = []) {
  if (!Array.isArray(nepseCandles) || nepseCandles.length === 0 || !Array.isArray(stockSeries) || stockSeries.length === 0) {
    return nepseCandles;
  }
  const existingDates = new Set(nepseCandles.map((c) => c.date));
  const lastIdxDate = nepseCandles[nepseCandles.length - 1].date;
  const dateRets = new Map();

  for (const item of stockSeries) {
    const bars = item.adjusted || [];
    for (let k = Math.max(1, bars.length - 10); k < bars.length; k++) {
      const dt = bars[k].date;
      if (dt <= lastIdxDate || existingDates.has(dt)) continue;
      if (bars[k - 1].close > 0 && bars[k].turnover >= 500000) {
        const ret = (bars[k].close - bars[k - 1].close) / bars[k - 1].close;
        if (Math.abs(ret) <= 0.16) {
          let arr = dateRets.get(dt);
          if (!arr) { arr = []; dateRets.set(dt, arr); }
          arr.push(ret);
        }
      }
    }
  }

  const out = [...nepseCandles];
  const extraDates = Array.from(dateRets.keys()).sort();
  for (const dt of extraDates) {
    const rets = dateRets.get(dt);
    if (!rets || rets.length < 1) continue;
    const avgRet = rets.reduce((a, b) => a + b, 0) / rets.length;
    const prevClose = out[out.length - 1].close;
    const proxyClose = +(prevClose * (1 + avgRet)).toFixed(2);
    out.push({
      date: dt,
      open: prevClose,
      high: Math.max(prevClose, proxyClose),
      low: Math.min(prevClose, proxyClose),
      close: proxyClose,
      volume: 0,
      isProxyExtension: true,
    });
  }
  return out;
}

function inspectBrokerLedgerSchema(db) {
  if (_ledgerColCache.has(db)) return _ledgerColCache.get(db);
  let info = { tradesCol: 'buy_trades', hasQuarantineCol: true };
  try {
    const cols = new Set(db.prepare('PRAGMA table_info(daily_broker_ledger)').all().map((c) => c.name));
    const tradesCol = cols.has('buy_trades') ? 'buy_trades' : (cols.has('trades_count') ? 'trades_count' : '0');
    info = { tradesCol, hasQuarantineCol: cols.has('is_quarantined') };
  } catch (_) {}
  _ledgerColCache.set(db, info);
  return info;
}

function loadRecentDailyRollup(symbol, brokerAllTimeDir, db, brokerLookbackDates, asOfDate) {
  const trimmed = {};

  // 1. Query SQLite daily_broker_ledger FIRST (avoids parsing 422MB of broker_alltime/*.json on 512MB Render)
  try {
    const { tradesCol, hasQuarantineCol } = inspectBrokerLedgerSchema(db);
    const qClause = hasQuarantineCol ? ' AND is_quarantined = 0' : '';
    const tradesSelect = tradesCol === '0' ? '0 as trades_cnt' : `${tradesCol} as trades_cnt`;
    const dateFilter = asOfDate ? ' AND trade_date <= ?' : '';
    const sql = `
      SELECT trade_date, broker_id, buy_vol, sell_vol, buy_amt, sell_amt, ${tradesSelect}
      FROM daily_broker_ledger
      WHERE symbol = ?${qClause}${dateFilter}
        AND trade_date >= (
          SELECT MIN(d) FROM (
            SELECT DISTINCT trade_date AS d
            FROM daily_broker_ledger
            WHERE symbol = ?${qClause}${dateFilter}
            ORDER BY trade_date DESC
            LIMIT ?
          )
        )`;
    const rows = asOfDate
      ? db.prepare(sql).all(symbol, asOfDate, symbol, asOfDate, brokerLookbackDates)
      : db.prepare(sql).all(symbol, symbol, brokerLookbackDates);
    for (const r of rows) {
      const dt = String(r.trade_date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) continue;
      (trimmed[dt] ||= {})[String(r.broker_id)] = [
        Number(r.buy_vol || 0),
        Number(r.sell_vol || 0),
        Number(r.buy_amt || 0),
        Number(r.sell_amt || 0),
        Number(r.trades_cnt || 0),
      ];
    }
  } catch (_) {}

  // 2. Only fall back to broker_alltime/*.json when SQLite has fewer than 40 sessions for this symbol
  const sqliteDatesCount = Object.keys(trimmed).length;
  if (sqliteDatesCount < Math.min(40, brokerLookbackDates)) {
    const filePath = path.join(brokerAllTimeDir, `${symbol}.json`);
    const payload = readJsonSafe(filePath, null);
    if (payload && payload.dailyRollup && typeof payload.dailyRollup === 'object') {
      const dates = Object.keys(payload.dailyRollup)
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && (!asOfDate || d <= asOfDate))
        .sort()
        .slice(-brokerLookbackDates);
      for (const d of dates) {
        if (!trimmed[d]) {
          trimmed[d] = payload.dailyRollup[d];
        }
      }
    }
  }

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
    historyArchivePath = DEFAULT_HISTORY_ARCHIVE_PATH,
    lastKnownMarketPath = DEFAULT_LAST_KNOWN_MARKET_PATH,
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

  let nepse = loadNepseCandlesAndRegime(db, nepseBaselinePath, lookbackSessions, asOfDate, historyArchivePath, lastKnownMarketPath);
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

  // Ensure NEPSE index candles extend to maxSessionDate using cross-sectional proxy when lagging
  const extendedNepseCandles = appendMissingTrailingIndexBars(nepse.candles, stockSeries);
  if (extendedNepseCandles.length !== nepse.candles.length) {
    nepse = computeRegimeFromNepseCandles(extendedNepseCandles);
  }

  const sectorAlphaMap = {};
  for (const [sec, arr] of Object.entries(sectorRet20)) {
    const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
    sectorAlphaMap[sec] = Number((avg - nepse.idxRet20).toFixed(2));
  }

  const staleCutoffMs = maxSessionDate ? new Date(`${maxSessionDate}T00:00:00Z`).getTime() - (14 * 86400 * 1000) : 0;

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

  const nepseCloseMap = new Map(nepse.candles.map((c) => [c.date, c.close]));

  const allPredictions = [];
  const stocksMap = {};
  const counts = {
    scannedCount: 0,
    aPlusCount: 0,
    strongBuyCount: 0,
    buySetupCount: 0,
    stealthRadarCount: 0,
    watchCount: 0,
    exitDistributionCount: 0,
    trapWarningCount: 0,
    avoidCount: 0,
    ssdGatedOutCount: 0,
    ssdTrackCount: 0,
  };

  // Pre-filter active non-stale equities & preload broker rollups once for both S_SD & Dots
  const activeItems = [];
  const rollupBySym = new Map();
  for (const item of stockSeries) {
    const lastDate = item.adjusted[item.adjusted.length - 1].date;
    if (staleCutoffMs > 0 && new Date(`${lastDate}T00:00:00Z`).getTime() < staleCutoffMs) {
      continue;
    }
    const dailyRollup = loadRecentDailyRollup(item.sym, brokerAllTimeDir, db, brokerLookbackDates, asOfDate);
    rollupBySym.set(item.sym, dailyRollup);
    activeItems.push(item);
  }

  // Compute FastGate_MA20 macro exposure + cross-sectional S_SD ranks across active pure equities
  const fastGateRaw = computeFastGateMa20(activeItems, asOfDate || maxSessionDate || null);
  const sectorRet10Map = computeLeaveOneOutSectorRet10(activeItems, asOfDate || maxSessionDate || null);
  const ssdFeatureList = activeItems.map((item) =>
    computeStockSupplyDemandFeatures({
      symbol: item.sym,
      candles: item.adjusted,
      dailyRollup: rollupBySym.get(item.sym) || {},
      mktIdxByDate: fastGateRaw.mktIdxByDate,
      sectorRet10d: sectorRet10Map.get(item.sym) ?? 0,
      asOfDate: asOfDate || maxSessionDate || null,
    })
  );
  const ssdRankMap = rankCrossSectionalSupplyDemand(ssdFeatureList);
  const { mktIdxByDate: _dropIdxMap, ...fastGatePublic } = fastGateRaw;

  for (const item of activeItems) {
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

    const dailyRollup = rollupBySym.get(item.sym) || {};
    const churn5d = compute5dBrokerChurnMetrics(dailyRollup, asOfDate || maxSessionDate || null);
    const ssdRank = ssdRankMap.get(item.sym) || null;
    const effectiveAsOf = asOfDate || maxSessionDate || null;
    const fundFresh = evaluateFundamentalFreshness(item.fund.fiscal_quarter, effectiveAsOf);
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
        fiscalQuarter: fundFresh.fiscalQuarter,
        ageDays: fundFresh.ageDays,
        ageMonths: fundFresh.ageMonths,
        isStale: fundFresh.isStale,
        freshnessLabel: fundFresh.label,
      },
      sectorAlpha20Pct: sectorAlphaMap[item.sector] ?? 0,
      marketRegime: nepse.marketRegime,
      promoterLockIn: lockinMap.get(item.sym) || null,
      repeatDefyCount,
      ssdRank,
      fastGate: fastGatePublic,
    });

    const brokerFlip = detectDefendingBrokerFlip(dailyRollup, { asOfDate: effectiveAsOf });
    if (brokerFlip?.flipped && brokerFlip.warning) {
      if (!pred.distributionExit) {
        pred.distributionExit = { shouldExit: false, reasons: [], softWarnings: [] };
      }
      if (!Array.isArray(pred.distributionExit.softWarnings)) {
        pred.distributionExit.softWarnings = [];
      }
      pred.distributionExit.softWarnings.push(brokerFlip.warning);
    }

    const avgTurn20 = Number(pred.price?.avgTurnover20 || 0);
    const squeezeWatch = detectExtremeCapitulationSqueeze({
      symbol: item.sym,
      candles: item.adjusted,
      brokerFlip,
      avgTurnover20: avgTurn20,
    });

    const record = {
      ...pred,
      sector: item.sector,
      sectorAlpha20Pct: sectorAlphaMap[item.sector] ?? 0,
      brokerChurn5dPct: churn5d.brokerChurn5dPct,
      nb3_5dPct: churn5d.nb3_5dPct,
      brokerFlip,
      extremeSqueeze: squeezeWatch,
      swapParity: null,
    };

    counts.scannedCount += 1;
    if (record.ssd?.gatedFromStrongBuy) counts.ssdGatedOutCount += 1;
    if (record.convictionTier === 'A+') counts.aPlusCount += 1;
    if (record.isStealthRadar) counts.stealthRadarCount += 1;
    if (record.isTrapSpike) counts.trapWarningCount += 1;

    if (record.stance === 'STRONG_BUY') counts.strongBuyCount += 1;
    else if (record.stance === 'BUY_SETUP') counts.buySetupCount += 1;
    else if (record.stance === 'WATCH') counts.watchCount += 1;
    else if (record.stance === 'EXIT_DISTRIBUTION') counts.exitDistributionCount += 1;
    else counts.avoidCount += 1;

    stocksMap[item.sym] = record;
    allPredictions.push(record);
  }

  allPredictions.sort((a, b) => {
    const stanceDiff = (STANCE_RANK[b.stance] ?? 0) - (STANCE_RANK[a.stance] ?? 0);
    const wrDiff = (Number(b.historicalWinRatePct) || 0) - (Number(a.historicalWinRatePct) || 0);
    const ssdDiff = (Number(b.ssd?.ssdPct) || 0) - (Number(a.ssd?.ssdPct) || 0);
    const bScore = b.blendedScore ?? b.dotScore ?? 0;
    const aScore = a.blendedScore ?? a.dotScore ?? 0;
    return stanceDiff || wrDiff || ssdDiff || (bScore - aScore);
  });

  // Build Clean S_SD 20d Momentum Top-10 Track (#9: S_SD >= 85th pct, liquid >= NPR 2M/day, non-circuit, excl. Dots AVOID/EXIT_DISTRIBUTION/TrapSpike)
  const isCleanDots = (r) => {
    const p = stocksMap[r.symbol];
    return !p || (p.stance !== 'AVOID' && p.stance !== 'EXIT_DISTRIBUTION' && !p.isTrapSpike);
  };
  const ssdCandidatesAll = Array.from(ssdRankMap.values()).filter(
    (r) => r.isPureSsdEligible && Number.isFinite(Number(r.ssdPct)) && Number.isFinite(Number(r.ssdRaw))
  );
  const ssdHighPool = ssdCandidatesAll.filter((r) => r.ssdPct >= SSD_PURE_TRACK_MIN_PCT);
  const ssdHighClean = ssdHighPool.filter(isCleanDots);
  const ssdAllClean = ssdCandidatesAll.filter(isCleanDots);
  counts.ssdAvoidFilteredCount = ssdHighPool.length - ssdHighClean.length;
  const ssdPool = ssdHighClean.length > 0 ? ssdHighClean : (ssdAllClean.length > 0 ? ssdAllClean : ssdCandidatesAll);
  const ssdMomentumTop10 = ssdPool
    .sort((a, b) => (b.ssdPct - a.ssdPct) || (b.ssdRaw - a.ssdRaw))
    .slice(0, 10)
    .map((r, idx) => {
      const pred = stocksMap[r.symbol] || {};
      const ltp = Number(pred.ltp || r.ltp || 0);
      return {
        rank: idx + 1,
        symbol: r.symbol,
        sector: pred.sector || 'Equity',
        ltp,
        ssdPct: r.ssdPct,
        ssdRaw: r.ssdRaw,
        avgTurnover20: r.avgTurnover20,
        dotScore: pred.dotScore ?? 0,
        stance: pred.stance || 'WATCH',
        convictionTier: pred.convictionTier || 'WATCH',
        historicalWinRatePct: pred.historicalWinRatePct ?? null,
        matchedPatterns: pred.matchedPatterns || [],
        components: r.components,
        tradePlan: {
          entryPrice: ltp,
          gapCapPrice: +(ltp * 1.018).toFixed(2),
          holdDays: 20,
          exitStyle: 'FIXED_20D_HOLD',
          t2LockSessions: 2,
        },
      };
    });
  counts.ssdTrackCount = ssdMomentumTop10.length;

  const topSignals = allPredictions.filter((p) => p.stance === 'STRONG_BUY' || p.stance === 'BUY_SETUP');
  const tierBSsd85 = topSignals.filter((p) => p.stance === 'BUY_SETUP' && Number(p.ssd?.ssdPct || 0) >= 85);
  counts.tierBSsd85Count = tierBSsd85.length;
  const stealthRadar = allPredictions
    .filter((p) => p.isStealthRadar && p.stance !== 'EXIT_DISTRIBUTION' && p.stance !== 'AVOID')
    .sort((a, b) => (b.broker?.bcr3Net3Pct ?? 0) - (a.broker?.bcr3Net3Pct ?? 0))
    .slice(0, 20);
  const watchList = allPredictions
    .filter((p) => p.stance === 'WATCH' && (p.isStealthRadar || p.dotScore >= 58))
    .sort((a, b) => (Number(b.isStealthRadar) - Number(a.isStealthRadar)) || (b.dotScore - a.dotScore))
    .slice(0, 20);
  const distributionWarnings = allPredictions
    .filter((p) => p.stance === 'EXIT_DISTRIBUTION')
    .sort((a, b) => (a.broker?.bcr3Net10Pct ?? 0) - (b.broker?.bcr3Net10Pct ?? 0))
    .slice(0, 25);
  // Annotate active merger/acquisition swap parity traps across scanned stocks
  for (const record of allPredictions) {
    const swap = evaluateCorporateSwapParity(
      record.symbol,
      record.ltp,
      (sym) => stocksMap[sym]?.ltp ?? null
    );
    if (swap) {
      record.swapParity = swap;
      if (swap.isOverParityTrap && swap.warning) {
        if (!record.distributionExit) {
          record.distributionExit = { shouldExit: false, reasons: [], softWarnings: [] };
        }
        if (!Array.isArray(record.distributionExit.softWarnings)) {
          record.distributionExit.softWarnings = [];
        }
        record.distributionExit.softWarnings.push(swap.warning);
      }
    }
  }

  // Read-only experimental watchlist for extreme forced-exhaustion squeezes (NEVER in topSignals)
  const extremeSqueezeWatchlist = allPredictions
    .filter((p) => p.extremeSqueeze?.isSqueezeWatch)
    .map((p) => ({
      ...p.extremeSqueeze,
      swapParity: p.swapParity || null,
      stance: p.stance,
      earningsBadge: p.earningsBadge,
    }))
    .sort((a, b) => (a.worstRet3dPct - b.worstRet3dPct))
    .slice(0, 15);
  counts.extremeSqueezeWatchCount = extremeSqueezeWatchlist.length;

  const trapWarnings = allPredictions
    .filter((p) => p.isTrapSpike)
    .sort((a, b) => (b.price?.dayRetPct ?? 0) - (a.price?.dayRetPct ?? 0))
    .slice(0, 20);

  const snapshot = {
    success: true,
    modelVersion: 'empirical-dots-v1',
    engineRevision: ENGINE_REVISION,
    asOfDate: maxSessionDate || (nepse.candles[nepse.candles.length - 1]?.date || null),
    generatedAt: new Date().toISOString(),
    marketRegime: nepse.marketRegime,
    fastGate: fastGatePublic,
    nepseClose: nepse.lastClose || null,
    nepseRet20Pct: nepse.idxRet20,
    summary: counts,
    topSignals,
    tierBSsd85,
    ssdMomentumTop10,
    stealthRadar,
    watchList,
    distributionWarnings,
    trapWarnings,
    extremeSqueezeWatchlist,
    stocks: stocksMap,
  };

  if (isDefaultDb) {
    _snapshotCache = { key: cacheKey, expiresAt: Date.now() + SNAPSHOT_TTL_MS, data: snapshot };
  }

  return snapshot;
}

export function getEmpiricalDotsSnapshotWithFallback(options = {}) {
  const staticPath = options.staticFallbackPath || DEFAULT_SNAPSHOT_PATH;
  const canUseStaticFastPath =
    !options.forceRefresh &&
    !options.db &&
    !options.brokerAllTimeDir &&
    !options.asOfDate;

  if (canUseStaticFastPath) {
    const cacheKey = `latest:${DEFAULT_BROKER_ALLTIME_DIR}`;
    if (_snapshotCache.data && _snapshotCache.key === cacheKey && _snapshotCache.expiresAt > Date.now()) {
      return { ..._snapshotCache.data, source: 'memory_cache' };
    }
    const staticSnap = readJsonSafe(staticPath, null);
    if (
      staticSnap &&
      staticSnap.success &&
      staticSnap.engineRevision === ENGINE_REVISION &&
      Number(staticSnap.summary?.scannedCount || 0) > 0 &&
      staticSnap.stocks
    ) {
      let dbLatestDate = null;
      try {
        const row = defaultDb.prepare(`SELECT MAX(trade_date) as d FROM daily_stock_summary WHERE is_quarantined = 0 AND close_price > 0 AND symbol != 'NEPSE'`).get();
        dbLatestDate = row?.d || null;
      } catch (_) {}
      if (!dbLatestDate || String(staticSnap.asOfDate || '') >= String(dbLatestDate)) {
        _snapshotCache = { key: cacheKey, expiresAt: Date.now() + SNAPSHOT_TTL_MS, data: staticSnap };
        return { ...staticSnap, source: 'static_eod_snapshot' };
      }
    }
  }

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

  const snapshot = (options.staticFallbackPath || (!options.db && !options.brokerAllTimeDir && !options.asOfDate))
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
    stealthRadarCount: snapshot.stealthRadar.length,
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

  const extraCols = [
    ['target_price', 'REAL DEFAULT 0'],
    ['trail_arm_price', 'REAL DEFAULT 0'],
    ['trail_drop_pct', 'REAL DEFAULT 4.5'],
    ['stop_loss_price', 'REAL DEFAULT 0'],
    ['max_hold_days', 'INTEGER DEFAULT 45'],
    ['use_be_ratchet', 'INTEGER DEFAULT 0'],
    ['breakeven_arm_price', 'REAL DEFAULT 0'],
    ['breakeven_stop_price', 'REAL DEFAULT 0'],
    ['last_reconcile_date', 'TEXT'],
    ['dip_limit_price', 'REAL DEFAULT 0'],
    ['dip_filled', 'INTEGER DEFAULT 0'],
    ['dip_pnl_net_pct', 'REAL DEFAULT 0'],
  ];
  try {
    const existing = new Set(activeDb.prepare('PRAGMA table_info(empirical_dot_signals)').all().map((c) => c.name));
    for (const [col, def] of extraCols) {
      if (!existing.has(col)) {
        try { activeDb.exec(`ALTER TABLE empirical_dot_signals ADD COLUMN ${col} ${def};`); } catch (_) {}
      }
    }
  } catch (_) {}
}

/**
 * Daily NPT-anchored state-machine reconciler for Empirical Dot Predictor positions:
 *  - Opens new OPEN positions strictly for STRONG_BUY setups (Combo B3 A+ & Combo A1 A)
 *  - Enforces NEPSE T+2 Demat lock (no exits before sessions_held >= 3)
 *  - Computes net P&L via NEPSE tiered brokerage + SEBON + Rs 25 DP + 5.0% short-term CGT
 *  - Respects per-trade Combo B3 (+15% / +8.5%->-4.5% trail / -9% SL / 45d) or Combo A1 (+18% / +10%->-5% trail / -9% SL / 50d) targets
 */
export function reconcileEmpiricalDotSignals(options = {}) {
  const activeDb = options.db || defaultDb;
  ensureEmpiricalDotSignalsTable(activeDb);

  const snapshot = options.snapshot || buildEmpiricalDotsSnapshot(options);
  const asOfDate = snapshot?.asOfDate || formatNptDateIso(new Date());
  const nowIso = new Date().toISOString();
  const opened = [];
  const closed = [];
  const ratchetArmedEvents = [];

  const openRows = activeDb.prepare(`SELECT * FROM empirical_dot_signals WHERE status = 'OPEN'`).all();
  const openSymbolSet = new Set(openRows.map((r) => r.symbol));

  const stmtUpdateOpen = activeDb.prepare(`
    UPDATE empirical_dot_signals
    SET peak_price = ?, current_price = ?, current_pnl_net_pct = ?, sessions_held = ?,
        be_ratchet_armed = ?, trail_armed = ?, dip_filled = ?, dip_pnl_net_pct = ?, last_reconcile_date = ?, updated_at = ?
    WHERE id = ?
  `);
  const stmtClose = activeDb.prepare(`
    UPDATE empirical_dot_signals
    SET status = ?, peak_price = ?, current_price = ?, current_pnl_net_pct = ?, sessions_held = ?,
        be_ratchet_armed = ?, trail_armed = ?, dip_filled = ?, dip_pnl_net_pct = ?, exit_date = ?, exit_price = ?, exit_reason = ?, last_reconcile_date = ?, updated_at = ?
    WHERE id = ?
  `);

  for (const row of openRows) {
    const pred = snapshot?.stocks?.[row.symbol];
    if (!pred || !Number.isFinite(Number(pred.ltp)) || Number(pred.ltp) <= 0) continue;

    const ltp = Number(pred.ltp);
    const entry = Number(row.entry_price);
    const peak = Math.max(Number(row.peak_price || entry), ltp);
    const prevReconcileDate = row.last_reconcile_date || row.updated_at?.slice(0, 10) || row.entry_date;
    const sessionsHeld = asOfDate > row.entry_date
      ? Number(row.sessions_held || 0) + (asOfDate > prevReconcileDate ? 1 : 0)
      : Number(row.sessions_held || 0);

    const plan = pred.tradePlan || {};
    const tpPrice = Number(row.target_price) > 0 ? Number(row.target_price) : (Number(plan.targetPrice) > 0 ? Number(plan.targetPrice) : +(entry * 1.15).toFixed(2));
    const trailArmPrice = Number(row.trail_arm_price) > 0 ? Number(row.trail_arm_price) : (Number(plan.trailArmPrice) > 0 ? Number(plan.trailArmPrice) : +(entry * 1.085).toFixed(2));
    const trailDropPct = Number(row.trail_drop_pct) > 0 ? Number(row.trail_drop_pct) : (Number(plan.trailDropPct) > 0 ? Number(plan.trailDropPct) : 4.5);
    const slPrice = Number(row.stop_loss_price) > 0 ? Number(row.stop_loss_price) : (Number(plan.stopLossPrice) > 0 ? Number(plan.stopLossPrice) : +(entry * 0.91).toFixed(2));
    const maxHoldDays = Number(row.max_hold_days) > 0 ? Number(row.max_hold_days) : (Number(plan.maxHoldDays) > 0 ? Number(plan.maxHoldDays) : 45);
    const useRatchet = Number(row.use_be_ratchet) === 1 || Boolean(plan.useBreakevenRatchet);
    const beArmPrice = Number(row.breakeven_arm_price) > 0 ? Number(row.breakeven_arm_price) : (Number(plan.breakevenArmPrice) > 0 ? Number(plan.breakevenArmPrice) : +(entry * 1.075).toFixed(2));
    const beStopPrice = Number(row.breakeven_stop_price) > 0 ? Number(row.breakeven_stop_price) : (Number(plan.breakevenStopPrice) > 0 ? Number(plan.breakevenStopPrice) : +(entry * 1.015).toFixed(2));

    let beArmed = Number(row.be_ratchet_armed || 0);
    if (useRatchet && !beArmed && peak >= beArmPrice) {
      beArmed = 1;
      ratchetArmedEvents.push({ symbol: row.symbol, entryPrice: entry, peakPrice: peak, breakevenStop: +beStopPrice.toFixed(2) });
    }
    const trailArmed = Number(row.trail_armed || 0) || (peak >= trailArmPrice ? 1 : 0);
    const netPnlPct = calculateNepseNetReturn(entry, ltp, 200000, SHORT_TERM_CGT_RATE).netReturnPct;
    const dipLimitPx = Number(row.dip_limit_price) > 0 ? Number(row.dip_limit_price) : +(entry * 0.985).toFixed(2);
    const dayLow = Number(pred.price?.low || ltp);
    const dipFilled = Number(row.dip_filled || 0) || (sessionsHeld === 1 && dayLow > 0 && dayLow <= dipLimitPx ? 1 : 0);
    const dipPnlNetPct = dipFilled
      ? calculateNepseNetReturn(dipLimitPx, ltp, 200000, SHORT_TERM_CGT_RATE).netReturnPct
      : 0;

    let closeStatus = null;
    let closeReason = null;

    if (sessionsHeld >= 3) {
      if (ltp >= tpPrice) {
        closeStatus = 'CLOSED_TP';
        closeReason = `Target Profit (Rs. ${tpPrice.toFixed(1)}) reached`;
      } else if (trailArmed && ltp <= peak * (1 - trailDropPct / 100)) {
        closeStatus = 'CLOSED_TRAIL';
        closeReason = `Trailing stop (-${trailDropPct}% from peak Rs. ${peak.toFixed(1)}) triggered`;
      } else if (useRatchet && beArmed && ltp <= beStopPrice) {
        closeStatus = 'CLOSED_BE_RATCHET';
        closeReason = `Breakeven Ratchet (Rs. ${beStopPrice.toFixed(1)}) triggered`;
      } else if (ltp <= slPrice) {
        closeStatus = 'CLOSED_SL';
        closeReason = `Stop-Loss (Rs. ${slPrice.toFixed(1)}) triggered`;
      } else if (pred.distributionExit?.shouldExit) {
        closeStatus = 'CLOSED_WHALE_EXIT';
        closeReason = (pred.distributionExit.reasons || ['Institutional whale distribution detected']).join(' • ');
      } else if (sessionsHeld >= maxHoldDays) {
        closeStatus = 'CLOSED_TIMEOUT';
        closeReason = `${maxHoldDays}-session maximum hold horizon reached`;
      }
    }

    if (closeStatus) {
      stmtClose.run(closeStatus, peak, ltp, netPnlPct, sessionsHeld, beArmed, trailArmed, dipFilled, dipPnlNetPct, asOfDate, ltp, closeReason, asOfDate, nowIso, row.id);
      closed.push({ ...row, status: closeStatus, peak_price: peak, current_price: ltp, current_pnl_net_pct: netPnlPct, dip_filled: dipFilled, dip_pnl_net_pct: dipPnlNetPct, exit_date: asOfDate, exit_price: ltp, exit_reason: closeReason });
      openSymbolSet.delete(row.symbol);
    } else {
      stmtUpdateOpen.run(peak, ltp, netPnlPct, sessionsHeld, beArmed, trailArmed, dipFilled, dipPnlNetPct, asOfDate, nowIso, row.id);
    }
  }

  const stmtInsert = activeDb.prepare(`
    INSERT INTO empirical_dot_signals (
      symbol, entry_date, entry_price, chase_cap_price, matched_patterns, conviction_tier,
      market_regime, dot_score, sector, status, peak_price, current_price, current_pnl_net_pct,
      sessions_held, be_ratchet_armed, trail_armed, last_reconcile_date, updated_at,
      target_price, trail_arm_price, trail_drop_pct, stop_loss_price, max_hold_days,
      use_be_ratchet, breakeven_arm_price, breakeven_stop_price, dip_limit_price, dip_filled, dip_pnl_net_pct
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)
  `);

  const maxDotsSlots = Number.isFinite(Number(snapshot?.fastGate?.maxDotsSlots))
    ? Math.max(0, Number(snapshot.fastGate.maxDotsSlots))
    : 5;
  // Track #5 STRONG_BUY (priority) + #8 High-Demand Tier-B (BUY_SETUP + S_SD >= 85%, 72.1% OOS WR)
  const candidates = (snapshot?.topSignals || []).filter(
    (s) => s.stance === 'STRONG_BUY' || (s.stance === 'BUY_SETUP' && Number(s.ssd?.ssdPct || 0) >= 85)
  );

  for (const sig of candidates) {
    if (openSymbolSet.size >= maxDotsSlots) break;
    if (!sig?.symbol || openSymbolSet.has(sig.symbol) || !Number(sig.ltp)) continue;
    const entryPx = Number(sig.ltp);
    const plan = sig.tradePlan || {};
    const chaseCap = Number(plan.chaseCapPrice || +(entryPx * 1.04).toFixed(2));
    const dipLimitPx = Number(plan.dipLimitPrice || +(entryPx * 0.985).toFixed(2));
    const patternsJson = JSON.stringify(sig.matchedPatterns || []);
    const tier = sig.stance === 'BUY_SETUP' && Number(sig.ssd?.ssdPct || 0) >= 85 ? 'B-85' : (sig.convictionTier || 'A');
    const tpPx = Number(plan.targetPrice || +(entryPx * (tier === 'A+' ? 1.15 : 1.18)).toFixed(2));
    const trArmPx = Number(plan.trailArmPrice || +(entryPx * (tier === 'A+' ? 1.085 : 1.10)).toFixed(2));
    const trDrop = Number(plan.trailDropPct || (tier === 'A+' ? 4.5 : 5.0));
    const slPx = Number(plan.stopLossPrice || +(entryPx * 0.91).toFixed(2));
    const maxHold = Number(plan.maxHoldDays || (tier === 'A+' ? 45 : 50));
    const useBe = plan.useBreakevenRatchet ? 1 : 0;
    const beArmPx = Number(plan.breakevenArmPrice || +(entryPx * 1.075).toFixed(2));
    const beStopPx = Number(plan.breakevenStopPrice || +(entryPx * 1.015).toFixed(2));
    const initNetPct = calculateNepseNetReturn(entryPx, entryPx, 200000, SHORT_TERM_CGT_RATE).netReturnPct;

    stmtInsert.run(
      sig.symbol, asOfDate, entryPx, chaseCap, patternsJson, tier,
      snapshot.marketRegime || 'NEUTRAL', Number(sig.dotScore || 0), sig.sector || 'Other',
      entryPx, entryPx, initNetPct, asOfDate, nowIso,
      tpPx, trArmPx, trDrop, slPx, maxHold, useBe, beArmPx, beStopPx, dipLimitPx
    );
    openSymbolSet.add(sig.symbol);
    opened.push({
      symbol: sig.symbol,
      entryDate: asOfDate,
      entryPrice: entryPx,
      convictionTier: tier,
      matchedPatterns: sig.matchedPatterns || [],
      dotScore: sig.dotScore,
      historicalWinRatePct: sig.historicalWinRatePct,
      expectedMeanPct: sig.expectedMeanPct,
      tradePlan: plan,
    });
  }

  return { asOfDate, opened, closed, ratchetArmedEvents };
}

function escapeTgHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtNum(v, digits = 1) {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(digits) : 'N/A';
}

/**
 * Formats the highest-winrate Empirical Dot Predictor models (A+ VCP 90.9%, Combo B3 75% OOS,
 * M1 Core 79.3%, N1 Pullback, VCP All-Weather, H2 Stealth Radar) into a concise Telegram HTML briefing.
 */
export function formatEmpiricalDotsTelegramSummary(snapshot, options = {}) {
  const limit = Math.max(1, Math.min(10, Number(options.limit) || 6));
  if (!snapshot || !snapshot.success) {
    return `⚠️ <b>EMPIRICAL DOT PREDICTOR</b>\nNo empirical dot snapshot is available right now. Run EOD sync or retry shortly.`;
  }

  const asOf = escapeTgHtml(snapshot.asOfDate || 'Latest');
  const regime = escapeTgHtml(snapshot.marketRegime || 'NEUTRAL');
  const nepsePx = snapshot.nepseClose ? ` • NEPSE: ${fmtNum(snapshot.nepseClose, 2)}` : '';
  const fg = snapshot.fastGate;
  const summary = snapshot.summary || {};

  const lines = [
    `🧬 <b>EMPIRICAL DOT PREDICTOR (v3.2 • #5 Dots + #9 Clean S_SD)</b>`,
    `<i>Date: ${asOf} • Regime: ${regime}${nepsePx}</i>`,
    `<i>Scanned: ${summary.scannedCount || 0} | A+: ${summary.aPlusCount || 0} | Strong Buy: ${summary.strongBuyCount || 0} | Buy Setup: ${summary.buySetupCount || 0}</i>`,
    `──────────────────────────`,
  ];

  if (fg && fg.exposure === 0 && fg.isSufficientUniverse !== false) {
    lines.push(
      `🛡️ <b>FastGate_MA20: DEFENSIVE CASH (0%)</b> — Breadth ${fmtNum(fg.breadthMa20Pct, 1)}% (&lt;40%), Turn ${fmtNum(fg.turnoverRatio10v60, 2)}x, Index &lt; MA20. Auto-entries paused (0 slots); ranked standby below:`
    );
  } else if (fg && fg.exposure === 0.5) {
    lines.push(
      `⚖️ <b>FastGate_MA20: SELECTIVE (50%)</b> — MA20 Breadth ${fmtNum(fg.breadthMa20Pct, 1)}%, Turn ${fmtNum(fg.turnoverRatio10v60, 2)}x | Max ${fg.maxDotsSlots ?? 3} Dots / ${fg.maxSsdSlots ?? 0} S_SD slots (chop defense).`
    );
  } else if (fg && fg.exposure >= 1) {
    lines.push(
      `🟢 <b>FastGate_MA20: RISK-ON (100%)</b> — MA20 Breadth ${fmtNum(fg.breadthMa20Pct, 1)}%, Turn ${fmtNum(fg.turnoverRatio10v60, 2)}x | Max ${fg.maxDotsSlots ?? 5} Dots / ${fg.maxSsdSlots ?? 10} S_SD slots.`
    );
  }

  const allTop = Array.isArray(snapshot.topSignals) ? snapshot.topSignals : [];
  const highWinrate = allTop.filter((s) => s.convictionTier === 'A+' || s.convictionTier === 'A');
  const displayList = (highWinrate.length > 0 ? highWinrate : allTop).slice(0, limit);
  const displayedSyms = new Set(displayList.map((s) => s.symbol));

  if (displayList.length === 0) {
    lines.push(
      `🛡️ <b>Capital Preservation Active:</b> Zero scrips cleared A+ VCP (90.9% WR), Combo B3 (75.0% OOS WR), or Combo A1 gates today.`
    );
  } else {
    lines.push(
      highWinrate.length > 0
        ? `🏆 <b>HIGHEST-WINRATE SETUPS (#5 Dots + S_SD ≥ 70%):</b>`
        : `📈 <b>TOP QUALIFIED SETUPS (Tier B):</b>`
    );
    displayList.forEach((s, idx) => {
      const tier = escapeTgHtml(s.convictionTier || 'B');
      const patterns = (s.matchedPatterns || []).slice(0, 3).map(escapeTgHtml).join(', ') || 'CORE';
      const tp = s.tradePlan || {};
      const wr = fmtNum(s.historicalWinRatePct, 1);
      const mean = Number.isFinite(Number(s.expectedMeanPct)) ? `${Number(s.expectedMeanPct) >= 0 ? '+' : ''}${fmtNum(s.expectedMeanPct, 1)}%` : 'N/A';
      const bcr3 = fmtNum(s.broker?.bcr3Net3Pct, 1);
      const rawRet = Number(s.broker?.whaleRetentionPct);
      const retStr = Number.isFinite(rawRet)
        ? (rawRet > 100 ? `100% (${(rawRet / 100).toFixed(2)}x)` : `${fmtNum(rawRet, 0)}%`)
        : 'N/A';
      const highPxTag = Number(s.ltp || 0) > 1000 ? ' [>1K]' : '';
      const ssdBadge = Number.isFinite(Number(s.ssd?.ssdPct)) ? ` | S_SD: ${fmtNum(s.ssd.ssdPct, 1)}%` : '';
      const dipPx = Number(tp.dipLimitPrice || (Number(s.ltp || 0) * 0.985));
      lines.push(
        `\n<b>#${idx + 1} <code>$${escapeTgHtml(s.symbol)}</code> [Tier ${tier}]${highPxTag} — ${wr}% WR (Mean ${mean})</b>\n` +
        `• LTP: Rs. ${fmtNum(s.ltp, 2)} | Score: ${s.dotScore ?? 0}/100${ssdBadge} | 3d BCR3: ${bcr3}% | Ret: ${retStr}\n` +
        `• Models: <code>${patterns}</code>\n` +
        `• Plan: Dip Limit ≤ ${fmtNum(dipPx, 1)} (-1.5%) | Chase ≤ ${fmtNum(tp.chaseCapPrice, 1)} | TP: ${fmtNum(tp.targetPrice, 1)} | Trail: ${fmtNum(tp.trailArmPrice, 1)} (-${fmtNum(tp.trailDropPct, 1)}%) | SL: ${fmtNum(tp.stopLossPrice ?? tp.stopLoss, 1)}`
      );
    });
  }

  const isCashGate = Boolean(fg && fg.exposure === 0 && fg.isSufficientUniverse !== false);
  const allowActiveSsd = !fg || fg.isSufficientUniverse === false || Number(fg.exposure) >= 1.0;

  const tierBSsd85 = Array.isArray(snapshot.tierBSsd85)
    ? snapshot.tierBSsd85
    : allTop.filter((s) => s.stance === 'BUY_SETUP' && Number(s.ssd?.ssdPct || 0) >= 85);
  if (tierBSsd85.length > 0 && highWinrate.length > 0) {
    const tierBTags = tierBSsd85.slice(0, 6).map(
      (s) => `<code>$${escapeTgHtml(s.symbol)}</code> (${fmtNum(s.ssd?.ssdPct, 1)}%)`
    );
    const tbTitle = isCashGate
      ? `\n🟡 <b>#8 High-Demand Tier-B (STANDBY — Cash Gate 0%):</b>`
      : `\n⚡ <b>#8 High-Demand Tier-B (BUY_SETUP + S_SD ≥ 85%, 72.1% OOS WR):</b>`;
    lines.push(`${tbTitle} ${tierBTags.join(', ')}`);
  }

  const ssdTop10 = Array.isArray(snapshot.ssdMomentumTop10) ? snapshot.ssdMomentumTop10.slice(0, 10) : [];
  if (ssdTop10.length > 0) {
    const filteredCount = Number(summary.ssdAvoidFilteredCount || 0);
    const filteredNote = filteredCount > 0 ? ` • ${filteredCount} AVOID/Trap filtered` : '';
    if (!allowActiveSsd) {
      const standbyList = ssdTop10.slice(0, 6).map((r) => `<code>$${escapeTgHtml(r.symbol)}</code> (${fmtNum(r.ssdPct, 1)}%)`).join(', ');
      lines.push(`\n🟡 <b>#9 CLEAN S_SD 20d (STANDBY — Needs RISK-ON 100%):</b> ${standbyList}`);
    } else {
      lines.push(`\n🚀 <b>#9 CLEAN S_SD 20d TOP-10 (≤1K Cap • Excl. AVOID/Traps${filteredNote} • +1.8% Cap, 20d Hold):</b>`);
      for (const r of ssdTop10) {
        const overlapStar = displayedSyms.has(r.symbol) ? ' ★' : '';
        lines.push(
          `• #${r.rank} <code>$${escapeTgHtml(r.symbol)}</code>${overlapStar} S_SD ${fmtNum(r.ssdPct, 1)}% | Rs. ${fmtNum(r.ltp, 1)} (Cap ≤ ${fmtNum(r.tradePlan?.gapCapPrice, 1)}) | Dots: ${escapeTgHtml(r.stance || 'WATCH')} (${r.dotScore ?? 0})`
        );
      }
    }
  }

  const traps = Array.isArray(snapshot.trapWarnings) ? snapshot.trapWarnings.slice(0, 4).map((t) => escapeTgHtml(t.symbol)) : [];
  const exits = Array.isArray(snapshot.distributionWarnings) ? snapshot.distributionWarnings.slice(0, 4).map((d) => escapeTgHtml(d.symbol)) : [];
  if (traps.length > 0 || exits.length > 0) {
    lines.push(`──────────────────────────`);
    if (traps.length > 0) lines.push(`⚠️ <b>Trap Spikes (Avoid Chasing):</b> ${traps.join(', ')}`);
    if (exits.length > 0) lines.push(`🚨 <b>Whale Dump Exits:</b> ${exits.join(', ')}`);
  }

  lines.push(`\n💡 <i>Inspect any stock: <code>/dots SYMBOL</code> • Track: <code>/track SYMBOL</code></i>`);
  return lines.join('\n');
}

/**
 * Formats a single-stock Empirical Dot Predictor audit card for `/dots SYMBOL`.
 */
export function formatEmpiricalDotSingleSymbolTelegram(result) {
  if (!result || !result.found || !result.prediction) {
    const sym = escapeTgHtml(result?.symbol || 'SYMBOL');
    return `❌ No Empirical Dot profile found for <b>${sym}</b>.`;
  }
  const p = result.prediction;
  const tp = p.tradePlan || {};
  const patterns = (p.matchedPatterns || []).map(escapeTgHtml).join(', ') || 'None';
  const lines = [
    `🧬 <b>EMPIRICAL DOT AUDIT: <code>$${escapeTgHtml(p.symbol)}</code></b>`,
    `<i>As Of: ${escapeTgHtml(p.date || result.asOfDate || 'Latest')} • Regime: ${escapeTgHtml(result.marketRegime || 'NEUTRAL')}</i>`,
    `──────────────────────────`,
    `• <b>Stance:</b> <b>${escapeTgHtml(p.stance)}</b> (Tier <b>${escapeTgHtml(p.convictionTier)}</b>) • Score: <b>${p.dotScore ?? 0}/100</b>`,
    `• <b>Calibrated Win Rate:</b> <b>${fmtNum(p.historicalWinRatePct, 1)}%</b> (Mean: ${Number(p.expectedMeanPct) >= 0 ? '+' : ''}${fmtNum(p.expectedMeanPct, 1)}%)`,
    `• <b>Matched Models:</b> <code>${patterns}</code>`,
    `• <b>Broker Flow:</b> 3d BCR3 ${fmtNum(p.broker?.bcr3Net3Pct, 1)}% | 10d ${fmtNum(p.broker?.bcr3Net10Pct, 1)}% | Ret ${Number(p.broker?.whaleRetentionPct) > 100 ? `100% (${(Number(p.broker?.whaleRetentionPct) / 100).toFixed(2)}x)` : `${fmtNum(p.broker?.whaleRetentionPct, 0)}%`} | HHI ${fmtNum(p.broker?.buyerSellerHhiRatio, 2)}x`,
    `• <b>Execution Plan:</b> LTP Rs. ${fmtNum(p.ltp, 2)} | Dip Limit ≤ ${fmtNum(tp.dipLimitPrice || (Number(p.ltp || 0) * 0.985), 1)} (-1.5%) | Chase ≤ ${fmtNum(tp.chaseCapPrice, 1)} | TP ${fmtNum(tp.targetPrice, 1)} | Trail ${fmtNum(tp.trailArmPrice, 1)} (-${fmtNum(tp.trailDropPct, 1)}%) | SL ${fmtNum(tp.stopLossPrice ?? tp.stopLoss, 1)} (${tp.maxHoldDays || 45}d)`,
  ];
  if (Array.isArray(p.vetoReasons) && p.vetoReasons.length > 0) {
    lines.push(`⛔ <b>Vetoes:</b> ${p.vetoReasons.map(escapeTgHtml).join(' | ')}`);
  }
  if (p.earningsBadge === 'FUNDAMENTALS_STALE') {
    lines.push(`⚠️ <b>Fundamentals Stale:</b> ${escapeTgHtml(p.fundamentalsFreshness?.label || p.fundamentalsFreshness?.fiscalQuarter || 'Outdated quarter')} — verify latest quarterly report manually.`);
  }
  if (p.brokerFlip?.flipped && p.brokerFlip.warning) {
    lines.push(`🚨 <b>Exit Warning (Broker Flip):</b> ${escapeTgHtml(p.brokerFlip.warning)}`);
  }
  if (p.swapParity?.isOverParityTrap && p.swapParity.warning) {
    lines.push(`⚖️ <b>Swap-Parity Trap:</b> ${escapeTgHtml(p.swapParity.warning)}`);
  }
  if (p.extremeSqueeze?.isSqueezeWatch) {
    lines.push(`🧪 <b>Experimental Squeeze Watch:</b> ${escapeTgHtml(p.extremeSqueeze.worstRet3dPct)}% 3D drop, RVOL ${fmtNum(p.extremeSqueeze.peakRvol, 2)}x (${escapeTgHtml(p.extremeSqueeze.horizon)})`);
  }
  if (p.isTrapSpike) {
    lines.push(`⚠️ <b>Trap Spike Warning:</b> Price spike without fresh 1d institutional buying.`);
  }
  return lines.join('\n');
}

/**
 * Broadcasts the high-winrate Empirical Dot Predictor summary to Telegram if configured & enabled.
 */
export async function dispatchEmpiricalDotsSummaryToTelegram(snapshotOrNull = null, options = {}) {
  const getStatus = options.getStatus || getTelegramStatus;
  const sendMessage = options.sendMessage || sendTelegramMessage;
  try {
    const tg = getStatus();
    if (!tg?.isConfigured || !tg?.enabled) return { sent: false, reason: 'telegram_disabled' };

    const snapshot = snapshotOrNull || getEmpiricalDotsSnapshotWithFallback({ forceRefresh: Boolean(options.forceRefresh) });
    const message = formatEmpiricalDotsTelegramSummary(snapshot, options);
    const sendOpts = options.chatId ? { chatId: options.chatId } : {};
    const res = await sendMessage(message, sendOpts);
    return {
      sent: res?.success !== false,
      asOfDate: snapshot?.asOfDate || null,
      aPlusCount: snapshot?.summary?.aPlusCount || 0,
      strongBuyCount: snapshot?.summary?.strongBuyCount || 0,
    };
  } catch (err) {
    return { sent: false, error: err?.message || 'dispatch_failed' };
  }
}

/**
 * Shared Telegram dispatcher for EOD sync and API reconciler (eliminates duplicate logic).
 */
export async function dispatchEmpiricalDotTelegramAlerts(reconcileResult, options = {}) {
  if (!reconcileResult) return { sent: 0 };
  const getStatus = options.getStatus || getTelegramStatus;
  const sendMessage = options.sendMessage || sendTelegramMessage;
  const sendExitAlert = options.sendExitAlert || sendTelegramExitAlert;
  let sent = 0;
  try {
    const tg = getStatus();
    if (!tg?.isConfigured || !tg?.enabled) return { sent: 0 };

    for (const op of (reconcileResult.opened || []).filter((x) => x.convictionTier === 'A+' || x.convictionTier === 'A' || x.convictionTier === 'B-85').slice(0, 4)) {
      const wrText = Number.isFinite(Number(op.historicalWinRatePct)) ? ` | WR: ${Number(op.historicalWinRatePct).toFixed(1)}%` : '';
      const tp = op.tradePlan || {};
      const dipText = Number.isFinite(Number(tp.dipLimitPrice)) ? ` | Dip Limit (-1.5%): Rs. ${tp.dipLimitPrice}` : '';
      const planText = Number.isFinite(Number(tp.targetPrice))
        ? `\nTP: Rs. ${tp.targetPrice} | Trail: Rs. ${tp.trailArmPrice} | SL: Rs. ${tp.stopLossPrice ?? tp.stopLoss}`
        : '';
      await sendMessage(
        `🧬 <b>Empirical Dot ${escapeTgHtml(op.convictionTier)} Entry: ${escapeTgHtml(op.symbol)}</b>\nEntry: Rs. ${op.entryPrice}${dipText} | Patterns: ${(op.matchedPatterns || []).map(escapeTgHtml).join(', ')} | Score: ${op.dotScore}/100${wrText}${planText}`
      ).catch(() => {});
      sent++;
    }
    for (const cl of (reconcileResult.closed || []).filter((x) => x.status === 'CLOSED_WHALE_EXIT' || x.status === 'CLOSED_TP').slice(0, 4)) {
      await sendExitAlert({
        symbol: cl.symbol,
        type: cl.status === 'CLOSED_TP' ? 'TARGET_PROFIT_HIT' : 'WHALE_DISTRIBUTION_EXIT',
        ltp: cl.exit_price,
        entryPrice: cl.entry_price,
        stopLoss: cl.exit_price,
        targetPrice: cl.peak_price,
        kitta: 10,
      }).catch(() => {});
      sent++;
    }
  } catch (_) {}
  return { sent };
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
  const dipClosed = closedSignals.filter((c) => Number(c.dip_filled) === 1);
  const dipWins = dipClosed.filter((c) => Number(c.dip_pnl_net_pct) > 0).length;
  const dipWinRatePct = dipClosed.length > 0 ? +((dipWins / dipClosed.length) * 100).toFixed(1) : null;
  const dipAvgNetPnlPct = dipClosed.length > 0
    ? +(dipClosed.reduce((a, b) => a + Number(b.dip_pnl_net_pct || 0), 0) / dipClosed.length).toFixed(2)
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
      dipFilledCount: dipClosed.length,
      dipWinRatePct,
      dipAvgNetPnlPct,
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
