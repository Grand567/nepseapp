// src/utils/pushNotificationService.js
/**
 * ═══════════════════════════════════════════════════════════════════════════
 * DRAVYASHREE SMART ALERT PUSH NOTIFICATION CLIENT SERVICE
 * ───────────────────────────────────────────────────────────────────────────
 * Manages:
 *   1. Capacitor Native Push Notifications on Android APK (FCM)
 *   2. Lockscreen notification tap / deep-link handler -> Opens Accumulation Card
 *   3. Web Push / EventSource fallback for desktop & mobile browser
 *   4. Auditory 3-tone synthesizer chime & haptic vibration
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { Capacitor } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { playBreakoutChime, triggerBreakoutVibration } from './watchlistAlerts.js';
import { readCanonicalPortfolioSymbolsSync } from './profileVaultStorage.js';

const PUSH_REGISTERED_KEY = 'dravyashree_fcm_token_registered';
const NOTIFICATIONS_CACHE_KEY = 'dravyashree_notifications_cache';
const MAX_NOTIFICATION_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours max age for active feed

// ── Stale Notification Filtering & Deduplication Rules ───────────────────────
export const NOTIFICATION_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours retention so news & stock alerts are not discarded
export const PROCESSED_NOTIFICATIONS_KEY = 'dravyashree_processed_notification_log_v2';
export const STATUS_BAR_POPPED_LOG_KEY = 'dravyashree_status_bar_popped_v1';
export const LAST_OTHER_NEWS_POP_KEY = 'dravyashree_last_other_news_pop_ms';
export const OTHER_NEWS_INTERVAL_MS = 60 * 60 * 1000; // 1 hour interval for general news
export const MAX_PROCESSED_LOG_SIZE = 500;
export const PROCESSED_LOG_RETENTION_MS = 48 * 60 * 60 * 1000; // 48 hours retention

/**
 * Fast string hashing utility for content-fingerprinting incoming alert broadcasts
 */
function hashString(str) {
  let hash = 0;
  if (!str) return hash;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

/**
 * Normalizes headline/body text for cross-portal, cross-channel deduplication.
 * Strips badges, "(Covered by: ...)" suffixes, punctuation, and extra whitespace.
 */
export const normalizeHeadlineForDedup = (text) => {
  return String(text || '')
    .toLowerCase()
    .replace(/\(covered by:[^)]+\)/gi, ' ')
    .replace(/\[(?:pro holding|my holding|portfolio|trending)[^\]]*\]/gi, ' ')
    .replace(/[👑💼💰📈📅🔥📰⚡🛑🐋🏛️🎯🔔📜🤝📊]/g, ' ')
    .replace(/[^\p{L}\p{N}\s%]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
};

const DIVIDEND_KEYWORDS = [
  'लाभांश', 'बोनस', 'नगद लाभांश', 'प्रतिशत लाभांश',
  'dividend', 'bonus share', 'bonus', 'cash dividend', 'unclaimed cash dividend', 'unclaimed dividend'
];
const RIGHT_SHARE_KEYWORDS = [
  'हकप्रद', 'हकप्रद सेयर', 'right share', 'right issue', 'rights issue', 'right offering'
];
const BOOK_CLOSURE_KEYWORDS = [
  'बुक क्लोज', 'बुकक्लोज', 'साधारण सभा', 'book closure', 'book close', 'agm', 'annual general meeting', 'special general meeting', 'sgm'
];

/**
 * Classifies corporate action stock news that must fire at the same time (0-delay):
 * Dividend, Right Share, Book Closure.
 */
export const getCorporateActionKind = (item) => {
  if (!item) return null;
  const data = item.data || item;
  const type = String(data.type || item.type || '').toUpperCase().trim();
  if (type === 'DIVIDEND_ALERT') return 'DIVIDEND';
  if (type === 'RIGHT_SHARE_ALERT') return 'RIGHT_SHARE';
  if (type === 'BOOK_CLOSURE_ALERT') return 'BOOK_CLOSURE';

  const combined = `${item.title || data.title || ''} ${item.body || data.body || ''}`.toLowerCase();
  if (DIVIDEND_KEYWORDS.some(kw => combined.includes(kw))) return 'DIVIDEND';
  if (RIGHT_SHARE_KEYWORDS.some(kw => combined.includes(kw))) return 'RIGHT_SHARE';
  if (BOOK_CLOSURE_KEYWORDS.some(kw => combined.includes(kw))) return 'BOOK_CLOSURE';
  return null;
};

export const isImmediateCorporateActionAlert = (item) => Boolean(getCorporateActionKind(item));

/**
 * Reads user's portfolio holdings (and watchlist fallback) from localStorage.
 * Also supports checking a provided array or Set.
 */
export const getUserHoldingSymbolsSet = (extraSymbols = null) => {
  const symbols = new Set();
  if (extraSymbols) {
    for (const s of extraSymbols) {
      const clean = String(s || '').toUpperCase().trim();
      if (clean && clean !== 'NEPSE') symbols.add(clean);
    }
  }
  if (typeof localStorage === 'undefined') return symbols;
  try {
    const { symbols: canonicalSyms } = readCanonicalPortfolioSymbolsSync();
    canonicalSyms.forEach((s) => symbols.add(s));
  } catch (_) {}
  try {
    const rawDirect = localStorage.getItem('nepse_portfolio_holdings');
    if (rawDirect) {
      const list = JSON.parse(rawDirect);
      if (Array.isArray(list)) {
        list.forEach(h => {
          const sym = String(typeof h === 'string' ? h : (h?.symbol || h?.scrip || '')).toUpperCase().trim();
          if (sym && sym !== 'NEPSE') symbols.add(sym);
        });
      }
    }
  } catch (_) {}
  try {
    const rawWl = localStorage.getItem('nepse_user_watchlist');
    if (rawWl) {
      const wl = JSON.parse(rawWl);
      if (Array.isArray(wl)) {
        wl.forEach(w => {
          const sym = String(typeof w === 'string' ? w : (w?.symbol || w?.scrip || '')).toUpperCase().trim();
          if (sym && sym !== 'NEPSE') symbols.add(sym);
        });
      }
    }
  } catch (_) {}
  return symbols;
};

/**
 * Enhances stock notifications with PRO Holding special emphasis, especially for
 * Dividend, Right Share, and Book Closure announcements.
 */
export const applyHoldingAndCorporateActionEmphasis = (item, holdingSymbolsOverride = null) => {
  if (!item || typeof item !== 'object') return item;
  const holdingsSet = getUserHoldingSymbolsSet(holdingSymbolsOverride);
  const symbol = String(item.symbol || '').toUpperCase().trim();
  const cleanSymbol = (symbol && symbol !== 'NEPSE') ? symbol : '';
  const actionKind = getCorporateActionKind(item);

  let resolvedType = String(item.type || '').trim();
  if (actionKind === 'DIVIDEND' && (!resolvedType || resolvedType === 'NEWS_ALERT' || resolvedType === 'PORTFOLIO_NEWS_ALERT' || resolvedType === 'TRENDING_NEWS_ALERT')) {
    resolvedType = 'DIVIDEND_ALERT';
  } else if (actionKind === 'RIGHT_SHARE' && (!resolvedType || resolvedType === 'NEWS_ALERT' || resolvedType === 'PORTFOLIO_NEWS_ALERT' || resolvedType === 'TRENDING_NEWS_ALERT')) {
    resolvedType = 'RIGHT_SHARE_ALERT';
  } else if (actionKind === 'BOOK_CLOSURE' && (!resolvedType || resolvedType === 'NEWS_ALERT' || resolvedType === 'PORTFOLIO_NEWS_ALERT' || resolvedType === 'TRENDING_NEWS_ALERT')) {
    resolvedType = 'BOOK_CLOSURE_ALERT';
  }

  const isHolding = Boolean(
    item.isHoldingHighlight ||
    item.isPortfolioTracked ||
    (cleanSymbol && holdingsSet.has(cleanSymbol)) ||
    String(item.title || '').includes('[PRO HOLDING')
  );

  let updatedTitle = String(item.title || '').trim();
  let updatedCategory = item.category || 'general';
  let updatedTier = item.tier || updatedCategory;

  if (isHolding) {
    updatedCategory = 'pro';
    updatedTier = 'pro';
    if (!updatedTitle.includes('[PRO HOLDING')) {
      const strippedTitle = updatedTitle
        .replace(/^(?:👑|💼|💰|📈|📅|🔥|📰)+\s*/gu, '')
        .replace(/^\[Portfolio\]\s*/i, '')
        .replace(/^Portfolio Alert:\s*[A-Z0-9]+\s*[-–:]?\s*/i, '')
        .trim();
      const actionLabel = actionKind === 'DIVIDEND'
        ? 'DIVIDEND'
        : actionKind === 'RIGHT_SHARE'
          ? 'RIGHT SHARE'
          : actionKind === 'BOOK_CLOSURE'
            ? 'BOOK CLOSURE'
            : '';
      const badge = actionLabel
        ? `👑 [PRO HOLDING • ${actionLabel}]${cleanSymbol ? ` ${cleanSymbol}` : ''}:`
        : `👑 [PRO HOLDING${cleanSymbol ? ` • ${cleanSymbol}` : ''}]:`;
      updatedTitle = `${badge} ${strippedTitle || cleanSymbol || 'Stock Update'}`.trim();
    }
  }

  return {
    ...item,
    type: resolvedType || item.type,
    category: updatedCategory,
    tier: updatedTier,
    isHoldingHighlight: isHolding,
    isImmediateCorporateAction: Boolean(actionKind),
    title: updatedTitle
  };
};

/**
 * Extracts and verifies explicit creation timestamp from incoming FCM / background push payload.
 * Supports ISO strings, numeric epoch milliseconds, and FCM sent-time headers.
 */
export const extractPayloadCreationTimestamp = (raw) => {
  if (!raw) return { hasTimestamp: false, createdAtMs: 0, createdAtIso: '', sourceField: null };

  const data = raw.data || raw;

  // Candidates inspected in order of explicit intent
  const candidates = [
    { field: 'created_at', val: data.created_at ?? raw.created_at },
    { field: 'created_at_ms', val: data.created_at_ms ?? raw.created_at_ms },
    { field: 'createdAt', val: data.createdAt ?? raw.createdAt },
    { field: 'triggeredAt', val: data.triggeredAt ?? raw.triggeredAt },
    { field: 'timestamp', val: data.timestamp ?? raw.timestamp },
    { field: 'sentTime', val: data.sentTime ?? raw.sentTime ?? data['google.sent_time'] ?? raw['google.sent_time'] }
  ];

  for (const c of candidates) {
    if (c.val !== undefined && c.val !== null && c.val !== '') {
      let timeMs = 0;
      if (typeof c.val === 'number' && !isNaN(c.val) && c.val > 0) {
        timeMs = c.val;
      } else if (typeof c.val === 'string') {
        const str = c.val.trim();
        if (/^\d{10,13}$/.test(str)) {
          timeMs = parseInt(str.length === 10 ? str + '000' : str, 10);
        } else {
          const parsed = Date.parse(str);
          if (!isNaN(parsed) && parsed > 0) timeMs = parsed;
        }
      }

      if (timeMs > 0) {
        return {
          hasTimestamp: true,
          createdAtMs: timeMs,
          createdAtIso: new Date(timeMs).toISOString(),
          sourceField: c.field
        };
      }
    }
  }

  return { hasTimestamp: false, createdAtMs: 0, createdAtIso: '', sourceField: null };
};

/**
 * Retrieves the persistent log of already-processed notification IDs and fingerprints.
 */
export const getProcessedNotificationsLog = () => {
  try {
    const raw = localStorage.getItem(PROCESSED_NOTIFICATIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    // Prune entries older than retention window (48 hours)
    const now = Date.now();
    const fresh = parsed.filter(entry => {
      if (!entry || !entry.processedAt) return false;
      return (now - entry.processedAt) <= PROCESSED_LOG_RETENTION_MS;
    });

    if (fresh.length !== parsed.length) {
      localStorage.setItem(PROCESSED_NOTIFICATIONS_KEY, JSON.stringify(fresh));
    }
    return fresh;
  } catch (_) {
    return [];
  }
};

/**
 * Checks whether an alert has already been processed or displayed.
 */
export const isNotificationAlreadyProcessed = (id, fingerprint) => {
  if (!id && !fingerprint) return false;
  const log = getProcessedNotificationsLog();
  return log.some(entry => {
    if (id && entry.id === id) return true;
    if (fingerprint && entry.fingerprint === fingerprint) return true;
    return false;
  });
};

/**
 * Marks a notification as processed in the persistent local history log.
 */
export const markNotificationAsProcessed = (id, fingerprint, metadata = {}) => {
  try {
    const log = getProcessedNotificationsLog();
    const now = Date.now();

    const existingIdx = log.findIndex(e => (id && e.id === id) || (fingerprint && e.fingerprint === fingerprint));
    if (existingIdx >= 0) {
      log[existingIdx].processedAt = now;
    } else {
      log.unshift({
        id: id || '',
        fingerprint: fingerprint || '',
        processedAt: now,
        createdAt: metadata.createdAt || null,
        symbol: metadata.symbol || '',
        type: metadata.type || ''
      });
    }

    const capped = log.slice(0, MAX_PROCESSED_LOG_SIZE);
    localStorage.setItem(PROCESSED_NOTIFICATIONS_KEY, JSON.stringify(capped));
  } catch (_) {}
};

/**
 * Core Validation & Stale-Filtering Pipeline:
 * 1. Payload Timestamp Verification (explicit creation timestamp check)
 * 2. TTL Expiration Rule (delta <= 30 minutes)
 * 3. Queue Deduplication (persistent ID & fingerprint history check)
 */
export const validatePushNotificationPayload = (raw, options = {}) => {
  const ttlMs = options.ttlMs || NOTIFICATION_TTL_MS;
  const allowMissingTimestamp = options.allowMissingTimestamp === true;
  const skipDuplicateCheck = options.skipDuplicateCheck === true;

  if (!raw) {
    return { valid: false, reason: 'EMPTY_PAYLOAD', error: 'Payload is null or empty' };
  }

  const data = raw.data || raw;
  const id = String(data.id || raw.id || '').trim();
  const title = String(raw.title || data.title || '').trim();
  const body = String(raw.body || data.body || '').trim();
  const symbol = String(data.symbol || raw.symbol || '').toUpperCase().trim();
  const type = String(data.type || raw.type || '').trim();

  // Content fingerprint to detect broadcast queues with altered or omitted IDs
  const contentFingerprint = `fp_${symbol || 'GEN'}_${type || 'ALERT'}_${hashString(title + '_' + body)}`;

  // 1. Queue Deduplication Check against persistent local client-side cache
  if (!skipDuplicateCheck && isNotificationAlreadyProcessed(id, contentFingerprint)) {
    return {
      valid: false,
      reason: 'DUPLICATE_ALERT',
      id,
      fingerprint: contentFingerprint,
      error: `Notification already processed in client history (${id || contentFingerprint})`
    };
  }

  // 2. Payload Timestamp Verification: inspect explicit creation timestamp
  const tsInfo = extractPayloadCreationTimestamp(raw);
  if (!tsInfo.hasTimestamp) {
    if (!allowMissingTimestamp) {
      return {
        valid: false,
        reason: 'MISSING_EXPLICIT_TIMESTAMP',
        id,
        fingerprint: contentFingerprint,
        error: 'Push payload lacks explicit created_at / triggeredAt timestamp. Suppressed to prevent backlogged broadcasts.'
      };
    }
  }

  // 3. TTL Expiration Rule: Discard if generation-to-receipt delta > TTL
  const now = options.nowMs || Date.now();
  const createdAtMs = tsInfo.hasTimestamp ? tsInfo.createdAtMs : now;
  const deltaMs = now - createdAtMs;

  if (deltaMs > ttlMs) {
    const ageMinutes = +(deltaMs / (60 * 1000)).toFixed(1);
    return {
      valid: false,
      reason: 'TTL_EXPIRED',
      id,
      fingerprint: contentFingerprint,
      ageMinutes,
      deltaMs,
      error: `Alert expired: generated ${ageMinutes}m ago (exceeds ${ttlMs / 60000}m TTL threshold). Discarded.`
    };
  }

  // Clock-skew protection: Reject notifications claiming to be more than 5 minutes in the future
  if (deltaMs < -5 * 60 * 1000) {
    return {
      valid: false,
      reason: 'FUTURE_TIMESTAMP_ANOMALY',
      id,
      fingerprint: contentFingerprint,
      deltaMs,
      error: `Alert rejected: future timestamp anomaly (${deltaMs}ms in future).`
    };
  }

  return {
    valid: true,
    id,
    fingerprint: contentFingerprint,
    createdAtMs,
    createdAtIso: tsInfo.createdAtIso || new Date(now).toISOString(),
    deltaMs,
    symbol,
    type,
    title,
    body
  };
};

export const getCachedNotifications = (filterCategory = 'all') => {
  try {
    const raw = localStorage.getItem(NOTIFICATIONS_CACHE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) return [];

    const now = Date.now();
    // Auto-purge outdated notifications older than 24 hours
    const freshList = list.filter(n => {
      if (!n || !n.timestamp) return false;
      const t = new Date(n.timestamp).getTime();
      return !isNaN(t) && (now - t <= MAX_NOTIFICATION_AGE_MS);
    });

    if (freshList.length !== list.length) {
      localStorage.setItem(NOTIFICATIONS_CACHE_KEY, JSON.stringify(freshList));
    }

    if (filterCategory === 'all') return freshList;
    if (filterCategory === 'pro') return freshList.filter(n => n.category === 'pro' || n.tier === 'pro' || n.isPro);
    if (filterCategory === 'general') return freshList.filter(n => n.category === 'general' || n.type === 'NEWS_ALERT' || n.type === 'IPO_ALERT' || n.type === 'NEPSE_MACRO');
    return freshList;
  } catch (_) {
    return [];
  }
};

export const saveNotificationToCache = (notif) => {
  if (!notif) return;
  try {
    const list = getCachedNotifications('all');
    const existingIdx = list.findIndex(n => n.id === notif.id);
    if (existingIdx >= 0) {
      list[existingIdx] = { ...list[existingIdx], ...notif };
    } else {
      list.unshift(notif);
    }
    // Cap at 120 cached items
    const capped = list.slice(0, 120);
    localStorage.setItem(NOTIFICATIONS_CACHE_KEY, JSON.stringify(capped));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('dravyashree_notifications_updated', { detail: { count: capped.length } }));
    }
  } catch (_) {}
};

export const getUnreadNotificationCount = () => {
  try {
    const list = getCachedNotifications('all');
    return list.filter(n => !n.read).length;
  } catch (_) {
    return 0;
  }
};

export const markNotificationAsRead = (id) => {
  try {
    const list = getCachedNotifications('all');
    const updated = list.map(n => n.id === id ? { ...n, read: true } : n);
    localStorage.setItem(NOTIFICATIONS_CACHE_KEY, JSON.stringify(updated));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('dravyashree_notifications_updated'));
    }
  } catch (_) {}
};

export const markAllNotificationsAsRead = () => {
  try {
    const list = getCachedNotifications('all');
    const updated = list.map(n => ({ ...n, read: true }));
    localStorage.setItem(NOTIFICATIONS_CACHE_KEY, JSON.stringify(updated));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('dravyashree_notifications_updated'));
    }
  } catch (_) {}
};

export const clearNotificationCache = () => {
  try {
    localStorage.removeItem(NOTIFICATIONS_CACHE_KEY);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('dravyashree_notifications_updated'));
    }
  } catch (_) {}
};

export const normalizeNotificationItem = (raw) => {
  if (!raw) return null;
  const data = (raw && typeof raw.data === 'object') ? { ...raw, ...raw.data } : (raw || {});
  if (data.isUserHolding) return null; // Suppress internal tracking objects
  const rawTitle = String(raw.title || data.title || '').trim();
  const rawBody = String(raw.body || data.body || '').trim();
  if (!rawTitle && !rawBody) return null; // Reject blank notifications

  const rawType = String(data.type || '').trim();
  const isIpo = rawType === 'IPO_ALERT' || rawType === 'ALLOTMENT_ALERT' || data.category === 'ipo' || data.action === 'OPEN_IPO';
  const isProCorporate = rawType === 'DIVIDEND_ALERT' || rawType === 'RIGHT_SHARE_ALERT';
  const isGeneral = !isProCorporate && (data.category === 'general' || [
    'NEWS_ALERT', 'IPO_ALERT', 'NEPSE_MACRO', 'TRENDING_NEWS_ALERT',
    'BOOK_CLOSURE_ALERT',
    'MERGER_ALERT', 'SEBON_APPROVAL_ALERT', 'ALLOTMENT_ALERT',
    'MARKET_MILESTONE_ALERT', 'PORTFOLIO_NEWS_ALERT', 'EARNINGS_ALERT'
  ].includes(rawType));
  const category = isProCorporate ? 'pro' : (data.category || (isGeneral ? 'general' : 'pro'));
  const id = data.id || raw.id || `notif_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`;

  const rawSym = String(data.symbol || '').toUpperCase().trim();
  const cleanSymbol = (rawSym && rawSym !== 'NEPSE') ? rawSym : '';
  const articleUrl = String(data.url || data.link || raw.url || '').trim();
  const hasNewsUrl = /^https?:\/\//i.test(articleUrl);
  const isTradingSignal = ['BREAKOUT', 'STOP_LOSS', 'PROFIT', 'ENTRY', 'ACCUMULATION', 'BROKER', 'CORNERING'].some((k) => rawType.toUpperCase().includes(k));
  const resolvedAction = (hasNewsUrl && !isIpo && !isTradingSignal)
    ? 'OPEN_NEWS'
    : isProCorporate
      ? (cleanSymbol ? 'OPEN_STOCK' : 'OPEN_RADAR')
      : ((isIpo && (!data.action || data.action === 'OPEN_NEWS'))
        ? 'OPEN_IPO'
        : (data.action || (isIpo ? 'OPEN_IPO' : isGeneral ? 'OPEN_NEWS' : cleanSymbol ? 'OPEN_STOCK' : 'OPEN_RADAR')));

  const tsInfo = extractPayloadCreationTimestamp(raw);
  const createdAtIso = tsInfo.hasTimestamp ? tsInfo.createdAtIso : (data.created_at || data.triggeredAt || data.timestamp || new Date().toISOString());
  const createdAtMs = tsInfo.hasTimestamp ? tsInfo.createdAtMs : new Date(createdAtIso).getTime();

  const baseItem = {
    id,
    type: rawType || (isGeneral ? 'NEWS_ALERT' : 'SMART_INSTITUTIONAL_ENTRY'),
    category,
    tier: category,
    isPortfolioTracked: Boolean(data.isPortfolioTracked || raw.isPortfolioTracked),
    isHoldingHighlight: Boolean(data.isHoldingHighlight || raw.isHoldingHighlight),
    inAppOnly: Boolean(data.inAppOnly || raw.inAppOnly),
    pushStatusBar: data.pushStatusBar !== false && raw.pushStatusBar !== false,
    title: rawTitle || 'Dravyashree Notification',
    body: rawBody,
    symbol: cleanSymbol,
    ltp: Number(data.ltp || 0),
    buyZone: data.buyZone || {
      low: Number(data.entryLow || 0),
      high: Number(data.entryHigh || 0),
      statusText: data.entryLow ? `Buy Zone: ${data.entryLow} - ${data.entryHigh}` : ''
    },
    dominantBrokersText: data.dominantBrokersText || data.brokersText || '',
    concentrationPct: Number(data.concentrationPct || 0),
    target1: Number(data.target1 || 0),
    target2: Number(data.target2 || 0),
    stopLoss: Number(data.stopLoss || 0),
    action: resolvedAction,
    url: data.url || '',
    source: data.source || raw.source || '',
    created_at: createdAtIso,
    created_at_ms: createdAtMs,
    timestamp: createdAtIso,
    read: false
  };

  return applyHoldingAndCorporateActionEmphasis(baseItem);
};

const recentlyTriggeredAlerts = new Set();

export function clearStatusBarPopState() {
  recentlyTriggeredAlerts.clear();
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(STATUS_BAR_POPPED_LOG_KEY);
      localStorage.removeItem(LAST_OTHER_NEWS_POP_KEY);
    } catch (_) {}
  }
}

export function buildStatusBarDedupKeys(item) {
  if (!item) return [];
  const keys = [];
  const id = String(item.id || '').trim();
  const sym = String(item.symbol || '').toUpperCase().trim();
  const normTitle = normalizeHeadlineForDedup(item.title || '');
  const normBody = normalizeHeadlineForDedup(item.body || '');
  const actionKind = getCorporateActionKind(item);
  const dayKey = new Date(Number(item.created_at_ms) || Date.now()).toISOString().slice(0, 10);

  if (id) keys.push(`id_${id}`);
  if (normTitle || normBody) keys.push(`fp_${hashString(`${normTitle}_${normBody}`)}`);
  if (normTitle.length >= 10) keys.push(`hl_${sym || 'GEN'}_${hashString(normTitle)}`);
  if (actionKind && sym && sym !== 'NEPSE') keys.push(`corp_${actionKind}_${sym}_${dayKey}`);
  return keys;
}

function getStatusBarPoppedLog() {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STATUS_BAR_POPPED_LOG_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    const fresh = parsed.filter(e => e && e.k && e.ts && (now - e.ts <= PROCESSED_LOG_RETENTION_MS));
    if (fresh.length !== parsed.length) {
      localStorage.setItem(STATUS_BAR_POPPED_LOG_KEY, JSON.stringify(fresh));
    }
    return fresh;
  } catch (_) {
    return [];
  }
}

export function hasStatusBarAlreadyPopped(item) {
  const keys = buildStatusBarDedupKeys(item);
  if (keys.length === 0) return false;
  for (const k of keys) {
    if (recentlyTriggeredAlerts.has(k)) return true;
  }
  const log = getStatusBarPoppedLog();
  const seenSet = new Set(log.map(e => e.k));
  return keys.some(k => seenSet.has(k));
}

export function markStatusBarPopped(item, nowMs = Date.now()) {
  const keys = buildStatusBarDedupKeys(item);
  if (keys.length === 0) return;

  for (const k of keys) {
    recentlyTriggeredAlerts.add(k);
  }
  if (recentlyTriggeredAlerts.size > 400) {
    const arr = Array.from(recentlyTriggeredAlerts).slice(-250);
    recentlyTriggeredAlerts.clear();
    arr.forEach(a => recentlyTriggeredAlerts.add(a));
  }

  if (typeof localStorage !== 'undefined') {
    try {
      const log = getStatusBarPoppedLog();
      const existing = new Set(log.map(e => e.k));
      for (const k of keys) {
        if (!existing.has(k)) {
          log.unshift({ k, ts: nowMs });
          existing.add(k);
        }
      }
      localStorage.setItem(STATUS_BAR_POPPED_LOG_KEY, JSON.stringify(log.slice(0, MAX_PROCESSED_LOG_SIZE)));
    } catch (_) {}
  }
}

function isGeneralNewsScheduledWindowNpt(nowMs = Date.now()) {
  const nptMs = nowMs + (5 * 60 + 45) * 60 * 1000;
  const nptDate = new Date(nptMs);
  const nptMins = nptDate.getUTCHours() * 60 + nptDate.getUTCMinutes();
  // Daily scheduled windows: 10:30 AM - 10:45 AM NPT (630..645) and 8:00 PM - 8:15 PM NPT (1200..1215)
  return (nptMins >= 630 && nptMins < 645) || (nptMins >= 1200 && nptMins < 1215);
}

/**
 * Evaluates strict deduplication, immediate PRO/Dividend/Right-Share bypass (any time),
 * and daily 10:30 AM / 8:00 PM NPT schedule gate for General News & Corporate Actions.
 */
export function shouldPopStatusBarForNotification(normalized, options = {}) {
  if (!normalized) return { allow: false, immediate: false, reason: 'EMPTY_PAYLOAD' };
  const now = options.nowMs || Date.now();

  if (hasStatusBarAlreadyPopped(normalized)) {
    return { allow: false, immediate: false, reason: 'DUPLICATE_POP' };
  }

  const holdingsSet = getUserHoldingSymbolsSet();
  const cleanSym = String(normalized.symbol || '').toUpperCase().trim();
  const rawType = String(normalized.type || '').toUpperCase();
  const isProCorporate = rawType === 'DIVIDEND_ALERT' || rawType === 'RIGHT_SHARE_ALERT';
  const isProOrHolding = Boolean(
    isProCorporate ||
    normalized.isHoldingHighlight ||
    (cleanSym && holdingsSet.has(cleanSym)) ||
    normalized.category === 'pro' ||
    normalized.tier === 'pro' ||
    normalized.type === 'ADMIN_TEST_ALERT'
  );

  if (isProOrHolding) {
    return { allow: true, immediate: true, reason: 'IMMEDIATE_PRO_SIGNAL' };
  }

  // General News & Corporate Actions (nepse-general-news):
  // Pop ONLY during daily 10:30 AM NPT or 8:00 PM NPT windows (or explicit scheduledDigest payload).
  if (normalized.scheduledDigest || isGeneralNewsScheduledWindowNpt(now)) {
    return { allow: true, immediate: false, reason: 'SCHEDULED_GENERAL_NEWS_WINDOW' };
  }

  return {
    allow: false,
    immediate: false,
    reason: 'OUTSIDE_1030AM_8PM_GENERAL_NEWS_WINDOW'
  };
}

export function triggerNativeStatusBarNotification(normalized, options = {}) {
  if (!normalized || normalized.isUserHolding || normalized.inAppOnly || normalized.pushStatusBar === false || normalized.type === 'EARNINGS_ALERT') return false;
  const enhanced = applyHoldingAndCorporateActionEmphasis(normalized);
  const cleanTitle = String(enhanced.title || '').trim();
  const cleanBody = String(enhanced.body || '').trim();
  if (!cleanTitle || !cleanBody) return false;

  // Stale-notification & duplicate validation layer: inspect timestamp, enforce TTL, and reject duplicates
  const validation = validatePushNotificationPayload(enhanced, {
    ttlMs: NOTIFICATION_TTL_MS,
    skipDuplicateCheck: options.skipDuplicateCheck === true,
    nowMs: options.nowMs
  });
  if (!validation.valid) {
    console.warn(`[PushService] Suppressed status bar notification [${validation.reason}]:`, validation.error);
    return false;
  }

  // Enforce strict global dedup (never pop twice of any kind) + 1-hour other news interval + immediate corporate/PRO holding bypass
  const popDecision = shouldPopStatusBarForNotification(enhanced, { nowMs: options.nowMs });
  if (!popDecision.allow) {
    console.debug(`[PushService] Suppressed status bar notification [${popDecision.reason}]:`, enhanced.title);
    return false;
  }

  markStatusBarPopped(enhanced, options.nowMs || Date.now());
  markNotificationAsProcessed(validation.id, validation.fingerprint, {
    createdAt: validation.createdAtIso,
    symbol: validation.symbol,
    type: validation.type
  });

  const isPro = enhanced.category === 'pro' || enhanced.tier === 'pro' || enhanced.isHoldingHighlight;
  const channelId = isPro ? 'dravyashree-pro-signals' : 'nepse-general-news';

  // 1. Android Native Status Bar Bridge (Works on Android APK when foreground or minimized)
  if (typeof window !== 'undefined' && window.NepseNativeNotifier && typeof window.NepseNativeNotifier.postStatusBarNotification === 'function') {
    try {
      if (typeof window.NepseNativeNotifier.hasNotificationPermission === 'function' && !window.NepseNativeNotifier.hasNotificationPermission()) {
        if (typeof window.NepseNativeNotifier.requestNotificationPermission === 'function') {
          window.NepseNativeNotifier.requestNotificationPermission();
        }
      }

      window.NepseNativeNotifier.postStatusBarNotification(
        enhanced.title || '🔔 Dravyashree Alert',
        enhanced.body || '',
        channelId,
        enhanced.symbol || '',
        enhanced.type || '',
        enhanced.action || (enhanced.symbol ? 'OPEN_STOCK' : 'OPEN_NEWS'),
        enhanced.url || '',
        String(enhanced.created_at_ms || Date.now())
      );
      return true;
    } catch (e) {
      console.warn('[PushService] Android native notifier call notice:', e.message);
    }
  }

  // 2. Browser Native Notification fallback for desktop / PWA
  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
    try {
      const browserNotif = new Notification(enhanced.title || `🔔 Dravyashree Alert: ${enhanced.symbol}`, {
        body: enhanced.body,
        icon: '/favicon.ico',
        tag: `dravyashree_alert_${enhanced.id}`
      });
      browserNotif.onclick = () => {
        try { window.focus(); } catch (_) {}
        try { browserNotif.close(); } catch (_) {}
        try {
          window.dispatchEvent(new CustomEvent('dravyashree_notification_clicked', { detail: enhanced }));
        } catch (_) {}
      };
      return true;
    } catch (_) {}
  }
  return false;
}

const getApiBase = () => {
  if (typeof window !== 'undefined') {
    // If native Capacitor platform (Android APK), WebView is served at localhost, but backend is remote!
    const isNative = typeof Capacitor !== 'undefined' && typeof Capacitor.isNativePlatform === 'function' && Capacitor.isNativePlatform();
    if (!isNative && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
      return ''; // Vite proxy forwards /api to backend in desktop browser dev mode
    }
  }
  return import.meta.env.VITE_PROXY_URL || 'https://drabyashree-nepse-hub.onrender.com';
};

let lastSyncedTimestamp = 0;

/**
 * Standalone synchronization function: POSTs the FCM token and user's tracked
 * portfolio & watchlist symbols to the backend with automatic exponential backoff retry.
 * Re-called on launch, resume, online restoration, and refresh.
 */
export async function syncDevicePushToken(tokenParam = null, force = false, maxRetries = 3) {
  try {
    const now = Date.now();
    if (!force && (now - lastSyncedTimestamp < 3000)) {
      return true; // Throttle redundant rapid invocations
    }

    const token = tokenParam || (typeof localStorage !== 'undefined' ? localStorage.getItem(PUSH_REGISTERED_KEY) : null);
    if (!token) return false;

    let portfolioSymbols = [];
    try {
      const { symbols: canonicalSyms } = readCanonicalPortfolioSymbolsSync();
      portfolioSymbols = Array.from(canonicalSyms);
      const rawWl = localStorage.getItem('nepse_user_watchlist') || '[]';
      const wl = JSON.parse(rawWl);
      if (Array.isArray(wl)) {
        wl.forEach(w => {
          const s = typeof w === 'string' ? w : (w.symbol || w.scrip);
          if (s) portfolioSymbols.push(String(s).toUpperCase().trim());
        });
      }
      portfolioSymbols = Array.from(new Set(portfolioSymbols));
    } catch (_) {}

    const platform = typeof Capacitor !== 'undefined' && typeof Capacitor.getPlatform === 'function' 
      ? Capacitor.getPlatform() 
      : 'android';

    const apiBase = getApiBase();
    let attempt = 0;
    let delay = 1500;

    while (attempt <= maxRetries) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 75000);

        const res = await fetch(`${apiBase}/api/smart-alerts/register-token`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json, text/plain, */*',
            'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 6a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 DravyashreeApp/1.0.6'
          },
          body: JSON.stringify({
            token,
            platform,
            appVersion: '1.0.6',
            portfolioSymbols
          }),
          signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (res.ok) {
          lastSyncedTimestamp = Date.now();
          console.log('[PushService] ✅ Device push token & tracked symbols successfully registered with Dravyashree backend.');
          return true;
        } else if (res.status >= 500 && attempt < maxRetries) {
          attempt++;
          console.log(`[PushService] Render cold-start/error HTTP ${res.status}. Retrying in ${delay}ms... (attempt ${attempt}/${maxRetries})`);
          await new Promise(r => setTimeout(r, delay));
          delay *= 2;
          continue;
        } else {
          break;
        }
      } catch (err) {
        if (attempt < maxRetries && err.name !== 'AbortError') {
          attempt++;
          console.log(`[PushService] Transient error syncing token (${err.message}). Retrying in ${delay}ms...`);
          await new Promise(r => setTimeout(r, delay));
          delay *= 2;
        } else {
          throw err;
        }
      }
    }
  } catch (syncErr) {
    console.warn('[PushService] Error saving token to backend:', syncErr.message);
  }
  return false;
}

// Lifecycle listeners: automatically syncs token on visibility change, focus, online, and app resume
if (typeof window !== 'undefined') {
  window.addEventListener('focus', () => {
    syncDevicePushToken().catch(() => {});
  });
  window.addEventListener('online', () => {
    console.log('[PushService] Network restored (online event). Re-registering push token...');
    syncDevicePushToken(null, true).catch(() => {});
  });
  // Defensive guardrail: Ensure beforeunload, pagehide, and appStateChange (isActive: false) never unregister the FCM token
  window.addEventListener('beforeunload', () => {
    // Preserve push token; NEVER delete on page unload or app dismissal from Android Recents
  });
  window.addEventListener('pagehide', () => {
    // Preserve push token; NEVER delete on pagehide
  });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        syncDevicePushToken().catch(() => {});
      }
    });
  }
  try {
    import('@capacitor/app').then(({ App: CapApp }) => {
      CapApp.addListener('appStateChange', ({ isActive }) => {
        if (!isActive) {
          // App backgrounded or dismissed from Android Recents tray. Token MUST remain persistent.
          return;
        }
        console.log('[PushService] App resumed (appStateChange). Syncing push token...');
        syncDevicePushToken(null, true).catch(() => {});
      });
    }).catch(() => {});
  } catch (_) {}
}

/**
 * Initialize Push Notifications on Mobile (Android) and Web
 */
export async function initPushNotifications() {
  if (typeof window === 'undefined') return;

  const isNative = Capacitor.isNativePlatform();

  if (isNative) {
    try {
      // 1. Request Push Permissions on Android / iOS
      let permStatus = await PushNotifications.checkPermissions();
      if (permStatus.receive === 'prompt' || permStatus.receive === 'prompt-with-rationale') {
        permStatus = await PushNotifications.requestPermissions();
      }

      if (permStatus.receive !== 'granted') {
        console.warn('[PushService] Push notification permission not granted:', permStatus.receive);
        return;
      }

      // 2. Register with Apple / Google APNs / FCM
      await PushNotifications.register();

      // Proactively sync existing cached token immediately on launch (rebuilds Render list if backend restarted)
      const existingToken = localStorage.getItem(PUSH_REGISTERED_KEY);
      if (existingToken) {
        syncDevicePushToken(existingToken).catch(() => {});
      }

      // Create high-importance Android Notification Channels (PRO vs General)
      try {
        // High-priority Heads-up Channel for Pro Signals (Breakout, Accumulation, Exits)
        await PushNotifications.createChannel({
          id: 'dravyashree-pro-signals',
          name: 'Dravyashree PRO Signals',
          description: 'Institutional Accumulation, Breakouts, Stop-Loss & Profit-Booking Alerts',
          importance: 5,
          visibility: 1,
          vibration: true
        });

        // Medium-high Channel for General NEPSE News & IPO Pipeline
        await PushNotifications.createChannel({
          id: 'nepse-general-news',
          name: 'NEPSE News & IPO Pipeline',
          description: 'Corporate Announcements, IPO Deadlines & Allotment Results',
          importance: 4,
          visibility: 1,
          vibration: true
        });

        // Legacy fallback channel
        await PushNotifications.createChannel({
          id: 'smart-alerts',
          name: 'Dravyashree Smart Alerts',
          description: 'Institutional & Market Alerts',
          importance: 5,
          visibility: 1,
          vibration: true
        });
      } catch (chErr) {
        console.warn('[PushService] Channel creation notice:', chErr);
      }

      // 3. Listen for token registration & token refresh
      PushNotifications.addListener('registration', async (tokenObj) => {
        const token = tokenObj?.value;
        if (!token) return;
        console.log('[PushService] Received native device push token:', token);
        localStorage.setItem(PUSH_REGISTERED_KEY, token);
        await syncDevicePushToken(token);
      });

      // 4. Registration errors
      PushNotifications.addListener('registrationError', (error) => {
        console.error('[PushService] Native push registration error:', error);
      });

      // 5. Notification received while app is OPEN or MINIMIZED
      PushNotifications.addListener('pushNotificationReceived', (notification) => {
        console.log('[PushService] Push notification received from FCM:', notification);

        // Core Validation: Verify explicit created_at timestamp, 30m TTL, and deduplicate
        const validation = validatePushNotificationPayload(notification, { ttlMs: NOTIFICATION_TTL_MS });
        if (!validation.valid) {
          console.warn(`[PushService] 🛑 Stale/Duplicate push notification discarded [${validation.reason}]:`, validation.error);
          return;
        }

        // Record in persistent deduplication history log immediately
        markNotificationAsProcessed(validation.id, validation.fingerprint, {
          createdAt: validation.createdAtIso,
          symbol: validation.symbol,
          type: validation.type
        });

        const normalized = normalizeNotificationItem({
          ...notification,
          created_at: validation.createdAtIso,
          created_at_ms: validation.createdAtMs,
          timestamp: validation.createdAtIso
        });
        if (!normalized) return;

        saveNotificationToCache(normalized);
        const popped = triggerNativeStatusBarNotification(normalized, { skipDuplicateCheck: true });
        if (popped) {
          playBreakoutChime();
          triggerBreakoutVibration();
        }

        // Dispatch legacy smart alert event if symbol is present
        if (normalized.symbol) {
          window.dispatchEvent(new CustomEvent('dravyashree_smart_alert_received', { detail: normalized }));
        }
      });

      // 6. User TAPPED on Lockscreen / Status Bar Notification!
      PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
        console.log('[PushService] User tapped lockscreen notification:', action);
        const notification = action?.notification || {};
        const rawData = notification.data || notification || {};
        let normalized = normalizeNotificationItem(notification);

        // Fallback for FCM payloads where notification title/body might be detached from data payload
        if (!normalized) {
          const fallbackTitle = notification.title || rawData.title || (rawData.symbol ? `Alert: ${rawData.symbol}` : 'Market Alert');
          const fallbackBody = notification.body || rawData.body || 'Tap to view market details';
          const fallbackSymbol = rawData.symbol || '';
          const fallbackAction = rawData.action || (fallbackSymbol ? 'OPEN_STOCK' : 'OPEN_NEWS');
          const fallbackCategory = rawData.category || (fallbackSymbol ? 'pro' : 'general');
          const fallbackType = rawData.type || (fallbackSymbol ? 'SMART_INSTITUTIONAL_ENTRY' : 'NEWS_ALERT');

          normalized = {
            id: rawData.id || notification.id || `notif_${Date.now()}`,
            title: fallbackTitle,
            body: fallbackBody,
            symbol: fallbackSymbol,
            action: fallbackAction,
            category: fallbackCategory,
            type: fallbackType,
            url: rawData.url || '',
            source: rawData.source || 'Financial News',
            ltp: Number(rawData.ltp || 0),
            created_at: rawData.created_at || new Date().toISOString(),
            read: true
          };
        }

        if (normalized?.id) {
          markNotificationAsRead(normalized.id);
        }

        // Dispatch unified notification clicked event (App.jsx central router handles modal & tab routing)
        window.dispatchEvent(new CustomEvent('dravyashree_notification_clicked', { detail: normalized }));
      });

    } catch (err) {
      console.warn('[PushService] Native push notifications initialization warning:', err.message);
    }
  }

  // ── Resilient Real-Time EventSource SSE Fallback (Active on both Native APK & Web/PWA) ──
  // Guarantees zero-latency push delivery while app is open or minimized, even if FCM credentials are unconfigured
  initWebPushFallback();
}

/**
 * Web SSE Fallback for instant push delivery in browser / PWA
 */
function initWebPushFallback() {
  if (typeof window === 'undefined' || !window.EventSource) return;

  try {
    const apiBase = getApiBase();
    const eventSource = new EventSource(`${apiBase}/api/smart-alerts/events`);

    eventSource.onmessage = (event) => {
      try {
        const alertItem = JSON.parse(event.data);
        if (!alertItem) return;

        console.log('[PushService] Live SSE Smart Alert received:', alertItem);

        // Core Validation: Verify explicit created_at timestamp, 30m TTL, and deduplicate
        const validation = validatePushNotificationPayload(alertItem, { ttlMs: NOTIFICATION_TTL_MS });
        if (!validation.valid) {
          console.debug(`[PushService] 🛑 Stale/Duplicate SSE alert discarded [${validation.reason}]:`, validation.error);
          return;
        }

        markNotificationAsProcessed(validation.id, validation.fingerprint, {
          createdAt: validation.createdAtIso,
          symbol: validation.symbol,
          type: validation.type
        });

        const normalized = normalizeNotificationItem({
          ...alertItem,
          created_at: validation.createdAtIso,
          created_at_ms: validation.createdAtMs,
          timestamp: validation.createdAtIso
        });
        if (!normalized) return;

        saveNotificationToCache(normalized);
        const popped = triggerNativeStatusBarNotification(normalized, { skipDuplicateCheck: true });
        if (popped) {
          playBreakoutChime();
          triggerBreakoutVibration();
        }

        if (normalized.symbol) {
          window.dispatchEvent(new CustomEvent('dravyashree_smart_alert_received', { detail: normalized }));
        }
      } catch (e) {
        console.warn('[PushService] Error parsing alert SSE event:', e);
      }
    };

    let sseErrorCount = 0;
    eventSource.onerror = () => {
      sseErrorCount++;
      if (sseErrorCount >= 3) {
        try {
          eventSource.close();
        } catch (_) {}
        console.debug('[PushService] Web SSE fallback offline or unavailable, closed reconnect loop.');
      }
    };
  } catch (err) {
    console.debug('[PushService] Web SSE fallback notice:', err.message);
  }
}

/**
 * Unified Notification Feed Fetcher (Server + Local Cache)
 */
export async function fetchNotificationsFeed(category = 'all', limit = 50) {
  const localList = getCachedNotifications(category);
  try {
    const apiBase = getApiBase();
    const res = await fetch(`${apiBase}/api/notifications?category=${category}&limit=${limit}`);
    if (res.ok) {
      const json = await res.json();
      const serverItems = Array.isArray(json.data) ? json.data.map(normalizeNotificationItem).filter(Boolean) : [];
      
      // Merge unique by ID
      const map = new Map();
      serverItems.forEach(item => map.set(item.id, item));
      localList.forEach(item => {
        if (!map.has(item.id)) {
          map.set(item.id, item);
        } else {
          // keep read state if read locally
          const s = map.get(item.id);
          if (item.read) s.read = true;
        }
      });

      const now = Date.now();
      const freshMerged = Array.from(map.values())
        .filter(item => {
          if (!item.timestamp) return false;
          const t = new Date(item.timestamp).getTime();
          return !isNaN(t) && (now - t <= MAX_NOTIFICATION_AGE_MS);
        })
        .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
      localStorage.setItem(NOTIFICATIONS_CACHE_KEY, JSON.stringify(freshMerged.slice(0, 100)));
      return freshMerged.slice(0, limit);
    }
  } catch (err) {
    console.warn('[PushService] Network fetch failed, falling back to cached notifications:', err.message);
  }
  return localList.slice(0, limit);
}

/**
 * Fetch currently active smart alerts for today
 */
export async function fetchActiveSmartAlerts() {
  try {
    const apiBase = getApiBase();
    const res = await fetch(`${apiBase}/api/smart-alerts/active`);
    if (res.ok) {
      const json = await res.json();
      return json.data || [];
    }
  } catch (err) {
    console.warn('[PushService] Error fetching active smart alerts:', err.message);
  }
  return [];
}

/**
 * Fetch historical smart alerts
 */
export async function fetchSmartAlertHistory(limit = 30) {
  try {
    const apiBase = getApiBase();
    const res = await fetch(`${apiBase}/api/smart-alerts/history?limit=${limit}`);
    if (res.ok) {
      const json = await res.json();
      return json.data || [];
    }
  } catch (err) {
    console.warn('[PushService] Error fetching smart alert history:', err.message);
  }
  return [];
}

/**
 * Test Trigger an alert (for testing and demo)
 */
export async function triggerTestAlert(symbol = 'GHL', ltp = 269.50) {
  try {
    const apiBase = getApiBase();
    const res = await fetch(`${apiBase}/api/smart-alerts/test-trigger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol, ltp })
    });
    if (res.ok) {
      const json = await res.json();
      const alert = json.result?.alert;
      if (alert) {
        const normalized = normalizeNotificationItem({
          ...alert,
          created_at: new Date().toISOString(),
          created_at_ms: Date.now()
        });
        saveNotificationToCache(normalized);
        triggerNativeStatusBarNotification(normalized);
        window.dispatchEvent(new CustomEvent('dravyashree_smart_alert_received', { detail: normalized }));
      }
      return json;
    }
  } catch (err) {
    console.warn('[PushService] Error triggering test alert:', err.message);
  }
  return null;
}

/**
 * Admin-protected test notification dispatch for hardware & notification tray diagnostics.
 * Differentiates whether the failure is server-side (Render API/auth/dispatch)
 * or client-side (Android status bar/permission/OEM battery kill).
 */
export async function sendAdminTestNotification({ title, body, symbol, category, adminKey = '' } = {}) {
  const result = {
    server: { success: false, error: null, alertId: null, status: null },
    phoneNative: { success: false, error: null, method: null }
  };

  // 1. Trigger Server Dispatch
  try {
    const apiBase = getApiBase();
    const resolvedAdminKey = (adminKey && String(adminKey).trim()) || (import.meta?.env?.VITE_ADMIN_API_KEY || '');

    const res = await fetch(`${apiBase}/api/notifications/test-dispatch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(resolvedAdminKey ? { 'x-admin-key': resolvedAdminKey, 'Authorization': `Bearer ${resolvedAdminKey}` } : {})
      },
      body: JSON.stringify({
        title: title || '🧪 [DIAGNOSTIC TEST] Dravyashree Alert',
        body: body || 'Real-time alert delivery verified across system status bar.',
        symbol: symbol || 'NABIL',
        category: category || 'pro'
      })
    });

    result.server.status = res.status;
    const json = await res.json().catch(() => ({}));
    if (res.ok && json.success) {
      result.server.success = true;
      result.server.alertId = json.alert?.id;
    } else {
      result.server.error = json.error || `HTTP ${res.status}`;
    }
  } catch (err) {
    result.server.error = err.message;
  }

  // 2. Trigger Phone Native Status Bar (Direct Device Bridge)
  try {
    if (typeof window !== 'undefined' && window.NepseNativeNotifier?.postStatusBarNotification) {
      window.NepseNativeNotifier.postStatusBarNotification(
        title || '🧪 [DIAGNOSTIC TEST] Dravyashree Alert',
        body || 'Real-time alert delivery verified across system status bar.',
        'dravyashree-pro-signals',
        symbol || 'NABIL',
        'ADMIN_TEST_ALERT',
        'OPEN_STOCK'
      );
      result.phoneNative.success = true;
      result.phoneNative.method = 'NepseNativeNotifier (Android Bridge)';
    } else if (Capacitor.isNativePlatform()) {
      result.phoneNative.error = 'Native bridge unavailable';
    } else {
      result.phoneNative.method = 'Browser web environment (Native status bar N/A)';
      // Play audio chime and vibration in web browser for test feedback
      playBreakoutChime();
      triggerBreakoutVibration();
    }
  } catch (err) {
    result.phoneNative.error = err.message;
  }

  return result;
}
