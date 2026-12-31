import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';
import {
  isR2Configured,
  uploadSystemJsonToR2,
  downloadSystemJsonFromR2,
} from './utils/cloudFloorsheetVault.mjs';

const { Pool } = pg;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DISPATCH_STATE_FILE = path.join(__dirname, 'data', 'telegram_dispatch_log.json');
const R2_DISPATCH_STATE_KEY = 'system/telegram_dispatch_log.json';

let pool = null;
if (process.env.DATABASE_URL) {
  try {
    let connectionString = process.env.DATABASE_URL;
    // Suppress pg v9 deprecation warning: use libpq compat or explicit sslmode
    if (connectionString && !connectionString.includes('sslmode=') && !connectionString.includes('uselibpqcompat=')) {
      connectionString += (connectionString.includes('?') ? '&' : '?') + 'uselibpqcompat=true&sslmode=require';
    } else if (connectionString && connectionString.includes('sslmode=require') && !connectionString.includes('uselibpqcompat=')) {
      connectionString = connectionString.replace('sslmode=require', 'uselibpqcompat=true&sslmode=require');
    }
    pool = new Pool({
      connectionString,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 10000,
    });
    pool.on('error', (err) => {
      console.warn('[db] PostgreSQL pool error (non-fatal):', err.message);
    });
  } catch (err) {
    console.warn('[db] Failed to create PostgreSQL pool:', err.message);
    pool = null;
  }
}

export { pool };

export const query = (text, params) => {
  if (!pool) return Promise.resolve({ rows: [] });
  return pool.query(text, params);
};

export async function ensurePushTokensTable() {
  if (!pool) return;
  try {
    await query(`
      CREATE TABLE IF NOT EXISTS push_tokens (
        token             TEXT PRIMARY KEY,
        platform          VARCHAR(50) DEFAULT 'android',
        app_version       VARCHAR(50),
        portfolio_symbols JSONB DEFAULT '[]'::jsonb,
        created_at        TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        last_seen_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_push_tokens_platform ON push_tokens(platform);
      ALTER TABLE push_tokens ADD COLUMN IF NOT EXISTS app_version VARCHAR(50);
      ALTER TABLE push_tokens ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
      ALTER TABLE push_tokens ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();
      ALTER TABLE push_tokens ADD COLUMN IF NOT EXISTS portfolio_symbols JSONB DEFAULT '[]'::jsonb;
    `);
  } catch (err) {
    console.warn('[db] ensurePushTokensTable notice:', err.message);
  }
}

export async function ensureTelegramConfigTable() {
  if (!pool) return;
  try {
    await query(`
      CREATE TABLE IF NOT EXISTS telegram_bot_config (
        id                        VARCHAR(50) PRIMARY KEY DEFAULT 'default',
        bot_token                 TEXT,
        chat_id                   VARCHAR(100),
        enabled                   BOOLEAN DEFAULT TRUE,
        is_test_server            BOOLEAN DEFAULT FALSE,
        use_webhook               BOOLEAN DEFAULT FALSE,
        webhook_url               TEXT,
        webhook_secret_token      TEXT,
        last_selection_guide_date VARCHAR(20),
        updated_at                TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
      ALTER TABLE telegram_bot_config ADD COLUMN IF NOT EXISTS use_webhook BOOLEAN DEFAULT FALSE;
      ALTER TABLE telegram_bot_config ADD COLUMN IF NOT EXISTS webhook_url TEXT;
      ALTER TABLE telegram_bot_config ADD COLUMN IF NOT EXISTS webhook_secret_token TEXT;
      ALTER TABLE telegram_bot_config ADD COLUMN IF NOT EXISTS last_selection_guide_date VARCHAR(20);
    `);
  } catch (err) {
    console.warn('[db] ensureTelegramConfigTable notice:', err.message);
  }
}

export async function getLastSelectionGuideDateFromDb() {
  if (!pool) return null;
  try {
    await ensureTelegramConfigTable();
    const res = await query(
      'SELECT last_selection_guide_date FROM telegram_bot_config WHERE id = $1',
      ['default']
    );
    return res?.rows?.[0]?.last_selection_guide_date || null;
  } catch (err) {
    console.warn('[db] getLastSelectionGuideDateFromDb notice:', err.message);
    return null;
  }
}

export async function saveLastSelectionGuideDateToDb(sessionDate) {
  if (!pool || !sessionDate) return false;
  try {
    await ensureTelegramConfigTable();
    await query(
      `INSERT INTO telegram_bot_config (id, last_selection_guide_date, updated_at)
       VALUES ('default', $1, NOW())
       ON CONFLICT (id) DO UPDATE SET
         last_selection_guide_date = EXCLUDED.last_selection_guide_date,
         updated_at = NOW();`,
      [String(sessionDate).slice(0, 20)]
    );
    return true;
  } catch (err) {
    console.warn('[db] saveLastSelectionGuideDateToDb notice:', err.message);
    return false;
  }
}

export async function getTelegramConfigFromDb() {
  if (!pool) return null;
  try {
    await ensureTelegramConfigTable();
    const res = await query('SELECT bot_token, chat_id, enabled, is_test_server, use_webhook, webhook_url, webhook_secret_token FROM telegram_bot_config WHERE id = $1', ['default']);
    if (res && res.rows && res.rows.length > 0) {
      const r = res.rows[0];
      return {
        botToken: r.bot_token,
        chatId: r.chat_id,
        enabled: r.enabled !== false,
        isTestServer: Boolean(r.is_test_server),
        useWebhook: Boolean(r.use_webhook),
        webhookUrl: r.webhook_url || '',
        webhookSecretToken: r.webhook_secret_token || ''
      };
    }
  } catch (err) {
    console.warn('[db] getTelegramConfigFromDb notice:', err.message);
  }
  return null;
}

export async function saveTelegramConfigToDb({ botToken, chatId, enabled, isTestServer, useWebhook, webhookUrl, webhookSecretToken }) {
  if (!pool) return false;
  try {
    await ensureTelegramConfigTable();
    await query(`
      INSERT INTO telegram_bot_config (id, bot_token, chat_id, enabled, is_test_server, use_webhook, webhook_url, webhook_secret_token, updated_at)
      VALUES ('default', $1, $2, COALESCE($3, TRUE), COALESCE($4, FALSE), COALESCE($5, FALSE), $6, $7, NOW())
      ON CONFLICT (id) DO UPDATE SET
        bot_token = COALESCE(EXCLUDED.bot_token, telegram_bot_config.bot_token),
        chat_id = COALESCE(EXCLUDED.chat_id, telegram_bot_config.chat_id),
        enabled = COALESCE(EXCLUDED.enabled, telegram_bot_config.enabled),
        is_test_server = COALESCE(EXCLUDED.is_test_server, telegram_bot_config.is_test_server),
        use_webhook = COALESCE(EXCLUDED.use_webhook, telegram_bot_config.use_webhook),
        webhook_url = COALESCE(EXCLUDED.webhook_url, telegram_bot_config.webhook_url),
        webhook_secret_token = COALESCE(EXCLUDED.webhook_secret_token, telegram_bot_config.webhook_secret_token),
        updated_at = NOW();
    `, [
      botToken,
      chatId,
      enabled !== undefined ? Boolean(enabled) : null,
      isTestServer !== undefined ? Boolean(isTestServer) : null,
      useWebhook !== undefined ? Boolean(useWebhook) : null,
      webhookUrl !== undefined ? webhookUrl : null,
      webhookSecretToken !== undefined ? webhookSecretToken : null
    ]);
    return true;
  } catch (err) {
    console.warn('[db] saveTelegramConfigToDb notice:', err.message);
    return false;
  }
}

let telegramDispatchLogTableReady = false;
let telegramFallbackHydrated = false;
let telegramFallbackHydratePromise = null;
const telegramDispatchFallbackMap = new Map();
let telegramFallbackTestOverrides = null;

export function setTelegramDispatchFallbackDepsForTests(overrides) {
  telegramFallbackTestOverrides = overrides && typeof overrides === 'object' ? overrides : null;
}

export function resetTelegramDispatchFallbackStateForTests() {
  telegramFallbackHydrated = false;
  telegramFallbackHydratePromise = null;
  telegramDispatchFallbackMap.clear();
}

function getDispatchFallbackConfig() {
  return {
    stateFilePath: telegramFallbackTestOverrides?.stateFilePath || DEFAULT_DISPATCH_STATE_FILE,
    isR2ConfiguredFn: telegramFallbackTestOverrides?.isR2ConfiguredFn
      || (() => process.env.NODE_ENV !== 'test' && !process.env.NODE_TEST_CONTEXT && isR2Configured()),
    downloadJsonFn: telegramFallbackTestOverrides?.downloadJsonFn || downloadSystemJsonFromR2,
    uploadJsonFn: telegramFallbackTestOverrides?.uploadJsonFn || uploadSystemJsonToR2,
  };
}

function loadLocalDispatchState(filePath) {
  try {
    if (!fs.existsSync(filePath)) return;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const entries = raw?.entries && typeof raw.entries === 'object' ? raw.entries : {};
    for (const [k, v] of Object.entries(entries)) {
      if (k && !telegramDispatchFallbackMap.has(k)) {
        telegramDispatchFallbackMap.set(k, v);
      }
    }
  } catch (_) {}
}

function buildPrunedDispatchStatePayload() {
  const sorted = Array.from(telegramDispatchFallbackMap.entries())
    .sort((a, b) => String(b[1]?.dispatchedAt || '').localeCompare(String(a[1]?.dispatchedAt || '')))
    .slice(0, 250);
  return {
    updatedAt: new Date().toISOString(),
    entries: Object.fromEntries(sorted),
  };
}

function saveLocalDispatchState(filePath, payload) {
  let tmpPath = null;
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
    tmpPath = null;
  } catch (_) {
    if (tmpPath) {
      try { fs.unlinkSync(tmpPath); } catch (_) {}
    }
  }
}

function isMissingR2ObjectReason(reason) {
  return /NoSuchKey|NotFound|not[_ ]?found|404|does not exist/i.test(String(reason || ''));
}

function mergeRemoteDispatchEntries(remote) {
  const entries = remote?.success && remote.data?.entries && typeof remote.data.entries === 'object'
    ? remote.data.entries
    : null;
  if (!entries) return false;
  for (const [k, v] of Object.entries(entries)) {
    if (!k) continue;
    const existing = telegramDispatchFallbackMap.get(k);
    if (!existing) {
      telegramDispatchFallbackMap.set(k, v);
    } else {
      const existingTs = String(existing?.dispatchedAt || '');
      const remoteTs = String(v?.dispatchedAt || '');
      if (remoteTs > existingTs) {
        telegramDispatchFallbackMap.set(k, v);
      }
    }
  }
  return true;
}

async function ensureTelegramDispatchFallbackHydrated() {
  if (telegramFallbackHydrated) return;
  if (telegramFallbackHydratePromise) return telegramFallbackHydratePromise;
  const cfg = getDispatchFallbackConfig();
  telegramFallbackHydratePromise = (async () => {
    loadLocalDispatchState(cfg.stateFilePath);
    let r2HydratedOrAbsent = true;
    if (cfg.isR2ConfiguredFn()) {
      const remote = await cfg.downloadJsonFn(R2_DISPATCH_STATE_KEY).catch((err) => ({
        success: false,
        reason: err?.message || String(err),
      }));
      if (remote?.success && mergeRemoteDispatchEntries(remote)) {
        saveLocalDispatchState(cfg.stateFilePath, buildPrunedDispatchStatePayload());
      } else if (!isMissingR2ObjectReason(remote?.reason)) {
        // Keep unlatched so transient R2 failures/timeouts retry on next call
        r2HydratedOrAbsent = false;
      }
    }
    if (r2HydratedOrAbsent) {
      telegramFallbackHydrated = true;
    }
  })().finally(() => {
    telegramFallbackHydratePromise = null;
  });
  return telegramFallbackHydratePromise;
}

export async function ensureTelegramDispatchLogTable() {
  if (!pool) return false;
  if (telegramDispatchLogTableReady) return true;
  try {
    await query(`
      CREATE TABLE IF NOT EXISTS telegram_dispatch_log (
        window_key    VARCHAR(120) PRIMARY KEY,
        window_type   VARCHAR(40),
        session_date  VARCHAR(20),
        meta          JSONB DEFAULT '{}'::jsonb,
        dispatched_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_telegram_dispatch_session ON telegram_dispatch_log(session_date);
    `);
    telegramDispatchLogTableReady = true;
    return true;
  } catch (err) {
    console.warn('[db] ensureTelegramDispatchLogTable notice:', err.message);
    return false;
  }
}

/**
 * Checks PostgreSQL (or durable local JSON + Cloudflare R2 fallback when DATABASE_URL is unset)
 * for whether a scheduled Telegram window key has already dispatched.
 */
export async function hasTelegramWindowDispatchedInDb(windowKey) {
  const cleanKey = String(windowKey || '').trim().slice(0, 120);
  if (!cleanKey) return false;
  if (!pool) {
    await ensureTelegramDispatchFallbackHydrated();
    return telegramDispatchFallbackMap.has(cleanKey);
  }
  try {
    const ready = await ensureTelegramDispatchLogTable();
    if (!ready) return false;
    const res = await query(
      'SELECT 1 FROM telegram_dispatch_log WHERE window_key = $1 LIMIT 1',
      [cleanKey]
    );
    return Boolean(res?.rows?.length);
  } catch (err) {
    console.warn('[db] hasTelegramWindowDispatchedInDb notice:', err.message);
    return false;
  }
}

/**
 * Records a scheduled Telegram window key in PostgreSQL (or local JSON + Cloudflare R2 fallback
 * when DATABASE_URL is unset) for cross-restart idempotency.
 */
export async function markTelegramWindowDispatchedInDb(windowKey, { windowType = null, sessionDate = null, meta = {} } = {}) {
  const cleanKey = String(windowKey || '').trim().slice(0, 120);
  if (!cleanKey) return false;
  if (!pool) {
    await ensureTelegramDispatchFallbackHydrated();
    const cfg = getDispatchFallbackConfig();
    const entry = {
      windowType: windowType ? String(windowType).slice(0, 40) : null,
      sessionDate: sessionDate ? String(sessionDate).slice(0, 20) : null,
      meta: meta && typeof meta === 'object' ? meta : {},
      dispatchedAt: new Date().toISOString(),
    };
    let preMergeOk = true;
    if (cfg.isR2ConfiguredFn()) {
      // Re-read & merge remote entries before uploading to avoid clobbering concurrent writers
      const remote = await cfg.downloadJsonFn(R2_DISPATCH_STATE_KEY).catch((err) => ({
        success: false,
        reason: err?.message || String(err),
      }));
      if (remote?.success) {
        mergeRemoteDispatchEntries(remote);
      } else if (!isMissingR2ObjectReason(remote?.reason)) {
        preMergeOk = false;
        console.warn('[db] markTelegramWindowDispatchedInDb R2 pre-merge failed:', remote?.reason || 'unknown');
      }
    }
    telegramDispatchFallbackMap.set(cleanKey, entry);
    const payload = buildPrunedDispatchStatePayload();
    saveLocalDispatchState(cfg.stateFilePath, payload);
    if (cfg.isR2ConfiguredFn()) {
      // Refuse blind R2 overwrite when pre-merge read failed so concurrent/existing entries are never wiped
      if (!preMergeOk) {
        console.warn('[db] markTelegramWindowDispatchedInDb skipping R2 upload to avoid overwriting unmerged remote state.');
        return false;
      }
      const uploadRes = await cfg.uploadJsonFn(R2_DISPATCH_STATE_KEY, payload).catch((err) => ({
        success: false,
        reason: err?.message || String(err),
      }));
      if (!uploadRes?.success) {
        console.warn('[db] markTelegramWindowDispatchedInDb R2 upload failed:', uploadRes?.reason || 'unknown');
        return false;
      }
    }
    return true;
  }
  try {
    const ready = await ensureTelegramDispatchLogTable();
    if (!ready) return false;
    await query(
      `INSERT INTO telegram_dispatch_log (window_key, window_type, session_date, meta, dispatched_at)
       VALUES ($1, $2, $3, $4::jsonb, NOW())
       ON CONFLICT (window_key) DO UPDATE SET
         window_type = COALESCE(EXCLUDED.window_type, telegram_dispatch_log.window_type),
         session_date = COALESCE(EXCLUDED.session_date, telegram_dispatch_log.session_date),
         meta = COALESCE(EXCLUDED.meta, telegram_dispatch_log.meta),
         dispatched_at = NOW();`,
      [
        cleanKey,
        windowType ? String(windowType).slice(0, 40) : null,
        sessionDate ? String(sessionDate).slice(0, 20) : null,
        JSON.stringify(meta && typeof meta === 'object' ? meta : {})
      ]
    );
    return true;
  } catch (err) {
    console.warn('[db] markTelegramWindowDispatchedInDb notice:', err.message);
    return false;
  }
}

export async function initDB() {
  if (!pool) {
    await ensureTelegramDispatchFallbackHydrated().catch(() => {});
    console.log('[db] PostgreSQL disabled (no DATABASE_URL configured). Using Cloudflare R2 + local JSON state fallback for Telegram dedup.');
    return;
  }
  let client;
  try {
    client = await pool.connect();
  } catch (connErr) {
    console.warn('[db] Could not connect to PostgreSQL:', connErr.message);
    return;
  }
  try {
    await client.query('BEGIN');
    
    // Security Master Directory
    await client.query(`
      CREATE TABLE IF NOT EXISTS securities (
          security_id INT PRIMARY KEY,
          symbol VARCHAR(20) UNIQUE NOT NULL,
          company_name VARCHAR(255) NOT NULL,
          sector_name VARCHAR(100) NOT NULL,
          total_listed_shares NUMERIC(18, 2),
          paid_up_value NUMERIC(10, 2) DEFAULT 100.00,
          promoter_lockin_expiry DATE,
          is_active BOOLEAN DEFAULT TRUE
      );
    `);

    // Time-Series Daily Market Summary & OHLCV
    await client.query(`
      CREATE TABLE IF NOT EXISTS daily_price_history (
          id BIGSERIAL PRIMARY KEY,
          security_id INT REFERENCES securities(security_id),
          traded_date DATE NOT NULL,
          open_price NUMERIC(12, 2),
          high_price NUMERIC(12, 2),
          low_price NUMERIC(12, 2),
          close_price NUMERIC(12, 2),
          total_volume NUMERIC(18, 2),
          total_turnover NUMERIC(20, 2),
          total_transactions INT,
          rsi_14 NUMERIC(6, 2),
          ema_20 NUMERIC(12, 2),
          ema_50 NUMERIC(12, 2),
          ema_200 NUMERIC(12, 2),
          CONSTRAINT unique_sec_date UNIQUE(security_id, traded_date)
      );

      CREATE OR REPLACE VIEW stock_price_history AS 
      SELECT 
        d.id, 
        s.symbol, 
        d.traded_date AS trade_date, 
        d.open_price, 
        d.high_price, 
        d.low_price, 
        d.close_price, 
        d.total_volume AS volume, 
        d.total_turnover, 
        d.rsi_14, 
        d.ema_20, 
        d.ema_50, 
        d.ema_200 
      FROM daily_price_history d 
      JOIN securities s ON s.security_id = d.security_id;
    `);

    // Floorsheet Execution Contracts
    await client.query(`
      CREATE TABLE IF NOT EXISTS floorsheet_transactions (
          contract_id BIGINT PRIMARY KEY,
          traded_date DATE NOT NULL,
          security_id INT REFERENCES securities(security_id),
          buyer_broker INT NOT NULL,
          seller_broker INT NOT NULL,
          quantity NUMERIC(12, 2) NOT NULL,
          rate NUMERIC(12, 2) NOT NULL,
          amount NUMERIC(18, 2) NOT NULL
      );
    `);

    // Daily Broker Accumulation Aggregates
    await client.query(`
      CREATE TABLE IF NOT EXISTS broker_daily_accumulation (
          id BIGSERIAL PRIMARY KEY,
          traded_date DATE NOT NULL,
          broker_id INT NOT NULL,
          security_id INT REFERENCES securities(security_id),
          buy_quantity NUMERIC(18, 2) DEFAULT 0,
          sell_quantity NUMERIC(18, 2) DEFAULT 0,
          net_quantity NUMERIC(18, 2) DEFAULT 0,
          buy_amount NUMERIC(20, 2) DEFAULT 0,
          sell_amount NUMERIC(20, 2) DEFAULT 0,
          net_amount NUMERIC(20, 2) DEFAULT 0,
          CONSTRAINT unique_broker_sec_date UNIQUE(traded_date, broker_id, security_id)
      );
    `);

    // Primary Market & IPO Pipeline Directory
    await client.query(`
      CREATE TABLE IF NOT EXISTS ipo_pipeline (
          id SERIAL PRIMARY KEY,
          symbol VARCHAR(20),
          company_name VARCHAR(255) NOT NULL,
          sector_name VARCHAR(100) NOT NULL,
          kitta_units NUMERIC(18, 2) NOT NULL,
          total_amount_npr NUMERIC(20, 2) NOT NULL,
          application_date DATE,
          sebon_approval_date DATE,
          issue_manager VARCHAR(255) NOT NULL,
          issue_type VARCHAR(50) DEFAULT 'IPO',
          status VARCHAR(50) DEFAULT 'Under Review'
      );
    `);

    // Corporate Actions & Dividend Register
    await client.query(`
      CREATE TABLE IF NOT EXISTS corporate_dividends (
          id SERIAL PRIMARY KEY,
          security_id INT REFERENCES securities(security_id),
          fiscal_year VARCHAR(20) NOT NULL,
          bonus_share_percent NUMERIC(8, 4) DEFAULT 0.0000,
          cash_dividend_percent NUMERIC(8, 4) DEFAULT 0.0000,
          book_close_date DATE,
          announcement_date DATE
      );
    `);

    // ─────────────────────────────────────────────────────────────
    // Prediction & Scoring Engine Tables
    // ─────────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS index_predictions (
        id                    SERIAL PRIMARY KEY,
        prediction_date       DATE NOT NULL,
        direction             VARCHAR(20) NOT NULL,
        confidence            NUMERIC(5,2) NOT NULL,
        raw_score             NUMERIC(6,3),
        contributing_factors  JSONB,
        model_version         VARCHAR(20) NOT NULL DEFAULT 'rule-v1',
        explanation           TEXT,
        actual_close          NUMERIC(10,2),
        actual_direction      VARCHAR(20),
        is_correct            BOOLEAN,
        created_at            TIMESTAMP DEFAULT NOW(),
        UNIQUE(prediction_date, model_version)
      );
      CREATE INDEX IF NOT EXISTS idx_index_predictions_date ON index_predictions(prediction_date DESC);

      CREATE TABLE IF NOT EXISTS stock_scores (
        id                    SERIAL PRIMARY KEY,
        symbol                VARCHAR(20) NOT NULL,
        score_date            DATE NOT NULL,
        ltp                   NUMERIC(10,2),
        volume_surge_ratio    NUMERIC(6,3),
        momentum_5d           NUMERIC(6,3),
        rsi_14                NUMERIC(5,2),
        macd_signal           VARCHAR(10),
        liquidity_score       NUMERIC(5,2),
        float_risk_flag       VARCHAR(20),
        obv_trend             VARCHAR(10),
        corporate_action_flag VARCHAR(30),
        composite_score       NUMERIC(5,2) NOT NULL,
        reasoning             TEXT,
        created_at            TIMESTAMP DEFAULT NOW(),
        UNIQUE(symbol, score_date)
      );
      CREATE INDEX IF NOT EXISTS idx_stock_scores_date_score ON stock_scores(score_date DESC, composite_score DESC);

      CREATE TABLE IF NOT EXISTS news_sentiment (
        id                SERIAL PRIMARY KEY,
        source            VARCHAR(50) NOT NULL,
        headline          TEXT NOT NULL,
        url               TEXT,
        published_at      TIMESTAMP,
        sentiment_score   NUMERIC(4,3),
        category          VARCHAR(30),
        related_symbols   TEXT[],
        scored_by         VARCHAR(20),
        created_at        TIMESTAMP DEFAULT NOW(),
        UNIQUE(source, headline, published_at)
      );
      CREATE INDEX IF NOT EXISTS idx_news_sentiment_published ON news_sentiment(published_at DESC);

      CREATE TABLE IF NOT EXISTS macro_indicators (
        id            SERIAL PRIMARY KEY,
        indicator     VARCHAR(40) NOT NULL,
        value         NUMERIC(10,4) NOT NULL,
        as_of_date    DATE NOT NULL,
        source        VARCHAR(50),
        created_at    TIMESTAMP DEFAULT NOW(),
        UNIQUE(indicator, as_of_date)
      );
      CREATE INDEX IF NOT EXISTS idx_macro_indicators_lookup ON macro_indicators(indicator, as_of_date DESC);

      CREATE TABLE IF NOT EXISTS political_event_flags (
        id            SERIAL PRIMARY KEY,
        event_date    DATE NOT NULL,
        severity      SMALLINT NOT NULL CHECK (severity BETWEEN 1 AND 5),
        description   TEXT,
        created_at    TIMESTAMP DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_political_event_flags_date ON political_event_flags(event_date DESC);

      CREATE TABLE IF NOT EXISTS corporate_actions (
        id              SERIAL PRIMARY KEY,
        symbol          VARCHAR(20) NOT NULL,
        action_type     VARCHAR(20) NOT NULL,
        announced_date  DATE NOT NULL,
        details         JSONB,
        created_at      TIMESTAMP DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_corporate_actions_symbol_date ON corporate_actions(symbol, announced_date DESC);

      CREATE TABLE IF NOT EXISTS cloud_sync_vaults (
        key             VARCHAR(255) PRIMARY KEY,
        app             VARCHAR(50) NOT NULL,
        email           VARCHAR(255) NOT NULL,
        name            VARCHAR(255),
        password_hash   VARCHAR(255),
        data            JSONB DEFAULT '{}'::jsonb,
        created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        updated_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        sync_version    INT DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS idx_cloud_sync_vaults_lookup ON cloud_sync_vaults(app, email);

      CREATE TABLE IF NOT EXISTS push_tokens (
        token             TEXT PRIMARY KEY,
        platform          VARCHAR(50) DEFAULT 'android',
        app_version       VARCHAR(50),
        portfolio_symbols JSONB DEFAULT '[]'::jsonb,
        created_at        TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        last_seen_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_push_tokens_platform ON push_tokens(platform);
    `);

    // Seed initial macro baseline if none exists
    await client.query(`
      INSERT INTO macro_indicators (indicator, value, as_of_date, source)
      VALUES
        ('m2_growth_pct', 12.80, CURRENT_DATE, 'NRB Monthly Bulletin'),
        ('interest_rate_pct', 5.50, CURRENT_DATE, 'NRB Policy Rate'),
        ('cpi_inflation_pct', 4.25, CURRENT_DATE, 'NRB CPI Index'),
        ('npr_usd_rate', 134.80, CURRENT_DATE, 'NRB Forex Rate'),
        ('remittance_growth_pct', 16.40, CURRENT_DATE, 'NRB External Sector Report')
      ON CONFLICT (indicator, as_of_date) DO NOTHING;
    `);

    await client.query('COMMIT');
    console.log('Database initialized successfully.');
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('Failed to initialize database schema:', e);
  } finally {
    client.release();
  }
}
