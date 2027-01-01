import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateGrahamIntrinsicValue, calculatePeterLynchMetrics } from '../src/utils/quantEngine.js';
import { getPeerStocks } from '../src/utils/calculations.js';
import { buildTechnicalEdgeReport } from '../src/utils/technicalEdgeEngine.js';

test('Graham intrinsic value exposes honest downsideFromPricePct and premiumOverIntrinsicPct', () => {
  const g = calculateGrahamIntrinsicValue(14.85, 143.35, 411);
  assert.equal(g.isUndervalued, false);
  assert.ok(g.intrinsicValue > 218 && g.intrinsicValue < 220, `unexpected V*: ${g.intrinsicValue}`);
  assert.ok(g.downsideFromPricePct < -46 && g.downsideFromPricePct > -47.5, `unexpected downside: ${g.downsideFromPricePct}`);
  assert.ok(g.premiumOverIntrinsicPct > 87 && g.premiumOverIntrinsicPct < 88.5, `unexpected premium: ${g.premiumOverIntrinsicPct}`);
});

test('Peter Lynch does not fabricate EPS growth or auto-pass Stalwarts without YoY growth', () => {
  const l = calculatePeterLynchMetrics({ eps: 14.85, sector: 'Development Banks', pe: 27.68 }, 411);
  assert.equal(l.hasRealGrowth, false);
  assert.equal(l.peg, 0);
  assert.equal(l.isGarp, false);
  assert.match(l.pegStatus, /No Verified YoY EPS Growth/i);

  const lReal = calculatePeterLynchMetrics({ eps: 25, sector: 'Development Banks', pe: 20, epsGrowth: 20 }, 500);
  assert.equal(lReal.hasRealGrowth, true);
  assert.equal(lReal.peg, 1);
  assert.equal(lReal.isGarp, true);
});

test('getPeerStocks ranks same-sector peers by closest marketCap instead of alphabetically', () => {
  const shine = { symbol: 'SHINE', sector: 'Development Banks', marketCap: 21_800_000_000, turnover: 9_700_000, ltp: 411 };
  const all = [
    shine,
    { symbol: 'CORBL', sector: 'Development Banks', marketCap: 1_500_000_000, turnover: 500_000, ltp: 900 },
    { symbol: 'EDBL', sector: 'Development Banks', marketCap: 2_800_000_000, turnover: 1_200_000, ltp: 520 },
    { symbol: 'GBBL', sector: 'Development Banks', marketCap: 23_500_000_000, turnover: 11_000_000, ltp: 420 },
    { symbol: 'MNBBL', sector: 'Development Banks', marketCap: 25_000_000_000, turnover: 14_000_000, ltp: 405 },
    { symbol: 'KSBBL', sector: 'Development Banks', marketCap: 18_500_000_000, turnover: 8_500_000, ltp: 430 },
  ];
  const peers = getPeerStocks(shine, all).map((p) => p.symbol);
  assert.ok(!peers.slice(0, 3).includes('CORBL'), `CORBL should not be top-3 peer for SHINE: ${peers}`);
  assert.equal(peers[0], 'GBBL');
  assert.deepEqual(peers.slice(0, 3).sort(), ['GBBL', 'KSBBL', 'MNBBL']);
});

test('technicalEdgeEngine does not call RVOL 1.63x with rising OBV "near its 20-session baseline"', () => {
  // Build 40 unique sequential quiet baseline sessions then a mild +0.49% session with 1.7x volume
  const candles = [];
  const start = Date.UTC(2026, 10, 1);
  for (let i = 0; i < 40; i++) {
    const dt = new Date(start + i * 86400000).toISOString().slice(0, 10);
    const close = 400 + (i % 5 === 0 ? 1 : -0.5) + i * 0.25;
    candles.push({
      date: dt,
      open: close - 0.5,
      high: close + 1.5,
      low: close - 1.5,
      close,
      volume: 10000,
    });
  }
  const prev = candles[candles.length - 1];
  candles.push({
    date: '2026-12-15',
    open: prev.close,
    high: prev.close + 3,
    low: prev.close,
    close: Number((prev.close * 1.0049).toFixed(2)),
    volume: 17000,
  });
  const report = buildTechnicalEdgeReport(candles, { symbol: 'SHINE' });
  assert.ok(report, 'report should be generated');
  assert.notEqual(report.priceVolumeRead.verdict, 'NEUTRAL_FLOW');
  assert.equal(report.priceVolumeRead.verdict, 'HIGH_VOLUME_ABSORPTION');
  assert.doesNotMatch(report.priceVolumeRead.summary, /near its 20-session baseline/i);
});
