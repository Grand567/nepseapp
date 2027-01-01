import React, { useState, useEffect, useRef, useCallback } from 'react';
import { 
  Plus, Trash2, ArrowUpRight, ArrowDownRight, Briefcase, PlusCircle, MinusCircle, 
  ShieldCheck, Layers, BookOpen, Sparkles, X, Loader2, RefreshCw, Key, Lock, 
  HelpCircle, ExternalLink, ArrowRight, ShieldAlert, CheckCircle2, Edit3, Check,
  Search, TrendingUp, TrendingDown, Filter, Target, Activity, Flame, Trophy, AlertTriangle, Clock,
  AlertCircle, Upload, FileText, CheckCheck, Percent, Bell
} from 'lucide-react';
import { calculateBuyDetails, calculateSellDetails, sanitizeMeroShareHoldings, guessScripBasePrice, getCustomWaccMap, setScripCustomWacc, saveCustomWaccMap, applyDiscoveredWaccMap, classifyHoldingActionSignal, stripHoldingForStorage, safeStorageSetItem, parseBrokerTradeBook } from '../utils/calculations';
import { getProxyBase, fetchAvailableTradingDates } from '../utils/liveData';
import { syncUserDataToCloud, getCurrentAuthToken, ensureSyncSessionToken } from '../utils/firebase';
import {
  buildPortfolioAuthHeaders,
  fetchTrackedHoldings,
  toggleHoldingTelegramTracking,
  syncAllHoldingsToTelegram
} from '../utils/portfolioTrackingApi';
import { loadEncryptedUserProfiles, saveEncryptedUserProfiles } from '../utils/profileVaultStorage';
import { pullMeroShareLivePortfolio, authenticateMeroShare, MEROSHARE_DP_LIST, pullMeroShareWaccBatch, classifyWaccSyncFailure, normalizeScripSymbol, parseMeroShareCsv } from '../services/meroShareService';
import { Capacitor } from '@capacitor/core';
import { DEFAULT_AI_KEY, callGlmAi, generateNepseAiContent } from '../services/aiService';
import { syncCapitalWithPortfolio } from '../utils/dynamicCapitalEngine';
import { triggerHaptic } from '../utils/haptics';
import { formatNptDateIso } from '../utils/nepseCalendar';

/**
 * Safe markdown renderer — only handles **bold** and newlines.
 * Avoids dangerouslySetInnerHTML to prevent XSS from AI output.
 */
function SafeMarkdown({ text }) {
  if (!text) return null;
  const lines = text.split('\n');
  return (
    <div style={{ whiteSpace: 'pre-wrap', fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>
      {lines.map((line, li) => {
        // Split on **bold** markers
        const parts = line.split(/\*\*(.*?)\*\*/g);
        return (
          <React.Fragment key={li}>
            {parts.map((part, pi) =>
              pi % 2 === 1
                ? <strong key={pi} style={{ color: 'var(--text-primary)' }}>{part}</strong>
                : <span key={pi}>{part}</span>
            )}
            {li < lines.length - 1 && <br />}
          </React.Fragment>
        );
      })}
    </div>
  );
}

// Robust helper to safely fetch and parse JSON, handling WAF HTML blocks and timeout errors
const safeFetchJson = async (url, options = {}) => {
  let res;
  try {
    res = await fetch(url, options);
  } catch (networkErr) {
    throw new Error('Network error: Could not reach the server. Check your internet connection.');
  }

  // Always read as text first, then try to parse as JSON
  let text;
  try {
    text = await res.text();
  } catch (_) {
    throw new Error(`Could not read server response (status ${res.status}).`);
  }

  // Try JSON parse regardless of content-type
  let json;
  try {
    json = JSON.parse(text);
  } catch (_) {
    // Not valid JSON — detect WAF/HTML blocks
    const lower = text.toLowerCase();
    if (lower.includes('request rejected') || lower.includes('<html') || lower.includes('access denied') || lower.includes('forbidden')) {
      throw new Error('MeroShare security firewall or proxy returned an HTML error page. Please try again in a moment.');
    }
    if (!res.ok) {
      throw new Error(`Proxy server returned status ${res.status}. The server may be temporarily down or overloaded.`);
    }
    throw new Error(`Server returned non-JSON response (status ${res.status}). The proxy may be down.`);
  }

  // If HTTP error, throw with the message from the JSON body
  if (!res.ok) {
    throw new Error(json.message || `Request failed with status ${res.status}`);
  }
  return json;
};

// Automatically resolve MeroShare clientId (DP ID)
const getRealClientId = async (boid, dpCode) => {
  try {
    const isNative = Capacitor.isNativePlatform();
    // ✅ FIXED: On web always use proxy to avoid CORS errors with CDSC
    // On native, direct CDSC is fine (OkHttp/URLSession bypass CORS)
    const proxyBase = getProxyBase();

    let dpData;
    if (isNative) {
      const res = await fetch('https://backend.cdsc.com.np/api/meroShare/capital/');
      const json = await res.json();
      dpData = json || [];
    } else {
      const json = await safeFetchJson(`${proxyBase}/api/meroshare/dp-list`);
      dpData = json.success ? json.data : [];
    }

    if (dpData && dpData.length > 0) {
      // DP Matching Strategy
      const fullBoidPrefix = boid.substring(0, 8); // e.g. "12010600"
      const shortBoidPrefix = boid.substring(3, 8); // e.g. "10600"

      // 1. Match by full 8-digit DP code in CDSC list
      const matchedByFullCode = dpData.find(dp => dp.code === fullBoidPrefix);
      if (matchedByFullCode) return matchedByFullCode.id;

      // 2. Fallback: match by short 5-digit prefix (e.g. "10600")
      const matchedByShortCode = dpData.find(dp => 
        dp.code === shortBoidPrefix || 
        (dp.code && dp.code.includes(shortBoidPrefix))
      );
      if (matchedByShortCode) return matchedByShortCode.id;
    }
  } catch (err) {
    console.error("Failed to map DP list:", err);
  }
  const mockDp = (MEROSHARE_DP_LIST || []).find(dp => dp.code === dpCode);
  if (mockDp) {
    const idMatch = mockDp.name.match(/\((\d+)\)/);
    if (idMatch) return parseInt(idMatch[1]);
  }
  return 101;
};

export default function Portfolio({ marketStocks: rawMarketStocks, stocks: altStocks, allStocks: altAllStocks, apiStatus = 'live', userId = 'local', userEmail = '', onSelectStock, onSwitchToAccounts, onSwitchToSimulator }) {
  const marketStocks = Array.isArray(rawMarketStocks) ? rawMarketStocks : (Array.isArray(altStocks) ? altStocks : (Array.isArray(altAllStocks) ? altAllStocks : []));

  const [transactions, setTransactions] = useState([]);
  const [meroshareProfiles, setMeroshareProfiles] = useState([]);
  const [showAddForm, setShowAddForm] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showKeyModal, setShowKeyModal] = useState(false);
  const [customSyncKey, setCustomSyncKey] = useState(() => {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem('nepse_portfolio_key') || '';
    }
    return '';
  });
  const [keySaveMsg, setKeySaveMsg] = useState(null);
  const [importRawText, setImportRawText] = useState('');
  const [importParsedItems, setImportParsedItems] = useState(null);
  const [importStatusMsg, setImportStatusMsg] = useState(null);
  const [importFormatTab, setImportFormatTab] = useState('tms'); // 'tms' | 'meroshare' | 'csv'
  const [selectedImportProfileIndex, setSelectedImportProfileIndex] = useState(0);
  const [activeView, setActiveView] = useState('consolidated'); // 'consolidated', 'meroshare', 'manual'
  const [valuationMode, setValuationMode] = useState('prevClose'); // 'prevClose' (MeroShare Official default), 'ltp', 'live'
  const [valuationDate, setValuationDate] = useState('');
  const [availableValuationDates, setAvailableValuationDates] = useState([]);
  const [historicalPriceMap, setHistoricalPriceMap] = useState({});
  const [allocationView, setAllocationView] = useState('stock'); // 'stock', 'sector'
  const [searchQuery, setSearchQuery] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const searchDebounceRef = useRef(null);

  const handleSearchChange = useCallback((val) => {
    setSearchInput(val);
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => {
      React.startTransition(() => {
        setSearchQuery(val);
      });
    }, 35);
  }, []);

  const clearSearch = useCallback(() => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    setSearchInput('');
    React.startTransition(() => {
      setSearchQuery('');
    });
  }, []);

  const [syncingTelegram, setSyncingTelegram] = useState(false);
  const [telegramSyncMsg, setTelegramSyncMsg] = useState(null);
  const [telegramSyncTone, setTelegramSyncTone] = useState('info');
  const [telegramSyncNeedsAuth, setTelegramSyncNeedsAuth] = useState(false);
  const [togglingSymbol, setTogglingSymbol] = useState(null);
  const [trackedSymbols, setTrackedSymbols] = useState(new Set());
  const [trackedMap, setTrackedMap] = useState({});
  const telegramToastTimerRef = useRef(null);

  const showTelegramToast = useCallback((message, { tone = 'info', needsAuth = false, durationMs = 5000 } = {}) => {
    setTelegramSyncMsg(message);
    setTelegramSyncTone(tone);
    setTelegramSyncNeedsAuth(Boolean(needsAuth));
    if (telegramToastTimerRef.current) clearTimeout(telegramToastTimerRef.current);
    if (durationMs > 0) {
      telegramToastTimerRef.current = setTimeout(() => {
        setTelegramSyncMsg(null);
        setTelegramSyncNeedsAuth(false);
      }, durationMs);
    }
  }, []);

  // Helper to attach per-user or configured portfolio authorization headers
  const getPortfolioAuthHeaders = () => buildPortfolioAuthHeaders({ getCurrentAuthToken, ensureSyncSessionToken });

  // Fetch currently tracked holdings / available valuation dates on mount
  useEffect(() => {
    let active = true;
    fetchAvailableTradingDates()
      .then((list) => {
        if (active && Array.isArray(list) && list.length > 0) {
          setAvailableValuationDates(list);
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!valuationDate) {
      setHistoricalPriceMap({});
      return;
    }
    let active = true;
    setHistoricalPriceMap({});
    const proxyBase = getProxyBase();
    fetch(`${proxyBase}/api/today-prices?date=${encodeURIComponent(valuationDate)}`)
      .then((r) => r.json())
      .then((json) => {
        if (!active) return;
        const rows = Array.isArray(json?.data) ? json.data : [];
        const map = {};
        for (const row of rows) {
          const sym = String(row?.symbol || '').toUpperCase().trim();
          if (sym) map[sym] = row;
        }
        setHistoricalPriceMap(map);
      })
      .catch(() => {
        if (active) setHistoricalPriceMap({});
      });
    return () => { active = false; };
  }, [valuationDate]);

  // Hydrate currently tracked Exit Guard holdings (/api/portfolio/tracked-holdings) whenever auth changes
  useEffect(() => {
    let active = true;
    const loadTracked = async () => {
      const proxyBase = getProxyBase();
      const authHeaders = await getPortfolioAuthHeaders();
      const res = await fetchTrackedHoldings({ proxyBase, authHeaders });
      if (active && res.ok) {
        setTrackedSymbols(res.symbols);
        setTrackedMap(res.trackedMap || {});
      }
    };
    loadTracked();
    return () => { active = false; };
  }, [userId]);

  const handleSyncAllToTelegram = async () => {
    try {
      setSyncingTelegram(true);
      const processed = getProcessedHoldings(holdings, '', false);
      if (!processed || processed.length === 0) {
        showTelegramToast('No active holdings found in your portfolio to sync.', { tone: 'warning' });
        return;
      }

      const proxyBase = getProxyBase();
      const authHeaders = await getPortfolioAuthHeaders();
      const res = await syncAllHoldingsToTelegram({ holdings: processed, proxyBase, authHeaders });
      if (res.ok) {
        setTrackedSymbols(res.symbols);
        showTelegramToast(res.message, { tone: res.telegramSent ? 'success' : 'warning', durationMs: 6500 });
      } else {
        showTelegramToast(res.message, { tone: 'error', needsAuth: res.authError, durationMs: 7000 });
      }
    } finally {
      setSyncingTelegram(false);
    }
  };

  const handleToggleStockTelegram = async (e, holding) => {
    e.stopPropagation();
    const sym = (holding.symbol || '').toUpperCase().trim();
    if (!sym || togglingSymbol === sym) return;
    const isCurrentlyTracked = trackedSymbols.has(sym);
    setTogglingSymbol(sym);

    try {
      const proxyBase = getProxyBase();
      const authHeaders = await getPortfolioAuthHeaders();
      const res = await toggleHoldingTelegramTracking({
        holding,
        isCurrentlyTracked,
        proxyBase,
        authHeaders,
      });

      if (res.ok) {
        setTrackedSymbols((prev) => {
          const next = new Set(prev);
          if (res.tracked) next.add(sym);
          else next.delete(sym);
          return next;
        });
        setTrackedMap((prev) => {
          const next = { ...prev };
          if (res.tracked && res.item) next[sym] = res.item;
          else delete next[sym];
          return next;
        });
        showTelegramToast(res.message, {
          tone: res.tracked ? (res.telegramSent ? 'success' : 'warning') : 'info',
          durationMs: 5500,
        });
      } else {
        showTelegramToast(res.message, {
          tone: 'error',
          needsAuth: res.authError,
          durationMs: 7000,
        });
      }
    } finally {
      setTogglingSymbol(null);
    }
  };
  const [filterPnl, setFilterPnl] = useState('all'); // 'all', 'profit', 'loss'
  const [accountSignalFilters, setAccountSignalFilters] = useState({}); // { [accountId]: 'all' | 'profit' | 'defense' | 'breakout' | 'hold' }
  
  // Form fields
  const [type, setType] = useState('buy'); // 'buy' or 'sell'
  const [symbol, setSymbol] = useState('');
  const [quantity, setQuantity] = useState(10);
  const [price, setPrice] = useState(100);
  const [date, setDate] = useState(() => formatNptDateIso(new Date()));

  // AI Analyst state
  const [showAiModal, setShowAiModal] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState('');
  const [selectedAiStock, setSelectedAiStock] = useState(null);
  const [glmKey, setGlmKey] = useState(() => (typeof localStorage !== 'undefined' ? (localStorage.getItem('nepse_hub_glm_api_key') || localStorage.getItem('glm_api_key') || '') : ''));
  const [geminiKey, setGeminiKey] = useState(() => (typeof localStorage !== 'undefined' ? (localStorage.getItem('nepse_hub_gemini_api_key') || localStorage.getItem('gemini_api_key') || '') : ''));
  const [groqKey, setGroqKey] = useState(() => (typeof localStorage !== 'undefined' ? (localStorage.getItem('nepse_hub_groq_api_key') || localStorage.getItem('groq_api_key') || '') : ''));
  const [preferredEngine, setPreferredEngine] = useState(() => localStorage.getItem('nepse_hub_preferred_ai_engine') || 'auto');
  const [showKeyInput, setShowKeyInput] = useState(false);

  // WACC Studio & Management state
  const [showWaccModal, setShowWaccModal] = useState(false);
  const [waccModalTab, setWaccModalTab] = useState('manual'); // 'manual' | 'tms' | 'cdsc'
  const [waccSearch, setWaccSearch] = useState('');
  const [waccFilterUnconfirmed, setWaccFilterUnconfirmed] = useState(false);
  const [waccSourcesMap, setWaccSourcesMap] = useState({});
  const [tmsRawText, setTmsRawText] = useState('');
  const [tmsParseResult, setTmsParseResult] = useState(null);
  const [waccEditValues, setWaccEditValues] = useState({});
  const [editingScrip, setEditingScrip] = useState(null);
  const [quickWaccInput, setQuickWaccInput] = useState('');
  const [waccSaveSuccess, setWaccSaveSuccess] = useState('');
  const [isSyncingWacc, setIsSyncingWacc] = useState(false);
  const [waccSyncProgress, setWaccSyncProgress] = useState('');
  const [waccSyncResult, setWaccSyncResult] = useState('');
  const [waccVersion, setWaccVersion] = useState(0);

  // MeroShare Holdings Sync state
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [syncProfileId, setSyncProfileId] = useState('');
  const [isRetrieving, setIsRetrieving] = useState(false);
  const [retrievalStep, setRetrievalStep] = useState(0);
  const [sessionToken, setSessionToken] = useState('');
  const [showTokenInput, setShowTokenInput] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [syncSuccess, setSyncSuccess] = useState('');

  // User-scoped localStorage keys
  const txKey      = `nepse_hub_${userId}_transactions`;
  const profileKey = `nepse_hub_${userId}_profiles`;

  // Load transactions and strictly uid-scoped encrypted profiles whenever userId changes
  useEffect(() => {
    let active = true;
    const loadData = async () => {
      const savedTxs = localStorage.getItem(txKey);
      if (savedTxs) {
        try { setTransactions(JSON.parse(savedTxs)); }
        catch (e) { setTransactions([]); }
      } else {
        setTransactions([]);
      }

      try {
        const decrypted = await loadEncryptedUserProfiles(userId);
        if (!active) return;
        const sanitized = decrypted.map(p => ({
          ...p,
          holdings: sanitizeMeroShareHoldings(p.holdings, userId, p.id || p.boid)
        }));
        setMeroshareProfiles(sanitized);
      } catch (_) {
        if (active) setMeroshareProfiles([]);
      }
    };

    loadData();

    const handleStorageChange = (e) => {
      if (e.key === profileKey) {
        loadData();
      }
      if (e.key === txKey) {
        try {
          const updated = JSON.parse(e.newValue || '[]');
          setTransactions(Array.isArray(updated) ? updated : []);
        } catch (_) {}
      }
    };

    const handleBulkAccountsChanged = () => {
      loadData();
    };

    const handleCloudRestored = () => {
      loadData();
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('bulkAccountsChanged', handleBulkAccountsChanged);
    window.addEventListener('nepse_cloud_data_restored', handleCloudRestored);
    return () => {
      active = false;
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('bulkAccountsChanged', handleBulkAccountsChanged);
      window.removeEventListener('nepse_cloud_data_restored', handleCloudRestored);
    };
  }, [userId, txKey, profileKey]);  // Re-load whenever the logged-in user changes

  // Ensure default symbol is set
  useEffect(() => {
    if (marketStocks.length > 0 && !symbol) {
      setSymbol(marketStocks[0].symbol);
    }
  }, [marketStocks, symbol]);

  const saveProfilesToStorage = (newProfiles) => {
    // Strip holdings to minimal storage fields to permanently prevent QuotaExceededError
    const cleanedProfiles = (newProfiles || []).map(p => ({
      ...p,
      holdings: (p.holdings || []).map(stripHoldingForStorage).filter(Boolean)
    }));

    setMeroshareProfiles(cleanedProfiles);
    saveEncryptedUserProfiles(cleanedProfiles, userId).catch(() => {});

    // Cloud Sync (Zero Credentials to Cloud)
    try {
      const sanitizedForCloud = cleanedProfiles.map(({ password, crn, pin, transactionPin, vaultEnvelope, ...safe }) => safe);
      syncUserDataToCloud(userId, { profiles: sanitizedForCloud }, userEmail);
    } catch (_) {}
  };

  const handleRetrievePortfolio = async (profileId) => {
    if (!profileId) return;
    const profile = meroshareProfiles.find(p => p.id === profileId);
    if (!profile) return;

    setIsRetrieving(true);
    setRetrievalStep(1);
    setSyncError('');
    setSyncSuccess('');

    try {
      setRetrievalStep(2);
      const result = await pullMeroShareLivePortfolio(profile);

      if (!result.success) {
        throw new Error(result.messageEn || result.messageNe || 'Failed to fetch MeroShare portfolio.');
      }

      setRetrievalStep(3);
      const accountId = profile.id || profile.boid;
      const existingHoldings = profile.holdings || [];
      const existingMap = {};
      existingHoldings.forEach(h => {
        const sym = (h.symbol || h.script || h.scrip || '').toUpperCase().trim();
        if (sym) existingMap[sym] = h;
      });

      // Auto-persist declared WACCs if discovered from CDSC
      if (result.declaredWaccMap && Object.keys(result.declaredWaccMap).length > 0) {
        applyDiscoveredWaccMap(result.declaredWaccMap, userId, accountId);
      }

      // Merge fresh CDSC units/LTP with declared WACCs & custom user WACCs so rates are never wiped out
      const mergedHoldings = (result.holdings || []).map(fresh => {
        const sym = (fresh.symbol || fresh.script || fresh.scrip || '').toUpperCase().trim();
        const prev = existingMap[sym];
        const freshlyDeclared = result.declaredWaccMap?.[sym];

        if (freshlyDeclared && freshlyDeclared.wacc > 0) {
          return {
            ...fresh,
            wacc: freshlyDeclared.wacc,
            waccSource: 'CDSC_MY_HOLDING_DECLARED',
            isCustomWacc: true
          };
        }

        if (prev && (prev.isCustomWacc || prev.waccSource === 'CUSTOM_USER_SET' || prev.waccSource === 'BROKER_TMS' || (prev.wacc > 0 && prev.wacc !== 100))) {
          return {
            ...fresh,
            wacc: prev.wacc,
            waccSource: prev.waccSource || 'CUSTOM_USER_SET',
            isCustomWacc: true
          };
        }
        return fresh;
      });

      const parsedHoldings = sanitizeMeroShareHoldings(mergedHoldings, userId, accountId);

      setRetrievalStep(4);
      await new Promise(r => setTimeout(r, 400));

      const updatedProfiles = meroshareProfiles.map(p => {
        if (p.id === profileId) {
          return {
            ...p,
            name: (result.name && result.name !== 'Unknown') ? result.name : p.name,
            holdings: parsedHoldings,
            lastSyncedAt: Date.now(),
            lastWaccSyncedAt: result.declaredCount > 0 ? Date.now() : p.lastWaccSyncedAt
          };
        }
        return p;
      });

      saveProfilesToStorage(updatedProfiles);

      setIsRetrieving(false);
      setRetrievalStep(0);
      const declaredMsg = result.declaredCount > 0 ? ` (with ${result.declaredCount} confirmed CDSC WACCs)` : '';
      setSyncSuccess(`Demat portfolio synced! Loaded ${parsedHoldings.length} scrips${declaredMsg} for ${(result.name && result.name !== 'Unknown') ? result.name : profile.name}.`);
    } catch (err) {
      console.error("Demat fetch error:", err);
      setSyncError(`Failed to fetch holdings: ${err.message}.`);
      setIsRetrieving(false);
      setRetrievalStep(0);
    }
  };

  const handleRetrieveWithToken = async (profileId, token) => {
    if (!profileId || !token) {
      setSyncError("Please provide a valid active session token.");
      return;
    }
    const profile = meroshareProfiles.find(p => p.id === profileId);
    if (!profile) return;

    setIsRetrieving(true);
    setRetrievalStep(3);
    setSyncError('');
    setSyncSuccess('');

    try {
      const detailData = await safeFetchJson(`${getProxyBase()}/api/meroshare/own-detail`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token })
      });
      const exactClientCode = detailData.data?.clientCode || profile.clientCode || '';
      const exactDemat = detailData.data?.demat || detailData.data?.boid || profile.boid;

      const portfolioData = await safeFetchJson(`${getProxyBase()}/api/meroshare/portfolio`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, demat: exactDemat, clientCode: exactClientCode })
      });

      if (!portfolioData.success || !portfolioData.data) {
        throw new Error(portfolioData.message || 'Failed to fetch demat portfolio data.');
      }

      const msaList = portfolioData.data?.meroShareMyPortfolio || portfolioData.data?.msaList || portfolioData.data || [];
      const parsedHoldings = msaList.map(item => {
        const symbol = (item.script || item.scrip || item.symbol || '').trim().toUpperCase();
        const name = (item.scriptDesc || item.scripName || item.companyName || symbol).trim();
        const units = parseFloat(item.currentBalance || item.dematQty || item.units || item.totalBalance || 0);
        const freeBalance = parseFloat(item.freeBalance || item.currentBalance || units);
        const frozenBalance = parseFloat(item.freezeBalance || item.frozenBalance || 0);
        
        const base = guessScripBasePrice(symbol, parseFloat(item.wacc || item.purchasePrice || 0));
        const ltp = parseFloat(item.lastTransactionPrice || item.lastTradedPrice || item.ltp || item.currentPrice || 0);
        const prevClose = parseFloat(item.previousClosingPrice || item.closingPrice || item.prevClose || item.prevClosingPrice || 0);
        
        const currentLtp = ltp > 0 ? ltp : (prevClose > 0 ? prevClose : base);
        const prevCloseResolved = prevClose > 0 ? prevClose : currentLtp;

        const valLtpRaw = parseFloat(item.valueAsOfLastTransactionPrice || item.valueOfLastTransactionPrice || item.valueAsOfLTP || item.totalAmount || item.totalValue || 0);
        const valCloseRaw = parseFloat(item.valueAsOfPreviousClosingPrice || item.valueOfPreviousClosingPrice || item.valueAsOfPrevClose || 0);

        const valueAsOfLTP = valLtpRaw > 0 ? valLtpRaw : parseFloat((units * currentLtp).toFixed(2));
        const valueAsOfPrevClose = valCloseRaw > 0 ? valCloseRaw : parseFloat((units * prevCloseResolved).toFixed(2));

        let wacc = parseFloat(item.wacc || item.purchasePrice || item.costPrice || base);
        if (isNaN(wacc) || wacc <= 0) wacc = base;

        return {
          symbol,
          name,
          units,
          totalUnits: units,
          freeBalance,
          frozenBalance,
          currentLtp,
          prevClose: prevCloseResolved,
          valueAsOfLTP,
          valueAsOfPrevClose,
          currentMarketValue: valueAsOfLTP > 0 ? valueAsOfLTP : parseFloat((units * currentLtp).toFixed(2)),
          wacc: Number(Number(wacc || 0).toFixed(2))
        };
      }).filter(h => h.symbol && h.units > 0);

      setRetrievalStep(4);
      await new Promise(r => setTimeout(r, 450));

      const rootPrevCloseVal = parseFloat(portfolioData.data?.totalValueOfPreviousClosingPrice || 0);
      const rootLtpVal = parseFloat(portfolioData.data?.totalValueOfLastTransactionPrice || portfolioData.data?.totalAmount || 0);

      const updatedProfiles = meroshareProfiles.map(p => {
        if (p.id === profileId) {
          return { 
            ...p, 
            holdings: parsedHoldings, 
            totalValueOfPreviousClosingPrice: rootPrevCloseVal > 0 ? rootPrevCloseVal : undefined,
            totalValueOfLastTransactionPrice: rootLtpVal > 0 ? rootLtpVal : undefined,
            lastSyncedAt: Date.now() 
          };
        }
        return p;
      });
      saveProfilesToStorage(updatedProfiles);

      setSyncSuccess(`Demat portfolio successfully fetched using session token! Retrieved ${parsedHoldings.length} holdings for ${profile.name}.`);
      setSessionToken('');
      setShowTokenInput(false);
      setIsRetrieving(false);
      setRetrievalStep(0);

    } catch (err) {
      console.error("Token fetch error:", err);
      setSyncError(`Failed to fetch holdings using session token. Error: ${err.message}`);
      setIsRetrieving(false);
      setRetrievalStep(0);
    }
  };

  const handleCsvImport = (e, profileId) => {
    const file = e.target.files[0];
    if (!file) return;

    setSyncError('');
    setSyncSuccess('');

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const text = event.target.result;
        const parsedHoldings = parseMeroShareCsv(text);

        if (!parsedHoldings || parsedHoldings.length === 0) {
          setSyncError("Could not extract any valid holdings from the CSV file.");
          return;
        }

        const updatedProfiles = meroshareProfiles.map(p => {
          if (p.id === profileId) {
            return {
              ...p,
              holdings: sanitizeMeroShareHoldings(parsedHoldings, userId, p.id || p.boid),
              lastSyncedAt: Date.now()
            };
          }
          return p;
        });
        saveProfilesToStorage(updatedProfiles);
        setSyncSuccess(`Imported ${parsedHoldings.length} holdings successfully from CSV!`);

      } catch (err) {
        setSyncError(`Failed to parse CSV: ${err.message}`);
      }
    };
    reader.readAsText(file);
  };

  const saveTransactions = (newTxs) => {
    setTransactions(newTxs);
    safeStorageSetItem(txKey, JSON.stringify(newTxs));
    // Cloud Sync
    try {
      syncUserDataToCloud(userId, { transactions: newTxs }, userEmail);
    } catch (_) {}
  };

  const handleParseImportText = (raw) => {
    const textToParse = (raw !== undefined ? raw : importRawText).trim();
    if (!textToParse) {
      setImportParsedItems(null);
      setImportStatusMsg('Please paste tabular text or select a CSV file.');
      return;
    }

    const lines = textToParse.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length === 0) {
      setImportParsedItems(null);
      return;
    }

    const detected = [];
    const tmsRes = parseBrokerTradeBook(textToParse);
    if (tmsRes.success && tmsRes.holdings && Object.keys(tmsRes.holdings).length > 0) {
      Object.values(tmsRes.holdings).forEach(h => {
        detected.push({
          symbol: h.symbol.toUpperCase(),
          units: h.totalQuantity,
          rate: h.wacc,
          totalAmount: Number((h.totalCost || (h.totalQuantity * h.wacc)).toFixed(2)),
          source: 'BROKER_TMS',
          transactionsCount: h.transactionsCount || 1
        });
      });
      setImportParsedItems(detected);
      setImportStatusMsg(`✓ Successfully parsed ${detected.length} scrips with authentic multi-lot WACC from Broker TMS!`);
      return;
    }

    // Fallback: MeroShare My Holdings tabular or space/comma delimited rows
    lines.forEach(line => {
      if (line.toLowerCase().includes('scrip') && line.toLowerCase().includes('balance')) return;
      if (line.toLowerCase().includes('symbol') && line.toLowerCase().includes('qty')) return;

      const tokens = line.split(/[,\t|]|\s{2,}/).map(t => t.trim().replace(/['"]/g, '')).filter(Boolean);
      if (tokens.length >= 2) {
        const symIdx = tokens.findIndex(t => /^[A-Z0-9/]{2,12}$/i.test(t) && !/^\d+$/.test(t));
        if (symIdx !== -1) {
          const sym = tokens[symIdx].toUpperCase();
          const numbers = tokens.slice(symIdx + 1).map(t => parseFloat(t.replace(/,/g, ''))).filter(n => !isNaN(n) && n > 0);
          if (numbers.length >= 1) {
            const units = Math.round(numbers[0]);
            let rate = (typeof guessScripBasePrice === 'function' ? guessScripBasePrice(sym, 100) : 100);
            if (numbers.length >= 2 && numbers[1] !== units) {
              rate = numbers[1];
            } else if (numbers.length >= 4) {
              const candidate = numbers.find((n, idx) => idx >= 2 && n > 50 && n < 15000);
              if (candidate) rate = candidate;
            }
            detected.push({
              symbol: sym,
              units,
              rate: Number(rate.toFixed(2)),
              totalAmount: Math.round(units * rate),
              source: 'MEROSHARE',
              transactionsCount: 1
            });
          }
        }
      }
    });

    if (detected.length > 0) {
      setImportParsedItems(detected);
      setImportStatusMsg(`✓ Successfully detected ${detected.length} scrips from tabular rows! Review below and click "Import All".`);
    } else {
      setImportParsedItems(null);
      setImportStatusMsg('⚠️ Could not extract valid holdings. Paste your TMS Trade Book table, MeroShare My Holdings, or CSV lines (e.g. NABIL 100 540).');
    }
  };

  const handleImportFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const text = event.target.result;
      setImportRawText(text);
      handleParseImportText(text);
    };
    reader.readAsText(file);
  };

  const handleApplyImportedHoldings = () => {
    if (!importParsedItems || importParsedItems.length === 0) return;

    if (meroshareProfiles.length > 0 && selectedImportProfileIndex >= 0 && selectedImportProfileIndex < meroshareProfiles.length) {
      const targetIndex = selectedImportProfileIndex;
      const activeProf = meroshareProfiles[targetIndex];
      const existingHoldings = [...(activeProf.holdings || [])];

      importParsedItems.forEach(item => {
        const idx = existingHoldings.findIndex(h => (h.symbol || '').toUpperCase() === item.symbol);
        if (idx !== -1) {
          const oldH = existingHoldings[idx];
          const oldUnits = Number(oldH.units) || 0;
          const oldWacc = Number(oldH.wacc) || item.rate;
          const mergedUnits = oldUnits + Number(item.units);
          const weightedWacc = mergedUnits > 0 ? Number((((oldUnits * oldWacc) + (Number(item.units) * Number(item.rate))) / mergedUnits).toFixed(2)) : item.rate;
          const unitPrev = oldH.prevClose > 0 ? oldH.prevClose : (oldUnits > 0 && oldH.valueAsOfPrevClose > 0 ? oldH.valueAsOfPrevClose / oldUnits : 0);
          const unitLtp = oldH.currentLtp > 0 ? oldH.currentLtp : (oldUnits > 0 && oldH.valueAsOfLTP > 0 ? oldH.valueAsOfLTP / oldUnits : 0);
          existingHoldings[idx] = {
            ...oldH,
            units: mergedUnits,
            wacc: weightedWacc,
            valueAsOfPrevClose: unitPrev > 0 ? Number((mergedUnits * unitPrev).toFixed(2)) : 0,
            valueAsOfLTP: unitLtp > 0 ? Number((mergedUnits * unitLtp).toFixed(2)) : 0,
            waccSource: item.source || 'BROKER_TMS',
            isCustomWacc: true
          };
        } else {
          existingHoldings.push({
            symbol: item.symbol,
            name: item.symbol,
            units: Number(item.units),
            wacc: Number(item.rate),
            waccSource: item.source || 'BROKER_TMS',
            isCustomWacc: true
          });
        }
      });

      const updatedProfiles = meroshareProfiles.map((p, i) => i === targetIndex ? { ...p, holdings: existingHoldings, lastSyncedAt: Date.now() } : p);
      setMeroshareProfiles(updatedProfiles);
      saveProfilesToStorage(updatedProfiles);
      setWaccVersion(v => v + 1);
    } else {
      // Import directly into Manual Trade Ledger (no double write to MeroShare)
      const newTransactions = importParsedItems.map(item => ({
        id: `${Date.now()}_${item.symbol}_${Math.random().toString(36).substr(2, 4)}`,
        type: 'buy',
        symbol: item.symbol,
        quantity: Number(item.units),
        price: Number(item.rate),
        feesIncluded: item.source === 'BROKER_TMS' || item.source === 'MEROSHARE',
        date: formatNptDateIso(new Date())
      }));

      saveTransactions([...newTransactions, ...transactions]);
    }

    setImportStatusMsg(`🎉 Successfully imported ${importParsedItems.length} holdings into your active portfolio!`);
    setTimeout(() => {
      setShowImportModal(false);
      setImportParsedItems(null);
      setImportRawText('');
      setImportStatusMsg(null);
    }, 1200);
  };

  const handleAddTransaction = (e) => {
    e.preventDefault();
    const numQty = Number(quantity);
    const numPrice = type === 'bonus' ? 100 : Number(price);
    if (!Number.isFinite(numQty) || numQty <= 0 || !Number.isFinite(numPrice) || numPrice <= 0) {
      alert("Quantity and Price must be positive numbers.");
      return;
    }

    const newTx = {
      id: Date.now().toString(),
      type,
      symbol: symbol.trim().toUpperCase(),
      quantity: numQty,
      price: numPrice,
      date
    };

    const updated = [newTx, ...transactions];
    saveTransactions(updated);

    // Reset fields
    setQuantity(10);
    setPrice(100);
    setShowAddForm(false);
  };

  const handleDeleteTransaction = (id) => {
    if (window.confirm("Are you sure you want to delete this transaction record?")) {
      const updated = transactions.filter(t => t.id !== id);
      saveTransactions(updated);
    }
  };

  const handleClearAllTransactions = () => {
    if (window.confirm("CRITICAL WARNING: This will permanently delete ALL logged transaction records. This cannot be undone. Are you sure you want to proceed?")) {
      saveTransactions([]);
    }
  };

  // ── WACC / Secondary Market Buy Rate Handlers ──
  const handleOpenWaccModal = () => {
    const initialMap = {};
    const initialSources = {};
    const customMap = getCustomWaccMap(userId);
    
    // Gather all scrips from meroshare profiles and active holdings
    meroshareProfiles.forEach(p => {
      (p.holdings || []).forEach(h => {
        const sym = (h.symbol || '').toUpperCase();
        if (sym && !initialMap[sym]) {
          const custVal = customMap[sym];
          const rate = (custVal && typeof custVal === 'object') ? custVal.wacc : custVal;
          const src = (custVal && typeof custVal === 'object') ? custVal.source : (custVal > 0 ? 'CUSTOM_USER_SET' : h.waccSource);
          initialMap[sym] = rate || (h.wacc && h.wacc > 0 ? h.wacc : (h.currentLtp || guessScripBasePrice(sym, 100)));
          initialSources[sym] = src || h.waccSource || 'FALLBACK_BASE_PRICE';
        }
      });
    });
    holdings.forEach(h => {
      const sym = (h.symbol || '').toUpperCase();
      if (sym && !initialMap[sym]) {
        const custVal = customMap[sym];
        const rate = (custVal && typeof custVal === 'object') ? custVal.wacc : custVal;
        const src = (custVal && typeof custVal === 'object') ? custVal.source : (custVal > 0 ? 'CUSTOM_USER_SET' : h.waccSource);
        initialMap[sym] = rate || (h.wacc && h.wacc > 0 ? h.wacc : (h.currentLtp || guessScripBasePrice(sym, 100)));
        initialSources[sym] = src || h.waccSource || 'FALLBACK_BASE_PRICE';
      }
    });

    setWaccEditValues(initialMap);
    setWaccSourcesMap(initialSources);
    setWaccSearch('');
    setWaccFilterUnconfirmed(false);
    setTmsRawText('');
    setTmsParseResult(null);
    setWaccModalTab('manual');
    setShowWaccModal(true);
    setWaccSaveSuccess('');
  };

  const handleAutoSetAllLtp = () => {
    const updated = { ...waccEditValues };
    const updatedSources = { ...waccSourcesMap };
    let count = 0;
    Object.keys(updated).forEach(sym => {
      const mStock = marketStocks.find(s => (s.symbol || '').toUpperCase() === sym);
      if (mStock?.ltp > 0) {
        updated[sym] = mStock.ltp;
        updatedSources[sym] = 'ESTIMATED_LTP';
        count++;
      }
    });
    setWaccEditValues(updated);
    setWaccSourcesMap(updatedSources);
    setWaccSaveSuccess(`Populated ${count} buy rates from live market LTPs. Click "Save All" to confirm.`);
  };

  const handleAutoSetAllPrevClose = () => {
    const updated = { ...waccEditValues };
    const updatedSources = { ...waccSourcesMap };
    let count = 0;
    Object.keys(updated).forEach(sym => {
      const mStock = marketStocks.find(s => (s.symbol || '').toUpperCase() === sym);
      const prev = mStock?.prevClose || mStock?.previousClose;
      if (prev > 0) {
        updated[sym] = prev;
        updatedSources[sym] = 'ESTIMATED_PREV_CLOSE';
        count++;
      }
    });
    setWaccEditValues(updated);
    setWaccSourcesMap(updatedSources);
    setWaccSaveSuccess(`Populated ${count} buy rates from Previous Closing prices. Click "Save All" to confirm.`);
  };

  const handleAutoSetAllDiscount = (pct = 10) => {
    const updated = { ...waccEditValues };
    const updatedSources = { ...waccSourcesMap };
    let count = 0;
    Object.keys(updated).forEach(sym => {
      const mStock = marketStocks.find(s => (s.symbol || '').toUpperCase() === sym);
      const ltp = mStock?.ltp || 0;
      if (ltp > 0) {
        const discounted = Number((ltp * (1 - pct / 100)).toFixed(1));
        updated[sym] = discounted;
        updatedSources[sym] = `ESTIMATED_DISCOUNT_${pct}PCT`;
        count++;
      }
    });
    setWaccEditValues(updated);
    setWaccSourcesMap(updatedSources);
    setWaccSaveSuccess(`Estimated ${count} buy rates at ${pct}% discount below current LTP. Click "Save All" to confirm.`);
  };

  const handleResetAllPar = () => {
    const updated = { ...waccEditValues };
    const updatedSources = { ...waccSourcesMap };
    Object.keys(updated).forEach(sym => {
      const base = guessScripBasePrice(sym, 100);
      updated[sym] = base;
      updatedSources[sym] = base === 10 ? 'NAV_PAR_FUND' : (base === 1000 ? 'PAR_VALUE_DEB' : 'IPO_ALLOTMENT');
    });
    setWaccEditValues(updated);
    setWaccSourcesMap(updatedSources);
    setWaccSaveSuccess('Set all rates to IPO par value (Rs. 100 for equity, Rs. 10 for funds, Rs. 1,000 for debentures). Click "Save All" to confirm.');
  };

  const handleParseTms = () => {
    if (!tmsRawText.trim()) return;
    const res = parseBrokerTradeBook(tmsRawText);
    setTmsParseResult(res);
  };

  const handleApplyTmsWacc = () => {
    if (!tmsParseResult || !tmsParseResult.holdings) return;
    const newCustomMap = getCustomWaccMap(userId);
    const updatedValues = { ...waccEditValues };
    const updatedSources = { ...waccSourcesMap };
    let appliedCount = 0;

    Object.entries(tmsParseResult.holdings).forEach(([sym, data]) => {
      const cleanSym = sym.toUpperCase();
      newCustomMap[cleanSym] = { wacc: data.wacc, source: 'BROKER_TMS' };
      updatedValues[cleanSym] = data.wacc;
      updatedSources[cleanSym] = 'BROKER_TMS';
      appliedCount++;
    });

    saveCustomWaccMap(newCustomMap, userId);
    setWaccEditValues(updatedValues);
    setWaccSourcesMap(updatedSources);

    const updatedProfiles = meroshareProfiles.map(p => ({
      ...p,
      holdings: sanitizeMeroShareHoldings(
        (p.holdings || []).map(h => {
          const sym = (h.symbol || '').toUpperCase();
          const tmsData = tmsParseResult.holdings[sym];
          if (tmsData) {
            return { ...h, wacc: tmsData.wacc, waccSource: 'BROKER_TMS', isCustomWacc: true };
          }
          return h;
        }),
        userId,
        p.id || p.boid
      )
    }));

    setMeroshareProfiles(updatedProfiles);
    saveProfilesToStorage(updatedProfiles);

    setWaccSaveSuccess(`Successfully applied ${appliedCount} broker TMS purchase rates to your portfolio!`);
    setWaccModalTab('manual');
  };

  const handleSaveAllWacc = () => {
    try {
      const customMap = getCustomWaccMap(userId);
      Object.entries(waccEditValues).forEach(([sym, val]) => {
        const num = parseFloat(val);
        if (!isNaN(num) && num > 0) {
          const upperSym = sym.toUpperCase();
          const src = waccSourcesMap[upperSym] || 'CUSTOM_USER_SET';
          customMap[upperSym] = { wacc: Number(num.toFixed(2)), source: src };
        }
      });
      saveCustomWaccMap(customMap, userId);

      const updatedProfiles = meroshareProfiles.map(p => ({
        ...p,
        holdings: sanitizeMeroShareHoldings(
          (p.holdings || []).map(h => {
            const sym = (h.symbol || '').toUpperCase();
            const customEntry = customMap[sym];
            const customVal = (customEntry && typeof customEntry === 'object') ? customEntry.wacc : Number(customEntry);
            const src = (customEntry && typeof customEntry === 'object') ? customEntry.source : (waccSourcesMap[sym] || (customVal > 0 ? 'CUSTOM_USER_SET' : h.waccSource));
            if (customVal > 0) {
              return { ...h, wacc: customVal, waccSource: src, isCustomWacc: true };
            }
            return h;
          }),
          userId,
          p.id || p.boid
        )
      }));

      setMeroshareProfiles(updatedProfiles);
      saveProfilesToStorage(updatedProfiles);
      setWaccVersion(v => v + 1);
    } catch (err) {
      console.warn('[SaveAllWacc Warning]', err);
    } finally {
      setShowWaccModal(false);
      setWaccSaveSuccess('');
    }
  };

  const handleQuickSaveWacc = (symbol, newRate, targetAccountId = '', source = 'CUSTOM_USER_SET') => {
    try {
      const num = parseFloat(newRate);
      if (isNaN(num) || num <= 0) return;
      const sym = symbol.toUpperCase().trim();
      setScripCustomWacc(sym, num, userId, targetAccountId, source);

      if (targetAccountId === 'manual' || (!targetAccountId && activeView === 'manual')) {
        setScripCustomWacc(sym, num, userId, 'manual', source);
        setWaccVersion(v => v + 1);
        setEditingScrip(null);
        setQuickWaccInput('');
        return;
      }

      const updatedProfiles = meroshareProfiles.map(p => {
        // If targetAccountId specified, only update this specific account!
        if (targetAccountId && p.id !== targetAccountId && p.boid !== targetAccountId) {
          return p;
        }
        return {
          ...p,
          holdings: sanitizeMeroShareHoldings((p.holdings || []).map(h => {
            if ((h.symbol || '').toUpperCase().trim() === sym) {
              return { 
                ...h, 
                wacc: Number(num.toFixed(2)), 
                isCustomWacc: true,
                waccSource: source
              };
            }
            return h;
          }), userId, p.id || p.boid)
        };
      });

      setMeroshareProfiles(updatedProfiles);
      saveProfilesToStorage(updatedProfiles);
      setWaccVersion(v => v + 1);
    } catch (err) {
      console.warn('[QuickSaveWacc Warning]', err);
    } finally {
      // Always immediately close the inline edit popup
      setEditingScrip(null);
    }
  };

  const handleConfirmHoldingAsIpo = (symbol, targetAccountId = '') => {
    try {
      const sym = (symbol || '').toUpperCase().trim();
      const base = guessScripBasePrice(sym, 100);
      handleQuickSaveWacc(sym, base, targetAccountId, 'IPO_ALLOTMENT');
    } catch (err) {
      console.warn('[ConfirmHoldingAsIpo Warning]', err);
    }
  };

  const handleOpenInEntryExitAnalyzer = (sym) => {
    if (!sym) return;
    const cleanSym = String(sym).trim().toUpperCase();
    try {
      localStorage.setItem('open_service_id', 'entry-exit-analyzer');
      window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'entry-exit-analyzer', symbol: cleanSym } }));
    } catch (_) {}
    if (onSelectStock) {
      const found = (marketStocks || []).find(s => (s.symbol || '').toUpperCase() === cleanSym);
      onSelectStock(found || { symbol: cleanSym });
    }
  };

  const handleSyncWaccFromMeroShare = async (targetProfile = null) => {
    const profile = targetProfile || (meroshareProfiles.length > 0 ? meroshareProfiles[0] : null);
    if (!profile) {
      alert("No MeroShare Demat profile found. Please link or select an account first.");
      return;
    }

    const targetHoldings = profile.holdings || [];
    if (targetHoldings.length === 0) {
      alert("No holdings found in this Demat account to sync WACC for.");
      return;
    }

    setIsSyncingWacc(true);
    setWaccSyncProgress('Connecting to CDSC MeroShare...');
    setWaccSyncResult('');

    try {
      const res = await pullMeroShareWaccBatch(profile, targetHoldings, (progress) => {
        setWaccSyncProgress(progress.msg || `Processing (${progress.current}/${progress.total})...`);
      });

      if (!res.success) {
        throw new Error(res.error || 'Failed to fetch WACC records from MeroShare');
      }

      const discoveredMap = res.data || {};
      const count = Object.keys(discoveredMap).length;
      const accountId = profile.id || profile.boid;

      if (count > 0) {
        // Persist discovered WACCs into user's custom WACC map in localStorage
        applyDiscoveredWaccMap(discoveredMap, userId, accountId);

        // Re-sanitize profile holdings with new WACCs and origin tags
        const updatedProfiles = meroshareProfiles.map(p => {
          if (p.id === profile.id || p.boid === profile.boid) {
            const newHoldings = (p.holdings || []).map(h => {
              const rawSym = h.symbol || '';
              const sym = normalizeScripSymbol(rawSym);
              const discovered = discoveredMap[sym] || discoveredMap[rawSym.toUpperCase().trim()];
              if (discovered) {
                const heldQty = Number(h.units || h.currentBalance || 0);
                const waccQty = Number(discovered.waccCalculatedQuantity || heldQty);
                const hasQtyMismatch = heldQty !== waccQty;
                let quantityNote = null;
                if (heldQty > waccQty) {
                  quantityNote = `⚠️ WACC verified for ${waccQty} of ${heldQty} held shares. Rate Rs. ${Number(discovered.wacc).toFixed(2)} applies only to ${waccQty} shares; remaining ${heldQty - waccQty} shares require purchase confirmation.`;
                } else if (heldQty < waccQty) {
                  quantityNote = `ℹ️ WACC calculated for ${waccQty} shares, but Demat currently holds ${heldQty} shares.`;
                }

                return {
                  ...h,
                  wacc: discovered.wacc,
                  waccRate: discovered.waccRate || discovered.wacc,
                  waccCalculatedQuantity: waccQty,
                  heldQuantity: heldQty,
                  totalCostOfCapital: discovered.totalCostOfCapital || Number((waccQty * discovered.wacc).toFixed(2)),
                  lastModifiedDate: discovered.lastModifiedDate || '',
                  waccSource: discovered.source || 'CDSC_WACC',
                  isCustomWacc: true,
                  hasQuantityMismatch: hasQtyMismatch,
                  quantityNote,
                  hasCostMismatch: Boolean(discovered.isCostMismatch),
                  costMismatchNote: discovered.costMismatchNote || null
                };
              }
              return h;
            });
            return {
              ...p,
              holdings: sanitizeMeroShareHoldings(newHoldings, userId, accountId),
              lastWaccSyncedAt: Date.now()
            };
          }
          return p;
        });

        setMeroshareProfiles(updatedProfiles);
        saveProfilesToStorage(updatedProfiles);

        setWaccSyncResult({
          type: 'success',
          msg: `Successfully synced ${count} authentic WACC rates from CDSC MeroShare!`,
          accountId
        });
        setTimeout(() => setWaccSyncResult(null), 6000);
      } else {
        setWaccSyncResult({
          type: 'no_records_found',
          msg: 'No WACC records found in CDSC for this Demat account. (If you recently updated WACC, verify in MeroShare ➔ My Purchase Source ➔ View your WACC details). Choose a 1-tap option below if needed:',
          accountId
        });
      }
    } catch (err) {
      console.error("[WACC Sync Error]:", err);
      const failure = classifyWaccSyncFailure(err);
      setWaccSyncResult({
        type: 'error',
        failureType: failure.type,
        msg: failure.userMessageEn,
        accountId: profile.id || profile.boid
      });
      setTimeout(() => setWaccSyncResult(null), 8000);
    } finally {
      setIsSyncingWacc(false);
      setWaccSyncProgress('');
    }
  };

  const handleAutoPopulateSecondaryWacc = (targetAccountId, method = 'ltp') => {
    try {
      const targetAcc = meroshareProfiles.find(p => (p.id === targetAccountId || p.boid === targetAccountId));
      if (!targetAcc) return;

      const currentMap = getCustomWaccMap(userId, targetAccountId);
      let updatedCount = 0;

      const newHoldings = (targetAcc.holdings || []).map(h => {
        const sym = (h.symbol || '').toUpperCase().trim();
        const base = guessScripBasePrice(sym, 100);

        if (method === 'ipo') {
          // Confirm all unconfirmed fallback holdings as IPO allotment at par value (Rs. 100 equity, 10 mf, 1000 deb)
          if (!h.isCustomWacc || h.waccSource === 'FALLBACK_BASE_PRICE') {
            currentMap[sym] = { wacc: base, source: 'IPO_ALLOTMENT' };
            updatedCount++;
            return {
              ...h,
              wacc: base,
              waccSource: 'IPO_ALLOTMENT',
              isCustomWacc: true
            };
          }
          return h;
        }

        // Only update if it's currently at unconfirmed fallback (100) and equity share
        if (base === 100 && (!h.isCustomWacc || h.waccSource === 'FALLBACK_BASE_PRICE' || h.wacc === 100)) {
          const mStock = marketStocks.find(s => (s.symbol || '').toUpperCase() === sym);
          let targetPrice = method === 'prevClose' 
            ? Number(h.prevClose || mStock?.prevClose || mStock?.previousClose || h.currentLtp || mStock?.ltp || 100)
            : Number(h.currentLtp || mStock?.ltp || h.prevClose || 100);

          if (targetPrice > 0) {
            const source = method === 'prevClose' ? 'ESTIMATED_PREV_CLOSE' : 'ESTIMATED_LTP';
            currentMap[sym] = { wacc: Number(targetPrice.toFixed(2)), source };
            updatedCount++;
            return {
              ...h,
              wacc: Number(targetPrice.toFixed(2)),
              waccSource: source,
              isCustomWacc: true
            };
          }
        }
        return h;
      });

      saveCustomWaccMap(currentMap, userId, targetAccountId);

      const updatedProfiles = meroshareProfiles.map(p => {
        if (p.id === targetAccountId || p.boid === targetAccountId) {
          return {
            ...p,
            holdings: sanitizeMeroShareHoldings(newHoldings, userId, targetAccountId)
          };
        }
        return p;
      });

      setMeroshareProfiles(updatedProfiles);
      saveProfilesToStorage(updatedProfiles);
      setWaccVersion(v => v + 1);

      const methodLabel = method === 'ipo' 
        ? 'IPO Allotment (Rs. 100 Par)' 
        : method === 'prevClose' 
          ? 'Previous Close' 
          : 'Live Market LTP';

      setWaccSyncResult({
        type: 'success',
        msg: `Auto-populated ${updatedCount} stocks with ${methodLabel}. You can fine-tune rates anytime!`,
        accountId: targetAccountId
      });
      setTimeout(() => setWaccSyncResult(null), 6000);
    } catch (err) {
      console.error("[AutoPopulateWacc Error]:", err);
    }
  };

  // ── Unified AI Analyst Engine Integration (Secure Backend Proxy + Local Fallback) ──
  const SEBON_DISCLAIMER = `\n\n---\n> ⚠️ **SEBON Regulatory Notice & Risk Disclaimer**: This analysis is generated automatically by artificial intelligence algorithms for informational, quantitative research and educational simulations only. It does NOT constitute financial advice, investment recommendations, or an endorsement to buy or sell securities under Securities Board of Nepal (SEBON) regulations. Past performance is not indicative of future returns. Stock trading on NEPSE involves capital loss risk. Consult a licensed SEBON investment advisor before making financial decisions.`;

  const getActiveLLMName = () => {
    return 'Drabyashree Institutional AI Proxy';
  };

  const callLLM = async (prompt) => {
    try {
      const res = await generateNepseAiContent(prompt, {
        systemPrompt: 'You are an expert Nepalese Stock Market (NEPSE) quantitative analyst. Always respond in clear Markdown with headers, bullet points, and bold text. Include explicit BUY, HOLD, or SELL recommendations based strictly on NEPSE risk models.'
      });
      if (res && res.text) {
        return { text: res.text, source: res.source || 'Proxy GURU AI' };
      }
    } catch (e) {
      console.warn('[Portfolio AI] Backend proxy failed, falling back to local heuristics:', e.message);
    }
    return { text: null, source: 'Local Heuristic' };
  };

  const getLocalPortfolioHeuristics = (holdingsList) => {
    let text = "### 📊 NEPSE Hub Local Offline Analysis\n\n";
    text += "Your online AI APIs are currently offline or keys are not configured. Here is the local heuristic evaluation of your portfolio:\n\n";
    (holdingsList || []).forEach(h => {
      const units = Number.isFinite(h?.units) ? h.units : 0;
      const wacc = Number.isFinite(h?.wacc) ? h.wacc : 100;
      const curPrice = Number.isFinite(h?.currentPrice) ? h.currentPrice : wacc;
      const plPercent = Number.isFinite(h?.plPercent) ? h.plPercent : 0;
      const isProfit = plPercent >= 0;

      text += `* **${h?.symbol || 'SCRIP'}**: ${units} shares. cost base: Rs. ${wacc.toFixed(2)}, current: Rs. ${curPrice.toFixed(2)}. Return: **${isProfit ? '+' : ''}${plPercent.toFixed(2)}%**.\n`;
      if (plPercent < -50) {
        text += `  - *Verdict*: **SEVERE DRAWDOWN / CAPITAL RISK**. Position is down ${plPercent.toFixed(1)}%. Review company solvency, NPL, and audit qualifications before allocating more capital. Do not blind-average down on distressed assets.\n`;
      } else if (plPercent < -15) {
        text += `  - *Verdict*: **ACCUMULATE / AVERAGE DOWN**. You are at a drawdown. If company fundamentals and cash flows remain intact, gradual accumulation will lower your cost basis.\n`;
      } else if (plPercent > 20) {
        text += `  - *Verdict*: **PARTIAL TAKE PROFIT**. Sitting on a substantial gain (+${plPercent.toFixed(1)}%). Consider locking in profits into risk-free assets or trailing stop-losses.\n`;
      } else {
        text += `  - *Verdict*: **HOLD**. Normal range fluctuations. Monitor sector rotation and volume.\n`;
      }
    });
    return text + SEBON_DISCLAIMER;
  };

  const getLocalStockHeuristics = (holding, mStock) => {
    const sym = holding?.symbol || mStock?.symbol || 'SCRIP';
    const units = Number.isFinite(holding?.units) ? holding.units : 0;
    const wacc = Number.isFinite(holding?.wacc) ? holding.wacc : 100;
    const ltp = Number.isFinite(mStock?.ltp) ? mStock.ltp : (Number.isFinite(holding?.currentPrice) ? holding.currentPrice : wacc);
    const pChange = Number.isFinite(mStock?.pChange) ? mStock.pChange : 0;
    const rsi = Number.isFinite(mStock?.rsi) ? mStock.rsi : 50;
    const plPercent = Number.isFinite(holding?.plPercent) ? holding.plPercent : (wacc > 0 ? ((ltp - wacc) / wacc) * 100 : 0);

    let text = `### 📊 NEPSE Hub Local Analysis — ${sym}\n\n`;
    text += `* **Average Buying Price (WACC)**: Rs. ${wacc.toFixed(2)}\n`;
    text += `* **Last Traded Price (LTP)**: Rs. ${ltp.toFixed(2)} (${pChange >= 0 ? '+' : ''}${pChange.toFixed(2)}%)\n`;
    text += `* **Holdings**: ${units} units (P/L: ${plPercent >= 0 ? '+' : ''}${plPercent.toFixed(2)}%)\n`;
    text += `* **Technical Status**:\n`;
    if (rsi < 35) {
      text += `  - **RSI (14)**: ${rsi.toFixed(2)} (Oversold 🟢). Favorable mean-reversion setup.\n`;
      text += `  - **Verdict**: **ACCUMULATE / BUY**. Strong risk-to-reward ratio with disciplined stop-loss.\n`;
    } else if (rsi > 70) {
      text += `  - **RSI (14)**: ${rsi.toFixed(2)} (Overbought 🔴). Momentum exhausted.\n`;
      text += `  - **Verdict**: **SELL / TAKE PROFIT**. Expect short-term pullbacks; tighten trailing stops.\n`;
    } else {
      text += `  - **RSI (14)**: ${rsi.toFixed(2)} (Neutral ⚪). Consolidation phase.\n`;
      text += `  - **Verdict**: **HOLD**. Trend in equilibrium.\n`;
    }
    return text + SEBON_DISCLAIMER;
  };

  const handleAnalyzePortfolio = async () => {
    if (holdings.length === 0) {
      alert("Your portfolio is empty! Add some transactions or sync MeroShare first.");
      return;
    }

    setSelectedAiStock(null);
    setAiLoading(true);
    setAiResult('');
    setShowAiModal(true);
    
    // Construct Prompt
    let prompt = "You are a professional Nepalese stock market technical analyst. Analyze my current stock portfolio and give a concise Buy, Sell, or Hold recommendation for each stock based on my WACC vs LTP. Give a short 1-sentence reasoning for each. Here is my portfolio:\n\n";
    holdings.forEach(h => {
      prompt += `- ${h.symbol}: ${h.units} units @ WACC Rs. ${Number(h.wacc || 0).toFixed(2)}, Current LTP: Rs. ${h.currentPrice}, P/L: ${Number(h.plPercent || 0).toFixed(2)}%\n`;
    });
    prompt += "\nFormat your response cleanly with markdown. Use bullet points.";

    try {
      const { text, source } = await callLLM(prompt);
      if (text) {
        setAiResult(text + `\n\n---\n*Analysis engine: ${source}*` + SEBON_DISCLAIMER);
      } else {
        setAiResult(getLocalPortfolioHeuristics(holdings));
      }
    } catch (err) {
      console.error('[AI Portfolio Analysis] Error:', err.message);
      setAiResult(`Analysis failed: ${err.message}. Please check your internet connection or API keys.`);
    }
    setAiLoading(false);
  };

  const handleAnalyzeSingleStock = async (holding) => {
    const mStock = marketStocks.find(s => s.symbol === holding.symbol);
    if (!mStock) {
       alert(`Live data for ${holding.symbol} is currently unavailable.`);
       return;
    }
    
    setSelectedAiStock(holding);
    setAiLoading(true);
    setAiResult('');
    setShowAiModal(true);
    
    const prompt = `You are a Tier-1 institutional quantitative analyst specializing exclusively in the Nepal Stock Exchange (NEPSE). You have deep knowledge of Nepal's macroeconomic policies, SEBON regulations, and Nepalese investor psychology.

Analyze this specific stock from my portfolio:
## Stock: ${mStock.name || mStock.symbol} (${mStock.symbol})

### My Portfolio Context:
- **Holdings**: ${holding.units} units
- **WACC (Average Buy Price)**: NPR ${Number(holding.wacc || 0).toFixed(2)}
- **Current P/L**: ${Number(holding.plPercent || 0).toFixed(2)}%

### Live Market Data:
- Sector: ${mStock.sector}
- Last Traded Price (LTP): NPR ${mStock.ltp} (${mStock.pChange > 0 ? '+' : ''}${mStock.pChange}%)
- 52W Range: NPR ${mStock.low52w} - NPR ${mStock.high52w}
- Fundamentals: EPS ${mStock.eps}, P/E ${mStock.pe}, Book Value NPR ${mStock.bookValue}
- Technicals: RSI(14) ${mStock.rsi}, MACD (${mStock.macd?.line} / Signal: ${mStock.macd?.signal})
- Moving Averages: 20EMA(NPR ${mStock.ema20}), 50EMA(NPR ${mStock.ema50})

Based on this data, provide a robust analysis using this exact markdown structure:

### 1. 🏆 Ultimate Verdict
(Must clearly state **STRONG BUY**, **BUY**, **HOLD**, **SELL**, or **STRONG SELL** based on my specific WACC of NPR ${Number(holding.wacc || 0).toFixed(2)}. Should I average down, take profit, or hold? Provide a target price and stop-loss.)

### 2. 📊 Technical & Order Flow Analysis
(Analyze RSI, MACD, and EMAs. Detect any Smart Money Concepts like Fair Value Gaps (FVG) or Liquidity Sweeps based on price action.)

### 3. 🏢 Fundamental Health
(Evaluate the EPS, P/E, and Book Value. Is it overvalued compared to the sector?)

### 4. 🇳🇵 Macro & Political Influences
(How do current Nepal Rastra Bank (NRB) policies or political shifts impact this sector?)`;

    try {
      const { text, source } = await callLLM(prompt);
      if (text) {
        setAiResult(text + `\n\n---\n*Analysis engine: ${source}*` + SEBON_DISCLAIMER);
      } else {
        setAiResult(getLocalStockHeuristics(holding, mStock));
      }
    } catch (err) {
      console.error('[AI Single Stock Analysis] Error:', err.message);
      setAiResult(`Analysis failed: ${err.message}. Please check your internet connection or API keys.`);
    }
    setAiLoading(false);
  };

  // --- Core Calculations ---
  
  const getManualHoldingsRaw = () => {
    const holdingsMap = {};
    // Sort strictly by transaction date ascending; on identical dates process buys/acquisitions before sells
    const txOrder = (t) => (t === 'sell' ? 1 : 0);
    const chronologicalTxs = [...transactions].sort((a, b) => {
      const da = String(a?.date || '');
      const db = String(b?.date || '');
      if (da !== db) return da.localeCompare(db);
      return txOrder(a?.type) - txOrder(b?.type);
    });
    const manualCustomWaccMap = getCustomWaccMap(userId, 'manual');
    const globalCustomWaccMap = getCustomWaccMap(userId);

    chronologicalTxs.forEach(tx => {
      const sym = String(tx.symbol || '').trim().toUpperCase();
      const qty = Number(tx.quantity) || 0;
      const px = Number(tx.price) || 0;
      if (!sym || qty <= 0) return;
      if (!holdingsMap[sym]) {
        holdingsMap[sym] = { symbol: sym, units: 0, totalInvestedCost: 0, wacc: 0, waccSource: 'MANUAL_LEDGER', isCustomWacc: true };
      }
      const holding = holdingsMap[sym];

      if (tx.type === 'bonus') {
        // Mandatory CDSC/IRD rule: Bonus shares carry Rs. 100 face value with ZERO brokerage/SEBON/DP fees
        holding.units += qty;
        holding.totalInvestedCost += qty * 100;
        holding.wacc = holding.units > 0 ? holding.totalInvestedCost / holding.units : 0;
      } else if (tx.type === 'ipo' || tx.type === 'fpo' || tx.type === 'rights' || tx.feesIncluded) {
        // Mandatory NEPSE rule: IPO/FPO/Rights (and pre-computed TMS WACC imports) incur ZERO extra buy fees
        holding.units += qty;
        holding.totalInvestedCost += qty * px;
        holding.wacc = holding.units > 0 ? holding.totalInvestedCost / holding.units : 0;
      } else if (tx.type === 'buy') {
        const details = calculateBuyDetails(qty, px);
        holding.units += qty;
        holding.totalInvestedCost += details.totalAmount;
        holding.wacc = holding.units > 0 ? holding.totalInvestedCost / holding.units : 0;
      } else {
        const previousUnits = holding.units;
        holding.units = Math.max(0, holding.units - qty);
        if (previousUnits > 0) {
          holding.totalInvestedCost = holding.units * holding.wacc;
        } else {
          holding.totalInvestedCost = 0;
        }
      }
    });

    return Object.values(holdingsMap).map(h => {
      const customOverride = manualCustomWaccMap[h.symbol] || globalCustomWaccMap[h.symbol];
      const customVal = typeof customOverride === 'object' ? customOverride.wacc : Number(customOverride);
      if (customVal && customVal > 0) {
        h.wacc = Number(customVal.toFixed(2));
        h.totalInvestedCost = Number((h.units * h.wacc).toFixed(2));
        h.waccSource = (typeof customOverride === 'object' && customOverride.source) || 'CUSTOM_USER_SET';
        h.isCustomWacc = true;
      }
      return h;
    }).filter(h => h.units > 0);
  };

  const getMeroshareHoldingsRaw = () => {
    const holdingsMap = {};
    meroshareProfiles.forEach(p => {
      (p.holdings || []).forEach(h => {
        const sym = (h.symbol || '').trim().toUpperCase();
        if (!holdingsMap[sym]) {
          holdingsMap[sym] = {
            symbol: sym,
            name: h.name || sym,
            units: 0,
            totalInvestedCost: 0,
            wacc: 0,
            currentLtp: h.currentLtp || 0,
            prevClose: h.prevClose || 0,
            valueAsOfLTP: 0,
            valueAsOfPrevClose: 0,
            allHaveLtpVal: true,
            allHavePrevCloseVal: true
          };
        }
        const u = Number(h.units) || 0;
        holdingsMap[sym].units += u;
        holdingsMap[sym].totalInvestedCost += (u * (Number(h.wacc) || 100));
        if (h.currentLtp > 0) holdingsMap[sym].currentLtp = h.currentLtp;
        if (h.prevClose > 0) holdingsMap[sym].prevClose = h.prevClose;
        if (h.valueAsOfLTP > 0) holdingsMap[sym].valueAsOfLTP += Number(h.valueAsOfLTP);
        else holdingsMap[sym].allHaveLtpVal = false;
        if (h.valueAsOfPrevClose > 0) holdingsMap[sym].valueAsOfPrevClose += Number(h.valueAsOfPrevClose);
        else holdingsMap[sym].allHavePrevCloseVal = false;
      });
    });

    return Object.values(holdingsMap).map(h => {
      h.wacc = h.units > 0 ? h.totalInvestedCost / h.units : 100;
      // Prevent partial-account valuation drop when one family account lacks valueAsOfPrevClose/valueAsOfLTP
      if (!h.allHaveLtpVal) h.valueAsOfLTP = h.currentLtp > 0 ? Number((h.units * h.currentLtp).toFixed(2)) : 0;
      if (!h.allHavePrevCloseVal) h.valueAsOfPrevClose = h.prevClose > 0 ? Number((h.units * h.prevClose).toFixed(2)) : 0;
      return h;
    }).filter(h => h.units > 0);
  };

  const getConsolidatedHoldingsRaw = (manual, meroshare) => {
    const map = {};
    [...manual, ...meroshare].forEach(h => {
      if (!map[h.symbol]) {
        map[h.symbol] = {
          symbol: h.symbol,
          name: h.name || h.symbol,
          units: 0,
          totalInvestedCost: 0,
          wacc: 0,
          currentLtp: h.currentLtp || 0,
          prevClose: h.prevClose || 0,
          valueAsOfLTP: 0,
          valueAsOfPrevClose: 0
        };
      }
      map[h.symbol].units += h.units;
      map[h.symbol].totalInvestedCost += h.totalInvestedCost;
      if (h.currentLtp > 0) map[h.symbol].currentLtp = h.currentLtp;
      if (h.prevClose > 0) map[h.symbol].prevClose = h.prevClose;
    });
    return Object.values(map).map(h => {
      h.wacc = h.units > 0 ? h.totalInvestedCost / h.units : 100;
      if (h.prevClose > 0) {
        h.valueAsOfPrevClose = Number((h.units * h.prevClose).toFixed(2));
      }
      if (h.currentLtp > 0) {
        h.valueAsOfLTP = Number((h.units * h.currentLtp).toFixed(2));
      }
      return h;
    }).filter(h => h.units > 0);
  };

  const manualRaw = getManualHoldingsRaw();
  const meroshareRaw = getMeroshareHoldingsRaw();
  
  let activeRaw = [];
  if (activeView === 'manual') activeRaw = manualRaw;
  else if (activeView === 'meroshare') activeRaw = meroshareRaw;
  else activeRaw = getConsolidatedHoldingsRaw(manualRaw, meroshareRaw);

  const resolveScripValuation = (h, mode = valuationMode) => {
    const safeSym = (h.symbol || '').trim().toUpperCase();
    const histStock = valuationDate ? historicalPriceMap[safeSym] : null;
    if (valuationDate && histStock) {
      const histLtp = Number(histStock.ltp || histStock.close || 0);
      const histPrev = Number(histStock.prevClose || histStock.open || histLtp || 0);
      const px = mode === 'prevClose' ? (histPrev || histLtp) : (histLtp || histPrev);
      if (px > 0) {
        return { price: px, value: Number((h.units * px).toFixed(2)) };
      }
    }

    const marketStock = marketStocks.find(s => (s.symbol || '').trim().toUpperCase() === safeSym);
    const base = guessScripBasePrice(safeSym, h.wacc);

    const marketPrevClose = marketStock ? (marketStock.prevClose || marketStock.previousClose || marketStock.close || 0) : 0;
    const marketLtp = marketStock ? (marketStock.ltp || marketStock.lastTradedPrice || marketStock.price || 0) : 0;

    const prevClosePrice = h.prevClose > 0
      ? h.prevClose
      : (h.valueAsOfPrevClose > 0 && h.units > 0
          ? (h.valueAsOfPrevClose / h.units)
          : (marketPrevClose > 0 ? marketPrevClose : (h.currentLtp || marketLtp || base)));

    const ltpPrice = h.currentLtp > 0
      ? h.currentLtp
      : (h.valueAsOfLTP > 0 && h.units > 0
          ? (h.valueAsOfLTP / h.units)
          : (marketLtp > 0 ? marketLtp : (h.prevClose || marketPrevClose || base)));

    const livePrice = marketLtp > 0 ? marketLtp : ltpPrice;

    if (mode === 'prevClose') {
      const val = h.valueAsOfPrevClose > 0 ? h.valueAsOfPrevClose : Number((h.units * prevClosePrice).toFixed(2));
      return { price: prevClosePrice, value: val };
    } else if (mode === 'ltp') {
      const val = h.valueAsOfLTP > 0 ? h.valueAsOfLTP : Number((h.units * ltpPrice).toFixed(2));
      return { price: ltpPrice, value: val };
    } else {
      const val = Number((h.units * livePrice).toFixed(2));
      return { price: livePrice, value: val };
    }
  };

  const holdings = activeRaw.map(h => {
    const safeSym = (h.symbol || '').trim().toUpperCase();
    const marketStock = marketStocks.find(s => (s.symbol || '').trim().toUpperCase() === safeSym);
    const { price: effectivePrice, value: currentValue } = resolveScripValuation(h, valuationMode);
    const profitLoss = currentValue - h.totalInvestedCost;
    const plPercent = h.totalInvestedCost > 0 ? (profitLoss / h.totalInvestedCost) * 100 : 0;
    const enriched = {
      ...h,
      currentPrice: effectivePrice,
      currentValue,
      profitLoss,
      plPercent
    };
    const signal = classifyHoldingActionSignal(enriched, marketStock);

    return {
      ...enriched,
      stockChange: marketStock?.change || 0,
      stockPchange: marketStock?.pChange || 0,
      signal
    };
  });

  // Aggregate Portfolio totals
  const totalCost = holdings.reduce((sum, h) => sum + h.totalInvestedCost, 0);
  const totalValue = holdings.reduce((sum, h) => sum + h.currentValue, 0);
  const totalPL = totalValue - totalCost;
  const totalPLPercent = totalCost > 0 ? (totalPL / totalCost) * 100 : 0;

  const totalMeroshareLtp = meroshareProfiles.reduce((acc, p) => {
    return acc + (p.holdings || []).reduce((sum, h) => sum + (h.valueAsOfLTP > 0 ? h.valueAsOfLTP : (h.units * (h.currentLtp || h.prevClose || guessScripBasePrice(h.symbol, h.wacc)))), 0);
  }, 0);

  const totalMerosharePrevClose = activeRaw.reduce((sum, h) => {
    const safeSym = (h.symbol || '').trim().toUpperCase();
    const marketStock = marketStocks.find(s => (s.symbol || '').trim().toUpperCase() === safeSym);
    const prevPrice = h.valueAsOfPrevClose > 0 ? (h.valueAsOfPrevClose / (h.units || 1)) : (h.prevClose || marketStock?.previousClose || marketStock?.prevClose || h.currentLtp || guessScripBasePrice(safeSym, h.wacc));
    return sum + (h.units * prevPrice);
  }, 0);

  const totalLiveVal = activeRaw.reduce((sum, h) => {
    const safeSym = (h.symbol || '').trim().toUpperCase();
    const marketStock = marketStocks.find(s => (s.symbol || '').trim().toUpperCase() === safeSym);
    const lp = (marketStock && marketStock.ltp > 0) ? marketStock.ltp : (h.currentLtp || h.prevClose || guessScripBasePrice(safeSym, h.wacc));
    return sum + (h.units * lp);
  }, 0);

  // Prepare allocation chart data
  const sortedHoldings = [...holdings].sort((a, b) => b.currentValue - a.currentValue);
  const stockChartHoldings = [];
  let otherSum = 0;
  sortedHoldings.forEach((h, idx) => {
    if (idx < 5) {
      stockChartHoldings.push({ symbol: h.symbol, value: h.currentValue });
    } else {
      otherSum += h.currentValue;
    }
  });
  if (otherSum > 0) {
    stockChartHoldings.push({ symbol: 'Others', value: otherSum });
  }

  const sectorHoldingsMap = {};
  holdings.forEach(h => {
    const marketStock = marketStocks.find(s => (s.symbol || '').trim().toUpperCase() === h.symbol) || {};
    let sector = marketStock.sector || 'Others';
    if (sector.length > 20) sector = sector.substring(0, 20) + '...';
    sectorHoldingsMap[sector] = (sectorHoldingsMap[sector] || 0) + h.currentValue;
  });
  const sectorChartHoldings = Object.entries(sectorHoldingsMap)
    .map(([sector, value]) => ({ symbol: sector, value }))
    .sort((a,b) => b.value - a.value);

  const chartHoldings = allocationView === 'stock' ? stockChartHoldings : sectorChartHoldings;

  const formatRs = (value) => {
    return new Intl.NumberFormat('en-NP', {
      style: 'currency',
      currency: 'NPR',
      minimumFractionDigits: 1,
      maximumFractionDigits: 1
    }).format(value).replace('NPR', 'Rs.');
  };

  const handleToggleAccountFilter = (accId, filterType) => {
    setAccountSignalFilters(prev => ({
      ...prev,
      [accId]: prev[accId] === filterType ? 'all' : filterType
    }));
  };

  const getProcessedHoldings = (rawHoldings, accountId = '', applyGlobalFilter = true) => {
    let list = rawHoldings.map(h => {
      const safeSym = (h.symbol || '').trim().toUpperCase();
      const marketStock = marketStocks.find(s => (s.symbol || '').trim().toUpperCase() === safeSym);
      const { price: effectivePrice, value: currentValue } = resolveScripValuation(h, valuationMode);
      const totalCost = h.totalInvestedCost || (h.units * (h.wacc || 100));
      const profitLoss = currentValue - totalCost;
      const plPercent = totalCost > 0 ? (profitLoss / totalCost) * 100 : 0;
      const enriched = {
        ...h,
        currentPrice: effectivePrice,
        currentValue,
        profitLoss,
        plPercent
      };
      const signal = classifyHoldingActionSignal(enriched, marketStock);
      return {
        ...enriched,
        stockChange: marketStock?.change || 0,
        stockPchange: marketStock?.pChange || 0,
        sector: marketStock?.sector || 'Other',
        signal
      };
    }).filter(h => h.units > 0);

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(h => (h.symbol || '').toLowerCase().includes(q) || (h.name || '').toLowerCase().includes(q));
    }

    if (applyGlobalFilter) {
      if (filterPnl === 'profit') {
        list = list.filter(h => h.profitLoss > 0);
      } else if (filterPnl === 'loss') {
        list = list.filter(h => h.profitLoss < 0);
      } else if (filterPnl === 'book_profit') {
        list = list.filter(h => h.signal?.type === 'BOOK_PROFIT' || h.signal?.type === 'SUPER_GAIN');
      } else if (filterPnl === 'stop_loss') {
        list = list.filter(h => h.signal?.type === 'STOP_LOSS' || h.signal?.type === 'DEFENSE_ALERT');
      } else if (filterPnl === 'breakout') {
        list = list.filter(h => h.signal?.type === 'BREAKOUT' || h.signal?.type === 'ACCUMULATE');
      } else if (filterPnl === 'hold_ride') {
        list = list.filter(h => h.signal?.type === 'HOLD_RIDE' || h.signal?.type === 'HOLD_WAIT');
      }
    }

    return list;
  };

  const getFilteredAccountHoldings = (rawHoldings, accountId = '') => {
    const allHoldings = getProcessedHoldings(rawHoldings, accountId, false);
    const activeAccFilter = accountSignalFilters[accountId] || 'all';

    let list = allHoldings;
    if (activeAccFilter === 'profit' || activeAccFilter === 'book_profit') {
      list = allHoldings.filter(h => h.signal?.type === 'BOOK_PROFIT' || h.signal?.type === 'SUPER_GAIN');
    } else if (activeAccFilter === 'defense' || activeAccFilter === 'stop_loss') {
      list = allHoldings.filter(h => h.signal?.type === 'STOP_LOSS' || h.signal?.type === 'DEFENSE_ALERT');
    } else if (activeAccFilter === 'breakout') {
      list = allHoldings.filter(h => h.signal?.type === 'BREAKOUT' || h.signal?.type === 'ACCUMULATE');
    } else if (activeAccFilter === 'hold' || activeAccFilter === 'hold_ride') {
      list = allHoldings.filter(h => h.signal?.type === 'HOLD_RIDE' || h.signal?.type === 'HOLD_WAIT');
    } else if (filterPnl !== 'all') {
      if (filterPnl === 'profit') list = allHoldings.filter(h => h.profitLoss > 0);
      else if (filterPnl === 'loss') list = allHoldings.filter(h => h.profitLoss < 0);
      else if (filterPnl === 'book_profit') list = allHoldings.filter(h => h.signal?.type === 'BOOK_PROFIT' || h.signal?.type === 'SUPER_GAIN');
      else if (filterPnl === 'stop_loss') list = allHoldings.filter(h => h.signal?.type === 'STOP_LOSS' || h.signal?.type === 'DEFENSE_ALERT');
      else if (filterPnl === 'breakout') list = allHoldings.filter(h => h.signal?.type === 'BREAKOUT' || h.signal?.type === 'ACCUMULATE');
      else if (filterPnl === 'hold_ride') list = allHoldings.filter(h => h.signal?.type === 'HOLD_RIDE' || h.signal?.type === 'HOLD_WAIT');
    }
    return list;
  };

  const renderHoldingRow = (h, accountId = '') => {
    const isProfit = h.profitLoss >= 0;
    const marketStock = marketStocks.find(s => (s.symbol || '').trim().toUpperCase() === h.symbol) || {};
    const sector = marketStock.sector || h.sector || 'Stock';
    const rowKey = `${accountId || 'gen'}_${h.symbol}`;
    const signal = h.signal || classifyHoldingActionSignal(h, marketStock);

    return (
      <div 
        key={rowKey} 
        style={{ 
          padding: '12px 14px', 
          marginBottom: 0,
          background: isProfit ? 'rgba(16,185,129,0.03)' : 'rgba(244,63,94,0.03)',
          border: `1px solid ${isProfit ? 'rgba(16,185,129,0.2)' : 'rgba(244,63,94,0.2)'}`,
          borderRadius: 14,
          transition: 'all 0.15s ease',
          boxShadow: '0 2px 10px rgba(0,0,0,0.2)'
        }}
      >
        {/* ── ROW 1: Symbol, Sector, and Total Value ── */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 900, fontSize: 15, color: 'var(--text-primary)', letterSpacing: '0.02em' }}>
              {h.symbol}
            </span>
            <span className="badge badge-primary" style={{ fontSize: 12, padding: '1px 6px' }}>
              {sector}
            </span>
          </div>
          <div style={{ fontSize: 15, fontWeight: 900, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>
            {formatRs(h.currentValue)}
          </div>
        </div>

        {/* ── ROW 2: Badges on left, P&L Pill on right ── */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
            {/* Action Signal Badge */}
            {signal && (
              <span style={{
                fontSize: 12,
                fontWeight: 900,
                padding: '2px 8px',
                borderRadius: 6,
                background: signal.bg,
                color: signal.color,
                border: `1px solid ${signal.border}`,
                letterSpacing: '0.02em',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4
              }}>
                {signal.badge}
              </span>
            )}

            {/* CDSC / WACC Origin Badge */}
            {(h.waccSource === 'CDSC_WACC' || h.waccSource === 'CDSC_MY_HOLDING_DECLARED') ? (
              <span style={{ fontSize: 12, background: 'rgba(16,185,129,0.18)', color: '#34d399', border: '1px solid rgba(16,185,129,0.3)', padding: '1.5px 6px', borderRadius: 4, fontWeight: 800 }}>✓ CDSC WACC (MeroShare)</span>
            ) : h.waccSource === 'MANUAL_LEDGER' ? (
              <span style={{ fontSize: 12, background: 'rgba(16,185,129,0.15)', color: '#34d399', border: '1px solid rgba(16,185,129,0.25)', padding: '1.5px 6px', borderRadius: 4, fontWeight: 800 }}>📖 Manual Ledger</span>
            ) : h.waccSource === 'BROKER_TMS' ? (
              <span style={{ fontSize: 12, background: 'rgba(99,102,241,0.2)', color: '#818cf8', border: '1px solid rgba(99,102,241,0.35)', padding: '1.5px 6px', borderRadius: 4, fontWeight: 800 }}>🏛️ Broker TMS</span>
            ) : h.waccSource && String(h.waccSource).startsWith('ESTIMATED_') ? (
              <span style={{ fontSize: 12, background: 'rgba(56,189,248,0.18)', color: '#38bdf8', border: '1px solid rgba(56,189,248,0.3)', padding: '1.5px 6px', borderRadius: 4, fontWeight: 800 }}>📊 Estimated</span>
            ) : h.waccSource === 'CDSC_PURCHASE_SOURCE_UNCONFIRMED' ? (
              <span style={{ fontSize: 12, background: 'rgba(56,189,248,0.18)', color: '#38bdf8', border: '1px solid rgba(56,189,248,0.3)', padding: '1.5px 6px', borderRadius: 4, fontWeight: 800 }}>⚡ Broker Staged</span>
            ) : h.waccSource === 'IPO_ALLOTMENT' ? (
              <span style={{ fontSize: 12, background: 'rgba(16,185,129,0.15)', color: '#34d399', border: '1px solid rgba(16,185,129,0.25)', padding: '1.5px 6px', borderRadius: 4, fontWeight: 800 }}>🎯 IPO</span>
            ) : h.waccSource === 'CUSTOM_USER_SET' || (h.isCustomWacc && h.waccSource !== 'FALLBACK_BASE_PRICE') ? (
              <span style={{ fontSize: 12, background: 'rgba(234,179,8,0.2)', color: '#fbbf24', border: '1px solid rgba(234,179,8,0.35)', padding: '1.5px 6px', borderRadius: 4, fontWeight: 800 }}>✏️ Custom WACC</span>
            ) : (
              <span style={{ fontSize: 12, background: 'rgba(244,63,94,0.15)', color: '#f87171', border: '1px solid rgba(244,63,94,0.3)', padding: '1.5px 6px', borderRadius: 4, fontWeight: 800 }}>⚠️ Unconfirmed (Rs. 100)</span>
            )}
          </div>

          {/* Return P&L Badge & Telegram Toggle */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              onClick={(e) => handleToggleStockTelegram(e, h)}
              disabled={togglingSymbol === (h.symbol || '').toUpperCase()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                background: trackedSymbols.has((h.symbol || '').toUpperCase()) ? 'rgba(56,189,248,0.2)' : 'rgba(255,255,255,0.06)',
                border: `1px solid ${trackedSymbols.has((h.symbol || '').toUpperCase()) ? 'rgba(56,189,248,0.5)' : 'rgba(255,255,255,0.15)'}`,
                color: trackedSymbols.has((h.symbol || '').toUpperCase()) ? '#38bdf8' : 'var(--text-muted)',
                padding: '2px 7px',
                borderRadius: 6,
                fontSize: 11,
                fontWeight: 800,
                cursor: togglingSymbol === (h.symbol || '').toUpperCase() ? 'wait' : 'pointer',
                opacity: togglingSymbol === (h.symbol || '').toUpperCase() ? 0.7 : 1
              }}
              title={trackedSymbols.has((h.symbol || '').toUpperCase()) ? "Armed on Telegram! Click to disable" : "Arm Stop-Loss & Target exit alert on Telegram"}
            >
              <Bell style={{ width: 11, height: 11 }} />
              {togglingSymbol === (h.symbol || '').toUpperCase()
                ? 'Saving...'
                : trackedSymbols.has((h.symbol || '').toUpperCase())
                  ? `🛡️ Guard Armed${trackedMap[(h.symbol || '').toUpperCase()]?.stopLoss ? ` (SL ${trackedMap[(h.symbol || '').toUpperCase()].stopLoss})` : ''}`
                  : '🔔 Alert'}
            </button>
            <span style={{
              display: 'inline-flex', alignItems: 'center', gap: 3,
              background: isProfit ? 'rgba(16,185,129,0.12)' : 'rgba(244,63,94,0.12)',
              border: `1px solid ${isProfit ? 'rgba(16,185,129,0.3)' : 'rgba(244,63,94,0.3)'}`,
              color: isProfit ? 'var(--bull)' : '#f87171',
              padding: '2px 8px', borderRadius: 6, fontSize: 12, fontWeight: 800,
              fontFamily: 'var(--font-mono)'
            }}>
              {isProfit ? <ArrowUpRight style={{ width: 12, height: 12 }} /> : <ArrowDownRight style={{ width: 12, height: 12 }} />}
              {isProfit ? '+' : ''}{Number(h.plPercent || 0).toFixed(2)}% ({formatRs(h.profitLoss)})
            </span>
          </div>
        </div>

        {/* ── ROW 3: Holding Metrics Strip (Units @ LTP • WACC [Edit] • Total Cost • Last Mod) ── */}
        <div style={{
          fontSize: 12,
          color: 'var(--text-secondary)',
          background: 'rgba(255,255,255,0.02)',
          border: '1px solid rgba(255,255,255,0.05)',
          borderRadius: 8,
          padding: '6px 10px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 6,
          marginBottom: (h.hasQuantityMismatch || h.hasCostMismatch) ? 6 : (signal?.advice ? 8 : 10)
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{h.units} Units</span>
            <span style={{ color: 'var(--text-muted)' }}>@</span>
            <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{formatRs(h.currentPrice)}</span>
            {h.waccCalculatedQuantity != null && h.waccCalculatedQuantity !== h.units && (
              <span style={{ fontSize: 11, color: '#fbbf24', background: 'rgba(234,179,8,0.12)', padding: '1px 5px', borderRadius: 4, fontWeight: 700 }}>
                WACC Qty: {h.waccCalculatedQuantity}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ color: 'var(--text-muted)' }}>WACC:</span>
            <strong style={{ color: (h.waccSource === 'FALLBACK_BASE_PRICE') ? '#fbbf24' : 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>
              {formatRs(h.waccRate || h.wacc)}
            </strong>
            {h.totalCostOfCapital != null && (
              <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                (Cost: {formatRs(h.totalCostOfCapital)})
              </span>
            )}
            {h.lastModifiedDate && (
              <span style={{ fontSize: 10, color: 'var(--text-muted)' }} title={`Last modified date in CDSC: ${h.lastModifiedDate}`}>
                {h.lastModifiedDate}
              </span>
            )}
            {h.waccSource === 'FALLBACK_BASE_PRICE' && (
              <button 
                type="button"
                onClick={(e) => { 
                  e.stopPropagation(); 
                  handleConfirmHoldingAsIpo(h.symbol, accountId);
                }}
                style={{ 
                  background: 'rgba(16,185,129,0.18)', 
                  border: '1px solid rgba(16,185,129,0.45)', 
                  color: '#34d399', 
                  borderRadius: 5, 
                  padding: '2px 7px', 
                  fontSize: 12, 
                  cursor: 'pointer', 
                  display: 'inline-flex', 
                  alignItems: 'center', 
                  gap: 3, 
                  fontWeight: 800 
                }}
                title="Confirm this holding as IPO allotment at par (Rs. 100)"
              >
                🎯 Confirm IPO
              </button>
            )}
            <button 
              type="button"
              onClick={(e) => { 
                e.stopPropagation(); 
                setEditingScrip(rowKey); 
                setQuickWaccInput(String(h.wacc || '')); 
              }}
              style={{ 
                background: h.waccSource === 'FALLBACK_BASE_PRICE' ? 'rgba(234,179,8,0.2)' : 'rgba(255,255,255,0.08)', 
                border: h.waccSource === 'FALLBACK_BASE_PRICE' ? '1px solid rgba(234,179,8,0.5)' : '1px solid rgba(255,255,255,0.15)', 
                color: h.waccSource === 'FALLBACK_BASE_PRICE' ? '#fbbf24' : 'var(--text-primary)', 
                borderRadius: 5, 
                padding: '2px 7px', 
                fontSize: 12, 
                cursor: 'pointer', 
                display: 'inline-flex', 
                alignItems: 'center', 
                gap: 3, 
                fontWeight: 800 
              }}
              title={h.waccSource === 'FALLBACK_BASE_PRICE' ? "Unconfirmed purchase rate! Click to enter real buy price" : "Edit purchase rate / WACC"}
            >
              <Edit3 style={{ width: 10, height: 10 }} /> {h.waccSource === 'FALLBACK_BASE_PRICE' ? 'Fix Rate' : 'Edit'}
            </button>
          </div>
        </div>

        {/* Quantity difference warning note if held quantity differs from WACC quantity */}
        {h.hasQuantityMismatch && h.quantityNote && (
          <div style={{
            fontSize: 11,
            color: '#fbbf24',
            background: 'rgba(234,179,8,0.08)',
            border: '1px solid rgba(234,179,8,0.25)',
            borderRadius: 6,
            padding: '4px 8px',
            marginBottom: 8,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            lineHeight: 1.4
          }}>
            <AlertCircle style={{ width: 13, height: 13, flexShrink: 0, color: '#fbbf24' }} />
            <span>{h.quantityNote}</span>
          </div>
        )}

        {/* Cost calculation mismatch warning if detected */}
        {h.hasCostMismatch && h.costMismatchNote && (
          <div style={{
            fontSize: 11,
            color: '#f87171',
            background: 'rgba(244,63,94,0.08)',
            border: '1px solid rgba(244,63,94,0.25)',
            borderRadius: 6,
            padding: '4px 8px',
            marginBottom: 8,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            lineHeight: 1.4
          }}>
            <AlertCircle style={{ width: 13, height: 13, flexShrink: 0, color: '#f87171' }} />
            <span>{h.costMismatchNote}</span>
          </div>
        )}

        {/* ── Inline Quick WACC Edit Box (If active for this row) ── */}
        {editingScrip === rowKey && (
          <div 
            onClick={e => e.stopPropagation()} 
            style={{
              marginBottom: 8,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              background: '#0d131f',
              padding: '8px 12px',
              borderRadius: 8,
              border: '1px solid var(--primary-light)',
              boxShadow: '0 4px 20px rgba(0,0,0,0.6)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Buy Rate: Rs.</span>
              <input 
                type="number" 
                step="0.01" 
                autoFocus 
                value={quickWaccInput} 
                onChange={e => setQuickWaccInput(e.target.value)} 
                placeholder="e.g. 350"
                style={{ flex: 1, height: 28, fontSize: 12, padding: '0 8px', background: '#080c14', border: '1px solid var(--border)', borderRadius: 4, color: '#fff', fontFamily: 'var(--font-mono)' }} 
              />
              <button 
                type="button" 
                onClick={() => handleQuickSaveWacc(h.symbol, quickWaccInput, accountId)} 
                className="btn-primary btn-xs" 
                style={{ padding: '4px 10px', fontSize: 12, height: 28, borderRadius: 4, fontWeight: 800 }}
              >
                Save
              </button>
              <button 
                type="button" 
                onClick={() => setEditingScrip(null)} 
                className="btn-secondary btn-xs" 
                style={{ padding: '4px 8px', fontSize: 12, height: 28, borderRadius: 4 }}
              >
                ✕
              </button>
            </div>
            {/* Quick 1-tap Presets */}
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Quick Fill:</span>
              <button
                type="button"
                onClick={() => {
                  setQuickWaccInput('100');
                  handleQuickSaveWacc(h.symbol, '100', accountId, 'IPO_ALLOTMENT');
                }}
                className="btn-secondary btn-xs"
                style={{ fontSize: 11, padding: '2px 7px', background: 'rgba(16,185,129,0.15)', color: '#34d399', border: '1px solid rgba(16,185,129,0.3)', borderRadius: 4, fontWeight: 700 }}
              >
                🎯 IPO (Rs. 100)
              </button>
              {Number(h.currentPrice || h.currentLtp || 0) > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const ltp = String(Number(h.currentPrice || h.currentLtp).toFixed(2));
                    setQuickWaccInput(ltp);
                    handleQuickSaveWacc(h.symbol, ltp, accountId, 'ESTIMATED_LTP');
                  }}
                  className="btn-secondary btn-xs"
                  style={{ fontSize: 11, padding: '2px 7px', background: 'rgba(56,189,248,0.15)', color: '#38bdf8', border: '1px solid rgba(56,189,248,0.3)', borderRadius: 4, fontWeight: 700 }}
                >
                  ⚡ LTP (Rs. {Number(h.currentPrice || h.currentLtp).toFixed(1)})
                </button>
              )}
              {Number(h.prevClose || 0) > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const prev = String(Number(h.prevClose).toFixed(2));
                    setQuickWaccInput(prev);
                    handleQuickSaveWacc(h.symbol, prev, accountId, 'ESTIMATED_PREV_CLOSE');
                  }}
                  className="btn-secondary btn-xs"
                  style={{ fontSize: 11, padding: '2px 7px', background: 'rgba(255,255,255,0.08)', color: 'var(--text-secondary)', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 4, fontWeight: 700 }}
                >
                  📊 Prev Close (Rs. {Number(h.prevClose).toFixed(1)})
                </button>
              )}
            </div>
          </div>
        )}

        {/* ── ROW 4: Action Advice Box (Full Width, Tidy Typography) ── */}
        {signal?.advice && (
          <div style={{ 
            marginBottom: 10,
            fontSize: 12, 
            color: signal.color || 'var(--text-secondary)', 
            background: signal.bg || 'rgba(255,255,255,0.03)',
            padding: '7px 10px',
            borderRadius: 8,
            border: `1px solid ${signal.border || 'var(--border)'}`,
            display: 'flex',
            alignItems: 'flex-start',
            gap: 6,
            lineHeight: 1.45
          }}>
            <span style={{ flexShrink: 0 }}>💡</span>
            <span style={{ fontWeight: 500 }}>{signal.advice}</span>
          </div>
        )}

        {/* ── Trailing Stop & Capital Preservation Guardian ── */}
        {(() => {
          const ltp = Number(h.currentPrice || 0);
          const wacc = Number(h.wacc || 0);
          if (ltp <= 0 || wacc <= 0) return null;
          
          const isDeepProfit = ltp >= wacc * 1.08;
          const trailingStopPrice = isDeepProfit ? +(ltp * 0.94).toFixed(1) : +(wacc * 0.93).toFixed(1);
          const distToStopPct = +(((ltp - trailingStopPrice) / ltp) * 100).toFixed(1);
          const isStopBreached = ltp <= trailingStopPrice;

          return (
            <div style={{
              marginBottom: 8,
              padding: '6px 10px',
              borderRadius: 8,
              background: isStopBreached ? 'rgba(239, 68, 68, 0.12)' : isDeepProfit ? 'rgba(16, 185, 129, 0.08)' : 'rgba(255, 255, 255, 0.02)',
              border: `1px solid ${isStopBreached ? 'rgba(239, 68, 68, 0.35)' : isDeepProfit ? 'rgba(16, 185, 129, 0.25)' : 'rgba(255, 255, 255, 0.06)'}`,
              fontSize: 12,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 4
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span>{isStopBreached ? '🚨' : isDeepProfit ? '🛡️' : '🔒'}</span>
                <span style={{ color: isStopBreached ? '#f87171' : isDeepProfit ? '#34d399' : '#94a3b8', fontWeight: 800 }}>
                  {isStopBreached ? 'STOP TRIGGERED' : isDeepProfit ? 'PROFIT TRAILING STOP' : 'PROTECTIVE STOP'}
                </span>
                <span style={{ color: '#ffffff', fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
                  Rs. {trailingStopPrice}
                </span>
              </div>
              <div style={{ color: isStopBreached ? '#f87171' : '#64748b', fontSize: 12, fontFamily: 'var(--font-mono)' }}>
                {isStopBreached ? 'Breached — Review Exit' : `Buffer: ${distToStopPct}% • T+2 Settlement Safe`}
              </div>
            </div>
          );
        })()}

        {/* ── ROW 5: Action Buttons (Entry/Exit Plan & AI Guru) ── */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, borderTop: '1px solid rgba(255,255,255,0.05)', paddingTop: 8 }}>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); handleOpenInEntryExitAnalyzer(h.symbol); }}
            className="btn-secondary btn-xs"
            style={{
              width: '100%',
              fontSize: 12,
              padding: '6px 10px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 5,
              background: 'rgba(56,189,248,0.12)',
              borderColor: 'rgba(56,189,248,0.35)',
              color: '#38bdf8',
              borderRadius: 8,
              fontWeight: 800
            }}
            title="Open full Entry/Exit Strategy Plan for this stock"
          >
            <Target style={{ width: 12, height: 12 }} /> Entry/Exit Plan
          </button>
          <button 
            type="button"
            onClick={(e) => { e.stopPropagation(); handleAnalyzeSingleStock(h); }}
            className="btn-secondary btn-xs"
            style={{
              width: '100%',
              fontSize: 12,
              padding: '6px 10px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 5,
              background: 'rgba(168,85,247,0.12)',
              borderColor: 'rgba(168,85,247,0.35)',
              color: '#d8b4fe',
              borderRadius: 8,
              fontWeight: 800
            }}
          >
            <Sparkles style={{ width: 12, height: 12 }} /> AI Guru
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="portfolio-view-container" style={{ width: '100%', boxSizing: 'border-box', padding: '12px 10px' }}>

      {/* ── 1. PORTFOLIO TOP SEARCH BAR (Dashboard Styled) ── */}
      <div style={{ position: 'relative', marginBottom: 12 }}>
        <div style={{
          display: 'flex', alignItems: 'center',
          background: 'rgba(255,255,255,0.04)', border: '1px solid var(--border)',
          borderRadius: 14, padding: '0 12px', height: 42
        }}>
          <Search style={{ width: 16, height: 16, color: 'var(--text-muted)', marginRight: 8, flexShrink: 0 }} />
          <input
            type="text"
            style={{
              background: 'none', border: 'none', color: '#fff', fontSize: 14,
              flex: 1, minWidth: 0, outline: 'none'
            }}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            data-form-type="other"
            placeholder="Search holdings by scrip or company..."
            value={searchInput}
            onChange={e => handleSearchChange(e.target.value)}
          />
          {searchInput && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                clearSearch();
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                clearSearch();
              }}
              style={{
                background: 'rgba(255,255,255,0.15)', border: 'none', borderRadius: '50%',
                width: 24, height: 24, display: 'flex', alignItems: 'center', justifyContent: 'center',
                cursor: 'pointer', color: '#cbd5e1', flexShrink: 0, marginLeft: 6, zIndex: 10
              }}
              title="Clear search"
              aria-label="Clear search"
            >
              <X style={{ width: 14, height: 14 }} />
            </button>
          )}
        </div>
      </div>

      {/* ── 2. PORTFOLIO SOURCE VIEW CHIPS (Dashboard Pill Style) ── */}
      <div style={{
        display: 'flex', gap: 8, overflowX: 'auto', padding: '0 0 12px',
        scrollbarWidth: 'none', borderBottom: '1px solid var(--border)', marginBottom: 14
      }}>
        {[
          { id: 'consolidated', label: 'Consolidated', icon: Layers, count: holdings.length, color: 'var(--primary-light)' },
          { id: 'meroshare', label: 'MeroShare Demat', icon: ShieldCheck, count: meroshareProfiles.reduce((acc, p) => acc + (p.holdings?.length || 0), 0), color: 'var(--bull)' },
          { id: 'manual', label: 'Manual Ledger', icon: BookOpen, count: manualRaw.length, color: '#f59e0b' }
        ].map(t => {
          const isActive = activeView === t.id;
          return (
            <button
              key={t.id}
              onClick={() => {
                triggerHaptic(25);
                setActiveView(t.id);
              }}
              style={{
                background: isActive ? 'var(--primary)' : 'rgba(255,255,255,0.03)',
                color: isActive ? '#fff' : 'var(--text-secondary)',
                border: `1px solid ${isActive ? 'var(--primary)' : 'var(--border)'}`,
                borderRadius: 12, padding: '8px 14px', fontSize: 12, fontWeight: 800,
                cursor: 'pointer', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 6,
                boxShadow: isActive ? '0 0 16px rgba(79,70,229,0.3)' : 'none',
                transition: 'all 0.15s'
              }}
            >
              <t.icon style={{ width: 14, height: 14, color: isActive ? '#fff' : t.color }} />
              {t.label}
              <span style={{
                fontSize: 12, padding: '1px 6px', borderRadius: 10,
                background: isActive ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.06)',
                color: isActive ? '#fff' : 'var(--text-muted)',
                fontWeight: 800
              }}>
                {t.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* ── 3. HERO NET WORTH CARD (Dashboard Index Style) ── */}
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 16, padding: '16px 18px', marginBottom: 14, boxShadow: 'var(--shadow-card)' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Briefcase style={{ width: 18, height: 18, color: 'var(--primary-light)', flexShrink: 0 }} />
            <h2 style={{ fontSize: 16, fontWeight: 900, color: 'var(--text-primary)', margin: 0 }}>
              {activeView === 'consolidated' ? 'Consolidated Net Worth' : activeView === 'meroshare' ? 'MeroShare Demat Valuation' : 'Manual Ledger Portfolio'}
            </h2>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <button 
              onClick={handleSyncAllToTelegram}
              disabled={syncingTelegram}
              className="btn-xs"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                background: 'rgba(56, 189, 248, 0.15)',
                border: '1px solid rgba(56, 189, 248, 0.4)',
                color: '#38bdf8',
                borderRadius: 8,
                padding: '5px 10px',
                fontWeight: 800,
                cursor: 'pointer'
              }}
              title="Sync your real portfolio holdings to Telegram for real-time Stop-Loss and Target alerts"
            >
              <Bell style={{ width: 13, height: 13 }} />
              {syncingTelegram ? 'Syncing...' : 'Sync to Telegram'}
            </button>
            <button
              onClick={() => setShowKeyModal(true)}
              className="btn-xs"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                background: 'rgba(16, 185, 129, 0.12)',
                border: '1px solid rgba(16, 185, 129, 0.35)',
                color: '#34d399',
                borderRadius: 8,
                padding: '5px 8px',
                fontWeight: 700,
                cursor: 'pointer'
              }}
              title="Manage Cloud Sync & Telegram Alert Key"
            >
              <Key style={{ width: 12, height: 12 }} />
              <span style={{ fontSize: 11 }}>Key</span>
            </button>
            <button 
              onClick={handleAnalyzePortfolio}
              className="btn-secondary btn-xs"
              style={{ display: 'flex', alignItems: 'center', gap: 4, background: 'rgba(168,85,247,0.12)', borderColor: 'rgba(168,85,247,0.35)', color: '#d8b4fe', borderRadius: 8, padding: '5px 10px', fontWeight: 800 }}
            >
              <Sparkles style={{ width: 13, height: 13 }} /> Guru AI
            </button>
            <button 
              onClick={() => setShowImportModal(true)}
              className="btn-secondary btn-xs"
              style={{ display: 'flex', alignItems: 'center', gap: 4, background: 'rgba(59,130,246,0.12)', borderColor: 'rgba(59,130,246,0.35)', color: '#60a5fa', borderRadius: 8, padding: '5px 10px', fontWeight: 800 }}
              title="Import portfolio from MeroShare My Holdings table, TMS Trade Book, or CSV"
            >
              <FileText style={{ width: 13, height: 13 }} /> Import MeroShare / CSV
            </button>
            {activeView !== 'meroshare' && (
              <button 
                onClick={() => setShowAddForm(!showAddForm)}
                className="btn-primary btn-xs"
                style={{ display: 'flex', alignItems: 'center', gap: 4, borderRadius: 8, padding: '5px 10px', fontWeight: 800 }}
              >
                <Plus style={{ width: 13, height: 13 }} /> Add Trade
              </button>
            )}
          </div>
        </div>

        {telegramSyncMsg && (
          <div style={{
            background: 'rgba(56, 189, 248, 0.12)',
            border: '1px solid rgba(56, 189, 248, 0.35)',
            color: '#38bdf8',
            padding: '8px 12px',
            borderRadius: 8,
            fontSize: 12,
            fontWeight: 700,
            marginBottom: 10,
            display: 'flex',
            alignItems: 'center',
            gap: 6
          }}>
            <Bell style={{ width: 14, height: 14 }} />
            {telegramSyncMsg}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 8 }}>
          <div>
            <div style={{ fontSize: 28, fontWeight: 900, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)', letterSpacing: '-0.02em' }}>
              {formatRs(totalValue)}
            </div>
            <div style={{ fontSize: 12, color: valuationMode === 'prevClose' ? 'var(--bull)' : valuationMode === 'ltp' ? '#38bdf8' : 'var(--primary-light)', fontWeight: 800, marginTop: 4, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <span style={{ display: 'inline-block', width: 7, height: 7, borderRadius: '50%', flexShrink: 0, background: valuationMode === 'prevClose' ? 'var(--bull)' : valuationMode === 'ltp' ? '#38bdf8' : 'var(--primary-light)' }} />
                Active Feed: {valuationDate ? `Historical Session (${valuationDate}) · ` : ''}{valuationMode === 'prevClose' ? 'MeroShare Official (Previous Close)' : valuationMode === 'ltp' ? 'MeroShare Official (LTP)' : 'Live NEPSE Market'}
              </span>
              {availableValuationDates.length > 0 && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 4 }}>
                  <select
                    aria-label="Portfolio Valuation Date"
                    title="Select historical session date for portfolio valuation"
                    value={valuationDate}
                    onChange={(e) => {
                      triggerHaptic(15);
                      setValuationDate(e.target.value);
                    }}
                    style={{
                      background: valuationDate ? 'rgba(56, 189, 248, 0.14)' : 'rgba(255,255,255,0.05)',
                      border: valuationDate ? '1px solid rgba(56, 189, 248, 0.45)' : '1px solid var(--border)',
                      color: valuationDate ? '#38bdf8' : 'var(--text-secondary)',
                      borderRadius: 6,
                      padding: '2px 6px',
                      fontSize: 10.5,
                      fontWeight: 700,
                      cursor: 'pointer'
                    }}
                  >
                    <option value="" style={{ background: '#0f172a', color: '#e2e8f0' }}>Latest Session</option>
                    {availableValuationDates.slice(0, 30).map((dt) => (
                      <option key={dt} value={dt} style={{ background: '#0f172a', color: '#e2e8f0' }}>{dt}</option>
                    ))}
                  </select>
                  {valuationDate && (
                    <button
                      type="button"
                      onClick={() => setValuationDate('')}
                      title="Reset portfolio valuation to Latest Session"
                      style={{
                        background: 'none',
                        border: 'none',
                        color: '#fb7185',
                        fontSize: 11,
                        fontWeight: 900,
                        cursor: 'pointer',
                        padding: '0 3px'
                      }}
                    >
                      ×
                    </button>
                  )}
                </span>
              )}
              {totalValue > 10000 && (
                <button
                  type="button"
                  onClick={() => {
                    syncCapitalWithPortfolio(totalValue);
                    setTelegramSyncMsg(`✅ Synced Rs. ${Math.round(totalValue).toLocaleString()} as Active Sizing Capital for Signals!`);
                    setTimeout(() => setTelegramSyncMsg(''), 4000);
                  }}
                  style={{
                    marginLeft: 6,
                    background: 'rgba(99, 102, 241, 0.15)',
                    border: '1px solid rgba(99, 102, 241, 0.35)',
                    color: '#818cf8',
                    padding: '2px 8px',
                    borderRadius: 6,
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                  title="Scale all smart alerts & execution tickets to your authentic portfolio value"
                >
                  ⚡ Sync Capital to Signals
                </button>
              )}
              {onSwitchToSimulator && (
                <button
                  type="button"
                  onClick={onSwitchToSimulator}
                  style={{
                    marginLeft: 6,
                    background: 'rgba(99, 102, 241, 0.15)',
                    border: '1px solid rgba(99, 102, 241, 0.35)',
                    color: '#a5b4fc',
                    padding: '2px 8px',
                    borderRadius: 6,
                    fontSize: 10.5,
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                  title="Open Dynamic Capital & Risk Simulator"
                >
                  🛡️ Risk Simulator
                </button>
              )}
            </div>
          </div>
          
          <div style={{ textAlign: 'right' }}>
            <div style={{
              display: 'inline-flex', alignItems: 'center', gap: 4,
              background: totalPL >= 0 ? 'rgba(16,185,129,0.15)' : 'rgba(244,63,94,0.15)',
              border: `1px solid ${totalPL >= 0 ? 'rgba(16,185,129,0.4)' : 'rgba(244,63,94,0.4)'}`,
              color: totalPL >= 0 ? 'var(--bull)' : '#f87171',
              padding: '4px 10px', borderRadius: 8, fontSize: 13, fontWeight: 900
            }}>
              {totalPL >= 0 ? <ArrowUpRight style={{ width: 15, height: 15 }} /> : <ArrowDownRight style={{ width: 15, height: 15 }} />}
              {totalPL >= 0 ? '+' : ''}{Number(totalPLPercent || 0).toFixed(2)}%
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3, fontWeight: 700 }}>
              {totalPL >= 0 ? 'Profit: ' : 'Loss: '}{formatRs(Math.abs(totalPL))}
            </div>
          </div>
        </div>

        {/* 3-Way Valuation Mode Switcher (Dashboard Pill Style) */}
        <div style={{ display: 'flex', gap: 6, margin: '14px 0 12px', background: 'rgba(255,255,255,0.03)', padding: 4, borderRadius: 12, border: '1px solid var(--border)' }}>
          {[
            { id: 'prevClose', label: 'Prev Close', color: 'var(--bull)' },
            { id: 'ltp', label: 'LTP', color: '#38bdf8' },
            { id: 'live', label: 'Live Market', color: 'var(--primary-light)' }
          ].map(m => {
            const isActive = valuationMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  triggerHaptic(25);
                  setValuationMode(m.id);
                }}
                style={{
                  flex: 1, padding: '8px 4px', fontSize: 12, fontWeight: 800, borderRadius: 8, cursor: 'pointer',
                  background: isActive ? (m.id === 'prevClose' ? 'rgba(16,185,129,0.2)' : m.id === 'ltp' ? 'rgba(56,189,248,0.2)' : 'rgba(91,94,244,0.25)') : 'transparent',
                  color: isActive ? '#ffffff' : 'var(--text-muted)',
                  border: isActive ? `1px solid ${m.color}` : '1px solid transparent',
                  boxShadow: isActive ? `0 0 10px ${m.color}30` : 'none',
                  transition: 'all 0.15s',
                  whiteSpace: 'nowrap'
                }}
              >
                {m.label}
              </button>
            );
          })}
        </div>

        {/* 4-Stat Breadth Matrix (Invested, Gain, Scrips, Balance) */}
        <div className="portfolio-stat-grid" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
          <div style={{ background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.05)', borderRadius: 10, padding: '8px 6px', textAlign: 'center' }}>
            <div style={{ color: 'var(--text-muted)', fontSize: 12, textTransform: 'uppercase', fontWeight: 800 }}>Invested</div>
            <div style={{ fontWeight: 800, color: 'var(--text-primary)', fontSize: 12.5, fontFamily: 'var(--font-mono)', marginTop: 2 }}>{formatRs(totalCost)}</div>
          </div>
          <div style={{ background: totalPL >= 0 ? 'rgba(16,185,129,0.06)' : 'rgba(244,63,94,0.06)', border: `1px solid ${totalPL >= 0 ? 'rgba(16,185,129,0.2)' : 'rgba(244,63,94,0.2)'}`, borderRadius: 10, padding: '8px 6px', textAlign: 'center' }}>
            <div style={{ color: 'var(--text-muted)', fontSize: 12, textTransform: 'uppercase', fontWeight: 800 }}>Total P&L</div>
            <div style={{ fontWeight: 800, color: totalPL >= 0 ? 'var(--bull)' : '#F43F5E', fontSize: 12, fontFamily: 'var(--font-mono)', marginTop: 2 }}>
              {totalPL >= 0 ? '+' : ''}{Number(totalPLPercent || 0).toFixed(1)}%
            </div>
          </div>
          <div style={{ background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.05)', borderRadius: 10, padding: '8px 6px', textAlign: 'center' }}>
            <div style={{ color: 'var(--text-muted)', fontSize: 12, textTransform: 'uppercase', fontWeight: 800 }}>Holdings</div>
            <div style={{ fontWeight: 800, color: 'var(--primary-light)', fontSize: 13, fontFamily: 'var(--font-mono)', marginTop: 2 }}>{holdings.length} Scrips</div>
          </div>
          <div style={{ background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.05)', borderRadius: 10, padding: '8px 6px', textAlign: 'center' }}>
            <div style={{ color: 'var(--text-muted)', fontSize: 12, textTransform: 'uppercase', fontWeight: 800 }}>Net Return</div>
            <div style={{ fontWeight: 800, color: totalPL >= 0 ? 'var(--bull)' : '#F43F5E', fontSize: 12, fontFamily: 'var(--font-mono)', marginTop: 2 }}>{formatRs(totalPL)}</div>
          </div>
        </div>

        {/* Mini Comparison Bar */}
        <div style={{ marginTop: 10, background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.05)', borderRadius: 8, padding: '8px 10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
          <span style={{ color: 'var(--text-muted)' }}>
            {activeView === 'meroshare' ? 'MeroShare Prev Close: ' : activeView === 'manual' ? 'Manual Prev Close: ' : 'Portfolio Prev Close: '}
            <strong style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>{formatRs(totalMerosharePrevClose)}</strong>
          </span>
          <span style={{ color: 'var(--text-muted)' }}>
            Live Market: <strong style={{ color: 'var(--primary-light)', fontFamily: 'var(--font-mono)' }}>{formatRs(totalLiveVal)}</strong>
          </span>
        </div>

        {/* Fiduciary / Broker disclaimer banner */}
        <div style={{ marginTop: 6, fontSize: 11, color: 'var(--text-muted)', textAlign: 'center', opacity: 0.85 }}>
          ℹ️ Profit/loss and capital-gains figures are estimates, confirm with your broker.
        </div>
      </div>

      {/* ── 3B. QUANTITATIVE ACTION & P&L FILTER CHIPS ── */}
      <div style={{ display: 'flex', gap: 6, marginBottom: 14, overflowX: 'auto', paddingBottom: 4, scrollbarWidth: 'none' }}>
        {[
          { id: 'all', label: `All (${holdings.length})`, icon: Target, color: 'var(--primary-light)' },
          { id: 'book_profit', label: `🎯 Book Profit (${holdings.filter(h => h.signal?.type === 'BOOK_PROFIT' || h.signal?.type === 'SUPER_GAIN').length})`, icon: Trophy, color: '#10B981' },
          { id: 'stop_loss', label: `🛑 Defense/SL (${holdings.filter(h => h.signal?.type === 'STOP_LOSS' || h.signal?.type === 'DEFENSE_ALERT').length})`, icon: AlertTriangle, color: '#F43F5E' },
          { id: 'breakout', label: `⚡ Breakout/Buy (${holdings.filter(h => h.signal?.type === 'BREAKOUT' || h.signal?.type === 'ACCUMULATE').length})`, icon: Flame, color: '#38bdf8' },
          { id: 'hold_ride', label: `🛡️ Hold (${holdings.filter(h => h.signal?.type === 'HOLD_RIDE' || h.signal?.type === 'HOLD_WAIT').length})`, icon: Clock, color: '#a855f7' },
          { id: 'profit', label: `In Profit (${holdings.filter(h => h.profitLoss > 0).length})`, icon: TrendingUp, color: 'var(--bull)' },
          { id: 'loss', label: `In Loss (${holdings.filter(h => h.profitLoss < 0).length})`, icon: TrendingDown, color: '#F43F5E' }
        ].map(chip => (
          <button
            key={chip.id}
            type="button"
            onClick={() => {
              triggerHaptic(25);
              setFilterPnl(chip.id);
            }}
            style={{
              background: filterPnl === chip.id ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.03)',
              border: `1px solid ${filterPnl === chip.id ? chip.color : 'var(--border)'}`,
              color: filterPnl === chip.id ? '#ffffff' : 'var(--text-secondary)',
              borderRadius: 10, padding: '6px 12px', fontSize: 12, fontWeight: 700,
              cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 5, transition: 'all 0.15s',
              whiteSpace: 'nowrap', flexShrink: 0
            }}
          >
            <chip.icon style={{ width: 12, height: 12, color: chip.color }} />
            {chip.label}
          </button>
        ))}
      </div>

      {/* Allocation breakdown chart */}
      {holdings.length > 0 && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <h3 className="section-title" style={{ marginBottom: 0 }}>Portfolio Allocation</h3>
            <div style={{ display: 'flex', background: 'rgba(255,255,255,0.05)', borderRadius: '20px', padding: 2 }}>
              <button 
                onClick={() => setAllocationView('stock')}
                style={{ background: allocationView === 'stock' ? 'var(--primary-light)' : 'transparent', color: allocationView === 'stock' ? '#fff' : 'var(--text-muted)', border: 'none', borderRadius: '20px', padding: '4px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer', transition: '0.2s' }}>
                Stock
              </button>
              <button 
                onClick={() => setAllocationView('sector')}
                style={{ background: allocationView === 'sector' ? 'var(--primary-light)' : 'transparent', color: allocationView === 'sector' ? '#fff' : 'var(--text-muted)', border: 'none', borderRadius: '20px', padding: '4px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer', transition: '0.2s' }}>
                Sector
              </button>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 24, padding: '4px 8px' }}>
            <div style={{ position: 'relative', width: 120, height: 120, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <svg width="120" height="120" viewBox="0 0 120 120">
                <circle cx="60" cy="60" r="45" fill="transparent" stroke="rgba(255,255,255,0.03)" strokeWidth="12" />
                {(() => {
                  let cumulativeOffset = 0;
                  const radius = 45;
                  const circumference = 2 * Math.PI * radius; // ~282.74
                  const colors = ['#5b5ef4', '#06b6d4', '#a855f7', '#f59e0b', '#10B981', '#8b92a8'];
                  
                  return chartHoldings.map((ch, idx) => {
                    const pct = ch.value / (totalValue || 1);
                    const strokeLength = pct * circumference;
                    const offset = cumulativeOffset;
                    cumulativeOffset += strokeLength;
                    return (
                      <circle
                        key={ch.symbol}
                        cx="60"
                        cy="60"
                        r={radius}
                        fill="transparent"
                        stroke={colors[idx % colors.length]}
                        strokeWidth="12"
                        strokeDasharray={`${strokeLength} ${circumference}`}
                        strokeDashoffset={-offset}
                        transform="rotate(-90 60 60)"
                        style={{ transition: 'stroke-dashoffset 0.5s ease' }}
                      />
                    );
                  });
                })()}
              </svg>
              <div style={{ position: 'absolute', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
                <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>{allocationView === 'stock' ? 'Assets' : 'Sectors'}</span>
                <span style={{ fontSize: 13, fontWeight: 900, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>{chartHoldings.length}</span>
              </div>
            </div>

            {/* Side Legend */}
            {(() => {
              const colors = ['#5b5ef4', '#06b6d4', '#a855f7', '#f59e0b', '#10B981', '#8b92a8'];
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
                  {chartHoldings.map((ch, idx) => {
                    const pct = (ch.value / (totalValue || 1)) * 100;
                    return (
                      <div key={ch.symbol} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ width: 8, height: 8, borderRadius: '50%', background: colors[idx % colors.length], display: 'inline-block' }}></span>
                          <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{ch.symbol}</span>
                        </div>
                        <span style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{Number(pct || 0).toFixed(2)}%</span>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>

          {/* Sector Concentration Alert Guard */}
          {(() => {
            const overConcentrated = sectorChartHoldings.filter(s => (s.value / (totalValue || 1)) > 0.35);
            if (overConcentrated.length === 0 || totalValue <= 0) return null;
            return (
              <div style={{
                margin: '10px 8px 4px 8px',
                padding: '9px 12px',
                borderRadius: 10,
                background: 'rgba(239, 68, 68, 0.08)',
                border: '1px solid rgba(239, 68, 68, 0.25)',
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                fontSize: 12,
                lineHeight: 1.45,
                color: '#f87171'
              }}>
                <span style={{ fontSize: 13, flexShrink: 0 }}>⚠️</span>
                <div>
                  <strong style={{ color: '#ffffff' }}>High Sector Concentration Warning:</strong>
                  {overConcentrated.map(sc => {
                    const pct = ((sc.value / totalValue) * 100).toFixed(1);
                    return (
                      <div key={sc.symbol} style={{ marginTop: 2 }}>
                        • <strong>{sc.symbol}</strong> accounts for <strong>{pct}%</strong> of total portfolio value.
                      </div>
                    );
                  })}
                  <div style={{ color: '#cbd5e1', marginTop: 4, fontSize: 12 }}>
                    In NEPSE, regulatory interventions by NRB or sector-wide policy changes trigger correlated downturns. Recommended maximum allocation per sector is 30%.
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Transaction input form */}
      {showAddForm && activeView !== 'meroshare' && (
        <form onSubmit={handleAddTransaction} className="card" style={{ marginBottom: 16 }}>
          <h3 className="section-title" style={{ marginBottom: 12 }}>Log Buy/Sell Transaction</h3>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6, marginBottom: 14, background: 'rgba(255,255,255,0.03)', padding: 4, borderRadius: 12, border: '1px solid var(--border)' }}>
            {[
              { id: 'buy', label: 'BUY', bg: 'var(--primary)' },
              { id: 'sell', label: 'SELL', bg: 'var(--bear)' },
              { id: 'ipo', label: 'IPO/Rights', bg: '#059669' },
              { id: 'bonus', label: 'Bonus (100)', bg: '#7c3aed' }
            ].map(opt => (
              <button
                key={opt.id}
                type="button"
                onClick={() => { setType(opt.id); if (opt.id === 'bonus') setPrice(100); }}
                style={{
                  padding: '8px 4px', borderRadius: 8, fontSize: 11.5, fontWeight: 800,
                  border: 'none', cursor: 'pointer',
                  background: type === opt.id ? opt.bg : 'transparent',
                  color: type === opt.id ? '#ffffff' : 'var(--text-muted)'
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}>
            <div>
              <label className="input-label">Stock Symbol</label>
              <div style={{ position: 'relative' }}>
                <input 
                  list="portfolio-stocks-list"
                  value={symbol} 
                  onChange={e => setSymbol(e.target.value)} 
                  className="input"
                  placeholder="Search symbol or name..."
                  style={{ paddingRight: symbol ? 28 : undefined }}
                />
                {symbol && (
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setSymbol('');
                    }}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setSymbol('');
                    }}
                    style={{
                      position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)',
                      background: 'rgba(255,255,255,0.15)', border: 'none', borderRadius: '50%',
                      width: 20, height: 20, color: '#cbd5e1', cursor: 'pointer',
                      fontSize: 12, fontWeight: 'bold', display: 'flex', alignItems: 'center', justifyContent: 'center',
                      zIndex: 10
                    }}
                    title="Clear symbol"
                    aria-label="Clear symbol"
                  >
                    ✕
                  </button>
                )}
              </div>
              <datalist id="portfolio-stocks-list">
                {marketStocks.map(s => (
                  <option key={s.symbol} value={s.symbol}>{s.name !== s.symbol ? `${s.name} (${s.symbol})` : s.symbol}</option>
                ))}
              </datalist>
            </div>
            <div>
              <label className="input-label">Date</label>
              <input type="date" required value={date} onChange={e => setDate(e.target.value)} className="input" />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 16 }}>
            <div>
              <label className="input-label">Quantity</label>
              <input type="number" required value={quantity} onChange={e => setQuantity(Math.max(1, parseInt(e.target.value) || 1))} className="input" />
            </div>
            <div>
              <label className="input-label">Price per Share (Rs.)</label>
              <input type="number" step="0.01" required value={price} onChange={e => setPrice(Math.max(0.1, parseFloat(e.target.value) || 0))} className="input" />
            </div>
          </div>

          <button type="submit" className="btn-primary" style={{ width: '100%', padding: '10px 0' }}>Add to Ledger</button>
        </form>
      )}

      {/* Holdings List — Separated by Account */}
      {(manualRaw.length > 0 || meroshareProfiles.some(p => p.holdings && p.holdings.length > 0)) && (
        <div style={{ marginBottom: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 className="section-title" style={{ marginBottom: 0 }}>Active Demat Accounts & Ledgers</h3>
            <button
              type="button"
              onClick={handleOpenWaccModal}
              className="btn-secondary btn-xs"
              style={{ display: 'flex', alignItems: 'center', gap: 5, background: 'rgba(234,179,8,0.12)', borderColor: 'rgba(234,179,8,0.3)', color: '#fbbf24', fontSize: 12, fontWeight: 800, padding: '5px 10px', borderRadius: 'var(--radius-sm)' }}
            >
              <Edit3 style={{ width: 12, height: 12 }} /> Manage All WACCs
            </button>
          </div>

          {/* 1. Manual Ledger Holdings (Shown if manual ledger selected or consolidated) */}
          {(activeView === 'manual' || activeView === 'consolidated') && manualRaw.length > 0 && (() => {
            const processedAll = getProcessedHoldings(manualRaw, 'manual', false);
            const subCost = processedAll.reduce((sum, h) => sum + (h.units * (h.wacc || 100)), 0);
            const subValue = processedAll.reduce((sum, h) => sum + h.currentValue, 0);
            const subPL = subValue - subCost;
            const subPLPct = subCost > 0 ? (subPL / subCost) * 100 : 0;
            const bookProfitCount = processedAll.filter(h => h.signal?.type === 'BOOK_PROFIT' || h.signal?.type === 'SUPER_GAIN').length;
            const defenseCount = processedAll.filter(h => h.signal?.type === 'STOP_LOSS' || h.signal?.type === 'DEFENSE_ALERT').length;
            const breakoutCount = processedAll.filter(h => h.signal?.type === 'BREAKOUT' || h.signal?.type === 'ACCUMULATE').length;
            const holdCount = processedAll.filter(h => h.signal?.type === 'HOLD_RIDE' || h.signal?.type === 'HOLD_WAIT').length;
            const activeAccFilter = accountSignalFilters['manual'] || 'all';
            const displayHoldings = getFilteredAccountHoldings(manualRaw, 'manual');

            return (
              <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 16, padding: '14px 16px', boxShadow: 'var(--shadow-card)' }}>
                {/* ── Tier 1: Identity & Value ── */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 10 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <h3 style={{ fontSize: 14.5, fontWeight: 900, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6, margin: 0 }}>
                      <BookOpen style={{ width: 16, height: 16, color: '#f59e0b', flexShrink: 0 }} />
                      <span>Manual Ledger Portfolio</span>
                    </h3>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Offline Ledger</span>
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        • {displayHoldings.length === processedAll.length ? `${processedAll.length} Scrips` : `Showing ${displayHoldings.length} of ${processedAll.length} Scrips`}
                      </span>
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <div style={{ fontSize: 14.5, fontWeight: 900, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>
                      {formatRs(subValue)}
                    </div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: subPL >= 0 ? 'var(--bull)' : '#F43F5E' }}>
                      {subPL >= 0 ? '+' : ''}{Number(subPLPct || 0).toFixed(2)}% ({formatRs(subPL)})
                    </div>
                  </div>
                </div>

                {/* ── Tier 2: Summative Action Indicators & Filters ── */}
                  <>
                    {(bookProfitCount > 0 || defenseCount > 0 || breakoutCount > 0 || holdCount > 0 || activeAccFilter !== 'all') && (
                      <div style={{ display: 'flex', gap: 5, marginBottom: 12, paddingBottom: 10, borderBottom: '1px solid rgba(255,255,255,0.06)', flexWrap: 'wrap', alignItems: 'center' }}>
                        {activeAccFilter !== 'all' && (
                          <button
                            type="button"
                            onClick={() => handleToggleAccountFilter('manual', 'all')}
                            style={{
                              fontSize: 12,
                              fontWeight: 800,
                              padding: '3px 8px',
                              borderRadius: 6,
                              background: 'rgba(255,255,255,0.08)',
                              color: 'var(--text-secondary)',
                              border: '1px solid rgba(255,255,255,0.2)',
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3
                            }}
                          >
                            ✕ All ({processedAll.length})
                          </button>
                        )}
                        {bookProfitCount > 0 && (
                          <button
                            type="button"
                            onClick={() => handleToggleAccountFilter('manual', 'profit')}
                            style={{
                              fontSize: 12,
                              fontWeight: 800,
                              padding: '3px 8px',
                              borderRadius: 6,
                              background: (activeAccFilter === 'profit' || activeAccFilter === 'book_profit') ? 'rgba(16,185,129,0.35)' : 'rgba(16,185,129,0.12)',
                              color: (activeAccFilter === 'profit' || activeAccFilter === 'book_profit') ? '#ffffff' : '#34d399',
                              border: `1px solid ${(activeAccFilter === 'profit' || activeAccFilter === 'book_profit') ? '#10b981' : 'rgba(16,185,129,0.3)'}`,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              boxShadow: (activeAccFilter === 'profit' || activeAccFilter === 'book_profit') ? '0 0 10px rgba(16,185,129,0.4)' : 'none',
                              transition: 'all 0.15s'
                            }}
                            title="Click to show Take Profit stocks"
                          >
                            🎯 {bookProfitCount} Take Profit
                          </button>
                        )}
                        {defenseCount > 0 && (
                          <button
                            type="button"
                            onClick={() => handleToggleAccountFilter('manual', 'defense')}
                            style={{
                              fontSize: 12,
                              fontWeight: 800,
                              padding: '3px 8px',
                              borderRadius: 6,
                              background: (activeAccFilter === 'defense' || activeAccFilter === 'stop_loss') ? 'rgba(244,63,94,0.35)' : 'rgba(244,63,94,0.12)',
                              color: (activeAccFilter === 'defense' || activeAccFilter === 'stop_loss') ? '#ffffff' : '#f87171',
                              border: `1px solid ${(activeAccFilter === 'defense' || activeAccFilter === 'stop_loss') ? '#f43f5e' : 'rgba(244,63,94,0.3)'}`,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              boxShadow: (activeAccFilter === 'defense' || activeAccFilter === 'stop_loss') ? '0 0 10px rgba(244,63,94,0.4)' : 'none',
                              transition: 'all 0.15s'
                            }}
                            title="Click to show Defense / Stop Loss stocks"
                          >
                            🛑 {defenseCount} Defense
                          </button>
                        )}
                        {breakoutCount > 0 && (
                          <button
                            type="button"
                            onClick={() => handleToggleAccountFilter('manual', 'breakout')}
                            style={{
                              fontSize: 12,
                              fontWeight: 800,
                              padding: '3px 8px',
                              borderRadius: 6,
                              background: activeAccFilter === 'breakout' ? 'rgba(56,189,248,0.35)' : 'rgba(56,189,248,0.12)',
                              color: activeAccFilter === 'breakout' ? '#ffffff' : '#38bdf8',
                              border: `1px solid ${activeAccFilter === 'breakout' ? '#38bdf8' : 'rgba(56,189,248,0.3)'}`,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              boxShadow: activeAccFilter === 'breakout' ? '0 0 10px rgba(56,189,248,0.4)' : 'none',
                              transition: 'all 0.15s'
                            }}
                            title="Click to show Breakout / Buy stocks"
                          >
                            ⚡ {breakoutCount} Breakout
                          </button>
                        )}
                        {holdCount > 0 && (
                          <button
                            type="button"
                            onClick={() => handleToggleAccountFilter('manual', 'hold')}
                            style={{
                              fontSize: 12,
                              fontWeight: 800,
                              padding: '3px 8px',
                              borderRadius: 6,
                              background: (activeAccFilter === 'hold' || activeAccFilter === 'hold_ride') ? 'rgba(168,85,247,0.35)' : 'rgba(168,85,247,0.12)',
                              color: (activeAccFilter === 'hold' || activeAccFilter === 'hold_ride') ? '#ffffff' : '#c084fc',
                              border: `1px solid ${(activeAccFilter === 'hold' || activeAccFilter === 'hold_ride') ? '#a855f7' : 'rgba(168,85,247,0.3)'}`,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              boxShadow: (activeAccFilter === 'hold' || activeAccFilter === 'hold_ride') ? '0 0 10px rgba(168,85,247,0.4)' : 'none',
                              transition: 'all 0.15s'
                            }}
                            title="Click to show Hold & Ride stocks"
                          >
                            🛡️ {holdCount} Hold
                          </button>
                        )}
                      </div>
                    )}

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {displayHoldings.length > 0 ? (
                        displayHoldings.map(h => renderHoldingRow(h, 'manual'))
                      ) : (
                        <div style={{
                          textAlign: 'center',
                          padding: '16px 12px',
                          borderRadius: 10,
                          background: 'rgba(255,255,255,0.03)',
                          border: '1px dashed var(--border)',
                          color: 'var(--text-muted)',
                          fontSize: 12
                        }}>
                          No stocks currently match the "{activeAccFilter}" signal in this ledger.
                          <div style={{ marginTop: 6 }}>
                            <button
                              type="button"
                              onClick={() => handleToggleAccountFilter('manual', 'all')}
                              className="btn-secondary btn-xs"
                              style={{ fontSize: 12, padding: '3px 9px' }}
                            >
                              View All ({processedAll.length}) Stocks
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                </div>
              );
            })()}

          {/* 2. MeroShare Holdings — Separated by Account */}
          {(activeView === 'meroshare' || activeView === 'consolidated') && meroshareProfiles.map(p => {
            const rawHoldings = p.holdings || [];
            if (rawHoldings.length === 0) return null;
            const accountId = p.id || p.boid;
            const processedAll = getProcessedHoldings(rawHoldings, accountId, false);
            const subCost = processedAll.reduce((sum, h) => sum + (h.units * (h.wacc || 100)), 0);
            const subCloseValue = rawHoldings.reduce((sum, h) => sum + (h.valueAsOfPrevClose > 0 ? h.valueAsOfPrevClose : (h.units * (h.prevClose || h.currentLtp || guessScripBasePrice(h.symbol, h.wacc)))), 0);
            const subLtpValue = rawHoldings.reduce((sum, h) => sum + (h.valueAsOfLTP > 0 ? h.valueAsOfLTP : (h.units * (h.currentLtp || h.prevClose || guessScripBasePrice(h.symbol, h.wacc)))), 0);
            const subValue = processedAll.reduce((sum, h) => sum + h.currentValue, 0);
            const subPL = subValue - subCost;
            const subPLPct = subCost > 0 ? (subPL / subCost) * 100 : 0;
            const bookProfitCount = processedAll.filter(h => h.signal?.type === 'BOOK_PROFIT' || h.signal?.type === 'SUPER_GAIN').length;
            const defenseCount = processedAll.filter(h => h.signal?.type === 'STOP_LOSS' || h.signal?.type === 'DEFENSE_ALERT').length;
            const breakoutCount = processedAll.filter(h => h.signal?.type === 'BREAKOUT' || h.signal?.type === 'ACCUMULATE').length;
            const holdCount = processedAll.filter(h => h.signal?.type === 'HOLD_RIDE' || h.signal?.type === 'HOLD_WAIT').length;
            const activeAccFilter = accountSignalFilters[accountId] || 'all';
            const displayHoldings = getFilteredAccountHoldings(rawHoldings, accountId);

            return (
              <div key={p.id} style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 16, padding: '14px 16px', boxShadow: 'var(--shadow-card)' }}>
                {/* ── Tier 1: Account Identity (Left) & Net Worth / P&L (Right) ── */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 10 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <h3 style={{ fontSize: 14.5, fontWeight: 900, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={p.name}>
                      <ShieldCheck style={{ width: 16, height: 16, color: 'var(--bull)', flexShrink: 0 }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
                    </h3>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
                      <span style={{ fontSize: 12, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>BOID: {p.boid}</span>
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        • {displayHoldings.length === processedAll.length ? `${processedAll.length} Scrips` : `Showing ${displayHoldings.length} of ${processedAll.length} Scrips`}
                      </span>
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <div style={{ fontSize: 14.5, fontWeight: 900, color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>
                      {formatRs(subValue)}
                    </div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: subPL >= 0 ? 'var(--bull)' : '#F43F5E' }}>
                      {subPL >= 0 ? '+' : ''}{Number(subPLPct || 0).toFixed(2)}% ({formatRs(subPL)})
                    </div>
                  </div>
                </div>

                {/* ── Tier 2: Intelligence Badges (Left) & Quick Action Controls (Right) ── */}
                <div style={{ 
                  display: 'flex', 
                  justifyContent: 'space-between', 
                  alignItems: 'center', 
                  gap: 8, 
                  flexWrap: 'wrap', 
                  marginBottom: 12, 
                  paddingBottom: 10, 
                  borderBottom: '1px solid rgba(255,255,255,0.06)' 
                }}>
                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
                    {activeAccFilter !== 'all' && (
                      <button
                        type="button"
                        onClick={() => handleToggleAccountFilter(accountId, 'all')}
                        style={{
                          fontSize: 12,
                          fontWeight: 800,
                          padding: '3px 8px',
                          borderRadius: 6,
                          background: 'rgba(255,255,255,0.08)',
                          color: 'var(--text-secondary)',
                          border: '1px solid rgba(255,255,255,0.2)',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3
                        }}
                      >
                        ✕ All ({processedAll.length})
                      </button>
                    )}
                    {bookProfitCount > 0 && (
                      <button
                        type="button"
                        onClick={() => handleToggleAccountFilter(accountId, 'profit')}
                        style={{
                          fontSize: 12,
                          fontWeight: 800,
                          padding: '3px 8px',
                          borderRadius: 6,
                          background: (activeAccFilter === 'profit' || activeAccFilter === 'book_profit') ? 'rgba(16,185,129,0.35)' : 'rgba(16,185,129,0.12)',
                          color: (activeAccFilter === 'profit' || activeAccFilter === 'book_profit') ? '#ffffff' : '#34d399',
                          border: `1px solid ${(activeAccFilter === 'profit' || activeAccFilter === 'book_profit') ? '#10b981' : 'rgba(16,185,129,0.3)'}`,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          boxShadow: (activeAccFilter === 'profit' || activeAccFilter === 'book_profit') ? '0 0 10px rgba(16,185,129,0.4)' : 'none',
                          transition: 'all 0.15s'
                        }}
                        title="Click to show Take Profit stocks in this account"
                      >
                        🎯 {bookProfitCount} Take Profit
                      </button>
                    )}
                    {defenseCount > 0 && (
                      <button
                        type="button"
                        onClick={() => handleToggleAccountFilter(accountId, 'defense')}
                        style={{
                          fontSize: 12,
                          fontWeight: 800,
                          padding: '3px 8px',
                          borderRadius: 6,
                          background: (activeAccFilter === 'defense' || activeAccFilter === 'stop_loss') ? 'rgba(244,63,94,0.35)' : 'rgba(244,63,94,0.12)',
                          color: (activeAccFilter === 'defense' || activeAccFilter === 'stop_loss') ? '#ffffff' : '#f87171',
                          border: `1px solid ${(activeAccFilter === 'defense' || activeAccFilter === 'stop_loss') ? '#f43f5e' : 'rgba(244,63,94,0.3)'}`,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          boxShadow: (activeAccFilter === 'defense' || activeAccFilter === 'stop_loss') ? '0 0 10px rgba(244,63,94,0.4)' : 'none',
                          transition: 'all 0.15s'
                        }}
                        title="Click to show Defense / Stop Loss stocks in this account"
                      >
                        🛑 {defenseCount} Defense
                      </button>
                    )}
                    {breakoutCount > 0 && (
                      <button
                        type="button"
                        onClick={() => handleToggleAccountFilter(accountId, 'breakout')}
                        style={{
                          fontSize: 12,
                          fontWeight: 800,
                          padding: '3px 8px',
                          borderRadius: 6,
                          background: activeAccFilter === 'breakout' ? 'rgba(56,189,248,0.35)' : 'rgba(56,189,248,0.12)',
                          color: activeAccFilter === 'breakout' ? '#ffffff' : '#38bdf8',
                          border: `1px solid ${activeAccFilter === 'breakout' ? '#38bdf8' : 'rgba(56,189,248,0.3)'}`,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          boxShadow: activeAccFilter === 'breakout' ? '0 0 10px rgba(56,189,248,0.4)' : 'none',
                          transition: 'all 0.15s'
                        }}
                        title="Click to show Breakout / Buy stocks in this account"
                      >
                        ⚡ {breakoutCount} Breakout
                      </button>
                    )}
                    {holdCount > 0 && (
                      <button
                        type="button"
                        onClick={() => handleToggleAccountFilter(accountId, 'hold')}
                        style={{
                          fontSize: 12,
                          fontWeight: 800,
                          padding: '3px 8px',
                          borderRadius: 6,
                          background: (activeAccFilter === 'hold' || activeAccFilter === 'hold_ride') ? 'rgba(168,85,247,0.35)' : 'rgba(168,85,247,0.12)',
                          color: (activeAccFilter === 'hold' || activeAccFilter === 'hold_ride') ? '#ffffff' : '#c084fc',
                          border: `1px solid ${(activeAccFilter === 'hold' || activeAccFilter === 'hold_ride') ? '#a855f7' : 'rgba(168,85,247,0.3)'}`,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          boxShadow: (activeAccFilter === 'hold' || activeAccFilter === 'hold_ride') ? '0 0 10px rgba(168,85,247,0.4)' : 'none',
                          transition: 'all 0.15s'
                        }}
                        title="Click to show Hold & Ride stocks in this account"
                      >
                        🛡️ {holdCount} Hold
                      </button>
                    )}
                    {bookProfitCount === 0 && defenseCount === 0 && breakoutCount === 0 && holdCount === 0 && (
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>All holdings tracked</span>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
                    <button
                      type="button"
                      onClick={() => handleRetrievePortfolio(p.id)}
                      disabled={isRetrieving || isSyncingWacc}
                      title="Pull Live MeroShare Holdings"
                      className="btn-secondary btn-xs"
                      style={{ padding: '5px 9px', display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, borderRadius: 7, fontWeight: 700 }}
                    >
                      <RefreshCw style={{ width: 11, height: 11 }} className={isRetrieving ? 'animate-spin' : ''} />
                      Sync
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSyncWaccFromMeroShare(p)}
                      disabled={isRetrieving || isSyncingWacc}
                      title="Fetch authentic WACC rates from CDSC MeroShare"
                      className="btn-secondary btn-xs"
                      style={{ padding: '5px 9px', display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, borderRadius: 7, fontWeight: 700, background: 'rgba(56,189,248,0.12)', borderColor: 'rgba(56,189,248,0.35)', color: '#38bdf8' }}
                    >
                      <RefreshCw style={{ width: 11, height: 11 }} className={isSyncingWacc ? 'animate-spin' : ''} />
                      {isSyncingWacc ? 'Syncing...' : '⚡ Sync WACC'}
                    </button>
                  </div>
                </div>

                {/* WACC Sync Progress Notification Banner */}
                {isSyncingWacc && (
                  <div style={{
                    marginBottom: 10,
                    padding: '8px 12px',
                    borderRadius: 8,
                    background: 'rgba(56,189,248,0.12)',
                    border: '1px solid rgba(56,189,248,0.35)',
                    color: '#7dd3fc',
                    fontSize: 12,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8
                  }}>
                    <Loader2 className="animate-spin" style={{ width: 14, height: 14, flexShrink: 0 }} />
                    <span>{waccSyncProgress || 'Syncing real WACCs from CDSC MeroShare (anti-WAF throttled)...'}</span>
                  </div>
                )}
                {waccSyncResult && (waccSyncResult.accountId === accountId || typeof waccSyncResult === 'string') && (
                  <div style={{
                    marginBottom: 12,
                    padding: '10px 14px',
                    borderRadius: 10,
                    background: (typeof waccSyncResult === 'object' && waccSyncResult.type === 'no_records_found') ? 'rgba(234,179,8,0.12)' : (typeof waccSyncResult === 'object' && waccSyncResult.type === 'error') ? 'rgba(244,63,94,0.12)' : 'rgba(16,185,129,0.12)',
                    border: (typeof waccSyncResult === 'object' && waccSyncResult.type === 'no_records_found') ? '1px solid rgba(234,179,8,0.35)' : (typeof waccSyncResult === 'object' && waccSyncResult.type === 'error') ? '1px solid rgba(244,63,94,0.35)' : '1px solid rgba(16,185,129,0.35)',
                    color: (typeof waccSyncResult === 'object' && waccSyncResult.type === 'no_records_found') ? '#fbbf24' : (typeof waccSyncResult === 'object' && waccSyncResult.type === 'error') ? '#f87171' : '#34d399',
                    fontSize: 12,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8
                  }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                        {(typeof waccSyncResult === 'object' && waccSyncResult.type === 'no_records_found') ? (
                          <AlertCircle style={{ width: 16, height: 16, flexShrink: 0, marginTop: 1, color: '#fbbf24' }} />
                        ) : (typeof waccSyncResult === 'object' && waccSyncResult.type === 'error') ? (
                          <AlertCircle style={{ width: 16, height: 16, flexShrink: 0, marginTop: 1, color: '#f87171' }} />
                        ) : (
                          <CheckCircle2 style={{ width: 16, height: 16, flexShrink: 0, marginTop: 1, color: '#34d399' }} />
                        )}
                        <div>
                          {typeof waccSyncResult === 'object' && waccSyncResult.type === 'no_records_found' && (
                            <strong style={{ color: '#fff', display: 'block', marginBottom: 2 }}>No WACC Records Found in CDSC</strong>
                          )}
                          {typeof waccSyncResult === 'object' && waccSyncResult.type === 'error' && (
                            <strong style={{ color: '#fff', display: 'block', marginBottom: 2 }}>WACC Sync Notice</strong>
                          )}
                          {typeof waccSyncResult === 'object' && waccSyncResult.type === 'success' && (
                            <strong style={{ color: '#fff', display: 'block', marginBottom: 2 }}>WACC Verified</strong>
                          )}
                          <span>
                            {typeof waccSyncResult === 'string' 
                              ? waccSyncResult 
                              : waccSyncResult.msg}
                          </span>
                        </div>
                      </div>
                      <button 
                        type="button" 
                        onClick={() => setWaccSyncResult(null)} 
                        style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 13, padding: '0 4px', lineHeight: 1 }}
                        title="Dismiss"
                      >
                        ✕
                      </button>
                    </div>

                    {/* Quick 1-tap Actions for Secondary Holdings when CDSC has no records */}
                    {typeof waccSyncResult === 'object' && waccSyncResult.type === 'no_records_found' && (
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 6, borderTop: '1px solid rgba(234,179,8,0.2)' }}>
                        <button
                          type="button"
                          onClick={() => handleAutoPopulateSecondaryWacc(accountId, 'ipo')}
                          className="btn-primary btn-xs"
                          style={{ fontSize: 12, padding: '5px 11px', borderRadius: 6, fontWeight: 800, background: '#10b981', borderColor: '#059669', color: '#fff' }}
                        >
                          🎯 Confirm All as IPO (Rs. 100)
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAutoPopulateSecondaryWacc(accountId, 'ltp')}
                          className="btn-secondary btn-xs"
                          style={{ fontSize: 12, padding: '5px 11px', borderRadius: 6, fontWeight: 800, background: 'rgba(56,189,248,0.18)', borderColor: 'rgba(56,189,248,0.4)', color: '#38bdf8' }}
                        >
                          ⚡ Fill with Market LTP
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAutoPopulateSecondaryWacc(accountId, 'prevClose')}
                          className="btn-secondary btn-xs"
                          style={{ fontSize: 12, padding: '5px 11px', borderRadius: 6, fontWeight: 800, background: 'rgba(255,255,255,0.08)' }}
                        >
                          📊 Fill with Prev Close
                        </button>
                        <button
                          type="button"
                          onClick={handleOpenWaccModal}
                          className="btn-secondary btn-xs"
                          style={{ fontSize: 12, padding: '5px 11px', borderRadius: 6, fontWeight: 800, background: 'rgba(234,179,8,0.18)', color: '#fbbf24', borderColor: 'rgba(234,179,8,0.4)' }}
                        >
                          ✏️ Enter Buy Rates
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {displayHoldings.length > 0 ? (
                    displayHoldings.map(h => renderHoldingRow(h, accountId))
                  ) : (
                    <div style={{
                      textAlign: 'center',
                      padding: '16px 12px',
                      borderRadius: 10,
                      background: 'rgba(255,255,255,0.03)',
                      border: '1px dashed var(--border)',
                      color: 'var(--text-muted)',
                      fontSize: 12
                    }}>
                      No stocks currently match the "{activeAccFilter}" signal in this account.
                      <div style={{ marginTop: 6 }}>
                        <button
                          type="button"
                          onClick={() => handleToggleAccountFilter(accountId, 'all')}
                          className="btn-secondary btn-xs"
                          style={{ fontSize: 12, padding: '3px 9px' }}
                        >
                          View All ({processedAll.length}) Stocks
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Ledger list (Only show if in Manual or Consolidated view) */}
      {(activeView === 'manual' || activeView === 'consolidated') && (
        transactions.length > 0 ? (
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 className="section-title" style={{ marginBottom: 0 }}>Transaction Log Ledger</h3>
              <button
                type="button"
                onClick={handleClearAllTransactions}
                className="btn btn-bear btn-xs"
                style={{ padding: '4px 8px', fontSize: 12, display: 'flex', alignItems: 'center', gap: 4, height: 'auto', background: 'linear-gradient(135deg, #be123c, var(--bear))' }}
              >
                <Trash2 style={{ width: 11, height: 11 }} /> Clear All
              </button>
            </div>
            <div style={{ maxHeight: 180, overflowY: 'auto', paddingRight: 4 }}>
              {transactions.map((tx, i) => (
                <div key={tx.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 0', borderBottom: i === transactions.length - 1 ? 'none' : '1px solid var(--border)', paddingTop: i === 0 ? 0 : 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center' }}>
                    <span className={`badge ${tx.type === 'buy' ? 'badge-bull' : 'badge-bear'}`} style={{ marginRight: 10 }}>
                      {tx.type.toUpperCase()}
                    </span>
                    <div>
                      <span style={{ fontWeight: 'bold', color: 'var(--text-primary)', fontSize: 13 }}>{tx.symbol}</span>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>{tx.quantity} units @ {formatRs(tx.price)} • {tx.date}</div>
                    </div>
                  </div>
                  <button onClick={() => handleDeleteTransaction(tx.id)} className="icon-btn" style={{ width: 28, height: 28 }}>
                    <Trash2 style={{ width: 14, height: 14 }} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : (
          holdings.length === 0 && !showAddForm && (
            <div style={{ textAlign: 'center', padding: '32px 0', border: '1px dashed var(--border)', borderRadius: 'var(--radius-md)' }}>
              <Briefcase style={{ width: 32, height: 32, color: 'var(--text-muted)', margin: '0 auto 8px' }} />
              <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>Your manual transaction ledger is empty.</p>
              <button onClick={() => setShowAddForm(true)} className="btn-secondary btn-sm">Add First Trade</button>
            </div>
          )
        )
      )}

      {/* Empty State for MeroShare */}
      {activeView === 'meroshare' && meroshareProfiles.length === 0 && (
        <div style={{ textAlign: 'center', padding: '32px 16px', border: '1px dashed var(--border)', borderRadius: 'var(--radius-md)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
          <ShieldCheck style={{ width: 32, height: 32, color: 'var(--text-muted)', margin: '0 auto 4px' }} />
          <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>No MeroShare Accounts Linked</p>
          <p style={{ fontSize: 12, color: 'var(--text-secondary)', margin: 0, maxWidth: 320, lineHeight: 1.5 }}>Link your Demat profile to sync your live holdings, calculate accurate WACC, and track returns automatically.</p>
          {onSwitchToAccounts && (
            <button
              type="button"
              onClick={onSwitchToAccounts}
              className="btn-primary btn-sm"
              style={{ marginTop: 6, display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <Plus style={{ width: 14, height: 14 }} /> Link Demat Account
            </button>
          )}
        </div>
      )}

      {/* AI Analyst Modal */}
      {showAiModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(5,5,15,0.8)', backdropFilter: 'blur(4px)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div className="card" style={{ width: '100%', maxWidth: 500, margin: 0, position: 'relative', maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}>
            <button onClick={() => setShowAiModal(false)} className="icon-btn" style={{ position: 'absolute', top: 16, right: 16, zIndex: 10 }}>
              <X style={{ width: 18, height: 18 }} />
            </button>
            <h3 className="section-title" style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 16, color: '#d8b4fe' }}>
              <Sparkles style={{ width: 16, height: 16 }} /> {selectedAiStock ? `Free AI Stock Analyst (${selectedAiStock.symbol})` : 'Free AI Portfolio Analyst'}
            </h3>

            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12, lineHeight: 1.5 }}>
                Get instant fundamental and technical analysis for your {selectedAiStock ? 'stock' : 'portfolio'} using AI models (Gemini / Groq) or the offline heuristic engine.
              </p>

              {/* API Configuration Block */}
              <div style={{ background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', padding: 12, marginBottom: 14, display: 'flex', flexDirection: 'column', gap: 8 }}>
                
                {/* Engine Selector */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <label style={{ fontSize: 12, fontWeight: 'bold', color: 'var(--text-muted)' }}>🤖 Preferred AI Engine</label>
                  <div style={{ display: 'flex', gap: 4 }}>
                    {[
                      { id: 'auto', label: '⚡ Auto' },
                      { id: 'glm', label: '🟣 GLM-4' },
                      { id: 'gemini', label: '🟡 Gemini' },
                      { id: 'groq', label: '🟢 Groq' }
                    ].map(engine => (
                      <button
                        key={engine.id}
                        type="button"
                        onClick={() => {
                          setPreferredEngine(engine.id);
                          try { localStorage.setItem('nepse_hub_preferred_ai_engine', engine.id); } catch (_) {}
                        }}
                        style={{
                          flex: 1, padding: '5px 4px', fontSize: 12, fontWeight: 'bold',
                          borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)',
                          background: preferredEngine === engine.id ? 'var(--primary)' : 'rgba(255,255,255,0.05)',
                          color: preferredEngine === engine.id ? '#fff' : 'var(--text-muted)',
                          cursor: 'pointer', transition: 'var(--transition)'
                        }}
                      >
                        {engine.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--primary-light)' }}>
                    Active: {getActiveLLMName()}
                  </span>
                  <button 
                    onClick={() => setShowKeyInput(!showKeyInput)} 
                    style={{ fontSize: 12, background: 'rgba(255,255,255,0.06)', border: '1px solid var(--border)', color: 'var(--text-secondary)', padding: '3px 8px', borderRadius: 4, cursor: 'pointer' }}
                  >
                    {showKeyInput ? 'Hide Keys' : 'Configure Keys'}
                  </button>
                </div>
                
                {showKeyInput && (
                  <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div>
                      <label style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 'bold', display: 'block', marginBottom: 2 }}>🟣 GLM-4 / Zhipu API Key (Integrated)</label>
                      <input 
                        type="password" 
                        placeholder="0a3ba... (GLM-4 Key)" 
                        value={glmKey}
                        onChange={(e) => {
                          const val = e.target.value;
                          setGlmKey(val);
                          try { localStorage.setItem('nepse_hub_glm_api_key', val.trim()); } catch (_) {}
                        }}
                        style={{ width: '100%', padding: '6px 10px', background: 'rgba(0,0,0,0.2)', border: '1px solid var(--border)', borderRadius: 6, color: '#fff', fontSize: 12 }}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 'bold', display: 'block', marginBottom: 2 }}>🟡 Gemini API Key (AIza... or AQ...)</label>
                      <input 
                        type="password" 
                        placeholder="Paste your Gemini Key..." 
                        value={geminiKey}
                        onChange={(e) => {
                          const val = e.target.value;
                          setGeminiKey(val);
                          try { localStorage.setItem('nepse_hub_gemini_api_key', val.trim()); } catch (_) {}
                        }}
                        style={{ width: '100%', padding: '6px 10px', background: 'rgba(0,0,0,0.2)', border: '1px solid var(--border)', borderRadius: 6, color: '#fff', fontSize: 12 }}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 'bold', display: 'block', marginBottom: 2 }}>🟢 Groq API Key (gsk_...)</label>
                      <input 
                        type="password" 
                        placeholder="Paste your Groq Key..." 
                        value={groqKey}
                        onChange={(e) => {
                          const val = e.target.value;
                          setGroqKey(val);
                          try { localStorage.setItem('nepse_hub_groq_api_key', val.trim()); } catch (_) {}
                        }}
                        style={{ width: '100%', padding: '6px 10px', background: 'rgba(0,0,0,0.2)', border: '1px solid var(--border)', borderRadius: 6, color: '#fff', fontSize: 12 }}
                      />
                    </div>
                  </div>
                )}
              </div>
              
              <button 
                onClick={selectedAiStock ? () => handleAnalyzeSingleStock(selectedAiStock) : handleAnalyzePortfolio}
                disabled={aiLoading}
                className="btn-primary" 
                style={{ width: '100%', padding: '10px 0', marginBottom: 16, display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 6, background: 'linear-gradient(90deg, var(--primary) 0%, #a855f7 100%)', border: 'none', opacity: aiLoading ? 0.7 : 1 }}
              >
                {aiLoading ? <Loader2 style={{ width: 16, height: 16 }} className="animate-spin" /> : <Sparkles style={{ width: 16, height: 16 }} />}
                {aiLoading ? 'Analyzing...' : 'Run Technical Analysis'}
              </button>

              {aiResult && (
                <div style={{ flex: 1, overflowY: 'auto', background: 'rgba(255,255,255,0.03)', padding: 12, borderRadius: 'var(--radius-md)', border: '1px solid var(--border)' }}>
                  <SafeMarkdown text={aiResult} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Rebuilt WACC Studio & Buy Rate Manager Modal */}
      {showWaccModal && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(5,5,15,0.85)', backdropFilter: 'blur(6px)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div className="card" style={{ width: '100%', maxWidth: 640, margin: 0, maxHeight: '90vh', display: 'flex', flexDirection: 'column', padding: 20, boxShadow: '0 20px 50px rgba(0,0,0,0.6)', border: '1px solid rgba(255,255,255,0.12)' }}>
            
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14, borderBottom: '1px solid var(--border)', paddingBottom: 12 }}>
              <div>
                <h3 style={{ fontSize: 16, fontWeight: 900, color: 'var(--text-primary)', margin: 0, display: 'flex', alignItems: 'center', gap: 7 }}>
                  <Edit3 style={{ width: 18, height: 18, color: '#fbbf24' }} /> WACC & Purchase Price Studio
                </h3>
                <span style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2, display: 'block' }}>
                  Manage authentic purchase rates (WACC) for accurate Capital Gains & P/L calculation
                </span>
              </div>
              <button onClick={() => setShowWaccModal(false)} className="icon-btn" style={{ width: 30, height: 30 }}>
                <X style={{ width: 17, height: 17 }} />
              </button>
            </div>

            {/* Studio Navigation Tabs */}
            <div style={{ display: 'flex', gap: 6, marginBottom: 14, background: 'rgba(255,255,255,0.03)', padding: 4, borderRadius: 10, border: '1px solid var(--border)' }}>
              <button
                type="button"
                onClick={() => setWaccModalTab('manual')}
                style={{
                  flex: 1,
                  padding: '7px 10px',
                  borderRadius: 8,
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer',
                  border: 'none',
                  background: waccModalTab === 'manual' ? 'var(--primary)' : 'transparent',
                  color: waccModalTab === 'manual' ? '#fff' : 'var(--text-muted)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5
                }}
              >
                <Edit3 style={{ width: 13, height: 13 }} /> Quick Rates & Estimates
              </button>
              <button
                type="button"
                onClick={() => setWaccModalTab('tms')}
                style={{
                  flex: 1,
                  padding: '7px 10px',
                  borderRadius: 8,
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer',
                  border: 'none',
                  background: waccModalTab === 'tms' ? 'linear-gradient(90deg, #6366f1, #4f46e5)' : 'transparent',
                  color: waccModalTab === 'tms' ? '#fff' : 'var(--text-muted)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5
                }}
              >
                <FileText style={{ width: 13, height: 13 }} /> 🏛️ Import TMS Trade Book
              </button>
              <button
                type="button"
                onClick={() => setWaccModalTab('cdsc')}
                style={{
                  flex: 1,
                  padding: '7px 10px',
                  borderRadius: 8,
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer',
                  border: 'none',
                  background: waccModalTab === 'cdsc' ? 'linear-gradient(90deg, #0284c7, #0369a1)' : 'transparent',
                  color: waccModalTab === 'cdsc' ? '#fff' : 'var(--text-muted)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5
                }}
              >
                <RefreshCw style={{ width: 13, height: 13 }} /> ⚡ CDSC MeroShare Sync
              </button>
            </div>

            {/* TAB 1: QUICK RATES & SMART ESTIMATORS */}
            {waccModalTab === 'manual' && (
              <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
                {/* 1-Tap Smart Bulk Estimator Actions */}
                <div style={{ marginBottom: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                      ⚡ 1-Tap Smart Auto-Fill (Entire Portfolio)
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {Object.keys(waccEditValues).length} Scrips Tracked
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={handleAutoSetAllLtp}
                      className="btn-secondary btn-xs"
                      style={{ flex: 1, minWidth: 120, padding: '6px 8px', fontSize: 12, fontWeight: 800, background: 'rgba(16,185,129,0.12)', borderColor: 'rgba(16,185,129,0.3)', color: 'var(--bull)' }}
                      title="Set all buy prices to current live LTP"
                    >
                      ⚡ Fill with LTP
                    </button>
                    <button
                      type="button"
                      onClick={handleAutoSetAllPrevClose}
                      className="btn-secondary btn-xs"
                      style={{ flex: 1, minWidth: 120, padding: '6px 8px', fontSize: 12, fontWeight: 800, background: 'rgba(99,102,241,0.12)', borderColor: 'rgba(99,102,241,0.3)', color: '#818cf8' }}
                      title="Set all buy prices to Previous Closing price"
                    >
                      📊 Fill with Prev Close
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAutoSetAllDiscount(10)}
                      className="btn-secondary btn-xs"
                      style={{ flex: 1, minWidth: 120, padding: '6px 8px', fontSize: 12, fontWeight: 800, background: 'rgba(234,179,8,0.12)', borderColor: 'rgba(234,179,8,0.3)', color: '#fbbf24' }}
                      title="Estimate buy prices at 10% discount below current LTP (Realistic entry proxy)"
                    >
                      📉 Fill with -10% Discount
                    </button>
                    <button
                      type="button"
                      onClick={handleResetAllPar}
                      className="btn-secondary btn-xs"
                      style={{ flex: 1, minWidth: 120, padding: '6px 8px', fontSize: 12, fontWeight: 800, background: 'rgba(16,185,129,0.12)', borderColor: 'rgba(16,185,129,0.35)', color: '#34d399' }}
                      title="Set all buy prices to IPO par value (Rs. 100 for equity, Rs. 10 for funds, Rs. 1,000 for debentures)"
                    >
                      🎯 Confirm All as IPO (Par)
                    </button>
                  </div>
                </div>

                {/* Filter & Search Bar */}
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
                  <div style={{ position: 'relative', flex: 1 }}>
                    <Search style={{ position: 'absolute', left: 9, top: 8, width: 13, height: 13, color: 'var(--text-muted)' }} />
                    <input
                      type="text"
                      placeholder="Search stock symbol (e.g. NABIL, SHIVM)..."
                      value={waccSearch}
                      onChange={e => setWaccSearch(e.target.value)}
                      style={{ width: '100%', height: 30, paddingLeft: 28, paddingRight: 8, fontSize: 12, background: 'rgba(0,0,0,0.25)', border: '1px solid var(--border)', borderRadius: 7, color: '#fff' }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setWaccFilterUnconfirmed(prev => !prev)}
                    style={{
                      height: 30,
                      padding: '0 10px',
                      borderRadius: 7,
                      fontSize: 12,
                      fontWeight: 800,
                      cursor: 'pointer',
                      border: waccFilterUnconfirmed ? '1px solid #fbbf24' : '1px solid var(--border)',
                      background: waccFilterUnconfirmed ? 'rgba(234,179,8,0.15)' : 'rgba(255,255,255,0.04)',
                      color: waccFilterUnconfirmed ? '#fbbf24' : 'var(--text-muted)'
                    }}
                  >
                    ⚠️ Only Unconfirmed
                  </button>
                </div>

                {/* Scrip Rows List */}
                <div style={{ flex: 1, overflowY: 'auto', paddingRight: 4, display: 'flex', flexDirection: 'column', gap: 7, marginBottom: 12, minHeight: 200 }}>
                  {(() => {
                    const entries = Object.entries(waccEditValues).filter(([sym, val]) => {
                      if (waccSearch && !sym.includes(waccSearch.trim().toUpperCase())) return false;
                      if (waccFilterUnconfirmed) {
                        const src = waccSourcesMap[sym];
                        if (src && src !== 'FALLBACK_BASE_PRICE' && Number(val) !== 100) return false;
                      }
                      return true;
                    });

                    if (entries.length === 0) {
                      return (
                        <div style={{ textAlign: 'center', padding: '30px 16px', color: 'var(--text-muted)', fontSize: 12 }}>
                          No stocks match your filter criteria.
                        </div>
                      );
                    }

                    return entries.map(([sym, val]) => {
                      const mStock = marketStocks.find(s => (s.symbol || '').toUpperCase() === sym);
                      const ltp = mStock?.ltp || 0;
                      const numVal = parseFloat(val) || 0;
                      const plDiff = (ltp > 0 && numVal > 0) ? (ltp - numVal) : 0;
                      const plPct = numVal > 0 ? ((plDiff / numVal) * 100) : 0;
                      const src = waccSourcesMap[sym];

                      return (
                        <div 
                          key={sym} 
                          style={{ 
                            display: 'flex', 
                            justifyContent: 'space-between', 
                            alignItems: 'center', 
                            padding: '8px 12px', 
                            background: 'rgba(255,255,255,0.02)', 
                            border: '1px solid var(--border)', 
                            borderRadius: 9,
                            gap: 8
                          }}
                        >
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <strong style={{ fontSize: 13, color: 'var(--text-primary)', letterSpacing: '0.02em' }}>{sym}</strong>
                              {src === 'CDSC_MY_HOLDING_DECLARED' ? (
                                <span style={{ fontSize: 12, background: 'rgba(16,185,129,0.18)', color: '#34d399', padding: '1px 5px', borderRadius: 4, fontWeight: 800 }}>✓ CDSC</span>
                              ) : src === 'BROKER_TMS' ? (
                                <span style={{ fontSize: 12, background: 'rgba(99,102,241,0.2)', color: '#818cf8', padding: '1px 5px', borderRadius: 4, fontWeight: 800 }}>🏛️ TMS</span>
                              ) : src && src.startsWith('ESTIMATED_') ? (
                                <span style={{ fontSize: 12, background: 'rgba(56,189,248,0.18)', color: '#38bdf8', padding: '1px 5px', borderRadius: 4, fontWeight: 800 }}>📊 Estimate</span>
                              ) : src === 'CUSTOM_USER_SET' ? (
                                <span style={{ fontSize: 12, background: 'rgba(234,179,8,0.2)', color: '#fbbf24', padding: '1px 5px', borderRadius: 4, fontWeight: 800 }}>✏️ Custom</span>
                              ) : (
                                <span style={{ fontSize: 12, background: 'rgba(244,63,94,0.15)', color: '#f87171', padding: '1px 5px', borderRadius: 4, fontWeight: 800 }}>⚠️ Unconfirmed</span>
                              )}
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2, display: 'flex', gap: 8 }}>
                              <span>LTP: Rs. {ltp > 0 ? ltp : 'N/A'}</span>
                              {numVal > 0 && ltp > 0 && (
                                <span style={{ color: plDiff >= 0 ? 'var(--bull)' : '#f87171', fontWeight: 700 }}>
                                  P/L: {plDiff >= 0 ? '+' : ''}{plPct.toFixed(1)}%
                                </span>
                              )}
                            </div>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            {ltp > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setWaccEditValues(prev => ({ ...prev, [sym]: ltp }));
                                  setWaccSourcesMap(prev => ({ ...prev, [sym]: 'ESTIMATED_LTP' }));
                                }}
                                style={{ fontSize: 12, padding: '3px 6px', background: 'rgba(56,189,248,0.12)', border: '1px solid rgba(56,189,248,0.3)', color: '#38bdf8', borderRadius: 4, cursor: 'pointer', fontWeight: 700 }}
                                title="Set to LTP"
                              >
                                Use LTP
                              </button>
                            )}
                            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Rs.</span>
                            <input
                              type="number"
                              step="0.01"
                              value={val}
                              onChange={e => {
                                const newV = e.target.value;
                                setWaccEditValues(prev => ({ ...prev, [sym]: newV }));
                                setWaccSourcesMap(prev => ({ ...prev, [sym]: 'CUSTOM_USER_SET' }));
                              }}
                              placeholder="Buy price"
                              style={{ width: 85, height: 28, fontSize: 12, padding: '0 8px', background: '#0d1117', border: '1px solid var(--border)', borderRadius: 6, color: '#fff', fontFamily: 'var(--font-mono)' }}
                            />
                          </div>
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>
            )}

            {/* TAB 2: BROKER TMS TRADE BOOK IMPORTER */}
            {waccModalTab === 'tms' && (
              <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflowY: 'auto' }}>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', background: 'rgba(99,102,241,0.08)', border: '1px solid rgba(99,102,241,0.25)', borderRadius: 9, padding: '10px 12px', marginBottom: 12, lineHeight: 1.5 }}>
                  💡 <strong>How to import from NEPSE Broker TMS:</strong>
                  <div style={{ marginTop: 4, fontSize: 12 }}>
                    1. Open your broker's TMS (e.g. <code>tms58.nepsetms.com.np</code>) & navigate to <strong>Trade Management → Trade Book</strong>.<br />
                    2. Copy the trade rows (or export CSV) and paste below.<br />
                    3. The engine automatically aggregates multiple buy orders and calculates the exact WACC including broker commissions & SEBON fees!
                  </div>
                </div>

                <div style={{ marginBottom: 10 }}>
                  <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>
                    Paste TMS Trade Book Text / CSV Content:
                  </label>
                  <textarea
                    rows={5}
                    placeholder="Symbol  Qty  Rate  Type... (Paste copied TMS rows or CSV text here)"
                    value={tmsRawText}
                    onChange={e => setTmsRawText(e.target.value)}
                    style={{ width: '100%', padding: '8px 10px', fontSize: 12, background: '#0d1117', border: '1px solid var(--border)', borderRadius: 8, color: '#fff', fontFamily: 'var(--font-mono)', resize: 'vertical' }}
                  />
                </div>

                <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                  <button
                    type="button"
                    onClick={handleParseTms}
                    disabled={!tmsRawText.trim()}
                    className="btn-primary"
                    style={{ flex: 1, padding: '8px 0', fontSize: 12, fontWeight: 800, background: 'linear-gradient(90deg, #6366f1, #4f46e5)', border: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                  >
                    <Sparkles style={{ width: 14, height: 14 }} /> ⚡ Parse & Compute WACC
                  </button>
                  <button
                    type="button"
                    onClick={() => { setTmsRawText(''); setTmsParseResult(null); }}
                    className="btn-secondary"
                    style={{ padding: '8px 14px', fontSize: 12 }}
                  >
                    Clear
                  </button>
                </div>

                {/* TMS Parse Results Preview */}
                {tmsParseResult && (
                  <div style={{ marginTop: 6, marginBottom: 12 }}>
                    {tmsParseResult.success ? (
                      <div style={{ background: 'rgba(16,185,129,0.06)', border: '1px solid rgba(16,185,129,0.3)', borderRadius: 9, padding: '10px 12px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                          <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--bull)' }}>
                            ✓ Found {tmsParseResult.count} Unique Scrips in Trade Book
                          </span>
                          <button
                            type="button"
                            onClick={handleApplyTmsWacc}
                            className="btn-primary btn-xs"
                            style={{ padding: '5px 12px', fontSize: 12, fontWeight: 900, background: 'var(--bull)', color: '#042f2e', border: 'none', borderRadius: 6 }}
                          >
                            ✓ Apply All to Portfolio
                          </button>
                        </div>
                        <div style={{ maxHeight: 150, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 5 }}>
                          {Object.values(tmsParseResult.holdings).map(h => (
                            <div key={h.symbol} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, padding: '4px 8px', background: 'rgba(255,255,255,0.03)', borderRadius: 6 }}>
                              <span style={{ fontWeight: 800, color: '#fff' }}>{h.symbol}</span>
                              <span style={{ color: 'var(--text-muted)' }}>{h.totalQuantity} Units ({h.transactionsCount} trades)</span>
                              <span style={{ fontWeight: 800, color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>WACC: Rs. {h.wacc}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div style={{ background: 'rgba(244,63,94,0.08)', border: '1px solid rgba(244,63,94,0.3)', borderRadius: 9, padding: '8px 12px', color: '#f87171', fontSize: 12 }}>
                        ⚠️ {tmsParseResult.error || 'Could not parse trade records. Make sure columns contain Symbol, Quantity, and Rate.'}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: CDSC MEROSHARE LIVE SYNC */}
            {waccModalTab === 'cdsc' && (
              <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflowY: 'auto' }}>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', background: 'rgba(56,189,248,0.08)', border: '1px solid rgba(56,189,248,0.25)', borderRadius: 9, padding: '12px 14px', marginBottom: 14, lineHeight: 1.5 }}>
                  <strong style={{ color: '#38bdf8', display: 'block', marginBottom: 4 }}>Authentic CDSC MeroShare Extraction:</strong>
                  This will connect directly to CDSC and query:
                  <ul style={{ margin: '6px 0 0 16px', padding: 0 }}>
                    <li><strong>Declared & Confirmed WACCs:</strong> Pulled from <code>/myHolding/</code></li>
                    <li><strong>Unconfirmed Purchase Transactions:</strong> Throttled search via <code>/purchaseSource/search/</code></li>
                  </ul>
                  <div style={{ marginTop: 8, fontSize: 12, color: 'var(--text-muted)' }}>
                    * Uses an anti-firewall 1.4s jitter delay to prevent CDSC F5 WAF IP bans.
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    handleSyncWaccFromMeroShare();
                  }}
                  disabled={isSyncingWacc}
                  className="btn-primary"
                  style={{ width: '100%', padding: '11px 0', fontSize: 12, fontWeight: 900, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, background: 'linear-gradient(90deg, #0284c7, #0369a1)', border: 'none', marginBottom: 12 }}
                >
                  {isSyncingWacc ? <Loader2 className="animate-spin" style={{ width: 16, height: 16 }} /> : <RefreshCw style={{ width: 16, height: 16 }} />}
                  {isSyncingWacc ? 'Syncing authentic WACCs from CDSC...' : '⚡ Trigger CDSC MeroShare WACC Sync'}
                </button>

                {isSyncingWacc && (
                  <div style={{ padding: '10px 12px', background: 'rgba(56,189,248,0.1)', border: '1px solid rgba(56,189,248,0.3)', borderRadius: 8, color: '#7dd3fc', fontSize: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Loader2 className="animate-spin" style={{ width: 14, height: 14 }} />
                    <span>{waccSyncProgress || 'Connecting to CDSC...'}</span>
                  </div>
                )}
              </div>
            )}

            {/* Success Banner */}
            {waccSaveSuccess && (
              <div style={{ fontSize: 12, color: 'var(--bull)', background: 'rgba(16,185,129,0.1)', border: '1px solid rgba(16,185,129,0.3)', borderRadius: 7, padding: '7px 10px', marginBottom: 10, textAlign: 'center', fontWeight: 700 }}>
                ✓ {waccSaveSuccess}
              </div>
            )}

            {/* Bottom Modal Footer */}
            <div style={{ display: 'flex', gap: 8, marginTop: 'auto', paddingTop: 10, borderTop: '1px solid var(--border)' }}>
              <button
                type="button"
                onClick={() => setShowWaccModal(false)}
                className="btn-secondary"
                style={{ flex: 1, padding: '9px 0', fontSize: 12 }}
              >
                Close
              </button>
              {waccModalTab === 'manual' && (
                <button
                  type="button"
                  onClick={handleSaveAllWacc}
                  className="btn-primary"
                  style={{ flex: 2, padding: '9px 0', fontSize: 12, fontWeight: 800, background: 'linear-gradient(90deg, #10B981, #059669)', border: 'none', color: '#042f2e' }}
                >
                  Save All WACCs Permanently
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── MeroShare Tabular / CSV Paste Importer Modal ── */}
      {showImportModal && (
        <div 
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: 'rgba(0, 0, 0, 0.75)',
            backdropFilter: 'blur(5px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16
          }}
          onClick={() => setShowImportModal(false)}
        >
          <div 
            style={{
              background: '#0f172a',
              border: '1px solid #1e293b',
              borderRadius: 16,
              maxWidth: 620,
              width: '100%',
              maxHeight: '90vh',
              overflowY: 'auto',
              padding: 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              boxShadow: '0 20px 40px rgba(0,0,0,0.6)'
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div>
                <div style={{ fontSize: 16, fontWeight: 800, color: '#fff', display: 'flex', alignItems: 'center', gap: 7 }}>
                  <FileText style={{ width: 16, height: 16, color: '#60a5fa', flexShrink: 0 }} /> Import MeroShare / TMS Trade Book / CSV
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                  Import holdings with automatic multi-lot WACC calculation (including SEBON commission & DP fees)
                </div>
              </div>
              <button 
                onClick={() => setShowImportModal(false)}
                className="btn-secondary btn-xs"
                style={{ padding: '2px 8px', fontSize: 12 }}
              >
                ✕
              </button>
            </div>

            {/* Format Selection Tabs */}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => setImportFormatTab('tms')}
                style={{
                  padding: '5px 12px',
                  borderRadius: 8,
                  fontSize: 11,
                  fontWeight: 800,
                  background: importFormatTab === 'tms' ? 'rgba(99,102,241,0.25)' : 'rgba(255,255,255,0.04)',
                  border: `1px solid ${importFormatTab === 'tms' ? '#6366f1' : 'rgba(255,255,255,0.08)'}`,
                  color: importFormatTab === 'tms' ? '#818cf8' : '#94a3b8',
                  cursor: 'pointer'
                }}
              >
                ⚡ Broker TMS Trade Book
              </button>
              <button
                type="button"
                onClick={() => setImportFormatTab('meroshare')}
                style={{
                  padding: '5px 12px',
                  borderRadius: 8,
                  fontSize: 11,
                  fontWeight: 800,
                  background: importFormatTab === 'meroshare' ? 'rgba(16,185,129,0.25)' : 'rgba(255,255,255,0.04)',
                  border: `1px solid ${importFormatTab === 'meroshare' ? '#10b981' : 'rgba(255,255,255,0.08)'}`,
                  color: importFormatTab === 'meroshare' ? '#34d399' : '#94a3b8',
                  cursor: 'pointer'
                }}
              >
                📋 MeroShare My Holdings
              </button>
              <button
                type="button"
                onClick={() => setImportFormatTab('csv')}
                style={{
                  padding: '5px 12px',
                  borderRadius: 8,
                  fontSize: 11,
                  fontWeight: 800,
                  background: importFormatTab === 'csv' ? 'rgba(56,189,248,0.25)' : 'rgba(255,255,255,0.04)',
                  border: `1px solid ${importFormatTab === 'csv' ? '#38bdf8' : 'rgba(255,255,255,0.08)'}`,
                  color: importFormatTab === 'csv' ? '#38bdf8' : '#94a3b8',
                  cursor: 'pointer'
                }}
              >
                📄 CSV / Plain Text
              </button>
            </div>

            {/* Quick Helper Banner & Sample Fillers */}
            <div style={{ background: importFormatTab === 'tms' ? 'rgba(99,102,241,0.08)' : (importFormatTab === 'meroshare' ? 'rgba(16,185,129,0.08)' : 'rgba(59,130,246,0.08)'), border: `1px solid ${importFormatTab === 'tms' ? 'rgba(99,102,241,0.25)' : (importFormatTab === 'meroshare' ? 'rgba(16,185,129,0.25)' : 'rgba(59,130,246,0.25)')}`, borderRadius: 10, padding: '10px 12px', fontSize: 12, color: '#e2e8f0', lineHeight: 1.5 }}>
              {importFormatTab === 'tms' && (
                <div>
                  💡 <strong>NEPSE Broker TMS Trade Book:</strong><br />
                  Open your broker's TMS (e.g. <code>tms58.nepsetms.com.np</code>) → <strong>Trade Management → Trade Book</strong>. Copy table rows or export CSV. Multiple partial buys of the same stock across different dates are automatically aggregated into authentic WACC with broker commission &amp; DP fees included!
                </div>
              )}
              {importFormatTab === 'meroshare' && (
                <div>
                  💡 <strong>CDSC MeroShare My Holdings:</strong><br />
                  Login to <strong>MeroShare</strong> → Go to <strong>My Holdings</strong> → Highlight and copy the portfolio table rows, then paste below.
                </div>
              )}
              {importFormatTab === 'csv' && (
                <div>
                  💡 <strong>Custom CSV / Plain Rows:</strong><br />
                  Paste any tabular lines with <code>Symbol</code>, <code>Quantity</code>, and <code>Price</code> (e.g. <code>NABIL, 100, 540</code> or <code>SHIVM 200 480</code>).
                </div>
              )}

              {/* Quick Sample Action Pills */}
              <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' }}>
                <span style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>Try Demo:</span>
                <button
                  type="button"
                  onClick={() => {
                    const sample = `S.N.\tContract No\tStock Symbol\tTrade Qty\tTrade Price\tAmount\tTransaction Type\n1\t2026101700123456\tNABIL\t50\t520.00\t26000.00\tBUY\n2\t2026101700123457\tNABIL\t50\t540.00\t27000.00\tBUY\n3\t2026101700123458\tSHIVM\t100\t480.00\t48000.00\tBUY\n4\t2026101700123459\tHATHY\t200\t960.00\t192000.00\tBUY\n5\t2026101700123460\tNABIL\t20\t535.00\t10700.00\tSELL`;
                    setImportRawText(sample);
                    handleParseImportText(sample);
                  }}
                  className="btn-xs"
                  style={{ padding: '3px 8px', borderRadius: 6, fontSize: 10.5, fontWeight: 700, background: 'rgba(99,102,241,0.2)', color: '#a5b4fc', border: '1px solid rgba(99,102,241,0.4)', cursor: 'pointer' }}
                >
                  ⚡ Sample TMS
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const sample = `S.N.\tScrip\tCurrent Balance\tPrevious Closing Price\tValue as of Prev. Close\n1\tNABIL\t100\t550.00\t55,000.00\n2\tGBIME\t250\t210.00\t52,500.00\n3\tCHCL\t150\t420.00\t63,000.00`;
                    setImportRawText(sample);
                    handleParseImportText(sample);
                  }}
                  className="btn-xs"
                  style={{ padding: '3px 8px', borderRadius: 6, fontSize: 10.5, fontWeight: 700, background: 'rgba(16,185,129,0.2)', color: '#6ee7b7', border: '1px solid rgba(16,185,129,0.4)', cursor: 'pointer' }}
                >
                  📋 Sample MeroShare
                </button>
                {importRawText && (
                  <button
                    type="button"
                    onClick={() => {
                      setImportRawText('');
                      setImportParsedItems(null);
                      setImportStatusMsg(null);
                    }}
                    className="btn-xs"
                    style={{ padding: '3px 8px', borderRadius: 6, fontSize: 10.5, color: '#f87171', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', cursor: 'pointer' }}
                  >
                    ✕ Clear
                  </button>
                )}
              </div>
            </div>

            {/* Destination Profile Selection */}
            {meroshareProfiles.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, background: '#0b1120', padding: '8px 12px', borderRadius: 8, border: '1px solid #1e293b' }}>
                <span style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>Destination Profile:</span>
                <select
                  value={selectedImportProfileIndex}
                  onChange={e => setSelectedImportProfileIndex(Number(e.target.value))}
                  style={{ background: '#111827', color: '#fff', border: '1px solid #334155', borderRadius: 6, padding: '4px 8px', fontSize: 12 }}
                >
                  <option value={-1}>📖 Manual Trade Ledger</option>
                  {meroshareProfiles.map((p, idx) => (
                    <option key={p.id || idx} value={idx}>
                      {p.name || `Profile ${idx + 1}`} ({p.boid || 'No BOID'})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Textarea Input */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)' }}>
                  Paste Table Rows or CSV:
                </label>
                <label style={{ fontSize: 11, color: '#38bdf8', cursor: 'pointer', fontWeight: 700 }}>
                  📁 Upload CSV File
                  <input type="file" accept=".csv,.txt" onChange={handleImportFileUpload} style={{ display: 'none' }} />
                </label>
              </div>
              <textarea
                rows={6}
                placeholder={importFormatTab === 'tms'
                  ? "Paste TMS Trade Book rows (Symbol, Trade Qty, Trade Price, Type)..."
                  : "Example:\n1  NABIL  100  385.50\n2  SHIVM  200  490.00\n(or paste CSV: NABIL,100,385.50)"}
                value={importRawText}
                onChange={e => {
                  setImportRawText(e.target.value);
                  handleParseImportText(e.target.value);
                }}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  fontSize: 12,
                  fontFamily: 'var(--font-mono)',
                  background: '#090d16',
                  border: '1px solid #1e293b',
                  borderRadius: 10,
                  color: '#fff',
                  resize: 'vertical'
                }}
              />
            </div>

            {/* Status Message */}
            {importStatusMsg && (
              <div style={{
                fontSize: 12,
                fontWeight: 600,
                padding: '8px 12px',
                borderRadius: 8,
                background: importStatusMsg.includes('✓') || importStatusMsg.includes('🎉') ? 'rgba(16,185,129,0.1)' : 'rgba(239,68,68,0.1)',
                border: `1px solid ${importStatusMsg.includes('✓') || importStatusMsg.includes('🎉') ? 'rgba(16,185,129,0.3)' : 'rgba(239,68,68,0.3)'}`,
                color: importStatusMsg.includes('✓') || importStatusMsg.includes('🎉') ? '#34d399' : '#f87171'
              }}>
                {importStatusMsg}
              </div>
            )}

            {/* Parsed Preview Table */}
            {importParsedItems && importParsedItems.length > 0 && (
              <div style={{ border: '1px solid #1e293b', borderRadius: 10, overflow: 'hidden' }}>
                <div style={{ padding: '8px 12px', background: '#111827', fontSize: 12, fontWeight: 700, color: '#94a3b8', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>Detected Scrips ({importParsedItems.length})</span>
                  <span>Total Est. Cost: Rs. {importParsedItems.reduce((acc, it) => acc + (it.totalAmount || 0), 0).toLocaleString()}</span>
                </div>
                <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, textAlign: 'left' }}>
                    <thead>
                      <tr style={{ background: '#090d16', borderBottom: '1px solid #1e293b', color: '#64748b' }}>
                        <th style={{ padding: '6px 10px' }}>Scrip</th>
                        <th style={{ padding: '6px 10px' }}>Source / Lots</th>
                        <th style={{ padding: '6px 10px', textAlign: 'right' }}>Kitta</th>
                        <th style={{ padding: '6px 10px', textAlign: 'right' }}>WACC (Rs.)</th>
                        <th style={{ padding: '6px 10px', textAlign: 'right' }}>Total (Rs.)</th>
                        <th style={{ padding: '6px 10px', textAlign: 'center' }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {importParsedItems.map((item, idx) => (
                        <tr key={`${item.symbol}_${idx}`} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                          <td style={{ padding: '6px 10px', fontWeight: 800, color: '#fff' }}>{item.symbol}</td>
                          <td style={{ padding: '6px 10px' }}>
                            {item.source === 'BROKER_TMS' ? (
                              <span style={{ display: 'inline-block', padding: '1px 6px', borderRadius: 4, fontSize: 10, fontWeight: 800, background: 'rgba(99,102,241,0.2)', color: '#a5b4fc', border: '1px solid rgba(99,102,241,0.4)' }}>
                                TMS ({item.transactionsCount || 1} lot{item.transactionsCount > 1 ? 's' : ''})
                              </span>
                            ) : (
                              <span style={{ display: 'inline-block', padding: '1px 6px', borderRadius: 4, fontSize: 10, fontWeight: 800, background: 'rgba(16,185,129,0.2)', color: '#6ee7b7', border: '1px solid rgba(16,185,129,0.4)' }}>
                                MeroShare
                              </span>
                            )}
                          </td>
                          <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'var(--font-mono)' }}>{item.units.toLocaleString()}</td>
                          <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'var(--font-mono)', color: '#38bdf8' }}>{item.rate.toFixed(2)}</td>
                          <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'var(--font-mono)', color: '#10b981' }}>{(item.totalAmount || 0).toLocaleString()}</td>
                          <td style={{ padding: '6px 10px', textAlign: 'center' }}>
                            <button
                              type="button"
                              onClick={() => setImportParsedItems(prev => prev.filter((_, i) => i !== idx))}
                              title="Remove from import"
                              style={{ background: 'none', border: 'none', color: '#f87171', cursor: 'pointer', fontSize: 13, padding: '2px 4px' }}
                            >
                              ✕
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Modal Actions */}
            <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
              <button
                type="button"
                onClick={() => {
                  setShowImportModal(false);
                  setImportParsedItems(null);
                  setImportRawText('');
                  setImportStatusMsg(null);
                }}
                className="btn-secondary"
                style={{ flex: 1, padding: '9px 0', fontSize: 12 }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleApplyImportedHoldings}
                disabled={!importParsedItems || importParsedItems.length === 0}
                className="btn-primary"
                style={{
                  flex: 2,
                  padding: '9px 0',
                  fontSize: 12,
                  fontWeight: 800,
                  background: (!importParsedItems || importParsedItems.length === 0) ? '#334155' : 'linear-gradient(90deg, #10b981, #059669)',
                  border: 'none',
                  color: (!importParsedItems || importParsedItems.length === 0) ? '#64748b' : '#042f2e',
                  cursor: (!importParsedItems || importParsedItems.length === 0) ? 'not-allowed' : 'pointer'
                }}
              >
                ✓ Import All {importParsedItems?.length ? `(${importParsedItems.length} Scrips)` : ''}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Fixed Viewport Toast for Bell Tracking & Sync Feedback (Always visible even when scrolled) ── */}
      {telegramSyncMsg && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: 'fixed',
            bottom: 76,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 950,
            maxWidth: '92vw',
            width: 'max-content',
            background: telegramSyncTone === 'error'
              ? 'rgba(127, 29, 29, 0.96)'
              : telegramSyncTone === 'warning'
                ? 'rgba(120, 53, 15, 0.96)'
                : 'rgba(12, 74, 110, 0.96)',
            border: `1px solid ${telegramSyncTone === 'error'
              ? 'rgba(248, 113, 113, 0.65)'
              : telegramSyncTone === 'warning'
                ? 'rgba(251, 191, 36, 0.65)'
                : 'rgba(56, 189, 248, 0.65)'}`,
            color: '#f8fafc',
            padding: '10px 14px',
            borderRadius: 12,
            fontSize: 12,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            boxShadow: '0 10px 30px rgba(0,0,0,0.55)',
            backdropFilter: 'blur(8px)'
          }}
        >
          <Bell style={{ width: 14, height: 14, flexShrink: 0 }} />
          <span>{telegramSyncMsg}</span>
          {telegramSyncNeedsAuth && (
            <button
              type="button"
              onClick={() => setShowKeyModal(true)}
              style={{
                background: 'rgba(16, 185, 129, 0.25)',
                border: '1px solid rgba(52, 211, 153, 0.6)',
                color: '#6ee7b7',
                borderRadius: 6,
                padding: '3px 8px',
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
                whiteSpace: 'nowrap'
              }}
            >
              🔑 Set Key
            </button>
          )}
          <button
            type="button"
            onClick={() => { setTelegramSyncMsg(null); setTelegramSyncNeedsAuth(false); }}
            style={{ background: 'none', border: 'none', color: '#cbd5e1', cursor: 'pointer', fontSize: 13, padding: '0 2px' }}
            aria-label="Dismiss notification"
          >
            ✕
          </button>
        </div>
      )}

      {/* ── Portfolio Sync Key & Telegram Authorization Modal ── */}
      {showKeyModal && (
        <div 
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: 'rgba(0, 0, 0, 0.75)',
            backdropFilter: 'blur(5px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16
          }}
          onClick={() => setShowKeyModal(false)}
        >
          <div 
            style={{
              background: '#0f172a',
              border: '1px solid #1e293b',
              borderRadius: 16,
              maxWidth: 480,
              width: '100%',
              padding: 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              boxShadow: '0 20px 40px rgba(0,0,0,0.6)'
            }}
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Key style={{ width: 18, height: 18, color: '#34d399' }} />
                <h3 style={{ fontSize: 15, fontWeight: 800, color: '#f8fafc', margin: 0 }}>
                  Portfolio Cloud Sync Authentication
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowKeyModal(false)}
                style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: 16 }}
              >
                ✕
              </button>
            </div>

            <p style={{ fontSize: 12.5, color: '#94a3b8', lineHeight: 1.5, margin: 0 }}>
              The Drabyashree mobile app uses an encrypted secret key to securely synchronize your Demat holdings with the cloud server for real-time Stop-Loss and Target alerts on Telegram.
            </p>

            <div style={{ background: 'rgba(16, 185, 129, 0.1)', border: '1px solid rgba(16, 185, 129, 0.25)', borderRadius: 10, padding: '10px 12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#34d399', fontSize: 12.5, fontWeight: 700 }}>
                <CheckCircle2 style={{ width: 14, height: 14 }} />
                Status: {customSyncKey ? 'Custom Portfolio Key Configured' : 'Using Signed User Account Session'}
              </div>
              <div style={{ fontSize: 11, color: '#a7f3d0', marginTop: 4 }}>
                {customSyncKey ? `Using custom key: ••••••••${customSyncKey.slice(-4)}` : 'Sign in to authenticate portfolio sync via your personal session token (or enter a custom server key below).'}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label style={{ fontSize: 11.5, fontWeight: 700, color: '#cbd5e1' }}>
                Custom Portfolio Key (Optional):
              </label>
              <input
                type="password"
                placeholder="Enter custom PORTFOLIO_AUTH_KEY (optional)"
                value={customSyncKey}
                onChange={e => setCustomSyncKey(e.target.value)}
                style={{
                  background: '#1e293b',
                  border: '1px solid #334155',
                  borderRadius: 8,
                  padding: '8px 12px',
                  color: '#f8fafc',
                  fontSize: 13,
                  outline: 'none'
                }}
              />
              <span style={{ fontSize: 11, color: '#64748b' }}>
                Leave blank to authenticate automatically with your signed-in account token.
              </span>
            </div>

            {keySaveMsg && (
              <div style={{ fontSize: 12, color: '#34d399', fontWeight: 600 }}>
                {keySaveMsg}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <button
                type="button"
                onClick={() => {
                  try {
                    if (customSyncKey && customSyncKey.trim()) {
                      localStorage.setItem('nepse_portfolio_key', customSyncKey.trim());
                      setKeySaveMsg('✅ Custom Portfolio Key saved!');
                    } else {
                      localStorage.removeItem('nepse_portfolio_key');
                      setKeySaveMsg('✅ Cleared custom key (using signed account token).');
                    }
                    setTimeout(() => {
                      setKeySaveMsg(null);
                      setShowKeyModal(false);
                    }, 1200);
                  } catch (e) {
                    alert('Error saving key: ' + e.message);
                  }
                }}
                className="btn-primary"
                style={{
                  flex: 1,
                  padding: '8px 0',
                  fontSize: 12,
                  fontWeight: 800,
                  background: 'linear-gradient(90deg, #10b981, #059669)',
                  border: 'none',
                  borderRadius: 8,
                  color: '#ffffff',
                  cursor: 'pointer'
                }}
              >
                Save Configuration
              </button>
              <button
                type="button"
                onClick={() => setShowKeyModal(false)}
                className="btn-secondary"
                style={{
                  padding: '8px 16px',
                  fontSize: 12,
                  borderRadius: 8
                }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
