import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { App as CapacitorApp } from '@capacitor/app';

const NavigationContext = createContext({
  activeTab: 'dashboard',
  setActiveTab: () => {},
  selectedStock: null,
  openStockDetail: () => {},
  closeStockDetail: () => {},
  registerBackHandler: () => () => {},
  pushHistoryState: () => {},
  consumeDirectServiceJump: () => false,
  goBack: () => {},
  exitToast: null,
  setExitToast: () => {},
});

const MAX_TAB_HISTORY = 25;

function normalizeTabEntry(entry) {
  if (!entry) return { tab: 'dashboard', restoreStock: null };
  if (typeof entry === 'string') return { tab: entry, restoreStock: null };
  return {
    tab: entry.tab || 'dashboard',
    restoreStock: entry.restoreStock || null,
  };
}

export function NavigationProvider({ children, initialTab = 'dashboard' }) {
  const [activeTab, setActiveTabState] = useState(() => {
    try {
      return sessionStorage.getItem('nepse_active_tab') || initialTab;
    } catch {
      return initialTab;
    }
  });
  const [tabHistory, setTabHistory] = useState(() => [{ tab: (() => {
    try {
      return sessionStorage.getItem('nepse_active_tab') || initialTab;
    } catch {
      return initialTab;
    }
  })(), restoreStock: null }]);
  const [selectedStock, setSelectedStock] = useState(null);
  const [exitToast, setExitToast] = useState(null);

  // Refs for synchronous reads inside event listeners (Capacitor backButton / popstate)
  const backHandlersRef = useRef([]);
  const activeTabRef = useRef(activeTab);
  const tabHistoryRef = useRef(tabHistory);
  const selectedStockRef = useRef(selectedStock);
  const directServiceJumpRef = useRef(false);
  const historySeqRef = useRef(0);
  const lastBackTimeRef = useRef(0);
  const lastGoBackTimeRef = useRef(0);

  useEffect(() => { activeTabRef.current = activeTab; }, [activeTab]);
  useEffect(() => { tabHistoryRef.current = tabHistory; }, [tabHistory]);
  useEffect(() => { selectedStockRef.current = selectedStock; }, [selectedStock]);

  // Seed root history state once so popstate can detect root boundary cleanly
  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && (!window.history.state || !window.history.state.nepseNav)) {
        window.history.replaceState({ nepseNav: true, root: true, seq: 0 }, '');
      }
    } catch (_) {}
  }, []);

  // Auto-dismiss exit toast after 2.5 seconds
  useEffect(() => {
    if (exitToast) {
      const timer = setTimeout(() => {
        setExitToast(null);
      }, 2500);
      return () => clearTimeout(timer);
    }
  }, [exitToast]);

  const pushHistoryState = useCallback((tag = 'nav') => {
    try {
      if (typeof window === 'undefined') return;
      historySeqRef.current += 1;
      window.history.pushState(
        { nepseNav: true, root: false, tag, seq: historySeqRef.current },
        ''
      );
    } catch (_) {}
  }, []);

  const consumeDirectServiceJump = useCallback(() => {
    const val = directServiceJumpRef.current;
    directServiceJumpRef.current = false;
    return val;
  }, []);

  const registerBackHandler = useCallback((handler, priority = 0) => {
    const handlerObj = { id: Math.random().toString(36).substr(2, 9), handler, priority };
    backHandlersRef.current.push(handlerObj);
    // Sort descending by priority so highest priority runs first
    backHandlersRef.current.sort((a, b) => b.priority - a.priority);

    // Push state into browser history for mobile WebView swipe-back gesture support
    pushHistoryState(`modal:${handlerObj.id}`);

    return () => {
      backHandlersRef.current = backHandlersRef.current.filter(h => h.id !== handlerObj.id);
    };
  }, [pushHistoryState]);

  const openStockDetail = useCallback((stock) => {
    if (!stock) return;
    selectedStockRef.current = stock;
    setSelectedStock(stock);
  }, []);

  const closeStockDetail = useCallback(() => {
    selectedStockRef.current = null;
    setSelectedStock(null);
  }, []);

  const setActiveTab = useCallback((tabId, options = {}) => {
    if (!tabId) return;
    const prevTab = activeTabRef.current;
    const restoreStock = options?.restoreStock || null;
    const isDirectServiceJump = Boolean(options?.directServiceJump && tabId === 'services');

    if (isDirectServiceJump) {
      directServiceJumpRef.current = true;
    } else if (tabId !== 'services') {
      directServiceJumpRef.current = false;
    }

    try {
      sessionStorage.setItem('nepse_active_tab', tabId);
    } catch (_) {}

    const currentStack = tabHistoryRef.current.map(normalizeTabEntry);
    let nextStack = currentStack;

    if (currentStack.length === 0) {
      nextStack = [{ tab: tabId, restoreStock: null }];
    } else if (currentStack[currentStack.length - 1].tab === tabId) {
      // Same tab: do not push a duplicate history entry
      nextStack = currentStack;
    } else {
      const updated = currentStack.slice();
      if (restoreStock && prevTab && updated[updated.length - 1].tab === prevTab) {
        updated[updated.length - 1] = {
          ...updated[updated.length - 1],
          restoreStock,
        };
      }
      updated.push({ tab: tabId, restoreStock: null });
      if (updated.length > MAX_TAB_HISTORY) {
        updated.splice(0, updated.length - MAX_TAB_HISTORY);
      }
      nextStack = updated;
      pushHistoryState(`tab:${tabId}`);
    }

    tabHistoryRef.current = nextStack;
    activeTabRef.current = tabId;
    setTabHistory(nextStack);
    setActiveTabState(tabId);
  }, [pushHistoryState]);

  // Expose QA test hooks for headless Playwright crawler
  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.__openStockDetail = openStockDetail;
      window.__closeStockDetail = closeStockDetail;
      window.__setActiveTab = setActiveTab;
      window.__selectedStock = selectedStock;
      window.__activeTab = activeTab;
      window.__tabHistory = tabHistory.map(e => normalizeTabEntry(e).tab);
      window.__goBack = () => goBackRef.current?.({ fromTest: true });
    }
  }, [openStockDetail, closeStockDetail, setActiveTab, selectedStock, activeTab, tabHistory]);

  // Core back navigation handler (used by both hardware back & gestures)
  const goBack = useCallback(async (opts = {}) => {
    const fromPopState = Boolean(opts?.fromPopState);
    const now = Date.now();
    if (!opts?.fromTest && now - lastGoBackTimeRef.current < 280) {
      return true; // Debounce rapid multiple firings (e.g. Capacitor backButton + window popstate)
    }
    lastGoBackTimeRef.current = now;

    const ensurePopStateGuard = () => {
      if (!fromPopState) return;
      try {
        const hasMoreInApp =
          backHandlersRef.current.length > 0 ||
          tabHistoryRef.current.length > 1 ||
          Boolean(selectedStockRef.current);
        if (hasMoreInApp && window.history.state?.root) {
          pushHistoryState('guard');
        }
      } catch (_) {}
    };

    // 1. Run registered modal / drawer / sub-screen handlers in priority order
    // Loop through all handlers so a declined (false) handler falls through properly
    const handlersSnapshot = backHandlersRef.current.slice();
    for (const entry of handlersSnapshot) {
      try {
        const handled = entry.handler();
        if (handled) {
          ensurePopStateGuard();
          return true;
        }
      } catch (err) {
        console.warn('[Navigation] Back handler error:', err);
      }
    }

    // 2. Dispatch custom event to allow child views (search dialogs, panels) to intercept
    const backEvent = new CustomEvent('nepse-back-pressed', { cancelable: true });
    const wasPrevented = !window.dispatchEvent(backEvent);
    if (wasPrevented) {
      ensurePopStateGuard();
      return true;
    }

    // 3. Close stock detail modal if active (fallback if handler did not run)
    if (selectedStockRef.current) {
      selectedStockRef.current = null;
      setSelectedStock(null);
      ensurePopStateGuard();
      return true;
    }

    // 4. Walk back tab history before prompting to exit
    const currentStack = tabHistoryRef.current.map(normalizeTabEntry);
    if (currentStack.length > 1) {
      const nextHistory = currentStack.slice(0, -1);
      const prevEntry = nextHistory[nextHistory.length - 1] || { tab: 'dashboard', restoreStock: null };
      const stockToRestore = prevEntry.restoreStock || null;
      if (stockToRestore) {
        nextHistory[nextHistory.length - 1] = { ...prevEntry, restoreStock: null };
      }

      tabHistoryRef.current = nextHistory;
      activeTabRef.current = prevEntry.tab;
      directServiceJumpRef.current = false;
      try {
        sessionStorage.setItem('nepse_active_tab', prevEntry.tab);
      } catch (_) {}

      setTabHistory(nextHistory);
      React.startTransition(() => {
        setActiveTabState(prevEntry.tab);
      });
      if (stockToRestore) {
        selectedStockRef.current = stockToRestore;
        setSelectedStock(stockToRestore);
      }
      ensurePopStateGuard();
      return true;
    } else if (activeTabRef.current !== 'dashboard') {
      const rootStack = [{ tab: 'dashboard', restoreStock: null }];
      tabHistoryRef.current = rootStack;
      activeTabRef.current = 'dashboard';
      directServiceJumpRef.current = false;
      try {
        sessionStorage.setItem('nepse_active_tab', 'dashboard');
      } catch (_) {}
      setTabHistory(rootStack);
      React.startTransition(() => {
        setActiveTabState('dashboard');
      });
      ensurePopStateGuard();
      return true;
    }

    // 5. On root screen (dashboard): double back within 2 seconds exits app (Kharcha Tracker pattern)
    if (now - lastBackTimeRef.current < 2000) {
      try {
        await CapacitorApp.exitApp();
      } catch (_) {}
      return true;
    } else {
      lastBackTimeRef.current = now;
      setExitToast({
        title: 'एप बन्द गर्न फेरि ब्याक गर्नुहोस्',
        desc: 'Press back again within 2 seconds to exit'
      });
      return true;
    }
  }, [pushHistoryState]);

  const goBackRef = useRef(goBack);
  useEffect(() => {
    goBackRef.current = goBack;
  }, [goBack]);

  // Hook into Capacitor Native Android Hardware Back Button & Swipe Gestures
  useEffect(() => {
    let isMounted = true;
    let listenerHandle = null;

    const setupCapacitor = async () => {
      try {
        const handle = await CapacitorApp.addListener('backButton', () => {
          if (goBackRef.current) goBackRef.current({ fromCapacitor: true });
        });
        if (!isMounted) {
          if (handle && typeof handle.remove === 'function') handle.remove();
        } else {
          listenerHandle = handle;
        }
      } catch (_) {
        // Web / non-Capacitor environment
      }
    };

    setupCapacitor();

    // Hook into Web browser / PWA popstate (Android swipe gestures in WebView)
    const handlePopState = () => {
      if (goBackRef.current) goBackRef.current({ fromPopState: true });
    };
    window.addEventListener('popstate', handlePopState);

    return () => {
      isMounted = false;
      if (listenerHandle && typeof listenerHandle.remove === 'function') {
        listenerHandle.remove();
      }
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  return (
    <NavigationContext.Provider
      value={{
        activeTab,
        setActiveTab,
        selectedStock,
        openStockDetail,
        closeStockDetail,
        registerBackHandler,
        pushHistoryState,
        consumeDirectServiceJump,
        goBack,
        exitToast,
        setExitToast,
      }}
    >
      {children}
    </NavigationContext.Provider>
  );
}

export function useNavigation() {
  return useContext(NavigationContext);
}

/**
 * Custom hook to register a back-handler for a modal, drawer, or sub-view.
 * Automatically cleans up when component unmounts or when condition is false.
 */
export function useBackHandler(handler, isActive = true, priority = 10) {
  const { registerBackHandler } = useNavigation();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!isActive) return;
    return registerBackHandler(() => {
      if (handlerRef.current) {
        return handlerRef.current();
      }
      return false;
    }, priority);
  }, [isActive, priority, registerBackHandler]);
}
