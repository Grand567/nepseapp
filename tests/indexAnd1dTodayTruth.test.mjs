import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('reconcileMarketIndicesCandidates preserves authoritative live/closing index and anchors intraday-only fallback to prior close', async () => {
  const mod = await import(`../src/utils/quoteReconciler.js?t=${Date.now()}`);
  assert.equal(typeof mod.reconcileMarketIndicesCandidates, 'function', 'reconcileMarketIndicesCandidates must be exported');

  const authoritativeToday = {
    nepse: {
      index: 'NEPSE Index',
      value: 2610.50,
      prevClose: 2595.00,
      change: 15.50,
      pChange: 0.60,
      open: 2598.09,
      high: 2612.00,
      low: 2594.00,
      turnover: 4200000000,
    },
    asOfDate: '2026-12-09',
  };

  const intradayFeed = {
    nepse: {
      index: 'NEPSE Index',
      value: 2598.83,
      prevClose: 2598.09,
      change: 0.74,
      pChange: 0.03,
      open: 2598.09,
      high: 2600.00,
      low: 2590.00,
      turnover: 3190000000,
    },
    asOfDate: '2026-12-09',
  };

  // Both during live hours and post-close, same-day authoritative candidate must NOT be overwritten by intradayFeed
  for (const isMarketOpen of [true, false]) {
    const res = mod.reconcileMarketIndicesCandidates({
      authoritativeCandidates: [authoritativeToday],
      intradayFeed,
      todayIso: '2026-12-09',
      isMarketOpen,
    });
    assert.equal(res.nepse.value, 2610.50);
    assert.equal(res.nepse.prevClose, 2595.00);
    assert.equal(res.nepse.change, 15.50);
    assert.equal(res.nepse.pChange, 0.60);
    assert.equal(res.nepse.low, 2590.00);
    assert.equal(res.nepse.high, 2612.00);
  }

  // When authoritative candidate is stale (yesterday 2026-12-08) and intradayFeed is today, anchor prevClose to yesterday's close (2590.00)
  const yesterdayAuthoritative = {
    nepse: {
      index: 'NEPSE Index',
      value: 2590.00,
      prevClose: 2580.00,
      change: 10.00,
      pChange: 0.39,
    },
    asOfDate: '2026-12-08',
  };

  const fallbackRes = mod.reconcileMarketIndicesCandidates({
    authoritativeCandidates: [yesterdayAuthoritative],
    intradayFeed,
    todayIso: '2026-12-09',
    isMarketOpen: false,
  });
  assert.equal(fallbackRes.nepse.value, 2598.83);
  assert.equal(fallbackRes.nepse.prevClose, 2590.00);
  assert.equal(fallbackRes.nepse.change, 8.83);
  assert.equal(fallbackRes.nepse.pChange, 0.34);
});

test('isStaleMiddayIndexSnapshot invalidates premature 15:01 NPT closing snapshot and intraday fallback post-15:05 NPT', async () => {
  const { isStaleMiddayIndexSnapshot } = await import(`../proxy/utils/indexFreshness.mjs?t=${Date.now()}`);
  const postCloseNow = new Date('2026-12-09T09:35:00.000Z'); // 15:20 NPT

  // Premature 15:01 NPT (09:16 UTC) snapshot marked isClosing: true must be stale at 15:20 NPT
  const prematureClose = {
    nepse: { value: 2598.83 },
    asOfDate: '2026-12-09',
    isClosing: true,
    timestamp: Date.parse('2026-12-09T09:16:00.000Z'), // 15:01 NPT
  };
  assert.equal(
    isStaleMiddayIndexSnapshot(prematureClose, '2026-12-09', {
      now: postCloseNow,
      marketStatus: { isOpen: false, isPreOpen: false },
    }),
    true
  );

  // Settled 15:05 NPT (09:20 UTC) snapshot must remain valid
  const settledClose = {
    nepse: { value: 2610.50 },
    asOfDate: '2026-12-09',
    isClosing: true,
    timestamp: Date.parse('2026-12-09T09:20:00.000Z'), // 15:05 NPT
  };
  assert.equal(
    isStaleMiddayIndexSnapshot(settledClose, '2026-12-09', {
      now: postCloseNow,
      marketStatus: { isOpen: false, isPreOpen: false },
    }),
    false
  );

  // Intraday fallback snapshot must be invalidated post-15:05 NPT
  const intradayFallback = {
    nepse: { value: 2598.83 },
    asOfDate: '2026-12-09',
    isClosing: true,
    isIntradayFallback: true,
    timestamp: Date.parse('2026-12-09T09:25:00.000Z'), // 15:10 NPT
  };
  assert.equal(
    isStaleMiddayIndexSnapshot(intradayFallback, '2026-12-09', {
      now: postCloseNow,
      marketStatus: { isOpen: false, isPreOpen: false },
    }),
    true
  );
});

test('backend 1D post-close on-demand fetch and eod_sync cron invariants are present', () => {
  const telemetrySrc = fs.readFileSync('proxy/routes/stockTelemetryRoutes.mjs', 'utf8');
  assert.match(telemetrySrc, /isPostCloseToday1D/, 'stockTelemetryRoutes must support post-close on-demand today 1D');

  const bvSrc = fs.readFileSync('proxy/brokerVault.mjs', 'utf8');
  assert.match(bvSrc, /isPostCloseTodayOnDemand/, 'brokerVault must support post-close on-demand today floorsheet fetch');
  assert.match(bvSrc, /if\s*\(\s*dayRows\.length === 0 && !isLiveToday1D\s*\)/, 'brokerVault fallback invariant must stay intact');

  const srvSrc = fs.readFileSync('proxy/server.mjs', 'utf8');
  assert.match(srvSrc, /isPostCloseMissingToday1D/, 'server.mjs /api/broker-analysis/:symbol must attempt on-demand today fetch post-close');

  const ymlSrc = fs.readFileSync('.github/workflows/eod_sync.yml', 'utf8');
  assert.match(ymlSrc, /cron:\s*'30 9 \* \* 1-5'/, 'eod_sync.yml primary cron must trigger at 15:15 NPT (09:30 UTC)');
});
