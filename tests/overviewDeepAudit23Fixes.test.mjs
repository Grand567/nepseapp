import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  calculateTechnicalSpeedometer,
  detectCandlestickPatternsFromHistory,
} from '../src/utils/candlestickPatterns.js';
import { calculateMACD, calculateEMA } from '../src/utils/indicators.js';
import * as stockMetricsMod from '../src/utils/stockMetrics.js';
import { calculateFundamentalSummary } from '../src/utils/fundamentals.js';
import { computeLiveSectorMedians } from '../src/utils/liveSectorMedians.js';
import { calculateStockSignals } from '../src/utils/stockSignals.js';
import { evaluateDayTPlus1VwapFill } from '../src/utils/calculations.js';
import { generateEntryExitPlan, calculateT2LockupRisk } from '../src/utils/setupAnalyzer.js';
import * as brokerAggMod from '../src/utils/sharedBrokerAggregationEngine.js';

const { calculateStockMetrics } = stockMetricsMod;

// Helper to build synthetic chronological OHLCV daily candles (Mon-Fri)
function buildDailySeries(count, startDateIso, priceFn, volFn = () => 50000) {
  const out = [];
  const dt = new Date(`${startDateIso}T12:00:00Z`);
  let i = 0;
  while (out.length < count) {
    const dow = dt.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const p = priceFn(i);
      const close = typeof p === 'number' ? p : p.close;
      const open = typeof p === 'number' ? close : (p.open ?? close);
      const high = typeof p === 'number' ? +(close * 1.01).toFixed(2) : (p.high ?? Math.max(open, close));
      const low = typeof p === 'number' ? +(close * 0.99).toFixed(2) : (p.low ?? Math.min(open, close));
      const volume = volFn(i);
      out.push({
        date: dt.toISOString().slice(0, 10),
        open,
        high,
        low,
        close,
        volume,
        turnover: +(close * volume).toFixed(2),
      });
      i++;
    }
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  return out;
}

// ── BUG-01: Impossible 1.5R T1 vs Net R:R >= 3.0:1 Self-Blocking Gate ──
test('BUG-01: Coiling high-liquidity breakout stock is NOT permanently blocked by impossible 3.0:1 Net R:R gate on 1.5R T1', () => {
  // Build 120 sessions of healthy uptrend coiling just 2% below 20D high with >Rs. 2 Cr daily turnover
  const candles = buildDailySeries(
    120,
    '2026-06-01',
    (i) => {
      if (i < 100) return +(320 + i * 1.0).toFixed(1); // 320 -> 419
      // Last 20 sessions coiling between 412 and 424, ending at 420 (within 1% of 20D high 424)
      const coil = [416, 418, 421, 424, 420, 417, 415, 418, 420, 419, 416, 418, 421, 422, 419, 417, 418, 420, 421, 421.5];
      const c = coil[i - 100];
      return { open: c - 1, high: c + 2, low: c - 2, close: c };
    },
    (i) => (i === 119 ? 85000 : 50000) // Rs. 2.1 Cr+ daily turnover, 1.7x RVOL on final bar
  );
  const stock = {
    symbol: 'NABIL',
    sector: 'Commercial Banks',
    ltp: 421.5,
    prevClose: 421.0,
    open: 420.5,
    high: 423.5,
    low: 419.5,
    volume: 85000,
    turnover: 35827500, // Rs. 3.58 Cr
    eps: 35,
    pe: 12.0,
    pbv: 1.4,
    bookValue: 300,
  };
  const plan = generateEntryExitPlan(stock, candles, []);
  assert.ok(plan && plan.supported !== false, 'Plan should be generated');
  assert.equal(
    plan.riskGate?.isUnfavorableRRR,
    false,
    `Coiling 1.5R breakout (netRRR1=${plan.levels?.netRRR1}) must NOT trigger isUnfavorableRRR`
  );
  assert.doesNotMatch(
    String(plan.verdict || ''),
    /NET R:R < 3\.0:1/i,
    `Verdict should not be blocked by impossible 3.0:1 Net R:R at T1, got: ${plan.verdict}`
  );
});

// ── BUG-02: 1 Year Yield must use 365 calendar days, NOT 365 array indices (~1.5 years) ──
test('BUG-02: computeCalendarPeriodReturn uses actual calendar date (~365d) instead of 365 trading-session indices', () => {
  const { computeCalendarPeriodReturn } = stockMetricsMod;
  assert.equal(typeof computeCalendarPeriodReturn, 'function', 'stockMetrics.js must export computeCalendarPeriodReturn');
  // 400 trading days (~1.6 years):
  // Index 35 (365 sessions ago) = 2025-05-xx @ Rs. 200
  // ~2025-12-23 (1 calendar year before 2026-12-23) @ Rs. 400
  // 2026-12-23 (latest) @ Rs. 440 -> True 1-year return = +10.0%, NOT +120.0%!
  const series = buildDailySeries(400, '2025-05-01', (i) => {
    if (i < 100) return 200; // ~1.5 years ago
    if (i < 399) return 400; // ~1 year ago through yesterday
    return 440;              // latest
  });
  const res = computeCalendarPeriodReturn(series, 365);
  assert.ok(res, 'Should compute 1Y calendar return');
  assert.equal(res.pct, 10, `Expected true 1-year calendar return +10%, got ${res.pct}%`);
});

// ── BUG-03: Speedometer MACD Hist, EMAs, and Stochastic %K must use authentic formulas ──
test('BUG-03: Technical Rating Speedometer uses real MACD(12,26,9), real EMAs, and 14-period Stochastic %K', () => {
  // Construct 60 sessions where trend reverses downward at the end so MACD line > 0 while MACD histogram < 0!
  // Fake `macdLine * 0.35` would still be POSITIVE, whereas real MACD histogram (macd - signal) turns NEGATIVE!
  const series = buildDailySeries(60, '2026-09-01', (i) => {
    if (i < 48) return +(300 + i * 2.5).toFixed(2); // strong rally to 417.5
    return +(417.5 - (i - 47) * 3.0).toFixed(2);    // sharp 12-day pullback to 381.5
  });
  const closes = series.map(c => c.close);
  const realMacd = calculateMACD(closes, 12, 26, 9);
  const realEma10Arr = calculateEMA(closes, 10);
  const realEma20Arr = calculateEMA(closes, 20);
  const realEma50Arr = calculateEMA(closes, 50);

  const last = series[series.length - 1];
  const spd = calculateTechnicalSpeedometer(
    { symbol: 'TEST', ltp: last.close, high52w: 600, low52w: 200, pChange: -1.0 },
    series
  );

  // 1. MACD must match authentic calculateMACD histogram
  const macdRow = spd.oscItems.find(x => x.label.includes('MACD'));
  assert.ok(macdRow, 'MACD row must exist');
  const displayedMacd = Number(macdRow.value);
  assert.ok(
    Math.abs(displayedMacd - realMacd.histogram) <= 0.05,
    `Speedometer MACD Hist (${displayedMacd}) must match real MACD(12,26,9) histogram (${realMacd.histogram})`
  );

  // 2. EMA(20) and EMA(50) must match real EMA, NOT SMA
  const ema20Row = spd.maItems.find(x => x.label === 'EMA (20)');
  const ema50Row = spd.maItems.find(x => x.label === 'EMA (50)');
  const sma50Row = spd.maItems.find(x => x.label === 'SMA (50)');
  const parseRs = (s) => Number(String(s).replace(/^Rs\.?\s*/i, '').replace(/,/g, '').trim());
  assert.ok(
    Math.abs(parseRs(ema20Row.value) - realEma20Arr[realEma20Arr.length - 1]) <= 0.2,
    `EMA (20) (${ema20Row.value}) must match real EMA (${realEma20Arr[realEma20Arr.length - 1].toFixed(1)})`
  );
  assert.ok(
    Math.abs(parseRs(ema50Row.value) - realEma50Arr[realEma50Arr.length - 1]) <= 0.2,
    `EMA (50) (${ema50Row.value}) must match real EMA (${realEma50Arr[realEma50Arr.length - 1].toFixed(1)})`
  );
  assert.notEqual(
    ema50Row.value,
    sma50Row.value,
    'EMA (50) and SMA (50) must not be identical copies in a trending series'
  );

  // 3. Stochastic %K must use 14-period high/low (near 0% at end of 12-day drop), NOT 52-week range (which would be (381.5-200)/(600-200)=45.4%)
  const stochRow = spd.oscItems.find(x => x.label.includes('Stochastic'));
  assert.ok(stochRow, 'Stochastic %K row must exist');
  const stochVal = Number(String(stochRow.value).replace('%', ''));
  assert.ok(
    stochVal < 20,
    `14-period Stochastic %K at 12-day low must be < 20%, got ${stochVal}% (52W range bug would give ~45%)`
  );
});

// ── BUG-04: StockYanAnalyticsCard Overhead Supply Barrier must NOT be hardcoded ltp * 1.01 ──
test('BUG-04: StockYanAnalyticsCard computes true overhead swing resistance instead of Math.min(...overheadHighs) / ltp*1.01', () => {
  const src = fs.readFileSync('src/components/StockYanAnalyticsCard.jsx', 'utf8');
  assert.doesNotMatch(
    src,
    /overheadHighs\.length\s*>\s*0\s*\?\s*Math\.min\(\.\.\.overheadHighs\)/,
    'Overhead Supply Barrier must NOT take Math.min(...overheadHighs) which collapses to ltp * 1.01 (+1%)'
  );
});

// ── BUG-05 & BUG-18: Fundamental Valuation calibration & live disclaimer ──
test('BUG-05 & BUG-18: Average #8/15 fair-valued BFI without NPL/CAR gets Hold (not Buy), and live medians update disclaimer', () => {
  // Inject live Development Banks medians matching the SHINE video (PE 26.1, PBV 2.94, ROE 10.0, EPS 14.7)
  computeLiveSectorMedians([
    { sector: 'Development Banks', pe: 24.0, pbv: 2.80, roe: 9.5, eps: 13.5 },
    { sector: 'Development Banks', pe: 26.1, pbv: 2.94, roe: 10.0, eps: 14.7 },
    { sector: 'Development Banks', pe: 28.5, pbv: 3.10, roe: 10.8, eps: 16.0 },
  ]);
  const shine = {
    symbol: 'SHINE',
    sector: 'Development Banks',
    ltp: 409.9,
    eps: 14.85,
    bookValue: 143.3,
    dividendYield: 2.44,
  };
  const res = calculateFundamentalSummary(shine);
  assert.equal(res.valuation.verdict, 'FAIR', `Expected FAIR valuation, got ${res.valuation.verdict}`);
  assert.equal(
    res.fundamentalRating,
    'Hold',
    `Average FAIR-valued bank without NPL/CAR must be rated Hold, NOT ${res.fundamentalRating} (score=${res.fundamentalScore})`
  );
  assert.ok(
    !res.disclaimer.includes('FY2080/81'),
    `When live sector medians are active, disclaimer must not falsely say FY2080/81: ${res.disclaimer}`
  );
});

// ── BUG-06 & BUG-10: True (ADJ) metrics & dynamic Face Value (Mutual Fund Rs 10, Debenture Rs 1000) ──
test('BUG-06 & BUG-10: calculateStockMetrics computes genuine adjusted metrics from adjustedHistory and resolves dynamic Face Value', () => {
  const rawHist = buildDailySeries(20, '2026-11-20', (i) => (i < 10 ? 500 : 400));
  const adjHist = buildDailySeries(20, '2026-11-20', () => 400); // e.g., after 25% bonus back-adjustment

  const eq = calculateStockMetrics({ symbol: 'SHINE', ltp: 400, listedShares: 1000000 }, rawHist, adjHist);
  assert.equal(eq.faceValue, 100);
  assert.equal(eq.paidUpCapital, 100000000);
  assert.equal(eq.avg120d, 450);
  assert.equal(eq.avg120dAdj, 400, 'avg120dAdj must reflect corporate-action-adjusted history, not duplicate raw avg120d');
  assert.ok(eq.high52wAdj < eq.high52w, `high52wAdj (${eq.high52wAdj}) must reflect adjusted series (< raw ${eq.high52w})`);

  // Mutual Fund (Rs. 10 face value)
  const mf = calculateStockMetrics({ symbol: 'NIBSF2', ltp: 9.8, listedShares: 100000000 }, [], []);
  assert.equal(mf.faceValue, 10, `Mutual Fund faceValue must be Rs. 10, got ${mf.faceValue}`);
  assert.equal(mf.paidUpCapital, 1000000000, 'Mutual Fund Paid-Up Cap must use Rs. 10 face value (not Rs. 100)');

  // Debenture (Rs. 1,000 face value)
  const deb = calculateStockMetrics({ symbol: 'NBLD87', ltp: 1050, listedShares: 2000000 }, [], []);
  assert.equal(deb.faceValue, 1000, `Debenture faceValue must be Rs. 1,000, got ${deb.faceValue}`);
  assert.equal(deb.paidUpCapital, 2000000000, 'Debenture Paid-Up Cap must use Rs. 1,000 face value (not Rs. 100)');
});

// ── BUG-07: Shared canonical Top-5 Broker Buy/Sell VWAP parity ──
test('BUG-07: computeTopBrokerSideVwap provides single canonical Buy/Sell VWAP shared by BrokerSmartMoneyCard and Broker Footprint Ledger', () => {
  const { computeTopBrokerSideVwap } = brokerAggMod;
  assert.equal(typeof computeTopBrokerSideVwap, 'function', 'sharedBrokerAggregationEngine.js must export computeTopBrokerSideVwap');
  const brokers = [
    { brokerId: 14, buyVolume: 5000, sellVolume: 0, netVolume: 5000, buyTurnoverNpr: 5000 * 409.75, sellTurnoverNpr: 0 },
    { brokerId: 6, buyVolume: 2000, sellVolume: 0, netVolume: 2000, buyTurnoverNpr: 2000 * 407.1, sellTurnoverNpr: 0 },
    { brokerId: 36, buyVolume: 1200, sellVolume: 0, netVolume: 1200, buyTurnoverNpr: 1200 * 409.16, sellTurnoverNpr: 0 },
    { brokerId: 53, buyVolume: 0, sellVolume: 1000, netVolume: -1000, buyTurnoverNpr: 0, sellTurnoverNpr: 1000 * 410.0 },
    { brokerId: 67, buyVolume: 0, sellVolume: 1000, netVolume: -1000, buyTurnoverNpr: 0, sellTurnoverNpr: 1000 * 406.24 },
  ];
  const buyVwap = computeTopBrokerSideVwap(brokers, 'buy', 5);
  const sellVwap = computeTopBrokerSideVwap(brokers, 'sell', 5);
  const expectedBuy = +((5000 * 409.75 + 2000 * 407.1 + 1200 * 409.16) / 8200).toFixed(2);
  const expectedSell = +((1000 * 410.0 + 1000 * 406.24) / 2000).toFixed(2);
  assert.equal(buyVwap, expectedBuy);
  assert.equal(sellVwap, expectedSell);

  // Verify both UI cards reference computeTopBrokerSideVwap
  const cardSrc = fs.readFileSync('src/components/stock/BrokerSmartMoneyCard.tsx', 'utf8');
  const modalSrc = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');
  assert.match(cardSrc, /computeTopBrokerSideVwap/, 'BrokerSmartMoneyCard must use canonical computeTopBrokerSideVwap');
  assert.match(modalSrc, /computeTopBrokerSideVwap/, 'Broker Footprint Ledger in StockDetailModal must use canonical computeTopBrokerSideVwap');
});

// ── BUG-08: Candlestick Pattern Recognition requires trend context (no reversal spam in flat range) ──
test('BUG-08: Candlestick detector does NOT fire Bullish Engulfing on a Doji or Hammer/Shooting Star in a flat sideways range', () => {
  // Sideways flat series around 407–409 with a Doji followed by a small green bar (exact SHINE Dec 21–22 case!)
  const flat = buildDailySeries(15, '2026-12-01', (i) => {
    if (i === 13) return { open: 408.0, high: 408.0, low: 392.0, close: 406.9 }; // Doji (body 1.1 on range 16)
    if (i === 14) return { open: 406.5, high: 409.9, low: 399.9, close: 409.8 }; // Small green bar
    return { open: 407.0, high: 409.0, low: 406.0, close: 408.0 };
  });
  const patterns = detectCandlestickPatternsFromHistory(flat);
  const dec22 = patterns.find(p => p.date === flat[14].date);
  assert.ok(
    !dec22 || dec22.id !== 'bullish_engulfing',
    `Must NOT fire Bullish Engulfing when engulfing a Doji in a flat range, got: ${dec22?.name}`
  );
});

// ── BUG-15: stockSignals.js off-by-one fix in 1W (5 sessions) & 1M (20 sessions) ──
test('BUG-15: stockSignals computes 1-week return against 5 sessions ago (index 5) and 1-month against 20 sessions ago (index 20)', () => {
  // 25 sessions: indices 0..18 = 100, index 19 (5 sessions ago from index 24) = 100, index 20 (4 sessions ago) = 110, latest index 24 = 110
  // True 5-session return = (110 - 100) / 100 = +10% (triggers 1-week gain!)
  // Buggy closes[4] (index 20 = 110) would compute 0% and miss the 1-week gain!
  const series = buildDailySeries(25, '2026-11-01', (i) => (i <= 19 ? 100 : 110));
  const last = series[series.length - 1];
  const signals = calculateStockSignals('TEST', { ltp: last.close, prevClose: 110, volume: 10000, businessDate: last.date }, series);
  const w1 = signals.find(s => s.id === '1w-gain');
  assert.ok(w1, 'Must detect +10% 1-week gain using 5 sessions ago (closes[5]), not closes[4]');
  assert.equal(w1.metric, '+10.00%');
});

// ── BUG-16: April 20, 2026 Regime-Aware Circuit Breaker Rules ──
test('BUG-16: evaluateDayTPlus1VwapFill and calculateT2LockupRisk respect April 20, 2026 (10% -> 15%) circuit shift', () => {
  // Pre-April 20, 2026: +10% gap MUST be flagged UNFILLABLE_SKIP (10% circuit lock!)
  const preShiftFill = evaluateDayTPlus1VwapFill(
    100,
    { date: '2026-03-15', open: 110, close: 110, volume: 1000, turnover: 110000 },
    '2026-03-15'
  );
  assert.equal(preShiftFill.status, 'UNFILLABLE_SKIP', 'Pre-April 20, 2026 +10% gap must be UNFILLABLE_SKIP');

  // Post-April 20, 2026: +10% gap is FILLABLE under 15% band, while +15% gap is UNFILLABLE_SKIP
  const postShift10 = evaluateDayTPlus1VwapFill(
    100,
    { date: '2026-05-15', open: 110, close: 110, volume: 1000, turnover: 110000 },
    '2026-05-15'
  );
  assert.equal(postShift10.status, 'FILLED_AT_T1_VWAP', 'Post-April 20, 2026 +10% gap is fillable under ±15% band');

  const postShift15 = evaluateDayTPlus1VwapFill(
    100,
    { date: '2026-05-15', open: 115, close: 115, volume: 1000, turnover: 115000 },
    '2026-05-15'
  );
  assert.equal(postShift15.status, 'UNFILLABLE_SKIP', 'Post-April 20, 2026 +15% gap must be UNFILLABLE_SKIP');

  // calculateT2LockupRisk: a single -10.5% drop AFTER April 20, 2026 is NOT a full -15% circuit lock
  const postCandles = buildDailySeries(20, '2026-05-01', (i) => (i < 15 ? 200 : 179)); // -10.5% drop on 2026-05-22
  const t2 = calculateT2LockupRisk(postCandles, 179, 5, { symbol: 'TEST' });
  assert.equal(t2.circuitDropsCount, 0, 'Post-April 20, 2026 -10.5% move must not be counted as a circuit plunge under ±15% band');
});

// ── BUG-11, BUG-12, BUG-13, BUG-17, BUG-23: Static UI Invariant Checks ──
test('BUG-11/12/13/17/23: Overview cards enforce closed-market labels, thin-liquidity guard, accurate timeframe & Gate 5 copy', () => {
  const modalSrc = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');
  const bsmcSrc = fs.readFileSync('src/components/stock/BrokerSmartMoneyCard.tsx', 'utf8');

  // BUG-11: Beginner Check 2 must gate '1D Live Intraday Tape' on isMarketOpen()
  assert.doesNotMatch(
    modalSrc,
    /brokerDays === 1 \s*\?\s*\(realBrokerAnalysis \? '🟢 1D Live Intraday Tape'/,
    'Must not show "1D Live Intraday Tape" unconditionally when market is closed'
  );

  // BUG-12: BrokerSmartMoneyCard must check turnover/thin liquidity before displaying Strong Institutional Absorption
  assert.match(
    bsmcSrc,
    /Thin Liquidity|Low Turnover/i,
    'BrokerSmartMoneyCard must downgrade absorption label on thin turnover (< Rs. 60L)'
  );

  // BUG-13: Beginner Check 3 must not hardcode "20-Day Institutional VWAP" when using 1D brokerDays
  assert.doesNotMatch(
    modalSrc,
    />\s*20-Day Institutional VWAP & Support Zone\s*</,
    'Beginner Check 3 pill must dynamically reflect actual brokerDays window rather than hardcoding 20-Day'
  );

  // BUG-17: Gate 5 low liquidity message must specify 20-day median turnover (not only "Session turnover")
  assert.match(
    modalSrc,
    /20-day median turnover/i,
    'Gate 5 Low Liquidity copy must clarify 20-day median turnover < Rs. 60L'
  );

  // BUG-06: StockDetailModal must feed adjustedPriceHistory into StockTechnicalGaugeCard & StockYanAnalyticsCard
  assert.match(
    modalSrc,
    /<StockTechnicalGaugeCard[\s\S]{0,200}adjustedPriceHistory/,
    'StockTechnicalGaugeCard must receive corporate-action adjustedPriceHistory'
  );
  assert.match(
    modalSrc,
    /<StockYanAnalyticsCard[\s\S]{0,200}adjustedPriceHistory/,
    'StockYanAnalyticsCard must receive corporate-action adjustedPriceHistory'
  );
});
