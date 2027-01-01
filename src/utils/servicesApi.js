import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { idbGet, idbSet, idbDel, idbClear } from './indexedDb.js';
import { bsToAd } from './bikramSambat.js';
import { fetchMerolaganiNews } from '../services/merolaganiNewsService.js';
import { sortNewsByNepseImpact, deduplicateNews, sortNews } from './newsImpactScorer.js';
import { getProxyBase } from './proxyBase.js';
import { formatNptDateIso, isMarketOpen, getAppNow, latestTradingSession, getNptMinutesOfDay, isNepseTradingDay } from './nepseCalendar.js';
import { getExpectedSessionDate, extractPayloadDate, isSessionPayloadFresh } from './sessionFreshness.js';
import { getCachedIndices, getCachedMarketSummary } from './liveData.js';
import { getDeviceLicenseId } from './licenseEngine.js';

const getProxy = () => getProxyBase();

const PROXY = getProxy();

// Simple in-memory TTL cache backed by IndexedDB
const _cache = new Map();
const _getCache = (key) => { const item = _cache.get(key); if (item && item.expiresAt > Date.now()) return item.data; _cache.delete(key); return null; };
const _setCache = (key, data, ttlMs = 60000) => { _cache.set(key, { data, expiresAt: Date.now() + ttlMs }); };

const _proxyFetch = async (path, options = {}, ttlMs = 60000, forceRefresh = false) => {
  const expectedSession = getExpectedSessionDate();
  const isVolatileMarketRoute = /broker|floorsheet|today-prices|market-summary|indices|intraday-graph|price-history|stock-detail|smart-money/i.test(path);
  const isProSignalRoute = /\/api\/signals\/|\/api\/radar\/dual-tier|\/api\/swing\/dual-tier|\/api\/pro\/|\/api\/floorsheet\/(bulk-transactions|unusual-trades|zero-sum-audit)|\/api\/broker\/favourites\/|\/api\/market\/(players-choices|rs-ratings|divergences|fresh-signals|dividend-kings|lockin-calendar|circuit-setup|traders-zone-metrics|alpha-sniper|alpha-scan)/i.test(path);
  const deviceIdHeader = isProSignalRoute ? { 'x-device-id': getDeviceLicenseId() } : {};
  const rawKeyPath = options.cacheKey || path.replace(/([?&])refresh=true(&|$)/, (_, p1, p2) => (p2 ? p1 : '')).replace(/[?&]$/, '');
  const sessionSuffix = isVolatileMarketRoute && !rawKeyPath.includes('date=') ? `@${expectedSession}` : '';
  const tierSuffix = isProSignalRoute ? `#${deviceIdHeader['x-device-id']}` : '';
  const cacheKey = (options.rawEnvelope ? 'env:' : '') + rawKeyPath + sessionSuffix + tierSuffix + (options.body ? JSON.stringify(options.body) : '');
  const isIntradayOrLive = path.includes('intraday-graph') || path.includes('market-indices') || path.includes('/indices') || isMarketOpen();
  
  if (forceRefresh) {
    _cache.delete(cacheKey);
    idbDel(cacheKey).catch(() => {});
  } else {
    // 1. Fast in-memory cache check
    const cached = _getCache(cacheKey);
    if (cached !== null) return cached;

    // 2. Fast IndexedDB persistent cache check (only for non-intraday or when session is fresh)
    if (!isIntradayOrLive) {
      try {
        const idbCached = await idbGet(cacheKey, false);
        if (idbCached !== null) {
          const idbDate = extractPayloadDate(idbCached);
          if (isVolatileMarketRoute && idbDate && expectedSession && idbDate < expectedSession) {
            idbDel(cacheKey).catch(() => {});
          } else if (path.includes('broker-heatmap')) {
            const isAbBug = Array.isArray(idbCached?.topScrips) &&
              idbCached.topScrips.length > 5 &&
              idbCached.topScrips.every((s) => s.startsWith('A') || s.startsWith('B'));
            const lacksTopAcc = Array.isArray(idbCached?.matrix) &&
              idbCached.matrix.some((m) => m?.broker === '58' && !m?.topAccumulation);
            const isEmpty = !idbCached?.matrix?.length || !idbCached?.topScrips?.length;
            if (isAbBug || lacksTopAcc || isEmpty) {
              // Stale/buggy alphabetical or empty cache — force delete from IndexedDB and refetch fresh authentic data
              idbDel(cacheKey).catch(() => {});
            } else {
              _setCache(cacheKey, idbCached, ttlMs);
              return idbCached;
            }
          } else {
            _setCache(cacheKey, idbCached, ttlMs);
            return idbCached;
          }
        }
      } catch (_) {}
    }
  }

  // Dynamic persistent TTL: intraday/live data expires in 30s max; news/reports respect ttlMs up to 24h
  const idbTtl = isIntradayOrLive
    ? Math.min(ttlMs, 30 * 1000)
    : Math.min(ttlMs, 24 * 3600 * 1000);

  const primary = getProxy();
  const isNativePlatform = typeof Capacitor !== 'undefined' && typeof Capacitor.isNativePlatform === 'function' && Capacitor.isNativePlatform();
  const isLocal = !isNativePlatform && typeof window !== 'undefined' && (
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1' ||
    window.location.hostname === '0.0.0.0' ||
    window.location.protocol === 'file:' ||
    primary.includes('localhost') ||
    primary.includes('127.0.0.1')
  );
  const bases = [primary];
  if (!isLocal && primary !== 'https://drabyashree-nepse-hub.onrender.com') {
    bases.push('https://drabyashree-nepse-hub.onrender.com');
  }

  for (const base of bases) {
    try {
      const url = base + path;
      const isNative = typeof Capacitor !== 'undefined' && typeof Capacitor.isNativePlatform === 'function' && Capacitor.isNativePlatform();

      const isBrokerOrHeatmap = path.includes('/api/broker-analysis') || path.includes('/api/smart-money/broker-heatmap') || path.includes('/api/market/broker-summary') || path.includes('/api/smart-money/broker-desk') || path.includes('broker-holdings');
      const effectiveTimeout = options.timeout || (isBrokerOrHeatmap ? 20000 : 10000);

      if (isNative && typeof CapacitorHttp !== 'undefined' && CapacitorHttp && typeof CapacitorHttp.request === 'function') {
        const res = await CapacitorHttp.request({
          url,
          method: options.body ? 'POST' : 'GET',
          headers: {
            'Content-Type': 'application/json',
            ...deviceIdHeader,
            ...(forceRefresh ? { 'Cache-Control': 'no-cache', 'Pragma': 'no-cache' } : {}),
            ...(options.headers || {})
          },
          data: options.body || undefined,
          connectTimeout: effectiveTimeout,
          readTimeout: effectiveTimeout
        });
        if (res && res.status >= 200 && res.status < 300) {
          const raw = res.data;
          let json = null;
          if (typeof raw === 'string') {
            if (raw.trim().startsWith('<')) continue;
            try { json = JSON.parse(raw); } catch { continue; }
          } else {
            json = raw;
          }
          if (json) {
            if (options.rawEnvelope) {
              if (json.success !== false || json.gated === true) {
                _setCache(cacheKey, json, ttlMs);
                idbSet(cacheKey, json, idbTtl).catch(() => {});
                return json;
              }
            } else if (json.success !== false) {
              const data = json.data ?? json.results ?? json;
              _setCache(cacheKey, data, ttlMs);
              idbSet(cacheKey, data, idbTtl).catch(() => {});
              return data;
            }
          }
        }
        continue;
      }

      const method = options.body ? 'POST' : 'GET';
      const resp = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...deviceIdHeader,
          ...(forceRefresh ? { 'Cache-Control': 'no-cache', 'Pragma': 'no-cache' } : {}),
          ...options.headers
        },
        body: options.body ? (typeof options.body === 'string' ? options.body : JSON.stringify(options.body)) : undefined,
        signal: AbortSignal.timeout(effectiveTimeout),
      });
      if (!resp.ok) continue;
      const ct = resp.headers.get('content-type') || '';
      if (ct.includes('text/html')) continue; // Reject HTML response (e.g. SPA fallback)

      const txt = await resp.text();
      if (txt.trim().startsWith('<')) continue;
      const json = JSON.parse(txt);
      if (json) {
        if (options.rawEnvelope) {
          if (json.success !== false || json.gated === true) {
            _setCache(cacheKey, json, ttlMs);
            idbSet(cacheKey, json, idbTtl).catch(() => {});
            return json;
          }
        } else if (json.success !== false) {
          const data = json.data ?? json.results ?? json;
          _setCache(cacheKey, data, ttlMs);
          idbSet(cacheKey, data, idbTtl).catch(() => {});
          return data;
        }
      }
    } catch (_) {
      // Continue to next base proxy
    }
  }

  // Offline resilience: provide cached data from IndexedDB if all bases failed (only if session-fresh or non-volatile)
  try {
    const stale = await idbGet(cacheKey, true);
    if (stale !== null) {
      const staleDate = extractPayloadDate(stale);
      if (!isVolatileMarketRoute || !staleDate || !expectedSession || staleDate >= expectedSession) {
        return stale;
      }
    }
  } catch (_) {}
  return null;
};

export const fetchLiveStocks = () => _proxyFetch('/api/market-summary', {}, 15000);
export const fetchFullIndex = () => _proxyFetch('/api/nepse/full-index', {}, 30000);
export const fetchMarketIndices = () => _proxyFetch('/api/market-indices', {}, 30000);
export const fetchTodayPrices = () => _proxyFetch('/api/today-prices', {}, 30000);

export const fetchFloorsheet = (symbol, page, size, date, days, fromDate, toDate, options = {}) => {
  const p = page || 1, s = size || 25;
  const params = new URLSearchParams();
  params.set('page', String(p));
  params.set('size', String(s));
  if (date) params.set('date', String(date));
  if (days && Number(days) > 1) params.set('days', String(days));
  if (fromDate) params.set('fromDate', String(fromDate));
  if (toDate) params.set('toDate', String(toDate));
  if (options && typeof options === 'object') {
    if (options.buyer) params.set('buyer', String(options.buyer));
    if (options.seller) params.set('seller', String(options.seller));
    if (options.broker) params.set('broker', String(options.broker));
    if (options.minQty) params.set('minQty', String(options.minQty));
    if (options.minAmount) params.set('minAmount', String(options.minAmount));
    if (options.selfMatchedOnly) params.set('selfMatchedOnly', 'true');
    if (options.refresh) params.set('refresh', 'true');
  }
  const path = symbol ? `/api/floorsheet/${encodeURIComponent(symbol)}?${params.toString()}` : `/api/floorsheet?${params.toString()}`;
  return _proxyFetch(path, {}, 300000, Boolean(options?.refresh));
};

export const fetchPriceHistory = async (symbol, length) => {
  const sym = String(symbol || '').toUpperCase().trim();
  try {
    const res = await _proxyFetch('/api/price-history/' + sym + '?length=' + (length || 365), {}, 7200000);
    const data = Array.isArray(res) ? res : (Array.isArray(res?.data) ? res.data : []);
    if (data && data.length > 0) return data;
  } catch (_) {}

  // Direct MeroLagani company graph fallback for individual equities
  if (sym && sym !== 'NEPSE') {
    try {
      const mlUrl = `https://merolagani.com/handlers/webrequesthandler.ashx?type=get_company_graph&symbol=${encodeURIComponent(sym)}`;
      const resp = await fetch(mlUrl, { headers: { 'Accept': 'application/json' }, signal: AbortSignal.timeout(8000) });
      if (resp.ok) {
        const j = await resp.json();
        if (j && Array.isArray(j.quotes) && j.quotes.length > 0) {
          return j.quotes.map(q => {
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
              rsi: Number(q.rsi || 0)
            };
          });
        }
      }
    } catch (_) {}
  }
  return [];
};

export const fetchNepseIntradayGraph = async (symbol, forceRefresh = false) => {
  const sym = (!symbol || symbol === 'NEPSE Index' || symbol === 'nepse' || symbol === 'NEPSE')
    ? 'NEPSE'
    : String(symbol).toUpperCase().trim();

  const appNow = getAppNow();
  const todayDate = formatNptDateIso(appNow);
  const marketOpenNow = isMarketOpen(appNow);
  const nptMins = getNptMinutesOfDay(appNow);
  const isTradingToday = isNepseTradingDay(appNow);
  const hasTradedToday = isTradingToday && (marketOpenNow || nptMins >= 15 * 60);

  // Authoritative NEPSE close / live index value
  const cachedIndices = typeof getCachedIndices === 'function' ? getCachedIndices() : null;
  const cachedSummary = typeof getCachedMarketSummary === 'function' ? getCachedMarketSummary() : null;
  const officialCloseVal = Number(cachedIndices?.nepse?.value || cachedSummary?.nepseIndex || 0);
  const cachedSessionDate = String(cachedIndices?.asOfDate || cachedIndices?.nepse?.date || '').slice(0, 10);

  // Determine expectedSessionDate: today's Kathmandu date if NEPSE is open or traded today, otherwise latest completed trading date
  const expectedSessionDate = hasTradedToday
    ? todayDate
    : (cachedSessionDate || latestTradingSession(appNow, true));

  const validateNepseTicks = (ticks) => {
    if (!Array.isArray(ticks) || ticks.length <= 1) return false;
    const sample = ticks[0];
    const sampleTs = sample?.timestamp;
    const sampleDate = sampleTs
      ? formatNptDateIso(new Date(sampleTs > 1e11 ? sampleTs : sampleTs * 1000))
      : (sample?.date ? String(sample.date).slice(0, 10) : null);

    // 1. Session Date Check: Reject if tick date does not match expectedSessionDate (both live and off-market)
    if (sampleDate && sampleDate !== expectedSessionDate) {
      console.warn(`[servicesApi] Rejecting stale intraday ticks: date ${sampleDate} !== expected ${expectedSessionDate}`);
      return false;
    }

    // 2. Point Range Divergence Check: Reject if ticks diverge by > 60 points from authoritative close/live index
    if (officialCloseVal > 0) {
      const lastPt = ticks[ticks.length - 1];
      const lastClose = Number(lastPt?.close || lastPt?.value || lastPt?.rate || 0);
      const firstClose = Number(sample?.close || sample?.value || sample?.rate || 0);
      if (lastClose > 0 && Math.abs(lastClose - officialCloseVal) > 60) {
        console.warn(`[servicesApi] Rejecting divergent intraday ticks: lastClose ${lastClose} vs official ${officialCloseVal} (diff ${Math.abs(lastClose - officialCloseVal).toFixed(2)} > 60)`);
        return false;
      }
      if (firstClose > 0 && Math.abs(firstClose - officialCloseVal) > 90) {
        console.warn(`[servicesApi] Rejecting divergent intraday ticks: firstClose ${firstClose} vs official ${officialCloseVal} (diff ${Math.abs(firstClose - officialCloseVal).toFixed(2)} > 90)`);
        return false;
      }
    }
    return true;
  };

  // Tier 1: Query proxy intraday route (supports NEPSE, sub-indices, and equities)
  const basePath = sym === 'NEPSE' ? '/api/nepse/intraday-graph' : `/api/nepse/intraday-graph/${encodeURIComponent(sym)}`;
  const path = forceRefresh ? `${basePath}?refresh=true` : basePath;
  const res = await _proxyFetch(path, { cacheKey: basePath, timeout: 15000 }, 15000, forceRefresh);
  const data = Array.isArray(res) ? res : (Array.isArray(res?.data) ? res.data : []);
  const hasTicks = Array.isArray(data) && data.length > 1 && data.some(d => d && (d.timestamp || d.time || Array.isArray(d)));
  if (hasTicks) {
    if (!validateNepseTicks(data) || res?.staleRejected) {
      return null;
    }
    return data;
  }

  // Tier 2: For individual stocks, fall back to today's floorsheet transaction timeline
  if (sym !== 'NEPSE') {
    try {
      const fsRes = await fetchFloorsheet(sym, 1, 100);
      const rows = Array.isArray(fsRes) ? fsRes : (fsRes?.rows || fsRes?.data?.rows || fsRes?.data || []);
      if (rows && Array.isArray(rows) && rows.length > 0) {
        const trades = rows.map(tr => {
          let tStr = tr.tradeTime || tr.businessDate || '';
          if (tStr && !tStr.includes('+') && !tStr.endsWith('Z')) {
            tStr += '+05:45';
          }
          const d = new Date(tStr);
          const ts = !isNaN(d.getTime()) ? Math.floor(d.getTime() / 1000) : null;
          return {
            time: d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kathmandu' }),
            timestamp: ts,
            rate: Number(tr.rate || tr.contractRate || 0),
            qty: Number(tr.qty || tr.contractQuantity || 0)
          };
        }).filter(t => t.timestamp && t.rate > 0).sort((a, b) => a.timestamp - b.timestamp);

        if (trades.length > 0) {
          return trades.map(t => ({
            time: t.time,
            timestamp: t.timestamp,
            open: t.rate,
            high: t.rate,
            low: t.rate,
            close: t.rate,
            volume: t.qty
          }));
        }
      }
    } catch (_) {}
  }

  // Tier 3: Static bundled intraday fallback for NEPSE Index
  if (sym === 'NEPSE') {
    try {
      const staticRes = await fetch('/data/nepse_intraday_latest.json', { signal: AbortSignal.timeout(4000) });
      if (staticRes.ok) {
        const j = await staticRes.json();
        if (Array.isArray(j) && j.length > 1 && validateNepseTicks(j)) {
          return j;
        }
      }
    } catch (_) {}
  }

  // If all tiers fail, return null so the UI honestly indicates
  // that authentic live intraday data is offline rather than generating synthetic ticks.
  return null;
};


function computeIpoStatus(closeDateStr, openDateStr, defaultStatus = 'Open') {
  let status = defaultStatus || 'Open';
  const stUpper = String(status).toUpperCase();
  if (stUpper.includes('CLOSE') || stUpper.includes('EXPIRE') || stUpper.includes('ENDED')) {
    return 'Closed';
  }
  if (!closeDateStr) return status;
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const match = String(closeDateStr).trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (match) {
      const year = parseInt(match[1], 10);
      const month = parseInt(match[2], 10) - 1;
      const day = parseInt(match[3], 10);

      let targetDate;
      if (year >= 2050) {
        targetDate = bsToAd(year, month + 1, day);
      } else {
        targetDate = new Date(year, month, day);
      }

      if (targetDate) {
        if (targetDate < today) {
          return 'Closed';
        }
        const diffMs = targetDate.getTime() - today.getTime();
        const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
        if (diffDays <= 2 && diffDays >= 0) {
          return 'Closing Soon';
        }
      }
    }

    if (openDateStr) {
      const oMatch = String(openDateStr).trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
      if (oMatch) {
        const oYear = parseInt(oMatch[1], 10);
        const oMonth = parseInt(oMatch[2], 10) - 1;
        const oDay = parseInt(oMatch[3], 10);
        const oDate = oYear >= 2050 ? bsToAd(oYear, oMonth + 1, oDay) : new Date(oYear, oMonth, oDay);
        if (oDate && oDate > today) return 'Upcoming';
      }
    }
  } catch (_) {}
  return status;
}

export const fetchIPOListings = async () => {
  let list = [];
  try {
    const res = await _proxyFetch('/api/ipo/live-listings', {}, 300000);
    list = Array.isArray(res) ? res : (Array.isArray(res?.data) ? res.data : []);
  } catch (_) {}

  if (list.length === 0) {
    try {
      const res2 = await _proxyFetch('/api/meroshare/ipos', {}, 300000);
      list = Array.isArray(res2) ? res2 : (Array.isArray(res2?.data) ? res2.data : []);
    } catch (_) {}
  }

  return list.map(item => ({
    ...item,
    companyName: item.name || item.companyName || item.scrip || '—',
    shareType: item.type || item.shareType || 'IPO',
    issuePrice: item.issuePrice || item.price || 100,
    status: computeIpoStatus(item.closeDate || item.issueCloseDate, item.openDate || item.issueOpenDate, item.status),
    units: item.units,
    openDate: item.openDate,
    closeDate: item.closeDate,
    issueManager: item.issueManager,
    sector: item.sector
  }));
};
export const fetchIPOPipeline = () => _proxyFetch('/api/ipo/pipeline', {}, 3600000);
export const fetchIPOResultCompanies = () => _proxyFetch('/api/ipo-result/companies', {}, 3600000);
export const checkIPOResult = (companyShareId, boid) => _proxyFetch('/api/ipo-result/check', { body: { companyShareId, boid }, timeout: 20000 }, 300000);
export const bulkCheckIPOResult = (companyShareId, profiles) => _proxyFetch('/api/ipo-result/bulk-check', { body: { companyShareId, profiles }, timeout: 60000 }, 300000);

export const fetchScanner = (type, mode) => _proxyFetch('/api/scanner/bulk?type=' + type + (mode ? '&mode=' + mode : ''), {}, 60000);
export const fetchSectorHeatmap = () => _proxyFetch('/api/sector-heatmap', {}, 30000);
export const fetchSectorAD = () => _proxyFetch('/api/smart-money/sector-ad', {}, 30000);
export const fetchBrokerHeatmap = (arg) => {
  let q = '';
  if (typeof arg === 'number') {
    q = `?days=${arg}`;
  } else if (arg && typeof arg === 'object') {
    const p = new URLSearchParams();
    if (arg.days) p.set('days', String(arg.days));
    if (arg.date) p.set('date', String(arg.date));
    if (arg.fromDate) p.set('fromDate', String(arg.fromDate));
    if (arg.toDate) p.set('toDate', String(arg.toDate));
    if (arg.refresh) p.set('refresh', 'true');
    if (arg.symbols) p.set('symbols', String(arg.symbols));
    if (arg.symbol) p.set('symbol', String(arg.symbol));
    if (arg.sector) p.set('sector', String(arg.sector));
    q = p.toString() ? `?${p.toString()}` : '';
  } else if (arg) {
    q = `?date=${arg}`;
  }
  return _proxyFetch('/api/smart-money/broker-heatmap' + q, { timeout: 45000 }, 120000, Boolean(arg?.refresh));
};
export const fetchBrokerDeskDetail = (brokerId, date) => {
  const q = date ? `?date=${encodeURIComponent(date)}` : '';
  return _proxyFetch(`/api/smart-money/broker-desk/${encodeURIComponent(brokerId)}${q}`, { timeout: 45000 }, 120000);
};
export const fetchBrokerHoldings = (brokerId, date = '') => {
  const q = date ? `?date=${encodeURIComponent(date)}` : '';
  return _proxyFetch(`/api/smart-money/broker-holdings/${encodeURIComponent(brokerId)}${q}`, { timeout: 45000 }, 120000);
};
export const fetchBrokerAnalysis = (symbol, days = 30, forceRefreshOrOptions = false) => {
  const sym = String(symbol || '').toUpperCase().trim();
  const isAll = (typeof days === 'string' && days.toLowerCase() === 'all') ||
                (typeof days === 'object' && days !== null && String(days.days || '').toLowerCase() === 'all') ||
                (typeof forceRefreshOrOptions === 'object' && forceRefreshOrOptions !== null && (String(forceRefreshOrOptions.timeframe || '').toLowerCase() === 'all' || String(forceRefreshOrOptions.days || '').toLowerCase() === 'all'));
  let numDays = isAll ? 'all' : 30;
  let refresh = false;
  let date = '';
  let fromDate = '';
  let toDate = '';
  if (typeof days === 'object' && days !== null) {
    numDays = isAll ? 'all' : Math.max(1, parseInt(days.days || 30, 10) || 30);
    if (days.refresh) refresh = true;
    if (days.date) date = String(days.date).trim();
    if (days.fromDate) fromDate = String(days.fromDate).trim();
    if (days.toDate) toDate = String(days.toDate).trim();
  } else {
    numDays = isAll ? 'all' : Math.max(1, parseInt(days || 30, 10) || 30);
    if (typeof forceRefreshOrOptions === 'object' && forceRefreshOrOptions !== null) {
      if (forceRefreshOrOptions.refresh) refresh = true;
      if (forceRefreshOrOptions.date) date = String(forceRefreshOrOptions.date).trim();
      if (forceRefreshOrOptions.fromDate) fromDate = String(forceRefreshOrOptions.fromDate).trim();
      if (forceRefreshOrOptions.toDate) toDate = String(forceRefreshOrOptions.toDate).trim();
    } else {
      refresh = Boolean(forceRefreshOrOptions);
    }
  }
  const params = new URLSearchParams();
  params.set('days', String(numDays));
  if (date) params.set('date', date);
  if (fromDate) params.set('fromDate', fromDate);
  if (toDate) params.set('toDate', toDate);
  if (refresh) params.set('refresh', 'true');
  const path = `/api/broker-analysis/${encodeURIComponent(sym)}?${params.toString()}`;
  return _proxyFetch(path, { timeout: 45000 }, 120000, refresh);
};
export const fetchMarketWideBrokerSummary = (days = 1, options = {}) => {
  const p = new URLSearchParams();
  p.set('days', String(days || 1));
  if (typeof options === 'string' && options) {
    p.set('date', options);
  } else if (options && typeof options === 'object') {
    if (options.date) p.set('date', String(options.date));
    if (options.refresh) p.set('refresh', 'true');
  }
  return _proxyFetch('/api/market/broker-summary?' + p.toString(), { timeout: 45000 }, 180000, Boolean(options?.refresh));
};
export const fetchBrokerAuditVerify = (symbol) => _proxyFetch('/api/audit/broker-verify/' + encodeURIComponent(symbol), { timeout: 45000 }, 60000);
export const fetchStockDetail = (symbol) => _proxyFetch('/api/stock-detail/' + symbol, {}, 7200000);
export const fetchMarketDepth = (symbol) => _proxyFetch('/api/nepse/market-depth/' + symbol, {}, 15000);
export const fetchDividendHistory = (symbol) => _proxyFetch('/api/dividend-history/' + encodeURIComponent(symbol), { timeout: 8000 }, 3600000);
export const fetchStockComparison = (s1, s2) => _proxyFetch('/api/compare/' + s1 + '/' + s2, {}, 300000);

export const fetchMutualFunds = () => _proxyFetch('/api/mutual-funds', {}, 3600000);
export const fetchBrokersDirectory = (search, location) => {
  const params = new URLSearchParams();
  if (search) params.set('search', search);
  if (location) params.set('location', location);
  const qs = params.toString();
  return _proxyFetch('/api/brokers/directory' + (qs ? '?' + qs : ''), {}, 86400000);
};
export const fetchMarketNews = async (forceRefresh = false) => {
  if (forceRefresh) {
    invalidateCache('/api/news');
  }
  const qs = forceRefresh ? '?refresh=true' : '';
  const AGG_CACHE_KEY = 'nepse_market_news_aggregated';

  const finalizeNews = (items) => {
    const sorted = sortNews(deduplicateNews(items), 'latest');
    if (sorted.length > 0) {
      idbSet(AGG_CACHE_KEY, sorted, 24 * 3600 * 1000).catch(() => {});
    }
    return sorted;
  };

  // 1. Try unified NEPSE news (All 9 Portals: ShareSansar, MeroLagani, Nepali Paisa, Clickmandu, etc.)
  let news = await _proxyFetch('/api/news/nepse' + qs, { timeout: 8000 }, 180000, forceRefresh).catch(() => null);
  if (Array.isArray(news) && news.length >= 10) {
    return finalizeNews(news);
  }

  // 2. Fallback to Merolagani multi-category proxy endpoint
  let meroProxyNews = await _proxyFetch('/api/news/merolagani' + qs, { timeout: 6000 }, 180000, forceRefresh).catch(() => null);
  if (Array.isArray(meroProxyNews) && meroProxyNews.length > 0) {
    const combined = Array.isArray(news) && news.length > 0 ? [...news, ...meroProxyNews] : meroProxyNews;
    return finalizeNews(combined);
  }

  // 3. Direct multi-category client-side web fallback (Capacitor native)
  try {
    const directNews = await fetchMerolaganiNews(forceRefresh);
    if (Array.isArray(directNews) && directNews.length > 0) {
      const combined = Array.isArray(news) && news.length > 0 ? [...news, ...directNews] : directNews;
      return finalizeNews(combined);
    }
  } catch (_) {}

  if (Array.isArray(news) && news.length > 0) {
    return finalizeNews(news);
  }

  // 4. Stale IndexedDB aggregated news fallback when offline or upstream temporarily timed out
  try {
    const cachedAgg = await idbGet(AGG_CACHE_KEY, true);
    if (Array.isArray(cachedAgg) && cachedAgg.length > 0) {
      return cachedAgg;
    }
  } catch (_) {}

  return [];
};

export const fetchNewsArticle = async (articleUrl) => {
  if (!articleUrl) return null;
  const path = '/api/news/read?url=' + encodeURIComponent(articleUrl);
  try {
    const res = await _proxyFetch(path, { timeout: 8000 }, 3600000);
    if (res && (res.paragraphs || res.content || res.body)) return res;
  } catch (_) {}
  return null;
};

export const fetchMarketStatus = () => _proxyFetch('/api/status', {}, 10000);

export const fetchHolidays = (year, month, count) => {
  const params = new URLSearchParams();
  if (year) params.set('year', year);
  if (month) params.set('month', month);
  if (count) params.set('upcoming', count);
  const qs = params.toString();
  return _proxyFetch('/api/holidays' + (qs ? '?' + qs : ''), {}, 3600000);
};

export const fetchMonthCalendar = (year, month) => {
  const params = new URLSearchParams();
  if (year) params.set('year', year);
  if (month) params.set('month', month);
  const qs = params.toString();
  return _proxyFetch('/api/calendar/month' + (qs ? '?' + qs : ''), {}, 3600000);
};

export const fetchTodayCalendar = () => _proxyFetch('/api/calendar/today', {}, 60000);

export const fetchMeroShareIPOs = (token) => _proxyFetch(
  '/api/meroshare/current-issues',
  {
    method: 'POST',
    headers: token
      ? { Authorization: String(token).startsWith('Bearer ') ? String(token) : `Bearer ${token}` }
      : {}
  },
  900000
);
export const fetchApplicationReport = (creds) => _proxyFetch('/api/meroshare/application-report', { body: creds, timeout: 20000 }, 600000);

export const fetchForexRates = () => _proxyFetch('/api/forex/rates', {}, 1800000);
export const fetchMacroIndicators = () => _proxyFetch('/api/macro/nrb-indicators', {}, 3600000);
export const fetchBullionRates = () => _proxyFetch('/api/commodities/bullion', {}, 1800000);
export const fetchNrbCirculars = () => _proxyFetch('/api/regulatory/nrb-circulars', {}, 3600000);
export const fetchSebonCirculars = () => _proxyFetch('/api/regulatory/sebon-circulars', {}, 3600000);
export const fetchPromoterShares = () => _proxyFetch('/api/market/promoter-shares', {}, 3600000);
export const fetchScripPromoterLockin = (symbol) => _proxyFetch('/api/stocks/' + encodeURIComponent(symbol) + '/promoter-lockin', {}, 300000);
export const fetchLatestReconciliation = () => _proxyFetch('/api/reconciliation/latest', {}, 60000);
export const fetchReconciliationHistory = () => _proxyFetch('/api/reconciliation/history', {}, 300000);
export const runReconciliationOnDemand = (tradeDate) => _proxyFetch('/api/reconciliation/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tradeDate }) }, 0);
export const fetchSeasonalityAnalytics = () => _proxyFetch('/api/market/seasonality', {}, 86400000);

// Drabyashree Quantitative & Valuation Endpoints
export const fetchGdpVsNepse = () => _proxyFetch('/api/macro/gdp-vs-nepse', {}, 60000);
export const fetchCandlestickScanner = (type = 'all') => _proxyFetch('/api/scanner/candlesticks?type=' + encodeURIComponent(type), {}, 30000);
export const fetchTechnicalRatingsScanner = () => _proxyFetch('/api/scanner/technical-ratings', {}, 30000);
export const fetchCompanyQuarterlyReports = (symbol) => _proxyFetch('/api/company/' + encodeURIComponent(symbol) + '/quarterly-reports', {}, 3600000);
export const fetchCompanyIndustryComparison = (symbol) => _proxyFetch('/api/company/' + encodeURIComponent(symbol) + '/industry-comparison', {}, 3600000);

export const fetchEmpiricalDotsSnapshot = async (forceRefresh = false) => {
  // Always fetch through the Pro-gated backend API so Free clients never receive unredacted Pro payloads.
  const apiRes = await _proxyFetch('/api/signals/empirical-dots', {}, 120000, forceRefresh);
  if (apiRes && apiRes.success !== false && (Array.isArray(apiRes.topSignals) || Array.isArray(apiRes.distributionWarnings))) {
    return apiRes;
  }
  return null;
};

export const fetchEmpiricalDotsForSymbol = async (symbol, forceRefresh = false) => {
  const cleanSym = String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cleanSym) return null;
  const apiRes = await _proxyFetch('/api/signals/empirical-dots/' + encodeURIComponent(cleanSym), {}, 120000, forceRefresh);
  if (apiRes && apiRes.prediction) return apiRes;
  return null;
};

export const fetchEmpiricalDotsTracker = async (forceRefresh = false) => {
  const apiRes = await _proxyFetch('/api/signals/empirical-dots/tracker', {}, 120000, forceRefresh);
  if (apiRes && apiRes.success !== false && (Array.isArray(apiRes.openSignals) || Array.isArray(apiRes.closedSignals))) {
    return apiRes;
  }
  return null;
};

export const fetchProBrokerDominance = async (symbol, timeframe = '1D', { metric = 'netKitta', forceRefresh = false } = {}) => {
  const cleanSym = String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cleanSym) return null;
  const qs = `timeframe=${encodeURIComponent(timeframe)}&metric=${encodeURIComponent(metric)}`;
  return await _proxyFetch(`/api/pro/broker-dominance/${encodeURIComponent(cleanSym)}?${qs}`, { rawEnvelope: true }, 60000, forceRefresh);
};

export const fetchProTechnicalEdge = async (symbol, { forceRefresh = false } = {}) => {
  const cleanSym = String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cleanSym) return null;
  return await _proxyFetch(`/api/pro/technical-edge/${encodeURIComponent(cleanSym)}`, { rawEnvelope: true }, 120000, forceRefresh);
};

// ── Traders Zone & Institutional Smart Money Endpoints (Unified PRO) ──
export const fetchBulkTransactions = async ({ date = '', minAmt = 2500000, minKitta = 0, excludeCross = true, symbol = '', broker = '', limit = 150 } = {}, forceRefresh = false) => {
  const params = new URLSearchParams();
  if (date) params.set('date', date);
  params.set('minAmt', String(minAmt));
  if (minKitta > 0) params.set('minKitta', String(minKitta));
  params.set('excludeCross', String(excludeCross));
  if (symbol) params.set('symbol', symbol.trim().toUpperCase());
  if (broker) params.set('broker', String(broker).trim());
  params.set('limit', String(limit));
  return await _proxyFetch(`/api/floorsheet/bulk-transactions?${params.toString()}`, {}, 45000, forceRefresh);
};

export const fetchUnusualTrades = async ({ date = '', excludeCross = true, minZ = 2.5 } = {}, forceRefresh = false) => {
  const params = new URLSearchParams();
  if (date) params.set('date', date);
  params.set('excludeCross', String(excludeCross));
  params.set('minZ', String(minZ));
  return await _proxyFetch(`/api/floorsheet/unusual-trades?${params.toString()}`, {}, 45000, forceRefresh);
};

export const fetchZeroSumAudit = async (date = '', forceRefresh = false) => {
  const qs = date ? `?date=${encodeURIComponent(date)}` : '';
  return await _proxyFetch(`/api/floorsheet/zero-sum-audit${qs}`, {}, 45000, forceRefresh);
};

export const fetchBrokerFavouritesById = async (brokerId, sessions = 5, forceRefresh = false) => {
  const bid = parseInt(String(brokerId || '').replace(/^0+/, ''), 10);
  if (!bid) return null;
  return await _proxyFetch(`/api/broker/favourites/${bid}?sessions=${encodeURIComponent(sessions)}`, {}, 60000, forceRefresh);
};

export const fetchPlayersChoices = async (sessions = 5, forceRefresh = false) => {
  return await _proxyFetch(`/api/market/players-choices?sessions=${encodeURIComponent(sessions)}`, {}, 60000, forceRefresh);
};

export const fetchRsRatings = async ({ minRs = 0, sector = '', risingOnly = false } = {}, forceRefresh = false) => {
  const params = new URLSearchParams();
  if (minRs > 0) params.set('minRs', String(minRs));
  if (sector && sector !== 'ALL') params.set('sector', sector);
  if (risingOnly) params.set('risingOnly', 'true');
  const qs = params.toString() ? `?${params.toString()}` : '';
  return await _proxyFetch(`/api/market/rs-ratings${qs}`, {}, 120000, forceRefresh);
};

export const fetchDivergenceSignals = async ({ kind = 'ALL', oscillator = 'ALL' } = {}, forceRefresh = false) => {
  const params = new URLSearchParams();
  if (kind && kind !== 'ALL') params.set('kind', kind);
  if (oscillator && oscillator !== 'ALL') params.set('oscillator', oscillator);
  const qs = params.toString() ? `?${params.toString()}` : '';
  return await _proxyFetch(`/api/market/divergences${qs}`, {}, 120000, forceRefresh);
};

export const fetchFreshIndicatorSignals = async ({ direction = 'ALL', volConfirmed = false } = {}, forceRefresh = false) => {
  const params = new URLSearchParams();
  if (direction && direction !== 'ALL') params.set('direction', direction);
  if (volConfirmed) params.set('volConfirmed', 'true');
  const qs = params.toString() ? `?${params.toString()}` : '';
  return await _proxyFetch(`/api/market/fresh-signals${qs}`, {}, 120000, forceRefresh);
};

export const fetchDividendKings = async (forceRefresh = false) => {
  return await _proxyFetch('/api/market/dividend-kings', {}, 300000, forceRefresh);
};

export const fetchLockinCalendar = async (type = 'ALL', forceRefresh = false) => {
  const qs = type && type !== 'ALL' ? `?type=${encodeURIComponent(type)}` : '';
  return await _proxyFetch(`/api/market/lockin-calendar${qs}`, {}, 300000, forceRefresh);
};

export const fetchCircuitSetup = async (forceRefresh = false) => {
  return await _proxyFetch('/api/market/circuit-setup', {}, 30000, forceRefresh);
};

export const fetchTradersZoneMetrics = async (forceRefresh = false) => {
  return await _proxyFetch('/api/market/traders-zone-metrics', {}, 120000, forceRefresh);
};

export const fetchAlphaSniperPicks = async (forceRefresh = false) => {
  return await _proxyFetch('/api/market/alpha-sniper', {}, 90000, forceRefresh);
};

export const fetchAlphaSymbolScan = async (symbol, forceRefresh = false) => {
  const cleanSym = String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!cleanSym) return null;
  return await _proxyFetch(`/api/market/alpha-scan/${encodeURIComponent(cleanSym)}`, {}, 90000, forceRefresh);
};

export const invalidateCache = (path) => { 
  for (const key of _cache.keys()) { 
    if (key.startsWith(path)) {
      _cache.delete(key);
      idbDel(key).catch(() => {});
    }
  } 
};
export const clearAllCache = () => {
  _cache.clear();
  idbClear().catch(() => {});
};

export const warmupProxy = () => {
  try {
    const isNative = Capacitor.isNativePlatform();
    if (isNative) {
      CapacitorHttp.request({ url: PROXY + '/api/ping', method: 'GET', connectTimeout: 10000 }).catch(() => {});
    } else {
      fetch(PROXY + '/api/ping', { signal: AbortSignal.timeout(10000) }).catch(() => {});
    }
  } catch (_) {}
};

// Immediately wake up the proxy in the background on app initialization
warmupProxy();

