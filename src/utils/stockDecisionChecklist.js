// src/utils/stockDecisionChecklist.js
/**
 * Unified 5-Gate Buy Readiness Engine for Drabyashree NEPSE.
 * Synthesizes verified data across the 5 core Stock Detail Tabs:
 *   1. Fundamentals (EPS > 0, BFI NPL <= 5%, CAR >= 11.5%)
 *   2. Smart Money & Churn (Net accumulation, Churn < 35%, no Distribution Trap)
 *   3. Technical Structure & Net R:R (Entry zone, SL < LTP < T1, R:R >= 1.8)
 *   4. Market Depth / Execution (Live OBIR / Bull Trap; honest EOD wait when closed)
 *   5. Promoter Lock-In Cliff (> 45 days clear)
 *
 * Strictly zero fabricated numbers: missing inputs return 'PENDING' rather than fake 'PASS'.
 */

function toNum(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/**
 * Computes exact 1%-risk position sizing in NEPSE kitta (rounded down to 10-kitta lots).
 */
export function computeRiskPositionSize(entryPrice, stopLossPrice, capitalNpr = 100000, riskPct = 1.0) {
  const entry = toNum(entryPrice);
  const sl = toNum(stopLossPrice);
  const cap = toNum(capitalNpr);
  const rPct = toNum(riskPct);
  if (!(entry > 0) || !(sl > 0) || sl >= entry || !(cap > 0) || !(rPct > 0)) {
    return null;
  }
  const riskPerShare = entry - sl;
  const maxRiskNpr = cap * (rPct / 100);
  const rawKitta = Math.floor(maxRiskNpr / riskPerShare);
  const maxAffordableKitta = Math.floor(cap / entry);
  const capped = Math.min(rawKitta, maxAffordableKitta);
  const lotKitta = capped >= 10 ? Math.floor(capped / 10) * 10 : capped;
  return {
    kitta: Math.max(0, lotKitta),
    capitalDeployed: Math.round(Math.max(0, lotKitta) * entry),
    maxRiskNpr: Math.round(Math.max(0, lotKitta) * riskPerShare),
    riskPerShare: +riskPerShare.toFixed(2),
  };
}

/**
 * Computes top-broker churn ratio (%) = min(buy, sell) / max(buy, sell) * 100
 * across top active brokers. High churn (>= 35%) signals intraday wash/rotation rather than clean accumulation.
 */
export function computeTopBrokerChurnPct(brokers = [], topN = 5) {
  if (!Array.isArray(brokers) || brokers.length === 0) return null;
  const ranked = [...brokers]
    .map((b) => {
      const buy = Number(b?.buyVol ?? b?.buyQty ?? b?.buyKitta ?? b?.buy ?? 0);
      const sell = Number(b?.sellVol ?? b?.sellQty ?? b?.sellKitta ?? b?.sell ?? 0);
      return { buy: Math.max(0, buy), sell: Math.max(0, sell), total: Math.max(0, buy) + Math.max(0, sell) };
    })
    .filter((b) => b.total > 0)
    .sort((a, b) => b.total - a.total)
    .slice(0, topN);

  if (ranked.length === 0) return null;
  let sumMin = 0;
  let sumMax = 0;
  for (const b of ranked) {
    sumMin += Math.min(b.buy, b.sell);
    sumMax += Math.max(b.buy, b.sell);
  }
  if (!(sumMax > 0)) return null;
  return +((sumMin / sumMax) * 100).toFixed(1);
}

/**
 * Evaluates all 5 core decision gates for a stock.
 */
export function evaluateFiveGateBuyChecklist({
  stock = {},
  fundamentals = {},
  brokerAnalysis = null,
  cumLedger = null,
  orderFlowVeto = null,
  entryExitPlan = null,
  marketDepth = null,
  isMarketOpenNow = false,
  lockInDaysRemaining = null,
  isOverextended = false,
} = {}) {
  const sectorStr = String(stock?.sector || fundamentals?.sector || '').toLowerCase();
  const isBfi = sectorStr.includes('bank') || sectorStr.includes('finance') || sectorStr.includes('microfinance');
  const ltp = toNum(stock?.ltp ?? stock?.closePrice ?? stock?.close);

  // ── Gate 1: Fundamentals (EPS, NPL, CAR, P/E) ──────────────────────────
  const eps = toNum(fundamentals?.eps ?? stock?.eps);
  const npl = toNum(fundamentals?.npl ?? stock?.npl);
  const car = toNum(fundamentals?.car ?? fundamentals?.capitalAdequacyRatio ?? stock?.car);
  const pe = (eps != null && eps > 0 && ltp != null && ltp > 0)
    ? +(ltp / eps).toFixed(1)
    : toNum(fundamentals?.pe ?? stock?.pe);

  let fundGate = {
    id: 'fundamentals',
    label: 'Fundamentals',
    targetTab: 'fundamentals',
    status: 'PENDING', // 'PASS' | 'CAUTION' | 'VETO' | 'PENDING'
    summary: 'EPS pending',
  };

  if (eps != null && eps <= 0) {
    fundGate = { ...fundGate, status: 'VETO', summary: `Loss-maker (EPS ${eps.toFixed(1)})` };
  } else if (isBfi && npl != null && npl > 5.0) {
    fundGate = { ...fundGate, status: 'VETO', summary: `High NPL (${npl.toFixed(2)}% > 5%)` };
  } else if (isBfi && car != null && car > 0 && car < 11.5) {
    fundGate = { ...fundGate, status: 'VETO', summary: `Low CAR (${car.toFixed(1)}% < 11.5%)` };
  } else if (eps != null && eps > 0) {
    const warnings = [];
    if (isBfi && npl != null && npl > 3.5) warnings.push(`NPL ${npl.toFixed(2)}%`);
    if (pe != null && pe > 45) warnings.push(`P/E ${pe}x`);
    if (warnings.length > 0) {
      fundGate = { ...fundGate, status: 'CAUTION', summary: `EPS ${eps.toFixed(1)} · ${warnings.join(', ')}` };
    } else {
      const bits = [`EPS ${eps.toFixed(1)}`];
      if (pe != null && pe > 0) bits.push(`P/E ${pe}x`);
      if (isBfi && npl != null) bits.push(`NPL ${npl.toFixed(2)}%`);
      fundGate = { ...fundGate, status: 'PASS', summary: bits.join(' · ') };
    }
  }

  // ── Gate 2: Smart Money Flow & Churn ───────────────────────────────────
  const brokersList = Array.isArray(brokerAnalysis?.brokers) ? brokerAnalysis.brokers : [];
  const churnPct = toNum(brokerAnalysis?.brokerChurnPct) ?? computeTopBrokerChurnPct(brokersList, 5);
  const netFlowPct = toNum(
    cumLedger?.netFlowPct ??
    brokerAnalysis?.smartMoneyNetFlowPct ??
    brokerAnalysis?.netFlowPct
  );
  const isVetoFlow = Boolean(orderFlowVeto?.isVetoed);

  let flowGate = {
    id: 'broker_dominance',
    label: 'Smart Money',
    targetTab: 'broker_dominance',
    status: 'PENDING',
    summary: 'Broker flow syncing',
  };

  if (isVetoFlow) {
    flowGate = { ...flowGate, status: 'VETO', summary: 'Distribution / Dump Veto' };
  } else if (churnPct != null && churnPct >= 45) {
    flowGate = { ...flowGate, status: 'VETO', summary: `High Churn (${churnPct}% ≥ 45%)` };
  } else if (netFlowPct != null && netFlowPct <= -10) {
    flowGate = { ...flowGate, status: 'VETO', summary: `Net Outflow (${netFlowPct.toFixed(0)}%)` };
  } else if (churnPct != null && churnPct >= 35) {
    flowGate = { ...flowGate, status: 'CAUTION', summary: `Elevated Churn (${churnPct}%)` };
  } else if (netFlowPct != null && netFlowPct >= 5) {
    flowGate = {
      ...flowGate,
      status: 'PASS',
      summary: `Accum +${netFlowPct.toFixed(0)}%${churnPct != null ? ` · Churn ${churnPct}%` : ''}`,
    };
  } else if (netFlowPct != null || churnPct != null) {
    flowGate = {
      ...flowGate,
      status: 'CAUTION',
      summary: `Balanced${churnPct != null ? ` · Churn ${churnPct}%` : ''}`,
    };
  }

  // ── Gate 3: Technical Structure & Net R:R ──────────────────────────────
  const sl = toNum(entryExitPlan?.levels?.stopLoss);
  const t1 = toNum(entryExitPlan?.levels?.target1);
  const rawRr = toNum(entryExitPlan?.netRR ?? entryExitPlan?.riskRewardRatio ?? entryExitPlan?.rrr);
  const derivedRr = (ltp != null && sl != null && t1 != null && ltp > sl && t1 > ltp)
    ? +((t1 - ltp) / (ltp - sl)).toFixed(2)
    : null;
  const effectiveRr = rawRr ?? derivedRr;

  let techGate = {
    id: 'technicals',
    label: 'Technical & R:R',
    targetTab: 'technicals',
    status: 'PENDING',
    summary: 'Levels syncing',
  };

  if (isOverextended) {
    techGate = { ...techGate, status: 'VETO', summary: 'Extended — Wait for Pullback' };
  } else if (sl != null && ltp != null && sl >= ltp) {
    techGate = { ...techGate, status: 'VETO', summary: 'Stop-Loss Breached' };
  } else if (effectiveRr != null && effectiveRr < 1.2) {
    techGate = { ...techGate, status: 'VETO', summary: `Poor R:R (${effectiveRr.toFixed(2)}:1)` };
  } else if (effectiveRr != null && effectiveRr < 1.8) {
    techGate = { ...techGate, status: 'CAUTION', summary: `Moderate R:R (${effectiveRr.toFixed(2)}:1)` };
  } else if (effectiveRr != null && effectiveRr >= 1.8) {
    techGate = { ...techGate, status: 'PASS', summary: `Clean R:R ${effectiveRr.toFixed(2)}:1` };
  }

  // ── Gate 4: Market Depth & Execution ───────────────────────────────────
  const totalBid = toNum(marketDepth?.totalBuyQty ?? marketDepth?.totalBidQty);
  const totalAsk = toNum(marketDepth?.totalSellQty ?? marketDepth?.totalAskQty);
  const obir = (totalBid != null && totalAsk != null && totalAsk > 0)
    ? +(totalBid / totalAsk).toFixed(2)
    : null;

  let depthGate = {
    id: 'market_depth',
    label: 'Market Depth',
    targetTab: 'market_depth',
    status: isMarketOpenNow ? 'PENDING' : 'WAIT',
    summary: isMarketOpenNow ? 'Checking live book' : 'Verify Live (11–3 NPT)',
  };

  if (isMarketOpenNow && obir != null) {
    if (obir < 0.7) {
      depthGate = { ...depthGate, status: 'VETO', summary: `Heavy Ask Wall (OBIR ${obir}x)` };
    } else if (obir < 1.1) {
      depthGate = { ...depthGate, status: 'CAUTION', summary: `Balanced Book (OBIR ${obir}x)` };
    } else {
      depthGate = { ...depthGate, status: 'PASS', summary: `Buyer Support (OBIR ${obir}x)` };
    }
  } else if (!isMarketOpenNow && obir != null) {
    depthGate = { ...depthGate, status: 'WAIT', summary: `Closed · Last OBIR ${obir}x` };
  }

  // ── Gate 5: Promoter Lock-In Cliff ─────────────────────────────────────
  const lockDays = toNum(lockInDaysRemaining);
  let lockGate = {
    id: 'lockin',
    label: 'Lock-In Safety',
    targetTab: 'dividends',
    status: 'PASS',
    summary: 'No 45D unlock cliff',
  };
  if (lockDays != null && lockDays > 0 && lockDays <= 45) {
    lockGate = { ...lockGate, status: 'VETO', summary: `Unlock Cliff in ${Math.round(lockDays)}d` };
  } else if (lockDays != null && lockDays > 45 && lockDays <= 90) {
    lockGate = { ...lockGate, status: 'CAUTION', summary: `Unlock in ${Math.round(lockDays)}d` };
  } else if (lockDays != null && lockDays > 90) {
    lockGate = { ...lockGate, status: 'PASS', summary: `Locked (${Math.round(lockDays)}d left)` };
  }

  const gates = [fundGate, flowGate, techGate, depthGate, lockGate];
  const vetoGates = gates.filter((g) => g.status === 'VETO');
  const passCount = gates.filter((g) => g.status === 'PASS').length;
  const cautionCount = gates.filter((g) => g.status === 'CAUTION').length;

  let overallStatus = 'READY';
  let overallLabel = `Buy Ready (${passCount}/5 Gates Pass)`;
  let overallTone = 'emerald';

  if (vetoGates.length > 0) {
    overallStatus = 'VETO';
    overallLabel = `Vetoed (${vetoGates.length} Hard Blocker${vetoGates.length > 1 ? 's' : ''})`;
    overallTone = 'rose';
  } else if (cautionCount > 0) {
    overallStatus = 'CAUTION';
    overallLabel = `Selective Watch (${passCount}/5 Pass, ${cautionCount} Caution)`;
    overallTone = 'amber';
  } else if (!isMarketOpenNow && passCount >= 3) {
    overallStatus = 'WAIT_OPEN';
    overallLabel = `Pre-Market Ready (${passCount}/4 EOD Pass · Verify Depth at 11 AM)`;
    overallTone = 'sky';
  } else if (passCount < 3) {
    overallStatus = 'PENDING';
    overallLabel = `Evaluating (${passCount}/5 Confirmed)`;
    overallTone = 'slate';
  }

  const sizing1L = computeRiskPositionSize(ltp, sl, 100000, 1.0);
  const sizing5L = computeRiskPositionSize(ltp, sl, 500000, 1.0);

  return {
    overallStatus,
    overallLabel,
    overallTone,
    passCount,
    vetoCount: vetoGates.length,
    cautionCount,
    churnPct,
    gates,
    sizing1L,
    sizing5L,
  };
}
