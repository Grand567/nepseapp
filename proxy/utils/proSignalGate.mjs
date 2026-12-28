/**
 * Server-side Pro Signal DTO Redaction Gate
 * -----------------------------------------
 * Ensures Free clients NEVER receive Pro trade plans (entry/SL/TP/trail/gapCap),
 * exact S_SD percentiles, #9 Clean S_SD picks, Stealth Whale Radar picks,
 * full universe stock maps, or active live open tracker positions over the wire.
 */

const FREE_PREVIEW_LIMIT = 2;

function redactSignalCardForFree(sig) {
  if (!sig || typeof sig !== 'object') return null;
  return {
    symbol: sig.symbol,
    sector: sig.sector || 'Equity',
    ltp: sig.ltp ?? null,
    stance: sig.stance || 'WATCH',
    convictionTier: sig.convictionTier || 'WATCH',
    isLocked: true,
    proRequired: true,
    // Explicitly omit: tradePlan, dotScore, blendedScore, historicalWinRatePct,
    // matchedPatterns, ssd, brokerDetails, whales, levels
  };
}

/**
 * Redacts GET /api/signals/empirical-dots snapshot for Free tier.
 */
export function gateEmpiricalDotsSnapshot(snapshot, { isPro = false, includeStocks = false } = {}) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;

  if (isPro) {
    if (includeStocks) {
      return { ...snapshot, tier: 'pro', gated: false };
    }
    const { stocks: _omitStocks, ...compactSnapshot } = snapshot;
    return { ...compactSnapshot, tier: 'pro', gated: false };
  }

  const topSignals = Array.isArray(snapshot.topSignals) ? snapshot.topSignals : [];
  const stealthRadar = Array.isArray(snapshot.stealthRadar) ? snapshot.stealthRadar : [];
  const ssdMomentumTop10 = Array.isArray(snapshot.ssdMomentumTop10) ? snapshot.ssdMomentumTop10 : [];
  const watchList = Array.isArray(snapshot.watchList) ? snapshot.watchList : [];
  const distributionWarnings = Array.isArray(snapshot.distributionWarnings) ? snapshot.distributionWarnings : [];
  const trapWarnings = Array.isArray(snapshot.trapWarnings) ? snapshot.trapWarnings : [];

  return {
    success: snapshot.success !== false,
    asOfDate: snapshot.asOfDate || null,
    generatedAt: snapshot.generatedAt || null,
    marketRegime: snapshot.marketRegime || null,
    fastGate: snapshot.fastGate || null,
    counts: snapshot.counts || null,
    source: snapshot.source || 'live_engine',
    tier: 'free',
    gated: true,
    lockedCounts: {
      topSignals: Math.max(0, topSignals.length - FREE_PREVIEW_LIMIT),
      ssdMomentumTop10: ssdMomentumTop10.length,
      stealthRadar: stealthRadar.length,
      watchList: Math.max(0, watchList.length - FREE_PREVIEW_LIMIT),
    },
    topSignals: topSignals.slice(0, FREE_PREVIEW_LIMIT).map(redactSignalCardForFree).filter(Boolean),
    ssdMomentumTop10: [],
    stealthRadar: [],
    watchList: watchList.slice(0, FREE_PREVIEW_LIMIT).map(redactSignalCardForFree).filter(Boolean),
    distributionWarnings: distributionWarnings.slice(0, FREE_PREVIEW_LIMIT).map(redactSignalCardForFree).filter(Boolean),
    trapWarnings: trapWarnings.slice(0, FREE_PREVIEW_LIMIT).map(redactSignalCardForFree).filter(Boolean),
    upgradeMessage: 'Upgrade to Drabyashree Pro to unlock real-time #5/#8 Empirical Dots trade plans, #9 Clean S_SD momentum picks, and Stealth Whale Radar.',
  };
}

/**
 * Redacts GET /api/signals/empirical-dots/:symbol for Free tier.
 */
export function gateEmpiricalDotSymbolResponse(result, { isPro = false } = {}) {
  if (!result || typeof result !== 'object') return result;
  if (isPro) {
    return { ...result, tier: 'pro', gated: false };
  }
  const pred = result.prediction || {};
  return {
    success: result.success !== false,
    found: Boolean(result.found),
    symbol: result.symbol || pred.symbol || null,
    asOfDate: result.asOfDate || null,
    marketRegime: result.marketRegime || null,
    tier: 'free',
    gated: true,
    prediction: redactSignalCardForFree(pred),
    upgradeMessage: 'Upgrade to Drabyashree Pro to unlock exact Entry, Stop-Loss, Target, S_SD percentile, and Smart-Money broker accumulation.',
  };
}

/**
 * Redacts GET /api/signals/empirical-dots/tracker for Free tier.
 * Keeps aggregate proof-of-performance `summary` and historical `closedSignals`,
 * but hides active `openSignals` so Free clients cannot read live Pro positions.
 */
export function gateEmpiricalDotsTracker(tracker, { isPro = false } = {}) {
  if (!tracker || typeof tracker !== 'object') return tracker;
  if (isPro) {
    return { ...tracker, tier: 'pro', gated: false };
  }
  const openSignals = Array.isArray(tracker.openSignals) ? tracker.openSignals : [];
  return {
    ...tracker,
    tier: 'free',
    gated: true,
    lockedOpenCount: openSignals.length,
    openSignals: [],
    reconcileResult: null,
    upgradeMessage: 'Active open Pro positions are hidden on the Free tier. Historical closed performance remains transparent.',
  };
}

/**
 * Redacts GET /api/radar/dual-tier & /api/swing/dual-tier for Free tier.
 */
export function gateDualTierRadarResponse(payload, { isPro = false } = {}) {
  if (!payload || typeof payload !== 'object') return payload;
  if (isPro) {
    return { ...payload, tier: 'pro', gated: false };
  }
  const tier1 = Array.isArray(payload.tier1) ? payload.tier1 : [];
  const tier2 = Array.isArray(payload.tier2) ? payload.tier2 : [];
  const redactDual = (item) => ({
    symbol: item?.symbol,
    sector: item?.sector || 'Equity',
    ltp: item?.ltp ?? null,
    tierLabel: item?.tierLabel || item?.tier || 'PRO',
    isLocked: true,
    proRequired: true,
  });

  return {
    success: payload.success !== false,
    cached: Boolean(payload.cached),
    asOfDate: payload.asOfDate || null,
    regime: payload.regime || null,
    tier: 'free',
    gated: true,
    lockedCounts: {
      tier1: tier1.length,
      tier2: tier2.length,
    },
    tier1: tier1.slice(0, 1).map(redactDual),
    tier2: [],
    upgradeMessage: 'Upgrade to Drabyashree Pro to unlock live Dual-Tier Sniper setups and entry/SL/TP levels.',
  };
}

/**
 * Redacts GET /api/pro/broker-dominance/:symbol for Free tier.
 * Ensures Free clients NEVER receive Top-5/Top-10 buyer/seller rankings,
 * control percentages, or net-kitta dominance breakdowns over the wire.
 */
export function gateBrokerDominanceResponse(payload, { isPro = false } = {}) {
  if (!payload || typeof payload !== 'object') return payload;
  if (isPro) {
    return { ...payload, tier: 'pro', gated: false, isLocked: false };
  }
  return {
    success: payload.success !== false,
    symbol: payload.symbol || payload.data?.symbol || null,
    timeframe: payload.timeframe || payload.data?.timeframe || null,
    tier: 'free',
    gated: true,
    isLocked: true,
    proRequired: true,
    data: null,
    upgradeMessage: 'Upgrade to Drabyashree Pro to unlock Broker Dominance (Top 5 & Top 10 Net Kitta buyer vs. seller control across 1D, 3D, 1W, and 1M).',
  };
}

/**
 * Redacts GET /api/pro/technical-edge/:symbol for Free tier.
 * Ensures Free clients NEVER receive breakout/trendline signals, S/R/Pivot/Fib
 * levels, price-volume confirmation reads, or 3M annotated chart overlays over the wire.
 */
export function gateTechnicalEdgeResponse(payload, { isPro = false } = {}) {
  if (!payload || typeof payload !== 'object') return payload;
  if (isPro) {
    return { ...payload, tier: 'pro', gated: false, isLocked: false };
  }
  return {
    success: payload.success !== false,
    symbol: payload.symbol || payload.data?.symbol || null,
    tier: 'free',
    gated: true,
    isLocked: true,
    proRequired: true,
    data: null,
    upgradeMessage: 'Upgrade to Drabyashree Pro to unlock Technical Edge (breakout, swing & trendline signals, S/R, pivots, Fibonacci, price-volume confirmation & 3M levels chart).',
  };
}
