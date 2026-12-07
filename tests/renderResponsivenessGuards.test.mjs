import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('runPostMarketFloorsheetCollector treats already-settled SQLite ledger sessions as complete on Render without archive_index re-crawl loops', () => {
  const serverSrc = fs.readFileSync('proxy/server.mjs', 'utf8');
  assert.match(
    serverSrc,
    /const isRenderSettledInSqlite = isRenderConstrainedHost && ledgerBrokerCnt >= 100 && summarySymCnt >= 100;/,
    'server.mjs runPostMarketFloorsheetCollector must treat ledgerBrokerCnt >= 100 && summarySymCnt >= 100 on Render as already settled in SQLite so ephemeral archive_index misses do not loop EOD crawls'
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

test('isFullMarketFloorsheet rejects 24-symbol 5,245-trade partial stub and accepts full >=100-symbol unmasked session', async () => {
  const bv = await import('../proxy/brokerVault.mjs');
  assert.equal(typeof bv.isFullMarketFloorsheet, 'function', 'brokerVault.mjs must export isFullMarketFloorsheet');

  const partialSyms = Array.from({ length: 24 }, (_, i) => `SYM${i + 1}`);
  const partialRows = Array.from({ length: 5245 }, (_, idx) => ({
    contractId: String(2026120700000001 + idx),
    stockSymbol: partialSyms[idx % partialSyms.length],
    buyerMemberId: '58',
    sellerMemberId: '45',
    contractQuantity: 10
  }));
  assert.equal(bv.isFullMarketFloorsheet(partialRows), false, '5,245 rows across only 24 symbols must be rejected as partial');

  const fullSyms = Array.from({ length: 140 }, (_, i) => `EQ${i + 1}`);
  const fullRows = Array.from({ length: 12000 }, (_, idx) => ({
    contractId: String(2026120700000001 + idx),
    stockSymbol: fullSyms[idx % fullSyms.length],
    buyerMemberId: '58',
    sellerMemberId: '45',
    contractQuantity: 10
  }));
  assert.equal(bv.isFullMarketFloorsheet(fullRows), true, '12,000 unmasked trades across 140 symbols must pass full-market check');
});

test('brokerVault enforces full-market breadth across disk/SQLite/Cloud/NOTS/ShareSansar/Chukul tiers', () => {
  const bvSrc = fs.readFileSync('proxy/brokerVault.mjs', 'utf8');
  assert.match(
    bvSrc,
    /const maxDraws = Math\.max\(16, Math\.ceil\(maxRecords \/ batchSize\) \+ 2\);/,
    'fetchShareSansarFloorsheet must scale draw limit with maxRecords instead of hardcapping at 16 pages (8,000 rows)'
  );
  assert.match(
    bvSrc,
    /HAVING COUNT\(\*\) >= 1000 AND COUNT\(DISTINCT symbol\) >= 100/,
    'getFullSessionFloorsheet latest-date SQLite query must require >= 100 distinct symbols'
  );
  assert.match(
    bvSrc,
    /isFullMarketFloorsheet\(deduplicatedTrades\)/,
    'Tier 1 NEPSE NOTS must require isFullMarketFloorsheet before saving or returning a full session'
  );
});

test('dailyFloorsheetCollector and server auto-archiver reject partial <100-symbol sessions and prevent stale 1D fallback', () => {
  const colSrc = fs.readFileSync('proxy/utils/dailyFloorsheetCollector.mjs', 'utf8');
  assert.match(
    colSrc,
    /isFullMarketFloorsheet\(cachedTrades\)/,
    'dailyFloorsheetCollector must reject cached partial <100-symbol files'
  );
  assert.match(
    colSrc,
    /isFullMarketFloorsheet\(trades\)/,
    'dailyFloorsheetCollector must refuse persisting or uploading partial <100-symbol batches as COMPLETE'
  );

  const serverSrc = fs.readFileSync('proxy/server.mjs', 'utf8');
  assert.match(
    serverSrc,
    /const isRenderSettledInSqlite = isRenderConstrainedHost && ledgerBrokerCnt >= 100 && summarySymCnt >= 100;/,
    'runPostMarketFloorsheetCollector must verify summarySymCnt >= 100 alongside ledgerBrokerCnt >= 100'
  );
  assert.match(
    serverSrc,
    /isLatestSummaryPartial/,
    '/api/broker-analysis/:symbol must bypass partial (<100 symbols) SQLite summary gaps on 1D lookups instead of serving stale prior dates'
  );
});
