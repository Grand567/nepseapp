// proxy/utils/r2SyncGuard.mjs
// Guards R2 SQLite snapshot uploads against stale local files and resolves
// missing cloud floorsheet sessions during Render startup auto-warmup.

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Normalizes a date-like value into YYYY-MM-DD or null.
 */
function normalizeIsoDate(value) {
  const s = String(value || '').trim().slice(0, 10);
  return ISO_DATE_RE.test(s) ? s : null;
}

/**
 * Computes which recent cloud floorsheet sessions should be hydrated into SQLite
 * on startup so Render catches up even if R2/snapshot DB already has older rows.
 * Returned oldest-to-newest so chronological rollups remain ordered.
 */
export function resolveMissingCloudWarmupDates({
  sqlLatestBrokerDate = null,
  hasContracts = false,
  cloudDates = [],
  maxSessions = 5,
} = {}) {
  const uniqueAsc = Array.from(
    new Set(
      (Array.isArray(cloudDates) ? cloudDates : [])
        .map(normalizeIsoDate)
        .filter(Boolean)
    )
  ).sort();

  if (uniqueAsc.length === 0) return [];

  const limit = Math.max(1, Math.trunc(Number(maxSessions) || 5));
  const recentCloud = uniqueAsc.slice(-limit);
  const latestSql = normalizeIsoDate(sqlLatestBrokerDate);

  if (latestSql) {
    return recentCloud.filter((dt) => dt > latestSql);
  }

  if (!hasContracts) {
    return [recentCloud[recentCloud.length - 1]];
  }

  return [];
}

/**
 * Prevents background workers or test processes from overwriting R2's
 * system/drabyashree_ledger.db.gz with an older or unverified local snapshot.
 */
export function shouldUploadR2Snapshot({
  sqlLatestDate = null,
  targetDate = null,
  latestCloudDate = null,
  isRenderConstrained = false,
  nodeEnv = process.env.NODE_ENV,
  disableWorkerUpload = process.env.DISABLE_WORKER_R2_SNAPSHOT_UPLOAD,
} = {}) {
  if (isRenderConstrained) {
    return { allowed: false, reason: 'render_memory_constrained' };
  }
  if (String(nodeEnv || '').trim().toLowerCase() === 'test') {
    return { allowed: false, reason: 'test_environment' };
  }
  if (String(disableWorkerUpload || '').trim() === '1') {
    return { allowed: false, reason: 'disabled_by_env' };
  }

  const sqlDt = normalizeIsoDate(sqlLatestDate);
  if (!sqlDt) {
    return { allowed: false, reason: 'missing_sqlite_latest_date' };
  }

  const targetDt = normalizeIsoDate(targetDate);
  if (targetDt && sqlDt < targetDt) {
    return { allowed: false, reason: `sqlite_behind_target (${sqlDt} < ${targetDt})` };
  }

  const cloudDt = normalizeIsoDate(latestCloudDate);
  if (cloudDt && sqlDt < cloudDt) {
    return { allowed: false, reason: `sqlite_behind_cloud (${sqlDt} < ${cloudDt})` };
  }

  return { allowed: true, reason: 'verified_latest' };
}
