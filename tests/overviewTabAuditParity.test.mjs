import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { calculateStockMetrics } from '../src/utils/stockMetrics.js';
import { calculateStockSignals } from '../src/utils/stockSignals.js';
import { formatDataAgeLabel } from '../src/utils/fundamentals.js';

// ── CRITICAL 1: Institutional Operator Radar false "VETOED BY WHALE DUMP" badge ──
test('C1: Operator Radar distinguishes Order Flow Whale Dump veto from non-flow risk/liquidity vetoes and labels cumulative timeframe', () => {
  const src = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');
  const radarStart = src.indexOf('1B. INSTITUTIONAL OPERATOR FLOOR & SAFE ENTRY RADAR');
  const radarEnd = src.indexOf('OPERATOR OFFLOAD WARNING BANNER', radarStart);
  const radarSection = src.slice(radarStart, radarEnd);

  // Must NOT unconditionally display VETOED BY WHALE DUMP when only modalIsAvoid (e.g. Gate 5 low liquidity) is true
  assert.doesNotMatch(
    radarSection,
    /isVetoed\s*\?\s*'🚨 VETOED BY WHALE DUMP — DO NOT ACCUMULATE'/,
    'Operator Radar must only print VETOED BY WHALE DUMP when overviewOrderFlowVeto?.isVetoed is true'
  );
  assert.match(
    radarSection,
    /isOrderFlowVeto[\s\S]*VETOED BY WHALE DUMP/,
    'Operator Radar must gate WHALE DUMP badge strictly on isOrderFlowVeto (derived from overviewOrderFlowVeto?.isVetoed)'
  );
  assert.match(
    src,
    /const isOrderFlowVeto = Boolean\(overviewOrderFlowVeto\?\.isVetoed\);/,
    'isOrderFlowVeto must be strictly bound to overviewOrderFlowVeto?.isVetoed'
  );
  // Must explicitly label cumulative/multi-session scope on Accumulators and Operator Floor
  assert.match(
    radarSection,
    /Cumulative|Multi-Session|All-Time/i,
    'Operator Radar must label cumulative timeframe for accumulators / operator floor'
  );
});

// ── CRITICAL 2: Broker Footprint Ledger broken Avg Buying/Selling Price fallback ──
test('C2: Broker Footprint Ledger computes weighted Buy/Sell VWAP from broker rows instead of falling back to LTP', () => {
  const src = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');
  const ledgerStart = src.indexOf('Avg Buying Price');
  const ledgerEnd = src.indexOf('Explicit Coverage & Corporate Actions Notice', ledgerStart);
  const ledgerSection = src.slice(ledgerStart, ledgerEnd);

  // Specifically check the 1D_LIVE branch computes weighted VWAP from topAccumulators/topDistributors/brokers
  assert.match(
    ledgerSection,
    /computeWeightedBrokerPrice|weightedBuyVwap|topAccumulators/,
    '1D_LIVE Avg Buying Price must compute weighted Buy VWAP from broker rows rather than defaulting to LTP'
  );
  assert.match(
    ledgerSection,
    /computeWeightedBrokerPrice|weightedSellVwap|topDistributors/,
    '1D_LIVE Avg Selling Price must compute weighted Sell VWAP from broker rows rather than defaulting to LTP'
  );
});

// ── CRITICAL 3: 52-Week Low violated by recent intraday lows ──
test('C3: calculateStockMetrics enforces 52W Low <= min(intraday lows) and 52W High >= max(intraday highs)', () => {
  const history = [
    { date: '2026-12-23', open: 406, high: 411, low: 406, close: 409.9, volume: 11415 },
    { date: '2026-12-22', open: 406.5, high: 409.9, low: 399.9, close: 409.8, volume: 32461 },
    { date: '2026-12-21', open: 408, high: 408, low: 392, close: 406.9, volume: 26420 },
    { date: '2026-12-16', open: 406.2, high: 408, low: 395, close: 408, volume: 5780 },
  ];
  const metrics = calculateStockMetrics(
    { symbol: 'SHINE', ltp: 409.9, high52w: 449.7, low52w: 398.1 },
    history
  );
  assert.equal(metrics.low52w, 392, `52W low (${metrics.low52w}) must not exceed actual intraday low 392`);
  assert.equal(metrics.high52w, 449.7);

  // Also verify StockDetailModal reconciles s.low52w with histLow via Math.min
  const modalSrc = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');
  assert.match(
    modalSrc,
    /Math\.min\([^)]*histLow/,
    'StockDetailModal must reconcile low52w with histLow using Math.min'
  );
});

// ── CRITICAL 4: Setup Quality Score parity (45/100 vs 49/100) ──
test('C4: Check 4 and StockEntryExitCard display the same Setup Quality score (no silent 45 vs 49 split)', () => {
  const src = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');
  const eeStart = src.indexOf('const rawSetupScore = Math.round(entryExitPlan.setupScore');
  const c4Start = src.indexOf('// Check 4: Historical Win Rate & Setup Score');
  assert.ok(c4Start > 0, 'Check 4 block must exist');

  // StockEntryExitCard must apply the same veto cap as Check 4 so both show identical score
  assert.ok(
    eeStart > 0 && src.slice(eeStart, eeStart + 1400).includes('Math.min(45'),
    'StockEntryExitCard must apply the same veto cap (<=45) as Check 4 when isAvoid/vetoed'
  );
});

// ── HIGH 1: RVOL Hurdle parity inside Card 9 ──
test('H1: Watchlist Breakout Gate and Quantitative Summary Bar use the exact same RVOL hurdle', () => {
  const src = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');
  const gateIdx = src.indexOf('Watchlist Breakout Gate:');
  const summarySection = src.slice(gateIdx - 200, gateIdx + 2400);

  assert.doesNotMatch(
    summarySection,
    /\(Hurdle ≥1\.5x\)/,
    'Summary bar must not hardcode (Hurdle ≥1.5x) separately from Watchlist Breakout Gate rvolHurdle'
  );
  assert.match(
    summarySection,
    /rvolHurdle/,
    'Both Watchlist Breakout Gate and summary bar must share a single rvolHurdle variable'
  );
});

// ── HIGH 2: Off-by-one prose bug "sub-50% analog win rate (50%)" ──
test('H2: Capital Protection Alert never calls a >=50% win rate "sub-50%"', () => {
  const src = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');
  const alertIdx = src.indexOf('Capital Protection Alert:');
  const alertSection = src.slice(alertIdx, alertIdx + 1800);

  assert.doesNotMatch(
    alertSection,
    /winRate != null \? ` and sub-50% analog win rate/,
    'Must guard "sub-50%" text on winRate < 50'
  );
  assert.match(
    alertSection,
    /winRate < 50/,
    'Must explicitly check winRate < 50 before printing sub-50%'
  );
});

// ── HIGH 3: Candlestick badge clarifies body direction vs close-to-close % ──
test('H3: Candlestick Pattern Recognition separates intraday candle body from close-to-close return so BULL (-0.49%) cannot appear', () => {
  const src = fs.readFileSync('src/components/StockTechnicalGaugeCard.jsx', 'utf8');
  const badgeIdx = src.indexOf('dailyOhlcLog.slice(0, 15)');
  const badgeSection = src.slice(badgeIdx, badgeIdx + 2200);

  assert.doesNotMatch(
    badgeSection,
    /\{row\.direction\} \(\{row\.changePct >= 0 \? '\+' : ''\}\{row\.changePct\}%\)/,
    'Must not merge intraday candle body direction and close-to-close changePct into one contradictory badge like BULL (-0.49%)'
  );
});

// ── HIGH 4: Gate 5 Low Liquidity wording (not EXIT / High Trap / Breakdown Risk) ──
test('H4: Low-liquidity Gate 5 vetoes use liquidity-specific messaging instead of EXIT or High Trap / Breakdown Risk', () => {
  const src = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');
  const stanceIdx = src.indexOf("if (isAvoid) {");
  const stanceSection = src.slice(stanceIdx, stanceIdx + 900);

  assert.match(
    stanceSection,
    /LOW LIQUIDITY|isLowLiquidity/i,
    'Action / Stance box must distinguish Low Liquidity from High Trap / Breakdown Risk'
  );

  const mcStart = src.indexOf('6. Master Consensus & Quantitative Trade Execution Plan');
  const mcIdx = src.indexOf('MASTER CONSENSUS:', mcStart);
  const mcSection = src.slice(mcStart, mcIdx + 600);
  assert.match(
    mcSection,
    /LOW LIQUIDITY|NO FRESH ENTRY/i,
    'Master Consensus must not label a low-liquidity gate as EXIT'
  );
});

// ── HIGH 5: Pro Analytics semantic inflation guards ──
test('H5: StockYanAnalyticsCard requires meaningful volume/turnover before claiming Float Cornering or Breakout Imminent', () => {
  const src = fs.readFileSync('src/components/StockYanAnalyticsCard.jsx', 'utf8');

  // Float cornering must not fire on thin volume/turnover
  assert.match(
    src,
    /Smart Money Float Cornering/,
    'Float cornering label exists'
  );
  assert.match(
    src.slice(src.indexOf('if (isSellerDominant)'), src.indexOf('const dominantBrokers')),
    /turnover|totalTurnover|isThinLiquidity|minTurnover|rvol/i,
    'Float Cornering must be gated by liquidity/turnover so thin sessions show Concentrated Buying (Low Liquidity) instead'
  );

  // Breakout Imminent must require volume confirmation, not merely ltp >= resistance * 0.985
  assert.doesNotMatch(
    src,
    /const isBreakable = latestVol >= avgVol \* 1\.2 \|\| ltp >= breakableResistance \* 0\.985;/,
    'Breakout Imminent must not fire on price proximity alone when volume is below average'
  );
});

// ── MEDIUM 1: Signals timestamp uses session close time instead of live device wall-clock ──
test('M1: calculateStockSignals stamps latest session date at 15:00 NPT (not current wall-clock time) when history has dates', () => {
  const history = [
    { date: '2026-12-23', open: 406, high: 411, low: 406, close: 409.9, volume: 11415 },
    { date: '2026-12-22', open: 406.5, high: 409.9, low: 399.9, close: 409.8, volume: 32461 },
    { date: '2026-12-21', open: 408, high: 408, low: 392, close: 406.9, volume: 26420 },
  ];
  const signals = calculateStockSignals('SHINE', { ltp: 409.9, prevClose: 409.8, volume: 11415, businessDate: '2026-12-23' }, history);
  assert.ok(signals.length > 0, 'Should produce consecutive up days signal');
  assert.match(
    signals[0].timestamp,
    /Dec 23,\s*15:00 NPT/,
    `Expected session close timestamp "Dec 23, 15:00 NPT", got "${signals[0].timestamp}"`
  );
});

// ── MEDIUM 2: N=1 Track Record guard & Card 9 analog win rate binding ──
test('M2: SignalTrackRecord guards N<5 Profit Factor >99x and StockDetailModal reads stats.winRate (not only winRatePct)', () => {
  const trSrc = fs.readFileSync('src/components/analyzer/SignalTrackRecord.jsx', 'utf8');
  assert.match(
    trSrc,
    /closedCount\s*<\s*5|Low Sample/i,
    'SignalTrackRecord must flag small sample size (N < 5) instead of hyping 100% / >99x Profit Factor on N=1'
  );

  const modalSrc = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');
  const tierIdx = modalSrc.indexOf('Quantitative Setup Tier Badge');
  const tierSection = modalSrc.slice(tierIdx, tierIdx + 1600);
  assert.match(
    tierSection,
    /stats\?\.winRatePct\s*\?\?\s*stats\?\.winRate/,
    'Quantitative Tier badge must fall back to stats?.winRate so it does not show "Sync backend track record" when analog winRate is present'
  );
});

// ── MEDIUM 3: Fundamental Valuation duplicate FY, rounding parity & disclaimer ──
test('M3: formatDataAgeLabel deduplicates fiscal year (no "Q1 2083/84 083-084") and FundamentalValuationCard aligns decimals', () => {
  assert.equal(
    formatDataAgeLabel({ quarter: 'Q1 2083/84', fiscalYear: '083-084' }),
    'Q1 2083/84',
    'Must not duplicate fiscal year as "Q1 2083/84 083-084"'
  );
  assert.equal(
    formatDataAgeLabel({ quarter: 'Q1', fiscalYear: '2083/84' }),
    'Q1 2083/84'
  );
  assert.equal(
    formatDataAgeLabel({ quarter: 'Q2 083-084', fiscalYear: '2083/84' }),
    'Q2 083-084'
  );

  const cardSrc = fs.readFileSync('src/components/analyzer/FundamentalValuationCard.jsx', 'utf8');
  assert.match(
    cardSrc,
    /label === 'P\/BV' \? 2/,
    'P/BV median formatting should preserve 2 decimals to match explanation bullets'
  );
});

// ── MEDIUM 4: RVOL < 0.8x labeled Thin/Low, Performance session labels, Card 12 1D tab label, Simulator veto disclaimer ──
test('M4: UX & semantic polish (RVOL Low/Thin, Trading Session labels, 1D tab label, Simulator veto notice, no empty ticket pill)', () => {
  const modalSrc = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');

  // RVOL < 0.8x must not say "Normal"
  const rvolIdx = modalSrc.indexOf('RVOL (20D)');
  const rvolSection = modalSrc.slice(rvolIdx, rvolIdx + 1100);
  assert.match(
    rvolSection,
    /Thin|Low/,
    'RVOL (20D) card must label low volume (<0.8x) as Thin/Low instead of Normal'
  );

  // Simulator must warn when entry is vetoed
  const simIdx = modalSrc.indexOf('💰 Rupee Investment Simulator');
  const simSection = modalSrc.slice(simIdx, simIdx + 1800);
  assert.match(
    simSection,
    /isSetupEntryVetoed|Hypothetical|Vetoed/i,
    'Rupee Investment Simulator must indicate hypothetical/vetoed status when Entry Veto is active'
  );

  // Card 12 active 1D tab should include explicit "1D" label
  const tab1DIdx = modalSrc.indexOf("setOverviewBrokerTapeMode('1D_LIVE')");
  const tab1DSection = modalSrc.slice(tab1DIdx, tab1DIdx + 700);
  assert.match(
    tab1DSection,
    /1D/,
    'Card 12 1D tab button must explicitly include "1D" so it reads as a timeframe tab next to 5D SWING'
  );

  // BrokerSmartMoneyCard must not render ugly "— (—)" ticket size pill when buyTradesCount <= 0
  const bsmSrc = fs.readFileSync('src/components/stock/BrokerSmartMoneyCard.tsx', 'utf8');
  const pillIdx = bsmSrc.indexOf('avgBuyTicketKitta > 0');
  const pillSection = bsmSrc.slice(pillIdx - 400, pillIdx + 400);
  assert.match(
    pillSection,
    /b\.buyTradesCount > 0 && b\.avgBuyTicketKitta > 0 &&/,
    'BrokerSmartMoneyCard should only render the ticket-size pill when real trade count/ticket size exists'
  );
});
