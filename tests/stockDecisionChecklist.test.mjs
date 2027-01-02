// tests/stockDecisionChecklist.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRiskPositionSize,
  computeTopBrokerChurnPct,
  evaluateFiveGateBuyChecklist,
} from '../src/utils/stockDecisionChecklist.js';
import { isLockInSupplyCliffTrap } from '../src/utils/scanners.js';
import { evaluateNrbRegulatorySafety } from '../src/utils/quantEngine.js';

test('computeRiskPositionSize enforces 1% risk and 10-kitta NEPSE lots', () => {
  // Entry 400, SL 380 -> risk/share = 20. On Rs. 1,00,000, 1% risk = Rs. 1,000 -> 50 kitta
  const s1 = computeRiskPositionSize(400, 380, 100000, 1.0);
  assert.equal(s1.kitta, 50);
  assert.equal(s1.maxRiskNpr, 1000);
  assert.equal(s1.capitalDeployed, 20000);

  // Breached stop-loss returns null
  assert.equal(computeRiskPositionSize(400, 410, 100000, 1.0), null);
});

test('computeTopBrokerChurnPct distinguishes clean accumulation from wash churn', () => {
  const clean = [
    { buyVol: 10000, sellVol: 500 },
    { buyVol: 8000, sellVol: 1000 },
  ];
  assert.ok(computeTopBrokerChurnPct(clean, 5) < 15);

  const churny = [
    { buyVol: 10000, sellVol: 8500 },
    { buyVol: 9000, sellVol: 7500 },
  ];
  assert.ok(computeTopBrokerChurnPct(churny, 5) > 80);
});

test('evaluateFiveGateBuyChecklist vetoes loss-makers, high NPL, high churn, and 45D lock-in cliffs', () => {
  // 1. Loss-maker + lock-in cliff -> hard VETO
  const bad = evaluateFiveGateBuyChecklist({
    stock: { symbol: 'SINDU', sector: 'Development Banks', ltp: 340 },
    fundamentals: { eps: -44.59, npl: 8.2 },
    brokerAnalysis: { brokers: [{ buyVol: 10000, sellVol: 6000 }] }, // 60% churn
    entryExitPlan: { levels: { stopLoss: 320, target1: 380 }, netRR: 2.0 },
    isMarketOpenNow: false,
    lockInDaysRemaining: 25,
  });
  assert.equal(bad.overallStatus, 'VETO');
  assert.equal(bad.gates.find((g) => g.id === 'fundamentals').status, 'VETO');
  assert.equal(bad.gates.find((g) => g.id === 'broker_dominance').status, 'VETO');
  assert.equal(bad.gates.find((g) => g.id === 'lockin').status, 'VETO');

  // 2. Clean profitable stock after-hours -> WAIT_OPEN (honest about closed market depth)
  const cleanClosed = evaluateFiveGateBuyChecklist({
    stock: { symbol: 'GBBL', sector: 'Development Banks', ltp: 400 },
    fundamentals: { eps: 14.5, npl: 2.8, car: 12.6 },
    brokerAnalysis: { smartMoneyNetFlowPct: 18.5, brokers: [{ buyVol: 12000, sellVol: 1200 }] },
    entryExitPlan: { levels: { stopLoss: 380, target1: 445 }, netRR: 2.1 },
    isMarketOpenNow: false,
    lockInDaysRemaining: null,
  });
  assert.equal(cleanClosed.overallStatus, 'WAIT_OPEN');
  assert.equal(cleanClosed.vetoCount, 0);
  assert.equal(cleanClosed.passCount, 4);
  assert.equal(cleanClosed.sizing1L.kitta, 50);

  // 3. Clean profitable stock during live market with OBIR >= 1.1 -> READY
  const cleanLive = evaluateFiveGateBuyChecklist({
    stock: { symbol: 'GBBL', sector: 'Development Banks', ltp: 400 },
    fundamentals: { eps: 14.5, npl: 2.8, car: 12.6 },
    brokerAnalysis: { smartMoneyNetFlowPct: 18.5, brokers: [{ buyVol: 12000, sellVol: 1200 }] },
    entryExitPlan: { levels: { stopLoss: 380, target1: 445 }, netRR: 2.1 },
    marketDepth: { totalBuyQty: 25000, totalSellQty: 15000 },
    isMarketOpenNow: true,
    lockInDaysRemaining: 180,
  });
  assert.equal(cleanLive.overallStatus, 'READY');
  assert.equal(cleanLive.passCount, 5);
});

test('evaluateFiveGateBuyChecklist unwraps object stopLoss/target1 levels and derives multi-session cumLedger buy control', () => {
  const res = evaluateFiveGateBuyChecklist({
    stock: { symbol: 'GBBL', sector: 'Development Banks', ltp: 410.3 },
    fundamentals: { eps: 14.5, npl: 4.81, car: 12.84 },
    cumLedger: {
      topAccumulators: [{ broker: 17, buyVol: 45000, sellVol: 1415, netQty: 43585 }, { broker: 4, buyVol: 12000, sellVol: 295, netQty: 11705 }],
      topDistributors: [{ broker: 43, buyVol: 1000, sellVol: 11948, netQty: -10948 }, { broker: 42, buyVol: 500, sellVol: 10051, netQty: -9551 }],
    },
    entryExitPlan: {
      levels: {
        stopLoss: { price: 391.2, pct: 4.7 },
        target1: { price: 451.3, pct: 10.0 },
      },
    },
    isMarketOpenNow: false,
  });

  const fund = res.gates.find((g) => g.id === 'fundamentals');
  const flow = res.gates.find((g) => g.id === 'broker_dominance');
  const tech = res.gates.find((g) => g.id === 'technicals');

  assert.equal(fund.status, 'CAUTION');
  assert.ok(fund.summary.includes('NPL 4.81%'));
  assert.equal(flow.status, 'PASS');
  assert.ok(flow.summary.includes('Buy Ctrl'));
  assert.equal(tech.status, 'PASS');
  assert.ok(tech.summary.includes('2.15:1'));
  assert.ok(res.sizing1L && res.sizing1L.kitta === 50);
});

test('isLockInSupplyCliffTrap preserves daysRemaining for VLUCL/UHEWA parity in 5-Gate card', () => {
  // 1-arg object with promoterLockIn nested object (from /api/stock-detail/:symbol)
  const vlucl = isLockInSupplyCliffTrap({ symbol: 'VLUCL', promoterLockIn: { daysRemaining: 8 } });
  assert.equal(vlucl.isTrap, true);
  assert.equal(vlucl.daysRemaining, 8);

  // Legacy 2-arg call (symbol, stock) must not lose daysToLockInExpiry
  const uhewa = isLockInSupplyCliffTrap('UHEWA', { symbol: 'UHEWA', daysToLockInExpiry: 44 });
  assert.equal(uhewa.isTrap, true);
  assert.equal(uhewa.daysRemaining, 44);

  // Plug directly into evaluateFiveGateBuyChecklist -> Lock-In Safety MUST VETO
  const res = evaluateFiveGateBuyChecklist({
    stock: { symbol: 'VLUCL', ltp: 295.1 },
    fundamentals: { eps: 4.7 },
    lockInDaysRemaining: vlucl.daysRemaining,
    isMarketOpenNow: false,
  });
  const lockGate = res.gates.find((g) => g.id === 'lockin');
  assert.equal(lockGate.status, 'VETO');
  assert.ok(lockGate.summary.includes('8d'));
});

test('evaluateNrbRegulatorySafety requires core NPL+CAR without marking verified BFIs as Unverified when cdRatio is absent', () => {
  const verified = evaluateNrbRegulatorySafety({ sector: 'Commercial Banks', npl: 3.8, car: 12.6, roe: 13.28 });
  assert.equal(verified.isBfi, true);
  assert.equal(verified.hasCoreSolvency, true);
  assert.equal(verified.passSafetyGate, true);
  assert.notEqual(verified.dividendRisk, 'Unverified / Data Unavailable');

  const unverified = evaluateNrbRegulatorySafety({ sector: 'Commercial Banks', npl: null, car: null });
  assert.equal(unverified.hasCoreSolvency, false);
  assert.equal(unverified.passSafetyGate, false);
  assert.equal(unverified.dividendRisk, 'Unverified / Data Unavailable');
});
