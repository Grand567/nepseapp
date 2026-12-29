/**
 * Drabyashree NEPSE — User Smart Signal Alerts Store & Background Dispatcher
 * ───────────────────────────────────────────────────────────────────────────
 * Persists user-created smart alert rules (Price, RSI, Near Support, Broker Dominance)
 * in gitignored `proxy/data/user_smart_alerts.json` + optional Cloudflare R2 backup
 * (`system/user_smart_alerts.json`) so rules survive Render restarts/redeploys.
 *
 * Hydrates raw live ticks from `today_static_analytics.json` (and optional broker summary map)
 * so ALL 4 trigger types — Price, Wilder RSI(14), Near Support, and Broker Dominance Flip —
 * evaluate reliably during background live NEPSE scans (11:00 AM – 3:00 PM NPT),
 * and dispatches alerts via Telegram (@Drabyashreebot) and Android FCM Push.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { evaluateSmartAlertRule } from '../../src/utils/portfolioAnalyticsEngine.js';
import { uploadSystemJsonToR2, downloadSystemJsonFromR2 } from './cloudFloorsheetVault.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const R2_ALERTS_KEY = 'system/user_smart_alerts.json';

const ALLOWED_DIRS = new Set([
  'above',
  'below',
  'rsi_below',
  'rsi_above',
  'broker_buyer_control',
  'near_support',
]);

function resolveAlertsFilePath(customPath = null) {
  if (customPath) return customPath;
  const dataDir =
    process.env.NEPSE_DATA_DIR && fs.existsSync(process.env.NEPSE_DATA_DIR)
      ? process.env.NEPSE_DATA_DIR
      : path.resolve(__dirname, '..', 'data');
  if (!fs.existsSync(dataDir)) {
    try { fs.mkdirSync(dataDir, { recursive: true }); } catch (_) {}
  }
  return path.join(dataDir, 'user_smart_alerts.json');
}

function readAlertsDisk(filePath) {
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function writeAlertsDisk(filePath, list) {
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(list, null, 2), 'utf8');
    return true;
  } catch (_) {
    return false;
  }
}

function syncAlertsToR2Async(list, customPath) {
  if (customPath) return; // Never pollute production R2 during isolated unit tests
  if (process.env.NODE_ENV === 'test' || process.env.SUPPRESS_TEST_ALERTS === 'true') return;
  try {
    uploadSystemJsonToR2(R2_ALERTS_KEY, {
      updatedAt: new Date().toISOString(),
      alerts: list,
    }).catch(() => {});
  } catch (_) {}
}

/**
 * Hydrates local alert rules from Cloudflare R2 backup on server startup
 * so user alerts survive ephemeral Render Free disk resets.
 */
export async function hydrateUserSmartAlertsFromR2(options = {}) {
  const filePath = resolveAlertsFilePath(options.filePath);
  try {
    const res = await downloadSystemJsonFromR2(R2_ALERTS_KEY);
    if (!res?.success || !res?.data) return { hydrated: false, count: readAlertsDisk(filePath).length };
    const remoteList = Array.isArray(res.data) ? res.data : (Array.isArray(res.data.alerts) ? res.data.alerts : []);
    if (remoteList.length === 0) return { hydrated: false, count: readAlertsDisk(filePath).length };

    const localList = readAlertsDisk(filePath);
    const byId = new Map();
    for (const r of remoteList) {
      const clean = sanitizeAlertRuleInput(r);
      if (clean) byId.set(String(clean.id), clean);
    }
    for (const l of localList) {
      const clean = sanitizeAlertRuleInput(l);
      if (clean) byId.set(String(clean.id), clean);
    }
    const merged = Array.from(byId.values()).slice(0, 150);
    writeAlertsDisk(filePath, merged);
    console.log(`[UserSmartAlerts] Hydrated ${merged.length} alert rule(s) from R2 vault.`);
    return { hydrated: true, count: merged.length };
  } catch (_) {
    return { hydrated: false, count: readAlertsDisk(filePath).length };
  }
}

/**
 * Enriches raw live market ticks with canonical static analytics (`rsi`, `ema20`, `sma50`,
 * `operatorCostFloor`, `nearestSupport`, `low52w`, `bcr3BuyPct`, `scr3SellPct`) and optional
 * live broker summary map so all 4 smart alert types work reliably in background workers.
 */
export function hydrateStocksForAlerts(stocks = [], { staticAnalytics = null, brokerMap = null } = {}) {
  const scrips = staticAnalytics?.scrips && typeof staticAnalytics.scrips === 'object'
    ? staticAnalytics.scrips
    : null;
  if ((!scrips && !brokerMap) || !Array.isArray(stocks) || stocks.length === 0) {
    return Array.isArray(stocks) ? stocks : [];
  }

  return stocks.map((stock) => {
    const sym = String(stock?.symbol || stock?.scrip || '').toUpperCase().trim();
    if (!sym) return stock;
    const scrip = scrips?.[sym] || null;
    const bLive = brokerMap && typeof brokerMap === 'object' ? brokerMap[sym] : null;
    const osc = scrip?.short_term_static?.daily_oscillators || null;
    const sm = scrip?.short_term_static?.smart_money_5d_flow || null;
    const piv = scrip?.short_term_static?.pivot_points?.classic || null;

    const rsiVal = stock.rsi ?? stock.rsi14 ?? stock.rsi_14 ?? osc?.rsi_14 ?? null;
    const ema20Val = stock.ema20 ?? stock.ema_20 ?? osc?.ema_20 ?? null;
    const sma50Val = stock.sma50 ?? stock.sma_50 ?? stock.ema50 ?? osc?.sma_50 ?? null;
    const operatorFloorVal = stock.operatorCostFloor ?? stock.operator_cost_floor ?? sm?.operator_cost_floor ?? null;
    const nearestSupportVal = stock.nearestSupport ?? stock.nearest_support ?? piv?.s1 ?? sm?.volume_profile_5d?.val_price ?? null;
    const bcr3BuyVal = stock.bcr3BuyPct ?? bLive?.bcr3BuyPct ?? sm?.bcr3_buy_pct ?? null;
    const scr3SellVal = stock.scr3SellPct ?? stock.bcr3SellPct ?? bLive?.scr3SellPct ?? bLive?.bcr3SellPct ?? sm?.scr3_sell_pct ?? null;

    return {
      ...stock,
      sector: stock.sector || scrip?.sector || 'NEPSE Equity',
      rsi: rsiVal != null ? Number(rsiVal) : null,
      ema20: ema20Val != null ? Number(ema20Val) : null,
      sma50: sma50Val != null ? Number(sma50Val) : null,
      operatorCostFloor: operatorFloorVal != null ? Number(operatorFloorVal) : null,
      nearestSupport: nearestSupportVal != null ? Number(nearestSupportVal) : null,
      bcr3BuyPct: bcr3BuyVal != null ? Number(bcr3BuyVal) : null,
      scr3SellPct: scr3SellVal != null ? Number(scr3SellVal) : null,
    };
  });
}

export function sanitizeAlertRuleInput(input = {}) {
  const symbol = String(input.symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  const dir = String(input.dir || 'above').trim();
  if (!symbol || !ALLOWED_DIRS.has(dir)) return null;

  const rawLevel = Number(input.level);
  let level = Number.isFinite(rawLevel) && rawLevel > 0 ? rawLevel : null;
  if (level === null) {
    if (dir === 'broker_buyer_control') level = 8;
    else if (dir === 'near_support') level = 3.5;
    else return null;
  }

  const chatId = input.chatId ? String(input.chatId).replace(/[^0-9-]/g, '').slice(0, 24) : null;
  return {
    id: String(input.id || `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
    symbol,
    dir,
    level: Number(level.toFixed(2)),
    notifyTelegram: input.notifyTelegram !== false,
    notifyPush: input.notifyPush !== false,
    chatId,
    enabled: input.enabled !== false,
    createdAt: input.createdAt || new Date().toISOString(),
    lastTriggeredAt: input.lastTriggeredAt || null,
    triggerCount: Number(input.triggerCount || 0),
  };
}

export function listUserSmartAlerts(options = {}) {
  const filePath = resolveAlertsFilePath(options.filePath);
  return readAlertsDisk(filePath);
}

export function upsertUserSmartAlert(input = {}, options = {}) {
  const clean = sanitizeAlertRuleInput(input);
  if (!clean) {
    return { ok: false, error: 'Invalid alert symbol, trigger condition, or numeric threshold.' };
  }
  const filePath = resolveAlertsFilePath(options.filePath);
  const alerts = readAlertsDisk(filePath);
  const idx = alerts.findIndex((a) => String(a.id) === String(clean.id));
  if (idx >= 0) {
    alerts[idx] = { ...alerts[idx], ...clean };
  } else {
    alerts.unshift(clean);
  }
  // Cap at 150 active alerts to protect disk/RAM
  const bounded = alerts.slice(0, 150);
  writeAlertsDisk(filePath, bounded);
  syncAlertsToR2Async(bounded, options.filePath);
  return { ok: true, alert: clean, total: bounded.length };
}

export function deleteUserSmartAlert(idOrSymbol, options = {}) {
  const filePath = resolveAlertsFilePath(options.filePath);
  const alerts = readAlertsDisk(filePath);
  const key = String(idOrSymbol || '').trim();
  const keyUpper = key.toUpperCase();
  const before = alerts.length;
  const remaining = alerts.filter(
    (a) => String(a.id) !== key && !(options.matchSymbol && String(a.symbol || '').toUpperCase() === keyUpper)
  );
  writeAlertsDisk(filePath, remaining);
  if (remaining.length !== before) {
    syncAlertsToR2Async(remaining, options.filePath);
  }
  return { ok: true, removed: before - remaining.length, total: remaining.length };
}

export function formatUserSmartAlertTelegramHtml(alert, evalRes, stock) {
  const sym = alert.symbol;
  const ltp = Number(stock?.ltp ?? stock?.close ?? 0);
  const pChg = Number(stock?.pChange ?? 0);
  const sign = pChg >= 0 ? '+' : '';
  const botTag = process.env.TELEGRAM_BOT_USERNAME || 'Drabyashreebot';

  return [
    `🚨 <b>Drabyashree Smart Alert Triggered</b>`,
    ``,
    `📌 <b>Scrip:</b> <code>${sym}</code> (${stock?.sector || 'NEPSE Equity'})`,
    `🎯 <b>Rule:</b> ${evalRes.summary}`,
    `📊 <b>Live Reading:</b> ${evalRes.currentText}`,
    `💰 <b>LTP:</b> Rs. ${ltp > 0 ? ltp.toFixed(2) : '—'} (${sign}${pChg.toFixed(2)}%)`,
    ``,
    `<i>Dispatched by @${botTag} · Informational alert only, not investment advice.</i>`,
  ].join('\n');
}

/**
 * Evaluates all enabled user smart alerts against the hydrated live stock universe
 * and dispatches Telegram (@Drabyashreebot) + Android FCM push for triggered rules
 * outside their cooldown window (default 90 minutes).
 */
export async function evaluateAndDispatchUserSmartAlerts(stocks = [], options = {}) {
  const filePath = resolveAlertsFilePath(options.filePath);
  const cooldownMs = Number(options.cooldownMs ?? 90 * 60 * 1000);
  const nowMs = Number(options.nowMs ?? Date.now());
  const forceBypassCooldown = Boolean(options.forceBypassCooldown);
  const sendTelegramFn = typeof options.sendTelegramFn === 'function' ? options.sendTelegramFn : null;
  const dispatchPushFn = typeof options.dispatchPushFn === 'function' ? options.dispatchPushFn : null;

  const alerts = readAlertsDisk(filePath);
  if (alerts.length === 0 || !Array.isArray(stocks) || stocks.length === 0) {
    return { evaluated: alerts.length, triggered: [], dispatchedTelegram: 0, dispatchedPush: 0 };
  }

  const hydratedStocks = hydrateStocksForAlerts(stocks, {
    staticAnalytics: options.staticAnalytics || null,
    brokerMap: options.brokerMap || null,
  });

  const stockMap = new Map();
  for (const s of hydratedStocks) {
    const sym = String(s?.symbol || s?.scrip || '').toUpperCase().trim();
    if (sym) stockMap.set(sym, s);
  }

  let modified = false;
  let dispatchedTelegram = 0;
  let dispatchedPush = 0;
  const triggered = [];

  for (const alert of alerts) {
    if (alert.enabled === false) continue;
    const stock = stockMap.get(String(alert.symbol || '').toUpperCase());
    if (!stock) continue;

    const evalRes = evaluateSmartAlertRule(alert, stock);
    if (!evalRes.triggered) continue;

    const lastMs = alert.lastTriggeredAt ? new Date(alert.lastTriggeredAt).getTime() : 0;
    const inCooldown = !forceBypassCooldown && lastMs > 0 && nowMs - lastMs < cooldownMs;
    if (inCooldown) continue;

    alert.lastTriggeredAt = new Date(nowMs).toISOString();
    alert.triggerCount = Number(alert.triggerCount || 0) + 1;
    modified = true;

    const html = formatUserSmartAlertTelegramHtml(alert, evalRes, stock);
    let tgOk = false;
    let pushOk = false;

    if (alert.notifyTelegram !== false && sendTelegramFn) {
      try {
        const tgRes = await sendTelegramFn(html, {
          chatId: alert.chatId || undefined,
          parseMode: 'HTML',
        });
        tgOk = Boolean(tgRes?.ok || tgRes?.success || tgRes === true);
        if (tgOk) dispatchedTelegram++;
      } catch (_) {}
    }

    if (alert.notifyPush !== false && dispatchPushFn) {
      try {
        await dispatchPushFn({
          id: `user_alert_${alert.id}_${nowMs}`,
          type: 'USER_SMART_ALERT',
          category: 'general',
          symbol: alert.symbol,
          title: `🚨 ${alert.symbol}: ${evalRes.summary}`,
          body: `${evalRes.currentText} · LTP Rs. ${Number(stock.ltp || 0).toFixed(1)}`,
          triggeredAt: alert.lastTriggeredAt,
        });
        pushOk = true;
        dispatchedPush++;
      } catch (_) {}
    }

    triggered.push({
      id: alert.id,
      symbol: alert.symbol,
      dir: alert.dir,
      summary: evalRes.summary,
      currentText: evalRes.currentText,
      telegramSent: tgOk,
      pushSent: pushOk,
    });
  }

  if (modified) {
    writeAlertsDisk(filePath, alerts);
    syncAlertsToR2Async(alerts, options.filePath);
  }

  return {
    evaluated: alerts.length,
    triggered,
    dispatchedTelegram,
    dispatchedPush,
  };
}
