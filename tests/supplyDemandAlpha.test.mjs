import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SSD_MIN_TURNOVER_NPR,
  SSD_DOTS_MIN_PCT,
  SSD_PURE_TRACK_MIN_PCT,
  computeFastGateMa20,
  computeLeaveOneOutSectorRet10,
  computeStockSupplyDemandFeatures,
  rankCrossSectionalSupplyDemand,
} from '../src/utils/supplyDemandAlpha.js';

function makeSeries(symbol, sector, count = 70, startPrice = 300, dailyRet = 0.002, turnoverPerDay = 6_000_000) {
  const adjusted = [];
  const dailyRollup = {};
  let p = startPrice;
  const startMs = Date.UTC(2026, 6, 1);

  for (let i = 0; i < count; i++) {
    const dt = new Date(startMs + i * 86400000).toISOString().slice(0, 10);
    if (i > 0) p = +(p * (1 + dailyRet)).toFixed(2);
    const vol = Math.round(turnoverPerDay / p);
    adjusted.push({
      date: dt,
      open: +(p * 0.995).toFixed(2),
      high: +(p * 1.01).toFixed(2),
      low: +(p * 0.99).toFixed(2),
      close: p,
      rawClose: p,
      volume: vol,
      turnover: Math.round(vol * p),
    });
    dailyRollup[dt] = {
      '58': [Math.round(vol * 0.45), Math.round(vol * 0.05), 0, 0, 10],
      '45': [Math.round(vol * 0.25), Math.round(vol * 0.05), 0, 0, 10],
      '49': [Math.round(vol * 0.15), Math.round(vol * 0.05), 0, 0, 10],
      '10': [Math.round(vol * 0.05), Math.round(vol * 0.40), 0, 0, 20],
      '11': [Math.round(vol * 0.10), Math.round(vol * 0.45), 0, 0, 25],
    };
  }
  return { sym: symbol, sector, adjusted, dailyRollup };
}

test('computeFastGateMa20 distinguishes RISK_ON_100, SELECTIVE_50, DEFENSIVE_CASH_0, and small-universe fallback', () => {
  // 1. Small universe (<10 liquid) safe fallback -> exposure 1.0, isSufficientUniverse false
  const small = [makeSeries('S1', 'Hydro Power', 65, 300, -0.004)];
  const fgSmall = computeFastGateMa20(small);
  assert.equal(fgSmall.isSufficientUniverse, false);
  assert.equal(fgSmall.exposure, 1.0);
  assert.equal(fgSmall.maxDotsSlots, 5);
  assert.equal(fgSmall.maxSsdSlots, 10);

  // 2. Bull risk-on: 15 liquid rising stocks -> mktIdx > mktMa20 & breadth >= 45%
  const bullSeries = Array.from({ length: 15 }, (_, idx) =>
    makeSeries(`BULL${idx}`, 'Hydro Power', 65, 300, 0.004, 5_000_000)
  );
  const fgBull = computeFastGateMa20(bullSeries);
  assert.equal(fgBull.isSufficientUniverse, true);
  assert.equal(fgBull.exposure, 1.0);
  assert.equal(fgBull.label, 'RISK_ON_100');
  assert.equal(fgBull.maxDotsSlots, 5);
  assert.equal(fgBull.maxSsdSlots, 10);
  assert.ok(fgBull.breadthMa20Pct >= 45);

  // 3. Bear defensive cash: 15 liquid falling stocks -> mktIdx < mktMa20 & breadth < 40%
  const bearSeries = Array.from({ length: 15 }, (_, idx) =>
    makeSeries(`BEAR${idx}`, 'Hydro Power', 65, 500, -0.005, 5_000_000)
  );
  const fgBear = computeFastGateMa20(bearSeries);
  assert.equal(fgBear.isSufficientUniverse, true);
  assert.equal(fgBear.exposure, 0.0);
  assert.equal(fgBear.label, 'DEFENSIVE_CASH_0');
  assert.equal(fgBear.maxDotsSlots, 0);
  assert.equal(fgBear.maxSsdSlots, 0);

  // 4. Selective chop defense: rising turnover ratio >= 1.10x but declining price & breadth < 40%
  const selectiveSeries = Array.from({ length: 65 }, (_, idx) => {
    const s = makeSeries(`SEL${idx}`, 'Hydro Power', 65, 500, -0.005, 5_000_000);
    for (let i = 55; i < 65; i++) {
      s.adjusted[i].turnover = Math.round(s.adjusted[i].turnover * 1.6);
    }
    return s;
  });
  const fgSelective = computeFastGateMa20(selectiveSeries);
  assert.equal(fgSelective.label, 'SELECTIVE_50');
  assert.equal(fgSelective.maxDotsSlots, 3);
  assert.equal(fgSelective.maxSsdSlots, 0, 'SELECTIVE_50 must set maxSsdSlots to 0 for chop defense');
});

test('computeStockSupplyDemandFeatures and rankCrossSectionalSupplyDemand rank clean leaders above churny laggards', () => {
  assert.equal(SSD_MIN_TURNOVER_NPR, 2_000_000);
  assert.equal(SSD_DOTS_MIN_PCT, 70);
  assert.equal(SSD_PURE_TRACK_MIN_PCT, 85);

  const peers = [];
  for (let k = 0; k < 6; k++) {
    peers.push(makeSeries(`H${k}`, 'Hydro Power', 70, 300, 0.002 + k * 0.0005, 4_000_000 + k * 500_000));
  }
  // Leader: near 60d high, low churn, moderate turnover, multi-broker accumulation
  const leader = makeSeries('LEAD', 'Hydro Power', 70, 300, 0.006, 3_500_000);

  // Laggard: falling, high churn, huge crowded turnover, single-broker dominated
  const laggard = makeSeries('LAG', 'Hydro Power', 70, 500, -0.005, 50_000_000);
  for (const dt of Object.keys(laggard.dailyRollup)) {
    laggard.dailyRollup[dt] = {
      '58': [45000, 44000, 0, 0, 120],
      '45': [20000, 20000, 0, 0, 80],
    };
  }

  // Illiquid stock (<1.5M) & upper-circuit locked stock (+15% in post-Apr-2026 regime)
  const illiq = makeSeries('ILLIQ', 'Hydro Power', 70, 200, 0.003, 500_000);
  const locked = makeSeries('LOCK', 'Hydro Power', 70, 300, 0.002, 4_000_000);
  const lastC = locked.adjusted[locked.adjusted.length - 1];
  const prevC = locked.adjusted[locked.adjusted.length - 2];
  lastC.close = +(prevC.close * 1.15).toFixed(2);
  lastC.high = lastC.close;

  const allSeries = [...peers, leader, laggard, illiq, locked];
  const fg = computeFastGateMa20(allSeries);
  const secRet10 = computeLeaveOneOutSectorRet10(allSeries);

  const feats = allSeries.map((s) =>
    computeStockSupplyDemandFeatures({
      symbol: s.sym,
      candles: s.adjusted,
      dailyRollup: s.dailyRollup,
      mktIdxByDate: fg.mktIdxByDate,
      sectorRet10d: secRet10.get(s.sym) ?? 0,
    })
  );

  const ranked = rankCrossSectionalSupplyDemand(feats);
  const rLead = ranked.get('LEAD');
  const rLag = ranked.get('LAG');
  const rIlliq = ranked.get('ILLIQ');
  const rLock = ranked.get('LOCK');

  assert.equal(rLead.isPureSsdEligible, true);
  assert.equal(rLag.isPureSsdEligible, true);
  assert.ok(rLead.ssdPct > rLag.ssdPct, `Expected LEAD (${rLead.ssdPct}) > LAG (${rLag.ssdPct})`);
  assert.ok(rLead.ssdRaw > rLag.ssdRaw);
  assert.equal(rIlliq.isPureSsdEligible, false);
  assert.equal(rLock.isUpperCircuit, true);
  assert.equal(rLock.isPureSsdEligible, false);
});
