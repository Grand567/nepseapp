// proxy/utils/stockAnalyzeEngine.mjs
/**
 * ═══════════════════════════════════════════════════════════════════════════
 * DRAVYASHREE VALIDATED DEEP STOCK AUDIT ENGINE (/analyze SYMBOL)
 * ───────────────────────────────────────────────────────────────────────────
 * Built on the 4-year corporate-action-adjusted NEPSE backtest (2023–2026):
 *   • Macro Gate First: FastGate_MA20 (DEFENSIVE_CASH_0 / SELECTIVE_50 / RISK_ON_100)
 *   • Validated Tracks:
 *       - #5 Dots STRONG_BUY + S_SD >= 70%  (66.1% 4Y / 64.2% OOS / 76.2% 2026 WR)
 *       - #8 Dots BUY_SETUP  + S_SD >= 85%  (68.6% 4Y / 72.1% OOS WR)
 *       - #9 Clean S_SD Top-10 (Excl. AVOID/Traps, RISK_ON_100 only, +40.72% OOS, 2.51x PF)
 *   • Fixes all 12 legacy /analyze bugs (capped 1% risk sizing, prev-close % change,
 *     60-bar SMA-seeded 20-EMA, 20D avg turnover liquidity gate, 0.5%-bin POC,
 *     safe NEUTRAL regime fallback, data-freshness warning, fundamentals + lock-in,
 *     validated Dots/20d exits with no premature BE ratchet, and informational-only SMC).
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { resolveLatestDividendSummary, evaluateFundamentalFreshness } from './liveFundamentalsFetcher.mjs';
import { calculateNepseNetReturn } from '../db/signalTrackerStore.js';
import {
  detectSwingStructure,
  computeBounceMetrics,
  computePriceContextExtras,
  computeStockKeyZones,
  computeNepseIndexLevels,
  prepareAdjustedAnalysisBars,
  evaluateLiveZoneStatus,
  buildFundamentalVerdict,
  buildBrokerFlowVerdict,
  buildPriceContextVerdict,
} from './priceStructureEngine.mjs';
export { evaluateFundamentalFreshness };

export function escapeAnalyzeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function round(v, d = 1) {
  const n = Number(v);
  return Number.isFinite(n) ? Number(n.toFixed(d)) : null;
}

function fmt(v, d = 1, fallback = 'N/A') {
  const n = Number(v);
  return Number.isFinite(n) ? n.toFixed(d) : fallback;
}

/**
 * Fix #7: Properly warm-started 20-period EMA seeded by the 20-day SMA.
 */
export function computeSmaSeededEma(closes = [], period = 20) {
  const valid = closes.map(Number).filter((v) => Number.isFinite(v) && v > 0);
  if (valid.length === 0) return null;
  if (valid.length <= period) {
    return valid.reduce((a, b) => a + b, 0) / valid.length;
  }
  let ema = valid.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const k = 2 / (period + 1);
  for (let i = period; i < valid.length; i++) {
    ema = valid[i] * k + ema * (1 - k);
  }
  return ema;
}

/**
 * Computes Wilder's 14-period RSI from chronological (ascending) close prices.
 */
export function computeRsi(ascCloses = [], period = 14) {
  const valid = ascCloses.map(Number).filter((v) => Number.isFinite(v) && v > 0);
  if (valid.length < period + 1) return null;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = valid[i] - valid[i - 1];
    if (diff >= 0) avgGain += diff;
    else avgLoss -= diff;
  }
  avgGain /= period;
  avgLoss /= period;
  for (let i = period + 1; i < valid.length; i++) {
    const diff = valid[i] - valid[i - 1];
    const gain = diff >= 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = ((avgGain * (period - 1)) + gain) / period;
    avgLoss = ((avgLoss * (period - 1)) + loss) / period;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50.0 : 100.0;
  const rs = avgGain / avgLoss;
  return +(100 - (100 / (1 + rs))).toFixed(1);
}

/**
 * Fix #9: Price-proportional Volume Profile Point of Control (0.5% bin width).
 */
export function computeAdaptivePoc(bars = [], ltp = 0) {
  const refPx = Number(ltp || 0);
  if (!Array.isArray(bars) || bars.length === 0 || refPx <= 0) {
    return { pocPrice: refPx, binSize: 1 };
  }
  const binSize = Math.max(1, Math.round(refPx * 0.005));
  const buckets = new Map();
  for (const bar of bars) {
    const h = Number(bar.highPrice ?? bar.high ?? bar.closePrice ?? bar.close ?? refPx);
    const l = Number(bar.lowPrice ?? bar.low ?? bar.closePrice ?? bar.close ?? refPx);
    const c = Number(bar.closePrice ?? bar.close ?? refPx);
    const v = Number(bar.totalVolume ?? bar.volume ?? 0);
    if (c <= 0 || v <= 0) continue;
    const typical = (h + l + c) / 3;
    const bucketPx = Math.round(typical / binSize) * binSize;
    buckets.set(bucketPx, (buckets.get(bucketPx) || 0) + v);
  }
  let bestVol = -1;
  let pocPrice = Math.round(refPx / binSize) * binSize;
  for (const [px, vol] of buckets.entries()) {
    if (vol > bestVol) {
      bestVol = vol;
      pocPrice = px;
    }
  }
  return { pocPrice: pocPrice > 0 ? pocPrice : refPx, binSize };
}

/**
 * Fix #5: Capital-capped 1% risk position sizing (never exceeds portfolio capital,
 * never forces a minimum share count that violates the 1% risk limit).
 */
export function computeCappedPositionSize({
  portfolioNpr,
  riskFraction = 0.01,
  entryPrice,
  stopPrice,
}) {
  const cap = Number(portfolioNpr || 0);
  const entry = Number(entryPrice || 0);
  const stop = Number(stopPrice || 0);
  if (cap <= 0 || entry <= 0) {
    return { shares: 0, deployedNpr: 0, riskNpr: 0, actualRiskPct: 0, isCappedByCapital: false };
  }
  const riskPerShare = stop > 0 && stop < entry ? (entry - stop) : (entry * 0.09);
  const maxRiskNpr = cap * riskFraction;
  const riskShares = riskPerShare > 0 ? Math.floor(maxRiskNpr / riskPerShare) : 0;
  const maxAffordable = Math.floor(cap / entry);
  const isCappedByCapital = riskShares > maxAffordable;
  let shares = Math.min(riskShares, maxAffordable);
  if (shares >= 10) {
    shares = Math.floor(shares / 10) * 10; // NEPSE 10-kitta board lot
  }
  const deployedNpr = Math.round(shares * entry);
  const riskNpr = Math.round(shares * riskPerShare);
  const actualRiskPct = cap > 0 ? +((riskNpr / cap) * 100).toFixed(2) : 0;
  return { shares, deployedNpr, riskNpr, actualRiskPct, isCappedByCapital };
}

/**
 * Checks whether a stock is inside a promoter lock-in expiry cliff (-30d to +45d).
 */
export function evaluatePromoterLockinCliff(lockinExpiry, refDate) {
  if (!lockinExpiry || !refDate) return { active: false, expiryDate: null, daysUntil: null };
  const expIso = String(lockinExpiry).slice(0, 10);
  const refIso = String(refDate).slice(0, 10);
  const tExp = Date.parse(`${expIso}T00:00:00Z`);
  const tRef = Date.parse(`${refIso}T00:00:00Z`);
  if (!Number.isFinite(tExp) || !Number.isFinite(tRef)) {
    return { active: false, expiryDate: null, daysUntil: null };
  }
  const daysUntil = Math.round((tExp - tRef) / 86400000);
  return {
    active: daysUntil >= -30 && daysUntil <= 45,
    expiryDate: expIso,
    daysUntil,
  };
}

// Fundamental freshness evaluation imported and re-exported from ./liveFundamentalsFetcher.mjs

/**
 * Summarizes live 5-level TMS market depth into OBIR, spread, and supply-wall detection.
 */
export function summarizeMarketDepthObir(marketDepth = null, ltp = 0) {
  if (!marketDepth || typeof marketDepth !== 'object') return null;
  const md = marketDepth.marketDepth || marketDepth;
  const buyList = Array.isArray(md.buyMarketDepthList)
    ? md.buyMarketDepthList
    : (Array.isArray(md.bids) ? md.bids : []);
  const sellList = Array.isArray(md.sellMarketDepthList)
    ? md.sellMarketDepthList
    : (Array.isArray(md.asks) ? md.asks : []);

  const norm = (arr) => arr
    .map((r) => ({
      price: Number(r?.orderBookOrderPrice ?? r?.price ?? 0),
      qty: Number(r?.quantity ?? r?.qty ?? 0),
    }))
    .filter((r) => r.price > 0 && r.qty > 0);

  const bids = norm(buyList);
  const asks = norm(sellList);
  const totalBidQty = bids.reduce((s, r) => s + r.qty, 0);
  const totalAskQty = asks.reduce((s, r) => s + r.qty, 0);
  const totalQty = totalBidQty + totalAskQty;
  if (totalQty <= 0) return null;

  const obir = +((totalBidQty - totalAskQty) / totalQty).toFixed(2);
  const obirLabel = obir >= 0.25
    ? 'Strong Demand'
    : (obir <= -0.25 ? 'Heavy Supply' : 'Balanced');

  const bestBid = bids.length > 0 ? Math.max(...bids.map((b) => b.price)) : null;
  const bestAsk = asks.length > 0 ? Math.min(...asks.map((a) => a.price)) : null;
  const spread = (bestBid !== null && bestAsk !== null && bestAsk >= bestBid)
    ? +(bestAsk - bestBid).toFixed(2)
    : null;

  const avgAskQty = asks.length > 0 ? totalAskQty / asks.length : 0;
  const topAsk = asks.length > 0 ? asks.reduce((best, cur) => (cur.qty > best.qty ? cur : best), asks[0]) : null;
  const supplyWall = (topAsk && topAsk.qty >= 10_000 && topAsk.qty >= avgAskQty * 2.2)
    ? { price: topAsk.price, qty: topAsk.qty }
    : null;

  return { totalBidQty, totalAskQty, obir, obirLabel, bestBid, bestAsk, spread, supplyWall };
}

/**
 * Classifies recent stock-specific corporate news/notices and extracts high-impact event flags.
 */
export function summarizeCorporateNews(newsItems = [], { refDate = null, maxAgeDays = 30 } = {}) {
  if (!Array.isArray(newsItems) || newsItems.length === 0) return null;
  const KEYWORD_RULES = [
    { tag: 'TRADING HALT', re: /\b(halt|suspend|suspended|circuit|freeze)\b/i },
    { tag: 'MERGER / ACQ', re: /\b(merger|acquisition|amalgamation)\b/i },
    { tag: 'RIGHT SHARE', re: /\b(right\s*share|rights\s*issue)\b/i },
    { tag: 'BOOK CLOSE', re: /\b(book\s*close|book\s*closure)\b/i },
    { tag: 'DIVIDEND / BONUS', re: /\b(dividend|bonus\s*share|cash\s*dividend|agm|sgm)\b/i },
    { tag: 'REGULATORY', re: /\b(sebon|nrb|nepse\s*notice|directive|clarification)\b/i },
    { tag: 'LOCK-IN', re: /\b(lock[\s-]*in|promoter\s*unlock)\b/i },
  ];
  const refMs = refDate && /^\d{4}-\d{2}-\d{2}$/.test(String(refDate).slice(0, 10))
    ? Date.parse(`${String(refDate).slice(0, 10)}T23:59:59Z`)
    : Date.now();
  const maxAgeMs = maxAgeDays > 0 ? maxAgeDays * 86400 * 1000 : null;
  const eventFlagsSet = new Set();
  const items = [];
  for (const raw of newsItems) {
    const title = String(raw?.title || raw?.headline || '').trim();
    if (!title) continue;
    const rawDt = String(raw?.date || raw?.pubDate || '').slice(0, 10);
    if (maxAgeMs && /^\d{4}-\d{2}-\d{2}$/.test(rawDt)) {
      const dtMs = Date.parse(`${rawDt}T00:00:00Z`);
      if (Number.isFinite(dtMs) && Number.isFinite(refMs) && (refMs - dtMs) > maxAgeMs) {
        continue;
      }
    }
    let eventTag = null;
    for (const rule of KEYWORD_RULES) {
      if (rule.re.test(title)) {
        eventTag = rule.tag;
        eventFlagsSet.add(rule.tag);
        break;
      }
    }
    items.push({
      title: title.length > 110 ? `${title.slice(0, 107)}...` : title,
      date: rawDt || null,
      source: String(raw?.source || 'Market News').trim(),
      eventTag,
    });
    if (items.length >= 3) break;
  }
  if (items.length === 0) return null;
  return { items, eventFlags: Array.from(eventFlagsSet) };
}

/**
 * Pure validated deep-stock analysis builder.
 * `hist` is expected DESCENDING (hist[0] = latest session, hist[1] = previous session).
 */
export function buildStockDeepAnalysis({
  sym,
  compName = sym,
  sector = 'NEPSE Equities',
  hist = [],
  flow1 = [],
  flow5 = [],
  flow20 = [],
  flow5Metrics = {},
  flow20Metrics = {},
  vwapData = {},
  fundamentals = null,
  lockinExpiry = null,
  corporateActions = [],
  nepseRet20Pct = null,
  nepseIndexSeries = null,
  userBuyPrice = null,
  userPositionSource = 'manual',
  standbyRank = null,
  sectorPeers = null,
  liveMarketDepth = null,
  liveQuote = null,
  recentNews = [],
  dotAudit = null,
  fastGate = null,
  ssdEntry = null,
  latestSessionDate = null,
  brokerNames = {},
} = {}) {
  const cleanSym = String(sym || '').toUpperCase().trim();
  const {
    descBars: adjDescHist,
    ascBars: adjAscBars,
    zoneAscBars,
    zoneDescBars,
    wasCorporateAdjusted,
    unadjustedGap,
  } = prepareAdjustedAnalysisBars(hist, corporateActions);
  const techHist = adjDescHist.length > 0 ? adjDescHist : hist;
  const safePostGapOnly = Boolean(unadjustedGap && zoneDescBars.length >= 5);
  const zoneHistDesc = safePostGapOnly ? zoneDescBars : techHist;

  const latest = techHist[0] || hist[0] || {};
  const prevBar = techHist.length >= 2 ? techHist[1] : (hist.length >= 2 ? hist[1] : null);

  const ltp = Number(latest.closePrice ?? latest.ltp ?? 0);
  const open = Number(latest.openPrice ?? ltp);
  const high = Number(latest.highPrice ?? ltp);
  const low = Number(latest.lowPrice ?? ltp);
  const volume = Number(latest.totalVolume ?? 0);
  const turnover = Number(latest.totalTurnover ?? 0);
  const tradeDate = String(latest.date || latest.tradeDate || 'Latest Session').slice(0, 10);

  // Fix #6: Day % change vs PREVIOUS CLOSE (adjusted when corporate action occurred on latest session)
  const prevClose = prevBar && Number(prevBar.closePrice || 0) > 0 ? Number(prevBar.closePrice) : open;
  const pChange = prevClose > 0 ? +(((ltp - prevClose) / prevClose) * 100).toFixed(2) : 0;

  // Fix #11: Data freshness check
  let isStaleData = false;
  let staleDaysLag = 0;
  if (latestSessionDate && /^\d{4}-\d{2}-\d{2}$/.test(tradeDate) && /^\d{4}-\d{2}-\d{2}$/.test(String(latestSessionDate).slice(0, 10))) {
    const tData = Date.parse(`${tradeDate}T00:00:00Z`);
    const tLatest = Date.parse(`${String(latestSessionDate).slice(0, 10)}T00:00:00Z`);
    if (Number.isFinite(tData) && Number.isFinite(tLatest) && tLatest > tData) {
      staleDaysLag = Math.round((tLatest - tData) / 86400000);
      isStaleData = staleDaysLag >= 3; // > 1-2 calendar days behind latest synced market session
    }
  }

  // Fix #7: SMA-seeded 20/50/200 EMAs, 52W High/Low, and 20D Relative Strength vs NEPSE (using adjusted continuous bars)
  const emaAscCloses = (safePostGapOnly ? zoneAscBars : adjAscBars).map((h) => Number(h.closePrice ?? h.ltp ?? 0)).filter((v) => v > 0);
  const ascCloses = emaAscCloses.length > 0
    ? emaAscCloses
    : [...hist].reverse().map((h) => Number(h.closePrice ?? h.ltp ?? 0)).filter((v) => v > 0);
  const ema20 = computeSmaSeededEma(ascCloses, 20) || ltp;
  const ema50 = ascCloses.length >= 50 ? computeSmaSeededEma(ascCloses, 50) : null;
  const ema200 = ascCloses.length >= 200 ? computeSmaSeededEma(ascCloses, 200) : null;
  const rsi14 = computeRsi(ascCloses, 14);
  const distFromEmaPct = ema20 > 0 ? +(((ltp - ema20) / ema20) * 100).toFixed(1) : 0;

  const slice250 = zoneHistDesc.slice(0, 250);
  const high52w = slice250.length > 0 ? Math.max(...slice250.map((h) => Number(h.highPrice || h.closePrice || ltp))) : ltp;
  const low52w = slice250.length > 0 ? Math.min(...slice250.map((h) => Number(h.lowPrice || h.closePrice || ltp))) : ltp;
  const distFrom52wHighPct = high52w > 0 ? +(((ltp - high52w) / high52w) * 100).toFixed(1) : 0;

  const close20Ago = zoneHistDesc.length >= 21 ? Number(zoneHistDesc[20]?.closePrice || 0) : (zoneHistDesc.length >= 2 ? Number(zoneHistDesc[zoneHistDesc.length - 1]?.closePrice || 0) : 0);
  const stockRet20Pct = close20Ago > 0 && ltp > 0 ? +(((ltp - close20Ago) / close20Ago) * 100).toFixed(1) : null;
  const rsVsNepse20Pct = (stockRet20Pct !== null && Number.isFinite(Number(nepseRet20Pct)))
    ? +(stockRet20Pct - Number(nepseRet20Pct)).toFixed(1)
    : null;

  let trendStructure = 'Coil / Base';
  if (ema50 !== null && ema200 !== null) {
    if (ltp > ema20 && ema20 > ema50 && ema50 > ema200) trendStructure = 'Bull Stack';
    else if (ltp > ema20 && ltp > ema50) trendStructure = 'Recovery';
    else if (ltp < ema50 && ltp < ema200) trendStructure = 'Downtrend';
  } else if (ema50 !== null) {
    if (ltp > ema20 && ema20 > ema50) trendStructure = 'Uptrend';
    else if (ltp < ema20 && ltp < ema50) trendStructure = 'Downtrend';
  }

  // 20D Institutional Flow Continuity Summary (strengthens multi-week investor conviction)
  let flow20Summary = null;
  if (Array.isArray(flow20) && flow20.length > 0) {
    const f20Buyers = flow20.filter((f) => Number(f.buyVolume || 0) > 0)
      .sort((a, b) => (Number(b.buyVolume || 0) - Number(b.sellVolume || 0)) - (Number(a.buyVolume || 0) - Number(a.sellVolume || 0)));
    const f20Sellers = flow20.filter((f) => Number(f.sellVolume || 0) > 0)
      .sort((a, b) => (Number(b.sellVolume || 0) - Number(b.buyVolume || 0)) - (Number(a.sellVolume || 0) - Number(a.buyVolume || 0)));
    const t20BuyAll = flow20.reduce((s, x) => s + Number(x.buyVolume || 0), 0);
    const t20SellAll = flow20.reduce((s, x) => s + Number(x.sellVolume || 0), 0);
    const t3B20 = f20Buyers.slice(0, 3).reduce((s, x) => s + Number(x.buyVolume || 0), 0);
    const t3S20 = f20Sellers.slice(0, 3).reduce((s, x) => s + Number(x.sellVolume || 0), 0);
    const bcr3Buy20 = t20BuyAll > 0 ? +((t3B20 / t20BuyAll) * 100).toFixed(1) : null;
    const bcr3Sell20 = t20SellAll > 0 ? +((t3S20 / t20SellAll) * 100).toFixed(1) : null;
    const bcr3Spread20 = (bcr3Buy20 !== null && bcr3Sell20 !== null) ? +(bcr3Buy20 - bcr3Sell20).toFixed(1) : null;
    const shortName = (bId) => escapeAnalyzeHtml(String(brokerNames[String(bId)] || `Broker #${bId}`).replace(/\s+(Securities|Investment|Broking|Stock|House|Limited|Ltd)\b/gi, '').trim());
    const lb = f20Buyers[0] || null;
    const ls = f20Sellers[0] || null;
    flow20Summary = {
      bcr3Spread20,
      leadBuyer: lb ? {
        brokerId: lb.brokerId,
        name: shortName(lb.brokerId),
        net: Number(lb.buyVolume || 0) - Number(lb.sellVolume || 0),
        avg: Number(lb.buyVolume || 0) > 0 ? +(Number(lb.buyAmount || 0) / Number(lb.buyVolume || 0)).toFixed(1) : ltp,
      } : null,
      leadSeller: ls ? {
        brokerId: ls.brokerId,
        name: shortName(ls.brokerId),
        net: Number(ls.sellVolume || 0) - Number(ls.buyVolume || 0),
        avg: Number(ls.sellVolume || 0) > 0 ? +(Number(ls.sellAmount || 0) / Number(ls.sellVolume || 0)).toFixed(1) : ltp,
      } : null,
    };
  }

  // 20-Day Range, Volume & Fix #8 (20-Day Average Turnover Liquidity Gate)
  const slice20 = zoneHistDesc.slice(0, 20);
  const minClose20 = Math.min(...slice20.map((h) => Number(h.closePrice || ltp)));
  const maxClose20 = Math.max(...slice20.map((h) => Number(h.closePrice || ltp)));
  const avgVol20 = Math.round(slice20.reduce((s, h) => s + Number(h.totalVolume || 0), 0) / Math.max(1, slice20.length));
  const avgTurnover20 = Math.round(slice20.reduce((s, h) => s + Number(h.totalTurnover || 0), 0) / Math.max(1, slice20.length));
  const rvol = avgVol20 > 0 ? +(volume / avgVol20).toFixed(2) : 1.0;
  const closeBasePct = minClose20 > 0 ? +(((maxClose20 - minClose20) / minClose20) * 100).toFixed(1) : 0;
  const baseCategory = closeBasePct <= 7.0 ? 'Tight' : (closeBasePct <= 18.0 ? 'Moderate' : 'Wide');

  // Fix #9: Adaptive 0.5%-bin Volume Profile POC
  const { pocPrice, binSize: pocBinSize } = computeAdaptivePoc(slice20, ltp);
  const pocDistPct = pocPrice > 0 ? +(((ltp - pocPrice) / pocPrice) * 100).toFixed(1) : 0;

  // Candle microstructure (informational)
  const candleRange = Math.max(0, high - low);
  const clvPct = candleRange > 0 ? Math.round(((ltp - low) / candleRange) * 100) : 50;
  const wickPct = candleRange > 0 ? Math.round(((high - Math.max(open, ltp)) / candleRange) * 100) : 0;

  // 5-Session Structural Floor (for fallback stop reference)
  const slice5 = hist.slice(0, 5);
  const validSlice5 = slice5.filter((h) => Number(h.lowPrice || ltp) >= minClose20 * 0.75);
  const structuralFloor = validSlice5.length > 0 ? Math.min(...validSlice5.map((h) => Number(h.lowPrice || ltp))) : low;

  // Multi-Session Broker Flow (5D & 20D)
  const buyers = (flow5 || []).filter((f) => Number(f.buyVolume || 0) > 0)
    .sort((a, b) => (Number(b.buyVolume || 0) - Number(b.sellVolume || 0)) - (Number(a.buyVolume || 0) - Number(a.sellVolume || 0)));
  const sellers = (flow5 || []).filter((f) => Number(f.sellVolume || 0) > 0)
    .sort((a, b) => (Number(b.sellVolume || 0) - Number(b.buyVolume || 0)) - (Number(a.sellVolume || 0) - Number(a.buyVolume || 0)));

  const top3Buyers = buyers.slice(0, 3);
  const top3Sellers = sellers.slice(0, 3);
  const top3GrossBuyVol = top3Buyers.reduce((acc, b) => acc + Number(b.buyVolume || 0), 0);
  const top3BuyAmt = top3Buyers.reduce((acc, b) => acc + Number(b.buyAmount || 0), 0);
  const top3NetBuyVol = top3Buyers.reduce((acc, b) => acc + Math.max(0, Number(b.buyVolume || 0) - Number(b.sellVolume || 0)), 0);
  const top3GrossSellVol = top3Sellers.reduce((acc, s) => acc + Number(s.sellVolume || 0), 0);
  const top3SellAmt = top3Sellers.reduce((acc, s) => acc + Number(s.sellAmount || 0), 0);
  const top3NetSellVol = top3Sellers.reduce((acc, s) => acc + Math.max(0, Number(s.sellVolume || 0) - Number(s.buyVolume || 0)), 0);

  const totalBuyVolAll = (flow5 || []).reduce((acc, f) => acc + Number(f.buyVolume || 0), 0);
  const totalSellVolAll = (flow5 || []).reduce((acc, f) => acc + Number(f.sellVolume || 0), 0);
  const bcr3Buy = totalBuyVolAll > 0 ? +((top3GrossBuyVol / totalBuyVolAll) * 100).toFixed(1) : null;
  const bcr3Sell = totalSellVolAll > 0 ? +((top3GrossSellVol / totalSellVolAll) * 100).toFixed(1) : null;
  const bcr3Spread = (bcr3Buy !== null && bcr3Sell !== null) ? +(bcr3Buy - bcr3Sell).toFixed(1) : null;

  let avgBrokerPrice = top3GrossBuyVol > 0 ? +(top3BuyAmt / top3GrossBuyVol).toFixed(1) : ltp;
  if (!avgBrokerPrice || avgBrokerPrice <= 0) avgBrokerPrice = ltp;
  const distFromBrokerPct = avgBrokerPrice > 0 ? +(((ltp - avgBrokerPrice) / avgBrokerPrice) * 100).toFixed(1) : 0;

  let avgSellerPrice = top3GrossSellVol > 0 && top3SellAmt > 0 ? +(top3SellAmt / top3GrossSellVol).toFixed(1) : null;
  if (!avgSellerPrice && Array.isArray(flow20) && flow20.length > 0) {
    const f20Sellers = flow20.filter((f) => Number(f.sellVolume || 0) > 0)
      .sort((a, b) => (Number(b.sellVolume || 0) - Number(b.buyVolume || 0)) - (Number(a.sellVolume || 0) - Number(a.buyVolume || 0)))
      .slice(0, 3);
    const v20 = f20Sellers.reduce((acc, s) => acc + Number(s.sellVolume || 0), 0);
    const a20 = f20Sellers.reduce((acc, s) => acc + Number(s.sellAmount || 0), 0);
    if (v20 > 0 && a20 > 0) avgSellerPrice = +(a20 / v20).toFixed(1);
  }
  const distFromSellerPct = avgSellerPrice && avgSellerPrice > 0 ? +(((ltp - avgSellerPrice) / avgSellerPrice) * 100).toFixed(1) : null;

  const leadBuyer = top3Buyers[0] || null;
  const leadSeller = top3Sellers[0] || null;
  const leadSellerNet = leadSeller ? Math.max(0, Number(leadSeller.sellVolume || 0) - Number(leadSeller.buyVolume || 0)) : 0;

  // Upgrade #2: 1D vs 5D Broker Flow Velocity & Early Exit Detection
  let flowVelocity = null;
  if (Array.isArray(flow1) && flow1.length > 0) {
    const f1Buyers = flow1.filter((f) => Number(f.buyVolume || 0) > Number(f.sellVolume || 0))
      .sort((a, b) => (Number(b.buyVolume || 0) - Number(b.sellVolume || 0)) - (Number(a.buyVolume || 0) - Number(a.sellVolume || 0)));
    const f1Sellers = flow1.filter((f) => Number(f.sellVolume || 0) > Number(f.buyVolume || 0))
      .sort((a, b) => (Number(b.sellVolume || 0) - Number(b.buyVolume || 0)) - (Number(a.sellVolume || 0) - Number(a.buyVolume || 0)));
    const d1Top3Buy = f1Buyers.slice(0, 3).reduce((s, x) => s + (Number(x.buyVolume || 0) - Number(x.sellVolume || 0)), 0);
    const d1Top3Sell = f1Sellers.slice(0, 3).reduce((s, x) => s + (Number(x.sellVolume || 0) - Number(x.buyVolume || 0)), 0);
    const ratio1D = d1Top3Sell > 0 ? +(d1Top3Buy / d1Top3Sell).toFixed(2) : (d1Top3Buy > 0 ? 3.0 : 0);
    const ratio5D = top3NetSellVol > 0 ? +(top3NetBuyVol / top3NetSellVol).toFixed(2) : (top3NetBuyVol > 0 ? 3.0 : 0);

    const leadBuyer1D = leadBuyer ? flow1.find((f) => String(f.brokerId) === String(leadBuyer.brokerId)) : null;
    const leadBuyer1DNet = leadBuyer1D ? (Number(leadBuyer1D.buyVolume || 0) - Number(leadBuyer1D.sellVolume || 0)) : 0;
    const leadFlippedSeller = Boolean(leadBuyer && leadBuyer1DNet < 0 && Math.abs(leadBuyer1DNet) >= Math.max(500, d1Top3Sell * 0.15));

    let status = 'STEADY';
    let label = `Steady (1D ${ratio1D}x vs 5D ${ratio5D}x)`;
    if (leadFlippedSeller) {
      status = 'EARLY_EXIT_WARNING';
      label = `⚠️ Early Exit Warning: Lead 5D buyer #${leadBuyer.brokerId} sold ${Math.abs(leadBuyer1DNet).toLocaleString()} net today`;
    } else if (ratio1D >= Math.max(1.5, ratio5D * 1.25)) {
      status = 'ACCELERATING';
      label = `Accelerating (1D ${ratio1D}x vs 5D ${ratio5D}x)`;
    } else if (ratio1D < 0.85 && ratio5D >= 1.1) {
      status = 'FADING';
      label = `Fading Today (1D ${ratio1D}x vs 5D ${ratio5D}x)`;
    }
    flowVelocity = { status, label, ratio1D, ratio5D, leadFlippedSeller };
  }
  const leadRetention5D = flow5Metrics?.leadRetentionPct ?? null;
  const leadChurn5D = flow5Metrics?.leadChurnPct ?? null;
  const leadRetention20D = flow20Metrics?.leadRetentionPct ?? null;
  const leadChurn20D = flow20Metrics?.leadChurnPct ?? null;
  const churnVals = [leadChurn5D, leadChurn20D].filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number);
  const maxChurn = churnVals.length > 0 ? Math.max(...churnVals) : null;

  // Fix #12: Fundamentals & Promoter Lock-In
  const eps = fundamentals && Number.isFinite(Number(fundamentals.eps)) ? Number(fundamentals.eps) : null;
  const bvps = fundamentals && Number.isFinite(Number(fundamentals.bookValue ?? fundamentals.bvps))
    ? Number(fundamentals.bookValue ?? fundamentals.bvps)
    : null;
  const roe = fundamentals && Number.isFinite(Number(fundamentals.roe ?? fundamentals.roePct))
    ? Number(fundamentals.roe ?? fundamentals.roePct)
    : null;
  const peRatio = eps !== null && eps > 0 && ltp > 0 ? +(ltp / eps).toFixed(1) : null;
  const pbRatio = bvps !== null && bvps > 0 && ltp > 0 ? +(ltp / bvps).toFixed(2) : null;
  const fiscalQuarter = fundamentals?.fiscalQuarter || fundamentals?.fiscalYear || null;
  const latestDividend = fundamentals?.latestDividend || resolveLatestDividendSummary(fundamentals);
  const npl = fundamentals && Number.isFinite(Number(fundamentals.npl ?? fundamentals.npl_pct))
    ? Number(fundamentals.npl ?? fundamentals.npl_pct)
    : null;
  const car = fundamentals && Number.isFinite(Number(fundamentals.car ?? fundamentals.car_pct))
    ? Number(fundamentals.car ?? fundamentals.car_pct)
    : null;
  const lockin = evaluatePromoterLockinCliff(lockinExpiry || fundamentals?.promoterUnlockDate, tradeDate);
  const fundamentalFreshness = evaluateFundamentalFreshness(fiscalQuarter, tradeDate);
  const depthSummary = summarizeMarketDepthObir(liveMarketDepth, ltp);
  const newsSummary = summarizeCorporateNews(recentNews, { refDate: tradeDate, maxAgeDays: 30 });

  // Upgrade #5: Fundamental Risk Badges (non-blocking)
  const fundamentalRiskFlags = [];
  if (eps !== null && eps < 0) fundamentalRiskFlags.push(`⚠️ Negative EPS (Rs. ${eps.toFixed(1)})`);
  if (peRatio !== null && peRatio > 80) fundamentalRiskFlags.push(`⚠️ Extreme P/E (${peRatio}x)`);
  if (npl !== null && npl > 5.0) fundamentalRiskFlags.push(`⚠️ High NPL (${npl.toFixed(2)}%)`);
  if (car !== null && car > 0 && car < 11.0) fundamentalRiskFlags.push(`⚠️ Low CAR (${car.toFixed(1)}%)`);

  // Upgrade #3: Corporate Action / Book-Close Guard (within -14d to +10d of tradeDate)
  let bookCloseAlert = null;
  if (Array.isArray(corporateActions) && corporateActions.length > 0 && /^\d{4}-\d{2}-\d{2}$/.test(tradeDate)) {
    const refMs = Date.parse(`${tradeDate}T00:00:00Z`);
    for (const ca of corporateActions) {
      const bcRaw = String(ca?.bookCloseDate || ca?.book_close_date || ca?.date || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(bcRaw)) continue;
      const bcMs = Date.parse(`${bcRaw}T00:00:00Z`);
      if (!Number.isFinite(bcMs)) continue;
      const daysUntil = Math.round((bcMs - refMs) / 86400000);
      if (daysUntil >= -14 && daysUntil <= 10) {
        const bonus = Number(ca?.bonusShare || ca?.bonus || 0);
        const cash = Number(ca?.cashDividend || ca?.cash || 0);
        const right = Number(ca?.rightShare || ca?.right || 0);
        const parts = [];
        if (bonus > 0) parts.push(`${bonus}% Bonus`);
        if (cash > 0) parts.push(`${cash}% Cash`);
        if (right > 0) parts.push(`${right}% Right`);
        bookCloseAlert = {
          bookCloseDate: bcRaw,
          daysUntil,
          summary: parts.length > 0 ? parts.join(' + ') : (ca?.fiscalYear || 'Corporate Action'),
          isUpcoming: daysUntil >= 0,
        };
        break;
      }
    }
  }

  // Validated Stack Signals (#5, #8, #9 + FastGate_MA20)
  const ssdPct = Number.isFinite(Number(ssdEntry?.ssdPct ?? dotAudit?.ssd?.ssdPct))
    ? Number(ssdEntry?.ssdPct ?? dotAudit?.ssd?.ssdPct)
    : null;
  const ssdTop10Rank = Number.isFinite(Number(ssdEntry?.rank)) ? Number(ssdEntry.rank) : null;
  const dotStance = dotAudit?.stance || 'NONE';
  const dotTier = dotAudit?.convictionTier || 'NONE';
  const dotScore = Number(dotAudit?.dotScore || 0);
  const patternWrPct = Number.isFinite(Number(dotAudit?.historicalWinRatePct)) ? Number(dotAudit.historicalWinRatePct) : null;
  const dotAvoidOrTrap = Boolean(
    dotAudit && (dotStance === 'AVOID' || dotStance === 'EXIT_DISTRIBUTION' || dotAudit.isTrapSpike)
  );

  // Fix #8: 20-day average turnover liquidity floor (Rs. 15L avg, Rs. 5L today)
  const isIlliquid = avgTurnover20 < 1_500_000 || turnover < 500_000;
  const isHighSellConc = bcr3Sell !== null && bcr3Sell >= 55;
  const isSevereDumping =
    (top3NetSellVol > top3NetBuyVol * 1.15 && top3NetSellVol > 0) ||
    (leadSellerNet > top3NetBuyVol * 0.6 && leadSellerNet > 0) ||
    (bcr3Sell !== null && bcr3Buy !== null && bcr3Sell > 45 && bcr3Buy < bcr3Sell);

  // Fix #10: Safe macro gate fallback (NEUTRAL / SELECTIVE_50 if fastGate missing, never blind BULL)
  const fg = fastGate && typeof fastGate.exposure === 'number'
    ? fastGate
    : { exposure: 0.5, exposurePct: 50, label: 'UNVERIFIED_NEUTRAL', maxDotsSlots: 3, maxSsdSlots: 0, breadthMa20Pct: null, turnoverRatio10v60: null, isFallback: true };

  const qualifies5 = Boolean(dotStance === 'STRONG_BUY' && (dotTier === 'A+' || dotTier === 'A') && (ssdPct === null || ssdPct >= 70));
  const qualifies8 = Boolean(dotStance === 'BUY_SETUP' && ssdPct !== null && ssdPct >= 85);
  const qualifies9 = Boolean(ssdTop10Rank !== null && ssdTop10Rank <= 10 && ssdPct !== null && ssdPct >= 85 && !dotAvoidOrTrap);

  // Determine Validated Verdict & Exit Plan
  let verdictCode = 'WATCHLIST_NEUTRAL';
  let verdictBadge = '⚪ <b>WATCHLIST ONLY — NO VALIDATED EDGE</b>';
  let verdictReason = '';
  let calibratedStatsStr = 'No validated backtest edge (20d OOS baseline: 37.2% WR, -1.46% mean)';
  let planMode = 'REFERENCE'; // 'DOTS' | 'SSD_20D' | 'REFERENCE'

  const dTp = dotAudit?.tradePlan || {};
  let stopPrice = Number(dTp.stopLossPrice ?? dTp.stopLoss ?? Math.max(1, +(Math.min(ltp * 0.91, structuralFloor * 0.99)).toFixed(1)));
  let targetPrice = Number(dTp.targetPrice ?? +(ltp * 1.15).toFixed(1));
  let chaseCapPrice = Number(dTp.chaseCapPrice ?? +(ltp * 1.04).toFixed(1));
  let trailArmPrice = Number(dTp.trailArmPrice ?? +(ltp * 1.10).toFixed(1));
  let trailDropPct = Number(dTp.trailDropPct ?? 5.0);
  let maxHoldDays = Number(dTp.maxHoldDays ?? 45);
  let actionGuide = '';

  const leadBuyerName = leadBuyer
    ? escapeAnalyzeHtml(String(brokerNames[String(leadBuyer.brokerId)] || `Broker #${leadBuyer.brokerId}`).replace(/\s+(Securities|Investment|Broking|Stock|House|Limited|Ltd)\b/gi, '').trim())
    : 'N/A';
  const leadSellerName = leadSeller
    ? escapeAnalyzeHtml(String(brokerNames[String(leadSeller.brokerId)] || `Broker #${leadSeller.brokerId}`).replace(/\s+(Securities|Investment|Broking|Stock|House|Limited|Ltd)\b/gi, '').trim())
    : 'N/A';

  if (isIlliquid) {
    verdictCode = 'AVOID_ILLIQUID';
    verdictBadge = '🔴 <b>AVOID — ILLIQUID (20D AVG &lt; Rs. 15L)</b>';
    verdictReason = `20D average turnover is only <b>Rs. ${(avgTurnover20 / 1e5).toFixed(1)}L</b> (today Rs. ${(turnover / 1e5).toFixed(1)}L). Illiquid scrips averaged <b>-3.06%</b> (28.6% WR, 0.28x PF) in Blind OOS — thin prints distort broker ratios.`;
    calibratedStatsStr = '20D Illiquid Trap: 28.6% OOS WR • -3.06% mean 20d (0.28x PF)';
    actionGuide = 'STAND ASIDE. Require 20D avg turnover ≥ Rs. 20 Lakh before considering.';
  } else if (dotAvoidOrTrap || isHighSellConc || isSevereDumping) {
    verdictCode = 'AVOID_DUMP_TRAP';
    verdictBadge = '🔴 <b>AVOID — DISTRIBUTION / TRAP / SELL PRESSURE</b>';
    const reasons = [];
    if (dotStance === 'EXIT_DISTRIBUTION') reasons.push('Dots Whale Distribution Exit active');
    else if (dotStance === 'AVOID') reasons.push('Dots Veto / AVOID (high churn or weak structure)');
    if (dotAudit?.isTrapSpike) reasons.push('Trap Spike flagged (price jump without fresh institutional buying)');
    if (isHighSellConc) reasons.push(`High Seller Concentration (BCR3 Sell ${bcr3Sell}% ≥ 55%)`);
    else if (isSevereDumping) reasons.push(`Net selling led by Broker #${leadSeller?.brokerId ?? '?'} (${leadSellerName}, -${leadSellerNet.toLocaleString()} Kitta)`);
    verdictReason = `${reasons.join('; ')}. Do NOT buy into institutional distribution or trap spikes.`;
    calibratedStatsStr = 'Avoid / Dump Bucket: 38.5% OOS WR • -1.40% mean 20d (0.65x PF)';
    actionGuide = 'STAND ASIDE. Wait for Dots veto to clear and net broker flow to turn positive.';
  } else if (qualifies5 || qualifies8 || qualifies9) {
    const trackTag = qualifies5
      ? `#5 Dots Tier ${dotTier} + S_SD ${fmt(ssdPct, 1)}%`
      : (qualifies8 ? `#8 Tier-B High-Demand (S_SD ${fmt(ssdPct, 1)}%)` : `#9 Clean S_SD Top-10 (#${ssdTop10Rank}, ${fmt(ssdPct, 1)}%)`);

    if (fg.exposure === 0 && fg.isSufficientUniverse !== false) {
      verdictCode = 'STANDBY_CASH_GATE';
      verdictBadge = `🟡 <b>STANDBY (CASH GATE 0%) — QUALIFIES FOR ${escapeAnalyzeHtml(trackTag)}</b>`;
      verdictReason = `Stock passes <b>${escapeAnalyzeHtml(trackTag)}</b>, <b>BUT FastGate_MA20 is DEFENSIVE CASH (0%)</b> (Breadth ${fmt(fg.breadthMa20Pct, 1)}% &lt; 40%, Turn ${fmt(fg.turnoverRatio10v60, 2)}x, Index &lt; MA20). Hold cash until FastGate flips to SELECTIVE (50%) or RISK-ON (100%).`;
      calibratedStatsStr = qualifies5
        ? 'When Active (#5): 66.1% 4Y WR • 64.2% OOS WR • 76.2% in 2026 (5.68x PF)'
        : (qualifies8 ? 'When Active (#8): 68.6% 4Y WR • 72.1% OOS WR (1.86x PF)' : 'When Active (#9 in RISK-ON): 56.2% 4Y / 50.0% OOS WR • +40.72% OOS (2.51x PF)');
      planMode = qualifies9 && !qualifies5 && !qualifies8 ? 'SSD_20D' : 'DOTS';
      if (planMode === 'SSD_20D') {
        chaseCapPrice = +(ltp * 1.018).toFixed(1);
        maxHoldDays = 20;
      }
      actionGuide = 'DO NOT ENTER YET. Keep at top of watchlist; deploy only if FastGate flips ≥ 50% (or 100% for #9).';
    } else if (qualifies5) {
      verdictCode = 'STRONG_BUY_5';
      verdictBadge = `🟢 <b>BUY SETUP — #5 DOTS TIER ${escapeAnalyzeHtml(dotTier)} + S_SD (${fmt(ssdPct, 1)}%)</b>`;
      verdictReason = `Cleared validated <b>#5 Dots ${escapeAnalyzeHtml(dotTier)}</b> (Score ${dotScore}/100, S_SD ${fmt(ssdPct, 1)}%) with FastGate ${escapeAnalyzeHtml(fg.label)} (${fg.exposurePct}%). Real 20D liquidity Rs. ${(avgTurnover20 / 1e5).toFixed(1)}L/day; lead buyer Broker #${leadBuyer?.brokerId ?? '?'} (${leadBuyerName}).`;
      calibratedStatsStr = `4Y Portfolio: 66.1% WR (1.98x PF) • Blind OOS: 64.2% WR • 2026: 76.2% WR (5.68x PF)${patternWrPct ? ` | Pattern: ${patternWrPct.toFixed(1)}%` : ''}`;
      planMode = 'DOTS';
      actionGuide = `T+1 Open Limit ≤ Rs. ${fmt(chaseCapPrice, 1)} (+4% cap). Use Dots Trailing Exit (NO premature BE ratchet). Respect T+2 Demat lock.`;
    } else if (qualifies8) {
      verdictCode = 'HIGH_DEMAND_BUY_8';
      verdictBadge = `🟢 <b>BUY SETUP — #8 HIGH-DEMAND TIER-B (S_SD ${fmt(ssdPct, 1)}%)</b>`;
      verdictReason = `Cleared validated <b>#8 Tier-B BUY_SETUP + S_SD ≥ 85%</b> (S_SD ${fmt(ssdPct, 1)}%, Dot Score ${dotScore}/100) with FastGate ${escapeAnalyzeHtml(fg.label)} (${fg.exposurePct}%).`;
      calibratedStatsStr = '4Y Portfolio: 68.6% WR (2.08x PF) • Blind OOS: 72.1% WR (+29.05%, 1.86x PF)';
      planMode = 'DOTS';
      actionGuide = `T+1 Open Limit ≤ Rs. ${fmt(chaseCapPrice, 1)}. Follow Dots Trailing Exit & hard SL Rs. ${fmt(stopPrice, 1)} after T+2 lock.`;
    } else if (qualifies9 && fg.exposure >= 1.0) {
      verdictCode = 'CLEAN_SSD_20D_9';
      verdictBadge = `🟢 <b>MOMENTUM BUY — #9 CLEAN S_SD TOP-10 (#${ssdTop10Rank}, ${fmt(ssdPct, 1)}%)</b>`;
      verdictReason = `Ranked <b>#${ssdTop10Rank}</b> in <b>#9 Clean S_SD 20d Momentum</b> (Dots AVOID/Traps excluded) with <b>FastGate RISK-ON (100%)</b> active.`;
      calibratedStatsStr = '4Y Portfolio: 56.2% WR (+203.4%, 2.51x PF) • Blind OOS: 50.0% WR (+40.72%, 2.02x PF)';
      planMode = 'SSD_20D';
      chaseCapPrice = +(ltp * 1.018).toFixed(1);
      maxHoldDays = 20;
      actionGuide = `T+1 Open entry ONLY if gap ≤ +1.8% (Rs. ${fmt(chaseCapPrice, 1)}). Hold fixed 20 sessions (no tight stops); respect T+2 lock.`;
    } else {
      verdictCode = 'STANDBY_CHOP_GATE';
      verdictBadge = `🟡 <b>STANDBY (CHOP DEFENSE) — #9 CLEAN S_SD (#${ssdTop10Rank}, ${fmt(ssdPct, 1)}%)</b>`;
      verdictReason = `Qualifies for <b>#9 Clean S_SD Top-10</b>, but FastGate is only <b>SELECTIVE (50%)</b>. In 2026 chop, #9 dropped to 41.7% WR — wait for <b>RISK-ON (100%)</b> (Index &gt; MA20 &amp; Breadth ≥ 45%) or a #5/#8 Dots confirmation.`;
      calibratedStatsStr = '#9 Clean S_SD requires RISK-ON (100%) — 4Y: 56.2% WR (2.51x PF) | 2026 chop: 41.7% WR';
      planMode = 'SSD_20D';
      chaseCapPrice = +(ltp * 1.018).toFixed(1);
      maxHoldDays = 20;
      actionGuide = 'HOLD OFF in SELECTIVE (50%) chop. Deploy into #9 only when FastGate turns RISK-ON (100%).';
    }
  } else {
    verdictCode = 'WATCHLIST_NEUTRAL';
    verdictBadge = '⚪ <b>WATCHLIST ONLY — NO VALIDATED BUY SIGNAL</b>';
    verdictReason = `Did not clear #5 Dots STRONG_BUY (Tier ${escapeAnalyzeHtml(dotTier)}, Score ${dotScore}/100), #8 Tier-B S_SD ≥ 85%, or #9 Clean S_SD Top-10${ssdPct !== null ? ` (S_SD ${fmt(ssdPct, 1)}%)` : ''}. Unvalidated chart patterns alone showed negative OOS expectancy (-1.87%).`;
    actionGuide = 'WAIT. Deploy capital only into validated #5 / #8 / #9 setups when FastGate permits.';
  }

  if (lockin.active) {
    verdictReason += ` ⚠️ <b>Promoter Lock-In Cliff:</b> unlocks ${lockin.expiryDate} (${lockin.daysUntil >= 0 ? `in ${lockin.daysUntil}d` : `${Math.abs(lockin.daysUntil)}d ago`}).`;
  }

  // Definite Overall Action Tier (STRONG BUY / BUY / HOLD / STANDBY / WATCH / EXIT / AVOID)
  let overallCall = 'HOLD / WATCH';
  let overallTier = 'Tier 4';
  let overallEmoji = '⚪';
  let newBuyerCall = 'WAIT (No Validated Edge)';
  let holderCall = `HOLD with Stop Rs. ${fmt(stopPrice, 1)}`;

  if (verdictCode === 'STRONG_BUY_5') {
    overallCall = 'STRONG BUY';
    overallTier = 'Tier 1';
    overallEmoji = '🟢';
    newBuyerCall = `BUY ≤ Rs. ${fmt(chaseCapPrice, 1)}`;
    holderCall = `HOLD / TRAIL (SL Rs. ${fmt(stopPrice, 1)})`;
  } else if (verdictCode === 'HIGH_DEMAND_BUY_8' || verdictCode === 'CLEAN_SSD_20D_9') {
    overallCall = 'BUY';
    overallTier = 'Tier 2';
    overallEmoji = '🟢';
    newBuyerCall = `BUY ≤ Rs. ${fmt(chaseCapPrice, 1)}`;
    holderCall = verdictCode === 'CLEAN_SSD_20D_9' ? 'HOLD (20-Session Track)' : `HOLD / TRAIL (SL Rs. ${fmt(stopPrice, 1)})`;
  } else if (verdictCode === 'STANDBY_CASH_GATE' || verdictCode === 'STANDBY_CHOP_GATE') {
    overallCall = 'HOLD / STANDBY';
    overallTier = 'Tier 3';
    overallEmoji = '🟡';
    newBuyerCall = fg.exposure === 0 ? 'WAIT (Cash Gate 0%)' : 'WAIT (Needs RISK-ON 100%)';
    holderCall = `HOLD (Hard SL Rs. ${fmt(stopPrice, 1)})`;
  } else if (verdictCode === 'AVOID_DUMP_TRAP') {
    overallCall = (dotStance === 'EXIT_DISTRIBUTION' || dotAudit?.isTrapSpike || isSevereDumping) ? 'EXIT' : 'AVOID';
    overallTier = 'Tier 5';
    overallEmoji = '🔴';
    newBuyerCall = 'DO NOT BUY';
    holderCall = 'EXIT / BOOK OUT';
  } else if (verdictCode === 'AVOID_ILLIQUID') {
    overallCall = 'AVOID';
    overallTier = 'Tier 5';
    overallEmoji = '🔴';
    newBuyerCall = 'DO NOT BUY (Illiquid)';
    holderCall = 'TRIM ON BOUNCE / EXIT';
  }

  // Upgrade #1: Position-Aware Mode when user supplies buy price (/analyze SYMBOL BUY_PRICE)
  let userPosition = null;
  const buyPx = Number(userBuyPrice);
  if (Number.isFinite(buyPx) && buyPx > 0 && ltp > 0) {
    const grossPnlPct = +(((ltp - buyPx) / buyPx) * 100).toFixed(2);
    const { netReturnPct } = calculateNepseNetReturn(buyPx, ltp, Math.max(buyPx * 100, 100_000), 0.05);
    const netPnlPct = Number.isFinite(netReturnPct) ? netReturnPct : grossPnlPct;
    let positionCall = `🟡 HOLD (Hard SL Rs. ${fmt(stopPrice, 1)})`;
    if (verdictCode === 'AVOID_DUMP_TRAP') {
      positionCall = '🔴 EXIT NOW — Institutional Distribution / Trap Active';
    } else if (ltp <= stopPrice) {
      positionCall = `🔴 STOP-LOSS HIT (≤ Rs. ${fmt(stopPrice, 1)}) — CUT POSITION`;
    } else if (ltp >= targetPrice) {
      positionCall = `🟢 TARGET HIT (≥ Rs. ${fmt(targetPrice, 1)}) — BOOK PROFIT / TRAIL`;
    } else if (ltp >= trailArmPrice) {
      positionCall = `🟢 TRAIL ARMED — Protect Gains (-${fmt(trailDropPct, 1)}% trail)`;
    } else if (netPnlPct >= 5) {
      positionCall = `🟢 IN PROFIT — HOLD (Trail arms @ Rs. ${fmt(trailArmPrice, 1)})`;
    }
    userPosition = { buyPrice: +buyPx.toFixed(2), source: userPositionSource === 'tracked' ? 'tracked' : 'manual', grossPnlPct, netPnlPct, positionCall };
  }

  // Fix #5: Capital-capped 1% risk position sizing
  const refStopForSizing = planMode === 'SSD_20D' ? +(ltp * 0.91).toFixed(1) : stopPrice;
  const sizing1L = computeCappedPositionSize({ portfolioNpr: 100_000, riskFraction: 0.01, entryPrice: ltp, stopPrice: refStopForSizing });
  const sizing5L = computeCappedPositionSize({ portfolioNpr: 500_000, riskFraction: 0.01, entryPrice: ltp, stopPrice: refStopForSizing });

  const formatDesk = (item, isSeller = false) => {
    const name = escapeAnalyzeHtml(String(brokerNames[String(item.brokerId)] || `Broker #${item.brokerId}`).replace(/\s+(Securities|Investment|Broking|Stock|House|Limited|Ltd)\b/gi, '').trim());
    const bVol = Number(item.buyVolume || 0);
    const sVol = Number(item.sellVolume || 0);
    if (isSeller) {
      const avg = sVol > 0 ? +(Number(item.sellAmount || 0) / sVol).toFixed(1) : ltp;
      return { brokerId: item.brokerId, name, vol: sVol, net: Math.max(0, sVol - bVol), avg };
    }
    const avg = bVol > 0 ? +(Number(item.buyAmount || 0) / bVol).toFixed(1) : ltp;
    const net = bVol - sVol;
    const retPct = bVol > 0 ? Math.max(0, Math.min(100, Math.round((net / bVol) * 100))) : 0;
    const churnPct = bVol > 0 ? Math.min(100, Math.round((sVol / bVol) * 100)) : 0;
    return { brokerId: item.brokerId, name, vol: bVol, net, retPct, churnPct, avg, amtCr: +(Number(item.buyAmount || 0) / 1e7).toFixed(2) };
  };

  // ── Market structure (HH/HL/LH/LL), Strong Support & Distribution zones, NEPSE S/R & per-section verdicts ──
  const zoneBarsTail = (safePostGapOnly ? zoneAscBars : adjAscBars).slice(-260);
  const formattedTopBuyers = top3Buyers.map((b) => formatDesk(b, false));
  const formattedTopSellers = top3Sellers.map((s) => formatDesk(s, true));
  const swing = detectSwingStructure(zoneBarsTail, { k: 3, equalTolerancePct: 1.5, macroK: 8 });
  const bounce = computeBounceMetrics({ ltp, swing, low52w });
  const extras = computePriceContextExtras(zoneHistDesc, ltp, { high52w, low52w });
  const keyZones = computeStockKeyZones({
    ascBars: zoneBarsTail,
    ltp,
    swing,
    ema20,
    ema50,
    ema200,
    low52w,
    high52w,
    avgBrokerBuyPrice: top3GrossBuyVol > 0 ? avgBrokerPrice : null,
    avgSellerPrice,
    vwap5D: vwapData?.vwap5D ?? null,
    vwap15D: vwapData?.vwap15D ?? null,
    vwap1M: vwapData?.vwap1M ?? null,
    pocPrice,
    supplyWall: depthSummary?.supplyWall || null,
    topBuyers: formattedTopBuyers,
    topSellers: formattedTopSellers,
  });
  const liveZoneStatus = evaluateLiveZoneStatus({
    liveLtp: (liveQuote && Number(liveQuote.price) > 0) ? Number(liveQuote.price) : null,
    keyZones,
  });
  const nepseLevels = Array.isArray(nepseIndexSeries) && nepseIndexSeries.length >= 25
    ? computeNepseIndexLevels(nepseIndexSeries)
    : null;
  const verdicts = {
    fundamental: buildFundamentalVerdict(
      { eps, peRatio, pbRatio, roe, npl, car },
      { sectorMedianPe: sectorPeers?.sectorMedianPe ?? null, isStale: Boolean(fundamentalFreshness?.isStale) },
    ),
    brokerFlow: buildBrokerFlowVerdict({
      bcr3Spread,
      leadRetention5D,
      leadChurn20D,
      distFromBrokerPct,
      rvol,
      isIlliquid,
      isSevereDumping,
      isHighSellConc,
      flowVelocity,
    }),
    priceContext: buildPriceContextVerdict({ ltp, ema20, ema50, ema200, rsi14, rsVsNepse20Pct, swing, bounce, keyZones }),
  };

  return {
    symbol: cleanSym,
    compName,
    sector,
    tradeDate,
    isStaleData,
    staleDaysLag,
    latestSessionDate,
    price: { ltp, open, high, low, prevClose, pChange, volume, turnover, avgVol20, avgTurnover20, rvol, ema20: round(ema20, 2), ema50: ema50 !== null ? round(ema50, 2) : null, ema200: ema200 !== null ? round(ema200, 2) : null, rsi14, distFromEmaPct, high52w, low52w, distFrom52wHighPct, stockRet20Pct, rsVsNepse20Pct, trendStructure, minClose20, maxClose20, closeBasePct, baseCategory, pocPrice, pocBinSize, pocDistPct, clvPct, wickPct, structuralFloor, swing, bounce, extras, keyZones, wasCorporateAdjusted, unadjustedGap, liveZoneStatus },
    nepseLevels,
    verdicts,
    fastGate: fg,
    liveQuote: (liveQuote && Number(liveQuote.price) > 0) ? liveQuote : null,
    userPosition,
    standbyRank: (standbyRank && Number(standbyRank.rank) > 0 && Number(standbyRank.total) > 0) ? standbyRank : null,
    sectorPeers: sectorPeers || null,
    depthSummary,
    newsSummary,
    fundamentalRiskFlags,
    bookCloseAlert,
    validated: {
      verdictCode,
      verdictBadge,
      overallCall,
      overallTier,
      overallEmoji,
      newBuyerCall,
      holderCall,
      verdictReason,
      calibratedStatsStr,
      dotStance,
      dotTier,
      dotScore,
      patternWrPct,
      ssdPct,
      ssdTop10Rank,
      qualifies5,
      qualifies8,
      qualifies9,
      isIlliquid,
      isHighSellConc,
      isSevereDumping,
      dotAvoidOrTrap,
    },
    tradePlan: {
      planMode,
      chaseCapPrice: round(chaseCapPrice, 1),
      targetPrice: round(targetPrice, 1),
      trailArmPrice: round(trailArmPrice, 1),
      trailDropPct: round(trailDropPct, 1),
      stopPrice: round(stopPrice, 1),
      slPct: ltp > 0 ? +(((ltp - stopPrice) / ltp) * 100).toFixed(1) : null,
      maxHoldDays,
      actionGuide,
    },
    sizing: { portfolio1L: sizing1L, portfolio5L: sizing5L },
    fundamentals: { eps, peRatio, bvps, pbRatio, roe, npl, car, fiscalQuarter, latestDividend, source: fundamentals?.source || null, freshness: fundamentalFreshness, lockin },
    broker: {
      avgBrokerPrice,
      distFromBrokerPct,
      avgSellerPrice,
      distFromSellerPct,
      vwap5D: vwapData?.vwap5D ?? null,
      vwap15D: vwapData?.vwap15D ?? null,
      vwap1M: vwapData?.vwap1M ?? null,
      bcr3Buy,
      bcr3Sell,
      bcr3Spread,
      leadRetention5D,
      leadChurn5D,
      leadRetention20D,
      leadChurn20D,
      maxChurn,
      flowVelocity,
      flow20Summary,
      top3Buyers: formattedTopBuyers,
      top3Sellers: formattedTopSellers,
    },
  };
}

/**
 * Formats the validated Deep Stock Audit into clean Telegram HTML (< 4096 chars).
 */
export function formatStockDeepAnalysisTelegramHtml(a) {
  const p = a.price;
  const v = a.validated;
  const fg = a.fastGate;
  const tp = a.tradePlan;
  const f = a.fundamentals;
  const b = a.broker;
  const s1 = a.sizing.portfolio1L;
  const s5 = a.sizing.portfolio5L;

  const pChgSign = p.pChange >= 0 ? '+' : '';
  const fgShort = fg.exposure === 0
    ? `🛡️ DEFENSIVE CASH (0%)`
    : (fg.exposure >= 1 ? `🟢 RISK-ON (100%)` : `⚖️ SELECTIVE (50%)`);
  const fgDetail = fg.breadthMa20Pct !== null
    ? ` (MA20 Breadth ${fmt(fg.breadthMa20Pct, 1)}%, Turn ${fmt(fg.turnoverRatio10v60, 2)}x)`
    : '';

  const lines = [
    `📊 <b>DEEP STOCK AUDIT: <code>$${escapeAnalyzeHtml(a.symbol)}</code></b> (${escapeAnalyzeHtml(a.compName)})`,
    `<b>Session Close:</b> <code>${escapeAnalyzeHtml(a.tradeDate)}</code> | <b>Sector:</b> ${escapeAnalyzeHtml(a.sector)}`,
    `<b>Close Price:</b> <b>Rs. ${fmt(p.ltp, 2)}</b> (${pChgSign}${fmt(p.pChange, 2)}% vs prev close Rs. ${fmt(p.prevClose, 1)})`,
    ...(a.liveQuote ? [`⚡ <b>Live Intraday LTP:</b> <b>Rs. ${fmt(a.liveQuote.price, 2)}</b>${a.liveQuote.date ? ` (${escapeAnalyzeHtml(a.liveQuote.date)})` : ''}${p.liveZoneStatus ? ` — <i>${escapeAnalyzeHtml(p.liveZoneStatus)}</i>` : ''}`] : []),
    `🚦 <b>FastGate_MA20:</b> ${fgShort}${fgDetail}`,
  ];

  if (a.nepseLevels) {
    const nl = a.nepseLevels;
    const ns = nl.strongSupport;
    const nr = nl.strongResistance;
    const ns2 = nl.secondarySupport && nl.secondarySupport.strengthLabel !== 'WEAK' ? nl.secondarySupport : null;
    const nr2 = nl.secondaryResistance && nl.secondaryResistance.strengthLabel !== 'WEAK' ? nl.secondaryResistance : null;
    const supStr = ns ? `<b>${fmt(ns.low, 0)}–${fmt(ns.high, 0)}</b> (${fmt(ns.distPct, 1)}%, ${ns.strengthLabel}: ${ns.factors.slice(0, 2).join(' + ')})${ns2 ? ` | Next: ${fmt(ns2.low, 0)}–${fmt(ns2.high, 0)}` : ''}` : 'N/A';
    const resStr = nr ? `<b>${fmt(nr.low, 0)}–${fmt(nr.high, 0)}</b> (+${fmt(nr.distPct, 1)}%, ${nr.strengthLabel}: ${nr.factors.slice(0, 2).join(' + ')})${nr2 ? ` | Next: ${fmt(nr2.low, 0)}–${fmt(nr2.high, 0)}` : ''}` : 'N/A';
    const idxTrend = nl.swing?.label && !/INSUFFICIENT/.test(nl.swing.label) ? ` | ${escapeAnalyzeHtml(nl.swing.label)}` : '';
    lines.push(
      `📈 <b>NEPSE Index (${fmt(nl.close, 1)}${idxTrend}):</b>`,
      `• <b>NEPSE Support:</b> ${supStr}`,
      `• <b>NEPSE Resistance:</b> ${resStr}`,
    );
  }

  if (a.isStaleData) {
    lines.push(`⚠️ <b>Stale Data Notice:</b> Last ledger bar is <code>${escapeAnalyzeHtml(a.tradeDate)}</code> (${a.staleDaysLag}d behind latest session <code>${escapeAnalyzeHtml(a.latestSessionDate)}</code>).`);
  }

  lines.push(
    `━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `📌 <b>OVERALL VERDICT:</b> ${v.overallEmoji || '⚪'} <b>${escapeAnalyzeHtml(v.overallCall || 'WATCH')}</b> <i>(${escapeAnalyzeHtml(v.overallTier || 'Tier 4')})</i>`,
    `• <b>New Buyers:</b> ${escapeAnalyzeHtml(v.newBuyerCall || 'WAIT')} | <b>Existing Holders:</b> ${escapeAnalyzeHtml(v.holderCall || 'HOLD')}`,
  );
  if (a.standbyRank && (v.verdictCode === 'STANDBY_CASH_GATE' || v.verdictCode === 'STANDBY_CHOP_GATE')) {
    lines.push(`• <b>Watchlist Priority:</b> <b>#${a.standbyRank.rank} of ${a.standbyRank.total}</b> Qualifying Standby Picks`);
  }
  if (a.userPosition) {
    const up = a.userPosition;
    const netSign = up.netPnlPct >= 0 ? '+' : '';
    const srcTag = up.source === 'tracked' ? 'Tracked @ ' : 'Buy ';
    lines.push(
      `💼 <b>YOUR POSITION (${srcTag}Rs. ${fmt(up.buyPrice, 1)}):</b> Net P&amp;L <b>${netSign}${fmt(up.netPnlPct, 2)}%</b> <i>(after fees + 5% CGT)</i>`,
      `• <b>Call:</b> ${escapeAnalyzeHtml(up.positionCall)}`,
    );
  }
  if (Array.isArray(a.fundamentalRiskFlags) && a.fundamentalRiskFlags.length > 0) {
    lines.push(`• <b>Quality Flags:</b> ${a.fundamentalRiskFlags.map(escapeAnalyzeHtml).join(' | ')}`);
  }
  if (a.bookCloseAlert) {
    const bc = a.bookCloseAlert;
    const timing = bc.isUpcoming
      ? (bc.daysUntil === 0 ? 'TODAY' : `in ${bc.daysUntil}d`)
      : `${Math.abs(bc.daysUntil)}d ago`;
    lines.push(`• 📅 <b>Book-Close Alert:</b> <code>${escapeAnalyzeHtml(bc.bookCloseDate)}</code> (${timing}) — ${escapeAnalyzeHtml(bc.summary)}`);
  }
  if (a.newsSummary && Array.isArray(a.newsSummary.eventFlags) && a.newsSummary.eventFlags.length > 0) {
    lines.push(`• 📰 <b>Event Flags:</b> ${a.newsSummary.eventFlags.map((fl) => `<code>${escapeAnalyzeHtml(fl)}</code>`).join(' | ')}`);
  }
  lines.push(
    ``,
    `⚖️ <b>1. VALIDATED VERDICT &amp; CALIBRATED EDGE:</b>`,
    v.verdictBadge,
    `• <b>Stack Status:</b> Dots <b>${escapeAnalyzeHtml(v.dotStance)}</b> (Tier ${escapeAnalyzeHtml(v.dotTier)}, ${v.dotScore}/100) | <b>S_SD:</b> ${v.ssdPct !== null ? `${fmt(v.ssdPct, 1)}%` : 'N/A'}${v.ssdTop10Rank ? ` (#${v.ssdTop10Rank} Clean Top-10)` : ''}`,
    `• <b>Calibrated Backtest:</b> <i>${escapeAnalyzeHtml(v.calibratedStatsStr)}</i>`,
    `• <b>Why:</b> ${v.verdictReason}`,
    ``,
    `🎯 <b>2. VALIDATED TRADE PLAN &amp; 1% RISK SIZING:</b>`,
  );

  const isStandbyOrAvoid = !['STRONG_BUY_5', 'HIGH_DEMAND_BUY_8', 'CLEAN_SSD_20D_9'].includes(v.verdictCode);
  if (tp.planMode === 'SSD_20D') {
    lines.push(
      `• <b>Style:</b> #9 Clean S_SD Fixed 20-Session Hold${isStandbyOrAvoid ? ' <i>(Standby / Reference Only)</i>' : ''}`,
      `• <b>Pre-Open Gap Cap (+1.8%):</b> ≤ <code>Rs. ${fmt(tp.chaseCapPrice, 1)}</code> | <b>Hold:</b> 20 sessions (CDSC T+2 lock)`,
      `• <b>Risk Reference (-9%):</b> ~Rs. ${fmt(p.ltp * 0.91, 1)} <i>(No tight stops or early ratchets on S_SD)</i>`,
    );
  } else {
    lines.push(
      `• <b>Style:</b> Empirical Dots Trailing Plan${isStandbyOrAvoid ? ' <i>(Standby / Reference Only)</i>' : ''}`,
      `• <b>Chase Cap:</b> ≤ <code>Rs. ${fmt(tp.chaseCapPrice, 1)}</code> | <b>TP:</b> <code>Rs. ${fmt(tp.targetPrice, 1)}</code> | <b>Trail:</b> <code>Rs. ${fmt(tp.trailArmPrice, 1)}</code> (-${fmt(tp.trailDropPct, 1)}%)`,
      `• <b>Hard Stop-Loss:</b> <code>Rs. ${fmt(tp.stopPrice, 1)}</code> (-${fmt(tp.slPct, 1)}%) | <b>Max Hold:</b> ${tp.maxHoldDays}d <i>(No premature BE shakeout)</i>`,
    );
  }
  lines.push(
    `• <b>Action:</b> ${escapeAnalyzeHtml(tp.actionGuide)}`,
    `• <b>1L Port (≤1% Risk):</b> <b>${s1.shares} Kitta</b> (~Rs. ${s1.deployedNpr.toLocaleString()} | Risk ${s1.actualRiskPct}%${s1.isCappedByCapital ? ', cap-limited' : ''})`,
    `• <b>5L Port (≤1% Risk):</b> <b>${s5.shares} Kitta</b> (~Rs. ${s5.deployedNpr.toLocaleString()} | Risk ${s5.actualRiskPct}%${s5.isCappedByCapital ? ', cap-limited' : ''})`,
    ``,
    `📑 <b>3. FUNDAMENTALS &amp; VALUATION:</b>`,
  );

  const hasFund = f.eps !== null || f.bvps !== null || f.roe !== null;
  if (hasFund) {
    const qLabel = f.freshness?.label || f.fiscalQuarter || null;
    lines.push(
      `• <b>EPS:</b> ${f.eps !== null ? `Rs. ${fmt(f.eps, 2)}` : 'N/A'} | <b>P/E:</b> ${f.peRatio !== null ? `${fmt(f.peRatio, 1)}x` : (f.eps !== null && f.eps <= 0 ? 'Negative' : 'N/A')} | <b>ROE:</b> ${f.roe !== null ? `${fmt(f.roe, 1)}%` : 'N/A'}`,
      `• <b>Book Value:</b> ${f.bvps !== null ? `Rs. ${fmt(f.bvps, 1)}` : 'N/A'} | <b>P/B:</b> ${f.pbRatio !== null ? `${fmt(f.pbRatio, 2)}x` : 'N/A'}${qLabel ? ` <i>(${escapeAnalyzeHtml(qLabel)})</i>` : ''}`,
    );
    if (f.latestDividend) {
      const divParts = [];
      if (f.latestDividend.bonus > 0) divParts.push(`Bonus ${fmt(f.latestDividend.bonus, 1)}%`);
      if (f.latestDividend.cash > 0) divParts.push(`Cash ${fmt(f.latestDividend.cash, 1)}%`);
      if (divParts.length > 0) {
        lines.push(`• 🎁 <b>Last Dividend:</b> ${divParts.join(' + ')}${f.latestDividend.fy ? ` <i>(${escapeAnalyzeHtml(f.latestDividend.fy)})</i>` : ''}`);
      }
    }
  } else {
    lines.push(`• <i>Fundamental ratios unavailable for this scrip in latest snapshot.</i>`);
  }
  if (a.sectorPeers && a.sectorPeers.peerCount > 1) {
    const sp = a.sectorPeers;
    const rankStr = sp.rankInSector ? `Rank <b>#${sp.rankInSector} of ${sp.peerCount}</b>` : `${sp.peerCount} peers`;
    const retStr = (sp.stockRet5dPct !== null && sp.sectorAvgRet5dPct !== null)
      ? ` | 5D: <b>${sp.stockRet5dPct >= 0 ? '+' : ''}${fmt(sp.stockRet5dPct, 1)}%</b> vs Sector <b>${sp.sectorAvgRet5dPct >= 0 ? '+' : ''}${fmt(sp.sectorAvgRet5dPct, 1)}%</b>`
      : '';
    const peStr = (f.peRatio !== null && sp.sectorMedianPe !== null)
      ? ` | P/E: ${fmt(f.peRatio, 1)}x vs Med ${fmt(sp.sectorMedianPe, 1)}x`
      : '';
    lines.push(`• 🏦 <b>Sector Peer (${escapeAnalyzeHtml(sp.sectorName || a.sector)}):</b> ${rankStr}${retStr}${peStr}`);
  }
  if (a.newsSummary && Array.isArray(a.newsSummary.items) && a.newsSummary.items.length > 0) {
    const topN = a.newsSummary.items[0];
    const dtTag = topN.date ? ` (${escapeAnalyzeHtml(topN.date)})` : '';
    const tagPrefix = topN.eventTag ? `[${escapeAnalyzeHtml(topN.eventTag)}] ` : '';
    lines.push(`• 📰 <b>Latest News${dtTag}:</b> ${tagPrefix}${escapeAnalyzeHtml(topN.title)}`);
  }
  if (f.lockin.active) {
    lines.push(`• 🚨 <b>Promoter Lock-In Cliff:</b> Unlocks <code>${escapeAnalyzeHtml(f.lockin.expiryDate)}</code> (${f.lockin.daysUntil >= 0 ? `in ${f.lockin.daysUntil}d` : `${Math.abs(f.lockin.daysUntil)}d ago`})`);
  } else if (f.lockin.expiryDate) {
    const pastNote = f.lockin.daysUntil !== null && f.lockin.daysUntil < 0
      ? `🔓 <b>Promoter Lock-In:</b> Unlocked (since ${escapeAnalyzeHtml(f.lockin.expiryDate)})`
      : `🛡️ <b>Promoter Lock-In:</b> Locked (unlock ${escapeAnalyzeHtml(f.lockin.expiryDate)}, ${f.lockin.daysUntil}d)`;
    lines.push(`• ${pastNote}`);
  }

  const verdictLines = (vd, title) => {
    if (!vd) return [];
    const why = (vd.reasons || []).slice(0, 3).map(escapeAnalyzeHtml).join('; ');
    return [
      `• 🧭 <b>${title}:</b> ${vd.emoji || ''} <b>${escapeAnalyzeHtml(vd.label)}</b>`,
      ...(why ? [`   <i>↳ ${why}</i>`] : []),
    ];
  };
  lines.push(...verdictLines(a.verdicts?.fundamental, 'Fundamental Verdict'));

  lines.push(
    ``,
    `🏛️ <b>4. INSTITUTIONAL BROKER FLOW &amp; LIQUIDITY:</b>`,
    ...verdictLines(a.verdicts?.brokerFlow, 'Broker Flow Verdict'),
    `• <b>Liquidity (20D Avg):</b> <b>Rs. ${(p.avgTurnover20 / 1e5).toFixed(1)}L/day</b> (Today: Rs. ${(p.turnover / 1e5).toFixed(1)}L | ${p.rvol}x avg vol) ${v.isIlliquid ? '⛔' : '✅'}`,
    `• <b>Average Broker Buy Price (Cost Basis):</b> <b>Rs. ${fmt(b.avgBrokerPrice, 1)}</b> (${b.distFromBrokerPct >= 0 ? '+' : ''}${fmt(b.distFromBrokerPct, 1)}% from close)${b.avgSellerPrice ? ` | <b>Top Seller Dist. Avg:</b> <b>Rs. ${fmt(b.avgSellerPrice, 1)}</b>` : ''}`,
    `• <b>Multi-Timeframe VWAP:</b> 5D: <b>${b.vwap5D ? `Rs. ${b.vwap5D}` : 'N/A'}</b> | 15D: <b>${b.vwap15D ? `Rs. ${b.vwap15D}` : 'N/A'}</b> | 1M: <b>${b.vwap1M ? `Rs. ${b.vwap1M}` : 'N/A'}</b>`,
    `• <b>BCR3 Buy vs Sell (5D):</b> <b>${b.bcr3Buy !== null ? `${b.bcr3Buy}%` : 'N/A'}</b> vs <b>${b.bcr3Sell !== null ? `${b.bcr3Sell}%` : 'N/A'}</b> (Net Spread: <b>${b.bcr3Spread !== null ? `${b.bcr3Spread >= 0 ? '+' : ''}${b.bcr3Spread}%` : 'N/A'}</b>)`,
    ...(a.depthSummary ? [`• 📖 <b>Live Depth (OBIR ${a.depthSummary.obir >= 0 ? '+' : ''}${a.depthSummary.obir} — ${escapeAnalyzeHtml(a.depthSummary.obirLabel)}):</b> Bid ${a.depthSummary.totalBidQty.toLocaleString()} vs Ask ${a.depthSummary.totalAskQty.toLocaleString()}${a.depthSummary.spread !== null ? ` | Spread Rs. ${fmt(a.depthSummary.spread, 1)}` : ''}${a.depthSummary.supplyWall ? ` | ⚠️ Sell Wall ${a.depthSummary.supplyWall.qty.toLocaleString()} @ Rs. ${fmt(a.depthSummary.supplyWall.price, 1)}` : ''}`] : []),
    ...(b.flowVelocity ? [`• <b>Flow Velocity (1D vs 5D):</b> ${escapeAnalyzeHtml(b.flowVelocity.label)}`] : []),
    ...(b.flow20Summary && b.flow20Summary.leadBuyer ? [`• <b>20D Institutional Flow:</b> BCR3 Spread <b>${b.flow20Summary.bcr3Spread20 !== null ? `${b.flow20Summary.bcr3Spread20 >= 0 ? '+' : ''}${b.flow20Summary.bcr3Spread20}%` : 'N/A'}</b> | Lead Buyer: #${b.flow20Summary.leadBuyer.brokerId} ${b.flow20Summary.leadBuyer.name} (${b.flow20Summary.leadBuyer.net >= 0 ? '+' : ''}${b.flow20Summary.leadBuyer.net.toLocaleString()} @ Rs. ${b.flow20Summary.leadBuyer.avg})${b.flow20Summary.leadSeller && b.flow20Summary.leadSeller.net > 0 ? ` | Lead Seller: #${b.flow20Summary.leadSeller.brokerId} (-${b.flow20Summary.leadSeller.net.toLocaleString()} @ Rs. ${b.flow20Summary.leadSeller.avg})` : ''}`] : []),
    `• <b>Wash-Churn Audit:</b> 5D Ret <b>${b.leadRetention5D ?? 'N/A'}%</b> (Churn ${b.leadChurn5D ?? 'N/A'}%) | 20D Ret <b>${b.leadRetention20D ?? 'N/A'}%</b> (Churn ${b.leadChurn20D ?? 'N/A'}%)`,
  );

  if (b.top3Buyers.length > 0) {
    lines.push(`• <b>Top Buyers (5D):</b>`);
    b.top3Buyers.forEach((d, i) => {
      lines.push(`  ${i + 1}. <b>#${d.brokerId} ${d.name}:</b> ${d.vol.toLocaleString()} (Net ${d.net >= 0 ? '+' : ''}${d.net.toLocaleString()} | Ret ${d.retPct}%) @ Rs. ${d.avg}`);
    });
  }
  if (b.top3Sellers.length > 0) {
    lines.push(`• <b>Top Sellers (5D):</b>`);
    b.top3Sellers.forEach((d, i) => {
      lines.push(`  ${i + 1}. <b>#${d.brokerId} ${d.name}:</b> Sold ${d.vol.toLocaleString()} (Net -${d.net.toLocaleString()}) @ Rs. ${d.avg}`);
    });
  }

  const emaStackStr = [
    `20E: ${fmt(p.ema20, 1)}`,
    p.ema50 !== null ? `50E: ${fmt(p.ema50, 1)}` : null,
    p.ema200 !== null ? `200E: ${fmt(p.ema200, 1)}` : null,
  ].filter(Boolean).join(' | ');
  const rsiTag = p.rsi14 !== null
    ? ` | <b>RSI(14):</b> ${fmt(p.rsi14, 1)}${p.rsi14 >= 72 ? ' ⚠️OB' : (p.rsi14 <= 30 ? ' OS' : '')}`
    : '';
  const rsStr = p.rsVsNepse20Pct !== null
    ? ` | <b>20D RS vs NEPSE:</b> ${p.rsVsNepse20Pct >= 0 ? '+' : ''}${fmt(p.rsVsNepse20Pct, 1)}%`
    : '';

  const sw = p.swing || null;
  const bn = p.bounce || null;
  const ex = p.extras || null;
  const kz = p.keyZones || null;
  const sgn = (v) => (v >= 0 ? '+' : '');
  const structureLines = [];
  if (sw && sw.label && !/INSUFFICIENT/.test(sw.label)) {
    const hSeq = sw.highSeq && sw.lastSwingHigh !== null ? `Highs ${fmt(sw.prevSwingHigh, 1)}→${fmt(sw.lastSwingHigh, 1)} (${sw.highSeq})` : null;
    const lSeq = sw.lowSeq && sw.lastSwingLow !== null ? `Lows ${fmt(sw.prevSwingLow, 1)}→${fmt(sw.lastSwingLow, 1)} (${sw.lowSeq})` : null;
    const macroTag = sw.macroLabel && sw.macroLabel !== sw.label ? ` | <b>Macro:</b> ${escapeAnalyzeHtml(sw.macroLabel)}` : '';
    const brk = sw.breakStatus === 'BROKEN_BELOW_SWING_LOW' ? ' ⚠️ broke support' : (sw.breakStatus === 'BREAKOUT_ABOVE_SWING_HIGH' ? ' 🚀 broke resistance' : '');
    structureLines.push(`• <b>Structure:</b> ${escapeAnalyzeHtml(sw.label)}${macroTag}${[hSeq, lSeq].filter(Boolean).length ? ` — ${[hSeq, lSeq].filter(Boolean).join(' | ')}` : ''}${brk}`);
  } else {
    structureLines.push(`• <b>Structure:</b> <i>Insufficient confirmed swing pivots (HH/HL/LH/LL unavailable)</i>`);
  }

  // Strong Support & Strong Distribution Zones (Confluence-Scored)
  const formatZone = (z, title, fallbackPrice, strongEmoji = '🛡️') => {
    if (!z) return fallbackPrice ? `• <b>${title}:</b> <i>Single-level ref Rs. ${fmt(fallbackPrice, 1)} (no multi-factor confluence)</i>` : null;
    const badge = z.strengthLabel === 'STRONG' ? strongEmoji : (z.strengthLabel === 'MODERATE' ? '⚖️' : '▫️');
    const facStr = (z.factors || []).slice(0, 3).map(escapeAnalyzeHtml).join(' + ');
    return `• ${badge} <b>${title}:</b> <code>Rs. ${fmt(z.low, 1)}–${fmt(z.high, 1)}</code> (${sgn(z.distPct)}${fmt(z.distPct, 1)}% | <b>${z.strengthLabel}</b>: ${facStr})`;
  };
  const showSecondary = (primary, sec) => Boolean(sec && sec.strengthLabel !== 'WEAK' && (primary?.strengthLabel === 'WEAK' || Math.abs(primary?.distPct || 0) > 10 || sec.strengthLabel === 'STRONG'));
  if (p.unadjustedGap) {
    structureLines.push(`• ⚠️ <b>Ex-Right/Bonus Gap (${escapeAnalyzeHtml(p.unadjustedGap.date || '')}):</b> ${fmt(p.unadjustedGap.dropPct, 1)}% drop (Rs. ${fmt(p.unadjustedGap.prevClose, 1)}→${fmt(p.unadjustedGap.close, 1)}) — S/R zones use post-gap bars only`);
  } else if (p.wasCorporateAdjusted) {
    structureLines.push(`• 📊 <i>Historical candles &amp; S/R back-adjusted for verified bonus/right actions</i>`);
  }
  const supLine = formatZone(kz?.strongSupport, 'Strong Support Zone', sw?.lastSwingLow, '🛡️');
  const distLine = formatZone(kz?.strongDistribution, 'Strong Distribution Zone', sw?.lastSwingHigh, '🧱');
  if (supLine) structureLines.push(supLine);
  if (showSecondary(kz?.strongSupport, kz?.secondarySupport)) {
    const s2 = formatZone(kz.secondarySupport, 'Next Support Zone', null, '🛡️');
    if (s2) structureLines.push(s2);
  }
  if (distLine) structureLines.push(distLine);
  if (showSecondary(kz?.strongDistribution, kz?.secondaryDistribution)) {
    const d2 = formatZone(kz.secondaryDistribution, 'Next Distribution Zone', null, '🧱');
    if (d2) structureLines.push(d2);
  }

  if (bn && bn.legType) {
    if (bn.extensionAboveHighPct !== null && bn.extensionAboveHighPct > 0) {
      structureLines.push(
        `• <b>Bounce / Breakout:</b> <b>${escapeAnalyzeHtml(bn.label)}</b> — +${fmt(bn.extensionAboveHighPct, 1)}% above swing high Rs. ${fmt(bn.legHigh, 1)} (+${fmt(bn.bouncePct, 1)}% off Rs. ${fmt(bn.legLow, 1)})`,
        `• <b>Pullback Fib Supports:</b> 38.2% Rs. ${fmt(bn.fib382, 1)} | 50% Rs. ${fmt(bn.fib500, 1)} | 61.8% Rs. ${fmt(bn.fib618, 1)}`,
      );
    } else {
      const legTxt = bn.legType === 'DOWN_LEG_BOUNCE' ? 'of last down-leg' : 'retraced from swing high';
      structureLines.push(
        `• <b>Bounce:</b> <b>${escapeAnalyzeHtml(bn.label)}</b> — ${sgn(bn.bouncePct)}${fmt(bn.bouncePct, 1)}% off Rs. ${fmt(bn.legLow, 1)}, ${fmt(bn.retracePct, 1)}% ${legTxt}`,
        `• <b>Fib ${bn.legType === 'DOWN_LEG_BOUNCE' ? 'Targets' : 'Supports'}:</b> 38.2% Rs. ${fmt(bn.fib382, 1)} | 50% Rs. ${fmt(bn.fib500, 1)} | 61.8% Rs. ${fmt(bn.fib618, 1)}`,
      );
    }
  } else if (bn && bn.bounceFrom52wLowPct !== null) {
    structureLines.push(`• <b>Bounce:</b> ${sgn(bn.bounceFrom52wLowPct)}${fmt(bn.bounceFrom52wLowPct, 1)}% above 52W low <i>(no confirmed swing leg)</i>`);
  }
  if (ex) {
    const rets = [
      ex.ret5dPct !== null ? `5D ${sgn(ex.ret5dPct)}${fmt(ex.ret5dPct, 1)}%` : null,
      ex.ret20dPct !== null ? `20D ${sgn(ex.ret20dPct)}${fmt(ex.ret20dPct, 1)}%` : null,
      ex.ret60dPct !== null ? `60D ${sgn(ex.ret60dPct)}${fmt(ex.ret60dPct, 1)}%` : null,
    ].filter(Boolean);
    if (rets.length) structureLines.push(`• <b>Returns:</b> ${rets.join(' | ')}${ex.atr14Pct !== null ? ` | <b>ATR(14):</b> ${fmt(ex.atr14Pct, 1)}%/day` : ''}`);
  }

  const pos52Tag = ex && ex.range52wPosPct !== null ? ` | Pos ${ex.range52wPosPct}%` : '';
  const off52LowTag = bn && bn.bounceFrom52wLowPct !== null ? `, ${sgn(bn.bounceFrom52wLowPct)}${fmt(bn.bounceFrom52wLowPct, 1)}% off low` : '';

  lines.push(
    ``,
    `📐 <b>5. PRICE CONTEXT <i>(Informational Only — Not Used in Verdict)</i>:</b>`,
    ...verdictLines(a.verdicts?.priceContext, 'Price Verdict'),
    ...structureLines,
    `• <b>Trend (${escapeAnalyzeHtml(p.trendStructure || 'Base')}):</b> ${emaStackStr} (${p.distFromEmaPct >= 0 ? '+' : ''}${fmt(p.distFromEmaPct, 1)}% vs 20E)${rsiTag}`,
    `• <b>52W Range:</b> Rs. ${fmt(p.low52w, 1)}–${fmt(p.high52w, 1)} (${fmt(p.distFrom52wHighPct, 1)}% from high${off52LowTag}${pos52Tag})${rsStr}`,
    `• <b>20D Base:</b> Rs. ${fmt(p.minClose20, 1)}–${fmt(p.maxClose20, 1)} (${p.baseCategory} ${p.closeBasePct}%) | <b>POC:</b> Rs. ${fmt(p.pocPrice, 1)} (${p.pocDistPct >= 0 ? '+' : ''}${fmt(p.pocDistPct, 1)}%)`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `💡 <i>Position check: <code>/analyze ${escapeAnalyzeHtml(a.symbol)} [BUY_PRICE]</code> • Track: <code>/track ${escapeAnalyzeHtml(a.symbol)}</code></i>`
  );

  return lines.join('\n');
}
