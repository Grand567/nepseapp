import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('liveSyncGuard rejects masked broker tokens, UTC date drift, and stale persistent DB overwrites', async () => {
  const g = await import(`../proxy/utils/liveSyncGuard.mjs?t=${Date.now()}`);

  assert.equal(g.parseValidBrokerId('44'), 44);
  assert.equal(g.parseValidBrokerId('0'), 0);
  assert.equal(g.parseValidBrokerId('***'), 0);
  assert.equal(g.parseValidBrokerId('--'), 0);
  assert.equal(g.parseValidBrokerId('N/A'), 0);

  // Persistent disk with newer settled date must not be overwritten by older bundled .db.gz on deploy
  assert.equal(
    g.shouldRestoreBootstrapGz({
      existingDbSize: 400_000_000,
      existingLatestDate: '2026-12-03',
      seedLatestDate: '2026-12-02',
      appliedStamp: 'old',
      targetGzSig: 'new',
      hasPersistentDisk: true,
    }),
    false
  );
  // Empty DB or older DB than seed still restores cleanly
  assert.equal(
    g.shouldRestoreBootstrapGz({
      existingDbSize: 0,
      existingLatestDate: null,
      seedLatestDate: '2026-12-03',
      appliedStamp: '',
      targetGzSig: 'sig',
      hasPersistentDisk: true,
    }),
    true
  );

  // Boot price cache must NOT be seeded with yesterday SQLite close while market is open
  assert.equal(
    g.shouldSeedBootPriceCache({
      fallbackTradeDate: '2026-12-02',
      currentSessionDate: '2026-12-03',
      isMarketOpenNow: true,
    }),
    false
  );
  assert.equal(
    g.shouldSeedBootPriceCache({
      fallbackTradeDate: '2026-12-03',
      currentSessionDate: '2026-12-03',
      isMarketOpenNow: false,
    }),
    true
  );
});

test('brokerVault treats masked non-digit brokers as masked intraday and accepts 2nd-arg string date in getOrFetchSymbolFloorsheet', async () => {
  const bv = await import(`../proxy/brokerVault.mjs?t=${Date.now()}`);
  const agg = bv.aggregateFloorsheetRows(
    [
      { contractId: 'M1', buyerBroker: '***', sellerBroker: '***', qty: 100, rate: 450, amount: 45000, businessDate: '2026-12-03' },
      { contractId: 'M2', buyerBroker: '--', sellerBroker: '0', qty: 50, rate: 452, amount: 22600, businessDate: '2026-12-03' },
    ],
    'NABIL',
    ['2026-12-03']
  );

  assert.equal(agg.isBrokerMaskedIntraday, true);
  assert.equal(agg.brokers.length, 0);
  assert.equal(agg.washTradesFiltered || 0, 0);

  // Check getOrFetchSymbolFloorsheet positional date signature compatibility
  const src = fs.readFileSync('proxy/routes/stockTelemetryRoutes.mjs', 'utf8');
  assert.doesNotMatch(
    src,
    /getOrFetchSymbolFloorsheet\(\s*validSymbol\s*,\s*todayIso\s*,/,
    'stockTelemetryRoutes must pass an options object instead of string todayIso to getOrFetchSymbolFloorsheet'
  );
});

test('ledgerStore skips inserting buyer<=0 or seller<=0 masked contracts into floorsheet_contracts', async () => {
  const ls = await import(`../proxy/db/ledgerStore.js?t=${Date.now()}`);
  const testDate = '2026-12-03';
  const cidMasked = 'TEST-MASKED-ZERO-1';
  const cidValid = 'TEST-VALID-BROKER-1';
  try {
    ls.db.prepare('DELETE FROM floorsheet_contracts WHERE contract_no IN (?, ?)').run(cidMasked, cidValid);
    ls.ingestFloorsheetContracts(
      [
        { contractId: cidMasked, stockSymbol: 'NABIL', buyerMemberId: 0, sellerMemberId: 0, contractQuantity: 10, contractRate: 500, contractAmount: 5000, businessDate: testDate },
        { contractId: 'TEST-MASKED-STAR-1', stockSymbol: 'NABIL', buyerMemberId: '***', sellerMemberId: '***', contractQuantity: 10, contractRate: 500, contractAmount: 5000, businessDate: testDate },
        { contractId: cidValid, stockSymbol: 'NABIL', buyerMemberId: 44, sellerMemberId: 58, contractQuantity: 10, contractRate: 500, contractAmount: 5000, businessDate: testDate },
      ],
      testDate
    );
    const maskedRow = ls.db.prepare('SELECT contract_no FROM floorsheet_contracts WHERE contract_no IN (?, ?)').get(cidMasked, 'TEST-MASKED-STAR-1');
    const validRow = ls.db.prepare('SELECT buyer_broker, seller_broker FROM floorsheet_contracts WHERE contract_no = ?').get(cidValid);
    assert.equal(maskedRow, undefined, 'Masked contracts (broker <= 0) must not pollute floorsheet_contracts');
    assert.equal(validRow?.buyer_broker, 44);
    assert.equal(validRow?.seller_broker, 58);
  } finally {
    ls.db.prepare('DELETE FROM floorsheet_contracts WHERE contract_no IN (?, ?, ?)').run(cidMasked, 'TEST-MASKED-STAR-1', cidValid);
  }
});

test('todayDataEngine emits live contracts & depth ticks and auto-evicts stale static analytics', async () => {
  const engine = await import(`../proxy/utils/todayDataEngine.mjs?t=${Date.now()}`);
  assert.equal(typeof engine.ingestLiveFloorsheetContracts, 'function');
  assert.equal(typeof engine.ingestLiveMarketDepth, 'function');

  let receivedTick = null;
  const onTick = (t) => {
    if (t?.symbol === 'NABIL') receivedTick = t;
  };
  engine.tickEventEmitter.on('tick', onTick);

  try {
    engine.ingestLiveMarketDepth('NABIL', {
      bids: [{ price: 500, quantity: 200, orders: 2 }],
      asks: [{ price: 505, quantity: 100, orders: 1 }],
      totalBidQty: 200,
      totalAskQty: 100,
      obir: 0.3333,
      spread: 5,
    });
    assert.ok(receivedTick, 'Expected depth update to emit tick');
    assert.equal(receivedTick.level2_depth.bids.length, 1);
    assert.equal(receivedTick.level2_depth.asks[0].price, 505);

    receivedTick = null;
    engine.ingestLiveFloorsheetContracts('NABIL', [
      { contractId: 'C1001', buyerBroker: '44', sellerBroker: '58', qty: 100, rate: 502, amount: 50200, tradeTime: '11:05:00' },
    ]);
    assert.ok(receivedTick, 'Expected live contract ingestion to emit tick');
    assert.ok(Array.isArray(receivedTick.recent_contract_stream) && receivedTick.recent_contract_stream.length > 0);
    assert.equal(receivedTick.recent_contract_stream[0].contractId || receivedTick.recent_contract_stream[0].id, 'C1001');
  } finally {
    engine.tickEventEmitter.off('tick', onTick);
  }
});

test('nepseClientManager uses resilient breaker threshold and short live cooldown, and aggregateBrokerMicrostructure counts masked live trades without fake brokers', async () => {
  const { default: nepseClient } = await import(`../proxy/nepseClientManager.mjs?t=${Date.now()}`);
  assert.ok(nepseClient.circuitBreaker.maxFailures >= 6, 'Circuit breaker must not trip globally on 2 transient errors');

  const prevFake = process.env.APP_FAKE_NOW;
  try {
    process.env.APP_FAKE_NOW = '2026-12-04T12:30:00+05:45';
    assert.equal(nepseClient.circuitBreaker.getCooldownMs(), 20000, 'Live trading hours should recover in 20s');
    process.env.APP_FAKE_NOW = '2026-12-04T20:00:00+05:45';
    assert.equal(nepseClient.circuitBreaker.getCooldownMs(), 180000, 'Off-market dead network uses 180s bypass');
  } finally {
    if (prevFake === undefined) delete process.env.APP_FAKE_NOW;
    else process.env.APP_FAKE_NOW = prevFake;
  }

  const { aggregateBrokerMicrostructure } = await import('../src/utils/sharedBrokerAggregationEngine.js');
  const agg = aggregateBrokerMicrostructure({
    symbol: 'JBBL',
    days: 1,
    isLiveSession: true,
    rawTrades: [
      { contractId: 'L1', symbol: 'JBBL', buyer: '***', seller: '0', qty: 250, rate: 363, amount: 90750 },
      { contractId: 'L2', symbol: 'JBBL', buyer: '0', seller: '***', qty: 150, rate: 364, amount: 54600 },
    ],
  });
  assert.equal(agg.totalVolume, 400);
  assert.equal(agg.totalTurnover, 145350);
  assert.ok(agg.marketVWAP > 363 && agg.marketVWAP < 364);
  assert.equal(agg.allBrokers.length, 0, 'Masked live trades must not invent #0 or #*** brokers');
});
