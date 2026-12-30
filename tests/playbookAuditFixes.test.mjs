// tests/playbookAuditFixes.test.mjs
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  getCircuitLimits as feGetCircuitLimits,
  checkCircuitStatus as feCheckCircuitStatus,
} from '../src/utils/nepseRules.js';
import {
  getCircuitLimits as beGetCircuitLimits,
  checkCircuitStatus as beCheckCircuitStatus,
} from '../proxy/utils/nepseRules.mjs';
import { runOHLCVBacktest } from '../src/utils/backtestCore.js';
import { runNepseSimulation } from '../src/utils/nepseWalkForwardBacktest.mjs';
import { runComprehensiveBacktest } from '../src/utils/signals/backtestEngine.js';
import { calculateNetExpectancyAndSizing } from '../proxy/institutionalAlertEngine.mjs';
import { aggregateBrokerMicrostructure } from '../src/utils/sharedBrokerAggregationEngine.js';
import { calculateMultiDayDiagnostics } from '../src/utils/microstructureEngine.js';

function addDaysIso(startIso, days) {
  const d = new Date(`${startIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function makeLinearSeries(count, startDate = '2025-01-01', stepDays = 1.5, priceFn = () => 100) {
  const candles = [];
  for (let i = 0; i < count; i++) {
    const px = priceFn(i);
    candles.push({
      date: addDaysIso(startDate, Math.round(i * stepDays)),
      open: px,
      high: +(px * 1.01).toFixed(2),
      low: +(px * 0.99).toFixed(2),
      close: px,
      volume: 50000,
      turnover: 50000 * px,
    });
  }
  return candles;
}

describe('Batch 1: Regime-aware ±10% vs ±15% circuit limits (April 20, 2026 shift)', () => {
  it('frontend and backend getCircuitLimits respect tradeDate < 2026-04-20', () => {
    const preFe = feGetCircuitLimits(1000, undefined, '2026-04-19');
    const postFe = feGetCircuitLimits(1000, undefined, '2026-04-20');
    assert.deepEqual({ floor: preFe.floor, ceiling: preFe.ceiling, circuitPct: preFe.circuitPct }, { floor: 900, ceiling: 1100, circuitPct: 10 });
    assert.deepEqual({ floor: postFe.floor, ceiling: postFe.ceiling, circuitPct: postFe.circuitPct }, { floor: 850, ceiling: 1150, circuitPct: 15 });

    const preBe = beGetCircuitLimits(1000, undefined, '2026-04-19');
    const postBe = beGetCircuitLimits(1000, undefined, '2026-04-20');
    assert.deepEqual({ floor: preBe.floor, ceiling: preBe.ceiling, circuitPct: preBe.circuitPct }, { floor: 900, ceiling: 1100, circuitPct: 10 });
    assert.deepEqual({ floor: postBe.floor, ceiling: postBe.ceiling, circuitPct: postBe.circuitPct }, { floor: 850, ceiling: 1150, circuitPct: 15 });
  });

  it('frontend and backend checkCircuitStatus flag +10% lock pre-shift but not post-shift', () => {
    const preFe = feCheckCircuitStatus(1100, 1000, null, '2026-04-19');
    const postFe = feCheckCircuitStatus(1100, 1000, null, '2026-04-20');
    assert.equal(preFe.isCeilingLocked, true);
    assert.equal(preFe.isLocked, true);
    assert.equal(postFe.isCeilingLocked, false);
    assert.equal(postFe.isLocked, false);

    const preBe = beCheckCircuitStatus(1100, 1000, null, '2026-04-19');
    const postBe = beCheckCircuitStatus(1100, 1000, null, '2026-04-20');
    assert.equal(preBe.isCeilingLocked, true);
    assert.equal(postBe.isCeilingLocked, false);
  });

  it('runNepseSimulation detects pre-2026-04-20 -10% floor lock as circuit trap', () => {
    const candles = makeLinearSeries(60, '2026-01-01', 1, () => 1000);
    // On bar 39, stock plunges -10% to 900 (locked at 900 floor under pre-Apr 2026 ±10% regime)
    candles[39] = { date: addDaysIso('2026-01-01', 39), open: 900, high: 900, low: 900, close: 900, volume: 1000, turnover: 900000 };
    const res = runNepseSimulation(candles, (_today, hist) => {
      if (hist.length === 35) return { action: 'BUY', symbol: 'TEST', stopLoss: 940, target1: 1120, target2: 1200 };
      return null;
    });
    assert.ok(res.totalTrades >= 1, 'Expected at least 1 closed trade');
    const t = res.tradesSample[0];
    assert.equal(t.exitReason, 'Stop-Loss (Circuit Floor Gap-Down)');
  });
});

describe('Batch 2: Calendar-day 365d CGT and CGT-after-fees order', () => {
  it('runOHLCVBacktest applies 3.75% LT CGT when calendar days > 365 even if trading bars < 365', () => {
    // 250 bars spaced 1.6 days apart => ~400 calendar days (> 365), but < 365 bar index delta
    const candles = makeLinearSeries(280, '2024-01-01', 1.6, (i) => (i >= 270 ? 130 : 100));
    let bought = false;
    const res = runOHLCVBacktest(candles, (_closes, slice) => {
      if (!bought && slice.length === 36) {
        bought = true;
        return 'BUY';
      }
      if (slice.length === 275) return 'SELL';
      return 'HOLD';
    }, { stopLossPct: 20, takeProfitPct: 80 });
    assert.equal(res.trades.length, 1);
    assert.equal(res.trades[0].isLongTerm, true);
    assert.ok(res.trades[0].holdingDays > 365, `Expected calendar holdingDays > 365, got ${res.trades[0].holdingDays}`);
  });

  it('runNepseSimulation applies 3.75% LT CGT when calendar days > 365 even if trading bars < 365', () => {
    const candles = makeLinearSeries(280, '2024-01-01', 1.6, (i) => (i >= 275 ? 125 : 100));
    const res = runNepseSimulation(candles, (_today, hist) => {
      if (hist.length === 36) return { action: 'BUY', symbol: 'TEST', stopLoss: 80, target1: 120, target2: 124 };
      return null;
    });
    const t = (res.tradesSample || []).find((x) => x.exitReason === 'Target 2 Reached' || x.exitReason === 'Target 1 (50% Scale-Out)');
    assert.ok(t, 'Expected profitable trade');
    assert.equal(t.isLongTerm, true);
  });

  it('institutionalAlertEngine applies CGT strictly AFTER deducting round-trip fees', () => {
    const ticket = calculateNetExpectancyAndSizing({
      entryPrice: 500,
      stopLossRaw: 475,
      target1: 550,
      target2: 600,
      isLongTerm: false,
    });
    const grossProfit = 550 - 500;
    const taxable = Math.max(0, grossProfit - ticket.roundTripFeesPerShare);
    const expectedNet = +(taxable - taxable * 0.05).toFixed(2);
    assert.equal(ticket.netProfitPerShare, expectedNet);
  });
});

describe('Batch 3: Optional maxHoldSessions time-stop in backtest engines', () => {
  it('runOHLCVBacktest exits sideways trade at maxHoldSessions', () => {
    const candles = makeLinearSeries(80, '2026-05-01', 1, () => 100);
    let bought = false;
    const res = runOHLCVBacktest(candles, (_closes, slice) => {
      if (!bought && slice.length === 36) {
        bought = true;
        return 'BUY';
      }
      return 'HOLD';
    }, { stopLossPct: 10, takeProfitPct: 25, maxHoldSessions: 15 });
    assert.equal(res.trades.length, 1);
    assert.equal(res.trades[0].exitReason, 'Time-Stop');
    assert.equal(res.trades[0].holdingDays, 15);
  });

  it('runNepseSimulation exits sideways trade at maxHoldSessions', () => {
    const candles = makeLinearSeries(80, '2026-05-01', 1, () => 100);
    const res = runNepseSimulation(candles, (_today, hist) => {
      if (hist.length === 36) return { action: 'BUY', symbol: 'TEST', stopLoss: 85, target1: 120, target2: 140 };
      return null;
    }, { maxHoldSessions: 15 });
    const trades = res.tradesSample || [];
    assert.equal(trades.length, 1);
    assert.equal(trades[0].exitReason, 'Time-Stop');
    assert.equal(trades[0].holdSessions, 15);
  });

  it('runComprehensiveBacktest accepts maxHoldSessions option without error', () => {
    const candles = makeLinearSeries(80, '2026-05-01', 1, () => 100);
    const res = runComprehensiveBacktest({
      symbol: 'TEST',
      candles,
      maxHoldSessions: 15,
    });
    assert.equal(res.error, undefined);
  });
});

describe('Batch 4: Cornered-float + 20% monthly rally dump-risk & BO-to-BO caveat', () => {
  it('flags HIGH_DUMP_RISK when top brokers hold >= 16% of free float AND monthly rise >= 20%', () => {
    const res = aggregateBrokerMicrostructure({
      symbol: 'TEST',
      freeFloatShares: 100000,
      monthlyReturnPct: 24.5,
      rawTrades: [
        { buyerBroker: '58', sellerBroker: '1', quantity: 10000, rate: 500, amount: 5000000 },
        { buyerBroker: '45', sellerBroker: '2', quantity: 8000, rate: 505, amount: 4040000 },
        { buyerBroker: '34', sellerBroker: '3', quantity: 4000, rate: 502, amount: 2008000 },
      ],
    });
    assert.equal(res.corneredFloatRisk?.isHighDumpRisk, true);
    assert.equal(res.corneredFloatRisk?.tier, 'HIGH_DUMP_RISK');
    assert.ok(Array.isArray(res.floorsheetCaveats) && res.floorsheetCaveats.some((c) => /BO-to-BO/i.test(c)));
  });

  it('marks QUIET_ACCUMULATION when top brokers hold >= 16% of float with flat monthly price', () => {
    const res = aggregateBrokerMicrostructure({
      symbol: 'TEST',
      freeFloatShares: 100000,
      monthlyReturnPct: 2.0,
      rawTrades: [
        { buyerBroker: '58', sellerBroker: '1', quantity: 10000, rate: 500, amount: 5000000 },
        { buyerBroker: '45', sellerBroker: '2', quantity: 8000, rate: 501, amount: 4008000 },
        { buyerBroker: '34', sellerBroker: '3', quantity: 4000, rate: 500, amount: 2000000 },
      ],
    });
    assert.equal(res.corneredFloatRisk?.isHighDumpRisk, false);
    assert.equal(res.corneredFloatRisk?.tier, 'QUIET_ACCUMULATION');
    assert.ok(res.floorsheetCaveats.some((c) => /BO-to-BO/i.test(c)));
  });

  it('calculateMultiDayDiagnostics derives monthlyReturnPct and forwards freeFloatShares', () => {
    const history = Array.from({ length: 22 }, (_, idx) => {
      const dayNum = 22 - idx;
      const close = idx === 0 ? 125 : 100; // newest close 125 vs oldest close 100 => +25%
      return {
        date: `2026-12-${String(dayNum).padStart(2, '0')}`,
        totalVolume: idx === 0 ? 22000 : 1000,
        totalTurnover: idx === 0 ? 22000 * close : 1000 * close,
        closePrice: close,
        brokers: idx === 0
          ? [
              { brokerId: '58', buyVol: 10000, sellVol: 0, buyAmt: 1250000, sellAmt: 0 },
              { brokerId: '45', buyVol: 8000, sellVol: 0, buyAmt: 1000000, sellAmt: 0 },
              { brokerId: '34', buyVol: 4000, sellVol: 0, buyAmt: 500000, sellAmt: 0 },
              { brokerId: '1', buyVol: 0, sellVol: 10000, buyAmt: 0, sellAmt: 1250000 },
              { brokerId: '2', buyVol: 0, sellVol: 8000, buyAmt: 0, sellAmt: 1000000 },
              { brokerId: '3', buyVol: 0, sellVol: 4000, buyAmt: 0, sellAmt: 500000 },
            ]
          : [],
      };
    });
    const diag = calculateMultiDayDiagnostics(history, 1, { freeFloatShares: 100000 });
    assert.equal(diag.corneredFloatRisk?.tier, 'HIGH_DUMP_RISK');
    assert.equal(diag.corneredFloatRisk?.isHighDumpRisk, true);
    assert.equal(diag.corneredFloatRisk?.monthlyReturnPct, 25);
    assert.ok(diag.floorsheetCaveats.some((c) => /BO-to-BO/i.test(c)));
  });
});
