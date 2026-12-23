import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { aggregateBrokerMicrostructure } from '../src/utils/sharedBrokerAggregationEngine.js';

test('grossBuyConcentrationPct and grossSellConcentrationPct are matched Top-3 cohorts (bcr3 vs scr3)', () => {
  // 6 distinct buyers and 6 distinct sellers so bcr5BuyPct > bcr3BuyPct
  const trades = [
    { buyerMemberId: 4, sellerMemberId: 43, quantity: 300, rate: 415, amount: 124500, tradeDate: '2026-12-23' },
    { buyerMemberId: 17, sellerMemberId: 45, quantity: 250, rate: 415, amount: 103750, tradeDate: '2026-12-23' },
    { buyerMemberId: 71, sellerMemberId: 64, quantity: 150, rate: 416, amount: 62400, tradeDate: '2026-12-23' },
    { buyerMemberId: 59, sellerMemberId: 16, quantity: 100, rate: 415, amount: 41500, tradeDate: '2026-12-23' },
    { buyerMemberId: 58, sellerMemberId: 34, quantity: 100, rate: 416, amount: 41600, tradeDate: '2026-12-23' },
    { buyerMemberId: 10, sellerMemberId: 20, quantity: 100, rate: 416, amount: 41600, tradeDate: '2026-12-23' },
  ];

  const res = aggregateBrokerMicrostructure({
    symbol: 'GBBL',
    rawTrades: trades,
    days: 1,
    latestClose: 416.1,
  });

  // Top 3 buyers: 300 + 250 + 150 = 700 / 1000 = 70.0%
  // Top 5 buyers: 300 + 250 + 150 + 100 + 100 = 900 / 1000 = 90.0%
  assert.equal(res.bcr3BuyPct, 70);
  assert.equal(res.bcr5BuyPct, 90);
  assert.equal(res.scr3SellPct, 70);
  // Must be matched k=3 on both sides, NOT bcr5 (90%) vs scr3 (70%)
  assert.equal(res.grossBuyConcentrationPct, res.bcr3BuyPct);
  assert.equal(res.grossSellConcentrationPct, res.scr3SellPct);
});

test('StockDetailModal Check 2 harmonizes accumulationPressurePct with net Top-5 flow and prevents contradictory distribution copy', () => {
  const src = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');

  // 1. Should compute net accumulationPressurePct from topAccumulators / topDistributors (matching BrokerSmartMoneyCard)
  assert.match(
    src,
    /topAccumulators|topNetAccumulators/,
    'StockDetailModal Check 2 must read net topAccumulators/topNetAccumulators to match BrokerSmartMoneyCard'
  );

  // 2. Should NOT call evaluateOrderFlowVeto twice in the same Check 2 else block
  const check2Section = src.slice(
    src.indexOf('const cardOrderFlowVeto = evaluateOrderFlowVeto(realBrokerAnalysis, d);'),
    src.indexOf('// Check 3: Entry Price Timing & Safety')
  );
  const vetoCalls = (check2Section.match(/evaluateOrderFlowVeto\(/g) || []).length;
  assert.equal(vetoCalls, 1, `Expected 1 evaluateOrderFlowVeto call in Check 2, found ${vetoCalls}`);

  // 3. Should guard against claiming "Top selling brokers account for X% (vs Y% buy). Big players are offloading inventory." when buy >= sell
  assert.match(
    src,
    /grossSellPct\s*>\s*grossBuyPct/,
    'Check 2 distribution warning copy must guard on grossSellPct > grossBuyPct before claiming sellers exceed buyers'
  );
});
