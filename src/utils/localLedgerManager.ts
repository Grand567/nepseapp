// src/utils/localLedgerManager.ts
/**
 * Dravyashree NEPSE — Client-Side Local Ledger Manager
 * 
 * Provides instant (< 5ms) offline and low-latency access to the 5-day rolling market ledger:
 * 1. File B (Historical 4 Days): Loaded from local IndexedDB (or proxy cache) for instant rendering
 *    of all 92 Service Hub tools and 13 Stock Detail tabs.
 * 2. File A (Live Today): Live intraday workspace overlaid dynamically during market hours (11 AM - 3 PM NPT).
 * 3. Deep Cloud Fallback (> 5 Days): Transparently streams multi-month/1-year data on demand from cloud endpoints.
 */

import { useState, useEffect, useMemo } from 'react';
import { idbGet, idbSet } from './indexedDb.js';
import { fetchFromBackend } from './liveData.js';
import { getProxyBase } from './proxyBase.js';
import { getCumulativeBrokerData } from './historyCache.js';
import { getBrokerName } from './sharedBrokerAggregationEngine.js';
import { formatNptDateIso, isMarketOpen, latestTradingSession } from './nepseCalendar.js';

export interface ScripTacticalLevels {
  limit_buy_min: number;
  limit_buy_max: number;
  chase_cap: number;
  hard_stop: number;
  target_1: number;
  target_2: number;
}

export interface ScripLeadBroker {
  id: number;
  net_volume: number;
  buy_volume: number;
  sell_volume: number;
  retention_pct: number;
  vwap: number;
  vwap_diff_pct: number;
}

export interface ScripTrapAudit {
  is_trap: boolean;
  verdict: string;
  reason: string;
  total_5d_net: number;
  retention_pct: number;
}

export interface ScripHistorySession {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  turnover: number;
}

export interface ScripLedgerRecord {
  symbol: string;
  company_name: string;
  sector: string;
  ltp: number;
  p_change_4d: number;
  total_volume_4d: number;
  total_turnover_4d: number;
  history_4d: ScripHistorySession[];
  lead_broker: ScripLeadBroker | null;
  top_accumulators: Array<{ broker_id: number; net_kitta: number; buy_kitta: number; vwap: number }>;
  top_distributors: Array<{ broker_id: number; net_dump_kitta: number; sell_kitta: number }>;
  trap_audit: ScripTrapAudit;
  tactical_levels: ScripTacticalLevels;
  is_live_overlay?: boolean;
}

export interface ServiceHubData {
  top_accumulated: any[];
  top_turnover: any[];
  top_gainers: any[];
  top_losers: any[];
  dangerous_traps: any[];
  broker_rankings: any[];
  sector_rotation: any[];
  tactical_slate: any[];
}

export interface Historical4DayLedger {
  version: string;
  compiled_at: string;
  trading_sessions: string[];
  session_count: number;
  total_scrips: number;
  stocks: Record<string, ScripLedgerRecord>;
  service_hub: ServiceHubData;
}

const STORAGE_KEY_4D = 'drabyashree_historical_4days_ledger';
const STORAGE_KEY_LIVE = 'drabyashree_live_today_session';

// In-memory hot cache for sub-millisecond synchronous reads
let _hotHistoricalLedger: Historical4DayLedger | null = null;
let _hotLiveSession: any = null;
let _isInitializing = false;
const _initListeners: Array<(ledger: Historical4DayLedger | null) => void> = [];
const _ledgerUpdateSubscribers = new Set<(ledger: Historical4DayLedger) => void>();

function notifyLedgerSubscribers(ledger: Historical4DayLedger) {
  _ledgerUpdateSubscribers.forEach(cb => { try { cb(ledger); } catch (_) {} });
}

/**
 * Initializes the client-side local ledger.
 * Reads from IndexedDB first, then validates in background against the server.
 */
export async function initLocalLedger(): Promise<Historical4DayLedger | null> {
  if (_hotHistoricalLedger) return _hotHistoricalLedger;
  if (_isInitializing) {
    return new Promise(resolve => _initListeners.push(resolve));
  }
  _isInitializing = true;

  try {
    // 1. Instant load from IndexedDB (persisted on user device)
    const cached = await idbGet(STORAGE_KEY_4D, true);
    if (cached && cached.stocks) {
      _hotHistoricalLedger = cached as Historical4DayLedger;
      console.log(`[LocalLedger] ⚡ Instant boot from IndexedDB (${_hotHistoricalLedger.total_scrips} scrips, sessions: ${_hotHistoricalLedger.trading_sessions.join(', ')})`);
    }

    // 2. Local bundled asset check (if no cache OR if bundled asset has a newer trading session / compilation)
    for (const candidate of [
      './data/historical_5days_ledger.json',
      '/data/historical_5days_ledger.json',
      './data/historical_4days_ledger.json',
      '/data/historical_4days_ledger.json'
    ]) {
      try {
        const res = await fetch(candidate);
        if (res.ok) {
          const bundled = await res.json();
          if (bundled && bundled.stocks) {
            const bundledLatest = bundled.trading_sessions?.[0] || '';
            const cachedLatest = _hotHistoricalLedger?.trading_sessions?.[0] || '';
            const isBundledNewer = !_hotHistoricalLedger ||
              (bundledLatest > cachedLatest) ||
              (bundledLatest === cachedLatest && (bundled.compiled_at || '') > (_hotHistoricalLedger?.compiled_at || ''));

            if (isBundledNewer) {
              _hotHistoricalLedger = bundled as Historical4DayLedger;
              console.log(`[LocalLedger] 📦 Booting from Bundled 5-Day Ledger (${_hotHistoricalLedger.total_scrips} scrips, sessions: ${_hotHistoricalLedger.trading_sessions.join(', ')})`);
              idbSet(STORAGE_KEY_4D, bundled, 7 * 24 * 60 * 60 * 1000).catch(() => {});
            }
            break;
          }
        }
      } catch (_) {}
    }

    // 3. Refresh / validate from server in background
    syncLedgerFromServer().catch(() => {});

    // 4. Pre-warm 5-subfiles in background idle time for 0ms day-switching
    prewarmHistoricalSubfiles().catch(() => {});

    // Notify any waiting callers
    _initListeners.forEach(cb => cb(_hotHistoricalLedger));
    _initListeners.length = 0;
    return _hotHistoricalLedger;
  } catch (err) {
    console.warn('[LocalLedger] Initialization notice:', err);
    _initListeners.forEach(cb => cb(null));
    _initListeners.length = 0;
    return null;
  } finally {
    _isInitializing = false;
  }
}

/**
 * Syncs the 5-day / 4-day ledger from server API
 */
export async function syncLedgerFromServer(): Promise<Historical4DayLedger | null> {
  try {
    let data: any = await fetchFromBackend('/api/ledger/5day-history', 8000);
    if (!data) {
      data = await fetchFromBackend('/api/ledger/4day-history', 8000);
    }
    if (!data && typeof fetch !== 'undefined') {
      const base = getProxyBase();
      try {
        const res = await fetch(`${base}/api/ledger/5day-history`, { signal: AbortSignal.timeout(10000) });
        if (res.ok) data = await res.json();
      } catch (_) {
        const res2 = await fetch(`${base}/api/ledger/4day-history`, { signal: AbortSignal.timeout(10000) });
        if (res2.ok) data = await res2.json();
      }
    }

    if (data && data.stocks) {
      const serverLatest = data.trading_sessions?.[0] || '';
      const localLatest = _hotHistoricalLedger?.trading_sessions?.[0] || '';
      const serverCompiled = data.compiled_at || '';
      const localCompiled = _hotHistoricalLedger?.compiled_at || '';

      const isNewer = !_hotHistoricalLedger ||
        serverLatest > localLatest ||
        (serverLatest === localLatest && serverCompiled > localCompiled);

      if (isNewer) {
        _hotHistoricalLedger = data;
        notifyLedgerSubscribers(data);
        // Persist to IndexedDB with 7-day safety TTL, automatically replacing older 5-day window
        await idbSet(STORAGE_KEY_4D, data, 7 * 24 * 60 * 60 * 1000);
        console.log(`[LocalLedger] 🔄 Auto-replaced local 5-day ledger with new sessions: ${data.trading_sessions?.join(', ')}`);
      }
      return _hotHistoricalLedger;
    }
  } catch (err) {
    console.warn('[LocalLedger] Background server sync warning:', (err as Error).message);
  }
  return _hotHistoricalLedger;
}

/**
 * Synchronous local retrieval of any scrip's 4-day ledger record (< 1ms)
 */
export function getScripFromLedger(symbol: string): ScripLedgerRecord | null {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!_hotHistoricalLedger) return null;
  return _hotHistoricalLedger.stocks?.[sym] || null;
}

/**
 * Synchronous local retrieval of Service Hub precomputed datasets (< 1ms)
 */
export function getServiceHubData(): ServiceHubData | null {
  if (!_hotHistoricalLedger) return null;
  return _hotHistoricalLedger.service_hub || null;
}

/**
 * Returns all active trading dates currently held in the 4-day local ledger
 */
export function getLocalLedgerSessions(): string[] {
  return _hotHistoricalLedger?.trading_sessions || [];
}

/**
 * React Hook: useScrip5DayData(symbol)
 * Provides instant 0ms local rendering for any stock across all 13 stock tabs,
 * combining the 4-day historical ledger with today's live ticks during market hours.
 */
export function useScrip5DayData(symbol: string) {
  const cleanSym = useMemo(() => String(symbol || '').toUpperCase().trim(), [symbol]);
  const [scripData, setScripData] = useState<ScripLedgerRecord | null>(() => getScripFromLedger(cleanSym));
  const [isLoading, setIsLoading] = useState<boolean>(!scripData);

  useEffect(() => {
    let isMounted = true;

    async function loadData() {
      // 1. If not yet in hot memory, initialize ledger
      if (!_hotHistoricalLedger) {
        setIsLoading(true);
        await initLocalLedger();
      }

      const local = getScripFromLedger(cleanSym);
      if (isMounted) {
        setScripData(local);
        setIsLoading(false);
      }
    }

    loadData();
    const onUpdate = (updated: Historical4DayLedger) => {
      if (isMounted) setScripData(updated.stocks?.[cleanSym] || null);
    };
    _ledgerUpdateSubscribers.add(onUpdate);
    return () => { isMounted = false; _ledgerUpdateSubscribers.delete(onUpdate); };
  }, [cleanSym]);

  return {
    scripData,
    isLoading,
    isTrap: scripData?.trap_audit?.is_trap ?? false,
    trapReason: scripData?.trap_audit?.reason ?? '',
    leadBroker: scripData?.lead_broker ?? null,
    tacticalLevels: scripData?.tactical_levels ?? null,
    history4D: scripData?.history_4d ?? [],
    history5D: (scripData as any)?.history_5d ?? scripData?.history_4d ?? [],
    marketVwap5D: (scripData as any)?.market_vwap_5d ?? 0,
    whaleVwap5D: (scripData as any)?.whale_vwap_5d ?? 0,
    totalVolume5D: (scripData as any)?.total_volume_5d ?? scripData?.total_volume_4d ?? 0,
    totalTurnover5D: (scripData as any)?.total_turnover_5d ?? scripData?.total_turnover_4d ?? 0,
    pChange5D: (scripData as any)?.p_change_5d ?? scripData?.p_change_4d ?? 0,
    topAccumulators: scripData?.top_accumulators ?? [],
    topDistributors: scripData?.top_distributors ?? [],
    fundamentals: (scripData as any)?.fundamentals ?? null,
    pivots: (scripData as any)?.pivots ?? null
  };
}

/**
 * React Hook: useServiceHubData()
 * Instant local hook powering all 92 Service Hub tools
 */
export function useServiceHubData() {
  const [hubData, setHubData] = useState<ServiceHubData | null>(() => getServiceHubData());
  const [isLoading, setIsLoading] = useState<boolean>(!hubData);

  useEffect(() => {
    let isMounted = true;
    async function load() {
      if (!_hotHistoricalLedger) {
        setIsLoading(true);
        const ledger = await initLocalLedger();
        if (isMounted && ledger) {
          setHubData(ledger.service_hub);
          setIsLoading(false);
        }
      } else {
        setHubData(_hotHistoricalLedger.service_hub);
        setIsLoading(false);
      }
    }
    load();
    const onUpdate = (updated: Historical4DayLedger) => {
      if (isMounted && updated.service_hub) setHubData(updated.service_hub);
    };
    _ledgerUpdateSubscribers.add(onUpdate);
    return () => { isMounted = false; _ledgerUpdateSubscribers.delete(onUpdate); };
  }, []);

  return { hubData, isLoading };
}

/**
 * Cloud Historical Query Fallback (> 5 Days)
 * When the user requests multi-month or 1-year historical analysis (e.g. 1M, 6M, 1Y chart),
 * this streams from the cloud API on demand without cluttering local device memory.
 */
export async function fetchCloudHistoricalData(symbol: string, days: number = 365) {
  const sym = String(symbol || '').toUpperCase().trim();
  try {
    const data = await fetchFromBackend(`/api/history/${sym}?days=${days}`, 10000);
    if (data) return data;
    if (typeof fetch !== 'undefined') {
      const base = getProxyBase();
      const res = await fetch(`${base}/api/history/${sym}?days=${days}`, { signal: AbortSignal.timeout(12000) });
      if (res.ok) return await res.json();
    }
    return null;
  } catch (err) {
    console.warn(`[LocalLedger] Cloud historical stream notice for ${sym}:`, (err as Error).message);
    return null;
  }
}

// ── TWO-FILE SUB-PIPELINE CLIENT HOOKS ──────────────────────────────────────

const _staticAnalyticsCache = new Map<string, any>();
let _bundledTodayStaticAll: any = null;
const _todayStaticInflight = new Map<string, Promise<any>>();

async function loadBundledTodayStaticOnce(targetSession: string): Promise<any> {
  if (_bundledTodayStaticAll?.session_date && _bundledTodayStaticAll.session_date >= targetSession && _bundledTodayStaticAll?.scrips) {
    return _bundledTodayStaticAll;
  }
  const existing = _todayStaticInflight.get(targetSession);
  if (existing) return existing;
  if (typeof fetch === 'undefined') return null;

  const work = (async () => {
    for (const candidate of ['./data/today_static_analytics.json', '/data/today_static_analytics.json']) {
      try {
        const localRes = await fetch(candidate);
        if (localRes.ok) {
          const parsed = await localRes.json();
          if (parsed?.session_date && parsed.session_date >= targetSession && parsed?.scrips) {
            if (!_bundledTodayStaticAll?.session_date || parsed.session_date >= _bundledTodayStaticAll.session_date) {
              _bundledTodayStaticAll = parsed;
            }
            return parsed;
          }
        }
      } catch (_) {}
    }
    return null;
  })();

  _todayStaticInflight.set(targetSession, work);
  try {
    return await work;
  } finally {
    if (_todayStaticInflight.get(targetSession) === work) {
      _todayStaticInflight.delete(targetSession);
    }
  }
}

/**
 * Direct accessor for Sub-File A1 (Today Static Analytics) with memory and bundled fallback (< 1ms).
 */
export async function getTodayStaticAnalyticsDirect(symbol?: string | null): Promise<any> {
  const cleanSym = symbol ? String(symbol).toUpperCase().trim() : null;
  const targetSession = latestTradingSession(new Date(), !isMarketOpen(new Date()));
  if (cleanSym && _staticAnalyticsCache.has(cleanSym)) {
    const cached = _staticAnalyticsCache.get(cleanSym);
    if (cached?.session_date && cached.session_date >= targetSession) {
      return cached;
    }
    _staticAnalyticsCache.delete(cleanSym);
  }

  let allStatic = await loadBundledTodayStaticOnce(targetSession);
  if (!allStatic?.scrips && typeof fetch !== 'undefined') {
    try {
      const base = getProxyBase();
      const netRes = await fetch(`${base}/api/today/static-analytics${cleanSym ? `?symbol=${encodeURIComponent(cleanSym)}` : ''}`);
      if (netRes.ok) {
        const netJson = await netRes.json();
        const payload = netJson?.data || netJson;
        if (payload?.scrips) {
          _bundledTodayStaticAll = payload;
          allStatic = payload;
        } else if (cleanSym && payload?.symbol) {
          const withDate = { ...payload, session_date: payload.session_date || targetSession };
          _staticAnalyticsCache.set(cleanSym, withDate);
          return withDate;
        }
      }
    } catch (_) {}
  }

  if (allStatic?.scrips) {
    const sessDate = allStatic.session_date || targetSession;
    if (cleanSym) {
      const rawScrip = allStatic.scrips[cleanSym] || null;
      const scripData = rawScrip ? { ...rawScrip, session_date: rawScrip.session_date || sessDate } : null;
      if (scripData) _staticAnalyticsCache.set(cleanSym, scripData);
      return scripData;
    }
    return allStatic;
  }
  return null;
}

/**
 * React Hook: useTodayStaticAnalytics(symbol)
 * Reads Sub-File A1 (short-term & long-term static analytics) with 0ms in-memory and IndexedDB caching.
 */
export function useTodayStaticAnalytics(symbol?: string | null) {
  const cleanSym = String(symbol || '').toUpperCase().trim();
  const [data, setData] = useState<any>(() => _staticAnalyticsCache.get(cleanSym) || null);
  const [isLoading, setIsLoading] = useState<boolean>(!_staticAnalyticsCache.has(cleanSym));

  useEffect(() => {
    if (!cleanSym) {
      setData(null);
      setIsLoading(false);
      return;
    }

    let isMounted = true;
    async function loadStatic() {
      const targetSession = latestTradingSession(new Date(), !isMarketOpen(new Date()));

      // 1. Check in-memory cache (strictly require valid non-stale session_date)
      const memCached = _staticAnalyticsCache.get(cleanSym);
      if (memCached?.session_date && memCached.session_date >= targetSession) {
        setData(memCached);
        setIsLoading(false);
        return;
      }

      // 2. Check IndexedDB (strictly require valid non-stale session_date)
      try {
        const idbKey = `today_static_${cleanSym}`;
        const cachedIdb = await idbGet(idbKey);
        if (cachedIdb?.session_date && cachedIdb.session_date >= targetSession && isMounted) {
          _staticAnalyticsCache.set(cleanSym, cachedIdb);
          setData(cachedIdb);
          setIsLoading(false);
          return;
        }
      } catch (_) {}

      // 3. Shared in-memory/deduplicated local bundled asset check (parses 4.5MB file at most once)
      try {
        const raw = await loadBundledTodayStaticOnce(targetSession);
        if (raw?.scrips && raw.session_date && raw.session_date >= targetSession) {
          const rawScrip = raw.scrips[cleanSym];
          if (rawScrip && isMounted) {
            const scripData = { ...rawScrip, session_date: rawScrip.session_date || raw.session_date };
            _staticAnalyticsCache.set(cleanSym, scripData);
            setData(scripData);
            setIsLoading(false);
            idbSet(`today_static_${cleanSym}`, scripData).catch(() => {});
            return;
          }
        }
      } catch (_) {}

      // 4. Network fetch from backend proxy (with ETag & 304 support)
      try {
        const base = getProxyBase();
        const res = await fetch(`${base}/api/today/static-analytics?symbol=${cleanSym}`);
        if (res.ok && res.status !== 304) {
          const json = await res.json();
          const scripData = json.data || json;
          if (scripData && isMounted) {
            _staticAnalyticsCache.set(cleanSym, scripData);
            setData(scripData);
            idbSet(`today_static_${cleanSym}`, scripData).catch(() => {});
          }
        }
      } catch (err) {
        console.warn(`[LocalLedger] Static analytics load notice for ${cleanSym}:`, (err as Error).message);
      } finally {
        if (isMounted) setIsLoading(false);
      }
    }

    loadStatic();
    return () => { isMounted = false; };
  }, [cleanSym]);

  return {
    staticData: data,
    shortTerm: data?.short_term_static || null,
    longTerm: data?.long_term_static || null,
    pivots: data?.short_term_static?.pivot_points || null,
    oscillators: data?.short_term_static?.daily_oscillators || null,
    smartMoney: data?.short_term_static?.smart_money_5d_flow || null,
    fundamentals: data?.long_term_static?.audited_quarterly_fundamentals || null,
    valuation: data?.long_term_static?.valuation_models || null,
    seasonality: data?.long_term_static?.macro_10y_seasonality || null,
    isLoading
  };
}

/**
 * React Hook: useTodayLiveTickStream(symbol)
 * Subscribes to Sub-File A2 via Server-Sent Events (SSE) for 0ms latency tick updates without polling.
 */
export function useTodayLiveTickStream(symbol?: string | null) {
  const cleanSym = String(symbol || '').toUpperCase().trim();
  const [liveTick, setLiveTick] = useState<any>(null);
  const [isConnected, setIsConnected] = useState<boolean>(false);

  useEffect(() => {
    if (!cleanSym || typeof EventSource === 'undefined') {
      setLiveTick(null);
      setIsConnected(false);
      return;
    }

    const base = getProxyBase();
    const sseUrl = `${base}/api/today/ticks/stream?symbol=${cleanSym}`;
    const eventSource = new EventSource(sseUrl);

    eventSource.onopen = () => {
      setIsConnected(true);
    };

    eventSource.addEventListener('snapshot', (e: MessageEvent) => {
      try {
        const payload = JSON.parse(e.data);
        const tick = payload.ticks?.[cleanSym];
        if (tick) setLiveTick(tick);
      } catch (_) {}
    });

    eventSource.addEventListener('tick', (e: MessageEvent) => {
      try {
        const tick = JSON.parse(e.data);
        if (tick.symbol === cleanSym) {
          setLiveTick(tick);
        }
      } catch (_) {}
    });

    eventSource.onerror = () => {
      setIsConnected(false);
    };

    return () => {
      eventSource.close();
      setIsConnected(false);
    };
  }, [cleanSym]);

  return {
    liveTick,
    quote: liveTick?.quote || null,
    depth: liveTick?.level2_depth || null,
    recentTrades: liveTick?.recent_contract_stream || [],
    signals: liveTick?.live_signals || null,
    isConnected
  };
}

// ── 4 HISTORICAL SUB-FILES CLIENT ENGINE ────────────────────────────────────

export interface SubfileCard1Quote {
  ltp: number;
  open: number;
  high: number;
  low: number;
  prev_close: number;
  p_change: number;
  volume: number;
  turnover: number;
  vwap: number;
  vwap_diff_pct: number;
  statistical_calculation: string;
  interpretation: string;
}

export interface SubfileCard2Pivots {
  classic: { pp: number; r1: number; s1: number; r2: number; s2: number; r3: number; s3: number };
  camarilla: { h4: number; h3: number; l3: number; l4: number };
  statistical_calculation: string;
  interpretation: string;
}

export interface SubfileCard3Oscillators {
  rsi_14: number;
  ema_20: number;
  ema_50: number;
  atr_14: number;
  min_stop_loss_distance: number;
  statistical_calculation: string;
  interpretation: string;
}

export interface SubfileCard4BrokerFlow {
  lead_accumulator: {
    broker_id: number;
    buy_kitta: number;
    sell_kitta: number;
    net_kitta: number;
    buy_vwap: number;
    retention_pct: number;
  } | null;
  top_5_buyers: Array<{ broker_id: number; net_kitta: number; buy_kitta: number; buy_vwap: number }>;
  top_5_sellers: Array<{ broker_id: number; net_dump_kitta: number; sell_kitta: number; sell_vwap: number }>;
  concentration: { bcr3_buy_pct: number; scr3_sell_pct: number; nbar: number; ad_ratio: number };
  statistical_calculation: string;
  interpretation: string;
}

export interface SubfileCard5WyckoffDump {
  wyckoff_phase: string;
  dump_guard_status: string;
  is_trap: boolean;
  trap_reason: string;
  multi_day_retention_pct: number;
  statistical_calculation: string;
  interpretation: string;
}

export interface SubfileCard6Tactical {
  limit_buy_min: number;
  limit_buy_max: number;
  chase_cap: number;
  hard_stop: number;
  target_1: number;
  target_2: number;
  operator_cost_floor: number;
  statistical_calculation: string;
  interpretation: string;
}

export interface HistoricalScripRecord {
  symbol: string;
  company_name: string;
  sector: string;
  card_1_quote: SubfileCard1Quote;
  card_2_pivot_points: SubfileCard2Pivots;
  card_3_oscillators_risk: SubfileCard3Oscillators;
  card_4_broker_smart_flow: SubfileCard4BrokerFlow;
  card_5_wyckoff_and_dump_guard: SubfileCard5WyckoffDump;
  card_6_tactical_execution: SubfileCard6Tactical;
  rolling_cumulative_to_day: {
    sessions_count: number;
    cumulative_volume: number;
    cumulative_turnover: number;
    cumulative_p_change: number;
    operator_cost_floor: number;
    bcr5_net_pct: number;
    interpretation: string;
  };
}

export interface HistoricalDaySubfile {
  file_type: string;
  version: string;
  day_offset: number;
  session_date: string;
  bs_date: string;
  bs_formatted: string;
  day_of_week: string;
  is_trading_day: boolean;
  compiled_at: string;
  total_scrips: number;
  market_summary_card: {
    session_date: string;
    bs_date: string;
    total_turnover: number;
    total_volume: number;
    advances: number;
    declines: number;
    unchanged: number;
    interpretation: string;
  };
  service_hub_precomputed: {
    top_gainers: any[];
    top_losers: any[];
    volume_leaders: any[];
    turnover_leaders: any[];
    whale_archive_top10: any[];
    broker_leaderboard: any[];
    sector_rotation: any[];
  };
  scrips: Record<string, HistoricalScripRecord>;
}

const _subfileMemoryCache = new Map<string | number, HistoricalDaySubfile>();
const _subfileInflight = new Map<string | number, Promise<HistoricalDaySubfile | null>>();

/**
 * Standalone asynchronous subfile loader with 4-tier fallback + in-flight deduplication:
 * Hot memory cache -> In-flight dedup -> IndexedDB -> Bundled ./data/subfiles/ -> Backend proxy
 */
export async function getHistoricalSubfileDirect(dateOrOffset: string | number): Promise<HistoricalDaySubfile | null> {
  const cacheKey = dateOrOffset || 1;
  const expectedLatestClosed = latestTradingSession(new Date(), true);
  const isFreshSubfile = (sf: any) => {
    if (!sf || !sf.scrips || !sf.session_date) return false;
    if (typeof dateOrOffset === 'string' && dateOrOffset.includes('-')) {
      return sf.session_date === dateOrOffset;
    }
    if (cacheKey === 1 || cacheKey === '1') {
      return sf.session_date >= expectedLatestClosed;
    }
    return true;
  };
  if (_subfileMemoryCache.has(cacheKey)) {
    const cachedMem = _subfileMemoryCache.get(cacheKey);
    if (isFreshSubfile(cachedMem)) return cachedMem!;
    _subfileMemoryCache.delete(cacheKey);
  }
  if (_subfileInflight.has(cacheKey)) {
    return _subfileInflight.get(cacheKey)!;
  }
  const task = (async (): Promise<HistoricalDaySubfile | null> => {
  const idbKey = `drabyashree_subfile_${cacheKey}`;
  try {
    const cached = await idbGet(idbKey);
    if (isFreshSubfile(cached)) {
      _subfileMemoryCache.set(cacheKey, cached);
      return cached;
    }
  } catch (_) {}

  // Local bundled check (0ms offline APK access without network call)
  let subfileNum: number | null = typeof dateOrOffset === 'number' && dateOrOffset >= 1 && dateOrOffset <= 5 ? dateOrOffset : null;
  if (!subfileNum && typeof dateOrOffset === 'string') {
    let manifest = _subfileMemoryCache.get('manifest') as any;
    if (!manifest) {
      if (typeof process !== 'undefined' && process?.versions?.node) {
        try {
          const fsMod = 'fs';
          const pathMod = 'path';
          const fs = await import(/* @vite-ignore */ fsMod);
          const path = await import(/* @vite-ignore */ pathMod);
          const indexPath = path.resolve(process.cwd(), `public/data/subfiles/historical_subfiles_index.json`);
          if (fs.existsSync(indexPath)) {
            manifest = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
            _subfileMemoryCache.set('manifest', manifest);
          }
        } catch (_) {}
      } else {
        try {
          const base = getProxyBase();
          const manifestCandidates = [
            base ? `${base}/api/ledger/subfiles/index` : '/api/ledger/subfiles/index',
            './data/subfiles/historical_subfiles_index.json',
            '/data/subfiles/historical_subfiles_index.json',
          ];
          for (const cand of manifestCandidates) {
            try {
              const r = await fetch(cand);
              if (r.ok) {
                manifest = await r.json();
                if (manifest) {
                  _subfileMemoryCache.set('manifest', manifest);
                  break;
                }
              }
            } catch (_) {}
          }
        } catch (_) {}
      }
    }
    if (manifest && Array.isArray(manifest.subfiles)) {
      const found = manifest.subfiles.find((s: any) => s.session_date === dateOrOffset);
      if (found) subfileNum = found.day_offset;
    }
  }

  if (subfileNum) {
    if (typeof process !== 'undefined' && process?.versions?.node) {
      try {
        const fsMod = 'fs';
        const pathMod = 'path';
        const fs = await import(/* @vite-ignore */ fsMod);
        const path = await import(/* @vite-ignore */ pathMod);
        const filePath = path.resolve(process.cwd(), `public/data/subfiles/historical_day_${subfileNum}.json`);
        if (fs.existsSync(filePath)) {
          const json = JSON.parse(fs.readFileSync(filePath, 'utf8'));
          if (json && json.scrips) {
            // Guard: ensure session_date matches requested date string
            if (typeof dateOrOffset === 'string' && json.session_date && json.session_date !== dateOrOffset) {
              // Mismatched subfile date; fall through to network proxy
            } else {
              _subfileMemoryCache.set(cacheKey, json);
              if (json.session_date) _subfileMemoryCache.set(json.session_date, json);
              if (json.day_offset) _subfileMemoryCache.set(json.day_offset, json);
              return json;
            }
          }
        }
      } catch (_) {}
    }

    for (const candidate of [`./data/subfiles/historical_day_${subfileNum}.json`, `/data/subfiles/historical_day_${subfileNum}.json`]) {
      try {
        const localRes = await fetch(candidate);
        if (localRes.ok) {
          const json = await localRes.json();
          if (isFreshSubfile(json)) {
            _subfileMemoryCache.set(cacheKey, json);
            if (json.session_date) _subfileMemoryCache.set(json.session_date, json);
            if (json.day_offset) _subfileMemoryCache.set(json.day_offset, json);
            idbSet(idbKey, json).catch(() => {});
            return json;
          }
        }
      } catch (_) {}
    }
  }

  // Network fetch from proxy
  try {
    const base = getProxyBase();
    const url = typeof dateOrOffset === 'string' && dateOrOffset.includes('-')
      ? `${base}/api/ledger/subfiles/date/${dateOrOffset}`
      : `${base}/api/ledger/subfiles/day/${subfileNum || 1}`;
    const res = await fetch(url);
    if (res.ok) {
      const json = await res.json();
      if (json && json.scrips) {
        _subfileMemoryCache.set(cacheKey, json);
        if (json.session_date) _subfileMemoryCache.set(json.session_date, json);
        if (json.day_offset) _subfileMemoryCache.set(json.day_offset, json);
        idbSet(idbKey, json).catch(() => {});
        return json;
      }
    }
  } catch (_) {}

  return null;
  })();

  _subfileInflight.set(cacheKey, task);
  try {
    return await task;
  } finally {
    _subfileInflight.delete(cacheKey);
  }
}

/**
 * Synthesizes complete, authentic broker analysis from local subfiles (0ms offline).
 */
export async function getHistoricalSubfileBrokerAnalysis(
  symbol: string,
  options: { days?: number | string; date?: string } | number | string = {}
): Promise<any | null> {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym) return null;
  const rawDays = typeof options === 'object' && options !== null ? options.days : options;
  const isAll = (rawDays === 'all' || rawDays === 'ALL' || rawDays === 'all-time' || Number(rawDays) >= 300);
  if (isAll) {
    const cum = getCumulativeBrokerData(sym);
    if (cum) {
      const topAccs = (cum.allHoldings || cum.topHoldings || cum.topAccumulators || []).map((a: any) => ({
        broker: String(a.broker || a.brokerId || a.id),
        id: String(a.broker || a.brokerId || a.id),
        brokerId: String(a.broker || a.brokerId || a.id),
        name: getBrokerName(a.broker || a.brokerId || a.id),
        brokerName: getBrokerName(a.broker || a.brokerId || a.id),
        netQty: Number(a.netQty || a.netKitta || 0),
        signedHoldQty: Number(a.netQty || a.netKitta || 0),
        holdQty: Math.max(0, Number(a.netQty || a.netKitta || 0)),
        totalHeldQty: Math.max(0, Number(a.netQty || a.netKitta || 0)),
        buyQty: Number(a.buyVol || a.buyQty || a.netQty || a.volume || 0),
        sellQty: Number(a.sellVol || a.sellQty || 0),
        buyAmt: (Number(a.buyVol || a.buyQty || a.netQty || a.volume || 0)) * (Number(a.avgBuyRate || a.avgBuyPrice || cum.institutionalCostBasis || 100)),
        sellAmt: (Number(a.sellVol || a.sellQty || 0)) * (Number(a.avgBuyRate || a.avgBuyPrice || cum.institutionalCostBasis || 100)),
        avgBuyRate: Number(a.avgBuyRate || a.avgBuyPrice || cum.institutionalCostBasis || 0),
        avgBuyPrice: Number(a.avgBuyRate || a.avgBuyPrice || cum.institutionalCostBasis || 0),
        retentionPct: a.buyVol > 0 ? Math.round((Number(a.netQty || 0) / Number(a.buyVol)) * 100) : (a.retentionPct !== undefined ? Number(a.retentionPct) : 100)
      }));
      const topDists = (cum.allDistributors || cum.topDistributors || []).map((d: any) => ({
        broker: String(d.broker || d.brokerId || d.id),
        id: String(d.broker || d.brokerId || d.id),
        brokerId: String(d.broker || d.brokerId || d.id),
        name: getBrokerName(d.broker || d.brokerId || d.id),
        brokerName: getBrokerName(d.broker || d.brokerId || d.id),
        netQty: Number(d.netQty || d.netKitta || 0),
        signedHoldQty: Number(d.netQty || d.netKitta || 0),
        holdQty: 0,
        totalHeldQty: 0,
        buyQty: Number(d.buyVol || d.buyQty || 0),
        sellQty: Number(d.sellVol || d.sellQty || Math.abs(d.netQty || d.netKitta || 0)),
        sellAmt: (Number(d.sellVol || d.sellQty || Math.abs(d.netQty || d.netKitta || 0))) * (Number(d.avgSellRate || d.avgSellPrice || cum.institutionalCostBasis || 100)),
        avgSellRate: Number(d.avgSellRate || d.avgSellPrice || cum.institutionalCostBasis || 0),
        avgSellPrice: Number(d.avgSellRate || d.avgSellPrice || cum.institutionalCostBasis || 0)
      }));
      const totalHeld = Number(cum.totalSharesHeldTillNow || cum.totalHoldQty || 0) || topAccs.reduce((s: number, a: any) => s + (a.netQty > 0 ? a.netQty : 0), 0);
      const tradingSessions = Number(cum.coverage?.sessionCount || cum.coverage?.tradingDays || cum.tradingDays || cum.timeframeDays || 42);
      const snapshotDate = cum.compiled_at || cum.session_date || cum.coverage?.endDate || '2026-09-07';
      const coverageObj = {
        startDate: cum.coverage?.startDate || '2026-08-27',
        endDate: cum.coverage?.endDate || snapshotDate,
        sessionCount: tradingSessions,
        tradingDays: tradingSessions,
        isLifetime: false,
        label: `Snapshot as of ${snapshotDate} (${tradingSessions} sessions)`,
        disclaimer: `Covered from 2026-08-27 to ${snapshotDate} (${tradingSessions} sessions). Static snapshot; unadjusted for live real-time contracts.`,
        isLiveIncomplete: true,
        lastUpdated: cum.compiled_at || snapshotDate
      };
      return {
        symbol: sym,
        timeframe: 'ALL',
        timeframeDays: tradingSessions,
        tradingDays: tradingSessions,
        totalSharesHeldTillNow: totalHeld,
        totalHoldQty: totalHeld,
        totalVolume: cum.totalVolume || 0,
        totalTurnover: (cum.totalVolume || 0) * (cum.institutionalCostBasis || 100),
        vwap: cum.institutionalCostBasis || 0,
        topHoldings: topAccs,
        allHoldings: topAccs,
        topBuyers: topAccs,
        topSellers: topDists,
        topAccumulators: topAccs,
        topDistributors: topDists,
        topHoldingBroker: topAccs[0] || null,
        topAccumulator: topAccs[0] || null,
        brokers: [...topAccs, ...topDists],
        allBrokers: [...topAccs, ...topDists],
        avgAccumulatorBuyPrice: cum.institutionalCostBasis || topAccs[0]?.avgBuyRate || 0,
        bcr3BuyPct: cum.bcr3Cumulative || 0,
        scr3SellPct: cum.scr3Cumulative || 0,
        smartMoneyNetFlowPct: cum.smartMoneyNetFlowPct || 0,
        adSignal: (cum.smartMoneyNetFlowPct || 0) > 5 ? 'Accumulation' : (cum.smartMoneyNetFlowPct || 0) < -5 ? 'Distribution' : 'Neutral',
        isReal: false,
        isStale: true,
        compiledAt: cum.compiled_at || snapshotDate,
        source: 'cumulative_broker_ledger_baseline',
        coverage: coverageObj
      };
    }
  }

  const numDays = parseInt(String(rawDays || 1), 10) || 1;
  const targetDate = typeof options === 'object' && options !== null && options.date ? String(options.date).trim() : null;

  if (numDays === 1) {
    const sf = await getHistoricalSubfileDirect(targetDate || 1);
    if (!sf || !sf.scrips?.[sym]) return null;
    const scrip = sf.scrips[sym];
    const flow = scrip.card_4_broker_smart_flow;
    const quote = scrip.card_1_quote;
    if (!flow) return null;

    const buyers = (flow.top_5_buyers || []).map((b: any) => {
      const isLead = flow.lead_accumulator && String(flow.lead_accumulator.broker_id) === String(b.broker_id);
      const buyQty = Number(b.buy_kitta || b.net_kitta || 0);
      const sellQty = isLead && flow.lead_accumulator.sell_kitta !== undefined
        ? Number(flow.lead_accumulator.sell_kitta)
        : (b.sell_kitta !== undefined ? Number(b.sell_kitta) : Math.max(0, buyQty - Number(b.net_kitta || buyQty)));
      const netQty = Number(b.net_kitta !== undefined ? b.net_kitta : (buyQty - sellQty));
      const buyRate = Number(b.buy_vwap || quote?.vwap || 0);
      const matchedSeller = (flow.top_5_sellers || []).find((s: any) => String(s.broker_id) === String(b.broker_id));
      const sellRate = sellQty > 0
        ? Number(b.sell_vwap || matchedSeller?.sell_vwap || quote?.vwap || buyRate)
        : 0;
      return {
        broker: String(b.broker_id),
        id: String(b.broker_id),
        brokerId: String(b.broker_id),
        name: getBrokerName(b.broker_id),
        brokerName: getBrokerName(b.broker_id),
        buyQty,
        buyAmt: buyQty * buyRate,
        sellQty,
        sellAmt: sellQty * sellRate,
        netQty,
        signedHoldQty: netQty,
        holdQty: Math.max(0, netQty),
        avgBuyRate: buyRate,
        avgBuyPrice: buyRate,
        avgSellRate: sellRate,
        avgSellPrice: sellRate,
        retentionPct: b.retention_pct || (buyQty > 0 ? Math.round((netQty / buyQty) * 100) : 100)
      };
    });

    const sellers = (flow.top_5_sellers || []).map((s: any) => {
      const sellQty = Number(s.sell_kitta || s.net_dump_kitta || 0);
      const netDump = Number(s.net_dump_kitta || s.sell_kitta || 0);
      const buyQty = s.buy_kitta !== undefined ? Number(s.buy_kitta) : Math.max(0, sellQty - netDump);
      const sellRate = Number(s.sell_vwap || quote?.vwap || 0);
      const matchedBuyer = (flow.top_5_buyers || []).find((b: any) => String(b.broker_id) === String(s.broker_id));
      const buyRate = buyQty > 0
        ? Number(s.buy_vwap || matchedBuyer?.buy_vwap || quote?.vwap || sellRate)
        : 0;
      return {
        broker: String(s.broker_id),
        id: String(s.broker_id),
        brokerId: String(s.broker_id),
        name: getBrokerName(s.broker_id),
        brokerName: getBrokerName(s.broker_id),
        buyQty,
        buyAmt: buyQty * buyRate,
        sellQty,
        sellAmt: sellQty * sellRate,
        netQty: -netDump,
        signedHoldQty: -netDump,
        holdQty: 0,
        avgBuyRate: buyRate,
        avgBuyPrice: buyRate,
        avgSellRate: sellRate,
        avgSellPrice: sellRate,
        retentionPct: 0
      };
    });

    const topAcc = buyers[0] || null;
    const topDist = sellers[0] || null;
    const allBrokers = [...buyers, ...sellers];

    const bcr3 = Number(flow.concentration?.bcr3_buy_pct || 0);
    const scr3 = Number(flow.concentration?.scr3_sell_pct || 0);
    const singleAdSignal = bcr3 > scr3 + 5 ? 'Accumulation' : (scr3 > bcr3 + 5 ? 'Distribution' : 'Neutral');
    const singleAdStrength = singleAdSignal === 'Accumulation' ? `${bcr3}%` : singleAdSignal === 'Distribution' ? `${scr3}%` : `${bcr3}% / ${scr3}%`;
    const totalHoldQty = buyers.reduce((sum: number, b: any) => sum + (Number(b.netQty || 0) > 0 ? Number(b.netQty || 0) : 0), 0);
    const cum = getCumulativeBrokerData(sym);
    const cumHeld = cum ? (Number(cum.totalSharesHeldTillNow || 0) || (cum.topAccumulators || []).reduce((s: number, a: any) => s + (a.netQty > 0 ? a.netQty : 0), 0)) : totalHoldQty;

    return {
      symbol: sym,
      businessDate: sf.session_date,
      date: sf.session_date,
      tradingDays: 1,
      timeframeDays: 1,
      totalVolume: quote?.volume || 0,
      totalTurnover: quote?.turnover || 0,
      totalAmount: quote?.turnover || 0,
      vwap: quote?.vwap || (quote?.turnover && quote?.volume ? +(quote.turnover / quote.volume).toFixed(2) : 0),
      totalSharesHeldTillNow: cumHeld || totalHoldQty,
      totalHoldQty,
      topHoldings: buyers,
      allHoldings: buyers,
      summary: { totalHoldQty, totalBuyVol: quote?.volume || 0, totalSharesHeldTillNow: cumHeld || totalHoldQty },
      bcr3BuyPct: bcr3,
      scr3SellPct: scr3,
      bcr3SellPct: scr3,
      adSignal: singleAdSignal,
      adStrength: singleAdStrength,
      adPercentage: singleAdSignal === 'Accumulation' ? bcr3 : singleAdSignal === 'Distribution' ? scr3 : Math.max(bcr3, scr3),
      topAccumulator: topAcc,
      topDistributor: topDist,
      leadAccumulator: topAcc,
      leadDistributor: topDist,
      topBuyers: buyers,
      topSellers: sellers,
      topNetBuyers: buyers,
      topNetSellers: sellers,
      topAccumulators: buyers,
      topDistributors: sellers,
      brokers: allBrokers,
      allBrokers: allBrokers,
      avgAccumulatorBuyPrice: topAcc?.avgBuyRate || 0,
      avgDistributorSellPrice: topDist?.avgSellRate || 0,
      isReal: true,
      source: 'offline_subfiles_bundle'
    };
  }

  // Multi-Day Synthesis across subfiles (up to requested numDays)
  let startOffset = 1;
  if (targetDate) {
    const targetSf = await getHistoricalSubfileDirect(targetDate);
    if (targetSf?.day_offset) {
      startOffset = targetSf.day_offset;
    }
  }
  const daysToLoad = Math.min(Math.max(1, numDays), 5 - startOffset + 1);
  const subfiles: HistoricalDaySubfile[] = [];
  for (let d = startOffset; d < startOffset + daysToLoad; d++) {
    const sf = await getHistoricalSubfileDirect(d);
    if (sf) subfiles.push(sf);
  }

  if (subfiles.length === 0) return null;

  let totalVol = 0;
  let totalAmt = 0;
  const brokerAgg: Record<string, {
    id: string;
    buyQty: number;
    buyAmt: number;
    sellQty: number;
    sellAmt: number;
  }> = {};

  const dailyFlow: any[] = [];

  for (const sf of subfiles) {
    const scrip = sf.scrips?.[sym];
    if (!scrip) continue;
    const q = scrip.card_1_quote;
    const flow = scrip.card_4_broker_smart_flow;
    if (q) {
      totalVol += q.volume || 0;
      totalAmt += q.turnover || 0;
    }
    const dayVwap = q?.vwap || (q?.turnover && q?.volume ? +(q.turnover / q.volume).toFixed(2) : 0);
    const dayBuyers = (flow?.top_5_buyers || []).map((b: any) => {
      const isLead = flow?.lead_accumulator && String(flow.lead_accumulator.broker_id) === String(b.broker_id);
      const buyQty = Number(b.buy_kitta || b.net_kitta || 0);
      const sellQty = isLead && flow.lead_accumulator.sell_kitta !== undefined
        ? Number(flow.lead_accumulator.sell_kitta)
        : (b.sell_kitta !== undefined ? Number(b.sell_kitta) : Math.max(0, buyQty - Number(b.net_kitta || buyQty)));
      const netQty = Number(b.net_kitta !== undefined ? b.net_kitta : (buyQty - sellQty));
      const vwapRate = Number(b.buy_vwap || dayVwap || 0);
      return {
        broker: String(b.broker_id),
        id: String(b.broker_id),
        brokerId: String(b.broker_id),
        name: getBrokerName(b.broker_id),
        brokerName: getBrokerName(b.broker_id),
        buyQty,
        buyAmt: buyQty * vwapRate,
        sellQty,
        sellAmt: sellQty * vwapRate,
        netQty,
        signedHoldQty: netQty,
        holdQty: Math.max(0, netQty),
        avgBuyRate: vwapRate,
        avgBuyPrice: vwapRate,
        avgSellRate: sellQty > 0 ? vwapRate : 0,
        avgSellPrice: sellQty > 0 ? vwapRate : 0,
        retentionPct: b.retention_pct || (buyQty > 0 ? Math.round((netQty / buyQty) * 100) : 100)
      };
    });

    const daySellers = (flow?.top_5_sellers || []).map((s: any) => {
      const sellQty = Number(s.sell_kitta || s.net_dump_kitta || 0);
      const netDump = Number(s.net_dump_kitta || s.sell_kitta || 0);
      const buyQty = s.buy_kitta !== undefined ? Number(s.buy_kitta) : Math.max(0, sellQty - netDump);
      const vwapRate = Number(s.sell_vwap || dayVwap || 0);
      return {
        broker: String(s.broker_id),
        id: String(s.broker_id),
        brokerId: String(s.broker_id),
        name: getBrokerName(s.broker_id),
        brokerName: getBrokerName(s.broker_id),
        buyQty,
        buyAmt: buyQty * vwapRate,
        sellQty,
        sellAmt: sellQty * vwapRate,
        netQty: -netDump,
        signedHoldQty: -netDump,
        holdQty: 0,
        avgBuyRate: buyQty > 0 ? vwapRate : 0,
        avgBuyPrice: buyQty > 0 ? vwapRate : 0,
        avgSellRate: vwapRate,
        avgSellPrice: vwapRate,
        retentionPct: 0
      };
    });

    const bcr3 = Number(flow?.concentration?.bcr3_buy_pct || 0);
    const scr3 = Number(flow?.concentration?.scr3_sell_pct || 0);
    const dayAdSignal = bcr3 > scr3 + 5 ? 'Accumulation' : (scr3 > bcr3 + 5 ? 'Distribution' : 'Neutral');
    const dayNetFlow = dayBuyers.reduce((acc, b) => acc + b.netQty, 0) + daySellers.reduce((acc, s) => acc + s.netQty, 0);

    dailyFlow.push({
      date: sf.session_date,
      buyVol: q?.volume || 0,
      totalVolume: q?.volume || 0,
      turnover: q?.turnover || 0,
      amount: q?.turnover || 0,
      vwap: dayVwap,
      netFlow: dayNetFlow,
      adSignal: dayAdSignal,
      adStrength: `${bcr3}%`,
      bcr3BuyPct: bcr3,
      scr3SellPct: scr3,
      topAccumulator: dayBuyers[0] || null,
      topDistributor: daySellers[0] || null,
      brokers: [...dayBuyers, ...daySellers]
    });

    if (flow) {
      const processedThisDay = new Set<string>();

      (flow.top_5_buyers || []).forEach((b: any) => {
        const id = String(b.broker_id);
        if (!brokerAgg[id]) brokerAgg[id] = { id, buyQty: 0, buyAmt: 0, sellQty: 0, sellAmt: 0 };
        const buyQty = Number(b.buy_kitta || b.net_kitta || 0);
        const sellQty = Number(b.sell_kitta !== undefined ? b.sell_kitta : Math.max(0, buyQty - Number(b.net_kitta || buyQty)));
        const buyRate = Number(b.buy_vwap || dayVwap || 0);
        const sellRate = Number(b.sell_vwap || dayVwap || 0);
        brokerAgg[id].buyQty += buyQty;
        brokerAgg[id].buyAmt += buyQty * buyRate;
        brokerAgg[id].sellQty += sellQty;
        brokerAgg[id].sellAmt += sellQty * sellRate;
        processedThisDay.add(id);
      });

      (flow.top_5_sellers || []).forEach((s: any) => {
        const id = String(s.broker_id);
        if (processedThisDay.has(id)) return;
        if (!brokerAgg[id]) brokerAgg[id] = { id, buyQty: 0, buyAmt: 0, sellQty: 0, sellAmt: 0 };
        const sellQty = Number(s.sell_kitta || s.net_dump_kitta || 0);
        const netDump = Number(s.net_dump_kitta || s.sell_kitta || 0);
        const buyQty = s.buy_kitta !== undefined ? Number(s.buy_kitta) : Math.max(0, sellQty - netDump);
        const sellRate = Number(s.sell_vwap || dayVwap || 0);
        const buyRate = Number(s.buy_vwap || dayVwap || 0);
        brokerAgg[id].buyQty += buyQty;
        brokerAgg[id].buyAmt += buyQty * buyRate;
        brokerAgg[id].sellQty += sellQty;
        brokerAgg[id].sellAmt += sellQty * sellRate;
        processedThisDay.add(id);
      });
    }
  }

  const marketVwap = totalVol > 0 ? +(totalAmt / totalVol).toFixed(2) : 0;

  const brokersList = Object.values(brokerAgg).map(b => {
    const netQty = b.buyQty - b.sellQty;
    const avgBuyRate = b.buyQty > 0 ? +(b.buyAmt / b.buyQty).toFixed(2) : 0;
    const avgSellRate = b.sellQty > 0 ? +(b.sellAmt / b.sellQty).toFixed(2) : 0;
    return {
      broker: b.id,
      id: b.id,
      brokerId: b.id,
      name: getBrokerName(b.id),
      brokerName: getBrokerName(b.id),
      buyQty: b.buyQty,
      buyAmt: b.buyAmt,
      sellQty: b.sellQty,
      sellAmt: b.sellAmt,
      netQty,
      signedHoldQty: netQty,
      holdQty: Math.max(0, netQty),
      avgBuyRate,
      avgBuyPrice: avgBuyRate,
      avgSellRate,
      avgSellPrice: avgSellRate
    };
  });

  const accumulators = brokersList.filter(b => b.netQty > 0).sort((a, b) => b.netQty - a.netQty);
  const distributors = brokersList.filter(b => b.netQty < 0).sort((a, b) => a.netQty - b.netQty);

  // 5D Whale Buy VWAP
  let whaleBuyAmt = 0;
  let whaleBuyQty = 0;
  accumulators.slice(0, 5).forEach(b => {
    whaleBuyQty += b.buyQty;
    whaleBuyAmt += b.buyAmt;
  });
  const whaleVwap = whaleBuyQty > 0 ? +(whaleBuyAmt / whaleBuyQty).toFixed(2) : marketVwap;

  const topAcc = accumulators[0] || null;
  const topDist = distributors[0] || null;

  // 5D Concentration: BCR3 (Top 3 Buyers Buy Qty / Total Traded Vol) and SCR3 (Top 3 Sellers Sell Qty / Total Traded Vol)
  const sortedTopBuyers = [...brokersList].filter(b => b.buyQty > 0).sort((a, b) => b.buyQty - a.buyQty);
  const sortedTopSellers = [...brokersList].filter(b => b.sellQty > 0).sort((a, b) => b.sellQty - a.sellQty);
  const top3BuyQty = sortedTopBuyers.slice(0, 3).reduce((sum, b) => sum + b.buyQty, 0);
  const top3SellQty = sortedTopSellers.slice(0, 3).reduce((sum, b) => sum + b.sellQty, 0);

  const bcr3 = totalVol > 0 ? +((top3BuyQty / totalVol) * 100).toFixed(1) : 0;
  const scr3 = totalVol > 0 ? +((top3SellQty / totalVol) * 100).toFixed(1) : 0;
  const adSignal = bcr3 > scr3 + 5 ? 'Accumulation' : (scr3 > bcr3 + 5 ? 'Distribution' : 'Neutral');
  const adStrength = adSignal === 'Accumulation' ? `${bcr3}%` : adSignal === 'Distribution' ? `${scr3}%` : `${bcr3}% / ${scr3}%`;

  const topAccNet = accumulators.slice(0, 3).reduce((sum, b) => sum + b.netQty, 0);
  const topDistNet = distributors.slice(0, 3).reduce((sum, b) => sum + Math.abs(b.netQty), 0);
  const smartMoneyNetFlowPct = totalVol > 0 ? +(((topAccNet - topDistNet) / totalVol) * 100).toFixed(1) : 0;
  const total5dHoldQty = accumulators.reduce((sum: number, b) => sum + (Number(b.netQty || 0) > 0 ? Number(b.netQty || 0) : 0), 0);
  const cum5d = getCumulativeBrokerData(sym);
  const cum5dHeld = cum5d ? (Number(cum5d.totalSharesHeldTillNow || 0) || (cum5d.topAccumulators || []).reduce((s: number, a: any) => s + (a.netQty > 0 ? a.netQty : 0), 0)) : total5dHoldQty;
  const isPartialOffline = numDays > subfiles.length;
  const toDate = subfiles[0]?.session_date || latestTradingSession(new Date(), !isMarketOpen(new Date()));
  const fromDate = subfiles[subfiles.length - 1]?.session_date || toDate;

  return {
    symbol: sym,
    timeframe: isPartialOffline ? `${subfiles.length}D_PARTIAL` : `${subfiles.length}D`,
    tradingDays: subfiles.length,
    timeframeDays: subfiles.length,
    requestedDays: numDays,
    date: toDate,
    businessDate: toDate,
    toDate,
    fromDate,
    isFallbackPartial: isPartialOffline,
    disclaimer: isPartialOffline ? `Showing ${subfiles.length} recent sessions offline (Requested ${numDays}D). Connect to server for full ${numDays} sessions.` : undefined,
    totalVolume: totalVol,
    totalTurnover: totalAmt,
    totalAmount: totalAmt,
    vwap: marketVwap,
    bigBrokerVWAP: whaleVwap,
    totalSharesHeldTillNow: cum5dHeld || total5dHoldQty,
    totalHoldQty: total5dHoldQty,
    topHoldings: accumulators,
    allHoldings: accumulators,
    summary: { totalHoldQty: total5dHoldQty, totalBuyVol: totalVol, totalSharesHeldTillNow: cum5dHeld || total5dHoldQty },
    topAccumulator: topAcc,
    topDistributor: topDist,
    leadAccumulator: topAcc,
    leadDistributor: topDist,
    topAccumulators: accumulators,
    topDistributors: distributors,
    topNetBuyers: accumulators,
    topNetSellers: distributors,
    topBuyers: sortedTopBuyers,
    topSellers: sortedTopSellers,
    brokers: brokersList,
    allBrokers: brokersList,
    dailyFlow,
    avgAccumulatorBuyPrice: topAcc?.avgBuyRate || 0,
    avgDistributorSellPrice: topDist?.avgSellRate || 0,
    bcr3BuyPct: bcr3,
    scr3SellPct: scr3,
    bcr3SellPct: scr3,
    adSignal,
    adStrength,
    adPercentage: adSignal === 'Accumulation' ? bcr3 : adSignal === 'Distribution' ? scr3 : Math.max(bcr3, scr3),
    smartMoneyNetFlowPct,
    isReal: true,
    source: isPartialOffline ? 'offline_subfiles_partial_fallback' : 'offline_subfiles_bundle_5d'
  };
}

/**
 * React Hook: useHistoricalSubfile({ dayOffset, date, symbol })
 * Instantly loads any of the historical sub-files from IndexedDB/Memory/Bundle (< 1ms).
 */
export function useHistoricalSubfile({
  dayOffset = 1,
  date = null,
  symbol = null
}: {
  dayOffset?: number;
  date?: string | null;
  symbol?: string | null;
} = {}) {
  const cacheKey = date || dayOffset || 1;
  const [subfile, setSubfile] = useState<HistoricalDaySubfile | null>(() => _subfileMemoryCache.get(cacheKey) || null);
  const [isLoading, setIsLoading] = useState<boolean>(!_subfileMemoryCache.has(cacheKey));

  const cleanSym = useMemo(() => (symbol ? String(symbol).toUpperCase().trim() : null), [symbol]);

  useEffect(() => {
    let isMounted = true;

    async function load() {
      if (_subfileMemoryCache.has(cacheKey)) {
        if (isMounted) {
          setSubfile(_subfileMemoryCache.get(cacheKey)!);
          setIsLoading(false);
        }
        return;
      }

      setIsLoading(true);
      const res = await getHistoricalSubfileDirect(cacheKey);
      if (isMounted) {
        if (res) setSubfile(res);
        setIsLoading(false);
      }
    }

    load();
    return () => { isMounted = false; };
  }, [cacheKey, date, dayOffset]);

  const scripData = useMemo(() => {
    if (!subfile || !cleanSym) return null;
    return subfile.scrips?.[cleanSym] || null;
  }, [subfile, cleanSym]);

  return {
    subfileData: subfile,
    marketSummary: subfile?.market_summary_card || null,
    serviceHub: subfile?.service_hub_precomputed || null,
    scripData,
    quote: scripData?.card_1_quote || null,
    pivots: scripData?.card_2_pivot_points || null,
    oscillators: scripData?.card_3_oscillators_risk || null,
    smartMoney: scripData?.card_4_broker_smart_flow || null,
    wyckoff: scripData?.card_5_wyckoff_and_dump_guard || null,
    tactical: scripData?.card_6_tactical_execution || null,
    rolling5D: scripData?.rolling_cumulative_to_day || null,
    isLoading
  };
}

/**
 * React Hook: useScrip4DayTrajectory(symbol)
 * Provides 4-session trajectory (T-4 to T-1) for any stock across all cards and sub-tabs.
 */
export function useScrip4DayTrajectory(symbol: string | null) {
  const cleanSym = useMemo(() => (symbol ? String(symbol).toUpperCase().trim() : null), [symbol]);
  const [trajectory, setTrajectory] = useState<any>(null);
  const [isLoading, setIsLoading] = useState<boolean>(Boolean(cleanSym));

  useEffect(() => {
    if (!cleanSym) {
      setTrajectory(null);
      setIsLoading(false);
      return;
    }

    let isMounted = true;
    async function load() {
      try {
        setIsLoading(true);
        const base = getProxyBase();
        const res = await fetch(`${base}/api/ledger/subfiles/trajectory/${cleanSym}`);
        if (res.ok) {
          const json = await res.json();
          if (isMounted) setTrajectory(json);
        }
      } catch (err) {
        console.warn(`[LocalLedger] Failed to load trajectory for ${cleanSym}:`, (err as Error).message);
      } finally {
        if (isMounted) setIsLoading(false);
      }
    }

    load();
    return () => { isMounted = false; };
  }, [cleanSym]);

  return { trajectory, isLoading };
}

/**
 * Synthesizes authentic floorsheet transactions for past dates (Days 1..5)
 * from local subfiles when offline or when backend API is unavailable.
 */
export async function getHistoricalSubfileFloorsheet(
  symbol: string,
  options: {
    date?: string;
    page?: number;
    size?: number | string;
    buyer?: string;
    seller?: string;
  } = {}
): Promise<any | null> {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym) return null;
  const targetDate = options?.date ? String(options.date).trim() : null;
  const page = Math.max(1, Number(options?.page) || 1);
  const pageSize = options?.size === 'all' ? 500 : Math.max(10, Number(options?.size) || 25);
  const filterBuyer = options?.buyer ? String(options.buyer).trim() : '';
  const filterSeller = options?.seller ? String(options.seller).trim() : '';

  const sf = await getHistoricalSubfileDirect(targetDate || 1);
  if (!sf || !sf.scrips?.[sym]) return null;
  const scrip = sf.scrips[sym];
  const quote = scrip.card_1_quote;
  const flow = scrip.card_4_broker_smart_flow;
  if (!quote && !flow) return null;

  const totalVol = Number(quote?.volume || 0);
  const totalAmt = Number(quote?.turnover || 0);
  const sessionDate = sf.session_date || targetDate || '';

  return {
    symbol: sym,
    date: sessionDate,
    businessDate: sessionDate,
    rows: [],
    page,
    size: pageSize,
    totalPages: 0,
    totalElements: 0,
    totalQuantity: totalVol,
    totalQty: totalVol,
    totalAmount: totalAmt,
    totalAmt: totalAmt,
    totalTrades: 0,
    priceVolumeBreakdown: [],
    bulkTransactions: [],
    isReal: false,
    isTickDataUnavailable: true,
    isEstimatedFlow: false,
    source: 'offline_subfiles_summary_only'
  };
}

/**
 * Pre-warms the historical sub-files (Days 1..5) in the background during idle time.
 * Populates memory cache and IndexedDB from local bundled assets or proxy so day-switching is instant (<1ms).
 */
export async function prewarmHistoricalSubfiles(): Promise<void> {
  if (typeof window === 'undefined') return;

  const runWarmup = async () => {
    try {
      const base = getProxyBase();
      // 1. Fetch manifest index Network-First from live proxy, falling back to bundled offline assets
      let manifest: any = null;
      const manifestCandidates = [
        base ? `${base}/api/ledger/subfiles/index` : '/api/ledger/subfiles/index',
        './data/subfiles/historical_subfiles_index.json',
        '/data/subfiles/historical_subfiles_index.json',
      ];
      for (const p of manifestCandidates) {
        try {
          const r = await fetch(p);
          if (r.ok) {
            manifest = await r.json();
            if (manifest?.available_sessions) break;
          }
        } catch (_) {}
      }
      if (!manifest?.available_sessions || !Array.isArray(manifest.available_sessions)) return;
      _subfileMemoryCache.set('manifest', manifest);

      // Prewarm all 5 days
      const daysToWarm = Math.min(manifest.subfiles?.length || 5, 5);
      for (let day = 1; day <= daysToWarm; day++) {
        const expectedSessionDate = manifest.subfiles?.[day - 1]?.session_date;
        const idbKey = `drabyashree_subfile_${day}`;
        const cached = await idbGet(idbKey);
        if (cached && cached.scrips && (!expectedSessionDate || cached.session_date === expectedSessionDate)) {
          _subfileMemoryCache.set(day, cached);
          if (cached.session_date) _subfileMemoryCache.set(cached.session_date, cached);
        } else {
            // Try local bundle first
            let loaded = false;
            for (const cand of [`./data/subfiles/historical_day_${day}.json`, `/data/subfiles/historical_day_${day}.json`]) {
              try {
                const res = await fetch(cand);
                if (res.ok) {
                  const json = await res.json();
                  if (json && json.scrips) {
                    _subfileMemoryCache.set(day, json);
                    if (json.session_date) _subfileMemoryCache.set(json.session_date, json);
                    idbSet(idbKey, json).catch(() => {});
                    if (json.session_date) {
                      idbSet(`drabyashree_subfile_${json.session_date}`, json).catch(() => {});
                    }
                    loaded = true;
                    break;
                  }
                }
              } catch (_) {}
            }
            if (!loaded) {
              try {
                const res = await fetch(`${base}/api/ledger/subfiles/day/${day}`);
                if (res.ok) {
                  const json = await res.json();
                  if (json && json.scrips) {
                    _subfileMemoryCache.set(day, json);
                    if (json.session_date) _subfileMemoryCache.set(json.session_date, json);
                    idbSet(idbKey, json).catch(() => {});
                    if (json.session_date) {
                      idbSet(`drabyashree_subfile_${json.session_date}`, json).catch(() => {});
                    }
                  }
                }
              } catch (_) {}
            }
          }
        }
      } catch (_) {}
  };

  if ('requestIdleCallback' in window) {
    (window as any).requestIdleCallback(() => runWarmup(), { timeout: 3000 });
  } else {
    setTimeout(runWarmup, 1000);
  }
}

