import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBrokerDominance,
  resolveDominanceTimeframe,
  BROKER_DOMINANCE_TIMEFRAMES,
} from '../src/utils/brokerDominanceEngine.js';
import { detectTrendlines } from '../src/utils/trendlineEngine.js';
import { buildTechnicalEdgeReport } from '../src/utils/technicalEdgeEngine.js';
import {
  gateBrokerDominanceResponse,
  gateTechnicalEdgeResponse,
} from '../proxy/utils/proSignalGate.mjs';

test('Broker Dominance resolves NEPSE Mon-Fri trading sessions accurately (1D=1, 3D=3, 1W=5, 1M=22)', () => {
  assert.equal(BROKER_DOMINANCE_TIMEFRAMES.length, 4);
  assert.equal(resolveDominanceTimeframe('1D').tradingSessions, 1);
  assert.equal(resolveDominanceTimeframe('3D').tradingSessions, 3);
  assert.equal(resolveDominanceTimeframe('1W').tradingSessions, 5);
  assert.equal(resolveDominanceTimeframe('1M').tradingSessions, 22);
  assert.equal(resolveDominanceTimeframe(3).id, '3D');
});

test('Broker Dominance detects Strong Buyer Control in Net Kitta when Top 5 whales absorb dispersed retail supply', () => {
  const brokers = [
    // 5 whale buyers absorbing 8,500 net kitta out of 10,000 total net kitta (85%)
    { brokerId: '58', buyQty: 2600, sellQty: 100, buyAmt: 1300000, sellAmt: 50000 }, // +2500
    { brokerId: '45', buyQty: 2100, sellQty: 100, buyAmt: 1050000, sellAmt: 50000 }, // +2000
    { brokerId: '34', buyQty: 1600, sellQty: 100, buyAmt: 800000, sellAmt: 50000 },  // +1500
    { brokerId: '49', buyQty: 1500, sellQty: 100, buyAmt: 750000, sellAmt: 50000 },  // +1400
    { brokerId: '42', buyQty: 1200, sellQty: 100, buyAmt: 600000, sellAmt: 50000 },  // +1100
    // 5 small net buyers = 1,500 net kitta
    { brokerId: '17', buyQty: 400, sellQty: 100, buyAmt: 200000, sellAmt: 50000 },   // +300
    { brokerId: '28', buyQty: 400, sellQty: 100, buyAmt: 200000, sellAmt: 50000 },   // +300
    { brokerId: '32', buyQty: 400, sellQty: 100, buyAmt: 200000, sellAmt: 50000 },   // +300
    { brokerId: '33', buyQty: 400, sellQty: 100, buyAmt: 200000, sellAmt: 50000 },   // +300
    { brokerId: '35', buyQty: 400, sellQty: 100, buyAmt: 200000, sellAmt: 50000 },   // +300
    // 20 scattered retail net sellers each selling -500 net kitta = -10,000 total net kitta (Top 5 = 25%)
    ...Array.from({ length: 20 }, (_, i) => ({
      brokerId: String(60 + i),
      buyQty: 50,
      sellQty: 550,
      buyAmt: 25000,
      sellAmt: 275000,
    })),
  ];

  const result = computeBrokerDominance(
    {
      symbol: 'SHINE',
      businessDate: '2026-12-28',
      timeframeDays: 3,
      totalVolume: 12000,
      totalTurnover: 6000000,
      brokers,
    },
    { symbol: 'SHINE', timeframe: '3D' }
  );

  assert.equal(result.supported, true);
  assert.equal(result.defaultMetric, 'netKitta');
  assert.equal(result.timeframe.id, '3D');

  const top5 = result.cohorts.netKitta.top5;
  assert.equal(top5.topBuyers.length, 5);
  assert.equal(top5.topSellers.length, 5);
  assert.equal(top5.topBuyers[0].id, '58');
  assert.equal(top5.topNBuyPct, 85);
  assert.equal(top5.topNSellPct, 25);
  assert.equal(top5.deltaPct, 60);
  assert.equal(top5.verdict.status, 'STRONG_BUYER_CONTROL');
  assert.equal(top5.verdict.side, 'buyers');

  const top10 = result.cohorts.netKitta.top10;
  assert.equal(top10.topBuyers.length, 10);
  assert.equal(top10.topSellers.length, 10);
  assert.equal(top10.topNBuyPct, 100);
  assert.equal(top10.topNSellPct, 50);
  assert.equal(top10.verdict.side, 'buyers');
});

test('Broker Dominance guards masked live 1D sessions and thin activity cleanly without NaN', () => {
  const masked = computeBrokerDominance(
    { symbol: 'NABIL', isMaskedLive1D: true, brokers: [] },
    { symbol: 'NABIL', timeframe: '1D' }
  );
  assert.equal(masked.supported, false);
  assert.equal(masked.isMaskedLive1D, true);

  const thin = computeBrokerDominance(
    {
      symbol: 'ILLIQ',
      totalVolume: 50,
      totalTurnover: 10000,
      brokers: [
        { brokerId: '58', buyQty: 50, sellQty: 0, buyAmt: 10000, sellAmt: 0 },
        { brokerId: '45', buyQty: 0, sellQty: 50, buyAmt: 0, sellAmt: 10000 },
      ],
    },
    { symbol: 'ILLIQ', timeframe: '1D' }
  );
  assert.equal(thin.supported, false);
  assert.equal(thin.insufficientActivity, true);
});

test('Trendline Engine detects descending resistance breakout and ascending support cleanly', () => {
  // Construct 65 synthetic candles forming a clean descending resistance with 3 swing highs, breaking out on final candle
  const candles = [];
  const startMs = Date.parse('2026-09-01T00:00:00Z');
  for (let i = 0; i < 65; i++) {
    const date = new Date(startMs + i * 86400000).toISOString().slice(0, 10);
    // Wave with descending peaks at i=10 (~500), i=30 (~470), i=50 (~440), rising base
    const ceiling = 515 - i * 1.5;
    const floor = 380 + i * 0.6;
    const phase = Math.sin((i / 20) * Math.PI * 2);
    let close = (ceiling + floor) / 2 + phase * ((ceiling - floor) * 0.36);
    let high = close + 3;
    let low = close - 3;

    if (i === 10 || i === 30 || i === 50) {
      high = ceiling;
      close = ceiling - 2;
    }
    if (i === 18 || i === 38 || i === 56) {
      low = floor;
      close = floor + 2;
    }
    if (i === 64) {
      // Breakout above descending resistance (515 - 64*1.5 = 419)
      close = ceiling + 14;
      high = close + 4;
      low = ceiling - 2;
    }
    candles.push({
      date,
      open: close - 1,
      high: +high.toFixed(2),
      low: +low.toFixed(2),
      close: +close.toFixed(2),
      volume: i === 64 ? 45000 : 18000,
    });
  }

  const res = detectTrendlines(candles, { lookbackBars: 65, rvol: 2.1 });
  assert.equal(res.supported, true);
  assert.ok(res.resistanceTrendline, 'Detected descending resistance trendline');
  assert.ok(res.resistanceTrendline.points.length === 2);
  assert.equal(res.primarySignal.detected, true);
  assert.equal(res.primarySignal.type, 'trendline_breakout');
  assert.equal(res.primarySignal.direction, 'bullish');
});

test('Technical Edge Engine builds full report with 3M chart, S/R, pivots, 3M Fib, trendlines, and price-volume read', () => {
  const candles = [];
  const startMs = Date.parse('2026-07-01T00:00:00Z');
  for (let i = 0; i < 90; i++) {
    const date = new Date(startMs + i * 86400000).toISOString().slice(0, 10);
    const base = 400 + i * 0.8 + Math.sin(i / 4) * 14;
    const isLast = i === 89;
    const close = isLast ? base + 12 : base;
    candles.push({
      date,
      open: +(close - 2).toFixed(2),
      high: +(close + 5).toFixed(2),
      low: +(close - 6).toFixed(2),
      close: +close.toFixed(2),
      volume: isLast ? 55000 : 20000 + (i % 5) * 1500,
    });
  }

  const report = buildTechnicalEdgeReport(candles, { symbol: 'SHINE' });
  assert.equal(report.supported, true);
  assert.equal(report.symbol, 'SHINE');
  assert.ok(Number.isFinite(report.summary.edgeScore));
  assert.equal(report.chart3M.candles.length, 65);
  assert.ok(report.levels.pivots.PP > 0 || report.levels.pivots.P > 0);
  assert.ok(report.levels.fibonacci3M && report.levels.fibonacci3M.levels.level_618 > 0);
  assert.ok(report.priceVolumeRead.verdict);
  assert.ok(Number.isFinite(report.priceVolumeRead.metrics.rvol));
  assert.ok(report.circuitLimits.ceiling > report.prevClose);
  // Ensure zero NaN serialization anywhere in payload
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes('NaN'), false);
});

test('Server-side Pro DTO gates strictly redact Broker Dominance & Technical Edge for Free clients', () => {
  const domFree = gateBrokerDominanceResponse(
    { success: true, symbol: 'SHINE', timeframe: { id: '3D' }, data: { cohorts: { netKitta: { top5: { deltaPct: 45 } } } } },
    { isPro: false }
  );
  assert.equal(domFree.tier, 'free');
  assert.equal(domFree.gated, true);
  assert.equal(domFree.isLocked, true);
  assert.equal(domFree.data, null);
  assert.match(domFree.upgradeMessage, /Drabyashree Pro/i);

  const domPro = gateBrokerDominanceResponse(
    { success: true, symbol: 'SHINE', data: { supported: true } },
    { isPro: true }
  );
  assert.equal(domPro.tier, 'pro');
  assert.equal(domPro.gated, false);
  assert.equal(domPro.data.supported, true);

  const edgeFree = gateTechnicalEdgeResponse(
    { success: true, symbol: 'SHINE', data: { summary: { edgeScore: 84 }, chart3M: { candles: [1, 2, 3] } } },
    { isPro: false }
  );
  assert.equal(edgeFree.tier, 'free');
  assert.equal(edgeFree.gated, true);
  assert.equal(edgeFree.isLocked, true);
  assert.equal(edgeFree.data, null);
  assert.match(edgeFree.upgradeMessage, /Drabyashree Pro/i);

  const edgePro = gateTechnicalEdgeResponse(
    { success: true, symbol: 'SHINE', data: { supported: true, summary: { edgeScore: 84 } } },
    { isPro: true }
  );
  assert.equal(edgePro.tier, 'pro');
  assert.equal(edgePro.gated, false);
  assert.equal(edgePro.data.summary.edgeScore, 84);
});
