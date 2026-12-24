import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('BUG-BF1: Wash Trading Warning must NEVER trigger on washTradingRisk === "LOW" or low concentration', async () => {
  const modalSrc = readSrc('src/components/StockDetailModal.jsx');
  const cardSrc = readSrc('src/components/analyzer/BrokerFootprintCard.jsx');
  const engine = await import('../src/utils/sharedBrokerAggregationEngine.js');

  assert.equal(typeof engine.isWashTradingAlertActive, 'function', 'sharedBrokerAggregationEngine must export isWashTradingAlertActive');
  assert.equal(engine.isWashTradingAlertActive('LOW'), false, '"LOW" must NOT activate wash trading warning');
  assert.equal(engine.isWashTradingAlertActive('NONE'), false, '"NONE" must NOT activate wash trading warning');
  assert.equal(engine.isWashTradingAlertActive(false), false, 'false must NOT activate wash trading warning');
  assert.equal(engine.isWashTradingAlertActive('MODERATE_CHURN'), true, '"MODERATE_CHURN" must activate warning');
  assert.equal(engine.isWashTradingAlertActive(true), true, 'boolean true must activate warning');

  assert.ok(!/washTradingRisk:[\s\S]{0,120}\?\s*'MODERATE_CHURN'\s*:\s*'LOW'/.test(modalSrc), 'StockDetailModal must not emit truthy string "LOW" for washTradingRisk');
  assert.ok(/isWashTradingAlertActive\(washTradingRisk\)/.test(cardSrc), 'BrokerFootprintCard must guard banner with isWashTradingAlertActive(washTradingRisk)');
});

test('BUG-BF2: Multi-Session Footprint reads coverage.sessionCount (e.g., 1137) instead of falling back to 39/42', async () => {
  const modalSrc = readSrc('src/components/StockDetailModal.jsx');
  const cardSrc = readSrc('src/components/analyzer/BrokerFootprintCard.jsx');
  const engine = await import('../src/utils/sharedBrokerAggregationEngine.js');

  assert.equal(typeof engine.resolveCumulativeSessionCount, 'function', 'sharedBrokerAggregationEngine must export resolveCumulativeSessionCount');
  assert.equal(engine.resolveCumulativeSessionCount({ coverage: { sessionCount: 1137 } }), 1137);
  assert.equal(engine.resolveCumulativeSessionCount({ coverage: { tradingDays: 680 } }), 680);
  assert.equal(engine.resolveCumulativeSessionCount({ sessionsCount: 120 }), 120);
  assert.equal(engine.resolveCumulativeSessionCount({}), 0);

  assert.ok(!/totalSessions:\s*cum\.sessionsCount\s*\|\|\s*39/.test(modalSrc), 'StockDetailModal must not fall back to hardcoded 39 sessions');
  assert.ok(!/tradingDays:\s*Number\(cumData\.sessionsCount\s*\|\|\s*42\)/.test(modalSrc), 'StockDetailModal must not fall back to hardcoded 42 sessions');
  assert.ok(/Unadjusted for (bonus|corporate)/i.test(cardSrc), 'BrokerFootprintCard must show unadjusted corporate-action disclosure when coverage metadata is present');
});

test('BUG-BF3: Net Accumulators Avg Buy vs Net Distributors Avg Sell are distinct from Market VWAP', async () => {
  const engine = await import('../src/utils/sharedBrokerAggregationEngine.js');
  assert.equal(typeof engine.computeBrokerSideVwaps, 'function', 'sharedBrokerAggregationEngine must export computeBrokerSideVwaps');

  const sampleBrokers = [
    { id: '14', buyQty: 5000, buyAmt: 5000 * 409.75, sellQty: 0, sellAmt: 0, signedHoldQty: 5000 },
    { id: '38', buyQty: 1000, buyAmt: 1000 * 410.0, sellQty: 0, sellAmt: 0, signedHoldQty: 1000 },
    { id: '53', buyQty: 0, buyAmt: 0, sellQty: 1000, sellAmt: 1000 * 409.5, signedHoldQty: -1000 },
    { id: '67', buyQty: 0, buyAmt: 0, sellQty: 1000, sellAmt: 1000 * 406.0, signedHoldQty: -1000 },
    { id: '17', buyQty: 0, buyAmt: 0, sellQty: 4000, sellAmt: 4000 * 409.5625, signedHoldQty: -4000 },
  ];

  const vwaps = engine.computeBrokerSideVwaps(sampleBrokers);
  assert.ok(Math.abs(vwaps.netAccumulatorsVwap - 409.79) < 0.05, `Expected netAccumulatorsVwap ~409.79, got ${vwaps.netAccumulatorsVwap}`);
  assert.ok(Math.abs(vwaps.netDistributorsVwap - 408.96) < 0.05, `Expected netDistributorsVwap ~408.96, got ${vwaps.netDistributorsVwap}`);
  assert.notEqual(vwaps.netAccumulatorsVwap, vwaps.netDistributorsVwap, 'Net Accumulators VWAP must differ from Net Distributors VWAP');

  const tabSrc = readSrc('src/components/StockBrokerAnalysisTab.jsx');
  assert.ok(/computeBrokerSideVwaps/.test(tabSrc), 'StockBrokerAnalysisTab must use computeBrokerSideVwaps');
});

test('BUG-BF4 & BUG-BF16: Zero Sum Floorsheet never truncates top sellers, includes Zero-Sum footer, and avoids mobile clipping', async () => {
  const engine = await import('../src/utils/sharedBrokerAggregationEngine.js');
  assert.equal(typeof engine.buildZeroSumRows, 'function', 'sharedBrokerAggregationEngine must export buildZeroSumRows');

  // Construct 36 balanced brokers (18 buyers, 18 sellers) sorted descending by signedHoldQty
  const brokers = [];
  for (let i = 1; i <= 18; i++) {
    const qty = (19 - i) * 100;
    brokers.push({ id: String(i), buyQty: qty, buyAmt: qty * 400, sellQty: 0, sellAmt: 0, netAmt: qty * 400, signedHoldQty: qty, matchedQty: 0 });
  }
  for (let i = 19; i <= 36; i++) {
    const qty = (i - 18) * 100;
    brokers.push({ id: String(i), buyQty: 0, buyAmt: 0, sellQty: qty, sellAmt: qty * 400, netAmt: -qty * 400, signedHoldQty: -qty, matchedQty: 0 });
  }
  brokers.sort((a, b) => b.signedHoldQty - a.signedHoldQty);

  const preview = engine.buildZeroSumRows(brokers, false);
  const full = engine.buildZeroSumRows(brokers, true);

  // Biggest seller (#36, -1800) MUST be present even when collapsed!
  assert.ok(preview.rows.some(r => r.id === '36'), 'Collapsed Zero Sum table must include the largest net seller (#36)');
  assert.ok(preview.rows.some(r => r.id === '1'), 'Collapsed Zero Sum table must include the largest net buyer (#1)');
  assert.equal(full.rows.length, 36, 'Expanded Zero Sum table must include all 36 active brokers');
  assert.equal(full.totals.netQty, 0, 'Full Zero Sum totals must conserve netQty === 0');
  assert.equal(full.totals.buyQty, full.totals.sellQty, 'Full Zero Sum totals must satisfy sum(buyQty) === sum(sellQty)');

  const tabSrc = readSrc('src/components/StockBrokerAnalysisTab.jsx');
  assert.ok(!/\(brokerRecords \|\| \[\]\)\.slice\(0, 30\)/.test(tabSrc), 'Zero Sum table must not blindly .slice(0, 30) and chop off top sellers');
  assert.ok(/buildZeroSumRows/.test(tabSrc), 'StockBrokerAnalysisTab must use buildZeroSumRows');
  assert.ok(/Zero-Sum Proof|TOTAL \(All/.test(tabSrc), 'Zero Sum table must render a zero-sum totals footer');
  assert.ok(/NET BUY['"]\s*:\s*['"]NET SELL/.test(tabSrc), 'Zero Sum status badge should use compact NET BUY / NET SELL pills so mobile viewports do not clip');
});

test('BUG-BF5 & BUG-BF15: Card View aligns Session Net Value vs All-Time Val and labels download button clearly as CSV', () => {
  const tabSrc = readSrc('src/components/StockBrokerAnalysisTab.jsx');
  assert.ok(/Session Net Value/.test(tabSrc), 'Broker card Cell 2 must explicitly say Session Net Value instead of ambiguous Hold Amount next to All-Time kitta');
  assert.ok(/All-Time Val:/.test(tabSrc), 'Broker card Cell 1 must show All-Time Val alongside Total Held Till Today');
  assert.ok(!/<span>#\{b\.id\} Trades<\/span>/.test(tabSrc), 'Download button must not say "#14 Trades" (ambiguous with trade count)');
  assert.ok(/#\{b\.id\} CSV/.test(tabSrc), 'Download button should clearly say "#{b.id} CSV"');
});

test('BUG-BF6: TOP BUYERS / TOP SELLERS respect Net Inflow & Net Shares pills and TOP HOLDINGS respects 5D-1Y timeframes', () => {
  const tabSrc = readSrc('src/components/StockBrokerAnalysisTab.jsx');
  // In chartTab === 'sellers', netFlow must sort by negative netAmt, not gross sellAmt
  assert.ok(/chartTab === 'sellers'[\s\S]{0,400}rankingMetric === 'netFlow'[\s\S]{0,200}netAmt[\s\S]{0,30}<\s*0/.test(tabSrc), 'TOP SELLERS with netFlow must plot true net outflow (netAmt < 0), not gross sellAmt');
  assert.ok(/chartTab === 'buyers'[\s\S]{0,400}rankingMetric === 'netFlow'[\s\S]{0,200}netAmt[\s\S]{0,30}>\s*0/.test(tabSrc), 'TOP BUYERS with netFlow must plot true net inflow (netAmt > 0), not gross buyAmt');
  // In chartTab === 'holdings', only All-Time uses cumHoldAmt/cumHoldQty; 5D/30D/90D must use window netAmt/signedHoldQty
  assert.ok(/const isAllTimeChart\s*=/.test(tabSrc), 'TOP HOLDINGS chart must distinguish All-Time from multi-day (5D-1Y) windows');
  // Subtitle must not say "institutional accumulation" when chartTab === 'sellers'
  assert.ok(/chartTab === 'sellers'[\s\S]{0,120}(outflow|distribution)/i.test(tabSrc), 'TOP SELLERS subtitle must reference net outflow / distribution rather than accumulation');
});

test('BUG-BF7 & BUG-BF13: Canonical Top-5 Net Flow parity across microstructureEngine, Date-Wise table, and Institutional Net Broker Flow', async () => {
  const engine = await import('../src/utils/sharedBrokerAggregationEngine.js');
  const { calculateMultiDayDiagnostics } = await import('../src/utils/microstructureEngine.js');

  assert.equal(typeof engine.computeCanonicalDailyInstNetFlow, 'function', 'sharedBrokerAggregationEngine must export computeCanonicalDailyInstNetFlow');

  // Case where Top1Buyer - Top1Seller is NEGATIVE (-1000) while Top5 Buyers + Top5 Sellers is POSITIVE (+500)
  const dayBrokers = [
    { brokerId: '14', buyQty: 1500, sellQty: 0, netQty: 1500, buyAmt: 600000, sellAmt: 0 },
    { brokerId: '38', buyQty: 1000, sellQty: 0, netQty: 1000, buyAmt: 400000, sellAmt: 0 },
    { brokerId: '42', buyQty: 1000, sellQty: 0, netQty: 1000, buyAmt: 400000, sellAmt: 0 },
    { brokerId: '53', buyQty: 0, sellQty: 2500, netQty: -2500, buyAmt: 0, sellAmt: 1000000 },
    { brokerId: '67', buyQty: 0, sellQty: 500, netQty: -500, buyAmt: 0, sellAmt: 200000 },
  ];
  const canonical = engine.computeCanonicalDailyInstNetFlow(dayBrokers);
  // Top5 net buyers = 1500+1000+1000 = +3500; Top5 net sellers = -2500 + -500 = -3000; Net = +500
  assert.equal(canonical, 500, `Expected canonical Top-5 net spread = +500, got ${canonical}`);

  const micro = calculateMultiDayDiagnostics([{
    date: '2026-12-21',
    totalVolume: 3500,
    totalTurnover: 1400000,
    closePrice: 400,
    brokers: dayBrokers,
  }], 1, 'SHINE');
  assert.equal(micro.dailyFlow[0].netFlow, 500, 'microstructureEngine dailyFlow.netFlow must match canonical Top-5 institutional net flow (+500, not Top1-Top1 = -1000)');

  const tabSrc = readSrc('src/components/StockBrokerAnalysisTab.jsx');
  assert.ok(/dist\.netQty != null && dist\.netQty < 0/.test(tabSrc), 'Date-Wise TOP DISTRIBUTOR must prefer net distribution (netQty) over gross sellQty');
});

test('BUG-BF8: 1D mode banner title must not falsely say "Total Holding Till Today: Multi-Year Accumulator Pool"', () => {
  const tabSrc = readSrc('src/components/StockBrokerAnalysisTab.jsx');
  assert.ok(/Latest Session Accumulators/.test(tabSrc), '1D session mode banner title must clearly indicate Latest Session Accumulators');
});

test('BUG-BF9: Session Flow table TOTAL footer distinguishes Absorbed float from Algebraic Net: 0', () => {
  const tabSrc = readSrc('src/components/StockBrokerAnalysisTab.jsx');
  assert.ok(/Net:\s*0/.test(tabSrc), 'Session Flow footer must explicitly indicate algebraic Net: 0 alongside gross absorbed float');
});

test('BUG-BF10: TOTAL HELD TILL TODAY ingests allDistributors and shows signed negative all-time holdings instead of "—"', () => {
  const tabSrc = readSrc('src/components/StockBrokerAnalysisTab.jsx');
  assert.ok(/allDistributors/.test(tabSrc), 'StockBrokerAnalysisTab must ingest allDistributors into cumulativeHoldingMap');
  assert.ok(/cumNetQty/.test(tabSrc), 'StockBrokerAnalysisTab must track signed cumNetQty so multi-year distributors render negative instead of "—"');
});

test('BUG-BF11: Broker Flow tab StockYanAnalyticsCard receives adjustedPriceHistory', () => {
  const modalSrc = readSrc('src/components/StockDetailModal.jsx');
  const idx = modalSrc.indexOf("TAB 4: BROKER ANALYSIS");
  assert.ok(idx > 0, 'Must locate TAB 4: BROKER ANALYSIS section');
  const slice = modalSrc.slice(idx, idx + 1800);
  assert.ok(/<StockYanAnalyticsCard[\s\S]{0,250}adjustedPriceHistory/.test(slice), 'Broker Flow tab StockYanAnalyticsCard must receive adjustedPriceHistory');
});

test('BUG-BF12: Acc. & Dist. removes hardcoded "42 Sessions" / "Since 2026-08-27" fallback and gates thin 1D turnover', () => {
  const tabSrc = readSrc('src/components/StockBrokerAnalysisTab.jsx');
  assert.ok(!/'42 Sessions'/.test(tabSrc), 'Acc. & Dist. must not hardcode "42 Sessions" fallback');
  assert.ok(!/Since 2026-08-27/.test(tabSrc), 'Acc. & Dist. must not hardcode "Since 2026-08-27" fallback');
  assert.ok(/Thin Vol/.test(tabSrc), 'Acc. & Dist. must downgrade thin 1D turnover (< Rs. 60L) signals with Thin Vol caveat');
});

test('BUG-BF14: Duplicate secondary timeframe bar removed from Brokers Analysis', () => {
  const tabSrc = readSrc('src/components/StockBrokerAnalysisTab.jsx');
  const matches = tabSrc.match(/label:\s*'1M \(30D\)'/g) || [];
  assert.equal(matches.length, 0, 'Duplicate secondary timeframe bar ("1M (30D)") should be removed so only the unified top filter bar renders');
});
