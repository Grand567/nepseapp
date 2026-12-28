/**
 * Drabyashree NEPSE — User Smart Signal Alerts Store & Background Dispatcher
 * ───────────────────────────────────────────────────────────────────────────
 * Persists user-created smart alert rules (Price, RSI, Near Support, Broker Dominance)
 * in gitignored `proxy/data/user_smart_alerts.json`, evaluates them via the canonical
 * `evaluateSmartAlertRule` engine during live NEPSE trading hours (or on demand),
 * and dispatches instant alerts via:
 *   1. Telegram Bot (@Drabyashreebot) via `sendTelegramMessage`
 *   2. Android Lockscreen Push via FCM (`dispatchFcmNotification`)
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { evaluateSmartAlertRule } from '../../src/utils/portfolioAnalyticsEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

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
  return { ok: true, alert: clean, total: bounded.length };
}

export function deleteUserSmartAlert(id, options = {}) {
  const filePath = resolveAlertsFilePath(options.filePath);
  const alerts = readAlertsDisk(filePath);
  const before = alerts.length;
  const remaining = alerts.filter((a) => String(a.id) !== String(id));
  writeAlertsDisk(filePath, remaining);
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
 * Evaluates all enabled user smart alerts against the live stock universe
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

  const stockMap = new Map();
  for (const s of stocks) {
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
  }

  return {
    evaluated: alerts.length,
    triggered,
    dispatchedTelegram,
    dispatchedPush,
  };
}
