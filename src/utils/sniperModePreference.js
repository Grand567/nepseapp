/**
 * src/utils/sniperModePreference.js
 *
 * Pure client-side preference and canonical ID lists for the unified
 * "7-10D Sniper Mode" across Dashboard, ServicesHub, and StockDetailModal.
 */

export const SNIPER_MODE_STORAGE_KEY = 'nepse_sniper_focus_mode';
export const SNIPER_MODE_EVENT = 'dravyashree_sniper_mode_changed';

export const SNIPER_KIT_SERVICE_IDS = Object.freeze([
  'swing-trade-selector',
  'breakout-stocks',
  'broker-smart-flow',
  'stealth-accumulation-tracker',
  'promoter-shares',
]);

export const SNIPER_STOCK_TAB_IDS = Object.freeze([
  'overview',
  'broker_dominance',
  'technicals',
  'market_depth',
]);

/**
 * Safely reads whether 7-10D Sniper Focus Mode is enabled in localStorage.
 * Defaults to false on clean boot / SSR.
 */
export function getSniperFocusMode() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(SNIPER_MODE_STORAGE_KEY) === 'true';
  } catch (_) {
    return false;
  }
}

/**
 * Persists 7-10D Sniper Focus Mode and broadcasts synchronization event across tabs/components.
 */
export function setSniperFocusMode(enabled) {
  const next = Boolean(enabled);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SNIPER_MODE_STORAGE_KEY, next ? 'true' : 'false');
    }
  } catch (_) {}
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(SNIPER_MODE_EVENT, { detail: { enabled: next } }));
    }
  } catch (_) {}
  return next;
}
