// proxy/utils/sqliteFastQueries.mjs
/**
 * High-performance SQLite query helpers using recursive CTE loose-index skip-scans.
 *
 * SQLite does not automatically perform loose index scans for `SELECT DISTINCT trade_date`.
 * On large tables like `daily_broker_ledger` (~829K rows) and `floorsheet_contracts` (~219K rows),
 * `SELECT DISTINCT trade_date ... ORDER BY trade_date DESC LIMIT N` performs a full index scan
 * (hundreds of milliseconds to >2 seconds cold on the synchronous better-sqlite3 event loop).
 *
 * The recursive CTE skip-scan issues O(D) B-tree MAX() probes (one per distinct trading date),
 * cutting latency from ~122ms–2,121ms down to ~0.4ms–2.3ms (40x–900x faster) with identical results.
 */

const ALLOWED_TABLES = new Set([
  'daily_broker_ledger',
  'daily_stock_summary',
  'floorsheet_contracts',
]);

function assertAllowedTable(table) {
  if (!ALLOWED_TABLES.has(table)) {
    throw new Error(`[sqliteFastQueries] Unsupported table: ${table}`);
  }
  return table;
}

/**
 * Returns distinct `trade_date` values in descending order using a recursive CTE skip-scan.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {'daily_broker_ledger'|'daily_stock_summary'|'floorsheet_contracts'} table
 * @param {object} [opts]
 * @param {number} [opts.limit=30] Maximum number of distinct dates to return
 * @param {string} [opts.maxDate] Inclusive upper bound (`trade_date <= maxDate`)
 * @param {boolean} [opts.nonQuarantined=false] Exclude rows where `COALESCE(is_quarantined, 0) != 0`
 * @param {boolean} [opts.excludePartialSessions=false] Also exclude `calendar_status = 'PARTIAL_SESSION'` (daily_stock_summary)
 * @returns {string[]} Distinct `trade_date` strings sorted DESC
 */
export function getDistinctTradeDatesFast(db, table, opts = {}) {
  if (!db) return [];
  const tbl = assertAllowedTable(table);
  const limit = Math.max(1, Math.min(2000, Math.floor(Number(opts.limit ?? 30) || 30)));
  const maxDate = opts.maxDate ? String(opts.maxDate).trim() : '';
  const nonQuarantined = Boolean(opts.nonQuarantined);
  const excludePartial = Boolean(opts.excludePartialSessions);

  const seedWhere = maxDate ? 'WHERE trade_date <= ?' : '';
  const params = [];
  if (maxDate) params.push(maxDate);

  const existChecks = [];
  if (nonQuarantined) {
    existChecks.push('COALESCE(l.is_quarantined, 0) = 0');
  }
  if (excludePartial) {
    existChecks.push("COALESCE(l.calendar_status, '') != 'PARTIAL_SESSION'");
  }

  const filterClause = existChecks.length > 0
    ? `AND EXISTS (SELECT 1 FROM ${tbl} l WHERE l.trade_date = d.dt AND ${existChecks.join(' AND ')} LIMIT 1)`
    : '';

  params.push(limit);

  const sql = `
    WITH RECURSIVE d(dt) AS (
      SELECT (SELECT MAX(trade_date) FROM ${tbl} ${seedWhere})
      UNION ALL
      SELECT (SELECT MAX(trade_date) FROM ${tbl} WHERE trade_date < d.dt)
      FROM d
      WHERE d.dt IS NOT NULL
    )
    SELECT dt AS trade_date
    FROM d
    WHERE dt IS NOT NULL
    ${filterClause}
    LIMIT ?
  `;

  return db.prepare(sql).all(...params).map((r) => r.trade_date);
}

/**
 * Returns the oldest `trade_date` in the most recent `days` distinct trading sessions.
 * Replacement for `SELECT MIN(trade_date) FROM (SELECT DISTINCT trade_date ... LIMIT ?)`.
 */
export function getCutoffTradeDateFast(db, table, days = 10, opts = {}) {
  const dates = getDistinctTradeDatesFast(db, table, { ...opts, limit: days });
  return dates.length > 0 ? dates[dates.length - 1] : null;
}

/**
 * SQL fragment returning the N most recent distinct `trade_date` values via recursive skip-scan.
 * Safe for embedding inside views (e.g. `v_scrip_volume_profile_5d`).
 */
export function buildLatestDatesSkipScanSubquery(table, limit = 5) {
  const tbl = assertAllowedTable(table);
  const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(limit) || 5)));
  return `(
    WITH RECURSIVE _fast_d(dt) AS (
      SELECT (SELECT MAX(trade_date) FROM ${tbl})
      UNION ALL
      SELECT (SELECT MAX(trade_date) FROM ${tbl} WHERE trade_date < _fast_d.dt)
      FROM _fast_d
      WHERE _fast_d.dt IS NOT NULL
    )
    SELECT dt FROM _fast_d WHERE dt IS NOT NULL LIMIT ${safeLimit}
  )`;
}
