/**
 * src/utils/depthDecisionEngine.js
 *
 * EMPIRICALLY CALIBRATED NEPSE MARKET DEPTH EXECUTION & POSITION DECISION ENGINE
 *
 * Combines 4 empirically verified NEPSE pillars:
 *  1. Live Top-5 Executable Level-2 Order Book Microstructure
 *     (Top-5 OBIR vs Deep-Book Illusion, Single-Order Spoof/Cap Walls, Wall-Pull Velocity, Signed CVD)
 *  2. Multi-Horizon Institutional Broker Flow (5D, 15D, 1M / 30D + 15D Operator VWAP Floor)
 *  3. Proven NEPSE Trend & Structure Factors
 *     (VCP ATR5/ATR20 Squeeze, HH/HL vs LH/LL Structure, Clean Overhead <= -25% off High,
 *      CMF-20 Closing Strength, ADX > 40 Exhaustion Trim, 10D Low + 5D Dist + CMF < 0 Full Exit)
 *  4. User Position Awareness (Fresh Entry vs Holder at WACC, NEPSE Statutory Fees & Short/Long CGT,
 *     Top-5 Exit Slippage Warning, T+2 Settlement & Closing-Basis Stop-Loss)
 */

import { isPureNepseEquity } from './nepseEquityFilter.js';
import { calculateSellDetails, NEPSE_CIRCUIT_LIMIT_PCT } from './calculations.js';

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function round1(v) {
  return Math.round(num(v, 0) * 10) / 10;
}

function round2(v) {
  return Math.round(num(v, 0) * 100) / 100;
}

function normalizeBookLevels(list = []) {
  if (!Array.isArray(list)) return [];
  return list
    .map((lvl) => {
      const price = num(lvl?.price ?? lvl?.rate ?? lvl?.orderBookOrderPrice, 0);
      const quantity = Math.round(num(lvl?.quantity ?? lvl?.qty, 0));
      const orders = Math.max(1, Math.round(num(lvl?.orders ?? lvl?.orderCount ?? lvl?.numberOfOrders, 1)));
      return { price, quantity, orders };
    })
    .filter((lvl) => lvl.price > 0 && lvl.quantity > 0);
}

/**
 * Reads user's portfolio holding for a given symbol from localStorage safely.
 */
export function readPortfolioHoldingForSymbol(symbol) {
  const empty = { isHolding: false, kitta: 0, wacc: 0, holdingPeriod: 'SHORT_TERM', source: 'none' };
  const cleanSym = String(symbol || '').toUpperCase().trim();
  if (!cleanSym || typeof localStorage === 'undefined') return empty;

  const keys = ['nepse_portfolio_holdings', 'nepse_portfolio', 'nepse_portfolio_v1'];
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.holdings) ? parsed.holdings : (Array.isArray(parsed?.items) ? parsed.items : []));
      const matches = list.filter((h) => String(h?.symbol || h?.scrip || '').toUpperCase().trim() === cleanSym);
      if (matches.length > 0) {
        let totalKitta = 0;
        let totalCost = 0;
        let oldestBuyTs = Infinity;
        for (const h of matches) {
          const qty = num(h?.quantity ?? h?.units ?? h?.kitta ?? h?.shares, 0);
          const rate = num(h?.wacc ?? h?.buyPrice ?? h?.avgPrice ?? h?.costPrice ?? h?.price, 0);
          if (qty > 0) {
            totalKitta += qty;
            totalCost += qty * rate;
            const buyDate = h?.purchaseDate || h?.buyDate || h?.date || h?.addedAt;
            if (buyDate) {
              const ts = Date.parse(buyDate);
              if (Number.isFinite(ts) && ts < oldestBuyTs) oldestBuyTs = ts;
            }
          }
        }
        if (totalKitta > 0) {
          const daysHeld = Number.isFinite(oldestBuyTs) ? (Date.now() - oldestBuyTs) / 86400000 : 0;
          return {
            isHolding: true,
            kitta: Math.round(totalKitta),
            wacc: totalCost > 0 ? round2(totalCost / totalKitta) : 0,
            holdingPeriod: daysHeld >= 365 ? 'LONG_TERM' : 'SHORT_TERM',
            source: key,
          };
        }
      }
    } catch (_) {}
  }
  return empty;
}

/**
 * Pillar 1: Live Top-5 Executable Level-2 Microstructure & Anti-Spoofing Analysis.
 */
export function analyzeOrderBookMicrostructure({
  marketDepth = null,
  floorsheet = [],
  depthHistory = [],
  ltp = 0,
} = {}) {
  const bids = normalizeBookLevels(marketDepth?.bids || marketDepth?.buyMarketDepthList || []);
  const asks = normalizeBookLevels(marketDepth?.asks || marketDepth?.sellMarketDepthList || []);
  const top5Bids = bids.slice(0, 5);
  const top5Asks = asks.slice(0, 5);

  const bestBid = top5Bids[0]?.price || 0;
  const bestAsk = top5Asks[0]?.price || 0;
  const resolvedLtp = num(ltp, 0) || num(marketDepth?.ltp, 0) || (bestBid > 0 && bestAsk > 0 ? round1((bestBid + bestAsk) / 2) : (bestBid || bestAsk));
  const midPrice = bestBid > 0 && bestAsk > 0 ? round2((bestBid + bestAsk) / 2) : resolvedLtp;
  const spread = bestBid > 0 && bestAsk > 0 ? round2(Math.max(0, bestAsk - bestBid)) : 0;
  const spreadPct = bestBid > 0 && spread > 0 ? round2((spread / bestBid) * 100) : 0;

  const top5BidQty = top5Bids.reduce((s, b) => s + b.quantity, 0);
  const top5AskQty = top5Asks.reduce((s, a) => s + a.quantity, 0);
  const top5Total = top5BidQty + top5AskQty;
  const top5Obir = top5Total > 0 ? round2((top5BidQty - top5AskQty) / top5Total) : 0;

  // Weighted Near-Touch Imbalance (L0: 3x, L1: 2x, L2-L4: 0.5x)
  const weights = [3, 2, 0.5, 0.5, 0.5];
  const wBid = top5Bids.reduce((s, b, i) => s + b.quantity * (weights[i] || 0.5), 0);
  const wAsk = top5Asks.reduce((s, a, i) => s + a.quantity * (weights[i] || 0.5), 0);
  const touchObir = (wBid + wAsk) > 0 ? round2((wBid - wAsk) / (wBid + wAsk)) : 0;

  const top2BidQty = top5Bids.slice(0, 2).reduce((s, b) => s + b.quantity, 0);
  const top2AskQty = top5Asks.slice(0, 2).reduce((s, a) => s + a.quantity, 0);

  // Microprice weights opposite-side L0 liquidity
  const l0BidQty = top5Bids[0]?.quantity || 0;
  const l0AskQty = top5Asks[0]?.quantity || 0;
  const microPrice = (bestBid > 0 && bestAsk > 0 && (l0BidQty + l0AskQty) > 0)
    ? round2(((bestBid * l0AskQty) + (bestAsk * l0BidQty)) / (l0BidQty + l0AskQty))
    : midPrice;

  const totalBidQty = Math.max(top5BidQty, Math.round(num(marketDepth?.totalBidQty ?? marketDepth?.totalBuyQty, top5BidQty)));
  const totalAskQty = Math.max(top5AskQty, Math.round(num(marketDepth?.totalAskQty ?? marketDepth?.totalSellQty, top5AskQty)));
  const rawTotal = totalBidQty + totalAskQty;
  const rawObir = rawTotal > 0 ? round2((totalBidQty - totalAskQty) / rawTotal) : 0;

  const deepBidIllusionPct = totalBidQty > 0 ? round1(((totalBidQty - top5BidQty) / totalBidQty) * 100) : 0;
  const deepAskIllusionPct = totalAskQty > 0 ? round1(((totalAskQty - top5AskQty) / totalAskQty) * 100) : 0;
  const isRawObirInverted = Boolean(
    top5Total > 0 && rawTotal > 0 &&
    ((rawObir >= 0.2 && top5Obir <= -0.15) || (rawObir <= -0.2 && top5Obir >= 0.15))
  );

  // Concentrated Single-Order / Operator Walls vs Organic Multi-Order Floors
  const bidWalls = top5Bids
    .map((b, idx) => ({ ...b, level: idx, avgPerOrder: Math.round(b.quantity / b.orders) }))
    .filter((b) => (b.quantity >= 2000 && b.orders <= 2) || (b.quantity >= 5000 && b.orders <= 3));
  const askWalls = top5Asks
    .map((a, idx) => ({ ...a, level: idx, avgPerOrder: Math.round(a.quantity / a.orders) }))
    .filter((a) => (a.quantity >= 2000 && a.orders <= 2) || (a.quantity >= 5000 && a.orders <= 3));

  const organicBidCandidates = top5Bids.filter((b) => b.orders >= 5 && b.quantity >= 500);
  const organicBidSupport = organicBidCandidates.length > 0
    ? organicBidCandidates.sort((a, b) => b.quantity - a.quantity)[0]
    : (top5Bids[0] || null);

  const organicAskCandidates = top5Asks.filter((a) => a.orders >= 5 && a.quantity >= 500);
  const organicAskResistance = organicAskCandidates.length > 0
    ? organicAskCandidates.sort((a, b) => b.quantity - a.quantity)[0]
    : (top5Asks[0] || null);

  // Rolling Depth History: Wall-Pull Spoof Detector
  let wallPulledWarning = false;
  let wallPulledDetails = null;
  if (Array.isArray(depthHistory) && depthHistory.length > 0 && top5Bids.length > 0) {
    const nowMs = Date.now();
    const recentSnaps = depthHistory.filter((s) => !s?.ts || (nowMs - s.ts) <= 180 * 1000);
    for (const snap of recentSnaps) {
      const prevBids = normalizeBookLevels(snap?.bids || []).slice(0, 5);
      for (const pb of prevBids) {
        if (pb.quantity >= 3000 && pb.orders <= 3) {
          const currMatch = top5Bids.find((cb) => Math.abs(cb.price - pb.price) < 0.05);
          const currQty = currMatch ? currMatch.quantity : 0;
          // If wall dropped >= 60% without LTP falling through it
          if (currQty <= pb.quantity * 0.4 && resolvedLtp >= pb.price) {
            wallPulledWarning = true;
            wallPulledDetails = `Large bid wall at Rs. ${pb.price} shrank ${pb.quantity.toLocaleString()} → ${currQty.toLocaleString()} kitta`;
            break;
          }
        }
      }
      if (wallPulledWarning) break;
    }
  }

  // Signed Intraday Aggressor CVD (Quote Rule when both Bid & Ask live; explicit aggressor_side or Tick Rule when closed/synthetic)
  let buyAggQty = 0;
  let sellAggQty = 0;
  let totalTapeQty = 0;
  let prevTradeRate = 0;
  const useQuoteRule = bestBid > 0 && bestAsk > 0 && !marketDepth?.isOffMarket && !marketDepth?.isSynthetic;
  const fsList = Array.isArray(floorsheet) ? floorsheet : [];
  for (let i = fsList.length - 1; i >= 0; i--) {
    const t = fsList[i];
    const qty = num(t?.qty ?? t?.quantity ?? t?.kitta ?? t?.contractQuantity, 0);
    const rate = num(t?.rate ?? t?.price ?? t?.contractRate, 0);
    if (qty <= 0 || rate <= 0) continue;
    totalTapeQty += qty;
    const explicitSide = String(t?.aggressor_side || t?.aggressorSide || t?.side || t?.takerSide || '').toUpperCase();
    if (useQuoteRule && rate >= bestAsk) {
      buyAggQty += qty;
    } else if (useQuoteRule && rate <= bestBid) {
      sellAggQty += qty;
    } else if (useQuoteRule && midPrice > 0) {
      if (rate > midPrice) buyAggQty += qty;
      else if (rate < midPrice) sellAggQty += qty;
      else if (prevTradeRate > 0) {
        if (rate > prevTradeRate) buyAggQty += qty;
        else if (rate < prevTradeRate) sellAggQty += qty;
      }
    } else if (explicitSide === 'BUY') {
      buyAggQty += qty;
    } else if (explicitSide === 'SELL') {
      sellAggQty += qty;
    } else if (prevTradeRate > 0) {
      if (rate > prevTradeRate) buyAggQty += qty;
      else if (rate < prevTradeRate) sellAggQty += qty;
    }
    prevTradeRate = rate;
  }
  const netCvdQty = buyAggQty - sellAggQty;
  const cvdPct = totalTapeQty > 0 ? round1((netCvdQty / totalTapeQty) * 100) : 0;

  const hasLiveBook = !marketDepth?.isOffMarket && !marketDepth?.isUnavailable && !marketDepth?.isSynthetic && (top5Bids.length > 0 || top5Asks.length > 0);
  const isCircuitLockedUp = Boolean(hasLiveBook && top5Bids.length > 0 && top5Asks.length === 0);
  const isCircuitLockedDown = Boolean(hasLiveBook && top5Asks.length > 0 && top5Bids.length === 0);
  const isWideSpread = spreadPct > 1.5;

  // Smart Limit Bid / Sell Execution Prices
  const tickSize = resolvedLtp >= 500 ? 0.5 : 0.1;
  let recommendedLimitBid = bestBid || resolvedLtp;
  if (organicBidSupport && organicBidSupport.price > 0) {
    const aboveFloor = round1(organicBidSupport.price + tickSize);
    recommendedLimitBid = bestAsk > 0 ? Math.min(aboveFloor, round1(bestAsk - tickSize)) : aboveFloor;
    if (bestBid > 0 && recommendedLimitBid < bestBid && (bestBid - organicBidSupport.price) / bestBid <= 0.012) {
      recommendedLimitBid = round1(organicBidSupport.price + tickSize);
    }
  }
  const recommendedLimitSell = bestBid > 0
    ? (organicAskResistance && organicAskResistance.price > bestBid ? round1(organicAskResistance.price - tickSize) : bestBid)
    : resolvedLtp;

  return {
    hasLiveBook,
    isOffMarket: Boolean(marketDepth?.isOffMarket),
    isUnavailable: Boolean(marketDepth?.isUnavailable || (!top5Bids.length && !top5Asks.length)),
    bestBid,
    bestAsk,
    resolvedLtp,
    midPrice,
    microPrice,
    spread,
    spreadPct,
    top5BidQty,
    top5AskQty,
    top5Obir,
    top2BidQty,
    top2AskQty,
    touchObir,
    totalBidQty,
    totalAskQty,
    rawObir,
    deepBidIllusionPct,
    deepAskIllusionPct,
    isRawObirInverted,
    bidWalls,
    askWalls,
    organicBidSupport,
    organicAskResistance,
    wallPulledWarning,
    wallPulledDetails,
    signedCvd: {
      buyQty: Math.round(buyAggQty),
      sellQty: Math.round(sellAggQty),
      netQty: Math.round(netCvdQty),
      totalQty: Math.round(totalTapeQty),
      cvdPct,
    },
    isCircuitLockedUp,
    isCircuitLockedDown,
    isWideSpread,
    recommendedLimitBid: round1(recommendedLimitBid),
    recommendedLimitSell: round1(recommendedLimitSell),
  };
}

/**
 * Pillar 3: Empirically Verified NEPSE Trend & Structural Metrics.
 */
export function computeTrendStructureMetrics(rawCandles = [], currentLtp = 0, stockMeta = {}) {
  const candles = Array.isArray(rawCandles)
    ? rawCandles
        .map((c) => ({
          date: String(c?.date || c?.trade_date || c?.time || '').slice(0, 10),
          o: num(c?.open ?? c?.open_price ?? c?.o, num(c?.close ?? c?.c, 0)),
          h: num(c?.high ?? c?.high_price ?? c?.h, num(c?.close ?? c?.c, 0)),
          l: num(c?.low ?? c?.low_price ?? c?.l, num(c?.close ?? c?.c, 0)),
          c: num(c?.close ?? c?.close_price ?? c?.c ?? c?.ltp, 0),
          v: num(c?.volume ?? c?.total_volume ?? c?.v, 0),
        }))
        .filter((c) => c.c > 0)
        .sort((a, b) => a.date.localeCompare(b.date))
    : [];

  if (candles.length < 15) {
    return {
      ready: false,
      candleCount: candles.length,
      close: num(currentLtp, candles[candles.length - 1]?.c || 0),
      ema20: 0,
      ema50: 0,
      rsi14: 50,
      rvol: 1,
      sp10: 0,
      atr5: 0,
      atr20: 0,
      atrRatio: 1,
      isVcpSqueeze: false,
      isVolExpansion: false,
      adx14: 0,
      plusDi: 0,
      minusDi: 0,
      isAdxExhausted: false,
      cmf20: 0,
      vwap20: 0,
      lo10: 0,
      broke10DLow: false,
      structure: 'CONSOLIDATING',
      high180: 0,
      pctFromHigh180: 0,
      isCleanOverhead: true,
      isDeepOverheadTrap: false,
      dayChangePct: num(stockMeta?.pChange, 0),
      clv: 0.5,
      candleSignal: null,
    };
  }

  // Merge live LTP into latest bar if meaningfully updated
  const series = candles.map((c) => ({ ...c }));
  const livePx = num(currentLtp, 0);
  if (livePx > 0) {
    const last = series[series.length - 1];
    last.c = livePx;
    last.h = Math.max(last.h, livePx);
    last.l = Math.min(last.l, livePx);
  }

  const n = series.length;
  let ema20 = series[0].c;
  let ema50 = series[0].c;
  let avgGain = 0;
  let avgLoss = 0;
  const trs = [];
  const plusDMs = [];
  const minusDMs = [];
  const mfvs = [];
  const vols = [];

  for (let i = 0; i < n; i++) {
    const r = series[i];
    const prev = i > 0 ? series[i - 1] : r;
    if (i > 0) {
      ema20 = r.c * (2 / 21) + ema20 * (19 / 21);
      ema50 = r.c * (2 / 51) + ema50 * (49 / 51);
      const diff = r.c - prev.c;
      const g = Math.max(0, diff);
      const l = Math.max(0, -diff);
      if (i <= 14) {
        avgGain += g / 14;
        avgLoss += l / 14;
      } else {
        avgGain = (avgGain * 13 + g) / 14;
        avgLoss = (avgLoss * 13 + l) / 14;
      }
    }
    const tr = Math.max(r.h - r.l, Math.abs(r.h - prev.c), Math.abs(r.l - prev.c));
    const up = r.h - prev.h;
    const dn = prev.l - r.l;
    trs.push(tr);
    plusDMs.push(up > dn && up > 0 ? up : 0);
    minusDMs.push(dn > up && dn > 0 ? dn : 0);

    const rng = Math.max(0.001, r.h - r.l);
    const mfm = ((r.c - r.l) - (r.h - r.c)) / rng;
    mfvs.push(mfm * r.v);
    vols.push(r.v);
  }

  const last = series[n - 1];
  const prev = series[n - 2] || last;
  const rsi14 = avgLoss === 0 ? 100 : round1(100 - 100 / (1 + avgGain / avgLoss));

  const atr5 = trs.slice(-5).reduce((a, b) => a + b, 0) / Math.min(5, trs.length);
  const atr20 = trs.slice(-20).reduce((a, b) => a + b, 0) / Math.min(20, trs.length);
  const atrRatio = atr20 > 0 ? round2(atr5 / atr20) : 1;

  // True 14-period Wilder-smoothed +DI, -DI, and ADX (BUG-MD2: replaces unsmoothed single-window DX)
  const adxPeriod = 14;
  let plusDi = 0;
  let minusDi = 0;
  let adx14 = 0;
  if (trs.length > adxPeriod) {
    let smTR = 0;
    let smPlus = 0;
    let smMinus = 0;
    for (let i = 1; i <= adxPeriod; i++) {
      smTR += trs[i];
      smPlus += plusDMs[i];
      smMinus += minusDMs[i];
    }
    const dxSeries = [];
    for (let i = adxPeriod; i < trs.length; i++) {
      if (i > adxPeriod) {
        smTR = smTR - (smTR / adxPeriod) + trs[i];
        smPlus = smPlus - (smPlus / adxPeriod) + plusDMs[i];
        smMinus = smMinus - (smMinus / adxPeriod) + minusDMs[i];
      }
      const pdi = smTR > 0 ? (smPlus / smTR) * 100 : 0;
      const mdi = smTR > 0 ? (smMinus / smTR) * 100 : 0;
      const dx = (pdi + mdi) > 0 ? (Math.abs(pdi - mdi) / (pdi + mdi)) * 100 : 0;
      dxSeries.push(dx);
      plusDi = pdi;
      minusDi = mdi;
    }
    plusDi = round1(plusDi);
    minusDi = round1(minusDi);
    if (dxSeries.length >= adxPeriod) {
      let smAdx = dxSeries.slice(0, adxPeriod).reduce((a, b) => a + b, 0) / adxPeriod;
      for (let j = adxPeriod; j < dxSeries.length; j++) {
        smAdx = ((smAdx * (adxPeriod - 1)) + dxSeries[j]) / adxPeriod;
      }
      adx14 = round1(smAdx);
    } else if (dxSeries.length > 0) {
      adx14 = round1(dxSeries.reduce((a, b) => a + b, 0) / dxSeries.length);
    }
  }

  const sumVol20 = vols.slice(-20).reduce((a, b) => a + b, 0);
  const cmf20 = sumVol20 > 0 ? round2(mfvs.slice(-20).reduce((a, b) => a + b, 0) / sumVol20) : 0;

  const prev20Slice = series.slice(Math.max(0, n - 21), Math.max(1, n - 1));
  const avgVol20 = prev20Slice.reduce((s, x) => s + x.v, 0) / Math.max(1, prev20Slice.length);
  const currentVol = num(stockMeta?.volume, last.v);
  const rvol = avgVol20 > 0 ? round2(currentVol / avgVol20) : 1;

  const win10Prior = series.slice(Math.max(0, n - 11), n - 1);
  const hi10 = win10Prior.length ? Math.max(...win10Prior.map((x) => x.h)) : last.h;
  const lo10 = win10Prior.length ? Math.min(...win10Prior.map((x) => x.l)) : last.l;
  const sp10 = lo10 > 0 ? round1(((hi10 - lo10) / lo10) * 100) : 0;
  const broke10DLow = last.c < lo10;

  // 20D Anchored VWAP
  const win20 = series.slice(-20);
  let vwAmt = 0;
  let vwVol = 0;
  for (const bar of win20) {
    vwAmt += ((bar.h + bar.l + bar.c) / 3) * bar.v;
    vwVol += bar.v;
  }
  const vwap20 = vwVol > 0 ? round1(vwAmt / vwVol) : last.c;

  // Market Structure (HH/HL vs LH/LL across two 15D swing windows)
  let structure = 'CONSOLIDATING';
  if (n >= 31) {
    const prevHalf = series.slice(n - 31, n - 15);
    const currHalf = series.slice(n - 15, n);
    const hiPrev = Math.max(...prevHalf.map((x) => x.h));
    const loPrev = Math.min(...prevHalf.map((x) => x.l));
    const hiCurr = Math.max(...currHalf.map((x) => x.h));
    const loCurr = Math.min(...currHalf.map((x) => x.l));
    if (hiCurr > hiPrev && loCurr > loPrev) structure = 'HH_HL';
    else if (hiCurr < hiPrev && loCurr < loPrev && (last.c < ema50 || (last.c < ema20 && ema20 <= ema50))) structure = 'LH_LL';
  }

  const lookLong = series.slice(Math.max(0, n - 180));
  const high180 = Math.max(...lookLong.map((x) => x.h));
  const pctFromHigh180 = high180 > 0 ? round1(((last.c - high180) / high180) * 100) : 0;

  const dayChangePct = stockMeta?.pChange != null
    ? round2(num(stockMeta.pChange, 0))
    : (prev.c > 0 ? round2(((last.c - prev.c) / prev.c) * 100) : 0);
  const clv = round2((last.c - last.l) / Math.max(0.01, last.h - last.l));

  // Key candlestick signals
  const body = last.c - last.o;
  const upperWick = last.h - Math.max(last.o, last.c);
  const lowerWick = Math.min(last.o, last.c) - last.l;
  let candleSignal = null;
  if (lowerWick >= Math.abs(body) * 2 && upperWick <= Math.abs(body) * 0.6 && clv >= 0.65) {
    candleSignal = { type: 'bullish', name: 'Hammer' };
  } else if (body > 0 && prev.c < prev.o && last.o <= prev.c && last.c >= prev.o) {
    candleSignal = { type: 'bullish', name: 'Bullish Engulfing' };
  } else if (upperWick >= Math.abs(body) * 2 && lowerWick <= Math.abs(body) * 0.6 && clv <= 0.35) {
    candleSignal = { type: 'bearish', name: 'Shooting Star' };
  } else if (body < 0 && prev.c > prev.o && last.o >= prev.c && last.c <= prev.o) {
    candleSignal = { type: 'bearish', name: 'Bearish Engulfing' };
  }

  return {
    ready: true,
    candleCount: n,
    close: round1(last.c),
    ema20: round1(ema20),
    ema50: round1(ema50),
    rsi14,
    rvol,
    sp10,
    atr5: round2(atr5),
    atr20: round2(atr20),
    atrRatio,
    isVcpSqueeze: atrRatio <= 0.85,
    isVolExpansion: atrRatio >= 1.35,
    adx14,
    plusDi,
    minusDi,
    isAdxExhausted: adx14 > 40 && plusDi > minusDi,
    cmf20,
    vwap20,
    lo10: round1(lo10),
    broke10DLow,
    structure,
    high180: round1(high180),
    pctFromHigh180,
    isCleanOverhead: pctFromHigh180 >= -25,
    isDeepOverheadTrap: pctFromHigh180 <= -30,
    dayChangePct,
    clv,
    candleSignal,
  };
}

function summarizeBrokerHorizon(ba) {
  if (!ba) return { available: false, status: 'UNKNOWN', netFlowPct: 0, bcr3: 0, scr3: 0, retentionPct: 0, opVwap: 0 };
  const bcr3 = num(ba.bcr3BuyPct ?? ba.grossBuyConcentrationPct, 0);
  const scr3 = num(ba.bcr3SellPct ?? ba.scr3SellPct ?? ba.grossSellConcentrationPct, 0);
  const netFlowPct = num(ba.smartMoneyNetFlowPct, bcr3 - scr3);

  // Derive top-3 gross buyer retention if not directly present
  let retentionPct = num(ba.top3RetentionPct ?? ba.grossTop3Ret15D ?? ba.netRetention10D, 0);
  if (retentionPct <= 0) {
    const topBuyers = Array.isArray(ba.topBuyers) && ba.topBuyers.length ? ba.topBuyers : (ba.topAccumulators || []);
    if (topBuyers.length > 0) {
      const top3 = topBuyers.slice(0, 3);
      const gb = top3.reduce((s, b) => s + num(b.buyQty ?? b.buyVol ?? b.volume, 0), 0);
      const gs = top3.reduce((s, b) => s + num(b.sellQty ?? b.sellVol, 0), 0);
      if (gb > 0) retentionPct = round1(((gb - gs) / gb) * 100);
    }
  }

  let opVwap = num(ba.avgBuyingPrice ?? ba.avgAccumulatorBuyPrice ?? ba.marketVWAP, 0);
  if (opVwap <= 0) {
    const accs = (ba.topAccumulators || ba.topNetBuyers || ba.topBuyers || []).slice(0, 5);
    let amt = 0;
    let qty = 0;
    for (const a of accs) {
      const q = num(a.buyQty ?? a.buyVol ?? a.netQty ?? a.volume, 0);
      const r = num(a.avgBuyRate ?? a.avgBuyPrice, 0);
      const am = num(a.buyAmt, q * r);
      if (q > 0 && am > 0) { qty += q; amt += am; }
    }
    if (qty > 0) opVwap = round1(amt / qty);
  }

  const isDist = ba.adSignal === 'Distribution' || Boolean(ba.isInstitutionalDumping) || netFlowPct <= -10 || (scr3 > bcr3 + 5 && netFlowPct < 0);
  const isAccum = !isDist && (ba.adSignal === 'Accumulation' || (netFlowPct >= 8 && (retentionPct === 0 || retentionPct >= 45)) || (bcr3 >= scr3 + 6 && netFlowPct >= 5));

  return {
    available: true,
    status: isDist ? 'DISTRIBUTION' : (isAccum ? 'ACCUMULATION' : 'NEUTRAL'),
    netFlowPct: round1(netFlowPct),
    bcr3: round1(bcr3),
    scr3: round1(scr3),
    retentionPct: round1(retentionPct),
    opVwap: round1(opVwap),
  };
}

/**
 * Master 4-Pillar NEPSE Market Depth Decision & Execution Desk Evaluator.
 */
export function evaluateMarketDepthDecision({
  symbol = '',
  stock = {},
  marketDepth = null,
  depthHistory = [],
  floorsheet = [],
  broker5D = null,
  broker15D = null,
  broker30D = null,
  candles = [],
  marketStatus = {},
  holding = null,
  fundamentals = null,
  lockInRisk = null,
  entryExitPlan = null,
} = {}) {
  const cleanSym = String(symbol || stock?.symbol || '').toUpperCase().trim();
  const stockLtp = num(stock?.ltp ?? stock?.closePrice ?? stock?.close, 0);
  const micro = analyzeOrderBookMicrostructure({ marketDepth, floorsheet, depthHistory, ltp: stockLtp });
  const ltp = stockLtp || micro.resolvedLtp || (candles.length ? num(candles[candles.length - 1]?.close, 0) : 0);
  const trend = computeTrendStructureMetrics(candles, ltp, stock);

  const h5 = summarizeBrokerHorizon(broker5D);
  const h15 = summarizeBrokerHorizon(broker15D);
  const h30 = summarizeBrokerHorizon(broker30D);

  const isOpen = Boolean(marketStatus?.isOpen);
  const isPreOpen = Boolean(marketStatus?.isPreOpen || marketStatus?.session === 'PRE_OPEN' || marketStatus?.session === 'PRE_OPEN_MATCH');
  const sessionMode = isPreOpen
    ? 'PRE_OPEN'
    : (!isOpen ? 'OFF_MARKET_AMO' : (micro.hasLiveBook ? 'LIVE' : 'DEPTH_PENDING'));

  const confidence = sessionMode === 'LIVE' && h15.available && trend.ready
    ? 'HIGH'
    : (sessionMode === 'OFF_MARKET_AMO' ? 'OFF_MARKET_PLAN' : 'STRUCTURE_ONLY');

  const pos = holding && holding.isHolding && num(holding.kitta, 0) > 0
    ? {
        isHolding: true,
        kitta: Math.round(num(holding.kitta, 0)),
        wacc: num(holding.wacc, 0) || ltp,
        holdingPeriod: holding.holdingPeriod === 'LONG_TERM' ? 'LONG_TERM' : 'SHORT_TERM',
      }
    : { isHolding: false, kitta: 0, wacc: 0, holdingPeriod: 'SHORT_TERM' };

  // Operator Floor (prefer 15D institutional cost, fall back to 5D or 20D VWAP)
  const operatorFloor15D = h15.opVwap > 0 ? h15.opVwap : (h5.opVwap > 0 ? h5.opVwap : (trend.vwap20 || ltp));
  const distFromFloorPct = operatorFloor15D > 0 && ltp > 0
    ? round1(((ltp - operatorFloor15D) / operatorFloor15D) * 100)
    : 0;

  // Hard Structural & Statutory Checks
  const isEquity = isPureNepseEquity({ symbol: cleanSym, sector: stock?.sector || '', name: stock?.name || '' });
  const epsVal = fundamentals?.eps ?? fundamentals?.eps_ttm ?? stock?.eps ?? null;
  const isNegativeEps = epsVal !== null && num(epsVal, 1) <= 0;
  const isLockInCliff = Boolean(lockInRisk?.isCliff || lockInRisk?.isTrap || lockInRisk === true);
  const turnover = num(stock?.turnover ?? stock?.totalTurnover, 0);
  const isLowLiquidity = turnover > 0 && turnover < 2500000;
  const isThinTurnover = turnover > 0 && turnover < 6000000;
  const isPriceSweetSpot = ltp > 0 && ltp < 650;

  // Slippage / Market Impact Warning for Holders
  let slippageWarning = null;
  if (pos.isHolding && micro.top5BidQty > 0 && pos.kitta > micro.top5BidQty) {
    const ratio = round1(pos.kitta / micro.top5BidQty);
    slippageWarning = `Your ${pos.kitta.toLocaleString()} kitta is ${ratio}x the entire Top-5 bid queue (${micro.top5BidQty.toLocaleString()} kitta). Split exits into staged limit orders; do not dump at market.`;
  }

  // Exact Net P&L Calculation (Statutory NEPSE Brokerage + SEBON + DP + 5.0%/3.75% CGT — BUG-MD1)
  let netPnlSummary = null;
  if (pos.isHolding && pos.kitta > 0 && pos.wacc > 0 && ltp > 0) {
    const exitPx = micro.bestBid > 0 ? micro.bestBid : ltp;
    const sellCalc = calculateSellDetails(pos.kitta, exitPx, pos.wacc, pos.holdingPeriod === 'LONG_TERM' ? 'long' : 'short');
    const netProfit = num(sellCalc?.netProfitLoss ?? sellCalc?.netProfit, (exitPx - pos.wacc) * pos.kitta);
    const totalCost = pos.kitta * pos.wacc;
    const netPct = totalCost > 0 ? round2((netProfit / totalCost) * 100) : 0;
    netPnlSummary = {
      exitPrice: round1(exitPx),
      wacc: round2(pos.wacc),
      kitta: pos.kitta,
      holdingPeriod: pos.holdingPeriod,
      cgtRatePct: pos.holdingPeriod === 'LONG_TERM' ? 3.75 : 5.0,
      netProfit: round2(netProfit),
      netPct,
      netReceivable: round2(num(sellCalc?.netReceivable, pos.kitta * exitPx)),
    };
  }

  // Closing-basis Stop Loss & Targets (avoid NEPSE intraday stop-hunt wicks)
  const closingStopLoss = round1(
    Math.min(
      ltp * 0.965,
      operatorFloor15D > 0 ? operatorFloor15D * 0.968 : ltp * 0.965,
      trend.ema20 > 0 && trend.ema20 < ltp ? trend.ema20 * 0.98 : ltp * 0.965
    )
  );
  const limitBid = micro.recommendedLimitBid || round1(ltp * 0.995);
  const chaseCap = round1(operatorFloor15D > 0 ? Math.min(ltp * 1.015, operatorFloor15D * 1.035) : ltp * 1.015);
  const planT1 = num(entryExitPlan?.levels?.target1?.price, 0);
  const planT2 = num(entryExitPlan?.levels?.target2?.price, 0);
  const target1 = planT1 > ltp ? round1(planT1) : round1(ltp * 1.08);
  const target2 = planT2 > target1 ? round1(planT2) : round1(ltp * 1.14);

  const reasons = [];
  const vetoes = [];

  // Collect empirical vetoes & signals
  if (!isEquity) vetoes.push(`Non-equity instrument (${cleanSym}) — swing depth desk is calibrated for pure NEPSE equities only.`);
  if (isLockInCliff) vetoes.push('Promoter lock-in expiry supply cliff active within 30 days.');
  if (micro.isCircuitLockedUp) vetoes.push(`Locked at +${NEPSE_CIRCUIT_LIMIT_PCT}% Upper Circuit (0 asks) — cannot fill safely.`);
  if (micro.isCircuitLockedDown) vetoes.push(`Locked at -${NEPSE_CIRCUIT_LIMIT_PCT}% Lower Circuit (0 bids) — exit liquidity frozen.`);
  if (micro.hasLiveBook && micro.isWideSpread) vetoes.push(`Wide bid-ask spread (${micro.spreadPct}% > 1.5%) — high slippage cost.`);
  if (micro.wallPulledWarning) vetoes.push(`Spoof alert: ${micro.wallPulledDetails}.`);
  if (h5.status === 'DISTRIBUTION') vetoes.push(`5D institutional distribution active (Net Flow ${h5.netFlowPct}%, SCR3 ${h5.scr3}% vs BCR3 ${h5.bcr3}%).`);
  if (trend.structure === 'LH_LL') vetoes.push('Downtrend structure (Lower Highs / Lower Lows — empirical PF 0.64).');
  if (trend.dayChangePct >= 6 || (distFromFloorPct > 5 && trend.dayChangePct >= 3)) {
    vetoes.push(`Overextended spike (+${trend.dayChangePct}% today, ${distFromFloorPct >= 0 ? '+' : ''}${distFromFloorPct}% vs 15D Floor — do not chase).`);
  }
  if (isPreOpen && trend.dayChangePct >= 3.8) vetoes.push('Pre-open gap > +3.8% exceeds chase cap.');
  const eeVerdictUpper = String(entryExitPlan?.verdict || '').toUpperCase();
  if (eeVerdictUpper.includes('UPPER WICK') || eeVerdictUpper.includes('BULL TRAP')) {
    vetoes.push(`Gate 3 Bull Trap active (${entryExitPlan.verdict}) — await close confirmation.`);
  }

  // Collect positive confluence factors & compute 0-100 empirical score
  let score = 50;
  const isTierAFloor = distFromFloorPct >= -4.5 && distFromFloorPct <= 3.5;
  const isQuietVdu = trend.rvol <= 0.85 && trend.sp10 <= 10.5 && trend.rsi14 >= 35 && trend.rsi14 <= 64;

  if (h15.status === 'ACCUMULATION') {
    score += 18;
    reasons.push(`15D Institutional Accumulation (Net ${h15.netFlowPct >= 0 ? '+' : ''}${h15.netFlowPct}%, Top-3 Ret ${h15.retentionPct}%).`);
  } else if (h15.status === 'DISTRIBUTION') {
    score -= 18;
    reasons.push(`15D Institutional Distribution (Net ${h15.netFlowPct}%).`);
  }
  if (h30.status === 'ACCUMULATION') {
    score += 8;
    reasons.push(`1M (30D) aligned accumulation (empirically lifts PF to 2.27x).`);
  }
  if (h5.status === 'ACCUMULATION') {
    score += 6;
    reasons.push(`5D short-term buying aligned (BCR3 ${h5.bcr3}% vs SCR3 ${h5.scr3}%).`);
  } else if (h5.status === 'DISTRIBUTION') {
    score -= 22;
  }

  if (isTierAFloor) {
    score += 10;
    reasons.push(`Price anchored near 15D Operator Floor Rs. ${operatorFloor15D} (${distFromFloorPct >= 0 ? '+' : ''}${distFromFloorPct}%).`);
  } else if (distFromFloorPct > 8) {
    score -= 12;
    reasons.push(`Stretched +${distFromFloorPct}% above 15D Operator Floor (Rs. ${operatorFloor15D}).`);
  }

  if (trend.isVcpSqueeze) {
    score += 10;
    reasons.push(`VCP Volatility Contraction (ATR5/ATR20 = ${trend.atrRatio} <= 0.85 — empirical 81.4% 10D WR).`);
  } else if (trend.isVolExpansion) {
    score -= 8;
    reasons.push(`Wide Volatility Expansion (ATR5/ATR20 = ${trend.atrRatio} >= 1.35 — churn/climax risk).`);
  }

  if (trend.cmf20 > 0) {
    score += 7;
    reasons.push(`Positive Chaikin Money Flow (CMF-20: +${trend.cmf20} — buyers defending closes).`);
  } else if (trend.cmf20 <= -0.05) {
    score -= 7;
  }

  if (trend.isCleanOverhead) {
    score += 6;
  } else if (trend.isDeepOverheadTrap) {
    score -= 10;
    reasons.push(`Heavy overhead trapped supply (${trend.pctFromHigh180}% below 180D high).`);
  }

  if (trend.structure === 'HH_HL' || (trend.ema20 > trend.ema50 && trend.ema50 > 0)) {
    score += 6;
    reasons.push(`Constructive uptrend structure (${trend.structure === 'HH_HL' ? 'HH/HL' : 'EMA20 > EMA50'}).`);
  } else if (trend.structure === 'LH_LL') {
    score -= 15;
  }

  if (isQuietVdu) {
    score += 6;
    reasons.push(`Quiet seller dry-up (RVOL ${trend.rvol}x, 10D coil ${trend.sp10}%, RSI ${trend.rsi14}).`);
  }
  if (isPriceSweetSpot) score += 3;
  if (isNegativeEps) {
    score -= 10;
    reasons.push(`Caution: Negative/zero EPS (${epsVal}).`);
  }
  if (isLowLiquidity) {
    score -= 16;
    reasons.push('Very low daily turnover (< Rs. 25 Lakh) — stick to small limit orders.');
  } else if (isThinTurnover) {
    score -= 12;
    reasons.push('Thin daily turnover (< Rs. 60 Lakh) — wait for institutional volume confirmation before sizing up.');
  }

  // Live Top-5 Book Microstructure Adjustment
  if (micro.hasLiveBook) {
    if (micro.isRawObirInverted) {
      reasons.push(`Deep-Book Illusion detected: Raw OBIR ${micro.rawObir} vs Executable Top-5 OBIR ${micro.top5Obir}.`);
    }
    if (micro.top5Obir >= 0.18 && !micro.wallPulledWarning) {
      score += 5;
      reasons.push(`Executable Top-5 Book favors bids (Top-5 OBIR +${micro.top5Obir}).`);
    } else if (micro.top5Obir <= -0.25) {
      score -= 5;
      reasons.push(`Overhead resistance in Top-5 Asks (Top-5 OBIR ${micro.top5Obir}).`);
    }
    if (micro.askWalls.length > 0 && micro.askWalls[0].level <= 1) {
      reasons.push(`Single-order ask cap detected at Rs. ${micro.askWalls[0].price} (${micro.askWalls[0].quantity.toLocaleString()} kitta in ${micro.askWalls[0].orders} order) — prefer Limit Bid instead of chasing.`);
    }
    if (micro.signedCvd.totalQty >= 500) {
      if (micro.signedCvd.cvdPct >= 15) {
        score += 4;
        reasons.push(`Live executed tape lifting asks (CVD +${micro.signedCvd.cvdPct}%).`);
      } else if (micro.signedCvd.cvdPct <= -15) {
        score -= 5;
        reasons.push(`Live executed tape hitting bids (CVD ${micro.signedCvd.cvdPct}%).`);
      }
    }
  }

  score = Math.max(0, Math.min(isThinTurnover ? 74 : 100, Math.round(score)));

  // ── DECISION STATE MACHINE (HOLDER vs NON-HOLDER) ──
  let action = 'WATCH';
  let badge = '⚪ WATCH / WAIT';
  let title = 'NO HIGH-CONVICTION EDGE YET — MONITOR';
  let tone = 'slate';
  let guidance = `Wait for quiet pullback near 15D Operator Floor (Rs. ${operatorFloor15D}) with 15D accumulation intact.`;

  const isTierAQualified = Boolean(
    isEquity &&
    !isLockInCliff &&
    h15.status === 'ACCUMULATION' &&
    h5.status !== 'DISTRIBUTION' &&
    isTierAFloor &&
    trend.structure !== 'LH_LL' &&
    !trend.isDeepOverheadTrap &&
    !micro.isCircuitLockedUp &&
    !micro.isCircuitLockedDown &&
    !micro.isWideSpread &&
    !micro.wallPulledWarning
  );

  if (pos.isHolding) {
    // HOLDER DECISION TREE
    const isUltimateExit = Boolean(
      h5.status === 'DISTRIBUTION' && (
        (trend.broke10DLow && trend.cmf20 < 0) ||
        (distFromFloorPct <= -2.5 && trend.ema20 > 0 && ltp < trend.ema20)
      )
    );
    const isTrimExhaustion = Boolean(
      trend.isAdxExhausted ||
      trend.rsi14 >= 70 ||
      (distFromFloorPct >= 8 && (trend.clv <= 0.45 || trend.candleSignal?.type === 'bearish'))
    );
    const isStrongAdd = Boolean(
      isTierAQualified &&
      !isThinTurnover &&
      isQuietVdu &&
      (trend.isVcpSqueeze || trend.cmf20 > 0 || h30.status === 'ACCUMULATION') &&
      !isNegativeEps &&
      (ltp >= pos.wacc * 0.985) // Never average down deeply into losers!
    );

    if (isUltimateExit || micro.isCircuitLockedDown) {
      action = 'FULL_EXIT';
      badge = '🚨 FULL EXIT / PROTECT CAPITAL';
      title = 'EXIT POSITION — DISTRIBUTION & FLOOR BREACH';
      tone = 'red';
      guidance = `5D institutional distribution combined with structural breakdown (${trend.broke10DLow ? 'below 10D low' : 'below EMA20 & Operator Floor'}). Exit via limit orders near Rs. ${micro.recommendedLimitSell} (verify T+2 settled shares).`;
    } else if (isTrimExhaustion) {
      action = 'TRIM_PARTIAL';
      badge = '🟠 TRIM / BOOK 30–50% PROFIT';
      title = 'BOOK PARTIAL STRENGTH — TREND EXHAUSTION ZONE';
      tone = 'amber';
      guidance = `${trend.isAdxExhausted ? `ADX ${trend.adx14} > 40 exhaustion (drops 72% over next 10D)` : `Overbought RSI ${trend.rsi14} / extended +${distFromFloorPct}% vs Floor`}. Trim 30–50% near Rs. ${micro.recommendedLimitSell} and trail remaining shares on closing basis at Rs. ${closingStopLoss}.`;
    } else if (isStrongAdd) {
      action = 'ADD_ON_RETEST';
      badge = '🟢 ADD / PYRAMID ON RETEST';
      title = 'A+ INSTITUTIONAL RETEST — SAFE TO ADD';
      tone = 'emerald';
      guidance = `Tier-A quiet pullback near 15D Operator Floor (Rs. ${operatorFloor15D}) with intact institutional accumulation. Queue a patient Limit Buy around Rs. ${limitBid} (Chase Cap Rs. ${chaseCap}); closing stop Rs. ${closingStopLoss}.`;
    } else {
      action = 'HOLD_TRAIL';
      badge = '🔵 HOLD & TRAIL STOP';
      title = h5.status === 'DISTRIBUTION'
        ? 'HOLD WITH TIGHT CAUTION — WATCH CLOSING FLOOR'
        : 'HOLD POSITION — INSTITUTIONAL BASE INTACT';
      tone = 'sky';
      guidance = h5.status === 'DISTRIBUTION'
        ? `5D selling detected, but price has not broken closing support yet. Do NOT add; exit if daily close falls below Rs. ${closingStopLoss}.`
        : `Normal consolidation inside trend. Do not panic on quiet intraday dips; protect capital with a closing-basis stop below Rs. ${closingStopLoss}.`;
    }
  } else {
    // FRESH ENTRY (NON-HOLDER) DECISION TREE
    const hasHardBuyVeto = Boolean(
      !isEquity ||
      isLockInCliff ||
      h5.status === 'DISTRIBUTION' ||
      micro.isCircuitLockedUp ||
      micro.isCircuitLockedDown ||
      micro.wallPulledWarning ||
      trend.dayChangePct >= 6 ||
      (distFromFloorPct > 5 && trend.dayChangePct >= 3) ||
      (isPreOpen && trend.dayChangePct >= 3.8)
    );

    if (hasHardBuyVeto) {
      action = 'DO_NOT_BUY';
      badge = '🔴 DO NOT BUY — VETO ACTIVE';
      title = 'STAND ASIDE — TRAP OR DISTRIBUTION VETO';
      tone = 'red';
      guidance = vetoes[0] || 'Hard risk veto triggered. Stand aside and preserve cash.';
    } else if (isTierAQualified && isQuietVdu && !isNegativeEps && !isThinTurnover && score >= 70) {
      const hasImmediateAskCap = micro.hasLiveBook && micro.askWalls.some((w) => w.level === 0);
      if (sessionMode === 'OFF_MARKET_AMO' || hasImmediateAskCap || distFromFloorPct > 2.5) {
        action = 'LIMIT_BUY';
        badge = '🟡 SET LIMIT BID — PATIENT ENTRY';
        title = sessionMode === 'OFF_MARKET_AMO'
          ? `NEXT-SESSION AMO PLAN — LIMIT BID RS. ${limitBid}`
          : `GOOD SETUP — BID PATIENTLY AT RS. ${limitBid}`;
        tone = 'amber';
        guidance = `Strong 15D/VCP accumulation, ${hasImmediateAskCap ? `but a single-order ask cap sits at Rs. ${micro.askWalls[0].price}` : 'avoid crossing spread'}. Place a patient Limit Buy near Rs. ${limitBid} (max Chase Cap Rs. ${chaseCap}); closing stop Rs. ${closingStopLoss}.`;
      } else {
        action = 'BUY_NOW';
        badge = '🟢 BUY / ENTRY NOW (TIER-A)';
        title = `HIGH-CONVICTION FRESH ENTRY — BID RS. ${limitBid}`;
        tone = 'emerald';
        guidance = `Aligned 15D accumulation near Operator Floor (Rs. ${operatorFloor15D}) with quiet volume dry-up & healthy trend. Enter with Limit Bid near Rs. ${limitBid} (Chase Cap Rs. ${chaseCap}), Closing Stop Rs. ${closingStopLoss}, T1 Rs. ${target1}.`;
      }
    } else if (isTierAQualified && score >= 60 && !isNegativeEps) {
      action = 'LIMIT_BUY';
      badge = '🟡 SET LIMIT BID — PULLBACK ZONE';
      title = `WAIT FOR LIMIT FILL NEAR RS. ${limitBid}`;
      tone = 'amber';
      guidance = `Constructive 15D accumulation. Queue patient Limit Bid near Rs. ${limitBid} (below Chase Cap Rs. ${chaseCap}) rather than chasing market asks.`;
    } else if (trend.structure === 'LH_LL' || (trend.isDeepOverheadTrap && h15.status !== 'ACCUMULATION')) {
      action = 'DO_NOT_BUY';
      badge = '🔴 DO NOT BUY — WEAK STRUCTURE';
      title = 'DOWNTREND / HEAVY OVERHEAD SUPPLY';
      tone = 'red';
      guidance = `Avoid catching falling knives in ${trend.structure === 'LH_LL' ? 'LH/LL downtrend' : 'deep overhead supply'}. Wait for a flat 10D coil and confirmed 15D institutional accumulation.`;
    } else {
      action = 'WATCH';
      badge = '⚪ WATCH / NO EDGE YET';
      title = 'AWAIT TIER-A CONFLUENCE — HOLD CASH';
      tone = 'slate';
      guidance = `Current confluence score (${score}/100) is below sniper entry threshold. Wait for quiet pullback near Rs. ${operatorFloor15D} with 15D retention >= 45% and VCP contraction.`;
    }
  }

  return {
    symbol: cleanSym,
    action,
    badge,
    title,
    tone,
    score,
    confidence,
    sessionMode,
    isHolding: pos.isHolding,
    holding: pos,
    guidance,
    reasons,
    vetoes,
    slippageWarning,
    netPnlSummary,
    levels: {
      ltp: round1(ltp),
      limitBid,
      limitSell: micro.recommendedLimitSell,
      chaseCap,
      closingStopLoss,
      target1,
      target2,
      operatorFloor15D: round1(operatorFloor15D),
      distFromFloorPct,
    },
    horizonAlignment: {
      d5: h5,
      d15: h15,
      d30: h30,
    },
    microstructure: micro,
    trend,
  };
}
