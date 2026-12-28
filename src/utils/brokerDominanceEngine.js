/**
 * src/utils/brokerDominanceEngine.js
 *
 * Canonical Broker Dominance Engine for Drabyashree NEPSE.
 * Shared Single Source of Truth between `proxy/server.mjs` (/api/pro/broker-dominance/:symbol)
 * and frontend `BrokerDominanceTab.jsx`.
 *
 * Key Guarantees:
 * - Default ranking metric: Net Kitta (buyQty - sellQty), with secondary Gross Turnover (Rs.) mode.
 * - Computes BOTH Top-5 and Top-10 cohorts on Buy & Sell sides in a single pass.
 * - Enforces NEPSE Mon-Fri trading-session mapping (1D=1, 3D=3, 1W=5, 1M=22 sessions).
 * - Excludes internal cross-trades from gross concentration ratios (consistent with sharedBrokerAggregationEngine).
 * - Enforces Minimum Activity Guard & Live-Hours Masked-Broker Guard (11:00-15:00 NPT).
 */

import {
  getBrokerName,
  evaluateOrderFlowVeto,
} from './sharedBrokerAggregationEngine.js';

export const BROKER_DOMINANCE_TIMEFRAMES = Object.freeze([
  { id: '1D', label: '1 Day', shortLabel: '1D', tradingSessions: 1 },
  { id: '3D', label: '3 Days', shortLabel: '3D', tradingSessions: 3 },
  { id: '1W', label: '1 Week', shortLabel: '1W', tradingSessions: 5 },
  { id: '1M', label: '1 Month', shortLabel: '1M', tradingSessions: 22 },
]);

export function resolveDominanceTimeframe(input = '1D') {
  const raw = String(input || '1D').trim().toUpperCase();
  const byId = BROKER_DOMINANCE_TIMEFRAMES.find((t) => t.id === raw);
  if (byId) return byId;

  const num = Number(input);
  if (Number.isFinite(num)) {
    if (num <= 1) return BROKER_DOMINANCE_TIMEFRAMES[0];
    if (num <= 3) return BROKER_DOMINANCE_TIMEFRAMES[1];
    if (num <= 7) return BROKER_DOMINANCE_TIMEFRAMES[2];
    return BROKER_DOMINANCE_TIMEFRAMES[3];
  }
  return BROKER_DOMINANCE_TIMEFRAMES[0];
}

function safeNum(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeBrokerList(brokerData = {}) {
  const merged = new Map();

  const ingest = (list = []) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const id = String(
        raw.brokerId ?? raw.broker ?? raw.brokerNo ?? raw.id ?? raw.memberId ?? ''
      )
        .replace(/^0+/, '')
        .trim();
      if (!id || id === '?') continue;

      const buyQty = Math.max(0, safeNum(raw.buyQty ?? raw.buyVol ?? raw.buyKitta ?? raw.buyVolume ?? 0));
      const sellQty = Math.max(0, safeNum(raw.sellQty ?? raw.sellVol ?? raw.sellKitta ?? raw.sellVolume ?? 0));
      const buyAmt = Math.max(0, safeNum(raw.buyAmt ?? raw.buyAmount ?? raw.buyTurnover ?? 0));
      const sellAmt = Math.max(0, safeNum(raw.sellAmt ?? raw.sellAmount ?? raw.sellTurnover ?? 0));
      const matchedQty = Math.max(0, Math.min(buyQty, sellQty, safeNum(raw.crossVol ?? raw.matchedQty ?? raw.crossQty ?? 0)));

      const existing = merged.get(id);
      if (!existing) {
        merged.set(id, {
          id,
          brokerId: id,
          name: raw.name || raw.brokerName || getBrokerName(id),
          buyQty,
          sellQty,
          buyAmt,
          sellAmt,
          matchedQty,
          trades: Math.max(0, safeNum(raw.trades ?? raw.totalTrades ?? 0)),
        });
      } else {
        // Prefer richer record when combining topBuyers + topSellers fallback arrays
        existing.buyQty = Math.max(existing.buyQty, buyQty);
        existing.sellQty = Math.max(existing.sellQty, sellQty);
        existing.buyAmt = Math.max(existing.buyAmt, buyAmt);
        existing.sellAmt = Math.max(existing.sellAmt, sellAmt);
        existing.matchedQty = Math.max(existing.matchedQty, matchedQty);
        existing.trades = Math.max(existing.trades, safeNum(raw.trades ?? raw.totalTrades ?? 0));
      }
    }
  };

  if (Array.isArray(brokerData.brokers) && brokerData.brokers.length > 0) {
    ingest(brokerData.brokers);
  } else if (Array.isArray(brokerData.allBrokers) && brokerData.allBrokers.length > 0) {
    ingest(brokerData.allBrokers);
  } else {
    ingest(brokerData.topBuyers);
    ingest(brokerData.topSellers);
    ingest(brokerData.topNetBuyers);
    ingest(brokerData.topNetSellers);
  }

  return Array.from(merged.values()).map((b) => {
    const netQty = b.buyQty - b.sellQty;
    const netAmt = b.buyAmt - b.sellAmt;
    const avgBuyRate = b.buyQty > 0 ? +(b.buyAmt / b.buyQty).toFixed(2) : 0;
    const avgSellRate = b.sellQty > 0 ? +(b.sellAmt / b.sellQty).toFixed(2) : 0;
    const retentionPct = b.buyQty > 0 ? +((Math.max(0, netQty) / b.buyQty) * 100).toFixed(1) : 0;
    const offloadPct = b.sellQty > 0 ? +((Math.max(0, -netQty) / b.sellQty) * 100).toFixed(1) : 0;
    const extBuyQty = Math.max(0, b.buyQty - b.matchedQty);
    const extSellQty = Math.max(0, b.sellQty - b.matchedQty);
    const extBuyAmt = b.buyQty > 0 ? +(b.buyAmt * (extBuyQty / b.buyQty)).toFixed(2) : 0;
    const extSellAmt = b.sellQty > 0 ? +(b.sellAmt * (extSellQty / b.sellQty)).toFixed(2) : 0;

    return {
      ...b,
      netQty,
      netAmt: +netAmt.toFixed(2),
      avgBuyRate,
      avgSellRate,
      retentionPct,
      offloadPct,
      extBuyQty,
      extSellQty,
      extBuyAmt,
      extSellAmt,
    };
  });
}

function classifyControlVerdict({
  deltaPct,
  topNBuyPct,
  topNSellPct,
  avgBuyerRetentionPct,
  orderFlowVeto,
  topN,
  metricLabel,
}) {
  const isVetoed = Boolean(orderFlowVeto?.isVetoed);
  if (isVetoed && deltaPct <= 2) {
    return {
      status: 'STRONG_SELLER_CONTROL',
      side: 'sellers',
      headline: `Top ${topN} Sellers in Strong Control`,
      badge: 'Heavy Distribution',
      tone: 'bearish',
      explanation: `Order-flow veto active: top sellers dominate ${topNSellPct.toFixed(1)}% of ${metricLabel} vs. ${topNBuyPct.toFixed(1)}% for top buyers (${deltaPct.toFixed(1)}% edge).`,
    };
  }

  // Detect heavy two-sided churn/scalping when both sides are heavily concentrated with low retention
  if (
    topNBuyPct >= 50 &&
    topNSellPct >= 50 &&
    Math.abs(deltaPct) < 6 &&
    avgBuyerRetentionPct > 0 &&
    avgBuyerRetentionPct < 25
  ) {
    return {
      status: 'CHURN_CONTEST',
      side: 'neutral',
      headline: `Two-Way Churn / Handover`,
      badge: 'Low Retention',
      tone: 'warning',
      explanation: `Top ${topN} brokers dominate both sides (${topNBuyPct.toFixed(1)}% buy vs. ${topNSellPct.toFixed(1)}% sell), but average buyer retention is only ${avgBuyerRetentionPct.toFixed(0)}%, signaling intraday churning or handover.`,
    };
  }

  if (deltaPct >= 12) {
    return {
      status: 'STRONG_BUYER_CONTROL',
      side: 'buyers',
      headline: `Top ${topN} Buyers in Strong Control`,
      badge: 'Strong Accumulation',
      tone: 'bullish',
      explanation: `Top ${topN} buyers control ${topNBuyPct.toFixed(1)}% of ${metricLabel} compared to ${topNSellPct.toFixed(1)}% by top ${topN} sellers (+${deltaPct.toFixed(1)}% buyer edge).`,
    };
  }

  if (deltaPct >= 5) {
    return {
      status: 'BUYER_CONTROL',
      side: 'buyers',
      headline: `Top ${topN} Buyers in Control`,
      badge: 'Buyer Edge',
      tone: 'bullish',
      explanation: `Top ${topN} buyers hold the upper hand (${topNBuyPct.toFixed(1)}% vs. ${topNSellPct.toFixed(1)}% for top ${topN} sellers, +${deltaPct.toFixed(1)}% edge).`,
    };
  }

  if (deltaPct <= -12) {
    return {
      status: 'STRONG_SELLER_CONTROL',
      side: 'sellers',
      headline: `Top ${topN} Sellers in Strong Control`,
      badge: 'Heavy Selling',
      tone: 'bearish',
      explanation: `Top ${topN} sellers account for ${topNSellPct.toFixed(1)}% of ${metricLabel} vs. ${topNBuyPct.toFixed(1)}% by top ${topN} buyers (${deltaPct.toFixed(1)}% seller edge).`,
    };
  }

  if (deltaPct <= -5) {
    return {
      status: 'SELLER_CONTROL',
      side: 'sellers',
      headline: `Top ${topN} Sellers in Control`,
      badge: 'Seller Edge',
      tone: 'bearish',
      explanation: `Top ${topN} sellers outweigh top ${topN} buyers (${topNSellPct.toFixed(1)}% vs. ${topNBuyPct.toFixed(1)}%, ${deltaPct.toFixed(1)}% edge).`,
    };
  }

  return {
    status: 'BALANCED',
    side: 'neutral',
    headline: `Balanced Buyer–Seller Control`,
    badge: 'Evenly Matched',
    tone: 'neutral',
    explanation: `Top ${topN} buyers (${topNBuyPct.toFixed(1)}%) and top ${topN} sellers (${topNSellPct.toFixed(1)}%) are closely balanced with no decisive institutional tilt.`,
  };
}

function buildCohort(brokers, topN, mode, orderFlowVeto) {
  if (mode === 'turnover') {
    const buyersSorted = [...brokers]
      .filter((b) => b.extBuyAmt > 0)
      .sort((a, b) => b.extBuyAmt - a.extBuyAmt);
    const sellersSorted = [...brokers]
      .filter((b) => b.extSellAmt > 0)
      .sort((a, b) => b.extSellAmt - a.extSellAmt);

    const totalBuyAmt = buyersSorted.reduce((s, b) => s + b.extBuyAmt, 0);
    const totalSellAmt = sellersSorted.reduce((s, b) => s + b.extSellAmt, 0);

    const topBuyersRaw = buyersSorted.slice(0, topN);
    const topSellersRaw = sellersSorted.slice(0, topN);
    const topBuyerIds = new Set(topBuyersRaw.map((b) => b.id));
    const topSellerIds = new Set(topSellersRaw.map((b) => b.id));

    const topBuyers = topBuyersRaw.map((b, idx) => ({
      rank: idx + 1,
      id: b.id,
      name: b.name,
      qty: b.extBuyQty,
      netQty: b.netQty,
      amount: +b.extBuyAmt.toFixed(2),
      avgRate: b.avgBuyRate,
      sharePct: totalBuyAmt > 0 ? +Math.min(100, (b.extBuyAmt / totalBuyAmt) * 100).toFixed(1) : 0,
      retentionPct: b.retentionPct,
      isTwoWayOverlap: topSellerIds.has(b.id),
    }));

    const topSellers = topSellersRaw.map((b, idx) => ({
      rank: idx + 1,
      id: b.id,
      name: b.name,
      qty: b.extSellQty,
      netQty: b.netQty,
      amount: +b.extSellAmt.toFixed(2),
      avgRate: b.avgSellRate,
      sharePct: totalSellAmt > 0 ? +Math.min(100, (b.extSellAmt / totalSellAmt) * 100).toFixed(1) : 0,
      offloadPct: b.offloadPct,
      isTwoWayOverlap: topBuyerIds.has(b.id),
    }));

    const topNBuyAmt = topBuyers.reduce((s, b) => s + b.amount, 0);
    const topNSellAmt = topSellers.reduce((s, b) => s + b.amount, 0);
    const topNBuyPct = totalBuyAmt > 0 ? +Math.min(100, (topNBuyAmt / totalBuyAmt) * 100).toFixed(1) : 0;
    const topNSellPct = totalSellAmt > 0 ? +Math.min(100, (topNSellAmt / totalSellAmt) * 100).toFixed(1) : 0;
    const deltaPct = +(topNBuyPct - topNSellPct).toFixed(1);
    const sumPct = topNBuyPct + topNSellPct;
    const buyerControlSharePct = sumPct > 0 ? +((topNBuyPct / sumPct) * 100).toFixed(1) : 50;
    const sellerControlSharePct = +(100 - buyerControlSharePct).toFixed(1);

    const avgBuyerRetentionPct =
      topBuyers.length > 0
        ? +(topBuyers.reduce((s, b) => s + b.retentionPct, 0) / topBuyers.length).toFixed(1)
        : 0;

    const overlapCount = topBuyers.filter((b) => b.isTwoWayOverlap).length;

    const verdict = classifyControlVerdict({
      deltaPct,
      topNBuyPct,
      topNSellPct,
      avgBuyerRetentionPct,
      orderFlowVeto,
      topN,
      metricLabel: 'gross turnover',
    });

    return {
      topN,
      metric: 'turnover',
      topNBuyTotal: +topNBuyAmt.toFixed(2),
      topNSellTotal: +topNSellAmt.toFixed(2),
      marketTotal: +Math.max(totalBuyAmt, totalSellAmt).toFixed(2),
      topNBuyPct,
      topNSellPct,
      deltaPct,
      buyerControlSharePct,
      sellerControlSharePct,
      avgBuyerRetentionPct,
      overlapCount,
      verdict,
      topBuyers,
      topSellers,
    };
  }

  // Default mode: Net Kitta (buyQty - sellQty)
  const netBuyersSorted = [...brokers]
    .filter((b) => b.netQty > 0)
    .sort((a, b) => b.netQty - a.netQty);
  const netSellersSorted = [...brokers]
    .filter((b) => b.netQty < 0)
    .sort((a, b) => a.netQty - b.netQty);

  const totalNetBuyKitta = netBuyersSorted.reduce((s, b) => s + b.netQty, 0);
  const totalNetSellKitta = netSellersSorted.reduce((s, b) => s + Math.abs(b.netQty), 0);

  const topBuyersRaw = netBuyersSorted.slice(0, topN);
  const topSellersRaw = netSellersSorted.slice(0, topN);

  const topBuyers = topBuyersRaw.map((b, idx) => ({
    rank: idx + 1,
    id: b.id,
    name: b.name,
    netQty: b.netQty,
    buyQty: b.buyQty,
    sellQty: b.sellQty,
    netAmt: b.netAmt,
    avgRate: b.avgBuyRate,
    sharePct: totalNetBuyKitta > 0 ? +Math.min(100, (b.netQty / totalNetBuyKitta) * 100).toFixed(1) : 0,
    retentionPct: b.retentionPct,
    isTwoWayOverlap: false,
  }));

  const topSellers = topSellersRaw.map((b, idx) => {
    const absNet = Math.abs(b.netQty);
    return {
      rank: idx + 1,
      id: b.id,
      name: b.name,
      netQty: b.netQty,
      absNetQty: absNet,
      buyQty: b.buyQty,
      sellQty: b.sellQty,
      netAmt: b.netAmt,
      avgRate: b.avgSellRate,
      sharePct: totalNetSellKitta > 0 ? +Math.min(100, (absNet / totalNetSellKitta) * 100).toFixed(1) : 0,
      offloadPct: b.offloadPct,
      isTwoWayOverlap: false,
    };
  });

  const topNBuyKitta = topBuyers.reduce((s, b) => s + b.netQty, 0);
  const topNSellKitta = topSellers.reduce((s, b) => s + b.absNetQty, 0);
  const topNBuyPct = totalNetBuyKitta > 0 ? +Math.min(100, (topNBuyKitta / totalNetBuyKitta) * 100).toFixed(1) : 0;
  const topNSellPct = totalNetSellKitta > 0 ? +Math.min(100, (topNSellKitta / totalNetSellKitta) * 100).toFixed(1) : 0;
  const deltaPct = +(topNBuyPct - topNSellPct).toFixed(1);
  const sumPct = topNBuyPct + topNSellPct;
  const buyerControlSharePct = sumPct > 0 ? +((topNBuyPct / sumPct) * 100).toFixed(1) : 50;
  const sellerControlSharePct = +(100 - buyerControlSharePct).toFixed(1);

  const avgBuyerRetentionPct =
    topBuyers.length > 0
      ? +(topBuyers.reduce((s, b) => s + b.retentionPct, 0) / topBuyers.length).toFixed(1)
      : 0;

  const verdict = classifyControlVerdict({
    deltaPct,
    topNBuyPct,
    topNSellPct,
    avgBuyerRetentionPct,
    orderFlowVeto,
    topN,
    metricLabel: 'net kitta accumulation',
  });

  return {
    topN,
    metric: 'netKitta',
    topNBuyTotal: topNBuyKitta,
    topNSellTotal: topNSellKitta,
    marketTotal: Math.max(totalNetBuyKitta, totalNetSellKitta),
    topNBuyPct,
    topNSellPct,
    deltaPct,
    buyerControlSharePct,
    sellerControlSharePct,
    avgBuyerRetentionPct,
    overlapCount: 0,
    verdict,
    topBuyers,
    topSellers,
  };
}

/**
 * Computes the complete Broker Dominance analysis for a stock across Top-5 & Top-10 cohorts
 * in both Net Kitta (default) and Gross Turnover modes.
 */
export function computeBrokerDominance(brokerData = null, options = {}) {
  const symbol = String(options.symbol || brokerData?.symbol || '').toUpperCase().trim();
  const tf = resolveDominanceTimeframe(options.timeframe || options.days || brokerData?.timeframeDays || 1);
  const defaultMetric = options.metric === 'turnover' ? 'turnover' : 'netKitta';

  const isMaskedLive1D = Boolean(
    brokerData?.isMaskedLive1D ||
      brokerData?.brokerIdsMasked ||
      (brokerData?.source && String(brokerData.source).includes('masked'))
  );

  if (!brokerData || typeof brokerData !== 'object') {
    return {
      supported: false,
      symbol,
      timeframe: tf,
      defaultMetric,
      isMaskedLive1D: false,
      reason: 'No broker ledger data available for this timeframe.',
      sessionMeta: {
        sessionsCovered: 0,
        fromDate: null,
        toDate: null,
        businessDate: null,
        activeBrokers: 0,
        totalVolume: 0,
        totalTurnover: 0,
      },
      cohorts: null,
    };
  }

  const brokers = normalizeBrokerList(brokerData);
  const sumBuyVol = brokers.reduce((s, b) => s + b.buyQty, 0);
  const sumSellVol = brokers.reduce((s, b) => s + b.sellQty, 0);
  const sumBuyAmt = brokers.reduce((s, b) => s + b.buyAmt, 0);
  const sumSellAmt = brokers.reduce((s, b) => s + b.sellAmt, 0);

  const totalVolume = Math.max(safeNum(brokerData.totalVolume), sumBuyVol, sumSellVol);
  const totalTurnover = Math.max(safeNum(brokerData.totalTurnover ?? brokerData.totalAmount), sumBuyAmt, sumSellAmt);
  const activeBrokers = brokers.length;

  const businessDate = String(brokerData.businessDate || brokerData.toDate || brokerData.date || '').slice(0, 10) || null;
  const fromDate = String(brokerData.fromDate || businessDate || '').slice(0, 10) || null;
  const toDate = String(brokerData.toDate || businessDate || '').slice(0, 10) || null;
  const sessionsCovered = Math.max(
    1,
    safeNum(brokerData.tradingDays ?? brokerData.timeframeDays ?? brokerData.sessionsCount, tf.tradingSessions)
  );

  const sessionMeta = {
    sessionsCovered,
    fromDate,
    toDate,
    businessDate,
    activeBrokers,
    totalVolume: Math.round(totalVolume),
    totalTurnover: Math.round(totalTurnover),
  };

  if (isMaskedLive1D && activeBrokers === 0) {
    return {
      supported: false,
      symbol,
      timeframe: tf,
      defaultMetric,
      isMaskedLive1D: true,
      reason: 'NEPSE masks intraday broker IDs during live market hours (11:00 AM – 3:00 PM NPT). Switch to 3D, 1W, or 1M for settled multi-session dominance.',
      sessionMeta,
      cohorts: null,
    };
  }

  // Minimum activity guard (matches sharedBrokerAggregationEngine canonical thresholds)
  if (activeBrokers < 3 || totalVolume < 200 || totalTurnover < 50000) {
    return {
      supported: false,
      symbol,
      timeframe: tf,
      defaultMetric,
      isMaskedLive1D,
      insufficientActivity: true,
      reason: `Insufficient trading activity (${activeBrokers} active brokers, ${Math.round(totalVolume).toLocaleString()} shares) for reliable dominance classification.`,
      sessionMeta,
      cohorts: null,
    };
  }

  const orderFlowVeto = evaluateOrderFlowVeto(brokerData, options.stockSummary || {});

  const cohorts = {
    netKitta: {
      top5: buildCohort(brokers, 5, 'netKitta', orderFlowVeto),
      top10: buildCohort(brokers, 10, 'netKitta', orderFlowVeto),
    },
    turnover: {
      top5: buildCohort(brokers, 5, 'turnover', orderFlowVeto),
      top10: buildCohort(brokers, 10, 'turnover', orderFlowVeto),
    },
  };

  return {
    supported: true,
    symbol,
    timeframe: tf,
    defaultMetric,
    isMaskedLive1D,
    insufficientActivity: false,
    orderFlowVeto,
    sessionMeta,
    cohorts,
  };
}
