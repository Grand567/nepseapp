import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import { calculateStockMetrics } from '../src/utils/stockMetrics.js';
import { evaluateOrderFlowVeto } from '../src/utils/sharedBrokerAggregationEngine.js';
import { detectCandlestickPatternsFromHistory } from '../src/utils/candlestickPatterns.js';
import { calculateFundamentalSummary } from '../src/utils/fundamentals.js';

test('1. stockMetrics distinguishes missing promoter/public split as null instead of fake 0% / 100% Public Float', () => {
  const m = calculateStockMetrics({
    symbol: 'TESTBANK',
    ltp: 414,
    listedShares: 66234832,
    eps: 14.5,
    bookValue: 155.68,
  }, []);
  assert.strictEqual(m.promoterPct, null, 'Missing promoterPercentage must be null, never defaulted to 0%');
  assert.strictEqual(m.publicPct, null, 'Missing publicPercentage must be null, never defaulted to 100%');
  assert.strictEqual(m.promoterShares, null, 'Missing promoterShares must be null');
  assert.strictEqual(m.publicShares, null, 'Missing publicShares must be null');
  assert.strictEqual(m.floatMarketCap, null, 'Float Market Cap must be null when public float % is unknown');

  const known = calculateStockMetrics({
    symbol: 'TESTBANK',
    ltp: 414,
    listedShares: 66234832,
    promoterPercentage: 50.88,
    publicPercentage: 49.12,
  }, []);
  assert.strictEqual(known.promoterPct, 50.88);
  assert.strictEqual(known.publicPct, 49.12);
  assert.ok(known.floatMarketCap > 0 && known.floatMarketCap < known.marketCap);
});

test('2. evaluateOrderFlowVeto does not fire Whale Dump veto when institutional buyers absorb >= sellers (BCR3 >= SCR3)', () => {
  const absorbed = evaluateOrderFlowVeto({
    totalVolume: 13491,
    businessDate: '2026-12-11',
    bcr3BuyPct: 98.78,
    bcr3SellPct: 45.25,
    scr3SellPct: 45.25,
    smartMoneyNetFlowPct: 53.53,
    topSellers: [{ brokerId: '19', sellQty: 4010, buyQty: 0, netQty: -4010 }],
  }, { volume: 13491, businessDate: '2026-12-11' });
  assert.strictEqual(absorbed.isVetoed, false, '98.8% institutional absorption vs 45.3% SCR3 must NOT veto as Whale Dump');

  const unabsorbedDump = evaluateOrderFlowVeto({
    totalVolume: 20000,
    businessDate: '2026-12-11',
    bcr3BuyPct: 28.0,
    bcr3SellPct: 62.0,
    scr3SellPct: 62.0,
    smartMoneyNetFlowPct: -34.0,
    topSellers: [{ brokerId: '19', sellQty: 6500, buyQty: 0, netQty: -6500 }],
  }, { volume: 20000, businessDate: '2026-12-11' });
  assert.strictEqual(unabsorbedDump.isVetoed, true, 'Unabsorbed >=25% seller dump with negative flow MUST still veto');
});

test('3. candlestickPatterns does not false-trigger Morning Star on 1-rupee flat sideways candles', () => {
  const sideways = [
    { date: '2026-12-01', open: 418, high: 420, low: 416.6, close: 417.1, volume: 26638 },
    { date: '2026-12-02', open: 418, high: 419.9, low: 417.1, close: 418, volume: 19543 },
    { date: '2026-12-03', open: 417, high: 420, low: 417, close: 418, volume: 23664 },
  ];
  const pats = detectCandlestickPatternsFromHistory(sideways);
  const dec03 = pats.find(p => p.date === '2026-12-03');
  assert.notStrictEqual(dec03?.id, 'morning_star', 'Flat sideways candles must not trigger Morning Star');

  const trueMorningStar = [
    { date: '2026-11-10', open: 440, high: 442, low: 420, close: 421, volume: 50000 },
    { date: '2026-11-11', open: 420, high: 422, low: 417, close: 419, volume: 18000 },
    { date: '2026-11-12', open: 421, high: 438, low: 420, close: 437, volume: 75000 },
  ];
  const truePats = detectCandlestickPatternsFromHistory(trueMorningStar);
  assert.strictEqual(truePats[0]?.id, 'morning_star', 'Genuine Morning Star must still be detected');
});

test('4. Fundamental summary keeps consistent pbv and uses explicit roe when valid', () => {
  const summary = calculateFundamentalSummary({
    symbol: 'TESTBANK',
    sector: 'Development Banks',
    ltp: 414,
    eps: 14.5,
    bookValue: 155.68,
    pe: 28.55,
    pbv: 2.66,
    roe: 9.31,
  });
  assert.strictEqual(summary.pbv, 2.66);
  assert.strictEqual(summary.roe, 9.31);
});

test('5. UI source invariants: full pattern list, SCR3 seller label, HNI threshold, and full live fundamentals fetch', () => {
  const gaugeSrc = fs.readFileSync('src/components/StockTechnicalGaugeCard.jsx', 'utf8');
  assert.ok(!gaugeSrc.includes('patternTimeline.slice(1, 12)'), 'View All patterns must not truncate at 12');
  assert.ok(gaugeSrc.includes('All Dates'), 'Technical card must offer All Dates OHLC view toggle');

  const modalSrc = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');
  assert.ok(!modalSrc.includes('Top Distributors</span>\r\n                      <span>BCR') && !modalSrc.includes('Top Distributors</span>\n                      <span>BCR'), 'Top Distributors must show SCR₃, not BCR₃');
  assert.ok(modalSrc.includes('SCR₃:'), 'Top Distributors must display SCR₃ concentration label');
  assert.ok(modalSrc.includes('pure1DBa?.totalTurnover || pure1DBa?.totalAmount'), '1D Session VWAP must support backend totalTurnover field');
  assert.ok(modalSrc.includes('Net Risk:Reward:'), 'Risk:Reward bar must clarify Net Risk:Reward');
  assert.ok(modalSrc.includes('!snap.listedShares') && modalSrc.includes('snap.promoterPercentage == null'), 'StockDetailModal must still fetch full stock-detail when snapshot misses shares or promoter split');

  const fvcSrc = fs.readFileSync('src/components/analyzer/FundamentalValuationCard.jsx', 'utf8');
  assert.ok(!fvcSrc.includes("const absVal = Math.abs(val).toFixed(1);\n      if (label === 'P/E')") || fvcSrc.includes("label === 'P/BV'"), 'FundamentalValuationCard must format P/BV to 2 decimals matching explanation');

  const bsmSrc = fs.readFileSync('src/components/stock/BrokerSmartMoneyCard.tsx', 'utf8');
  assert.ok(!bsmSrc.includes('avgBuyTicketKitta >= 90\n        ? \'HNI_MIX\'') && !bsmSrc.includes('avgBuyTicketKitta >= 90\r\n        ? \'HNI_MIX\''), '90-share retail trades must not be tagged HNI_MIX');
  assert.ok(bsmSrc.includes('Top Net Buyer ('), 'Short-timeframe card must label 1D net buyer accurately instead of Holding Broker');
});
