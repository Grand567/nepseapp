/**
 * bulk_import_fundamentals.mjs
 *
 * Refreshes `scrip_fundamentals` and `scrip_quarterly_history` in
 * `proxy/data/drabyashree_ledger.db` using the live MeroLagani + ShareSansar
 * parsers from `proxy/utils/liveFundamentalsFetcher.mjs`.
 *
 * - Never fabricates or hardcodes a fiscal quarter (stores real parsed quarter or NULL).
 * - Preserves existing promoter/public share %, float, unlock dates, and sector when absent.
 * - Accepts negative EPS so loss-making stocks (e.g. SINDU) are flagged accurately.
 * - Clears stale NPL%/CAR% when fiscal_quarter advances unless the new quarter supplies them.
 * - Optionally enriches BFI/Microfinance (or all symbols with --deep) from ShareSansar
 *   for NPL%, CAR%, and report release_date.
 *
 * Usage:
 *   node scripts/bulk_import_fundamentals.mjs                     # refresh stale/all equities
 *   node scripts/bulk_import_fundamentals.mjs --force             # force refresh all
 *   node scripts/bulk_import_fundamentals.mjs --symbols=SINDU,NABIL
 *   node scripts/bulk_import_fundamentals.mjs --skip-deep         # MeroLagani only (fastest)
 *   node scripts/bulk_import_fundamentals.mjs --deep-all          # ShareSansar for all symbols
 */

import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import {
  fetchLiveCompanyFundamentals,
  fetchDeepCompanyQuarterlyReport,
  evaluateFundamentalFreshness,
  upsertQuarterlyHistoryRow,
} from '../proxy/utils/liveFundamentalsFetcher.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(path.join(ROOT, 'proxy/package.json'));
const Database = require('better-sqlite3');

const DB_PATH = path.join(ROOT, 'proxy/data/drabyashree_ledger.db');

const args = process.argv.slice(2);
const FORCE = args.includes('--force');
const SKIP_DEEP = args.includes('--skip-deep');
const DEEP_ALL = args.includes('--deep-all');
const CONCURRENCY = Math.max(1, Math.min(8, Number((args.find((a) => a.startsWith('--concurrency=')) || '').split('=')[1]) || 5));
const DELAY_MS = Math.max(100, Number((args.find((a) => a.startsWith('--delay=')) || '').split('=')[1]) || 350);
const symbolsArg = (args.find((a) => a.startsWith('--symbols=')) || '').split('=')[1] || '';
const EXPLICIT_SYMBOLS = symbolsArg
  ? symbolsArg.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)
  : null;

function isBfiOrMfi(sector = '') {
  return /bank|finance|microfinance|laghubitta|development/i.test(String(sector || ''));
}

function isEquitySymbol(sym) {
  const s = String(sym || '').toUpperCase().trim();
  if (!s || s.length < 2) return false;
  // Skip debentures/bonds (e.g. NIBD87, SBLD2089, RBBD83)
  if (/D\d{2,4}$/.test(s) || /B\d{2,4}$/.test(s)) return false;
  return true;
}

function createUpsertStmt(db) {
  return db.prepare(`
    INSERT INTO scrip_fundamentals (
      symbol, sector, fiscal_quarter,
      eps_ttm, book_value_per_share, roe_pct,
      npl_pct, car_pct, paid_up_capital,
      release_date, updated_at
    ) VALUES (
      @symbol, @sector, @fiscal_quarter,
      @eps_ttm, @book_value_per_share, @roe_pct,
      @npl_pct, @car_pct, @paid_up_capital,
      @release_date, datetime('now')
    )
    ON CONFLICT(symbol) DO UPDATE SET
      sector = COALESCE(NULLIF(excluded.sector, 'Others'), scrip_fundamentals.sector),
      fiscal_quarter = CASE
        WHEN excluded.fiscal_quarter IS NOT NULL AND excluded.fiscal_quarter != '' THEN excluded.fiscal_quarter
        ELSE scrip_fundamentals.fiscal_quarter
      END,
      eps_ttm = COALESCE(excluded.eps_ttm, scrip_fundamentals.eps_ttm),
      book_value_per_share = CASE
        WHEN excluded.book_value_per_share IS NOT NULL AND excluded.book_value_per_share > 0 THEN excluded.book_value_per_share
        ELSE scrip_fundamentals.book_value_per_share
      END,
      roe_pct = COALESCE(excluded.roe_pct, scrip_fundamentals.roe_pct),
      npl_pct = CASE
        WHEN excluded.npl_pct IS NOT NULL THEN excluded.npl_pct
        WHEN excluded.fiscal_quarter IS NOT NULL AND excluded.fiscal_quarter != '' AND excluded.fiscal_quarter != scrip_fundamentals.fiscal_quarter THEN NULL
        ELSE scrip_fundamentals.npl_pct
      END,
      car_pct = CASE
        WHEN excluded.car_pct IS NOT NULL THEN excluded.car_pct
        WHEN excluded.fiscal_quarter IS NOT NULL AND excluded.fiscal_quarter != '' AND excluded.fiscal_quarter != scrip_fundamentals.fiscal_quarter THEN NULL
        ELSE scrip_fundamentals.car_pct
      END,
      paid_up_capital = CASE
        WHEN excluded.paid_up_capital IS NOT NULL AND excluded.paid_up_capital > 0 THEN excluded.paid_up_capital
        ELSE scrip_fundamentals.paid_up_capital
      END,
      release_date = COALESCE(excluded.release_date, scrip_fundamentals.release_date),
      updated_at = datetime('now')
  `);
}

function toNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function getQuarterSortKey(q) {
  const m = String(q || '').match(/Q([1-4])\s*(20\d{2})/i);
  return m ? Number(m[2]) * 10 + Number(m[1]) : 0;
}

async function fetchOne(symbol, existingSector) {
  try {
    const live = await fetchLiveCompanyFundamentals(symbol, {
      timeoutMs: 8000,
      forceRefresh: true,
      skipDiskWrite: true,
    });
    if (!live) return { symbol, error: 'no_data' };

    const sector = live.sector || existingSector || 'Others';
    let deep = null;
    const shouldDeep = !SKIP_DEEP && (DEEP_ALL || isBfiOrMfi(sector));
    if (shouldDeep) {
      deep = await fetchDeepCompanyQuarterlyReport(symbol, {
        timeoutMs: 10000,
        forceRefresh: true,
      });
    }

    const liveQ = live.fiscalQuarter || live.fiscalYear || null;
    const deepQ = deep?.fiscalQuarter || deep?.fiscalYear || null;
    const liveQKey = getQuarterSortKey(liveQ);
    const deepQKey = getQuarterSortKey(deepQ);
    const useDeepMetrics = Boolean(deep && (deepQKey >= liveQKey || !liveQ));

    // Prefer MeroLagani annualized EPS (consistent across ordinary shares),
    // falling back to ShareSansar EPS if MeroLagani omitted it.
    const liveEps = toNum(live.eps);
    const deepEps = toNum(deep?.eps);
    const eps = liveEps !== null ? liveEps : (useDeepMetrics ? deepEps : null);

    const liveBvps = toNum(live.bookValue);
    const deepBvps = toNum(deep?.bookValue);
    const bvps = (liveBvps !== null && liveBvps > 0)
      ? liveBvps
      : (useDeepMetrics && deepBvps !== null && deepBvps > 0 ? deepBvps : null);

    const liveRoe = toNum(live.roe);
    const roe = liveRoe !== null
      ? liveRoe
      : (eps !== null && bvps !== null && bvps > 0 ? +((eps / bvps) * 100).toFixed(2) : null);

    const livePaidUp = toNum(live.paidUpCapital);
    const deepPaidUp = toNum(deep?.paidUpCapital);
    const paidUp = (livePaidUp !== null && livePaidUp > 0)
      ? livePaidUp
      : (useDeepMetrics && deepPaidUp !== null && deepPaidUp > 0 ? deepPaidUp : null);

    const deepNpl = toNum(deep?.npl);
    const liveNpl = toNum(live.npl);
    const npl = useDeepMetrics && deepNpl !== null ? deepNpl : liveNpl;

    const deepCar = toNum(deep?.car);
    const liveCar = toNum(live.car);
    const car = useDeepMetrics && deepCar !== null ? deepCar : liveCar;

    const fiscalQuarter = (deepQKey > liveQKey ? deepQ : liveQ) || deepQ || null;
    const releaseDate = useDeepMetrics ? (deep?.reportDate || null) : null;

    if (eps === null && bvps === null && !fiscalQuarter) {
      return { symbol, error: 'empty_payload' };
    }

    return {
      symbol,
      sector,
      fiscal_quarter: fiscalQuarter,
      eps_ttm: eps,
      book_value_per_share: bvps,
      roe_pct: roe,
      npl_pct: npl,
      car_pct: car,
      paid_up_capital: paidUp,
      release_date: releaseDate,
      deep,
      live,
    };
  } catch (err) {
    return { symbol, error: err?.message || 'fetch_error' };
  }
}

async function main() {
  const db = new Database(DB_PATH);
  const upsert = createUpsertStmt(db);

  const existingRows = db.prepare(`SELECT symbol, sector, fiscal_quarter, updated_at FROM scrip_fundamentals`).all();
  const existingMap = new Map(existingRows.map((r) => [String(r.symbol).toUpperCase(), r]));

  let toFetch;
  if (EXPLICIT_SYMBOLS) {
    toFetch = EXPLICIT_SYMBOLS;
  } else {
    const dbSymbols = db.prepare(`
      SELECT DISTINCT symbol FROM daily_stock_summary
      ORDER BY symbol
    `).all().map((r) => String(r.symbol).toUpperCase());
    const allSymbols = [...new Set([...dbSymbols, ...existingMap.keys()])].filter(isEquitySymbol).sort();

    toFetch = allSymbols.filter((sym) => {
      if (FORCE) return true;
      const row = existingMap.get(sym);
      if (!row) return true;
      if (!row.fiscal_quarter) return true;
      const freshness = evaluateFundamentalFreshness(row.fiscal_quarter);
      if (freshness.isStale) return true;
      const ageDays = row.updated_at ? (Date.now() - Date.parse(`${row.updated_at.replace(' ', 'T')}Z`)) / 86400000 : 999;
      return !Number.isFinite(ageDays) || ageDays > 7;
    });
  }

  console.log('='.repeat(68));
  console.log(`BULK FUNDAMENTALS REFRESH — ${toFetch.length} symbols (concurrency=${CONCURRENCY}, skipDeep=${SKIP_DEEP}, deepAll=${DEEP_ALL})`);
  console.log('='.repeat(68));

  let ok = 0;
  let updatedQuarter = 0;
  let withNpl = 0;
  let historySaved = 0;
  let noData = 0;
  let errors = 0;

  for (let i = 0; i < toFetch.length; i += CONCURRENCY) {
    const batch = toFetch.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      batch.map((sym) => fetchOne(sym, existingMap.get(sym)?.sector))
    );

    const tx = db.transaction((items) => {
      for (const r of items) {
        if (r.error) {
          if (r.error === 'no_data' || r.error === 'empty_payload') noData++;
          else errors++;
          continue;
        }
        const prevQ = existingMap.get(r.symbol)?.fiscal_quarter || null;
        upsert.run({
          symbol: r.symbol,
          sector: r.sector,
          fiscal_quarter: r.fiscal_quarter,
          eps_ttm: r.eps_ttm,
          book_value_per_share: r.book_value_per_share,
          roe_pct: r.roe_pct,
          npl_pct: r.npl_pct,
          car_pct: r.car_pct,
          paid_up_capital: r.paid_up_capital,
          release_date: r.release_date,
        });
        if (r.fiscal_quarter && r.fiscal_quarter !== prevQ) updatedQuarter++;
        if (r.npl_pct !== null) withNpl++;
        if (r.fiscal_quarter) {
          const histRow = {
            ...(r.deep || {}),
            eps: r.eps_ttm,
            bookValue: r.book_value_per_share,
            roe: r.roe_pct,
            npl: r.npl_pct,
            car: r.car_pct,
            paidUpCapital: r.paid_up_capital,
            fiscalYear: r.fiscal_quarter,
            reportDate: r.release_date,
            source: r.deep ? 'MeroLagani + ShareSansar Live' : (r.live?.source || 'MeroLagani Live Quarterly'),
          };
          if (upsertQuarterlyHistoryRow(db, r.symbol, histRow)) historySaved++;
        }
        ok++;
      }
    });
    tx(results);

    const done = Math.min(i + CONCURRENCY, toFetch.length);
    const summary = results
      .map((r) => (r.error ? `·${r.symbol}` : `✓${r.symbol}(${r.fiscal_quarter || '?'},eps=${r.eps_ttm ?? '?'}${r.npl_pct !== null ? `,npl=${r.npl_pct}%` : ''})`))
      .join(' ');
    console.log(`[${done}/${toFetch.length}] ${summary}`);

    if (i + CONCURRENCY < toFetch.length) {
      await new Promise((res) => setTimeout(res, DELAY_MS));
    }
  }

  const dist = db.prepare(`SELECT COALESCE(fiscal_quarter, 'NULL') AS q, COUNT(*) AS c FROM scrip_fundamentals GROUP BY q ORDER BY c DESC`).all();
  const total = db.prepare(`SELECT COUNT(*) AS c FROM scrip_fundamentals`).get().c;
  const histTotal = db.prepare(`SELECT COUNT(*) AS c FROM scrip_quarterly_history`).get().c;

  console.log('\n' + '='.repeat(68));
  console.log(`DONE: ok=${ok}, quarterAdvanced=${updatedQuarter}, withNpl=${withNpl}, historySaved=${historySaved}, noData=${noData}, err=${errors}`);
  console.log(`scrip_fundamentals total=${total} | scrip_quarterly_history total=${histTotal}`);
  console.log('Quarter distribution:', JSON.stringify(dist));
  console.log('='.repeat(68));

  db.close();
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
