import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSubscriptionTier } from '../proxy/middleware/resolveSubscriptionTier.mjs';
import {
  gateEmpiricalDotsSnapshot,
  gateEmpiricalDotSymbolResponse,
  gateEmpiricalDotsTracker,
  gateDualTierRadarResponse,
} from '../proxy/utils/proSignalGate.mjs';

function mockReqRes({ headers = {}, ip = '203.0.113.10' } = {}) {
  const resHeaders = {};
  const req = {
    headers,
    ip,
    socket: { remoteAddress: ip },
  };
  const res = {
    setHeader(k, v) { resHeaders[k.toLowerCase()] = v; },
    getHeader(k) { return resHeaders[k.toLowerCase()]; },
  };
  return { req, res, resHeaders };
}

test('resolveSubscriptionTier fails closed to free for unauthenticated public clients', () => {
  const { req, res, resHeaders } = mockReqRes({ ip: '203.0.113.10' });
  let nextCalled = false;
  resolveSubscriptionTier(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(req.isPro, false);
  assert.equal(req.subscriptionTier, 'free');
  assert.equal(resHeaders['x-drabyashree-tier'], 'free');
  assert.match(resHeaders['cache-control'], /private.*no-store/);
  assert.match(resHeaders['vary'], /x-device-id/i);
});

test('resolveSubscriptionTier rejects invalid or unknown device IDs as free', () => {
  const { req, res } = mockReqRes({
    ip: '203.0.113.10',
    headers: { 'x-device-id': 'DS-FAKE-9999' },
  });
  resolveSubscriptionTier(req, res, () => {});
  assert.equal(req.isPro, false);
  assert.equal(req.subscriptionTier, 'free');
});

test('resolveSubscriptionTier grants pro for valid ADMIN_API_KEY', () => {
  const prev = process.env.ADMIN_API_KEY;
  process.env.ADMIN_API_KEY = 'test-super-secret-admin-key';
  try {
    const { req, res, resHeaders } = mockReqRes({
      ip: '203.0.113.10',
      headers: { 'x-admin-key': 'test-super-secret-admin-key' },
    });
    resolveSubscriptionTier(req, res, () => {});
    assert.equal(req.isPro, true);
    assert.equal(req.subscriptionTier, 'pro');
    assert.equal(resHeaders['x-drabyashree-tier'], 'pro');
  } finally {
    if (prev === undefined) delete process.env.ADMIN_API_KEY;
    else process.env.ADMIN_API_KEY = prev;
  }
});

test('resolveSubscriptionTier honors x-simulate-tier: free even on localhost', () => {
  const { req, res } = mockReqRes({
    ip: '127.0.0.1',
    headers: { 'x-simulate-tier': 'free' },
  });
  resolveSubscriptionTier(req, res, () => {});
  assert.equal(req.isPro, false);
  assert.equal(req.subscriptionTier, 'free');
});

test('gateEmpiricalDotsSnapshot strips all Pro trade plans, S_SD, Stealth Radar, and stocks for Free clients', () => {
  const sampleSnapshot = {
    success: true,
    asOfDate: '2026-12-11',
    marketRegime: 'CHOP',
    fastGate: { exposure: 0, label: 'DEFENSIVE_CASH_0', breadthMa20Pct: 23.9 },
    counts: { scannedCount: 277, strongBuyCount: 3 },
    topSignals: [
      {
        symbol: 'GBBL',
        sector: 'Development Bank Limited',
        ltp: 414,
        stance: 'STRONG_BUY',
        convictionTier: 'A+',
        dotScore: 95,
        historicalWinRatePct: 90.9,
        matchedPatterns: ['A_PLUS_VCP_CORE'],
        ssd: { ssdPct: 90.2 },
        tradePlan: { entryPrice: 414, stopLossPrice: 376.74, targetPrice: 476.1 },
      },
      { symbol: 'MANDU', sector: 'Hydro Power', ltp: 848, stance: 'STRONG_BUY', convictionTier: 'A', dotScore: 94, tradePlan: { entryPrice: 848, stopLossPrice: 771.68, targetPrice: 1000.64 } },
      { symbol: 'SHINE', sector: 'Development Bank', ltp: 408, stance: 'BUY_SETUP', convictionTier: 'B', dotScore: 86, tradePlan: { entryPrice: 408, stopLossPrice: 371.28, targetPrice: 481.44 } },
    ],
    ssdMomentumTop10: [{ rank: 1, symbol: 'SHINE', ssdPct: 99.6, tradePlan: { entryPrice: 408 } }],
    stealthRadar: [{ symbol: 'MANDU', ltp: 848 }],
    stocks: { GBBL: { symbol: 'GBBL', tradePlan: { entryPrice: 414 } } },
  };

  const freeOut = gateEmpiricalDotsSnapshot(sampleSnapshot, { isPro: false, includeStocks: true });
  assert.equal(freeOut.tier, 'free');
  assert.equal(freeOut.gated, true);
  assert.equal(freeOut.fastGate.label, 'DEFENSIVE_CASH_0');
  assert.equal(freeOut.stocks, undefined);
  assert.deepEqual(freeOut.ssdMomentumTop10, []);
  assert.deepEqual(freeOut.stealthRadar, []);
  assert.equal(freeOut.lockedCounts.ssdMomentumTop10, 1);
  assert.equal(freeOut.lockedCounts.stealthRadar, 1);
  assert.equal(freeOut.lockedCounts.topSignals, 1);
  assert.equal(freeOut.topSignals.length, 2);
  assert.equal(freeOut.topSignals[0].symbol, 'GBBL');
  assert.equal(freeOut.topSignals[0].isLocked, true);
  assert.equal(freeOut.topSignals[0].tradePlan, undefined);
  assert.equal(freeOut.topSignals[0].dotScore, undefined);
  assert.equal(freeOut.topSignals[0].historicalWinRatePct, undefined);
  assert.equal(freeOut.topSignals[0].ssd, undefined);

  const proOut = gateEmpiricalDotsSnapshot(sampleSnapshot, { isPro: true, includeStocks: true });
  assert.equal(proOut.tier, 'pro');
  assert.equal(proOut.gated, false);
  assert.equal(proOut.topSignals.length, 3);
  assert.equal(proOut.topSignals[0].tradePlan.targetPrice, 476.1);
  assert.equal(proOut.ssdMomentumTop10.length, 1);
  assert.ok(proOut.stocks.GBBL);
});

test('gateEmpiricalDotSymbolResponse & gateEmpiricalDotsTracker & gateDualTierRadarResponse redact Free payloads cleanly', () => {
  const symFree = gateEmpiricalDotSymbolResponse({
    success: true,
    found: true,
    symbol: 'GBBL',
    asOfDate: '2026-12-11',
    prediction: { symbol: 'GBBL', ltp: 414, stance: 'STRONG_BUY', convictionTier: 'A+', dotScore: 95, tradePlan: { targetPrice: 476.1 } },
  }, { isPro: false });
  assert.equal(symFree.tier, 'free');
  assert.equal(symFree.prediction.isLocked, true);
  assert.equal(symFree.prediction.tradePlan, undefined);
  assert.equal(symFree.prediction.dotScore, undefined);

  const trackerFree = gateEmpiricalDotsTracker({
    success: true,
    summary: { openCount: 3, closedCount: 10, winRatePct: 70 },
    openSignals: [{ symbol: 'GBBL', entryPrice: 414 }],
    closedSignals: [{ symbol: 'NABIL', netReturnPct: 8.5 }],
  }, { isPro: false });
  assert.equal(trackerFree.tier, 'free');
  assert.deepEqual(trackerFree.openSignals, []);
  assert.equal(trackerFree.lockedOpenCount, 1);
  assert.equal(trackerFree.closedSignals.length, 1);
  assert.equal(trackerFree.summary.winRatePct, 70);

  const dualFree = gateDualTierRadarResponse({
    success: true,
    asOfDate: '2026-12-11',
    regime: 'CHOP',
    tier1: [{ symbol: 'GBBL', ltp: 414, entry: 414, stopLoss: 390, target: 460 }],
    tier2: [{ symbol: 'MANDU', ltp: 848, entry: 848 }],
  }, { isPro: false });
  assert.equal(dualFree.tier, 'free');
  assert.equal(dualFree.tier1.length, 1);
  assert.equal(dualFree.tier1[0].isLocked, true);
  assert.equal(dualFree.tier1[0].entry, undefined);
  assert.deepEqual(dualFree.tier2, []);
});
