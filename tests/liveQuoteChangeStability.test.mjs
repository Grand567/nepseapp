import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('liveSyncGuard reconciles quote change consistently and detects stale prior-session snapshots', async () => {
  const g = await import(`../proxy/utils/liveSyncGuard.mjs?t=${Date.now()}`);

  assert.equal(typeof g.reconcileLiveQuoteRow, 'function', 'reconcileLiveQuoteRow must be exported');
  assert.equal(typeof g.isStaleMarketSnapshot, 'function', 'isStaleMarketSnapshot must be exported');

  // Case 1: warmMarketCache style row missing change/pChange must compute exact change from ltp - prevClose
  const warmRow = g.reconcileLiveQuoteRow(
    {
      symbol: 'GLBSL',
      ltp: 1345,
      previousClose: 1325,
      businessDate: '2026-12-09',
      totalTradedQuantity: 500,
      totalTrades: 5,
    },
    { todayIso: '2026-12-09', isMarketOpen: true }
  );
  assert.equal(warmRow.prevClose, 1325);
  assert.equal(warmRow.change, 20);
  assert.equal(warmRow.pointChange, 20);
  assert.equal(warmRow.pChange, 1.51);
  assert.equal(warmRow.percentageChange, 1.51);

  // Case 2: Whole-snapshot staleness detection when market is open on 2026-12-09 but rows are from 2026-12-08
  const staleBatch = [
    { symbol: 'GLBSL', ltp: 1345, prevClose: 1325, change: 20, businessDate: '2026-12-08' },
    { symbol: 'NABIL', ltp: 520, prevClose: 510, change: 10, businessDate: '2026-12-08' },
  ];
  assert.equal(g.isStaleMarketSnapshot(staleBatch, '2026-12-09'), true);

  const liveBatch = [
    { symbol: 'NABIL', ltp: 520, prevClose: 510, change: 10, businessDate: '2026-12-09' },
    { symbol: 'GLBSL', ltp: 1345, prevClose: 1325, change: 20, businessDate: '2026-12-08' },
  ];
  assert.equal(g.isStaleMarketSnapshot(liveBatch, '2026-12-09'), false);

  // Case 3: In a live 2026-12-09 session, an untraded-today stock carrying 2026-12-08 businessDate
  // must reset today's prevClose to yesterday's close (1345) and change to 0 (not +20)
  const untradedToday = g.reconcileLiveQuoteRow(
    {
      symbol: 'GLBSL',
      ltp: 1345,
      previousClose: 1325,
      pointChange: 20,
      percentageChange: 1.51,
      totalTradedQuantity: 195,
      totalTradedValue: 261820,
      totalTrades: 9,
      businessDate: '2026-12-08',
    },
    { todayIso: '2026-12-09', isMarketOpen: true, resetUntradedPriorSession: true }
  );
  assert.equal(untradedToday.prevClose, 1345);
  assert.equal(untradedToday.change, 0);
  assert.equal(untradedToday.pChange, 0);
  assert.equal(untradedToday.volume, 0);
  assert.equal(untradedToday.trades, 0);
  assert.equal(untradedToday.isUntraded, true);
  assert.equal(untradedToday.businessDate, '2026-12-09');
});

test('todayDataEngine preserves prev_close across depth and floorsheet ticks without zero-change clobbering', async () => {
  const engine = await import(`../proxy/utils/todayDataEngine.mjs?t=${Date.now()}`);
  const sym = 'TESTFLICKER';

  const received = [];
  const onTick = (t) => {
    if (t?.symbol === sym) received.push(structuredClone(t));
  };
  engine.tickEventEmitter.on('tick', onTick);

  try {
    // 1. Cold depth tick WITHOUT prev_close must mark has_prev_close: false (not claim authoritative 0 change)
    engine.ingestLiveMarketDepth(sym, {
      ltp: 1345,
      bids: [{ price: 1340, quantity: 100, orders: 1 }],
      asks: [{ price: 1350, quantity: 100, orders: 1 }],
    });
    assert.equal(received.length, 1);
    assert.equal(received[0].quote.has_prev_close, false);

    // 2. Depth tick WITH previousClose must populate prev_close and point_change accurately
    engine.ingestLiveMarketDepth(sym, {
      ltp: 1345,
      previousClose: 1325,
      openPrice: 1350,
      highPrice: 1364,
      lowPrice: 1320,
      volume: 195,
      bids: [{ price: 1340, quantity: 100, orders: 1 }],
      asks: [{ price: 1350, quantity: 100, orders: 1 }],
    });
    assert.equal(received.length, 2);
    assert.equal(received[1].quote.prev_close, 1325);
    assert.equal(received[1].quote.point_change, 20);
    assert.equal(received[1].quote.p_change, 1.51);
    assert.equal(received[1].quote.has_prev_close, true);
    assert.equal(received[1].quote.total_volume, 195);

    // 3. Subsequent floorsheet tick WITHOUT prev_close must keep prev_close=1325 and point_change=20 (never reset to 0)
    engine.ingestLiveFloorsheetContracts(sym, [
      { contractId: 'CF-1', buyerBroker: '44', sellerBroker: '58', qty: 10, rate: 1345, amount: 13450, tradeTime: '12:25:00' },
    ]);
    assert.equal(received.length, 3);
    assert.equal(received[2].quote.prev_close, 1325);
    assert.equal(received[2].quote.point_change, 20);
    assert.equal(received[2].quote.p_change, 1.51);
    assert.equal(received[2].quote.has_prev_close, true);
  } finally {
    engine.tickEventEmitter.off('tick', onTick);
  }
});

test('quoteReconciler prevents millisecond 0-vs-20 SSE/poll flicker and flags stale session dates', async () => {
  const { mergeSseQuoteTick, reconcileDisplayQuote } = await import(`../src/utils/quoteReconciler.js?t=${Date.now()}`);

  // Prev quote from poll has authentic prevClose=1325, change=20, volume=195
  const prevPollQuote = {
    symbol: 'GLBSL',
    ltp: 1345,
    previousClose: 1325,
    change: 20,
    pChange: 1.51,
    volume: 195,
    turnover: 261820,
    trades: 9,
  };

  // Depth-only SSE tick arrives with prev_close=1345, point_change=0, total_volume=0, has_prev_close=false
  const depthOnlySse = {
    ltp: 1345,
    prev_close: 1345,
    point_change: 0,
    p_change: 0,
    has_prev_close: false,
    total_volume: 0,
    total_turnover: 0,
    total_trades: 0,
  };

  const merged = mergeSseQuoteTick(prevPollQuote, depthOnlySse, { symbol: 'GLBSL', prevClose: 1325 });
  assert.equal(merged.previousClose, 1325, 'Must not clobber established previousClose with synthetic ltp');
  assert.equal(merged.change, 20, 'Must not flicker change to 0');
  assert.equal(merged.pChange, 1.51, 'Must not flicker pChange to 0');
  assert.equal(merged.volume, 195, 'Must not clobber positive volume with 0 from depth-only SSE tick');

  // Even without has_prev_close flag, synthetic prev_close === ltp && point_change === 0 must not clobber known prevClose !== ltp
  const legacySyntheticSse = {
    ltp: 1345,
    prev_close: 1345,
    point_change: 0,
    p_change: 0,
    total_volume: 0,
  };
  const mergedLegacy = mergeSseQuoteTick(prevPollQuote, legacySyntheticSse, { symbol: 'GLBSL', prevClose: 1325 });
  assert.equal(mergedLegacy.previousClose, 1325);
  assert.equal(mergedLegacy.change, 20);

  // If authentic SSE tick reports real trade change (e.g. ltp moved to 1350, prev_close=1325)
  const realTradeSse = {
    ltp: 1350,
    prev_close: 1325,
    point_change: 25,
    p_change: 1.89,
    has_prev_close: true,
    total_volume: 210,
  };
  const mergedReal = mergeSseQuoteTick(prevPollQuote, realTradeSse, { symbol: 'GLBSL', prevClose: 1325 });
  assert.equal(mergedReal.ltp, 1350);
  assert.equal(mergedReal.previousClose, 1325);
  assert.equal(mergedReal.change, 25);
  assert.equal(mergedReal.pChange, 1.89);
  assert.equal(mergedReal.volume, 210);

  // Display reconciliation must enforce change === ltp - prevClose and detect stale prior-session businessDate
  const reconciled = reconcileDisplayQuote({
    ltp: 1345,
    prevClose: 1325,
    change: 0,
    pChange: 0,
    businessDate: '2026-12-08',
    activeSessionDate: '2026-12-09',
    isMarketOpen: true,
  });
  assert.equal(reconciled.change, 20);
  assert.equal(reconciled.pChange, 1.51);
  assert.equal(reconciled.isStaleSession, true);

  const reconciledFlat = reconcileDisplayQuote({
    ltp: 1345,
    prevClose: 1345,
    change: 20,
    pChange: 1.51,
    businessDate: '2026-12-09',
    activeSessionDate: '2026-12-09',
    isMarketOpen: true,
  });
  assert.equal(reconciledFlat.change, 0, 'Mismatched change=+20 when ltp===prevClose must reconcile to 0');
  assert.equal(reconciledFlat.pChange, 0);
  assert.equal(reconciledFlat.isStaleSession, false);
});

test('proxy/server.mjs buildSingleStockPriceResponse and warmMarketCache preserve change and businessDate invariants', () => {
  const srv = fs.readFileSync('proxy/server.mjs', 'utf8');
  assert.doesNotMatch(
    srv,
    /percentageChange:\s*0,\s*pointChange:\s*0,\s*totalTradedQuantity:\s*h\.volume/,
    '/api/securities/:symbol/price history fallback must compute change from prior close instead of hardcoding 0'
  );
  assert.match(
    srv,
    /reconcileLiveQuoteRow/,
    'proxy/server.mjs must use reconcileLiveQuoteRow to keep warmMarketCache & live endpoints consistent'
  );
});
