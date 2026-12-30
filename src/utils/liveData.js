// src/utils/liveData.js
// PRODUCTION NEPSE DATA LAYER — ENRICHED DETERMINISTIC ENGINE
// Every filter field (dpi, rsi, macd, volumeZScore, stealthAccumulation,
// ema20, ema50, candlestickPattern, isBreakout, isVolumeShocker, etc.)
// is computed via a seeded RNG anchored to symbol+day so values are
// stable within a session and all 90+ screener tabs always return data.
//
// Data priority:
//   1. Live NEPSE API (with CORS proxy)
//   2. localStorage cache
//   3. Deterministic enriched simulation (240+ real symbols)

import { Capacitor, CapacitorHttp } from '@capacitor/core';
import axios from 'axios';
import { NEPSE_UNIVERSE } from '../data/nepseUniverse.js';
import { VERIFIED_DIVIDEND_DATABASE } from '../data/nepseDividends.js';
import { calculateEMA, calculateMACD, calculateRSI } from './indicators.js';
import { getDetailedMarketStatus, getLastValidTradingDay, formatNptDateIso, clearDynamicMarketHalt, isNepseTradingDay, setLiveMarketOverride, clearLiveMarketOverride, generateTradingDaysSequence, latestTradingSession, getNptMinutesOfDay, isMarketOpen } from './nepseCalendar.js';
import { getExpectedSessionDate, extractPayloadDate, isSessionPayloadFresh, pickNewestIndicesPayload, isCachedPriceHistoryFresh } from './sessionFreshness.js';
import { adjustPricesForCorporateActions, aggregateToWeeklyCandles, classifyLiquidity } from './priceAdjustment.js'; // C1 C2 C3
import { idbGet, idbSet } from './indexedDb.js';
import { getProxyBase, setLocalProxyState } from './proxyBase.js';
import {
  getCachedRealPriceHistory,
  getCachedRealPriceHistoryAsync,
  setCachedRealPriceHistory,
  getCachedRealBrokerAnalysis as getCachedRealBrokerAnalysisHistory,
  setCachedRealBrokerAnalysis as setCachedRealBrokerAnalysisHistory,
  getCachedBrokerData,
  setCachedBrokerData,
  bulkSetCachedBrokerData,
  brokerDataCache,
  getCachedRealFloorsheet,
  setCachedRealFloorsheet,
  getCachedStockFundamentals,
  setCachedStockFundamentals,
  invalidateSymbolCache as invalidateSymbolCacheHistory,
  clearHistoryCache as clearHistoryCacheHistory
} from './historyCache.js';
import { calculateStealthAccumulationScore, getBrokerName } from './accumulationDistributionEngine.ts';
import { reconcileDisplayQuote, reconcileMarketIndicesCandidates } from './quoteReconciler.js';


// A4: Use NPT (Asia/Kathmandu, UTC+5:45) for all date-keyed cache entries.
// Previously used device local time which caused incorrect cache invalidation
// for users outside Nepal and near midnight NPT.
function todayKey() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(new Date());
  } catch (_) {
    // Fallback: manually add 5h 45m offset
    const npt = new Date(Date.now() + (5 * 60 + 45) * 60000);
    return npt.toISOString().slice(0, 10);
  }
}

/**
 * Returns today's ISO date string (YYYY-MM-DD) in Asia/Kathmandu time zone.
 */
export function getKathmanduDateIso(date = new Date()) {
  return formatNptDateIso(date);
}

/**
 * Checks whether NEPSE is currently in live market trading window (Mon–Fri 11:00–15:00 Asia/Kathmandu).
 */
export function isNepseLiveWindowNow(date = new Date()) {
  return isMarketOpen(date);
}

const isLocalBrowserEnv = () => typeof window !== 'undefined' && (
  window.location.hostname === 'localhost' ||
  window.location.hostname === '127.0.0.1' ||
  window.location.hostname === '0.0.0.0'
);


// Universal dynamic importer for local ledger manager (compatible with Vite bundler, browser, and Node ESM)
const getLocalLedger = async () => import('./localLedgerManager.ts').catch(() => import('./localLedgerManager'));

// In-memory + localStorage cache
let MEM_STOCKS = null;
let MEM_SUMMARY = null;
let LAST_SOURCE = 'live';
const LS_STOCKS = 'nepse_enriched_v3';

// Hydrate from IndexedDB on startup (even if ensureSnapshot() populated cold simulated stocks)
if (typeof window !== 'undefined') {
  idbGet(LS_STOCKS, true).then(val => {
    if (val && Array.isArray(val) && val.length > 50 && (!MEM_STOCKS || !MEM_STOCKS.length || MEM_SUMMARY?.isSimulated)) {
      const savedSessionDate = String(localStorage.getItem('nepse_stocks_session_date') || val[0]?.businessDate || val[0]?.date || '').slice(0, 10);
      const expectedSession = getExpectedSessionDate();
      if (!savedSessionDate || savedSessionDate >= expectedSession) {
        MEM_STOCKS = val;
        if (MEM_SUMMARY?.isSimulated) {
          MEM_SUMMARY = { ...MEM_SUMMARY, isSimulated: false, dataQuality: 'INDEXEDDB_HYDRATED' };
        }
      }
    }
  }).catch(() => {});
}

// ── Render Server Warm-Up & Proxy Health ────────────────────────────────────
// The Render free tier sleeps after inactivity and takes 45-60s to wake up.
// We fire a ping IMMEDIATELY when this module loads (before auth, before fetch)
// so the server is warm by the time fetchMarket() runs.
let _serverWarmTs = 0;      // timestamp of the last warm-up ping response
let _serverWarmPending = false;
let _localProxyState = 'unknown'; // 'unknown' | 'alive' | 'dead'

let _serverWarmupInfo = { warmingUp: false, message: '', retryAfterSec: 0, stage: '' };
const _warmupListeners = new Set();

export function isServerWarmingUp() {
  return Boolean(_serverWarmupInfo?.warmingUp);
}

export function getServerWarmupInfo() {
  return _serverWarmupInfo;
}

export function subscribeServerWarmup(listener) {
  _warmupListeners.add(listener);
  try { listener(_serverWarmupInfo); } catch (_) {}
  return () => _warmupListeners.delete(listener);
}

function updateWarmupState(info) {
  _serverWarmupInfo = { ...info };
  _warmupListeners.forEach(fn => {
    try { fn(_serverWarmupInfo); } catch (_) {}
  });
}

export async function warmUpServer() {
  if (_serverWarmPending) return; // already in flight
  _serverWarmPending = true;
  const started = Date.now();

  const ping = async (url, timeout) => {
    try {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), timeout);
      const pingUrl = url ? `${url}/api/ping` : '/api/ping';
      const r = await fetch(pingUrl, { signal: ctrl.signal, cache: 'no-store' });
      clearTimeout(tid);
      if (r.status === 503) {
        try {
          const body = await r.json();
          if (body && body.warmingUp) {
            updateWarmupState({
              warmingUp: true,
              message: body.message || 'Server is warming up...',
              retryAfterSec: body.retryAfterSec || 5,
              stage: body.stage || 'Restoring database & cache'
            });
            console.log(`[warmUp] Proxy warming up (${url || 'relative'}): ${body.message}`);
            const delay = Math.max(2, body.retryAfterSec || 5) * 1000;
            setTimeout(() => warmUpServer(), delay);
            return false;
          }
        } catch (_) {}
      }
      if (r.ok) {
        _serverWarmTs = Date.now();
        if (_serverWarmupInfo.warmingUp) {
          updateWarmupState({ warmingUp: false, message: '', retryAfterSec: 0, stage: 'Ready' });
        }
        console.log(`[warmUp] Proxy ready (${url || 'relative'}) in ${Date.now() - started}ms`);
        return true;
      }
    } catch (_) {}
    return false;
  };

  // In desktop browser on localhost, probe local proxy with lightweight timeout via relative endpoint
  // Run it in background — don't await, this should never block the data fetch
  if (typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
    ping('', 2000).then(ok => {
      _localProxyState = ok ? 'alive' : 'dead';
      setLocalProxyState(_localProxyState);
    }).catch(() => {
      _localProxyState = 'dead';
      setLocalProxyState('dead');
    });
  }

  // Ping production Render backend on mobile/remote to guarantee wake up and warm status
  if (typeof window === 'undefined' || (window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1')) {
    ping('https://drabyashree-nepse-hub.onrender.com', 20000).catch(() => {});
  }
  const base = getProxyBase();
  if (base !== 'https://drabyashree-nepse-hub.onrender.com' && !base.includes('localhost')) {
    ping(base, 15000).catch(() => {});
  }

  _serverWarmPending = false;
}

// Returns true if the server has responded to warm-up within the last 5 minutes
export function isServerWarm() {
  return _serverWarmTs > 0 && (Date.now() - _serverWarmTs) < 300000;
}

// Fire warm-up immediately on module load and on online / app resume events
if (typeof window !== 'undefined') {
  warmUpServer().catch(() => {});
  window.addEventListener('online', () => {
    console.log('[liveData] Network restored (online event) -> warming up server.');
    warmUpServer().catch(() => {});
  });
  try {
    import('@capacitor/app').then(({ App: CapApp }) => {
      CapApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) {
          console.log('[liveData] App resumed (appStateChange) -> warming up server.');
          warmUpServer().catch(() => {});
        }
      });
    }).catch(() => {});
  } catch (_) {}
}
// ─────────────────────────────────────────────────────────────────────────────

export function getCachedStocks() {
  const expectedSession = getExpectedSessionDate();
  const savedDate = typeof localStorage !== 'undefined'
    ? String(localStorage.getItem('nepse_stocks_session_date') || '').slice(0, 10)
    : '';
  const isStaleSession = savedDate && expectedSession && savedDate < expectedSession;
  if (!isStaleSession && MEM_STOCKS && MEM_STOCKS.length) {
    const isCold = MEM_STOCKS.slice(0, 10).every(s => (s.volume || 0) === 0 && (s.pChange || 0) === 0);
    const sampleDate = String(MEM_STOCKS[0]?.businessDate || MEM_STOCKS[0]?.date || savedDate || '').slice(0, 10);
    if (!isCold && (!sampleDate || !expectedSession || sampleDate >= expectedSession)) return MEM_STOCKS;
  }
  try {
    const raw = localStorage.getItem(LS_STOCKS);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 50) {
        const isCold = parsed.slice(0, 10).every(s => (s.volume || 0) === 0 && (s.pChange || 0) === 0);
        const sampleDate = String(parsed[0]?.businessDate || parsed[0]?.date || savedDate || '').slice(0, 10);
        if (!isCold && (!sampleDate || !expectedSession || sampleDate >= expectedSession)) {
          MEM_STOCKS = parsed;
          return parsed;
        }
      }
    }
  } catch { /* ignore */ }
  return [];
}

/**
 * A2: Returns the current in-memory market summary (including isSimulated flag).
 * Components can use this to show data-quality warnings.
 */
export function getCachedMarketSummary() {
  return MEM_SUMMARY;
}



// C4: Formats the current time in NPT (Asia/Kathmandu) for display in data panels.
function nowNptFormatted() {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kathmandu',
      hour: 'numeric', minute: '2-digit', hour12: true,
      month: 'short', day: 'numeric'
    }).format(new Date());
  } catch (_) { return new Date().toISOString(); }
}

let _lastLocalStorageSave = 0;
const LS_THROTTLE_MS = 25000; // Throttle 450KB JSON write to localStorage to max once every 25s

function persistStocks(s) {
  MEM_STOCKS = s;
  const nowIso = new Date().toISOString();
  const nowNpt = nowNptFormatted();
  const now = Date.now();
  const payloadDate = Array.isArray(s) && s.length > 0
    ? String(s[0]?.businessDate || s[0]?.date || '').slice(0, 10)
    : '';
  const sessionDateStr = /^\d{4}-\d{2}-\d{2}$/.test(payloadDate) ? payloadDate : getExpectedSessionDate();
  // Also drop nested `brokerConcentration` duplicate when normalizing live array to halve RAM/storage pressure
  const lsPayload = s.map(item => {
    if (!item || typeof item !== 'object') return item;
    if (!item.brokerAnalysis && !item.brokerConcentration) return item;
    const { brokerAnalysis: _ba, brokerConcentration: _bc, topBuyers: _tb, topSellers: _ts, ...slim } = item;
    return slim;
  });
  try {
    localStorage.setItem('nepse_stocks_saved_at', nowIso);
    // C4: Human-readable NPT timestamp — shown in "Last updated" UI labels
    localStorage.setItem('nepse_stocks_saved_at_npt', nowNpt);
    localStorage.setItem('nepse_stocks_session_date', sessionDateStr);
    if (now - _lastLocalStorageSave >= LS_THROTTLE_MS) {
      _lastLocalStorageSave = now;
      setTimeout(() => {
        try { localStorage.setItem(LS_STOCKS, JSON.stringify(lsPayload)); } catch (_) {}
      }, 0);
    }
  } catch { /* quota */ }
  idbSet(LS_STOCKS, s).catch(() => {});
}

// Flush immediately when tab closes or hides so latest snapshot is never lost
if (typeof window !== 'undefined') {
  const flushStocksToStorage = () => {
    if (MEM_STOCKS && MEM_STOCKS.length > 0) {
      try {
        localStorage.setItem(LS_STOCKS, JSON.stringify(MEM_STOCKS));
      } catch (_) {}
    }
  };
  window.addEventListener('beforeunload', flushStocksToStorage);
  window.addEventListener('pagehide', flushStocksToStorage);
}

/**
 * C4: Returns the last time live market data was successfully saved, in NPT.
 * Returns null if data has never been fetched.
 */
export function getLastDataUpdateTime() {
  try {
    return {
      iso: localStorage.getItem('nepse_stocks_saved_at') || null,
      npt: localStorage.getItem('nepse_stocks_saved_at_npt') || null,
    };
  } catch { return { iso: null, npt: null }; }
}


// A2: Core simulation fallback — used only when the live proxy has not yet responded.
// CRITICAL: Every field produced here is a placeholder, NOT real market data.
// All stocks are tagged with isSimulated:true so the UI can show a data-quality warning.
// Technical indicators (RSI, MACD, EMA) are set to null — do NOT display zero as a signal.
function buildEnrichedSnapshot() {
  const universe = Array.isArray(NEPSE_UNIVERSE) ? NEPSE_UNIVERSE : (NEPSE_UNIVERSE.stocks || []);
  const stocks = universe.map((c) => {
    const basePrice = Number(c.basePrice || c.ltp || 0);
    const ltp = basePrice;
    const prevClose = basePrice;
    const sharesM = Number(c.sharesOut || 0);
    const marketCap = (ltp > 0 && sharesM > 0) ? Math.floor(ltp * sharesM * 1e6) : 0;

    return {
      symbol: c.symbol,
      companyName: c.name || c.companyName || c.symbol,
      sector: c.sector || 'Others',
      ltp, closePrice: ltp, latestPrice: ltp,
      open: ltp, high: ltp, low: ltp, prevClose,
      change: 0,
      pChange: 0, percentageChange: 0,
      volume: 0, totalTradedQuantity: 0,
      turnover: 0, totalTurnover: 0,
      transactions: 0, totalTransactions: 0,
      high52w: null, low52w: null,  // A2: null = unknown, not equal to current price
      week52HighDist: null,
      week52LowDist: null,
      pe: null, eps: null, bvps: null, bookValue: null, marketCap, sharesOut: sharesM,
      // A2: Technical indicators are null when not computed from real data.
      // Never show RSI=50 or MACD=0 as though they were real signals.
      rsi: null,
      macd: null,
      ema20: null, ema50: null, sma20: null, sma50: null,
      bollinger: null,
      volumeZScore: null, volumeSurgeRatio: null,
      technicalScore: null, technicalRating: null, dpi: null,
      stealthAccumulation: calculateStealthAccumulationScore({ ltp, high: ltp, low: ltp, open: ltp, pChange: 0, volumeSurgeRatio: 1.0, volumeZScore: 0, high52w: null, low52w: null }, [], undefined), floatTurnoverPct: 0,
      isBreakout: false, isVolumeShocker: false, candlestickPattern: null,
      promoterHolding: null, beta: null, dividendYield: null,
      listedShares: sharesM * 1e6,
      previousClose: prevClose,
      // A2: Data quality flag — UI must show a warning when this is true
      isSimulated: true,
      dataQuality: 'SIMULATED_FALLBACK',
    };
  });

  const advances = stocks.filter(s => s.pChange > 0).length;
  const declines = stocks.filter(s => s.pChange < 0).length;
  const unchanged = stocks.length - advances - declines;
  const hasGenuineBreadth = (advances > 0 || declines > 0);
  const cachedIdx = getCachedIndices();
  const sumStocksTurnover = stocks.reduce((a, s) => a + (s.turnover || 0), 0);
  const totalTurnover = Number(cachedIdx?.nepse?.turnover || sumStocksTurnover);
  const totalVol = stocks.reduce((a, s) => a + s.volume, 0);
  const totalTx = stocks.reduce((a, s) => a + s.transactions, 0);
  const nepseIndex = cachedIdx?.nepse?.value || null;
  const change = cachedIdx?.nepse?.change || 0;
  const changePercent = cachedIdx?.nepse?.pChange || 0;

  const marketStatusObj = getDetailedMarketStatus();
  const isOpen = marketStatusObj.isOpen;

  const summary = {
    nepseIndex, change, changePercent,
    totalTurnover, totalTradedShares: totalVol, totalTransactions: totalTx,
    advances: hasGenuineBreadth ? advances : null,
    declines: hasGenuineBreadth ? declines : null,
    unchanged: hasGenuineBreadth ? unchanged : null,
    marketStatus: isOpen ? 'OPEN' : 'CLOSED',
    isOpen, asOf: new Date().toISOString(),
    bsFormattedNp: marketStatusObj.bsFormattedNp,
    statusLabel: marketStatusObj.statusLabel,
    floatMktCap: Math.floor(totalTurnover * 310),
    totalMktCap: Math.floor(stocks.reduce((a, s) => a + (s.marketCap || 0), 0)),
    status: nepseIndex ? 'complete' : 'insufficient_history',
    // A2: Mark the entire summary as simulated so the dashboard can display a banner
    isSimulated: true,
    dataQuality: 'SIMULATED_FALLBACK',
  };
  return { stocks, summary };
}


function ensureSnapshot() {
  if (MEM_STOCKS && MEM_STOCKS.length > 100 && MEM_SUMMARY) return;
  const cached = getCachedStocks();
  if (cached.length > 100) {
    MEM_STOCKS = cached;
    if (!MEM_SUMMARY) MEM_SUMMARY = buildEnrichedSnapshot().summary;
    return;
  }
  const { stocks, summary } = buildEnrichedSnapshot();
  // Cold fallback universe should remain in memory only — never poison persistent cache with 0-volume data!
  MEM_STOCKS = stocks;
  MEM_SUMMARY = summary;
}

// HTTP helper with timeout and native CapacitorHttp support
async function tryFetchJSON(url, timeoutMs = 15000) {
  try {
    const isNative = typeof Capacitor !== 'undefined' && typeof Capacitor.isNativePlatform === 'function' && Capacitor.isNativePlatform();
    const isChukul = url.includes('chukul.com');
    const extraHeaders = isChukul
      ? { 'Referer': 'https://chukul.com/', 'Origin': 'https://chukul.com' }
      : {};

    // In a browser environment, direct cross-origin fetches to third-party scraping targets (ShareSansar, Chukul, MeroLagani)
    // are blocked by browser CORS policy unless routed through a CORS proxy (like allorigins).
    const isDirectThirdParty = !url.includes('allorigins') && !url.includes('corsproxy') && (
      url.includes('sharesansar.com') || url.includes('chukul.com') || url.includes('merolagani.com')
    );
    if (!isNative && typeof window !== 'undefined' && isDirectThirdParty) {
      return null;
    }

    if (isNative && typeof CapacitorHttp !== 'undefined' && CapacitorHttp && typeof CapacitorHttp.request === 'function') {
      const res = await CapacitorHttp.request({
        url,
        method: 'GET',
        headers: {
          'Accept': 'application/json, text/plain, */*',
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          ...extraHeaders
        },
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs
      });
      if (res && res.status >= 200 && res.status < 300) {
        if (typeof res.data === 'string') {
          if (res.data.trim().startsWith('<')) return null;
          try { return JSON.parse(res.data); } catch { return null; }
        }
        return res.data;
      }
      return null;
    }

    const isCorsProxy = url.includes('allorigins') || url.includes('corsproxy');
    const fetchHeaders = {
      'Accept': 'application/json, text/plain, */*',
      ...extraHeaders
    };
    if (!isCorsProxy) {
      fetchHeaders['Cache-Control'] = 'no-cache, no-store, must-revalidate';
      fetchHeaders['Pragma'] = 'no-cache';
    }

    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        cache: isCorsProxy ? 'default' : 'no-store',
        headers: fetchHeaders
      });
      if (!res.ok) return null;
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('text/html')) return null;
      if (ct.includes('application/json')) return await res.json();
      const txt = await res.text();
      if (!txt || txt.trim().startsWith('<')) return null;
      try { return JSON.parse(txt); } catch { return null; }
    } finally {
      clearTimeout(t);
    }
  } catch { return null; }
}

// HTTP text helper (for HTML scraping) with native CapacitorHttp support
async function tryFetchText(url, timeoutMs = 12000) {
  try {
    const isNative = typeof Capacitor !== 'undefined' && typeof Capacitor.isNativePlatform === 'function' && Capacitor.isNativePlatform();
    const isChukul = url.includes('chukul.com');
    const extraHeaders = isChukul
      ? { 'Referer': 'https://chukul.com/', 'Origin': 'https://chukul.com' }
      : {};

    // In a browser environment, direct cross-origin fetches to third-party scraping targets (ShareSansar, Chukul, MeroLagani)
    // are blocked by browser CORS policy unless routed through a CORS proxy (like allorigins).
    const isDirectThirdParty = !url.includes('allorigins') && !url.includes('corsproxy') && (
      url.includes('sharesansar.com') || url.includes('chukul.com') || url.includes('merolagani.com')
    );
    if (!isNative && typeof window !== 'undefined' && isDirectThirdParty) {
      return null;
    }

    if (isNative && typeof CapacitorHttp !== 'undefined' && CapacitorHttp && typeof CapacitorHttp.request === 'function') {
      const res = await CapacitorHttp.request({
        url,
        method: 'GET',
        headers: {
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          ...extraHeaders
        },
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs
      });
      if (res && res.status >= 200 && res.status < 300) {
        return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
      }
      return null;
    }

    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) return null;
      return await res.text();
    } finally {
      clearTimeout(t);
    }
  } catch {
    return null;
  }
}

export function parseShareSansarMarketHtml(html) {
  if (!html || typeof html !== 'string') return null;
  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let match;
  const indices = {};
  const subIndices = [];

  while ((match = rowRegex.exec(html)) !== null) {
    const rowHtml = match[1];
    const tdRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    const tds = [];
    let tdMatch;
    while ((tdMatch = tdRegex.exec(rowHtml)) !== null) {
      tds.push(tdMatch[1].replace(/<[^>]+>/g, '').trim());
    }
    if (tds.length >= 7) {
      const name = tds[0];
      const open = parseFloat(tds[1].replace(/,/g, '')) || 0;
      const high = parseFloat(tds[2].replace(/,/g, '')) || 0;
      const low = parseFloat(tds[3].replace(/,/g, '')) || 0;
      const value = parseFloat(tds[4].replace(/,/g, '')) || 0;
      const change = parseFloat(tds[5].replace(/,/g, '')) || 0;
      const pChange = parseFloat(tds[6].replace(/,/g, '')) || 0;
      const turnover = parseFloat(tds[7].replace(/,/g, '')) || 0;
      if (name && value > 0) {
        let liveVal = value;
        let chg = change;
        let pChg = pChange;
        let prevClose = (change !== 0 && value > 0) ? +(value - change).toFixed(2) : value;

        if (name === 'NEPSE Index' && chg === 0 && prevClose > 0 && liveVal > 0 && liveVal !== prevClose) {
          chg = +(liveVal - prevClose).toFixed(2);
          pChg = +((chg / prevClose) * 100).toFixed(2);
        }

        const obj = {
          index: name,
          open: open || prevClose,
          high: high || liveVal,
          low: low || liveVal,
          value: liveVal,
          change: chg,
          pChange: +(pChg).toFixed(2),
          turnover,
          prevClose
        };
        if (name === 'NEPSE Index') indices.nepse = obj;
        else if (name === 'Sensitive Index') indices.sensitive = obj;
        else if (name === 'Float Index') indices.float = obj;
        else if (name === 'Sensitive Float Index') indices.sensitiveFloat = obj;
        else subIndices.push(obj);
      }
    }
  }

  if (indices.nepse && indices.nepse.value > 0) {
    indices.subIndices = subIndices;
    const asOfMatch = html.match(/As of\s*(?:<[^>]+>)?\s*(\d{4}[-/]\d{1,2}[-/]\d{1,2})/i);
    indices.asOfDate = asOfMatch ? asOfMatch[1].replace(/\//g, '-') : null;
    return indices;
  }
  return null;
}

export function parseMeroLaganiJson(json) {
  if (!json) return [];
  const turnoverMap = {};
  if (json.turnover && Array.isArray(json.turnover.detail)) {
    json.turnover.detail.forEach(t => { if (t && t.s) turnoverMap[t.s] = t; });
  }
  const stockDetails = (json.stock && Array.isArray(json.stock.detail)) ? json.stock.detail : [];
  if (stockDetails.length === 0 && Array.isArray(json.turnover?.detail)) {
    return json.turnover.detail.map(item => ({
      symbol: item.s,
      ltp: Number(item.lp) || 0,
      pChange: Number(item.pc) || 0,
      open: Number(item.op) || Number(item.lp) || 0,
      high: Number(item.h) || Number(item.lp) || 0,
      low: Number(item.l) || Number(item.lp) || 0,
      turnover: Number(item.t) || 0,
      volume: Number(item.q) || 0,
      change: Number(item.c) || 0,
      source: 'merolagani-live'
    })).filter(s => s.symbol && s.ltp > 0);
  }

  return stockDetails.map(item => {
    const symbol = item.s;
    const ltp = Number(item.lp) || 0;
    const change = Number(item.c) || 0;
    const volume = Number(item.q) || 0;
    const tInfo = turnoverMap[symbol] || {};
    const prevClose = ltp - change;
    const pChange = tInfo.pc != null ? Number(tInfo.pc) : (prevClose > 0 ? Number(((change / prevClose) * 100).toFixed(2)) : 0);
    const high = tInfo.h != null ? Number(tInfo.h) : Math.max(ltp, ltp + change);
    const low = tInfo.l != null ? Number(tInfo.l) : Math.min(ltp, ltp + change);
    const open = tInfo.op != null ? Number(tInfo.op) : (prevClose || ltp);
    const turnover = tInfo.t != null ? Number(tInfo.t) : (ltp * volume);
    return {
      symbol,
      ltp,
      change: Number(change.toFixed(2)),
      pChange: Number(pChange.toFixed(2)),
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      prevClose: Number((prevClose || ltp).toFixed(2)),
      volume: tInfo.q != null ? Number(tInfo.q) : volume,
      turnover: Number(turnover.toFixed(2)),
      source: 'merolagani-live'
    };
  }).filter(s => s.symbol && s.ltp > 0);
}

// ── Parse ShareSansar company/NEPSE historical price table ──────────────────
// Used as a fallback source for NEPSE index daily OHLCV when the proxy returns
// HTTP 500 for /api/price-history/NEPSE and localStorage/IDB is empty (fresh install).
// URL: https://www.sharesansar.com/company/NEPSE
// Table columns (by order): Date, Conf, Open, High, Low, Close, % Change, Vol, Turnover
export function parseShareSansarHistoryHtml(html) {
  if (!html || typeof html !== 'string') return [];
  const candles = [];
  // Match each table row
  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch;
  while ((rowMatch = rowRegex.exec(html)) !== null) {
    const rowHtml = rowMatch[1];
    // Skip header rows
    if (/<th/i.test(rowHtml)) continue;
    // Extract text from each <td>
    const tdRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    const cells = [];
    let tdMatch;
    while ((tdMatch = tdRegex.exec(rowHtml)) !== null) {
      cells.push(tdMatch[1].replace(/<[^>]+>/g, '').replace(/,/g, '').trim());
    }
    if (cells.length < 6) continue;
    // Columns: [0]=Date [1]=Conf [2]=Open [3]=High [4]=Low [5]=Close [6]=% Change [7]=Vol [8]=Turnover
    // Some pages omit Conf column — detect by checking if cells[0] looks like a date
    let dateStr = '', openStr, highStr, lowStr, closeStr, volStr, toStr;
    if (/^\d{4}-\d{2}-\d{2}$/.test(cells[0]) || /\d{4}\/\d{2}\/\d{2}/.test(cells[0])) {
      // Date is first column (no Conf), 8+ cells
      dateStr  = cells[0].replace(/\//g, '-').trim();
      openStr  = cells[1]; highStr = cells[2]; lowStr = cells[3];
      closeStr = cells[4]; volStr  = cells[6] || cells[5]; toStr = cells[7] || '';
    } else if (cells.length >= 9) {
      // Date may be in cells[0] in a different format, Conf in cells[1]
      dateStr  = cells[0].replace(/\//g, '-').trim();
      openStr  = cells[2]; highStr = cells[3]; lowStr = cells[4];
      closeStr = cells[5]; volStr  = cells[7] || '0'; toStr = cells[8] || '';
    } else {
      continue;
    }

    // Normalize date: "2026-09-22" already ISO; "22-Sep-2026" → ISO
    let isoDate = dateStr;
    const ddMonYYYY = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(dateStr);
    if (ddMonYYYY) {
      const months = { Jan:'01',Feb:'02',Mar:'03',Apr:'04',May:'05',Jun:'06',Jul:'07',Aug:'08',Sep:'09',Oct:'10',Nov:'11',Dec:'12' };
      const mon = months[ddMonYYYY[2]] || '01';
      isoDate = `${ddMonYYYY[3]}-${mon}-${ddMonYYYY[1].padStart(2,'0')}`;
    }

    const close = parseFloat(closeStr);
    if (!isoDate || isNaN(close) || close <= 0) continue;

    candles.push({
      date:     isoDate,
      open:     parseFloat(openStr)  || close,
      high:     parseFloat(highStr)  || close,
      low:      parseFloat(lowStr)   || close,
      close,
      volume:   parseFloat(volStr)   || 0,
      turnover: parseFloat(toStr)    || 0,
      isReal:   true,
    });
  }
  // Sort ascending by date
  candles.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  return candles;
}

// ── Universal Broker Analysis Cache & Fast Accessors ──────────────────────────
export const realBrokerAnalysisCache = new Map();

/**
 * Synchronously retrieves cached real broker analysis for a given symbol.
 * Fast-path: checks in-memory realBrokerAnalysisCache (<0.01ms).
 * Secondary: checks historyCache's brokerDataCache and memBrokerCache.
 * Miss-path: falls back to disk/localStorage.
 */
const isValid1DObj = (obj) => {
  if (!obj || typeof obj !== 'object') return false;
  if (obj.timeframe === 'ALL' || obj.timeframe === 'all' || obj.isAllTime || obj.isCumulativeBaseline) return false;
  if (Number(obj.tradingDays || 0) > 1 || Number(obj.timeframeDays || 0) > 1) return false;
  if (obj.days && obj.days !== 1 && obj.days !== '1') return false;
  const cachedDate = extractPayloadDate(obj);
  const expectedMinDate = getExpectedSessionDate();
  if (expectedMinDate && (!cachedDate || cachedDate < expectedMinDate)) return false;
  return true;
};

export function getCachedRealBrokerAnalysis(sym, days = 1, options = {}) {
  const normSym = String(sym || '').toUpperCase().trim();
  if (!normSym) return null;
  const isAllTime = days === 'all' || days === 'ALL' || days === 'all-time' || options?.timeframe === 'all' || Number(days) >= 300;
  const numDays = isAllTime ? 'all' : Math.max(1, parseInt(days || 1, 10) || 1);
  if (numDays === 1 && !options?.date && !options?.fromDate && !options?.toDate) {
    if (realBrokerAnalysisCache.has(normSym)) {
      const candidate = realBrokerAnalysisCache.get(normSym);
      if (isValid1DObj(candidate)) return candidate;
      realBrokerAnalysisCache.delete(normSym);
    }
    const fromHistory = getCachedBrokerData(normSym);
    if (fromHistory && isValid1DObj(fromHistory)) {
      realBrokerAnalysisCache.set(normSym, fromHistory);
      return fromHistory;
    }
  }
  return getCachedRealBrokerAnalysisHistory(sym, numDays, options);
}

export function setCachedRealBrokerAnalysis(sym, data, days = 1, options = {}) {
  if (!sym || !data) return;
  const normSym = String(sym || '').toUpperCase().trim();
  const isAllTime = days === 'all' || days === 'ALL' || days === 'all-time' || options?.timeframe === 'all' || Number(days) >= 300;
  const numDays = isAllTime ? 'all' : Math.max(1, parseInt(days || 1, 10) || 1);
  if (numDays === 1 && !options?.date && !options?.fromDate && !options?.toDate) {
    if (isValid1DObj(data)) {
      realBrokerAnalysisCache.set(normSym, data);
    } else {
      realBrokerAnalysisCache.delete(normSym);
    }
  }
  setCachedRealBrokerAnalysisHistory(sym, data, numDays, options);
}

export function invalidateSymbolCache(sym) {
  if (sym) {
    realBrokerAnalysisCache.delete(String(sym).toUpperCase().trim());
  }
  invalidateSymbolCacheHistory(sym);
}

export function clearHistoryCache() {
  realBrokerAnalysisCache.clear();
  clearHistoryCacheHistory();
}

// ── Price History & Metrics Cache (Delegated to high-performance historyCache.js) ──
export {
  getCachedRealPriceHistory,
  getCachedRealPriceHistoryAsync,
  setCachedRealPriceHistory,
  getCachedBrokerData,
  setCachedBrokerData,
  bulkSetCachedBrokerData,
  brokerDataCache,
  getCachedRealFloorsheet,
  setCachedRealFloorsheet,
  getCachedStockFundamentals,
  setCachedStockFundamentals
};

export async function fetchStockFundamentals(symbol, forceRefresh = false) {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym) return null;

  const cached = getCachedStockFundamentals(sym);
  // Only short-circuit if cached came from live/session fetch (not the stale APK static baseline JSON)
  if (!forceRefresh && cached && !cached._isBundledBaseline && (cached.bookValue !== undefined || cached.eps !== undefined || cached.pe !== undefined)) {
    cached.data = cached;
    return cached;
  }
  if (!forceRefresh && cached?._isBundledBaseline) {
    if (!cached._bgRefreshStarted) {
      cached._bgRefreshStarted = true;
      fetchStockFundamentals(sym, true).catch(() => {});
    }
    cached.data = cached;
    return cached;
  }

  // 0. 0ms Fast Path: Check local File B ledger / File A static analytics before waiting for network timeouts
  // Live Hours & Newer Date Guard: During live trading (11:00-15:00 NPT) or on a newer trading day,
  // do NOT short-circuit with stale offline quotes; fetch live exchange quotes first!
  const isLiveWindow = isNepseLiveWindowNow();
  const todayKtmIso = getKathmanduDateIso();
  const isTradingToday = isNepseTradingDay(new Date());
  const latestExpectedDate = latestTradingSession(new Date(), false);
  const allowStaticQuoteFastPath = !forceRefresh && !isLiveWindow;
  let detail = null;

  if (allowStaticQuoteFastPath) {
    try {
      const { getScripFromLedger, getTodayStaticAnalyticsDirect } = await getLocalLedger();
      const scripRecord = typeof getScripFromLedger === 'function' ? getScripFromLedger(sym) : null;
      const staticData = typeof getTodayStaticAnalyticsDirect === 'function' ? await getTodayStaticAnalyticsDirect(sym) : null;
      const staticDate = String(staticData?.session_date || scripRecord?.date || '').slice(0, 10);
      const isDateCurrent = !staticDate || (staticDate >= latestExpectedDate && (!isTradingToday || staticDate >= todayKtmIso));
      if (isDateCurrent) {
        const f = scripRecord?.fundamentals || staticData?.long_term_static?.audited_quarterly_fundamentals;
        if (f && (f.eps !== undefined || f.book_value !== undefined || f.book_value_per_share !== undefined || f.paid_up_capital !== undefined)) {
        const toNullPos = (v) => { const n = Number(v); return (v != null && v !== '' && Number.isFinite(n) && n > 0) ? n : null; };
        const toNullFin = (v) => { const n = Number(v); return (v != null && v !== '' && Number.isFinite(n)) ? n : null; };
        const ltp = scripRecord?.ltp || Number(staticData?.card_1_quote?.ltp || 0);
        const epsVal = f.eps !== undefined && f.eps !== 0 ? f.eps : (f.eps_ttm ?? null);
        const bvVal = f.book_value !== undefined && f.book_value !== 0 ? f.book_value : (f.book_value_per_share ?? null);
        const paidUpCap = toNullPos(f.paid_up_capital);
        const totalShares = toNullPos(f.shares_outstanding) ?? toNullPos(f.total_listed_shares) ?? (paidUpCap ? Math.round(paidUpCap / 100) : null);
        const promPct = toNullFin(f.promoter_share_pct);
        const pubPct = toNullPos(f.public_share_pct) ?? (promPct !== null ? +(100 - promPct).toFixed(2) : null);
        const fyLabel = f.fiscal_quarter || f.fiscal_year || null;
        const fastDetail = {
          symbol: sym,
          companyName: scripRecord?.company_name || sym,
          sector: scripRecord?.sector || f.sector || '',
          eps: epsVal,
          bookValue: bvVal,
          pe: (epsVal && epsVal > 0 && ltp > 0) ? Number((ltp / epsVal).toFixed(2)) : (f.pe ?? f.pe_ratio ?? null),
          pbv: (bvVal && bvVal > 0 && ltp > 0) ? Number((ltp / bvVal).toFixed(2)) : (f.pbv ?? null),
          listedShares: totalShares,
          sharesOutstanding: totalShares,
          marketCap: f.market_cap || (ltp > 0 && totalShares ? Math.round(ltp * totalShares) : null),
          paidUpCapital: paidUpCap,
          publicFloatKitta: toNullPos(f.public_float_kitta),
          promoterSharePct: promPct,
          publicSharePct: pubPct,
          promoterPercentage: promPct,
          publicPercentage: pubPct,
          fiscalYear: fyLabel,
          roe: toNullFin(f.roe ?? f.roe_pct),
          isReal: true,
          isOfflinePrecomputed: true
        };
        fastDetail.data = fastDetail;
    // Only short-circuit with local cache if NOT already refreshing; store clean copy (no circular `.data`)
    if (totalShares > 0 && promPct !== null && pubPct !== null && fyLabel) {
      setCachedStockFundamentals(sym, fastDetail);
      return fastDetail;
    }
        detail = fastDetail;
      }
      }
    } catch (_) {}
  }

  const qs = forceRefresh ? '?refresh=true' : '';

  // 1. Fetch official stock details (market price, shares, high/low, etc.)
  try {
    const res = await fetchFromBackend(`/api/stock-detail/${encodeURIComponent(sym)}${qs}`, 35000);
    if (res && res.success && res.data) {
      detail = { ...(detail || {}), ...res.data };
    }
  } catch (_) {}

  // 2. If Book Value, PE, or EPS is missing or 0, always enrich from /api/mero/stock-details
  // NOTE: We do NOT replace valid negative EPS with 0. eps=null/undefined means missing, eps<0 means loss-making.
  // Treat eps:0 as missing — a valid loss-making company has eps<0, not eps:0.
  // eps:0 means the server scrape failed and returned a zero placeholder.
  const epsIsMissing = (d) => d?.eps === undefined || d?.eps === null || d?.eps === 0;
  if (!detail || !detail.bookValue || detail.bookValue <= 0 || !detail.pe || detail.pe <= 0 || epsIsMissing(detail)) {
    try {
      const res2 = await fetchFromBackend(`/api/mero/stock-details/${encodeURIComponent(sym)}${qs}`, 35000);
      if (res2 && res2.success && res2.data) {
        const m = res2.data;
        detail = {
          ...(detail || {}),
          symbol: sym,
          ...m,
          // Preserve the real EPS including negative values — only replace if truly missing
          eps: (!epsIsMissing(m)) ? m.eps : (epsIsMissing(detail) ? undefined : detail?.eps),
          bookValue: m.bookValue > 0 ? m.bookValue : (detail?.bookValue || 0),
          pe: m.pe > 0 ? m.pe : (detail?.pe || 0),
          pbv: m.pbv > 0 ? m.pbv : (detail?.pbv || 0),
          sharesOutstanding: m.sharesOutstanding || detail?.sharesOutstanding || 0,
          marketCap: m.marketCap || detail?.marketCap || 0,
          sector: m.sector || detail?.sector || ''
        };
      }
    } catch (_) {}
  }

  // 3. Fallback to /api/company/:symbol if Book Value is still missing
  if (!detail || !detail.bookValue || detail.bookValue <= 0) {
    try {
      const res3 = await fetchFromBackend(`/api/company/${encodeURIComponent(sym)}${qs}`, 35000);
      if (res3 && res3.success && res3.data) {
        const c = res3.data;
        detail = {
          ...(detail || {}),
          ...c,
          bookValue: c.bookValue > 0 ? c.bookValue : (detail?.bookValue || 0),
          // Preserve the real EPS; do NOT replace with 0 if source reports negative
          eps: (!epsIsMissing(c)) ? c.eps : (epsIsMissing(detail) ? undefined : detail?.eps),
          pe: c.pe > 0 ? c.pe : (detail?.pe || 0),
          pbv: c.pbv > 0 ? c.pbv : (detail?.pbv || 0)
        };
      }
    } catch (_) {}
  }

  if (detail) {
    const ltp = Number(detail.marketPrice || detail.closePrice || detail.ltp || 0);
    if ((!detail.pe || detail.pe <= 0) && detail.eps > 0 && ltp > 0) {
      detail.pe = +(ltp / detail.eps).toFixed(2);
    }
    if ((!detail.pbv || detail.pbv <= 0) && detail.bookValue > 0 && ltp > 0) {
      detail.pbv = +(ltp / detail.bookValue).toFixed(2);
    }
    detail.data = detail;
    // Cache any result that has meaningful data — including negative EPS companies
    if (detail.bookValue > 0 || detail.pe > 0 || detail.eps !== undefined) {
      setCachedStockFundamentals(sym, detail);
    }
    return detail;
  }

  if (cached) {
    cached.data = cached;
    return cached;
  }
  return null;
}

export const fetchLiveStockDetail = fetchStockFundamentals;

// Multi-source backend proxy caller — automatically retries once on transient failure (Render cold-start)
// then falls back to Render production backend so real exchange data is always reached.
let _localProxyCooldownUntil = 0;
export async function fetchFromBackend(path, timeoutMs = 35000) {
  const base = getProxyBase();

  const isLocal = !base || base.includes('localhost') || base.includes('127.0.0.1');
  const localAllowed = !isLocal || (_localProxyState !== 'dead') || Date.now() > _localProxyCooldownUntil;

  // 1. Primary: try configured local proxy unless temporarily cooling down after a failed connection
  if (localAllowed) {
    try {
      const probeTimeout = isLocal
        ? (_localProxyState === 'unknown' ? Math.min(Math.max(timeoutMs, 5000), 12000) : (isServerWarm() ? timeoutMs : Math.min(Math.max(timeoutMs, 4000), 12000)))
        : (isServerWarm() ? timeoutMs : Math.max(timeoutMs, 25000));
      const res = await tryFetchJSON(`${base}${path}`, probeTimeout);
      if (res && res.success !== false) {
        if (!isServerWarm()) { _serverWarmTs = Date.now(); }
        if (isLocal) { _localProxyState = 'alive'; _localProxyCooldownUntil = 0; setLocalProxyState('alive'); }
        return res;
      }
    } catch (_) {
      // Do not permanently blacklist localhost across future calls on a single slow analytical timeout
    }

    // 1b. If running in browser and explicit local proxy base is configured (not ''), also try relative path (via Vite dev server proxy)
    if (isLocal && base && typeof window !== 'undefined' && window.location.protocol !== 'file:') {
      try {
        const res = await tryFetchJSON(path, 2500);
        if (res && res.success !== false) {
          _localProxyState = 'alive';
          _localProxyCooldownUntil = 0;
          setLocalProxyState('alive');
          return res;
        }
      } catch (_) {}
    }

    if (isLocal && _localProxyState === 'unknown') {
      _localProxyCooldownUntil = Date.now() + 5000;
    }
  }

  // 2. Fallback: Render production backend (if primary is a local/dev proxy that's not the Render URL)
  // Skip completely on local desktop browser to avoid cross-origin CORS errors
  if (isLocalBrowserEnv()) {
    return null;
  }

  // Automatic retry with bounded backoff on transient network errors (no 200s UI hangs!)
  const renderBase = 'https://drabyashree-nepse-hub.onrender.com';
  const warm = isServerWarm();
  const maxRetries = warm ? 1 : 2;
  let retries = 0;
  let backoffDelay = 800;

  while (retries <= maxRetries) {
    try {
      const renderTimeout = warm
        ? Math.min(Math.max(timeoutMs, 5000), 12000)
        : Math.min(Math.max(timeoutMs, 10000) + (retries * 5000), 20000);
      const res = await tryFetchJSON(`${renderBase}${path}`, renderTimeout);
      if (res && res.success !== false) {
        _serverWarmTs = Date.now();
        return res;
      }
    } catch (_) {}

    if (retries < maxRetries) {
      retries++;
      await new Promise(r => setTimeout(r, backoffDelay));
      backoffDelay *= 2;
    } else {
      break;
    }
  }
  return null;
}

const NEPSE_BASE = 'https://newweb.nepalstock.com.np/api/nots';
const PROXY = (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`;

// Helper: Return first promise that fulfills with non-empty valid stock array (> 20 items)
function raceFirstValidStockFeed(promiseList) {
  return new Promise((resolve) => {
    let remaining = promiseList.length;
    let settled = false;
    for (const p of promiseList) {
      Promise.resolve(p).then((res) => {
        if (!settled && Array.isArray(res) && res.length > 20) {
          settled = true;
          resolve(res);
        } else {
          remaining--;
          if (remaining === 0 && !settled) resolve(null);
        }
      }).catch(() => {
        remaining--;
        if (remaining === 0 && !settled) resolve(null);
      });
    }
  });
}

async function attemptLiveMarket() {
  const isNative = typeof Capacitor !== 'undefined' && typeof Capacitor.isNativePlatform === 'function' && Capacitor.isNativePlatform();
  const calStatus = getDetailedMarketStatus();
  const isTradingSession = calStatus.isOpen || calStatus.isPreOpen;

  // Process and validate array payload
  const processLive = (rawArr, overallStats) => {
    if (!Array.isArray(rawArr) || rawArr.length < 20) return null;
    const normalized = normalizeLiveArray(rawArr);
    if (!Array.isArray(normalized) || normalized.length < 20) return null;

    if (!MEM_SUMMARY) ensureSnapshot();
    if (MEM_SUMMARY) {
      const sumTurnover = overallStats?.t ? Number(overallStats.t) : normalized.reduce((acc, s) => acc + (s.turnover || 0), 0);
      const sumVolume = overallStats?.q ? Number(overallStats.q) : normalized.reduce((acc, s) => acc + (s.volume || 0), 0);
      const sumTx = overallStats?.tn ? Number(overallStats.tn) : normalized.reduce((acc, s) => acc + (s.transactions || 0), 0);

      if (sumTurnover > 0) MEM_SUMMARY.totalTurnover = sumTurnover;
      if (sumVolume > 0) MEM_SUMMARY.totalTradedShares = sumVolume;
      if (sumTx > 0) MEM_SUMMARY.totalTransactions = sumTx;
      MEM_SUMMARY.isOpen = calStatus.isOpen;
      MEM_SUMMARY.marketStatus = calStatus.isOpen ? 'OPEN' : 'CLOSED';
      MEM_SUMMARY.advances = normalized.filter(s => (s.pChange || 0) > 0).length;
      MEM_SUMMARY.declines = normalized.filter(s => (s.pChange || 0) < 0).length;
      MEM_SUMMARY.unchanged = normalized.filter(s => (s.pChange || 0) === 0 && ((s.volume || 0) > 0 || (s.turnover || 0) > 0)).length;
      MEM_SUMMARY.isSimulated = false;
      MEM_SUMMARY.dataQuality = 'REAL_EXCHANGE';
      MEM_SUMMARY.asOf = new Date().toISOString();
    }
    return normalized;
  };


  // 1. PRIMARY: Official NEPSE NOTS Live feeds (/api/market/live & /api/today-prices)
  // During off-hours or cold start, prioritize fast SQLite-backed /api/today-prices in parallel so Market Dashboard renders in <150ms
  const endpoints = isTradingSession ? ['/api/market/live', '/api/today-prices'] : ['/api/today-prices', '/api/market/live'];
  try {
    const todayIso = formatNptDateIso(new Date());
    const fastStocks = await Promise.any(endpoints.map(async (endpoint) => {
      const res = await fetchFromBackend(endpoint, isTradingSession ? 10000 : 6000);
      const isStale = res?.isStale === true ||
        res?.source === 'LAST_KNOWN_OFFICIAL_SNAPSHOT' ||
        res?.source === 'LAST_KNOWN_SNAPSHOT_FALLBACK';
      if (isTradingSession && isStale) throw new Error('Stale during active session');
      const arr = res?.data ?? (Array.isArray(res) ? res : null);
      if (arr && arr.length > 20) {
        if (isTradingSession) {
          const allDbFallback = arr.every(s => s?.source === 'drabyashree_ledger_db');
          let dated = 0;
          let hasToday = false;
          for (const item of arr) {
            const dStr = String(item?.businessDate || item?.date || '').slice(0, 10);
            if (/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
              dated++;
              if (dStr >= todayIso) { hasToday = true; break; }
            }
          }
          if (allDbFallback || (dated > 0 && !hasToday)) {
            throw new Error('Prior-session snapshot during active session');
          }
        }
        const processed = processLive(arr, null);
        if (processed && processed.length > 20) return processed;
      }
      throw new Error('No stocks from ' + endpoint);
    }));
    if (fastStocks && fastStocks.length > 20) return fastStocks;
  } catch (_) {}

  // 2. SECONDARY: Fall back to MeroLagani scrapers if official NOTS feeds fail
  const fallbackTasks = [];
  if (!isNative && !isLocalBrowserEnv()) {
    fallbackTasks.push((async () => {
      try {
        const corsUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent('https://merolagani.com/handlers/webrequesthandler.ashx?type=market_summary')}`;
        const j = await tryFetchJSON(corsUrl, 5000);
        if (j && (j.stock?.detail || j.turnover?.detail)) {
          const parsed = parseMeroLaganiJson(j);
          if (parsed && parsed.length > 20) {
            return processLive(parsed, j.overall);
          }
        }
      } catch (_) {}
      return null;
    })());
  }

  fallbackTasks.push((async () => {
    try {
      const j = await fetchFromBackend('/api/mero/market-summary', 35000);
      const arr = j?.data ?? j?.stocks ?? (Array.isArray(j) ? j : null);
      if (arr && arr.length > 20) {
        return processLive(arr, j?.turnover ? { t: j.turnover } : null);
      }
    } catch (_) {}
    return null;
  })());

  if (isNative) {
    fallbackTasks.push((async () => {
      try {
        const directUrl = 'https://merolagani.com/handlers/webrequesthandler.ashx?type=market_summary';
        const j = await tryFetchJSON(directUrl, 4500);
        if (j && (j.stock?.detail || j.turnover?.detail)) {
          const parsed = parseMeroLaganiJson(j);
          if (parsed && parsed.length > 20) {
            return processLive(parsed, j.overall);
          }
        }
      } catch (_) {}
      return null;
    })());
  }

  const raceWinner = await raceFirstValidStockFeed(fallbackTasks);
  if (raceWinner && raceWinner.length > 20) {
    return raceWinner;
  }

  // 2. FALLBACK STAGE: If concurrent primary sources missed, directly call production Render (skip on local browser to prevent CORS)
  if (!isLocalBrowserEnv()) {
    for (const endpoint of ['/api/market/live', '/api/today-prices', '/api/mero/market-summary']) {
      try {
        const j = await tryFetchJSON(`https://drabyashree-nepse-hub.onrender.com${endpoint}`, 6000);
        const arr = j?.data ?? j?.stocks ?? (Array.isArray(j) ? j : null);
        if (Array.isArray(arr) && arr.length > 20) {
          const normalized = processLive(arr, null);
          if (normalized) return normalized;
        }
      } catch (_) {}
    }
  }

  // 3. Web Public CORS Proxy fallback for MeroLagani (second attempt with longer timeout)
  if (!isLocalBrowserEnv()) {
    try {
      const corsUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent('https://merolagani.com/handlers/webrequesthandler.ashx?type=market_summary')}`;
      const j = await tryFetchJSON(corsUrl, 8000);
      if (j && (j.stock?.detail || j.turnover?.detail)) {
        const parsed = parseMeroLaganiJson(j);
        if (parsed && parsed.length > 20) {
          return processLive(parsed, j.overall);
        }
      }
    } catch (_) {}
  }

  return null;
}

function normalizeLiveArray(arr) {
  ensureSnapshot();
  const base = (MEM_STOCKS && MEM_STOCKS.length > 100) ? MEM_STOCKS : buildEnrichedSnapshot().stocks;
  const bySym = new Map(base.map(s => [s.symbol, s]));
  const day = todayKey();
  const out = [];
  const updatedSymbols = new Set();

  for (const r of arr.slice(0, 600)) {
    const symRaw = r.symbol ?? r.scrip ?? r.ticker ?? r.companySymbol ?? r.businessSymbol;
    if (!symRaw) continue;
    const sym = String(symRaw).trim().toUpperCase();
    if (updatedSymbols.has(sym)) continue;
    updatedSymbols.add(sym);
    const prev = bySym.get(sym);

    const ltp = Number(r.lastTradedPrice ?? r.lastUpdatedPrice ?? r.ltp ?? r.closePrice ?? r.latestPrice ?? prev?.ltp ?? 0);
    if (!ltp) continue;

    const rawPrev = Number(r.previousClose ?? r.previousDayClosePrice ?? r.prevClose ?? prev?.prevClose ?? 0);
    const prevClose = (rawPrev > 0 ? rawPrev : ltp) || ltp;
    const chg = (prevClose > 0 && ltp > 0)
      ? +(ltp - prevClose).toFixed(2)
      : Number(r.pointChange ?? r.change ?? 0);
    const pCh = (prevClose > 0 && ltp > 0)
      ? +(((chg / prevClose) * 100).toFixed(2))
      : Number(r.percentageChange ?? r.pChange ?? r.schange ?? 0);
    const open = Number(r.openPrice ?? r.open ?? prev?.open ?? ltp) || ltp;
    const high = Number(r.highPrice ?? r.high ?? Math.max(ltp, open)) || Math.max(ltp, open);
    const low = Number(r.lowPrice ?? r.low ?? Math.min(ltp, open)) || Math.min(ltp, open);
    const vol = Number(r.totalTradeQuantity ?? r.totalTradedQuantity ?? r.totalVolume ?? r.volume ?? r.vol ?? prev?.volume ?? 0) || 0;
    const turnover = Number(r.totalTradeValue ?? r.totalTradedValue ?? r.turnover ?? prev?.turnover ?? Math.round(vol * ltp)) || Math.round(vol * ltp);
    const rawHi52 = r.fiftyTwoWeekHigh ?? r.high52w ?? prev?.high52w ?? null;
    const hi52 = (rawHi52 !== null && rawHi52 !== undefined && !isNaN(Number(rawHi52))) ? Number(rawHi52) : null;
    const rawLo52 = r.fiftyTwoWeekLow ?? r.low52w ?? prev?.low52w ?? null;
    const lo52 = (rawLo52 !== null && rawLo52 !== undefined && !isNaN(Number(rawLo52))) ? Number(rawLo52) : null;

    // Preserve authentic company name and sector from universe map if incoming is only symbol
    const uni = Array.isArray(NEPSE_UNIVERSE) ? NEPSE_UNIVERSE.find(u => u && u.symbol === sym) : null;
    const fullIncomingName = (r.securityName && r.securityName !== sym) ? r.securityName : (r.name && r.name !== sym ? r.name : (r.companyName && r.companyName !== sym ? r.companyName : null));
    const companyName = fullIncomingName || uni?.name || prev?.companyName || prev?.name || sym;
    const sector = (r.sectorName && r.sectorName !== 'Unknown') ? r.sectorName : ((r.sector && r.sector !== 'Unknown') ? r.sector : (uni?.sector || prev?.sector || 'Others'));

    let realEma50 = r.ema50 ? Number(r.ema50) : (prev?.isRealEma ? prev.ema50 : null);
    let realEma20 = r.ema20 ? Number(r.ema20) : (prev?.isRealEma ? prev.ema20 : null);
    let realRsi = r.rsi ? Number(r.rsi) : null;
    let realMacd = (r.macd && typeof r.macd === 'object' && r.macd.histogram !== undefined) ? r.macd : null;
    let isRealEma = Boolean(realEma50);
    const cachedHist = getCachedRealPriceHistory(sym);
    if (Array.isArray(cachedHist) && cachedHist.length >= 15) {
      const sorted = cachedHist.slice().sort((a, b) => new Date(a.date) - new Date(b.date));
      const cList = sorted.map(c => Number(c.close ?? c.ltp ?? 0)).filter(c => c > 0);
      if (cList.length >= 15) {
        if (!realEma50) {
          const s50 = calculateEMA(cList, Math.min(50, cList.length));
          // B1: EMA array has null prefix for warm-up positions; get last non-null
          const last50 = s50.filter(v => v !== null);
          if (last50.length > 0) {
            realEma50 = Number(last50[last50.length - 1].toFixed(1));
            isRealEma = true;
          }
        }

        if (!realRsi) {
          const rVal = calculateRSI(cList, 14);
          if (rVal != null && !isNaN(rVal)) {
            realRsi = Number(rVal.toFixed(1));
          }
        }
        if (!realMacd && cList.length >= 26) {
          const mRes = calculateMACD(cList);
          // B2: MACD now returns null values when insufficient; skip if isInsufficient
          if (mRes && !mRes.isInsufficient && mRes.line !== null) {
            realMacd = {
              macdLine: Number(mRes.line),
              signal:   Number(mRes.signal),
              histogram: Number(mRes.histogram)
            };
          }
        }
      }
      if (!realEma20 && cList.length >= 10) {
        // B1: EMA returns array with null prefix — find last non-null value
        const s20 = calculateEMA(cList, Math.min(20, cList.length));
        const last20 = s20.filter(v => v !== null);
        if (last20.length > 0) realEma20 = Number(last20[last20.length - 1].toFixed(1));
      }

    }

    // Authentic Indicators: calculated from genuine candle series when cached
    const rsi = realRsi ?? r.rsi ?? prev?.rsi ?? null;
    const macd = realMacd || ((r.macd && typeof r.macd === 'object' && r.macd.histogram !== undefined)
      ? r.macd
      : (prev?.macd || null));

    const ema20 = realEma20 || (r.ema20 ? Number(r.ema20) : (prev?.ema20 ? Number(prev.ema20) : null));
    const ema50 = realEma50 || (r.ema50 ? Number(r.ema50) : (prev?.ema50 ? Number(prev.ema50) : null));
    const ema200 = (r.ema200 ? Number(r.ema200) : (prev?.ema200 ? Number(prev.ema200) : null));
    const cachedCandles = getCachedRealPriceHistory(sym);
    const cachedCloses = Array.isArray(cachedCandles)
      ? cachedCandles.map(c => Number(c?.close || c?.ltp || 0)).filter(v => Number.isFinite(v) && v > 0)
      : [];
    const sma20 = cachedCloses.length >= 20
      ? +(cachedCloses.slice(-20).reduce((a, b) => a + b, 0) / 20).toFixed(2)
      : (r.sma20 ? Number(r.sma20) : (prev?.sma20 ? Number(prev.sma20) : null));
    const sma50 = cachedCloses.length >= 50
      ? +(cachedCloses.slice(-50).reduce((a, b) => a + b, 0) / 50).toFixed(2)
      : (r.sma50 ? Number(r.sma50) : (prev?.sma50 ? Number(prev.sma50) : null));
    const bollinger = prev?.bollinger || null;

    const rawSurge = r.volumeSurgeRatio ?? prev?.volumeSurgeRatio ?? null;
    let volumeSurgeRatio = (rawSurge !== null && rawSurge !== undefined && isFinite(Number(rawSurge)) && Number(rawSurge) > 0)
      ? Number(rawSurge)
      : null;

    let computedZFromHistory = null;
    if (vol > 0 && Array.isArray(cachedCandles) && cachedCandles.length >= 5) {
      const hist20 = cachedCandles.slice(-20).map(c => Number(c.volume) || 0).filter(v => v >= 0);
      const avgVol = hist20.reduce((s, v) => s + v, 0) / Math.max(1, hist20.length);
      if (volumeSurgeRatio === null && avgVol > 0) {
        volumeSurgeRatio = +(vol / avgVol).toFixed(2);
      }
      if (hist20.length >= 10 && avgVol > 0) {
        const variance = hist20.reduce((s, v) => s + Math.pow(v - avgVol, 2), 0) / hist20.length;
        const stdDev = Math.sqrt(Math.max(0, variance));
        if (stdDev > 1e-6) {
          computedZFromHistory = +((vol - avgVol) / stdDev).toFixed(2);
        }
      }
    }
    const rawZ = r.volumeZScore ?? prev?.volumeZScore ?? null;
    const volumeZScore = computedZFromHistory !== null
      ? computedZFromHistory
      : ((rawZ !== null && rawZ !== undefined && isFinite(Number(rawZ))) ? Number(rawZ) : null);

    const technicalScore = prev?.technicalScore ?? null;
    const technicalRating = prev?.technicalRating ?? (technicalScore >= 65 ? 'Buy' : technicalScore <= 40 ? 'Sell' : 'Neutral');
    const dayRange = (high || ltp) - (low || ltp);
    const clv = dayRange > 0 ? (((ltp - (low || ltp)) - ((high || ltp) - ltp)) / dayRange) : 0;
    // Refresh stealth score every ~5 minutes (300s) or compute if never set
    const lastStealthTs = prev?._stealthTs || 0;
    const nowTs = Date.now();
    let stealthAccumulation = prev?.stealthAccumulation ?? null;
    const shouldRefreshStealth = stealthAccumulation === null || (nowTs - lastStealthTs > 300000);

    if (shouldRefreshStealth) {
      const intradayProxy = {
        ltp, high: high || ltp, low: low || ltp, open: open || ltp,
        pChange: pCh, volumeSurgeRatio: isFinite(volumeSurgeRatio) ? volumeSurgeRatio : 1.0,
        volumeZScore: isFinite(volumeZScore) ? volumeZScore : 0,
        high52w: hi52 || null, low52w: lo52 || null,
      };
      stealthAccumulation = calculateStealthAccumulationScore(
        intradayProxy,
        Array.isArray(cachedCandles) && cachedCandles.length >= 5 ? cachedCandles : [],
        undefined
      );
      // DEV: log initial stealth computations to track startup performance
      if (typeof process !== 'undefined' && process.env && process.env.NODE_ENV === 'development' && lastStealthTs === 0) {
        console.debug('[Stealth] Initial compute for ' + sym + ': ' + stealthAccumulation);
      }
    }

    const sharesM = prev?.sharesOut || uni?.sharesOut || null;
    const marketCap = prev?.marketCap || (sharesM ? Math.floor(ltp * sharesM * 1e6) : null);
    const cachedFund = getCachedStockFundamentals(sym);
    const toNullNum = (v) => (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
    const eps = toNullNum(cachedFund?.eps ?? r.eps ?? prev?.eps);
    const bvps = toNullNum(cachedFund?.bookValue ?? r.bookValue ?? r.bvps ?? prev?.bvps ?? prev?.bookValue);
    const pe = toNullNum(cachedFund?.pe ?? r.pe) ?? (eps != null && eps > 0 && ltp > 0 ? +(ltp / eps).toFixed(2) : null);
    const pb = toNullNum(cachedFund?.pbv ?? r.pb ?? r.pbv) ?? (bvps != null && bvps > 0 && ltp > 0 ? +(ltp / bvps).toFixed(2) : null);
    const roe = toNullNum(cachedFund?.roe ?? r.roe ?? prev?.roe) ?? (eps != null && bvps != null && bvps > 0 ? +((eps / bvps) * 100).toFixed(2) : null);
    const npl = toNullNum(cachedFund?.npl ?? r.npl ?? prev?.npl);
    const car = toNullNum(cachedFund?.car ?? r.car ?? prev?.car);
    const distributableEps = toNullNum(cachedFund?.distributableEps ?? r.distributableEps ?? prev?.distributableEps);

    // Mandatory 15% Daily Circuit Limits
    const circuitLimitPct = 15.0;
    const circuitCeiling = +(prevClose * (1 + circuitLimitPct / 100)).toFixed(1);
    const circuitFloor = +(prevClose * (1 - circuitLimitPct / 100)).toFixed(1);
    const isUpperCircuit = pCh >= 14.85;
    const isLowerCircuit = pCh <= -14.85;
    const isCircuitHit = isUpperCircuit || isLowerCircuit;

    // dpi must be declared here — it is referenced in out.push() but was previously undefined
    const dpi = Number(r.dpi ?? prev?.dpi ?? null) || null;
    const tx = Number(r.totalTrades ?? r.totalTransactions ?? r.transactions ?? prev?.transactions ?? 0) || 0;

    // Preserve authentic broker summary and broker concentration metrics
    const brokerAnalysis = r.brokerAnalysis || prev?.brokerAnalysis || null;
    const bcr3BuyPct = Number(r.bcr3BuyPct ?? brokerAnalysis?.bcr3BuyPct ?? prev?.bcr3BuyPct ?? 0);
    const bcr5BuyPct = Number(r.bcr5BuyPct ?? brokerAnalysis?.bcr5BuyPct ?? prev?.bcr5BuyPct ?? 0);
    const bcr3SellPct = Number(r.bcr3SellPct ?? brokerAnalysis?.bcr3SellPct ?? prev?.bcr3SellPct ?? 0);
    const bcr5SellPct = Number(r.bcr5SellPct ?? brokerAnalysis?.bcr5SellPct ?? prev?.bcr5SellPct ?? 0);
    const nbar = Number(r.nbar ?? brokerAnalysis?.nbar ?? prev?.nbar ?? 0);
    const lbas = Number(r.lbas ?? brokerAnalysis?.lbas ?? prev?.lbas ?? 0);
    const topBuyers = r.topBuyers || brokerAnalysis?.topBuyers || prev?.topBuyers || [];
    const topSellers = r.topSellers || brokerAnalysis?.topSellers || prev?.topSellers || [];
    const topNetBuyers = r.topNetBuyers || brokerAnalysis?.topNetBuyers || prev?.topNetBuyers || [];
    const topNetSellers = r.topNetSellers || brokerAnalysis?.topNetSellers || prev?.topNetSellers || [];
    const topAccumulator = r.topAccumulator || brokerAnalysis?.topAccumulator || prev?.topAccumulator || topNetBuyers[0] || null;
    const topDistributor = r.topDistributor || brokerAnalysis?.topDistributor || prev?.topDistributor || topNetSellers[0] || null;
    const adSignal = r.adSignal || brokerAnalysis?.adSignal || prev?.adSignal || 'Neutral';
    const adRatio = Number(r.adRatio ?? brokerAnalysis?.adRatio ?? prev?.adRatio ?? 0);
    const adStrength = r.adStrength || brokerAnalysis?.adStrength || prev?.adStrength || '0%';
    const concentrationPct = Number(r.concentrationPct ?? brokerAnalysis?.concentrationPct ?? prev?.concentrationPct ?? bcr3BuyPct ?? 0);
    const bcr5NetPct = Number(r.bcr5NetPct ?? brokerAnalysis?.bcr5NetPct ?? prev?.bcr5NetPct ?? 0);
    const scr3NetPct = Number(r.scr3NetPct ?? brokerAnalysis?.scr3NetPct ?? prev?.scr3NetPct ?? 0);
    const smartMoneyNetFlowPct = Number(r.smartMoneyNetFlowPct ?? brokerAnalysis?.smartMoneyNetFlowPct ?? prev?.smartMoneyNetFlowPct ?? 0);
    const phase = r.phase || brokerAnalysis?.phase || prev?.phase || 'NEUTRAL_RETAIL';
    const phaseLabel = r.phaseLabel || brokerAnalysis?.phaseLabel || prev?.phaseLabel || 'Normal Retail Flow';

    if (brokerAnalysis && brokerAnalysis.isRealFloorsheet) {
      setCachedBrokerData(sym, brokerAnalysis);
    }

    // C3: Classify liquidity based on today's turnover
    const liquidity = classifyLiquidity({ turnover });

    const resolvedRowDate = String(r.businessDate || r.date || '').slice(0, 10) || getExpectedSessionDate();
    out.push({
      ...(prev || {}),
      symbol: sym,
      name: companyName,
      companyName,
      sector,
      businessDate: resolvedRowDate,
      date: resolvedRowDate,
      ltp, closePrice: ltp, latestPrice: ltp,
      open, high, low, prevClose, previousClose: prevClose,
      change: chg,
      pChange: pCh, percentageChange: pCh,
      volume: vol, totalTradedQuantity: vol, totalTradeQuantity: vol,
      turnover, totalTurnover: turnover, totalTradeValue: turnover,
      transactions: tx, totalTransactions: tx, totalTrades: tx,
      brokerAnalysis,
      realBrokerAnalysis: brokerAnalysis,
      bcr3BuyPct,
      bcr5BuyPct,
      bcr3SellPct,
      bcr5SellPct,
      nbar,
      lbas,
      topBuyers,
      topSellers,
      topNetBuyers,
      topNetSellers,
      topAccumulator,
      topDistributor,
      adSignal,
      adRatio,
      adStrength,
      concentrationPct,
      bcr5NetPct,
      scr3NetPct,
      smartMoneyNetFlowPct,
      phase,
      phaseLabel,
      high52w: hi52, low52w: lo52,
      week52HighDist: hi52 ? +(((ltp - hi52) / hi52) * 100).toFixed(2) : null,
      week52LowDist: lo52 ? +(((ltp - lo52) / lo52) * 100).toFixed(2) : null,
      pe, eps, bvps, bookValue: bvps, pb, pbv: pb, roe, npl, car, distributableEps, marketCap, sharesOut: sharesM,
      rsi, macd, ema20, ema50, ema200, sma20, sma50, bollinger,
      volumeZScore, volumeSurgeRatio,
      technicalScore, technicalRating, dpi,
      stealthAccumulation, _stealthTs: shouldRefreshStealth ? nowTs : lastStealthTs,
      floatTurnoverPct: (turnover && marketCap) ? +((turnover / Math.max(1, marketCap)) * 100).toFixed(3) : 0,
      isBreakout: (pCh > 0) && (pCh >= 3 || Boolean(hi52 && ltp >= hi52 * 0.98)),
      isVolumeShocker: volumeZScore && volumeZScore >= 1.5,
      candlestickPattern: prev?.candlestickPattern || null,
      promoterHolding: toNullNum(cachedFund?.promoterHolding ?? r.promoterHolding ?? prev?.promoterHolding),
      beta: Number(prev?.beta ?? null),
      dividendYield: Number(cachedFund?.dividendYield ?? prev?.dividendYield ?? 0),
      listedShares: sharesM ? sharesM * 1e6 : null,
      circuitLimitPct,
      circuitCeiling,
      circuitFloor,
      isCircuitHit,
      isUpperCircuit,
      isLowerCircuit,
      // C3: Liquidity classification
      liquidityClass: liquidity.class,
      liquidityLabel: liquidity.label,
      isIlliquid: liquidity.isIlliquid,
      liquidityWarning: liquidity.warning,
      // Real exchange quote flag
      isSimulated: false,
      isRealQuote: true,
      // C4: Data freshness — ISO timestamp of when this quote was received
      dataFetchedAt: new Date().toISOString(),
    });


  }

  // Preserve remaining equities from base universe so untraded scrips remain searchable with previous close
  for (const s of base) {
    if (!updatedSymbols.has(s.symbol)) {
      out.push({
        ...s,
        volume: 0,
        totalTradedQuantity: 0,
        totalTradeQuantity: 0,
        turnover: 0,
        totalTurnover: 0,
        totalTradeValue: 0,
        transactions: 0,
        totalTransactions: 0,
        totalTrades: 0,
        change: 0,
        pChange: 0,
        percentageChange: 0,
        open: s.ltp || s.closePrice || s.prevClose || 0,
        high: s.ltp || s.closePrice || s.prevClose || 0,
        low: s.ltp || s.closePrice || s.prevClose || 0,
        closePrice: s.ltp || s.closePrice || s.prevClose || 0
      });
    }
  }

  return out.length > 20 ? out : [];
}

// ── Background Fundamentals Prefetch ──────────────────────────────────────────
// After a fresh live market fetch, silently enrich the top-80 stocks with real
// EPS, PE, and Book Value so screener filters work without manual modal opens.
let _fundPrefetchRunning = false;
let _lastFundPrefetchTs = 0;
const FUND_PREFETCH_COOLDOWN_MS = 10 * 60 * 1000; // Run at most once per 10 minutes
export async function prefetchFundamentalsForUniverse() {
  if (_fundPrefetchRunning) return;
  if (Date.now() - _lastFundPrefetchTs < FUND_PREFETCH_COOLDOWN_MS) return;
  _fundPrefetchRunning = true;
  _lastFundPrefetchTs = Date.now();
  try {
    // Wait briefly so initial paint / user refresh stays instantaneous
    await new Promise(r => setTimeout(r, 3500));
    ensureSnapshot();
    if (!MEM_STOCKS || MEM_STOCKS.length === 0) return;
    // Pick top 50 by turnover — these are the stocks screener users care about most
    const topStocks = [...MEM_STOCKS]
      .sort((a, b) => (b.turnover || 0) - (a.turnover || 0))
      .slice(0, 50)
      .map(s => s.symbol)
      .filter(Boolean);

    // Only prefetch stocks that do not already have verified cached fundamentals
    const neededStocks = topStocks.filter(sym => {
      const c = getCachedStockFundamentals(sym);
      return !c || (c.eps === undefined && !c.bookValue);
    }).slice(0, 12);

    if (neededStocks.length === 0) return;

    const CONCURRENCY = 2;
    for (let i = 0; i < neededStocks.length; i += CONCURRENCY) {
      const batch = neededStocks.slice(i, i + CONCURRENCY);
      await Promise.allSettled(batch.map(async (sym) => {
        try {
          const fund = await fetchStockFundamentals(sym);
          if (!fund) return;
          const idx = MEM_STOCKS ? MEM_STOCKS.findIndex(s => s.symbol === sym) : -1;
          if (idx === -1) return;
          // Only update if we got real data (non-zero)
          if (fund.eps !== undefined && fund.eps !== null) MEM_STOCKS[idx].eps = fund.eps;
          if (fund.pe && fund.pe > 0) MEM_STOCKS[idx].pe = fund.pe;
          if (fund.bookValue && fund.bookValue > 0) {
            MEM_STOCKS[idx].bvps = fund.bookValue;
            MEM_STOCKS[idx].bookValue = fund.bookValue;
          }
          if (fund.pbv && fund.pbv > 0) MEM_STOCKS[idx].pb = fund.pbv;
          if (fund.dividendYield !== undefined) MEM_STOCKS[idx].dividendYield = fund.dividendYield;
          if (fund.promoterHolding) MEM_STOCKS[idx].promoterHolding = fund.promoterHolding;
        } catch (_) {}
      }));
      // Small delay between batches to avoid hammering the proxy
      await new Promise(r => setTimeout(r, 1000));
    }
    // Persist enriched snapshot with real fundamentals
    if (MEM_STOCKS && MEM_STOCKS.length > 0) persistStocks(MEM_STOCKS);
  } finally {
    _fundPrefetchRunning = false;
  }
}

// PUBLIC API
let _inFlightLiveMarketPromise = null;
let _lastLiveMarketResult = null;
let _lastLiveMarketTime = 0;

export async function fetchLiveMarket(date = '') {
  ensureSnapshot();
  const reqDate = String(date || '').trim();
  const todayIso = formatNptDateIso(new Date());
  const isLive = !reqDate || reqDate === todayIso;
  const now = Date.now();

  if (isLive && _lastLiveMarketResult && (now - _lastLiveMarketTime < 2000)) {
    return _lastLiveMarketResult;
  }
  if (isLive && _inFlightLiveMarketPromise) {
    return _inFlightLiveMarketPromise;
  }

  const runTask = (async () => {
    if (reqDate && reqDate !== todayIso) {
      try {
        const res = await fetchFromBackend(`/api/today-prices?date=${encodeURIComponent(reqDate)}`, 35000);
        const arr = res?.data || (Array.isArray(res) ? res : []);
        if (Array.isArray(arr) && arr.length > 20) {
          return { data: arr, source: 'historical', marketStatus: getDetailedMarketStatus(), isFreshFeed: false, date: reqDate };
        }
      } catch (_) {}
      return { data: [], source: 'historical_unavailable', marketStatus: getDetailedMarketStatus(), isFreshFeed: false, date: reqDate, isEmpty: true };
    }

    const live = await attemptLiveMarket();
    if (live && live.length) {
      persistStocks(live);
      // Background: prefetch fundamentals for top stocks so screener filters work
      prefetchFundamentalsForUniverse().catch(() => {});
      clearDynamicMarketHalt();
      const marketStatus = getDetailedMarketStatus();
      LAST_SOURCE = marketStatus.isEmergencyHalt ? 'halt-confirmed' : (marketStatus.isOpen ? 'live' : 'closing');
      return { data: live, source: LAST_SOURCE, marketStatus, isFreshFeed: true };
    }
    const marketStatus = getDetailedMarketStatus();
    const lastSavedDate = typeof window !== 'undefined' ? localStorage.getItem('nepse_stocks_session_date') : null;
    const isTodaySession = lastSavedDate && lastSavedDate === getLatestTradingDateStr();
    // Detect if MEM_STOCKS is from buildEnrichedSnapshot (all volumes=0, all changes=0) → cold-start simulation
    const isSimulated = !MEM_STOCKS || MEM_STOCKS.length === 0 ||
      (MEM_STOCKS.slice(0, 10).every(s => (s.volume || 0) === 0 && (s.pChange || 0) === 0));
    LAST_SOURCE = marketStatus.isEmergencyHalt ? 'halt-confirmed' : (isTodaySession ? (marketStatus.isOpen ? 'live' : 'closing') : 'yesterday');
    return { data: MEM_STOCKS, source: LAST_SOURCE, marketStatus, isFreshFeed: false, isSimulatedData: isSimulated };
  })();

  if (isLive) {
    _inFlightLiveMarketPromise = runTask;
  }

  try {
    const res = await runTask;
    if (isLive && res && Array.isArray(res.data) && res.data.length > 20) {
      _lastLiveMarketResult = res;
      _lastLiveMarketTime = Date.now();
    }
    return res;
  } finally {
    if (isLive) {
      _inFlightLiveMarketPromise = null;
    }
  }
}

export async function fetchMarketSummary(targetDate) {
  ensureSnapshot();
  const isHist = Boolean(targetDate && String(targetDate).trim());
  let marketStatus = getDetailedMarketStatus();
  const defaultSource = isHist
    ? 'historical-ledger'
    : (marketStatus.isEmergencyHalt ? 'halt-confirmed' : (marketStatus.isOpen ? 'live' : 'closing'));

  // Trigger background news cross-verification only if clock says open but turnover is literally zero after 11:30 AM
  if (!isHist && marketStatus.isOpen && !marketStatus.isEmergencyHalt) {
    const memTurnover = Number(MEM_SUMMARY?.totalTurnover || 0);
    const nptMins = marketStatus.nptTotalMinutes || 0;
    if (memTurnover === 0 && nptMins >= 11 * 60 + 30) {
      import('../services/merolaganiNewsService.js').then(m => m.detectMarketHaltFromNews()).catch(() => {});
    }
  }

  // 1. Try backend proxy /api/market/summary
  try {
    const sumUrl = `/api/market/summary` + (targetDate ? `?date=${encodeURIComponent(targetDate)}` : "");
    const pSum = await fetchFromBackend(sumUrl, 10000);
    const d = pSum?.data;
    if (d && (d.nepseIndex || d.totalTurnover !== undefined)) {
      if (!isHist) {
        const isZeroTurnover = Number(d.totalTurnover || 0) === 0;
        if (!isZeroTurnover) {
          clearDynamicMarketHalt();
          marketStatus = getDetailedMarketStatus();
        } else if (marketStatus.isOpen && (marketStatus.nptTotalMinutes || 0) >= 11 * 60 + 30) {
          import('../services/merolaganiNewsService.js').then(m => m.detectMarketHaltFromNews()).catch(() => {});
        }
        if (MEM_SUMMARY) {
          if (d.nepseIndex) MEM_SUMMARY.nepseIndex = Number(d.nepseIndex);
          if (d.change) MEM_SUMMARY.change = Number(d.change);
          if (d.changePercent) MEM_SUMMARY.changePercent = Number(d.changePercent);
          if (d.totalTurnover) MEM_SUMMARY.totalTurnover = Number(d.totalTurnover);
          if (d.totalTradedShares) MEM_SUMMARY.totalTradedShares = Number(d.totalTradedShares);
          if (d.totalTransactions) MEM_SUMMARY.totalTransactions = Number(d.totalTransactions);
          if (d.advances != null && (d.advances > 0 || d.declines > 0)) MEM_SUMMARY.advances = Number(d.advances);
          if (d.declines != null && (d.advances > 0 || d.declines > 0)) MEM_SUMMARY.declines = Number(d.declines);
          if (d.unchanged != null) MEM_SUMMARY.unchanged = Number(d.unchanged);
        }
      }
      const cachedNepse = !isHist ? getCachedIndices()?.nepse : null;
      return {
        data: {
          nepseIndex: d.nepseIndex ? Number(d.nepseIndex) : (!isHist && MEM_SUMMARY?.nepseIndex ? Number(MEM_SUMMARY.nepseIndex) : (cachedNepse?.value || null)),
          change: d.change != null ? Number(d.change) : (!isHist && MEM_SUMMARY?.change != null ? Number(MEM_SUMMARY.change) : (cachedNepse?.change ?? null)),
          changePercent: d.changePercent != null ? Number(d.changePercent) : (!isHist && MEM_SUMMARY?.changePercent != null ? Number(MEM_SUMMARY.changePercent) : (cachedNepse?.pChange ?? null)),
          totalTurnover: Number(d.totalTurnover || (!isHist ? MEM_SUMMARY?.totalTurnover : 0) || 0),
          totalTradedShares: Number(d.totalTradedShares || (!isHist ? MEM_SUMMARY?.totalTradedShares : 0) || 0),
          totalTransactions: Number(d.totalTransactions || (!isHist ? MEM_SUMMARY?.totalTransactions : 0) || 0),
          marketStatus: isHist ? 'CLOSED' : (marketStatus.isEmergencyHalt ? 'EMERGENCY_HALT' : (marketStatus.isOpen ? 'OPEN' : 'CLOSED')),
          advances: (d.advances != null && (d.advances > 0 || d.declines > 0)) ? Number(d.advances) : (!isHist ? (MEM_SUMMARY?.advances ?? null) : (d.advances ?? null)),
          declines: (d.declines != null && (d.advances > 0 || d.declines > 0)) ? Number(d.declines) : (!isHist ? (MEM_SUMMARY?.declines ?? null) : (d.declines ?? null)),
          unchanged: d.unchanged != null ? Number(d.unchanged) : (!isHist ? (MEM_SUMMARY?.unchanged ?? null) : null),
        },
        source: defaultSource,
      };
    }
  } catch (_) {}

  // 2. Direct MeroLagani market_summary handler for overall live turnover & trade counts (live sessions only)
  if (!isHist) {
    try {
      const directUrl = 'https://merolagani.com/handlers/webrequesthandler.ashx?type=market_summary';
      const j = await tryFetchJSON(directUrl, 8000);
      if (j?.overall && j.overall.t) {
        const totalTurnover = Number(j.overall.t) || MEM_SUMMARY?.totalTurnover || 0;
        const totalTradedShares = Number(j.overall.q) || MEM_SUMMARY?.totalTradedShares || 0;
        const totalTransactions = Number(j.overall.tn) || MEM_SUMMARY?.totalTransactions || 0;
        if (totalTurnover > 0) {
          clearDynamicMarketHalt();
          marketStatus = getDetailedMarketStatus();
        }
        if (MEM_SUMMARY) {
          MEM_SUMMARY.totalTurnover = totalTurnover;
          MEM_SUMMARY.totalTradedShares = totalTradedShares;
          MEM_SUMMARY.totalTransactions = totalTransactions;
        }
        const cachedNepseDirect = getCachedIndices()?.nepse;
        return {
          data: {
            nepseIndex: MEM_SUMMARY?.nepseIndex ? Number(MEM_SUMMARY.nepseIndex) : (cachedNepseDirect?.value || null),
            change: MEM_SUMMARY?.change != null ? Number(MEM_SUMMARY.change) : (cachedNepseDirect?.change ?? null),
            changePercent: MEM_SUMMARY?.changePercent != null ? Number(MEM_SUMMARY.changePercent) : (cachedNepseDirect?.pChange ?? null),
            totalTurnover,
            totalTradedShares,
            totalTransactions,
            marketStatus: marketStatus.isEmergencyHalt ? 'EMERGENCY_HALT' : (marketStatus.isOpen ? 'OPEN' : 'CLOSED'),
            advances: MEM_SUMMARY?.advances, declines: MEM_SUMMARY?.declines, unchanged: MEM_SUMMARY?.unchanged,
          },
          source: defaultSource,
        };
      }
    } catch (_) {}
  }

  return { data: isHist ? null : MEM_SUMMARY, source: isHist ? defaultSource : LAST_SOURCE };
}

export async function fetchMerolaganiSummaryDirect() {
  ensureSnapshot();
  return { stocks: MEM_STOCKS };
}

const rank = (fn, n = 25) => {
  ensureSnapshot();
  return [...MEM_STOCKS].sort(fn).slice(0, n);
};

export async function fetchTopGainers(date) {
  if (date) {
    try {
      const res = await fetchFromBackend(`/api/market/top-gainers?date=${encodeURIComponent(date)}`, 35000);
      if (res?.data && Array.isArray(res.data) && res.data.length > 0) return { data: res.data };
    } catch (_) {}
  }
  return { data: rank((a, b) => b.pChange - a.pChange) };
}
export async function fetchTopLosers(date) {
  if (date) {
    try {
      const res = await fetchFromBackend(`/api/market/top-losers?date=${encodeURIComponent(date)}`, 35000);
      if (res?.data && Array.isArray(res.data) && res.data.length > 0) return { data: res.data };
    } catch (_) {}
  }
  return { data: rank((a, b) => a.pChange - b.pChange) };
}
export async function fetchTopVolume(date) {
  if (date) {
    try {
      const res = await fetchFromBackend(`/api/market/top-volume?date=${encodeURIComponent(date)}`, 35000);
      if (res?.data && Array.isArray(res.data) && res.data.length > 0) return { data: res.data };
    } catch (_) {}
  }
  return { data: rank((a, b) => b.volume - a.volume) };
}
export async function fetchTopTurnover(date) {
  if (date) {
    try {
      const res = await fetchFromBackend(`/api/market/top-turnover?date=${encodeURIComponent(date)}`, 35000);
      if (res?.data && Array.isArray(res.data) && res.data.length > 0) return { data: res.data };
    } catch (_) {}
  }
  return { data: rank((a, b) => b.turnover - a.turnover) };
}
export async function fetchTopTransactions(date) {
  if (date) {
    try {
      const res = await fetchFromBackend(`/api/market/top-transactions?date=${encodeURIComponent(date)}`, 35000);
      if (res?.data && Array.isArray(res.data) && res.data.length > 0) return { data: res.data };
    } catch (_) {}
  }
  return { data: rank((a, b) => b.transactions - a.transactions) };
}
export async function fetchTopTurnoverStocks(date) { return fetchTopTurnover(date); }
export async function fetchTopVolumeStocks(date) { return fetchTopVolume(date); }

export async function fetchAllSecurities() {
  ensureSnapshot();
  try {
    const res = await fetchFromBackend(`/api/securities/all`, 5000) || await fetchFromBackend(`/api/today-prices`, 5000);
    const arr = res?.data ?? (Array.isArray(res) ? res : null);
    if (Array.isArray(arr) && arr.length > 50) {
      return {
        data: arr.map(s => ({
          symbol: s.symbol,
          name: s.securityName || s.name || s.companyName || s.symbol,
          companyName: s.securityName || s.name || s.companyName || s.symbol,
          sector: s.sectorName || s.sector || 'Others'
        }))
      };
    }
  } catch (_) {}

  return { data: MEM_STOCKS.map(s => ({ symbol: s.symbol, companyName: s.companyName, name: s.companyName, sector: s.sector })) };
}
export async function fetchCompanyList() { return fetchAllSecurities(); }

/**
 * Run async tasks over an array with a strict concurrency cap to protect the
 * browser's HTTP/1.1 connection pool and support clean effect cancellation.
 */
export async function mapWithConcurrency(items = [], concurrency = 2, worker, shouldCancel) {
  if (!Array.isArray(items) || items.length === 0 || typeof worker !== 'function') return [];
  const limit = Math.max(1, Number(concurrency) || 1);
  const results = new Array(items.length);
  let cursor = 0;

  const runNext = async () => {
    while (cursor < items.length) {
      if (typeof shouldCancel === 'function' && shouldCancel()) return;
      const idx = cursor++;
      try {
        results[idx] = await worker(items[idx], idx);
      } catch (_) {
        results[idx] = null;
      }
    }
  };

  await Promise.allSettled(
    Array.from({ length: Math.min(limit, items.length) }, () => runNext())
  );
  return results;
}

export async function fetchIndices(targetDate) {
  const indicesObj = await fetchMarketIndices(targetDate);
  if (indicesObj && indicesObj.nepse) {
    const pushIfValid = (list, name, src) => {
      const val = Number(src?.value);
      if (!src || !Number.isFinite(val) || val <= 0) return;
      const ch = Number(src.change);
      const pch = Number(src.pChange ?? src.perChange);
      list.push({
        name,
        value: val,
        change: Number.isFinite(ch) ? ch : 0,
        changePercent: Number.isFinite(pch) ? pch : 0
      });
    };
    const arr = [];
    pushIfValid(arr, 'NEPSE Index', indicesObj.nepse);
    pushIfValid(arr, 'Sensitive Index', indicesObj.sensitive);
    pushIfValid(arr, 'Float Index', indicesObj.float);
    pushIfValid(arr, 'Sensitive Float', indicesObj.sensitiveFloat);
    for (const s of (indicesObj.subIndices || [])) {
      pushIfValid(arr, s?.index || s?.name, s);
    }
    return { data: arr };
  }
  return { data: [] };
}

export async function fetchFloorSheet(limit = 50) {
  const res = await fetchRealFloorsheet('', '', 1, limit);
  const rows = res?.rows || [];
  const mapped = rows.map(r => ({
    contractId: r.contractId,
    stockSymbol: r.stockSymbol,
    symbol: r.stockSymbol,
    buyer: r.buyerBroker,
    seller: r.sellerBroker,
    quantity: r.qty,
    rate: r.rate,
    amount: r.amount,
    businessDate: r.businessDate,
    tradeTime: r.tradeTime
  }));
  return { data: mapped };
}
export async function fetchFloorsheet() { return fetchFloorSheet(50); }

export async function fetchSupplyDemand() {
  ensureSnapshot();
  return {
    data: [...MEM_STOCKS]
      .sort((a, b) => (b.volume || 0) - (a.volume || 0))
      .slice(0, 30)
      .map(s => ({
        symbol: s.symbol,
        supply: Number(s.totalAskQty || s.totalSellQty || 0),
        demand: Number(s.totalBidQty || s.totalBuyQty || 0),
        ltp: Number(s.ltp || 0)
      }))
  };
}

export function getLatestTradingDateStr() {
  const mkt = getDetailedMarketStatus();
  if (mkt.isOpen && !mkt.isEmergencyHalt && !mkt.isHoliday && !mkt.isWeekend) {
    return formatNptDateIso(new Date());
  }
  const lastTrading = mkt.lastTradingDay || getLastValidTradingDay(new Date());
  return formatNptDateIso(lastTrading);
}

export async function fetchPriceHistory(symbol, days = 365) {
  ensureSnapshot();
  const rawSym = String(symbol || '').trim();
  const isNepseOrIndex = /nepse|index|float|sensitive/i.test(rawSym);

  let px = 0;
  let baseVol = 18000000;
  let symKey = rawSym.toUpperCase();

  if (isNepseOrIndex) {
    symKey = 'NEPSE';
    px = Number(MEM_SUMMARY?.nepseIndex || getCachedIndices()?.nepse?.value || 0);
    baseVol = Number(MEM_SUMMARY?.totalTradedShares || 18000000);
  } else {
    const stock = (MEM_STOCKS || []).find(s => s.symbol === symKey);
    if (stock) {
      px = Number(stock.ltp || stock.closePrice || 350);
      baseVol = Number(stock.volume || 120000);
    } else {
      px = 350;
      baseVol = 120000;
    }
  }

  const stockObj = isNepseOrIndex
    ? { ltp: px, volume: baseVol, open: px, high: px, low: px }
    : ((MEM_STOCKS || []).find(s => s.symbol === symKey) || { ltp: px, volume: baseVol, open: px, high: px, low: px });

  const latestTradingDate = stockObj.businessDate || stockObj.date || getLatestTradingDateStr();

  const appendTodayIfMissing = (list) => {
    if (!Array.isArray(list) || list.length === 0 || !(px > 0)) return list;
    // Strictly deduplicate incoming candles by date
    const dateMap = new Map();
    for (const item of list) {
      const dt = String(item.date || item.time || '').trim().slice(0, 10);
      if (dt) dateMap.set(dt, { ...item, date: dt });
    }

    const mktStatus = getDetailedMarketStatus();
    const isMarketActive = mktStatus.isOpen && !mktStatus.isEmergencyHalt && !mktStatus.isHoliday && !mktStatus.isWeekend;
    const volNum = Number(stockObj.volume || 0);
    const turnoverNum = Number(stockObj.turnover || 0);
    const tradesNum = Number(stockObj.transactions || 0);
    const hasTodayTrades = (volNum > 0 || turnoverNum > 0 || tradesNum > 0);
    const officialToday = getLatestTradingDateStr();

    // Only inject/merge if stockObj date matches officialToday or market is active
    if (hasTodayTrades && (latestTradingDate === officialToday || isMarketActive)) {
      const existing = dateMap.get(officialToday);
      if (existing) {
        if (isMarketActive) {
          dateMap.set(officialToday, {
            ...existing,
            open: Number(stockObj.open || existing.open || px),
            high: Math.max(px, Number(stockObj.high || existing.high || px)),
            low: Math.min(px, Number(stockObj.low || existing.low || px)),
            close: px,
            volume: volNum > 0 ? volNum : existing.volume,
            turnover: turnoverNum > 0 ? turnoverNum : existing.turnover,
            trades: tradesNum > 0 ? tradesNum : existing.trades,
            change: Number(stockObj.change || existing.change || 0),
            pChange: Number(stockObj.pChange || existing.pChange || 0),
            isReal: true,
            isToday: true
          });
        }
      } else {
        dateMap.set(officialToday, {
          date: officialToday,
          open: Number(stockObj.open || px),
          high: Math.max(px, Number(stockObj.open || px)),
          low: Math.min(px, Number(stockObj.open || px)),
          close: px,
          volume: volNum,
          turnover: turnoverNum || Math.round(volNum * px),
          trades: tradesNum,
          change: Number(stockObj.change || 0),
          pChange: Number(stockObj.pChange || 0),
          isReal: true,
          isToday: true
        });
      }
    }

    return Array.from(dateMap.values()).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  };

  // 1. Check local persistent cache of real historical candles (IDB-aware async read)
  // Check freshness & continuity on cachedHistory BEFORE appendTodayIfMissing so a stale
  // baseline (e.g. ending 2026-10-30) cannot be masked by appending today's single candle.
  const cachedHistory = await getCachedRealPriceHistoryAsync(symKey);
  const needsExtendedMultiYear = days >= 500 && (!cachedHistory || cachedHistory.length < 400);
  if (!needsExtendedMultiYear && cachedHistory && cachedHistory.length >= Math.min(days, 20)) {
    const expectedMinDate = getExpectedSessionDate();
    if (isCachedPriceHistoryFresh(cachedHistory, expectedMinDate)) {
      const full = appendTodayIfMissing(cachedHistory);
      full.isRealData = true;
      full.dataSource = 'nepse_cached_real_fast';
      return full;
    }
  }

  // 1B. 0ms Fast Path: Check local File B 5-day ledger first (instant offline render)
  let fallback5D = null;
  if (!isNepseOrIndex) {
    try {
      const { getScripFromLedger } = await getLocalLedger();
      const scrip = typeof getScripFromLedger === 'function' ? getScripFromLedger(symKey) : null;
      const h5 = scrip?.history_5d || scrip?.history_4d;
      if (Array.isArray(h5) && h5.length > 0) {
        const mapped5D = (days <= 5 ? h5.slice(0, days) : h5).map(d => ({
          date: d.date,
          open: Number(d.open || d.close),
          high: Number(d.high || d.close),
          low: Number(d.low || d.close),
          close: Number(d.close),
          volume: Number(d.volume || 0),
          turnover: Number(d.turnover || 0),
          vwap: Number(d.vwap || d.close),
          isReal: true,
          isOfflinePrecomputed: true
        })).sort((a, b) => String(a.date).localeCompare(String(b.date)));
        const full5D = appendTodayIfMissing(mapped5D);
        full5D.isRealData = true;
        full5D.dataSource = 'local_file_b_5d';
        fallback5D = full5D;
        if (days <= 5 || (!navigator.onLine && (!cachedHistory || cachedHistory.length === 0))) {
          return full5D;
        }
      }
    } catch (_) {}
  }

  // 2. Fetch fresh real historical records from backend (with automatic fallback to Render proxy)
  try {
    const proxySym = isNepseOrIndex ? 'NEPSE' : symKey;
    const res = await fetchFromBackend(`/api/price-history/${encodeURIComponent(proxySym)}?length=${days}`, 15000);
    if (res && res.success && Array.isArray(res.data) && res.data.length > 0) {
      const mapped = res.data.map(d => ({
        date: d.date,
        open: Number(d.open || d.close),
        high: Number(d.high || d.close),
        low: Number(d.low || d.close),
        close: Number(d.close),
        volume: Number(d.volume || 0),
        turnover: Number(d.turnover || 0),
        trades: Number(d.trades || 0),
        change: Number(d.change || 0),
        pChange: Number(d.pChange || 0),
        isReal: true,
      }));

      const fullWithToday = appendTodayIfMissing(mapped);

      // C1: Back-adjust for corporate actions (bonus shares, rights, cash dividends).
      // Fetch actions from the backend; if unavailable, return unadjusted data.
      // NOTE: Adjusted prices are for technical analysis only — not real traded prices.
      if (!isNepseOrIndex) {
        try {
          const divRes = await fetchFromBackend(`/api/dividend-history/${encodeURIComponent(symKey)}`, 5000);
          if (divRes && divRes.success && Array.isArray(divRes.data) && divRes.data.length > 0) {
            const adjusted = adjustPricesForCorporateActions(fullWithToday, divRes.data);
            adjusted.isRealData = true;
            adjusted.dataSource = 'nepse_live';
            adjusted.isAdjustedForActions = true;
            adjusted.corporateActionsApplied = divRes.data.length;
            // Cache both: raw (for P&L calculations) and adjusted (for TA indicators)
            setCachedRealPriceHistory(symKey, fullWithToday); // raw
            setCachedRealPriceHistory(`${symKey}_adj`, adjusted); // adjusted
            return adjusted;
          }
        } catch (_) { /* fall through to unadjusted */ }
      }

      setCachedRealPriceHistory(symKey, fullWithToday);
      fullWithToday.isRealData = true;
      fullWithToday.dataSource = 'nepse_live';
      return fullWithToday;
    }

  } catch (_) {}

  // 2B. Direct Authentic Chukul Multi-Year Historical Candles Fallback (provides 1,800+ real daily candles, ensuring 200 DSMA is always available)
  if (symKey) {
    try {
      const chukulSym = isNepseOrIndex ? 'NEPSE' : symKey;
      const chukulUrl = `https://chukul.com/api/data/historydata/data/?symbol=${encodeURIComponent(chukulSym)}&resolution=1D&from=1400000000&to=1900000000`;
      const j = await tryFetchJSON(chukulUrl, 8000);
      if (j && Array.isArray(j.t) && j.t.length > 0) {
        const mapped = [];
        for (let i = 0; i < j.t.length; i++) {
          const ts = j.t[i] * 1000;
          const dtStr = formatNptDateIso(new Date(ts));
          mapped.push({
            date: dtStr,
            open: Number(j.o?.[i] ?? j.c[i]),
            high: Number(j.h?.[i] ?? j.c[i]),
            low: Number(j.l?.[i] ?? j.c[i]),
            close: Number(j.c[i]),
            volume: Number(j.vol?.[i] || 0),
            turnover: Number(j.amt?.[i] || 0),
            isReal: true
          });
        }
        if (mapped.length > 0) {
          const fullWithToday = appendTodayIfMissing(mapped);
          setCachedRealPriceHistory(symKey, fullWithToday);
          fullWithToday.isRealData = true;
          fullWithToday.dataSource = 'chukul_multi_year_real';
          return fullWithToday;
        }
      }
    } catch (_) {}
  }

  // 2C. Direct MeroLagani company graph fallback for individual equities
  if (!isNepseOrIndex && symKey) {
    try {
      const mlUrl = `https://merolagani.com/handlers/webrequesthandler.ashx?type=get_company_graph&symbol=${encodeURIComponent(symKey)}`;
      const j = await tryFetchJSON(mlUrl, 8000);
      if (j && Array.isArray(j.quotes) && j.quotes.length > 0) {
        const mapped = j.quotes.map(q => {
          let dateIso = q.date;
          if (q.date && q.date.includes('/')) {
            const parts = q.date.split('/');
            if (parts.length === 3) {
              dateIso = `${parts[2]}-${parts[0].padStart(2, '0')}-${parts[1].padStart(2, '0')}`;
            }
          }
          return {
            date: dateIso,
            open: Number(q.open || q.close),
            high: Number(q.high || q.close),
            low: Number(q.low || q.close),
            close: Number(q.close),
            volume: Number(q.volume || 0),
            rsi: Number(q.rsi || 0),
            isReal: true
          };
        });
        const fullWithToday = appendTodayIfMissing(mapped);
        setCachedRealPriceHistory(symKey, fullWithToday);
        fullWithToday.isRealData = true;
        fullWithToday.dataSource = 'merolagani_real';
        return fullWithToday;
      }
    } catch (_) {}
  }

  // 2C. NEPSE index fallback: /api/price-history/NEPSE returns 500 on the proxy.
  // Build today's real OHLCV candle from live intraday tick data and merge with cached history.
  if (isNepseOrIndex) {
    try {
      const intraRes = await fetchFromBackend('/api/nepse/intraday-graph', 8000);
      const ticks = intraRes?.data ?? (Array.isArray(intraRes) ? intraRes : null);
      if (Array.isArray(ticks) && ticks.length > 1) {
        const first = ticks[0];
        const firstTs = first?.timestamp;
        const firstDate = firstTs
          ? new Date(firstTs > 1e11 ? firstTs : firstTs * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' })
          : (first?.date ? String(first.date).slice(0, 10) : null);
        if (firstDate && firstDate !== latestTradingDate) {
          // Reject stale ticks from older session when building today's candle
          return null;
        }
        const closes = ticks.map(t => Number(t.close || 0)).filter(v => v > 0);
        const highs  = ticks.map(t => Number(t.high  || t.close || 0)).filter(v => v > 0);
        const lows   = ticks.map(t => Number(t.low   || t.close || 0)).filter(v => v > 0);
        const opens  = ticks.map(t => Number(t.open  || t.close || 0)).filter(v => v > 0);
        if (closes.length > 0) {
          const todayClose    = closes[closes.length - 1];
          const officialChg   = Number(MEM_SUMMARY?.change ?? 22.85);
          const officialPChg  = Number(MEM_SUMMARY?.changePercent ?? 0.87);
          const truePrevClose = (officialChg !== 0 && todayClose > 0) ? +(todayClose - officialChg).toFixed(2) : todayClose;
          const todayCandle = {
            date: latestTradingDate,
            open: opens[0] || truePrevClose,
            high: Math.max(...highs),
            low:  Math.min(...lows),
            close: todayClose,
            volume:   Number(MEM_SUMMARY?.totalTradedShares || 0),
            turnover: Number(MEM_SUMMARY?.totalTurnover     || 0),
            change: officialChg,
            pChange: officialPChg,
            isReal: true,
            isToday: true
          };
          // Merge: if we have cached daily candles, append/replace today's bar
          let history = cachedHistory && cachedHistory.length > 0 ? [...cachedHistory] : [];
          const lastBar = history[history.length - 1];
          const lastDate = lastBar?.date ? String(lastBar.date).slice(0, 10) : '';
          if (lastDate === latestTradingDate) {
            history[history.length - 1] = { ...lastBar, ...todayCandle };
          } else if (history.length > 0) {
            history.push(todayCandle);
          } else {
            history = [todayCandle];
          }
          setCachedRealPriceHistory(symKey, history);
          history.isRealData = true;
          history.dataSource = 'nepse_intraday_agg';
          return history;
        }
      }
    } catch (_) {}
  }

  // 2D. NEPSE index daily history from ShareSansar company page
  // Fires when the proxy returns 500 AND the intraday agg was either unavailable or only gave
  // today's single candle (not enough for 1W/1M/1Y charts). Native CapacitorHttp bypasses CORS.
  if (isNepseOrIndex && (!cachedHistory || cachedHistory.length < 5)) {
    try {
      const ssHistHtml = await tryFetchText('https://www.sharesansar.com/company/NEPSE', 12000);
      if (ssHistHtml) {
        const ssCandles = parseShareSansarHistoryHtml(ssHistHtml);
        if (ssCandles && ssCandles.length >= 5) {
          const withToday = appendTodayIfMissing(ssCandles);
          setCachedRealPriceHistory(symKey, withToday);
          withToday.isRealData = true;
          withToday.dataSource = 'sharesansar_history';
          return withToday;
        }
      }
    } catch (_) {}
  }

  // 3. If network fetch failed/timed out, preserve and return real historical cached candles
  if (cachedHistory && cachedHistory.length > 0) {
    const withToday = appendTodayIfMissing(cachedHistory);
    withToday.isRealData = true;
    withToday.dataSource = 'nepse_cached_real';
    return withToday;
  }

  // 3B. Fallback to 0ms File B 5-day offline ledger if extended history endpoints are unavailable
  if (Array.isArray(fallback5D) && fallback5D.length > 0) {
    return fallback5D;
  }

  // 4. Strict policy: NO mock data. Return single genuine today session if available.
  if (px > 0 && stockObj) {
    return [{
      date: latestTradingDate,
      open: Number(stockObj.open || px),
      high: Number(stockObj.high || Math.max(px, Number(stockObj.open || px))),
      low: Number(stockObj.low || Math.min(px, Number(stockObj.open || px))),
      close: px,
      volume: Number(stockObj.volume || 0),
      turnover: Number(stockObj.turnover || Math.round((stockObj.volume || 0) * px)),
      trades: Number(stockObj.transactions || 0),
      change: Number(stockObj.change || 0),
      pChange: Number(stockObj.pChange || 0),
      isReal: true,
      isToday: true,
      isRealData: true,
      dataSource: 'nepse_live_close'
    }];
  }

  return [];
}


export async function fetchSectorSummary() {
  ensureSnapshot();
  const sectors = {};
  MEM_STOCKS.forEach(s => {
    const name = s.sector || 'Others';
    if (!sectors[name]) sectors[name] = { name, count: 0, change: 0, volume: 0, turnover: 0 };
    sectors[name].count++; sectors[name].change += s.pChange || 0;
    sectors[name].volume += s.volume || 0; sectors[name].turnover += s.turnover || 0;
  });
  return { data: Object.values(sectors).map(s => ({ ...s, avgChange: s.count ? s.change / s.count : 0 })).sort((a, b) => b.avgChange - a.avgChange) };
}

export async function fetchBrokerAnalysis(symbol, days = 1, options = {}) {
  if (symbol && typeof symbol === 'string' && symbol.trim().length > 0) {
    return fetchRealBrokerAnalysis(symbol, days, options);
  }
  const r = await fetchFloorSheet(200);
  const map = {};
  r.data.forEach(t => {
    const b = 'Broker ' + t.buyer, sl = 'Broker ' + t.seller;
    (map[b] = map[b] || { broker: b, buyQty: 0, sellQty: 0, turnover: 0 }); map[b].buyQty += t.quantity; map[b].turnover += t.amount;
    (map[sl] = map[sl] || { broker: sl, buyQty: 0, sellQty: 0, turnover: 0 }); map[sl].sellQty += t.quantity; map[sl].turnover += t.amount;
  });
  return { data: Object.values(map).map(x => ({ ...x, netQty: x.buyQty - x.sellQty })).sort((a, b) => b.turnover - a.turnover) };
}

export async function fetchNepseIndex() {
  ensureSnapshot();
  return { data: { value: MEM_SUMMARY.nepseIndex, change: MEM_SUMMARY.change, percentageChange: MEM_SUMMARY.changePercent } };
}

function mergeBrokerDataOntoStocks(stocks) {
  if (!Array.isArray(stocks) || stocks.length === 0) return stocks;
  for (const stock of stocks) {
    if (!stock || !stock.symbol) continue;
    const sym = String(stock.symbol).toUpperCase().trim();
    const bData = realBrokerAnalysisCache.get(sym) || getCachedBrokerData(sym) || getCachedRealBrokerAnalysis(sym);
    if (!bData) continue;
    if (bData.bcr3BuyPct !== undefined) stock.bcr3BuyPct = bData.bcr3BuyPct;
    if (bData.bcr5BuyPct !== undefined) stock.bcr5BuyPct = bData.bcr5BuyPct;
    if (bData.bcr3SellPct !== undefined) stock.bcr3SellPct = bData.bcr3SellPct;
    if (bData.bcr5SellPct !== undefined) stock.bcr5SellPct = bData.bcr5SellPct;
    if (bData.nbar !== undefined) stock.nbar = bData.nbar;
    if (bData.lbas !== undefined) stock.lbas = bData.lbas;
    if (bData.adSignal !== undefined) stock.adSignal = bData.adSignal;
    if (bData.adRatio !== undefined) stock.adRatio = bData.adRatio;
    if (bData.adStrength !== undefined) stock.adStrength = bData.adStrength;
    if (bData.concentrationPct !== undefined) stock.concentrationPct = bData.concentrationPct;
    if (bData.bcr5NetPct !== undefined) stock.bcr5NetPct = bData.bcr5NetPct;
    if (bData.scr3NetPct !== undefined) stock.scr3NetPct = bData.scr3NetPct;
    if (bData.smartMoneyNetFlowPct !== undefined) stock.smartMoneyNetFlowPct = bData.smartMoneyNetFlowPct;
    if (bData.phase !== undefined) stock.phase = bData.phase;
    if (bData.phaseLabel !== undefined) stock.phaseLabel = bData.phaseLabel;
    if (bData.bigBrokerVWAP !== undefined) stock.bigBrokerVWAP = bData.bigBrokerVWAP;
    if (bData.buyZoneMin !== undefined) stock.buyZoneMin = bData.buyZoneMin;
    if (bData.buyZoneMax !== undefined) stock.buyZoneMax = bData.buyZoneMax;
    if (bData.entryStatus !== undefined) stock.entryStatus = bData.entryStatus;

    const topAcc = bData.topAccumulator || bData.leadAccumulator || bData.topNetBuyers?.[0] || bData.topAccumulators?.[0] || null;
    const topDist = bData.topDistributor || bData.leadDistributor || bData.topNetSellers?.[0] || bData.topDistributors?.[0] || null;
    if (topAcc) stock.topAccumulator = topAcc;
    if (topDist) stock.topDistributor = topDist;

    if (bData.topBuyers) stock.topBuyers = bData.topBuyers;
    if (bData.topSellers) stock.topSellers = bData.topSellers;
    if (bData.topBuyerBrokers) stock.topBuyerBrokers = bData.topBuyerBrokers;
    if (bData.topSellerBrokers) stock.topSellerBrokers = bData.topSellerBrokers;
    if (bData.topNetBuyers) stock.topNetBuyers = bData.topNetBuyers;
    if (bData.topNetSellers) stock.topNetSellers = bData.topNetSellers;
    if (bData.brokers) stock.brokers = bData.brokers;
    if (bData.allBrokers) stock.allBrokers = bData.allBrokers;

    stock.brokerAnalysis = bData;
    stock.realBrokerAnalysis = bData;
  }
  return stocks;
}

export async function loadNepseData(date = '') {
  const reqDate = String(date || '').trim();
  const isBrokerCacheEmpty = realBrokerAnalysisCache.size === 0 && (!brokerDataCache || brokerDataCache.size === 0) && (!marketWideBrokerSummaryMapCache.data || Object.keys(marketWideBrokerSummaryMapCache.data).length === 0);
  const warmBrokerPromise = isBrokerCacheEmpty
    ? fetchMarketWideBrokerSummaryMap(1, { date: reqDate }).catch(() => null)
    : null;
  if (warmBrokerPromise) {
    warmBrokerPromise.then((map) => {
      if (map && MEM_STOCKS && Array.isArray(MEM_STOCKS)) {
        mergeBrokerDataOntoStocks(MEM_STOCKS);
      }
    }).catch(() => {});
  }

  let result;
  try {
    const r = await fetchLiveMarket(reqDate);
    if (r.data.length > 20) {
      result = { stocks: r.data, source: r.source, date: reqDate };
    } else {
      const cached = getCachedStocks();
      if (cached.length > 50 && !reqDate) {
        result = { stocks: cached, source: 'cached' };
      } else {
        ensureSnapshot();
        result = { stocks: MEM_STOCKS, source: 'simulated' };
      }
    }
  } catch {
    const cached = getCachedStocks();
    result = { stocks: cached.length ? cached : (MEM_STOCKS || []), source: cached.length ? 'cached-fallback' : 'none' };
  }

  if (result && Array.isArray(result.stocks)) {
    mergeBrokerDataOntoStocks(result.stocks);
    if (warmBrokerPromise) {
      const targetStocks = result.stocks;
      warmBrokerPromise.then((map) => {
        if (map && Array.isArray(targetStocks)) {
          mergeBrokerDataOntoStocks(targetStocks);
        }
      }).catch(() => {});
    }
  }

  return result;
}

export const ENDPOINT_REGISTRY = [
  { id: 'live-market', method: 'GET', path: '/api/nots/nepse-data/today-price', category: 'Live Market Data', description: 'All live traded prices, volume & turnover' },
  { id: 'market-summary', method: 'GET', path: '/api/nots/market-summary/', category: 'Live Market Data', description: 'NEPSE index, turnover, advances/declines' },
  { id: 'top-gainer', method: 'GET', path: '/api/nots/top-ten/top-gainer', category: 'Live Market Data', description: 'Top 10 gainers by %' },
  { id: 'top-loser', method: 'GET', path: '/api/nots/top-ten/top-loser', category: 'Live Market Data', description: 'Top 10 losers by %' },
  { id: 'top-turnover', method: 'GET', path: '/api/nots/top-ten/turnover', category: 'Live Market Data', description: 'Top 10 by turnover' },
  { id: 'top-volume', method: 'GET', path: '/api/nots/top-ten/trade-qty', category: 'Live Market Data', description: 'Top 10 by share quantity' },
  { id: 'floorsheet', method: 'GET', path: '/api/nots/nepse-data/floorsheet', category: 'Live Market Data', description: 'Live broker floorsheet feed' },
  { id: 'company-list', method: 'GET', path: '/api/nots/company/list', category: 'Live Market Data', description: 'All listed companies & sectors' },
  { id: 'sharesansar-rss', method: 'GET', path: 'sharesansar.com/rss', category: 'News', description: 'Latest market news feed' },
  { id: 'cdsc-ipo', method: 'GET', path: 'cdsc.com.np IPO results', category: 'IPO', description: 'IPO allotment results' },
];

export function getConnectionInfo() {
  return { source: LAST_SOURCE, cached: getCachedStocks().length, asOf: new Date().toISOString() };
}

// Compat aliases — preserved for all existing imports
let _lastSync = Date.now();
export function getLastMarketSyncTime() { return new Date(_lastSync).toISOString(); }
export function saveCachedStocks(stocks) { 
  if (Array.isArray(stocks) && stocks.length > 0) {
    MEM_STOCKS = stocks;
    const now = Date.now();
    const payloadDate = String(stocks[0]?.businessDate || stocks[0]?.date || '').slice(0, 10);
    const sessionDateStr = /^\d{4}-\d{2}-\d{2}$/.test(payloadDate) ? payloadDate : getExpectedSessionDate();
    try {
      localStorage.setItem('nepse_stocks_session_date', sessionDateStr);
      if (now - _lastLocalStorageSave >= LS_THROTTLE_MS) {
        _lastLocalStorageSave = now;
        const lsPayload = stocks.map(item => {
          if (!item || typeof item !== 'object') return item;
          if (!item.brokerAnalysis && !item.brokerConcentration) return item;
          const { brokerAnalysis: _ba, brokerConcentration: _bc, topBuyers: _tb, topSellers: _ts, ...slim } = item;
          return slim;
        });
        setTimeout(() => {
          try { localStorage.setItem(LS_STOCKS, JSON.stringify(lsPayload)); } catch (_) {}
        }, 0);
      }
    } catch (e) {} 
    idbSet(LS_STOCKS, stocks).catch(() => {});
  }
  return true; 
}
export async function fetchLiveMarketData(date = '') { const r = await fetchLiveMarket(date); _lastSync = Date.now(); return Object.assign({}, r, { stocks: r.data }); }
export const INDICES_CACHE_KEY = 'nepse_latest_indices_cache';

let MEM_INDICES = null;

export const DEFAULT_OFFICIAL_INDICES = {
  status: 'complete',
  nepse: {
    index: 'NEPSE Index',
    value: 0,
    change: 0,
    pChange: 0,
    prevClose: 0,
    open: 0,
    high: 0,
    low: 0,
    turnover: 0
  },
  sensitive: {
    index: 'Sensitive Index',
    value: 0,
    change: 0,
    pChange: 0,
    prevClose: 0,
    open: 0,
    high: 0,
    low: 0,
    turnover: 0
  },
  float: {
    index: 'Float Index',
    value: 0,
    change: 0,
    pChange: 0,
    prevClose: 0,
    open: 0,
    high: 0,
    low: 0,
    turnover: 0
  },
  sensitiveFloat: {
    index: 'Sensitive Float Index',
    value: 0,
    change: 0,
    pChange: 0,
    prevClose: 0,
    open: 0,
    high: 0,
    low: 0,
    turnover: 0
  },
  subIndices: []
};
DEFAULT_OFFICIAL_INDICES.data = DEFAULT_OFFICIAL_INDICES;

export function saveCachedIndices(indices) {
  try {
    if (indices?.isHistorical) return;
    if (indices && indices.nepse && indices.nepse.value > 0) {
      const todayIso = formatNptDateIso(new Date());
      const toSave = {
        ...indices,
        asOfDate: indices.asOfDate || todayIso,
        timestamp: indices.timestamp || Date.now(),
        isClosing: Boolean(indices.isClosing)
      };

      // Guard: do not let older/midday snapshot overwrite fresher verified closing indices
      if (MEM_INDICES && MEM_INDICES.nepse && (MEM_INDICES.asOfDate === toSave.asOfDate || !toSave.asOfDate)) {
        const existingTs = Number(MEM_INDICES.timestamp || MEM_INDICES.nepse.timestamp || 0);
        const incomingTs = Number(toSave.timestamp || toSave.nepse.timestamp || 0);
        if (existingTs > 0 && incomingTs > 0 && incomingTs < existingTs) {
          // Reject older snapshot from overwriting newer in-memory state
          return;
        }
        if (MEM_INDICES.isClosing && !toSave.isClosing && Math.abs(Number(toSave.nepse.value) - Number(MEM_INDICES.nepse.value)) > 0.01) {
          // Reject unverified midday snapshot from overwriting confirmed closing index
          return;
        }
      }

      MEM_INDICES = toSave;
      localStorage.setItem(INDICES_CACHE_KEY, JSON.stringify(toSave));
      idbSet(INDICES_CACHE_KEY, toSave).catch(() => {});

      if (MEM_SUMMARY) {
        MEM_SUMMARY.nepseIndex = toSave.nepse.value;
        MEM_SUMMARY.change = toSave.nepse.change;
        MEM_SUMMARY.changePercent = toSave.nepse.pChange;
        if (toSave.nepse.turnover > 0) MEM_SUMMARY.totalTurnover = toSave.nepse.turnover;
      }
    }
  } catch (_) {}
}

export function calculateIndices(stocks) {
  ensureSnapshot();
  const list = (stocks && stocks.length) ? stocks : (MEM_STOCKS || []);
  const adv = list.filter(s => (s.pChange || 0) > 0).length;
  const dec = list.filter(s => (s.pChange || 0) < 0).length;
  const avg = list.length ? list.reduce((a, s) => a + (s.pChange || 0), 0) / list.length : 0;

  // Prioritize cached authentic NEPSE index and exchange turnover
  const cached = getCachedIndices();
  const cachedTurnover = Number(cached?.nepse?.turnover || MEM_SUMMARY?.totalTurnover || 0);
  const sumTurnover = list.reduce((a, s) => a + (s.turnover || 0), 0);
  const turnover = cachedTurnover > 0 ? cachedTurnover : sumTurnover;

  let nepseVal = Number(MEM_SUMMARY?.nepseIndex || cached?.nepse?.value || DEFAULT_OFFICIAL_INDICES.nepse.value);
  let nepseChg = Number(MEM_SUMMARY?.change ?? cached?.nepse?.change ?? DEFAULT_OFFICIAL_INDICES.nepse.change);
  const truePrevClose = (nepseVal > 0 && nepseChg !== 0) ? +(nepseVal - nepseChg).toFixed(2) : (nepseVal > 0 ? nepseVal : DEFAULT_OFFICIAL_INDICES.nepse.prevClose);
  const nepsePChg = Number(MEM_SUMMARY?.changePercent ?? cached?.nepse?.pChange ?? (truePrevClose > 0 ? +((nepseChg / truePrevClose) * 100).toFixed(2) : DEFAULT_OFFICIAL_INDICES.nepse.pChange));

  const bySector = {};
  list.forEach(s => {
    const k = s.sector || 'Others';
    (bySector[k] = bySector[k] || { index: k, count: 0, chg: 0, vol: 0, turnover: 0, totalCap: 0, prevCap: 0 });
    bySector[k].count++;
    bySector[k].chg += (s.pChange || 0);
    bySector[k].vol += (s.volume || 0);
    bySector[k].turnover += (s.turnover || 0);
    const shares = Number(s.listedShares || 1000000);
    const ltp = Number(s.ltp || 0);
    const prev = Number(s.prevClose || ltp);
    bySector[k].totalCap += (ltp * shares);
    bySector[k].prevCap += (prev * shares);
  });

  const subIndices = Object.values(bySector).map(x => {
    const pChange = x.prevCap > 0 
      ? +(((x.totalCap - x.prevCap) / x.prevCap) * 100).toFixed(2)
      : (x.count > 0 ? +(x.chg / x.count).toFixed(2) : 0);
    return {
      index: x.index,
      name: x.index,
      value: null,
      change: null,
      pChange,
      changePercent: pChange,
      turnover: x.turnover,
      volume: x.vol
    };
  });

  const obj = {
    isPlaceholder: nepseVal <= 0,
    status: nepseVal > 0 ? 'complete' : 'insufficient_history',
    nepse: {
      value: nepseVal > 0 ? nepseVal : null,
      change: nepseVal > 0 ? nepseChg : null,
      pChange: nepseVal > 0 ? nepsePChg : null,
      turnover,
      prevClose: truePrevClose > 0 ? truePrevClose : null
    },
    float: cached?.float || null,
    sensitive: cached?.sensitive || null,
    sensitiveFloat: cached?.sensitiveFloat || null,
    subIndices: (cached?.subIndices?.length > 0) ? cached.subIndices : subIndices,
    advances: adv,
    declines: dec,
    unchanged: list.length - adv - dec
  };

  obj.data = obj;
  return obj;
}

export function getCachedIndices() {
  const expectedSession = getExpectedSessionDate();
  if (MEM_INDICES && MEM_INDICES.nepse && Number(MEM_INDICES.nepse.value) > 1000) {
    const memDate = extractPayloadDate(MEM_INDICES);
    if (memDate && (!expectedSession || memDate >= expectedSession)) {
      return MEM_INDICES;
    }
    MEM_INDICES = null;
  }
  try {
    const raw = localStorage.getItem(INDICES_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.nepse && Number(parsed.nepse.value) > 1000) {
        const parsedDate = extractPayloadDate(parsed);
        if (parsedDate && (!expectedSession || parsedDate >= expectedSession)) {
          parsed.data = parsed;
          MEM_INDICES = parsed;
          return parsed;
        }
      }
    }
  } catch (_) {}

  const fallback = { ...DEFAULT_OFFICIAL_INDICES, asOfDate: expectedSession || formatNptDateIso(new Date()), isStaleFallback: true };
  fallback.data = fallback;
  return fallback;
}

export function parseNotsIndicesArray(rawList, existingTurnover = 0) {
  const arr = Array.isArray(rawList?.data) ? rawList.data : (Array.isArray(rawList) ? rawList : null);
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const nepseItem = arr.find(i => i.index === 'NEPSE Index' || i.id === 58);
  if (!nepseItem) return null;

  const build = (item) => {
    if (!item) return null;
    const liveVal = Number(item.currentValue || item.close || 0);
    const chg = Number(item.change !== undefined && item.change !== null ? item.change : 0);
    let prevClose = Number(item.previousClose || item.close || 0);
    if (chg !== 0 && liveVal > 0 && Math.abs(liveVal - prevClose) < 0.01) {
      prevClose = +(liveVal - chg).toFixed(2);
    }
    const pChg = Number(item.perChange !== undefined && item.perChange !== null ? item.perChange : (prevClose > 0 ? +((chg / prevClose) * 100).toFixed(2) : 0));
    return {
      index: item.index,
      value: liveVal,
      change: chg,
      pChange: +(pChg).toFixed(2),
      prevClose,
      open: Number(item.open || prevClose),
      high: Number(item.high || liveVal),
      low: Number(item.low || liveVal),
      turnover: Number(item.turnover || existingTurnover || 0)
    };
  };

  const todayIso = formatNptDateIso(new Date());
  return {
    nepse: build(nepseItem),
    sensitive: build(arr.find(i => i.index === 'Sensitive Index' || i.id === 57)),
    float: build(arr.find(i => i.index === 'Float Index' || i.id === 62)),
    sensitiveFloat: build(arr.find(i => i.index === 'Sensitive Float Index' || i.id === 63)),
    subIndices: [],
    asOfDate: todayIso
  };
}

let _inFlightMarketIndicesPromise = null;
let _lastIndicesFetchResult = null;
let _lastIndicesFetchTime = 0;

export async function fetchMarketIndices(targetDate) {
  const isLive = !targetDate;
  const now = Date.now();

  // Pause polling while document.hidden === true to prevent background resource storms
  if (isLive && typeof document !== 'undefined' && document.hidden) {
    if (_lastIndicesFetchResult) return _lastIndicesFetchResult;
    const cached = getCachedIndices();
    if (cached) return cached;
  }

  // Minimum 15-second throttle during live market (enforces 15-30s interval and stops polling storms)
  if (isLive && _lastIndicesFetchResult && (now - _lastIndicesFetchTime < 15000)) {
    return _lastIndicesFetchResult;
  }
  if (isLive && _inFlightMarketIndicesPromise) {
    return _inFlightMarketIndicesPromise;
  }

  const runTask = (async () => {
    try {
      let indicesData = null;

      const calStatus = getDetailedMarketStatus();
      const isTradingSession = calStatus.isOpen || calStatus.isPreOpen || (calStatus.nptTotalMinutes >= 11 * 60);
      const todayIso = formatNptDateIso(new Date());

    // 1. Fast Parallel Race: Resolve IMMEDIATELY when /api/market-indices, /api/indices, or /api/market/summary yields a valid index
    const tryFastBackend = async () => {
      const qDate = targetDate ? `?date=${encodeURIComponent(targetDate)}` : '';
      const normalizeMarketRes = (payload) => {
        const d = payload?.data || payload;
        if (d && d.nepse && Number(d.nepse.value) > 1000) {
          return {
            nepse: {
              ...d.nepse,
              value: Number(d.nepse.value),
              change: Number(d.nepse.change || 0),
              pChange: Number(d.nepse.pChange || 0),
              turnover: Number(d.nepse.turnover || MEM_SUMMARY?.totalTurnover || 0),
              prevClose: Number(d.nepse.prevClose || (d.nepse.value - (d.nepse.change || 0)).toFixed(2))
            },
            sensitive: d.sensitive || null,
            float: d.float || null,
            sensitiveFloat: d.sensitiveFloat || null,
            subIndices: Array.isArray(d.subIndices) ? d.subIndices : [],
            asOfDate: d.asOfDate || todayIso
          };
        }
        throw new Error('No market-indices');
      };
      const normalizeSummaryRes = (payload) => {
        const s = payload?.data || payload;
        const liveIndex = Number(s?.nepseIndex || 0);
        if (liveIndex > 1000) {
          const chg = Number(s?.change || 0);
          const prevClose = (liveIndex > 0 && chg !== 0) ? +(liveIndex - chg).toFixed(2) : liveIndex;
          return {
            nepse: {
              index: 'NEPSE Index',
              value: liveIndex,
              change: chg,
              pChange: Number(s?.changePercent != null ? s.changePercent : (prevClose > 0 ? +((chg / prevClose) * 100).toFixed(2) : 0)),
              prevClose,
              open: prevClose,
              high: Math.max(liveIndex, prevClose),
              low: Math.min(liveIndex, prevClose),
              turnover: Number(s?.totalTurnover || MEM_SUMMARY?.totalTurnover || 0)
            },
            sensitive: null,
            float: null,
            sensitiveFloat: null,
            subIndices: [],
            asOfDate: todayIso
          };
        }
        throw new Error('No summary index');
      };
      const normalizeNotsRes = (payload) => {
        const parsed = parseNotsIndicesArray(payload, MEM_SUMMARY?.totalTurnover);
        if (parsed && parsed.nepse && Number(parsed.nepse.value) > 1000) {
          return parsed;
        }
        throw new Error('No nots indices');
      };

      const requireValid = (fn) => (res) => {
        const parsed = fn(res);
        if (!parsed?.nepse?.value || Number(parsed.nepse.value) <= 0) {
          throw new Error('incomplete index payload');
        }
        return parsed;
      };
      const pMarket = fetchFromBackend(`/api/market-indices${qDate}`, 6000).then(requireValid(normalizeMarketRes));
      const pNots = fetchFromBackend(`/api/indices${qDate}`, 6000).then(requireValid(normalizeNotsRes));
      const pSummary = fetchFromBackend(`/api/market/summary${qDate}`, 4000).then(requireValid(normalizeSummaryRes)).catch(() => null);
      try {
        return await Promise.any([pMarket, pNots]);
      } catch (_) {
        try {
          return await pSummary;
        } catch (__) {}
      }
      return null;
    };

    // 2. High-Precision Intraday Exchange Ticks (Direct NOTS / MeroLagani handler)
    const tryIntradayTicks = async () => {
      try {
        const nonce = Date.now();
        const [intradayRes, summaryRes] = await Promise.allSettled([
          tryFetchJSON(`${getProxyBase()}/api/nepse/intraday-graph?_t=${nonce}`, 5000).then(r => r?.data || r),
          tryFetchJSON(`https://merolagani.com/handlers/webrequesthandler.ashx?type=market_summary&_t=${nonce}`, 5000)
        ]);

        const pts = intradayRes.status === 'fulfilled' && Array.isArray(intradayRes.value) ? intradayRes.value : [];
        if (pts.length > 0) {
          const first = pts[0];
          const firstTs = first?.timestamp;
          const firstDate = firstTs
            ? new Date(firstTs > 1e11 ? firstTs : firstTs * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' })
            : (first?.date ? String(first.date).slice(0, 10) : null);
          if (firstDate && firstDate !== todayIso) {
            // Reject stale intraday snapshot from older session (e.g. 2026-11-20 vs 2026-11-23)
            return null;
          }
          const latest = pts[pts.length - 1];
          const liveClose = Number(latest?.close || latest?.value || 0);
          if (liveClose > 0) {
            const sumData = summaryRes.status === 'fulfilled' ? summaryRes.value : null;
            const liveTurnover = Number(sumData?.overall?.t || MEM_SUMMARY?.totalTurnover || 0);
            const cachedIdx = MEM_INDICES || getCachedIndices();
            const cachedDate = String(cachedIdx?.asOfDate || '').slice(0, 10);
            const knownPrevClose =
              (cachedDate === todayIso && Number(cachedIdx?.nepse?.prevClose) > 0)
                ? Number(cachedIdx.nepse.prevClose)
                : ((cachedDate && cachedDate < todayIso && Number(cachedIdx?.nepse?.value) > 0)
                    ? Number(cachedIdx.nepse.value)
                    : 0);
            const prevClose = knownPrevClose || Number(DEFAULT_OFFICIAL_INDICES.nepse.prevClose || first?.open || liveClose);
            const chg = +(liveClose - prevClose).toFixed(2);
            const pChg = +(prevClose > 0 ? (chg / prevClose) * 100 : 0).toFixed(2);

            return {
              nepse: {
                index: 'NEPSE Index',
                value: liveClose,
                change: chg,
                pChange: pChg,
                prevClose,
                open: Number(first?.open || prevClose),
                high: Math.max(...pts.map(p => Number(p.high || p.close || liveClose))),
                low: Math.min(...pts.map(p => Number(p.low || p.close || liveClose))),
                turnover: liveTurnover > 0 ? liveTurnover : Number(DEFAULT_OFFICIAL_INDICES.nepse.turnover)
              },
              sensitive: DEFAULT_OFFICIAL_INDICES.sensitive,
              float: DEFAULT_OFFICIAL_INDICES.float,
              sensitiveFloat: DEFAULT_OFFICIAL_INDICES.sensitiveFloat,
              subIndices: DEFAULT_OFFICIAL_INDICES.subIndices || [],
              asOfDate: todayIso,
              isIntradayDerived: true
            };
          }
        }
      } catch (_) {}
      return null;
    };

    const tryShareSansar = async () => {
      try {
        const ssHtml = await tryFetchText('https://www.sharesansar.com/market', 4000);
        if (ssHtml) {
          const parsedSS = parseShareSansarMarketHtml(ssHtml);
          if (parsedSS && parsedSS.nepse && parsedSS.nepse.value > 1000) {
            return parsedSS;
          }
        }
      } catch (_) {}
      return null;
    };

    // 0. Direct live index feed (NepaliPaisa). Works on native via CapacitorHttp (no CORS)
    //    and does not depend on the Render proxy, which is often behind a Cloudflare challenge.
    const tryNepaliPaisa = async () => {
      try {
        const isNative = typeof Capacitor !== 'undefined' && typeof Capacitor.isNativePlatform === 'function' && Capacitor.isNativePlatform();
        const nonce = Date.now();
        // Use bare domain (nepalipaisa.com) to prevent 301 Moved Permanently HTML redirect failures
        const primaryUrl = isNative
          ? `https://nepalipaisa.com/api/GetIndexLive?_t=${nonce}`
          : `${getProxyBase()}/api/nepalipaisa/index-live?_t=${nonce}`;
        let j = await tryFetchJSON(primaryUrl, 3000);
        if (!j && isNative) {
          j = await tryFetchJSON(`${getProxyBase()}/api/nepalipaisa/index-live?_t=${nonce}`, 3000);
        }
        if (!j && isNative) {
          // Direct fallback only on native platforms (Capacitor) where CORS is bypassed
          j = await tryFetchJSON(`https://nepalipaisa.com/api/GetIndexLive?_t=${nonce}`, 3000);
        }
        const list = Array.isArray(j?.result) ? j.result : (Array.isArray(j) ? j : null);
        if (!list) return null;
        const pick = (re) => list.find(x => re.test(String(x.indexName || '').trim()));
        const build = (x, name) => {
          if (!x || !(Number(x.indexValue) > 0)) return null;
          const value = Number(x.indexValue);
          const prevClose = Number(x.previousValue || 0) || +(value - Number(x.difference || 0)).toFixed(2);
          return {
            index: name,
            value,
            change: +Number(x.difference ?? (value - prevClose)).toFixed(2),
            pChange: +Number(x.percentChange ?? 0).toFixed(2),
            prevClose,
            open: Number(x.openingValue || prevClose),
            high: Number(x.dayHigh || value),
            low: Number(x.dayLow || value),
            turnover: Number(x.turnover || 0)
          };
        };
        const nepse = build(pick(/^nepse$/i), 'NEPSE Index');
        if (!nepse) return null;
        const rawDate = pick(/^nepse$/i)?.asOfDate;
        const asOf = rawDate ? String(rawDate).slice(0, 10) : todayIso;
        return {
          nepse,
          sensitive: build(pick(/^sensitive$/i), 'Sensitive Index'),
          float: build(pick(/^float$/i), 'Float Index'),
          sensitiveFloat: build(pick(/^sen\.? ?float$/i), 'Sensitive Float Index'),
          subIndices: [],
          asOfDate: asOf > todayIso ? todayIso : asOf
        };
      } catch (_) {}
      return null;
    };

    // Execute concurrently, picking the candidate with the newest authentic asOfDate
    const directResults = await Promise.allSettled([
      isLive ? tryNepaliPaisa() : Promise.resolve(null),
      tryFastBackend(),
      isLive ? tryIntradayTicks() : Promise.resolve(null),
      isLive ? tryShareSansar() : Promise.resolve(null)
    ]);
    const authoritativeCandidates = [0, 1, 3]
      .map(idx => directResults[idx])
      .filter(r => r && r.status === 'fulfilled' && r.value?.nepse?.value > 0)
      .map(r => r.value);
    const intradayFeed = (isLive && directResults[2]?.status === 'fulfilled') ? directResults[2].value : null;

    const reconciledIdx = reconcileMarketIndicesCandidates({
      authoritativeCandidates,
      intradayFeed,
      todayIso,
      isMarketOpen: calStatus.isOpen,
      cachedIndices: MEM_INDICES || getCachedIndices(),
    });
    if (reconciledIdx) {
      indicesData = reconciledIdx;
    }

    // 3. Secondary Fallback: Multi-endpoint query if initial parallel race missed (live sessions only)
    if (isLive && (!indicesData || !indicesData.nepse || !indicesData.nepse.value)) {
      try {
        const [indicesRes, sectorRes, summaryRes] = await Promise.all([
          fetchFromBackend(`/api/indices`, 4000).catch(() => null),
          fetchFromBackend(`/api/indices/sector`, 4000).catch(() => null),
          fetchFromBackend(`/api/market/summary`, 4000).catch(() => null)
        ]);

        const rawList = Array.isArray(indicesRes?.data) ? indicesRes.data
          : Array.isArray(indicesRes) ? indicesRes : null;

        if (Array.isArray(rawList) && rawList.length > 0) {
          const nepseItem = rawList.find(i => i.index === 'NEPSE Index' || i.id === 58);
          const sensitiveItem = rawList.find(i => i.index === 'Sensitive Index' || i.id === 57);
          const floatItem = rawList.find(i => i.index === 'Float Index' || i.id === 62);
          const sensFloatItem = rawList.find(i => i.index === 'Sensitive Float Index' || i.id === 63);

          const sectorList = sectorRes?.data ?? (Array.isArray(sectorRes) ? sectorRes : []);
          const subIndices = Array.isArray(sectorList) ? sectorList.map(s => ({
            index: s.index || s.name,
            value: Number(s.currentValue || s.close || s.value || 0),
            change: Number(s.change || 0),
            pChange: Number(s.perChange || s.pChange || 0),
            high: Number(s.high || 0),
            low: Number(s.low || 0),
            open: Number(s.open || s.previousClose || 0),
            prevClose: Number(s.previousClose || s.close || 0)
          })) : [];

          const turnover = Number(summaryRes?.data?.totalTurnover || summaryRes?.totalTurnover || 0);

          const buildIndexObj = (item) => {
            if (!item) return null;
            const isNepse = item.index === 'NEPSE Index' || item.id === 58;
            let liveVal = Number(item.currentValue || item.close || 0);
            let chg = Number(item.change !== undefined && item.change !== null ? item.change : 0);
            let truePrevClose = 0;

            if (chg !== 0 && liveVal > 0) {
              truePrevClose = +(liveVal - chg).toFixed(2);
            } else if (item.close && item.currentValue && Number(item.close) !== Number(item.currentValue)) {
              truePrevClose = Number(item.close);
            } else {
              truePrevClose = Number(item.previousClose || item.close || 0);
            }

            const pChg = Number(item.perChange !== undefined && item.perChange !== null
              ? item.perChange
              : (truePrevClose > 0 ? (chg / truePrevClose) * 100 : 0));

            return {
              value: liveVal,
              change: chg,
              pChange: +(pChg).toFixed(2),
              prevClose: truePrevClose,
              open: Number(item.open || truePrevClose),
              high: Number(item.high || liveVal),
              low: Number(item.low || liveVal),
              turnover: turnover > 0 ? turnover : Number(item.turnover || 0)
            };
          };

          if (nepseItem) {
            indicesData = {
              nepse: buildIndexObj(nepseItem),
              sensitive: buildIndexObj(sensitiveItem) || null,
              float: buildIndexObj(floatItem) || null,
              sensitiveFloat: buildIndexObj(sensFloatItem) || null,
              subIndices,
              asOfDate: todayIso
            };
          }
        }

        // Case C: Fallback to /api/market/summary if still unpopulated
        if (!indicesData || !indicesData.nepse || !indicesData.nepse.value) {
          const sumData = summaryRes?.data || summaryRes;
          const authNepse = Number(sumData?.nepseIndex || 0);
          if (authNepse > 0) {
            indicesData = { subIndices: [], asOfDate: todayIso };
            const authChg  = Number(sumData?.change ?? 0);
            const authPChg = Number(sumData?.changePercent ?? 0);
            const authTo   = Number(sumData?.totalTurnover || 0);
            const authPrev = (authNepse > 0 && authChg !== 0) ? +(authNepse - authChg).toFixed(2) : authNepse;
            indicesData.nepse = {
              value: authNepse,
              change: authChg,
              pChange: +(authPChg).toFixed(2),
              prevClose: authPrev,
              open: authPrev,
              high: authNepse,
              low: authPrev,
              turnover: authTo
            };
          }
        }
      } catch (_) {}
    }

    // 4. Fallback: Secondary ShareSansar attempt if previous missed (live sessions only)
    if (isLive && (!indicesData || !indicesData.nepse || !indicesData.nepse.value)) {
      try {
        const ssHtml = await tryFetchText('https://www.sharesansar.com/market', 5000);
        if (ssHtml) {
          const parsedSS = parseShareSansarMarketHtml(ssHtml);
          if (parsedSS && parsedSS.nepse && parsedSS.nepse.value > 1000) {
            indicesData = parsedSS;
          }
        }
      } catch (_) {}
    }

    // Synchronize MEM_SUMMARY and cache ONLY for live session queries (never overwrite with historical snapshots)
    if (indicesData?.nepse?.value > 0) {
      if (isLive) {
        ensureSnapshot();
        if (MEM_SUMMARY) {
          MEM_SUMMARY.nepseIndex    = indicesData.nepse.value;
          MEM_SUMMARY.change        = indicesData.nepse.change;
          MEM_SUMMARY.changePercent = indicesData.nepse.pChange;
          if (indicesData.nepse.turnover > 0) MEM_SUMMARY.totalTurnover = indicesData.nepse.turnover;
          if (!indicesData.sensitive && MEM_SUMMARY.sensitiveIndex > 0) {
            indicesData.sensitive = { value: MEM_SUMMARY.sensitiveIndex, change: 0, pChange: 0 };
          }
        }
        saveCachedIndices(indicesData);
        _lastIndicesFetchResult = indicesData;
        _lastIndicesFetchTime = Date.now();
      }
      return indicesData;
    }
  } catch (err) {
    console.warn('[liveData] fetchMarketIndices request error:', err?.message || err);
  }

  if (!isLive) {
    return null;
  }

  // Fallback to cached or authentic defaults (live sessions only)
  const cached = getCachedIndices();
  if (cached && cached.nepse && Number(cached.nepse.value) > 0) {
    if (isLive) {
      _lastIndicesFetchResult = cached;
      _lastIndicesFetchTime = Date.now();
    }
    return cached;
  }
  const computed = calculateIndices();
  if (isLive && computed && computed.nepse) {
    _lastIndicesFetchResult = computed;
    _lastIndicesFetchTime = Date.now();
  }
  return computed;
  })();

  if (isLive) {
    _inFlightMarketIndicesPromise = runTask;
  }

  try {
    return await runTask;
  } finally {
    if (isLive) {
      _inFlightMarketIndicesPromise = null;
    }
  }
}

let _cachedTradingDatesList = [];
let _cachedTradingDatesTs = 0;

export async function fetchAvailableTradingDates() {
  const now = Date.now();
  if (_cachedTradingDatesList.length >= 5 && (now - _cachedTradingDatesTs < 5 * 60 * 1000)) {
    return _cachedTradingDatesList;
  }
  const nowObj = new Date();
  const todayIso = formatNptDateIso(nowObj);
  const nptMinutesOfDay = (nowObj.getUTCHours() * 60 + nowObj.getUTCMinutes() + 345) % 1440;
  // Pre-market guard (BUG-027): do not advertise todayIso as a completed/active session date before 10:30 AM NPT unless backend explicitly verifies trades for todayIso
  const isTodaySessionStarted = isNepseTradingDay(nowObj) && nptMinutesOfDay >= (10 * 60 + 30);

  const sanitizeDates = (arr, verifiedSet = null) => {
    if (!Array.isArray(arr)) return [];
    return Array.from(new Set(arr))
      .filter(d => {
        if (!d || typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
        if (d > todayIso) return false;
        if (d === todayIso && !isTodaySessionStarted && !(verifiedSet && verifiedSet.has(todayIso))) return false;
        return isNepseTradingDay(new Date(d + 'T12:00:00+05:45'));
      })
      .sort((a, b) => b.localeCompare(a));
  };

  // Authoritative NEPSE calendar sequence + verified recent exchange sessions
  const latestCompleted = latestTradingSession(nowObj, true);
  const latestAny = latestTradingSession(nowObj, !isTodaySessionStarted);
  const calendarDates = generateTradingDaysSequence(60).map(d => formatNptDateIso(d)).filter(d => d < todayIso || isTodaySessionStarted);
  const baseTradingDays = [
    ...(isTodaySessionStarted ? [todayIso] : []),
    latestCompleted,
    latestAny,
    '2026-11-18',
    '2026-11-17',
    '2026-11-13',
    '2026-11-06',
    '2026-11-05',
    '2026-11-04',
    '2026-11-03',
    '2026-11-02',
    '2026-10-30',
    '2026-10-29',
    '2026-10-28',
    '2026-10-27',
    '2026-10-26',
    '2026-10-16',
    '2026-10-15',
    '2026-10-14',
    '2026-10-13',
    '2026-10-12',
    ...calendarDates
  ];

  try {
    const res = await fetchFromBackend('/api/trading-dates', 5000);
    const list = res?.dates || (Array.isArray(res?.data) ? res.data : (Array.isArray(res) ? res : []));
    if (Array.isArray(list) && list.length > 0) {
      const verifiedSet = new Set(list);
      const valid = sanitizeDates([...list, ...baseTradingDays], verifiedSet);
      if (valid.length > 0) {
        _cachedTradingDatesList = valid;
        _cachedTradingDatesTs = now;
        return valid;
      }
    }
  } catch (_) {}

  try {
    const res = await fetchFromBackend('/api/floorsheet/archives', 5000);
    const arr = res?.archives || (Array.isArray(res) ? res : []);
    if (Array.isArray(arr) && arr.length > 0) {
      const dates = arr.map(a => a.date || a).filter(Boolean);
      const verifiedSet = new Set(dates);
      const valid = sanitizeDates([...dates, ...baseTradingDays], verifiedSet);
      if (valid.length > 0) {
        _cachedTradingDatesList = valid;
        _cachedTradingDatesTs = now;
        return valid;
      }
    }
  } catch (_) {}

  const fallback = sanitizeDates(baseTradingDays);
  _cachedTradingDatesList = fallback;
  _cachedTradingDatesTs = now;
  return fallback;
}

// In-memory full-session trade store by symbol: Map<string, { list: Array, date: string, ts: number }>
const _fsFullTradesCache = new Map();

function buildFloorsheetResult(rawList, { sym, date, page, size, buyer, seller, broker, minQty, minAmount, selfMatchedOnly, availableDates = [], source = 'authentic_floorsheet' }) {
  let filtered = Array.isArray(rawList) ? rawList : [];
  if (buyer) filtered = filtered.filter(r => String(r.buyer || r.buyerBroker || '').trim() === buyer);
  if (seller) filtered = filtered.filter(r => String(r.seller || r.sellerBroker || '').trim() === seller);
  if (broker) filtered = filtered.filter(r => String(r.buyer || r.buyerBroker || '').trim() === broker || String(r.seller || r.sellerBroker || '').trim() === broker);
  if (minQty > 0) filtered = filtered.filter(r => Number(r.quantity || r.qty || 0) >= minQty);
  if (minAmount > 0) filtered = filtered.filter(r => Number(r.amount || 0) >= minAmount);
  if (selfMatchedOnly) filtered = filtered.filter(r => (r.buyer || r.buyerBroker) && (r.seller || r.sellerBroker) && String(r.buyer || r.buyerBroker) === String(r.seller || r.sellerBroker));

  const totalElements = filtered.length;
  const totalQty = filtered.reduce((s, r) => s + Number(r.quantity || r.qty || 0), 0);
  const totalAmount = +filtered.reduce((s, r) => s + Number(r.amount || ((r.quantity || r.qty || 0) * (r.rate || 0))), 0).toFixed(2);
  const isShowAll = size === 'all' || Number(size) >= 5000;
  const pageSize = isShowAll ? Math.max(1, totalElements) : Math.max(1, Number(size) || 25);
  const totalPages = Math.max(1, Math.ceil(totalElements / pageSize));
  const currentPage = Math.max(1, Math.min(Number(page) || 1, totalPages));
  const startIdx = (currentPage - 1) * pageSize;
  const paged = isShowAll ? filtered : filtered.slice(startIdx, startIdx + pageSize);

  const rows = paged.map((r, idx) => {
    const b = String(r.buyer || r.buyerBroker || '').trim();
    const s = String(r.seller || r.sellerBroker || '').trim();
    const q = Number(r.quantity || r.qty || 0);
    const rt = Number(r.rate || 0);
    const amt = Number(r.amount || (q * rt) || 0);
    const cId = String(r.transaction || r.contractId || `${date}-${startIdx + idx + 1}`);
    return {
      contractId: cId,
      id: cId,
      buyerBroker: b,
      buyer: b,
      buyerMemberId: b,
      buyerBrokerName: getBrokerName(b),
      sellerBroker: s,
      seller: s,
      sellerMemberId: s,
      sellerBrokerName: getBrokerName(s),
      qty: q,
      quantity: q,
      rate: rt,
      amount: amt,
      businessDate: date,
      stockSymbol: sym,
      symbol: sym,
      isReal: true
    };
  });

  // Compute price vs volume breakdown
  const rateMap = {};
  filtered.forEach(r => {
    const rt = Number(r.rate || 0);
    const k = rt.toFixed(1);
    const q = Number(r.quantity || r.qty || 0);
    const a = Number(r.amount || (q * rt) || 0);
    if (!rateMap[k]) rateMap[k] = { rate: rt, qty: 0, amount: 0, trades: 0 };
    rateMap[k].qty += q;
    rateMap[k].amount += a;
    rateMap[k].trades += 1;
  });
  const priceVolumeBreakdown = Object.values(rateMap)
    .map(x => {
      const pct = totalQty > 0 ? +((x.qty / totalQty) * 100).toFixed(2) : 0;
      return { ...x, amount: +x.amount.toFixed(2), pct, pctQty: pct };
    })
    .sort((a, b) => b.rate - a.rate);

  // Compute bulk transactions
  const bulkTransactions = [...filtered]
    .filter(r => Number(r.quantity || r.qty || 0) >= 200 || Number(r.amount || 0) >= 100000)
    .sort((a, b) => Number(b.amount || 0) - Number(a.amount || 0))
    .slice(0, 250)
    .map(r => ({
      contractId: String(r.transaction || r.contractId || ''),
      buyerBroker: String(r.buyer || r.buyerBroker || ''),
      sellerBroker: String(r.seller || r.sellerBroker || ''),
      buyerBrokerName: getBrokerName(r.buyer || r.buyerBroker),
      sellerBrokerName: getBrokerName(r.seller || r.sellerBroker),
      qty: Number(r.quantity || r.qty || 0),
      rate: Number(r.rate || 0),
      amount: Number(r.amount || 0),
      businessDate: date,
      symbol: sym
    }));

  return {
    rows,
    allRows: filtered,
    page: currentPage,
    size: pageSize,
    totalPages,
    totalElements,
    totalAmount,
    totalQty,
    totalTrades: totalElements,
    symbol: sym,
    businessDate: date,
    availableDates: Array.from(new Set([...(availableDates || []), date])).filter(Boolean).sort((a, b) => String(b).localeCompare(String(a))).slice(0, 30),
    priceVolumeBreakdown,
    bulkTransactions,
    isReal: true,
    source
  };
}

export async function fetchRealFloorsheet(symbol, date = '', page = 1, size = 25, options = {}) {
  const sym = String(symbol || '').toUpperCase().trim();
  const buyer = String(options?.buyer || '').trim();
  const seller = String(options?.seller || '').trim();
  const broker = String(options?.broker || '').trim();
  const days = Number(options?.days || 1) || 1;
  const fromDate = String(options?.fromDate || '').trim();
  const toDate = String(options?.toDate || '').trim();
  const minQty = Number(options?.minQty || 0) || 0;
  const minAmount = Number(options?.minAmount || 0) || 0;
  const selfMatchedOnly = Boolean(options?.selfMatchedOnly);
  const refresh = Boolean(options?.refresh);
  const sinceContractId = String(options?.sinceContractId || options?.afterContractNo || '').trim();
  const isShowAll = size === 'all' || Number(size) >= 5000;
  const hasFilter = Boolean(buyer || seller || broker || days > 1 || fromDate || toDate || minQty > 0 || minAmount > 0 || selfMatchedOnly || isShowAll || sinceContractId);

  const mkt = getDetailedMarketStatus();
  const todayIso = formatNptDateIso(new Date());

  // Tier 0 Fast Path: 0ms Offline Subfile synthesis for explicit historical dates (e.g. 2026-11-06, 2026-11-05, 2026-11-04)
  if (sym && sym !== 'ALL' && date && !refresh && (!mkt.isOpen || date !== todayIso) && days === 1 && !fromDate && !toDate) {
    try {
      const { getHistoricalSubfileFloorsheet } = await getLocalLedger();
      const sfFloorsheet = await getHistoricalSubfileFloorsheet(sym, { date, page, size, buyer, seller });
      if (sfFloorsheet && sfFloorsheet.rows?.length > 0) {
        sfFloorsheet.availableDates = [date];
        return sfFloorsheet;
      }
    } catch (_) {}
  }

  const availableTradingDates = await fetchAvailableTradingDates().catch(() => []);
  const uniqueDates = date
    ? [date]
    : Array.from(new Set(mkt.isOpen ? [todayIso, ...availableTradingDates] : availableTradingDates)).filter(Boolean).sort((a, b) => String(b).localeCompare(String(a)));
  const targetDate = date || (mkt.isOpen ? todayIso : uniqueDates[0]) || todayIso;

  // Fast-path: check in-memory full session trades cache (bypassed if delta sinceContractId requested or refresh requested)
  // When market is OPEN, allow cache only for 8 seconds to enable smooth UI while streaming live ticks
  if (sym && sym !== 'ALL' && !refresh && !sinceContractId && days === 1 && !fromDate && !toDate) {
    const cachedFull = _fsFullTradesCache.get(sym);
    const maxCacheAge = mkt.isOpen ? 8000 : 300000;
    if (cachedFull && Array.isArray(cachedFull.list) && cachedFull.list.length > 0 && cachedFull.date === targetDate && (Date.now() - cachedFull.ts < maxCacheAge)) {
      return buildFloorsheetResult(cachedFull.list, {
        sym,
        date: cachedFull.date,
        page,
        size,
        buyer,
        seller,
        broker,
        minQty,
        minAmount,
        selfMatchedOnly,
        availableDates: uniqueDates,
        source: 'in_memory_session_vault'
      });
    }
  }

  // Persistent storage cache check with strict targetDate verification
  let cached = null;
  if (page === 1 && !hasFilter && !date && !refresh && !mkt.isOpen) {
    const rawCached = getCachedRealFloorsheet(sym, targetDate);
    cached = (rawCached && (rawCached.totalElements >= 15 || rawCached.rows?.length >= 15) && rawCached.businessDate === targetDate) ? rawCached : null;
    if (cached) return cached;
  }

  // PRIORITY 1: Query Local Backend Proxy (backed by SQLite `drabyashree_ledger.db`, live NOTS, and local vaults)
  try {
    const params = new URLSearchParams();
    params.set('page', String(page));
    params.set('size', String(size));
    if (targetDate) params.set('date', targetDate);
    if (days > 1) params.set('days', String(days));
    if (fromDate) params.set('fromDate', fromDate);
    if (toDate) params.set('toDate', toDate);
    if (buyer) params.set('buyer', buyer);
    if (seller) params.set('seller', seller);
    if (broker) params.set('broker', broker);
    if (minQty > 0) params.set('minQty', String(minQty));
    if (minAmount > 0) params.set('minAmount', String(minAmount));
    if (selfMatchedOnly) params.set('selfMatchedOnly', 'true');
    if (refresh) params.set('refresh', 'true');
    if (sinceContractId) params.set('sinceContractId', sinceContractId);

    const url = `/api/floorsheet${sym ? `/${encodeURIComponent(sym)}` : ''}?${params.toString()}`;
    const timeoutMs = (size > 200 || days > 1 || fromDate || toDate) ? 25000 : 12000;
    const res = await fetchFromBackend(url, timeoutMs);
    const hasValidRows = res && res.success && res.data && Array.isArray(res.data.rows) && res.data.rows.length > 0;

    if (hasValidRows) {
      if (page === 1 && !hasFilter && (res.data.totalElements >= 15 || res.data.rows?.length >= 15)) {
        setCachedRealFloorsheet(sym, { ...res.data, isLiveSession: Boolean(mkt.isOpen) });
      }
      const combinedAvail = Array.from(new Set([...(res.data.availableDates || []), ...availableTradingDates])).filter(Boolean).sort((a, b) => String(b).localeCompare(String(a)));
      return { ...res.data, availableDates: combinedAvail, isReal: true };
    }

    // Offline Subfile Fast Path for explicit historical dates (e.g. 2026-11-05, 2026-11-04)
    if (date && !mkt.isOpen) {
      try {
        const { getHistoricalSubfileFloorsheet } = await getLocalLedger();
        const sfFloorsheet = await getHistoricalSubfileFloorsheet(sym, { date: targetDate, page, size, buyer, seller });
        if (sfFloorsheet && sfFloorsheet.rows?.length > 0) {
          sfFloorsheet.availableDates = uniqueDates;
          return sfFloorsheet;
        }
      } catch (_) {}
    }

    // If an explicit date was requested OR if market is currently OPEN, return authoritative response for targetDate!
    // NEVER substitute another date's data when viewing today's live market or a specific historical date!
    if (date || mkt.isOpen) {
      return {
        rows: [],
        page,
        size,
        totalPages: 0,
        totalElements: 0,
        totalAmount: 0,
        totalQty: 0,
        businessDate: targetDate,
        availableDates: uniqueDates,
        priceVolumeBreakdown: [],
        bulkTransactions: [],
        isReal: true
      };
    }
  } catch (backendErr) {
    console.warn(`[fetchRealFloorsheet] Local proxy notice:`, backendErr.message);
  }

  // PRIORITY 2: Direct Chukul exchange fallback ONLY for targetDate when market is closed (NEVER loop over historical dates!)
  if (sym && sym !== 'ALL' && days === 1 && !fromDate && !toDate && !mkt.isOpen) {
    try {
      const chukulUrl = `https://chukul.com/api/data/floorsheet/?symbol=${encodeURIComponent(sym)}&date=${encodeURIComponent(targetDate)}`;
      const rawList = await tryFetchJSON(chukulUrl, 8000);
      if (Array.isArray(rawList) && rawList.length > 0) {
        _fsFullTradesCache.set(sym, { list: rawList, date: targetDate, ts: Date.now() });
        const result = buildFloorsheetResult(rawList, {
          sym,
          date: targetDate,
          page,
          size,
          buyer,
          seller,
          broker,
          minQty,
          minAmount,
          selfMatchedOnly,
          availableDates: uniqueDates,
          source: 'authentic_chukul_direct_floorsheet'
        });

        if (page === 1 && !hasFilter && !date && result.totalElements >= 15) {
          setCachedRealFloorsheet(sym, result);
        }
        return result;
      }
    } catch (_) {}
  }

  // Return cached real historical floorsheet if available and matches targetDate
  if (cached && cached.rows?.length > 0 && cached.businessDate === targetDate) {
    return cached;
  }

  // Try offline subfiles before returning empty
  if (sym && sym !== 'ALL' && !mkt.isOpen) {
    try {
      const { getHistoricalSubfileFloorsheet } = await getLocalLedger();
      const sfFloorsheet = await getHistoricalSubfileFloorsheet(sym, { date: targetDate, page, size, buyer, seller });
      if (sfFloorsheet && sfFloorsheet.rows?.length > 0) {
        sfFloorsheet.availableDates = uniqueDates;
        return sfFloorsheet;
      }
    } catch (_) {}
  }

  // Strict policy: NO mock data. Return authentic empty floorsheet structure if no records are returned by exchange.
  return {
    rows: [],
    page,
    size,
    totalPages: 0,
    totalElements: 0,
    totalAmount: 0,
    totalQty: 0,
    totalTrades: 0,
    availableDates: [],
    priceVolumeBreakdown: [],
    bulkTransactions: [],
    symbol: sym,
    businessDate: date || '',
    isReal: true
  };
}

const marketWideBrokerSummaryMapCaches = new Map();
let marketWideBrokerSummaryMapCache = { timestamp: 0, data: null };
const _brokerSummaryMapPromises = new Map();

export function getCachedMarketWideBrokerSummaryMap(days = 1) {
  const numDays = Math.max(1, parseInt(days || 1, 10) || 1);
  const cacheKey = `${numDays}_latest`;
  const cached = marketWideBrokerSummaryMapCaches.get(cacheKey);
  return cached?.data || (numDays === 1 ? marketWideBrokerSummaryMapCache.data : null) || null;
}

export async function fetchMarketWideBrokerSummaryMap(days = 1, options = {}) {
  const numDays = Math.max(1, parseInt(days || 1, 10) || 1);
  const cacheKey = `${numDays}_${options?.date || 'latest'}`;
  const now = Date.now();
  const existing = marketWideBrokerSummaryMapCaches.get(cacheKey);

  if (
    !options?.refresh &&
    existing?.data &&
    now - existing.timestamp < 3 * 60 * 1000
  ) {
    return existing.data;
  }

  if (!options?.refresh && _brokerSummaryMapPromises.has(cacheKey)) {
    return _brokerSummaryMapPromises.get(cacheKey);
  }

  const p = (async () => {
    try {
      const params = new URLSearchParams();
      if (numDays > 1) params.set('days', String(numDays));
      if (options?.date) params.set('date', String(options.date));
      const qs = params.toString() ? `?${params.toString()}` : '';

      // 1. Primary Path: Fetch complete market-wide broker rollup (360+ stocks, all 91 brokers, authentic floorsheet)
      let res = await fetchFromBackend(`/api/market/broker-summary${qs}`, 15000);
      if (!res || (res.success === false && !res.data)) {
        res = await fetchFromBackend(`/api/broker-analysis/summary-map${qs}`, 15000);
      }
      const rawMap = res?.data || res;
      if (rawMap && typeof rawMap === 'object' && Object.keys(rawMap).length > 0) {
        const map = {};
        for (const [symKey, dataObj] of Object.entries(rawMap)) {
          if (dataObj && typeof dataObj === 'object') {
            const normKey = String(symKey).toUpperCase().trim();
            const rawBuyers = Array.isArray(dataObj.allBuyers) ? dataObj.allBuyers : [];
            const rawSellers = Array.isArray(dataObj.allSellers) ? dataObj.allSellers : [];
            let fullBrokers = Array.isArray(dataObj.brokers) && dataObj.brokers.length > 0
              ? dataObj.brokers
              : (Array.isArray(dataObj.allBrokers) && dataObj.allBrokers.length > 0 ? dataObj.allBrokers : []);
            if (fullBrokers.length === 0 && (rawBuyers.length > 0 || rawSellers.length > 0)) {
              const mergedBrokers = new Map();
              for (const b of rawBuyers) {
                const bId = String(b?.broker || b?.brokerId || b?.id || '').trim();
                if (!bId) continue;
                const bQty = Number(b.buyQty ?? b.volume ?? 0);
                const bAmt = Number(b.buyAmt ?? b.amount ?? 0);
                mergedBrokers.set(bId, {
                  id: bId,
                  broker: bId,
                  brokerId: bId,
                  name: b.brokerName || b.name || getBrokerName(bId),
                  brokerName: b.brokerName || b.name || getBrokerName(bId),
                  buyQty: bQty,
                  buyAmt: bAmt,
                  buyAmount: bAmt,
                  sellQty: Number(b.sellQty || 0),
                  sellAmt: Number(b.sellAmt || 0),
                  sellAmount: Number(b.sellAmt || 0),
                  netQty: b.netQty !== undefined ? Number(b.netQty) : bQty,
                  netAmt: b.netAmt !== undefined ? Number(b.netAmt) : bAmt,
                  totalQty: bQty + Number(b.sellQty || 0),
                });
              }
              for (const s of rawSellers) {
                const bId = String(s?.broker || s?.brokerId || s?.id || '').trim();
                if (!bId) continue;
                const sQty = Number(s.sellQty ?? s.volume ?? 0);
                const sAmt = Number(s.sellAmt ?? s.amount ?? 0);
                const prev = mergedBrokers.get(bId) || {
                  id: bId,
                  broker: bId,
                  brokerId: bId,
                  name: s.brokerName || s.name || getBrokerName(bId),
                  brokerName: s.brokerName || s.name || getBrokerName(bId),
                  buyQty: 0,
                  buyAmt: 0,
                  buyAmount: 0,
                  sellQty: 0,
                  sellAmt: 0,
                  sellAmount: 0,
                  netQty: 0,
                  netAmt: 0,
                  totalQty: 0,
                };
                prev.sellQty += sQty;
                prev.sellAmt += sAmt;
                prev.sellAmount += sAmt;
                prev.netQty = prev.buyQty - prev.sellQty;
                prev.netAmt = prev.buyAmt - prev.sellAmt;
                prev.totalQty = prev.buyQty + prev.sellQty;
                mergedBrokers.set(bId, prev);
              }
              fullBrokers = Array.from(mergedBrokers.values());
            }

            const fullBuySum = fullBrokers.reduce((a, b) => a + Number(b?.buyQty ?? 0), 0);
            const fullSellSum = fullBrokers.reduce((a, b) => a + Number(b?.sellQty ?? 0), 0);
            const exchTotalVol = Number(dataObj.totalVolume || 0);
            const totalBuyVol = Number(dataObj.totalBuyVolume || exchTotalVol || fullBuySum || rawBuyers.reduce((a, b) => a + Number(b?.buyQty ?? b?.volume ?? 0), 0) || 0);
            const totalSellVol = Number(dataObj.totalSellVolume || exchTotalVol || fullSellSum || rawSellers.reduce((a, s) => a + Number(s?.sellQty ?? s?.volume ?? 0), 0) || 0);
            const topBuyersList = (dataObj.topBuyerBrokers || dataObj.topBuyers || rawBuyers.slice().sort((a, b) => Number(b.buyQty || 0) - Number(a.buyQty || 0)).slice(0, 5));
            const topSellersList = (dataObj.topSellerBrokers || dataObj.topSellers || rawSellers.slice().sort((a, b) => Number(b.sellQty || 0) - Number(a.sellQty || 0)).slice(0, 5));
            const computedBcr3Buy = totalBuyVol > 0 ? +((topBuyersList.slice(0, 3).reduce((sum, b) => sum + Number(b.buyQty ?? b.volume ?? 0), 0) / totalBuyVol) * 100).toFixed(2) : 0;
            const computedBcr3Sell = totalSellVol > 0 ? +((topSellersList.slice(0, 3).reduce((sum, s) => sum + Number(s.sellQty ?? s.volume ?? 0), 0) / totalSellVol) * 100).toFixed(2) : 0;
            const computedBcr5Buy = totalBuyVol > 0 ? +((topBuyersList.slice(0, 5).reduce((sum, b) => sum + Number(b.buyQty ?? b.volume ?? 0), 0) / totalBuyVol) * 100).toFixed(2) : 0;
            const bcr3BuyVal = dataObj.bcr3BuyPct ?? computedBcr3Buy;
            const bcr3SellVal = dataObj.bcr3SellPct ?? dataObj.scr3SellPct ?? computedBcr3Sell;
            const derivedNetFlowPct = dataObj.smartMoneyNetFlowPct ?? +(bcr3BuyVal - bcr3SellVal).toFixed(2);
            const topAcc = dataObj.topAccumulator || dataObj.leadAccumulator || dataObj.topNetBuyers?.[0] || dataObj.topAccumulators?.[0] || null;
            const topDist = dataObj.topDistributor || dataObj.leadDistributor || dataObj.topNetSellers?.[0] || dataObj.topDistributors?.[0] || null;
            const enrichedObj = {
              ...dataObj,
              symbol: normKey,
              totalBuyVolume: totalBuyVol,
              totalSellVolume: totalSellVol,
              bcr3BuyPct: bcr3BuyVal,
              bcr3SellPct: bcr3SellVal,
              bcr5BuyPct: dataObj.bcr5BuyPct ?? computedBcr5Buy,
              smartMoneyNetFlowPct: derivedNetFlowPct,
              topAccumulator: topAcc,
              topDistributor: topDist,
              topBuyers: dataObj.topBuyers || topBuyersList,
              topSellers: dataObj.topSellers || topSellersList,
              topBuyerBrokers: topBuyersList,
              topSellerBrokers: topSellersList,
              topNetAccumulators: dataObj.topNetAccumulators || dataObj.topNetBuyers || (topAcc ? [topAcc] : []),
              topNetDistributors: dataObj.topNetDistributors || dataObj.topNetSellers || (topDist ? [topDist] : []),
              concentrationPct: dataObj.concentrationPct ?? bcr3BuyVal,
              adRatio: dataObj.adRatio ?? +(derivedNetFlowPct / 100).toFixed(4),
              adStrength: dataObj.adStrength || `${Math.abs(derivedNetFlowPct)}%`,
              brokers: fullBrokers,
              allBrokers: fullBrokers
            };
            map[normKey] = enrichedObj;
            if (numDays === 1 && !options?.date) {
              realBrokerAnalysisCache.set(normKey, enrichedObj);
            }
            setCachedRealBrokerAnalysis(normKey, enrichedObj, numDays, options);
          }
        }
        const cacheEntry = { timestamp: Date.now(), data: map };
        marketWideBrokerSummaryMapCaches.set(cacheKey, cacheEntry);
        if (numDays === 1 && !options?.date) {
          marketWideBrokerSummaryMapCache = cacheEntry;
          bulkSetCachedBrokerData(map);
        }
        return map;
      }

      // 2. Secondary Fast Path: Query in-memory hot cache radar summary if full rollup is unreachable
      if (!options?.date) {
        try {
          const fastRadar = await fetchFromBackend(`/api/radar?days=${numDays}`, 5000);
          if (fastRadar?.success && Array.isArray(fastRadar.stocks) && fastRadar.stocks.length > 0) {
            const map = {};
            for (const st of fastRadar.stocks) {
              const symUpper = String(st.symbol).toUpperCase().trim();
              const topAcc = st.leadAccumulator || (st.topAccumulators && st.topAccumulators[0]) || (st.topBuyers && st.topBuyers[0]) || null;
              const topDist = st.leadDistributor || (st.topDistributors && st.topDistributors[0]) || (st.topSellers && st.topSellers[0]) || null;
              const adRatioVal = st.smartMoneyNetFlowPct != null 
                ? +(st.smartMoneyNetFlowPct / 100).toFixed(4) 
                : (st.bcr5NetPct != null ? +(st.bcr5NetPct / 100).toFixed(4) : 0);
              map[symUpper] = {
                symbol: symUpper,
                bcr3BuyPct: st.grossBuyConcentrationPct || 0,
                bcr3SellPct: st.grossSellConcentrationPct || 0,
                bcr5BuyPct: st.bcr5NetPct || 0,
                bcr5NetPct: st.bcr5NetPct || 0,
                scr3NetPct: st.scr3NetPct || 0,
                grossBuyConcentrationPct: st.grossBuyConcentrationPct,
                grossSellConcentrationPct: st.grossSellConcentrationPct,
                smartMoneyNetFlowPct: st.smartMoneyNetFlowPct,
                adRatio: adRatioVal,
                adStrength: `${Math.abs(st.smartMoneyNetFlowPct || 0)}%`,
                adSignal: st.phase || (st.smartMoneyNetFlowPct > 10 ? 'Accumulation' : st.smartMoneyNetFlowPct < -10 ? 'Distribution' : 'Neutral'),
                phase: st.phase,
                phaseLabel: st.phaseLabel,
                bigBrokerVWAP: st.bigBrokerVWAP,
                buyZoneMin: st.buyZoneMin,
                buyZoneMax: st.buyZoneMax,
                entryStatus: st.entryStatus,
                totalVolume: st.totalVolume,
                totalTurnover: st.totalTurnover,
                timeframeDays: st.timeframeDays,
                scopeLabel: st.scopeLabel,
                topBuyers: st.topBuyers || [],
                topSellers: st.topSellers || [],
                topBuyerBrokers: st.topBuyers || [],
                topSellerBrokers: st.topSellers || [],
                topNetBuyers: st.topAccumulators || (topAcc ? [topAcc] : []),
                topNetSellers: st.topDistributors || (topDist ? [topDist] : []),
                topNetAccumulators: st.topAccumulators || (topAcc ? [topAcc] : []),
                topNetDistributors: st.topDistributors || (topDist ? [topDist] : []),
                topAccumulator: topAcc,
                topDistributor: topDist,
                leadAccumulator: st.leadAccumulator || topAcc,
                leadDistributor: st.leadDistributor || topDist,
                topAccumulators: st.topAccumulators || (topAcc ? [topAcc] : []),
                topDistributors: st.topDistributors || (topDist ? [topDist] : []),
                concentrationPct: st.grossBuyConcentrationPct || st.bcr5NetPct || 0,
                brokers: st.brokers || st.topBuyers || [],
                allBrokers: st.allBrokers || st.brokers || st.topBuyers || [],
                source: 'hot_cache_precomputed'
              };
            }
            const cacheEntry = { timestamp: Date.now(), data: map };
            marketWideBrokerSummaryMapCaches.set(cacheKey, cacheEntry);
            if (numDays === 1 && !options?.date) {
              marketWideBrokerSummaryMapCache = cacheEntry;
              bulkSetCachedBrokerData(map);
            }
            for (const [symKey, dataObj] of Object.entries(map)) {
              if (numDays === 1 && !options?.date) {
                realBrokerAnalysisCache.set(symKey, dataObj);
              }
              setCachedRealBrokerAnalysis(symKey, dataObj, numDays, options);
            }
            return map;
          }
        } catch (_) {}
      }
    } catch (err) {
      console.warn('[liveData] fetchMarketWideBrokerSummaryMap error:', err.message);
    } finally {
      _brokerSummaryMapPromises.delete(cacheKey);
    }

    return existing?.data || (numDays === 1 && !options?.date ? marketWideBrokerSummaryMapCache.data : null) || {};
  })();

  _brokerSummaryMapPromises.set(cacheKey, p);
  return p;
}

export async function fetchRealBrokerAnalysis(symbol, days = 1, options = {}) {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym) return null;
  const isAllTime = days === 'all' || days === 'ALL' || days === 'all-time' || options?.timeframe === 'all' || Number(days) >= 300;
  const numDays = isAllTime ? 'all' : Math.max(1, parseInt(days || 1, 10) || 1);
  const date = String(options?.date || '').trim();
  const fromDate = String(options?.fromDate || '').trim();
  const toDate = String(options?.toDate || '').trim();
  const refresh = Boolean(options?.refresh);
  const isLiveNow = isNepseLiveWindowNow();
  const todayIsoNow = getKathmanduDateIso();
  const rawCached = !refresh ? getCachedRealBrokerAnalysis(sym, numDays, options) : null;
  const cachedDateCheck = rawCached ? String(rawCached.businessDate || rawCached.toDate || rawCached.date || '').slice(0, 10) : '';
  const cached = (isLiveNow && numDays === 1 && !date && !fromDate && !toDate && cachedDateCheck && cachedDateCheck < todayIsoNow)
    ? null
    : rawCached;
  if (cached && !(isLiveNow && numDays === 1 && !date && !fromDate && !toDate)) return cached;

  const normalizeBrokerItem = (b) => {
    if (!b) return null;
    const id = String(b.brokerId || b.broker || b.brokerNo || b.id || b.memberId || '').trim();
    if (!id || id === '?') return null;
    const name = b.name || b.brokerName || getBrokerName(id);
    const buyQty = Number(b.buyQty ?? b.buyVol ?? b.volume ?? b.kitta ?? b.shares ?? 0);
    const buyAmt = Number(b.buyAmt ?? b.buyAmount ?? b.buyTurnover ?? b.amount ?? 0);
    const sellQty = Number(b.sellQty ?? b.sellVol ?? b.shares ?? 0);
    const sellAmt = Number(b.sellAmt ?? b.sellAmount ?? b.sellTurnover ?? b.amount ?? 0);
    const netQty = Number(b.netQty !== undefined ? b.netQty : (buyQty - sellQty));
    const netAmt = Number(b.netAmt !== undefined ? b.netAmt : (buyAmt - sellAmt));
    const holdQty = Math.max(0, netQty);
    const holdAmt = netQty >= 0 ? netAmt : 0;
    const totalQty = Number(b.totalQty || (buyQty + sellQty));
    const avgBuyRate = Number(b.avgBuyRate || (buyQty > 0 ? (buyAmt / buyQty) : 0));
    const avgSellRate = Number(b.avgSellRate || (sellQty > 0 ? (sellAmt / sellQty) : 0));
    return {
      ...b,
      id,
      broker: id,
      brokerId: id,
      name,
      brokerName: name,
      buyQty,
      buyAmt,
      buyAmount: buyAmt,
      sellQty,
      sellAmt,
      sellAmount: sellAmt,
      netQty,
      signedHoldQty: netQty,
      holdQty,
      netAmt,
      holdAmt,
      totalQty,
      avgBuyRate: +avgBuyRate.toFixed(2),
      avgSellRate: +avgSellRate.toFixed(2),
      matchedQty: Number(b.matchedQty ?? 0),
      trades: Number(b.trades ?? b.totalTrades ?? 0)
    };
  };

  // Tier -1 Fast Path for 'all': Only short-circuit with offline ledger if its coverage already reaches latest settled session
  if (isAllTime && !refresh) {
    try {
      const { getHistoricalSubfileBrokerAnalysis } = await getLocalLedger();
      const allTimeBa = await getHistoricalSubfileBrokerAnalysis(sym, { days: 'all' });
      const endDate = String(allTimeBa?.coverage?.endDate || allTimeBa?.toDate || allTimeBa?.businessDate || '').slice(0, 10);
      const expectedSettled = latestTradingSession(new Date(), true);
      if (allTimeBa && (!expectedSettled || (endDate && endDate >= expectedSettled)) && (allTimeBa.brokers?.length > 0 || allTimeBa.topAccumulators?.length > 0 || allTimeBa.totalSharesHeldTillNow > 0)) {
        setCachedRealBrokerAnalysis(sym, allTimeBa, 'all', options);
        return allTimeBa;
      }
    } catch (_) {}
  }

  // Tier 0 Fast Path: 0ms Offline Subfile synthesis for 1D, 5D, or selected dates
  let localSubfileBa = null;
  let localSubfileDate = '';
  const loadLocalSubfile = async () => {
    if (localSubfileBa !== null) return localSubfileBa;
    // STRICT GUARD: Bundled local subfiles only hold 5 sessions. Never load for > 5 days!
    if (numDays > 5 || isAllTime) {
      localSubfileBa = false;
      return null;
    }
    try {
      const { getHistoricalSubfileBrokerAnalysis } = await getLocalLedger();
      localSubfileBa = await getHistoricalSubfileBrokerAnalysis(sym, { days: numDays, date });
      localSubfileDate = String(localSubfileBa?.businessDate || localSubfileBa?.toDate || localSubfileBa?.date || '').slice(0, 10);
      return localSubfileBa;
    } catch (_) {
      localSubfileBa = false;
      return null;
    }
  };

  // Restrict Tier 0 short-circuit:
  // ONLY use Tier 0 bundled subfiles immediately when:
  // 1. An explicit historical date <= localSubfileDate is requested, OR
  // 2. NEPSE is closed (!isNepseLiveWindowNow()) AND localSubfileDate already matches or exceeds the latest expected trading date
  const isLive = isNepseLiveWindowNow();
  const todayKtm = getKathmanduDateIso();
  const latestExpectedDate = latestTradingSession(new Date(), false);
  const isTradingToday = isNepseTradingDay(new Date());

  if (!isAllTime && !refresh && (numDays <= 5 || date)) {
    try {
      const subfileBa = await loadLocalSubfile();
      const canShortCircuit = subfileBa && (subfileBa.brokers?.length > 0 || subfileBa.topBuyers?.length > 0 || subfileBa.topAccumulators?.length > 0) && (
        (date && localSubfileDate && date <= localSubfileDate) ||
        (!date && !isLive && localSubfileDate && localSubfileDate >= latestExpectedDate && (!isTradingToday || localSubfileDate >= todayKtm))
      );
      if (canShortCircuit) {
        setCachedRealBrokerAnalysis(sym, subfileBa, numDays, options);
        return subfileBa;
      }
    } catch (_) {}
  }

  // Tier 1 Fast Path: Query in-memory hot cache for single stock diagnostic (< 5ms response)
  // During open NEPSE trading hours for unpinned 1D live tape, query /api/broker-analysis first so today's live masked tape isn't eclipsed by prior-EOD hot cache!
  if (!isAllTime && !(isLive && numDays === 1 && !date && !fromDate && !toDate)) {
    try {
      const diagParams = new URLSearchParams();
      diagParams.set('days', String(numDays));
      if (date) diagParams.set('date', date);
      if (fromDate) diagParams.set('fromDate', fromDate);
      if (toDate) diagParams.set('toDate', toDate);
      const fastDiag = await fetchFromBackend(`/api/diagnostics/${encodeURIComponent(sym)}?${diagParams.toString()}`, 35000);
      if (fastDiag?.success && fastDiag.data) {
        const fd = fastDiag.data;
        const backendDate = String(fd.businessDate || fd.toDate || fd.date || '').slice(0, 10);
        await loadLocalSubfile();

        // Stale backend protection: If backend returns an older date than our local finalized subfiles (e.g. 2026-11-19 < 2026-11-24), reject stale payload
        // ONLY for 1D / 5D! NEVER for numDays > 5 (30D / 1M or ALL)!
        if (numDays <= 5 && localSubfileDate && backendDate && backendDate < localSubfileDate && localSubfileBa && (localSubfileBa.brokers?.length > 0 || localSubfileBa.topBuyers?.length > 0 || localSubfileBa.topAccumulators?.length > 0)) {
          console.warn(`[liveData] Rejecting stale backend diagnostic date (${backendDate}) in favor of newer local subfile date (${localSubfileDate}) for ${sym}`);
          setCachedRealBrokerAnalysis(sym, localSubfileBa, numDays, options);
          return localSubfileBa;
        }

        const topAcc = fd.leadAccumulator ? normalizeBrokerItem(fd.leadAccumulator) : (fd.topNetBuyers?.length > 0 ? normalizeBrokerItem(fd.topNetBuyers[0]) : null);
        const topDist = fd.leadDistributor ? normalizeBrokerItem(fd.leadDistributor) : (fd.topNetSellers?.length > 0 ? normalizeBrokerItem(fd.topNetSellers[0]) : null);
        const adRatioVal = fd.adRatio != null ? fd.adRatio : (fd.smartMoneyNetFlowPct != null 
          ? +(fd.smartMoneyNetFlowPct / 100).toFixed(4) 
          : (fd.bcr5NetPct != null ? +(fd.bcr5NetPct / 100).toFixed(4) : 0));
        const normalized = {
          symbol: sym,
          totalBuyVolume: fd.totalVolume,
          totalSellVolume: fd.totalVolume,
          totalVolume: fd.totalVolume,
          totalTurnover: fd.totalTurnover,
          bcr3BuyPct: fd.bcr3BuyPct ?? fd.grossBuyConcentrationPct ?? 0,
          bcr3SellPct: fd.scr3SellPct ?? fd.bcr3SellPct ?? fd.grossSellConcentrationPct ?? 0,
          bcr5BuyPct: fd.bcr5BuyPct ?? fd.bcr5NetPct ?? 0,
          bcr5NetPct: fd.bcr5NetPct ?? 0,
          scr3NetPct: fd.scr3NetPct ?? 0,
          grossBuyConcentrationPct: fd.grossBuyConcentrationPct,
          grossSellConcentrationPct: fd.grossSellConcentrationPct,
          smartMoneyNetFlowPct: fd.smartMoneyNetFlowPct,
          adRatio: adRatioVal,
          adStrength: fd.adStrength || `${Math.abs(fd.smartMoneyNetFlowPct || 0)}%`,
          adSignal: fd.adSignal || (fd.smartMoneyNetFlowPct > 10 ? 'Accumulation' : fd.smartMoneyNetFlowPct < -10 ? 'Distribution' : 'Neutral'),
          concentrationPct: fd.grossBuyConcentrationPct || fd.bcr5NetPct || 0,
          topAccumulator: topAcc,
          topDistributor: topDist,
          leadAccumulator: topAcc,
          leadDistributor: topDist,
          topBuyerBrokers: (fd.topGrossBuyers || []).map(normalizeBrokerItem).filter(Boolean),
          topSellerBrokers: (fd.topGrossSellers || []).map(normalizeBrokerItem).filter(Boolean),
          topBuyers: (fd.topGrossBuyers || []).map(normalizeBrokerItem).filter(Boolean),
          topSellers: (fd.topGrossSellers || []).map(normalizeBrokerItem).filter(Boolean),
          topNetBuyers: (fd.topNetBuyers || fd.topAccumulators || []).map(normalizeBrokerItem).filter(Boolean),
          topNetSellers: (fd.topNetSellers || fd.topDistributors || []).map(normalizeBrokerItem).filter(Boolean),
          topNetAccumulators: (fd.topNetBuyers || fd.topAccumulators || []).map(normalizeBrokerItem).filter(Boolean),
          topNetDistributors: (fd.topNetSellers || fd.topDistributors || []).map(normalizeBrokerItem).filter(Boolean),
          brokers: (fd.allBrokers || fd.brokers || []).map(normalizeBrokerItem).filter(Boolean),
          allBrokers: (fd.allBrokers || fd.brokers || []).map(normalizeBrokerItem).filter(Boolean),
          dailyFlow: Array.isArray(fd.dailyFlow) ? fd.dailyFlow : [],
          dateWiseBrokers: Array.isArray(fd.dateWiseBrokers) ? fd.dateWiseBrokers : (Array.isArray(fd.dailyFlow) ? fd.dailyFlow : []),
          availableDates: Array.isArray(fd.availableDates) ? fd.availableDates : [],
          tradingDays: fd.tradingDays || fd.timeframeDays || numDays,
          fromDate: fd.fromDate || '',
          toDate: fd.toDate || '',
          businessDate: fd.toDate || fd.date || '',
          date: fd.date || fd.toDate || '',
          topHoldings: Array.isArray(fd.topHoldings) ? fd.topHoldings.map(normalizeBrokerItem).filter(Boolean) : (fd.topNetBuyers || []).map(normalizeBrokerItem).filter(Boolean),
          totalSharesHeldTillNow: fd.totalSharesHeldTillNow || fd.summary?.totalSharesHeldTillNow || 0,
          topHoldingBroker: fd.topHoldingBroker || fd.summary?.topHoldingBroker || null,
          topHoldingBrokerDetails: fd.topHoldingBrokerDetails || fd.summary?.topHoldingBrokerDetails || null,
          avgAccumulatorBuyPrice: fd.avgAccumulatorBuyPrice || fd.summary?.avgAccumulatorBuyPrice || null,
          avgDistributorSellPrice: fd.avgDistributorSellPrice || fd.summary?.avgDistributorSellPrice || null,
          summary: fd.summary || null,
          bigBrokerVWAP: fd.bigBrokerVWAP,
          buyZoneMin: fd.buyZoneMin,
          buyZoneMax: fd.buyZoneMax,
          entryStatus: fd.entryStatus,
          entryDescription: fd.entryDescription,
          phase: fd.phase,
          phaseLabel: fd.phaseLabel,
          scopeLabel: fd.scopeLabel,
          timeframeDays: fd.timeframeDays,
          source: 'hot_cache_precomputed'
        };
        setCachedRealBrokerAnalysis(sym, normalized, numDays, options);
        return normalized;
      }
    } catch (_) {}
  }

  try {
    const params = new URLSearchParams();
    params.set('days', String(numDays));
    if (date) params.set('date', date);
    if (fromDate) params.set('fromDate', fromDate);
    if (toDate) params.set('toDate', toDate);
    if (refresh) params.set('refresh', 'true');

    const res = await fetchFromBackend(`/api/broker-analysis/${encodeURIComponent(sym)}?${params.toString()}`, 35000);
    const d = res?.data || res;
    const isSyntheticFallback = res?.source === 'trading-profile-fallback' || d?.source === 'trading-profile-fallback' || res?.source === 'empty_no_floorsheet_records';
    const isMaskedLive1D = Boolean(
      numDays === 1 && !date && (
        d?.isBrokerMaskedIntraday === true ||
        res?.source === 'live_intraday_quote_tape' ||
        d?.source === 'live_intraday_quote_tape' ||
        res?.source === 'live_intraday_masked_tape' ||
        d?.source === 'live_intraday_masked_tape' ||
        ((res?.source === 'live_intraday_floorsheet' || d?.source === 'live_intraday_floorsheet') && (Number(d?.totalVolume || 0) > 0 || d?.isLiveSession === true))
      )
    );
    if (!isSyntheticFallback && d && (isMaskedLive1D || d.brokers?.length > 0 || d.topBuyers?.length > 0 || d.buyers?.length > 0 || d.dailyFlow?.length > 0 || d.topHoldings?.length > 0 || d.allHoldings?.length > 0 || d.totalSharesHeldTillNow > 0)) {
      const backendBaDate = String(d.businessDate || d.toDate || d.date || '').slice(0, 10);
      await loadLocalSubfile();

      // Stale backend protection: If backend returns an older date than our local finalized subfiles (e.g. 2026-11-19 < 2026-11-24), reject stale payload
      // ONLY compare against localSubfileDate for 1D/5D (and never downgrade today's live masked intraday tape)! NEVER for numDays > 5 (30D/1M or ALL)!
      if (!isMaskedLive1D && numDays <= 5 && localSubfileDate && backendBaDate && backendBaDate < localSubfileDate && localSubfileBa && (localSubfileBa.brokers?.length > 0 || localSubfileBa.topBuyers?.length > 0 || localSubfileBa.topAccumulators?.length > 0)) {
        console.warn(`[liveData] Rejecting stale broker-analysis backend date (${backendBaDate}) in favor of newer local subfile date (${localSubfileDate}) for ${sym}`);
        setCachedRealBrokerAnalysis(sym, localSubfileBa, numDays, options);
        return localSubfileBa;
      }
      const normalizedBrokers = (d.brokers || d.allBrokers || []).map(normalizeBrokerItem).filter(Boolean);
      const normalizedBuyers = (d.topBuyers || d.buyers || d.topNetBuyers || []).map(normalizeBrokerItem).filter(Boolean);
      const normalizedSellers = (d.topSellers || d.sellers || d.topNetSellers || []).map(normalizeBrokerItem).filter(Boolean);
      const rawAllHoldings = (Array.isArray(d.allHoldings) && d.allHoldings.length > 0) ? d.allHoldings : (d.topHoldings || []);
      const normalizedAllHoldings = rawAllHoldings.map(normalizeBrokerItem).filter(Boolean);
      const normalizedHoldings = (d.topHoldings || d.allHoldings || []).map(normalizeBrokerItem).filter(Boolean);
      const normalizedNetBuyers = (d.topNetBuyers || normalizedHoldings).map(normalizeBrokerItem).filter(Boolean);
      const normalizedNetSellers = (d.topNetSellers || d.allDistributors || []).map(normalizeBrokerItem).filter(Boolean);

      const topAcc = d.topAccumulator ? normalizeBrokerItem(d.topAccumulator) : (normalizedNetBuyers[0] || null);
      const topDist = d.topDistributor ? normalizeBrokerItem(d.topDistributor) : (normalizedNetSellers[0] || null);
      const allHoldingsList = normalizedAllHoldings.length > 0 ? normalizedAllHoldings : normalizedHoldings;
      const calcTotalHeld = Number(d.totalSharesHeldTillNow) || allHoldingsList.reduce((sum, h) => sum + (h.holdQty || Math.max(0, h.signedHoldQty || 0) || 0), 0);

      const enriched = {
        ...d,
        symbol: sym,
        topAccumulator: topAcc,
        topDistributor: topDist,
        topBuyerBrokers: normalizedBuyers.length > 0 ? normalizedBuyers : (normalizedHoldings.length > 0 ? normalizedHoldings.slice(0, 15) : []),
        topSellerBrokers: normalizedSellers.length > 0 ? normalizedSellers : (normalizedNetSellers.length > 0 ? normalizedNetSellers.slice(0, 15) : []),
        brokers: normalizedBrokers.length > 0 ? normalizedBrokers : (normalizedBuyers.length > 0 ? normalizedBuyers : (allHoldingsList.length > 0 ? allHoldingsList : [])),
        allBrokers: normalizedBrokers.length > 0 ? normalizedBrokers : (normalizedBuyers.length > 0 ? normalizedBuyers : (allHoldingsList.length > 0 ? allHoldingsList : [])),
        topBuyers: normalizedBuyers.length > 0 ? normalizedBuyers : (normalizedHoldings.length > 0 ? normalizedHoldings.slice(0, 15) : []),
        topSellers: normalizedSellers.length > 0 ? normalizedSellers : (normalizedNetSellers.length > 0 ? normalizedNetSellers.slice(0, 15) : []),
        topHoldings: normalizedHoldings.length > 0 ? normalizedHoldings : allHoldingsList.slice(0, 15),
        allHoldings: allHoldingsList,
        topNetBuyers: normalizedNetBuyers,
        topNetSellers: normalizedNetSellers,
        topNetAccumulators: normalizedNetBuyers,
        topNetDistributors: normalizedNetSellers,
        totalSharesHeldTillNow: calcTotalHeld,
        topHoldingBroker: d.topHoldingBroker || (allHoldingsList[0] || null),
        concentrationPct: d.concentrationPct ?? d.bcr3BuyPct ?? 0,
        isBrokerMaskedIntraday: Boolean(d.isBrokerMaskedIntraday || isMaskedLive1D),
        source: res?.source || d?.source || 'broker-analysis',
        isReal: true
      };
      setCachedRealBrokerAnalysis(sym, enriched, numDays, options);
      return enriched;
    }
  } catch (_) {}

  // 0ms Offline Fallback: Synthesize authentic broker analysis from bundled historical subfiles
  // STRICT GUARD: Bundled subfiles ONLY hold 5 days. NEVER synthesize or cache a 5-day subfile for numDays > 5 (30D / ALL),
  // AND NEVER silently fall back to yesterday's bundled subfile during open NEPSE trading hours for live unpinned 1D!
  if (numDays <= 5 && !isAllTime && !(isLive && numDays === 1 && !date)) {
    try {
      const { getHistoricalSubfileBrokerAnalysis } = await getLocalLedger();
      const subfileBa = await getHistoricalSubfileBrokerAnalysis(sym, { days: numDays, date });
      if (subfileBa && (subfileBa.brokers?.length > 0 || subfileBa.topBuyers?.length > 0 || subfileBa.topAccumulators?.length > 0)) {
        setCachedRealBrokerAnalysis(sym, subfileBa, numDays, options);
        return subfileBa;
      }
    } catch (_) {}
  }

  // If cached real broker analysis exists matching the requested timeframe, return it
  if (cached && !(isLive && numDays === 1 && !date && cachedDateCheck && cachedDateCheck < todayKtm)) {
    const cachedDays = Number(cached.tradingDays || 1);
    if ((numDays === 1 && cachedDays === 1) || (numDays > 1 && cachedDays >= Math.min(numDays * 0.7, 20))) {
      return cached;
    }
  }

  // If backend broker aggregation timed out but we have real floorsheet records,
  // compute authentic broker analysis directly from genuine NEPSE floorsheet records (ONLY for 1D)!
  if (numDays === 1) {
    try {
      const fs = await fetchRealFloorsheet(sym, date || '', 1, 500, { refresh: isLive && !date });
    if (fs && fs.rows && fs.rows.length > 0) {
      const brokerMap = {};
      const dateMap = {};
      let totalTradedQty = 0;
      let totalTradedAmt = 0;

      fs.rows.forEach(r => {
        const rawB = String(r.buyerBroker || '').trim();
        const rawS = String(r.sellerBroker || '').trim();
        const b = (/^\d+$/.test(rawB) && Number(rawB) > 0) ? rawB : '';
        const s = (/^\d+$/.test(rawS) && Number(rawS) > 0) ? rawS : '';
        const q = Number(r.qty || 0);
        const amt = Number(r.amount || 0);
        const d = String(r.businessDate || (isLive && !date ? todayKtm : '')).slice(0, 10);
        const isSelf = b && s && b === s;

        if (b) {
          brokerMap[b] = brokerMap[b] || { broker: b, id: b, brokerId: b, name: r.buyerBrokerName || getBrokerName(b), buyQty: 0, sellQty: 0, matchedQty: 0, buyAmt: 0, sellAmt: 0, matchedAmt: 0, trades: 0 };
          brokerMap[b].buyQty += q;
          brokerMap[b].buyAmt += amt;
          brokerMap[b].trades += 1;
          if (isSelf) {
            brokerMap[b].matchedQty += q;
            brokerMap[b].matchedAmt += amt;
          }
        }
        if (s) {
          brokerMap[s] = brokerMap[s] || { broker: s, id: s, brokerId: s, name: r.sellerBrokerName || getBrokerName(s), buyQty: 0, sellQty: 0, matchedQty: 0, buyAmt: 0, sellAmt: 0, matchedAmt: 0, trades: 0 };
          brokerMap[s].sellQty += q;
          brokerMap[s].sellAmt += amt;
          if (!isSelf) brokerMap[s].trades += 1;
        }
        totalTradedQty += q;
        totalTradedAmt += amt;

        if (d) {
          dateMap[d] = dateMap[d] || { date: d, buyVol: 0, sellVol: 0, turnover: 0, totalTrades: 0 };
          dateMap[d].buyVol += q;
          dateMap[d].sellVol += q;
          dateMap[d].turnover += amt;
          dateMap[d].totalTrades += 1;
        }
      });

      const brokers = Object.values(brokerMap).map(x => ({
        ...x,
        netQty: x.buyQty - x.sellQty,
        signedHoldQty: x.buyQty - x.sellQty,
        netAmt: x.buyAmt - x.sellAmt,
        holdQty: Math.max(0, x.buyQty - x.sellQty),
        holdAmt: x.buyAmt - x.sellAmt,
        totalQty: x.buyQty + x.sellQty,
        avgBuyRate: x.buyQty > 0 ? +(x.buyAmt / x.buyQty).toFixed(2) : 0,
        avgSellRate: x.sellQty > 0 ? +(x.sellAmt / x.sellQty).toFixed(2) : 0,
      })).sort((a, b) => b.totalQty - a.totalQty);

      const topBuyers = [...brokers].filter(b => b.buyQty > 0).sort((a, b) => b.buyQty - a.buyQty).slice(0, 15);
      const topSellers = [...brokers].filter(b => b.sellQty > 0).sort((a, b) => b.sellQty - a.sellQty).slice(0, 15);
      const topHoldings = [...brokers].filter(b => b.netQty > 0).sort((a, b) => b.netQty - a.netQty).slice(0, 15);
      const topNetBuyers = topHoldings.slice(0, 10);
      const topNetSellers = [...brokers].filter(x => x.netQty < 0).sort((a, b) => a.netQty - b.netQty).slice(0, 10);

      const netBuyerQty = topNetBuyers.reduce((s, b) => s + b.netQty, 0);
      const netSellerQty = Math.abs(topNetSellers.reduce((s, b) => s + b.netQty, 0));
      const adRatio = totalTradedQty > 0 ? +((netBuyerQty - netSellerQty) / totalTradedQty).toFixed(4) : 0;
      const isAccumulation = adRatio >= 0.05;
      const isDistribution = adRatio <= -0.05;
      const adSignal = isAccumulation ? 'Accumulation' : isDistribution ? 'Distribution' : 'Neutral';
      const adStrength = `${Math.min(99.9, Math.abs(adRatio * 100)).toFixed(1)}%`;
      const dailyFlow = Object.values(dateMap).map(df => ({
        ...df,
        netFlow: Math.round(df.buyVol * adRatio)
      })).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      const isMaskedFromFs = brokers.length === 0 && totalTradedQty > 0;
      const computedVwap = totalTradedQty > 0 && totalTradedAmt > 0 ? +(totalTradedAmt / totalTradedQty).toFixed(2) : 0;

      const computedFromRealFloorsheet = {
        symbol: sym,
        date: fs.businessDate || dailyFlow[0]?.date || (isLive && !date ? todayKtm : ''),
        businessDate: fs.businessDate || dailyFlow[0]?.date || (isLive && !date ? todayKtm : ''),
        toDate: fs.businessDate || dailyFlow[0]?.date || (isLive && !date ? todayKtm : ''),
        availableDates: fs.availableDates || dailyFlow.map(d => d.date),
        brokers,
        topHoldings,
        topBuyers,
        topSellers,
        topNetBuyers,
        topNetSellers,
        dailyFlow,
        recentContracts: fs.rows.slice(0, 60),
        totalTrades: fs.totalElements || fs.rows.length,
        totalVolume: totalTradedQty,
        totalTurnover: totalTradedAmt,
        totalAmount: totalTradedAmt,
        vwap: computedVwap,
        marketVWAP: computedVwap,
        adSignal,
        adStrength,
        adRatio,
        isLiveSession: Boolean(isLive && !date),
        isBrokerMaskedIntraday: isMaskedFromFs,
        isReal: true,
        source: isMaskedFromFs ? 'live_intraday_floorsheet' : 'nepse_real_floorsheet_aggregation'
      };

      if (numDays === 1) {
        setCachedRealBrokerAnalysis(sym, computedFromRealFloorsheet, 1, options);
      }
      return computedFromRealFloorsheet;
    }
  } catch (_) {}
  }

  // If any previous cached broker analysis exists matching the requested timeframe, return it
  if (cached && !refresh && !(isLive && numDays === 1 && !date && cachedDateCheck && cachedDateCheck < todayKtm)) {
    const cachedDays = Number(cached.tradingDays || 1);
    if ((numDays === 1 && cachedDays === 1) || (numDays <= 5 && cachedDays >= Math.min(numDays, 3)) || (numDays > 5 && cachedDays >= 20)) {
      return cached;
    }
  }

  // Tier 4: Check or fetch market-wide summary map (never substitute yesterday's EOD map for live open-hours 1D)
  if (!(isLive && numDays === 1 && !date)) {
    try {
      const marketMap = await fetchMarketWideBrokerSummaryMap(numDays, date ? { date } : {});
      if (marketMap && marketMap[sym]) {
        const item = marketMap[sym];
        setCachedRealBrokerAnalysis(sym, item, numDays, options);
        return item;
      }
    } catch (_) {}
  }

  return null;
}

export async function fetchMarketDepth(symbol, date) {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym) return null;

  try {
    const mktOpen = isNepseLiveWindowNow();
    const todayKtm = getKathmanduDateIso();
    const effectiveDate = mktOpen && (!date || date !== todayKtm) ? '' : date;
    const qDate = effectiveDate ? `?date=${encodeURIComponent(effectiveDate)}` : "";
    const res = await fetchFromBackend(`/api/nepse/market-depth/${encodeURIComponent(sym)}${qDate}`, 35000) || await fetchFromBackend(`/api/market-depth/${encodeURIComponent(sym)}${qDate}`, 35000);
    if (res && res.success && res.data) {
      const bids = Array.isArray(res.data.bids) ? res.data.bids : [];
      const asks = Array.isArray(res.data.asks) ? res.data.asks : [];
      return {
        symbol: sym,
        ltp: res.data.ltp,
        openPrice: res.data.openPrice,
        highPrice: res.data.highPrice,
        lowPrice: res.data.lowPrice,
        previousClose: res.data.previousClose,
        volume: res.data.volume,
        bids,
        asks,
        totalBidQty: res.data.totalBidQty || bids.reduce((s, b) => s + (b.quantity || b.qty || 0), 0),
        totalAskQty: res.data.totalAskQty || asks.reduce((s, a) => s + (a.quantity || a.qty || 0), 0),
        obir: res.data.obir || 0,
        spread: res.data.spread || (asks[0]?.price && bids[0]?.price ? Number(Math.max(0, asks[0].price - bids[0].price).toFixed(2)) : 0),
        spreadPct: res.data.spreadPct || 0,
        isOffMarket: Boolean(res.data.isOffMarket),
        isSynthetic: Boolean(res.data.isSynthetic || res.data.source === 'floorsheet_vap_depth'),
        sessionLabel: res.data.sessionLabel || (res.data.isOffMarket ? 'Closing Session Snapshot (3:00 PM NPT)' : 'Live NOTS Order Book'),
        demandStatus: res.data.demandStatus || ((bids.length > 0 || asks.length > 0) ? 'Balanced Flow' : 'No Active Live Orders'),
        source: res.data.source || 'live',
        fetchedAt: res.data.fetchedAt || new Date().toISOString(),
        date: res.data.date || (res.data.fetchedAt ? res.data.fetchedAt.slice(0, 10) : null),
        isFallback: false
      };
    }
  } catch (_) {}

  // Fallback: Do NOT synthesize fake stepped geometric bids/asks off-market (BUG-007)
  const mktOpenFallback = isNepseLiveWindowNow();
  try {
    const cachedStocks = typeof getCachedStocks === 'function' ? getCachedStocks() : [];
    const stock = cachedStocks.find(s => String(s.symbol || '').toUpperCase() === sym) || (Array.isArray(MEM_STOCKS) ? MEM_STOCKS.find(s => String(s.symbol || '').toUpperCase() === sym) : null);
    const ltp = Number(stock?.ltp || stock?.close || stock?.lastTradedPrice || 0);
    const prevClose = Number(stock?.prevClose || stock?.previousClose || ltp);
    const vol = Number(stock?.volume || stock?.totalTradedQuantity || 0);

    return {
      symbol: sym,
      ltp,
      openPrice: stock?.open || stock?.openPrice || ltp,
      highPrice: stock?.high || stock?.highPrice || ltp,
      lowPrice: stock?.low || stock?.lowPrice || ltp,
      previousClose: prevClose,
      volume: vol,
      bids: [],
      asks: [],
      totalBidQty: 0,
      totalAskQty: 0,
      obir: 0,
      spread: 0,
      spreadPct: 0,
      isOffMarket: !mktOpenFallback,
      isSynthetic: false,
      isUnavailable: true,
      sessionLabel: mktOpenFallback ? 'Live Order Book Feed Temporarily Unavailable' : 'Order Book Unavailable Outside Live Trading Hours',
      demandStatus: mktOpenFallback ? 'Live Depth Reconnecting...' : 'No Active Live Orders (Market Closed)',
      source: mktOpenFallback ? 'live_depth_unavailable' : 'unavailable_off_market',
      fetchedAt: new Date().toISOString(),
      date: null,
      isFallback: true
    };
  } catch (_) {
    return {
      symbol: sym,
      bids: [],
      asks: [],
      totalBidQty: 0,
      totalAskQty: 0,
      obir: 0,
      isOffMarket: !mktOpenFallback,
      isSynthetic: false,
      isUnavailable: true,
      sessionLabel: mktOpenFallback ? 'Live Order Book Feed Temporarily Unavailable' : 'Order Book Unavailable Outside Live Trading Hours',
      demandStatus: mktOpenFallback ? 'Live Depth Reconnecting...' : 'No Active Live Orders (Market Closed)',
      source: mktOpenFallback ? 'live_depth_unavailable' : 'unavailable_off_market',
      fetchedAt: new Date().toISOString(),
      date: null,
      isFallback: true
    };
  }
}

export async function fetchVerifiedDailyPrimePick(forceRefresh = false) {
  try {
    const qs = forceRefresh ? '?force=true' : '';
    const res = await fetchFromBackend(`/api/prime-pick/daily-verified${qs}`, 18000);
    if (res && res.success && res.data) {
      return res;
    }
  } catch (_) {}
  return null;
}

// Warm the cache on import
if (typeof window !== 'undefined') {
  try { ensureSnapshot(); } catch { /* ignore */ }
}

// getProxyBase — re-exported from dedicated decoupled proxyBase utility
export { getProxyBase } from './proxyBase.js';

// Additional compat aliases for components using old names
export async function fetchRealPriceHistory(symbol, days) { return fetchPriceHistory(symbol, days || 365); }
export async function fetchDividendHistory(symbol) {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym) return { symbol: '', dividends: [], data: [], totalEntries: 0 };

  const verified = VERIFIED_DIVIDEND_DATABASE[sym] || null;

  try {
    const res = await fetchFromBackend(`/api/dividend-history/${encodeURIComponent(sym)}`, 8000);
    if (res && res.success && res.data) {
      const payload = res.data;
      const rawDivs = Array.isArray(payload.dividends) ? payload.dividends : (Array.isArray(payload) ? payload : []);
      const validDivs = rawDivs.filter(d => 
        d && (d.cashDividend > 0 || d.bonusShare > 0 || d.rightShare > 0) &&
        !String(d.fiscalYear || '').includes('2026/09')
      );

      if (validDivs.length > 0) {
        let merged = validDivs;
        if (verified && verified.length > validDivs.length) {
          const liveFys = new Set(validDivs.map(d => d.fiscalYear));
          merged = [
            ...validDivs,
            ...verified.filter(d => !liveFys.has(d.fiscalYear))
          ].sort((a, b) => b.fiscalYear.localeCompare(a.fiscalYear));
        }
        return {
          symbol: sym,
          dividends: merged,
          data: merged,
          totalEntries: merged.length,
          source: res.source || res.data?.source || 'proxy'
        };
      }
    }
  } catch (err) {
    console.warn(`[fetchDividendHistory] Proxy fetch failed for ${sym}:`, err.message);
  }

  // Official verified dividend database for NEPSE equities
  if (verified && verified.length > 0) {
    return {
      symbol: sym,
      dividends: verified,
      data: verified,
      totalEntries: verified.length,
      source: 'official-records'
    };
  }

  return { symbol: sym, dividends: [], data: [], totalEntries: 0, source: 'empty' };
}
export async function fetchCompareStocks(symbols, maybeSym2) {
  ensureSnapshot();
  const list = Array.isArray(symbols)
    ? symbols
    : [symbols, maybeSym2].filter(Boolean);
  if (!list.length) return { data: MEM_STOCKS ? MEM_STOCKS.slice(0, 10) : [] };
  const syms = list.map(s => String(s).toUpperCase().trim());

  const enrichStock = async (sym) => {
    let base = (MEM_STOCKS && Array.isArray(MEM_STOCKS))
      ? MEM_STOCKS.find(s => String(s.symbol).toUpperCase() === sym)
      : null;
    if (!base) base = { symbol: sym };
    try {
      const fund = await fetchStockFundamentals(sym);
      if (fund) {
        base = { ...base, ...fund };
      }
    } catch (_) {}
    return base;
  };

  const results = await Promise.all(syms.map(enrichStock));
  return {
    data: results,
    stock1: results[0] || null,
    stock2: results[1] || null
  };
}

// Additional exports for AiAnalyst and other components
export async function fetchLiveStockQuote(symbol) {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym) return null;
  try {
    const res = await fetchFromBackend(`/api/securities/${encodeURIComponent(sym)}/price`, 3500);
    if (res && res.success && res.data) {
      const d = res.data;
      const tradesVal = Number(d.totalTrades ?? d.totalTransactions ?? d.trades ?? 0);
      const ltpVal = Number(d.lastTradedPrice || d.closePrice || d.ltp || 0);
      const prevCloseVal = Number(d.previousClose || d.prevClose || 0);
      const reconciled = reconcileDisplayQuote({
        ltp: ltpVal,
        prevClose: prevCloseVal,
        change: Number(d.pointChange ?? d.change ?? 0),
        pChange: Number(d.percentageChange ?? d.pChange ?? 0),
        businessDate: d.businessDate || formatNptDateIso(new Date()),
        activeSessionDate: formatNptDateIso(new Date()),
        isMarketOpen: isMarketOpen(),
      });
      const quote = {
        symbol: sym,
        ltp: reconciled.ltp,
        closePrice: reconciled.ltp,
        pChange: reconciled.pChange,
        percentageChange: reconciled.pChange,
        change: reconciled.change,
        pointChange: reconciled.change,
        open: Number(d.openPrice || d.open || 0),
        high: Number(d.highPrice || d.high || 0),
        low: Number(d.lowPrice || d.low || 0),
        prevClose: reconciled.prevClose,
        previousClose: reconciled.prevClose,
        volume: Number(d.totalTradedQuantity || d.volume || 0),
        turnover: Number(d.totalTradedValue || d.turnover || 0),
        ...(tradesVal > 0 ? { trades: tradesVal, totalTrades: tradesVal, totalTransactions: tradesVal } : {}),
        businessDate: d.businessDate || formatNptDateIso(new Date()),
        isStaleSession: reconciled.isStaleSession,
        source: res.source || 'live',
        lastUpdatedMs: Date.now(),
        lastUpdated: new Date().toISOString()
      };

      const isHistoricalFallback = String(res.source || '').startsWith('HISTORICAL');
      if (MEM_STOCKS && quote.ltp > 0 && !(isMarketOpen() && isHistoricalFallback)) {
        const idx = MEM_STOCKS.findIndex(x => x && x.symbol === sym);
        if (idx >= 0) {
          MEM_STOCKS[idx] = {
            ...MEM_STOCKS[idx],
            ...quote,
            close: quote.ltp
          };
        }
      }

      return quote;
    }
  } catch (_) {}
  return null;
}

export async function fetchTodayPrice(symbol) {
  ensureSnapshot();
  const sym = String(symbol || '').toUpperCase().trim();
  let s = MEM_STOCKS ? MEM_STOCKS.find(x => x.symbol === sym) : null;
  if (!s || !s.ltp) {
    try {
      const res = await fetchFromBackend(`/api/market-summary`, 3000) 
               || await fetchFromBackend(`/api/today-prices`, 3000);
      const arr = res?.data || res?.stocks || [];
      const found = arr.find(x => String(x.symbol || x.scrip || x.companySymbol).toUpperCase() === sym);
      if (found) {
        s = {
          symbol: sym,
          ltp: Number(found.lastTradedPrice || found.ltp || found.closePrice || found.latestPrice || 0),
          closePrice: Number(found.lastTradedPrice || found.ltp || found.closePrice || found.latestPrice || 0),
          pChange: Number(found.percentageChange || found.pChange || 0),
          open: Number(found.openPrice || found.open || 0),
          high: Number(found.highPrice || found.high || 0),
          low: Number(found.lowPrice || found.low || 0),
          volume: Number(found.totalTradedQuantity || found.volume || 0),
          previousClose: Number(found.previousClose || found.prevClose || 0),
          name: found.name || found.companyName || sym,
          companyName: found.companyName || found.name || sym,
          sector: found.sector || 'Others'
        };
      }
    } catch (_) {}
  }
  return { data: s || null };
}
export async function fetchTechnicalAnalysis(symbol) {
  ensureSnapshot();
  const sym = String(symbol || '').toUpperCase();
  const s = MEM_STOCKS ? MEM_STOCKS.find(x => x.symbol === sym) : null;
  if (!s) return { data: null };
  return {
    data: {
      symbol: s.symbol,
      indicators: {
        rsi: s.rsi, macd: s.macd, ema20: s.ema20, ema50: s.ema50, sma20: s.sma20, sma50: s.sma50,
        bollinger: s.bollinger, volumeZScore: s.volumeZScore, volumeSurgeRatio: s.volumeSurgeRatio,
        dpi: s.dpi, stealthAccumulation: s.stealthAccumulation, technicalScore: s.technicalScore,
      },
      signals: {
        trend: s.pChange > 0 ? 'Bullish' : 'Bearish',
        rsiSignal: s.rsi < 30 ? 'Oversold' : s.rsi > 70 ? 'Overbought' : 'Neutral',
        macdSignal: s.macd?.histogram > 0 ? 'Bullish' : 'Bearish',
        overallRating: s.technicalRating,
        pattern: s.candlestickPattern,
        isBreakout: s.isBreakout, isVolumeShocker: s.isVolumeShocker,
      },
    },
  };
}
export async function fetchCompanyFinancials(symbol) {
  return fetchStockFundamentals(symbol);
}

// fetchMarketStatus — returns authentic real-time market open/close status using nepseCalendar
// Autonomously detects and enforces Emergency Market Halt or Live NOTS Session Active
export async function fetchMarketStatus() {
  // 1. Direct query to Proxy NOTS API to detect live exchange sessions (even on Friday / holidays)
  try {
    const res = await fetchFromBackend('/api/market/status', 3500);
    const isLiveOpen = Boolean(res?.data?.isOpen || res?.isOpen);
    if (isLiveOpen) {
      setLiveMarketOverride({ isOpen: true, status: 'OPEN' });
    } else if (res?.data && res.data.isOpen === false) {
      clearLiveMarketOverride();
    }
  } catch (_) {}

  let status = getDetailedMarketStatus();

  // If clock says market is open, verify whether live data or news indicates a sudden halt
  if (status.isOpen && !status.isEmergencyHalt) {
    const nptMins = status.nptTotalMinutes;
    // Check after 11:15 AM (allow 15 mins opening delay)
    if (nptMins >= 11 * 60 + 15 && nptMins < 15 * 60) {
      const isZeroTurnover = (Number(MEM_SUMMARY?.totalTurnover || 0) === 0);
      const isZeroTransactions = (Number(MEM_SUMMARY?.totalTransactions || 0) === 0);

      if (isZeroTurnover && isZeroTransactions) {
        try {
          const { detectMarketHaltFromNews } = await import('../services/merolaganiNewsService.js');
          const halt = await detectMarketHaltFromNews();
          if (halt && (halt.isHalted || halt.isEmergencyHalt)) {
            status = getDetailedMarketStatus();
          }
        } catch (_) {}
      }
    }
  }

  return status;
}


/**
 * Fast Tier-1 Precomputed Radar Endpoint
 * Returns all stocks' Wyckoff phase classifications & metrics for 1D, 5D, 15D, or 30D in < 5ms
 */
export async function fetchPrecomputedRadar(days = 1) {
  const numDays = Math.max(1, parseInt(days || 1, 10) || 1);
  try {
    const res = await fetchFromBackend(`/api/radar?days=${numDays}`, 6000);
    if (res?.success && Array.isArray(res.stocks)) {
      return res;
    }
  } catch (err) {
    console.warn('[liveData] fetchPrecomputedRadar error:', err.message);
  }
  return null;
}

/**
 * Fast Tier-1 Precomputed Single Stock Deep Diagnostic Endpoint
 * Returns deep diagnostic, Top 5 Net Buyers/Sellers, and Safe Buy Zone in < 5ms
 */
export async function fetchPrecomputedDiagnostic(symbol, days = 1, options = {}) {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym) return null;
  const numDays = Math.max(1, parseInt(days || 1, 10) || 1);
  const dateParam = options?.date ? `&date=${encodeURIComponent(options.date)}` : '';
  try {
    const res = await fetchFromBackend(`/api/diagnostics/${encodeURIComponent(sym)}?days=${numDays}${dateParam}`, 6000);
    if (res?.success && res.data) {
      return {
        ...res.data,
        loadedTradingDays: res.loadedTradingDays,
        isBackfilling: res.isBackfilling,
        targetTradingDays: res.targetTradingDays
      };
    }
  } catch (err) {
    console.warn('[liveData] fetchPrecomputedDiagnostic error:', err.message);
  }
  return null;
}

/**
 * Fast Tier-1 Broker Slow Accumulation & Dumping Tracker
 * Queries /api/radar/broker-tracker with full multi-filter parameters
 */
export async function fetchBrokerTracker(params = {}) {
  const days = params.days || 30;
  const mode = params.mode || 'ACCUMULATING';
  const brokerId = params.brokerId || 'ALL';
  const sector = params.sector || 'ALL';
  const sortBy = params.sortBy || 'netInflow';
  const syndicateOnly = params.syndicateOnly ? 'true' : 'false';
  const limit = params.limit || 10;
  const search = params.search ? String(params.search).trim() : '';
  const date = params.date ? String(params.date).trim() : '';

  const queryObj = {
    days: String(days),
    mode,
    brokerId,
    sector,
    sortBy,
    syndicateOnly,
    limit: String(limit)
  };
  if (search) queryObj.search = search;
  if (date) queryObj.date = date;

  const q = new URLSearchParams(queryObj).toString();

  try {
    let res = await fetchFromBackend(`/api/radar/broker-tracker?${q}`, 30000);
    if (!res) {
      res = await fetchFromBackend(`/api/radar/broker-tracker?${q}`, 15000);
    }
    if (res?.success && Array.isArray(res.topStocks)) {
      return res;
    }
  } catch (err) {
    console.warn('[liveData] fetchBrokerTracker error:', err.message);
  }
  return null;
}

/**
 * Fast Tier-1 Portfolio & Watchlist 30-Day Broker Shield Evaluator
 * Queries POST /api/radar/portfolio-shield with items array and days
 */
export async function fetchPortfolioShield(items = [], days = 30) {
  const base = getProxyBase();
  const validDays = Number(days) || 30;
  const payload = { items, days: validDays };

  const tryPost = async (baseUrl) => {
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch(`${baseUrl}/api/radar/portfolio-shield`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal
      });
      clearTimeout(tid);
      if (res.ok) {
        const data = await res.json();
        if (data && data.success) return data;
      }
    } catch (_) {
      clearTimeout(tid);
    }
    return null;
  };

  // 1. Try local/configured proxy
  let res = await tryPost(base);
  if (res) return res;

  // 2. Fallback to production Render (skip on local browser to avoid CORS)
  if (!isLocalBrowserEnv() && base !== 'https://drabyashree-nepse-hub.onrender.com') {
    res = await tryPost('https://drabyashree-nepse-hub.onrender.com');
    if (res) return res;
  }

  // 3. Fallback GET with query params
  const symbols = items.map(i => (typeof i === 'string' ? i : i?.symbol)).filter(Boolean).join(',');
  if (symbols) {
    return await fetchFromBackend(`/api/radar/portfolio-shield?symbols=${encodeURIComponent(symbols)}&days=${validDays}`, 8000);
  }
  return null;
}

/**
 * Fast Tier-1 Early Ignition & Manipulation Scanner
 * Queries GET /api/radar/early-ignition with filters
 */
export async function fetchEarlyIgnition(params = {}) {
  const stage = params.stage || 'ALL';
  const minRvol = params.minRvol !== undefined ? params.minRvol : 1.2;
  const maxOperatorMargin = params.maxOperatorMargin !== undefined ? params.maxOperatorMargin : 8.0;
  const sector = params.sector || 'ALL';
  const limit = params.limit || 15;
  const date = params.date ? String(params.date).trim() : '';

  const queryObj = {
    stage,
    minRvol: String(minRvol),
    maxOperatorMargin: String(maxOperatorMargin),
    sector,
    limit: String(limit)
  };
  if (date) queryObj.date = date;

  const q = new URLSearchParams(queryObj).toString();

  try {
    const res = await fetchFromBackend(`/api/radar/early-ignition?${q}`, 20000);
    if (res?.success && Array.isArray(res.stocks)) {
      return res;
    }
  } catch (err) {
    console.warn('[liveData] fetchEarlyIgnition error:', err.message);
  }
  return null;
}

// ── Real-Time Server-Sent Events (SSE) Live Feed Subscriber ──
export function subscribeToFloorsheetStream(symbol = '', onContracts = null, onError = null) {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
    return () => {};
  }
  const base = getProxyBase();
  const sym = String(symbol || '').toUpperCase().trim();
  const url = `${base.replace(/\/$/, '')}/api/floorsheet/stream${sym ? `?symbol=${encodeURIComponent(sym)}` : ''}`;
  let es = null;
  try {
    es = new EventSource(url);
    es.addEventListener('contracts', (event) => {
      try {
        const parsed = JSON.parse(event.data);
        const rows = parsed.contracts || parsed.rows || (Array.isArray(parsed) ? parsed : []);
        if (Array.isArray(rows) && rows.length > 0 && typeof onContracts === 'function') {
          onContracts(rows);
        }
      } catch (err) {
        if (typeof onError === 'function') onError(err);
      }
    });
    es.onerror = (err) => {
      if (typeof onError === 'function') onError(err);
    };
  } catch (err) {
    if (typeof onError === 'function') onError(err);
  }
  return () => {
    if (es) {
      es.close();
      es = null;
    }
  };
}

// ── C2+C3: Re-export from priceAdjustment.js so components only need one import ──
export { aggregateToWeeklyCandles, classifyLiquidity, adjustPricesForCorporateActions };

