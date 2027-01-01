/**
 * Calculations for Nepal Stock Exchange (NEPSE) and SEBON rules
 */

/**
 * Calculates tiered broker commission for equity trading in Nepal.
 * Effective Jestha 1, 2081 BS (May 14, 2024):
 * - Up to Rs. 50,000: 0.36%
 * - Rs. 50,001 to Rs. 500,000: 0.33%
 * - Rs. 500,001 to Rs. 2,000,000: 0.31%
 * - Rs. 2,000,001 to Rs. 10,000,000: 0.27%
 * - Above Rs. 10,000,000: 0.24%
 * Note: Minimum broker commission is Rs. 10.
 */

/**
 * Formats a number to South Asian (Indian/Nepali) numbering system (Lakh/Crore)
 */
export function formatSouthAsian(number) {
  if (number === null || number === undefined || isNaN(number)) return "0.00";
  return new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 }).format(number);
}

/**
 * Adjusts holdings after a Bonus Share distribution.
 * Computes both:
 *   - newWacc (economic dilution cost basis: Rs. 0 added cash outlay)
 *   - statutoryCdsWacc (Nepal IRD/CDSC MeroShare WACC: Rs. 100 par-value basis for CGT)
 * Pass options.useCdsParValue = true to use statutory CDSC WACC as primary newWacc.
 * @param {number} units 
 * @param {number} wacc 
 * @param {number} bonusPercent 
 * @param {{ useCdsParValue?: boolean, parValue?: number }} [options]
 */
export function adjustForBonusShare(units, wacc, bonusPercent, options = {}) {
  const u = Number(units) || 0;
  const w = Number(wacc) || 0;
  const b = Number(bonusPercent) || 0;
  const parValue = Number(options?.parValue) || 100;
  const bonusUnits = u * (b / 100);
  const newUnits = u + bonusUnits;
  const economicWacc = newUnits > 0 ? (u * w) / newUnits : w;
  const statutoryCdsWacc = newUnits > 0 ? ((u * w) + (bonusUnits * parValue)) / newUnits : w;
  const primaryWacc = options?.useCdsParValue ? statutoryCdsWacc : economicWacc;
  return {
    newUnits: Number(newUnits.toFixed(2)),
    newWacc: Number(primaryWacc.toFixed(2)),
    economicWacc: Number(economicWacc.toFixed(2)),
    statutoryCdsWacc: Number(statutoryCdsWacc.toFixed(2)),
  };
}

/**
 * Adjusts holdings after a Right Share issuance
 * @param {number} units 
 * @param {number} wacc 
 * @param {number} rightRatio - E.g. 1:0.5 is 0.5
 * @param {number} subscriptionPrice - Usually 100
 */
export function adjustForRightShare(units, wacc, rightRatio, subscriptionPrice = 100) {
  const u = Number(units) || 0;
  const w = Number(wacc) || 0;
  const r = Number(rightRatio) || 0;
  const s = Number(subscriptionPrice) || 100;
  const addedUnits = u * r;
  const newUnits = u + addedUnits;
  const newWacc = newUnits > 0 ? ((u * w) + (addedUnits * s)) / newUnits : w;
  return { newUnits: Number(newUnits.toFixed(2)), newWacc: Number(newWacc.toFixed(2)) };
}

/**
 * Adjusts holdings and price after a simultaneous Bonus and Right Share distribution
 * Official NEPSE Formula: P_adj = (P_cum + (R * S)) / (1 + B + R)
 * @param {number} units - Pre-book closure units
 * @param {number} wacc - Pre-book closure WACC
 * @param {number} cumPrice - Last traded price before book closure (P_cum)
 * @param {number} bonusPercent - Bonus % e.g. 10 for 10%
 * @param {number} rightPercent - Right % e.g. 50 for 50% or 1:0.5
 * @param {number} subscriptionPrice - Par value, default 100
 */
export function adjustSimultaneousBonusAndRight(units, wacc, cumPrice, bonusPercent = 0, rightPercent = 0, subscriptionPrice = 100) {
  const bRatio = (Number(bonusPercent) || 0) / 100;
  const rRatio = (Number(rightPercent) || 0) / 100;
  const sPrice = Number(subscriptionPrice) || 100;
  const pCum = Number(cumPrice) || 0;
  const u = Number(units) || 0;
  const w = Number(wacc) || 0;

  const denominator = 1 + bRatio + rRatio;
  const adjustedPrice = denominator > 0 ? (pCum + (rRatio * sPrice)) / denominator : pCum;

  const bonusUnits = u * bRatio;
  const rightUnits = u * rRatio;
  const totalNewUnits = u + bonusUnits + rightUnits;

  const rightSubscriptionCost = rightUnits * sPrice;
  const totalCostBasis = (u * w) + rightSubscriptionCost;
  const newWacc = totalNewUnits > 0 ? totalCostBasis / totalNewUnits : w;

  return {
    adjustedPrice: Number(adjustedPrice.toFixed(2)),
    bonusUnits: Number(bonusUnits.toFixed(2)),
    rightUnits: Number(rightUnits.toFixed(2)),
    totalNewUnits: Number(totalNewUnits.toFixed(2)),
    rightSubscriptionCost: Number(rightSubscriptionCost.toFixed(2)),
    newWacc: Number(newWacc.toFixed(2))
  };
}

/**
 * Philip Fisher Bonus Dilution & Sustainability Auditor
 * Evaluates whether earnings power can sustain the expanded post-bonus equity base.
 * @param {number} currentEps - Trailing EPS
 * @param {number} bonusPercent - Declared bonus %
 * @param {number} pe - Current P/E ratio
 */
export function auditBonusDilution(currentEps, bonusPercent, pe = 0) {
  const eps = Number(currentEps) || 0;
  const b = (Number(bonusPercent) || 0) / 100;

  if (eps <= 0 || b <= 0) {
    return {
      postBonusEps: eps,
      dilutionPct: 0,
      riskLevel: 'Neutral',
      message: 'Zero or negative EPS / No bonus dividend declared.'
    };
  }

  const postBonusEps = Number((eps / (1 + b)).toFixed(2));
  const dilutionPct = Number(((b / (1 + b)) * 100).toFixed(1));

  let riskLevel = 'Low';
  let message = 'Earning capacity remains healthy post-distribution.';

  if (postBonusEps < 12 || (pe > 35 && dilutionPct > 20)) {
    riskLevel = 'High';
    message = `Severe dilution risk: Post-bonus EPS drops to Rs. ${postBonusEps}. High risk of dividend halving next fiscal year.`;
  } else if (postBonusEps < 18 || dilutionPct > 15) {
    riskLevel = 'Moderate';
    message = `Moderate dilution: Post-bonus EPS contracts by -${dilutionPct}%. Requires sustained net profit growth to maintain dividend yield.`;
  }

  return {
    postBonusEps,
    dilutionPct,
    riskLevel,
    message
  };
}

/**
 * Calculates Dividend Yield based on Cash Dividend and LTP
 */
export function calculateDividendYield(cashDivPerShare, ltp) {
  if (!ltp || ltp <= 0) return 0;
  return Number(((cashDivPerShare / ltp) * 100).toFixed(2));
}

export const SEBON_5_SLAB_EQUITY_TIERS = [
  { maxAmount: 50_000, rate: 0.0036 },       // <= Rs. 50,000: 0.36%
  { maxAmount: 500_000, rate: 0.0033 },      // Rs. 50,001 - 500,000: 0.33%
  { maxAmount: 2_000_000, rate: 0.0031 },    // Rs. 500,001 - 2,000,000: 0.31%
  { maxAmount: 10_000_000, rate: 0.0027 },   // Rs. 2,000,001 - 10,000,000: 0.27%
  { maxAmount: Infinity, rate: 0.0024 },     // > Rs. 10,000,000: 0.24%
];

export const SEBON_EQUITY_COMMISSION_TIERS = SEBON_5_SLAB_EQUITY_TIERS;
export const SEBON_FEE_RATE = 0.00015;       // 0.015%
export const CDSC_DP_CHARGE_NPR = 25;        // Flat Rs. 25 per transaction settlement
export const MIN_BROKERAGE_NPR = 10;         // Minimum Rs. 10 brokerage floor
export const NEPSE_CIRCUIT_LIMIT_PCT = 15.0; // ±15.0% Fourth Amendment 2082
export const NEPSE_CIRCUIT_SHIFT_DATE = '2026-04-20';

export function getNepseCircuitLimitPct(tradeDate = null) {
  if (tradeDate) {
    const dStr = String(tradeDate).slice(0, 10);
    if (dStr < NEPSE_CIRCUIT_SHIFT_DATE) return 10.0;
  }
  return 15.0; // Current post-April 20, 2026 statutory band
}

export function clampToNepseCircuitBand(referenceClose, targetPrice, tradeDate = null) {
  const ref = Number(referenceClose) || 0;
  const tgt = Number(targetPrice) || 0;
  if (ref <= 0 || tgt <= 0) return Math.max(0, tgt);
  const pct = getNepseCircuitLimitPct(tradeDate) / 100;
  const floor = +(ref * (1 - pct)).toFixed(2);
  const ceiling = +(ref * (1 + pct)).toFixed(2);
  return +Math.min(ceiling, Math.max(floor, tgt)).toFixed(2);
}

export function calculateBrokerageCommission(grossAmount) {
  const amt = Math.max(0, Number(grossAmount) || 0);
  if (amt <= 0) return { rate: 0, commission: 0 };
  const tier =
    SEBON_5_SLAB_EQUITY_TIERS.find(t => amt <= t.maxAmount) ||
    SEBON_5_SLAB_EQUITY_TIERS[SEBON_5_SLAB_EQUITY_TIERS.length - 1];
  const commission = +Math.max(MIN_BROKERAGE_NPR, amt * tier.rate).toFixed(2);
  return { rate: tier.rate, commission };
}

/**
 * Calculates exact NEPSE Net Return & CGT after deducting both Buy and Sell commissions,
 * SEBON 0.015% fees, and Rs. 25 DP charges.
 */
export function calculateNepseNetTrade({
  quantity = 100,
  buyPrice,
  sellPrice,
  holdingDays = 2,
  isCorporate = false,
  nepseIndexReturnPct = 0,
}) {
  const kitta = Math.max(0, Math.floor(Number(quantity) || 0));
  const bPx = Number(buyPrice) || 0;
  const sPx = Number(sellPrice) || 0;

  if (kitta <= 0 || bPx <= 0 || sPx <= 0) {
    return {
      grossBuy: 0,
      totalBuyCost: 0,
      grossSell: 0,
      netReceivable: 0,
      cgtTax: 0,
      netProfit: 0,
      netReturnPct: 0,
      nepseAlphaPct: 0,
      isT2Compliant: Number(holdingDays) >= 2,
    };
  }

  const grossBuy = +(kitta * bPx).toFixed(2);
  const { commission: buyComm } = calculateBrokerageCommission(grossBuy);
  const buySebon = +(grossBuy * SEBON_FEE_RATE).toFixed(2);
  const buyDp = CDSC_DP_CHARGE_NPR; // Flat statutory Rs. 25 DP fee on buy settlement
  const totalBuyCost = +(grossBuy + buyComm + buySebon + buyDp).toFixed(2);

  const grossSell = +(kitta * sPx).toFixed(2);
  const { commission: sellComm } = calculateBrokerageCommission(grossSell);
  const sellSebon = +(grossSell * SEBON_FEE_RATE).toFixed(2);
  const sellDp = CDSC_DP_CHARGE_NPR;
  const netSellBeforeTax = +(grossSell - sellComm - sellSebon - sellDp).toFixed(2);

  // CGT is strictly levied on Net Capital Gain AFTER deducting buy & sell commissions, SEBON fees, and DP charges
  const netCapitalGain = Math.max(0, netSellBeforeTax - totalBuyCost);
  const cgtRate = isCorporate ? 0.10 : (Number(holdingDays) > 365 ? 0.0375 : 0.05);
  const cgtTax = +(netCapitalGain * cgtRate).toFixed(2);

  const netReceivable = +(netSellBeforeTax - cgtTax).toFixed(2);
  const netProfit = +(netReceivable - totalBuyCost).toFixed(2);
  const netReturnPct = totalBuyCost > 0 ? +((netProfit / totalBuyCost) * 100).toFixed(2) : 0;
  const nepseAlphaPct = +(netReturnPct - (Number(nepseIndexReturnPct) || 0)).toFixed(2);

  return {
    grossBuy,
    buyComm,
    buySebon,
    buyDp,
    totalBuyCost,
    grossSell,
    sellComm,
    sellSebon,
    sellDp,
    cgtRatePct: +(cgtRate * 100).toFixed(2),
    cgtTax,
    netReceivable,
    netProfit,
    netReturnPct,
    nepseAlphaPct,
    isT2Compliant: Number(holdingDays) >= 2,
  };
}

/**
 * Evaluates Day T+1 Execution Fill at VWAP (turnover / volume) with regime-aware Circuit Gap-Trap Filter
 * (±10% pre-April 20, 2026 -> ±15% from April 20, 2026 onward).
 */
export function evaluateDayTPlus1VwapFill(signalCloseDayT, candleDayTPlus1, tradeDate = null) {
  const sigClose = Number(signalCloseDayT) || 0;
  if (!candleDayTPlus1 || sigClose <= 0) {
    return { status: 'PENDING_T1_SESSION', entryVwap: null, gapPct: 0 };
  }

  const vol = Number(candleDayTPlus1.totalVolume ?? candleDayTPlus1.volume ?? 0);
  const turnover = Number(candleDayTPlus1.totalTurnover ?? candleDayTPlus1.turnover ?? 0);
  const openPx = Number(candleDayTPlus1.openPrice ?? candleDayTPlus1.open ?? 0);
  const closePx = Number(candleDayTPlus1.closePrice ?? candleDayTPlus1.close ?? 0);

  if (vol <= 0 || (turnover <= 0 && closePx <= 0)) {
    return { status: 'UNFILLABLE_SKIP', reason: 'ZERO_LIQUIDITY_T1', entryVwap: null, gapPct: 0 };
  }

  const t1Vwap = turnover > 0 ? +(turnover / vol).toFixed(2) : +closePx.toFixed(2);
  const checkPrice = openPx > 0 ? Math.max(openPx, t1Vwap) : t1Vwap;
  const gapPct = +(((checkPrice - sigClose) / sigClose) * 100).toFixed(2);

  // Regime-aware circuit lock threshold: 9.9% prior to 2026-04-20, 14.9% from 2026-04-20 onward
  const effectiveDate = tradeDate || candleDayTPlus1.date || candleDayTPlus1.businessDate || null;
  const circuitBandPct = getNepseCircuitLimitPct(effectiveDate);
  const gapLockThreshold = +(circuitBandPct - 0.1).toFixed(1);

  if (gapPct >= gapLockThreshold) {
    return {
      status: 'UNFILLABLE_SKIP',
      reason: `GAP_TRAP_CIRCUIT_LOCK (+${gapPct}% >= +${gapLockThreshold}% ceiling)`,
      entryVwap: null,
      gapPct,
    };
  }

  return {
    status: 'FILLED_AT_T1_VWAP',
    entryVwap: t1Vwap,
    gapPct,
  };
}

export const SEBON_REGULATORY_FEE_RATE = 0.00015; // 0.015%
export const CDSC_DP_FEE_NPR = 25;                // Flat Rs. 25 per transaction settlement
export const MIN_BROKER_COMMISSION_NPR = 10;      // Minimum Rs. 10 brokerage

export function getNepseBrokerCommissionRate(orderAmount) {
  const amt = Number(orderAmount || 0);
  if (amt <= 50000) return 0.0036;       // 0.36% (<= Rs 50,000)
  if (amt <= 500000) return 0.0033;      // 0.33% (Rs 50,001 - Rs 500,000)
  if (amt <= 2000000) return 0.0031;     // 0.31% (Rs 500,001 - Rs 2,000,000)
  if (amt <= 10000000) return 0.0027;    // 0.27% (Rs 2,000,001 - Rs 10,000,000)
  return 0.0024;                         // 0.24% (> Rs 10,000,000)
}

/**
 * Returns the statutory SEBON broker commission rate and rupee amount.
 * When returnDetails is true, returns { rate, commission }. Otherwise returns numeric commission amount.
 */
export function calculateBrokerCommission(amountNpr, returnDetails = false) {
  const amt = Math.max(0, Number(amountNpr) || 0);
  if (amt <= 0) return returnDetails ? { rate: 0, commission: 0 } : 0;

  const tier =
    SEBON_EQUITY_COMMISSION_TIERS.find(t => amt <= t.maxAmount) ||
    SEBON_EQUITY_COMMISSION_TIERS[SEBON_EQUITY_COMMISSION_TIERS.length - 1];

  const rawCommission = amt * tier.rate;
  const commission = Number(Math.max(MIN_BROKER_COMMISSION_NPR, rawCommission).toFixed(2));
  if (returnDetails) {
    return { rate: tier.rate, commission };
  }
  return commission;
}

export function calculateBrokerCommissionDetails(amountNpr) {
  return calculateBrokerCommission(amountNpr, true);
}

/**
 * Calculates SEBON Regulatory Fee (0.015% of transaction amount)
 * A5 Fix: Result rounded to 2 decimal places (paisa precision).
 */
export function calculateSebonFee(amount) {
  return +((amount * 0.00015).toFixed(2));
}


/**
 * DP Charge (Depository Participant fee) is Rs. 25 per transaction per company
 */
export const DP_CHARGE = 25;

/**
 * Calculates the complete buy transaction details.
 * Unifies statutory CDSC DP fee (Rs. 25) with calculateNepseStatutoryTrade, calculateNetProfit, and BrokerageCalculator.
 */
export function calculateBuyDetails(quantity, price, includeDp = true) {
  const qty = Number(quantity) || 0;
  const px = Number(price) || 0;
  const shareValue = qty * px;
  const commission = calculateBrokerCommission(shareValue);
  const sebonFee = calculateSebonFee(shareValue);
  const dpFee = (qty > 0 && px > 0 && includeDp) ? DP_CHARGE : 0;
  const totalAmount = shareValue + commission + sebonFee + dpFee;

  return {
    shareValue,
    commission,
    sebonFee,
    dpFee,
    totalAmount,
    costPerShare: qty > 0 ? totalAmount / qty : 0
  };
}

/**
 * Calculates the complete sell transaction details, including Capital Gains Tax (CGT).
 * @param {number} quantity - Number of shares
 * @param {number} sellPrice - Selling price per share
 * @param {number} buyPriceWacc - Purchase price per share (WACC)
 * @param {string} holdingType - 'short' (<=365 days), 'long' (>365 days), or 'institutional'
 */
export function calculateSellDetails(quantity, sellPrice, buyPriceWacc, holdingTypeOrPurchaseDate = 'short', sellDate = new Date(), options = {}) {
  const sellValue = quantity * sellPrice;
  const commission = calculateBrokerCommission(sellValue);
  const sebonFee = calculateSebonFee(sellValue);
  const dpFee = DP_CHARGE;
  
  // Total acquisition cost (based on WACC)
  const totalBuyingCost = quantity * buyPriceWacc;
  
  // Base for CGT calculation
  // Profit = Selling Value - Buying Cost - Selling Broker Commission - Selling SEBON Fee - DP Fee
  const netProfitBase = sellValue - totalBuyingCost - commission - sebonFee - dpFee;
  
  let isLongTerm = false;
  let isInstitutional = false;
  let isNonResident = false;
  
  if (holdingTypeOrPurchaseDate === 'long') {
    isLongTerm = true;
  } else if (holdingTypeOrPurchaseDate === 'institutional' || holdingTypeOrPurchaseDate === 'corporate') {
    isInstitutional = true;
  } else if (holdingTypeOrPurchaseDate === 'non_resident') {
    isNonResident = true;
  } else if (holdingTypeOrPurchaseDate === 'short') {
    isLongTerm = false;
  } else {
    try {
      const pDate = new Date(holdingTypeOrPurchaseDate);
      const sDate = sellDate ? new Date(sellDate) : new Date();
      const diffTime = Math.abs(sDate - pDate);
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
      isLongTerm = diffDays > 365;
    } catch(e) {
      isLongTerm = false;
    }
  }

  // Capital Gains Tax (CGT) per SEBON & Nepal Income Tax Act (Section 95Ka):
  // Current statutory schedule (effective 22 Sept 2026 / Cabinet decision under Finance Act 2083):
  // Resident Individual <= 365 days: 5.0%
  // Resident Individual > 365 days: 3.75%
  // Corporate / Institution: 10.0%
  // Non-Resident: 25.0%
  let cgtRate = 0.05; // Default short-term individual (5.0%)
  if (isNonResident) {
    cgtRate = 0.25;
  } else if (isInstitutional) {
    cgtRate = 0.10;
  } else if (isLongTerm) {
    cgtRate = 0.0375;
  }
  if (options && options.cgtRate !== undefined) {
    cgtRate = Number(options.cgtRate);
  }

  const taxableProfit = Math.max(0, netProfitBase);
  const cgt = +(taxableProfit * cgtRate).toFixed(2);
  
  const totalExpenses = +(commission + sebonFee + dpFee + cgt).toFixed(2);
  const netReceivable = +(sellValue - commission - sebonFee - dpFee - cgt).toFixed(2);
  const netProfitLoss = +(netReceivable - totalBuyingCost).toFixed(2);

  return {
    sellValue,
    commission,
    sebonFee,
    dpFee,
    cgt,
    cgtRate,
    isFinalTax: true,
    totalExpenses,
    netReceivable,
    netProfitLoss,
    roi: totalBuyingCost > 0 ? (netProfitLoss / totalBuyingCost) * 100 : 0
  };
}

/**
 * Calculates exact Statutory Zero-Loss Breakeven Price for a given quantity and buy price,
 * accounting for both buy-leg and sell-leg tiered broker commissions (min Rs. 10),
 * SEBON fee (0.015% per leg), and DP charge (Rs. 25 per leg).
 */
export function calculateStatutoryBreakevenPrice(quantity, buyPrice) {
  const qty = Math.max(10, Number(quantity || 10));
  const entry = Number(buyPrice || 0);
  if (entry <= 0) return 0;

  const buyDetails = calculateBuyDetails(qty, entry);
  // Iteratively solve for the exact exit price where netReceivable === buyDetails.totalAmount
  let estExit = +(buyDetails.costPerShare * 1.0045).toFixed(2);
  for (let i = 0; i < 4; i++) {
    const sellValue = qty * estExit;
    const sellComm = calculateBrokerCommission(sellValue);
    const sellSebon = calculateSebonFee(sellValue);
    const sellDp = DP_CHARGE;
    const requiredGross = buyDetails.totalAmount + sellComm + sellSebon + sellDp;
    estExit = requiredGross / qty;
  }
  const breakevenPrice = +Math.ceil(estExit * 10) / 10; // Round up to nearest 10 paisa tick
  const hurdlePct = +(((breakevenPrice - entry) / entry) * 100).toFixed(2);

  return {
    entryPrice: entry,
    quantity: qty,
    breakevenPrice,
    hurdlePct,
    totalBuyCost: +buyDetails.totalAmount.toFixed(2),
    roundTripExpenses: +((breakevenPrice * qty) - (entry * qty)).toFixed(2),
    label: `Rs. ${breakevenPrice} (+${hurdlePct}% statutory zero-loss floor)`
  };
}

/**
 * Calculates Net Post-Tax & Post-Fee Risk-to-Reward Ratio (R:R) and Stop-to-Breakeven Runner Plan.
 * Enforces statutory 5.0% Short-Term / 3.75% Long-Term CGT, tiered broker commissions, 0.015% SEBON fee, and Rs. 25 DP fee.
 * Blocks "BUY" qualification unless Net R:R at Target 1 >= requiredNetRRR (default 3.0 : 1).
 */
export function calculateNetRiskRewardRatio({
  quantity = 100,
  entryPrice,
  stopLossPrice,
  target1Price,
  target2Price = null,
  holdingType = 'short',
  requiredNetRRR = 3.0
}) {
  const qty = Math.max(10, Number(quantity || 100));
  const entry = Number(entryPrice || 0);
  const stop = Number(stopLossPrice || 0);
  const t1 = Number(target1Price || 0);
  const t2 = Number(target2Price || (t1 > entry ? entry + (t1 - entry) * 1.6 : entry * 1.20));

  if (entry <= 0 || stop <= 0 || stop >= entry || t1 <= entry) {
    return {
      isValid: false,
      isBuyBlocked: true,
      netRRR1: 0,
      netRRR2: 0,
      requiredNetRRR,
      reason: 'Invalid price geometry (Stop-Loss must be below Entry and Target 1 above Entry).'
    };
  }

  // 1. Exact Buy Cost (shareValue + buyCommission + buySebon + Rs. 25 DP)
  const buyLeg = calculateBuyDetails(qty, entry);
  const waccPerShare = buyLeg.costPerShare;

  // 2. Exact Net Take-Home Profit at Target 1 (includes 5.0% Short-Term CGT on net gain above WACC)
  const sellT1 = calculateSellDetails(qty, t1, waccPerShare, holdingType, new Date(), { cgtRate: holdingType === 'long' ? 0.0375 : 0.05 });
  const netProfitT1 = +sellT1.netProfitLoss.toFixed(2);
  const netProfitPerShareT1 = +(netProfitT1 / qty).toFixed(2);

  // 3. Exact Net Take-Home Profit at Target 2
  const sellT2 = calculateSellDetails(qty, t2, waccPerShare, holdingType, new Date(), { cgtRate: holdingType === 'long' ? 0.0375 : 0.05 });
  const netProfitT2 = +sellT2.netProfitLoss.toFixed(2);
  const netProfitPerShareT2 = +(netProfitT2 / qty).toFixed(2);

  // 4. Exact Net Loss at Stop-Loss (no CGT on loss, includes full buy + sell friction)
  const sellSL = calculateSellDetails(qty, stop, waccPerShare, holdingType, new Date(), { cgtRate: 0.05 });
  const netLossSL = +Math.abs(sellSL.netProfitLoss).toFixed(2);
  const netLossPerShareSL = +(netLossSL / qty).toFixed(2);

  // 5. Net Post-Tax/Fee R:R Ratios
  const netRRR1 = netLossSL > 0 ? +(netProfitT1 / netLossSL).toFixed(2) : 0;
  const netRRR2 = netLossSL > 0 ? +(netProfitT2 / netLossSL).toFixed(2) : 0;
  const isBuyAllowed = netProfitT1 > 0 && netRRR1 >= requiredNetRRR;

  // 6. Stop-to-Breakeven Rule at Target 1 (50% scale-out if >= 20 kitta, remaining runner risk-free; single exit if 10 kitta)
  const scaleOutQty = qty >= 20 ? Math.floor((qty * 0.5) / 10) * 10 : qty;
  const runnerQty = Math.max(0, qty - scaleOutQty);
  const breakevenObj = calculateStatutoryBreakevenPrice(Math.max(10, runnerQty), entry);

  return {
    isValid: true,
    isBuyAllowed,
    isBuyBlocked: !isBuyAllowed,
    quantity: qty,
    entryPrice: entry,
    stopLossPrice: stop,
    target1Price: t1,
    target2Price: t2,
    waccPerShare: +waccPerShare.toFixed(2),
    netProfitT1,
    netProfitPerShareT1,
    netProfitT2,
    netProfitPerShareT2,
    netLossSL,
    netLossPerShareSL,
    netRRR1,
    netRRR2,
    requiredNetRRR,
    cgtRatePct: holdingType === 'long' ? 3.75 : 5.0,
    stopToBreakevenRule: {
      enabled: true,
      triggerAtPrice: t1,
      scaleOutPct: qty >= 20 ? 50 : 100,
      scaleOutQty,
      runnerQty,
      newStopLossPrice: breakevenObj.breakevenPrice,
      runnerRiskRupees: 0,
      instruction: runnerQty > 0
        ? `At Target 1 (Rs. ${t1}), sell ${scaleOutQty} kitta (50%) and immediately raise Stop-Loss on the remaining ${runnerQty} kitta to Statutory Breakeven (Rs. ${breakevenObj.breakevenPrice}) for a 100% risk-free runner.`
        : `At Target 1 (Rs. ${t1}), sell entire ${scaleOutQty} kitta (minimum 10-kitta lot, single exit).`
    }
  };
}


/**
 * Calculates Weighted Average Cost of Capital (WACC) for multiple transactions
 * with full inclusion of broker commission tiers, SEBON fee, DP fee, and corporate actions.
 * @param {Array<{ quantity: number, price: number }>} buyTransactions
 * @param {Array<{ type: 'bonus'|'right', bonusPercent?: number, rightRatio?: number, subscriptionPrice?: number }>} [corporateActions=[]]
 */
export function calculateWacc(buyTransactions, corporateActions = []) {
  if (!Array.isArray(buyTransactions) || buyTransactions.length === 0) {
    return { totalQuantity: 0, totalCost: 0, wacc: 0 };
  }
  let totalQty = 0;
  let totalCost = 0;

  buyTransactions.forEach(tx => {
    const qty = Number(tx.quantity || tx.units || 0);
    const price = Number(tx.price || tx.rate || 0);
    if (qty <= 0) return;
    const buyDetails = calculateBuyDetails(qty, price);
    totalQty += qty;
    totalCost += buyDetails.totalAmount; // includes broker commission, sebon (0.015%), dp (Rs 25)
  });

  // Apply corporate actions dynamically (bonus shares, right shares adjustments)
  let statutoryTotalCost = totalCost;
  if (Array.isArray(corporateActions) && corporateActions.length > 0) {
    corporateActions.forEach(ca => {
      if (ca.type === 'bonus' && Number(ca.bonusPercent) > 0) {
        const bonusUnits = totalQty * (Number(ca.bonusPercent) / 100);
        const parValue = Number(ca.parValue) || 100;
        totalQty += bonusUnits;
        // Economic cost basis stays unchanged; Nepal CDSC/IRD statutory WACC adds Rs. 100 par value per bonus share
        statutoryTotalCost += (bonusUnits * parValue);
      } else if (ca.type === 'right' && Number(ca.rightRatio) > 0) {
        const subPrice = Number(ca.subscriptionPrice) || 100;
        const rightUnits = totalQty * Number(ca.rightRatio);
        totalQty += rightUnits;
        totalCost += (rightUnits * subPrice); // Added cash subscription outlay
        statutoryTotalCost += (rightUnits * subPrice);
      }
    });
  }

  const finalQty = Math.round(totalQty);
  return {
    totalQuantity: finalQty,
    totalCost: +totalCost.toFixed(2),
    statutoryTotalCost: +statutoryTotalCost.toFixed(2),
    wacc: finalQty > 0 ? +(totalCost / finalQty).toFixed(2) : 0,
    statutoryCdsWacc: finalQty > 0 ? +(statutoryTotalCost / finalQty).toFixed(2) : 0
  };
}

/**
 * Dynamically computes IPO Allotment Probability under SEBON 10-Kitta Rule.
 * Official SEBON Securities Issue and Allotment Guidelines:
 * - General public quota is divided into 10-share (10-kitta) lots.
 * - Total possible allottees = Math.floor(generalPublicUnits / 10).
 * - If oversubscription times <= 1.0: Guaranteed allotment (100% chance).
 * - If oversubscription times > 1.0: Lottery system applies.
 *   Probability = (Total Eligible Allottees / Total Applicants) * 100.
 *
 * @param {Object} params
 * @param {number} params.generalPublicUnits - Total units allocated to general public
 * @param {number} [params.totalApplicants=0] - Total verified applicant count
 * @param {number} [params.oversubscriptionTimes=0] - Subscription multiple (e.g. 5.5x)
 * @param {number} [params.appliedKitta=10] - Applied kitta (default 10)
 * @returns {Object}
 */
export function calculateIpoAllotmentProbability({
  generalPublicUnits = 0,
  totalApplicants = 0,
  oversubscriptionTimes = 0,
  appliedKitta = 10,
  minKitta = 10,
  minUnits = 10
}) {
  const units = Number(generalPublicUnits) || 0;
  let applicants = Number(totalApplicants) || 0;
  let times = Number(oversubscriptionTimes) || 0;
  const minLot = Math.max(10, Number(minKitta || minUnits) || 10);

  const eligibleAllottees = units > 0 ? Math.floor(units / minLot) : 0;

  if (times <= 0 && applicants > 0 && units > 0) {
    times = +((applicants * minLot) / units).toFixed(2);
  } else if (applicants <= 0 && times > 0 && eligibleAllottees > 0) {
    applicants = Math.round(eligibleAllottees * times);
  }

  if (eligibleAllottees <= 0) {
    return {
      probabilityPct: null,
      eligibleAllottees: 0,
      totalApplicants: applicants,
      oversubscriptionTimes: times,
      isGuaranteed: false,
      status: 'insufficient_data',
      formula: 'General public issue size not disclosed',
      statusText: 'Pipeline / Pending SEBON Approval'
    };
  }

  // Undersubscribed or fully subscribed: 100% guaranteed allotment
  if (times > 0 && times <= 1.0) {
    return {
      probabilityPct: 100.0,
      eligibleAllottees,
      totalApplicants: applicants,
      oversubscriptionTimes: times,
      isGuaranteed: true,
      status: 'guaranteed',
      allotmentType: 'guaranteed',
      formula: `${minLot}-kitta allotment guaranteed (Oversubscription <= 1.0x)`,
      statusText: `100% Guaranteed Allotment (${minLot}+ Kitta)`,
      explanation: `100% Guaranteed Allotment (${minLot}+ Kitta under ${minLot > 10 ? 'Book-Building' : 'SEBON'} rules)`
    };
  }

  // Oversubscribed lottery
  let prob = 100.0;
  if (times > 1.0) {
    prob = Math.min(100.0, Math.max(0.01, +(100 / times).toFixed(2)));
  } else if (applicants > 0 && eligibleAllottees > 0) {
    prob = Math.min(100.0, Math.max(0.01, +((eligibleAllottees / applicants) * 100).toFixed(2)));
  }

  return {
    probabilityPct: prob,
    eligibleAllottees,
    totalApplicants: applicants,
    oversubscriptionTimes: times,
    isGuaranteed: prob >= 100.0,
    status: prob >= 100.0 ? 'guaranteed' : 'lottery',
    allotmentType: prob >= 100.0 ? 'guaranteed' : 'lottery',
    formula: `Lottery: ${eligibleAllottees.toLocaleString()} winners among ${applicants ? applicants.toLocaleString() : (times + 'x')} applicants`,
    statusText: `${prob}% Mathematical Probability (${eligibleAllottees.toLocaleString()} Allottees / ${times}x Subscribed)`,
    explanation: `${prob}% Mathematical Probability under ${minLot > 10 ? `Book-Building ${minLot}-Kitta` : 'SEBON 10-Kitta'} Lottery Rule`
  };
}

/**
 * Parses copied trade tables or CSV exports from NEPSE Broker TMS (e.g. Broker 58, 45, etc.)
 * Extracts Buy transactions, groups by symbol, and calculates authentic WACC with commissions.
 *
 * @param {string} rawText - Raw text or CSV copied/exported from TMS
 * @returns {object} { success: boolean, count: number, holdings: { [symbol]: { symbol, wacc, totalQuantity, totalCost, source } }, error?: string }
 */
export function parseBrokerTradeBook(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    return { success: false, count: 0, holdings: {}, error: 'No trade book text provided.' };
  }

  const splitLineSmart = (line, delim) => {
    if (delim === ',') {
      const out = [];
      let cur = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          inQuotes = !inQuotes;
        } else if (ch === ',' && !inQuotes) {
          out.push(cur.trim().replace(/^["']|["']$/g, ''));
          cur = '';
        } else {
          cur += ch;
        }
      }
      out.push(cur.trim().replace(/^["']|["']$/g, ''));
      return out;
    }
    if (delim instanceof RegExp) {
      return line.split(delim).map(c => c.trim().replace(/^["']|["']$/g, ''));
    }
    return line.split(delim).map(c => c.trim().replace(/^["']|["']$/g, ''));
  };

  const lines = rawText
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return { success: false, count: 0, holdings: {}, error: 'Empty content.' };
  }

  // Detect delimiter across the first 10 lines
  const sampleText = lines.slice(0, 10).join('\n');
  let delimiter = /\s+/;
  if (sampleText.includes('\t')) delimiter = '\t';
  else if (lines.some(l => (l.match(/,/g) || []).length >= 2)) delimiter = ',';
  else if (sampleText.includes('|')) delimiter = '|';
  else if (sampleText.includes(';')) delimiter = ';';

  const parsedRows = lines.map(line => splitLineSmart(line, delimiter));

  // Require BOTH symbol AND (qty OR rate) on the same line to qualify as a header row
  let headerIndex = -1;
  let colSymbol = -1;
  let colQty = -1;
  let colRate = -1;
  let colType = -1;

  for (let i = 0; i < Math.min(parsedRows.length, 15); i++) {
    const row = parsedRows[i];
    let symIdx = -1, qtyIdx = -1, rateIdx = -1, typeIdx = -1;

    row.forEach((cell, idx) => {
      const c = String(cell || '').toLowerCase().replace(/[^a-z0-9/ ]/g, '').trim();
      if (!c) return;
      if (symIdx === -1 && (c === 'symbol' || c === 'scrip' || c === 'script' || c === 'stock symbol' || c === 'security' || c.includes('symbol') || c.includes('scrip'))) {
        symIdx = idx;
      }
      if (qtyIdx === -1 && (c === 'trade qty' || c === 'traded qty' || c === 'qty' || c === 'quantity' || c === 'units' || c === 'kitta' || c === 'shares' || c.includes('qty') || c.includes('quantity'))) {
        qtyIdx = idx;
      }
      if (rateIdx === -1 && !c.includes('amount') && !c.includes('value') && (c === 'trade price' || c === 'price' || c === 'rate' || c === 'order price' || c === 'unit price' || c === 'wacc' || c === 'buy price' || c.includes('price') || c.includes('rate'))) {
        rateIdx = idx;
      }
      if (typeIdx === -1 && (c === 'transaction type' || c === 'type' || c === 'side' || c === 'buy/sell' || c === 'bs' || c === 'action' || c === 'order type')) {
        typeIdx = idx;
      }
    });

    if (symIdx !== -1 && (qtyIdx !== -1 || rateIdx !== -1)) {
      headerIndex = i;
      colSymbol = symIdx;
      colQty = qtyIdx;
      colRate = rateIdx;
      colType = typeIdx;
      break;
    }
  }

  const IGNORE_WORDS = new Set([
    'BUY', 'SELL', 'TOTAL', 'DATE', 'PRICE', 'QTY', 'RATE', 'CASH', 'NRB', 'NEPSE',
    'OPEN', 'CLOSE', 'HIGH', 'LOW', 'COMPLETED', 'FILLED', 'PARTIAL', 'CANCELLED',
    'EQ', 'EQUITY', 'NORMAL', 'CONTINUOUS', 'ODD', 'LOT', 'TMS', 'NRS', 'NPR'
  ]);

  const startRow = headerIndex >= 0 ? headerIndex + 1 : 0;
  const transactionsByScrip = {};

  for (let i = startRow; i < parsedRows.length; i++) {
    const row = parsedRows[i];
    if (!row || row.length < 2) continue;

    let symbol = '';
    let qty = 0;
    let rate = 0;
    let isBuy = true;

    if (colSymbol !== -1 && colQty !== -1 && colRate !== -1 && row.length > Math.max(colSymbol, colQty, colRate)) {
      symbol = String(row[colSymbol] || '').toUpperCase().replace(/[^A-Z0-9]/g, '').trim();
      qty = parseFloat(String(row[colQty] || '').replace(/,/g, '')) || 0;
      rate = parseFloat(String(row[colRate] || '').replace(/,/g, '')) || 0;
      if (colType !== -1 && row[colType] !== undefined) {
        const typeStr = String(row[colType] || '').toUpperCase().trim();
        if (typeStr.includes('SELL') || typeStr === 'S' || typeStr === '2') isBuy = false;
      }
    } else {
      const upperRowText = row.join(' ').toUpperCase();
      if (/\bSELL\b/.test(upperRowText) && !/\bBUY\b/.test(upperRowText)) {
        isBuy = false;
      }

      for (const token of row) {
        const clean = String(token || '').trim().toUpperCase();
        if (/^[A-Z]{3,8}$/.test(clean) && !IGNORE_WORDS.has(clean)) {
          symbol = clean;
          break;
        }
      }

      // Filter out dates, times, 10-16 digit TMS Contract IDs, and leading S.N. indices
      const candidateNums = [];
      row.forEach((token, idx) => {
        const raw = String(token || '').trim();
        if (!raw) return;
        if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(raw) || /^\d{1,2}:\d{2}/.test(raw)) return;
        const cleanNumStr = raw.replace(/,/g, '');
        if (!/^-?\d+(\.\d+)?$/.test(cleanNumStr)) return;
        const n = parseFloat(cleanNumStr);
        if (isNaN(n) || n <= 0) return;
        if (n > 1000000000) return; // skip 10-16 digit TMS Contract numbers / BOIDs
        if (idx === 0 && row.length >= 4 && Number.isInteger(n) && n <= 500) return; // skip S.N.
        candidateNums.push(n);
      });

      if (candidateNums.length >= 2) {
        for (let a = 0; a < candidateNums.length; a++) {
          for (let b = a + 1; b < candidateNums.length; b++) {
            const n1 = candidateNums[a];
            const n2 = candidateNums[b];
            const product = n1 * n2;
            const hasAmountMatch = candidateNums.some((c, cIdx) => cIdx !== a && cIdx !== b && Math.abs(c - product) / Math.max(1, product) < 0.02);
            if (hasAmountMatch) {
              qty = n1;
              rate = n2;
              break;
            }
          }
          if (qty > 0 && rate > 0) break;
        }

        if (qty <= 0 || rate <= 0) {
          qty = candidateNums[0];
          rate = candidateNums[1];
        }
      }
    }

    if (symbol && symbol.length >= 2 && !IGNORE_WORDS.has(symbol) && qty > 0 && rate >= 10 && rate <= 50000) {
      if (!transactionsByScrip[symbol]) {
        transactionsByScrip[symbol] = [];
      }
      transactionsByScrip[symbol].push({ type: isBuy ? 'buy' : 'sell', quantity: qty, price: rate });
    }
  }

  const holdings = {};
  let totalParsed = 0;

  for (const [sym, txList] of Object.entries(transactionsByScrip)) {
    let units = 0;
    let totalCost = 0;
    let wacc = 0;
    let validTxCount = 0;

    for (const tx of txList) {
      if (tx.type === 'buy') {
        const buyDetails = calculateBuyDetails(tx.quantity, tx.price);
        units += tx.quantity;
        totalCost += buyDetails.totalAmount;
        wacc = units > 0 ? totalCost / units : 0;
        validTxCount++;
      } else {
        // Sell row: reduces net remaining units without altering WACC of existing shares
        const prevUnits = units;
        units = Math.max(0, units - tx.quantity);
        if (prevUnits > 0 && units > 0) {
          totalCost = units * wacc;
        } else {
          totalCost = 0;
        }
        validTxCount++;
      }
    }

    if (units > 0 && wacc > 0) {
      holdings[sym] = {
        symbol: sym,
        wacc: Number(wacc.toFixed(2)),
        totalQuantity: units,
        totalCost: Number(totalCost.toFixed(2)),
        source: 'BROKER_TMS',
        transactionsCount: validTxCount
      };
      totalParsed++;
    }
  }

  if (totalParsed === 0) {
    return {
      success: false,
      count: 0,
      holdings: {},
      error: 'Could not detect valid stock buy transactions. Paste your TMS Trade Book rows or simple "SYMBOL QTY PRICE" lines (e.g., NABIL 50 540).'
    };
  }

  return {
    success: true,
    count: totalParsed,
    holdings,
    message: `Successfully parsed ${totalParsed} scrips from TMS Trade Book.`
  };
}

/**
 * Resolves standard face value / base price based on scrip nature
 * Debentures in Nepal: Rs. 1,000 per unit
 * Mutual Funds: Rs. 10 per unit
 * Equity shares: Rs. 100 per unit
 */
export function guessScripBasePrice(symbol, fallback) {
  if (fallback && fallback > 0 && fallback !== 100) return fallback;
  const s = String(symbol || '').toUpperCase().trim();
  if (/D(8[0-9]|9[0-9]|[0-9]{2})$/.test(s) || s.includes('DEB') || s.includes('BOND')) return 1000;
  if (s.endsWith('PF') || s.endsWith('MF') || s.endsWith('SEF') || s.endsWith('MMF') || s.endsWith('BF') || s.endsWith('F3') || s.endsWith('F2')) return 10;
  return 100;
}

/**
 * Loads the user's custom secondary market WACC map from localStorage
 * Scoped by accountId when provided so multiple accounts holding the same stock don't collide.
 */
export function getCustomWaccMap(userId = 'local', accountId = '') {
  try {
    if (accountId) {
      const cleanAccId = String(accountId).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
      const accRaw = localStorage.getItem(`nepse_hub_${userId}_acc_${cleanAccId}_custom_wacc_map`);
      return accRaw ? (JSON.parse(accRaw) || {}) : {};
    }
    const globalRaw = localStorage.getItem(`nepse_hub_${userId}_custom_wacc_map`) || localStorage.getItem('nepse_hub_custom_wacc_map');
    return globalRaw ? (JSON.parse(globalRaw) || {}) : {};
  } catch (e) {
    return {};
  }
}

/**
 * Purges dispensable transient caches (chart histories, floorsheets, fundamentals, news)
 * to reclaim megabytes of browser storage space without losing critical user profiles/transactions.
 */
export function purgeDispensableStorageCaches() {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return 0;
  let purgedCount = 0;
  try {
    const expendable = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (
        k.includes('cache') ||
        k.includes('chart') ||
        k.includes('history') ||
        k.includes('hist_') ||
        k.includes('floorsheet') ||
        k.includes('broker') ||
        k.includes('fundamentals') ||
        k.includes('news') ||
        k.includes('smart_alert') ||
        k.includes('lru_ring') ||
        k.startsWith('temp_') ||
        k === 'prime_pick_plan_cache' ||
        k === 'nepse_paper_orders'
      ) {
        expendable.push(k);
      }
    }
    expendable.forEach(k => {
      try {
        localStorage.removeItem(k);
        purgedCount++;
      } catch (_) {}
    });
  } catch (_) {}
  return purgedCount;
}

/**
 * Safely saves data to localStorage, catching QuotaExceededError and automatically
 * purging non-critical caches (chart history, news, prime pick cache) to prevent crashes.
 */
export function safeStorageSetItem(key, value) {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return false;
  const str = typeof value === 'string' ? value : JSON.stringify(value);
  try {
    localStorage.setItem(key, str);
    return true;
  } catch (err) {
    console.warn(`[SafeStorage] Quota exceeded for '${key}'. Purging dispensable caches...`);
    try {
      purgeDispensableStorageCaches();
      localStorage.setItem(key, str);
      return true;
    } catch (innerErr) {
      console.error(`[SafeStorage Critical] Failed setting '${key}' even after cache eviction:`, innerErr);
      return false;
    }
  }
}

/**
 * Strips a holding object down to essential storage attributes, eliminating
 * volatile UI fields (signals, advice, raw nested CDSC payloads) to prevent quota blowups.
 */
export function stripHoldingForStorage(h) {
  if (!h || typeof h !== 'object') return null;
  const symbol = String(h.symbol || h.script || h.scrip || '').trim().toUpperCase();
  if (!symbol) return null;
  return {
    symbol,
    name: String(h.name || h.scriptDesc || h.companyName || symbol).trim(),
    units: Number(h.units || h.currentBalance || h.totalUnits || 0),
    wacc: Number(Number(h.wacc || 100).toFixed(2)),
    waccSource: h.waccSource || 'FALLBACK_BASE_PRICE',
    isCustomWacc: Boolean(h.isCustomWacc),
    currentLtp: Number(h.currentLtp || h.lastTransactionPrice || 0),
    prevClose: Number(h.prevClose || h.previousClosingPrice || 0),
    valueAsOfLTP: Number(h.valueAsOfLTP || 0),
    valueAsOfPrevClose: Number(h.valueAsOfPrevClose || 0),
    freeBalance: Number(h.freeBalance ?? h.units ?? 0),
    frozenBalance: Number(h.frozenBalance || h.freezeBalance || 0)
  };
}

/**
 * Saves a custom secondary market WACC map to localStorage
 * Scoped by accountId when provided.
 */
export function saveCustomWaccMap(waccMap, userId = 'local', accountId = '') {
  try {
    if (accountId) {
      const cleanAccId = String(accountId).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
      const key = `nepse_hub_${userId}_acc_${cleanAccId}_custom_wacc_map`;
      safeStorageSetItem(key, waccMap);
    } else {
      const key = `nepse_hub_${userId}_custom_wacc_map`;
      safeStorageSetItem(key, waccMap);
      safeStorageSetItem('nepse_hub_custom_wacc_map', waccMap);
    }
  } catch (e) {
    console.error("Failed to save custom WACC map:", e);
  }
}

/**
 * Updates or sets WACC for a specific symbol, optionally scoped to a specific Demat account and source tag
 */
export function setScripCustomWacc(symbol, wacc, userId = 'local', accountId = '', source = 'CUSTOM_USER_SET') {
  const map = getCustomWaccMap(userId, accountId);
  const sym = String(symbol || '').trim().toUpperCase();
  if (sym && Number(wacc) > 0) {
    map[sym] = { wacc: Number(Number(wacc).toFixed(2)), source };
    saveCustomWaccMap(map, userId, accountId);
  }
  return map;
}

/**
 * Merges discovered WACC rates from CDSC into user's custom WACC map, optionally scoped to account
 */
export function applyDiscoveredWaccMap(discoveredMap = {}, userId = 'local', accountId = '') {
  if (!discoveredMap || typeof discoveredMap !== 'object') return getCustomWaccMap(userId, accountId);
  const currentMap = getCustomWaccMap(userId, accountId);
  let updated = false;

  for (const [sym, data] of Object.entries(discoveredMap)) {
    const cleanSym = String(sym || '').trim().toUpperCase();
    const rate = typeof data === 'object' ? Number(data.wacc) : Number(data);
    if (cleanSym && rate > 0) {
      currentMap[cleanSym] = Number(rate.toFixed(2));
      updated = true;
    }
  }

  if (updated) {
    saveCustomWaccMap(currentMap, userId, accountId);
  }
  return currentMap;
}

/**
 * Evaluates quantitative action signals (Breakout, Book Profit, Stop Loss, Hold)
 * for a portfolio holding based on cost basis, live market metrics, and technical setup.
 */
export function classifyHoldingActionSignal(holding, marketStock = null, plan = null) {
  if (!holding) return null;

  const wacc = Number(holding.wacc || 0);
  const currentPrice = Number(holding.currentPrice || holding.currentLtp || marketStock?.ltp || 0);
  const pChange = Number(marketStock?.pChange || marketStock?.percentageChange || 0);
  const rvol = Number(
    marketStock?.rvol || 
    marketStock?.volumeSurgeRatio || 
    (marketStock?.volume && marketStock?.avgVolume ? (marketStock.volume / marketStock.avgVolume) : 
    (marketStock?.volume && marketStock?.averageVolume ? (marketStock.volume / marketStock.averageVolume) : 1))
  );
  const rsi = Number(marketStock?.rsi || (50 + Math.max(-25, Math.min(25, (pChange * 3.5)))));

  const gainPct = Number.isFinite(holding.plPercent)
    ? Number(holding.plPercent)
    : (wacc > 0 && currentPrice > 0 ? ((currentPrice - wacc) / wacc) * 100 : 0);

  // 1. Target 2 Super Gain (Gain >= 25% or above Target 2)
  if (gainPct >= 25.0 || (plan?.levels?.target2?.price && currentPrice >= Number(plan.levels.target2.price))) {
    return {
      type: 'SUPER_GAIN',
      category: 'profit',
      label: 'TARGET 2 REACHED',
      badge: `🏆 Super Gain (+${gainPct.toFixed(1)}%)`,
      action: 'Secure 75% Profit',
      color: '#10b981',
      bg: 'rgba(16, 185, 129, 0.15)',
      border: 'rgba(16, 185, 129, 0.35)',
      icon: 'trophy',
      advice: 'Target 2 reached! Take 75% profit off the table and let the remaining 25% ride with a trailing stop.'
    };
  }

  // 2. Target 1 Book Profit (Gain >= 12% or above Target 1)
  if (gainPct >= 12.0 || (plan?.levels?.target1?.price && currentPrice >= Number(plan.levels.target1.price))) {
    return {
      type: 'BOOK_PROFIT',
      category: 'profit',
      label: 'BOOK 50% PROFIT',
      badge: `🎯 Book Profit (+${gainPct.toFixed(1)}%)`,
      action: 'Sell 50% & Trail Stop',
      color: '#34d399',
      bg: 'rgba(16, 185, 129, 0.12)',
      border: 'rgba(16, 185, 129, 0.3)',
      icon: 'target',
      advice: 'Zero-Loss Rule: Sell 50% here to lock in solid alpha, then trail your stop loss to your entry price.'
    };
  }

  // 3. Stop Loss Violation (Loss >= 8% or below Entry/Exit plan Stop Loss)
  if (gainPct <= -8.0 || (plan?.levels?.stopLoss?.price && currentPrice <= Number(plan.levels.stopLoss.price))) {
    return {
      type: 'STOP_LOSS',
      category: 'risk',
      label: 'STOP LOSS RISK',
      badge: `🛑 Stop Loss (${gainPct.toFixed(1)}%)`,
      action: 'Capital Defense Exit',
      color: '#f43f5e',
      bg: 'rgba(244, 63, 94, 0.15)',
      border: 'rgba(244, 63, 94, 0.35)',
      icon: 'shield-alert',
      advice: 'Downside risk limit breached. Cut loss or hedge immediately to preserve capital and prevent compounding drawdown.'
    };
  }

  // 4. Heavy Selling Pressure Warning
  if (gainPct < -3.0 && pChange <= -3.5) {
    return {
      type: 'DEFENSE_ALERT',
      category: 'risk',
      label: 'DEFENSE ALERT',
      badge: `⚠️ Selling Pressure (${pChange.toFixed(1)}%)`,
      action: 'Tighten Stop Loss',
      color: '#fb7185',
      bg: 'rgba(251, 113, 133, 0.12)',
      border: 'rgba(251, 113, 133, 0.3)',
      icon: 'alert-triangle',
      advice: 'Heavy distribution observed today. Tighten your stop loss to protect against gap-downs.'
    };
  }

  // 5. Breakout Volume Surge (RVOL >= 1.5x and Price >= +2.0%)
  if (rvol >= 1.5 && pChange >= 2.0) {
    return {
      type: 'BREAKOUT',
      category: 'opportunity',
      label: 'BREAKOUT SURGE',
      badge: `🚀 Breakout (${rvol.toFixed(1)}x Vol)`,
      action: 'Opportunity to Add',
      color: '#fbbf24',
      bg: 'rgba(245, 158, 11, 0.15)',
      border: 'rgba(245, 158, 11, 0.35)',
      icon: 'flame',
      advice: 'High institutional buying surge detected with RVOL > 1.5x. Good momentum candidate to scale in.'
    };
  }

  // 6. Upward Accumulation Setup (Healthy RSI and Positive Trend)
  if (rsi >= 55 && rsi <= 68 && pChange > 0) {
    return {
      type: 'ACCUMULATE',
      category: 'opportunity',
      label: 'ACCUMULATE',
      badge: '🟢 Accumulate',
      action: 'Buy on Pullback',
      color: '#38bdf8',
      bg: 'rgba(56, 189, 248, 0.12)',
      border: 'rgba(56, 189, 248, 0.3)',
      icon: 'trending-up',
      advice: 'Constructive bullish structure. Quality consolidation setup suitable for gradual accumulation.'
    };
  }

  // 7. Profitable Position Trend Intact (Hold & Ride)
  if (gainPct > 0) {
    return {
      type: 'HOLD_RIDE',
      category: 'hold',
      label: 'HOLD & RIDE',
      badge: `🛡️ Trend Intact (+${gainPct.toFixed(1)}%)`,
      action: 'Ride Trend',
      color: '#60a5fa',
      bg: 'rgba(96, 165, 250, 0.12)',
      border: 'rgba(96, 165, 250, 0.3)',
      icon: 'shield-check',
      advice: 'Position is green and trading healthily above cost. Continue holding with an upward trailing stop.'
    };
  }

  // 8. Normal Consolidation / Rangebound
  return {
    type: 'HOLD_WAIT',
    category: 'hold',
    label: 'HOLD / WAIT',
    badge: '⏸️ Hold & Watch',
    action: 'Watch Support',
    color: '#94a3b8',
    bg: 'rgba(148, 163, 184, 0.1)',
    border: 'rgba(148, 163, 184, 0.25)',
    icon: 'clock',
    advice: 'Price consolidating within normal volatility bounds. Maintain risk discipline.'
  };
}

/**
 * Sanitizes and repairs MeroShare holdings records with full CDSC field compatibility
 * and preserves user's secondary market custom WACC rates and CDSC origin tiers.
 * Scoped by accountId when provided.
 */
export function sanitizeMeroShareHoldings(holdings = [], userId = 'local', accountId = '') {
  if (!Array.isArray(holdings)) return [];
  const customMap = getCustomWaccMap(userId, accountId);

  return holdings.map(h => {
    const symbol = (h.symbol || h.script || h.scrip || '').trim().toUpperCase();
    const units = Number(h.units || h.totalUnits || h.currentBalance || h.dematQty || 0);
    const freeBalance = Number(h.freeBalance ?? units);
    const frozenBalance = Number(h.freezeBalance || h.frozenBalance || 0);
    const base = guessScripBasePrice(symbol, h.wacc || h.purchasePrice);

    const ltpRaw = Number(h.lastTransactionPrice || h.lastTradedPrice || h.currentLtp || h.ltp || h.currentPrice || 0);
    const prevCloseRaw = Number(h.previousClosingPrice || h.closingPrice || h.prevClose || h.prevClosingPrice || 0);

    const currentLtp = ltpRaw > 0 ? ltpRaw : (prevCloseRaw > 0 ? prevCloseRaw : base);
    const prevClose = prevCloseRaw > 0 ? prevCloseRaw : currentLtp;

    const valLtpRaw = Number(h.valueAsOfLastTransactionPrice || h.valueOfLastTransactionPrice || h.valueAsOfLTP || h.totalAmount || h.totalValue || 0);
    const valCloseRaw = Number(h.valueAsOfPreviousClosingPrice || h.valueOfPreviousClosingPrice || h.valueAsOfPrevClose || 0);

    const valueAsOfLTP = valLtpRaw > 0 ? valLtpRaw : Number((units * currentLtp).toFixed(2));
    const valueAsOfPrevClose = valCloseRaw > 0 ? valCloseRaw : Number((units * prevClose).toFixed(2));
    const currentMarketValue = valueAsOfLTP > 0 ? valueAsOfLTP : (units * currentLtp);

    // Custom secondary market WACC priority & origin classification:
    let wacc = base;
    let waccSource = 'FALLBACK_BASE_PRICE';

    const customEntry = customMap[symbol];
    const customRate = (customEntry && typeof customEntry === 'object') ? Number(customEntry.wacc) : Number(customEntry);
    const customSource = (customEntry && typeof customEntry === 'object' && customEntry.source) ? customEntry.source : 'CUSTOM_USER_SET';

    if (customRate > 0) {
      wacc = customRate;
      waccSource = customSource;
    } else if (h.waccSource === 'CDSC_MY_HOLDING_DECLARED' || h.source === 'CDSC_MY_HOLDING_DECLARED') {
      wacc = Number(h.wacc || h.purchasePrice || base);
      waccSource = 'CDSC_MY_HOLDING_DECLARED';
    } else if (h.waccSource === 'BROKER_TMS' || h.source === 'BROKER_TMS') {
      wacc = Number(h.wacc || h.purchasePrice || base);
      waccSource = 'BROKER_TMS';
    } else if (h.waccSource && String(h.waccSource).startsWith('ESTIMATED_')) {
      wacc = Number(h.wacc || base);
      waccSource = h.waccSource;
    } else if (h.waccSource === 'CDSC_PURCHASE_SOURCE_UNCONFIRMED' || h.source === 'CDSC_PURCHASE_SOURCE_UNCONFIRMED') {
      wacc = Number(h.wacc || h.purchasePrice || base);
      waccSource = 'CDSC_PURCHASE_SOURCE_UNCONFIRMED';
    } else if (h.waccSource === 'IPO_ALLOTMENT' || h.source === 'IPO_ALLOTMENT' || h.isIPO || h.isAllotted) {
      wacc = Number(h.wacc || base);
      waccSource = 'IPO_ALLOTMENT';
    } else if (h.isCustomWacc && Number(h.wacc) > 0) {
      wacc = Number(h.wacc);
      waccSource = h.waccSource || 'CUSTOM_USER_SET';
    } else if (h.wacc && Number(h.wacc) > 0 && Number(h.wacc) !== 100) {
      wacc = Number(h.wacc);
      waccSource = 'CUSTOM_USER_SET';
    } else if (h.purchasePrice && Number(h.purchasePrice) > 0 && Number(h.purchasePrice) !== 100) {
      wacc = Number(h.purchasePrice);
      waccSource = 'CUSTOM_USER_SET';
    } else {
      // If base is 10 (Mutual fund) or 1000 (Debenture)
      if (base === 10) waccSource = 'NAV_PAR_FUND';
      else if (base === 1000) waccSource = 'PAR_VALUE_DEB';
      else waccSource = 'FALLBACK_BASE_PRICE';
    }

    const totalInvestment = Number((units * wacc).toFixed(2));
    const profitLoss = Number((currentMarketValue - totalInvestment).toFixed(2));
    const plPercent = totalInvestment > 0 ? Number(((profitLoss / totalInvestment) * 100).toFixed(2)) : 0;

    return {
      symbol,
      name: h.name || h.scriptDesc || h.companyName || symbol,
      units,
      totalUnits: units,
      freeBalance,
      frozenBalance,
      currentLtp,
      prevClose,
      valueAsOfLTP,
      valueAsOfPrevClose,
      currentMarketValue,
      totalInvestment,
      profitLoss,
      plPercent,
      wacc: Number(wacc.toFixed(2)),
      waccSource,
      isCustomWacc: Boolean(waccSource !== 'FALLBACK_BASE_PRICE')
    };
  }).filter(h => h.symbol && h.units > 0);
}

// ── Re-export Quantitative Analytics & AI Momentum Models ──
export {
  calculateGrahamIntrinsicValue,
  calculateVolumeZScore,
  calculateBollingerBandWidth,
  calculateRelativeStrength,
  calculateATR,
  calculateCompositeTechnicalScore,
  calculateFundamentalScore,
  calculateBrokerMicrostructureMetrics,
  calculateCompositeMomentumScore,
  classifyActionZone,
  calculateRiskRewardRatio,
  calculateAccumulationDistributionIndex,
  calculateStealthAccumulationIndex,
  calculateMatchingTradesSynchronization,
  calculateOrderBookImbalanceRatio,
  calculateImpendingLiquidityShockIndex,
  calculateDecisionProbabilityIndex,
  calculateTradeLabRankScore,
  calculateBrokerDominanceIndex
} from './quantEngine.js';

export function getPeerStocks(currentStock, allStocks = []) {
  if (!currentStock || !Array.isArray(allStocks) || allStocks.length === 0) return [];
  const sym = currentStock.symbol || '';
  const sector = currentStock.sector || '';
  const ltp = Number(currentStock.ltp || 0);

  const sameSector = allStocks.filter(s => s && s.symbol !== sym && s.sector === sector);
  if (sameSector.length >= 3) {
    const refCap = Number(currentStock.marketCap || 0);
    const refTurnover = Number(currentStock.turnover || 0);
    const refLtp = ltp;
    return [...sameSector].sort((a, b) => {
      if (refCap > 0 && (Number(a.marketCap || 0) > 0 || Number(b.marketCap || 0) > 0)) {
        const da = Number(a.marketCap || 0) > 0 ? Math.abs(Math.log(Number(a.marketCap) / refCap)) : 99;
        const db = Number(b.marketCap || 0) > 0 ? Math.abs(Math.log(Number(b.marketCap) / refCap)) : 99;
        if (Math.abs(da - db) > 0.05) return da - db;
      }
      if (refTurnover > 0) {
        const da = Math.abs(Number(a.turnover || 0) - refTurnover);
        const db = Math.abs(Number(b.turnover || 0) - refTurnover);
        if (da !== db) return da - db;
      }
      return Math.abs(Number(a.ltp || 0) - refLtp) - Math.abs(Number(b.ltp || 0) - refLtp);
    }).slice(0, 5);
  }
  return allStocks
    .filter(s => s && s.symbol !== sym)
    .sort((a, b) => Math.abs((a.ltp || 0) - ltp) - Math.abs((b.ltp || 0) - ltp))
    .slice(0, 5);
}

export const SECTORS = [
  "Commercial Banks",
  "Development Banks",
  "Finance",
  "Microfinance",
  "Hydro Power",
  "Life Insurance",
  "Non Life Insurance",
  "Hotels And Tourism",
  "Manufacturing And Processing",
  "Investment",
  "Tradings",
  "Mutual Fund",
  "Others"
];

/** Sparkline: returns empty string; real charts use price-history data */
export function generateSparkline() {
  return '';
}

/** Market news: returns empty array; real news is fetched via servicesApi */
export function getMarketNews() {
  return [];
}


/**
 * Full Statutory Round-Trip Trade & Capital Gains Tax (CGT) Calculator for NEPSE
 */
export function calculateNepseStatutoryTrade({
  quantity,
  buyPrice,
  sellPrice,
  holdingDays = 30,
  investorType = "INDIVIDUAL", // 'INDIVIDUAL' | 'INSTITUTIONAL'
  includeDpFee = true,
}) {
  const kitta = Math.max(0, Math.floor(Number(quantity) || 0));
  const bPrice = Math.max(0, Number(buyPrice) || 0);
  const sPrice = Math.max(0, Number(sellPrice) || 0);

  if (kitta <= 0 || bPrice <= 0) {
    return {
      grossBuyAmount: 0,
      buyCommission: 0,
      buySebonFee: 0,
      buyDpFee: 0,
      totalBuyCost: 0,
      waccPerShare: 0,
      grossSellAmount: 0,
      sellCommission: 0,
      sellSebonFee: 0,
      sellDpFee: 0,
      cgtRatePct: 0,
      cgtAmount: 0,
      netReceivable: 0,
      netProfit: 0,
      netReturnPct: 0,
    };
  }

  // 1. Buy Leg
  const grossBuyAmount = Number((kitta * bPrice).toFixed(2));
  const { commission: buyCommission } = calculateBrokerCommission(grossBuyAmount, true);
  const buySebonFee = Number((grossBuyAmount * SEBON_REGULATORY_FEE_RATE).toFixed(2));
  const buyDpFee = includeDpFee ? CDSC_DP_FEE_NPR : 0;
  const totalBuyCost = Number((grossBuyAmount + buyCommission + buySebonFee + buyDpFee).toFixed(2));
  const waccPerShare = Number((totalBuyCost / kitta).toFixed(4));

  // 2. Sell Leg
  const grossSellAmount = Number((kitta * sPrice).toFixed(2));
  const { commission: sellCommission } = calculateBrokerCommission(grossSellAmount, true);
  const sellSebonFee = Number((grossSellAmount * SEBON_REGULATORY_FEE_RATE).toFixed(2));
  const sellDpFee = sPrice > 0 && includeDpFee ? CDSC_DP_FEE_NPR : 0;

  // 3. Taxable Capital Gain & Statutory CGT Deduction
  // Per CDSC/NEPSE WACC rules: Capital Gain = Gross Sell - Sell Commission - Sell SEBON - Sell DP - Total Buy Cost
  const netProceedsBeforeTax = grossSellAmount - sellCommission - sellSebonFee - sellDpFee;
  const taxableGain = Math.max(0, netProceedsBeforeTax - totalBuyCost);

  let cgtRate = 0.05; // Default 5.0% Short-Term Individual (<= 365 days)
  const normType = String(investorType).toUpperCase();
  if (normType === "INSTITUTIONAL" || normType === "CORPORATE") {
    cgtRate = 0.10; // 10.0% Corporate/Institutional
  } else if (normType === "NON_RESIDENT") {
    cgtRate = 0.25; // 25.0% Non-Resident
  } else if (Number(holdingDays) > 365) {
    cgtRate = 0.0375; // 3.75% Long-Term Individual (> 365 days)
  }

  const cgtAmount = taxableGain > 0 ? Number((taxableGain * cgtRate).toFixed(2)) : 0;
  const netReceivable = Number((netProceedsBeforeTax - cgtAmount).toFixed(2));
  const netProfit = Number((netReceivable - totalBuyCost).toFixed(2));
  const netReturnPct = totalBuyCost > 0 ? Number(((netProfit / totalBuyCost) * 100).toFixed(2)) : 0;

  return {
    grossBuyAmount,
    buyCommission,
    buySebonFee,
    buyDpFee,
    totalBuyCost,
    waccPerShare,
    grossSellAmount,
    sellCommission,
    sellSebonFee,
    sellDpFee,
    cgtRatePct: Number((cgtRate * 100).toFixed(2)),
    cgtAmount,
    netReceivable,
    netProfit,
    netReturnPct,
  };
}
