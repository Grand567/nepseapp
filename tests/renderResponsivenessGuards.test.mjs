import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('runPostMarketFloorsheetCollector treats already-settled SQLite ledger sessions as complete on Render without archive_index re-crawl loops', () => {
  const serverSrc = fs.readFileSync('proxy/server.mjs', 'utf8');
  assert.match(
    serverSrc,
    /const isRenderSettledInSqlite = isRenderConstrainedHost && ledgerBrokerCnt >= 100;/,
    'server.mjs runPostMarketFloorsheetCollector must treat ledgerBrokerCnt >= 100 on Render as already settled in SQLite so ephemeral archive_index misses do not loop EOD crawls'
  );
});

test('broker-analysis queries exact needed lookback instead of forcing 40-day contracts scan for 1D', () => {
  const serverSrc = fs.readFileSync('proxy/server.mjs', 'utf8');
  assert.match(
    serverSrc,
    /const dbLookbackDays = \(!date && !fromDate && !toDate && days <= 5\) \? Math\.max\(days, 2\) : Math\.max\(days, 40\);/,
    'broker-analysis SQLite fast path must scope 1D/5D lookbacks tightly instead of forcing 40-day floorsheet_contracts GROUP BY scans'
  );
});

test('reconstructClosingOrderBook checks SQLite market_depth_history and market_depth_cache before falling back to empty_off_market', () => {
  const serverSrc = fs.readFileSync('proxy/server.mjs', 'utf8');
  assert.match(
    serverSrc,
    /FROM market_depth_history[\s\S]{0,2500}FROM market_depth_cache/,
    'reconstructClosingOrderBook must query SQLite market_depth_history / market_depth_cache after ephemeral cache loss'
  );
});

test('ledgerStore reconcileLedgerSessionsFromContracts bounds Render reconciliation dates and yields smoothly during rebuildHotCache', () => {
  const ls = fs.readFileSync('proxy/db/ledgerStore.js', 'utf8');
  assert.match(
    ls,
    /const maxDates = \(!force && isRenderMemoryConstrained\(\)\) \? 3 : 10;/,
    'reconcileLedgerSessionsFromContracts must bound Render date scans to 3 recent sessions unless forced'
  );
  assert.match(
    ls,
    /const yieldStep = isRender \? 5 : 10;/,
    'rebuildHotCache must yield every 5 symbols on 0.1-vCPU Render hosts'
  );
});

test('workers.mjs guards 5-minute EOD interval against redundant rescan when session is already settled in SQLite on Render', () => {
  const w = fs.readFileSync('proxy/workers.mjs', 'utf8');
  assert.match(
    w,
    /if \(IS_RENDER_CONSTRAINED && status\.nptTotalMinutes >= 960 && isSessionPreSyncedInSqlite\(db, sessionDate\)\)/,
    'workers.mjs 5-min EOD interval must mark already-synced sessions done on Render after 16:00 NPT without re-triggering heavy scans'
  );
});
