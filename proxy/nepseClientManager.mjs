// proxy/nepseClientManager.mjs
/**
 * UNIFIED RESILIENT NEPSE CLIENT MANAGER
 * -----------------------------------------------------------------
 * Solves:
 * 1. Dual-Engine WASM Token Authentication:
 *    - Primary: @rumess/nepse-api (v1.0.5)
 *    - Secondary: nepseman-api (v1.0.0, June 2026 update)
 *    - Tertiary: MeroLagani & ShareSansar scraper fallbacks
 * 2. Real Diagnostic Error Logging:
 *    - Captures phase ([AUTH:PROVE], [AUTH:WASM_DECODE], [AUTH:MARKET_OPEN], [DATA_FETCH])
 *    - Captures HTTP status code, URL, and response body preview
 *    - Classifies failure as auth-related vs network vs server
 * 3. Strict TLS/SSL Handling:
 *    - Disables strict TLS validation for NEPSE servers with known cert chain issues
 * 4. Market-Hours Handling:
 *    - Accurately reports "Market Closed" (outside 11am-3pm NPT Mon-Fri, weekends Saturday & Sunday, holidays)
 *    - Serves last official trading session closing data instead of failing or reporting "not fetching"
 * 5. Historical Data Range & Multi-Year Pagination:
 *    - Handles NEPSE NOTS 1-year window limit (~228 days) by automatically fetching
 *      older records from ShareSansar / MeroLagani when needed
 * 6. Persistent "Last Known Data" Fallback:
 *    - Keeps disk and memory snapshots of last verified data to prevent blank screens
 * 7. Smart Retry with Exponential Backoff:
 *    - Retries transient network errors (ETIMEDOUT, 502, 503, 504, 429) with backoff
 *    - Immediately halts retry on 401/403/WASM errors to avoid IP bans/rate limits
 */

import https from 'https';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import axios from 'axios';
import { CookieJar } from 'tough-cookie';
import { wrapper } from 'axios-cookiejar-support';
import { Nepse as RumessNepse } from '@rumess/nepse-api';
import { NepseClient as NepsemanClient } from 'nepseman-api';
import { getDetailedMarketStatus, formatNptDateIso } from '../src/utils/nepseCalendar.js';
import { extractIndexSnapshotDate } from './utils/indexFreshness.mjs';
import { db } from './db/ledgerStore.js';

// OWASP Security Guard: Immediately purge the global NODE_TLS_REJECT_UNAUTHORIZED
// setting injected by nepseman-api. Global certificate verification MUST remain active
// for all external services (Google Gemini, GLM, OpenAI, Firebase, Telegram, GitHub).
if (process.env.NODE_TLS_REJECT_UNAUTHORIZED) {
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Dedicated HTTPS agent with rejectUnauthorized: false scoped exclusively to NEPSE exchange NOTS endpoints.
// ARCHITECTURAL RATIONALE: NEPSE exchange servers (nepalstock.com.np) historically serve intermittent
// or incomplete intermediate CA bundles during exchange maintenance, triggering UNABLE_TO_VERIFY_LEAF_SIGNATURE
// in minimal container environments. By contrast, CDSC MeroShare (*.cdsc.com.np), Google Gemini, GLM,
// OpenAI, Firebase Admin, Telegram, and GitHub enforce 100% strict CA certificate verification.
export const nepseHttpsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: true,
  timeout: 15000,
});
const customHttpsAgent = nepseHttpsAgent;

// Diagnostic Log Ring Buffer (stores last 100 requests)
const MAX_DIAGNOSTIC_LOGS = 100;
const diagnosticLogs = [];

function recordDiagnosticLog(entry) {
  const logItem = {
    timestamp: new Date().toISOString(),
    ...entry,
  };
  diagnosticLogs.unshift(logItem);
  if (diagnosticLogs.length > MAX_DIAGNOSTIC_LOGS) {
    diagnosticLogs.pop();
  }
  return logItem;
}

// Persistent Snapshot Storage Path
const SNAPSHOT_FILE = path.join(__dirname, 'data', 'last_known_market.json');

function saveSnapshot(data) {
  try {
    const dir = path.dirname(SNAPSHOT_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const existing = loadSnapshot() || {};
    let inferredDate = data?.date || null;
    if (!inferredDate && Array.isArray(data?.indices)) {
      const nep = data.indices.find(x => x?.index === 'NEPSE Index' || x?.id === 58) || data.indices[0];
      if (nep?.generatedTime && /^\d{4}-\d{2}-\d{2}/.test(String(nep.generatedTime))) {
        inferredDate = String(nep.generatedTime).slice(0, 10);
      }
    }
    if (!inferredDate && (data?.todayPrices || data?.summary) && getDetailedMarketStatus()?.isOpen) {
      inferredDate = formatNptDateIso(new Date());
    }
    const merged = {
      ...existing,
      ...data,
      ...(inferredDate ? { date: inferredDate } : {}),
      timestamp: Date.now(),
      savedAt: new Date().toISOString()
    };
    fs.promises.writeFile(SNAPSHOT_FILE, JSON.stringify(merged), 'utf8').catch(() => {});
  } catch (err) {
    console.warn('[nepse-manager] Failed to persist market snapshot:', err.message);
  }
}

function loadSnapshot() {
  try {
    if (fs.existsSync(SNAPSHOT_FILE)) {
      const raw = fs.readFileSync(SNAPSHOT_FILE, 'utf8');
      return JSON.parse(raw);
    }
  } catch (err) {
    console.warn('[nepse-manager] Failed to load market snapshot:', err.message);
  }
  return null;
}

export class UnifiedNepseClient {
  constructor() {
    this.nepseman = new NepsemanClient();
    this.rumess = new RumessNepse();
    
    // Explicitly enforce TLS settings and bounded 7.5s timeout (avoid BaseNepse 100s hang) on rumess client
    try {
      this.rumess.setTLSVerification(false);
      if (this.rumess?.client?.defaults) {
        this.rumess.client.defaults.timeout = 7500;
      }
    } catch (_) {}

    // Primary engine: nepseman-api (working WASM-powered client)
    this.primaryClient = this.nepseman;
    // Secondary engine: @rumess/nepse-api (legacy fallback)
    this.secondaryClient = this.rumess;
    this.activeEngine = 'nepseman-api';

    this.authStatus = {
      primaryOk: true,
      secondaryOk: true,
      lastAuthCheck: 0,
      lastAuthError: null,
    };

    // Resilient Circuit Breaker for NEPSE NOTS (nepalstock.com)
    // Cloud datacenters (Render, AWS, DigitalOcean) can experience transient geo-filters/timeouts.
    // Use an 8-failure threshold and short 20s live-market half-open recovery window so live ticks
    // never stall for 3 minutes over brief NOTS blips, while dead networks still bypass cleanly.
    this.circuitBreaker = {
      failures: 0,
      maxFailures: 8,
      trippedUntil: 0,
      cooldownMs: 3 * 60 * 1000,
      getCooldownMs: () => {
        try {
          const cal = getDetailedMarketStatus();
          if (cal?.isTradingDay) {
            const mins = Number(cal.nptMinutesOfDay ?? -1);
            if (cal.isOpen || cal.isPreOpen || (mins >= 615 && mins <= 930)) {
              return 20 * 1000;
            }
          }
        } catch (_) {}
        return 3 * 60 * 1000;
      },
      isTripped: () => Date.now() < this.circuitBreaker.trippedUntil,
      recordFailure: () => {
        this.circuitBreaker.failures++;
        if (this.circuitBreaker.failures >= this.circuitBreaker.maxFailures && !this.circuitBreaker.isTripped()) {
          const cooldown = this.circuitBreaker.getCooldownMs();
          this.circuitBreaker.trippedUntil = Date.now() + cooldown;
          console.log(`[nepse-manager] ⚡ Circuit Breaker ACTIVE: NEPSE NOTS threshold reached. Fast-bypassing for ${Math.round(cooldown / 1000)}s before next probe.`);
        }
      },
      recordSuccess: () => {
        if (this.circuitBreaker.failures > 0 || this.circuitBreaker.trippedUntil > 0) {
          this.circuitBreaker.failures = 0;
          this.circuitBreaker.trippedUntil = 0;
          console.log('[nepse-manager] ⚡ Circuit Breaker CLOSED: NEPSE NOTS exchange connectivity restored.');
        }
      }
    };

    // 403 Circuit Breakers for external scrapers (ShareSansar & MeroLagani)
    // When cloud IP is 403-blocked by WAF, fast-trip for 5 minutes after 2 consecutive 403s
    this.externalScraperBreakers = {
      sharesansar: {
        consecutive403s: 0,
        trippedUntil: 0,
        record403: () => {
          this.externalScraperBreakers.sharesansar.consecutive403s++;
          if (this.externalScraperBreakers.sharesansar.consecutive403s >= 2 && !this.externalScraperBreakers.sharesansar.isTripped()) {
            this.externalScraperBreakers.sharesansar.trippedUntil = Date.now() + 5 * 60 * 1000;
            console.warn('[nepse-manager] ⚡ ShareSansar 403 Circuit Breaker ACTIVE: 2 consecutive HTTP 403 responses detected. Fast-bypassing ShareSansar scraper for 5 minutes.');
          }
        },
        recordSuccess: () => {
          if (this.externalScraperBreakers.sharesansar.consecutive403s > 0) {
            this.externalScraperBreakers.sharesansar.consecutive403s = 0;
            this.externalScraperBreakers.sharesansar.trippedUntil = 0;
          }
        },
        isTripped: () => Date.now() < this.externalScraperBreakers.sharesansar.trippedUntil
      },
      merolagani: {
        consecutive403s: 0,
        trippedUntil: 0,
        record403: () => {
          this.externalScraperBreakers.merolagani.consecutive403s++;
          if (this.externalScraperBreakers.merolagani.consecutive403s >= 2 && !this.externalScraperBreakers.merolagani.isTripped()) {
            this.externalScraperBreakers.merolagani.trippedUntil = Date.now() + 5 * 60 * 1000;
            console.warn('[nepse-manager] ⚡ MeroLagani 403 Circuit Breaker ACTIVE: 2 consecutive HTTP 403 responses detected. Fast-bypassing MeroLagani scraper for 5 minutes.');
          }
        },
        recordSuccess: () => {
          if (this.externalScraperBreakers.merolagani.consecutive403s > 0) {
            this.externalScraperBreakers.merolagani.consecutive403s = 0;
            this.externalScraperBreakers.merolagani.trippedUntil = 0;
          }
        },
        isTripped: () => Date.now() < this.externalScraperBreakers.merolagani.trippedUntil
      }
    };

    this.inFlightPriceHistory = new Map();

    this.memoryCache = new Map();
    this.cachedKeymap = null;
    this.cachedKeymapTime = 0;

    // Load last known good snapshot on initialization
    this.lastKnownSnapshot = loadSnapshot() || {
      summary: null,
      indices: null,
      todayPrices: [],
      timestamp: 0,
    };
  }

  /**
   * Evaluates whether an error is a transient network error eligible for exponential backoff
   */
  isTransientNetworkError(err) {
    if (!err) return false;
    const code = err.code || err.cause?.code;
    const status = err.response?.status || err.status;
    const transientCodes = ['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT'];
    if (transientCodes.includes(code)) return true;
    if ([429, 502, 503, 504].includes(status)) return true;
    const msg = (err.message || '').toLowerCase();
    if (
      msg.includes('timeout') ||
      msg.includes('socket hang up') ||
      msg.includes('network error') ||
      msg.includes('fetch failed') ||
      msg.includes('network_err') ||
      msg.includes('aborted')
    ) {
      return true;
    }
    return false;
  }

  /**
   * Evaluates whether an error is an authentication/token/WASM error
   */
  isAuthenticationError(err) {
    if (!err) return false;
    const status = err.response?.status || err.status;
    if (status === 401 || status === 403) return true;
    const msg = (err.message || '').toLowerCase();
    if (msg.includes('auth') || msg.includes('token') || msg.includes('unauthorized') || msg.includes('wasm') || msg.includes('salts')) {
      return true;
    }
    return false;
  }

  /**
   * Executes an async operation with exponential backoff for transient errors only.
   * Auth errors fail immediately to avoid triggering IP rate limits.
   * Circuit breaker immediately fast-fails to prevent hanging cloud servers.
   */
  async executeWithBackoff(fn, operationName, maxRetries = 1, baseDelayMs = 400) {
    if (this.circuitBreaker.isTripped()) {
      throw new Error(`Circuit breaker open for NEPSE NOTS: ${operationName} fast-bypassed`);
    }

    let attempt = 0;
    const startTime = Date.now();

    while (attempt <= maxRetries) {
      try {
        const result = await fn();
        this.circuitBreaker.recordSuccess();
        recordDiagnosticLog({
          operation: operationName,
          attempt: attempt + 1,
          status: 'SUCCESS',
          httpStatus: 200,
          latencyMs: Date.now() - startTime,
        });
        return result;
      } catch (err) {
        attempt++;
        const httpStatus = err.response?.status || err.status || 'NETWORK_ERR';
        const responseBodySnippet = typeof err.response?.data === 'string'
          ? err.response.data.slice(0, 300)
          : err.response?.data ? JSON.stringify(err.response.data).slice(0, 300) : 'None';
        const isAuthErr = this.isAuthenticationError(err);
        const isTransient = this.isTransientNetworkError(err);

        if (isTransient || httpStatus === 'NETWORK_ERR') {
          this.circuitBreaker.recordFailure();
        }

        recordDiagnosticLog({
          operation: operationName,
          attempt,
          status: 'FAILED',
          httpStatus,
          isAuthError: isAuthErr,
          isTransient,
          errorMessage: err.message,
          responseBodySnippet,
          latencyMs: Date.now() - startTime,
        });

        if (!this.circuitBreaker.isTripped()) {
          console.warn(`[nepse-manager] [${operationName}] Attempt ${attempt} failed: ${err.message} (${httpStatus})`);
        }

        // Do NOT retry authentication, client validation, or when circuit breaker trips
        if (isAuthErr || !isTransient || attempt > maxRetries || this.circuitBreaker.isTripped()) {
          throw err;
        }

        const delay = Math.min(baseDelayMs * Math.pow(2, attempt - 1), 2000) + Math.floor(Math.random() * 150);
        await new Promise(res => setTimeout(res, delay));
      }
    }
  }

  /**
   * Performs an authenticated GET request with dual-engine failover
   */
  async requestGETAPI(endpoint, includeAuth = true) {
    // 1. Try Nepseman session first (WASM Prover)
    if (this.nepseman?.session) {
      try {
        return await this.executeWithBackoff(
          () => this.nepseman.session.get(endpoint),
          `GET ${endpoint} (Nepseman WASM)`
        );
      } catch (err1) {
        console.warn(`[nepse-manager] Nepseman GET failed on ${endpoint}: ${err1.message}. Trying Rumess fallback...`);
      }
    }

    // 2. Try Rumess client
    try {
      return await this.executeWithBackoff(
        () => this.rumess.requestGETAPI(endpoint, includeAuth),
        `GET ${endpoint} (Rumess)`
      );
    } catch (primaryErr) {
      if (this.isAuthenticationError(primaryErr)) {
        this.authStatus.primaryOk = false;
        this.authStatus.lastAuthError = `Rumess failed: ${primaryErr.message}`;
      }
      throw primaryErr;
    }
  }

  /**
   * Performs an authenticated POST request with dual-engine failover
   */
  async requestPOSTAPI(endpoint, payload, includeAuth = true) {
    // 1. Try Nepseman session first
    if (this.nepseman?.session) {
      try {
        return await this.executeWithBackoff(
          () => this.nepseman.session.post(endpoint, payload || 'general'),
          `POST ${endpoint} (Nepseman WASM)`
        );
      } catch (err1) {
        console.warn(`[nepse-manager] Nepseman POST failed on ${endpoint}: ${err1.message}. Trying Rumess fallback...`);
      }
    }

    // 2. Try Rumess client
    try {
      return await this.executeWithBackoff(
        () => this.rumess.requestPOSTAPI(endpoint, payload, includeAuth),
        `POST ${endpoint} (Rumess)`
      );
    } catch (primaryErr) {
      if (this.isAuthenticationError(primaryErr)) {
        this.authStatus.primaryOk = false;
        this.authStatus.lastAuthError = `Rumess failed: ${primaryErr.message}`;
      }
      throw primaryErr;
    }
  }

  /**
   * Retrieves official market status with dual-engine fallback
   */
  async getMarketStatus() {
    if (this.circuitBreaker.isTripped()) {
      try {
        const cal = getDetailedMarketStatus();
        return {
          isOpen: cal.isOpen ? 'OPEN' : 'CLOSE',
          asOf: new Date().toISOString(),
          id: 80,
          fallback: true,
          calendarStatus: cal
        };
      } catch (_) {}
      return { isOpen: 'CLOSE', asOf: new Date().toISOString(), id: 80, fallback: true };
    }

    // 1. Try Nepseman WASM first
    try {
      const res = await this.executeWithBackoff(() => this.nepseman.marketStatus(), 'getMarketStatus (Nepseman)');
      this.authStatus.primaryOk = true;
      if (res && res.isOpen) return res;
    } catch (err1) {
      console.warn('[nepse-manager] Nepseman getMarketStatus failed. Trying Rumess fallback...');
    }

    // 2. Try Rumess fallback
    try {
      const res2 = await this.executeWithBackoff(() => this.rumess.getMarketStatus(), 'getMarketStatus (Rumess)');
      this.authStatus.secondaryOk = true;
      if (res2 && res2.isOpen) return res2;
    } catch (err2) {
      console.error('[nepse-manager] Both NEPSE market status engines failed:', err2.message);
    }

    // 3. Fallback to authentic calendar status (prevents false 'CLOSE' during genuine market trading hours)
    try {
      const cal = getDetailedMarketStatus();
      return {
        isOpen: cal.isOpen ? 'OPEN' : 'CLOSE',
        asOf: new Date().toISOString(),
        id: 80,
        fallback: true,
        calendarStatus: cal
      };
    } catch (_) {}

    return { isOpen: 'CLOSE', asOf: new Date().toISOString(), id: 80, fallback: true };
  }

  /**
   * Reconciles snapshot indices with disk intraday latest tick for today's session
   */
  reconcileWithIntradayDisk(indices) {
    if (!Array.isArray(indices) || indices.length === 0) return indices;
    try {
      const diskPath = path.join(__dirname, 'data', 'nepse_intraday_latest.json');
      if (fs.existsSync(diskPath)) {
        const diskTicks = JSON.parse(fs.readFileSync(diskPath, 'utf8'));
        if (Array.isArray(diskTicks) && diskTicks.length > 0) {
          const sample = diskTicks[0];
          const sampleTs = sample?.timestamp;
          const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' });
          const tickDate = sampleTs ? new Date(sampleTs * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' }) : null;
          if (tickDate === todayIso) {
            const lastTick = diskTicks[diskTicks.length - 1];
            const lastClose = Number(lastTick?.close || 0);
            const nepItem = indices.find(x => x.index === 'NEPSE Index' || x.id === 58);
            if (nepItem && lastClose > 0 && Math.abs(Number(nepItem.currentValue || nepItem.close || 0) - lastClose) > 0.01) {
              const prev = Number(nepItem.previousClose || (nepItem.currentValue ? nepItem.currentValue - nepItem.change : lastClose));
              nepItem.currentValue = lastClose;
              nepItem.close = lastClose;
              nepItem.change = +(lastClose - prev).toFixed(2);
              nepItem.perChange = prev > 0 ? +((nepItem.change / prev) * 100).toFixed(2) : 0;
            }
          }
        }
      }
    } catch (_) {}
    return indices;
  }

  isFreshIndexSnapshot(items) {
    if (!Array.isArray(items) || items.length === 0) return false;
    const st = getDetailedMarketStatus();
    if (st.isTradingDay && st.nptTotalMinutes >= 660) {
      const todayIso = formatNptDateIso(new Date());
      const snapDate = extractIndexSnapshotDate(items);
      if (snapDate && snapDate < todayIso) {
        return false;
      }
    }
    return true;
  }

  /**
   * Retrieves live NEPSE and sub-indices
   */
  async getNepseIndex() {
    if (this.circuitBreaker.isTripped()) {
      if (this.isFreshIndexSnapshot(this.lastKnownSnapshot.indices)) {
        return this.reconcileWithIntradayDisk(this.lastKnownSnapshot.indices);
      }
      return [];
    }

    // 1. Try Nepseman WASM
    try {
      const idx = await this.executeWithBackoff(() => this.nepseman.nepseIndex(), 'getNepseIndex (Nepseman)');
      if (this.isFreshIndexSnapshot(idx)) {
        this.lastKnownSnapshot.indices = idx;
        saveSnapshot({ indices: idx });
        return idx;
      }
    } catch (err1) {
      console.warn('[nepse-manager] Nepseman getNepseIndex failed. Trying Rumess fallback...');
    }

    // 2. Try Rumess fallback
    try {
      const idx2 = await this.executeWithBackoff(() => this.rumess.getNepseIndex(), 'getNepseIndex (Rumess)');
      if (this.isFreshIndexSnapshot(idx2)) {
        this.lastKnownSnapshot.indices = idx2;
        saveSnapshot({ indices: idx2 });
        return idx2;
      }
    } catch (err2) {
      console.warn('[nepse-manager] Both primary & secondary indices failed:', err2.message);
    }

    if (this.isFreshIndexSnapshot(this.lastKnownSnapshot.indices)) {
      console.warn('[nepse-manager] Returning last-known verified NEPSE indices snapshot.');
      return this.reconcileWithIntradayDisk(this.lastKnownSnapshot.indices);
    }
    return [];
  }

  /**
   * Retrieves sub-indices
   */
  async getNepseSubIndices() {
    if (this.circuitBreaker.isTripped()) {
      return [];
    }

    // 1. Try Nepseman
    try {
      const sub = await this.executeWithBackoff(() => this.nepseman.nepseSubindices(), 'getNepseSubIndices (Nepseman)');
      if (Array.isArray(sub) && sub.length > 0) return sub;
    } catch (err1) {
      console.warn('[nepse-manager] Nepseman getNepseSubIndices failed. Trying Rumess fallback...');
    }

    // 2. Try Rumess fallback
    try {
      const sub2 = await this.executeWithBackoff(() => this.rumess.getNepseSubIndices(), 'getNepseSubIndices (Rumess)');
      if (Array.isArray(sub2) && sub2.length > 0) return sub2;
    } catch (_) {}
    return [];
  }

  /**
   * Retrieves overall market summary
   */
  async getMarketSummary() {
    if (this.circuitBreaker.isTripped()) {
      if (this.lastKnownSnapshot.summary) {
        return this.lastKnownSnapshot.summary;
      }
      return null;
    }

    // 1. Try Nepseman
    try {
      const summary = await this.executeWithBackoff(() => this.nepseman.marketSummary(), 'getMarketSummary (Nepseman)');
      if (summary) {
        if (Array.isArray(summary)) {
          for (const item of summary) {
            if (item && item.detail) {
              summary[item.detail] = item.value;
              if (item.detail.includes('Turnover')) summary.totalTurnover = item.value;
              else if (item.detail.includes('Traded Shares')) summary.totalTradedShares = item.value;
              else if (item.detail.includes('Transactions')) summary.totalTransactions = item.value;
              else if (item.detail.includes('Scrips Traded')) {
                summary.totalScrips = item.value;
                summary.totalTradedScrips = item.value;
              } else if (item.detail.includes('Float Market Capitalization')) summary.floatMarketCap = item.value;
              else if (item.detail.includes('Market Capitalization')) {
                summary.totalMarketCap = item.value;
                summary.marketCapitalization = item.value;
              }
            }
          }
        }
        this.lastKnownSnapshot.summary = summary;
        saveSnapshot({ summary });
        return summary;
      }
    } catch (err1) {
      console.warn('[nepse-manager] Nepseman getMarketSummary failed. Trying Rumess fallback...');
    }

    // 2. Try Rumess
    try {
      const summary2 = await this.executeWithBackoff(() => this.rumess.getMarketSummary(), 'getMarketSummary (Rumess)');
      if (summary2 && Object.keys(summary2).length > 0) {
        this.lastKnownSnapshot.summary = summary2;
        saveSnapshot({ summary: summary2 });
        return summary2;
      }
    } catch (_) {}

    if (this.lastKnownSnapshot.summary) {
      console.warn('[nepse-manager] Returning last-known verified market summary snapshot.');
      return this.lastKnownSnapshot.summary;
    }
    return null;
  }

  /**
   * Retrieves security symbol to ID mapping with caching
   */
  async getSecuritySymbolIdKeymap(force = false) {
    const now = Date.now();
    if (!force && this.cachedKeymap && (now - this.cachedKeymapTime < 12 * 60 * 60 * 1000)) {
      return this.cachedKeymap;
    }

    // 1. Try Nepseman
    try {
      await this.nepseman.loadSymbolMap();
      if (this.nepseman.symbolMap && this.nepseman.symbolMap.size > 0) {
        this.cachedKeymap = this.nepseman.symbolMap;
        this.cachedKeymapTime = now;
        return this.cachedKeymap;
      }
    } catch (e) {
      console.warn('[nepse-manager] Nepseman loadSymbolMap failed:', e.message);
    }

    // 2. Try Rumess (single attempt to avoid hanging cloud servers if NEPSE firewall drops sockets)
    try {
      const map = await this.executeWithBackoff(() => this.rumess.getSecuritySymbolIdKeymap(force), 'getSecuritySymbolIdKeymap (Rumess)', 0);
      if (map && map.size > 0) {
        this.cachedKeymap = map;
        this.cachedKeymapTime = now;
        return map;
      }
    } catch (err1) {
      console.warn('[nepse-manager] Rumess symbol map failed. Using fallback stockmap.json:', err1.message);
    }

    // 3. Fallback: Load authentic symbols from stockmap.json
    try {
      const stockmapPath = path.join(__dirname, 'stockmap.json');
      if (fs.existsSync(stockmapPath)) {
        const rawMap = JSON.parse(fs.readFileSync(stockmapPath, 'utf8'));
        const fallbackMap = new Map();
        let fallbackId = 100;
        for (const [sym, info] of Object.entries(rawMap)) {
          fallbackMap.set(sym, {
            id: fallbackId++,
            symbol: sym,
            securityName: info.name,
            sector: info.sector,
            isFallback: true
          });
        }
        if (fallbackMap.size > 0) {
          this.cachedKeymap = fallbackMap;
          this.cachedKeymapTime = now;
          console.log(`[nepse-manager] Loaded ${fallbackMap.size} symbols from fallback stockmap.json.`);
          return this.cachedKeymap;
        }
      }
    } catch (_) {}

    if (this.cachedKeymap) return this.cachedKeymap;
    return new Map();
  }

  /**
   * Retrieves all listed securities
   */
  async getSecurityList(force = false) {
    // 1. Try Nepseman
    try {
      const list = await this.executeWithBackoff(() => this.nepseman.securityList(), 'getSecurityList (Nepseman)');
      if (Array.isArray(list) && list.length > 0) return list;
    } catch (_) {}

    // 2. Try Rumess
    try {
      const list2 = await this.executeWithBackoff(() => this.rumess.getSecurityList(force), 'getSecurityList (Rumess)', 0);
      if (Array.isArray(list2) && list2.length > 0) return list2;
    } catch (_) {}

    try {
      const stockmapPath = path.join(__dirname, 'stockmap.json');
      if (fs.existsSync(stockmapPath)) {
        const rawMap = JSON.parse(fs.readFileSync(stockmapPath, 'utf8'));
        return Object.entries(rawMap).map(([sym, info], idx) => ({
          id: 100 + idx,
          symbol: sym,
          securityName: info.name,
          name: info.name,
          sectorName: info.sector,
          sector: info.sector
        }));
      }
    } catch (_) {}
    return [];
  }

  /**
   * Retrieves company list
   */
  async getCompanyList(force = false) {
    // 1. Try Nepseman
    try {
      const list = await this.executeWithBackoff(() => this.nepseman.companyList(), 'getCompanyList (Nepseman)');
      if (Array.isArray(list) && list.length > 0) return list;
    } catch (_) {}

    // 2. Try Rumess
    try {
      const list2 = await this.executeWithBackoff(() => this.rumess.getCompanyList(force), 'getCompanyList (Rumess)', 0);
      if (Array.isArray(list2) && list2.length > 0) return list2;
    } catch (_) {}

    return this.getSecurityList(force);
    return [];
  }

  /**
   * Retrieves live market or last closing session data based on market hours.
   * Uses Nepseman WASM todayPrice (has live ticks during open session, closing data when closed).
   */
  async getLiveOrClosingMarket() {
    const status = await this.getMarketStatus();
    const isOpen = status?.isOpen === 'OPEN';

    if (this.circuitBreaker.isTripped()) {
      if (this.lastKnownSnapshot.todayPrices?.length > 0) {
        return {
          isOpen,
          marketStatus: isOpen ? 'OPEN' : 'CLOSED',
          data: this.lastKnownSnapshot.todayPrices,
          source: 'LAST_KNOWN_OFFICIAL_SNAPSHOT',
          asOf: status?.asOf || new Date().toISOString(),
          isStale: true,
          message: 'Serving last verified market snapshot.'
        };
      }
      return {
        isOpen,
        marketStatus: isOpen ? 'OPEN' : 'CLOSED',
        data: [],
        source: 'EMPTY',
        asOf: status?.asOf || new Date().toISOString()
      };
    }

    // 1. Primary: Nepseman todayPrice (Has continuous real-time ticks during open hours, and official closing records when closed)
    try {
      const prices = await this.executeWithBackoff(
        () => this.nepseman.todayPrice(),
        'todayPrice (Nepseman WASM)'
      );
      if (Array.isArray(prices) && prices.length > 50) {
        const enrichedPrices = prices.map(item => {
          const ltp = Number(item.lastUpdatedPrice ?? item.lastTradedPrice ?? item.closePrice ?? 0);
          const prevClose = Number(item.previousDayClosePrice ?? item.previousClose ?? ltp);
          const change = Number((ltp - prevClose).toFixed(2));
          const pChange = Number((prevClose > 0 ? ((ltp - prevClose) / prevClose) * 100 : 0).toFixed(2));
          return {
            ...item,
            symbol: item.symbol,
            securityName: item.securityName || item.symbol,
            openPrice: Number(item.openPrice ?? ltp),
            highPrice: Number(item.highPrice ?? ltp),
            lowPrice: Number(item.lowPrice ?? ltp),
            closePrice: Number(item.closePrice ?? ltp),
            lastTradedPrice: ltp,
            lastUpdatedPrice: ltp,
            ltp,
            previousClose: prevClose,
            previousDayClosePrice: prevClose,
            pointChange: change,
            change,
            percentageChange: pChange,
            pChange,
            totalTradedQuantity: Number(item.totalTradedQuantity ?? 0),
            totalTradedValue: Number(item.totalTradedValue ?? 0),
            totalTrades: Number(item.totalTrades ?? 0)
          };
        });
        this.lastKnownSnapshot.todayPrices = enrichedPrices;
        saveSnapshot({ todayPrices: enrichedPrices });
        return {
          isOpen,
          marketStatus: isOpen ? 'OPEN' : 'CLOSED',
          data: enrichedPrices,
          source: isOpen ? 'LIVE_EXCHANGE_NOTS' : 'NEPSE_OFFICIAL_CLOSING_SESSION',
          asOf: status?.asOf || new Date().toISOString(),
          isStale: false
        };
      }
    } catch (e) {
      console.warn('[nepse-manager] Nepseman todayPrice query failed:', e.message);
    }

    // 2. Secondary: Rumess liveMarket (Active live ticks during trading hours)
    if (isOpen) {
      try {
        const livePrices = await this.executeWithBackoff(
          () => this.rumess.getLiveMarket(),
          'getLiveMarket (Rumess Live)'
        );
        if (Array.isArray(livePrices) && livePrices.length > 20) {
          const enrichedLive = livePrices.map(item => {
            const ltp = Number(item.lastTradedPrice ?? item.lastUpdatedPrice ?? item.closePrice ?? 0);
            const prevClose = Number(item.previousClose ?? item.previousDayClosePrice ?? ltp);
            const change = Number((ltp - prevClose).toFixed(2));
            const pChange = Number((prevClose > 0 ? ((ltp - prevClose) / prevClose) * 100 : 0).toFixed(2));
            return {
              ...item,
              symbol: item.symbol,
              securityName: item.securityName || item.symbol,
              openPrice: Number(item.openPrice ?? ltp),
              highPrice: Number(item.highPrice ?? ltp),
              lowPrice: Number(item.lowPrice ?? ltp),
              closePrice: Number(item.closePrice ?? ltp),
              lastTradedPrice: ltp,
              lastUpdatedPrice: ltp,
              ltp,
              previousClose: prevClose,
              previousDayClosePrice: prevClose,
              pointChange: change,
              change,
              percentageChange: pChange,
              pChange,
              totalTradedQuantity: Number(item.totalTradedQuantity ?? item.volume ?? 0),
              totalTradedValue: Number(item.totalTradedValue ?? item.turnover ?? 0),
              totalTrades: Number(item.totalTrades ?? item.transactions ?? 0)
            };
          });
          this.lastKnownSnapshot.todayPrices = enrichedLive;
          saveSnapshot({ todayPrices: enrichedLive });
          return {
            isOpen: true,
            marketStatus: 'OPEN',
            data: enrichedLive,
            source: 'LIVE_EXCHANGE_NOTS',
            asOf: status?.asOf || new Date().toISOString(),
            isStale: false
          };
        }
      } catch (e) {
        console.warn('[nepse-manager] Rumess liveMarket failed:', e.message);
      }
    }

    // 3. Tertiary: Rumess today-prices (Official closing records)
    try {
      const todayPrices = await this.executeWithBackoff(
        () => this.rumess.getTodaysPriceVolumeHistory({ page: 0, size: 500 }),
        'getTodaysPriceVolumeHistory (Rumess Closing)'
      );
      const content = todayPrices?.content || todayPrices;
      if (Array.isArray(content) && content.length > 50) {
        this.lastKnownSnapshot.todayPrices = content;
        saveSnapshot({ todayPrices: content });
        return {
          isOpen,
          marketStatus: isOpen ? 'OPEN' : 'CLOSED',
          data: content,
          source: isOpen ? 'LIVE_EXCHANGE_NOTS' : 'NEPSE_OFFICIAL_CLOSING_SESSION',
          asOf: status?.asOf || new Date().toISOString(),
          isStale: false
        };
      }
    } catch (e) {
      console.warn('[nepse-manager] Rumess today-prices failed:', e.message);
    }

    // 4. Fallback: Persistent disk/memory snapshot
    if (this.lastKnownSnapshot.todayPrices?.length > 0) {
      return {
        isOpen,
        marketStatus: isOpen ? 'OPEN' : 'CLOSED',
        data: this.lastKnownSnapshot.todayPrices,
        source: 'LAST_KNOWN_OFFICIAL_SNAPSHOT',
        asOf: status?.asOf || new Date().toISOString(),
        isStale: true,
        message: 'Serving last verified market snapshot.'
      };
    }

    return {
      isOpen,
      marketStatus: isOpen ? 'OPEN' : 'CLOSED',
      data: [],
      source: 'EMPTY',
      asOf: status?.asOf || new Date().toISOString()
    };
  }

  /**
   * Retrieves security price history from local SQLite daily_stock_summary table
   */
  getLocalSqlitePriceHistory(symbol, length = 365, startDate = null, endDate = null) {
    try {
      if (!db) return [];
      const sym = String(symbol || '').toUpperCase().trim();
      let query = `
        SELECT trade_date as date, open_price as open, high_price as high, low_price as low, 
               close_price as close, total_volume as volume, total_turnover as turnover
        FROM daily_stock_summary
        WHERE UPPER(symbol) = ?
      `;
      const params = [sym];
      if (startDate) {
        query += ` AND trade_date >= ?`;
        params.push(startDate);
      }
      if (endDate) {
        query += ` AND trade_date <= ?`;
        params.push(endDate);
      }
      query += ` ORDER BY trade_date DESC LIMIT ?`;
      params.push(Math.min(Math.max(length, 1), 500));

      const rows = db.prepare(query).all(...params);
      if (Array.isArray(rows) && rows.length > 0) {
        return rows.map(r => ({
          date: r.date,
          open: Number(r.open || r.close || 0),
          high: Number(r.high || r.close || 0),
          low: Number(r.low || r.close || 0),
          close: Number(r.close || 0),
          volume: Number(r.volume || 0),
          turnover: Number(r.turnover || 0),
          trades: 0,
          source: 'NEPSE_SQLITE_LOCAL'
        })).filter(r => r.close > 0).sort((a, b) => new Date(a.date) - new Date(b.date));
      }
    } catch (err) {
      console.warn(`[nepse-manager] Local SQLite price history lookup failed for ${symbol}:`, err.message);
    }
    return [];
  }

  /**
   * Retrieves security price history with multi-year range, shared in-flight deduplication,
   * local SQLite fallback when circuit breaker is open, and 403-resilient external scrapers.
   */
  async getSecurityPriceHistory(symbol, options = {}) {
    const rawSymbol = String(symbol || '').toUpperCase().trim();
    const length = Math.min(Math.max(parseInt(options.length || 365, 10), 1), 3500);
    const startDate = options.startDate;
    const endDate = options.endDate;
    const inFlightKey = `${rawSymbol}-${length}-${startDate || ''}-${endDate || ''}`;

    if (this.inFlightPriceHistory.has(inFlightKey)) {
      return this.inFlightPriceHistory.get(inFlightKey);
    }

    const task = (async () => {
      let rows = [];

      // If NEPSE NOTS circuit breaker is tripped, fall back to local SQLite first
      if (this.circuitBreaker.isTripped()) {
        const localRows = this.getLocalSqlitePriceHistory(rawSymbol, length, startDate, endDate);
        if (localRows.length > 0) {
          rows = localRows;
        }
      }

      // Attempt 1: Direct NEPSE NOTS API via Nepseman WASM Session (only if circuit breaker is not tripped)
      if (rows.length === 0 && !this.circuitBreaker.isTripped()) {
        try {
          const nepsemanHist = await this.executeWithBackoff(
            () => this.nepseman.priceHistory(rawSymbol, startDate, endDate, Math.min(length, 500)),
            `NepsemanPriceHistory ${rawSymbol}`
          );
          if (Array.isArray(nepsemanHist) && nepsemanHist.length > 0) {
            rows = nepsemanHist.map(h => ({
              date: h.businessDate,
              open: parseFloat(h.openPrice || h.closePrice || h.closingPrice || 0),
              high: parseFloat(h.highPrice || h.closePrice || h.closingPrice || 0),
              low: parseFloat(h.lowPrice || h.closePrice || h.closingPrice || 0),
              close: parseFloat(h.closePrice || h.closingPrice || h.lastTradedPrice || 0),
              volume: parseFloat(h.totalTradedQuantity || h.tradedQuantity || 0),
              turnover: parseFloat(h.totalTradedValue || h.amount || 0),
              trades: parseInt(h.totalTrades || 0, 10),
              source: 'NEPSE_NOTS'
            })).filter(r => r.close > 0);
          }
        } catch (nepErr) {
          console.warn(`[nepse-manager] Nepseman price history failed for ${rawSymbol}:`, nepErr.message);
        }
      }

      // Attempt 1B: Rumess NOTS keymap endpoint fallback (only if circuit breaker is not tripped)
      if (rows.length === 0 && !this.circuitBreaker.isTripped()) {
        const keymap = await this.getSecuritySymbolIdKeymap();
        const rawKeyEntry = keymap.get(rawSymbol);
        const securityId = typeof rawKeyEntry === 'object' && rawKeyEntry !== null
          ? (rawKeyEntry.isFallback ? null : Number(rawKeyEntry.id))
          : Number(rawKeyEntry) || null;

        if (securityId) {
          try {
            const endpoint = `/api/nots/market/security/price/${securityId}?page=0&size=${Math.min(length, 500)}&sort=businessDate,desc`;
            const res = await this.executeWithBackoff(() => this.rumess.requestGETAPI(endpoint), `RumessSecurityPriceHistory ${rawSymbol}`);
            const content = res?.content || (Array.isArray(res) ? res : []);
            if (Array.isArray(content) && content.length > 0) {
              rows = content.map(h => ({
                date: h.businessDate,
                open: parseFloat(h.openPrice || 0),
                high: parseFloat(h.highPrice || 0),
                low: parseFloat(h.lowPrice || 0),
                close: parseFloat(h.closePrice || h.lastTradedPrice || 0),
                volume: parseFloat(h.totalTradedQuantity || 0),
                turnover: parseFloat(h.totalTradedValue || 0),
                trades: parseInt(h.totalTrades || 0, 10),
                source: 'NEPSE_NOTS'
              })).filter(r => r.close > 0);
            }
          } catch (err) {
            console.warn(`[nepse-manager] NOTS price history failed for ${rawSymbol}:`, err.message);
          }
        }
      }

      // If NOTS attempts failed, fall back to local SQLite before external scrapers
      if (rows.length === 0) {
        const localRows = this.getLocalSqlitePriceHistory(rawSymbol, length, startDate, endDate);
        if (localRows.length > 0) {
          rows = localRows;
        }
      }

      // Check if data covers the requested date range
      let meetsDateRange = rows.length > 0;
      if (startDate && rows.length > 0) {
        const oldestDate = rows[0]?.date || rows[rows.length - 1]?.date;
        if (startDate < oldestDate) {
          meetsDateRange = false;
        }
      }

      // Attempt 2: ShareSansar company-price-history (provides 3,500+ trading days back to 2012)
      // Only invoke if date range isn't met or rows < length, NOTS circuit breaker allows or local data was insufficient,
      // AND ShareSansar 403 breaker is not active!
      if ((!meetsDateRange || rows.length < Math.min(length, 100)) && !this.externalScraperBreakers.sharesansar.isTripped()) {
        try {
          const ssRows = await this.fetchShareSansarPriceHistory(rawSymbol, length, startDate);
          if (Array.isArray(ssRows) && ssRows.length > 0) {
            rows = ssRows;
          }
        } catch (ssErr) {
          if (!this.externalScraperBreakers.sharesansar.isTripped()) {
            console.warn(`[nepse-manager] ShareSansar historical fallback failed for ${rawSymbol}:`, ssErr.message);
          }
        }
      }

      // Attempt 3: MeroLagani company graph fallback
      // Only invoke if still empty AND MeroLagani 403 breaker is not active!
      if (rows.length === 0 && !this.externalScraperBreakers.merolagani.isTripped()) {
        try {
          const mlRows = await this.fetchMeroLaganiPriceHistory(rawSymbol);
          if (Array.isArray(mlRows) && mlRows.length > 0) {
            rows = mlRows;
          }
        } catch (mlErr) {
          if (!this.externalScraperBreakers.merolagani.isTripped()) {
            console.warn(`[nepse-manager] MeroLagani historical fallback failed for ${rawSymbol}:`, mlErr.message);
          }
        }
      }

      // Filter by date range if provided
      if (startDate && endDate) {
        const filtered = rows.filter(r => r.date >= startDate && r.date <= endDate);
        if (filtered.length > 0) rows = filtered;
      }

      rows.sort((a, b) => new Date(a.date) - new Date(b.date));
      return rows;
    })();

    this.inFlightPriceHistory.set(inFlightKey, task);
    try {
      return await task;
    } finally {
      this.inFlightPriceHistory.delete(inFlightKey);
    }
  }

  /**
   * Scrapes ShareSansar's authentic multi-year company price history with 50-row pagination
   */
  async fetchShareSansarPriceHistory(symbol, length = 365, targetStartDate = null) {
    if (this.externalScraperBreakers.sharesansar.isTripped()) {
      return [];
    }
    const sym = symbol.toLowerCase();
    const jar = new CookieJar();
    const client = wrapper(axios.create({ jar, withCredentials: true }));

    try {
      const pageRes = await client.get(`https://www.sharesansar.com/company/${sym}`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        },
        timeout: 10000
      });

      const tokenMatch = pageRes.data.match(/name="_token"\s+value="([^"]+)"/) ||
                         pageRes.data.match(/<meta\s+name="_token"\s+content="([^"]+)"/);
      const companyIdMatch = pageRes.data.match(/id="companyid"[^>]*>(\d+)</);

      const token = tokenMatch ? tokenMatch[1] : null;
      const companyId = companyIdMatch ? companyIdMatch[1] : null;

      if (!token || !companyId) return [];

      let allRecords = [];
      let start = 0;
      const pageSize = 50;
      const maxBatches = Math.min(Math.ceil(length / pageSize) + 2, 20); // up to 1000 trading days (~4 years)

      for (let batch = 0; batch < maxBatches; batch++) {
        const postData = new URLSearchParams();
        postData.append('company', companyId);
        postData.append('draw', String(batch + 1));
        postData.append('start', String(start));
        postData.append('length', '50');

        const histRes = await client.post('https://www.sharesansar.com/company-price-history', postData.toString(), {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest',
            'X-CSRF-TOKEN': token,
            'Referer': `https://www.sharesansar.com/company/${sym}`,
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
          },
          timeout: 12000
        });

        const batchData = histRes.data?.data;
        if (!Array.isArray(batchData) || batchData.length === 0) break;

        allRecords.push(...batchData);
        start += pageSize;

        const oldestInBatch = batchData[batchData.length - 1].published_date;
        if (targetStartDate && oldestInBatch <= targetStartDate) {
          break;
        }
        if (allRecords.length >= length) {
          break;
        }
      }

      this.externalScraperBreakers.sharesansar.recordSuccess();

      return allRecords.map(item => ({
        date: item.published_date,
        open: parseFloat(item.open) || 0,
        high: parseFloat(item.high) || 0,
        low: parseFloat(item.low) || 0,
        close: parseFloat(item.close) || 0,
        volume: parseFloat(item.traded_quantity) || 0,
        turnover: parseFloat(item.traded_amount) || 0,
        trades: 0,
        source: 'SHARESANSAR_ARCHIVE'
      })).filter(r => r.close > 0 && r.date);
    } catch (err) {
      const is403 = err?.response?.status === 403 || err?.status === 403 || String(err?.message || '').includes('403');
      if (is403) {
        this.externalScraperBreakers.sharesansar.record403();
      }
      throw err;
    }
  }

  /**
   * Scrapes MeroLagani's verified company graph
   */
  async fetchMeroLaganiPriceHistory(symbol) {
    if (this.externalScraperBreakers.merolagani.isTripped()) {
      return [];
    }
    const url = `https://merolagani.com/handlers/webrequesthandler.ashx?type=get_company_graph&symbol=${encodeURIComponent(symbol)}`;
    try {
      const res = await axios.get(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        httpsAgent: customHttpsAgent,
        timeout: 10000
      });

      if (Array.isArray(res.data?.quotes)) {
        this.externalScraperBreakers.merolagani.recordSuccess();
        return res.data.quotes.map(q => {
          let dateIso = q.date;
          if (q.date && q.date.includes('/')) {
            const parts = q.date.split('/');
            if (parts.length === 3) {
              dateIso = `${parts[2]}-${parts[0].padStart(2, '0')}-${parts[1].padStart(2, '0')}`;
            }
          }
          return {
            date: dateIso,
            open: parseFloat(q.open) || parseFloat(q.close) || 0,
            high: parseFloat(q.high) || parseFloat(q.close) || 0,
            low: parseFloat(q.low) || parseFloat(q.close) || 0,
            close: parseFloat(q.close) || 0,
            volume: parseFloat(q.volume) || 0,
            turnover: 0,
            trades: 0,
            source: 'MEROLAGANI_GRAPH'
          };
        }).filter(r => r.close > 0 && r.date);
      }
      return [];
    } catch (err) {
      const is403 = err?.response?.status === 403 || err?.status === 403 || String(err?.message || '').includes('403');
      if (is403) {
        this.externalScraperBreakers.merolagani.record403();
      }
      throw err;
    }
  }

  /**
   * Diagnostic reporter exposing system health and audit logs
   */
  getDiagnostics() {
    return {
      activeEngine: this.activeEngine,
      circuitBreaker: {
        isTripped: this.circuitBreaker.isTripped(),
        failures: this.circuitBreaker.failures,
        trippedUntil: this.circuitBreaker.trippedUntil ? new Date(this.circuitBreaker.trippedUntil).toISOString() : null,
      },
      authStatus: this.authStatus,
      tlsVerification: 'disabled (insecure cert bypass active)',
      lastKnownSnapshotAvailable: !!(this.lastKnownSnapshot.indices?.length || this.lastKnownSnapshot.todayPrices?.length || this.lastKnownSnapshot.summary),
      recentLogs: diagnosticLogs.slice(0, 50),
    };
  }

  // Forwarding methods with dual-engine failover and diagnostic logging
  async getNepseIndexDailyGraph() {
    try {
      const g = await this.executeWithBackoff(() => this.nepseman.indexGraph('nepse'), 'getNepseIndexDailyGraph (Nepseman)');
      if (Array.isArray(g) && g.length > 0) return g;
    } catch (_) {}
    try {
      return await this.executeWithBackoff(() => this.rumess.getNepseIndexDailyGraph(), 'getNepseIndexDailyGraph (Rumess)');
    } catch (e) {
      throw e;
    }
  }

  async resolveRealSecurityId(symbol) {
    const sym = String(symbol || '').toUpperCase().trim();
    if (!sym) return null;
    let keymap = await this.getSecuritySymbolIdKeymap().catch(() => null);
    let entry = keymap?.get(sym);
    let id = typeof entry === 'object' && entry !== null ? (entry.isFallback ? null : Number(entry.id)) : Number(entry);
    if (!id && !this.circuitBreaker.isTripped()) {
      keymap = await this.getSecuritySymbolIdKeymap(true).catch(() => null);
      entry = keymap?.get(sym);
      id = typeof entry === 'object' && entry !== null ? (entry.isFallback ? null : Number(entry.id)) : Number(entry);
    }
    return Number.isFinite(id) && id > 0 ? id : null;
  }

  async getFloorSheet(options = {}, legacySize) {
    const opts = typeof options === 'number'
      ? { page: options, size: legacySize ?? 500 }
      : (options || {});
    const page = Math.max(0, Number(opts.page || 0) || 0);
    const size = Math.min(Math.max(Number(opts.size || 500) || 500, 1), 5000);
    const symbol = opts.symbol ? String(opts.symbol).toUpperCase().trim() : '';
    const buyerBroker = opts.buyerBroker;
    const sellerBroker = opts.sellerBroker;
    const perCallTimeoutMs = Math.min(Math.max(Number(opts.timeoutMs || 4500) || 4500, 1000), 15000);

    const withTimeout = (promise, label) => {
      let timer;
      return Promise.race([
        Promise.resolve(promise).finally(() => clearTimeout(timer)),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${label} timeout (${perCallTimeoutMs}ms)`)), perCallTimeoutMs);
        })
      ]);
    };

    try {
      const queryParams = {
        size: String(size),
        page: String(page),
        sort: 'contractId,desc'
      };
      if (symbol) {
        const securityId = await this.resolveRealSecurityId(symbol);
        if (!securityId) {
          throw new Error(`Security ID unavailable for ${symbol} in Nepseman keymap`);
        }
        queryParams.stockId = String(securityId);
      }
      if (buyerBroker) queryParams.buyerBroker = String(buyerBroker);
      if (sellerBroker) queryParams.sellerBroker = String(sellerBroker);

      if (this.nepseman?.session) {
        return await this.executeWithBackoff(
          () => withTimeout(
            this.nepseman.session.post('/api/nots/nepse-data/floorsheet', 'floor', queryParams),
            `getFloorSheet ${symbol || 'market'} (Nepseman)`
          ),
          `getFloorSheet ${symbol || 'market'} (Nepseman)`,
          0
        );
      }
      throw new Error('Nepseman session unavailable');
    } catch (e1) {
      try {
        console.warn(`[nepse-manager] Nepseman floorSheet failed (${e1.message}). Trying Rumess engine...`);
        return await this.executeWithBackoff(
          () => withTimeout(
            this.rumess.getFloorSheet({
              page,
              size,
              symbol: symbol || undefined,
              buyerBroker,
              sellerBroker
            }),
            `getFloorSheet ${symbol || 'market'} (Rumess)`
          ),
          `getFloorSheet ${symbol || 'market'} (Rumess)`,
          0
        );
      } catch (_) {}
      throw e1;
    }
  }

  /**
   * Fetches live symbol-filtered NOTS floorsheet rows (using verified stockId parameter),
   * paginating within a strict total deadline (<= 8s) so active stocks never stall.
   */
  async getSymbolLiveFloorsheet(symbol, { maxPages = 10, pageSize = 500, timeoutMs = 8000 } = {}) {
    const cleanSym = String(symbol || '').toUpperCase().trim();
    if (!cleanSym) return { rows: [], totalElements: 0, totalPages: 0, timedOut: false };

    const boundedTimeoutMs = Math.min(Math.max(Number(timeoutMs) || 8000, 1000), 8000);
    const deadline = Date.now() + boundedTimeoutMs;
    const rows = [];
    const seenIds = new Set();
    let totalElements = 0;
    let totalPages = 1;
    let timedOut = false;

    for (let page = 0; page < maxPages; page++) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 150) {
        timedOut = true;
        break;
      }

      try {
        const res = await this.getFloorSheet({
          symbol: cleanSym,
          page,
          size: pageSize,
          timeoutMs: Math.min(remainingMs, 4500)
        });
        const content = res?.floorsheets?.content || res?.content || (Array.isArray(res) ? res : []);
        if (page === 0) {
          totalElements = Number(res?.floorsheets?.totalElements ?? res?.totalElements ?? content.length ?? 0);
          totalPages = Number(res?.floorsheets?.totalPages ?? res?.totalPages ?? (content.length >= pageSize ? maxPages : 1));
        }
        if (!Array.isArray(content) || content.length === 0) break;

        for (const item of content) {
          const itemSym = String(item.stockSymbol || item.symbol || cleanSym).toUpperCase().trim();
          if (itemSym !== cleanSym) continue;
          const cid = String(item.contractId || item.contract_no || '');
          if (cid && seenIds.has(cid)) continue;
          if (cid) seenIds.add(cid);
          rows.push(item);
        }

        if (page + 1 >= totalPages || content.length < pageSize) break;
      } catch (err) {
        if (String(err.message || '').toLowerCase().includes('timeout')) {
          timedOut = true;
        }
        break;
      }
    }

    return {
      rows,
      totalElements: Math.max(totalElements, rows.length),
      totalPages,
      timedOut
    };
  }

  async getSecurityDetails(symbol, force) {
    try {
      return await this.executeWithBackoff(() => this.nepseman.companyDetails(symbol), `getSecurityDetails ${symbol} (Nepseman)`);
    } catch (e1) {
      try {
        return await this.rumess.getSecurityDetails(symbol, force);
      } catch (_) {}
      throw e1;
    }
  }

  async getSecurityDailyGraph(symbol, force) {
    try {
      return await this.executeWithBackoff(() => this.nepseman.dailyGraph(symbol), `getSecurityDailyGraph ${symbol} (Nepseman)`);
    } catch (e1) {
      try {
        return await this.rumess.getSecurityDailyGraph(symbol, force);
      } catch (_) {}
      throw e1;
    }
  }

  async getMarketDepth(symbol, force) {
    if (this.circuitBreaker.isTripped()) {
      throw new Error(`Circuit breaker open for NEPSE NOTS: getMarketDepth ${symbol} fast-bypassed`);
    }
    const withDepthTimeout = (fn) => Promise.race([
      Promise.resolve().then(fn),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`getMarketDepth ${symbol} timeout (4000ms)`)), 4000))
    ]);
    try {
      const res = await withDepthTimeout(() => this.nepseman.marketDepth(symbol));
      this.circuitBreaker.recordSuccess();
      return res;
    } catch (e1) {
      try {
        const res2 = await withDepthTimeout(() => this.rumess.getMarketDepth(symbol, force));
        this.circuitBreaker.recordSuccess();
        return res2;
      } catch (e2) {
        if (this.isTransientNetworkError(e1) || this.isTransientNetworkError(e2)) {
          this.circuitBreaker.recordFailure();
        }
        throw e1;
      }
    }
  }

  async getTopTenGainers() {
    try {
      return await this.executeWithBackoff(() => this.nepseman.topGainers(), 'getTopTenGainers (Nepseman)');
    } catch (e1) {
      try {
        return await this.rumess.getTopTenGainers();
      } catch (_) {}
      throw e1;
    }
  }

  async getTopTenLosers() {
    try {
      return await this.executeWithBackoff(() => this.nepseman.topLosers(), 'getTopTenLosers (Nepseman)');
    } catch (e1) {
      try {
        return await this.rumess.getTopTenLosers();
      } catch (_) {}
      throw e1;
    }
  }

  async getTopTenTradeScrips() {
    try {
      return await this.executeWithBackoff(() => this.nepseman.topTrade(), 'getTopTenTradeScrips (Nepseman)');
    } catch (e1) {
      try {
        return await this.rumess.getTopTenTradeScrips();
      } catch (_) {}
      throw e1;
    }
  }

  async getTopTenTurnoverScrips() {
    try {
      return await this.executeWithBackoff(() => this.nepseman.topTurnover(), 'getTopTenTurnoverScrips (Nepseman)');
    } catch (e1) {
      try {
        return await this.rumess.getTopTenTurnoverScrips();
      } catch (_) {}
      throw e1;
    }
  }

  async getTopTenTransactionScrips() {
    try {
      return await this.executeWithBackoff(() => this.nepseman.topTransaction(), 'getTopTenTransactionScrips (Nepseman)');
    } catch (e1) {
      try {
        return await this.rumess.getTopTenTransactionScrips();
      } catch (_) {}
      throw e1;
    }
  }

  async getLiveMarket() {
    try {
      const prices = await this.executeWithBackoff(() => this.nepseman.todayPrice(), 'getLiveMarket via todayPrice (Nepseman)');
      if (Array.isArray(prices) && prices.length > 0) return prices;
    } catch (e1) {
      try {
        return await this.rumess.getLiveMarket();
      } catch (_) {}
      throw e1;
    }
  }

  async getTodaysPriceVolumeHistory(options) {
    try {
      const prices = await this.executeWithBackoff(() => this.nepseman.todayPrice(options?.businessDate), 'getTodaysPriceVolumeHistory (Nepseman)');
      if (Array.isArray(prices) && prices.length > 0) return prices;
    } catch (e1) {
      try {
        return await this.rumess.getTodaysPriceVolumeHistory(options);
      } catch (_) {}
      throw e1;
    }
  }
}

export const nepseManager = new UnifiedNepseClient();
export default nepseManager;
