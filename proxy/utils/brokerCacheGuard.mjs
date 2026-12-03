// proxy/utils/brokerCacheGuard.mjs
/**
 * Guards against serving stale prior-day cached broker analysis payloads after a newer
 * trading session is committed to SQLite or while EOD floorsheet sync is pending,
 * and prevents heavy 5-day offline subfile compilation from freezing 0.1-vCPU Render containers.
 */

function toIsoDate(val) {
  return String(val || '').trim().slice(0, 10);
}

/**
 * Returns true if an unpinned cached broker/diagnostic payload lags behind the latest
 * completed session already committed in SQLite.
 */
export function isStaleBrokerSessionPayload({
  payloadDate = '',
  latestStoredDate = '',
  explicitDate = '',
  fromDate = '',
  toDate = ''
} = {}) {
  if (explicitDate || fromDate || toDate) return false;
  const pDate = toIsoDate(payloadDate);
  const sDate = toIsoDate(latestStoredDate);
  if (!pDate || !sDate) return false;
  return pDate < sDate;
}

/**
 * Returns a bounded cache TTL (30s) when serving a prior session during live hours
 * or while today's post-close floorsheet catch-up is still pending.
 */
export function getBrokerCacheTtlMs({
  payloadDate = '',
  expectedSessionDate = '',
  isLiveOrSettlement = false,
  isPostCloseTradingDay = false,
  defaultTtlMs = 10 * 60 * 1000
} = {}) {
  if (isLiveOrSettlement) {
    return Math.min(defaultTtlMs, 15 * 1000);
  }
  const pDate = toIsoDate(payloadDate);
  const eDate = toIsoDate(expectedSessionDate);
  if (isPostCloseTradingDay && eDate && (!pDate || pDate < eDate)) {
    return Math.min(defaultTtlMs, 30 * 1000);
  }
  return defaultTtlMs;
}

/**
 * Skips heavy synchronous 5-day offline APK subfile compilation on 512MB / 0.1-vCPU Render hosts
 * unless explicitly enabled via FORCE_SUBFILE_COMPILE=1.
 */
export function shouldCompileStaticSubfiles(env = process.env) {
  if (env?.FORCE_SUBFILE_COMPILE === '1') return true;
  if (env?.NEPSE_SKIP_STATIC_SUBFILES === '1') return false;
  return !Boolean(env?.RENDER || env?.RENDER_SERVICE_ID || env?.RENDER_EXTERNAL_URL || env?.ENFORCE_RENDER_MEMORY_GUARD === '1');
}

/**
 * Decides whether heavy post-close analytical scans (5-step swing, selection guide,
 * prime pick) should execute inside Render's 512MB container without risking OOM.
 */
export function shouldRunPostCloseHeavyScans({
  isRenderConstrained = false,
  alreadyInSqlite = false,
  force = false,
  rssMb = 0,
  maxRssMb = 245,
  skipSyncedOnRender = false,
} = {}) {
  if (force) return true;
  if (!isRenderConstrained) return true;
  if (Number.isFinite(Number(rssMb)) && Number(rssMb) > maxRssMb) return false;
  if (alreadyInSqlite && skipSyncedOnRender) return false;
  return true;
}
