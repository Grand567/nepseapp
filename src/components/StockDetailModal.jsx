import React, { useState, useMemo, useEffect, useRef, useCallback, lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronLeft, X, Layers, CheckCircle2, TrendingUp, TrendingDown,
  Activity, Zap, BookOpen, Users, LineChart, PieChart, BarChart2,
  Shield, Calculator as CalcIcon, BrainCircuit, Star, Download, Crown,
  Calendar, Filter, ArrowUpRight, ArrowDownRight, RefreshCw, AlertCircle, AlertTriangle,
  Target, Flame, Award, Crosshair, ArrowRight, Bell, Sparkles
} from 'lucide-react';
import ShareHubChart from './ShareHubChart';
const AdvancedChartModal = lazy(() => import('./AdvancedChartModal'));
import BreakoutAlertDialog from './BreakoutAlertDialog';
const StockInformationHubModal = lazy(() => import('./StockInformationHubModal'));
import SessionFreshnessBadge from './SessionFreshnessBadge.jsx';
import { getWatchlistAlertConfig, calculateStockRvol } from '../utils/watchlistAlerts';
import { calculatePivotPoints, calculateFibonacci, calculateRSI, calculateMACD, calculateBollingerBands, calculateEMA, calculateSMA } from '../utils/indicators';
import { getPeerStocks } from '../utils/calculations';
import { calculateBuyDetails, calculateSellDetails } from '../utils/calculations';
import {
  calculateGrahamIntrinsicValue,
  calculateInterestAdjustedGrahamValue,
  calculatePeterLynchMetrics,
  evaluateNrbRegulatorySafety,
  classifyActionZone,
  calculateVolumeZScore,
  calculateCompositeTechnicalScore,
  calculateATR,
  calculateRiskRewardRatio,
  calculateMultiHorizonTargets
} from '../utils/quantEngine';
import {
  fetchStockFundamentals,
  fetchAvailableTradingDates,
  fetchRealPriceHistory,
  fetchRealFloorsheet,
  fetchRealBrokerAnalysis,
  fetchMarketDepth,
  fetchDividendHistory,
  fetchCompareStocks,
  fetchLiveStockQuote,
  getLatestTradingDateStr,
  getCachedRealPriceHistory,
  getCachedRealBrokerAnalysis,
  getCachedRealFloorsheet,
  getCachedStockFundamentals,
  getProxyBase,
  getLastDataUpdateTime,
  subscribeToFloorsheetStream
} from '../utils/liveData';
import { useTodayLiveTickStream } from '../utils/localLedgerManager';
import { fetchStockSnapshot, getSnapshotCache } from '../services/stockSnapshot';
import { fetchNepseIntradayGraph, fetchCompanyQuarterlyReports, fetchMarketNews } from '../utils/servicesApi';
import { getCorporateAlertForSymbol } from '../services/merolaganiNewsService.js';
import { getDetailedMarketStatus, formatNptDateIso, isMarketOpen, latestTradingSession, getAppNow } from '../utils/nepseCalendar';
import { triggerHaptic } from '../utils/haptics';
import LoadingShimmerBar from './LoadingShimmerBar';
import { exportStockFloorsheet, exportStockPriceHistory, BULK_DEAL_MIN_QTY, BULK_DEAL_MIN_AMOUNT } from '../utils/floorsheetExport';
import { analyzeStockWithAi, generateOfflineStockReport } from '../services/aiService';
import { runOneDayPriceSelfCheck } from '../utils/systemMonitoring.js';
import { useBackHandler, useNavigation } from '../context/NavigationContext';
import { ErrorBoundary } from './ErrorBoundary';
import { DividendHistoryPanel } from './DividendHistoryPanel';
import { toggleWatchlist, isWatched } from '../utils/watchlist';
import { generateEntryExitPlan } from '../utils/setupAnalyzer';
import { isActionableBuySignal } from '../utils/guruEngine';
import { NEPSE_RULES, getCircuitLimits } from '../utils/nepseRules.js';
import {
  SNIPER_STOCK_TAB_IDS,
  getSniperFocusMode,
  setSniperFocusMode,
  SNIPER_MODE_EVENT,
} from '../utils/sniperModePreference.js';
import { FundamentalValuationCard } from './analyzer/FundamentalValuationCard';
import { getSectorBenchmark } from '../utils/fundamentals';
import { adjustPricesForCorporateActions } from '../utils/priceAdjustment';
import { mergeSseQuoteTick, reconcileDisplayQuote } from '../utils/quoteReconciler';
import { SignalTrackRecord } from './analyzer/SignalTrackRecord';
import { recordSignal } from '../services/signalTracker';
import { BookClosureAlert } from './BookClosureAlert';
import { buildBookClosureAlert } from '../utils/bookClosureTracker';
import { getScripEarningsContext } from '../utils/earningsCalendar';
import { BrokerFootprintCard } from './analyzer/BrokerFootprintCard';
import { calculateMultiSessionBrokerFootprint } from '../utils/accumulationDistributionEngine.ts';

import {
  calculateBrokerConcentration,
  getBrokerName,
  formatBrokerAmount
} from '../utils/accumulationDistributionEngine';
import { calculateMultiDayDiagnostics, buildDailyHistoryFromStockData } from '../utils/microstructureEngine';
import { calculateStockSignals } from '../utils/stockSignals';
import { calculateStockMetrics, computeCalendarPeriodReturn, formatNprMoney } from '../utils/stockMetrics';
import {
  evaluateOrderFlowVeto,
  evaluateOperatorOffloadWarning,
  computeTopBrokerSideVwap,
  resolveCumulativeSessionCount,
  computeCanonicalDailyInstNetFlow
} from '../utils/sharedBrokerAggregationEngine';
import { getCumulativeBrokerData } from '../utils/historyCache';
import StockSignalsCard from './StockSignalsCard';
import StockFundamentalsTab from './StockFundamentalsTab';
const StockBrokerAnalysisTab = lazy(() => import('./StockBrokerAnalysisTab'));
import BrokerDominanceTab from './BrokerDominanceTab';
import TechnicalEdgeTab from './TechnicalEdgeTab';
import { SessionDateDropdown } from './SessionDateDropdown';
import StockRightShareCard from './StockRightShareCard';
import StockSeasonalityCard from './StockSeasonalityCard';
import StockReportsAnnouncementsCard from './StockReportsAnnouncementsCard';
import StockTechnicalGaugeCard from './StockTechnicalGaugeCard';
import StockYanAnalyticsCard from './StockYanAnalyticsCard';
import StockTradersZoneStrip from './StockTradersZoneStrip';
import { BrokerSmartMoneyCard } from './stock/BrokerSmartMoneyCard';
import MarketDepthDecisionDesk from './stock/MarketDepthDecisionDesk';
import { isLockInSupplyCliffTrap } from '../utils/scanners';
import { evaluateFiveGateBuyChecklist } from '../utils/stockDecisionChecklist';
import { AiGuruQuantitativeCard } from './AiGuruQuantitativeCard';
import { runAiQuantitativeAssessment } from '../services/aiGuru/runAiQuantitativeAssessment';



const fmt = n => (n == null || isNaN(n)) ? '—' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const fmtCr = n => {
  if (n == null || isNaN(n) || n === 0) return '—';
  if (n >= 1000000000) return `Rs. ${(n / 1000000000).toFixed(2)}B`;
  if (n >= 10000000) return `Rs. ${(n / 10000000).toFixed(2)}Cr`;
  if (n >= 100000) return `Rs. ${(n / 100000).toFixed(2)}L`;
  return `Rs. ${fmt(n)}`;
};
const getSignedNetQty = (row) => (row?.netQty !== undefined ? Number(row.netQty) : (Number(row?.buyQty || 0) - Number(row?.sellQty || 0)));

function StockEntryExitCard({ entryExitPlan, d, isPrimePick, onOpenAnalyzer, onOpenAlert, onOpenAgent, currentRvol, loading = false }) {
  if (loading && (!entryExitPlan || entryExitPlan.supported === false)) {
    return (
      <div style={{
        background: 'linear-gradient(135deg, rgba(21, 25, 34, 0.98), rgba(15, 23, 42, 0.98))',
        border: '1px solid rgba(59, 130, 246, 0.25)',
        borderRadius: 16,
        padding: '16px 18px',
        marginBottom: 14,
        position: 'relative',
        overflow: 'hidden'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <div style={{
            width: 32, height: 32, borderRadius: 10,
            background: 'rgba(59, 130, 246, 0.15)',
            border: '1px solid rgba(59, 130, 246, 0.3)',
            display: 'flex', alignItems: 'center', justifyContent: 'center'
          }}>
            <Target style={{ width: 16, height: 16, color: '#60a5fa' }} />
          </div>
          <div>
            <div style={{ fontSize: 13, fontWeight: 900, color: '#ffffff', letterSpacing: '-0.01em' }}>
              Entry & Risk Management Plan
            </div>
            <div style={{ fontSize: 12, color: '#94a3b8' }}>
              Synchronizing with Quantitative Execution Engine...
            </div>
          </div>
        </div>
        <div style={{ fontSize: 12, color: '#94a3b8', lineHeight: 1.5, padding: '10px 0' }}>
          Loading genuine historical candle history and computing verified support, resistance, and swing targets...
        </div>
      </div>
    );
  }

  if (!entryExitPlan || entryExitPlan.supported === false) {
    return (
      <div style={{
        background: 'linear-gradient(135deg, rgba(21, 25, 34, 0.98), rgba(15, 23, 42, 0.98))',
        border: '1px solid rgba(255, 255, 255, 0.1)',
        borderRadius: 16,
        padding: '16px 18px',
        marginBottom: 14,
        position: 'relative',
        overflow: 'hidden'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          <div style={{
            width: 32, height: 32, borderRadius: 10,
            background: 'rgba(255, 255, 255, 0.05)',
            border: '1px solid rgba(255, 255, 255, 0.1)',
            display: 'flex', alignItems: 'center', justifyContent: 'center'
          }}>
            <Target style={{ width: 16, height: 16, color: '#94a3b8' }} />
          </div>
          <div>
            <div style={{ fontSize: 13, fontWeight: 900, color: '#ffffff', letterSpacing: '-0.01em' }}>
              Entry & Risk Management Plan
            </div>
            <div style={{ fontSize: 12, color: '#94a3b8' }}>
              Synchronized with Entry/Exit Analyzer Engine
            </div>
          </div>
        </div>
        <div style={{ fontSize: 12, color: '#64748b', lineHeight: 1.5, padding: '10px 0' }}>
          Insufficient trading history (requires minimum 20 sessions) to generate quantitative risk models, targets, and analog backtests for this asset.
        </div>
      </div>
    );
  }

  const ltp = Number(d?.ltp || entryExitPlan.ltp || 0) || 0;
  const rawSetupScore = Math.round(entryExitPlan.setupScore != null ? entryExitPlan.setupScore : (entryExitPlan.combinedScore != null ? entryExitPlan.combinedScore : 0));
  const verdict = entryExitPlan.verdict || 'HOLD / WAIT';
  const verdictUpper = String(verdict).toUpperCase();
  const isExtremeValuation = verdictUpper.includes('EXTREME VALUATION') || verdictUpper.includes('ELEVATED VALUATION') || verdictUpper.includes('AVOID CHASING');
  const isLossMaking = verdictUpper.includes('OPERATING LOSS') || entryExitPlan?.riskGate?.isLossMaking;
  const isLowLiquidity = verdictUpper.includes('LOW LIQUIDITY') || Boolean(entryExitPlan?.riskGate?.isLowLiquidity || entryExitPlan?.riskGate?.isLowLiquidityGate);
  const isBull = (verdictUpper.includes('BUY') || verdictUpper.includes('ACCUMULATE') || verdictUpper.includes('STRONG ENTRY') || verdictUpper.includes('HIGH-CONVICTION')) && !verdictUpper.startsWith('HOLD') && !verdictUpper.startsWith('REDUCE') && !verdictUpper.startsWith('NO TRADE') && !verdictUpper.startsWith('EXIT');
  const isAvoid = (verdictUpper.startsWith('NO TRADE') || verdictUpper.startsWith('REDUCE') || verdictUpper.startsWith('EXIT') || (verdictUpper.startsWith('AVOID') && !verdictUpper.startsWith('HOLD')) || rawSetupScore < 40) && !isExtremeValuation;
  const setupScore = isAvoid ? Math.min(45, rawSetupScore) : rawSetupScore;
  const isHoldWait = !isBull && !isAvoid;

  const entryLow = entryExitPlan.levels?.entryZone?.min || entryExitPlan.levels?.entryZone?.low || null;
  const entryHigh = entryExitPlan.levels?.entryZone?.max || entryExitPlan.levels?.entryZone?.high || null;
  const boPivot = entryExitPlan?.levels?.breakoutPivot || entryExitPlan?.levels?.breakoutZone?.low || null;
  const boChaseCap = entryExitPlan?.levels?.chaseCap || entryExitPlan?.levels?.breakoutZone?.high || null;
  const pbLow = entryExitPlan?.levels?.pullbackZone?.low || null;
  const pbHigh = entryExitPlan?.levels?.pullbackZone?.high || null;
  const isAbovePivot = boPivot != null && ltp >= Number(boPivot);
  const isBreakoutAboveLtp = entryLow != null && Number(entryLow) > ltp * 1.015;
  const verdictColor = isBull ? '#10B981' : isAvoid ? '#F43F5E' : '#F59E0B';
  const verdictBg = isBull ? 'rgba(16, 185, 129, 0.12)' : isAvoid ? 'rgba(244, 63, 94, 0.12)' : 'rgba(245, 158, 11, 0.12)';
  const verdictBorder = isBull ? 'rgba(16, 185, 129, 0.35)' : isAvoid ? 'rgba(244, 63, 94, 0.35)' : 'rgba(245, 158, 11, 0.35)';

  const t1Price = entryExitPlan.levels?.target1?.price || null;
  const t2Price = entryExitPlan.levels?.target2?.price || null;
  const slPrice = entryExitPlan.levels?.stopLoss?.price || null;

  const t1GrossPct = (t1Price != null && ltp > 0) ? +(((Number(t1Price) - ltp) / ltp) * 100).toFixed(1) : null;
  const t2GrossPct = (t2Price != null && ltp > 0) ? +(((Number(t2Price) - ltp) / ltp) * 100).toFixed(1) : null;
  const slPct = (slPrice != null && ltp > 0) ? +(((ltp - Number(slPrice)) / ltp) * 100).toFixed(1) : null;

  const t1NetPct = entryExitPlan.levels?.target1?.netReturnPct != null
    ? entryExitPlan.levels.target1.netReturnPct
    : (t1GrossPct != null && t1GrossPct > 0.73 ? +((t1GrossPct - 0.73) * 0.95).toFixed(1) : t1GrossPct);
  const t2NetPct = entryExitPlan.levels?.target2?.netReturnPct != null
    ? entryExitPlan.levels.target2.netReturnPct
    : (t2GrossPct != null && t2GrossPct > 0.73 ? +((t2GrossPct - 0.73) * 0.95).toFixed(1) : t2GrossPct);

  const rrr1 = entryExitPlan.levels?.rrr1 != null
    ? entryExitPlan.levels.rrr1
    : (t1Price != null && slPrice != null && ltp > 0 && (ltp - Number(slPrice)) > 0
      ? +((Number(t1Price) - ltp) / (ltp - Number(slPrice))).toFixed(2)
      : null);
  const winRate = entryExitPlan.analogResult?.stats?.winRate ?? entryExitPlan.winRate;
  const sampleSize = entryExitPlan.analogResult?.stats?.sampleSize ?? entryExitPlan.analogCount ?? 0;
  const rvol = currentRvol != null ? currentRvol : (entryExitPlan.volume?.rvol ?? entryExitPlan.technical?.volume?.rvol ?? (d?.volume && d?.avgVolume20D ? +(d.volume / d.avgVolume20D).toFixed(2) : null));
  const rvolHurdle = Number(entryExitPlan?.festivalSeason?.rvolThreshold || 1.5);

  return (
    <div style={{
      background: 'linear-gradient(135deg, rgba(21, 25, 34, 0.98), rgba(15, 23, 42, 0.98))',
      border: isPrimePick ? '1.5px solid rgba(16, 185, 129, 0.45)' : isAvoid ? '1.5px solid rgba(244, 63, 94, 0.35)' : isHoldWait ? '1.5px solid rgba(245, 158, 11, 0.35)' : '1px solid rgba(59, 130, 246, 0.3)',
      borderRadius: 16,
      padding: '16px 18px',
      marginBottom: 14,
      boxShadow: isPrimePick ? '0 10px 25px rgba(0,0,0,0.4), 0 0 20px rgba(16, 185, 129, 0.1)' : '0 8px 20px rgba(0,0,0,0.3)',
      position: 'relative',
      overflow: 'hidden'
    }}>
      {/* Header with Badges */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{
            width: 32, height: 32, borderRadius: 10,
            background: isAvoid ? 'rgba(244, 63, 94, 0.15)' : isHoldWait ? 'rgba(245, 158, 11, 0.15)' : 'rgba(59, 130, 246, 0.15)',
            border: isAvoid ? '1px solid rgba(244, 63, 94, 0.3)' : isHoldWait ? '1px solid rgba(245, 158, 11, 0.3)' : '1px solid rgba(59, 130, 246, 0.3)',
            display: 'flex', alignItems: 'center', justifyContent: 'center'
          }}>
            <Target style={{ width: 16, height: 16, color: isAvoid ? '#f43f5e' : isHoldWait ? '#fbbf24' : '#60a5fa' }} />
          </div>
          <div>
            <div style={{ fontSize: 13, fontWeight: 900, color: '#ffffff', letterSpacing: '-0.01em' }}>
              Entry & Risk Management Plan
            </div>
            <div style={{ fontSize: 12, color: '#94a3b8' }}>
              Synchronized with Entry/Exit Analyzer Engine
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          {isPrimePick && !isAvoid && (
            <span style={{
              background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.25), rgba(5, 150, 105, 0.2))',
              border: '1px solid rgba(16, 185, 129, 0.4)',
              borderRadius: 20,
              padding: '3px 10px',
              fontSize: 12,
              color: '#34d399',
              fontWeight: 800,
              display: 'flex',
              alignItems: 'center',
              gap: 4
            }}>
              🏆 {entryExitPlan.isPostMarketVerified ? "Tomorrow's Day Prime Pick" : (entryExitPlan.sessionContext === 'PRE_OPEN' ? "Today's Pre-Open Prime Pick" : "Today's Day Prime Pick")}
            </span>
          )}
          <span style={{
            background: verdictBg,
            border: `1px solid ${verdictBorder}`,
            borderRadius: 20,
            padding: '3px 10px',
            fontSize: 12,
            color: verdictColor,
            fontWeight: 800
          }}>
            {verdict}
          </span>
          <span style={{
            background: isAvoid ? 'rgba(244, 63, 94, 0.12)' : isHoldWait ? 'rgba(245, 158, 11, 0.12)' : 'rgba(255, 255, 255, 0.05)',
            border: isAvoid ? '1px solid rgba(244, 63, 94, 0.25)' : isHoldWait ? '1px solid rgba(245, 158, 11, 0.25)' : '1px solid rgba(255, 255, 255, 0.1)',
            borderRadius: 20,
            padding: '3px 9px',
            fontSize: 12,
            color: isAvoid ? '#fca5a5' : isHoldWait ? '#fde68a' : '#ffffff',
            fontWeight: 800
          }}>
            Setup Quality: {setupScore}/100
          </span>
        </div>
      </div>

      {/* Quantitative Setup Tier Badge (Historical win rate shown only when live walk-forward telemetry is attached) */}
      {(() => {
        const stats = entryExitPlan?.historicalStats || entryExitPlan?.analogResult?.stats || null;
        let bucketLabel = '<50 Low Conviction';
        let bucketColor = '#f87171';
        let bucketBg = 'rgba(239, 68, 68, 0.08)';
        let bucketBorder = 'rgba(239, 68, 68, 0.25)';
        let edgeText = 'Low conviction setup: await stronger confluence before sizing.';

        if (setupScore >= 85) {
          bucketLabel = '85–100 Elite Setup';
          bucketColor = '#34d399';
          bucketBg = 'rgba(16, 185, 129, 0.1)';
          bucketBorder = 'rgba(16, 185, 129, 0.35)';
          edgeText = 'High structural & institutional score alignment; verify empirical stats in Signal Track Record.';
        } else if (setupScore >= 70) {
          bucketLabel = '70–84 Strong Setup';
          bucketColor = '#60a5fa';
          bucketBg = 'rgba(59, 130, 246, 0.1)';
          bucketBorder = 'rgba(59, 130, 246, 0.35)';
          edgeText = 'Strong quantitative setup criteria met; respect stop-loss and position risk limits.';
        } else if (setupScore >= 50) {
          bucketLabel = '50–69 Moderate Setup';
          bucketColor = '#fbbf24';
          bucketBg = 'rgba(245, 158, 11, 0.1)';
          bucketBorder = 'rgba(245, 158, 11, 0.3)';
          edgeText = 'Moderate setup alignment: requires strict adherence to stop-loss.';
        }

        const rawLiveWr = stats?.winRatePct ?? stats?.winRate;
        const rawLiveAvg = stats?.avgReturnPct ?? stats?.avgReturn;
        const liveWinRate = rawLiveWr != null ? `${Number(rawLiveWr).toFixed(1)}%` : null;
        const liveAvgGain = rawLiveAvg != null ? `${Number(rawLiveAvg) >= 0 ? '+' : ''}${Number(rawLiveAvg).toFixed(1)}%` : null;

        return (
          <div style={{
            background: bucketBg,
            border: `1px solid ${bucketBorder}`,
            borderRadius: 10,
            padding: '8px 12px',
            marginBottom: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 4
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 800, color: bucketColor }}>
                📊 Quantitative Tier ({bucketLabel})
              </span>
              <span style={{ fontSize: 12, fontWeight: 700, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                {liveWinRate ? (
                  <>Win Rate: <strong style={{ color: bucketColor }}>{liveWinRate}</strong>{liveAvgGain ? <> • Avg Return: <strong style={{ color: bucketColor }}>{liveAvgGain}</strong></> : null}</>
                ) : (
                  <span style={{ color: '#94a3b8' }}>Walk-Forward Reliability: Sync backend track record</span>
                )}
              </span>
            </div>
            <div style={{ fontSize: 12, color: '#94a3b8', lineHeight: 1.4 }}>
              {edgeText} Point-in-time forward backtest without lookahead bias.
            </div>
          </div>
        );
      })()}

      {/* 4-Box Key Execution Levels Grid */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
        gap: 8,
        background: 'rgba(0, 0, 0, 0.3)',
        padding: 10,
        borderRadius: 12,
        border: '1px solid rgba(255, 255, 255, 0.05)',
        marginBottom: 10
      }}>
        {/* Box 1: Stance / Buy Zone (Dual Pullback & Breakout Support) */}
        {(() => {
          if (isAvoid) {
            return (
              <div style={{ background: isLowLiquidity ? 'rgba(245, 158, 11, 0.08)' : 'rgba(244, 63, 94, 0.08)', borderRadius: 8, padding: '6px 8px', border: isLowLiquidity ? '1px solid rgba(245, 158, 11, 0.25)' : '1px solid rgba(244, 63, 94, 0.25)' }}>
                <div style={{ fontSize: 12, color: isLowLiquidity ? '#fbbf24' : '#f87171', fontWeight: 800, textTransform: 'uppercase' }}>Action / Stance</div>
                <div style={{ fontSize: 13, fontWeight: 900, color: isLowLiquidity ? '#fbbf24' : '#f43f5e', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                  {isLowLiquidity ? 'NO FRESH ENTRY' : 'NO BUY ZONE'}
                </div>
                <div style={{ fontSize: 12, color: isLowLiquidity ? '#fde68a' : '#fca5a5', marginTop: 1 }}>
                  {isLowLiquidity ? 'Low Liquidity Gate (< Rs. 60L) • Stand Aside' : 'High Trap / Breakdown Risk • Stand Aside'}
                </div>
                <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 3 }}>Overhead Pivot: Rs. {fmt(boPivot)}</div>
              </div>
            );
          }

          if (isExtremeValuation) {
            return (
              <div style={{ background: 'rgba(245, 158, 11, 0.08)', borderRadius: 8, padding: '6px 8px', border: '1px solid rgba(245, 158, 11, 0.25)' }}>
                <div style={{ fontSize: 12, color: '#fbbf24', fontWeight: 800, textTransform: 'uppercase' }}>Action / Stance</div>
                <div style={{ fontSize: 13, fontWeight: 900, color: '#fbbf24', fontFamily: 'var(--font-mono)', marginTop: 2 }}>HOLD / DO NOT CHASE</div>
                <div style={{ fontSize: 12, color: '#fde68a', marginTop: 1 }}>Elevated Multiple • Protect Unrealized Gains</div>
                <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 3 }}>Structural Floor: Rs. {fmt(pbLow)}</div>
              </div>
            );
          }

          if (isAbovePivot) {
            return (
              <div style={{ background: 'rgba(16, 185, 129, 0.08)', borderRadius: 8, padding: '6px 8px', border: '1px solid rgba(16, 185, 129, 0.25)' }}>
                <div style={{ fontSize: 12, color: '#34d399', fontWeight: 800, textTransform: 'uppercase' }}>Active Breakout Zone</div>
                <div style={{ fontSize: 13, fontWeight: 900, color: '#10B981', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                  Rs. {fmt(boPivot)} – {fmt(boChaseCap)}
                </div>
                <div style={{ fontSize: 12, color: '#6ee7b7', marginTop: 1 }}>
                  Cleared Pivot Rs. {fmt(boPivot)} • Chase Cap: Rs. {fmt(boChaseCap)}
                </div>
                <div style={{ fontSize: 12, color: '#38bdf8', marginTop: 3, fontWeight: 700 }}>
                  Pullback Support Floor: Rs. {fmt(pbLow)} – {fmt(pbHigh)}
                </div>
              </div>
            );
          }

          return (
            <div style={{ background: 'rgba(56, 189, 248, 0.06)', borderRadius: 8, padding: '6px 8px', border: '1px solid rgba(56, 189, 248, 0.2)' }}>
              <div style={{ fontSize: 12, color: '#38bdf8', fontWeight: 800, textTransform: 'uppercase' }}>Pullback Dip Zone</div>
              <div style={{ fontSize: 13, fontWeight: 900, color: '#38bdf8', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                Rs. {fmt(pbLow)} – {fmt(pbHigh)}
              </div>
              <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 1 }}>
                Dip entry near 20-EMA / Support base
              </div>
              <div style={{ fontSize: 12, color: '#a78bfa', marginTop: 3, fontWeight: 700 }}>
                Breakout Pivot: &gt; Rs. {fmt(boPivot)} (Chase cap: Rs. {fmt(boChaseCap)})
              </div>
            </div>
          );
        })()}


        {/* Box 2: Target 1 / Swing Reference */}
        <div>
          <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 700, textTransform: 'uppercase' }}>
            {isExtremeValuation ? 'Target 1 (Trailing Target)' : isAvoid ? 'Target 1 (1.5R Reference)' : isHoldWait ? 'Target 1 (Post-Trigger 1.5R)' : 'Target 1 (Swing 1.5R)'}
          </div>
          <div style={{
            fontSize: 13,
            fontWeight: 800,
            color: isAvoid ? '#cbd5e1' : isHoldWait ? '#a7f3d0' : '#34d399',
            fontFamily: 'var(--font-mono)',
            marginTop: 2
          }}>
            {t1Price != null ? `Rs. ${fmt(t1Price)}${t1GrossPct != null ? ` (${t1GrossPct >= 0 ? '+' : ''}${t1GrossPct}% gross)` : ''}` : '—'}
          </div>
          <div style={{ fontSize: 12, fontWeight: 700, color: isAvoid ? '#94a3b8' : '#34d399', marginTop: 1 }}>
            {t1NetPct != null ? (
              <>Net: {t1NetPct >= 0 ? '+' : ''}{t1NetPct}% <span style={{ fontSize: 11, color: '#64748b', fontWeight: 400 }}>(-5.0% ST CGT+fees)</span></>
            ) : (
              <span style={{ color: '#64748b', fontSize: 12 }}>—</span>
            )}
          </div>
        </div>

        {/* Box 3: Target 2 / Extension Reference */}
        <div>
          <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 700, textTransform: 'uppercase' }}>
            {isAvoid ? 'Target 2 (3.0R Extension)' : isExtremeValuation ? 'Target 2 (Resistance Ceiling)' : isHoldWait ? 'Target 2 (Post-Trigger 3.0R)' : 'Target 2 (Runner 3.0R)'}
          </div>
          <div style={{
            fontSize: 13,
            fontWeight: 800,
            color: isAvoid ? '#94a3b8' : '#a78bfa',
            fontFamily: 'var(--font-mono)',
            marginTop: 2
          }}>
            {t2Price != null ? `Rs. ${fmt(t2Price)}${t2GrossPct != null ? ` (${t2GrossPct >= 0 ? '+' : ''}${t2GrossPct}% gross)` : ''}` : '—'}
          </div>
          <div style={{ fontSize: 12, fontWeight: 700, color: isAvoid ? '#64748b' : '#c084fc', marginTop: 1 }}>
            {t2NetPct != null ? (
              <>Net: {t2NetPct >= 0 ? '+' : ''}{t2NetPct}% <span style={{ fontSize: 11, color: '#64748b', fontWeight: 400 }}>(-5.0% ST CGT+fees)</span></>
            ) : (
              <span style={{ color: '#64748b', fontSize: 12 }}>—</span>
            )}
          </div>
        </div>

        {/* Box 4: Structural Invalidation / Stop */}
        <div>
          <div style={{ fontSize: 12, color: isAvoid ? '#f87171' : isExtremeValuation ? '#fbbf24' : '#94a3b8', fontWeight: 700, textTransform: 'uppercase' }}>
            {isExtremeValuation ? 'Trailing Stop (Floor)' : isAvoid ? 'Cut-Loss Floor (Exit)' : 'Stop Loss (Structural)'}
          </div>
          <div style={{ fontSize: 13, fontWeight: 800, color: isExtremeValuation ? '#fbbf24' : '#f87171', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
            {slPrice != null ? `Rs. ${fmt(slPrice)}${slPct != null ? ` (-${slPct}%)` : ''}` : '—'}
          </div>
          <div style={{ fontSize: 12, color: isAvoid ? '#fca5a5' : isExtremeValuation ? '#fde68a' : '#64748b', marginTop: 1 }}>
            {isExtremeValuation ? 'Protect capital if holding' : isAvoid ? 'Protect capital if holding' : 'Invalidation Point'}
          </div>
        </div>
      </div>

      {/* Extreme Valuation Alert Box */}
      {isExtremeValuation && (
        <div style={{
          background: 'rgba(245, 158, 11, 0.08)',
          border: '1px solid rgba(245, 158, 11, 0.25)',
          borderRadius: 10,
          padding: '8px 12px',
          marginBottom: 10,
          fontSize: 12,
          color: '#fde68a',
          display: 'flex',
          alignItems: 'flex-start',
          gap: 8,
          lineHeight: 1.45
        }}>
          <AlertTriangle style={{ width: 15, height: 15, color: '#f59e0b', flexShrink: 0, marginTop: 1 }} />
          <div>
            <span style={{ fontWeight: 800, color: '#f59e0b' }}>Valuation Prudence Alert: </span>
            {setupScore < 50
              ? `This asset exhibits weak technical structure (Score: ${setupScore}/100) alongside elevated valuation multiples (${entryExitPlan?.riskGate?.warning || 'High multiple contraction risk'}). Existing holders should maintain defensive stop at Rs. ${slPrice}. Fresh buy capital should NOT initiate long positions at current levels.`
              : `This asset trades at an elevated valuation multiple (${entryExitPlan?.riskGate?.warning || 'High multiple contraction risk'}). Existing holders should trail stop loss at Rs. ${slPrice}. Fresh buy capital should NOT chase extended moves at current pivots.`}
          </div>
        </div>
      )}

      {/* Avoid Warning Alert Box */}
      {isAvoid && !isExtremeValuation && (
        <div style={{
          background: 'rgba(244, 63, 94, 0.08)',
          border: '1px solid rgba(244, 63, 94, 0.25)',
          borderRadius: 10,
          padding: '8px 12px',
          marginBottom: 10,
          fontSize: 12,
          color: '#fca5a5',
          display: 'flex',
          alignItems: 'flex-start',
          gap: 8,
          lineHeight: 1.45
        }}>
          <AlertTriangle style={{ width: 15, height: 15, color: '#f43f5e', flexShrink: 0, marginTop: 1 }} />
          <div>
            <span style={{ fontWeight: 800, color: '#f43f5e' }}>Capital Protection Alert: </span>
            {entryExitPlan?.riskGate?.isInstitutionalDumping ? (
              <>Institutional Distribution Warning: Top brokers are net distributing inventory ({entryExitPlan?.riskGate?.warning || 'Heavy broker offloading detected'}). Despite a technical setup score of {setupScore}/100, fresh buy positions should be avoided to prevent getting trapped in institutional supply.</>
            ) : isLowLiquidity ? (
              <>Liquidity Gate Active: 20-day median turnover is below the Rs. 60L institutional liquidity floor ({verdict}). Thin sustained turnover increases slippage and exit friction — stand aside on fresh entries until liquidity expands (Score: {setupScore}/100{winRate != null ? `, Analog Win Rate: ${winRate}%` : ''}).</>
            ) : entryExitPlan?.riskGate?.isCircuitTrap ? (
              <>Circuit Ceiling Trap: Asset is within proximity of the daily circuit ceiling. Upside is mechanically capped against sudden gap-down risk.</>
            ) : entryExitPlan?.riskGate?.isLossMaking ? (
              <>Operating Loss Caution: Company reported negative operational earnings (EPS: Rs. {entryExitPlan?.fundamental?.eps ?? '—'}).</>
            ) : setupScore >= 50 ? (
              <>Risk Guard: Despite a setup score of {setupScore}/100, risk gates triggered for this asset ({entryExitPlan?.riskGate?.warning || 'Downside risk or overhead resistance'}). Fresh buy positions should not be initiated at current levels.</>
            ) : (
              <>This asset exhibits an unfavorable quantitative score ({setupScore}/100){winRate != null ? (winRate < 50 ? ` and sub-50% analog win rate (${winRate}%)` : ` with a ${winRate}% analog win rate`) : ''}. Current market price (Rs. {fmt(ltp)}) has not cleared confirmation resistance. Fresh buy positions should not be initiated.</>
            )}
          </div>
        </div>
      )}

      {/* Hold / Wait Confirmation Alert Box */}
      {isHoldWait && !isExtremeValuation && (
        <div style={{
          background: 'rgba(245, 158, 11, 0.08)',
          border: '1px solid rgba(245, 158, 11, 0.25)',
          borderRadius: 10,
          padding: '8px 12px',
          marginBottom: 10,
          fontSize: 12,
          color: '#fde68a',
          display: 'flex',
          alignItems: 'flex-start',
          gap: 8,
          lineHeight: 1.45
        }}>
          <AlertTriangle style={{ width: 15, height: 15, color: '#f59e0b', flexShrink: 0, marginTop: 1 }} />
          <div>
            <span style={{ fontWeight: 800, color: '#f59e0b' }}>Confirmation Prerequisite: </span>
            This asset is in a consolidation phase (Score: {setupScore}/100{winRate != null ? `, Analog Win Rate: ${winRate}%` : ''}). {entryHigh != null ? `Price must establish a confirmed high-volume close above Rs. ${fmt(entryHigh)} before entering fresh positions.` : 'Await confirmed volume breakout before entering fresh positions.'}
          </div>
        </div>
      )}

      {/* ── Watchlist Breakout Alert Checklist Card ── */}
      <div style={{
        background: 'rgba(56, 189, 248, 0.05)',
        border: '1px solid rgba(56, 189, 248, 0.2)',
        borderRadius: 10,
        padding: '8px 12px',
        marginBottom: 10,
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 8
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{
            width: 24, height: 24, borderRadius: 6,
            background: 'rgba(56, 189, 248, 0.15)',
            display: 'flex', alignItems: 'center', justifyContent: 'center'
          }}>
            <Bell size={13} color="#38bdf8" />
          </div>
          <div>
            <div style={{ fontSize: 12, fontWeight: 800, color: '#ffffff', display: 'flex', alignItems: 'center', gap: 5 }}>
              <span>Watchlist Breakout Gate:</span>
              <span style={{ color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>Rs. {fmt(boPivot)}</span>
              <span style={{ color: '#64748b' }}>•</span>
              <span style={{ color: '#34d399', fontFamily: 'var(--font-mono)' }}>RVOL ≥ {rvolHurdle}x</span>
            </div>
            <div style={{ fontSize: 12, color: '#94a3b8' }}>
              Dual-Gate Checklist: Alerts only when price clears pivot AND volume confirms.
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenAlert}
          style={{
            background: 'rgba(56, 189, 248, 0.15)',
            border: '1px solid rgba(56, 189, 248, 0.35)',
            borderRadius: 7,
            padding: '4px 10px',
            fontSize: 12,
            fontWeight: 700,
            color: '#38bdf8',
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            transition: 'all 0.15s'
          }}
        >
          <Bell size={11} />
          <span>Configure Alert</span>
        </button>
      </div>

      {/* Quantitative Summary Bar */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 8,
        fontSize: 12,
        color: '#94a3b8',
        padding: '6px 2px'
      }}>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
          <span>Net Risk:Reward: <strong style={{ color: '#38bdf8' }}>
            {(entryExitPlan?.levels?.rrr1 ?? rrr1) != null ? `${entryExitPlan?.levels?.rrr1 ?? rrr1} : 1` : '—'}
          </strong></span>
          {winRate != null && (
            <span>
              Win Rate: <strong style={{ color: winRate >= 55 ? '#34d399' : winRate >= 45 ? '#fbbf24' : '#f87171' }}>{winRate}%</strong> ({sampleSize} Analogs)
            </span>
          )}
          {rvol != null && (
            <span>
              RVOL: <strong style={{ color: rvol >= rvolHurdle ? '#34d399' : rvol >= 1.0 ? '#38bdf8' : '#f87171' }}>{Number(rvol).toFixed(2)}x</strong>
              {rvol < rvolHurdle ? <span style={{ fontSize: 12, color: '#f59e0b', marginLeft: 3 }}>(Hurdle ≥{rvolHurdle}x)</span> : <span style={{ fontSize: 12, color: '#34d399', marginLeft: 3 }}>(✓ Surge)</span>}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {typeof onOpenAgent === 'function' && (
            <button
              type="button"
              onClick={onOpenAgent}
              style={{
                background: 'linear-gradient(135deg, rgba(147, 51, 234, 0.25), rgba(79, 70, 229, 0.25))',
                border: '1px solid rgba(168, 85, 247, 0.45)',
                color: '#d8b4fe',
                borderRadius: 8,
                padding: '5px 10px',
                fontSize: 12,
                fontWeight: 800,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                transition: 'all 0.15s ease'
              }}
              title="Launch Gemini 3.1 Pro Agent reasoning for this scrip"
            >
              <Sparkles size={11} style={{ color: '#c084fc' }} />
              <span>NEPSE Agent</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenAnalyzer}
            style={{
              background: 'linear-gradient(135deg, #2563eb, #1d4ed8)',
              color: '#ffffff',
              border: 'none',
              borderRadius: 8,
              padding: '5px 11px',
              fontSize: 12,
              fontWeight: 800,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              boxShadow: '0 2px 8px rgba(37, 99, 235, 0.35)',
              transition: 'all 0.15s ease'
            }}
          >
            <span>Open Full Workstation →</span>
          </button>
        </div>
      </div>
    </div>
  );
}


class CardLocalErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(err) {
    console.warn("[StockDetail] Card error caught:", err);
  }
  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.children !== this.props.children) {
      this.setState({ hasError: false });
    }
  }
  render() {
    if (this.state.hasError) {
      return (
        <div style={{ background: '#111827', border: '1px solid rgba(244, 63, 94, 0.3)', borderRadius: 16, padding: 16, color: '#f8fafc', margin: '8px 0' }}>
          <div style={{ fontSize: 13, fontWeight: 800, color: '#f43f5e', marginBottom: 4 }}>
            ⚠️ Flow Telemetry Syncing
          </div>
          <div style={{ fontSize: 12, color: '#94a3b8', marginBottom: 10 }}>
            Unable to compute multi-day diagnostics for this timeframe. Reverting to 1-Day verified flow.
          </div>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false })}
            style={{ padding: '6px 14px', borderRadius: 8, background: '#38bdf8', color: '#000', fontWeight: 800, fontSize: 12, border: 'none', cursor: 'pointer' }}
          >
            Reset View
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// ── 1B. Beginner Confidence & Rupee Profit Simulator Card ──
function BeginnerConfidenceCard({
  d,
  entryExitPlan,
  realBrokerAnalysis,
  brokerConcentration,
  brokerDays = 1,
  onSelectBrokerDays,
  brokerLoading = false,
  realPriceHistory = null
}) {
  const [selectedCapital, setSelectedCapital] = useState(25000);

  // Check 1: Financial Health (EPS, Book Value, P/E valuation prudence & BFI NPL guard)
  const epsVal = Number(d?.eps);
  const bvVal = Number(d?.bookValue || d?.bv || 0);
  const peVal = Number(d?.pe || (epsVal > 0 && Number(d?.ltp || 0) > 0 ? Number(d.ltp) / epsVal : 0));
  const nplVal = d?.npl != null && d?.npl !== '' && !isNaN(Number(d?.npl)) ? Number(d.npl) : null;
  const hasEpsData = d?.eps !== undefined && d?.eps !== null && !isNaN(epsVal) && epsVal !== 0;
  const isLossMaking = hasEpsData && epsVal < 0;
  const isHighNplRisk = nplVal != null && nplVal > 5.0;
  const isExpensivePe = peVal > 60;
  const isGoodEps = hasEpsData && epsVal > 10 && bvVal >= 100 && !isHighNplRisk && !isExpensivePe;
  const isModEps = hasEpsData && epsVal > 0;

  let check1Badge = '⚪ Data Pending / Filing Interim';
  let check1Desc = 'Company quarterly filings are being updated from exchange reports.';
  let check1Color = '#94a3b8';
  let check1Bg = 'rgba(148, 163, 184, 0.08)';
  let check1Border = 'rgba(148, 163, 184, 0.25)';

  if (isLossMaking) {
    check1Badge = '🔴 Operating Loss / High Risk';
    check1Desc = `Warning: Company reported negative earnings (EPS -Rs. ${Math.abs(epsVal).toFixed(1)}). Exercise caution.`;
    check1Color = '#f43f5e';
    check1Bg = 'rgba(244, 63, 94, 0.08)';
    check1Border = 'rgba(244, 63, 94, 0.25)';
  } else if (isHighNplRisk) {
    check1Badge = '🟠 Credit Quality Risk (High NPL)';
    check1Desc = `Profitable (EPS Rs. ${epsVal.toFixed(1)}), but NPL (${nplVal.toFixed(2)}%) exceeds NRB 5% tolerance.`;
    check1Color = '#f59e0b';
    check1Bg = 'rgba(245, 158, 11, 0.08)';
    check1Border = 'rgba(245, 158, 11, 0.25)';
  } else if (isExpensivePe) {
    check1Badge = '🟡 Profitable • Rich Valuation';
    check1Desc = `Profitable (EPS Rs. ${epsVal.toFixed(1)}, BV Rs. ${bvVal.toFixed(1)}), but trades at elevated P/E (${peVal.toFixed(1)}x).`;
    check1Color = '#f59e0b';
    check1Bg = 'rgba(245, 158, 11, 0.08)';
    check1Border = 'rgba(245, 158, 11, 0.25)';
  } else if (isGoodEps) {
    check1Badge = '🟢 Profitable & Solvent';
    check1Desc = `Profitable company earning Rs. ${epsVal.toFixed(1)} per share with Rs. ${bvVal.toFixed(1)} Book Value${peVal > 0 ? ` (P/E ${peVal.toFixed(1)}x)` : ''}.`;
    check1Color = '#10b981';
    check1Bg = 'rgba(16, 185, 129, 0.08)';
    check1Border = 'rgba(16, 185, 129, 0.25)';
  } else if (isModEps) {
    check1Badge = '🟡 Moderate Earnings';
    check1Desc = `Company is profitable (EPS Rs. ${epsVal.toFixed(1)}), though earnings base is modest.`;
    check1Color = '#f59e0b';
    check1Bg = 'rgba(245, 158, 11, 0.08)';
    check1Border = 'rgba(245, 158, 11, 0.25)';
  }

  const dailyHistory = useMemo(() => {
    try {
      const hist = (Array.isArray(realPriceHistory) && realPriceHistory.length > 0)
        ? realPriceHistory
        : (Array.isArray(d?.history) ? d.history : (Array.isArray(d?.candles) ? d.candles : []));
      return buildDailyHistoryFromStockData(d, realBrokerAnalysis, hist) || [];
    } catch (_) {
      return [];
    }
  }, [d, realBrokerAnalysis, realPriceHistory]);

  const multiDayDiag = useMemo(() => {
    try {
      return calculateMultiDayDiagnostics(dailyHistory, brokerDays);
    } catch (_) {
      return null;
    }
  }, [dailyHistory, brokerDays]);
  const diag = multiDayDiag;

  // Check 2: Big Broker / Smart Money Activity (Dynamically bound to brokerDays via rolling-window microstructure)
  // When dailyHistory contains fewer sessions than brokerDays, prefer the authoritative backend multi-day rollup in realBrokerAnalysis
  const isHistorySufficient = Boolean(multiDayDiag && multiDayDiag.timeframeDays >= brokerDays && dailyHistory.length >= brokerDays);

  const bcr3Buy = Number(realBrokerAnalysis?.bcr3BuyPct ?? brokerConcentration?.bcr3BuyPct ?? 0);
  const bcr3Sell = Number(realBrokerAnalysis?.bcr3SellPct ?? brokerConcentration?.bcr3SellPct ?? 0);

  // Strictly compare apples-to-apples broker cohorts (matched Top-N buy vs Top-N sell)
  const hasMatchedGross =
    (isHistorySufficient && multiDayDiag?.grossBuyConcentrationPct != null && multiDayDiag?.grossSellConcentrationPct != null) ||
    (realBrokerAnalysis?.grossBuyConcentrationPct != null && realBrokerAnalysis?.grossSellConcentrationPct != null);
  const grossBuyPct = Number(
    hasMatchedGross
      ? ((isHistorySufficient ? multiDayDiag?.grossBuyConcentrationPct : null) ?? realBrokerAnalysis?.grossBuyConcentrationPct ?? 0)
      : (realBrokerAnalysis?.bcr3BuyPct ?? bcr3Buy ?? 0)
  );
  const grossSellPct = Number(
    hasMatchedGross
      ? ((isHistorySufficient ? multiDayDiag?.grossSellConcentrationPct : null) ?? realBrokerAnalysis?.grossSellConcentrationPct ?? 0)
      : (realBrokerAnalysis?.bcr3SellPct ?? realBrokerAnalysis?.scr3SellPct ?? bcr3Sell ?? 0)
  );
  const cohortLabel = hasMatchedGross ? 'Top institutional brokers' : 'Top 3 brokers';
  const rawNbar = realBrokerAnalysis?.nbar ?? (grossSellPct > 0 ? grossBuyPct / grossSellPct : null);
  const nbar = rawNbar !== null && Number.isFinite(Number(rawNbar)) ? Number(rawNbar) : null;
  const rawWhaleVwap = (isHistorySufficient ? multiDayDiag?.bigBrokerVWAP : null) ??
    realBrokerAnalysis?.bigBrokerVWAP ??
    multiDayDiag?.bigBrokerVWAP;
  const whaleVwap = (rawWhaleVwap != null && !isNaN(Number(rawWhaleVwap)) && Number(rawWhaleVwap) > 0)
    ? Number(rawWhaleVwap).toFixed(1)
    : null;

  const rawBcr5Net = (isHistorySufficient ? multiDayDiag?.bcr5NetPct : null) ??
    realBrokerAnalysis?.bcr5NetPct ??
    multiDayDiag?.bcr5NetPct ??
    grossBuyPct;
  const bcr5Net = Number(rawBcr5Net).toFixed(1);

  const currentPhase = (isHistorySufficient ? multiDayDiag?.phase : null) ??
    realBrokerAnalysis?.phase ??
    multiDayDiag?.phase;

  const cardBrokerDate = String(realBrokerAnalysis?.businessDate || realBrokerAnalysis?.date || '').slice(0, 10);
  const cardLiveDate = String(d?.businessDate || d?.date || '').slice(0, 10);
  const isCardBrokerCrossSession = Boolean(cardBrokerDate && cardLiveDate && cardBrokerDate !== cardLiveDate);
  const isCardSyntheticVap = Boolean(realBrokerAnalysis?.isSyntheticVap || d?.isSyntheticVap);

  const hasBrokerData = Boolean(
    realBrokerAnalysis ||
    (dailyHistory && dailyHistory.length > 0) ||
    (brokerConcentration && (Number(brokerConcentration.bcr3BuyPct) > 0 || Number(brokerConcentration.totalVolume) > 0))
  );

  let check2Badge = '⚪ Normal Retail Flow';
  let check2Desc = `Buying (${grossBuyPct.toFixed(1)}%) and selling (${grossSellPct.toFixed(1)}%) are evenly spread across retail brokers.`;
  let check2Color = '#94a3b8';
  let check2Bg = 'rgba(148, 163, 184, 0.06)';
  let check2Border = 'rgba(148, 163, 184, 0.2)';

  if (brokerLoading || (!hasBrokerData && grossBuyPct === 0 && grossSellPct === 0)) {
    check2Badge = '🔄 Analyzing Smart Money Flow...';
    check2Desc = `Verifying session floorsheet transactions, broker concentrations, and accumulation metrics for ${d?.symbol || 'stock'}...`;
    check2Color = '#38bdf8';
    check2Bg = 'rgba(56, 189, 248, 0.08)';
    check2Border = 'rgba(56, 189, 248, 0.25)';
  } else {
    const cardOrderFlowVeto = evaluateOrderFlowVeto(realBrokerAnalysis, d);

    // Harmonize with BrokerSmartMoneyCard gauge: prefer Top-5 NET flow when available,
    // falling back to matched Top-3 gross concentration only when net broker lists are absent.
    const netAccList = Array.isArray(realBrokerAnalysis?.topNetAccumulators)
      ? realBrokerAnalysis.topNetAccumulators
      : (Array.isArray(realBrokerAnalysis?.topAccumulators) ? realBrokerAnalysis.topAccumulators : []);
    const netDistList = Array.isArray(realBrokerAnalysis?.topNetDistributors)
      ? realBrokerAnalysis.topNetDistributors
      : (Array.isArray(realBrokerAnalysis?.topDistributors) ? realBrokerAnalysis.topDistributors : []);

    const getBrokerNetQty = (b) => {
      const explicitNet = Number(b?.netQty ?? b?.netVolume);
      if (Number.isFinite(explicitNet) && explicitNet !== 0) return explicitNet;
      return Number(b?.buyQty ?? b?.buyVol ?? 0) - Number(b?.sellQty ?? b?.sellVol ?? 0);
    };

    const top5NetBuyVol = netAccList
      .slice(0, 5)
      .reduce((sum, b) => sum + Math.max(0, getBrokerNetQty(b)), 0);
    const top5NetSellVol = netDistList
      .slice(0, 5)
      .reduce((sum, b) => sum + Math.abs(Math.min(0, getBrokerNetQty(b))), 0);
    const totalTop5NetFlow = top5NetBuyVol + top5NetSellVol;
    const hasNetFlowGauge = totalTop5NetFlow > 0;

    const totalMatchedGross = grossBuyPct + grossSellPct;
    const accumulationPressurePct = hasNetFlowGauge
      ? Math.round((top5NetBuyVol / totalTop5NetFlow) * 100)
      : (totalMatchedGross > 0 ? Math.round((grossBuyPct / totalMatchedGross) * 100) : 50);

    const isSellDominant = grossSellPct > grossBuyPct;
    const isPhaseDistributionFlag = currentPhase === 'DISTRIBUTION_DANGER' || currentPhase === 'BULL_TRAP';

    // Only classify as hard Distribution when vetoed or when selling genuinely exceeds buying
    const isDistributionOrTrap = Boolean(
      cardOrderFlowVeto.isVetoed ||
      (isSellDominant && isPhaseDistributionFlag) ||
      (realBrokerAnalysis?.adSignal === 'Distribution' && grossSellPct >= 35 && isSellDominant) ||
      (grossSellPct >= 38 && isSellDominant && nbar != null && nbar <= 0.85) ||
      (grossSellPct >= 35 && isSellDominant && nbar != null && nbar <= 0.70)
    );

    const top1NetBuyVol = netAccList.length > 0 ? Math.max(0, getBrokerNetQty(netAccList[0])) : 0;
    const top1NetSellVol = netDistList.length > 0 ? Math.abs(Math.min(0, getBrokerNetQty(netDistList[0]))) : 0;
    const isTop1WhaleAbsorption = Boolean(
      !cardOrderFlowVeto.isVetoed &&
      top1NetBuyVol > 0 &&
      top1NetBuyVol >= top1NetSellVol * 1.25 &&
      accumulationPressurePct >= 54
    );

    const isStrongAccumulation = Boolean(
      !isDistributionOrTrap && !isPhaseDistributionFlag && (
        accumulationPressurePct >= 62 ||
        (grossBuyPct >= 42 && grossBuyPct > grossSellPct * 1.3 && nbar != null && nbar >= 1.2) ||
        currentPhase === 'ACTIVE_MARKUP'
      )
    );

    const isStrongDistribution = Boolean(
      isDistributionOrTrap ||
      accumulationPressurePct <= 38 ||
      (grossSellPct >= 42 && grossSellPct > grossBuyPct * 1.3 && nbar != null && nbar <= 0.8)
    );

    const edgeDisp = realBrokerAnalysis?.adStrength ? ` • Net Edge ${realBrokerAnalysis.adRatio >= 0 ? '+' : ''}${realBrokerAnalysis.adStrength}` : '';
    const flowBasisLabel = hasNetFlowGauge
      ? `Top-5 Net Balance: ${accumulationPressurePct}% Buy / ${100 - accumulationPressurePct}% Sell${edgeDisp} (Top-3 Conc: ${grossBuyPct.toFixed(1)}% Buy vs ${grossSellPct.toFixed(1)}% Sell)`
      : `Top 3 broker concentration: ${grossBuyPct.toFixed(1)}% buy vs ${grossSellPct.toFixed(1)}% sell`;

    if (isStrongDistribution) {
      check2Badge = cardOrderFlowVeto.isVetoed ? '🚨 Order Flow Veto: Whale Dump' : '🚨 Big Players Selling (Distribution Warning)';
      check2Desc = cardOrderFlowVeto.isVetoed
        ? `Order Flow Veto: ${cardOrderFlowVeto.reason}. Heavy institutional selling overrides all accumulation patterns.`
        : isSellDominant
          ? `Caution: Top selling brokers account for ${grossSellPct.toFixed(1)}% of volume (vs ${grossBuyPct.toFixed(1)}% buy). Big players are offloading inventory.`
          : `Caution: ${flowBasisLabel} indicates net distribution pressure even though gross buy concentration (${grossBuyPct.toFixed(1)}%) is higher than sell (${grossSellPct.toFixed(1)}%).`;
      check2Color = '#f43f5e';
      check2Bg = 'rgba(244, 63, 94, 0.12)';
      check2Border = 'rgba(244, 63, 94, 0.35)';
    } else if (isPhaseDistributionFlag) {
      check2Badge = '⚠️ Mixed Flow (Distribution Caution)';
      check2Desc = `${flowBasisLabel}. A ${currentPhase === 'BULL_TRAP' ? 'bull-trap' : 'distribution'} caution signal is active despite balanced or higher gross buying (${grossBuyPct.toFixed(1)}% buy vs ${grossSellPct.toFixed(1)}% sell).`;
      check2Color = '#f59e0b';
      check2Bg = 'rgba(245, 158, 11, 0.10)';
      check2Border = 'rgba(245, 158, 11, 0.30)';
    } else if (isStrongAccumulation) {
      check2Badge = '🟢 Big Players Accumulating';
      check2Desc = `${cohortLabel} absorbed ${grossBuyPct.toFixed(1)}% of buy volume vs ${grossSellPct.toFixed(1)}% sell concentration${whaleVwap ? ` at Big Broker VWAP of Rs. ${whaleVwap}` : ''}. (${flowBasisLabel})`;
      check2Color = '#10b981';
      check2Bg = 'rgba(16, 185, 129, 0.08)';
      check2Border = 'rgba(16, 185, 129, 0.25)';
    } else if (isTop1WhaleAbsorption) {
      const leadBuyer = netAccList[0];
      const leadSeller = netDistList[0];
      const lbId = leadBuyer?.broker || leadBuyer?.brokerId || leadBuyer?.id || '?';
      const lsId = leadSeller?.broker || leadSeller?.brokerId || leadSeller?.id || '?';
      check2Badge = `🔵 Whale Absorption (${accumulationPressurePct}% Buy Bal)`;
      check2Desc = `Lead buyer #${lbId} (+${Math.round(top1NetBuyVol).toLocaleString()} sh) absorbed ${(top1NetBuyVol / Math.max(1, top1NetSellVol)).toFixed(1)}x lead seller #${lsId} (-${Math.round(top1NetSellVol).toLocaleString()} sh). ${flowBasisLabel}.`;
      check2Color = '#38bdf8';
      check2Bg = 'rgba(56, 189, 248, 0.09)';
      check2Border = 'rgba(56, 189, 248, 0.30)';
    } else {
      check2Badge = '⚖️ Balanced Two-Way Rotation';
      check2Desc = `${flowBasisLabel}. Two-way inventory rotation without directional cornering.`;
      check2Color = '#94a3b8';
      check2Bg = 'rgba(148, 163, 184, 0.06)';
      check2Border = 'rgba(148, 163, 184, 0.2)';
    }
  }

  // Check 3: Entry Price Timing & Safety (Fixed Math Logic & Anchored to Big Broker VWAP)
  const validPositive = (v) => {
    const n = Number(v);
    return (!isNaN(n) && isFinite(n) && n > 0) ? n : null;
  };

  const ltp = Number(d?.ltp || 0);
  const pChange = Number(d?.pChange || 0);
  const lv = entryExitPlan?.levels;
  const entryLow = Number(
    (isHistorySufficient ? validPositive(multiDayDiag?.buyZoneMin) : null) ??
    validPositive(realBrokerAnalysis?.buyZoneMin) ??
    validPositive(multiDayDiag?.buyZoneMin) ??
    validPositive(lv?.entryZone?.low) ??
    validPositive(lv?.pullbackAnchor) ??
    +(ltp * 0.98).toFixed(1)
  );
  const entryHigh = Number(
    (isHistorySufficient ? validPositive(multiDayDiag?.buyZoneMax) : null) ??
    validPositive(realBrokerAnalysis?.buyZoneMax) ??
    validPositive(multiDayDiag?.buyZoneMax) ??
    validPositive(lv?.entryZone?.high) ??
    validPositive(lv?.entryZone?.max) ??
    validPositive(lv?.breakoutPivot) ??
    +(ltp * 1.02).toFixed(1)
  );
  const isCircuitTrap = Boolean(entryExitPlan?.riskGate?.isCircuitTrap || pChange >= NEPSE_RULES.CIRCUIT_NEAR_THRESHOLD_PCT);

  const fallbackPullbackTarget = (whaleVwap && Number(whaleVwap) > 0)
    ? Number(whaleVwap)
    : (entryHigh > 0 ? entryHigh : +(ltp * 0.98).toFixed(1));

  // Sanitize description: If multiDayDiag?.entryDescription contains '0–0' or 'Rs. 0' or '0.0', discard and regenerate cleanly
  const rawDiagDesc = multiDayDiag?.entryDescription;
  const isDiagDescInvalid = !rawDiagDesc ||
    rawDiagDesc.includes('0–0') ||
    rawDiagDesc.includes(' 0-0') ||
    rawDiagDesc.includes('Rs. 0.0') ||
    rawDiagDesc.includes('Rs. 0)') ||
    rawDiagDesc.includes('Rs. 0 ');

  let check3Badge = '🟡 Extended Above Buy Zone';
  let check3Desc = (!isDiagDescInvalid ? rawDiagDesc : null) ||
    `Price (Rs. ${ltp}) is extended above the ideal Buy Zone (Rs. ${entryLow}–${entryHigh}). Wait for a pullback toward Rs. ${fallbackPullbackTarget} instead of chasing.`;
  let check3Color = '#f59e0b';
  let check3Bg = 'rgba(245, 158, 11, 0.08)';
  let check3Border = 'rgba(245, 158, 11, 0.25)';

  if (isCircuitTrap) {
    check3Badge = '🛑 Too High / Circuit Trap Risk';
    check3Desc = `High Risk: Stock has already surged +${pChange.toFixed(1)}%. Never chase near the circuit limit due to T+2 settlement lockup.`;
    check3Color = '#f43f5e';
    check3Bg = 'rgba(244, 63, 94, 0.08)';
    check3Border = 'rgba(244, 63, 94, 0.25)';
  } else if (ltp < entryLow) {
    check3Badge = '🔵 Discounted / Below Buy Zone';
    check3Desc = `Current price (Rs. ${ltp}) is trading below the Safe Buy Zone (Rs. ${entryLow}–${entryHigh})${whaleVwap ? `, near/below Big Broker VWAP of Rs. ${whaleVwap}` : ` (Support at Rs. ${entryLow})`}.`;
    check3Color = '#38bdf8';
    check3Bg = 'rgba(56, 189, 248, 0.08)';
    check3Border = 'rgba(56, 189, 248, 0.25)';
  } else if (ltp >= entryLow && ltp <= entryHigh) {
    check3Badge = '🟢 Within Safe Buy Zone';
    check3Desc = `Current price (Rs. ${ltp}) is strictly inside the Safe Buy Zone (Rs. ${entryLow}–${entryHigh})${whaleVwap ? ` anchored by Big Broker VWAP of Rs. ${whaleVwap}` : ''}.`;
    check3Color = '#10b981';
    check3Bg = 'rgba(16, 185, 129, 0.08)';
    check3Border = 'rgba(16, 185, 129, 0.25)';
  } else {
    check3Badge = '🟡 Extended Above Buy Zone';
    check3Desc = (!isDiagDescInvalid ? rawDiagDesc : null) ||
      `Current price (Rs. ${ltp}) is extended above the Safe Buy Zone (Rs. ${entryLow}–${entryHigh}). Wait for a pullback toward Rs. ${fallbackPullbackTarget} instead of chasing.`;
    check3Color = '#f59e0b';
    check3Bg = 'rgba(245, 158, 11, 0.08)';
    check3Border = 'rgba(245, 158, 11, 0.25)';
  }

  // DISCREPANCY FIX: Override "Within Safe Buy Zone" (green) when the Master Consensus
  // from the Entry/Exit Analyzer says AVOID / EXIT / NO TRADE.
  // Showing a green "Safe Buy Zone" badge while the quantitative engine says AVOID is dangerously
  // misleading — the price band check alone does NOT constitute a safe entry when technical
  // consensus, momentum gates, or broker flow all contradict a buy.
  const _eeVerdictForCheck3 = String(entryExitPlan?.verdict || '').toUpperCase();
  const _eeSetupScoreForCheck3 = Number(entryExitPlan?.setupScore ?? entryExitPlan?.combinedScore ?? 0);
  const _isAvoidVerdict =
    _eeVerdictForCheck3.includes('NO TRADE') ||
    _eeVerdictForCheck3.includes('AVOID') ||
    _eeVerdictForCheck3.startsWith('EXIT') ||
    _eeVerdictForCheck3.startsWith('REDUCE') ||
    _eeVerdictForCheck3.startsWith('STAY OUT') ||
    Boolean(entryExitPlan?.riskGate?.isInstitutionalDumping) ||
    _eeSetupScoreForCheck3 < 40;
  if (_isAvoidVerdict && check3Badge.includes('Within Safe Buy Zone')) {
    const _isLowLiqCheck3 = _eeVerdictForCheck3.includes('LOW LIQUIDITY');
    // Downgrade to amber CAUTION — do not show green for an avoid/liquidity-blocked setup.
    check3Badge = _isLowLiqCheck3
      ? '⚠️ Caution: Entry Blocked (Low Liquidity)'
      : '⚠️ Caution: Entry Blocked by Consensus';
    check3Desc = _isLowLiqCheck3
      ? `Price (Rs. ${ltp}) sits inside the Rs. ${entryLow}–${entryHigh} range, but fresh entry is blocked by "${entryExitPlan?.verdict || 'LOW LIQUIDITY'}". 20-day median turnover is below Rs. 60L, increasing slippage — wait for liquidity expansion.`
      : `Price (Rs. ${ltp}) is inside the Rs. ${entryLow}–${entryHigh} range, but the Entry/Exit Analyzer verdict is "${entryExitPlan?.verdict || 'AVOID'}". A price inside the buy zone is NOT a safe entry when the quantitative engine blocks fresh entries.`;
    check3Color = '#f59e0b';
    check3Bg = 'rgba(245, 158, 11, 0.08)';
    check3Border = 'rgba(245, 158, 11, 0.35)';
  }

  // Check 4: Historical Win Rate & Setup Score
  const winRate = entryExitPlan?.analogResult?.stats?.winRate != null ? Math.round(Number(entryExitPlan.analogResult.stats.winRate)) : null;
  const rawSetupScore = Math.round(Number(entryExitPlan?.setupScore || 0));

  // Align with Operator Radar / Entry gate veto:
  // Whenever the top Operator Radar or Entry gate vetoes a stock (AVOID ENTRY / _isAvoidVerdict / isInstitutionalDumping),
  // cap Setup Score at 45 and badge it as Entry Vetoed so it NEVER simultaneously shows High Conviction with AVOID ENTRY.
  const isSetupEntryVetoed = Boolean(
    _isAvoidVerdict ||
    Boolean(entryExitPlan?.riskGate?.isInstitutionalDumping) ||
    String(entryExitPlan?.verdict || '').toUpperCase().includes('AVOID')
  );
  const setupScore = isSetupEntryVetoed ? Math.min(45, rawSetupScore) : rawSetupScore;

  let check4Badge = `⚪ Developing Setup (${setupScore}/100)`;
  let check4Color = '#94a3b8';
  let check4Bg = 'rgba(148, 163, 184, 0.06)';
  let check4Border = 'rgba(148, 163, 184, 0.2)';

  if (isSetupEntryVetoed) {
    check4Badge = `🛑 Entry Vetoed (${setupScore}/100)`;
    check4Color = '#f43f5e';
    check4Bg = 'rgba(244, 63, 94, 0.08)';
    check4Border = 'rgba(244, 63, 94, 0.25)';
  } else if (setupScore >= 70) {
    check4Badge = `🟢 High Conviction (${setupScore}/100)`;
    check4Color = '#10b981';
    check4Bg = 'rgba(16, 185, 129, 0.08)';
    check4Border = 'rgba(16, 185, 129, 0.25)';
  } else if (setupScore >= 50) {
    check4Badge = `🟡 Moderate Setup (${setupScore}/100)`;
    check4Color = '#f59e0b';
    check4Bg = 'rgba(245, 158, 11, 0.08)';
    check4Border = 'rgba(245, 158, 11, 0.25)';
  }
  const check4Desc = isSetupEntryVetoed
    ? `Setup score capped at ${setupScore}/100 due to active Entry Gate / Operator Radar veto (${entryExitPlan?.verdict || 'AVOID ENTRY'}). Fresh entry is prohibited until risk conditions clear.`
    : `Setup Quality Score is ${setupScore}/100${winRate != null ? ` with a ${winRate}% historical win rate across similar past NEPSE setups.` : '.'}`;

  // Rupee Investment Simulator calculations
  const hasLiveLtp = Number.isFinite(ltp) && ltp > 0;
  const buyPrice = hasLiveLtp ? ltp : 0;
  const rawAffordableKitta = buyPrice > 0 ? Math.floor(selectedCapital / (buyPrice * 1.006)) : 0;
  const minLotExceedsCapital = buyPrice > 0 && rawAffordableKitta < 10;
  const kitta = buyPrice > 0 ? Math.max(10, rawAffordableKitta) : 0;
  const buyCalc = buyPrice > 0 ? (calculateBuyDetails(kitta, buyPrice) || { totalAmount: kitta * buyPrice }) : { totalAmount: 0 };
  const t1Price = Number(entryExitPlan?.levels?.target1?.price || +(buyPrice * 1.10).toFixed(1));
  const t2Price = Number(entryExitPlan?.levels?.target2?.price || +(buyPrice * 1.20).toFixed(1));
  const slPrice = Number(entryExitPlan?.levels?.stopLoss?.price || +(buyPrice * 0.94).toFixed(1));

  const buyWacc = buyCalc?.costPerShare || (buyCalc?.totalAmount > 0 && kitta > 0 ? +(buyCalc.totalAmount / kitta).toFixed(2) : buyPrice);
  const sellT1 = calculateSellDetails(kitta, t1Price, buyWacc, 'short') || {};
  const sellT2 = calculateSellDetails(kitta, t2Price, buyWacc, 'short') || {};
  const sellSL = calculateSellDetails(kitta, slPrice, buyWacc, 'short') || {};

  const profitT1 = Math.round(sellT1.netProfitLoss ?? sellT1.profit ?? 0);
  const profitT2 = Math.round(sellT2.netProfitLoss ?? sellT2.profit ?? 0);
  const lossSL = Math.round(sellSL.netProfitLoss ?? sellSL.profit ?? 0);

  const t1Pct = (buyCalc?.totalAmount > 0) ? ((profitT1 / buyCalc.totalAmount) * 100).toFixed(1) : '0.0';
  const t2Pct = (buyCalc?.totalAmount > 0) ? ((profitT2 / buyCalc.totalAmount) * 100).toFixed(1) : '0.0';
  const slPct = (buyCalc?.totalAmount > 0) ? ((Math.abs(lossSL) / buyCalc.totalAmount) * 100).toFixed(1) : '0.0';

  // Bottom Action Plan Banner
  const beginnerOrderFlowVeto = evaluateOrderFlowVeto(realBrokerAnalysis, d);
  const verdict = String(entryExitPlan?.verdict || '').toUpperCase();
  const isBuyVerdict = !beginnerOrderFlowVeto.isVetoed && (verdict.includes('BUY') || verdict.includes('ACCUMULATE'));
  const isHoldVerdict = !beginnerOrderFlowVeto.isVetoed && (verdict.includes('HOLD') || verdict.includes('WAIT'));

  let planBg = 'rgba(244, 63, 94, 0.08)';
  let planBorder = 'rgba(244, 63, 94, 0.3)';
  let planTitle = beginnerOrderFlowVeto.isVetoed ? '🛑 Step-by-Step Plan: Order Flow Veto Active — Stand Aside' : '🛑 Step-by-Step Plan: Stand Aside / Capital Protection';
  let planText = beginnerOrderFlowVeto.isVetoed
    ? `Order Flow Veto: ${beginnerOrderFlowVeto.reason}. Do NOT buy or average down. Big institutions are aggressively offloading.`
    : `Stand aside and protect your capital. Do not enter fresh buy orders while ${bcr3Sell > bcr3Buy ? 'major brokers are net selling shares' : 'risk gates are triggered'}. Wait for clear institutional support.`;

  if (isBuyVerdict) {
    planBg = 'rgba(16, 185, 129, 0.08)';
    planBorder = 'rgba(16, 185, 129, 0.3)';
    planTitle = '✅ Step-by-Step Plan: Buy & Scale Out';
    planText = `Buy ${kitta} shares between Rs. ${entryLow}–${entryHigh}. When price reaches Rs. ${t1Price} (Target 1), sell ${Math.floor(kitta / 2)} shares to lock in profit, and move your Stop-Loss to your entry price (Rs. ${buyPrice}) so the rest of your trade is 100% risk-free.`;
  } else if (isHoldVerdict) {
    planBg = 'rgba(245, 158, 11, 0.08)';
    planBorder = 'rgba(245, 158, 11, 0.3)';
    const lowNum = Number(entryLow || 0);
    const highNum = Number(entryHigh || 0);
    if (buyPrice > 0 && lowNum > 0 && highNum >= lowNum && buyPrice >= lowNum && buyPrice <= highNum) {
      planTitle = '⏳ Step-by-Step Plan: In Buy Zone — Await Confirmation';
      planText = `Price (Rs. ${buyPrice}) is already inside the Rs. ${entryLow}–${entryHigh} Buy Zone, but trend/flow confirmation is still pending. Wait for strong volume confirmation or a decisive breakout above Rs. ${entryHigh} before entering.`;
    } else if (buyPrice > 0 && lowNum > 0 && buyPrice < lowNum) {
      planTitle = '⏳ Step-by-Step Plan: Below Support — Wait for Reclaim';
      planText = `Price (Rs. ${buyPrice}) is currently below the Rs. ${entryLow}–${entryHigh} Buy Zone. Wait for buyers to reclaim Rs. ${entryLow} with volume before entering.`;
    } else {
      planTitle = '⏳ Step-by-Step Plan: Hold & Wait for Dip';
      planText = `Hold off on buying at Rs. ${buyPrice}. Wait for a dip into the Rs. ${entryLow}–${entryHigh} Buy Zone or a high-volume breakout above Rs. ${entryHigh}.`;
    }
  }

  const CAPITAL_PILLS = [10000, 25000, 50000, 100000];

  return (
    <div style={{
      background: '#111827',
      border: '1px solid rgba(255, 255, 255, 0.08)',
      borderRadius: 16,
      padding: '16px 18px',
      boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
      display: 'flex',
      flexDirection: 'column',
      gap: 16
    }}>
      {/* Header */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
          <div style={{ fontSize: 15, fontWeight: 900, color: '#f8fafc', display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>🛡️ Beginner Confidence & Rupee Profit Simulator</span>
          </div>
          <span style={{ fontSize: 11, fontWeight: 800, padding: '2px 8px', borderRadius: 6, background: 'rgba(56, 189, 248, 0.12)', color: '#38bdf8', border: '1px solid rgba(56, 189, 248, 0.3)' }}>
            Plain English Guide
          </span>
        </div>
        <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
          Instant clarity on stock safety, big broker moves, and your exact net profit in Rupees before you trade.
        </div>
      </div>

      {/* 4-Point Safety & Conviction Checklist with Explicit Timeframe Badges */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
        {/* Check 1 */}
        <div style={{ background: check1Bg, border: `1px solid ${check1Border}`, borderRadius: 12, padding: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
            <span style={{ fontSize: 10.5, fontWeight: 800, textTransform: 'uppercase', color: '#94a3b8' }}>
              1. Financial Health
            </span>
            <span style={{ fontSize: 9.5, fontWeight: 700, padding: '1.5px 6px', borderRadius: 4, background: 'rgba(255, 255, 255, 0.06)', color: '#cbd5e1', border: '1px solid rgba(255, 255, 255, 0.1)', whiteSpace: 'nowrap' }}>
              Quarterly / TTM Fundamentals
            </span>
          </div>
          <div style={{ fontSize: 12, fontWeight: 800, color: check1Color, marginBottom: 4 }}>
            {check1Badge}
          </div>
          <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.4 }}>
            {check1Desc}
          </div>
        </div>

        {/* Check 2 */}
        <div style={{ background: check2Bg, border: `1px solid ${check2Border}`, borderRadius: 12, padding: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
            <span style={{ fontSize: 10.5, fontWeight: 800, textTransform: 'uppercase', color: '#94a3b8' }}>
              2. Big Broker / Smart Money
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 9.5, fontWeight: 700, padding: '1.5px 6px', borderRadius: 4, background: 'rgba(56, 189, 248, 0.12)', color: '#38bdf8', border: '1px solid rgba(56, 189, 248, 0.3)', whiteSpace: 'nowrap' }}>
                {isCardSyntheticVap
                  ? 'Synthetic VAP Depth'
                  : isCardBrokerCrossSession
                  ? `Prev Session (${cardBrokerDate})`
                  : brokerDays === 1
                  ? (isMarketOpen() && realBrokerAnalysis ? '🟢 1D Live Intraday Tape' : `🌙 1D Settled EOD${cardBrokerDate ? ` (${cardBrokerDate})` : ' Floorsheet'}`)
                  : diag?.timeframeDays && diag.timeframeDays < brokerDays
                  ? `Showing ${diag.timeframeDays} Real Trading Days Loaded (${diag.timeframeDays}/${brokerDays}d)`
                  : `Last ${brokerDays} Trading Days Cumulative`}
              </span>
              {/* Quick Timeframe Pills */}
              <div style={{ display: 'flex', gap: 2 }}>
                {[1, 5, 15, 30].map(days => (
                  <button
                    key={days}
                    type="button"
                    onClick={() => {
                      triggerHaptic(25);
                      onSelectBrokerDays && onSelectBrokerDays(days);
                    }}
                    style={{
                      padding: '1px 5px',
                      borderRadius: 4,
                      fontSize: 9,
                      fontWeight: 800,
                      cursor: 'pointer',
                      border: brokerDays === days ? '1px solid #38bdf8' : '1px solid rgba(255, 255, 255, 0.1)',
                      background: brokerDays === days ? 'rgba(56, 189, 248, 0.3)' : 'rgba(255, 255, 255, 0.04)',
                      color: brokerDays === days ? '#ffffff' : '#94a3b8'
                    }}
                    title={`Calculate over last ${days} trading days`}
                  >
                    {days}D
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div style={{ fontSize: 12, fontWeight: 800, color: check2Color, marginBottom: 4, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span>{check2Badge}</span>
            {brokerLoading && <span style={{ fontSize: 10, color: '#38bdf8', fontWeight: 600 }}>Updating...</span>}
          </div>
          <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.4 }}>
            {check2Desc}
          </div>
        </div>

        {/* Check 3 */}
        <div style={{ background: check3Bg, border: `1px solid ${check3Border}`, borderRadius: 12, padding: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
            <span style={{ fontSize: 10.5, fontWeight: 800, textTransform: 'uppercase', color: '#94a3b8' }}>
              3. Entry Timing & Price
            </span>
            <span style={{ fontSize: 9.5, fontWeight: 700, padding: '1.5px 6px', borderRadius: 4, background: 'rgba(255, 255, 255, 0.06)', color: '#cbd5e1', border: '1px solid rgba(255, 255, 255, 0.1)', whiteSpace: 'nowrap' }}>
              {brokerDays === 1 ? '1D Session VWAP & Support Zone' : `${brokerDays}-Day Institutional VWAP & Support Zone`}
            </span>
          </div>
          <div style={{ fontSize: 12, fontWeight: 800, color: check3Color, marginBottom: 4 }}>
            {check3Badge}
          </div>
          <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.4 }}>
            {check3Desc}
          </div>
        </div>

        {/* Check 4 */}
        <div style={{ background: check4Bg, border: `1px solid ${check4Border}`, borderRadius: 12, padding: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
            <span style={{ fontSize: 10.5, fontWeight: 800, textTransform: 'uppercase', color: '#94a3b8' }}>
              4. Setup Score & Win Rate
            </span>
            <span style={{ fontSize: 9.5, fontWeight: 700, padding: '1.5px 6px', borderRadius: 4, background: 'rgba(255, 255, 255, 0.06)', color: '#cbd5e1', border: '1px solid rgba(255, 255, 255, 0.1)', whiteSpace: 'nowrap' }}>
              Composite: Multi-Day Trend + Latest Session Microstructure
            </span>
          </div>
          <div style={{ fontSize: 12, fontWeight: 800, color: check4Color, marginBottom: 4 }}>
            {check4Badge}
          </div>
          <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.4 }}>
            {check4Desc}
          </div>
        </div>
      </div>

      {/* Rupee Investment Simulator Section */}
      <div style={{ background: 'rgba(15, 23, 42, 0.6)', border: '1px solid rgba(255, 255, 255, 0.06)', borderRadius: 14, padding: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 800, color: '#ffffff', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span>💰 Rupee Investment Simulator</span>
              {isSetupEntryVetoed && (
                <span style={{ fontSize: 10, fontWeight: 800, padding: '2px 7px', borderRadius: 6, background: 'rgba(245, 158, 11, 0.14)', border: '1px solid rgba(245, 158, 11, 0.35)', color: '#fbbf24' }}>
                  Hypothetical Preview • Entry Vetoed
                </span>
              )}
            </div>
            <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
              {isSetupEntryVetoed
                ? 'Illustrative sizing only — fresh entry is currently blocked by active risk/liquidity gates.'
                : 'Choose your capital to see exact shares, fees, CGT tax, and bank take-home profit.'}
            </div>
          </div>
          {/* Capital Pills */}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {CAPITAL_PILLS.map((cap) => (
              <button
                key={cap}
                type="button"
                onClick={() => setSelectedCapital(cap)}
                style={{
                  padding: '4px 10px',
                  borderRadius: 8,
                  fontSize: 11,
                  fontWeight: 800,
                  cursor: 'pointer',
                  border: selectedCapital === cap ? '1px solid #38bdf8' : '1px solid rgba(255,255,255,0.08)',
                  background: selectedCapital === cap ? 'rgba(56, 189, 248, 0.2)' : 'rgba(255,255,255,0.04)',
                  color: selectedCapital === cap ? '#38bdf8' : '#94a3b8',
                  transition: 'all 0.15s ease'
                }}
              >
                Rs. {cap.toLocaleString()}
              </button>
            ))}
          </div>
        </div>

        {/* 3-Box Outcome Summary */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
          {/* Box 1: How Much to Buy */}
          <div style={{ background: 'rgba(255, 255, 255, 0.03)', border: '1px solid rgba(255, 255, 255, 0.06)', borderRadius: 10, padding: 12 }}>
            <div style={{ fontSize: 10.5, fontWeight: 800, color: '#94a3b8', textTransform: 'uppercase', marginBottom: 4 }}>
              How Much to Buy
            </div>
            <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
              Buy {kitta} Shares @ Rs. {buyPrice}
            </div>
            <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 4, fontFamily: 'var(--font-mono)' }}>
              Total Cost: <strong style={{ color: '#cbd5e1' }}>Rs. {Math.round(buyCalc.totalAmount).toLocaleString()}</strong>
              <div style={{ fontSize: 10, color: '#64748b', marginTop: 2 }}>
                Includes broker fee, SEBON & Rs. 25 DP
              </div>
            </div>
          </div>

          {/* Box 2: Net Profit in Bank */}
          <div style={{ background: 'rgba(16, 185, 129, 0.05)', border: '1px solid rgba(16, 185, 129, 0.2)', borderRadius: 10, padding: 12 }}>
            <div style={{ fontSize: 10.5, fontWeight: 800, color: '#10b981', textTransform: 'uppercase', marginBottom: 4 }}>
              Net Profit in Bank (After Tax)
            </div>
            <div style={{ fontSize: 12, fontWeight: 800, color: '#34d399', fontFamily: 'var(--font-mono)', marginBottom: 2 }}>
              Target 1 (Rs. {t1Price}): <strong>+Rs. {profitT1.toLocaleString()}</strong> <span style={{ fontSize: 10.5 }}>(+{t1Pct}%)</span>
            </div>
            <div style={{ fontSize: 12, fontWeight: 800, color: '#10b981', fontFamily: 'var(--font-mono)' }}>
              Target 2 (Rs. {t2Price}): <strong>+Rs. {profitT2.toLocaleString()}</strong> <span style={{ fontSize: 10.5 }}>(+{t2Pct}%)</span>
            </div>
            <div style={{ fontSize: 10, color: '#6ee7b7', marginTop: 3 }}>
              Deducts 5.0% ST CGT & all exit fees
            </div>
          </div>

          {/* Box 3: Maximum Risk */}
          <div style={{ background: 'rgba(244, 63, 94, 0.05)', border: '1px solid rgba(244, 63, 94, 0.2)', borderRadius: 10, padding: 12 }}>
            <div style={{ fontSize: 10.5, fontWeight: 800, color: '#f43f5e', textTransform: 'uppercase', marginBottom: 4 }}>
              Maximum Risk (Stop-Loss)
            </div>
            <div style={{ fontSize: 14, fontWeight: 900, color: '#f43f5e', fontFamily: 'var(--font-mono)' }}>
              -Rs. {Math.abs(lossSL).toLocaleString()} max loss
            </div>
            <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 4, fontFamily: 'var(--font-mono)' }}>
              Trigger: <strong style={{ color: '#fda4af' }}>Rs. {slPrice}</strong> ({slPct}% net risk incl. fees)
              <div style={{ fontSize: 10, color: '#64748b', marginTop: 2 }}>
                Protects Rs. {Math.round(buyCalc.totalAmount - Math.abs(lossSL)).toLocaleString()} of capital
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Step-by-Step Action Plan Banner */}
      <div style={{
        background: planBg,
        border: `1px solid ${planBorder}`,
        borderRadius: 12,
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: 4
      }}>
        <div style={{ fontSize: 12.5, fontWeight: 900, color: '#ffffff' }}>
          {planTitle}
        </div>
        <div style={{ fontSize: 12, color: '#e2e8f0', lineHeight: 1.5 }}>
          {planText}
        </div>
      </div>
    </div>
  );
}

export default function StockDetailModal({
  stock,
  allStocks = [],
  onClose,
  marketStatus: propMarketStatus,
  initialTab,
  selectedDate: propSelectedDate = '',
  sessionDate: propSessionDate = '',
  date: propDate = '',
}) {
  const appNow = getAppNow();
  const todayIso = formatNptDateIso(appNow);
  const marketStatus = useMemo(() => propMarketStatus || getDetailedMarketStatus(appNow), [propMarketStatus, appNow]);
  const lastClosedSession = marketStatus?.lastClosedSessionDate || latestTradingSession(appNow, true);
  const maxAllowedSessionDate = marketStatus?.isOpen ? todayIso : (lastClosedSession <= todayIso ? lastClosedSession : todayIso);
  const rawPropDate = (typeof stock === 'object' && stock?.isHistoricalSession)
    ? (propSelectedDate || propSessionDate || propDate || stock?.sessionDate || stock?.businessDate || stock?.date || '')
    : (propSelectedDate && propSelectedDate !== getLatestTradingDateStr() && propSelectedDate !== 'latest' && propSelectedDate !== '' ? propSelectedDate : '');
  const initialEffectiveDate = (rawPropDate && rawPropDate > maxAllowedSessionDate) ? '' : rawPropDate;
  const { activeTab: globalActiveTab, setActiveTab: setGlobalActiveTab } = useNavigation();
  const normalizeModalTab = (tabName) => {
    if (!tabName) return '';
    return tabName === 'broker' ? 'broker_analysis' : tabName;
  };
  const [activeTab, setActiveTab] = useState(() => {
    const requested = normalizeModalTab(typeof stock === 'object' ? stock?.initialTab : '') || normalizeModalTab(initialTab);
    if (requested) return requested;
    return getSniperFocusMode() ? SNIPER_STOCK_TAB_IDS[0] : 'overview';
  });
  const [tabCategory, setTabCategory] = useState(() => {
    const requested = normalizeModalTab(typeof stock === 'object' ? stock?.initialTab : '') || normalizeModalTab(initialTab);
    if (requested && !SNIPER_STOCK_TAB_IDS.includes(requested)) return 'all';
    return getSniperFocusMode() ? 'sniper' : 'all';
  }); // 'all' | 'sniper' | 'trading' | 'financials' | 'tools'

  useEffect(() => {
    const onSniperModeChanged = (e) => {
      const enabled = e?.detail && typeof e.detail.enabled === 'boolean' ? e.detail.enabled : getSniperFocusMode();
      setTabCategory(enabled ? 'sniper' : 'all');
      if (enabled) {
        setActiveTab((prev) => (SNIPER_STOCK_TAB_IDS.includes(prev) ? prev : SNIPER_STOCK_TAB_IDS[0]));
      }
    };
    window.addEventListener(SNIPER_MODE_EVENT, onSniperModeChanged);
    return () => window.removeEventListener(SNIPER_MODE_EVENT, onSniperModeChanged);
  }, []);

  useEffect(() => {
    const requested = normalizeModalTab(typeof stock === 'object' ? stock?.initialTab : '') || normalizeModalTab(initialTab);
    if (requested) {
      setActiveTab(requested);
      if (!SNIPER_STOCK_TAB_IDS.includes(requested)) {
        setTabCategory('all');
      }
    }
  }, [stock?.symbol, stock?.initialTab, initialTab]);
  const tabBarRef = useRef(null);
  const [chartTimeframe, setChartTimeframe] = useState('1M');
  const [chartMode, setChartMode] = useState('line');
  const [liveDetail, setLiveDetail] = useState(null);
  const initialSym = (
    typeof stock === 'string'
      ? stock
      : (stock?.symbol || stock?.stockSymbol || stock?.sym || stock?.scrip || stock?.ticker || stock?.item?.symbol || stock?.name || '')
  ).toUpperCase();
  const [isFavorite, setIsFavorite] = useState(() => isWatched(initialSym));
  const [showAdvancedModal, setShowAdvancedModal] = useState(false);
  const [showAlertModal, setShowAlertModal] = useState(false);
  const [showHubModal, setShowHubModal] = useState(false);
  const [corporateAlert, setCorporateAlert] = useState(null);
  const [historyTimeframe, setHistoryTimeframe] = useState('1Y');
  const scrollRef = useRef(null);

  // Auto-scroll active tab into view smoothly
  useEffect(() => {
    if (tabBarRef.current) {
      const activeBtn = tabBarRef.current.querySelector('[data-active="true"]');
      if (activeBtn) {
        activeBtn.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
      }
    }
  }, [activeTab]);

  // ── Real data state (declared before useMemo/useCallback dependencies) ──
  const [history, setHistory] = useState(() => {
    const cached = getCachedRealPriceHistory(initialSym);
    if (Array.isArray(cached) && cached.length > 0) {
      return cached.map(item => ({
        date: item.date,
        time: item.date,
        open: Number(item.open) || Number(item.close),
        high: Number(item.high) || Number(item.close),
        low: Number(item.low) || Number(item.close),
        close: Number(item.close),
        volume: Number(item.volume) || 0
      }));
    }
    return [];
  });
  const [realPriceHistory, setRealPriceHistory] = useState(() => {
    const cached = getCachedRealPriceHistory(initialSym);
    if (Array.isArray(cached) && cached.length > 0) return cached;
    return (Array.isArray(stock?.history) && stock.history.length > 0) ? stock.history : (Array.isArray(stock?.candles) ? stock.candles : null);
  });
  const [realHistoryLoading, setRealHistoryLoading] = useState(() => {
    const cached = getCachedRealPriceHistory(initialSym);
    return !(Array.isArray(cached) && cached.length > 0);
  });
  const [historyFilterDate, setHistoryFilterDate] = useState(initialEffectiveDate);
  const [realFloorsheet, setRealFloorsheet] = useState(null);
  const [floorsheetLoading, setFloorsheetLoading] = useState(false);
  const [floorsheetPage, setFloorsheetPage] = useState(1);
  const [floorsheetPageSize, setFloorsheetPageSize] = useState(50);
  const [availableTradingDates, setAvailableTradingDates] = useState([]);
  const [modalSessionDate, setModalSessionDate] = useState(initialEffectiveDate);
  const [floorsheetDate, setFloorsheetDate] = useState(initialEffectiveDate);
  const [floorsheetBuyerInput, setFloorsheetBuyerInput] = useState('');
  const [floorsheetSellerInput, setFloorsheetSellerInput] = useState('');
  const [floorsheetAppliedBuyer, setFloorsheetAppliedBuyer] = useState('');
  const [floorsheetAppliedSeller, setFloorsheetAppliedSeller] = useState('');
  const [floorsheetSubTab, setFloorsheetSubTab] = useState('floorsheet'); // 'floorsheet' | 'bulk' | 'price_volume'
  const [showFloorsheetExportHub, setShowFloorsheetExportHub] = useState(false);
  const [fsExportDataset, setFsExportDataset] = useState('transactions');
  const [fsExportDateMode, setFsExportDateMode] = useState('current'); // 'current' | 'days' | 'range'
  const [fsExportDays, setFsExportDays] = useState(7);
  const [fsExportFromDate, setFsExportFromDate] = useState('');
  const [fsExportToDate, setFsExportToDate] = useState('');
  const [fsExportBrokerAny, setFsExportBrokerAny] = useState('');
  const [fsExportFormat, setFsExportFormat] = useState('csv');
  const [fsExporting, setFsExporting] = useState(false);
  const [fsExportNotice, setFsExportNotice] = useState('');
  const [realBrokerAnalysis, setRealBrokerAnalysis] = useState(() => {
    const cached1D = getCachedRealBrokerAnalysis(initialSym, 1);
    if (cached1D) return cached1D;
    const parentBa = stock?.brokerAnalysis || stock?.realBrokerAnalysis;
    // Guard: only accept parent brokerAnalysis if strictly for 1 session!
    // Stocks passed from multi-day scanners or 30D radars have multi-day timeframes which poison 1D state
    if (parentBa && (parentBa.tradingDays === 1 || parentBa.timeframeDays === 1 || parentBa.timeframe === '1D' || parentBa.days === 1)) {
      return parentBa;
    }
    return null;
  });
  const [broker1DData, setBroker1DData] = useState(() => {
    const cached1D = getCachedRealBrokerAnalysis(initialSym, 1);
    if (cached1D) return cached1D;
    const parentBa = stock?.brokerAnalysis || stock?.realBrokerAnalysis;
    if (parentBa && (parentBa.tradingDays === 1 || parentBa.timeframeDays === 1 || parentBa.timeframe === '1D' || parentBa.days === 1)) {
      return parentBa;
    }
    return null;
  });
  const [allTimeBrokerAnalysis, setAllTimeBrokerAnalysis] = useState(() => {
    const cached = getCachedRealBrokerAnalysis(initialSym, 'all');
    if (cached) return cached;
    const cum = getCumulativeBrokerData(initialSym);
    if (!cum) return null;
    const topAccs = (cum.allHoldings || cum.topHoldings || cum.topAccumulators || []).map(a => ({
      broker: String(a.broker || a.brokerId || a.id),
      id: String(a.broker || a.brokerId || a.id),
      brokerId: String(a.broker || a.brokerId || a.id),
      name: getBrokerName(String(a.broker || a.brokerId || a.id)),
      netQty: Number(a.netQty || 0),
      signedHoldQty: Number(a.netQty || 0),
      totalHeldQty: Math.max(0, Number(a.netQty || 0)),
      holdQty: Math.max(0, Number(a.netQty || 0)),
      buyQty: Number(a.buyVol || a.buyQty || a.netQty || 0),
      sellQty: Number(a.sellVol || a.sellQty || 0),
      avgBuyRate: Number(a.avgBuyRate || a.avgBuyPrice || 0),
      avgBuyPrice: Number(a.avgBuyRate || a.avgBuyPrice || 0)
    }));
    const topDists = (cum.allDistributors || cum.topDistributors || []).map(d => ({
      broker: String(d.broker || d.brokerId || d.id),
      id: String(d.broker || d.brokerId || d.id),
      brokerId: String(d.broker || d.brokerId || d.id),
      name: getBrokerName(String(d.broker || d.brokerId || d.id)),
      netQty: Number(d.netQty || 0),
      signedHoldQty: Number(d.netQty || 0),
      holdQty: 0,
      totalHeldQty: 0,
      sellQty: Number(d.sellVol || d.sellQty || Math.abs(d.netQty || 0)),
      avgSellRate: Number(d.avgSellRate || d.avgSellPrice || 0)
    }));
    const totalHeld = Number(cum.totalSharesHeldTillNow || cum.totalHoldQty || 0) || topAccs.reduce((s, a) => s + (a.netQty > 0 ? a.netQty : 0), 0);
    const tradingSessions = Number(cum.coverage?.sessionCount || cum.coverage?.tradingDays || cum.tradingDays || cum.timeframeDays || 42);
    const coverageObj = cum.coverage || {
      startDate: '2026-08-27',
      endDate: latestTradingSession(new Date(), !isMarketOpen(new Date())),
      sessionCount: tradingSessions,
      tradingDays: tradingSessions,
      isLifetime: false,
      label: `Since 2026-08-27 (${tradingSessions} sessions)`,
      disclaimer: `Covered from 2026-08-27 (${tradingSessions} sessions). Pre-2026-08-27 baseline unknown. Unadjusted for corporate actions.`,
      isLiveIncomplete: false,
      lastUpdated: new Date().toISOString()
    };
    return {
      symbol: initialSym,
      timeframe: 'ALL',
      timeframeDays: tradingSessions,
      tradingDays: tradingSessions,
      totalSharesHeldTillNow: totalHeld,
      totalHoldQty: totalHeld,
      coverage: coverageObj,
      topHoldings: topAccs,
      allHoldings: topAccs,
      topBuyers: topAccs,
      topSellers: topDists,
      topAccumulators: topAccs,
      topDistributors: topDists,
      allDistributors: topDists,
      topHoldingBroker: topAccs[0] || null,
      topAccumulator: topAccs[0] || null,
      brokers: [...topAccs, ...topDists],
      allBrokers: [...topAccs, ...topDists],
      avgBuyingPrice: cum.institutionalCostBasis || topAccs[0]?.avgBuyRate || 0,
      avgAccumulatorBuyPrice: cum.institutionalCostBasis || topAccs[0]?.avgBuyRate || 0,
      isReal: true
    };
  });
  const [overviewBrokerTapeMode, setOverviewBrokerTapeMode] = useState('1D_LIVE'); // '1D_LIVE' | '5D_SWING' | 'ALL_TIME'
  const [brokerAnalysisLoading, setBrokerAnalysisLoading] = useState(false);
  const [brokerDays, setBrokerDays] = useState(1);
  const [brokerDate, setBrokerDate] = useState(initialEffectiveDate);
  const [realMarketDepth, setRealMarketDepth] = useState(null);
  const [marketDepthLoading, setMarketDepthLoading] = useState(false);
  const [brokerAccumPeriod, setBrokerAccumPeriod] = useState('5D');
  const [brokerAccumData, setBrokerAccumData] = useState(null);
  const [brokerAccumLoading, setBrokerAccumLoading] = useState(false);
  const [broker5DData, setBroker5DData] = useState(() => {
    return getCachedRealBrokerAnalysis(initialSym, 5) || null;
  });
  const [broker5DLoading, setBroker5DLoading] = useState(false);
  const [broker15DData, setBroker15DData] = useState(() => {
    return getCachedRealBrokerAnalysis(initialSym, 15) || null;
  });
  const [broker30DData, setBroker30DData] = useState(() => {
    return getCachedRealBrokerAnalysis(initialSym, 30) || null;
  });
  const [depthHistorySnaps, setDepthHistorySnaps] = useState([]);
  const [dividendHistory, setDividendHistory] = useState(null);
  const [dividendLoading, setDividendLoading] = useState(false);
  const [compareSymbol, setCompareSymbol] = useState('');
  const [compareData, setCompareData] = useState(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [comparePeer, setComparePeer] = useState(null);
  const [peerPriceHistory, setPeerPriceHistory] = useState([]);
  const [compareError, setCompareError] = useState('');
  const floorsheetSeqRef = useRef(0);
  const brokerSeqRef = useRef(0);
  const depthSeqRef = useRef(0);
  const brokerAccumSeqRef = useRef(0);
  const compareSeqRef = useRef(0);
  const historySeqRef = useRef(0);
  const aiSeqRef = useRef(0);
  const broker5DSeqRef = useRef(0);
  const brokerDaysRef = useRef(brokerDays);
  const brokerDateRef = useRef(brokerDate);
  const floorsheetRef = useRef(realFloorsheet);
  const floorsheetDateRef = useRef(floorsheetDate);
  const activeSymbolRef = useRef(initialSym);
  useEffect(() => { brokerDaysRef.current = brokerDays; }, [brokerDays]);
  useEffect(() => { brokerDateRef.current = brokerDate; }, [brokerDate]);
  useEffect(() => { floorsheetRef.current = realFloorsheet; }, [realFloorsheet]);
  useEffect(() => { floorsheetDateRef.current = floorsheetDate; }, [floorsheetDate]);
  const [liveQuote, setLiveQuote] = useState(null);
  const [clockTime, setClockTime] = useState(() => getDetailedMarketStatus().nptTime);
  const [quarterlyReports, setQuarterlyReports] = useState([]);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState('');
  const [ledgerTelemetry, setLedgerTelemetry] = useState(null);

  // Register mobile back gesture and desktop Escape key so both close this modal cleanly
  useBackHandler(() => {
    onClose();
    return true;
  }, true, 100);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // Normalize incoming stock (if symbol string was passed, find it in allStocks)
  const resolvedStock = useMemo(() => {
    if (!stock) return null;
    if (typeof stock === 'string') {
      const found = allStocks.find(s => s && s.symbol === stock.toUpperCase());
      return found || { symbol: stock.toUpperCase(), name: stock.toUpperCase(), ltp: 0, pChange: 0, sector: 'Others' };
    }
    if (typeof stock === 'object') {
      const sym = (stock.symbol || stock.stockSymbol || stock.sym || stock.scrip || stock.ticker || stock.item?.symbol || stock.name || '').toUpperCase();
      if (!sym) return { symbol: 'STOCK', name: 'Stock Details', ltp: 0, pChange: 0, sector: 'Others' };
      const found = allStocks.find(s => s && s.symbol === sym);
      if (!found) return { ...stock, symbol: sym };
      return {
        ...stock,
        ...found,
        ltp: Number(found.ltp || stock.ltp || 0),
        pChange: Number(found.pChange !== undefined ? found.pChange : (stock.pChange !== undefined ? stock.pChange : 0)),
        change: Number(found.change !== undefined ? found.change : (stock.change !== undefined ? stock.change : 0)),
        volume: Number(found.volume || stock.volume || 0),
        turnover: Number(found.turnover || stock.turnover || 0),
        high: Number(found.high || stock.high || 0),
        low: Number(found.low || stock.low || 0),
        open: Number(found.open || stock.open || 0),
        prevClose: Number(found.prevClose || stock.prevClose || 0),
        name: (stock.name && stock.name !== stock.symbol && stock.name !== 'Unknown') ? stock.name : (found.companyName || found.name || stock.symbol),
        companyName: (stock.companyName && stock.companyName !== stock.symbol && stock.companyName !== 'Unknown') ? stock.companyName : (found.companyName || found.name || stock.symbol),
        sector: (stock.sector && stock.sector !== 'Unknown' && stock.sector !== 'NEPSE') ? stock.sector : (found.sector || 'Others')
      };
    }
    return null;
  }, [stock, allStocks]);

  // Real-time Push SSE Subscriptions for Live Trading Hours (0ms push for Quote, L2 Depth & Floorsheet Tape)
  const { quote: sseQuote, depth: sseDepth, recentTrades: sseTrades } = useTodayLiveTickStream(
    isMarketOpen() ? (resolvedStock?.symbol || initialSym) : null
  );
  useEffect(() => {
    if (!isMarketOpen() || !sseQuote || !(Number(sseQuote.ltp) > 0)) return;
    setLiveQuote(prev => {
      const merged = mergeSseQuoteTick(prev, sseQuote, resolvedStock);
      if (!merged) return prev;
      return {
        ...merged,
        symbol: resolvedStock?.symbol || initialSym,
      };
    });
  }, [sseQuote, resolvedStock, initialSym]);

  useEffect(() => {
    if (!isMarketOpen() || !sseDepth || (!Array.isArray(sseDepth.bids) && !Array.isArray(sseDepth.asks))) return;
    if ((sseDepth.bids?.length || 0) === 0 && (sseDepth.asks?.length || 0) === 0) return;
    setRealMarketDepth(prev => ({
      ...(prev || {}),
      symbol: resolvedStock?.symbol || initialSym,
      bids: sseDepth.bids || [],
      asks: sseDepth.asks || [],
      totalBidQty: Number(sseDepth.total_buy_qty || 0),
      totalAskQty: Number(sseDepth.total_sell_qty || 0),
      obir: Number(((sseDepth.order_book_imbalance_pct || 0) / 100).toFixed(4)),
      spread: Number(sseDepth.spread_npr || 0),
      isOffMarket: false,
      isFallback: false,
      source: 'sse_live_depth',
      fetchedAt: new Date().toISOString()
    }));
  }, [sseDepth, resolvedStock?.symbol, initialSym]);

  useEffect(() => {
    const sym = resolvedStock?.symbol || initialSym;
    if (!sym || !isMarketOpen() || floorsheetDate) return;
    return subscribeToFloorsheetStream(sym, (incomingContracts) => {
      if (!Array.isArray(incomingContracts) || incomingContracts.length === 0) return;
      setRealFloorsheet(prev => {
        const existing = prev?.rows || [];
        const seen = new Set(existing.map(r => String(r.contractId || r.contractNo)));
        const fresh = incomingContracts.filter(r => {
          const cid = String(r.contractId || r.contractNo || r.id || '').trim();
          return cid ? !seen.has(cid) : false;
        });
        if (fresh.length === 0) return prev;
        const mergedRows = [...fresh, ...existing];
        const freshQty = fresh.reduce((sum, r) => sum + Number(r.qty || r.quantity || r.contractQuantity || 0), 0);
        const freshAmt = fresh.reduce((sum, r) => sum + Number(r.amount || r.contractAmount || (Number(r.qty || r.quantity || 0) * Number(r.rate || r.contractRate || 0))), 0);
        const prevBulk = Array.isArray(prev?.bulkTransactions) ? prev.bulkTransactions : [];
        const freshBulk = fresh.filter(r => Number(r.qty || r.quantity || r.contractQuantity || 0) >= 1000 || Number(r.amount || r.contractAmount || 0) >= 500000);
        return {
          ...(prev || {}),
          rows: mergedRows,
          trades: mergedRows,
          totalElements: Number(prev?.totalElements || existing.length) + fresh.length,
          totalTrades: Number(prev?.totalTrades || prev?.totalElements || existing.length) + fresh.length,
          totalQty: Number(prev?.totalQty || prev?.totalQuantity || 0) + freshQty,
          totalQuantity: Number(prev?.totalQuantity || prev?.totalQty || 0) + freshQty,
          totalAmount: +(Number(prev?.totalAmount || 0) + freshAmt).toFixed(2),
          bulkTransactions: [...freshBulk, ...prevBulk].slice(0, 100),
          source: 'sse_live_floorsheet'
        };
      });
    });
  }, [resolvedStock?.symbol, initialSym, floorsheetDate]);

  // Sync watchlist status dynamically
  useEffect(() => {
    const sym = resolvedStock?.symbol;
    if (sym) {
      setIsFavorite(isWatched(sym));
    }
    const onWatchlistChange = () => {
      if (sym) setIsFavorite(isWatched(sym));
    };
    window.addEventListener('nepse_watchlist_updated', onWatchlistChange);
    window.addEventListener('watchlist_updated', onWatchlistChange);
    return () => {
      window.removeEventListener('nepse_watchlist_updated', onWatchlistChange);
      window.removeEventListener('watchlist_updated', onWatchlistChange);
    };
  }, [resolvedStock]);

  // Fix 2: Reset broker and symbol-scoped states immediately on symbol change to prevent cross-stock contamination
  useEffect(() => {
    const sym = resolvedStock?.symbol;
    if (!sym) return;
    activeSymbolRef.current = sym;
    floorsheetSeqRef.current += 1;
    brokerSeqRef.current += 1;
    depthSeqRef.current += 1;
    setRealBrokerAnalysis(null);
    setBroker1DData(null);
    setBroker5DData(null);
    setBroker15DData(null);
    setBroker30DData(null);
    setDepthHistorySnaps([]);
    setBrokerAnalysisLoading(false);
    setRealFloorsheet(null);
    setFloorsheetLoading(false);
    setRealMarketDepth(null);
    setMarketDepthLoading(false);
    setAiResult('');
    setLedgerTelemetry(null);
    if (isMarketOpen()) {
      setModalSessionDate('');
      setFloorsheetDate('');
      setBrokerDate('');
    }
  }, [resolvedStock?.symbol]);

  // Rolling 25-snapshot L2 depth ring buffer for live Wall-Pull Spoof detection
  useEffect(() => {
    if (!realMarketDepth || realMarketDepth.isOffMarket || realMarketDepth.isUnavailable) return;
    const bids = Array.isArray(realMarketDepth.bids) ? realMarketDepth.bids.slice(0, 5) : [];
    const asks = Array.isArray(realMarketDepth.asks) ? realMarketDepth.asks.slice(0, 5) : [];
    if (bids.length === 0 && asks.length === 0) return;
    setDepthHistorySnaps(prev => {
      const last = prev[prev.length - 1];
      if (
        last &&
        last.bids?.[0]?.price === bids[0]?.price &&
        last.bids?.[0]?.quantity === bids[0]?.quantity &&
        last.asks?.[0]?.price === asks[0]?.price &&
        last.asks?.[0]?.quantity === asks[0]?.quantity &&
        (Date.now() - last.ts) < 5000
      ) {
        return prev;
      }
      return [...prev.slice(-24), { ts: Date.now(), bids, asks }];
    });
  }, [realMarketDepth]);

  // Preload verified available trading sessions on mount
  useEffect(() => {
    fetchAvailableTradingDates().then(dates => {
      if (Array.isArray(dates) && dates.length > 0) {
        setAvailableTradingDates(dates);
      }
    }).catch(() => {});
  }, []);

  // ── High-Frequency Real-Time Live Price & Market Depth Ticker ──
  useEffect(() => {
    const sym = resolvedStock?.symbol;
    if (!sym) return;

    let isMounted = true;
    let quoteInFlight = false;
    let depthInFlight = false;
    let brokerInFlight = false;
    let fsInFlight = false;

    const applyPolledQuote = (q) => {
      if (!isMounted || !q || !(q.ltp > 0)) return;
      const isHistFallback = String(q.source || '').startsWith('HISTORICAL');
      setLiveQuote(prev => {
        if (isMarketOpen() && isHistFallback && prev?.ltp > 0 && !String(prev.source || '').startsWith('HISTORICAL')) {
          return prev;
        }
        if (
          prev &&
          prev.ltp === q.ltp &&
          prev.previousClose === q.previousClose &&
          prev.change === q.change &&
          prev.volume === q.volume &&
          prev.high === q.high &&
          prev.low === q.low &&
          prev.trades === q.trades
        ) {
          return prev;
        }
        return q;
      });
    };

    // Immediately fetch single-stock live quote on modal open
    fetchLiveStockQuote(sym).then(applyPolledQuote).catch(() => {});

    let liveTickCount = 0;
    // Clock and active quote ticker
    const tickInterval = setInterval(() => {
      if (!isMounted) return;
      liveTickCount++;
      const ms = getDetailedMarketStatus();
      setClockTime(ms.nptTime);

      if (ms.isOpen || ms.isPreOpen) {
        if (!quoteInFlight) {
          quoteInFlight = true;
          fetchLiveStockQuote(sym).then(applyPolledQuote).catch(() => {}).finally(() => { quoteInFlight = false; });
        }

        // Proactively refresh market depth, broker flow, and live floorsheet ONLY for the active visible tab (skip if shadowed by HubModal)
        if (!showHubModal && (
          activeTab === 'depth_broker' ||
          activeTab === 'market_depth' ||
          activeTab === 'broker_analysis' ||
          activeTab === 'floorsheet' ||
          activeTab === 'overview'
        )) {
          if (!depthInFlight && (activeTab === 'market_depth' || activeTab === 'depth_broker' || (activeTab === 'overview' && liveTickCount % 2 === 0))) {
            depthInFlight = true;
            fetchMarketDepth(sym, ms.isOpen ? '' : modalSessionDate).then(depth => {
              if (isMounted && depth) {
                setRealMarketDepth(prev => (prev && !prev.isFallback && depth.isFallback) ? prev : depth);
              }
            }).catch(() => {}).finally(() => { depthInFlight = false; });
          }

          // Refresh live intraday broker execution data every 10 seconds ONLY when viewing 1D live session
          if (!brokerInFlight && ms.isOpen && !brokerDateRef.current && brokerDaysRef.current === 1 && liveTickCount % 4 === 0) {
            brokerInFlight = true;
            fetchRealBrokerAnalysis(sym, 1, { refresh: true }).then(ba => {
              if (isMounted && ba && brokerDaysRef.current === 1 && !brokerDateRef.current) {
                setRealBrokerAnalysis(ba);
                setBroker1DData(ba);
              }
            }).catch(() => {}).finally(() => { brokerInFlight = false; });
          }

          // Refresh live intraday floorsheet tape every 5 seconds ONLY during live active session when no past date is selected
          if (!fsInFlight && ms.isOpen && !floorsheetDateRef.current && liveTickCount % 2 === 0 && (activeTab === 'overview' || activeTab === 'floorsheet' || activeTab === 'market_depth' || activeTab === 'depth_broker')) {
            fsInFlight = true;
            const lastSeenId = floorsheetRef.current?.rows?.[0]?.contractId || floorsheetRef.current?.rows?.[0]?.contractNo || '';
            fetchRealFloorsheet(sym, '', 1, 500, { refresh: true, sinceContractId: lastSeenId }).then(fs => {
              if (isMounted && fs && Array.isArray(fs.rows) && fs.rows.length > 0) {
                if (!lastSeenId) {
                  setRealFloorsheet(fs);
                } else {
                  setRealFloorsheet(prev => {
                    const existing = prev?.rows || [];
                    const seen = new Set(existing.map(r => String(r.contractId || r.contractNo)));
                    const fresh = fs.rows.filter(r => !seen.has(String(r.contractId || r.contractNo)));
                    if (fresh.length === 0) return prev;
                    const freshQty = fresh.reduce((sum, r) => sum + Number(r.qty || r.quantity || 0), 0);
                    const freshAmt = fresh.reduce((sum, r) => sum + Number(r.amount || (Number(r.qty || r.quantity || 0) * Number(r.rate || 0))), 0);
                    const prevBulk = Array.isArray(prev?.bulkTransactions) ? prev.bulkTransactions : [];
                    const freshBulk = fresh.filter(r => Number(r.qty || r.quantity || 0) >= 1000 || Number(r.amount || 0) >= 500000);
                    const pvMap = new Map();
                    for (const br of (prev?.priceVolumeBreakdown || [])) {
                      if (br?.price != null) pvMap.set(Number(br.price), { ...br });
                    }
                    for (const r of fresh) {
                      const px = Number(r.rate || r.contractRate || 0);
                      const q = Number(r.qty || r.quantity || 0);
                      const a = Number(r.amount || (px * q) || 0);
                      if (px > 0 && q > 0) {
                        const ex = pvMap.get(px) || { price: px, volume: 0, trades: 0, amount: 0 };
                        ex.volume += q;
                        ex.trades += 1;
                        ex.amount += a;
                        pvMap.set(px, ex);
                      }
                    }
                    return {
                      ...prev,
                      ...fs,
                      rows: [...fresh, ...existing],
                      trades: [...fresh, ...existing],
                      totalElements: Number(prev?.totalElements || existing.length) + fresh.length,
                      totalTrades: Number(prev?.totalTrades || prev?.totalElements || existing.length) + fresh.length,
                      totalQty: Number(prev?.totalQty || prev?.totalQuantity || 0) + freshQty,
                      totalQuantity: Number(prev?.totalQuantity || prev?.totalQty || 0) + freshQty,
                      totalAmount: +(Number(prev?.totalAmount || 0) + freshAmt).toFixed(2),
                      priceVolumeBreakdown: Array.from(pvMap.values()).sort((a, b) => b.volume - a.volume),
                      bulkTransactions: [...freshBulk, ...prevBulk].slice(0, 100)
                    };
                  });
                }
              }
            }).catch(() => {}).finally(() => { fsInFlight = false; });
          }
        }
      }
    }, 2500);

    return () => {
      isMounted = false;
      clearInterval(tickInterval);
    };
  }, [resolvedStock?.symbol, activeTab, modalSessionDate, showHubModal]);

  // Derived stock merged with live fundamentals with complete null safety (Strictly NO mock data)
  const d = useMemo(() => {
    const s = resolvedStock || { symbol: 'STOCK', name: 'Stock Details', ltp: 0, pChange: 0, sector: 'Others' };
    
    // Live exchange price from single-stock quote or active market feed (allStocks) ALWAYS takes absolute priority
    const quoteLtp = Number(liveQuote?.ltp || liveQuote?.closePrice || 0);
    const liveLtp = quoteLtp > 0 ? quoteLtp : Number(s.ltp || s.closePrice || s.latestPrice || s.price || 0);
    let ltp = liveLtp > 0 ? liveLtp : Number(liveDetail?.closePrice || liveDetail?.marketPrice || 0);
    if (ltp <= 0 && Array.isArray(realPriceHistory) && realPriceHistory.length > 0) {
      ltp = Number(realPriceHistory[realPriceHistory.length - 1]?.close || realPriceHistory[0]?.close || 0);
    }
    if (ltp <= 0) {
      ltp = Number(s.prevClose || s.previousClose || s.high || 0);
    }

    let livePChange = Number(
      liveQuote?.pChange !== undefined ? liveQuote.pChange :
      (s.pChange !== undefined ? s.pChange : (s.percentageChange !== undefined ? s.percentageChange : (liveDetail?.pChange || 0)))
    );
    let liveChange = Number(
      liveQuote?.change !== undefined ? liveQuote.change :
      (s.change !== undefined ? s.change : (liveDetail?.change || 0))
    );
    let liveOpen = Number(liveQuote?.open || s.open || s.openPrice || liveDetail?.openPrice || ltp);
    let rawHigh = Number(liveQuote?.high || s.high || s.highPrice || liveDetail?.highPrice || ltp);
    let rawLow = Number(liveQuote?.low || s.low || s.lowPrice || liveDetail?.lowPrice || ltp);
    let livePrevClose = Number(liveQuote?.previousClose || liveQuote?.prevClose || s.prevClose || s.previousClose || liveDetail?.prevClose || (ltp > 0 ? ltp - liveChange : ltp));

    // Historical candle fallbacks when live quote/summary lacks session High/Low/Open/PrevClose
    const latestHistCandle = (Array.isArray(realPriceHistory) && realPriceHistory.length > 0) ? realPriceHistory[realPriceHistory.length - 1] : null;
    const prevHistCandle = (Array.isArray(realPriceHistory) && realPriceHistory.length > 1) ? realPriceHistory[realPriceHistory.length - 2] : null;

    if (!modalSessionDate && latestHistCandle) {
      if ((!liveQuote?.high && !s.high && !s.highPrice && !liveDetail?.highPrice) || (rawHigh === ltp && rawLow === ltp && Number(latestHistCandle.high) > ltp)) {
        if (Number(latestHistCandle.high) > 0) rawHigh = Number(latestHistCandle.high);
      }
      if ((!liveQuote?.low && !s.low && !s.lowPrice && !liveDetail?.lowPrice) || (rawHigh === ltp && rawLow === ltp && Number(latestHistCandle.low) < ltp)) {
        if (Number(latestHistCandle.low) > 0) rawLow = Number(latestHistCandle.low);
      }
      if ((!liveQuote?.open && !s.open && !s.openPrice && !liveDetail?.openPrice) || (liveOpen === ltp && Number(latestHistCandle.open) > 0)) {
        if (Number(latestHistCandle.open) > 0) liveOpen = Number(latestHistCandle.open);
      }
      if (!liveQuote?.previousClose && !liveQuote?.prevClose && !s.prevClose && !s.previousClose && !liveDetail?.prevClose) {
        const fallbackPc = Number(prevHistCandle?.close || latestHistCandle.prevClose || 0);
        if (fallbackPc > 0) livePrevClose = fallbackPc;
      }
    }

    const quoteDate = String(liveQuote?.businessDate || s.businessDate || s.date || '').trim().slice(0, 10);
    const activeTodayIso = formatNptDateIso(getAppNow());
    const reconciledQuote = reconcileDisplayQuote({
      ltp,
      prevClose: livePrevClose,
      change: liveChange,
      pChange: livePChange,
      businessDate: quoteDate,
      activeSessionDate: activeTodayIso,
      isMarketOpen: isMarketOpen(),
    });
    livePrevClose = reconciledQuote.prevClose;
    liveChange = reconciledQuote.change;
    livePChange = reconciledQuote.pChange;

    const pricePoints = [ltp, liveOpen, rawHigh, rawLow].filter(p => typeof p === 'number' && !isNaN(p) && p > 0);
    let liveHigh = pricePoints.length > 0 ? Math.max(...pricePoints) : ltp;
    let liveLow = pricePoints.length > 0 ? Math.min(...pricePoints) : ltp;

    let sessionCandle = null;
    if (modalSessionDate && Array.isArray(realPriceHistory) && realPriceHistory.length > 0) {
      const matchIdx = realPriceHistory.findIndex(c => c && c.date === modalSessionDate);
      if (matchIdx !== -1) {
        sessionCandle = realPriceHistory[matchIdx];
        const prevC = matchIdx > 0 ? realPriceHistory[matchIdx - 1] : null;
        ltp = Number(sessionCandle.close || sessionCandle.ltp || ltp);
        liveOpen = Number(sessionCandle.open || ltp);
        liveHigh = Number(sessionCandle.high || ltp);
        liveLow = Number(sessionCandle.low || ltp);
        livePrevClose = prevC ? Number(prevC.close) : Number(sessionCandle.prevClose || liveOpen);
        liveChange = Number((ltp - livePrevClose).toFixed(2));
        livePChange = livePrevClose > 0 ? Number(((liveChange / livePrevClose) * 100).toFixed(2)) : 0;
      }
    }

    // Derive 52W High / Low from real price history (strictly 52 weeks = ~260 trading days) if not in liveDetail
    let histHigh = 0;
    let histLow = 0;
    if (realPriceHistory && realPriceHistory.length > 0) {
      const last52wCandles = realPriceHistory.slice(-260);
      histHigh = Math.max(...last52wCandles.map(h => Number(h.high || h.close || 0)));
      const lows = last52wCandles.map(h => Number(h.low || h.close || 0)).filter(p => p > 0);
      if (lows.length > 0) histLow = Math.min(...lows);
    }

    const rawHigh52 = Number(s.high52w || liveDetail?.high52w || 0);
    const rawLow52 = Number(s.low52w || liveDetail?.low52w || 0);
    const high52w = (rawHigh52 > 0 && histHigh > 0) ? Math.max(rawHigh52, histHigh) : (rawHigh52 || histHigh || (ltp > 0 ? ltp : 0));
    const low52w = (rawLow52 > 0 && histLow > 0) ? Math.min(rawLow52, histLow) : (rawLow52 || histLow || (ltp > 0 ? ltp : 0));

    const cachedFundObj = s.symbol ? getCachedStockFundamentals(s.symbol) : null;
    const isRealEps = (val) => val !== undefined && val !== null && val !== '' && !isNaN(Number(val)) && Number(val) !== 0;
    const isNegativeEps = (val) => val !== undefined && val !== null && !isNaN(Number(val)) && Number(val) < 0;

    const liveEpsRaw = liveDetail?.eps ?? liveDetail?.eps_ttm ?? liveDetail?.epsTtm;
    const stockEpsRaw = s.eps ?? s.eps_ttm ?? s.epsTtm;
    const cachedEpsRaw = cachedFundObj?.eps ?? cachedFundObj?.eps_ttm ?? cachedFundObj?.epsTtm;
    let validEps = undefined;
    if (isRealEps(liveEpsRaw)) validEps = Number(liveEpsRaw);
    else if (isRealEps(stockEpsRaw)) validEps = Number(stockEpsRaw);
    else if (isRealEps(cachedEpsRaw)) validEps = Number(cachedEpsRaw);
    else if (isNegativeEps(liveEpsRaw)) validEps = Number(liveEpsRaw);
    else if (isNegativeEps(stockEpsRaw)) validEps = Number(stockEpsRaw);
    else if (isNegativeEps(cachedEpsRaw)) validEps = Number(cachedEpsRaw);

    const eps = validEps;

    const isRealBv = (val) => val !== undefined && val !== null && val !== '' && !isNaN(Number(val)) && Number(val) > 0;
    const liveBvRaw = liveDetail?.bookValue ?? liveDetail?.bvps ?? liveDetail?.book_value_per_share ?? liveDetail?.bookValuePerShare;
    const stockBvRaw = s.bookValue ?? s.bvps ?? s.bv ?? s.book_value_per_share;
    const cachedBvRaw = cachedFundObj?.bookValue ?? cachedFundObj?.bvps ?? cachedFundObj?.book_value_per_share;
    let validBv = undefined;
    if (isRealBv(liveBvRaw)) validBv = Number(liveBvRaw);
    else if (isRealBv(stockBvRaw)) validBv = Number(stockBvRaw);
    else if (isRealBv(cachedBvRaw)) validBv = Number(cachedBvRaw);

    const bookValue = validBv;

    const liveTrades = sessionCandle
      ? (Number(sessionCandle.trades || 0) || undefined)
      : (Number(
      liveQuote?.trades || liveQuote?.totalTransactions ||
      s.trades || s.totalTrades || s.totalTransactions || s.transactions ||
      liveDetail?.totalTransactions || liveDetail?.trades ||
      (realFloorsheet?.totalElements || (Array.isArray(realFloorsheet?.rows) ? realFloorsheet.rows.length : 0)) ||
      realBrokerAnalysis?.totalTransactions ||
      latestHistCandle?.trades || 0
    ) || undefined);

    const effectiveSector = (s.sector && s.sector !== 'Unknown') ? s.sector : (liveDetail?.sector || 'Others');
    const bench = getSectorBenchmark(effectiveSector);

    const isBenchmarkEstimate = (eps === undefined || bookValue === undefined);

    const rawPe = (eps !== undefined && eps > 0 && ltp > 0)
      ? +(ltp / eps).toFixed(2)
      : (liveDetail?.pe > 0 ? Number(liveDetail.pe) : (s.pe > 0 ? Number(s.pe) : undefined));
    const pe = (rawPe != null && !isNaN(rawPe) && rawPe > 0) ? rawPe : undefined;

    const rawPb = (bookValue !== undefined && bookValue > 0 && ltp > 0)
      ? +(ltp / bookValue).toFixed(2)
      : (liveDetail?.pbv > 0 ? Number(liveDetail.pbv) : (liveDetail?.pb > 0 ? Number(liveDetail.pb) : (s.pbv > 0 ? Number(s.pbv) : (s.pb > 0 ? Number(s.pb) : undefined))));
    const pb = (rawPb != null && !isNaN(rawPb) && rawPb > 0) ? rawPb : undefined;

    const liveRoeRaw = liveDetail?.roe ?? s.roe ?? cachedFundObj?.roe;
    const roe = (liveRoeRaw !== undefined && liveRoeRaw !== null && Number(liveRoeRaw) !== 0 && !isNaN(Number(liveRoeRaw)))
      ? Number(liveRoeRaw)
      : (eps !== undefined && eps > 0 && bookValue !== undefined && bookValue > 0 ? +((eps / bookValue) * 100).toFixed(2) : undefined);

    const parseNumClean = (v) => {
      if (v == null) return 0;
      const num = typeof v === 'string' ? Number(v.replace(/,/g, '').trim()) : Number(v);
      return Number.isFinite(num) ? num : 0;
    };
    const splitShares = (Number(liveDetail?.promoterShares || 0) > 0 && Number(liveDetail?.publicShares || 0) > 0)
      ? Math.round(Number(liveDetail.promoterShares) + Number(liveDetail.publicShares))
      : 0;
    const rawListedVal = parseNumClean(liveDetail?.listedShares || liveDetail?.sharesOutstanding);
    const paidUpVal = parseNumClean(liveDetail?.paidUpCapital || s.paidUpCapital);
    const derivedSharesFromPaidUp = paidUpVal > 0 ? Math.round(paidUpVal / 100) : 0;
    const candidateShares = rawListedVal > 0
      ? (Number.isInteger(rawListedVal)
          ? rawListedVal
          : (splitShares > 0 && Math.abs(splitShares - rawListedVal) / splitShares < 0.01
              ? splitShares
              : (derivedSharesFromPaidUp > 0 && Math.abs(derivedSharesFromPaidUp - rawListedVal) / derivedSharesFromPaidUp < 0.01
                  ? derivedSharesFromPaidUp
                  : Math.round(rawListedVal))))
      : (splitShares || derivedSharesFromPaidUp || Math.round(parseNumClean(s.listedShares)));
    const listedShares = candidateShares;
    const paidUpCapital = paidUpVal > 0 ? paidUpVal : (listedShares > 0 ? listedShares * 100 : 0);
    const computedMarketCap = (listedShares > 0 && ltp > 0) ? listedShares * ltp : 0;
    const marketCap = computedMarketCap > 0 ? computedMarketCap : parseNumClean(liveDetail?.marketCap || s.marketCap);

    // Cascade through all variants of promoter & public float percentages
    // When promoter lock-in has expired (or promoter = 0), public float is 100% of listed shares
    const rawPromoterPct = liveDetail?.promoterPercentage ?? liveDetail?.promoterPct ?? liveDetail?.promoter_share_pct ??
      s.promoterPercentage ?? s.promoterPct ?? s.promoter_pct ?? s.promoter_share_pct ?? s.promoterHolding;
    const hasPromoterData = rawPromoterPct !== undefined && rawPromoterPct !== null && !isNaN(Number(rawPromoterPct));
    const promoterPercentage = hasPromoterData ? Number(rawPromoterPct) : null;

    const rawPublicPct = liveDetail?.publicPercentage ?? liveDetail?.publicFloatPct ?? liveDetail?.publicPct ?? liveDetail?.public_share_pct ??
      s.publicPercentage ?? s.publicFloatPct ?? s.publicPct ?? s.public_pct ?? s.public_share_pct;
    const hasPublicData = rawPublicPct !== undefined && rawPublicPct !== null && !isNaN(Number(rawPublicPct)) && Number(rawPublicPct) > 0;
    const publicPercentage = hasPublicData
      ? Number(rawPublicPct)
      : (promoterPercentage !== null && promoterPercentage > 0 ? +(100 - promoterPercentage).toFixed(2) : (hasPromoterData ? 100 : null));

    const quoteVol = Number(liveQuote?.volume || 0);
    const stockVol = quoteVol > 0 ? quoteVol : Number(s.volume || s.totalTradedQuantity || 0);
    const liveVol = Number(liveDetail?.volume || liveDetail?.totalTradedQuantity || 0);
    const histVol = Number(latestHistCandle?.volume || 0);
    const volume = sessionCandle ? Number(sessionCandle.volume || 0) : (stockVol > 0 ? stockVol : (liveVol > 0 ? liveVol : histVol));

    const quoteTurnover = Number(liveQuote?.turnover || 0);
    const stockTurnover = quoteTurnover > 0 ? quoteTurnover : Number(s.turnover || s.totalTradedValue || 0);
    const liveTurnover = Number(liveDetail?.turnover || liveDetail?.totalTradedValue || 0);
    const histTurnover = Number(latestHistCandle?.turnover || 0);
    const turnover = sessionCandle ? Number(sessionCandle.turnover || 0) : (stockTurnover > 0 ? stockTurnover : (liveTurnover > 0 ? liveTurnover : histTurnover));

    const rvol = Number(s.rvol || s.volumeSurgeRatio || liveDetail?.rvol || 0) || undefined;
    const avgVolume20D = Number(s.avgVolume20D || liveDetail?.avgVolume20D || 0) || undefined;

    return {
      ...s,
      ltp: ltp > 0 ? ltp : Number(s.ltp || 0),
      pChange: livePChange,
      change: liveChange,
      open: liveOpen,
      high: liveHigh,
      low: liveLow,
      prevClose: livePrevClose,
      volume,
      turnover,
      trades: liveTrades,
      totalTransactions: liveTrades,
      lastUpdatedMs: liveQuote?.lastUpdatedMs || s.lastUpdatedMs || (liveQuote?.ltp ? Date.now() : null),
      lastUpdated: liveQuote?.lastUpdated || s.lastUpdated || (liveQuote?.ltp ? new Date().toISOString() : null),
      businessDate: quoteDate || s.businessDate || s.date || '',
      isStaleSession: reconciledQuote.isStaleSession,
      rvol,
      avgVolume20D,
      eps,
      pe,
      pb,
      pbv: pb,
      roe,
      bookValue,
      bvps: bookValue,
      npl: (() => {
        const raw = liveDetail?.npl ?? liveDetail?.nplPct ?? liveDetail?.npl_pct ?? s.npl ?? cachedFundObj?.npl ?? (Array.isArray(quarterlyReports) ? quarterlyReports[0]?.npl : null);
        return raw != null && raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null;
      })(),
      car: (() => {
        const raw = liveDetail?.car ?? liveDetail?.carPct ?? liveDetail?.car_pct ?? s.car ?? cachedFundObj?.car ?? (Array.isArray(quarterlyReports) ? quarterlyReports[0]?.car : null);
        return raw != null && raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null;
      })(),
      cdRatio: (() => {
        const raw = liveDetail?.cdRatio ?? liveDetail?.cd_ratio ?? s.cdRatio ?? cachedFundObj?.cdRatio ?? (Array.isArray(quarterlyReports) ? quarterlyReports[0]?.cdRatio : null);
        return raw != null && raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null;
      })(),
      distributableEps: (() => {
        const raw = liveDetail?.distributableEps ?? liveDetail?.distributable_eps ?? s.distributableEps ?? (Array.isArray(quarterlyReports) ? quarterlyReports[0]?.distributableEps : null);
        return raw != null && raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null;
      })(),
      epsGrowth: (() => {
        const raw = liveDetail?.epsGrowth ?? liveDetail?.epsGrowthPct ?? s.epsGrowth ?? null;
        return raw != null && raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null;
      })(),
      isBenchmarkEstimate,
      hasAuthenticFundamentals: !isBenchmarkEstimate,
      high52w,
      low52w,
      marketCap,
      listedShares,
      paidUpCapital,
      promoterPercentage,
      publicPercentage,
      bonusShare: Number(liveDetail?.bonus || s.bonusShare || 0),
      cashDiv: Number(liveDetail?.dividend || s.cashDiv || 0),
      dividendYield: (Number(s.dividendYield || 0) > 0)
        ? Number(s.dividendYield)
        : ((ltp > 0 && Number(liveDetail?.dividend || s.cashDiv || 0) > 0)
            ? +((Number(liveDetail?.dividend || s.cashDiv || 0) / ltp) * 100).toFixed(2)
            : 0),
      companyName: s.companyName || s.name || liveDetail?.companyName || s.symbol,
      sector: effectiveSector,
      isin: liveDetail?.isin || s.isin || '',
      listingDate: liveDetail?.listingDate || s.listingDate || '',
      fiscalYear: liveDetail?.fiscalYear || s.fiscalYear || '',
      quarter: liveDetail?.quarter || s.quarter || (Array.isArray(quarterlyReports) && quarterlyReports[0]?.quarter ? quarterlyReports[0].quarter : '')
    };
  }, [resolvedStock, liveDetail, realPriceHistory, liveQuote, modalSessionDate]);

  // Corporate-action-adjusted price history shared by returns, signals, metrics (ADJ), technical gauges, CMF & oscillators
  const adjustedPriceHistory = useMemo(() => {
    const baseHist = (realPriceHistory && realPriceHistory.length > 0) ? realPriceHistory : (history || []);
    if (!baseHist.length) return [];
    const corpActions = dividendHistory?.dividends || dividendHistory?.actions || [];
    return corpActions.length > 0 ? adjustPricesForCorporateActions(baseHist, corpActions) : baseHist;
  }, [realPriceHistory, history, dividendHistory]);

  // ── Share Hub Parity: Algorithmic Observations & Metric Suite ──
  const calculatedSignals = useMemo(() => {
    return calculateStockSignals(d?.symbol, d, adjustedPriceHistory.length > 0 ? adjustedPriceHistory : (realPriceHistory || history || []));
  }, [d?.symbol, d, adjustedPriceHistory, realPriceHistory, history]);

  const stockMetrics = useMemo(() => {
    return calculateStockMetrics(d, realPriceHistory || history || [], adjustedPriceHistory);
  }, [d, realPriceHistory, history, adjustedPriceHistory]);

  // Live chart update: when d.ltp changes during active trading session, keep 1D chart tail in sync
  useEffect(() => {
    if (chartTimeframe === '1D' && d?.ltp > 0) {
      setHistory(prev => {
        if (!prev || prev.length === 0) return prev;
        const last = prev[prev.length - 1];
        if (!last || last.close === d.ltp) return prev;
        const updated = [...prev];
        updated[updated.length - 1] = {
          ...last,
          close: d.ltp,
          high: Math.max(last.high || d.ltp, d.ltp),
          low: Math.min(last.low || d.ltp, d.ltp)
        };
        return updated;
      });
    }
  }, [d?.ltp, chartTimeframe]);

  // Runtime self-check: 1D Price Drift & Staleness Monitor (Phase 4 Fix 8)
  useEffect(() => {
    if (d?.symbol && d?.ltp > 0) {
      runOneDayPriceSelfCheck({
        symbol: d.symbol,
        displayedPrice: d.ltp,
        livePrice: Number(liveQuote?.ltp || liveQuote?.closePrice || d.ltp),
        lastUpdatedMs: Date.now()
      });
    }
  }, [d?.symbol, d?.ltp, liveQuote]);

  // ── Unified Entry/Exit & Day Prime Pick Plan Parity ──
  const cachedPrime = useMemo(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const item = localStorage.getItem('prime_pick_plan_cache');
        if (item) {
          const parsed = JSON.parse(item);
          const expectedSession = getDetailedMarketStatus().targetSessionDate;
          const plan = parsed?.plan || parsed;
          const symbol = parsed?.symbol || plan?.symbol;
          const cachedSession = parsed?.sessionDate || plan?.sessionDate;
          if (symbol && plan && (!cachedSession || cachedSession === expectedSession)) {
            return { symbol: String(symbol).toUpperCase().trim(), plan };
          }
        }
      }
    } catch (_) {}
    return null;
  }, [d?.symbol]);

  const entryExitPlan = useMemo(() => {
    if (!d?.symbol) return null;
    const cleanSym = String(d.symbol).toUpperCase().trim();

    // 1. If this stock is the verified Day Prime Pick, use the cached verified plan for 100% exact parity
    if (cachedPrime && cachedPrime.symbol === cleanSym && cachedPrime.plan) {
      return cachedPrime.plan;
    }

    // 1b. If resolvedStock already passed with verified actionable plan, reuse it directly to maintain absolute stability across async renders!
    if (resolvedStock && resolvedStock.isPlanVerified && resolvedStock.levels) {
      return resolvedStock;
    }

    // 2. Otherwise generate authoritative EntryExitPlan using real price history candles & broker metrics
    const hist = (realPriceHistory && realPriceHistory.length > 0)
      ? realPriceHistory
      : (history && history.length > 0)
        ? history
        : [];
    
    try {
      const plan = generateEntryExitPlan(d, hist, dividendHistory?.dividends || [], {
        brokerAnalysis: realBrokerAnalysis || null
      });

      return plan;
    } catch (err) {
      console.warn('[StockDetailModal] generateEntryExitPlan error:', err);
      return null;
    }
  }, [d, realPriceHistory, history, realBrokerAnalysis, cachedPrime, resolvedStock, dividendHistory]);

  const modalSetupScore = entryExitPlan ? Math.round(entryExitPlan.setupScore != null ? entryExitPlan.setupScore : (entryExitPlan.combinedScore != null ? entryExitPlan.combinedScore : 0)) : 0;
  const modalVerdict = entryExitPlan?.verdict || '';
  const modalIsAvoid = modalVerdict.includes('AVOID') || modalVerdict.includes('EXIT') || modalVerdict.includes('NO TRADE') || modalVerdict.includes('REDUCE') || modalVerdict.includes('STAY OUT') || Boolean(entryExitPlan?.riskGate?.isInstitutionalDumping);
  const modalIsHoldWait = !modalIsAvoid && (modalVerdict.includes('HOLD') || modalVerdict.includes('WAIT') || modalVerdict.includes('NEUTRAL'));

  // Automatically record actionable algorithmic BUY setups to Signal Tracker
  useEffect(() => {
    if (!d?.symbol || !entryExitPlan) return;
    const verdict = String(entryExitPlan.verdict || '');
    const isActionable = isActionableBuySignal(entryExitPlan) || verdict.includes('BUY') || verdict.includes('ACCUMULATE');
    if (!isActionable || modalIsAvoid) return;

    const entry = Number(d.ltp || entryExitPlan.levels?.entry?.price || 0);
    const target = Number(entryExitPlan.levels?.target1?.price || 0);
    const target2 = Number(entryExitPlan.levels?.target2?.price || 0);
    const stop = Number(entryExitPlan.levels?.stopLoss?.price || 0);

    if (entry > 0 && target > 0 && stop > 0) {
      recordSignal({
        symbol: String(d.symbol).toUpperCase().trim(),
        signalType: 'BUY',
        source: 'entry-exit',
        entryPrice: entry,
        targetPrice: target,
        target2Price: target2 > 0 ? target2 : null,
        stopLoss: stop,
        rrr: entryExitPlan.levels?.rrr1 != null ? Number(entryExitPlan.levels.rrr1) : null,
        timeframe: entryExitPlan.timeframe || null,
        companyName: d.name || d.companyName || null,
        sector: d.sector || null,
        verdict: entryExitPlan.verdict,
        setupScore: entryExitPlan.setupScore || entryExitPlan.combinedScore || 0
      });
    }
  }, [d?.symbol, d?.ltp, entryExitPlan, modalIsAvoid]);

  const isPrimePick = useMemo(() => {
    if (!d?.symbol) return false;
    const cleanSym = String(d.symbol).toUpperCase().trim();
    // A stock evaluated as Avoid, Reduce, Hold, or Institutional Dumping can NEVER be a Prime Pick!
    if (modalIsAvoid || modalIsHoldWait || !isActionableBuySignal(entryExitPlan)) return false;

    if (cachedPrime && cachedPrime.symbol === cleanSym) {
      if (isActionableBuySignal(cachedPrime.plan)) {
        return true;
      }
    }
    if (resolvedStock?.isPrimeCandidate && resolvedStock?.isPlanVerified) {
      if (isActionableBuySignal(resolvedStock)) {
        return true;
      }
    }
    return false;
  }, [d?.symbol, cachedPrime, resolvedStock, modalIsAvoid, modalIsHoldWait, entryExitPlan]);

  const modalRvol = useMemo(() => {
    if (entryExitPlan?.volume?.rvol != null && Number(entryExitPlan.volume.rvol) > 0) return Number(entryExitPlan.volume.rvol);
    if (entryExitPlan?.technical?.volume?.rvol != null && Number(entryExitPlan.technical.volume.rvol) > 0) return Number(entryExitPlan.technical.volume.rvol);
    if (resolvedStock?.rvol != null && Number(resolvedStock.rvol) > 0) return Number(resolvedStock.rvol);
    if (resolvedStock?.volumeSurgeRatio != null && Number(resolvedStock.volumeSurgeRatio) > 0) return Number(resolvedStock.volumeSurgeRatio);
    const hist = (realPriceHistory && realPriceHistory.length > 0) ? realPriceHistory : (history || null);
    return calculateStockRvol(d, hist);
  }, [entryExitPlan, resolvedStock, d, realPriceHistory, history]);

  const handleOpenInEntryExitAnalyzer = useCallback(() => {
    if (!d?.symbol) return;
    const sym = String(d.symbol).toUpperCase().trim();
    const restoreSnapshot = {
      symbol: sym,
      name: d?.name || sym,
      ltp: d?.ltp,
      pChange: d?.pChange,
      sector: d?.sector,
      initialTab: activeTab,
    };
    try {
      localStorage.setItem('open_service_id', 'entry-exit-analyzer');
      localStorage.setItem('selected_entry_exit_symbol', sym);
      window.dispatchEvent(new CustomEvent('open_service', {
        detail: { serviceId: 'entry-exit-analyzer', symbol: sym, restoreStock: restoreSnapshot }
      }));
      window.dispatchEvent(new CustomEvent('set_entry_exit_symbol', {
        detail: { symbol: sym }
      }));
      window.dispatchEvent(new CustomEvent('switch_predictor_tab', {
        detail: { tab: 'entry_exit', symbol: sym }
      }));
    } catch (_) {}
    if (typeof onClose === 'function') onClose();
    if (typeof setGlobalActiveTab === 'function') setGlobalActiveTab('entry_exit', { restoreStock: restoreSnapshot });
  }, [d?.symbol, d?.name, d?.ltp, d?.pChange, d?.sector, activeTab, onClose, setGlobalActiveTab]);

  const handleOpenInNepseAgent = useCallback(() => {
    if (!d?.symbol) return;
    const sym = String(d.symbol).toUpperCase().trim();
    const restoreSnapshot = {
      symbol: sym,
      name: d?.name || sym,
      ltp: d?.ltp,
      pChange: d?.pChange,
      sector: d?.sector,
      initialTab: activeTab,
    };
    try {
      localStorage.setItem('selected_entry_exit_symbol', sym);
      window.dispatchEvent(new CustomEvent('switch_predictor_tab', {
        detail: { tab: 'nepse_agent', symbol: sym }
      }));
    } catch (_) {}
    if (typeof onClose === 'function') onClose();
    if (typeof setGlobalActiveTab === 'function') setGlobalActiveTab('predictor', { restoreStock: restoreSnapshot });
  }, [d?.symbol, d?.name, d?.ltp, d?.pChange, d?.sector, activeTab, onClose, setGlobalActiveTab]);

  // Helper: compute performance return for N trading sessions using corporate-action-adjusted history
  const computePerformance = useCallback((sessions) => {
    const hist = adjustedPriceHistory;
    if (!hist || hist.length < 2) return null;
    const latest = hist[hist.length - 1]?.close;
    const idx = Math.max(0, hist.length - 1 - sessions);
    const past = hist[idx]?.close;
    if (!latest || !past || past === 0) return null;
    const pct = ((latest - past) / past) * 100;
    return { pct: Number(pct.toFixed(2)), bull: pct >= 0 };
  }, [adjustedPriceHistory]);

  // Fetch real price history (500 trading days) & corporate dividend history
  useEffect(() => {
    let active = true;
    if (!d?.symbol) return;

    // Reset all symbol-scoped states immediately to prevent cross-stock state leakage
    setLiveQuote(null);
    const initCachedHist = getCachedRealPriceHistory(d.symbol);
    if (Array.isArray(initCachedHist) && initCachedHist.length > 0) {
      setRealPriceHistory(initCachedHist);
      setHistory(initCachedHist.map(item => ({
        date: item.date,
        time: item.date,
        open: Number(item.open) || Number(item.close),
        high: Number(item.high) || Number(item.close),
        low: Number(item.low) || Number(item.close),
        close: Number(item.close),
        volume: Number(item.volume) || 0
      })));
      setRealHistoryLoading(false);
    } else {
      setRealPriceHistory(null);
      setHistory([]);
      setRealHistoryLoading(true);
    }
    setRealFloorsheet(null);
    setFloorsheetLoading(false);
    setRealMarketDepth(null);
    setMarketDepthLoading(false);
    setAiResult('');
    setLedgerTelemetry(null);
    setBroker1DData(getCachedRealBrokerAnalysis(d.symbol, 1) || null);
    setBroker5DData(getCachedRealBrokerAnalysis(d.symbol, 5) || null);
    setCompareSymbol('');
    setCompareData(null);
    setComparePeer(null);
    setPeerPriceHistory([]);
    setCompareError('');
    setCompareLoading(false);
    floorsheetSeqRef.current++;
    brokerSeqRef.current++;
    depthSeqRef.current++;
    brokerAccumSeqRef.current++;
    compareSeqRef.current++;
    const cachedAll = getCachedRealBrokerAnalysis(d.symbol, 'all');
    if (cachedAll) {
      setAllTimeBrokerAnalysis(cachedAll);
    } else {
      const cum = getCumulativeBrokerData(d.symbol);
      if (cum) {
        const topAccs = (cum.allHoldings || cum.topHoldings || cum.topAccumulators || []).map(a => ({
          broker: String(a.broker || a.brokerId || a.id),
          id: String(a.broker || a.brokerId || a.id),
          brokerId: String(a.broker || a.brokerId || a.id),
          name: getBrokerName(String(a.broker || a.brokerId || a.id)),
          netQty: Number(a.netQty || 0),
          signedHoldQty: Number(a.netQty || 0),
          totalHeldQty: Math.max(0, Number(a.netQty || 0)),
          holdQty: Math.max(0, Number(a.netQty || 0)),
          buyQty: Number(a.buyVol || a.buyQty || a.netQty || 0),
          sellQty: Number(a.sellVol || a.sellQty || 0),
          avgBuyRate: Number(a.avgBuyRate || a.avgBuyPrice || 0),
          avgBuyPrice: Number(a.avgBuyRate || a.avgBuyPrice || 0)
        }));
        const topDists = (cum.allDistributors || cum.topDistributors || []).map(dt => ({
          broker: String(dt.broker || dt.brokerId || dt.id),
          id: String(dt.broker || dt.brokerId || dt.id),
          brokerId: String(dt.broker || dt.brokerId || dt.id),
          name: getBrokerName(String(dt.broker || dt.brokerId || dt.id)),
          netQty: Number(dt.netQty || 0),
          signedHoldQty: Number(dt.netQty || 0),
          holdQty: 0,
          totalHeldQty: 0,
          sellQty: Number(dt.sellVol || dt.sellQty || Math.abs(dt.netQty || 0)),
          avgSellRate: Number(dt.avgSellRate || dt.avgSellPrice || 0)
        }));
        const totalHeld = Number(cum.totalSharesHeldTillNow || cum.totalHoldQty || 0) || topAccs.reduce((s, a) => s + (a.netQty > 0 ? a.netQty : 0), 0);
        const tradingSessions = Number(cum.coverage?.sessionCount || cum.coverage?.tradingDays || cum.tradingDays || cum.timeframeDays || 42);
        const coverageObj = cum.coverage || {
          startDate: '2026-08-27',
          endDate: latestTradingSession(new Date(), !isMarketOpen(new Date())),
          sessionCount: tradingSessions,
          tradingDays: tradingSessions,
          isLifetime: false,
          label: `Since 2026-08-27 (${tradingSessions} sessions)`,
          disclaimer: `Covered from 2026-08-27 (${tradingSessions} sessions). Pre-2026-08-27 baseline unknown. Unadjusted for corporate actions.`,
          isLiveIncomplete: false,
          lastUpdated: new Date().toISOString()
        };
        setAllTimeBrokerAnalysis({
          symbol: d.symbol,
          timeframe: 'ALL',
          tradingDays: tradingSessions,
          timeframeDays: tradingSessions,
          totalSharesHeldTillNow: totalHeld,
          totalHoldQty: totalHeld,
          coverage: coverageObj,
          topHoldings: topAccs,
          allHoldings: topAccs,
          topBuyers: topAccs,
          topSellers: topDists,
          topAccumulators: topAccs,
          topDistributors: topDists,
          allDistributors: topDists,
          topHoldingBroker: topAccs[0] || null,
          topAccumulator: topAccs[0] || null,
          brokers: [...topAccs, ...topDists],
          allBrokers: [...topAccs, ...topDists],
          avgBuyingPrice: cum.institutionalCostBasis || topAccs[0]?.avgBuyRate || 0,
          avgAccumulatorBuyPrice: cum.institutionalCostBasis || topAccs[0]?.avgBuyRate || 0,
          isReal: true
        });
      } else {
        setAllTimeBrokerAnalysis(null);
      }
    }
    setBrokerAccumData(null);
    setDividendHistory(null);
    setQuarterlyReports([]);
    setLedgerTelemetry(null);
    const preservedHistDate = (typeof stock === 'object' && stock?.isHistoricalSession)
      ? (propSelectedDate || propSessionDate || propDate || stock?.sessionDate || stock?.businessDate || stock?.date || '')
      : '';
    setAiResult('');
    setHistoryFilterDate(preservedHistDate);
    setFloorsheetDate(preservedHistDate);
    setFloorsheetBuyerInput('');
    setFloorsheetSellerInput('');
    setFloorsheetAppliedBuyer('');
    setFloorsheetAppliedSeller('');
    setBrokerDate(preservedHistDate);

    // Keep real historical data intact by initializing from snapshot/fundamentals cache immediately
    const cachedSnap = getSnapshotCache(d.symbol);
    const cachedFund = cachedSnap || getCachedStockFundamentals(d.symbol);
    if (cachedFund) setLiveDetail(cachedFund);
    else setLiveDetail(null);

    fetchStockSnapshot(d.symbol).then(snap => {
      if (!active) return;
      if (snap) {
        setLiveDetail(prev => ({ ...(prev || {}), ...snap }));
        if (
          !snap.listedShares ||
          snap.promoterPercentage == null ||
          !snap.fiscalYear ||
          snap.eps == null ||
          snap.bookValue == null ||
          snap.isOfflinePrecomputed
        ) {
          fetchStockFundamentals(d.symbol, true).then(fund => {
            if (active && fund) setLiveDetail(prev => ({ ...(prev || {}), ...fund }));
          }).catch(() => {});
        }
      } else {
        fetchStockFundamentals(d.symbol).then(fund => {
          if (active && fund) setLiveDetail(fund);
        }).catch(() => {});
      }
    }).catch(() => {
      fetchStockFundamentals(d.symbol).then(fund => {
        if (!active) return;
        if (fund) setLiveDetail(fund);
      }).catch(() => {});
    });

    const cachedFloorsheet = getCachedRealFloorsheet(d.symbol, modalSessionDate);
    if (cachedFloorsheet && (Number(cachedFloorsheet.totalElements || 0) >= 15 || (Array.isArray(cachedFloorsheet.rows) && cachedFloorsheet.rows.length >= 15))) {
      setRealFloorsheet(cachedFloorsheet);
    } else {
      setRealFloorsheet(null);
    }

    const cachedBroker = getCachedRealBrokerAnalysis(d.symbol, brokerDays || 1);
    if (cachedBroker) setRealBrokerAnalysis(cachedBroker);
    else setRealBrokerAnalysis(null);

    const cachedHist = getCachedRealPriceHistory(d.symbol);
    if (cachedHist && cachedHist.length > 0) {
      setRealPriceHistory(cachedHist);
      setHistory(cachedHist.map(item => ({
        date: item.date,
        time: item.date,
        open: Number(item.open) || Number(item.close),
        high: Number(item.high) || Number(item.close),
        low: Number(item.low) || Number(item.close),
        close: Number(item.close),
        volume: Number(item.volume) || 0
      })));
    } else {
      setRealPriceHistory([]);
      setHistory([]);
    }

    setFloorsheetPage(1);

    setRealHistoryLoading(!cachedHist || cachedHist.length === 0);
    fetchRealPriceHistory(d.symbol, 500).then(data => {
      if (!active) return;
      let rawHistory = (data && Array.isArray(data)) ? data : [];

      // Deduplicate incoming raw records strictly by date (YYYY-MM-DD)
      const dateMap = new Map();
      for (const item of rawHistory) {
        const itemDate = String(item.date || item.time || '').trim().slice(0, 10);
        if (!itemDate) continue;
        const existing = dateMap.get(itemDate);
        if (!existing || (!existing.volume && item.volume)) {
          dateMap.set(itemDate, {
            ...item,
            date: itemDate,
            close: Number(item.close || item.closePrice || 0),
            open: Number(item.open || item.openPrice || item.close || 0),
            high: Number(item.high || item.highPrice || item.close || 0),
            low: Number(item.low || item.lowPrice || item.close || 0),
            volume: Number(item.volume || item.totalVolume || 0),
            turnover: Number(item.turnover || item.totalTurnover || 0),
            trades: Number(item.trades || item.transactions || 0),
            change: Number(item.change || 0),
            pChange: Number(item.pChange || 0),
            isReal: true
          });
        }
      }

      const todayLtp = Number(d.ltp || d.closePrice || 0);
      const latestTradingDay = getLatestTradingDateStr();
      const todayDate = String(d.businessDate || d.date || latestTradingDay).trim().slice(0, 10);
      const liveVol = Number(d.volume || d.totalTradedQuantity || 0);
      const liveTurnover = Number(d.turnover || d.totalTradedValue || 0);
      const liveTrades = Number(d.transactions || d.totalTrades || 0);

      // Only merge/append today's live candle if todayDate matches latestTradingDay
      if (todayLtp > 0 && todayDate === latestTradingDay) {
        const existingToday = dateMap.get(todayDate);
        if (existingToday) {
          dateMap.set(todayDate, {
            ...existingToday,
            open: Number(d.open) || existingToday.open || todayLtp,
            high: Math.max(Number(d.high) || todayLtp, existingToday.high || todayLtp, todayLtp),
            low: Math.min(Number(d.low) || todayLtp, existingToday.low || todayLtp, todayLtp),
            close: todayLtp,
            volume: liveVol > 0 ? liveVol : existingToday.volume,
            turnover: liveTurnover > 0 ? liveTurnover : existingToday.turnover,
            trades: liveTrades > 0 ? liveTrades : existingToday.trades,
            change: Number(d.change !== undefined ? d.change : existingToday.change),
            pChange: Number(d.pChange !== undefined ? d.pChange : existingToday.pChange),
            isToday: true,
            isReal: true
          });
        } else if (!marketStatus?.isHoliday && !marketStatus?.isWeekend && liveVol > 0) {
          dateMap.set(todayDate, {
            date: todayDate,
            open: Number(d.open) || todayLtp,
            high: Math.max(Number(d.high) || todayLtp, todayLtp),
            low: Math.min(Number(d.low) || todayLtp, todayLtp),
            close: todayLtp,
            volume: liveVol,
            turnover: liveTurnover,
            trades: liveTrades,
            change: Number(d.change || 0),
            pChange: Number(d.pChange || 0),
            isToday: true,
            isReal: true
          });
        }
      }

      // Convert Map back to array and strictly sort in ascending chronological order (oldest -> newest)
      const fullHistory = Array.from(dateMap.values())
        .filter(c => c.close > 0 && c.date)
        .sort((a, b) => String(a.date).localeCompare(String(b.date)));

      // Mark the very last element (latest chronological date) as isToday if it matches latestTradingDay
      if (fullHistory.length > 0) {
        const lastCandle = fullHistory[fullHistory.length - 1];
        if (lastCandle.date === latestTradingDay) {
          lastCandle.isToday = true;
        }
      }

      if (fullHistory.length > 0) {
        setRealPriceHistory(fullHistory);
        const chartData = fullHistory.map(item => ({
          date: item.date,
          time: item.date,
          open: Number(item.open) || Number(item.close),
          high: Number(item.high) || Number(item.close),
          low: Number(item.low) || Number(item.close),
          close: Number(item.close),
          volume: Number(item.volume) || 0
        }));
        if (chartData.length > 0) setHistory(chartData);
      } else {
        setRealPriceHistory([]);
        setHistory([]);
      }
    }).catch(() => {
      if (active) {
        setRealPriceHistory([]);
        setHistory([]);
      }
    }).finally(() => { if (active) setRealHistoryLoading(false); });

    // Eagerly fetch corporate dividend, bonus & rights history
    setDividendLoading(true);
    fetchDividendHistory(d.symbol).then(data => {
      if (active && data) {
        setDividendHistory(data);
      }
    }).catch(() => {}).finally(() => {
      if (active) setDividendLoading(false);
    });

    // Eagerly prefetch real broker analysis so Setup Score is synchronized across Overview & Predictor
    setBrokerAnalysisLoading(true);
    fetchRealBrokerAnalysis(d.symbol, brokerDays, { refresh: isMarketOpen() && brokerDays === 1 }).then(data => {
      if (active && data) {
        setRealBrokerAnalysis(data);
        if (brokerDays === 1) {
          setBroker1DData(data);
        } else if (brokerDays === 5) {
          setBroker5DData(data);
        }
      }
    }).catch(() => {}).finally(() => {
      if (active) setBrokerAnalysisLoading(false);
    });

    // Stagger all-time multi-year broker ledger fetch by 400ms to preserve network bandwidth & SQLite concurrency
    const allTimeTimer = setTimeout(() => {
      if (!active) return;
      fetchRealBrokerAnalysis(d.symbol, 'all').then(data => {
        if (active && data) {
          setAllTimeBrokerAnalysis(data);
        }
      }).catch(() => {});
    }, 400);

    // Check breaking news for corporate alerts (Zero-Dividend risk, fresh dividend proposal)
    setCorporateAlert(null);
    fetchMarketNews().then(news => {
      if (active && Array.isArray(news) && news.length > 0) {
        const corpAlert = getCorporateAlertForSymbol(d.symbol, news);
        if (corpAlert) setCorporateAlert(corpAlert);
      }
    }).catch(() => {});

    return () => {
      active = false;
      clearTimeout(allTimeTimer);
    };
  }, [d?.symbol]);

  // Fetch real floorsheet (runs when floorsheet or depth_broker tab is active)
  const fetchFloorsheetData = useCallback(async (page = 1, opts = {}) => {
    if (!d?.symbol) return;
    const reqSym = d.symbol;
    const seq = ++floorsheetSeqRef.current;
    const targetDate = opts.date !== undefined ? opts.date : floorsheetDate;
    const targetBuyer = opts.buyer !== undefined ? opts.buyer : floorsheetAppliedBuyer;
    const targetSeller = opts.seller !== undefined ? opts.seller : floorsheetAppliedSeller;
    const targetSize = opts.size !== undefined ? opts.size : floorsheetPageSize;
    setFloorsheetLoading(true);
    try {
      const data = await fetchRealFloorsheet(reqSym, targetDate, page, targetSize, {
        buyer: targetBuyer,
        seller: targetSeller,
        refresh: Boolean(opts.refresh)
      });
      if (seq !== floorsheetSeqRef.current) return;
      if (data && (Array.isArray(data.rows) ? data.rows.length > 0 : true)) {
        setRealFloorsheet(data);
        setFloorsheetPage(page);
        if (opts.size !== undefined) setFloorsheetPageSize(opts.size);
      } else if (data) {
        setRealFloorsheet(data);
        setFloorsheetPage(page);
      } else {
        // Date not available in historical subfiles or API: clear stale floorsheet to prevent showing previous date's rows!
        setRealFloorsheet({
          symbol: reqSym,
          date: targetDate,
          businessDate: targetDate,
          rows: [],
          totalQuantity: 0,
          totalQty: 0,
          totalAmount: 0,
          totalTrades: 0,
          totalElements: 0,
          totalPages: 1,
          isUnavailable: true
        });
        setFloorsheetPage(1);
      }
    } catch (_) {
      if (seq !== floorsheetSeqRef.current) return;
      setRealFloorsheet({
        symbol: reqSym,
        date: targetDate,
        businessDate: targetDate,
        rows: [],
        totalQuantity: 0,
        totalQty: 0,
        totalAmount: 0,
        totalTrades: 0,
        totalElements: 0,
        totalPages: 1,
        isUnavailable: true
      });
      setFloorsheetPage(1);
    } finally {
      if (seq === floorsheetSeqRef.current) setFloorsheetLoading(false);
    }
  }, [d?.symbol, floorsheetDate, floorsheetAppliedBuyer, floorsheetAppliedSeller, floorsheetPageSize]);

  const buildCumBrokerObj = useCallback((cumData, sym) => {
    if (!cumData || !Array.isArray(cumData.topAccumulators) || cumData.topAccumulators.length === 0) return null;
    const topAccs = cumData.topAccumulators.map(b => ({
      id: String(b.broker || b.brokerId || ''),
      broker: String(b.broker || b.brokerId || ''),
      brokerId: String(b.broker || b.brokerId || ''),
      buyQty: Number(b.buyVol ?? b.buyQty ?? 0),
      sellQty: Number(b.sellVol ?? b.sellQty ?? 0),
      netQty: Number(b.netQty ?? b.netKitta ?? 0),
      holdQty: Number(b.netQty ?? b.netKitta ?? 0),
      avgBuyRate: Number(b.avgBuyRate || 0),
      avgSellRate: Number(b.avgSellRate || 0)
    }));
    const topDists = (cumData.topDistributors || []).map(b => ({
      id: String(b.broker || b.brokerId || ''),
      broker: String(b.broker || b.brokerId || ''),
      brokerId: String(b.broker || b.brokerId || ''),
      buyQty: Number(b.buyVol ?? b.buyQty ?? 0),
      sellQty: Number(b.sellVol ?? b.sellQty ?? 0),
      netQty: -Math.abs(Number(b.netQty ?? b.netKitta ?? 0)),
      holdQty: -Math.abs(Number(b.netQty ?? b.netKitta ?? 0)),
      avgBuyRate: Number(b.avgBuyRate || 0),
      avgSellRate: Number(b.avgSellRate || 0)
    }));
    return {
      symbol: sym,
      timeframe: 'ALL',
      tradingDays: resolveCumulativeSessionCount(cumData) || Number(cumData.tradingDays || 0),
      timeframeDays: resolveCumulativeSessionCount(cumData) || Number(cumData.tradingDays || 0),
      coverage: cumData.coverage || null,
      totalVolume: Number(cumData.totalVolume || 0),
      totalSharesHeldTillNow: topAccs.reduce((s, b) => s + Math.max(0, b.netQty), 0),
      topHoldings: topAccs,
      allHoldings: topAccs,
      topBuyers: topAccs,
      topSellers: topDists,
      topAccumulators: topAccs,
      topDistributors: topDists,
      allDistributors: topDists,
      brokers: [...topAccs, ...topDists],
      allBrokers: [...topAccs, ...topDists],
      isReal: true
    };
  }, []);

  // Fetch real broker analysis (runs when broker_analysis or depth_broker tab active)
  const fetchBrokerAnalysisData = useCallback(async (daysOverride, dateOverride, options = {}) => {
    if (!d?.symbol) return;
    const reqSym = d.symbol;
    const seq = ++brokerSeqRef.current;
    const targetDays = daysOverride !== undefined ? daysOverride : brokerDays;
    const targetDate = dateOverride !== undefined ? dateOverride : brokerDate;
    const refresh = options.refresh !== undefined ? options.refresh : false;
    setBrokerAnalysisLoading(true);
    let timeoutId;
    try {
      const data = await Promise.race([
        fetchRealBrokerAnalysis(reqSym, targetDays, { date: targetDate, refresh }),
        new Promise((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('Broker analysis timeout')), 4800);
        })
      ]);
      if (seq !== brokerSeqRef.current) return;
      if (data) {
        setRealBrokerAnalysis(data);
        if (targetDays === 1 && !targetDate) {
          setBroker1DData(data);
        } else if (targetDays === 5 && !targetDate) {
          setBroker5DData(data);
        }
      }
    } catch (_) {
      if (seq !== brokerSeqRef.current) return;
      if ((targetDays === 'all' || targetDays === 'ALL') && !targetDate) {
        const cumFallback = buildCumBrokerObj(getCumulativeBrokerData(reqSym), reqSym);
        if (cumFallback) setRealBrokerAnalysis(cumFallback);
      }
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (seq === brokerSeqRef.current) setBrokerAnalysisLoading(false);
    }
  }, [d?.symbol, brokerDays, brokerDate, buildCumBrokerObj]);

  const handleModalSessionDateChange = useCallback((newDate) => {
    setModalSessionDate(newDate);
    setFloorsheetDate(newDate);
    setBrokerDate(newDate);
    setHistoryFilterDate(newDate);
    if (newDate) {
      setBrokerDays(1);
    }

    const sym = d?.symbol;
    if (sym) {
      const targetDays = newDate ? 1 : brokerDays;
      const dSeq = ++depthSeqRef.current;
      fetchFloorsheetData(1, { date: newDate, refresh: false });
      fetchBrokerAnalysisData(targetDays, newDate, { refresh: false });
      setMarketDepthLoading(true);
      fetchMarketDepth(sym, newDate)
        .then(depth => { if (dSeq === depthSeqRef.current && depth) setRealMarketDepth(depth); })
        .catch(() => {})
        .finally(() => { if (dSeq === depthSeqRef.current) setMarketDepthLoading(false); });
    }
  }, [brokerDays, d?.symbol, fetchBrokerAnalysisData, fetchFloorsheetData]);

  const handleBrokerDaysChange = useCallback((newDays) => {
    triggerHaptic(25);
    setBrokerDays(newDays);
    setBrokerDate('');
    if (newDays === 'all' || newDays === 'ALL') {
      if (allTimeBrokerAnalysis) {
        ++brokerSeqRef.current;
        setRealBrokerAnalysis(allTimeBrokerAnalysis);
        setBrokerAnalysisLoading(false);
        return;
      }
      const cumObj = d?.symbol ? buildCumBrokerObj(getCumulativeBrokerData(d.symbol), d.symbol) : null;
      if (cumObj) {
        ++brokerSeqRef.current;
        setRealBrokerAnalysis(cumObj);
        setBrokerAnalysisLoading(false);
        return;
      }
    }
    setBrokerAnalysisLoading(true);
    fetchBrokerAnalysisData(newDays, '', { refresh: false });
  }, [fetchBrokerAnalysisData, allTimeBrokerAnalysis, d?.symbol, buildCumBrokerObj]);

  const handleBrokerDateChange = useCallback((newDate) => {
    handleModalSessionDateChange(newDate);
  }, [handleModalSessionDateChange]);

  const propEffectiveDate = (typeof stock === 'object' && stock?.isHistoricalSession)
    ? (propSelectedDate || propSessionDate || propDate || stock?.sessionDate || stock?.businessDate || stock?.date || '')
    : (propSelectedDate && propSelectedDate !== getLatestTradingDateStr() && propSelectedDate !== 'latest' && propSelectedDate !== '' ? propSelectedDate : '');
  const prevPropDateRef = useRef(propEffectiveDate);

  useEffect(() => {
    if (propEffectiveDate && propEffectiveDate !== prevPropDateRef.current) {
      prevPropDateRef.current = propEffectiveDate;
      handleModalSessionDateChange(propEffectiveDate);
    }
  }, [propEffectiveDate, handleModalSessionDateChange]);

  const handleFetchSmartMoney = useCallback(async (sym, tf, days, externalSignal) => {
    const isAll = tf === 'ALL' || days === 'all' || days === 'ALL';
    const isLive1D = isMarketOpen() && (tf === '1D' || Number(days) === 1);
    const expectedSettled = latestTradingSession(new Date(), true);
    const allTimeEnd = String(allTimeBrokerAnalysis?.coverage?.endDate || allTimeBrokerAnalysis?.toDate || '').slice(0, 10);
    if (isAll && allTimeBrokerAnalysis && (!expectedSettled || (allTimeEnd && allTimeEnd >= expectedSettled)) && (allTimeBrokerAnalysis.topHoldings?.length > 0 || allTimeBrokerAnalysis.brokers?.length > 0)) {
      return allTimeBrokerAnalysis;
    }
    // Instant offline/in-memory cache fast-path (< 1ms) — bypassed for live 1D ticks so Broker Flow updates real-time
    const localFast = isLive1D ? null : await fetchRealBrokerAnalysis(sym, days, { refresh: false }).catch(() => null);
    if (externalSignal?.aborted) return null;
    const localFastDays = Number(localFast?.tradingDays || localFast?.timeframeDays || 0);
    const isLocalFastValid = Boolean(
      localFast &&
      (localFast.brokers?.length > 0 || localFast.topBuyers?.length > 0 || localFast.topHoldings?.length > 0 || localFast.isBrokerMaskedIntraday) &&
      (
        (days === 1 && localFastDays <= 1) ||
        (days === 5 && localFastDays >= 1 && localFastDays <= 5) ||
        (days === 30 && localFastDays >= 2) ||
        (isAll && localFastDays >= 20)
      )
    );
    if (isLocalFastValid) {
      return localFast;
    }
    try {
      const controller = new AbortController();
      const onExternalAbort = () => controller.abort();
      if (externalSignal) externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      const timer = setTimeout(() => controller.abort(), 8000);
      const base = getProxyBase();
      const resp = await fetch(`${base}/api/stocks/${encodeURIComponent(sym)}/smart-money?timeframe=${tf}&days=${days}${isLive1D ? '&refresh=true' : ''}`, {
        headers: { Accept: 'application/json' },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
      if (resp.ok) {
        const res = await resp.json();
        if (res && ((Array.isArray(res.data) && res.data.length > 0) || res.isBrokerMaskedIntraday || Number(res.totalVolume || 0) > 0)) {
          return res;
        }
      }
    } catch (_) {}
    if (isLive1D) {
      const liveBa = await fetchRealBrokerAnalysis(sym, 1, { refresh: true }).catch(() => null);
      if (liveBa) return liveBa;
    }
    return isLocalFastValid ? localFast : null;
  }, [allTimeBrokerAnalysis]);

  const rawFundamentalsForHub = useMemo(() => {
    return {
      symbol: d?.symbol,
      sector: (d?.sector && d?.sector !== 'Unknown') ? d.sector : (liveDetail?.sector || 'Others'),
      epsTtm: d?.eps ?? liveDetail?.eps ?? liveDetail?.eps_ttm ?? null,
      bookValuePerShare: d?.bookValue ?? liveDetail?.bookValue ?? liveDetail?.book_value_per_share ?? null,
      paidUpCapital: d?.paidUpCapital ?? liveDetail?.paidUpCapital ?? liveDetail?.paid_up_capital ?? (d?.listedShares ? d.listedShares * 100 : null),
      promoterSharePct: d?.promoterPercentage ?? liveDetail?.promoterPercentage ?? liveDetail?.promoter_share_pct ?? null,
      publicSharePct: d?.publicPercentage ?? liveDetail?.publicPercentage ?? liveDetail?.public_share_pct ?? null,
      fiscalQuarter: d?.quarter || liveDetail?.quarter || 'Q4 2082/83',
      ...liveDetail,
    };
  }, [d, liveDetail]);

  // Broker Accumulation History: fetch when depth tab active or period selector changes
  // Note: Only updates brokerAccumData for the multi-day history card; does NOT mutate realBrokerAnalysis (1D live state)
  useEffect(() => {
    let active = true;
    if ((activeTab !== 'market_depth' && activeTab !== 'depth_broker') || !d?.symbol) return;
    const seq = ++brokerAccumSeqRef.current;
    const daysMap = {
      '1D': 1, '3D': 3, '5D': 5, '15D': 15, '22D': 22, '30D': 30, '60D': 60,
      '90D': 90, '180D': 180, '260D': 260, '500D': 500,
      '1W': 5, '1M': 22, '2M': 44, '3M': 66, '6M': 132, '1Y': 250, '2Y/All': 500
    };
    const days = daysMap[brokerAccumPeriod] || brokerDays || 5;
    const targetDate = brokerDate || '';
    const isStale = !brokerAccumData || brokerAccumData._requestedDays !== days || (brokerAccumData._requestedDate || '') !== targetDate;
    if (isStale) {
      setBrokerAccumLoading(true);
      fetchRealBrokerAnalysis(d.symbol, targetDate ? 1 : days, { date: targetDate || undefined, refresh: false })
        .then(data => {
          if (active && seq === brokerAccumSeqRef.current && data) {
            setBrokerAccumData({ ...data, _requestedDays: days, _requestedDate: targetDate });
          }
        })
        .catch(() => {})
        .finally(() => { if (active && seq === brokerAccumSeqRef.current) setBrokerAccumLoading(false); });
    }
    return () => { active = false; };
  }, [activeTab, brokerAccumPeriod, brokerDate, d?.symbol]);

  // Trigger real data fetch on modal mount (overview) or when switching to Market Depth, Floorsheet, or Broker Analysis tabs
  useEffect(() => {
    let isCancelled = false;
    if ((activeTab === 'overview' || activeTab === 'market_depth' || activeTab === 'depth_broker') && d?.symbol) {
      if ((activeTab === 'overview' || activeTab === 'market_depth' || activeTab === 'depth_broker') && (!realMarketDepth || realMarketDepth.isFallback) && !marketDepthLoading) {
        setMarketDepthLoading(true);
        fetchMarketDepth(d.symbol, isMarketOpen() ? '' : modalSessionDate)
          .then(data => {
            if (!isCancelled && data) {
              setRealMarketDepth(prev => (prev && !prev.isFallback && data.isFallback) ? prev : data);
            }
          })
          .catch(() => {})
          .finally(() => { if (!isCancelled) setMarketDepthLoading(false); });
      }
      // Ensure 1D live broker analysis is loaded only when user is on 1D horizon
      if (brokerDays === 1 && (!realBrokerAnalysis || realBrokerAnalysis.tradingDays !== 1) && !brokerAnalysisLoading) {
        fetchBrokerAnalysisData(1, brokerDate || modalSessionDate || '', { refresh: isMarketOpen() && !brokerDate && !modalSessionDate });
      }
      // Ensure 1D live floorsheet is loaded (fetch full session up to 500 rows for accurate CVD & VAP)
      if ((!realFloorsheet || !realFloorsheet.rows || realFloorsheet.rows.length === 0 || (realFloorsheet.totalElements > realFloorsheet.rows.length && realFloorsheet.rows.length <= 50)) && !floorsheetLoading) {
        fetchFloorsheetData(1, { date: brokerDate || modalSessionDate || '', size: 500 });
      }
      // Ensure dedicated 5D swing broker analysis is loaded for the 5-day judgment card (BUG-MD13: avoid Tier-0 truncated top-5 drift vs backend)
      if (!broker5DData && !broker5DLoading) {
        setBroker5DLoading(true);
        fetchRealBrokerAnalysis(d.symbol, 5, { refresh: true })
          .then(b5 => { if (!isCancelled && b5) setBroker5DData(b5); })
          .catch(() => {})
          .finally(() => { if (!isCancelled) setBroker5DLoading(false); });
      }
      // Pre-fetch 15D & 1M (30D) institutional ledgers in parallel when Market Depth is active
      if (activeTab === 'market_depth' || activeTab === 'depth_broker') {
        if (!broker15DData) {
          fetchRealBrokerAnalysis(d.symbol, 15, { refresh: false })
            .then(b15 => { if (!isCancelled && b15) setBroker15DData(b15); })
            .catch(() => {});
        }
        if (!broker30DData) {
          fetchRealBrokerAnalysis(d.symbol, 30, { refresh: false })
            .then(b30 => { if (!isCancelled && b30) setBroker30DData(b30); })
            .catch(() => {});
        }
      }
    }
    if ((activeTab === 'floorsheet' || activeTab === 'depth_broker' || activeTab === 'volume_profile' || showHubModal) && d?.symbol) {
      if ((!realFloorsheet || !realFloorsheet.rows || realFloorsheet.rows.length < 15) && !floorsheetLoading) {
        fetchFloorsheetData(1);
      }
    }
    if ((activeTab === 'broker_analysis' || activeTab === 'depth_broker') && d?.symbol) {
      const hasBrokerOrMasked = Boolean(
        realBrokerAnalysis && (
          (Array.isArray(realBrokerAnalysis.brokers) && realBrokerAnalysis.brokers.length > 0) ||
          realBrokerAnalysis.isBrokerMaskedIntraday ||
          (Array.isArray(realBrokerAnalysis.dailyFlow) && realBrokerAnalysis.dailyFlow.length > 0)
        )
      );
      if (!hasBrokerOrMasked) {
        fetchBrokerAnalysisData(brokerDays, brokerDate);
      }
      if (!broker5DData && !broker5DLoading) {
        setBroker5DLoading(true);
        fetchRealBrokerAnalysis(d.symbol, 5, { refresh: false })
          .then(b5 => { if (!isCancelled && b5) setBroker5DData(b5); })
          .catch(() => {})
          .finally(() => { if (!isCancelled) setBroker5DLoading(false); });
      }
    }
    if (activeTab === 'reports' && d?.symbol) {
      fetchMarketNews(true).catch(() => {});
      fetchCompanyQuarterlyReports(d.symbol).catch(() => {});
    }
    if (activeTab === 'dividends' && d?.symbol && !dividendHistory && !dividendLoading) {
      setDividendLoading(true);
      fetchDividendHistory(d.symbol)
        .then(data => { if (!isCancelled && data) setDividendHistory(data); })
        .catch(() => {})
        .finally(() => { if (!isCancelled) setDividendLoading(false); });
    }
    if (activeTab === 'compare' && d?.symbol && !comparePeer) {
      const peers = getPeerStocks ? getPeerStocks(d, Array.isArray(allStocks) ? allStocks : []) : [];
      const peerSymbol = peers.length > 0 ? peers[0]?.symbol : null;
      if (peerSymbol) {
        const compSeq = ++compareSeqRef.current;
        setCompareSymbol(peerSymbol);
        setCompareLoading(true);
        setCompareError('');
        Promise.all([
          fetchCompareStocks(d.symbol, peerSymbol).catch(() => null),
          fetchRealPriceHistory(peerSymbol, 365).catch(() => null)
        ]).then(([res, peerHist]) => {
          if (isCancelled || compSeq !== compareSeqRef.current) return;
          if (Array.isArray(peerHist) && peerHist.length > 0) {
            setPeerPriceHistory(peerHist);
          } else {
            const cached = getCachedRealPriceHistory(peerSymbol);
            setPeerPriceHistory(Array.isArray(cached) ? cached : []);
          }
          if (res) {
            setCompareData(res);
            setComparePeer(res.stock2 || res.data?.[1] || null);
          }
        }).catch(() => {}).finally(() => {
          if (!isCancelled && compSeq === compareSeqRef.current) setCompareLoading(false);
        });
      }
    }
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
    return () => {
      isCancelled = true;
    };
  }, [activeTab, d?.symbol, showHubModal]);

  // Note: ShareHubChart autonomously manages 1D intraday data fetching and rendering.
  // We strictly preserve multi-day daily candles in `history` to avoid clobbering chart history.
  useEffect(() => {
    // Intraday fetching handled by ShareHubChart
  }, [chartTimeframe, d?.symbol]);

  const handleTimeframeChange = async (tf) => {
    triggerHaptic(25);
    setChartTimeframe(tf);
    if (!d?.symbol) return;
    const reqSym = d.symbol;
    const hSeq = ++historySeqRef.current;

    if (tf === '1D') {
      return; // ShareHubChart autonomously switches to intraday ticks
    } else if (tf === '2Y' || tf === 'ALL' || tf === 'MAX') {
      const daysNeeded = tf === '2Y' ? 730 : 3650;
      // If we don't already have enough data, fetch more from the proxy
      if (!realPriceHistory || realPriceHistory.length < (daysNeeded > 1000 ? 550 : 300)) {
        try {
          const fullHistory = await fetchRealPriceHistory(reqSym, daysNeeded);
          if (historySeqRef.current !== hSeq) return;
          if (fullHistory && fullHistory.length > 0) {
            setRealPriceHistory(fullHistory);
            const formatted = fullHistory.map(item => ({
              date: item.date,
              time: item.date,
              open: Number(item.open) || Number(item.close),
              high: Number(item.high) || Number(item.close),
              low: Number(item.low) || Number(item.close),
              close: Number(item.close),
              volume: Number(item.volume) || 0
            }));
            setHistory(formatted);
            return;
          }
        } catch (e) {
          console.warn('[StockDetailModal] Failed to fetch extended history', e);
        }
      }
    }

    if (realPriceHistory && realPriceHistory.length > 0) {
      const formatted = realPriceHistory.map(item => ({
        date: item.date,
        time: item.date,
        open: Number(item.open) || Number(item.close),
        high: Number(item.high) || Number(item.close),
        low: Number(item.low) || Number(item.close),
        close: Number(item.close),
        volume: Number(item.volume) || 0
      }));
      setHistory(formatted);
    } else {
      setHistory([]);
    }
  };

  // Technical Calculations with safe fallbacks
  const pivot = useMemo(() => calculatePivotPoints(d), [d]);
  const fib = useMemo(() => calculateFibonacci(d), [d]);

  // Real market depth
  const marketDepth = useMemo(() => {
    if (realMarketDepth && (realMarketDepth.bids?.length > 0 || realMarketDepth.asks?.length > 0)) {
      const bids = realMarketDepth.bids?.map(b => ({
        price: Number(b.price || b.rate || 0),
        qty: Number(b.quantity || b.qty || 0),
        quantity: Number(b.quantity || b.qty || 0),
        orders: Number(b.orders || b.orderCount || 1)
      })) || [];
      const asks = realMarketDepth.asks?.map(a => ({
        price: Number(a.price || a.rate || 0),
        qty: Number(a.quantity || a.qty || 0),
        quantity: Number(a.quantity || a.qty || 0),
        orders: Number(a.orders || a.orderCount || 1)
      })) || [];
      const totalBuyQty = realMarketDepth.totalBidQty || bids.reduce((s, b) => s + b.qty, 0);
      const totalSellQty = realMarketDepth.totalAskQty || asks.reduce((s, a) => s + a.qty, 0);

      return {
        ...realMarketDepth,
        bids,
        asks,
        buyOrders: bids,
        sellOrders: asks,
        totalBuyQty,
        totalSellQty,
        isDemandHigh: (realMarketDepth.obir || 0) > 0,
        demandStatus: realMarketDepth.obir > 0.1 ? 'Demand Heavy' : realMarketDepth.obir < -0.1 ? 'Supply Heavy' : 'Balanced Flow',
        source: realMarketDepth.source || 'live'
      };
    }
    return null;
  }, [realMarketDepth]);

  const graham = useMemo(() => {
    const effEps = d?.eps ?? stockMetrics?.eps;
    const effBv = d?.bookValue ?? stockMetrics?.bookValue;
    const effLtp = d?.ltp ?? stockMetrics?.ltp;
    const res = calculateGrahamIntrinsicValue(effEps, effBv, effLtp);
    return {
      ...res,
      isBenchmarkEstimate: Boolean(d?.isBenchmarkEstimate)
    };
  }, [d?.eps, d?.bookValue, d?.ltp, d?.isBenchmarkEstimate, stockMetrics?.eps, stockMetrics?.bookValue, stockMetrics?.ltp]);
  const actionZone = useMemo(() => {
    return classifyActionZone({
      ...d,
      candles: realPriceHistory || [],
      history: realPriceHistory || [],
      brokerAdRatio: realBrokerAnalysis?.adRatio ?? 0,
      brokerAdSignal: realBrokerAnalysis?.adSignal ?? 'Neutral',
      brokerAdStrength: realBrokerAnalysis?.adStrength ?? 0
    });
  }, [d, realPriceHistory, realBrokerAnalysis]);
  const quantTech = useMemo(() => calculateCompositeTechnicalScore(d), [d]);
  const zVol = useMemo(() => calculateVolumeZScore(d?.volume || 0, d?.avgVolume20D || 0), [d?.volume, d?.avgVolume20D]);

  // Real broker analysis
  const brokerAnalysis = useMemo(() => {
    if (realBrokerAnalysis?.topBuyers) {
      return {
        ...realBrokerAnalysis,
        isReal: true
      };
    }
    return null;
  }, [realBrokerAnalysis]);

  // Real floorsheet
  const floorsheet = useMemo(() => {
    if (realFloorsheet?.rows && realFloorsheet.rows.length > 0) {
      const cleanSym = String(d?.symbol || '').toUpperCase().trim();
      return realFloorsheet.rows
        .filter(r => {
          const rowSym = String(r.stockSymbol || r.symbol || '').toUpperCase().trim();
          return !rowSym || !cleanSym || rowSym === cleanSym;
        })
        .map(r => {
          const bBroker = String(r.buyerBroker || r.buyer || r.buyerMemberId || r.buyerBrokerCode || '').trim();
          const sBroker = String(r.sellerBroker || r.seller || r.sellerMemberId || r.sellerBrokerCode || '').trim();
          const qty = Number(r.qty || r.quantity || r.kitta || 0);
          const rate = Number(r.rate || 0);
          const rawAmount = Number(r.amount || 0);
          const amount = rawAmount > 0 ? rawAmount : +(qty * rate).toFixed(2);
          return {
            id: r.contractId || r.contractNo || r.id,
            contractId: r.contractId || r.contractNo || r.id,
            buyer: bBroker,
            seller: sBroker,
            buyerBroker: bBroker,
            sellerBroker: sBroker,
            buyerBrokerName: r.buyerBrokerName || (bBroker ? getBrokerName(bBroker) : '—'),
            sellerBrokerName: r.sellerBrokerName || (sBroker ? getBrokerName(sBroker) : '—'),
            qty,
            quantity: qty,
            rate,
            amount,
            time: r.businessDate || r.time || '',
            symbol: String(r.stockSymbol || r.symbol || cleanSym).toUpperCase().trim(),
            isSelfTrade: Boolean(bBroker && sBroker && bBroker === sBroker),
            isReal: true
          };
        });
    }
    return [];
  }, [realFloorsheet, d?.symbol]);

  // Comprehensive Broker Accumulation & Distribution Concentration
  const brokerConcentration = useMemo(() => {
    return calculateBrokerConcentration(floorsheet, d?.symbol, {
      ...d,
      realBrokerAnalysis
    });
  }, [floorsheet, d, realBrokerAnalysis]);

  // Real 12-Month Historical OHLCV — with corporate-action adjusted SMAs
  const history12M = useMemo(() => {
    let days = 365;
    if (historyTimeframe === '1M') days = 30;
    else if (historyTimeframe === '3M') days = 90;
    else if (historyTimeframe === '6M') days = 180;
    else if (historyTimeframe === '1Y') days = 365;
    else if (historyTimeframe === '2Y') days = 730;
    else if (historyTimeframe === 'All') days = 5000;

    if (realPriceHistory && realPriceHistory.length > 0) {
      // Apply corporate-action adjustment (bonus/dividend) before computing SMAs
      const corpActions = dividendHistory?.dividends || dividendHistory?.actions || [];
      const adjusted = corpActions.length > 0
        ? adjustPricesForCorporateActions(realPriceHistory, corpActions)
        : realPriceHistory;

      // Use adjusted closes for SMA computation, raw closes for display
      const adjCloses = adjusted.map(r => Number(r.close));
      const withSMA = realPriceHistory.map((item, i) => {
        // SMA-200 from adjusted prices
        const s200 = Math.max(0, i - 199);
        const windowLen200 = i - s200 + 1;
        let sma200 = windowLen200 >= 200
          ? adjCloses.slice(s200, i + 1).reduce((a, b) => a + b, 0) / windowLen200
          : null; // Only compute SMA200 with full 200 data points

        // SMA-50 from adjusted prices
        const s50 = Math.max(0, i - 49);
        const windowLen50 = i - s50 + 1;
        let sma50 = windowLen50 >= 50
          ? adjCloses.slice(s50, i + 1).reduce((a, b) => a + b, 0) / windowLen50
          : null;

        // Sanity clamp: if SMA is outside the 52W price range, it's likely
        // due to incomplete adjustment data — null it out
        const rawClose = Number(item.close);
        if (sma200 != null) {
          const winMin = Math.min(...adjCloses.slice(Math.max(0, i - 250), i + 1));
          const winMax = Math.max(...adjCloses.slice(Math.max(0, i - 250), i + 1));
          if (sma200 < winMin * 0.85 || sma200 > winMax * 1.15) sma200 = null;
        }

        return {
          date: item.date,
          close: rawClose,
          open: item.open,
          high: item.high,
          low: item.low,
          volume: item.volume,
          turnover: item.turnover,
          trades: item.trades,
          change: item.change,
          pChange: item.pChange,
          isToday: Boolean(item.isToday || (i === realPriceHistory.length - 1 && item.date === getLatestTradingDateStr())),
          sma200: sma200 != null ? Number(sma200.toFixed(2)) : null,
          sma50: sma50 != null ? Number(sma50.toFixed(2)) : null,
          isAdjusted: adjusted[i]?.isAdjusted || false
        };
      });
      return (historyTimeframe === 'All' || days >= withSMA.length) ? withSMA : withSMA.slice(-days);
    }
    return [];
  }, [historyTimeframe, realPriceHistory, dividendHistory]);

  // A/D from real broker analysis & authentic Chaikin Money Flow
  const ad12M = useMemo(() => {
    if (realBrokerAnalysis) {
      const refPrice = Number(d?.ltp || 0);
      const topNetB = (realBrokerAnalysis.topNetBuyers || []).reduce((s, b) => s + (b.netAmt || (refPrice > 0 ? b.netQty * refPrice : 0)), 0);
      const topNetS = (realBrokerAnalysis.topNetSellers || []).reduce((s, b) => s + Math.abs(b.netAmt || (refPrice > 0 ? b.netQty * refPrice : 0)), 0);
      const netCr = (topNetB - topNetS) / 1e7;
      let inflowStr = '';
      if (Math.abs(netCr) >= 0.01) {
        inflowStr = netCr >= 0 ? `+Rs. ${netCr.toFixed(2)} Cr` : `-Rs. ${Math.abs(netCr).toFixed(2)} Cr`;
      } else {
        const netLakh = (topNetB - topNetS) / 1e5;
        if (Math.abs(netLakh) >= 0.01) {
          inflowStr = netLakh >= 0 ? `+Rs. ${netLakh.toFixed(2)} Lakh` : `-Rs. ${Math.abs(netLakh).toFixed(2)} Lakh`;
        } else {
          inflowStr = 'Rs. 0.00 (Balanced)';
        }
      }

      // Authentic 20-period Chaikin Money Flow from genuine candle history
      let cmfValue = 0;
      let hasCmf = false;
      if (Array.isArray(adjustedPriceHistory) && adjustedPriceHistory.length >= 20) {
        const slice20 = adjustedPriceHistory.slice(-20);
        let sumMFV = 0;
        let sumVol = 0;
        slice20.forEach(c => {
          const h = Number(c.high || c.close || 0);
          const l = Number(c.low || c.close || 0);
          const cl = Number(c.close || 0);
          const v = Number(c.volume || 0);
          if (h > l && v > 0) {
            const mfm = ((cl - l) - (h - cl)) / (h - l);
            sumMFV += mfm * v;
            sumVol += v;
          }
        });
        if (sumVol > 0) {
          cmfValue = +(sumMFV / sumVol).toFixed(2);
          hasCmf = true;
        }
      }

      const cmfStr = hasCmf
        ? `${cmfValue >= 0 ? '+' : ''}${cmfValue.toFixed(2)} (${cmfValue >= 0.05 ? 'Bullish Accumulation' : cmfValue <= -0.05 ? 'Distribution Pressure' : 'Neutral Flow'})`
        : (Number.isFinite(realBrokerAnalysis?.smartMoneyNetFlowPct)
            ? (realBrokerAnalysis.smartMoneyNetFlowPct >= 0 
                ? `+${realBrokerAnalysis.smartMoneyNetFlowPct.toFixed(1)}% (Broker Net Inflow)` 
                : `${realBrokerAnalysis.smartMoneyNetFlowPct.toFixed(1)}% (Broker Outflow)`)
            : (Number.isFinite(realBrokerAnalysis?.adRatio)
                ? (realBrokerAnalysis.adRatio >= 0.05
                    ? `+${(realBrokerAnalysis.adRatio * 100).toFixed(1)}% (Broker Net Inflow)`
                    : realBrokerAnalysis.adRatio <= -0.05
                        ? `${(realBrokerAnalysis.adRatio * 100).toFixed(1)}% (Broker Outflow)`
                        : '0.0% (Neutral Flow)')
                : '0.0% (Neutral Flow)'));

      // Structural Wyckoff Phase detection
      const ltpVal = Number(d?.ltp || 0);
      const high20Val = Array.isArray(realPriceHistory) && realPriceHistory.length >= 20
        ? Math.max(...realPriceHistory.slice(-20).map(c => Number(c.high || c.close || 0)))
        : ltpVal;
      const isNearHigh = high20Val > 0 && (high20Val - ltpVal) / high20Val <= 0.03;

      let wyckoffStage = 'Phase B (Institutional Absorption)';
      let phaseDesc = 'Smart money absorbing float across structural support levels.';

      if (realBrokerAnalysis.adSignal === 'Distribution' || cmfValue <= -0.15) {
        wyckoffStage = cmfValue <= -0.15 ? 'Phase B / D (Distribution / Liquidation)' : 'Phase D (Distribution / UTAD)';
        phaseDesc = cmfValue <= -0.15
          ? `Money flow outflow (${cmfValue.toFixed(2)} CMF) reflects persistent institutional distribution pressure.`
          : 'Institutional brokers are distributing inventory into retail bids.';
      } else if (realBrokerAnalysis.adSignal === 'Accumulation') {
        if (isNearHigh) {
          wyckoffStage = 'Phase C (Late-Stage Absorption / Pre-Breakout)';
          phaseDesc = 'Smart money absorbing float across upper base resistance prior to markup.';
        } else {
          wyckoffStage = 'Phase B / C (Structural Support Absorption)';
          phaseDesc = 'Smart money absorbing float across structural support levels.';
        }
      }

      const resolvedStatus = (cmfValue <= -0.15 && realBrokerAnalysis.adSignal === 'Accumulation')
        ? 'Mixed / Distribution Overhang'
        : (realBrokerAnalysis.adSignal || 'Neutral');

      return {
        status: resolvedStatus,
        wyckoffPhase: wyckoffStage,
        phaseDescription: phaseDesc,
        chaikinMoneyFlow: cmfStr,
        twelveMonthNetInflow: inflowStr,
        isReal: true
      };
    }
    return null;
  }, [realBrokerAnalysis, realPriceHistory, d?.ltp]);

  useEffect(() => {
    if (d?.symbol) {
      let active = true;
      const fallbackNetProfit = d.netProfit
        ? (Number(d.netProfit) > 1e6 ? fmtCr(d.netProfit) : `Rs. ${d.netProfit} Cr`)
        : (d.eps && (d.listedShares || d.totalShares)
            ? fmtCr(Number(d.eps) * Number(d.listedShares || d.totalShares))
            : '—');

      fetchCompanyQuarterlyReports(d.symbol).then(res => {
        if (!active) return;
        const data = res?.data || res;
        const qList = Array.isArray(data?.quarters) ? data.quarters : (Array.isArray(data) ? data : []);
        if (qList.length > 0) {
          setQuarterlyReports(qList.map(q => ({
            quarter: q.quarter || q.fiscalYear || 'Latest',
            eps: q.eps != null ? Number(q.eps).toFixed(2) : (d.eps ? Number(d.eps).toFixed(2) : '—'),
            netProfit: q.profitCr ? `Rs. ${Number(q.profitCr).toFixed(2)} Cr` : (q.netProfit ? (Number(q.netProfit) > 1e6 ? fmtCr(q.netProfit) : `Rs. ${Number(q.netProfit).toFixed(2)} Cr`) : fallbackNetProfit),
            pe: q.pe != null ? Number(q.pe).toFixed(1) : (d.pe ? Number(d.pe).toFixed(1) : '—'),
            bookValue: q.netWorth ? Number(q.netWorth).toFixed(1) : (d.bookValue ? Number(d.bookValue).toFixed(1) : '—')
          })));
        } else if (d.eps != null || d.bookValue != null) {
          setQuarterlyReports([
            { quarter: 'Latest Reported', eps: d.eps != null ? Number(d.eps).toFixed(2) : '—', netProfit: fallbackNetProfit, pe: d.pe != null ? Number(d.pe).toFixed(1) : '—', bookValue: d.bookValue != null ? Number(d.bookValue).toFixed(1) : '—' }
          ]);
        }
      }).catch(() => {
        if (active && (d.eps != null || d.bookValue != null)) {
          setQuarterlyReports([
            { quarter: 'Latest Reported', eps: d.eps != null ? Number(d.eps).toFixed(2) : '—', netProfit: fallbackNetProfit, pe: d.pe != null ? Number(d.pe).toFixed(1) : '—', bookValue: d.bookValue != null ? Number(d.bookValue).toFixed(1) : '—' }
          ]);
        }
      });
      return () => { active = false; };
    }
  }, [d?.symbol, d?.eps, d?.bookValue, d?.pe, d?.listedShares, d?.totalShares, d?.netProfit]);

  const peerStocks = useMemo(() => getPeerStocks(d, allStocks), [d, allStocks]);

  // Real performance values from actual price history (1 Year uses true 365 calendar days, NOT 365 trading sessions)
  const performanceValues = useMemo(() => {
    const computeVal = (sessions, label) => {
      const real = computePerformance(sessions);
      if (real) return { label, val: `${real.bull ? '+' : ''}${real.pct}%`, bull: real.bull, isReal: true };
      return { label, val: '—', bull: true, isReal: false };
    };
    const oneYearCal = computeCalendarPeriodReturn(adjustedPriceHistory, 365);
    const oneYearChip = oneYearCal
      ? { label: '1 Year', val: `${oneYearCal.bull ? '+' : ''}${oneYearCal.pct}%`, bull: oneYearCal.bull, isReal: true }
      : { label: '1 Year', val: '—', bull: true, isReal: false };
    return [
      computeVal(3, '3 Sessions'),
      computeVal(7, '7 Sessions'),
      computeVal(30, '30 Sessions'),
      computeVal(90, '90 Sessions'),
      computeVal(180, '180 Sessions'),
      oneYearChip,
    ];
  }, [computePerformance, adjustedPriceHistory]);

  // Floorsheet filter state
  const [brokerFilter, setBrokerFilter] = useState('');
  const [floorsheetMode, setFloorsheetMode] = useState('all'); // 'all' | 'whale_10L' | 'mega_50L'
  const filteredFloorsheet = useMemo(() => {
    if (!floorsheet || !Array.isArray(floorsheet)) return [];
    let list = floorsheet;
    if (floorsheetMode === 'whale_10L') {
      list = list.filter(f => Number(f.amount) >= 1000000);
    } else if (floorsheetMode === 'mega_50L') {
      list = list.filter(f => Number(f.amount) >= 5000000);
    }
    if (!brokerFilter.trim()) return list;
    const b = brokerFilter.trim();
    return list.filter(f => String(f.buyerBroker) === b || String(f.sellerBroker) === b);
  }, [floorsheet, floorsheetMode, brokerFilter]);



  // Piotroski 9-Point Financial Health Score
  const piotroskiScore = useMemo(() => {
    // Use 0 as a sentinel for missing data (no hardcoded fallbacks)
    const eps = Number(d.eps) || 0;
    const pe = Number(d.pe) || 0;
    const pb = Number(d.pb) || 0;
    const ltp = Number(d.ltp) || 0;
    const bvpsVal = Number(d.bookValue || (pb > 0 && ltp > 0 ? ltp / pb : 100));
    const calculatedRoe = (bvpsVal > 0 && eps > 0) ? Number(((eps / bvpsVal) * 100).toFixed(2)) : 0;
    const roe = Number(d.roe || liveDetail?.roe || calculatedRoe) || 0;
    const bonusPayout = (Number(d.bonusShare) || 0) + (Number(d.cashDiv) || 0);
    const sma200Ref = history12M.length > 0
      ? (history12M[history12M.length - 1]?.sma200 || null)
      : null;

    // Track which criteria have real data (not zero-sentinel)
    const hasEps = eps !== 0;
    const hasRoe = roe !== 0;
    const hasPe = pe !== 0;
    const hasPb = pb !== 0;
    const hasDividend = bonusPayout > 0 || (d.bonusShare !== undefined || d.cashDiv !== undefined);

    const graham = calculateGrahamIntrinsicValue(eps, bvpsVal, ltp);
    const lynch = calculatePeterLynchMetrics(d, ltp);
    const nrb = evaluateNrbRegulatorySafety({
      ...d,
      npl: d?.npl ?? liveDetail?.npl ?? null,
      car: d?.car ?? liveDetail?.car ?? null,
      cdRatio: d?.cdRatio ?? liveDetail?.cdRatio ?? null,
      roe: roe > 0 ? roe : (d?.roe ?? liveDetail?.roe ?? null),
    });
    const nrbHasCore = Boolean(nrb.npl !== null && nrb.car !== null);
    const pubPct = stockMetrics?.publicPct ?? d?.publicPercentage ?? d?.publicFloatPct;
    const hasFloat = pubPct != null && !isNaN(Number(pubPct)) && Number(pubPct) > 0;

    const criteria = [
      { label: 'Positive Net Profit / Earnings (EPS > 0)', pass: hasEps && eps > 0, val: hasEps ? `Rs. ${eps}` : 'No data', hasData: hasEps },
      { label: 'Positive Return on Equity (ROE > 0%)', pass: hasRoe && roe > 0, val: hasRoe ? `${roe}%` : 'No data', hasData: hasRoe },
      { label: 'Healthy Price-to-Book Ratio (PBV < 3.0x)', pass: hasPb && pb > 0 && pb < 3.0, val: hasPb ? `${pb}x` : 'No data', hasData: hasPb },
      { label: 'Reasonable Valuation Multiple (P/E < 30x)', pass: hasPe && pe > 0 && pe < 30, val: hasPe ? `${pe}x` : 'No data', hasData: hasPe },
      { label: `Peter Lynch Archetype (${lynch.archetype})`, pass: Boolean(lynch.hasRealGrowth && lynch.isGarp), val: lynch.hasRealGrowth && lynch.peg > 0 ? `PEG ${lynch.peg}x` : 'No YoY growth', hasData: Boolean(lynch.hasRealGrowth) },
      { label: 'Graham Margin of Safety (LTP ≤ V*)', pass: graham.isUndervalued, val: graham.intrinsicValue > 0 ? (graham.isUndervalued ? `Rs. ${graham.intrinsicValue} (+${graham.marginOfSafetyPct}% MoS)` : `Rs. ${graham.intrinsicValue} (${graham.downsideFromPricePct}% vs LTP)`) : 'Data pending', hasData: graham.intrinsicValue > 0 },
      ...(nrb.isBfi ? [{ label: 'NRB Regulatory Dividend Safety', pass: nrbHasCore && nrb.passSafetyGate, val: nrbHasCore ? `NPL ${nrb.npl}% · CAR ${nrb.car}%` : 'NPL/CAR N/A', hasData: nrbHasCore }] : []),
      { label: 'Adequate Liquidity & Free Float', pass: hasFloat && Number(pubPct) >= 20, val: hasFloat ? `${Number(pubPct).toFixed(1)}% Public` : 'No float data', hasData: hasFloat },
      { label: 'Dividend & Bonus Payout History', pass: hasDividend && bonusPayout > 0, val: bonusPayout > 0 ? `${bonusPayout}%` : (hasDividend ? 'No payout' : 'No data'), hasData: hasDividend },
      { label: 'Trend Above 200-Day SMA Support', pass: sma200Ref != null && ltp > 0 && ltp >= sma200Ref, val: sma200Ref != null ? (ltp >= sma200Ref ? `Above SMA200 (Rs. ${Number(sma200Ref).toFixed(1)})` : `Below SMA200 (Rs. ${Number(sma200Ref).toFixed(1)})`) : 'No 200-day data', hasData: sma200Ref != null }
    ];

    let score = 0;
    let realDataCount = 0;
    criteria.forEach(c => {
      if (c.hasData && c.pass) score++;
      if (c.hasData) realDataCount++;
    });

    // Flag insufficient data when fewer than 5 criteria have real values
    const insufficientData = realDataCount < 5;

    let rating = 'Stable Quality';
    let color = '#38bdf8';
    if (insufficientData) { rating = 'Insufficient NEPSE Data'; color = '#94a3b8'; }
    else if (score >= 8) { rating = 'Strong Institutional Quality'; color = 'var(--bull)'; }
    else if (score <= 4) { rating = 'High Speculative Risk'; color = '#F43F5E'; }

    return { score, rating, color, criteria, realDataCount, insufficientData, totalCriteria: criteria.length };
  }, [d, liveDetail, history12M, stockMetrics]);

  // Calculator State
  const calcInitializedSymRef = useRef('');
  const [qtyInput, setQtyInput] = useState('100');
  const [priceInput, setPriceInput] = useState(String(d?.ltp || ''));
  const [waccInput, setWaccInput] = useState(String(d?.ltp ? Number(d.ltp * 0.92).toFixed(1) : ''));
  const [holdType, setHoldType] = useState('individual_short');
  const [calcMode, setCalcMode] = useState('buy');
  const [investorType, setInvestorType] = useState('INDIVIDUAL'); // 'INDIVIDUAL' | 'INSTITUTIONAL'
  const [holdingPeriod, setHoldingPeriod] = useState('SHORT_TERM'); // 'SHORT_TERM' (<365d) | 'LONG_TERM' (>=365d)

  useEffect(() => {
    if (!d?.symbol) return;
    if (calcInitializedSymRef.current !== d.symbol) {
      calcInitializedSymRef.current = d.symbol;
      if (d?.ltp > 0) {
        setPriceInput(String(d.ltp));
        setWaccInput(String(Number(d.ltp * 0.92).toFixed(1)));
      }
      setInvestorType('INDIVIDUAL');
      setHoldingPeriod('SHORT_TERM');
    } else if (!priceInput && d?.ltp > 0) {
      setPriceInput(String(d.ltp));
      setWaccInput(String(Number(d.ltp * 0.92).toFixed(1)));
    }
  }, [d?.symbol, d?.ltp]);

  // Statutory NEPSE WACC & CGT Breakdown Helper
  const computeNepseRoundTripTrade = useCallback(({
    qty = 0,
    buyWacc = 0,
    sellPrice = 0,
    investor = 'INDIVIDUAL',
    horizon = 'SHORT_TERM',
  }) => {
    const cleanQty = Math.max(0, Math.round(Number(qty) || 0));
    const cleanWacc = Math.max(0, Number(buyWacc) || 0);
    const cleanSell = Math.max(0, Number(sellPrice) || 0);
    const grossSellAmt = cleanQty * cleanSell;
    const totalCostBasis = cleanQty * cleanWacc;

    let commRate = 0.0036;
    if (grossSellAmt > 10_000_000) commRate = 0.0024;
    else if (grossSellAmt > 2_000_000) commRate = 0.0027;
    else if (grossSellAmt > 500_000) commRate = 0.0031;
    else if (grossSellAmt > 50_000) commRate = 0.0033;

    const brokerCommission = cleanQty > 0 && grossSellAmt > 0 ? Math.max(10, grossSellAmt * commRate) : 0;
    const sebonFee = grossSellAmt * 0.00015;
    const dpFee = cleanQty > 0 ? 25.0 : 0;

    const netSellBeforeTax = grossSellAmt - brokerCommission - sebonFee - dpFee;
    const taxableGain = Math.max(0, netSellBeforeTax - totalCostBasis);

    const cgtRate =
      investor === 'INSTITUTIONAL'
        ? 0.10
        : horizon === 'LONG_TERM'
          ? 0.0375
          : 0.05;

    const cgtAmount = Number((taxableGain * cgtRate).toFixed(2));
    const netReceivable = Number((netSellBeforeTax - cgtAmount).toFixed(2));
    const netProfit = Number((netReceivable - totalCostBasis).toFixed(2));
    const netRoiPct = totalCostBasis > 0 ? Number(((netProfit / totalCostBasis) * 100).toFixed(2)) : 0;

    return {
      grossSellAmt: Number(grossSellAmt.toFixed(2)),
      totalCostBasis: Number(totalCostBasis.toFixed(2)),
      commRatePct: Number((commRate * 100).toFixed(2)),
      brokerCommission: Number(brokerCommission.toFixed(2)),
      sebonFee: Number(sebonFee.toFixed(2)),
      dpFee,
      taxableGain: Number(taxableGain.toFixed(2)),
      cgtRatePct: Number((cgtRate * 100).toFixed(2)),
      cgtAmount,
      netReceivable,
      netProfit,
      netRoiPct,
    };
  }, []);

  const calcResult = useMemo(() => {
    const qty = Math.max(0, parseFloat(qtyInput) || 0);
    const price = Math.max(0, parseFloat(priceInput) || 0);
    const wacc = Math.max(0, parseFloat(waccInput) || 0);
    if (!qty || !price) return null;
    if (calcMode === 'buy') {
      const res = calculateBuyDetails(qty, price, true);
      const dp = res.dpFee ?? 25;
      const expectedTotal = Number(((res.shareValue || res.grossAmount || (qty * price)) + (res.commission || 0) + (res.sebonFee || 0) + dp).toFixed(2));
      return {
        ...res,
        dpFee: dp,
        totalAmount: expectedTotal
      };
    }
    if (calcMode === 'sell') {
      const rt = computeNepseRoundTripTrade({
        qty,
        buyWacc: wacc,
        sellPrice: price,
        investor: investorType,
        horizon: holdingPeriod,
      });
      return {
        ...rt,
        commission: rt.brokerCommission,
        shareValue: rt.grossSellAmt,
        profit: rt.netProfit,
      };
    }
    return null;
  }, [qtyInput, priceInput, waccInput, calcMode, investorType, holdingPeriod, computeNepseRoundTripTrade]);



  // Auto-fetch SQLite ledger telemetry row for this stock (used by AI Guru Quantitative Card)
  useEffect(() => {
    if (!d?.symbol) return;
    const sym = String(d.symbol).toUpperCase().trim();
    let cancelled = false;
    (async () => {
      try {
        const resp = await fetch(`${getProxyBase()}/api/stocks/${encodeURIComponent(sym)}/ledger-telemetry`, {
          headers: { Accept: 'application/json' }
        });
        if (!cancelled && resp.ok) {
          const data = await resp.json();
          if (data?.ledgerRow) setLedgerTelemetry(data.ledgerRow);
        }
      } catch (_) { /* silently ignore — AI Guru has its own fallback */ }
    })();
    return () => { cancelled = true; };
  }, [d?.symbol]);

  const generateAi = async () => {
    const seq = ++aiSeqRef.current;
    const reqSym = d?.symbol;
    setAiLoading(true);
    setAiResult('');
    try {
      const assessment = await runAiQuantitativeAssessment({
        symbol: d.symbol,
        quote: {
          symbol: d.symbol,
          ltp: d.ltp,
          todayClose: d.close || d.ltp,
          prevClose: d.prevClose,
          volume: d.volume,
          turnover: d.turnover,
          isHoliday: marketStatus?.isHoliday,
          holidayName: marketStatus?.holidayName
        },
        candles: realPriceHistory && realPriceHistory.length > 0 ? realPriceHistory : (history || []),
        ledgerTelemetry,
        broker5DRawPayload: realBrokerAnalysis
      });

      const res = await analyzeStockWithAi(d, {
        symbol: d.symbol,
        userQuestion: assessment?.aiPromptContext || '',
        historyStr: `LTP: Rs. ${assessment?.verifiedPrice || d.ltp}, 14D ATR: Rs. ${assessment?.metrics?.atr14 || '—'}, 52W High: Rs. ${d.high52w || null}, 52W Low: ${d.low52w || null}, EPS: ${d.eps}, P/E: ${d.pe}`,
        adSignal: realBrokerAnalysis?.adSignal || marketDepth?.demandStatus || 'Stable',
        realPriceHistory,
        realBrokerAnalysis
      });
      if (aiSeqRef.current !== seq || d?.symbol !== reqSym) return;
      const textOut = res?.report || res?.text;
      if (textOut) {
        setAiResult(textOut);
      } else {
        setAiResult(generateOfflineStockReport(d, null, realPriceHistory, realBrokerAnalysis));
      }
    } catch (_) {
      if (aiSeqRef.current !== seq || d?.symbol !== reqSym) return;
      setAiResult(generateOfflineStockReport(d, null, realPriceHistory, realBrokerAnalysis));
    }
    if (aiSeqRef.current === seq) setAiLoading(false);
  };

  const bookClosureAlert = useMemo(() => {
    const divs = dividendHistory?.dividends || dividendHistory?.data || [];
    return buildBookClosureAlert(d?.symbol, divs, realPriceHistory);
  }, [dividendHistory, d?.symbol, realPriceHistory]);

  const earningsContext = useMemo(() => {
    return getScripEarningsContext(d?.symbol, d?.sector);
  }, [d?.symbol, d?.sector]);

  const multiSessionFootprint = useMemo(() => {
    if (!d?.symbol) return null;

    // Fast-path: Prioritize authentic bundled multi-session ledger audit data
    const cum = realBrokerAnalysis?.cumulative || getCumulativeBrokerData(d.symbol);
    if (cum && Array.isArray(cum.topAccumulators) && cum.topAccumulators.length > 0) {
      const topDom = Number(cum.bcr3Cumulative || 0);
      const resolvedSessions = resolveCumulativeSessionCount(cum);
      return {
        symbol: d.symbol,
        totalSessions: resolvedSessions,
        coverage: cum.coverage || null,
        totalVolume: cum.totalVolume,
        totalTurnover: cum.totalVolume * (cum.institutionalCostBasis || d.ltp || 100),
        netAccumulators: cum.topAccumulators.map(a => ({
          broker: String(a.broker || a.brokerId || ''),
          brokerId: String(a.broker || a.brokerId || ''),
          brokerName: getBrokerName(String(a.broker || a.brokerId || '')),
          netQty: Number(a.netQty ?? a.netKitta ?? 0),
          netKitta: Number(a.netQty ?? a.netKitta ?? 0),
          netAmount: Number(a.netAmt ?? a.netAmount ?? ((a.netQty || 0) * (a.avgBuyRate || d.ltp || 100))),
          buyQty: Number(a.buyVol ?? a.buyQty ?? 0),
          buyKitta: Number(a.buyVol ?? a.buyQty ?? 0),
          sellQty: Number(a.sellVol ?? a.sellQty ?? 0),
          sellKitta: Number(a.sellVol ?? a.sellQty ?? 0),
          avgRate: Number(a.avgBuyRate || d.ltp || 0),
          retentionPct: a.buyVol > 0 ? Number(((a.netQty / a.buyVol) * 100).toFixed(1)) : 100
        })),
        netDistributors: (cum.topDistributors || []).map(a => ({
          broker: String(a.broker || a.brokerId || ''),
          brokerId: String(a.broker || a.brokerId || ''),
          brokerName: getBrokerName(String(a.broker || a.brokerId || '')),
          netQty: Math.abs(Number(a.netQty ?? a.netKitta ?? 0)),
          netKitta: Math.abs(Number(a.netQty ?? a.netKitta ?? 0)),
          netAmount: Math.abs(Number(a.netAmt ?? a.netAmount ?? ((a.netQty || 0) * (a.avgSellRate || d.ltp || 100)))),
          buyQty: Number(a.buyVol ?? a.buyQty ?? 0),
          buyKitta: Number(a.buyVol ?? a.buyQty ?? 0),
          sellQty: Number(a.sellVol ?? a.sellQty ?? 0),
          sellKitta: Number(a.sellVol ?? a.sellQty ?? 0),
          avgRate: Number(a.avgSellRate || d.ltp || 0),
          retentionPct: 0
        })),
        smartMoneyStance: cum.smartMoneyNetFlowPct >= 5.0 ? 'OPERATOR_ACCUMULATION' : cum.smartMoneyNetFlowPct <= -5.0 ? 'OPERATOR_DISTRIBUTION' : 'RETAIL_FRAGMENTED',
        stanceExplanation: `Multi-Session Ledger Audit${resolvedSessions > 0 ? ` (${resolvedSessions.toLocaleString()} sessions)` : ''}: Top-3 accumulators hold ${cum.bcr3Cumulative}% vs Top-3 distributors ${cum.scr3Cumulative ?? 0}% (institutional cost basis Rs. ${cum.institutionalCostBasis}).`,
        topBrokerDominancePct: topDom,
        washTradingRisk: (cum.bcr3Cumulative >= 35 && cum.scr3Cumulative >= 35) ? 'MODERATE_CHURN' : false
      };
    }

    const sessions = [];
    if (Array.isArray(floorsheet) && floorsheet.length > 0) {
      sessions.push(floorsheet);
    } else if (realFloorsheet) {
      if (Array.isArray(realFloorsheet.rows) && realFloorsheet.rows.length > 0) sessions.push(realFloorsheet.rows);
      else if (Array.isArray(realFloorsheet.trades) && realFloorsheet.trades.length > 0) sessions.push(realFloorsheet.trades);
      else if (Array.isArray(realFloorsheet) && realFloorsheet.length > 0) sessions.push(realFloorsheet);
    }
    if (sessions.length === 0 && realBrokerAnalysis) {
      const brokerList = Array.isArray(realBrokerAnalysis.brokers) && realBrokerAnalysis.brokers.length > 0
        ? realBrokerAnalysis.brokers
        : [...(realBrokerAnalysis.topBuyers || []), ...(realBrokerAnalysis.topSellers || [])];
      const synthTrades = [];
      const seenBrokers = new Set();
      brokerList.forEach(b => {
        const bId = String(b.broker || b.brokerId || b.id || '').trim();
        if (!bId || seenBrokers.has(bId)) return;
        seenBrokers.add(bId);
        const bQty = Number(b.buyQty ?? b.volume ?? b.kitta ?? 0);
        const sQty = Number(b.sellQty ?? 0);
        const bRate = Number(b.avgBuyRate || (b.buyAmt && bQty > 0 ? b.buyAmt / bQty : d.ltp || 0));
        const sRate = Number(b.avgSellRate || (b.sellAmt && sQty > 0 ? b.sellAmt / sQty : d.ltp || 0));
        if (bQty > 0) synthTrades.push({ buyer: bId, buyerBroker: bId, qty: bQty, quantity: bQty, rate: bRate, amount: bQty * bRate });
        if (sQty > 0) synthTrades.push({ seller: bId, sellerBroker: bId, qty: sQty, quantity: sQty, rate: sRate, amount: sQty * sRate });
      });
      if (synthTrades.length > 0) sessions.push(synthTrades);
    }
    if (sessions.length === 0) return null;
    return calculateMultiSessionBrokerFootprint(sessions, d.symbol, d.ltp);
  }, [d?.symbol, d?.ltp, floorsheet, realFloorsheet, realBrokerAnalysis]);

  const broker12M = useMemo(() => {
    const primary = Array.isArray(realBrokerAnalysis?.dailyFlow) ? realBrokerAnalysis.dailyFlow : [];
    const multi = Array.isArray(brokerAccumData?.dailyFlow) ? brokerAccumData.dailyFlow : [];
    const fiveD = Array.isArray(broker5DData?.dailyFlow) ? broker5DData.dailyFlow : [];
    const allT = Array.isArray(allTimeBrokerAnalysis?.dailyFlow) ? allTimeBrokerAnalysis.dailyFlow : [];
    const best = [primary, multi, fiveD, allT].sort((a, b) => b.length - a.length)[0] || [];
    if (best.length > 0) {
      return [...best]
        .map(row => {
          const canonicalNet = Array.isArray(row?.brokers) && row.brokers.length > 0
            ? computeCanonicalDailyInstNetFlow(row.brokers)
            : Number(row?.netFlow || 0);
          return { ...row, netFlow: canonicalNet };
        })
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    }
    if (Array.isArray(multiSessionFootprint?.sessions) && multiSessionFootprint.sessions.length > 0) {
      return [...multiSessionFootprint.sessions]
        .map(s => ({
          date: s.date,
          netFlow: Number(s.netFlow ?? s.topAccumNet ?? 0),
        }))
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    }
    return [];
  }, [realBrokerAnalysis, brokerAccumData, broker5DData, allTimeBrokerAnalysis, multiSessionFootprint]);

  // ── Category Definitions for Organized Navigation (Share Hub, Zerodha Kite & Groww Reference) ──
  const tabCategories = useMemo(() => [
    { id: 'all', label: 'All Tabs', count: 14 },
    { id: 'sniper', label: '⚡ 7–10D Sniper', count: SNIPER_STOCK_TAB_IDS.length },
    { id: 'trading', label: '⚡ Trading & Flow', count: 8 },
    { id: 'financials', label: '📑 Financials', count: 4 },
    { id: 'tools', label: '🧠 Analytics & AI', count: 2 }
  ], []);

  // ── Organized Tabs by Importance & Alpha Decision Flow ──
  const allTabs = useMemo(() => [
    // ── Tier 1: Actionable Trading, Flow & AI Decision Signals ──
    {
      id: 'overview',
      label: 'Overview',
      icon: Activity,
      category: 'trading',
      badge: null
    },
    {
      id: 'technicals',
      label: 'Technical Edge',
      icon: Zap,
      category: 'trading',
      badge: '⭐ Pro',
      isProTab: true
    },
    {
      id: 'market_depth',
      label: 'Market Depth',
      icon: Layers,
      category: 'trading',
      badge: '📊 Live'
    },
    {
      id: 'broker_analysis',
      label: 'Broker Flow',
      icon: BarChart2,
      category: 'trading',
      badge: '🔥 Smart Money'
    },
    {
      id: 'broker_dominance',
      label: 'Broker Dominance',
      icon: Crown,
      category: 'trading',
      badge: '⭐ Pro',
      isProTab: true
    },
    {
      id: 'ai_calc',
      label: 'AI Guru & Targets',
      icon: BrainCircuit,
      category: 'tools',
      badge: '🧠 AI Alpha'
    },
    {
      id: 'floorsheet',
      label: 'Floorsheet',
      icon: BookOpen,
      category: 'trading',
      badge: null
    },
    {
      id: 'volume_profile',
      label: 'Volume Profile (POC)',
      icon: Activity,
      category: 'trading',
      badge: '📊 POC'
    },

    // ── Tier 2: Financials & Corporate Actions (Valuation & Fundamentals) ──
    {
      id: 'fundamentals',
      label: 'Fundamentals',
      icon: PieChart,
      category: 'financials',
      badge: '📑 Reports'
    },
    {
      id: 'dividends',
      label: 'Dividends & Rights',
      icon: Calendar,
      category: 'financials',
      badge: '💰 Bonus'
    },
    {
      id: 'reports',
      label: 'Reports & News',
      icon: BookOpen,
      category: 'financials',
      badge: null
    },
    {
      id: 'history',
      label: 'Price History',
      icon: LineChart,
      category: 'trading',
      badge: '1Y'
    },
    {
      id: 'compare',
      label: 'Compare Peers',
      icon: BarChart2,
      category: 'financials',
      badge: null
    },

    // ── Tier 3: Cycles & Seasonality ──
    {
      id: 'seasonality',
      label: 'Seasonality',
      icon: Calendar,
      category: 'tools',
      badge: null
    }
  ], []);

  const displayedTabs = useMemo(() => {
    if (tabCategory === 'all') return allTabs;
    if (tabCategory === 'sniper') {
      return SNIPER_STOCK_TAB_IDS
        .map(id => allTabs.find(t => t.id === id))
        .filter(Boolean);
    }
    return allTabs.filter(t => t.category === tabCategory);
  }, [tabCategory, allTabs]);

  const tabs = allTabs;

  useEffect(() => {
    if (typeof document !== 'undefined') {
      const originalOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => {
        document.body.style.overflow = originalOverflow;
      };
    }
  }, []);

  // Strict Guard: Live intraday 1D broker analytics available globally across all modal tabs (respects selected date)
  const isStrict1DBa = (ba) => {
    if (!ba || typeof ba !== 'object') return false;
    if (ba.timeframe === 'ALL' || ba.timeframe === 'all' || ba.isAllTime) return false;
    if (Number(ba.tradingDays || 0) > 1 || Number(ba.timeframeDays || 0) > 1) return false;
    if (ba.days && ba.days !== 1 && ba.days !== '1') return false;
    return true;
  };
  const getBaDate = (ba) => String(ba?.businessDate || ba?.toDate || ba?.date || '').slice(0, 10);
  const pure1DBa = (() => {
    if (brokerDate && realBrokerAnalysis && getBaDate(realBrokerAnalysis) === brokerDate && isStrict1DBa(realBrokerAnalysis)) {
      return realBrokerAnalysis;
    }
    const liveOpenNow = Boolean(marketStatus?.isOpen && !brokerDate);
    const todayLiveIso = latestTradingSession(appNow, false);
    const candidates = [
      isStrict1DBa(broker1DData) ? broker1DData : null,
      isStrict1DBa(realBrokerAnalysis) ? realBrokerAnalysis : null,
      liveOpenNow ? null : getCachedRealBrokerAnalysis(d?.symbol, 1)
    ].filter(c => isStrict1DBa(c));
    if (candidates.length === 0) return null;
    if (liveOpenNow) {
      const todayCandidates = candidates.filter(c => getBaDate(c) === todayLiveIso || c?.isLiveSession || String(c?.source || '').startsWith('live_intraday'));
      if (todayCandidates.length > 0) {
        todayCandidates.sort((a, b) => Number(b?.totalVolume || 0) - Number(a?.totalVolume || 0));
        return todayCandidates[0];
      }
    }
    candidates.sort((a, b) => getBaDate(b).localeCompare(getBaDate(a)));
    return candidates[0];
  })();

  const activeSessionDate = marketStatus?.isOpen
    ? (marketStatus?.currentSessionDate || marketStatus?.sessionDate || latestTradingSession(appNow, false))
    : lastClosedSession;
  const todaySessionDate = activeSessionDate;
  const isHistoricalDateSelected = Boolean(modalSessionDate && modalSessionDate !== activeSessionDate && modalSessionDate <= maxAllowedSessionDate);
  const quoteRowDate = String(d?.businessDate || '').trim().slice(0, 10);
  const isQuotePriorSessionStale = Boolean(
    !isHistoricalDateSelected &&
    marketStatus?.isOpen &&
    /^\d{4}-\d{2}-\d{2}$/.test(quoteRowDate) &&
    quoteRowDate < activeSessionDate
  );
  let resolvedBadgeSessionDate = isHistoricalDateSelected
    ? modalSessionDate
    : (isQuotePriorSessionStale
        ? quoteRowDate
        : (marketStatus?.isOpen ? activeSessionDate : lastClosedSession));
  if (!resolvedBadgeSessionDate || resolvedBadgeSessionDate > maxAllowedSessionDate) {
    resolvedBadgeSessionDate = lastClosedSession <= maxAllowedSessionDate ? lastClosedSession : maxAllowedSessionDate;
  }
  const modalBadgeSessionDate = resolvedBadgeSessionDate;
  const hasLiveIntradayQuotes = Boolean(
    !isQuotePriorSessionStale && (
      liveQuote?.ltp > 0 ||
      d?.trades > 0 ||
      d?.volume > 0 ||
      d?.turnover > 0 ||
      d?.ltp > 0
    )
  );
  const isModalLive = Boolean(marketStatus?.isOpen && !isHistoricalDateSelected && !isQuotePriorSessionStale && hasLiveIntradayQuotes);
  const modalBadgeLastUpdatedMs = (
    d?.lastUpdatedMs ||
    liveQuote?.lastUpdatedMs ||
    (isModalLive ? (liveQuote?.lastUpdated ? new Date(liveQuote.lastUpdated).getTime() : Date.now()) : null) ||
    (() => {
      const lu = getLastDataUpdateTime?.();
      return lu?.iso ? new Date(lu.iso).getTime() : null;
    })() ||
    (d?.lastUpdated ? new Date(d.lastUpdated).getTime() : (d?.asOf ? new Date(d.asOf).getTime() : null))
  );

  const modalContent = (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 99999,
        background: '#0B0E14',
        display: 'flex',
        flexDirection: 'column',
        animation: 'fadeIn 0.2s ease-out'
      }}
    >
      {/* ── Top Header with Safe Area Protection ── */}
      <div style={{
        paddingTop: 'max(12px, calc(env(safe-area-inset-top, 0px) + 8px))',
        paddingBottom: '12px',
        paddingLeft: '16px',
        paddingRight: '16px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderBottom: '1px solid rgba(255, 255, 255, 0.07)',
        background: '#0B0E14',
        flexWrap: 'wrap',
        gap: 8
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flexShrink: 0 }}>
          <button
            type="button"
            aria-label="Close stock detail modal"
            onClick={onClose}
            style={{
              background: 'rgba(255,255,255,0.06)',
              border: 'none',
              borderRadius: 8,
              padding: 6,
              color: '#ffffff',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
            title="Back (पछाडि)"
          >
            <ChevronLeft style={{ width: 22, height: 22 }} />
          </button>
          <div style={{ fontSize: 18, fontWeight: 900, color: '#ffffff', whiteSpace: 'nowrap' }}>
            {d.symbol}
          </div>
          <SessionFreshnessBadge
            compact={true}
            sessionDate={modalBadgeSessionDate}
            lastUpdatedMs={modalBadgeLastUpdatedMs}
            isLive={isModalLive}
            isHistorical={isHistoricalDateSelected}
            hasLiveTrades={hasLiveIntradayQuotes}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => {
              const sym = d.symbol;
              if (sym) {
                const res = toggleWatchlist(sym);
                setIsFavorite(Boolean(res.watched ?? res.isWatched));
              }
            }}
            title={isFavorite ? 'Remove from Watchlist' : 'Add to Watchlist'}
            style={{
              background: isFavorite ? 'rgba(251, 191, 36, 0.15)' : 'rgba(255,255,255,0.06)',
              border: `1px solid ${isFavorite ? 'rgba(251, 191, 36, 0.45)' : 'rgba(255,255,255,0.1)'}`,
              borderRadius: 8,
              color: isFavorite ? '#fbbf24' : 'rgba(255,255,255,0.7)',
              cursor: 'pointer',
              padding: '5px 8px',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 12,
              fontWeight: 700,
              transition: 'all 0.15s'
            }}
          >
            <Star style={{ width: 14, height: 14, fill: isFavorite ? '#fbbf24' : 'none' }} />
            <span>{isFavorite ? 'Watched' : 'Watch'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowAlertModal(true)}
            title="Configure Breakout Price & RVOL Alert"
            style={{
              background: 'rgba(56, 189, 248, 0.12)',
              border: '1px solid rgba(56, 189, 248, 0.35)',
              borderRadius: 8,
              color: '#38bdf8',
              cursor: 'pointer',
              padding: '5px 8px',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 12,
              fontWeight: 700,
              transition: 'all 0.15s'
            }}
          >
            <Bell style={{ width: 14, height: 14 }} />
            <span>Alert</span>
          </button>

          <button
            type="button"
            onClick={() => setShowHubModal(true)}
            title="Open Unified Floorsheet & Market Data Telemetry Hub"
            style={{
              background: 'rgba(99, 102, 241, 0.15)',
              border: '1px solid rgba(99, 102, 241, 0.4)',
              borderRadius: 8,
              color: '#a5b4fc',
              cursor: 'pointer',
              padding: '5px 8px',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 12,
              fontWeight: 700,
              transition: 'all 0.15s'
            }}
          >
            <Activity style={{ width: 14, height: 14 }} />
            <span className="hidden sm:inline">Telemetry Hub</span>
            <span className="sm:hidden">Hub</span>
          </button>

          <button
            type="button"
            onClick={async () => {
              const sym = d.symbol;
              if (!sym) return;
              const dSeq = ++depthSeqRef.current;
              try {
                const q = await fetchLiveStockQuote(sym);
                if (q && q.ltp > 0 && activeSymbolRef.current === sym) setLiveQuote(q);
                if (activeTab === 'market_depth' || activeTab === 'depth_broker') {
                  const depth = await fetchMarketDepth(sym, isMarketOpen() ? '' : modalSessionDate);
                  if (depth && depthSeqRef.current === dSeq && activeSymbolRef.current === sym) setRealMarketDepth(depth);
                }
                if (activeTab === 'floorsheet') {
                  fetchFloorsheetData(floorsheetPage, { refresh: true });
                }
                if (activeTab === 'overview' || activeTab === 'broker_analysis' || activeTab === 'depth_broker') {
                  fetchBrokerAnalysisData(brokerDays, brokerDate, { refresh: true });
                }
              } catch (_) {}
            }}
            title="Refresh Live Price"
            style={{
              background: 'rgba(255,255,255,0.06)',
              border: '1px solid rgba(255,255,255,0.1)',
              borderRadius: 8,
              color: 'rgba(255,255,255,0.8)',
              cursor: 'pointer',
              padding: '5px 8px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              transition: 'all 0.15s'
            }}
          >
            <RefreshCw style={{ width: 14, height: 14 }} />
          </button>
        </div>
      </div>

      {/* ── Category Quick-Filter Strip (Zerodha Kite & Share Hub Reference) ── */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '8px 12px 4px 12px',
        background: '#0B0E14',
        overflowX: 'auto',
        scrollbarWidth: 'none',
        msOverflowStyle: 'none'
      }}>
        {tabCategories.map(cat => {
          const isCatActive = tabCategory === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => {
                setTabCategory(cat.id);
                if (cat.id === 'sniper') {
                  setSniperFocusMode(true);
                  if (!SNIPER_STOCK_TAB_IDS.includes(activeTab)) {
                    setActiveTab(SNIPER_STOCK_TAB_IDS[0]);
                  }
                } else {
                  if (cat.id === 'all' && getSniperFocusMode()) {
                    setSniperFocusMode(false);
                  }
                  if (cat.id !== 'all') {
                    const match = allTabs.find(t => t.category === cat.id);
                    const isCurrentInCat = allTabs.find(t => t.id === activeTab)?.category === cat.id;
                    if (!isCurrentInCat && match) {
                      setActiveTab(match.id);
                    }
                  }
                }
              }}
              style={{
                fontSize: 11,
                fontWeight: isCatActive ? 800 : 600,
                padding: '4px 10px',
                borderRadius: 8,
                border: isCatActive ? '1px solid rgba(59, 130, 246, 0.45)' : '1px solid rgba(255, 255, 255, 0.05)',
                background: isCatActive ? 'rgba(59, 130, 246, 0.18)' : 'rgba(255, 255, 255, 0.02)',
                color: isCatActive ? '#60a5fa' : '#64748b',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                transition: 'all 0.15s ease'
              }}
            >
              {cat.label} ({cat.count})
            </button>
          );
        })}
      </div>

      {/* ── Eye-Friendly Pill-Style Tab Selector ── */}
      <div
        ref={tabBarRef}
        style={{
          display: 'flex',
          overflowX: 'auto',
          gap: 6,
          padding: '6px 12px 10px 12px',
          background: '#0B0E14',
          borderBottom: '1px solid rgba(255,255,255,0.07)',
          scrollbarWidth: 'none',
          msOverflowStyle: 'none'
        }}
      >
        {displayedTabs.map(t => {
          const isActive = activeTab === t.id;
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              data-active={isActive ? "true" : "false"}
              onClick={() => {
                triggerHaptic(25);
                setActiveTab(t.id);
              }}
              style={{
                fontSize: 12,
                padding: '7px 13px',
                whiteSpace: 'nowrap',
                borderRadius: 20,
                border: isActive
                  ? (t.isProTab ? '1px solid rgba(16, 185, 129, 0.55)' : '1px solid rgba(56, 117, 246, 0.5)')
                  : (t.isProTab ? '1px solid rgba(16, 185, 129, 0.22)' : '1px solid rgba(255,255,255,0.06)'),
                color: isActive ? (t.isProTab ? '#34d399' : '#60a5fa') : '#94a3b8',
                background: isActive
                  ? (t.isProTab ? 'rgba(16, 185, 129, 0.14)' : 'rgba(56, 117, 246, 0.16)')
                  : 'rgba(255,255,255,0.02)',
                cursor: 'pointer',
                fontWeight: isActive ? '800' : '600',
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                transition: 'all 0.15s ease',
                boxShadow: isActive ? '0 0 12px rgba(56, 117, 246, 0.2)' : 'none'
              }}
            >
              <Icon style={{ width: 13, height: 13, opacity: isActive ? 1 : 0.7 }} />
              <span>{t.label}</span>
              {t.badge && (
                <span style={{
                  fontSize: 9.5,
                  fontWeight: 800,
                  padding: '1px 5px',
                  borderRadius: 6,
                  background: isActive ? 'rgba(56, 117, 246, 0.25)' : 'rgba(255,255,255,0.06)',
                  color: isActive ? '#93c5fd' : '#64748b',
                  letterSpacing: '0.02em'
                }}>
                  {t.id === 'market_depth' ? (isModalLive ? '📊 Live' : '🌙 VAP') : t.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* ── Sub-Millisecond Progress Bar Shimmer Line for StockDetailModal ── */}
      <LoadingShimmerBar active={Boolean(realHistoryLoading || brokerAnalysisLoading || floorsheetLoading || compareLoading || marketDepthLoading || brokerAccumLoading || aiLoading)} />

      {/* ── Scrollable Body with smooth scrollTop=0 on open ── */}
      <div
        ref={scrollRef}
        className="stock-modal-body"
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '14px 16px calc(40px + env(safe-area-inset-bottom, 0px))',
          WebkitOverflowScrolling: 'touch'
        }}
      >
        <ErrorBoundary moduleName={`Stock Details: ${d?.symbol || ''} (${activeTab})`} activeTab={activeTab} resetKey={`${d?.symbol || ''}-${activeTab}`}>
        {/* ════ TAB 1: STOCK INFORMATION (OVERVIEW) — ZERODHA KITE & GROWW REFERENCE ════ */}
        {activeTab === 'overview' && (() => {
          const prevClose = Number(d.prevClose || (d.ltp - (d.change || 0)));
          const todayLow = Number(d.low || d.dayLow || d.ltp);
          const todayHigh = Number(d.high || d.dayHigh || d.ltp);
          const low52 = Number(d.low52w || todayLow);
          const high52 = Number(d.high52w || todayHigh);

          const todaySpan = Math.max(0.1, todayHigh - todayLow);
          const todayRangePct = Math.min(100, Math.max(0, ((d.ltp - todayLow) / todaySpan) * 100));

          const span52 = Math.max(0.1, high52 - low52);
          const w52RangePct = Math.min(100, Math.max(0, ((d.ltp - low52) / span52) * 100));

          const { ceiling: circuitCeiling, floor: circuitFloor } = getCircuitLimits(prevClose);
          const overviewOrderFlowVeto = evaluateOrderFlowVeto(realBrokerAnalysis || d?.realBrokerAnalysis, d);
          const overviewOffloadWarning = realBrokerAnalysis?.operatorOffloadWarning || evaluateOperatorOffloadWarning(d.symbol, realBrokerAnalysis || d?.realBrokerAnalysis, d);

          // ── INSTITUTIONAL OPERATOR FLOOR & SAFE ENTRY RADAR DATA ──
          // Prefer live 5D SQLite broker ledger (broker5DData — fetched on Overview mount) so Overview's Smart Money gate matches Broker Dominance (1W) from second 0
          const rawCumLedger = realBrokerAnalysis?.cumulative || getCumulativeBrokerData(d.symbol);
          const b5Brokers = Array.isArray(broker5DData?.allBrokers) && broker5DData.allBrokers.length > 0
            ? broker5DData.allBrokers
            : (Array.isArray(broker5DData?.brokers) ? broker5DData.brokers : []);
          const b5Accums = (Array.isArray(broker5DData?.topAccumulators) && broker5DData.topAccumulators.length > 0)
            ? broker5DData.topAccumulators
            : (Array.isArray(broker5DData?.topNetBuyers) && broker5DData.topNetBuyers.length > 0
                ? broker5DData.topNetBuyers
                : b5Brokers
                    .map((b) => {
                      const buyV = Number(b?.buyQty ?? b?.buyVol ?? b?.buyVolume ?? 0);
                      const sellV = Number(b?.sellQty ?? b?.sellVol ?? b?.sellVolume ?? 0);
                      const netQ = b?.netQty != null ? Number(b.netQty) : (b?.netVol != null ? Number(b.netVol) : (buyV - sellV));
                      return { ...b, broker: b?.broker ?? b?.brokerId ?? b?.id, buyVol: buyV, sellVol: sellV, netQty: netQ };
                    })
                    .filter((b) => b.netQty > 0)
                    .sort((a, b) => b.netQty - a.netQty));
          const b5Dists = (Array.isArray(broker5DData?.topDistributors) && broker5DData.topDistributors.length > 0)
            ? broker5DData.topDistributors
            : (Array.isArray(broker5DData?.topNetSellers) && broker5DData.topNetSellers.length > 0
                ? broker5DData.topNetSellers
                : b5Brokers
                    .map((b) => {
                      const buyV = Number(b?.buyQty ?? b?.buyVol ?? b?.buyVolume ?? 0);
                      const sellV = Number(b?.sellQty ?? b?.sellVol ?? b?.sellVolume ?? 0);
                      const netQ = b?.netQty != null ? Number(b.netQty) : (b?.netVol != null ? Number(b.netVol) : (buyV - sellV));
                      return { ...b, broker: b?.broker ?? b?.brokerId ?? b?.id, buyVol: buyV, sellVol: sellV, netQty: netQ };
                    })
                    .filter((b) => b.netQty < 0)
                    .sort((a, b) => a.netQty - b.netQty));
          const cumLedger = (b5Accums.length > 0 || b5Dists.length > 0)
            ? {
                ...(rawCumLedger || {}),
                topAccumulators: b5Accums,
                topDistributors: b5Dists,
                sessionsCount: broker5DData?.tradingDays || 5,
                institutionalCostBasis: Number(broker5DData?.bigBrokerVWAP || broker5DData?.vwap || rawCumLedger?.institutionalCostBasis || 0),
                netCashBreakeven: Number(rawCumLedger?.netCashBreakeven || broker5DData?.bigBrokerVWAP || broker5DData?.vwap || 0),
              }
            : rawCumLedger;
          const operatorFloor = cumLedger?.institutionalCostBasis || Number(d.institutionalCostBasis || 0) || Number(realBrokerAnalysis?.vwap || 0) || Number(realBrokerAnalysis?.sessionVwap || 0) || 0;
          const netCashBreakeven = Number(cumLedger?.netCashBreakeven || operatorFloor);
          const validLtp = Number(d.ltp || 0);
          const hasValidLtp = validLtp > 0;
          const operatorPremiumPct = (operatorFloor > 0 && hasValidLtp) ? (((validLtp - operatorFloor) / operatorFloor) * 100) : 0;
          const overviewAtr = hasValidLtp
            ? ((d.atr && Number(d.atr) > 0) ? Number(d.atr) : Math.max(2, validLtp * 0.035))
            : 0;
          const horizonTargets = hasValidLtp
            ? calculateMultiHorizonTargets(
                validLtp,
                Number(d.high52 || d.high52w || 0),
                Number(d.low52 || d.low52w || 0),
                overviewAtr,
                Number(d.pChange || d.change || 0),
                d.symbol
              )
            : null;
          const overviewEntryZone = horizonTargets?.entryZone || null;
          const isOrderFlowVeto = Boolean(overviewOrderFlowVeto?.isVetoed);
          const isLiquidityVeto = !isOrderFlowVeto && String(entryExitPlan?.verdict || '').toUpperCase().includes('LOW LIQUIDITY');
          const isHardVeto = Boolean(isOrderFlowVeto || (modalIsAvoid && !isLiquidityVeto));
          const isVetoed = Boolean(isHardVeto);
          const isOverextended = overviewEntryZone?.isOverextended === true || operatorPremiumPct > 10.0;
          const overviewStopLoss = hasValidLtp ? (entryExitPlan?.levels?.stopLoss || horizonTargets?.stopLoss || null) : null;
          const overviewTarget1 = hasValidLtp ? (entryExitPlan?.levels?.target1 || horizonTargets?.target1 || null) : null;
          const topAccumulators = cumLedger?.topAccumulators || [];
          const cumWindowTag = cumLedger?.sessionsCount ? `${cumLedger.sessionsCount}S` : 'Multi-Session';
          const leadBrokerStr = topAccumulators.length > 0
            ? topAccumulators.slice(0, 2).map(a => {
                const ret = a.buyVol > 0 ? Math.round((a.netQty / a.buyVol) * 100) : 100;
                const retNote = ret < 35 ? `${ret}% kept · partial rotation` : `${ret}% kept`;
                return `Broker #${a.broker} (${(a.netQty / 1000).toFixed(0)}k • ${retNote})`;
              }).join(', ')
            : 'Multi-Session Accumulators';

          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, width: '100%', minWidth: 0, boxSizing: 'border-box' }}>
              <StockTradersZoneStrip
                symbol={d?.symbol}
                onJumpService={(serviceId, opts) => {
                  const sym = String(opts?.symbol || d?.symbol || '').toUpperCase();
                  const brokerId = opts?.brokerId != null && String(opts.brokerId).trim() !== ''
                    ? String(opts.brokerId).trim()
                    : '';
                  const fromOtherTab = globalActiveTab !== 'services';
                  const targetSym = sym || d?.symbol;
                  const restoreSnapshot = {
                    symbol: targetSym,
                    name: d?.name || targetSym,
                    ltp: d?.ltp,
                    pChange: d?.pChange,
                    sector: d?.sector,
                    initialTab: activeTab,
                  };
                  try {
                    localStorage.setItem('open_service_id', serviceId);
                    if (sym) localStorage.setItem('selected_entry_exit_symbol', sym);
                    if (brokerId) localStorage.setItem('open_service_broker_id', brokerId);
                    else localStorage.removeItem('open_service_broker_id');
                  } catch (_) {}
                  onClose?.();
                  if (fromOtherTab) {
                    if (typeof setGlobalActiveTab === 'function') {
                      setGlobalActiveTab('services', { restoreStock: restoreSnapshot, directServiceJump: true });
                    } else if (typeof window !== 'undefined' && typeof window.__setActiveTab === 'function') {
                      window.__setActiveTab('services', { restoreStock: restoreSnapshot, directServiceJump: true });
                    }
                  }
                  setTimeout(() => {
                    window.dispatchEvent(new CustomEvent('open_service', {
                      detail: {
                        serviceId,
                        symbol: sym,
                        fromOtherTab,
                        directJump: fromOtherTab,
                        restoreStock: restoreSnapshot,
                        ...(brokerId ? { brokerId } : {})
                      }
                    }));
                  }, 120);
                }}
              />
              {/* ── 0. Unified 5-Gate Buy Readiness Card (1-Tap Jump to Core Tabs) ── */}
              {(() => {
                const lockSource = { ...(d || {}), ...(liveDetail || {}), ...(rawFundamentalsForHub || {}) };
                const lockCheck = isLockInSupplyCliffTrap(lockSource);
                const resolvedLockDays =
                  lockCheck?.daysRemaining ??
                  liveDetail?.daysToLockInExpiry ??
                  liveDetail?.promoterLockIn?.daysRemaining ??
                  d?.daysToLockInExpiry ??
                  null;
                const checklist = evaluateFiveGateBuyChecklist({
                  stock: d,
                  fundamentals: rawFundamentalsForHub || liveDetail || d,
                  brokerAnalysis: realBrokerAnalysis || d?.realBrokerAnalysis || null,
                  cumLedger,
                  orderFlowVeto: overviewOrderFlowVeto,
                  entryExitPlan,
                  horizonTargets,
                  marketDepth,
                  isMarketOpenNow: isMarketOpen(),
                  lockInDaysRemaining: (resolvedLockDays != null && Number(resolvedLockDays) > 0) ? Number(resolvedLockDays) : null,
                  isOverextended,
                });
                const toneMap = {
                  emerald: { bg: 'rgba(16,185,129,0.10)', border: 'rgba(16,185,129,0.40)', text: '#34d399' },
                  rose: { bg: 'rgba(244,63,94,0.12)', border: 'rgba(244,63,94,0.45)', text: '#fb7185' },
                  amber: { bg: 'rgba(245,158,11,0.11)', border: 'rgba(245,158,11,0.42)', text: '#fbbf24' },
                  sky: { bg: 'rgba(56,189,248,0.10)', border: 'rgba(56,189,248,0.38)', text: '#38bdf8' },
                  slate: { bg: 'rgba(148,163,184,0.08)', border: 'rgba(148,163,184,0.28)', text: '#cbd5e1' },
                };
                const topPal = toneMap[checklist.overallTone] || toneMap.slate;
                const gateStyle = (st) => {
                  if (st === 'PASS') return { bg: 'rgba(16,185,129,0.12)', border: 'rgba(16,185,129,0.35)', color: '#34d399', tag: 'PASS' };
                  if (st === 'VETO') return { bg: 'rgba(244,63,94,0.14)', border: 'rgba(244,63,94,0.45)', color: '#fb7185', tag: 'VETO' };
                  if (st === 'CAUTION') return { bg: 'rgba(245,158,11,0.12)', border: 'rgba(245,158,11,0.38)', color: '#fbbf24', tag: 'WARN' };
                  if (st === 'WAIT') return { bg: 'rgba(56,189,248,0.10)', border: 'rgba(56,189,248,0.32)', color: '#38bdf8', tag: 'LIVE' };
                  return { bg: 'rgba(148,163,184,0.08)', border: 'rgba(148,163,184,0.22)', color: '#94a3b8', tag: 'SYNC' };
                };
                return (
                  <div style={{
                    background: '#0e1525',
                    border: `1px solid ${topPal.border}`,
                    borderRadius: 14,
                    padding: '12px 14px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 11, fontWeight: 900, letterSpacing: '0.05em', color: '#94a3b8', textTransform: 'uppercase' }}>
                          5-Gate Buy Readiness
                        </span>
                        <span style={{
                          background: topPal.bg,
                          border: `1px solid ${topPal.border}`,
                          color: topPal.text,
                          borderRadius: 999,
                          padding: '2px 9px',
                          fontSize: 11,
                          fontWeight: 800
                        }}>
                          {checklist.overallLabel}
                        </span>
                      </div>
                      {checklist.sizing1L && checklist.sizing1L.kitta > 0 && (
                        <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: '#cbd5e1', fontWeight: 700 }}>
                          1% Risk Size: <strong style={{ color: '#34d399' }}>1L→{checklist.sizing1L.kitta} kitta</strong>
                          {checklist.sizing5L?.kitta > 0 ? <> · <strong style={{ color: '#38bdf8' }}>5L→{checklist.sizing5L.kitta} kitta</strong></> : null}
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: 6 }}>
                      {checklist.gates.map((g) => {
                        const gs = gateStyle(g.status);
                        return (
                          <button
                            key={g.id}
                            type="button"
                            onClick={() => setActiveTab(g.targetTab)}
                            style={{
                              textAlign: 'left',
                              background: gs.bg,
                              border: `1px solid ${gs.border}`,
                              borderRadius: 10,
                              padding: '7px 9px',
                              cursor: 'pointer',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 2
                            }}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                              <span style={{ fontSize: 10.5, fontWeight: 800, color: '#e2e8f0' }}>{g.label}</span>
                              <span style={{ fontSize: 9.5, fontWeight: 900, color: gs.color, fontFamily: 'var(--font-mono)' }}>{gs.tag}</span>
                            </div>
                            <span style={{ fontSize: 10.5, color: gs.color, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {g.summary}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
              {/* ── 1. Hero Quote & Key Badges Card ── */}
              <div style={{
                background: '#111827',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                borderRadius: 16,
                padding: '16px 18px',
                boxShadow: '0 2px 8px rgba(0,0,0,0.3)'
              }}>
                {/* Symbol, Name & Badges */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 24, fontWeight: 900, color: '#f8fafc', fontFamily: 'var(--font-mono)', letterSpacing: '-0.02em' }}>
                        {d.symbol}
                      </span>
                      <span style={{
                        background: 'rgba(56, 189, 248, 0.12)',
                        border: '1px solid rgba(56, 189, 248, 0.25)',
                        borderRadius: 8,
                        padding: '3px 9px',
                        fontSize: 12,
                        color: '#38bdf8',
                        fontWeight: 600,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 5
                      }}>
                        <Layers style={{ width: 13, height: 13, opacity: 0.9 }} /> {d.sector || 'Sector'}
                      </span>
                      {d.isIlliquid && (
                        <span style={{ fontSize: 12, fontWeight: 800, padding: '3px 9px', borderRadius: 8, background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.3)', color: '#f87171' }}>
                          ⚠️ Low Liquidity
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 13.5, color: '#94a3b8', fontWeight: 500, marginTop: 4 }}>
                      {d.name || d.symbol}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{
                      background: 'rgba(56, 189, 248, 0.12)',
                      border: '1px solid rgba(56, 189, 248, 0.25)',
                      borderRadius: 8,
                      padding: '3px 9px',
                      fontSize: 12,
                      color: '#38bdf8',
                      fontWeight: 700
                    }}>
                      {stockMetrics.capCategory}
                    </span>
                    <span style={{
                      background: 'rgba(16, 185, 129, 0.12)',
                      border: '1px solid rgba(16, 185, 129, 0.25)',
                      borderRadius: 8,
                      padding: '3px 10px',
                      fontSize: 12,
                      color: '#10B981',
                      fontWeight: 700,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4
                    }}>
                      <CheckCircle2 style={{ width: 13, height: 13 }} /> Active
                    </span>
                    <span style={{
                      background: (modalRvol != null && modalRvol >= 1.5) ? 'rgba(16, 185, 129, 0.18)' : 'rgba(255, 255, 255, 0.05)',
                      border: (modalRvol != null && modalRvol >= 1.5) ? '1px solid rgba(16, 185, 129, 0.4)' : '1px solid rgba(255, 255, 255, 0.1)',
                      borderRadius: 8,
                      padding: '3px 10px',
                      fontSize: 12,
                      color: (modalRvol != null && modalRvol >= 1.5) ? '#34d399' : '#cbd5e1',
                      fontWeight: 800,
                      fontFamily: 'var(--font-mono)'
                    }}>
                      ⚡ RVOL {modalRvol != null ? `${Number(modalRvol).toFixed(2)}x` : '—'}
                    </span>
                  </div>
                </div>

                {/* Big Price & Change */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12, marginTop: 14 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 32, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)', letterSpacing: '-0.03em' }}>
                        Rs. {fmt(d.ltp)}
                      </span>
                      {(() => {
                        const changeVal = Number(d.change || 0);
                        const pChangeVal = Number(d.pChange || 0);
                        const isPos = changeVal > 0 || (changeVal === 0 && pChangeVal > 0);
                        const isNeg = changeVal < 0 || (changeVal === 0 && pChangeVal < 0);
                        const isZero = !isPos && !isNeg;

                        const badgeBg = isZero
                          ? 'rgba(148, 163, 184, 0.12)'
                          : isPos
                          ? 'rgba(16, 185, 129, 0.15)'
                          : 'rgba(244, 63, 94, 0.15)';
                        const badgeBorder = isZero
                          ? '1px solid rgba(148, 163, 184, 0.25)'
                          : isPos
                          ? '1px solid rgba(16, 185, 129, 0.35)'
                          : '1px solid rgba(244, 63, 94, 0.35)';
                        const badgeColor = isZero
                          ? '#94a3b8'
                          : isPos
                          ? '#10B981'
                          : '#F43F5E';

                        const text = isZero
                          ? `0.00 (0.00%)`
                          : isPos
                          ? `▲ +${fmt(Math.abs(changeVal))} (+${Math.abs(pChangeVal).toFixed(2)}%)`
                          : `▼ -${fmt(Math.abs(changeVal))} (-${Math.abs(pChangeVal).toFixed(2)}%)`;

                        return (
                          <span style={{
                            background: badgeBg,
                            border: badgeBorder,
                            borderRadius: 8,
                            padding: '4px 10px',
                            fontSize: 13.5,
                            fontWeight: 800,
                            color: badgeColor,
                            fontFamily: 'var(--font-mono)',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4
                          }}>
                            {text}
                          </span>
                        );
                      })()}
                    </div>
                    <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 5, display: 'flex', alignItems: 'center', gap: 6 }}>
                      {(() => {
                        const ms = getDetailedMarketStatus();
                        if (isModalLive) {
                          return (
                            <>
                              <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                color: '#10B981',
                                fontWeight: 800,
                                fontSize: 11,
                                background: 'rgba(16, 185, 129, 0.15)',
                                padding: '1px 6px',
                                borderRadius: 4
                              }}>
                                <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#10B981', boxShadow: '0 0 6px #10B981' }} />
                                LIVE
                              </span>
                              <span>Today, {clockTime || ms.nptTime} NPT</span>
                            </>
                          );
                        }
                        const refDay = modalBadgeSessionDate || ms.lastTradingDay;
                        const lastDateStr = refDay ? new Date(refDay).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'Previous Session';
                        return ms.isOpen
                          ? `Previous Session Fallback • ${lastDateStr}`
                          : `Market Closed • Last Session: ${lastDateStr}`;
                      })()}
                    </div>
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 12, color: '#94a3b8' }}>Previous Close</div>
                    <div style={{ fontSize: 15, fontWeight: 800, color: '#f8fafc', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                      Rs. {fmt(prevClose)}
                    </div>
                  </div>
                </div>

                {/* ── Share Hub Parity: 8-Item Live Intraday Stats Grid ── */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                  gap: '12px 14px',
                  marginTop: 14,
                  paddingTop: 12,
                  borderTop: '1px solid rgba(255,255,255,0.06)'
                }}>
                  <div>
                    <div style={{ fontSize: 11.5, color: '#94a3b8' }}>Turnover</div>
                    <div style={{ fontSize: 13.5, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                      {fmtCr(d.turnover || (d.ltp * (d.volume || 0)))}
                    </div>
                  </div>
                  <div title="Total Exchange Traded Volume (including Standard Continuous Board + Odd-Lot/Pre-Open Trades)">
                    <div style={{ fontSize: 11.5, color: '#94a3b8' }}>Traded QTY.</div>
                    <div style={{ fontSize: 13.5, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                      {Number(d.volume || 0).toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 11.5, color: '#94a3b8' }}>Open</div>
                    <div style={{ fontSize: 13.5, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                      Rs. {fmt(d.open || d.ltp)} <span style={{ fontSize: 11, color: '#94a3b8' }}>({prevClose > 0 && d.open ? `${((d.open - prevClose) / prevClose * 100) >= 0 ? '+' : ''}${((d.open - prevClose) / prevClose * 100).toFixed(1)}%` : '+0%'})</span>
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 11.5, color: '#94a3b8' }}>Trades</div>
                    <div style={{ fontSize: 13.5, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                      {(() => {
                        const tradesCount = d.trades || d.totalTrades || d.totalTransactions || d.transactions ||
                          realFloorsheet?.totalElements || (Array.isArray(realFloorsheet?.rows) ? realFloorsheet.rows.length : 0) || (Array.isArray(realFloorsheet) ? realFloorsheet.length : 0) ||
                          realBrokerAnalysis?.totalTrades || realBrokerAnalysis?.totalTransactions || realBrokerAnalysis?.trades ||
                          (Array.isArray(realBrokerAnalysis?.brokers) ? Math.round(realBrokerAnalysis.brokers.reduce((acc, b) => acc + (b.trades || b.transactions || 0), 0) / 2) : 0);
                        return tradesCount > 0 ? Number(tradesCount).toLocaleString() : '—';
                      })()}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 11.5, color: '#94a3b8' }}>High</div>
                    <div style={{ fontSize: 13.5, fontWeight: 800, color: (d.high || d.ltp) >= prevClose ? '#10b981' : '#f43f5e', fontFamily: 'var(--font-mono)' }}>
                      Rs. {fmt(d.high || d.ltp)} <span style={{ fontSize: 11, color: (d.high || d.ltp) >= prevClose ? '#10b981' : '#f43f5e' }}>({prevClose > 0 && d.high ? `${d.high >= prevClose ? '+' : ''}${((d.high - prevClose) / prevClose * 100).toFixed(1)}%` : '+0.0%'})</span>
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 11.5, color: '#94a3b8' }}>Low</div>
                    <div style={{ fontSize: 13.5, fontWeight: 800, color: (d.low || d.ltp) >= prevClose ? '#10b981' : '#f43f5e', fontFamily: 'var(--font-mono)' }}>
                      Rs. {fmt(d.low || d.ltp)} <span style={{ fontSize: 11, color: (d.low || d.ltp) >= prevClose ? '#10b981' : '#f43f5e' }}>({prevClose > 0 && d.low ? `${d.low >= prevClose ? '+' : ''}${((d.low - prevClose) / prevClose * 100).toFixed(1)}%` : '+0.0%'})</span>
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 11.5, color: '#94a3b8' }}>P. Close</div>
                    <div style={{ fontSize: 13.5, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                      Rs. {fmt(prevClose)}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 11.5, color: '#94a3b8' }}>Last Traded Time</div>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: '#cbd5e1' }}>
                      {(() => {
                        if (marketStatus?.isOpen) {
                          return clockTime ? `Today, ${clockTime}` : 'Live Session';
                        }
                        const settledDate = d.businessDate || d.date || marketStatus?.lastTradingDay;
                        const dateFormatted = settledDate ? new Date(settledDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'Market Closed';
                        return dateFormatted === 'Market Closed' ? 'Market Closed' : `${dateFormatted}, Market Close (15:00 NPT)`;
                      })()}
                    </div>
                  </div>
                </div>
              </div>

              {/* ── 1B. INSTITUTIONAL OPERATOR FLOOR & SAFE ENTRY RADAR ── */}
              <CardLocalErrorBoundary>
                <div style={{
                  background: isVetoed
                    ? 'linear-gradient(135deg, rgba(239, 68, 68, 0.16), rgba(17, 24, 39, 0.95))'
                    : (!hasValidLtp
                        ? 'linear-gradient(135deg, rgba(100, 116, 139, 0.12), rgba(17, 24, 39, 0.95))'
                        : (isOverextended
                            ? 'linear-gradient(135deg, rgba(245, 158, 11, 0.12), rgba(17, 24, 39, 0.95))'
                            : 'linear-gradient(135deg, rgba(16, 185, 129, 0.12), rgba(17, 24, 39, 0.95))')),
                  border: isVetoed
                    ? '1.5px solid rgba(239, 68, 68, 0.65)'
                    : (!hasValidLtp
                        ? '1.5px solid rgba(100, 116, 139, 0.4)'
                        : (isOverextended
                            ? '1.5px solid rgba(245, 158, 11, 0.45)'
                            : '1.5px solid rgba(16, 185, 129, 0.45)')),
                  borderRadius: 16,
                  padding: '16px 18px',
                  boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{
                        background: isOrderFlowVeto || isHardVeto ? '#ef4444' : (isLiquidityVeto ? '#f59e0b' : (!hasValidLtp ? '#475569' : (isOverextended ? '#f59e0b' : '#10b981'))),
                        color: (isOrderFlowVeto || isHardVeto || !hasValidLtp) ? '#ffffff' : '#0f172a',
                        fontWeight: 900,
                        fontSize: 11,
                        padding: '3px 8px',
                        borderRadius: 6,
                        letterSpacing: '0.04em',
                        textTransform: 'uppercase'
                      }}>
                        {isOrderFlowVeto
                          ? '🚨 VETOED BY WHALE DUMP — DO NOT ACCUMULATE'
                          : (isLiquidityVeto
                              ? '⚠️ LIQUIDITY CAUTION — CAP SIZE'
                              : (isHardVeto
                                  ? '🛑 ENTRY VETOED — RISK GATE ACTIVE'
                                  : (!hasValidLtp
                                      ? '⏳ SYNCING MARKET QUOTE'
                                      : (isOverextended ? '⚠️ HIGH TRAP RISK / PULLBACK REQUIRED' : '🟢 SAFE OPERATOR ACCUMULATION ZONE'))))}
                      </span>
                      <span style={{ fontSize: 13, fontWeight: 800, color: '#f8fafc' }}>
                        Institutional Operator Radar
                      </span>
                    </div>
                    <div style={{ fontSize: 11.5, color: '#94a3b8' }}>
                      {topAccumulators.length > 0 ? (
                        <>Cumulative Accumulators ({cumWindowTag}): <strong style={{ color: '#e2e8f0' }}>{leadBrokerStr}</strong></>
                      ) : (
                        <>Accumulators ({cumWindowTag}): <strong style={{ color: '#94a3b8' }}>Awaiting multi-session data</strong></>
                      )}
                    </div>
                  </div>

                  {/* 4-Item Key Metrics Grid */}
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                    gap: 10,
                    background: 'rgba(0, 0, 0, 0.35)',
                    borderRadius: 12,
                    padding: '12px 14px',
                    border: '1px solid rgba(255, 255, 255, 0.05)'
                  }}>
                    {/* Current LTP */}
                    <div>
                      <div style={{ fontSize: 11, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Current LTP</div>
                      <div style={{ fontSize: 16, fontWeight: 900, color: '#f8fafc', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                        {hasValidLtp ? `Rs. ${fmt(validLtp)}` : '—'}
                      </div>
                      <div style={{ fontSize: 10.5, color: Number(d.pChange || 0) >= 0 ? '#10b981' : '#f43f5e', fontWeight: 700 }}>
                        {hasValidLtp ? `${Number(d.pChange || 0) >= 0 ? '+' : ''}${Number(d.pChange || 0).toFixed(2)}%` : 'Awaiting quote'}
                      </div>
                    </div>

                    {/* Operator Floor */}
                    <div>
                      <div style={{ fontSize: 11, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Operator Floor (Cumulative VWAP)</div>
                      <div style={{ fontSize: 16, fontWeight: 900, color: '#38bdf8', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                        {operatorFloor > 0 ? `Rs. ${fmt(operatorFloor)}` : 'Pending'}
                      </div>
                      <div style={{ fontSize: 10.5, color: operatorPremiumPct > 10 ? '#f59e0b' : '#38bdf8', fontWeight: 600 }}>
                        {operatorFloor > 0 && hasValidLtp ? `${operatorPremiumPct >= 0 ? '+' : ''}${operatorPremiumPct.toFixed(1)}% vs cost` : 'Multi-session VWAP'}
                        {netCashBreakeven > 0 && Math.abs(netCashBreakeven - operatorFloor) >= 1 && (
                          <span
                            title="Effective breakeven on remaining shares after offsetting realized swing profits from prior partial sells"
                            style={{ color: '#94a3b8', marginLeft: 4, textDecoration: 'underline dotted' }}
                          >
                            • Net Breakeven: Rs. {fmt(netCashBreakeven)}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Invalidation Stop-Loss */}
                    <div>
                      <div style={{ fontSize: 11, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Invalidation Stop-Loss</div>
                      <div style={{ fontSize: 16, fontWeight: 900, color: '#f87171', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                        {hasValidLtp ? `Rs. ${fmt(overviewStopLoss?.price || (validLtp * 0.95))}` : '—'}
                      </div>
                      <div style={{ fontSize: 10.5, color: '#fca5a5', fontWeight: 600 }}>
                        {hasValidLtp ? `${overviewStopLoss?.pct ? `-${overviewStopLoss.pct}%` : '-5.0%'} (Exit floor breach)` : 'Awaiting quote'}
                      </div>
                    </div>

                    {/* Target 1 */}
                    <div>
                      <div style={{ fontSize: 11, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.03em' }}>Target 1 (Harvest)</div>
                      <div style={{ fontSize: 16, fontWeight: 900, color: '#10b981', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                        {hasValidLtp ? `Rs. ${fmt(overviewTarget1?.price || (validLtp * 1.10))}` : '—'}
                      </div>
                      <div style={{ fontSize: 10.5, color: '#86efac', fontWeight: 600 }}>
                        {hasValidLtp ? `+${overviewTarget1?.pct || 10.0}% • ${String(overviewTarget1?.horizon || '1-2 Weeks').replace(/\s*\(([^)]+)\)/, ' · $1')}` : 'Awaiting quote'}
                      </div>
                    </div>
                  </div>

                  {/* Action Banner */}
                  <div style={{
                    background: isHardVeto ? 'rgba(239, 68, 68, 0.20)' : (isLiquidityVeto ? 'rgba(245, 158, 11, 0.14)' : (!hasValidLtp ? 'rgba(100, 116, 139, 0.14)' : (isOverextended ? 'rgba(245, 158, 11, 0.15)' : 'rgba(16, 185, 129, 0.15)'))),
                    borderLeft: isHardVeto ? '4px solid #ef4444' : (isLiquidityVeto ? '4px solid #f59e0b' : (!hasValidLtp ? '4px solid #64748b' : (isOverextended ? '4px solid #f59e0b' : '4px solid #10b981'))),
                    borderRadius: '4px 8px 8px 4px',
                    padding: '10px 14px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8
                  }}>
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 800, color: isHardVeto ? '#fca5a5' : (isLiquidityVeto ? '#fcd34d' : (!hasValidLtp ? '#cbd5e1' : (isOverextended ? '#fcd34d' : '#6ee7b7'))), textTransform: 'uppercase' }}>
                        Safe Entry Action
                      </div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: '#f8fafc', marginTop: 2 }}>
                        {isOrderFlowVeto
                          ? `Order Flow Veto Law Active: Heavy institutional distribution detected. All accumulation signals are strictly overridden. DO NOT BUY!`
                          : (isLiquidityVeto
                              ? `Liquidity Caution (${String(entryExitPlan?.verdict || 'LOW LIQUIDITY')}): 20D median turnover is below Rs. 60L. Use limit orders & smaller size — not a whale-dump signal.`
                              : (isHardVeto
                                  ? `Avoid Entry: ${entryExitPlan?.verdict || 'Unfavorable quantitative risk-reward or consolidation'}. Await confirmed setup.`
                                  : (!hasValidLtp
                                      ? `Awaiting Live / EOD Quote for ${d.symbol}. Targets and entry zones will populate once market price hydrates.`
                                      : (isOverextended
                                          ? `Pullback Required: Wait for dip between Rs. ${overviewEntryZone?.min || (validLtp * 0.92).toFixed(1)} – Rs. ${overviewEntryZone?.max || (validLtp * 0.96).toFixed(1)}. Do NOT chase at Rs. ${fmt(validLtp)}!`
                                          : `Accumulate between Rs. ${overviewEntryZone?.min || (validLtp * 0.98).toFixed(1)} – Rs. ${overviewEntryZone?.max || (validLtp * 1.01).toFixed(1)} (Entry Window: 1:15–2:30 PM • Protected by Operator Floor)`
                                        )
                                    )
                                )
                            )
                        }
                      </div>
                    </div>
                    <div style={{
                      background: isHardVeto ? '#ef444422' : (isLiquidityVeto ? '#f59e0b22' : (!hasValidLtp ? '#64748b22' : (isOverextended ? '#f59e0b22' : '#10b98122'))),
                      border: isHardVeto ? '1px solid #ef444466' : (isLiquidityVeto ? '1px solid #f59e0b66' : (!hasValidLtp ? '1px solid #64748b66' : (isOverextended ? '1px solid #f59e0b66' : '1px solid #10b98166'))),
                      borderRadius: 8,
                      padding: '5px 10px',
                      fontSize: 12,
                      fontWeight: 800,
                      color: isHardVeto ? '#ef4444' : (isLiquidityVeto ? '#f59e0b' : (!hasValidLtp ? '#cbd5e1' : (isOverextended ? '#f59e0b' : '#10b981')))
                    }}>
                      {overviewOrderFlowVeto?.isVetoed ? '🚨 AVOID ENTRY (VETOED)' : (isLiquidityVeto ? '⚠️ CAP SIZE / LIMIT BID' : (isHardVeto ? '🛑 AVOID ENTRY' : (!hasValidLtp ? '⏳ SYNCING' : (isOverextended ? '⚠️ DO NOT CHASE' : '🟢 SAFE TO ACCUMULATE'))))}
                    </div>
                  </div>
                </div>
              </CardLocalErrorBoundary>

              {/* ── OPERATOR OFFLOAD WARNING BANNER ── */}
              <CardLocalErrorBoundary>
                {overviewOffloadWarning?.isOffloading && (
                  <div style={{
                    background: 'linear-gradient(135deg, rgba(239, 68, 68, 0.25), rgba(185, 28, 28, 0.35))',
                    border: '1.5px solid rgba(239, 68, 68, 0.85)',
                    borderRadius: 16,
                    padding: '14px 18px',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 12,
                    boxShadow: '0 4px 20px rgba(239, 68, 68, 0.3)'
                  }}>
                    <AlertTriangle style={{ width: 24, height: 24, color: '#f87171', flexShrink: 0, marginTop: 1 }} />
                    <div style={{ flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{
                          background: '#ef4444',
                          color: '#ffffff',
                          fontSize: 10.5,
                          fontWeight: 900,
                          padding: '2px 7px',
                          borderRadius: 5,
                          letterSpacing: '0.04em',
                          textTransform: 'uppercase'
                        }}>
                          OPERATOR OFFLOAD ALERT
                        </span>
                        <span style={{ fontSize: 13, fontWeight: 900, color: '#fecaca', letterSpacing: '0.01em' }}>
                          {overviewOffloadWarning.title}
                        </span>
                      </div>
                      <div style={{ fontSize: 12.5, color: '#f1f5f9', marginTop: 5, lineHeight: 1.5 }}>
                        <strong style={{ color: '#fca5a5' }}>{overviewOffloadWarning.reason}</strong>
                      </div>
                      <div style={{ fontSize: 12, color: '#cbd5e1', marginTop: 4 }}>
                        Nepali Guidance: <em>{overviewOffloadWarning.guidanceNepali}</em>
                      </div>
                      <div style={{ display: 'flex', gap: 10, marginTop: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 11.5, background: 'rgba(239, 68, 68, 0.2)', padding: '3px 8px', borderRadius: 6, color: '#fca5a5', fontWeight: 700 }}>
                          Action: {overviewOffloadWarning.suggestedAction === 'IMMEDIATE_PROFIT_HARVEST' ? 'Harvest Profits / Sell Target 1' : 'Tighten Trailing Stop'}
                        </span>
                        {overviewOffloadWarning.suggestedTrailingStop > 0 && (
                          <span style={{ fontSize: 11.5, background: 'rgba(255, 255, 255, 0.1)', padding: '3px 8px', borderRadius: 6, color: '#ffffff', fontWeight: 700 }}>
                            Trailing Stop Floor: Rs. {overviewOffloadWarning.suggestedTrailingStop}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </CardLocalErrorBoundary>

              {/* ── ORDER FLOW VETO ALERT BANNER ── */}
              {overviewOrderFlowVeto?.isVetoed && (
                <div style={{
                  background: 'linear-gradient(135deg, rgba(239, 68, 68, 0.22), rgba(185, 28, 28, 0.32))',
                  border: '1.5px solid rgba(239, 68, 68, 0.75)',
                  borderRadius: 16,
                  padding: '14px 18px',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 12,
                  boxShadow: '0 4px 20px rgba(239, 68, 68, 0.25)'
                }}>
                  <AlertTriangle style={{ width: 24, height: 24, color: '#f87171', flexShrink: 0, marginTop: 1 }} />
                  <div style={{ flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{
                        background: '#ef4444',
                        color: '#ffffff',
                        fontSize: 10.5,
                        fontWeight: 900,
                        padding: '2px 7px',
                        borderRadius: 5,
                        letterSpacing: '0.04em',
                        textTransform: 'uppercase'
                      }}>
                        ORDER FLOW VETO LAW
                      </span>
                      <span style={{ fontSize: 13, fontWeight: 900, color: '#fecaca', letterSpacing: '0.01em' }}>
                        INSTITUTIONAL EXIT LIQUIDITY TRAP
                      </span>
                    </div>
                    <div style={{ fontSize: 12.5, color: '#f1f5f9', marginTop: 5, lineHeight: 1.5 }}>
                      <strong style={{ color: '#fca5a5' }}>{overviewOrderFlowVeto.reason}</strong>. All accumulation and buy indicators have been strictly locked and overridden to prevent retail bull-trap entry.
                    </div>
                  </div>
                </div>
              )}

              {/* ── 2. Interactive Chart (PROMINENT RIGHT UNDER PRICE — GROWW / KITE REFERENCE) ── */}
              <div style={{
                background: '#111827',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                borderRadius: 16,
                padding: '16px 14px 12px',
                boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
                width: '100%',
                minWidth: 0,
                boxSizing: 'border-box'
              }}>
                <ShareHubChart
                  history={history}
                  symbol={d.symbol}
                  isIntraday={chartTimeframe === '1D'}
                  mode={chartMode}
                  stock={d}
                  chartTimeframe={chartTimeframe}
                  onTimeframeChange={handleTimeframeChange}
                  showTimeframeBar={true}
                  showAdvancedChartBtn={true}
                  onOpenTradingView={() => setShowAdvancedModal(true)}
                  entryExitPlan={entryExitPlan}
                  brokerAnalysis={realBrokerAnalysis}
                  floorsheetData={realFloorsheet}
                  height={260}
                />
              </div>

              {/* ── 2B. Beginner Confidence & Rupee Profit Simulator Card ── */}
              <CardLocalErrorBoundary>
                <BeginnerConfidenceCard
                  d={d}
                  entryExitPlan={entryExitPlan}
                  realBrokerAnalysis={realBrokerAnalysis}
                  brokerConcentration={brokerConcentration}
                  brokerDays={brokerDays}
                  onSelectBrokerDays={handleBrokerDaysChange}
                  brokerLoading={brokerAnalysisLoading}
                  realPriceHistory={realPriceHistory}
                />
              </CardLocalErrorBoundary>

              {/* ── 2C. Institutional Floor-Sheet Multi-Day Smart Money Card ── */}
              <CardLocalErrorBoundary>
                <BrokerSmartMoneyCard
                  symbol={d.symbol}
                  currentPrice={d.ltp}
                  initialData={realBrokerAnalysis}
                  selectedDays={brokerDays}
                  floorsheetRows={floorsheet}
                  onTimeframeChange={(tf, days) => handleBrokerDaysChange(tf === 'ALL' || days === 'all' || days === 'ALL' ? 'all' : (typeof days === 'number' ? days : 1))}
                  onFetchSmartMoney={handleFetchSmartMoney}
                />
              </CardLocalErrorBoundary>

              {/* ── 3. Performance & Today's Range (Groww / Kite Range Slider) ── */}
              <div style={{
                background: '#111827',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                borderRadius: 16,
                padding: '16px 18px',
                boxShadow: '0 2px 8px rgba(0,0,0,0.3)'
              }}>
                <div style={{ fontSize: 15, fontWeight: 800, color: '#f8fafc', marginBottom: 14 }}>
                  Performance & Range
                </div>

                {/* Today's Range Bar */}
                <div style={{ marginBottom: 18 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <span style={{ fontSize: 12, color: '#94a3b8' }}>Today's Low</span>
                    <span style={{ fontSize: 12, fontWeight: 700, color: '#cbd5e1' }}>Day Range</span>
                    <span style={{ fontSize: 12, color: '#94a3b8' }}>Today's High</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <span style={{ fontSize: 14, fontWeight: 800, color: '#f8fafc', fontFamily: 'var(--font-mono)' }}>
                      Rs. {fmt(todayLow)}
                    </span>
                    <span style={{ fontSize: 14, fontWeight: 800, color: '#f8fafc', fontFamily: 'var(--font-mono)' }}>
                      Rs. {fmt(todayHigh)}
                    </span>
                  </div>
                  <div style={{ height: 6, background: 'rgba(255,255,255,0.08)', borderRadius: 3, position: 'relative' }}>
                    <div style={{
                      position: 'absolute',
                      left: `${todayRangePct}%`,
                      top: '50%',
                      transform: 'translate(-50%, -50%)',
                      width: 14,
                      height: 14,
                      borderRadius: '50%',
                      background: '#38bdf8',
                      border: '2px solid #0f172a',
                      boxShadow: '0 0 6px rgba(56, 189, 248, 0.6)'
                    }} title={`Current: Rs. ${fmt(d.ltp)}`} />
                  </div>
                </div>

                {/* 52-Week Range Bar */}
                <div style={{ marginBottom: 16 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <span style={{ fontSize: 12, color: '#94a3b8' }}>52W Low</span>
                    <span style={{ fontSize: 12, fontWeight: 700, color: '#cbd5e1' }}>52-Week Range</span>
                    <span style={{ fontSize: 12, color: '#94a3b8' }}>52W High</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <span style={{ fontSize: 14, fontWeight: 800, color: '#f8fafc', fontFamily: 'var(--font-mono)' }}>
                      Rs. {fmt(low52)}
                    </span>
                    <span style={{ fontSize: 14, fontWeight: 800, color: '#f8fafc', fontFamily: 'var(--font-mono)' }}>
                      Rs. {fmt(high52)}
                    </span>
                  </div>
                  <div style={{ height: 6, background: 'rgba(255,255,255,0.08)', borderRadius: 3, position: 'relative' }}>
                    <div style={{
                      position: 'absolute',
                      left: `${w52RangePct}%`,
                      top: '50%',
                      transform: 'translate(-50%, -50%)',
                      width: 14,
                      height: 14,
                      borderRadius: '50%',
                      background: '#10b981',
                      border: '2px solid #0f172a',
                      boxShadow: '0 0 6px rgba(16, 185, 129, 0.6)'
                    }} title={`Current: Rs. ${fmt(d.ltp)}`} />
                  </div>
                </div>

                {/* Historical Returns Chips */}
                <div style={{
                  display: 'flex',
                  gap: 8,
                  overflowX: 'auto',
                  paddingTop: 12,
                  borderTop: '1px solid rgba(255,255,255,0.06)'
                }}>
                  {performanceValues.map((p, idx) => (
                    <div
                      key={idx}
                      style={{
                        background: 'rgba(255,255,255,0.03)',
                        border: '1px solid rgba(255,255,255,0.07)',
                        borderRadius: 10,
                        padding: '8px 14px',
                        minWidth: 84,
                        textAlign: 'center',
                        flexShrink: 0
                      }}
                    >
                      <div style={{ fontSize: 13.5, fontWeight: 900, color: p.val === '—' ? '#94a3b8' : p.bull ? '#10b981' : '#f43f5e', fontFamily: 'var(--font-mono)' }}>
                        {p.val}
                      </div>
                      <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 3 }}>
                        {p.label}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* ── 4. Automated Observation Signals Engine (Share Hub Reference) ── */}
              <StockSignalsCard signals={calculatedSignals} symbol={d.symbol} />

              {/* ── 4B. Technical Rating Speedometer & Candlestick Pattern Engine (Share Hub Reference) ── */}
              <div style={{ marginBottom: 14 }}>
                <StockTechnicalGaugeCard
                  stock={d}
                  history={adjustedPriceHistory && adjustedPriceHistory.length > 0 ? adjustedPriceHistory : (realPriceHistory && realPriceHistory.length > 0 ? realPriceHistory : (history || []))}
                  brokerData={realBrokerAnalysis || d?.realBrokerAnalysis || d?.brokerAnalysis || d?.brokerData || null}
                />
              </div>

              {/* ── 5. General Information & Valuation Suite (Share Hub Parity) ── */}
              <div style={{
                background: '#111827',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                borderRadius: 16,
                padding: '16px 18px',
                marginBottom: 14,
                boxShadow: '0 2px 8px rgba(0,0,0,0.3)'
              }}>
                <div style={{ fontSize: 16, fontWeight: 900, color: '#f8fafc', marginBottom: 14 }}>
                  General Information
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px 24px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>Market Cap</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#f8fafc', fontFamily: 'var(--font-mono)' }}>
                      {Number.isFinite(Number(stockMetrics.marketCap)) && Number(stockMetrics.marketCap) > 0 ? `Rs. ${Number(stockMetrics.marketCap).toLocaleString()}` : '—'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>Float Market Cap</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>
                      {Number.isFinite(Number(stockMetrics.floatMarketCap)) && Number(stockMetrics.floatMarketCap) > 0 ? `Rs. ${Number(stockMetrics.floatMarketCap).toLocaleString()}` : '—'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>Paid Up Cap</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#f8fafc', fontFamily: 'var(--font-mono)' }}>
                      {Number.isFinite(Number(stockMetrics.paidUpCapital)) && Number(stockMetrics.paidUpCapital) > 0 ? `Rs. ${Number(stockMetrics.paidUpCapital).toLocaleString()}` : '—'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>Face Value</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#f8fafc', fontFamily: 'var(--font-mono)' }}>
                      Rs. {stockMetrics.faceValue || 100}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>52W H/L</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#f8fafc', fontFamily: 'var(--font-mono)' }}>
                      Rs. {stockMetrics.high52w} / {stockMetrics.low52w}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>52W H/L (ADJ)</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>
                      Rs. {stockMetrics.high52wAdj} / {stockMetrics.low52wAdj}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>Avg 120D</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#f8fafc', fontFamily: 'var(--font-mono)' }}>
                      Rs. {stockMetrics.avg120d}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>Avg 120D (ADJ)</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>
                      Rs. {stockMetrics.avg120dAdj}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>Avg 180D</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#f8fafc', fontFamily: 'var(--font-mono)' }}>
                      Rs. {stockMetrics.avg180d}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>Avg 180D (ADJ)</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>
                      Rs. {stockMetrics.avg180dAdj}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>All Time High</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#10b981', fontFamily: 'var(--font-mono)' }}>
                      Rs. {stockMetrics.ath} <span style={{ fontSize: 11, color: '#94a3b8' }}>({stockMetrics.athDate})</span>
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>All Time High (ADJ)</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>
                      Rs. {stockMetrics.athAdj}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>PBV (Price to Book)</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>
                      {stockMetrics.pbv > 0 ? `${stockMetrics.pbv}x` : '—'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>P/E Ratio</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>
                      {stockMetrics.pe > 0 ? `${stockMetrics.pe}x` : '—'}
                    </span>
                  </div>
                </div>
              </div>

              {/* ── 5. Technical Momentum Quick-Strip (Clear 5-column Strip, $\ge 12$px Fonts) ── */}
              {(() => {
                const techHist = (adjustedPriceHistory && adjustedPriceHistory.length >= 15)
                  ? adjustedPriceHistory
                  : ((realPriceHistory && realPriceHistory.length >= 15) ? realPriceHistory : (history || []));
                const closes = techHist.length >= 15
                  ? techHist.map(c => Number(c.close || c.ltp || 0)).filter(Boolean)
                  : [];
                
                let rsiVal = entryExitPlan?.technical?.momentum?.rsi14 ?? d?.rsi;
                if (rsiVal == null && closes.length >= 15) rsiVal = calculateRSI(closes, 14);
                const rsi = rsiVal != null ? Number(Number(rsiVal).toFixed(1)) : 50;
                const rsiColor = rsi < 30 ? '#10b981' : rsi > 70 ? '#f43f5e' : '#38bdf8';

                let macdObj = entryExitPlan?.technical?.momentum?.macd ?? d?.macd;
                if ((!macdObj || macdObj.histogram == null) && closes.length >= 35) macdObj = calculateMACD(closes, 12, 26, 9);
                const macdHist = macdObj?.histogram != null ? Number(Number(macdObj.histogram).toFixed(2)) : null;

                const realEma20Arr = closes.length >= 20 ? calculateEMA(closes, 20) : [];
                const realEma20Last = realEma20Arr.length > 0 ? realEma20Arr[realEma20Arr.length - 1] : null;
                const ema20Val = d.ema20 || entryExitPlan?.technical?.trend?.ema?.ema20 || realEma20Last || null;
                const isAboveEma = ema20Val != null && d.ltp >= ema20Val;

                let bbObj = entryExitPlan?.technical?.volatility?.bollinger ?? d?.bollinger;
                if ((!bbObj || bbObj.upper == null) && closes.length >= 20) bbObj = calculateBollingerBands(closes, 20, 2);
                const isSqueeze = bbObj?.isSqueeze ?? false;

                return (
                  <div style={{
                    background: '#111827',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: 16,
                    padding: '16px 18px',
                    boxShadow: '0 2px 8px rgba(0,0,0,0.3)'
                  }}>
                    <div style={{ fontSize: 15, fontWeight: 800, color: '#f8fafc', marginBottom: 12 }}>
                      Technical Momentum & Posture
                    </div>
                    <div style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(100px, 1fr))',
                      gap: 10,
                      textAlign: 'center'
                    }}>
                      <div style={{ background: 'rgba(255, 255, 255, 0.03)', padding: '10px 8px', borderRadius: 10, border: '1px solid rgba(255, 255, 255, 0.06)' }}>
                        <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>RSI (14)</div>
                        <div style={{ fontSize: 15, fontWeight: 800, color: rsiColor, fontFamily: 'var(--font-mono)', marginTop: 4 }}>
                          {rsi}
                        </div>
                        <div style={{ fontSize: 12, color: rsiColor, marginTop: 2, fontWeight: 600 }}>
                          {rsi < 30 ? 'Oversold' : rsi > 70 ? 'Overbought' : 'Neutral'}
                        </div>
                      </div>

                      <div style={{ background: 'rgba(255, 255, 255, 0.03)', padding: '10px 8px', borderRadius: 10, border: '1px solid rgba(255, 255, 255, 0.06)' }}>
                        <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>MACD Hist</div>
                        <div style={{ fontSize: 15, fontWeight: 800, color: (macdHist != null && macdHist >= 0) ? '#10b981' : '#f43f5e', fontFamily: 'var(--font-mono)', marginTop: 4 }}>
                          {macdHist != null ? (macdHist > 0 ? `+${macdHist}` : `${macdHist}`) : '—'}
                        </div>
                        <div style={{ fontSize: 12, color: (macdHist != null && macdHist >= 0) ? '#10b981' : '#f43f5e', marginTop: 2, fontWeight: 600 }}>
                          {macdHist != null ? (macdHist >= 0 ? 'Bullish' : 'Bearish') : 'Neutral'}
                        </div>
                      </div>

                      <div style={{ background: 'rgba(255, 255, 255, 0.03)', padding: '10px 8px', borderRadius: 10, border: '1px solid rgba(255, 255, 255, 0.06)' }}>
                        <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>20-EMA</div>
                        <div style={{ fontSize: 15, fontWeight: 800, color: isAboveEma ? '#10b981' : '#f43f5e', fontFamily: 'var(--font-mono)', marginTop: 4 }}>
                          {ema20Val != null ? `Rs. ${fmt(ema20Val)}` : '—'}
                        </div>
                        <div style={{ fontSize: 12, color: isAboveEma ? '#10b981' : '#f43f5e', marginTop: 2, fontWeight: 600 }}>
                          {isAboveEma ? 'Above Trend' : 'Below Trend'}
                        </div>
                      </div>

                      <div style={{ background: 'rgba(255, 255, 255, 0.03)', padding: '10px 8px', borderRadius: 10, border: '1px solid rgba(255, 255, 255, 0.06)' }}>
                        <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>Bollinger</div>
                        <div style={{ fontSize: 15, fontWeight: 800, color: isSqueeze ? '#fbbf24' : '#a855f7', fontFamily: 'var(--font-mono)', marginTop: 4 }}>
                          {isSqueeze ? '⚡ Squeeze' : 'Normal'}
                        </div>
                        <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 2, fontWeight: 600 }}>
                          {isSqueeze ? 'Coiling Base' : 'Channel'}
                        </div>
                      </div>

                      <div style={{
                        background: (modalRvol != null && modalRvol >= 1.4) ? 'rgba(16, 185, 129, 0.12)' : 'rgba(255, 255, 255, 0.03)',
                        padding: '10px 8px',
                        borderRadius: 10,
                        border: (modalRvol != null && modalRvol >= 1.4) ? '1px solid rgba(16, 185, 129, 0.4)' : '1px solid rgba(255, 255, 255, 0.06)'
                      }}>
                        <div style={{ fontSize: 12, color: (modalRvol != null && modalRvol >= 1.4) ? '#34d399' : '#94a3b8', fontWeight: 600 }}>RVOL (20D)</div>
                        <div style={{
                          fontSize: 15,
                          fontWeight: 800,
                          color: (modalRvol != null && modalRvol >= 1.4) ? '#10b981' : (modalRvol != null && modalRvol >= 1.0) ? '#38bdf8' : '#fbbf24',
                          fontFamily: 'var(--font-mono)',
                          marginTop: 4
                        }}>
                          {modalRvol != null ? `${Number(modalRvol).toFixed(2)}x` : '—'}
                        </div>
                        <div style={{ fontSize: 12, color: (modalRvol != null && modalRvol >= 1.4) ? '#34d399' : (modalRvol != null && modalRvol < 0.8) ? '#fbbf24' : '#94a3b8', marginTop: 2, fontWeight: 600 }}>
                          {(modalRvol != null && modalRvol >= 1.4) ? 'Surge' : (modalRvol != null && modalRvol < 0.8) ? 'Thin / Low' : 'Normal'}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* ── 6. Master Consensus & Quantitative Trade Execution Plan ── */}
              {(() => {
                const eeVerdict = entryExitPlan?.verdict || '';
                const eeIsBuy = (eeVerdict.includes('BUY') || eeVerdict.includes('ACCUMULATE') || eeVerdict.includes('STRONG ENTRY') || eeVerdict.includes('HIGH-CONVICTION')) && !eeVerdict.startsWith('HOLD') && !eeVerdict.startsWith('REDUCE') && !eeVerdict.startsWith('NO TRADE') && !eeVerdict.startsWith('EXIT');
                const eeIsAvoid = eeVerdict.startsWith('NO TRADE') || eeVerdict.startsWith('REDUCE') || eeVerdict.startsWith('EXIT') || (eeVerdict.startsWith('AVOID') && !eeVerdict.startsWith('HOLD')) || (entryExitPlan?.setupScore || 0) < 40;
                const eeIsHold = !eeIsBuy && !eeIsAvoid;
                const rvolNow = modalRvol || 1.0;
                const pChangeNow = Number(d?.pChange || 0);
                const masterOrderFlowVeto = evaluateOrderFlowVeto(realBrokerAnalysis || d?.realBrokerAnalysis, d);
                const brokerDumping = masterOrderFlowVeto.isVetoed || Boolean(realBrokerAnalysis?.adSignal === 'Distribution' && (realBrokerAnalysis?.adRatio || 0) < -0.05);
                const brokerAccum = !masterOrderFlowVeto.isVetoed && Boolean(realBrokerAnalysis?.adSignal === 'Accumulation' && !brokerDumping);
                const isQuietInstitutionalRetest = brokerAccum && rvolNow <= 0.75 && pChangeNow >= -2.0 && pChangeNow <= 3.5;
                let zoneSignal = 'NEUTRAL';
                if (brokerDumping || (pChangeNow >= NEPSE_RULES.CIRCUIT_NEAR_THRESHOLD_PCT && rvolNow < 1.2)) zoneSignal = 'AVOID';
                else if (brokerAccum && rvolNow >= 1.3 && pChangeNow >= 0) zoneSignal = 'BUY';
                else if (rvolNow >= 1.4 && pChangeNow >= 2) zoneSignal = 'BUY';
                else if (isQuietInstitutionalRetest) zoneSignal = 'HOLD';
                else if (pChangeNow <= -3 && !brokerAccum) zoneSignal = 'AVOID';
                else if (brokerAccum || rvolNow >= 1.1) zoneSignal = 'HOLD';
                const consensusBuy = !masterOrderFlowVeto.isVetoed && eeIsBuy && (zoneSignal === 'BUY' || zoneSignal === 'NEUTRAL' || isQuietInstitutionalRetest);
                const consensusAvoid = masterOrderFlowVeto.isVetoed || eeIsAvoid || (eeIsHold && zoneSignal === 'AVOID') || (eeIsBuy && zoneSignal === 'AVOID');
                const conflictDetected = !masterOrderFlowVeto.isVetoed && !isQuietInstitutionalRetest && ((eeIsBuy && zoneSignal === 'AVOID') || (eeIsAvoid && zoneSignal === 'BUY'));
                const setupQuality = masterOrderFlowVeto.isVetoed ? Math.min(entryExitPlan?.setupScore || 0, 30) : (entryExitPlan?.setupScore || 0);
                let label = 'HOLD / OBSERVE'; let sublabel = 'Awaiting alignment of all signals before entry.';
                let bg = 'rgba(245, 158, 11, 0.09)'; let border = 'rgba(245, 158, 11, 0.35)'; let color = '#fbbf24'; let icon = '🔵';
                if (masterOrderFlowVeto.isVetoed) {
                  label = '⚠️ ORDER FLOW VETO — AVOID / EXIT';
                  sublabel = `Institutional Exit Liquidity Trap: ${masterOrderFlowVeto.reason}. Fresh buy positions strictly forbidden.`;
                  bg = 'rgba(244, 63, 94, 0.12)'; border = 'rgba(244, 63, 94, 0.45)'; color = '#f87171'; icon = '🚨';
                } else if (conflictDetected) {
                  label = '⚠️ SIGNALS CONFLICT — DO NOT ENTER';
                  sublabel = `Entry/Exit Analyzer says "${eeVerdict}" BUT broker flow diverges. Await confirmation before initiating.`;
                  bg = 'rgba(244, 63, 94, 0.10)'; border = 'rgba(244, 63, 94, 0.45)'; color = '#f87171'; icon = '⚠️';
                } else if (consensusAvoid || eeIsAvoid) {
                  const eeIsLowLiquidity = String(eeVerdict || '').toUpperCase().includes('LOW LIQUIDITY');
                  if (eeIsLowLiquidity && !brokerDumping) {
                    label = 'NO FRESH ENTRY (LOW LIQUIDITY)';
                    sublabel = '20-day median turnover is below the Rs. 60L liquidity floor. Stand aside on new entries until sustained volume expands — not a whale-dump exit signal.';
                    bg = 'rgba(245, 158, 11, 0.09)'; border = 'rgba(245, 158, 11, 0.35)'; color = '#fbbf24'; icon = '⚠️';
                  } else {
                    label = 'AVOID / EXIT';
                    sublabel = 'Entry/Exit Analyzer and risk gates indicate unfavorable entry conditions. Preserve capital and await a confirmed setup.';
                    bg = 'rgba(244, 63, 94, 0.09)'; border = 'rgba(244, 63, 94, 0.35)'; color = '#f43f5e'; icon = '🔴';
                  }
                } else if (consensusBuy) {
                  label = setupQuality >= 75 ? 'STRONG BUY — ENTER NOW' : 'BUY / ACCUMULATE';
                  sublabel = isQuietInstitutionalRetest
                    ? `Setup Quality ${setupQuality}/100 · Quiet low-volume institutional retest (RVOL ${rvolNow.toFixed(2)}x) aligned with 87.5% WR Sniper pullback.`
                    : `Setup Quality ${setupQuality}/100 · Technical setup and broker accumulation aligned.`;
                  bg = 'rgba(16, 185, 129, 0.09)'; border = 'rgba(16, 185, 129, 0.35)'; color = '#10B981'; icon = '🟢';
                } else if (isQuietInstitutionalRetest) {
                  label = '🎯 QUIET RETEST / SNIPER WATCH';
                  sublabel = `Smart money accumulating on dried volume (RVOL ${rvolNow.toFixed(2)}x ≤ 0.75x). Verify 15D Gross Retention ≥ 50% in Broker Flow tab for Dual-Tier Sniper entry.`;
                  bg = 'rgba(16, 185, 129, 0.08)'; border = 'rgba(16, 185, 129, 0.35)'; color = '#34d399'; icon = '🎯';
                } else if (brokerAccum && eeIsHold) {
                  label = 'ACCUMULATE ON PULLBACK';
                  sublabel = 'Smart money accumulating float. Buy strictly near support dips — avoid chasing.';
                  bg = 'rgba(56, 189, 248, 0.09)'; border = 'rgba(56, 189, 248, 0.35)'; color = '#38bdf8'; icon = '🔵';
                }
                return (
                  <div style={{ background: bg, border: `1px solid ${border}`, borderRadius: 16, padding: '14px 18px', display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                    <span style={{ fontSize: 20, lineHeight: 1.3, flexShrink: 0 }}>{icon}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 900, color, letterSpacing: '-0.01em', marginBottom: 4 }}>MASTER CONSENSUS: {label}</div>
                      <div style={{ fontSize: 12.5, color: '#cbd5e1', lineHeight: 1.5 }}>{sublabel}</div>
                      <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 12, fontWeight: 700, padding: '3px 9px', borderRadius: 8, background: 'rgba(255,255,255,0.06)', color: '#cbd5e1' }}>Setup: {eeVerdict || 'N/A'}</span>
                        <span style={{ fontSize: 12, fontWeight: 700, padding: '3px 9px', borderRadius: 8, background: 'rgba(255,255,255,0.06)', color: brokerAccum ? '#34d399' : brokerDumping ? '#f87171' : '#94a3b8' }}>Flow: {brokerDumping ? 'Distribution' : brokerAccum ? 'Accumulation' : 'Neutral'}</span>
                        <span style={{ fontSize: 12, fontWeight: 700, padding: '3px 9px', borderRadius: 8, background: 'rgba(255,255,255,0.06)', color: '#94a3b8' }}>RVOL: {rvolNow.toFixed(2)}x</span>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Actionable Entry/Exit Card with Risk Management Matrix */}
              <StockEntryExitCard
                entryExitPlan={entryExitPlan}
                d={d}
                isPrimePick={isPrimePick}
                onOpenAnalyzer={handleOpenInEntryExitAnalyzer}
                onOpenAgent={handleOpenInNepseAgent}
                onOpenAlert={() => setShowAlertModal(true)}
                currentRvol={modalRvol}
                loading={realHistoryLoading}
              />

              {corporateAlert && (
                <div style={{
                  background: corporateAlert.type === 'ZERO_DIVIDEND_RISK' ? 'rgba(239, 68, 68, 0.12)' : 'rgba(16, 185, 129, 0.12)',
                  border: `1.5px solid ${corporateAlert.type === 'ZERO_DIVIDEND_RISK' ? 'rgba(239, 68, 68, 0.45)' : 'rgba(16, 185, 129, 0.45)'}`,
                  borderRadius: 14,
                  padding: '12px 14px',
                  marginBottom: 12
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      <AlertTriangle style={{ width: 16, height: 16, color: corporateAlert.type === 'ZERO_DIVIDEND_RISK' ? '#ef4444' : '#10b981' }} />
                      <span style={{ fontSize: 12, fontWeight: 900, color: corporateAlert.type === 'ZERO_DIVIDEND_RISK' ? '#ef4444' : '#10b981', letterSpacing: '0.04em' }}>
                        {corporateAlert.type === 'ZERO_DIVIDEND_RISK' ? '⚠️ ZERO DIVIDEND RISK (लाभांश नदिने निर्णय)' : `🎁 DIVIDEND PROPOSED (${corporateAlert.percentage ? `${corporateAlert.percentage}%` : 'DECLARED'})`}
                      </span>
                    </div>
                    <span style={{ fontSize: 10.5, fontWeight: 700, padding: '2px 7px', borderRadius: 6, background: 'rgba(255,255,255,0.08)', color: '#94a3b8' }}>
                      Breaking Disclosure
                    </span>
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: '#f8fafc', marginBottom: 4 }}>
                    {corporateAlert.title}
                  </div>
                  {corporateAlert.warning && (
                    <div style={{ fontSize: 12, color: '#cbd5e1', lineHeight: 1.5, marginTop: 4 }}>
                      {corporateAlert.warning}
                    </div>
                  )}
                  {corporateAlert.url && (
                    <div style={{ marginTop: 6 }}>
                      <a
                        href={corporateAlert.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ fontSize: 11.5, color: '#38bdf8', textDecoration: 'none', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                      >
                        Read official disclosure on {corporateAlert.source || 'news portal'} ↗
                      </a>
                    </div>
                  )}
                </div>
              )}

              {bookClosureAlert && <BookClosureAlert alert={bookClosureAlert} />}

              {/* Algorithmic Signal Track Record for this stock */}
              <SignalTrackRecord symbol={d.symbol} livePrice={d.ltp || d.close} allStocks={allStocks || []} />

              {/* ── Drabyashree Pro Analytics Suite: Aggressive Holding, Dominance & Parallel Channel ── */}
              <StockYanAnalyticsCard
                stock={d}
                history={adjustedPriceHistory && adjustedPriceHistory.length > 0 ? adjustedPriceHistory : (realPriceHistory && realPriceHistory.length > 0 ? realPriceHistory : (history || []))}
                brokerData={realBrokerAnalysis}
                floorsheet={realFloorsheet}
              />

              {/* ── 7. Broker Accumulation & Distribution Footprint Ledger ── */}
              <div style={{
                background: '#111827',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                borderRadius: 16,
                padding: '16px 18px',
                boxShadow: '0 2px 8px rgba(0,0,0,0.3)'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 800, color: '#f8fafc', flexWrap: 'wrap' }}>
                    <Layers style={{ width: 17, height: 17, color: '#6366f1' }} />
                    Broker Footprint Ledger
                    {overviewBrokerTapeMode === '1D_LIVE' && (() => {
                      const liveDateStr = latestTradingSession(new Date(), false);
                      const fsDate = String(pure1DBa?.businessDate || pure1DBa?.date || '').slice(0, 10);
                      const isMaskedLive = Boolean(
                        pure1DBa?.isBrokerMaskedIntraday ||
                        (String(pure1DBa?.source || '').startsWith('live_intraday') && !(pure1DBa?.brokers?.length > 0))
                      );
                      if (isMaskedLive) {
                        return (
                          <span style={{
                            fontSize: 9.5,
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: 6,
                            background: 'rgba(56, 189, 248, 0.14)',
                            color: '#7dd3fc',
                            border: '1px solid rgba(56, 189, 248, 0.35)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4
                          }}>
                            Live Intraday ({fsDate || liveDateStr}) • Broker IDs disclosed at 3:15 PM NPT
                          </span>
                        );
                      }
                      if (fsDate && fsDate < liveDateStr) {
                        return (
                          <span style={{
                            fontSize: 9.5,
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: 6,
                            background: 'rgba(245, 158, 11, 0.15)',
                            color: '#fcd34d',
                            border: '1px solid rgba(245, 158, 11, 0.35)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4
                          }}>
                            Floorsheet EOD: {fsDate} • Live session syncs at 3:15 PM NPT
                          </span>
                        );
                      }
                      return null;
                    })()}
                    <div style={{ display: 'inline-flex', gap: 3, background: 'rgba(0,0,0,0.4)', padding: 2, borderRadius: 8, border: '1px solid rgba(255,255,255,0.08)' }}>
                      <button
                        type="button"
                        onClick={() => setOverviewBrokerTapeMode('1D_LIVE')}
                        style={{
                          fontSize: 9.5,
                          fontWeight: 800,
                          padding: '2px 7px',
                          borderRadius: 6,
                          background: overviewBrokerTapeMode === '1D_LIVE' ? 'rgba(16, 185, 129, 0.25)' : 'transparent',
                          color: overviewBrokerTapeMode === '1D_LIVE' ? '#34d399' : '#94a3b8',
                          border: overviewBrokerTapeMode === '1D_LIVE' ? '1px solid rgba(16, 185, 129, 0.4)' : 'none',
                          cursor: 'pointer'
                        }}
                      >
                        {(() => {
                          const isOpen = isMarketOpen();
                          const sessionDate = latestTradingSession(new Date(), !isOpen);
                          return isOpen ? `🟢 1D LIVE (${sessionDate})` : `🌙 1D (${sessionDate} • Closed)`;
                        })()}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setOverviewBrokerTapeMode('5D_SWING');
                          if (!broker5DData && !broker5DLoading) {
                            const b5Seq = ++broker5DSeqRef.current;
                            setBroker5DLoading(true);
                            fetchRealBrokerAnalysis(d.symbol, 5, { refresh: false })
                              .then(b5 => { if (broker5DSeqRef.current === b5Seq && b5) setBroker5DData(b5); })
                              .catch(() => {})
                              .finally(() => { if (broker5DSeqRef.current === b5Seq) setBroker5DLoading(false); });
                          }
                        }}
                        style={{
                          fontSize: 9.5,
                          fontWeight: 800,
                          padding: '2px 7px',
                          borderRadius: 6,
                          background: overviewBrokerTapeMode === '5D_SWING' ? 'rgba(56, 189, 248, 0.25)' : 'transparent',
                          color: overviewBrokerTapeMode === '5D_SWING' ? '#38bdf8' : '#94a3b8',
                          border: overviewBrokerTapeMode === '5D_SWING' ? '1px solid rgba(56, 189, 248, 0.4)' : 'none',
                          cursor: 'pointer'
                        }}
                      >
                        🗓️ 5D SWING
                      </button>
                      <button
                        type="button"
                        onClick={() => setOverviewBrokerTapeMode('ALL_TIME')}
                        style={{
                          fontSize: 9.5,
                          fontWeight: 800,
                          padding: '2px 7px',
                          borderRadius: 6,
                          background: overviewBrokerTapeMode === 'ALL_TIME' ? 'rgba(99, 102, 241, 0.25)' : 'transparent',
                          color: overviewBrokerTapeMode === 'ALL_TIME' ? '#a5b4fc' : '#94a3b8',
                          border: overviewBrokerTapeMode === 'ALL_TIME' ? '1px solid rgba(99, 102, 241, 0.4)' : 'none',
                          cursor: 'pointer'
                        }}
                      >
                        {(() => {
                          const sCount = Number(allTimeBrokerAnalysis?.coverage?.sessionCount || allTimeBrokerAnalysis?.tradingDays || allTimeBrokerAnalysis?.availableDates?.length || 0);
                          const latestDt = allTimeBrokerAnalysis?.businessDate || allTimeBrokerAnalysis?.toDate || d?.businessDate || '';
                          const sStart = allTimeBrokerAnalysis?.coverage?.startDate || latestDt || 'Latest';
                          if (sCount === 1) return `NET ACCUMULATION (1S · ${latestDt || sStart})`;
                          return sCount > 1
                            ? `NET ACCUMULATION (${sCount}S since ${sStart})`
                            : `NET ACCUMULATION (Since ${sStart})`;
                        })()}
                      </button>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {(() => {
                      const allBuyTotal = (allTimeBrokerAnalysis?.topAccumulators || allTimeBrokerAnalysis?.allHoldings || []).reduce((s, b) => s + Math.max(0, Number(b.netQty ?? b.holdQty ?? 0)), 0);
                      const allSellTotal = (allTimeBrokerAnalysis?.topDistributors || allTimeBrokerAnalysis?.allDistributors || allTimeBrokerAnalysis?.topSellers || []).reduce((s, b) => s + Math.abs(Number(b.netQty ?? b.sellQty ?? 0)), 0);
                      const allTimeSignal = allTimeBrokerAnalysis?.adSignal || (allBuyTotal > allSellTotal * 1.15 ? 'Smart Money Accumulation' : allSellTotal > allBuyTotal * 1.15 ? 'Operator Offloading' : 'Balanced Cumulative Flow');
                      const isMasked1D = overviewBrokerTapeMode === '1D_LIVE' && Boolean(
                        pure1DBa?.isBrokerMaskedIntraday ||
                        (String(pure1DBa?.source || '').startsWith('live_intraday') && !(pure1DBa?.brokers?.length > 0))
                      );
                      const isAcc = overviewBrokerTapeMode === '1D_LIVE'
                        ? (pure1DBa?.adSignal === 'Accumulation')
                        : overviewBrokerTapeMode === '5D_SWING'
                          ? (broker5DData?.adSignal === 'Accumulation')
                          : (allTimeSignal.includes('Accumulation') || allTimeSignal.includes('Cornering'));
                      const isDist = overviewBrokerTapeMode === '1D_LIVE'
                        ? (pure1DBa?.adSignal === 'Distribution')
                        : overviewBrokerTapeMode === '5D_SWING'
                          ? (broker5DData?.adSignal === 'Distribution')
                          : (allTimeSignal.includes('Distribution') || allTimeSignal.includes('Offloading'));
                      const isOpenNow = isMarketOpen();
                      const label = overviewBrokerTapeMode === '1D_LIVE'
                        ? (isMasked1D ? 'Live Intraday Tape' : (pure1DBa?.adSignal ? `${isOpenNow ? 'Live' : 'EOD'}: ${pure1DBa.adSignal}` : (isOpenNow ? 'Live: Syncing...' : 'EOD: Syncing...')))
                        : overviewBrokerTapeMode === '5D_SWING'
                          ? (broker5DData?.adSignal ? `5D: ${broker5DData.adSignal}` : '5D: Syncing...')
                          : allTimeSignal;
                      return (
                        <span style={{
                          fontSize: 12,
                          fontWeight: 800,
                          padding: '3px 10px',
                          borderRadius: 8,
                          background: isAcc ? 'rgba(16, 185, 129, 0.15)' : isDist ? 'rgba(244, 63, 94, 0.15)' : 'rgba(56, 189, 248, 0.15)',
                          color: isAcc ? '#34d399' : isDist ? '#f87171' : '#38bdf8'
                        }}>
                          {label}
                        </span>
                      );
                    })()}
                    <button
                      type="button"
                      onClick={() => setActiveTab('broker_analysis')}
                      style={{
                        background: 'none',
                        border: 'none',
                        fontSize: 12.5,
                        fontWeight: 700,
                        color: '#60a5fa',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 3
                      }}
                    >
                      Broker Analysis <ArrowRight style={{ width: 13, height: 13 }} />
                    </button>
                  </div>
                </div>

                {/* Shimmer loading progress bar */}
                <LoadingShimmerBar active={Boolean(brokerAnalysisLoading || (overviewBrokerTapeMode === '5D_SWING' && broker5DLoading))} />
                {(brokerAnalysisLoading || (overviewBrokerTapeMode === '5D_SWING' && broker5DLoading)) && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: '#38bdf8', fontWeight: 700, marginBottom: 8, marginTop: 4 }}>
                    <RefreshCw style={{ width: 12, height: 12 }} />
                    <span>Loading broker holding and distribution...</span>
                  </div>
                )}

                {/* 5-Stat Metric Summary Bar (Top Holder, Held Shares, Market VWAP, Avg Buy, Avg Sell) */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8, marginBottom: 12, marginTop: 8 }}>
                  <div style={{ background: 'rgba(56, 189, 248, 0.08)', border: '1px solid rgba(56, 189, 248, 0.25)', borderRadius: 10, padding: '8px 10px' }}>
                    <div style={{ fontSize: 10, fontWeight: 800, color: '#38bdf8', textTransform: 'uppercase' }}>
                      {overviewBrokerTapeMode === '1D_LIVE'
                        ? ((pure1DBa?.isBrokerMaskedIntraday && !(pure1DBa?.brokers?.length > 0)) ? "Live Session Trades" : "Today's Top Buyer")
                        : overviewBrokerTapeMode === '5D_SWING'
                          ? "Top 5D Buyer"
                          : "Top Holding Broker"}
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 900, color: '#ffffff', marginTop: 2 }}>
                      {(() => {
                        if (overviewBrokerTapeMode === '1D_LIVE') {
                          const top1D = pure1DBa?.leadAccumulator || pure1DBa?.topAccumulators?.[0] || pure1DBa?.topNetBuyers?.[0] || pure1DBa?.topBuyers?.[0];
                          if (top1D) {
                            const qty = Number(top1D.netQty ?? top1D.holdQty ?? top1D.buyVolume ?? top1D.netKitta ?? 0);
                            const bId = top1D.brokerId || top1D.broker || top1D.id;
                            return `#${bId} (${qty.toLocaleString()} sh)`;
                          }
                          if (pure1DBa?.isBrokerMaskedIntraday) {
                            const txCount = Number(pure1DBa?.totalTrades || d?.trades || realFloorsheet?.totalElements || 0);
                            return txCount > 0 ? `${txCount.toLocaleString()} tx` : 'Live Tape';
                          }
                          return '—';
                        } else if (overviewBrokerTapeMode === '5D_SWING') {
                          const b5Accs = broker5DData?.topAccumulators || broker5DData?.topNetBuyers || [];
                          const top5D = broker5DData?.leadAccumulator || b5Accs[0];
                          if (top5D) {
                            const qty = Number(top5D.netQty ?? top5D.holdQty ?? ((top5D.buyQty || 0) - (top5D.sellQty || 0)) ?? 0);
                            const bId = top5D.brokerId || top5D.broker || top5D.id;
                            return `#${bId} (+${qty.toLocaleString()} sh)`;
                          }
                          return '—';
                        }
                        const topHolderAllTime = allTimeBrokerAnalysis?.topHoldingBroker || (allTimeBrokerAnalysis?.topHoldings || [])[0];
                        if (topHolderAllTime) {
                          const qty = Number(topHolderAllTime.netQty ?? topHolderAllTime.holdQty ?? topHolderAllTime.totalHeldQty ?? 0);
                          const bId = topHolderAllTime.broker || topHolderAllTime.id || topHolderAllTime.brokerId;
                          return `#${bId} (${qty.toLocaleString()} sh)`;
                        }
                        const topHolder = (brokerConcentration.topNetAccumulators || brokerConcentration.topBuyerBrokers || [])[0];
                        return topHolder ? `#${topHolder.broker} (${Number(topHolder.netQty || topHolder.volume || 0).toLocaleString()} sh)` : '—';
                      })()}
                    </div>
                  </div>

                  <div style={{ background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)', borderRadius: 10, padding: '8px 10px' }}>
                    <div style={{ fontSize: 10, fontWeight: 800, color: '#10b981', textTransform: 'uppercase' }}>
                      {overviewBrokerTapeMode === 'ALL_TIME' ? "Net Accumulation Till Today" : "Total Shares Traded / Held"}
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 900, color: '#10b981', marginTop: 2 }}>
                      {(() => {
                        if (overviewBrokerTapeMode === '1D_LIVE') {
                          const vol1D = Number(pure1DBa?.totalVolume || pure1DBa?.totalBuyVolume || d?.volume || 0);
                          return `${vol1D.toLocaleString()} sh`;
                        } else if (overviewBrokerTapeMode === '5D_SWING') {
                          const vol5D = Number(broker5DData?.totalVolume || 0);
                          return `${vol5D.toLocaleString()} sh`;
                        }
                        const totalAllTime = Number(allTimeBrokerAnalysis?.totalSharesHeldTillNow || 0);
                        if (totalAllTime > 0) return `+${totalAllTime.toLocaleString()} kitta`;
                        const fallbackVal = Number(realBrokerAnalysis?.totalSharesHeldTillNow || realBrokerAnalysis?.summary?.totalHoldQty || 0);
                        return fallbackVal > 0 ? `+${fallbackVal.toLocaleString()} kitta` : '—';
                      })()}
                    </div>
                  </div>

                  <div style={{ background: 'rgba(168, 85, 247, 0.08)', border: '1px solid rgba(168, 85, 247, 0.25)', borderRadius: 10, padding: '8px 10px' }}>
                    <div style={{ fontSize: 10, fontWeight: 800, color: '#c084fc', textTransform: 'uppercase' }}>
                      {overviewBrokerTapeMode === '1D_LIVE' ? "1D Session VWAP" : overviewBrokerTapeMode === '5D_SWING' ? "5D Market VWAP" : "Market VWAP"}
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 900, color: '#ffffff', marginTop: 2, fontFamily: 'var(--font-mono)' }}>
                      {(() => {
                        if (overviewBrokerTapeMode === '1D_LIVE') {
                          const turnover1D = Number(pure1DBa?.totalTurnover || pure1DBa?.totalAmount || 0);
                          const vol1D = Number(pure1DBa?.totalVolume || 0);
                          const v = Number(pure1DBa?.vwap || (turnover1D > 0 && vol1D > 0 ? turnover1D / vol1D : 0) || d?.vwap || d?.ltp || 0);
                          return v > 0 ? `Rs. ${v.toFixed(1)}` : '—';
                        } else if (overviewBrokerTapeMode === '5D_SWING') {
                          const v = Number(broker5DData?.vwap || (broker5DData?.totalAmount && broker5DData?.totalVolume ? broker5DData.totalAmount / broker5DData.totalVolume : 0) || d?.vwap || 0);
                          return v > 0 ? `Rs. ${v.toFixed(1)}` : '—';
                        }
                        return d?.vwap ? `Rs. ${Number(d.vwap).toFixed(1)}` : (d?.ltp ? `Rs. ${fmt(d.ltp)}` : '—');
                      })()}
                    </div>
                  </div>

                  <div style={{ background: 'rgba(59, 130, 246, 0.08)', border: '1px solid rgba(59, 130, 246, 0.25)', borderRadius: 10, padding: '8px 10px' }}>
                    <div style={{ fontSize: 10, fontWeight: 800, color: '#60a5fa', textTransform: 'uppercase' }}>
                      {overviewBrokerTapeMode === '5D_SWING' ? "5D Avg Buying Price (Top-5 VWAP)" : "Avg Buying Price (Top-5 VWAP)"}
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 900, color: '#ffffff', marginTop: 2, fontFamily: 'var(--font-mono)' }}>
                      {(() => {
                        const computeWeightedBrokerPrice = (rows, side) => computeTopBrokerSideVwap(rows, side, 5);
                        if (overviewBrokerTapeMode === '1D_LIVE') {
                          const weightedBuyVwap = computeWeightedBrokerPrice(
                            pure1DBa?.allBrokers || pure1DBa?.brokers || pure1DBa?.topAccumulators || pure1DBa?.topNetAccumulators || pure1DBa?.topBuyers,
                            'buy'
                          );
                          const buyPx = Number(
                            weightedBuyVwap ||
                            pure1DBa?.bigBrokerVWAP ||
                            pure1DBa?.avgAccumulatorBuyPrice ||
                            pure1DBa?.leadAccumulator?.avgBuyRate ||
                            pure1DBa?.leadAccumulator?.avgBuyPrice ||
                            pure1DBa?.topNetBuyers?.[0]?.avgBuyRate ||
                            0
                          );
                          return buyPx > 0 ? `Rs. ${buyPx.toFixed(2)}` : '—';
                        } else if (overviewBrokerTapeMode === '5D_SWING') {
                          const weightedBuyVwap = computeWeightedBrokerPrice(
                            broker5DData?.allBrokers || broker5DData?.brokers || broker5DData?.topAccumulators || broker5DData?.topNetAccumulators || broker5DData?.topBuyers,
                            'buy'
                          );
                          const buyPx = Number(weightedBuyVwap || broker5DData?.bigBrokerVWAP || broker5DData?.avgAccumulatorBuyPrice || broker5DData?.topAccumulators?.[0]?.avgBuyRate || 0);
                          return buyPx > 0 ? `Rs. ${buyPx.toFixed(2)}` : '—';
                        }
                        const avgBuyAllTime = Number(
                          allTimeBrokerAnalysis?.avgBuyingPrice ||
                          allTimeBrokerAnalysis?.avgAccumulatorBuyPrice ||
                          allTimeBrokerAnalysis?.topHoldingBroker?.avgBuyPrice ||
                          computeWeightedBrokerPrice(allTimeBrokerAnalysis?.allBrokers || allTimeBrokerAnalysis?.topAccumulators || allTimeBrokerAnalysis?.allHoldings, 'buy') ||
                          0
                        );
                        if (avgBuyAllTime > 0) return `Rs. ${avgBuyAllTime.toFixed(2)}`;
                        return Number(realBrokerAnalysis?.bigBrokerVWAP || realBrokerAnalysis?.avgAccumulatorBuyPrice || 0) > 0
                          ? `Rs. ${Number(realBrokerAnalysis.bigBrokerVWAP || realBrokerAnalysis.avgAccumulatorBuyPrice).toFixed(2)}`
                          : '—';
                      })()}
                    </div>
                  </div>

                  <div style={{ background: 'rgba(244, 63, 94, 0.08)', border: '1px solid rgba(244, 63, 94, 0.25)', borderRadius: 10, padding: '8px 10px' }}>
                    <div style={{ fontSize: 10, fontWeight: 800, color: '#fb7185', textTransform: 'uppercase' }}>Avg Selling Price (Top-5 VWAP)</div>
                    <div style={{ fontSize: 13, fontWeight: 900, color: '#ffffff', marginTop: 2, fontFamily: 'var(--font-mono)' }}>
                      {(() => {
                        const computeWeightedSellPrice = (rows) => computeTopBrokerSideVwap(rows, 'sell', 5);
                        if (overviewBrokerTapeMode === '1D_LIVE') {
                          const weightedSellVwap = computeWeightedSellPrice(
                            pure1DBa?.allBrokers || pure1DBa?.brokers || pure1DBa?.topDistributors || pure1DBa?.topNetDistributors || pure1DBa?.topSellers
                          );
                          const sellPx = Number(
                            weightedSellVwap ||
                            pure1DBa?.avgDistributorSellPrice ||
                            pure1DBa?.leadDistributor?.avgSellRate ||
                            pure1DBa?.leadDistributor?.avgSellPrice ||
                            pure1DBa?.topNetSellers?.[0]?.avgSellRate ||
                            0
                          );
                          return sellPx > 0 ? `Rs. ${sellPx.toFixed(2)}` : '—';
                        } else if (overviewBrokerTapeMode === '5D_SWING') {
                          const weightedSellVwap = computeWeightedSellPrice(
                            broker5DData?.allBrokers || broker5DData?.brokers || broker5DData?.topDistributors || broker5DData?.topNetDistributors || broker5DData?.topSellers
                          );
                          const sellPx = Number(weightedSellVwap || broker5DData?.avgDistributorSellPrice || broker5DData?.topDistributors?.[0]?.avgSellRate || 0);
                          return sellPx > 0 ? `Rs. ${sellPx.toFixed(2)}` : '—';
                        }
                        const sellPx = Number(
                          allTimeBrokerAnalysis?.avgDistributorSellPrice ||
                          computeWeightedSellPrice(allTimeBrokerAnalysis?.allBrokers || allTimeBrokerAnalysis?.topDistributors || allTimeBrokerAnalysis?.topSellers) ||
                          realBrokerAnalysis?.avgDistributorSellPrice ||
                          0
                        );
                        return sellPx > 0 ? `Rs. ${sellPx.toFixed(2)}` : '—';
                      })()}
                    </div>
                  </div>
                </div>

                {/* Explicit Coverage & Corporate Actions Notice for All-Time / Cumulative Mode */}
                {overviewBrokerTapeMode === 'ALL_TIME' && (
                  <div style={{
                    marginTop: 2,
                    marginBottom: 12,
                    padding: '8px 12px',
                    background: 'rgba(99, 102, 241, 0.08)',
                    border: '1px solid rgba(99, 102, 241, 0.25)',
                    borderRadius: 8,
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 10.5,
                    color: '#94a3b8'
                  }}>
                    <div>
                      <span style={{ color: '#a5b4fc', fontWeight: 800 }}>
                        {allTimeBrokerAnalysis?.coverage?.label || (allTimeBrokerAnalysis?.coverage?.sessionCount ? `Since ${allTimeBrokerAnalysis.coverage.startDate || '2026-08-27'} (${allTimeBrokerAnalysis.coverage.sessionCount} sessions)` : `Since ${allTimeBrokerAnalysis?.coverage?.startDate || '2026-08-27'}`)}
                      </span>
                      <span style={{ marginLeft: 6 }}>
                        • Pre-{allTimeBrokerAnalysis?.coverage?.startDate || '2026-08-27'} baseline unknown • Unadjusted for splits / bonus shares
                      </span>
                    </div>
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: '#64748b' }}>
                      {allTimeBrokerAnalysis?.coverage?.lastUpdated ? `Updated: ${new Date(allTimeBrokerAnalysis.coverage.lastUpdated).toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' })}` : ''}
                    </div>
                  </div>
                )}

                {/* 2-column quick snapshot (or Live Intraday NEPSE masking banner when 1D broker IDs are hidden) */}
                {(() => {
                  const isMasked1DView = overviewBrokerTapeMode === '1D_LIVE' && Boolean(
                    pure1DBa?.isBrokerMaskedIntraday ||
                    (String(pure1DBa?.source || '').startsWith('live_intraday') && !(pure1DBa?.brokers?.length > 0))
                  );
                  if (isMasked1DView) {
                    const liveDateStr = String(pure1DBa?.businessDate || pure1DBa?.toDate || latestTradingSession(new Date(), false)).slice(0, 10);
                    const liveVol = Number(pure1DBa?.totalVolume || d?.volume || 0);
                    const liveTurnover = Number(pure1DBa?.totalTurnover || pure1DBa?.totalAmount || d?.turnover || 0);
                    const liveTrades = Number(pure1DBa?.totalTrades || d?.trades || realFloorsheet?.totalElements || 0);
                    const liveVwapVal = Number(pure1DBa?.vwap || (liveVol > 0 && liveTurnover > 0 ? liveTurnover / liveVol : 0) || d?.ltp || 0);
                    const latestTicks = (Array.isArray(floorsheet) && floorsheet.length > 0)
                      ? floorsheet.slice(0, 5)
                      : (Array.isArray(pure1DBa?.recentContracts) ? pure1DBa.recentContracts.slice(0, 5) : []);
                    return (
                      <div style={{
                        background: 'rgba(56, 189, 248, 0.07)',
                        border: '1px solid rgba(56, 189, 248, 0.25)',
                        borderRadius: 12,
                        padding: '12px 14px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8
                      }}>
                        <div style={{ fontSize: 12.5, fontWeight: 800, color: '#7dd3fc' }}>
                          ⚡ Live Intraday ({liveDateStr}) &bull; {liveVol.toLocaleString()} sh across {liveTrades.toLocaleString()} trades
                          {liveTurnover > 0 ? ` (${formatBrokerAmount(liveTurnover)})` : ''}
                          {liveVwapVal > 0 ? ` • VWAP Rs. ${liveVwapVal.toFixed(1)}` : ''}
                        </div>
                        <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.5 }}>
                          NEPSE masks buyer/seller broker IDs during open market hours (11:00 AM – 3:00 PM NPT) and discloses them after market close (~3:15 PM NPT). Switch to <strong>5D SWING</strong> or <strong>NET ACCUMULATION</strong> above to inspect active broker desks.
                        </div>
                        {latestTicks.length > 0 && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, borderTop: '1px solid rgba(56, 189, 248, 0.18)', paddingTop: 8 }}>
                            <div style={{ fontSize: 10.5, fontWeight: 800, color: '#38bdf8', textTransform: 'uppercase' }}>
                              Latest Live Tick-by-Tick Prints
                            </div>
                            {latestTicks.map((t, i) => {
                              const rPx = Number(t.rate || t.contractRate || 0);
                              const rQty = Number(t.qty || t.quantity || t.contractQuantity || 0);
                              const rAmt = Number(t.amount || t.contractAmount || (rPx * rQty));
                              const rawT = String(t.tradeTime || t.trade_time || t.time || '');
                              const tStr = rawT.includes('T') ? rawT.split('T')[1].slice(0, 8) : (rawT.slice(0, 8) || 'LIVE');
                              return (
                                <div key={t.contractId || t.contractNo || i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, fontFamily: 'var(--font-mono)', color: '#e2e8f0' }}>
                                  <span style={{ color: '#94a3b8' }}>{tStr}</span>
                                  <span style={{ fontWeight: 800, color: '#ffffff' }}>Rs. {rPx.toFixed(1)}</span>
                                  <span style={{ color: '#34d399', fontWeight: 700 }}>{rQty.toLocaleString()} sh</span>
                                  <span style={{ color: '#cbd5e1' }}>{formatBrokerAmount(rAmt)}</span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  }
                  return null;
                })()}
                {!(overviewBrokerTapeMode === '1D_LIVE' && (pure1DBa?.isBrokerMaskedIntraday || (String(pure1DBa?.source || '').startsWith('live_intraday') && !(pure1DBa?.brokers?.length > 0)))) && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
                  {/* Buyers */}
                  <div style={{ background: 'rgba(16, 185, 129, 0.04)', border: '1px solid rgba(16, 185, 129, 0.2)', borderRadius: 12, padding: '12px 14px' }}>
                    <div style={{ fontSize: 12, fontWeight: 800, color: '#34d399', textTransform: 'uppercase', marginBottom: 8, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 }}>
                      <span>Top Accumulators</span>
                      <span>BCR₃: {overviewBrokerTapeMode === '5D_SWING'
                        ? (broker5DData?.bcr3BuyPct ?? '—')
                        : overviewBrokerTapeMode === 'ALL_TIME'
                          ? (allTimeBrokerAnalysis?.bcr3BuyPct ?? brokerConcentration.bcr3BuyPct ?? 0)
                          : (pure1DBa?.bcr3BuyPct ?? brokerConcentration.bcr3BuyPct ?? 0)}%</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {(() => {
                        const accList = overviewBrokerTapeMode === '1D_LIVE'
                          ? (pure1DBa?.topNetBuyers?.length ? pure1DBa.topNetBuyers : (pure1DBa?.topAccumulators?.length ? pure1DBa.topAccumulators : (pure1DBa?.topBuyers?.length ? pure1DBa.topBuyers : (brokerConcentration.topNetAccumulators || []))))
                          : overviewBrokerTapeMode === '5D_SWING'
                            ? (broker5DData?.topAccumulators?.length ? broker5DData.topAccumulators : (broker5DData?.topNetBuyers || []))
                            : (allTimeBrokerAnalysis?.topHoldings?.length ? allTimeBrokerAnalysis.topHoldings : (allTimeBrokerAnalysis?.topAccumulators || []));
                        if (!accList || accList.length === 0) {
                          return <div style={{ color: '#64748b', fontSize: 12, textAlign: 'center', padding: '8px 0' }}>No buyer records</div>;
                        }
                        return accList.slice(0, 3).map((b, idx) => {
                          const qtyVal = b.netQty !== undefined ? b.netQty : (b.holdQty !== undefined ? b.holdQty : b.volume);
                          const bId = b.broker || b.id || b.brokerId;
                          const rawBName = b.brokerName || b.name || getBrokerName(bId);
                          const bName = String(rawBName || '').replace(new RegExp(`\\s*\\(#?${String(bId || '').trim()}\\)\\s*$`, 'i'), '').trim();
                          const avgPx = Number(b.avgBuyRate || b.avgBuyPrice || (b.buyQty > 0 && b.buyAmt > 0 ? b.buyAmt / b.buyQty : 0));
                          // Pair NET kitta with NET rupee value (never gross buyAmt next to net kitta)
                          const isNetQty = b.netQty !== undefined || b.holdQty !== undefined;
                          const amtVal = isNetQty
                            ? Math.abs(Number(b.netAmt != null && b.netAmt !== 0 ? b.netAmt : (Number(qtyVal || 0) * (avgPx || Number(d?.ltp || 0)))))
                            : Math.abs(Number(b.holdAmt || b.buyAmt || b.buyAmount || b.amount || 0));
                          return (
                            <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5 }}>
                              <span style={{ color: '#ffffff', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                                <span style={{ color: '#94a3b8', fontSize: 12 }}>#{bId}</span>
                                <span style={{ maxWidth: 120, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: '#cbd5e1' }} title={bName}>
                                  {bName}
                                </span>
                              </span>
                              <div style={{ textAlign: 'right' }}>
                                <div>
                                  <span style={{ color: '#34d399', fontWeight: 800 }}>+{Number(qtyVal || 0).toLocaleString()}</span>
                                  <span style={{ color: '#94a3b8', fontSize: 11, marginLeft: 4 }}>({formatBrokerAmount(amtVal)})</span>
                                </div>
                                {avgPx > 0 && (
                                  <div style={{ fontSize: 10, color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>
                                    Avg: Rs. {avgPx.toFixed(1)}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        });
                      })()}
                    </div>
                  </div>

                  {/* Sellers */}
                  <div style={{ background: 'rgba(244, 63, 94, 0.04)', border: '1px solid rgba(244, 63, 94, 0.2)', borderRadius: 12, padding: '12px 14px' }}>
                    <div style={{ fontSize: 12, fontWeight: 800, color: '#f87171', textTransform: 'uppercase', marginBottom: 8, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 }}>
                      <span>Top Distributors</span>
                      <span>SCR₃: {overviewBrokerTapeMode === '5D_SWING'
                        ? (broker5DData?.scr3SellPct ?? broker5DData?.bcr3SellPct ?? '—')
                        : overviewBrokerTapeMode === 'ALL_TIME'
                          ? (allTimeBrokerAnalysis?.scr3SellPct ?? allTimeBrokerAnalysis?.bcr3SellPct ?? '—')
                          : (pure1DBa?.scr3SellPct ?? pure1DBa?.bcr3SellPct ?? brokerConcentration.bcr3SellPct ?? 0)}%</span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {(() => {
                        const distList = overviewBrokerTapeMode === '1D_LIVE'
                          ? (pure1DBa?.topNetSellers?.length ? pure1DBa.topNetSellers : (pure1DBa?.topDistributors?.length ? pure1DBa.topDistributors : (pure1DBa?.topSellers?.length ? pure1DBa.topSellers : (brokerConcentration.topNetDistributors || []))))
                          : overviewBrokerTapeMode === '5D_SWING'
                            ? (broker5DData?.topDistributors?.length ? broker5DData.topDistributors : (broker5DData?.topNetSellers || []))
                            : (allTimeBrokerAnalysis?.topDistributors?.length ? allTimeBrokerAnalysis.topDistributors : (allTimeBrokerAnalysis?.allDistributors?.length ? allTimeBrokerAnalysis.allDistributors : (allTimeBrokerAnalysis?.topSellers || [])));
                        if (!distList || distList.length === 0) {
                          return <div style={{ color: '#64748b', fontSize: 12, textAlign: 'center', padding: '8px 0' }}>No seller records</div>;
                        }
                        return distList.slice(0, 3).map((s, idx) => {
                          const qtyVal = Math.abs(s.netQty !== undefined ? s.netQty : s.volume);
                          const sellAmtVal = Math.abs(s.netAmt != null && s.netAmt !== 0 ? s.netAmt : (s.sellAmt || s.sellAmount || s.amount || 0));
                          const sId = s.broker || s.brokerId || s.id;
                          const sName = s.brokerName || s.name || getBrokerName(sId);
                          const avgSellPx = Number(s.avgSellRate || s.avgSellPrice || (sellAmtVal > 0 && qtyVal > 0 ? sellAmtVal / qtyVal : 0));
                          return (
                            <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5 }}>
                              <span style={{ color: '#ffffff', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                                <span style={{ color: '#94a3b8', fontSize: 12 }}>#{sId}</span>
                                <span style={{ maxWidth: 120, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: '#cbd5e1' }} title={sName}>
                                  {sName}
                                </span>
                              </span>
                              <div style={{ textAlign: 'right' }}>
                                <div>
                                  <span style={{ color: '#f87171', fontWeight: 800 }}>-{Number(qtyVal || 0).toLocaleString()}</span>
                                  <span style={{ color: '#94a3b8', fontSize: 11, marginLeft: 4 }}>({formatBrokerAmount(sellAmtVal)})</span>
                                </div>
                                {avgSellPx > 0 && (
                                  <div style={{ fontSize: 10, color: '#fb7185', fontFamily: 'var(--font-mono)' }}>
                                    Avg: Rs. {avgSellPx.toFixed(1)}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        });
                      })()}
                    </div>
                  </div>
                </div>
                )}
              </div>

              {/* ── 8. Fundamentals & Valuation Indicators ── */}
              <FundamentalValuationCard stock={d} allStocks={allStocks} />

              <div style={{
                background: '#111827',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                borderRadius: 16,
                padding: '16px 18px',
                boxShadow: '0 2px 8px rgba(0,0,0,0.3)'
              }}>
                <div style={{ fontSize: 15, fontWeight: 800, color: '#f8fafc', marginBottom: 12 }}>
                  Valuation Metrics
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px 20px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>1Y Total Return (Adj)</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: (performanceValues[5]?.bull ?? false) ? '#10B981' : '#F43F5E', fontFamily: 'var(--font-mono)' }}>
                      {performanceValues[5]?.val || '—'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>Dividend Yield</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                      {d.dividendYield > 0 ? `${Number(d.dividendYield).toFixed(2)}%` : '0.00%'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>
                      Graham Fair Value{' '}
                      <span style={{ fontSize: 10.5, color: '#64748b' }}>
                        {(/bank|finance|microfinance|laghubitta/i.test(String(d.sector || '')) ? '(Industrial 22.5x — conservative for BFIs)' : '(Intrinsic Formula)')}
                      </span>
                    </span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: (graham?.intrinsicValue && graham.intrinsicValue > d.ltp) ? '#10B981' : '#ffffff', fontFamily: 'var(--font-mono)' }}>
                      {graham?.intrinsicValue ? `Rs. ${fmt(graham.intrinsicValue)}` : '—'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 8 }}>
                    <span style={{ fontSize: 12.5, color: '#94a3b8' }}>Face Value</span>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>Rs. {stockMetrics.faceValue || 100}</span>
                  </div>
                </div>
              </div>

              {/* ── 9. Shareholding Pattern ── */}
              {(d.promoterPercentage != null || d.publicPercentage != null || d.listedShares > 0) && (
                <div style={{
                  background: '#111827',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: 16,
                  padding: '16px 18px',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.3)'
                }}>
                  <div style={{ fontSize: 16, fontWeight: 900, color: '#f8fafc', marginBottom: 12 }}>
                    Shareholding Breakdown
                  </div>
                  {stockMetrics.promoterPct != null ? (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, color: '#cbd5e1', marginBottom: 8, fontWeight: 700, flexWrap: 'wrap', gap: 6 }}>
                        <span style={{ color: '#38bdf8' }}>
                          ● Promoter Shares: {Number(stockMetrics.promoterShares).toLocaleString()} ({stockMetrics.promoterPct.toFixed(1)}%)
                        </span>
                        <span style={{ color: '#10B981' }}>
                          ● Public Shares: {Number(stockMetrics.publicShares).toLocaleString()} ({stockMetrics.publicPct.toFixed(1)}%)
                        </span>
                      </div>

                      <div style={{ display: 'flex', height: 24, borderRadius: 8, overflow: 'hidden', fontWeight: 800, fontSize: 12, textAlign: 'center', lineHeight: '24px' }}>
                        {stockMetrics.promoterPct > 0 && (
                          <div style={{ width: `${stockMetrics.promoterPct}%`, background: '#0284c7', color: '#ffffff' }}>
                            {stockMetrics.promoterPct >= 10 ? `${stockMetrics.promoterPct.toFixed(1)}%` : ''}
                          </div>
                        )}
                        {stockMetrics.publicPct > 0 && (
                          <div style={{ width: `${stockMetrics.promoterPct > 0 ? stockMetrics.publicPct : 100}%`, background: '#10B981', color: '#0f172a' }}>
                            {stockMetrics.publicPct >= 10 ? `${stockMetrics.publicPct.toFixed(1)}% Public Float` : ''}
                          </div>
                        )}
                      </div>
                    </>
                  ) : (
                    <div style={{ fontSize: 12.5, color: '#94a3b8', fontStyle: 'italic', padding: '6px 0' }}>
                      Promoter & Public float distribution: Unverified / Not Disclosed in Filings
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: '#94a3b8', marginTop: 12, paddingTop: 10, borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                    <span>Total Listed Shares</span>
                    <span style={{ fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                      {Number(stockMetrics.listedShares).toLocaleString()}
                    </span>
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* ════ TAB 2: TECHNICAL EDGE ⭐ (DRABYASHREE PRO) ════ */}
        {activeTab === 'technicals' && (
          <CardLocalErrorBoundary>
            <TechnicalEdgeTab
              symbol={d.symbol}
              stock={d}
              history={adjustedPriceHistory && adjustedPriceHistory.length > 0 ? adjustedPriceHistory : (realPriceHistory && realPriceHistory.length > 0 ? realPriceHistory : (history || []))}
              brokerData={realBrokerAnalysis || d?.realBrokerAnalysis || d?.brokerAnalysis || d?.brokerData || null}
              onOpenFullscreenChart={() => setShowAdvancedModal(true)}
            />
          </CardLocalErrorBoundary>
        )}

        {/* ════ TAB 4B: BROKER DOMINANCE ⭐ (DRABYASHREE PRO) ════ */}
        {activeTab === 'broker_dominance' && (
          <CardLocalErrorBoundary>
            <BrokerDominanceTab
              symbol={d.symbol}
              brokerData={realBrokerAnalysis}
              stockSummary={d}
            />
          </CardLocalErrorBoundary>
        )}

        {/* ════ TAB 2: MARKET DEPTH (Share Hub Parity & Live Order Flow Intelligence) ════ */}
        {(activeTab === 'market_depth' || activeTab === 'depth_broker') && (() => {
          // --- Unified Intraday & Live Order Flow Analytics ---
          // Uses pure1DBa declared in modal scope
          const liveBc = brokerConcentration;

          // Top Accumulators (Net Buyers) for Live / 1D session
          const liveAccums = (
            (Array.isArray(pure1DBa?.topAccumulators) && pure1DBa.topAccumulators.length > 0) ? pure1DBa.topAccumulators :
            (Array.isArray(pure1DBa?.topNetBuyers) && pure1DBa.topNetBuyers.length > 0) ? pure1DBa.topNetBuyers :
            (Array.isArray(liveBc?.topNetAccumulators) && liveBc.topNetAccumulators.length > 0) ? liveBc.topNetAccumulators :
            (Array.isArray(pure1DBa?.topNetAccumulators) && pure1DBa.topNetAccumulators.length > 0) ? pure1DBa.topNetAccumulators :
            (Array.isArray(pure1DBa?.brokers) && pure1DBa.brokers.length > 0) ? pure1DBa.brokers.filter(b => (b.netQty !== undefined ? b.netQty : (b.buyQty - b.sellQty)) > 0).sort((a, b) => (b.netQty || (b.buyQty - b.sellQty)) - (a.netQty || (a.buyQty - a.sellQty))) :
            (Array.isArray(liveBc?.topBuyerBrokers) && liveBc.topBuyerBrokers.length > 0) ? liveBc.topBuyerBrokers :
            (Array.isArray(pure1DBa?.topBuyers) && pure1DBa.topBuyers.length > 0) ? pure1DBa.topBuyers : []
          );

          // Top Distributors (Net Sellers) for Live / 1D session
          const liveDists = (
            (Array.isArray(pure1DBa?.topDistributors) && pure1DBa.topDistributors.length > 0) ? pure1DBa.topDistributors :
            (Array.isArray(pure1DBa?.topNetSellers) && pure1DBa.topNetSellers.length > 0) ? pure1DBa.topNetSellers :
            (Array.isArray(liveBc?.topNetDistributors) && liveBc.topNetDistributors.length > 0) ? liveBc.topNetDistributors :
            (Array.isArray(pure1DBa?.topNetDistributors) && pure1DBa.topNetDistributors.length > 0) ? pure1DBa.topNetDistributors :
            (Array.isArray(pure1DBa?.brokers) && pure1DBa.brokers.length > 0) ? pure1DBa.brokers.filter(b => getSignedNetQty(b) < 0).sort((a, b) => getSignedNetQty(a) - getSignedNetQty(b)) :
            (Array.isArray(liveBc?.topSellerBrokers) && liveBc.topSellerBrokers.length > 0) ? liveBc.topSellerBrokers :
            (Array.isArray(pure1DBa?.topSellers) && pure1DBa.topSellers.length > 0) ? pure1DBa.topSellers : []
          );

          // Cross-session check & matching broker session volume
          const pure1DDate = String(pure1DBa?.businessDate || pure1DBa?.date || '').slice(0, 10);
          const liveDate = String(todaySessionDate || d?.businessDate || d?.date || '').slice(0, 10);
          const isCrossSessionPure1D = Boolean(pure1DDate && liveDate && pure1DDate !== liveDate);
          const isMasked1DBroker = Boolean(
            !isCrossSessionPure1D &&
            (pure1DBa?.isBrokerMaskedIntraday ||
              (String(pure1DBa?.source || '').startsWith('live_intraday') && liveAccums.length === 0 && liveDists.length === 0))
          );
          // Separate book synthetic VAP fallback from authentic settled floorsheet broker flow (BUG-MD3)
          const isSyntheticOrderFlow = Boolean(pure1DBa?.isSyntheticVap || d?.isSyntheticVap || (marketDepth?.isSynthetic && liveAccums.length === 0 && liveDists.length === 0));
          const isMarketLiveOpen = isMarketOpen() && !marketDepth?.isOffMarket;
          const stripDuplicateBrokerTag = (id, name) => {
            const raw = String(name || getBrokerName(id) || '').trim();
            if (!id) return raw;
            const esc = String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            return raw.replace(new RegExp(`\\s*\\(#?${esc}\\)\\s*$`, 'i'), '').replace(new RegExp(`^#?${esc}\\s+`, 'i'), '').trim() || `Broker #${id}`;
          };

          // Total session volume: compute strictly against matching broker dataset's totalVolume when available
          const matchingBrokerVol = Number(pure1DBa?.totalVolume || 0);
          const sessionTradedVol = matchingBrokerVol > 0 ? matchingBrokerVol : Number(
            d?.volume ||
            liveBc?.totalBuyVolume ||
            floorsheet.reduce((s, r) => s + (r.qty || 0), 0) ||
            0
          );

          // Symmetric Top-5 Net Flow Balance (BUG-MD5: immune to local 5-broker vs backend 10-broker refresh drift)
          const liveNetBuyShares = liveAccums.slice(0, 5).reduce((s, b) => s + Math.max(0, Number(b.netQty !== undefined ? b.netQty : ((b.buyQty || b.volume || 0) - (b.sellQty || 0)))), 0);
          const liveNetSellShares = liveDists.slice(0, 5).reduce((s, b) => s + Math.abs(Math.min(0, Number(b.netQty !== undefined ? b.netQty : ((b.buyQty || 0) - (b.sellQty || b.volume || 0))))), 0);
          const liveTotFlow = liveNetBuyShares + liveNetSellShares;
          const liveBuyPct = liveTotFlow > 0 ? Math.round((liveNetBuyShares / liveTotFlow) * 100) : (pure1DBa?.smartMoneyNetFlowPct != null ? Math.max(10, Math.min(90, Math.round(50 + (pure1DBa.smartMoneyNetFlowPct / 2)))) : null);
          const liveSellPct = liveBuyPct != null ? (100 - liveBuyPct) : null;

          // Institutional Whale VWAP: SUM(buyAmt) / SUM(buyQty) across top 5 net accumulating institutional brokers
          const liveWhaleVwap = (() => {
            const topB = liveAccums.slice(0, 5);
            let totAmt = 0;
            let totQty = 0;
            topB.forEach(b => {
              const grossBuyQty = Number(b.buyQty || b.volume || b.netQty || 0);
              const rate = Number(b.avgBuyRate || 0);
              const grossBuyAmt = Number(b.buyAmt || (rate > 0 ? (grossBuyQty * rate) : 0));
              if (grossBuyQty > 0 && grossBuyAmt > 0) {
                totQty += grossBuyQty;
                totAmt += grossBuyAmt;
              }
            });
            if (totQty > 0) return +(totAmt / totQty).toFixed(2);
            return Number(d?.vwap || d?.ltp || 0);
          })();

          const currentLtp = Number(d?.ltp || 0);
          const diffFromVwap = (liveWhaleVwap > 0 && currentLtp > 0) ? +(((currentLtp - liveWhaleVwap) / liveWhaleVwap) * 100).toFixed(1) : 0;
          const liveBcr3Buy = Number(pure1DBa?.bcr3BuyPct ?? liveBc?.bcr3BuyPct ?? 0);
          const liveBcr3Sell = Number(pure1DBa?.scr3SellPct ?? pure1DBa?.bcr3SellPct ?? liveBc?.scr3SellPct ?? liveBc?.bcr3SellPct ?? 0);

          // Order Flow Veto & Whale Dumping Radar
          const orderFlowVeto = evaluateOrderFlowVeto(pure1DBa || {
            totalVolume: sessionTradedVol,
            bcr3BuyPct: liveBcr3Buy,
            bcr3SellPct: liveBcr3Sell,
            scr3SellPct: liveBcr3Sell,
            topSellers: liveDists
          }, d);

          const topAccum = liveAccums[0] || null;
          const topAccumNetShares = topAccum ? Math.max(0, Number(topAccum.netQty !== undefined ? topAccum.netQty : ((topAccum.buyQty || topAccum.volume || 0) - (topAccum.sellQty || 0)))) : 0;
          const topDist = liveDists[0] || null;
          const topDistNetShares = topDist ? Math.abs(Number(topDist.netQty !== undefined ? topDist.netQty : ((topDist.sellQty || topDist.volume || 0) - (topDist.buyQty || 0)))) : 0;
          // Clamp displayed share to [0, 100%]
          const topDistShareOfVol = sessionTradedVol > 0 ? Math.min(100, Math.max(0, +((topDistNetShares / sessionTradedVol) * 100).toFixed(1))) : 0;
          const isSellerAbsorbedByWhale = Boolean(
            !orderFlowVeto.isVetoed &&
            topAccumNetShares > 0 &&
            topAccumNetShares >= topDistNetShares * 1.1 &&
            (liveBuyPct == null || liveBuyPct >= 52)
          );

          // Never fire real-time "Active Dumping Right Now" vetoes when cross-session, synthetic, or absorbed by a larger institutional buyer
          const isRealTimeEligible = !isCrossSessionPure1D && !isSyntheticOrderFlow;
          const isWhaleDump = isRealTimeEligible && !isSellerAbsorbedByWhale && (
            orderFlowVeto.isVetoed ||
            (topDistShareOfVol >= 15.0 && topDistNetShares > topAccumNetShares) ||
            (liveBcr3Sell >= 45 && liveBcr3Sell > liveBcr3Buy + 10)
          );
          const isWhaleAbsorption = isRealTimeEligible && !isWhaleDump && isSellerAbsorbedByWhale && topDistShareOfVol >= 15.0;
          const isLiveDist = isRealTimeEligible && !isWhaleDump && !isWhaleAbsorption && ((liveSellPct != null && liveSellPct >= 55) || (pure1DBa?.adSignal === 'Distribution') || (liveBcr3Sell > liveBcr3Buy + 5));
          const isLiveAccum = isRealTimeEligible && !isWhaleDump && !isLiveDist && (isWhaleAbsorption || (liveBuyPct != null && liveBuyPct >= 55) || (pure1DBa?.adSignal === 'Accumulation') || (liveBcr3Buy > liveBcr3Sell + 5));

          // Order Book (Level 2) Metrics
          const bookBuyQty = Number(marketDepth?.totalBuyQty || 0);
          const bookSellQty = Number(marketDepth?.totalSellQty || 0);
          const bookTot = bookBuyQty + bookSellQty;
          const bookBuyPct = bookTot > 0 ? Math.round((bookBuyQty / bookTot) * 100) : null;
          const bookSellPct = bookBuyPct != null ? (100 - bookBuyPct) : null;
          const bookDepthSummary = bookBuyPct != null ? `${bookBuyPct}% bids vs ${bookSellPct}% asks` : 'order book depth unavailable';

          // Actionable Investment Verdict
          let investVerdict = {
            badge: liveBuyPct == null && bookBuyPct == null ? '⚪ Order Flow Unavailable' : '⚪ Neutral Chop Flow',
            badgeBg: 'rgba(148, 163, 184, 0.15)',
            badgeColor: '#94a3b8',
            badgeBorder: 'rgba(148, 163, 184, 0.3)',
            cardBg: 'linear-gradient(135deg, rgba(30, 41, 59, 0.7), rgba(15, 23, 42, 0.8))',
            cardBorder: 'rgba(148, 163, 184, 0.25)',
            verdictTitle: liveBuyPct == null ? 'AWAITING EXECUTED ORDER FLOW DATA' : 'WAIT / NEUTRAL — AWAIT INSTITUTIONAL CONFLUENCE',
            verdictColor: '#cbd5e1',
            glow: '0 4px 18px rgba(0, 0, 0, 0.3)',
            reason: liveBuyPct != null
              ? `Order flow is evenly balanced (${liveBuyPct}% Bought vs ${liveSellPct}% Sold) with no single institutional broker taking directional control. Pending book depth: ${bookDepthSummary}.`
              : `No active institutional dominance detected for this session yet. Pending book depth: ${bookDepthSummary}.`,
            tacticalTip: `Wait for price to establish decisive volume breakout above Whale VWAP (Rs. ${liveWhaleVwap.toFixed(1)}) before allocating new capital.`
          };

          if (isSyntheticOrderFlow) {
            investVerdict = {
              badge: '🔷 Synthetic VAP Depth',
              badgeBg: 'rgba(56, 189, 248, 0.15)',
              badgeColor: '#38bdf8',
              badgeBorder: 'rgba(56, 189, 248, 0.35)',
              cardBg: 'linear-gradient(135deg, rgba(30, 41, 59, 0.7), rgba(15, 23, 42, 0.8))',
              cardBorder: 'rgba(56, 189, 248, 0.25)',
              verdictTitle: 'SYNTHETIC DEPTH — VERIFYING LIVE TAPE',
              verdictColor: '#bae6fd',
              glow: '0 4px 18px rgba(0, 0, 0, 0.3)',
              reason: `Volume at Price depth is calibrated synthetically until exchange live trade tape stream connects. Pending book depth: ${bookDepthSummary}.`,
              tacticalTip: `Monitor live exchange ticks for authentic volume confirmation.`
            };
          } else if (isCrossSessionPure1D) {
            const liveBookClause = (!marketDepth?.isOffMarket && !marketDepth?.isSynthetic && bookTot > 0)
              ? ` Live Level-2 Book (${liveDate}): ${bookDepthSummary}.`
              : '';
            investVerdict = {
              badge: `📊 Prev Session (${pure1DDate})`,
              badgeBg: 'rgba(148, 163, 184, 0.15)',
              badgeColor: '#94a3b8',
              badgeBorder: 'rgba(148, 163, 184, 0.3)',
              cardBg: 'linear-gradient(135deg, rgba(30, 41, 59, 0.7), rgba(15, 23, 42, 0.8))',
              cardBorder: 'rgba(148, 163, 184, 0.25)',
              verdictTitle: `PREVIOUS SESSION TELEMETRY (${pure1DDate})`,
              verdictColor: '#cbd5e1',
              glow: '0 4px 18px rgba(0, 0, 0, 0.3)',
              reason: `Displaying verified broker telemetry from previous trading session (${pure1DDate}). Live intraday tape (${liveDate}) has not yet completed full broker contract settlement.${liveBookClause}`,
              tacticalTip: `Assess live Level-2 order book demand alongside multi-day trend structure while awaiting post-close broker settlement confirmation.`
            };
          } else if (isMasked1DBroker) {
            const bookBiasLabel = bookBuyPct == null ? 'Live Intraday Tape' : (bookBuyPct >= 58 ? 'Demand-Heavy Order Book' : bookBuyPct <= 42 ? 'Supply-Heavy Order Book' : 'Balanced Live Order Book');
            investVerdict = {
              badge: `⚡ Live Intraday Order Book (${pure1DDate || liveDate})`,
              badgeBg: 'rgba(56, 189, 248, 0.16)',
              badgeColor: '#7dd3fc',
              badgeBorder: 'rgba(56, 189, 248, 0.4)',
              cardBg: 'linear-gradient(135deg, rgba(12, 74, 110, 0.42), rgba(15, 23, 42, 0.92))',
              cardBorder: 'rgba(56, 189, 248, 0.35)',
              verdictTitle: `${bookBiasLabel.toUpperCase()} — LIVE TAPE (${sessionTradedVol.toLocaleString()} SH)`,
              verdictColor: '#bae6fd',
              glow: '0 4px 20px rgba(56, 189, 248, 0.2)',
              reason: `Live NEPSE Level-2 status (${bookDepthSummary}) across ${sessionTradedVol.toLocaleString()} traded shares (VWAP Rs. ${liveWhaleVwap.toFixed(1)}). Individual buyer/seller broker IDs are masked by NEPSE during live trading hours (11:00 AM – 3:00 PM NPT).`,
              tacticalTip: `Monitor real-time Level-2 bid/ask queue pressure and VWAP (Rs. ${liveWhaleVwap.toFixed(1)}), or check 5D / 1M Accumulation History below for disclosed broker desks.`
            };
          } else if (isWhaleDump) {
            const brokerId = topDist?.broker || topDist?.brokerId || topDist?.id || '?';
            const brokerName = topDist?.brokerName || topDist?.name || getBrokerName(brokerId);
            const dumpPct = topDistShareOfVol > 0 ? topDistShareOfVol : (liveBcr3Sell > 0 ? liveBcr3Sell : 30);
            investVerdict = {
              badge: '🚨 Whale Dumping In Progress',
              badgeBg: 'rgba(239, 68, 68, 0.18)',
              badgeColor: '#ef4444',
              badgeBorder: 'rgba(239, 68, 68, 0.45)',
              cardBg: 'linear-gradient(135deg, rgba(153, 27, 27, 0.5), rgba(15, 23, 42, 0.95))',
              cardBorder: 'rgba(239, 68, 68, 0.5)',
              verdictTitle: 'DO NOT BUY RIGHT NOW — ACTIVE INSTITUTIONAL DUMPING',
              verdictColor: '#fca5a5',
              glow: '0 4px 24px rgba(239, 68, 68, 0.35)',
              reason: `CRITICAL SELLER OVERHANG: Dominant broker #${brokerId} (${brokerName}) is aggressively dumping inventory (${topDistNetShares.toLocaleString()} shares, ${dumpPct}% of total volume) with heavy net selling. Top sellers control ${liveBcr3Sell > 0 ? liveBcr3Sell : (liveSellPct ?? 0)}% of order flow. Passive retail limit bids are being hit as exit liquidity.`,
              tacticalTip: `STRICT DO NOT BUY: Stand completely aside. Do not attempt to catch falling knives or average down until dominant selling pressure subsides and institutional net absorption flips positive.`
            };
          } else if (isLiveDist) {
            investVerdict = {
              badge: '🔴 Institutional Distribution Active',
              badgeBg: 'rgba(244, 63, 94, 0.15)',
              badgeColor: '#f43f5e',
              badgeBorder: 'rgba(244, 63, 94, 0.4)',
              cardBg: 'linear-gradient(135deg, rgba(136, 19, 55, 0.4), rgba(15, 23, 42, 0.9))',
              cardBorder: 'rgba(244, 63, 94, 0.45)',
              verdictTitle: 'CAUTION / DO NOT BUY — SUPPLY EXCEEDS DEMAND',
              verdictColor: '#fb7185',
              glow: '0 4px 22px rgba(244, 63, 94, 0.25)',
              reason: `Active selling pressure outweighs buying (${liveSellPct != null ? `${liveSellPct}% sell flow vs ${liveBuyPct}% buy flow` : `top 3 sell concentration ${liveBcr3Sell}%`}). Top distributing brokers (${liveDists.slice(0, 2).map(s => '#' + (s.broker || s.brokerId)).join(', ') || 'Major Sellers'}) are liquidating inventory into the market. Downward momentum is prevalent.`,
              tacticalTip: `Avoid fresh long positions. Wait for institutional selling volume to subside and an authentic consolidation base to form.`
            };
          } else if (isWhaleAbsorption) {
            const buyId = topAccum?.broker || topAccum?.brokerId || topAccum?.id || '?';
            const buyName = topAccum?.brokerName || topAccum?.name || getBrokerName(buyId);
            const sellId = topDist?.broker || topDist?.brokerId || topDist?.id || '?';
            const sellName = topDist?.brokerName || topDist?.name || getBrokerName(sellId);
            investVerdict = {
              badge: '🔵 Whale Absorption (NOT Dumping)',
              badgeBg: 'rgba(56, 189, 248, 0.16)',
              badgeColor: '#38bdf8',
              badgeBorder: 'rgba(56, 189, 248, 0.42)',
              cardBg: 'linear-gradient(135deg, rgba(12, 74, 110, 0.42), rgba(15, 23, 42, 0.94))',
              cardBorder: 'rgba(56, 189, 248, 0.45)',
              verdictTitle: 'INSTITUTIONAL ABSORPTION — BIG BUYER SOAKING UP SUPPLY',
              verdictColor: '#7dd3fc',
              glow: '0 4px 22px rgba(56, 189, 248, 0.28)',
              reason: `Large seller #${sellId} (${sellName}: -${topDistNetShares.toLocaleString()} sh, ${topDistShareOfVol}% of vol) is being absorbed by larger buyer #${buyId} (${buyName}: +${topAccumNetShares.toLocaleString()} sh, ${(topAccumNetShares / Math.max(1, topDistNetShares)).toFixed(1)}x larger). Top-5 Net Balance: ${liveBuyPct ?? 50}% Buy / ${liveSellPct ?? 50}% Sell (Top-3 Conc: ${liveBcr3Buy}% Buy vs ${liveBcr3Sell}% Sell).`,
              tacticalTip: `Not a dumping trap — monitor Whale VWAP support (Rs. ${liveWhaleVwap.toFixed(1)}). Enter only on dips near VWAP if seller #${sellId} eases off.`
            };
          } else if (isLiveAccum) {
            if (diffFromVwap <= 2.5 && diffFromVwap >= -3.0) {
              investVerdict = {
                badge: '🟢 Institutional Accumulation Active',
                badgeBg: 'rgba(16, 185, 129, 0.15)',
                badgeColor: '#10b981',
                badgeBorder: 'rgba(16, 185, 129, 0.4)',
                cardBg: 'linear-gradient(135deg, rgba(6, 78, 59, 0.45), rgba(15, 23, 42, 0.9))',
                cardBorder: 'rgba(16, 185, 129, 0.45)',
                verdictTitle: 'FAVORABLE ACCUMULATION ZONE — HIGH CONFLUENCE ENTRY',
                verdictColor: '#34d399',
                glow: '0 4px 22px rgba(16, 185, 129, 0.25)',
                reason: `Smart money brokers (${liveAccums.slice(0, 2).map(b => '#' + (b.broker || b.brokerId)).join(', ') || 'Institutional Desks'}) are absorbing shares (${liveBuyPct != null ? `${liveBuyPct}% live buy flow, ` : ''}BCR₃ ${liveBcr3Buy}%). Current market price (Rs. ${currentLtp}) is anchored at the institutional Whale VWAP base (Rs. ${liveWhaleVwap.toFixed(1)}) [${diffFromVwap >= 0 ? '+' : ''}${diffFromVwap}%], providing favorable risk-to-reward.`,
                tacticalTip: `Favorable accumulation zone. Suggested protective stop-loss below today's VWAP support (Rs. ${(liveWhaleVwap * 0.97).toFixed(1)}).`
              };
            } else if (diffFromVwap > 2.5) {
              investVerdict = {
                badge: '🟡 Accumulation Active (Extended)',
                badgeBg: 'rgba(245, 158, 11, 0.15)',
                badgeColor: '#f59e0b',
                badgeBorder: 'rgba(245, 158, 11, 0.4)',
                cardBg: 'linear-gradient(135deg, rgba(120, 53, 15, 0.35), rgba(15, 23, 42, 0.9))',
                cardBorder: 'rgba(245, 158, 11, 0.45)',
                verdictTitle: 'ACCUMULATION PRESENT — WAIT FOR PULLBACK TO VWAP',
                verdictColor: '#fbbf24',
                glow: '0 4px 22px rgba(245, 158, 11, 0.25)',
                reason: `Institutional buyers are accumulating (${liveBuyPct != null ? `${liveBuyPct}% buy flow` : `BCR₃ ${liveBcr3Buy}%`}), BUT current market price (Rs. ${currentLtp}) is already extended +${diffFromVwap}% above the institutional Whale VWAP (Rs. ${liveWhaleVwap.toFixed(1)}). Chasing carries short-term drawdown risk.`,
                tacticalTip: `Do not chase market orders. Place limit orders on pullbacks closer to Whale VWAP (Rs. ${liveWhaleVwap.toFixed(1)}).`
              };
            } else {
              investVerdict = {
                badge: '🔵 Discounted Accumulation Zone',
                badgeBg: 'rgba(56, 189, 248, 0.15)',
                badgeColor: '#38bdf8',
                badgeBorder: 'rgba(56, 189, 248, 0.4)',
                cardBg: 'linear-gradient(135deg, rgba(12, 74, 110, 0.4), rgba(15, 23, 42, 0.9))',
                cardBorder: 'rgba(56, 189, 248, 0.45)',
                verdictTitle: 'ACCUMULATION AT DISCOUNT — HIGH VALUE ZONE',
                verdictColor: '#7dd3fc',
                glow: '0 4px 22px rgba(56, 189, 248, 0.25)',
                reason: `Institutional brokers are absorbing shares while price is trading at a ${Math.abs(diffFromVwap)}% discount below institutional VWAP (Rs. ${liveWhaleVwap.toFixed(1)}).`,
                tacticalTip: `Scale in prudently with strict stop-loss.`
              };
            }
          }

          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginBottom: activeTab === 'depth_broker' ? 16 : 0 }}>

              {/* ════ CARD 0: EMPIRICAL EXECUTION & POSITION DECISION DESK (L2 + 5D/15D/1M + TREND + PORTFOLIO) ════ */}
              <MarketDepthDecisionDesk
                symbol={d?.symbol}
                stock={d}
                marketDepth={marketDepth}
                depthHistory={depthHistorySnaps}
                floorsheet={floorsheet}
                broker5D={broker5DData || (brokerAccumData?._requestedDays === 5 ? brokerAccumData : null)}
                broker15D={broker15DData || (brokerAccumData?._requestedDays === 15 ? brokerAccumData : null)}
                broker30D={broker30DData || (brokerAccumData?._requestedDays === 30 ? brokerAccumData : null)}
                candles={adjustedPriceHistory || realPriceHistory || history || []}
                marketStatus={getDetailedMarketStatus()}
                fundamentals={rawFundamentalsForHub}
                lockInRisk={isLockInSupplyCliffTrap(d)}
                entryExitPlan={entryExitPlan}
              />

              {/* ════ CARD 1: LIVE ORDER FLOW & INVESTMENT DECISION ENGINE ════ */}
              <div style={{
                background: investVerdict.cardBg,
                border: `1px solid ${investVerdict.cardBorder}`,
                borderRadius: 16,
                padding: '16px 18px',
                boxShadow: investVerdict.glow,
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
                position: 'relative',
                overflow: 'hidden'
              }}>
                {/* Header Row */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 16 }}>⚡</span>
                    <span style={{ fontSize: 15, fontWeight: 900, color: '#ffffff' }}>
                      {isMarketLiveOpen ? 'Live Market Depth & Investment Verdict' : 'Session Order Flow & Investment Verdict'}
                    </span>
                    <span style={{
                      fontSize: 11,
                      fontWeight: 800,
                      padding: '3px 9px',
                      borderRadius: 6,
                      background: investVerdict.badgeBg,
                      color: investVerdict.badgeColor,
                      border: `1px solid ${investVerdict.badgeBorder}`
                    }}>
                      {investVerdict.badge}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 11, color: '#94a3b8', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      {marketDepth?.isOffMarket ? (
                        '🌙 Session Snapshot'
                      ) : (
                        <>
                          <span className="relative flex h-2 w-2">
                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.9)]" />
                          </span>
                          <span style={{ color: '#10b981', fontWeight: 800 }}>Live NOTS Feed</span>
                        </>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic(25);
                        const dSeq = ++depthSeqRef.current;
                        setMarketDepthLoading(true);
                        fetchMarketDepth(d.symbol, isMarketOpen() ? '' : modalSessionDate)
                          .then(depth => {
                            if (depthSeqRef.current === dSeq && depth) {
                              setRealMarketDepth(prev => (prev && !prev.isFallback && depth.isFallback) ? prev : depth);
                            }
                          })
                          .catch(() => {})
                          .finally(() => { if (depthSeqRef.current === dSeq) setMarketDepthLoading(false); });
                        fetchBrokerAnalysisData(1, '', { refresh: true });
                        fetchFloorsheetData(1, { refresh: true });
                        const b5Seq = ++broker5DSeqRef.current;
                        fetchRealBrokerAnalysis(d.symbol, 5, { refresh: true }).then(b5 => { if (broker5DSeqRef.current === b5Seq && b5) setBroker5DData(b5); }).catch(() => {});
                      }}
                      style={{
                        padding: '4px 10px',
                        borderRadius: 6,
                        border: '1px solid rgba(255,255,255,0.15)',
                        background: 'rgba(255,255,255,0.06)',
                        color: '#cbd5e1',
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4
                      }}
                      title="Refresh order flow & depth analysis"
                    >
                      {isMarketLiveOpen ? '🔄 Live Refresh' : '🔄 Refresh Data'}
                    </button>
                  </div>
                </div>

                {/* Verdict Callout Banner */}
                <div style={{
                  padding: '12px 14px',
                  borderRadius: 12,
                  background: 'rgba(0, 0, 0, 0.35)',
                  border: `1px solid ${investVerdict.cardBorder}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6
                }}>
                  <div style={{
                    fontSize: 14.5,
                    fontWeight: 900,
                    color: investVerdict.verdictColor,
                    letterSpacing: '0.2px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8
                  }}>
                    <span>{investVerdict.verdictTitle}</span>
                  </div>
                  <div style={{ fontSize: 12, color: '#e2e8f0', lineHeight: 1.5 }}>
                    {investVerdict.reason}
                  </div>
                  <div style={{
                    fontSize: 11.5,
                    color: '#cbd5e1',
                    background: 'rgba(255, 255, 255, 0.05)',
                    padding: '6px 10px',
                    borderRadius: 6,
                    borderLeft: `3px solid ${investVerdict.badgeColor}`,
                    marginTop: 2
                  }}>
                    💡 <strong style={{ color: '#ffffff' }}>Tactical Action:</strong> {investVerdict.tacticalTip}
                  </div>
                </div>

                {/* 4-Box Key Benchmark Metrics Strip */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                  gap: 8
                }}>
                  {/* Metric 1: Current Price */}
                  <div style={{ background: 'rgba(0,0,0,0.25)', borderRadius: 10, padding: '10px 12px', border: '1px solid rgba(255,255,255,0.06)' }}>
                    <div style={{ fontSize: 10.5, color: '#94a3b8', fontWeight: 800, textTransform: 'uppercase' }}>Current LTP</div>
                    <div style={{ fontSize: 16, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                      Rs. {currentLtp > 0 ? currentLtp.toFixed(1) : '--'}
                    </div>
                    <div style={{ fontSize: 11, fontWeight: 800, color: (d?.pChange || 0) >= 0 ? '#10b981' : '#f43f5e', marginTop: 1 }}>
                      {(d?.pChange || 0) >= 0 ? '+' : ''}{Number(d?.pChange || 0).toFixed(2)}%
                    </div>
                  </div>

                  {/* Metric 2: Institutional Whale VWAP */}
                  <div style={{ background: 'rgba(0,0,0,0.25)', borderRadius: 10, padding: '10px 12px', border: '1px solid rgba(255,255,255,0.06)' }}>
                    <div style={{ fontSize: 10.5, color: '#94a3b8', fontWeight: 800, textTransform: 'uppercase' }}>Whale Buy VWAP</div>
                    <div style={{ fontSize: 16, fontWeight: 900, color: '#38bdf8', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                      Rs. {liveWhaleVwap > 0 ? liveWhaleVwap.toFixed(1) : '--'}
                    </div>
                    <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 1 }}>
                      Top 5 Accumulators
                    </div>
                  </div>

                  {/* Metric 3: Price vs VWAP % */}
                  <div style={{ background: 'rgba(0,0,0,0.25)', borderRadius: 10, padding: '10px 12px', border: '1px solid rgba(255,255,255,0.06)' }}>
                    <div style={{ fontSize: 10.5, color: '#94a3b8', fontWeight: 800, textTransform: 'uppercase' }}>LTP vs. VWAP</div>
                    <div style={{
                      fontSize: 16,
                      fontWeight: 900,
                      color: diffFromVwap <= 2.5 && diffFromVwap >= -3 ? '#10b981' : diffFromVwap > 2.5 ? '#f59e0b' : '#38bdf8',
                      fontFamily: 'var(--font-mono)',
                      marginTop: 2
                    }}>
                      {diffFromVwap >= 0 ? '+' : ''}{diffFromVwap}%
                    </div>
                    <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 1 }}>
                      {diffFromVwap <= 2.5 && diffFromVwap >= -2 ? '🎯 At Cost Base' : diffFromVwap > 2.5 ? '⚠️ Extended' : '🏷️ Discount'}
                    </div>
                  </div>

                  {/* Metric 4: Live / Session Order Flow Balance */}
                  <div style={{ background: 'rgba(0,0,0,0.25)', borderRadius: 10, padding: '10px 12px', border: '1px solid rgba(255,255,255,0.06)' }}>
                    <div style={{ fontSize: 10.5, color: '#94a3b8', fontWeight: 800, textTransform: 'uppercase' }}>
                      {isMarketLiveOpen ? 'Live Flow Balance' : 'Session Flow Balance'}
                    </div>
                    <div style={{
                      fontSize: 16,
                      fontWeight: 900,
                      color: liveBuyPct == null ? '#94a3b8' : (liveBuyPct >= 55 ? '#10b981' : (liveSellPct != null && liveSellPct >= 55) ? '#f43f5e' : '#cbd5e1'),
                      fontFamily: 'var(--font-mono)',
                      marginTop: 2
                    }}>
                      {liveBuyPct != null ? `${liveBuyPct}% Buy` : '—'}
                    </div>
                    <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 1 }}>
                      {liveSellPct != null ? `${liveSellPct}% Sell Flow` : 'Flow Unavailable'}
                    </div>
                  </div>
                </div>

                {/* Live Bought vs Sold Volume Flow Bar */}
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 800, marginBottom: 6 }}>
                    <span style={{ color: '#10b981' }}>
                      🟢 Top-5 Net Accumulators: {liveNetBuyShares > 0 ? `+${liveNetBuyShares.toLocaleString()}` : '0'} shs ({liveBuyPct != null ? `${liveBuyPct}%` : '—'})
                    </span>
                    <span style={{ color: '#f43f5e' }}>
                      🔴 Top-5 Net Distributors: {liveNetSellShares > 0 ? `-${liveNetSellShares.toLocaleString()}` : '0'} shs ({liveSellPct != null ? `${liveSellPct}%` : '—'})
                    </span>
                  </div>
                  <div style={{ display: 'flex', height: 10, borderRadius: 6, overflow: 'hidden', background: 'rgba(255,255,255,0.06)' }}>
                    {liveBuyPct != null ? (
                      <>
                        <div style={{ width: `${liveBuyPct}%`, background: '#10b981', transition: 'width 0.3s ease' }} />
                        <div style={{ width: `${liveSellPct ?? (100 - liveBuyPct)}%`, background: '#f43f5e', transition: 'width 0.3s ease' }} />
                      </>
                    ) : (
                      <div style={{ width: '100%', background: 'rgba(148, 163, 184, 0.25)' }} />
                    )}
                  </div>
                </div>

                {/* Identified Live Participating Brokers Grid (Top Accumulators vs Top Distributors) */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
                  {/* Top Live Accumulators */}
                  <div style={{
                    background: 'rgba(16, 185, 129, 0.04)',
                    border: '1px solid rgba(16, 185, 129, 0.2)',
                    borderRadius: 12,
                    padding: 12
                  }}>
                    <div style={{ fontSize: 12, fontWeight: 900, color: '#10b981', marginBottom: 2, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>🟢 TOP ACCUMULATING BROKERS</span>
                      <span style={{ fontSize: 10.5, color: '#6ee7b7' }}>NET INFLOW</span>
                    </div>
                    <div style={{ fontSize: 10.5, color: '#94a3b8', marginBottom: 8, fontStyle: 'italic' }}>
                      Institutions absorbing shares with Buy VWAP
                    </div>
                    {liveAccums.slice(0, 3).length === 0 ? (
                      <div style={{ color: '#64748b', fontSize: 11.5, textAlign: 'center', padding: '10px 0' }}>
                        No buyer broker records yet for this session
                      </div>
                    ) : liveAccums.slice(0, 3).map((b, idx) => {
                      const id = b.broker || b.brokerId || b.id || (idx + 1);
                      const bName = stripDuplicateBrokerTag(id, b.brokerName || b.name || getBrokerName(id));
                      const buyQty = Number(b.buyQty || b.volume || 0);
                      const netKitta = Number(b.netQty !== undefined ? b.netQty : (buyQty - (b.sellQty || 0)));
                      const avgRate = Number(b.avgBuyRate || (b.buyAmt && buyQty ? (b.buyAmt / buyQty) : 0));
                      return (
                        <div key={idx} style={{ padding: '6px 0', borderBottom: idx < 2 ? '1px solid rgba(255,255,255,0.05)' : 'none' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                            <span style={{ fontWeight: 800, color: '#e2e8f0', maxWidth: '65%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`#${id} ${bName}`}>
                              <strong style={{ color: '#10b981', marginRight: 4 }}>#{id}</strong> {bName}
                            </span>
                            <span style={{ color: '#10b981', fontWeight: 900, fontFamily: 'var(--font-mono)' }}>
                              {netKitta >= 0 ? `+${netKitta.toLocaleString()}` : netKitta.toLocaleString()} sh
                            </span>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: '#94a3b8', marginTop: 2, fontFamily: 'var(--font-mono)' }}>
                            <span>Gross: {buyQty.toLocaleString()} sh</span>
                            <span style={{ color: '#38bdf8', fontWeight: 700 }}>
                              Buy VWAP: Rs. {avgRate > 0 ? avgRate.toFixed(1) : (d?.ltp ? Number(d.ltp).toFixed(1) : '--')}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Top Live Distributors */}
                  <div style={{
                    background: 'rgba(244, 63, 94, 0.04)',
                    border: '1px solid rgba(244, 63, 94, 0.2)',
                    borderRadius: 12,
                    padding: 12
                  }}>
                    <div style={{ fontSize: 12, fontWeight: 900, color: '#f43f5e', marginBottom: 2, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>🔴 TOP DISTRIBUTING BROKERS</span>
                      <span style={{ fontSize: 10.5, color: '#fda4af' }}>NET OUTFLOW</span>
                    </div>
                    <div style={{ fontSize: 10.5, color: '#94a3b8', marginBottom: 8, fontStyle: 'italic' }}>
                      Brokers liquidating shares with Sell VWAP
                    </div>
                    {liveDists.slice(0, 3).length === 0 ? (
                      <div style={{ color: '#64748b', fontSize: 11.5, textAlign: 'center', padding: '10px 0' }}>
                        No seller broker records yet for this session
                      </div>
                    ) : liveDists.slice(0, 3).map((s, idx) => {
                      const id = s.broker || s.brokerId || s.id || (idx + 1);
                      const bName = stripDuplicateBrokerTag(id, s.brokerName || s.name || getBrokerName(id));
                      const sellQty = Number(s.sellQty || s.volume || 0);
                      const netKitta = Math.abs(Number(s.netQty !== undefined ? s.netQty : (sellQty - (s.buyQty || 0))));
                      const avgRate = Number(s.avgSellRate || (s.sellAmt && sellQty ? (s.sellAmt / sellQty) : 0));
                      return (
                        <div key={idx} style={{ padding: '6px 0', borderBottom: idx < 2 ? '1px solid rgba(255,255,255,0.05)' : 'none' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12 }}>
                            <span style={{ fontWeight: 800, color: '#e2e8f0', maxWidth: '65%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`#${id} ${bName}`}>
                              <strong style={{ color: '#f43f5e', marginRight: 4 }}>#{id}</strong> {bName}
                            </span>
                            <span style={{ color: '#f43f5e', fontWeight: 900, fontFamily: 'var(--font-mono)' }}>
                              -{netKitta.toLocaleString()} sh
                            </span>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: '#94a3b8', marginTop: 2, fontFamily: 'var(--font-mono)' }}>
                            <span>Gross: {sellQty.toLocaleString()} sh</span>
                            <span style={{ color: '#fb7185', fontWeight: 700 }}>
                              Sell VWAP: Rs. {avgRate > 0 ? avgRate.toFixed(1) : (d?.ltp ? Number(d.ltp).toFixed(1) : '--')}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* ════ CARD 1B: 5-DAY INSTITUTIONAL SWING JUDGMENT & TIMING RADAR ════ */}
              {(() => {
                const b5 = broker5DData || (brokerAccumData?.tradingDays === 5 ? brokerAccumData : null);

                if (broker5DLoading && !b5) {
                  return (
                    <div style={{
                      background: 'linear-gradient(135deg, rgba(30, 41, 59, 0.7), rgba(15, 23, 42, 0.8))',
                      border: '1px solid rgba(148, 163, 184, 0.25)',
                      borderRadius: 16,
                      padding: '20px 18px',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 10,
                      boxShadow: '0 4px 18px rgba(0, 0, 0, 0.3)'
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#38bdf8', fontSize: 13.5, fontWeight: 800 }}>
                        <RefreshCw style={{ width: 16, height: 16 }} />
                        <span>Loading 5-Day institutional swing broker telemetry...</span>
                      </div>
                      <LoadingShimmerBar active={true} />
                    </div>
                  );
                }

                if (!b5) {
                  return (
                    <div style={{ background: '#111827', border: '1px solid rgba(148, 163, 184, 0.25)', borderRadius: 16, padding: '16px 18px', fontSize: 12, color: '#94a3b8' }}>
                      5-Day institutional swing broker data is currently unavailable for {d.symbol}. Click Live Refresh to retry.
                    </div>
                  );
                }

                const b5Accums = (
                  (Array.isArray(b5?.topAccumulators) && b5.topAccumulators.length > 0) ? b5.topAccumulators :
                  (Array.isArray(b5?.topNetBuyers) && b5.topNetBuyers.length > 0) ? b5.topNetBuyers :
                  (Array.isArray(b5?.brokers) && b5.brokers.length > 0) ? b5.brokers.filter(b => (b.netQty !== undefined ? b.netQty : (b.buyQty - b.sellQty)) > 0).sort((a, b) => (b.netQty || (b.buyQty - b.sellQty)) - (a.netQty || (a.buyQty - a.sellQty))) : []
                );

                const b5Dists = (
                  (Array.isArray(b5?.topDistributors) && b5.topDistributors.length > 0) ? b5.topDistributors :
                  (Array.isArray(b5?.topNetSellers) && b5.topNetSellers.length > 0) ? b5.topNetSellers :
                  (Array.isArray(b5?.brokers) && b5.brokers.length > 0) ? b5.brokers.filter(b => getSignedNetQty(b) < 0).sort((a, b) => getSignedNetQty(a) - getSignedNetQty(b)) : []
                );

                const b5TopAccum = b5Accums[0] || null;
                const b5TopDist = b5Dists[0] || null;

                // 5D Whale Buy VWAP
                const b5WhaleVwap = (() => {
                  let totAmt = 0;
                  let totQty = 0;
                  b5Accums.slice(0, 5).forEach(b => {
                    const q = Number(b.buyQty || b.volume || b.netQty || 0);
                    const r = Number(b.avgBuyRate || 0);
                    const amt = Number(b.buyAmt || (r > 0 ? q * r : 0));
                    if (q > 0 && amt > 0) {
                      totQty += q;
                      totAmt += amt;
                    }
                  });
                  if (totQty > 0) return +(totAmt / totQty).toFixed(1);
                  return Number(b5?.bigBrokerVWAP || b5?.vwap || d?.ltp || 0);
                })();

                const b5Bcr3Buy = Number(b5?.bcr3BuyPct || 0);
                const b5Bcr3Sell = Number(b5?.bcr3SellPct || b5?.scr3SellPct || 0);
                const b5NetFlowPct = Number(b5?.smartMoneyNetFlowPct ?? (b5Bcr3Buy - b5Bcr3Sell));
                const is5DAccum = (b5?.adSignal === 'Accumulation') || (b5Bcr3Buy >= b5Bcr3Sell + 5) || (b5NetFlowPct >= 10);
                const is5DDist = (b5?.adSignal === 'Distribution') || (b5Bcr3Sell >= b5Bcr3Buy + 5) || (b5NetFlowPct <= -10);

                const diff5DVwap = (b5WhaleVwap > 0 && currentLtp > 0) ? +(((currentLtp - b5WhaleVwap) / b5WhaleVwap) * 100).toFixed(1) : 0;

                // 5-Day Swing Judgment Synthesis & Timing Engine
                let swingJudgment = {
                  badge: '⚪ Neutral Swing Chop',
                  badgeBg: 'rgba(148, 163, 184, 0.15)',
                  badgeColor: '#94a3b8',
                  badgeBorder: 'rgba(148, 163, 184, 0.3)',
                  cardBg: 'linear-gradient(135deg, rgba(30, 41, 59, 0.7), rgba(15, 23, 42, 0.8))',
                  cardBorder: 'rgba(148, 163, 184, 0.25)',
                  glow: '0 4px 18px rgba(0, 0, 0, 0.3)',
                  title: '5-DAY NEUTRAL / BALANCED SWING REGIME',
                  titleColor: '#cbd5e1',
                  actionBadge: 'WAIT / CONSERVE CASH',
                  actionColor: '#94a3b8',
                  explanation: `Multi-day broker participation is balanced over the 5-session window (BCR₃ ${b5Bcr3Buy}% vs SCR₃ ${b5Bcr3Sell}%). No single institutional syndicate has established directional control.`,
                  timingAction: `AWAIT CLEAR CONFLUENCE: Conserve capital until either institutional buyers break price above 5D Whale VWAP (Rs. ${b5WhaleVwap > 0 ? b5WhaleVwap : '--'}) or sellers break support.`
                };

                if (isWhaleDump) {
                  swingJudgment = {
                    badge: '🚨 1D Whale Dumping Override',
                    badgeBg: 'rgba(239, 68, 68, 0.2)',
                    badgeColor: '#ef4444',
                    badgeBorder: 'rgba(239, 68, 68, 0.45)',
                    cardBg: 'linear-gradient(135deg, rgba(127, 29, 29, 0.45), rgba(15, 23, 42, 0.95))',
                    cardBorder: 'rgba(239, 68, 68, 0.45)',
                    glow: '0 4px 24px rgba(239, 68, 68, 0.35)',
                    title: '⚠️ SWING PAUSE / DO NOT BUY TODAY — INTRADAY DUMPING OVERHANG',
                    titleColor: '#fca5a5',
                    actionBadge: 'DO NOT ENTER TODAY',
                    actionColor: '#ef4444',
                    explanation: is5DAccum
                      ? `Conflict of Horizons: Even though the 5-day cumulative shows prior institutional holdings (${b5TopAccum ? '#' + (b5TopAccum.broker || b5TopAccum.brokerId) + ' ' + (b5TopAccum.brokerName || b5TopAccum.name || getBrokerName(b5TopAccum.broker || b5TopAccum.brokerId)) : 'Institutions'} held shares from earlier sessions), TODAY is experiencing aggressive single-session dumping (${topDist ? '#' + (topDist.broker || topDist.brokerId) : 'Whale'} dumped ${topDistShareOfVol}% of volume). Today's massive sell overhang invalidates safe immediate entry.`
                      : `Coordinated Distribution: Both 5-day multi-session trend and today's tape confirm aggressive institutional distribution. Top sellers are offloading inventory into market bids.`,
                    timingAction: `RIGHT TIME TO PAUSE: Do NOT buy or average down today. Let today's supply exhaustion occur. Re-evaluate only when price reclaims the 5D Whale VWAP base (Rs. ${b5WhaleVwap > 0 ? b5WhaleVwap : '--'}) with positive live broker absorption.`
                  };
                } else if (is5DAccum && isLiveAccum) {
                  swingJudgment = {
                    badge: '🟢 Full 5D + 1D Confluence',
                    badgeBg: 'rgba(16, 185, 129, 0.18)',
                    badgeColor: '#10b981',
                    badgeBorder: 'rgba(16, 185, 129, 0.45)',
                    cardBg: 'linear-gradient(135deg, rgba(6, 78, 59, 0.45), rgba(15, 23, 42, 0.95))',
                    cardBorder: 'rgba(16, 185, 129, 0.45)',
                    glow: '0 4px 22px rgba(16, 185, 129, 0.25)',
                    title: '🟢 HIGH CONFLUENCE SWING ENTRY — RIGHT TIME TO ACCUMULATE',
                    titleColor: '#34d399',
                    actionBadge: 'PRIME SWING ENTRY',
                    actionColor: '#10b981',
                    explanation: `Multi-day institutional accumulation is confirmed by today's live order flow. Institutional brokers (${b5TopAccum ? '#' + (b5TopAccum.broker || b5TopAccum.brokerId) + ' ' + (b5TopAccum.brokerName || b5TopAccum.name || getBrokerName(b5TopAccum.broker || b5TopAccum.brokerId)) : 'Big Desks'}) have systematically absorbed supply over the last 5 trading days (BCR₃ ${b5Bcr3Buy}% vs SCR₃ ${b5Bcr3Sell}%), and today's session continues to show positive net absorption.`,
                    timingAction: `RIGHT TIME TO ENTER: High-probability swing entry. Current price (Rs. ${currentLtp}) is anchored at the 5-day Whale VWAP (Rs. ${b5WhaleVwap}) [${diff5DVwap >= 0 ? '+' : ''}${diff5DVwap}%]. Suggested protective stop-loss at Rs. ${(b5WhaleVwap * 0.965).toFixed(1)}.`
                  };
                } else if (is5DAccum && !isLiveAccum) {
                  swingJudgment = {
                    badge: '🟡 5D Base Active (Intraday Pullback)',
                    badgeBg: 'rgba(245, 158, 11, 0.18)',
                    badgeColor: '#f59e0b',
                    badgeBorder: 'rgba(245, 158, 11, 0.45)',
                    cardBg: 'linear-gradient(135deg, rgba(120, 53, 15, 0.35), rgba(15, 23, 42, 0.95))',
                    cardBorder: 'rgba(245, 158, 11, 0.45)',
                    glow: '0 4px 22px rgba(245, 158, 11, 0.25)',
                    title: '🟡 MULTI-DAY ACCUMULATION IN PLAY — WAIT FOR INTRADAY STABILIZATION',
                    titleColor: '#fbbf24',
                    actionBadge: 'WAIT FOR PULLBACK TO SETTLE',
                    actionColor: '#f59e0b',
                    explanation: `5-day swing trend shows institutional accumulation (${b5NetFlowPct > 0 ? '+' + b5NetFlowPct.toFixed(1) + '%' : 'Net Inflow'}), but today's intraday tape is undergoing profit-taking or mild consolidation. Institutional cost basis is Rs. ${b5WhaleVwap}.`,
                    timingAction: `RIGHT TIME TO WAIT: Do not chase today's intraday moves. Place limit buy orders closer to 5D Whale VWAP (Rs. ${b5WhaleVwap}) as price pulls back to institutional support.`
                  };
                } else if (is5DDist && isLiveDist) {
                  swingJudgment = {
                    badge: '🔴 Sustained Multi-Day Liquidation',
                    badgeBg: 'rgba(239, 68, 68, 0.18)',
                    badgeColor: '#ef4444',
                    badgeBorder: 'rgba(239, 68, 68, 0.45)',
                    cardBg: 'linear-gradient(135deg, rgba(127, 29, 29, 0.4), rgba(15, 23, 42, 0.95))',
                    cardBorder: 'rgba(239, 68, 68, 0.45)',
                    glow: '0 4px 22px rgba(239, 68, 68, 0.25)',
                    title: '🔴 SUSTAINED INSTITUTIONAL DUMPING — RIGHT TIME TO EXIT / LIQUIDATE',
                    titleColor: '#fca5a5',
                    actionBadge: 'STRICT EXIT / AVOID ALL BUYS',
                    actionColor: '#ef4444',
                    explanation: `Heavy institutional supply overhang across all timeframes. Major desks (${b5TopDist ? '#' + (b5TopDist.broker || b5TopDist.brokerId) + ' ' + (b5TopDist.brokerName || b5TopDist.name || getBrokerName(b5TopDist.broker || b5TopDist.brokerId)) : 'Major Sellers'}) have offloaded inventory consistently over 5 sessions (SCR₃ ${b5Bcr3Sell}% exceeds BCR₃ ${b5Bcr3Buy}%), backed by active selling today.`,
                    timingAction: `RIGHT TIME TO EXIT / CUT LOSS: Severe downside risk. Sell into any minor bounces or stay away until selling pressure halts completely. Capital preservation is priority.`
                  };
                } else if (is5DDist && isLiveAccum) {
                  swingJudgment = {
                    badge: '🚨 Dead Cat Bounce / Trap Risk',
                    badgeBg: 'rgba(249, 115, 22, 0.18)',
                    badgeColor: '#f97316',
                    badgeBorder: 'rgba(249, 115, 22, 0.45)',
                    cardBg: 'linear-gradient(135deg, rgba(124, 45, 18, 0.4), rgba(15, 23, 42, 0.95))',
                    cardBorder: 'rgba(249, 115, 22, 0.45)',
                    glow: '0 4px 22px rgba(249, 115, 22, 0.25)',
                    title: '🚨 COUNTER-TREND BOUNCE — RIGHT TIME TO SELL RALLIES (TRAP RISK)',
                    titleColor: '#fdba74',
                    actionBadge: 'SELL INTO STRENGTH / EXIT TRAP',
                    actionColor: '#f97316',
                    explanation: `The 5-day institutional trend is heavily distributing (-${Math.abs(b5NetFlowPct).toFixed(1)}% net outflow). Today's minor green uptick lacks multi-day backing and is likely exit liquidity engineered by operators to offload remaining inventory into retail FOMO.`,
                    timingAction: `RIGHT TIME TO SELL RALLIES: Do NOT buy. Use today's temporary strength to trim positions or execute protective stop-loss exits before institutional selling resumes.`
                  };
                }

                const b5BuyPct = (b5Bcr3Buy + b5Bcr3Sell) > 0 ? Math.round((b5Bcr3Buy / (b5Bcr3Buy + b5Bcr3Sell)) * 100) : 50;
                const b5SellPct = 100 - b5BuyPct;

                return (
                  <div style={{
                    background: swingJudgment.cardBg,
                    border: `1px solid ${swingJudgment.cardBorder}`,
                    borderRadius: 16,
                    padding: '16px 18px',
                    boxShadow: swingJudgment.glow,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 14,
                    position: 'relative',
                    overflow: 'hidden'
                  }}>
                    {/* Header Row */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 16 }}>🗓️</span>
                        <span style={{ fontSize: 15, fontWeight: 900, color: '#ffffff' }}>
                          5-Day Institutional Swing Radar & Action Timing
                        </span>
                        <span style={{
                          fontSize: 11,
                          fontWeight: 800,
                          padding: '3px 9px',
                          borderRadius: 6,
                          background: swingJudgment.badgeBg,
                          color: swingJudgment.badgeColor,
                          border: `1px solid ${swingJudgment.badgeBorder}`
                        }}>
                          {swingJudgment.badge}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{
                          fontSize: 11,
                          fontWeight: 800,
                          padding: '3px 9px',
                          borderRadius: 6,
                          background: 'rgba(255,255,255,0.06)',
                          color: swingJudgment.actionColor,
                          border: `1px solid ${swingJudgment.badgeBorder}`
                        }}>
                          🎯 {swingJudgment.actionBadge}
                        </span>
                      </div>
                    </div>

                    {/* Verdict Callout Banner */}
                    <div style={{
                      padding: '12px 14px',
                      borderRadius: 12,
                      background: 'rgba(0, 0, 0, 0.35)',
                      border: `1px solid ${swingJudgment.cardBorder}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6
                    }}>
                      <div style={{
                        fontSize: 14.5,
                        fontWeight: 900,
                        color: swingJudgment.titleColor,
                        letterSpacing: '0.2px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8
                      }}>
                        <span>{swingJudgment.title}</span>
                      </div>
                      <div style={{ fontSize: 12, color: '#e2e8f0', lineHeight: 1.5 }}>
                        {swingJudgment.explanation}
                      </div>
                      <div style={{
                        fontSize: 11.5,
                        color: '#cbd5e1',
                        background: 'rgba(255, 255, 255, 0.05)',
                        padding: '6px 10px',
                        borderRadius: 6,
                        borderLeft: `3px solid ${swingJudgment.badgeColor}`,
                        marginTop: 2
                      }}>
                        💡 <strong style={{ color: '#ffffff' }}>Tactical Timing:</strong> {swingJudgment.timingAction}
                      </div>
                    </div>

                    {/* 4-Box Key Benchmark Metrics Strip for 5D */}
                    <div style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                      gap: 8
                    }}>
                      {/* Metric 1: 5D Stance */}
                      <div style={{ background: 'rgba(0,0,0,0.25)', borderRadius: 10, padding: '10px 12px', border: '1px solid rgba(255,255,255,0.06)' }}>
                        <div style={{ fontSize: 10.5, color: '#94a3b8', fontWeight: 800, textTransform: 'uppercase' }}>5D Stance</div>
                        <div style={{
                          fontSize: 15,
                          fontWeight: 900,
                          color: is5DAccum ? '#10b981' : is5DDist ? '#f43f5e' : '#cbd5e1',
                          marginTop: 2
                        }}>
                          {is5DAccum ? 'Accumulation' : is5DDist ? 'Distribution' : 'Neutral Chop'}
                        </div>
                        <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 1, fontFamily: 'var(--font-mono)' }}>
                          Flow: {b5NetFlowPct > 0 ? '+' : ''}{b5NetFlowPct.toFixed(1)}%
                        </div>
                      </div>

                      {/* Metric 2: 5D Whale Buy VWAP & Market VWAP */}
                      <div style={{ background: 'rgba(0,0,0,0.25)', borderRadius: 10, padding: '10px 12px', border: '1px solid rgba(255,255,255,0.06)' }}>
                        <div style={{ fontSize: 10.5, color: '#94a3b8', fontWeight: 800, textTransform: 'uppercase' }}>5D Whale VWAP</div>
                        <div style={{ fontSize: 15, fontWeight: 900, color: '#38bdf8', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                          Rs. {b5WhaleVwap > 0 ? b5WhaleVwap : '--'}
                        </div>
                        <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 1 }}>
                          LTP vs Whale: <strong style={{ color: diff5DVwap >= 0 ? '#34d399' : '#38bdf8' }}>{diff5DVwap >= 0 ? '+' : ''}{diff5DVwap}%</strong> • Mkt: <strong style={{ color: '#e2e8f0' }}>Rs. {b5?.vwap > 0 ? b5.vwap : '--'}</strong>
                        </div>
                      </div>

                      {/* Metric 3: Top 5D Accumulator */}
                      <div style={{ background: 'rgba(0,0,0,0.25)', borderRadius: 10, padding: '10px 12px', border: '1px solid rgba(255,255,255,0.06)' }}>
                        <div style={{ fontSize: 10.5, color: '#94a3b8', fontWeight: 800, textTransform: 'uppercase' }}>Top 5D Buyer</div>
                        <div style={{ fontSize: 14, fontWeight: 900, color: '#10b981', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={b5TopAccum ? `#${b5TopAccum.broker || b5TopAccum.brokerId} ${stripDuplicateBrokerTag(b5TopAccum.broker || b5TopAccum.brokerId, b5TopAccum.brokerName || b5TopAccum.name)}` : 'None'}>
                          {b5TopAccum ? `#${b5TopAccum.broker || b5TopAccum.brokerId} ${stripDuplicateBrokerTag(b5TopAccum.broker || b5TopAccum.brokerId, b5TopAccum.brokerName || b5TopAccum.name)}` : '—'}
                        </div>
                        <div style={{ fontSize: 10.5, color: '#10b981', marginTop: 1, fontFamily: 'var(--font-mono)', fontWeight: 800 }}>
                          {b5TopAccum ? `+${Number(b5TopAccum.netQty !== undefined ? b5TopAccum.netQty : ((b5TopAccum.buyQty || 0) - (b5TopAccum.sellQty || 0))).toLocaleString()} sh` : 'No net buys'}
                        </div>
                        <div style={{ fontSize: 10, color: '#38bdf8', marginTop: 1, fontFamily: 'var(--font-mono)' }}>
                          Avg Buy: <strong style={{ color: '#ffffff' }}>Rs. {Number(b5TopAccum?.avgBuyRate || b5TopAccum?.avgBuyPrice || b5TopAccum?.buyRate || 0) > 0 ? Number(b5TopAccum?.avgBuyRate || b5TopAccum?.avgBuyPrice || b5TopAccum?.buyRate).toFixed(1) : '--'}</strong>
                        </div>
                      </div>

                      {/* Metric 4: Top 5D Distributor */}
                      <div style={{ background: 'rgba(0,0,0,0.25)', borderRadius: 10, padding: '10px 12px', border: '1px solid rgba(255,255,255,0.06)' }}>
                        <div style={{ fontSize: 10.5, color: '#94a3b8', fontWeight: 800, textTransform: 'uppercase' }}>Top 5D Seller</div>
                        <div style={{ fontSize: 14, fontWeight: 900, color: '#f43f5e', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={b5TopDist ? `#${b5TopDist.broker || b5TopDist.brokerId} ${stripDuplicateBrokerTag(b5TopDist.broker || b5TopDist.brokerId, b5TopDist.brokerName || b5TopDist.name)}` : 'None'}>
                          {b5TopDist ? `#${b5TopDist.broker || b5TopDist.brokerId} ${stripDuplicateBrokerTag(b5TopDist.broker || b5TopDist.brokerId, b5TopDist.brokerName || b5TopDist.name)}` : '—'}
                        </div>
                        <div style={{ fontSize: 10.5, color: '#f43f5e', marginTop: 1, fontFamily: 'var(--font-mono)', fontWeight: 800 }}>
                          {b5TopDist ? `-${Math.abs(Number(b5TopDist.netQty !== undefined ? b5TopDist.netQty : ((b5TopDist.sellQty || 0) - (b5TopDist.buyQty || 0)))).toLocaleString()} sh` : 'No net sells'}
                        </div>
                        <div style={{ fontSize: 10, color: '#fb7185', marginTop: 1, fontFamily: 'var(--font-mono)' }}>
                          Avg Sell: <strong style={{ color: '#ffffff' }}>Rs. {Number(b5TopDist?.avgSellRate || b5TopDist?.avgSellPrice || b5TopDist?.sellRate || 0) > 0 ? Number(b5TopDist?.avgSellRate || b5TopDist?.avgSellPrice || b5TopDist?.sellRate).toFixed(1) : '--'}</strong>
                        </div>
                      </div>
                    </div>

                    {/* 5-Day Concentration Volume Flow Bar */}
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, fontWeight: 800, marginBottom: 5 }}>
                        <span style={{ color: '#10b981' }}>
                          🟢 5D Top 3 Buyers (BCR₃): {b5Bcr3Buy > 0 ? b5Bcr3Buy.toFixed(1) + '%' : `${b5BuyPct}%`}
                        </span>
                        <span style={{ color: '#f43f5e' }}>
                          🔴 5D Top 3 Sellers (SCR₃): {b5Bcr3Sell > 0 ? b5Bcr3Sell.toFixed(1) + '%' : `${b5SellPct}%`}
                        </span>
                      </div>
                      <div style={{ display: 'flex', height: 8, borderRadius: 5, overflow: 'hidden', background: 'rgba(255,255,255,0.06)' }}>
                        <div style={{ width: `${b5BuyPct}%`, background: '#10b981', transition: 'width 0.3s ease' }} />
                        <div style={{ width: `${b5SellPct}%`, background: '#f43f5e', transition: 'width 0.3s ease' }} />
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* ════ CARD 2: LEVEL-2 MARKET DEPTH ORDER BOOK ════ */}
              <div style={{ order: -1, background: '#111827', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 16, padding: '16px 18px', boxShadow: '0 2px 8px rgba(0,0,0,0.3)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 900, color: '#ffffff', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span>Level-2 Market Depth Order Book</span>
                    {!marketDepth?.isOffMarket && !marketDepth?.isSynthetic && marketDepth?.source !== 'floorsheet_vap_depth' ? (
                      <>
                        <span style={{ fontSize: 11, fontWeight: 800, padding: '3px 8px', borderRadius: 6, background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8', border: '1px solid rgba(56, 189, 248, 0.3)' }}>
                          Live Point-in-Time Order Queue (Unfilled Limit Orders)
                        </span>
                        <span style={{ fontSize: 11, fontWeight: 800, padding: '3px 8px', borderRadius: 6, background: 'rgba(16, 185, 129, 0.15)', color: '#10b981', border: '1px solid rgba(16, 185, 129, 0.3)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <span className="relative flex h-2 w-2">
                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.9)]" />
                          </span>
                          Live NOTS Order Book
                        </span>
                      </>
                    ) : (
                      <span style={{ fontSize: 11, fontWeight: 800, padding: '3px 8px', borderRadius: 6, background: 'rgba(245, 158, 11, 0.15)', color: '#fbbf24', border: '1px solid rgba(245, 158, 11, 0.3)' }}>
                        🌙 {(marketDepth?.isSynthetic || marketDepth?.source === 'floorsheet_vap_depth') ? 'Settled VAP Liquidity Walls (L2 Closed)' : (marketDepth?.sessionLabel || 'Closing Session Snapshot (3:00 PM NPT)')}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span>
                      {(marketDepth?.isOffMarket || marketDepth?.isSynthetic || marketDepth?.source === 'floorsheet_vap_depth')
                        ? 'Settled session Volume-at-Price (VAP) liquidity levels (Market Closed)'
                        : 'Real-time NEPSE top 5 bid/ask price levels & order queue depth'}
                    </span>
                    {(() => {
                      if (marketDepth?.isOffMarket || marketDepth?.isSynthetic) return null;
                      const fetched = marketDepth?.fetchedAt || realMarketDepth?.fetchedAt;
                      if (!fetched) return null;
                      try {
                        const dt = new Date(fetched);
                        const tStr = dt.toLocaleTimeString('en-US', { timeZone: 'Asia/Kathmandu', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
                        return (
                          <span style={{ color: '#38bdf8', fontFamily: 'var(--font-mono)', fontSize: 11, background: 'rgba(56, 189, 248, 0.1)', padding: '1px 6px', borderRadius: 4, border: '1px solid rgba(56, 189, 248, 0.25)' }}>
                            ⏱ Sync: {tStr} NPT
                          </span>
                        );
                      } catch (_) {
                        return null;
                      }
                    })()}
                    {(marketDepth?.isUnavailable || marketDepth?.isFallback) && (
                      <span style={{ color: '#f59e0b', fontSize: 11, fontWeight: 700, background: 'rgba(245, 158, 11, 0.1)', padding: '1px 6px', borderRadius: 4, border: '1px solid rgba(245, 158, 11, 0.25)' }}>
                        ⚠️ Order Book Unavailable Outside Live Session
                      </span>
                    )}
                    {marketDepth?.spread > 0 && (
                      <span style={{ color: '#e2e8f0', fontWeight: 700 }}>
                        Spread: <strong style={{ color: '#38bdf8' }}>Rs. {marketDepth.spread.toFixed(1)}</strong> ({marketDepth.spreadPct}%)
                      </span>
                    )}
                  </div>
                </div>
                {(() => {
                  const isSynthClosed = Boolean(marketDepth?.isOffMarket && Number(marketDepth?.totalSellQty || 0) === 0 && (marketDepth?.isSynthetic || marketDepth?.source === 'floorsheet_vap_depth'));
                  const statusLabel = isSynthClosed ? 'VAP Liquidity Proxy (Ask Closed)' : (marketDepth?.demandStatus || 'Balanced Flow');
                  return (
                    <span style={{
                      fontSize: 12, fontWeight: 800, padding: '4px 10px', borderRadius: 8,
                      background: isSynthClosed ? 'rgba(245, 158, 11, 0.15)' : (marketDepth?.isDemandHigh ? 'rgba(16, 185, 129, 0.15)' : 'rgba(244, 63, 94, 0.15)'),
                      color: isSynthClosed ? '#fbbf24' : (marketDepth?.isDemandHigh ? '#10b981' : '#f43f5e')
                    }}>
                      {statusLabel}
                    </span>
                  );
                })()}
              </div>

              {/* Buy vs Sell Total Volume Ratio Bar */}
              {(() => {
                const bQty = Number(marketDepth?.totalBuyQty || 0);
                const sQty = Number(marketDepth?.totalSellQty || 0);
                const tot = bQty + sQty;
                const bPct = tot > 0 ? Math.round((bQty / tot) * 100) : 50;
                const sPct = 100 - bPct;
                return (
                  <div style={{ marginBottom: 16 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 800, marginBottom: 6 }}>
                      <span style={{ color: '#10b981' }}>Total Buy: {bQty.toLocaleString()} ({bPct}%)</span>
                      <span style={{ color: '#f43f5e' }}>Total Sell: {sQty.toLocaleString()} ({sPct}%)</span>
                    </div>
                    <div style={{ display: 'flex', height: 10, borderRadius: 6, overflow: 'hidden', background: 'rgba(255,255,255,0.06)' }}>
                      <div style={{ width: `${bPct}%`, background: '#10b981' }} />
                      <div style={{ width: `${sPct}%`, background: '#f43f5e' }} />
                    </div>
                  </div>
                );
              })()}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                {/* BUY ORDERS */}
                <div style={{ background: 'rgba(16, 185, 129, 0.04)', border: '1px solid rgba(16, 185, 129, 0.18)', borderRadius: 12, padding: 12 }}>
                  <div style={{ fontSize: 12, fontWeight: 900, color: '#10b981', marginBottom: 8 }}>
                    BUY ORDERS (BIDS)
                  </div>
                  <table style={{ width: '100%', fontSize: 12.5, borderCollapse: 'collapse' }}>
                    <thead>
                      <tr style={{ color: '#94a3b8', borderBottom: '1px solid rgba(255,255,255,0.08)', fontSize: 11 }}>
                        <th style={{ textAlign: 'left', padding: '6px 2px' }}>ORDERS</th>
                        <th style={{ textAlign: 'right', padding: '6px 2px' }}>QTY</th>
                        <th style={{ textAlign: 'right', padding: '6px 2px' }}>BID PRICE</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(marketDepth?.bids || marketDepth?.buyOrders || []).map((b, idx) => (
                        <tr key={idx} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                          <td style={{ padding: '7px 2px', color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>{b.orders || 1}</td>
                          <td style={{ padding: '7px 2px', textAlign: 'right', color: '#10b981', fontWeight: 800, fontFamily: 'var(--font-mono)' }}>{Number(b.qty || 0).toLocaleString()}</td>
                          <td style={{ padding: '7px 2px', textAlign: 'right', fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>{Number(b.price || 0).toFixed(1)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {(!marketDepth?.bids || marketDepth.bids.length === 0) && (!marketDepth?.buyOrders || marketDepth.buyOrders.length === 0) && (
                    <div style={{ textAlign: 'center', padding: '18px 0', color: '#94a3b8', fontSize: 12 }}>
                      No active buy bids (Market closed or depth pending)
                    </div>
                  )}
                </div>

                {/* SELL ORDERS */}
                <div style={{ background: 'rgba(244, 63, 94, 0.04)', border: '1px solid rgba(244, 63, 94, 0.18)', borderRadius: 12, padding: 12 }}>
                  <div style={{ fontSize: 12, fontWeight: 900, color: '#f43f5e', marginBottom: 8 }}>
                    SELL ORDERS (ASKS)
                  </div>
                  <table style={{ width: '100%', fontSize: 12.5, borderCollapse: 'collapse' }}>
                    <thead>
                      <tr style={{ color: '#94a3b8', borderBottom: '1px solid rgba(255,255,255,0.08)', fontSize: 11 }}>
                        <th style={{ textAlign: 'left', padding: '6px 2px' }}>ASK PRICE</th>
                        <th style={{ textAlign: 'right', padding: '6px 2px' }}>QTY</th>
                        <th style={{ textAlign: 'right', padding: '6px 2px' }}>ORDERS</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(marketDepth?.asks || marketDepth?.sellOrders || []).map((a, idx) => (
                        <tr key={idx} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                          <td style={{ padding: '7px 2px', fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>{Number(a.price || 0).toFixed(1)}</td>
                          <td style={{ padding: '7px 2px', textAlign: 'right', color: '#f43f5e', fontWeight: 800, fontFamily: 'var(--font-mono)' }}>{Number(a.qty || 0).toLocaleString()}</td>
                          <td style={{ padding: '7px 2px', textAlign: 'right', color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>{a.orders || 1}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {(!marketDepth?.asks || marketDepth.asks.length === 0) && (!marketDepth?.sellOrders || marketDepth.sellOrders.length === 0) && (
                    <div style={{ textAlign: 'center', padding: '18px 0', color: '#94a3b8', fontSize: 12 }}>
                      No active sell asks (Market closed or depth pending)
                    </div>
                  )}
                </div>
              </div>

              {/* Quick Navigation Shortcuts to Floorsheet & Broker Analysis */}
              {activeTab === 'market_depth' && (
                <div style={{ display: 'flex', gap: 10, marginTop: 16, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => setActiveTab('floorsheet')}
                    style={{
                      flex: 1,
                      padding: '10px 14px',
                      borderRadius: 10,
                      border: '1px solid rgba(56, 189, 248, 0.35)',
                      background: 'rgba(56, 189, 248, 0.1)',
                      color: '#38bdf8',
                      fontSize: 12.5,
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    Open Floorsheet Transactions →
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('broker_analysis')}
                    style={{
                      flex: 1,
                      padding: '10px 14px',
                      borderRadius: 10,
                      border: '1px solid rgba(16, 185, 129, 0.35)',
                      background: 'rgba(16, 185, 129, 0.1)',
                      color: '#10b981',
                      fontSize: 12.5,
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    Open Broker Analysis →
                  </button>
                </div>
              )}
            </div>

            {/* ══ Broker Accumulation / Distribution History Panel ══ */}
            {(() => {
              const ba = brokerAccumData || (realBrokerAnalysis?.tradingDays === (brokerAccumPeriod === '1D' ? 1 : 5) ? realBrokerAnalysis : null);
              const bc = (ba ? calculateBrokerConcentration(floorsheet, d?.symbol, { ...d, realBrokerAnalysis: ba }) : brokerConcentration) || brokerConcentration;

              // Robust resolver cascading through all authentic data structures
              const netAccums = (
                (Array.isArray(ba?.topAccumulators) && ba.topAccumulators.length > 0) ? ba.topAccumulators :
                (Array.isArray(ba?.topNetBuyers) && ba.topNetBuyers.length > 0) ? ba.topNetBuyers :
                (Array.isArray(bc?.topNetAccumulators) && bc.topNetAccumulators.length > 0) ? bc.topNetAccumulators :
                (Array.isArray(ba?.topNetAccumulators) && ba.topNetAccumulators.length > 0) ? ba.topNetAccumulators :
                (Array.isArray(ba?.brokers) && ba.brokers.length > 0) ? ba.brokers.filter(b => (b.netQty !== undefined ? b.netQty : (b.buyQty - b.sellQty)) > 0).sort((a, b) => (b.netQty || (b.buyQty - b.sellQty)) - (a.netQty || (a.buyQty - a.sellQty))) :
                (Array.isArray(ba?.topBuyers) && ba.topBuyers.length > 0) ? ba.topBuyers :
                (Array.isArray(bc?.topBuyerBrokers) && bc.topBuyerBrokers.length > 0) ? bc.topBuyerBrokers : []
              );

              const netDists = (
                (Array.isArray(ba?.topDistributors) && ba.topDistributors.length > 0) ? ba.topDistributors :
                (Array.isArray(ba?.topNetSellers) && ba.topNetSellers.length > 0) ? ba.topNetSellers :
                (Array.isArray(bc?.topNetDistributors) && bc.topNetDistributors.length > 0) ? bc.topNetDistributors :
                (Array.isArray(ba?.topNetDistributors) && ba.topNetDistributors.length > 0) ? ba.topNetDistributors :
                (Array.isArray(ba?.brokers) && ba.brokers.length > 0) ? ba.brokers.filter(b => getSignedNetQty(b) < 0).sort((a, b) => getSignedNetQty(a) - getSignedNetQty(b)) :
                (Array.isArray(ba?.topSellers) && ba.topSellers.length > 0) ? ba.topSellers :
                (Array.isArray(bc?.topSellerBrokers) && bc.topSellerBrokers.length > 0) ? bc.topSellerBrokers : []
              );

              const maxAccumQty = netAccums.length > 0
                ? Math.max(...netAccums.map(b => Math.abs(Number(b.netQty !== undefined ? b.netQty : (b.buyQty !== undefined ? (b.buyQty - (b.sellQty || 0)) : (b.volume || 0))))))
                : 1;
              const maxDistQty = netDists.length > 0
                ? Math.max(...netDists.map(s => Math.abs(Number(s.netQty !== undefined ? s.netQty : (s.sellQty !== undefined ? (s.sellQty - (s.buyQty || 0)) : (s.volume || 0))))))
                : 1;

              const rawBias = ba?.smartMoneyBias || bc?.smartMoneyBias || (ba?.adSignal ? (ba.adSignal === 'Accumulation' ? 'Institutional Accumulation' : ba.adSignal === 'Distribution' ? 'Operator Distribution' : 'Balanced Flow') : '');
              const periodTurnover = Number(ba?.totalTurnover || ba?.totalAmount || (Number(ba?.totalVolume || 0) * Number(d?.ltp || 0)) || 0);
              const isThin1DPeriod = (brokerAccumPeriod === '1D' || Number(ba?.tradingDays || 1) === 1) && periodTurnover > 0 && periodTurnover < 6000000;
              const bias = (isThin1DPeriod && (rawBias.includes('Cornering') || rawBias.includes('Accumulation')))
                ? 'Thin Vol — Concentrated Buying'
                : rawBias;
              const bcr3Buy = Number(ba?.bcr3BuyPct ?? bc?.bcr3BuyPct ?? 0);
              const bcr3Sell = Number(ba?.bcr3SellPct ?? ba?.scr3SellPct ?? bc?.bcr3SellPct ?? bc?.scr3SellPct ?? 0);
              // Symmetric Top-5 Net Buyers vs Top-5 Net Sellers (BUG-MD5: prevents zero-sum violation & refresh mutation)
              const netAccumSum = netAccums.slice(0, 5).reduce((s, b) => s + Math.max(0, Number(b.netQty !== undefined ? b.netQty : ((b.buyQty || b.volume || 0) - (b.sellQty || 0)))), 0);
              const netDistSum = netDists.slice(0, 5).reduce((s, b) => s + Math.abs(Math.min(0, Number(b.netQty !== undefined ? b.netQty : ((b.buyQty || 0) - (b.sellQty || b.volume || 0))))), 0);
              const totalBuyVol = netAccumSum > 0 ? netAccumSum : Number(ba?.totalBuyVolume || ba?.totalVolume || bc?.totalBuyVolume || 0);
              const totalSellVol = netDistSum > 0 ? netDistSum : Number(ba?.totalSellVolume || bc?.totalSellVolume || ba?.totalVolume || 0);

              const biasColor = bias.includes('Cornering') || bias.includes('Accumulation') || bias.includes('Institutional') ? '#10b981' : bias.includes('Offloading') || bias.includes('Distribution') ? '#f43f5e' : '#94a3b8';
              const PERIOD_ITEMS = [
                { id: '1D', label: '1D' },
                { id: '5D', label: '5D' },
                { id: '15D', label: '15D' },
                { id: '30D', label: '1M' },
                { id: '60D', label: '2M' },
                { id: '90D', label: '3M' },
                { id: '180D', label: '6M' },
                { id: '260D', label: '1Y' },
                { id: '500D', label: '2Y/All' }
              ];

              // ── Order Book vs. Executed Flow Divergence Detection ──
              const bookBuyQty = Number(marketDepth?.totalBuyQty || 0);
              const bookSellQty = Number(marketDepth?.totalSellQty || 0);
              const bookTot = bookBuyQty + bookSellQty;
              const bookBuyPct = bookTot > 0 ? Math.round((bookBuyQty / bookTot) * 100) : null;

              const flowTot = totalBuyVol + totalSellVol;
              const flowBuyPct = flowTot > 0 ? Math.round((totalBuyVol / flowTot) * 100) : null;
              const isFlowDist = ba?.adSignal === 'Distribution' || pure1DBa?.adSignal === 'Distribution' || ba?.isInstitutionalDumping || pure1DBa?.isInstitutionalDumping || bcr3Sell > bcr3Buy || (flowBuyPct != null && flowBuyPct <= 45);
              const isFlowAccum = !isFlowDist && (ba?.adSignal === 'Accumulation' || pure1DBa?.adSignal === 'Accumulation' || (flowBuyPct != null && flowBuyPct >= 55));

              let realityCheck = null;
              if (!marketDepth?.isSynthetic && !marketDepth?.isOffMarket && brokerAccumPeriod === '1D' && bookBuyPct != null && flowBuyPct != null) {
                if (bookBuyPct >= 58 && (isFlowAccum || bcr3Buy > bcr3Sell)) {
                  realityCheck = {
                    badge: '🟢 Confirmed Institutional Demand',
                    title: 'Real Buying Matches Pending Bids',
                    desc: `Both pending book demand (${bookBuyPct}% Bids) and executed broker flow (${flowBuyPct}% Buy flow) indicate sustained institutional accumulation. Big desks are actively absorbing supply.`,
                    bg: 'rgba(16, 185, 129, 0.08)',
                    border: 'rgba(16, 185, 129, 0.3)',
                    color: '#10b981'
                  };
                } else if (bookBuyPct >= 60 && (isFlowDist || bcr3Sell > bcr3Buy)) {
                  realityCheck = {
                    badge: '🚨 Spoof Bid / Trap Warning',
                    title: 'High Pending Bids with Heavy Executed Selling',
                    desc: `The 5-depth order book displays heavy pending retail buy demand (${bookBuyPct}% Bids), yet executed broker flow reveals net distribution (${100 - flowBuyPct}% selling). Smart money may be offloading inventory into passive limit orders.`,
                    bg: 'rgba(244, 63, 94, 0.08)',
                    border: 'rgba(244, 63, 94, 0.3)',
                    color: '#f43f5e'
                  };
                } else if (bookBuyPct <= 42 && (isFlowAccum || bcr3Buy > bcr3Sell)) {
                  realityCheck = {
                    badge: '🔵 Stealth Institutional Absorption',
                    title: 'Heavy Sell Book with Coordinated Buyer Absorption',
                    desc: `The order book shows heavy overhead sell supply (${100 - bookBuyPct}% Asks), but executed broker flow confirms aggressive net accumulation (${flowBuyPct}% buying). Large accumulators are quietly absorbing sell orders without raising bids.`,
                    bg: 'rgba(56, 189, 248, 0.08)',
                    border: 'rgba(56, 189, 248, 0.3)',
                    color: '#38bdf8'
                  };
                } else if (bookBuyPct <= 42 && (isFlowDist || bcr3Sell > bcr3Buy)) {
                  realityCheck = {
                    badge: '🔴 Sustained Institutional Offloading',
                    title: 'Order Book & Executed Broker Flow Aligned Bearish',
                    desc: `Both pending asks (${100 - bookBuyPct}% Sell supply) and executed broker flow (${100 - flowBuyPct}% Sell flow) reflect active institutional liquidation.`,
                    bg: 'rgba(239, 68, 68, 0.08)',
                    border: 'rgba(239, 68, 68, 0.3)',
                    color: '#ef4444'
                  };
                }
              }

              // Whale VWAP computation (strictly Volume-Weighted Average Price: SUM(buyAmt) / SUM(buyQty) across top 5 accumulators)
              const whaleVwap = (() => {
                const topB = netAccums.slice(0, 5);
                let totAmt = 0;
                let totQty = 0;
                topB.forEach(b => {
                  const grossBuyQty = Number(b.buyQty || b.volume || b.netQty || 0);
                  const grossBuyAmt = Number(b.buyAmt || b.amount || (grossBuyQty * Number(b.avgBuyRate || 0)));
                  if (grossBuyQty > 0 && grossBuyAmt > 0) {
                    totQty += grossBuyQty;
                    totAmt += grossBuyAmt;
                  }
                });
                return totQty > 0 ? +(totAmt / totQty).toFixed(2) : null;
              })();
              const currentLtp = Number(d?.ltp || 0);
              const diffFromWhale = (whaleVwap && currentLtp > 0) ? +(((currentLtp - whaleVwap) / whaleVwap) * 100).toFixed(1) : null;
              const nbarVal = (totalBuyVol > 0 && totalSellVol > 0) ? +(totalBuyVol / totalSellVol).toFixed(2) : (bcr3Sell > 0 ? +(bcr3Buy / bcr3Sell).toFixed(2) : 1.0);

              return (
                <div style={{ background: '#111827', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 16, padding: '16px 18px', boxShadow: '0 2px 8px rgba(0,0,0,0.3)', display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {/* Header & Horizon Selector */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <div>
                      <div style={{ fontSize: 15, fontWeight: 900, color: '#ffffff', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <span>📊 Cumulative Broker Accumulation vs Distribution</span>
                        <span style={{ fontSize: 11, fontWeight: 800, padding: '3px 8px', borderRadius: 6, background: 'rgba(139, 92, 246, 0.15)', color: '#a78bfa', border: '1px solid rgba(139, 92, 246, 0.3)' }}>
                          Cumulative Executed Broker Inventory ({ba?.tradingDays ? `${ba.tradingDays}D` : brokerAccumPeriod} Horizon)
                        </span>
                        {brokerAccumLoading && <span style={{ fontSize: 11, color: '#94a3b8' }}>Loading…</span>}
                        {bias && <span style={{ fontSize: 11, fontWeight: 800, padding: '3px 10px', borderRadius: 8, background: biasColor + '22', color: biasColor, border: `1px solid ${biasColor}44` }}>{bias}</span>}
                      </div>
                      <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
                        Authentic multi-day broker vault accumulation, distribution & cost basis across NEPSE
                      </div>
                      <div style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        marginTop: 6,
                        padding: '4px 10px',
                        borderRadius: 6,
                        background: 'rgba(56, 189, 248, 0.1)',
                        border: '1px solid rgba(56, 189, 248, 0.25)',
                        color: '#38bdf8',
                        fontSize: 11.5,
                        fontWeight: 700
                      }}>
                        {(() => {
                          const daysCount = Number(ba?.tradingDays || 1);
                          const fDate = ba?.fromDate || ba?.businessDate || ba?.date || modalSessionDate || 'Latest';
                          const tDate = ba?.toDate || ba?.businessDate || ba?.date || fDate;
                          const rangeText = fDate === tDate ? fDate : `${fDate} → ${tDate}`;
                          return (
                            <span>
                              Sessions Analyzed: {daysCount} {daysCount === 1 ? 'Trading Day' : 'Trading Days'} ({rangeText}) • Total Volume: {(ba?.totalVolume || 0).toLocaleString()} Shares
                            </span>
                          );
                        })()}
                      </div>
                    </div>
                    {/* Horizon Selector Pills & Date Session Selector */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end' }}>
                      <div style={{ display: 'flex', gap: 3, background: '#0f172a', borderRadius: 8, padding: 3, border: '1px solid rgba(255,255,255,0.08)', flexWrap: 'wrap' }}>
                        {PERIOD_ITEMS.map(p => {
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => {
                                triggerHaptic(25);
                                setBrokerAccumPeriod(p.id);
                              }}
                              style={{
                                padding: '5px 9px',
                                borderRadius: 6,
                                border: 'none',
                                fontSize: 11,
                                fontWeight: 800,
                                cursor: 'pointer',
                                background: brokerAccumPeriod === p.id ? '#3b82f6' : 'transparent',
                                color: brokerAccumPeriod === p.id ? '#ffffff' : '#94a3b8',
                                transition: 'all 0.15s'
                              }}
                            >
                              {p.label}
                            </button>
                          );
                        })}
                      </div>

                      {/* Historical Date Picker (up to 500 dates) */}
                      {(((realBrokerAnalysis || ba)?.availableDates?.length > 0) || (availableTradingDates?.length > 0)) && (
                        <SessionDateDropdown
                          selectedSessionDate={brokerDate}
                          onSelectDate={handleBrokerDateChange}
                          availableDates={Array.from(new Set([...availableTradingDates, ...((realBrokerAnalysis || ba)?.availableDates || [])])).filter(Boolean).sort((a, b) => String(b).localeCompare(String(a))).slice(0, 500)}
                          label="Session:"
                          latestLabel={`Latest / Aggregate (${(Array.from(new Set((realBrokerAnalysis || ba)?.availableDates || [])).filter(Boolean).sort((a, b) => String(b).localeCompare(String(a))))[0] || 'Today'})`}
                        />
                      )}
                    </div>
                  </div>

                  {/* Date Notice Banner if selected date has no compiled records */}
                  {(() => {
                    const allKnownDates = Array.from(new Set([...availableTradingDates, ...((realBrokerAnalysis || ba)?.availableDates || [])])).filter(Boolean);
                    if (!brokerDate || allKnownDates.includes(brokerDate)) return null;
                    return (
                      <div style={{
                        padding: '8px 12px',
                        borderRadius: 8,
                        background: 'rgba(245, 158, 11, 0.1)',
                        border: '1px solid rgba(245, 158, 11, 0.3)',
                        color: '#fbbf24',
                        fontSize: 11,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        marginBottom: 10
                      }}>
                        <span>⚠️ No floorsheet records compiled yet for <strong>{brokerDate}</strong>. Showing latest completed session: <strong>{allKnownDates[0] || 'Latest'}</strong>.</span>
                        <button
                          type="button"
                          onClick={() => handleBrokerDateChange('')}
                          style={{ padding: '2px 8px', borderRadius: 4, background: 'rgba(245, 158, 11, 0.25)', border: 'none', color: '#fef3c7', fontSize: 10, fontWeight: 700, cursor: 'pointer' }}
                        >
                          Reset
                        </button>
                      </div>
                    );
                  })()}

                  {/* Plain-English Guide Banner */}
                  <div style={{
                    padding: '10px 14px',
                    borderRadius: 10,
                    background: 'rgba(56, 189, 248, 0.08)',
                    border: '1px solid rgba(56, 189, 248, 0.25)',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 10
                  }}>
                    <span style={{ fontSize: 15 }}>💡</span>
                    <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.45 }}>
                      {(marketDepth?.isSynthetic || marketDepth?.isOffMarket) ? (
                        <>
                          <strong style={{ color: '#38bdf8' }}>Settled VAP Liquidity Proxy vs Executed Vault Flow:</strong> NEPSE is currently closed, so the depth table above shows a Volume-at-Price (VAP) liquidity proxy from settled trades. Below is authentic executed Top-5 broker accumulation vs distribution.
                        </>
                      ) : (
                        <>
                          <strong style={{ color: '#38bdf8' }}>Pending Order Book vs Real Executed Shares:</strong> The 5-depth order book above displays pending, unfilled limit orders waiting in the queue. Below is authentic cumulative institutional flow across NEPSE: which brokers actually bought and kept shares in their vaults vs who dumped shares.
                        </>
                      )}
                    </div>
                  </div>

                  {/* Reality Check Banner */}
                  {realityCheck && (
                    <div style={{
                      padding: '11px 14px',
                      borderRadius: 10,
                      background: realityCheck.bg,
                      border: `1px solid ${realityCheck.border}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                        <span style={{ fontSize: 12, fontWeight: 900, color: realityCheck.color, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          {realityCheck.badge}
                        </span>
                        <span style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: '#94a3b8' }}>
                          Book: <strong style={{ color: '#10b981' }}>{bookBuyPct}% Bids</strong> vs Flow: <strong style={{ color: flowBuyPct >= 50 ? '#10b981' : '#f43f5e' }}>{flowBuyPct}% Buy</strong>
                        </span>
                      </div>
                      <div style={{ fontSize: 11.5, color: '#cbd5e1', lineHeight: 1.4 }}>
                        {realityCheck.desc}
                      </div>
                    </div>
                  )}

                  {/* 4-Card Summary Strip */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                    {/* Card 1: Top-5 Net Accumulated */}
                    <div style={{ background: 'rgba(16, 185, 129, 0.05)', border: '1px solid rgba(16, 185, 129, 0.2)', borderRadius: 10, padding: 10 }}>
                      <div style={{ fontSize: 10.5, fontWeight: 800, color: '#10b981', textTransform: 'uppercase', marginBottom: 2 }}>
                        Top-5 Net Accumulated
                      </div>
                      <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                        {totalBuyVol.toLocaleString()} sh
                      </div>
                      <div style={{ fontSize: 10.5, color: '#34d399', marginTop: 2, fontFamily: 'var(--font-mono)' }}>
                        BCR3 Buy: <strong>{bcr3Buy.toFixed(1)}%</strong>
                      </div>
                    </div>

                    {/* Card 2: Top-5 Net Distributed */}
                    <div style={{ background: 'rgba(244, 63, 94, 0.05)', border: '1px solid rgba(244, 63, 94, 0.2)', borderRadius: 10, padding: 10 }}>
                      <div style={{ fontSize: 10.5, fontWeight: 800, color: '#f43f5e', textTransform: 'uppercase', marginBottom: 2 }}>
                        Top-5 Net Distributed
                      </div>
                      <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                        {totalSellVol.toLocaleString()} sh
                      </div>
                      <div style={{ fontSize: 10.5, color: '#fb7185', marginTop: 2, fontFamily: 'var(--font-mono)' }}>
                        SCR3 Sell: <strong>{bcr3Sell.toFixed(1)}%</strong>
                      </div>
                    </div>

                    {/* Card 3: Whale VWAP vs LTP */}
                    <div style={{ background: 'rgba(6, 182, 212, 0.05)', border: '1px solid rgba(6, 182, 212, 0.2)', borderRadius: 10, padding: 10 }}>
                      <div style={{ fontSize: 10.5, fontWeight: 800, color: '#06b6d4', textTransform: 'uppercase', marginBottom: 2 }}>
                        Whale Cost (VWAP)
                      </div>
                      <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                        {whaleVwap ? `Rs. ${whaleVwap}` : '—'}
                      </div>
                      <div style={{ fontSize: 10.5, color: diffFromWhale != null && diffFromWhale >= 0 ? '#34d399' : '#fb7185', marginTop: 2, fontFamily: 'var(--font-mono)' }}>
                        {diffFromWhale != null ? `${diffFromWhale >= 0 ? `+${diffFromWhale}% above cost` : `${diffFromWhale}% below cost`}` : 'Top 5 cost basis'}
                      </div>
                    </div>

                    {/* Card 4: NBAR & Activity Ratio */}
                    <div style={{ background: 'rgba(245, 158, 11, 0.05)', border: '1px solid rgba(245, 158, 11, 0.2)', borderRadius: 10, padding: 10 }}>
                      <div style={{ fontSize: 10.5, fontWeight: 800, color: '#f59e0b', textTransform: 'uppercase', marginBottom: 2 }}>
                        NBAR & Demand
                      </div>
                      <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                        {nbarVal}x Ratio
                      </div>
                      <div style={{ fontSize: 10.5, color: nbarVal >= 1.15 ? '#34d399' : nbarVal <= 0.85 ? '#fb7185' : '#94a3b8', marginTop: 2 }}>
                        {nbarVal >= 1.15 ? 'Institutional Edge' : nbarVal <= 0.85 ? 'Selling Pressure' : 'Balanced Flow'}
                      </div>
                    </div>
                  </div>

                  {/* Cumulative Volume Bar */}
                  {(totalBuyVol > 0 || totalSellVol > 0) && (() => {
                    const tot = totalBuyVol + totalSellVol;
                    const bPct = tot > 0 ? Math.round((totalBuyVol / tot) * 100) : 50;
                    return (
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, fontWeight: 700, marginBottom: 4 }}>
                          <span style={{ color: '#10b981' }}>Top-5 Net Buyers: {totalBuyVol.toLocaleString()} sh ({bPct}%)</span>
                          <span style={{ color: '#f43f5e' }}>Top-5 Net Sellers: {totalSellVol.toLocaleString()} sh ({100 - bPct}%)</span>
                        </div>
                        <div style={{ display: 'flex', height: 8, borderRadius: 5, overflow: 'hidden', background: 'rgba(255,255,255,0.06)' }}>
                          <div style={{ width: `${bPct}%`, background: 'linear-gradient(90deg, #10b981, #34d399)' }} />
                          <div style={{ width: `${100 - bPct}%`, background: 'linear-gradient(90deg, #f43f5e, #fb7185)' }} />
                        </div>
                      </div>
                    );
                  })()}

                  {/* Two Side-by-Side Broker Tables */}
                  {(!ba && !brokerAccumLoading && netAccums.length === 0 && netDists.length === 0) ? (
                    <div style={{ textAlign: 'center', padding: '24px 0', color: '#94a3b8', fontSize: 13 }}>
                      No broker accumulation records available for this period.
                    </div>
                  ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
                      {/* Top Net Buyers (Accumulators) */}
                      <div style={{ background: 'rgba(16,185,129,0.04)', border: '1px solid rgba(16,185,129,0.18)', borderRadius: 12, padding: 12 }}>
                        <div style={{ fontSize: 12, fontWeight: 900, color: '#10b981', marginBottom: 2, display: 'flex', justifyContent: 'space-between' }}>
                          <span>🟢 TOP CUMULATIVE ACCUMULATORS</span>
                          <span style={{ fontSize: 11, color: '#6ee7b7' }}>VAULT HELD</span>
                        </div>
                        <div style={{ fontSize: 10, color: '#94a3b8', fontStyle: 'italic', marginBottom: 8 }}>
                          Ranked by Net Shares (Kitta Inflow)
                        </div>
                        {netAccums.slice(0, 5).length === 0 ? (
                          <div style={{ color: '#64748b', fontSize: 12, textAlign: 'center', padding: '12px 0' }}>No buyer records</div>
                        ) : netAccums.slice(0, 5).map((b, idx) => {
                          const id = b.broker || b.brokerId || b.id || (idx + 1);
                          const brokerName = stripDuplicateBrokerTag(id, b.brokerName || b.name || getBrokerName(id));
                          const buyQty = Number(b.buyQty || b.volume || 0);
                          const sellQty = Number(b.sellQty || 0);
                          const qty = Math.abs(Number(b.netQty !== undefined ? b.netQty : (buyQty - sellQty)));
                          const amt = Math.abs(Number(b.netAmt !== undefined ? b.netAmt : (b.buyAmt !== undefined ? (b.buyAmt - (b.sellAmt || 0)) : (b.amount || (qty * (d?.ltp || 0))))));
                          const avgRate = Number(b.avgBuyRate || (b.buyAmt && b.buyQty ? (b.buyAmt / b.buyQty) : (d?.ltp || 0)));
                          const barW = maxAccumQty > 0 ? Math.min(100, Math.round((qty / maxAccumQty) * 100)) : 0;
                          const retentionPct = buyQty > 0 ? Math.max(0, Math.min(100, Math.round((qty / buyQty) * 100))) : 100;

                          return (
                            <div key={idx} style={{ marginBottom: 10, paddingBottom: 8, borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
                                <span style={{ fontSize: 12.5, fontWeight: 800, color: '#e2e8f0', maxWidth: '60%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`#${id} ${brokerName}`}>
                                  <strong style={{ color: '#10b981', marginRight: 4 }}>#{id}</strong> {brokerName}
                                </span>
                                <span style={{ fontSize: 12, color: '#10b981', fontWeight: 900, fontFamily: 'var(--font-mono)' }}>
                                  +{qty.toLocaleString()} sh
                                </span>
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
                                <div style={{ flex: 1, height: 6, background: 'rgba(255,255,255,0.06)', borderRadius: 3, overflow: 'hidden' }}>
                                  <div style={{ width: `${barW}%`, height: '100%', background: 'linear-gradient(90deg, #10b981, #34d399)', borderRadius: 3 }} />
                                </div>
                              </div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: '#94a3b8', fontFamily: 'var(--font-mono)' }}>
                                <span>Gross: {buyQty > 0 ? `${buyQty.toLocaleString()} B` : `Rs. ${(amt / 1e5).toFixed(1)}L`}</span>
                                {avgRate > 0 && <span>Avg: Rs. {avgRate.toFixed(1)}</span>}
                                <span style={{ color: '#34d399' }}>{retentionPct}% kept</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {/* Top Net Sellers (Distributors) */}
                      <div style={{ background: 'rgba(244,63,94,0.04)', border: '1px solid rgba(244,63,94,0.18)', borderRadius: 12, padding: 12 }}>
                        <div style={{ fontSize: 12, fontWeight: 900, color: '#f43f5e', marginBottom: 2, display: 'flex', justifyContent: 'space-between' }}>
                          <span>🔴 TOP CUMULATIVE DISTRIBUTORS</span>
                          <span style={{ fontSize: 11, color: '#fda4af' }}>OFFLOADED</span>
                        </div>
                        <div style={{ fontSize: 10, color: '#94a3b8', fontStyle: 'italic', marginBottom: 8 }}>
                          Ranked by Net Shares (Kitta Outflow)
                        </div>
                        {netDists.slice(0, 5).length === 0 ? (
                          <div style={{ color: '#64748b', fontSize: 12, textAlign: 'center', padding: '12px 0' }}>No seller records</div>
                        ) : netDists.slice(0, 5).map((s, idx) => {
                          const id = s.broker || s.brokerId || s.id || (idx + 1);
                          const brokerName = stripDuplicateBrokerTag(id, s.brokerName || s.name || getBrokerName(id));
                          const sellQty = Number(s.sellQty || s.volume || 0);
                          const buyQty = Number(s.buyQty || 0);
                          const qty = Math.abs(Number(s.netQty !== undefined ? s.netQty : (sellQty - buyQty)));
                          const amt = Math.abs(Number(s.netAmt !== undefined ? s.netAmt : (s.sellAmt !== undefined ? (s.sellAmt - (s.buyAmt || 0)) : (s.amount || (qty * (d?.ltp || 0))))));
                          const avgRate = Number(s.avgSellRate || (s.sellAmt && s.sellQty ? (s.sellAmt / s.sellQty) : (d?.ltp || 0)));
                          const barW = maxDistQty > 0 ? Math.min(100, Math.round((qty / maxDistQty) * 100)) : 0;
                          // BUG-MD6: Use net outflow / Top-5 net distributed (strictly <= 100% and monotonic with rank!)
                          const sellShare = totalSellVol > 0 ? Math.min(100, Math.round((qty / totalSellVol) * 100)) : Number(s.sellMktShare || s.pct || 0);

                          return (
                            <div key={idx} style={{ marginBottom: 10, paddingBottom: 8, borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 3 }}>
                                <span style={{ fontSize: 12.5, fontWeight: 800, color: '#e2e8f0', maxWidth: '60%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`#${id} ${brokerName}`}>
                                  <strong style={{ color: '#f43f5e', marginRight: 4 }}>#{id}</strong> {brokerName}
                                </span>
                                <span style={{ fontSize: 12, color: '#f43f5e', fontWeight: 900, fontFamily: 'var(--font-mono)' }}>
                                  -{qty.toLocaleString()} sh
                                </span>
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
                                <div style={{ flex: 1, height: 6, background: 'rgba(255,255,255,0.06)', borderRadius: 3, overflow: 'hidden' }}>
                                  <div style={{ width: `${barW}%`, height: '100%', background: 'linear-gradient(90deg, #f43f5e, #fb7185)', borderRadius: 3 }} />
                                </div>
                              </div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: '#94a3b8', fontFamily: 'var(--font-mono)' }}>
                                <span>Gross: {sellQty > 0 ? `${sellQty.toLocaleString()} S` : `Rs. ${(amt / 1e5).toFixed(1)}L`}</span>
                                {avgRate > 0 && <span>Avg: Rs. {avgRate.toFixed(1)}</span>}
                                <span style={{ color: '#fb7185' }}>{sellShare > 0 ? `${sellShare}% share` : 'Offloaded'}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <div style={{ textAlign: 'right' }}>
                    <button type="button" onClick={() => setActiveTab('broker_analysis')} style={{ fontSize: 12, fontWeight: 800, color: '#38bdf8', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>View Full Broker Analysis →</button>
                  </div>
                </div>
              );
            })()}

            </div>
          );
        })()}

        {/* ════ TAB 3: FLOORSHEET (Share Hub APK Video Parity: Date Picker, Buyer/Seller Filter, Bulk Txns, Price vs Volume) ════ */}
        {(activeTab === 'floorsheet' || activeTab === 'depth_broker') && (() => {
          const fsAvailDates = Array.from(new Set([
            ...availableTradingDates,
            ...(realFloorsheet?.availableDates || []),
            ...(realBrokerAnalysis?.availableDates || []),
            ...(realPriceHistory || []).map(h => h.date).filter(Boolean).reverse()
          ])).filter(Boolean).sort((a, b) => String(b).localeCompare(String(a))).slice(0, 500);

          const activeFsDate = floorsheetDate || realFloorsheet?.businessDate || fsAvailDates[0] || '';
          const fsRows = filteredFloorsheet.length > 0 || floorsheetMode !== 'all' || brokerFilter.trim() !== ''
            ? filteredFloorsheet
            : floorsheet;
          const totalFsPages = Math.max(1, Number(realFloorsheet?.totalPages || 1));
          const totalFsAmount = Number(realFloorsheet?.totalAmount || realFloorsheet?.totalAmt) || fsRows.reduce((s, r) => s + Number(r.amount || 0), 0);
          const totalFsQty = Number(realFloorsheet?.totalQty || realFloorsheet?.totalQuantity) || fsRows.reduce((s, r) => s + Number(r.qty || r.quantity || 0), 0);
          const totalFsElements = Number(realFloorsheet?.totalTrades || realFloorsheet?.totalElements || fsRows.length);

          // Price vs Volume breakdown (from backend or computed from current rows)
          const priceVolList = (Array.isArray(realFloorsheet?.priceVolumeBreakdown) && realFloorsheet.priceVolumeBreakdown.length > 0)
            ? realFloorsheet.priceVolumeBreakdown
            : (() => {
                const pvMap = {};
                fsRows.forEach(r => {
                  const rt = Number(r.rate || 0);
                  const q = Number(r.qty || r.quantity || 0);
                  const a = Number(r.amount || (q * rt) || 0);
                  if (rt > 0 && q > 0) {
                    const k = rt.toFixed(2);
                    if (!pvMap[k]) pvMap[k] = { rate: rt, qty: 0, amount: 0, trades: 0 };
                    pvMap[k].qty += q;
                    pvMap[k].amount += a;
                    pvMap[k].trades += 1;
                  }
                });
                const totQ = Object.values(pvMap).reduce((s, x) => s + x.qty, 0) || 1;
                return Object.values(pvMap)
                  .map(x => ({ ...x, pct: +((x.qty / totQ) * 100).toFixed(2) }))
                  .sort((a, b) => b.rate - a.rate);
              })();

          const maxPriceVolQty = priceVolList.reduce((m, x) => Math.max(m, x.qty || 0), 0) || 1;

          // Bulk transactions list
          const bulkList = (Array.isArray(realFloorsheet?.bulkTransactions) && realFloorsheet.bulkTransactions.length > 0)
            ? realFloorsheet.bulkTransactions
            : [...fsRows].filter(r => Number(r.qty || 0) >= BULK_DEAL_MIN_QTY || Number(r.amount || 0) >= BULK_DEAL_MIN_AMOUNT).sort((a, b) => Number(b.amount || 0) - Number(a.amount || 0));

          const handleApplyFloorsheetFilter = () => {
            const b = floorsheetBuyerInput.trim();
            const s = floorsheetSellerInput.trim();
            setFloorsheetAppliedBuyer(b);
            setFloorsheetAppliedSeller(s);
            fetchFloorsheetData(1, { date: floorsheetDate, buyer: b, seller: s });
          };

          const handleResetFloorsheetFilter = () => {
            setFloorsheetDate('');
            setFloorsheetBuyerInput('');
            setFloorsheetSellerInput('');
            setFloorsheetAppliedBuyer('');
            setFloorsheetAppliedSeller('');
            fetchFloorsheetData(1, { date: '', buyer: '', seller: '' });
          };

          const handleQuickFloorsheetExport = async (fmt = 'csv') => {
            if (fsExporting) return;
            setFsExporting(true);
            setFsExportNotice('');
            try {
              const autoDataset =
                fmt === 'xls' ? 'all_in_one' :
                floorsheetSubTab === 'bulk' ? 'bulk' :
                floorsheetSubTab === 'price_volume' ? 'price_volume' :
                'transactions';
              const res = await exportStockFloorsheet({
                symbol: d.symbol,
                date: floorsheetDate || activeFsDate,
                days: 1,
                buyer: floorsheetAppliedBuyer || floorsheetBuyerInput.trim(),
                seller: floorsheetAppliedSeller || floorsheetSellerInput.trim(),
                dataset: autoDataset,
                format: fmt,
                fallbackRows: fsRows
              });
              setFsExportNotice(`Downloaded ${res.filename}`);
              setTimeout(() => setFsExportNotice(''), 4000);
            } catch (e) {
              setFsExportNotice('Export failed');
            } finally {
              setFsExporting(false);
            }
          };

          const handleCustomFloorsheetExport = async () => {
            if (fsExporting) return;
            setFsExporting(true);
            setFsExportNotice('');
            try {
              const res = await exportStockFloorsheet({
                symbol: d.symbol,
                date: fsExportDateMode === 'current' ? (floorsheetDate || activeFsDate) : '',
                days: fsExportDateMode === 'days' ? fsExportDays : 1,
                fromDate: fsExportDateMode === 'range' ? fsExportFromDate : '',
                toDate: fsExportDateMode === 'range' ? fsExportToDate : '',
                buyer: floorsheetAppliedBuyer || floorsheetBuyerInput.trim(),
                seller: floorsheetAppliedSeller || floorsheetSellerInput.trim(),
                broker: fsExportBrokerAny.trim(),
                dataset: fsExportDataset,
                format: fsExportFormat,
                fallbackRows: fsRows
              });
              setFsExportNotice(`Downloaded ${res.filename}`);
              setTimeout(() => setFsExportNotice(''), 4000);
            } catch (e) {
              setFsExportNotice('Export failed');
            } finally {
              setFsExporting(false);
            }
          };

          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: activeTab === 'depth_broker' ? 16 : 0 }}>
              {/* 1. Date Picker + Reset + Instant Download Row (Share Hub frame_009.jpg + Export Hub) */}
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap'
              }}>
                <div style={{
                  flex: 1,
                  minWidth: 190,
                  display: 'flex',
                  alignItems: 'center',
                }}>
                  <SessionDateDropdown
                    selectedSessionDate={floorsheetDate}
                    onSelectDate={(newDt) => {
                      setFloorsheetDate(newDt);
                      fetchFloorsheetData(1, { date: newDt, buyer: floorsheetAppliedBuyer, seller: floorsheetAppliedSeller });
                    }}
                    availableDates={fsAvailDates.length > 0 ? fsAvailDates : availableTradingDates}
                    latestLabel={`Select Date (${activeFsDate || 'Latest'})`}
                    style={{ width: '100%' }}
                    buttonStyle={{ width: '100%', justifyContent: 'space-between', padding: '8px 12px', fontSize: 13, borderRadius: 10 }}
                  />
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={handleResetFloorsheetFilter}
                    style={{
                      background: 'rgba(244, 63, 94, 0.14)',
                      border: '1px solid rgba(244, 63, 94, 0.35)',
                      borderRadius: 10,
                      padding: '8px 13px',
                      color: '#fb7185',
                      fontSize: 12.5,
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    Reset
                  </button>

                  <button
                    type="button"
                    disabled={floorsheetLoading}
                    onClick={() => fetchFloorsheetData(floorsheetPage, { refresh: true })}
                    title="Refresh floorsheet from live exchange feed"
                    style={{
                      background: 'rgba(56, 189, 248, 0.14)',
                      border: '1px solid rgba(56, 189, 248, 0.35)',
                      borderRadius: 10,
                      padding: '8px 13px',
                      color: '#38bdf8',
                      fontSize: 12.5,
                      fontWeight: 800,
                      cursor: floorsheetLoading ? 'wait' : 'pointer'
                    }}
                  >
                    ↻ Refresh
                  </button>

                  {/* Page Size Toggle: 50 | 100 | All */}
                  <div style={{ display: 'inline-flex', background: 'rgba(255,255,255,0.06)', borderRadius: 10, padding: 2, border: '1px solid rgba(255,255,255,0.1)' }}>
                    {[50, 100, 5000].map(sz => {
                      const isSelected = sz === 5000 ? (floorsheetPageSize >= 5000) : (floorsheetPageSize === sz);
                      const label = sz === 5000 ? 'All' : String(sz);
                      return (
                        <button
                          key={sz}
                          type="button"
                          onClick={() => {
                            setFloorsheetPageSize(sz);
                            fetchFloorsheetData(1, { size: sz });
                          }}
                          title={sz === 5000 ? 'View all floorsheet transactions for this session' : `View ${sz} transactions per page`}
                          style={{
                            background: isSelected ? '#0284c7' : 'transparent',
                            color: isSelected ? '#ffffff' : '#94a3b8',
                            border: 'none',
                            borderRadius: 8,
                            padding: '6px 11px',
                            fontSize: 12,
                            fontWeight: isSelected ? 900 : 700,
                            cursor: 'pointer'
                          }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Top Pagination Controls */}
                  {totalFsPages > 1 && (
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: 'rgba(255,255,255,0.04)', borderRadius: 10, padding: '3px 8px', border: '1px solid rgba(255,255,255,0.08)' }}>
                      <button
                        type="button"
                        disabled={floorsheetPage <= 1 || floorsheetLoading}
                        onClick={() => fetchFloorsheetData(Math.max(1, floorsheetPage - 1))}
                        style={{
                          background: 'rgba(255,255,255,0.08)',
                          border: 'none',
                          borderRadius: 6,
                          padding: '4px 8px',
                          color: floorsheetPage <= 1 ? '#475569' : '#ffffff',
                          fontWeight: 900,
                          cursor: floorsheetPage <= 1 ? 'not-allowed' : 'pointer'
                        }}
                      >
                        &lt;
                      </button>
                      <span style={{ fontSize: 12, fontWeight: 800, color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>
                        {floorsheetPage} / {totalFsPages}
                      </span>
                      <button
                        type="button"
                        disabled={floorsheetPage >= totalFsPages || floorsheetLoading}
                        onClick={() => fetchFloorsheetData(Math.min(totalFsPages, floorsheetPage + 1))}
                        style={{
                          background: 'rgba(255,255,255,0.08)',
                          border: 'none',
                          borderRadius: 6,
                          padding: '4px 8px',
                          color: floorsheetPage >= totalFsPages ? '#475569' : '#ffffff',
                          fontWeight: 900,
                          cursor: floorsheetPage >= totalFsPages ? 'not-allowed' : 'pointer'
                        }}
                      >
                        &gt;
                      </button>
                    </div>
                  )}

                  {/* 1-Click CSV Download */}
                  <button
                    type="button"
                    disabled={fsExporting}
                    onClick={() => handleQuickFloorsheetExport('csv')}
                    title="Download all matching floorsheet records as CSV"
                    style={{
                      background: 'rgba(16, 185, 129, 0.14)',
                      border: '1px solid rgba(16, 185, 129, 0.4)',
                      borderRadius: 10,
                      padding: '8px 11px',
                      color: '#34d399',
                      fontSize: 12,
                      fontWeight: 800,
                      cursor: fsExporting ? 'wait' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5
                    }}
                  >
                    <Download style={{ width: 13.5, height: 13.5 }} />
                    <span>CSV</span>
                  </button>

                  {/* 1-Click Multi-Sheet Excel (.xls) Download */}
                  <button
                    type="button"
                    disabled={fsExporting}
                    onClick={() => handleQuickFloorsheetExport('xls')}
                    title="Download multi-sheet Excel workbook (Transactions + Broker Summary + Date-Wise + Price/Vol + Bulk)"
                    style={{
                      background: 'rgba(56, 189, 248, 0.14)',
                      border: '1px solid rgba(56, 189, 248, 0.4)',
                      borderRadius: 10,
                      padding: '8px 11px',
                      color: '#38bdf8',
                      fontSize: 12,
                      fontWeight: 800,
                      cursor: fsExporting ? 'wait' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5
                    }}
                  >
                    <Download style={{ width: 13.5, height: 13.5 }} />
                    <span>Excel</span>
                  </button>

                  {/* Expandable Smart Export Hub Toggle */}
                  <button
                    type="button"
                    onClick={() => setShowFloorsheetExportHub(v => !v)}
                    style={{
                      background: showFloorsheetExportHub ? 'linear-gradient(135deg, #0284c7, #2563eb)' : '#1e293b',
                      border: '1px solid rgba(56, 189, 248, 0.35)',
                      borderRadius: 10,
                      padding: '8px 12px',
                      color: '#ffffff',
                      fontSize: 12,
                      fontWeight: 800,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5
                    }}
                  >
                    <Download style={{ width: 13.5, height: 13.5 }} />
                    <span>Custom Export {showFloorsheetExportHub ? '▴' : '▾'}</span>
                  </button>
                </div>
              </div>

              {fsExportNotice && (
                <div style={{
                  background: 'rgba(16, 185, 129, 0.12)',
                  border: '1px solid rgba(16, 185, 129, 0.35)',
                  borderRadius: 8,
                  padding: '6px 12px',
                  fontSize: 12,
                  fontWeight: 700,
                  color: '#34d399',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}>
                  <span>✓ {fsExportNotice}</span>
                  <span style={{ fontSize: 11, color: '#94a3b8' }}>Full unpaginated dataset</span>
                </div>
              )}

              {/* Expandable Smart Floorsheet & Broker Export Hub */}
              {showFloorsheetExportHub && (
                <div style={{
                  background: 'linear-gradient(145deg, #0f172a, #1e293b)',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  borderRadius: 14,
                  padding: '14px 16px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                  boxShadow: '0 8px 24px rgba(0,0,0,0.4)'
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <div style={{ fontSize: 13, fontWeight: 900, color: '#f8fafc', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Download style={{ width: 15, height: 15, color: '#38bdf8' }} />
                      <span>Smart Floorsheet & Broker Download Center ({d.symbol})</span>
                    </div>
                    <span style={{ fontSize: 11, color: '#94a3b8' }}>
                      Exports full unpaginated exchange records (Stock-wise • Date-wise • Broker-wise)
                    </span>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))', gap: 10 }}>
                    {/* 1. Dataset / Report Type */}
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 700, color: '#94a3b8', marginBottom: 4 }}>1. Report / Dataset Type</div>
                      <select
                        value={fsExportDataset}
                        onChange={e => setFsExportDataset(e.target.value)}
                        style={{
                          width: '100%',
                          background: '#0f172a',
                          border: '1px solid rgba(255,255,255,0.14)',
                          borderRadius: 8,
                          padding: '8px 10px',
                          color: '#f8fafc',
                          fontSize: 12,
                          fontWeight: 700,
                          outline: 'none'
                        }}
                      >
                        <option value="transactions">Full Floorsheet Transactions (Tick-by-Tick)</option>
                        <option value="broker_summary">Broker-Wise Buy / Sell / Hold Summary</option>
                        <option value="date_wise_brokers">Date-Wise Broker Buying & Selling Matrix</option>
                        <option value="bulk">Bulk / Block Deals Only (≥200 Qty / ≥Rs 1L)</option>
                        <option value="price_volume">Price vs Volume Profile (VAP)</option>
                        <option value="self_matched">Self-Matched (Cross / Wash) Trades Only</option>
                        <option value="all_in_one">All-in-One Multi-Sheet Workbook (.xls)</option>
                      </select>
                    </div>

                    {/* 2. Date / Timeframe Scope */}
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 700, color: '#94a3b8', marginBottom: 4 }}>2. Date / Horizon Scope</div>
                      <select
                        value={fsExportDateMode}
                        onChange={e => setFsExportDateMode(e.target.value)}
                        style={{
                          width: '100%',
                          background: '#0f172a',
                          border: '1px solid rgba(255,255,255,0.14)',
                          borderRadius: 8,
                          padding: '8px 10px',
                          color: '#f8fafc',
                          fontSize: 12,
                          fontWeight: 700,
                          outline: 'none'
                        }}
                      >
                        <option value="current">Selected Session Date ({floorsheetDate || activeFsDate || 'Latest'})</option>
                        <option value="days">Multi-Day Trading Sessions (3D / 7D / 15D / 30D)</option>
                        <option value="range">Custom Date Range (From → To)</option>
                      </select>
                    </div>

                    {/* Conditional Multi-Day or Custom Range Controls */}
                    {fsExportDateMode === 'days' && (
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: '#94a3b8', marginBottom: 4 }}>Sessions Count</div>
                        <div style={{ display: 'flex', gap: 4 }}>
                          {[3, 7, 15, 30].map(n => (
                            <button
                              key={n}
                              type="button"
                              onClick={() => setFsExportDays(n)}
                              style={{
                                flex: 1,
                                padding: '7px 6px',
                                borderRadius: 7,
                                border: fsExportDays === n ? '1px solid #38bdf8' : '1px solid rgba(255,255,255,0.1)',
                                background: fsExportDays === n ? 'rgba(56, 189, 248, 0.2)' : '#0f172a',
                                color: fsExportDays === n ? '#38bdf8' : '#cbd5e1',
                                fontSize: 11.5,
                                fontWeight: 800,
                                cursor: 'pointer'
                              }}
                            >
                              {n}D
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {fsExportDateMode === 'range' && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                        <div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#94a3b8', marginBottom: 4 }}>From Date</div>
                          <SessionDateDropdown
                            selectedSessionDate={fsExportFromDate}
                            onSelectDate={setFsExportFromDate}
                            availableDates={availableTradingDates}
                            latestLabel="Select From Date"
                            style={{ width: '100%' }}
                            buttonStyle={{ width: '100%', justifyContent: 'space-between', padding: '7px 8px', fontSize: 11.5 }}
                          />
                        </div>
                        <div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: '#94a3b8', marginBottom: 4 }}>To Date</div>
                          <SessionDateDropdown
                            selectedSessionDate={fsExportToDate}
                            onSelectDate={setFsExportToDate}
                            availableDates={availableTradingDates}
                            latestLabel="Select To Date"
                            style={{ width: '100%' }}
                            buttonStyle={{ width: '100%', justifyContent: 'space-between', padding: '7px 8px', fontSize: 11.5 }}
                          />
                        </div>
                      </div>
                    )}

                    {/* 3. Any-Side Broker Filter */}
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 700, color: '#94a3b8', marginBottom: 4 }}>3. Specific Broker # (Buyer OR Seller)</div>
                      <input
                        type="text"
                        placeholder="e.g. 58 (optional, leaves all if empty)"
                        value={fsExportBrokerAny}
                        onChange={e => setFsExportBrokerAny(e.target.value)}
                        style={{
                          width: '100%',
                          background: '#0f172a',
                          border: '1px solid rgba(255,255,255,0.14)',
                          borderRadius: 8,
                          padding: '8px 10px',
                          color: '#f8fafc',
                          fontSize: 12,
                          outline: 'none'
                        }}
                      />
                    </div>

                    {/* 4. Output Format */}
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 700, color: '#94a3b8', marginBottom: 4 }}>4. File Format</div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        {[
                          { id: 'csv', label: 'CSV (.csv)' },
                          { id: 'xls', label: 'Excel (.xls)' },
                          { id: 'json', label: 'JSON' }
                        ].map(fmtItem => (
                          <button
                            key={fmtItem.id}
                            type="button"
                            onClick={() => setFsExportFormat(fmtItem.id)}
                            style={{
                              flex: 1,
                              padding: '7px 8px',
                              borderRadius: 8,
                              border: fsExportFormat === fmtItem.id ? '1px solid #10b981' : '1px solid rgba(255,255,255,0.1)',
                              background: fsExportFormat === fmtItem.id ? 'rgba(16, 185, 129, 0.18)' : '#0f172a',
                              color: fsExportFormat === fmtItem.id ? '#34d399' : '#cbd5e1',
                              fontSize: 11.5,
                              fontWeight: 800,
                              cursor: 'pointer'
                            }}
                          >
                            {fmtItem.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, alignItems: 'center', paddingTop: 4 }}>
                    <button
                      type="button"
                      disabled={fsExporting}
                      onClick={handleCustomFloorsheetExport}
                      style={{
                        background: 'linear-gradient(135deg, #059669, #0284c7)',
                        border: 'none',
                        borderRadius: 10,
                        padding: '9px 18px',
                        color: '#ffffff',
                        fontSize: 12.5,
                        fontWeight: 900,
                        cursor: fsExporting ? 'wait' : 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        boxShadow: '0 4px 12px rgba(2, 132, 199, 0.35)'
                      }}
                    >
                      <Download style={{ width: 14, height: 14 }} />
                      <span>{fsExporting ? 'Preparing Full Export...' : `Download ${d.symbol} Report (.${fsExportDataset === 'all_in_one' ? 'xls' : fsExportFormat})`}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* 2. Buyer Broker | Seller Broker | FILTER Row (Share Hub frame_009.jpg) */}
              {floorsheetSubTab === 'floorsheet' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8, alignItems: 'center' }}>
                  <input
                    type="text"
                    placeholder="Buyer Broker"
                    value={floorsheetBuyerInput}
                    onChange={e => setFloorsheetBuyerInput(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') handleApplyFloorsheetFilter(); }}
                    style={{
                      background: '#111827',
                      border: '1px solid rgba(255,255,255,0.1)',
                      borderRadius: 10,
                      padding: '10px 12px',
                      color: '#ffffff',
                      fontSize: 13,
                      outline: 'none',
                      width: '100%'
                    }}
                  />
                  <input
                    type="text"
                    placeholder="Seller Broker"
                    value={floorsheetSellerInput}
                    onChange={e => setFloorsheetSellerInput(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') handleApplyFloorsheetFilter(); }}
                    style={{
                      background: '#111827',
                      border: '1px solid rgba(255,255,255,0.1)',
                      borderRadius: 10,
                      padding: '10px 12px',
                      color: '#ffffff',
                      fontSize: 13,
                      outline: 'none',
                      width: '100%'
                    }}
                  />
                  <button
                    type="button"
                    onClick={handleApplyFloorsheetFilter}
                    style={{
                      background: '#15803d',
                      border: '1px solid rgba(34, 197, 94, 0.4)',
                      borderRadius: 10,
                      padding: '10px 18px',
                      color: '#ffffff',
                      fontSize: 13,
                      fontWeight: 900,
                      letterSpacing: '0.03em',
                      cursor: 'pointer'
                    }}
                  >
                    FILTER
                  </button>
                </div>
              )}

              {/* 3. Main Sub-Tab Content Area */}
              {floorsheetSubTab === 'floorsheet' && (
                <div style={{
                  background: '#111827',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: 14,
                  overflow: 'hidden'
                }}>
                  <div style={{ overflowX: 'auto', maxHeight: '56vh', overflowY: 'auto' }}>
                    <table style={{ width: '100%', fontSize: 12.5, borderCollapse: 'collapse' }}>
                      <thead>
                        <tr style={{ background: '#1e293b', color: '#94a3b8', position: 'sticky', top: 0, zIndex: 1 }}>
                          <th style={{ padding: '10px 10px', textAlign: 'left', fontWeight: 800 }}>SYM</th>
                          <th style={{ padding: '10px 6px', textAlign: 'center', fontWeight: 800 }}>BB</th>
                          <th style={{ padding: '10px 6px', textAlign: 'center', fontWeight: 800 }}>SB</th>
                          <th style={{ padding: '10px 8px', textAlign: 'right', fontWeight: 800 }}>QTY</th>
                          <th style={{ padding: '10px 8px', textAlign: 'right', fontWeight: 800 }}>RATE</th>
                          <th style={{ padding: '10px 10px', textAlign: 'right', fontWeight: 800 }}>AMOUNT</th>
                        </tr>
                      </thead>
                      <tbody>
                        {fsRows.length === 0 ? (
                          <tr>
                            <td colSpan={6} style={{ padding: '32px 16px', textAlign: 'center', color: '#94a3b8' }}>
                              {floorsheetLoading ? 'Loading floorsheet transactions...' : 'No floorsheet transactions found for current filter.'}
                            </td>
                          </tr>
                        ) : (
                          fsRows.map((r, idx) => (
                            <tr
                              key={r.contractId || r.id || idx}
                              style={{
                                borderBottom: '1px solid rgba(255,255,255,0.05)',
                                background: idx % 2 === 0 ? 'rgba(56, 189, 248, 0.03)' : 'transparent'
                              }}
                            >
                              <td style={{ padding: '9px 10px', fontWeight: 800, color: '#f8fafc', fontFamily: 'var(--font-mono)' }}>
                                {r.symbol || r.stockSymbol || d.symbol}
                              </td>
                              <td
                                title={r.buyerBrokerName || (r.buyerBroker ? getBrokerName(r.buyerBroker) : '')}
                                style={{ padding: '9px 6px', textAlign: 'center', color: '#10b981', fontWeight: 800, fontFamily: 'var(--font-mono)' }}
                              >
                                {r.buyerBroker || r.buyer || r.buyerMemberId || r.buyerBrokerCode || '–'}
                              </td>
                              <td
                                title={r.sellerBrokerName || (r.sellerBroker ? getBrokerName(r.sellerBroker) : '')}
                                style={{ padding: '9px 6px', textAlign: 'center', color: '#f43f5e', fontWeight: 800, fontFamily: 'var(--font-mono)' }}
                              >
                                {r.sellerBroker || r.seller || r.sellerMemberId || r.sellerBrokerCode || '–'}
                              </td>
                              <td style={{ padding: '9px 8px', textAlign: 'right', fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                                {Number(r.qty || r.quantity || 0).toLocaleString()}
                              </td>
                              <td style={{ padding: '9px 8px', textAlign: 'right', fontWeight: 800, color: '#e2e8f0', fontFamily: 'var(--font-mono)' }}>
                                {Number(r.rate || 0).toFixed(1)}
                              </td>
                              <td style={{ padding: '9px 10px', textAlign: 'right', fontWeight: 700, color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>
                                {Number(r.amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 2 })}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Sub-Tab 2: Bulk Txns (Share Hub frame_014.jpg) */}
              {floorsheetSubTab === 'bulk' && (
                <div style={{
                  background: '#111827',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: 14,
                  overflow: 'hidden'
                }}>
                  <div style={{ padding: '10px 14px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: 13.5, fontWeight: 800, color: '#ffffff' }}>
                      🐋 Bulk Transactions ({bulkList.length} Block Deals)
                    </span>
                    {activeFsDate && (
                      <span style={{ fontSize: 12, color: '#38bdf8', fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
                        {activeFsDate}
                      </span>
                    )}
                  </div>
                  <div style={{ overflowX: 'auto', maxHeight: '56vh', overflowY: 'auto' }}>
                    <table style={{ width: '100%', fontSize: 12.5, borderCollapse: 'collapse' }}>
                      <thead>
                        <tr style={{ background: '#1e293b', color: '#94a3b8', position: 'sticky', top: 0, zIndex: 1 }}>
                          <th style={{ padding: '10px', textAlign: 'left' }}>SYM</th>
                          <th style={{ padding: '10px 6px', textAlign: 'center' }}>BB</th>
                          <th style={{ padding: '10px 6px', textAlign: 'center' }}>SB</th>
                          <th style={{ padding: '10px 8px', textAlign: 'right' }}>QTY</th>
                          <th style={{ padding: '10px 8px', textAlign: 'right' }}>RATE</th>
                          <th style={{ padding: '10px', textAlign: 'right' }}>AMOUNT</th>
                        </tr>
                      </thead>
                      <tbody>
                        {bulkList.length === 0 ? (
                          <tr>
                            <td colSpan={6} style={{ padding: '28px 16px', textAlign: 'center', color: '#94a3b8' }}>
                              No bulk block transactions (≥ 500 kitta or ≥ Rs 2.5L) recorded in this session.
                            </td>
                          </tr>
                        ) : (
                          bulkList.map((r, idx) => (
                            <tr key={idx} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', background: idx % 2 === 0 ? 'rgba(16, 185, 129, 0.04)' : 'transparent' }}>
                              <td style={{ padding: '9px 10px', fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>{r.symbol || d.symbol}</td>
                              <td style={{ padding: '9px 6px', textAlign: 'center', color: '#10b981', fontWeight: 800, fontFamily: 'var(--font-mono)' }}>{r.buyerBroker || r.buyer}</td>
                              <td style={{ padding: '9px 6px', textAlign: 'center', color: '#f43f5e', fontWeight: 800, fontFamily: 'var(--font-mono)' }}>{r.sellerBroker || r.seller}</td>
                              <td style={{ padding: '9px 8px', textAlign: 'right', fontWeight: 900, color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>{Number(r.qty || 0).toLocaleString()}</td>
                              <td style={{ padding: '9px 8px', textAlign: 'right', color: '#ffffff', fontFamily: 'var(--font-mono)' }}>{Number(r.rate || 0).toFixed(1)}</td>
                              <td style={{ padding: '9px 10px', textAlign: 'right', fontWeight: 800, color: '#10b981', fontFamily: 'var(--font-mono)' }}>
                                {Number(r.amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 2 })}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Sub-Tab 3: Price vs Volume (Share Hub frame_015.jpg–frame_017.jpg) */}
              {floorsheetSubTab === 'price_volume' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {/* Volume Traded at Different Price Horizontal Bar Chart */}
                  <div style={{
                    background: '#111827',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: 14,
                    padding: '14px 16px'
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                      <span style={{ fontSize: 14, fontWeight: 800, color: '#ffffff' }}>
                        Volume Traded at Different Price
                      </span>
                      {activeFsDate && (
                        <span style={{ fontSize: 12, color: '#94a3b8', fontFamily: 'var(--font-mono)' }}>
                          {activeFsDate}
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 260, overflowY: 'auto', paddingRight: 4 }}>
                      {priceVolList.map((pv, i) => {
                        const barPct = Math.max(4, Math.round((pv.qty / maxPriceVolQty) * 100));
                        return (
                          <div key={i} style={{ display: 'grid', gridTemplateColumns: '64px 1fr 74px', alignItems: 'center', gap: 8, fontSize: 11.5 }}>
                            <span style={{ color: '#cbd5e1', fontWeight: 700, fontFamily: 'var(--font-mono)', textAlign: 'right' }}>
                              {Number(pv.rate).toFixed(2)}
                            </span>
                            <div style={{ height: 14, background: 'rgba(255,255,255,0.05)', borderRadius: 4, overflow: 'hidden' }}>
                              <div style={{ width: `${barPct}%`, height: '100%', background: '#0284c7', borderRadius: 4 }} />
                            </div>
                            <span style={{ color: '#38bdf8', fontWeight: 800, fontFamily: 'var(--font-mono)', textAlign: 'right' }}>
                              {Number(pv.qty).toLocaleString()}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Price vs Traded Quantity Table */}
                  <div style={{
                    background: '#111827',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: 14,
                    overflow: 'hidden'
                  }}>
                    <table style={{ width: '100%', fontSize: 12.5, borderCollapse: 'collapse' }}>
                      <thead>
                        <tr style={{ background: '#1e293b', color: '#94a3b8' }}>
                          <th style={{ padding: '10px 12px', textAlign: 'left' }}>PRICE</th>
                          <th style={{ padding: '10px 12px', textAlign: 'center' }}>TRADES</th>
                          <th style={{ padding: '10px 12px', textAlign: 'right' }}>TRADED QUANTITY</th>
                          <th style={{ padding: '10px 12px', textAlign: 'right' }}>SHARE %</th>
                        </tr>
                      </thead>
                      <tbody>
                        {priceVolList.map((pv, idx) => (
                          <tr key={idx} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', background: idx % 2 === 0 ? 'rgba(56, 189, 248, 0.03)' : 'transparent' }}>
                            <td style={{ padding: '9px 12px', fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                              {Number(pv.rate).toFixed(2)}
                            </td>
                            <td style={{ padding: '9px 12px', textAlign: 'center', color: '#94a3b8', fontFamily: 'var(--font-mono)' }}>
                              {pv.trades}
                            </td>
                            <td style={{ padding: '9px 12px', textAlign: 'right', fontWeight: 800, color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>
                              {Number(pv.qty).toLocaleString()}
                            </td>
                            <td style={{ padding: '9px 12px', textAlign: 'right', color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>
                              {Number(pv.pct !== undefined ? pv.pct : (pv.pctQty !== undefined ? pv.pctQty : (totalFsQty > 0 ? (pv.qty / totalFsQty) * 100 : 0))).toFixed(2)}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* 4. Share Hub Sticky Summary & Pagination Bar (Total Amount | Total Quantity | < > (1/54)) */}
              <div style={{
                background: '#1e293b',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                borderRadius: 12,
                padding: '10px 14px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 10
              }}>
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                    Total Amount: Rs. {totalFsAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#cbd5e1', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                    {realFloorsheet?.isUnavailable ? (
                      <span style={{ color: '#f59e0b' }}>
                        ⚠️ No floorsheet data recorded for session {activeFsDate || 'selected date'}.
                      </span>
                    ) : (
                      <>
                        Total Quantity: {totalFsQty.toLocaleString()} • Total Trades: {totalFsElements.toLocaleString()}
                        <span style={{ color: '#10b981', marginLeft: 8 }}>
                          • {floorsheetPageSize >= 5000 ? `Showing All ${fsRows.length} trades` : `Showing Page ${floorsheetPage} of ${totalFsPages} (${fsRows.length} trades)`}
                        </span>
                        {activeFsDate ? <span style={{ color: '#38bdf8', marginLeft: 8 }}>• {activeFsDate}</span> : null}
                      </>
                    )}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    disabled={floorsheetPage <= 1 || floorsheetLoading}
                    onClick={() => fetchFloorsheetData(Math.max(1, floorsheetPage - 1))}
                    style={{
                      background: 'rgba(255,255,255,0.08)',
                      border: '1px solid rgba(255,255,255,0.12)',
                      borderRadius: 8,
                      padding: '5px 10px',
                      color: floorsheetPage <= 1 ? '#475569' : '#ffffff',
                      fontWeight: 900,
                      cursor: floorsheetPage <= 1 ? 'not-allowed' : 'pointer'
                    }}
                  >
                    &lt;
                  </button>
                  <button
                    type="button"
                    disabled={floorsheetPage >= totalFsPages || floorsheetLoading}
                    onClick={() => fetchFloorsheetData(Math.min(totalFsPages, floorsheetPage + 1))}
                    style={{
                      background: 'rgba(255,255,255,0.08)',
                      border: '1px solid rgba(255,255,255,0.12)',
                      borderRadius: 8,
                      padding: '5px 10px',
                      color: floorsheetPage >= totalFsPages ? '#475569' : '#ffffff',
                      fontWeight: 900,
                      cursor: floorsheetPage >= totalFsPages ? 'not-allowed' : 'pointer'
                    }}
                  >
                    &gt;
                  </button>
                  <span style={{ fontSize: 12.5, fontWeight: 800, color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>
                    ({floorsheetPage}/{totalFsPages})
                  </span>
                </div>
              </div>

              {/* 5. Share Hub Bottom Sub-Tab Bar: Floorsheet | Bulk Txns | Price vs Volume */}
              <div style={{
                background: '#111827',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                borderRadius: 14,
                padding: 5,
                display: 'flex',
                gap: 6
              }}>
                {[
                  { id: 'floorsheet', label: 'Floorsheet' },
                  { id: 'bulk', label: 'Bulk Txns' },
                  { id: 'price_volume', label: 'Price vs Volume' }
                ].map(st => {
                  const active = floorsheetSubTab === st.id;
                  return (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setFloorsheetSubTab(st.id)}
                      style={{
                        flex: 1,
                        padding: '9px 12px',
                        borderRadius: 10,
                        border: 'none',
                        background: active ? '#0284c7' : 'transparent',
                        color: active ? '#ffffff' : '#94a3b8',
                        fontSize: 12.5,
                        fontWeight: 800,
                        cursor: 'pointer',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      {st.label}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {/* ════ TAB 3B: VOLUME PROFILE & POINT OF CONTROL (POC) ════ */}
        {activeTab === 'volume_profile' && (
          <div style={{ background: '#111827', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 16, padding: '16px 18px', boxShadow: '0 2px 8px rgba(0,0,0,0.3)', marginBottom: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 900, color: '#ffffff', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span>Volume Profile & Point of Control (POC)</span>
                  <span style={{ fontSize: 11, fontWeight: 800, padding: '3px 8px', borderRadius: 6, background: 'rgba(245, 158, 11, 0.15)', color: '#f59e0b', border: '1px solid rgba(245, 158, 11, 0.3)' }}>
                    Price-by-Volume Distribution (5D)
                  </span>
                </div>
                <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>
                  Horizontal liquidity distribution across trade rates with buyer/seller aggressor splits
                </div>
              </div>
            </div>
            <div style={{ minHeight: 320 }}>
              <Suspense fallback={<div style={{ padding: 24, textAlign: 'center', color: '#94a3b8', fontSize: 12 }}>Loading telemetry hub…</div>}>
                <StockInformationHubModal
                  key={`hub-${d.symbol}`}
                  symbol={d.symbol}
                  initialTab="VOLUME_PROFILE"
                  selectedScrip={d}
                  quoteData={d}
                  historicalCandles={realPriceHistory || history || []}
                  ledgerTelemetry={ledgerTelemetry}
                  rawFloorsheetContracts={realFloorsheet?.rows || []}
                  liveDepth={marketDepth}
                  broker5DPayload={realBrokerAnalysis}
                  rawFundamentals={rawFundamentalsForHub}
                  corporateActions={liveDetail?.corporateActions || []}
                  peerStocks={allStocks || peerStocks || []}
                  selectedDate={brokerDate || modalSessionDate}
                />
              </Suspense>
            </div>
          </div>
        )}

        {/* ════ TAB 4: BROKER ANALYSIS (Share Hub APK Video Parity + Date-Wise Buying/Selling) ════ */}
        {(activeTab === 'broker_analysis' || activeTab === 'depth_broker') && (
          <CardLocalErrorBoundary>
            <div>
              {/* ── Share Hub Parity: Interactive Broker Cards, Top Holdings/Buyers/Sellers Chart & Date-Wise Flow ── */}
              <div style={{ marginBottom: 16 }}>
                <CardLocalErrorBoundary>
                  <Suspense fallback={<div style={{ padding: 24, textAlign: 'center', color: '#94a3b8', fontSize: 12 }}>Loading broker analysis…</div>}>
                    <StockBrokerAnalysisTab
                      key={`broker-${d.symbol}`}
                      brokerData={realBrokerAnalysis}
                      allTimeHoldingData={allTimeBrokerAnalysis}
                      floorsheetData={realFloorsheet}
                      symbol={d.symbol}
                      ltp={d.ltp}
                      selectedDays={brokerDays}
                      selectedDate={brokerDate}
                      onDaysChange={handleBrokerDaysChange}
                      onDateChange={handleBrokerDateChange}
                      loading={brokerAnalysisLoading}
                      availableDates={availableTradingDates}
                    />
                  </Suspense>
                </CardLocalErrorBoundary>
              </div>

              {/* ── Drabyashree Pro Analytics: Aggressive Holding & Broker Dominance Suite ── */}
              <CardLocalErrorBoundary>
                <StockYanAnalyticsCard
                  stock={d}
                  history={adjustedPriceHistory && adjustedPriceHistory.length > 0 ? adjustedPriceHistory : (realPriceHistory && realPriceHistory.length > 0 ? realPriceHistory : (history || []))}
                  brokerData={realBrokerAnalysis}
                  floorsheet={realFloorsheet}
                />
              </CardLocalErrorBoundary>

              {/* Multi-Session Broker Accumulation / Distribution Footprint */}
              {multiSessionFootprint && (
                <CardLocalErrorBoundary>
                  <BrokerFootprintCard footprint={multiSessionFootprint} />
                </CardLocalErrorBoundary>
              )}

              {/* Broker Daily Institutional Flow Tracker */}
              <div style={{ background: '#151922', border: '1px solid rgba(99, 102, 241, 0.3)', borderRadius: 14, padding: 14, marginBottom: 16 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff' }}>
                    🤝 Institutional Net Broker Flow (Recent Sessions)
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--primary-light)', fontWeight: 700 }}>
                    Verified Exchange Flow
                  </span>
                </div>

                {Array.isArray(broker12M) && broker12M.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {broker12M.slice(0, 8).map((b, idx) => (
                      <div
                        key={idx}
                        onClick={() => handleBrokerDateChange(b.date)}
                        style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 10px', background: 'rgba(255,255,255,0.02)', borderRadius: 8, fontSize: 12, alignItems: 'center', cursor: 'pointer' }}
                      >
                        <span style={{ fontWeight: 800, color: '#ffffff' }}>{b.date || `Session ${idx + 1}`}</span>
                        <span style={{ color: (b.netFlow || 0) >= 0 ? 'var(--bull)' : '#F43F5E', fontWeight: 800 }}>
                          {(b.netFlow || 0) >= 0 ? '+' : ''}{(Number(b.netFlow) || 0).toLocaleString()} Net Qty
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ padding: '16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                    {brokerAnalysisLoading ? 'Loading institutional broker flow...' : 'No historical broker net flow records available for this stock.'}
                  </div>
                )}
              </div>
            </div>
          </CardLocalErrorBoundary>
        )}

        {/* ════ TAB 5: PRICE HISTORY (Share Hub Parity with Date Filter & Colored Rows) ════ */}
        {activeTab === 'history' && (
          <div>
            {/* Today / Latest Session Closing Detail Card */}
            {(() => {
              const latestHistCandle = (Array.isArray(realPriceHistory) && realPriceHistory.length > 0)
                ? realPriceHistory[realPriceHistory.length - 1]
                : null;
              const hasNewerHist = !isModalLive && latestHistCandle?.date && (!d.businessDate || String(latestHistCandle.date) > String(d.businessDate).slice(0, 10));
              const dispDate = hasNewerHist ? latestHistCandle.date : (d.businessDate || d.date || getLatestTradingDateStr());
              const dispLtp = hasNewerHist ? Number(latestHistCandle.close || d.ltp) : Number(d.ltp || 0);
              const dispChange = hasNewerHist ? Number(latestHistCandle.change !== undefined ? latestHistCandle.change : d.change) : Number(d.change || 0);
              const dispPChange = hasNewerHist ? Number(latestHistCandle.pChange !== undefined ? latestHistCandle.pChange : d.pChange) : Number(d.pChange || 0);
              const dispOpen = hasNewerHist ? Number(latestHistCandle.open || d.open || dispLtp) : Number(d.open || d.ltp);
              const dispHigh = hasNewerHist ? Number(latestHistCandle.high || d.high || dispLtp) : Number(d.high || d.ltp);
              const dispLow = hasNewerHist ? Number(latestHistCandle.low || d.low || dispLtp) : Number(d.low || d.ltp);
              const dispVolume = hasNewerHist ? Number(latestHistCandle.volume || d.volume || d.totalTradedQuantity || 0) : Number(d.volume || d.totalTradedQuantity || 0);

              return (
                <div style={{
                  background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.12), rgba(21, 25, 34, 0.95))',
                  border: '1px solid rgba(16, 185, 129, 0.35)',
                  borderRadius: 14,
                  padding: '12px 14px',
                  marginBottom: 14
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 13, fontWeight: 900, color: '#ffffff' }}>
                        📊 Latest / Today Closing Detail
                      </span>
                      <span style={{ fontSize: 12, background: '#10B981', color: '#000000', padding: '1px 6px', borderRadius: 4, fontWeight: 800 }}>
                        LATEST CLOSE
                      </span>
                    </div>
                    <div style={{ fontSize: 12, color: 'rgba(255, 255, 255, 0.7)', fontWeight: 700 }}>
                      {dispDate}
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, textAlign: 'center' }}>
                    <div style={{ padding: '6px 8px', background: 'rgba(255,255,255,0.03)', borderRadius: 8 }}>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Close (LTP)</div>
                      <div style={{ fontSize: 14, fontWeight: 900, color: dispPChange >= 0 ? 'var(--bull)' : '#F43F5E', marginTop: 2 }}>
                        Rs. {fmt(dispLtp)}
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 700, color: dispPChange >= 0 ? 'var(--bull)' : '#F43F5E' }}>
                        {dispPChange >= 0 ? '+' : ''}{dispPChange.toFixed(2)}%
                      </div>
                    </div>
                    <div style={{ padding: '6px 8px', background: 'rgba(255,255,255,0.03)', borderRadius: 8 }}>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Open</div>
                      <div style={{ fontSize: 13, fontWeight: 800, color: '#ffffff', marginTop: 2 }}>
                        Rs. {fmt(dispOpen)}
                      </div>
                    </div>
                    <div style={{ padding: '6px 8px', background: 'rgba(255,255,255,0.03)', borderRadius: 8 }}>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>High / Low</div>
                      <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--bull)', marginTop: 2 }}>
                        H: {fmt(dispHigh)}
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 800, color: '#F43F5E' }}>
                        L: {fmt(dispLow)}
                      </div>
                    </div>
                    <div style={{ padding: '6px 8px', background: 'rgba(255,255,255,0.03)', borderRadius: 8 }}>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Volume</div>
                      <div style={{ fontSize: 13, fontWeight: 800, color: '#ffffff', marginTop: 2 }}>
                        {dispVolume.toLocaleString()}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        Qty Traded
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* 1-Year Summary Card */}
            <div style={{ background: '#151922', border: '1px solid rgba(255, 255, 255, 0.07)', borderRadius: 14, padding: 14, marginBottom: 14 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, textAlign: 'center' }}>
                <div style={{ padding: 8, background: 'rgba(255,255,255,0.025)', borderRadius: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>1Y Return (Adj)</div>
                  {(() => {
                    const yr = performanceValues[5];
                    return <div style={{ fontSize: 13, fontWeight: 900, color: yr ? (yr.bull ? 'var(--bull)' : '#F43F5E') : 'var(--bull)' }}>
                      {yr ? yr.val : '—'}
                      {yr?.isReal && <span style={{ fontSize: 12, display: 'block', color: '#10B981', fontWeight: 700 }}>● Live</span>}
                    </div>;
                  })()}
                </div>
                <div style={{ padding: 8, background: 'rgba(255,255,255,0.025)', borderRadius: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>52W High</div>
                  <div style={{ fontSize: 13, fontWeight: 900, color: 'var(--bull)' }}>Rs {fmt(d.high52w || null)}</div>
                </div>
                <div style={{ padding: 8, background: 'rgba(255,255,255,0.025)', borderRadius: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>52W Low</div>
                  <div style={{ fontSize: 13, fontWeight: 900, color: '#F43F5E' }}>Rs {fmt(d.low52w || null)}</div>
                </div>
                <div style={{ padding: 8, background: 'rgba(255,255,255,0.025)', borderRadius: 8 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>200 SMA (Adj)</div>
                  <div style={{ fontSize: 13, fontWeight: 900, color: '#a855f7' }}>Rs {fmt(history12M[history12M.length - 1]?.sma200 || null)}</div>
                </div>

              </div>
            </div>

            {/* Share Hub Select Date + Reset & Timeframe selector chips (frame_025.jpg) */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
              <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
                {['1M', '3M', '6M', '1Y', '2Y', 'All'].map(tf => (
                  <button
                    key={tf}
                    onClick={() => {
                      setHistoryTimeframe(tf);
                      setHistoryFilterDate('');
                      if ((tf === '2Y' || tf === 'All') && d?.symbol && (!realPriceHistory || realPriceHistory.length < 400)) {
                        const reqSym = d.symbol;
                        const hSeq = ++historySeqRef.current;
                        fetchRealPriceHistory(reqSym, tf === '2Y' ? 730 : 3650).then(fullHist => {
                          if (historySeqRef.current === hSeq && Array.isArray(fullHist) && fullHist.length > 0) {
                            setRealPriceHistory(fullHist);
                          }
                        }).catch(() => {});
                      }
                    }}
                    style={{
                      background: historyTimeframe === tf && !historyFilterDate ? 'var(--primary)' : 'rgba(255,255,255,0.05)',
                      color: historyTimeframe === tf && !historyFilterDate ? '#ffffff' : 'rgba(255,255,255,0.7)',
                      border: historyTimeframe === tf && !historyFilterDate ? '1px solid var(--primary)' : '1px solid rgba(255,255,255,0.08)',
                      borderRadius: 8, padding: '5px 12px', fontSize: 12, fontWeight: 800, cursor: 'pointer',
                      boxShadow: historyTimeframe === tf && !historyFilterDate ? '0 0 12px rgba(79,70,229,0.35)' : 'none',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    {tf}
                  </button>
                ))}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <SessionDateDropdown
                  selectedSessionDate={historyFilterDate}
                  onSelectDate={(newDt) => setHistoryFilterDate(newDt)}
                  availableDates={availableTradingDates.length > 0 ? availableTradingDates : (Array.isArray(realPriceHistory) ? realPriceHistory.map(h => h.date).filter(Boolean) : [])}
                  latestLabel="Filter by Session Date"
                />
                <button
                  type="button"
                  onClick={() => exportStockPriceHistory({
                    symbol: d.symbol,
                    historyRows: history12M,
                    timeframe: historyTimeframe,
                    filterDate: historyFilterDate,
                    format: 'csv'
                  })}
                  title="Download Price History as CSV"
                  style={{
                    background: 'rgba(16, 185, 129, 0.14)',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    borderRadius: 8,
                    padding: '5px 10px',
                    color: '#34d399',
                    fontSize: 11.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4
                  }}
                >
                  <Download style={{ width: 12.5, height: 12.5 }} />
                  <span>CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => exportStockPriceHistory({
                    symbol: d.symbol,
                    historyRows: history12M,
                    timeframe: historyTimeframe,
                    filterDate: historyFilterDate,
                    format: 'xls'
                  })}
                  title="Download Price History as Excel (.xls)"
                  style={{
                    background: 'rgba(56, 189, 248, 0.14)',
                    border: '1px solid rgba(56, 189, 248, 0.35)',
                    borderRadius: 8,
                    padding: '5px 10px',
                    color: '#38bdf8',
                    fontSize: 11.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4
                  }}
                >
                  <Download style={{ width: 12.5, height: 12.5 }} />
                  <span>Excel</span>
                </button>
              </div>
            </div>

            {/* Daily OHLCV Table (Share Hub Colored Rows Parity) */}
            <div style={{ background: '#151922', border: '1px solid rgba(255, 255, 255, 0.07)', borderRadius: 14, overflow: 'hidden', maxHeight: '70vh', overflowY: 'auto' }}>
              <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ background: 'rgba(255,255,255,0.04)', color: 'var(--text-muted)', position: 'sticky', top: 0, zIndex: 1 }}>
                    <th style={{ padding: '10px 8px', textAlign: 'left', background: '#151922' }}>DATE</th>
                    <th style={{ padding: '10px 6px', textAlign: 'right', background: '#151922' }}>OPEN</th>
                    <th style={{ padding: '10px 6px', textAlign: 'right', background: '#151922' }}>HIGH</th>
                    <th style={{ padding: '10px 6px', textAlign: 'right', background: '#151922' }}>LOW</th>
                    <th style={{ padding: '10px 8px', textAlign: 'right', background: '#151922' }}>CLOSE</th>
                    <th style={{ padding: '10px 6px', textAlign: 'right', background: '#151922' }}>CH%</th>
                    <th style={{ padding: '10px 8px', textAlign: 'right', background: '#151922' }}>VOL</th>
                    <th style={{ padding: '10px 8px', textAlign: 'right', background: '#151922' }}>TURNOVER</th>
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    // Enforce reverse chronological order for table (latest session at index 0) with O(1) prevClose binding
                    const rawReversed = [...(history12M || [])].reverse();
                    const reversedList = rawReversed.map((row, rIdx) => ({
                      ...row,
                      _revIdx: rIdx,
                      _prevClose: Number(rawReversed[rIdx + 1]?.close ?? row.previousClose ?? row.open ?? row.close ?? 0),
                    }));
                    const displayHistory = historyFilterDate
                      ? reversedList.filter(h => String(h.date || '').startsWith(historyFilterDate))
                      : reversedList;
                    if (displayHistory.length === 0) {
                      return (
                        <tr>
                          <td colSpan={8} style={{ padding: '32px 16px', textAlign: 'center', color: 'var(--text-muted)' }}>
                            {realHistoryLoading ? 'Loading official historical price records from NEPSE...' : 'No historical daily price records matching filter.'}
                          </td>
                        </tr>
                      );
                    }
                    return displayHistory.map((h, idx) => {
                      const closeVal = Number(h.close ?? h.closePrice ?? 0);
                      const openVal = Number(h.open ?? h.openPrice ?? closeVal);
                      const highVal = Number(h.high ?? h.highPrice ?? closeVal);
                      const lowVal = Number(h.low ?? h.lowPrice ?? closeVal);
                      const volVal = Number(h.volume ?? h.totalVolume ?? 0);
                      const prevCl = h._prevClose > 0 ? h._prevClose : openVal || closeVal;
                      const chPct = prevCl > 0 ? +(((closeVal - prevCl) / prevCl) * 100).toFixed(2) : 0;
                      const rowBull = chPct > 0 || (chPct === 0 && closeVal >= openVal);
                      const rowBear = chPct < 0;
                      const rowBg = rowBull
                        ? 'rgba(16, 185, 129, 0.08)'
                        : rowBear
                          ? 'rgba(244, 63, 94, 0.08)'
                          : 'rgba(56, 189, 248, 0.05)';
                      const turnoverVal = Number(
                        h.turnover ?? h.totalTurnover ?? (Number(h.vwap || closeVal || 0) * volVal)
                      );
                      const isLatestRow = Boolean(h.isToday ?? (h._revIdx === 0));
                      return (
                        <tr key={h.date || idx} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', background: rowBg }}>
                          <td style={{ padding: '9px 8px', color: '#ffffff', fontWeight: 700, fontFamily: 'var(--font-mono)' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span>{h.date}</span>
                              {isLatestRow && (
                                <span style={{ fontSize: 10.5, background: 'rgba(16, 185, 129, 0.25)', color: '#10B981', border: '1px solid rgba(16, 185, 129, 0.5)', padding: '1px 5px', borderRadius: 4, fontWeight: 800 }}>
                                  LATEST
                                </span>
                              )}
                            </div>
                          </td>
                          <td style={{ padding: '9px 6px', textAlign: 'right', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}>{fmt(openVal)}</td>
                          <td style={{ padding: '9px 6px', textAlign: 'right', color: 'var(--bull)', fontFamily: 'var(--font-mono)' }}>{fmt(highVal)}</td>
                          <td style={{ padding: '9px 6px', textAlign: 'right', color: '#F43F5E', fontFamily: 'var(--font-mono)' }}>{fmt(lowVal)}</td>
                          <td style={{ padding: '9px 8px', textAlign: 'right', fontWeight: 800, color: rowBull ? 'var(--bull)' : rowBear ? '#F43F5E' : '#38bdf8', fontFamily: 'var(--font-mono)' }}>{fmt(closeVal)}</td>
                          <td style={{ padding: '9px 6px', textAlign: 'right', fontWeight: 800, color: rowBull ? 'var(--bull)' : rowBear ? '#F43F5E' : '#38bdf8', fontFamily: 'var(--font-mono)' }}>
                            {chPct > 0 ? `+${chPct}` : chPct}%
                          </td>
                          <td style={{ padding: '9px 8px', textAlign: 'right', color: '#e2e8f0', fontWeight: 700, fontFamily: 'var(--font-mono)' }}>{volVal.toLocaleString()}</td>
                          <td style={{ padding: '9px 8px', textAlign: 'right', color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>{fmtCr(turnoverVal)}</td>
                        </tr>
                      );
                    });
                  })()}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ════ TAB 5: FUNDAMENTALS & FINANCIAL REPORTS ════ */}
        {activeTab === 'fundamentals' && (
          <div>
            {/* Key Valuation Multiples Strip (P/E, Book Value, PBV, EPS) */}
            <div style={{
              background: '#151922',
              border: '1px solid rgba(255, 255, 255, 0.07)',
              borderRadius: 14,
              padding: '14px 16px',
              marginBottom: 16
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <div style={{ fontSize: 13.5, fontWeight: 800, color: '#ffffff', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>📊</span> Valuation Multiples (PEV & Fundamentals)
                </div>
                <div style={{ fontSize: 12, color: '#10B981', fontWeight: 700 }}>
                  ● Live Exchange Ratios
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, textAlign: 'center' }}>
                <div style={{ background: 'rgba(255, 255, 255, 0.025)', padding: '10px 6px', borderRadius: 10, border: '1px solid rgba(255, 255, 255, 0.05)' }}>
                  <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>P/E RATIO</div>
                  <div style={{ fontSize: 15, fontWeight: 900, color: (d.pe != null && d.pe > 0) ? '#38bdf8' : (d.pe != null && d.pe < 0) ? '#f87171' : '#64748b', fontFamily: 'var(--font-mono)', marginTop: 4 }}>
                    {d.pe != null && !isNaN(d.pe) && d.pe !== 0 ? `${d.pe > 0 ? '' : '-'}${fmt(Math.abs(d.pe))}x` : (d.eps != null && d.eps < 0 ? 'Neg (Loss)' : '—')}
                  </div>
                  <div style={{ fontSize: 12, color: '#64748b', marginTop: 3 }}>Price/Earnings</div>
                </div>
                <div style={{ background: 'rgba(255, 255, 255, 0.025)', padding: '10px 6px', borderRadius: 10, border: '1px solid rgba(255, 255, 255, 0.05)' }}>
                  <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>BOOK VALUE</div>
                  <div style={{ fontSize: 15, fontWeight: 900, color: (d.bookValue != null && d.bookValue > 0) ? '#10B981' : (d.bookValue != null && d.bookValue < 0) ? '#f87171' : '#64748b', fontFamily: 'var(--font-mono)', marginTop: 4 }}>
                    {d.bookValue != null && !isNaN(d.bookValue) && d.bookValue !== 0 ? `Rs. ${fmt(d.bookValue)}` : '—'}
                  </div>
                  <div style={{ fontSize: 12, color: '#64748b', marginTop: 3 }}>BVPS (Net Worth)</div>
                </div>
                <div style={{ background: 'rgba(255, 255, 255, 0.025)', padding: '10px 6px', borderRadius: 10, border: '1px solid rgba(255, 255, 255, 0.05)' }}>
                  <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>PBV (PEV)</div>
                  <div style={{ fontSize: 15, fontWeight: 900, color: (d.pb != null && d.pb > 0) ? '#a855f7' : '#64748b', fontFamily: 'var(--font-mono)', marginTop: 4 }}>
                    {d.pb != null && !isNaN(d.pb) && d.pb > 0 ? `${fmt(d.pb)}x` : (d.bookValue && d.ltp && d.bookValue > 0 ? `${fmt(d.ltp / d.bookValue)}x` : '—')}
                  </div>
                  <div style={{ fontSize: 12, color: '#64748b', marginTop: 3 }}>Price-to-Book</div>
                </div>
                <div style={{ background: 'rgba(255, 255, 255, 0.025)', padding: '10px 6px', borderRadius: 10, border: '1px solid rgba(255, 255, 255, 0.05)' }}>
                  <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>EPS (TTM)</div>
                  <div style={{ fontSize: 15, fontWeight: 900, color: (d.eps != null && d.eps > 0) ? '#34d399' : (d.eps != null && d.eps < 0) ? '#f87171' : '#64748b', fontFamily: 'var(--font-mono)', marginTop: 4 }}>
                    {d.eps != null && !isNaN(d.eps) ? `${d.eps < 0 ? '-' : ''}Rs. ${fmt(Math.abs(d.eps))}` : '—'}
                  </div>
                  <div style={{ fontSize: 12, color: '#64748b', marginTop: 3 }}>Earnings/Share</div>
                </div>
              </div>
            </div>

            {/* ── Share Hub Parity: Multi-Quarter Graph & Tabular Statement View ── */}
            <div style={{ marginBottom: 16 }}>
              <StockFundamentalsTab
                stock={d}
                fundamentals={liveDetail || { eps: d.eps, bookValue: d.bookValue, pe: d.pe, pbv: d.pb }}
                peerStocks={peerStocks || []}
              />
            </div>

            {/* Benjamin Graham Classical Intrinsic Valuation Model Card */}
            <div style={{
              background: 'linear-gradient(135deg, #151922, #152238)',
              border: `1px solid ${graham.isUndervalued ? 'rgba(16, 185, 129, 0.4)' : 'rgba(56, 189, 248, 0.3)'}`,
              borderRadius: 14,
              padding: 16,
              marginBottom: 16
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <div>
                  <div style={{ fontSize: 14.5, fontWeight: 900, color: '#ffffff', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span>🏛️</span> Benjamin Graham Intrinsic Valuation Model
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                    Formula: {graham.isLossMaking ? 'V* = 0.67 × BVPS (Tangible Asset Floor)' : 'V* = √(22.5 × EPS × BVPS)'} · Quantitative Margin of Safety{graham.isBenchmarkEstimate ? ' (Sector Baseline)' : ''}
                  </div>
                </div>

                <div style={{ textAlign: 'right' }}>
                  <span style={{
                    background: graham.isUndervalued ? 'rgba(16, 185, 129,0.15)' : 'rgba(244, 63, 94,0.15)',
                    border: `1px solid ${graham.isUndervalued ? 'rgba(16, 185, 129,0.4)' : 'rgba(244, 63, 94,0.4)'}`,
                    color: graham.isUndervalued ? 'var(--bull)' : '#F43F5E',
                    padding: '4px 10px',
                    borderRadius: 8,
                    fontSize: 12.5,
                    fontWeight: 900,
                    fontFamily: 'var(--font-mono)'
                  }}>
                    {graham.marginOfSafetyPct >= 0 ? '+' : ''}{graham.marginOfSafetyPct}% Safety Margin
                  </span>
                  <div style={{ fontSize: 12, fontWeight: 800, color: graham.isUndervalued ? 'var(--bull)' : '#8da2be', marginTop: 4 }}>
                    {graham.valuationStatus}
                  </div>
                </div>
              </div>

              {/* 4-Grid Graham Breakdown */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, background: 'rgba(0,0,0,0.25)', borderRadius: 10, padding: '10px 12px' }}>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{graham.isLossMaking ? 'Asset Floor (2/3 BV)' : 'Intrinsic Value (V*)'}</div>
                  <div style={{ fontSize: 13, fontWeight: 900, color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>
                    Rs. {fmt(graham.intrinsicValue)}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Current Price (LTP)</div>
                  <div style={{ fontSize: 13, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                    Rs. {fmt(d.ltp)}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>P/E × P/B Multiple</div>
                  <div style={{ fontSize: 13, fontWeight: 900, color: graham.pePbProduct <= 22.5 ? 'var(--bull)' : '#F43F5E', fontFamily: 'var(--font-mono)' }}>
                    {graham.pePbProduct} <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>(Max: 22.5)</span>
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Valuation Verdict</div>
                  <div style={{ fontSize: 12, fontWeight: 800, color: graham.isUndervalued ? 'var(--bull)' : '#f59e0b' }}>
                    {graham.isUndervalued ? '✅ Undervalued' : '⚠️ Overvalued'}
                  </div>
                </div>
              </div>
              {graham.isBenchmarkEstimate && (
                <div style={{ fontSize: 12, color: '#38bdf8', marginTop: 8, padding: '4px 8px', background: 'rgba(56, 189, 248, 0.08)', borderRadius: 6 }}>
                  ℹ️ Sector Baseline Model: Company filings pending — valuation estimated using NEPSE sector medians.
                </div>
              )}
            </div>

            {/* Piotroski 9-Point Financial Health Scorecard */}
            <div style={{
              background: 'linear-gradient(135deg, #151922, #111e38)',
              border: '1px solid rgba(255, 255, 255, 0.07)',
              borderRadius: 14,
              padding: 16,
              marginBottom: 16
            }}>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span>🔬</span> Piotroski {piotroskiScore.totalCriteria || 9}-Point Financial Health Score
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                    Quantitative balance sheet quality & earnings stability
                  </div>
                </div>

                <div style={{ textAlign: 'right' }}>
                  <span style={{
                    background: `${piotroskiScore.color}20`,
                    border: `1px solid ${piotroskiScore.color}60`,
                    color: piotroskiScore.color,
                    padding: '4px 10px',
                    borderRadius: 8,
                    fontSize: 13,
                    fontWeight: 900,
                    fontFamily: 'var(--font-mono)'
                  }}>
                    {piotroskiScore.insufficientData ? '—' : `${piotroskiScore.score} / ${piotroskiScore.totalCriteria || 9}`}
                  </span>
                  <div style={{ fontSize: 12, fontWeight: 800, color: piotroskiScore.color, marginTop: 4 }}>
                    {piotroskiScore.rating}
                  </div>
                  {piotroskiScore.insufficientData && (
                    <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
                      {piotroskiScore.realDataCount}/${piotroskiScore.totalCriteria || 9} criteria with NEPSE data
                    </div>
                  )}
                </div>
              </div>

              {/* 9 Criteria Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                {piotroskiScore.criteria.map((c, idx) => (
                  <div key={idx} style={{
                    background: !c.hasData ? 'rgba(148, 163, 184, 0.05)' : c.pass ? 'rgba(16, 185, 129,0.06)' : 'rgba(244, 63, 94,0.06)',
                    border: `1px solid ${!c.hasData ? 'rgba(148, 163, 184, 0.2)' : c.pass ? 'rgba(16, 185, 129,0.2)' : 'rgba(244, 63, 94,0.2)'}`,
                    borderRadius: 8,
                    padding: '6px 8px'
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 12, fontWeight: 700, color: !c.hasData ? '#64748b' : c.pass ? 'var(--bull)' : '#F43F5E' }}>
                        {!c.hasData ? '– N/A' : c.pass ? '✓ Pass' : '✗ Risk'}
                      </span>
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{c.val}</span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2, lineHeight: 1.2 }}>
                      {c.label}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Financial Performance */}
            <div style={{ background: '#151922', border: '1px solid rgba(255, 255, 255, 0.07)', borderRadius: 14, padding: 14, marginBottom: 16 }}>
              <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff', marginBottom: 10 }}>
                📊 Quarterly Financial Performance
              </div>

              {quarterlyReports && quarterlyReports.length > 0 ? (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse', minWidth: 460 }}>
                    <thead>
                      <tr style={{ background: 'rgba(255,255,255,0.04)', color: 'var(--text-muted)' }}>
                        <th style={{ padding: '8px', textAlign: 'left' }}>QUARTER</th>
                        <th style={{ padding: '8px', textAlign: 'right' }}>EPS (Rs.)</th>
                        <th style={{ padding: '8px', textAlign: 'right' }}>NET PROFIT</th>
                        <th style={{ padding: '8px', textAlign: 'right' }}>P/E</th>
                        <th style={{ padding: '8px', textAlign: 'right' }}>BOOK VAL</th>
                      </tr>
                    </thead>
                    <tbody>
                      {quarterlyReports.map((q, idx) => (
                        <tr key={idx} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                          <td style={{ padding: '8px', fontWeight: 800, color: '#ffffff' }}>{q.quarter}</td>
                          <td style={{ padding: '8px', textAlign: 'right', color: 'var(--bull)', fontWeight: 800 }}>{q.eps}</td>
                          <td style={{ padding: '8px', textAlign: 'right', color: 'var(--text-primary)' }}>{q.netProfit}</td>
                          <td style={{ padding: '8px', textAlign: 'right', color: 'var(--text-secondary)' }}>{q.pe}x</td>
                          <td style={{ padding: '8px', textAlign: 'right', color: 'var(--text-secondary)' }}>Rs. {q.bookValue}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div style={{ padding: '20px 10px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                  Quarterly financial breakdown unavailable for this symbol.
                </div>
              )}
            </div>

            {/* Dividend, Bonus & Right Share History */}
            <div style={{ background: '#151922', border: '1px solid rgba(255, 255, 255, 0.07)', borderRadius: 14, padding: 14, marginBottom: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff' }}>
                  🎁 Corporate Actions & Dividends
                </div>
                <button
                  onClick={() => setActiveTab('dividends')}
                  style={{ background: 'transparent', border: 'none', color: '#10B981', fontSize: 12, fontWeight: 700, cursor: 'pointer', padding: '2px 6px' }}
                >
                  View Full History →
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {dividendLoading ? (
                  <div style={{ padding: '16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                    Loading corporate dividend records...
                  </div>
                ) : (dividendHistory?.dividends && dividendHistory.dividends.length > 0) ? (
                  dividendHistory.dividends.slice(0, 5).map((div, idx) => (
                    <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 10px', background: 'rgba(255,255,255,0.025)', borderRadius: 8, fontSize: 12 }}>
                      <div>
                        <div style={{ fontWeight: 800, color: '#ffffff' }}>{div.fiscalYear || div.fy}</div>
                        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{div.bookClosure ? `Book Closure: ${div.bookClosure}` : 'Verified Exchange Filing'}</div>
                      </div>
                      <div style={{ textAlign: 'right', display: 'flex', gap: 8, alignItems: 'center' }}>
                        {div.bonusShare > 0 && <span style={{ color: '#a855f7', fontWeight: 800 }}>Bonus: {div.bonusShare}%</span>}
                        {div.cashDividend > 0 && <span style={{ color: '#10B981', fontWeight: 800 }}>Cash: {div.cashDividend}%</span>}
                        {div.rightShare > 0 && <span style={{ color: '#38bdf8', fontWeight: 800 }}>Right: {div.rightShare}%</span>}
                      </div>
                    </div>
                  ))
                ) : (d.bonusShare > 0 || d.cashDiv > 0) ? (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 10px', background: 'rgba(255,255,255,0.025)', borderRadius: 8, fontSize: 12 }}>
                    <div>
                      <div style={{ fontWeight: 800, color: '#ffffff' }}>Latest Fiscal Distribution</div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Annual General Meeting declared</div>
                    </div>
                    <div style={{ textAlign: 'right', display: 'flex', gap: 8, alignItems: 'center' }}>
                      {d.bonusShare > 0 && <span style={{ color: '#a855f7', fontWeight: 800 }}>Bonus: {d.bonusShare}%</span>}
                      {d.cashDiv > 0 && <span style={{ color: '#10B981', fontWeight: 800 }}>Cash: {d.cashDiv}%</span>}
                    </div>
                  </div>
                ) : (
                  <div style={{ padding: '16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                    No corporate dividend or bonus share records filed for this stock.
                  </div>
                )}
              </div>
            </div>

            {/* Peer Comparison */}
            <div style={{ background: '#151922', border: '1px solid rgba(255, 255, 255, 0.07)', borderRadius: 14, padding: 14 }}>
              <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff', marginBottom: 10 }}>
                👥 Sector Peer Comparison ({d.sector || 'Sector'})
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {(peerStocks || []).map((p, idx) => (
                  <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px', background: 'rgba(255,255,255,0.025)', borderRadius: 8, fontSize: 12 }}>
                    <div>
                      <span style={{ fontWeight: 800, color: '#ffffff' }}>{p.symbol}</span>
                      <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 6 }}>{p.name}</span>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <span style={{ fontWeight: 800, color: 'var(--text-primary)' }}>Rs. {fmt(p.ltp)}</span>
                      <span style={{ fontSize: 12, color: 'var(--bull)', marginLeft: 8 }}>P/E: {p.pe ? `${fmt(p.pe)}x` : '—'}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}


        {/* ════ TAB 6: COMPARE (Share Hub 3-Section Reference Parity) ════ */}
        {activeTab === 'compare' && (() => {
          const handleCompare = async (overrideSym) => {
            const sym = String(overrideSym ?? compareSymbol ?? '').trim().toUpperCase();
            if (!sym || sym === d.symbol) return;
            const match = Array.isArray(allStocks) ? allStocks.find(s => String(s.symbol).toUpperCase() === sym) : null;
            if (!overrideSym && !match && Array.isArray(allStocks) && allStocks.length > 0) {
              setCompareError(`No matching stock found for '${sym}'. Please enter a valid NEPSE ticker.`);
              return;
            }
            const compSeq = ++compareSeqRef.current;
            setCompareLoading(true);
            setCompareError('');
            try {
              const [result, peerHist] = await Promise.all([
                fetchCompareStocks(d.symbol, sym),
                fetchRealPriceHistory(sym, 365).catch(() => null)
              ]);
              if (compSeq !== compareSeqRef.current) return;
              const resolvedHist = Array.isArray(peerHist) && peerHist.length > 0
                ? peerHist
                : (getCachedRealPriceHistory(sym) || []);
              setPeerPriceHistory(Array.isArray(resolvedHist) ? resolvedHist : []);
              if (result && result.stock2 && (result.stock2.ltp || result.stock2.companyName || result.stock2.symbol === sym)) {
                setCompareData(result);
                setComparePeer(result.stock2 || result.data?.[1] || null);
              } else {
                setCompareError(`No matching stock found for '${sym}'.`);
              }
            } catch (_) {
              if (compSeq === compareSeqRef.current) {
                setCompareError(`Failed to load comparison data for '${sym}'.`);
              }
            } finally {
              if (compSeq === compareSeqRef.current) setCompareLoading(false);
            }
          };

          const rawS1 = compareData?.stock1 || d;
          const rawS2 = compareData?.stock2 || comparePeer || (Array.isArray(allStocks) && compareSymbol ? allStocks.find(s => String(s.symbol).toUpperCase() === compareSymbol.trim().toUpperCase()) : null);
          const s1 = { ...d, ...(rawS1 || {}) };
          const s2 = rawS2 ? { ...rawS2 } : null;

          const effectivePeerHist = (Array.isArray(peerPriceHistory) && peerPriceHistory.length > 0)
            ? peerPriceHistory
            : (s2?.symbol ? (getCachedRealPriceHistory(s2.symbol) || []) : []);

          const m1 = calculateStockMetrics(s1, realPriceHistory || []);
          const m2 = s2 ? calculateStockMetrics(s2, effectivePeerHist) : null;

          const getPerf = (st, idx) => {
            if (!st) return null;
            if (st.symbol === d.symbol && performanceValues?.[idx]?.val && performanceValues[idx].val !== '—') {
              const parsed = parseFloat(String(performanceValues[idx].val).replace(/[+%]/g, ''));
              if (!isNaN(parsed)) return parsed;
            }
            if (idx === 5 && st.returns1Y != null && !isNaN(Number(st.returns1Y))) {
              return Number(st.returns1Y);
            }
            const hist = getCachedRealPriceHistory(st.symbol);
            if (Array.isArray(hist) && hist.length >= 4) {
              const daysMap = [3, 7, 30, 90, 180, 365];
              const targetDays = daysMap[idx] || 3;
              const isSorted = hist.length <= 1 || (hist[0].date <= hist[hist.length - 1].date);
              const sorted = isSorted ? hist : hist.slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
              const targetIdx = Math.max(0, sorted.length - 1 - targetDays);
              const pastClose = Number(sorted[targetIdx]?.close ?? sorted[targetIdx]?.ltp ?? 0);
              const curClose = Number(sorted[sorted.length - 1]?.close ?? sorted[sorted.length - 1]?.ltp ?? st.ltp ?? 0);
              if (pastClose > 0 && curClose > 0) {
                return +(((curClose - pastClose) / pastClose) * 100).toFixed(2);
              }
            }
            const inlineHist = (Array.isArray(st.history) && st.history.length >= 4) ? st.history : (Array.isArray(st.candles) ? st.candles : null);
            if (inlineHist) {
              const daysMap = [3, 7, 30, 90, 180, 365];
              const targetDays = daysMap[idx] || 3;
              const targetIdx = Math.max(0, inlineHist.length - 1 - targetDays);
              const pastClose = Number(inlineHist[targetIdx]?.close ?? inlineHist[targetIdx]?.ltp ?? 0);
              const curClose = Number(inlineHist[inlineHist.length - 1]?.close ?? inlineHist[inlineHist.length - 1]?.ltp ?? st.ltp ?? 0);
              if (pastClose > 0 && curClose > 0) {
                return +(((curClose - pastClose) / pastClose) * 100).toFixed(2);
              }
            }
            return null;
          };

          const todayRows = [
            { label: 'LTP (Last Traded Price)', v1: s1.ltp, v2: s2?.ltp, fmt: v => `Rs. ${fmt(v)}`, higher: 'neutral' },
            { label: 'Change (%)', v1: Number(s1.pChange ?? s1.percentageChange ?? 0), v2: s2 ? Number(s2.pChange ?? s2.percentageChange ?? 0) : null, fmt: v => `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(2)}%`, higher: 'up', isPct: true },
            { label: 'Open Price', v1: s1.open || s1.ltp, v2: s2 ? (s2.open || s2.ltp) : null, fmt: v => `Rs. ${fmt(v)}`, higher: 'neutral' },
            { label: 'Day High', v1: s1.high || s1.ltp, v2: s2 ? (s2.high || s2.ltp) : null, fmt: v => `Rs. ${fmt(v)}`, higher: 'neutral' },
            { label: 'Day Low', v1: s1.low || s1.ltp, v2: s2 ? (s2.low || s2.ltp) : null, fmt: v => `Rs. ${fmt(v)}`, higher: 'neutral' },
            { label: 'Day Range', v1: `${fmt(s1.low || s1.ltp)} - ${fmt(s1.high || s1.ltp)}`, v2: s2 ? `${fmt(s2.low || s2.ltp)} - ${fmt(s2.high || s2.ltp)}` : null, fmt: v => v, higher: 'neutral', isStr: true },
            { label: 'Volume (Shares)', v1: Number(s1.volume || 0), v2: s2 ? Number(s2.volume || 0) : null, fmt: v => Number(v || 0).toLocaleString('en-IN'), higher: 'up' },
            { label: 'Turnover', v1: Number(s1.turnover || (Number(s1.volume || 0) * Number(s1.ltp || 0))), v2: s2 ? Number(s2.turnover || (Number(s2.volume || 0) * Number(s2.ltp || 0))) : null, fmt: v => fmtCr(v), higher: 'up' },
            { label: 'Total Trades', v1: Number(s1.trades || s1.totalTrades || 0), v2: s2 ? Number(s2.trades || s2.totalTrades || 0) : null, fmt: v => v > 0 ? Number(v).toLocaleString('en-IN') : '—', higher: 'up' }
          ];

          const perfRows = [
            { label: '3 Days Return', v1: getPerf(s1, 0), v2: getPerf(s2, 0) },
            { label: '7 Days Return', v1: getPerf(s1, 1), v2: getPerf(s2, 1) },
            { label: '30 Days (1M) Return', v1: getPerf(s1, 2), v2: getPerf(s2, 2) },
            { label: '90 Days (3M) Return', v1: getPerf(s1, 3), v2: getPerf(s2, 3) },
            { label: '180 Days (6M) Return', v1: getPerf(s1, 4), v2: getPerf(s2, 4) },
            { label: '1 Year Return', v1: getPerf(s1, 5) ?? (s1.returns1Y != null ? Number(s1.returns1Y) : null), v2: s2 ? (getPerf(s2, 5) ?? (s2.returns1Y != null ? Number(s2.returns1Y) : null)) : null }
          ];

          const fundRows = [
            { label: 'Market Capitalization', v1: Number(m1.marketCap || s1.marketCap || 0), v2: m2 ? Number(m2.marketCap || s2?.marketCap || 0) : null, fmt: v => v > 0 ? fmtCr(v) : '—', higher: 'up' },
            { label: 'Float Market Cap', v1: Number(m1.floatMarketCap || 0), v2: m2 ? Number(m2.floatMarketCap || 0) : null, fmt: v => v > 0 ? fmtCr(v) : '—', higher: 'up' },
            { label: 'EPS (Annualized)', v1: Number(s1.eps ?? m1.eps ?? 0), v2: s2 ? Number(s2.eps ?? m2?.eps ?? 0) : null, fmt: v => `Rs. ${fmt(v)}`, higher: 'up' },
            { label: 'P/E Ratio', v1: Number(s1.pe || m1.pe || 0), v2: s2 ? Number(s2.pe || m2?.pe || 0) : null, fmt: v => v > 0 ? `${fmt(v)}x` : '—', higher: 'down' },
            { label: 'PBV (Price to Book)', v1: Number(s1.pb || s1.pbv || m1.pbv || 0), v2: s2 ? Number(s2.pb || s2.pbv || m2?.pbv || 0) : null, fmt: v => v > 0 ? `${fmt(v)}x` : '—', higher: 'down' },
            { label: 'ROE (%)', v1: Number(s1.roe || (s1.eps && s1.bookValue ? (s1.eps / s1.bookValue) * 100 : 0)), v2: s2 ? Number(s2.roe || (s2.eps && s2.bookValue ? (s2.eps / s2.bookValue) * 100 : 0)) : null, fmt: v => `${fmt(v)}%`, higher: 'up' },
            { label: 'Book Value (BVPS)', v1: Number(s1.bookValue || m1.bookValue || 100), v2: s2 ? Number(s2.bookValue || m2?.bookValue || 100) : null, fmt: v => `Rs. ${fmt(v)}`, higher: 'up' },
            { label: '52-Week High', v1: Number(s1.high52 || s1.high52w || m1.high52w || s1.ltp), v2: s2 ? Number(s2.high52 || s2.high52w || m2?.high52w || s2.ltp) : null, fmt: v => `Rs. ${fmt(v)}`, higher: 'neutral' },
            { label: '52-Week Low', v1: Number(s1.low52 || s1.low52w || m1.low52w || s1.ltp), v2: s2 ? Number(s2.low52 || s2.low52w || m2?.low52w || s2.ltp) : null, fmt: v => `Rs. ${fmt(v)}`, higher: 'neutral' },
            { label: 'Cash Dividend (%)', v1: Number(s1.cashDiv || 0), v2: s2 ? Number(s2.cashDiv || 0) : null, fmt: v => `${fmt(v)}%`, higher: 'up' },
            { label: 'Bonus Share (%)', v1: Number(s1.bonusShare || 0), v2: s2 ? Number(s2.bonusShare || 0) : null, fmt: v => `${fmt(v)}%`, higher: 'up' },
            { label: 'Paid Up Capital', v1: Number(m1.paidUpCapital || 0), v2: m2 ? Number(m2.paidUpCapital || 0) : null, fmt: v => v > 0 ? fmtCr(v) : '—', higher: 'up' },
            { label: 'Total Listed Shares', v1: Number(m1.listedShares || 0), v2: m2 ? Number(m2.listedShares || 0) : null, fmt: v => v > 0 ? Number(v).toLocaleString('en-IN') : '—', higher: 'neutral' }
          ];

          const renderSectionRow = (row, idx, total) => {
            const { label, v1, v2, fmt: rowFmt, higher, isPct, isStr } = row;
            let winner = null;
            if (!isStr && higher !== 'neutral' && v1 != null && v2 != null && !isNaN(v1) && !isNaN(v2) && Number(v1) !== Number(v2)) {
              if (higher === 'up') winner = Number(v1) > Number(v2) ? 'left' : 'right';
              else if (higher === 'down' && Number(v1) > 0 && Number(v2) > 0) winner = Number(v1) < Number(v2) ? 'left' : 'right';
            }
            const c1 = isPct ? (Number(v1) >= 0 ? '#10b981' : '#f43f5e') : (winner === 'left' ? '#10b981' : '#f8fafc');
            const c2 = isPct ? (Number(v2) >= 0 ? '#10b981' : '#f43f5e') : (winner === 'right' ? '#10b981' : '#cbd5e1');

            return (
              <div
                key={label}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1.2fr 1fr 1fr',
                  padding: '10px 14px',
                  borderBottom: idx < total - 1 ? '1px solid rgba(255,255,255,0.045)' : 'none',
                  background: idx % 2 === 0 ? 'transparent' : 'rgba(255,255,255,0.018)',
                  alignItems: 'center'
                }}
              >
                <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>{label}</div>
                <div style={{ fontSize: 12.5, fontWeight: 800, color: c1, textAlign: 'center', fontFamily: 'var(--font-mono)' }}>
                  {v1 != null ? rowFmt(v1) : '—'} {winner === 'left' && <span style={{ color: '#10b981', fontSize: 11 }}>★</span>}
                </div>
                <div style={{ fontSize: 12.5, fontWeight: 800, color: c2, textAlign: 'center', fontFamily: 'var(--font-mono)' }}>
                  {v2 != null ? rowFmt(v2) : '—'} {winner === 'right' && <span style={{ color: '#10b981', fontSize: 11 }}>★</span>}
                </div>
              </div>
            );
          };

          return (
            <div style={{ padding: '0 4px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* Search & Suggested Sector Peers Card */}
              <div style={{ background: '#151922', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 14, padding: 14 }}>
                <div style={{ fontSize: 13.5, fontWeight: 900, color: '#fff', marginBottom: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>📊 Compare Stocks: {d.symbol} vs. {s2?.symbol || 'Peer'}</span>
                  <span style={{ fontSize: 11, color: '#10b981', fontWeight: 700 }}>{d.sector || 'Sector Peers'}</span>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    value={compareSymbol}
                    onChange={e => {
                      setCompareSymbol(e.target.value.toUpperCase());
                      if (compareError) setCompareError('');
                    }}
                    onKeyDown={e => { if (e.key === 'Enter') handleCompare(); }}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    data-form-type="other"
                    placeholder="Enter symbol to compare (e.g. NABIL, SCB, EBL)..."
                    style={{ flex: 1, background: '#0a1020', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 10, color: '#fff', fontSize: 13, padding: '9px 12px' }}
                  />
                  <button
                    onClick={() => handleCompare()}
                    disabled={compareLoading && !rawS2}
                    style={{ background: '#10B981', color: '#042f2e', border: 'none', borderRadius: 10, padding: '9px 18px', fontSize: 12.5, fontWeight: 900, cursor: 'pointer' }}
                  >
                    {(compareLoading && !rawS2) ? 'Loading...' : 'Compare'}
                  </button>
                </div>

                {compareError && (
                  <div style={{ marginTop: 8, padding: '7px 12px', borderRadius: 8, background: 'rgba(239, 68, 68, 0.15)', border: '1px solid rgba(239, 68, 68, 0.3)', color: '#f87171', fontSize: 12, fontWeight: 600 }}>
                    ⚠️ {compareError}
                  </div>
                )}

                {/* Suggested Sector Peer Stocks (Share Hub Reference) */}
                {(() => {
                  const peers = getPeerStocks(d, allStocks);
                  if (!peers || peers.length === 0) return null;
                  return (
                    <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid rgba(255,255,255,0.06)' }}>
                      <div style={{ fontSize: 11.5, color: '#94a3b8', marginBottom: 8, fontWeight: 600 }}>
                        Suggested Comparable Stocks for ({d.symbol}):
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {peers.map(p => {
                          const isSelected = compareSymbol === p.symbol;
                          return (
                            <button
                              key={p.symbol}
                              type="button"
                              onClick={() => {
                                setCompareSymbol(p.symbol);
                                handleCompare(p.symbol);
                              }}
                              style={{
                                padding: '6px 12px',
                                borderRadius: 8,
                                fontSize: 12,
                                fontWeight: 800,
                                background: isSelected ? 'rgba(16, 185, 129, 0.22)' : 'rgba(16, 185, 129, 0.06)',
                                border: isSelected ? '1.5px solid #10b981' : '1px solid rgba(16, 185, 129, 0.3)',
                                color: isSelected ? '#10b981' : '#e2e8f0',
                                cursor: 'pointer',
                                transition: 'all 0.15s ease'
                              }}
                            >
                              {p.symbol}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Sticky / Dual Stock Identity Banner */}
              {(s1 || s2) && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr', background: '#111827', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 12, padding: '12px 14px', alignItems: 'center' }}>
                    <div style={{ fontSize: 11.5, fontWeight: 800, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                      Comparison Parameter
                    </div>
                    <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: 14, fontWeight: 900, color: '#10b981' }}>{s1.symbol}</div>
                      <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>Rs. {fmt(s1.ltp)}</div>
                    </div>
                    <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: 14, fontWeight: 900, color: '#38bdf8' }}>{s2?.symbol || compareSymbol || '—'}</div>
                      <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>{s2?.ltp ? `Rs. ${fmt(s2.ltp)}` : 'Select Peer'}</div>
                    </div>
                  </div>

                  {/* SECTION 1: TODAY'S DATA */}
                  <div style={{ background: '#151922', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 14, overflow: 'hidden' }}>
                    <div style={{ background: 'rgba(16, 185, 129, 0.12)', padding: '10px 14px', borderBottom: '1px solid rgba(16, 185, 129, 0.25)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 12.5, fontWeight: 900, color: '#10b981', letterSpacing: '0.03em', textTransform: 'uppercase' }}>
                        Today&apos;s Data
                      </span>
                      <span style={{ fontSize: 11, color: '#94a3b8' }}>Live Session Metrics</span>
                    </div>
                    {todayRows.map((row, i) => renderSectionRow(row, i, todayRows.length))}
                  </div>

                  {/* SECTION 2: PERFORMANCE VALUES */}
                  <div style={{ background: '#151922', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 14, overflow: 'hidden' }}>
                    <div style={{ background: 'rgba(56, 189, 248, 0.12)', padding: '10px 14px', borderBottom: '1px solid rgba(56, 189, 248, 0.25)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 12.5, fontWeight: 900, color: '#38bdf8', letterSpacing: '0.03em', textTransform: 'uppercase' }}>
                        Performance Values
                      </span>
                      <span style={{ fontSize: 11, color: '#94a3b8' }}>Multi-Horizon Price Returns</span>
                    </div>
                    {perfRows.map((row, i) => renderSectionRow({
                      ...row,
                      fmt: v => `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(2)}%`,
                      higher: 'up',
                      isPct: true
                    }, i, perfRows.length))}
                  </div>

                  {/* SECTION 3: FUNDAMENTAL & VALUATION RATIOS */}
                  <div style={{ background: '#151922', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 14, overflow: 'hidden' }}>
                    <div style={{ background: 'rgba(168, 85, 247, 0.12)', padding: '10px 14px', borderBottom: '1px solid rgba(168, 85, 247, 0.25)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 12.5, fontWeight: 900, color: '#c084fc', letterSpacing: '0.03em', textTransform: 'uppercase' }}>
                        Fundamental &amp; Valuation Ratios
                      </span>
                      <span style={{ fontSize: 11, color: '#94a3b8' }}>Balance Sheet &amp; Multiples</span>
                    </div>
                    {fundRows.map((row, i) => renderSectionRow(row, i, fundRows.length))}
                  </div>
                </>
              )}
            </div>
          );
        })()}

        {/* ════ TAB 7: DIVIDENDS & RIGHT SHARES ════ */}
        {activeTab === 'dividends' && (
          <div style={{ padding: '0 4px', display: 'flex', flexDirection: 'column', gap: 16 }}>
            {corporateAlert && (
              <div style={{
                background: corporateAlert.type === 'ZERO_DIVIDEND_RISK' ? 'rgba(239, 68, 68, 0.12)' : 'rgba(16, 185, 129, 0.12)',
                border: `1.5px solid ${corporateAlert.type === 'ZERO_DIVIDEND_RISK' ? 'rgba(239, 68, 68, 0.45)' : 'rgba(16, 185, 129, 0.45)'}`,
                borderRadius: 14,
                padding: '14px 16px',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <AlertTriangle style={{ width: 18, height: 18, color: corporateAlert.type === 'ZERO_DIVIDEND_RISK' ? '#ef4444' : '#10b981' }} />
                    <span style={{ fontSize: 13, fontWeight: 900, color: corporateAlert.type === 'ZERO_DIVIDEND_RISK' ? '#ef4444' : '#10b981', letterSpacing: '0.04em' }}>
                      {corporateAlert.type === 'ZERO_DIVIDEND_RISK' ? '⚠️ ZERO DIVIDEND RISK (लाभांश वितरण नगर्ने निर्णय)' : `🎁 DIVIDEND PROPOSED (${corporateAlert.percentage ? `${corporateAlert.percentage}%` : 'DECLARED'})`}
                    </span>
                  </div>
                  <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 6, background: 'rgba(255,255,255,0.08)', color: '#94a3b8' }}>
                    Breaking Disclosure
                  </span>
                </div>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: '#f8fafc', marginBottom: 4 }}>
                  {corporateAlert.title}
                </div>
                {corporateAlert.warning && (
                  <div style={{ fontSize: 12, color: '#cbd5e1', lineHeight: 1.5, marginTop: 4 }}>
                    {corporateAlert.warning}
                  </div>
                )}
                {corporateAlert.url && (
                  <div style={{ marginTop: 8 }}>
                    <a
                      href={corporateAlert.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ fontSize: 12, color: '#38bdf8', textDecoration: 'none', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    >
                      Read official notice on {corporateAlert.source || 'financial portal'} ↗
                    </a>
                  </div>
                )}
              </div>
            )}
            <StockRightShareCard key={`right-${d.symbol}`} stock={d} rightShareData={liveDetail?.rightShare} />
            <DividendHistoryPanel key={`div-${d.symbol}`} symbol={d.symbol} hideSearch={true} initialData={dividendHistory} />
          </div>
        )}

        {/* ════ TAB 8: SEASONALITY PATTERNS (Share Hub Reference) ════ */}
        {activeTab === 'seasonality' && (
          <div style={{ padding: '0 4px' }}>
            <StockSeasonalityCard key={`season-${d.symbol}`} symbol={d.symbol} sector={d.sector} />
          </div>
        )}

        {/* ════ TAB 9: FINANCIAL REPORTS & REGULATORY ANNOUNCEMENTS ════ */}
        {activeTab === 'reports' && (
          <div style={{ padding: '0 4px' }}>
            <StockReportsAnnouncementsCard key={`reports-${d.symbol}`} symbol={d.symbol} companyName={d.name} sector={d.sector} />
          </div>
        )}

        {/* ════ TAB 8: AI GURU & CALCULATOR ════ */}

        {activeTab === 'ai_calc' && (
          <div>
            {/* ── Institutional Quantitative Telemetry Card ── */}
            <div style={{ marginBottom: 14 }}>
              <AiGuruQuantitativeCard
                symbol={d.symbol}
                quoteData={{
                  symbol: d.symbol,
                  ltp: d.ltp,
                  todayClose: d.close || d.ltp,
                  prevClose: d.prevClose,
                  volume: d.volume,
                  turnover: d.turnover,
                  isHoliday: marketStatus?.isHoliday,
                  holidayName: marketStatus?.holidayName
                }}
                historicalCandles={realPriceHistory && realPriceHistory.length > 0 ? realPriceHistory : (history || [])}
                ledgerTelemetry={ledgerTelemetry}
                broker5DPayload={realBrokerAnalysis}
              />
            </div>

            {/* AI Assessment Card */}
            <div style={{ background: '#151922', border: '1px solid rgba(99, 102, 241, 0.3)', borderRadius: 14, padding: 16, marginBottom: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <BrainCircuit style={{ width: 16, height: 16, color: 'var(--primary-light)' }} /> AI Quantitative Assessment
                </div>
                <button
                  onClick={generateAi}
                  disabled={aiLoading}
                  style={{
                    background: 'var(--primary-light)', color: '#000', border: 'none', borderRadius: 8,
                    padding: '6px 14px', fontSize: 12, fontWeight: 800, cursor: 'pointer'
                  }}
                >
                  {aiLoading ? 'Analyzing...' : 'Generate Live Report'}
                </button>
              </div>

              {aiResult ? (
                <div style={{ fontSize: 12.5, lineHeight: 1.6, color: 'rgba(255,255,255,0.85)', whiteSpace: 'pre-line' }}>
                  {aiResult}
                </div>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--text-muted)', textAlign: 'center', padding: '16px 0' }}>
                  Click 'Generate Live Report' to get an instant 12-month quantitative breakdown and tactical trade plan for {d.symbol}.
                </div>
              )}
            </div>

            {/* Instant Buy/Sell Calculator */}
            <div style={{ background: '#151922', border: '1px solid rgba(255, 255, 255, 0.07)', borderRadius: 14, padding: 14 }}>
              <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff', marginBottom: 12 }}>
                🧮 Instant Buy / Sell Profit Calculator
              </div>

              <div style={{ display: 'flex', gap: 6, marginBottom: 14 }}>
                <button
                  onClick={() => setCalcMode('buy')}
                  style={{
                    flex: 1, padding: '9px 12px', borderRadius: 10,
                    border: calcMode === 'buy' ? '1px solid var(--bull)' : '1px solid rgba(255,255,255,0.08)',
                    background: calcMode === 'buy' ? 'rgba(16, 185, 129, 0.2)' : 'rgba(255,255,255,0.04)',
                    color: calcMode === 'buy' ? 'var(--bull)' : 'var(--text-secondary)',
                    fontWeight: 800, fontSize: 12, cursor: 'pointer',
                    boxShadow: calcMode === 'buy' ? '0 0 14px rgba(16, 185, 129, 0.25)' : 'none',
                    transition: 'all 0.15s ease'
                  }}
                >
                  Buy Simulator
                </button>
                <button
                  onClick={() => setCalcMode('sell')}
                  style={{
                    flex: 1, padding: '9px 12px', borderRadius: 10,
                    border: calcMode === 'sell' ? '1px solid #F43F5E' : '1px solid rgba(255,255,255,0.08)',
                    background: calcMode === 'sell' ? 'rgba(244, 63, 94, 0.2)' : 'rgba(255,255,255,0.04)',
                    color: calcMode === 'sell' ? '#F43F5E' : 'var(--text-secondary)',
                    fontWeight: 800, fontSize: 12, cursor: 'pointer',
                    boxShadow: calcMode === 'sell' ? '0 0 14px rgba(244, 63, 94, 0.25)' : 'none',
                    transition: 'all 0.15s ease'
                  }}
                >
                  Sell / Profit Simulator
                </button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 12 }}>
                <div>
                  <label style={{ fontSize: 12, color: 'var(--text-muted)' }}>Quantity (Shares)</label>
                  <input
                    type="number"
                    min="0"
                    value={qtyInput}
                    onChange={e => {
                      const val = e.target.value;
                      if (val === '') { setQtyInput(''); return; }
                      const num = parseFloat(val);
                      setQtyInput(isNaN(num) ? '' : String(Math.max(0, num)));
                    }}
                    style={{ width: '100%', padding: '8px 10px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, color: '#fff', fontSize: 13, marginTop: 4 }}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 12, color: 'var(--text-muted)' }}>Price per Share (Rs.)</label>
                  <input
                    type="number"
                    value={priceInput}
                    onChange={e => setPriceInput(e.target.value)}
                    style={{ width: '100%', padding: '8px 10px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, color: '#fff', fontSize: 13, marginTop: 4 }}
                  />
                </div>
              </div>

              {calcMode === 'sell' && (
                <>
                  {/* Investor Type & Holding Period Statutory CGT Selector */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12, alignItems: 'center' }}>
                    <div style={{ display: 'flex', background: '#0f131a', padding: 3, borderRadius: 8, border: '1px solid rgba(255,255,255,0.08)' }}>
                      <button
                        type="button"
                        onClick={() => setInvestorType('INDIVIDUAL')}
                        style={{
                          padding: '5px 10px',
                          fontSize: 11,
                          fontWeight: 700,
                          borderRadius: 6,
                          border: 'none',
                          cursor: 'pointer',
                          background: investorType === 'INDIVIDUAL' ? 'rgba(16, 185, 129, 0.2)' : 'transparent',
                          color: investorType === 'INDIVIDUAL' ? '#10B981' : 'var(--text-muted)',
                        }}
                      >
                        Individual (5% / 3.75%)
                      </button>
                      <button
                        type="button"
                        onClick={() => setInvestorType('INSTITUTIONAL')}
                        style={{
                          padding: '5px 10px',
                          fontSize: 11,
                          fontWeight: 700,
                          borderRadius: 6,
                          border: 'none',
                          cursor: 'pointer',
                          background: investorType === 'INSTITUTIONAL' ? 'rgba(56, 189, 248, 0.2)' : 'transparent',
                          color: investorType === 'INSTITUTIONAL' ? '#38bdf8' : 'var(--text-muted)',
                        }}
                      >
                        Institutional (10% CGT)
                      </button>
                    </div>

                    {investorType === 'INDIVIDUAL' && (
                      <div style={{ display: 'flex', background: '#0f131a', padding: 3, borderRadius: 8, border: '1px solid rgba(255,255,255,0.08)' }}>
                        <button
                          type="button"
                          onClick={() => setHoldingPeriod('SHORT_TERM')}
                          style={{
                            padding: '5px 10px',
                            fontSize: 11,
                            fontWeight: 700,
                            borderRadius: 6,
                            border: 'none',
                            cursor: 'pointer',
                            background: holdingPeriod === 'SHORT_TERM' ? 'rgba(244, 63, 94, 0.2)' : 'transparent',
                            color: holdingPeriod === 'SHORT_TERM' ? '#F43F5E' : 'var(--text-muted)',
                          }}
                        >
                          Short-Term (&lt;365d • 5.0%)
                        </button>
                        <button
                          type="button"
                          onClick={() => setHoldingPeriod('LONG_TERM')}
                          style={{
                            padding: '5px 10px',
                            fontSize: 11,
                            fontWeight: 700,
                            borderRadius: 6,
                            border: 'none',
                            cursor: 'pointer',
                            background: holdingPeriod === 'LONG_TERM' ? 'rgba(16, 185, 129, 0.2)' : 'transparent',
                            color: holdingPeriod === 'LONG_TERM' ? '#10B981' : 'var(--text-muted)',
                          }}
                        >
                          Long-Term (&ge;365d • 3.75%)
                        </button>
                      </div>
                    )}
                  </div>

                  <div style={{ marginBottom: 12 }}>
                    <label style={{ fontSize: 12, color: 'var(--text-muted)' }}>Purchase Rate / WACC (Rs.)</label>
                    <input
                      type="number"
                      value={waccInput}
                      onChange={e => setWaccInput(e.target.value)}
                      style={{ width: '100%', padding: '8px 10px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 8, color: '#fff', fontSize: 13, marginTop: 4 }}
                    />
                  </div>
                </>
              )}

              {calcResult && (
                <div style={{ padding: 12, background: 'rgba(255,255,255,0.03)', borderRadius: 10, fontSize: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ color: 'var(--text-muted)' }}>Gross Turnover:</span>
                    <span style={{ fontWeight: 800, color: '#ffffff' }}>Rs. {fmt(calcResult.shareValue || calcResult.sellValue || calcResult.shareAmount || calcResult.grossAmount || (Math.max(0, parseFloat(qtyInput || 0)) * Math.max(0, parseFloat(priceInput || 0))))}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ color: 'var(--text-muted)' }}>Broker Commission ({calcResult.commRatePct ? `${calcResult.commRatePct}%` : 'Tiered'}):</span>
                    <span style={{ color: '#ffffff' }}>Rs. {fmt(calcResult.commission)}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ color: 'var(--text-muted)' }}>SEBON Fee + DP:</span>
                    <span style={{ color: '#ffffff' }}>Rs. {fmt((calcResult.sebonFee || 0) + (calcResult.dpFee || 25))}</span>
                  </div>
                  {calcMode === 'sell' && calcResult.cgtAmount != null && calcResult.cgtAmount > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                      <span style={{ color: 'var(--text-muted)' }}>Capital Gains Tax ({calcResult.cgtRatePct}%):</span>
                      <span style={{ color: '#F43F5E' }}>Rs. {fmt(calcResult.cgtAmount)}</span>
                    </div>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: 8, borderTop: '1px solid rgba(255, 255, 255, 0.07)', fontSize: 13, fontWeight: 900 }}>
                    <span>{calcMode === 'buy' ? 'Total Cost Payable:' : 'Net Receivable:'}</span>
                    <span style={{ color: 'var(--bull)' }}>Rs. {fmt(calcResult.totalAmount || calcResult.netReceivable)}</span>
                  </div>
                  {calcMode === 'sell' && calcResult.profit != null && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6, color: calcResult.profit >= 0 ? 'var(--bull)' : '#F43F5E', fontWeight: 900 }}>
                      <span>Net Profit / Loss:</span>
                      <span>Rs. {fmt(calcResult.profit)} {calcResult.netRoiPct != null ? `(${calcResult.netRoiPct >= 0 ? '+' : ''}${calcResult.netRoiPct}%)` : ''}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
        </ErrorBoundary>
      </div>

      {/* ── Fullscreen Advanced Technical Chart Modal ── */}
      {showAdvancedModal && (
        <Suspense fallback={<div style={{ position: 'fixed', inset: 0, zIndex: 100000, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#cbd5e1', fontSize: 13 }}>Loading chart…</div>}>
          <AdvancedChartModal
            symbol={d.symbol}
            stock={d}
            initialTimeframe={chartTimeframe}
            entryExitPlan={entryExitPlan}
            brokerAnalysis={realBrokerAnalysis}
            floorsheetData={realFloorsheet}
            onClose={() => setShowAdvancedModal(false)}
          />
        </Suspense>
      )}

      {/* ── Watchlist Breakout Alert Configuration Modal ── */}
      {showAlertModal && (
        <BreakoutAlertDialog
          isOpen={showAlertModal}
          onClose={() => setShowAlertModal(false)}
          symbol={d.symbol}
          stock={d}
          entryExitPlan={entryExitPlan}
        />
      )}

      {/* ── Unified Floorsheet & Market Data Telemetry Hub Modal ── */}
      {showHubModal && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 100000, background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div style={{ width: '100%', maxWidth: 1050, height: '90vh' }}>
            <Suspense fallback={<div style={{ padding: 24, textAlign: 'center', color: '#cbd5e1', fontSize: 13 }}>Loading telemetry hub…</div>}>
              <StockInformationHubModal
                symbol={d.symbol}
                selectedScrip={d}
                quoteData={d}
                historicalCandles={realPriceHistory || history || []}
                ledgerTelemetry={ledgerTelemetry}
                rawFloorsheetContracts={realFloorsheet?.rows || []}
                liveDepth={marketDepth}
                broker5DPayload={realBrokerAnalysis}
                rawFundamentals={rawFundamentalsForHub}
                corporateActions={liveDetail?.corporateActions || []}
                peerStocks={allStocks || peerStocks || []}
                selectedDate={brokerDate || modalSessionDate}
                onClose={() => setShowHubModal(false)}
              />
            </Suspense>
          </div>
        </div>
      )}
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
}
