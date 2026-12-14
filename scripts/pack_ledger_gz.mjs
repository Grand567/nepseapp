import fs from 'fs';
import zlib from 'zlib';
import path from 'path';
import { fileURLToPath } from 'url';
import { pipeline } from 'stream/promises';
import Database from 'better-sqlite3';
import { uploadLedgerSnapshotToR2, isR2Configured } from '../proxy/utils/cloudFloorsheetVault.mjs';

/**
 * Prunes heavy tick-level floorsheet_contracts down to the latest N trading sessions
 * before compressing the R2 cloud snapshot, preserving full daily_stock_summary and
 * daily_broker_ledger history while shrinking cold-boot DB size for 512 MB Render hosts.
 */
export function pruneSnapshotDbForCloud(snapDb, maxContractSessions = 5) {
  const limit = Math.max(1, Number(maxContractSessions) || 5);
  const hasContracts = snapDb
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='floorsheet_contracts'")
    .get();
  if (!hasContracts) {
    return { keptContractDates: 0, removedContracts: 0 };
  }

  const keepDates = snapDb
    .prepare('SELECT DISTINCT trade_date FROM floorsheet_contracts ORDER BY trade_date DESC LIMIT ?')
    .all(limit)
    .map((r) => r.trade_date)
    .filter(Boolean);

  if (keepDates.length === 0) {
    return { keptContractDates: 0, removedContracts: 0 };
  }

  const placeholders = keepDates.map(() => '?').join(',');
  const delRes = snapDb
    .prepare(`DELETE FROM floorsheet_contracts WHERE trade_date NOT IN (${placeholders})`)
    .run(...keepDates);

  return {
    keptContractDates: keepDates.length,
    removedContracts: Number(delRes?.changes || 0),
  };
}

const __packScriptDir = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT_DIR = path.resolve(__packScriptDir, '..');

export async function runPackLedgerGz() {
  console.log('Packing live SQLite ledger into proxy/data/drabyashree_ledger.db.gz ...');
  const candidateSrcs = [
    path.join(REPO_ROOT_DIR, 'proxy', 'data', 'drabyashree_ledger.db'),
    path.join(REPO_ROOT_DIR, 'proxy', 'proxy', 'data', 'drabyashree_ledger.db'),
    'proxy/data/drabyashree_ledger.db',
    'proxy/proxy/data/drabyashree_ledger.db',
  ];
  const destDb = path.join(REPO_ROOT_DIR, 'proxy', 'data', 'drabyashree_ledger.db');
  const destGz = path.join(REPO_ROOT_DIR, 'proxy', 'data', 'drabyashree_ledger.db.gz');
  const src = candidateSrcs.find(p => fs.existsSync(p)) || destDb;
  const tmpSnap = `${destDb}.pack.${process.pid}.tmp`;
  const tmpGz = `${destGz}.pack.${process.pid}.tmp`;

  // Copy to canonical location if different
  if (path.resolve(src) !== path.resolve(destDb)) {
    fs.copyFileSync(src, destDb);
    console.log(`Copied live DB from ${src} to ${destDb}`);
  }
  console.log(`Live DB: ${destDb} (${(fs.statSync(destDb).size / 1024 / 1024).toFixed(2)} MB)`);

  // Checkpoint WAL and take a clean consistent online SQLite backup snapshot before pruning & compressing
  const liveDb = new Database(destDb, { timeout: 10000 });
  try {
    liveDb.pragma('wal_checkpoint(TRUNCATE)');
    await liveDb.backup(tmpSnap);
  } finally {
    liveDb.close();
  }

  // Prune older tick contracts in the temporary snapshot only (keeps live DB untouched if run locally)
  const snapDb = new Database(tmpSnap, { timeout: 10000 });
  try {
    const pruneRes = pruneSnapshotDbForCloud(snapDb, 5);
    console.log(`Cloud snapshot contracts pruned: kept ${pruneRes.keptContractDates} sessions, removed ${pruneRes.removedContracts} rows`);
    snapDb.pragma('wal_checkpoint(TRUNCATE)');
    snapDb.exec('VACUUM');
    console.log(`Compacted cloud snapshot DB: ${(fs.statSync(tmpSnap).size / 1024 / 1024).toFixed(2)} MB`);
  } finally {
    snapDb.close();
  }

  const verifyDb = new Database(tmpSnap, { readonly: true });
  try {
    const chk = verifyDb.pragma('integrity_check');
    if (!Array.isArray(chk) || chk[0]?.integrity_check !== 'ok') {
      throw new Error(`Snapshot integrity_check failed: ${JSON.stringify(chk)}`);
    }
  } finally {
    verifyDb.close();
  }

  try {
    await pipeline(
      fs.createReadStream(tmpSnap),
      zlib.createGzip({ level: 9 }),
      fs.createWriteStream(tmpGz)
    );
    fs.renameSync(tmpGz, destGz);
    const gzStat = fs.statSync(destGz);
    fs.writeFileSync(`${destDb}.gz.applied`, `${gzStat.size}:${Math.trunc(gzStat.mtimeMs || 0)}`, 'utf8');
    console.log(`Successfully compressed to ${destGz} (${(gzStat.size / 1024 / 1024).toFixed(2)} MB)`);

    if (isR2Configured()) {
      await uploadLedgerSnapshotToR2(destGz);
    }
  } finally {
    try { if (fs.existsSync(tmpSnap)) fs.unlinkSync(tmpSnap); } catch (_) {}
    try { if (fs.existsSync(tmpGz)) fs.unlinkSync(tmpGz); } catch (_) {}
  }
}

const isMainScript = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainScript) {
  await runPackLedgerGz();
}
