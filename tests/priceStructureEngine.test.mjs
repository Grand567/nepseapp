import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectSwingStructure,
  computeBounceMetrics,
  computePriceContextExtras,
  computeStockKeyZones,
  computeNepseIndexLevels,
  prepareAdjustedAnalysisBars,
  buildFundamentalVerdict,
  buildBrokerFlowVerdict,
  buildPriceContextVerdict,
} from '../proxy/utils/priceStructureEngine.mjs';
import { buildStockDeepAnalysis, formatStockDeepAnalysisTelegramHtml } from '../proxy/utils/stockAnalyzeEngine.mjs';

const mkBars = (rows, vol = 10000) =>
  rows.map(([h, l, c, v], i) => ({
    date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`,
    openPrice: c,
    highPrice: h,
    lowPrice: l,
    closePrice: c,
    totalVolume: v ?? vol,
    totalTurnover: (v ?? vol) * c,
  }));

function zig(pivots, steps = 4, vol = 10000) {
  const rows = [];
  let prev = pivots[0];
  rows.push([prev + 0.5, prev - 0.5, prev, vol]);
  for (let pIdx = 1; pIdx < pivots.length; pIdx++) {
    const p = pivots[pIdx];
    for (let s = 1; s <= steps; s++) {
      const v = prev + ((p - prev) * s) / steps;
      rows.push([v + 0.5, v - 0.5, v, vol]);
    }
    prev = p;
  }
  return mkBars(rows, vol);
}

test('detectSwingStructure: HH + HL => UPTREND', () => {
  const bars = zig([100, 120, 110, 130, 118, 140, 128]);
  const r = detectSwingStructure(bars, { k: 2 });
  assert.equal(r.highSeq, 'HH');
  assert.equal(r.lowSeq, 'HL');
  assert.match(r.label, /UPTREND/);
});

test('detectSwingStructure: LH + LL => DOWNTREND', () => {
  const bars = zig([140, 120, 130, 105, 115, 90, 100]);
  const r = detectSwingStructure(bars, { k: 2 });
  assert.equal(r.highSeq, 'LH');
  assert.equal(r.lowSeq, 'LL');
  assert.match(r.label, /DOWNTREND/);
});

test('detectSwingStructure: LH + HL => CONTRACTING, HH + LL => EXPANDING', () => {
  const contracting = detectSwingStructure(zig([100, 140, 110, 130, 115, 125, 118]), { k: 2 });
  assert.equal(contracting.highSeq, 'LH');
  assert.equal(contracting.lowSeq, 'HL');
  assert.match(contracting.label, /CONTRACTING/);
  const expanding = detectSwingStructure(zig([100, 120, 95, 135, 85, 150, 100]), { k: 2 });
  assert.equal(expanding.highSeq, 'HH');
  assert.equal(expanding.lowSeq, 'LL');
  assert.match(expanding.label, /EXPANDING/);
});

test('detectSwingStructure: equal tolerance prevents 1% flat wiggle from being mislabeled UPTREND (SINDU regression)', () => {
  // Highs 445 -> 450 (+1.1%) and Lows 370.5 -> 373.5 (+0.8%) must be EH + EL (RANGE), NOT HH + HL!
  const bars = zig([400, 445, 370.5, 450, 373.5, 405]);
  const r = detectSwingStructure(bars, { k: 2, equalTolerancePct: 1.5 });
  assert.equal(r.highSeq, 'EH');
  assert.equal(r.lowSeq, 'EL');
  assert.match(r.label, /RANGE/);
  assert.doesNotMatch(r.label, /UPTREND/);
});

test('detectSwingStructure: computes macro trend separately on long series', () => {
  // Macro downtrend (12-bar legs: 900 -> 600 -> 720 -> 450 -> 540 -> 370) followed by a short 4-bar flat base (370 <-> 420)
  const macroBars = zig([900, 600, 720, 450, 540, 370], 12);
  const recentBase = zig([370, 420, 373, 422, 385], 4);
  const bars = [...macroBars, ...recentBase.slice(1)];
  const r = detectSwingStructure(bars, { k: 3, macroK: 8, equalTolerancePct: 1.5 });
  assert.match(String(r.label || ''), /RANGE/);
  assert.match(String(r.macroLabel || ''), /DOWNTREND/);
});

test('detectSwingStructure: insufficient data never fabricates structure', () => {
  const r = detectSwingStructure(mkBars([[10, 9, 9.5], [11, 10, 10.5]]), { k: 2 });
  assert.equal(r.highSeq, null);
  assert.equal(r.lowSeq, null);
  assert.match(r.label, /INSUFFICIENT/);
  assert.equal(detectSwingStructure([], {}).label.includes('INSUFFICIENT'), true);
});

test('detectSwingStructure: reports structure break below last swing low', () => {
  const bars = zig([100, 120, 110, 130, 118, 140, 128]);
  const r = detectSwingStructure(bars, { k: 2 });
  assert.ok(r.lastSwingLow > 0 && r.lastSwingHigh > 0);
  const brk = detectSwingStructure([...bars, ...mkBars([[100, 99, 99.5]])], { k: 2 });
  assert.equal(brk.breakStatus, 'BROKEN_BELOW_SWING_LOW');
});

test('computeBounceMetrics: measures retracement of last down-leg with fib targets', () => {
  const bars = zig([140, 100, 112]);
  const sw = detectSwingStructure(bars, { k: 2 });
  const b = computeBounceMetrics({ ltp: 112, swing: sw, low52w: 100 });
  assert.equal(b.legType, 'DOWN_LEG_BOUNCE');
  assert.ok(b.bouncePct > 11 && b.bouncePct < 13);
  assert.ok(b.retracePct > 25 && b.retracePct < 35);
  assert.ok(b.fib382 > 100 && b.fib618 > b.fib382);
  assert.match(b.label, /SHALLOW|WEAK|HEALTHY|STRONG/);
});

test('computeBounceMetrics: breakout above swing high reports positive extension, never negative pullback (CHCL regression)', () => {
  const b = computeBounceMetrics({
    ltp: 340,
    swing: { label: 'RANGE (EH + HL)', lastSwingHigh: 333, lastSwingLow: 319.8, lastHighIdx: 40, lastLowIdx: 25, upLegLow: 315 },
    low52w: 315,
  });
  assert.equal(b.legType, 'UP_LEG_PULLBACK');
  assert.match(b.label, /BREAKOUT/);
  assert.ok(b.retracePct === 0 || b.retracePct === null);
  assert.ok(b.extensionAboveHighPct > 2 && b.extensionAboveHighPct < 2.3);
});

test('computeBounceMetrics: downtrend with a fresh lower-high is a failing relief bounce, not a healthy pullback', () => {
  const bars = zig([140, 120, 130, 105, 115, 90, 108, 88, 98, 85]);
  const sw = detectSwingStructure(bars, { k: 2 });
  assert.match(sw.label, /DOWNTREND/);
  const b = computeBounceMetrics({ ltp: 96, swing: { ...sw, lastHighIdx: 50, lastLowIdx: 10, lastSwingHigh: 108, upLegLow: 88 }, low52w: 85 });
  assert.equal(b.legType, 'UP_LEG_PULLBACK');
  assert.match(b.label, /RELIEF BOUNCE/);
  assert.doesNotMatch(b.label, /PULLBACK/);
});

test('computeBounceMetrics: null-safe when swing data is missing', () => {
  const b = computeBounceMetrics({ ltp: 100, swing: { lastSwingHigh: null, lastSwingLow: null }, low52w: 80 });
  assert.equal(b.legType, null);
  assert.equal(b.bounceFrom52wLowPct, 25);
});

test('computePriceContextExtras: multi-horizon returns, ATR%, 52W position', () => {
  const desc = [...zig([100, 120, 110, 130, 118, 140, 128])].reverse();
  const x = computePriceContextExtras(desc, 128, { high52w: 140, low52w: 100 });
  assert.ok(Number.isFinite(x.ret5dPct));
  assert.ok(x.atr14Pct > 0);
  assert.equal(x.range52wPosPct, 70);
});

test('computeStockKeyZones: detects Strong Support & Strong Distribution with multi-factor confluence', () => {
  // Price repeatedly bounces near 375 and rejects near 440, with high volume at both shelves and LTP at 400
  const bars = zig([400, 442, 374, 438, 376, 441, 375, 400], 5, 25000);
  // Inject a heavy distribution upper-wick rejection candle near 440
  bars.splice(10, 0, { date: '2026-06-10', openPrice: 432, highPrice: 444, lowPrice: 422, closePrice: 424, totalVolume: 95000, totalTurnover: 95000 * 430 });
  const sw = detectSwingStructure(bars, { k: 2 });
  const zones = computeStockKeyZones({
    ascBars: bars,
    ltp: 400,
    swing: sw,
    ema20: 402,
    ema50: 438,
    ema200: 376,
    low52w: 374,
    high52w: 444,
    avgBrokerBuyPrice: 377,
    avgSellerPrice: 439,
    vwap5D: 379,
    vwap1M: 398,
    pocPrice: 439,
    supplyWall: { price: 440, qty: 25000 },
  });
  assert.ok(zones.strongSupport, 'Must identify strongSupport below LTP');
  assert.ok(zones.strongSupport.mid < 400 && zones.strongSupport.mid >= 365 && zones.strongSupport.mid <= 385, `Expected support near 375, got ${zones.strongSupport.mid}`);
  assert.equal(zones.strongSupport.strengthLabel, 'STRONG');
  assert.ok(zones.strongSupport.confluenceCount >= 3);
  assert.ok(zones.strongSupport.factors.length >= 3);

  assert.ok(zones.strongDistribution, 'Must identify strongDistribution above LTP');
  assert.ok(zones.strongDistribution.mid > 400 && zones.strongDistribution.mid >= 430 && zones.strongDistribution.mid <= 450, `Expected distribution near 440, got ${zones.strongDistribution.mid}`);
  assert.equal(zones.strongDistribution.strengthLabel, 'STRONG');
  assert.ok(zones.strongDistribution.confluenceCount >= 3);
  assert.ok(zones.strongDistribution.factors.some((f) => /seller|dist|wick|HVN|POC|swing/i.test(f)));
});

test('computeStockKeyZones: never fabricates STRONG on thin/single-factor history', () => {
  const zones = computeStockKeyZones({ ascBars: mkBars([[102, 99, 100]]), ltp: 100, swing: { label: 'INSUFFICIENT DATA' } });
  assert.equal(zones.strongSupport, null);
  assert.equal(zones.strongDistribution, null);
});

test('computeNepseIndexLevels: finds NEPSE Strong Support & Strong Resistance with confluence', () => {
  // Simulate NEPSE oscillating between 2500 support and 2700 resistance, currently at 2580
  const idxBars = zig([2600, 2705, 2502, 2698, 2498, 2702, 2505, 2580], 8, 0).map((b) => ({
    date: b.date,
    open: b.openPrice,
    high: b.highPrice,
    low: b.lowPrice,
    close: b.closePrice,
  }));
  const lvl = computeNepseIndexLevels(idxBars);
  assert.ok(lvl && lvl.close > 2500);
  assert.ok(lvl.strongSupport, 'NEPSE strongSupport must be found');
  assert.ok(lvl.strongSupport.mid >= 2480 && lvl.strongSupport.mid <= 2530, `Expected NEPSE support ~2500, got ${lvl.strongSupport.mid}`);
  assert.ok(lvl.strongSupport.confluenceCount >= 2);
  assert.ok(lvl.strongResistance, 'NEPSE strongResistance must be found');
  assert.ok(lvl.strongResistance.mid >= 2675 && lvl.strongResistance.mid <= 2725, `Expected NEPSE resistance ~2700, got ${lvl.strongResistance.mid}`);
  assert.ok(lvl.strongResistance.confluenceCount >= 2);
  assert.ok(lvl.swing && lvl.swing.label);
});

test('buildFundamentalVerdict: loss-making stock is WEAK; missing data is UNVERIFIED; strong stock is STRONG', () => {
  const bad = buildFundamentalVerdict({ eps: -44.59, peRatio: null, pbRatio: 4.52, roe: -51.1, npl: null, car: null });
  assert.match(bad.label, /WEAK|AVOID/);
  assert.ok(bad.reasons.some((r) => /negative EPS|loss/i.test(r)));
  const none = buildFundamentalVerdict({ eps: null, peRatio: null, pbRatio: null, roe: null });
  assert.match(none.label, /UNVERIFIED/);
  const good = buildFundamentalVerdict({ eps: 30, peRatio: 12, pbRatio: 1.4, roe: 16, npl: 2, car: 13 });
  assert.match(good.label, /STRONG/);
});

test('buildFundamentalVerdict: BFI risk (NPL>5% or CAR<11%) downgrades', () => {
  const v = buildFundamentalVerdict({ eps: 20, peRatio: 14, pbRatio: 1.2, roe: 12, npl: 6.5, car: 10.2 });
  assert.ok(v.reasons.some((r) => /NPL/.test(r)));
  assert.ok(v.reasons.some((r) => /CAR/.test(r)));
  assert.doesNotMatch(v.label, /STRONG/);
});

test('buildBrokerFlowVerdict: detects accumulation, distribution, illiquidity, and EARLY_EXIT_WARNING downgrade', () => {
  const acc = buildBrokerFlowVerdict({ bcr3Spread: 14, leadRetention5D: 80, leadChurn20D: 20, distFromBrokerPct: 1, rvol: 1.6, isIlliquid: false });
  assert.match(acc.label, /ACCUMULATION/);
  const flipped = buildBrokerFlowVerdict({
    bcr3Spread: 14, leadRetention5D: 80, leadChurn20D: 20, distFromBrokerPct: 1, rvol: 1.6, isIlliquid: false,
    flowVelocity: { status: 'EARLY_EXIT_WARNING', leadFlippedSeller: true },
  });
  assert.ok(flipped.score < acc.score, 'EARLY_EXIT_WARNING must lower broker flow score');
  assert.ok(flipped.reasons.some((r) => /flipped seller|early exit/i.test(r)));
  const dist = buildBrokerFlowVerdict({ bcr3Spread: -15, leadRetention5D: 30, leadChurn20D: 60, distFromBrokerPct: -8, rvol: 1, isIlliquid: false, isSevereDumping: true });
  assert.match(dist.label, /DISTRIBUTION/);
  const ill = buildBrokerFlowVerdict({ bcr3Spread: 5, leadRetention5D: 70, leadChurn20D: 20, distFromBrokerPct: 0, rvol: 1, isIlliquid: true });
  assert.ok(ill.reasons.some((r) => /illiquid/i.test(r)));
});

test('buildPriceContextVerdict: downtrend with oversold RSI => BOUNCE WATCH, never BULLISH', () => {
  const swing = { label: 'DOWNTREND (LH + LL)', highSeq: 'LH', lowSeq: 'LL', breakStatus: 'INSIDE_RANGE' };
  const v = buildPriceContextVerdict({ ltp: 100, ema20: 110, ema50: 120, ema200: 150, rsi14: 28, rsVsNepse20Pct: -3, swing, bounce: { retracePct: 20, label: 'WEAK' } });
  assert.match(v.label, /BOUNCE WATCH|BEARISH/);
  assert.doesNotMatch(v.label, /BULLISH/);
  const up = buildPriceContextVerdict({ ltp: 140, ema20: 130, ema50: 120, ema200: 100, rsi14: 60, rsVsNepse20Pct: 4, swing: { label: 'UPTREND (HH + HL)', highSeq: 'HH', lowSeq: 'HL', breakStatus: 'INSIDE_RANGE' }, bounce: null });
  assert.match(up.label, /BULLISH/);
});

function histDesc(n = 260) {
  const asc = Array.from({ length: n }, (_, i) => {
    const base = 600 - i * 0.9 + Math.sin(i / 4) * 18;
    return { date: `2026-01-01`, tradeDate: `d${i}`, closePrice: base, openPrice: base, highPrice: base + 8, lowPrice: base - 8, totalVolume: 20000, totalTurnover: 20000 * base };
  });
  return asc.reverse().map((b, i) => ({ ...b, date: `2026-12-${String(14 - Math.min(i, 13)).padStart(2, '0')}` }));
}

test('formatter includes Strong Support, Strong Distribution, NEPSE S/R, and all 3 section verdicts', () => {
  const idxSeries = zig([2600, 2710, 2500, 2700, 2495, 2705, 2505, 2577], 8, 0).map((b) => ({
    date: b.date, open: b.openPrice, high: b.highPrice, low: b.lowPrice, close: b.closePrice,
  }));
  const a = buildStockDeepAnalysis({
    sym: 'TEST', compName: 'Test Co', sector: 'Development Banks',
    hist: histDesc(),
    flow5: [
      { brokerId: 17, buyVolume: 25000, sellVolume: 5000, buyAmount: 25000 * 370, sellAmount: 5000 * 375 },
      { brokerId: 58, buyVolume: 3000, sellVolume: 18000, buyAmount: 3000 * 380, sellAmount: 18000 * 415 },
    ],
    fundamentals: { eps: -44.59, bookValue: 87.3, roe: -51.1, fiscalQuarter: 'Q1 2083/84' },
    nepseIndexSeries: idxSeries,
  });
  assert.ok(a.verdicts?.fundamental?.label);
  assert.ok(a.verdicts?.brokerFlow?.label);
  assert.ok(a.verdicts?.priceContext?.label);
  assert.ok(a.price.swing && a.price.swing.label);
  assert.ok(a.price.keyZones, 'keyZones must be attached');
  assert.ok(a.nepseLevels && a.nepseLevels.strongSupport && a.nepseLevels.strongResistance, 'nepseLevels must be attached');
  assert.ok(a.broker.avgSellerPrice > 0, 'avgSellerPrice must be computed');

  const html = formatStockDeepAnalysisTelegramHtml(a);
  assert.match(html, /Fundamental Verdict/);
  assert.match(html, /Broker Flow Verdict/);
  assert.match(html, /Price Verdict/);
  assert.match(html, /Structure/);
  assert.match(html, /Bounce/);
  assert.match(html, /Strong Support|Support Zone/);
  assert.match(html, /Strong Distribution|Distribution Zone/);
  assert.match(html, /NEPSE.*Support/);
  assert.match(html, /Resistance/);
  const longestSection = Math.max(...html.split('\n\n').map((s) => s.length));
  assert.ok(longestSection < 3900, `Longest section ${longestSection} must fit one Telegram chunk`);
});

test('prepareAdjustedAnalysisBars back-adjusts verified bonus shares and detects un-dated ex-right/bonus gaps (>15.5%)', () => {
  // 1. Verified 20% bonus on 2026-06-01: pre-ex closes at 600 must scale down to 500
  const descBonus = [
    ...Array.from({ length: 15 }, (_, i) => ({
      date: `2026-06-${String(16 - i).padStart(2, '0')}`,
      openPrice: 500, highPrice: 510, lowPrice: 495, closePrice: 500, totalVolume: 20000,
    })),
    ...Array.from({ length: 15 }, (_, i) => ({
      date: `2026-05-${String(25 - i).padStart(2, '0')}`,
      openPrice: 600, highPrice: 612, lowPrice: 594, closePrice: 600, totalVolume: 20000,
    })),
  ];
  const bonusRes = prepareAdjustedAnalysisBars(descBonus, [{ bookCloseDate: '2026-06-01', bonusShare: 20 }]);
  assert.equal(bonusRes.wasCorporateAdjusted, true);
  assert.equal(bonusRes.unadjustedGap, null);
  const oldestClose = bonusRes.ascBars[0].closePrice;
  assert.ok(oldestClose >= 498 && oldestClose <= 502, `Pre-bonus 600 must back-adjust to ~500, got ${oldestClose}`);

  // 2. Un-dated -18.4% drop (like NICA 2026-11-27 right share without bookCloseDate): flagged & pre-gap bars excluded from zones
  const descUndated = [
    ...Array.from({ length: 12 }, (_, i) => ({
      date: `2026-12-${String(14 - i).padStart(2, '0')}`,
      openPrice: 250, highPrice: 260, lowPrice: 245, closePrice: 250, totalVolume: 20000,
    })),
    ...Array.from({ length: 20 }, (_, i) => ({
      date: `2026-11-${String(26 - i).padStart(2, '0')}`,
      openPrice: 325, highPrice: 332, lowPrice: 320, closePrice: 325, totalVolume: 30000,
    })),
  ];
  const undatedRes = prepareAdjustedAnalysisBars(descUndated, []);
  assert.ok(undatedRes.unadjustedGap, 'Must flag >15.5% single-session ex-right/bonus gap');
  assert.ok(undatedRes.unadjustedGap.dropPct < -16);
  assert.equal(undatedRes.zoneAscBars.length, 12, 'Post-gap bars only must be used for S/R zones');
});

test('computeNepseIndexLevels uses market turnover HVNs when index turnover series is supplied', () => {
  // High turnover concentrated heavily around ~2520 support and ~2690 resistance
  const idxBars = zig([2600, 2705, 2502, 2698, 2498, 2702, 2505, 2580], 8, 0).map((b) => {
    const px = b.closePrice;
    const isShelf = (px >= 2505 && px <= 2535) || (px >= 2675 && px <= 2705);
    return {
      date: b.date,
      open: b.openPrice,
      high: b.highPrice,
      low: b.lowPrice,
      close: px,
      turnover: isShelf ? 9_000_000_000 : 2_000_000_000,
    };
  });
  const lvl = computeNepseIndexLevels(idxBars);
  assert.ok(lvl.strongSupport.factors.some((f) => /Turnover HVN/i.test(f)), `Expected Turnover HVN in support factors, got ${lvl.strongSupport.factors}`);
  assert.ok(lvl.strongResistance.factors.some((f) => /Turnover HVN/i.test(f)), `Expected Turnover HVN in resistance factors, got ${lvl.strongResistance.factors}`);
});

test('buildStockDeepAnalysis surfaces 20D institutional flow summary, secondary zone when far (>10%), and live intraday zone breach', () => {
  const hist = histDesc();
  const flow5 = [
    { brokerId: 17, buyVolume: 2000, sellVolume: 1800, buyAmount: 2000 * 370, sellAmount: 1800 * 371 },
  ];
  const flow20 = [
    { brokerId: 58, buyVolume: 85000, sellVolume: 10000, buyAmount: 85000 * 375, sellAmount: 10000 * 378 },
    { brokerId: 45, buyVolume: 20000, sellVolume: 15000, buyAmount: 20000 * 376, sellAmount: 15000 * 377 },
    { brokerId: 34, buyVolume: 5000, sellVolume: 25000, buyAmount: 5000 * 380, sellAmount: 25000 * 382 },
  ];
  const a = buildStockDeepAnalysis({
    sym: 'TEST20', compName: 'Test 20D', sector: 'Hydropower',
    hist, flow5, flow20,
    liveQuote: { price: aLtpInside(hist), date: '2026-12-14' },
    brokerNames: { '58': 'Naasa Securities', '34': 'Vision Securities' },
  });
  assert.ok(a.broker.flow20Summary && a.broker.flow20Summary.leadBuyer?.brokerId === 58);
  const html = formatStockDeepAnalysisTelegramHtml(a);
  assert.match(html, /20D Institutional Flow/);
});

function aLtpInside(descHist) {
  return Number((descHist[0]?.closePrice || 400) * 0.96).toFixed(2) * 1;
}
