import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectSwingStructure,
  computeBounceMetrics,
  computePriceContextExtras,
  buildFundamentalVerdict,
  buildBrokerFlowVerdict,
  buildPriceContextVerdict,
} from '../proxy/utils/priceStructureEngine.mjs';
import { buildStockDeepAnalysis, formatStockDeepAnalysisTelegramHtml } from '../proxy/utils/stockAnalyzeEngine.mjs';

// Build ascending bars from a list of [high, low, close]
const mkBars = (rows) => rows.map(([h, l, c], i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, highPrice: h, lowPrice: l, closePrice: c, totalVolume: 1000 }));

// zig-zag series: helper creating pivots with flat padding for fractal detection (k=2)
function zig(pivots) {
  const rows = [];
  let prev = pivots[0];
  for (const p of pivots) {
    const steps = 4;
    for (let s = 1; s <= steps; s++) {
      const v = prev + ((p - prev) * s) / steps;
      rows.push([v + 0.5, v - 0.5, v]);
    }
    prev = p;
  }
  return mkBars(rows);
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

test('computeBounceMetrics: downtrend with a fresh lower-high is a failing relief bounce, not a healthy pullback', () => {
  const bars = zig([140, 120, 130, 105, 115, 90, 108, 88, 98, 85]);
  const sw = detectSwingStructure(bars, { k: 2 });
  assert.match(sw.label, /DOWNTREND/);
  assert.ok(sw.lastHighIdx > sw.lastLowIdx || sw.lastHighIdx !== null);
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

test('buildFundamentalVerdict: loss-making stock is AVOID and states reason; missing data is UNVERIFIED not guessed', () => {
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

test('buildBrokerFlowVerdict: positive spread + retention => ACCUMULATION; negative => DISTRIBUTION; illiquid is flagged', () => {
  const acc = buildBrokerFlowVerdict({ bcr3Spread: 14, leadRetention5D: 80, leadChurn20D: 20, distFromBrokerPct: 1, rvol: 1.6, isIlliquid: false });
  assert.match(acc.label, /ACCUMULATION/);
  const dist = buildBrokerFlowVerdict({ bcr3Spread: -15, leadRetention5D: 30, leadChurn20D: 60, distFromBrokerPct: -8, rvol: 1, isIlliquid: false });
  assert.match(dist.label, /DISTRIBUTION/);
  const ill = buildBrokerFlowVerdict({ bcr3Spread: 5, leadRetention5D: 70, leadChurn20D: 20, distFromBrokerPct: 0, rvol: 1, isIlliquid: true });
  assert.ok(ill.reasons.some((r) => /illiquid/i.test(r)));
});

test('buildPriceContextVerdict: downtrend with oversold RSI => BOUNCE WATCH, never BUY', () => {
  const swing = { label: 'DOWNTREND (LH + LL)', highSeq: 'LH', lowSeq: 'LL', breakStatus: 'INSIDE_RANGE' };
  const v = buildPriceContextVerdict({ ltp: 100, ema20: 110, ema50: 120, ema200: 150, rsi14: 28, rsVsNepse20Pct: -3, swing, bounce: { retracePct: 20, label: 'WEAK' } });
  assert.match(v.label, /BOUNCE WATCH|BEARISH/);
  assert.doesNotMatch(v.label, /BULLISH/);
  const up = buildPriceContextVerdict({ ltp: 140, ema20: 130, ema50: 120, ema200: 100, rsi14: 60, rsVsNepse20Pct: 4, swing: { label: 'UPTREND (HH + HL)', highSeq: 'HH', lowSeq: 'HL', breakStatus: 'INSIDE_RANGE' }, bounce: null });
  assert.match(up.label, /BULLISH/);
});

// ---- integration with the Telegram formatter ----
function histDesc(n = 260) {
  const asc = Array.from({ length: n }, (_, i) => {
    const base = 600 - i * 0.9 + Math.sin(i / 4) * 12;
    return { date: `2026-01-01`, tradeDate: `d${i}`, closePrice: base, openPrice: base, highPrice: base + 6, lowPrice: base - 6, totalVolume: 20000, totalTurnover: 20000 * base };
  });
  return asc.reverse().map((b, i) => ({ ...b, date: `2026-12-${String(14 - Math.min(i, 13)).padStart(2, '0')}` }));
}

test('formatter shows verdict lines + bounce + HH/HL structure in sections 3, 4, 5', () => {
  const a = buildStockDeepAnalysis({
    sym: 'TEST', compName: 'Test Co', sector: 'Development Banks',
    hist: histDesc(),
    fundamentals: { eps: -44.59, bookValue: 87.3, roe: -51.1, fiscalQuarter: 'Q1 2083/84' },
  });
  assert.ok(a.verdicts?.fundamental?.label);
  assert.ok(a.verdicts?.brokerFlow?.label);
  assert.ok(a.verdicts?.priceContext?.label);
  assert.ok(a.price.swing && a.price.swing.label);
  const html = formatStockDeepAnalysisTelegramHtml(a);
  assert.match(html, /Fundamental Verdict/);
  assert.match(html, /Broker Flow Verdict/);
  assert.match(html, /Price Verdict/);
  assert.match(html, /Structure/);
  assert.match(html, /Bounce/);
});
