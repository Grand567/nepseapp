// scripts/build6YearHistoricalArchive.mjs
/**
 * 6-Year NEPSE Historical OHLCV & All-Time Floorsheet Collector + GitHub Release Vault
 *
 * 1. Fetches 6+ years of daily OHLCV (2020-01-01 to present) for all active NEPSE symbols + NEPSE index
 *    via Chukul TradingView UDF (`https://chukul.com/api/data/historydata/data/`).
 * 2. Backfills historical sessions into SQLite (`daily_stock_summary`) using INSERT OR IGNORE so
 *    existing verified NOTS/EOD rows are preserved untouched.
 * 3. Hydrates missing broker-by-broker daily rollups in `proxy/data/broker_alltime/` back to 2022-01-20
 *    (earliest upstream floorsheet archive date) and through the latest trading session.
 * 4. Packages compressed `.json.gz` archives:
 *      - `proxy/data/nepse-6year-market-history.json.gz`
 *      - `proxy/data/nepse-alltime-broker-rollup.json.gz`
 * 5. Uploads both archives to GitHub Releases free tier (`Grand567/nepseapp`, tag `floorsheets-2026`)
 *    whenever `GITHUB_TOKEN` / `GH_TOKEN` is available.
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import axios from 'axios';
import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';
import { exportCumulativeBrokerLedger } from '../proxy/utils/dailyFloorsheetCollector.mjs';
import { isPureNepseEquity } from '../src/utils/nepseEquityFilter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'proxy', 'data');
const DB_PATH = path.join(DATA_DIR, 'drabyashree_ledger.db');
const VAULT_DIR = path.join(DATA_DIR, 'broker_vault');
const ALLTIME_DIR = path.join(DATA_DIR, 'broker_alltime');
const OHLCV_OUT_GZ = path.join(DATA_DIR, 'nepse-6year-market-history.json.gz');
const BROKER_OUT_GZ = path.join(DATA_DIR, 'nepse-alltime-broker-rollup.json.gz');
const PROGRESS_FILE = path.join(ALLTIME_DIR, 'crawler_progress.json');

const GITHUB_TOKEN = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
const GITHUB_REPO = (process.env.GITHUB_REPO || 'Grand567/nepseapp').trim();
const RELEASE_TAG = (process.env.GITHUB_RELEASE_TAG || 'floorsheets-2026').trim();

const FROM_EPOCH = 1577836800; // 2020-01-01T00:00:00Z
const FLOORSHEET_MIN_DATE = '2022-01-20';
const NPT_OFFSET_SEC = 5 * 3600 + 45 * 60;

const args = new Set(process.argv.slice(2));
const onlyOhlcv = args.has('--ohlcv-only');
const onlyFloorsheets = args.has('--floorsheets-only');
const skipFloorsheets = args.has('--skip-floorsheets') || onlyOhlcv;
const skipOhlcv = args.has('--skip-ohlcv') || onlyFloorsheets;
const skipUpload = args.has('--no-upload');
const isStatusOnly = args.has('--status');
const equitiesOnly = args.has('--equities-only');

const HTTP_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
};

function discoverAllSymbols() {
  const symbols = new Set(['NEPSE']);

  if (fs.existsSync(DB_PATH)) {
    const db = new Database(DB_PATH, { readonly: true });
    try {
      const rows = db.prepare('SELECT DISTINCT symbol FROM daily_stock_summary WHERE symbol IS NOT NULL').all();
      rows.forEach((r) => {
        const s = String(r.symbol || '').toUpperCase().trim();
        if (s) symbols.add(s);
      });
    } finally {
      db.close();
    }
  }

  for (const dir of [VAULT_DIR, ALLTIME_DIR]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json') || f === 'crawler_progress.json') continue;
      const s = f.replace('.json', '').toUpperCase().trim();
      if (s) symbols.add(s);
    }
  }

  return Array.from(symbols).sort();
}

async function fetch6YearUdfCandles(symbol, toEpoch) {
  const url = `https://chukul.com/api/data/historydata/data/?symbol=${encodeURIComponent(symbol)}&resolution=1D&from=${FROM_EPOCH}&to=${toEpoch}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await axios.get(url, {
        timeout: 15000,
        headers: HTTP_HEADERS,
        validateStatus: () => true
      });
      const d = res.data;
      if (res.status === 200 && d && Array.isArray(d.t) && d.t.length > 0) {
        const byDate = new Map();
        const len = d.t.length;
        for (let i = 0; i < len; i++) {
          const ts = Number(d.t[i] || 0);
          const close = Number(d.c?.[i] ?? 0);
          if (!Number.isFinite(ts) || ts <= 0 || !Number.isFinite(close) || close <= 0) continue;
          const date = new Date((ts + NPT_OFFSET_SEC) * 1000).toISOString().slice(0, 10);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
          const open = Number(d.o?.[i] ?? close) || close;
          const high = Number(d.h?.[i] ?? close) || close;
          const low = Number(d.l?.[i] ?? close) || close;
          const vol = Math.max(0, Math.round(Number(d.vol?.[i] ?? d.v?.[i] ?? 0) || 0));
          const amt = Math.max(0, Math.round(Number(d.amt?.[i] ?? (vol * close)) || 0));
          byDate.set(date, { d: date, o: open, h: high, l: low, c: close, v: vol, a: amt });
        }
        return Array.from(byDate.values()).sort((a, b) => a.d.localeCompare(b.d));
      }
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 400 * attempt));
        continue;
      }
      return [];
    } catch {
      if (attempt < 3) await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  return [];
}

async function collect6YearOhlcv(symbols) {
  console.log('═══════════════════════════════════════════════════════════════════');
  console.log(' 1. COLLECTING 6-YEAR OHLCV ARCHIVE (2020 - PRESENT)');
  console.log('═══════════════════════════════════════════════════════════════════');
  const toEpoch = Math.floor(Date.now() / 1000) + 86400;
  const historyMap = {};
  let totalCandles = 0;
  let successCount = 0;
  let minDate = '9999-99-99';
  let maxDate = '0000-00-00';

  const BATCH_SIZE = 10;
  for (let i = 0; i < symbols.length; i += BATCH_SIZE) {
    const chunk = symbols.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(
      chunk.map(async (sym) => ({ sym, candles: await fetch6YearUdfCandles(sym, toEpoch) }))
    );

    for (const { sym, candles } of results) {
      if (candles.length > 0) {
        historyMap[sym] = candles;
        totalCandles += candles.length;
        successCount++;
        if (candles[0].d < minDate) minDate = candles[0].d;
        const lastD = candles[candles.length - 1].d;
        if (lastD > maxDate) maxDate = lastD;
      }
    }

    const done = Math.min(i + chunk.length, symbols.length);
    process.stdout.write(`\rOHLCV Progress: ${done}/${symbols.length} | Symbols: ${successCount} | Candles: ${totalCandles} `);
    await new Promise((r) => setTimeout(r, 120));
  }

  console.log(`\nFetched ${totalCandles.toLocaleString()} candles across ${successCount} symbols (${minDate} -> ${maxDate}).`);

  if (fs.existsSync(DB_PATH)) {
    const db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    try {
      const insertIgnore = db.prepare(`
        INSERT OR IGNORE INTO daily_stock_summary (
          trade_date, symbol, open_price, high_price, low_price, close_price, total_volume, total_turnover,
          is_quarantined, calendar_status, tape_scope, source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'VALID', 'FULL_TAPE', 'CHUKUL_6YEAR_UDF')
      `);

      let inserted = 0;
      const tx = db.transaction(() => {
        for (const [sym, candles] of Object.entries(historyMap)) {
          if (sym === 'NEPSE') continue;
          for (const c of candles) {
            const info = insertIgnore.run(c.d, sym, c.o, c.h, c.l, c.c, c.v, c.a);
            inserted += info.changes;
          }
        }
      });
      tx();
      console.log(`SQLite daily_stock_summary: backfilled ${inserted.toLocaleString()} historical candles (existing verified sessions preserved).`);
    } finally {
      db.close();
    }
  }

  const payload = {
    archive: 'NEPSE_6YEAR_MARKET_HISTORY',
    startDate: minDate,
    endDate: maxDate,
    totalSymbols: Object.keys(historyMap).length,
    totalCandles,
    generatedAt: new Date().toISOString(),
    note: 'Raw historical OHLCV from Chukul UDF; apply corporate action adjustments before technical/return backtesting.',
    stocks: historyMap
  };

  const rawBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
  fs.writeFileSync(OHLCV_OUT_GZ, gzBuf);
  console.log(`Saved ${path.basename(OHLCV_OUT_GZ)}: ${(gzBuf.length / 1024 / 1024).toFixed(2)} MB gz (${(rawBuf.length / 1024 / 1024).toFixed(2)} MB raw).`);

  return historyMap;
}

function getSymbolKnownTradingDates(sym, historyMap) {
  if (historyMap && Array.isArray(historyMap[sym]) && historyMap[sym].length > 0) {
    return historyMap[sym]
      .filter((c) => c.d >= FLOORSHEET_MIN_DATE && c.v > 0)
      .map((c) => c.d)
      .sort();
  }
  if (!fs.existsSync(DB_PATH)) return [];
  const db = new Database(DB_PATH, { readonly: true });
  try {
    return db
      .prepare('SELECT trade_date FROM daily_stock_summary WHERE symbol = ? AND trade_date >= ? AND total_volume > 0 ORDER BY trade_date ASC')
      .all(sym, FLOORSHEET_MIN_DATE)
      .map((r) => r.trade_date);
  } finally {
    db.close();
  }
}

async function fetchDailySymbolFloorsheet(sym, dt) {
  const url = `https://chukul.com/api/data/floorsheet/?symbol=${encodeURIComponent(sym)}&date=${encodeURIComponent(dt)}`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await axios.get(url, {
        timeout: 10000,
        headers: HTTP_HEADERS,
        validateStatus: () => true
      });
      if (res.status === 200 && Array.isArray(res.data)) {
        return { ok: true, rows: res.data };
      }
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 350 * attempt));
        continue;
      }
      return { ok: false, rows: [] };
    } catch {
      if (attempt < 2) await new Promise((r) => setTimeout(r, 350));
    }
  }
  return { ok: false, rows: [] };
}

async function hydrateAllTimeFloorsheets(symbols, historyMap) {
  console.log('\n═══════════════════════════════════════════════════════════════════');
  console.log(' 2. HYDRATING ALL-TIME BROKER FLOORSHEETS (2022-01-20 -> PRESENT)');
  console.log('═══════════════════════════════════════════════════════════════════');
  if (!fs.existsSync(ALLTIME_DIR)) fs.mkdirSync(ALLTIME_DIR, { recursive: true });

  const equitySymbols = symbols.filter((s) => s !== 'NEPSE' && (!equitiesOnly || isPureNepseEquity(s)));
  const queue = [];

  for (const sym of equitySymbols) {
    const validDates = getSymbolKnownTradingDates(sym, historyMap);
    if (validDates.length === 0) continue;

    const filePath = path.join(ALLTIME_DIR, `${sym}.json`);
    let fileObj = null;
    if (fs.existsSync(filePath)) {
      try {
        fileObj = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      } catch {
        fileObj = null;
      }
    }
    if (!fileObj || typeof fileObj !== 'object') {
      fileObj = {
        symbol: sym,
        version: 1,
        updatedAt: null,
        isCompleteHistory: false,
        earliestDate: null,
        latestDate: null,
        sessionsCount: 0,
        dailyRollup: {}
      };
    }
    if (!fileObj.dailyRollup) fileObj.dailyRollup = {};

    const missingDates = validDates.filter((d) => !(d in fileObj.dailyRollup));
    if (missingDates.length > 0) {
      queue.push({ sym, validDates, missingDates, fileObj, filePath });
    }
  }

  // Hydrate symbols with fewest missing dates first so quick deltas finish immediately, then deeper backfills
  queue.sort((a, b) => a.missingDates.length - b.missingDates.length);
  console.log(`Found ${queue.length} symbols with missing floorsheet sessions (out of ${equitySymbols.length} equities).`);

  const BATCH_SIZE = 15;
  let completedSymbols = 0;

  for (const item of queue) {
    const { sym, validDates, missingDates, fileObj, filePath } = item;
    const gzPath = path.join(ALLTIME_DIR, `${sym}.json.gz`);
    let addedContracts = 0;

    for (let i = 0; i < missingDates.length; i += BATCH_SIZE) {
      const batch = missingDates.slice(i, i + BATCH_SIZE);
      const resList = await Promise.all(
        batch.map(async (dt) => ({ dt, ...(await fetchDailySymbolFloorsheet(sym, dt)) }))
      );

      for (const { dt, ok, rows } of resList) {
        if (!ok) continue;
        const dayMap = {};
        if (rows.length > 0) {
          addedContracts += rows.length;
          for (const r of rows) {
            const b = String(r.buyer || r.buyerBroker || '').trim();
            const s = String(r.seller || r.sellerBroker || '').trim();
            const q = Number(r.quantity || r.qty || 0);
            const rate = Number(r.rate || 0);
            const amt = Number(r.amount || q * rate || 0);
            if (b) {
              if (!dayMap[b]) dayMap[b] = [0, 0, 0, 0, 0];
              dayMap[b][0] += q;
              dayMap[b][2] += amt;
              dayMap[b][4] += 1;
            }
            if (s) {
              if (!dayMap[s]) dayMap[s] = [0, 0, 0, 0, 0];
              dayMap[s][1] += q;
              dayMap[s][3] += amt;
            }
          }
        }
        fileObj.dailyRollup[dt] = dayMap;
      }
      await new Promise((r) => setTimeout(r, 40));
    }

    const dts = Object.keys(fileObj.dailyRollup).sort();
    fileObj.earliestDate = dts[0] || validDates[0];
    fileObj.latestDate = dts[dts.length - 1] || validDates[validDates.length - 1];
    fileObj.sessionsCount = dts.length;
    fileObj.isCompleteHistory = fileObj.sessionsCount >= validDates.length * 0.95;
    fileObj.updatedAt = new Date().toISOString();

    const jsonStr = JSON.stringify(fileObj);
    try {
      fs.writeFileSync(filePath, jsonStr, 'utf8');
      fs.writeFileSync(gzPath, zlib.gzipSync(Buffer.from(jsonStr, 'utf8')));
      completedSymbols++;
      console.log(`[${completedSymbols}/${queue.length}] ${sym}: +${missingDates.length} dates, ${addedContracts} contracts (total ${fileObj.sessionsCount} sessions).`);
    } catch (writeErr) {
      await new Promise((r) => setTimeout(r, 300));
      try {
        fs.writeFileSync(filePath, jsonStr, 'utf8');
        fs.writeFileSync(gzPath, zlib.gzipSync(Buffer.from(jsonStr, 'utf8')));
        completedSymbols++;
        console.log(`[${completedSymbols}/${queue.length}] ${sym}: +${missingDates.length} dates, ${addedContracts} contracts (total ${fileObj.sessionsCount} sessions).`);
      } catch (retryErr) {
        completedSymbols++;
        console.warn(`[${completedSymbols}/${queue.length}] ${sym}: skipped write (${retryErr.message})`);
      }
    }

    if (completedSymbols % 10 === 0) {
      try { exportCumulativeBrokerLedger(); } catch {}
    }
  }

  try { exportCumulativeBrokerLedger(); } catch {}

  // Package single compressed all-time broker rollup archive for GitHub Releases
  const rollupFiles = fs.readdirSync(ALLTIME_DIR).filter((f) => f.endsWith('.json') && f !== 'crawler_progress.json');
  const bundled = {};
  let minD = '9999-99-99';
  let maxD = '0000-00-00';
  let totalSessions = 0;

  for (const f of rollupFiles) {
    try {
      const obj = JSON.parse(fs.readFileSync(path.join(ALLTIME_DIR, f), 'utf8'));
      const sym = String(obj.symbol || f.replace('.json', '')).toUpperCase().trim();
      const dts = Object.keys(obj.dailyRollup || {}).sort();
      if (dts.length === 0) continue;
      if (dts[0] < minD) minD = dts[0];
      if (dts[dts.length - 1] > maxD) maxD = dts[dts.length - 1];
      totalSessions += dts.length;
      bundled[sym] = {
        earliestDate: obj.earliestDate || dts[0],
        latestDate: obj.latestDate || dts[dts.length - 1],
        sessionsCount: dts.length,
        dailyRollup: obj.dailyRollup
      };
    } catch {}
  }

  fs.writeFileSync(
    PROGRESS_FILE,
    JSON.stringify(
      {
        lastUpdated: new Date().toISOString(),
        totalSymbols: Object.keys(bundled).length,
        totalSessionsRecorded: totalSessions,
        earliestDate: minD,
        latestDate: maxD
      },
      null,
      2
    ),
    'utf8'
  );

  const rollupPayload = {
    archive: 'NEPSE_ALLTIME_BROKER_FLOORSHEET_ROLLUP',
    startDate: minD,
    endDate: maxD,
    totalSymbols: Object.keys(bundled).length,
    totalSymbolSessions: totalSessions,
    generatedAt: new Date().toISOString(),
    tupleFormat: '[buyQty, sellQty, buyAmt, sellAmt, buyTrades]',
    stocks: bundled
  };

  const rawBuf = Buffer.from(JSON.stringify(rollupPayload), 'utf8');
  const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
  fs.writeFileSync(BROKER_OUT_GZ, gzBuf);
  console.log(`Saved ${path.basename(BROKER_OUT_GZ)}: ${(gzBuf.length / 1024 / 1024).toFixed(2)} MB gz (${(rawBuf.length / 1024 / 1024).toFixed(2)} MB raw).`);
}

async function uploadFileToGitHubRelease(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const fileName = path.basename(filePath);
  const headers = {
    Authorization: `Bearer ${GITHUB_TOKEN}`,
    Accept: 'application/vnd.github.v3+json',
    'User-Agent': 'DrabyashreeNepseProxy/1.0'
  };

  let release;
  try {
    const relRes = await axios.get(`https://api.github.com/repos/${GITHUB_REPO}/releases/tags/${RELEASE_TAG}`, { headers });
    release = relRes.data;
  } catch (err) {
    if (err.response?.status !== 404) throw err;
    const createRes = await axios.post(
      `https://api.github.com/repos/${GITHUB_REPO}/releases`,
      {
        tag_name: RELEASE_TAG,
        target_commitish: 'main',
        name: 'NEPSE Historical & Floorsheet Vault (2026)',
        body: 'Automated multi-year OHLCV and broker floorsheet archives.',
        draft: false,
        prerelease: false
      },
      { headers }
    );
    release = createRes.data;
  }

  const existing = (release.assets || []).find((a) => a.name === fileName);
  if (existing) {
    await axios.delete(`https://api.github.com/repos/${GITHUB_REPO}/releases/assets/${existing.id}`, { headers }).catch(() => {});
  }

  const uploadUrl = release.upload_url.replace('{?name,label}', '') + `?name=${encodeURIComponent(fileName)}`;
  const buf = fs.readFileSync(filePath);
  const upRes = await axios.post(uploadUrl, buf, {
    headers: {
      ...headers,
      'Content-Type': 'application/gzip',
      'Content-Length': buf.length
    },
    maxBodyLength: Infinity,
    maxContentLength: Infinity
  });
  console.log(`Uploaded ${fileName} -> ${upRes.data.browser_download_url}`);
  return upRes.data.browser_download_url;
}

async function main() {
  const symbols = discoverAllSymbols();
  console.log(`Discovered ${symbols.length} symbols (including NEPSE index).`);

  if (isStatusOnly) {
    let missingSymbols = 0;
    let missingSymbolDates = 0;
    let existingRollups = 0;
    const eqBuckets = { complete0: 0, delta1_50: 0, partial51_300: 0, deep301plus: 0, eqMissingDates: 0 };
    const topMissing = [];
    for (const sym of symbols.filter((s) => s !== 'NEPSE')) {
      const validDates = getSymbolKnownTradingDates(sym, null);
      const fp = path.join(ALLTIME_DIR, `${sym}.json`);
      const roll = fs.existsSync(fp) ? (JSON.parse(fs.readFileSync(fp, 'utf8')).dailyRollup || {}) : {};
      existingRollups += Object.keys(roll).length;
      const missing = validDates.filter((d) => !(d in roll));
      if (missing.length > 0) {
        missingSymbols++;
        missingSymbolDates += missing.length;
      }
      if (isPureNepseEquity(sym)) {
        eqBuckets.eqMissingDates += missing.length;
        if (missing.length === 0) eqBuckets.complete0++;
        else if (missing.length <= 50) eqBuckets.delta1_50++;
        else if (missing.length <= 300) eqBuckets.partial51_300++;
        else eqBuckets.deep301plus++;
        if (missing.length > 0) topMissing.push({ sym, missing: missing.length, have: Object.keys(roll).length });
      }
    }
    topMissing.sort((a, b) => b.missing - a.missing);
    console.log({ existingRollups, missingSymbols, missingSymbolDates, eqBuckets, top15MissingEquities: topMissing.slice(0, 15) });
    return;
  }

  let historyMap = null;
  if (!skipOhlcv) {
    historyMap = await collect6YearOhlcv(symbols);
  }
  if (!skipFloorsheets) {
    await hydrateAllTimeFloorsheets(symbols, historyMap);
  }

  if (!skipUpload) {
    if (!GITHUB_TOKEN) {
      console.log('\n[GitHub Upload Skipped] GITHUB_TOKEN / GH_TOKEN is not set in environment.');
      console.log(`Archives ready for GitHub Releases (${GITHUB_REPO} / tag ${RELEASE_TAG}):`);
      if (fs.existsSync(OHLCV_OUT_GZ)) console.log(`  - ${OHLCV_OUT_GZ}`);
      if (fs.existsSync(BROKER_OUT_GZ)) console.log(`  - ${BROKER_OUT_GZ}`);
    } else {
      console.log(`\nUploading archives to GitHub Release ${GITHUB_REPO}@${RELEASE_TAG}...`);
      await uploadFileToGitHubRelease(OHLCV_OUT_GZ);
      await uploadFileToGitHubRelease(BROKER_OUT_GZ);
    }
  }
}

main().catch((err) => {
  console.error('Fatal error:', err.message, err.response?.data || '');
  process.exit(1);
});
