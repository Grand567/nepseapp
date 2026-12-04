import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('backend live 1D floorsheet timeouts accommodate real ~8s NOTS responses and never fall back to yesterday ledger', () => {
  const ncm = fs.readFileSync('proxy/nepseClientManager.mjs', 'utf8');
  // Per-call timeout inside getSymbolLiveFloorsheet must be >= 8000ms (real NOTS takes ~8.3s)
  assert.match(
    ncm,
    /async getSymbolLiveFloorsheet[\s\S]{0,1200}timeoutMs:\s*Math\.min\(remainingMs,\s*(?:8500|9000|9500|10000)\)/,
    'getSymbolLiveFloorsheet per-page timeout must be >= 8500ms so live NOTS floorsheet does not abort prematurely'
  );

  const serverSrc = fs.readFileSync('proxy/server.mjs', 'utf8');
  // In /api/broker-analysis/:symbol, when isLiveToday1D is true, must synthesize live today payload instead of falling through to yesterday SQLite ledger
  assert.match(
    serverSrc,
    /if\s*\(\s*isLiveToday1D\s*\)[\s\S]{0,4500}live_intraday_quote_tape/,
    'server.mjs /api/broker-analysis/:symbol must return live_intraday_quote_tape for isLiveToday1D instead of falling through to yesterday SQLite ledger'
  );

  // refreshAndReadLiveSymbolContracts must merge fresh contracts with existing in-memory buffer rather than wiping on transient 0-row fetch
  assert.match(
    serverSrc,
    /mergeLiveContractsById/,
    'server.mjs must merge & deduplicate live intraday contracts in memory across polls'
  );

  const telemetrySrc = fs.readFileSync('proxy/routes/stockTelemetryRoutes.mjs', 'utf8');
  assert.match(
    telemetrySrc,
    /liveSessionOpen && requestedDays === 1[\s\S]{0,6000}live_intraday_quote_tape/,
    'stockTelemetryRoutes handleStockSmartMoney must never fall through to yesterday daily_broker_ledger during live 1D hours'
  );
  assert.doesNotMatch(
    telemetrySrc,
    /getOrFetchSymbolFloorsheet\(validSymbol,\s*\{[\s\S]{0,250}timeoutMs:\s*4500/,
    'stockTelemetryRoutes live 1D floorsheet timeout must be raised above 4500ms'
  );

  const bvSrc = fs.readFileSync('proxy/brokerVault.mjs', 'utf8');
  assert.match(
    bvSrc,
    /if\s*\(\s*dayRows\.length === 0 && !isLiveToday1D\s*\)/,
    'brokerVault getOrFetchSymbolFloorsheet must not fall back to yesterday candidateDates during isLiveToday1D'
  );
});

test('frontend liveData.js never serves yesterday bundled subfile for live unpinned 1D and accepts live quote tape', () => {
  const ld = fs.readFileSync('src/utils/liveData.js', 'utf8');
  assert.match(
    ld,
    /live_intraday_quote_tape/,
    'liveData.js must recognize live_intraday_quote_tape as a valid live 1D masked payload'
  );
  assert.match(
    ld,
    /if\s*\(\s*numDays <= 5 && !isAllTime && !\(isLive && numDays === 1 && !date\)\s*\)/,
    'liveData.js must not fall back to yesterday bundled subfiles during open NEPSE hours for unpinned 1D'
  );
});

test('Overview BrokerSmartMoneyCard, StockBrokerAnalysisTab 1D, and StockDetailModal stay live tick-by-tick without stale short-circuiting', () => {
  const bsm = fs.readFileSync('src/components/stock/BrokerSmartMoneyCard.tsx', 'utf8');
  // Must not unconditionally short-circuit live 1D on initialData
  assert.match(
    bsm,
    /const isStaleInitial1D\s*=/,
    'BrokerSmartMoneyCard must check whether initialData is stale/prior-session before short-circuiting live 1D'
  );
  assert.match(
    bsm,
    /live_intraday_quote_tape/,
    'BrokerSmartMoneyCard must recognize live_intraday_quote_tape as live masked intraday 1D'
  );

  const tab = fs.readFileSync('src/components/StockBrokerAnalysisTab.jsx', 'utf8');
  assert.match(
    tab,
    /propIsMaskedLive1D|isBrokerMaskedIntraday/,
    'StockBrokerAnalysisTab must accept live masked 1D payloads instead of rejecting when brokers.length === 0'
  );
  assert.match(
    tab,
    /refresh:\s*isMarketOpen\(\)\s*&&\s*Number\(d\)\s*===\s*1/,
    'StockBrokerAnalysisTab handleDaysSelect must force refresh=true for 1D during live hours'
  );
  assert.match(
    tab,
    /Live Tick-by-Tick Intraday Tape/,
    'StockBrokerAnalysisTab 1D must render live tick-by-tick intraday contracts while broker IDs are masked'
  );

  const modal = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');
  assert.match(
    modal,
    /\(activeTab === 'overview' \|\| activeTab === 'market_depth' \|\| activeTab === 'depth_broker'\) && \(!realMarketDepth \|\| realMarketDepth\.isFallback\) && !marketDepthLoading/,
    'StockDetailModal must eagerly fetch live Market Depth on overview tab too'
  );
  assert.match(
    modal,
    /fetchRealBrokerAnalysis\(d\.symbol,\s*brokerDays,\s*\{\s*refresh:\s*isMarketOpen\(\)\s*&&\s*brokerDays === 1\s*\}\)/,
    'StockDetailModal must force refresh=true for initial 1D fetch during live market hours'
  );
});
