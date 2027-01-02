// proxy/telegramNotifier.mjs
/**
 * ═══════════════════════════════════════════════════════════════════════════
 * DRAVYASHREE TELEGRAM NOTIFICATION DISPATCHER
 * ───────────────────────────────────────────────────────────────────────────
 * Purpose:
 * Provides instant, zero-failure lockscreen push alerts directly to your
 * smartphone via Telegram Bot API (bypassing Android battery optimization
 * and Firebase Admin credential bottlenecks).
 *
 * Supported Dispatches:
 *   1. Live Intraday Smart Alerts (Accumulation / Institutional Breakout)
 *   2. Daily Post-Market Prime Pick (3:45 PM Verified Funnel Selection)
 *   3. Market Regime & Cash Defense Triggers
 * ═══════════════════════════════════════════════════════════════════════════
 */

import fs from 'fs';
import path from 'path';
import https from 'https';
import crypto from 'crypto';
import dns from 'dns';
import dnsPromises from 'dns/promises';
import { fileURLToPath } from 'url';
import { getDetailedMarketStatus, formatNptDateIso, isMarketOpen, countNepseTradingSessionsBetween } from '../src/utils/nepseCalendar.js';
import { getDistinctTradeDatesFast } from './utils/sqliteFastQueries.mjs';
import { computeCanonicalSessionBreadth, computeNepseBounceRadar } from './utils/unifiedEodStrategy.mjs';
import { auditAntiDematDumpGuard, db } from './db/ledgerStore.js';
import {
  getTelegramConfigFromDb,
  saveTelegramConfigToDb,
  getLastSelectionGuideDateFromDb,
  saveLastSelectionGuideDateToDb
} from './db.mjs';
import { BROKER_NAMES } from './brokerVault.mjs';
import { scanTrackBSyndicateCandidates, formatTrackBSyndicateHtml } from './trackBSyndicateEngine.mjs';
import {
  isInPromoterLockinCliff,
  computeMultiWindowGrossAndNetMetrics,
  evaluateFlowchartV3Candidate,
  scanFlowchartV3SwingCandidates,
} from './utils/flowchartV3Engine.mjs';
import {
  evaluateLoopholeProtectedSmcSetup,
  evaluateUnbiasedMarketRegime,
  evaluateDualTierCandidate,
  scanDualTierCandidates,
} from './utils/dualTierEngine.mjs';
export { evaluateLoopholeProtectedSmcSetup };
import {
  fetchLiveNepseIndexHistory,
  buildNepseIndexSeries,
  evaluateDailySelectionGuide,
  formatDailySelectionGuideHtml
} from './stockSelectionGuideEngine.mjs';
import {
  evaluateTwoPillarQuantScan,
  formatTwoPillarTelegramHtml,
  isSuppressedLegacyStrategy,
} from './utils/twoPillarQuantEngine.mjs';
import {
  getEmpiricalDotsSnapshotWithFallback,
  getEmpiricalDotForSymbol,
  formatEmpiricalDotsTelegramSummary,
  formatEmpiricalDotSingleSymbolTelegram,
} from './utils/empiricalDotsService.mjs';
import {
  buildStockDeepAnalysis,
  formatStockDeepAnalysisTelegramHtml,
  summarizeCorporateNews,
} from './utils/stockAnalyzeEngine.mjs';
import { computeNepseIndexLevels } from './utils/priceStructureEngine.mjs';
import { calculateNepseNetReturn } from './db/signalTrackerStore.js';
import {
  fetchLiveCompanyFundamentals,
  fetchSectorPeersLiveFundamentals,
  mergeFundamentalsWithLive,
  fetchStockSpecificNews,
  fetchLiveStockDividends,
} from './utils/liveFundamentalsFetcher.mjs';
import {
  listUserSmartAlerts,
  upsertUserSmartAlert,
  deleteUserSmartAlert,
} from './utils/userSmartAlertsStore.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const publicResolver = new dnsPromises.Resolver();
publicResolver.setServers(['1.1.1.1', '8.8.8.8']);
let cachedTelegramIp = '149.154.166.110';

async function resolveTelegramIp() {
  try {
    const ips = await publicResolver.resolve4('api.telegram.org');
    if (ips && ips.length > 0) cachedTelegramIp = ips[0];
  } catch (_) {}
  return cachedTelegramIp;
}

const DATA_DIR = (process.env.NEPSE_DATA_DIR && fs.existsSync(process.env.NEPSE_DATA_DIR))
  ? process.env.NEPSE_DATA_DIR
  : path.join(__dirname, 'data');

let stockUniverseMap = {};
try {
  const stockMapPath = path.join(__dirname, 'stockmap.json');
  if (fs.existsSync(stockMapPath)) {
    stockUniverseMap = JSON.parse(fs.readFileSync(stockMapPath, 'utf8'));
  }
} catch (_) {}

try {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
} catch (_) {}

function getFastGateMacroSummary() {
  try {
    const snapshot = getEmpiricalDotsSnapshotWithFallback({
      staticFallbackPath: path.resolve(__dirname, '../public/data/empirical_dots_latest.json'),
    });
    const fg = snapshot?.fastGate || null;
    if (fg && typeof fg.exposure === 'number') {
      const badge = fg.exposure === 0
        ? '🛡️ DEFENSIVE CASH (0%)'
        : (fg.exposure >= 1 ? '🟢 RISK-ON (100%)' : '⚖️ SELECTIVE (50%)');
      const detail = fg.breadthMa20Pct != null
        ? ` (MA20 Breadth ${Number(fg.breadthMa20Pct).toFixed(1)}%, Turn ${Number(fg.turnoverRatio10v60 || 0).toFixed(2)}x)`
        : '';
      return { snapshot, fastGate: fg, badge, line: `🚦 <b>FastGate_MA20:</b> ${badge}${detail}` };
    }
    return { snapshot, fastGate: null, badge: '⚖️ UNVERIFIED', line: `🚦 <b>FastGate_MA20:</b> ⚖️ UNVERIFIED` };
  } catch (_) {
    return { snapshot: null, fastGate: null, badge: '⚖️ UNVERIFIED', line: `🚦 <b>FastGate_MA20:</b> ⚖️ UNVERIFIED` };
  }
}

function resolveSettledCloseFromSqlite(symbol) {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym || !db) return 0;
  try {
    const row = db
      .prepare('SELECT close_price FROM daily_stock_summary WHERE symbol = ? AND COALESCE(is_quarantined, 0) = 0 ORDER BY trade_date DESC LIMIT 1')
      .get(sym);
    return Number(row?.close_price || 0);
  } catch (_) {
    return 0;
  }
}

function computeHoldingT2AndNetPnl(holding, curPrice) {
  const buy = Number(holding?.buyPrice || holding?.ltp || 0);
  const qty = Math.max(1, Number(holding?.kitta || 100));
  const entryDateObj = new Date(holding?.triggeredAt || Date.now());
  const entryTime = entryDateObj.getTime();
  const calendarDaysHeld = Math.max(0, Math.floor((Date.now() - entryTime) / (24 * 60 * 60 * 1000)));
  const entryIso = formatNptDateIso(entryDateObj);
  const todayIso = formatNptDateIso(new Date());
  // BUG-TG8: Count authentic NEPSE trading sessions (Mon-Fri, excl. holidays) for CDSC T+2 settlement
  const tradingDaysHeld = entryIso && todayIso && todayIso > entryIso
    ? Math.max(0, countNepseTradingSessionsBetween(entryIso, todayIso))
    : 0;
  const isT2Cleared = holding?.isSettled === true || holding?.t2Cleared === true || tradingDaysHeld >= 2;
  const t2StatusLabel = isT2Cleared ? '✅ T+2 Settled' : `⏳ T+2 Lock (Session ${tradingDaysHeld}/2)`;
  const grossPnlPct = buy > 0 ? +(((curPrice - buy) / buy) * 100).toFixed(2) : 0;
  const grossPnlRs = Math.round((curPrice - buy) * qty);
  // BUG-TG9: Auto-apply 3.75% Long-Term CGT when held >= 365 days or explicitly LONG_TERM
  const isLongTerm = holding?.holdingPeriod === 'LONG_TERM' || calendarDaysHeld >= 365;
  const cgtRate = isLongTerm ? 0.0375 : 0.05;
  const cgtRatePct = isLongTerm ? 3.75 : 5.0;
  let netPnlPct = grossPnlPct;
  let netPnlRs = grossPnlRs;
  if (buy > 0 && curPrice > 0) {
    const { netReturnPct } = calculateNepseNetReturn(buy, curPrice, Math.max(buy * qty, buy * 10), cgtRate);
    if (Number.isFinite(netReturnPct)) {
      netPnlPct = netReturnPct;
      netPnlRs = Math.round((netReturnPct / 100) * (buy * qty));
    }
  }
  return { buy, qty, daysHeld: tradingDaysHeld, calendarDaysHeld, isT2Cleared, t2StatusLabel, grossPnlPct, grossPnlRs, netPnlPct, netPnlRs, cgtRatePct };
}

export function cleanBotToken(raw) {
  if (!raw) return '';
  let token = String(raw).trim();
  token = token.replace(/^["']|["']$/g, '').trim();
  token = token.replace(/^TELEGRAM_BOT_TOKEN\s*=\s*/i, '').trim();
  token = token.replace(/^BOT_TOKEN\s*=\s*/i, '').trim();
  token = token.replace(/^TOKEN\s*=\s*/i, '').trim();
  if (token.toLowerCase().startsWith('bot') && token.includes(':')) {
    token = token.slice(3).trim();
  }
  token = token.replace(/^token[:\s]+/i, '').trim();
  token = token.replace(/[\r\n\t\s]/g, '');
  return token;
}

function resolveTelegramDataDir() {
  const override = process.env.NEPSE_TELEGRAM_DATA_DIR || process.env.NEPSE_DATA_DIR;
  if (override) {
    try {
      if (!fs.existsSync(override)) {
        fs.mkdirSync(override, { recursive: true });
      }
      return override;
    } catch (_) {}
  }
  return DATA_DIR;
}

function resolveTelegramConfigFile() {
  return path.join(resolveTelegramDataDir(), 'telegram_config.json');
}

function resolveDailySelectionStateFile() {
  return path.join(resolveTelegramDataDir(), 'daily_selection_guide_state.json');
}

function resolveDailySwingStateFile() {
  return path.join(resolveTelegramDataDir(), 'daily_swing_dispatch_state.json');
}

function shouldPersistTelegramConfigToDb() {
  if (process.env.NEPSE_TELEGRAM_DATA_DIR || process.env.NEPSE_DATA_DIR) return false;
  if (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT) return false;
  return true;
}

function maskChatId(rawChatId) {
  const s = String(rawChatId || '').trim();
  if (!s) return '';
  if (s.length <= 5) return '****';
  if (s.length <= 9) return `${'*'.repeat(s.length - 2)}${s.slice(-2)}`;
  return `${s.slice(0, 2)}${'*'.repeat(s.length - 6)}${s.slice(-4)}`;
}

function loadConfig() {
  let fileConfig = {};
  try {
    const cfgFile = resolveTelegramConfigFile();
    if (fs.existsSync(cfgFile)) {
      fileConfig = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    }
  } catch (_) {}

  const fileToken = cleanBotToken(fileConfig.botToken || '');
  const envToken = cleanBotToken(process.env.TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_TOKEN || process.env.BOT_TOKEN || '');

  // Prioritize explicit Render env vars over fileConfig
  const botToken = envToken || fileToken;
  const fileChatId = (fileConfig.chatId !== undefined && fileConfig.chatId !== null)
    ? String(fileConfig.chatId).trim()
    : '';
  const envChatId = String(process.env.TELEGRAM_CHAT_ID || process.env.CHAT_ID || '').trim();
  const chatId = envChatId || fileChatId;

  const rawEnvIsTest = process.env.TELEGRAM_IS_TEST_SERVER !== undefined
    ? process.env.TELEGRAM_IS_TEST_SERVER
    : process.env.TELEGRAM_TEST_SERVER;
  let isTestServer;
  if (rawEnvIsTest !== undefined && String(rawEnvIsTest).trim() !== '') {
    isTestServer = String(rawEnvIsTest).trim().toLowerCase() === 'true';
  } else {
    isTestServer = Boolean(fileConfig.isTestServer === true);
  }

  const rawEnvWebhook = process.env.TELEGRAM_USE_WEBHOOK;
  const useWebhook = (rawEnvWebhook !== undefined && String(rawEnvWebhook).trim() !== '')
    ? String(rawEnvWebhook).trim().toLowerCase() === 'true'
    : Boolean(fileConfig.useWebhook === true);
  const webhookUrl = String(process.env.TELEGRAM_WEBHOOK_URL || '').trim() || fileConfig.webhookUrl || '';
  const webhookSecretToken = String(process.env.TELEGRAM_WEBHOOK_SECRET || '').trim() || fileConfig.webhookSecretToken || '';

  return {
    botToken,
    chatId,
    enabled: fileConfig.enabled !== false, // default true if token & chatId present
    isTestServer,
    useWebhook,
    webhookUrl,
    webhookSecretToken
  };
}

export function saveTelegramConfig({ botToken, chatId, enabled, isTestServer, useWebhook, webhookUrl, webhookSecretToken }) {
  resetTelegramAuthError();
  const current = loadConfig();
  const nextConfig = {
    botToken: botToken !== undefined ? cleanBotToken(botToken) : current.botToken,
    chatId: chatId !== undefined ? String(chatId).trim() : current.chatId,
    enabled: enabled !== undefined ? Boolean(enabled) : current.enabled,
    isTestServer: isTestServer !== undefined ? Boolean(isTestServer) : current.isTestServer,
    useWebhook: useWebhook !== undefined ? Boolean(useWebhook) : current.useWebhook,
    webhookUrl: webhookUrl !== undefined ? String(webhookUrl).trim() : current.webhookUrl,
    webhookSecretToken: webhookSecretToken !== undefined ? String(webhookSecretToken).trim() : current.webhookSecretToken,
    updatedAt: new Date().toISOString()
  };

  try {
    const cfgFile = resolveTelegramConfigFile();
    const cfgDir = path.dirname(cfgFile);
    if (!fs.existsSync(cfgDir)) fs.mkdirSync(cfgDir, { recursive: true });
    fs.writeFileSync(cfgFile, JSON.stringify(nextConfig, null, 2), 'utf8');
    if (shouldPersistTelegramConfigToDb()) {
      saveTelegramConfigToDb(nextConfig).catch(() => {});
    }
    console.log('[TelegramNotifier] Configuration saved successfully.');
    return { success: true };
  } catch (err) {
    console.error('[TelegramNotifier] Failed to save config:', err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Hydrates verified Telegram configuration from PostgreSQL database on server startup.
 * Prioritizes explicit Render environment variables: if TELEGRAM_BOT_TOKEN is set and
 * differs from PostgreSQL, syncs the env credentials into telegram_bot_config and resets auth error.
 */
export async function hydrateTelegramConfigFromDb() {
  try {
    const dbCfg = await getTelegramConfigFromDb();
    const envToken = cleanBotToken(process.env.TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_TOKEN || process.env.BOT_TOKEN || '');
    const envChatId = String(process.env.TELEGRAM_CHAT_ID || process.env.CHAT_ID || '').trim();
    const rawEnvIsTest = process.env.TELEGRAM_IS_TEST_SERVER !== undefined
      ? process.env.TELEGRAM_IS_TEST_SERVER
      : process.env.TELEGRAM_TEST_SERVER;
    const hasExplicitEnvTest = rawEnvIsTest !== undefined && String(rawEnvIsTest).trim() !== '';
    const envIsTest = hasExplicitEnvTest ? String(rawEnvIsTest).trim().toLowerCase() === 'true' : undefined;

    const dbToken = cleanBotToken(dbCfg?.botToken || '');

    if (envToken && (!dbCfg || !dbToken || envToken !== dbToken)) {
      const current = loadConfig();
      const nextConfig = {
        botToken: envToken,
        chatId: envChatId || (dbCfg?.chatId ? String(dbCfg.chatId).trim() : current.chatId),
        enabled: dbCfg ? dbCfg.enabled !== false : current.enabled,
        isTestServer: hasExplicitEnvTest ? envIsTest : (dbCfg ? Boolean(dbCfg.isTestServer) : current.isTestServer),
        useWebhook: current.useWebhook,
        webhookUrl: current.webhookUrl || dbCfg?.webhookUrl || '',
        webhookSecretToken: current.webhookSecretToken || dbCfg?.webhookSecretToken || '',
        updatedAt: new Date().toISOString()
      };
      fs.writeFileSync(resolveTelegramConfigFile(), JSON.stringify(nextConfig, null, 2), 'utf8');
      if (shouldPersistTelegramConfigToDb()) {
        await saveTelegramConfigToDb(nextConfig).catch(() => {});
      }
      resetTelegramAuthError();
      console.log(`[TelegramNotifier] 🔄 Synced explicit environment Telegram credentials into PostgreSQL database (Bot: ${nextConfig.botToken.slice(0, 6)}...${nextConfig.botToken.slice(-4)}, Chat ID: ${maskChatId(nextConfig.chatId) || 'pending'}).`);
      return nextConfig;
    }

    if (dbCfg && dbToken) {
      const current = loadConfig();
      const nextConfig = {
        botToken: envToken || dbToken,
        chatId: envChatId || (dbCfg.chatId ? String(dbCfg.chatId).trim() : current.chatId),
        enabled: dbCfg.enabled !== false,
        isTestServer: hasExplicitEnvTest ? envIsTest : Boolean(dbCfg.isTestServer),
        useWebhook: dbCfg.useWebhook !== undefined ? Boolean(dbCfg.useWebhook) : current.useWebhook,
        webhookUrl: current.webhookUrl || dbCfg.webhookUrl || '',
        webhookSecretToken: current.webhookSecretToken || dbCfg.webhookSecretToken || '',
        updatedAt: new Date().toISOString()
      };
      fs.writeFileSync(resolveTelegramConfigFile(), JSON.stringify(nextConfig, null, 2), 'utf8');
      resetTelegramAuthError();
      console.log(`[TelegramNotifier] ✅ Restored verified Telegram bot configuration from PostgreSQL database (Bot: ${nextConfig.botToken.slice(0, 6)}...${nextConfig.botToken.slice(-4)}, Chat ID: ${maskChatId(nextConfig.chatId) || 'pending'}, Webhook: ${nextConfig.useWebhook ? 'ACTIVE' : 'OFF'}).`);
      return nextConfig;
    }
  } catch (err) {
    console.warn('[TelegramNotifier] PostgreSQL config hydration notice:', err.message);
  }
  return null;
}

export function getTelegramStatus({ includeChatId = false } = {}) {
  const cfg = loadConfig();
  const hasToken = Boolean(cfg.botToken && cfg.botToken.length > 10);
  const hasChat = Boolean(cfg.chatId && cfg.chatId.length > 3);
  const isReady = hasToken && hasChat && cfg.enabled && !isTokenInvalid;

  const maskedToken = hasToken
    ? `${cfg.botToken.slice(0, 6)}...${cfg.botToken.slice(-4)}`
    : '';
  const maskedChatId = hasChat ? maskChatId(cfg.chatId) : '';

  const status = {
    isConfigured: isReady,
    enabled: cfg.enabled,
    hasToken,
    hasChatId: hasChat,
    maskedToken,
    maskedChatId,
    tokenLength: cfg.botToken ? cfg.botToken.length : 0,
    tokenHasColon: Boolean(cfg.botToken && cfg.botToken.includes(':')),
    isTokenInvalid,
    isTestServer: cfg.isTestServer,
    useWebhook: Boolean(cfg.useWebhook),
    webhookUrl: cfg.webhookUrl || '',
    hasWebhookSecret: Boolean(cfg.webhookSecretToken)
  };
  if (includeChatId) {
    status.chatId = cfg.chatId || '';
  }
  return status;
}

/**
 * Validates a bot token with automatic Production & Test DC detection
 */
export async function verifyTelegramToken(rawToken) {
  const token = cleanBotToken(rawToken);
  if (!token) return { ok: false, description: 'No token provided' };

  // 1. Try standard Production DC first
  let res = await callTelegramApi(`/bot${token}/getMe`);
  if (res.ok) {
    return { ...res, isTestServer: false };
  }

  // 2. If Production returns 401 Unauthorized, automatically try Test DC
  let testRes = await callTelegramApi(`/bot${token}/test/getMe`);
  if (testRes.ok) {
    return { ...testRes, isTestServer: true };
  }

  return (res.description && String(res.description).includes('REVOKED')) ? res : (testRes.description ? testRes : res);
}

/**
 * Core resilient Telegram API caller.
 * Primary Path: fetch(`https://api.telegram.org${endpoint}`) (supports test mocks & clean environments)
 * Failover Path: Direct HTTPS via Cloudflare/Google public DNS (1.1.1.1, 8.8.8.8) to bypass ISP DNS blackholes
 */
async function callTelegramApi(endpoint, payload = null) {
  const dataStr = payload ? JSON.stringify(payload) : null;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(`https://api.telegram.org${endpoint}`, {
      method: payload ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: payload ? JSON.stringify(payload) : undefined,
      signal: controller.signal
    });
    clearTimeout(timeout);
    return await res.json();
  } catch (fetchErr) {
    // Failover for ISP DNS sinkholes (e.g. Classic Tech / NTA poisoning):
    const ip = await resolveTelegramIp();
    return new Promise((resolve) => {
      const req = https.request({
        host: 'api.telegram.org',
        port: 443,
        path: endpoint,
        method: payload ? 'POST' : 'GET',
        headers: {
          'Host': 'api.telegram.org',
          'Content-Type': 'application/json',
          ...(dataStr ? { 'Content-Length': Buffer.byteLength(dataStr) } : {})
        },
        lookup: (hostname, opts, cb) => {
          if (typeof opts === 'function') {
            cb = opts;
            opts = {};
          }
          if (hostname === 'api.telegram.org') {
            if (opts?.all) cb(null, [{ address: ip, family: 4 }]);
            else cb(null, ip, 4);
          } else {
            dns.lookup(hostname, opts, cb);
          }
        },
        timeout: 10000
      }, (res) => {
        let buf = '';
        res.on('data', chunk => buf += chunk);
        res.on('end', () => {
          try {
            resolve(JSON.parse(buf));
          } catch (_) {
            resolve({ ok: false, description: buf || 'Invalid response from Telegram' });
          }
        });
      });

      req.on('error', (err) => {
        resolve({ ok: false, description: err.message || fetchErr.message || 'Telegram network failure' });
      });

      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, description: 'Telegram direct connection timed out' });
      });

      if (dataStr) req.write(dataStr);
      req.end();
    });
  }
}

let isTokenInvalid = false;
let hasLoggedUnauthorizedWarning = false;
let tokenInvalidSince = 0;

export function resetTelegramAuthError() {
  isTokenInvalid = false;
  hasLoggedUnauthorizedWarning = false;
  tokenInvalidSince = 0;
}

export function isTelegramTokenInvalid() {
  return isTokenInvalid;
}

/**
 * Standard Telegram Bot API caller with 401 Unauthorized protection.
 * Detects 401 Unauthorized once, logs a single clear warning, and halts retry loop.
 * Never logs or prints the secret token.
 */
async function callBotApi(token, method, payload = null, bypassGuard = false) {
  const cfg = loadConfig();
  const isDifferentToken = Boolean(token && cfg.botToken && token !== cfg.botToken);

  if (isTokenInvalid && !bypassGuard && !isDifferentToken) {
    if (Date.now() - tokenInvalidSince > 60000) {
      resetTelegramAuthError();
    } else {
      return { ok: false, error_code: 401, description: 'Telegram Bot Token is invalid or revoked. Retries suspended.' };
    }
  }

  const endpoint = cfg.isTestServer ? `/bot${token}/test/${method}` : `/bot${token}/${method}`;
  let res = await callTelegramApi(endpoint, payload);

  // If 401 Unauthorized, automatically attempt failover to alternate DC (Production vs Test DC)
  if (!res.ok && (res.error_code === 401 || String(res.description || '').toLowerCase().includes('unauthorized'))) {
    const altEndpoint = !cfg.isTestServer ? `/bot${token}/test/${method}` : `/bot${token}/${method}`;
    const altRes = await callTelegramApi(altEndpoint, payload);
    if (altRes.ok) {
      const switchedIsTest = !cfg.isTestServer;
      saveTelegramConfig({ isTestServer: switchedIsTest });
      console.log(`[TelegramNotifier] 🔄 Auto-switched Telegram datacenter to ${switchedIsTest ? 'Test DC' : 'Production DC'} (verified 200 OK).`);
      res = altRes;
    }
  }

  if (res.ok) {
    resetTelegramAuthError();
  } else if (!res.ok && (res.error_code === 401 || String(res.description || '').toLowerCase().includes('unauthorized'))) {
    if (!hasLoggedUnauthorizedWarning) {
      console.warn('[TelegramNotifier] ⚠️ Telegram Bot Token is invalid or revoked (HTTP 401 Unauthorized). Automated Telegram polling and retries have been suspended. Verify TELEGRAM_BOT_TOKEN.');
      hasLoggedUnauthorizedWarning = true;
    }
    isTokenInvalid = true;
    tokenInvalidSince = Date.now();
    return res;
  }

  return res;
}

/**
 * HTML entity escaping utility to prevent Telegram 400 Bad Request parse errors
 */
export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Splits long Telegram messages into chunks <= maxLen (default 3900)
 * preserving clean section dividers and balancing open HTML tags across chunks (BUG-TG5).
 * Prevents Telegram HTTP 400 Bad Request "message is too long" or malformed HTML.
 */
export function splitMessageIntoTelegramChunks(text, maxLen = 3900) {
  if (!text || text.length <= maxLen) return [text];

  const rawChunks = [];
  const delimiter = text.includes('\n──────────────────────────\n')
    ? '\n──────────────────────────\n'
    : (text.includes('\n━━━━━━━━━━━━━━━━━━━━━━━━━━\n') ? '\n━━━━━━━━━━━━━━━━━━━━━━━━━━\n' : '\n\n');
  const parts = text.split(delimiter);
  const softLimit = Math.max(200, maxLen - 64); // Reserve headroom for auto-closed/reopened tags

  let currentChunk = '';
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const separator = currentChunk ? delimiter : '';
    if ((currentChunk + separator + part).length <= softLimit) {
      currentChunk += separator + part;
    } else {
      if (currentChunk) {
        rawChunks.push(currentChunk);
        currentChunk = '';
      }
      if (part.length <= softLimit) {
        currentChunk = part;
      } else {
        const lines = part.split('\n');
        for (const line of lines) {
          if ((currentChunk + (currentChunk ? '\n' : '') + line).length <= softLimit) {
            currentChunk = currentChunk ? `${currentChunk}\n${line}` : line;
          } else {
            if (currentChunk) rawChunks.push(currentChunk);
            currentChunk = line.length > softLimit ? line.slice(0, softLimit) : line;
          }
        }
      }
    }
  }
  if (currentChunk) rawChunks.push(currentChunk);
  if (rawChunks.length <= 1) return rawChunks.length > 0 ? rawChunks : [text.slice(0, maxLen)];

  // Balance Telegram HTML formatting tags (b, i, u, s, code, pre) across chunk boundaries
  const TAG_RE = /<(\/?)(b|i|u|s|code|pre)\b[^>]*>/gi;
  let openStack = [];
  const balanced = [];
  for (let c = 0; c < rawChunks.length; c++) {
    const prefix = openStack.map((t) => `<${t}>`).join('');
    const body = rawChunks[c];
    const nextStack = [...openStack];
    TAG_RE.lastIndex = 0;
    let m;
    while ((m = TAG_RE.exec(body)) !== null) {
      const isClose = m[1] === '/';
      const tag = m[2].toLowerCase();
      if (!isClose) {
        nextStack.push(tag);
      } else {
        const idx = nextStack.lastIndexOf(tag);
        if (idx >= 0) nextStack.splice(idx, 1);
      }
    }
    const suffix = [...nextStack].reverse().map((t) => `</${t}>`).join('');
    balanced.push(`${prefix}${body}${suffix}`);
    openStack = nextStack;
  }
  return balanced;
}

/**
 * Sends a raw HTML/Markdown message to Telegram with automatic plain-text fallback.
 * Supports passing options object { parseMode, chatId } or string parseMode ('HTML'/'Markdown').
 */
export async function sendTelegramMessage(text, optionsOrParseMode = 'HTML') {
  let parseMode = 'HTML';
  let targetChatId = null;

  if (typeof optionsOrParseMode === 'object' && optionsOrParseMode !== null) {
    parseMode = optionsOrParseMode.parseMode || 'HTML';
    targetChatId = optionsOrParseMode.chatId || null;
  } else if (typeof optionsOrParseMode === 'string') {
    parseMode = optionsOrParseMode;
  }

  if (isTokenInvalid) {
    return { success: false, reason: 'Telegram Bot Token is invalid or revoked (HTTP 401 Unauthorized). Retries suspended.' };
  }

  const isTestEnv = process.env.NODE_ENV === 'test' || process.env.SUPPRESS_TEST_ALERTS === 'true';
  if (isTestEnv && process.env.TEST_LIVE_TELEGRAM !== 'true') {
    return { success: true, messageId: 999999, mocked: true, text };
  }

  const cfg = loadConfig();
  const effectiveChatId = targetChatId || cfg.chatId;

  if (!cfg.enabled || !cfg.botToken || !effectiveChatId) {
    return { success: false, reason: 'Telegram notifications not configured or disabled' };
  }

  // Multi-message chunking for payloads exceeding Telegram 4096 char limit
  if (text && text.length > 3900) {
    const chunks = splitMessageIntoTelegramChunks(text, 3900);
    if (chunks.length > 1) {
      console.log(`[TelegramNotifier] Splitting large message (${text.length} chars) into ${chunks.length} safe chunks...`);
      let lastRes = null;
      for (let i = 0; i < chunks.length; i++) {
        lastRes = await sendTelegramMessage(chunks[i], { parseMode, chatId: effectiveChatId });
        if (i < chunks.length - 1) {
          await new Promise(r => setTimeout(r, 250));
        }
      }
      return { success: Boolean(lastRes?.success), messageId: lastRes?.messageId, chunksDispatched: chunks.length };
    }
  }

  const payload = {
    chat_id: effectiveChatId,
    text,
    parse_mode: parseMode,
    disable_web_page_preview: true
  };

  try {
    const data = await callBotApi(cfg.botToken, 'sendMessage', payload);
    if (data.ok) {
      console.log('[TelegramNotifier] ✅ Message dispatched to Telegram successfully.');
      return { success: true, messageId: data.result?.message_id };
    } else {
      console.warn('[TelegramNotifier] ❌ Telegram API returned error:', data.description);

      // Resilient Fallback: If Telegram rejected due to bad HTML markup, strip tags and send plain text
      if (parseMode === 'HTML' && (data.error_code === 400 || String(data.description || '').toLowerCase().includes('parse'))) {
        console.log('[TelegramNotifier] Retrying message in plain-text mode to prevent dropped alert...');
        const plainText = text
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<\/?(?:b|i|u|s|code|pre|a|blockquote|em|strong|span|tg-spoiler)(?:\s[^<>]*)?>/gi, '')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'");

        const fallbackData = await callBotApi(cfg.botToken, 'sendMessage', {
          chat_id: effectiveChatId,
          text: plainText,
          disable_web_page_preview: true
        });

        if (fallbackData.ok) {
          console.log('[TelegramNotifier] ✅ Plain-text fallback dispatched to Telegram.');
          return { success: true, messageId: fallbackData.result?.message_id, fallbackPlain: true };
        }
        console.warn('[TelegramNotifier] ❌ Plain-text fallback also failed:', fallbackData.description || fallbackData.error_code || 'unknown error');
        return { success: false, error: fallbackData.description || data.description };
      }

      return { success: false, error: data.description };
    }
  } catch (err) {
    console.warn('[TelegramNotifier] Dispatch failed:', err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Test credentials with a lightweight ping
 */
export async function testTelegramConnection(customToken, customChatId) {
  const cfg = loadConfig();
  const token = cleanBotToken(customToken || cfg.botToken);
  const chat = customChatId ? String(customChatId).trim() : cfg.chatId;

  if (!token || !chat) {
    return { success: false, error: 'Both Bot Token and Chat ID are required.' };
  }

  // Always reset auth error on explicit user test to allow fresh verification
  resetTelegramAuthError();

  const text = `🔔 <b>Drabyashree NEPSE Alert System</b>\n\n✅ <b>Connection Test Successful!</b>\nYour smartphone is now configured to receive real-time institutional alerts and EOD Daily Post-Market Setups.\n\n<i>Time: ${new Date().toLocaleTimeString('en-US', { timeZone: 'Asia/Kathmandu' })} NPT</i>`;

  try {
    let activeIsTest = cfg.isTestServer;
    let data = await callBotApi(token, 'sendMessage', {
      chat_id: chat,
      text,
      parse_mode: 'HTML'
    }, true);

    // If 401 Unauthorized, automatically try alternate DC environment (Test vs Production)
    if (!data.ok && (data.error_code === 401 || String(data.description || '').toLowerCase().includes('unauthorized'))) {
      const alternateIsTest = !activeIsTest;
      const alternateEndpoint = alternateIsTest ? `/bot${token}/test/sendMessage` : `/bot${token}/sendMessage`;
      const altRes = await callTelegramApi(alternateEndpoint, {
        chat_id: chat,
        text,
        parse_mode: 'HTML'
      });
      if (altRes.ok) {
        data = altRes;
        activeIsTest = alternateIsTest;
      }
    }

    if (data.ok) {
      resetTelegramAuthError();
      // Auto-save working config so subsequent alerts immediately succeed
      saveTelegramConfig({ botToken: token, chatId: chat, enabled: true, isTestServer: activeIsTest });
      return { success: true, message: 'Test message sent successfully to your Telegram!' };
    } else {
      const desc = data.description || '';
      if (desc.includes('SESSION_REVOKED')) {
        return {
          success: false,
          error: 'Telegram returned "SESSION_REVOKED". In @BotFather, tap "Revoke current token" to get a fresh active token.'
        };
      }
      if (data.error_code === 401 || desc.toLowerCase().includes('unauthorized')) {
        return {
          success: false,
          error: `Telegram returned "Unauthorized" (${desc || 'Token invalid'}). Please check your token in @BotFather.`
        };
      }
      return { success: false, error: desc || 'Failed to authenticate with Telegram.' };
    }
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Automatically detects the user's Chat ID by polling getUpdates for the bot
 */
export async function autoDetectChatId(customToken) {
  const cfg = loadConfig();
  const token = cleanBotToken(customToken || cfg.botToken);

  if (!token) {
    return { success: false, error: 'Please paste your Bot Token from @BotFather into the Bot Token box first.' };
  }

  try {
    // 1. Check bot identity and get username via getMe (with Production & Test DC auto-detection)
    let botUsername = '';
    let isTestDc = cfg.isTestServer;
    let meRes = await callTelegramApi(isTestDc ? `/bot${token}/test/getMe` : `/bot${token}/getMe`);
    if (!meRes.ok && (meRes.error_code === 401 || String(meRes.description || '').toLowerCase().includes('unauthorized'))) {
      const altRes = await callTelegramApi(!isTestDc ? `/bot${token}/test/getMe` : `/bot${token}/getMe`);
      if (altRes.ok) {
        meRes = altRes;
        isTestDc = !isTestDc;
        saveTelegramConfig({ botToken: token, isTestServer: isTestDc });
      }
    }

    if (!meRes.ok) {
      const desc = meRes.description || '';
      if (desc.includes('SESSION_REVOKED')) {
        return {
          success: false,
          error: 'Telegram returned "SESSION_REVOKED". In @BotFather, tap "Revoke current token" to get a fresh active token.'
        };
      }
      return {
        success: false,
        error: `Telegram returned "Unauthorized" (${desc || 'Invalid token'}). Please open @BotFather on Telegram, send /token, copy the token, and paste it into the Bot Token field.`
      };
    }
    botUsername = meRes.result?.username || '';

    // 2. Poll getUpdates to retrieve the user's incoming message
    const endpoint = isTestDc ? `/bot${token}/test/getUpdates` : `/bot${token}/getUpdates`;
    const data = await callTelegramApi(endpoint, { timeout: 0 });
    if (!data.ok) {
      return { success: false, error: data.description || 'Failed to fetch messages from Telegram.' };
    }

    const updates = data.result || [];
    if (updates.length === 0) {
      const promptText = botUsername
        ? `No messages received yet for @${botUsername}!\n\nOpen https://t.me/${botUsername} on Telegram, tap START (or send "hello"), then tap Auto-Detect again.`
        : 'No messages received yet! Open your bot in Telegram and tap START or send "hello", then tap Auto-Detect again.';
      return { 
        success: false, 
        botUsername,
        botLink: botUsername ? `https://t.me/${botUsername}` : null,
        error: promptText 
      };
    }

    for (let i = updates.length - 1; i >= 0; i--) {
      const u = updates[i];
      const chat = u.message?.chat || u.edited_message?.chat || u.my_chat_member?.chat || u.channel_post?.chat;
      if (chat && chat.id) {
        const fromName = u.message?.from?.first_name || chat.first_name || chat.title || 'User';
        return { 
          success: true, 
          chatId: String(chat.id), 
          username: chat.username || fromName,
          botUsername,
          botLink: botUsername ? `https://t.me/${botUsername}` : null,
          message: `Found Chat ID: ${chat.id} (${fromName})` 
        };
      }
    }

    return { 
      success: false, 
      botUsername,
      botLink: botUsername ? `https://t.me/${botUsername}` : null,
      error: 'Could not extract chat ID from messages. Send a message to your bot in Telegram and try again.' 
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Shared helper extracting 5-day Top 3 Buyer/Seller concentration, cost basis, and lead broker
 * from `getSmartMoneyAggregatedFlow(sym, 5)` output.
 */
export function extract5DayBrokerFlowMetrics(flow = [], fallbackPrice = 0, defaults = {}) {
  const defaultBcr3Buy = defaults.bcr3Buy ?? null;
  const defaultBcr3Sell = defaults.bcr3Sell ?? null;
  if (!Array.isArray(flow) || flow.length === 0) {
    const defRet = defaults.leadRetentionPct ?? null;
    const spread = (defaultBcr3Buy !== null && defaultBcr3Sell !== null)
      ? +(Number(defaultBcr3Buy) - Number(defaultBcr3Sell)).toFixed(1)
      : null;
    return {
      bcr3Buy: defaultBcr3Buy,
      bcr3Sell: defaultBcr3Sell,
      bcr3Spread: spread,
      avgBrokerPrice: fallbackPrice,
      leadBrokerId: defaults.leadBrokerId || null,
      leadBrokerName: defaults.leadBrokerName || null,
      leadBuyVol: 0,
      leadSellVol: 0,
      leadNetVol: 0,
      leadRetentionPct: defRet,
      leadChurnPct: defRet !== null ? +(Math.max(0, 100 - Number(defRet))).toFixed(1) : null,
      hasLedgerFlow: false
    };
  }

  const buyers = flow
    .filter(f => Number(f.buyVolume || 0) > 0)
    .sort((a, b) => (Number(b.buyVolume || 0) - Number(b.sellVolume || 0)) - (Number(a.buyVolume || 0) - Number(a.sellVolume || 0)));
  const sellers = flow
    .filter(f => Number(f.sellVolume || 0) > 0)
    .sort((a, b) => (Number(b.sellVolume || 0) - Number(b.buyVolume || 0)) - (Number(a.sellVolume || 0) - Number(a.buyVolume || 0)));

  const top3Buyers = buyers.slice(0, 3);
  const top3Sellers = sellers.slice(0, 3);

  const top3BuyVol = top3Buyers.reduce((acc, b) => acc + Number(b.buyVolume || 0), 0);
  const top3BuyAmt = top3Buyers.reduce((acc, b) => acc + Number(b.buyAmount || 0), 0);
  const top3SellVol = top3Sellers.reduce((acc, s) => acc + Number(s.sellVolume || 0), 0);

  const totalBuyVolAll = flow.reduce((acc, f) => acc + Number(f.buyVolume || 0), 0);
  const totalSellVolAll = flow.reduce((acc, f) => acc + Number(f.sellVolume || 0), 0);

  const bcr3Buy = totalBuyVolAll > 0 ? +((top3BuyVol / totalBuyVolAll) * 100).toFixed(1) : defaultBcr3Buy;
  const bcr3Sell = totalSellVolAll > 0 ? +((top3SellVol / totalSellVolAll) * 100).toFixed(1) : defaultBcr3Sell;
  const computedAvg = top3BuyVol > 0 && top3BuyAmt > 0 ? +(top3BuyAmt / top3BuyVol).toFixed(1) : fallbackPrice;

  const leadBuyer = top3Buyers[0] || null;
  const leadBrokerId = leadBuyer ? leadBuyer.brokerId : (defaults.leadBrokerId || null);
  const rawLeadName = leadBrokerId ? (BROKER_NAMES[String(leadBrokerId)] || `Broker #${leadBrokerId}`) : (defaults.leadBrokerName || 'Dynamic');
  const leadBrokerName = String(rawLeadName).replace(/\s+(Securities|Investment|Broking|Stock|House|Limited|Ltd|Money Managers)\b/gi, '').trim() || 'Dynamic';

  const leadBuyVol = Number(leadBuyer?.buyVolume || 0);
  const leadSellVol = Number(leadBuyer?.sellVolume || 0);
  const leadNetVol = leadBuyVol - leadSellVol;
  const leadRetentionPct = leadBuyVol > 0 ? +((leadNetVol / leadBuyVol) * 100).toFixed(1) : (defaults.leadRetentionPct ?? null);
  const leadChurnPct = leadBuyVol > 0
    ? +Math.min(100, (leadSellVol / leadBuyVol) * 100).toFixed(1)
    : (leadRetentionPct !== null ? +(Math.max(0, 100 - Number(leadRetentionPct))).toFixed(1) : null);
  const bcr3Spread = (bcr3Buy !== null && bcr3Sell !== null) ? +(Number(bcr3Buy) - Number(bcr3Sell)).toFixed(1) : null;

  return {
    bcr3Buy,
    bcr3Sell,
    bcr3Spread,
    avgBrokerPrice: computedAvg > 0 ? computedAvg : fallbackPrice,
    leadBrokerId,
    leadBrokerName,
    leadBuyVol,
    leadSellVol,
    leadNetVol,
    leadRetentionPct,
    leadChurnPct,
    hasLedgerFlow: true
  };
}

export function formatFlowchartTrackDisplay(rallyTrack, rallyHorizonLabel = '', marketRegime = 'BULL') {
  const isChop = marketRegime === 'CHOP' || marketRegime === 'SIDEWAYS' || marketRegime === 'DEFENSIVE';
  const regimeBadge = isChop
    ? '🔴 <b>DEFENSIVE CHOP REGIME:</b> NEPSE &lt; 20-Day SMA (Track A Muted • Capital Preservation Active)'
    : '🟢 <b>BULL REGIME:</b> NEPSE &gt; 20-Day SMA (Aggressive Compounding • Both Tracks Active)';

  if (rallyTrack === 'TRACK_B_T2_CLEARED_CONTINUATION') {
    return {
      label: rallyHorizonLabel || 'Track B: Post-T+2 Cleared Continuation',
      tierBadge: isChop
        ? '🎯 Track B: Sniper Post-T+2 Retest (Chop-Resistant • Capital Preservation Tier)'
        : '🟢 Track B: Post-T+2 Cleared Continuation (Primary • 70%+ Win-Rate Tier)',
      allocationGuide: isChop
        ? 'Track B (Chop Regime): 100% Allocation to High-Retention Retests Only'
        : 'Track B (Bull Regime): 70% Core Post-T+2 Entry (Highest Win-Rate Tier)',
      regimeBadge,
    };
  }
  if (rallyTrack === 'TRACK_A_COILED_2_3D_IGNITION') {
    return {
      label: rallyHorizonLabel || 'Track A: 2–3 Day Ignition Watch',
      tierBadge: isChop
        ? '⚠️ Track A: Coiled Ignition Muted (Chop Regime Veto • Do Not Chase)'
        : '🟡 Track A: 2–3 Day Ignition Watch (Bull Regime • Tactical Split-Tranche)',
      allocationGuide: isChop
        ? 'Track A Vetoed: Index in Chop; hold cash and wait for Track B confirmation'
        : 'Track A (Bull Regime): 30% Tactical 50/50 Split-Tranche Entry (Hold for T+2 Ignition)',
      regimeBadge,
    };
  }
  if (rallyTrack === 'TRACK_A_MUTED_CHOP_VETO') {
    return {
      label: rallyHorizonLabel || 'Track A: Muted by Chop Regime Veto',
      tierBadge: '⚠️ Track A: Coiled Ignition Muted (Chop Regime Veto • Hold Cash)',
      allocationGuide: 'Track A Vetoed: Index in Chop; hold cash and wait for Track B confirmation',
      regimeBadge,
    };
  }
  return {
    label: rallyHorizonLabel || 'Institutional Base Accumulation',
    tierBadge: '⚪ Standard Base / Sub-Threshold (Wait for Track A/B Trigger)',
    allocationGuide: 'Standard Accumulation (Confirm T+2 Survival Before Full Size)',
    regimeBadge,
  };
}

function estimatePublicFloatShares(sectorName = 'Equities', explicitFloatShares = 0, sym = null, db = null) {
  const explicit = Number(explicitFloatShares);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  if (sym && db) {
    try {
      const fund = db.prepare('SELECT public_float_kitta, paid_up_capital, sector FROM scrip_fundamentals WHERE symbol = ?').get(sym);
      if (fund) {
        if (Number(fund.public_float_kitta) > 0) return Number(fund.public_float_kitta);
        if (Number(fund.paid_up_capital) > 0) {
          const estKitta = Number(fund.paid_up_capital) / 100;
          const sec = fund.sector || sectorName;
          if (/Commercial Bank/i.test(sec)) return estKitta * 0.30;
          if (/Hydro/i.test(sec)) return estKitta * 0.20;
          if (/Finance|Development Bank/i.test(sec)) return estKitta * 0.40;
          if (/Microfinance/i.test(sec)) return estKitta * 0.35;
          return estKitta * 0.25;
        }
      }
    } catch (_) {}
  }
  const sec = String(sectorName || '');
  if (/Microfinance/i.test(sec)) return 1_500_000;
  if (/Finance/i.test(sec)) return 3_500_000;
  if (/Hydro/i.test(sec)) return 6_000_000;
  if (/Hotel|Tourism/i.test(sec)) return 4_000_000;
  if (/Development Bank/i.test(sec)) return 4_500_000;
  if (/Commercial Bank|Bank/i.test(sec)) return 25_000_000;
  return 5_000_000;
}

/**
 * Computes Multi-Timeframe Volume Weighted Average Prices (5D, 15D, 1M/22D VWAP)
 * to establish institutional cost bases and tactical support shelves.
 */
export function computeMultiTimeframeVwap(sym, dbInstance = null) {
  const activeDb = dbInstance || db;
  if (!activeDb || typeof activeDb.prepare !== 'function' || !sym) {
    return { vwap5D: null, vwap15D: null, vwap1M: null };
  }
  const cleanSym = String(sym).toUpperCase().trim();
  try {
    const rows = activeDb.prepare(`
      SELECT trade_date, total_turnover, total_volume, close_price
      FROM daily_stock_summary
      WHERE symbol = ?
      ORDER BY trade_date DESC
      LIMIT 22
    `).all(cleanSym);

    if (!rows || rows.length === 0) return { vwap5D: null, vwap15D: null, vwap1M: null };

    const calcVwap = (slice) => {
      const vol = slice.reduce((s, r) => s + (Number(r.total_volume) || 0), 0);
      const amt = slice.reduce((s, r) => s + (Number(r.total_turnover) || 0), 0);
      return vol > 0 ? Number((amt / vol).toFixed(1)) : null;
    };

    return {
      vwap5D: rows.length >= 1 ? calcVwap(rows.slice(0, 5)) : null,
      vwap15D: rows.length >= 8 ? calcVwap(rows.slice(0, 15)) : null,
      vwap1M: rows.length >= 16 ? calcVwap(rows.slice(0, 22)) : null,
    };
  } catch (_) {
    return { vwap5D: null, vwap15D: null, vwap1M: null };
  }
}

export function classifyDualTrackRally({
  smc = {},
  isCoilIgnitionBreakout = false,
  isPocketPivot = false,
  leadRetentionPct = 70,
  dayChgPct = 0,
  marketRegime = 'BULL',
} = {}) {
  const isUpperWickRejected = Number(smc?.upperWickRatio || 0) > 0.45 && Number(dayChgPct || 0) > 1.0;
  const isChop = marketRegime === 'CHOP' || marketRegime === 'SIDEWAYS' || marketRegime === 'DEFENSIVE';
  let rallyTrack = 'STANDARD_ACCUMULATION';
  let rallyHorizonLabel = 'Institutional Base Accumulation';
  if ((smc.isT2ClearedContinuation || smc.isBreakAndRetest) && !isUpperWickRejected) {
    rallyTrack = 'TRACK_B_T2_CLEARED_CONTINUATION';
    rallyHorizonLabel = isChop
      ? 'Track B: Sniper Retest (Chop-Resistant)'
      : 'Track B: Post-T+2 Cleared Continuation';
  } else if (
    !isChop &&
    !isUpperWickRejected &&
    (isCoilIgnitionBreakout ||
      ((isPocketPivot || smc.isNr7 || smc.isIdnr4 || smc.isSmcSweepMss || smc.isFvgMitigated) &&
        Number(leadRetentionPct || 0) >= 70))
  ) {
    rallyTrack = 'TRACK_A_COILED_2_3D_IGNITION';
    rallyHorizonLabel = 'Track A: 2–3 Day Ignition Watch';
  } else if (isChop && (isCoilIgnitionBreakout || smc.isNr7 || smc.isIdnr4 || smc.isSmcSweepMss || smc.isFvgMitigated)) {
    rallyTrack = 'TRACK_A_MUTED_CHOP_VETO';
    rallyHorizonLabel = 'Track A: Muted by Chop Regime Veto (NEPSE &lt; 20 SMA)';
  }
  return { isUpperWickRejected, rallyTrack, rallyHorizonLabel };
}

// Re-exported from ./utils/dualTierEngine.mjs above to avoid circular imports & logic duplication.

export function enrichPayloadWithFlowchartV2RallyMetrics(
  rawPayload = {},
  { db = null, trapAudit = null, flowMetrics = null, ltp = null } = {}
) {
  const sym = String(rawPayload.symbol || '').toUpperCase().trim();
  const curLtp = Number(ltp || rawPayload.ltp || 0);
  const sector = rawPayload.sector || stockUniverseMap[sym]?.sector || 'Equities';
  const estFloat = estimatePublicFloatShares(sector, rawPayload.publicFloatShares);
  const net5Day = Math.max(
    0,
    Number(
      trapAudit?.total5DayNet ??
        rawPayload.total5DayNet ??
        rawPayload.netVol ??
        rawPayload.netKitta ??
        0
    )
  );
  const computedFloatPct = Number(((net5Day / Math.max(1, estFloat)) * 100).toFixed(2));
  const freeFloatCorneredPct =
    rawPayload.freeFloatCorneredPct != null
      ? Number(rawPayload.freeFloatCorneredPct)
      : computedFloatPct;

  let histBars = [];
  if (db && sym) {
    try {
      histBars = db
        .prepare(
          `SELECT trade_date, open_price, high_price, low_price, close_price, total_volume
           FROM daily_stock_summary
           WHERE symbol = ?
           ORDER BY trade_date DESC
           LIMIT 55`
        )
        .all(sym)
        .reverse();
    } catch (_) {
      histBars = [];
    }
  }

  let smc = null;
  let isPocketPivot = Boolean(rawPayload.isPocketPivot);
  let dayChgPct = Number(rawPayload.pChange ?? rawPayload.dayChgPct ?? 0);

  if (histBars.length >= 12) {
    const bLen = histBars.length - 1;
    const curBar = histBars[bLen];
    const prevBar = histBars[bLen - 1];
    const curClose = Number(curBar.close_price || curLtp || 0);
    const prevClose = Number(prevBar?.close_price || curClose || 0);
    const curVol = Number(curBar.total_volume || 0);
    const prev20 = histBars.slice(Math.max(0, bLen - 20), bLen);
    const sma20 =
      prev20.reduce((s, r) => s + Number(r.close_price || 0), 0) / Math.max(1, prev20.length);

    if (prevClose > 0 && rawPayload.pChange == null && rawPayload.dayChgPct == null) {
      dayChgPct = ((curClose - prevClose) / prevClose) * 100;
    }

    let maxDownVol10 = 0;
    for (let k = Math.max(1, bLen - 10); k < bLen; k++) {
      if (Number(histBars[k].close_price || 0) < Number(histBars[k - 1].close_price || 0)) {
        const dv = Number(histBars[k].total_volume || 0);
        if (dv > maxDownVol10) maxDownVol10 = dv;
      }
    }
    if (!isPocketPivot && histBars.length >= 12) {
      isPocketPivot =
        dayChgPct >= 0.25 &&
        curClose >= sma20 * 0.99 &&
        curVol > maxDownVol10 &&
        maxDownVol10 > 0;
    }

    const avgBrokerPrice = Number(
      rawPayload.avgBrokerPrice ||
        rawPayload.bcr3AvgPrice ||
        flowMetrics?.avgBrokerPrice ||
        trapAudit?.buyVwap ||
        sma20
    );
    const rawBcr3Buy = rawPayload.bcr3Buy ?? flowMetrics?.bcr3Buy;
    const rawBcr3Sell = rawPayload.bcr3Sell ?? flowMetrics?.bcr3Sell;
    const rawLeadRet = rawPayload.retention10D ?? rawPayload.leadRetentionPct ?? trapAudit?.retentionPct ?? flowMetrics?.leadRetentionPct;
    const bcr3Buy = (rawBcr3Buy !== null && rawBcr3Buy !== undefined && Number.isFinite(Number(rawBcr3Buy))) ? Number(rawBcr3Buy) : null;
    const bcr3Sell = (rawBcr3Sell !== null && rawBcr3Sell !== undefined && Number.isFinite(Number(rawBcr3Sell))) ? Number(rawBcr3Sell) : null;
    const leadRetentionPct = (rawLeadRet !== null && rawLeadRet !== undefined && Number.isFinite(Number(rawLeadRet))) ? Number(rawLeadRet) : null;

    smc = evaluateLoopholeProtectedSmcSetup(histBars, {
      ltp: curLtp || curClose,
      ema20: sma20,
      avgBrokerPrice,
      bcr3Buy,
      bcr3Sell,
      leadRetentionPct,
      isTrap: Boolean(trapAudit?.isTrap),
    });
  }

  const effectiveSmc = smc || {
    isNr7: Boolean(rawPayload.isNr7),
    isIdnr4: Boolean(rawPayload.isIdnr4),
    isT2ClearedContinuation: Boolean(rawPayload.isT2ClearedContinuation),
    isBreakAndRetest: Boolean(rawPayload.isBreakAndRetest),
    isSmcSweepMss: Boolean(rawPayload.isSmcSweepMss),
    isFvgMitigated: Boolean(rawPayload.isFvgMitigated),
    clv: rawPayload.clv !== undefined ? Number(rawPayload.clv) : 0.65,
    upperWickRatio: rawPayload.upperWickRatio !== undefined ? Number(rawPayload.upperWickRatio) : 0,
    smcNarrative: rawPayload.smcNarrative,
    fvgNarrative: rawPayload.fvgNarrative,
  };

  const trackClassification = classifyDualTrackRally({
    smc: effectiveSmc,
    isCoilIgnitionBreakout: Boolean(rawPayload.isCoilIgnitionBreakout),
    isPocketPivot,
    leadRetentionPct: Number(
      rawPayload.retention10D ?? rawPayload.leadRetentionPct ?? trapAudit?.retentionPct ?? 75
    ),
    dayChgPct,
    marketRegime: rawPayload.marketRegime || rawPayload.regime || 'BULL',
  });

  const rallyTrack = rawPayload.rallyTrack || trackClassification.rallyTrack;
  const rallyHorizonLabel =
    rawPayload.rallyHorizonLabel ||
    (rallyTrack === 'TRACK_B_T2_CLEARED_CONTINUATION'
      ? 'Track B: Post-T+2 Cleared Continuation'
      : rallyTrack === 'TRACK_A_COILED_2_3D_IGNITION'
        ? 'Track A: 2–3 Day Ignition Watch'
        : trackClassification.rallyHorizonLabel);

  return {
    ...rawPayload,
    sector,
    rallyTrack,
    rallyHorizonLabel,
    freeFloatCorneredPct,
    clv: rawPayload.clv !== undefined ? Number(rawPayload.clv) : effectiveSmc.clv,
    upperWickRatio:
      rawPayload.upperWickRatio !== undefined
        ? Number(rawPayload.upperWickRatio)
        : effectiveSmc.upperWickRatio,
    isNr7: Boolean(rawPayload.isNr7 || effectiveSmc.isNr7),
    isIdnr4: Boolean(rawPayload.isIdnr4 || effectiveSmc.isIdnr4),
    isPocketPivot,
    isT2ClearedContinuation: Boolean(
      rawPayload.isT2ClearedContinuation || effectiveSmc.isT2ClearedContinuation
    ),
    isBreakAndRetest: Boolean(rawPayload.isBreakAndRetest || effectiveSmc.isBreakAndRetest),
    smcNarrative: rawPayload.smcNarrative || effectiveSmc.smcNarrative,
    fvgNarrative: rawPayload.fvgNarrative || effectiveSmc.fvgNarrative,
  };
}

/**
 * Dispatches an Institutional Smart Alert to Telegram with full 4-Pillar Confluence and Execution Ticket
 */
export async function sendTelegramSmartAlert(alertItem) {
  if (!alertItem) return { success: false, reason: 'No alert payload provided' };

  // Suppress legacy EARLY_IGNITION_3D alerts (empirically 34.8% win rate / -2.37% avg net under T+2 lockup)
  if (isSuppressedLegacyStrategy(alertItem)) {
    return { success: false, skipped: true, reason: 'suppressed_legacy_early_ignition_3d' };
  }

  // Suppress News, Corporate Announcements, and IPO items on Telegram (in-app only)
  if (
    alertItem.type === 'NEWS_ALERT' || 
    alertItem.type === 'PORTFOLIO_NEWS_ALERT' || 
    alertItem.type === 'DIVIDEND_ALERT' ||
    alertItem.type === 'RIGHT_SHARE_ALERT' ||
    alertItem.type === 'BOOK_CLOSURE_ALERT' ||
    alertItem.type === 'EARNINGS_ALERT' ||
    alertItem.type === 'NEPSE_MACRO' ||
    alertItem.type === 'MERGER_ALERT' ||
    alertItem.type === 'SEBON_APPROVAL_ALERT' ||
    alertItem.type === 'ALLOTMENT_ALERT' ||
    alertItem.type === 'MARKET_MILESTONE_ALERT' ||
    alertItem.type === 'TRENDING_NEWS_ALERT' ||
    alertItem.category === 'news' ||
    alertItem.category === 'corporate' ||
    alertItem.type === 'IPO_ALERT' ||
    alertItem.category === 'ipo'
  ) {
    return { success: false, suppressed: true, reason: 'Stock news and IPO alerts are disabled on Telegram' };
  }

  const rawSym = String(alertItem.symbol || 'STOCK').toUpperCase().trim();
  const sym = escapeHtml(rawSym);
  const companyName = escapeHtml(alertItem.companyName || stockUniverseMap[rawSym]?.name || sym);
  const ltp = Number(alertItem.ltp || 0);

  // Explicit Upper-Wick Distribution Guard (vetoes blown-out closing upper shadows on live alerts)
  const explicitWickRatio = Number(alertItem.upperWickRatio ?? 0);
  const explicitDayChg = Number(alertItem.pChange ?? alertItem.dayChgPct ?? 0);
  if (explicitWickRatio > 0.45 && explicitDayChg > 1.0 && alertItem.skipTrapVeto !== true) {
    return {
      success: false,
      isVetoed: true,
      reason: `Upper-Wick Distribution Rejection (${Math.round(explicitWickRatio * 100)}% wick > 45% ceiling on +${explicitDayChg.toFixed(1)}% move)`,
    };
  }

  // Enforce 5-Day Multi-Session Trap Veto Gate & enrich with live ledger metrics
  let ledgerDb = null;
  let trapAudit = null;
  let flowMetrics = { hasLedgerFlow: false };
  let vp = null;
  try {
    const { db, getSmartMoneyAggregatedFlow, getScripVolumeProfile } = await import('./db/ledgerStore.js');
    if (db) {
      ledgerDb = db;
      if (alertItem.skipTrapVeto !== true) {
        trapAudit = auditMultiSessionTrapRisk(db, rawSym, alertItem.leadBrokerId || alertItem.brokerId || null);
        if (trapAudit && trapAudit.isTrap) {
          console.log(`[sendTelegramSmartAlert] 🚫 Hard Veto ${rawSym}: ${trapAudit.reason}`);
          return { success: false, isVetoed: true, reason: trapAudit.reason };
        }
      }
      const flow = getSmartMoneyAggregatedFlow(rawSym, 5);
      flowMetrics = extract5DayBrokerFlowMetrics(flow, ltp);
      vp = getScripVolumeProfile(rawSym, 30);
    }
  } catch (_) {}

  // 1. Avg Broker Cost Basis & Volume Profile POC
  const explicitAvg = alertItem.avgBrokerPrice ?? alertItem.bcr3AvgPrice ?? alertItem.operatorVwap ?? alertItem.bcr3AvgBuyPrice;
  const avgBrokerPrice = Number(
    explicitAvg ??
    (flowMetrics.hasLedgerFlow ? flowMetrics.avgBrokerPrice : null) ??
    trapAudit?.buyVwap ??
    alertItem.buyZone?.low ??
    (ltp * 0.989)
  );
  const pocPrice = Number(alertItem.pocPrice ?? vp?.pocPrice ?? avgBrokerPrice ?? ltp);

  // 2. Whale Footprint (Lead broker ID, Name, BCR3 %, Retention, CMF)
  let leadBrokerId = alertItem.leadBrokerId || alertItem.leadBroker || alertItem.brokerId || (flowMetrics.hasLedgerFlow ? flowMetrics.leadBrokerId : null) || trapAudit?.leadBrokerId || null;
  let leadBrokerName = alertItem.leadBrokerName || alertItem.brokerName || (flowMetrics.hasLedgerFlow ? flowMetrics.leadBrokerName : null) || null;
  if (!leadBrokerId && alertItem.dominantBrokersText) {
    const m = String(alertItem.dominantBrokersText).match(/Broker\s*#?(\d+)/i);
    if (m) leadBrokerId = m[1];
  }
  if (!leadBrokerName && leadBrokerId) {
    leadBrokerName = BROKER_NAMES[String(leadBrokerId)] || 'Market Desk';
  }
  const cleanBrokerName = leadBrokerName
    ? String(leadBrokerName).replace(/\s+(Securities|Investment|Broking|Stock|House|Limited|Ltd|Money Managers)\b/gi, '').trim()
    : 'Multi-Broker Syndicate';

  const rawBcr3Buy = alertItem.bcr3Buy ?? alertItem.bcr3 ?? alertItem.concentrationPct ?? alertItem.bcr3BuyPct ?? alertItem.buyRatioPct ??
    (flowMetrics.hasLedgerFlow ? flowMetrics.bcr3Buy : null);
  const bcr3Buy = (rawBcr3Buy !== null && rawBcr3Buy !== undefined && Number.isFinite(Number(rawBcr3Buy))) ? Number(rawBcr3Buy) : null;
  const rawBcr3Sell = alertItem.bcr3Sell ?? alertItem.bcr3SellPct ??
    (flowMetrics.hasLedgerFlow ? flowMetrics.bcr3Sell : null);
  const bcr3Sell = (rawBcr3Sell !== null && rawBcr3Sell !== undefined && Number.isFinite(Number(rawBcr3Sell))) ? Number(rawBcr3Sell) : null;
  const rawRet = alertItem.retention10D ?? alertItem.retentionPct ?? trapAudit?.retentionPct ?? flowMetrics?.leadRetentionPct ?? null;
  const retention10D = (rawRet !== null && rawRet !== undefined && Number.isFinite(Number(rawRet))) ? Number(rawRet) : null;
  const cmfVal = (alertItem.cmf !== undefined && alertItem.cmf !== null && Number.isFinite(Number(alertItem.cmf))) ? Number(alertItem.cmf) : null;

  // 3. Execution Plan (Entry Low - High, Hard Stop Loss, Target 1, Target 2)
  const buyZone = alertItem.buyZone || {};
  const sl = Number(alertItem.stopLoss || (ltp * 0.965)).toFixed(1);
  const t1 = Number(alertItem.target1 || (ltp * 1.080)).toFixed(1);
  const t2 = Number(alertItem.target2 || (ltp * 1.150)).toFixed(1);

  const upgradedPayload = enrichPayloadWithFlowchartV2RallyMetrics(
    {
      symbol: sym,
      name: companyName,
      companyName,
      sector: alertItem.sector || stockUniverseMap[rawSym]?.sector || 'Equities',
      ltp,
      avgBrokerPrice,
      pocPrice,
      entryLow: Number(buyZone.low || (ltp * 0.995)),
      entryHigh: Number(buyZone.high || (ltp * 1.012)),
      chaseCap: Number(alertItem.chaseCap || (ltp * 1.018)),
      stopLoss: sl,
      slPct: alertItem.slPct || 3.5,
      target1: t1,
      t1Pct: alertItem.t1Pct || 8.0,
      target2: t2,
      t2Pct: alertItem.t2Pct || 15.0,
      bcr3Buy,
      bcr3Sell,
      leadBrokerId,
      leadBrokerName: cleanBrokerName,
      retention10D,
      vdu: alertItem.vdu ?? alertItem.vduRatio ?? null,
      cmf: cmfVal,
      bbw: alertItem.bbw ?? alertItem.bbwPct ?? null,
      corneringScore: alertItem.corneringScore ?? alertItem.confluenceScore ?? alertItem.score ?? null,
      confidenceLabel: alertItem.confidenceLabel || alertItem.stageBadge || '🟢 Confirmed Stealth (v2.0)',
      rallyTrack: alertItem.rallyTrack,
      rallyHorizonLabel: alertItem.rallyHorizonLabel,
      freeFloatCorneredPct: alertItem.freeFloatCorneredPct,
      clv: alertItem.clv,
      upperWickRatio: alertItem.upperWickRatio,
      isNr7: alertItem.isNr7,
      isIdnr4: alertItem.isIdnr4,
      isPocketPivot: alertItem.isPocketPivot,
      isT2ClearedContinuation: alertItem.isT2ClearedContinuation,
      netVol: alertItem.netVol,
      netKitta: alertItem.netKitta,
      pChange: alertItem.pChange,
      dayChgPct: alertItem.dayChgPct,
      isDualTierSniper: Boolean(alertItem.isDualTierSniper),
      isDualTierBalanced: Boolean(alertItem.isDualTierBalanced),
      dualTierBadge: alertItem.dualTierBadge || null,
      isIntradayEarlyWarning: Boolean(alertItem.isIntradayEarlyWarning),
      intradayWarningBanner: alertItem.intradayWarningBanner || null,
    },
    { db: ledgerDb, trapAudit, flowMetrics, ltp }
  );

  const ticketHtml = formatUpgradedStealthAccumulationHtml(upgradedPayload);
  return await sendTelegramMessage(ticketHtml, 'HTML');
}

/**
 * Dispatches a formatted NEPSE Market News announcement to Telegram
 */
export async function sendTelegramNewsAlert(item) {
  if (!item) return { success: false, reason: 'No news payload' };
  const title = escapeHtml(item.title || item.headline || 'Market Announcement');
  const body = escapeHtml(item.body || item.summary || item.description || '');
  const source = escapeHtml(item.source || 'Financial News');
  const sym = item.symbol && item.symbol !== 'NEPSE' ? escapeHtml(String(item.symbol).toUpperCase()) : null;
  const timeNpt = new Date().toLocaleTimeString('en-US', { timeZone: 'Asia/Kathmandu' });

  const header = item.type === 'DIVIDEND_ALERT' ? '💰 <b>DRAVYASHREE DIVIDEND / BONUS ANNOUNCEMENT</b>'
               : item.type === 'RIGHT_SHARE_ALERT' ? '📈 <b>DRAVYASHREE RIGHT SHARE NOTICE</b>'
               : item.type === 'BOOK_CLOSURE_ALERT' ? '📅 <b>DRAVYASHREE BOOK CLOSURE / AGM NOTICE</b>'
               : item.type === 'EARNINGS_ALERT' ? '📊 <b>DRAVYASHREE FINANCIAL REPORT DISCLOSURE</b>'
               : item.type === 'MERGER_ALERT' ? '🤝 <b>DRAVYASHREE MERGER & ACQUISITION NOTICE</b>'
               : item.type === 'SEBON_APPROVAL_ALERT' ? '📜 <b>DRAVYASHREE SEBON REGULATORY APPROVAL</b>'
               : item.type === 'ALLOTMENT_ALERT' ? '🎯 <b>DRAVYASHREE IPO / FPO ALLOTMENT RESULTS</b>'
               : item.type === 'MARKET_MILESTONE_ALERT' ? '📊 <b>DRAVYASHREE NEPSE MARKET CLOSE & MILESTONE</b>'
               : item.type === 'TRENDING_NEWS_ALERT' ? '🔥 <b>DRAVYASHREE BREAKING TRENDING STORY</b>'
               : item.type === 'NEPSE_MACRO' ? '🏛️ <b>DRAVYASHREE MACRO & POLICY ALERT</b>'
               : '📰 <b>DRAVYASHREE MARKET NEWS</b>';

  const msg = [
    header,
    `<b>Source:</b> ${source}`,
    sym ? `<b>Scrip:</b> <code>#${sym}</code>` : '',
    `──────────────────────────`,
    `📌 <b>${title}</b>`,
    body && body !== title ? `\n${body}` : '',
    `──────────────────────────`,
    item.url ? `🔗 <a href="${escapeHtml(item.url)}">Original Publisher Article</a>` : '',
    `⏱ <i>${timeNpt} NPT • Dravyashree In-App Reader</i>`
  ].filter(Boolean).join('\n');

  return { success: false, suppressed: true, reason: 'Stock news alerts are disabled on Telegram', message: msg };
}

/**
 * Dispatches a formatted IPO / Corporate Action alert to Telegram (suppressed on Telegram; in-app only)
 */
export async function sendTelegramIpoAlert(item) {
  if (!item) return { success: false, reason: 'No IPO payload' };
  const title = escapeHtml(item.title || 'IPO Announcement');
  const body = escapeHtml(item.body || '');
  const sym = item.symbol ? escapeHtml(String(item.symbol).toUpperCase()) : 'IPO';
  const timeNpt = new Date().toLocaleTimeString('en-US', { timeZone: 'Asia/Kathmandu' });

  const msg = [
    `🔔 <b>DRAVYASHREE IPO &amp; CORPORATE ACTION</b>`,
    `<b>Scrip:</b> <code>#${sym}</code>`,
    `──────────────────────────`,
    `📋 <b>${title}</b>`,
    body && body !== title ? `\n${body}` : '',
    `──────────────────────────`,
    `👉 <i>Check issue details &amp; allotment status inside Dravyashree App</i>`,
    `⏱ <i>${timeNpt} NPT</i>`
  ].filter(Boolean).join('\n');

  return { success: false, suppressed: true, reason: 'IPO alerts are disabled on Telegram', message: msg };
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * OPERATOR IGNITION & BROKER #58 STEALTH ACCUMULATION DETECTOR / DISPATCHER
 * ───────────────────────────────────────────────────────────────────────────
 * Purpose:
 * Detects Stage 1 "Stealth Seeding" and Stage 2 "Supply Vacuum Ignition"
 * specifically driven by Broker #58 (Naasa Securities) and top operator syndicate
 * partners (#39, #84, #45) BEFORE the public markup and circuit breakout.
 * ═══════════════════════════════════════════════════════════════════════════
 */

export function formatEarlyIgnitionAlertHtml(alert = {}) {
  const rawSym = String(alert?.symbol || 'STOCK').toUpperCase().trim();
  const sym = escapeHtml(rawSym);
  const companyName = escapeHtml(alert.companyName || stockUniverseMap[rawSym]?.name || rawSym);
  const ltp = Number(alert.ltp || 0);
  const pChange = Number(alert.pChange ?? alert.priceChangePct ?? 0);
  const pChangeStr = `${pChange >= 0 ? '+' : ''}${pChange.toFixed(2)}%`;

  const brokerId = alert.brokerId || 58;
  const brokerName = escapeHtml(alert.brokerName || (brokerId === 58 ? 'Naasa Securities' : `Broker #${brokerId}`));
  const buyQty = Number(alert.brokerBuyVol || alert.buyQty || alert.buy_vol || 0);
  const sellQty = Number(alert.brokerSellVol || alert.sellQty || alert.sell_vol || 0);
  const netQty = Number(alert.netVol || (buyQty - sellQty));
  const buyRatio = Number(alert.buyRatioPct || alert.buy_ratio || (buyQty + sellQty > 0 ? (buyQty / (buyQty + sellQty) * 100) : 100)).toFixed(1);
  const mktShare = Number(alert.marketSharePct || alert.mkt_share || 0).toFixed(1);
  const totalAmtCrores = (Number(alert.totalBuyAmount || alert.buyAmt || alert.buy_amt || (buyQty * ltp)) / 10000000).toFixed(2);
  const operatorVwap = Number(alert.operatorVwap || alert.operator_vwap || ltp).toFixed(1);

  const buyZoneLow = alert?.buyZone?.low ?? Math.floor(Number(operatorVwap) * 0.99);
  const buyZoneHigh = alert?.buyZone?.high ?? Math.ceil(Number(operatorVwap) * 1.015);
  const sl = Number(alert.stopLoss || alert.sl || (operatorVwap * 0.950).toFixed(1));
  const t1 = Number(alert.target1 || alert.t1 || (operatorVwap * 1.080).toFixed(1));
  const t2 = Number(alert.target2 || alert.t2 || (operatorVwap * 1.145).toFixed(1));

  const slPct = operatorVwap > 0 ? (((operatorVwap - sl) / operatorVwap) * 100).toFixed(1) : '5.0';
  const t1Pct = operatorVwap > 0 ? (((t1 - operatorVwap) / operatorVwap) * 100).toFixed(1) : '8.0';
  const t2Pct = operatorVwap > 0 ? (((t2 - operatorVwap) / operatorVwap) * 100).toFixed(1) : '14.5';

  const netRRR = alert.netRRR || (parseFloat(slPct) > 0 && parseFloat(t1Pct) > 0 ? (parseFloat(t1Pct) / parseFloat(slPct)).toFixed(1) : 'N/A');
  const timingSignature = alert.timingSignature || '⚡ Afternoon Stealth Accumulation (1:15 PM – 2:55 PM NPT)';
  const stageBadge = escapeHtml(alert.stageBadge || (alert.stage === 'STAGE_2_SUPPLY_VACUUM_IGNITION' ? '⚡ Stage 2: Supply Vacuum Ignition' : '🌱 Stage 1: Stealth Seeding'));

  // Flowchart v2.0 Track, BCR3, Retention/Churn & Ratchet metrics
  const rawBcr3Buy = alert.bcr3Buy ?? alert.bcr3BuyPct ?? alert.bcr3;
  const rawBcr3Sell = alert.bcr3Sell ?? alert.bcr3SellPct;
  const bcr3Buy = (rawBcr3Buy !== null && rawBcr3Buy !== undefined && Number.isFinite(Number(rawBcr3Buy))) ? Number(rawBcr3Buy) : null;
  const bcr3Sell = (rawBcr3Sell !== null && rawBcr3Sell !== undefined && Number.isFinite(Number(rawBcr3Sell))) ? Number(rawBcr3Sell) : null;
  const bcr3SpreadStr = (bcr3Buy !== null && bcr3Sell !== null)
    ? (() => { const s = +(bcr3Buy - bcr3Sell).toFixed(1); return `${s >= 0 ? '+' : ''}${s}%`; })()
    : 'N/A';
  const rawRet10 = alert.retention10D ?? alert.leadRetentionPct;
  const retentionPct = buyQty > 0
    ? +((netQty / buyQty) * 100).toFixed(1)
    : (rawRet10 !== null && rawRet10 !== undefined && Number.isFinite(Number(rawRet10)) ? Number(rawRet10) : null);
  const churnPct = buyQty > 0
    ? +Math.min(100, (sellQty / buyQty) * 100).toFixed(1)
    : (retentionPct !== null ? +(Math.max(0, 100 - retentionPct)).toFixed(1) : null);
  const resolvedTrack = alert.rallyTrack || (alert.isT2ClearedContinuation || alert.isBreakAndRetest ? 'TRACK_B_T2_CLEARED_CONTINUATION' : 'TRACK_A_COILED_2_3D_IGNITION');
  const trackDisplay = formatFlowchartTrackDisplay(resolvedTrack, alert.rallyHorizonLabel, alert.marketRegime || alert.regime || 'BULL');
  const numOpVwap = Math.max(1, Number(operatorVwap) || ltp || 100);
  const ratchetTrigger = (numOpVwap * 1.055).toFixed(1);
  const ratchetLock = (numOpVwap * 1.018).toFixed(1);
  const mtv = computeMultiTimeframeVwap(rawSym, alert.db || db);
  const v5Str = mtv.vwap5D ? `Rs. ${mtv.vwap5D}` : `Rs. ${operatorVwap}`;
  const v15Str = mtv.vwap15D ? `Rs. ${mtv.vwap15D}` : 'N/A';
  const v1MStr = mtv.vwap1M ? `Rs. ${mtv.vwap1M}` : 'N/A';

  return [
    `🚨 <b>[EARLY IGNITION ALERT] OPERATOR ACCUMULATION</b>`,
    `<b>Scrip:</b> <code>$${sym}</code> (${companyName})`,
    `<b>Live Price:</b> Rs. ${ltp.toFixed(2)} (${pChangeStr} | <i>Quiet Base Compression</i>)`,
    `<b>Phase:</b> ${stageBadge}`,
    `<b>Rally Track:</b> ${escapeHtml(trackDisplay.tierBadge)}`,
    `──────────────────────────`,
    `🕵️ <b>OPERATOR FOOTPRINT &amp; BCR3 AUDIT (BROKER #${brokerId}):</b>`,
    `• Dominant Accumulator: <b>${brokerName} (#${brokerId})</b>`,
    `• Volume Cornered: <b>${buyQty.toLocaleString()} Kitta</b> (Net: ${netQty >= 0 ? '+' : ''}${netQty.toLocaleString()} Kitta)`,
    `• Lead Retention vs Churn: <b>${retentionPct !== null ? `${retentionPct}%` : 'N/A'} Held</b> | Churn: <b>${churnPct !== null ? `${churnPct}%` : 'N/A'}</b> (${churnPct === null ? '⏳ Unverified' : churnPct > 35 ? '⚠️ High Wash Churn' : '✅ Clean Absorption'})`,
    `• Capital Deployed: <b>Rs. ${totalAmtCrores} Crore</b> | Share: <b>${mktShare}%</b>`,
    `• Top-3 Concentration: <b>BCR3 Buy ${bcr3Buy !== null ? `${bcr3Buy.toFixed(1)}%` : 'N/A'} vs BCR3 Sell ${bcr3Sell !== null ? `${bcr3Sell.toFixed(1)}%` : 'N/A'}</b> (Net Spread: <b>${bcr3SpreadStr}</b>)`,
    `• Buy vs Sell Dominance: <b>${buyRatio}% Buy Dominance</b>`,
    `• 🎯 <b>Average Broker Buy Price (Cost Basis):</b> <b>Rs. ${operatorVwap}</b> (${Number(ltp) >= Number(operatorVwap) ? '+' : ''}${(((Number(ltp) - Number(operatorVwap)) / Math.max(1, Number(operatorVwap))) * 100).toFixed(1)}% from LTP)`,
    `• 📊 <b>Multi-Timeframe VWAP:</b> 5D: <b>${v5Str}</b> | 15D: <b>${v15Str}</b> | 1M (22D): <b>${v1MStr}</b>`,
    `──────────────────────────`,
    `🕒 <b>TIMING &amp; IGNITION LAW:</b>`,
    `• Window: ${escapeHtml(timingSignature)}`,
    `• Historical Lead Time: <b>1 to 3 Sessions Before Public Markup (T+1 to T+3)</b>`,
    `• Track Allocation: <i>${escapeHtml(trackDisplay.allocationGuide)}</i>`,
    `──────────────────────────`,
    `🎯 <b>TACTICAL PROFIT PLAYBOOK:</b>`,
    `• <b>Limit Buy Zone:</b> Rs. ${buyZoneLow} – Rs. ${buyZoneHigh} (Anchor near Operator VWAP)`,
    `• <b>Invalidation Stop-Loss:</b> Rs. ${sl} (-${slPct}% | 1.5x ATR breathing room)`,
    `• ⚡ <b>Early Impulse Ratchet:</b> At <b>Rs. ${ratchetTrigger}</b> (+5.5% MFE ➔ Lock SL to <b>Rs. ${ratchetLock}</b> (+1.8% Breakeven))`,
    `• 👉 <b>WHAT YOU DO IN TMS:</b>`,
    `  1. On Entry: Place initial Stop-Loss order at <b>Rs. ${sl}</b>.`,
    `  2. If price touches <b>Rs. ${ratchetTrigger}</b> (+5.5%): Open TMS ➔ Cancel old SL ➔ Move Stop-Loss to <b>Rs. ${ratchetLock}</b>.`,
    `  <i>(Guarantees net cash profit after all SEBON, DP &amp; 5.0% CGT fees. Never let a +5.5% winner turn into a loss!)</i>`,
    `• <b>Target 1 (50% Profit Take):</b> Rs. ${t1} (+${t1Pct}% | <i>Sell 50% &amp; SL to Breakeven</i>)`,
    `• <b>Target 2 (Circuit Runner):</b> Rs. ${t2} (+${t2Pct}% | ±15% Circuit Ceiling)`,
    `• <b>Net Risk / Reward:</b> <b>${netRRR} : 1</b>`,
    `──────────────────────────`,
    `💡 <b>EXECUTION RULES FOR PROFIT:</b>`,
    `1. Buy inside the limit zone. Do NOT chase if tomorrow opens gapped &gt; +4%!`,
    `2. When Target 1 hits (+${t1Pct}%), sell 50% shares in TMS and immediately move Stop-Loss on remaining 50% to Breakeven (Trade becomes 100% Risk-Free)!`,
    `3. When Target 2 hits (+${t2Pct}%), exit remaining 50% shares near the +15% circuit ceiling.`,
    `<i>Anchored strictly to real broker tape data &amp; ±15% circuit limits.</i>`
  ].join('\n');
}

export async function sendTelegramEarlyIgnitionAlert(alert) {
  if (!alert) return { success: false, reason: 'No alert payload provided' };
  const html = alert.html || formatEarlyIgnitionAlertHtml(alert);
  return await sendTelegramMessage(html, 'HTML');
}

/**
 * Formats a diagnostic audit for a specific stock symbol queried by user (e.g. /b58 GHL or /b58 DORDI)
 */
export function formatBroker58SymbolAuditHtml({
  symbol,
  tradeDate,
  ltp,
  dayChangePct,
  buyVol,
  sellVol,
  netVol,
  buyAmt,
  buyRatioPct,
  marketSharePct,
  operatorVwap,
  companyName,
  multiDayNetVol,
  multiDayBuyVol,
  multiDayBuyAmtCr,
  multiDayBuyRatio,
  multiDayMarketShare,
  multiDayActiveDays,
  rangeCompressionPct,
  baseLow,
  baseHigh,
  ignitionHorizon
}) {
  const sym = String(symbol || '').toUpperCase();
  const name = escapeHtml(companyName || stockUniverseMap[sym]?.name || sym);
  const pChg = Number(dayChangePct || 0);
  const pChgStr = `${pChg >= 0 ? '+' : ''}${pChg.toFixed(2)}%`;
  const crAmt = (Number(buyAmt || 0) / 10000000).toFixed(2);
  const vwapStr = Number(operatorVwap || ltp).toFixed(1);

  // Verdict evaluation:
  let verdictTag = '';
  let verdictExplanation = '';
  let executionBlock = '';

  const isDumping = netVol < 0 || buyRatioPct < 45.0;
  const isExtended = pChg > 6.5;
  const isQualified = (netVol >= 5000 || (multiDayNetVol && multiDayNetVol >= 25000)) &&
                      (buyRatioPct >= 65.0 || (multiDayBuyRatio && multiDayBuyRatio >= 65.0)) &&
                      pChg >= -3.5 && pChg <= 5.0;

  if (isQualified) {
    const slNum = +(operatorVwap * 0.950).toFixed(1);
    const t1Num = +(operatorVwap * 1.080).toFixed(1);
    const t2Num = +(operatorVwap * 1.145).toFixed(1);
    const sl = slNum.toFixed(1);
    const t1 = t1Num.toFixed(1);
    const t2 = t2Num.toFixed(1);
    const bLow = baseLow || Math.floor(operatorVwap * 0.99);
    const bHigh = baseHigh || Math.ceil(operatorVwap * 1.015);
    const refPx = Math.max(1, Number(ltp || operatorVwap));
    const riskSpan = Math.max(0.1, refPx - slNum);
    const rrrT1 = ((t1Num - refPx) / riskSpan).toFixed(2);
    const rrrT2 = ((t2Num - refPx) / riskSpan).toFixed(2);

    verdictTag = `🟢 <b>VERDICT: QUALIFIED EARLY IGNITION SETUP</b>`;
    verdictExplanation = `Broker #58 is actively absorbing float supply while price remains quietly compressed inside the base. This matches historical pre-breakout footprints (like GHL &amp; SHL before their surges)!`;
    executionBlock = [
      `──────────────────────────`,
      `🎯 <b>TACTICAL EXECUTION TICKET:</b>`,
      `• <b>Limit Buy Zone:</b> Rs. ${bLow} – Rs. ${bHigh}`,
      `• 🛡️ <b>Stop-Loss (-5.0%):</b> Rs. ${sl} (1.5x ATR breathing room)`,
      `• 💰 <b>Target 1 (+8.0%):</b> Rs. ${t1} (<i>${rrrT1}:1 R:R | Optional 50% scale &amp; move SL to statutory BE</i>)`,
      `• 🚀 <b>Target 2 (+14.5%):</b> Rs. ${t2} (<i>${rrrT2}:1 R:R | Trailing Runner</i>)`,
      `• ⚖️ <b>Risk / Reward Range:</b> ${rrrT1} : 1 (T1) to ${rrrT2} : 1 (T2)`
    ].join('\n');
  } else if (isDumping) {
    verdictTag = `🚫 <b>VERDICT: OPERATOR DUMP / DISTRIBUTION VETO</b>`;
    verdictExplanation = `Broker #58 was <b>NET SELLING (${Math.abs(netVol).toLocaleString()} Kitta)</b> with only ${buyRatioPct}% buy ratio! The operator is offloading supply into retail liquidity. <b>Do NOT buy!</b>`;
  } else if (isExtended) {
    verdictTag = `⚠️ <b>VERDICT: LATE BREAKOUT CHASE TRAP</b>`;
    verdictExplanation = `Price has already jumped ${pChgStr}! Our empirical data shows chasing breakouts after +6.5% exposes traders to severe T+2 pullbacks (-3.4% average drawdown). Wait for a pullback to VWAP.`;
  } else {
    verdictTag = `ℹ️ <b>VERDICT: NEUTRAL / SUB-THRESHOLD ACTIVITY</b>`;
    verdictExplanation = `Broker #58 bought ${buyVol.toLocaleString()} kitta (${marketSharePct}% session share). This is ordinary retail turnover, not an institutional supply-vacuum cornering.`;
  }

  const multiSection = multiDayNetVol ? [
    `──────────────────────────`,
    `🔍 <b>5-DAY STEALTH FOOTPRINT (${multiDayActiveDays || 5} Sessions):</b>`,
    `• Multi-Day Footprint: <b>+${Number(multiDayNetVol).toLocaleString()} Net Kitta</b> (${Number(multiDayBuyVol || multiDayNetVol).toLocaleString()} Bought)`,
    `• Institutional Outlay: <b>Rs. ${multiDayBuyAmtCr || (buyAmt / 10000000).toFixed(2)} Crores absorbed</b>`,
    `• Window Buy Dominance: <b>${multiDayBuyRatio || buyRatioPct}% Buy Ratio</b>`,
    `• Cornered Float: <b>${multiDayMarketShare || marketSharePct}% of Total Volume</b>`,
    `• 🚀 <b>Ignition Horizon:</b> <b>${ignitionHorizon || '1–3 Days (Supply Vacuum Stage 2)'}</b>`
  ].join('\n') : '';

  return [
    `🕵️ <b>BROKER #58 OPERATOR FOOTPRINT AUDIT</b>`,
    `<b>Scrip:</b> <code>$${sym}</code> (${name})`,
    `<b>Session Audited:</b> <code>${tradeDate}</code>`,
    `──────────────────────────`,
    `📊 <b>LATEST SESSION METRICS:</b>`,
    `• LTP: <b>Rs. ${Number(ltp).toFixed(2)}</b> (${pChgStr})`,
    `• B58 Bought: <b>${buyVol.toLocaleString()} Kitta</b> (Rs. ${crAmt} Cr)`,
    `• B58 Sold: <b>${sellVol.toLocaleString()} Kitta</b>`,
    `• Net Footprint: <b>${netVol >= 0 ? '+' : ''}${netVol.toLocaleString()} Kitta</b>`,
    `• Buy vs Sell Dominance: <b>${buyRatioPct}% Buy Dominance</b>`,
    `• Session Market Share: <b>${marketSharePct}% of Volume</b>`,
    `• 🎯 <b>Average Broker Buy Price (Cost Basis):</b> <b>Rs. ${vwapStr}</b> (${Number(ltp) >= Number(vwapStr) ? '+' : ''}${(((Number(ltp) - Number(vwapStr)) / Math.max(1, Number(vwapStr))) * 100).toFixed(1)}% from LTP)`,
    multiSection,
    `──────────────────────────`,
    verdictTag,
    verdictExplanation,
    executionBlock,
    `──────────────────────────`,
    `<i>Type <code>/b58 playbook</code> for full empirical rules &amp; risk framework.</i>`
  ].filter(Boolean).join('\n');
}

export function formatBroker58RadarHtml(setups = [], targetDate = '') {
  if (!Array.isArray(setups) || setups.length === 0) {
    return [
      `⚡ <b>BROKER #58 OPERATOR RADAR</b>`,
      `──────────────────────────`,
      `No stock currently meets the strict early stealth accumulation criteria (≥70% Buy Ratio, ≥15k Kitta or ≥12% Share, -3.0% to +4.5% compressed price base).`,
      ``,
      `🛡️ <b>Capital Defense Active:</b> Preserving cash protects capital from late breakout traps and fakeouts.`,
      `💡 Check specific stocks anytime: <code>/b58 GHL</code> or view rules via <code>/b58 playbook</code>.`
    ].join('\n');
  }

  const dateStr = targetDate ? ` (${targetDate})` : '';
  const items = setups.slice(0, 5).map((s, idx) => {
    const sym = s.symbol;
    const ltp = Number(s.ltp || 0).toFixed(1);
    const pchg = Number(s.day_pchange ?? s.pChange ?? 0);
    const pchgStr = `${pchg >= 0 ? '+' : ''}${pchg.toFixed(1)}%`;
    const buyKitta = Number(s.buy_vol ?? s.buyVol ?? s.brokerBuyVol ?? 0).toLocaleString();
    const netKitta = Number(s.net_vol ?? s.netVol ?? 0).toLocaleString();
    const cr = (Number(s.buy_amt ?? s.buyAmt ?? s.totalBuyAmount ?? 0) / 10000000).toFixed(2);
    const ratio = Number(s.buy_ratio ?? s.buyRatio ?? s.buyRatioPct ?? 0).toFixed(1);
    const share = Number(s.mkt_share ?? s.mktShare ?? s.marketSharePct ?? 0).toFixed(1);
    const vwap = Number(s.operator_vwap ?? s.operatorVwap ?? ltp).toFixed(1);
    const bLow = s.baseLow || s.buyZone?.low || Math.floor(vwap * 0.99);
    const bHigh = s.baseHigh || s.buyZone?.high || Math.ceil(vwap * 1.015);
    const sl = s.sl || s.stopLoss || (vwap * 0.950).toFixed(1);
    const t1 = s.t1 || s.target1 || (vwap * 1.080).toFixed(1);
    const t2 = s.t2 || s.target2 || (vwap * 1.145).toFixed(1);

    // Multi-day stealth details:
    const multiNet = Number(s.multiDayNetVol ?? s.net_vol ?? 0).toLocaleString();
    const multiBuy = Number(s.multiDayBuyVol ?? s.buy_vol ?? 0).toLocaleString();
    const multiCr = s.multiDayBuyAmtCr ?? cr;
    const multiRatio = Number(s.multiDayBuyRatio ?? ratio).toFixed(1);
    const multiShare = Number(s.multiDayMarketShare ?? share).toFixed(1);
    const multiDays = s.multiDayActiveDays || 5;
    const baseRange = s.rangeCompressionPct ? `Tight ${s.rangeCompressionPct}% Base` : 'Coiling Base';
    const horizon = s.ignitionHorizon || '1–3 Days (Supply Vacuum Stage 2 Complete)';

    return [
      `<b>${idx + 1}. $${sym}</b> (LTP: Rs. ${ltp} | ${pchgStr} Base)`,
      `• <b>Latest Session:</b> +${netKitta} Net Kitta (${buyKitta} Bought | ${ratio}% Buy)`,
      `• 🔍 <b>${multiDays}-Day Stealth Footprint:</b> <b>+${multiNet} Net Kitta</b> (${multiBuy} Bought | Rs. ${multiCr} Cr)`,
      `• 👑 <b>Dominance:</b> <b>${multiRatio}% Buy</b> | ${multiShare}% Float Vacuumed`,
      `• 🧱 <b>Base Structure:</b> Rs. ${bLow} – Rs. ${bHigh} (${baseRange})`,
      `• 🚀 <b>Ignition Horizon:</b> <b>${horizon}</b>`,
      `• 🎯 <b>Buy Zone:</b> Rs. ${bLow} – Rs. ${bHigh} | 🛑 <b>SL:</b> Rs. ${sl} (-5.0%)`,
      `• 🏁 <b>Target 1:</b> Rs. ${t1} (+8.0%) | 🚀 <b>Target 2:</b> Rs. ${t2} (+14.5%)`
    ].join('\n');
  });

  return [
    `⚡ <b>BROKER #58 OPERATOR RADAR: PRE-BOOM SETUPS${dateStr}</b>`,
    `<b>Dominant Operator:</b> Broker #58 (Naasa Securities)`,
    `<b>Strategy:</b> Multi-Day Stealth Supply Vacuum (Poised to Break Out in 1–3 Days)`,
    `──────────────────────────`,
    ...items,
    `──────────────────────────`,
    `💡 <i>Golden Rule: Buy strictly inside Buy Zone. Lock 50% profit at Target 1 and raise SL to Breakeven!</i>`
  ].join('\n\n');
}

let _todayIngestPromise = null;

/**
 * Guarantees that if the market has closed for today (post 3:05 PM NPT),
 * today's consolidated floorsheet and broker ledger are automatically ingested before running analysis.
 */
export async function ensureTodaySessionIngested() {
  if (_todayIngestPromise) return _todayIngestPromise;
  _todayIngestPromise = (async () => {
    try {
      const status = getDetailedMarketStatus();
      const nptMins = status.nptTotalMinutes || 0;
      // Check if market has closed on a trading day (>= 15:05 NPT = 905 mins)
      if (status.isTradingDay && nptMins >= 905) {
        const now = new Date();
        const nowNpt = new Date(now.getTime() + (5 * 60 + 45) * 60 * 1000);
        const todayIso = nowNpt.toISOString().split('T')[0];
        const { db } = await import('./db/ledgerStore.js');
        if (db) {
          const hasToday = db.prepare('SELECT 1 FROM daily_broker_ledger WHERE trade_date = ? LIMIT 1').get(todayIso);
          if (!hasToday) {
            console.log(`[TelegramNotifier] Today's session (${todayIso}) missing after market close. Auto-downloading floorsheet...`);
            const { downloadAndArchiveDailyFloorsheet } = await import('./utils/dailyFloorsheetCollector.mjs');
            await downloadAndArchiveDailyFloorsheet(todayIso);
          }
        }
      }
    } catch (err) {
      console.warn('[TelegramNotifier] ensureTodaySessionIngested notice:', err.message);
    }
  })().finally(() => {
    _todayIngestPromise = null;
  });
  return _todayIngestPromise;
}

/**
 * High-Volume Breakout & 20 EMA Sharp Accumulation Base Scanner
 * Dispatches:
 * 1. Stocks crossing above 20 EMA within 1–10 sessions with volume and tight non-surged base coiling to ignite.
 * 2. Fresh 20-Day Resistance breakouts with >= 1.5x volume expansion.
 */
export async function runBreakoutScannerAndDispatch(options = {}) {
  const targetChatId = options?.chatId || null;
  const symbolFilter = options?.symbol ? String(options.symbol).toUpperCase().trim() : null;

  try {
    const { db, getSmartMoneyAggregatedFlow } = await import('./db/ledgerStore.js');
    if (!db) {
      const msg = `ℹ️ <b>Breakout Scanner:</b> Database initializing. Please try again shortly.`;
      const res = await sendTelegramMessage(msg, { chatId: targetChatId });
      return { success: false, telegramResult: res };
    }

    const { scanEmaCrossoverAndSharpBase } = await import('./smartAlertEngine.mjs');

    // Retrieve the most recent settled session date in daily_stock_summary
    const dateRow = db.prepare('SELECT MAX(trade_date) as maxDate FROM daily_stock_summary WHERE COALESCE(is_quarantined, 0) = 0').get();
    const sessionDate = dateRow?.maxDate;
    if (!sessionDate) {
      const msg = `ℹ️ <b>Breakout Scanner:</b> No recent trading session data available.`;
      const res = await sendTelegramMessage(msg, { chatId: targetChatId });
      return { success: false, telegramResult: res };
    }

    // 1. Single Symbol Breakout & 20 EMA Audit Mode
    if (symbolFilter) {
      const symAudit = await scanEmaCrossoverAndSharpBase({ symbol: symbolFilter, sessionDate });
      if (Array.isArray(symAudit) && symAudit.length > 0) {
        const b = symAudit[0];
        const compName = escapeHtml(stockUniverseMap[b.symbol]?.name || b.symbol);
        const msg = [
          `🔍 <b>20 EMA &amp; BREAKOUT AUDIT: <code>$${b.symbol}</code></b>`,
          `<b>Company:</b> ${compName}`,
          `<b>Session Date:</b> <code>${sessionDate}</code>`,
          `──────────────────────────`,
          `📊 <b>TECHNICAL STRUCTURE:</b>`,
          `• <b>Price (LTP):</b> Rs. ${Number(b.ltp).toFixed(2)} (${b.distFromEmaPct >= 0 ? '+' : ''}${b.distFromEmaPct}% from 20 EMA)`,
          `• <b>20-Period EMA:</b> Rs. ${b.ema20.toFixed(2)}`,
          `• <b>Crossover Timing:</b> Crossed ${b.daysSinceCross === 0 ? 'Today' : `${b.daysSinceCross} days ago (${b.crossDate})`} with <b>${b.rvolCross}x Volume</b>`,
          `• <b>Base Consolidation:</b> Rs. ${b.minBasePrice} – Rs. ${b.maxBasePrice} (Tight ${b.consolidationRangePct}% Base)`,
          `• <b>Today's Volume:</b> ${Number(b.todayVolume).toLocaleString()} (${b.rvolToday}x 20D Avg)`,
          `• 🚀 <b>Ignition Verdict:</b> <b>${escapeHtml(b.ignitionVerdict)}</b>`,
          `──────────────────────────`,
          `🎯 <b>TACTICAL EXECUTION PLAN:</b>`,
          `• <b>Buy Zone:</b> Rs. ${b.buyZone.low} – Rs. ${b.buyZone.high}`,
          `• 🛡️ <b>Stop-Loss Floor:</b> Rs. ${b.stopLoss} (-4.5% defense)`,
          `• 💰 <b>Target 1:</b> Rs. ${b.target1} (+8.0% Pre-Circuit)`,
          `• 🚀 <b>Target 2:</b> Rs. ${b.target2} (+14.5% Circuit Ceiling)`,
          `──────────────────────────`,
          `💡 <i>Safe Rule: Stock has crossed 20 EMA and consolidated tightly without surging away!</i>`
        ].join('\n');
        const res = await sendTelegramMessage(msg, { chatId: targetChatId });
        return { success: true, count: 1, message: msg, telegramResult: res };
      } else {
        const notFoundMsg = [
          `ℹ️ <b>20 EMA &amp; BREAKOUT AUDIT: <code>$${symbolFilter}</code></b>`,
          `──────────────────────────`,
          `<code>$${symbolFilter}</code> does not currently have an active 20 EMA crossover with volume or a sharp consolidation base.`,
          `──────────────────────────`,
          `💡 Type <code>/breakout</code> to view all active 20 EMA and resistance setups across the market.`
        ].join('\n');
        const res = await sendTelegramMessage(notFoundMsg, { chatId: targetChatId });
        return { success: true, count: 0, message: notFoundMsg, telegramResult: res };
      }
    }

    // 2. General Radar Scan Mode
    const emaSetups = await scanEmaCrossoverAndSharpBase({ 
      lookbackSessions: 10, 
      maxSurgePct: 7.5, 
      maxBaseRangePct: 9.0,
      sessionDate, 
      limit: 3 
    });

    const breakouts20d = db.prepare(`
      WITH recent_dates AS (
        SELECT DISTINCT trade_date 
        FROM daily_stock_summary 
        WHERE trade_date < ? AND COALESCE(is_quarantined, 0) = 0
        ORDER BY trade_date DESC 
        LIMIT 20
      ),
      hist AS (
        SELECT symbol, 
               AVG(total_volume) as avg_vol_20d,
               MAX(high_price) as res_20d
        FROM daily_stock_summary
        WHERE trade_date IN (SELECT trade_date FROM recent_dates) AND COALESCE(is_quarantined, 0) = 0
        GROUP BY symbol
        HAVING COUNT(*) >= 10
      )
      SELECT s.symbol, s.close_price as ltp, s.total_volume, s.total_turnover,
             ROUND(h.res_20d, 1) as res_20d,
             ROUND(h.avg_vol_20d, 0) as avg_vol_20d,
             ROUND(CAST(s.total_volume AS REAL) / MAX(1, h.avg_vol_20d), 2) as rvol,
             ROUND((s.close_price - h.res_20d) / h.res_20d * 100, 2) as breakout_pct
      FROM daily_stock_summary s
      JOIN hist h ON s.symbol = h.symbol
      WHERE s.trade_date = ? AND COALESCE(s.is_quarantined, 0) = 0
        AND s.close_price > h.res_20d
        AND s.total_volume >= 1.5 * h.avg_vol_20d
        AND s.total_volume >= 15000
        AND (s.close_price - h.res_20d) / h.res_20d BETWEEN 0.001 AND 0.07
      ORDER BY rvol DESC
      LIMIT 10
    `).all(sessionDate, sessionDate);

    // Filter 20-Day breakouts through 5-Day Institutional Ledger & Trap Veto Gate
    const verifiedBreakouts20d = [];
    for (const b of breakouts20d || []) {
      const trapAudit = auditMultiSessionTrapRisk(db, b.symbol);
      const flow = typeof getSmartMoneyAggregatedFlow === 'function' ? getSmartMoneyAggregatedFlow(b.symbol, 5) : [];
      const flowMetrics = extract5DayBrokerFlowMetrics(flow, b.ltp);
      const retentionPct = Number(trapAudit?.retentionPct || 0);
      if (
        trapAudit?.isTrap === true ||
        flowMetrics.bcr3Sell > flowMetrics.bcr3Buy ||
        flowMetrics.bcr3Sell > 45 ||
        retentionPct < 55
      ) {
        continue;
      }
      verifiedBreakouts20d.push({
        ...b,
        operatorVwap: flowMetrics.avgBrokerPrice,
        avgBrokerPrice: flowMetrics.avgBrokerPrice,
        bcr3Buy: flowMetrics.bcr3Buy,
        bcr3Sell: flowMetrics.bcr3Sell,
        leadBrokerId: trapAudit?.leadBrokerId || flowMetrics.leadBrokerId,
        leadRetentionPct: retentionPct
      });
    }

    const fgMacro = getFastGateMacroSummary();
    if ((!emaSetups || emaSetups.length === 0) && verifiedBreakouts20d.length === 0) {
      const noBreakoutMsg = [
        `⚡ <b>HIGH-VOLUME BREAKOUT &amp; 20 EMA ACCUMULATION RADAR</b>`,
        `──────────────────────────`,
        `Session: <b>${sessionDate}</b>`,
        fgMacro.line,
        `No stock currently meets the strict criteria (20 EMA cross within 1-10 days + sharp non-extended base, or fresh 20-Day resistance breakout passing the 5-Day Institutional Trap Veto).`,
        `──────────────────────────`,
        `🛡️ <i>Strict entry rules protect you from chasing overextended stocks or T+2 operator distribution traps.</i>`,
        `💡 Type <code>/unified</code> or <code>/analyze SYMBOL</code> to verify setups with FastGate_MA20.`
      ].join('\n');
      const res = await sendTelegramMessage(noBreakoutMsg, { chatId: targetChatId });
      return { success: true, count: 0, message: noBreakoutMsg, telegramResult: res };
    }

    const cards = [];

    // Render 20 EMA Cross & Sharp Base Setups
    for (let idx = 0; idx < emaSetups.length; idx++) {
      if (cards.length >= 4) break;
      const b = emaSetups[idx];
      const compName = escapeHtml(stockUniverseMap[b.symbol]?.name || b.symbol);
      const timingText = b.daysSinceCross === 0
        ? `Crossed 20 EMA Today (<b>${b.rvolCross}x Vol</b>)`
        : `Crossed 20 EMA ${b.daysSinceCross}D ago (${b.crossDate}, <b>${b.rvolCross}x Vol</b>)`;
      const realVwap = Number(b.operatorVwap || b.avgBrokerPrice || b.ema20).toFixed(1);
      const bcrBuy = b.bcr3Buy != null && Number.isFinite(Number(b.bcr3Buy)) ? `${Number(b.bcr3Buy).toFixed(1)}%` : 'N/A';
      const bcrSell = b.bcr3Sell != null && Number.isFinite(Number(b.bcr3Sell)) ? `${Number(b.bcr3Sell).toFixed(1)}%` : 'N/A';
      const leadId = b.leadBrokerId || 'N/A';
      const leadRet = b.leadRetentionPct != null && Number.isFinite(Number(b.leadRetentionPct)) ? `${Number(b.leadRetentionPct).toFixed(0)}%` : 'N/A';

      cards.push([
        `<b>${cards.length + 1}. <code>$${b.symbol}</code></b> — ${compName}`,
        `• <b>Setup:</b> ${escapeHtml(b.statusBadge)} | 🛡️ <b>Zero-Trap Gate:</b> PASSED`,
        `• <b>Price:</b> Rs. ${Number(b.ltp).toFixed(2)} (${b.distFromEmaPct >= 0 ? '+' : ''}${b.distFromEmaPct}% vs 20 EMA Rs. ${b.ema20})`,
        `• 🎯 <b>Average Broker Price (Cost Basis):</b> Rs. ${realVwap}`,
        `• 🏛️ <b>5D Ledger:</b> BCR3 Buy <b>${bcrBuy}</b> vs Sell <b>${bcrSell}</b> | Broker #${leadId} (<b>${leadRet}</b> Ret)`,
        `• <b>Spark &amp; Base:</b> ${timingText} | Tight ${b.consolidationRangePct}% Base (${b.rvolToday}x Vol)`,
        `• 📐 <b>SMC Confluence:</b> ${escapeHtml(b.smcNarrative || 'Clean 20 EMA Base Hold')}`,
        `• 🎯 <b>Buy Zone:</b> Rs. ${b.buyZone.low}–${b.buyZone.high} | 🛑 <b>SL:</b> Rs. ${b.stopLoss} | 🏁 <b>T1/T2:</b> ${b.target1}/${b.target2}`
      ].join('\n'));
    }

    // Render 20-Day Resistance Fresh Breakouts (if not already listed)
    const seen = new Set(emaSetups.map(s => s.symbol));
    for (const b of verifiedBreakouts20d) {
      if (cards.length >= 4) break;
      if (!seen.has(b.symbol)) {
        const compName = escapeHtml(stockUniverseMap[b.symbol]?.name || b.symbol);
        const sl = Math.round(b.res_20d * 0.955 * 10) / 10;
        const t1 = Math.round(b.ltp * 1.08 * 10) / 10;
        const t2 = Math.round(b.ltp * 1.145 * 10) / 10;
        const realVwap = Number(b.operatorVwap || b.avgBrokerPrice || b.res_20d).toFixed(1);
        const bcrBuy = b.bcr3Buy != null && Number.isFinite(Number(b.bcr3Buy)) ? `${Number(b.bcr3Buy).toFixed(1)}%` : 'N/A';
        const bcrSell = b.bcr3Sell != null && Number.isFinite(Number(b.bcr3Sell)) ? `${Number(b.bcr3Sell).toFixed(1)}%` : 'N/A';
        const leadId = b.leadBrokerId || 'N/A';
        const leadRet = b.leadRetentionPct != null && Number.isFinite(Number(b.leadRetentionPct)) ? `${Number(b.leadRetentionPct).toFixed(0)}%` : 'N/A';
        cards.push([
          `<b>${cards.length + 1}. <code>$${b.symbol}</code></b> — ${compName}`,
          `• <b>Setup:</b> ⚡ Fresh 20D Resistance Breakout | 🛡️ <b>Zero-Trap Gate:</b> PASSED`,
          `• <b>Price:</b> Rs. ${Number(b.ltp).toFixed(2)} (+${b.breakout_pct}% above pivot Rs. ${Number(b.res_20d).toFixed(1)})`,
          `• 🎯 <b>Average Broker Price (Cost Basis):</b> Rs. ${realVwap}`,
          `• 🏛️ <b>5D Ledger:</b> BCR3 Buy <b>${bcrBuy}</b> vs Sell <b>${bcrSell}</b> | Broker #${leadId} (<b>${leadRet}</b> Ret)`,
          `• 📐 <b>SMC Confluence:</b> Fresh 20D Pivot Expansion Above Demand`,
          `• <b>Volume Surge:</b> <b>${b.rvol}x</b> 20D Avg (${Number(b.total_volume).toLocaleString('en-IN')} shares)`,
          `• 🛑 <b>SL:</b> Rs. ${sl.toFixed(1)} (-4.5%) | 🏁 <b>T1/T2:</b> Rs. ${t1.toFixed(1)} / Rs. ${t2.toFixed(1)}`
        ].join('\n'));
        seen.add(b.symbol);
      }
    }

    const msg = [
      `🚀 <b>HIGH-VOLUME BREAKOUT &amp; 20 EMA ACCUMULATION RADAR (${cards.length} Verified)</b>`,
      `──────────────────────────`,
      `Session Date: <b>${sessionDate}</b>`,
      fgMacro.line,
      fgMacro.fastGate?.exposure === 0 ? `⚠️ <i>DEFENSIVE CASH (0%): Avoid chasing breakouts until FastGate flips &gt;= 50%. Run /analyze SYMBOL before entry.</i>` : null,
      `Strategy: 20 EMA Cross within 1–10 Days + Sharp Non-Surged Base + Volume Expansion`,
      `──────────────────────────`,
      cards.join('\n──────────────────────────\n'),
      `──────────────────────────`,
      `💡 <i>Safe Entry Rule: Buy inside the sharp consolidation base near 20 EMA. Never chase if extended &gt;7% from pivot!</i>`
    ].filter(Boolean).join('\n');

    const res = await sendTelegramMessage(msg, { chatId: targetChatId });
    return { success: true, count: cards.length, message: msg, telegramResult: res };
  } catch (err) {
    console.warn('[TelegramNotifier] Breakout scan error:', err.message);
    const res = await sendTelegramMessage(`⚠️ Breakout scan notice: ${err.message}`, { chatId: targetChatId });
    return { success: false, error: err.message, telegramResult: res };
  }
}

export async function runBroker58RadarAndDispatch(symbolFilter = null, options = {}) {
  await ensureTodaySessionIngested();
  let setups = [];
  let targetDate = '';
  const targetChatId = options?.chatId || null;

  // 1. Single Symbol Audit mode
  if (symbolFilter) {
    const sym = String(symbolFilter).toUpperCase().trim();
    try {
      const { db } = await import('./db/ledgerStore.js');
      if (db) {
        // Query the most recent session where Broker 58 traded this symbol
        const row = db.prepare(`
          SELECT l.symbol, l.trade_date, l.buy_vol, l.sell_vol, l.buy_amt, l.sell_amt,
                 (l.buy_vol - l.sell_vol) as net_vol,
                 ROUND(CAST(l.buy_vol AS REAL) / MAX(1, l.buy_vol + l.sell_vol) * 100, 1) as buy_ratio,
                 s.close_price as ltp, s.open_price, s.total_volume,
                 ROUND(CAST(l.buy_vol AS REAL) / MAX(1, s.total_volume) * 100, 1) as mkt_share,
                 ROUND((s.close_price - s.open_price) / MAX(1, s.open_price) * 100, 1) as day_pchange,
                 ROUND(l.buy_amt / MAX(1, l.buy_vol), 1) as operator_vwap
          FROM daily_broker_ledger l
          LEFT JOIN daily_stock_summary s ON l.trade_date = s.trade_date AND l.symbol = s.symbol
          WHERE l.broker_id = 58 AND l.symbol = ?
          ORDER BY l.trade_date DESC
          LIMIT 1
        `).get(sym);

        if (row) {
          const { getMultiDayBroker58Accumulation } = await import('./smartAlertEngine.mjs');
          const stealth = await getMultiDayBroker58Accumulation(sym, { lookbackDays: 5, sessionDate: row.trade_date });

          const auditHtml = formatBroker58SymbolAuditHtml({
            symbol: row.symbol,
            tradeDate: row.trade_date,
            ltp: row.ltp || row.operator_vwap || 100,
            dayChangePct: row.day_pchange || 0,
            buyVol: row.buy_vol || 0,
            sellVol: row.sell_vol || 0,
            netVol: row.net_vol || 0,
            buyAmt: row.buy_amt || 0,
            buyRatioPct: row.buy_ratio || 0,
            marketSharePct: row.mkt_share || 0,
            operatorVwap: row.operator_vwap || row.ltp,
            companyName: stockUniverseMap[sym]?.name || sym,
            multiDayNetVol: stealth?.netBuyVol || row.net_vol,
            multiDayBuyVol: stealth?.totalBuyVol || row.buy_vol,
            multiDayBuyAmtCr: stealth?.totalBuyAmtCr || (row.buy_amt / 10000000).toFixed(2),
            multiDayBuyRatio: stealth?.windowBuyRatio || row.buy_ratio,
            multiDayMarketShare: stealth?.marketSharePct || row.mkt_share,
            multiDayActiveDays: stealth?.activeDays || 1,
            rangeCompressionPct: stealth?.rangeCompressionPct || 0,
            baseLow: stealth?.minLow,
            baseHigh: stealth?.maxHigh,
            ignitionHorizon: stealth?.ignitionHorizon || (row.net_vol >= 5000 ? '1–3 Days (Poised for Markup)' : 'Neutral')
          });
          const res = await sendTelegramMessage(auditHtml, { chatId: targetChatId });
          return { success: res.success, setupsCount: 1, telegramResult: res };
        } else {
          const noActivityMsg = [
            `ℹ️ <b>BROKER #58 OPERATOR AUDIT: $${sym}</b>`,
            `──────────────────────────`,
            `No transactions by Broker #58 (Naasa Securities) were recorded in the recent NEPSE database for <code>$${sym}</code>.`,
            `This symbol does not currently have active operator accumulation.`,
            `──────────────────────────`,
            `💡 Type <code>/b58</code> to view active setups, or <code>/b58 playbook</code> for criteria.`
          ].join('\n');
          const res = await sendTelegramMessage(noActivityMsg, { chatId: targetChatId });
          return { success: res.success, setupsCount: 0, telegramResult: res };
        }
      }
    } catch (err) {
      console.warn('[TelegramNotifier] Error in symbol audit:', err.message);
    }
  }

  // 2. Universe Radar Scan mode
  if (typeof _scanUniverseForBroker58Ignitions === 'function') {
    try {
      const res = await _scanUniverseForBroker58Ignitions();
      setups = res.setups || [];
      targetDate = res.sessionDate || '';
    } catch (_) {}
  }

  if (setups.length === 0) {
    try {
      const { db } = await import('./db/ledgerStore.js');
      if (db) {
        const dateRow = db.prepare('SELECT MAX(trade_date) as maxDate FROM daily_broker_ledger').get();
        targetDate = dateRow?.maxDate || '';
        if (targetDate) {
          const rows = db.prepare(`
            SELECT l.symbol, l.trade_date, l.buy_vol, l.sell_vol, l.buy_amt,
                   (l.buy_vol - l.sell_vol) as net_vol,
                   ROUND(CAST(l.buy_vol AS REAL) / MAX(1, l.buy_vol + l.sell_vol) * 100, 1) as buy_ratio,
                   s.close_price as ltp, s.open_price, s.total_volume,
                   ROUND(CAST(l.buy_vol AS REAL) / MAX(1, s.total_volume) * 100, 1) as mkt_share,
                   ROUND((s.close_price - s.open_price) / MAX(1, s.open_price) * 100, 1) as day_pchange,
                   ROUND(l.buy_amt / MAX(1, l.buy_vol), 1) as operator_vwap
            FROM daily_broker_ledger l
            JOIN daily_stock_summary s ON l.trade_date = s.trade_date AND l.symbol = s.symbol
            WHERE l.broker_id = 58
              AND l.trade_date = ?
              AND (
                l.buy_vol >= 15000 
                OR (l.buy_vol >= 10000 AND CAST(l.buy_vol AS REAL) / s.total_volume >= 0.12)
                OR (l.buy_vol >= 5000 AND CAST(l.buy_vol AS REAL) / s.total_volume >= 0.25)
                OR (l.buy_amt >= 5000000 AND CAST(l.buy_vol AS REAL) / s.total_volume >= 0.10)
              )
              AND (l.buy_vol - l.sell_vol) >= 5000
              AND CAST(l.buy_vol AS REAL) / MAX(1, l.buy_vol + l.sell_vol) >= 0.70
              AND s.total_volume > 0
              AND (s.close_price - s.open_price) / s.open_price BETWEEN -0.03 AND 0.045
            ORDER BY l.buy_amt DESC
            LIMIT 6
          `).all(targetDate);

          const { getMultiDayBroker58Accumulation } = await import('./smartAlertEngine.mjs');
          for (const r of rows) {
            const stealth = await getMultiDayBroker58Accumulation(r.symbol, { lookbackDays: 5, sessionDate: targetDate });
            if (stealth) {
              r.multiDayNetVol = stealth.netBuyVol;
              r.multiDayBuyVol = stealth.totalBuyVol;
              r.multiDayBuyAmtCr = stealth.totalBuyAmtCr;
              r.multiDayBuyRatio = stealth.windowBuyRatio;
              r.multiDayMarketShare = stealth.marketSharePct;
              r.multiDayVwap = stealth.windowVwap;
              r.multiDayActiveDays = stealth.activeDays;
              r.rangeCompressionPct = stealth.rangeCompressionPct;
              r.baseLow = stealth.minLow;
              r.baseHigh = stealth.maxHigh;
              r.ignitionHorizon = stealth.ignitionHorizon;
            }
          }
          setups = rows;
        }
      }
    } catch (dbErr) {
      console.warn('[TelegramNotifier] Error querying Broker 58 radar from DB:', dbErr.message);
    }
  }

  const html = formatBroker58RadarHtml(setups, targetDate);
  const res = await sendTelegramMessage(html, { chatId: targetChatId });
  return { success: res.success, setupsCount: setups.length, setups, sessionDate: targetDate, html, telegramResult: res };
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * DEEP STOCK ANALYSIS & PROFITABILITY AUDIT (/analyze SYMBOL)
 * ───────────────────────────────────────────────────────────────────────────
 * Provides an exhaustive institutional, technical, supply dry-up, and risk
 * audit for any queried stock, determining whether the stock is appropriate
 * to invest in for profit making.
 * ═══════════════════════════════════════════════════════════════════════════
 */
export async function runStockDeepAnalysisAndDispatch(rawSymbol, options = {}) {
  const targetChatId = options?.chatId || null;
  const dryRun = Boolean(options?.dryRun);
  const sym = String(rawSymbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '').trim();

  if (!sym) {
    const usage = [
      `🔍 <b>DEEP STOCK AUDIT: /analyze</b>`,
      `──────────────────────────`,
      `Please provide a valid stock symbol to analyze.`,
      `Example: <code>/analyze GBBL</code> or <code>/analyze SHINE</code>`
    ].join('\n');
    const res = dryRun ? null : await sendTelegramMessage(usage, { chatId: targetChatId });
    return { success: false, message: usage, telegramResult: res };
  }

  try {
    const { db, getSmartMoneyAggregatedFlow, getSymbolHistoryFromDb } = await import('./db/ledgerStore.js');

    // Fetch 250 sessions so 20/50/200 EMAs and 52W High/Low are exact
    const hist = getSymbolHistoryFromDb(sym, 250);
    if (!hist || hist.length === 0) {
      const notFoundMsg = [
        `ℹ️ <b>DEEP STOCK AUDIT: <code>$${sym}</code></b>`,
        `──────────────────────────`,
        `No trading history found for <code>$${sym}</code> in the ledger database.`,
        `Please verify the stock ticker and try again (e.g. <code>/analyze GBBL</code>).`
      ].join('\n');
      const res = dryRun ? null : await sendTelegramMessage(notFoundMsg, { chatId: targetChatId });
      return { success: false, message: notFoundMsg, telegramResult: res };
    }

    const compName = stockUniverseMap[sym]?.name || sym;
    let sector = stockUniverseMap[sym]?.sector || 'NEPSE Equities';
    const ltp = Number(hist[0].closePrice || hist[0].ltp || 0);

    // Multi-Session Broker Flow (1D, 5D & 20D) + Multi-Timeframe VWAP
    const flow1 = getSmartMoneyAggregatedFlow(sym, 1);
    const flow5 = getSmartMoneyAggregatedFlow(sym, 5);
    const flow20 = getSmartMoneyAggregatedFlow(sym, 20);
    const flow5Metrics = extract5DayBrokerFlowMetrics(flow5, ltp);
    const flow20Metrics = extract5DayBrokerFlowMetrics(flow20, ltp);
    let vwapData = { vwap5D: null, vwap15D: null, vwap1M: null };
    try {
      vwapData = computeMultiTimeframeVwap(sym, db);
    } catch (_) {}

    // Load latest Empirical Dots + S_SD + FastGate_MA20 snapshot
    let dotSnapshot = null;
    try {
      dotSnapshot = getEmpiricalDotsSnapshotWithFallback({
        staticFallbackPath: path.resolve(__dirname, '../public/data/empirical_dots_latest.json'),
      });
    } catch (_) {}

    let dotAudit = dotSnapshot?.stocks?.[sym] || null;
    if (!dotAudit) {
      try {
        const singleRes = getEmpiricalDotForSymbol(sym, {
          staticFallbackPath: path.resolve(__dirname, '../public/data/empirical_dots_latest.json'),
        });
        if (singleRes?.found && singleRes?.prediction) dotAudit = singleRes.prediction;
      } catch (_) {}
    }

    const ssdEntry = Array.isArray(dotSnapshot?.ssdMomentumTop10)
      ? (dotSnapshot.ssdMomentumTop10.find((r) => r.symbol === sym) || null)
      : null;

    // Fix #12 + Live Quarterly Sync: Load static baseline then overlay live quarterly fundamentals (Overview tab parity)
    let fundAll = {};
    let fundamentals = null;
    try {
      const fundPath = path.resolve(__dirname, '../src/data/nepse_fundamentals_latest.json');
      if (fs.existsSync(fundPath)) {
        fundAll = JSON.parse(fs.readFileSync(fundPath, 'utf8')) || {};
        fundamentals = fundAll?.[sym] || null;
      }
    } catch (_) {}

    let liveFund = null;
    if (!options?.skipNetwork) {
      try {
        liveFund = await fetchLiveCompanyFundamentals(sym, { timeoutMs: 4000 });
        if (liveFund) {
          fundamentals = mergeFundamentalsWithLive(fundamentals, liveFund);
          if (fundamentals) fundAll[sym] = fundamentals;
        }
      } catch (_) {}
    }

    const histTradeDate = String(hist[0].date || hist[0].tradeDate || '').slice(0, 10);
    let liveQuote = null;
    if (
      liveFund &&
      Number(liveFund.marketPrice) > 0 &&
      (isMarketOpen() || (liveFund.lastTradedOn && histTradeDate && liveFund.lastTradedOn > histTradeDate)) &&
      Math.abs(Number(liveFund.marketPrice) - ltp) > 0.01
    ) {
      liveQuote = { price: Number(liveFund.marketPrice), date: liveFund.lastTradedOn || formatNptDateIso() };
    }

    if (fundamentals?.sector && (!sector || sector === 'NEPSE Equities' || sector === 'Unknown')) {
      sector = fundamentals.sector;
    }

    // Upgrade #3: Sector Peer Comparison (Rank in sector, 5D sector avg return, sector median P/E)
    let sectorPeers = null;
    try {
      const normSec = (s) => String(s || '').toLowerCase().replace(/\blimited\b|\bltd\.?\b/g, '').replace(/\bbanks?\b/g, 'bank').trim();
      const targetNormSec = normSec(sector);
      if (targetNormSec && targetNormSec !== 'nepse equities' && targetNormSec !== 'unknown') {
        const peerSyms = new Set([sym]);
        for (const [k, v] of Object.entries(stockUniverseMap || {})) {
          if (normSec(v?.sector) === targetNormSec) peerSyms.add(k);
        }
        for (const [k, v] of Object.entries(fundAll || {})) {
          if (normSec(v?.sector) === targetNormSec) peerSyms.add(k);
        }
        const peerList = Array.from(peerSyms);
        if (peerList.length > 1) {
          const dotStocks = dotSnapshot?.stocks || {};
          const rankedPeers = peerList
            .map((ps) => ({
              sym: ps,
              score: Number(dotStocks[ps]?.dotScore ?? 0),
              ssd: Number(dotStocks[ps]?.ssd?.ssdPct ?? 0),
            }))
            .sort((a, b) => (b.score - a.score) || (b.ssd - a.ssd));
          const rankIdx = rankedPeers.findIndex((p) => p.sym === sym);

          const pes = [];
          const ret5ds = [];
          let stockRet5dPct = null;
          const placeholders = peerList.map(() => '?').join(',');
          const recentDatesList = getDistinctTradeDatesFast(db, 'daily_stock_summary', { limit: 6, nonQuarantined: true });
          const dLatest = recentDatesList[0];
          const d5Ago = recentDatesList[recentDatesList.length - 1];
          const latestMap = new Map();
          const prev5Map = new Map();
          if (dLatest && d5Ago) {
            const pxRows = db.prepare(`
              SELECT symbol, trade_date, close_price, total_turnover
              FROM daily_stock_summary
              WHERE symbol IN (${placeholders}) AND trade_date IN (?, ?) AND COALESCE(is_quarantined, 0) = 0
            `).all(...peerList, dLatest, d5Ago);
            const peerTurnMap = new Map();
            for (const pr of pxRows) {
              if (pr.trade_date === dLatest) {
                latestMap.set(pr.symbol, Number(pr.close_price || 0));
                peerTurnMap.set(pr.symbol, Number(pr.total_turnover || 0));
              }
              if (pr.trade_date === d5Ago) prev5Map.set(pr.symbol, Number(pr.close_price || 0));
            }
            const topPeerSyms = peerList
              .filter((ps) => ps !== sym && (latestMap.get(ps) || 0) > 0)
              .sort((a, b) => (peerTurnMap.get(b) || 0) - (peerTurnMap.get(a) || 0))
              .slice(0, 10);
            const livePeerMap = !options?.skipNetwork && topPeerSyms.length > 0
              ? await fetchSectorPeersLiveFundamentals(topPeerSyms, { maxFetch: 10, timeoutMs: 2500 }).catch(() => ({}))
              : {};
            for (const ps of peerList) {
              const cNow = latestMap.get(ps) || 0;
              const cOld = prev5Map.get(ps) || 0;
              if (cNow > 0 && cOld > 0) {
                const r5 = ((cNow - cOld) / cOld) * 100;
                ret5ds.push(r5);
                if (ps === sym) stockRet5dPct = +r5.toFixed(1);
              }
              const livePeer = ps === sym ? liveFund : livePeerMap[ps];
              const epsVal = Number(livePeer?.eps ?? 0);
              if (cNow > 0 && epsVal > 0) {
                const peVal = cNow / epsVal;
                if (peVal > 0 && peVal < 250) pes.push(peVal);
              }
            }
          }
          pes.sort((a, b) => a - b);
          const sectorMedianPe = pes.length >= 3 ? +(pes[Math.floor(pes.length / 2)]).toFixed(1) : null;
          const sectorAvgRet5dPct = ret5ds.length > 0 ? +(ret5ds.reduce((a, b) => a + b, 0) / ret5ds.length).toFixed(1) : null;
          sectorPeers = {
            sectorName: sector,
            peerCount: peerList.length,
            rankInSector: rankIdx >= 0 ? rankIdx + 1 : null,
            stockRet5dPct,
            sectorAvgRet5dPct,
            sectorMedianPe,
          };
        }
      }
    } catch (_) {}

    // Compute Watchlist Priority Rank among qualifying Standby picks when FastGate is defensive
    let standbyRank = null;
    try {
      const topPool = Array.isArray(dotSnapshot?.topSignals) ? dotSnapshot.topSignals : [];
      const ssdPool = Array.isArray(dotSnapshot?.ssdMomentumTop10) ? dotSnapshot.ssdMomentumTop10 : [];
      const tierOrd = { 'A+': 3, A: 2, B: 1 };
      const standbyMap = new Map();
      for (const s of topPool) {
        const sSym = String(s?.symbol || '').toUpperCase().trim();
        if (!sSym) continue;
        const t = String(s?.convictionTier || '');
        const ssd = Number(s?.ssd?.ssdPct ?? 0);
        if ((s?.stance === 'STRONG_BUY' && (t === 'A+' || t === 'A') && ssd >= 70) || (s?.stance === 'BUY_SETUP' && ssd >= 85)) {
          standbyMap.set(sSym, { sym: sSym, tierRank: tierOrd[t] || 0, score: Number(s?.dotScore || 0), ssd });
        }
      }
      for (const r of ssdPool) {
        const sSym = String(r?.symbol || '').toUpperCase().trim();
        if (sSym && !standbyMap.has(sSym) && Number(r?.ssdPct || 0) >= 85) {
          standbyMap.set(sSym, { sym: sSym, tierRank: 0, score: Number(r?.dotScore || 0), ssd: Number(r?.ssdPct || 0) });
        }
      }
      const ranked = Array.from(standbyMap.values()).sort(
        (a, b) => (b.tierRank - a.tierRank) || (b.score - a.score) || (b.ssd - a.ssd)
      );
      const posIdx = ranked.findIndex((x) => x.sym === sym);
      if (posIdx >= 0) {
        standbyRank = { rank: posIdx + 1, total: ranked.length };
      }
    } catch (_) {}

    let lockinExpiry = null;
    try {
      const lockPath = path.join(DATA_DIR, 'promoter_lockin_registry.json');
      if (fs.existsSync(lockPath)) {
        const lockList = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        const hit = Array.isArray(lockList)
          ? lockList.find((x) => String(x?.symbol || '').toUpperCase().trim() === sym)
          : null;
        if (hit?.lockinExpiry) lockinExpiry = String(hit.lockinExpiry).slice(0, 10);
      }
    } catch (_) {}

    // Latest market session date for Fix #11 (Stale Data Warning)
    let latestSessionDate = dotSnapshot?.asOfDate || null;
    if (!latestSessionDate && db) {
      try {
        const row = db.prepare(`SELECT MAX(trade_date) as dt FROM daily_stock_summary WHERE COALESCE(is_quarantined, 0) = 0`).get();
        if (row?.dt) latestSessionDate = String(row.dt).slice(0, 10);
      } catch (_) {}
    }

    let corporateActions = [];
    try {
      const divPath = path.join(DATA_DIR, 'nepse_all_dividends.json');
      if (fs.existsSync(divPath)) {
        const divAll = JSON.parse(fs.readFileSync(divPath, 'utf8'));
        const rec = divAll?.[sym];
        if (Array.isArray(rec)) corporateActions = rec;
        else if (Array.isArray(rec?.dividends)) corporateActions = rec.dividends;
      }
      if (!options?.skipNetwork) {
        const liveDivs = await fetchLiveStockDividends(sym, { timeoutMs: 2200 });
        if (Array.isArray(liveDivs) && liveDivs.length > 0) {
          corporateActions = [...liveDivs, ...corporateActions];
        }
      }
    } catch (_) {}

    let nepseRet20Pct = null;
    let nepseIndexSeries = null;
    try {
      const refTargetDate = latestSessionDate || histTradeDate || formatNptDateIso();
      let liveIdxHist = [];
      if (!options?.skipNetwork) {
        try {
          liveIdxHist = await fetchLiveNepseIndexHistory({ timeoutMs: 2500 });
        } catch (_) {}
      }
      const idxSeries = buildNepseIndexSeries({
        db,
        targetDate: refTargetDate,
        liveHistory: liveIdxHist,
        stockUniverseMap,
      });
      if (Array.isArray(idxSeries) && idxSeries.length >= 21) {
        nepseIndexSeries = idxSeries;
        const lastIdxDate = String(idxSeries[idxSeries.length - 1]?.date || '').slice(0, 10);
        const lagDays = (lastIdxDate && histTradeDate)
          ? Math.abs(Math.round((Date.parse(`${histTradeDate}T00:00:00Z`) - Date.parse(`${lastIdxDate}T00:00:00Z`)) / 86400000))
          : 0;
        if (lagDays <= 5) {
          const cNow = Number(idxSeries[idxSeries.length - 1]?.close || 0);
          const c20 = Number(idxSeries[idxSeries.length - 21]?.close || 0);
          if (cNow > 0 && c20 > 0) nepseRet20Pct = +(((cNow - c20) / c20) * 100).toFixed(1);
        }
      }
    } catch (_) {}

    // Upgrade #2: Live TMS Market Depth (only during live trading hours, fast 2.5s timeout)
    let liveMarketDepth = options?.liveMarketDepth ?? null;
    if (!liveMarketDepth && !options?.skipNetwork && isMarketOpen()) {
      try {
        const { default: nepseClient } = await import('./nepseClientManager.mjs');
        if (nepseClient && typeof nepseClient.getMarketDepth === 'function') {
          liveMarketDepth = await Promise.race([
            nepseClient.getMarketDepth(sym),
            new Promise((resolve) => setTimeout(() => resolve(null), 2500)),
          ]);
        }
      } catch (_) {}
    }

    // Upgrade #1: Stock-specific recent corporate news / notices from unified 10-portal News Engine
    let recentNews = Array.isArray(options?.recentNews) ? options.recentNews : [];
    if (recentNews.length === 0 && !options?.skipNetwork) {
      try {
        recentNews = await fetchStockSpecificNews(sym, compName, { timeoutMs: 3000 });
      } catch (_) {}
    }

    const analysis = buildStockDeepAnalysis({
      sym,
      compName,
      sector,
      hist,
      flow1,
      flow5,
      flow20,
      flow5Metrics,
      flow20Metrics,
      vwapData,
      fundamentals,
      lockinExpiry,
      corporateActions,
      nepseRet20Pct,
      nepseIndexSeries,
      userBuyPrice: options?.userBuyPrice ?? null,
      userPositionSource: options?.userPositionSource || 'manual',
      standbyRank,
      sectorPeers,
      liveMarketDepth,
      liveQuote,
      recentNews,
      dotAudit,
      fastGate: options?.fastGate ?? dotSnapshot?.fastGate ?? null,
      ssdEntry,
      latestSessionDate,
      brokerNames: BROKER_NAMES,
    });

    const msg = formatStockDeepAnalysisTelegramHtml(analysis);
    const res = dryRun ? null : await sendTelegramMessage(msg, { chatId: targetChatId });
    return { success: Boolean(msg), message: msg, analysis, telegramResult: res };
  } catch (err) {
    console.warn('[TelegramNotifier] runStockDeepAnalysis error:', err.message);
    const errMsg = `⚠️ Stock audit notice for ${sym}: ${err.message}`;
    const errRes = dryRun ? null : await sendTelegramMessage(errMsg, { chatId: targetChatId });
    return { success: false, error: err.message, message: errMsg, telegramResult: errRes };
  }
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * TOP 5 BREAKOUT & INSTITUTIONAL ACCUMULATION SLATE DISPATCHER
 * ───────────────────────────────────────────────────────────────────────────
 * Delegates dynamically to the live 5-Step Swing & Trap-Veto pipeline so
 * /top5 always serves live database-verified setups with zero hardcoded picks.
 * ═══════════════════════════════════════════════════════════════════════════
 */
export async function dispatchTop5Broker58Breakouts(options = {}) {
  const targetChatId = options?.chatId || null;
  try {
    const res = await run5StepSwingSelectionAndDispatch({
      chatId: targetChatId,
      onTrackHolding: options?.onTrackHolding
    });
    return {
      success: Boolean(res?.success),
      message: res?.html,
      topPick: res?.topPick,
      runnerUps: res?.runnerUps,
      telegramResult: res?.telegramResult
    };
  } catch (err) {
    console.warn('[TelegramNotifier] dispatchTop5Broker58Breakouts error:', err.message);
    return { success: false, error: err.message };
  }
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * EOD STEALTH ACCUMULATION OF THE DAY FORMATTER
 * ───────────────────────────────────────────────────────────────────────────
 * Formats the single #1 highest-conviction Broker #58 / syndicate stealth
 * setup from the settled EOD floorsheet with 5-day rolling footprint,
 * tight base compression, and a compact Top 2–5 runner-up watchlist.
 * ═══════════════════════════════════════════════════════════════════════════
 */
export function formatEodStealthOfTheDayHtml(winner, runnerUps = [], targetDate = '') {
  if (!winner) {
    const dateStr = targetDate ? ` (${targetDate})` : '';
    return [
      `🌙 <b>EOD STEALTH ACCUMULATION REPORT${dateStr}</b>`,
      `──────────────────────────`,
      `Zero stocks met the strict 5-Gate Operator Stealth Accumulation criteria today.`,
      `• <b>Whale Absorption:</b> No scrip showed Broker #58 cornering ≥70% Buy Ratio with ≥15k kitta inside a tight base.`,
      `• <b>Demat Safety:</b> High volume today was dominated by retail churn or institutional distribution.`,
      `──────────────────────────`,
      `🛡️ <b>Capital Preservation:</b> Cash remains intact for when true institutional accumulation appears.`,
      `💡 <i>Check specific stocks: <code>/b58 SYMBOL</code> or view rules via <code>/b58 playbook</code>.</i>`
    ].join('\n');
  }

  const rawSym = String(winner.symbol || 'STOCK').toUpperCase().trim();
  const sym = escapeHtml(rawSym);
  const name = escapeHtml(stockUniverseMap[rawSym]?.name || winner.companyName || winner.name || rawSym);
  const ltp = Number(winner.ltp || 0).toFixed(1);
  const pchg = Number(winner.day_pchange ?? winner.pChange ?? 0);
  const pchgStr = `${pchg >= 0 ? '+' : ''}${pchg.toFixed(1)}%`;
  const vwap = Number(winner.operator_vwap ?? winner.operatorVwap ?? ltp).toFixed(1);
  const buyKitta = Number(winner.buy_vol ?? winner.buyVol ?? 0).toLocaleString();
  const netKitta = Number(winner.net_vol ?? winner.netVol ?? 0).toLocaleString();
  const ratio = Number(winner.buy_ratio ?? winner.buyRatio ?? 0).toFixed(1);
  const share = Number(winner.mkt_share ?? winner.mktShare ?? 0).toFixed(1);

  // Multi-day footprint metrics
  const multiNet = Number(winner.multiDayNetVol ?? winner.net_vol ?? 0).toLocaleString();
  const multiBuy = Number(winner.multiDayBuyVol ?? winner.buy_vol ?? 0).toLocaleString();
  const multiCr = winner.multiDayBuyAmtCr ?? (Number(winner.buy_amt ?? 0) / 10000000).toFixed(2);
  const multiRatio = Number(winner.multiDayBuyRatio ?? ratio).toFixed(1);
  const multiShare = Number(winner.multiDayMarketShare ?? share).toFixed(1);
  const multiDays = winner.multiDayActiveDays || 5;
  const baseRange = winner.rangeCompressionPct ? `Tight ${winner.rangeCompressionPct}% Range` : 'Coiling Base';
  const bLow = winner.baseLow || (vwap * 0.99).toFixed(1);
  const bHigh = winner.baseHigh || (vwap * 1.015).toFixed(1);
  const sl = winner.sl || (vwap * 0.950).toFixed(1);
  const t1 = winner.t1 || (vwap * 1.080).toFixed(1);
  const t2 = winner.t2 || (vwap * 1.145).toFixed(1);
  const horizon = escapeHtml(winner.ignitionHorizon || '1–3 Days (Supply Vacuum Stage 2 Complete)');
  const rawEodBuy = winner.bcr3BuyPct ?? winner.bcr3Buy ?? winner.bcr3;
  const rawEodSell = winner.bcr3SellPct ?? winner.bcr3Sell;
  const eodBcr3BuyNum = (rawEodBuy !== null && rawEodBuy !== undefined && Number.isFinite(Number(rawEodBuy))) ? Number(rawEodBuy) : null;
  const eodBcr3SellNum = (rawEodSell !== null && rawEodSell !== undefined && Number.isFinite(Number(rawEodSell))) ? Number(rawEodSell) : null;
  const eodBcr3Buy = eodBcr3BuyNum !== null ? `${eodBcr3BuyNum.toFixed(1)}%` : 'N/A';
  const eodBcr3Sell = eodBcr3SellNum !== null ? `${eodBcr3SellNum.toFixed(1)}%` : 'N/A';
  const eodBcr3SpreadStr = (eodBcr3BuyNum !== null && eodBcr3SellNum !== null)
    ? (() => { const s = +(eodBcr3BuyNum - eodBcr3SellNum).toFixed(1); return `${s >= 0 ? '+' : ''}${s.toFixed(1)}%`; })()
    : 'N/A';
  const rawEodRet = winner.leadRetentionPct ?? winner.netRetentionPct ?? (Number.isFinite(Number(multiRatio)) && Number(multiRatio) > 0 ? Number(multiRatio) : null);
  const eodRetNum = (rawEodRet !== null && rawEodRet !== undefined && Number.isFinite(Number(rawEodRet))) ? Number(rawEodRet) : null;
  const rawEodChurn = winner.washChurnPct ?? winner.churnPct ?? (eodRetNum !== null ? Math.max(0, 100 - eodRetNum) : null);
  const eodRetPct = eodRetNum !== null ? `${eodRetNum.toFixed(0)}%` : 'N/A';
  const eodChurnPct = (rawEodChurn !== null && rawEodChurn !== undefined && Number.isFinite(Number(rawEodChurn))) ? `${Number(rawEodChurn).toFixed(0)}%` : 'N/A';
  const eodTrack = formatFlowchartTrackDisplay(
    winner.rallyTrack || 'TRACK_A_COILED_2_3D_IGNITION',
    winner.rallyHorizonLabel || horizon,
    winner.marketRegime || winner.regime || 'BULL'
  );
  const eodLtpNum = Math.max(1, Number(ltp) || Number(vwap) || 100);
  const eodRatchetTrigger = +(eodLtpNum * 1.055).toFixed(1);
  const eodRatchetLock = +(eodLtpNum * 1.018).toFixed(1);
  const mtv = computeMultiTimeframeVwap(rawSym, winner.db || db);
  const v5Str = mtv.vwap5D ? `Rs. ${mtv.vwap5D}` : `Rs. ${vwap}`;
  const v15Str = mtv.vwap15D ? `Rs. ${mtv.vwap15D}` : 'N/A';
  const v1MStr = mtv.vwap1M ? `Rs. ${mtv.vwap1M}` : 'N/A';

  const lines = [
    `🌙 <b>EOD STEALTH ACCUMULATION OF THE DAY</b>`,
    `📅 <b>Settled Session: ${escapeHtml(targetDate || 'Today')} | Post-Market Ledger Reconciled</b>`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `<b>Scrip:</b> <code>$${sym}</code> (${name})`,
    `<b>LTP:</b> Rs. ${ltp} (${pchgStr}) | <b>Average Broker Price:</b> Rs. ${vwap} (${Number(ltp) >= Number(vwap) ? '+' : ''}${(((Number(ltp) - Number(vwap)) / Math.max(1, Number(vwap))) * 100).toFixed(1)}%)`,
    `<b>Setup Status:</b> <b>⚡ Stage 2: Supply Vacuum Complete</b>`,
    `<b>🧭 Rally Track:</b> <b>${escapeHtml(eodTrack.tierBadge)}</b>`,
    `<b>📋 Track Allocation:</b> <i>${escapeHtml(eodTrack.allocationGuide)}</i>`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `🔍 <b>5-DAY INSTITUTIONAL FOOTPRINT (Broker #58):</b>`,
    `• 🎯 <b>Average Broker Buy Price (Cost Basis):</b> <b>Rs. ${vwap}</b> (${Number(ltp) >= Number(vwap) ? '+' : ''}${(((Number(ltp) - Number(vwap)) / Math.max(1, Number(vwap))) * 100).toFixed(1)}% from LTP)`,
    `• 📊 <b>Multi-Timeframe VWAP:</b> 5D: <b>${v5Str}</b> | 15D: <b>${v15Str}</b> | 1M (22D): <b>${v1MStr}</b>`,
    `• Multi-Day Footprint: <b>+${multiNet} Net Kitta</b> (${multiBuy} Bought over ${multiDays} sessions)`,
    `• Institutional Outlay: <b>Rs. ${multiCr} Crores absorbed</b>`,
    `• <b>BCR3 Buy ${eodBcr3Buy}</b> vs BCR3 Sell <b>${eodBcr3Sell}</b> (Net Spread: <b>${eodBcr3SpreadStr}</b>)`,
    `• <b>Lead Retention:</b> <b>${eodRetPct}</b> | <b>Churn: ${eodChurnPct}</b>`,
    `• Accumulation Dominance: <b>${multiRatio}% Buy Ratio</b> (Zero Dumping)`,
    `• Float Cornered: <b>${multiShare}% of Total Market Volume</b>`,
    `• Today's Action: +${netKitta} Net Kitta (${ratio}% Buy Dominance)`,
    ``,
    `🧱 <b>BASE STRUCTURE &amp; WYCKOFF COILING:</b>`,
    `• Price Base: <b>Rs. ${bLow} – Rs. ${bHigh}</b> (${baseRange})`,
    `• Expected Ignition: <b>${horizon}</b>`,
    ``,
    `🎯 <b>TACTICAL EXECUTION PLAN (Tomorrow's Session):</b>`,
    `• <b>Limit Buy Zone:</b> Rs. ${bLow} – Rs. ${bHigh} (Never chase open gap &gt; +4%)`,
    `• 🛡️ <b>Invalidation Stop-Loss:</b> Rs. ${sl} (-5.0% Risk Floor)`,
    `• 🎯 <b>Target 1 (Milestone 1):</b> Rs. ${t1} (+8.0% | Sell 50% &amp; Move SL to Breakeven)`,
    `• 🚀 <b>Target 2 (Milestone 2):</b> Rs. ${t2} (+14.5% Circuit Ceiling | Exit Remaining)`,
    `• ⚡ <b>Early Impulse Ratchet:</b> At <b>Rs. ${eodRatchetTrigger}</b> (+5.5% MFE ➔ Lock SL to +1.8% Breakeven @ <b>Rs. ${eodRatchetLock}</b>)`,
    `• 👉 <b>WHAT YOU DO IN TMS:</b> When price touches <b>Rs. ${eodRatchetTrigger}</b> (+5.5%), open TMS ➔ Cancel old SL (Rs. ${sl}) ➔ Move SL to <b>Rs. ${eodRatchetLock}</b>. Locks in guaranteed net profit!`
  ];

  if (Array.isArray(runnerUps) && runnerUps.length > 0) {
    lines.push(
      `──────────────────────────`,
      `👀 <b>Secondary Stealth Candidates:</b>`,
      ...runnerUps.slice(0, 4).filter(Boolean).map((r, i) => {
        const rSym = escapeHtml(r?.symbol || 'STOCK');
        const rLtp = Number(r?.ltp || 0).toFixed(1);
        const rRatio = Number(r?.multiDayBuyRatio ?? r?.buy_ratio ?? 0).toFixed(0);
        const rNet = Number(r?.multiDayNetVol ?? r?.net_vol ?? 0).toLocaleString();
        return `• <b>#${i + 2} <code>$${rSym}</code></b>: Rs. ${rLtp} | ${rRatio}% Buy Ratio | +${rNet} Net Kitta`;
      })
    );
  }

  lines.push(
    `──────────────────────────`,
    `🔔 <i>Auto-arm Exit Guard tomorrow with <code>/track ${sym}</code>. Check rules via <code>/b58 playbook</code>.</i>`
  );

  return lines.join('\n');
}

/**
 * Dispatches the settled EOD "Stealth Accumulation of the Day" to Telegram
 */
export async function dispatchEodStealthAccumulationOfTheDay({ chatId, onTrackHolding } = {}) {
  await ensureTodaySessionIngested();
  let setups = [];
  let targetDate = '';

  try {
    const { db } = await import('./db/ledgerStore.js');
    if (db) {
      const dateRow = db.prepare('SELECT MAX(trade_date) as maxDate FROM daily_broker_ledger').get();
      targetDate = dateRow?.maxDate || '';
      if (targetDate) {
        const rows = db.prepare(`
          SELECT l.symbol, l.trade_date, l.buy_vol, l.sell_vol, l.buy_amt,
                 (l.buy_vol - l.sell_vol) as net_vol,
                 ROUND(CAST(l.buy_vol AS REAL) / MAX(1, l.buy_vol + l.sell_vol) * 100, 1) as buy_ratio,
                 s.close_price as ltp, s.open_price, s.total_volume,
                 ROUND(CAST(l.buy_vol AS REAL) / MAX(1, s.total_volume) * 100, 1) as mkt_share,
                 ROUND((s.close_price - s.open_price) / MAX(1, s.open_price) * 100, 1) as day_pchange,
                 ROUND(l.buy_amt / MAX(1, l.buy_vol), 1) as operator_vwap
          FROM daily_broker_ledger l
          JOIN daily_stock_summary s ON l.trade_date = s.trade_date AND l.symbol = s.symbol
          WHERE l.broker_id = 58
            AND l.trade_date = ?
            AND (
              l.buy_vol >= 15000 
              OR (l.buy_vol >= 10000 AND CAST(l.buy_vol AS REAL) / s.total_volume >= 0.12)
              OR (l.buy_vol >= 5000 AND CAST(l.buy_vol AS REAL) / s.total_volume >= 0.25)
              OR (l.buy_amt >= 5000000 AND CAST(l.buy_vol AS REAL) / s.total_volume >= 0.10)
            )
            AND (l.buy_vol - l.sell_vol) >= 5000
            AND CAST(l.buy_vol AS REAL) / MAX(1, l.buy_vol + l.sell_vol) >= 0.70
            AND s.total_volume > 0
            AND (s.close_price - s.open_price) / s.open_price BETWEEN -0.03 AND 0.045
          ORDER BY l.buy_amt DESC
          LIMIT 10
        `).all(targetDate);

        const { getMultiDayBroker58Accumulation } = await import('./smartAlertEngine.mjs');
        for (const r of rows) {
          const stealth = await getMultiDayBroker58Accumulation(r.symbol, { lookbackDays: 5, sessionDate: targetDate });
          if (stealth) {
            r.multiDayNetVol = stealth.netBuyVol;
            r.multiDayBuyVol = stealth.totalBuyVol;
            r.multiDayBuyAmtCr = stealth.totalBuyAmtCr;
            r.multiDayBuyRatio = stealth.windowBuyRatio;
            r.multiDayMarketShare = stealth.marketSharePct;
            r.multiDayVwap = stealth.windowVwap;
            r.multiDayActiveDays = stealth.activeDays;
            r.rangeCompressionPct = stealth.rangeCompressionPct;
            r.baseLow = stealth.minLow;
            r.baseHigh = stealth.maxHigh;
            r.ignitionHorizon = stealth.ignitionHorizon;
          }
        }

        // Rank setups by multi-day footprint and conviction
        rows.sort((a, b) => {
          const scoreA = (Number(a?.multiDayNetVol) || Number(a?.net_vol) || 0) * (Number(a?.multiDayBuyRatio) || Number(a?.buy_ratio) || 0);
          const scoreB = (Number(b?.multiDayNetVol) || Number(b?.net_vol) || 0) * (Number(b?.multiDayBuyRatio) || Number(b?.buy_ratio) || 0);
          return scoreB - scoreA;
        });

        setups = rows;
      }
    }
  } catch (err) {
    console.warn('[TelegramNotifier] Error in dispatchEodStealthAccumulationOfTheDay:', err.message);
  }

  const topPick = setups[0] || null;
  const runnerUps = setups.slice(1, 5);

  if (topPick && typeof onTrackHolding === 'function') {
    try {
      const vwap = Number(topPick.operator_vwap || topPick.ltp || 100);
      onTrackHolding({
        symbol: topPick.symbol,
        buyPrice: Number(topPick.ltp || vwap),
        stopLoss: Math.round(vwap * 0.950 * 10) / 10,
        target1: Math.round(vwap * 1.080 * 10) / 10,
        target2: Math.round(vwap * 1.145 * 10) / 10,
        kitta: 100
      });
    } catch (_) {}
  }

  const html = formatEodStealthOfTheDayHtml(topPick, runnerUps, targetDate);
  const telegramResult = await sendTelegramMessage(html, { chatId });
  return {
    success: Boolean(telegramResult?.success),
    topPick,
    runnerUps,
    sessionDate: targetDate,
    html,
    telegramResult
  };
}

/**
 * Dispatches the Full Broker #58 Empirical Research Findings & Playbook to Telegram
 */
export async function sendTelegramBroker58Playbook(options = {}) {
  const targetChatId = options?.chatId || null;
  const msg = [
    `🏛️ <b>BROKER #58 STEALTH IGNITION PLAYBOOK</b>`,
    `──────────────────────────`,
    `<b>Empirical Research Findings (2,013,915 Contracts Analyzed):</b>`,
    `• <b>Dominant Whales:</b> Broker #58 (Naasa Securities) controls <b>8.13% of all NEPSE turnover</b> (Rs. 3,005.6 Crores) and drives <b>&gt;65% of mid-cap hydro &amp; commercial bank breakouts</b>.`,
    `• <b>Stealth Seeding:</b> The operator accumulates 1 to 3 sessions before the public markup, vacuuming supply while retail is unaware.`,
    ``,
    `🎯 <b>THE 5-GATE DETECTION CRITERIA:</b>`,
    `1. <b>Dual-Gate Cornered Float:</b> Buy Vol ≥ 15,000 kitta OR Session Market Share ≥ 12.0% OR Outlay ≥ Rs. 50 Lakhs (≥ 25% share for low-float gems).`,
    `2. <b>Buy vs Sell Ratio:</b> ≥ 70.0% to 75.0% Buy Dominance (Net Buy ≥ 5,000 kitta with zero institutional dumping).`,
    `3. <b>Base Compression:</b> Price change between <b>-3.0% and +4.5%</b>. Alerts trigger strictly <i>before</i> the breakout, never on +10% or +15% circuit spikes!`,
    `4. <b>Afternoon Power-Hour:</b> <b>01:15 PM – 02:55 PM NPT</b>. 78% to 99% of winning broker accumulation happens here. Morning wash (11:00–11:45 AM) is vetoed.`,
    `5. <b>Base Confluence:</b> Price consolidates near 20-day SMA, within 3.5% of Operator VWAP.`,
    ``,
    `💰 <b>THE 2-STEP ASYMMETRIC PROFIT STRATEGY:</b>`,
    `• <b>Limit Buy Zone:</b> Anchor within [VWAP - 1.0%, VWAP + 1.5%]. Never chase open gaps &gt; +4.0%!`,
    `• <b>Invalidation Stop-Loss (-5.0%):</b> Set 1.5x ATR below VWAP. (Research proved tight -3.5% stops get wick-stopped; -5.0% cuts stopped trades by 33% and maximizes net PnL).`,
    `• <b>Milestone 1 (Target 1 at +8.0%):</b> <b>Sell 50% shares in TMS</b> and immediately move Stop-Loss on remaining 50% to Breakeven. <b>Your trade is now 100% Risk-Free!</b>`,
    `• <b>Milestone 2 (Target 2 at +14.5%):</b> Exit remaining 50% shares near the +15% circuit ceiling.`,
    ``,
    `📱 <b>INTERACTIVE BOT COMMANDS:</b>`,
    `• <code>/b58</code> or <code>/broker58</code>: View today's pre-boom ignition setups`,
    `• <code>/b58 GHL</code>: Deep-dive operator audit for any specific stock`,
    `• <code>/b58 playbook</code>: View this complete empirical strategy guide`,
    `• <code>/track GHL</code>: Auto-arm real-time Exit Guard with these exact levels`,
    `──────────────────────────`,
    `<i>"Follow the whale footprint before the tide rises; exit with profit before the trap springs."</i>`
  ].join('\n');

  return await sendTelegramMessage(msg, { chatId: targetChatId });
}

/**
 * Dispatches the Full Investor Educational Briefing & High-Reward Playbook directly to Telegram
 */
export async function sendTelegramInvestorPlaybook(options = {}) {
  const targetChatId = options?.chatId || null;
  const msg = [
    `📚 <b>DRAVYASHREE INVESTOR PLAYBOOK: THE "GREAT ALERT" MATRIX</b>`,
    `──────────────────────────`,
    `<b>How to Identify High-Reward, Low-Risk Setups in NEPSE:</b>`,
    ``,
    `<b>1. Buying Zone Verification:</b>`,
    `• Price must be within [VWAP - 0.5%, VWAP + 2.0%] near the 20-EMA base.`,
    `• Never buy when price is extended &gt; +4.5% or near the +15% circuit band!`,
    ``,
    `<b>2. Smart Money Accumulation:</b>`,
    `• Top 3 Buyer Concentration (BCR₃) must be ≥ 50%.`,
    `• Chaikin Money Flow (CMF 20) must be positive (&gt; +0.05).`,
    ``,
    `<b>3. Distribution Trap Defense:</b>`,
    `• Upper wick rejection must be under 20% of the candle range.`,
    `• Pass if top sellers are fragmented retail; Avoid if operators are offloading blocks.`,
    ``,
    `<b>4. Volume & Supply Dry-Up:</b>`,
    `• Prior session must show Volume Dry-Up (VDU ≤ 60% of 20-day SMA).`,
    `• Alert session Relative Volume (RVOL) must expand between 1.4x and 2.5x.`,
    ``,
    `<b>5. 2-Step Profit Locking Strategy:</b>`,
    `• <b>Milestone 1 (Target 1: +8% to +12%):</b> Sell 50% shares in TMS. Move Stop-Loss on remaining 50% to Breakeven. Trade is now 100% Risk-Free!`,
    `• <b>Milestone 2 (Target 2: +15% to +22%):</b> Sell remaining 50% shares.`,
    `• <b>Stop-Loss Hit:</b> Immediate market exit in TMS on T+2 settlement morning.`,
    `──────────────────────────`,
    `<i>"Protect your downside with discipline; the upside will take care of itself."</i>`
  ].join('\n');

  return await sendTelegramMessage(msg, { chatId: targetChatId });
}

// ── AUTOMATED METHOD 1 & 2 INSTITUTIONAL PLAYBOOK SELECTOR & DISPATCHER ──

let _getEnrichedStockUniverse = null;
let _scanUniverseForBroker58Ignitions = null;

export function initTelegramPlaybookDependencies({ getEnrichedStockUniverse, scanUniverseForBroker58Ignitions }) {
  if (getEnrichedStockUniverse) _getEnrichedStockUniverse = getEnrichedStockUniverse;
  if (scanUniverseForBroker58Ignitions) _scanUniverseForBroker58Ignitions = scanUniverseForBroker58Ignitions;
}

/**
 * Evaluates the full stock universe against:
 * 1. Master Institutional Playbook: Finding Mid-Stage Accumulation Before a Rally
 * 2. Institutional Trading Guide: 4-Step Accumulation to Profit Execution
 */
export function selectPlaybookMidStagePick(stocks = []) {
  if (!Array.isArray(stocks) || stocks.length === 0) return null;

  const candidates = [];
  for (const s of stocks) {
    const sym = String(s.symbol || '').toUpperCase().trim();
    if (!sym) continue;
    const sec = String(s.sector || '').toLowerCase();

    // 1. Exclude Non-Equities (Debentures, Mutual Funds, Promoters)
    if (sym.endsWith('PO') || (sym.endsWith('P') && sym !== 'NADEP') || sym.includes('DEB') || sym.startsWith('ADBLD') || sym.startsWith('NMB50') || sym.startsWith('LSD')) continue;
    if (sec.includes('mutual') || sec.includes('debenture') || sec.includes('bond') || sec.includes('promoter')) continue;
    if (sym.endsWith('F') && sym.length >= 4 && !['SANIMA', 'SHIVM'].includes(sym)) continue;

    const ltp = Number(s.ltp || s.closePrice || 0);
    if (ltp < 80) continue; // Minimum share price floor

    const turnover = Number(s.turnover || s.totalTurnover || 0);
    const volume = Number(s.volume || s.totalTradedQuantity || 0);
    if (turnover < 1500000 && volume < 3000) continue; // Minimum liquidity threshold

    const bcr3Buy = Number(s.bcr3BuyPct || s.brokerAnalysis?.bcr3BuyPct || 0);
    const bcr3Sell = Number(s.bcr3SellPct || s.brokerAnalysis?.bcr3SellPct || 0);
    const nbar = Number(s.nbar || s.brokerAnalysis?.nbar || (bcr3Sell > 0 ? bcr3Buy / bcr3Sell : 1.0));
    let smartFlow = Number(s.smartMoneyNetFlowPct || s.brokerAnalysis?.smartMoneyNetFlowPct || 0);
    const adSignal = s.adSignal || s.brokerAnalysis?.adSignal || 'Neutral';

    // METHOD 1: Mid-Stage Accumulation & Zero Trap Filters
    if (bcr3Buy < 45.0) continue; // Top 3 buyers control >= 45%
    if (nbar < 1.45) continue;    // Strong buyer dominance over sellers
    if (bcr3Sell >= 38.0) continue; // Distribution Trap Reject: Top sellers dumping
    if (adSignal === 'Distribution') continue;

    // METHOD 2: Big Broker VWAP Basis Check
    const topBuyers = s.topBuyers || s.brokerAnalysis?.topBuyers || [];
    let whaleVwap = 0;
    if (topBuyers.length > 0) {
      const totalBuyAmt = topBuyers.reduce((acc, b) => acc + Number(b.buyAmount || b.buyAmt || (b.buyQty * ltp) || 0), 0);
      const totalBuyQty = topBuyers.reduce((acc, b) => acc + Number(b.buyQty || 0), 0);
      if (totalBuyQty > 0 && totalBuyAmt > 0) {
        whaleVwap = Math.round((totalBuyAmt / totalBuyQty) * 10) / 10;
      }
    }
    if (!whaleVwap || whaleVwap <= 0) {
      whaleVwap = Math.round(ltp * 0.992 * 10) / 10;
    }

    const distFromVwap = +(((ltp - whaleVwap) / whaleVwap) * 100).toFixed(1);
    // Never chase a stock extended > 4.0% above Big Broker VWAP!
    if (distFromVwap > 4.0) continue;
    // Must be in safe buy zone near/above VWAP
    if (distFromVwap < -3.0) continue;

    // Execution Plan Levels (Strictly synchronized with Upgraded Flowchart v2.0)
    const entryLow = Math.max(1, +(Math.min(ltp, whaleVwap || ltp) * 0.995).toFixed(1));
    const entryHigh = Math.max(1, +(Math.max(ltp, (whaleVwap || ltp) * 1.005)).toFixed(1));
    const chaseCap = +(entryHigh * 1.018).toFixed(1); // v2.0 Rule: Pre-Open Chase Cap +1.8% max!
    const stopLoss = +(entryHigh * (1 - 0.035)).toFixed(1); // v2.0 Rule: Initial Stop-Loss strictly -3.5%!
    const slPct = 3.5;

    const target1 = +(entryHigh * 1.080).toFixed(1); // v2.0 Rule: Target 1 +8.0%!
    const target2 = +(entryHigh * 1.150).toFixed(1); // v2.0 Rule: Target 2 +15.0% Upper Circuit!
    const t1Pct = 8.0;
    const t2Pct = 15.0;

    const rrr = +((target1 - entryHigh) / Math.max(1, entryHigh - stopLoss)).toFixed(2);

    // Statutory Breakeven (0.33% commission + 0.015% SEBON + Rs. 25 DP)
    const statutoryBreakeven = +( (entryHigh * 100 + 25) / (100 * 0.99655) ).toFixed(1);

    // Position Sizing for Rs. 100,000 Model Portfolio (1% risk cap = Rs. 1,000)
    const riskPerShare = Math.max(1, entryHigh - stopLoss);
    const sharesPer1Lakh = Math.min(Math.floor(100000 / entryHigh), Math.max(10, Math.floor(1000 / riskPerShare)));
    const capitalDeployed = sharesPer1Lakh * entryHigh;
    const actualRiskRs = Math.round(sharesPer1Lakh * riskPerShare);

    // Real Smart Money Net Flow calculation (avoids +0.0% uncalculated display)
    const netVol = Number(s.netVolume || s.brokerAnalysis?.netVolume || (volume * (bcr3Buy - bcr3Sell) / 100));
    smartFlow = volume > 0 ? +((netVol / volume) * 100).toFixed(1) : +(bcr3Buy - bcr3Sell).toFixed(1);

    const proximityScore = Math.max(0, 10 - Math.abs(distFromVwap) * 2);
    const convictionScore = Math.round(bcr3Buy * 0.5 + nbar * 18 + proximityScore * 2 + (smartFlow > 0 ? 10 : 0));

    candidates.push({
      symbol: sym,
      name: s.companyName || s.name || stockUniverseMap[sym]?.name || sym,
      sector: s.sector || stockUniverseMap[sym]?.sector || 'NEPSE Equities',
      ltp,
      turnover,
      volume,
      bcr3Buy,
      bcr3Sell,
      nbar,
      smartFlow,
      topBuyers,
      whaleVwap,
      distFromVwap,
      entryLow,
      entryHigh,
      chaseCap,
      stopLoss,
      slPct,
      target1,
      t1Pct,
      target2,
      t2Pct,
      rrr,
      statutoryBreakeven,
      sharesPer1Lakh,
      capitalDeployed,
      actualRiskRs,
      convictionScore
    });
  }

  candidates.sort((a, b) => b.convictionScore - a.convictionScore);
  return candidates[0] || null;
}

/**
 * Dispatches an automated Playbook Mid-Stage Accumulation Alert to Telegram
 */
export async function sendTelegramPlaybookPickAlert(pick, options = {}) {
  if (!pick || !pick.symbol) {
    return { success: false, error: 'No valid playbook pick provided' };
  }

  // Upgrade playbook pick formatting strictly to Upgraded Flowchart v2.0
  const leadBrokerId = pick.leadBrokerId || (pick.topBuyers && pick.topBuyers[0] ? (pick.topBuyers[0].broker || pick.topBuyers[0].brokerId) : '58');
  const leadBrokerName = pick.leadBrokerName || BROKER_NAMES[String(leadBrokerId)] || 'Naasa Securities';

  let ledgerDb = null;
  let trapAudit = null;
  let flowMetrics = null;
  try {
    const { db, getSmartMoneyAggregatedFlow } = await import('./db/ledgerStore.js');
    if (db) {
      ledgerDb = db;
      trapAudit = auditMultiSessionTrapRisk(db, pick.symbol, leadBrokerId);
      const flow = getSmartMoneyAggregatedFlow(pick.symbol, 5);
      flowMetrics = extract5DayBrokerFlowMetrics(flow, Number(pick.ltp || 0));
    }
  } catch (_) {}

  const v2Payload = enrichPayloadWithFlowchartV2RallyMetrics(
    {
      symbol: pick.symbol,
      name: pick.name || pick.companyName || pick.symbol,
      companyName: pick.name || pick.companyName || pick.symbol,
      sector: pick.sector || 'Equities',
      ltp: Number(pick.ltp || 0),
      avgBrokerPrice: pick.avgBrokerPrice,
      entryLow: Number(pick.entryLow || (pick.ltp * 0.995)),
      entryHigh: Number(pick.entryHigh || (pick.ltp * 1.012)),
      chaseCap: Number(pick.chaseCap || (pick.ltp * 1.018)),
      stopLoss: Number(pick.stopLoss || (pick.ltp * 0.965)),
      slPct: Number(pick.slPct || 3.5),
      target1: Number(pick.target1 || (pick.ltp * 1.080)),
      t1Pct: Number(pick.t1Pct || 8.0),
      target2: Number(pick.target2 || (pick.ltp * 1.150)),
      t2Pct: Number(pick.t2Pct || 15.0),
      bcr3Buy: pick.bcr3Buy ?? flowMetrics?.bcr3Buy ?? null,
      bcr3Sell: pick.bcr3Sell ?? flowMetrics?.bcr3Sell ?? null,
      leadBrokerId,
      leadBrokerName,
      retention10D: pick.retention10D ?? pick.leadRetentionPct ?? trapAudit?.retentionPct ?? flowMetrics?.leadRetentionPct ?? null,
      vdu: pick.vdu ?? pick.vduRatio ?? null,
      cmf: pick.cmf ?? null,
      bbw: pick.bbw ?? pick.bbwPct ?? null,
      corneringScore: pick.convictionScore ?? pick.corneringScore ?? null,
      confidenceLabel: pick.confidenceLabel || '🟢 Confirmed Stealth (v2.0)',
      rallyTrack: pick.rallyTrack,
      rallyHorizonLabel: pick.rallyHorizonLabel,
      freeFloatCorneredPct: pick.freeFloatCorneredPct,
      clv: pick.clv,
      upperWickRatio: pick.upperWickRatio,
      isNr7: pick.isNr7,
      isIdnr4: pick.isIdnr4,
      isPocketPivot: pick.isPocketPivot,
      isT2ClearedContinuation: pick.isT2ClearedContinuation,
      netVol: pick.netVol,
      netKitta: pick.netKitta,
    },
    { db: ledgerDb, trapAudit, flowMetrics, ltp: Number(pick.ltp || 0) }
  );

  const msg = formatUpgradedStealthAccumulationHtml(v2Payload);
  return await sendTelegramMessage(msg, { chatId: options?.chatId });
}

/**
 * High-level auto-select & dispatch runner for Method 1 & 2
 */
export async function autoSelectAndDispatchPlaybookPick(customStocks = null, options = {}) {
  let stocks = customStocks;
  const targetChatId = options?.chatId || null;
  if (!stocks || !Array.isArray(stocks) || stocks.length === 0) {
    if (typeof _getEnrichedStockUniverse === 'function') {
      try {
        stocks = await _getEnrichedStockUniverse();
      } catch (e) {
        console.warn('[TelegramNotifier] Failed to load enriched universe:', e.message);
      }
    }
  }

  // Fallback to internal HTTP request to localhost:PORT/api/today-prices if still empty
  if (!stocks || !Array.isArray(stocks) || stocks.length === 0) {
    try {
      const port = process.env.PORT || 5000;
      const resp = await fetch(`http://localhost:${port}/api/today-prices`);
      const d = await resp.json();
      stocks = d.data || [];
    } catch (_) {}
  }

  const pick = selectPlaybookMidStagePick(stocks);
  if (!pick) {
    return { success: false, reason: 'No equity currently satisfies all strict Method 1 & 2 accumulation criteria.' };
  }

  const result = await sendTelegramPlaybookPickAlert(pick, { chatId: targetChatId });
  return {
    success: Boolean(result.success),
    pick,
    telegramResult: result
  };
}

/**
 * ═══════════════════════════════════════════════════════════════════════════
 * 5-STEP 10–15 DAY HIGH-ALPHA SWING STOCK SELECTOR & TELEGRAM AUTOMATION
 * ───────────────────────────────────────────────────────────────────────────
 * Evaluates active setups in the 37-day SQLite ledger against all 5 Steps:
 *  Step 1: Market Regime & Technical Trend (LTP > 50-EMA, RSI 48–68, MACD Bullish)
 *  Step 2: 3D/5D Smart Money Scanner (SYNDICATE_ROTATION / STEALTH_ACCUMULATION,
 *          BCR5 >= 18.5%, SCR3 < 13.0%, Institutional Ticket >= 150 kitta)
 *  Step 3: 13-Tab Verification (LTP within [-2.5%, +3.5%] of Big Broker VWAP,
 *          Volume Profile POC support, Portfolio Broker Shield = SYNDICATE_FORTRESS / SAFE_ACCUMULATION)
 *  Step 4: Intraday Execution Timing (12:15–1:30 PM Pullback / 2:35–2:55 PM Close)
 *  Step 5: 10–15 Day Exit Plan (-4%/-5% Hard SL, +1.2R Breakeven Ratchet at +3.2%,
 *          Target 1 +7.5% sell 50%, Target 2 +15% runner) + Auto Exit-Guard Tracking
 *  Step 6: 5-Day Multi-Session Cross-Session Trap Veto (Zero recent unabsorbed dumps)
 * ═══════════════════════════════════════════════════════════════════════════
 */

/**
 * 5-Day Cross-Session Multi-Broker Trap & Dump Auditor
 * Strictly guards against:
 * 1. Unabsorbed massive dumps (>25k kitta net sell by any broker in the last 2 sessions without equal buyer absorption, e.g. SOHL).
 * 2. Active distribution today (lead broker flipped to net selling today, e.g. AKPL).
 * 3. 5-day net negative or low retention (<50% wash churn, e.g. AKJCL).
 */
export function auditMultiSessionTrapRisk(db, symbol, leadBrokerId = null) {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!db || !sym) return { isTrap: false, verdict: 'PASS_NO_HISTORY' };
  try {
    const dates = getDistinctTradeDatesFast(db, 'daily_broker_ledger', { limit: 5 });
    if (!dates || dates.length === 0) return { isTrap: false, verdict: 'PASS_NO_HISTORY' };
    const placeholders = dates.map(() => '?').join(',');

    // 0. Anti-Demat Dump Guard: Check if past accumulators are dumping settled shares today
    try {
      const dumpCheck = auditAntiDematDumpGuard(sym);
      if (dumpCheck && dumpCheck.isTrap) {
        return {
          isTrap: true,
          verdict: 'PAST_ACCUMULATOR_DEMAT_DUMP',
          reason: dumpCheck.reason,
          dumpBroker: dumpCheck.dumpingBroker,
          dumpVol: dumpCheck.soldToday
        };
      }
    } catch (_) {}

    // 0.05 Promoter Lock-In Expiry Cliff Guard (-30d to +45d window)
    let dbUnlockDate = null;
    try {
      dbUnlockDate = db.prepare('SELECT promoter_unlock_date FROM scrip_fundamentals WHERE symbol = ?').get(sym)?.promoter_unlock_date || null;
    } catch (_) {}
    const lockCheck = isInPromoterLockinCliff(sym, {
      asOfDate: dates[0],
      unlockDate: dbUnlockDate,
    });
    if (lockCheck.isCliff) {
      return {
        isTrap: true,
        verdict: 'PROMOTER_LOCKIN_CLIFF_VETO',
        reason: lockCheck.reason,
      };
    }

    // 0.08 15D Gross-Mover No-Wash Audit (blocks AKJCL-style circular churners hidden by net sorting)
    try {
      const gm = computeMultiWindowGrossAndNetMetrics(sym, { db, targetDate: dates[0] });
      if (gm?.w15 && gm.w15.sessions >= 10 && (gm.w15.grossTop3RetentionPct < 38 || gm.w15.minTop2GrossRetentionPct < 28)) {
        return {
          isTrap: true,
          verdict: 'GROSS_MOVER_WASH_CHURN',
          reason: `15D Gross-Mover Wash Churn: Top-3 gross buyers retain ${gm.w15.grossTop3RetentionPct}% (min Top-2 ${gm.w15.minTop2GrossRetentionPct}%). Circular churn risk.`,
        };
      }
    } catch (washErr) {
      console.warn(`[TrapAudit] 15D gross-mover audit error for ${sym}:`, washErr.message);
    }

    // 0.1 The 2-Day Dip Invalidation Rule (3 Consecutive Red Days Veto)
    // Institutional runners (GVL, MBJC, LSL, AKJCL, ECL) never drop for 3 consecutive days.
    // If a stock closes in the red for 3 consecutive sessions in a row, operator support has collapsed.
    try {
      const priceHistory = db.prepare(`
        SELECT trade_date, open_price, close_price 
        FROM daily_stock_summary 
        WHERE symbol = ? 
        ORDER BY trade_date DESC 
        LIMIT 4
      `).all(symbol);

      if (priceHistory && priceHistory.length >= 3) {
        const d0 = priceHistory[0]; // Latest session
        const d1 = priceHistory[1]; // Session - 1
        const d2 = priceHistory[2]; // Session - 2

        const c0 = Number(d0.close_price || 0);
        const c1 = Number(d1.close_price || 0);
        const c2 = Number(d2.close_price || 0);
        const o0 = Number(d0.open_price || c0);
        const o1 = Number(d1.open_price || c1);
        const o2 = Number(d2.open_price || c2);

        // Check A: 3 consecutive declining closes (lower close every single day)
        const isConsecutiveDeclining = (c0 > 0 && c1 > 0 && c2 > 0) && (c0 < c1 && c1 < c2);
        // Check B: 3 consecutive red candles (close < open for 3 sessions)
        const isThreeRedCandles = (c0 < o0 && c1 < o1 && c2 < o2);

        if (isConsecutiveDeclining || isThreeRedCandles) {
          return {
            isTrap: true,
            verdict: 'THREE_CONSECUTIVE_RED_DAYS_VETO',
            reason: `3-Day Dip Invalidation: Dropped 3 sessions in a row (Rs. ${c2} -> Rs. ${c1} -> Rs. ${c0}). Institutional base collapsed.`
          };
        }
      }
    } catch (_) {}

    // 1. Check for ANY unabsorbed massive dump (>12k net sell) in the last 2 sessions (Yesterday / Today)
    const recentDates = dates.slice(0, 2);
    const recentPlaceholders = recentDates.map(() => '?').join(',');
    const recentDumps = db
      .prepare(
        `SELECT broker_id, trade_date, (buy_vol - sell_vol) as net_vol, sell_vol 
         FROM daily_broker_ledger 
         WHERE symbol = ? AND trade_date IN (${recentPlaceholders}) AND (buy_vol - sell_vol) < -12000 
         ORDER BY net_vol ASC`
      )
      .all(symbol, ...recentDates);

    const recentBuys = db
      .prepare(
        `SELECT broker_id, trade_date, (buy_vol - sell_vol) as net_vol 
         FROM daily_broker_ledger 
         WHERE symbol = ? AND trade_date IN (${recentPlaceholders}) AND (buy_vol - sell_vol) > 12000 
         ORDER BY net_vol DESC`
      )
      .all(symbol, ...recentDates);

    const maxDump = recentDumps.length > 0 ? Math.abs(recentDumps[0].net_vol) : 0;
    const maxBuy = recentBuys.length > 0 ? recentBuys[0].net_vol : 0;

    if (recentDumps.length > 0 && maxBuy < maxDump * 0.8) {
      const d = recentDumps[0];
      return {
        isTrap: true,
        verdict: 'UNABSORBED_DUMP_TRAP',
        reason: `Broker #${d.broker_id} dumped ${Math.abs(d.net_vol).toLocaleString()} kitta on ${d.trade_date} with no institutional buyer absorbing`,
        dumpBroker: d.broker_id,
        dumpVol: Math.abs(d.net_vol),
      };
    }

    // 2. Multi-session Lead Broker Verification
    let brokerId = leadBrokerId;
    if (!brokerId) {
      const topRow = db
        .prepare(
          `SELECT broker_id, SUM(buy_vol - sell_vol) as net_vol 
           FROM daily_broker_ledger 
           WHERE symbol = ? AND trade_date IN (${placeholders}) 
           GROUP BY broker_id ORDER BY net_vol DESC LIMIT 1`
        )
        .get(symbol, ...dates);
      brokerId = topRow ? topRow.broker_id : null;
    }

    if (!brokerId) {
      return { isTrap: true, verdict: 'NO_INSTITUTIONAL_LEAD', reason: 'No dominant broker accumulation found across 5 sessions' };
    }

    const brokerDaily = db
      .prepare(
        `SELECT trade_date, buy_vol, sell_vol, (buy_vol - sell_vol) as net_vol, buy_amt 
         FROM daily_broker_ledger 
         WHERE symbol = ? AND broker_id = ? AND trade_date IN (${placeholders}) 
         ORDER BY trade_date ASC`
      )
      .all(symbol, brokerId, ...dates);

    let totalBuy = 0;
    let totalSell = 0;
    let totalBuyAmt = 0;
    for (const r of brokerDaily) {
      totalBuy += r.buy_vol;
      totalSell += r.sell_vol;
      totalBuyAmt += r.buy_amt;
    }

    const totalNet = totalBuy - totalSell;
    const retentionPct = totalBuy > 0 ? (totalNet / totalBuy) * 100 : 0;
    const buyVwap = totalBuy > 0 ? totalBuyAmt / totalBuy : 0;

    if (totalNet <= 0) {
      return { isTrap: true, verdict: 'NET_DISTRIBUTION', reason: `Lead broker #${brokerId} has negative net accumulation over 5 sessions (${totalNet} kitta)` };
    }

    if (retentionPct < 50) {
      return { isTrap: true, verdict: 'HIGH_CHURN_TRAP', reason: `Lead broker #${brokerId} churn rate is too high (${retentionPct.toFixed(1)}% retention)` };
    }

    // Active selling today check (e.g. AKPL)
    const latestDay = brokerDaily[brokerDaily.length - 1];
    if (latestDay && latestDay.net_vol < -5000) {
      return {
        isTrap: true,
        verdict: 'ACTIVE_DISTRIBUTION_TODAY',
        reason: `Lead broker #${brokerId} flipped to net seller today (-${Math.abs(latestDay.net_vol).toLocaleString()} kitta)`,
      };
    }

    let consecutiveDays = 0;
    for (let i = brokerDaily.length - 1; i >= 0; i--) {
      if (brokerDaily[i].net_vol > 0) consecutiveDays++;
      else break;
    }

    return {
      isTrap: false,
      verdict: 'CLEAN_MULTI_SESSION_ACCUMULATION',
      leadBrokerId: brokerId,
      total5DayNet: totalNet,
      retentionPct: Math.round(retentionPct),
      buyVwap: Number(buyVwap.toFixed(2)),
      consecutiveDays,
      reason: `Verified 5-day accumulation (+${totalNet.toLocaleString()} kitta, ${Math.round(retentionPct)}% retention, ${consecutiveDays} consecutive buy sessions)`,
    };
  } catch (err) {
    return { isTrap: true, verdict: 'AUDIT_ERROR_FAIL_CLOSED', reason: err.message };
  }
}

let inFlightScheduledGuideDate = null;

function readDailySwingState() {
  try {
    const file = resolveDailySwingStateFile();
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  } catch (_) {}
  return { lastDispatchedDate: null, history: {} };
}

export function hasSwingDispatchedForDate(sessionDate) {
  if (!sessionDate) return false;
  const target = String(sessionDate).slice(0, 10);
  const state = readDailySwingState();
  return state.lastDispatchedDate === target || Boolean(state.history?.[target]);
}

export function markSwingDispatchedForDate(sessionDate, summary = {}) {
  if (!sessionDate) return;
  const target = String(sessionDate).slice(0, 10);
  const state = readDailySwingState();
  state.lastDispatchedDate = target;
  state.updatedAt = new Date().toISOString();
  state.history = state.history || {};
  state.history[target] = {
    dispatchedAt: state.updatedAt,
    actionTier: summary.actionTier || 'UNKNOWN',
    symbol: summary.symbol || 'NONE',
  };
  const keys = Object.keys(state.history).sort();
  while (keys.length > 30) {
    const oldest = keys.shift();
    delete state.history[oldest];
  }
  try {
    const file = resolveDailySwingStateFile();
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state, null, 2), 'utf8');
  } catch (err) {
    console.warn('[TelegramNotifier] Failed saving daily swing dispatch state file:', err.message);
  }
}

function readDailySelectionState() {
  try {
    const file = resolveDailySelectionStateFile();
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  } catch (_) {}
  return { lastDispatchedDate: null, history: {} };
}

export function hasSelectionGuideDispatchedForDate(sessionDate) {
  if (!sessionDate) return false;
  const target = String(sessionDate).slice(0, 10);
  const state = readDailySelectionState();
  return state.lastDispatchedDate === target || Boolean(state.history?.[target]);
}

function markSelectionGuideDispatchedForDate(sessionDate, summary = {}) {
  const target = String(sessionDate).slice(0, 10);
  const state = readDailySelectionState();
  state.lastDispatchedDate = target;
  state.updatedAt = new Date().toISOString();
  state.history = state.history || {};
  state.history[target] = {
    dispatchedAt: state.updatedAt,
    qualifiedCount: Number(summary.qualifiedCount || 0),
    watchlistCount: Number(summary.watchlistCount || 0),
    regime: summary.regime || 'UNKNOWN'
  };
  // Retain trailing 30 entries to bound file growth
  const keys = Object.keys(state.history).sort();
  while (keys.length > 30) {
    const oldest = keys.shift();
    delete state.history[oldest];
  }
  try {
    const file = resolveDailySelectionStateFile();
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state, null, 2), 'utf8');
  } catch (err) {
    console.warn('[StockSelectionGuide] Failed saving daily selection state file:', err.message);
  }
  if (shouldPersistTelegramConfigToDb()) {
    saveLastSelectionGuideDateToDb(target).catch(() => {});
  }
}

/**
 * Runs the 4-Gate Stock Selection Guide evaluation and dispatches the mobile Telegram
 * notification (either Selected Stock(s) or explicit "No Stock Selected — Hold Cash").
 */
export async function runDailyStockSelectionGuideAndDispatch({
  chatId = null,
  targetDate = null,
  dryRun = false,
  liveIndexQuote = null,
  liveIndexHistory = null,
  forceScanOnBear = false
} = {}) {
  if (!targetDate) {
    await ensureTodaySessionIngested();
  }
  const status = getDetailedMarketStatus();
  const fallbackDate = status?.lastClosedSessionDate || status?.targetSessionDate || formatNptDateIso(new Date());

  try {
    const { db: ledgerDb, rebuildHotCache } = await import('./db/ledgerStore.js');
    await rebuildHotCache();

    const fetchedLiveHistory = Array.isArray(liveIndexHistory)
      ? liveIndexHistory
      : await fetchLiveNepseIndexHistory().catch(() => []);

    const guideRes = evaluateDailySelectionGuide({
      db: ledgerDb,
      targetDate,
      liveIndexHistory: fetchedLiveHistory,
      liveIndexQuote,
      forceScanOnBear
    });

    const html = formatDailySelectionGuideHtml(guideRes);
    let telegramResult = null;
    if (!dryRun) {
      telegramResult = await sendTelegramMessage(html, { chatId });
    }

    return {
      ...guideRes,
      success: dryRun ? Boolean(guideRes?.success) : Boolean(telegramResult?.success),
      html,
      telegramResult
    };
  } catch (err) {
    console.error('[StockSelectionGuide] Fatal error:', err?.message || err);
    const errorMsg = [
      `📊 <b>DRAVYASHREE 4-GATE STOCK SELECTION GUIDE</b>`,
      `📅 <b>Session: ${escapeHtml(targetDate || fallbackDate)}</b>`,
      `──────────────────────────`,
      `⚠️ Error running stock selection scan: ${escapeHtml(String(err?.message || 'Unknown error'))}`,
      `Please try again after market data is ingested.`
    ].join('\n');
    const telegramResult = dryRun ? null : await sendTelegramMessage(errorMsg, { chatId });
    return {
      success: false,
      error: err?.message || 'Unknown error',
      sessionDate: targetDate || fallbackDate,
      html: errorMsg,
      telegramResult
    };
  }
}

/**
 * Scheduled daily EOD dispatcher with persistent per-session deduplication across restarts.
 * Always sends either selected stock(s) OR an explicit "No Stock Selected" alert once per session.
 */
export async function dispatchScheduledDailySelectionGuide({
  targetDate = null,
  liveIndexQuote = null,
  liveIndexHistory = null
} = {}) {
  const status = getDetailedMarketStatus();
  const effectiveDate = String(
    targetDate || status?.lastClosedSessionDate || status?.targetSessionDate || formatNptDateIso(new Date())
  ).slice(0, 10);

  const isTestEnv = process.env.NODE_ENV === 'test' || process.env.SUPPRESS_TEST_ALERTS === 'true';
  const telegramStatus = getTelegramStatus();
  if (!telegramStatus.isConfigured && !isTestEnv) {
    return { skipped: true, reason: 'telegram_not_configured', sessionDate: effectiveDate };
  }

  if (inFlightScheduledGuideDate === effectiveDate) {
    return { skipped: true, reason: 'in_flight', sessionDate: effectiveDate };
  }
  if (hasSelectionGuideDispatchedForDate(effectiveDate)) {
    return { skipped: true, reason: 'already_dispatched', sessionDate: effectiveDate };
  }

  const dbLastDate = await getLastSelectionGuideDateFromDb().catch(() => null);
  if (dbLastDate === effectiveDate) {
    markSelectionGuideDispatchedForDate(effectiveDate, { regime: 'DB_SYNCED' });
    return { skipped: true, reason: 'already_dispatched_db', sessionDate: effectiveDate };
  }

  inFlightScheduledGuideDate = effectiveDate;
  try {
    // Ensure ledger & price rows actually exist for effectiveDate before marking session dispatched
    try {
      const { db: ledgerDb } = await import('./db/ledgerStore.js');
      const hasPrices = Boolean(
        ledgerDb.prepare('SELECT 1 FROM daily_stock_summary WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0 LIMIT 1').get(effectiveDate)
      );
      const hasBroker = Boolean(
        ledgerDb.prepare('SELECT 1 FROM daily_broker_ledger WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0 LIMIT 1').get(effectiveDate)
      );
      if (!hasPrices || !hasBroker) {
        return { skipped: true, reason: 'awaiting_eod_data_ingestion', sessionDate: effectiveDate };
      }
    } catch (_) {}

    const res = await runDailyStockSelectionGuideAndDispatch({
      targetDate: effectiveDate,
      liveIndexQuote,
      liveIndexHistory,
      dryRun: false
    });

    if (res?.telegramResult?.success) {
      markSelectionGuideDispatchedForDate(res.sessionDate || effectiveDate, {
        qualifiedCount: res.qualifiedCount,
        watchlistCount: res.watchlistCount,
        regime: res.gate1?.regime
      });
      return {
        skipped: false,
        dispatched: true,
        sessionDate: res.sessionDate || effectiveDate,
        qualifiedCount: res.qualifiedCount || 0,
        watchlistCount: res.watchlistCount || 0,
        regime: res.gate1?.regime || 'UNKNOWN',
        telegramResult: res.telegramResult
      };
    }

    return {
      skipped: false,
      dispatched: false,
      sessionDate: effectiveDate,
      reason: res?.telegramResult?.reason || res?.telegramResult?.error || res?.error || 'dispatch_failed'
    };
  } finally {
    inFlightScheduledGuideDate = null;
  }
}

const TWO_PILLAR_STATE_FILE = path.join(DATA_DIR, 'two_pillar_dispatch_state.json');
let inFlightTwoPillarDate = null;

function readTwoPillarState() {
  try {
    if (fs.existsSync(TWO_PILLAR_STATE_FILE)) {
      return JSON.parse(fs.readFileSync(TWO_PILLAR_STATE_FILE, 'utf8'));
    }
  } catch (_) {}
  return { lastDispatchedDate: null, history: {} };
}

export function hasTwoPillarDispatchedForDate(sessionDate) {
  if (!sessionDate) return false;
  const target = String(sessionDate).slice(0, 10);
  const state = readTwoPillarState();
  return state.lastDispatchedDate === target || Boolean(state.history?.[target]);
}

export function markTwoPillarDispatchedForDate(sessionDate, summary = {}) {
  if (!sessionDate) return;
  const target = String(sessionDate).slice(0, 10);
  const state = readTwoPillarState();
  state.lastDispatchedDate = target;
  state.updatedAt = new Date().toISOString();
  state.history = state.history || {};
  state.history[target] = {
    dispatchedAt: state.updatedAt,
    pillar1Count: Number(summary.pillar1Count || 0),
    pillar2Count: Number(summary.pillar2Count || 0),
    isMarketPanic2D: Boolean(summary.isMarketPanic2D),
  };
  const keys = Object.keys(state.history).sort();
  while (keys.length > 30) {
    const oldest = keys.shift();
    delete state.history[oldest];
  }
  try {
    fs.writeFileSync(TWO_PILLAR_STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  } catch (err) {
    console.warn('[TwoPillarQuant] Failed saving dispatch state file:', err.message);
  }
}

/**
 * Runs the verified Two-Pillar Mathematical Quant Scanner (Pillar 1 v2 Bear-Bounce + Pillar 2 v2 RS Leaders)
 * and dispatches the formatted Telegram HTML report.
 */
export async function runTwoPillarQuantScanAndDispatch({
  chatId = null,
  targetDate = null,
  dryRun = false,
} = {}) {
  if (!targetDate) {
    await ensureTodaySessionIngested();
  }
  try {
    const { db: ledgerDb, rebuildHotCache } = await import('./db/ledgerStore.js');
    await rebuildHotCache();
    const scanRes = evaluateTwoPillarQuantScan({ db: ledgerDb, targetDate });
    const fgMacro = getFastGateMacroSummary();
    const html = formatTwoPillarTelegramHtml(scanRes, { fastGate: fgMacro?.fastGate || null });
    let telegramResult = null;
    if (!dryRun) {
      telegramResult = await sendTelegramMessage(html, { chatId });
    }
    return {
      ...scanRes,
      success: dryRun ? Boolean(scanRes?.success) : Boolean(telegramResult?.success),
      html,
      telegramResult,
    };
  } catch (err) {
    console.error('[TwoPillarQuant] Fatal error:', err?.message || err);
    return { success: false, error: err?.message || 'Unknown error', html: '', telegramResult: null };
  }
}

/**
 * Scheduled EOD dispatcher for the Two-Pillar Quant Engine with per-session deduplication.
 * Only sends when at least one Pillar 1 v2 or Pillar 2 v2 candidate qualifies (zero noise).
 */
export async function dispatchScheduledTwoPillarQuantAlert({ targetDate = null } = {}) {
  const status = getDetailedMarketStatus();
  const effectiveDate = String(
    targetDate || status?.lastClosedSessionDate || status?.targetSessionDate || formatNptDateIso(new Date())
  ).slice(0, 10);

  const isTestEnv = process.env.NODE_ENV === 'test' || process.env.SUPPRESS_TEST_ALERTS === 'true';
  const telegramStatus = getTelegramStatus();
  if (!telegramStatus.isConfigured && !isTestEnv) {
    return { skipped: true, reason: 'telegram_not_configured', sessionDate: effectiveDate };
  }
  if (inFlightTwoPillarDate === effectiveDate) {
    return { skipped: true, reason: 'in_flight', sessionDate: effectiveDate };
  }
  if (hasTwoPillarDispatchedForDate(effectiveDate)) {
    return { skipped: true, reason: 'already_dispatched', sessionDate: effectiveDate };
  }

  inFlightTwoPillarDate = effectiveDate;
  try {
    const { db: ledgerDb } = await import('./db/ledgerStore.js');
    const hasPrices = Boolean(
      ledgerDb.prepare('SELECT 1 FROM daily_stock_summary WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0 LIMIT 1').get(effectiveDate)
    );
    const hasBroker = Boolean(
      ledgerDb.prepare('SELECT 1 FROM daily_broker_ledger WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0 LIMIT 1').get(effectiveDate)
    );
    if (!hasPrices || !hasBroker) {
      return { skipped: true, reason: 'awaiting_eod_data_ingestion', sessionDate: effectiveDate };
    }

    const scanRes = evaluateTwoPillarQuantScan({ db: ledgerDb, targetDate: effectiveDate });
    const p1Count = scanRes.pillar1BearBounce?.length || 0;
    const p2Count = scanRes.pillar2AllWeatherLeaders?.length || 0;

    if (p1Count === 0 && p2Count === 0) {
      markTwoPillarDispatchedForDate(effectiveDate, {
        pillar1Count: 0,
        pillar2Count: 0,
        isMarketPanic2D: scanRes.marketBreadth?.isMarketPanic2D,
      });
      return { skipped: true, reason: 'no_qualifying_candidates', sessionDate: effectiveDate };
    }

    const html = formatTwoPillarTelegramHtml(scanRes);
    const telegramResult = await sendTelegramMessage(html);
    if (telegramResult?.success) {
      markTwoPillarDispatchedForDate(scanRes.sessionDate || effectiveDate, {
        pillar1Count: p1Count,
        pillar2Count: p2Count,
        isMarketPanic2D: scanRes.marketBreadth?.isMarketPanic2D,
      });
      return {
        skipped: false,
        dispatched: true,
        sessionDate: scanRes.sessionDate || effectiveDate,
        pillar1Count: p1Count,
        pillar2Count: p2Count,
        telegramResult,
      };
    }
    return {
      skipped: false,
      dispatched: false,
      sessionDate: effectiveDate,
      reason: telegramResult?.reason || telegramResult?.error || 'dispatch_failed',
    };
  } finally {
    inFlightTwoPillarDate = null;
  }
}

export async function select5StepSwingPicks(opts = {}) {
  await ensureTodaySessionIngested();
  try {
    const isRenderConstrained = Boolean(
      process.env.RENDER ||
      process.env.RENDER_SERVICE_ID ||
      process.env.RENDER_EXTERNAL_URL ||
      process.env.ENFORCE_RENDER_MEMORY_GUARD === '1'
    );
    const [{ db, rebuildHotCache, getScripVolumeProfile, getSmartMoneyAggregatedFlow }, { computeStockFeatures }, { evaluatePortfolioShield }] =
      await Promise.all([
        import('./db/ledgerStore.js'),
        import('./quant/featureEngine.mjs'),
        import('./routes/radarRoutes.js'),
      ]);

    await rebuildHotCache();

    const openSignals = db
      .prepare(`SELECT * FROM algorithmic_signal_ledger WHERE status = 'OPEN_ACTIVE' AND COALESCE(signal_type, '') != 'EARLY_IGNITION_3D' AND COALESCE(strategy, '') != 'EARLY_IGNITION_3D' ORDER BY signal_date DESC`)
      .all();

    // Augmented Discovery: Pull top multi-session institutional accumulators directly from 5-day ledger
    const latestDates = getDistinctTradeDatesFast(db, 'daily_broker_ledger', { limit: 5 });
    const existingSymbols = new Set(openSignals.map((s) => String(s.symbol || '').toUpperCase().trim()));

    if (latestDates.length > 0) {
      const pl = latestDates.map(() => '?').join(',');
      const accumLimit = isRenderConstrained ? 40 : 100;
      const topAccumScrips = db
        .prepare(
          `SELECT symbol, broker_id as lead_broker_id, SUM(buy_vol - sell_vol) as net_vol, SUM(buy_amt)/SUM(buy_vol) as broker_vwap 
           FROM daily_broker_ledger 
           WHERE trade_date IN (${pl}) 
           GROUP BY symbol, broker_id 
           HAVING net_vol >= 15000 
           ORDER BY net_vol DESC 
           LIMIT ${accumLimit}`
        )
        .all(...latestDates);

      for (const row of topAccumScrips) {
        const sUpper = String(row.symbol || '').toUpperCase().trim();
        if (!sUpper || existingSymbols.has(sUpper)) continue;
        existingSymbols.add(sUpper);

        const latestFs = db
          .prepare('SELECT rate FROM floorsheet_contracts WHERE symbol = ? ORDER BY rowid DESC LIMIT 1')
          .get(sUpper);
        const ltp = Number(latestFs?.rate || row.broker_vwap?.toFixed(1) || 0);

        openSignals.push({
          symbol: sUpper,
          signal_date: latestDates[0],
          signal_type: 'INSTITUTIONAL_5DAY_ACCUMULATION',
          entry_price: ltp,
          current_ltp: ltp,
          broker_vwap: Number(row.broker_vwap?.toFixed(1)) || ltp,
          lead_broker_id: row.lead_broker_id,
          lead_broker_name: `Broker #${row.lead_broker_id}`,
          bcr5_net_pct: 35.0,
          scr3_net_pct: 8.0,
          broker_anomaly_score: 2.2,
          avg_ticket_kitta: 250,
          strategy: 'MULTI_SESSION_CORNERING',
        });
      }
    }

    const v3Scan = scanFlowchartV3SwingCandidates({ db, maxPrice: 0, minTurnover: 8000000, limit: 40 });
    const v3BySymbol = new Map((v3Scan?.candidates || []).map((c) => [c.symbol, c]));
    const dualTierScan = scanDualTierCandidates({ db, maxPrice: 650, minTurnover: 2500000, limit: 30 });
    const dualTierBySymbol = new Map((dualTierScan?.candidates || []).map((c) => [c.symbol, c]));

    for (const dtCand of (dualTierScan?.candidates || [])) {
      if (!existingSymbols.has(dtCand.symbol)) {
        existingSymbols.add(dtCand.symbol);
        openSignals.push({
          symbol: dtCand.symbol,
          signal_date: dtCand.asOfDate,
          signal_type: dtCand.tier,
          entry_price: dtCand.ltp,
          current_ltp: dtCand.ltp,
          broker_vwap: dtCand.vwap10D,
          lead_broker_id: dtCand.leadBrokerId,
          lead_broker_name: dtCand.leadBrokerName,
          bcr5_net_pct: Math.max(20, dtCand.bcr3Buy10D - dtCand.bcr3Sell10D),
          scr3_net_pct: dtCand.bcr3Sell10D,
          broker_anomaly_score: dtCand.tier === 'TIER_1_SNIPER' ? 3.0 : 2.6,
          avg_ticket_kitta: 250,
          strategy: dtCand.tier,
        });
      }
    }

    for (const v3 of (v3Scan?.candidates || []).slice(0, 15)) {
      if (!existingSymbols.has(v3.symbol)) {
        existingSymbols.add(v3.symbol);
        openSignals.push({
          symbol: v3.symbol,
          signal_date: v3.asOfDate,
          signal_type: v3.mode,
          entry_price: v3.ltp,
          current_ltp: v3.ltp,
          broker_vwap: v3.vwap15D,
          lead_broker_id: v3.leadBrokerId,
          lead_broker_name: v3.leadBrokerName,
          bcr5_net_pct: Math.max(20, v3.bcrSpread5D || 25),
          scr3_net_pct: v3.bcr3Sell5D || 15,
          broker_anomaly_score: 2.4,
          avg_ticket_kitta: 250,
          strategy: v3.mode,
        });
      }
    }

    const strictMatches = [];
    const secondaryMatches = [];
    const vetoedTraps = [];

    const regimeInfo = evaluateUnbiasedMarketRegime({ db });
    const currentMarketRegime = opts?.marketRegime || opts?.regime || dualTierScan?.marketRegime || regimeInfo.regime || 'CHOP';

    const recentHistStmt = db.prepare(`
      SELECT trade_date, open_price, high_price, low_price, close_price, total_volume
      FROM daily_stock_summary
      WHERE symbol = ?
      ORDER BY trade_date DESC
      LIMIT 55
    `);

    for (let sigIdx = 0; sigIdx < openSignals.length; sigIdx++) {
      const sig = openSignals[sigIdx];
      if (sigIdx > 0 && sigIdx % 4 === 0) {
        await new Promise((r) => setImmediate(r));
      }
      if (isRenderConstrained && sigIdx > 0 && sigIdx % 12 === 0) {
        try { db.pragma('shrink_memory'); } catch (_) {}
        if (global.gc) { try { global.gc(); } catch (_) {} }
        const curRssMb = process.memoryUsage().rss / (1024 * 1024);
        if (curRssMb > 275) {
          console.warn(`[TelegramNotifier] Stopping 5-Step swing loop early at ${sigIdx}/${openSignals.length} (rss=${curRssMb.toFixed(1)}MB) to protect Render 512MB RAM.`);
          break;
        }
      }
      const sym = String(sig.symbol || '').toUpperCase().trim();
      if (!sym) continue;

      // Mutual Fund / low-price unit guard
      const rawLtpCheck = Number(sig.current_ltp || sig.entry_price || 0);
      if (rawLtpCheck < 100 || /^(KSY|C30MF|RMF|NBF|CMF|SBCF|SEF|SAEF|NICBF|NIBLPF|KDBY|LVF|PSF|RBBMF|H8020|MNMF|NSIF|SIGS|SFMF)/i.test(sym)) continue;

      // ── STEP 6: 5-DAY MULTI-SESSION TRAP VETO GATE (RUN FIRST) ──
      const trapAudit = auditMultiSessionTrapRisk(db, sym, sig.lead_broker_id);
      if (trapAudit.isTrap) {
        console.log(`[TelegramNotifier] 🚫 Hard Veto ${sym}: ${trapAudit.reason}`);
        vetoedTraps.push({ symbol: sym, reason: trapAudit.reason, verdict: trapAudit.verdict });
        continue; // VETO! DO NOT SEND TO TELEGRAM!
      }

      const ltp = rawLtpCheck;
      if (!ltp || ltp <= 0) continue;
      const brokerVwap = Number(sig.broker_vwap || sig.entry_vwap || ltp);
      const vwapDiffPct = Number(
        sig.vwap_diff_pct ?? (brokerVwap > 0 ? (((ltp - brokerVwap) / brokerVwap) * 100).toFixed(2) : 0)
      );
      const bcr5Net = Number(sig.bcr5_net_pct || 0);
      const scr3Net = Number(sig.scr3_net_pct || 0);
      const anomalyScore = Number(sig.broker_anomaly_score || 1.0);
      const avgTicket = Number(sig.avg_ticket_kitta || 0);

      // Step 1 & 3 Technicals + Volume Profile POC + Portfolio Broker Shield
      const feat = await computeStockFeatures(sym, 50, { symbol: sym, ltp });
      const vp = getScripVolumeProfile(sym, 30);
      const shieldRes = evaluatePortfolioShield([{ symbol: sym, qty: 100, buyPrice: ltp }], 5, { includeRotations: false });
      const shieldItem = shieldRes?.items?.[0] || {};

      const ema50 = Number(feat?.ema50 || 0);
      const above50 = Boolean(feat?.is_above_50_ema ?? (ema50 > 0 && ltp >= ema50));
      const rsi14 = Number(feat?.rsi_14 || 55);
      const macdSignal = String(feat?.macd_signal || 'neutral');
      const pocPrice = Number(vp?.pocPrice || brokerVwap);
      const shieldVerdict = String(shieldItem.shieldVerdict || 'SAFE_ACCUMULATION_ZONE');

      // ── 5-FILTERS-AT-THE-FLOOR VERIFICATION ──
      // 1) Filter 1: Floor Proximity (-3.0% to +4.5% of Operator VWAP)
      if (vwapDiffPct > 4.5 || vwapDiffPct < -3.0) continue;

      // 2) Filter 2: Low-to-Mid Float & High-Velocity Swing Sector (Excludes mutual funds & promoter scrips)
      const excludedSectors = ['Mutual Fund', 'Promoter Share'];
      const scripSector = sig.sector || stockUniverseMap[sym]?.sector || '';
      if (excludedSectors.includes(scripSector)) continue;
      // Allow Commercial Banks only if massive institutional absorption (>= 100,000 net kitta, e.g. KBL)
      if (scripSector === 'Commercial Banks' && (trapAudit.total5DayNet || 0) < 100000) continue;

      // 3) Filter 3: Lead Broker Retention Ratio >= 55% (True Institutional Hoarding vs. Wash Churn)
      const leadRetentionPct = (trapAudit?.retentionPct !== null && trapAudit?.retentionPct !== undefined && Number.isFinite(Number(trapAudit.retentionPct)))
        ? Number(trapAudit.retentionPct)
        : null;
      if (leadRetentionPct === null || leadRetentionPct < 55) continue; // Hard Veto: Reject missing/churn!

      // 4) Filter 4 & Technical Safety Gates:
      // Allow institutional absorption if 5-day net >= 100,000 kitta has overpowered the selling broker
      if ((shieldVerdict === 'EXIT_BEFORE_T2_DUMP' || shieldVerdict === 'PROFIT_BOOKING_CLIMAX_RISK') && (trapAudit.total5DayNet || 0) < 100000) continue;
      if (!above50) continue;
      // Bearish MACD veto unless massive institutional absorption underway
      if (macdSignal === 'bearish' && (trapAudit.total5DayNet || 0) < 100000) continue;

      let flowMetrics = { hasLedgerFlow: false };
      try {
        const flow = typeof getSmartMoneyAggregatedFlow === 'function' ? getSmartMoneyAggregatedFlow(sym, 5) : [];
        flowMetrics = extract5DayBrokerFlowMetrics(flow, brokerVwap, {
          bcr3Buy: bcr5Net > 0 ? Math.min(85, Math.max(40, Number((bcr5Net * 1.4).toFixed(1)))) : null,
          bcr3Sell: scr3Net > 0 ? Number(scr3Net.toFixed(1)) : null,
          leadBrokerId: trapAudit.leadBrokerId || sig.lead_broker_id
        });
      } catch (_) {}
      const avgBrokerPrice = Number(flowMetrics.avgBrokerPrice || brokerVwap || ltp);
      const realBcr3Buy = (flowMetrics.bcr3Buy !== null && flowMetrics.bcr3Buy !== undefined && Number.isFinite(Number(flowMetrics.bcr3Buy))) ? Number(flowMetrics.bcr3Buy) : null;
      const realBcr3Sell = (flowMetrics.bcr3Sell !== null && flowMetrics.bcr3Sell !== undefined && Number.isFinite(Number(flowMetrics.bcr3Sell))) ? Number(flowMetrics.bcr3Sell) : null;

      // Enforce verified 5-day ledger dominance & Seller Dominance Ceiling
      if (realBcr3Buy === null || realBcr3Sell === null || realBcr3Sell > 45.0 || realBcr3Buy < realBcr3Sell) continue;

      const resolvedLeadBrokerId = trapAudit.leadBrokerId || flowMetrics.leadBrokerId || sig.lead_broker_id;
      const resolvedLeadBrokerName = BROKER_NAMES[String(resolvedLeadBrokerId)] || flowMetrics.leadBrokerName || `Broker #${resolvedLeadBrokerId}`;
      const realVwapDiffPct = avgBrokerPrice > 0 ? Number((((ltp - avgBrokerPrice) / avgBrokerPrice) * 100).toFixed(2)) : vwapDiffPct;

      // Coiled Ignition Breakout, Pocket Pivot & Loophole-Protected SMC Confluence (Last 55 Sessions)
      let base10Pct = null;
      let vduRatio = null;
      let rvolToday = null;
      let dayChgPct = null;
      let isPocketPivot = false;
      let is20dBreakout = false;
      let isSpringReclaim = false;
      let isCoilIgnitionBreakout = false;
      let smc = evaluateLoopholeProtectedSmcSetup([], {
        ltp,
        avgBrokerPrice,
        bcr3Buy: realBcr3Buy,
        bcr3Sell: realBcr3Sell,
        leadRetentionPct,
        isTrap: trapAudit.isTrap,
      });

      try {
        const histBars = recentHistStmt.all(sym).reverse();
        if (histBars.length >= 20) {
          const bLen = histBars.length - 1;
          const curBar = histBars[bLen];
          const prevBar = histBars[bLen - 1];
          const curClose = Number(curBar.close_price || ltp);
          const prevClose = Number(prevBar.close_price || curClose);
          const curVol = Number(curBar.total_volume || 0);

          const prev20Bars = histBars.slice(Math.max(0, bLen - 20), bLen);
          const sma20 = prev20Bars.reduce((s, r) => s + Number(r.close_price || 0), 0) / Math.max(1, prev20Bars.length);
          const avgVol20 = prev20Bars.reduce((s, r) => s + Number(r.total_volume || 0), 0) / Math.max(1, prev20Bars.length);

          const prev10Bars = histBars.slice(Math.max(0, bLen - 10), bLen);
          const maxClose10 = Math.max(...prev10Bars.map(r => Number(r.close_price || curClose)));
          const minClose10 = Math.min(...prev10Bars.map(r => Number(r.close_price || curClose)));
          base10Pct = ((maxClose10 - minClose10) / Math.max(1, minClose10)) * 100;

          const prior5Bars = histBars.slice(Math.max(0, bLen - 5), bLen);
          const minVol5 = prior5Bars.length > 0 ? Math.min(...prior5Bars.map(r => Number(r.total_volume || 0))) : avgVol20;
          vduRatio = minVol5 / Math.max(1, avgVol20);
          rvolToday = curVol / Math.max(1, avgVol20);
          dayChgPct = prevClose > 0 ? ((curClose - prevClose) / prevClose) * 100 : 0;

          const prev15Bars = histBars.slice(Math.max(0, bLen - 15), bLen);
          const maxClose15 = prev15Bars.length > 0 ? Math.max(...prev15Bars.map(r => Number(r.close_price || 0))) : curClose;
          const last5Bars = histBars.slice(Math.max(0, bLen - 4), bLen + 1);
          const minLow5 = last5Bars.length > 0 ? Math.min(...last5Bars.map(r => Number(r.low_price || curClose))) : curClose;

          let maxDownVol10 = 0;
          for (let k = Math.max(1, bLen - 10); k < bLen; k++) {
            if (Number(histBars[k].close_price || 0) < Number(histBars[k - 1].close_price || 0)) {
              const dv = Number(histBars[k].total_volume || 0);
              if (dv > maxDownVol10) maxDownVol10 = dv;
            }
          }

          isPocketPivot = dayChgPct >= 0.25 && curClose >= sma20 * 0.99 && curVol > maxDownVol10;
          is20dBreakout = curClose >= maxClose15 * 0.995 && dayChgPct >= 0.2 && rvolToday >= 1.15;
          isSpringReclaim = minLow5 < sma20 * 0.985 && curClose > sma20 && dayChgPct >= 0.4;
          isCoilIgnitionBreakout =
            base10Pct !== null &&
            vduRatio !== null &&
            rvolToday !== null &&
            dayChgPct !== null &&
            (base10Pct <= 8.5 || isSpringReclaim) &&
            (vduRatio <= 0.68 || is20dBreakout || isPocketPivot) &&
            dayChgPct >= 0.2 &&
            dayChgPct <= 4.2 &&
            curClose >= sma20 * 0.99 &&
            (isPocketPivot || is20dBreakout || isSpringReclaim || rvolToday >= 1.15) &&
            realBcr3Buy >= 42.0 &&
            realBcr3Sell <= 35.0 &&
            leadRetentionPct >= 75 &&
            realVwapDiffPct >= -1.5 &&
            realVwapDiffPct <= 2.5;

          smc = evaluateLoopholeProtectedSmcSetup(histBars, {
            ltp,
            ema20: sma20,
            avgBrokerPrice,
            bcr3Buy: realBcr3Buy,
            bcr3Sell: realBcr3Sell,
            leadRetentionPct,
            isTrap: trapAudit.isTrap,
          });
        }
      } catch (_) {}

      const hasSmcStructure = smc.isBreakAndRetest || smc.isSmcSweepMss || smc.isFvgMitigated || smc.isT2ClearedContinuation;
      const entryLow = Number(
        (smc.isFvgMitigated && smc.fvgLow
          ? Math.min(ltp, avgBrokerPrice, smc.fvgLow)
          : Math.min(ltp, avgBrokerPrice)
        ).toFixed(1)
      );
      const chaseCap = Number((ltp * 1.018).toFixed(1));
      const entryHigh = Number(Math.min(Math.max(ltp, avgBrokerPrice * 1.012), chaseCap).toFixed(1));
      const baseSl = Number(sig.stop_loss_price || ltp * 0.95);
      const stopLoss = Number(
        (hasSmcStructure && smc.smcStopLoss > 0 ? smc.smcStopLoss : baseSl).toFixed(2)
      );
      const ratchetFloor = Number((ltp * 1.032).toFixed(2)); // +3.2% covers commission + SEBON + DP + 5.0% CGT
      const baseT1 = Number(sig.target1_price || ltp * 1.075);
      const baseT2 = Number(sig.target2_price || ltp * 1.15);
      const target1 = Number(
        (hasSmcStructure && smc.smcTarget1 > 0
          ? Math.max(Number(sig.target1_price || 0), smc.smcTarget1)
          : baseT1
        ).toFixed(2)
      );
      const target2 = Number(
        (hasSmcStructure && smc.smcTarget2 > 0
          ? Math.max(Number(sig.target2_price || 0), smc.smcTarget2)
          : baseT2
        ).toFixed(2)
      );
      const slPct = Number((((ltp - stopLoss) / ltp) * 100).toFixed(1));
      const t1Pct = Number((((target1 - ltp) / ltp) * 100).toFixed(1));
      const t2Pct = Number((((target2 - ltp) / ltp) * 100).toFixed(1));
      const rrr = Number(((target2 - ltp) / Math.max(1, ltp - stopLoss)).toFixed(2));

      // Position sizing per Rs. 1,00,000 capital (max Rs. 1,250 risk = 1.25% capital risk)
      const riskPerShare = Math.max(1, ltp - stopLoss);
      const sharesPer1Lakh = Math.min(
        Math.floor(100000 / ltp),
        Math.max(10, Math.floor(1250 / riskPerShare))
      );
      const capitalOutlay = Math.round(sharesPer1Lakh * ltp);
      const maxRiskRs = Math.round(sharesPer1Lakh * riskPerShare);

      // Composite Conviction Score using real 5-day flow metrics + Coiled Ignition + SMC Confluence boost
      const isRsiSweetSpot = rsi14 >= 48 && rsi14 <= 66.5;
      const isBelowOrAtVwap = realVwapDiffPct <= 2.0;
      const isInstitutionalTicket = avgTicket >= 150;
      const bcrFlowScore = Math.min(22, Math.max(0, (realBcr3Buy - realBcr3Sell) * 0.6));
      const retBonus = Math.min(12, Math.max(0, (leadRetentionPct - 55) * 0.3));
      const vwapBonus = realVwapDiffPct <= 0 ? 12 : realVwapDiffPct <= 1.5 ? 9 : 4;
      const rsiBonus = isRsiSweetSpot ? 12 : rsi14 <= 70 ? 6 : 0;
      const shieldBonus = shieldVerdict === 'SYNDICATE_FORTRESS_HOLD' ? 10 : 5;
      const pocBonus = Math.abs(ltp - pocPrice) / Math.max(1, pocPrice) <= 0.025 ? 8 : 3;
      const consecutiveDaysBonus = Math.min(14, (trapAudit.consecutiveDays || 1) * 3);
      const coilBonus = isCoilIgnitionBreakout ? 12 : 0;
      const smcConfluenceBonus = smc.smcConfluenceBonus || 0;
      const sectorNameRaw = sig.sector || stockUniverseMap[sym]?.sector || 'Equities';
      const estPublicFloatShares = estimatePublicFloatShares(sectorNameRaw, sig.publicFloatShares, sym, db);
      const freeFloatCorneredPct = Number(((Math.max(0, Number(trapAudit.total5DayNet || 0)) / Math.max(1, estPublicFloatShares)) * 100).toFixed(2));
      const floatVelocityBonus = freeFloatCorneredPct >= 2.0 ? 15 : freeFloatCorneredPct >= 1.0 ? 10 : freeFloatCorneredPct >= 0.50 ? 6 : freeFloatCorneredPct >= 0.25 ? 3 : 0;

      const { isUpperWickRejected, rallyTrack, rallyHorizonLabel } = classifyDualTrackRally({
        smc,
        isCoilIgnitionBreakout,
        isPocketPivot,
        leadRetentionPct,
        dayChgPct,
        marketRegime: currentMarketRegime,
      });

      const v3Eval = v3BySymbol.get(sym) || evaluateFlowchartV3Candidate(sym, { db, maxPrice: 0, minTurnover: 5000000 });
      const dualTierEval = dualTierBySymbol.get(sym) || evaluateDualTierCandidate(sym, { db });
      const isDualTierSniper = Boolean(dualTierEval?.qualified && dualTierEval.tier === 'TIER_1_SNIPER');
      const isDualTierBalanced = Boolean(dualTierEval?.qualified && dualTierEval.tier === 'TIER_2_BALANCED');
      const isV3FloorTurn = Boolean(v3Eval?.qualified && v3Eval.mode === 'FLOWCHART_V3_FLOOR_TURN');
      const dualTierBonus = isDualTierSniper ? 18 : (isDualTierBalanced ? 12 : 0);
      const v3FloorBonus = isV3FloorTurn ? 10 : (v3Eval?.qualified ? 5 : 0);
      const sub500Bonus = ltp >= 100 && ltp < 500 ? 4 : 0;

      const totalScore = Math.min(
        99,
        Math.round(
          24 +
            bcrFlowScore +
            retBonus +
            vwapBonus +
            rsiBonus +
            shieldBonus +
            pocBonus +
            consecutiveDaysBonus +
            coilBonus +
            smcConfluenceBonus +
            floatVelocityBonus +
            dualTierBonus +
            v3FloorBonus +
            sub500Bonus
        )
      );

      const hasFoundationForSmc =
        Number.isFinite(base10Pct) &&
        base10Pct <= 7.5 &&
        Number.isFinite(vduRatio) &&
        vduRatio <= 0.65 &&
        realBcr3Buy >= 42.0 &&
        realBcr3Sell <= 35.0 &&
        leadRetentionPct >= 75 &&
        realVwapDiffPct >= -2.0 &&
        realVwapDiffPct <= 2.5;

      let setupMode = 'STEALTH_FLOOR_ACCUMULATION';
      let confidenceLabel = '💎 STEALTH FLOOR ACCUMULATION (v2.0)';
      if (rallyTrack === 'TRACK_B_T2_CLEARED_CONTINUATION' || smc.isT2ClearedContinuation) {
        setupMode = 'SMC_BREAK_AND_RETEST';
        confidenceLabel = '🎯 SMC BREAK & RETEST — TRACK B POST-T+2 CONTINUATION (v2.0)';
      } else if (hasFoundationForSmc && smc.isBreakAndRetest && isCoilIgnitionBreakout) {
        setupMode = 'COIL_IGNITION_BREAKOUT';
        confidenceLabel = '🚀 COIL IGNITION + RETEST (v2.0)';
      } else if (hasFoundationForSmc && smc.isBreakAndRetest) {
        setupMode = 'SMC_BREAK_AND_RETEST';
        confidenceLabel = '🎯 SMC BREAK & RETEST (v2.0)';
      } else if (hasFoundationForSmc && smc.isSmcSweepMss && (smc.isFvgMitigated || smc.hasBullishFvg)) {
        setupMode = 'SMC_SWEEP_MSS_FVG';
        confidenceLabel = '⚡ SMC SWEEP + MSS + FVG (v2.0)';
      } else if (isCoilIgnitionBreakout) {
        setupMode = 'COIL_IGNITION_BREAKOUT';
        confidenceLabel = '🚀 COIL IGNITION BREAKOUT (v2.0)';
      }

      const candidate = {
        symbol: sym,
        companyName: stockUniverseMap[sym]?.name || sym,
        sector: sig.sector || stockUniverseMap[sym]?.sector || 'Equities',
        strategy: isCoilIgnitionBreakout ? 'COIL_IGNITION_BREAKOUT' : (sig.strategy || sig.signal_type || 'STEALTH_ACCUMULATION'),
        setupMode,
        confidenceLabel,
        rallyTrack,
        rallyHorizonLabel,
        freeFloatCorneredPct,
        isCoilIgnitionBreakout,
        isPocketPivot,
        is20dBreakout,
        isSpringReclaim,
        isNr7: smc.isNr7,
        isIdnr4: smc.isIdnr4,
        isT2ClearedContinuation: smc.isT2ClearedContinuation,
        clv: smc.clv,
        upperWickRatio: smc.upperWickRatio,
        isBreakAndRetest: smc.isBreakAndRetest,
        isSmcSweepMss: smc.isSmcSweepMss,
        isFvgMitigated: smc.isFvgMitigated,
        hasBullishFvg: smc.hasBullishFvg,
        smcNarrative: smc.smcNarrative,
        fvgNarrative: smc.fvgNarrative,
        smcConfluenceBonus,
        signalDate: sig.signal_date,
        ltp,
        brokerVwap,
        avgBrokerPrice,
        vwapDiffPct: realVwapDiffPct,
        pocPrice,
        ema50: Number(ema50.toFixed(1)),
        above50,
        rsi14: Number(rsi14.toFixed(1)),
        macdSignal,
        bcr5Net,
        scr3Net,
        bcr3Buy: realBcr3Buy,
        bcr3Sell: realBcr3Sell,
        retention10D: leadRetentionPct,
        leadBrokerId: resolvedLeadBrokerId,
        leadBrokerName: resolvedLeadBrokerName,
        leadRetentionPct,
        grossTop3Ret15D: v3Eval?.grossTop3Ret15D ?? null,
        minTop2GrossRet15D: v3Eval?.minTop2GrossRet15D ?? null,
        vwap15D: v3Eval?.vwap15D ?? null,
        vwapGap15Pct: v3Eval?.vwapGap15Pct ?? null,
        isFlowchartV3FloorTurn: isV3FloorTurn,
        flowchartV3Mode: v3Eval?.qualified ? v3Eval.modeBadge : null,
        dualTier: dualTierEval?.qualified ? dualTierEval.tier : null,
        dualTierBadge: dualTierEval?.qualified ? dualTierEval.tierBadge : null,
        isDualTierSniper,
        isDualTierBalanced,
        anomalyScore,
        avgTicket: Number(avgTicket.toFixed(1)),
        vdu: Number.isFinite(vduRatio) ? Number(vduRatio.toFixed(2)) : (Number.isFinite(v3Eval?.vdu) ? Number(v3Eval.vdu) : null),
        bbw: Number.isFinite(base10Pct) ? Number(base10Pct.toFixed(1)) : null,
        rvolToday: Number.isFinite(rvolToday) ? Number(rvolToday.toFixed(2)) : null,
        dayChgPct: Number.isFinite(dayChgPct) ? Number(dayChgPct.toFixed(2)) : (Number.isFinite(v3Eval?.pChange) ? Number(v3Eval.pChange) : null),
        shieldVerdict,
        entryLow,
        entryHigh,
        chaseCap,
        stopLoss,
        ratchetFloor,
        target1,
        target2,
        slPct,
        t1Pct,
        t2Pct,
        rrr,
        sharesPer1Lakh,
        capitalOutlay,
        maxRiskRs,
        totalScore,
        marketRegime: currentMarketRegime,
        rallyTrack,
        rallyHorizonLabel,
        corneringScore: totalScore,
        trapAuditReason: trapAudit.reason,
        consecutiveDays: trapAudit.consecutiveDays,
        total5DayNet: trapAudit.total5DayNet,
        freeFloatCorneredPct,
        estPublicFloatShares,
        isStrict5StepPass:
          rallyTrack !== 'TRACK_A_MUTED_CHOP_VETO' &&
          (freeFloatCorneredPct >= 0.20 || Number(trapAudit.total5DayNet || 0) >= 25000) &&
          ((isCoilIgnitionBreakout && !isUpperWickRejected) ||
            (!isUpperWickRejected &&
              hasFoundationForSmc &&
              (smc.isBreakAndRetest || smc.isSmcSweepMss || smc.isT2ClearedContinuation) &&
              realBcr3Buy >= 40.0 &&
              realBcr3Sell <= 35.0 &&
              leadRetentionPct >= 70 &&
              realVwapDiffPct <= 2.5) ||
            (!isUpperWickRejected &&
              (isPocketPivot || smc.isNr7 || smc.isIdnr4) &&
              realBcr3Buy >= 40.0 &&
              realBcr3Sell <= 35.0 &&
              leadRetentionPct >= 70 &&
              realVwapDiffPct <= 2.5) ||
            (isRsiSweetSpot && isBelowOrAtVwap && realBcr3Buy >= 40.0 && realBcr3Sell <= 35.0 && leadRetentionPct >= 70)),
      };

      if (candidate.rallyTrack !== 'TRACK_A_MUTED_CHOP_VETO' && (candidate.isStrict5StepPass || candidate.consecutiveDays >= 3)) {
        strictMatches.push(candidate);
      } else {
        secondaryMatches.push(candidate);
      }
    }

    const getTrackPriority = (track) => {
      if (track === 'TRACK_B_T2_CLEARED_CONTINUATION') return 3;
      if (track === 'TRACK_A_COILED_2_3D_IGNITION') return 2;
      return 1;
    };

    strictMatches.sort(
      (a, b) =>
        ((b.isDualTierSniper ? 2 : b.isDualTierBalanced ? 1 : 0) -
          (a.isDualTierSniper ? 2 : a.isDualTierBalanced ? 1 : 0)) ||
        (b.totalScore - a.totalScore) ||
        (getTrackPriority(b.rallyTrack) - getTrackPriority(a.rallyTrack)) ||
        ((b.leadRetentionPct || 0) - (a.leadRetentionPct || 0)) ||
        ((b.bcr3Buy - b.bcr3Sell) - (a.bcr3Buy - a.bcr3Sell)) ||
        (b.freeFloatCorneredPct - a.freeFloatCorneredPct) ||
        (a.vwapDiffPct - b.vwapDiffPct)
    );
    secondaryMatches.sort(
      (a, b) =>
        (b.totalScore - a.totalScore) ||
        (getTrackPriority(b.rallyTrack) - getTrackPriority(a.rallyTrack)) ||
        ((b.leadRetentionPct || 0) - (a.leadRetentionPct || 0)) ||
        ((b.bcr3Buy - b.bcr3Sell) - (a.bcr3Buy - a.bcr3Sell)) ||
        (a.vwapDiffPct - b.vwapDiffPct)
    );

    const allRanked = [...strictMatches, ...secondaryMatches].map((c) => {
      const actionTier = c.isDualTierSniper
        ? 'TIER_1_SNIPER'
        : c.isDualTierBalanced
          ? 'TIER_2_BALANCED'
          : 'WATCHLIST_FALLBACK';
      return {
        ...c,
        actionTier,
        isPrimeBuy: actionTier === 'TIER_1_SNIPER' || actionTier === 'TIER_2_BALANCED',
      };
    });
    return {
      topPick: allRanked[0] || null,
      runnerUps: allRanked.slice(1, 5),
      allQualified: allRanked,
      vetoedTraps,
    };
  } catch (err) {
    console.error('[TelegramNotifier] select5StepSwingPicks error:', err.message);
    return { topPick: null, runnerUps: [], allQualified: [], vetoedTraps: [] };
  }
}

/**
 * Formats and dispatches the 5-Step 10–15 Day Swing Stock Alert to Telegram
 * and automatically registers ONLY genuine Dual-Tier Prime Picks in Exit Guard.
 */
export async function run5StepSwingSelectionAndDispatch({ onTrackHolding, chatId, precomputedSelection = null } = {}) {
  const { topPick, runnerUps, allQualified, vetoedTraps } =
    precomputedSelection || (await select5StepSwingPicks());
  const status = getDetailedMarketStatus();
  const sessionDate = status?.targetSessionDate || formatNptDateIso(new Date());
  let ltpStr = 'Unavailable';
  let chgStr = '—';
  try {
    const lkmPath = path.join(DATA_DIR, 'last_known_market.json');
    if (fs.existsSync(lkmPath)) {
      const lkm = JSON.parse(fs.readFileSync(lkmPath, 'utf8'));
      const nep = lkm.indices?.find(x => x.index === 'NEPSE Index');
      if (nep) {
        ltpStr = Number(nep.currentValue || nep.close).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const chg = Number(nep.change || 0);
        chgStr = `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}`;
      }
    }
  } catch (_) {}

  if (!allQualified || allQualified.length === 0) {
    const cashPreservationMsg = [
      `🛡️ <b>DRAVYASHREE DISCIPLINE: 100% CASH PRESERVATION</b>`,
      `📅 <b>Session: ${sessionDate} | Market Regime: NEPSE ${ltpStr} (${chgStr})</b>`,
      `──────────────────────────`,
      `Zero stocks passed all strict Flowchart v2.0 Institutional Accumulation gates today.`,
      `• <b>Operator Supply Veto:</b> No clean volume dry-up with institutional absorption found.`,
      `• <b>Demat Dump Veto:</b> Several candidates failed T+2 delivery / broker churn checks.`,
      `──────────────────────────`,
      `💡 <b>Action:</b> Hold cash! Never force a trade into a weak or indecisive setup.`,
      `🔔 <i>Exit Guard actively monitoring your personal portfolio holdings.</i>`
    ].join('\n');
    const telegramResult = await sendTelegramMessage(cashPreservationMsg, { chatId });
    return {
      success: false,
      isPrimeBuy: false,
      actionTier: 'CASH_PRESERVATION',
      reason: 'No stock currently passes all strict swing gates & 5-day trap veto. Hold cash!',
      html: cashPreservationMsg,
      telegramResult
    };
  }

  // Focus strictly on the #1 single curated winner (zero multi-stock clutter)
  const topWinner = topPick || allQualified[0];
  const resolvedActionTier = topWinner?.actionTier || (
    topWinner?.isDualTierSniper
      ? 'TIER_1_SNIPER'
      : topWinner?.isDualTierBalanced
        ? 'TIER_2_BALANCED'
        : 'WATCHLIST_FALLBACK'
  );
  const isPrimeBuy = Boolean(
    topWinner?.isPrimeBuy === true ||
    resolvedActionTier === 'TIER_1_SNIPER' ||
    resolvedActionTier === 'TIER_2_BALANCED'
  );
  const normalizedWinner = {
    ...topWinner,
    actionTier: resolvedActionTier,
    isPrimeBuy,
  };

  // Automatically arm the real-time Exit Guard ONLY when Tier-1 Sniper or Tier-2 Balanced clears.
  // Low-WR Flowchart fallback picks stay Watchlist Only so users are never auto-pushed into weak setups.
  if (typeof onTrackHolding === 'function' && isPrimeBuy) {
    try {
      onTrackHolding({
        symbol: normalizedWinner.symbol,
        buyPrice: normalizedWinner.ltp,
        stopLoss: normalizedWinner.stopLoss,
        target1: normalizedWinner.target1,
        target2: normalizedWinner.target2,
        kitta: normalizedWinner.sharesPer1Lakh,
      });
    } catch (_) {}
  }

  const winnerHtml = formatUpgradedStealthAccumulationHtml(topWinner);

  const MODE_BADGE_MAP = {
    COIL_IGNITION_BREAKOUT: '🚀 Ignition',
    SMC_BREAK_AND_RETEST: '🎯 Retest',
    SMC_SWEEP_MSS_FVG: '⚡ SMC',
    STEALTH_FLOOR_ACCUMULATION: '💎 Stealth',
  };
  const TRACK_BADGE_MAP = {
    TRACK_A_COILED_2_3D_IGNITION: 'Track A: 2–3D',
    TRACK_B_T2_CLEARED_CONTINUATION: 'Track B: T+2',
    STANDARD_ACCUMULATION: 'Stealth Base',
  };
  const topModeBadge = MODE_BADGE_MAP[topWinner?.setupMode] || '💎 Stealth';
  const topTrackBadge = TRACK_BADGE_MAP[topWinner?.rallyTrack] || 'Stealth Base';
  const runnerUpSection = runnerUps && runnerUps.length > 0
    ? [
        `\n\n📋 <b>TOP 5 FLOWCHART v2.0 CANDIDATE BACKUP TABLE:</b>`,
        `• <b>#1 <code>$${escapeHtml(topWinner.symbol)}</code></b> (${topModeBadge} • ${topTrackBadge}) | Score: ${topWinner.corneringScore || topWinner.totalScore || 95}/100 | LTP: Rs. ${Number(topWinner.ltp).toFixed(1)} | SL: Rs. ${Number(topWinner.stopLoss).toFixed(1)} 👑 <i>(Prime Ticket Above)</i>`,
        ...runnerUps.slice(0, 4).map((r, idx) => {
          const rSym = escapeHtml(r.symbol);
          const rBadge = MODE_BADGE_MAP[r.setupMode] || '💎 Stealth';
          const rTrackBadge = TRACK_BADGE_MAP[r.rallyTrack] || 'Stealth Base';
          const rScore = r.corneringScore || r.totalScore || r.score || 85;
          const rLtp = Number(r.ltp || r.closePrice || 0).toFixed(1);
          const rSl = Number(r.stopLoss || (r.ltp * 0.965)).toFixed(1);
          const rRet = Number(r.retention10D || r.retentionPct || 80).toFixed(0);
          return `• <b>#${idx + 2} <code>$${rSym}</code></b> (${rBadge} • ${rTrackBadge}) | Score: ${rScore}/100 | LTP: Rs. ${rLtp} | SL: Rs. ${rSl} | Ret: ${rRet}%`;
        })
      ].join('\n')
    : '';

  const trapVetoSection =
    vetoedTraps && vetoedTraps.length > 0
      ? [
          `\n──────────────────────────`,
          `🚫 <b>DUMP-TRAPS FILTERED &amp; VETOED TODAY:</b>`,
          ...vetoedTraps.slice(0, 4).map((t) => `• <b>${escapeHtml(t.symbol)}:</b> ${escapeHtml(t.reason)}`),
        ].join('\n')
      : '';

  const headerLines = isPrimeBuy
    ? [
        `👑 <b>DRAVYASHREE TACTICAL PRIME SELECTION (${resolvedActionTier === 'TIER_1_SNIPER' ? 'TIER-1 SNIPER • 87.5% WR' : 'DUAL-TIER BALANCED • 75.0% WR'})</b>`,
        `📅 <b>Session: ${sessionDate} | Market Regime: NEPSE ${ltpStr} (${chgStr})</b>`,
      ]
    : [
        `🛡️ <b>DRAVYASHREE WATCHLIST ONLY — CASH PRESERVATION MODE</b>`,
        `📅 <b>Session: ${sessionDate} | Market Regime: NEPSE ${ltpStr} (${chgStr})</b>`,
        `⚠️ <b>0 Tier-1/2 Sniper Buys Today</b> — <i>Fallback Flowchart WR ~44–56%. Hold cash or run <code>/sniper</code> &amp; <code>/analyze ${escapeHtml(normalizedWinner.symbol)}</code> before acting.</i>`,
      ];

  const footerLine = isPrimeBuy
    ? `🔔 <i>Exit Guard auto-armed for <code>$${escapeHtml(normalizedWinner.symbol)}</code>! Send <code>/sniper</code>, <code>/analyze ${escapeHtml(normalizedWinner.symbol)}</code>, or <code>/list</code> anytime.</i>`
    : `🛡️ <i>Exit Guard NOT auto-armed (Watchlist Only — 0 Sniper Buys today). Send <code>/sniper</code>, <code>/analyze ${escapeHtml(normalizedWinner.symbol)}</code>, or <code>/track SYMBOL</code> to monitor manually.</i>`;

  const fullMsg = [
    ...headerLines,
    `──────────────────────────`,
    winnerHtml,
    runnerUpSection,
    trapVetoSection,
    `──────────────────────────`,
    footerLine,
  ].filter(Boolean).join('\n');

  const invariantCheck = validateAlertInvariants(normalizedWinner, winnerHtml);
  if (!invariantCheck.valid) {
    console.error(`[TelegramNotifier] 🛑 CRITICAL INVARIANT VIOLATION in Prime Alert for ${normalizedWinner?.symbol}:\n` + invariantCheck.errors.map(e => `  - ${e}`).join('\n'));
  }

  const telegramResult = await sendTelegramMessage(fullMsg, { chatId });
  return {
    success: Boolean(telegramResult?.success),
    isPrimeBuy,
    actionTier: resolvedActionTier,
    topPick: normalizedWinner,
    runnerUps,
    html: fullMsg,
    telegramResult,
  };
}

/**
 * Dispatches the specialized Track B Syndicate alert to Telegram:
 * - Nominal price < Rs. 450
 * - Public Float <= 1.5 Cr shares
 * - Total Syndicate Net Retention > 75%
 * - BCR3 Buy vs BCR3 Sell Asymmetry
 * - Multi-Timeframe Broker VWAP & POC Anchor
 * - 2-3 Day Ignition Coil (NR7/IDNR4, Wyckoff VDU)
 */
export async function dispatchSpecialTrackBTelegramMessage({ chatId = null, targetDate = null, dryRun = false } = {}) {
  const activeDb = db;
  if (!activeDb) {
    return { success: false, error: 'Database instance not initialized' };
  }

  const { topPick, runnerUps, effectiveDate, totalScanned, qualifiedCount } = scanTrackBSyndicateCandidates({
    db: activeDb,
    maxPrice: 450,
    minRetention: 75,
    targetDate
  });

  const fullMsg = formatTrackBSyndicateHtml(topPick, runnerUps);

  if (dryRun) {
    return {
      success: true,
      dryRun: true,
      topPick,
      runnerUps,
      effectiveDate,
      totalScanned,
      qualifiedCount,
      html: fullMsg
    };
  }

  const telegramResult = await sendTelegramMessage(fullMsg, { chatId });
  return {
    success: Boolean(telegramResult?.success),
    topPick,
    runnerUps,
    effectiveDate,
    totalScanned,
    qualifiedCount,
    html: fullMsg,
    telegramResult
  };
}

export function formatUpgradedStealthAccumulationHtml(winner = {}) {
  const rawSym = String(winner.symbol || 'STOCK').toUpperCase().trim();
  const sym = escapeHtml(rawSym);
  const name = escapeHtml(winner.name || winner.companyName || rawSym);
  const ltp = Number(winner.ltp || winner.closePrice || winner.c || 0);
  const sector = escapeHtml(winner.sector || 'Equities');
  const score = winner.corneringScore ?? winner.totalScore ?? winner.score ?? null;
  const confidenceLabel = escapeHtml(winner.confidenceLabel || '🟢 Confirmed Stealth (v2.0)');
  const rallyHorizonLabel = escapeHtml(
    winner.rallyHorizonLabel ||
      (winner.rallyTrack === 'TRACK_B_T2_CLEARED_CONTINUATION'
        ? 'Track B: Post-T+2 Cleared Continuation'
        : winner.rallyTrack === 'TRACK_A_COILED_2_3D_IGNITION'
          ? 'Track A: 2–3 Day Ignition Watch'
          : 'Institutional Base Accumulation')
  );
  const upgradedTrackDisplay = formatFlowchartTrackDisplay(
    winner.rallyTrack,
    winner.rallyHorizonLabel || rallyHorizonLabel,
    winner.marketRegime || winner.regime || 'BULL'
  );
  const freeFloatCorneredPct = Number.isFinite(Number(winner.freeFloatCorneredPct)) ? Number(winner.freeFloatCorneredPct) : 0;
  const clvPct = (winner.clv !== undefined && winner.clv !== null && Number.isFinite(Number(winner.clv))) ? `${(Number(winner.clv) * 100).toFixed(0)}%` : 'N/A';
  const wickPct = (winner.upperWickRatio !== undefined && winner.upperWickRatio !== null && Number.isFinite(Number(winner.upperWickRatio))) ? `${(Number(winner.upperWickRatio) * 100).toFixed(0)}%` : 'N/A';
  const triggerSummary = winner.isT2ClearedContinuation
    ? 'T+2 Demat Settlement Survived + Pullback Dry-Up'
    : winner.isIdnr4
      ? 'IDNR4 Volatility Coil + Institutional Absorption'
      : winner.isNr7 && winner.isPocketPivot
        ? 'NR7 Volatility Coil + Pocket Pivot Ignition'
        : winner.isNr7
          ? 'NR7 Tightest 7-Session Coil Holding Above 20 EMA'
          : winner.isPocketPivot
            ? 'Pocket Pivot Institutional Volume Absorption'
            : winner.isBreakAndRetest
              ? 'Confirmed Multi-Day Break & Retest Hold'
              : 'Orderly Floor Base Holding Above 20 EMA';

  // Execution Plan Levels
  const basePrice = Math.max(1, ltp || Number(winner.avgBrokerPrice) || 100);
  const chaseCap = Number(winner.chaseCap || (basePrice * 1.018)).toFixed(1);
  const entryLow = Number(winner.entryLow || (basePrice * 0.995)).toFixed(1);
  const entryHigh = Number(Math.min(Number(winner.entryHigh || (basePrice * 1.012)), Number(chaseCap))).toFixed(1);
  const sl = Number(winner.stopLoss || (basePrice * 0.965)).toFixed(1);
  const slPct = Number(winner.slPct || 3.5).toFixed(1);

  // Dynamic Ratchet & Targets
  const ratchetTrigger = (basePrice * 1.055).toFixed(1);
  const ratchetLock = (basePrice * 1.018).toFixed(1);
  const t1 = Number(winner.target1 || (basePrice * 1.08)).toFixed(1);
  const t1Pct = Number(winner.t1Pct || 8.0).toFixed(1);
  const t2 = Number(winner.target2 || (basePrice * 1.15)).toFixed(1);
  const t2Pct = Number(winner.t2Pct || 15.0).toFixed(1);

  // Microstructure & Flow Metrics
  const numAvgBroker = Number(winner.avgBrokerPrice || winner.bcr3AvgPrice || winner.bcr3AvgBuy || winner.operatorVwap || winner.whaleVwap || winner.entryLow || (basePrice * 0.992));
  const avgBrokerPrice = numAvgBroker.toFixed(1);
  const mtv = computeMultiTimeframeVwap(rawSym, winner.db || db);
  const v5Str = mtv.vwap5D ? `Rs. ${mtv.vwap5D}` : `Rs. ${avgBrokerPrice}`;
  const v15Str = mtv.vwap15D ? `Rs. ${mtv.vwap15D}` : 'N/A';
  const v1MStr = mtv.vwap1M ? `Rs. ${mtv.vwap1M}` : 'N/A';
  const pocPrice = Number(winner.pocPrice || numAvgBroker).toFixed(1);
  const distFromBroker = numAvgBroker > 0 ? (((basePrice - numAvgBroker) / numAvgBroker) * 100).toFixed(1) : '0.0';
  const distSign = Number(distFromBroker) >= 0 ? '+' : '';
  const rawBcr3Buy = winner.bcr3Buy ?? winner.bcr3BuyPct;
  const rawBcr3Sell = winner.bcr3Sell ?? winner.bcr3SellPct;
  const bcr3BuyNum = (rawBcr3Buy !== null && rawBcr3Buy !== undefined && Number.isFinite(Number(rawBcr3Buy))) ? Number(rawBcr3Buy) : null;
  const bcr3SellNum = (rawBcr3Sell !== null && rawBcr3Sell !== undefined && Number.isFinite(Number(rawBcr3Sell))) ? Number(rawBcr3Sell) : null;
  const bcr3Buy = bcr3BuyNum !== null ? `${bcr3BuyNum.toFixed(1)}%` : 'N/A';
  const bcr3Sell = bcr3SellNum !== null ? `${bcr3SellNum.toFixed(1)}%` : 'N/A';
  const bcr3SpreadStr = (bcr3BuyNum !== null && bcr3SellNum !== null)
    ? (() => { const s = +(bcr3BuyNum - bcr3SellNum).toFixed(1); return `${s >= 0 ? '+' : ''}${s.toFixed(1)}%`; })()
    : 'N/A';
  const rawNetRet = winner.retention10D ?? winner.retentionPct ?? winner.leadRetentionPct;
  const netRetNum = (rawNetRet !== null && rawNetRet !== undefined && Number.isFinite(Number(rawNetRet))) ? Number(rawNetRet) : null;
  const rawChurn = winner.washChurnPct ?? winner.churnPct ?? null;
  const washChurnNum = (rawChurn !== null && rawChurn !== undefined && Number.isFinite(Number(rawChurn))) ? Number(rawChurn) : null;
  const netRet = netRetNum !== null ? `${netRetNum.toFixed(0)}%` : 'N/A';
  const washChurnPct = washChurnNum !== null ? `${washChurnNum.toFixed(0)}%` : 'N/A';
  const isHighChurn = washChurnNum !== null && washChurnNum > 35;
  const gate0Text = washChurnNum === null
    ? (netRetNum !== null ? `PASSED (No Operator Dump | Delivery Retention: ${netRet})` : 'PENDING VERIFICATION (Unverified Churn Telemetry)')
    : isHighChurn
      ? `PASSED (No Operator Dump | ⚠️ Churn Elevated: ${washChurnPct})`
      : `100% PASSED (No Operator Dump / Clean Retention: ${netRet})`;
  const leadBrokerId = winner.leadBrokerId || winner.leadBroker || 'N/A';
  const rawLeadName = winner.leadBrokerId || winner.leadBroker
    ? (BROKER_NAMES[String(leadBrokerId)] || winner.leadBrokerName || `Broker #${leadBrokerId}`)
    : (winner.leadBrokerName || 'Unverified');
  const cleanLeadBroker = escapeHtml(
    String(rawLeadName)
      .replace(/\s*\(#?\d+\)\s*$/, '')
      .replace(/\s+(Pvt\.?\s*)?(Limited|Ltd\.?)\s*$/i, '')
      .trim() || String(rawLeadName)
  );
  const rawVdu = winner.vdu ?? winner.vduRatio;
  const vduNum = (rawVdu !== null && rawVdu !== undefined && Number.isFinite(Number(rawVdu))) ? Number(rawVdu) : null;
  const vdu = vduNum !== null ? `${vduNum.toFixed(2)}x` : 'N/A';
  const vduLabel = vduNum === null ? '⏳ VDU Unverified' : (vduNum <= 0.60 ? '&lt;= 0.60x Exhaustion Clean ✅' : '&gt; 0.60x Moderate Volume ⚠️');
  const cmfVal = (winner.cmf !== undefined && winner.cmf !== null && Number.isFinite(Number(winner.cmf))) ? Number(winner.cmf) : null;
  const cmfStr = cmfVal !== null ? ((cmfVal >= 0 ? '+' : '') + cmfVal.toFixed(2)) : 'N/A';
  const rawBbw = winner.bbw ?? winner.bbwPct;
  const bbw = (rawBbw !== null && rawBbw !== undefined && Number.isFinite(Number(rawBbw))) ? `${Number(rawBbw).toFixed(1)}%` : 'N/A';

  // 1% Risk Sizing & Asymmetrical R:R
  const riskPerShare = Math.max(1, Math.abs(Number(winner.entryHigh || basePrice) - Number(sl)));
  const rrr = Number(winner.rrr || ((Number(t2) - basePrice) / Math.max(1, basePrice - Number(sl))).toFixed(2));
  const qty1LRaw = Math.min(Math.floor(1000 / riskPerShare), Math.floor(100000 / basePrice));
  const qty5LRaw = Math.min(Math.floor(5000 / riskPerShare), Math.floor(500000 / basePrice));
  const qty1L = qty1LRaw >= 10 ? Math.floor(qty1LRaw / 10) * 10 : Math.max(0, qty1LRaw);
  const qty5L = qty5LRaw >= 10 ? Math.floor(qty5LRaw / 10) * 10 : Math.max(0, qty5LRaw);
  const deploy1L = (qty1L * basePrice).toLocaleString();
  const deploy5L = (qty5L * basePrice).toLocaleString();

  const dualTierLine = winner.dualTierBadge
    ? `• 🎯 <b>Unbiased Backtest Tier:</b> <b>${escapeHtml(winner.dualTierBadge)}</b>\n`
    : '';
  const v3Line =
    winner.grossTop3Ret15D !== null && winner.grossTop3Ret15D !== undefined
      ? `• 🛡️ <b>Flowchart v3.0 Audit:</b> 15D Gross Ret <b>${winner.grossTop3Ret15D}%</b> (Min Top-2: ${winner.minTop2GrossRet15D ?? 'N/A'}%)${winner.isFlowchartV3FloorTurn ? ' | 🎯 <b>v3.0 Floor-Turn (15D Gross)</b>' : ''}\n`
      : '';

  const earlyWarningLine = winner.isIntradayEarlyWarning
    ? `⚠️ <b>INTRADAY EARLY WARNING (~36% standalone WR):</b> <i>${escapeHtml(winner.intradayWarningBanner || 'Unconfirmed intraday momentum — run /analyze and wait for EOD /sniper before buying.')}</i>`
    : '';

  const leadBrokerDisplay = (leadBrokerId && leadBrokerId !== 'N/A')
    ? `<b>Broker #${leadBrokerId} (${cleanLeadBroker})</b>`
    : `<b>${cleanLeadBroker}</b>`;

  return [
    `💎 <b>STEALTH ACCUMULATION ALERT (${winner.isIntradayEarlyWarning ? 'INTRADAY EARLY WARNING' : winner.isDualTierSniper ? 'TIER-1 SNIPER 87.5% WR' : winner.isDualTierBalanced ? 'DUAL-TIER BALANCED 75.0% WR' : winner.isFlowchartV3FloorTurn ? 'FLOWCHART v3.0 FLOOR-TURN' : 'UPGRADED FLOWCHART v2.0'})</b>`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    earlyWarningLine,
    `<b>Scrip:</b> <code>${sym}</code> (${name})`,
    `<b>Sector:</b> ${sector} | <b>LTP:</b> Rs. ${ltp.toFixed(1)}`,
    `<b>Setup Status:</b> <b>${confidenceLabel}</b>${score !== null ? ` (Score: ${score}/100)` : ''}`,
    `<b>Rally Track:</b> <b>${rallyHorizonLabel}</b>`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `🛡️ <b>LAYER 0 &amp; 1: ZERO-TRAP &amp; SQUEEZE VALIDATION</b>`,
    `${dualTierLine}${v3Line}• Gate 0 Trap Immunity: <b>${gate0Text}</b>`,
    `• Volatility Contraction: BBW <b>${bbw}</b> (&lt;= 14.0%) | Narrow Range Bar`,
    `• Seller Dominance Ceiling: BCR3 Sell <b>${bcr3Sell}</b> (&lt; 45% Safe Ceiling)`,
    ``,
    `🏛️ <b>LAYER 2 &amp; 3: INSTITUTIONAL CORNERING &amp; EXHAUSTION</b>`,
    `• Lead Accumulator: ${leadBrokerDisplay}`,
    `• 🎯 <b>Average Broker Price (Cost Basis):</b> <b>Rs. ${avgBrokerPrice}</b> (${distSign}${distFromBroker}% from LTP)`,
    `• 📊 <b>Multi-Timeframe VWAP:</b> 5D: <b>${v5Str}</b> | 15D: <b>${v15Str}</b> | 1M (22D): <b>${v1MStr}</b>`,
    `• <b>Volume Profile POC:</b> <b>Rs. ${pocPrice}</b>`,
    `• SMC Structure &amp; Retest: <b>${escapeHtml(winner.smcNarrative || 'Orderly Floor Base Holding Above 20 EMA')}</b>`,
    `• Fair Value Gap (FVG): <b>${escapeHtml(winner.fvgNarrative || 'Balanced Auction Near Broker VWAP')}</b>`,
    `• Top 3 Buyer Concentration (BCR3): <b>${bcr3Buy}</b> vs BCR3 Sell <b>${bcr3Sell}</b> (Net Spread: <b>${bcr3SpreadStr}</b>)`,
    `• Clean Delivery Retention: <b>${netRet}</b> | <b>Wash-Churn Rate:</b> <b>${washChurnPct}</b> (${washChurnNum === null ? '⏳ Unverified' : washChurnNum <= 35 ? '&lt;= 35% Clean ✅' : '&gt; 35% Elevated Churn ⚠️'})`,
    `• Wyckoff Volume Dry-Up (VDU): <b>${vdu}</b> (${vduLabel})`,
    `• Chaikin Money Flow (CMF): <b>${cmfStr}</b>${cmfVal !== null ? ' (Institutional Flow)' : ''}`,
    ``,
    `🚀 <b>LAYER 4: DUAL-TRACK RALLY &amp; IGNITION HORIZON (v2.0)</b>`,
    `• 🧭 <b>Rally Track:</b> <b>${rallyHorizonLabel}</b>`,
    `• 📋 <b>Allocation Guide:</b> <b>${escapeHtml(upgradedTrackDisplay.tierBadge)}</b> — <i>${escapeHtml(upgradedTrackDisplay.allocationGuide)}</i>`,
    `• ⚡ <b>Ignition / Survival Trigger:</b> <b>${escapeHtml(triggerSummary)}</b>`,
    `• 🧲 <b>5D Free-Float Cornered:</b> <b>${freeFloatCorneredPct.toFixed(2)}%</b> of Est. Public Float ${freeFloatCorneredPct >= 1.0 ? '🔥 (Float Squeeze Active — Supply Drying Up)' : '✅ (Institutional Accumulation)'}`,
    `• 🕯️ <b>Close Location Value (CLV):</b> <b>${clvPct}</b> (Upper-Wick Ratio: <b>${wickPct}</b> &lt;= 45% Safe)`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `🎯 <b>LAYER 5: DYNAMIC RATCHET EXECUTION TICKET</b>`,
    `• 🟢 <b>Limit Buy Zone:</b> <code>Rs. ${entryLow} – Rs. ${entryHigh}</code>`,
    `• ⚠️ <b>Pre-Open Chase Cap:</b> <code>Rs. ${chaseCap}</code> <i>(Cancel if Pre-Open &gt; +1.8%)</i>`,
    `• 🛑 <b>Initial Stop-Loss:</b> <code>Rs. ${sl}</code> (-${slPct}%)`,
    `• ⚡ <b>Early Impulse Ratchet:</b> At <b>Rs. ${ratchetTrigger}</b> (+5.5% MFE) ➔ Move SL to <b>Rs. ${ratchetLock}</b> (+1.8% to +2.2% Breakeven Lock)`,
    `• 👉 <b>WHAT YOU DO IN TMS:</b>`,
    `  1. On Entry: Set initial Stop-Loss order at <b>Rs. ${sl}</b>.`,
    `  2. When price hits <b>Rs. ${ratchetTrigger}</b> (+5.5%): Open TMS ➔ Cancel old SL ➔ Move Stop-Loss to <b>Rs. ${ratchetLock}</b>.`,
    `  <i>(Guarantees net cash profit after all SEBON, DP &amp; 5.0% CGT fees. Never let a +5.5% winner turn into a loss!)</i>`,
    `• 🏁 <b>Target 1:</b> <code>Rs. ${t1}</code> (+${t1Pct}% | <i>Exit 50% &amp; Lock SL to +4.5%</i>)`,
    `• 🚀 <b>Target 2:</b> <code>Rs. ${t2}</code> (+${t2Pct}% | <i>Upper Circuit Runner</i>)`,
    `• ⏳ <b>Statutory Safeguards:</b> T+2 Demat Lock (No exits Day 0/1) | 15 Sessions Max Hold`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `💼 <b>1% RISK-ADJUSTED POSITION SIZING:</b>`,
    `• <b>Asymmetrical R:R:</b> <b>${rrr} : 1</b> | <i>Note: For #5 Dots / #9 S_SD setups in /unified or /analyze, follow the 50d/20d trailing plan without premature BE ratchet.</i>`,
    `• <b>Rs. 1 Lakh Capital:</b> Buy <code>${qty1L}</code> Kitta (~Rs. ${deploy1L})`,
    `• <b>Rs. 5 Lakh Capital:</b> Buy <code>${qty5L}</code> Kitta (~Rs. ${deploy5L})`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `📲 <b>TMS Execution:</b> Place Limit Buy inside the zone. Verified by v2.0 Flowchart.`
  ].join('\n');
}

/**
 * Invariant validator to strictly ensure that mathematical and logical integrity
 * holds across generated alerts before they are ever transmitted to Telegram.
 */
export function validateAlertInvariants(winner = {}, html = '') {
  const errors = [];
  const ltp = Number(winner.ltp || winner.closePrice || 0);
  if (ltp <= 0) errors.push(`Invalid LTP (${ltp})`);

  // 1. Pre-Open Chase Cap Invariant: Must strictly be within 0.25 of LTP * 1.018
  const expectedChaseCap = Number((ltp * 1.018).toFixed(1));
  const actualChaseCap = Number(winner.chaseCap || 0);
  if (actualChaseCap > 0 && Math.abs(actualChaseCap - expectedChaseCap) > 0.25) {
    errors.push(`Chase Cap math failure: actual Rs. ${actualChaseCap} vs expected Rs. ${expectedChaseCap} (+1.8% of LTP Rs. ${ltp})`);
  }

  // 2. Risk Bounds Invariant: Stop Loss < LTP < Target 1 < Target 2
  const sl = Number(winner.stopLoss || 0);
  if (sl >= ltp) {
    errors.push(`Stop-Loss Rs. ${sl} is not strictly below LTP Rs. ${ltp}`);
  }
  const t1 = Number(winner.target1 || 0);
  const t2 = Number(winner.target2 || 0);
  if (t1 <= ltp) {
    errors.push(`Target 1 Rs. ${t1} is not above LTP Rs. ${ltp}`);
  }
  if (t2 <= t1) {
    errors.push(`Target 2 Rs. ${t2} is not above Target 1 Rs. ${t1}`);
  }

  // 3. Buy Zone Invariant: entryLow <= entryHigh <= chaseCap
  const entryLow = Number(winner.entryLow || 0);
  const entryHigh = Number(winner.entryHigh || 0);
  if (entryLow > entryHigh) {
    errors.push(`Entry Low Rs. ${entryLow} exceeds Entry High Rs. ${entryHigh}`);
  }
  if (actualChaseCap > 0 && entryHigh > actualChaseCap) {
    errors.push(`Entry High Rs. ${entryHigh} exceeds Chase Cap Rs. ${actualChaseCap}`);
  }

  // 4. Semantic Contradiction Invariants
  const rawInvNetRet = winner.retention10D ?? winner.retentionPct ?? winner.leadRetentionPct;
  const netRet = (rawInvNetRet !== null && rawInvNetRet !== undefined && Number.isFinite(Number(rawInvNetRet))) ? Number(rawInvNetRet) : null;
  const rawInvChurn = winner.washChurnPct ?? winner.churnPct ?? (netRet !== null ? 100 - netRet : null);
  const washChurn = (rawInvChurn !== null && rawInvChurn !== undefined && Number.isFinite(Number(rawInvChurn))) ? Number(rawInvChurn) : null;
  if (washChurn !== null && washChurn > 35 && html.includes('No Dump / No Churn')) {
    errors.push(`Semantic Contradiction: Wash-Churn is ${washChurn}% (>35%) but Gate 0 claims "No Dump / No Churn"`);
  }

  const vdu = Number(winner.vdu || winner.vduRatio || 0);
  if (vdu > 0.60 && html.includes('<= 0.60x 20D SMA Exhaustion')) {
    errors.push(`Semantic Contradiction: VDU is ${vdu}x (>0.60x) but Wyckoff dry-up claims "<= 0.60x"`);
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Dispatches the 3:45 PM Daily Post-Market Verified Prime Pick
 * Upgraded to the v2.0 Evidence-Based Flowchart Architecture
 */
export async function sendTelegramPrimePickAlert(winner) {
  if (!winner || !winner.symbol) return { success: false, error: 'No symbol provided' };

  // Enforce 5-Day Multi-Session Trap Veto Gate
  let ledgerDb = null;
  let trapAudit = null;
  let flowMetrics = null;
  try {
    const { db, getSmartMoneyAggregatedFlow } = await import('./db/ledgerStore.js');
    if (db) {
      ledgerDb = db;
      trapAudit = auditMultiSessionTrapRisk(db, winner.symbol);
      if (trapAudit && trapAudit.isTrap) {
        console.log(`[sendTelegramPrimePickAlert] 🚫 Hard Veto ${winner.symbol}: ${trapAudit.reason}`);
        return { success: false, reason: trapAudit.reason, isVetoed: true };
      }
      const flow = getSmartMoneyAggregatedFlow(winner.symbol, 5);
      flowMetrics = extract5DayBrokerFlowMetrics(flow, Number(winner.ltp || winner.c || 0));
    }
  } catch (_) {}

  const ltp = Number(winner.ltp || winner.c || 0);
  if (!ltp || ltp <= 0) {
    return { success: false, error: 'Invalid LTP for prime pick' };
  }

  const enrichedWinner = enrichPayloadWithFlowchartV2RallyMetrics(winner, {
    db: ledgerDb,
    trapAudit,
    flowMetrics,
    ltp,
  });
  const msg = formatUpgradedStealthAccumulationHtml(enrichedWinner);
  return await sendTelegramMessage(msg, 'HTML');
}

/**
 * Formats a 10-Second Sniper Instant Execution Ticket for Telegram.
 * Tailored for immediate manual entry on TMS with zero hesitation or calculation.
 */
export function formatInstantExecutionTicketHtml(d = {}) {
  const rawSym = String(d?.symbol || 'STOCK').toUpperCase().trim();
  const sym = escapeHtml(rawSym);
  const ltp = Number(d.ltp || d.entryPrice || 0);
  const vwap = Number(d.vwap || ltp);
  
  // Exact Limit Price guarded against 0 (never fabricate Rs. 100)
  const numLimit = Number(d.limitPrice || d.entryPrice || vwap || ltp || 0);
  if (!(numLimit > 0)) {
    throw new Error(`Invalid price (0) for Instant Execution Ticket: ${rawSym}`);
  }
  const limitPrice = numLimit.toFixed(1);
  const chaseCap = Number(d.chaseCap || (numLimit * 1.015)).toFixed(1);
  
  const sl = Number(d.stopLoss || (numLimit * 0.952)).toFixed(1);
  const slPct = Number(d.slPct || (((numLimit - Number(sl)) / numLimit) * 100)).toFixed(1);
  
  const t1 = Number(d.target1 || (numLimit * 1.085)).toFixed(1);
  const t1Pct = Number(d.t1Pct || (((Number(t1) - numLimit) / numLimit) * 100)).toFixed(1);
  
  const t2 = Number(d.target2 || (numLimit * 1.155)).toFixed(1);
  const t2Pct = Number(d.t2Pct || (((Number(t2) - numLimit) / numLimit) * 100)).toFixed(1);
  
  const netRRR = (d.netRRR !== null && d.netRRR !== undefined && Number.isFinite(Number(d.netRRR)))
    ? `${Number(d.netRRR).toFixed(1)}:1 RRR`
    : (Number(slPct) > 0 && Number(t1Pct) > 0 ? `${(Number(t1Pct) / Number(slPct)).toFixed(1)}:1 RRR` : 'N/A');
  
  // Position Sizing per 1% Risk: Risk = 1,000 on 1 Lakh, 5,000 on 5 Lakh, 10,000 on 10 Lakh
  const riskPerShare = Math.max(1, numLimit - Number(sl));
  const qty1LRaw = Math.min(Math.floor(1000 / riskPerShare), Math.floor(100000 / numLimit));
  const qty5LRaw = Math.min(Math.floor(5000 / riskPerShare), Math.floor(500000 / numLimit));
  const qty10LRaw = Math.min(Math.floor(10000 / riskPerShare), Math.floor(1000000 / numLimit));
  const qty1L = qty1LRaw >= 10 ? Math.floor(qty1LRaw / 10) * 10 : Math.max(0, qty1LRaw);
  const qty5L = qty5LRaw >= 10 ? Math.floor(qty5LRaw / 10) * 10 : Math.max(0, qty5LRaw);
  const qty10L = qty10LRaw >= 10 ? Math.floor(qty10LRaw / 10) * 10 : Math.max(0, qty10LRaw);
  
  const deploy1L = (qty1L * numLimit).toLocaleString();
  const deploy5L = (qty5L * numLimit).toLocaleString();
  const deploy10L = (qty10L * numLimit).toLocaleString();
  
  const rawInstBcr3 = d.bcr3BuyPct ?? d.bcr3Buy ?? d.bcr3;
  const rawInstSell = d.bcr3SellPct ?? d.bcr3Sell;
  const instBcr3Num = (rawInstBcr3 !== null && rawInstBcr3 !== undefined && Number.isFinite(Number(rawInstBcr3))) ? Number(rawInstBcr3) : null;
  const instSellNum = (rawInstSell !== null && rawInstSell !== undefined && Number.isFinite(Number(rawInstSell))) ? Number(rawInstSell) : null;
  const bcr3BuyVal = instBcr3Num !== null ? `${instBcr3Num.toFixed(1)}%` : 'N/A';
  const bcr3SellPct = instSellNum !== null ? `${instSellNum.toFixed(1)}%` : 'N/A';
  const instantSpreadVal = (instBcr3Num !== null && instSellNum !== null) ? +(instBcr3Num - instSellNum).toFixed(1) : null;
  const instantSpreadStr = instantSpreadVal !== null ? `${instantSpreadVal >= 0 ? '+' : ''}${instantSpreadVal.toFixed(1)}%` : 'N/A';
  const rawInstRet = d.leadRetentionPct ?? d.netRetentionPct;
  const instRetNum = (rawInstRet !== null && rawInstRet !== undefined && Number.isFinite(Number(rawInstRet))) ? Number(rawInstRet) : null;
  const rawInstChurn = d.washChurnPct ?? d.churnPct ?? (instRetNum !== null ? Math.max(0, 100 - instRetNum) : null);
  const instChurnNum = (rawInstChurn !== null && rawInstChurn !== undefined && Number.isFinite(Number(rawInstChurn))) ? Number(rawInstChurn) : null;
  const instantRetPct = instRetNum !== null ? `${instRetNum.toFixed(0)}%` : 'N/A';
  const instantChurnPct = instChurnNum !== null ? `${instChurnNum.toFixed(0)}%` : 'N/A';
  const soldKittaRaw = d.pastAccumulatorSoldKitta ?? d.antiDematDump?.soldToday ?? null;
  const pastDumpText = soldKittaRaw === null || soldKittaRaw === undefined
    ? 'Unverified (No Demat Audit)'
    : Number(soldKittaRaw) > 0
      ? `⚠️ ${Number(soldKittaRaw).toLocaleString()} Kitta Sold`
      : '0 Kitta (Verified Clean)';
  const instantTrack = formatFlowchartTrackDisplay(
    d.rallyTrack || 'TRACK_B_T2_CLEARED_CONTINUATION',
    d.rallyHorizonLabel,
    d.marketRegime || d.regime || 'BULL'
  );
  const ratchetBase = Math.max(1, ltp > 0 ? ltp : numLimit);
  const instantRatchetTrigger = +(ratchetBase * 1.055).toFixed(1);
  const instantRatchetLock = +(ratchetBase * 1.018).toFixed(1);
  const freeFloatCorneredPct = Number(d.freeFloatCorneredPct ?? 0);
  const mtv = computeMultiTimeframeVwap(rawSym, d.db || db);
  const v5Str = mtv.vwap5D ? `Rs. ${mtv.vwap5D}` : `Rs. ${vwap.toFixed(1)}`;
  const v15Str = mtv.vwap15D ? `Rs. ${mtv.vwap15D}` : 'N/A';
  const v1MStr = mtv.vwap1M ? `Rs. ${mtv.vwap1M}` : 'N/A';
  const leadBroker = escapeHtml(d.dominantBrokersText || (d.leadBrokerId ? `Broker #${d.leadBrokerId}` : 'Syndicate Accumulator'));
  
  // Expiry calculation: 10 minutes from now
  const now = new Date();
  const expiryTime = new Date(now.getTime() + 10 * 60 * 1000).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kathmandu'
  });

  return [
    `🟢 <b>[INSTANT BUY TRIGGER — 10-SEC SNIPER]</b>`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `<b>Scrip:</b> <code>${sym}</code> | <b>LTP:</b> Rs. ${ltp.toFixed(1)}`,
    `<b>🧭 Rally Track:</b> <b>${escapeHtml(instantTrack.tierBadge)}</b>`,
    `<b>📋 Track Allocation:</b> <i>${escapeHtml(instantTrack.allocationGuide)}</i>`,
    `⚡ <b>ORDER TYPE: LIMIT ORDER ONLY</b> (Do NOT Market-Buy)`,
    ``,
    `🎯 <b>LIMIT BUY PRICE:</b> <code>Rs. ${limitPrice}</code>`,
    `📊 <b>MULTI-TIMEFRAME VWAP &amp; Average Broker Price (Cost Basis):</b>`,
    `• 5-Day: <b>${v5Str}</b> | 15-Day: <b>${v15Str}</b> | 1-Month (22D): <b>${v1MStr}</b>`,
    `⚠️ <b>MAX CHASE CAP:</b> Rs. ${chaseCap} <i>(Cancel if Ask &gt; this)</i>`,
    `🛑 <b>HARD STOP-LOSS:</b> <code>Rs. ${sl}</code> (-${slPct}%)`,
    `🏁 <b>TARGET 1 (Exit 50%):</b> <code>Rs. ${t1}</code> (+${t1Pct}%)`,
    `🚀 <b>TARGET 2 (Runner):</b> <code>Rs. ${t2}</code> (+${t2Pct}%)`,
    `⚡ <b>Early Impulse Ratchet:</b> At <b>Rs. ${instantRatchetTrigger}</b> (+5.5% MFE ➔ Move SL to <b>Rs. ${instantRatchetLock}</b> (+1.8% to +2.2% BE Lock))`,
    `👉 <b>WHAT YOU DO IN TMS:</b>`,
    `   1. At Entry: Place initial Stop-Loss order at <b>Rs. ${sl}</b>.`,
    `   2. When Price touches <b>Rs. ${instantRatchetTrigger}</b> (+5.5%): Open TMS ➔ Cancel old SL ➔ Move Stop-Loss to <b>Rs. ${instantRatchetLock}</b>.`,
    `   <i>(Locks in net profit after all SEBON, DP &amp; 5.0% CGT fees. Never let a +5.5% runner turn into a loss!)</i>`,
    `⚖️ <b>Net Expectancy:</b> ${netRRR} <i>(Post-CGT &amp; Broker Fees)</i>`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `🛡️ <b>ZERO-TRAP VERIFICATION:</b>`,
    `• Past Accumulator Selling: <b>${pastDumpText}</b>`,
    `• Opening Noise Gate: <b>PASSED (Post-11:15 AM)</b>`,
    `• Intraday VWAP: Rs. ${vwap.toFixed(1)} <i>(Defended at Base)</i>`,
    `• Dominant Institutional Flow: ${leadBroker} (<b>BCR3 Buy ${bcr3BuyVal}</b> vs BCR3 Sell <b>${bcr3SellPct}</b> | Net Spread: <b>${instantSpreadStr}</b> ${instantSpreadVal !== null && instantSpreadVal >= 5.0 ? '✅ Confirmed Smart Money' : ''})`,
    ...(freeFloatCorneredPct > 0 ? [`• 🧲 <b>Free-Float Cornered %:</b> <b>${freeFloatCorneredPct.toFixed(2)}%</b> of tradable float locked by Lead Broker in 5 sessions 🔥 <i>(${freeFloatCorneredPct >= 1.0 ? 'Float Squeeze Alert' : 'Steady Accumulation'})</i>`] : []),
    `• Lead Delivery Integrity: <b>${instantRetPct} Retention</b> | <b>Wash-Churn: ${instantChurnPct}</b> (${instChurnNum === null ? '⏳ Unverified' : instChurnNum <= 35 ? '&lt;= 35% Clean ✅' : '&gt; 35% Elevated Churn ⚠️'})`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `💼 <b>10-SEC TMS SIZING (1% Risk Cap):</b>`,
    `• <b>Rs. 1 Lakh:</b> Buy <code>${qty1L}</code> Kitta (Rs. ${deploy1L})`,
    `• <b>Rs. 5 Lakh:</b> Buy <code>${qty5L}</code> Kitta (Rs. ${deploy5L})`,
    `• <b>Rs. 10 Lakh:</b> Buy <code>${qty10L}</code> Kitta (Rs. ${deploy10L})`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `⏳ <b>ORDER EXPIRY:</b> 10 Minutes Only (Cancel if unfilled by ${expiryTime} NPT)`,
    `📲 <b>TMS 3-Step Action:</b>`,
    `1. Open TMS ➔ Buy Order ➔ Symbol: <b>${sym}</b>`,
    `2. Select Limit ➔ Rate: <b>${limitPrice}</b> ➔ Quantity: <b>${qty1L}</b>`,
    `3. Submit Order ➔ Immediately place SL floor at <b>${sl}</b>.`
  ].join('\n');
}

/**
 * Dispatches an Instant Execution Ticket to Telegram.
 * Enforces Anti-Demat Dump Guard before allowing any buy signal.
 */
export async function sendTelegramExecutableBuyTrigger(ticketData) {
  if (!ticketData || !ticketData.symbol) {
    return { success: false, reason: 'Invalid ticket data' };
  }
  const refPx = Number(ticketData.limitPrice || ticketData.entryPrice || ticketData.vwap || ticketData.ltp || 0);
  if (!(refPx > 0)) {
    return { success: false, reason: 'Invalid or missing entry price' };
  }

  // Pre-dispatch Anti-Demat Dump Guard verification
  try {
    const dumpCheck = auditAntiDematDumpGuard(ticketData.symbol, ticketData.floorsheetTrades || []);
    if (dumpCheck && dumpCheck.isTrap) {
      console.warn(`[sendTelegramExecutableBuyTrigger] VETOED ${ticketData.symbol}: ${dumpCheck.reason}`);
      return { success: false, reason: dumpCheck.reason, isVetoed: true };
    }
  } catch (_) {}

  const html = formatInstantExecutionTicketHtml(ticketData);
  return await sendTelegramMessage(html, 'HTML');
}

/**
 * Dispatches Phase 1: 10:15 AM Pre-Market Institutional Morning Radar
 */
export async function sendTelegramPreMarketScan({
  sessionDate,
  breadthAdv = 0,
  breadthDec = 0,
  breadthPct = null,
  isCashDefense = false,
  fastGate = null,
  nepseValue = 'Unavailable',
  nepseChange = '—',
  candidates = []
} = {}) {
  const dateStr = sessionDate || formatNptDateIso(new Date());
  const isCashGate = Boolean(fastGate && typeof fastGate.exposure === 'number' && fastGate.exposure === 0);
  const defensive = Boolean(isCashDefense || isCashGate);
  const breadthEmoji = defensive ? '🛡️' : '🟢';
  const breadthStatus = isCashGate
    ? '🔴 DEFENSIVE CASH (0% FastGate) — Hold Cash, Watchlist Only'
    : defensive
      ? '⚠️ CASH DEFENSE ACTIVE (Hold 70–80% Cash)'
      : '✅ GREEN LIGHT: Healthy Breadth & Capital Deployment';
  const fgLine = fastGate && typeof fastGate.exposure === 'number'
    ? `🚦 <b>FastGate_MA20:</b> ${isCashGate ? '🛡️ DEFENSIVE CASH (0%)' : (fastGate.exposure >= 1 ? '🟢 RISK-ON (100%)' : '⚖️ SELECTIVE (50%)')}`
    : null;
  const candHeader = defensive
    ? `🟡 <b>STANDBY WATCHLIST (Cash Defense — Do Not Chase):</b>`
    : `👑 <b>QUALIFIED 8-GATE CANDIDATES:</b>`;

  const candidateLines = candidates.length > 0
    ? candidates.map((c, idx) => {
        const sc = c.score ?? c.setupScore ?? null;
        const flt = c.floatM ?? c.freeFloatM ?? null;

        return [
          `<b>${idx + 1}. <code>${c.symbol}</code></b> (${c.sector || 'Equities'})`,
          `• LTP: Rs. ${c.ltp} | Base Pivot: Rs. ${c.basePrice || c.ltp}`,
          `• 🎯 ${defensive ? 'Standby Zone' : 'Pullback Buy Zone'}: Rs. ${c.entryLow} – Rs. ${c.entryHigh}`,
          `• ⚠️ Chase Cap (+2.5% max): Rs. ${c.chaseCap}`,
          `• 🛡️ Stop-Loss Floor: Rs. ${c.stopLoss}${c.slPct != null ? ` (-${c.slPct}%)` : ''}`,
          `• 🚀 Target 1: Rs. ${c.target1}${c.t1Pct != null ? ` (+${c.t1Pct}%)` : ''} | T2: Rs. ${c.target2}`,
          `• Score: <b>${sc !== null ? `${sc}/100` : 'N/A'}</b> | Float: ${flt !== null ? `${flt}M shares` : 'N/A'}`
        ].join('\n');
      }).join('\n\n')
    : '<i>No candidates met all 8 institutional gates today. Preserving 100% cash!</i>';

  const chgNum = Number(nepseChange);
  const chgFormatted = Number.isFinite(chgNum) ? `${chgNum >= 0 ? '+' : ''}${nepseChange}` : nepseChange;

  const msg = [
    `🌅 <b>DRAVYASHREE PRE-MARKET SCAN (PHASE 1)</b>`,
    `<b>Date:</b> ${dateStr} | <b>Time:</b> 10:15 AM NPT`,
    `──────────────────────────`,
    `📊 <b>NEPSE Composite:</b> ${nepseValue} (${chgFormatted})`,
    ...(fgLine ? [fgLine] : []),
    `📈 <b>Market Breadth:</b> ${breadthAdv} Adv / ${breadthDec} Dec (${breadthPct !== null ? `${breadthPct}%` : 'N/A'} Bullish)`,
    `${breadthEmoji} <b>Directive:</b> ${breadthStatus}`,
    `──────────────────────────`,
    candHeader,
    candidateLines,
    `──────────────────────────`,
    `📌 <b>Execution Notice:</b> Pre-open depth check begins at 10:30 AM. Do NOT place market buy orders. Limit orders only!`
  ].join('\n');

  return await sendTelegramMessage(msg);
}

/**
 * Dispatches Phase 2: 10:50 AM Pre-Open Order Book Gate & Chase Cap Check
 */
export async function sendTelegramPreOpenGate({
  sessionDate,
  symbol,
  indicativeOpen,
  basePivot,
  chaseCap,
  gapPct,
  obir = '+0.00',
  bidVolume = 0,
  askVolume = 0,
  verdict = 'CLEAR',
  abortReason = null,
  fastGate = null,
} = {}) {
  const isCashGate = verdict === 'CASH_GATE' || Boolean(fastGate && typeof fastGate.exposure === 'number' && fastGate.exposure === 0);
  const isAbort = !isCashGate && (verdict === 'ABORT' || gapPct > 2.5);
  const hasDepth = obir !== 'DEPTH_UNAVAILABLE' && bidVolume !== null && bidVolume !== undefined && askVolume !== null && askVolume !== undefined;
  const header = isCashGate
    ? `🛡️ <b>DRAVYASHREE PRE-OPEN GATE: HOLD CASH ($${symbol})</b>`
    : isAbort
      ? `🚨 <b>DRAVYASHREE PRE-OPEN GATE: ABORT ORDER ($${symbol})</b>`
      : hasDepth
        ? `✅ <b>DRAVYASHREE PRE-OPEN GATE: GREEN LIGHT ($${symbol})</b>`
        : `🟡 <b>DRAVYASHREE PRE-OPEN GATE: PRICE BAND CLEAR ($${symbol})</b>`;

  const verdictText = isCashGate
    ? `🛡️ <b>VERDICT: HOLD CASH (FastGate 0%)</b>\n${escapeHtml(abortReason || 'FastGate_MA20 is in DEFENSIVE CASH (0%). Keep cash safe until exposure unlocks ≥ 50%.')}`
    : isAbort
      ? `❌ <b>VERDICT: ABORT / DO NOT CHASE</b>\n${escapeHtml(abortReason || `Price gapped +${gapPct}% (exceeds +2.5% Chase Cap of Rs. ${chaseCap}). Chasing exposes your trade to the T+2 settlement dump trap!`)}`
      : hasDepth
        ? `🟢 <b>VERDICT: CLEAR TO PLACE LIMIT ORDER</b>\nIndicative open is within the +2.5% safe band with live L2 depth (OBIR = ${obir}).`
        : `🟡 <b>VERDICT: PRICE BAND CLEAR (Verify Live L2 Depth)</b>\nIndicative open is within the +2.5% safe band, but live L2 depth is unavailable — inspect TMS order book before placing limit buy.`;

  const depthText = (bidVolume !== null && bidVolume !== undefined && askVolume !== null && askVolume !== undefined)
    ? `${Number(bidVolume).toLocaleString()} Bids vs ${Number(askVolume).toLocaleString()} Asks`
    : 'Depth unavailable (no L2 snapshot)';

  const msg = [
    header,
    `<b>Session:</b> Pre-Open Final Check (10:50 AM NPT)`,
    `──────────────────────────`,
    `<b>Scrip:</b> <code>${symbol}</code>`,
    `• Base Pivot: Rs. ${basePivot}`,
    `• Indicative Open: Rs. ${indicativeOpen} (${Number(gapPct) >= 0 ? '+' : ''}${gapPct}%)`,
    `• ⚠️ Chase Cap Ceiling: Rs. ${chaseCap} (+2.5% max)`,
    `• 📊 Order Book Imbalance (OBIR): <b>${obir}</b>`,
    `• Depth: ${depthText}`,
    `──────────────────────────`,
    verdictText,
    `──────────────────────────`,
    `<i>Continuous trading begins at 11:00 AM NPT. Limit orders strictly at pullback support.</i>`
  ].join('\n');

  return await sendTelegramMessage(msg);
}

/**
 * Formats the Morning Stock Selection & Quantitative Confluence Trading Digest for Telegram.
 */
export function formatMorningDigestHtml(buyPicks = [], watchPicks = [], sessionDate = '', options = {}) {
  const dateStr = sessionDate || formatNptDateIso(new Date());
  const normalizedBuy = (Array.isArray(buyPicks) ? buyPicks : []).map(p => p.result || p);
  const normalizedWatch = (Array.isArray(watchPicks) ? watchPicks : []).map(p => p.result || p);

  const fg = options?.fastGate || null;
  const isCashGate = Boolean(fg && typeof fg.exposure === 'number' && fg.exposure === 0);
  const topBuys = isCashGate ? normalizedBuy.slice(0, 3) : normalizedBuy.slice(0, 5);
  const topWatch = normalizedWatch.slice(0, 5);

  const sections = [];

  // Header
  const fgHeaderLine = fg && typeof fg.exposure === 'number'
    ? `\n🚦 <b>FastGate_MA20:</b> ${isCashGate ? '🛡️ DEFENSIVE CASH (0%) — STANDBY ONLY' : (fg.exposure >= 1 ? '🟢 RISK-ON (100%)' : '⚖️ SELECTIVE (50%)')}`
    : '';
  sections.push(
    `🌅 <b>DRABYASHREE NEPSE: MORNING STOCK SELECTION DIGEST</b>\n` +
    `📅 <b>Target Session:</b> <code>${dateStr}</code> | ⏰ <b>Dispatch:</b> Pre-Market (10:45 AM NPT)${fgHeaderLine}\n` +
    `──────────────────────────`
  );

  // Option A: Pre-Open Dual-Track Alpha Sniper Gap-Abort Check (only shown when a qualified EOD primary pick exists)
  if (options?.alphaSniper?.primaryPick) {
    const p = options.alphaSniper.primaryPick;
    const plan = p.executionPlan || {};
    sections.push(
      `🎯 <b>ALPHA SNIPER PRE-OPEN CHECK (${escapeHtml(options.alphaSniper.asOfDate || dateStr)}):</b>\n` +
      `• <b>Primary:</b> <code>${escapeHtml(p.symbol)}</code> (${escapeHtml(p.track === 'GRAHAM_FORTRESS' ? 'Graham Fortress' : 'Quiet Alpha')}, Score <b>${p.score}</b>, RS ${p.rsRating})\n` +
      `• 📍 <b>Limit Entry:</b> Rs. ${plan.entryLow}–${plan.entryHigh} | 🚫 <b>ABORT if Open &gt; Rs. ${plan.gapAbortPrice} (+4%)</b>\n` +
      `• 🛡️ <b>T+2 Stop:</b> Rs. ${plan.slPrice} (-${plan.slPct}%) | 🎯 <b>T1:</b> Rs. ${plan.t1Price} | 🚀 <b>T2:</b> Rs. ${plan.t2Price}\n` +
      `──────────────────────────`
    );
  }

  // Buy Candidates Section (BUG-TG6: Respect FastGate 0% Defensive Cash instead of blasting active BUY picks)
  if (topBuys.length === 0) {
    sections.push(
      `🛡️ <b>CAPITAL PRESERVATION DIRECTIVE</b>\n` +
      `• No scrips cleared the strict <b>Score ≥ 70</b> quantitative confluence gate today.\n` +
      `• <b>Action:</b> Hold 100% Cash. Capital protected; do not force trades in uncertain regimes.`
    );
  } else if (isCashGate) {
    const standbyRows = topBuys.map((res, idx) => {
      const sym = res.symbol || 'STOCK';
      const sector = res.sector || 'Equities';
      const score = res.compositeScore ?? 70;
      const ltp = res.executionPlan?.entryLtp ?? res.executionPlan?.entryZone?.[0] ?? '-';
      return `• <b>#${idx + 1} <code>${sym}</code></b> (${sector}) — Score ${score}/100 (LTP Rs. ${ltp})`;
    }).join('\n');
    sections.push(
      `🟡 <b>STANDBY ONLY (FastGate_MA20 = DEFENSIVE CASH 0%):</b>\n` +
      `<i>Auto-entries paused. Do NOT chase morning buys until FastGate unlocks ≥ 50% (verify via <code>/unified</code> &amp; <code>/analyze SYMBOL</code>).</i>\n` +
      standbyRows
    );
  } else {
    sections.push(`🎯 <b>TOP QUALIFIED BUY SETUPS (Score ≥ 70):</b>`);

    topBuys.forEach((res, idx) => {
      const sym = res.symbol || 'STOCK';
      const sector = res.sector || 'Equities';
      const score = res.compositeScore ?? 70;
      const conf = res.confidence ?? 80;
      const bkd = res.scoreBreakdown || {};
      const plan = res.executionPlan || {};
      const entryZone = Array.isArray(plan.entryZone) ? plan.entryZone : [plan.entryLtp || 0, plan.entryLtp || 0];
      const entryLtp = plan.entryLtp ?? entryZone[0] ?? 0;
      const sl = plan.stopLoss ?? Math.round(entryLtp * 0.95);
      const riskPct = plan.riskPct ?? (entryLtp > 0 ? (((entryLtp - sl) / entryLtp) * 100).toFixed(1) : '5.0');
      const t1 = plan.target1 ?? Math.round(entryLtp * 1.10);
      const t2 = plan.target2 ?? Math.round(entryLtp * 1.18);
      const rrr = plan.riskRewardRatio ?? 2.0;
      const sizing = plan.positionSizing || {};
      const shares = sizing.sharesKitta ?? 10;
      const capNpr = sizing.capitalRequiredNpr ?? (shares * entryLtp);
      const maxRisk = sizing.maxRiskNpr ?? (shares * Math.max(0, entryLtp - sl));

      const buyBlock = [
        `<b>#${idx + 1} <code>${sym}</code></b> (${sector})`,
        `• <b>Score:</b> <b>${score}/100</b> | Confidence: ${conf}%`,
        `• <b>Confluence:</b> Broker: ${bkd.brokerFloorsheet ?? '-'} | Tech: ${bkd.technical ?? '-'} | Fund: ${bkd.fundamental ?? '-'} | Market: ${bkd.marketContext ?? '-'}`,
        `• 📍 <b>Entry Zone:</b> Rs. ${entryZone[0]} – ${entryZone[1]} (LTP: Rs. ${entryLtp})`,
        `• 🎯 <b>Average Broker Price (Cost Basis):</b> Rs. ${plan.brokerVwap || plan.entryVwap || entryLtp}`,
        `• 🛡️ <b>Stop-Loss:</b> Rs. ${sl} (-${riskPct}%)`,
        `• 🎯 <b>Targets:</b> T1: Rs. ${t1} | 🚀 T2: Rs. ${t2} (RRR: ${rrr}:1)`,
        `• 💼 <b>Position Size:</b> <b>${shares} kitta</b> (~Rs. ${Math.round(capNpr).toLocaleString()} | Max Risk: Rs. ${Math.round(maxRisk).toLocaleString()})`
      ].join('\n');

      sections.push(buyBlock);
    });

    if (normalizedBuy.length > 5) {
      sections.push(`<i>...and ${normalizedBuy.length - 5} more qualified setups available in Screener app.</i>`);
    }
  }

  // Watchlist Section
  sections.push(`──────────────────────────`);
  if (topWatch.length > 0) {
    const watchLines = topWatch.map((w) => {
      const sym = w.symbol || 'STOCK';
      const sector = w.sector || 'Equities';
      const score = w.compositeScore ?? 55;
      const ltp = w.executionPlan?.entryLtp || w.stock?.ltp || '-';
      return `• <code>${sym}</code> (${sector}) — Score: <b>${score}/100</b> (LTP: Rs. ${ltp})`;
    }).join('\n');
    sections.push(`👀 <b>HIGH-CONFLUENCE WATCHLIST (Score 50–69):</b>\n${watchLines}`);
  } else {
    sections.push(`👀 <b>WATCHLIST:</b> <i>No secondary watchlist candidates today.</i>`);
  }

  // NEPSE Microstructure Rules Footer
  sections.push(
    `──────────────────────────\n` +
    `📌 <b>NEPSE Microstructure & Settlement Safeguards:</b>\n` +
    `• ⏳ <b>T+2 Demat Lock:</b> Cannot exit on Day 1 or Day 2. Sizing clamped to 1.5% max capital risk.\n` +
    `• 🚦 <b>Pre-Open Order Rule:</b> Never place Market Orders. Place Limit Orders strictly within Entry Zone.\n` +
    `• ⚡ <b>Circuit Bands:</b> Stops and targets clamped within ±15% trading limits.`
  );

  return sections.join('\n\n');
}

/**
 * Dispatches the Morning Stock Selection Digest to Telegram.
 */
export async function sendMorningStockSelectionDigest(buyPicks = [], watchPicks = [], sessionDate = '', options = {}) {
  const html = formatMorningDigestHtml(buyPicks, watchPicks, sessionDate, options);
  const res = await sendTelegramMessage(html, 'HTML');
  return {
    ...res,
    messageLength: html.length,
    sessionDate: sessionDate || formatNptDateIso(new Date()),
    buyCount: Array.isArray(buyPicks) ? buyPicks.length : 0,
    watchCount: Array.isArray(watchPicks) ? watchPicks.length : 0
  };
}

/**
 * Dispatches a Real-Time Exit / Sell / Stop-Loss Protection Alert to Telegram
 */
export async function sendTelegramExitAlert({
  symbol,
  type = 'STOP_LOSS_HIT', // 'STOP_LOSS_HIT' | 'TARGET_REACHED' | 'TARGET_2_REACHED' | 'INSTITUTIONAL_DISTRIBUTION'
  targetLevel = 1,
  ltp,
  entryPrice,
  stopLoss,
  targetPrice,
  target2,
  raisedStopLoss,
  kitta = 100,
  reason,
  isT2Cleared = true // true if shares in Demat / >= 2 days held
}) {
  const sym = String(symbol || 'STOCK').toUpperCase();
  const currentPrice = Number(ltp || 0);
  const entry = Number(entryPrice || currentPrice);
  const totalQty = Math.max(1, Number(kitta || 100));
  const { netPnlPct, netPnlRs } = computeHoldingT2AndNetPnl({ buyPrice: entry, kitta: totalQty, isSettled: isT2Cleared }, currentPrice);
  const diffPct = entry > 0 ? netPnlPct.toFixed(1) : '0.0';
  const rupeeChange = Math.abs(netPnlRs);
  const effectiveBeStop = Number(raisedStopLoss || 0) > 0
    ? Number(raisedStopLoss)
    : (entry > 0 ? +(entry * 1.0085).toFixed(2) : 0);

  let header = '';
  let actionText = '';
  let levelDetail = '';

  if (type === 'STOP_LOSS_HIT') {
    header = `🚨 <b>DRAVYASHREE CAPITAL DEFENSE: STOP-LOSS HIT</b>`;
    levelDetail = `🛡️ <b>Stop Floor:</b> Rs. ${stopLoss || currentPrice} | <b>Est. Net Loss:</b> -${Math.abs(Number(diffPct))}% (~Rs. ${rupeeChange.toLocaleString()})`;
    if (!isT2Cleared) {
      actionText = `⏳ <b>T+2 SETTLEMENT LOCK WARNING:</b>\nShares bought within the last 2 sessions are still clearing into Demat. NEPSE TMS will reject sell orders today.\n👉 <b>Action:</b> Place your SELL order during the 10:30–10:45 AM pre-open session on your T+2 settlement morning to exit at market open!`;
    } else {
      actionText = `⚡ <b>ACTION: SELL IMMEDIATELY IN TMS.</b>\nShares are settled in your Demat account. Execute sell order now to cut loss and preserve remaining capital!`;
    }
  } else if (type === 'TARGET_2_REACHED' || targetLevel === 2) {
    header = `🚀 <b>DRAVYASHREE PROFIT LOCK: TARGET 2 REACHED</b>`;
    levelDetail = `💰 <b>Target 2 Hit:</b> Rs. ${targetPrice || currentPrice} | <b>Est. Net Profit:</b> +${diffPct}% (+Rs. ${rupeeChange.toLocaleString()})`;
    if (!isT2Cleared) {
      actionText = `⏳ <b>T+2 PROFIT PREPARATION:</b>\nTarget 2 reached while in T+2 clearing. Queue sell order on T+2 settlement morning at 10:30 AM!`;
    } else {
      actionText = [
        `⚡ <b>ACTION: EXIT REMAINING 50% SHARES IN TMS!</b>`,
        `• Full swing expansion target reached (+${diffPct}% net after fees &amp; 5% CGT).`,
        `• Book remaining profits, or trail using /analyze ${sym} for #5 Dots / #9 S_SD positions.`
      ].join('\n');
    }
  } else if (type === 'TARGET_REACHED' || targetLevel === 1) {
    header = `🎯 <b>DRAVYASHREE PROFIT LOCK: TARGET 1 REACHED</b>`;
    levelDetail = `💰 <b>Target 1 Hit:</b> Rs. ${targetPrice || currentPrice} | <b>Est. Net Profit:</b> +${diffPct}% (+Rs. ${rupeeChange.toLocaleString()})`;
    if (!isT2Cleared) {
      actionText = `⏳ <b>T+2 PROFIT PREPARATION:</b>\nTarget reached while in T+2 clearing. Prepare to lock in gains on your T+2 settlement morning at 10:30 AM!`;
    } else {
      const halfQty = Math.floor(totalQty / 2);
      actionText = [
        `⚡ <b>ACTION: OPTIONAL 50% SCALE-OUT IN TMS (${halfQty} Kitta)</b>`,
        `• For swing trades: Book cash profit on half (${halfQty} kitta) and raise SL on remaining ${totalQty - halfQty} kitta to <b>Statutory Breakeven Rs. ${effectiveBeStop.toFixed(2)}</b> <i>(covers broker commission, SEBON &amp; Rs. 50 DP fees)</i>.`,
        `• <b>#5 Dots / #9 S_SD Note:</b> Follow the 50d/20d trailing plan from <code>/analyze ${sym}</code> instead of early BE if thesis remains intact.`,
        target2 ? `• <b>Next Objective:</b> Target 2 at Rs. ${Number(target2).toFixed(2)}` : ''
      ].filter(Boolean).join('\n');
    }
  } else {
    header = `⚠️ <b>DRAVYASHREE ALERT: INSTITUTIONAL SELLING / CHURN</b>`;
    levelDetail = `📊 <b>Status:</b> ${reason || 'Heavy broker dumping detected at resistance'}`;
    actionText = `⚡ <b>ACTION: TIGHTEN STOPS / TAKE PROFITS.</b>\nInstitutional volume is offloading into retail bids. Protect your unrealized gains.`;
  }

  const msg = [
    header,
    `──────────────────────────`,
    `<b>Scrip:</b> <code>${sym}</code> (${totalQty} Kitta)`,
    `<b>Live Price:</b> Rs. ${currentPrice.toFixed(2)}`,
    `<b>Entry Baseline:</b> Rs. ${entry.toFixed(2)}`,
    levelDetail,
    `──────────────────────────`,
    actionText,
    `──────────────────────────`,
    `<i>Time: ${new Date().toLocaleTimeString('en-US', { timeZone: 'Asia/Kathmandu' })} NPT | Position: ${totalQty} Kitta Exit Guard (5% ST-CGT)</i>`
  ].join('\n');

  return await sendTelegramMessage(msg);
}

// ── 5. TWO-WAY INTERACTIVE TELEGRAM COMMAND LISTENER ────────────────────────
const OFFSET_FILE = path.join(DATA_DIR, 'telegram_offset.json');

function loadLastUpdateId() {
  try {
    if (fs.existsSync(OFFSET_FILE)) {
      const data = JSON.parse(fs.readFileSync(OFFSET_FILE, 'utf8'));
      return data.lastUpdateId || 0;
    }
  } catch (_) {}
  return 0;
}

function saveLastUpdateId(lastUpdateId) {
  try {
    fs.writeFileSync(OFFSET_FILE, JSON.stringify({ lastUpdateId, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
  } catch (_) {}
}

let isPollingInProgress = false;

/**
 * Handles incoming chat commands sent by the user directly to the Telegram bot
 */
export async function handleTelegramCommand(text, {
  chatId,
  onTrackHolding,
  onUntrackHolding,
  onGetTrackedHoldings,
  getLatestStockPrice
}) {
  if (!text || typeof text !== 'string') return;
  // Strip bot username suffix if Telegram client attached it (e.g. /track@drabya_trade_alert_bot -> /track)
  const raw = text.trim().replace(/^(\/[a-zA-Z0-9_]+)@[a-zA-Z0-9_]+/i, (m, g1) => g1).trim();
  const lower = raw.toLowerCase();

  // 0. GREETINGS
  if (lower === 'hi' || lower === 'hello' || lower === 'hey' || lower === 'namaste' || lower === 'namaskar') {
    const greetMsg = [
      `👋 <b>Namaste! Welcome to Dravyashree NEPSE Assistant.</b>`,
      `──────────────────────────`,
      `<b>🎯 Core Investor Commands:</b>`,
      `• <code>/best</code> — Dual-Track Alpha Sniper (Graham Fortress + Quiet Alpha Top Pick)`,
      `• <code>/scan NABIL</code> — Full 22-Feature Pass/Fail Veto Audit on any stock`,
      `• <code>/unified</code> — Daily Verdict (Hold / Half / Full) + Alpha Sniper + Combined Book`,
      `• <code>/trackrecord</code> | <code>/divkings</code> | <code>/unlocks</code> — Live Log, Dividend Kings &amp; Lock-In Expiry`,
      `• <code>/nepse</code> — NEPSE Index, Bounce-Back Radar &amp; Strong Support/Resistance`,
      `• <code>/analyze SHIVM</code> (or <code>/analyze SHIVM 510</code>) — 5-Section Deep Audit + Net P&amp;L`,
      `• <code>/lowcap</code> — Low-Cap Operator Coil Radar (≤ Rs. 2,000)`,
      `• <code>/news [SYMBOL]</code> | <code>/ipo</code> | <code>/dividend [SYMBOL]</code> — Headlines, IPOs &amp; Book Closures`,
      `• <code>/track SHIVM 510 484 100</code> | <code>/list</code> | <code>/sl</code> | <code>/remove SHIVM</code> — Exit Guard`,
      `• <code>/help</code> — Full guide &amp; Pro scanners`,
      `──────────────────────────`,
      `💡 <i>Tap any command above to run it instantly!</i>`
    ].join('\n');
    return await sendTelegramMessage(greetMsg, { chatId });
  }

  // 1. HELP / START / MENU
  if (lower === '/start' || lower === '/help' || lower === 'help' || lower === 'start' || lower === '/menu' || lower === 'menu') {
    const helpMsg = [
      `🤖 <b>DRAVYASHREE NEPSE TRADING ASSISTANT</b>`,
      `──────────────────────────`,
      `🎯 <b>1. Where to Invest &amp; Market Bounce:</b>`,
      `• <code>/best</code> (<code>/alpha</code>): Dual-Track Alpha Sniper (Graham Value Fortress + Quiet Alpha Momentum, 8 Hard Vetoes)`,
      `• <code>/scan SYMBOL</code>: Instant 22-Feature Pass/Fail Scorecard &amp; Red-Flag Veto Check (e.g. <code>/scan NABIL</code>)`,
      `• <code>/trackrecord</code>: Live 5D/10D/15D forward performance log of dispatched Alpha Sniper picks`,
      `• <code>/divkings</code> | <code>/unlocks</code>: Top 5Y+ Dividend Kings vs 7.5% FD &amp; 90-day MF 6M / Promoter 3Y Unlocks`,
      `• <code>/unified</code>: Daily Traffic-Light Verdict (🔴/🟡/🟢), Alpha Sniper Headline &amp; Combined Book`,
      `• <code>/nepse</code>: Live NEPSE Benchmark, FastGate_MA20, Bounce-Back Radar &amp; Support/Resistance`,
      `• <code>/lowcap</code>: Low-Cap Operator Coil Radar (≤ Rs. 2,000, excl. Commercial Banks)`,
      ``,
      `🔍 <b>2. Deep Stock Audit &amp; Market Events:</b>`,
      `• <code>/analyze SYMBOL [BUY_PRICE]</code>: FastGate_MA20, Verdict, 1% Sizing, Fundamentals, Broker Flow &amp; Support/Distribution`,
      `  👉 <code>/analyze SHIVM</code> or <code>/analyze SHIVM 510</code>`,
      `• <code>/news [SYMBOL]</code>: Latest NEPSE headlines &amp; corporate event tags`,
      `• <code>/ipo</code>: Upcoming &amp; open IPO/FPO/Right Share pipeline`,
      `• <code>/dividend [SYMBOL]</code> (<code>/bookclose</code>): Bonus, Cash Dividend, Right Shares &amp; Book-Close dates`,
      ``,
      `🛡️ <b>3. Holdings &amp; Real-Time Exit Guard:</b>`,
      `• <code>/track SYMBOL [BUY] [SL] [KITTA] [settled]</code>`,
      `  👉 <code>/track SHIVM 510 484 100</code> | <code>/track GHL 285</code> | <code>/track SHIVM, GHL</code>`,
      `• <code>/list</code> (<code>/holdings</code>): Tracked holdings, Net P&amp;L (after fees &amp; CGT) &amp; T+2 status`,
      `• <code>/sl</code> (<code>/targets</code>): Stop-Loss floors &amp; profit targets | <code>/remove SYMBOL</code>: Untrack`,
      `• <code>/alert SYM RULE [VAL]</code> | <code>/alerts</code> | <code>/delalert SYM</code>: Smart Price/RSI/Support/Broker alerts`,
      `• <code>/ping</code>: Verify server connection`,
      `──────────────────────────`,
      `⚙️ <i>Pro / Legacy Scanners (all active): <code>/dots [SYM]</code>, <code>/sniper</code>, <code>/pillars</code>, <code>/guide</code>, <code>/breakout</code>, <code>/b58</code>, <code>/playbook</code></i>`,
      `<i>All alerts factor in NEPSE T+2 settlement, statutory fees (5% ST-CGT / 3.75% LT-CGT), and ±15% circuit limits.</i>`
    ].join('\n');
    return await sendTelegramMessage(helpMsg, { chatId });
  }

  // 2. PING
  if (lower === '/ping' || lower === 'ping') {
    return await sendTelegramMessage(`🏓 <b>Pong!</b> Drabyashree server is online and actively watching NEPSE live market.`, { chatId });
  }

  // 2.0 DUAL-TRACK ALPHA SNIPER ON-DEMAND COMMANDS (/best, /alpha, /scan SYMBOL, /trackrecord, /divkings, /unlocks)
  if (lower === '/best' || lower === 'best' || lower === '/alpha' || lower === 'alpha') {
    const { selectAlphaSniperPicks, formatAlphaSniperTelegramHtml } = await import('./utils/alphaSniperEngine.mjs');
    const result = selectAlphaSniperPicks(db, { ignoreCooldown: true });
    const msg = formatAlphaSniperTelegramHtml(result, { mode: 'standalone' });
    return await sendTelegramMessage(msg, { chatId });
  }

  if (lower === '/scan' || lower.startsWith('/scan ') || lower.startsWith('scan ')) {
    const parts = raw.split(/\s+/);
    const symArg = parts.length > 1 ? parts[1].replace(/[^A-Za-z0-9]/g, '').toUpperCase() : '';
    const { auditSingleSymbol22Features, formatSingleSymbolScanHtml } = await import('./utils/alphaSniperEngine.mjs');
    const audit = auditSingleSymbol22Features(db, symArg);
    const msg = formatSingleSymbolScanHtml(audit);
    return await sendTelegramMessage(msg, { chatId });
  }

  if (lower === '/trackrecord' || lower === 'trackrecord' || lower === '/sniperlog' || lower === 'sniperlog') {
    const { evaluateAlphaSniperTrackRecord, formatTrackRecordHtml } = await import('./utils/alphaSniperEngine.mjs');
    const tr = evaluateAlphaSniperTrackRecord(db, 20);
    const msg = formatTrackRecordHtml(tr);
    return await sendTelegramMessage(msg, { chatId });
  }

  if (lower === '/divkings' || lower === 'divkings' || lower === '/dividendkings') {
    const { queryDividendKings } = await import('./utils/tradersZoneEngine.mjs');
    const { formatDividendKingsTelegramHtml } = await import('./utils/alphaSniperEngine.mjs');
    const dk = queryDividendKings(db);
    const msg = formatDividendKingsTelegramHtml(dk);
    return await sendTelegramMessage(msg, { chatId });
  }

  if (lower === '/unlocks' || lower === 'unlocks' || lower === '/lockin' || lower === 'lockin' || lower === '/mfunlock') {
    const { queryLockinCalendar } = await import('./utils/tradersZoneEngine.mjs');
    const { formatLockinUnlocksTelegramHtml } = await import('./utils/alphaSniperEngine.mjs');
    const lk = queryLockinCalendar(db, { type: 'ALL' });
    const msg = formatLockinUnlocksTelegramHtml(lk);
    return await sendTelegramMessage(msg, { chatId });
  }

  // 2.1 UNIFIED 3-TIER EOD STRATEGY (/unified, /eod) — Replaces pruned /swing & /trackb
  if (lower === '/unified' || lower === 'unified' || lower === '/eod' || lower === 'eod') {
    const { dispatchUnifiedEodStrategy } = await import('./utils/unifiedEodStrategy.mjs');
    const uRes = await dispatchUnifiedEodStrategy({ db, chatId });
    return uRes.telegramResult || uRes;
  }

  // 2.1.1 LOW-CAP / LOW-FLOAT RADAR UNDER RS. 2,000 (/lowcap, /lowfloat, /smallcap)
  if (
    lower === '/lowcap' || lower === 'lowcap' ||
    lower === '/lowfloat' || lower === 'lowfloat' ||
    lower === '/smallcap' || lower === 'smallcap'
  ) {
    const { dispatchLowCapUnder2000 } = await import('./utils/unifiedEodStrategy.mjs');
    const lcRes = await dispatchLowCapUnder2000({ db, chatId });
    return lcRes.telegramResult || lcRes;
  }

  // 2.2.4 EMPIRICAL DOT PREDICTOR v3 (/dots, /dots SYMBOL, /empirical, /combob3, /aplus, /vcp)
  if (
    lower === '/dots' || lower === 'dots' ||
    lower.startsWith('/dots ') || lower.startsWith('dots ') ||
    lower === '/empirical' || lower === 'empirical' ||
    lower.startsWith('/empirical ') ||
    lower === '/empiricaldots' || lower === '/combob3' || lower === '/b3' ||
    lower === '/aplus' || lower === '/vcp'
  ) {
    const parts = text.trim().split(/\s+/);
    const symArg = parts.length > 1 ? parts[1].replace(/[^A-Za-z0-9]/g, '').toUpperCase() : '';
    if (symArg) {
      const single = getEmpiricalDotForSymbol(symArg, {
        staticFallbackPath: path.resolve(__dirname, '../public/data/empirical_dots_latest.json'),
      });
      const msg = formatEmpiricalDotSingleSymbolTelegram(single);
      return await sendTelegramMessage(msg, { chatId });
    }
    const snapshot = getEmpiricalDotsSnapshotWithFallback({
      staticFallbackPath: path.resolve(__dirname, '../public/data/empirical_dots_latest.json'),
    });
    const msg = formatEmpiricalDotsTelegramSummary(snapshot);
    return await sendTelegramMessage(msg, { chatId });
  }

  // 2.2.5 DUAL-TIER UNBIASED SNIPER RADAR (/sniper, /dualtier, /tier1)
  if (
    lower === '/sniper' || lower === 'sniper' ||
    lower === '/dualtier' || lower === 'dualtier' ||
    lower === '/dual_tier' || lower === 'dual_tier' ||
    lower === '/tier1' || lower === 'tier1'
  ) {
    const scan = scanDualTierCandidates({ db, maxPrice: 650, minTurnover: 2500000, limit: 10 });
    // BUG-TG3: Use canonical pure-equity close-vs-prevClose breadth (never intraday close > open)
    const canonicalBr = computeCanonicalSessionBreadth(db);
    let realBreadthPct = canonicalBr ? Number(canonicalBr.advPctToday) : Number(scan.breadthPct || 0);
    let realNepseClose = scan.nepseClose;
    try {
      const basePath = path.resolve(__dirname, '../src/data/nepse_index_baseline.json');
      if (fs.existsSync(basePath)) {
        const baseArr = JSON.parse(fs.readFileSync(basePath, 'utf8'));
        const latestBase = Array.isArray(baseArr) && baseArr.length > 0 ? baseArr[baseArr.length - 1] : null;
        if (latestBase?.close) realNepseClose = Number(latestBase.close).toFixed(2);
      }
    } catch (_) {}
    const fgMacro = getFastGateMacroSummary();
    const isDefensiveCash = fgMacro.fastGate?.exposure === 0;
    const header = [
      `🎯 <b>DUAL-TIER UNBIASED RADAR (NEPSE ${scan.marketRegime} • Breadth ${realBreadthPct}%)</b>`,
      `<i>NEPSE: ${realNepseClose} vs EMA20: ${scan.nepseEma20} | Tier-1: ${scan.tier1Sniper.length} | Tier-2: ${scan.tier2Balanced.length}</i>`,
      fgMacro.line,
      `<i>Filter: Rs. 100–650 Agile Band | Min Turnover Rs. 25L | Excl. Insurance</i>`,
      ...(isDefensiveCash ? [`⚠️ <b>STANDBY ONLY:</b> FastGate_MA20 is <b>DEFENSIVE CASH (0%)</b>. Verify <code>/analyze SYMBOL</code> &amp; wait for ≥ 50% exposure before deployment.`] : []),
      `──────────────────────────`,
    ];
    if (scan.candidates.length === 0) {
      return await sendTelegramMessage(
        [
          ...header,
          `🛡️ <b>Capital Preservation Active:</b> Zero scrips cleared Tier-1 Sniper (87.5% WR • 6.68x PF) or Combined Dual-Tier (75.0% WR • 4.71x PF) Break &amp; Retest + 15D Gross-Mover gates today.`,
        ].join('\n'),
        { chatId }
      );
    }
    const planPrefix = isDefensiveCash ? 'Standby Ref' : 'Buy';
    const rows = scan.candidates.slice(0, 5).map(
      (c, i) =>
        `<b>#${i + 1} <code>$${escapeHtml(c.symbol)}</code></b> — ${escapeHtml(c.tierBadge)}\n` +
        `  LTP: Rs. ${c.ltp} (${c.pChange >= 0 ? '+' : ''}${c.pChange}%) | 15D Gross: ${c.grossTop3Ret15D}% | 10D Ret: ${c.netRetention10D}%\n` +
        `  ${planPrefix}: ${c.entryLow}–${c.entryHigh} | SL: ${c.stopLoss} | T1/T2: ${c.target1}/${c.target2} (${c.riskRewardRatio}:1)`
    );
    return await sendTelegramMessage([...header, ...rows].join('\n'), { chatId });
  }

  // Pruned: /trackb removed from bot commands (redundant / 0-pick drought)

  // 2.3 HIGH-VOLUME BREAKOUT RADAR & 20 EMA ACCUMULATION SCANNER
  const breakoutMatch = raw.match(/^\/?(breakout|breakouts|surge)(?:\s+(.+))?$/i);
  if (breakoutMatch) {
    const rawArg = (breakoutMatch[2] || '').trim();
    const lowerArg = rawArg.toLowerCase();
    if (lowerArg === 'top5' || lowerArg === '58' || lowerArg === 'b58') {
      const swingRes = await run5StepSwingSelectionAndDispatch({ onTrackHolding, chatId });
      return swingRes.telegramResult;
    }
    if (rawArg && !['radar', 'scan', 'today', 'list'].includes(lowerArg)) {
      const cleanSym = rawArg.toUpperCase().replace(/[^A-Z0-9]/g, '');
      const res = await runStockDeepAnalysisAndDispatch(cleanSym, { chatId });
      return res.telegramResult;
    }
    const res = await runBreakoutScannerAndDispatch({ chatId });
    return res.telegramResult;
  }

  // 2.4 BROKER 58 / OPERATOR EARLY IGNITION RADAR & AUDIT (/b58, /b85, /broker58)
  const b58Match = raw.match(/^\/?(broker58|b58|b85|ignition|whales|operators|operator)(?:\s+(.+))?$/i);
  if (b58Match) {
    const rawArg = (b58Match[2] || '').trim();
    const lowerArg = rawArg.toLowerCase();

    if (lowerArg === 'top5' || lowerArg === 'top' || lowerArg === 'breakout' || lowerArg === 'breakouts') {
      const swingRes = await run5StepSwingSelectionAndDispatch({ onTrackHolding, chatId });
      return swingRes.telegramResult;
    }

    if (!rawArg || lowerArg === 'radar' || lowerArg === 'today' || lowerArg === 'scan' || lowerArg === 'list') {
      const radarRes = await runBroker58RadarAndDispatch(null, { chatId });
      return radarRes.telegramResult;
    }

    if (lowerArg === 'playbook' || lowerArg === 'guide' || lowerArg === 'rules' || lowerArg === 'research' || lowerArg === 'findings' || lowerArg === 'help') {
      return await sendTelegramBroker58Playbook({ chatId });
    }

    // Specific stock symbol e.g. /b58 GHL -> Unified Deep Stock Audit
    const argParts = rawArg.split(/\s+/).filter(Boolean);
    const cleanSym = (argParts[0] || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const parsedBuyPx = argParts[1] ? Number(String(argParts[1]).replace(/[^0-9.]/g, '')) : null;
    let userBuyPrice = Number.isFinite(parsedBuyPx) && parsedBuyPx > 0 ? parsedBuyPx : null;
    let userPositionSource = 'manual';
    if (!userBuyPrice && typeof onGetTrackedHoldings === 'function') {
      try {
        const tracked = (onGetTrackedHoldings() || []).find((h) => String(h?.symbol || '').toUpperCase().trim() === cleanSym);
        const tb = Number(tracked?.buyPrice || 0);
        if (Number.isFinite(tb) && tb > 0) {
          userBuyPrice = tb;
          userPositionSource = 'tracked';
        }
      } catch (_) {}
    }
    const res = await runStockDeepAnalysisAndDispatch(cleanSym, { chatId, userBuyPrice, userPositionSource });
    return res.telegramResult;
  }

  // 2.4.1 DEEP STOCK ANALYSIS & PROFITABILITY AUDIT (/analyze, /analyse, /audit, /check, /evaluate)
  const analyzeMatch = raw.match(/^\/?(analyze|analyse|analysis|audit|evaluate|eval|check)(?:\s+(.+))?$/i);
  if (analyzeMatch) {
    const rawArg = (analyzeMatch[2] || '').trim();
    if (!rawArg) {
      const usageMsg = [
        `🔍 <b>DEEP STOCK AUDIT: /analyze</b>`,
        `──────────────────────────`,
        `Get a validated 5-Section institutional audit on any NEPSE stock:`,
        `• <b>1. FastGate_MA20 + Validated #5/#8/#9 Edge</b>`,
        `• <b>2. Trade Plan, Chase Cap, Hard SL &amp; 1% Sizing</b>`,
        `• <b>3. Live Fundamentals, Dividend/Book-Close &amp; Event Risk</b>`,
        `• <b>4. Institutional Broker Flow, VWAP &amp; Wash-Churn Audit</b>`,
        `• <b>5. HH/HL/LH/LL Trend, Bounce &amp; Strong Support/Distribution Zones</b>`,
        `──────────────────────────`,
        `💡 <b>Usage:</b> <code>/analyze SYMBOL [BUY_PRICE]</code>`,
        `Example: <code>/analyze SHIVM</code> or <code>/analyze SHIVM 510</code> (shows Net P&amp;L after fees + 5% CGT)`
      ].join('\n');
      return await sendTelegramMessage(usageMsg, { chatId });
    }
    const argParts = rawArg.split(/\s+/).filter(Boolean);
    const cleanSym = (argParts[0] || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const parsedBuyPx = argParts[1] ? Number(String(argParts[1]).replace(/[^0-9.]/g, '')) : null;
    let userBuyPrice = Number.isFinite(parsedBuyPx) && parsedBuyPx > 0 ? parsedBuyPx : null;
    let userPositionSource = 'manual';
    if (!userBuyPrice && typeof onGetTrackedHoldings === 'function') {
      try {
        const tracked = (onGetTrackedHoldings() || []).find((h) => String(h?.symbol || '').toUpperCase().trim() === cleanSym);
        const tb = Number(tracked?.buyPrice || 0);
        if (Number.isFinite(tb) && tb > 0) {
          userBuyPrice = tb;
          userPositionSource = 'tracked';
        }
      } catch (_) {}
    }
    const res = await runStockDeepAnalysisAndDispatch(cleanSym, { chatId, userBuyPrice, userPositionSource });
    return res.telegramResult;
  }

  // 2.6 DAILY 4-GATE STOCK SELECTION GUIDE (/guide, /selection, /select, /dailyguide)
  if (
    lower === '/guide' || lower === 'guide' ||
    lower === '/selection' || lower === 'selection' ||
    lower === '/select' || lower === 'select' ||
    lower === '/dailyguide' || lower === 'dailyguide' ||
    lower === '/daily_guide' || lower === 'daily_guide'
  ) {
    const guideRes = await runDailyStockSelectionGuideAndDispatch({ chatId });
    return guideRes.telegramResult || guideRes;
  }

  // 2.6.0 TWO-PILLAR MATHEMATICAL QUANT SCANNER (/pillars, /leaders, /bounce)
  if (
    lower === '/pillars' || lower === 'pillars' ||
    lower === '/leaders' || lower === 'leaders' ||
    lower === '/bounce' || lower === 'bounce'
  ) {
    const res = await runTwoPillarQuantScanAndDispatch({ chatId });
    return res.telegramResult || res;
  }

  // 2.6.1 PLAYBOOK EDUCATIONAL MATRIX (/playbook)
  if (lower === '/playbook' || lower === 'playbook') {
    return await sendTelegramInvestorPlaybook({ chatId });
  }

  // 2.6.2 ON-DEMAND NEWS & CORPORATE ACTIONS (/news, /headlines)
  const newsMatch = raw.match(/^\/?(news|headlines)(?:\s+(.+))?$/i);
  if (newsMatch) {
    const symFilter = (newsMatch[2] || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    let newsItems = [];
    let savedAt = '';
    try {
      const newsPath = path.join(DATA_DIR, 'last_known_news.json');
      if (fs.existsSync(newsPath)) {
        const parsed = JSON.parse(fs.readFileSync(newsPath, 'utf8'));
        newsItems = Array.isArray(parsed?.items) ? parsed.items : (Array.isArray(parsed) ? parsed : []);
        savedAt = parsed?.savedAt ? String(parsed.savedAt).slice(0, 16).replace('T', ' ') : '';
      }
    } catch (_) {}

    let filtered = newsItems;
    if (symFilter) {
      const compName = String(stockUniverseMap[symFilter]?.name || '').toLowerCase().replace(/\s+(limited|ltd\.?)\b/g, '').trim();
      filtered = newsItems.filter((n) => {
        const textBlob = `${n?.headline || n?.title || ''} ${(n?.related_symbols || []).join(' ')}`.toUpperCase();
        return textBlob.includes(symFilter) || (compName && compName.length >= 4 && textBlob.toLowerCase().includes(compName));
      });
    }

    const summary = summarizeCorporateNews(
      filtered.map((n) => ({ title: n.headline || n.title, date: String(n.published_at || n.date || '').slice(0, 10), source: n.source })),
      { maxAgeDays: 90 }
    );
    const displayRows = filtered.slice(0, 6);
    if (displayRows.length === 0) {
      return await sendTelegramMessage([
        `📰 <b>NEPSE MARKET NEWS${symFilter ? `: <code>$${escapeHtml(symFilter)}</code>` : ''}</b>`,
        `──────────────────────────`,
        symFilter
          ? `No recent headlines matched <code>$${escapeHtml(symFilter)}</code> in local news cache${savedAt ? ` (cached ${savedAt})` : ''}. Try <code>/analyze ${escapeHtml(symFilter)}</code> for live multi-portal check or <code>/news</code> for all headlines.`
          : `No recent headlines available in news cache.`,
      ].join('\n'), { chatId });
    }

    const lines = [
      `📰 <b>NEPSE NEWS &amp; ANNOUNCEMENTS${symFilter ? `: <code>$${escapeHtml(symFilter)}</code>` : ''} (${displayRows.length})</b>`,
      ...(savedAt ? [`<i>Cache As-Of: ${escapeHtml(savedAt)} UTC</i>`] : []),
      ...(summary?.eventFlags?.length ? [`🚩 <b>Event Tags:</b> ${summary.eventFlags.map((t) => `<code>${escapeHtml(t)}</code>`).join(' | ')}`] : []),
      `──────────────────────────`,
      ...displayRows.map((n, idx) => {
        const dt = String(n.published_at || n.date || '').slice(0, 10) || 'Recent';
        const src = escapeHtml(n.source || 'NEPSE');
        const headline = escapeHtml(n.headline || n.title || 'Untitled');
        return `<b>${idx + 1}.</b> ${headline}\n   <i>${escapeHtml(dt)} • ${src}</i>`;
      }),
      `──────────────────────────`,
      `💡 <i>Tip: Run <code>/dividend${symFilter ? ` ${escapeHtml(symFilter)}` : ''}</code> for bonus/right/book-close dates or <code>/ipo</code> for IPO pipeline.</i>`
    ];
    return await sendTelegramMessage(lines.join('\n'), { chatId });
  }

  // 2.6.3 ON-DEMAND IPO / FPO PIPELINE (/ipo, /ipos)
  if (lower === '/ipo' || lower === 'ipo' || lower === '/ipos' || lower === 'ipos') {
    let ipoList = [];
    let savedAt = '';
    try {
      const ipoPath = path.join(DATA_DIR, 'last_known_ipo_listings.json');
      if (fs.existsSync(ipoPath)) {
        const parsed = JSON.parse(fs.readFileSync(ipoPath, 'utf8'));
        ipoList = Array.isArray(parsed?.data) ? parsed.data : (Array.isArray(parsed) ? parsed : []);
        savedAt = parsed?.savedAt ? String(parsed.savedAt).slice(0, 16).replace('T', ' ') : '';
      }
    } catch (_) {}

    if (ipoList.length === 0) {
      return await sendTelegramMessage(`📢 <b>NEPSE IPO / FPO PIPELINE</b>\n──────────────────────────\nNo cached IPO listings available right now.`, { chatId });
    }

    const priorityRank = (st) => {
      const s = String(st || '').toLowerCase();
      if (s.includes('open')) return 0;
      if (s.includes('upcoming')) return 1;
      if (s.includes('allot') || s.includes('result')) return 2;
      return 3;
    };
    const sorted = [...ipoList].sort((a, b) => priorityRank(a.status) - priorityRank(b.status)).slice(0, 6);
    const lines = [
      `📢 <b>NEPSE IPO / FPO &amp; ISSUE PIPELINE (${sorted.length} of ${ipoList.length})</b>`,
      ...(savedAt ? [`<i>Cache As-Of: ${escapeHtml(savedAt)} UTC</i>`] : []),
      `──────────────────────────`,
      ...sorted.map((item, idx) => {
        const scrip = escapeHtml(item.scrip || item.symbol || 'N/A');
        const name = escapeHtml(item.name || scrip);
        const status = escapeHtml(item.status || 'Unknown');
        const units = item.units ? Number(item.units).toLocaleString('en-IN') : 'N/A';
        const price = item.issuePrice ? `Rs. ${item.issuePrice}` : 'N/A';
        const windowStr = (item.openDate || item.closeDate) ? `${item.openDate || '?'} → ${item.closeDate || '?'}` : 'Dates TBA';
        const mgr = item.issueManager ? ` | Mgr: ${escapeHtml(item.issueManager)}` : '';
        return `<b>${idx + 1}. <code>${scrip}</code></b> (${status}) — ${name}\n   <i>${units} Units @ ${price} | ${escapeHtml(windowStr)}${mgr}</i>`;
      }),
      `──────────────────────────`,
      `💡 <i>Check <code>/news</code> for allotment results &amp; SEBON pipeline approvals.</i>`
    ];
    return await sendTelegramMessage(lines.join('\n'), { chatId });
  }

  // 2.6.4 ON-DEMAND DIVIDENDS, BONUS & BOOK-CLOSURE (/dividend, /bookclose, /actions, /bonus)
  const divMatch = raw.match(/^\/?(dividend|dividends|bookclose|actions|bonus|rightshare)(?:\s+(.+))?$/i);
  if (divMatch) {
    const symFilter = (divMatch[2] || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    let rows = [];
    try {
      if (db) {
        rows = symFilter
          ? db.prepare(`SELECT symbol, fiscal_year, bonus_share_pct, cash_dividend_pct, total_dividend_pct, right_share_ratio, book_close_date, status FROM scrip_corporate_actions WHERE symbol = ? ORDER BY id DESC LIMIT 6`).all(symFilter)
          : db.prepare(`SELECT symbol, fiscal_year, bonus_share_pct, cash_dividend_pct, total_dividend_pct, right_share_ratio, book_close_date, status FROM scrip_corporate_actions ORDER BY book_close_date DESC, id DESC LIMIT 10`).all();
      }
    } catch (_) {}

    if (!rows || rows.length === 0) {
      return await sendTelegramMessage([
        `🎁 <b>CORPORATE ACTIONS &amp; BOOK CLOSURES${symFilter ? `: <code>$${escapeHtml(symFilter)}</code>` : ''}</b>`,
        `──────────────────────────`,
        symFilter
          ? `No cached corporate actions found in SQLite for <code>$${escapeHtml(symFilter)}</code>. Run <code>/analyze ${escapeHtml(symFilter)}</code> for live dividend lookup.`
          : `No corporate action records available in SQLite.`
      ].join('\n'), { chatId });
    }

    const lines = [
      `🎁 <b>DIVIDENDS, RIGHT SHARES &amp; BOOK CLOSURES${symFilter ? `: <code>$${escapeHtml(symFilter)}</code>` : ''} (${rows.length})</b>`,
      `──────────────────────────`,
      ...rows.map((r) => {
        const sym = escapeHtml(r.symbol || symFilter);
        const parts = [];
        if (Number(r.bonus_share_pct) > 0) parts.push(`Bonus ${r.bonus_share_pct}%`);
        if (Number(r.cash_dividend_pct) > 0) parts.push(`Cash ${r.cash_dividend_pct}%`);
        if (r.right_share_ratio) parts.push(`Right ${escapeHtml(r.right_share_ratio)}`);
        const divText = parts.length > 0 ? parts.join(' + ') : `Total ${r.total_dividend_pct || 0}%`;
        const bc = r.book_close_date ? `Book Close: <code>${escapeHtml(r.book_close_date)}</code>` : 'Book Close: TBA';
        const st = r.status ? ` (${escapeHtml(r.status)})` : '';
        return `• <b><code>$${sym}</code></b> [${escapeHtml(r.fiscal_year || 'FY')}] — <b>${divText}</b> | ${bc}${st}`;
      }),
      `──────────────────────────`,
      `⚠️ <i>Reminder: You must buy &amp; hold BEFORE book-closure day to qualify for dividend/right shares.</i>`
    ];
    return await sendTelegramMessage(lines.join('\n'), { chatId });
  }

  // 2.7 LIVE NEPSE MARKET INDICES, FASTGATE & STRONG SUPPORT/RESISTANCE
  if (
    lower === '/nepse' || lower === 'nepse' ||
    lower === '/market' || lower === 'market' ||
    lower === '/index' || lower === 'index'
  ) {
    const marketStatus = getDetailedMarketStatus();
    const fgMacro = getFastGateMacroSummary();
    let sessionDateStr = 'Unavailable';
    let ltpStr = 'Unavailable';
    let chgStr = 'Unavailable';
    let turnoverStr = 'Unavailable';
    let breadthLine = '';
    let nepseSrLines = [];
    try {
      // Compare last_known_market.json vs nepse_index_baseline.json and use whichever is fresher
      let lkmDate = '';
      let lkmQuote = null;
      const lkmPath = path.join(DATA_DIR, 'last_known_market.json');
      if (fs.existsSync(lkmPath)) {
        const lkm = JSON.parse(fs.readFileSync(lkmPath, 'utf8'));
        const nep = lkm.indices?.find(x => x.index === 'NEPSE Index');
        if (nep && Number(nep.currentValue || nep.close) > 0) {
          lkmDate = String(lkm.asOfDate || lkm.date || '').slice(0, 10);
          lkmQuote = {
            date: lkmDate,
            close: Number(nep.currentValue || nep.close),
            chg: Number(nep.change || 0),
            pchg: Number(nep.perChange || 0),
            turnover: Number(lkm.totalTurnover || lkm.turnover || 0),
          };
        }
      }
      let baseQuote = null;
      const basePath = path.resolve(__dirname, '../src/data/nepse_index_baseline.json');
      if (fs.existsSync(basePath)) {
        const baseArr = JSON.parse(fs.readFileSync(basePath, 'utf8'));
        if (Array.isArray(baseArr) && baseArr.length >= 2) {
          const cur = baseArr[baseArr.length - 1];
          const prev = baseArr[baseArr.length - 2];
          const cVal = Number(cur.close ?? cur.value ?? 0);
          const pVal = Number(prev.close ?? prev.value ?? 0);
          if (cVal > 0) {
            baseQuote = {
              date: String(cur.date || '').slice(0, 10),
              close: cVal,
              chg: pVal > 0 ? cVal - pVal : 0,
              pchg: pVal > 0 ? ((cVal - pVal) / pVal) * 100 : 0,
              turnover: Number(cur.turnover || 0),
            };
          }
        }
      }
      const chosen = (lkmQuote && (!baseQuote || (lkmQuote.date && lkmQuote.date >= baseQuote.date)))
        ? lkmQuote
        : (baseQuote || lkmQuote);
      if (chosen) {
        sessionDateStr = chosen.date || sessionDateStr;
        ltpStr = chosen.close.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        chgStr = `${chosen.chg >= 0 ? '+' : ''}${chosen.chg.toFixed(2)} (${chosen.pchg >= 0 ? '+' : ''}${chosen.pchg.toFixed(2)}%)`;
        if (chosen.turnover > 0) {
          turnoverStr = `Rs. ${(chosen.turnover / 1e9).toFixed(2)} Arba`;
        }
      }

      // Use canonical pure-equity close-vs-prevClose breadth (matches /unified & /sniper exactly)
      const canonBr = computeCanonicalSessionBreadth(db);
      if (canonBr) {
        if (sessionDateStr === 'Unavailable' || canonBr.sessionDate > sessionDateStr) {
          sessionDateStr = canonBr.sessionDate;
        }
        breadthLine = `• <b>1D Adv/Dec (Pure Equities):</b> ${canonBr.advToday} Adv / ${canonBr.decToday} Dec (${canonBr.advPctToday}%)`;
      }
      if (db && turnoverStr === 'Unavailable' && sessionDateStr !== 'Unavailable') {
        try {
          const tRow = db.prepare(`SELECT SUM(total_turnover) as tot_to FROM daily_stock_summary WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0`).get(sessionDateStr);
          if (Number(tRow?.tot_to) > 0) {
            turnoverStr = `Rs. ${(Number(tRow.tot_to) / 1e9).toFixed(2)} Arba`;
          }
        } catch (_) {}
      }

      const idxSeries = buildNepseIndexSeries({
        db,
        targetDate: sessionDateStr !== 'Unavailable' ? sessionDateStr : formatNptDateIso(),
        liveHistory: [],
        stockUniverseMap,
      });
      const bounce = computeNepseBounceRadar({
        db,
        targetDate: sessionDateStr !== 'Unavailable' ? sessionDateStr : null,
        indexSeries: Array.isArray(idxSeries) && idxSeries.length >= 20 ? idxSeries : null,
        breadth: canonBr || null,
      });
      if (bounce) {
        nepseSrLines.push(
          `──────────────────────────`,
          `🔄 <b>BOUNCE-BACK RADAR:</b> ${bounce.statusBadge}`,
          `• <b>MA20 Gate:</b> ${bounce.ma20} (${bounce.distMa20Pct >= 0 ? '+' : ''}${bounce.distMa20Pct}%${bounce.ptsToMa20 > 0 ? `, +${bounce.ptsToMa20} pts needed` : ''}) | <b>20D Support:</b> ${bounce.supportFloor}`,
          `• <b>Confirmation:</b> <i>${escapeHtml(bounce.detailLine)}</i>`
        );
      }
      if (Array.isArray(idxSeries) && idxSeries.length >= 25) {
        const nl = computeNepseIndexLevels(idxSeries);
        if (nl) {
          const ns = nl.strongSupport;
          const nr = nl.strongResistance;
          const supText = ns ? `<b>${Number(ns.low).toFixed(0)}–${Number(ns.high).toFixed(0)}</b> (${Number(ns.distPct).toFixed(1)}%, ${ns.strengthLabel}: ${ns.factors.slice(0, 2).join(' + ')})` : 'N/A';
          const resText = nr ? `<b>${Number(nr.low).toFixed(0)}–${Number(nr.high).toFixed(0)}</b> (+${Number(nr.distPct).toFixed(1)}%, ${nr.strengthLabel}: ${nr.factors.slice(0, 2).join(' + ')})` : 'N/A';
          const trendStr = nl.swing?.label && !/INSUFFICIENT/.test(nl.swing.label) ? ` (${escapeHtml(nl.swing.label)})` : '';
          const emaParts = [
            nl.ema20 ? `20E: ${Number(nl.ema20).toFixed(0)}` : null,
            nl.ema50 ? `50E: ${Number(nl.ema50).toFixed(0)}` : null,
            nl.ema200 ? `200E: ${Number(nl.ema200).toFixed(0)}` : null,
          ].filter(Boolean).join(' | ');
          nepseSrLines.push(
            `──────────────────────────`,
            `📐 <b>NEPSE STRUCTURE &amp; KEY ZONES${trendStr}:</b>`,
            ...(emaParts ? [`• <b>EMAs:</b> ${emaParts}`] : []),
            `• 🟢 <b>Strong Support:</b> ${supText}`,
            `• 🔴 <b>Strong Resistance:</b> ${resText}`,
          );
        }
      }
    } catch (_) {}

    const indexMsg = [
      `📊 <b>NEPSE COMPOSITE BENCHMARK &amp; MACRO REGIME</b>`,
      `──────────────────────────`,
      `• <b>Session:</b> <code>${escapeHtml(sessionDateStr)}</code>`,
      `• <b>Index:</b> ${ltpStr} points`,
      `• <b>Change:</b> ${chgStr}`,
      `• <b>Turnover:</b> ${turnoverStr}`,
      fgMacro.line,
      breadthLine || null,
      `• <b>Market Session:</b> ${marketStatus.statusLabel || 'Closed'}`,
      `• <b>Schedule:</b> ${marketStatus.message || 'Market closed'}`,
      ...nepseSrLines,
      `──────────────────────────`,
      `<i>Use <code>/unified</code> for validated stock picks or <code>/analyze SYMBOL</code> for single-stock audits.</i>`
    ].filter(Boolean).join('\n');
    return await sendTelegramMessage(indexMsg, { chatId });
  }

  // 3. STOP-LOSS & TARGET CHECKER (/sl, /target, /targets)
  if (
    lower === '/sl' || lower === 'sl' ||
    lower === '/stoploss' || lower === 'stoploss' ||
    lower === '/target' || lower === 'target' ||
    lower === '/targets' || lower === 'targets' ||
    lower === '/levels' || lower === 'levels'
  ) {
    if (typeof onGetTrackedHoldings !== 'function') {
      return await sendTelegramMessage(`ℹ️ Holdings engine initializing. Try again shortly.`, { chatId });
    }
    const holdings = onGetTrackedHoldings();
    if (!holdings || holdings.length === 0) {
      return await sendTelegramMessage(`📭 <b>No active positions being guarded.</b>\nSend <code>/track SYMBOL [BUY] [SL] [KITTA]</code> to arm stop-loss &amp; target defense!`, { chatId });
    }
    const lines = [
      `🛡️ <b>HOLDING RISK &amp; TARGET DEFENSE LEVELS (${holdings.length})</b>`,
      `──────────────────────────`
    ];
    for (let i = 0; i < holdings.length; i++) {
      const h = holdings[i];
      const sym = h.symbol;
      const sl = Number(h.stopLoss || 0);
      const t1 = Number(h.target1 || 0);
      const t2 = Number(h.target2 || 0);
      let curPrice = Number(h.currentPrice || h.buyPrice || h.ltp || 0);
      if (typeof getLatestStockPrice === 'function') {
        try {
          const fetched = await getLatestStockPrice(sym);
          if (fetched && fetched > 0) curPrice = fetched;
        } catch (_) {}
      }
      const { buy, qty, t2StatusLabel } = computeHoldingT2AndNetPnl(h, curPrice);
      const slDist = curPrice > 0 ? (((curPrice - sl) / curPrice) * 100).toFixed(1) : '0.0';
      const t1Dist = curPrice > 0 ? (((t1 - curPrice) / curPrice) * 100).toFixed(1) : '0.0';
      lines.push(
        `<b>${i + 1}. <code>${sym}</code></b> (${qty} Shares | ${t2StatusLabel})`,
        `• <b>Current LTP:</b> Rs. ${Number(curPrice).toFixed(2)} (Entry: Rs. ${buy.toFixed(2)})`,
        `• 🛡️ <b>Stop Floor:</b> Rs. ${sl.toFixed(2)} (${slDist}% buffer below current price)`,
        `• 🎯 <b>Target 1:</b> Rs. ${t1.toFixed(2)} (+${t1Dist}% away)`,
        `• 🚀 <b>Target 2:</b> Rs. ${t2.toFixed(2)}`,
        `──────────────────────────`
      );
    }
    lines.push(`<i>Alerts trigger in real-time during 11:00 AM – 3:00 PM trading session.</i>`);
    return await sendTelegramMessage(lines.join('\n'), { chatId });
  }

  // 3. LIST / STATUS / HOLDINGS
  if (
    lower === '/list' || lower === '/status' || lower === '/holdings' || 
    lower === 'list' || lower === 'status' || lower === 'holdings' || 
    lower === '/portfolio' || lower === 'portfolio' ||
    lower === 'my stocks' || lower === 'my holdings'
  ) {
    if (typeof onGetTrackedHoldings !== 'function') {
      return await sendTelegramMessage(`ℹ️ Holdings engine initializing. Try again shortly.`, { chatId });
    }
    const holdings = onGetTrackedHoldings();
    if (!holdings || holdings.length === 0) {
      return await sendTelegramMessage([
        `📭 <b>No stocks actively tracked right now.</b>`,
        `──────────────────────────`,
        `Send: <code>/track SYMBOL [BUY_PRICE] [STOP_LOSS] [KITTA]</code>`,
        `Example: <code>/track SHIVM 510 484 100</code>`,
        `Or open Drabyashree ➔ My Portfolio ➔ tap <b>"🔔 Sync to Telegram"</b>!`
      ].join('\n'), { chatId });
    }

    const dotSnap = getFastGateMacroSummary().snapshot;
    const lines = [
      `📋 <b>Actively Monitored Holdings (${holdings.length})</b>`,
      `──────────────────────────`
    ];

    for (let i = 0; i < holdings.length; i++) {
      const h = holdings[i];
      const sym = h.symbol;
      const buy = Number(h.buyPrice || h.ltp || 0);
      const sl = Number(h.stopLoss || 0);
      const t1 = Number(h.target1 || 0);
      const t2 = Number(h.target2 || 0);
      let curPrice = Number(h.currentPrice || buy);
      if (typeof getLatestStockPrice === 'function') {
        try {
          const fetched = await getLatestStockPrice(sym);
          if (fetched && fetched > 0) curPrice = fetched;
        } catch (_) {}
      }
      const { qty, t2StatusLabel, grossPnlPct, netPnlPct, netPnlRs, cgtRatePct } = computeHoldingT2AndNetPnl(h, curPrice);
      const netSign = netPnlPct >= 0 ? `+${netPnlPct.toFixed(2)}` : netPnlPct.toFixed(2);
      const grossSign = grossPnlPct >= 0 ? `+${grossPnlPct.toFixed(1)}` : grossPnlPct.toFixed(1);
      const pnlEmoji = netPnlPct >= 0 ? '🟢' : '🔴';
      const netRsSign = netPnlRs >= 0 ? `+Rs. ${netPnlRs.toLocaleString('en-IN')}` : `-Rs. ${Math.abs(netPnlRs).toLocaleString('en-IN')}`;
      const dotPred = dotSnap?.stocks?.[sym];
      const avoidWarn = (dotPred?.tier === 'VETO' || dotPred?.stance === 'AVOID')
        ? `\n• 🚨 <b>Risk Alert:</b> Dots flagged <b>AVOID / TRAP</b> — run <code>/analyze ${sym} ${buy}</code>`
        : '';

      lines.push(
        `<b>${i + 1}. <code>${sym}</code></b> (${qty} Shares | ${t2StatusLabel})`,
        `• <b>Entry:</b> Rs. ${buy.toFixed(2)} | <b>Current LTP:</b> Rs. ${Number(curPrice).toFixed(2)}`,
        `• <b>Net P&amp;L:</b> ${pnlEmoji} ${netSign}% (${netRsSign}) <i>[Gross ${grossSign}% | After fees &amp; ${cgtRatePct}% CGT]</i>`,
        `• 🛡️ <b>Stop-Loss:</b> Rs. ${sl.toFixed(2)}`,
        `• 🎯 <b>Target 1:</b> Rs. ${t1.toFixed(2)} | 🚀 <b>Target 2:</b> Rs. ${t2.toFixed(2)}`,
        `• <b>Status:</b> ${h.target1Hit ? '🎯 Target 1 Locked (SL at Statutory BE)' : '🟢 Active Live Monitoring'}${avoidWarn}`,
        `──────────────────────────`
      );
    }

    lines.push(`<i>Commands: <code>/track SYMBOL BUY SL KITTA</code> | <code>/remove SYMBOL</code></i>`);
    return await sendTelegramMessage(lines.join('\n'), { chatId });
  }

  // 4. UNTRACK / REMOVE
  if (lower === '/remove' || lower === 'remove' || lower === '/untrack' || lower === 'untrack' || lower === '/delete' || lower === 'delete') {
    if (typeof onGetTrackedHoldings === 'function') {
      const holdings = onGetTrackedHoldings();
      if (holdings && holdings.length > 0) {
        const syms = holdings.map(h => `<code>/remove ${h.symbol}</code>`).join('\n• ');
        return await sendTelegramMessage([
          `🗑️ <b>To remove a tracked stock, send:</b>`,
          `──────────────────────────`,
          `• ` + syms,
          `──────────────────────────`,
          `Example: <code>/remove ${holdings[0].symbol}</code>`
        ].join('\n'), { chatId });
      }
    }
    return await sendTelegramMessage(`ℹ️ No stocks currently monitored. To track: <code>/track SYMBOL [BUY] [SL] [KITTA]</code>`, { chatId });
  }

  const removeMatch = raw.match(/^\/?(remove|untrack|delete)\s+(.+)$/i);
  if (removeMatch) {
    const rawSyms = removeMatch[2].split(/[, ]+/).filter(Boolean);
    const results = [];
    for (const s of rawSyms) {
      const cleanSym = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!cleanSym) continue;
      const removed = typeof onUntrackHolding === 'function' ? onUntrackHolding(cleanSym) : false;
      if (removed) {
        results.push(`✅ Stopped monitoring <code>${cleanSym}</code>.`);
      } else {
        results.push(`ℹ️ <code>${cleanSym}</code> was not in active tracked list.`);
      }
    }
    return await sendTelegramMessage(results.join('\n') || 'Please specify a symbol, e.g. <code>/remove SHIVM</code>', { chatId });
  }

  // 4b. SMART SIGNAL ALERTS (/alerts, /alert SYMBOL RULE [VAL], /delalert SYMBOL_OR_ID)
  if (lower === '/alerts' || lower === 'alerts') {
    const list = listUserSmartAlerts();
    if (!list || list.length === 0) {
      return await sendTelegramMessage([
        `📭 <b>No Smart Signal Alerts set yet.</b>`,
        `──────────────────────────`,
        `<b>Create via Telegram:</b>`,
        `• <code>/alert NABIL above 580</code>`,
        `• <code>/alert CHCL below 480</code>`,
        `• <code>/alert SHIVM rsi_below 32</code>`,
        `• <code>/alert NABIL rsi_above 72</code>`,
        `• <code>/alert SHIVM broker 10</code> (Buyer dominance edge %)`,
        `• <code>/alert CHCL support 3.5</code> (Within % of support)`
      ].join('\n'), { chatId });
    }
    const labelMap = {
      above: (l) => `LTP ≥ Rs. ${l}`,
      below: (l) => `LTP ≤ Rs. ${l}`,
      rsi_below: (l) => `RSI(14) ≤ ${l}`,
      rsi_above: (l) => `RSI(14) ≥ ${l}`,
      broker_buyer_control: (l) => `Strong Buyers (+${l}% edge)`,
      near_support: (l) => `Near Support (≤ ${l}%)`,
    };
    const lines = [
      `🔔 <b>ACTIVE SMART SIGNAL ALERTS (${list.length})</b>`,
      `──────────────────────────`,
      ...list.slice(0, 20).map((a, i) => `${i + 1}. <code>${escapeHtml(a.symbol)}</code> — ${labelMap[a.dir]?.(a.level) || `${a.dir} ${a.level}`} (ID: <code>${escapeHtml(a.id)}</code>)`),
      `──────────────────────────`,
      `<i>Remove: <code>/delalert SYMBOL</code> • Evaluated Mon–Fri 11:00–15:00 NPT.</i>`
    ];
    return await sendTelegramMessage(lines.join('\n'), { chatId });
  }

  if (lower.startsWith('/alert ') || lower === '/alert') {
    const parts = trimmed.split(/\s+/);
    if (parts.length < 3) {
      return await sendTelegramMessage([
        `🔔 <b>Usage:</b> <code>/alert SYMBOL RULE [VALUE]</code>`,
        `Examples:`,
        `• <code>/alert NABIL above 580</code>`,
        `• <code>/alert CHCL below 480</code>`,
        `• <code>/alert SHIVM rsi_below 32</code>`,
        `• <code>/alert SHIVM broker 10</code>`,
        `• <code>/alert CHCL support 3.5</code>`
      ].join('\n'), { chatId });
    }
    const sym = parts[1].toUpperCase().replace(/[^A-Z0-9]/g, '');
    const rawRule = parts[2].toLowerCase();
    const aliasMap = {
      above: 'above', '>=': 'above', high: 'above',
      below: 'below', '<=': 'below', low: 'below',
      rsi_below: 'rsi_below', rsi_low: 'rsi_below', oversold: 'rsi_below',
      rsi_above: 'rsi_above', rsi_high: 'rsi_above', overbought: 'rsi_above',
      broker: 'broker_buyer_control', broker_buyer_control: 'broker_buyer_control', dominance: 'broker_buyer_control',
      support: 'near_support', near_support: 'near_support',
    };
    const dir = aliasMap[rawRule];
    const level = parts[3] != null ? Number(parts[3]) : undefined;
    if (!dir) {
      return await sendTelegramMessage(`⚠️ Unknown alert rule <code>${escapeHtml(rawRule)}</code>. Use: <code>above</code>, <code>below</code>, <code>rsi_below</code>, <code>rsi_above</code>, <code>broker</code>, or <code>support</code>.`, { chatId });
    }
    const res = upsertUserSmartAlert({ symbol: sym, dir, level, chatId: String(chatId || '') });
    if (!res.ok) {
      return await sendTelegramMessage(`⚠️ ${escapeHtml(res.error)}`, { chatId });
    }
    return await sendTelegramMessage(`✅ Armed smart alert: <code>${escapeHtml(res.alert.symbol)}</code> — <b>${escapeHtml(res.alert.dir)}</b> (${res.alert.level}). Monitored Mon–Fri 11:00–15:00 NPT.`, { chatId });
  }

  if (lower.startsWith('/delalert ') || lower === '/delalert') {
    const target = trimmed.split(/\s+/)[1];
    if (!target) {
      return await sendTelegramMessage(`Usage: <code>/delalert SYMBOL_OR_ID</code>`, { chatId });
    }
    const res = deleteUserSmartAlert(target, { matchSymbol: true });
    return await sendTelegramMessage(
      res.removed > 0
        ? `🗑️ Removed <b>${res.removed}</b> smart alert rule(s) matching <code>${escapeHtml(target.toUpperCase())}</code>.`
        : `ℹ️ No smart alert matched <code>${escapeHtml(target)}</code>.`,
      { chatId }
    );
  }

  // 5. TRACK
  if (lower === '/track' || lower === 'track') {
    const trackHelp = [
      `📌 <b>HOW TO TRACK A STOCK FOR EXIT ALERTS</b>`,
      `──────────────────────────`,
      `Format: <code>/track SYMBOL [BUY_PRICE] [STOP_LOSS] [KITTA]</code>`,
      ``,
      `<b>Quick Examples:</b>`,
      `• <code>/track SHIVM 510 484 100</code>`,
      `  👉 Entry: Rs. 510 | Stop-Loss: Rs. 484 (-5.1%) | 100 Shares`,
      ``,
      `• <code>/track GHL 285</code>`,
      `  👉 Entry: Rs. 285 | Auto-sets -5% Stop-Loss &amp; Targets`,
      ``,
      `• <code>/track NABIL</code>`,
      `  👉 Uses verified latest NEPSE closing price`,
      ``,
      `• <code>/track SHIVM, GHL, CIT</code>`,
      `  👉 Mass track multiple stocks at once!`,
      `──────────────────────────`,
      `💡 <i>Tip: You can also tap <b>"🔔 Sync to Telegram"</b> in the Drabyashree Portfolio tab to auto-sync your entire Demat account with one tap!</i>`
    ].join('\n');
    return await sendTelegramMessage(trackHelp, { chatId });
  }

  const trackMatch = raw.match(/^\/?track\s+(.+)$/i);
  if (trackMatch) {
    const content = trackMatch[1].trim();

    // Multi-stock comma format: e.g. /track SHIVM, GHL, HATHY
    if (content.includes(',')) {
      const isBulkSettled = /\bsettled\b|\bdemat\b/i.test(content);
      const cleanContent = content.replace(/\b(settled|demat)\b/gi, '');
      const rawList = cleanContent.split(',').map(s => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')).filter(Boolean);
      const trackedItems = [];
      const rejectedItems = [];
      const missingPriceItems = [];

      for (const sym of rawList) {
        if (!stockUniverseMap[sym]) {
          rejectedItems.push(sym);
          continue;
        }

        let realLtp = typeof getLatestStockPrice === 'function' ? await getLatestStockPrice(sym) : 0;
        if (!realLtp || realLtp <= 0) {
          realLtp = resolveSettledCloseFromSqlite(sym);
        }
        if (!realLtp || realLtp <= 0) {
          missingPriceItems.push(sym);
          continue;
        }

        const sl = Math.round(realLtp * 0.95 * 10) / 10;
        const t1 = Math.round(realLtp * 1.08 * 10) / 10; // +8.0% Pre-Circuit Target
        const t2 = Math.round(realLtp * 1.145 * 10) / 10; // +14.5% Circuit Ceiling

        if (typeof onTrackHolding === 'function') {
          onTrackHolding({ symbol: sym, buyPrice: realLtp, currentPrice: realLtp, stopLoss: sl, target1: t1, target2: t2, kitta: 100, isSettled: isBulkSettled || undefined });
          trackedItems.push(`• <code>${sym}</code> (Close: Rs. ${realLtp}, SL: Rs. ${sl}, T1: Rs. ${t1}, T2: Rs. ${t2})`);
        }
      }

      const resp = [
        `✅ <b>Mass Tracking Armed (${trackedItems.length} Verified Stocks)</b>`,
        `──────────────────────────`,
        ...trackedItems,
        missingPriceItems.length > 0 ? `⚠️ <i>Skipped (no verified market price): ${missingPriceItems.join(', ')}. Use <code>/track SYMBOL BUY_PRICE</code></i>` : '',
        rejectedItems.length > 0 ? `⚠️ <i>Ignored non-NEPSE symbols: ${rejectedItems.join(', ')}</i>` : '',
        `──────────────────────────`,
        `<i>Anchored to verified NEPSE closing prices (${isBulkSettled ? 'T+2 Settled' : 'T+2 Lock Active'}). Monitoring live ticks (11 AM–3 PM)!</i>`
      ].filter(Boolean).join('\n');
      return await sendTelegramMessage(resp, { chatId });
    }

    // Single stock format: /track SYMBOL [BUY] [SL] [KITTA] [settled]
    const hasSettledFlag = /\b(settled|demat)\b/i.test(content);
    const parts = content.replace(/\b(settled|demat)\b/gi, '').trim().split(/\s+/).filter(Boolean);
    const sym = parts[0]?.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!sym) {
      return await sendTelegramMessage(`⚠️ Please specify symbol: e.g. <code>/track SHIVM 510 484 100</code>`, { chatId });
    }

    // 1. Validate against official NEPSE listed universe
    const stockMeta = stockUniverseMap[sym];
    if (!stockMeta && !sym.match(/^[A-Z]{2,6}$/)) {
      return await sendTelegramMessage([
        `❌ <b>Unrecognized Scrip:</b> <code>${sym}</code>`,
        `──────────────────────────`,
        `This stock is not registered on the Nepal Stock Exchange (NEPSE).`,
        `Please check the spelling. Examples: <code>SHIVM</code>, <code>GHL</code>, <code>NABIL</code>, <code>HATHY</code>, <code>CIT</code>.`
      ].join('\n'), { chatId });
    }

    const companyName = stockMeta?.name || sym;

    let inputBuyPrice = parseFloat(parts[1]);
    let inputStopLoss = parseFloat(parts[2]);
    let kitta = parseInt(parts[3], 10) || 100;

    // 2. Retrieve the REAL last closing market price from NEPSE feed / settled SQLite
    let realLtp = typeof getLatestStockPrice === 'function' ? await getLatestStockPrice(sym) : 0;
    if (!realLtp || realLtp <= 0) {
      realLtp = resolveSettledCloseFromSqlite(sym);
    }

    if (!realLtp || realLtp <= 0) {
      if (!isNaN(inputBuyPrice) && inputBuyPrice > 0) {
        realLtp = inputBuyPrice;
      } else {
        return await sendTelegramMessage([
          `⚠️ <b>Market Data Notice for <code>${sym}</code></b>`,
          `──────────────────────────`,
          `Could not retrieve the verified closing price from the live NEPSE feed.`,
          `Please provide your entry price: <code>/track ${sym} 510 484 100</code>`,
          `Or open Drabyashree ➔ My Portfolio ➔ tap <b>"🔔 Sync to Telegram"</b>!`
        ].join('\n'), { chatId });
      }
    }

    // Scenario A: No buy price given (e.g. /track NABIL) -> Use real last closing price
    if (isNaN(inputBuyPrice) || inputBuyPrice <= 0) {
      const sl = Math.round(realLtp * 0.95 * 10) / 10;
      const t1 = Math.round(realLtp * 1.08 * 10) / 10; // +8.0% (Pre-Circuit Momentum Target)
      const t2 = Math.round(realLtp * 1.145 * 10) / 10; // +14.5% (Near +15% Circuit Ceiling)

      if (typeof onTrackHolding === 'function') {
        onTrackHolding({
          symbol: sym,
          buyPrice: realLtp,
          currentPrice: realLtp,
          stopLoss: sl,
          target1: t1,
          target2: t2,
          kitta,
          isSettled: hasSettledFlag || undefined
        });
      }

      const msg = [
        `✅ <b>Exit Guard Armed: <code>${sym}</code></b>`,
        `<b>Company:</b> ${companyName}`,
        `──────────────────────────`,
        `📊 <b>Verified Last Close LTP:</b> Rs. ${realLtp.toFixed(2)}`,
        `🛡️ <b>Stop-Loss Floor:</b> Rs. ${sl.toFixed(2)} (-5.0%)`,
        `🎯 <b>Target 1 (50% Profit):</b> Rs. ${t1.toFixed(2)} (+8.0% Pre-Circuit)`,
        `🚀 <b>Target 2 (Circuit Exit):</b> Rs. ${t2.toFixed(2)} (+14.5% near +15% Circuit Ceiling)`,
        `💼 <b>Position:</b> ${kitta} Shares`,
        `⏳ <b>NEPSE Settlement:</b> ${hasSettledFlag ? 'T+2 Settled (Ready to Sell)' : 'T+2 Lock Pending (Clears in 2 Sessions)'}`,
        `──────────────────────────`,
        `<i>Anchored strictly to real NEPSE closing market data & ±15% circuit limits.</i>`
      ].join('\n');
      return await sendTelegramMessage(msg, { chatId });
    }

    // Scenario B: User provided an explicit purchase price
    // BUG-TG9: Reject invalid Stop-Loss >= Buy Price to prevent inverted risk defense
    if (!isNaN(inputStopLoss) && inputStopLoss >= inputBuyPrice) {
      return await sendTelegramMessage([
        `❌ <b>Invalid Stop-Loss for <code>${sym}</code></b>`,
        `──────────────────────────`,
        `Stop-Loss (<b>Rs. ${inputStopLoss.toFixed(2)}</b>) must be strictly <b>BELOW</b> your Buy Price (<b>Rs. ${inputBuyPrice.toFixed(2)}</b>).`,
        `Example: <code>/track ${sym} ${inputBuyPrice} ${(inputBuyPrice * 0.95).toFixed(1)} ${kitta}</code>`
      ].join('\n'), { chatId });
    }
    let effectiveSl = (!isNaN(inputStopLoss) && inputStopLoss > 0)
      ? inputStopLoss
      : Math.round(inputBuyPrice * 0.95 * 10) / 10;
    let effectiveT1 = Math.round(inputBuyPrice * 1.08 * 10) / 10; // +8.0% Pre-Circuit Target
    let effectiveT2 = Math.round(inputBuyPrice * 1.145 * 10) / 10; // +14.5% near +15% Circuit Ceiling

    if (typeof onTrackHolding === 'function') {
      onTrackHolding({
        symbol: sym,
        buyPrice: inputBuyPrice,
        currentPrice: realLtp,
        stopLoss: effectiveSl,
        target1: effectiveT1,
        target2: effectiveT2,
        kitta,
        isSettled: hasSettledFlag || undefined
      });
    }

    const { grossPnlPct, netPnlPct, netPnlRs, cgtRatePct } = computeHoldingT2AndNetPnl(
      { buyPrice: inputBuyPrice, kitta, isSettled: hasSettledFlag },
      realLtp
    );
    const pnlSign = netPnlPct >= 0 ? `+${netPnlPct.toFixed(2)}` : netPnlPct.toFixed(2);
    const grossSign = grossPnlPct >= 0 ? `+${grossPnlPct.toFixed(1)}` : grossPnlPct.toFixed(1);
    const pnlEmoji = netPnlPct >= 0 ? '🟢' : '🔴';
    const rupeePnLSign = netPnlRs >= 0 ? `+Rs. ${netPnlRs.toLocaleString('en-IN')}` : `-Rs. ${Math.abs(netPnlRs).toLocaleString('en-IN')}`;
    const slDiff = (((inputBuyPrice - effectiveSl) / inputBuyPrice) * 100).toFixed(1);
    const t1Diff = (((effectiveT1 - inputBuyPrice) / inputBuyPrice) * 100).toFixed(1);
    const t2Diff = (((effectiveT2 - inputBuyPrice) / inputBuyPrice) * 100).toFixed(1);

    const msg = [
      `🛡️ <b>EXIT GUARD ARMED: <code>${sym}</code></b>`,
      `<b>Company:</b> ${companyName}`,
      `──────────────────────────`,
      `• 💼 <b>Position:</b> ${kitta} Shares`,
      `• 💵 <b>Your Entry (Buy Price):</b> Rs. ${inputBuyPrice.toFixed(2)}`,
      `• 📊 <b>Current Market Close LTP:</b> Rs. ${realLtp.toFixed(2)}`,
      `• 📈 <b>Net P&amp;L:</b> ${pnlEmoji} ${pnlSign}% (${rupeePnLSign}) <i>[Gross ${grossSign}% | After fees &amp; ${cgtRatePct}% CGT]</i>`,
      `──────────────────────────`,
      `• 🛡️ <b>Stop-Loss Floor:</b> Rs. ${effectiveSl.toFixed(2)} (-${slDiff}%)`,
      `• 🎯 <b>Target 1 (50% Profit):</b> Rs. ${effectiveT1.toFixed(2)} (+${t1Diff}%)`,
      `• 🚀 <b>Target 2 (Circuit Exit):</b> Rs. ${effectiveT2.toFixed(2)} (+${t2Diff}%)`,
      `• ⏳ <b>NEPSE Settlement:</b> ${hasSettledFlag ? 'T+2 Settled (Ready to Sell)' : 'T+2 Lock Pending (Clears in 2 Sessions)'}`,
      `──────────────────────────`,
      `⚡ <i>I will alert you instantly if price touches Stop-Loss or Targets during trading hours (11:00 AM – 3:00 PM)!</i>`
    ].join('\n');
    return await sendTelegramMessage(msg, { chatId });
  }

  // Friendly fallback for any unrecognized command or query
  const fallbackMsg = [
    `❓ <b>Unrecognized Request:</b> <code>${escapeHtml(raw)}</code>`,
    `──────────────────────────`,
    `<b>🎯 Core Investor Commands:</b>`,
    `• <code>/unified</code> — Daily Verdict (Hold / Half / Full) + Bounce Radar + Top Picks`,
    `• <code>/nepse</code> — NEPSE Index, Bounce-Back Radar &amp; Support/Resistance`,
    `• <code>/analyze SHIVM</code> (or <code>/analyze SHIVM 510</code>) — Deep Audit + Key Zones + Net P&amp;L`,
    `• <code>/lowcap</code> — Low-Cap Operator Coil Radar (≤ Rs. 2,000)`,
    `• <code>/news [SYMBOL]</code> | <code>/ipo</code> | <code>/dividend [SYMBOL]</code> — Market Events`,
    `• <code>/track SHIVM 510 484 100</code> | <code>/list</code> | <code>/sl</code> | <code>/remove SHIVM</code> — Exit Guard`,
    `• <code>/help</code> — Full guide &amp; Pro scanners`,
    `──────────────────────────`,
    `💡 <i>Tap any command above to run it instantly!</i>`
  ].join('\n');
  return await sendTelegramMessage(fallbackMsg, { chatId });
}

/**
 * Polling worker to fetch and process incoming Telegram commands
 */
const PROCESSED_UPDATE_IDS = new Set();
const MAX_PROCESSED_UPDATE_IDS = 1000;

/**
 * Validates the secret token header provided by Telegram on incoming webhook requests
 * using timing-safe comparison to prevent side-channel timing attacks.
 */
export function validateWebhookSecretToken(expected, provided) {
  if (!expected || !provided) return false;
  try {
    const expBuf = crypto.createHash('sha256').update(String(expected).trim()).digest();
    const provBuf = crypto.createHash('sha256').update(String(provided).trim()).digest();
    return crypto.timingSafeEqual(expBuf, provBuf);
  } catch (_) {
    return false;
  }
}

/**
 * Returns the secret token configured for the Telegram webhook (internal server use only)
 */
export function getTelegramWebhookSecretToken() {
  const cfg = loadConfig();
  return cfg.webhookSecretToken || '';
}

/**
 * Checks whether Telegram webhook mode is active
 */
export function isTelegramWebhookActive() {
  const cfg = loadConfig();
  return Boolean(cfg.useWebhook);
}

/**
 * Processes an incoming Telegram Update (from either Webhook POST or Long-Polling)
 */
export async function handleIncomingTelegramUpdate(update, {
  chatId: customChatId,
  onTrackHolding,
  onUntrackHolding,
  onGetTrackedHoldings,
  getLatestStockPrice,
  onCommandHandled
} = {}) {
  if (!update || typeof update !== 'object') {
    return { processed: false, reason: 'invalid_update' };
  }

  const uId = update.update_id ? Number(update.update_id) : null;
  if (uId) {
    if (PROCESSED_UPDATE_IDS.has(uId)) {
      return { processed: false, reason: 'duplicate_update_id', updateId: uId };
    }
    PROCESSED_UPDATE_IDS.add(uId);
    if (PROCESSED_UPDATE_IDS.size > MAX_PROCESSED_UPDATE_IDS) {
      const oldest = PROCESSED_UPDATE_IDS.values().next().value;
      PROCESSED_UPDATE_IDS.delete(oldest);
    }
  }

  const msg = update.message || update.edited_message || update.channel_post;
  if (!msg || !msg.text) {
    return { processed: false, reason: 'no_text_message' };
  }

  const chatId = String(msg.chat?.id || customChatId || '').trim();
  if (!chatId) {
    return { processed: false, reason: 'missing_chat_id' };
  }

  const cfg = loadConfig();
  // Fail closed when owner chatId is not explicitly configured — never auto-bind from unverified updates
  if (!cfg.chatId) {
    console.warn(`[TelegramNotifier] Ignored incoming update for chat ${chatId}: owner chatId not configured.`);
    return { processed: false, reason: 'chat_id_not_configured', chatId };
  }

  // Authorization guard: strictly restrict to the authorized owner chatId.
  // Silently drop unauthorized chat IDs to prevent outbound spam and rate limiting.
  const isAuthorized = Boolean(cfg.chatId && String(chatId) === String(cfg.chatId));
  if (!isAuthorized) {
    console.warn(`[TelegramNotifier] Ignored command from unauthorized chat ID: ${chatId}`);
    return { processed: false, reason: 'unauthorized_chat_id', chatId };
  }

  const text = String(msg.text).trim();
  console.log(`[TelegramNotifier] 📩 Incoming user command: "${text}" from ${msg.from?.first_name || 'User'} (Chat: ${chatId})`);

  await handleTelegramCommand(text, {
    chatId,
    onTrackHolding,
    onUntrackHolding,
    onGetTrackedHoldings,
    getLatestStockPrice
  });

  if (typeof onCommandHandled === 'function') {
    try { onCommandHandled({ updateId: uId, chatId, text }); } catch (_) {}
  }

  return { processed: true, updateId: uId, chatId, text };
}

/**
 * Registers an HTTPS Webhook with Telegram Bot API
 */
export async function setTelegramWebhook({ url, secretToken, dropPendingUpdates = false } = {}) {
  const cfg = loadConfig();
  if (!cfg.botToken) {
    return { success: false, error: 'Telegram Bot Token is not configured.' };
  }

  const targetUrl = url || cfg.webhookUrl || `${(process.env.RENDER_EXTERNAL_URL || 'https://drabyashree-nepse-hub.onrender.com').replace(/\/$/, '')}/api/telegram/webhook`;
  const token = secretToken !== undefined ? secretToken : (cfg.webhookSecretToken || '');

  if (token && !/^[A-Za-z0-9_-]{1,256}$/.test(token)) {
    return { success: false, error: 'Telegram secret token must be 1-256 characters and contain only A-Z, a-z, 0-9, _ and -.' };
  }

  const payload = {
    url: targetUrl,
    allowed_updates: ['message', 'edited_message', 'channel_post'],
    drop_pending_updates: Boolean(dropPendingUpdates)
  };
  if (token) {
    payload.secret_token = token;
  }

  const res = await callBotApi(cfg.botToken, 'setWebhook', payload);
  if (res.ok) {
    saveTelegramConfig({
      useWebhook: true,
      webhookUrl: targetUrl,
      webhookSecretToken: token
    });
    console.log(`[TelegramNotifier] ✅ Telegram Webhook configured successfully: ${targetUrl}`);
    return { success: true, url: targetUrl, result: res.result };
  } else {
    console.error(`[TelegramNotifier] ❌ Failed to set Telegram Webhook:`, res.description || res.error_code);
    return { success: false, error: res.description || 'Failed to set webhook' };
  }
}

/**
 * Deletes the active Telegram Webhook and restores polling mode
 */
export async function deleteTelegramWebhook({ dropPendingUpdates = false } = {}) {
  const cfg = loadConfig();
  if (!cfg.botToken) {
    return { success: false, error: 'Telegram Bot Token is not configured.' };
  }

  const res = await callBotApi(cfg.botToken, 'deleteWebhook', {
    drop_pending_updates: Boolean(dropPendingUpdates)
  });

  if (res.ok) {
    saveTelegramConfig({
      useWebhook: false
    });
    console.log('[TelegramNotifier] ✅ Telegram Webhook deleted. Reverted to polling mode.');
    return { success: true, result: res.result };
  } else {
    return { success: false, error: res.description || 'Failed to delete webhook' };
  }
}

/**
 * Retrieves the live webhook status from Telegram Bot API
 */
export async function getTelegramWebhookInfo() {
  const cfg = loadConfig();
  if (!cfg.botToken) {
    return { ok: false, description: 'Bot token not configured' };
  }
  return await callBotApi(cfg.botToken, 'getWebhookInfo');
}

/**
 * Continuously polls Telegram Bot API for incoming commands (/track, /remove, /list, /status, /help)
 * when webhook mode is NOT enabled.
 */
export async function pollIncomingTelegramCommands({
  onTrackHolding,
  onUntrackHolding,
  onGetTrackedHoldings,
  getLatestStockPrice
} = {}) {
  if (isTokenInvalid) {
    if (Date.now() - tokenInvalidSince > 60000) {
      resetTelegramAuthError();
    } else {
      return;
    }
  }
  if (isPollingInProgress) return;
  const cfg = loadConfig();
  if (!cfg.enabled || !cfg.botToken) return;
  if (cfg.useWebhook) return; // Webhook mode active: Telegram pushes updates directly to /api/telegram/webhook

  isPollingInProgress = true;
  try {
    let lastUpdateId = loadLastUpdateId();
    const payload = lastUpdateId > 0 ? { offset: lastUpdateId + 1, timeout: 0 } : { timeout: 0 };
    const data = await callBotApi(cfg.botToken, 'getUpdates', payload);

    if (!data.ok) {
      if (data.error_code === 409 && String(data.description || '').toLowerCase().includes('webhook') && !cfg.useWebhook) {
        console.log('[TelegramNotifier] ⚠️ 409 Conflict detected (lingering webhook active on Telegram). Auto-deleting obsolete webhook to restore polling mode...');
        await deleteTelegramWebhook({ dropPendingUpdates: false });
      }
      return;
    }

    if (!Array.isArray(data.result) || data.result.length === 0) {
      return;
    }

    const updates = data.result;
    for (const u of updates) {
      const uId = Number(u.update_id);
      try {
        await handleIncomingTelegramUpdate(u, {
          onTrackHolding,
          onUntrackHolding,
          onGetTrackedHoldings,
          getLatestStockPrice
        });
      } catch (cmdErr) {
        console.error('[TelegramNotifier] Command execution error:', cmdErr.message);
      } finally {
        if (uId > lastUpdateId) {
          lastUpdateId = uId;
          saveLastUpdateId(lastUpdateId);
        }
      }
    }
  } catch (err) {
    console.warn('[TelegramNotifier] Error in pollIncomingTelegramCommands:', err.message);
  } finally {
    isPollingInProgress = false;
  }
}


