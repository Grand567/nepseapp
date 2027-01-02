import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  buildUnifiedEodSelection,
  computeDynamicNepseOutlook,
  computeNepseBounceRadar,
  computeOpenSlotSummary,
  computeRiskKittaDisplay,
  formatLowCapUnder2000TelegramHtml,
  formatUnifiedEodTelegramHtml,
} from '../proxy/utils/unifiedEodStrategy.mjs';
import {
  formatEarlyIgnitionAlertHtml,
  formatBroker58RadarHtml,
  formatEodStealthOfTheDayHtml,
  formatInstantExecutionTicketHtml,
  handleTelegramCommand,
  sendTelegramPreMarketScan,
  sendTelegramPreOpenGate,
} from '../proxy/telegramNotifier.mjs';
import { resolvePreOpenL2Depth } from '../proxy/workers.mjs';
import { formatEmpiricalDotsTelegramSummary } from '../proxy/utils/empiricalDotsService.mjs';
import { formatTwoPillarTelegramHtml } from '../proxy/utils/twoPillarQuantEngine.mjs';
import {
  mergeIndexBars,
  parseChukulUdfBars,
  parseNepaliPaisaLiveBar,
  syncNepseIndexSeries,
} from '../proxy/utils/nepseIndexSync.mjs';

test('buildUnifiedEodSelection ranks P1 > P2 > P3, deduplicates with confluence, and caps at Top 3', () => {
  const selection = buildUnifiedEodSelection({
    maxLtp: 1000, // Explicit opt-in Rs. 1,000 cap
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
  assert.doesNotMatch(html, /Execution Gate:/, 'Duplicate Execution Gate line must be removed');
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

test('syncNepseIndexSeries fills Nov 5 -> Dec 9 gap via Chukul + NepaliPaisa fallback and persists', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-idx-test-'));
  const tmpBaseline = path.join(tmpDir, 'nepse_index_baseline.json');
  try {
    fs.writeFileSync(tmpBaseline, JSON.stringify([
      { date: '2026-11-05', open: 2650.23, high: 2661.44, low: 2647.11, close: 2655.22, volume: 0, turnover: 3412381686.7, isReal: true },
    ]));

    // Chukul has dates up through 2026-12-08 (lagging 1 day before targetDate 2026-12-09)
    const tsDec08 = Math.floor(Date.parse('2026-12-08T15:00:00+05:45') / 1000);
    const chukulMock = async () => ({
      t: [tsDec08],
      o: [2592.1],
      h: [2604.5],
      l: [2590.0],
      c: [2598.09],
      amt: [3150000000],
    });
    // NepaliPaisa provides today's 2026-12-09 closing bar
    const npMock = async () => ({
      result: [
        {
          indexName: 'NEPSE Index',
          indexValue: 2600.93,
          previousValue: 2598.09,
          difference: 2.84,
          percentChange: 0.11,
          openingValue: 2598.5,
          dayHigh: 2605.1,
          dayLow: 2594.2,
          asOfDate: '2026-12-09T15:00:00',
          turnover: 3190000000,
        },
      ],
    });

    const parsedChukul = parseChukulUdfBars(await chukulMock());
    assert.equal(parsedChukul[0].date, '2026-12-08');
    const parsedNp = parseNepaliPaisaLiveBar(await npMock(), '2026-12-09');
    assert.equal(parsedNp.date, '2026-12-09');
    assert.equal(parsedNp.close, 2600.93);

    const mergedManual = mergeIndexBars(parsedChukul, [parsedNp]);
    assert.equal(mergedManual.length, 2);

    const syncRes = await syncNepseIndexSeries({
      baselinePath: tmpBaseline,
      targetDate: '2026-12-09',
      persist: true,
      fetchChukul: chukulMock,
      fetchNepaliPaisa: npMock,
    });

    assert.equal(syncRes.updated, true);
    assert.equal(syncRes.latestDate, '2026-12-09');
    assert.deepEqual(syncRes.sourcesUsed, ['chukul', 'nepalipaisa']);
    assert.equal(syncRes.series.length, 3);
    assert.equal(syncRes.series[2].close, 2600.93);

    const persisted = JSON.parse(fs.readFileSync(tmpBaseline, 'utf8'));
    assert.equal(persisted.length, 3);
    assert.equal(persisted[2].date, '2026-12-09');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('computeDynamicNepseOutlook and formatter track index freshness explicitly', () => {
  const freshSeries = Array.from({ length: 22 }, (_, i) => ({
    date: `2026-11-${String(i + 1).padStart(2, '0')}`,
    close: 2600 + i,
    low: 2590 + i,
    turnover: 4_000_000_000,
  }));

  const freshOutlook = computeDynamicNepseOutlook({
    targetDate: '2026-11-22',
    indexSeries: freshSeries,
    breadth: { advToday: 150, decToday: 100, advPctToday: 60 },
  });
  assert.equal(freshOutlook.indexAsOfDate, '2026-11-22');
  assert.equal(freshOutlook.isIndexFresh, true);
  const freshHtml = formatUnifiedEodTelegramHtml(buildUnifiedEodSelection({ outlook: freshOutlook }));
  assert.doesNotMatch(freshHtml, /as of 2026-11-22/);

  const staleOutlook = computeDynamicNepseOutlook({
    targetDate: '2026-12-09',
    indexSeries: freshSeries,
    breadth: { advToday: 150, decToday: 100, advPctToday: 60 },
  });
  assert.equal(staleOutlook.indexAsOfDate, '2026-11-22');
  assert.equal(staleOutlook.isIndexFresh, false);
  const staleHtml = formatUnifiedEodTelegramHtml(buildUnifiedEodSelection({ outlook: staleOutlook }));
  assert.match(staleHtml, /as of 2026-11-22/);
});

test('buildUnifiedEodSelection & formatUnifiedEodTelegramHtml integrate FastGate_MA20, WR-first sorting, #8 Tier-B S_SD, and deduplicated #9 Clean S_SD', () => {
  const selection = buildUnifiedEodSelection({
    dotSnapshot: {
      asOfDate: '2026-12-10',
      marketRegime: 'NEUTRAL',
      fastGate: { exposure: 0, label: 'DEFENSIVE_CASH_0', maxDotsSlots: 0, maxSsdSlots: 0, breadthMa20Pct: 31.1, turnoverRatio10v60: 0.86 },
      topSignals: [
        { symbol: 'SHINE', convictionTier: 'A', historicalWinRatePct: 79.3, dotScore: 82, ssd: { ssdPct: 97.5 }, sector: 'Development Banks', ltp: 406.3, tradePlan: { stopLossPrice: 369.7, targetPrice: 479.4 } },
        { symbol: 'GBBL', convictionTier: 'A+', historicalWinRatePct: 90.9, dotScore: 93, ssd: { ssdPct: 81.8 }, sector: 'Development Banks', ltp: 414.0, tradePlan: { stopLossPrice: 376.7, targetPrice: 476.1 } },
        { symbol: 'EBL', stance: 'BUY_SETUP', convictionTier: 'B', historicalWinRatePct: 52.0, dotScore: 83, ssd: { ssdPct: 98.7 }, sector: 'Commercial Banks', ltp: 716.8 },
      ],
      ssdMomentumTop10: [
        { rank: 1, symbol: 'NIL', ssdPct: 99.2, ltp: 527, tradePlan: { gapCapPrice: 536.5 } },
        { rank: 2, symbol: 'SHINE', ssdPct: 97.5, ltp: 406.3, tradePlan: { gapCapPrice: 413.6 } }, // overlaps picks[1] -> deduped
        { rank: 3, symbol: 'EBL', ssdPct: 98.7, ltp: 716.8, tradePlan: { gapCapPrice: 729.7 } },
      ],
    },
    twoPillarScan: { sessionDate: '2026-12-10', marketBreadth: { advToday: 70, decToday: 180, advPctToday: 28 }, pillar1BearBounce: [], pillar2AllWeatherLeaders: [] },
    sixStageScan: null,
    lowCapScan: null,
  });

  assert.equal(selection.picks[0].symbol, 'GBBL', 'Higher WR (90.9%) must rank first');
  assert.equal(selection.picks[1].symbol, 'SHINE');
  assert.ok(selection.standbySsdTop5.every((r) => r.symbol !== 'SHINE' && r.symbol !== 'GBBL'));

  const html = formatUnifiedEodTelegramHtml(selection);
  assert.match(html, /FastGate_MA20:.*DEFENSIVE CASH \(0%\)/);
  assert.match(html, /#8 Tier-B S_SD ≥ 85%/);
  assert.match(html, /#9 Clean S_SD \(STANDBY — Needs RISK-ON 100%\)/);
  assert.match(html, /\$NIL/);
  assert.doesNotMatch(html, /#9 Clean S_SD.*\$SHINE/);
});

test('buildUnifiedEodSelection normalizes SHINE sector via NEPSE_UNIVERSE instead of stale Commercial Banks', () => {
  const selection = buildUnifiedEodSelection({
    dotSnapshot: {
      asOfDate: '2026-12-09',
      marketRegime: 'NEUTRAL',
      topSignals: [
        {
          symbol: 'SHINE',
          sector: 'Commercial Banks',
          convictionTier: 'A',
          historicalWinRatePct: 79.3,
          dotScore: 91,
          ltp: 407,
          tradePlan: { stopLossPrice: 370.37, targetPrice: 480.26 },
        },
      ],
    },
  });
  assert.equal(selection.picks.length, 1);
  assert.equal(selection.picks[0].symbol, 'SHINE');
  assert.equal(selection.picks[0].sector, 'Development Banks');

  const html = formatUnifiedEodTelegramHtml(selection);
  assert.match(html, /\$SHINE<\/code>(?:<\/a>)?<\/b> \(Development Banks\)/);
  assert.doesNotMatch(html, /\$SHINE<\/code>(?:<\/a>)?<\/b> \(Commercial Banks\)/);
});


test('Unified EOD enforces FastGate_MA20: gates #9 outside RISK_ON_100, marks picks standby at 0%, enforces S_SD >= 70%, snaps 0.10 ticks & flags Net R:R / stale fundamentals', () => {
  const selection = buildUnifiedEodSelection({
    dotSnapshot: {
      asOfDate: '2026-12-11',
      marketRegime: 'NEUTRAL',
      fastGate: {
        exposure: 0,
        label: 'DEFENSIVE_CASH_0',
        breadthMa20Pct: 23.9,
        turnoverRatio10v60: 0.83,
        aboveMa20: false,
      },
      topSignals: [
        {
          symbol: 'LOWSSD',
          convictionTier: 'A',
          historicalWinRatePct: 79.3,
          dotScore: 86,
          sector: 'Commercial Banks',
          ltp: 500,
          ssd: { ssdPct: 55.0 },
          tradePlan: { stopLossPrice: 455.0, targetPrice: 590.0 },
        },
        {
          symbol: 'MANDU',
          convictionTier: 'A',
          historicalWinRatePct: 80.7,
          dotScore: 94,
          sector: 'Hydro Power',
          ltp: 848,
          ssd: { ssdPct: 73.6 },
          fundamentalFreshness: { fiscalQuarter: 'Q4 2081/82', isStale: true, ageMonths: 17, label: 'Q4 2081/82 — ~17mo old ⚠️' },
          tradePlan: { stopLossPrice: 771.68, targetPrice: 1000.64, trailArmPct: 10, trailDropPct: 5, maxHoldDays: 50 },
        },
      ],
      ssdMomentumTop10: [
        { symbol: 'NIL', ssdPct: 100, tradePlan: { gapCapPrice: 539.5 } },
      ],
    },
    twoPillarScan: {
      sessionDate: '2026-12-11',
      marketBreadth: { advToday: 80, decToday: 188, advPctToday: 28.6 },
      pillar1BearBounce: [],
      pillar2AllWeatherLeaders: [],
    },
  });

  assert.equal(selection.picks.length, 1, 'LOWSSD (S_SD 55% < 70%) must be filtered out');
  const mandu = selection.picks[0];
  assert.equal(mandu.symbol, 'MANDU');
  assert.equal(mandu.slPrice, 771.7, 'SL should snap to Rs 0.10 tick');
  assert.equal(mandu.tpPrice, 1000.6, 'TP should snap to Rs 0.10 tick');
  assert.ok(mandu.netRR > 1.4 && mandu.netRR < 2.0, `Expected Net R:R < 2.0, got ${mandu.netRR}`);
  assert.match(mandu.exitNote, /\+10%.*-5%/);
  assert.equal(selection.cleanSsdTop5.length, 0, '#9 Clean S_SD must be suppressed when FastGate exposure < 1.0');
  assert.equal(selection.suppressedSsdCount, 1);

  const html = formatUnifiedEodTelegramHtml(selection);
  assert.match(html, /WATCHLIST \/ STANDBY ONLY/);
  assert.match(html, /Net R:R/);
  assert.doesNotMatch(html, /Rs\. null/, 'Must never render Rs. null when chaseCapPrice/trailArmPrice omitted');
  assert.doesNotMatch(html, /Pullback Needed/, 'Net R:R 1.69:1 above 1.35:1 threshold must not contradict with Pullback Needed');
  assert.match(html, /Q4 2081\/82/);
  assert.doesNotMatch(html, /🚀 <b>#9 Clean S_SD 20d/);
  assert.match(html, /Turn ≥ 1\.10x OR Index &gt; MA20 OR MA20 Breadth ≥ 40%/);
});

test('Unified EOD allows #9 Clean S_SD only at RISK_ON_100 and marks Half-Risk at SELECTIVE_50', () => {
  const selectiveSel = buildUnifiedEodSelection({
    dotSnapshot: {
      asOfDate: '2026-12-11',
      fastGate: { exposure: 0.5, label: 'SELECTIVE_50', breadthMa20Pct: 42.1, turnoverRatio10v60: 1.15 },
      topSignals: [
        { symbol: 'GBBL', convictionTier: 'A+', dotScore: 95, sector: 'Development Banks', ltp: 414, ssd: { ssdPct: 89.8 }, tradePlan: { stopLossPrice: 376.7, targetPrice: 496.8 } },
      ],
      ssdMomentumTop10: [{ symbol: 'NIL', ssdPct: 100, tradePlan: { gapCapPrice: 539.5 } }],
    },
  });
  assert.equal(selectiveSel.cleanSsdTop5.length, 0);
  const selectiveHtml = formatUnifiedEodTelegramHtml(selectiveSel);
  assert.match(selectiveHtml, /Half-Risk/);

  const riskOnSel = buildUnifiedEodSelection({
    dotSnapshot: {
      asOfDate: '2026-12-11',
      fastGate: { exposure: 1.0, label: 'RISK_ON_100', breadthMa20Pct: 55.0, turnoverRatio10v60: 1.35 },
      topSignals: [],
      ssdMomentumTop10: [{ symbol: 'NIL', ssdPct: 100, tradePlan: { gapCapPrice: 539.5 } }],
    },
  });
  assert.equal(riskOnSel.cleanSsdTop5.length, 1);
  const riskOnHtml = formatUnifiedEodTelegramHtml(riskOnSel);
  assert.match(riskOnHtml, /#9 Clean S_SD 20d/);
  assert.match(riskOnHtml, /Cap ≤ 539\.5/);
  assert.match(riskOnHtml, /\+1\.8% Cap, 20d Hold/);
});

test('Unified EOD derives Tier A+ trailArmPct (+8.5%), shows rupee Trail/Chase, flags VETO badge, labels 1D Adv/Dec, and explains 0-pick filters', () => {
  const sel = buildUnifiedEodSelection({
    dotSnapshot: {
      asOfDate: '2026-12-22',
      fastGate: { exposure: 0, label: 'DEFENSIVE_CASH_0', breadthMa20Pct: 28.4, turnoverRatio10v60: 0.85 },
      topSignals: [
        {
          symbol: 'GBBL',
          convictionTier: 'A+',
          historicalWinRatePct: 75.0,
          dotScore: 93,
          sector: 'Development Banks',
          ltp: 400,
          ssd: { ssdPct: 82.0 },
          fundamentalHealth: { status: 'PASS', vetoes: [], warnings: [] },
          tradePlan: {
            chaseCapPrice: 416.0,
            stopLossPrice: 364.0,
            targetPrice: 460.0,
            trailArmPrice: 434.0, // +8.5% (no trailArmPct field)
            trailDropPct: 4.5,
            maxHoldDays: 45,
          },
        },
        {
          symbol: 'BADBANK',
          convictionTier: 'A',
          historicalWinRatePct: 79.0,
          dotScore: 90,
          sector: 'Development Banks',
          ltp: 350,
          ssd: { ssdPct: 85.0 },
          fundamentalHealth: { status: 'FAIL', vetoes: ['NPL > 5%'], warnings: [] },
          tradePlan: {
            chaseCapPrice: 364.0,
            stopLossPrice: 318.5,
            targetPrice: 402.5,
          },
        },
      ],
    },
    twoPillarScan: {
      sessionDate: '2026-12-22',
      marketBreadth: { advToday: 120, decToday: 100, advPctToday: 54.5 },
      pillar1BearBounce: [],
      pillar2AllWeatherLeaders: [],
    },
  });

  const pick = sel.picks[0];
  assert.equal(pick.symbol, 'GBBL');
  assert.equal(pick.trailArmPct, 8.5, 'Must derive +8.5% from trailArmPrice when trailArmPct is absent');
  assert.equal(pick.trailArmPrice, 434.0);
  assert.equal(pick.chaseCapPrice, 416.0);
  assert.match(pick.exitNote, /\+8\.5% → -4\.5% Trail \| 45d/);
  assert.equal(sel.fundamentalVetoes.length, 1);
  assert.equal(sel.fundamentalVetoes[0].symbol, 'BADBANK');

  const html = formatUnifiedEodTelegramHtml(sel);
  assert.match(html, /Vetoed \(Fundamental Risk\):.*BADBANK.*\[FUNDAMENTAL VETO\]/);
  assert.match(html, /Standby Ref:/);
  assert.match(html, /Chase ≤ Rs\. 416/);
  assert.match(html, /Trail Rs\. 434/);
  assert.match(html, /1D Adv\/Dec:/);

  const emptySel = buildUnifiedEodSelection({
    maxLtp: 1000,
    dotSnapshot: {
      asOfDate: '2026-12-22',
      topSignals: [
        { symbol: 'HIGHPX', convictionTier: 'A+', ltp: 1500, ssd: { ssdPct: 90 } },
        { symbol: 'LOWSSD', convictionTier: 'A', ltp: 400, ssd: { ssdPct: 55 } },
      ],
    },
  });
  assert.equal(emptySel.picks.length, 0);
  assert.equal(emptySel.counts.p1Dot, 0, 'counts.p1Dot must match qualified picks (no footer drift)');
  assert.equal(emptySel.filterStats.highPriceCount, 1);
  assert.equal(emptySel.filterStats.lowSsdCount, 1);
  const emptyHtml = formatUnifiedEodTelegramHtml(emptySel);
  assert.match(emptyHtml, /Filtered: 1 \(&gt; Rs\. 1,000\), 1 \(S_SD &lt; 70%\)/);

  const lowCapEmptyHtml = formatLowCapUnder2000TelegramHtml({ sessionDate: '2026-12-22', breadthPct: 45, breadthGatePassed: true, candidates: [] });
  assert.doesNotMatch(lowCapEmptyHtml, /all 4 Operator Coil gates/);
  assert.match(lowCapEmptyHtml, /Match &lt; 15%/);
});

test('Unified EOD lifts maxLtp on #5/#8 (keeps 1000 on #9), enforces safety gates on #8/#9, adds dip limit, open slots, kitta sizing, and sector overlap note', () => {
  const lockinMap = new Map([['LOCKEDCO', '2027-01-10']]);
  const sel = buildUnifiedEodSelection({
    lockinMap,
    openSlots: { openCount: 3, maxDotsSlots: 5, freeDotsSlots: 2 },
    dotSnapshot: {
      asOfDate: '2026-12-23',
      fastGate: { exposure: 1.0, label: 'RISK_ON_100', maxDotsSlots: 5, maxSsdSlots: 10, breadthMa20Pct: 55.0, turnoverRatio10v60: 1.25 },
      topSignals: [
        { symbol: 'HIGHINS', convictionTier: 'A+', historicalWinRatePct: 80.0, dotScore: 95, sector: 'Life Insurance', ltp: 2500, ssd: { ssdPct: 88.0 }, tradePlan: { chaseCapPrice: 2600, stopLossPrice: 2275, targetPrice: 2875 } },
        { symbol: 'GBBL', convictionTier: 'A', historicalWinRatePct: 79.0, dotScore: 90, sector: 'Development Banks', ltp: 400, ssd: { ssdPct: 82.0 }, tradePlan: { chaseCapPrice: 416, stopLossPrice: 364, targetPrice: 460 } },
        { symbol: 'MNBBL', convictionTier: 'A', historicalWinRatePct: 79.0, dotScore: 89, sector: 'Development Banks', ltp: 360, ssd: { ssdPct: 80.0 }, tradePlan: { chaseCapPrice: 374.4, stopLossPrice: 327.6, targetPrice: 414 } },
        { symbol: 'BADTIERB', stance: 'BUY_SETUP', convictionTier: 'B', dotScore: 80, sector: 'Hydro Power', ltp: 500, ssd: { ssdPct: 92.0 }, fundamentalHealth: { status: 'FAIL', vetoes: ['D/E > 3x'], warnings: [] } },
        { symbol: 'LOCKEDCO', stance: 'BUY_SETUP', convictionTier: 'B', dotScore: 82, sector: 'Hydro Power', ltp: 450, ssd: { ssdPct: 95.0 } },
        { symbol: 'GOODTB', stance: 'BUY_SETUP', convictionTier: 'B', dotScore: 84, sector: 'Microfinance', ltp: 1400, ssd: { ssdPct: 91.0 } },
      ],
      ssdMomentumTop10: [
        { symbol: 'EXPENSIVE', ssdPct: 99.0, ltp: 1500, tradePlan: { gapCapPrice: 1527 } }, // >1000 dropped on #9
        { symbol: 'LOCKEDCO', ssdPct: 98.0, ltp: 450, tradePlan: { gapCapPrice: 458.1 } }, // lock-in cliff dropped on #9
        { symbol: 'CHEAPOK', ssdPct: 97.0, ltp: 500, tradePlan: { gapCapPrice: 509 } },
      ],
    },
  });

  // #5 accepts > Rs. 1,000 stock HIGHINS and counts match qualified picks exactly
  assert.equal(sel.picks.length, 3);
  assert.equal(sel.picks[0].symbol, 'HIGHINS');
  assert.equal(sel.picks[0].dipLimitPrice, 2462.5);
  assert.equal(sel.counts.p1Dot, 3);

  // #8 accepts > Rs. 1,000 GOODTB, rejects FAIL BADTIERB and lock-in LOCKEDCO
  assert.deepEqual(sel.tierBSsd85.map((s) => s.symbol), ['GOODTB']);

  // #9 keeps Rs. 1,000 cap (drops EXPENSIVE) and rejects lock-in LOCKEDCO
  assert.deepEqual(sel.cleanSsdTop5.map((r) => r.symbol), ['CHEAPOK']);

  // Risk kitta sizing handles < 10 kitta gracefully on Rs. 2,500 stock
  const sizingHigh = computeRiskKittaDisplay(2500, 2275, 100000, 1.0);
  assert.match(sizingHigh, /Min 10/);
  const sizingLow = computeRiskKittaDisplay(400, 364, 500000, 1.0);
  assert.match(sizingLow, /130 kitta/);

  // Open slot warning & sector overlap info note render cleanly
  const html = formatUnifiedEodTelegramHtml(sel);
  assert.match(html, /Open Slots:.*3\/5 Dots used.*2 free/);
  assert.match(html, /Dip Limit.*2462\.5.*-1\.5%/);
  assert.match(html, /Sector Overlap:.*2 picks in Development Banks/);
  assert.match(html, /Sizing \(1% risk\):/);
  assert.doesNotMatch(html, /#8 Tier-B S_SD.*BADTIERB/);
  assert.doesNotMatch(html, /#8 Tier-B S_SD.*LOCKEDCO/);
  assert.doesNotMatch(html, /#9 Clean S_SD.*EXPENSIVE/);
  assert.doesNotMatch(html, /#9 Clean S_SD.*LOCKEDCO/);
});

test('computeNepseBounceRadar detects 2D MA20 reclaim, FTD arming, Investor Verdict & clean System Tracker slots', () => {
  const series = Array.from({ length: 28 }, (_, i) => ({
    date: `2026-11-${String(i + 1).padStart(2, '0')}`,
    close: i < 25 ? 2600 - i * 3 : (i === 25 ? 2525 : 2620 + (i - 26) * 15),
    low: i < 25 ? 2595 - i * 3 : 2520,
    turnover: 4_000_000_000,
  }));
  const radar = computeNepseBounceRadar({ indexSeries: series });
  assert.ok(radar && radar.ma20 > 0);
  assert.equal(radar.ma20Reclaimed2d, true);
  assert.match(radar.statusBadge, /2D > MA20 Reclaimed/);

  const sel = buildUnifiedEodSelection({
    openSlots: { openCount: 13, maxDotsSlots: 0, freeDotsSlots: 0 },
    outlook: computeDynamicNepseOutlook({ indexSeries: series.slice(0, 22), breadth: { advToday: 90, decToday: 160, advPctToday: 36 } }),
    dotSnapshot: {
      asOfDate: '2026-11-22',
      fastGate: { exposure: 0, label: 'DEFENSIVE_CASH_0', maxDotsSlots: 0, maxSsdSlots: 0, breadthMa20Pct: 21.8, turnoverRatio10v60: 0.72 },
      topSignals: [],
    },
  });
  const html = formatUnifiedEodTelegramHtml(sel);
  assert.match(html, /VERDICT: HOLD CASH \(0%\)/);
  assert.match(html, /Bounce Radar:/);
  assert.match(html, /System Tracker:.*13 open signals/);
  assert.doesNotMatch(html, /13\/0 Dots used/);
});

test('Telegram bot audit regressions: zero leadBrokerDisplay crashes, honest Pre-Open depth, FastGate parity in /dots and /pillars', async () => {
  process.env.SUPPRESS_TEST_ALERTS = 'true';
  assert.match(formatEarlyIgnitionAlertHtml({ symbol: 'NABIL', ltp: 520, brokerId: 58, buyQty: 20000, sellQty: 1000 }), /EARLY IGNITION ALERT/);
  assert.match(formatBroker58RadarHtml([], '2026-12-23'), /BROKER #58 OPERATOR RADAR/);
  assert.match(formatBroker58RadarHtml([{ symbol: 'GHL', ltp: 300, buy_vol: 25000, net_vol: 20000, buy_amt: 7500000 }], '2026-12-23'), /PRE-BOOM SETUPS/);
  assert.match(formatEodStealthOfTheDayHtml(null, [], '2026-12-23'), /EOD STEALTH ACCUMULATION REPORT/);
  assert.match(formatInstantExecutionTicketHtml({ symbol: 'SHIVM', ltp: 510, limitPrice: 510 }), /INSTANT BUY TRIGGER/);

  const preMkt = await sendTelegramPreMarketScan({
    sessionDate: '2026-12-23',
    candidates: [{ symbol: 'GBBL', ltp: 416, entryLow: 410, entryHigh: 418, chaseCap: 426, stopLoss: 380, target1: 450, target2: 490 }],
  });
  assert.equal(preMkt.success, true);

  const preOpen = await sendTelegramPreOpenGate({
    sessionDate: '2026-12-23', symbol: 'GBBL', indicativeOpen: 416, basePivot: 416, chaseCap: 426.4, gapPct: 0, obir: 'DEPTH_UNAVAILABLE', bidVolume: null, askVolume: null, verdict: 'CLEAR',
  });
  assert.doesNotMatch(preOpen.text, /positive buyer depth/);
  assert.match(preOpen.text, /Verify Live L2 Depth/);

  const dotsHtml = formatEmpiricalDotsTelegramSummary({
    success: true, asOfDate: '2026-12-23', marketRegime: 'NEUTRAL',
    fastGate: { exposure: 0, breadthMa20Pct: 21.8, turnoverRatio10v60: 0.72, isSufficientUniverse: true },
    topSignals: [{ symbol: 'GBBL', convictionTier: 'A', stance: 'STRONG_BUY', ltp: 416, dotScore: 92, historicalWinRatePct: 79.3, ssd: { ssdPct: 94 }, tradePlan: { stopLossPrice: 378.7, targetPrice: 491, chaseCapPrice: 432.7, trailArmPrice: 457.7, trailDropPct: 5 } }],
    tierBSsd85: [{ symbol: 'NMB', ssd: { ssdPct: 95.7 } }],
    ssdMomentumTop10: [{ rank: 1, symbol: 'CZBIL', ssdPct: 98, ltp: 220, tradePlan: { gapCapPrice: 224 } }],
  });
  assert.match(dotsHtml, /#8 High-Demand Tier-B \(STANDBY — Cash Gate 0%\)/);
  assert.match(dotsHtml, /#9 CLEAN S_SD 20d \(STANDBY — Needs RISK-ON 100%\)/);

  const pillarsHtml = formatTwoPillarTelegramHtml(
    { success: true, sessionDate: '2026-12-23', marketBreadth: { structuralRegime: 'BEAR', advToday: 90, decToday: 160, advPctToday: 36, pctAboveEma20: 21.8, isMarketPanic2D: false }, pillar1BearBounce: [], pillar2AllWeatherLeaders: [] },
    { fastGate: { exposure: 0 } }
  );
  assert.match(pillarsHtml, /DEFENSIVE CASH \(0%\)/);
  assert.match(pillarsHtml, /STANDBY — Cash Gate 0%/);
});

test('Pre-Open L2 Depth resolver, Cash Gate pre-open/pre-market guards, and streamlined /help menu', async () => {
  process.env.SUPPRESS_TEST_ALERTS = 'true';
  const nowMs = Date.parse('2026-12-24T05:05:00Z');
  const mockDbFresh = {
    prepare: () => ({
      get: () => ({ total_bid_kitta: 18000, total_ask_kitta: 6000, updated_at: '2026-12-24T04:55:00Z' }),
    }),
  };
  const freshDepth = await resolvePreOpenL2Depth('GBBL', { dbInstance: mockDbFresh, liveFetch: false, nowMs });
  assert.equal(freshDepth.source, 'sqlite_cache');
  assert.equal(freshDepth.bidVol, 18000);
  assert.equal(freshDepth.askVol, 6000);
  assert.equal(freshDepth.obir, '+0.50');
  assert.equal(freshDepth.obirNum, 0.5);

  const mockDbStale = {
    prepare: () => ({
      get: () => ({ total_bid_kitta: 18000, total_ask_kitta: 6000, updated_at: '2026-12-23T09:00:00Z' }),
    }),
  };
  const staleDepth = await resolvePreOpenL2Depth('GBBL', { dbInstance: mockDbStale, liveFetch: false, nowMs });
  assert.equal(staleDepth.obir, 'DEPTH_UNAVAILABLE');

  const cashGatePreOpen = await sendTelegramPreOpenGate({
    sessionDate: '2026-12-24', symbol: 'GBBL', indicativeOpen: 416, basePivot: 416, chaseCap: 426.4, gapPct: 0,
    obir: '+0.50', bidVolume: 18000, askVolume: 6000, verdict: 'CASH_GATE', fastGate: { exposure: 0 },
  });
  assert.match(cashGatePreOpen.text, /HOLD CASH/);
  assert.doesNotMatch(cashGatePreOpen.text, /GREEN LIGHT/);

  const preMktCash = await sendTelegramPreMarketScan({
    sessionDate: '2026-12-24', fastGate: { exposure: 0 },
    candidates: [{ symbol: 'GBBL', ltp: 416, entryLow: 410, entryHigh: 418, chaseCap: 426, stopLoss: 380, target1: 450, target2: 490 }],
  });
  assert.match(preMktCash.text, /DEFENSIVE CASH \(0% FastGate\)/);
  assert.match(preMktCash.text, /STANDBY WATCHLIST/);

  const helpRes = await handleTelegramCommand('/help', { chatId: '12345' });
  assert.match(helpRes.text, /Where to Invest &amp; Market Bounce/);
  assert.match(helpRes.text, /Pro \/ Legacy Scanners/);
});
