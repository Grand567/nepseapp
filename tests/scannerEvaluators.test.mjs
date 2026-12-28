import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateBollingerScan,
  evaluateEmaSmaCross,
  evaluateDowSignal,
  evaluateSupportSetup,
  evaluateConsolidation,
  evaluateNextBreakout,
  evaluateTrendlineBreakout,
  evaluateStrongTrend,
  evaluatePriceVolumeConfirm,
  evaluateSupportResistanceLevels,
  evaluateSipQuality,
  evaluateReversalSetup,
  evaluateCustomStrategyRule,
  hasActionableNepseLiquidity,
  isUnderInstitutionalDistribution,
} from '../src/utils/scannerEvaluators.js';

function buildCandles(n = 70, fn = (i) => 400 + i) {
  const start = Date.parse('2026-08-01T00:00:00Z');
  return Array.from({ length: n }, (_, i) => {
    const close = +fn(i).toFixed(2);
    return {
      date: new Date(start + i * 86400000).toISOString().slice(0, 10),
      open: +(close - 1).toFixed(2),
      high: +(close + 3).toFixed(2),
      low: +(close - 3).toFixed(2),
      close,
      volume: 20000 + (i === n - 1 ? 25000 : 0),
    };
  });
}

test('Bollinger scanner uses real BBW squeeze, %B, and relative percentile rather than volumeSurgeRatio proxy', () => {
  const flatCandles = buildCandles(45, () => 500);
  const squeeze = evaluateBollingerScan({ ltp: 500, volume: 5000, turnover: 2500000, volumeSurgeRatio: 0.9 }, flatCandles);
  assert.equal(squeeze.matched, true);
  assert.equal(squeeze.isSqueeze, true);
  assert.equal(squeeze.state, 'SQUEEZE_COIL');

  const noisyNonSqueeze = evaluateBollingerScan({ ltp: 500, volume: 5000, turnover: 2500000, bbwPct: 18, volumeSurgeRatio: 3.0 }, null);
  assert.equal(noisyNonSqueeze.matched, false);
});

test('EMA-20 / SMA-50 scanner computes true SMA-50 and rejects falling EMA or dumping stocks', () => {
  const upCandles = buildCandles(60, (i) => 300 + i * 2);
  const bullish = evaluateEmaSmaCross({ ltp: 418, volume: 5000, turnover: 2000000, technicalScore: 40 }, upCandles);
  assert.equal(bullish.matched, true);
  assert.ok(bullish.ema20 > bullish.sma50);
  assert.equal(bullish.ema20Rising, true);

  const downCandles = buildCandles(60, (i) => 500 - i * 2);
  const bearish = evaluateEmaSmaCross({ ltp: 382, volume: 5000, turnover: 2000000, technicalScore: 80 }, downCandles);
  assert.equal(bearish.matched, false);

  // Institutional dumping veto blocks golden cross chase
  const dumped = evaluateEmaSmaCross({ ltp: 418, volume: 5000, turnover: 2000000, scr3SellPct: 62, bcr3BuyPct: 24 }, upCandles);
  assert.equal(dumped.matched, false);
});

test('NEPSE liquidity guard filters 10-share illiquid junk ticks from all technical scanners', () => {
  assert.equal(hasActionableNepseLiquidity({ ltp: 400, volume: 10, turnover: 4000 }), false);
  assert.equal(hasActionableNepseLiquidity({ ltp: 400, volume: 2000, turnover: 800000 }), true);

  const illiquidSqueeze = evaluateBollingerScan({ ltp: 500, volume: 15, turnover: 7500, bbwPct: 4.0, isSqueeze: true }, null);
  assert.equal(illiquidSqueeze.matched, false);

  const illiquidReversal = evaluateReversalSetup({ ltp: 305, low52w: 300, rsi: 28, pChange: 2.0, volume: 20, turnover: 6100 }, null);
  assert.equal(illiquidReversal.matched, false);
});

test('Dow Theory scanner requires HH/HL swing structure, holding last swing low, and no dumping veto', () => {
  const hhhl = buildCandles(60, (i) => 300 + i * 1.8 + Math.sin(i / 2.5) * 12);
  const up = evaluateDowSignal({ ltp: 410, pChange: 0.2, volume: 8000, turnover: 3200000 }, hhhl);
  assert.equal(up.matched, true);
  assert.equal(up.direction, 'bullish');

  const lhll = buildCandles(60, (i) => 500 - i * 1.8 + Math.sin(i / 2.5) * 12);
  const down = evaluateDowSignal({ ltp: 390, pChange: 3.5, volume: 8000, turnover: 3100000 }, lhll);
  assert.equal(down.matched, false);
});

test('Support setup uses operatorCostFloor / 52W / clustered S/R and rejects mid-range flat stocks', () => {
  const nearFloor = evaluateSupportSetup({ ltp: 312, low52w: 300, rsi: 42, volume: 4000, turnover: 1200000 }, null);
  assert.equal(nearFloor.matched, true);
  assert.ok(nearFloor.cushionPct <= 6.5);

  const nearOperator = evaluateSupportSetup({ ltp: 512, operatorCostFloor: 500, rsi: 48, volume: 4000, turnover: 2000000 }, null);
  assert.equal(nearOperator.matched, true);
  assert.equal(nearOperator.source, 'operator_floor');

  const farFromFloor = evaluateSupportSetup({ ltp: 480, low52w: 300, sma50: 420, pChange: 0.5, rsi: 55, volume: 4000, turnover: 1900000 }, null);
  assert.equal(farFromFloor.matched, false);
});

test('SIP quality enforces NRB BFI solvency, P/B sanity, and Promoter Lock-In Supply Cliff veto', () => {
  const goodBank = evaluateSipQuality({
    symbol: 'NABIL',
    sector: 'Commercial Banks',
    ltp: 450,
    eps: 26,
    pe: 17,
    bookValue: 210,
    roe: 13.5,
    dividendYield: 4.5,
    npl: 2.8,
    car: 13.1,
  });
  assert.equal(goodBank.matched, true);

  const riskyBank = evaluateSipQuality({
    symbol: 'BADB',
    sector: 'Commercial Banks',
    ltp: 320,
    eps: 20,
    pe: 16,
    bookValue: 160,
    npl: 5.4,
    car: 10.2,
  });
  assert.equal(riskyBank.matched, false);
  assert.equal(riskyBank.grade, 'VETO_NRB');

  const lockinTrap = evaluateSipQuality({
    symbol: 'CHCL',
    sector: 'Hydropower',
    ltp: 350,
    eps: 22,
    pe: 16,
    bookValue: 150,
    daysToLockInExpiry: 45,
  });
  assert.equal(lockinTrap.matched, false);
  assert.equal(lockinTrap.grade, 'VETO_LOCKIN');
});

test('Reversal scanner requires prior pullback context, rejects upper-wick bull traps & dumping vetoes', () => {
  const validRev = evaluateReversalSetup(
    { ltp: 308, open: 302, high: 310, low: 299, low52w: 300, high52w: 420, rsi: 33, pChange: 1.5, volume: 6000, turnover: 1800000 },
    null
  );
  assert.equal(validRev.matched, true);

  // Upper-wick rejection bull trap (> 50% upper shadow) must be rejected
  const bullTrap = evaluateReversalSetup(
    { ltp: 305, open: 304, high: 330, low: 302, low52w: 300, rsi: 33, pChange: 0.8, volume: 6000, turnover: 1800000 },
    null
  );
  assert.equal(bullTrap.matched, false);

  // Active institutional distribution veto
  assert.equal(isUnderInstitutionalDistribution({ scr3SellPct: 58, bcr3BuyPct: 22 }), true);
  const dumpingKnife = evaluateReversalSetup(
    { ltp: 308, low52w: 300, rsi: 31, pChange: 0.5, volume: 6000, turnover: 1800000, scr3SellPct: 58, bcr3BuyPct: 22 },
    null
  );
  assert.equal(dumpingKnife.matched, false);

  // Price-Volume confirm & Custom Strategy Rule
  const pv = evaluatePriceVolumeConfirm(
    { pChange: 2.1, volumeSurgeRatio: 1.8, volume: 10000, turnover: 4000000 },
    buildCandles(25, (i) => 400 + i)
  );
  assert.equal(pv.matched, true);
  assert.equal(pv.obvTrend, 'RISING');

  const sr = evaluateSupportResistanceLevels({ ltp: 400, high52w: 440, low52w: 360 }, null);
  assert.equal(sr.support, 360);
  assert.equal(sr.resistance, 440);

  const customPass = evaluateCustomStrategyRule(
    { symbol: 'NABIL', sector: 'Commercial Banks', rsi: 38, pe: 18, eps: 25, volumeSurgeRatio: 1.6, bcr3BuyPct: 42, ltp: 510, ema20: 495, pChange: 1.5 },
    { rsiMax: 45, peMax: 22, epsMin: 20, rvolMin: 1.2, bcr3Min: 30, aboveEma20: true, sector: 'Commercial' }
  );
  assert.equal(customPass, true);
});
