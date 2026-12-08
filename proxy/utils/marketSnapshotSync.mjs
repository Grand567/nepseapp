import fs from 'fs';
import path from 'path';
import axios from 'axios';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SNAPSHOT_PATH = path.resolve(__dirname, '../data/last_known_market.json');
const DEFAULT_STOCKMAP_PATH = path.resolve(__dirname, '../stockmap.json');
const CHUKUL_NEPSE_UDF_URL = 'https://chukul.com/api/data/historydata/data/?symbol=NEPSE&resolution=1D&from=1400000000&to=1900000000';

/**
 * Default fetcher for the NEPSE composite index daily candle via Chukul UDF API.
 * @returns {Promise<any>}
 */
async function defaultFetchIndex() {
  return axios.get(CHUKUL_NEPSE_UDF_URL, { timeout: 6000 });
}

/**
 * Resolves the NEPSE index OHLC candle for a specific YYYY-MM-DD date from Chukul UDF payload.
 * @param {any} udfData
 * @param {string} targetDate
 */
function extractNepseCandle(udfData, targetDate) {
  if (!udfData || !Array.isArray(udfData.t) || udfData.t.length === 0) return null;
  const nepalOffsetMs = 5.75 * 3600 * 1000;
  for (let i = udfData.t.length - 1; i >= 0; i--) {
    const dStr = new Date(udfData.t[i] * 1000 + nepalOffsetMs).toISOString().slice(0, 10);
    if (dStr === targetDate) {
      const closeVal = Number(udfData.c?.[i] || 0);
      const prevClose = Number(udfData.c?.[i - 1] ?? udfData.o?.[i] ?? closeVal);
      if (closeVal <= 0) return null;
      const openVal = Number(udfData.o?.[i] || prevClose);
      const highVal = Number(udfData.h?.[i] || Math.max(closeVal, openVal));
      const lowVal = Number(udfData.l?.[i] || Math.min(closeVal, openVal));
      const change = +(closeVal - prevClose).toFixed(2);
      const perChange = prevClose > 0 ? +((change / prevClose) * 100).toFixed(2) : 0;
      return {
        close: prevClose,
        previousClose: prevClose,
        open: openVal,
        high: highVal,
        low: lowVal,
        currentValue: closeVal,
        change,
        perChange
      };
    }
  }
  return null;
}

/**
 * Synchronizes `last_known_market.json` from SQLite `daily_stock_summary` (and Chukul NEPSE index)
 * whenever fallback ingestion (Chukul / ShareSansar / EOD) advances the DB beyond the snapshot.
 *
 * @param {object} options
 * @param {import('better-sqlite3').Database} options.db
 * @param {string} [options.tradeDate] - Optional YYYY-MM-DD target date; defaults to latest non-quarantined DB date.
 * @param {string} [options.snapshotPath]
 * @param {string} [options.stockmapPath]
 * @param {() => Promise<any>} [options.fetchIndexFn]
 * @returns {Promise<{ updated: boolean, date?: string, reason?: string, stockCount?: number, nepseIndex?: number | null }>}
 */
export async function syncLastKnownMarketFromDb({
  db,
  tradeDate = null,
  snapshotPath = DEFAULT_SNAPSHOT_PATH,
  stockmapPath = DEFAULT_STOCKMAP_PATH,
  fetchIndexFn = defaultFetchIndex
} = {}) {
  if (!db) return { updated: false, reason: 'no_db' };

  const targetDate = tradeDate || db.prepare(
    'SELECT MAX(trade_date) as d FROM daily_stock_summary WHERE is_quarantined = 0 AND close_price > 0'
  ).get()?.d;

  if (!targetDate) return { updated: false, reason: 'no_db_dates' };

  let existing = {};
  try {
    if (fs.existsSync(snapshotPath)) {
      existing = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) || {};
    }
  } catch (_) {
    existing = {};
  }

  const existingDate = String(existing.date || '').slice(0, 10);
  const existingNepse = Array.isArray(existing.indices)
    ? existing.indices.find(x => x?.index === 'NEPSE Index' || x?.id === 58)
    : null;
  const hasFreshPrices = Array.isArray(existing.todayPrices) && existing.todayPrices.length >= 100;
  const hasFreshNepse = Boolean(existingNepse?.generatedTime && String(existingNepse.generatedTime).startsWith(targetDate));

  if (existingDate && existingDate >= targetDate && hasFreshPrices && hasFreshNepse) {
    return { updated: false, date: existingDate, reason: 'already_up_to_date' };
  }

  const rows = db.prepare(`
    SELECT symbol, open_price, high_price, low_price, close_price, total_volume, total_turnover
    FROM daily_stock_summary
    WHERE trade_date = ? AND is_quarantined = 0 AND close_price > 0
    ORDER BY symbol ASC
  `).all(targetDate);

  if (!rows || rows.length === 0) {
    return { updated: false, date: targetDate, reason: 'no_rows_for_date' };
  }

  // Previous trading day's close per symbol for accurate change / pChange
  const prevDateRow = db.prepare(`
    SELECT MAX(trade_date) as prev_date
    FROM daily_stock_summary
    WHERE trade_date < ? AND is_quarantined = 0 AND close_price > 0
  `).get(targetDate);

  const prevCloseMap = new Map();
  if (prevDateRow?.prev_date) {
    const prevRows = db.prepare(`
      SELECT symbol, close_price
      FROM daily_stock_summary
      WHERE trade_date = ? AND is_quarantined = 0 AND close_price > 0
    `).all(prevDateRow.prev_date);
    for (const r of prevRows) {
      prevCloseMap.set(String(r.symbol).toUpperCase(), Number(r.close_price));
    }
  }

  // Enrich securityName from stockmap.json or existing todayPrices
  let stockmap = {};
  try {
    if (fs.existsSync(stockmapPath)) {
      stockmap = JSON.parse(fs.readFileSync(stockmapPath, 'utf8')) || {};
    }
  } catch (_) {}

  const existingPriceMap = new Map();
  if (Array.isArray(existing.todayPrices)) {
    for (const p of existing.todayPrices) {
      if (p?.symbol) existingPriceMap.set(String(p.symbol).toUpperCase(), p);
    }
  }

  let totalTurnover = 0;
  let totalShares = 0;
  const todayPrices = rows.map(r => {
    const sym = String(r.symbol).toUpperCase();
    const prevItem = existingPriceMap.get(sym);
    const closePrice = Number(r.close_price);
    const prevClose = prevCloseMap.get(sym) ?? Number(r.open_price || closePrice);
    const change = +(closePrice - prevClose).toFixed(2);
    const pChange = prevClose > 0 ? +((change / prevClose) * 100).toFixed(2) : 0;
    const qty = Number(r.total_volume || 0);
    const val = Number(r.total_turnover || 0);
    totalTurnover += val;
    totalShares += qty;

    return {
      id: prevItem?.id ?? null,
      businessDate: targetDate,
      securityId: prevItem?.securityId ?? null,
      symbol: sym,
      securityName: stockmap[sym]?.name || prevItem?.securityName || sym,
      openPrice: Number(r.open_price || closePrice),
      highPrice: Number(r.high_price || closePrice),
      lowPrice: Number(r.low_price || closePrice),
      closePrice,
      totalTradedQuantity: qty,
      totalTradedValue: +val.toFixed(2),
      previousDayClosePrice: prevClose,
      fiftyTwoWeekHigh: prevItem?.fiftyTwoWeekHigh ?? null,
      fiftyTwoWeekLow: prevItem?.fiftyTwoWeekLow ?? null,
      lastUpdatedTime: `${targetDate}T15:00:00`,
      lastUpdatedPrice: closePrice,
      totalTrades: prevItem?.totalTrades ?? null,
      averageTradedPrice: qty > 0 ? +(val / qty).toFixed(2) : closePrice,
      marketCapitalization: prevItem?.marketCapitalization ?? null,
      lastTradedPrice: closePrice,
      ltp: closePrice,
      previousClose: prevClose,
      pointChange: change,
      change,
      percentageChange: pChange,
      pChange
    };
  });

  // Update summary while preserving Market Cap fields if present
  const existingSummary = Array.isArray(existing.summary) ? existing.summary : [];
  const mcapEntry = existingSummary.find(s => /Total Market Capitalization/i.test(s?.detail));
  const floatMcapEntry = existingSummary.find(s => /Total Float Market Capitalization/i.test(s?.detail));
  const txEntry = existingSummary.find(s => /Total Transactions/i.test(s?.detail));

  const summary = [
    { detail: 'Total Turnover Rs:', value: +totalTurnover.toFixed(2) },
    { detail: 'Total Traded Shares', value: totalShares },
    ...(txEntry ? [txEntry] : []),
    { detail: 'Total Scrips Traded', value: todayPrices.length },
    ...(mcapEntry ? [mcapEntry] : []),
    ...(floatMcapEntry ? [floatMcapEntry] : [])
  ];

  // Fetch NEPSE Index candle from Chukul UDF if possible
  let nepseCandle = null;
  try {
    const res = await fetchIndexFn();
    nepseCandle = extractNepseCandle(res?.data, targetDate);
  } catch (_) {
    nepseCandle = null;
  }

  let indices = Array.isArray(existing.indices) ? existing.indices.map(i => ({ ...i })) : [];
  if (nepseCandle) {
    const idx = indices.findIndex(i => i?.index === 'NEPSE Index' || i?.id === 58);
    const nepseObj = {
      id: 58,
      index: 'NEPSE Index',
      generatedTime: `${targetDate}T15:00:00`,
      close: nepseCandle.close,
      high: nepseCandle.high,
      low: nepseCandle.low,
      previousClose: nepseCandle.previousClose,
      change: nepseCandle.change,
      perChange: nepseCandle.perChange,
      currentValue: nepseCandle.currentValue
    };
    if (idx >= 0) indices[idx] = { ...indices[idx], ...nepseObj };
    else indices.push(nepseObj);
  }

  const nowIso = new Date().toISOString();
  const nextSnapshot = {
    ...existing,
    date: targetDate,
    timestamp: Date.now(),
    savedAt: nowIso,
    source: nepseCandle ? 'CHUKUL_DB_SYNC' : 'DB_SUMMARY_SYNC',
    summary,
    indices,
    todayPrices
  };

  const dir = path.dirname(snapshotPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${snapshotPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(nextSnapshot), 'utf8');
  fs.renameSync(tmpPath, snapshotPath);

  return {
    updated: true,
    date: targetDate,
    stockCount: todayPrices.length,
    nepseIndex: nepseCandle?.currentValue ?? null
  };
}
