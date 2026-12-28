import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
  Bell, 
  BellOff,
  X, 
  CheckCheck, 
  Trash2, 
  Send, 
  ExternalLink, 
  TrendingUp, 
  ShieldAlert, 
  Award, 
  Newspaper, 
  Clock, 
  Sparkles, 
  ChevronRight,
  Filter,
  CheckCircle2,
  RefreshCw,
  Zap,
  Target
} from 'lucide-react';
import { 
  fetchNotificationsFeed, 
  getCachedNotifications, 
  markNotificationAsRead, 
  markAllNotificationsAsRead, 
  clearNotificationCache,
  triggerTestAlert,
  sendAdminTestNotification
} from '../utils/pushNotificationService';
import { triggerHaptic } from '../utils/haptics';

const GENERAL_NOTIFICATION_TYPES = new Set([
  'IPO_ALERT',
  'NEWS_ALERT',
  'NEPSE_MACRO',
  'DIVIDEND_ALERT',
  'RIGHT_SHARE_ALERT',
  'BOOK_CLOSURE_ALERT',
  'EARNINGS_ALERT',
  'MERGER_ALERT',
  'SEBON_APPROVAL_ALERT',
  'ALLOTMENT_ALERT',
  'MARKET_MILESTONE_ALERT',
  'TRENDING_NEWS_ALERT'
]);

function matchesNotificationTab(item, tab, userTrackedSet) {
  if (!item) return false;
  if (tab === 'all') return true;
  if (tab === 'pro') {
    return item.category === 'pro' || item.tier === 'pro' || item.type?.includes('SMART') || item.type?.includes('PROFIT') || item.type?.includes('STOP_LOSS');
  }
  if (tab === 'general') {
    return item.category === 'general' || GENERAL_NOTIFICATION_TYPES.has(item.type);
  }
  if (tab === 'portfolio') {
    const sym = String(item.symbol || '').toUpperCase().trim();
    return Boolean(sym && userTrackedSet.has(sym));
  }
  return true;
}

export function NotificationCenterDrawer({ 
  isOpen, 
  onClose, 
  onOpenAlertModal, 
  onOpenStock, 
  onNavigateTab,
  userPortfolioSymbols = [],
  userWatchlistSymbols = []
}) {
  const [activeTab, setActiveTab] = useState('all'); // 'all' | 'pro' | 'general' | 'portfolio'
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [diagnosticMsg, setDiagnosticMsg] = useState(null);
  const [adminKeyInput, setAdminKeyInput] = useState('');
  const [showAdminKeyInput, setShowAdminKeyInput] = useState(false);
  const [muteBulkAlerts, setMuteBulkAlerts] = useState(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage?.getItem('dravyashree_mute_bulk_alerts') === 'true';
    } catch (_) {
      return false;
    }
  });
  const diagnosticTimerRef = useRef(null);

  const toggleMuteBulkAlerts = () => {
    setMuteBulkAlerts((prev) => {
      const next = !prev;
      try {
        window.localStorage?.setItem('dravyashree_mute_bulk_alerts', next ? 'true' : 'false');
      } catch (_) {}
      return next;
    });
  };

  // Combine user symbols for portfolio/watchlist filtering
  const userTrackedSet = useMemo(() => {
    const set = new Set();
    userPortfolioSymbols.forEach(s => s && set.add(String(s).toUpperCase().trim()));
    userWatchlistSymbols.forEach(s => s && set.add(String(s).toUpperCase().trim()));
    return set;
  }, [userPortfolioSymbols, userWatchlistSymbols]);

  const loadNotifications = async () => {
    setLoading(true);
    try {
      const feed = await fetchNotificationsFeed('all', 60);
      setNotifications(feed || []);
    } catch (_) {
      setNotifications(getCachedNotifications('all'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      loadNotifications();
      const handleKeyDown = (e) => {
        if (e.key === 'Escape') onClose?.();
      };
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    } else {
      setAdminKeyInput('');
      setShowAdminKeyInput(false);
    }
  }, [isOpen, onClose]);

  // Listen for real-time notification arrivals & clean up diagnostic timer on unmount
  useEffect(() => {
    const handleUpdate = () => {
      setNotifications(getCachedNotifications('all'));
    };

    window.addEventListener('dravyashree_notifications_updated', handleUpdate);
    window.addEventListener('dravyashree_smart_alert_received', handleUpdate);

    return () => {
      window.removeEventListener('dravyashree_notifications_updated', handleUpdate);
      window.removeEventListener('dravyashree_smart_alert_received', handleUpdate);
      if (diagnosticTimerRef.current) {
        clearTimeout(diagnosticTimerRef.current);
        diagnosticTimerRef.current = null;
      }
    };
  }, []);

  if (!isOpen) return null;

  // Filter items based on activeTab and Bulk Notification Mute preference (never mutes portfolio/watchlist or Pro signals)
  const isMutedBulkItem = (item) => {
    if (!muteBulkAlerts || !item) return false;
    const sym = String(item.symbol || '').toUpperCase().trim();
    if (sym && userTrackedSet.has(sym)) return false;
    if (item.category === 'pro' || item.tier === 'pro' || item.type?.includes('SMART') || item.type?.includes('PROFIT') || item.type?.includes('STOP_LOSS')) {
      return false;
    }
    return item.category === 'general' || GENERAL_NOTIFICATION_TYPES.has(item.type);
  };

  const mutedBulkCount = muteBulkAlerts ? notifications.filter(isMutedBulkItem).length : 0;

  const filteredNotifications = notifications.filter(item =>
    !isMutedBulkItem(item) && matchesNotificationTab(item, activeTab, userTrackedSet)
  );

  const unreadCount = notifications.filter(n => !n.read).length;

  const handleItemClick = (item) => {
    markNotificationAsRead(item.id);
    setNotifications(prev => prev.map(n => n.id === item.id ? { ...n, read: true } : n));
    onClose();

    // Unified routing through central notification router in App.jsx
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('dravyashree_notification_clicked', { detail: item }));
    }
  };

  const handleMarkAllRead = () => {
    markAllNotificationsAsRead();
    setNotifications(prev => prev.map(n => ({ ...n, read: true })));
  };

  const handleClearAll = () => {
    clearNotificationCache();
    setNotifications([]);
  };

  const handleSendTestAlert = async () => {
    setIsTesting(true);
    setDiagnosticMsg(null);
    if (diagnosticTimerRef.current) {
      clearTimeout(diagnosticTimerRef.current);
      diagnosticTimerRef.current = null;
    }
    try {
      const diag = await sendAdminTestNotification({
        symbol: 'NABIL',
        title: '🧪 [DIAGNOSTIC TEST] Status Bar Alert',
        body: 'Real-time alert delivery verified across system status bar.',
        adminKey: adminKeyInput
      });

      const serverStatus = diag.server.success 
        ? `✅ Server: Dispatched (ID: ${diag.server.alertId})`
        : `❌ Server: ${diag.server.error || 'Failed'}`;

      const phoneStatus = diag.phoneNative.success
        ? `✅ Phone Tray: Status Bar Notification Posted`
        : `ℹ️ Phone Tray: ${diag.phoneNative.method || diag.phoneNative.error || 'Handled'}`;

      setDiagnosticMsg(`${serverStatus}\n${phoneStatus}`);
      await loadNotifications();
      diagnosticTimerRef.current = setTimeout(() => {
        diagnosticTimerRef.current = null;
        setDiagnosticMsg(null);
      }, 12000);
    } catch (err) {
      setDiagnosticMsg(`Error: ${err.message}`);
    } finally {
      setIsTesting(false);
    }
  };

  const formatTime = (ts) => {
    if (!ts) return 'Just now';
    try {
      const date = new Date(ts);
      const now = new Date();
      const diffMs = now - date;
      const diffMins = Math.floor(diffMs / 60000);
      if (diffMins < 1) return 'Just now';
      if (diffMins < 60) return `${diffMins}m ago`;
      const diffHrs = Math.floor(diffMins / 60);
      if (diffHrs < 24) return `${diffHrs}h ago`;
      return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    } catch (_) {
      return 'Recent';
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex justify-end bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
      {/* Backdrop Click to close */}
      <div className="absolute inset-0" onClick={onClose} />

      {/* Drawer Container */}
      <div className="relative w-full max-w-md h-full bg-[#080d1a] border-l border-slate-800 flex flex-col shadow-2xl z-10 animate-in slide-in-from-right duration-300">
        
        {/* ── HEADER ── */}
        <div className="p-4 border-b border-slate-800/80 bg-slate-900/60 backdrop-blur-md flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="relative p-2 rounded-xl bg-cyan-500/10 border border-cyan-500/20 text-cyan-400">
              <Bell className="w-5 h-5" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 flex h-4 min-w-4 px-1 items-center justify-center rounded-full bg-rose-500 text-[10px] font-black text-white ring-2 ring-[#080d1a]">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-white tracking-wide">Live Alerts & Feed</h2>
                <span className="flex h-2 w-2 rounded-full bg-emerald-500 animate-pulse" title="Live Polling Connected" />
              </div>
              <p className="text-[11px] text-slate-400">Real-time NEPSE Signals & Corporate News</p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              onClick={loadNotifications}
              disabled={loading}
              title="Refresh alerts"
              className="p-2 rounded-lg text-slate-400 hover:text-cyan-400 hover:bg-slate-800/70 transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-cyan-400' : ''}`} />
            </button>
            <button
              onClick={onClose}
              className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/70 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* ── TELEGRAM STATUS BAR BANNER (Zero-failure closed-app alerts) ── */}
        <div className="mx-3 mt-3 p-3 rounded-xl bg-gradient-to-r from-cyan-950/40 via-blue-950/30 to-indigo-950/40 border border-cyan-500/30 flex items-center justify-between gap-2.5 shadow-lg">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-sky-500/20 border border-sky-400/40 flex items-center justify-center text-sky-400 shrink-0">
              <Send className="w-4 h-4 -rotate-12 translate-x-0.5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold text-white truncate">Closed-App Phone Alerts</span>
                <span className="text-[9px] font-black uppercase px-1 py-0.2 rounded bg-sky-500/20 text-sky-300 border border-sky-500/40">Telegram Bot</span>
              </div>
              <p className="text-[11px] text-slate-300 truncate">
                Get lockscreen buzz even when app is killed!
              </p>
            </div>
          </div>
          <a
            href="https://t.me/drabya_trade_alert_bot"
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 px-2.5 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-[#080d1a] font-bold text-xs flex items-center gap-1 transition-all shadow-md shadow-sky-500/20"
          >
            Open Bot
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>

        {/* ── ANDROID BATTERY OPTIMIZATION BANNER (Reliable Lockscreen Delivery) ── */}
        <div className="mx-3 mt-2 p-2.5 rounded-xl bg-slate-900/60 border border-emerald-500/30 flex items-center justify-between gap-2 shadow-sm">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center text-emerald-400 shrink-0 text-sm">
              ⚡
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold text-white truncate">ब्याकग्राउन्ड अलर्ट सुरक्षा</span>
                <span className="text-[9px] font-black uppercase px-1 py-0.2 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">Android Battery</span>
              </div>
              <p className="text-[10px] text-slate-300 truncate">
                Keep whale prints active when phone is locked
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              triggerHaptic(25);
              window.dispatchEvent(new CustomEvent('dravyashree_open_battery_modal'));
            }}
            className="shrink-0 px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-1 transition-all"
          >
            सेटअप
          </button>
        </div>

        {/* ── DIAGNOSTIC NOTIFICATION FEEDBACK ── */}
        {diagnosticMsg && (
          <div className="mx-3 mt-2 p-3 rounded-xl bg-slate-900 border border-cyan-500/40 text-xs text-slate-200 whitespace-pre-line font-mono shadow-lg">
            <div className="flex items-center justify-between pb-1 mb-1 border-b border-slate-800">
              <span className="font-bold text-cyan-400">🔔 Delivery Diagnostics</span>
              <button onClick={() => setDiagnosticMsg(null)} className="text-slate-400 hover:text-white text-[10px]">Close</button>
            </div>
            {diagnosticMsg}
          </div>
        )}

        {/* ── BULK NOTIFICATION MUTE CONTROL ── */}
        <div className="mx-3 mt-2 p-2.5 rounded-xl bg-slate-900/70 border border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 border ${muteBulkAlerts ? 'bg-amber-500/20 border-amber-500/40 text-amber-400' : 'bg-slate-800 border-slate-700 text-slate-400'}`}>
              {muteBulkAlerts ? <BellOff className="w-3.5 h-3.5" /> : <Bell className="w-3.5 h-3.5" />}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-white truncate">
                Bulk Notification Mute
                {muteBulkAlerts && mutedBulkCount > 0 && (
                  <span className="ml-1.5 text-[10px] font-mono text-amber-400">({mutedBulkCount} muted)</span>
                )}
              </div>
              <p className="text-[10px] text-slate-400 truncate">
                Silence bulk dividend/news blasts; keep Watchlist &amp; Pro signals active
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={toggleMuteBulkAlerts}
            className={`shrink-0 px-2.5 py-1 rounded-lg text-xs font-bold border transition-all ${
              muteBulkAlerts
                ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                : 'bg-white/5 border-white/10 text-slate-300 hover:text-white'
            }`}
          >
            {muteBulkAlerts ? 'Muted' : 'Mute'}
          </button>
        </div>

        {/* ── TAB SELECTOR ── */}
        <div className="px-3 pt-3 flex items-center gap-1 border-b border-slate-800/80 bg-[#080d1a]/50">
          {[
            { id: 'all', label: 'All', count: notifications.length },
            { id: 'pro', label: 'PRO Signals', icon: Zap, count: notifications.filter(n => matchesNotificationTab(n, 'pro', userTrackedSet)).length },
            { id: 'general', label: 'IPO & News', icon: Newspaper, count: notifications.filter(n => matchesNotificationTab(n, 'general', userTrackedSet)).length },
            { id: 'portfolio', label: 'My Stocks', count: userTrackedSet.size > 0 ? notifications.filter(n => matchesNotificationTab(n, 'portfolio', userTrackedSet)).length : 0 }
          ].map(tab => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => {
                  triggerHaptic(25);
                  setActiveTab(tab.id);
                }}
                className={`flex-1 py-2 px-1.5 text-xs font-semibold rounded-t-lg flex items-center justify-center gap-1.5 transition-all border-b-2 ${
                  isActive
                    ? 'border-cyan-400 text-cyan-300 bg-slate-800/50'
                    : 'border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-900/40'
                }`}
              >
                <span>{tab.label}</span>
                {tab.count > 0 && (
                  <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono ${isActive ? 'bg-cyan-500/20 text-cyan-300 font-bold' : 'bg-slate-800 text-slate-400'}`}>
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* ── ACTION BAR (Mark Read & Clear) ── */}
        <div className="px-3 py-2 flex items-center justify-between text-xs text-slate-400 bg-slate-950/40 border-b border-slate-800/40">
          <span className="text-[11px]">
            Showing {filteredNotifications.length} of {notifications.length} alerts
          </span>
          <div className="flex items-center gap-2">
            {unreadCount > 0 && (
              <button
                onClick={handleMarkAllRead}
                className="flex items-center gap-1 text-[11px] text-cyan-400 hover:text-cyan-300 font-medium"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                Mark all read
              </button>
            )}
            {notifications.length > 0 && (
              <button
                onClick={handleClearAll}
                className="flex items-center gap-1 text-[11px] text-slate-500 hover:text-rose-400 font-medium ml-2"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear
              </button>
            )}
          </div>
        </div>

        {/* ── NOTIFICATION LIST ── */}
        <div className="flex-1 overflow-y-auto p-3 space-y-2.5 divide-y divide-slate-800/0">
          {filteredNotifications.length === 0 ? (
            <div className="h-64 flex flex-col items-center justify-center text-center p-6 text-slate-400 space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-slate-800/60 border border-slate-700/60 flex items-center justify-center text-slate-500">
                <Bell className="w-6 h-6 stroke-1" />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-200">No alerts in this category</p>
                <p className="text-xs text-slate-400 mt-0.5">
                  Live institutional scans, breakout filters, IPOs and news poll automatically.
                </p>
              </div>
              <button
                onClick={handleSendTestAlert}
                disabled={isTesting}
                className="mt-2 px-3 py-1.5 rounded-lg bg-cyan-600/20 border border-cyan-500/40 text-cyan-300 hover:bg-cyan-600/30 text-xs font-semibold flex items-center gap-1.5 transition-all"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {isTesting ? 'Simulating setup...' : 'Simulate Live Setup (NABIL)'}
              </button>
            </div>
          ) : (
            filteredNotifications.map((item) => {
              const isPro = item.category === 'pro' || item.tier === 'pro';
              const isExit = item.type?.includes('STOP_LOSS') || item.type?.includes('PROFIT');
              const isIpo = item.type === 'IPO_ALERT';
              const isNews = item.type === 'NEWS_ALERT';

              return (
                <div
                  key={item.id}
                  onClick={() => handleItemClick(item)}
                  className={`group relative p-3 rounded-xl border transition-all cursor-pointer ${
                    !item.read
                      ? 'bg-slate-900/90 border-slate-700 shadow-md shadow-black/40 hover:border-cyan-500/60'
                      : 'bg-slate-950/60 border-slate-800/60 hover:bg-slate-900/60 hover:border-slate-700'
                  }`}
                >
                  {/* Unread Glow Dot */}
                  {!item.read && (
                    <span className="absolute top-3 right-3 flex h-2 w-2 rounded-full bg-cyan-400 ring-2 ring-cyan-400/30" />
                  )}

                  {/* Top Meta Line: Badge + Symbol + Time */}
                  <div className="flex items-center gap-2 mb-1.5 pr-4">
                    {/* Badge */}
                    {isExit ? (
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/30 flex items-center gap-1">
                        <ShieldAlert className="w-3 h-3" />
                        Exit Signal
                      </span>
                    ) : item.type === 'DIVIDEND_ALERT' ? (
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 flex items-center gap-1">
                        💰 Dividend
                      </span>
                    ) : item.type === 'RIGHT_SHARE_ALERT' ? (
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 flex items-center gap-1">
                        📈 Right Share
                      </span>
                    ) : item.type === 'BOOK_CLOSURE_ALERT' ? (
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 border border-purple-500/30 flex items-center gap-1">
                        📅 Book Closure
                      </span>
                    ) : item.type === 'EARNINGS_ALERT' ? (
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/30 flex items-center gap-1">
                        📊 Financials
                      </span>
                    ) : item.type === 'MERGER_ALERT' ? (
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 flex items-center gap-1">
                        🤝 Merger & Acq
                      </span>
                    ) : item.type === 'SEBON_APPROVAL_ALERT' ? (
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 flex items-center gap-1">
                        📜 SEBON Approval
                      </span>
                    ) : item.type === 'ALLOTMENT_ALERT' ? (
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-300 border border-violet-500/30 flex items-center gap-1">
                        🎯 Allotment
                      </span>
                    ) : item.type === 'MARKET_MILESTONE_ALERT' ? (
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 border border-blue-500/30 flex items-center gap-1">
                        📊 Market Close
                      </span>
                    ) : item.type === 'TRENDING_NEWS_ALERT' ? (
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/30 flex items-center gap-1">
                        🔥 Trending Story
                      </span>
                    ) : item.type === 'NEPSE_MACRO' ? (
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 flex items-center gap-1">
                        🏛️ Macro Policy
                      </span>
                    ) : isPro ? (
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 flex items-center gap-1">
                        <Zap className="w-3 h-3 text-amber-400" />
                        PRO Signal
                      </span>
                    ) : isIpo ? (
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 border border-blue-500/30 flex items-center gap-1">
                        <Award className="w-3 h-3 text-blue-400" />
                        IPO Alert
                      </span>
                    ) : (
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.5 rounded bg-teal-500/20 text-teal-300 border border-teal-500/30 flex items-center gap-1">
                        <Newspaper className="w-3 h-3 text-teal-400" />
                        News
                      </span>
                    )}

                    {item.symbol && (
                      <span className="text-xs font-black text-white tracking-wide bg-slate-800 px-1.5 py-0.5 rounded border border-slate-700">
                        {item.symbol}
                      </span>
                    )}

                    {Number.isFinite(Number(item.ltp)) && Number(item.ltp) > 0 && (
                      <span className="text-xs font-mono font-bold text-emerald-400">
                        Rs. {Number(item.ltp).toFixed(2)}
                      </span>
                    )}

                    <span className="text-[10px] text-slate-500 font-mono ml-auto">
                      {formatTime(item.timestamp)}
                    </span>
                  </div>

                  {/* Title & Body */}
                  <h4 className="text-xs font-bold text-slate-200 group-hover:text-cyan-300 transition-colors line-clamp-1">
                    {item.title}
                  </h4>
                  <p className="text-[11px] text-slate-400 mt-0.5 line-clamp-2 leading-relaxed">
                    {item.body}
                  </p>

                  {/* PRO Metrics Pill Bar (If present) */}
                  {(item.target1 > 0 || item.stopLoss > 0 || item.concentrationPct > 0) && (
                    <div className="mt-2 pt-2 border-t border-slate-800/80 flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                      {item.buyZone?.low > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-950/40 text-emerald-300 border border-emerald-500/30">
                          Zone: {item.buyZone.low} - {item.buyZone.high}
                        </span>
                      )}
                      {item.target1 > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-cyan-950/40 text-cyan-300 border border-cyan-500/30">
                          T1: Rs. {item.target1}
                        </span>
                      )}
                      {item.stopLoss > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-rose-950/40 text-rose-300 border border-rose-500/30">
                          SL: Rs. {item.stopLoss}
                        </span>
                      )}
                      {item.concentrationPct > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-purple-950/40 text-purple-300 border border-purple-500/30">
                          Whale: {item.concentrationPct}%
                        </span>
                      )}
                    </div>
                  )}

                  {/* Action Link Footer */}
                  <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500 font-semibold group-hover:text-cyan-400 transition-colors pt-1">
                    <span className="text-[10px] uppercase tracking-wider text-slate-500">
                      {isExit ? 'Review Exit Plan' : isPro ? 'View Wyckoff Ticket' : isIpo ? 'View IPO Schedule' : 'Open Details'}
                    </span>
                    <div className="flex items-center gap-1 text-cyan-400">
                      <span>Action</span>
                      <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* ── FOOTER: SYSTEM STATUS ── */}
        <div className="p-3 bg-slate-950 border-t border-slate-800/80 text-[11px] text-slate-400 space-y-2">
          {showAdminKeyInput && (
            <div className="flex items-center gap-2">
              <input
                type="password"
                value={adminKeyInput}
                onChange={(e) => setAdminKeyInput(e.target.value)}
                placeholder="Optional ADMIN_API_KEY (session only)"
                autoComplete="off"
                className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-cyan-500"
              />
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
              <span>FCM + Telegram Multi-Channel Dispatch</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowAdminKeyInput(v => !v)}
                className="text-[11px] text-slate-400 hover:text-cyan-300 underline"
              >
                {showAdminKeyInput ? 'Hide Key' : 'Admin Key'}
              </button>
              <button
                onClick={handleSendTestAlert}
                disabled={isTesting}
                className="text-xs text-cyan-400 hover:text-cyan-300 font-semibold flex items-center gap-1"
              >
                <Sparkles className="w-3 h-3" />
                {isTesting ? 'Testing...' : 'Send Test Notification'}
              </button>
            </div>
          </div>
        </div>

      </div>
    </div>
  );
}

export default NotificationCenterDrawer;
