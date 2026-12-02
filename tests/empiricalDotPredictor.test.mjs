import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeBrokerDotMetrics,
  computePriceStructureMetrics,
  evaluateEmpiricalStockPrediction,
  evaluateDistributionExit
} from '../src/utils/empiricalDotPredictor.js';

function makeSyntheticCandles(count = 260, startPrice = 500, dailyDrift = 0.0005, { tightLast10 = true, pullbackEnd = false } = {}) {
  const candles = [];
  let p = startPrice;
  const startMs = Date.UTC(2025, 0, 1);
  for (let i = 0; i < count; i++) {
    const dt = new Date(startMs + i * 86400000).toISOString().slice(0, 10);
    if (i < count - 10) {
      p = p * (1 + dailyDrift + (i % 2 === 0 ? 0.003 : -0.002));
    } else if (tightLast10) {
      p = p * (1 + (i % 2 === 0 ? 0.004 : -0.003));
    } else {
      p = p * (1 + (i % 2 === 0 ? 0.04 : -0.035));
    }
    const open = +(p * 0.995).toFixed(2);
    const close = +p.toFixed(2);
    const high = +(Math.max(open, close) * (tightLast10 && i >= count - 10 ? 1.008 : 1.015)).toFixed(2);
    const low = +(Math.min(open, close) * (tightLast10 && i >= count - 10 ? 0.992 : 0.985)).toFixed(2);
    const volume = 25000;
    candles.push({ date: dt, open, high, low, close, volume, turnover: Math.round(volume * close) });
  }
  if (pullbackEnd) {
    // Pull final bar's low down to touch EMA20 (~1.5% below close) and close green
    const last = candles[candles.length - 1];
    last.low = +(last.close * 0.985).toFixed(2);
    last.open = +(last.close * 0.992).toFixed(2);
  }
  return candles;
}

function makeBullishBrokerRollup(candles, { churnHigh = false, whaleDump = false } = {}) {
  const rollup = {};
  const last40 = candles.slice(-45);
  last40.forEach((c, idx) => {
    const isPrior20 = idx < last40.length - 20;
    if (churnHigh) {
      rollup[c.date] = {
        '58': [12000, 11800, 6000000, 5900000, 20],
        '45': [10000, 9900, 5000000, 4950000, 18],
        '1': [3000, 3300, 1500000, 1650000, 15]
      };
    } else if (whaleDump && !isPrior20) {
      // Prior whales #58 and #45 dump heavily in latest 20 sessions
      rollup[c.date] = {
        '58': [500, 14000, 250000, 7000000, 2],
        '45': [500, 10000, 250000, 5000000, 2],
        '10': [24000, 1000, 12000000, 500000, 40]
      };
    } else {
      // Low churn directional accumulation by #58, #45, #49 against fragmented retail sellers
      rollup[c.date] = {
        '58': [9000, 500, 4500000, 250000, 12],
        '45': [6000, 400, 3000000, 200000, 10],
        '49': [4500, 300, 2250000, 150000, 8],
        '11': [200, 2200, 100000, 1100000, 10],
        '12': [200, 2200, 100000, 1100000, 10],
        '13': [200, 2200, 100000, 1100000, 10],
        '14': [200, 2200, 100000, 1100000, 10],
        '15': [200, 2200, 100000, 1100000, 10],
        '16': [200, 2200, 100000, 1100000, 10],
        '17': [200, 2200, 100000, 1100000, 10],
        '18': [200, 2200, 100000, 1100000, 10],
        '19': [200, 2200, 100000, 1100000, 10],
        '20': [200, 1500, 100000, 750000, 8]
      };
    }
  });
  return rollup;
}

test('computeBrokerDotMetrics detects low-churn accumulation and whale retention >= 100%', () => {
  const candles = makeSyntheticCandles(260);
  const rollup = makeBullishBrokerRollup(candles);
  const metrics = computeBrokerDotMetrics(rollup, candles[candles.length - 1].date);

  assert.equal(metrics.hasSufficientHistory, true);
  assert.ok(metrics.crossRatio10Pct < 20, `Expected low churn <20%, got ${metrics.crossRatio10Pct}`);
  assert.ok(metrics.bcr3Net40Pct > 15, `Expected strong 40d net accumulation, got ${metrics.bcr3Net40Pct}`);
  assert.ok(metrics.buyDom40 >= 1.4, `Expected buy dominance >=1.4x, got ${metrics.buyDom40}`);
  assert.ok(metrics.posDays10 >= 6, `Expected >=6 positive days in last 10, got ${metrics.posDays10}`);
  assert.ok(metrics.whaleRetentionPct >= 100, `Expected whale retention >=100%, got ${metrics.whaleRetentionPct}`);
});

test('computeBrokerDotMetrics flags high broker churn and whale distribution dump', () => {
  const candles = makeSyntheticCandles(260);
  const churnRollup = makeBullishBrokerRollup(candles, { churnHigh: true });
  const churnMetrics = computeBrokerDotMetrics(churnRollup, candles[candles.length - 1].date);
  assert.ok(churnMetrics.crossRatio10Pct > 80, `Expected high churn >80%, got ${churnMetrics.crossRatio10Pct}`);

  const dumpRollup = makeBullishBrokerRollup(candles, { whaleDump: true });
  const dumpMetrics = computeBrokerDotMetrics(dumpRollup, candles[candles.length - 1].date);
  assert.ok(dumpMetrics.whaleRetentionPct < 50, `Expected whale dump retention <50%, got ${dumpMetrics.whaleRetentionPct}`);

  const exitSignal = evaluateDistributionExit(dumpMetrics);
  assert.equal(exitSignal.shouldExit, true);
  assert.ok(exitSignal.reasons.length >= 1);
});

test('evaluateEmpiricalStockPrediction identifies M1_CoreDots strong investment setup with calibrated stats', () => {
  const candles = makeSyntheticCandles(260, 500, 0.0004, { tightLast10: true });
  const rollup = makeBullishBrokerRollup(candles);
  const actions = [
    { date: '2025-05-01', bonusPercent: 12, cashDividendPercent: 5, totalYield: 17 }
  ];

  const pred = evaluateEmpiricalStockPrediction({
    symbol: 'EBL',
    candles,
    dailyRollup: rollup,
    corporateActions: actions,
    fundamentals: { eps: 35, roe: 14, npl: 1.2, car: 12.5 }
  });

  assert.equal(pred.symbol, 'EBL');
  assert.equal(pred.matchedPatterns.includes('M1_CORE_DOTS'), true);
  assert.ok(pred.dotScore >= 75, `Expected dotScore >= 75, got ${pred.dotScore}`);
  assert.ok(['STRONG_BUY', 'BUY_SETUP'].includes(pred.stance), `Unexpected stance: ${pred.stance}`);
  assert.equal(pred.historicalWinRatePct, 79.3);
  assert.ok(pred.tradePlan.stopLossPrice < pred.ltp);
  assert.ok(pred.tradePlan.targetPrice > pred.ltp);
});

test('evaluateEmpiricalStockPrediction rejects illiquid or high-churn stocks cleanly', () => {
  const candles = makeSyntheticCandles(260, 500, 0.0004).map((c) => ({ ...c, volume: 100, turnover: 50000 }));
  const rollup = makeBullishBrokerRollup(candles, { churnHigh: true });

  const pred = evaluateEmpiricalStockPrediction({
    symbol: 'ILLIQ',
    candles,
    dailyRollup: rollup
  });

  assert.equal(pred.stance, 'AVOID');
  assert.equal(pred.matchedPatterns.length, 0);
  assert.ok(pred.vetoReasons.length >= 1);
});

test('computePriceStructureMetrics handles empty or short history safely without NaN', () => {
  const empty = computePriceStructureMetrics([]);
  assert.equal(empty.isValid, false);
  assert.equal(Number.isFinite(empty.vwap60), true);
  assert.equal(Number.isFinite(empty.range10Pct), true);
});

test('evaluateEmpiricalStockPrediction detects N1_PULLBACK and EXIT_DISTRIBUTION stances', () => {
  const candles = makeSyntheticCandles(260, 500, 0.001, { tightLast10: true, pullbackEnd: true });
  const bullishRollup = makeBullishBrokerRollup(candles);

  const pullbackPred = evaluateEmpiricalStockPrediction({
    symbol: 'SHINE',
    candles,
    dailyRollup: bullishRollup,
    marketRegime: 'NEUTRAL'
  });
  assert.equal(pullbackPred.matchedPatterns.includes('N1_PULLBACK'), true);
  assert.equal(pullbackPred.historicalWinRatePct, 80.7);
  assert.ok(['STRONG_BUY', 'BUY_SETUP'].includes(pullbackPred.stance));

  const dumpRollup = makeBullishBrokerRollup(candles, { whaleDump: true });
  const exitPred = evaluateEmpiricalStockPrediction({
    symbol: 'DUMPED',
    candles,
    dailyRollup: dumpRollup
  });
  assert.equal(exitPred.stance, 'EXIT_DISTRIBUTION');
  assert.equal(exitPred.distributionExit.shouldExit, true);
});
