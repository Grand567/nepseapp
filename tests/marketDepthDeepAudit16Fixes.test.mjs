import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeTrendStructureMetrics,
  evaluateMarketDepthDecision,
} from '../src/utils/depthDecisionEngine.js';
import { calculateSellDetails } from '../src/utils/calculations.js';

const ROOT = process.cwd();
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeFlatSidewaysCandles(days = 60, base = 409) {
  const out = [];
  const start = new Date('2026-09-01');
  for (let i = 0; i < days; i++) {
    const dt = new Date(start.getTime() + i * 86400000);
    // Tiny ±1% choppy consolidation with slight late upward micro-drift (triggers fake DX=75 bug!)
    const drift = i >= days - 14 ? (i - (days - 14)) * 0.12 : Math.sin(i * 0.8) * 1.5;
    const c = +(base + drift).toFixed(2);
    out.push({
      date: dt.toISOString().slice(0, 10),
      open: +(c - 0.3).toFixed(2),
      high: +(c + 0.8).toFixed(2),
      low: +(c - 0.7).toFixed(2),
      close: c,
      volume: 15000,
    });
  }
  return out;
}

test('BUG-MD1: Net @ Bid subtracts statutory NEPSE brokerage, SEBON, DP fee, and CGT (5% vs 3.75% differ)', () => {
  const candles = makeFlatSidewaysCandles(60, 409);
  const depth = {
    isOffMarket: true,
    isSynthetic: true,
    bids: [{ price: 409.9, quantity: 347, orders: 4 }],
    asks: [{ price: 410.0, quantity: 3439, orders: 18 }],
  };
  const baseArgs = {
    symbol: 'SHINE',
    stock: { symbol: 'SHINE', ltp: 409.9, volume: 11415, turnover: 4665000, sector: 'Development Bank' },
    marketDepth: depth,
    candles,
    marketStatus: { isOpen: false, session: 'POST_MARKET' },
  };

  const resShort = evaluateMarketDepthDecision({
    ...baseArgs,
    holding: { isHolding: true, kitta: 100, wacc: 393.5, holdingPeriod: 'SHORT_TERM' },
  });
  const resLong = evaluateMarketDepthDecision({
    ...baseArgs,
    holding: { isHolding: true, kitta: 100, wacc: 393.5, holdingPeriod: 'LONG_TERM' },
  });

  const grossProfit = (409.9 - 393.5) * 100; // 1640
  const expectedShort = calculateSellDetails(100, 409.9, 393.5, 'short').netProfitLoss;
  const expectedLong = calculateSellDetails(100, 409.9, 393.5, 'long').netProfitLoss;

  assert.ok(resShort.netPnlSummary.netProfit < grossProfit - 150, `Short-term netProfit must subtract fees+CGT (got ${resShort.netPnlSummary.netProfit} vs gross ${grossProfit})`);
  assert.ok(Math.abs(resShort.netPnlSummary.netProfit - expectedShort) < 1, `Expected ${expectedShort}, got ${resShort.netPnlSummary.netProfit}`);
  assert.ok(Math.abs(resLong.netPnlSummary.netProfit - expectedLong) < 1, `Expected ${expectedLong}, got ${resLong.netPnlSummary.netProfit}`);
  assert.ok(resLong.netPnlSummary.netProfit > resShort.netPnlSummary.netProfit, '3.75% Long-Term CGT must yield higher Net Profit than 5% Short-Term CGT');
});

test('BUG-MD2: computeTrendStructureMetrics computes Wilder-smoothed ADX (not raw single-window DX=75 on sideways stock)', () => {
  const sideways = makeFlatSidewaysCandles(60, 409);
  const metrics = computeTrendStructureMetrics(sideways, 410.5);
  assert.ok(metrics.adx14 < 40, `Flat sideways consolidation with tiny 0.12/day micro-drift must NOT spike ADX > 40 (got ${metrics.adx14})`);
  assert.equal(metrics.isAdxExhausted, false, 'Sideways coil must NOT trigger ADX > 40 exhaustion trim');
});

test('BUG-MD3: Closed-market synthetic VAP depth must NOT poison settled 1D broker flow verdict or 5D Swing Radar', () => {
  const modalSrc = readSrc('src/components/StockDetailModal.jsx');
  assert.ok(!/isSyntheticOrderFlow\s*=\s*Boolean\(pure1DBa\?\.isSyntheticVap \|\| d\?\.isSyntheticVap \|\| marketDepth\?\.isSynthetic\)/.test(modalSrc), 'Unconditional marketDepth?.isSynthetic must NOT poison settled floorsheet isSyntheticOrderFlow');
  assert.ok(/marketDepth\?\.isSynthetic\s*&&\s*liveAccums\.length === 0\s*&&\s*liveDists\.length === 0/.test(modalSrc), 'Synthetic VAP depth flag must only mark order flow synthetic when no authentic settled broker lists exist');
});

test('BUG-MD4: Thin turnover (< Rs. 60L) caps Confluence below 100/100 & blocks A+ ADD; MarketDepthDecisionDesk fixes off-market VAP labels & ADD tile title', () => {
  const candles = makeFlatSidewaysCandles(60, 409);
  const ltp = candles[candles.length - 1].close;
  const brokerBull = { bcr3BuyPct: 70, bcr3SellPct: 50, smartMoneyNetFlowPct: 15, avgBuyingPrice: ltp * 0.995, top3RetentionPct: 78 };

  const resThin = evaluateMarketDepthDecision({
    symbol: 'SHINE',
    stock: { symbol: 'SHINE', ltp, volume: 11415, turnover: 4665000, sector: 'Development Bank' }, // Rs. 46.65L (< Rs. 60L)
    marketDepth: { isOffMarket: true, isSynthetic: true, bids: [{ price: ltp, quantity: 347, orders: 4 }], asks: [{ price: ltp + 0.1, quantity: 3439, orders: 18 }] },
    broker5D: brokerBull,
    broker15D: brokerBull,
    broker30D: brokerBull,
    candles,
    marketStatus: { isOpen: false, session: 'POST_MARKET' },
    holding: { isHolding: true, kitta: 100, wacc: ltp * 0.96, holdingPeriod: 'SHORT_TERM' },
    fundamentals: { eps: 16 },
  });

  assert.ok(resThin.score < 85, `Thin-turnover stock (Rs. 46.65L < Rs. 60L) must NOT receive 100/100 Confluence (got ${resThin.score})`);
  assert.notEqual(resThin.action, 'ADD_ON_RETEST', 'Thin-turnover stock (< Rs. 60L) must NOT announce A+ ADD_ON_RETEST');

  const deskSrc = readSrc('src/components/stock/MarketDepthDecisionDesk.jsx');
  assert.ok(/ADD_ON_RETEST/.test(deskSrc) && /Smart Add Limit Bid|Add Limit Bid/i.test(deskSrc), 'MarketDepthDecisionDesk Tile 1 must show Add Limit Bid (not Suggested Exit) when action === ADD_ON_RETEST');
  assert.ok(/Settled Session VAP Proxy|Last Session Tape CVD/.test(deskSrc), 'MarketDepthDecisionDesk must relabel Executable Depth / Live Tape CVD when off-market or synthetic');
});

test('BUG-MD5 & BUG-MD6: Symmetric Top-5 flow balance (immune to refresh mutation) & distributor % share <= 100% (net/net)', () => {
  const modalSrc = readSrc('src/components/StockDetailModal.jsx');
  assert.ok(/liveAccums\.slice\(0,\s*5\)\.reduce/.test(modalSrc), 'Live Flow Balance must sum Top-5 net accumulators symmetrically');
  assert.ok(/liveDists\.slice\(0,\s*5\)\.reduce/.test(modalSrc), 'Live Flow Balance must sum Top-5 net distributors symmetrically');
  assert.ok(/netAccums\.slice\(0,\s*5\)\.reduce/.test(modalSrc), 'Cumulative card must sum Top-5 net accumulators symmetrically');
  assert.ok(/netDists\.slice\(0,\s*5\)\.reduce/.test(modalSrc), 'Cumulative card must sum Top-5 net distributors symmetrically');
  assert.ok(!/Math\.round\(\(sellQty\s*\/\s*totalSellVol\)\s*\*\s*100\)/.test(modalSrc), 'Distributor % share must NEVER divide gross sellQty by net totalSellVol (>100% bug)');
});

test('BUG-MD7, BUG-MD8, BUG-MD9, BUG-MD10, BUG-MD11, BUG-MD14, BUG-MD15, BUG-MD16: Market Depth UI parity & copy fixes', () => {
  const modalSrc = readSrc('src/components/StockDetailModal.jsx');
  // BUG-MD7: No "BCR3 Sell:" typo in StockDetailModal
  assert.equal(/BCR3 Sell:/.test(modalSrc), false, 'StockDetailModal must label SCR3 Sell:, never BCR3 Sell:');
  // BUG-MD8: 5D Whale VWAP card separates LTP vs Whale diff from 5D Mkt VWAP
  assert.ok(/LTP vs Whale:/.test(modalSrc), '5D Whale VWAP card must explicitly label LTP vs Whale diff instead of appending (+0.6%) onto 5D Mkt VWAP');
  // BUG-MD9: Thin 1D Institutional Cornering downgrade
  assert.ok(/Thin Vol — Concentrated/.test(modalSrc), '1D Cumulative card must downgrade Institutional Cornering on thin turnover (< Rs. 60L)');
  // BUG-MD10: Off-market labels instead of Real-time / Live Refresh / LIVE FLOW BALANCE when closed
  assert.ok(/Session Flow Balance/.test(modalSrc), 'Closed market must show Session Flow Balance instead of Live Flow Balance');
  assert.ok(/Refresh Data/.test(modalSrc), 'Closed market must show Refresh Data instead of Live Refresh');
  // BUG-MD11: Strip duplicate (#id) from brokerName
  assert.ok(/stripDuplicateBrokerTag|replace\(\s*new RegExp/.test(modalSrc), '5D/1D broker rows must strip duplicate (#id) suffix from brokerName');
  // BUG-MD14: Reality Check banner gated against synthetic/off-market depth
  assert.ok(/!marketDepth\?\.isSynthetic\s*&&\s*!marketDepth\?\.isOffMarket/.test(modalSrc), 'Reality Check banner must not compare synthetic closed-market VAP as live pending bids');
  // BUG-MD15: Proper singular/plural "Trading Day" & "D Horizon"
  assert.ok(/Trading Day\$\{/.test(modalSrc) || /=== 1 \? 'Trading Day' : 'Trading Days'/.test(modalSrc), 'Sessions Analyzed must pluralize Trading Day / Trading Days properly');
  // BUG-MD16: Synthetic VAP guide disclaimer
  assert.ok(/Settled VAP Liquidity Proxy/.test(modalSrc), 'Plain-English guide must reflect VAP proxy when market is closed / synthetic');
});

test('BUG-MD12: depthDecisionEngine uses post-April-2026 dynamic circuit limit text (no hardcoded ±9.9%)', () => {
  const engineSrc = readSrc('src/utils/depthDecisionEngine.js');
  assert.equal(/Locked at \+9\.9% Upper Circuit/.test(engineSrc), false, 'Must not hardcode pre-April-2026 +9.9% Upper Circuit text');
  assert.equal(/Locked at -9\.9% Lower Circuit/.test(engineSrc), false, 'Must not hardcode pre-April-2026 -9.9% Lower Circuit text');
});
