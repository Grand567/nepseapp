import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCappedPositionSize,
  computeSmaSeededEma,
  computeRsi,
  computeAdaptivePoc,
  evaluatePromoterLockinCliff,
  evaluateFundamentalFreshness,
  summarizeMarketDepthObir,
  summarizeCorporateNews,
  buildStockDeepAnalysis,
  formatStockDeepAnalysisTelegramHtml,
} from '../proxy/utils/stockAnalyzeEngine.mjs';
import {
  parseMeroLaganiFiscalQuarter,
  mergeFundamentalsWithLive,
  resolveLatestDividendSummary,
} from '../proxy/utils/liveFundamentalsFetcher.mjs';

function makeDescHist(n = 30, { baseClose = 400, latestClose = 414, prevClose = 400, latestOpen = 412, avgTurn = 5_000_000, latestTurn = 5_000_000, latestDate = '2026-12-10' } = {}) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const dt = new Date(Date.parse(`${latestDate}T00:00:00Z`) - i * 86400000).toISOString().slice(0, 10);
    const c = i === 0 ? latestClose : (i === 1 ? prevClose : baseClose);
    const o = i === 0 ? latestOpen : c;
    out.push({
      date: dt,
      openPrice: o,
      highPrice: Math.max(o, c) * 1.01,
      lowPrice: Math.min(o, c) * 0.99,
      closePrice: c,
      totalVolume: Math.round((i === 0 ? latestTurn : avgTurn) / c),
      totalTurnover: i === 0 ? latestTurn : avgTurn,
    });
  }
  return out;
}

test('computeCappedPositionSize never exceeds portfolio capital and respects 1% risk & 10-kitta lots', () => {
  // Tight stop (Rs. 2 risk/share on Rs. 500 stock): 1% of 1L = Rs. 1,000 -> 500 shares = Rs. 2.5L! Must cap at 200 shares (Rs. 1L).
  const tight = computeCappedPositionSize({ portfolioNpr: 100_000, riskFraction: 0.01, entryPrice: 500, stopPrice: 498 });
  assert.equal(tight.isCappedByCapital, true);
  assert.equal(tight.shares, 200);
  assert.ok(tight.deployedNpr <= 100_000);

  // High-priced stock (Rs. 5,800 with 9% stop = Rs. 522 risk/share): 1% of 1L = Rs. 1,000 -> 1 share (NOT forced to 5 shares = Rs. 29k / 2.6% risk!)
  const expensive = computeCappedPositionSize({ portfolioNpr: 100_000, riskFraction: 0.01, entryPrice: 5800, stopPrice: 5278 });
  assert.equal(expensive.shares, 1);
  assert.ok(expensive.actualRiskPct <= 1.0);
  assert.ok(expensive.deployedNpr <= 100_000);
});

test('computeSmaSeededEma warms up from 20-day SMA and computeAdaptivePoc scales bin width with price', () => {
  const flat = Array.from({ length: 40 }, () => 500);
  assert.equal(Math.round(computeSmaSeededEma(flat, 20)), 500);

  const highPxBars = [{ highPrice: 5830, lowPrice: 5800, closePrice: 5819, totalVolume: 10000 }];
  const pocHigh = computeAdaptivePoc(highPxBars, 5819);
  assert.ok(pocHigh.binSize >= 25, `Expected ~0.5% bin size (~29) for Rs. 5819 stock, got ${pocHigh.binSize}`);

  const lowPxBars = [{ highPrice: 205, lowPrice: 198, closePrice: 200, totalVolume: 10000 }];
  const pocLow = computeAdaptivePoc(lowPxBars, 200);
  assert.equal(pocLow.binSize, 1);
});

function makeCleanFlow5(px = 410) {
  return [
    { brokerId: '58', buyVolume: 20000, sellVolume: 2000, buyAmount: 20000 * px, sellAmount: 2000 * px },
    { brokerId: '45', buyVolume: 4000, sellVolume: 3000, buyAmount: 4000 * px, sellAmount: 3000 * px },
    { brokerId: '17', buyVolume: 3000, sellVolume: 3000, buyAmount: 3000 * px, sellAmount: 3000 * px },
    { brokerId: '32', buyVolume: 1000, sellVolume: 3000, buyAmount: 1000 * px, sellAmount: 3000 * px },
    { brokerId: '38', buyVolume: 1000, sellVolume: 3000, buyAmount: 1000 * px, sellAmount: 3000 * px },
    { brokerId: '42', buyVolume: 500, sellVolume: 3000, buyAmount: 500 * px, sellAmount: 3000 * px },
    { brokerId: '49', buyVolume: 500, sellVolume: 3000, buyAmount: 500 * px, sellAmount: 3000 * px },
    { brokerId: '55', buyVolume: 500, sellVolume: 3000, buyAmount: 500 * px, sellAmount: 3000 * px },
  ];
}

test('buildStockDeepAnalysis enforces FastGate DEFENSIVE_CASH_0 standby, prev-close % change, fundamentals, stale warning, and no BE ratchet', () => {
  const hist = makeDescHist(40, { latestClose: 414, prevClose: 400, latestOpen: 412, latestDate: '2026-12-05' });
  const flow5 = makeCleanFlow5(410);
  const analysis = buildStockDeepAnalysis({
    sym: 'GBBL',
    compName: 'Garima Bikas Bank',
    sector: 'Development Banks',
    hist,
    flow5,
    flow20: flow5,
    flow5Metrics: { leadRetentionPct: 90, leadChurnPct: 10 },
    flow20Metrics: { leadRetentionPct: 85, leadChurnPct: 15 },
    vwapData: { vwap5D: 409, vwap15D: 405, vwap1M: 401 },
    fundamentals: { eps: 25.5, bookValue: 170.23, roe: 14.98, fiscalQuarter: 'Q4 2081/82' },
    lockinExpiry: '2026-12-20',
    dotAudit: {
      stance: 'STRONG_BUY',
      convictionTier: 'A+',
      dotScore: 93,
      historicalWinRatePct: 90.9,
      ssd: { ssdPct: 81.8 },
      tradePlan: { chaseCapPrice: 430.6, targetPrice: 476.1, trailArmPrice: 449.2, trailDropPct: 4.5, stopLossPrice: 376.7, maxHoldDays: 45 },
    },
    fastGate: { exposure: 0, exposurePct: 0, label: 'DEFENSIVE_CASH_0', maxDotsSlots: 0, maxSsdSlots: 0, breadthMa20Pct: 31.1, turnoverRatio10v60: 0.86, isSufficientUniverse: true },
    latestSessionDate: '2026-12-10',
    brokerNames: { '58': 'Naasa Securities' },
  });

  // Fix #6: +3.50% vs prevClose 400 (NOT +0.49% vs open 412)
  assert.equal(analysis.price.pChange, 3.5);
  // Fix #1: FastGate DEFENSIVE_CASH_0 overrides STRONG_BUY into STANDBY_CASH_GATE
  assert.equal(analysis.validated.verdictCode, 'STANDBY_CASH_GATE');
  // Fix #11: Stale data flagged (5 days behind 2026-12-10)
  assert.equal(analysis.isStaleData, true);
  // Fix #12: Fundamentals + Promoter lock-in cliff
  assert.equal(analysis.fundamentals.peRatio, 16.2);
  assert.equal(analysis.fundamentals.lockin.active, true);

  const html = formatStockDeepAnalysisTelegramHtml(analysis);
  // sendTelegramMessage auto-splits >3900 chars at blank-line section boundaries; every section must fit one chunk
  const longestSection = Math.max(...html.split('\n\n').map((s) => s.length));
  assert.ok(longestSection < 3900, `Longest section ${longestSection} chars must fit one Telegram chunk`);
  assert.ok(html.length < 8000, `Expected < 8000 chars total, got ${html.length}`);
  assert.match(html, /STANDBY \(CASH GATE 0%\)/);
  assert.match(html, /Stale Data Notice/);
  assert.match(html, /P\/E:<\/b> 16\.2x/);
  assert.match(html, /Promoter Lock-In Cliff/);
  assert.match(html, /No premature BE shakeout/);
  assert.doesNotMatch(html, /Sell 50% &amp; Move SL to BE/);
});

test('buildStockDeepAnalysis flags Dots AVOID/Trap as AVOID_DUMP_TRAP even if S_SD is 100%, and gates 20D avg illiquidity', () => {
  const histLiquid = makeDescHist(30, { avgTurn: 8_000_000, latestTurn: 8_000_000 });
  const trapAnalysis = buildStockDeepAnalysis({
    sym: 'GUFL',
    hist: histLiquid,
    flow5: [{ brokerId: '58', buyVolume: 10000, sellVolume: 1000, buyAmount: 4000000, sellAmount: 400000 }],
    dotAudit: { stance: 'AVOID', convictionTier: 'VETO', dotScore: 50, ssd: { ssdPct: 100 } },
    fastGate: { exposure: 1, exposurePct: 100, label: 'RISK_ON_100', maxDotsSlots: 5, maxSsdSlots: 10, breadthMa20Pct: 55, turnoverRatio10v60: 1.2, isSufficientUniverse: true },
  });
  assert.equal(trapAnalysis.validated.verdictCode, 'AVOID_DUMP_TRAP');

  // Fix #8: 20D avg turnover < 15L triggers AVOID_ILLIQUID even if today had a Rs. 20L one-day spike
  const histIlliquid = makeDescHist(30, { avgTurn: 900_000, latestTurn: 2_000_000 });
  const illiqAnalysis = buildStockDeepAnalysis({
    sym: 'THIN',
    hist: histIlliquid,
    flow5: [{ brokerId: '58', buyVolume: 1000, sellVolume: 0, buyAmount: 400000, sellAmount: 0 }],
    fastGate: { exposure: 1, exposurePct: 100, label: 'RISK_ON_100', maxDotsSlots: 5, maxSsdSlots: 10, breadthMa20Pct: 55, turnoverRatio10v60: 1.2, isSufficientUniverse: true },
  });
  assert.equal(illiqAnalysis.validated.verdictCode, 'AVOID_ILLIQUID');

  // #9 Clean S_SD Top-10 triggers CLEAN_SSD_20D_9 in RISK_ON_100, and STANDBY_CHOP_GATE in SELECTIVE_50
  const cleanFlow = makeCleanFlow5(400);
  const ssdBull = buildStockDeepAnalysis({
    sym: 'NIL',
    hist: histLiquid,
    flow5: cleanFlow,
    dotAudit: { stance: 'WATCH', convictionTier: 'WATCH', dotScore: 75, ssd: { ssdPct: 99.2 } },
    ssdEntry: { rank: 1, symbol: 'NIL', ssdPct: 99.2 },
    fastGate: { exposure: 1, exposurePct: 100, label: 'RISK_ON_100', maxDotsSlots: 5, maxSsdSlots: 10, breadthMa20Pct: 55, turnoverRatio10v60: 1.2, isSufficientUniverse: true },
  });
  assert.equal(ssdBull.validated.verdictCode, 'CLEAN_SSD_20D_9');
  assert.equal(ssdBull.tradePlan.planMode, 'SSD_20D');

  const ssdChop = buildStockDeepAnalysis({
    sym: 'NIL',
    hist: histLiquid,
    flow5: cleanFlow,
    dotAudit: { stance: 'WATCH', convictionTier: 'WATCH', dotScore: 75, ssd: { ssdPct: 99.2 } },
    ssdEntry: { rank: 1, symbol: 'NIL', ssdPct: 99.2 },
    fastGate: { exposure: 0.5, exposurePct: 50, label: 'SELECTIVE_50', maxDotsSlots: 3, maxSsdSlots: 0, breadthMa20Pct: 42, turnoverRatio10v60: 1.0, isSufficientUniverse: true },
  });
  assert.equal(ssdChop.validated.verdictCode, 'STANDBY_CHOP_GATE');
});

test('evaluatePromoterLockinCliff flags -30d to +45d window accurately', () => {
  assert.equal(evaluatePromoterLockinCliff('2026-12-30', '2026-12-10').active, true);
  assert.equal(evaluatePromoterLockinCliff('2027-06-01', '2026-12-10').active, false);
});

test('buildStockDeepAnalysis computes position-aware P&L, 1D flow velocity, book-close alert, 52W/RS, and fundamental risk flags', () => {
  const hist220 = Array.from({ length: 220 }, (_, i) => {
    const px = 420 - i * 0.2; // uptrend (newest first: index 0 = 420)
    const d = new Date(Date.parse('2026-12-11T00:00:00Z') - i * 86400000).toISOString().slice(0, 10);
    return {
      date: d,
      openPrice: px - 2,
      highPrice: px + 4,
      lowPrice: px - 4,
      closePrice: px,
      totalVolume: 20000,
      totalTurnover: px * 20000,
    };
  });
  const flow5 = makeCleanFlow5(420);
  // Lead 5D buyer (#58) flips net seller today in flow1
  const flow1 = [
    { brokerId: '58', buyVolume: 200, sellVolume: 3000, buyAmount: 84000, sellAmount: 1260000 },
    { brokerId: '45', buyVolume: 2500, sellVolume: 100, buyAmount: 1050000, sellAmount: 42000 },
  ];

  const a = buildStockDeepAnalysis({
    sym: 'GBBL',
    hist: hist220,
    flow1,
    flow5,
    fundamentals: { eps: -5.2, bookValue: 110, npl: 6.4, car: 9.8 },
    corporateActions: [{ bookCloseDate: '2026-12-16', bonusShare: 10, cashDividend: 5 }],
    nepseRet20Pct: -2.0,
    userBuyPrice: 390,
    dotAudit: {
      stance: 'STRONG_BUY',
      convictionTier: 'A+',
      dotScore: 95,
      ssd: { ssdPct: 90.2 },
      tradePlan: { stopLossPrice: 376.7, targetPrice: 476.1, chaseCapPrice: 430.6, trailArmPrice: 449.2, trailDropPct: 4.5, maxHoldDays: 45 },
    },
    fastGate: { exposure: 1, exposurePct: 100, label: 'RISK_ON_100', breadthMa20Pct: 55, turnoverRatio10v60: 1.2, isSufficientUniverse: true },
  });

  assert.equal(a.validated.overallCall, 'STRONG BUY');
  assert.equal(a.validated.overallTier, 'Tier 1');
  assert.ok(a.userPosition && a.userPosition.netPnlPct > 5);
  assert.equal(a.broker.flowVelocity.status, 'EARLY_EXIT_WARNING');
  assert.equal(a.bookCloseAlert.bookCloseDate, '2026-12-16');
  assert.equal(a.bookCloseAlert.daysUntil, 5);
  assert.ok(a.fundamentalRiskFlags.length >= 3);
  assert.ok(a.price.ema50 !== null && a.price.ema200 !== null);
  assert.equal(a.price.trendStructure, 'Bull Stack');
  assert.ok(a.price.rsVsNepse20Pct > 0);

  const html = formatStockDeepAnalysisTelegramHtml(a);
  assert.match(html, /OVERALL VERDICT:.*STRONG BUY/);
  assert.match(html, /YOUR POSITION \(Buy Rs\. 390\.0\)/);
  assert.match(html, /Early Exit Warning/);
  assert.match(html, /Book-Close Alert:/);
  assert.match(html, /Quality Flags:/);
  assert.match(html, /20D RS vs NEPSE:/);
});

test('evaluateFundamentalFreshness, summarizeMarketDepthObir, and summarizeCorporateNews work accurately', () => {
  const staleF = evaluateFundamentalFreshness('Q4 2081/82', '2026-12-11');
  assert.equal(staleF.isStale, true);
  assert.match(staleF.label, /old ⚠️/);

  const freshF = evaluateFundamentalFreshness('Q1 2083/84', '2026-12-11');
  assert.equal(freshF.isStale, false);

  const depth = summarizeMarketDepthObir({
    buyMarketDepthList: [
      { orderBookOrderPrice: 414, quantity: 15000 },
      { orderBookOrderPrice: 413, quantity: 10000 },
    ],
    sellMarketDepthList: [
      { orderBookOrderPrice: 415, quantity: 2000 },
      { orderBookOrderPrice: 416, quantity: 18000 },
    ],
  }, 414);
  assert.equal(depth.totalBidQty, 25000);
  assert.equal(depth.totalAskQty, 20000);
  assert.equal(depth.spread, 1);
  assert.equal(depth.obir, 0.11);

  const news = summarizeCorporateNews([
    { title: 'GBBL announces 10% Bonus Share and Book Close date', date: '2026-12-10', source: 'MeroLagani' },
    { title: 'SEBON issues new directive on margin lending', date: '2026-12-09', source: 'MeroLagani' },
  ]);
  assert.equal(news.items.length, 2);
  assert.ok(news.eventFlags.includes('BOOK CLOSE'));
  assert.ok(news.eventFlags.includes('REGULATORY'));

  assert.equal(parseMeroLaganiFiscalQuarter('14.50 (FY:083-084, Q:1)'), 'Q1 2083/84');
  assert.equal(parseMeroLaganiFiscalQuarter('10.00 (FY:082-083)'), 'FY 2082/83');

  // Stale Q4 2081/82 NPL/CAR must NOT leak into live Q1 2083/84 fundamentals
  const mergedFund = mergeFundamentalsWithLive(
    { eps: 25.5, bookValue: 170.2, npl: 6.1, car: 9.5, fiscalQuarter: 'Q4 2081/82' },
    { eps: 14.5, pe: 28.55, bookValue: 155.68, roe: null, fiscalQuarter: 'Q1 2083/84', bonus: 10, bonusFy: 'FY 2082/83', dividend: 10, cashFy: 'FY 2082/83' }
  );
  assert.equal(mergedFund.eps, 14.5);
  assert.equal(mergedFund.fiscalQuarter, 'Q1 2083/84');
  assert.equal(mergedFund.npl, null);
  assert.equal(mergedFund.car, null);
  assert.equal(mergedFund.bonus, 10);
  assert.ok(mergedFund.roe > 9 && mergedFund.roe < 10);

  // Separate fiscal years (MANDU: 12% Cash FY 2082/83 + 10% Bonus FY 2081/82) must NOT combine under FY 2082/83
  const manduDiv = resolveLatestDividendSummary({
    dividend: 12,
    cashFy: 'FY 2082/83',
    bonus: 10,
    bonusFy: 'FY 2081/82',
  });
  assert.equal(manduDiv.fy, 'FY 2082/83');
  assert.equal(manduDiv.cash, 12);
  assert.equal(manduDiv.bonus, 0);

  const gbblDiv = resolveLatestDividendSummary({
    dividend: 10,
    cashFy: 'FY 2082/83',
    bonus: 10,
    bonusFy: 'FY 2082/83',
  });
  assert.equal(gbblDiv.fy, 'FY 2082/83');
  assert.equal(gbblDiv.cash, 10);
  assert.equal(gbblDiv.bonus, 10);

  // RSI(14) Wilder accuracy
  const upCloses = Array.from({ length: 30 }, (_, i) => 100 + i * 2);
  const downCloses = Array.from({ length: 30 }, (_, i) => 200 - i * 2);
  assert.ok(computeRsi(upCloses, 14) > 95);
  assert.ok(computeRsi(downCloses, 14) < 5);

  // Stale news (>30d older than refDate) filtered out
  const filteredNews = summarizeCorporateNews([
    { title: 'Old notice from months ago about AGM', date: '2026-09-01', source: 'MeroLagani' },
    { title: 'GBBL announces recent Q1 earnings growth', date: '2026-12-08', source: 'MeroLagani' },
  ], { refDate: '2026-12-11', maxAgeDays: 30 });
  assert.equal(filteredNews.items.length, 1);
  assert.match(filteredNews.items[0].title, /Q1 earnings/);

  // Past promoter unlock (>30d ago) prints "Unlocked (since ...)" rather than "Safe (unlock ...)"
  const unlockedHtml = formatStockDeepAnalysisTelegramHtml(buildStockDeepAnalysis({
    sym: 'MEN',
    hist: makeDescHist(30, { latestDate: '2026-12-11' }),
    flow5: makeCleanFlow5(414),
    lockinExpiry: '2026-10-01',
    fastGate: { exposure: 1, exposurePct: 100, label: 'RISK_ON_100', breadthMa20Pct: 55, turnoverRatio10v60: 1.2, isSufficientUniverse: true },
  }));
  assert.match(unlockedHtml, /Unlocked \(since 2026-10-01\)/);
  assert.match(unlockedHtml, /RSI\(14\):/);
});
