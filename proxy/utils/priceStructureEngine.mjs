// proxy/utils/priceStructureEngine.mjs
/**
 * Pure, data-only helpers for the /analyze deep stock audit:
 *   - Corporate-action back-adjustment + un-dated ex-right/bonus gap guard
 *   - Dual-timeframe swing structure (HH / HL / LH / LL / EH / EL) with equal-band tolerance
 *   - Bounce / pullback / breakout-extension metrics + Fibonacci retracement levels
 *   - Multi-month Volume Profile HVN detection (share volume OR market turnover)
 *   - Confluence-scored Stock Strong Support & Strong Distribution (Supply) Zones
 *   - Confluence-scored NEPSE Index Strong Support & Strong Resistance Levels
 *   - Multi-horizon price context (5D/20D/60D returns, ATR%, 52W position)
 *   - Rule-based section verdicts (Fundamentals, Broker Flow, Price Context)
 * Zero-hallucination rule: absent inputs yield null / "UNVERIFIED" / "INSUFFICIENT",
 * and 1-factor levels are explicitly labeled WEAK rather than STRONG.
 */

import { adjustPricesForCorporateActions } from '../../src/utils/priceAdjustment.js';

const num = (v) => {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const r1 = (v) => (Number.isFinite(v) ? Number(v.toFixed(1)) : null);
const r2 = (v) => (Number.isFinite(v) ? Number(v.toFixed(2)) : null);

const hi = (b) => num(b?.highPrice ?? b?.high ?? b?.closePrice ?? b?.close);
const lo = (b) => num(b?.lowPrice ?? b?.low ?? b?.closePrice ?? b?.close);
const op = (b) => num(b?.openPrice ?? b?.open ?? b?.closePrice ?? b?.close);
const cl = (b) => num(b?.closePrice ?? b?.close ?? b?.ltp);
const vl = (b) => {
  const v = num(b?.totalVolume ?? b?.volume);
  if (v !== null && v > 0) return v;
  const tv = num(b?.turnover ?? b?.totalTurnover);
  return tv !== null && tv > 0 ? tv : 0;
};

/**
 * Back-adjusts DESCENDING history for verified historical corporate actions (bonus/right/large cash)
 * and guards against un-dated ex-right/bonus drops exceeding NEPSE's -15% daily circuit limit.
 * Never alters raw data for future book-close dates; returns both full adjusted series and safe zone series.
 */
export function prepareAdjustedAnalysisBars(descHist = [], corporateActions = []) {
  const empty = {
    descBars: [],
    ascBars: [],
    zoneAscBars: [],
    zoneDescBars: [],
    wasCorporateAdjusted: false,
    unadjustedGap: null,
  };
  if (!Array.isArray(descHist) || descHist.length === 0) return empty;

  const rawAsc = [...descHist].reverse();
  const normalized = rawAsc
    .map((b) => {
      const c = cl(b);
      if (c === null || c <= 0) return null;
      return {
        ...b,
        date: String(b?.date || b?.tradeDate || '').slice(0, 10),
        open: op(b) ?? c,
        high: hi(b) ?? c,
        low: lo(b) ?? c,
        close: c,
        volume: num(b?.totalVolume ?? b?.volume) ?? 0,
      };
    })
    .filter(Boolean);

  if (normalized.length === 0) return empty;

  const adjusted = adjustPricesForCorporateActions(normalized, Array.isArray(corporateActions) ? corporateActions : [], {
    adjustVolume: false,
  });
  const wasCorporateAdjusted = adjusted.some((b) => Boolean(b.isAdjusted));

  const ascBars = adjusted.map((b) => ({
    ...b,
    openPrice: b.open,
    highPrice: b.high,
    lowPrice: b.low,
    closePrice: b.close,
    totalVolume: num(b.totalVolume ?? b.volume) ?? 0,
  }));

  // Detect the latest single-session close drop > 15.5% (impossible naturally under NEPSE's -15% circuit)
  let unadjustedGap = null;
  let gapIdx = -1;
  if (ascBars.length >= 15) {
    for (let i = 1; i < ascBars.length; i++) {
      const prevC = ascBars[i - 1].closePrice;
      const curC = ascBars[i].closePrice;
      if (prevC > 0 && curC > 0) {
        const drop = (curC - prevC) / prevC;
        if (drop < -0.155) {
          gapIdx = i;
          unadjustedGap = {
            date: ascBars[i].date || null,
            prevClose: r2(prevC),
            close: r2(curC),
            dropPct: r1(drop * 100),
          };
        }
      }
    }
  }

  // Only trim pre-gap bars out of S/R zone detection if enough post-gap sessions exist (>= 5)
  const usePostGap = gapIdx > 0 && (ascBars.length - gapIdx) >= 5;
  const zoneAscBars = usePostGap ? ascBars.slice(gapIdx) : ascBars;

  return {
    descBars: [...ascBars].reverse(),
    ascBars,
    zoneAscBars,
    zoneDescBars: [...zoneAscBars].reverse(),
    wasCorporateAdjusted,
    unadjustedGap,
  };
}

/**
 * Checks whether live intraday LTP is inside or breaking Strong Support / Strong Distribution.
 */
export function evaluateLiveZoneStatus({ liveLtp = null, keyZones = null } = {}) {
  const px = num(liveLtp);
  if (!px || px <= 0 || !keyZones) return null;
  const dist = keyZones.strongDistribution;
  const sup = keyZones.strongSupport;

  if (dist && dist.strengthLabel !== 'WEAK') {
    if (px > dist.high) {
      return `🚀 Live Rs. ${px.toFixed(1)} broke ABOVE ${dist.strengthLabel.toLowerCase()} distribution (Rs. ${dist.high})`;
    }
    if (px >= dist.low) {
      return `⚡ Live Rs. ${px.toFixed(1)} testing ${dist.strengthLabel.toLowerCase()} distribution (Rs. ${dist.low}–${dist.high})`;
    }
  }
  if (sup && sup.strengthLabel !== 'WEAK') {
    if (px < sup.low) {
      return `⚠️ Live Rs. ${px.toFixed(1)} broke BELOW ${sup.strengthLabel.toLowerCase()} support (Rs. ${sup.low})`;
    }
    if (px <= sup.high) {
      return `⚡ Live Rs. ${px.toFixed(1)} testing ${sup.strengthLabel.toLowerCase()} support (Rs. ${sup.low}–${sup.high})`;
    }
  }
  return null;
}

function computeSimpleEma(ascCloses = [], period = 20) {
  const valid = ascCloses.map(num).filter((v) => v !== null && v > 0);
  if (valid.length < period) return null;
  let ema = valid.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const k = 2 / (period + 1);
  for (let i = period; i < valid.length; i++) ema = valid[i] * k + ema * (1 - k);
  return r2(ema);
}

function classifySeq(lastVal, prevVal, equalTolPct, hiChar, loChar, eqChar) {
  if (lastVal === null || prevVal === null || prevVal <= 0) return null;
  const diffPct = ((lastVal - prevVal) / prevVal) * 100;
  if (Math.abs(diffPct) <= equalTolPct) return eqChar;
  return diffPct > 0 ? hiChar : loChar;
}

function labelFromSeq(highSeq, lowSeq) {
  if (highSeq === 'HH' && lowSeq === 'HL') return 'UPTREND (HH + HL)';
  if (highSeq === 'LH' && lowSeq === 'LL') return 'DOWNTREND (LH + LL)';
  if (highSeq === 'HH' && lowSeq === 'LL') return 'EXPANDING / VOLATILE (HH + LL)';
  if (highSeq === 'LH' && lowSeq === 'HL') return 'CONTRACTING / COIL (LH + HL)';
  if (highSeq && lowSeq) return `RANGE (${highSeq} + ${lowSeq})`;
  if (highSeq || lowSeq) return `PARTIAL (${highSeq || lowSeq} only)`;
  return 'INSUFFICIENT DATA';
}

function extractFractalPivots(bars, kk) {
  const highs = [];
  const lows = [];
  if (bars.length < kk * 2 + 3) return { highs, lows };
  for (let i = kk; i < bars.length - kk; i++) {
    const hVal = hi(bars[i]);
    const lVal = lo(bars[i]);
    let isHigh = true;
    let isLow = true;
    for (let j = 1; j <= kk; j++) {
      // Allow ties on the left so flat double-tops/bottoms still produce one confirmed pivot on the rightmost bar
      if (!(hVal >= hi(bars[i - j]) && hVal > hi(bars[i + j]))) isHigh = false;
      if (!(lVal <= lo(bars[i - j]) && lVal < lo(bars[i + j]))) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) highs.push({ idx: i, price: hVal, date: bars[i]?.date || null });
    if (isLow) lows.push({ idx: i, price: lVal, date: bars[i]?.date || null });
  }
  return { highs, lows };
}

/**
 * Detects confirmed fractal swing pivots on ASCENDING bars and classifies market structure.
 * Includes equal-band tolerance (default 1.5%) so flat 0.8-1.1% wiggles classify as EH/EL (RANGE)
 * rather than false HH/HL uptrends, plus optional macro structure (macroK = 8) on long series.
 */
export function detectSwingStructure(ascBars = [], { k = 3, equalTolerancePct = 1.5, macroK = 8 } = {}) {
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
    swingHighs: [],
    swingLows: [],
    macroLabel: null,
    macroHighSeq: null,
    macroLowSeq: null,
    macroSwingHigh: null,
    macroSwingLow: null,
  };
  const bars = Array.isArray(ascBars) ? ascBars.filter((b) => hi(b) !== null && lo(b) !== null) : [];
  const kk = Math.max(1, Math.trunc(k) || 3);
  const tol = Math.max(0, Number(equalTolerancePct) || 0);
  if (bars.length < kk * 2 + 3) return base;

  const { highs, lows } = extractFractalPivots(bars, kk);
  const out = {
    ...base,
    pivotCount: { highs: highs.length, lows: lows.length },
    swingHighs: highs.map((p) => ({ idx: p.idx, price: r2(p.price), date: p.date })),
    swingLows: lows.map((p) => ({ idx: p.idx, price: r2(p.price), date: p.date })),
  };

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

  out.highSeq = lastH && prevH ? classifySeq(lastH.price, prevH.price, tol, 'HH', 'LH', 'EH') : null;
  out.lowSeq = lastL && prevL ? classifySeq(lastL.price, prevL.price, tol, 'HL', 'LL', 'EL') : null;
  out.label = labelFromSeq(out.highSeq, out.lowSeq);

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

  // Macro / intermediate structure (larger fractal window) on multi-month histories
  const mk = Math.max(kk + 2, Math.trunc(macroK) || 8);
  if (bars.length >= mk * 2 + 10) {
    const macro = extractFractalPivots(bars, mk);
    const mLastH = macro.highs[macro.highs.length - 1] || null;
    const mPrevH = macro.highs[macro.highs.length - 2] || null;
    const mLastL = macro.lows[macro.lows.length - 1] || null;
    const mPrevL = macro.lows[macro.lows.length - 2] || null;
    const mHSeq = mLastH && mPrevH ? classifySeq(mLastH.price, mPrevH.price, Math.max(tol, 2.0), 'HH', 'LH', 'EH') : null;
    const mLSeq = mLastL && mPrevL ? classifySeq(mLastL.price, mPrevL.price, Math.max(tol, 2.0), 'HL', 'LL', 'EL') : null;
    if (mHSeq || mLSeq) {
      out.macroHighSeq = mHSeq;
      out.macroLowSeq = mLSeq;
      out.macroLabel = labelFromSeq(mHSeq, mLSeq);
      out.macroSwingHigh = mLastH ? r2(mLastH.price) : null;
      out.macroSwingLow = mLastL ? r2(mLastL.price) : null;
    }
  }

  const last = cl(bars[bars.length - 1]);
  if (last !== null) {
    if (out.lastSwingLow !== null && last < out.lastSwingLow) out.breakStatus = 'BROKEN_BELOW_SWING_LOW';
    else if (out.lastSwingHigh !== null && last > out.lastSwingHigh) out.breakStatus = 'BREAKOUT_ABOVE_SWING_HIGH';
    else if (out.lastSwingLow !== null || out.lastSwingHigh !== null) out.breakStatus = 'INSIDE_RANGE';
  }
  return out;
}

/**
 * Measures how far price has bounced (after a down-leg) or pulled back / broken out (after an up-leg),
 * with Fibonacci 38.2 / 50 / 61.8 retracement price levels of the last leg.
 */
export function computeBounceMetrics({ ltp, swing = {}, low52w = null } = {}) {
  const px = num(ltp);
  const l52 = num(low52w);
  const out = {
    legType: null,
    bouncePct: null,
    retracePct: null,
    extensionAboveHighPct: null,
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
  const inDowntrend = /DOWNTREND/.test(String(swing.label || '')) || /DOWNTREND/.test(String(swing.macroLabel || ''));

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
      out.fib382 = r2(sHigh - range * 0.382);
      out.fib500 = r2(sHigh - range * 0.5);
      out.fib618 = r2(sHigh - range * 0.618);

      if (px > sHigh) {
        out.retracePct = 0;
        out.extensionAboveHighPct = r1(((px - sHigh) / sHigh) * 100);
        out.label = 'BREAKOUT — above last swing high';
      } else {
        out.retracePct = r1(((sHigh - px) / range) * 100);
        const rp = out.retracePct;
        if (inDowntrend) {
          if (px < legLow) out.label = 'RELIEF BOUNCE FULLY ERASED — new lows';
          else if (rp > 61.8) out.label = 'RELIEF BOUNCE FAILING (>61.8% given back)';
          else if (rp >= 38.2) out.label = 'RELIEF BOUNCE FADING';
          else out.label = 'RELIEF BOUNCE HOLDING';
        } else if (rp < 38.2) out.label = 'SHALLOW PULLBACK (trend intact)';
        else if (rp <= 61.8) out.label = 'NORMAL PULLBACK (watch 50% level)';
        else out.label = 'DEEP PULLBACK (structure at risk)';
      }
    }
  }
  return out;
}

/**
 * Computes top Volume Profile High-Volume Nodes (HVNs) below and above LTP.
 */
export function computeVolumeProfileZones(ascBars = [], ltp = 0, { binPct = 0.015 } = {}) {
  const px = num(ltp);
  if (!Array.isArray(ascBars) || ascBars.length < 8 || !px || px <= 0) {
    return { supportHvns: [], resistanceHvns: [] };
  }
  const tail = ascBars.slice(-250);
  const binSize = Math.max(1, Math.round(px * binPct));
  const buckets = new Map();
  let totalVol = 0;

  for (const b of tail) {
    const h = hi(b);
    const l = lo(b);
    const c = cl(b);
    const v = vl(b);
    if (c === null || v <= 0) continue;
    const typical = ((h ?? c) + (l ?? c) + c) / 3;
    const bucketPx = Math.round(typical / binSize) * binSize;
    buckets.set(bucketPx, (buckets.get(bucketPx) || 0) + v);
    totalVol += v;
  }
  if (buckets.size === 0 || totalVol <= 0) return { supportHvns: [], resistanceHvns: [] };

  const entries = Array.from(buckets.entries())
    .map(([price, vol]) => ({ price, vol, sharePct: (vol / totalVol) * 100 }))
    .sort((a, b) => b.vol - a.vol);
  const avgBucketVol = totalVol / buckets.size;
  const significant = entries.filter((e) => e.vol >= avgBucketVol * 1.35);

  const pickSeparated = (list, limit = 3) => {
    const chosen = [];
    for (const item of list) {
      if (chosen.every((c) => Math.abs(c.price - item.price) / item.price > 0.035)) {
        chosen.push(item);
        if (chosen.length >= limit) break;
      }
    }
    return chosen;
  };

  return {
    supportHvns: pickSeparated(significant.filter((e) => e.price < px * 0.992), 3),
    resistanceHvns: pickSeparated(significant.filter((e) => e.price > px * 1.008), 3),
  };
}

/**
 * Generic confluence-zone clusterer used for both single stocks and the NEPSE index.
 * Groups evidence signals within +/- bandPct, ranks by independent factor-family count + touch density + proximity.
 */
function buildConfluenceZone(evidence = [], ltp, side, { bandPct = 0.02, minDistPct = 0.004, maxDistPct = 0.35 } = {}) {
  const px = num(ltp);
  if (!px || px <= 0 || !Array.isArray(evidence) || evidence.length === 0) return null;

  const filtered = evidence.filter((e) => {
    const p = num(e.price);
    if (!p || p <= 0) return false;
    const rel = (p - px) / px;
    if (side === 'SUPPORT') return rel <= -minDistPct && rel >= -maxDistPct;
    return rel >= minDistPct && rel <= maxDistPct;
  });
  if (filtered.length === 0) return null;

  // Deduplicate seed centers to evaluate
  const seeds = [];
  for (const item of filtered) {
    if (seeds.every((s) => Math.abs(s - item.price) / item.price > bandPct * 0.45)) {
      seeds.push(item.price);
    }
  }

  const zones = [];
  for (const center of seeds) {
    const members = filtered.filter((e) => Math.abs(e.price - center) / center <= bandPct);
    if (members.length === 0) continue;

    const familyBest = new Map();
    let touchCount = 0;
    let pivotHits = 0;
    let wickHits = 0;
    let wPriceSum = 0;
    let wTotal = 0;

    for (const m of members) {
      const w = Number(m.weight) || 1;
      wPriceSum += m.price * w;
      wTotal += w;
      if (m.isTouch) touchCount++;
      if (m.family === 'swing_low' || m.family === 'swing_high' || m.family === 'swing_pivot') pivotHits++;
      if (m.family === 'wick_dist') wickHits++;
      const prev = familyBest.get(m.family);
      if (!prev || w > prev.weight) familyBest.set(m.family, m);
    }

    const mid = wTotal > 0 ? wPriceSum / wTotal : center;
    const prices = members.map((m) => m.price);
    const rawLow = Math.min(...prices);
    const rawHigh = Math.max(...prices);
    // Keep narrow bands readable (+/- 0.8% min half-width on stocks, +/- 0.4% on index)
    const minHalf = mid * Math.min(0.008, bandPct * 0.4);
    const low = r1(Math.min(rawLow, mid - minHalf));
    const high = r1(Math.max(rawHigh, mid + minHalf));
    const distPct = r1(((mid - px) / px) * 100);
    const absDist = Math.abs(mid - px) / px;

    const confluenceCount = familyBest.size;
    // Build concise human-readable factor tags
    const factors = [];
    for (const [fam, item] of familyBest.entries()) {
      if ((fam === 'swing_low' || fam === 'swing_high' || fam === 'swing_pivot') && pivotHits >= 2) {
        factors.push(`${pivotHits}x ${fam === 'swing_low' ? 'swing lows' : fam === 'swing_high' ? 'swing highs' : 'pivots'}`);
      } else if (fam === 'wick_dist' && wickHits >= 2) {
        factors.push(`${wickHits}x high-vol rejections`);
      } else {
        factors.push(item.label);
      }
    }

    // Score emphasizes independent factor families, repeated touches, and practical trading proximity
    const familyScore = Array.from(familyBest.values()).reduce((s, x) => s + (Number(x.weight) || 1), 0);
    const multiTouchBonus = pivotHits >= 3 ? 1.5 : (pivotHits === 2 ? 0.9 : 0);
    const proximityBonus = absDist <= 0.12 ? 0.8 : (absDist <= 0.22 ? 0.35 : -0.3);
    const score = +(familyScore + multiTouchBonus + proximityBonus).toFixed(2);

    let strengthLabel = 'WEAK';
    if (confluenceCount >= 3 || (confluenceCount >= 2 && pivotHits >= 2)) strengthLabel = 'STRONG';
    else if (confluenceCount >= 2 || pivotHits >= 2) strengthLabel = 'MODERATE';

    zones.push({
      low,
      high,
      mid: r1(mid),
      distPct,
      strengthLabel,
      confluenceCount,
      touchCount,
      pivotHits,
      score,
      factors,
    });
  }

  zones.sort((a, b) => (b.score - a.score) || (b.confluenceCount - a.confluenceCount) || (Math.abs(a.distPct) - Math.abs(b.distPct)));
  const primary = zones[0] || null;
  if (!primary) return null;
  const secondary = zones.find((z) => Math.abs(z.mid - primary.mid) / primary.mid > bandPct * 2.2) || null;
  return { primary, secondary };
}

/**
 * Identifies Strong Support (Demand/Accumulation Floor) and Strong Distribution (Supply/Resistance Ceiling)
 * for an individual stock by clustering swing pivots, Volume Profile HVNs, broker buyer/seller cost basis,
 * Wyckoff high-volume upper-wick distribution candles, polarity flips, EMAs, 52W extremes, and live depth walls.
 */
export function computeStockKeyZones({
  ascBars = [],
  ltp = 0,
  swing = null,
  ema20 = null,
  ema50 = null,
  ema200 = null,
  low52w = null,
  high52w = null,
  avgBrokerBuyPrice = null,
  avgSellerPrice = null,
  vwap5D = null,
  vwap15D = null,
  vwap1M = null,
  pocPrice = null,
  supplyWall = null,
  topBuyers = [],
  topSellers = [],
} = {}) {
  const px = num(ltp);
  if (!px || px <= 0 || !Array.isArray(ascBars) || ascBars.length < 5) {
    return { strongSupport: null, secondarySupport: null, strongDistribution: null, secondaryDistribution: null };
  }

  const sw = swing && Array.isArray(swing.swingHighs) ? swing : detectSwingStructure(ascBars.slice(-260), { k: 3 });
  const { supportHvns, resistanceHvns } = computeVolumeProfileZones(ascBars, px, { binPct: 0.015 });

  const supportEv = [];
  const distEv = [];

  // 1. Confirmed Swing Pivots (support lows, distribution highs, plus polarity flips)
  for (const sl of sw.swingLows || []) {
    if (sl.price < px) supportEv.push({ price: sl.price, family: 'swing_low', label: 'swing low', weight: 1.4, isTouch: true });
    else if (sl.price > px) distEv.push({ price: sl.price, family: 'polarity_flip', label: 'broken support', weight: 1.3, isTouch: true });
  }
  for (const sh of sw.swingHighs || []) {
    if (sh.price > px) distEv.push({ price: sh.price, family: 'swing_high', label: 'swing high', weight: 1.4, isTouch: true });
    else if (sh.price < px) supportEv.push({ price: sh.price, family: 'polarity_flip', label: 'old resistance flip', weight: 1.3, isTouch: true });
  }

  // 2. Multi-Month Volume Profile High-Volume Nodes & 20D POC
  for (const hvn of supportHvns) {
    supportEv.push({ price: hvn.price, family: 'hvn', label: 'Vol HVN', weight: 1.5, isTouch: false });
  }
  for (const hvn of resistanceHvns) {
    distEv.push({ price: hvn.price, family: 'hvn', label: 'overhead HVN', weight: 1.5, isTouch: false });
  }
  const poc = num(pocPrice);
  if (poc && poc > 0) {
    if (poc < px) supportEv.push({ price: poc, family: 'hvn', label: '20D POC', weight: 1.3, isTouch: false });
    else if (poc > px) distEv.push({ price: poc, family: 'hvn', label: 'overhead POC', weight: 1.3, isTouch: false });
  }

  // 3. Institutional / Broker Cost Basis (NEPSE's unique floorsheet edge)
  const bCost = num(avgBrokerBuyPrice);
  if (bCost && bCost < px) supportEv.push({ price: bCost, family: 'broker_cost', label: `buyer cost Rs. ${bCost.toFixed(0)}`, weight: 1.6, isTouch: false });
  for (const [lbl, vVal] of [['5D VWAP', vwap5D], ['15D VWAP', vwap15D], ['1M VWAP', vwap1M]]) {
    const v = num(vVal);
    if (!v || v <= 0) continue;
    if (v < px) supportEv.push({ price: v, family: 'broker_cost', label: lbl, weight: 1.2, isTouch: false });
    else if (v > px) distEv.push({ price: v, family: 'broker_dist', label: `overhead ${lbl}`, weight: 1.1, isTouch: false });
  }
  if (Array.isArray(topBuyers) && topBuyers.length > 0) {
    const leadB = num(topBuyers[0]?.avg);
    if (leadB && leadB < px) supportEv.push({ price: leadB, family: 'broker_cost', label: `lead buyer Rs. ${leadB.toFixed(0)}`, weight: 1.4, isTouch: false });
  }

  const sCost = num(avgSellerPrice);
  if (sCost && sCost > px) {
    distEv.push({ price: sCost, family: 'broker_dist', label: `seller avg Rs. ${sCost.toFixed(0)}`, weight: 1.7, isTouch: false });
  }
  if (Array.isArray(topSellers) && topSellers.length > 0) {
    const leadS = num(topSellers[0]?.avg);
    if (leadS && leadS > px) distEv.push({ price: leadS, family: 'broker_dist', label: `lead seller Rs. ${leadS.toFixed(0)}`, weight: 1.5, isTouch: false });
  }

  // 4. Wyckoff High-Volume Upper-Wick Distribution Bars (last 120 sessions)
  const tail120 = ascBars.slice(-120);
  const avgVol = tail120.reduce((s, b) => s + vl(b), 0) / Math.max(1, tail120.length);
  if (avgVol > 0) {
    for (const b of tail120) {
      const h = hi(b); const l = lo(b); const c = cl(b); const o = op(b) ?? c; const v = vl(b);
      if (h === null || l === null || c === null || h <= l) continue;
      const range = h - l;
      const upperWickPct = (h - Math.max(o, c)) / range;
      const clv = (c - l) / range;
      if (v >= avgVol * 1.5 && (upperWickPct >= 0.35 || clv <= 0.35) && h > px) {
        distEv.push({ price: h, family: 'wick_dist', label: 'high-vol rejection', weight: 1.5, isTouch: true });
      }
      const lowerWickPct = (Math.min(o, c) - l) / range;
      if (v >= avgVol * 1.4 && lowerWickPct >= 0.38 && clv >= 0.6 && l < px) {
        supportEv.push({ price: l, family: 'absorption', label: 'high-vol absorption', weight: 1.4, isTouch: true });
      }
    }
  }

  // 5. Dynamic & Structural Anchors (50/200 EMA, 52W High/Low, Live TMS Ask Wall)
  for (const [lbl, val, wt] of [['50E', ema50, 1.1], ['200E', ema200, 1.3], ['52W Low', low52w, 1.3], ['52W High', high52w, 1.2]]) {
    const v = num(val);
    if (!v || v <= 0) continue;
    if (v < px && lbl !== '52W High') supportEv.push({ price: v, family: 'dynamic', label: lbl, weight: wt, isTouch: false });
    if (v > px && lbl !== '52W Low') distEv.push({ price: v, family: 'dynamic', label: lbl, weight: wt, isTouch: false });
  }
  const swWallPx = num(supplyWall?.price);
  if (swWallPx && swWallPx > px) {
    distEv.push({ price: swWallPx, family: 'orderbook', label: 'TMS ask wall', weight: 1.5, isTouch: false });
  }

  const supRes = buildConfluenceZone(supportEv, px, 'SUPPORT', { bandPct: 0.022, minDistPct: 0.005, maxDistPct: 0.30 })
    || buildConfluenceZone(supportEv, px, 'SUPPORT', { bandPct: 0.025, minDistPct: 0.003, maxDistPct: 0.55 });
  const distRes = buildConfluenceZone(distEv, px, 'RESISTANCE', { bandPct: 0.022, minDistPct: 0.005, maxDistPct: 0.35 })
    || buildConfluenceZone(distEv, px, 'RESISTANCE', { bandPct: 0.025, minDistPct: 0.003, maxDistPct: 0.65 });

  return {
    strongSupport: supRes?.primary || null,
    secondarySupport: supRes?.secondary || null,
    strongDistribution: distRes?.primary || null,
    secondaryDistribution: distRes?.secondary || null,
  };
}

/**
 * Computes NEPSE Index Strong Support & Strong Resistance zones + Market Structure (HH/HL/LH/LL)
 * from ascending NEPSE index OHLC series (260-500 sessions).
 */
export function computeNepseIndexLevels(idxSeries = []) {
  if (!Array.isArray(idxSeries) || idxSeries.length < 25) return null;
  const tail = idxSeries
    .slice(-500)
    .map((b) => {
      const c = num(b?.close ?? b?.closePrice);
      if (!c || c <= 0) return null;
      return {
        date: String(b?.date || '').slice(0, 10) || null,
        openPrice: num(b?.open ?? b?.openPrice) ?? c,
        highPrice: num(b?.high ?? b?.highPrice) ?? c,
        lowPrice: num(b?.low ?? b?.lowPrice) ?? c,
        closePrice: c,
        turnover: num(b?.turnover ?? b?.totalTurnover) ?? 0,
      };
    })
    .filter(Boolean);

  if (tail.length < 25) return null;
  const latest = tail[tail.length - 1];
  const close = latest.closePrice;
  const ascCloses = tail.map((b) => b.closePrice);
  const ema20 = computeSimpleEma(ascCloses, 20);
  const ema50 = computeSimpleEma(ascCloses, 50);
  const ema200 = computeSimpleEma(ascCloses, 200);

  const slice250 = tail.slice(-250);
  const high52w = r2(Math.max(...slice250.map((b) => b.highPrice)));
  const low52w = r2(Math.min(...slice250.map((b) => b.lowPrice)));

  const swing = detectSwingStructure(tail.slice(-300), { k: 5, equalTolerancePct: 1.0, macroK: 10 });
  const { supportHvns: idxSupHvns, resistanceHvns: idxResHvns } = computeVolumeProfileZones(slice250, close, { binPct: 0.01 });

  const supEv = [];
  const resEv = [];

  for (const hvn of idxSupHvns) {
    supEv.push({ price: hvn.price, family: 'hvn', label: 'Turnover HVN', weight: 1.4, isTouch: false });
  }
  for (const hvn of idxResHvns) {
    resEv.push({ price: hvn.price, family: 'hvn', label: 'Turnover HVN', weight: 1.4, isTouch: false });
  }

  for (const sl of swing.swingLows || []) {
    if (sl.price < close) supEv.push({ price: sl.price, family: 'swing_pivot', label: 'index swing low', weight: 1.5, isTouch: true });
    else if (sl.price > close) resEv.push({ price: sl.price, family: 'polarity_flip', label: 'broken index support', weight: 1.3, isTouch: true });
  }
  for (const sh of swing.swingHighs || []) {
    if (sh.price > close) resEv.push({ price: sh.price, family: 'swing_pivot', label: 'index swing high', weight: 1.5, isTouch: true });
    else if (sh.price < close) supEv.push({ price: sh.price, family: 'polarity_flip', label: 'old index resistance', weight: 1.3, isTouch: true });
  }

  for (const [lbl, val, wt] of [['20E', ema20, 0.9], ['50E', ema50, 1.2], ['200E', ema200, 1.5], ['52W Low', low52w, 1.4], ['52W High', high52w, 1.3]]) {
    const v = num(val);
    if (!v || v <= 0) continue;
    if (v < close && lbl !== '52W High') supEv.push({ price: v, family: 'dynamic', label: lbl, weight: wt, isTouch: false });
    if (v > close && lbl !== '52W Low') resEv.push({ price: v, family: 'dynamic', label: lbl, weight: wt, isTouch: false });
  }

  // NEPSE psychological 100-pt & 50-pt round levels within +/- 15% of index
  const minRound = Math.floor((close * 0.85) / 50) * 50;
  const maxRound = Math.ceil((close * 1.15) / 50) * 50;
  for (let lvl = minRound; lvl <= maxRound; lvl += 50) {
    if (lvl <= 0) continue;
    const isMajor100 = lvl % 100 === 0;
    const item = { price: lvl, family: 'psychological', label: `${lvl} round`, weight: isMajor100 ? 1.1 : 0.7, isTouch: false };
    if (lvl < close) supEv.push(item);
    else if (lvl > close) resEv.push(item);
  }

  const sup = buildConfluenceZone(supEv, close, 'SUPPORT', { bandPct: 0.012, minDistPct: 0.004, maxDistPct: 0.16 })
    || buildConfluenceZone(supEv, close, 'SUPPORT', { bandPct: 0.015, minDistPct: 0.002, maxDistPct: 0.30 });
  const res = buildConfluenceZone(resEv, close, 'RESISTANCE', { bandPct: 0.012, minDistPct: 0.004, maxDistPct: 0.16 })
    || buildConfluenceZone(resEv, close, 'RESISTANCE', { bandPct: 0.015, minDistPct: 0.002, maxDistPct: 0.30 });

  return {
    date: latest.date,
    close: r2(close),
    ema20,
    ema50,
    ema200,
    high52w,
    low52w,
    swing,
    strongSupport: sup?.primary || null,
    secondarySupport: sup?.secondary || null,
    strongResistance: res?.primary || null,
    secondaryResistance: res?.secondary || null,
  };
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
    return { label: 'UNVERIFIED (fundamentals MISSING)', emoji: '❔', score: 0, reasons: ['No EPS / book value / ROE in latest snapshot — verify quarterly PDF before investing.'] };
  }

  let score = 0;
  const reasons = [];
  if (eps !== null) {
    if (eps <= 0) { score -= 3; reasons.push(`Negative EPS (Rs. ${eps.toFixed(1)}) — loss-making; dividend unlikely`); }
    else reasons.push(`Positive EPS (Rs. ${eps.toFixed(1)})`);
  }
  if (pe !== null) {
    if (pe <= 15) { score += 1; reasons.push(`Modest P/E (${pe}x)`); }
    else if (pe > 40) { score -= 1; reasons.push(`Expensive P/E (${pe}x)`); }
    const med = num(sectorMedianPe);
    if (med !== null && med > 0) {
      if (pe < med * 0.8) { score += 1; reasons.push(`Below sector median P/E (${med.toFixed(1)}x)`); }
      else if (pe > med * 1.3) { score -= 1; reasons.push(`Above sector median P/E (${med.toFixed(1)}x)`); }
    }
  }
  if (pb !== null) {
    if (pb <= 1.5) { score += 1; reasons.push(`P/B ${pb}x near book`); }
    else if (pb > 3) { score -= 1; reasons.push(`Rich P/B (${pb}x vs book)`); }
  }
  if (roe !== null) {
    if (roe < 0) { score -= 2; reasons.push(`Negative ROE (${roe.toFixed(1)}%) — equity eroding`); }
    else if (roe >= 12) { score += 1; reasons.push(`Healthy ROE (${roe.toFixed(1)}%)`); }
    else if (roe < 5) { score -= 1; reasons.push(`Weak ROE (${roe.toFixed(1)}%)`); }
  }
  let bfiOk = 0;
  if (npl !== null) {
    if (npl > 5) { score -= 2; reasons.push(`High NPL (${npl.toFixed(1)}% > 5%)`); } else bfiOk++;
  }
  if (car !== null) {
    if (car < 11) { score -= 2; reasons.push(`Low CAR (${car.toFixed(1)}% < 11% NRB min)`); } else bfiOk++;
  }
  if (bfiOk === 2) { score += 1; reasons.push('NPL & CAR within NRB limits'); }
  if (isStale) { score -= 1; reasons.push('Quarterly report is stale — verify latest filing'); }

  let tag;
  if (eps !== null && eps <= 0) tag = { label: 'WEAK — LOSS-MAKING', emoji: '🔴' };
  else tag = bandLabel(score, [[3, 'STRONG', '🟢'], [1, 'FAIR', '🟡'], [-1, 'CAUTION', '🟠'], [-99, 'WEAK', '🔴']]);
  return { ...tag, score, reasons };
}

/**
 * Institutional broker-flow & liquidity verdict.
 * Incorporates 5D BCR3 spread, retention/churn, cost basis, volume, illiquidity, severe dumping, and 1D early-exit warnings.
 */
export function buildBrokerFlowVerdict({
  bcr3Spread = null,
  leadRetention5D = null,
  leadChurn20D = null,
  distFromBrokerPct = null,
  rvol = null,
  isIlliquid = false,
  isSevereDumping = false,
  isHighSellConc = false,
  flowVelocity = null,
} = {}) {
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
    if (spread >= 10) { score += 2; reasons.push(`Top-3 buyers lead sellers by +${spread}%`); }
    else if (spread >= 3) { score += 1; reasons.push(`Mild buyer edge (+${spread}%)`); }
    else if (spread <= -10) { score -= 2; reasons.push(`Top-3 sellers outweigh buyers (${spread}%)`); }
    else if (spread <= -3) { score -= 1; reasons.push(`Mild seller edge (${spread}%)`); }
  }
  if (ret5 !== null) {
    if (ret5 >= 70) { score += 1; reasons.push(`High 5D retention (${ret5}%) — real holding`); }
    else if (ret5 < 40) { score -= 1; reasons.push(`Low 5D retention (${ret5}%) — flipping`); }
  }
  if (churn20 !== null && churn20 > 50) { score -= 1; reasons.push(`High 20D churn (${churn20}%) — wash-trade risk`); }
  if (dist !== null && dist <= -5) { score -= 1; reasons.push(`Price ${Math.abs(dist)}% below buyer cost — trapped supply`); }
  if (rv !== null && rv >= 1.5 && score > 0) { score += 1; reasons.push(`Volume ${rv}x avg confirms flow`); }
  if (flowVelocity?.status === 'EARLY_EXIT_WARNING' || flowVelocity?.leadFlippedSeller) {
    score -= 2;
    reasons.push('Lead 5D buyer flipped seller today (early exit warning)');
  } else if (flowVelocity?.status === 'ACCELERATING' && score > 0) {
    score += 1;
    reasons.push('1D buying velocity accelerating vs 5D');
  }
  if (isSevereDumping) { score -= 2; reasons.push('Net selling pressure dominates top desks'); }
  if (isHighSellConc) { score -= 1; reasons.push('Heavy top-3 seller concentration (>=55%)'); }
  if (isIlliquid) { score -= 2; reasons.push('Illiquid — exit risk; flow less reliable'); }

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
 * Price-context verdict combining primary + recent HH/HL/LH/LL structure, EMA stack, RSI, RS, and zone proximity.
 * Informational only — never emits BUY/SELL.
 */
export function buildPriceContextVerdict({
  ltp,
  ema20 = null,
  ema50 = null,
  ema200 = null,
  rsi14 = null,
  rsVsNepse20Pct = null,
  swing = null,
  bounce = null,
  keyZones = null,
} = {}) {
  const px = num(ltp);
  if (px === null || px <= 0) return { label: 'UNVERIFIED (price MISSING)', emoji: '❔', score: 0, reasons: [] };
  let score = 0;
  const reasons = [];
  const sl = String(swing?.label || '');
  const ml = String(swing?.macroLabel || '');

  if (/UPTREND/.test(sl)) { score += 2; reasons.push('Recent structure: HH + HL'); }
  else if (/DOWNTREND/.test(sl)) { score -= 2; reasons.push('Recent structure: LH + LL'); }
  else if (/CONTRACTING/.test(sl)) reasons.push('Contracting coil (LH + HL) — breakout pending');
  else if (/EXPANDING/.test(sl)) reasons.push('Expanding range (HH + LL) — volatile');
  else if (/RANGE/.test(sl)) reasons.push(`Sideways ${sl}`);

  if (/DOWNTREND/.test(ml) && !/DOWNTREND/.test(sl)) {
    score -= 2;
    reasons.push('Primary macro trend still DOWNTREND (LH + LL)');
  } else if (/UPTREND/.test(ml) && !/UPTREND/.test(sl)) {
    score += 1;
    reasons.push('Primary macro trend UPTREND (HH + HL)');
  }

  const e20 = num(ema20); const e50 = num(ema50); const e200 = num(ema200);
  if (e20 !== null) { score += px > e20 ? 1 : -1; reasons.push(px > e20 ? 'Above 20E' : 'Below 20E'); }
  if (e50 !== null) { score += px > e50 ? 1 : -1; reasons.push(px > e50 ? 'Above 50E' : 'Below 50E'); }
  if (e200 !== null) { score += px > e200 ? 1 : -1; reasons.push(px > e200 ? 'Above 200E' : 'Below 200E'); }

  const rsi = num(rsi14);
  if (rsi !== null && rsi >= 75) { score -= 1; reasons.push(`RSI ${rsi} overbought`); }
  const rs = num(rsVsNepse20Pct);
  if (rs !== null) {
    if (rs >= 3) { score += 1; reasons.push(`Outperforming NEPSE (+${rs}% 20D)`); }
    else if (rs <= -5) { score -= 1; reasons.push(`Lagging NEPSE (${rs}% 20D)`); }
  }
  if (swing?.breakStatus === 'BROKEN_BELOW_SWING_LOW') { score -= 1; reasons.push('Closed below swing support'); }
  else if (swing?.breakStatus === 'BREAKOUT_ABOVE_SWING_HIGH') { score += 1; reasons.push('Closed above swing resistance'); }

  const sup = keyZones?.strongSupport;
  const dist = keyZones?.strongDistribution;
  if (sup && Math.abs(sup.distPct) <= 3.5 && sup.strengthLabel !== 'WEAK') {
    reasons.push(`Near ${sup.strengthLabel.toLowerCase()} support (Rs. ${sup.low}–${sup.high})`);
  }
  if (dist && Math.abs(dist.distPct) <= 3.5 && dist.strengthLabel !== 'WEAK') {
    reasons.push(`At overhead ${dist.strengthLabel.toLowerCase()} distribution (Rs. ${dist.low}–${dist.high})`);
  }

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
    reasons.push(`RSI ${rsi} oversold: relief bounce possible, trend still down until HL forms`);
  }
  return { ...tag, score, reasons };
}
