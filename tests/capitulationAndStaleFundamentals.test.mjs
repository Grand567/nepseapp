import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  detectDefendingBrokerFlip,
  detectExtremeCapitulationSqueeze,
  evaluateCorporateSwapParity,
} from '../proxy/utils/capitulationAndFlipDetector.mjs';
import { evaluateEmpiricalStockPrediction } from '../src/utils/empiricalDotPredictor.js';
import { buildEmpiricalDotsSnapshot } from '../proxy/utils/empiricalDotsService.mjs';

describe('SINDU remediation guards: stale fundamentals, broker-flip exit, swap parity & squeeze watchlist', () => {
  it('flags stale fundamentals as FUNDAMENTALS_STALE instead of PROFITABLE', () => {
    const candles = Array.from({ length: 25 }, (_, i) => ({
      date: `2026-12-${String(i + 1).padStart(2, '0')}`,
      open: 300, high: 305, low: 295, close: 300, volume: 10000, turnover: 3_000_000,
    }));
    const stalePred = evaluateEmpiricalStockPrediction({
      symbol: 'SINDU',
      candles,
      dailyRollup: {},
      fundamentals: { eps: 0.18, roe: 0.19, fiscalQuarter: 'Q4 2081/82', ageDays: 534, ageMonths: 18, isStale: true, freshnessLabel: 'Q4 2081/82 — ~18mo old ⚠️' },
    });
    assert.equal(stalePred.earningsBadge, 'FUNDAMENTALS_STALE');
    assert.equal(stalePred.fundamentalsFreshness?.isStale, true);

    const freshPred = evaluateEmpiricalStockPrediction({
      symbol: 'NABIL',
      candles,
      dailyRollup: {},
      fundamentals: { eps: 25, roe: 14, fiscalQuarter: 'Q1 2083/84', ageDays: 75, ageMonths: 3, isStale: false, freshnessLabel: 'Q1 2083/84' },
    });
    assert.equal(freshPred.earningsBadge, 'STRONG_EARNINGS');
  });

  it('detectDefendingBrokerFlip catches Broker #17 flipping from net buyer to net seller', () => {
    const rollup = {
      '2026-12-29': { '17': [54090, 7085, 14393349, 1967150, 5715], '42': [5304, 12388, 1443377, 3170584, 104], '58': [2415, 10455, 642824, 2787407, 554] },
      '2026-12-31': { '17': [37259, 3325, 10146743, 945463, 635], '43': [25708, 1017, 7491825, 287000, 480], '42': [502, 9440, 142000, 2681620, 0] },
      '2027-01-01': { '17': [6089, 12706, 1947992, 3992606, 0], '63': [32951, 1800, 10626367, 570000, 50] },
    };
    const flip = detectDefendingBrokerFlip(rollup, { asOfDate: '2027-01-01' });
    assert.equal(flip.flipped, true);
    assert.equal(flip.brokerId, '17');
    assert.ok(flip.todayNet < 0);
    assert.ok(flip.prior2dBuySharePct >= 50);

    // Must NOT fire when defender is still buying
    const noFlipRollup = {
      ...rollup,
      '2027-01-01': { '17': [20000, 2000, 6000000, 600000, 0], '63': [10000, 5000, 3000000, 1500000, 0] },
    };
    assert.equal(detectDefendingBrokerFlip(noFlipRollup, { asOfDate: '2027-01-01' }).flipped, false);
  });

  it('detectExtremeCapitulationSqueeze flags >=25% 3-day waterfall with high RVOL as experimental watchlist only', () => {
    const candles = Array.from({ length: 24 }, (_, i) => ({
      date: `2026-12-${String(i + 1).padStart(2, '0')}`,
      open: 400, high: 405, low: 395, close: 400, volume: 10000,
    }));
    candles.push(
      { date: '2026-12-23', open: 372, high: 380, low: 333, close: 333, volume: 150000 },
      { date: '2026-12-28', open: 316, high: 316, low: 283, close: 283, volume: 20000 },
      { date: '2026-12-29', open: 280, high: 291, low: 241, close: 263, volume: 101000 },
    );
    const res = detectExtremeCapitulationSqueeze({
      symbol: 'SINDU',
      candles,
      brokerFlip: { flipped: false, defendingBroker: { brokerId: '17', brokerName: 'ABC Securities', prior2dBuySharePct: 52 } },
      avgTurnover20: 5_000_000,
    });
    assert.ok(res);
    assert.equal(res.isSqueezeWatch, true);
    assert.equal(res.tag, 'EXPERIMENTAL_HIGH_RISK_TACTICAL_T3_T5');
    assert.ok(res.worstRet3dPct <= -25);

    // Calm stock must NOT trigger
    const calm = detectExtremeCapitulationSqueeze({
      symbol: 'NABIL',
      candles: candles.slice(0, 22),
      avgTurnover20: 10_000_000,
    });
    assert.equal(calm, null);
  });

  it('evaluateCorporateSwapParity detects SINDU premium over 0.6x MNBBL swap ratio', () => {
    const swap = evaluateCorporateSwapParity('SINDU', 328.9, (sym) => (sym === 'MNBBL' ? 336 : null));
    assert.ok(swap);
    assert.equal(swap.impliedParity, 201.6);
    assert.equal(swap.isOverParityTrap, true);
    assert.ok(swap.premiumPct > 60);
    assert.equal(evaluateCorporateSwapParity('NABIL', 500, () => 336), null);
  });

  it('live drabyashree_ledger.db snapshot flags SINDU safely without adding it to topSignals', () => {
    const db = new Database('proxy/data/drabyashree_ledger.db', { readonly: true });
    try {
      const snap = buildEmpiricalDotsSnapshot({ db, forceRefresh: true });
      const sindu = snap.stocks?.SINDU;
      assert.ok(sindu, 'SINDU should exist in snapshot.stocks');
      assert.ok(
        sindu.earningsBadge === 'LOSS_MAKING' || sindu.earningsBadge === 'FUNDAMENTALS_STALE',
        `Expected SINDU earningsBadge to be LOSS_MAKING (fresh Q1 2083/84) or FUNDAMENTALS_STALE (older snapshot), got ${sindu.earningsBadge}`
      );
      assert.equal(sindu.brokerFlip?.flipped, true);
      assert.equal(sindu.brokerFlip?.brokerId, '17');
      assert.equal(sindu.swapParity?.isOverParityTrap, true);
      assert.ok(sindu.distributionExit?.softWarnings?.some((w) => w.includes('flipped net SELLER')));
      assert.ok(sindu.distributionExit?.softWarnings?.some((w) => w.includes('swap parity')));
      assert.equal(snap.topSignals.some((s) => s.symbol === 'SINDU'), false);
      assert.ok(Array.isArray(snap.extremeSqueezeWatchlist));
      assert.ok(snap.extremeSqueezeWatchlist.some((s) => s.symbol === 'SINDU'));
    } finally {
      db.close();
    }
  });
});
