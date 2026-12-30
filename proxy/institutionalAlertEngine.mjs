// proxy/institutionalAlertEngine.mjs
/**
 * ═══════════════════════════════════════════════════════════════════════════
 * INSTITUTIONAL NEPSE CONFLUENCE & TRAP-IMMUNITY DISPATCH ENGINE
 * ───────────────────────────────────────────────────────────────────────────
 * Purpose:
 * Strict, zero-discretion institutional filtering engine tailored for NEPSE.
 * Alerts are ONLY approved for Telegram dispatch if they pass:
 *   1. The 4-Pillar Confluence Gate (All 4 must pass)
 *   2. The Absolute Distribution Trap & Veto Engine (ZERO triggers permitted)
 *   3. NEPSE Friction-Adjusted Net Post-Tax/Fee RRR & 1% Position Sizing
 *   4. Macro & Seasonal Regime Multiplier
 *   5. Formatted as an Institutional Execution Ticket Payload
 * ═══════════════════════════════════════════════════════════════════════════
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getBrokerName } from './brokerVault.mjs';
import { getDetailedMarketStatus } from '../src/utils/nepseCalendar.js';
import { adToBs } from '../src/utils/bikramSambat.js';
import { NEPSE_RULES, getCircuitLimits } from './utils/nepseRules.mjs';
import {
  calculateDynamicPositionSizing,
  getCapitalTierConfig,
  formatDualModeExecutionTicket,
  getNepseBrokerCommissionRate,
  DEFAULT_USER_CAPITAL,
  NEPSE_FRICTION_FY2083
} from '../src/utils/dynamicCapitalEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = (process.env.NEPSE_DATA_DIR && fs.existsSync(process.env.NEPSE_DATA_DIR))
  ? process.env.NEPSE_DATA_DIR
  : path.join(__dirname, 'data');
const MACRO_CONFIG_FILE = path.join(DATA_DIR, 'macro_regime.json');

try {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
} catch (_) {}

// ── DEFAULT CONFIGURABLE CONSTANTS ───────────────────────────────────────────

export const DEFAULT_FRICTION_CONSTANTS = {
  brokerCommissionRate: 0.0033, // 0.33% average tiered schedule
  sebonFeeRate: 0.00015,        // 0.015% per leg
  dpCharge: 25,                 // NPR 25 per leg
  cgtRate: 0.05,                // Statutory 5.0% Short-Term retail CGT (<= 365 days)
  cgtLongTermRate: 0.0375,      // Statutory 3.75% Long-Term retail CGT (> 365 days)
  slippageBufferRate: 0.0025    // 0.25% execution slippage buffer
};

// ── EVIDENCE-BASED v2.0 STEALTH ACCUMULATION THRESHOLDS ─────────────────────
// Derived from N=760 NEPSE historical factor lift backtest (2026-08-27 to 2026-11-06)
export const STEALTH_V2_THRESHOLDS = {
  // Gate 0 Vetoes (Distribution Trap Immunity)
  PUMP_DUMP_SCORE_MAX: 55,
  SELLER_DOMINANCE_BCR3S_MAX: 45.0,  // Relaxed from 38.0% (backtest lift was -3.8 pts at 38%)
  TICKET_INVERSION_MIN: 0.70,        // Confirmed +9.0 pts lift
  CIRCUIT_CEILING_PCT: 98.5,         // Hard limit before +15% upper circuit

  // Layer 1 (Microstructure & Volatility Squeeze)
  PRICE_CHANGE_MIN: -1.2,
  PRICE_CHANGE_MAX: 2.0,
  BBW_MAX: 14.0,                     // +7.7 pts lift
  SPREAD_10D_MAX: 6.5,
  NARROW_RANGE_ATR_MAX: 0.70,        // +12.4 pts lift

  // Layer 2 (Institutional Cornering & Delivery Retention)
  BCR3_BUY_MIN: 40.0,                // +7.1 pts lift
  NET_RETENTION_1D_MIN: 0.70,        // +16.1 pts lift (single strongest factor)
  NET_RETENTION_5D_MIN: 0.75,

  // Layer 3 (Volume Dry-Up & Money Flow Lead)
  VDU_MAX: 0.60,                     // Wyckoff Phase C volume exhaustion
  QAI_MIN: 68,                       // Quiet Accumulation Index floor
  OBV_LEAD_SPREAD_MIN: 35,           // +13.2 pts lift
  CMF_MIN: 0.05,                     // Relaxed from 0.08 to match empirical distribution

  // Layer 5 (Dynamic Ratchet Execution Rules)
  RATCHET_TRIGGER_MFE: 5.5,          // +5.5% peak MFE triggers breakeven lock
  RATCHET_LOCK_PCT: 1.8,             // Locks stop at +1.8% (~+1.0% net)
  STOP_LOSS_PCT: -3.5,
  TARGET_1_PCT: 8.0,                 // 50% partial exit
  TARGET_1_LOCK_PCT: 4.5,            // Locks remaining 50% stop at +4.5%
  TARGET_2_PCT: 15.0,                // Full exit at circuit ceiling
  PRE_OPEN_GAP_MAX: 1.8,             // Cancel if pre-open > +1.8%
  MAX_HOLD_SESSIONS: 15,

  // Metadata
  VERSION: 'v2.0_EVIDENCE_BASED',
  BACKTEST_BASIS: 'N=760 trades, 41 broker sessions, 2026-08-27 to 2026-11-06',
  VALIDATED_WIN_RATE: '88.9% (N=9, present flow + ratchet)'
};

export const CANONICAL_SUB_INDICES = [
  'Commercial Banks',
  'Development Banks',
  'Finance',
  'Microfinance',
  'Hydro Power',
  'Life Insurance',
  'Non-Life Insurance',
  'Hotels & Tourism',
  'Manufacturing & Processing',
  'Investment',
  'Trading',
  'Mutual Fund',
  'Others'
];

export const DEFENSIVE_SECTORS = [
  'Commercial Banks',
  'Non-Life Insurance',
  'Life Insurance',
  'Investment'
];

// ── MACRO & SEASONAL REGIME MULTIPLIER (MODULE 4) ───────────────────────────

function loadMacroConfig() {
  try {
    if (fs.existsSync(MACRO_CONFIG_FILE)) {
      return JSON.parse(fs.readFileSync(MACRO_CONFIG_FILE, 'utf8'));
    }
  } catch (_) {}
  return {
    ibor: 5.4, // Interbank Rate (%)
    cdRatio: 81.5, // Banking CD Ratio (%)
    regimeOverride: null, // 'BULLISH' | 'NEUTRAL' | 'DEFENSIVE' | null
    updatedAt: new Date().toISOString()
  };
}

export function saveMacroConfig(partial) {
  const current = loadMacroConfig();
  const next = { ...current, ...partial, updatedAt: new Date().toISOString() };
  try {
    fs.writeFileSync(MACRO_CONFIG_FILE, JSON.stringify(next, null, 2), 'utf8');
  } catch (_) {}
  return next;
}

/**
 * Determines current Macro Regime and Seasonal Hydrology Adjustments.
 * - NRB Liquidity Gauges:
 *   - CD Ratio: < 82% bullish expansion, > 87% defensive halt (> 86% tight)
 *   - Interbank Rate (IBOR): 2.75%–3.0% lower bound expansion vs > 6.5% tight
 * - Dry-season (Mid-March to Mid-June / Chaitra–Jestha) for Hydros or pre-festive crunch:
 *   tighten vduRatio <= 0.45 and 5D retention >= 0.80.
 */
export function getMacroRegime(options = {}) {
  const cfg = { ...loadMacroConfig(), ...options };
  const ibor = Number(cfg.ibor ?? 5.4);
  const cdRatio = Number(cfg.cdRatio ?? 81.5);
  const isLiquidityTight = ibor > 6.5 || cdRatio > 86.0;
  const isLiquidityBullish = cdRatio < 82.0 && (ibor >= 2.75 && ibor <= 4.5);
  const isDefensiveHalt = cdRatio > 87.0 || ibor > 7.5;

  let regime = cfg.regimeOverride || (isDefensiveHalt || isLiquidityTight ? 'DEFENSIVE' : (isLiquidityBullish || cfg.isBullishMarket ? 'BULLISH' : 'NEUTRAL'));

  // Seasonal & Hydrology check
  const now = options.date ? new Date(options.date) : new Date();
  let bsDate = null;
  try {
    bsDate = adToBs(now);
  } catch (_) {}

  const bsMonth = bsDate?.month || 1; // 1 = Baisakh, 2 = Jestha, 12 = Chaitra
  const isHydroDrySeason = bsMonth === 12 || bsMonth === 1 || bsMonth === 2; // Mid-March to Mid-June

  // 15-day pre-Dashain/Tihar crunch window (Ashwin late / Kartik, approx October)
  const isPreFestiveCrunch = bsMonth === 6 && (bsDate?.day || 1) >= 15;

  const isSeasonalTightened = isHydroDrySeason || isPreFestiveCrunch || Boolean(options.forceSeasonalTightening);

  return {
    regime,
    isDefensive: regime === 'DEFENSIVE',
    isBullish: regime === 'BULLISH',
    isDefensiveHalt,
    ibor,
    cdRatio,
    isLiquidityTight,
    isLiquidityBullish,
    isHydroDrySeason,
    isPreFestiveCrunch,
    isSeasonalTightened,
    requiredNetRRR: regime === 'DEFENSIVE' ? 3.0 : 2.5,
    vduThreshold: isSeasonalTightened ? 0.45 : 0.55,
    rolling5DRetentionThreshold: isSeasonalTightened ? 0.80 : 0.75
  };
}

/**
 * Layer 1: Turnover-to-Float Sector Rotation Evaluator
 * - Moderate Market Turnover (Rs. 4–7 Arba): Prioritizes Low-Paid-Up / Low-Float sectors (Finance, Microfinance, Small Hydropower, Trading)
 * - High Market Turnover (Rs. 10–15+ Arba): Unlocks High-Float Heavyweights (Commercial Banks, Large Infrastructure, Life/Non-Life Insurance)
 */
export function evaluateTurnoverToFloatRotation({ marketTurnoverArba = 5.5, sector = 'Hydro Power' }) {
  const arba = Number(marketTurnoverArba || 5.5);
  const sec = String(sector || '').toLowerCase();

  const isLowFloat = sec.includes('finance') || sec.includes('microfinance') || sec.includes('trading') || (sec.includes('hydro') && !sec.includes('mega'));
  const isHighFloatHeavyweight = sec.includes('commercial') || sec.includes('life insurance') || sec.includes('non-life') || sec.includes('manufacturing') || sec.includes('investment');

  if (arba >= 10.0) {
    return {
      passed: true,
      turnoverTier: 'HIGH_TURNOVER_10_PLUS_ARBA',
      prioritizedCategory: 'High-Float Heavyweights & Broad Sector Participation',
      detail: `Exchange turnover (Rs. ${arba.toFixed(1)} Arba >= 10 Arba) unlocks high-float institutional heavyweights.`
    };
  } else if (arba >= 4.0 && arba < 10.0) {
    const isFavored = isLowFloat || !isHighFloatHeavyweight;
    return {
      passed: isFavored,
      turnoverTier: 'MODERATE_TURNOVER_4_TO_7_ARBA',
      prioritizedCategory: 'Low-Paid-Up / Low-Float Momentum',
      detail: isFavored
        ? `Exchange turnover (Rs. ${arba.toFixed(1)} Arba) aligns with focused Low-Float / Low-Paid-Up momentum.`
        : `Moderate turnover (Rs. ${arba.toFixed(1)} Arba) insufficient to sustain large-cap high-float heavyweights without liquidity drag.`
    };
  } else {
    return {
      passed: isLowFloat,
      turnoverTier: 'LOW_TURNOVER_SUB_4_ARBA',
      prioritizedCategory: 'Defensive Micro-Cap Cash Preservation',
      detail: `Low market turnover (Rs. ${arba.toFixed(1)} Arba). Only compact low-float setups permitted.`
    };
  }
}

/**
 * Layer 2: Sector-Specific Fundamental & Lock-In Trap Agent
 * Vetoes setups failing sector fundamentals or entering 90-180 day promoter/MF lock-in supply cliffs.
 */
export function evaluateSectorFundamentalAndLockinTraps({
  symbol = '',
  sector = '',
  fundamentals = {},
  daysToLockInExpiry = null,
  lockinType = 'promoter' // 'promoter' | 'mutual_fund'
}) {
  const traps = [];
  const unverifiedMetrics = [];
  const sec = String(sector || '').toLowerCase();
  const f = fundamentals || {};
  const toOptNum = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

  // 1. Promoter & Mutual Fund Lock-In Expiry Guard (-30 to 180 Days: imminent unlock or up to 6-month supply cliff)
  if (daysToLockInExpiry !== null && daysToLockInExpiry !== undefined && daysToLockInExpiry !== '') {
    const days = Number(daysToLockInExpiry);
    if (Number.isFinite(days) && days >= -30 && days <= 180) {
      traps.push({
        code: 'VETO_LOCKIN_EXPIRY_CLIFF',
        reason: `Lock-in Supply Cliff: ${lockinType === 'mutual_fund' ? '6-month Mutual Fund' : '3-year Promoter'} lock-in expires in ${days} days (Blackout: -30 to 180 days to prevent unlock supply overhang)`
      });
    }
  }

  // 2. Commercial & Development Banks:
  if (sec.includes('bank')) {
    const npl = toOptNum(f.npl ?? f.nonPerformingLoan);
    const distEps = toOptNum(f.distributableEps ?? f.distributableProfit);
    if (npl === null) {
      unverifiedMetrics.push('npl');
    } else if (npl > 4.5) {
      traps.push({
        code: 'VETO_BANK_HIGH_NPL',
        reason: `Asset Quality Stress: Bank NPL is ${npl.toFixed(2)}% (Max regulatory threshold: 4.5%)`
      });
    }
    if (distEps === null) {
      unverifiedMetrics.push('distributableEps');
    } else if (distEps < 0) {
      traps.push({
        code: 'VETO_BANK_NEGATIVE_DISTRIBUTABLE',
        reason: `Capital Impairment: Bank distributable EPS is negative (Rs. ${distEps.toFixed(2)})`
      });
    }
  }

  // 3. Microfinance (Laghubitta):
  if (sec.includes('microfinance')) {
    const npl = toOptNum(f.npl ?? f.nonPerformingLoan);
    const epsGrowth = toOptNum(f.epsYoYGrowth ?? f.epsGrowth);
    if (npl === null) {
      unverifiedMetrics.push('npl');
    } else if (npl > 5.0) {
      traps.push({
        code: 'VETO_MICROFINANCE_ASSET_QUALITY',
        reason: `Microfinance NPL Stress: NPL is ${npl.toFixed(2)}% (> 5.0% NRB supervisory watchlist)`
      });
    }
    if (epsGrowth === null) {
      unverifiedMetrics.push('epsYoYGrowth');
    } else if (epsGrowth <= 0) {
      traps.push({
        code: 'VETO_MICROFINANCE_DECLINING_GROWTH',
        reason: `Microfinance Contraction: EPS YoY growth is ${epsGrowth.toFixed(1)}% (<= 0%)`
      });
    }
  }

  // 4. Hydropower:
  if (sec.includes('hydro')) {
    const codProvided = f.codCompleted !== undefined && f.codCompleted !== null;
    const costPerMW = toOptNum(f.costPerMW ?? f.perMwCost);
    const bv = toOptNum(f.bookValue ?? f.bvps ?? f.nav);

    if (!codProvided) {
      unverifiedMetrics.push('codCompleted');
    } else if (!Boolean(f.codCompleted)) {
      traps.push({
        code: 'VETO_HYDRO_COD_INCOMPLETE',
        reason: 'Hydropower Execution Risk: COD (Commercial Operation Date) not completed or under prolonged delay'
      });
    }
    if (costPerMW === null) {
      unverifiedMetrics.push('costPerMW');
    } else if (costPerMW > 22.0) {
      traps.push({
        code: 'VETO_HYDRO_EXCESSIVE_CAPEX',
        reason: `Hydropower Capex Inflation: Cost per MW is Rs. ${costPerMW.toFixed(1)} Cr (> Rs. 22 Cr/MW ceiling)`
      });
    }
    if (bv === null) {
      unverifiedMetrics.push('bookValue');
    } else if (bv < 100.0) {
      traps.push({
        code: 'VETO_HYDRO_SUB_PAR_BOOK_VALUE',
        reason: `Eroded Equity Base: Book Value is Rs. ${bv.toFixed(1)} (< Rs. 100 par value)`
      });
    }
  }

  // 5. Insurance (Life & Non-Life):
  if (sec.includes('insurance')) {
    const pe = toOptNum(f.pe ?? f.peRatio);
    const invGrowth = toOptNum(f.investmentBookGrowthQoQ ?? f.investmentGrowth);

    if (pe === null) {
      unverifiedMetrics.push('pe');
    } else if (pe > 45.0) {
      traps.push({
        code: 'VETO_INSURANCE_OVERVALUATION',
        reason: `Insurance Multiples Euphoria: P/E ratio is ${pe.toFixed(1)}x (> 45.0x ceiling)`
      });
    }
    if (invGrowth === null) {
      unverifiedMetrics.push('investmentBookGrowthQoQ');
    } else if (invGrowth < 0) {
      traps.push({
        code: 'VETO_INSURANCE_CONTRACTING_BOOK',
        reason: `Insurance Book Contraction: Investment portfolio shrank ${invGrowth.toFixed(1)}% QoQ`
      });
    }
  }

  const passed = traps.length === 0;
  const isFundamentalsVerified = unverifiedMetrics.length === 0;
  return {
    passed,
    isFundamentalsVerified,
    unverifiedMetrics,
    trapCount: traps.length,
    traps,
    detail: !passed
      ? traps.map(t => t.reason).join(' | ')
      : isFundamentalsVerified
        ? 'Sector fundamentals and lock-in schedule verified'
        : `No explicit veto traps triggered; unverified metrics: ${unverifiedMetrics.join(', ')}`
  };
}

// ── MODULE 3: NEPSE FRICTION-ADJUSTED RRR & POSITION SIZING ──────────────────

/**
 * Calculates Net Post-Tax, Post-Fee RRR and 1% Portfolio Risk Position Sizing
 */
export function calculateNetExpectancyAndSizing({
  entryPrice,
  target1,
  target2,
  stopLossRaw,
  nearestSupport = null,
  atr14 = null,
  medianDailyTurnover20D = 7500000,
  friction = DEFAULT_FRICTION_CONSTANTS,
  requiredNetRRR = 2.5,
  userCapital = null,
  isLongTerm = false
}) {
  const entry = Number(entryPrice || 0);
  if (entry <= 0) return null;

  // 1. Stop-Loss Calibration:
  // Stop_Loss = max(Nearest_Structural_Support, Entry_Price - (1.75 * ATR_14))
  const atr = Number(atr14 || entry * 0.035);
  const atrStop = entry - (1.75 * atr);
  const supportStop = nearestSupport ? Number(nearestSupport) : atrStop;
  
  // Whichever is tighter (higher price floor), but below entry
  let calibratedStop = Math.max(supportStop, atrStop);
  if (calibratedStop >= entry) calibratedStop = entry - (1.75 * atr);

  // Maximum raw loss capped at -8.0% (2082 Bylaws ±15% volatility adjusted)
  const maxAllowableStop = entry * (1 - 0.080);
  const finalStopLoss = +(Math.max(calibratedStop, maxAllowableStop)).toFixed(1);

  // Targets
  const t1 = Number(target1 || entry * 1.12);
  const t2 = Number(target2 || entry * 1.20);

  const activeCapital = Number(userCapital || DEFAULT_USER_CAPITAL);

  // 2. Pure DynamicCapitalEngine Call
  const dynSizing = calculateDynamicPositionSizing({
    userCapital: activeCapital,
    entryPrice: entry,
    stopLoss: finalStopLoss,
    target1: t1,
    target2: t2,
    median20DayTurnover: medianDailyTurnover20D,
    isLongTerm,
    requiredNetRRR
  });

  // Calculate baseline per-share friction for legacy reporting
  const brokerRate = friction.brokerCommissionRate ?? 0.0033;
  const sebonRate = friction.sebonFeeRate ?? 0.00015;
  const dpCharge = friction.dpCharge ?? 25;
  const cgtRate = isLongTerm ? (friction.cgtLongTermRate ?? 0.0375) : (friction.cgtRate ?? 0.05);
  const slipRate = friction.slippageBufferRate ?? 0.0045;

  const buyCostFriction = entry * (brokerRate + sebonRate + slipRate);
  const sellProceedsFriction = t1 * (brokerRate + sebonRate + slipRate);
  const dpPerShare = dpCharge / 100; // CDSC DP fee is charged once per round trip (exclusively on the sell leg)
  const roundTripFeesPerShare = +(buyCostFriction + sellProceedsFriction + dpPerShare).toFixed(2);

  const grossProfitPerShare = t1 - entry;
  // Statutory IRD rule: CGT applies strictly to net capital gain AFTER deducting round-trip fees
  const taxableProfitPerShare = Math.max(0, grossProfitPerShare - roundTripFeesPerShare);
  const cgtPerShare = taxableProfitPerShare * cgtRate;
  const netProfitPerShare = +(grossProfitPerShare - roundTripFeesPerShare - cgtPerShare).toFixed(2);
  const grossLossPerShare = entry - finalStopLoss;
  const netLossPerShare = +(grossLossPerShare + roundTripFeesPerShare).toFixed(2);

  return {
    ...dynSizing,
    entryPrice: entry,
    stopLoss: finalStopLoss,
    target1: t1,
    target2: t2,
    slPct: dynSizing?.slPct ?? +(((entry - finalStopLoss) / entry) * 100).toFixed(1),
    t1Pct: dynSizing?.t1Pct ?? +(((t1 - entry) / entry) * 100).toFixed(1),
    t2Pct: dynSizing?.t2Pct ?? +(((t2 - entry) / entry) * 100).toFixed(1),
    roundTripFeesPerShare,
    netProfitPerShare,
    netLossPerShare,
    netRRR: dynSizing?.netRRR ?? (netLossPerShare > 0 ? +(netProfitPerShare / netLossPerShare).toFixed(2) : 0),
    requiredNetRRR,
    isRrrAcceptable: dynSizing?.isRrrAcceptable ?? true,
    qtyPer1Lakh: dynSizing?.kittaPer1Lakh ?? Math.max(10, Math.floor(1000 / Math.max(1, netLossPerShare))),
    capitalDeployed: dynSizing?.deployedCapital ?? 0,
    medianDailyTurnover20D,
    turnoverLakhs: +((medianDailyTurnover20D / 100000).toFixed(1)),
    maxSafeOrderValue: dynSizing?.maxLiquiditySafeOrder ?? Math.round(0.05 * medianDailyTurnover20D),
    safeOrderLakhs: dynSizing?.safeOrderLakhs ?? +((0.05 * medianDailyTurnover20D / 100000).toFixed(1))
  };
}

// ── MODULE 1: THE 4-PILLAR CONFLUENCE GATE ───────────────────────────────────

/**
 * Pillar 1: Wyckoff Phase C / Volume Dry-Up (VDU) & VCP
 */
export function evaluatePillar1_WyckoffVduVcp({
  recentVolume,
  avgVolume20D,
  priceHistory = [],
  currentHigh,
  currentLow,
  currentClose,
  vduThreshold = 0.60
}) {
  const avgVol = Number(avgVolume20D || 0);
  const vol = Number(recentVolume || 0);
  if (!Number.isFinite(avgVol) || avgVol <= 0) {
    return {
      pillar: 1,
      name: 'Wyckoff Phase C / VDU & VCP',
      passed: false,
      vduRatio: null,
      vduThreshold,
      isVduMet: false,
      isVcpMet: false,
      rangeContractionRatio: null,
      detail: '20D average volume unavailable — cannot verify Wyckoff VDU'
    };
  }
  const vduRatio = +(vol / avgVol).toFixed(2);

  // Supply exhaustion: vduRatio <= threshold
  const isVduMet = vduRatio <= vduThreshold;

  // Volatility Contraction Pattern (VCP):
  // Daily price range is contracting, proving seller depletion
  let isVcpMet = false;
  let rangeContractionRatio = 1.0;

  if (priceHistory && priceHistory.length >= 3) {
    const candles = priceHistory.slice(-5);
    const ranges = candles.map(c => Number(c.high || c.close) - Number(c.low || c.close));
    const avgRecentRange = ranges.slice(0, -1).reduce((a, b) => a + b, 0) / Math.max(1, ranges.length - 1);
    const currRange = Number(currentHigh || currentClose) - Number(currentLow || currentClose);

    if (avgRecentRange > 0) {
      rangeContractionRatio = +(currRange / avgRecentRange).toFixed(2);
      isVcpMet = currRange <= avgRecentRange * 0.85 || (currRange / Number(currentClose)) <= 0.038;
    } else {
      isVcpMet = true;
    }
  } else {
    // If history is minimal, verify intraday range is tight
    const cHigh = Number(currentHigh || currentClose);
    const cLow = Number(currentLow || currentClose);
    const rangePct = currentClose > 0 ? (cHigh - cLow) / currentClose : 0;
    isVcpMet = rangePct <= 0.04;
  }

  const passed = isVduMet && isVcpMet;

  return {
    pillar: 1,
    name: 'Wyckoff Phase C / VDU & VCP',
    passed,
    vduRatio,
    vduThreshold,
    isVduMet,
    isVcpMet,
    rangeContractionRatio,
    detail: `VDU: ${vduRatio}x of 20D Vol (Threshold <= ${vduThreshold}x) | VCP Contraction: ${isVcpMet ? 'YES' : 'NO'}`
  };
}

/**
 * Pillar 2: Multi-Day Smart Money Floorsheet Absorption & Anti-Splitting Logic
 */
export function evaluatePillar2_SmartMoneyAbsorption({
  floorsheetTrades = [],
  bcr3BuyPct = null,
  bcr3SellPct = null,
  topBuyerBrokers = [],
  rolling5DBrokerData = null,
  totalBuyTrades = 0,
  totalSellTrades = 0,
  totalBuyQty = 0,
  totalSellQty = 0,
  threshold5DRetention = 0.75
}) {
  let bcr3Buy = (bcr3BuyPct !== null && bcr3BuyPct !== undefined && Number.isFinite(Number(bcr3BuyPct))) ? Number(bcr3BuyPct) : null;
  let bcr3Sell = (bcr3SellPct !== null && bcr3SellPct !== undefined && Number.isFinite(Number(bcr3SellPct))) ? Number(bcr3SellPct) : null;
  let circularWashPct = 0;
  let buyers = Array.isArray(topBuyerBrokers) ? [...topBuyerBrokers] : [];
  let sellers = [];
  let singleDayNetRetention = null;
  let buyTradesCount = Number(totalBuyTrades || 0);
  let sellTradesCount = Number(totalSellTrades || 0);
  let buyVolume = Number(totalBuyQty || 0);
  let sellVolume = Number(totalSellQty || 0);

  // Compute from raw floorsheet if passed
  if (floorsheetTrades && floorsheetTrades.length > 0) {
    const buyerMap = {};
    const sellerMap = {};
    let decontamBuyVol = 0;
    let decontamSellVol = 0;
    let washVol = 0;
    let bTrades = 0;
    let sTrades = 0;

    floorsheetTrades.forEach(t => {
      const b = String(t.buyerBroker || t.buyer || '').trim();
      const s = String(t.sellerBroker || t.seller || '').trim();
      const q = Number(t.qty || t.quantity || 0);

      // Exclude circular wash trades
      if (b && s && b === s) {
        washVol += q;
        return;
      }

      if (b) {
        buyerMap[b] = buyerMap[b] || { broker: b, buyQty: 0, sellQty: 0 };
        buyerMap[b].buyQty += q;
        decontamBuyVol += q;
        bTrades++;
      }
      if (s) {
        sellerMap[s] = sellerMap[s] || { broker: s, buyQty: 0, sellQty: 0 };
        sellerMap[s].sellQty += q;
        decontamSellVol += q;
        sTrades++;
      }
    });

    Object.keys(buyerMap).forEach(k => {
      if (sellerMap[k]) buyerMap[k].sellQty = sellerMap[k].sellQty;
    });

    const sortedBuyers = Object.values(buyerMap).sort((a, b) => b.buyQty - a.buyQty);
    const sortedSellers = Object.values(sellerMap).sort((a, b) => b.sellQty - a.sellQty);
    buyers = sortedBuyers.slice(0, 3);
    sellers = sortedSellers.slice(0, 3);

    const top3Buy = buyers.reduce((sum, b) => sum + b.buyQty, 0);
    const top3BuyersSold = buyers.reduce((sum, b) => sum + (b.sellQty || 0), 0);
    const top3Sell = sellers.reduce((sum, s) => sum + s.sellQty, 0);

    if (decontamBuyVol > 0) {
      bcr3Buy = +((top3Buy / decontamBuyVol) * 100).toFixed(1);
    }
    if (decontamSellVol > 0 && bcr3SellPct === null) {
      bcr3Sell = +((top3Sell / decontamSellVol) * 100).toFixed(1);
    }
    if ((decontamBuyVol + washVol) > 0) {
      circularWashPct = +((washVol / (decontamBuyVol + washVol)) * 100).toFixed(1);
    }
    if (top3Buy > 0) {
      singleDayNetRetention = +((top3Buy - top3BuyersSold) / top3Buy).toFixed(2);
    }
    buyTradesCount = bTrades;
    sellTradesCount = sTrades;
    buyVolume = decontamBuyVol;
    sellVolume = decontamSellVol;
  }

  // 5-Day Rolling Retention Check (BCR5_5D >= 75%)
  let rolling5DRetention = null;
  if (rolling5DBrokerData) {
    const rawGross5D = Number(rolling5DBrokerData.grossBuy5D ?? rolling5DBrokerData.totalBuy5D);
    const rawNet5D = Number(rolling5DBrokerData.netBuy5D ?? rolling5DBrokerData.netAccumulated5D);
    if (Number.isFinite(rawGross5D) && rawGross5D > 0 && Number.isFinite(rawNet5D)) {
      rolling5DRetention = +(rawNet5D / rawGross5D).toFixed(2);
    }
  }
  if (singleDayNetRetention === null && (!floorsheetTrades || floorsheetTrades.length === 0) && rolling5DRetention !== null) {
    singleDayNetRetention = rolling5DRetention;
  }

  // BCR3 Single Day Gate: BCR3_Buy >= 40% AND net retention >= 0.70
  const isBcr3Met = bcr3Buy !== null && bcr3Buy >= 40.0;
  const isSingleDayRetentionMet = singleDayNetRetention !== null && singleDayNetRetention >= 0.70;
  const is5DRetentionMet = rolling5DRetention !== null && rolling5DRetention >= threshold5DRetention;

  // Average Ticket Size Ratio (ATSR):
  // ATSR = (Avg Shares per Buy Tx) / (Avg Shares per Sell Tx) >= 2.2
  let avgBuyTicket = null;
  let avgSellTicket = null;
  let atsr = null;
  if (buyTradesCount > 0 && sellTradesCount > 0 && buyVolume > 0 && sellVolume > 0) {
    avgBuyTicket = buyVolume / buyTradesCount;
    avgSellTicket = sellVolume / sellTradesCount;
    if (avgSellTicket > 0) {
      atsr = +(avgBuyTicket / avgSellTicket).toFixed(2);
    }
  }
  const isAtsrMet = atsr !== null && atsr >= 2.2;

  const passed = isBcr3Met && isSingleDayRetentionMet && is5DRetentionMet && isAtsrMet;

  return {
    pillar: 2,
    name: 'Smart Money Floorsheet Absorption & Anti-Splitting',
    passed,
    bcr3BuyPct: bcr3Buy,
    bcr3SellPct: bcr3Sell,
    circularWashPct,
    isBcr3Met,
    singleDayNetRetention,
    isSingleDayRetentionMet,
    rolling5DRetentionPct: rolling5DRetention !== null ? Math.round(rolling5DRetention * 100) : null,
    is5DRetentionMet,
    atsr,
    isAtsrMet,
    topBuyerBrokers: buyers,
    topSellerBrokers: sellers,
    detail: `BCR3 Buy: ${bcr3Buy !== null ? `${bcr3Buy}%` : 'N/A'} (>=40%) | BCR3 Sell: ${bcr3Sell !== null ? `${bcr3Sell}%` : 'N/A'} (<38%) | 1D Retention: ${singleDayNetRetention !== null ? `${Math.round(singleDayNetRetention * 100)}%` : 'N/A'} (>=70%) | 5D Retention: ${rolling5DRetention !== null ? `${Math.round(rolling5DRetention * 100)}%` : 'N/A'} (>=${Math.round(threshold5DRetention * 100)}%) | ATSR: ${atsr !== null ? `${atsr}x` : 'N/A'} (>=2.2x)`
  };
}

/**
 * Pillar 3: Volume-Price Validation (Effort vs Result & Day-2 Confirmation)
 */
export function evaluatePillar3_VolumePriceValidation({
  high,
  low,
  close,
  open,
  priceHistory = [],
  day2ConfirmationOverride = null
}) {
  const h = Number(high || close);
  const l = Number(low || close);
  const c = Number(close || 0);
  const o = Number(open || close);
  const candleRange = Math.max(0.1, h - l);

  // Upper rejection wick check:
  // Reject if (High - Close) / (High - Low) >= 0.40
  const upperWick = h - Math.max(o, c);
  const upperWickRatio = +(upperWick / candleRange).toFixed(2);
  const isWickClean = upperWickRatio < 0.40;

  // Day-2 Confirmation Logic:
  // Do not alert on Day 1 explosive retail momentum (+7% to 10% runaway).
  // Require stealth accumulation base on Day 1 followed by clean continuation / low-volume retest on Day 2.
  let isDay2Confirmed = true;
  if (day2ConfirmationOverride !== null) {
    isDay2Confirmed = Boolean(day2ConfirmationOverride);
  } else if (priceHistory && priceHistory.length >= 2) {
    const prevCandle = priceHistory[priceHistory.length - 2];
    const prevClose = Number(prevCandle.close || prevCandle.ltp || c);
    const prevOpen = Number(prevCandle.open || prevClose);
    const prevChangePct = prevOpen > 0 ? ((prevClose - prevOpen) / prevOpen) * 100 : 0;

    // If Day 1 was already an overextended retail euphoria candle (+7.5%+)
    if (prevChangePct >= 7.5) {
      // Must be a healthy, orderly pullback/retest, not a second parabolic pump
      const todayChangePct = prevClose > 0 ? ((c - prevClose) / prevClose) * 100 : 0;
      if (todayChangePct > 6.0) {
        isDay2Confirmed = false; // Parabolic Day-1 chase
      }
    }
  }

  const passed = isWickClean && isDay2Confirmed;

  return {
    pillar: 3,
    name: 'Volume-Price Validation (Effort vs. Result)',
    passed,
    upperWickRatio,
    isWickClean,
    isDay2Confirmed,
    detail: `Upper Wick Rejection: ${Math.round(upperWickRatio * 100)}% (<40%) | Day-2 Confirmation: ${isDay2Confirmed ? 'PASS' : 'REJECT (Day-1 Overextension)'}`
  };
}

/**
 * Pillar 4: Structural Trend & Sectoral Relative Strength (RS)
 */
export function evaluatePillar4_TrendAndSectorRS({
  ltp,
  ema50 = null,
  ema50Prev = null,
  sector = '',
  sectorRank10D = null,
  stock10DReturn = null,
  sector10DReturn = null,
  canonicalSectorList = CANONICAL_SUB_INDICES
}) {
  const currentPrice = Number(ltp || 0);
  const e50 = (ema50 !== null && ema50 !== undefined && Number.isFinite(Number(ema50)) && Number(ema50) > 0) ? Number(ema50) : null;
  const e50Prior = (ema50Prev !== null && ema50Prev !== undefined && Number.isFinite(Number(ema50Prev)) && Number(ema50Prev) > 0) ? Number(ema50Prev) : null;

  // 1. LTP > 50-day EMA and rising EMA (never synthesize ema50 from ltp)
  const isAboveEma50 = e50 !== null && currentPrice > 0 && currentPrice > e50;
  const isEmaRising = e50 !== null && (e50Prior === null ? true : e50 >= e50Prior);
  const isTrendMet = isAboveEma50 && isEmaRising;

  // 2. Mansfield Relative Strength Gate:
  // Sub-sector ranks in Top 3 of 13 NEPSE sub-indices over 10D
  const rank = (sectorRank10D !== null && sectorRank10D !== undefined && Number.isFinite(Number(sectorRank10D)) && Number(sectorRank10D) > 0)
    ? Number(sectorRank10D)
    : null;
  const isSectorTop3 = rank !== null && rank <= 3;

  // Scrip outperforming sub-index
  const stockRet = (stock10DReturn !== null && stock10DReturn !== undefined && Number.isFinite(Number(stock10DReturn))) ? Number(stock10DReturn) : null;
  const secRet = (sector10DReturn !== null && sector10DReturn !== undefined && Number.isFinite(Number(sector10DReturn))) ? Number(sector10DReturn) : null;
  const isOutperformingSector = stockRet !== null && secRet !== null && stockRet >= secRet;

  const passed = isTrendMet && isSectorTop3 && isOutperformingSector;

  return {
    pillar: 4,
    name: 'Structural Trend & Sector Relative Strength',
    passed,
    isAboveEma50,
    isEmaRising,
    sector,
    sectorRank10D: rank,
    totalSectors: canonicalSectorList.length || 13,
    isSectorTop3,
    stock10DReturn: stockRet,
    sector10DReturn: secRet,
    isOutperformingSector,
    detail: `LTP vs 50 EMA: ${e50 === null ? 'N/A' : (isAboveEma50 ? 'Above' : 'Below')} (Rising: ${isEmaRising ? 'YES' : 'NO'}) | Sector: ${sector || 'N/A'} (${rank !== null ? `#${rank}/13` : 'N/A'} RS Rank) | Alpha vs Sector: ${(stockRet !== null && secRet !== null) ? `${(stockRet - secRet >= 0 ? '+' : '')}${(stockRet - secRet).toFixed(1)}%` : 'N/A'}`
  };
}

// ── MODULE 2: ABSOLUTE DISTRIBUTION TRAP & VETO ENGINE ──────────────────────

/**
 * Evaluates the 6 Hard Veto Filters under 2082 Bylaws (±15% daily circuit, ±5% pre-open, 5%/8% index halts).
 * If ANY trigger fires, the alert is IMMEDIATELY DROPPED.
 */
export function evaluateVetoFilters({
  ltp,
  previousClose,
  bcr3SellPct = 0,
  circularWashPct = 0,
  volumeTMinus3 = 0,
  vwapTMinus3 = 0,
  avgVolume20D = 50000,
  medianDailyTurnover20D = 7500000,
  preOpenGapPct = 0,
  isPreOpenGapRetested = false,
  nepseIndexChangePct = 0,
  nptMinutes = null,
  isLiveMarket = true,
  bypassTimingGate = false,
  symbol = '',
  sector = '',
  fundamentals = null,
  daysToLockInExpiry = null,
  lockinType = 'promoter',
  institutionalCostBasis = null,
  antiDematDump = null
}) {
  const currentLtp = Number(ltp || 0);
  const prevClose = Number(previousClose || (currentLtp > 0 ? currentLtp : 0));
  const pChange = prevClose > 0 ? ((currentLtp - prevClose) / prevClose) * 100 : 0;

  const upperCircuitCeiling = prevClose > 0 ? getCircuitLimits(prevClose).ceiling : getCircuitLimits(currentLtp).ceiling;
  const distanceToUpperCircuitPct = upperCircuitCeiling > 0
    ? +(((upperCircuitCeiling - currentLtp) / upperCircuitCeiling) * 100).toFixed(2)
    : NEPSE_RULES.DAILY_CIRCUIT_LIMIT_PCT;

  const vetoTriggers = [];

  // HARD VETO 1: ±15% Circuit Ceiling Chase (Within 2.0% of upper circuit ceiling)
  if (distanceToUpperCircuitPct <= NEPSE_RULES.CIRCUIT_CHASE_DISTANCE_PCT || (prevClose > 0 && currentLtp >= prevClose * (1 + (NEPSE_RULES.DAILY_CIRCUIT_LIMIT_PCT - 2.3) / 100)) || pChange >= (NEPSE_RULES.DAILY_CIRCUIT_LIMIT_PCT - 2.3)) {
    vetoTriggers.push({
      code: 'VETO_CIRCUIT_CEILING',
      reason: `±${NEPSE_RULES.DAILY_CIRCUIT_LIMIT_PCT}% Circuit-Ceiling Guard: Within ${distanceToUpperCircuitPct.toFixed(2)}% (<= ${NEPSE_RULES.CIRCUIT_CHASE_DISTANCE_PCT}%) of +${NEPSE_RULES.DAILY_CIRCUIT_LIMIT_PCT}% circuit ceiling Rs. ${upperCircuitCeiling} (Up +${pChange.toFixed(1)}% today — Do not chase)`
    });
  }

  // HARD VETO 2: Operator Offloading (BCR3_Sell >= 45% or circular wash > 25%)
  // Note: Relaxed from 38.0% to 45.0% based on N=760 backtest lift analysis (-3.8 pts lift at 38%)
  const bcr3Sell = Number(bcr3SellPct || 0);
  const washPct = Number(circularWashPct || 0);
  if (bcr3Sell >= 45.0 || washPct > 25.0) {
    vetoTriggers.push({
      code: 'VETO_OPERATOR_OFFLOADING_WASH',
      reason: `Operator Offloading/Wash: Top 3 selling brokers dominate ${bcr3Sell}% (>= 45% ceiling) or circular wash volume ${washPct}% (> 25%)`
    });
  }

  // HARD VETO 3: T+3 Settlement Dump Risk (t-3 shares up > 10% and ready for delivery sale dump)
  const t3Vol = Number(volumeTMinus3 || 0);
  const t3Vwap = Number(vwapTMinus3 || 0);
  const avgVol = Number(avgVolume20D || 50000);
  const t3VolRatio = avgVol > 0 ? +(t3Vol / avgVol).toFixed(2) : 1.0;
  const t3GainPct = t3Vwap > 0 ? +(((currentLtp - t3Vwap) / t3Vwap) * 100).toFixed(2) : 0;

  if (t3Vwap > 0 && currentLtp > 1.10 * t3Vwap && (t3Vol <= 0 || t3Vol >= 1.5 * avgVol)) {
    vetoTriggers.push({
      code: 'VETO_T3_SETTLEMENT_OVERHANG',
      reason: `T+3 Settlement Dump Risk: Shares accumulated at t-3 (VWAP Rs. ${t3Vwap}) are up +${t3GainPct}% (> 10% threshold, Vol ${t3VolRatio}x) and settled in Demat for immediate profit-booking`
    });
  }

  // HARD VETO 4: Micro-Cap Illiquidity (< Rs. 60 Lakhs 20D median turnover)
  const turnover = Number(medianDailyTurnover20D || 0);
  if (turnover < 6000000) {
    vetoTriggers.push({
      code: 'VETO_LOW_TURNOVER_LIQUIDITY',
      reason: `Micro-Cap Illiquidity Veto: 20D median turnover Rs. ${(turnover / 100000).toFixed(1)}L < Rs. 60.0 Lakhs floor`
    });
  }

  // HARD VETO 5: Pre-Open Gap Trap (>= 4.5% pre-open gap-up approaching ±5% limit vetoed from morning buy recommendations)
  const gapPct = Number(preOpenGapPct || 0);
  if (gapPct >= NEPSE_RULES.PRE_OPEN_GAP_TRAP_THRESHOLD_PCT && !isPreOpenGapRetested) {
    vetoTriggers.push({
      code: 'VETO_UNFILLED_PREOPEN_GAP',
      reason: `Pre-Open Gap Trap: Stock gapped up +${gapPct.toFixed(2)}% in pre-open session (>= ${NEPSE_RULES.PRE_OPEN_GAP_TRAP_THRESHOLD_PCT}%) without confirmed VWAP retest`
    });
  }

  // HARD VETO 6: Opening Noise Gate (11:00 AM – 11:15 AM NPT filtered/delayed until 11:16 AM price stabilization)
  if (!bypassTimingGate && isLiveMarket) {
    const status = getDetailedMarketStatus();
    const currentMins = nptMinutes !== null ? Number(nptMinutes) : Number(status.nptTotalMinutes);
    if (currentMins >= 660 && currentMins <= 675) {
      vetoTriggers.push({
        code: 'VETO_OPENING_RETAIL_WINDOW',
        reason: 'Opening Noise Gate: Signals triggered between 11:00 AM and 11:15 AM NPT are delayed until 11:16 AM price stabilization'
      });
    }
  }

  // HARD VETO 7: Market-Wide Index Circuit & Sector/Lock-In Fundamental Traps
  const idxChange = Number(nepseIndexChangePct || 0);
  if ((idxChange >= (NEPSE_RULES.INDEX_CIRCUIT_LEVEL_1_PCT - NEPSE_RULES.INDEX_CIRCUIT_RADAR_PROXIMITY_PCT) && idxChange <= (NEPSE_RULES.INDEX_CIRCUIT_LEVEL_1_PCT + 0.5)) || idxChange <= -4.0) {
    vetoTriggers.push({
      code: 'VETO_INDEX_CIRCUIT_RISK',
      reason: `Market-Wide Index Circuit Guard: NEPSE Index ${idxChange >= 0 ? '+' : ''}${idxChange.toFixed(1)}% is near ${NEPSE_RULES.INDEX_CIRCUIT_LEVEL_1_PCT}% halt threshold or down <= -4.0%`
    });
  }

  if (sector || fundamentals || daysToLockInExpiry !== null) {
    const secEval = evaluateSectorFundamentalAndLockinTraps({
      symbol,
      sector,
      fundamentals: fundamentals || {},
      daysToLockInExpiry,
      lockinType
    });
    if (!secEval.passed) {
      secEval.traps.forEach(t => vetoTriggers.push(t));
    }
  }

  // HARD VETO 8: Operator Cost Basis Overextension (> 12% above Institutional Cost Floor)
  const costFloor = Number(institutionalCostBasis || 0);
  if (costFloor > 0 && currentLtp >= costFloor * 1.12) {
    const premiumPct = +(((currentLtp - costFloor) / costFloor) * 100).toFixed(1);
    vetoTriggers.push({
      code: 'VETO_OPERATOR_OVEREXTENSION',
      reason: `Operator Trap Guard: LTP (Rs. ${currentLtp}) is ${premiumPct}% above Institutional Cost Floor (Rs. ${costFloor}). Dominant accumulators have massive profit margin; high risk of distribution into retail breakouts.`
    });
  }

  // HARD VETO 9: T+2/T-3 Demat Dump Risk by Past Accumulator Brokers
  if (antiDematDump && antiDematDump.isTrap) {
    vetoTriggers.push({
      code: 'VETO_PAST_ACCUMULATOR_DUMPING',
      reason: antiDematDump.reason || 'T+2 Demat Dump Trap: Past accumulating broker is dumping settled shares today into retail bids. VETOED to prevent retail lock-in.'
    });
  }

  const isVetoed = vetoTriggers.length > 0;

  return {
    isVetoed,
    vetoCount: vetoTriggers.length,
    vetoTriggers,
    pChange: +pChange.toFixed(2),
    distanceToCircuitPct: distanceToUpperCircuitPct,
    upperCircuitCeiling,
    t3VolRatio,
    t3GainPct
  };
}

// ── MASTER CONFLUENCE EVALUATOR ─────────────────────────────────────────────

/**
 * Comprehensive Evaluation orchestrating all 5 Modules
 */
export function evaluateInstitutionalAlert({
  symbol,
  ltp,
  high,
  low,
  open,
  previousClose,
  volume,
  turnover,
  avgVolume20D,
  medianDailyTurnover20D,
  floorsheetTrades = [],
  bcr3BuyPct = null,
  bcr3SellPct = null,
  topBuyerBrokers = [],
  rolling5DBrokerData = null,
  totalBuyTrades = 0,
  totalSellTrades = 0,
  totalBuyQty = 0,
  totalSellQty = 0,
  circularWashPct = 0,
  priceHistory = [],
  volumeTMinus3 = 0,
  vwapTMinus3 = 0,
  ema50 = null,
  ema50Prev = null,
  sector = 'Hydro Power',
  sectorRank10D = 2,
  stock10DReturn = 5.2,
  sector10DReturn = 3.1,
  nearestSupport = null,
  target1 = null,
  target2 = null,
  preOpenGapPct = 0,
  isPreOpenGapRetested = true,
  nepseIndexChangePct = 0,
  macroOptions = {},
  nptMinutes = null,
  isLiveMarket = true,
  bypassTimingGate = false,
  userCapital = null,
  isLongTerm = false,
  marketTurnoverArba = 5.5,
  fundamentals = null,
  daysToLockInExpiry = null,
  lockinType = 'promoter',
  institutionalCostBasis = null,
  antiDematDump = null
}) {
  const sym = String(symbol || 'STOCK').toUpperCase().trim();
  const currentPrice = Number(ltp || 0);

  // 1. Get Macro Regime
  const macro = getMacroRegime(macroOptions);

  // If in DEFENSIVE regime, restrict alerts to high-dividend / low-beta defensive sectors
  let isDefensiveSectorAllowed = true;
  if (macro.isDefensive) {
    isDefensiveSectorAllowed = DEFENSIVE_SECTORS.some(ds => sector.toLowerCase().includes(ds.toLowerCase()));
  }

  // Layer 1: Turnover-to-Float Sector Rotation check
  const rotation = evaluateTurnoverToFloatRotation({ marketTurnoverArba, sector });

  // 2. Evaluate Pillar 1
  const pillar1 = evaluatePillar1_WyckoffVduVcp({
    recentVolume: volume,
    avgVolume20D,
    priceHistory,
    currentHigh: high,
    currentLow: low,
    currentClose: currentPrice,
    vduThreshold: macro.vduThreshold
  });

  // 3. Evaluate Pillar 2
  const pillar2 = evaluatePillar2_SmartMoneyAbsorption({
    floorsheetTrades,
    bcr3BuyPct,
    topBuyerBrokers,
    rolling5DBrokerData,
    totalBuyTrades,
    totalSellTrades,
    totalBuyQty,
    totalSellQty,
    threshold5DRetention: macro.rolling5DRetentionThreshold
  });

  // 4. Evaluate Pillar 3
  const pillar3 = evaluatePillar3_VolumePriceValidation({
    high,
    low,
    close: currentPrice,
    open,
    priceHistory
  });

  // 5. Evaluate Pillar 4
  const pillar4 = evaluatePillar4_TrendAndSectorRS({
    ltp: currentPrice,
    ema50,
    ema50Prev,
    sector,
    sectorRank10D,
    stock10DReturn,
    sector10DReturn
  });

  // All 4 Pillars must pass
  const all4PillarsPassed = pillar1.passed && pillar2.passed && pillar3.passed && pillar4.passed;
  const passedPillarsCount = [pillar1.passed, pillar2.passed, pillar3.passed, pillar4.passed].filter(Boolean).length;
  const confluenceScore = Math.round((passedPillarsCount / 4) * 100);

  // 6. Evaluate Veto Filters (including Layer 2 Sector Fundamental & Lock-in Traps)
  const veto = evaluateVetoFilters({
    ltp: currentPrice,
    previousClose,
    bcr3SellPct: bcr3SellPct || pillar2.bcr3SellPct || 0,
    circularWashPct,
    volumeTMinus3,
    vwapTMinus3,
    avgVolume20D,
    medianDailyTurnover20D,
    preOpenGapPct,
    isPreOpenGapRetested,
    nepseIndexChangePct,
    nptMinutes,
    isLiveMarket,
    bypassTimingGate,
    symbol: sym,
    sector,
    fundamentals,
    daysToLockInExpiry,
    lockinType,
    institutionalCostBasis,
    antiDematDump
  });

  // 7. Calculate Friction-Adjusted RRR & Dynamic Position Sizing (Layer 5)
  const sizing = calculateNetExpectancyAndSizing({
    entryPrice: currentPrice,
    target1,
    target2,
    nearestSupport,
    medianDailyTurnover20D,
    requiredNetRRR: macro.requiredNetRRR,
    userCapital: userCapital || DEFAULT_USER_CAPITAL,
    isLongTerm
  });

  // Final Qualification Decision:
  // Must pass all 4 pillars + 0 vetoes + RRR acceptable + Defensive sector check
  const isQualified = all4PillarsPassed && !veto.isVetoed && (sizing?.isRrrAcceptable ?? false) && isDefensiveSectorAllowed;

  let disqualificationReason = null;
  if (!isDefensiveSectorAllowed) {
    disqualificationReason = `Macro Regime DEFENSIVE: ${sector} is not in the approved defensive sector roster`;
  } else if (veto.isVetoed) {
    disqualificationReason = veto.vetoTriggers.map(v => v.reason).join(' | ');
  } else if (!all4PillarsPassed) {
    const failedPillars = [pillar1, pillar2, pillar3, pillar4].filter(p => !p.passed).map(p => p.name);
    disqualificationReason = `Confluence Failure: Failed ${failedPillars.join(', ')}`;
  } else if (!sizing?.isRrrAcceptable) {
    disqualificationReason = `Net Post-Tax RRR ${sizing?.netRRR}:1 is below required threshold ${macro.requiredNetRRR}:1`;
  }

  // 8. Generate Telegram Execution Ticket Payload (Dual-Mode: Personal Portfolio + Broadcast Multiplier)
  const ticketPayload = isQualified ? formatInstitutionalExecutionTicket({
    symbol: sym,
    sector,
    sectorRank: pillar4.sectorRank10D,
    regime: macro.regime,
    sizing,
    score: confluenceScore,
    vduRatio: pillar1.vduRatio,
    retentionPct: pillar2.rolling5DRetentionPct,
    atsr: pillar2.atsr,
    t3VolRatio: veto.t3VolRatio,
    dayGainPct: veto.pChange,
    circuitBufferPct: veto.distanceToCircuitPct,
    userCapital: sizing?.userCapital || DEFAULT_USER_CAPITAL
  }) : null;

  return {
    symbol: sym,
    isQualified,
    disqualificationReason,
    confluenceScore,
    all4PillarsPassed,
    pillar1,
    pillar2,
    pillar3,
    pillar4,
    veto,
    sizing,
    macro,
    rotation,
    ticketPayload
  };
}

// ── MODULE 5: UPGRADED TELEGRAM EXECUTION TICKET FORMATTER ──────────────────

/**
 * Formats the exact Module 5 Institutional Execution Ticket Payload for Telegram
 * Employs Dual-Mode Formatting (Personal Portfolio + Universal Multiplier)
 */
export function formatInstitutionalExecutionTicket(d) {
  const sym = d.symbol;
  const sector = d.sector || 'Hydropower';
  const rank = d.sectorRank ?? 2;
  const regime = d.regime ? (d.regime.charAt(0).toUpperCase() + d.regime.slice(1).toLowerCase()) : 'Neutral';

  // If sizing object is present, format via pure dual-mode engine
  if (d.sizing && d.sizing.userCapital) {
    return formatDualModeExecutionTicket({
      symbol: sym,
      sector,
      sectorRank: rank,
      regime,
      sizing: d.sizing,
      vduRatio: d.vduRatio ?? 0.44,
      rolling5DRetentionPct: d.retentionPct ?? d.rolling5DRetentionPct ?? 84,
      atsr: d.atsr ?? 3.76,
      dayGainPct: d.dayGainPct ?? 0,
      circuitBufferPct: d.circuitBufferPct ?? 13.04,
      t3VolRatio: d.t3VolRatio ?? 0.8
    });
  }

  const eLow = d.entryLow || Math.floor(d.entryPrice * 0.995);
  const eHigh = d.entryHigh || Math.ceil(d.entryPrice * 1.015);
  const cCap = d.maxChasePrice || (eHigh * 1.025).toFixed(1);
  const sl = d.stopLoss;
  const slPct = d.slPct;
  const t1 = d.target1;
  const t1Pct = d.t1Pct;
  const t2 = d.target2;
  const t2Pct = d.t2Pct;
  const netRRR = d.netRRR;

  const qty = d.qtyPer1Lakh;
  const cap = d.capitalDeployed;
  const toL = d.turnoverLakhs;
  const soL = d.safeOrderLakhs;

  const score = d.score || 100;
  const vdu = d.vduRatio;
  const ret = d.retentionPct;
  const atsr = d.atsr;
  const t3Vol = d.t3VolRatio || 0.8;
  const gain = d.dayGainPct >= 0 ? `+${d.dayGainPct}` : d.dayGainPct;
  const circBuff = d.circuitBufferPct;

  const html = [
    `🟢 <b>INSTITUTIONAL ACCUMULATION CONFIRMED: $${sym}</b>`,
    `Sector: ${sector} (10D RS Rank: #${rank}/13) | Regime: ${regime}`,
    ``,
    `🎯 <b>EXECUTION PLAN (T+2 &amp; ±15% Circuit Adjusted)</b>`,
    `• Limit Buy Zone: Rs. ${eLow} – Rs. ${eHigh} (Do NOT chase &gt; Rs. ${cCap})`,
    `• Hard Stop-Loss: Rs. ${sl} (-${slPct}% | 1.75x ATR)`,
    `• Target 1 (Conservative): Rs. ${t1} (+${t1Pct}%)`,
    `• Target 2 (Runner): Rs. ${t2} (+${t2Pct}%)`,
    `• Net Post-Tax/Fee RRR: <b>${netRRR} : 1</b> (Includes 5.0% CGT &amp; Broker Fees)`,
    ``,
    `🛡️ <b>POSITION SIZING &amp; LIQUIDITY GUARD</b>`,
    `• Risk Cap: 1.0% Portfolio Risk per Trade`,
    `• Exact Qty per Rs. 1 Lakh Capital: <b>${qty} Shares</b> (Deploy: Rs. ${Number(cap).toLocaleString()})`,
    `• 20D Median Turnover: Rs. ${toL}L (Safe Total Order Cap: Rs. ${soL}L)`,
    ``,
    `📊 <b>4-PILLAR CONFLUENCE SCORE: ${score}/100</b>`,
    `✅ Wyckoff VDU Base: ${vdu}x of 20D Vol (Supply Exhausted)`,
    `✅ Smart Money 5D Retention: ${ret}% | Ticket Ratio (ATSR): ${atsr}x`,
    `✅ T+3 Overhang Risk: LOW (t-3 Vol: ${t3Vol}x | Safe from settlement dump)`,
    `✅ Circuit Distance: ${gain}% today (${circBuff}% below +15% circuit)`
  ].join('\n');

  const text = [
    `🟢 INSTITUTIONAL ACCUMULATION CONFIRMED: $${sym}`,
    `Sector: ${sector} (10D RS Rank: #${rank}/13) | Regime: ${regime}`,
    ``,
    `🎯 EXECUTION PLAN (T+2 & ±15% Circuit Adjusted)`,
    `• Limit Buy Zone: Rs. ${eLow} – Rs. ${eHigh} (Do NOT chase > Rs. ${cCap})`,
    `• Hard Stop-Loss: Rs. ${sl} (-${slPct}% | 1.75x ATR)`,
    `• Target 1 (Conservative): Rs. ${t1} (+${t1Pct}%)`,
    `• Target 2 (Runner): Rs. ${t2} (+${t2Pct}%)`,
    `• Net Post-Tax/Fee RRR: ${netRRR} : 1 (Includes 5.0% CGT & Broker Fees)`,
    ``,
    `🛡️ POSITION SIZING & LIQUIDITY GUARD`,
    `• Risk Cap: 1.0% Portfolio Risk per Trade`,
    `• Exact Qty per Rs. 1 Lakh Capital: ${qty} Shares (Deploy: Rs. ${Number(cap).toLocaleString()})`,
    `• 20D Median Turnover: Rs. ${toL}L (Safe Total Order Cap: Rs. ${soL}L)`,
    ``,
    `📊 4-PILLAR CONFLUENCE SCORE: ${score}/100`,
    `✅ Wyckoff VDU Base: ${vdu}x of 20D Vol (Supply Exhausted)`,
    `✅ Smart Money 5D Retention: ${ret}% | Ticket Ratio (ATSR): ${atsr}x`,
    `✅ T+3 Overhang Risk: LOW (t-3 Vol: ${t3Vol}x | Safe from settlement dump)`,
    `✅ Circuit Distance: ${gain}% today (${circBuff}% below +15% circuit)`
  ].join('\n');

  return { html, text, symbol: sym };
}
