import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUnifiedEodSelection,
  computeDynamicNepseOutlook,
  formatLowCapUnder2000TelegramHtml,
  formatUnifiedEodTelegramHtml,
} from '../proxy/utils/unifiedEodStrategy.mjs';

test('buildUnifiedEodSelection ranks P1 > P2 > P3, deduplicates with confluence, and caps at Top 3', () => {
  const selection = buildUnifiedEodSelection({
    dotSnapshot: {
      asOfDate: '2026-12-04',
      marketRegime: 'NEUTRAL',
      topSignals: [
        { symbol: 'STC', convictionTier: 'A+', historicalWinRatePct: 79.3, dotScore: 97, sector: 'Trading', ltp: 5799, tradePlan: { stopLossPrice: 5277.1, targetPrice: 6668.9 } }, // Excluded: LTP > 1000
        { symbol: 'EBL', convictionTier: 'A+', historicalWinRatePct: 90.9, dotScore: 94, sector: 'Commercial Banks', ltp: 719, tradePlan: { stopLossPrice: 654.3, targetPrice: 826.9 } },
        { symbol: 'PCBL', convictionTier: 'B', historicalWinRatePct: 52.0, dotScore: 60, sector: 'Commercial Banks', ltp: 260 }, // Tier B ignored
      ],
    },
    twoPillarScan: {
      sessionDate: '2026-12-04',
      marketBreadth: { advToday: 62, decToday: 221, advPctToday: 21.9, structuralRegime: 'BEAR' },
      pillar1BearBounce: [],
      pillar2AllWeatherLeaders: [
        { symbol: 'SBL', sector: 'Commercial Banks', ltp: 440, score: 80, ticket: { slPrice: 420.2, tpPrice: 466.4 } },
        { symbol: 'NIMB', sector: 'Commercial Banks', ltp: 214.5, score: 75, ticket: { slPrice: 204.8, tpPrice: 227.4 } },
      ],
    },
    sixStageScan: {
      sessionDate: '2026-12-04',
      candidates: [
        { symbol: 'SBL', sector: 'Commercial Banks', ltp: 440, score: 32, ticket: { slPrice: 422.4, tpPrice: 479.6 } },
        { symbol: 'SHEL', sector: 'Hydro Power', ltp: 310, score: 18, ticket: { slPrice: 297.6, tpPrice: 337.9 } },
      ],
    },
  });

  assert.equal(selection.picks.length, 4); // Top 3 (EBL, SBL, NIMB) + 1 Hydro Rotation (SHEL)
  assert.equal(selection.picks[0].symbol, 'EBL');
  assert.equal(selection.picks[0].priority, 1);
  assert.equal(selection.picks[1].symbol, 'SBL');
  assert.deepEqual(selection.picks[1].engines, ['Two-Pillar P2 RS', '6-Stage Tier 1']);
  assert.equal(selection.picks[2].symbol, 'NIMB');
  assert.equal(selection.picks[3].symbol, 'SHEL');
  assert.equal(selection.picks[3].isHydroRotation, true);

  const html = formatUnifiedEodTelegramHtml(selection);
  assert.match(html, /DRAVYASHREE UNIFIED EOD PICKS/);
  assert.match(html, /2\/3 Confluence/);
  assert.match(html, /Hydro Rotation/);
});

test('formatUnifiedEodTelegramHtml outputs Hold Cash when zero picks qualify', () => {
  const selection = buildUnifiedEodSelection({
    dotSnapshot: { asOfDate: '2026-12-04', marketRegime: 'BEAR', topSignals: [] },
    twoPillarScan: { sessionDate: '2026-12-04', marketBreadth: { advToday: 50, decToday: 200, advPctToday: 20 }, pillar1BearBounce: [], pillar2AllWeatherLeaders: [] },
    sixStageScan: { sessionDate: '2026-12-04', candidates: [] },
  });

  assert.equal(selection.picks.length, 0);
  const html = formatUnifiedEodTelegramHtml(selection);
  assert.match(html, /NO ENTRY TODAY — Hold Cash/);
});

test('computeDynamicNepseOutlook computes dynamic support, RSI, slopes, and conditional gate', () => {
  const indexSeries = Array.from({ length: 22 }, (_, i) => ({
    date: `2026-11-${String(i + 1).padStart(2, '0')}`,
    close: 2650 - i * 2,
    low: 2640 - i * 2,
    turnover: 4_370_000_000,
  }));
  const outlook = computeDynamicNepseOutlook({
    indexSeries,
    breadth: { advToday: 102, decToday: 245, advPctToday: 29.4, isMarketPanic2D: false },
  });

  assert.equal(outlook.regimeLabel, 'Sideways-to-Bearish');
  assert.equal(outlook.stanceLabel, 'Conditional Entry');
  assert.equal(outlook.supportFloor, 2598);
  assert.equal(outlook.turnoverArba, 4.37);
  assert.equal(outlook.breakdownTriggerArba, 5.46);
  assert.ok(outlook.slope5d < 0 && outlook.slope1m < 0);
  assert.ok(outlook.rsi14 !== null);

  const selection = buildUnifiedEodSelection({
    twoPillarScan: {
      sessionDate: '2026-12-04',
      marketBreadth: { advToday: 102, decToday: 245, advPctToday: 29.4 },
      pillar1BearBounce: [],
      pillar2AllWeatherLeaders: [{ symbol: 'SBL', sector: 'Commercial Banks', ltp: 440, score: 80, ticket: { slPrice: 420.2, tpPrice: 466.4 } }],
    },
    outlook,
  });
  const html = formatUnifiedEodTelegramHtml(selection);
  assert.match(html, /1️⃣ <b>Regime &amp; Flow:<\/b>/);
  assert.match(html, /2️⃣ <b>Technicals:<\/b>/);
  assert.match(html, /3️⃣ <b>Next-Session \(Conditional Entry\):<\/b>/);
  assert.match(html, /time-scaled turnover &gt; Rs\. 5\.46 Arba/);
  assert.match(html, /Execution Gate:/);
});

test('formatLowCapUnder2000TelegramHtml and unified lowCapSpotlight render upgraded 4-addition operator coil picks', () => {
  const lowCapScan = {
    sessionDate: '2026-12-04',
    breadthPct: 45.2,
    breadthGatePassed: true,
    candidates: [
      {
        symbol: 'SHEL',
        sector: 'Hydro Power',
        ltp: 309.0,
        turnoverCr: 2.33,
        sharesOutM: 2.0,
        floatM: 0.6,
        isMicroFloat: true,
        mcapArba: 0.62,
        eps: 6.78,
        imb15Pct: 24.5,
        leadRet15Pct: 93,
        sbRatio: 1.65,
        repeatWhale5d: 2,
        range10Pct: 7.0,
        vdu3d: 0.72,
        rs5dPct: 1.2,
        ticket: { slPrice: 287.4, tp1Price: 346.1 },
      },
    ],
  };
  const lcHtml = formatLowCapUnder2000TelegramHtml(lowCapScan);
  assert.match(lcHtml, /LOW-CAP OPERATOR COIL RADAR \(LTP ≤ Rs\. 2,000\)/);
  assert.match(lcHtml, /\$SHEL/);
  assert.match(lcHtml, /MICRO-FLOAT ≤ 10L/);
  assert.match(lcHtml, /Disp <b>1\.65x<\/b>/);
  assert.match(lcHtml, /Book 50% @ <b>Rs\. 346\.1<\/b>/);

  const selection = buildUnifiedEodSelection({
    twoPillarScan: { sessionDate: '2026-12-04', pillar1BearBounce: [], pillar2AllWeatherLeaders: [] },
    lowCapScan,
  });
  const uHtml = formatUnifiedEodTelegramHtml(selection);
  assert.match(uHtml, /Low-Cap Operator Coil Spotlight \(≤ Rs\. 2,000 • 66\.7% WR\)/);
  assert.match(uHtml, /\$SHEL/);
});
