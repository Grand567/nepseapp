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
      // Prior whales #58 and #45 dump heavily into fragmented retail buyers (net negative 10d BCR3 <= -8%)
      rollup[c.date] = {
        '58': [200, 14000, 100000, 7000000, 2],
        '45': [200, 10000, 100000, 5000000, 2],
        '10': [4000, 0, 2000000, 0, 20],
        '11': [4000, 0, 2000000, 0, 20],
        '12': [4000, 0, 2000000, 0, 20],
        '13': [4000, 0, 2000000, 0, 20],
        '14': [4000, 0, 2000000, 0, 20],
        '15': [4600, 0, 2300000, 0, 20],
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

test('computeBrokerDotMetrics detects Retail-to-Whale Supply Vacuum HHI', () => {
  const candles = makeSyntheticCandles(60, 400, 0.0005);
  const rollup = {};
  for (const c of candles.slice(-40)) {
    rollup[c.date] = {
      '58': [24000, 0, 24000 * c.close, 0, 30],
      '49': [12000, 0, 12000 * c.close, 0, 15],
      '10': [0, 4500, 0, 4500 * c.close, 0],
      '11': [0, 4500, 0, 4500 * c.close, 0],
      '12': [0, 4500, 0, 4500 * c.close, 0],
      '13': [0, 4500, 0, 4500 * c.close, 0],
      '14': [0, 4500, 0, 4500 * c.close, 0],
      '15': [0, 4500, 0, 4500 * c.close, 0],
      '16': [0, 4500, 0, 4500 * c.close, 0],
      '17': [0, 4500, 0, 4500 * c.close, 0],
    };
  }
  const metrics = computeBrokerDotMetrics(rollup, candles[candles.length - 1].date);
  assert.ok(metrics.buyerSellerHhiRatio >= 1.6, `Expected buyerSellerHhiRatio >= 1.6, got ${metrics.buyerSellerHhiRatio}`);
  assert.equal(metrics.supplyVacuum, true);
});

test('evaluateEmpiricalStockPrediction detects VCP_ALLWEATHER (no dividend), A_PLUS_VCP_CORE, Pre-Book-Close, and Adaptive Ratchet', () => {
  const candles = makeSyntheticCandles(260, 500, 0.0008);
  // Make days -20..-11 wider volatile swing with high volume, and last 10 days tight coil + volume dry-up
  const n = candles.length;
  for (let i = n - 20; i < n - 10; i++) {
    candles[i].high = +(candles[i].close * 1.09).toFixed(2);
    candles[i].low = +(candles[i].close * 0.93).toFixed(2);
    const isUp = i === 0 || candles[i].close >= candles[i - 1].close;
    candles[i].volume = isUp ? 60000 : 35000;
    candles[i].turnover = candles[i].volume * candles[i].close;
  }
  for (let i = n - 10; i < n; i++) {
    candles[i].high = +(candles[i].close * 1.015).toFixed(2);
    candles[i].low = +(candles[i].close * 0.99).toFixed(2);
    const isUp = i === 0 || candles[i].close >= candles[i - 1].close;
    candles[i].volume = i >= n - 5 ? (isUp ? 18000 : 12000) : (isUp ? 25000 : 18000);
    candles[i].turnover = candles[i].volume * candles[i].close;
  }
  const rollup = makeBullishBrokerRollup(candles);

  // 1. Non-dividend stock should trigger VCP_ALLWEATHER
  const nonDivPred = evaluateEmpiricalStockPrediction({
    symbol: 'NHDL',
    candles,
    dailyRollup: rollup,
    corporateActions: [],
    marketRegime: 'BEAR',
    repeatDefyCount: 8,
  });
  assert.equal(nonDivPred.price.isVcpDryUp, true);
  assert.equal(nonDivPred.price.ema50Rising, true);
  assert.equal(nonDivPred.matchedPatterns.includes('VCP_ALLWEATHER'), true);
  assert.ok(['STRONG_BUY', 'BUY_SETUP'].includes(nonDivPred.stance));
  assert.equal(nonDivPred.tradePlan.useBreakevenRatchet, false, 'Combo B3/A1 omits tight BE ratchet that shakes out winners');
  assert.ok(nonDivPred.tradePlan.chaseCapPrice > nonDivPred.ltp);
  assert.ok(nonDivPred.tradePlan.breakevenArmPrice > nonDivPred.ltp);
  assert.ok(nonDivPred.tradePlan.breakevenStopPrice > nonDivPred.ltp);

  // 2. With 2Y dividend >= 10% + Pre-Book-Close window (45 days ahead) -> A_PLUS_VCP_CORE
  const lastDate = new Date(`${candles[n - 1].date}T00:00:00Z`);
  const prevYearBookClose = new Date(lastDate.getTime() - (365 - 45) * 86400000).toISOString().slice(0, 10);
  const aPlusPred = evaluateEmpiricalStockPrediction({
    symbol: 'NTC',
    candles,
    dailyRollup: rollup,
    corporateActions: [{ date: prevYearBookClose, bonusPercent: 15, cashDividendPercent: 15, totalYield: 30 }],
    marketRegime: 'BULL',
  });
  assert.equal(aPlusPred.matchedPatterns.includes('A_PLUS_VCP_CORE'), true);
  assert.equal(aPlusPred.convictionTier, 'A+');
  assert.equal(aPlusPred.historicalWinRatePct, 90.9);
  assert.equal(aPlusPred.preBookClose.isPreBookCloseWindow, true);
  assert.equal(aPlusPred.tradePlan.useBreakevenRatchet, false, 'Combo B3 should keep wide trail without tight BE shakeout');
});

test('Upgraded Combo B3/A1 rejects Stage-4 VCP, catches H2_REPEAT_WHALE stealth radar, avoids false rotation exits, and flags Trap Spikes', () => {
  // 1. Stage-4 downtrend (below EMA200) must NOT match VCP_ALLWEATHER even with dry-up
  const downtrendCandles = makeSyntheticCandles(260, 1000, -0.0025);
  const dn = downtrendCandles.length;
  for (let i = dn - 20; i < dn - 10; i++) {
    downtrendCandles[i].high = +(downtrendCandles[i].close * 1.09).toFixed(2);
    downtrendCandles[i].low = +(downtrendCandles[i].close * 0.93).toFixed(2);
    downtrendCandles[i].volume = 50000;
    downtrendCandles[i].turnover = downtrendCandles[i].volume * downtrendCandles[i].close;
  }
  for (let i = dn - 10; i < dn; i++) {
    downtrendCandles[i].high = +(downtrendCandles[i].close * 1.012).toFixed(2);
    downtrendCandles[i].low = +(downtrendCandles[i].close * 0.99).toFixed(2);
    downtrendCandles[i].volume = i >= dn - 5 ? 16000 : 25000;
    downtrendCandles[i].turnover = downtrendCandles[i].volume * downtrendCandles[i].close;
  }
  const stage4Pred = evaluateEmpiricalStockPrediction({
    symbol: 'NRM_DN',
    candles: downtrendCandles,
    dailyRollup: makeBullishBrokerRollup(downtrendCandles),
  });
  assert.equal(stage4Pred.matchedPatterns.includes('VCP_ALLWEATHER'), false, 'Stage-4 below EMA200 must not trigger VCP_ALLWEATHER');

  // 2. Fresh institutional rotation (old whales exited >20d ago, NEW whales swept +20% over 10d & 3d) must NOT falsely trigger EXIT_DISTRIBUTION
  const upCandles = makeSyntheticCandles(260, 400, 0.0012, { tightLast10: true });
  const rotRollup = {};
  const last40 = upCandles.slice(-40);
  last40.forEach((c, idx) => {
    if (idx < 20) {
      rotRollup[c.date] = { '10': [20000, 0, 1e7, 0, 20], '11': [0, 10000, 0, 5e6, 10], '12': [0, 10000, 0, 5e6, 10] };
    } else {
      rotRollup[c.date] = {
        '58': [15000, 0, 8e6, 0, 15], '49': [5000, 0, 3e6, 0, 8], '10': [0, 5000, 0, 2e6, 5],
        '21': [0, 3000, 0, 1.5e6, 6], '22': [0, 3000, 0, 1.5e6, 6], '23': [0, 3000, 0, 1.5e6, 6],
        '24': [0, 3000, 0, 1.5e6, 6], '25': [0, 3000, 0, 1.5e6, 6],
      };
    }
  });
  const rotPred = evaluateEmpiricalStockPrediction({
    symbol: 'RFPL_ROT',
    candles: upCandles,
    dailyRollup: rotRollup,
    marketRegime: 'BEAR',
  });
  assert.notEqual(rotPred.stance, 'EXIT_DISTRIBUTION', 'Fresh whale rotation must not be vetoed by old whale exit lag');
  assert.equal(rotPred.broker.bcr3Net3Pct > 10, true);
  assert.equal(rotPred.matchedPatterns.includes('H2_REPEAT_WHALE'), true);
  assert.equal(rotPred.isStealthRadar, true);

  // 3. Trap Spike (+6% jump on 50% churn / negative BCR3) must be flagged as Trap Spike
  const spikeCandles = makeSyntheticCandles(260, 400, 0.0005, { tightLast10: true });
  spikeCandles[spikeCandles.length - 1].close = +(spikeCandles[spikeCandles.length - 2].close * 1.07).toFixed(2);
  spikeCandles[spikeCandles.length - 1].high = spikeCandles[spikeCandles.length - 1].close;
  const trapRollup = makeBullishBrokerRollup(spikeCandles, { churnHigh: true });
  const trapPred = evaluateEmpiricalStockPrediction({
    symbol: 'CREST_TRP',
    candles: spikeCandles,
    dailyRollup: trapRollup,
  });
  assert.equal(trapPred.isTrapSpike, true);

  // 4. Stale 40d accumulation (whales stopped buying in last 3d -> bcr3Net3Pct < 0) must NOT get STRONG_BUY
  const staleCandles = makeSyntheticCandles(260, 500, 0.0005, { tightLast10: true });
  const staleRollup = makeBullishBrokerRollup(staleCandles);
  for (const c of staleCandles.slice(-4)) {
    staleRollup[c.date] = {
      '58': [200, 8000, 1e5, 4e6, 2], '45': [200, 6000, 1e5, 3e6, 2],
      '11': [3500, 0, 1.7e6, 0, 15], '12': [3500, 0, 1.7e6, 0, 15], '13': [3500, 0, 1.7e6, 0, 15], '14': [3900, 0, 1.9e6, 0, 15],
    };
  }
  const stalePred = evaluateEmpiricalStockPrediction({
    symbol: 'STALE40',
    candles: staleCandles,
    dailyRollup: staleRollup,
    corporateActions: [{ date: '2025-05-01', bonusPercent: 15, cashDividendPercent: 5, totalYield: 20 }],
  });
  assert.notEqual(stalePred.stance, 'STRONG_BUY', 'Stale 40d setup with negative 3d flow must downgrade from STRONG_BUY');

  // 5. Combo B3 Tier A+ uses +15% TP / +8.5% trail (-4.5%) / -9% SL without tight BE
  const b3Candles = makeSyntheticCandles(260, 500, 0.0008, { tightLast10: true });
  const nepseDown = makeSyntheticCandles(260, 2600, -0.001, { tightLast10: false }).map((x, idx) => ({
    date: b3Candles[idx].date,
    close: idx >= 240 ? +(2600 - (idx - 240) * 15).toFixed(2) : x.close,
  }));
  const b3Pred = evaluateEmpiricalStockPrediction({
    symbol: 'TRH_B3',
    candles: b3Candles,
    dailyRollup: makeBullishBrokerRollup(b3Candles),
    nepseCandles: nepseDown,
    corporateActions: [{ date: '2025-05-01', bonusPercent: 15, cashDividendPercent: 5, totalYield: 20 }],
    marketRegime: 'BEAR',
  });
  assert.equal(b3Pred.stance, 'STRONG_BUY');
  assert.equal(b3Pred.convictionTier, 'A+');
  assert.equal(b3Pred.matchedPatterns.includes('D5_RESILIENT_LEADER'), true);
  assert.equal(b3Pred.tradePlan.useBreakevenRatchet, false);
  assert.equal(b3Pred.tradePlan.targetPrice, +(b3Pred.ltp * 1.15).toFixed(2));
  assert.equal(b3Pred.tradePlan.trailArmPrice, +(b3Pred.ltp * 1.085).toFixed(2));
  assert.equal(b3Pred.tradePlan.trailDropPct, 4.5);
  assert.equal(b3Pred.tradePlan.stopLossPrice, +(b3Pred.ltp * 0.91).toFixed(2));
});

test('evaluateEmpiricalStockPrediction vetoes stocks with Promoter Lock-In unlock within 90 days', () => {
  const candles = makeSyntheticCandles(260, 500, 0.0005, { tightLast10: true });
  const rollup = makeBullishBrokerRollup(candles);
  const pred = evaluateEmpiricalStockPrediction({
    symbol: 'LOCKX',
    candles,
    dailyRollup: rollup,
    corporateActions: [{ date: candles[candles.length - 40].date, bonusPercent: 15, cashDividendPercent: 5, totalYield: 20 }],
    promoterLockIn: { daysToUnlock: 42, unlockSharesPct: 30 },
  });
  assert.equal(pred.stance, 'AVOID');
  assert.ok(pred.vetoReasons.some((r) => /lock-in/i.test(r)));
});


test('evaluateEmpiricalStockPrediction applies optional S_SD >= 70 gate on STRONG_BUY and computes blendedScore', () => {
  const candles = makeSyntheticCandles(260, 500, 0.0008, { tightLast10: true });
  const rollup = makeBullishBrokerRollup(candles);
  const actions = [{ date: '2025-05-01', bonusPercent: 15, cashDividendPercent: 5, totalYield: 20 }];

  const gatedLow = evaluateEmpiricalStockPrediction({
    symbol: 'LOWSSD',
    candles,
    dailyRollup: rollup,
    corporateActions: actions,
    ssdRank: { ssdPct: 55, ssdRaw: -0.08, isPureSsdEligible: true },
  });
  assert.equal(gatedLow.stance, 'BUY_SETUP');
  assert.equal(gatedLow.convictionTier, 'B');
  assert.ok(gatedLow.ssd?.gatedFromStrongBuy);

  const passedHigh = evaluateEmpiricalStockPrediction({
    symbol: 'HIGHSSD',
    candles,
    dailyRollup: rollup,
    corporateActions: actions,
    ssdRank: { ssdPct: 84, ssdRaw: 0.24, isPureSsdEligible: true },
  });
  assert.equal(passedHigh.stance, 'STRONG_BUY');
  assert.equal(passedHigh.ssd?.ssdPct, 84);
  assert.ok(Number.isFinite(passedHigh.blendedScore));
});
