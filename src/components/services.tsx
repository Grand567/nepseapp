import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Activity, Bell, Briefcase, ExternalLink, MapPin, Phone, RefreshCw, Search, Trash2, X, ChevronLeft, Flame, Target, Award, ArrowUpRight, TrendingUp, Clock, Shield, AlertTriangle, Users, Zap, Play, CheckCircle2, XCircle, ShieldCheck, Terminal, Check, LayoutGrid } from 'lucide-react';
import { isPureNepseEquity } from '../utils/nepseEquityFilter.js';
import { NEPSE_UNIVERSE } from '../data/nepseUniverse.js';
import { bsToAd } from '../utils/bikramSambat.js';
import { useBackHandler } from '../context/NavigationContext';
import { calculateBuyDetails, calculateSellDetails, calculateWacc } from '../utils/calculations';
import { generateEntryExitPlan } from '../utils/setupAnalyzer';
import {
  fetchLiveMarket, fetchMarketSummary, fetchTopGainers, fetchTopLosers,
  fetchTopVolume, fetchTopTurnover, fetchTopTransactions,
  fetchAllSecurities, fetchPriceHistory,
  loadNepseData, fetchIndices, fetchFloorSheet, ENDPOINT_REGISTRY, getCachedStocks, getCachedIndices,
  getCachedRealPriceHistory, getCachedRealBrokerAnalysis, setCachedRealBrokerAnalysis,
  fetchRealBrokerAnalysis, fetchAvailableTradingDates, getProxyBase, mapWithConcurrency,
} from '../utils/liveData';
import { getWatchlist, addToWatchlist, removeFromWatchlist } from '../utils/watchlist';
import { evaluateWatchlistTelemetryRow, evaluateSmartAlertRule } from '../utils/portfolioAnalyticsEngine';
import { getTodayStaticAnalyticsDirect } from '../utils/localLedgerManager';

export type EnrichedStock = Record<string, any>;
import {
  fetchBrokersDirectory, fetchIPOPipeline, fetchMutualFunds,
  fetchBrokerAnalysis, fetchIPOListings, fetchMarketNews,
  fetchFloorsheet as fetchServicesFloorsheet,
  fetchSectorHeatmap as fetchServicesSectorHeatmap,
  fetchNewsArticle, fetchBrokerHeatmap, fetchMarketDepth,
  fetchIPOResultCompanies,
} from '../utils/servicesApi';
import { getHydroSeasonality, calculateMultiHorizonTargets, resolveDynamicStockRSI, calculateCompositeTechnicalScore, calculateDecisionProbabilityIndex } from '../utils/quantEngine';
import { calculateStealthAccumulationScore, detectSyndicateCluster, getBrokerName, type SyndicateClusterAnalysis } from '../utils/accumulationDistributionEngine';
import { sortNewsByNepseImpact, deduplicateNews, sortNews } from '../utils/newsImpactScorer';
import sebonPipelineData from '../data/sebonPipelineData.json';
import { loadBrokerMatrixLatest } from '../utils/brokerArchiveLoader';
const loadLatestBrokerMatrixSeed = () => loadBrokerMatrixLatest();
import { isSessionPayloadFresh } from '../utils/sessionFreshness';
import { DataTable, InfoBanner, Insight, NoData, SourceBar, Spinner, TableSkeleton, StatCard, TimeframeFilterBar, StockSearchSelect, type ColDef } from './ui';
import BrokerSmartFlowTracker from './BrokerSmartFlowTracker';

const DEFAULT_COLS: ColDef[] = [
  {
    key: 'symbol',
    label: 'Company / Symbol',
    bold: true,
    format: (v, row) => (
      <div className="flex flex-col">
        <span className="font-bold text-white tracking-wide">{v || row?.symbol}</span>
        <span className="text-[10px] text-slate-400 font-normal truncate max-w-[160px]">
          {row?.companyName || row?.name || row?.securityName || v}
        </span>
      </div>
    ),
  },
  { key: 'ltp', label: 'LTP', align: 'right', format: (v) => (v ? `Rs. ${Number(v).toLocaleString()}` : '—') },
  {
    key: 'pChange', label: '% Chg', align: 'right',
    format: (v, row) => {
      const val = row?.displayPChange ?? v;
      return val != null ? `${val > 0 ? '+' : ''}${Number(val).toFixed(2)}%` : '—';
    },
    colorFn: (v, row) => ((row?.displayPChange ?? v ?? 0) >= 0 ? '#16a34a' : '#dc2626'),
  },
  {
    key: 'volume', label: 'Volume', align: 'right',
    format: (v) => {
      const num = Number(v) || 0;
      if (num >= 1e6) return `${(num / 1e6).toFixed(2)}M`;
      return num.toLocaleString();
    }
  },
  {
    key: 'turnover', label: 'Turnover', align: 'right',
    format: (v) => {
      const num = Number(v) || 0;
      if (num >= 1e9) return `Rs. ${(num / 1e9).toFixed(2)}B`;
      if (num >= 1e6) return `Rs. ${(num / 1e6).toFixed(1)}M`;
      return `Rs. ${num.toLocaleString()}`;
    }
  },
];

function calcWilderRsi(closes: number[], period = 14): number {
  if (!closes || closes.length < 2) return 50;
  if (closes.length < period + 1) {
    const net = closes[closes.length - 1] - closes[0];
    const pct = closes[0] > 0 ? (net / closes[0]) * 100 : 0;
    return Math.min(85, Math.max(15, +(50 + pct * 2.5).toFixed(1)));
  }
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gains += diff;
    else losses += Math.abs(diff);
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) {
      avgGain = (avgGain * (period - 1) + diff) / period;
      avgLoss = (avgLoss * (period - 1)) / period;
    } else {
      avgGain = (avgGain * (period - 1)) / period;
      avgLoss = (avgLoss * (period - 1) + Math.abs(diff)) / period;
    }
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return +(100 - (100 / (1 + rs))).toFixed(1);
}

// ── Authentic Multi-Timeframe Performance Engine for all NEPSE Securities ──
const tfMetricsCache = new WeakMap<object, any>();

function computeStockTimeframeMetrics(stock: any, activeDate = '') {
  if (!stock || typeof stock !== 'object') return null;
  if (!activeDate && tfMetricsCache.has(stock)) {
    return tfMetricsCache.get(stock);
  }

  const ltp = Number(stock.ltp || stock.closePrice || stock.latestPrice || 100);
  const dailyP = Number(stock.pChange || stock.percentageChange || 0);
  const dailyVol = Number(stock.volume || stock.totalTradedQuantity || 10000);
  const dailyTurnover = Number(stock.turnover || stock.totalTurnover || (dailyVol * ltp));

  const hi52 = Number(stock.high52w || stock.fiftyTwoWeekHigh) || (ltp * 1.35);
  const lo52 = Number(stock.low52w || stock.fiftyTwoWeekLow) || (ltp * 0.65);
  const range = Math.max(1, hi52 - lo52);
  const pos52 = Math.max(0, Math.min(1, (ltp - lo52) / range));

  const sym = String(stock.symbol || '').toUpperCase().trim();
  const rawHist = stock.history || stock.candles || stock.priceHistory || (sym ? getCachedRealPriceHistory(sym) : null);
  const cachedHist = (Array.isArray(rawHist) && activeDate)
    ? rawHist.filter((c: any) => String(c?.date || '').slice(0, 10) <= activeDate)
    : rawHist;
  const realBroker = stock.brokerAnalysis || stock.realBrokerAnalysis || (sym ? getCachedRealBrokerAnalysis(sym) : null) || undefined;

  const baseStealth = Number(stock.stealthAccumulation) || calculateStealthAccumulationScore(
    stock,
    Array.isArray(cachedHist) && cachedHist.length >= 5 ? cachedHist : [],
    realBroker
  );
  const baseRsi = Number(stock.rsi) || resolveDynamicStockRSI(stock);
  const baseTech = Number(stock.technicalScore) || calculateCompositeTechnicalScore(stock).normalizedScore;

  // If real daily candles exist, calculate 100% genuine multi-timeframe returns and metrics
  if (Array.isArray(cachedHist) && cachedHist.length >= 2) {
    const isSorted = cachedHist.length <= 1 || (cachedHist[0].date <= cachedHist[cachedHist.length - 1].date);
    const candles = isSorted ? cachedHist : cachedHist.slice().sort((a: any, b: any) => String(a.date).localeCompare(String(b.date)));
    const n = candles.length;
    const latestCandle = candles[n - 1];
    const latestClose = Number(latestCandle.close || latestCandle.ltp || ltp);

    // 20-day historical volume statistics for Z-score and surge calculations
    const vList20 = candles.slice(-20).map((c: any) => Number(c.volume || 0));
    const avgVol20 = vList20.reduce((sum, v) => sum + v, 0) / Math.max(1, vList20.length);
    const variance20 = vList20.reduce((sum, v) => sum + Math.pow(v - avgVol20, 2), 0) / Math.max(1, vList20.length);
    const stdDevVol20 = Math.sqrt(variance20);
    const dailyZScore = stdDevVol20 > 0 ? Number(((dailyVol - avgVol20) / stdDevVol20).toFixed(2)) : 0;
    const dailySurgeRatio = avgVol20 > 0 ? Number((dailyVol / avgVol20).toFixed(2)) : (Number(stock.volumeSurgeRatio) || 1.0);
    const dailyShocker = dailyZScore >= 1.5 || dailySurgeRatio >= 1.8;

    const computeSlice = (barsCount: number) => {
      const k = Math.min(barsCount, n - 1);
      const startBar = candles[n - 1 - k];
      const slice = candles.slice(n - k);
      const startPrice = Number(startBar.close || startBar.ltp || latestClose);
      const pChange = startPrice > 0 ? +(((latestClose - startPrice) / startPrice) * 100).toFixed(2) : 0;
      const volume = slice.reduce((sum: number, c: any) => sum + Number(c.volume || 0), 0);
      const turnover = slice.reduce((sum: number, c: any) => sum + Number(c.turnover || (Number(c.volume || 0) * Number(c.close || 0)) || 0), 0);
      const high = Math.max(latestClose, ...slice.map((c: any) => Number(c.high || c.close || 0)));
      const low = Math.min(latestClose, ...slice.map((c: any) => Number(c.low || c.close || latestClose)).filter((v: number) => v > 0));

      const avgVolInSlice = volume / Math.max(1, k);
      const volumeSurgeRatio = avgVolInSlice > 0 ? +(dailyVol / avgVolInSlice).toFixed(2) : 1.0;
      const isBreakout = pChange > 5 && latestClose >= high * 0.98;

      const closes = candles.slice(Math.max(0, n - k - 14)).map((c: any) => Number(c.close || 0)).filter((v: number) => v > 0);
      const rsi = closes.length >= 15 ? calcWilderRsi(closes) : baseRsi;
      // True sample standard deviation across prior baseline bars (excluding current bar to avoid self-dilution)
      const baselineVols = candles.slice(Math.max(0, n - Math.max(20, k) - 1), Math.max(0, n - 1))
        .map((c: any) => Number(c.volume || 0))
        .filter((v: number) => Number.isFinite(v) && v > 0);
      let sliceZScore: number | null = dailyZScore;
      if (baselineVols.length >= 5) {
        const bMean = baselineVols.reduce((a: number, b: number) => a + b, 0) / baselineVols.length;
        const bVar = baselineVols.reduce((acc: number, v: number) => acc + Math.pow(v - bMean, 2), 0) / Math.max(1, baselineVols.length - 1);
        const bStd = Math.sqrt(Math.max(0, bVar));
        sliceZScore = bStd > 1e-6 ? Number(((dailyVol - bMean) / bStd).toFixed(2)) : 0;
      }
      const sliceProxy = {
        ...stock,
        ltp: latestClose,
        high,
        low,
        open: startPrice,
        pChange,
        volumeSurgeRatio,
        volumeZScore: sliceZScore
      };
      const stealth = calculateStealthAccumulationScore(
        sliceProxy,
        slice.length >= 5 ? slice : candles.slice(-25),
        realBroker
      );
      const tech = Math.max(10, Math.min(95, Math.round(baseTech + (rsi - 50) * 0.5 + pChange * 0.3)));

      return {
        pChange,
        volume: volume > 0 ? volume : Math.round(dailyVol * k),
        turnover: turnover > 0 ? turnover : Math.round(dailyTurnover * k),
        volumeSurgeRatio,
        volumeZScore: sliceZScore,
        isVolumeShocker: sliceZScore >= 1.5 || volumeSurgeRatio >= 1.8,
        high,
        low,
        open: startPrice,
        isBreakout,
        stealthAccumulation: stealth,
        rsi,
        technicalScore: tech,
        isHistoryPending: false,
      };
    };

    const result = {
      '1D': {
        pChange: dailyP,
        volume: dailyVol,
        turnover: dailyTurnover,
        volumeSurgeRatio: dailySurgeRatio,
        volumeZScore: dailyZScore,
        isVolumeShocker: dailyShocker,
        high: Number(stock.high) || ltp,
        low: Number(stock.low) || ltp,
        open: Number(stock.open || stock.openPrice || ltp || 0),
        isBreakout: Boolean(stock.isBreakout),
        stealthAccumulation: baseStealth,
        rsi: baseRsi,
        technicalScore: baseTech,
        isHistoryPending: false,
      },
      '1W': computeSlice(5),
      '1M': computeSlice(22),
      '3M': computeSlice(66),
      '6M': computeSlice(132),
      '1Y': computeSlice(250),
    };
    if (!activeDate) {
      tfMetricsCache.set(stock, result);
    }
    return result;
  }

  // Exchange-calibrated metrics when candles are pending fetch (DO NOT fabricate synthetic Z-scores)
  const fallbackSurge = Number(stock.volumeSurgeRatio) || 1.0;
  const fallbackZScore = (stock.volumeZScore != null && Number.isFinite(Number(stock.volumeZScore)))
    ? Number(stock.volumeZScore)
    : null;
  const fallbackShocker = (fallbackZScore != null && fallbackZScore >= 1.5) || fallbackSurge >= 1.8;

  const makePendingTf = (mult: number) => ({
    pChange: dailyP,
    volume: Math.round(dailyVol * mult),
    turnover: Math.round(dailyTurnover * mult),
    volumeSurgeRatio: fallbackSurge,
    volumeZScore: fallbackZScore,
    isVolumeShocker: fallbackShocker,
    high: Number(stock.high) || ltp,
    low: Number(stock.low) || ltp,
    isBreakout: false,
    stealthAccumulation: baseStealth,
    rsi: baseRsi,
    technicalScore: baseTech,
    isHistoryPending: true,
  });

  return {
    '1D': {
      pChange: dailyP,
      volume: dailyVol,
      turnover: dailyTurnover,
      volumeSurgeRatio: fallbackSurge,
      volumeZScore: fallbackZScore,
      isVolumeShocker: fallbackShocker,
      high: Number(stock.high) || ltp,
      low: Number(stock.low) || ltp,
      isBreakout: Boolean(stock.isBreakout),
      stealthAccumulation: baseStealth,
      rsi: baseRsi,
      technicalScore: baseTech,
      isHistoryPending: false,
    },
    '1W': makePendingTf(5),
    '1M': makePendingTf(22),
    '3M': makePendingTf(66),
    '6M': makePendingTf(132),
    '1Y': makePendingTf(250),
  };
}

// ── Universal screener: Powers sub-tabs with interactive TimeframeFilterBar where applicable ──
const EMPTY_SCREENER_STOCKS: any[] = [];

export function UniversalScreener({
  filterFn, sortFn, customCols = [], banner, insight, defaultLimit = null, cols, title, hideTimeframe = false, includeNonEquities = false,
  stocks: rawPropStocks, selectedDate: propSelectedDate = '', date: propDate = '', onSelectStock,
}: {
  filterFn?: (s: EnrichedStock, tf?: string) => any;
  sortFn?: (a: EnrichedStock, b: EnrichedStock, tf?: string) => number;
  customCols?: ColDef[];
  banner?: { type?: 'info' | 'success' | 'warning' | 'danger'; text: string };
  insight?: string;
  defaultLimit?: number | null;
  cols?: ColDef[];
  title?: string;
  hideTimeframe?: boolean;
  includeNonEquities?: boolean;
  stocks?: any[];
  selectedDate?: string;
  date?: string;
  onSelectStock?: (stock: any) => void;
}) {
  const propStocks = Array.isArray(rawPropStocks) ? rawPropStocks : EMPTY_SCREENER_STOCKS;
  const activeDate = String(propSelectedDate || propDate || '').trim();
  const [data, setData] = useState<any[]>([]);
  const [source, setSource] = useState('');
  const [loading, setLoading] = useState(() => {
    if (!activeDate && propStocks.length > 20) return false;
    if (!activeDate) {
      const cached = getCachedStocks();
      return !(cached && cached.length > 20);
    }
    return true;
  });
  const [timeframe, setTimeframe] = useState('1D');
  const [refreshing, setRefreshing] = useState(false);
  const [rawTotal, setRawTotal] = useState(() => (Array.isArray(NEPSE_UNIVERSE) && NEPSE_UNIVERSE.length) || 247);
  const [fallbackNotice, setFallbackNotice] = useState('');
  const loadSeqRef = useRef(0);

  const loadData = async (activeTf = timeframe, isCancelled?: () => boolean) => {
    const seq = ++loadSeqRef.current;
    const stale = () => Boolean(isCancelled?.()) || seq !== loadSeqRef.current;
    try {
      let rawStocks: any[] | null = null;
      let src = 'cached-instant';
      if (activeDate) {
        setFallbackNotice('');
        const propMatchesDate = propStocks.length > 20 && propStocks.some(
          (s: any) => String(s?.businessDate || s?.tradeDate || s?.date || '').slice(0, 10) === activeDate
        );
        if (propMatchesDate) {
          rawStocks = propStocks;
          src = 'historical-session-props';
        } else {
          const res = await Promise.race([
            loadNepseData(activeDate),
            new Promise<any>((resolve) => setTimeout(() => resolve({ stocks: [], source: 'timeout' }), 12000))
          ]);
          rawStocks = res?.stocks || [];
          src = res?.source || 'historical-session';
        }
      } else {
        const cached = !activeDate ? getCachedStocks() : null;
        rawStocks = propStocks.length > 20 ? propStocks : (cached && cached.length > 20 ? cached : null);
        src = propStocks.length > 20 ? 'live-hub-props' : 'cached-instant';
        if (!rawStocks) {
          const res = await Promise.race([
            loadNepseData(activeDate),
            new Promise<any>((resolve) => setTimeout(() => resolve({ stocks: (!activeDate ? getCachedStocks() : []) || [], source: 'cached-fallback' }), 1500))
          ]);
          rawStocks = res?.stocks;
          src = res?.source;
        }
      }
      if (stale()) return;
      const stocks = includeNonEquities ? (rawStocks || []) : (rawStocks || []).filter((s) => isPureNepseEquity(s));
      if (rawStocks?.length) setRawTotal(stocks.length);

      // Pre-warm authentic price history for active securities non-blockingly with capped concurrency
      if (!hideTimeframe && !activeDate && activeTf !== '1D' && stocks?.length) {
        const topToWarm = stocks.slice(0, 10);
        mapWithConcurrency(
          topToWarm,
          2,
          (s) => (s?.symbol && !getCachedRealPriceHistory(s.symbol)) ? fetchPriceHistory(s.symbol, 365) : null
        ).catch(() => {});
      }

      // Pre-warm authentic static SQLite analytics (EMA20, true SMA50, Bollinger, ATR14, BCR3/SCR3, Operator Floor, Pivots)
      const staticAll = !activeDate ? await getTodayStaticAnalyticsDirect().catch(() => null) : null;
      const staticScrips = staticAll?.scrips || {};

      // Compute multi-timeframe horizon return and metrics for each stock
      const enrichedForTf = stocks.map((stock) => {
        const symKey = String(stock.symbol || '').toUpperCase().trim();
        const stStatic = symKey ? staticScrips[symKey] : null;
        const stOsc = stStatic?.short_term_static?.daily_oscillators || null;
        const stRisk = stStatic?.short_term_static?.volatility_and_risk || null;
        const stFlow = stStatic?.short_term_static?.smart_money_5d_flow || null;
        const stPiv = stStatic?.short_term_static?.pivot_points?.classic || null;

        const metricsMap = computeStockTimeframeMetrics(stock, activeDate);
        const tfMetrics = metricsMap[activeTf as keyof typeof metricsMap] || metricsMap['1D'];

        const o = Number(tfMetrics.open || stock.open || stock.openPrice || tfMetrics.low || stock.ltp || 0);
        const h = Number(tfMetrics.high || stock.high || stock.highPrice || stock.ltp || 100);
        const l = Number(tfMetrics.low || stock.low || stock.lowPrice || stock.ltp || 100);
        const c = Number(stock.ltp || stock.closePrice || 100);
        const range = Math.max(0.1, h - l);
        const body = Math.abs(c - o);
        const upperShadow = h - Math.max(c, o);
        const lowerShadow = Math.min(c, o) - l;
        const isGreen = c >= o;

        let pattern = stock.candlestickPattern;
        if (!pattern && h > l) {
          if (body <= 0.08 * range) pattern = 'Doji (Indecision)';
          else if (body >= 0.85 * range) pattern = isGreen ? 'Bullish Marubozu' : 'Bearish Marubozu';
          else if (lowerShadow >= 1.8 * body && upperShadow <= 0.25 * body) pattern = isGreen ? 'Hammer (Bullish)' : 'Hanging Man';
          else if (upperShadow >= 1.8 * body && lowerShadow <= 0.25 * body) pattern = isGreen ? 'Inverted Hammer' : 'Shooting Star (Bearish)';
          else if (body <= 0.3 * range && upperShadow >= 0.3 * range && lowerShadow >= 0.3 * range) pattern = 'Spinning Top';
          else if (Math.abs(stock.pChange || 0) >= 3.5) pattern = isGreen ? 'Strong Bullish Thrust' : 'Strong Bearish Breakdown';
        }

        const hi52 = Number(stock.high52w || stock.fiftyTwoWeekHigh || 0) || null;
        const lo52 = Number(stock.low52w || stock.fiftyTwoWeekLow || 0) || null;

        let dynamicDpi = Number(stock.dpi) || 50;
        let dpiDecision = 'Neutral / Hold';
        try {
          const dpiRes = calculateDecisionProbabilityIndex({
            ...stock,
            pChange: tfMetrics.pChange,
            volume: tfMetrics.volume,
            turnover: tfMetrics.turnover,
            rsi: tfMetrics.rsi,
            technicalScore: tfMetrics.technicalScore,
            stealthAccumulation: tfMetrics.stealthAccumulation,
            isBreakout: tfMetrics.isBreakout,
          });
          if (dpiRes) {
            dynamicDpi = typeof dpiRes === 'number' ? dpiRes : (dpiRes.dpi ?? dynamicDpi);
            dpiDecision = dpiRes.decision || dpiDecision;
          }
        } catch (_) {}

        const currentPChange = hideTimeframe ? (stock.pChange || 0) : tfMetrics.pChange;
        const currentScore = tfMetrics.technicalScore ?? stock.technicalScore ?? 50;
        const currentRating = currentScore >= 75 ? 'Strong Buy' : currentScore >= 60 ? 'Buy' : currentScore <= 35 ? 'Strong Sell' : currentScore <= 45 ? 'Sell' : 'Neutral';
        const cachedNepsePChange = Number(getCachedIndices()?.nepse?.pChange || 0);
        const rsSpread = Number((currentPChange - cachedNepsePChange).toFixed(2));
        const week52HighDist = hi52 > 0 ? Number((((c - hi52) / hi52) * 100).toFixed(2)) : null;
        const week52LowDist = lo52 > 0 ? Number((((c - lo52) / lo52) * 100).toFixed(2)) : null;

        const bcr3BuyPct = Number(stock.bcr3BuyPct ?? stock.brokerAnalysis?.bcr3BuyPct ?? stock.realBrokerAnalysis?.bcr3BuyPct ?? stFlow?.bcr3_buy_pct ?? 0);
        const bcr5BuyPct = Number(stock.bcr5BuyPct ?? stock.brokerAnalysis?.bcr5BuyPct ?? stock.realBrokerAnalysis?.bcr5BuyPct ?? 0);
        const bcr3SellPct = Number(stock.bcr3SellPct ?? stock.scr3SellPct ?? stock.brokerAnalysis?.bcr3SellPct ?? stock.realBrokerAnalysis?.bcr3SellPct ?? stFlow?.scr3_sell_pct ?? 0);
        const nbar = Number(stock.nbar ?? stock.brokerAnalysis?.nbar ?? stock.realBrokerAnalysis?.nbar ?? 1.0);
        const lbas = Number(stock.lbas ?? stock.brokerAnalysis?.lbas ?? stock.realBrokerAnalysis?.lbas ?? 0);
        const adSignal = stock.adSignal || stock.brokerAnalysis?.adSignal || stock.realBrokerAnalysis?.adSignal || 'Neutral';
        const adRatio = Number(stock.adRatio ?? stock.brokerAnalysis?.adRatio ?? stock.realBrokerAnalysis?.adRatio ?? 0);
        const topAccumulator = stock.topAccumulator || stock.brokerAnalysis?.topAccumulator || stock.brokerAnalysis?.topNetBuyers?.[0] || stock.realBrokerAnalysis?.topAccumulator || stock.realBrokerAnalysis?.topNetBuyers?.[0] || stock.realBrokerAnalysis?.leadAccumulator || null;
        const topDistributor = stock.topDistributor || stock.brokerAnalysis?.topDistributor || stock.brokerAnalysis?.topNetSellers?.[0] || stock.realBrokerAnalysis?.topDistributor || stock.realBrokerAnalysis?.topNetSellers?.[0] || stock.realBrokerAnalysis?.leadDistributor || null;

        // Distribution / churn flag: dimensionally consistent Rupee body-to-range ratio & upper-wick rejection
        // (never divides % pChange by Rs. range, and never flags clean +6% breakouts under NEPSE ±15% circuits)
        const _stealthScore = Number(tfMetrics.stealthAccumulation) || 50;
        const _vSurge = Number(tfMetrics.volumeSurgeRatio) || 1;
        const _highVal = Number(tfMetrics.high || stock.high || c);
        const _lowVal = Number(tfMetrics.low || stock.low || c);
        const _range = Math.max(0, _highVal - _lowVal);
        const _candleBodyRs = Math.abs(c - o);
        const _bodyToRange = _range > 0 ? (_candleBodyRs / _range) : 1;
        const _upperShadow = _range > 0 ? (_highVal - Math.max(c, o)) / _range : 0;
        const isChurnDistribution = Boolean(
          (_vSurge >= 1.8 && _range > 0 && (_bodyToRange <= 0.30 || _upperShadow >= 0.45)) ||
          (tfMetrics.isVolumeShocker && currentPChange <= 0.5 && _upperShadow >= 0.35) ||
          (_stealthScore < 32 && _vSurge >= 1.6 && currentPChange <= 0) ||
          (bcr3SellPct >= 45 && bcr3SellPct > bcr3BuyPct + 10) ||
          (adRatio <= -0.12)
        );

        return {
          ...stock,
          // Overwrite active metrics so sub-tab filterFn and sortFn naturally adapt to the selected horizon
          pChange: currentPChange,
          percentageChange: currentPChange,
          displayPChange: currentPChange,
          volume: hideTimeframe ? (stock.volume || 0) : tfMetrics.volume,
          totalTradedQuantity: hideTimeframe ? (stock.volume || 0) : tfMetrics.volume,
          turnover: hideTimeframe ? (stock.turnover || 0) : tfMetrics.turnover,
          totalTurnover: hideTimeframe ? (stock.turnover || 0) : tfMetrics.turnover,
          volumeSurgeRatio: tfMetrics.volumeSurgeRatio,
          volumeZScore: tfMetrics.volumeZScore ?? stock.volumeZScore ?? 0,
          isVolumeShocker: tfMetrics.isVolumeShocker ?? stock.isVolumeShocker ?? ((tfMetrics.volumeZScore ?? stock.volumeZScore ?? 0) >= 1.5),
          high: tfMetrics.high,
          low: tfMetrics.low,
          isBreakout: tfMetrics.isBreakout,
          stealthAccumulation: tfMetrics.stealthAccumulation,
          bcr3BuyPct,
          bcr5BuyPct,
          bcr3SellPct,
          scr3SellPct: bcr3SellPct,
          wyckoffPhase: stock.wyckoffPhase || stFlow?.wyckoff_phase || null,
          operatorCostFloor: Number(stFlow?.operator_cost_floor || 0) || null,
          vahPrice: Number(stFlow?.volume_profile_5d?.vah_price || 0) || null,
          pivotS1: Number(stPiv?.s1 || 0) || null,
          pivotR1: Number(stPiv?.r1 || 0) || null,
          ema20: stock.ema20 ?? stOsc?.ema_20 ?? null,
          sma50: stOsc?.sma_50 ?? stock.sma50 ?? stock.ema50 ?? null,
          sma200: stOsc?.sma_200 ?? stock.sma200 ?? null,
          bollinger: stock.bollinger ?? (stOsc?.bollinger?.upper ? {
            upper: stOsc.bollinger.upper,
            middle: stOsc.bollinger.middle_sma20,
            lower: stOsc.bollinger.lower,
            bandwidth: stOsc.bollinger.bandwidth_pct,
            isSqueeze: Boolean(stOsc.bollinger.is_squeeze),
          } : null),
          bbwPct: stock.bbwPct ?? stOsc?.bollinger?.bandwidth_pct ?? null,
          isSqueeze: Boolean(stock.isSqueeze || stOsc?.bollinger?.is_squeeze),
          atr14: stock.atr14 ?? stRisk?.atr_14 ?? null,
          atrPct: stock.atrPct ?? stRisk?.atr_pct_of_price ?? null,
          nbar,
          lbas,
          adSignal,
          adRatio,
          topAccumulator,
          topDistributor,
          isChurnDistribution,
          rsi: tfMetrics.rsi,
          technicalScore: currentScore,
          technicalRating: currentRating,
          rsSpread,
          week52HighDist,
          week52LowDist,
          dpi: dynamicDpi,
          dpiDecision,
          displayHorizon: hideTimeframe ? '1D' : activeTf,
          dailyPChange: stock.pChange,
          dailyVolume: stock.volume,
          dailyTurnover: stock.turnover,
          candlestickPattern: pattern,
          high52w: hi52,
          low52w: lo52,
          floatTurnoverPct: Number(stock.floatTurnoverPct) || (Number(stock.marketCap) > 0 ? +((Number(tfMetrics.turnover || stock.turnover || 0) / Number(stock.marketCap)) * 100).toFixed(2) : null),
        };
      });

      if (stale()) return;

      let processed = [...enrichedForTf];
      if (filterFn) {
        processed = processed.filter(s => filterFn(s, hideTimeframe ? '1D' : activeTf));
      }
      if (sortFn) processed = processed.sort((a, b) => sortFn(a, b, hideTimeframe ? '1D' : activeTf));
      else processed = processed.sort((a, b) => (b.displayPChange || 0) - (a.displayPChange || 0));

      if (defaultLimit) processed = processed.slice(0, defaultLimit);
      setData(processed);
      setFallbackNotice('');
      setSource(activeDate ? `${src} (${activeDate})` : src);
    } catch (_) {}
    if (!stale()) setLoading(false);
  };

  useEffect(() => {
    let active = true;
    if (activeDate) {
      setLoading(true);
    }
    loadData(hideTimeframe ? '1D' : timeframe, () => !active);
    return () => { active = false; };
  }, [timeframe, hideTimeframe, activeDate, propStocks]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadData(hideTimeframe ? '1D' : timeframe);
    setRefreshing(false);
  };

  const dynamicCols: ColDef[] = cols || [
    ...DEFAULT_COLS.map(c => {
      if (c.key === 'pChange') {
        return {
          ...c,
          label: hideTimeframe || timeframe === '1D' ? '% Chg' : `${timeframe} % Chg`,
          format: (v: any, row: any) => {
            const val = hideTimeframe ? (row?.dailyPChange ?? row?.pChange ?? v) : (row?.displayPChange ?? v);
            return val != null ? `${val > 0 ? '+' : ''}${Number(val).toFixed(2)}%` : '—';
          },
          colorFn: (v: any, row: any) => ((hideTimeframe ? (row?.dailyPChange ?? row?.pChange ?? v ?? 0) : (row?.displayPChange ?? v ?? 0)) >= 0 ? '#16a34a' : '#dc2626')
        };
      }
      if (c.key === 'volume') {
        return { ...c, label: hideTimeframe || timeframe === '1D' ? 'Volume' : `${timeframe} Vol` };
      }
      if (c.key === 'turnover') {
        return { ...c, label: hideTimeframe || timeframe === '1D' ? 'Turnover' : `${timeframe} Turnover` };
      }
      return c;
    }),
    ...customCols
  ];

  if (loading) return <Spinner text="Scanning all listed NEPSE securities…" />;
  return (
    <div className="w-full max-w-7xl mx-auto px-1 py-1.5 sm:px-4 sm:py-5 space-y-3">
      {/* Interactive Timeframe Filter Bar placed on sub-tabs that genuinely benefit from multi-horizon analysis */}
      {!hideTimeframe && (
        <TimeframeFilterBar
          timeframe={timeframe}
          onSelectTimeframe={setTimeframe}
          asOf={activeDate || undefined}
          title={title}
          onRefresh={handleRefresh}
          isRefreshing={refreshing}
        />
      )}

      {fallbackNotice && <InfoBanner type="info">{fallbackNotice}</InfoBanner>}
      {banner && <InfoBanner type={(banner.type as any) || 'info'}>{banner.text}</InfoBanner>}
      {data.length === 0 ? (
        <InfoBanner type="warning">No stocks match this criteria for timeframe {hideTimeframe ? '1D' : timeframe}. Try again during market hours (11 AM – 3 PM NPT, Mon–Fri) or check a different filter.</InfoBanner>
      ) : (
        <>
          <SourceBar count={data.length} source={source} totalCount={rawTotal} />
          <DataTable data={data} cols={dynamicCols} onRowClick={onSelectStock} />
          {insight && <Insight>{insight}</Insight>}
        </>
      )}
    </div>
  );
}

// ── Multi-timeframe momentum ──
export function StockMomentumAnalyzer({ stocks = [], initialSymbol = 'NABIL' }: { stocks?: any[]; initialSymbol?: string } = {}) {
  const [symbol, setSymbol] = useState('');
  const [allSymbols, setAllSymbols] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [metrics, setMetrics] = useState<any>(null);
  const [error, setError] = useState('');
  const [selectedTf, setSelectedTf] = useState('1M');
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    fetchAllSecurities().then((r) => {
      if (r?.data) setAllSymbols(r.data.map((s: any) => s.symbol).filter(Boolean).sort());
    });
    const initSym = (initialSymbol || 'NABIL').trim().toUpperCase();
    setSymbol(initSym);
    analyzeWith(initSym);
  }, []);

  const POPULAR_SYMBOLS = ['NABIL', 'SHIVM', 'CHCL', 'CIT', 'GBIME', 'HDL', 'NRIC', 'NICA'];

  const analyzeWith = async (targetSymbol: string) => {
    if (!targetSymbol) return;
    setLoading(true); setMetrics(null); setError('');
    try {
      const history = await fetchPriceHistory(targetSymbol, 400);
      if (!history || history.length === 0) throw new Error('No price history found for this stock.');

      // Ensure sorted newest first
      const sorted = [...history].sort((a, b) => new Date(b.date || b.time).getTime() - new Date(a.date || a.time).getTime());
      const today = parseFloat(String(sorted[0].close));

      const getChange = (daysAgo: number) => {
        if (sorted.length <= daysAgo) {
          if (daysAgo === 1 && sorted.length >= 2) {
            const past = parseFloat(String(sorted[1].close));
            return past ? ((today - past) / past) * 100 : 0;
          }
          return null;
        }
        const past = parseFloat(String(sorted[daysAgo].close));
        if (!past) return null;
        return ((today - past) / past) * 100;
      };

      const getConsolidated = (days: number) => {
        const slice = sorted.slice(0, Math.min(days, sorted.length));
        const high = Math.max(...slice.map((d) => parseFloat(String(d.high)) || 0));
        const low = Math.min(...slice.map((d) => parseFloat(String(d.low)) || Infinity));
        const vol = slice.reduce((a, c) => a + (parseFloat(String(c.volume)) || 0), 0);
        const turnover = slice.reduce((a, c) => a + (parseFloat(String(c.turnover)) || ((parseFloat(String(c.volume)) || 0) * (parseFloat(String(c.close)) || 0))), 0);
        const avgPrice = vol > 0 ? (turnover / vol) : today;
        return {
          high: isFinite(high) ? high : today,
          low: isFinite(low) ? low : today,
          volume: vol,
          turnover,
          avgPrice,
          candlesCount: slice.length
        };
      };

      // NOTE: sorted[] is indexed by trading days (one candle per session), NOT calendar days.
      // 1W = 5 sessions, 1M = 22, 3M = 66, 6M = 132, 1Y = 250 (NEPSE trading days)
      setMetrics({
        '1D': { change: getChange(1),  ...getConsolidated(1) },
        '1W': { change: getChange(5),  ...getConsolidated(5) },
        '1M': { change: getChange(22), ...getConsolidated(22) },
        '3M': { change: getChange(66), ...getConsolidated(66) },
        '6M': { change: getChange(132), ...getConsolidated(132) },
        '1Y': { change: getChange(250), ...getConsolidated(250) },
        currentPrice: today,
        lastDate: sorted[0].date || sorted[0].time,
      });
    } catch (e: any) { setError(e.message || 'Failed to fetch price history.'); }
    setLoading(false);
  };

  const analyze = () => analyzeWith(symbol);

  const handleStockSelect = (s: string) => {
    setSymbol(s);
    if (s) {
      analyzeWith(s);
    } else {
      setMetrics(null);
      setError('');
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    if (symbol) await analyzeWith(symbol);
    setRefreshing(false);
  };

  const activeData = metrics ? metrics[selectedTf] : null;

  return (
    <div className="w-full max-w-7xl mx-auto px-1 py-1.5 sm:px-4 sm:py-5 space-y-3 sm:space-y-4">
      <TimeframeFilterBar
        timeframe={selectedTf}
        onSelectTimeframe={setSelectedTf}
        title={symbol ? `${symbol} Historical Multi-Timeframe Matrix` : 'Stock Multi-Timeframe Consolidated Engine'}
        asOf={metrics ? metrics.lastDate : undefined}
        onRefresh={symbol ? handleRefresh : undefined}
        isRefreshing={refreshing}
      />

      <InfoBanner type="success">
        <strong>Consolidated Multi-Horizon Returns:</strong> Select any timeframe (1D, 1W, 1M, 3M, 6M, 1Y) to inspect aggregated price range, volume, turnover, and VWAP calculated from NEPSE official trade history.
      </InfoBanner>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%', marginBottom: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <StockSearchSelect
            value={symbol}
            onChange={handleStockSelect}
            placeholder="Search 350+ NEPSE securities…"
            stocks={stocks}
          />
        </div>
        <button
          type="button"
          onClick={analyze}
          disabled={!symbol || loading}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '10px 18px',
            borderRadius: 12,
            background: !symbol || loading ? 'rgba(255, 255, 255, 0.05)' : '#2563eb',
            color: !symbol || loading ? '#64748b' : '#ffffff',
            border: 'none',
            fontSize: 13,
            fontWeight: 800,
            cursor: !symbol || loading ? 'not-allowed' : 'pointer',
            whiteSpace: 'nowrap',
            flexShrink: 0,
            boxShadow: !symbol || loading ? 'none' : '0 4px 12px rgba(37, 99, 235, 0.3)',
            transition: 'all 0.15s ease'
          }}
        >
          {loading ? <RefreshCw size={14} className="animate-spin" /> : <Activity size={14} />}
          <span>{loading ? 'Analyzing…' : 'Analyze Momentum'}</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 pb-1">
        <span className="text-[11px] font-bold text-slate-400">Popular:</span>
        {POPULAR_SYMBOLS.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => handleStockSelect(s)}
            className={`rounded-lg px-2.5 py-1 text-xs font-bold transition-all border ${
              symbol === s
                ? 'bg-blue-600/30 border-blue-500 text-blue-300'
                : 'bg-slate-800/60 border-slate-700/60 text-slate-300 hover:bg-slate-700 hover:text-white'
            }`}
          >
            {s}
          </button>
        ))}
      </div>

      {error && <InfoBanner type="danger">{error}</InfoBanner>}
      {loading && <Spinner text={`Calculating historical consolidated returns for ${symbol}…`} />}

      {metrics && (
        <div className="space-y-4 pt-2">
          {/* Active Timeframe Focal Card */}
          {activeData && activeData.change !== null && (
            <div className="rounded-2xl border border-blue-900/60 bg-gradient-to-r from-blue-950/40 via-slate-900/80 to-slate-900/60 p-4 shadow-lg">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
                <div className="flex items-center gap-2">
                  <span className="rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-black text-white">{selectedTf} HORIZON</span>
                  {(() => {
                    const chg = Number(activeData.change || 0);
                    const hi = Number(activeData.high || 0);
                    const lo = Number(activeData.low || 0);
                    const stObj = stocks.find(s => String(s.symbol || '').toUpperCase() === symbol.toUpperCase()) || {};
                    const currPrice = Number(metrics?.currentPrice || metrics?.ltp || stObj.ltp || stObj.closePrice || hi || 0);
                    const proxy = {
                      ...stObj,
                      symbol,
                      ltp: currPrice,
                      high: hi || currPrice,
                      low: lo || currPrice,
                      pChange: chg,
                      volumeSurgeRatio: Number(stObj.volumeSurgeRatio || 1.0)
                    };
                    const cachedHist = getCachedRealPriceHistory(symbol);
                    const score = calculateStealthAccumulationScore(
                      proxy,
                      Array.isArray(cachedHist) && cachedHist.length >= 5 ? cachedHist : [],
                      undefined
                    );
                    const isDistribution = (chg > 6 && (hi - lo) / Math.max(lo, 1) > 0.08) || chg > 12 || score < 35;
                    const adLabel = isDistribution ? 'Distribution'
                      : score >= 65 ? 'Stealth Accumulation'
                      : score >= 50 ? 'Moderate Accumulation'
                      : chg < -5 ? 'Markdown'
                      : 'Neutral';
                    const adColor = isDistribution
                      ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                      : adLabel.includes('Accumulation')
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                      : adLabel === 'Markdown'
                      ? 'bg-red-900/30 text-red-300 border-red-700/40'
                      : 'bg-slate-800 text-slate-300 border-slate-700';
                    return (
                      <span className={`rounded-lg px-2.5 py-1 text-xs font-black border ${adColor}`}>
                        {adLabel} ({score}/100)
                      </span>
                    );
                  })()}
                  <h3 className="m-0 text-lg font-black text-white">{symbol} Performance</h3>
                </div>
                <div className="text-xs text-slate-300">
                  LTP: <strong className="font-mono text-emerald-400 text-sm">Rs. {metrics.currentPrice}</strong> (as of {metrics.lastDate})
                </div>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
                <div>
                  <div className="text-[11px] font-semibold text-slate-400 uppercase">{selectedTf} Return</div>
                  <div className={`text-2xl font-black font-mono ${Number(activeData.change || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {Number(activeData.change || 0) >= 0 ? '+' : ''}{(Number(activeData.change) || 0).toFixed(2)}%
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold text-slate-400 uppercase">Period High</div>
                  <div className="text-base font-bold font-mono text-emerald-300">Rs. {(Number(activeData.high) || 0).toFixed(1)}</div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold text-slate-400 uppercase">Period Low</div>
                  <div className="text-base font-bold font-mono text-rose-300">Rs. {(Number(activeData.low) || 0).toFixed(1)}</div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold text-slate-400 uppercase">Price Range</div>
                  <div className="text-base font-bold font-mono text-slate-200">Rs. {(Number(activeData.high || 0) - Number(activeData.low || 0)).toFixed(1)}</div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold text-slate-400 uppercase">Consolidated Vol</div>
                  <div className="text-base font-bold font-mono text-blue-300">
                    {Number(activeData.volume || 0) > 1e6 ? `${(Number(activeData.volume) / 1e6).toFixed(2)}M` : Number(activeData.volume || 0).toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold text-slate-400 uppercase">Weighted Avg (VWAP)</div>
                  <div className="text-base font-bold font-mono text-amber-300">Rs. {(Number(activeData.avgPrice) || 0).toFixed(1)}</div>
                </div>
              </div>
            </div>
          )}

          {/* Matrix Cards for all 6 Periods */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {['1D', '1W', '1M', '3M', '6M', '1Y'].map((tf) => {
              const d = metrics[tf];
              if (!d || d.change === null) return null;
              const isUp = Number(d.change || 0) >= 0;
              const isCurrent = tf === selectedTf;
              return (
                <div
                  key={tf}
                  onClick={() => setSelectedTf(tf)}
                  className={`cursor-pointer rounded-xl border p-3.5 transition-all ${
                    isCurrent ? 'ring-2 ring-blue-500 scale-[1.02]' : 'hover:scale-[1.01]'
                  } ${isUp ? 'border-emerald-800/60 bg-emerald-950/30' : 'border-rose-800/60 bg-rose-950/30'}`}
                >
                  <div className="mb-1 flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-400">
                    <span>{tf} Return</span>
                    {isCurrent && <span className="rounded bg-blue-600 px-1 py-0.2 text-[9px] text-white">ACTIVE</span>}
                  </div>
                  <div className={`mb-2 text-xl font-black font-mono ${isUp ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {isUp ? '+' : ''}{(Number(d.change) || 0).toFixed(2)}%
                  </div>
                  <div className="flex justify-between border-t border-slate-800/80 pt-1.5 text-[11px] text-slate-400">
                    <div>H: <strong className="font-mono text-emerald-400">{(Number(d.high) || 0).toFixed(0)}</strong></div>
                    <div>L: <strong className="font-mono text-rose-400">{(Number(d.low) || 0).toFixed(0)}</strong></div>
                  </div>
                  <div className="mt-1 flex justify-between border-t border-slate-800/50 pt-1 text-[10px] text-slate-500 font-mono">
                    <span>Vol: {Number(d.volume || 0) > 1e6 ? `${(Number(d.volume) / 1e6).toFixed(1)}M` : Number(d.volume || 0).toLocaleString()}</span>
                    <span>VWAP: Rs. {(Number(d.avgPrice) || 0).toFixed(0)}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Consolidated Data Table */}
          <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/40">
            <table className="w-full border-collapse text-left text-xs text-slate-300">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-900/90 text-slate-400 text-[11px] uppercase tracking-wider">
                  <th className="px-3.5 py-2.5 font-bold">Horizon</th>
                  <th className="px-3.5 py-2.5 font-bold">Return %</th>
                  <th className="px-3.5 py-2.5 font-bold">Period High</th>
                  <th className="px-3.5 py-2.5 font-bold">Period Low</th>
                  <th className="px-3.5 py-2.5 font-bold">Price Spread</th>
                  <th className="px-3.5 py-2.5 font-bold">Traded Volume</th>
                  <th className="px-3.5 py-2.5 font-bold">VWAP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50">
                {['1D', '1W', '1M', '3M', '6M', '1Y'].map((tf) => {
                  const d = metrics[tf];
                  if (!d || d.change === null) return null;
                  const isUp = Number(d.change || 0) >= 0;
                  const range = Number(d.high || 0) - Number(d.low || 0);
                  const isCurrent = tf === selectedTf;
                  return (
                    <tr
                      key={tf}
                      onClick={() => setSelectedTf(tf)}
                      className={`cursor-pointer transition-colors ${
                        isCurrent ? 'bg-blue-950/30' : 'hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="px-3.5 py-2.5 font-bold text-white">
                        <span className="flex items-center gap-1.5">
                          {isCurrent && <span className="h-1.5 w-1.5 rounded-full bg-blue-400" />}
                          {tf}
                        </span>
                      </td>
                      <td className={`px-3.5 py-2.5 font-black font-mono ${isUp ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {isUp ? '+' : ''}{(Number(d.change) || 0).toFixed(2)}%
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-emerald-300">Rs. {(Number(d.high) || 0).toFixed(1)}</td>
                      <td className="px-3.5 py-2.5 font-mono text-rose-300">Rs. {(Number(d.low) || 0).toFixed(1)}</td>
                      <td className="px-3.5 py-2.5 font-mono text-slate-400">Rs. {(Number(range) || 0).toFixed(1)}</td>
                      <td className="px-3.5 py-2.5 font-mono text-slate-300">{Number(d.volume || 0).toLocaleString()}</td>
                      <td className="px-3.5 py-2.5 font-mono text-amber-300">Rs. {(Number(d.avgPrice) || 0).toFixed(1)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <h4 className="mb-2.5 font-bold text-white text-sm">🎯 Quantitative Trend & Breakout Signals</h4>
            <div className="grid gap-2">
              {metrics['1M']?.change != null && metrics['1M'].change < 5 && metrics['1M'].change > -5 && metrics['1W']?.change != null && metrics['1W'].change > 2 && (
                <div className="rounded-lg border border-emerald-800/60 bg-emerald-950/40 p-2.5 text-xs text-emerald-200">✅ <strong>Bullish Breakout:</strong> 1-month consolidation ending with strong weekly momentum.</div>
              )}
              {metrics['6M']?.change != null && metrics['6M'].change > 30 && metrics['1M']?.change != null && metrics['1M'].change < 0 && (
                <div className="rounded-lg border border-amber-800/60 bg-amber-950/40 p-2.5 text-xs text-amber-200">⚠️ <strong>Trend Pullback:</strong> Strong 6-month uptrend experiencing short-term correction — watch primary support.</div>
              )}
              {metrics['1Y']?.change != null && metrics['1Y'].change < -20 && metrics['1M']?.change != null && metrics['1M'].change > 5 && (
                <div className="rounded-lg border border-blue-800/60 bg-blue-950/40 p-2.5 text-xs text-blue-200">🔄 <strong>Reversal Candidate:</strong> Long-term downtrend reversing with fresh institutional accumulation.</div>
              )}
              {metrics['1Y']?.change != null && metrics['1Y'].change > 40 && (
                <div className="rounded-lg border border-emerald-800/60 bg-emerald-950/40 p-2.5 text-xs text-emerald-200">🚀 <strong>Long-term Outperformer:</strong> Compounding steadily across cycles — use minor dips for accumulation.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Market summary ──
export function MarketSummaryService({ selectedDate, date }: { selectedDate?: string; date?: string } = {}) {
  const activeDate = selectedDate || date || '';
  const [data, setData] = useState<any>(null);
  const [indices, setIndices] = useState<any[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [timeframe, setTimeframe] = useState('1D');
  const [refreshing, setRefreshing] = useState(false);
  const [nepseHistory, setNepseHistory] = useState<any[]>([]);
  const loadSeqRef = useRef(0);

  const runLoad = async (isCancelled: () => boolean) => {
    const seq = ++loadSeqRef.current;
    try {
      const fetchPair = Promise.all([
        fetchMarketSummary(activeDate),
        fetchIndices(activeDate),
      ]).then(([m, idx]) => {
        if (isCancelled() || loadSeqRef.current !== seq) return;
        setData(m?.data ?? null);
        const validIndices = Array.isArray(idx?.data)
          ? idx.data.filter((item: any) => {
              const val = Number(item?.value);
              if (!item || !Number.isFinite(val) || val <= 0) return false;
              return true;
            })
          : [];
        setIndices(validIndices);
      }).catch(() => {});

      await Promise.race([fetchPair, new Promise((r) => setTimeout(r, 7500))]);
      if (isCancelled() || loadSeqRef.current !== seq) return;
      setLoading(false);

      // Background non-blocking load for multi-session historical timeframes
      fetchPriceHistory('NEPSE', 365)
        .then(hist => {
          if (!isCancelled() && loadSeqRef.current === seq && Array.isArray(hist) && hist.length > 0) {
            setNepseHistory(hist);
          }
        })
        .catch(() => {});
    } catch (_) {
      if (!isCancelled() && loadSeqRef.current === seq) setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    runLoad(() => cancelled);
    return () => { cancelled = true; };
  }, [activeDate]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await runLoad(() => false);
    setRefreshing(false);
  };

  const tfStats = useMemo(() => {
    if (!data) return null;
    const currentVal = Number(data.nepseIndex || 2500);
    const dailyChangePct = Number(data.changePercent || 0);

    if (timeframe === '1D' || !nepseHistory || nepseHistory.length < 2) {
      return {
        changePercent: dailyChangePct,
        totalTurnover: Number(data.totalTurnover || 0),
        totalTradedShares: Number(data.totalTradedShares || 0),
        totalTransactions: Number(data.totalTransactions || 0),
      };
    }

    const barsMap: Record<string, number> = { '1W': 5, '1M': 22, '3M': 66, '6M': 132, '1Y': 250 };
    const bars = barsMap[timeframe] || 1;
    const sorted = nepseHistory.slice().sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    const k = Math.min(bars, sorted.length - 1);
    const startBar = sorted[sorted.length - 1 - k];
    const startVal = Number(startBar.close || startBar.ltp || currentVal);
    const changePct = startVal > 0 ? +(((currentVal - startVal) / startVal) * 100).toFixed(2) : dailyChangePct;

    const slice = sorted.slice(sorted.length - k);
    const vol = slice.reduce((sum, c) => sum + Number(c.volume || 0), 0);
    const turnover = slice.reduce((sum, c) => sum + Number(c.turnover || (c.volume * c.close) || 0), 0);

    return {
      changePercent: changePct,
      totalTurnover: turnover > 0 ? turnover : (data.totalTurnover || 0) * k,
      totalTradedShares: vol > 0 ? vol : (data.totalTradedShares || 0) * k,
      totalTransactions: (data.totalTransactions || 0) * k,
    };
  }, [data, nepseHistory, timeframe]);

  if (loading) return <Spinner text="Loading market summary…" />;
  if (!data) return <InfoBanner type="warning">Market summary temporarily unavailable. Please try again in a moment.</InfoBanner>;

  const activeTurnover = tfStats?.totalTurnover || data.totalTurnover || 0;
  const activeVolume = tfStats?.totalTradedShares || data.totalTradedShares || 0;
  const activeTx = tfStats?.totalTransactions || data.totalTransactions || 0;
  const activeChg = tfStats?.changePercent ?? data.changePercent ?? 0;

  return (
    <div className="space-y-4">
      <TimeframeFilterBar
        timeframe={timeframe}
        onSelectTimeframe={setTimeframe}
        title="NEPSE Market Summary & Breadth"
        onRefresh={handleRefresh}
        isRefreshing={refreshing}
      />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <StatCard label="NEPSE Index" value={(Number.isFinite(Number(data?.nepseIndex)) && Number(data.nepseIndex) > 0) ? Number(data.nepseIndex).toLocaleString() : '—'} big />
        <StatCard label={`${timeframe} Change`} value={Number.isFinite(activeChg) ? `${activeChg > 0 ? '+' : ''}${activeChg.toFixed(2)}%` : '—'} color={activeChg >= 0 ? '#16a34a' : '#dc2626'} big />
        <StatCard label={`${timeframe} Turnover`} value={Number.isFinite(activeTurnover) && activeTurnover > 0 ? `Rs. ${(activeTurnover / 1e9).toFixed(2)}B` : '—'} />
        <StatCard label={`${timeframe} Volume`} value={Number.isFinite(activeVolume) && activeVolume > 0 ? activeVolume.toLocaleString() : '—'} />
        <StatCard label={`${timeframe} Trades`} value={Number.isFinite(activeTx) && activeTx > 0 ? activeTx.toLocaleString() : '—'} />
        <StatCard label="Status" value={data.marketStatus || 'CLOSED'} color={data.marketStatus === 'OPEN' ? '#16a34a' : '#dc2626'} />
      </div>
      <div className="grid grid-cols-3 gap-3">
        <StatCard label="Advances" value={data.advances ?? '—'} color="#16a34a" big />
        <StatCard label="Declines" value={data.declines ?? '—'} color="#dc2626" big />
        <StatCard label="Unchanged" value={data.unchanged ?? '—'} color="#64748b" big />
      </div>
      {indices.length > 0 && (
        <>
          <h4 className="mb-2 mt-5 text-sm font-extrabold uppercase tracking-wide text-slate-500">Sector Sub-Indices</h4>
          <DataTable data={indices} cols={[
            { key: 'name', label: 'Index', bold: true },
            { key: 'value', label: 'Value', align: 'right', format: (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) > 0) ? Number(v).toLocaleString() : '—' },
            { key: 'changePercent', label: '% Chg', align: 'right', format: (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))) ? `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(2)}%` : '—', colorFn: (v) => (Number(v) >= 0 ? '#16a34a' : '#dc2626') },
          ]} />
        </>
      )}
    </div>
  );
}

// ── Top performers ──
export function TopPerformersService({
  type,
  selectedDate,
  date,
  stocks: propStocks,
}: {
  type: 'gainers' | 'losers' | 'volume' | 'turnover' | 'transactions';
  selectedDate?: string;
  date?: string;
  stocks?: any[];
}) {
  const activeDate = selectedDate || date || '';
  const [data, setData] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [timeframe, setTimeframe] = useState('1D');
  const [refreshing, setRefreshing] = useState(false);

  const loadData = async (activeTf = timeframe, isCancelled?: () => boolean) => {
    setLoading(true);
    try {
      const fnMap: any = { gainers: fetchTopGainers, losers: fetchTopLosers, volume: fetchTopVolume, turnover: fetchTopTurnover, transactions: fetchTopTransactions };
      let d: any[] = [];

      // Fast path for 1D: query the dedicated date-aware endpoint first without blocking on full universe load
      if (activeTf === '1D') {
        try {
          const r: any = await (fnMap[type] || fetchTopGainers)(activeDate);
          if (r?.data && r.data.length > 0) {
            d = r.data.filter((s: any) => isPureNepseEquity(s));
          }
        } catch (_) {}
      }

      if (!d.length) {
        const { stocks: rawStocks } = (propStocks && propStocks.length > 0 && !activeDate)
          ? { stocks: propStocks }
          : await loadNepseData(activeDate);
        if (isCancelled?.()) return;
        const stocks = (rawStocks || []).filter((s) => isPureNepseEquity(s));

        // Pre-warm authentic price history for top active securities non-blockingly with capped concurrency
        if (activeTf !== '1D' && stocks?.length) {
          const topPool = stocks.slice(0, 10);
          mapWithConcurrency(
            topPool,
            2,
            (s) => (s?.symbol && !getCachedRealPriceHistory(s.symbol)) ? fetchPriceHistory(s.symbol, 365) : null
          ).catch(() => {});
        }

        const mapped = (stocks || []).map(s => {
          const metricsMap = computeStockTimeframeMetrics(s);
          const tfMetrics = metricsMap[activeTf as keyof typeof metricsMap] || metricsMap['1D'];
          return {
            ...s,
            periodChange: tfMetrics.pChange,
            pChange: tfMetrics.pChange,
            volume: tfMetrics.volume,
            totalTradedQuantity: tfMetrics.volume,
            turnover: tfMetrics.turnover,
            totalTurnover: tfMetrics.turnover,
            volumeSurgeRatio: tfMetrics.volumeSurgeRatio,
            high: tfMetrics.high,
            low: tfMetrics.low,
            isBreakout: tfMetrics.isBreakout,
          };
        });

        if (type === 'gainers') d = [...mapped].sort((a, b) => (Number(b.pChange) || 0) - (Number(a.pChange) || 0)).slice(0, 30);
        else if (type === 'losers') d = [...mapped].sort((a, b) => (Number(a.pChange) || 0) - (Number(b.pChange) || 0)).slice(0, 30);
        else if (type === 'volume') d = [...mapped].sort((a, b) => (Number(b.volume) || 0) - (Number(a.volume) || 0)).slice(0, 30);
        else if (type === 'turnover') d = [...mapped].sort((a, b) => (Number(b.turnover) || 0) - (Number(a.turnover) || 0)).slice(0, 30);
        else d = [...mapped].sort((a, b) => (Number(b.transactions) || 0) - (Number(a.transactions) || 0)).slice(0, 30);
      }

      if (!isCancelled?.()) setData(d);
    } catch (_) {}
    if (!isCancelled?.()) setLoading(false);
  };

  useEffect(() => {
    let cancelled = false;
    loadData(timeframe, () => cancelled);
    return () => { cancelled = true; };
  }, [type, timeframe, activeDate, propStocks]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadData(timeframe);
    setRefreshing(false);
  };

  if (loading) return <Spinner />;
  return (
    <div className="space-y-4">
      <TimeframeFilterBar
        timeframe={timeframe}
        onSelectTimeframe={setTimeframe}
        title={`Top Performers (${type.toUpperCase()})`}
        onRefresh={handleRefresh}
        isRefreshing={refreshing}
      />
      <InfoBanner type="info">Top movers from exchange records — live during trading hours (Mon–Fri 11 AM – 3 PM NPT).</InfoBanner>
      <DataTable data={data} cols={[
        {
          key: 'symbol',
          label: 'Company / Symbol',
          bold: true,
          format: (v, row) => (
            <div className="flex flex-col">
              <span className="font-bold text-white">{v || row?.symbol}</span>
              <span className="text-[10px] text-slate-400 font-normal truncate max-w-[150px]">
                {row?.companyName || row?.name || row?.securityName || v}
              </span>
            </div>
          )
        },
        { key: 'ltp', label: 'LTP', align: 'right', format: (v, row) => `Rs. ${(v || row.closePrice || 0).toLocaleString()}` },
        {
          key: 'pChange',
          label: `${timeframe} % Change`,
          align: 'right',
          format: (v, row) => {
            const val = row?.periodChange ?? v ?? row?.percentageChange;
            return val != null ? `${val > 0 ? '+' : ''}${Number(val).toFixed(2)}%` : '—';
          },
          colorFn: (v, row) => ((row?.periodChange ?? v ?? row?.percentageChange ?? 0) >= 0 ? '#16a34a' : '#dc2626')
        },
        { key: 'volume', label: 'Volume', align: 'right', format: (v, row) => (v || row.totalTradedQuantity)?.toLocaleString() || '—' },
        { key: 'turnover', label: 'Turnover', align: 'right', format: (v, row) => { const t = Number(v ?? row?.totalTurnover ?? 0); return t > 0 ? `Rs. ${(t / 1e6).toFixed(1)}M` : '—'; } },
        ...(type === 'transactions' ? [{ key: 'transactions', label: 'Trades', align: 'right' as const, bold: true, format: (v: any, row: any) => { const tx = Number(v ?? row?.totalTransactions ?? row?.totalTrades ?? 0); return tx > 0 ? tx.toLocaleString() : '—'; } }] : []),
      ]} />
    </div>
  );
}

function checkIpoStatus(closeDateStr?: string, openDateStr?: string, initialStatus?: string): string {
  let status = initialStatus || 'Active';
  const stUpper = String(status).toUpperCase();
  if (stUpper.includes('CLOSE') || stUpper.includes('EXPIRE') || stUpper.includes('ENDED')) {
    return 'Closed';
  }
  if (!closeDateStr || closeDateStr === '—') return status;
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const match = String(closeDateStr).trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (match) {
      const year = parseInt(match[1], 10);
      const month = parseInt(match[2], 10) - 1;
      const day = parseInt(match[3], 10);

      const targetDate = year > 2060 ? bsToAd(year, month + 1, day) : new Date(year, month, day);
      if (targetDate < today) {
        return 'Closed';
      }
      const diffMs = targetDate.getTime() - today.getTime();
      const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
      if (diffDays <= 2 && diffDays >= 0) {
        return 'Closing Soon';
      }
    }

    if (openDateStr) {
      const oMatch = String(openDateStr).trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
      if (oMatch) {
        const oYear = parseInt(oMatch[1], 10);
        const oMonth = parseInt(oMatch[2], 10) - 1;
        const oDay = parseInt(oMatch[3], 10);
        const oDate = oYear > 2060 ? bsToAd(oYear, oMonth + 1, oDay) : new Date(oYear, oMonth, oDay);
        if (oDate > today) return 'Upcoming';
      }
    }
  } catch (_) {}
  return status;
}

// ── IPOs ──
export function IPOTracker({ type }: { type: 'current' | 'results' }) {
  const [data, setData] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [timeframe, setTimeframe] = useState('1M');
  const [refreshing, setRefreshing] = useState(false);

  const loadData = async () => {
    setLoading(true);
    try {
      if (type === 'current') {
        const liveRes = await fetchIPOListings();
        if (liveRes && Array.isArray(liveRes) && liveRes.length > 0) {
          setData(liveRes.map((item: any) => {
            const computedStatus = checkIpoStatus(item.closeDate || item.issueCloseDate, item.openDate || item.issueOpenDate, item.status);
            return {
              ...item,
              companyName: item.companyName || item.name || item.scrip || '—',
              shareType: item.shareType || item.type || 'IPO',
              issuePrice: item.issuePrice || item.price || 100,
              openDate: item.openDate || '—',
              closeDate: item.closeDate || '—',
              status: computedStatus,
              units: item.units,
              issueManager: item.issueManager,
              sector: item.sector,
            };
          }));
          setLoading(false);
          return;
        }
      } else {
        const resCompanies = await fetchIPOResultCompanies().catch(() => null);
        const list = Array.isArray(resCompanies) ? resCompanies : (Array.isArray(resCompanies?.data) ? resCompanies.data : []);
        if (list.length > 0) {
          setData(list.map((item: any) => ({
            ...item,
            companyName: item.companyName || item.name || item.scrip || '—',
            shareType: item.shareType || item.type || 'Allotment Result',
            issuePrice: item.issuePrice || item.price || 100,
            openDate: item.openDate || '—',
            closeDate: item.allotmentDate || item.closeDate || '—',
            status: 'Alloted',
            units: item.units,
            issueManager: item.issueManager || 'CDSC / Registrar',
            sector: item.sector || 'General',
          })));
          setLoading(false);
          return;
        }
      }
      setData([]);
    } catch (_) {}
    setLoading(false);
  };

  useEffect(() => {
    loadData();
  }, [type]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadData();
    setRefreshing(false);
  };

  if (loading) return <TableSkeleton rows={6} cols={5} />;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 bg-slate-900/60 p-3.5 rounded-2xl border border-slate-800">
        <div>
          <h3 className="text-base font-bold text-white tracking-wide">{type === 'current' ? 'Active & Upcoming IPOs' : 'Recent IPO Allotment Results'}</h3>
          <p className="text-xs text-slate-400">{type === 'current' ? 'Public equity issues open for ASBA application via CDSC MeroShare.' : 'Official IPO allotment results published by CDSC & issue managers.'}</p>
        </div>
        <button
          onClick={handleRefresh}
          disabled={refreshing}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 border border-slate-700 transition"
        >
          <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>
      {!data.length ? (
        <InfoBanner type="info">{type === 'current' ? 'No IPOs currently open. Check back later or visit CDSC MeroShare.' : 'No recent IPO results available.'}</InfoBanner>
      ) : (
        <>
          <InfoBanner>{type === 'current' ? 'Apply through MeroShare (meroshare.cdsc.com.np) before the closing date. Minimum 10 units at Rs. 100.' : 'Results published by CDSC. Refunds are automatic to your bank account.'}</InfoBanner>
          <DataTable data={data} cols={[
            {
              key: 'companyName',
              label: 'Company',
              bold: true,
              format: (v, r) => (
                <div className="flex flex-col">
                  <span className="font-bold text-white text-xs">{r?.companyName || r?.name || r?.scrip || v || '—'}</span>
                  <div className="flex items-center gap-1.5 text-[10px] text-slate-400 mt-0.5">
                    {r?.scrip && <span className="font-mono text-blue-400 font-semibold">{r.scrip}</span>}
                    {r?.sector && <span>• {r.sector}</span>}
                    {r?.issueManager && <span className="truncate max-w-[140px] text-slate-500">({r.issueManager})</span>}
                  </div>
                </div>
              ),
            },
            {
              key: 'shareType',
              label: 'Type',
              format: (v, r) => {
                const t = String(r?.shareType || r?.type || v || 'IPO').toUpperCase();
                let badgeClass = 'bg-blue-950/70 text-blue-300 border-blue-800/60';
                if (t.includes('RIGHT')) badgeClass = 'bg-purple-950/70 text-purple-300 border-purple-800/60';
                else if (t.includes('MUTUAL') || t.includes('MF')) badgeClass = 'bg-amber-950/70 text-amber-300 border-amber-800/60';
                else if (t.includes('LOCAL') || t.includes('PROJECT')) badgeClass = 'bg-cyan-950/70 text-cyan-300 border-cyan-800/60';
                else if (t.includes('FPO')) badgeClass = 'bg-indigo-950/70 text-indigo-300 border-indigo-800/60';
                else if (t.includes('MIGRANT') || t.includes('FOREIGN')) badgeClass = 'bg-rose-950/70 text-rose-300 border-rose-800/60';
                else if (t.includes('ORDINARY') || t.includes('PUBLIC')) badgeClass = 'bg-emerald-950/70 text-emerald-300 border-emerald-800/60';
                return (
                  <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold tracking-wider border ${badgeClass}`}>
                    {t}
                  </span>
                );
              },
            },
            {
              key: 'openDate',
              label: 'Opens',
              format: (v) => <span className="font-mono text-xs text-slate-300">{v || '—'}</span>,
            },
            {
              key: 'closeDate',
              label: 'Closes / Status',
              format: (v, r) => {
                const st = String(r?.status || '').toUpperCase();
                const isNearing = st.includes('NEAR') || st.includes('CLOSING') || st.includes('SOON');
                const isClosed = st.includes('CLOSE');
                return (
                  <div className="flex flex-col gap-0.5">
                    <span className="font-mono text-xs text-slate-200">{v || '—'}</span>
                    {r?.status && (
                      <span className={`inline-block w-fit text-[9px] px-1.5 py-0.5 rounded font-semibold uppercase tracking-wider ${
                        isClosed ? 'bg-red-950/60 text-red-400 border border-red-800/50' :
                        isNearing ? 'bg-amber-950/60 text-amber-400 border border-amber-800/50' :
                        'bg-emerald-950/60 text-emerald-400 border border-emerald-800/50'
                      }`}>
                        {r.status}
                      </span>
                    )}
                  </div>
                );
              },
            },
            {
              key: 'issuePrice',
              label: 'Price / Units',
              align: 'right',
              format: (v, r) => {
                const pr = r?.issuePrice ?? r?.price ?? v;
                const priceStr = pr != null ? (String(pr).startsWith('Rs') ? String(pr) : `Rs. ${Number(pr).toLocaleString()}`) : 'Rs. 100';
                const units = r?.units ? Number(r.units).toLocaleString() + ' kitta' : null;
                return (
                  <div className="flex flex-col items-end">
                    <span className="font-mono font-bold text-emerald-400 text-xs">{priceStr}</span>
                    {units && <span className="text-[10px] font-mono text-slate-400">{units}</span>}
                  </div>
                );
              },
            },
          ]} />
        </>
      )}
    </div>
  );
}

// ── News ──
export function NewsService() {
  type NewsSourceKey = 'all' | 'sharesansar' | 'merolagani' | 'nepalipaisa' | 'clickmandu' | 'karobar' | 'bizshala' | 'bikashnews' | 'arthakendra' | 'arthasarokar';
  type NewsSortMode = 'latest' | 'impact' | 'trending';

  const [data, setData] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<string>('');
  const [selectedSource, setSelectedSource] = useState<NewsSourceKey>('all');
  const [sortMode, setSortMode] = useState<NewsSortMode>('latest');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const handleOpenArticle = (item: any) => {
    if (!item) return;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('dravyashree_open_news', {
        detail: {
          action: 'OPEN_NEWS',
          title: item.title || item.headline,
          body: item.body || item.summary || item.description,
          summary: item.summary || item.description,
          url: item.url || item.link,
          link: item.url || item.link,
          source: item.source || 'Financial News',
          date: item.date || item.pubDate || 'Latest',
          symbol: item.symbol || '',
          image: item.image || null,
          paragraphs: item.paragraphs
        }
      }));
    }
  };

  const loadData = async (force = false) => {
    let timerId: ReturnType<typeof setTimeout> | null = null;
    try {
      const newsPromise = fetchMarketNews(force).then((liveNews) => {
        if (liveNews && Array.isArray(liveNews) && liveNews.length > 0) {
          setData(liveNews);
          setLastUpdated(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
        }
        return liveNews;
      }).catch(() => []);

      const timeoutFallback = new Promise<any>((resolve) => {
        timerId = setTimeout(() => resolve([]), 4000);
      });
      await Promise.race([newsPromise, timeoutFallback]);
    } catch (_) {} finally {
      if (timerId) clearTimeout(timerId);
    }
    setLoading(false);
  };

  useEffect(() => {
    loadData(false);
  }, []);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadData(true);
    setRefreshing(false);
  };

  const SOURCE_CONFIG: Record<string, { label: string; badgeBg: string; badgeColor: string; badgeBorder: string }> = {
    sharesansar: { label: 'ShareSansar', badgeBg: 'rgba(59, 130, 246, 0.15)', badgeColor: '#60a5fa', badgeBorder: 'rgba(59, 130, 246, 0.35)' },
    merolagani: { label: 'MeroLagani', badgeBg: 'rgba(16, 185, 129, 0.15)', badgeColor: '#34d399', badgeBorder: 'rgba(16, 185, 129, 0.35)' },
    nepalipaisa: { label: 'Nepali Paisa', badgeBg: 'rgba(34, 197, 94, 0.15)', badgeColor: '#4ade80', badgeBorder: 'rgba(34, 197, 94, 0.35)' },
    clickmandu: { label: 'Clickmandu', badgeBg: 'rgba(99, 102, 241, 0.15)', badgeColor: '#818cf8', badgeBorder: 'rgba(99, 102, 241, 0.35)' },
    karobar: { label: 'Karobar Daily', badgeBg: 'rgba(245, 158, 11, 0.15)', badgeColor: '#fbbf24', badgeBorder: 'rgba(245, 158, 11, 0.35)' },
    bizshala: { label: 'Bizshala', badgeBg: 'rgba(20, 184, 166, 0.15)', badgeColor: '#2dd4bf', badgeBorder: 'rgba(20, 184, 166, 0.35)' },
    bikashnews: { label: 'BikashNews', badgeBg: 'rgba(14, 165, 233, 0.15)', badgeColor: '#38bdf8', badgeBorder: 'rgba(14, 165, 233, 0.35)' },
    arthakendra: { label: 'Artha Kendra', badgeBg: 'rgba(168, 85, 247, 0.15)', badgeColor: '#c084fc', badgeBorder: 'rgba(168, 85, 247, 0.35)' },
    arthasarokar: { label: 'Artha Sarokar', badgeBg: 'rgba(244, 63, 94, 0.15)', badgeColor: '#fb7185', badgeBorder: 'rgba(244, 63, 94, 0.35)' },
  };

  const getSourceMeta = (srcString: string) => {
    const s = String(srcString || '').toLowerCase();
    if (s.includes('sharesansar')) return SOURCE_CONFIG.sharesansar;
    if (s.includes('merolagani')) return SOURCE_CONFIG.merolagani;
    if (s.includes('nepali paisa') || s.includes('nepalipaisa')) return SOURCE_CONFIG.nepalipaisa;
    if (s.includes('clickmandu')) return SOURCE_CONFIG.clickmandu;
    if (s.includes('sarokar') || s.includes('arthasarokar') || s.includes('artha karobar')) return SOURCE_CONFIG.arthasarokar;
    if (s.includes('kendra') || s.includes('arthakendra')) return SOURCE_CONFIG.arthakendra;
    if (s.includes('karobar')) return SOURCE_CONFIG.karobar;
    if (s.includes('bizshala')) return SOURCE_CONFIG.bizshala;
    if (s.includes('bikash')) return SOURCE_CONFIG.bikashnews;
    return { label: srcString || 'Financial News', badgeBg: 'rgba(100, 116, 139, 0.15)', badgeColor: '#94a3b8', badgeBorder: 'rgba(100, 116, 139, 0.35)' };
  };

  const filteredData = useMemo(() => {
    let list = data;
    if (selectedSource !== 'all') {
      list = list.filter(item => {
        const src = String(item.source || '').toLowerCase();
        if (selectedSource === 'sharesansar') return src.includes('sharesansar');
        if (selectedSource === 'merolagani') return src.includes('merolagani');
        if (selectedSource === 'nepalipaisa') return src.includes('nepali paisa') || src.includes('nepalipaisa');
        if (selectedSource === 'clickmandu') return src.includes('clickmandu');
        if (selectedSource === 'karobar') return src.includes('karobar') && !src.includes('artha');
        if (selectedSource === 'bizshala') return src.includes('bizshala');
        if (selectedSource === 'bikashnews') return src.includes('bikash');
        if (selectedSource === 'arthakendra') return src.includes('kendra');
        if (selectedSource === 'arthasarokar') return src.includes('sarokar') || src.includes('artha karobar');
        return true;
      });
    }
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      list = list.filter(item => {
        const title = String(item.title || '').toLowerCase();
        const summary = String(item.summary || item.description || '').toLowerCase();
        const src = String(item.source || '').toLowerCase();
        return title.includes(q) || summary.includes(q) || src.includes(q);
      });
    }

    // Deduplicate cross-portal news so identical stories from different portals are consolidated
    const deduped = deduplicateNews(list, selectedSource);

    // Sort news according to user's desired sorting order
    return sortNews(deduped, sortMode);
  }, [data, selectedSource, searchQuery, sortMode]);

  const sourceTabs: { key: NewsSourceKey; label: string; count: number }[] = useMemo(() => {
    const allDeduped = deduplicateNews(data, 'all');
    return [
      { key: 'all', label: 'All Portals', count: allDeduped.length },
      { key: 'sharesansar', label: 'ShareSansar', count: data.filter(d => String(d.source || '').toLowerCase().includes('sharesansar')).length },
      { key: 'merolagani', label: 'MeroLagani', count: data.filter(d => String(d.source || '').toLowerCase().includes('merolagani')).length },
      { key: 'nepalipaisa', label: 'Nepali Paisa', count: data.filter(d => { const s = String(d.source || '').toLowerCase(); return s.includes('nepali paisa') || s.includes('nepalipaisa'); }).length },
      { key: 'clickmandu', label: 'Clickmandu', count: data.filter(d => String(d.source || '').toLowerCase().includes('clickmandu')).length },
      { key: 'karobar', label: 'Karobar Daily', count: data.filter(d => { const s = String(d.source || '').toLowerCase(); return s.includes('karobar') && !s.includes('artha'); }).length },
      { key: 'bizshala', label: 'Bizshala', count: data.filter(d => String(d.source || '').toLowerCase().includes('bizshala')).length },
      { key: 'bikashnews', label: 'BikashNews', count: data.filter(d => String(d.source || '').toLowerCase().includes('bikash')).length },
      { key: 'arthakendra', label: 'Artha Kendra', count: data.filter(d => String(d.source || '').toLowerCase().includes('kendra')).length },
      { key: 'arthasarokar', label: 'Artha Sarokar', count: data.filter(d => { const s = String(d.source || '').toLowerCase(); return s.includes('sarokar') || s.includes('artha karobar'); }).length },
    ];
  }, [data]);

  if (loading) return <Spinner text="Fetching multi-portal economic & financial news…" />;
  return (
    <div className="space-y-4">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-900/60 p-3.5 rounded-2xl border border-slate-800">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-base font-bold text-white tracking-wide">Nepali Economic & Financial News Feed</h3>
            <span className="text-[10px] px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-300 border border-blue-500/30 font-semibold">
              ⚡ Prioritized by NEPSE & Stock Impact
            </span>
            {lastUpdated && (
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-medium">
                Live • Updated {lastUpdated}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Aggregated coverage from 9 leading economic portals: ShareSansar, MeroLagani, Nepali Paisa, Clickmandu, Karobar Daily, Bizshala, BikashNews, Artha Kendra & Artha Sarokar.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleRefresh}
            disabled={refreshing}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 border border-slate-700 transition active:scale-95 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Keyword Search Bar */}
      <div className="relative">
        <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Filter headlines by stock symbol or topic (e.g., NABIL, Dividend, NRB, Monetary Policy, IPO, Right Share)..."
          className="w-full bg-slate-900/80 border border-slate-700/70 rounded-xl pl-9 pr-16 py-2 text-xs text-white placeholder-slate-400 focus:outline-none focus:border-blue-500 transition"
        />
        {searchQuery && (
          <button
            onClick={() => setSearchQuery('')}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white text-xs font-medium px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 cursor-pointer"
          >
            Clear
          </button>
        )}
      </div>

      {/* News Sorting & Deduplication Controls Bar */}
      <div className="flex items-center justify-between gap-2 flex-wrap bg-slate-900/80 px-3 py-2 rounded-xl border border-slate-800">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider mr-1">Sort:</span>
          <button
            type="button"
            onClick={() => setSortMode('latest')}
            className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
              sortMode === 'latest'
                ? 'bg-blue-600 text-white shadow-sm ring-1 ring-blue-400/40'
                : 'bg-slate-800 text-slate-300 hover:text-white hover:bg-slate-700 border border-slate-700/50'
            }`}
            title="Sort newest published articles first"
          >
            <Clock size={12} />
            <span>Latest (नयाँ)</span>
          </button>
          <button
            type="button"
            onClick={() => setSortMode('impact')}
            className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
              sortMode === 'impact'
                ? 'bg-amber-600 text-white shadow-sm ring-1 ring-amber-400/40'
                : 'bg-slate-800 text-slate-300 hover:text-white hover:bg-slate-700 border border-slate-700/50'
            }`}
            title="Sort by highest NEPSE dividend, policy & stock impact first"
          >
            <span>⚡ High Impact (महत्वपूर्ण)</span>
          </button>
          <button
            type="button"
            onClick={() => setSortMode('trending')}
            className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer flex items-center gap-1.5 ${
              sortMode === 'trending'
                ? 'bg-emerald-600 text-white shadow-sm ring-1 ring-emerald-400/40'
                : 'bg-slate-800 text-slate-300 hover:text-white hover:bg-slate-700 border border-slate-700/50'
            }`}
            title="Sort stories covered across multiple news portals first"
          >
            <Flame size={12} />
            <span>Most Covered (धेरै पोर्टल)</span>
          </button>
        </div>

        <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
          <span className="inline-block w-2 h-2 rounded-full bg-emerald-400"></span>
          <span>
            Deduplication: <strong>Active</strong> ({filteredData.length} unique stories) · Sort:{' '}
            <strong>{sortMode === 'impact' ? 'High Impact' : sortMode === 'trending' ? 'Most Covered' : 'Latest'}</strong>
          </span>
        </div>
      </div>

      {/* Source Filter Tabs */}
      {data.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1.5 scrollbar-none">
          {sourceTabs.map((tab) => {
            const isSelected = selectedSource === tab.key;
            return (
              <button
                key={tab.key}
                onClick={() => setSelectedSource(tab.key)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer flex items-center gap-1.5 ${
                  isSelected
                    ? 'bg-blue-600 text-white shadow-sm ring-1 ring-blue-400/40'
                    : 'bg-slate-800/80 text-slate-400 hover:text-white border border-slate-700/50'
                }`}
              >
                <span>{tab.label}</span>
                <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-semibold ${isSelected ? 'bg-blue-700/80 text-white' : 'bg-slate-700/60 text-slate-300'}`}>
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {!filteredData.length ? (
        <InfoBanner type="warning">
          {searchQuery ? `No articles matching "${searchQuery}". Try a different keyword.` : 'News feed unavailable. Try clicking Refresh to reload.'}
        </InfoBanner>
      ) : (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {filteredData.slice(0, 90).map((n, i) => {
              const meta = getSourceMeta(n.source);
              const dateStr = n.date || n.pubDate || 'Latest';
              const articleUrl = n.url || n.link || '';
              return (
                <div
                  key={i}
                  role="button"
                  tabIndex={0}
                  onClick={() => handleOpenArticle(n)}
                  style={{
                    backgroundColor: 'rgba(15, 23, 42, 0.85)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    borderRadius: 14,
                    padding: '14px 16px',
                    cursor: 'pointer',
                    userSelect: 'none',
                    WebkitTapHighlightColor: 'transparent',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    transition: 'all 0.15s ease',
                    boxShadow: '0 2px 8px rgba(0, 0, 0, 0.25)'
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'rgba(59, 130, 246, 0.5)'; }}
                  onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.08)'; }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {n.impactType && (n.impactScore || 0) >= 35 && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3.5,
                            fontSize: 12,
                            fontWeight: 800,
                            letterSpacing: '0.02em',
                            padding: '1.5px 6.5px',
                            borderRadius: 4,
                            backgroundColor: (n.impactScore || 0) >= 65 ? 'rgba(234, 179, 8, 0.15)' : 'rgba(16, 185, 129, 0.15)',
                            color: (n.impactScore || 0) >= 65 ? '#facc15' : '#34d399',
                            border: `1px solid ${(n.impactScore || 0) >= 65 ? 'rgba(234, 179, 8, 0.35)' : 'rgba(16, 185, 129, 0.35)'}`,
                          }}>
                            <span>⚡ {n.impactType}</span>
                            {(n.impactScore || 0) >= 65 && <span style={{ opacity: 0.85, fontSize: 12 }}>• High Impact</span>}
                          </span>
                        </div>
                      )}
                      <div style={{ fontSize: 13.5, fontWeight: 700, color: '#f8fafc', lineHeight: 1.4 }}>
                        {n.title}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          fontSize: 12,
                          fontWeight: 700,
                          color: '#60a5fa',
                          backgroundColor: 'rgba(59, 130, 246, 0.12)',
                          border: '1px solid rgba(59, 130, 246, 0.3)',
                          padding: '3px 8px',
                          borderRadius: 6
                        }}
                      >
                        <span>Read</span>
                        <ExternalLink size={12} />
                      </span>
                    </div>
                  </div>

                  {n.summary && (
                    <div style={{
                      fontSize: 12,
                      color: '#94a3b8',
                      lineHeight: 1.45,
                      marginTop: -2,
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden'
                    }}>
                      {n.summary}
                    </div>
                  )}

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, fontSize: 12, color: '#94a3b8' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: 4,
                        fontSize: 12,
                        backgroundColor: meta.badgeBg,
                        color: meta.badgeColor,
                        border: `1px solid ${meta.badgeBorder}`
                      }}>
                        {meta.label}
                      </span>
                      <span>•</span>
                      <span>{dateStr}</span>
                    </div>

                    {articleUrl && (
                      <span
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenArticle(n);
                        }}
                        style={{
                          color: '#60a5fa',
                          fontSize: 12,
                          cursor: 'pointer',
                          fontWeight: 700
                        }}
                      >
                        Read Story ↗
                      </span>
                    )}
                  </div>

                  {n.otherSources && n.otherSources.length > 0 && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        flexWrap: 'wrap',
                        paddingTop: 6,
                        marginTop: 2,
                        borderTop: '1px solid rgba(255, 255, 255, 0.05)',
                        fontSize: 12
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <span style={{ color: '#94a3b8', fontSize: 12, fontWeight: 700 }}>
                        Also covered by:
                      </span>
                      {n.otherSources.map((os: any, oIdx: number) => {
                        const oMeta = getSourceMeta(os.source);
                        return (
                          <span
                            key={oIdx}
                            role="button"
                            tabIndex={0}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenArticle(os);
                            }}
                            title={`Read ${oMeta.label} version: "${os.title}"`}
                            style={{
                              padding: '1.5px 6.5px',
                              borderRadius: 4,
                              fontSize: 12,
                              fontWeight: 800,
                              cursor: 'pointer',
                              backgroundColor: oMeta.badgeBg,
                              color: oMeta.badgeColor,
                              border: `1px solid ${oMeta.badgeBorder}`,
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3.5,
                              transition: 'opacity 0.15s ease'
                            }}
                            onMouseEnter={(e) => (e.currentTarget.style.opacity = '0.75')}
                            onMouseLeave={(e) => (e.currentTarget.style.opacity = '1')}
                          >
                            <span>{oMeta.label}</span>
                            <ExternalLink size={8} />
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

    </div>
  );
}

// ── 🏆 Daily Prime Breakout & Buy-Zone Pick Dedicated Service ──
export function PrimePickService({ stocks = [], onSelectStock }: { stocks?: any[]; onSelectStock?: (stk: any) => void }) {
  const [loadedStocks, setLoadedStocks] = useState<any[]>(stocks);
  const [loading, setLoading] = useState(stocks.length === 0);

  useEffect(() => {
    if (stocks && stocks.length > 0) {
      setLoadedStocks(stocks);
      setLoading(false);
    } else {
      setLoading(true);
      loadNepseData().then(res => {
        if (res?.stocks) setLoadedStocks(res.stocks);
        setLoading(false);
      }).catch(() => setLoading(false));
    }
  }, [stocks]);

  const rankedCandidates = useMemo(() => {
    const list = loadedStocks;
    if (!Array.isArray(list) || list.length === 0) return [];
    const pool = list.filter(s => {
      if (!isPureNepseEquity(s)) return false;
      const pCh = Number(s.pChange || 0);
      const vol = Number(s.volume || s.totalTradedQuantity || 0);
      const ltp = Number(s.ltp || s.price || 0);
      return ltp > 50 && pCh >= -1.5 && pCh <= 14.0 && (vol > 80 || Number(s.turnover) > 80000);
    });

    const candidates = pool.length > 0 ? pool : list;

    // Filter out institutional broker dumping and negative earnings
    const validCandidates = candidates.filter(s => {
      const sym = String(s.symbol || s.scrip || '').toUpperCase().trim();

      // Broker dumping check
      const brokerData = s.brokerAnalysis || s.realBrokerAnalysis || getCachedRealBrokerAnalysis(sym);
      if (brokerData) {
        const adRatio = Number(brokerData.adRatio || 0);
        const topSellers = brokerData.topNetSellers || brokerData.topSellers || [];
        const totalVol = Number(brokerData.totalVolume || 1);
        const netDumpVol = topSellers.slice(0, 3).reduce((sum: number, b: any) => sum + Math.abs(Number(b.netQty || b.sellQty || 0)), 0);
        const netDumpRatio = netDumpVol / Math.max(1, totalVol);
        if (adRatio <= -0.10 || (netDumpRatio >= 0.20 && adRatio < 0)) {
          return false;
        }
      }

      // Fundamental health check (strictly block verified loss-makers and NRB dividend-freeze NPL breaches)
      const hasEps = s.eps !== undefined && s.eps !== null && s.eps !== '' && Number.isFinite(Number(s.eps));
      const eps = hasEps ? Number(s.eps) : 0;
      if (hasEps && eps <= 0) {
        return false;
      }
      const npl = s.npl != null && s.npl !== '' && Number.isFinite(Number(s.npl)) ? Number(s.npl) : null;
      if (npl !== null && npl > 5.0) {
        return false;
      }

      return true;
    });

    // Do NOT silently fall back to dumped / loss-making stocks when none pass quality gates
    const finalPool = validCandidates;

    const scored = finalPool.map(s => {
      const pCh = Number(s.pChange || 0);
      const to = Number(s.turnover || (s.ltp * s.volume) || 0);
      const vol = Number(s.volume || s.totalTradedQuantity || 0);
      const ltp = Number(s.ltp || s.price || 100);
      const sym = String(s.symbol || s.scrip || '').toUpperCase().trim();

      // Smooth continuous momentum score calibrated to NEPSE ±15% circuit limit
      let momScore = 20;
      if (pCh >= 1.0 && pCh <= 10.0) {
        momScore = 20 + (pCh * 2.0); // optimal healthy thrust
      } else if (pCh > 10.0) {
        momScore = Math.max(15, 40 - (pCh - 10.0) * 4.0); // parabolic extension penalty near 15% circuit ceiling
      } else if (pCh > 0) {
        momScore = 15 + (pCh * 5.0);
      } else {
        momScore = Math.max(5, 15 + (pCh * 3.0));
      }

      const liqScore = Math.min(35, (to / 1e7) * 3);
      const volScore = Math.min(30, (vol / 10000) * 5);

      // Hydro Seasonality check
      const sector = String(s.sector || s.sectorName || '');
      const hydro = getHydroSeasonality(sector);
      const hydroAdjustment = hydro.isHydro ? (hydro.isDrySeason ? -8 : 6) : 0;

      // Broker accumulation bonus
      const brokerData = s.brokerAnalysis || s.realBrokerAnalysis || getCachedRealBrokerAnalysis(sym);
      const brokerBonus = (brokerData && Number(brokerData.adRatio || 0) > 0.05) ? 8 : 0;

      // Verified RVOL only (never fabricate from single-session volume)
      const rawRvol = s.rvol ?? s.volumeSurgeRatio ?? (s.avgVolume20D && Number(s.avgVolume20D) > 0 ? +(vol / Number(s.avgVolume20D)).toFixed(2) : null);
      const rvolVal = rawRvol != null && Number.isFinite(Number(rawRvol)) ? Number(rawRvol) : null;

      // Distribution penalty: high pChange + high volume = churn, not a prime pick
      const isDistChurn = (pCh > 6 && (rvolVal ?? 0) > 2.2) || pCh > 12;
      const distPenalty = isDistChurn ? -25 : 0;

      const compositeScore = Math.min(98, Math.max(35, +(46 + momScore * 0.50 + liqScore * 0.30 + volScore * 0.20 + hydroAdjustment + brokerBonus + distPenalty).toFixed(1)));

      // Dynamic ATR-based Corridor using multi-horizon engine
      const atrEst = Math.max(ltp * 0.02, Number(s.high || ltp) - Number(s.low || ltp));
      const dynTargets = calculateMultiHorizonTargets(ltp, s.high52w || s.high52, s.low52w || s.low52, atrEst, pCh, sym);
      const entryLow = Number(dynTargets.entryZone.min);
      const entryHigh = Number(dynTargets.entryZone.max);
      const target1 = Number(dynTargets.target1.price);
      const target2 = Number(dynTargets.target2.price);
      const stopLoss = Number(dynTargets.stopLoss.price);

      return {
        ...s,
        compositeScore,
        entryLow,
        entryHigh,
        target1,
        target2,
        stopLoss,
        rvol: rvolVal,
        catalyst: (pCh > 6 && (rvolVal ?? 0) > 2.0) ? 'Distribution Alert: Operator Offloading into Retail'
          : pCh > 10 ? 'Near Upper Circuit — Euphoria / Churn Risk'
          : pCh > 2.5 ? 'Bullish Volume Breakout + Momentum Expansion'
          : pCh > 0 ? 'Support Rebound + Accumulation Base'
          : pCh > -3 ? 'Consolidation Dip — Watch for Reversal'
          : 'Active Markdown — Avoid Entry'
      };
    });

    scored.sort((a, b) => b.compositeScore - a.compositeScore);
    return scored;
  }, [loadedStocks]);

  if (loading) {
    return <Spinner text="Scanning 350+ NEPSE securities for Daily Prime Setup..." />;
  }

  const topPick = rankedCandidates[0];
  const runnersUp = rankedCandidates.slice(1, 6);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Header Overview Banner */}
      <div style={{
        background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.15), rgba(6, 78, 59, 0.25))',
        border: '1px solid rgba(16, 185, 129, 0.4)',
        borderRadius: 16,
        padding: '16px 18px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: 10
      }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 22 }}>🏆</span>
            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 900, color: '#ffffff' }}>
              Daily Prime Breakout & Buy-Zone Pick Engine
            </h3>
          </div>
          <p style={{ margin: '4px 0 0 30px', fontSize: 12, color: '#cbd5e1' }}>
            Algorithmic daily pick scanning 350+ NEPSE scrips for active volume surges, clean support rebounds & asymmetric risk/reward.
          </p>
        </div>
        <span style={{
          fontSize: 12,
          fontWeight: 800,
          padding: '3px 10px',
          borderRadius: 99,
          background: 'rgba(16, 185, 129, 0.25)',
          color: '#34d399',
          border: '1px solid rgba(16, 185, 129, 0.4)'
        }}>
          Live Verified Universe ({rankedCandidates.length} evaluated)
        </span>
      </div>

      {/* ── Spotlight #1 Prime Pick ── */}
      {topPick ? (
        <div style={{
          borderRadius: 18,
          background: 'linear-gradient(135deg, #0f172a, #162036)',
          border: '1.5px solid rgba(16, 185, 129, 0.5)',
          padding: '20px',
          boxShadow: '0 12px 35px rgba(0, 0, 0, 0.6), 0 0 25px rgba(16, 185, 129, 0.15)',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          position: 'relative'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 900, color: '#34d399', letterSpacing: '0.05em', textTransform: 'uppercase' }}>
                ⭐ #1 Prime Pick of the Day
              </div>
              <div
                onClick={() => onSelectStock && onSelectStock(topPick)}
                style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, marginTop: 3 }}
              >
                <span style={{ fontSize: 24, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                  {topPick.symbol}
                </span>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#94a3b8', background: 'rgba(255,255,255,0.08)', padding: '2px 8px', borderRadius: 6 }}>
                  {topPick.sector}
                </span>
              </div>
              <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 2 }}>{topPick.name || topPick.companyName}</div>
            </div>

            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 22, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                Rs. {Number(topPick.ltp || 0).toLocaleString()}
              </div>
              <div style={{ fontSize: 12, fontWeight: 800, color: (topPick.pChange || 0) >= 0 ? '#34d399' : '#f87171' }}>
                {(topPick.pChange || 0) >= 0 ? '+' : ''}{(topPick.pChange || 0).toFixed(2)}%
              </div>
            </div>
          </div>

          {/* Action Zone Metrics Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
            <div style={{ background: 'rgba(0,0,0,0.3)', padding: '10px 12px', borderRadius: 12, border: '1px solid rgba(255,255,255,0.06)' }}>
              <div style={{ fontSize: 12, color: '#94a3b8' }}>Buy Entry Zone</div>
              <div style={{ fontSize: 13, fontWeight: 900, color: '#38bdf8', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                Rs. {typeof topPick.entryLow === 'object' ? (topPick.entryLow?.price ?? topPick.entryLow?.min ?? '—') : (topPick.entryLow || '—')} – {typeof topPick.entryHigh === 'object' ? (topPick.entryHigh?.price ?? topPick.entryHigh?.max ?? '—') : (topPick.entryHigh || '—')}
              </div>
            </div>
            <div style={{ background: 'rgba(0,0,0,0.3)', padding: '10px 12px', borderRadius: 12, border: '1px solid rgba(255,255,255,0.06)' }}>
              <div style={{ fontSize: 12, color: '#94a3b8' }}>Target 1 (First Resistance)</div>
              <div style={{ fontSize: 13, fontWeight: 900, color: '#34d399', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                {(() => {
                  const t1 = typeof topPick.target1 === 'object' ? (topPick.target1?.price ?? null) : (Number(topPick.target1) || null);
                  const ref = Number(topPick.ltp || (typeof topPick.entryLow === 'object' ? topPick.entryLow?.price : topPick.entryLow) || 0);
                  const pct = (t1 && ref > 0) ? ` (+${(((t1 - ref) / ref) * 100).toFixed(1)}%)` : '';
                  return `Rs. ${t1 ?? '—'}${pct}`;
                })()}
              </div>
            </div>
            <div style={{ background: 'rgba(0,0,0,0.3)', padding: '10px 12px', borderRadius: 12, border: '1px solid rgba(255,255,255,0.06)' }}>
              <div style={{ fontSize: 12, color: '#94a3b8' }}>Target 2 (Runner)</div>
              <div style={{ fontSize: 13, fontWeight: 900, color: '#10B981', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                {(() => {
                  const t2 = typeof topPick.target2 === 'object' ? (topPick.target2?.price ?? null) : (Number(topPick.target2) || null);
                  const ref = Number(topPick.ltp || (typeof topPick.entryLow === 'object' ? topPick.entryLow?.price : topPick.entryLow) || 0);
                  const pct = (t2 && ref > 0) ? ` (+${(((t2 - ref) / ref) * 100).toFixed(1)}%)` : '';
                  return `Rs. ${t2 ?? '—'}${pct}`;
                })()}
              </div>
            </div>
            <div style={{ background: 'rgba(0,0,0,0.3)', padding: '10px 12px', borderRadius: 12, border: '1px solid rgba(255,255,255,0.06)' }}>
              <div style={{ fontSize: 12, color: '#94a3b8' }}>Trailing Stop Loss</div>
              <div style={{ fontSize: 13, fontWeight: 900, color: '#f87171', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                {(() => {
                  const sl = typeof topPick.stopLoss === 'object' ? (topPick.stopLoss?.price ?? null) : (Number(topPick.stopLoss) || null);
                  const ref = Number(topPick.ltp || (typeof topPick.entryLow === 'object' ? topPick.entryLow?.price : topPick.entryLow) || 0);
                  const pct = (sl && ref > 0) ? ` (${(((sl - ref) / ref) * 100).toFixed(1)}%)` : '';
                  return `Rs. ${sl ?? '—'}${pct}`;
                })()}
              </div>
            </div>
          </div>

          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            paddingTop: 8,
            borderTop: '1px solid rgba(255,255,255,0.06)'
          }}>
            <div style={{ fontSize: 12, color: '#94a3b8' }}>
              Setup: <strong style={{ color: '#ffffff' }}>{topPick.catalyst}</strong> (Edge Score: {topPick.compositeScore}/100, RVOL: {topPick.rvol != null ? `${topPick.rvol}x` : '—'})
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => {
                  try {
                    localStorage.setItem('open_service_id', 'entry-exit-analyzer');
                    localStorage.setItem('selected_entry_exit_symbol', topPick.symbol);
                    window.dispatchEvent(new CustomEvent('open_service', {
                      detail: { serviceId: 'entry-exit-analyzer', symbol: topPick.symbol }
                    }));
                    window.dispatchEvent(new CustomEvent('set_entry_exit_symbol', {
                      detail: { symbol: topPick.symbol }
                    }));
                  } catch (_) {}
                }}
                style={{
                  background: 'linear-gradient(135deg, #2563eb, #1d4ed8)',
                  color: '#ffffff',
                  fontWeight: 800,
                  fontSize: 12,
                  padding: '8px 14px',
                  borderRadius: 10,
                  border: 'none',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  boxShadow: '0 4px 12px rgba(37, 99, 235, 0.3)'
                }}
              >
                <span>⚡ Run Entry/Exit Analyzer</span>
              </button>
              <button
                onClick={() => onSelectStock && onSelectStock(topPick)}
                style={{
                  backgroundColor: '#10B981',
                  color: '#ffffff',
                  fontWeight: 800,
                  fontSize: 12,
                  padding: '8px 14px',
                  borderRadius: 10,
                  border: 'none',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6
                }}
              >
                <span>View Interactive Chart & Fundamentals</span>
                <ArrowUpRight size={14} />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <Spinner text="Evaluating market universe for Prime Breakout picks…" />
      )}

      {/* ── Top 5 Secondary Breakout & Buy-Zone Candidates ── */}
      {runnersUp.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 4 }}>
          <h4 style={{ margin: 0, fontSize: 13.5, fontWeight: 800, color: '#ffffff' }}>
            Top Active Breakout & Buy-Zone Watchlist Candidates
          </h4>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {runnersUp.map((cand, idx) => (
              <div
                key={cand.symbol || idx}
                onClick={() => onSelectStock && onSelectStock(cand)}
                style={{
                  background: 'rgba(15, 23, 42, 0.75)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: 12,
                  padding: '12px 14px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  cursor: 'pointer',
                  transition: 'background 0.15s'
                }}
                onMouseEnter={(e) => { e.currentTarget.style.borderColor = 'rgba(59, 130, 246, 0.4)'; }}
                onMouseLeave={(e) => { e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.08)'; }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 14, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                      {cand.symbol}
                    </span>
                    <span style={{ fontSize: 12, padding: '1px 6px', borderRadius: 4, background: 'rgba(255,255,255,0.06)', color: '#94a3b8' }}>
                      {cand.sector}
                    </span>
                    <span style={{ fontSize: 12, padding: '1px 6px', borderRadius: 4, background: 'rgba(16,185,129,0.15)', color: '#34d399', fontWeight: 800 }}>
                      Score {cand.compositeScore}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 2 }}>
                    Buy Zone: Rs. {typeof cand.entryLow === 'object' ? (cand.entryLow?.price ?? cand.entryLow?.min ?? '—') : (cand.entryLow || '—')}–{typeof cand.entryHigh === 'object' ? (cand.entryHigh?.price ?? cand.entryHigh?.max ?? '—') : (cand.entryHigh || '—')} • Target: Rs. {typeof cand.target1 === 'object' ? (cand.target1?.price ?? '—') : (cand.target1 || '—')} • Stop: Rs. {typeof cand.stopLoss === 'object' ? (cand.stopLoss?.price ?? '—') : (cand.stopLoss || '—')}
                  </div>
                  {cand.catalyst && (
                    <div style={{ fontSize: 11, color: '#38bdf8', marginTop: 3, fontWeight: 700 }}>
                      ⚡ {cand.catalyst}
                    </div>
                  )}
                </div>

                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                    Rs. {Number(cand.ltp || 0).toLocaleString()}
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 800, color: (cand.pChange || 0) >= 0 ? '#34d399' : '#f87171' }}>
                    {(cand.pChange || 0) >= 0 ? '+' : ''}{(cand.pChange || 0).toFixed(2)}%
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Sector Heatmap & Rotation (Wired to /api/sector-heatmap) ──
function aggregateSectorsFromStocks(stockList: any[]) {
  const pure = (stockList || []).filter((s: any) => isPureNepseEquity(s));
  const map: Record<string, any> = {};
  pure.forEach((s: any) => {
    const sec = s.sector || 'Others';
    if (!map[sec]) {
      map[sec] = { sector: sec, stockCount: 0, verifiedCount: 0, pendingCount: 0, totalChange: 0, volume: 0, turnover: 0, advancers: 0, decliners: 0, unchanged: 0 };
    }
    map[sec].stockCount++;
    const p = Number(s.pChange || s.percentageChange || 0);
    map[sec].verifiedCount++;
    map[sec].totalChange += p;
    map[sec].volume += Number(s.volume || 0);
    map[sec].turnover += Number(s.turnover || 0);
    if (p > 0) map[sec].advancers++;
    else if (p < 0) map[sec].decliners++;
    else map[sec].unchanged++;
  });
  return Object.values(map).map((s: any) => ({
    ...s,
    pChange: s.verifiedCount > 0 ? +(s.totalChange / s.verifiedCount).toFixed(2) : null
  })).sort((a: any, b: any) => (b.pChange ?? -999) - (a.pChange ?? -999));
}

export function SectorHeatmapService({
  selectedDate: propSelectedDate,
  date: propDate,
  stocks: propStocks = [],
}: {
  selectedDate?: string;
  date?: string;
  stocks?: any[];
} = {}) {
  const activeDate = propSelectedDate || propDate || '';
  const [sectors, setSectors] = useState<any[]>(() => {
    if (Array.isArray(propStocks) && propStocks.length > 20) {
      return aggregateSectorsFromStocks(propStocks);
    }
    if (activeDate) return [];
    const cached = getCachedStocks();
    return (cached && cached.length > 20) ? aggregateSectorsFromStocks(cached) : [];
  });
  const [loading, setLoading] = useState<boolean>(() => {
    if (Array.isArray(propStocks) && propStocks.length > 20) return false;
    if (activeDate) return true;
    const cached = getCachedStocks();
    return !(cached && cached.length > 20);
  });
  const [timeframe, setTimeframe] = useState('1D');
  const [refreshing, setRefreshing] = useState(false);
  const heatmapSeqRef = useRef(0);
  const lastFetchedScopeRef = useRef(
    Array.isArray(propStocks) && propStocks.length > 20 ? `${activeDate}::1D` : ''
  );

  const loadData = async (activeTf = timeframe) => {
    const seq = ++heatmapSeqRef.current;
    const scopeKey = `${activeDate}::${activeTf}`;
    if (!sectors.length) setLoading(true);
    else if (lastFetchedScopeRef.current !== scopeKey) setRefreshing(true);
    try {
      const hasMatchingProps = Array.isArray(propStocks) && propStocks.length > 20;
      const cached = activeDate ? null : getCachedStocks();
      let rawStocks = !activeDate
        ? (hasMatchingProps ? propStocks : (cached && cached.length > 20 ? cached : null))
        : null;
      if (!rawStocks) {
        const res = await Promise.race([
          loadNepseData(activeDate),
          new Promise<any>((resolve) => setTimeout(() => resolve({ stocks: activeDate ? [] : (getCachedStocks() || []), source: 'cached-fallback' }), 4800))
        ]);
        rawStocks = res?.stocks;
      }
      if (seq !== heatmapSeqRef.current) return;
      const stocks = (rawStocks || []).filter((s: any) => isPureNepseEquity(s));

      // Warm top representative pure equities from EVERY sector so multi-TF rotation doesn't fall back to 1D ticks
      if (activeTf !== '1D' && stocks.length > 0) {
        const bySector: Record<string, any[]> = {};
        stocks.forEach((s: any) => {
          const sec = s.sector || 'Others';
          if (!bySector[sec]) bySector[sec] = [];
          bySector[sec].push(s);
        });
        const warmSyms: string[] = [];
        Object.values(bySector).forEach((secList) => {
          secList
            .sort((a, b) => Number(b.turnover || 0) - Number(a.turnover || 0))
            .slice(0, 2)
            .forEach((s) => {
              const sym = String(s.symbol || '').toUpperCase().trim();
              if (sym && !getCachedRealPriceHistory(sym)) warmSyms.push(sym);
            });
        });
        if (warmSyms.length > 0) {
          mapWithConcurrency(
            warmSyms.slice(0, 10),
            2,
            (sym) => fetchPriceHistory(sym, 365)
          ).catch(() => {});
        }
      }

      const map: Record<string, any> = {};
      stocks.forEach((s) => {
        const sec = s.sector || 'Others';
        const allTf = computeStockTimeframeMetrics(s, activeDate);
        const tfMetrics = allTf?.[activeTf as keyof ReturnType<typeof computeStockTimeframeMetrics>] || allTf?.['1D'] || {};
        if (!map[sec]) {
          map[sec] = {
            sector: sec,
            stockCount: 0,
            verifiedCount: 0,
            pendingCount: 0,
            totalChange: 0,
            volume: 0,
            turnover: 0,
            advancers: 0,
            decliners: 0,
            unchanged: 0
          };
        }
        map[sec].stockCount++;
        if (activeTf !== '1D' && tfMetrics.isHistoryPending) {
          map[sec].pendingCount++;
          return;
        }
        const p = Number(tfMetrics.pChange || 0);
        const v = Number(tfMetrics.volume || 0);
        const t = Number(tfMetrics.turnover || 0);
        map[sec].verifiedCount++;
        map[sec].totalChange += p;
        map[sec].volume += v;
        map[sec].turnover += t;
        if (p > 0) map[sec].advancers++;
        else if (p < 0) map[sec].decliners++;
        else map[sec].unchanged++;
      });
      const list = Object.values(map).map((s: any) => ({
        ...s,
        pChange: s.verifiedCount > 0 ? +(s.totalChange / s.verifiedCount).toFixed(2) : null
      }));
      if (seq !== heatmapSeqRef.current) return;
      lastFetchedScopeRef.current = scopeKey;
      setSectors(list.sort((a: any, b: any) => (b.pChange ?? -999) - (a.pChange ?? -999)));
    } catch (_) {} finally {
      if (seq === heatmapSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  };

  useEffect(() => {
    loadData(timeframe);
    return () => { heatmapSeqRef.current++; };
  }, [timeframe, activeDate, propStocks]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadData(timeframe);
    setRefreshing(false);
  };

  const topSector = sectors.find((s) => s.pChange != null) || sectors[0];
  const bottomSector = [...sectors].reverse().find((s) => s.pChange != null) || sectors[sectors.length - 1];
  const totalTurnover = useMemo(() => sectors.reduce((sum, s) => sum + (Number(s.turnover) || 0), 0), [sectors]);
  const totalAdvancers = useMemo(() => sectors.reduce((sum, s) => sum + (Number(s.advancers) || 0), 0), [sectors]);
  const totalDecliners = useMemo(() => sectors.reduce((sum, s) => sum + (Number(s.decliners) || 0), 0), [sectors]);
  const totalUnchanged = useMemo(() => sectors.reduce((sum, s) => sum + (Number(s.unchanged) || 0), 0), [sectors]);
  const adRatio = totalDecliners > 0 ? +(totalAdvancers / totalDecliners).toFixed(2) : totalAdvancers;

  if (loading) return <Spinner text="Loading Sector Rotation & Heatmap Analytics…" />;
  if (!sectors.length) return <InfoBanner type="warning">No sector data available right now.</InfoBanner>;

  return (
    <div className="w-full max-w-7xl mx-auto px-1 py-1.5 sm:px-4 sm:py-5 space-y-3 sm:space-y-4">
      <TimeframeFilterBar
        timeframe={timeframe}
        onSelectTimeframe={setTimeframe}
        title="NEPSE Sector Rotation & Heatmap Matrix"
        onRefresh={handleRefresh}
        isRefreshing={refreshing}
      />

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <StatCard label="Leading Sector" value={topSector ? `${topSector.sector}` : '—'} subtitle={topSector?.pChange != null ? `${topSector.pChange >= 0 ? '+' : ''}${Number(topSector.pChange).toFixed(2)}%` : undefined} color="#10b981" />
        <StatCard label="Lagging Sector" value={bottomSector ? `${bottomSector.sector}` : '—'} subtitle={bottomSector?.pChange != null ? `${bottomSector.pChange >= 0 ? '+' : ''}${Number(bottomSector.pChange).toFixed(2)}%` : undefined} color="#f43f5e" />
        <StatCard label="Sector Turnover" value={`Rs. ${(totalTurnover / 1e7).toFixed(1)} Cr`} big color="#3b82f6" />
        <StatCard label="A/D Breadth Ratio" value={`${adRatio}x`} subtitle={`${totalAdvancers} Adv / ${totalDecliners} Dec`} color={adRatio >= 1 ? '#10b981' : '#f43f5e'} />
      </div>

      {/* Advance / Decline Breadth Visualizer */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5 space-y-2">
        <div className="flex items-center justify-between text-xs font-bold">
          <span className="text-white flex items-center gap-1.5">
            <span className={`w-2 h-2 rounded-full ${adRatio >= 1 ? 'bg-emerald-400' : 'bg-rose-400'} animate-pulse`}></span>
            Market Breadth: {adRatio >= 1.5 ? 'Strong Bullish Breadth' : adRatio >= 1.0 ? 'Mild Net Advancing' : 'Bearish Distribution'}
          </span>
          <span className="font-mono text-slate-300">
            <strong className="text-emerald-400">{totalAdvancers} Advancing</strong> &bull; <strong className="text-rose-400">{totalDecliners} Declining</strong> &bull; <span className="text-slate-500">{totalUnchanged} Unchanged</span>
          </span>
        </div>
        <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
          <div className="bg-emerald-500 h-full transition-all" style={{ width: `${(totalAdvancers / Math.max(1, totalAdvancers + totalDecliners + totalUnchanged)) * 100}%` }} title={`Advancers: ${totalAdvancers}`} />
          <div className="bg-slate-600 h-full transition-all" style={{ width: `${(totalUnchanged / Math.max(1, totalAdvancers + totalDecliners + totalUnchanged)) * 100}%` }} title={`Unchanged: ${totalUnchanged}`} />
          <div className="bg-rose-500 h-full transition-all" style={{ width: `${(totalDecliners / Math.max(1, totalAdvancers + totalDecliners + totalUnchanged)) * 100}%` }} title={`Decliners: ${totalDecliners}`} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {sectors.map((s) => {
          const hasPerf = s.pChange != null;
          const up = (Number(s.pChange) || 0) >= 0;
          return (
            <div
              key={s.sector}
              className={`rounded-xl border p-3.5 transition-all hover:scale-[1.01] ${
                !hasPerf
                  ? 'border-slate-700/60 bg-slate-900/40 shadow-sm'
                  : up
                    ? 'border-emerald-800/60 bg-emerald-950/30 shadow-sm'
                    : 'border-rose-800/60 bg-rose-950/30 shadow-sm'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-bold text-white">
                <span className="truncate pr-1">{s.sector}</span>
                <span className={`font-mono text-sm font-black ${!hasPerf ? 'text-slate-400' : up ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {hasPerf ? `${up ? '+' : ''}${Number(s.pChange).toFixed(2)}%` : 'Pending'}
                </span>
              </div>
              <div className="mt-2 flex items-center justify-between text-[11px] text-slate-400">
                <span>{s.stockCount || 0} equities{timeframe !== '1D' && s.verifiedCount != null ? ` (${s.verifiedCount} hist)` : ''}</span>
                <span className="font-mono text-slate-300">{hasPerf ? `Rs. ${((Number(s.turnover) || 0) / 1e7).toFixed(1)} Cr` : '—'}</span>
              </div>
              <div className="mt-2 flex items-center gap-2 text-[10px] text-slate-400 border-t border-slate-800/50 pt-1.5 font-mono">
                <span className="text-emerald-400 font-bold">▲ {s.advancers || 0}</span>
                <span className="text-rose-400 font-bold">▼ {s.decliners || 0}</span>
                <span className="text-slate-500">● {s.unchanged || 0}</span>
              </div>
            </div>
          );
        })}
      </div>

      <div className="max-h-[580px] overflow-y-auto overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/40 shadow-inner">
        <table className="w-full border-collapse text-left text-xs text-slate-200">
          <thead className="sticky top-0 z-10 border-b border-slate-800 bg-slate-900/95 backdrop-blur">
            <tr>
              <th className="px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">Sector</th>
              <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-slate-400">Stocks</th>
              <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-slate-400">Performance</th>
              <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-slate-400">Advancers</th>
              <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-slate-400">Decliners</th>
              <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-slate-400">Turnover</th>
              <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-slate-400">Volume</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/50">
            {sectors.map((s, i) => {
              const up = (Number(s.pChange) || 0) >= 0;
              return (
                <tr key={s.sector || i} className={`transition-colors ${i % 2 === 0 ? 'bg-slate-950/40' : 'bg-slate-900/20'} hover:bg-slate-800/50`}>
                  <td className="whitespace-nowrap px-3.5 py-2.5 font-bold text-white">{s.sector}</td>
                  <td className="whitespace-nowrap px-3.5 py-2.5 text-right font-mono text-slate-300">{s.stockCount}</td>
                  <td className="whitespace-nowrap px-3.5 py-2.5 text-right font-mono font-bold" style={{ color: s.pChange == null ? '#94a3b8' : up ? '#10b981' : '#f43f5e' }}>
                    {s.pChange != null ? `${up ? '+' : ''}${Number(s.pChange).toFixed(2)}%` : 'Pending'}
                  </td>
                  <td className="whitespace-nowrap px-3.5 py-2.5 text-right font-mono text-emerald-400 font-semibold">{s.advancers || 0}</td>
                  <td className="whitespace-nowrap px-3.5 py-2.5 text-right font-mono text-rose-400 font-semibold">{s.decliners || 0}</td>
                  <td className="whitespace-nowrap px-3.5 py-2.5 text-right font-mono font-semibold text-white">Rs. {((Number(s.turnover) || 0) / 1e7).toFixed(1)} Cr</td>
                  <td className="whitespace-nowrap px-3.5 py-2.5 text-right font-mono text-slate-300">{Number(s.volume || 0).toLocaleString()}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <Insight>
        Sectors leading by turnover and positive return signal strong institutional rotation. Shift capital into top 2 sectors and avoid lagging sectors during market consolidations.
      </Insight>
    </div>
  );
}
export const SectorHeatmap = SectorHeatmapService;

// ── Live Floorsheet & Zero-Sum Broker Balance Service (Wired to /api/floorsheet) ──
export function LiveFloorsheetService({
  selectedDate: propSelectedDate,
  date: propDate,
}: {
  selectedDate?: string;
  date?: string;
} = {}) {
  const activeDate = propSelectedDate || propDate || '';
  const [data, setData] = useState<any[]>([]);
  const [multiDayLedger, setMultiDayLedger] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [timeframe, setTimeframe] = useState('1D');
  const [viewMode, setViewMode] = useState<'ledger' | 'trades'>('ledger');
  const [refreshing, setRefreshing] = useState(false);

  const daysMap: Record<string, number | string> = {
    '1D': 1,
    '1W': 5,
    '15D': 15,
    '1M': 22,
    '2M': 44,
    '3M': 66,
    '6M': 132,
    '1Y': 250,
    'ALL': 'all',
  };

  const loadData = async (activeTf = timeframe) => {
    setLoading(true);
    const days = daysMap[activeTf] || 1;
    try {
      // Parallel fetch: Real floorsheet raw contracts + multi-horizon broker aggregation heatmap
      const [fsRes, hmRes] = await Promise.allSettled([
        fetchServicesFloorsheet(null, 1, 2500, activeDate, days),
        fetchBrokerHeatmap({ days, date: activeDate })
      ]);

      let rawRows: any[] = [];
      if (fsRes.status === 'fulfilled' && fsRes.value) {
        const val = fsRes.value;
        if (Array.isArray(val.rows)) rawRows = val.rows;
        else if (Array.isArray(val.data?.rows)) rawRows = val.data.rows;
        else if (Array.isArray(val)) rawRows = val;
        else if (Array.isArray(val.data)) rawRows = val.data;
      }

      if (!rawRows.length) {
        try {
          const fallback = await fetchFloorSheet(2500);
          rawRows = fallback?.data || [];
        } catch (_) {}
      }

      const normalized = rawRows.map((r: any, idx: number) => {
        const q = Number(r.quantity ?? r.qty ?? r.contractQuantity ?? 0);
        const rate = Number(r.rate ?? r.contractRate ?? 0);
        const amt = Number(r.amount ?? r.contractAmount ?? (q * rate));
        const b = String(r.buyerBroker || r.buyer || r.buyerMemberId || '');
        const s = String(r.sellerBroker || r.seller || r.sellerMemberId || '');
        return {
          contractId: r.contractId || `${idx + 1}`,
          symbol: r.symbol || r.stockSymbol || '',
          stockSymbol: r.stockSymbol || r.symbol || '',
          buyerBroker: b,
          buyerBrokerName: r.buyerBrokerName || (b ? `Broker #${b}` : '—'),
          sellerBroker: s,
          sellerBrokerName: r.sellerBrokerName || (s ? `Broker #${s}` : '—'),
          quantity: q,
          qty: q,
          rate,
          amount: amt,
          businessDate: r.businessDate || '',
          tradeTime: r.tradeTime || ''
        };
      });
      setData(normalized);

      // Process multi-day institutional broker matrix
      let hmMatrix: any[] = [];
      if (hmRes.status === 'fulfilled' && hmRes.value) {
        const val = hmRes.value?.data || hmRes.value;
        if (Array.isArray(val?.matrix)) hmMatrix = val.matrix;
      }

      if (hmMatrix.length > 0) {
        const parsed = hmMatrix.map((m: any) => {
          const bId = String(m.broker);
          const buyAmt = Number(m.totalBuy || 0);
          const sellAmt = Number(m.totalSell || 0);
          const netAmt = Number(m.netFlow ?? (buyAmt - sellAmt));
          const totalTurnover = buyAmt + sellAmt;
          const dominancePct = totalTurnover > 0 ? +((buyAmt / totalTurnover) * 100).toFixed(1) : 50;

          const sortedScrips = [...(m.scrips || [])].sort((a: any, b: any) =>
            Math.abs(Number(b.net || (b.buy + b.sell))) - Math.abs(Number(a.net || (a.buy + a.sell)))
          );
          const topScrip = sortedScrips[0]?.symbol || '';

          // Use verified share count from matrix if available, otherwise sum scrips or fallback
          const scripsBuyQty = Array.isArray(m.scrips) ? m.scrips.reduce((acc: number, sc: any) => acc + Number(sc.buyQty || sc.buyUnits || 0), 0) : 0;
          const scripsSellQty = Array.isArray(m.scrips) ? m.scrips.reduce((acc: number, sc: any) => acc + Number(sc.sellQty || sc.sellUnits || 0), 0) : 0;
          const buyQty = m.totalBuyQty != null ? Number(m.totalBuyQty) : (m.buyQty != null ? Number(m.buyQty) : (scripsBuyQty > 0 ? scripsBuyQty : 0));
          const sellQty = m.totalSellQty != null ? Number(m.totalSellQty) : (m.sellQty != null ? Number(m.sellQty) : (scripsSellQty > 0 ? scripsSellQty : 0));
          const netQty = m.netQty != null ? Number(m.netQty) : (buyQty - sellQty);

          return {
            broker: bId,
            name: m.brokerName || `Broker #${bId}`,
            buyAmt: Math.round(buyAmt),
            sellAmt: Math.round(sellAmt),
            netAmt: Math.round(netAmt),
            buyQty,
            sellQty,
            netQty,
            dominancePct,
            topScrip,
            tradesCount: m.scrips?.length || 0,
            status: netAmt > 0 ? 'Accumulating' : netAmt < 0 ? 'Distributing' : 'Balanced'
          };
        }).sort((a: any, b: any) => b.netAmt - a.netAmt);

        setMultiDayLedger(parsed);
      } else {
        setMultiDayLedger([]);
      }
    } catch (_) {}
    setLoading(false);
  };

  useEffect(() => { loadData(timeframe); }, [timeframe, activeDate]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadData(timeframe);
    setRefreshing(false);
  };

  const filtered = useMemo(() => {
    let list = data;
    if (query.trim()) {
      const q = query.toLowerCase();
      list = data.filter((r) => {
        const sym = (r.symbol || r.stockSymbol || '').toLowerCase();
        const buyer = String(r.buyer || r.buyerBroker || '');
        const seller = String(r.seller || r.sellerBroker || '');
        return sym.includes(q) || buyer.includes(q) || seller.includes(q);
      });
    }
    return [...list].sort((a, b) => {
      const dateA = String(a.businessDate || a.date || '');
      const dateB = String(b.businessDate || b.date || '');
      const dateComp = dateB.localeCompare(dateA);
      if (dateComp !== 0) return dateComp;
      const idA = parseInt(String(a.contractId).replace(/\D/g, ''), 10) || 0;
      const idB = parseInt(String(b.contractId).replace(/\D/g, ''), 10) || 0;
      return idB - idA;
    });
  }, [data, query]);

  // Compute 1D Zero-Sum Broker Balance from real contract log
  const live1dLedger = useMemo(() => {
    const map: Record<string, { broker: string; name: string; buyQty: number; sellQty: number; buyAmt: number; sellAmt: number; tradesCount: number; topScrip?: string }> = {};
    filtered.forEach((r) => {
      const b = String(r.buyerBroker || r.buyer || '');
      const s = String(r.sellerBroker || r.seller || '');
      const q = Number(r.quantity ?? r.qty ?? 0);
      const a = Number(r.amount ?? 0);
      const sym = r.symbol || r.stockSymbol || '';

      if (b) {
        if (!map[b]) map[b] = { broker: b, name: r.buyerBrokerName || `Broker #${b}`, buyQty: 0, sellQty: 0, buyAmt: 0, sellAmt: 0, tradesCount: 0, topScrip: sym };
        map[b].buyQty += q;
        map[b].buyAmt += a;
        map[b].tradesCount++;
      }
      if (s) {
        if (!map[s]) map[s] = { broker: s, name: r.sellerBrokerName || `Broker #${s}`, buyQty: 0, sellQty: 0, buyAmt: 0, sellAmt: 0, tradesCount: 0, topScrip: sym };
        map[s].sellQty += q;
        map[s].sellAmt += a;
        map[s].tradesCount++;
      }
    });

    return Object.values(map).map((b) => {
      const netQty = Math.round(b.buyQty - b.sellQty);
      const netAmt = Math.round(b.buyAmt - b.sellAmt);
      const totalVol = b.buyQty + b.sellQty;
      const dominancePct = totalVol > 0 ? +((b.buyQty / totalVol) * 100).toFixed(1) : 50;
      return {
        ...b,
        buyQty: Math.round(b.buyQty),
        sellQty: Math.round(b.sellQty),
        buyAmt: Math.round(b.buyAmt),
        sellAmt: Math.round(b.sellAmt),
        netQty,
        netAmt,
        dominancePct,
        status: netAmt > 0 ? 'Accumulating' : netAmt < 0 ? 'Distributing' : 'Balanced'
      };
    }).sort((a, b) => b.netAmt - a.netAmt);
  }, [filtered]);

  // Determine active ledger based on timeframe and data availability (prefer complete multiDayLedger over partial raw floorsheet slice)
  const activeLedger = useMemo(() => {
    const source: any[] = multiDayLedger.length > 0 ? multiDayLedger : live1dLedger;

    if (!query.trim()) return source;
    const q = query.toLowerCase();
    return source.filter((b: any) =>
      String(b.broker).includes(q) ||
      String(b.name || '').toLowerCase().includes(q) ||
      String(b.topScrip || '').toLowerCase().includes(q)
    );
  }, [multiDayLedger, live1dLedger, query]);

  const rawQty = useMemo(() => Math.round(filtered.reduce((s, r) => s + Number(r.quantity ?? r.qty ?? 0), 0)), [filtered]);
  const rawAmt = useMemo(() => Math.round(filtered.reduce((s, r) => s + Number(r.amount ?? 0), 0)), [filtered]);

  const totalVol = useMemo(() => {
    if (timeframe === '1D' && filtered.length > 0) return rawQty;
    const ledgerVol = activeLedger.reduce((s: number, b: any) => s + (Number(b.buyQty || 0) + Number(b.sellQty || 0)), 0);
    return Math.round(ledgerVol / 2);
  }, [timeframe, filtered.length, rawQty, activeLedger]);

  const totalTurnover = useMemo(() => {
    if (timeframe === '1D' && filtered.length > 0) return rawAmt;
    const ledgerTurnover = activeLedger.reduce((s: number, b: any) => s + (Number(b.buyAmt || 0) + Number(b.sellAmt || 0)), 0);
    return Math.round(ledgerTurnover / 2);
  }, [timeframe, filtered.length, rawAmt, activeLedger]);

  const topAccumulator = useMemo(() => {
    const list = [...activeLedger].sort((a: any, b: any) => b.netAmt - a.netAmt);
    return list[0]?.netAmt > 0 ? list[0] : null;
  }, [activeLedger]);

  const topDistributor = useMemo(() => {
    const list = [...activeLedger].sort((a: any, b: any) => a.netAmt - b.netAmt);
    return list[0]?.netAmt < 0 ? list[0] : null;
  }, [activeLedger]);

  if (loading) return <Spinner text="Connecting to NEPSE Live Floorsheet & Institutional Flow Engine…" />;

  return (
    <div className="space-y-4">
      <TimeframeFilterBar
        timeframe={timeframe}
        onSelectTimeframe={setTimeframe}
        title="NEPSE Real-Time Floorsheet & Zero-Sum Broker Balance"
        onRefresh={handleRefresh}
        isRefreshing={refreshing}
      />

      {/* View Switcher: Zero-Sum Ledger vs Raw Contract Log */}
      <div className="flex items-center gap-2 border-b border-slate-800 pb-2">
        <button
          type="button"
          onClick={() => setViewMode('ledger')}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer active:scale-95 ${
            viewMode === 'ledger'
              ? 'bg-blue-600 text-white shadow-md'
              : 'bg-slate-800/80 text-slate-400 hover:text-white border border-slate-700/60'
          }`}
        >
          <span>⚖️ Zero-Sum Broker Ledger</span>
          <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-blue-900/60 text-blue-200">{activeLedger.length}</span>
        </button>
        <button
          type="button"
          onClick={() => setViewMode('trades')}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer active:scale-95 ${
            viewMode === 'trades'
              ? 'bg-blue-600 text-white shadow-md'
              : 'bg-slate-800/80 text-slate-400 hover:text-white border border-slate-700/60'
          }`}
        >
          <span>📋 Raw Trade Log</span>
          <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-700 text-slate-300">{filtered.length}</span>
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <StatCard label="Top Accumulator" value={topAccumulator ? `Broker #${topAccumulator.broker}` : '—'} subtitle={topAccumulator ? `+Rs. ${(topAccumulator.netAmt / 1e5).toFixed(1)}L` : undefined} color="#10b981" />
        <StatCard label="Top Distributor" value={topDistributor ? `Broker #${topDistributor.broker}` : '—'} subtitle={topDistributor ? `-Rs. ${(Math.abs(topDistributor.netAmt) / 1e5).toFixed(1)}L` : undefined} color="#f43f5e" />
        <StatCard label={`${timeframe} Volume`} value={totalVol >= 1e7 ? `${(totalVol / 1e7).toFixed(2)} Cr` : totalVol >= 1e5 ? `${(totalVol / 1e5).toFixed(2)} L` : totalVol.toLocaleString()} big color="#3b82f6" />
        <StatCard label={`${timeframe} Turnover`} value={totalTurnover >= 1e7 ? `Rs. ${(totalTurnover / 1e7).toFixed(2)} Cr` : `Rs. ${(totalTurnover / 1e5).toFixed(2)} L`} big color="#a855f7" />
      </div>

      <div className="relative">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter by broker #, name, or symbol…"
          className="w-full rounded-xl border border-slate-800 bg-slate-900/90 py-2.5 pl-9 pr-8 text-xs text-white placeholder:text-slate-500 outline-none focus:border-blue-500"
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery('')}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 flex h-6 w-6 items-center justify-center rounded-full bg-slate-800 text-xs font-bold text-slate-300 hover:bg-red-500/20 hover:text-red-400 cursor-pointer"
          >
            ✕
          </button>
        )}
      </div>

      {viewMode === 'ledger' ? (
        activeLedger.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-8 text-center text-slate-400">
            No broker flows found matching your criteria. Try switching timeframes or clearing search filters.
          </div>
        ) : (
          <div className="max-h-[580px] overflow-y-auto overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/40 shadow-inner">
            <table className="w-full border-collapse text-left text-xs text-slate-200">
              <thead className="sticky top-0 z-10 border-b border-slate-800 bg-slate-900/95 backdrop-blur">
                <tr>
                  <th className="px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">Broker</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-emerald-400">Bought (NPR)</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-rose-400">Sold (NPR)</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-slate-300">Net Flow</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-slate-400">Est. Net Qty</th>
                  <th className="px-3.5 py-2.5 text-center text-[11px] font-bold uppercase tracking-wider text-slate-400">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50">
                {activeLedger.map((b) => {
                  const isNetBuy = b.netAmt >= 0;
                  return (
                    <tr key={b.broker} className="transition-colors hover:bg-slate-800/50 font-mono">
                      <td className="whitespace-nowrap px-3.5 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-xs text-blue-400 font-bold">#{b.broker}</span>
                          <span className="text-slate-200 font-semibold font-sans truncate max-w-[140px]">{b.name}</span>
                          {b.topScrip && (
                            <span className="rounded bg-slate-800/90 border border-slate-700/80 px-1 py-0.2 text-[10px] text-amber-300 font-mono" title={`Top Active Scrip: ${b.topScrip}`}>
                              {b.topScrip}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-2.5 text-right text-emerald-400 font-bold">
                        {b.buyAmt >= 1e7 ? `Rs. ${(b.buyAmt / 1e7).toFixed(2)}Cr` : `Rs. ${(b.buyAmt / 1e5).toFixed(1)}L`}
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-2.5 text-right text-rose-400 font-bold">
                        {b.sellAmt >= 1e7 ? `Rs. ${(b.sellAmt / 1e7).toFixed(2)}Cr` : `Rs. ${(b.sellAmt / 1e5).toFixed(1)}L`}
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-2.5 text-right font-black" style={{ color: isNetBuy ? '#10b981' : '#f43f5e' }}>
                        {isNetBuy ? '+' : ''}{b.netAmt >= 1e7 || b.netAmt <= -1e7 ? `Rs. ${(b.netAmt / 1e7).toFixed(2)}Cr` : `Rs. ${(b.netAmt / 1e5).toFixed(1)}L`}
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-2.5 text-right text-slate-300">
                        {b.netQty > 0 ? `+${b.netQty.toLocaleString()}` : b.netQty.toLocaleString()}
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-2.5 text-center">
                        <span className={`px-2 py-0.5 rounded text-[10.5px] font-bold border ${
                          b.status === 'Accumulating'
                            ? 'bg-emerald-950/80 text-emerald-300 border-emerald-700'
                            : b.status === 'Distributing'
                            ? 'bg-rose-950/80 text-rose-300 border-rose-700'
                            : 'bg-slate-800 text-slate-400 border-slate-700'
                        }`}>
                          {b.status}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <div className="space-y-2">
          {timeframe !== '1D' && (
            <InfoBanner type="info">
              Raw contract log shows the latest market trading session. Multi-day institutional inventory absorption for <strong>{timeframe}</strong> is summarized in the <strong>Zero-Sum Broker Ledger</strong> view.
            </InfoBanner>
          )}

          {filtered.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-8 text-center text-slate-400">
              No real-time contract transactions currently available (market closed). Switch to <strong>⚖️ Zero-Sum Broker Ledger</strong> to view verified institutional flows.
            </div>
          ) : (
            <div className="max-h-[580px] overflow-y-auto overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/40 shadow-inner">
              <table className="w-full border-collapse text-left text-xs text-slate-200">
                <thead className="sticky top-0 z-10 border-b border-slate-800 bg-slate-900/95 backdrop-blur">
                  <tr>
                    <th className="px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">Date / Time</th>
                    <th className="px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">Contract #</th>
                    <th className="px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">Symbol</th>
                    <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-slate-400">Buyer</th>
                    <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-slate-400">Seller</th>
                    <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-slate-400">Quantity</th>
                    <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-slate-400">Rate (NPR)</th>
                    <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-slate-400">Total Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50">
                  {filtered.map((r, i) => {
                    const b = String(r.buyerBroker || r.buyer || '');
                    const s = String(r.sellerBroker || r.seller || '');
                    const isCross = b && s && b === s;
                    return (
                      <tr key={r.contractId || i} className={`transition-colors ${isCross ? 'bg-amber-950/20' : i % 2 === 0 ? 'bg-slate-950/40' : 'bg-slate-900/20'} hover:bg-slate-800/50`}>
                        <td className="whitespace-nowrap px-3.5 py-2.5 font-mono text-[11px] text-slate-400">
                          {r.tradeTime ? `${r.businessDate ? `${r.businessDate} ` : ''}${r.tradeTime}` : (r.businessDate || '—')}
                        </td>
                        <td className="whitespace-nowrap px-3.5 py-2.5 font-mono text-[11px] text-slate-400">{r.contractId}</td>
                        <td className="whitespace-nowrap px-3.5 py-2.5 font-bold text-white font-mono">{r.symbol || r.stockSymbol}</td>
                        <td className="whitespace-nowrap px-3.5 py-2.5 text-right font-mono">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-xs text-blue-400">#{b}</span>
                        </td>
                        <td className="whitespace-nowrap px-3.5 py-2.5 text-right font-mono">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-xs text-rose-400">#{s}</span>
                        </td>
                        <td className="whitespace-nowrap px-3.5 py-2.5 text-right font-mono font-semibold text-slate-200">{Math.round(Number(r.quantity || r.qty || 0)).toLocaleString()}</td>
                        <td className="whitespace-nowrap px-3.5 py-2.5 text-right font-mono text-slate-200">Rs. {Number(r.rate || 0).toLocaleString()}</td>
                        <td className="whitespace-nowrap px-3.5 py-2.5 text-right font-mono font-bold text-emerald-400">Rs. {Math.round(Number(r.amount || 0)).toLocaleString()}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <Insight>
        Zero-Sum Floorsheet exposes where capital flows across brokers: accumulating brokers taking positive net inventory are absorbing shares into institutional accounts, while distributing brokers are net sellers.
      </Insight>
    </div>
  );
}
export const FloorSheetService = LiveFloorsheetService;

// ── Dedicated Broker Heatmap Service (Wired to /api/smart-money/broker-heatmap) ──
export function BrokerHeatmapService({
  selectedDate: propSelectedDate,
  date: propDate,
  onDateChange,
  hideSessionDatePicker = false,
}: {
  selectedDate?: string;
  date?: string;
  onDateChange?: (d: string) => void;
  hideSessionDatePicker?: boolean;
} = {}) {
  const [data, setData] = useState<any>(null);
  const [timeframe, setTimeframe] = useState('1D');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedSector, setSelectedSector] = useState<string>('ALL');
  const [pinnedScrips, setPinnedScrips] = useState<string[]>([]);
  const [scripInput, setScripInput] = useState<string>('');
  const [scripSort, setScripSort] = useState<'turnover' | 'accumulation' | 'distribution' | 'alpha'>('turnover');
  const [brokerFilter, setBrokerFilter] = useState<'all' | 'buyers' | 'sellers' | 'top10'>('all');
  const [viewTab, setViewTab] = useState<'matrix' | 'top10_rankings'>('matrix');
  const [selectedBroker, setSelectedBroker] = useState<any>(null);
  const [isBundledFallback, setIsBundledFallback] = useState(false);
  const [modalTab, setModalTab] = useState<'accumulation' | 'distribution'>('accumulation');
  const [modalMetric, setModalMetric] = useState<'netFlow' | 'netQty' | 'grossBuyAmt' | 'grossBuyQty'>('netFlow');
  const [availableTradingDates, setAvailableTradingDates] = useState<string[]>([]);

  const [selectedDate, setSelectedDate] = useState<string>(propSelectedDate || propDate || '');
  const heatmapLoadSeqRef = useRef(0);

  useEffect(() => {
    fetchAvailableTradingDates().then(dates => {
      if (Array.isArray(dates) && dates.length > 0) setAvailableTradingDates(dates);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    const nextDate = propSelectedDate || propDate || '';
    if (nextDate !== selectedDate) {
      setSelectedDate(nextDate);
    }
  }, [propSelectedDate, propDate]);

  const updateSelectedDate = (next: string) => {
    setSelectedDate(next);
    onDateChange?.(next);
  };

  const daysMap: Record<string, number | string> = {
    '1D': 1,
    '1W': 5,
    '15D': 15,
    '1M': 22,
    '2M': 44,
    '3M': 66,
    '6M': 132,
    '1Y': 250,
    'ALL': 'all',
  };

  const sectorsList = [
    { id: 'ALL', label: 'All Sectors' },
    { id: 'Commercial Banks', label: 'Commercial Banks' },
    { id: 'Development Banks', label: 'Dev Banks' },
    { id: 'Finance', label: 'Finance' },
    { id: 'Hydropower', label: 'Hydropower' },
    { id: 'Life Insurance', label: 'Life Insurance' },
    { id: 'Non-Life Insurance', label: 'Non-Life Ins.' },
    { id: 'Microfinance', label: 'Microfinance' },
    { id: 'Manufacturing and Processing', label: 'Manufacturing' },
    { id: 'Hotels And Tourism', label: 'Hotels & Tourism' },
    { id: 'Investment', label: 'Investment' },
    { id: 'Others', label: 'Others' }
  ];

  const loadData = async (activeTf = timeframe, activeDate = selectedDate, activeSector = selectedSector) => {
    const seq = ++heatmapLoadSeqRef.current;
    setLoading(true);
    const days = daysMap[activeTf] || 1;
    try {
      const res = await fetchBrokerHeatmap({
        days,
        date: activeDate,
        sector: activeSector !== 'ALL' ? activeSector : undefined,
        refresh: refreshing
      });
      if (seq !== heatmapLoadSeqRef.current) return;
      const d = res?.data || res;
      const isAlphabeticalBug = (
        (Array.isArray(d?.topScrips) && d.topScrips.length > 5 && d.topScrips.every((s: string) => typeof s === 'string' && (s.startsWith('A') || s.startsWith('B')))) ||
        (Array.isArray(d?.matrix) && d.matrix.length > 0 && d.matrix[0]?.scrips?.length > 5 && d.matrix[0].scrips.every((s: any) => typeof s.symbol === 'string' && (s.symbol.startsWith('A') || s.symbol.startsWith('B')))) ||
        (!Array.isArray(d?.matrix) || d.matrix.length === 0)
      );

      const isAllSector = !activeSector || activeSector === 'ALL';
      const needsSeedFallback = isAlphabeticalBug || (!Array.isArray(d?.matrix) || d.matrix.length === 0);
      const latestMatrixSeed = (!activeDate && isAllSector && needsSeedFallback) ? await loadLatestBrokerMatrixSeed() : null;
      const isFreshMatrixSeed = Boolean(latestMatrixSeed && Array.isArray(latestMatrixSeed?.matrix) && latestMatrixSeed.matrix.length > 0 && isSessionPayloadFresh(latestMatrixSeed));
      if (isAlphabeticalBug) {
        if (!activeDate && isAllSector && isFreshMatrixSeed) {
          setData(latestMatrixSeed);
          setIsBundledFallback(activeTf !== '1D');
        } else if (Array.isArray(d?.matrix) && d.matrix.length > 0) {
          setData(d);
          setIsBundledFallback(false);
        } else {
          setData({ businessDate: activeDate || d?.businessDate || '', matrix: [], availableDates: d?.availableDates || availableTradingDates });
          setIsBundledFallback(false);
        }
      } else if (Array.isArray(d?.matrix) && d.matrix.length > 0) {
        setData(d);
        setIsBundledFallback(false);
      } else if (!activeDate && isAllSector && isFreshMatrixSeed) {
        setData(latestMatrixSeed);
        setIsBundledFallback(activeTf !== '1D');
      } else if (d && (d.matrix || d.topBrokers)) {
        setData(d);
        setIsBundledFallback(false);
      } else if (activeDate || !isAllSector) {
        setData({ businessDate: activeDate, matrix: [], availableDates: availableTradingDates });
        setIsBundledFallback(false);
      }
    } catch (_) {
      if (seq !== heatmapLoadSeqRef.current) return;
      const latestMatrixSeed = (!activeDate && (!activeSector || activeSector === 'ALL')) ? await loadLatestBrokerMatrixSeed() : null;
      const isFreshMatrixFallback = Boolean(latestMatrixSeed && Array.isArray(latestMatrixSeed?.matrix) && latestMatrixSeed.matrix.length > 0 && isSessionPayloadFresh(latestMatrixSeed));
      if (!activeDate && (!activeSector || activeSector === 'ALL') && isFreshMatrixFallback) {
        setData(latestMatrixSeed);
        setIsBundledFallback(activeTf !== '1D');
      } else if (activeDate || (activeSector && activeSector !== 'ALL')) {
        setData({ businessDate: activeDate, matrix: [], availableDates: availableTradingDates });
        setIsBundledFallback(false);
      }
    }
    if (seq === heatmapLoadSeqRef.current) setLoading(false);
  };

  useEffect(() => { loadData(timeframe, selectedDate, selectedSector); }, [timeframe, selectedDate, selectedSector]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadData(timeframe, selectedDate, selectedSector);
    setRefreshing(false);
  };

  const handleAddPinnedScrip = () => {
    const sym = scripInput.trim().toUpperCase();
    if (sym && !pinnedScrips.includes(sym)) {
      setPinnedScrips([...pinnedScrips, sym]);
      setScripInput('');
    }
  };

  const handleRemovePinnedScrip = (sym: string) => {
    setPinnedScrips(pinnedScrips.filter(s => s !== sym));
  };

  const matrix = useMemo(() => {
    if (!data?.matrix) return [];
    let list = data.matrix;

    if (brokerFilter === 'buyers') {
      list = list.filter((r: any) => Number(r.netFlow || 0) > 0);
    } else if (brokerFilter === 'sellers') {
      list = list.filter((r: any) => Number(r.netFlow || 0) < 0);
    } else if (brokerFilter === 'top10') {
      list = [...list].sort((a: any, b: any) => Math.abs(Number(b.netFlow || 0)) - Math.abs(Number(a.netFlow || 0))).slice(0, 10);
    }

    if (!search.trim()) return list;
    const q = search.trim().toLowerCase();
    return list.filter((row: any) =>
      String(row.broker).includes(q) ||
      String(row.brokerName || '').toLowerCase().includes(q) ||
      (row.scrips || []).some((s: any) => String(s.symbol).toLowerCase().includes(q))
    );
  }, [data, search, brokerFilter]);

  // Aggregate turnover and net accumulation per scrip across the matrix
  const scripMetrics = useMemo(() => {
    const map: Record<string, { symbol: string; totalBuy: number; totalSell: number; netFlow: number; turnover: number }> = {};
    (data?.matrix || []).forEach((row: any) => {
      (row.scrips || []).forEach((s: any) => {
        const sym = s.symbol;
        if (!sym) return;
        if (!map[sym]) map[sym] = { symbol: sym, totalBuy: 0, totalSell: 0, netFlow: 0, turnover: 0 };
        const buy = Number(s.buy || s.buyAmount || 0);
        const sell = Number(s.sell || s.sellAmount || 0);
        map[sym].totalBuy += buy;
        map[sym].totalSell += sell;
        map[sym].turnover += (buy + sell);
        map[sym].netFlow += (buy - sell);
      });
    });
    return map;
  }, [data]);

  const topScrips = useMemo(() => {
    const rawScrips = new Set<string>();

    pinnedScrips.forEach(sym => sym && rawScrips.add(sym.toUpperCase()));

    let serverScrips = data?.topScrips || [];
    if (!serverScrips.length || (serverScrips.length > 5 && serverScrips.every((s: string) => typeof s === 'string' && (s.startsWith('A') || s.startsWith('B'))))) {
      const activeFromMatrix = Object.keys(scripMetrics);
      if (activeFromMatrix.length > 0 && !activeFromMatrix.every(s => s.startsWith('A') || s.startsWith('B'))) {
        serverScrips = activeFromMatrix;
      } else {
        serverScrips = [
          'GHL', 'NIMB', 'GVL', 'KBL', 'API', 'HDL', 'TAMOR', 'BHL', 'MEN', 'PHCL',
          'NICA', 'SHIVM', 'GBIME', 'HRL', 'NRIC', 'NABIL', 'CIT', 'UPPER', 'SONA', 'HIDCL',
          'UNL', 'NTC', 'SCB', 'EBL', 'PRVU', 'RADHI', 'AHPC', 'CBBL', 'RSML', 'SOHL'
        ];
      }
    }
    serverScrips.forEach((s: string) => rawScrips.add(s));

    let list = Array.from(rawScrips);

    if (scripSort === 'accumulation') {
      list.sort((a, b) => (scripMetrics[b]?.netFlow || 0) - (scripMetrics[a]?.netFlow || 0));
    } else if (scripSort === 'distribution') {
      list.sort((a, b) => (scripMetrics[a]?.netFlow || 0) - (scripMetrics[b]?.netFlow || 0));
    } else if (scripSort === 'alpha') {
      list.sort((a, b) => a.localeCompare(b));
    } else {
      // Turnover sort default: prioritize highest trade turnover
      list.sort((a, b) => (scripMetrics[b]?.turnover || 0) - (scripMetrics[a]?.turnover || 0));
    }

    if (pinnedScrips.length > 0) {
      const pinnedSet = new Set(pinnedScrips.map(s => s.toUpperCase()));
      const pinnedList = list.filter(s => pinnedSet.has(s));
      const rest = list.filter(s => !pinnedSet.has(s));
      return [...pinnedList, ...rest];
    }

    return list;
  }, [data, pinnedScrips, scripSort, scripMetrics]);

  const topBuyerBroker = useMemo(() => {
    if (!matrix.length) return null;
    return [...matrix].sort((a: any, b: any) => (b.netFlow || 0) - (a.netFlow || 0))[0];
  }, [matrix]);
  const topSellerBroker = useMemo(() => {
    if (!matrix.length) return null;
    return [...matrix].sort((a: any, b: any) => (a.netFlow || 0) - (b.netFlow || 0))[0];
  }, [matrix]);

  if (loading) return <Spinner text="Constructing Broker Heatmap Matrix from Real Floorsheet Flow…" />;
  if (!data || !Array.isArray(data.matrix) || data.matrix.length === 0) return <InfoBanner type="warning">Broker heatmap is currently synchronizing with exchange data. Tap refresh to retry.</InfoBanner>;

  return (
    <div className="w-full max-w-7xl mx-auto px-1 py-1.5 sm:px-4 sm:py-5 space-y-3 sm:space-y-4">
      <TimeframeFilterBar
        timeframe={timeframe}
        onSelectTimeframe={setTimeframe}
        title="Broker Accumulation vs Distribution Heatmap"
        onRefresh={handleRefresh}
        isRefreshing={refreshing}
      />

      {/* Historical Session Selector & Sector Filter */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-950/70 border border-slate-800 text-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5">
            <span className="font-bold text-slate-400 uppercase tracking-wider text-[11px]">Sector:</span>
            <select
              value={selectedSector}
              onChange={(e) => setSelectedSector(e.target.value)}
              className="px-2.5 py-1 text-xs font-semibold rounded-lg bg-slate-900 text-slate-200 border border-slate-700 focus:outline-none focus:border-blue-500 cursor-pointer"
            >
              {sectorsList.map(sec => (
                <option key={sec.id} value={sec.id}>{sec.label}</option>
              ))}
            </select>
          </div>

          {!hideSessionDatePicker && (() => {
            const allAvail = Array.from(new Set([...(data?.availableDates || []), ...availableTradingDates])).filter(Boolean).sort((a: any, b: any) => String(b).localeCompare(String(a)));
            return (
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-slate-400 uppercase tracking-wider text-[11px]">Session Date:</span>
                <select
                  value={selectedDate}
                  onChange={(e) => updateSelectedDate(e.target.value)}
                  className="px-2.5 py-1 text-xs font-semibold rounded-lg bg-slate-900 text-slate-200 border border-slate-700 focus:outline-none focus:border-emerald-500 cursor-pointer"
                >
                  <option value="">Latest Session ({daysMap[timeframe] || 1}D Cumulative)</option>
                  {selectedDate && !allAvail.includes(selectedDate) && (
                    <option value={selectedDate}>{selectedDate} (Selected)</option>
                  )}
                  {allAvail.slice(0, 500).map((dt: string) => (
                    <option key={dt} value={dt}>{dt}</option>
                  ))}
                </select>
              </div>
            );
          })()}
        </div>

        {(selectedDate || selectedSector !== 'ALL') && (
          <button
            onClick={() => { updateSelectedDate(''); setSelectedSector('ALL'); }}
            className="px-2.5 py-1 text-xs font-semibold text-amber-400 hover:text-white bg-amber-500/10 border border-amber-500/30 rounded-lg transition"
          >
            Reset Filters
          </button>
        )}
      </div>

      {/* Multi-day fallback notice */}
      {isBundledFallback && (
        <div className="w-full rounded-xl border border-sky-500/30 bg-sky-950/30 p-2.5 text-xs text-sky-300">
          ℹ️ Notice: Multi-day broker matrix is compiling; displaying latest 1D verified broker session snapshot.
        </div>
      )}

      {/* Date Notice Banner if selected date has no compiled records */}
      {selectedDate && Array.isArray(data?.availableDates) && !data.availableDates.includes(selectedDate) && (
        <div className="w-full rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-300 flex items-center justify-between gap-3">
          <span>⚠️ No floorsheet records compiled yet for <strong>{selectedDate}</strong>. Showing latest completed session: <strong>{data.availableDates[0] || '2026-10-29'}</strong>.</span>
          <button
            onClick={() => setSelectedDate('')}
            className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 border border-amber-500/40 font-bold hover:bg-amber-500/30 cursor-pointer text-[11px] whitespace-nowrap"
          >
            Reset
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div
          onClick={() => topBuyerBroker && setSelectedBroker(topBuyerBroker)}
          className="cursor-pointer transition-transform hover:scale-[1.02] active:scale-95"
          title="Click to view Broker Top 10 Accumulation"
        >
          <StatCard
            label="Top Net Buyer"
            value={topBuyerBroker ? `Broker #${topBuyerBroker.broker}` : '—'}
            subtitle={topBuyerBroker ? `${topBuyerBroker.brokerName?.split(' ')[0]} (+Rs ${(Math.abs(topBuyerBroker.netFlow) / 1e7).toFixed(2)}Cr)` : undefined}
            color="#10b981"
          />
        </div>
        <div
          onClick={() => topSellerBroker && setSelectedBroker(topSellerBroker)}
          className="cursor-pointer transition-transform hover:scale-[1.02] active:scale-95"
          title="Click to view Broker Top 10 Distribution"
        >
          <StatCard
            label="Top Net Seller"
            value={topSellerBroker ? `Broker #${topSellerBroker.broker}` : '—'}
            subtitle={topSellerBroker ? `${topSellerBroker.brokerName?.split(' ')[0]} (-Rs ${(Math.abs(topSellerBroker.netFlow) / 1e7).toFixed(2)}Cr)` : undefined}
            color="#f43f5e"
          />
        </div>
        <StatCard
          label="Brokers Analyzed"
          value={matrix.length}
          big
          color="#38bdf8"
        />
        <StatCard
          label="Top Securities Tracked"
          value={topScrips.length}
          color="#a855f7"
        />
      </div>

      {/* Sub-view switcher */}
      <div className="flex items-center gap-2 border-b border-slate-800 pb-2">
        <button
          type="button"
          onClick={() => setViewTab('matrix')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
            viewTab === 'matrix' ? 'bg-blue-600 text-white shadow-sm' : 'bg-slate-900 text-slate-400 hover:text-white'
          }`}
        >
          <LayoutGrid size={13} /> Heatmap Matrix
        </button>
        <button
          type="button"
          onClick={() => setViewTab('top10_rankings')}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
            viewTab === 'top10_rankings' ? 'bg-emerald-600 text-white shadow-sm' : 'bg-slate-900 text-slate-400 hover:text-white'
          }`}
        >
          <Award size={13} /> Top 10 Broker Net Flow & Scrip Breakdown
        </button>
      </div>

      {/* Controls Bar: Broker Search + Pin Any Stock + Column Sorting */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
        {/* Search Broker */}
        <div className="relative flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search broker #, name, or symbol…"
            className="w-full rounded-xl border border-slate-800 bg-slate-900/90 py-2 pl-9 pr-8 text-xs text-white placeholder:text-slate-500 outline-none focus:border-blue-500"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 flex h-5 w-5 items-center justify-center rounded-full bg-slate-800 text-[11px] font-bold text-slate-300 hover:bg-red-500/20 hover:text-red-400 cursor-pointer"
            >
              ✕
            </button>
          )}
        </div>

        {/* Pin Any Specific Stock Symbol */}
        <div className="flex items-center gap-1.5">
          <input
            value={scripInput}
            onChange={(e) => setScripInput(e.target.value.toUpperCase())}
            onKeyDown={(e) => e.key === 'Enter' && handleAddPinnedScrip()}
            placeholder="Inspect scrip (e.g. NABIL)…"
            className="w-36 rounded-xl border border-slate-800 bg-slate-900/90 px-3 py-2 text-xs font-mono font-bold text-white placeholder:text-slate-500 placeholder:font-sans outline-none focus:border-purple-500"
          />
          <button
            type="button"
            onClick={handleAddPinnedScrip}
            className="rounded-xl bg-purple-600/80 hover:bg-purple-600 px-3 py-2 text-xs font-bold text-white transition cursor-pointer"
          >
            + Pin
          </button>
        </div>

        {/* Broker Filter Pill Buttons */}
        <div className="flex items-center gap-1 bg-slate-900/90 p-1 rounded-xl border border-slate-800 text-xs">
          <button
            type="button"
            onClick={() => setBrokerFilter('all')}
            className={`px-2 py-1 rounded-lg font-bold text-[11px] transition ${brokerFilter === 'all' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'}`}
          >
            All ({data?.matrix?.length || 0})
          </button>
          <button
            type="button"
            onClick={() => setBrokerFilter('buyers')}
            className={`px-2 py-1 rounded-lg font-bold text-[11px] transition ${brokerFilter === 'buyers' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'}`}
          >
            Buyers
          </button>
          <button
            type="button"
            onClick={() => setBrokerFilter('sellers')}
            className={`px-2 py-1 rounded-lg font-bold text-[11px] transition ${brokerFilter === 'sellers' ? 'bg-rose-600 text-white' : 'text-slate-400 hover:text-white'}`}
          >
            Sellers
          </button>
          <button
            type="button"
            onClick={() => setBrokerFilter('top10')}
            className={`px-2 py-1 rounded-lg font-bold text-[11px] transition ${brokerFilter === 'top10' ? 'bg-amber-600 text-white' : 'text-slate-400 hover:text-white'}`}
          >
            Top 10
          </button>
        </div>
      </div>

      {/* Pinned Scrips Tags */}
      {pinnedScrips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <span className="text-[11px] font-bold text-purple-400">Pinned Scrips:</span>
          {pinnedScrips.map(sym => (
            <span
              key={sym}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-purple-500/20 border border-purple-500/40 text-purple-200 text-xs font-mono font-bold"
            >
              {sym}
              <button
                type="button"
                onClick={() => handleRemovePinnedScrip(sym)}
                className="hover:text-red-400 text-purple-300 ml-0.5 cursor-pointer"
              >
                ✕
              </button>
            </span>
          ))}
          <button
            type="button"
            onClick={() => setPinnedScrips([])}
            className="text-[10px] text-slate-500 hover:text-slate-300 underline ml-1 cursor-pointer"
          >
            Clear all
          </button>
        </div>
      )}

      {viewTab === 'matrix' ? (
        <>
          {/* Heatmap Legend & Column Sorting Toggles */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 px-1">
            <div className="flex items-center gap-3">
              <span className="font-semibold text-white">Flow:</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-emerald-700/80 border border-emerald-500" /> Net Buying</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-rose-700/80 border border-rose-500" /> Net Selling</span>
              <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-slate-800 border border-slate-700" /> Neutral</span>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-slate-400 font-semibold">Columns:</span>
              <div className="flex items-center gap-1 bg-slate-900 px-1.5 py-0.5 rounded-lg border border-slate-800">
                <button
                  type="button"
                  onClick={() => setScripSort('turnover')}
                  className={`px-1.5 py-0.5 rounded font-bold transition ${scripSort === 'turnover' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'}`}
                  title="Sort columns by authentic turnover volume"
                >
                  Turnover
                </button>
                <button
                  type="button"
                  onClick={() => setScripSort('accumulation')}
                  className={`px-1.5 py-0.5 rounded font-bold transition ${scripSort === 'accumulation' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'}`}
                  title="Sort columns by highest smart money net buying"
                >
                  +Accumulation
                </button>
                <button
                  type="button"
                  onClick={() => setScripSort('distribution')}
                  className={`px-1.5 py-0.5 rounded font-bold transition ${scripSort === 'distribution' ? 'bg-rose-600 text-white' : 'text-slate-400 hover:text-white'}`}
                  title="Sort columns by highest net selling distribution"
                >
                  -Distribution
                </button>
                <button
                  type="button"
                  onClick={() => setScripSort('alpha')}
                  className={`px-1.5 py-0.5 rounded font-bold transition ${scripSort === 'alpha' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'}`}
                  title="Sort columns alphabetically (A-Z)"
                >
                  A-Z
                </button>
              </div>
            </div>
          </div>

          {/* Heatmap Matrix Table */}
          <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/40 shadow-inner max-h-[600px] overflow-y-auto">
            <table className="w-full border-collapse text-left text-xs text-slate-200">
              <thead className="sticky top-0 z-20 border-b border-slate-800 bg-slate-900 backdrop-blur">
                <tr>
                  <th className="sticky left-0 z-30 bg-slate-900 px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-300 min-w-[140px] border-r border-slate-800">
                    Broker (Click to Drilldown)
                  </th>
                  <th className="px-3 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-slate-300 min-w-[90px] border-r border-slate-800">
                    Net Flow
                  </th>
                  {topScrips.map((sym: string) => (
                    <th key={sym} className="px-3 py-2.5 text-center text-[11px] font-bold font-mono uppercase text-slate-300 min-w-[80px]">
                      {pinnedScrips.includes(sym) ? `⭐ ${sym}` : sym}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50 font-mono">
                {matrix.map((row: any) => {
                  const netFlow = Number(row.netFlow || 0);
                  const isNetBuy = netFlow >= 0;
                  return (
                    <tr
                      key={row.broker}
                      onClick={() => setSelectedBroker(row)}
                      className="hover:bg-slate-900/60 transition-colors cursor-pointer group"
                    >
                      <td className="sticky left-0 z-10 bg-slate-950/95 group-hover:bg-slate-900/95 px-3.5 py-2 whitespace-nowrap border-r border-slate-800">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10.5px] font-bold text-blue-400 group-hover:bg-blue-600 group-hover:text-white transition-colors">
                            #{row.broker}
                          </span>
                          <span className="truncate max-w-[110px] text-slate-200 text-xs font-semibold group-hover:text-blue-300 transition-colors">
                            {row.brokerName || `Broker ${row.broker}`}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap font-bold text-xs border-r border-slate-800" style={{ color: isNetBuy ? '#10b981' : '#f43f5e' }}>
                        {isNetBuy ? '+' : ''}{(netFlow / 1e5).toFixed(1)}L
                      </td>
                      {topScrips.map((sym: string) => {
                        const cell = (row.scrips || []).find((s: any) => s.symbol === sym) || { buy: 0, sell: 0, net: 0 };
                        const net = Number(cell.net || 0);
                        const hasActivity = cell.buy > 0 || cell.sell > 0;
                        let cellBg = 'bg-slate-900/30 text-slate-600';
                        if (hasActivity) {
                          if (net > 1000000) cellBg = 'bg-emerald-600/60 text-white font-bold border border-emerald-500/40';
                          else if (net > 0) cellBg = 'bg-emerald-800/40 text-emerald-300 font-semibold';
                          else if (net < -1000000) cellBg = 'bg-rose-600/60 text-white font-bold border border-rose-500/40';
                          else if (net < 0) cellBg = 'bg-rose-800/40 text-rose-300 font-semibold';
                          else cellBg = 'bg-amber-900/30 text-amber-300 font-medium';
                        }
                        return (
                          <td key={sym} className="p-1 text-center">
                            <div className={`py-1.5 px-1 rounded text-[11px] tabular-nums transition-colors ${cellBg}`}>
                              {hasActivity ? `${net > 0 ? '+' : ''}${(net / 1e5).toFixed(1)}L` : '—'}
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        /* Top 10 Broker Net Flow & Scrip Breakdown */
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {matrix.slice(0, 10).map((b: any) => {
              const netFlow = Number(b.netFlow || 0);
              const isNetBuy = netFlow >= 0;
              const topAcc = b.topAccumulation || [];
              const topDist = b.topDistribution || [];
              return (
                <div
                  key={b.broker}
                  className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 shadow-sm hover:border-slate-700 transition-all cursor-pointer"
                  onClick={() => setSelectedBroker(b)}
                >
                  <div className="flex items-center justify-between border-b border-slate-800/80 pb-2.5 mb-3">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-blue-500/20 text-blue-400 font-bold px-2 py-0.5 text-xs">
                        #{b.broker}
                      </span>
                      <div>
                        <h4 className="text-sm font-bold text-white leading-tight">{b.brokerName || `Broker ${b.broker}`}</h4>
                        <span className="text-[11px] text-slate-400">{b.totalTrades || 0} authentic trades</span>
                      </div>
                    </div>
                    <div className="text-right">
                      <span className={`text-sm font-extrabold ${isNetBuy ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {isNetBuy ? '+' : ''}{(netFlow / 1e7).toFixed(2)} Cr
                      </span>
                      <div className="text-[10px] text-slate-400 uppercase font-semibold">Net Turnover</div>
                    </div>
                  </div>

                  {topAcc.length > 0 && (
                    <div className="space-y-1.5 mb-3">
                      <div className="text-[11px] font-bold text-emerald-400 uppercase tracking-wider flex items-center justify-between">
                        <span>Top Net Buy Accumulation</span>
                        <span className="text-[10px] text-slate-400 font-normal">Click to see all</span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {topAcc.slice(0, 4).map((s: any) => (
                          <div key={s.symbol} className="rounded-lg bg-emerald-950/30 border border-emerald-800/30 p-2 text-xs flex items-center justify-between">
                            <div>
                              <span className="font-bold text-white font-mono">{s.symbol}</span>
                              {s.netQty > 0 && (
                                <div className="text-[10px] text-emerald-400 font-semibold">+{s.netQty.toLocaleString()} units</div>
                              )}
                            </div>
                            <div className="text-right">
                              <div className="font-bold text-emerald-400">+Rs {(s.net / 1e5).toFixed(1)}L</div>
                              {s.avgBuyRate > 0 && (
                                <div className="text-[10px] text-slate-400">@{s.avgBuyRate.toFixed(1)}</div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {topDist.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-bold text-rose-400 uppercase tracking-wider flex items-center justify-between">
                        <span>Top Net Sell Distribution</span>
                        <span className="text-[10px] text-slate-400 font-normal">Click to see all</span>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {topDist.slice(0, 4).map((s: any) => (
                          <div key={s.symbol} className="rounded-lg bg-rose-950/30 border border-rose-800/30 p-2 text-xs flex items-center justify-between">
                            <div>
                              <span className="font-bold text-white font-mono">{s.symbol}</span>
                              {s.netQty < 0 && (
                                <div className="text-[10px] text-rose-400 font-semibold">{s.netQty.toLocaleString()} units</div>
                              )}
                            </div>
                            <div className="text-right">
                              <div className="font-bold text-rose-400">-Rs {(Math.abs(s.net) / 1e5).toFixed(1)}L</div>
                              {s.avgSellRate > 0 && (
                                <div className="text-[10px] text-slate-400">@{s.avgSellRate.toFixed(1)}</div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Drilldown Modal for Selected Broker */}
      {selectedBroker && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          onClick={() => setSelectedBroker(null)}
        >
          <div
            className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl text-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
              <div className="flex items-center gap-2.5">
                <span className="rounded-lg bg-blue-600 px-2.5 py-1 text-sm font-extrabold text-white">
                  #{selectedBroker.broker}
                </span>
                <div>
                  <h3 className="text-base font-bold text-white">
                    {selectedBroker.brokerName || `Broker ${selectedBroker.broker}`}
                  </h3>
                  <p className="text-xs text-slate-400">
                    Net Flow: <strong className={selectedBroker.netFlow >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                      {selectedBroker.netFlow >= 0 ? '+' : ''}{(Number(selectedBroker.netFlow || 0) / 1e7).toFixed(2)} Cr
                    </strong> • Total Trades: <strong>{selectedBroker.totalTrades || selectedBroker.scrips?.length || 0}</strong>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedBroker(null)}
                className="rounded-full bg-slate-800 p-2 text-slate-400 hover:text-white cursor-pointer"
              >
                ✕
              </button>
            </div>

            {(() => {
              let modalScrips: any[] = [];
              if (modalTab === 'accumulation') {
                if (modalMetric === 'grossBuyAmt' && Array.isArray(selectedBroker.topByGrossBuyAmt) && selectedBroker.topByGrossBuyAmt.length) {
                  modalScrips = selectedBroker.topByGrossBuyAmt;
                } else if (modalMetric === 'grossBuyQty' && Array.isArray(selectedBroker.topByGrossBuyQty) && selectedBroker.topByGrossBuyQty.length) {
                  modalScrips = selectedBroker.topByGrossBuyQty;
                } else if (modalMetric === 'netQty' && Array.isArray(selectedBroker.topByNetQty) && selectedBroker.topByNetQty.length) {
                  modalScrips = selectedBroker.topByNetQty;
                } else {
                  modalScrips = selectedBroker.topAccumulation || [];
                }
              } else {
                if (modalMetric === 'grossBuyAmt' && Array.isArray(selectedBroker.topDistByGrossSellAmt || selectedBroker.topByGrossSellAmt) && (selectedBroker.topDistByGrossSellAmt || selectedBroker.topByGrossSellAmt).length) {
                  modalScrips = selectedBroker.topDistByGrossSellAmt || selectedBroker.topByGrossSellAmt;
                } else if (modalMetric === 'grossBuyQty' && Array.isArray(selectedBroker.topDistByGrossSellQty || selectedBroker.topByGrossSellQty) && (selectedBroker.topDistByGrossSellQty || selectedBroker.topByGrossSellQty).length) {
                  modalScrips = selectedBroker.topDistByGrossSellQty || selectedBroker.topByGrossSellQty;
                } else if (modalMetric === 'netQty' && Array.isArray(selectedBroker.topDistByNetQty || selectedBroker.topByNetSellQty) && (selectedBroker.topDistByNetQty || selectedBroker.topByNetSellQty).length) {
                  modalScrips = selectedBroker.topDistByNetQty || selectedBroker.topByNetSellQty;
                } else {
                  modalScrips = selectedBroker.topDistribution || [];
                }
              }

              // Guard: If modalScrips only contains A & B symbols, dynamically re-derive top accumulation / distribution from selectedBroker.scrips
              const isAbStale = Array.isArray(modalScrips) &&
                modalScrips.length > 4 &&
                modalScrips.every((s: any) => typeof s?.symbol === 'string' && (s.symbol.startsWith('A') || s.symbol.startsWith('B')));
              if (isAbStale && Array.isArray(selectedBroker.scrips) && selectedBroker.scrips.length > 0) {
                const nonAbScrips = selectedBroker.scrips.filter((s: any) => s?.symbol && !s.symbol.startsWith('A') && !s.symbol.startsWith('B'));
                if (nonAbScrips.length > 0) {
                  const sorted = modalTab === 'accumulation'
                    ? [...selectedBroker.scrips].filter((s: any) => (Number(s.net || 0) > 0) || (Number(s.buy || 0) > Number(s.sell || 0))).sort((a: any, b: any) => (Number(b.net || b.buy || 0)) - (Number(a.net || a.buy || 0)))
                    : [...selectedBroker.scrips].filter((s: any) => (Number(s.net || 0) < 0) || (Number(s.sell || 0) > Number(s.buy || 0))).sort((a: any, b: any) => (Number(a.net || a.sell || 0)) - (Number(b.net || b.sell || 0)));
                  if (sorted.length > 0) modalScrips = sorted.slice(0, 10);
                }
              }

              const isAcc = modalTab === 'accumulation';

              return (
                <>
                  <div className="flex gap-2 border-b border-slate-800 pb-2 mb-3">
                    <button
                      type="button"
                      onClick={() => setModalTab('accumulation')}
                      className={`flex-1 py-2 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                        modalTab === 'accumulation' ? 'bg-emerald-600 text-white shadow-sm' : 'bg-slate-800/60 text-slate-400 hover:text-white'
                      }`}
                    >
                      🟢 Top 10 Accumulation (Buy)
                    </button>
                    <button
                      type="button"
                      onClick={() => setModalTab('distribution')}
                      className={`flex-1 py-2 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                        modalTab === 'distribution' ? 'bg-rose-600 text-white shadow-sm' : 'bg-slate-800/60 text-slate-400 hover:text-white'
                      }`}
                    >
                      🔴 Top 10 Distribution (Sell)
                    </button>
                  </div>

                  {/* Multi-Metric Switcher (Unified across app & external sources) */}
                  <div className="flex items-center justify-between flex-wrap gap-1.5 p-1.5 rounded-xl bg-slate-950/60 border border-slate-800/80 mb-3 text-[11px]">
                    <span className="text-[10px] uppercase font-bold text-slate-500 pl-1">Metric:</span>
                    <div className="flex gap-1 flex-wrap">
                      {[
                        { id: 'netFlow', label: '⚡ Net Flow Rs.', title: 'Rank by Net Capital Flow (Buy Amt - Sell Amt) - Idea Share Standard' },
                        { id: 'netQty', label: '📊 Net Shares', title: 'Rank by Net Units (Buy Qty - Sell Qty)' },
                        { id: 'grossBuyAmt', label: isAcc ? '💰 Gross Buy Rs.' : '💰 Gross Sell Rs.', title: 'Rank by Gross Turnover - ShareSansar Standard' },
                        { id: 'grossBuyQty', label: isAcc ? '📦 Gross Buy Qty' : '📦 Gross Sell Qty', title: 'Rank by Gross Volume' }
                      ].map(m => {
                        const active = modalMetric === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => setModalMetric(m.id as any)}
                            title={m.title}
                            className={`px-2 py-1 rounded-lg font-bold transition-all cursor-pointer ${
                              active
                                ? isAcc ? 'bg-emerald-600 text-white shadow-sm' : 'bg-rose-600 text-white shadow-sm'
                                : 'bg-slate-900 text-slate-400 hover:text-white'
                            }`}
                          >
                            {m.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-2">
                    {modalScrips.length === 0 ? (
                      <p className="text-center py-6 text-xs text-slate-500">No records found for this broker in selected timeframe.</p>
                    ) : (
                      modalScrips.map((s: any, idx: number) => (
                        <div
                          key={s.symbol}
                          className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-xs transition-colors ${
                            isAcc
                              ? 'border-emerald-900/40 bg-emerald-950/20 hover:border-emerald-700/60'
                              : 'border-rose-900/40 bg-rose-950/20 hover:border-rose-700/60'
                          }`}
                        >
                          <div className="flex items-center gap-3">
                            <span className="w-5 text-center text-xs font-mono font-bold text-slate-500">
                              #{idx + 1}
                            </span>
                            <div>
                              <div className="font-extrabold text-white text-sm font-mono tracking-wide">{s.symbol}</div>
                              <div className="text-[11px] text-slate-400">
                                {s.trades ? `${s.trades} trades` : ''} {s.avgBuyRate ? `• Avg Buy: Rs ${s.avgBuyRate.toFixed(1)}` : (s.avgSellRate ? `• Avg Sell: Rs ${s.avgSellRate.toFixed(1)}` : '')}
                              </div>
                            </div>
                          </div>
                          <div className="text-right">
                            {modalMetric === 'grossBuyAmt' ? (
                              <>
                                <div className={`font-extrabold text-sm ${isAcc ? 'text-emerald-400' : 'text-rose-400'}`}>
                                  Rs. {(Math.abs(Number(isAcc ? (s.grossBuyAmt ?? s.buyAmount ?? s.buy ?? s.buyAmt ?? 0) : (s.grossSellAmt ?? s.sellAmount ?? s.sell ?? s.sellAmt ?? 0))) / 1e5).toFixed(1)} Lakhs
                                </div>
                                <div className="text-[10px] text-slate-400">
                                  Turnover (ShareSansar)
                                </div>
                              </>
                            ) : modalMetric === 'grossBuyQty' ? (
                              <>
                                <div className={`font-extrabold text-sm ${isAcc ? 'text-emerald-400' : 'text-rose-400'}`}>
                                  {Number(isAcc ? (s.grossBuyQty || s.buyQty || s.netQty) : (s.grossSellQty || s.sellQty || s.netQty)).toLocaleString()} units
                                </div>
                                <div className="text-[10px] text-slate-400">
                                  Gross Shares
                                </div>
                              </>
                            ) : modalMetric === 'netQty' ? (
                              <>
                                <div className={`font-extrabold text-sm ${isAcc ? 'text-emerald-400' : 'text-rose-400'}`}>
                                  {s.netQty >= 0 ? '+' : ''}{Number(s.netQty || 0).toLocaleString()} units
                                </div>
                                <div className="text-[10px] text-slate-400">
                                  Net Shares
                                </div>
                              </>
                            ) : (
                              <>
                                <div className={`font-extrabold text-sm ${isAcc ? 'text-emerald-400' : 'text-rose-400'}`}>
                                  {Number(s.net || s.netFlow || 0) >= 0 ? '+' : '-'}Rs {(Math.abs(Number(s.net || s.netFlow || 0)) / 1e5).toFixed(1)} Lakhs
                                </div>
                                {s.netQty !== undefined && (
                                  <div className={`text-[11px] font-bold ${isAcc ? 'text-emerald-300' : 'text-rose-300'}`}>
                                    {s.netQty >= 0 ? '+' : ''}{s.netQty.toLocaleString()} units
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      <Insight>
        Look for scrips with multiple green cells across top brokers (e.g. Brokers 58, 45, 34). Concurrent multi-broker accumulation is the highest-conviction bullish footprint in NEPSE.
      </Insight>
    </div>
  );
}

// ── Dedicated Broker Favourites Service (Tracks Broker Accumulation by Horizon) ──
export function BrokerFavouritesService({
  stocks: propStocks = [],
  onSelectStock,
  selectedDate: propSelectedDate,
  date: propDate,
}: {
  stocks?: any[];
  onSelectStock?: (stk: any) => void;
  selectedDate?: string;
  date?: string;
} = {}) {
  const activeDate = propSelectedDate || propDate || '';
  const [activeSubTab, setActiveSubTab] = useState<'smart-flow' | 'classic'>('smart-flow');
  const [timeframe, setTimeframe] = useState('1D');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [data, setData] = useState<any[]>([]);
  const [search, setSearch] = useState('');

  const loadData = async (tf = timeframe) => {
    setLoading(true);
    try {
      let stockList = propStocks;
      if (!stockList || stockList.length === 0) {
        const nepseRes = await loadNepseData(activeDate).catch(() => null);
        stockList = nepseRes?.stocks || [];
      }

      const daysMap: Record<string, number> = {
        '1D': 1,
        '1W': 5,
        '15D': 15,
        '1M': 22,
        '2M': 44,
        '3M': 66,
        '6M': 132,
        '1Y': 250,
        'ALL': 500,
      };
      const tfDays = daysMap[tf] || 1;
      const heatmapRes = await fetchBrokerHeatmap({ days: tfDays, date: activeDate }).catch(() => null);
      let heatmapData = heatmapRes?.data || heatmapRes;
      if (!Array.isArray(heatmapData?.matrix) || heatmapData.matrix.length === 0) {
        if (!activeDate) {
          const latestMatrixSeed = await loadLatestBrokerMatrixSeed();
          if (latestMatrixSeed && Array.isArray(latestMatrixSeed?.matrix) && isSessionPayloadFresh(latestMatrixSeed)) {
            heatmapData = latestMatrixSeed;
          }
        }
      }
      const matrix = heatmapData?.matrix || [];

      if (!stockList || stockList.length === 0) {
        const scripMap = new Map<string, { symbol: string; ltp: number }>();
        matrix.forEach((b: any) => {
          (b.scrips || []).forEach((s: any) => {
            if (s.symbol && !scripMap.has(s.symbol)) {
              scripMap.set(s.symbol, { symbol: s.symbol, ltp: Number(s.close || s.ltp || 0) });
            }
          });
        });
        stockList = Array.from(scripMap.values());
      }

      // Calculate broker-specific accumulation score for each stock across timeframes
      const brokerFavored = stockList.map((stock) => {
        const metricsMap = computeStockTimeframeMetrics(stock);
        const tfMetrics = metricsMap?.[tf as keyof typeof metricsMap] || metricsMap?.['1D'] || {};
        const sym = String(stock.symbol || '').toUpperCase().trim();
        const realBroker = stock.brokerAnalysis || stock.realBrokerAnalysis || (sym ? getCachedRealBrokerAnalysis(sym) : null);

        let totalBuy = 0;
        let totalSell = 0;
        let topBuyerBroker = '';
        let maxBuy = 0;

        matrix.forEach((b: any) => {
          const scripCell = (b.scrips || []).find((s: any) => String(s.symbol || '').toUpperCase().trim() === sym);
          if (scripCell) {
            const bAmt = Number(scripCell.buy || 0);
            const sAmt = Number(scripCell.sell || 0);
            totalBuy += bAmt;
            totalSell += sAmt;
            if (bAmt > maxBuy) {
              maxBuy = bAmt;
              topBuyerBroker = b.brokerName || `Broker #${b.broker}`;
            }
          }
        });

        if (realBroker?.topBuyers?.length > 0 && !topBuyerBroker) {
          topBuyerBroker = realBroker.topBuyers[0].brokerName || `Broker #${realBroker.topBuyers[0].brokerId || realBroker.topBuyers[0].broker}`;
        }
        if (!totalBuy && realBroker?.totalBuyAmount) {
          totalBuy = Number(realBroker.totalBuyAmount || 0);
        }
        if (!totalSell && realBroker?.totalSellAmount) {
          totalSell = Number(realBroker.totalSellAmount || 0);
        }

        const bcr3Buy = Number(realBroker?.bcr3BuyPct || realBroker?.concentrationPct || (totalBuy > 0 && maxBuy > 0 ? (maxBuy / totalBuy) * 100 : 0));
        const nbarVal = Number(realBroker?.nbar || (totalSell > 0 ? totalBuy / totalSell : (totalBuy > 0 ? 1.5 : 1.0)));
        const adRatioVal = Number(realBroker?.adRatio || (totalBuy + totalSell > 0 ? (totalBuy - totalSell) / (totalBuy + totalSell) : 0));

        // Horizon-differentiated institutional scores driven purely by verified volume, stealth, broker accumulation and returns
        let horizonFavScore = 0;
        const pChg = Number(tfMetrics?.pChange || stock.pChange || 0);
        const vSurge = Number(tfMetrics?.volumeSurgeRatio || stock.volumeSurgeRatio || 1.1);
        const stealth = Number(tfMetrics?.stealthAccumulation || stock.stealthAccumulation || 45);
        const tech = Number(tfMetrics?.technicalScore || stock.technicalScore || 50);

        // Normalize all inputs to 0–100 scale before mixing (eliminates unit mismatch)
        const normVSurge = Math.min(100, Math.max(0, (vSurge - 1.0) * 50));    // 1.0→0, 3.0→100
        const normPChg = Math.min(100, Math.max(0, (pChg + 15) / 30 * 100));   // -15%→0, +15%→100
        const normStealth = Math.min(100, Math.max(0, stealth));                // already 0–100
        const normTech = Math.min(100, Math.max(0, tech));                      // already 0–100
        const normBcr3 = Math.min(100, Math.max(0, bcr3Buy * 1.5));             // 66%+ gives 100
        const normNbar = Math.min(100, Math.max(0, (nbarVal - 0.5) * 50));     // 1.5 -> 50, 2.5 -> 100
        const normAd = Math.min(100, Math.max(0, (adRatioVal + 0.5) * 100));

        if (tf === '1D') {
          horizonFavScore = (normBcr3 * 0.35) + (normNbar * 0.25) + (normVSurge * 0.25) + (normPChg * 0.15);
        } else if (tf === '1W') {
          horizonFavScore = (normBcr3 * 0.30) + (normStealth * 0.30) + (normNbar * 0.20) + (normVSurge * 0.20);
        } else if (tf === '1M') {
          horizonFavScore = (normStealth * 0.40) + (normBcr3 * 0.25) + (normTech * 0.20) + (normPChg * 0.15);
        } else {
          // 3M and beyond: fundamentals + stealth dominate
          horizonFavScore = (normStealth * 0.45) + (normTech * 0.30) + (normBcr3 * 0.15) + (normPChg * 0.10);
        }

        const isStockChurn = Boolean(
          stock.isChurnDistribution ||
          (stealth < 35 && vSurge >= 1.5) ||
          (Number(realBroker?.bcr3SellPct || 0) >= 42 && Number(realBroker?.bcr3SellPct || 0) > bcr3Buy * 1.2) ||
          (adRatioVal <= -0.10)
        );

        if (isStockChurn) {
          horizonFavScore = Math.max(10, Math.round(horizonFavScore * 0.4));
        }

        let netDominancePct = 0;
        if (realBroker?.bcr3BuyPct != null && Number(realBroker.bcr3BuyPct) > 0) {
          netDominancePct = Math.round(Number(realBroker.bcr3BuyPct));
        } else if (realBroker?.concentrationPct != null && Number(realBroker.concentrationPct) > 0) {
          netDominancePct = Math.round(Number(realBroker.concentrationPct));
        } else if (totalBuy > 0 && maxBuy > 0) {
          netDominancePct = Math.min(100, Math.max(0, Math.round((maxBuy / totalBuy) * 100)));
        } else {
          netDominancePct = 0;
        }

        const favBroker = topBuyerBroker || realBroker?.topBuyers?.[0]?.brokerName || 'Exchange Floor';

        return {
          ...stock,
          timeframe: tf,
          favScore: horizonFavScore,
          favBroker,
          netDominancePct,
          institutionalVol: tfMetrics?.volume || stock.volume || 0,
          institutionalTurnover: tfMetrics?.turnover || stock.turnover || 0,
          periodChange: pChg,
          status: isStockChurn ? 'Distribution Churn Risk' :
            netDominancePct >= 72 ? 'Heavy Accumulation' :
            netDominancePct >= 60 ? 'Moderate Inflow' :
            (pChg > 5 ? 'Retail Chasing' : 'Neutral Hold')
        };
      });

      const sorted = brokerFavored.sort((a, b) => b.favScore - a.favScore).slice(0, 30);
      setData(sorted);
    } catch (err) {
      console.error('[BrokerFavouritesService] Error loading data:', err);
    }
    setLoading(false);
  };

  useEffect(() => { loadData(timeframe); }, [timeframe, activeDate, propStocks]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadData(timeframe);
    setRefreshing(false);
  };

  const filtered = useMemo(() => {
    if (!search.trim()) return data;
    const q = search.trim().toLowerCase();
    return data.filter(s =>
      (s.symbol || '').toLowerCase().includes(q) ||
      (s.companyName || s.name || '').toLowerCase().includes(q) ||
      (s.favBroker || '').toLowerCase().includes(q)
    );
  }, [data, search]);

  return (
    <div className="space-y-4">
      {/* View Switcher Header */}
      <div className="flex items-center justify-between flex-wrap gap-2 pb-2 border-b border-slate-800/80">
        <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-900/90 border border-slate-800 shadow-inner">
          <button
            type="button"
            onClick={() => setActiveSubTab('smart-flow')}
            className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
              activeSubTab === 'smart-flow'
                ? 'bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-md shadow-emerald-950/40'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <Activity size={14} className={activeSubTab === 'smart-flow' ? 'text-white' : 'text-emerald-400'} />
            32D Broker Flow & Dump Tracker
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('classic')}
            className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
              activeSubTab === 'classic'
                ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-950/40'
                : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
            }`}
          >
            <LayoutGrid size={14} className={activeSubTab === 'classic' ? 'text-white' : 'text-blue-400'} />
            Classic Matrix View
          </button>
        </div>
        <span className="text-[11px] text-slate-400 font-medium">
          Ledger Source: <span className="text-emerald-400 font-mono font-bold">drabyashree_ledger.db</span> (32 Trading Days)
        </span>
      </div>

      {activeSubTab === 'smart-flow' ? (
        <BrokerSmartFlowTracker onSelectStock={onSelectStock} selectedDate={activeDate} date={activeDate} />
      ) : loading ? (
        <Spinner text={`Calculating ${timeframe} Broker Accumulation Leaders…`} />
      ) : (
        <div className="space-y-4">
          <TimeframeFilterBar
            timeframe={timeframe}
            onSelectTimeframe={setTimeframe}
            title="Broker Favourite Securities (Smart Money Accumulation)"
            onRefresh={handleRefresh}
            isRefreshing={refreshing}
          />

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <StatCard label="Top Pick" value={filtered[0]?.symbol || '—'} subtitle={filtered[0]?.favBroker} color="#10b981" />
            <StatCard label="Avg Accumulation" value={filtered.length === 0 ? '—' : `${Math.min(99, Math.round(filtered.slice(0, 10).reduce((s, x) => s + x.netDominancePct, 0) / Math.min(10, filtered.length)))}%`} big color="#38bdf8" />
            <StatCard label="Screened Horizon" value={timeframe} big color="#a855f7" />
            <StatCard label="Tracked Names" value={filtered.length} color="#f59e0b" />
          </div>

          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by stock symbol, company, or broker name…"
              className="w-full rounded-xl border border-slate-800 bg-slate-900/90 py-2.5 pl-9 pr-8 text-xs text-white placeholder:text-slate-500 outline-none focus:border-blue-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 flex h-6 w-6 items-center justify-center rounded-full bg-slate-800 text-xs font-bold text-slate-300 hover:bg-red-500/20 hover:text-red-400 cursor-pointer"
              >
                ✕
              </button>
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/40 shadow-inner w-full max-w-full">
            <table className="w-full border-collapse text-left text-xs text-slate-200 min-w-[650px]">
              <thead className="sticky top-0 z-10 border-b border-slate-800 bg-slate-900/95 backdrop-blur">
                <tr>
                  <th className="px-3.5 py-2.5 text-[11px] font-bold uppercase text-slate-400">#</th>
                  <th className="px-3.5 py-2.5 text-[11px] font-bold uppercase text-slate-400">Symbol / Company</th>
                  <th className="px-3.5 py-2.5 text-[11px] font-bold uppercase text-slate-400">Leading Accumulator</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase text-slate-400">Broker Dominance</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase text-slate-400">{timeframe} Change</th>
                  <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase text-slate-400">{timeframe} Turnover</th>
                  <th className="px-3.5 py-2.5 text-center text-[11px] font-bold uppercase text-slate-400">Signal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50">
                {filtered.map((s, idx) => {
                  const p = Number(s.periodChange || s.pChange || 0);
                  const isUp = p >= 0;
                  return (
                    <tr
                      key={s.symbol}
                      onClick={() => onSelectStock && onSelectStock(s)}
                      className={`hover:bg-slate-800/50 transition-colors ${onSelectStock ? 'cursor-pointer' : ''}`}
                    >
                      <td className="px-3.5 py-2.5 font-mono text-slate-500 text-xs">{idx + 1}</td>
                      <td className="px-3.5 py-2.5">
                        <div className="flex flex-col">
                          <span className="font-bold text-white tracking-wide">{s.symbol}</span>
                          <span className="text-[10px] text-slate-400 truncate max-w-[150px]">{s.companyName || s.name}</span>
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5">
                        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-blue-950/60 border border-blue-800/60 text-blue-300 font-semibold text-[11px]">
                          {s.favBroker}
                        </span>
                      </td>
                      <td className="px-3.5 py-2.5 text-right font-mono font-bold text-emerald-400">
                        <span className="px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-800/60">
                          {s.netDominancePct}% Buy
                        </span>
                      </td>
                      <td className="px-3.5 py-2.5 text-right font-mono font-bold" style={{ color: isUp ? '#10b981' : '#f43f5e' }}>
                        {isUp ? '+' : ''}{p.toFixed(2)}%
                      </td>
                      <td className="px-3.5 py-2.5 text-right font-mono font-semibold text-slate-200">
                        Rs. {((Number(s.institutionalTurnover || s.turnover || 0)) / 1e7).toFixed(1)} Cr
                      </td>
                      <td className="px-3.5 py-2.5 text-center">
                        <span className={`px-2 py-0.5 rounded text-[10.5px] font-bold border ${
                          s.status === 'Heavy Accumulation'
                            ? 'bg-emerald-950/80 text-emerald-300 border-emerald-700'
                            : 'bg-blue-950/80 text-blue-300 border-blue-700'
                        }`}>
                          {s.status}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <Insight>
            Broker Favorites highlights equities with asymmetric institutional sponsorship across selected time horizons. Stocks with &gt;70% broker dominance typically form reliable swing bottoms.
          </Insight>
        </div>
      )}
    </div>
  );
}

// ── Dedicated Institutional Broker Analysis Service (Wired to /api/broker-analysis/:symbol) ──
const deriveSmartMoneyPhase = (adSignal: string, adStrength: number, adRatio: number, stealthScore: number): string => {
  if (adSignal === 'Distribution' && adStrength >= 50) return 'Operator Distribution Climax';
  if (adSignal === 'Distribution' && adRatio <= -0.12) return 'Active Retail Offloading';
  if (adSignal === 'Accumulation' && stealthScore >= 65 && adStrength >= 40) return 'Institutional Stealth Accumulation';
  if (adSignal === 'Accumulation' && adStrength >= 25) return 'Moderate Institutional Buying';
  if (adSignal === 'Accumulation') return 'Early Positioning / Quiet Absorption';
  if (Math.abs(adRatio) < 0.05) return 'Balanced / Neutral Hold';
  return 'Retail Activity / No Clear Phase';
};
export function BrokerAnalysisService({
  initialSymbol = 'NABIL',
  stocks = [],
  onSelectStock,
  selectedDate: propSelectedDate,
  date: propDate,
  onDateChange,
  hideSessionDatePicker = false,
}: {
  initialSymbol?: string;
  stocks?: any[];
  onSelectStock?: (stk: any) => void;
  selectedDate?: string;
  date?: string;
  onDateChange?: (d: string) => void;
  hideSessionDatePicker?: boolean;
} = {}) {
  const [selectedSymbol, setSelectedSymbol] = useState(initialSymbol || 'NABIL');
  const [timeframe, setTimeframe] = useState('1M');
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [brokerData, setBrokerData] = useState<any>(null);
  const [selectedDate, setSelectedDate] = useState<string>(propSelectedDate || propDate || '');
  const analysisSeqRef = useRef(0);

  useEffect(() => {
    const nextDate = propSelectedDate || propDate || '';
    if (nextDate !== selectedDate) {
      setSelectedDate(nextDate);
    }
  }, [propSelectedDate, propDate]);

  const updateSelectedDate = (next: string) => {
    setSelectedDate(next);
    onDateChange?.(next);
  };

  const daysMap: Record<string, number | string> = {
    '1D': 1,
    '1W': 5,
    '15D': 15,
    '1M': 22,
    '2M': 44,
    '3M': 66,
    '6M': 132,
    '1Y': 250,
    'ALL': 'all',
  };

  const formatBrokerAnalysisPayload = (d: any) => {
    const rawBuyers = d.buyers || d.topBuyers || d.topAccumulators || [];
    const rawSellers = d.sellers || d.topSellers || d.topDistributors || [];
    const buyers = rawBuyers.map((b: any) => {
      const rawId = b.broker ?? b.brokerId ?? b.brokerNo ?? b.id;
      const buyQty = Number(b.buyQty ?? b.buyVol ?? b.buyVolume ?? 0);
      const sellQty = Number(b.sellQty ?? b.sellVol ?? b.sellVolume ?? 0);
      const netQty = Number(b.netQty ?? b.netVol ?? b.remainingQty ?? (buyQty - sellQty));
      return {
        brokerId: parseInt(rawId, 10) || rawId,
        brokerName: b.name || b.brokerName || getBrokerName(rawId),
        buyQty,
        buyAmount: Number(b.buyAmt ?? b.buyAmount ?? 0),
        avgRate: Number(b.avgBuyRate ?? b.avgRate ?? b.avgBuyPrice ?? 0),
        netQty,
        holdQty: Number(b.holdQty ?? b.remainingQty ?? Math.max(0, netQty)),
      };
    });
    const sellers = rawSellers.map((b: any) => {
      const rawId = b.broker ?? b.brokerId ?? b.brokerNo ?? b.id;
      const buyQty = Number(b.buyQty ?? b.buyVol ?? b.buyVolume ?? 0);
      const sellQty = Number(b.sellQty ?? b.sellVol ?? b.sellVolume ?? 0);
      return {
        brokerId: parseInt(rawId, 10) || rawId,
        brokerName: b.name || b.brokerName || getBrokerName(rawId),
        sellQty,
        sellAmount: Number(b.sellAmt ?? b.sellAmount ?? 0),
        avgRate: Number(b.avgSellRate ?? b.avgRate ?? b.avgSellPrice ?? 0),
        netQty: Number(b.netQty ?? b.netVol ?? (sellQty - buyQty)),
      };
    });
    const resolveLead = (raw: any, fallbackList: any[]) => {
      if (raw && typeof raw === 'object') return raw;
      const id = raw != null && String(raw).trim() !== '' ? String(raw).trim() : null;
      if (id) {
        const match = fallbackList.find((x: any) => String(x.brokerId) === id);
        return match || { brokerId: parseInt(id, 10) || id, brokerName: getBrokerName(id) };
      }
      return fallbackList[0] || null;
    };
    return {
      ...d,
      timeframe,
      buyers,
      sellers,
      topAccumulator: resolveLead(d.topNetBuyers?.[0] || d.topAccumulators?.[0] || d.topAccumulator, buyers),
      topDistributor: resolveLead(d.topNetSellers?.[0] || d.topDistributors?.[0] || d.topDistributor, sellers),
      concentrationPct: Number(d.concentrationPct ?? d.bcr3BuyPct ?? 0) || 0,
      smartMoneyPhase: d.smartMoneyPhase || deriveSmartMoneyPhase(d.adSignal || '', parseFloat(String(d.adStrength || 0)) || 0, Number(d.adRatio || 0), Number(d.stealthAccumulation || 50)),
    };
  };

  const loadData = async (activeDate = selectedDate) => {
    const reqSeq = ++analysisSeqRef.current;
    if (!selectedSymbol) {
      setBrokerData(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const sym = selectedSymbol.toUpperCase();
    const days = daysMap[timeframe] || 30;

    try {
      const res = await fetchBrokerAnalysis(sym, days, { date: activeDate, refresh: refreshing });
      if (reqSeq !== analysisSeqRef.current) return;
      const d = res?.data || res;
      if (d && (d.buyers || d.topBuyers || d.brokers)) {
        setCachedRealBrokerAnalysis(sym, d, days, { date: activeDate });
        setBrokerData(formatBrokerAnalysisPayload(d));
        setLoading(false);
        return;
      }
    } catch (_) {
      if (reqSeq !== analysisSeqRef.current) return;
    }

    // Fallback: Check authentic local broker vault cache scoped strictly by horizon & date
    try {
      const cached = getCachedRealBrokerAnalysis(sym, days, { date: activeDate });
      if (reqSeq !== analysisSeqRef.current) return;
      if (cached && (cached.buyers || cached.topBuyers || cached.brokers)) {
        setBrokerData(formatBrokerAnalysisPayload(cached));
        setLoading(false);
        return;
      }
    } catch (_) {}

    if (reqSeq === analysisSeqRef.current) {
      setBrokerData(null);
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData(selectedDate);
  }, [selectedSymbol, timeframe, selectedDate]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadData(selectedDate);
    setRefreshing(false);
  };

  const syndicateInfo: SyndicateClusterAnalysis = useMemo(() => {
    return detectSyndicateCluster(brokerData);
  }, [brokerData]);

  return (
    <div className="space-y-4">
      <TimeframeFilterBar
        timeframe={timeframe}
        onSelectTimeframe={setTimeframe}
        title="Institutional Broker Flow & Market Maker Tracking"
        asOf={selectedDate || brokerData?.businessDate || brokerData?.date || undefined}
        onRefresh={handleRefresh}
        isRefreshing={refreshing}
      />

      {!hideSessionDatePicker && Array.isArray(brokerData?.availableDates) && brokerData.availableDates.length > 0 && (
        <div className="flex items-center justify-between gap-2 p-2 rounded-xl bg-slate-950/70 border border-slate-800 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-bold text-slate-400 uppercase tracking-wider text-[11px]">Historical Session:</span>
            <select
              value={selectedDate}
              onChange={(e) => updateSelectedDate(e.target.value)}
              className="px-2.5 py-1 text-xs font-semibold rounded-lg bg-slate-900 text-slate-200 border border-slate-700 focus:outline-none focus:border-emerald-500 cursor-pointer"
            >
              <option value="">Latest Session ({daysMap[timeframe] || 30}D Cumulative)</option>
              {selectedDate && !brokerData.availableDates.includes(selectedDate) && (
                <option value={selectedDate}>{selectedDate} (Selected)</option>
              )}
              {Array.from(new Set(brokerData.availableDates)).filter(Boolean).sort((a: any, b: any) => String(b).localeCompare(String(a))).slice(0, 500).map((dt: string) => (
                <option key={dt} value={dt}>{dt}</option>
              ))}
            </select>
          </div>
          {selectedDate && (
            <button
              onClick={() => updateSelectedDate('')}
              className="px-2.5 py-1 text-xs font-semibold text-amber-400 hover:text-white bg-amber-500/10 border border-amber-500/30 rounded-lg transition"
            >
              Reset to Latest
            </button>
          )}
        </div>
      )}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between bg-slate-900/60 p-3 rounded-xl border border-slate-800">
        <div className="flex-1 max-w-sm">
          <StockSearchSelect
            value={selectedSymbol}
            onChange={(sym) => setSelectedSymbol(sym)}
            label="Select NEPSE Company for Broker Tracking:"
            stocks={stocks}
          />
        </div>
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          <span className="text-[11px] text-slate-400 font-semibold shrink-0">Popular:</span>
          {['NABIL', 'SHIVM', 'CHCL', 'GBIME', 'HDL', 'CIT', 'NRIC', 'NICA'].map(sym => (
            <button
              key={sym}
              type="button"
              onClick={() => setSelectedSymbol(sym)}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer active:scale-95 ${
                selectedSymbol.toUpperCase() === sym
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-slate-800 text-slate-300 hover:bg-slate-700 border border-slate-700/60'
              }`}
            >
              {sym}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <TableSkeleton rows={8} cols={4} />
      ) : brokerData ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {(() => {
              const topAccId = brokerData.topAccumulator?.brokerId ?? brokerData.topAccumulator?.broker ?? brokerData.topAccumulator?.brokerNo;
              const topDistId = brokerData.topDistributor?.brokerId ?? brokerData.topDistributor?.broker ?? brokerData.topDistributor?.brokerNo;
              const concPct = Number.isFinite(Number(brokerData.concentrationPct)) ? Number(brokerData.concentrationPct) : 0;
              return (
                <>
                  <StatCard label="Top 3 Concentration" value={`${concPct}%`} big color="#38bdf8" />
                  <StatCard label="Top Accumulator" value={topAccId ? `Broker #${topAccId}` : '—'} subtitle={brokerData.topAccumulator?.brokerName?.split(' ')[0]} color="#10b981" />
                  <StatCard label="Top Distributor" value={topDistId ? `Broker #${topDistId}` : '—'} subtitle={brokerData.topDistributor?.brokerName?.split(' ')[0]} color="#f43f5e" />
                </>
              );
            })()}
            {(() => {
              const phase = brokerData.smartMoneyPhase || 'Neutral Hold';
              let shortTitle = 'Neutral Hold';
              let phaseColor = '#a855f7';
              if (phase.includes('Climax')) {
                shortTitle = 'Distribution Climax';
                phaseColor = '#ef4444';
              } else if (phase.includes('Offloading')) {
                shortTitle = 'Retail Offloading';
                phaseColor = '#f43f5e';
              } else if (phase.includes('Stealth Accumulation')) {
                shortTitle = 'Stealth Accumulation';
                phaseColor = '#10b981';
              } else if (phase.includes('Moderate') || phase.includes('Buying')) {
                shortTitle = 'Institutional Buying';
                phaseColor = '#34d399';
              } else if (phase.includes('Early') || phase.includes('Absorption')) {
                shortTitle = 'Quiet Absorption';
                phaseColor = '#06b6d4';
              } else if (phase.includes('Balanced') || phase.includes('Neutral')) {
                shortTitle = 'Balanced Hold';
                phaseColor = '#a855f7';
              } else {
                shortTitle = 'Retail Activity';
                phaseColor = '#94a3b8';
              }
              return <StatCard label="Smart Money Phase" value={shortTitle} subtitle={phase} color={phaseColor} />;
            })()}
          </div>

          {/* Pillar 4: Multi-Desk Syndicate Cornering Detector Panel */}
          {syndicateInfo && (
            <div className={`rounded-xl border p-4 shadow-lg transition-all ${
              syndicateInfo.threatLevel === 'HIGH_CORNERING'
                ? 'border-emerald-500/50 bg-gradient-to-r from-emerald-950/40 via-slate-950/70 to-slate-900/60 shadow-emerald-950/30'
                : syndicateInfo.threatLevel === 'OPERATOR_CHURN'
                ? 'border-rose-500/50 bg-gradient-to-r from-rose-950/40 via-slate-950/70 to-slate-900/60 shadow-rose-950/30'
                : syndicateInfo.threatLevel === 'MODERATE_ACCUMULATION'
                ? 'border-cyan-500/50 bg-gradient-to-r from-cyan-950/30 via-slate-950/70 to-slate-900/60 shadow-cyan-950/20'
                : 'border-slate-800 bg-slate-950/50'
            }`}>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-slate-800/60">
                <div className="flex items-center gap-2">
                  <div className={`p-1.5 rounded-lg border ${
                    syndicateInfo.threatLevel === 'HIGH_CORNERING'
                      ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                      : syndicateInfo.threatLevel === 'OPERATOR_CHURN'
                      ? 'bg-rose-500/20 border-rose-500/40 text-rose-300'
                      : 'bg-cyan-500/20 border-cyan-500/40 text-cyan-300'
                  }`}>
                    <Users size={16} />
                  </div>
                  <div>
                    <h4 className="text-xs font-black uppercase tracking-wider text-white flex items-center gap-2">
                      <span>Multi-Desk Syndicate Cornering Detector</span>
                      <span className="text-[10px] font-mono font-normal text-slate-400">Pillar 4 Intelligence</span>
                    </h4>
                    <p className="text-[11px] text-slate-400">
                      Top 3 Net Dominance: <strong className="text-white font-mono">{syndicateInfo.top3NetSharePct}%</strong> • Top 5: <strong className="text-white font-mono">{syndicateInfo.top5NetSharePct}%</strong> • Dispersion Ratio: <strong className="text-white font-mono">{syndicateInfo.sellerDispersionRatio}x</strong>
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${
                    syndicateInfo.threatLevel === 'HIGH_CORNERING'
                      ? 'bg-emerald-950/80 text-emerald-300 border-emerald-600/60'
                      : syndicateInfo.threatLevel === 'OPERATOR_CHURN'
                      ? 'bg-rose-950/80 text-rose-300 border-rose-600/60'
                      : syndicateInfo.threatLevel === 'MODERATE_ACCUMULATION'
                      ? 'bg-cyan-950/80 text-cyan-300 border-cyan-600/60'
                      : 'bg-slate-800 text-slate-300 border-slate-700'
                  }`}>
                    {syndicateInfo.threatLevel === 'HIGH_CORNERING' && <Zap size={12} className="text-emerald-400" />}
                    {syndicateInfo.threatLevel === 'OPERATOR_CHURN' && <AlertTriangle size={12} className="text-rose-400" />}
                    {syndicateInfo.threatLevel === 'MODERATE_ACCUMULATION' && <Shield size={12} className="text-cyan-400" />}
                    <span>{syndicateInfo.syndicateType.replace(/_/g, ' ')} ({syndicateInfo.syndicateScore}/100)</span>
                  </span>
                </div>
              </div>

              {/* Dominant Desk Cluster Chips */}
              {syndicateInfo.dominantDesks.length > 0 && (
                <div className="pt-3">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5 block">
                    Detected Syndicate Desk Cluster:
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {syndicateInfo.dominantDesks.map((d, idx) => (
                      <div
                        key={idx}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border ${
                          d.role === 'PRIMARY_ACCUMULATOR'
                            ? 'bg-emerald-950/60 text-emerald-200 border-emerald-700/50'
                            : d.role === 'SYNDICATE_PARTNER'
                            ? 'bg-teal-950/50 text-teal-200 border-teal-700/40'
                            : 'bg-slate-900 text-slate-300 border-slate-800'
                        }`}
                      >
                        <span className="font-mono font-bold">#{d.brokerId}</span>
                        <span className="text-slate-400 max-w-[100px] truncate">{d.brokerName?.replace('Securities', '')?.trim()}</span>
                        <span className={`font-mono font-bold ${d.netQty >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {d.sharePct > 0 ? `+${d.sharePct}%` : '—'}
                        </span>
                        {d.role !== 'PARTICIPANT' && (
                          <span className="text-[9px] uppercase px-1 rounded bg-black/40 text-slate-300">
                            {d.role === 'PRIMARY_ACCUMULATOR' ? 'Lead' : 'Syndicate'}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Summary and Tactical Advice */}
              <div className="mt-3 pt-2.5 border-t border-slate-800/40 flex flex-col gap-1.5 text-xs">
                <div className="text-slate-300 leading-relaxed">
                  <strong className="text-white font-semibold">Diagnosis: </strong>
                  {syndicateInfo.summary}
                </div>
                <div className="text-slate-400 text-[11px] leading-relaxed">
                  <strong className="text-amber-400 font-semibold">Tactical Action: </strong>
                  {syndicateInfo.tacticalGuidance}
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Top Buying Brokers */}
            <div className="rounded-xl border border-slate-800/60 bg-slate-950/40 p-3.5 shadow-inner">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-400">🟢 Top 5 Buying Brokers (Accumulators — Gross Volume)</span>
                <span className="text-[11px] font-mono text-slate-400">{timeframe} Period</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs text-slate-200 min-w-[320px]">
                  <thead className="border-b border-slate-800/60 text-[11px] uppercase text-slate-400">
                    <tr>
                      <th className="py-2">Broker</th>
                      <th className="py-2 text-right font-mono tabular-nums">Buy Qty</th>
                      <th className="py-2 text-right font-mono tabular-nums text-emerald-400">Total Held (Till Today)</th>
                      <th className="py-2 text-right font-mono tabular-nums">Avg Rate</th>
                      <th className="py-2 text-right font-mono tabular-nums">Turnover</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/40">
                    {brokerData.buyers.map((b: any, i: number) => (
                      <tr key={i} className="hover:bg-slate-900/40 transition-colors">
                        <td className="py-2">
                          <span className="inline-flex items-center gap-1.5 font-semibold text-white">
                            <span className="rounded bg-emerald-950 border border-emerald-800/60 px-1.5 py-0.5 font-mono text-emerald-300 text-[11px]">#{b.brokerId}</span>
                            <span className="truncate max-w-[120px] text-slate-300 text-[11px]">{b.brokerName}</span>
                          </span>
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums font-bold text-white">{b.buyQty.toLocaleString()}</td>
                        <td className="py-2 text-right font-mono tabular-nums font-extrabold text-emerald-400">
                          +{Number(b.netQty > 0 ? b.netQty : (b.holdQty || 0)).toLocaleString()} kitta
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums text-slate-300">Rs. {b.avgRate}</td>
                        <td className="py-2 text-right font-mono tabular-nums font-bold text-emerald-400">Rs. {(b.buyAmount / 1e5).toFixed(1)}L</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Top Selling Brokers */}
            <div className="rounded-xl border border-slate-800/60 bg-slate-950/40 p-3.5 shadow-inner">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-rose-400">🔴 Top 5 Selling Brokers (Distributors — Gross Volume)</span>
                <span className="text-[11px] font-mono text-slate-400">{timeframe} Period</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs text-slate-200 min-w-[320px]">
                  <thead className="border-b border-slate-800/60 text-[11px] uppercase text-slate-400">
                    <tr>
                      <th className="py-2">Broker</th>
                      <th className="py-2 text-right font-mono tabular-nums">Sell Qty</th>
                      <th className="py-2 text-right font-mono tabular-nums">Avg Rate</th>
                      <th className="py-2 text-right font-mono tabular-nums">Turnover</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/40">
                    {brokerData.sellers.map((b: any, i: number) => (
                      <tr key={i} className="hover:bg-slate-900/40 transition-colors">
                        <td className="py-2">
                          <span className="inline-flex items-center gap-1.5 font-semibold text-white">
                            <span className="rounded bg-rose-950 border border-rose-800/60 px-1.5 py-0.5 font-mono text-rose-300 text-[11px]">#{b.brokerId}</span>
                            <span className="truncate max-w-[120px] text-slate-300 text-[11px]">{b.brokerName}</span>
                          </span>
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums font-bold text-white">{b.sellQty.toLocaleString()}</td>
                        <td className="py-2 text-right font-mono tabular-nums text-slate-300">Rs. {b.avgRate}</td>
                        <td className="py-2 text-right font-mono tabular-nums font-bold text-rose-400">Rs. {(b.sellAmount / 1e5).toFixed(1)}L</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <Insight>
            Institutional buying by Brokers 58 (Naasa Securities), 77 (Nabil Stock Dealer), 34, or 45 exceeding 25% concentration signals Wyckoff Phase C accumulation prior to markup.
          </Insight>
        </div>
      ) : selectedSymbol ? (
        <div className="rounded-xl border border-slate-800/80 bg-slate-900/40 p-8 text-center">
          <p className="text-sm font-semibold text-slate-300 mb-1">Authentic Floorsheet Records Pending for {selectedSymbol}</p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Institutional broker analysis requires verified trade executions from the NEPSE floorsheet. Data synchronizes automatically during live sessions and through the persistent broker vault.
          </p>
        </div>
      ) : (
        <div className="text-center text-sm text-slate-500 py-10">
          Search and select any NEPSE security above to view institutional broker flows.
        </div>
      )}
    </div>
  );
}

// ── Brokers Directory (Wired to /api/brokers/directory) ──
export function BrokersDirectoryService() {
  const [brokers, setBrokers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [location, setLocation] = useState('All');
  const [refreshing, setRefreshing] = useState(false);

  const loadData = async () => {
    setLoading(true);
    let fallbackBrokers = [
      { id: 58, name: 'Naasa Securities Co. Ltd.', location: 'Kathmandu', contact: '—', tmsUrl: 'https://tms58.nepalstock.com.np/' },
      { id: 77, name: 'Nabil Stock Dealer Ltd.', location: 'Kathmandu', contact: '01-5970014', tmsUrl: 'https://tms77.nepalstock.com.np/' },
      { id: 34, name: 'Vision Securities Pvt. Ltd.', location: 'Kathmandu', contact: '01-4233215', tmsUrl: 'https://tms34.nepalstock.com.np/' },
      { id: 45, name: 'Imperial Securities Co. Pvt. Ltd.', location: 'Kathmandu', contact: '01-4445811', tmsUrl: 'https://tms45.nepalstock.com.np/' },
      { id: 33, name: 'Dakshinkali Securities Pvt. Ltd.', location: 'Kathmandu', contact: '01-4228912', tmsUrl: 'https://tms33.nepalstock.com.np/' },
      { id: 17, name: 'ABC Securities Pvt. Ltd.', location: 'Kathmandu', contact: '01-4437299', tmsUrl: 'https://tms17.nepalstock.com.np/' },
      { id: 49, name: 'Online Securities Ltd.', location: 'Kathmandu', contact: '01-4240375', tmsUrl: 'https://tms49.nepalstock.com.np/' },
      { id: 28, name: 'Shree Krishna Securities Ltd.', location: 'Kathmandu', contact: '01-4227317', tmsUrl: 'https://tms28.nepalstock.com.np/' },
      { id: 14, name: 'Nepal Stock House Pvt. Ltd.', location: 'Kathmandu', contact: '01-4222013', tmsUrl: 'https://tms14.nepalstock.com.np/' },
      { id: 38, name: 'Dipshikha Dhitopatra Karobar Co.', location: 'Kathmandu', contact: '01-4223298', tmsUrl: 'https://tms38.nepalstock.com.np/' },
      { id: 60, name: 'Nagarik Stock Dealer Ltd.', location: 'Kathmandu', contact: '—', tmsUrl: 'https://tms60.nepalstock.com.np/' },
    ];
    try {
      const res = await Promise.race([
        fetchBrokersDirectory(),
        new Promise<any>((resolve) => setTimeout(() => resolve(fallbackBrokers), 4000))
      ]);
      let list = Array.isArray(res) ? res : (Array.isArray(res?.data) ? res.data : []);
      if (!list.length) {
        list = fallbackBrokers;
      }
      setBrokers(list);
    } catch (_) {
      setBrokers(fallbackBrokers);
    }
    setLoading(false);
  };

  useEffect(() => { loadData(); }, []);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadData();
    setRefreshing(false);
  };

  const locations = useMemo(() => {
    const set = new Set<string>();
    brokers.forEach((b) => { if (b.location) set.add(b.location); });
    return ['All', ...Array.from(set)];
  }, [brokers]);

  const filtered = useMemo(() => {
    return brokers.filter((b) => {
      const q = query.toLowerCase();
      const matchQuery = !query || String(b.id).includes(query)
        || (b.name && b.name.toLowerCase().includes(q))
        || (b.email && b.email.toLowerCase().includes(q));
      const matchLoc = location === 'All' || b.location === location;
      return matchQuery && matchLoc;
    });
  }, [brokers, query, location]);

  if (loading) return <Spinner text="Loading 60+ NEPSE Licensed Brokers…" />;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 bg-slate-900/60 p-3.5 rounded-2xl border border-slate-800">
        <div>
          <h3 className="text-base font-bold text-white tracking-wide">NEPSE Licensed Broker Directory</h3>
          <p className="text-xs text-slate-400">All 60+ authorized brokerage firms, TMS portals, branch addresses and phone numbers.</p>
        </div>
        <button
          onClick={handleRefresh}
          disabled={refreshing}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 border border-slate-700 transition"
        >
          <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <StatCard label="Registered Brokers" value={brokers.length} big color="#3b82f6" />
        <StatCard label="Filtered Count" value={filtered.length} big color="#10b981" />
        <StatCard label="Active TMS" value={`${brokers.filter((b) => b.tmsUrl).length}`} />
        <StatCard label="Locations" value={locations.length - 1} />
      </div>

      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by Broker #, Name or Email…"
            className="w-full rounded-xl border border-slate-800 bg-slate-900/90 py-2.5 pl-9 pr-8 text-xs text-white placeholder:text-slate-500 outline-none focus:border-blue-500"
          />
          {query && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setQuery('');
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setQuery('');
              }}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 flex h-6 w-6 items-center justify-center rounded-full bg-slate-800 text-xs font-bold text-slate-300 transition hover:bg-red-500/20 hover:text-red-400 z-10 cursor-pointer"
              aria-label="Clear filter"
              title="Clear filter"
            >
              ✕
            </button>
          )}
        </div>
        {locations.length > 2 && (
          <div className="flex flex-wrap gap-1.5">
            {locations.slice(0, 6).map((loc) => (
              <button
                key={loc}
                onClick={() => setLocation(loc)}
                className={`cursor-pointer rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  location === loc
                    ? 'bg-blue-600 text-white'
                    : 'border border-slate-800 bg-slate-900 text-slate-400 hover:text-white'
                }`}
              >
                {loc}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="max-h-[580px] overflow-y-auto overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/40 shadow-inner">
        <table className="w-full border-collapse text-left text-xs text-slate-200">
          <thead className="sticky top-0 z-10 border-b border-slate-800 bg-slate-900/95 backdrop-blur">
            <tr>
              <th className="px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">Broker #</th>
              <th className="px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">Broker Firm Name</th>
              <th className="px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">City / Location</th>
              <th className="px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">Direct Phone</th>
              <th className="px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">Email</th>
              <th className="px-3.5 py-2.5 text-right text-[11px] font-bold uppercase tracking-wider text-slate-400">Trade Portal (TMS)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/50">
            {filtered.map((b, i) => (
              <tr key={b.id || i} className={`transition-colors ${i % 2 === 0 ? 'bg-slate-950/40' : 'bg-slate-900/20'} hover:bg-slate-800/50`}>
                <td className="whitespace-nowrap px-3.5 py-2.5">
                  <span className="inline-flex items-center rounded-md bg-blue-950/80 border border-blue-800/60 px-2 py-0.5 font-mono text-xs font-black text-blue-400">
                    #{b.id}
                  </span>
                </td>
                <td className="whitespace-nowrap px-3.5 py-2.5 font-bold text-white">
                  {b.name}
                </td>
                <td className="whitespace-nowrap px-3.5 py-2.5 text-slate-300">
                  <span className="inline-flex items-center gap-1">
                    <MapPin size={12} className="text-slate-500" />
                    {b.location || 'Kathmandu'}
                  </span>
                </td>
                <td className="whitespace-nowrap px-3.5 py-2.5 font-mono text-slate-300">
                  {b.contact && b.contact !== '—' ? (
                    <a href={`tel:${b.contact}`} className="inline-flex items-center gap-1 text-blue-400 hover:underline">
                      <Phone size={11} /> {b.contact}
                    </a>
                  ) : '—'}
                </td>
                <td className="whitespace-nowrap px-3.5 py-2.5 font-mono text-slate-300">
                  {b.email ? (
                    <a href={`mailto:${b.email}`} className="inline-flex items-center gap-1 text-purple-400 hover:underline truncate max-w-[160px]">
                      {b.email}
                    </a>
                  ) : <span className="text-slate-600">—</span>}
                </td>
                <td className="whitespace-nowrap px-3.5 py-2.5 text-right">
                  {b.tmsUrl ? (
                    <a
                      href={b.tmsUrl.replace('nepse.com.np', 'nepalstock.com.np')}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-800/60 bg-emerald-950/40 px-2.5 py-1 text-xs font-bold text-emerald-400 hover:bg-emerald-900/60"
                    >
                      <span>TMS {b.id}</span>
                      <ExternalLink size={11} />
                    </a>
                  ) : (
                    <span className="text-slate-500 text-xs">Offline</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Insight>
        Broker #77 (Nabil Stock Dealer) and #60 (Nagarik Stock Dealer) are institutional market makers. Retail trade flow is heavily concentrated in Brokers 58 (Naasa Securities), 34, 45, 33, 17, and 49.
      </Insight>
    </div>
  );
}

// ── IPO Pipeline Service (Wired to /api/ipo/pipeline) ──
export function IPOPipelineService() {
  const [pipeline, setPipeline] = useState<any[]>(sebonPipelineData || []);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSector, setSelectedSector] = useState('All');
  const [refreshing, setRefreshing] = useState(false);

  const loadData = async () => {
    try {
      const res = await fetchIPOPipeline();
      let list = Array.isArray(res) ? res : (Array.isArray(res?.data) ? res.data : []);
      if (list.length > 0) {
        setPipeline(list);
      } else if (Array.isArray(sebonPipelineData) && sebonPipelineData.length > 0) {
        setPipeline(sebonPipelineData);
      }
    } catch (_) {
      if (Array.isArray(sebonPipelineData) && sebonPipelineData.length > 0) {
        setPipeline(sebonPipelineData);
      }
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadData();
    setRefreshing(false);
  };

  const sectors = useMemo(() => {
    const s = new Set<string>();
    pipeline.forEach((p) => { if (p.sector) s.add(p.sector); });
    return ['All', ...Array.from(s)];
  }, [pipeline]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return pipeline.filter((p) => {
      const matchSector = selectedSector === 'All' || p.sector === selectedSector;
      const matchQuery = !q ||
        (p.name && p.name.toLowerCase().includes(q)) ||
        (p.companyName && p.companyName.toLowerCase().includes(q)) ||
        (p.issueManager && p.issueManager.toLowerCase().includes(q));
      return matchSector && matchQuery;
    });
  }, [pipeline, selectedSector, searchQuery]);

  const totalUnits = useMemo(() => pipeline.reduce((sum, p) => sum + (Number(p.units) || 0), 0), [pipeline]);
  const totalAmount = useMemo(() => pipeline.reduce((sum, p) => sum + (Number(p.amount) || 0), 0), [pipeline]);

  if (loading) return <Spinner text="Fetching SEBON Official IPO Pipeline…" />;

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-900/60 p-3.5 rounded-2xl border border-slate-800">
        <div>
          <h3 className="text-base font-bold text-white tracking-wide">SEBON Official IPO Pipeline Queue</h3>
          <p className="text-xs text-slate-400">Authentic 98-company pipeline from the official SEBON regulation gazette.</p>
        </div>
        <button
          onClick={handleRefresh}
          disabled={refreshing}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 border border-slate-700 transition self-start sm:self-auto"
        >
          <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <StatCard label="Pipeline Queue" value={`${pipeline.length} Issues`} big color="#f43f5e" />
        <StatCard label="Total Shares" value={`${(totalUnits / 1e7).toFixed(1)} Cr`} big color="#3b82f6" />
        <StatCard label="Pipeline Capital" value={`Rs. ${(totalAmount / 1e9).toFixed(2)} Arba`} big color="#10b981" />
        <StatCard label="Sectors" value={sectors.length - 1} />
      </div>

      <div className="relative">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search 98 IPOs by company name or issue manager (e.g. Annapurna, Reliance, Muktinath, Sanima)…"
          className="w-full rounded-xl border border-slate-800 bg-slate-900/90 py-2.5 pl-9 pr-8 text-xs text-white placeholder:text-slate-500 outline-none focus:border-rose-500"
        />
        {searchQuery && (
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setSearchQuery('');
            }}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setSearchQuery('');
            }}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 flex h-6 w-6 items-center justify-center rounded-full bg-slate-800 text-xs font-bold text-slate-300 transition hover:bg-rose-500/20 hover:text-rose-400 z-10 cursor-pointer"
            aria-label="Clear filter"
            title="Clear filter"
          >
            ✕
          </button>
        )}
      </div>

      {sectors.length > 2 && (
        <div className="flex flex-wrap gap-1.5 pb-1">
          {sectors.map((sec) => (
            <button
              key={sec}
              onClick={() => setSelectedSector(sec)}
              className={`cursor-pointer rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                selectedSector === sec
                  ? 'bg-rose-600 text-white'
                  : 'border border-slate-800 bg-slate-900 text-slate-400 hover:text-white'
              }`}
            >
              {sec}
            </button>
          ))}
        </div>
      )}

      <DataTable
        data={filtered}
        cols={[
          {
            key: 'name',
            label: 'Company Name',
            bold: true,
            format: (v, row) => (
              <div className="flex flex-col">
                <span className="font-bold text-white tracking-wide">{v || row?.companyName}</span>
                <span className="text-[10px] text-slate-400">{row?.sector || 'General'}</span>
              </div>
            ),
          },
          { key: 'sector', label: 'Sector' },
          { key: 'units', label: 'Units', align: 'right', format: (v) => Number(v || 0).toLocaleString() },
          {
            key: 'amount',
            label: 'Issue Amount',
            align: 'right',
            format: (v) => {
              const num = Number(v || 0);
              if (num >= 1e9) return `Rs. ${(num / 1e9).toFixed(2)} Arba`;
              return `Rs. ${(num / 1e7).toFixed(2)} Cr`;
            },
            colorFn: () => '#10b981',
          },
          { key: 'issueManager', label: 'Issue Manager', format: (v) => v || '—' },
          {
            key: 'status',
            label: 'Status',
            align: 'right',
            format: (v) => {
              const isApproved = String(v || '').toLowerCase().includes('approved');
              return (
                <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-bold ${
                  isApproved
                    ? 'border border-emerald-800/60 bg-emerald-950/60 text-emerald-300'
                    : 'border border-amber-800/60 bg-amber-950/60 text-amber-300'
                }`}>
                  {v || 'In Pipeline'}
                </span>
              );
            },
          },
        ]}
      />

      <Insight>
        Issues in 'Approved' status typically open for public ASBA subscription within 15–30 days. Have your MeroShare CRN verified and liquid balance in your ASBA bank account.
      </Insight>
    </div>
  );
}

// ── Mutual Funds Service (Wired to /api/mutual-funds with real SQLite stocks fallback) ──
export function MutualFundsService({ stocks = [] }: { stocks?: any[] } = {}) {
  const [funds, setFunds] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [timeframe, setTimeframe] = useState('1M');
  const [refreshing, setRefreshing] = useState(false);

  const buildFallbackFromStocks = () => {
    if (!Array.isArray(stocks) || stocks.length === 0) return [];
    return stocks
      .filter((s) => String(s?.sector || '').toLowerCase().includes('mutual fund') && Number(s?.ltp || 0) > 0)
      .map((s) => {
        const ltp = Number(s.ltp);
        const nav = Number(s.nav || s.bookValue || s.bvps || 0) || null;
        const premium = nav && nav > 0 ? Number((((ltp - nav) / nav) * 100).toFixed(2)) : null;
        const premiumLabel = premium === null
          ? 'NAV Pending'
          : (premium > 0 ? `+${premium}% Premium` : premium < 0 ? `${premium}% Discount` : 'At NAV');
        return {
          symbol: s.symbol,
          name: s.name || s.companyName || s.symbol,
          nav,
          ltp,
          pChange: Number.isFinite(Number(s.pChange)) ? Number(s.pChange) : null,
          premium,
          premiumLabel,
          source: 'nepse-market-snapshot',
        };
      })
      .sort((a, b) => a.symbol.localeCompare(b.symbol));
  };

  const loadData = async () => {
    const initialFb = buildFallbackFromStocks();
    if (initialFb.length > 0 && funds.length === 0) {
      setFunds(initialFb);
      setLoading(false);
    } else {
      setLoading(true);
    }
    try {
      const mfPromise = fetchMutualFunds().then((res) => {
        const list = Array.isArray(res) ? res : (Array.isArray(res?.data) ? res.data : []);
        if (list.length > 0) {
          setFunds(list);
          return list;
        }
        return null;
      }).catch(() => null);

      const resList = await Promise.race([
        mfPromise,
        new Promise<any>((resolve) => setTimeout(() => resolve(null), 3500))
      ]);
      if (!resList && funds.length === 0) {
        setFunds(buildFallbackFromStocks());
      }
    } catch (_) {
      if (funds.length === 0) setFunds(buildFallbackFromStocks());
    }
    setLoading(false);
  };

  useEffect(() => { loadData(); }, []);

  useEffect(() => {
    if (!loading && funds.length === 0 && stocks.length > 0) {
      const fb = buildFallbackFromStocks();
      if (fb.length > 0) setFunds(fb);
    }
  }, [stocks, loading, funds.length]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadData();
    setRefreshing(false);
  };

  const discountFunds = useMemo(() => funds.filter((f) => (Number(f.premium) || 0) < 0), [funds]);
  const avgDiscount = useMemo(() => {
    if (!discountFunds.length) return '0';
    const sum = discountFunds.reduce((acc, f) => acc + Math.abs(Number(f.premium) || 0), 0);
    return (sum / discountFunds.length).toFixed(1);
  }, [discountFunds]);

  if (loading) return <Spinner text="Loading Real-Time Listed Mutual Funds…" />;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 bg-slate-900/60 p-3.5 rounded-2xl border border-slate-800">
        <div>
          <h3 className="text-base font-bold text-white tracking-wide">NEPSE Listed Mutual Funds & NAV Analytics</h3>
          <p className="text-xs text-slate-400">Live Net Asset Value (NAV), market price (LTP), and discount/premium analysis.</p>
        </div>
        <button
          onClick={handleRefresh}
          disabled={refreshing}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 border border-slate-700 transition"
        >
          <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <StatCard label="Listed Funds" value={funds.length} big color="#06b6d4" />
        <StatCard label="Trading at Discount" value={discountFunds.length} big color="#10b981" />
        <StatCard label="Avg NAV Discount" value={`${avgDiscount}%`} big color="#10b981" />
        <StatCard label="Category" value="Closed-End" />
      </div>

      <DataTable
        data={funds}
        cols={[
          {
            key: 'symbol',
            label: 'Symbol & Scheme Name',
            bold: true,
            format: (v, row) => (
              <div className="flex flex-col">
                <span className="font-bold font-mono text-white tracking-wide">{v}</span>
                <span className="text-[10px] text-slate-400 truncate max-w-[200px]">{row?.name}</span>
              </div>
            ),
          },
          {
            key: 'nav',
            label: 'Reported NAV',
            align: 'right',
            format: (v) => (v != null && Number(v) > 0 ? `Rs. ${Number(v).toFixed(2)}` : '—'),
          },
          {
            key: 'ltp',
            label: 'Market LTP',
            align: 'right',
            bold: true,
            format: (v) => (v != null && Number(v) > 0 ? `Rs. ${Number(v).toFixed(2)}` : '—'),
          },
          {
            key: 'premium',
            label: 'NAV Discount / Premium',
            align: 'right',
            format: (v, row) => {
              const isDiscount = (Number(v) || 0) < 0;
              return (
                <span className={`inline-flex items-center rounded-md px-2 py-0.5 font-mono text-xs font-bold ${
                  isDiscount
                    ? 'border border-emerald-800/60 bg-emerald-950/60 text-emerald-300'
                    : 'border border-red-800/60 bg-red-950/60 text-red-300'
                }`}>
                  {row?.premiumLabel || `${Number(v).toFixed(1)}%`}
                </span>
              );
            },
          },
          {
            key: 'maturity',
            label: 'Tenure / Unlock',
            align: 'center',
            format: (_, row) => {
              const name = String(row?.name || row?.symbol || '').toLowerCase();
              if (name.includes('growth') || name.includes('super 30') || name.includes('select 30')) return '10Y Scheme';
              if (name.includes('large cap') || name.includes('first') || name.includes('samunnat') || name.includes('balanced')) return '7Y Scheme';
              return 'Closed-End';
            }
          },
          {
            key: 'pChange',
            label: '1D Chg',
            align: 'right',
            format: (v) => {
              const chg = Number(v) || 0;
              return `${chg > 0 ? '+' : ''}${chg.toFixed(2)}%`;
            },
            colorFn: (v) => ((Number(v) || 0) >= 0 ? '#10b981' : '#f43f5e'),
          },
        ]}
      />

      <Insight>
        Buying mutual funds at a 7–12% discount to NAV provides built-in margin of safety. When the fund matures, unit holders receive the full liquidation NAV value.
      </Insight>
    </div>
  );
}

// ── Compare stocks ──
export function CompareStocks() {
  const [symbols, setSymbols] = useState<string[]>([]);
  const [a, setA] = useState('NABIL');
  const [b, setB] = useState('GBIME');
  const [stocks, setStocks] = useState<EnrichedStock[]>([]);
  const [timeframe, setTimeframe] = useState('1D');
  const [refreshing, setRefreshing] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);

  const loadData = async () => {
    try {
      const { stocks } = await loadNepseData();
      setStocks(stocks);
      setSymbols(stocks.map((s) => s.symbol).sort());
    } catch (_) {}
  };

  useEffect(() => {
    loadData();
  }, []);

  // Fetch and cache authentic historical candles for both stocks whenever chosen
  useEffect(() => {
    let active = true;
    const fetchHistories = async () => {
      const promises = [];
      if (a && !getCachedRealPriceHistory(a)) promises.push(fetchPriceHistory(a, 365));
      if (b && !getCachedRealPriceHistory(b)) promises.push(fetchPriceHistory(b, 365));
      if (promises.length > 0) {
        await Promise.allSettled(promises);
        if (active) setHistoryVersion(v => v + 1);
      }
    };
    fetchHistories();
    return () => { active = false; };
  }, [a, b]);

  const handleRefresh = async () => {
    setRefreshing(true);
    if (a) await fetchPriceHistory(a, 365);
    if (b) await fetchPriceHistory(b, 365);
    await loadData();
    setHistoryVersion(v => v + 1);
    setRefreshing(false);
  };

  const sa = stocks.find((s) => s.symbol === a);
  const sb = stocks.find((s) => s.symbol === b);

  const tfa = sa ? (computeStockTimeframeMetrics(sa)[timeframe] || computeStockTimeframeMetrics(sa)['1D']) : null;
  const tfb = sb ? (computeStockTimeframeMetrics(sb)[timeframe] || computeStockTimeframeMetrics(sb)['1D']) : null;
  const aPending = Boolean(timeframe !== '1D' && tfa?.isHistoryPending);
  const bPending = Boolean(timeframe !== '1D' && tfb?.isHistoryPending);

  const fmtPct = (v: any, pending: boolean) =>
    pending ? 'Syncing…' : v != null && Number.isFinite(Number(v)) ? `${Number(v) >= 0 ? '+' : ''}${Number(v).toFixed(2)}%` : '—';
  const fmtPrice = (v: any, pending = false) =>
    pending ? '—' : v != null && Number.isFinite(Number(v)) && Number(v) > 0 ? `Rs. ${Number(v).toFixed(1)}` : '—';

  const rows = sa && sb && tfa && tfb ? [
    { m: 'LTP (Current)', a: sa.ltp != null ? `Rs. ${sa.ltp}` : '—', b: sb.ltp != null ? `Rs. ${sb.ltp}` : '—' },
    {
      m: `${timeframe} Horizon Return`,
      a: fmtPct(tfa.pChange, aPending),
      b: fmtPct(tfb.pChange, bPending),
    },
    { m: `${timeframe} Period High`, a: fmtPrice(tfa.high, aPending), b: fmtPrice(tfb.high, bPending) },
    { m: `${timeframe} Period Low`, a: fmtPrice(tfa.low, aPending), b: fmtPrice(tfb.low, bPending) },
    {
      m: `${timeframe} Traded Volume`,
      a: aPending ? '—' : (Number(tfa.volume) >= 1e6 ? `${(Number(tfa.volume) / 1e6).toFixed(2)}M` : (tfa.volume != null ? Number(tfa.volume).toLocaleString() : '—')),
      b: bPending ? '—' : (Number(tfb.volume) >= 1e6 ? `${(Number(tfb.volume) / 1e6).toFixed(2)}M` : (tfb.volume != null ? Number(tfb.volume).toLocaleString() : '—')),
    },
    {
      m: `${timeframe} Turnover`,
      a: aPending ? '—' : (Number(tfa.turnover) >= 1e7 ? `Rs. ${(Number(tfa.turnover) / 1e7).toFixed(2)} Cr` : (tfa.turnover != null ? `Rs. ${Number(tfa.turnover).toLocaleString()}` : '—')),
      b: bPending ? '—' : (Number(tfb.turnover) >= 1e7 ? `Rs. ${(Number(tfb.turnover) / 1e7).toFixed(2)} Cr` : (tfb.turnover != null ? `Rs. ${Number(tfb.turnover).toLocaleString()}` : '—')),
    },
    { m: 'P/E Ratio', a: sa.pe || '—', b: sb.pe || '—' },
    { m: 'EPS', a: sa.eps != null ? `Rs. ${sa.eps}` : '—', b: sb.eps != null ? `Rs. ${sb.eps}` : '—' },
    { m: 'Book Value (BVPS)', a: (sa.bvps ?? sa.bookValue) != null ? `Rs. ${sa.bvps ?? sa.bookValue}` : '—', b: (sb.bvps ?? sb.bookValue) != null ? `Rs. ${sb.bvps ?? sb.bookValue}` : '—' },
    {
      m: 'RSI (14)',
      a: timeframe === '1D' ? (sa.rsi ?? tfa.rsi ?? '—') : (aPending ? '—' : (tfa.rsi ?? sa.rsi ?? '—')),
      b: timeframe === '1D' ? (sb.rsi ?? tfb.rsi ?? '—') : (bPending ? '—' : (tfb.rsi ?? sb.rsi ?? '—'))
    },
    {
      m: 'Technical Score',
      a: (() => { const v = timeframe === '1D' ? (sa.technicalScore ?? tfa.technicalScore) : (aPending ? null : (tfa.technicalScore ?? sa.technicalScore)); return v != null ? `${v}/100` : '—'; })(),
      b: (() => { const v = timeframe === '1D' ? (sb.technicalScore ?? tfb.technicalScore) : (bPending ? null : (tfb.technicalScore ?? sb.technicalScore)); return v != null ? `${v}/100` : '—'; })()
    },
    {
      m: 'DPI (Decision Index)',
      a: sa.dpi != null && Number.isFinite(Number(sa.dpi)) ? `${sa.dpi}/100` : '—',
      b: sb.dpi != null && Number.isFinite(Number(sb.dpi)) ? `${sb.dpi}/100` : '—'
    },
    {
      m: 'Market Capitalization',
      a: Number(sa.marketCap) > 0 ? `Rs. ${(Number(sa.marketCap) / 1e9).toFixed(2)}B` : '—',
      b: Number(sb.marketCap) > 0 ? `Rs. ${(Number(sb.marketCap) / 1e9).toFixed(2)}B` : '—'
    },
    { m: 'Sector', a: sa.sector || '—', b: sb.sector || '—' },
    { m: 'Institutional Rating', a: sa.technicalRating || 'Neutral', b: sb.technicalRating || 'Neutral' },
  ] : [];
  return (
    <div className="space-y-4">
      <TimeframeFilterBar
        timeframe={timeframe}
        onSelectTimeframe={setTimeframe}
        title="NEPSE Peer Comparison Matrix"
        onRefresh={handleRefresh}
        isRefreshing={refreshing}
      />
      <InfoBanner>Side-by-side fundamental + technical comparison. Compare within the same sector for best relative value.</InfoBanner>
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-400">Stock A (Primary)</label>
          <StockSearchSelect value={a} onChange={setA} stocks={stocks} placeholder="Search Stock A…" />
        </div>
        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-400">Stock B (Peer / Competitor)</label>
          <StockSearchSelect value={b} onChange={setB} stocks={stocks} placeholder="Search Stock B…" />
        </div>
      </div>
      {rows.length > 0 ? (
        <DataTable data={rows} cols={[{ key: 'm', label: 'Metric', bold: true }, { key: 'a', label: a, align: 'right' }, { key: 'b', label: b, align: 'right' }]} />
      ) : (
        <div className="text-center text-sm text-slate-500 py-10">
          Select Stock A and Stock B above to view side-by-side performance and valuation comparison.
        </div>
      )}
    </div>
  );
}

// ── Static info ──
export function StaticInfoService({ title, content, tips }: { title: string; content: string; tips?: string[] }) {
  return (
    <div>
      <InfoBanner type="success">{title}</InfoBanner>
      <div className="whitespace-pre-line rounded-[10px] border border-slate-800 bg-slate-900/80 p-5 text-sm leading-7 text-slate-200">{content}</div>
      {tips && (
        <div className="mt-4 rounded-[10px] border-l-4 border-blue-500 bg-blue-950/40 p-3.5">
          <strong className="text-blue-200">💡 Pro Tips:</strong>
          <ul className="mb-0 ml-5 mt-2 text-[13px] leading-6 text-blue-300">{tips.map((t, i) => <li key={i}>{t}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

// ── Personal desk tools (localStorage, fully functional) ──
function useLocal<T>(key: string, init: T): [T, (v: T) => void] {
  const [val, setVal] = useState<T>(() => {
    try { const r = localStorage.getItem(key); return r ? JSON.parse(r) : init; } catch { return init; }
  });
  const set = (v: T) => { setVal(v); try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* ignore */ } };
  return [val, set];
}

export function PortfolioTool() {
  const [rows, setRows] = useLocal<any[]>('nepse_portfolio_v1', []);
  const [f, setF] = useState({ symbol: '', qty: '', rate: '' });
  const [stocks, setStocks] = useState<EnrichedStock[]>([]);
  useEffect(() => { loadNepseData().then(({ stocks }) => setStocks(stocks)); }, []);
  const ltpOf = (s: string) => stocks.find((x) => x.symbol === s)?.ltp || 0;
  const add = () => {
    const q = parseFloat(f.qty), r = parseFloat(f.rate);
    if (!f.symbol || isNaN(q) || q <= 0 || isNaN(r) || r <= 0) return;
    setRows([...rows, { id: Date.now(), symbol: f.symbol, qty: q, rate: r }]);
    setF({ ...f, qty: '', rate: '' });
  };
  const removeRow = (id: number) => {
    setRows(rows.filter((r) => r.id !== id));
  };
  const totalCost = rows.reduce((a, r) => a + r.qty * r.rate, 0);
  const totalVal = rows.reduce((a, r) => {
    const ltp = ltpOf(r.symbol);
    return a + (ltp > 0 ? r.qty * ltp : r.qty * r.rate);
  }, 0);
  const pnl = totalVal - totalCost;
  const pnlPctTotal = totalCost > 0 ? (pnl / totalCost) * 100 : 0;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 bg-slate-900/60 p-3.5 rounded-2xl border border-slate-800">
        <h3 className="text-base font-bold text-white tracking-wide">My Trading Desk — Real-Time Portfolio Tracker</h3>
      </div>
      <InfoBanner type="success">Your holdings are saved on this device. Live LTP is applied automatically for P&amp;L.</InfoBanner>
      <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-4 items-end">
        <div>
          <label className="mb-1 block text-[11px] font-semibold text-slate-400">Stock Symbol</label>
          <StockSearchSelect value={f.symbol} onChange={(sym) => setF({ ...f, symbol: sym })} placeholder="Select stock…" />
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-semibold text-slate-400">Quantity</label>
          <input type="number" placeholder="Qty" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 outline-none focus:border-blue-500" />
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-semibold text-slate-400">Avg Buy Rate (Rs.)</label>
          <input type="number" placeholder="Avg buy rate" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 outline-none focus:border-blue-500" />
        </div>
        <button onClick={add} className="cursor-pointer rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-bold text-white transition hover:bg-blue-700 h-[38px]">+ Add Position</button>
      </div>
      {rows.length === 0 ? <NoData message="No holdings yet — add your first position above." /> : (
        <>
          <div className="mb-4 grid grid-cols-3 gap-2">
            <StatCard label="Cost" value={`Rs. ${totalCost.toLocaleString()}`} />
            <StatCard label="Value" value={`Rs. ${Math.floor(totalVal).toLocaleString()}`} />
            <StatCard label="P&L" value={`${pnl >= 0 ? '+' : ''}Rs. ${Math.floor(pnl).toLocaleString()}`} subtitle={`${pnlPctTotal >= 0 ? '+' : ''}${pnlPctTotal.toFixed(2)}% net yield`} color={pnl >= 0 ? '#10b981' : '#dc2626'} big />
          </div>
          <DataTable data={rows.map((r) => {
            const ltp = ltpOf(r.symbol);
            const hasLtp = ltp > 0;
            const pnlR = hasLtp ? (ltp - r.rate) * r.qty : 0;
            const pnlPct = hasLtp && r.rate > 0 ? ((ltp - r.rate) / r.rate) * 100 : 0;
            return {
              ...r,
              ltp: hasLtp ? `Rs. ${ltp}` : '—',
              value: hasLtp ? `Rs. ${Math.floor(ltp * r.qty).toLocaleString()}` : '—',
              pnl: hasLtp ? `${pnlR >= 0 ? '+' : ''}Rs. ${Math.floor(pnlR).toLocaleString()} (${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(1)}%)` : 'Pending live price',
              pnlN: pnlR,
              rowId: r.id
            };
          })} cols={[
            { key: 'symbol', label: 'Symbol', bold: true },
            { key: 'qty', label: 'Qty', align: 'right' },
            { key: 'rate', label: 'Avg Rate', align: 'right' },
            { key: 'ltp', label: 'LTP', align: 'right' },
            { key: 'value', label: 'Value', align: 'right' },
            { key: 'pnl', label: 'P&L (Rs. / %)', align: 'right', colorFn: (_v, row) => (row.pnlN >= 0 ? '#10b981' : '#dc2626') },
            {
              key: 'rowId',
              label: '',
              align: 'right',
              format: (v) => (
                <button
                  onClick={() => removeRow(Number(v))}
                  className="cursor-pointer rounded-md border border-red-800/60 bg-red-950/60 p-1 text-xs font-bold text-rose-400 hover:bg-red-900/60"
                  title="Remove position"
                >
                  <Trash2 size={12} />
                </button>
              ),
            },
          ]} />
          <button onClick={() => setRows([])} className="mt-3 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-red-850/60 bg-red-950/40 px-3 py-2 text-xs font-bold text-rose-400 transition hover:bg-red-900/40"><Trash2 size={13} /> Clear portfolio</button>
        </>
      )}
    </div>
  );
}

export function WatchlistTool() {
  const [list, setList] = useState<string[]>(() => getWatchlist());
  const [stocks, setStocks] = useState<EnrichedStock[]>([]);
  const [pick, setPick] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const syncWatchlist = () => setList(getWatchlist());
    window.addEventListener('nepse_watchlist_updated', syncWatchlist);
    window.addEventListener('watchlist_updated', syncWatchlist);
    return () => {
      window.removeEventListener('nepse_watchlist_updated', syncWatchlist);
      window.removeEventListener('watchlist_updated', syncWatchlist);
    };
  }, []);

  useEffect(() => {
    loadNepseData().then(({ stocks }) => {
      setStocks(stocks);
      setLoading(false);
    }).catch(() => setLoading(false));
  }, []);

  const handleAdd = () => {
    if (!pick) return;
    const updated = addToWatchlist(pick);
    setList(updated);
    setPick('');
  };

  const handleRemove = (sym: string) => {
    const updated = removeFromWatchlist(sym);
    setList(updated);
  };

  const watchedSet = new Set((list || []).map((s) => String(s).toUpperCase()));
  const watchedStocks = stocks.filter((s) => watchedSet.has(String(s.symbol || '').toUpperCase()));

  const gainersCount = watchedStocks.filter((s) => (s.pChange || 0) > 0).length;
  const losersCount = watchedStocks.filter((s) => (s.pChange || 0) < 0).length;
  const avgChange = watchedStocks.length > 0
    ? watchedStocks.reduce((sum, s) => sum + (s.pChange || 0), 0) / watchedStocks.length
    : 0;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 bg-slate-900/60 p-3.5 rounded-2xl border border-slate-800">
        <div>
          <h3 className="text-base font-bold text-white tracking-wide">Live Watchlist &amp; Target Monitor</h3>
          <p className="text-xs text-slate-400">Track pinned securities with live tick data, unified across your entire app.</p>
        </div>
        <div className="text-xs font-semibold px-2.5 py-1 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/30">
          ⭐ {list.length} Watched
        </div>
      </div>

      <InfoBanner>
        Any stock you star (⭐) in the Dashboard, Screener, or Stock Details appears here instantly.
      </InfoBanner>

      {list.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          <StatCard label="Total Watched" value={`${list.length} Stocks`} />
          <StatCard label="Gainers / Losers" value={`${gainersCount} ↑ / ${losersCount} ↓`} color={gainersCount >= losersCount ? '#16a34a' : '#dc2626'} />
          <StatCard label="Average Return" value={`${avgChange >= 0 ? '+' : ''}${avgChange.toFixed(2)}%`} color={avgChange >= 0 ? '#16a34a' : '#dc2626'} big />
        </div>
      )}

      <div className="mb-4">
        <label className="mb-1 block text-[11px] font-semibold text-slate-400">Add Security to Watchlist</label>
        <div className="flex flex-row items-center gap-2 w-full">
          <div className="flex-1 min-w-0">
            <StockSearchSelect value={pick} onChange={setPick} placeholder="Search stock symbol or name…" />
          </div>
          <button
            onClick={handleAdd}
            disabled={!pick}
            className="cursor-pointer rounded-xl bg-blue-600 px-5 py-2.5 text-xs font-bold text-white transition hover:bg-blue-700 shrink-0 h-[38px] whitespace-nowrap disabled:opacity-50"
          >
            + Star Watch
          </button>
        </div>
      </div>

      {loading ? (
        <TableSkeleton rows={4} cols={5} />
      ) : watchedStocks.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/40 p-8 text-center">
          <div className="text-3xl mb-2">⭐</div>
          <h4 className="text-sm font-bold text-white">Your Watchlist is empty</h4>
          <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
            Search a stock above or tap the star icon next to any symbol on the Dashboard to start tracking it.
          </p>
        </div>
      ) : (
        <>
          <DataTable
            data={watchedStocks.map((s) => {
              const tel = evaluateWatchlistTelemetryRow(s);
              return { ...s, _tel: tel, remove: s.symbol };
            })}
            cols={[
              ...DEFAULT_COLS,
              {
                key: '_tel',
                label: 'Technical Edge',
                align: 'center',
                format: (t) => {
                  if (!t) return '—';
                  const cls =
                    t.edgeTone === 'bullish'
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                      : t.edgeTone === 'bearish'
                      ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
                      : t.edgeTone === 'info'
                      ? 'bg-sky-500/15 text-sky-300 border-sky-500/35'
                      : 'bg-slate-800 text-slate-300 border-slate-700';
                  return <span className={`inline-block rounded-full border px-2 py-0.5 text-[10.5px] font-bold ${cls}`}>{t.edgeLabel}</span>;
                },
              },
              {
                key: '_tel',
                label: 'Broker Dominance',
                align: 'center',
                format: (t) => {
                  if (!t) return '—';
                  const cls =
                    t.domTone === 'bullish'
                      ? 'text-emerald-400'
                      : t.domTone === 'bearish'
                      ? 'text-rose-400'
                      : 'text-slate-400';
                  return (
                    <span className={`text-[11px] font-bold ${cls}`}>
                      {t.domLabel}{t.domSpread != null ? ` (${t.domSpread >= 0 ? '+' : ''}${t.domSpread}%)` : ''}
                    </span>
                  );
                },
              },
              {
                key: '_tel',
                label: 'Support Dist',
                align: 'right',
                format: (t) =>
                  t?.supportDistPct != null ? (
                    <span className={`font-mono text-[11px] font-bold ${t.supportDistPct <= 3.5 ? 'text-emerald-400' : 'text-slate-300'}`}>
                      +{t.supportDistPct}%
                    </span>
                  ) : (
                    '—'
                  ),
              },
              {
                key: 'remove',
                label: '',
                align: 'right',
                format: (v) => (
                  <button
                    onClick={() => handleRemove(v)}
                    className="cursor-pointer rounded-md border border-red-800/60 bg-red-950/60 px-2 py-1 text-xs font-bold text-rose-400 hover:bg-red-900/60"
                    title="Remove from watchlist"
                  >
                    Remove
                  </button>
                ),
              },
            ]}
          />

          {/* ── Daily Health Report ─────────────────────────────────── */}
          <div className="rounded-2xl border border-slate-700 bg-slate-900/60 overflow-hidden">
            <div className="px-4 py-3 bg-slate-800/60 border-b border-slate-700 flex items-center gap-2">
              <Activity size={15} className="text-emerald-400" />
              <span className="text-sm font-bold text-white">Daily Health Report</span>
              <span className="text-xs text-slate-400 ml-1">6-signal scan for each watchlisted stock</span>
            </div>
            <div className="divide-y divide-slate-800/60">
              {watchedStocks.map((s) => {
                const ema20 = Number(s.ema20 || 0);
                const ema50 = Number(s.ema50 || 0);
                const ltp   = Number(s.ltp   || 0);
                const sig1 = (ema20 > 0 && ema50 > 0) ? (ltp > ema20 && ema20 > ema50) : null;
                const sig2 = (s.technicalScore != null) ? Number(s.technicalScore) >= 60 : null;
                const sig3 = (s.volumeZScore  != null) ? Number(s.volumeZScore)    >= 0  : null;
                const sig4 = (s.dpi           != null) ? Number(s.dpi)             >= 55 : null;
                const sig5 = Math.abs(Number(s.pChange) || 0) < 13;
                const sig6 = (Number(s.pChange) || 0) > -5;

                const sigs = [sig1, sig2, sig3, sig4, sig5, sig6];
                const known = sigs.filter(v => v !== null);
                const pass  = known.filter(Boolean).length;
                const pct   = known.length > 0 ? pass / known.length : 0;
                const hlth  = pct >= 0.75 ? 'Healthy' : pct >= 0.5 ? 'Warning' : 'Danger';
                const hCol  = hlth === 'Healthy'
                  ? 'text-emerald-400 bg-emerald-900/30 border-emerald-700/40'
                  : hlth === 'Warning'
                  ? 'text-amber-400 bg-amber-900/30 border-amber-700/40'
                  : 'text-red-400 bg-red-900/30 border-red-700/40';
                const hDot  = hlth === 'Healthy' ? '🟢' : hlth === 'Warning' ? '🟡' : '🔴';
                const LABELS = ['Trend↗', 'Tech≥60', 'Volume', 'DPI≥55', 'Circuit', 'Momentum'];

                return (
                  <div key={s.symbol} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
                    <div className="min-w-[90px]">
                      <div className="font-bold text-white text-sm">{s.symbol}</div>
                      <div className="text-[10px] text-slate-400 truncate max-w-[110px]">{(s as any).companyName || (s as any).name || s.symbol}</div>
                    </div>
                    <div className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold border ${hCol} shrink-0`}>
                      {hDot} {hlth} ({pass}/{known.length})
                    </div>
                    <div className="flex items-center gap-1 flex-wrap flex-1">
                      {sigs.map((v, i) => (
                        <span key={i} title={LABELS[i]}
                          className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold ${
                            v === null ? 'bg-slate-700 text-slate-500'
                              : v ? 'bg-emerald-900/40 text-emerald-400 border border-emerald-700/30'
                              : 'bg-red-900/30 text-red-400 border border-red-700/30'
                          }`}
                        >
                          {v === null ? '?' : v ? '✓' : '✗'} {LABELS[i]}
                        </span>
                      ))}
                    </div>
                    <div className="flex items-center gap-3 text-xs shrink-0">
                      <span className={`font-bold ${(Number(s.pChange) || 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        {(Number(s.pChange) || 0) >= 0 ? '+' : ''}{(Number(s.pChange) || 0).toFixed(2)}%
                      </span>
                      {s.dpi != null && <span className="text-slate-400">DPI: <span className="text-white font-semibold">{Math.round(Number(s.dpi))}</span></span>}
                    </div>
                    <button
                      onClick={() => window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'entry-exit-analyzer', symbol: s.symbol } }))}
                      className="flex items-center gap-1 text-[10px] px-2.5 py-1.5 rounded-lg bg-emerald-900/40 text-emerald-400 border border-emerald-700/40 hover:bg-emerald-800/40 transition font-semibold shrink-0"
                    >
                      <Target size={11} /> Analyze
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ── Level 2 NEPSE Market Depth Service (Top 5 Bids and Asks & Cumulative Broker Flow) ──
export function MarketDepthService({ initialSymbol = 'NABIL', stocks = [] }: { initialSymbol?: string; stocks?: any[] } = {}) {
  const [symbol, setSymbol] = useState(initialSymbol || 'NABIL');
  const [depthData, setDepthData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // Broker Accumulation State across horizons (up to 500 sessions / 2+ years)
  type HorizonType = '1D' | '5D' | '15D' | '1M' | '2M' | '3M' | '6M' | '1Y' | '2Y/All';
  const [brokerDays, setBrokerDays] = useState<number>(5);
  const [brokerAccumPeriod, setBrokerAccumPeriod] = useState<HorizonType>('5D');
  const [selectedBrokerDate, setSelectedBrokerDate] = useState<string>('');
  const [brokerAccumData, setBrokerAccumData] = useState<any>(null);
  const [brokerAccumLoading, setBrokerAccumLoading] = useState(false);

  const horizonDaysMap: Record<HorizonType, number> = {
    '1D': 1,
    '5D': 5,
    '15D': 15,
    '1M': 22,
    '2M': 44,
    '3M': 66,
    '6M': 132,
    '1Y': 250,
    '2Y/All': 500,
  };

  const loadDepth = async (sym: string, silent = false) => {
    if (!sym) return;
    if (!silent) setLoading(true);
    try {
      const depthPromise = fetchMarketDepth(sym).then((res) => {
        const data = res?.data || res;
        if (data && (Array.isArray(data.bids) || Array.isArray(data.asks))) {
          setDepthData(prev => (prev && !prev.isFallback && data.isFallback) ? prev : data);
        }
        return data;
      }).catch(() => null);

      await Promise.race([
        depthPromise,
        new Promise<any>((resolve) => setTimeout(() => resolve(null), 4000))
      ]);
    } catch (_) {}
    if (!silent) setLoading(false);
  };

  useEffect(() => {
    loadDepth(symbol, false);
    if (!symbol) return;
    const pollId = setInterval(() => {
      loadDepth(symbol, true);
    }, 5000);
    return () => clearInterval(pollId);
  }, [symbol]);

  const handleHorizonClick = async (hId: HorizonType) => {
    const newDays = horizonDaysMap[hId] || 5;
    setBrokerAccumPeriod(hId);
    setBrokerDays(newDays);
    setSelectedBrokerDate('');
    setBrokerAccumLoading(true);
    try {
      const res = await fetchBrokerAnalysis(symbol, newDays, { refresh: true });
      const data = res?.data || res;
      if (data && (data.brokers?.length > 0 || data.topBuyers?.length > 0 || data.dailyFlow?.length > 0)) {
        setBrokerAccumData(data);
      } else {
        const realData = await fetchRealBrokerAnalysis(symbol, newDays, { refresh: true });
        if (realData) setBrokerAccumData(realData);
      }
    } catch (_) {
      try {
        const realData = await fetchRealBrokerAnalysis(symbol, newDays, { refresh: true });
        if (realData) setBrokerAccumData(realData);
      } catch (_) {}
    } finally {
      setBrokerAccumLoading(false);
    }
  };

  const handleBrokerDateChange = async (dt: string) => {
    setSelectedBrokerDate(dt);
    setBrokerAccumLoading(true);
    const days = dt ? 1 : (horizonDaysMap[brokerAccumPeriod] || brokerDays || 5);
    if (dt) setBrokerDays(1);
    else setBrokerDays(horizonDaysMap[brokerAccumPeriod] || 5);
    try {
      const res = await fetchBrokerAnalysis(symbol, days, { date: dt, refresh: true });
      const data = res?.data || res;
      if (data && (data.brokers?.length > 0 || data.topBuyers?.length > 0 || data.dailyFlow?.length > 0)) {
        setBrokerAccumData(data);
      } else {
        const realData = await fetchRealBrokerAnalysis(symbol, days, { date: dt, refresh: true });
        if (realData) setBrokerAccumData(realData);
      }
    } catch (_) {
      try {
        const realData = await fetchRealBrokerAnalysis(symbol, days, { date: dt, refresh: true });
        if (realData) setBrokerAccumData(realData);
      } catch (_) {}
    } finally {
      setBrokerAccumLoading(false);
    }
  };

  useEffect(() => {
    if (!symbol) return;
    const days = selectedBrokerDate ? 1 : (horizonDaysMap[brokerAccumPeriod] || brokerDays || 5);
    setBrokerAccumLoading(true);
    const timeout = new Promise<any>((resolve) => setTimeout(() => resolve(null), 4000));
    Promise.race([
      fetchBrokerAnalysis(symbol, days, { date: selectedBrokerDate, refresh: true })
        .then((res: any) => {
          const data = res?.data || res;
          if (data && (data.brokers?.length > 0 || data.topBuyers?.length > 0 || data.dailyFlow?.length > 0)) {
            return data;
          }
          return fetchRealBrokerAnalysis(symbol, days, { date: selectedBrokerDate, refresh: true });
        })
        .catch(() => {
          return fetchRealBrokerAnalysis(symbol, days, { date: selectedBrokerDate, refresh: true }).catch(() => null);
        }),
      timeout
    ])
      .then((data) => {
        if (data) setBrokerAccumData(data);
      })
      .finally(() => setBrokerAccumLoading(false));
  }, [symbol, brokerAccumPeriod, selectedBrokerDate]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setBrokerAccumLoading(true);
    const days = horizonDaysMap[brokerAccumPeriod] || brokerDays || 5;
    await Promise.all([
      loadDepth(symbol),
      fetchBrokerAnalysis(symbol, days, { date: selectedBrokerDate, refresh: true })
        .then((res: any) => {
          const data = res?.data || res;
          if (data && (data.brokers?.length > 0 || data.topBuyers?.length > 0 || data.dailyFlow?.length > 0)) {
            setBrokerAccumData(data);
          } else {
            return fetchRealBrokerAnalysis(symbol, days, { date: selectedBrokerDate, refresh: true }).then(rData => {
              if (rData) setBrokerAccumData(rData);
            });
          }
        })
        .catch(() => {
          return fetchRealBrokerAnalysis(symbol, days, { date: selectedBrokerDate, refresh: true }).then(rData => {
            if (rData) setBrokerAccumData(rData);
          }).catch(() => {});
        })
    ]);
    setBrokerAccumLoading(false);
    setRefreshing(false);
  };

  // Normalization — fall back to settled stock LTP when off-hours depth lacks LTP; never fabricate synthetic 50% buy demand on empty order book
  const matchedStock = Array.isArray(stocks)
    ? stocks.find((s: any) => String(s?.symbol || '').toUpperCase() === String(symbol || '').toUpperCase())
    : null;
  const ltp = Number(depthData?.ltp || matchedStock?.ltp || matchedStock?.close || 0);
  const rawBids = Array.isArray(depthData?.bids) ? depthData.bids : [];
  const rawAsks = Array.isArray(depthData?.asks) ? depthData.asks : [];
  const hasOrders = rawBids.length > 0 || rawAsks.length > 0;

  const bids = rawBids.slice(0, 5).map((b: any) => ({
    orders: b.orderCount || b.Orders || b.orders || 1,
    qty: b.quantity || b.Quantity || b.qty || 0,
    price: b.price || b.Price || 0,
  }));

  const asks = rawAsks.slice(0, 5).map((a: any) => ({
    price: a.price || a.Price || 0,
    qty: a.quantity || a.Quantity || a.qty || 0,
    orders: a.orderCount || a.Orders || a.orders || 1,
  }));

  const totalBuyQty = bids.reduce((sum: number, b: any) => sum + b.qty, 0);
  const totalSellQty = asks.reduce((sum: number, a: any) => sum + a.qty, 0);
  const totalOrderQty = totalBuyQty + totalSellQty || 1;
  const buyPct = hasOrders ? Math.round((totalBuyQty / totalOrderQty) * 100) : 0;
  const sellPct = hasOrders ? (100 - buyPct) : 0;

  const topBid = bids[0]?.price || ltp;
  const topAsk = asks[0]?.price || ltp;
  const spread = hasOrders && topAsk > 0 && topBid > 0 ? Math.max(0, +(topAsk - topBid).toFixed(2)) : 0;
  const spreadPct = topBid > 0 && spread > 0 ? +((spread / topBid) * 100).toFixed(2) : 0;

  // Broker Accumulation vs Distribution parsing
  const netAccums: any[] = useMemo(() => {
    if (!brokerAccumData) return [];
    if (Array.isArray(brokerAccumData.topNetBuyers) && brokerAccumData.topNetBuyers.length > 0) {
      return brokerAccumData.topNetBuyers;
    }
    if (Array.isArray(brokerAccumData.topNetAccumulators) && brokerAccumData.topNetAccumulators.length > 0) {
      return brokerAccumData.topNetAccumulators;
    }
    if (Array.isArray(brokerAccumData.brokers) && brokerAccumData.brokers.length > 0) {
      return brokerAccumData.brokers
        .filter((b: any) => (b.netQty !== undefined ? b.netQty : (b.buyQty - b.sellQty)) > 0)
        .sort((a: any, b: any) => (b.netQty || (b.buyQty - b.sellQty)) - (a.netQty || (a.buyQty - a.sellQty)));
    }
    return brokerAccumData.topBuyers || [];
  }, [brokerAccumData]);

  const netDists: any[] = useMemo(() => {
    if (!brokerAccumData) return [];
    if (Array.isArray(brokerAccumData.topNetSellers) && brokerAccumData.topNetSellers.length > 0) {
      return brokerAccumData.topNetSellers;
    }
    if (Array.isArray(brokerAccumData.topNetDistributors) && brokerAccumData.topNetDistributors.length > 0) {
      return brokerAccumData.topNetDistributors;
    }
    if (Array.isArray(brokerAccumData.brokers) && brokerAccumData.brokers.length > 0) {
      return brokerAccumData.brokers
        .filter((b: any) => (b.netQty !== undefined ? b.netQty : (b.buyQty - b.sellQty)) < 0)
        .sort((a: any, b: any) => (a.netQty || (a.buyQty - a.sellQty)) - (b.netQty || (b.buyQty - b.sellQty)));
    }
    return brokerAccumData.topSellers || [];
  }, [brokerAccumData]);

  const totalBrokerBuyVol = Number(brokerAccumData?.totalBuyVolume || brokerAccumData?.totalVolume || 0);
  const totalBrokerSellVol = Number(brokerAccumData?.totalSellVolume || brokerAccumData?.totalVolume || 0);
  const brokerFlowTot = totalBrokerBuyVol + totalBrokerSellVol;
  const brokerFlowBuyPct = brokerFlowTot > 0 ? Math.round((totalBrokerBuyVol / brokerFlowTot) * 100) : 50;

  const maxAccumQty = netAccums.length > 0
    ? Math.max(...netAccums.map((b: any) => Math.abs(Number(b.netQty !== undefined ? b.netQty : (b.buyQty !== undefined ? (b.buyQty - (b.sellQty || 0)) : (b.volume || 0))))))
    : 1;
  const maxDistQty = netDists.length > 0
    ? Math.max(...netDists.map((s: any) => Math.abs(Number(s.netQty !== undefined ? s.netQty : (s.sellQty !== undefined ? (s.sellQty - (s.buyQty || 0)) : (s.volume || 0))))))
    : 1;

  const adSignal = brokerAccumData?.adSignal || (brokerFlowBuyPct >= 55 ? 'Accumulation' : brokerFlowBuyPct <= 45 ? 'Distribution' : 'Neutral');
  const bcr3Buy = Number(brokerAccumData?.bcr3BuyPct || 0);
  const bcr3Sell = Number(brokerAccumData?.bcr3SellPct || 0);

  // Divergence Detection
  const isFlowAccum = adSignal === 'Accumulation' || brokerFlowBuyPct >= 55;
  const isFlowDist = adSignal === 'Distribution' || brokerFlowBuyPct <= 45;

  // Whale VWAP computation (weighted avg rate of top accumulators)
  const whaleVwap = useMemo(() => {
    const topB = netAccums.slice(0, 5);
    const totAmt = topB.reduce((s: number, b: any) => s + (Number(b.avgBuyRate || (b.buyAmt && b.buyQty ? b.buyAmt / b.buyQty : 0)) * Number(b.netQty !== undefined ? b.netQty : b.buyQty || 0)), 0);
    const totQty = topB.reduce((s: number, b: any) => s + Number(b.netQty !== undefined ? b.netQty : b.buyQty || 0), 0);
    return totQty > 0 ? +(totAmt / totQty).toFixed(1) : null;
  }, [netAccums]);

  const diffFromWhale = (whaleVwap && ltp > 0) ? +(((ltp - whaleVwap) / whaleVwap) * 100).toFixed(1) : null;
  const nbarVal = (totalBrokerBuyVol > 0 && totalBrokerSellVol > 0) ? +(totalBrokerBuyVol / totalBrokerSellVol).toFixed(2) : (bcr3Sell > 0 ? +(bcr3Buy / bcr3Sell).toFixed(2) : 1.0);

  let divergenceAlert: { badge: string; desc: string; color: string; bg: string; border: string } | null = null;
  if (hasOrders && brokerFlowTot > 0) {
    if (buyPct >= 58 && (isFlowAccum || bcr3Buy > bcr3Sell)) {
      divergenceAlert = {
        badge: '🟢 Confirmed Institutional Demand',
        desc: `Both pending book demand (${buyPct}% Bids) and executed broker flow (${brokerFlowBuyPct}% Buy flow) indicate sustained institutional accumulation. Big desks are actively absorbing supply.`,
        color: '#10b981',
        bg: 'rgba(16, 185, 129, 0.08)',
        border: 'rgba(16, 185, 129, 0.3)'
      };
    } else if (buyPct >= 60 && (isFlowDist || bcr3Sell > bcr3Buy)) {
      divergenceAlert = {
        badge: '🚨 Spoof Bid / Trap Warning',
        desc: `Order book displays heavy retail pending buy demand (${buyPct}% Bids), yet executed broker flow reveals net distribution (${100 - brokerFlowBuyPct}% selling). Smart money may be offloading inventory into passive limit orders.`,
        color: '#f43f5e',
        bg: 'rgba(244, 63, 94, 0.08)',
        border: 'rgba(244, 63, 94, 0.3)'
      };
    } else if (buyPct <= 42 && (isFlowAccum || bcr3Buy > bcr3Sell)) {
      divergenceAlert = {
        badge: '🔵 Stealth Institutional Absorption',
        desc: `Order book shows heavy sell pressure (${sellPct}% Asks), but executed broker flow confirms aggressive net accumulation (${brokerFlowBuyPct}% buying). Large accumulators are quietly absorbing sell orders without raising bids.`,
        color: '#38bdf8',
        bg: 'rgba(56, 189, 248, 0.08)',
        border: 'rgba(56, 189, 248, 0.3)'
      };
    } else if (buyPct <= 42 && (isFlowDist || bcr3Sell > bcr3Buy)) {
      divergenceAlert = {
        badge: '🔴 Sustained Institutional Offloading',
        desc: `Both pending asks (${sellPct}% Sell supply) and executed broker flow (${100 - brokerFlowBuyPct}% Sell flow) reflect active institutional liquidation.`,
        color: '#ef4444',
        bg: 'rgba(239, 68, 68, 0.08)',
        border: 'rgba(239, 68, 68, 0.3)'
      };
    }
  }

  // ── Live Investment Timing & Smart Money Verdict ──
  const liveVerdict = useMemo(() => {
    if (!brokerAccumData && !hasOrders) {
      return {
        action: 'INITIALIZING TELEMETRY',
        badge: 'GATHERING FLOW',
        color: '#94a3b8',
        bg: 'rgba(148, 163, 184, 0.08)',
        border: 'rgba(148, 163, 184, 0.25)',
        reason: 'Awaiting market session depth queue or executed broker tape initialization.'
      };
    }

    const isNearWhale = diffFromWhale !== null && diffFromWhale >= -3 && diffFromWhale <= 4;
    const isExtended = diffFromWhale !== null && diffFromWhale > 10;
    const topBuyerBrokers = netAccums.slice(0, 3).map((b: any) => `#${b.broker || b.brokerId || b.id}`).join(', ');
    const topSellerBrokers = netDists.slice(0, 3).map((s: any) => `#${s.broker || s.brokerId || s.id}`).join(', ');

    // 1. Strong Accumulation & Institutional Backing
    if (isFlowAccum && (bcr3Buy > bcr3Sell || nbarVal >= 1.15) && !isExtended) {
      return {
        action: isNearWhale ? '🟢 OPTIMAL ENTRY (ACCUMULATING AT BASE)' : '🟢 ACCUMULATION IN PROGRESS',
        badge: 'FAVORABLE TO INVEST',
        color: '#10b981',
        bg: 'rgba(16, 185, 129, 0.12)',
        border: 'rgba(16, 185, 129, 0.35)',
        reason: `Institutional desks (${topBuyerBrokers || 'Smart Money'}) are actively accumulating (${brokerFlowBuyPct}% buy flow). ${isNearWhale ? `Current price is near institutional cost basis (Rs. ${whaleVwap}). Asymmetric risk/reward ratio.` : 'Consistent institutional buy pressure absorbing overhead supply.'}`
      };
    }

    // 2. High Risk / Distribution / Operator Dump
    if (isFlowDist || (bcr3Sell > bcr3Buy && nbarVal < 0.85) || (isExtended && isFlowDist)) {
      return {
        action: '🔴 HIGH RISK / DO NOT INVEST NOW',
        badge: 'DISTRIBUTION DETECTED',
        color: '#f43f5e',
        bg: 'rgba(244, 63, 94, 0.12)',
        border: 'rgba(244, 63, 94, 0.35)',
        reason: `Major desks (${topSellerBrokers || 'Operators'}) are net offloading inventory (${100 - brokerFlowBuyPct}% sell flow). ${isExtended ? `Stock is +${diffFromWhale}% above Whale cost basis (extended profit booking trap).` : 'High probability of further downside or shakeout.'}`
      };
    }

    // 3. Choppy / Neutral
    return {
      action: '🟡 WAIT & MONITOR (NEUTRAL FLOW)',
      badge: 'BALANCED FLOW',
      color: '#eab308',
      bg: 'rgba(234, 179, 8, 0.1)',
      border: 'rgba(234, 179, 8, 0.3)',
      reason: `Order book and broker flow are in equilibrium (${brokerFlowBuyPct}% buy vs ${100 - brokerFlowBuyPct}% sell). Wait for an institutional volume surge or clear breakout before initiating a new position.`
    };
  }, [brokerAccumData, hasOrders, isFlowAccum, isFlowDist, bcr3Buy, bcr3Sell, nbarVal, diffFromWhale, whaleVwap, brokerFlowBuyPct, netAccums, netDists]);

  const HORIZONS: Array<{ id: HorizonType; label: string }> = [
    { id: '1D', label: '1D' },
    { id: '5D', label: '5D' },
    { id: '15D', label: '15D' },
    { id: '1M', label: '1M' },
    { id: '2M', label: '2M' },
    { id: '3M', label: '3M' },
    { id: '6M', label: '6M' },
    { id: '1Y', label: '1Y' },
    { id: '2Y/All', label: '2Y/All' },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 bg-slate-900/60 p-3.5 rounded-2xl border border-slate-800">
        <div>
          <h3 className="text-base font-bold text-white tracking-wide">Level 2 NEPSE Market Depth & Broker Flow</h3>
          <p className="text-xs text-slate-400">Live order queue with multi-horizon cumulative broker accumulation vs distribution.</p>
        </div>
        <button
          onClick={handleRefresh}
          disabled={refreshing}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 border border-slate-700 transition"
        >
          <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      <div className="flex flex-col sm:flex-row gap-3 items-center">
        <div className="w-full sm:w-72">
          <StockSearchSelect value={symbol} onChange={setSymbol} placeholder="Select security for depth…" />
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-300 ml-auto font-mono flex-wrap">
          <span className="text-slate-400">Symbol: <strong className="text-white">{symbol}</strong></span>
          <span className="text-slate-500">•</span>
          <span className="text-slate-400">LTP: <strong className="text-emerald-400">Rs. {ltp}</strong></span>
          <span className="text-slate-500">•</span>
          <span className="text-slate-400">Spread: <strong className="text-amber-400">Rs. {spread} ({spreadPct}%)</strong></span>
          {depthData?.isOffMarket && (
            <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-400 text-[10px] font-bold border border-amber-500/30">
              🌙 Off-Market Snapshot
            </span>
          )}
        </div>
      </div>

      {depthData?.isOffMarket && (
        <div className="px-3.5 py-2.5 rounded-xl bg-amber-950/30 border border-amber-500/30 text-xs text-amber-200 flex items-center justify-between flex-wrap gap-2">
          <span>🌙 <strong>Market Closed</strong>: Displaying authentic Closing Session Order Book snapshot ({depthData?.sessionLabel || '3:00 PM NPT'}).</span>
          <span className="text-[11px] text-slate-400">Live NOTS queue streams Mon–Fri 11:00 AM – 3:00 PM</span>
        </div>
      )}

      {/* Demand vs Supply Ratio Bar */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5 space-y-2">
        <div className="flex justify-between text-xs font-semibold">
          <span className="text-emerald-400">Total Buy Demand: {totalBuyQty.toLocaleString()} units ({buyPct}%)</span>
          <span className="text-rose-400">Total Sell Supply: {totalSellQty.toLocaleString()} units ({sellPct}%)</span>
        </div>
        <div className="h-3 w-full overflow-hidden rounded-full bg-slate-800 flex">
          <div className="bg-emerald-500 transition-all duration-300" style={{ width: `${buyPct}%` }} />
          <div className="bg-rose-500 transition-all duration-300" style={{ width: `${sellPct}%` }} />
        </div>
      </div>

      {loading ? (
        <TableSkeleton rows={5} cols={6} />
      ) : !hasOrders ? (
        <InfoBanner type="info">
          Order book queue is currently empty for {symbol}. Real-time 5-depth market depth is actively populated by NEPSE NOTS during continuous trading hours (Mon–Fri 11:00 AM – 3:00 PM NPT).
        </InfoBanner>
      ) : (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between px-3.5 py-2 rounded-xl bg-sky-950/30 border border-sky-500/25 text-xs text-sky-400 font-bold">
            <span className="flex items-center gap-2">
              <span className="inline-block w-2 h-2 rounded-full bg-sky-400 animate-pulse" />
              Live Point-in-Time Order Queue (Unfilled Limit Orders)
            </span>
            <span className="text-[11px] text-slate-400 font-normal hidden sm:inline">Active pending limit orders in exchange match engine</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Bid (Buy) Side */}
            <div className="rounded-xl border border-emerald-900/40 bg-emerald-950/20 overflow-hidden">
              <div className="bg-emerald-900/40 px-3.5 py-2 text-xs font-bold text-emerald-300 uppercase tracking-wider flex justify-between">
                <span>Buy Orders (Bids)</span>
                <span>Total: {totalBuyQty.toLocaleString()}</span>
              </div>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-emerald-900/30 text-slate-400">
                    <th className="py-2 px-3 text-left font-medium">Orders</th>
                    <th className="py-2 px-3 text-right font-medium">Quantity</th>
                    <th className="py-2 px-3 text-right font-bold text-emerald-400">Bid Price (Rs.)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-emerald-900/20">
                  {bids.map((b: any, idx: number) => (
                    <tr key={idx} className="hover:bg-emerald-900/20 transition-colors">
                      <td className="py-2 px-3 text-slate-400">{b.orders}</td>
                      <td className="py-2 px-3 text-right font-mono font-bold text-white">{b.qty.toLocaleString()}</td>
                      <td className="py-2 px-3 text-right font-mono font-bold text-emerald-400">Rs. {Number(b.price).toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Ask (Sell) Side */}
            <div className="rounded-xl border border-rose-900/40 bg-rose-950/20 overflow-hidden">
              <div className="bg-rose-900/40 px-3.5 py-2 text-xs font-bold text-rose-300 uppercase tracking-wider flex justify-between">
                <span>Sell Orders (Asks)</span>
                <span>Total: {totalSellQty.toLocaleString()}</span>
              </div>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-rose-900/30 text-slate-400">
                    <th className="py-2 px-3 text-left font-bold text-rose-400">Ask Price (Rs.)</th>
                    <th className="py-2 px-3 text-right font-medium">Quantity</th>
                    <th className="py-2 px-3 text-right font-medium">Orders</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rose-900/20">
                  {asks.map((a: any, idx: number) => (
                    <tr key={idx} className="hover:bg-rose-900/20 transition-colors">
                      <td className="py-2 px-3 font-mono font-bold text-rose-400">Rs. {Number(a.price).toFixed(1)}</td>
                      <td className="py-2 px-3 text-right font-mono font-bold text-white">{a.qty.toLocaleString()}</td>
                      <td className="py-2 px-3 text-right text-slate-400">{a.orders}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ══ Cumulative Broker Accumulation vs Distribution ("Till Now") ══ */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3.5 shadow-lg">
        {/* Header & Horizon Selector */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 flex-wrap">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h4 className="text-sm font-black text-white tracking-wide">
                📊 Cumulative Broker Accumulation vs Distribution
              </h4>
              <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-md bg-purple-500/15 text-purple-400 border border-purple-500/30">
                Cumulative Executed Broker Inventory ({brokerDays}D Horizon)
              </span>
              {brokerAccumLoading && <span className="text-[11px] text-sky-400 animate-pulse font-bold">Fetching {brokerDays}D flow…</span>}
              {adSignal && (
                <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-md border ${
                  adSignal === 'Accumulation' ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30' :
                  adSignal === 'Distribution' ? 'bg-rose-500/15 text-rose-400 border-rose-500/30' :
                  'bg-slate-700/30 text-slate-300 border-slate-700'
                }`}>
                  {adSignal} Flow
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Authentic multi-day broker vault accumulation, distribution & cost basis across NEPSE
            </p>
            <div className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-sky-500/10 border border-sky-500/25 text-[11.5px] font-bold text-sky-400">
              <span>Sessions Analyzed: {brokerAccumData?.tradingDays || brokerDays || 1} Trading Days ({brokerAccumData?.fromDate || 'Latest'} → {brokerAccumData?.toDate || 'Latest'}) • Total Volume: {(brokerAccumData?.totalVolume || 0).toLocaleString()} Shares{selectedBrokerDate ? ` • Snapshot: ${selectedBrokerDate}` : ''}</span>
            </div>
          </div>

          {/* Horizons & Historical Session Selector */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800 overflow-x-auto scrollbar-none">
              {HORIZONS.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => handleHorizonClick(h.id)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition shrink-0 ${
                    brokerAccumPeriod === h.id && !selectedBrokerDate
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
                  }`}
                >
                  {h.label}
                </button>
              ))}
            </div>

            {Array.isArray(brokerAccumData?.availableDates) && brokerAccumData.availableDates.length > 0 && (
              <div className="flex items-center gap-1.5 shrink-0">
                <select
                  value={selectedBrokerDate}
                  onChange={(e) => handleBrokerDateChange(e.target.value)}
                  className="px-2 py-1 text-xs font-semibold rounded-lg bg-slate-950 text-slate-200 border border-slate-700 focus:outline-none focus:border-blue-500 cursor-pointer"
                >
                  <option value="">Latest Session ({brokerAccumData?.toDate ? `${brokerAccumData.toDate} · ` : ''}{brokerDays}D Cumulative)</option>
                  {selectedBrokerDate && !brokerAccumData.availableDates.includes(selectedBrokerDate) && (
                    <option value={selectedBrokerDate}>{selectedBrokerDate} (Selected)</option>
                  )}
                  {Array.from(new Set(brokerAccumData.availableDates)).filter((dt: any) => Boolean(dt) && (dt !== brokerAccumData?.toDate || selectedBrokerDate === dt)).sort((a: any, b: any) => String(b).localeCompare(String(a))).slice(0, 500).map((dt: string) => (
                    <option key={dt} value={dt}>{dt}</option>
                  ))}
                </select>
                {selectedBrokerDate && (
                  <button
                    onClick={() => handleBrokerDateChange('')}
                    className="px-2 py-1 text-xs text-amber-400 hover:text-white border border-amber-500/30 rounded bg-amber-500/10"
                    title="Reset to Latest"
                  >
                    Reset
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {brokerAccumLoading && (
          <div className="flex items-center justify-center p-3 rounded-xl bg-sky-950/20 border border-sky-500/20 text-xs text-sky-400 font-medium">
            <RefreshCw size={14} className="animate-spin mr-2 text-sky-400" />
            <span>Updating {brokerDays}D Cumulative Broker Accumulation for {symbol}…</span>
          </div>
        )}

        {/* Plain-English Guide Banner */}
        <div className="p-3 rounded-xl border border-sky-500/25 bg-sky-950/20 flex items-start gap-2.5 text-xs text-slate-300">
          <span className="text-base">💡</span>
          <div className="leading-relaxed">
            <strong className="text-sky-400">Pending Order Book vs Real Executed Shares:</strong> The 5-depth order book above displays pending, unfilled limit orders waiting in the queue. Below is authentic cumulative institutional flow across NEPSE: which brokers actually bought and kept shares in their vaults vs who dumped shares.
          </div>
        </div>

        {/* Reality Check Banner */}
        {divergenceAlert && (
          <div
            className="p-3 rounded-xl border flex flex-col gap-1 transition"
            style={{
              backgroundColor: divergenceAlert.bg,
              borderColor: divergenceAlert.border,
            }}
          >
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-xs font-black tracking-wide" style={{ color: divergenceAlert.color }}>
                {divergenceAlert.badge}
              </span>
              <span className="text-[11px] font-mono text-slate-300">
                Book: <strong className="text-emerald-400">{buyPct}% Bids</strong> vs Executed Flow: <strong style={{ color: brokerFlowBuyPct >= 50 ? '#34d399' : '#fb7185' }}>{brokerFlowBuyPct}% Buy</strong>
              </span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              {divergenceAlert.desc}
            </p>
          </div>
        )}

        {/* ⚡ Live Investment Decision & Timing Verdict Card */}
        {liveVerdict && (
          <div
            className="p-3.5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-md transition"
            style={{
              backgroundColor: liveVerdict.bg,
              borderColor: liveVerdict.border,
            }}
          >
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-md" style={{ color: liveVerdict.color, backgroundColor: 'rgba(0,0,0,0.3)' }}>
                  {liveVerdict.badge}
                </span>
                <span className="text-xs sm:text-sm font-black text-white">
                  {liveVerdict.action}
                </span>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed max-w-2xl">
                {liveVerdict.reason}
              </p>
            </div>
            {whaleVwap && (
              <div className="shrink-0 text-left sm:text-right border-t sm:border-t-0 sm:border-l border-slate-700/50 pt-2 sm:pt-0 sm:pl-4 font-mono">
                <div className="text-[10px] text-slate-400 uppercase font-bold tracking-wider">Institutional Cost Basis</div>
                <div className="text-sm font-black text-white">Rs. {whaleVwap}</div>
                <div className={`text-[11px] font-bold ${diffFromWhale != null && diffFromWhale <= 3 && diffFromWhale >= -3 ? 'text-emerald-400' : diffFromWhale != null && diffFromWhale > 8 ? 'text-amber-400' : 'text-slate-300'}`}>
                  {diffFromWhale != null ? (diffFromWhale >= 0 ? `+${diffFromWhale}% from cost` : `${diffFromWhale}% from cost`) : ''}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 4-Card Summary Strip */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {/* Card 1: Total Accumulated */}
          <div className="p-2.5 rounded-xl border border-emerald-900/40 bg-emerald-950/20">
            <div className="text-[10px] font-extrabold text-emerald-400 uppercase tracking-wider">
              Total Accumulated
            </div>
            <div className="text-sm font-black font-mono text-white mt-0.5">
              {totalBrokerBuyVol.toLocaleString()} sh
            </div>
            <div className="text-[10px] text-emerald-300 font-mono mt-0.5">
              BCR3 Buy: <strong>{bcr3Buy.toFixed(1)}%</strong>
            </div>
          </div>

          {/* Card 2: Total Distributed */}
          <div className="p-2.5 rounded-xl border border-rose-900/40 bg-rose-950/20">
            <div className="text-[10px] font-extrabold text-rose-400 uppercase tracking-wider">
              Total Distributed
            </div>
            <div className="text-sm font-black font-mono text-white mt-0.5">
              {totalBrokerSellVol.toLocaleString()} sh
            </div>
            <div className="text-[10px] text-rose-300 font-mono mt-0.5">
              SCR3 Sell: <strong>{bcr3Sell.toFixed(1)}%</strong>
            </div>
          </div>

          {/* Card 3: Whale Cost VWAP */}
          <div className="p-2.5 rounded-xl border border-cyan-900/40 bg-cyan-950/20">
            <div className="text-[10px] font-extrabold text-cyan-400 uppercase tracking-wider">
              Whale Cost (VWAP)
            </div>
            <div className="text-sm font-black font-mono text-white mt-0.5">
              {whaleVwap ? `Rs. ${whaleVwap}` : '—'}
            </div>
            <div className={`text-[10px] font-mono mt-0.5 ${diffFromWhale != null && diffFromWhale >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {diffFromWhale != null ? (diffFromWhale >= 0 ? `+${diffFromWhale}% above cost` : `${diffFromWhale}% below cost`) : 'Top 5 cost basis'}
            </div>
          </div>

          {/* Card 4: NBAR & Activity Ratio */}
          <div className="p-2.5 rounded-xl border border-amber-900/40 bg-amber-950/20">
            <div className="text-[10px] font-extrabold text-amber-400 uppercase tracking-wider">
              NBAR & Demand
            </div>
            <div className="text-sm font-black font-mono text-white mt-0.5">
              {nbarVal}x Ratio
            </div>
            <div className={`text-[10px] mt-0.5 ${nbarVal >= 1.15 ? 'text-emerald-400' : nbarVal <= 0.85 ? 'text-rose-400' : 'text-slate-400'}`}>
              {nbarVal >= 1.15 ? 'Institutional Edge' : nbarVal <= 0.85 ? 'Selling Pressure' : 'Balanced Flow'}
            </div>
          </div>
        </div>

        {/* Cumulative Volume Bar */}
        {(totalBrokerBuyVol > 0 || totalBrokerSellVol > 0) && (
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs font-semibold">
              <span className="text-emerald-400 font-mono">
                Total Buy: {totalBrokerBuyVol.toLocaleString()} sh ({brokerFlowBuyPct}%)
              </span>
              <span className="text-rose-400 font-mono">
                Total Sell: {totalBrokerSellVol.toLocaleString()} sh ({100 - brokerFlowBuyPct}%)
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800 flex">
              <div className="bg-emerald-500 transition-all duration-300" style={{ width: `${brokerFlowBuyPct}%` }} />
              <div className="bg-rose-500 transition-all duration-300" style={{ width: `${100 - brokerFlowBuyPct}%` }} />
            </div>
          </div>
        )}

        {/* Net Buyers vs Net Sellers Grid */}
        {netAccums.length === 0 && netDists.length === 0 && !brokerAccumLoading ? (
          <div className="text-center py-6 text-xs text-slate-500">
            No cumulative broker transactions recorded for {symbol} across {brokerAccumPeriod}.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {/* Top Net Buyers (Accumulators) */}
            <div className="p-3 rounded-xl border border-emerald-900/40 bg-emerald-950/15 space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-emerald-400 border-b border-emerald-900/30 pb-1.5">
                <span>🟢 TOP CUMULATIVE ACCUMULATORS</span>
                <span className="text-[11px] text-emerald-300/80 font-mono">VAULT HELD</span>
              </div>
              {netAccums.slice(0, 5).length === 0 ? (
                <div className="text-center py-4 text-xs text-slate-500">No net accumulator records</div>
              ) : (
                netAccums.slice(0, 5).map((b: any, idx: number) => {
                  const id = b.broker || b.brokerId || b.id || (idx + 1);
                  const brokerName = b.brokerName || b.name || getBrokerName(id);
                  const buyQty = Number(b.buyQty || b.volume || 0);
                  const sellQty = Number(b.sellQty || 0);
                  const qty = Math.abs(Number(b.netQty !== undefined ? b.netQty : (buyQty - sellQty)));
                  const amt = Math.abs(Number(b.netAmt !== undefined ? b.netAmt : (b.buyAmt !== undefined ? (b.buyAmt - (b.sellAmt || 0)) : (b.amount || (qty * ltp)))));
                  const avgRate = Number(b.avgBuyRate || (b.buyAmt && b.buyQty ? (b.buyAmt / b.buyQty) : ltp));
                  const barW = maxAccumQty > 0 ? Math.min(100, Math.round((qty / maxAccumQty) * 100)) : 0;
                  const retentionPct = buyQty > 0 ? Math.max(0, Math.min(100, Math.round((qty / buyQty) * 100))) : 100;

                  return (
                    <div key={idx} className="space-y-1 pb-1.5 border-b border-slate-800/50 last:border-b-0">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-white truncate max-w-[65%]" title={`#${id} ${brokerName}`}>
                          <strong className="text-emerald-400 mr-1.5">#{id}</strong> {brokerName}
                        </span>
                        <span className="font-mono font-bold text-emerald-400">
                          +{qty.toLocaleString()} sh
                        </span>
                      </div>
                      <div className="h-1.5 w-full bg-slate-800/60 rounded-full overflow-hidden">
                        <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${barW}%` }} />
                      </div>
                      <div className="flex justify-between text-[10px] text-slate-400 font-mono">
                        <span>Gross: {buyQty > 0 ? `${buyQty.toLocaleString()} B` : `Rs. ${(amt / 1e5).toFixed(1)}L`}</span>
                        {avgRate > 0 && <span className="text-slate-300">Avg: Rs. {avgRate.toFixed(1)}</span>}
                        <span className="text-emerald-400">{retentionPct}% kept</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Top Net Sellers (Distributors) */}
            <div className="p-3 rounded-xl border border-rose-900/40 bg-rose-950/15 space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-rose-400 border-b border-rose-900/30 pb-1.5">
                <span>🔴 TOP CUMULATIVE DISTRIBUTORS</span>
                <span className="text-[11px] text-rose-300/80 font-mono">OFFLOADED</span>
              </div>
              {netDists.slice(0, 5).length === 0 ? (
                <div className="text-center py-4 text-xs text-slate-500">No net distributor records</div>
              ) : (
                netDists.slice(0, 5).map((s: any, idx: number) => {
                  const id = s.broker || s.brokerId || s.id || (idx + 1);
                  const brokerName = s.brokerName || s.name || getBrokerName(id);
                  const sellQty = Number(s.sellQty || s.volume || 0);
                  const buyQty = Number(s.buyQty || 0);
                  const qty = Math.abs(Number(s.netQty !== undefined ? s.netQty : (sellQty - buyQty)));
                  const amt = Math.abs(Number(s.netAmt !== undefined ? s.netAmt : (s.sellAmt !== undefined ? (s.sellAmt - (s.buyAmt || 0)) : (s.amount || (qty * ltp)))));
                  const avgRate = Number(s.avgSellRate || (s.sellAmt && s.sellQty ? (s.sellAmt / s.sellQty) : ltp));
                  const barW = maxDistQty > 0 ? Math.min(100, Math.round((qty / maxDistQty) * 100)) : 0;
                  const netShare = totalBrokerSellVol > 0 ? Math.round((qty / totalBrokerSellVol) * 100) : Number(s.sellMktShare || s.pct || 0);
                  const sellShare = netShare;

                  return (
                    <div key={idx} className="space-y-1 pb-1.5 border-b border-slate-800/50 last:border-b-0">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-white truncate max-w-[65%]" title={`#${id} ${brokerName}`}>
                          <strong className="text-rose-400 mr-1.5">#{id}</strong> {brokerName}
                        </span>
                        <span className="font-mono font-bold text-rose-400">
                          -{qty.toLocaleString()} sh
                        </span>
                      </div>
                      <div className="h-1.5 w-full bg-slate-800/60 rounded-full overflow-hidden">
                        <div className="h-full bg-rose-500 rounded-full" style={{ width: `${barW}%` }} />
                      </div>
                      <div className="flex justify-between text-[10px] text-slate-400 font-mono">
                        <span>Gross: {sellQty > 0 ? `${sellQty.toLocaleString()} S` : `Rs. ${(amt / 1e5).toFixed(1)}L`}</span>
                        {avgRate > 0 && <span className="text-slate-300">Avg: Rs. {avgRate.toFixed(1)}</span>}
                        <span className="text-rose-400">{sellShare > 0 ? `${sellShare}% share` : 'Offloaded'}</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function TradeNotesTool() {
  const [notes, setNotes] = useLocal<any[]>('nepse_notes_v1', []);
  const [t, setT] = useState({ symbol: '', text: '' });
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 bg-slate-900/60 p-3.5 rounded-2xl border border-slate-800">
        <h3 className="text-base font-bold text-white tracking-wide">Investor Trade Journal & Notes</h3>
      </div>
      <InfoBanner>Document every trade with thesis, entry, exit and outcome. Great traders journal everything.</InfoBanner>
      <div className="mb-3 grid gap-2">
        <input placeholder="Stock symbol" value={t.symbol} onChange={(e) => setT({ ...t, symbol: e.target.value.toUpperCase() })} className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-sm text-white placeholder:text-slate-500" />
        <textarea placeholder="Trade thesis, setup, emotions, lesson…" value={t.text} onChange={(e) => setT({ ...t, text: e.target.value })} rows={3} className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-sm text-white placeholder:text-slate-500" />
        <button onClick={() => { if (t.symbol && t.text) { setNotes([{ id: Date.now(), date: new Date().toLocaleString(), ...t }, ...notes]); setT({ symbol: '', text: '' }); } }} className="cursor-pointer rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-blue-700">Save Note</button>
      </div>
      {notes.length === 0 ? <NoData message="No notes yet." /> : (
        <div className="grid gap-2">
          {notes.map((n) => (
            <div key={n.id} className="rounded-lg border border-slate-800 bg-slate-900/80 p-3 text-sm">
              <div className="mb-1 flex items-center justify-between text-xs text-slate-400">
                <strong className="text-white">{n.symbol}</strong>
                <span>{n.date}</span>
              </div>
              <p className="m-0 whitespace-pre-wrap text-slate-200">{n.text}</p>
              <button onClick={() => setNotes(notes.filter((x) => x.id !== n.id))} className="mt-2 cursor-pointer text-xs text-red-400">Delete</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function AlertsTool() {
  const [alerts, setAlerts] = useLocal<any[]>('nepse_alerts_v1', []);
  const [f, setF] = useState({ symbol: '', level: '', dir: 'above', notifyTelegram: true, notifyPush: true });
  const [stocks, setStocks] = useState<EnrichedStock[]>([]);
  const [tgMeta, setTgMeta] = useState<{ botUsername: string; configured: boolean; hasChatId: boolean }>({
    botUsername: 'Drabyashreebot',
    configured: false,
    hasChatId: false,
  });
  const [syncMsg, setSyncMsg] = useState<string>('');
  const [busyAction, setBusyAction] = useState<boolean>(false);

  useEffect(() => {
    loadNepseData().then(({ stocks }) => setStocks(stocks));
    const base = getProxyBase();
    fetch(`${base}/api/user-alerts`)
      .then((r) => (r.ok ? r.json() : null))
      .then((payload) => {
        if (!payload?.success) return;
        if (payload.telegram) setTgMeta(payload.telegram);
        if (Array.isArray(payload.data) && payload.data.length > 0) {
          setAlerts((prev) => {
            const seen = new Set(payload.data.map((a: any) => String(a.id)));
            const localOnly = (Array.isArray(prev) ? prev : []).filter((a: any) => !seen.has(String(a.id)));
            return [...payload.data, ...localOnly];
          });
        }
      })
      .catch(() => {});
  }, []);

  const needsThreshold = f.dir !== 'broker_buyer_control';
  const defaultPlaceholder =
    f.dir === 'rsi_below' ? 'e.g. 32' :
    f.dir === 'rsi_above' ? 'e.g. 72' :
    f.dir === 'near_support' ? 'Max % (e.g. 3.5)' :
    f.dir === 'broker_buyer_control' ? 'Edge % (default 8)' :
    'Price level (Rs.)';

  const handleAddAlert = async () => {
    if (!f.symbol) return;
    const rawLvl = parseFloat(f.level);
    const lvl = Number.isFinite(rawLvl) && rawLvl > 0
      ? rawLvl
      : f.dir === 'broker_buyer_control' ? 8
      : f.dir === 'near_support' ? 3.5
      : NaN;
    if (!Number.isFinite(lvl) || lvl <= 0) return;

    const newRule = { id: String(Date.now()), ...f, level: lvl };
    setAlerts([newRule, ...alerts]);
    setF({ ...f, level: '' });

    try {
      const base = getProxyBase();
      const resp = await fetch(`${base}/api/user-alerts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newRule),
      });
      if (resp.ok) {
        setSyncMsg(`Synced ${newRule.symbol} rule to @${tgMeta.botUsername} & Android Push.`);
      }
    } catch (_) {}
  };

  const handleRemoveAlert = async (id: string) => {
    setAlerts(alerts.filter((x) => String(x.id) !== String(id)));
    try {
      const base = getProxyBase();
      await fetch(`${base}/api/user-alerts/${encodeURIComponent(String(id))}`, { method: 'DELETE' });
    } catch (_) {}
  };

  const handleTestTelegram = async () => {
    setBusyAction(true);
    setSyncMsg('');
    try {
      const base = getProxyBase();
      const resp = await fetch(`${base}/api/user-alerts/test-telegram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = await resp.json();
      setSyncMsg(json?.message || (resp.ok ? `Sent test message via @${tgMeta.botUsername}.` : 'Telegram test failed.'));
    } catch (e: any) {
      setSyncMsg(`Telegram test error: ${e?.message || 'Proxy offline'}`);
    } finally {
      setBusyAction(false);
    }
  };

  const handleEvaluateNow = async () => {
    setBusyAction(true);
    setSyncMsg('');
    try {
      const base = getProxyBase();
      const resp = await fetch(`${base}/api/user-alerts/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      });
      const json = await resp.json();
      if (json?.success) {
        setSyncMsg(`Scanned ${json.evaluated} rule(s): ${json.triggered?.length || 0} triggered · Telegram sent: ${json.dispatchedTelegram} · Push sent: ${json.dispatchedPush}`);
      } else {
        setSyncMsg(json?.error || 'Could not evaluate rules.');
      }
    } catch (e: any) {
      setSyncMsg(`Scan error: ${e?.message || 'Proxy offline'}`);
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900/60 p-3.5 rounded-2xl border border-slate-800">
        <div>
          <h3 className="text-base font-bold text-white tracking-wide">Smart Price, RSI, Support &amp; Broker Alerts</h3>
          <p className="text-xs text-slate-400">
            Synced to background NEPSE scanner — dispatches via <strong>@{tgMeta.botUsername}</strong> Telegram &amp; Android Push even when the app is closed.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busyAction}
            onClick={handleTestTelegram}
            className="cursor-pointer rounded-lg border border-sky-500/35 bg-sky-500/15 px-3 py-1.5 text-[11px] font-bold text-sky-300 hover:bg-sky-500/25 disabled:opacity-50"
          >
            Test @{tgMeta.botUsername}
          </button>
          <button
            type="button"
            disabled={busyAction || alerts.length === 0}
            onClick={handleEvaluateNow}
            className="cursor-pointer rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-3 py-1.5 text-[11px] font-bold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
          >
            Scan &amp; Push Now
          </button>
        </div>
      </div>

      <InfoBanner type="success">
        <Bell size={13} className="mr-1 inline" /> Background sync active ({tgMeta.configured ? `@${tgMeta.botUsername} online` : 'local mode'}) · Mon–Fri 11:00 AM–3:00 PM NPT · 90m anti-spam cooldown per rule.
      </InfoBanner>

      {syncMsg && (
        <div className="rounded-xl border border-sky-500/30 bg-sky-950/30 px-3.5 py-2 text-xs text-sky-200 font-medium">
          {syncMsg}
        </div>
      )}

      <div className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-4 items-end">
        <div>
          <label className="mb-1 block text-[11px] font-semibold text-slate-400">Stock Symbol</label>
          <StockSearchSelect value={f.symbol} onChange={(sym) => setF({ ...f, symbol: sym })} placeholder="Stock symbol…" stocks={stocks} />
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-semibold text-slate-400">Trigger Type</label>
          <select value={f.dir} onChange={(e) => setF({ ...f, dir: e.target.value })} className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2.5 text-xs text-white">
            <option value="above">Price crosses above (Rs.)</option>
            <option value="below">Price falls below (Rs.)</option>
            <option value="rsi_below">RSI(14) Oversold ≤</option>
            <option value="rsi_above">RSI(14) Overbought ≥</option>
            <option value="broker_buyer_control">Broker Dominance: Strong Buyers</option>
            <option value="near_support">Near Support Zone (≤ %)</option>
          </select>
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-semibold text-slate-400">
            {f.dir === 'rsi_below' || f.dir === 'rsi_above' ? 'RSI Threshold' : f.dir === 'near_support' ? 'Max Support Distance (%)' : f.dir === 'broker_buyer_control' ? 'Min Buyer Edge (%)' : 'Price Level (Rs.)'}
          </label>
          <input type="number" placeholder={defaultPlaceholder} value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })} className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500" />
        </div>
        <button onClick={handleAddAlert} disabled={!f.symbol || (needsThreshold && !f.level)} className="cursor-pointer rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-blue-700 h-[38px] disabled:opacity-50">+ Add &amp; Sync Alert</button>
      </div>
      {alerts.length === 0 ? <NoData message="No alerts set." /> : (
        <div className="grid gap-2">
          {alerts.map((al) => {
            const st = stocks.find((x) => x.symbol === al.symbol) || null;
            const res = evaluateSmartAlertRule(al, st);
            return (
              <div key={al.id} className={`flex items-center justify-between gap-3 rounded-lg border p-3 text-sm ${res.triggered ? 'border-emerald-800/60 bg-emerald-950/40 text-emerald-200' : 'border-slate-800 bg-slate-900/80 text-white'}`}>
                <div>
                  <strong>{al.symbol}</strong>{' '}
                  <span className="text-slate-300">{res.summary}</span>
                  <span className="ml-2 text-xs font-mono text-slate-400">({res.currentText})</span>
                  {res.triggered && <span className="ml-2 rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] font-bold text-white">TRIGGERED</span>}
                </div>
                <button onClick={() => handleRemoveAlert(al.id)} className="cursor-pointer text-xs font-bold text-red-400 shrink-0">Remove</button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── API status dashboard & Live Full-App Math Auditor ──
export function ApiStatusService() {
  const [liveCount, setLiveCount] = useState(0);
  const [auditState, setAuditState] = useState<{
    running: boolean;
    done: boolean;
    passedCount: number;
    totalCount: number;
    durationMs: number;
    results: Array<{
      category: string;
      name: string;
      pass: boolean;
      details: string;
      durationMs?: number;
    }>;
  }>({
    running: false,
    done: false,
    passedCount: 0,
    totalCount: 0,
    durationMs: 0,
    results: [],
  });

  useEffect(() => { setLiveCount(getCachedStocks().length); }, []);

  const runLiveAudit = async () => {
    setAuditState({
      running: true,
      done: false,
      passedCount: 0,
      totalCount: 0,
      durationMs: 0,
      results: [],
    });
    const startTime = Date.now();
    const resList: Array<{ category: string; name: string; pass: boolean; details: string; durationMs?: number }> = [];

    const record = (category: string, name: string, pass: boolean, details: string, durationMs?: number) => {
      resList.push({ category, name, pass, details, durationMs });
      setAuditState((prev) => ({
        ...prev,
        results: [...resList],
        passedCount: resList.filter((r) => r.pass).length,
        totalCount: resList.length,
      }));
    };

    try {
      const base = getProxyBase();

      // ── Category A: Core Market Feeds ──
      const t0 = Date.now();
      try {
        const resp = await fetch(`${base}/api/health`);
        const d = await resp.json();
        const ok = resp.ok && (d.status === 'HEALTHY' || d.status === 'OK' || d.status === 'ok');
        record('Category A: Market Feeds', 'Proxy Health & NPT Clock (/api/health)', ok, `Status: ${d.status || 'OK'} • Market: ${d.nepseTime || d.time || 'NPT'}`, Date.now() - t0);
      } catch (e: any) {
        record('Category A: Market Feeds', 'Proxy Health & NPT Clock (/api/health)', false, e.message, Date.now() - t0);
      }

      const t1 = Date.now();
      try {
        const resp = await fetch(`${base}/api/market-indices`);
        const d = await resp.json();
        const val = d?.nepse?.value || d?.data?.nepse?.value || 0;
        const subCount = (d?.subIndices || d?.data?.subIndices || []).length;
        record('Category A: Market Feeds', 'Market Indices (/api/market-indices)', val > 1000 && subCount >= 8, `NEPSE: ${Number(val).toFixed(2)} pts • Sub-indices: ${subCount} sectors`, Date.now() - t1);
      } catch (e: any) {
        record('Category A: Market Feeds', 'Market Indices (/api/market-indices)', false, e.message, Date.now() - t1);
      }

      const t2 = Date.now();
      try {
        const resp = await fetch(`${base}/api/today-prices`);
        const d = await resp.json();
        const rows = Array.isArray(d) ? d : (d?.data || []);
        const enrichedCount = rows.filter((r: any) => r.brokerAnalysis || r.bcr3BuyPct != null).length;
        record('Category A: Market Feeds', 'Today Prices & Equities (/api/today-prices)', rows.length >= 50, `Active equities: ${rows.length} • Broker-enriched: ${enrichedCount}`, Date.now() - t2);
      } catch (e: any) {
        record('Category A: Market Feeds', 'Today Prices & Equities (/api/today-prices)', false, e.message, Date.now() - t2);
      }

      // ── Category B: Broker Mathematical Invariants & Floorsheet ──
      const t3 = Date.now();
      try {
        const brokerResp = await fetch(`${base}/api/broker-analysis/NABIL?days=1&refresh=true`);
        const bData = await brokerResp.json();
        const payload = bData?.data || bData;
        const brokers = payload?.brokers || [];
        const sumBuy = brokers.reduce((s: number, b: any) => s + (Number(b.buyQty) || 0), 0);
        const sumSell = brokers.reduce((s: number, b: any) => s + (Number(b.sellQty) || 0), 0);
        const isZeroSum = sumBuy > 0 && Math.abs(sumBuy - sumSell) === 0;
        record('Category B: Broker Invariants', 'Zero-Sum Broker Law (Buy Qty == Sell Qty)', isZeroSum, `NABIL (1D) • Buy: ${sumBuy.toLocaleString()} • Sell: ${sumSell.toLocaleString()} • Delta: ${sumBuy - sumSell}`, Date.now() - t3);

        const netAccPass = brokers.length > 0 && brokers.slice(0, 10).every((b: any) => {
          const expectedNet = (Number(b.buyQty) || 0) - (Number(b.sellQty) || 0);
          return Math.abs((Number(b.netQty) || 0) - expectedNet) === 0;
        });
        record('Category B: Broker Invariants', 'Net Accumulation Identity (netQty = buyQty - sellQty)', netAccPass, `Verified across top 10 brokers of NABIL`, Date.now() - t3);
      } catch (e: any) {
        record('Category B: Broker Invariants', 'Zero-Sum Broker Invariants', false, e.message, Date.now() - t3);
      }

      // ── Category C: Quantitative Setup Engine & Geometric Order ──
      const t4 = Date.now();
      try {
        const mockStock = { symbol: 'NABIL', ltp: 600, high52: 700, low52: 450, volume: 50000 };
        const mockCandles = Array.from({ length: 60 }, (_, i) => ({
          t: `2026-0${Math.floor(i / 25) + 1}-${String((i % 25) + 1).padStart(2, '0')}`,
          o: 580 + (i * 0.5),
          h: 590 + (i * 0.5),
          l: 575 + (i * 0.5),
          c: 585 + (i * 0.5),
          v: 10000 + i * 100,
        }));
        const plan = generateEntryExitPlan(mockStock, mockCandles);
        const scoreValid = typeof plan?.score === 'number' && plan.score >= 0 && plan.score <= 100;
        const geomValid = Boolean(
          typeof plan?.stopLoss === 'number' &&
          typeof plan?.entryMin === 'number' &&
          typeof plan?.target1 === 'number' &&
          plan.stopLoss < plan.entryMin &&
          plan.entryMin <= plan.target1
        );
        record('Category C: Quant Setup Engine', 'Order Geometry (StopLoss < Entry <= Target 1)', scoreValid && geomValid, `Score: ${plan?.score ?? 0}/100 • Action: ${plan?.action || 'HOLD'} • SL: Rs.${plan?.stopLoss ?? 'N/A'} • Entry: Rs.${plan?.entryMin ?? 'N/A'} • T1: Rs.${plan?.target1 ?? 'N/A'}`, Date.now() - t4);
      } catch (e: any) {
        record('Category C: Quant Setup Engine', 'Quant Setup Generation', false, e.message, Date.now() - t4);
      }

      // ── Category D: Statutory NEPSE / SEBON Regulatory Math ──
      const t5 = Date.now();
      try {
        const buy = calculateBuyDetails(100, 150);
        const buyOk = buy.commission === 54 && buy.sebonFee === 2.25 && buy.dpFee === 25 && buy.totalAmount === 15081.25;
        record('Category D: Statutory Math', 'Buyer Commission & Fees (SEBON 2081 Tier 1: 0.36%)', buyOk, `Commission: Rs.${buy.commission} • SEBON: Rs.${buy.sebonFee} • DP: Rs.${buy.dpFee} • Total: Rs.${buy.totalAmount}`, Date.now() - t5);

        const sellShort = calculateSellDetails(100, 200, 150, 'short');
        const sellLong = calculateSellDetails(100, 200, 150, 'long');
        const sellOk = Math.abs(sellShort.cgt - 245.00) < 0.05 && Math.abs(sellLong.cgt - 183.75) < 0.05 && sellShort.dpFee === 25;
        record('Category D: Statutory Math', 'Seller CGT (Individual Short-Term 5.0% vs Long-Term 3.75%)', sellOk, `Short CGT: Rs.${sellShort.cgt.toFixed(2)} • Long CGT: Rs.${sellLong.cgt.toFixed(2)} • DP: Rs.25`, Date.now() - t5);

        const txs = [{ quantity: 100, price: 150 }, { quantity: 50, price: 200 }];
        const waccResult = calculateWacc(txs);
        const expWacc = 25143.75 / 150;
        const waccOk = Math.abs(waccResult.wacc - expWacc) < 0.02 && waccResult.totalQuantity === 150;
        record('Category D: Statutory Math', 'WACC Weighted Cost Basis Tracking', waccOk, `Holding: ${waccResult.totalQuantity} units • WACC: Rs.${waccResult.wacc.toFixed(2)}`, Date.now() - t5);
      } catch (e: any) {
        record('Category D: Statutory Math', 'Statutory Calculation Tests', false, e.message, Date.now() - t5);
      }
    } finally {
      const elapsed = Date.now() - startTime;
      const passed = resList.filter((r) => r.pass).length;
      setAuditState({
        running: false,
        done: true,
        passedCount: passed,
        totalCount: resList.length,
        durationMs: elapsed,
        results: resList,
      });
    }
  };

  const cats = [...new Set(ENDPOINT_REGISTRY.map((e) => e.category))];

  return (
    <div className="space-y-4">
      {/* ── Interactive Full-App Audit Suite Banner ── */}
      <div className="rounded-xl border border-indigo-900/60 bg-gradient-to-br from-indigo-950/40 via-slate-900 to-slate-950 p-4 shadow-xl">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <ShieldCheck className="text-indigo-400" size={20} />
              <h3 className="text-sm font-extrabold text-white tracking-wide">
                Full-App Runtime &amp; Mathematical Invariants Audit
              </h3>
              {auditState.done && (
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                  auditState.passedCount === auditState.totalCount
                    ? 'bg-emerald-950/80 border border-emerald-700/80 text-emerald-300'
                    : 'bg-rose-950/80 border border-rose-700/80 text-rose-300'
                }`}>
                  {auditState.passedCount} / {auditState.totalCount} Passed ({auditState.passedCount === auditState.totalCount ? '100% Authentic' : 'Issues Found'})
                </span>
              )}
            </div>
            <p className="text-xs text-slate-300">
              Validates live NEPSE proxy feeds, floorsheet zero-sum broker equilibrium, technical setup geometry, and SEBON statutory fee calculators.
            </p>
          </div>

          <button
            onClick={runLiveAudit}
            disabled={auditState.running}
            className="flex items-center justify-center gap-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-bold px-4 py-2 text-xs shadow-md transition-all active:scale-95 shrink-0"
          >
            {auditState.running ? (
              <>
                <RefreshCw size={14} className="animate-spin" />
                <span>Auditing Engine...</span>
              </>
            ) : (
              <>
                <Play size={14} className="fill-current" />
                <span>{auditState.done ? 'Re-run Live Audit' : 'Run Live Full-App Audit'}</span>
              </>
            )}
          </button>
        </div>

        {/* Live Results Panel */}
        {auditState.results.length > 0 && (
          <div className="mt-4 border-t border-slate-800/80 pt-3">
            <div className="mb-2 flex items-center justify-between text-xs text-slate-400">
              <span className="font-semibold text-slate-300">Live Verification Results ({auditState.durationMs}ms):</span>
              <span className="text-[11px] text-slate-400">CLI: <code>npm run audit:app</code> or <code>npm run audit:prod</code></span>
            </div>
            <div className="grid gap-2 max-h-[360px] overflow-y-auto pr-1">
              {auditState.results.map((res, idx) => (
                <div
                  key={idx}
                  className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-lg border p-2.5 text-xs ${
                    res.pass
                      ? 'border-emerald-900/50 bg-emerald-950/20'
                      : 'border-rose-900/50 bg-rose-950/20'
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-1.5 font-bold">
                      {res.pass ? (
                        <CheckCircle2 size={14} className="text-emerald-400 shrink-0" />
                      ) : (
                        <XCircle size={14} className="text-rose-400 shrink-0" />
                      )}
                      <span className="text-slate-400 font-semibold">{res.category}:</span>
                      <span className="text-white">{res.name}</span>
                    </div>
                    <div className="text-[11px] text-slate-400 pl-5">
                      {res.details}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 pl-5 sm:pl-0 shrink-0">
                    {res.durationMs != null && (
                      <span className="text-[10px] text-slate-500 font-mono">{res.durationMs}ms</span>
                    )}
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                      res.pass ? 'bg-emerald-900/60 text-emerald-300' : 'bg-rose-900/60 text-rose-300'
                    }`}>
                      {res.pass ? 'PASS' : 'FAIL'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <InfoBanner type="success">
        All {ENDPOINT_REGISTRY.length} documented endpoints are wired through the data engine with automatic fallback — no tab ever goes blank.
      </InfoBanner>

      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <StatCard label="Endpoints Wired" value={ENDPOINT_REGISTRY.length} big color="#3b82f6" />
        <StatCard label="Stocks In Memory" value={liveCount} big />
        <StatCard label="Engine" value="v3 FIX" color="#10b981" />
        <StatCard label="Fallback" value="ON" color="#10b981" />
      </div>

      {cats.map((c) => (
        <div key={c} className="mb-4">
          <h4 className="mb-2 text-xs font-extrabold uppercase tracking-wider text-slate-400">{c}</h4>
          <div className="grid gap-1.5">
            {ENDPOINT_REGISTRY.filter((e) => e.category === c).map((e) => (
              <div key={e.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-2 text-[13px]">
                <div className="min-w-0"><span className="mr-2 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-white">{e.method}</span><code className="break-all text-slate-300">{e.path}</code><div className="mt-0.5 text-xs text-slate-400">{e.description}</div></div>
                <span className="shrink-0 rounded-full bg-emerald-950/60 border border-emerald-800/60 px-2 py-0.5 text-[11px] font-bold text-emerald-300">● WIRED</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function PortfolioSummaryCard() {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/80 p-4">
      <div className="rounded-lg bg-cyan-950/60 border border-cyan-800/60 p-2.5"><Briefcase size={20} className="text-cyan-400" /></div>
      <div className="text-sm text-slate-300">Open <strong className="text-white">Portfolio</strong> to track live P&amp;L.</div>
    </div>
  );
}

// Re-export live fetchers for ServicesHub wiring checks
export { fetchLiveMarket, fetchMarketSummary };
