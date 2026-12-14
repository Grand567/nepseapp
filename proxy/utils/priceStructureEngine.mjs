// proxy/utils/priceStructureEngine.mjs
/**
 * Pure, data-only helpers for the /analyze deep stock audit:
 *   - Swing structure (HH / HL / LH / LL) via fractal pivots (Dow-theory market structure)
 *   - Bounce / pullback measurement against the last swing leg with Fibonacci retracement levels
 *   - Multi-horizon price context (5D/20D/60D returns, ATR%, 52W range position)
 *   - Rule-based section verdicts (Fundamentals, Broker Flow, Price Context)
 * Nothing here invents data: missing inputs yield null / "UNVERIFIED" / "INSUFFICIENT".
 */

const num = (v) => {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const r1 = (v) => (Number.isFinite(v) ? Number(v.toFixed(1)) : null);
const r2 = (v) => (Number.isFinite(v) ? Number(v.toFixed(2)) : null);

const hi = (b) => num(b?.highPrice ?? b?.high ?? b?.closePrice ?? b?.close);
const lo = (b) => num(b?.lowPrice ?? b?.low ?? b?.closePrice ?? b?.close);
const cl = (b) => num(b?.closePrice ?? b?.close ?? b?.ltp);

/**
 * Detects confirmed fractal swing pivots on ASCENDING bars and classifies market structure.
 * A pivot needs `k` lower highs (higher lows) on each side, so the newest `k` bars can never be pivots.
 */
export function detectSwingStructure(ascBars = [], { k = 3 } = {}) {
  const base = {
    label: 'INSUFFICIENT DATA',
    highSeq: null,
    lowSeq: null,
    lastSwingHigh: null,
    prevSwingHigh: null,
    lastSwingLow: null,
    prevSwingLow: null,
    lastHighIdx: null,
    lastLowIdx: null,
    downLegHigh: null,
    upLegLow: null,
    breakStatus: 'UNKNOWN',
    pivotCount: { highs: 0, lows: 0 },
  };
  const bars = Array.isArray(ascBars) ? ascBars.filter((b) => hi(b) !== null && lo(b) !== null) : [];
  const kk = Math.max(1, Math.trunc(k) || 3);
  if (bars.length < kk * 2 + 3) return base;

  const highs = [];
  const lows = [];
  for (let i = kk; i < bars.length - kk; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = 1; j <= kk; j++) {
      if (!(hi(bars[i]) > hi(bars[i - j]) && hi(bars[i]) > hi(bars[i + j]))) isHigh = false;
      if (!(lo(bars[i]) < lo(bars[i - j]) && lo(bars[i]) < lo(bars[i + j]))) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) highs.push({ idx: i, price: hi(bars[i]) });
    if (isLow) lows.push({ idx: i, price: lo(bars[i]) });
  }

  const out = { ...base, pivotCount: { highs: highs.length, lows: lows.length } };
  const lastH = highs[highs.length - 1] || null;
  const prevH = highs[highs.length - 2] || null;
  const lastL = lows[lows.length - 1] || null;
  const prevL = lows[lows.length - 2] || null;

  out.lastSwingHigh = lastH ? r2(lastH.price) : null;
  out.prevSwingHigh = prevH ? r2(prevH.price) : null;
  out.lastSwingLow = lastL ? r2(lastL.price) : null;
  out.prevSwingLow = prevL ? r2(prevL.price) : null;
  out.lastHighIdx = lastH ? lastH.idx : null;
  out.lastLowIdx = lastL ? lastL.idx : null;

  if (lastH && prevH) out.highSeq = lastH.price > prevH.price ? 'HH' : (lastH.price < prevH.price ? 'LH' : 'EH');
  if (lastL && prevL) out.lowSeq = lastL.price > prevL.price ? 'HL' : (lastL.price < prevL.price ? 'LL' : 'EL');

  const LOOKBACK = 60;
  if (lastL) {
    const from = Math.max(0, lastL.idx - LOOKBACK);
    let m = -Infinity;
    for (let i = from; i <= lastL.idx; i++) m = Math.max(m, hi(bars[i]));
    out.downLegHigh = Number.isFinite(m) ? r2(m) : null;
  }
  if (lastH) {
    const from = Math.max(0, lastH.idx - LOOKBACK);
    let m = Infinity;
    for (let i = from; i <= lastH.idx; i++) m = Math.min(m, lo(bars[i]));
    out.upLegLow = Number.isFinite(m) ? r2(m) : null;
  }

  const { highSeq, lowSeq } = out;
  if (highSeq === 'HH' && lowSeq === 'HL') out.label = 'UPTREND (HH + HL)';
  else if (highSeq === 'LH' && lowSeq === 'LL') out.label = 'DOWNTREND (LH + LL)';
  else if (highSeq === 'HH' && lowSeq === 'LL') out.label = 'EXPANDING / VOLATILE (HH + LL)';
  else if (highSeq === 'LH' && lowSeq === 'HL') out.label = 'CONTRACTING / COIL (LH + HL)';
  else if (highSeq && lowSeq) out.label = `RANGE (${highSeq} + ${lowSeq})`;
  else if (highSeq || lowSeq) out.label = `PARTIAL (${highSeq || lowSeq} only)`;

  const last = cl(bars[bars.length - 1]);
  if (last !== null) {
    if (out.lastSwingLow !== null && last < out.lastSwingLow) out.breakStatus = 'BROKEN_BELOW_SWING_LOW';
    else if (out.lastSwingHigh !== null && last > out.lastSwingHigh) out.breakStatus = 'BREAKOUT_ABOVE_SWING_HIGH';
    else if (out.lastSwingLow !== null || out.lastSwingHigh !== null) out.breakStatus = 'INSIDE_RANGE';
  }
  return out;
}

/**
 * Measures how far price has bounced (after a down-leg) or pulled back (after an up-leg),
 * with Fibonacci 38.2 / 50 / 61.8 retracement price levels of the last leg.
 */
export function computeBounceMetrics({ ltp, swing = {}, low52w = null } = {}) {
  const px = num(ltp);
  const l52 = num(low52w);
  const out = {
    legType: null,
    bouncePct: null,
    retracePct: null,
    fib382: null,
    fib500: null,
    fib618: null,
    legHigh: null,
    legLow: null,
    bounceFrom52wLowPct: (px !== null && l52 !== null && l52 > 0) ? r1(((px - l52) / l52) * 100) : null,
    label: 'N/A (no confirmed swing leg)',
  };
  if (px === null) return out;

  const lastLowIdx = swing.lastLowIdx;
  const lastHighIdx = swing.lastHighIdx;
  const sLow = num(swing.lastSwingLow);
  const sHigh = num(swing.lastSwingHigh);

  const isDownLeg = sLow !== null && (lastHighIdx == null || lastLowIdx == null || lastLowIdx >= lastHighIdx);
  if (isDownLeg) {
    const legHigh = num(swing.downLegHigh) ?? sHigh;
    if (legHigh !== null && legHigh > sLow) {
      const range = legHigh - sLow;
      out.legType = 'DOWN_LEG_BOUNCE';
      out.legHigh = r2(legHigh);
      out.legLow = r2(sLow);
      out.bouncePct = r1(((px - sLow) / sLow) * 100);
      out.retracePct = r1(((px - sLow) / range) * 100);
      out.fib382 = r2(sLow + range * 0.382);
      out.fib500 = r2(sLow + range * 0.5);
      out.fib618 = r2(sLow + range * 0.618);
      const rp = out.retracePct;
      if (px < sLow) out.label = 'NO BOUNCE — trading below last swing low';
      else if (rp < 23.6) out.label = 'WEAK BOUNCE (dead-cat risk)';
      else if (rp < 50) out.label = 'SHALLOW BOUNCE';
      else if (rp <= 61.8) out.label = 'HEALTHY BOUNCE';
      else out.label = 'STRONG RECLAIM (>61.8% of down-leg)';
    }
  } else if (sHigh !== null) {
    const legLow = num(swing.upLegLow) ?? sLow;
    if (legLow !== null && sHigh > legLow) {
      const range = sHigh - legLow;
      out.legType = 'UP_LEG_PULLBACK';
      out.legHigh = r2(sHigh);
      out.legLow = r2(legLow);
      out.bouncePct = r1(((px - legLow) / legLow) * 100);
      out.retracePct = r1(((sHigh - px) / range) * 100);
      out.fib382 = r2(sHigh - range * 0.382);
      out.fib500 = r2(sHigh - range * 0.5);
      out.fib618 = r2(sHigh - range * 0.618);
      const rp = out.retracePct;
      const inDowntrend = /DOWNTREND/.test(String(swing.label || ''));
      if (inDowntrend) {
        if (px < legLow) out.label = 'RELIEF BOUNCE FULLY ERASED — new lows';
        else if (rp > 61.8) out.label = 'RELIEF BOUNCE FAILING (>61.8% given back)';
        else if (rp >= 38.2) out.label = 'RELIEF BOUNCE FADING';
        else out.label = 'RELIEF BOUNCE HOLDING';
      } else if (px > sHigh) out.label = 'BREAKOUT — above last swing high';
      else if (rp < 38.2) out.label = 'SHALLOW PULLBACK (trend intact)';
      else if (rp <= 61.8) out.label = 'NORMAL PULLBACK (watch 50% level)';
      else out.label = 'DEEP PULLBACK (structure at risk)';
    }
  }
  return out;
}

/**
 * Multi-horizon context from DESCENDING bars (hist[0] = latest session).
 */
export function computePriceContextExtras(descHist = [], ltp = 0, { high52w = null, low52w = null } = {}) {
  const hist = Array.isArray(descHist) ? descHist : [];
  const px = num(ltp);
  const retN = (n) => {
    const ref = cl(hist[n]);
    return (px !== null && ref !== null && ref > 0) ? r1(((px - ref) / ref) * 100) : null;
  };

  let atr14Pct = null;
  if (px !== null && px > 0 && hist.length >= 15) {
    let sum = 0;
    let cnt = 0;
    for (let i = 0; i < 14; i++) {
      const h = hi(hist[i]);
      const l = lo(hist[i]);
      const pc = cl(hist[i + 1]);
      if (h === null || l === null || pc === null) continue;
      sum += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
      cnt++;
    }
    if (cnt >= 10) atr14Pct = r2((sum / cnt / px) * 100);
  }

  const h52 = num(high52w);
  const l52 = num(low52w);
  const range52wPosPct = (px !== null && h52 !== null && l52 !== null && h52 > l52)
    ? Math.round(((px - l52) / (h52 - l52)) * 100)
    : null;

  let high20 = null;
  let low20 = null;
  const s20 = hist.slice(0, 20);
  if (s20.length >= 5) {
    high20 = Math.max(...s20.map((b) => hi(b) ?? -Infinity));
    low20 = Math.min(...s20.map((b) => lo(b) ?? Infinity));
    if (!Number.isFinite(high20)) high20 = null;
    if (!Number.isFinite(low20)) low20 = null;
  }

  return {
    ret5dPct: retN(5),
    ret20dPct: retN(20),
    ret60dPct: retN(60),
    atr14Pct,
    range52wPosPct,
    high20: high20 !== null ? r2(high20) : null,
    low20: low20 !== null ? r2(low20) : null,
    distFrom20dHighPct: (px !== null && high20) ? r1(((px - high20) / high20) * 100) : null,
    distFrom20dLowPct: (px !== null && low20) ? r1(((px - low20) / low20) * 100) : null,
  };
}

const bandLabel = (score, bands) => {
  for (const [min, label, emoji] of bands) if (score >= min) return { label, emoji };
  const last = bands[bands.length - 1];
  return { label: last[1], emoji: last[2] };
};

/**
 * Fundamentals & valuation verdict. Uses only supplied numbers; absent data is never guessed.
 */
export function buildFundamentalVerdict(f = {}, { sectorMedianPe = null, isStale = false } = {}) {
  const eps = num(f.eps);
  const pe = num(f.peRatio);
  const pb = num(f.pbRatio);
  const roe = num(f.roe);
  const npl = num(f.npl);
  const car = num(f.car);
  const hasCore = eps !== null || pb !== null || roe !== null;
  if (!hasCore) {
    return { label: 'UNVERIFIED (fundamentals MISSING)', emoji: '❔', score: 0, reasons: ['No EPS / book value / ROE in latest snapshot — do not buy on fundamentals alone.'] };
  }

  let score = 0;
  const reasons = [];
  if (eps !== null) {
    if (eps <= 0) { score -= 3; reasons.push(`Negative EPS (Rs. ${eps.toFixed(1)}) — company is loss-making; dividends unlikely`); }
    else reasons.push(`Positive EPS (Rs. ${eps.toFixed(1)})`);
  }
  if (pe !== null) {
    if (pe <= 15) { score += 1; reasons.push(`P/E ${pe}x is modest`); }
    else if (pe > 40) { score -= 1; reasons.push(`P/E ${pe}x is expensive`); }
    const med = num(sectorMedianPe);
    if (med !== null && med > 0) {
      if (pe < med * 0.8) { score += 1; reasons.push(`P/E below sector median ${med.toFixed(1)}x`); }
      else if (pe > med * 1.3) { score -= 1; reasons.push(`P/E above sector median ${med.toFixed(1)}x`); }
    }
  }
  if (pb !== null) {
    if (pb <= 1.5) { score += 1; reasons.push(`P/B ${pb}x near/below book`); }
    else if (pb > 3) { score -= 1; reasons.push(`P/B ${pb}x is rich vs book`); }
  }
  if (roe !== null) {
    if (roe < 0) { score -= 2; reasons.push(`ROE ${roe.toFixed(1)}% negative (equity eroding)`); }
    else if (roe >= 12) { score += 1; reasons.push(`ROE ${roe.toFixed(1)}% healthy`); }
    else if (roe < 5) { score -= 1; reasons.push(`ROE ${roe.toFixed(1)}% weak`); }
  }
  let bfiOk = 0;
  if (npl !== null) {
    if (npl > 5) { score -= 2; reasons.push(`NPL ${npl.toFixed(1)}% above 5% danger line`); } else bfiOk++;
  }
  if (car !== null) {
    if (car < 11) { score -= 2; reasons.push(`CAR ${car.toFixed(1)}% below 11% NRB minimum`); } else bfiOk++;
  }
  if (bfiOk === 2) { score += 1; reasons.push('NPL & CAR within NRB limits'); }
  if (isStale) { score -= 1; reasons.push('Quarterly report is stale — numbers may be outdated'); }

  let tag;
  if (eps !== null && eps <= 0) tag = { label: 'WEAK — LOSS-MAKING', emoji: '🔴' };
  else tag = bandLabel(score, [[3, 'STRONG', '🟢'], [1, 'FAIR', '🟡'], [-1, 'CAUTION', '🟠'], [-99, 'WEAK', '🔴']]);
  return { ...tag, score, reasons };
}

/**
 * Institutional broker-flow & liquidity verdict.
 */
export function buildBrokerFlowVerdict({ bcr3Spread = null, leadRetention5D = null, leadChurn20D = null, distFromBrokerPct = null, rvol = null, isIlliquid = false } = {}) {
  const spread = num(bcr3Spread);
  const ret5 = num(leadRetention5D);
  const churn20 = num(leadChurn20D);
  const dist = num(distFromBrokerPct);
  const rv = num(rvol);
  if (spread === null && ret5 === null && churn20 === null) {
    return { label: 'UNVERIFIED (broker flow MISSING)', emoji: '❔', score: 0, reasons: ['No broker flow rows for this scrip/window.'] };
  }
  let score = 0;
  const reasons = [];
  if (spread !== null) {
    if (spread >= 10) { score += 2; reasons.push(`Top-3 buyers outweigh sellers by ${spread}%`); }
    else if (spread >= 3) { score += 1; reasons.push(`Mild buyer edge (+${spread}%)`); }
    else if (spread <= -10) { score -= 2; reasons.push(`Top-3 sellers outweigh buyers by ${Math.abs(spread)}%`); }
    else if (spread <= -3) { score -= 1; reasons.push(`Mild seller edge (${spread}%)`); }
  }
  if (ret5 !== null) {
    if (ret5 >= 70) { score += 1; reasons.push(`Lead buyers retain ${ret5}% (5D) — real holding, not churn`); }
    else if (ret5 < 40) { score -= 1; reasons.push(`Lead buyers retain only ${ret5}% (5D) — flipping`); }
  }
  if (churn20 !== null && churn20 > 50) { score -= 1; reasons.push(`20D churn ${churn20}% — wash-trade risk`); }
  if (dist !== null && dist <= -5) { score -= 1; reasons.push(`Price ${Math.abs(dist)}% below broker cost — overhead supply`); }
  if (rv !== null && rv >= 1.5 && score > 0) { score += 1; reasons.push(`Volume ${rv}x average confirms flow`); }
  if (isIlliquid) { score -= 2; reasons.push('Illiquid — exit may be slow; flow readings less reliable'); }

  const tag = bandLabel(score, [
    [3, 'ACCUMULATION', '🟢'],
    [1, 'MILD ACCUMULATION', '🟡'],
    [0, 'NEUTRAL', '⚪'],
    [-2, 'MILD DISTRIBUTION', '🟠'],
    [-99, 'DISTRIBUTION', '🔴'],
  ]);
  return { ...tag, score, reasons };
}

/**
 * Price-context verdict combining market structure, EMA stack, RSI, relative strength.
 * Informational: never emits BUY/SELL.
 */
export function buildPriceContextVerdict({ ltp, ema20 = null, ema50 = null, ema200 = null, rsi14 = null, rsVsNepse20Pct = null, swing = null, bounce = null } = {}) {
  const px = num(ltp);
  if (px === null || px <= 0) return { label: 'UNVERIFIED (price MISSING)', emoji: '❔', score: 0, reasons: [] };
  let score = 0;
  const reasons = [];
  const sl = String(swing?.label || '');
  if (/UPTREND/.test(sl)) { score += 2; reasons.push('Market structure: higher highs + higher lows'); }
  else if (/DOWNTREND/.test(sl)) { score -= 2; reasons.push('Market structure: lower highs + lower lows'); }
  else if (/CONTRACTING/.test(sl)) reasons.push('Structure contracting (lower highs, higher lows) — breakout pending');
  else if (/EXPANDING/.test(sl)) reasons.push('Structure expanding (higher highs, lower lows) — unstable');

  const e20 = num(ema20); const e50 = num(ema50); const e200 = num(ema200);
  if (e20 !== null) { score += px > e20 ? 1 : -1; reasons.push(px > e20 ? 'Above 20 EMA' : 'Below 20 EMA'); }
  if (e50 !== null) { score += px > e50 ? 1 : -1; reasons.push(px > e50 ? 'Above 50 EMA' : 'Below 50 EMA'); }
  if (e200 !== null) { score += px > e200 ? 1 : -1; reasons.push(px > e200 ? 'Above 200 EMA' : 'Below 200 EMA'); }

  const rsi = num(rsi14);
  if (rsi !== null && rsi >= 75) { score -= 1; reasons.push(`RSI ${rsi} overbought`); }
  const rs = num(rsVsNepse20Pct);
  if (rs !== null) {
    if (rs >= 3) { score += 1; reasons.push(`Outperforming NEPSE by ${rs}% (20D)`); }
    else if (rs <= -5) { score -= 1; reasons.push(`Lagging NEPSE by ${Math.abs(rs)}% (20D)`); }
  }
  if (swing?.breakStatus === 'BROKEN_BELOW_SWING_LOW') { score -= 1; reasons.push('Closed below last swing low — structure broken'); }
  else if (swing?.breakStatus === 'BREAKOUT_ABOVE_SWING_HIGH') { score += 1; reasons.push('Closed above last swing high — breakout'); }

  let tag = bandLabel(score, [
    [4, 'BULLISH', '🟢'],
    [1, 'MILD BULLISH', '🟡'],
    [-1, 'NEUTRAL / RANGE', '⚪'],
    [-4, 'BEARISH', '🟠'],
    [-99, 'STRONG DOWNTREND', '🔴'],
  ]);
  const bounceOk = rsi !== null && rsi <= 35;
  if (score <= -2 && bounceOk) {
    tag = { label: `${tag.label} — BOUNCE WATCH`, emoji: tag.emoji };
    reasons.push(`RSI ${rsi} oversold: relief bounce possible, trend still down until a higher low forms`);
  }
  return { ...tag, score, reasons };
}
