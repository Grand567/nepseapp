// src/utils/portfolioTrackingApi.js
// Shared client helpers for Portfolio & My Holdings Telegram Exit Guard tracking.

/**
 * Resolves authorization headers for /api/portfolio/* routes.
 * Priority: custom secret key -> signed HMAC sync session token -> Firebase ID token.
 */
export async function buildPortfolioAuthHeaders({ getCurrentAuthToken, ensureSyncSessionToken } = {}) {
  const headers = {};
  try {
    const customKey =
      (typeof localStorage !== 'undefined' && (
        localStorage.getItem('nepse_portfolio_key') ||
        localStorage.getItem('portfolio_api_key')
      )) ||
      (typeof import.meta !== 'undefined' ? import.meta?.env?.VITE_PORTFOLIO_AUTH_KEY : '') ||
      '';

    if (customKey) {
      headers['x-portfolio-key'] = customKey;
      headers['Authorization'] = `Bearer ${customKey}`;
      return headers;
    }

    if (typeof ensureSyncSessionToken === 'function') {
      const syncToken = await ensureSyncSessionToken().catch(() => null);
      if (syncToken) {
        headers['Authorization'] = `Bearer ${syncToken}`;
        return headers;
      }
    }

    if (typeof getCurrentAuthToken === 'function') {
      const authToken = await getCurrentAuthToken().catch(() => null);
      if (authToken) {
        headers['Authorization'] = `Bearer ${authToken}`;
        return headers;
      }
    }
  } catch (_) {}
  return headers;
}

function buildHoldingLevelsPayload(holding) {
  const sym = String(holding?.symbol || holding?.scrip || '').toUpperCase().trim();
  const buy = Number(holding?.wacc || holding?.effectiveWacc || holding?.buyPrice || holding?.currentPrice || holding?.ltp || 0);
  const ltp = Number(holding?.currentPrice || holding?.ltp || buy || 0);
  const base = buy > 0 ? buy : ltp;
  const sl = Math.round(base * 0.95 * 10) / 10;
  const t1 = Math.round(base * 1.08 * 10) / 10;
  const t2 = Math.round(base * 1.145 * 10) / 10;
  return {
    symbol: sym,
    buyPrice: buy,
    currentPrice: ltp,
    kitta: Number(holding?.units || holding?.kitta || 100),
    stopLoss: sl,
    target1: t1,
    target2: t2,
  };
}

async function safeReadJson(res) {
  try {
    return await res.json();
  } catch (_) {
    return null;
  }
}

export async function fetchTrackedHoldings({ proxyBase = '', authHeaders = {} } = {}) {
  try {
    const res = await fetch(`${proxyBase}/api/portfolio/tracked-holdings`, {
      headers: authHeaders,
    });
    const json = await safeReadJson(res);
    if (!res.ok) {
      return {
        ok: false,
        authError: res.status === 401 || res.status === 403,
        symbols: new Set(),
        trackedMap: {},
        error: json?.error || `HTTP ${res.status}`,
      };
    }
    if (json?.success && Array.isArray(json.data)) {
      const symbols = new Set();
      const trackedMap = {};
      for (const h of json.data) {
        const s = String(h?.symbol || '').toUpperCase().trim();
        if (s) {
          symbols.add(s);
          trackedMap[s] = h;
        }
      }
      return { ok: true, authError: false, symbols, trackedMap };
    }
    return { ok: false, authError: false, symbols: new Set(), trackedMap: {}, error: json?.error || 'Failed to load tracked holdings' };
  } catch (err) {
    return { ok: false, authError: false, symbols: new Set(), trackedMap: {}, error: err?.message || 'Network error' };
  }
}

export async function toggleHoldingTelegramTracking({
  holding,
  isCurrentlyTracked,
  proxyBase = '',
  authHeaders = {},
} = {}) {
  const payload = buildHoldingLevelsPayload(holding);
  const sym = payload.symbol;
  if (!sym) {
    return { ok: false, tracked: isCurrentlyTracked, authError: false, message: 'Invalid stock symbol.' };
  }
  if (!isCurrentlyTracked && !(payload.buyPrice > 0 || payload.currentPrice > 0)) {
    return { ok: false, tracked: false, authError: false, message: `Missing WACC or market price for ${sym}; cannot arm Stop-Loss.` };
  }

  const endpoint = isCurrentlyTracked ? '/api/portfolio/untrack-holding' : '/api/portfolio/track-holding';
  const body = isCurrentlyTracked ? { symbol: sym } : payload;

  try {
    const res = await fetch(`${proxyBase}${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify(body),
    });
    const data = await safeReadJson(res);

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        tracked: isCurrentlyTracked,
        authError: true,
        message: 'Sign in with Cloud Sync or click 🔑 Key to connect Telegram Exit Guard.',
      };
    }
    if (res.status === 503) {
      return {
        ok: false,
        tracked: isCurrentlyTracked,
        authError: false,
        message: 'Server is warming up. Please retry in a few seconds.',
      };
    }
    if (!res.ok || !data?.success) {
      return {
        ok: false,
        tracked: isCurrentlyTracked,
        authError: false,
        message: data?.error || data?.message || `Failed to update Telegram alert for ${sym} (HTTP ${res.status}).`,
      };
    }

    if (isCurrentlyTracked) {
      return {
        ok: true,
        tracked: false,
        telegramSent: Boolean(data.telegramSent),
        telegramError: data.telegramError || null,
        message: data.telegramSent
          ? `🗑️ Disarmed Telegram alert for ${sym} (confirmed on Telegram).`
          : `🗑️ Disarmed Exit Guard for ${sym} in app.`,
      };
    }

    const armedSl = data?.item?.stopLoss ?? payload.stopLoss;
    const tgSent = data.telegramSent !== false;
    return {
      ok: true,
      tracked: true,
      telegramSent: tgSent,
      telegramError: data.telegramError || null,
      item: data.item || null,
      message: tgSent
        ? `✅ Telegram Exit Guard armed for ${sym} (SL: Rs. ${armedSl}) — sent to your bot!`
        : `⚠️ Exit Guard saved for ${sym} (SL: Rs. ${armedSl}), but Telegram bot failed: ${data.telegramError || 'check bot config'}.`,
    };
  } catch (err) {
    return {
      ok: false,
      tracked: isCurrentlyTracked,
      authError: false,
      message: `Could not reach server for ${sym}: ${err?.message || 'Network error'}.`,
    };
  }
}

export async function syncAllHoldingsToTelegram({
  holdings = [],
  proxyBase = '',
  authHeaders = {},
} = {}) {
  const syncPayload = (holdings || []).map(buildHoldingLevelsPayload).filter((p) => p.symbol && p.buyPrice > 0);
  if (syncPayload.length === 0) {
    return { ok: false, count: 0, authError: false, message: 'No holdings with valid prices found to sync.' };
  }

  try {
    const res = await fetch(`${proxyBase}/api/portfolio/sync-holdings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({ holdings: syncPayload }),
    });
    const data = await safeReadJson(res);

    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        count: 0,
        authError: true,
        message: 'Sign in with Cloud Sync or click 🔑 Key to sync holdings to Telegram.',
      };
    }
    if (!res.ok || !data?.success) {
      return {
        ok: false,
        count: 0,
        authError: false,
        message: data?.error || `Failed to sync holdings (HTTP ${res.status}).`,
      };
    }

    const tgSent = data.telegramSent !== false;
    return {
      ok: true,
      count: syncPayload.length,
      symbols: new Set(syncPayload.map((s) => s.symbol)),
      telegramSent: tgSent,
      telegramError: data.telegramError || null,
      message: tgSent
        ? `✅ Synced ${syncPayload.length} holdings to Telegram bot!`
        : `⚠️ Saved ${syncPayload.length} holdings in app, but Telegram bot failed: ${data.telegramError || 'check bot config'}.`,
    };
  } catch (err) {
    return {
      ok: false,
      count: 0,
      authError: false,
      message: `Could not sync to Telegram: ${err?.message || 'Network error'}.`,
    };
  }
}
