import test from 'node:test';
import assert from 'node:assert/strict';
import {
  simulateNepseTrade,
  computeBacktestStats,
  computeBrokerMetricsForDates,
  isNearPromoterLockin
} from '../scripts/winrateBacktestV2.mjs';

test('enforces T+2 settlement lock: cannot exit on T+1 or T+2 even if stop-loss is breached', () => {
  // i=0 signal day (close 100)
  // i=1 (T+1): open 100, plunges to 88 (breaches -8% stop at 92) -> CANNOT EXIT
  // i=2 (T+2): bounces to 96 -> CANNOT EXIT
  // i=3 (T+3): open 95, low 94, close 95 -> exits at T+3 or later
  const candles = [
    { date: '2025-01-01', open: 99, high: 101, low: 98, close: 100, volume: 10000, turnover: 1000000 },
    { date: '2025-01-02', open: 100, high: 100, low: 88, close: 89, volume: 10000, turnover: 900000 },
    { date: '2025-01-03', open: 90, high: 97, low: 89, close: 96, volume: 10000, turnover: 950000 },
    { date: '2025-01-06', open: 95, high: 96, low: 94, close: 95, volume: 10000, turnover: 950000 },
    { date: '2025-01-07', open: 95, high: 118, low: 95, close: 116, volume: 10000, turnover: 1100000 }
  ];

  const trade = simulateNepseTrade({
    candles,
    signalIdx: 0,
    stopPct: 8,
    tpPct: 16,
    horizon: 10,
    capitalNpr: 250000,
    cgtRate: 0.05
  });

  assert.ok(trade, 'Trade should execute');
  assert.equal(trade.entryDate, '2025-01-02');
  assert.equal(trade.t2Breached, true, 'Should record that stop was breached during T+2 lockout');
  assert.ok(trade.exitIdx >= 3, `Exit index must be >= 3 (T+3), got ${trade.exitIdx}`);
  assert.equal(trade.exitDate, '2025-01-07');
  assert.equal(trade.outcome, 'TP');
});

test('exits at T+3 open when price opens below stop-loss after T+2 lockout', () => {
  const candles = [
    { date: '2025-01-01', open: 100, high: 101, low: 99, close: 100, volume: 10000, turnover: 1000000 },
    { date: '2025-01-02', open: 100, high: 100, low: 91, close: 92, volume: 10000, turnover: 920000 },
    { date: '2025-01-03', open: 91, high: 92, low: 85, close: 86, volume: 10000, turnover: 860000 },
    { date: '2025-01-06', open: 84, high: 86, low: 83, close: 85, volume: 10000, turnover: 850000 }
  ];

  const trade = simulateNepseTrade({
    candles,
    signalIdx: 0,
    stopPct: 8,
    tpPct: 16,
    horizon: 10,
    capitalNpr: 250000,
    cgtRate: 0.05
  });

  assert.ok(trade);
  assert.equal(trade.exitIdx, 3);
  assert.equal(trade.exitPrice, 84);
  assert.equal(trade.outcome, 'STOP_GAP');
  assert.equal(trade.t2Breached, true);
  assert.ok(trade.netReturnPct < -16, 'Net loss should reflect T+3 gap-down plus NEPSE fees');
});

test('carries exit forward if T+3 is locked at -15% lower circuit (high === low)', () => {
  const candles = [
    { date: '2025-01-01', open: 100, high: 100, low: 100, close: 100, volume: 10000, turnover: 1000000 },
    { date: '2025-01-02', open: 100, high: 100, low: 98, close: 100, volume: 10000, turnover: 1000000 },
    { date: '2025-01-03', open: 85, high: 85, low: 85, close: 85, volume: 100, turnover: 8500 },
    // T+3 locked at -15% of 85 = 72.25
    { date: '2025-01-06', open: 72.3, high: 72.3, low: 72.3, close: 72.3, volume: 50, turnover: 3615 },
    // T+4 opens unlocked at 70
    { date: '2025-01-07', open: 70, high: 73, low: 69, close: 71, volume: 10000, turnover: 710000 }
  ];

  const trade = simulateNepseTrade({
    candles,
    signalIdx: 0,
    stopPct: 8,
    tpPct: 16,
    horizon: 10,
    capitalNpr: 250000,
    cgtRate: 0.05
  });

  assert.ok(trade);
  assert.equal(trade.exitIdx, 4, 'Should carry past locked -15% lower circuit on T+3 to T+4');
  assert.equal(trade.exitPrice, 70);
  assert.equal(trade.circuitLockedExit, true);
});

test('conservative intra-bar ordering: stop-loss wins if both stop and target occur on same bar', () => {
  const candles = [
    { date: '2025-01-01', open: 100, high: 100, low: 100, close: 100, volume: 10000, turnover: 1000000 },
    { date: '2025-01-02', open: 100, high: 102, low: 98, close: 100, volume: 10000, turnover: 1000000 },
    { date: '2025-01-03', open: 100, high: 103, low: 97, close: 101, volume: 10000, turnover: 1010000 },
    // T+3 swings both below 92 and above 116
    { date: '2025-01-06', open: 100, high: 118, low: 90, close: 115, volume: 10000, turnover: 1050000 }
  ];

  const trade = simulateNepseTrade({
    candles,
    signalIdx: 0,
    stopPct: 8,
    tpPct: 16,
    horizon: 10,
    capitalNpr: 250000,
    cgtRate: 0.05
  });

  assert.ok(trade);
  assert.equal(trade.outcome, 'STOP');
  assert.equal(trade.exitPrice, 92);
});

test('computes win rate %, profit factor, expectancy, and year breakdown accurately', () => {
  const stats = computeBacktestStats([
    { symbol: 'NABIL', entryDate: '2024-03-01', netReturnPct: 14.2, t2Breached: false, circuitLockedExit: false },
    { symbol: 'NABIL', entryDate: '2024-06-01', netReturnPct: -8.9, t2Breached: true, circuitLockedExit: false },
    { symbol: 'NTC', entryDate: '2025-02-01', netReturnPct: 10.8, t2Breached: false, circuitLockedExit: false }
  ]);

  assert.equal(stats.totalTrades, 3);
  assert.equal(stats.wins, 2);
  assert.equal(stats.losses, 1);
  assert.ok(Math.abs(stats.winRatePct - 66.6667) < 0.01);
  assert.ok(Math.abs(stats.profitFactor - (25.0 / 8.9)) < 0.01);
  assert.ok(Math.abs(stats.t2BreachRatePct - 33.3333) < 0.01);
  assert.equal(stats.byYear['2024'].totalTrades, 2);
  assert.equal(stats.byYear['2025'].winRatePct, 100);
});

test('computes broker accumulation metrics and promoter lock-in proximity', () => {
  const dailyRollup = {};
  for (let d = 1; d <= 10; d++) {
    const dt = `2026-05-${String(d).padStart(2, '0')}`;
    dailyRollup[dt] = {
      '58': [1000, 100, 500000, 50000, 5],
      '42': [800, 200, 400000, 100000, 4],
      '34': [600, 150, 300000, 75000, 3],
      '1': [100, 900, 50000, 450000, 2]
    };
  }
  const bMap = computeBrokerMetricsForDates(dailyRollup);
  const last = bMap.get('2026-05-10');
  assert.ok(last);
  assert.ok(last.bcr3Net10 > 0);
  assert.ok(last.buyDom10 > 1.25);

  const lockinMap = new Map([['MEN', '2026-11-20']]);
  assert.equal(isNearPromoterLockin('MEN', '2026-11-01', lockinMap, 30), true);
  assert.equal(isNearPromoterLockin('MEN', '2026-08-01', lockinMap, 30), false);
});
