/**
 * src/utils/signals/trailingRatchetEngine.ts
 *
 * Multi-Stage Trailing Stop-Loss Ratchet Engine for NEPSE Paper Trading
 *
 * Implements Institutional Dynamic Risk Protection:
 * - Stage 0 (INITIAL_RISK): Initial technical stop loss floor (e.g. -4% to -6%)
 * - Stage 1 (BREAKEVEN_LOCKED): Ratchets stop-loss to Statutory Breakeven (covers brokerage + SEBON + Rs. 50 DP) upon reaching +1.0R gain
 * - Stage 2 (PROFIT_LOCKED): Banks 50% partial profit at Target 1 (+1.5R) and ratchets runner stop-loss to +1.0R
 * - Stage 3 (RUNNER_COMPLETED): Exits final runner shares at Target 2 (+2.5R to +3.0R)
 * - NEPSE Invariants: Strictly enforces T+2 Demat Settlement lock (`holdSessions >= 2`) before trade liquidation
 */

import {
  calculateBrokerCommission,
  calculateSebonFee,
  calculateDpFee,
  CANONICAL_RISK_LIMITS
} from '../../constants/marketRules.js';

export type RatchetStage =
  | 'INITIAL_RISK'
  | 'BREAKEVEN_LOCKED'
  | 'PROFIT_LOCKED'
  | 'RUNNER_COMPLETED';

export interface PaperPosition {
  id: string;
  symbol: string;
  sector?: string;
  entryDate?: string;
  shares: number;
  entryPrice: number;
  costBasisNpr: number;
  initialStopLoss: number;
  currentStopLoss: number;
  target1: number;
  target2: number;
  t1Banked?: boolean;
  holdSessions: number;
  ratchetStage: RatchetStage;
  triggers: string[];
}

export interface RatchetLevels {
  rAmount: number;
  target1: number;
  target2: number;
  breakevenPrice: number;
  profitLockedFloor: number;
}

export interface RatchetEvaluationResult {
  newStopLoss: number;
  ratchetStage: RatchetStage;
  takePartialProfit: boolean;
  partialSharesToSell: number;
  isClosed: boolean;
  exitPrice?: number;
  exitReason?: string;
  settlementBlocked?: boolean;
  notes: string[];
}

/**
 * Calculates R-Multiple risk targets and exact statutory zero-loss breakeven price for an order
 */
export function calculateRatchetLevels(
  entryPrice: number,
  initialStopLoss: number,
  shares: number = 200
): RatchetLevels {
  const rawEntry = Number(entryPrice);
  const entry = Number.isFinite(rawEntry) && rawEntry > 0 ? rawEntry : 0;
  const rawStop = Number(initialStopLoss);
  const initialStop = Number.isFinite(rawStop) && rawStop > 0 ? rawStop : entry * 0.95;
  const rAmount = Math.max(0.1, Number((entry - initialStop).toFixed(2)));
  const rawShares = Number(shares);
  const qty = Number.isFinite(rawShares) && rawShares > 0 ? Math.max(10, Math.round(rawShares)) : 200;

  const minArmor =
    entry > 0
      ? Number((Math.ceil(entry * (1 + CANONICAL_RISK_LIMITS.statutoryBreakevenHurdlePct / 100) * 10) / 10).toFixed(1))
      : 0;
  let breakevenPrice = minArmor;
  if (entry > 0) {
    const grossBuy = entry * qty;
    const totalBuyCost =
      grossBuy +
      calculateBrokerCommission(grossBuy) +
      calculateSebonFee(grossBuy) +
      calculateDpFee();

    let estSellValue = totalBuyCost + calculateDpFee();
    for (let pass = 0; pass < 3; pass++) {
      const sellComm = calculateBrokerCommission(estSellValue);
      const sellSebon = calculateSebonFee(estSellValue);
      estSellValue = totalBuyCost + sellComm + sellSebon + calculateDpFee();
    }
    const exactTickExit = Number((Math.ceil((estSellValue / qty) * 10) / 10).toFixed(1));
    breakevenPrice = Number(Math.max(exactTickExit, minArmor).toFixed(1));
  }

  const target1 = Number((entry + 1.5 * rAmount).toFixed(2));
  const target2 = Number((entry + 2.5 * rAmount).toFixed(2));
  const profitLockedFloor = Number((entry + 1.0 * rAmount).toFixed(2));

  return {
    rAmount,
    target1,
    target2,
    breakevenPrice,
    profitLockedFloor
  };
}

/**
 * Evaluates position against current price bar and updates trailing stop-loss / targets
 */
export function evaluateTrailingRatchet({
  position,
  currentHigh,
  currentLow,
  currentClose,
  holdSessions
}: {
  position: PaperPosition;
  currentHigh: number;
  currentLow: number;
  currentClose: number;
  holdSessions: number;
}): RatchetEvaluationResult {
  const high = Number(currentHigh || currentClose);
  const low = Number(currentLow || currentClose);
  const close = Number(currentClose || high);
  const entry = position.entryPrice;
  const initialStop = position.initialStopLoss || (entry * 0.95);
  const levels = calculateRatchetLevels(entry, initialStop, position.shares);

  let currentStop = position.currentStopLoss || initialStop;
  let stage: RatchetStage = position.ratchetStage || 'INITIAL_RISK';
  let takePartial = false;
  let breakevenRatchetedThisBar = false;
  let partialQty = 0;
  let closed = false;
  let exitPx: number | undefined;
  let exitRsn: string | undefined;
  let blockedSettlement = false;
  const notes: string[] = [];

  const isSettledInDemat = holdSessions >= 2;

  // ── Step 1: Check Target 2 (Full Exit) ──
  if (high >= position.target2) {
    if (isSettledInDemat) {
      closed = true;
      exitPx = position.target2;
      exitRsn = 'TARGET_2_HIT';
      stage = 'RUNNER_COMPLETED';
      notes.push(`Target 2 reached (+2.5R at Rs. ${position.target2}). Full runner profit banked.`);
      return {
        newStopLoss: currentStop,
        ratchetStage: stage,
        takePartialProfit: false,
        partialSharesToSell: 0,
        isClosed: closed,
        exitPrice: exitPx,
        exitReason: exitRsn,
        notes
      };
    } else {
      blockedSettlement = true;
      notes.push(`Target 2 hit at Rs. ${high}, but execution blocked by NEPSE T+2 Demat Settlement Lock.`);
    }
  }

  // ── Step 2: Check Target 1 (Partial 50% Profit & Ratchet to +1.0R) ──
  if (!position.t1Banked && high >= position.target1) {
    if (isSettledInDemat) {
      takePartial = true;
      partialQty = Math.floor(position.shares / 2);
      // Elevate stop-loss to at least +1.0R floor to protect gains on the remainder
      currentStop = Math.max(currentStop, levels.profitLockedFloor);
      stage = 'PROFIT_LOCKED';
      notes.push(`Target 1 reached (+1.5R at Rs. ${position.target1}). Banked 50% shares (${partialQty} kitta). Runner stop-loss elevated to Rs. ${currentStop} (+1R floor).`);
    } else {
      blockedSettlement = true;
      notes.push(`Target 1 reached at Rs. ${position.target1}, but partial scale-out sale blocked by NEPSE T+2 Demat Settlement Lock.`);
    }
  }

  // ── Step 3: Check Breakeven Armor Trigger (+1.0R Gain AND cleared statutory breakeven) ──
  else if (stage === 'INITIAL_RISK' && high >= Math.max(entry + levels.rAmount, levels.breakevenPrice)) {
    currentStop = Math.max(currentStop, levels.breakevenPrice);
    stage = 'BREAKEVEN_LOCKED';
    breakevenRatchetedThisBar = true;
    notes.push(`Reached +1.0R gain (Rs. ${entry + levels.rAmount}). Stop-loss ratcheted to Breakeven Armor (Rs. ${levels.breakevenPrice}).`);
  }

  // ── Step 4: Check Stop-Loss Trigger ──
  // Note: If Target 1 partial profit or Breakeven Armor was armed on this bar, the newly elevated stop protects
  // subsequent bars rather than retroactively triggering on this bar's pre-rally low.
  if (!takePartial && !breakevenRatchetedThisBar && low <= currentStop) {
    if (isSettledInDemat) {
      closed = true;
      exitPx = Math.min(currentStop, close);
      exitRsn = 'STOP_LOSS_HIT';
      notes.push(`Stop-loss triggered at Rs. ${currentStop}. Position liquidated at Rs. ${exitPx}.`);
    } else {
      blockedSettlement = true;
      notes.push(`Stop-loss reached at Rs. ${low}, but sale blocked: NEPSE T+2 settlement requires holdSessions >= 2 (current: ${holdSessions}).`);
    }
  }

  return {
    newStopLoss: currentStop,
    ratchetStage: stage,
    takePartialProfit: takePartial,
    partialSharesToSell: partialQty,
    isClosed: closed,
    exitPrice: exitPx,
    exitReason: exitRsn,
    settlementBlocked: blockedSettlement,
    notes
  };
}
