import { getCumulativeBrokerData } from './historyCache.js';
/**
 * src/utils/sharedBrokerAggregationEngine.js
 *
 * UNIFIED CANONICAL MICROSTRUCTURE & BROKER LEDGER ENGINE
 * Single Source of Truth for Broker Flow, Smart Money, Stock Overview, and Accumulation/Distribution Radar.
 *
 * Enforces:
 * 1. Strictly Amount/Quantity-Weighted Pricing (VWAP = sum(Amt) / sum(Qty)), NEVER unweighted mean.
 * 2. Unified Internal Cross-Trade Rule:
 *    - Cross trades (buyerBroker === sellerBroker) net to 0 (NetQty = 0).
 *    - Cross trades are included in total volume sums so BuyVol === SellVol === TotalVolume.
 *    - Cross trades are STRICTLY EXCLUDED from gross concentration ratios (BCR3, BCR5, SCR3).
 * 3. Minimum Activity Guards: Turnover < Rs. 50k, Volume < 200, Distinct Brokers < 3
 *    -> Outputs 'INSUFFICIENT ACTIVITY' instead of speculative labels.
 * 4. Microstructure Wyckoff Phase Classification & Smart Money Score.
 */

export const TOP_NEPSE_BROKERS = {
  "1": "Kumari Securities (#1)",
  "2": "Khadga Securities (#2)",
  "3": "Arun Securities (#3)",
  "4": "Opal Securities (#4)",
  "5": "Market Securities (#5)",
  "6": "Agrawal Securities (#6)",
  "7": "J.F. Securities (#7)",
  "8": "Ashutosh Brokerage (#8)",
  "10": "Pragyan Securities (#10)",
  "11": "Malla & Malla (#11)",
  "13": "Thrive Brokerage (#13)",
  "14": "Nepal Stock House (#14)",
  "16": "Primo Securities (#16)",
  "17": "ABC Securities (#17)",
  "18": "Sagarmatha Securities (#18)",
  "19": "Nepal Investment (#19)",
  "20": "Sipla Securities (#20)",
  "21": "Midas Stock Broking (#21)",
  "22": "Siprabi Securities (#22)",
  "25": "Sweta Securities (#25)",
  "26": "Asian Securities (#26)",
  "28": "Shree Krishna Securities (#28)",
  "29": "Trishul Securities (#29)",
  "32": "Premier Securities (#32)",
  "33": "Dakshinkali Securities (#33)",
  "34": "Vision Securities (#34)",
  "35": "Kohinoor Investment (#35)",
  "36": "Secured Securities (#36)",
  "37": "Swarna Laxmi (#37)",
  "38": "Dipshikha Dhitopatra (#38)",
  "39": "Sumeru Securities (#39)",
  "40": "Creative Securities (#40)",
  "41": "Linch Stock Market (#41)",
  "42": "Sani Securities (#42)",
  "43": "South Asian Bulls (#43)",
  "44": "Dynamic Money (#44)",
  "45": "Imperial Securities (#45)",
  "46": "Kalika Securities (#46)",
  "47": "Neev Securities (#47)",
  "48": "Trishakti Securities (#48)",
  "49": "Online Securities (#49)",
  "50": "Crystal Kanchenjunga (#50)",
  "51": "Oxford Securities (#51)",
  "52": "Sundhara Securities (#52)",
  "53": "Investment Management (#53)",
  "54": "Sewa Securities (#54)",
  "55": "Bhrikuti Stock (#55)",
  "56": "Sri Hari Securities (#56)",
  "57": "Aryatara Investment (#57)",
  "58": "Naasa Securities (#58)",
  "59": "Divya Securities (#59)",
  "60": "Nagarik Stock Dealer (#60)",
  "61": "Bhole Ganesh (#61)",
  "62": "Capital Max (#62)",
  "63": "Himalayan Brokerage (#63)",
  "64": "Sun Securities (#64)",
  "65": "Sharepro Securities (#65)",
  "66": "Miyo Securities (#66)",
  "67": "Property Wizard (#67)",
  "68": "Elite Stock House (#68)",
  "69": "Index Securities (#69)",
  "70": "Infinity Securities (#70)",
  "71": "Shubhakamana Securities (#71)",
  "72": "Hatemalo Financial Services (#72)",
  "73": "Money World Share Exchange (#73)",
  "74": "Kalash Stock Market (#74)",
  "75": "Mega Stock Markets (#75)",
  "76": "Machhapuchchhre Securities (#76)",
  "77": "Nabil Stock Dealer (#77)",
  "78": "Garima Securities (#78)",
  "79": "Pahi Investment (#79)",
  "80": "Indira Securities (#80)",
  "81": "Aakashbhairab Securities (#81)",
  "82": "N.M.B. Securities (#82)",
  "83": "Sanima Securities (#83)",
  "84": "Milky Way Share Broker (#84)",
  "85": "Capital Hub (#85)",
  "86": "Stoxkart Securities (#86)",
  "87": "S.P.S.A. Securities (#87)",
  "88": "Blue Chip Securities (#88)",
  "89": "JBNL Securities (#89)",
  "90": "Sajilo Broker (#90)",
  "91": "CBIL Securities (#91)",
  "92": "Roadshow Securities (#92)",
  "93": "Beni Securities (#93)",
  "94": "K.B.L. Securities (#94)",
  "95": "Magnet Securities & Investment (#95)",
  "96": "Himalayan Securities (#96)",
  "97": "R.B.B. Securities (#97)",
  "98": "Trademow Securities (#98)",
  "99": "Prabhu Stock Market (#99)",
  "100": "Sunrise Securities (#100)",
  "101": "Apple Securities (#101)"
};

export function getBrokerName(id) {
  const cleanId = String(id || '').replace(/^0+/, '').trim();
  return TOP_NEPSE_BROKERS[cleanId] || `Broker #${cleanId}`;
}

export const PHASE_DEFINITIONS = {
  STEALTH_ACCUMULATION: {
    title: "Stealth Accumulation",
    badge: "🟢 Institutional Quiet Buying",
    criteria: "Top-5 Net Buyer Absorption ≥ 18% | Top-3 Seller Concentration < 14% | Price Change within ±4.5%",
    explanation: "Big brokers are quietly absorbing supply over multiple sessions while keeping the price compressed so retail traders do not notice the breakout setup yet."
  },
  ACTIVE_MARKUP: {
    title: "Active Markup",
    badge: "🚀 Institutional Momentum",
    criteria: "Top-5 Net Buyer Absorption ≥ 15% | Price Change > +4.5% | Price > Big Broker VWAP",
    explanation: "Accumulation is complete and institutional buyers are actively bidding up the price with strong volume support."
  },
  DISTRIBUTION_DANGER: {
    title: "Distribution Danger",
    badge: "🔴 Smart Money Exit",
    criteria: "Top-3 Seller Concentration (SCR3) ≥ 18% | Net Smart Money Flow < -6%",
    explanation: "Top institutional holders are systematically offloading large blocks into retail demand."
  },
  BULL_TRAP: {
    title: "Bull Trap / Retail Hype",
    badge: "⚠️ High Trap Risk",
    criteria: "SCR3 ≥ 20% while Price rises > +2.5% on dispersed retail buying",
    explanation: "Price is rising temporarily, but heavy top-seller concentration shows smart money is using the green candle as exit liquidity."
  },
  RETAIL_ABSORPTION: {
    title: "Retail Absorption",
    badge: "🟡 Moderate Retail Absorption",
    criteria: "Top-5 Buyer Concentration > Top-3 Seller Concentration with Ticket Ratio >= 1.05",
    explanation: "Moderate accumulation with buy-side dispersion."
  },
  NEUTRAL_RETAIL: {
    title: "Normal Retail Flow",
    badge: "⚪ Balanced Order Book",
    criteria: "Evenly dispersed buy/sell orders without dominant broker cornering",
    explanation: "Trading is distributed across broad retail participants without asymmetric institutional dominance."
  },
  INTRADAY_CHURN: {
    title: "Intraday Churn",
    badge: "🔄 Day-Trading Churn",
    criteria: "High 2-Way Volume with Net Retention < 25% | Rapid In-and-Out Scalping",
    explanation: "Dominant brokers are buying and selling on the same session with low inventory retention. Characterized by day-trading, wash churning, or quick intraday scalp execution rather than institutional accumulation."
  },
  INSUFFICIENT_ACTIVITY: {
    title: "Insufficient Activity",
    badge: "⚪ Insufficient Activity",
    criteria: "Turnover < Rs. 50,000 | Volume < 200 shares | Active Brokers < 3",
    explanation: "Trading volume, turnover, or broker participation is too thin for statistically reliable institutional accumulation/distribution detection."
  }
};

/**
 * Evaluates the Universal Order Flow Veto Law across NEPSE equities.
 * 
 * Veto Rule:
 * 1. Top 1 Seller offloads >= 25% of total market turnover (with net drain >= 15%).
 * 2. Top 3 Brokers control >= 38% of sell volume (SCR3 >= 38%) with net negative flow.
 * 3. Extreme dumping: SCR3 >= 50% regardless of minor intraday bounces.
 * 
 * Guard: Requires minimum volume of 1,000 shares to avoid illiquid micro-trade noise.
 */
export function evaluateOrderFlowVeto(brokerData = {}, stockSummary = {}) {
  // Always compute broker volume shares strictly against the matching broker dataset's totalVolume
  // (never a different session's live volume) and clamp displayed percentages to [0, 100%].
  const brokerVol = Number(brokerData?.totalVolume || 0);
  const totalVol = brokerVol > 0 ? brokerVol : Number(
    stockSummary?.total_volume ||
    stockSummary?.totalTradedQuantity ||
    stockSummary?.volume ||
    0
  );

  const brokerDate = String(brokerData?.businessDate || brokerData?.date || '').slice(0, 10);
  const stockDate = String(stockSummary?.businessDate || stockSummary?.date || stockSummary?.trade_date || stockSummary?.liveSessionDate || '').slice(0, 10);
  const isCrossSession = Boolean(brokerDate && stockDate && brokerDate !== stockDate);
  const isSynthetic = Boolean(brokerData?.isSyntheticVap || stockSummary?.isSyntheticVap);

  if (totalVol < 1000 || isCrossSession || isSynthetic) {
    return {
      isVetoed: false,
      reason: isCrossSession ? `Historical broker session (${brokerDate}) differs from live session (${stockDate})` : (isSynthetic ? 'Synthetic VAP Depth' : null),
      severity: 'NONE',
      scr3: 0,
      topSeller: null,
      topSellerShare: 0,
      topSellerNetDrainPct: 0,
      isCrossSession,
      isSynthetic
    };
  }

  const scr3 = Math.min(100, Math.max(0, Number(
    brokerData?.scr3SellPct ??
    brokerData?.grossSellConcentrationPct ??
    brokerData?.bcr3SellPct ??
    0
  )));

  const rawTopSellers = Array.isArray(brokerData?.topSellers)
    ? brokerData.topSellers
    : (Array.isArray(brokerData?.topSellerBrokers) ? brokerData.topSellerBrokers : []);
  const topSeller = rawTopSellers[0] || null;

  const topSellerSellQty = Number(topSeller?.sellQty ?? topSeller?.sellVol ?? 0);
  const topSellerBuyQty = Number(topSeller?.buyQty ?? topSeller?.buyVol ?? 0);
  const topSellerNetQty = Number(topSeller?.netQty ?? (topSellerBuyQty - topSellerSellQty));
  const topSellerShare = totalVol > 0 ? Math.min(100, Math.max(0, Number(((topSellerSellQty / totalVol) * 100).toFixed(2)))) : 0;
  const topSellerNetDrainPct = totalVol > 0 ? Math.min(100, Math.max(0, Number(((Math.abs(Math.min(0, topSellerNetQty)) / totalVol) * 100).toFixed(2)))) : 0;

  const netFlowPct = Number(
    brokerData?.smartMoneyNetFlowPct ??
    (brokerData?.bcr3BuyPct != null && brokerData?.bcr3SellPct != null
      ? (brokerData.bcr3BuyPct - brokerData.bcr3SellPct)
      : 0)
  );

  const bcr3 = Number(
    brokerData?.bcr3BuyPct ??
    brokerData?.grossBuyConcentrationPct ??
    0
  );

  // Absorption check: If top buyers corner volume (BCR3 >= SCR3) and net smart money flow is positive,
  // this is institutional handover/absorption, NOT syndicate dumping.
  const isAbsorbedByInstitutionalSyndicate = bcr3 >= scr3 && netFlowPct >= 0;

  const isWhaleMonopolyDump = !isAbsorbedByInstitutionalSyndicate && topSellerShare >= 25.0 && topSellerNetDrainPct >= 15.0;
  const isSyndicateDistribution = !isAbsorbedByInstitutionalSyndicate && scr3 >= 38.0 && (netFlowPct < -5.0 || (topSellerNetDrainPct >= 10.0 && netFlowPct < 0));
  const isExtremeDumping = scr3 >= 50.0 && !isAbsorbedByInstitutionalSyndicate;

  if (isWhaleMonopolyDump || isSyndicateDistribution || isExtremeDumping) {
    const brokerId = String(topSeller?.brokerId || topSeller?.broker || topSeller?.id || '?');
    const brokerName = topSeller?.name || topSeller?.brokerName || getBrokerName(brokerId);

    let reason = '';
    if (isWhaleMonopolyDump) {
      reason = `Whale Dump: ${brokerName} dumped ${topSellerShare}% of total session volume`;
    } else if (isExtremeDumping) {
      reason = `Severe Distribution: Top 3 sellers dumped ${scr3.toFixed(1)}% of total volume`;
    } else {
      reason = `Syndicate Distribution: Top 3 sellers control ${scr3.toFixed(1)}% of supply with heavy net outflow`;
    }

    return {
      isVetoed: true,
      reason,
      severity: isWhaleMonopolyDump || isExtremeDumping ? 'CRITICAL' : 'HIGH',
      scr3,
      topSellerShare,
      topSellerNetDrainPct,
      isCrossSession: false,
      isSynthetic: false,
      topSeller: {
        brokerId,
        brokerName,
        sellQty: topSellerSellQty,
        netQty: topSellerNetQty,
        sharePct: topSellerShare
      }
    };
  }

  return {
    isVetoed: false,
    reason: null,
    severity: 'NONE',
    scr3,
    topSeller: null,
    topSellerShare: 0,
    topSellerNetDrainPct: 0,
    isCrossSession: false,
    isSynthetic: false
  };
}

/**
 * Core Shared Aggregator
 */
/**
 * Evaluates whether dominant multi-session institutional accumulators are offloading
 * their inventory into retail liquidity.
 *
 * Checks:
 * 1. Premium over multi-session institutional cost basis (>= 15% to 20%)
 * 2. Lead accumulator brokers appearing on the active selling side today with negative net retention
 * 3. Daily distribution climax footprints (upthrust candle with high volume rejection)
 *
 * @param {string} symbol - Stock ticker symbol
 * @param {Object} brokerAnalysis - Current broker analysis (sortedSellers, brokers, scr3, etc.)
 * @param {Object} stockSummary - Price summary (ltp, high, low, open, close, volume)
 * @returns {Object} Warning status, severity, selling brokers, and actionable guidance
 */
export function evaluateOperatorOffloadWarning(symbol, brokerAnalysis = {}, stockSummary = {}) {
  const sym = String(symbol || stockSummary?.symbol || '').toUpperCase().trim();
  if (!sym) {
    return { isOffloading: false, severity: 'NONE', reason: null };
  }

  const cum = getCumulativeBrokerData(sym);
  const operatorFloor = cum?.institutionalCostBasis || Number(stockSummary?.institutionalCostBasis || 0);
  const ltp = Number(stockSummary?.ltp || stockSummary?.close_price || stockSummary?.closePrice || 0);

  if (operatorFloor <= 0 || ltp <= 0) {
    return { isOffloading: false, severity: 'NONE', reason: null };
  }

  const profitMarginPct = ((ltp - operatorFloor) / operatorFloor) * 100;
  const topCumAccumulators = (cum?.topAccumulators || []).map(a => String(a.broker));

  // If price is near or below cost, operators are defending/accumulating, NOT offloading
  if (profitMarginPct < 8.0) {
    return {
      isOffloading: false,
      severity: 'NONE',
      profitMarginPct: +profitMarginPct.toFixed(1),
      operatorFloor: +operatorFloor.toFixed(1),
      status: 'SAFE_HOLD',
      message: `Price is near operator cost basis (Rs. ${operatorFloor.toFixed(1)}). Dominant brokers have strong incentive to defend this floor.`
    };
  }

  // Check today's active selling side
  const activeSellers = Array.isArray(brokerAnalysis?.topSellers)
    ? brokerAnalysis.topSellers
    : (Array.isArray(brokerAnalysis?.brokers) ? brokerAnalysis.brokers.filter(b => (b.sellVolume || b.sell_vol || b.sellVol || 0) > 0) : []);

  const offloadingBrokers = [];
  for (const s of activeSellers) {
    const bId = String(s.brokerId || s.broker || s.broker_id || '');
    if (topCumAccumulators.includes(bId)) {
      const sellVol = Number(s.sellVolume || s.sell_vol || s.sellVol || s.sellQty || 0);
      const buyVol = Number(s.buyVolume || s.buy_vol || s.buyVol || s.buyQty || 0);
      const netQty = buyVol - sellVol;
      if (netQty < 0 && sellVol >= 1000) {
        offloadingBrokers.push({
          brokerId: bId,
          brokerName: getBrokerName(bId),
          sellVol,
          buyVol,
          netQty
        });
      }
    }
  }

  // Price action distribution check: upper wick >= 35% on daily candle
  const high = Number(stockSummary?.high || stockSummary?.high_price || ltp);
  const low = Number(stockSummary?.low || stockSummary?.low_price || ltp);
  const open = Number(stockSummary?.open || stockSummary?.open_price || ltp);
  const candleRange = Math.max(0.1, high - low);
  const upperWick = high - Math.max(open, ltp);
  const upperWickRatio = upperWick / candleRange;
  const hasUpthrustRejection = upperWickRatio >= 0.35 && candleRange >= (ltp * 0.02);

  // Severity decision
  if (profitMarginPct >= 18.0 && offloadingBrokers.length > 0) {
    const leadSeller = offloadingBrokers[0];
    return {
      isOffloading: true,
      severity: 'CRITICAL_OFFLOAD',
      profitMarginPct: +profitMarginPct.toFixed(1),
      operatorFloor: +operatorFloor.toFixed(1),
      offloadingBrokers,
      suggestedAction: 'IMMEDIATE_PROFIT_HARVEST',
      suggestedTrailingStop: +(Math.max(operatorFloor * 1.05, ltp * 0.94)).toFixed(1),
      title: '🚨 CRITICAL OPERATOR OFFLOAD DETECTED',
      reason: `Key accumulator Broker #${leadSeller.brokerId} is net selling (${Math.abs(leadSeller.netQty).toLocaleString()} units) at +${profitMarginPct.toFixed(1)}% profit over cost basis (Rs. ${operatorFloor.toFixed(1)}).`,
      guidanceNepali: `सावधान! प्रमुख अपरेटर (ब्रोकर #${leadSeller.brokerId}) +${profitMarginPct.toFixed(1)}% नाफामा माल बेच्दैछ। तत्काल नाफा सुरक्षित गर्नुहोस् वा स्टप-लस बढाउनुहोस्।`,
      guidanceEnglish: `Secure Target 1 or lock in profits immediately. Dominant brokers are offloading inventory into retail liquidity.`
    };
  }

  if (profitMarginPct >= 14.0 && (hasUpthrustRejection || Number(brokerAnalysis?.scr3SellPct || 0) >= 45)) {
    return {
      isOffloading: true,
      severity: 'PROFIT_TAKING_CLIMAX',
      profitMarginPct: +profitMarginPct.toFixed(1),
      operatorFloor: +operatorFloor.toFixed(1),
      offloadingBrokers,
      suggestedAction: 'TIGHTEN_TRAILING_STOP',
      suggestedTrailingStop: +(Math.max(operatorFloor * 1.05, ltp * 0.95)).toFixed(1),
      title: '⚠️ OPERATOR PROFIT-TAKING CLIMAX',
      reason: `Stock is extended +${profitMarginPct.toFixed(1)}% above operator floor with high-volume upper wick rejection (${(upperWickRatio * 100).toFixed(0)}% wick).`,
      guidanceNepali: `चेतावनी! +${profitMarginPct.toFixed(1)}% नाफामा बिक्री चाप (माथिल्लो विक ${(upperWickRatio * 100).toFixed(0)}%) देखिएको छ। ट्रेलिङ स्टप कडा गर्नुहोस्।`,
      guidanceEnglish: `Tighten your trailing stop to protect gains. Supply exhaustion indicates institutional scale-out.`
    };
  }

  if (profitMarginPct >= 20.0) {
    return {
      isOffloading: false,
      severity: 'EXTENDED_PROFIT_WATCH',
      profitMarginPct: +profitMarginPct.toFixed(1),
      operatorFloor: +operatorFloor.toFixed(1),
      offloadingBrokers: [],
      suggestedAction: 'MONITOR_CLOSELY',
      suggestedTrailingStop: +(Math.max(operatorFloor * 1.08, ltp * 0.93)).toFixed(1),
      title: '👀 EXTENDED OPERATOR PROFIT ZONE',
      reason: `Operators are sitting on +${profitMarginPct.toFixed(1)}% gain. Watch for sudden block selling.`,
      guidanceNepali: `अपरेटरहरू +${profitMarginPct.toFixed(1)}% नाफामा छन्। ठूला बिक्री अर्डर आएमा तुरुन्त बाहिरिनुहोस्।`,
      guidanceEnglish: `Operators hold deep profits. Ride the trend but do not add new money.`
    };
  }

  return {
    isOffloading: false,
    severity: 'NONE',
    profitMarginPct: +profitMarginPct.toFixed(1),
    operatorFloor: +operatorFloor.toFixed(1),
    offloadingBrokers: [],
    status: 'NORMAL_HOLD',
    message: 'No institutional offloading detected.'
  };
}

/**
 * Helper to identify NEPSE odd-lot trades (< 10 kitta or explicit ODD_LOT board)
 */
export function isOddLotContract(t) {
  if (!t) return false;
  const qty = Math.round(Number(t.quantity || t.qty || t.kitta || t.contractQuantity || 0));
  const board = String(t.board || t.tradeType || t.type || '').toUpperCase();
  return (qty > 0 && qty < 10) || board.includes('ODD');
}

/**
 * Evaluates NEPSE "Cornered Float + 20% Monthly Run-Up" dump risk (MacroLens NP framework).
 * Distinguishes quiet accumulation on flat prices from post-markup cornered-float distribution hazard.
 */
export function evaluateCorneredFloatRisk({
  top3NetBuyQty = 0,
  freeFloatShares = null,
  topBrokerFloatPct = null,
  monthlyReturnPct = null,
} = {}) {
  const explicitPct = (topBrokerFloatPct === null || topBrokerFloatPct === undefined || topBrokerFloatPct === '')
    ? NaN
    : Number(topBrokerFloatPct);
  const floatNum = (freeFloatShares === null || freeFloatShares === undefined || freeFloatShares === '')
    ? NaN
    : Number(freeFloatShares);
  const derivedPct = Number.isFinite(explicitPct) && explicitPct >= 0
    ? +explicitPct.toFixed(2)
    : (Number.isFinite(floatNum) && floatNum > 0
      ? +((Math.max(0, Number(top3NetBuyQty) || 0) / floatNum) * 100).toFixed(2)
      : null);

  const mRetRaw = monthlyReturnPct === null || monthlyReturnPct === undefined || monthlyReturnPct === ''
    ? NaN
    : Number(monthlyReturnPct);
  const mRet = Number.isFinite(mRetRaw) ? +mRetRaw.toFixed(2) : null;

  if (derivedPct === null) {
    return {
      tier: 'UNKNOWN_FLOAT',
      isHighDumpRisk: false,
      topBrokerFloatPct: null,
      monthlyReturnPct: mRet,
      historicalDropRatePct: null,
      warning: null,
    };
  }

  if (derivedPct >= 16 && mRet !== null && mRet >= 20) {
    return {
      tier: 'HIGH_DUMP_RISK',
      isHighDumpRisk: true,
      topBrokerFloatPct: derivedPct,
      monthlyReturnPct: mRet,
      historicalDropRatePct: 50.0,
      warning: `Cornered-float warning: top brokers hold ~${derivedPct}% of free float after a +${mRet}% monthly move (high historical 25%+ pullback risk). Avoid chasing.`,
    };
  }

  if (derivedPct >= 16 && (mRet === null || mRet < 5)) {
    return {
      tier: 'QUIET_ACCUMULATION',
      isHighDumpRisk: false,
      topBrokerFloatPct: derivedPct,
      monthlyReturnPct: mRet,
      historicalDropRatePct: mRet !== null ? 6.2 : null,
      warning: null,
    };
  }

  if (derivedPct >= 16) {
    return {
      tier: 'ELEVATED_CONCENTRATION',
      isHighDumpRisk: false,
      topBrokerFloatPct: derivedPct,
      monthlyReturnPct: mRet,
      historicalDropRatePct: 24.3,
      warning: `Top brokers hold ~${derivedPct}% of free float. Monitor for distribution if price extends >= +20% in a month.`,
    };
  }

  return {
    tier: 'NORMAL',
    isHighDumpRisk: false,
    topBrokerFloatPct: derivedPct,
    monthlyReturnPct: mRet,
    historicalDropRatePct: 4.5,
    warning: null,
  };
}

/**
 * Standard NEPSE floorsheet interpretation caveats (always surfaced to prevent false cornering reads).
 */
export function buildFloorsheetCaveats({ oddLotTradesCount = 0, excludeOddLot = false } = {}) {
  const caveats = [
    'BO-to-BO off-market transfers do not appear on the public NEPSE floorsheet.',
    'A single broker ID aggregates hundreds of distinct retail and institutional client accounts.',
  ];
  if (oddLotTradesCount > 0 && !excludeOddLot) {
    caveats.push(`${oddLotTradesCount} odd-lot trade(s) are included in raw totals; verify volume excludes odd-lot noise.`);
  }
  return caveats;
}

export function aggregateBrokerMicrostructure(params = {}) {
  const p = params || {};
  const normSym = String(p.symbol || p.targetSymbol || '').toUpperCase().trim();
  const windowData = Array.isArray(p.windowData) ? p.windowData : (Array.isArray(p.dailyHistory) ? p.dailyHistory : []);
  const rawTrades = Array.isArray(p.contracts)
    ? p.contracts
    : (Array.isArray(p.trades)
      ? p.trades
      : (Array.isArray(p.floorsheet)
        ? p.floorsheet
        : (Array.isArray(p.rawTrades) ? p.rawTrades : [])));
  const dailyLedgerRows = Array.isArray(p.dailyLedgerRows) ? p.dailyLedgerRows : (Array.isArray(p.brokerRows) ? p.brokerRows : []);
  const stockSummary = p.stockSummary || {};
  const days = Number(p.days || 1);

  const brokerMap = new Map();
  let totalVolume = 0;
  let totalTurnover = 0;
  let totalTradesCount = 0;
  let totalNonCrossBuyVol = 0;
  let totalNonCrossSellVol = 0;
  let crossTradesCount = 0;
  let crossVolume = 0;
  let crossTurnover = 0;
  let oddLotTradesCount = 0;
  let oddLotVolume = 0;
  let oddLotTurnover = 0;

  // Check if rawTrades is an incomplete partial sample (e.g. from 100-trade paginated floorsheet)
  const rbaCandidate = p.realBrokerAnalysis || stockSummary?.realBrokerAnalysis || stockSummary?.brokerAnalysis;
  const hasFullRba = Boolean(
    rbaCandidate && (
      (Array.isArray(rbaCandidate.brokers) && rbaCandidate.brokers.length > 0) ||
      (Array.isArray(rbaCandidate.topBuyers) && rbaCandidate.topBuyers.length > 0)
    )
  );
  const expectedVol = Number(stockSummary.total_volume || stockSummary.totalTradedQuantity || stockSummary.volume || rbaCandidate?.totalVolume || 0);

  const rawTradesVol = rawTrades.reduce((acc, t) => {
    const s = String(t.symbol || t.stockSymbol || t.contractSymbol || '').toUpperCase().trim();
    if (!normSym || !s || s === normSym) {
      return acc + Number(t.quantity || t.qty || t.kitta || t.contractQuantity || 0);
    }
    return acc;
  }, 0);

  // If we have an authentic realBrokerAnalysis and the raw trades cover less than 85% of total volume,
  // or if rawTradesVol is less than 50% of expected session volume, do NOT let the partial snippet corrupt broker concentration.
  const isPartialFragment = (hasFullRba && expectedVol >= 500 && rawTradesVol < expectedVol * 0.85) ||
                            (expectedVol >= 500 && rawTradesVol < expectedVol * 0.5 && (hasFullRba || windowData.length > 0 || dailyLedgerRows.length > 0));

  // PATH 1: Raw floorsheet contracts provided (only if representative of the session)
  if (rawTrades.length > 0 && !isPartialFragment) {
    const symbolTrades = rawTrades.filter(t => {
      const s = String(t.symbol || t.stockSymbol || t.contractSymbol || '').toUpperCase().trim();
      return !normSym || !s || s === normSym;
    });

    const seenContracts = new Set();
    for (const t of symbolTrades) {
      const cid = String(t.contractId ?? t.contract_no ?? t.contractNo ?? t.id ?? '').trim();
      if (cid) {
        if (seenContracts.has(cid)) continue;
        seenContracts.add(cid);
      }

      const qty = Math.round(Number(t.quantity || t.qty || t.kitta || t.contractQuantity || 0));
      const rate = Number(t.rate || t.price || t.contractRate || 0);
      const rawAmt = Number(t.amount || t.contractAmount || 0);
      const expectedAmt = qty > 0 && rate > 0 ? Number((qty * rate).toFixed(2)) : 0;
      const amt = (expectedAmt > 0 && (rawAmt <= 0 || Math.abs(rawAmt - expectedAmt) > Math.max(1, expectedAmt * 0.01)))
        ? expectedAmt
        : (rawAmt > 0 ? rawAmt : expectedAmt);
      const rawBId = String(t.buyer || t.buyerBroker || t.buyer_broker || t.buyerMemberId || '').replace(/^0+/, '').trim();
      const rawSId = String(t.seller || t.sellerBroker || t.seller_broker || t.sellerMemberId || '').replace(/^0+/, '').trim();
      const bId = /^\d+$/.test(rawBId) ? rawBId : '';
      const sId = /^\d+$/.test(rawSId) ? rawSId : '';
      const isCross = Boolean(bId && sId && bId === sId);

      if (qty <= 0) continue;

      const isOddLot = isOddLotContract(t);
      if (isOddLot) {
        oddLotTradesCount++;
        oddLotVolume += qty;
        oddLotTurnover += amt;
        if (p.excludeOddLot) {
          continue; // Guard: skip odd lot from standard continuous auction price discovery
        }
      }

      totalVolume += qty;
      totalTurnover += amt;
      totalTradesCount += 1;

      if (isCross) {
        crossTradesCount++;
        crossVolume += qty;
        crossTurnover += amt;
      } else {
        totalNonCrossBuyVol += qty;
        totalNonCrossSellVol += qty;
      }

      // Record buyer
      if (bId) {
        if (!brokerMap.has(bId)) {
          brokerMap.set(bId, {
            brokerId: bId,
            brokerName: getBrokerName(bId),
            buyVol: 0,
            sellVol: 0,
            crossVol: 0,
            nonCrossBuyVol: 0,
            nonCrossSellVol: 0,
            buyAmt: 0,
            sellAmt: 0,
            buyTrades: 0,
            sellTrades: 0
          });
        }
        const b = brokerMap.get(bId);
        b.buyVol += qty;
        b.buyAmt += amt;
        b.buyTrades += 1;
        if (isCross) {
          b.crossVol = (b.crossVol || 0) + qty;
        } else {
          b.nonCrossBuyVol += qty;
        }
      }

      // Record seller
      if (sId) {
        if (!brokerMap.has(sId)) {
          brokerMap.set(sId, {
            brokerId: sId,
            brokerName: getBrokerName(sId),
            buyVol: 0,
            sellVol: 0,
            crossVol: 0,
            nonCrossBuyVol: 0,
            nonCrossSellVol: 0,
            buyAmt: 0,
            sellAmt: 0,
            buyTrades: 0,
            sellTrades: 0
          });
        }
        const s = brokerMap.get(sId);
        s.sellVol += qty;
        s.sellAmt += amt;
        s.sellTrades += 1;
        if (!isCross) {
          s.nonCrossSellVol += qty;
        }
      }
    }
  }
  // PATH 2: windowData (multi-day session objects) provided
  else if (windowData.length > 0) {
    // Exclude any partial session (e.g. 2026-10-25 with only 2 scrips) from multi-day calculation windows
    const validSessions = windowData.filter(s => 
      s.calendarStatus !== 'PARTIAL_SESSION' && 
      s.calendar_status !== 'PARTIAL_SESSION' && 
      s.trade_date !== '2026-10-25' && 
      s.date !== '2026-10-25'
    );
    const slice = validSessions.slice(0, days);
    for (const session of slice) {
      totalVolume += Number(session.totalVolume || session.volume || 0);
      totalTurnover += Number(session.totalTurnover || session.turnover || 0);
      totalTradesCount += Number(session.transactions || session.trades || session.totalTransactions || 0);

      for (const b of (session.brokers || [])) {
        const bId = String(b.brokerId || b.broker || b.id || b.brokerNo || '').replace(/^0+/, '').trim();
        if (!bId) continue;

        if (!brokerMap.has(bId)) {
          brokerMap.set(bId, {
            brokerId: bId,
            brokerName: getBrokerName(bId),
            buyVol: 0,
            sellVol: 0,
            crossVol: 0,
            nonCrossBuyVol: 0,
            nonCrossSellVol: 0,
            buyAmt: 0,
            sellAmt: 0,
            buyTrades: 0,
            sellTrades: 0
          });
        }
        const prev = brokerMap.get(bId);
        const bVol = Number(b.buyVol || b.buyQty || b.shares || b.volume || 0);
        const sVol = Number(b.sellVol || b.sellQty || 0);
        const bAmt = Number(b.buyAmt ?? b.buyAmount ?? (bVol * Number(b.avgBuyPrice || b.rate || 0)) ?? 0);
        const sAmt = Number(b.sellAmt ?? b.sellAmount ?? (sVol * Number(b.avgSellPrice || b.rate || 0)) ?? 0);

        const bCross = Number(b.crossVol || b.cross_vol || 0);
        const nonCrossB = Math.max(0, bVol - bCross);
        const nonCrossS = Math.max(0, sVol - bCross);

        prev.buyVol += bVol;
        prev.sellVol += sVol;
        prev.crossVol = (prev.crossVol || 0) + bCross;
        prev.nonCrossBuyVol += nonCrossB;
        prev.nonCrossSellVol += nonCrossS;
        prev.buyAmt += bAmt;
        prev.sellAmt += sAmt;
        if (bVol > 0) prev.buyTrades += Number(b.buyTrades || b.trades || 1);
        if (sVol > 0) prev.sellTrades += Number(b.sellTrades || b.trades || 1);

        totalNonCrossBuyVol += nonCrossB;
        totalNonCrossSellVol += nonCrossS;
      }
    }
    if (totalNonCrossBuyVol === 0 && crossVolume === 0) totalNonCrossBuyVol = totalVolume;
    if (totalNonCrossSellVol === 0 && crossVolume === 0) totalNonCrossSellVol = totalVolume;
  }
  // PATH 3: dailyLedgerRows (direct SQLite rows) provided
  else if (dailyLedgerRows.length > 0) {
    for (const r of dailyLedgerRows) {
      if (r.calendarStatus === 'PARTIAL_SESSION' || r.calendar_status === 'PARTIAL_SESSION' || r.trade_date === '2026-10-25' || r.tradeDate === '2026-10-25') {
        continue;
      }
      const bId = String(r.brokerId || r.broker || r.broker_id || r.broker_no || '').replace(/^0+/, '').trim();
      if (!bId) continue;

      const bVol = Number(r.buyVol || r.buy_vol || r.buyKitta || r.buy_kitta || 0);
      const sVol = Number(r.sellVol || r.sell_vol || r.sellKitta || r.sell_kitta || 0);
      const bAmt = Number(r.buyAmt || r.buy_amt || r.buyAmount || r.buy_amount || 0);
      const sAmt = Number(r.sellAmt || r.sell_amt || r.sellAmount || r.sell_amount || 0);
      const crossVol = Number(r.crossVol || r.cross_vol || 0);
      const nonCrossB = Math.max(0, bVol - crossVol);
      const nonCrossS = Math.max(0, sVol - crossVol);

      totalVolume += bVol;
      totalTurnover += bAmt;

      if (!brokerMap.has(bId)) {
        brokerMap.set(bId, {
          brokerId: bId,
          brokerName: getBrokerName(bId),
          buyVol: 0,
          sellVol: 0,
          crossVol: 0,
          nonCrossBuyVol: 0,
          nonCrossSellVol: 0,
          buyAmt: 0,
          sellAmt: 0,
          buyTrades: 0,
          sellTrades: 0
        });
      }
      const prev = brokerMap.get(bId);
      prev.buyVol += bVol;
      prev.sellVol += sVol;
      prev.crossVol = (prev.crossVol || 0) + crossVol;
      prev.nonCrossBuyVol += nonCrossB;
      prev.nonCrossSellVol += nonCrossS;
      prev.buyAmt += bAmt;
      prev.sellAmt += sAmt;
      if (bVol > 0) prev.buyTrades += Number(r.buyTrades || r.trades || 1);
      if (sVol > 0) prev.sellTrades += Number(r.sellTrades || r.trades || 1);

      totalNonCrossBuyVol += nonCrossB;
      totalNonCrossSellVol += nonCrossS;
    }
    // When non-cross total is 0, do NOT fallback to totalVolume (Part D)
  }
  // PATH 4: realBrokerAnalysis / cached broker data provided
  else if (p.realBrokerAnalysis || stockSummary?.realBrokerAnalysis || stockSummary?.brokerAnalysis) {
    const rba = p.realBrokerAnalysis || stockSummary?.realBrokerAnalysis || stockSummary?.brokerAnalysis;
    const rawBuyers = Array.isArray(rba?.topBuyers) ? rba.topBuyers : (Array.isArray(rba?.topBuyerBrokers) ? rba.topBuyerBrokers : []);
    const rawSellers = Array.isArray(rba?.topSellers) ? rba.topSellers : (Array.isArray(rba?.topSellerBrokers) ? rba.topSellerBrokers : []);
    const brokersList = Array.isArray(rba?.brokers) && rba.brokers.length > 0 ? rba.brokers : [...rawBuyers, ...rawSellers];

    if (brokersList.length > 0) {
      let sumBuyVol = 0;
      let sumSellVol = 0;
      let sumBuyAmt = 0;
      let sumSellAmt = 0;
      for (const b of brokersList) {
        const bId = String(b.brokerId || b.broker || b.id || b.brokerNo || '').replace(/^0+/, '').trim();
        if (!bId) continue;
        const bVol = Number(b.buyVol || b.buyQty || b.buyKitta || b.shares || (b.sellQty || b.sellKitta ? 0 : b.volume) || 0);
        const sVol = Number(b.sellVol || b.sellQty || b.sellKitta || 0);
        const bAmt = Number(b.buyAmt ?? b.buyAmount ?? (bVol * Number(b.avgBuyPrice || b.avgBuyRate || b.rate || 0)) ?? 0);
        const sAmt = Number(b.sellAmt ?? b.sellAmount ?? (sVol * Number(b.avgSellPrice || b.avgSellRate || b.rate || 0)) ?? 0);
        const bCross = Number(b.crossVol || b.cross_vol || 0);
        const nonCrossB = Math.max(0, bVol - bCross);
        const nonCrossS = Math.max(0, sVol - bCross);

        sumBuyVol += bVol;
        sumSellVol += sVol;
        sumBuyAmt += bAmt;
        sumSellAmt += sAmt;

        if (!brokerMap.has(bId)) {
          brokerMap.set(bId, {
            brokerId: bId,
            brokerName: b.brokerName || b.name || getBrokerName(bId),
            buyVol: 0,
            sellVol: 0,
            crossVol: 0,
            nonCrossBuyVol: 0,
            nonCrossSellVol: 0,
            buyAmt: 0,
            sellAmt: 0,
            buyTrades: 0,
            sellTrades: 0
          });
        }
        const prev = brokerMap.get(bId);
        prev.buyVol += bVol;
        prev.sellVol += sVol;
        prev.crossVol += bCross;
        prev.nonCrossBuyVol += nonCrossB;
        prev.nonCrossSellVol += nonCrossS;
        prev.buyAmt += bAmt;
        prev.sellAmt += sAmt;
        if (bVol > 0) prev.buyTrades += Number(b.buyTrades || b.trades || 1);
        if (sVol > 0) prev.sellTrades += Number(b.sellTrades || b.trades || 1);

        totalNonCrossBuyVol += nonCrossB;
        totalNonCrossSellVol += nonCrossS;
      }
      // Do NOT sum buyVol + sellVol (which doubles market volume); use authoritative totalVolume or max(sumBuyVol, sumSellVol)
      totalVolume = Number(rba?.totalVolume || rba?.summary?.totalVolume || 0) || Math.max(sumBuyVol, sumSellVol);
      totalTurnover = Number(rba?.totalTurnover || rba?.summary?.totalTurnover || rba?.summary?.totalAmount || 0) || Math.max(sumBuyAmt, sumSellAmt);
      if (totalNonCrossBuyVol === 0) totalNonCrossBuyVol = totalVolume;
      if (totalNonCrossSellVol === 0) totalNonCrossSellVol = totalVolume;
    }
  }

  // Stock summary fallback volume / turnover
  const summaryVol = Number(stockSummary.total_volume || stockSummary.totalTradedQuantity || stockSummary.volume || 0);
  const summaryTurnover = Number(stockSummary.total_turnover || stockSummary.totalTurnover || stockSummary.turnover || 0);
  if (totalVolume === 0 && summaryVol > 0) totalVolume = summaryVol;
  if (totalTurnover === 0 && summaryTurnover > 0) totalTurnover = summaryTurnover;

  // Build Enriched Broker Profiles (Strictly Amount/Quantity-Weighted VWAP)
  const allBrokers = Array.from(brokerMap.values()).map(b => {
    const netQty = b.buyVol - b.sellVol;
    const netAmt = b.buyAmt - b.sellAmt;
    const avgBuyPrice = b.buyVol > 0 ? Number((b.buyAmt / b.buyVol).toFixed(2)) : 0;
    const avgSellPrice = b.sellVol > 0 ? Number((b.sellAmt / b.sellVol).toFixed(2)) : 0;
    const combinedVol = b.buyVol + b.sellVol;
    const vwap = combinedVol > 0 ? Number(((b.buyAmt + b.sellAmt) / combinedVol).toFixed(2)) : 0;
    const retentionPct = b.buyVol > 0 ? Number(((Math.max(0, netQty) / b.buyVol) * 100).toFixed(1)) : 0;
    const buyPct = totalVolume > 0 ? Number(Math.min(100, Math.max(0, (b.buyVol / totalVolume) * 100)).toFixed(1)) : 0;
    const sellPct = totalVolume > 0 ? Number(Math.min(100, Math.max(0, (b.sellVol / totalVolume) * 100)).toFixed(1)) : 0;
    const pct = buyPct;

    return {
      broker: b.brokerId,
      brokerId: b.brokerId,
      brokerName: b.brokerName,
      name: b.brokerName,
      volume: b.buyVol,
      buyVol: b.buyVol,
      buyVolume: b.buyVol,
      buyQty: b.buyVol,
      sellVol: b.sellVol,
      sellVolume: b.sellVol,
      sellQty: b.sellVol,
      crossVol: b.crossVol || 0,
      nonCrossVolume: b.nonCrossBuyVol,
      nonCrossBuyVol: b.nonCrossBuyVol,
      nonCrossSellVol: b.nonCrossSellVol,
      amount: b.buyAmt,
      buyAmt: b.buyAmt,
      buyAmount: b.buyAmt,
      buyTurnoverNpr: b.buyAmt,
      sellAmt: b.sellAmt,
      sellAmount: b.sellAmt,
      sellTurnoverNpr: b.sellAmt,
      avgBuyPrice,
      avgBuyRate: avgBuyPrice,
      avgSellPrice,
      avgSellRate: avgSellPrice,
      vwap,
      netVol: netQty,
      netQty,
      netKitta: netQty,
      netAmount: netAmt,
      netAmt,
      holdQty: Math.max(0, netQty),
      signedHoldQty: netQty,
      retentionPct,
      pct,
      buyPct,
      sellPct,
      sharePct: buyPct,
      trades: b.buyTrades + b.sellTrades,
      buyTrades: b.buyTrades,
      sellTrades: b.sellTrades
    };
  });

  const sortedBuyers = [...allBrokers].sort((a, b) => (b.buyVol - a.buyVol) || (b.buyAmt - a.buyAmt) || String(a.brokerId).localeCompare(String(b.brokerId), undefined, { numeric: true }));
  const sortedSellers = [...allBrokers]
    .sort((a, b) => (b.sellVol - a.sellVol) || (b.sellAmt - a.sellAmt) || String(a.brokerId).localeCompare(String(b.brokerId), undefined, { numeric: true }))
    .map(s => ({
      ...s,
      volume: s.sellVol,
      nonCrossVolume: s.nonCrossSellVol,
      amount: s.sellAmt,
      pct: s.sellPct,
      sharePct: s.sellPct
    }));
  const topAccumulators = [...allBrokers].filter(b => b.netQty > 0).sort((a, b) => (b.netQty - a.netQty) || (b.netAmt - a.netAmt) || String(a.brokerId).localeCompare(String(b.brokerId), undefined, { numeric: true }));
  const topDistributors = [...allBrokers].filter(b => b.netQty < 0).sort((a, b) => (a.netQty - b.netQty) || (a.netAmt - b.netAmt) || String(a.brokerId).localeCompare(String(b.brokerId), undefined, { numeric: true }));

  // Gross Concentration strictly excludes same-broker cross trades from numerator AND denominator (Item 1 & 6)
  const top3GrossBuyVol = sortedBuyers.slice(0, 3).reduce((sum, b) => sum + (b.nonCrossBuyVol ?? b.buyVol), 0);
  const top5GrossBuyVol = sortedBuyers.slice(0, 5).reduce((sum, b) => sum + (b.nonCrossBuyVol ?? b.buyVol), 0);
  const top3GrossSellVol = sortedSellers.slice(0, 3).reduce((sum, s) => sum + (s.nonCrossSellVol ?? s.sellVol), 0);

  // Exclude crosses from both numerator AND denominator (External Arm's-Length Market Volume Denominator)
  // When non-cross total is 0, do NOT fallback to totalVolume (Part D)
  const effBuyVol = totalNonCrossBuyVol;
  const effSellVol = totalNonCrossSellVol;

  let bcr3BuyPct = effBuyVol > 0 ? Number(Math.min(100.0, Math.max(0, (top3GrossBuyVol / effBuyVol) * 100)).toFixed(1)) : 0;
  let bcr5BuyPct = effBuyVol > 0 ? Number(Math.min(100.0, Math.max(0, (top5GrossBuyVol / effBuyVol) * 100)).toFixed(1)) : 0;
  let scr3SellPct = effSellVol > 0 ? Number(Math.min(100.0, Math.max(0, (top3GrossSellVol / effSellVol) * 100)).toFixed(1)) : 0;

  // If authentic concentration was already supplied in rba without raw trades
  const rbaData = p.realBrokerAnalysis || stockSummary?.realBrokerAnalysis || stockSummary?.brokerAnalysis;
  if (rawTrades.length === 0 && rbaData?.bcr3BuyPct !== undefined) {
    bcr3BuyPct = Number(Math.min(100.0, Math.max(0, Number(rbaData.bcr3BuyPct))).toFixed(1));
    const suppliedBcr5 = rbaData.bcr5BuyPct != null && Number.isFinite(Number(rbaData.bcr5BuyPct))
      ? Number(rbaData.bcr5BuyPct)
      : Math.max(bcr5BuyPct, bcr3BuyPct);
    bcr5BuyPct = Number(Math.min(100.0, Math.max(bcr3BuyPct, suppliedBcr5)).toFixed(1));
  } else if (rawTrades.length === 0 && rbaData?.concentrationPct !== undefined) {
    bcr3BuyPct = Number(Math.min(100.0, Math.max(0, Number(rbaData.concentrationPct))).toFixed(1));
    const suppliedBcr5 = rbaData.bcr5BuyPct != null && Number.isFinite(Number(rbaData.bcr5BuyPct))
      ? Number(rbaData.bcr5BuyPct)
      : Math.max(bcr5BuyPct, bcr3BuyPct);
    bcr5BuyPct = Number(Math.min(100.0, Math.max(bcr3BuyPct, suppliedBcr5)).toFixed(1));
  }

  // Bilateral Cross-Trade Neutralization (Part D)
  const isPureCrossTrade = Boolean(totalVolume > 0 && totalNonCrossBuyVol === 0);
  const isMatchedCrossTrade = Boolean(
    isPureCrossTrade || (
      sortedBuyers.length > 0 &&
      sortedSellers.length > 0 &&
      sortedBuyers[0]?.brokerId === sortedSellers[0]?.brokerId &&
      (totalNonCrossBuyVol === 0 || (bcr3BuyPct >= 95 && scr3SellPct >= 95))
    )
  );

  // Thin Sample Guard (< 500 kitta with <= 1 trade, or volume < 200)
  const isThinSample = !isMatchedCrossTrade && ((rawTrades.length > 0 && rawTrades.length <= 1 && totalVolume < 500) || (totalVolume > 0 && totalVolume < 200));
  if (isThinSample) {
    bcr3BuyPct = 0;
    bcr5BuyPct = 0;
    scr3SellPct = 0;
  }

  // Net Concentration strictly uses non-cross denominator (Part D)
  const top3NetBuyVol = topAccumulators.slice(0, 3).reduce((sum, b) => sum + b.netQty, 0);
  const top5NetBuyVol = topAccumulators.slice(0, 5).reduce((sum, b) => sum + b.netQty, 0);
  const top3NetSellVol = topDistributors.slice(0, 3).reduce((sum, s) => sum + Math.abs(s.netQty), 0);

  const bcr3NetPct = effBuyVol > 0 ? Number(Math.min(100.0, Math.max(0, (top3NetBuyVol / effBuyVol) * 100)).toFixed(1)) : 0;
  const bcr5NetPct = effBuyVol > 0 ? Number(Math.min(100.0, Math.max(0, (top5NetBuyVol / effBuyVol) * 100)).toFixed(1)) : 0;
  const scr3NetPct = effSellVol > 0 ? Number(Math.min(100.0, Math.max(0, (top3NetSellVol / effSellVol) * 100)).toFixed(1)) : 0;
  const scr3GrossSellPct = effSellVol > 0 ? Number(Math.min(100.0, Math.max(0, (top3GrossSellVol / effSellVol) * 100)).toFixed(1)) : 0;

  // Average Trade Sizes & Asymmetry
  const top3BuyerTrades = sortedBuyers.slice(0, 3).reduce((sum, b) => sum + Math.max(1, b.buyTrades), 0);
  const top3SellerTrades = sortedSellers.slice(0, 3).reduce((sum, s) => sum + Math.max(1, s.sellTrades), 0);
  const avgBuyTradeSize = top3BuyerTrades > 0 ? Math.round(top3GrossBuyVol / top3BuyerTrades) : 0;
  const avgSellTradeSize = top3SellerTrades > 0 ? Math.round(top3GrossSellVol / top3SellerTrades) : 0;
  const tradeSizeRatio = avgSellTradeSize > 0 ? Number((avgBuyTradeSize / avgSellTradeSize).toFixed(2)) : 1.0;

  const marketVWAP = totalVolume > 0 ? Number((totalTurnover / totalVolume).toFixed(2)) : 0;
  const top5GrossBuyAmt = topAccumulators.slice(0, 5).reduce((sum, b) => sum + b.buyAmt, 0);
  const top5GrossBuyQty = topAccumulators.slice(0, 5).reduce((sum, b) => sum + b.buyVol, 0);
  const bigBrokerVWAP = top5GrossBuyQty > 0 ? Number((top5GrossBuyAmt / top5GrossBuyQty).toFixed(2)) : marketVWAP;

  // Prices & Price Change
  const latestClose = Number(stockSummary.close_price || stockSummary.close || stockSummary.ltp || (windowData[0]?.close || marketVWAP));
  const openPrice = Number(stockSummary.open_price || stockSummary.open || (windowData[windowData.length - 1]?.open || latestClose));
  const priceChangePct = openPrice > 0 ? Number((((latestClose - openPrice) / openPrice) * 100).toFixed(2)) : 0;

  // Relative & Absolute Minimum Activity Guards (Item 5 & 6)
  // Absolute floors:
  // MIN_ABS_VOLUME = 200 kitta, MIN_ABS_TURNOVER = 50,000 NPR, MIN_ABS_BROKERS = 3, MIN_ABS_TRADES = 3
  // Relative baseline: 20-session average volume, turnover, trade count
  const baseline20d = p.baseline20d || stockSummary?.baseline20d || stockSummary?.history20d || null;
  const avgVol20 = Number(baseline20d?.avgVolume || baseline20d?.avgVol || stockSummary?.avgVolume20 || 0);
  const avgTurnover20 = Number(baseline20d?.avgTurnover || stockSummary?.avgTurnover20 || 0);
  const avgTrades20 = Number(baseline20d?.avgTrades || stockSummary?.avgTrades20 || 0);

  // UNTUNED: Relative activity floors (20% of 20-session baseline)
  const RELATIVE_FLOOR_PCT = 0.20;
  const isBelowRelativeFloor = Boolean(
    (avgVol20 > 0 && totalVolume < avgVol20 * RELATIVE_FLOOR_PCT) ||
    (avgTurnover20 > 0 && totalTurnover < avgTurnover20 * RELATIVE_FLOOR_PCT) ||
    (avgTrades20 > 0 && totalTradesCount < avgTrades20 * RELATIVE_FLOOR_PCT)
  );

  const distinctBrokers = allBrokers.length;
  const isUnderactive = !isPureCrossTrade && !isMatchedCrossTrade && (
    (totalTurnover > 0 && totalTurnover < 50000) ||
    (totalVolume > 0 && totalVolume < 200) ||
    (distinctBrokers > 0 && distinctBrokers < 3) ||
    (totalTradesCount > 0 && totalTradesCount < 3) ||
    isBelowRelativeFloor
  );

  // Wyckoff Classification (Item 4 & 5)
  let phase = "NEUTRAL_RETAIL";
  let phaseLabel = "Normal Retail Flow";
  let smartMoneyBias = "Neutral";
  let adSignal = "Neutral";
  let orderFlowVeto = { isVetoed: false, reason: null, severity: 'NONE' };
  let operatorOffloadWarning = null;

  if (isPureCrossTrade || isMatchedCrossTrade) {
    phase = "NEUTRAL_RETAIL";
    phaseLabel = "Bilateral Block Transfer";
    smartMoneyBias = "Neutral";
    adSignal = "Neutral";
  } else if (isThinSample) {
    phase = "INSUFFICIENT_ACTIVITY";
    phaseLabel = "INSUFFICIENT ACTIVITY";
    smartMoneyBias = "Insufficient Data";
    adSignal = "INSUFFICIENT ACTIVITY";
  } else if (isUnderactive || totalVolume === 0) {
    phase = "INSUFFICIENT_ACTIVITY";
    phaseLabel = "INSUFFICIENT ACTIVITY";
    smartMoneyBias = "INSUFFICIENT ACTIVITY";
    adSignal = "INSUFFICIENT ACTIVITY";
  } else {
    // All thresholds below are UNTUNED heuristic baseline thresholds (Item 5)
    // Symmetrical k=3 comparisons on both buy and sell sides with dominance margins
    // Prevents false distribution trap when buy concentration (BCR3) is high (e.g. 54.1%) and matches or approaches selling
    // Intraday Churn & Retention Rate (Distinguishes day-trading scalps from genuine multi-day cold storage)
    const top3NetRetentionRate = top3GrossBuyVol > 0 ? (top3NetBuyVol / top3GrossBuyVol) : 0;
    const isDayTradingChurn = (bcr3BuyPct >= 30.0 || scr3GrossSellPct >= 30.0) && top3NetRetentionRate < 0.25 && Math.abs(bcr3BuyPct - scr3GrossSellPct) < 10.0;

    const isTwoWayInstitutionalActivity = !isDayTradingChurn && bcr3BuyPct >= 35.0 && scr3GrossSellPct >= 35.0 && Math.abs(bcr3BuyPct - scr3GrossSellPct) < 8.0;

    const isInstitutionalDumping = !isTwoWayInstitutionalActivity && (
                                   (scr3NetPct >= 20.0 && (scr3NetPct - bcr3NetPct) >= 8.0) ||
                                   (scr3GrossSellPct >= 42.0 && (scr3GrossSellPct - bcr3BuyPct) >= 8.0) ||
                                   (scr3GrossSellPct >= 45.0 && tradeSizeRatio <= 0.70));
    const isBullTrap = !isTwoWayInstitutionalActivity && scr3NetPct >= 20.0 && (scr3NetPct - bcr3NetPct) >= 8.0 && priceChangePct > 2.5;
    const isInstitutionalAccumulation = (bcr3NetPct >= 18.0 && (bcr3NetPct - scr3NetPct) >= 6.0 && scr3NetPct < 15.0) ||
                                        (bcr3BuyPct >= 40.0 && (bcr3BuyPct - scr3GrossSellPct) >= 5.0 && tradeSizeRatio >= 1.25 && top3NetRetentionRate >= 0.40);
    const isActiveMarkup = bcr3NetPct >= 15.0 && (bcr3NetPct - scr3NetPct) >= 5.0 && priceChangePct > 4.5 && latestClose >= bigBrokerVWAP;
    const isRetailAbsorption = bcr3BuyPct > scr3SellPct && bcr3NetPct > scr3NetPct && scr3NetPct < 14.0 && scr3GrossSellPct < 30.0 && tradeSizeRatio >= 1.05;

    orderFlowVeto = evaluateOrderFlowVeto({
      totalVolume,
      bcr3BuyPct,
      scr3SellPct: scr3GrossSellPct,
      topSellers: sortedSellers,
      smartMoneyNetFlowPct: bcr3NetPct - scr3NetPct
    }, stockSummary);

    operatorOffloadWarning = evaluateOperatorOffloadWarning(stockSummary?.symbol, {
      topSellers: sortedSellers,
      brokers: allBrokers,
      scr3SellPct: scr3GrossSellPct
    }, stockSummary);

    if (orderFlowVeto.isVetoed) {
      phase = priceChangePct >= 0 ? "BULL_TRAP" : "DISTRIBUTION_DANGER";
      phaseLabel = priceChangePct >= 0
        ? "Bull Trap (Retail Buying into Whale Dump)"
        : "Distribution Danger (Whale Offloading)";
      smartMoneyBias = "Operator Offloading";
      adSignal = "Distribution";
    } else if (isDayTradingChurn) {
      phase = "INTRADAY_CHURN";
      phaseLabel = "Intraday Churn (Day Trading / Low Retention)";
      smartMoneyBias = "Intraday Churn";
      adSignal = "Neutral";
    } else if (isTwoWayInstitutionalActivity) {
      phase = "ACCUMULATION_REACCUMULATION";
      phaseLabel = "Balanced Institutional Flow (High 2-Way Volume)";
      smartMoneyBias = "Institutional Absorption";
      adSignal = bcr3BuyPct >= scr3GrossSellPct ? "Accumulation" : "Neutral";
    } else if (isBullTrap) {
      phase = "BULL_TRAP";
      phaseLabel = "Bull Trap (Retail Buying Top)";
      smartMoneyBias = "Operator Offloading";
      adSignal = "Distribution";
    } else if (isInstitutionalDumping) {
      phase = "DISTRIBUTION_DANGER";
      phaseLabel = "Distribution Danger";
      smartMoneyBias = "Operator Offloading";
      adSignal = "Distribution";
    } else if (isInstitutionalAccumulation) {
      phase = "STEALTH_ACCUMULATION";
      phaseLabel = "Stealth Accumulation";
      smartMoneyBias = "Institutional Cornering";
      adSignal = "Accumulation";
    } else if (isActiveMarkup) {
      phase = "ACTIVE_MARKUP";
      phaseLabel = "Active Markup";
      smartMoneyBias = "Institutional Cornering";
      adSignal = "Accumulation";
    } else if (isRetailAbsorption) {
      phase = "RETAIL_ABSORPTION";
      phaseLabel = "Retail Absorption";
      smartMoneyBias = "Retail Absorption";
      adSignal = "Accumulation";
    } else {
      phase = "NEUTRAL_RETAIL";
      phaseLabel = "Normal Retail Flow";
      smartMoneyBias = "Neutral";
      adSignal = "Neutral";
    }
  }

  // Smart Money Score (0 to 100) - Equal k=3 comparisons (Item 5)
  let netAbsorptionScore = 0;
  if (totalVolume > 0) {
    const netFlowPct = bcr3NetPct - scr3NetPct; // Equal k=3 net flow (UNTUNED)
    netAbsorptionScore = Math.max(-25, Math.min(25, Math.round(netFlowPct * 1.25))); // UNTUNED
  }
  const concentrationSpread = bcr3BuyPct - scr3SellPct; // Equal k=3 gross spread (UNTUNED)
  const concentrationScore = Math.max(-15, Math.min(15, Math.round(concentrationSpread * 0.5))); // UNTUNED
  let ticketSizeScore = 0;
  if (tradeSizeRatio >= 1.5) ticketSizeScore = 10; // UNTUNED
  else if (tradeSizeRatio <= 0.65) ticketSizeScore = -10; // UNTUNED
  else ticketSizeScore = Math.round((tradeSizeRatio - 1.0) * 15); // UNTUNED

  let smartMoneyScore = isUnderactive
    ? 50
    : Math.max(0, Math.min(100, Math.round(50 + netAbsorptionScore + concentrationScore + ticketSizeScore)));

  // Direction Consistency Enforcement (Item 4):
  // Score >= 60 is strictly Accumulation; Score <= 40 is strictly Distribution
  if (!isMatchedCrossTrade && !isThinSample && !isUnderactive && totalVolume > 0) {
    if (orderFlowVeto.isVetoed) {
      phase = priceChangePct >= 0 ? "BULL_TRAP" : "DISTRIBUTION_DANGER";
      phaseLabel = priceChangePct >= 0
        ? "Bull Trap (Retail Buying into Whale Dump)"
        : "Distribution Danger (Whale Offloading)";
      smartMoneyBias = "Operator Offloading";
      adSignal = "Distribution";
      smartMoneyScore = Math.min(25, smartMoneyScore);
    } else if (smartMoneyScore >= 60 && adSignal !== "Accumulation") {
      phase = "STEALTH_ACCUMULATION";
      phaseLabel = "Stealth Accumulation";
      smartMoneyBias = "Institutional Cornering";
      adSignal = "Accumulation";
    } else if (smartMoneyScore <= 40 && adSignal !== "Distribution") {
      phase = "DISTRIBUTION_DANGER";
      phaseLabel = "Distribution Danger";
      smartMoneyBias = "Operator Offloading";
      adSignal = "Distribution";
    }
  }

  const smartMoneyNetVolume = topAccumulators.reduce((sum, b) => sum + b.netQty, 0);
  const asymmetryRatio = Number((bcr3BuyPct / Math.max(1, scr3SellPct)).toFixed(2));
  const top3NetBuy = sortedBuyers.slice(0, 3).reduce((sum, b) => sum + Math.max(0, b.netQty), 0);
  const top3GrossBuy = sortedBuyers.slice(0, 3).reduce((sum, b) => sum + b.buyVol, 0);
  const netAbsorptionRatio = top3GrossBuy > 0 ? Number((top3NetBuy / top3GrossBuy).toFixed(2)) : 1.0;

  const corneredFloatRisk = evaluateCorneredFloatRisk({
    top3NetBuyQty: top3NetBuy,
    freeFloatShares: p.freeFloatShares ?? p.publicFloatShares ?? stockSummary?.freeFloatShares ?? stockSummary?.publicFloatShares ?? null,
    topBrokerFloatPct: p.topBrokerFloatPct ?? stockSummary?.topBrokerFloatPct ?? null,
    monthlyReturnPct: p.monthlyReturnPct ?? stockSummary?.monthlyReturnPct ?? stockSummary?.ret30dPct ?? stockSummary?.change1M ?? null,
  });
  const floorsheetCaveats = buildFloorsheetCaveats({
    oddLotTradesCount,
    excludeOddLot: Boolean(p.excludeOddLot),
  });

  const distinctTradeDates = new Set(
    rawTrades.map(t => t.tradeDate || t.trade_date || t.date).filter(Boolean)
  );
  const actualSessions = windowData.length > 0 ? windowData.length : (distinctTradeDates.size > 0 ? distinctTradeDates.size : 1);
  const isHistoryIncomplete = days > 1 && actualSessions < days;
  const historyWarning = isHistoryIncomplete ? `INCOMPLETE HISTORY: ${actualSessions} of ${days} sessions` : null;
  const scopeLabel = isHistoryIncomplete
    ? `INCOMPLETE HISTORY: ${actualSessions} of ${days} sessions`
    : (actualSessions === 1
        ? `Latest Trading Session — Intraday Microstructure`
        : `Cumulative ${actualSessions}-Day Window — Institutional Trend & Absorption`);

  return {
    symbol: normSym,
    scopeLabel,
    historyWarning,
    isHistoryIncomplete,
    actualSessions,
    requestedSessions: days,
    totalVolume,
    totalTurnover,
    totalBuyVolume: totalVolume,
    totalSellVolume: totalVolume,
    crossVolume,
    crossTurnover,
    oddLotTradesCount,
    oddLotVolume,
    oddLotTurnover,
    totalNonCrossBuyVol,
    totalNonCrossSellVol,
    netVolume: smartMoneyNetVolume,
    smartMoneyNetVolume,
    marketVWAP,
    bigBrokerVWAP,
    latestClose,
    bcr3BuyPct,
    bcr5BuyPct,
    bcr3SellPct: scr3SellPct,
    scr3SellPct,
    bcr3NetPct,
    bcr5NetPct,
    scr3NetPct,
    grossBuyConcentrationPct: bcr3BuyPct,
    grossSellConcentrationPct: scr3SellPct,
    topBuyerBrokers: sortedBuyers.slice(0, 5),
    topGrossBuyers: sortedBuyers.slice(0, 5),
    topBuyers: sortedBuyers.slice(0, 5),
    topSellerBrokers: sortedSellers.slice(0, 5),
    topGrossSellers: sortedSellers.slice(0, 5),
    topSellers: sortedSellers.slice(0, 5),
    topAccumulators: topAccumulators.slice(0, 5),
    topNetAccumulators: topAccumulators.slice(0, 5),
    topDistributors: topDistributors.slice(0, 5),
    topNetDistributors: topDistributors.slice(0, 5),
    allBrokers,
    avgBuyTradeSize,
    avgSellTradeSize,
    tradeSizeRatio,
    asymmetryRatio,
    netAbsorptionRatio,
    phase,
    phaseLabel,
    smartMoneyBias,
    adSignal,
    smartMoneyScore,
    orderFlowVeto,
    isVetoed: Boolean(orderFlowVeto?.isVetoed),
    corneredFloatRisk,
    floorsheetCaveats,
    operatorOffloadWarning: typeof operatorOffloadWarning !== 'undefined' ? operatorOffloadWarning : null,
    isOperatorOffloading: typeof operatorOffloadWarning !== 'undefined' ? Boolean(operatorOffloadWarning?.isOffloading) : false,
    vetoReason: orderFlowVeto?.reason || null,
    isMatchedCrossTrade,
    isUnderactive,
    isInsufficientSample: Boolean(isUnderactive || isThinSample),
    sampleValidity: isMatchedCrossTrade ? 'CROSS_TRADE' : (isThinSample || isUnderactive ? 'INSUFFICIENT_SAMPLE' : 'VALID'),
    status: (isUnderactive || isThinSample) ? 'insufficient_sample' : 'complete',
    description: isMatchedCrossTrade
      ? `Neutral / Bilateral Block Transfer: Broker #${sortedBuyers[0]?.brokerId} matched both sides.`
      : (isThinSample
        ? `Insufficient trade sample (${rawTrades.length} trades, ${totalVolume} kitta). Thin volume prevents statistically valid broker concentration calculation.`
        : (isUnderactive
          ? `Insufficient activity (${totalTradesCount} trades, ${totalVolume} shares, Rs. ${Math.round(totalTurnover)} turnover, ${distinctBrokers} brokers).`
          : `${smartMoneyBias}: Top 3 buyers hold ${bcr3BuyPct}% concentration with ticket ratio ${tradeSizeRatio}x.`))
  };
}

/**
 * Canonical Top-N Net Accumulator Buy VWAP / Top-N Net Distributor Sell VWAP.
 * Shared single source of truth between BrokerSmartMoneyCard and Broker Footprint Ledger
 * so both cards always display the exact same Buy VWAP and Sell VWAP for the same session.
 */
export function computeTopBrokerSideVwap(rows = [], side = 'buy', limit = 5) {
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  const isBuy = side === 'buy';

  const normalized = rows
    .filter((b) => b && typeof b === 'object')
    .map((b) => {
      const buyVol = Math.max(0, Number(b.buyVolume ?? b.buyVol ?? b.buyQty ?? b.volume ?? 0) || 0);
      const sellVol = Math.max(0, Number(b.sellVolume ?? b.sellVol ?? b.sellQty ?? 0) || 0);
      const explicitNet = Number(b.netVolume ?? b.netQty ?? b.holdQty);
      const netVol = Number.isFinite(explicitNet) && explicitNet !== 0 ? explicitNet : (buyVol - sellVol);

      const rawBuyAmt = Number(b.buyTurnoverNpr ?? b.buyAmt ?? b.buyAmount ?? 0) || 0;
      const rawSellAmt = Number(b.sellTurnoverNpr ?? b.sellAmt ?? b.sellAmount ?? 0) || 0;
      const buyPx = Number(b.buyVwap ?? b.avgBuyPrice ?? b.avgBuyRate ?? b.avgPrice ?? 0) || 0;
      const sellPx = Number(b.sellVwap ?? b.avgSellPrice ?? b.avgSellRate ?? b.avgPrice ?? 0) || 0;

      const buyAmt = rawBuyAmt > 0 ? rawBuyAmt : (buyVol > 0 && buyPx > 0 ? buyVol * buyPx : 0);
      const sellAmt = rawSellAmt > 0 ? rawSellAmt : (sellVol > 0 && sellPx > 0 ? sellVol * sellPx : 0);
      return { buyVol, sellVol, netVol, buyAmt, sellAmt, buyPx, sellPx };
    })
    .filter((b) => (isBuy ? b.netVol > 0 : b.netVol < 0))
    .sort((a, b) => (isBuy ? b.netVol - a.netVol : a.netVol - b.netVol))
    .slice(0, limit);

  if (normalized.length === 0) return 0;

  let amtSum = 0;
  let volSum = 0;
  for (const b of normalized) {
    const vol = isBuy ? b.buyVol : b.sellVol;
    const amt = isBuy ? b.buyAmt : b.sellAmt;
    if (amt > 0 && vol > 0) {
      amtSum += amt;
      volSum += vol;
    } else {
      const px = isBuy ? b.buyPx : b.sellPx;
      const wt = Math.abs(b.netVol) || vol;
      if (px > 0 && wt > 0) {
        amtSum += px * wt;
        volSum += wt;
      }
    }
  }
  return volSum > 0 ? Number((amtSum / volSum).toFixed(2)) : 0;
}

/**
 * Strict boolean guard for Wash Trading / Churn warning banner (BUG-BF1).
 * Prevents truthy non-empty strings like 'LOW' or 'NONE' from triggering false warnings.
 */
export function isWashTradingAlertActive(washTradingRisk) {
  if (washTradingRisk === true) return true;
  if (typeof washTradingRisk === 'string') {
    const norm = washTradingRisk.trim().toUpperCase();
    return norm === 'MODERATE_CHURN' || norm === 'HIGH' || norm === 'CRITICAL' || norm === 'CHURN_CROSS_TRADING' || norm === 'TRUE';
  }
  return false;
}

/**
 * Resolves authentic session count from cumulative broker ledger objects (BUG-BF2).
 * Prioritizes coverage.sessionCount / coverage.tradingDays before legacy sessionsCount.
 */
export function resolveCumulativeSessionCount(cum) {
  if (!cum || typeof cum !== 'object') return 0;
  const count = Number(
    cum.coverage?.sessionCount ??
    cum.coverage?.tradingDays ??
    cum.sessionsCount ??
    cum.totalSessions ??
    0
  );
  return Number.isFinite(count) && count > 0 ? Math.round(count) : 0;
}

/**
 * Computes distinct Net Accumulators' Buy VWAP vs Net Distributors' Sell VWAP (BUG-BF3)
 * alongside overall Market VWAP so execution pricing is never a mathematical tautology.
 */
export function computeBrokerSideVwaps(rows = []) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { marketVwap: 0, netAccumulatorsVwap: 0, netDistributorsVwap: 0, top5BuyVwap: 0, top5SellVwap: 0 };
  }
  let allBuyAmt = 0;
  let allBuyQty = 0;
  let accBuyAmt = 0;
  let accBuyQty = 0;
  let distSellAmt = 0;
  let distSellQty = 0;

  for (const b of rows) {
    if (!b || b.isHistoricalHolderOnly) continue;
    const buyQty = Math.max(0, Number(b.buyQty ?? b.buyVol ?? b.buyVolume ?? 0) || 0);
    const sellQty = Math.max(0, Number(b.sellQty ?? b.sellVol ?? b.sellVolume ?? 0) || 0);
    const buyPx = Number(b.avgBuy ?? b.avgBuyRate ?? b.avgBuyPrice ?? 0) || 0;
    const sellPx = Number(b.avgSell ?? b.avgSellRate ?? b.avgSellPrice ?? 0) || 0;
    const buyAmt = Number(b.buyAmt ?? b.buyAmount ?? b.buyTurnoverNpr ?? 0) || (buyQty * buyPx);
    const sellAmt = Number(b.sellAmt ?? b.sellAmount ?? b.sellTurnoverNpr ?? 0) || (sellQty * sellPx);
    const netQty = Number(b.signedHoldQty ?? b.netQty ?? (buyQty - sellQty)) || 0;

    if (buyQty > 0 && buyAmt > 0) {
      allBuyQty += buyQty;
      allBuyAmt += buyAmt;
    }
    if (netQty > 0 && buyQty > 0 && buyAmt > 0) {
      accBuyQty += buyQty;
      accBuyAmt += buyAmt;
    } else if (netQty < 0 && sellQty > 0 && sellAmt > 0) {
      distSellQty += sellQty;
      distSellAmt += sellAmt;
    }
  }

  const marketVwap = allBuyQty > 0 ? Number((allBuyAmt / allBuyQty).toFixed(2)) : 0;
  const top5BuyVwap = computeTopBrokerSideVwap(rows, 'buy', 5);
  const top5SellVwap = computeTopBrokerSideVwap(rows, 'sell', 5);
  const netAccumulatorsVwap = accBuyQty > 0 ? Number((accBuyAmt / accBuyQty).toFixed(2)) : (top5BuyVwap || marketVwap);
  const netDistributorsVwap = distSellQty > 0 ? Number((distSellAmt / distSellQty).toFixed(2)) : (top5SellVwap || marketVwap);

  return {
    marketVwap,
    netAccumulatorsVwap,
    netDistributorsVwap,
    top5BuyVwap,
    top5SellVwap
  };
}

/**
 * Canonical Daily Institutional Net Flow (BUG-BF7):
 * Top-5 Net Accumulators + Top-5 Net Distributors (exact parity with localLedgerManager).
 */
export function computeCanonicalDailyInstNetFlow(dayBrokers = []) {
  if (!Array.isArray(dayBrokers) || dayBrokers.length === 0) return 0;
  const normalized = dayBrokers
    .filter((b) => b && typeof b === 'object')
    .map((b) => {
      const buyQty = Math.max(0, Number(b.buyQty ?? b.buyVol ?? b.buyVolume ?? 0) || 0);
      const sellQty = Math.max(0, Number(b.sellQty ?? b.sellVol ?? b.sellVolume ?? 0) || 0);
      const explicitNet = b.signedHoldQty ?? b.netQty ?? b.netVol;
      const netQty = explicitNet !== undefined && explicitNet !== null && !Number.isNaN(Number(explicitNet))
        ? Number(explicitNet)
        : (buyQty - sellQty);
      return netQty;
    });

  const top5BuyNet = normalized
    .filter((n) => n > 0)
    .sort((a, b) => b - a)
    .slice(0, 5)
    .reduce((s, n) => s + n, 0);

  const top5SellNet = normalized
    .filter((n) => n < 0)
    .sort((a, b) => a - b)
    .slice(0, 5)
    .reduce((s, n) => s + n, 0);

  return Math.round(top5BuyNet + top5SellNet);
}

/**
 * Balanced Zero-Sum Floorsheet rows & conservation totals (BUG-BF4).
 * Never chops off top sellers via blind .slice(0, 30): when collapsed (> 30 active brokers),
 * shows Top-15 Net Buyers + Top-15 Net Sellers while computing exact conservation totals across ALL active brokers.
 */
export function buildZeroSumRows(brokerRecords = [], showAll = false) {
  const active = (Array.isArray(brokerRecords) ? brokerRecords : [])
    .filter((b) => b && !b.isHistoricalHolderOnly && (Number(b.buyQty || 0) > 0 || Number(b.sellQty || 0) > 0));

  const totals = {
    brokerCount: active.length,
    buyQty: 0,
    sellQty: 0,
    buyAmt: 0,
    sellAmt: 0,
    matchedQty: 0,
    matchedAmt: 0,
    netQty: 0,
    netAmt: 0,
  };

  for (const b of active) {
    const bq = Number(b.buyQty || 0);
    const sq = Number(b.sellQty || 0);
    const ba = Number(b.buyAmt || 0);
    const sa = Number(b.sellAmt || 0);
    const mq = Number(b.matchedQty || 0);
    const ma = Number(b.matchedAmt || (mq * (Number(b.avgBuy) || 0)) || 0);
    totals.buyQty += bq;
    totals.sellQty += sq;
    totals.buyAmt += ba;
    totals.sellAmt += sa;
    totals.matchedQty += mq;
    totals.matchedAmt += ma;
    totals.netQty += (bq - sq);
    totals.netAmt += (ba - sa);
  }

  totals.netQty = Math.round(totals.netQty);
  totals.netAmt = Number(totals.netAmt.toFixed(2));

  const sorted = [...active].sort((a, b) => {
    const na = Number(a.signedHoldQty ?? (Number(a.buyQty || 0) - Number(a.sellQty || 0)));
    const nb = Number(b.signedHoldQty ?? (Number(b.buyQty || 0) - Number(b.sellQty || 0)));
    return nb - na;
  });

  if (showAll || sorted.length <= 30) {
    return { rows: sorted, hiddenCount: 0, totals };
  }

  const topBuyers = sorted.slice(0, 15);
  const topSellers = sorted.slice(-15);
  const seen = new Set();
  const balanced = [];
  for (const row of [...topBuyers, ...topSellers]) {
    const key = String(row.id ?? row.brokerId ?? row.broker ?? '');
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    balanced.push(row);
  }
  return {
    rows: balanced,
    hiddenCount: Math.max(0, sorted.length - balanced.length),
    totals
  };
}
