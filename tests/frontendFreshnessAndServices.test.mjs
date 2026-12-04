import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('sessionFreshness enforces strict NPT session_date checks and newest index selection', async () => {
  const sf = await import(`../src/utils/sessionFreshness.js?t=${Date.now()}`);
  assert.equal(typeof sf.isSessionPayloadFresh, 'function');
  assert.equal(typeof sf.pickNewestIndicesPayload, 'function');

  // Undated payloads rejected by default
  assert.equal(sf.isSessionPayloadFresh({ nepse: { value: 2600 } }, { expectedDate: '2026-12-03' }), false);
  // Prior session rejected
  assert.equal(sf.isSessionPayloadFresh({ businessDate: '2026-12-02' }, { expectedDate: '2026-12-03' }), false);
  // Settled current/newer session accepted
  assert.equal(sf.isSessionPayloadFresh({ businessDate: '2026-12-03' }, { expectedDate: '2026-12-03' }), true);

  const picked = sf.pickNewestIndicesPayload([
    { asOfDate: '2026-12-02', nepse: { value: 2590 } },
    { asOfDate: '2026-12-03', nepse: { value: 2615 } },
  ]);
  assert.equal(picked?.asOfDate, '2026-12-03');
  assert.equal(picked?.nepse?.value, 2615);
});

test('frontend sources do not silently downgrade historical date requests to live market, undated caches, or static JSON seeds', () => {
  const liveDataSrc = fs.readFileSync('src/utils/liveData.js', 'utf8');
  assert.match(liveDataSrc, /isMarketOpen\(/, 'isNepseLiveWindowNow must honor canonical isMarketOpen override');
  assert.doesNotMatch(
    liveDataSrc,
    /businessDate:\s*d\.businessDate\s*\|\|\s*new Date\(\)\.toISOString\(\)\.split\('T'\)\[0\]/,
    'fetchLiveStockQuote must not use UTC toISOString date'
  );
  assert.match(
    liveDataSrc,
    /source:\s*['"]historical_unavailable['"]/,
    'fetchLiveMarket must not fall through to today live market when a historical date returns empty'
  );

  const localLedgerSrc = fs.readFileSync('src/utils/localLedgerManager.ts', 'utf8');
  assert.doesNotMatch(
    localLedgerSrc,
    /!memCached\.session_date\s*\|\|\s*memCached\.session_date === targetSession/,
    'useTodayStaticAnalytics must reject undated cached entries'
  );

  const bfdSrc = fs.readFileSync('src/components/BrokerFlowDominanceService.tsx', 'utf8');
  assert.doesNotMatch(
    bfdSrc,
    /setHeatmapData\(latestBrokerMatrix\)/,
    'BrokerFlowDominanceService must not blindly overwrite live state with compile-time static broker_matrix_latest.json'
  );

  const servicesSrc = fs.readFileSync('src/components/services.tsx', 'utf8');
  assert.doesNotMatch(
    servicesSrc,
    /setData\(latestBrokerMatrix\)/,
    'BrokerHeatmapService in services.tsx must validate bundled latestBrokerMatrix freshness before calling setData'
  );

  const modalSrc = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');
  assert.match(
    modalSrc,
    /useTodayLiveTickStream|subscribeToFloorsheetStream/,
    'StockDetailModal must subscribe to real-time SSE tick/floorsheet streams during market hours'
  );
});
