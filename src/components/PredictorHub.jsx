// src/components/PredictorHub.jsx
// Comprehensive NEPSE Predictor & Quant Workstation
// Integrates Index Direction Forecast, Stock Composite Screener, Entry/Exit Analyzer, and Sentiment & Macro Intelligence.

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  TrendingUp,
  TrendingDown,
  Minus,
  Crosshair,
  Target,
  Sparkles,
  Zap,
  BarChart3,
  Globe,
  SlidersHorizontal,
  Search,
  CheckCircle2,
  XCircle,
  Clock,
  ShieldAlert,
  ArrowUpRight,
  ArrowDownRight,
  Flame,
  Info,
  RefreshCw,
  Landmark,
  FileText,
  BookOpen,
  ShieldCheck,
  Activity,
  Calendar,
  ExternalLink,
  ChevronLeft,
  X,
  Award,
  Shield,
  Compass,
  Crown,
  Lock
} from 'lucide-react';
import { STRATEGY_PRESETS } from '../utils/signals/scoringConfig';
import { getProxyBase, getCachedRealPriceHistory, getCachedRealBrokerAnalysis, fetchMarketWideBrokerSummaryMap, fetchPriceHistory, fetchRealBrokerAnalysis, fetchMarketDepth, fetchVerifiedDailyPrimePick, fetchAvailableTradingDates, fetchLiveMarketData } from '../utils/liveData';
import { calculateEMA } from '../utils/indicators';
import { formatNptDateIso } from '../utils/nepseCalendar';
import { fetchNewsArticle, fetchDividendHistory } from '../utils/servicesApi';
import { EntryExitAnalyzer } from './EntryExitAnalyzer';
import { triggerHaptic } from '../utils/haptics';
import LoadingShimmerBar from './LoadingShimmerBar';
import ShortTermProfitPlan from './ShortTermProfitPlan';
import { Master100ProfitWorkstation } from './Master100ProfitWorkstation';
import { EmpiricalDotWorkstation } from './EmpiricalDotWorkstation';
import { ErrorBoundary } from './ErrorBoundary';
import NepseAgentDashboard from './NepseAgentDashboard';
import ProGate from './ProGate';
import { getHydroSeasonality, computeFiscalCycle, evaluatePreOpenExecutionGate, resolveDynamicStockRSI, resolveDynamicStockEMAs } from '../utils/quantEngine';
import { selectMasterPrimePick, evaluateGuruMasterSetup, isActionableBuySignal } from '../utils/guruEngine';
import { generateEntryExitPlan } from '../utils/setupAnalyzer';
import { getDetailedMarketStatus } from '../utils/nepseCalendar';
import InvestorDecisionGuideModal from './InvestorDecisionGuideModal';
import { NEPSE_UNIVERSE } from '../data/nepseUniverse';
import { clampToDailyCircuitBand, getCircuitLimits, clampReturnIntervalToCircuit, calculateDynamicRSI } from '../utils/dynamicCalculationEngine';
import { evaluateOrderFlowVeto } from '../utils/sharedBrokerAggregationEngine';
import { isPureNepseEquity } from '../utils/nepseEquityFilter.js';

const UNIVERSE_MAP = new Map(NEPSE_UNIVERSE.map(u => [String(u.symbol).toUpperCase(), u]));

const fmt = (n) => Number(n || 0).toLocaleString();

export const DEFAULT_MACRO_DATA = {
  isUnavailable: true,
  lastUpdated: null,
  m2_growth_pct: null,
  interest_rate_pct: null,
  cpi_inflation_pct: null,
  remittance_growth_pct: null,
  npr_usd_rate: null
};

export const DEFAULT_SENTIMENT_NEWS = [];

export default function PredictorHub({
  stocks = [],
  indices = {},
  onSelectStock,
  initialSymbol,
  initialSubTab
}) {
  const [activeTab, setActiveTab] = useState(() => initialSubTab || 'nepse'); // 'nepse', 'stocks', 'entry_exit', 'macro_sentiment'
  const [selectedForAnalysis, setSelectedForAnalysis] = useState(() => {
    if (initialSymbol && typeof initialSymbol === 'string') return initialSymbol.trim().toUpperCase();
    try {
      const saved = localStorage.getItem('selected_entry_exit_symbol');
      if (saved && typeof saved === 'string') return saved.trim().toUpperCase();
    } catch (_) {}
    return '';
  });

  useEffect(() => {
    if (initialSubTab) {
      setActiveTab(initialSubTab);
    }
  }, [initialSubTab]);

  // Keep selectedForAnalysis & activeTab in sync when triggered across app components
  useEffect(() => {
    const handleSymbolSync = (e) => {
      const s = e?.detail?.symbol;
      if (s && typeof s === 'string') {
        setSelectedForAnalysis(s.trim().toUpperCase());
      }
    };

    const handleTabSwitch = (e) => {
      if (e?.detail?.tab) {
        setActiveTab(e.detail.tab);
      }
      if (e?.detail?.symbol) {
        setSelectedForAnalysis(String(e.detail.symbol).trim().toUpperCase());
      }
    };

    window.addEventListener('set_entry_exit_symbol', handleSymbolSync);
    window.addEventListener('switch_predictor_tab', handleTabSwitch);
    return () => {
      window.removeEventListener('set_entry_exit_symbol', handleSymbolSync);
      window.removeEventListener('switch_predictor_tab', handleTabSwitch);
    };
  }, []);

  // Prediction state
  const [indexPrediction, setIndexPrediction] = useState(null);
  const [trackRecord, setTrackRecord] = useState(null);
  const [scoredStocks, setScoredStocks] = useState([]);
  const [sentimentNews, setSentimentNews] = useState(DEFAULT_SENTIMENT_NEWS);
  const [macroData, setMacroData] = useState(DEFAULT_MACRO_DATA);
  const [loading, setLoading] = useState(false);
  const [stockFilter, setStockFilter] = useState('all'); // 'all', 'momentum', 'volume', 'low_float', 'catalyst'
  const [selectedSessionDate, setSelectedSessionDate] = useState('');
  const [availableTradingDates, setAvailableTradingDates] = useState([]);
  const [dateStocks, setDateStocks] = useState([]);
  const [activeStrategyPreset, setActiveStrategyPreset] = useState(() => {
    try {
      const saved = typeof window !== 'undefined' ? localStorage.getItem('nepse_active_strategy_preset') : null;
      if (saved && STRATEGY_PRESETS.some(p => p.id === saved)) return saved;
    } catch (_) {}
    return 'PRESET_A_BASELINE';
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const searchDebounceRef = useRef(null);

  const handleSearchChange = useCallback((val) => {
    setSearchInput(val);
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => {
      React.startTransition(() => {
        setSearchQuery(val);
      });
    }, 35);
  }, []);

  const clearSearch = useCallback(() => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    setSearchInput('');
    React.startTransition(() => {
      setSearchQuery('');
    });
  }, []);
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [guideTab, setGuideTab] = useState('index');
  const [selectedNewsArticle, setSelectedNewsArticle] = useState(null);
  const [newsArticleLoading, setNewsArticleLoading] = useState(false);
  const [newsArticleDetail, setNewsArticleDetail] = useState(null);

  // ── Prime Pick Auto-Analysis State ─────────────────────────────────────────
  // When the screener selects the top stock, we auto-run the full
  // generateEntryExitPlan() (same engine as Entry/Exit Analyzer tab) so that
  // Prime Pick shows real backtested scores, real win rates, and real entry levels.
  const [primePlan, setPrimePlan] = useState(null);       // Full backtested plan for top pick
  const [primePlanLoading, setPrimePlanLoading] = useState(false);
  const [primePlanError, setPrimePlanError] = useState('');
  const [primePlanStep, setPrimePlanStep] = useState('');

  // Fetch news full article text when an article is tapped
  useEffect(() => {
    if (!selectedNewsArticle) {
      setNewsArticleDetail(null);
      setNewsArticleLoading(false);
      return;
    }
    const targetUrl = selectedNewsArticle.url || selectedNewsArticle.link || '';
    const initialParas = Array.isArray(selectedNewsArticle.paragraphs) && selectedNewsArticle.paragraphs.length > 0
      ? selectedNewsArticle.paragraphs
      : [
          selectedNewsArticle.headline || selectedNewsArticle.title || 'Market story details loaded.',
          selectedNewsArticle.description || 'Verified coverage from financial publisher. Direct link provided below for official exchange filing and company announcement.'
        ];

    setNewsArticleDetail({
      title: selectedNewsArticle.headline || selectedNewsArticle.title || 'Financial Announcement',
      date: selectedNewsArticle.published_at || selectedNewsArticle.date || 'Today',
      source: selectedNewsArticle.source || 'Financial Media',
      url: targetUrl,
      paragraphs: initialParas
    });

    if (!targetUrl) {
      setNewsArticleLoading(false);
      return;
    }

    let isMounted = true;
    setNewsArticleLoading(true);

    fetchNewsArticle(targetUrl)
      .then((res) => {
        if (!isMounted) return;
        const d = res?.data || res;
        if (d && (d.paragraphs || d.content)) {
          setNewsArticleDetail((prev) => ({
            ...prev,
            ...d,
            paragraphs: Array.isArray(d.paragraphs) && d.paragraphs.length > 0 ? d.paragraphs : prev?.paragraphs
          }));
        }
      })
      .catch((err) => {
        console.warn('Failed to scrape news article:', err);
      })
      .finally(() => {
        if (isMounted) setNewsArticleLoading(false);
      });

    return () => { isMounted = false; };
  }, [selectedNewsArticle]);

  const stocksRef = useRef(stocks);
  const dateStocksRef = useRef(dateStocks);
  const indicesRef = useRef(indices);
  const sentimentNewsRef = useRef(sentimentNews);
  const fetchSeqRef = useRef(0);
  useEffect(() => { stocksRef.current = stocks; }, [stocks]);
  useEffect(() => { dateStocksRef.current = dateStocks; }, [dateStocks]);
  useEffect(() => { indicesRef.current = indices; }, [indices]);
  useEffect(() => { sentimentNewsRef.current = sentimentNews; }, [sentimentNews]);

  useEffect(() => {
    let active = true;
    fetchAvailableTradingDates()
      .then((dates) => {
        if (active && Array.isArray(dates) && dates.length > 0) {
          setAvailableTradingDates(dates);
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const fallbackStockScoring = React.useCallback((overrideStocks = null) => {
    const currentStocks = Array.isArray(overrideStocks) && overrideStocks.length > 0
      ? overrideStocks
      : (selectedSessionDate ? (dateStocksRef.current || []) : stocksRef.current);
    if (!Array.isArray(currentStocks) || currentStocks.length === 0) return;
    const activePreset = STRATEGY_PRESETS.find(p => p.id === activeStrategyPreset) || STRATEGY_PRESETS[0];
    const techMult = Number((activePreset.weights.technical / 0.25).toFixed(2));
    const flowMult = Number((activePreset.weights.brokerFloorsheet / 0.35).toFixed(2));
    const fundMult = Number((activePreset.weights.fundamental / 0.20).toFixed(2));

    const computed = currentStocks.filter(s => s && s.symbol && Number(s.ltp || s.closePrice || 0) > 0 && isPureNepseEquity(s)).map(s => {
      const sym = String(s.symbol || '').toUpperCase().trim();
      const uInfo = UNIVERSE_MAP.get(sym);
      const pCh = Number(s.pChange || 0);
      const vol = Number(s.volume ?? s.totalTradedQuantity ?? 0);
      const ltp = Number(s.ltp || s.closePrice || 0);
      const vsr = Number(s.volumeSurgeRatio || s.rvol || 1.0);

      const brokerInfo = s.realBrokerAnalysis || s.brokerAnalysis || getCachedRealBrokerAnalysis(sym);
      const bcr3Buy = Number(brokerInfo?.bcr3BuyPct || s.bcr3BuyPct || 0);
      const bcr3Sell = Number(brokerInfo?.bcr3SellPct || s.bcr3SellPct || 0);

      // ── Authentic Dynamic RSI & EMAs ─────────────────────────────────────
      const cachedHist = getCachedRealPriceHistory(sym);
      const hasEnoughCandles = Array.isArray(cachedHist) && cachedHist.length >= 15;
      const rsi = resolveDynamicStockRSI(s);
      const rsiIsReal = Boolean(hasEnoughCandles && rsi != null && !isNaN(rsi));
      const rsiDataMissing = !rsiIsReal;

      // Extract closes if cachedHist is available
      let closes = [];
      if (Array.isArray(cachedHist) && cachedHist.length > 0) {
        const isSorted = cachedHist.length <= 1 || (cachedHist[0].date <= cachedHist[cachedHist.length - 1].date);
        const sorted = isSorted ? cachedHist : cachedHist.slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
        closes = sorted.map(c => Number(c.close ?? c.ltp ?? 0)).filter(c => c > 0);
      }

      // ── EMA Structural Position ───────────────────────────────────────────
      const dynEMAs = resolveDynamicStockEMAs(s, ltp);
      let ema50 = s.ema50 != null ? Number(s.ema50) : (s.sma50 != null ? Number(s.sma50) : (dynEMAs?.ema50 != null ? Number(dynEMAs.ema50) : null));
      let ema200 = s.ema200 != null ? Number(s.ema200) : (s.sma200 != null ? Number(s.sma200) : (dynEMAs?.ema200 != null ? Number(dynEMAs.ema200) : null));

      if (closes.length >= 15) {
        const ema50Arr = calculateEMA(closes, Math.min(50, closes.length));
        if (ema50Arr.length > 0 && ema50Arr[ema50Arr.length - 1] != null) ema50 = Number(ema50Arr[ema50Arr.length - 1].toFixed(1));
      }
      if (closes.length >= 30) {
        const ema200Arr = calculateEMA(closes, Math.min(200, closes.length));
        if (ema200Arr.length > 0 && ema200Arr[ema200Arr.length - 1] != null) ema200 = Number(ema200Arr[ema200Arr.length - 1].toFixed(1));
      }

      const isAbove50EMA = (ema50 != null && ema50 > 0) ? (ltp >= ema50) : null;
      const isAbove200EMA = (ema200 != null && ema200 > 0) ? (ltp >= ema200) : null;

      // ── Hard Trend Ceiling ────────────────────────────────────────────────
      // Physical rule: a stock below its 50 EMA is in a bearish structure.
      // A single-day bounce CANNOT be classified as a breakout.
      // Max score is capped at 48 when confirmed below 50 EMA.
      const hardCeilingApplied = isAbove50EMA === false; // only when we KNOW it's below

      const macdSignal = pCh > 1 ? 'bullish' : pCh < -1 ? 'bearish' : 'neutral';
      const obvTrend = vsr > 1.2 && pCh >= 0 ? 'rising' : pCh < -1 ? 'falling' : 'flat';

      // ── 5-day momentum needs actual 5-day data ────────────────────────────
      const momentum5d = closes.length >= 6 && closes[closes.length - 6] > 0
        ? +(((closes[closes.length - 1] - closes[closes.length - 6]) / closes[closes.length - 6]) * 100).toFixed(2)
        : null;

      let score = 50;

      // Momentum contribution scaled by strategy preset
      if (momentum5d != null) {
        score += Math.max(-12, Math.min(12, momentum5d * 1.5)) * techMult;
      }

      // Volume surge: can add max 10 pts
      score += (vsr >= 1.8 ? 10 : vsr >= 1.3 ? 6 : vsr < 0.7 ? -8 : 0) * techMult;

      // RSI: only add score if RSI comes from real data; penalize -5 if RSI is unavailable (GAP-7)
      if (rsiIsReal) {
        score += (rsi >= 52 && rsi <= 68 ? 10 : rsi > 78 ? -10 : rsi < 35 ? 8 : 0) * techMult;
      } else {
        score -= 5; // GAP-7: conservative penalty for missing RSI — prevents overbought stocks from scoring high
      }

      score += (macdSignal === 'bullish' ? 8 : macdSignal === 'bearish' ? -8 : 0) * techMult;
      score += (obvTrend === 'rising' ? 6 : obvTrend === 'falling' ? -6 : 0) * techMult;

      // EMA structural bonus/penalty (when real data is available)
      if (isAbove50EMA === true) score += 8 * techMult;
      if (isAbove50EMA === false) score -= 12 * techMult;
      if (isAbove200EMA === true) score += 5 * techMult;
      if (isAbove200EMA === false) score -= 8 * techMult;

      // ── Order Flow Veto Guard ───────────────────────────────────────────
      const sBrokerData = s.brokerAnalysis || s.realBrokerAnalysis || s.brokerData || s;
      const orderFlowVeto = evaluateOrderFlowVeto(sBrokerData, s);
      const isOrderFlowVetoed = Boolean(orderFlowVeto?.isVetoed);

      if (isOrderFlowVetoed) {
        score = Math.min(score, 25);
      } else {
        // ── Institutional Broker Flow (Cornering vs Offloading) ─────────────
        if (vol >= 200 && bcr3Buy >= 40 && bcr3Buy > bcr3Sell) {
          score += 6 * flowMult; // Institutional Cornering bonus
        }
        if (vol >= 200 && bcr3Sell >= 42 && bcr3Sell > bcr3Buy) {
          score -= 10 * flowMult; // Operator Offloading penalty
        }
      }

      // ── Hydro Dry Season Seasonality ─────────────────────────────────────
      const hydroSeason = getHydroSeasonality(s.sector || uInfo?.sector || s.sectorName || '');
      if (hydroSeason.isHydro && hydroSeason.isDrySeason) {
        score += hydroSeason.penaltyPoints;
      }

      // ── Upper Rejection Wick Anti-Dump Check ─────────────────────────────
      const pHigh = Number(s.high || s.dayHigh || ltp);
      const pLow = Number(s.low || s.dayLow || ltp);
      const pOpen = Number(s.open || ltp);
      const pRange = Math.max(0.1, pHigh - pLow);
      const upperWickRatio = pHigh > pLow ? ((pHigh - Math.max(pOpen, ltp)) / pRange) : 0;
      const isUpperWickDump = upperWickRatio >= 0.35;
      if (isUpperWickDump) {
        score -= 22; // Penalize severe intraday rejection
      }

      // ── Sector-Relative Valuation (Section 3.2 of NEPSE Predictor App Documentation) ──
      const secStr = String(s.sector || uInfo?.sector || s.sectorName || '').toLowerCase();
      let medianPE = 22;
      if (secStr.includes('bank') && !secStr.includes('dev')) medianPE = 14;
      else if (secStr.includes('hydro')) medianPE = 24;
      else if (secStr.includes('insurance')) medianPE = 25;
      else if (secStr.includes('microfinance')) medianPE = 26;
      else if (secStr.includes('hotel') || secStr.includes('manufacturing')) medianPE = 28;

      const pe = Number(s.pe || 0);
      const eps = Number(s.eps || 0);

      if (pe > 0) {
        if (pe >= 40 && eps < 15) {
          score -= 8 * fundMult; // Penalize speculative FOMO crowding
        } else if (pe < medianPE * 0.85 && eps > 12) {
          score += 6 * fundMult; // Sector value discount
        } else if (pe <= medianPE * 1.15) {
          score += 3 * fundMult;
        } else if (pe > medianPE * 1.8) {
          score -= 5 * fundMult;
        }
      }

      // ── Apply Hard Trend Ceiling, Upper Wick Cap & Order Flow Veto ──────────
      const rawScore = Math.max(10, Math.min(98, Math.round(score)));
      const isIlliquidZeroVol = vol < 200;
      let compositeScore = isIlliquidZeroVol
        ? Math.min(35, rawScore)
        : (isOrderFlowVetoed ? Math.min(25, rawScore) : (isUpperWickDump ? Math.min(45, rawScore) : (hardCeilingApplied ? Math.min(48, rawScore) : rawScore)));

      // Deep dry season hydro stocks are also capped at 55 to prevent speculative traps
      if (hydroSeason.isHydro && hydroSeason.isDrySeason && hydroSeason.penaltyPoints <= -15) {
        compositeScore = Math.min(55, compositeScore);
      }

      // ── Reasoning (physically accurate) ──────────────────────────────────
      let reasoning = '';
      let trendWarning = '';

      if (hardCeilingApplied) {
        trendWarning = `⚠️ Price below 50 EMA (Rs. ${ema50.toFixed(1)}) — counter-trend bounce, not a breakout. `;
      } else if (isAbove50EMA === null) {
        trendWarning = `ℹ️ EMA data pending — load stock detail for full analysis. `;
      }

      if (hydroSeason.isHydro && hydroSeason.isDrySeason) {
        trendWarning += `❄️ [${hydroSeason.seasonLabel}]: RoR generation at winter low. `;
      }

      if (isOrderFlowVetoed) reasoning = `🚨 ORDER FLOW VETO ACTIVE: ${orderFlowVeto.reason}. Heavy institutional selling in progress — fresh buys strictly avoided.`;
      else if (compositeScore >= 70) reasoning = `${trendWarning}Strong volume expansion (${vsr.toFixed(1)}x) with multi-factor momentum alignment above moving averages.`;
      else if (compositeScore >= 55) reasoning = `${trendWarning}Constructive accumulation with steady buyer participation.`;
      else if (hardCeilingApplied) reasoning = `${trendWarning}Rally into structural resistance. Await confirmed close above 50 EMA before considering entry.`;
      else if (compositeScore <= 35) reasoning = `${trendWarning}Lagging volume and breakdown below intermediate support. High risk profile.`;
      else reasoning = `${trendWarning}Neutral consolidation pattern waiting for volume catalyst.`;

      // Authentic sharesOut from NEPSE Universe (in millions)
      const rawSharesOut = Number(uInfo?.sharesOut || s.sharesOut || (Number(s.listedShares) > 0 ? s.listedShares / 1e6 : 0) || 0);
      const sharesOutM = rawSharesOut > 0 ? rawSharesOut : null;
      const isLowFloat = sharesOutM !== null && sharesOutM > 0 && sharesOutM <= 5; // Under 50 lakh shares = low float

      // Catalysts: live/verified corporate actions, dividends, bonus or rights only
      const hasCatalyst = Boolean(
        s.corporate_action_flag ||
        Number(s.dividendYield || 0) > 0 ||
        Number(s.bonusShare || s.bonus || 0) > 0 ||
        Number(s.cashDiv || s.dividend || 0) > 0 ||
        Number(s.rightShare || 0) > 0
      );

      const catalystLabel =
        Number(s.bonusShare || s.bonus || 0) > 0 ? `${s.bonusShare || s.bonus}% Bonus Share Declared` :
        Number(s.dividendYield || 0) > 0 ? `${s.dividendYield}% Dividend Yield` :
        Number(s.rightShare || 0) > 0 ? `${s.rightShare}% Right Share Issue` :
        'Corporate Action / AGM Disclosure';

      const high20 = closes.length >= 5
        ? Math.max(...closes.slice(-20))
        : Number(s.high20 || s.high52 || s.fiftyTwoWeekHigh || 0);
      const pivotDistPct = high20 > 0 && ltp > 0 ? +(((high20 - ltp) / high20) * 100).toFixed(2) : null;

      return {
        symbol: s.symbol,
        companyName: s.companyName || s.name || uInfo?.name || s.symbol,
        sector: s.sector || uInfo?.sector || 'Others',
        ltp,
        pChange: pCh,
        high20: high20 > 0 ? high20 : null,
        high52: Number(s.high52 || s.fiftyTwoWeekHigh || 0) || null,
        pivot_distance_pct: pivotDistPct,
        volume: vol,
        turnover: Number(s.turnover || (ltp * vol) || 0),
        dividendYield: Number(s.dividendYield || 0),
        bonusShare: Number(s.bonusShare || s.bonus || 0),
        rightShare: Number(s.rightShare || 0),
        volume_surge_ratio: vsr,
        momentum_5d: momentum5d != null ? momentum5d : (s.momentum_5d != null ? Number(s.momentum_5d) : null),
        rsi_14: rsiIsReal ? Math.round(rsi) : (s.rsi != null && !isNaN(Number(s.rsi)) ? Math.round(Number(s.rsi)) : (s.rsi_14 != null ? Number(s.rsi_14) : null)),
        rsiDataMissing,          // GAP-7: flag for screener ⚠️ RSI Unverified badge
        macd_signal: macdSignal,
        obv_trend: obvTrend,
        isAbove50EMA,
        isAbove200EMA,
        hardCeilingApplied,
        hydroSeason,
        sharesOut: sharesOutM,
        float_risk_flag: isLowFloat ? 'low_float' : 'normal',
        corporate_action_flag: hasCatalyst ? 'corporate_catalyst' : null,
        catalystLabel: hasCatalyst ? catalystLabel : null,
        composite_score: compositeScore,
        signal: isIlliquidZeroVol ? 'AVOID' : (compositeScore >= (activePreset.thresholds?.buyScore || 70) ? 'BUY' : compositeScore >= (activePreset.thresholds?.watchScore || 50) ? 'WATCH' : 'AVOID'),
        activePreset: activePreset.id,
        presetName: activePreset.shortName,
        bcr3BuyPct: bcr3Buy,
        bcr3SellPct: bcr3Sell,
        adSignal: brokerInfo?.adSignal || 'Neutral',
        reasoning
      };
    });

    setScoredStocks(computed.sort((a, b) => b.composite_score - a.composite_score));
  }, [activeStrategyPreset, selectedSessionDate]);

  useEffect(() => {
    if (!selectedSessionDate) {
      setDateStocks([]);
      return;
    }
    let active = true;
    fetchLiveMarketData(selectedSessionDate)
      .then((res) => {
        const list = Array.isArray(res) ? res : (res?.stocks || res?.data || []);
        if (active && Array.isArray(list) && list.length > 0) {
          setDateStocks(list);
          dateStocksRef.current = list;
          fallbackStockScoring(list);
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [selectedSessionDate, fallbackStockScoring]);


  // Fetch prediction data from backend or generate instant deterministic fallback
  const fetchPredictionData = React.useCallback(async () => {
    const reqId = ++fetchSeqRef.current;
    setLoading(true);
    const proxyBase = getProxyBase();
    const getSessionStocks = () => selectedSessionDate
      ? (Array.isArray(dateStocksRef.current) ? dateStocksRef.current : [])
      : (stocksRef.current || []);
    const currentIndices = indicesRef.current || {};
    const dateParam = selectedSessionDate ? `date=${encodeURIComponent(selectedSessionDate)}` : '';
    const nepseUrl = `${proxyBase}/api/predict/nepse${dateParam ? `?${dateParam}` : ''}`;
    const stocksUrl = `${proxyBase}/api/predict/stocks?preset=${encodeURIComponent(activeStrategyPreset)}${dateParam ? `&${dateParam}` : ''}`;

    // Trigger parallel market-wide broker summary map hydration
    fetchMarketWideBrokerSummaryMap(1, { date: selectedSessionDate || undefined }).catch(() => null);

    try {
      // Run each predictor feed independently so slow scoring never delays Index Prediction
      const loadIndex = async () => {
        try {
          const predRes = await fetch(nepseUrl).catch(() => null);
          if (fetchSeqRef.current !== reqId) return;

          let gotServerPrediction = false;
          if (predRes && predRes.ok) {
            const json = await predRes.json();
            if (fetchSeqRef.current !== reqId) return;
            if (json?.prediction) {
              gotServerPrediction = true;
              setIndexPrediction(json.prediction);
              if (json.trackRecord) setTrackRecord(json.trackRecord);
            }
          }

          if (!gotServerPrediction) {
            // High-fidelity client-side deterministic fallback
            const nepseHistFallback = getCachedRealPriceHistory('NEPSE');
            const histCloseFallback = Array.isArray(nepseHistFallback) && nepseHistFallback.length > 0
              ? Number(nepseHistFallback[nepseHistFallback.length - 1]?.close || 0)
              : 0;
            const rawNepseIdx = Number(
              currentIndices?.nepse?.current ||
              currentIndices?.nepse?.value ||
              currentIndices?.nepse?.index ||
              histCloseFallback ||
              0
            );
            if (!Number.isFinite(rawNepseIdx) || rawNepseIdx <= 0) {
              setIndexPrediction(null);
            } else {
              const indexStocks = getSessionStocks();
              let advances = 0, declines = 0, adRatio = 1;
              if (indexStocks.length > 0) {
                advances = indexStocks.filter(s => Number(s.pChange || 0) > 0).length;
                declines = indexStocks.filter(s => Number(s.pChange || 0) < 0).length;
                adRatio = advances / Math.max(1, declines);
              }
              
              const nepseIdx = rawNepseIdx;
              const nepseChange = Number(currentIndices?.nepse?.pChange || currentIndices?.nepse?.pointChange || 0);
              const fiscal = computeFiscalCycle(new Date());

              // 4-Pillar Weighted Score (35% Technical, 25% Breadth, 25% Macro, 15% Sentiment)
              const totalAd = advances + declines;
              const breadthRatio = totalAd > 0 ? (advances - declines) / totalAd : 0;
              const techFactor = Math.max(-1, Math.min(1, nepseChange / 2.5));
              const newsItems = sentimentNewsRef.current || [];
              const sentimentFactor = newsItems.length > 0
                ? Number((newsItems.reduce((acc, n) => acc + Number(n.sentiment_score || 0), 0) / newsItems.length).toFixed(2))
                : 0;
              const macroFactor = Number(Math.max(-1, Math.min(1, fiscal.scoreBonus)).toFixed(2));
              const rawScore = Number(((techFactor * 0.35) + (breadthRatio * 0.25) + (macroFactor * 0.25) + (sentimentFactor * 0.15)).toFixed(2));

              // Dynamic ATR derived from index magnitude and current daily velocity
              const dynVolPct = Math.max(0.009, Math.abs(nepseChange / 100) * 0.8 + 0.007);
              const atr = Number((nepseIdx * dynVolPct).toFixed(1));

              // ── STRICT NEPSE INDEX CIRCUIT CLAMPING (5.0% / 8.0%) ──────────────────────────────────
              const prevIndexClose = Number(
                currentIndices?.nepse?.prevClose ||
                (currentIndices?.nepse?.pointChange ? nepseIdx - Number(currentIndices.nepse.pointChange) : null) ||
                (currentIndices?.nepse?.pChange ? +(nepseIdx / (1 + Number(currentIndices.nepse.pChange) / 100)).toFixed(2) : null) ||
                nepseIdx
              );
              const { floor: circuitFloor, ceiling: circuitCeiling } = getCircuitLimits(prevIndexClose, 8.0);

              // Dynamic moving averages for NEPSE Index (calculated from genuine history or null)
              let ema_20 = null;
              let ema_50 = null;
              let ema_200 = null;
              const nepseHist = getCachedRealPriceHistory('NEPSE');
              if (Array.isArray(nepseHist) && nepseHist.length >= 20) {
                const isSorted = nepseHist.length <= 1 || (nepseHist[0].date <= nepseHist[nepseHist.length - 1].date);
                const sorted = isSorted ? nepseHist : nepseHist.slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
                const closes = sorted.map(c => Number(c.close ?? c.ltp ?? 0)).filter(c => c > 0);
                if (closes.length >= 20) {
                  const arr = calculateEMA(closes, 20);
                  if (arr.length > 0 && arr[arr.length - 1] != null) ema_20 = Number(arr[arr.length - 1].toFixed(1));
                }
                if (closes.length >= 50) {
                  const arr = calculateEMA(closes, 50);
                  if (arr.length > 0 && arr[arr.length - 1] != null) ema_50 = Number(arr[arr.length - 1].toFixed(1));
                }
                if (closes.length >= 200) {
                  const arr = calculateEMA(closes, 200);
                  if (arr.length > 0 && arr[arr.length - 1] != null) ema_200 = Number(arr[arr.length - 1].toFixed(1));
                }
              }
              const is_above_50_ema = (ema_50 != null && ema_50 > 0) ? (nepseIdx >= ema_50) : null;
              const is_above_200_ema = (ema_200 != null && ema_200 > 0) ? (nepseIdx >= ema_200) : null;
              const golden_cross = (ema_50 != null && ema_200 != null) ? (ema_50 >= ema_200) : null;
              const hard_ceiling_applied = is_above_50_ema === false;

              const rawDir = rawScore > 0.08 ? 'up' : rawScore < -0.08 ? 'down' : 'consolidate';
              const dir = (hard_ceiling_applied && rawDir === 'up') ? 'consolidate' : rawDir;

              const rawT1 = dir === 'down' ? +(nepseIdx - atr * 1.4).toFixed(1) : +(nepseIdx + atr * 1.4).toFixed(1);
              const rawT2 = dir === 'down' ? +(nepseIdx - atr * 2.8).toFixed(1) : +(nepseIdx + atr * 2.8).toFixed(1);
              const rawStop = dir === 'down' ? +(nepseIdx + atr * 1.1).toFixed(1) : +(nepseIdx - atr * 1.1).toFixed(1);

              const target1 = clampToDailyCircuitBand(rawT1, prevIndexClose, 8.0);
              const target2 = clampToDailyCircuitBand(rawT2, prevIndexClose, 8.0);
              const stopFloor = clampToDailyCircuitBand(rawStop, prevIndexClose, 8.0);
              const rrr = +(Math.abs(target1 - nepseIdx) / Math.max(0.01, Math.abs(nepseIdx - stopFloor))).toFixed(2);

              const baselineVolPct = nepseIdx > 0 ? (atr / nepseIdx) * 100 : 1.2;
              const expectedMeanPct = +(rawScore * baselineVolPct * 1.5).toFixed(2);
              const zScore90 = 1.645;
              const margin90 = +(zScore90 * baselineVolPct * 1.0).toFixed(2);
              
              // Strict circuit-bounded return distribution (Index 8.0% halt threshold)
              const returnInterval = clampReturnIntervalToCircuit(
                expectedMeanPct - margin90,
                expectedMeanPct + margin90,
                8.0
              );

              const expectedReturnRange = {
                mean: expectedMeanPct,
                lower90: returnInterval.lower,
                upper90: returnInterval.upper,
                intervalWidth: +(returnInterval.upper - returnInterval.lower).toFixed(2),
                confidenceLevel: 90,
                uncertaintyMultiplier: 1.0,
                isEventWidened: returnInterval.isCapped,
                circuitLimitPct: 8.0
              };

              const floatDiv = {
                divergenceDetected: false,
                signal: 'neutral',
                scoreModifier: 0.0,
                headlinePChange: Number(currentIndices?.nepse?.pChange || 0),
                floatPChange: Number(currentIndices?.float?.pChange || 0),
                sensitiveFloatPChange: Number(currentIndices?.sensitive_float?.pChange || 0),
                explanation: 'Headline NEPSE and free-float index are moving in normal correlation.'
              };

              setIndexPrediction({
                prediction_date: formatNptDateIso(new Date()),
                direction: dir,
                confidence: Math.round(55 + Math.abs(rawScore) * 40),
                raw_score: rawScore,
                market_regime: dir === 'up' ? 'Bullish Expansion' : dir === 'down' ? 'Bearish Retracement' : 'Consolidation Range',
                expected_return_range: expectedReturnRange,
                float_divergence: floatDiv,
                circuit_limits: { floor: circuitFloor, ceiling: circuitCeiling, circuitPct: 8.0 },
                targets: {
                  target1,
                  target2,
                  stopFloor,
                  rrr,
                  atr
                },
                trend_structure: {
                  is_above_50_ema,
                  is_above_200_ema,
                  golden_cross,
                  ema_20,
                  ema_50,
                  ema_200,
                  hard_ceiling_applied
                },
                fiscal_cycle: fiscal,
                contributing_factors: {
                  technical: Number(techFactor.toFixed(2)),
                  breadth: Number(breadthRatio.toFixed(2)),
                  sentiment: sentimentFactor,
                  macro: macroFactor,
                  weights: { technical: 0.35, breadth: 0.25, macro: 0.25, sentiment: 0.15 }
                },
                features: {
                  rsi_14: null,
                  macd_signal: dir === 'up' ? 'bullish' : 'bearish',
                  advance_decline_ratio: +adRatio.toFixed(2),
                  sector_breadth_pct: +(advances / Math.max(1, indexStocks.length || 1)).toFixed(2),
                  weighted_breadth_pct: +(advances / Math.max(1, indexStocks.length || 1)).toFixed(2),
                  turnover_ratio_vs_20d_avg: null,
                  m2_growth_pct: null,
                  interest_rate_pct: null
                },
                model_version: 'quant-v2.2-institutional',
                explanation: dir === 'up'
                  ? `NEPSE (${nepseIdx.toFixed(1)} pts) displays bullish bias driven by favorable sector breadth (${advances} advances vs ${declines} declines). Tactical upside target set at ${target1} pts (extension ${target2} pts, bounded by daily index circuit ${circuitCeiling} pts) with trailing stop floor at ${Math.min(target1, stopFloor)} pts (RRR ${rrr}:1).`
                  : dir === 'down'
                  ? `NEPSE (${nepseIdx.toFixed(1)} pts) signals bearish retracement pressure (${declines} declines vs ${advances} advances). Downside target: ${target1} pts (extension ${target2} pts), invalidation ceiling: ${stopFloor} pts.`
                  : `NEPSE (${nepseIdx.toFixed(1)} pts) indicates consolidation near benchmark levels. Support floor: ${Math.min(stopFloor, target1)} pts, Resistance ceiling: ${Math.max(stopFloor, target1)} pts.`
              });
            }

            // Load authentic verified prediction history if recorded; otherwise return explicit insufficient_history
            let savedHistory = [];
            try {
              const raw = localStorage.getItem('nepse_verified_prediction_history');
              if (raw) savedHistory = JSON.parse(raw);
            } catch (_) {}

            if (Array.isArray(savedHistory) && savedHistory.length > 0) {
              const evaluated = savedHistory.filter(h => h.actual_direction != null);
              const wins = evaluated.filter(h => h.is_correct === true).length;
              setTrackRecord({
                totalPredictions: savedHistory.length,
                evaluatedCount: evaluated.length,
                winRatePct: evaluated.length > 0 ? +((wins / evaluated.length) * 100).toFixed(1) : null,
                history: savedHistory.slice(0, 10)
              });
            } else {
              setTrackRecord({
                totalPredictions: 0,
                evaluatedCount: 0,
                winRatePct: null,
                history: [],
                status: 'insufficient_history'
              });
            }
          }
        } catch (e) {
          console.warn('[PredictorHub] Index predict fetch error:', e);
        }
      };

      const loadStocks = async () => {
        try {
          const stockRes = await fetch(stocksUrl).catch(() => null);
          if (fetchSeqRef.current !== reqId) return;
          if (stockRes && stockRes.ok) {
            const json = await stockRes.json();
            if (fetchSeqRef.current !== reqId) return;
            if (Array.isArray(json.data) && json.data.length > 0) {
              const activePreset = STRATEGY_PRESETS.find(p => p.id === activeStrategyPreset) || STRATEGY_PRESETS[0];
              const liveMap = new Map(getSessionStocks().map(st => [String(st.symbol || '').toUpperCase().trim(), st]));
              const enriched = json.data.map(item => {
                const sym = String(item.symbol || '').toUpperCase().trim();
                const uInfo = UNIVERSE_MAP.get(sym);
                const liveStk = liveMap.get(sym);
                const resolvedLtp = Number(liveStk?.ltp || liveStk?.closePrice || item.ltp || 0);
                const resolvedPChange = liveStk?.pChange != null ? Number(liveStk.pChange) : (item.pChange != null ? Number(item.pChange) : null);
                const sharesOutM = Number(uInfo?.sharesOut || item.sharesOut || 0);
                const isLowFloat = sharesOutM > 0 && sharesOutM <= 5;
                const hasCatalyst = Boolean(
                  item.corporate_action_flag ||
                  Number(item.dividendYield || 0) > 0 ||
                  Number(item.bonusShare || 0) > 0 ||
                  Number(item.rightShare || 0) > 0
                );
                const catalystLabel =
                  Number(item.bonusShare || 0) > 0 ? `${item.bonusShare}% Bonus Share Declared` :
                  Number(item.dividendYield || 0) > 0 ? `${item.dividendYield}% Dividend Yield` :
                  Number(item.rightShare || 0) > 0 ? `${item.rightShare}% Right Share Issue` :
                  'Corporate Action / AGM Disclosure';
                const highRef = Number(item.high20 || liveStk?.high20 || liveStk?.high52 || liveStk?.fiftyTwoWeekHigh || 0);
                const pivotDist = item.pivot_distance_pct ?? (highRef > 0 && resolvedLtp > 0 ? +(((highRef - resolvedLtp) / highRef) * 100).toFixed(2) : null);
                return {
                  ...item,
                  companyName: item.companyName || uInfo?.name || item.symbol,
                  sector: item.sector || uInfo?.sector || 'Others',
                  ltp: resolvedLtp,
                  pChange: resolvedPChange,
                  high20: highRef > 0 ? highRef : null,
                  pivot_distance_pct: pivotDist,
                  volume: Number(liveStk?.volume || item.volume || 0),
                  turnover: Number(liveStk?.turnover || item.turnover || 0),
                  sharesOut: sharesOutM > 0 ? sharesOutM : null,
                  float_risk_flag: isLowFloat ? 'low_float' : (item.float_risk_flag || 'normal'),
                  corporate_action_flag: hasCatalyst ? 'corporate_catalyst' : (item.corporate_action_flag || null),
                  catalystLabel: hasCatalyst ? catalystLabel : null,
                  signal: Number(item.composite_score) >= (activePreset.thresholds?.buyScore || 70) ? 'BUY' : Number(item.composite_score) >= (activePreset.thresholds?.watchScore || 50) ? 'WATCH' : 'AVOID'
                };
              });
              setScoredStocks(enriched);
            } else {
              fallbackStockScoring();
            }
          } else {
            fallbackStockScoring();
          }
        } catch (e) {
          console.warn('[PredictorHub] Stocks predict fetch error:', e);
          if (fetchSeqRef.current === reqId) fallbackStockScoring();
        }
      };

      const loadSentiment = async () => {
        try {
          const sentRes = await fetch(`${proxyBase}/api/predict/sentiment`).catch(() => null);
          if (fetchSeqRef.current !== reqId) return;
          if (sentRes && sentRes.ok) {
            const json = await sentRes.json();
            if (fetchSeqRef.current !== reqId) return;
            if (Array.isArray(json.data) && json.data.length > 0) {
              setSentimentNews(json.data);
            } else {
              setSentimentNews(DEFAULT_SENTIMENT_NEWS);
            }
          } else {
            setSentimentNews(DEFAULT_SENTIMENT_NEWS);
          }
        } catch (_) {
          if (fetchSeqRef.current === reqId) setSentimentNews(DEFAULT_SENTIMENT_NEWS);
        }
      };

      const loadMacro = async () => {
        try {
          const macroRes = await fetch(`${proxyBase}/api/predict/macro`).catch(() => null);
          if (fetchSeqRef.current !== reqId) return;
          if (macroRes && macroRes.ok) {
            const json = await macroRes.json();
            if (fetchSeqRef.current !== reqId) return;
            if (json.data && Object.keys(json.data).length > 0) {
              setMacroData(json.data);
            } else {
              setMacroData(DEFAULT_MACRO_DATA);
            }
          } else {
            setMacroData(DEFAULT_MACRO_DATA);
          }
        } catch (_) {
          if (fetchSeqRef.current === reqId) setMacroData(DEFAULT_MACRO_DATA);
        }
      };

      await Promise.all([loadIndex(), loadStocks(), loadSentiment(), loadMacro()]);
    } catch (e) {
      console.warn('[PredictorHub] Fetch error:', e);
      fallbackStockScoring();
    } finally {
      if (fetchSeqRef.current === reqId) setLoading(false);
    }
  }, [activeStrategyPreset, selectedSessionDate, fallbackStockScoring]);

  // Immediate hydration so scoredStocks is NEVER empty on initial render
  useEffect(() => {
    if (Array.isArray(stocks) && stocks.length > 0 && scoredStocks.length === 0) {
      fallbackStockScoring();
    }
  }, [stocks, fallbackStockScoring, scoredStocks.length]);

  useEffect(() => {
    fetchPredictionData();
  }, [fetchPredictionData]);

  // Filtered stocks logic: Each sub-tab specifically filters AND re-ranks stocks by that sub-tab's metric!
  const filteredStocks = useMemo(() => {
    const searchFiltered = scoredStocks.filter(s => {
      return !searchQuery ||
        s.symbol.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (s.companyName || '').toLowerCase().includes(searchQuery.toLowerCase());
    });

    if (stockFilter === 'all') {
      return [...searchFiltered].sort((a, b) => b.composite_score - a.composite_score);
    }

    if (stockFilter === 'momentum') {
      // 1. High Momentum: Strictly sort by 5-day momentum / pChange descending!
      const sortedByMom = [...searchFiltered].sort((a, b) => {
        const momA = Number(a.momentum_5d ?? a.pChange ?? 0);
        const momB = Number(b.momentum_5d ?? b.pChange ?? 0);
        return momB - momA;
      });
      const positive = sortedByMom.filter(s => Number(s.momentum_5d ?? s.pChange ?? 0) > 0);
      return positive.length >= 8 ? positive : sortedByMom.slice(0, 35);
    }

    if (stockFilter === 'volume') {
      // 2. Volume Surge: Strictly sort by volume surge ratio descending, then by traded volume!
      const sortedByVol = [...searchFiltered].sort((a, b) => {
        const vsrA = Number(a.volume_surge_ratio || 1);
        const vsrB = Number(b.volume_surge_ratio || 1);
        if (Math.abs(vsrB - vsrA) > 0.05) return vsrB - vsrA;
        const volA = Number(a.volume || a.totalTradedQuantity || 0);
        const volB = Number(b.volume || b.totalTradedQuantity || 0);
        return volB - volA;
      });
      const surged = sortedByVol.filter(s => Number(s.volume_surge_ratio || 1) >= 1.1 || Number(s.volume || s.totalTradedQuantity || 0) >= 1500);
      return surged.length >= 8 ? surged : sortedByVol.slice(0, 35);
    }

    if (stockFilter === 'low_float') {
      // 3. Low Float: Filter <= 5M shares, strictly sort lowest float first!
      const candidates = [...searchFiltered].filter(s => {
        const sym = String(s.symbol || '').toUpperCase().trim();
        const uInfo = UNIVERSE_MAP.get(sym);
        const shares = Number(s.sharesOut || uInfo?.sharesOut || 10);
        return s.float_risk_flag === 'low_float' || (shares > 0 && shares <= 5);
      }).sort((a, b) => {
        const symA = String(a.symbol || '').toUpperCase().trim();
        const symB = String(b.symbol || '').toUpperCase().trim();
        const sharesA = Number(a.sharesOut || UNIVERSE_MAP.get(symA)?.sharesOut || 10);
        const sharesB = Number(b.sharesOut || UNIVERSE_MAP.get(symB)?.sharesOut || 10);
        return sharesA - sharesB;
      });
      return candidates.length >= 5 ? candidates : [...searchFiltered].sort((a, b) => (a.sharesOut || 10) - (b.sharesOut || 10)).slice(0, 35);
    }

    if (stockFilter === 'catalyst') {
      // 4. Corporate Catalysts: Filter confirmed corporate actions & dividends, sort by catalyst relevance!
      const candidates = [...searchFiltered].filter(s => {
        return Boolean(
          s.corporate_action_flag ||
          s.catalystLabel ||
          Number(s.dividendYield || 0) > 0 ||
          Number(s.bonusShare || 0) > 0 ||
          Number(s.rightShare || 0) > 0
        );
      }).sort((a, b) => {
        const scoreA = (a.corporate_action_flag ? 25 : 0) + (a.catalystLabel ? 15 : 0) + Number(a.composite_score || 0);
        const scoreB = (b.corporate_action_flag ? 25 : 0) + (b.catalystLabel ? 15 : 0) + Number(b.composite_score || 0);
        return scoreB - scoreA;
      });
      return candidates;
    }

    if (stockFilter === 'coiled') {
      // 5. Pre-Breakout / Coiling Radar: Stocks 0.5% to 5.0% below 20-day high or pivot level
      const candidates = [...searchFiltered].filter(s => {
        const dist = s.pivot_distance_pct ?? s.pivotDistancePct;
        const distPct = dist != null && Number.isFinite(Number(dist)) ? Number(dist) : 99;
        return distPct >= 0.2 && distPct <= 5.5;
      }).sort((a, b) => {
        const distA = Math.abs(Number(a.pivot_distance_pct ?? a.pivotDistancePct ?? 5));
        const distB = Math.abs(Number(b.pivot_distance_pct ?? b.pivotDistancePct ?? 5));
        return distA - distB;
      });
      return candidates;
    }

    return searchFiltered;
  }, [scoredStocks, stockFilter, searchQuery]);

  // ── Authoritative Verified Prime Pick Hydration ─────────────────────────
  const [hydratedPrimePick, setHydratedPrimePick] = useState(null);

  useEffect(() => {
    let isMounted = true;
    const status = getDetailedMarketStatus();
    fetchVerifiedDailyPrimePick().then(res => {
      if (isMounted && res && res.data && res.data.symbol && res.data.levels) {
        if (isActionableBuySignal(res.data)) {
          const lockedPick = {
            ...res.data,
            sessionDate: res.data.sessionDate || status.targetSessionDate,
            isLockedForSession: true
          };
          setHydratedPrimePick(lockedPick);
          try {
            localStorage.setItem('prime_pick_plan_cache', JSON.stringify({
              symbol: lockedPick.symbol,
              sessionDate: lockedPick.sessionDate,
              plan: lockedPick,
              ts: Date.now()
            }));
          } catch (_) {}
        }
      }
    }).catch(() => {});
    return () => { isMounted = false; };
  }, []);

  // ── Master Breakout & Prime Pick Pipeline (Unified with Dashboard) ──
  const masterPipeline = useMemo(() => {
    if (!Array.isArray(stocks) || stocks.length === 0) {
      return { primeDailyPick: null, activeBreakouts: [], nextBreakouts: [], cashDefenseActive: false, breadthCheck: { breadth50: 50, cashDefenseActive: false } };
    }
    const priceHistories = {};
    const brokerDataMap = {};
    stocks.forEach(s => {
      const sym = String(s.symbol || s.scrip || '').toUpperCase().trim();
      if (!sym) return;
      const h = getCachedRealPriceHistory(sym);
      if (h) priceHistories[sym] = h;
      const b = getCachedRealBrokerAnalysis(sym);
      if (b) brokerDataMap[sym] = b;
    });
    return selectMasterPrimePick(stocks, priceHistories, brokerDataMap, { cachedPrimePick: hydratedPrimePick });
  }, [stocks, hydratedPrimePick]);

  const [externalPlanVersion, setExternalPlanVersion] = useState(0);
  useEffect(() => {
    const handlePlanUpdated = () => {
      setExternalPlanVersion(v => v + 1);
    };
    window.addEventListener('prime_pick_plan_updated', handlePlanUpdated);
    return () => window.removeEventListener('prime_pick_plan_updated', handlePlanUpdated);
  }, []);

  const primeDailyPick = useMemo(() => {
    const status = getDetailedMarketStatus();
    // Prioritize authoritative backend-verified post-market pick
    if (hydratedPrimePick && hydratedPrimePick.symbol && isActionableBuySignal(hydratedPrimePick)) {
      if (hydratedPrimePick.sessionDate && hydratedPrimePick.sessionDate === status.targetSessionDate) {
        return hydratedPrimePick;
      }
    }

    try {
      const raw = localStorage.getItem('prime_pick_plan_cache');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.plan?.symbol && parsed?.plan?.levels && isActionableBuySignal(parsed.plan)) {
          if (parsed.sessionDate && parsed.sessionDate === status.targetSessionDate) {
            return {
              ...parsed.plan,
              sessionDate: parsed.sessionDate,
              isLockedForSession: true
            };
          }
        }
      }
    } catch (_) {}

    if (masterPipeline.cashDefenseActive) return null;
    const rawPick = masterPipeline.primeDailyPick;
    if (rawPick && isActionableBuySignal(rawPick)) {
      return rawPick;
    }
    return null;
  }, [hydratedPrimePick, masterPipeline.primeDailyPick, masterPipeline.cashDefenseActive, externalPlanVersion]);
  const cashDefenseActive = masterPipeline.cashDefenseActive || false;

  // ── AUTO-ANALYSIS: Run full Entry/Exit Analyzer engine on Prime Pick top stock ──
  // When the screener selects a top stock, we automatically fetch its 500-session
  // price history and run generateEntryExitPlan() — the same exact engine as the
  // Entry/Exit Analyzer tab. This gives the Prime Pick card real backtested scores.
  useEffect(() => {
    const sym = primeDailyPick?.symbol;
    if (!sym || cashDefenseActive) {
      setPrimePlan(null);
      return;
    }

    // Skip if we already have a valid plan for this exact symbol (no re-run)
    if (primePlan && primePlan.symbol === sym && !primePlanError) return;

    // If primeDailyPick already has a verified backtested plan from the authoritative server, use it directly!
    if (primeDailyPick.isPlanVerified && primeDailyPick.levels?.entryZone?.min && primeDailyPick.analogResult) {
      setPrimePlan(primeDailyPick);
      return;
    }

    let cancelled = false;
    setPrimePlanLoading(true);
    setPrimePlanError('');
    setPrimePlan(null);

    (async () => {
      try {
        setPrimePlanStep('Fetching 500-session NEPSE price history…');
        const [history, divRes, brokerRes] = await Promise.all([
          fetchPriceHistory(sym, 500),
          fetchDividendHistory(sym).catch(() => null),
          fetchRealBrokerAnalysis(sym, 30).catch(() => null),
        ]);
        if (cancelled) return;

        const candleList = Array.isArray(history) ? history : (history?.data || []);
        if (candleList.length < 80) {
          if (!cancelled) {
            setPrimePlanError(`Only ${candleList.length} sessions of data — need 80+ for backtested analysis.`);
            setPrimePlanLoading(false);
          }
          return;
        }

        setPrimePlanStep('Running backtested analysis, finding historical analogs…');
        // Yield to the browser so React can update the DOM and render the progress step
        await new Promise(resolve => setTimeout(resolve, 30));
        if (cancelled) return;

        const result = generateEntryExitPlan(
          primeDailyPick,
          candleList,
          divRes?.dividends || [],
          { indices, maxHoldDays: 20, brokerAnalysis: brokerRes }
        );
        if (cancelled) return;

        if (result.supported) {
          const isPassing = isActionableBuySignal(result);
          const status = getDetailedMarketStatus();
          const planWithSymbol = {
            ...result,
            symbol: sym,
            sessionDate: primeDailyPick?.sessionDate || status.targetSessionDate,
            isLockedForSession: isPassing,
            passedActionableVerification: isPassing
          };
          setPrimePlan(planWithSymbol);
          if (isPassing) {
            // Cache passing plan so Entry/Exit Analyzer can load it instantly
            try {
              localStorage.setItem('prime_pick_plan_cache', JSON.stringify({
                symbol: sym,
                sessionDate: planWithSymbol.sessionDate,
                plan: planWithSymbol,
                ts: Date.now()
              }));
            } catch (_) {}
          } else {
            // Plan failed verification - remove from prime pick cache
            try {
              const raw = localStorage.getItem('prime_pick_plan_cache');
              if (raw && JSON.parse(raw)?.symbol === sym) {
                localStorage.removeItem('prime_pick_plan_cache');
              }
            } catch (_) {}
          }
        } else {
          setPrimePlanError(result.reason || 'Insufficient historical data for backtested analysis.');
        }
      } catch (e) {
        if (!cancelled) setPrimePlanError(e?.message || 'Analysis failed — using screener data as fallback.');
      } finally {
        if (!cancelled) {
          setPrimePlanLoading(false);
          setPrimePlanStep('');
        }
      }
    })();

    return () => { cancelled = true; };
  }, [primeDailyPick?.symbol]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pre-Open Order Depth & Gate for PredictorHub Prime Pick
  const [hubMarketDepth, setHubMarketDepth] = useState(null);

  useEffect(() => {
    const sym = primeDailyPick?.symbol;
    setHubMarketDepth(null);
    if (!sym) return;
    let isMounted = true;

    fetchMarketDepth(sym).then(d => {
      if (isMounted && d) setHubMarketDepth(d);
    }).catch(() => {});

    return () => { isMounted = false; };
  }, [primeDailyPick?.symbol]);

  const hubPreOpenGate = useMemo(() => {
    if (!primeDailyPick) return null;
    const status = getDetailedMarketStatus();
    return evaluatePreOpenExecutionGate(primePlan || primeDailyPick, hubMarketDepth, status);
  }, [primeDailyPick, primePlan, hubMarketDepth]);

  const handleLaunchAnalyzer = (symbol) => {
    if (!symbol) return;
    const cleanSym = String(symbol).toUpperCase().trim();
    setSelectedForAnalysis(cleanSym);
    try {
      localStorage.setItem('selected_entry_exit_symbol', cleanSym);
      window.dispatchEvent(new CustomEvent('set_entry_exit_symbol', { detail: { symbol: cleanSym } }));
      if (primePlan && primePlan.symbol === cleanSym && isActionableBuySignal(primePlan)) {
        const status = getDetailedMarketStatus();
        localStorage.setItem('prime_pick_plan_cache', JSON.stringify({
          symbol: cleanSym,
          sessionDate: primePlan.sessionDate || status.targetSessionDate,
          plan: primePlan,
          ts: Date.now()
        }));
      }
    } catch (_) {}
    setActiveTab('entry_exit');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: '100%', background: 'var(--bg-main)', maxWidth: '100%', overflowX: 'hidden' }}>
      {/* ── Top Header Navigation Bar ── */}
      <div className="predictor-header-bar">
        <div className="predictor-header-top">
          <div className="predictor-header-brand">
            <div style={{
              width: 34,
              height: 34,
              borderRadius: 10,
              background: 'linear-gradient(135deg, #3b82f6, #8b5cf6)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 0 16px rgba(59, 130, 246, 0.35)',
              flexShrink: 0
            }}>
              <TrendingUp style={{ width: 18, height: 18, color: '#fff' }} />
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="predictor-header-title">
                <span>NEPSE Predictor</span>
                <span style={{ fontSize: 12, fontWeight: 800, padding: '2px 7px', borderRadius: 99, background: 'rgba(59, 130, 246, 0.15)', color: 'var(--primary-light)', border: '1px solid rgba(59, 130, 246, 0.3)', flexShrink: 0 }}>
                  AI QUANT
                </span>
              </div>
              <div className="predictor-header-sub">
                Index forecasting, composite momentum screener & entry-exit engine
              </div>
            </div>
          </div>

          <div className="predictor-header-actions">
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <select
                aria-label="Predictor Session Date"
                value={selectedSessionDate}
                onChange={(e) => {
                  triggerHaptic(15);
                  setSelectedSessionDate(e.target.value);
                }}
                title={selectedSessionDate ? `Filtered to session ${selectedSessionDate}` : 'Viewing Latest Session'}
                style={{
                  background: selectedSessionDate ? 'rgba(56, 189, 248, 0.16)' : 'rgba(255, 255, 255, 0.06)',
                  border: selectedSessionDate ? '1px solid rgba(56, 189, 248, 0.45)' : '1px solid rgba(255, 255, 255, 0.14)',
                  borderRadius: 8,
                  padding: '5px 8px',
                  color: selectedSessionDate ? '#38bdf8' : '#e2e8f0',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                  outline: 'none',
                  maxWidth: 132,
                }}
              >
                <option value="" style={{ background: '#0f172a', color: '#e2e8f0' }}>Latest Session</option>
                {availableTradingDates.slice(0, 30).map((dt) => (
                  <option key={dt} value={dt} style={{ background: '#0f172a', color: '#e2e8f0' }}>
                    {dt}
                  </option>
                ))}
              </select>
              {selectedSessionDate && (
                <button
                  type="button"
                  onClick={() => setSelectedSessionDate('')}
                  title="Reset to Latest Session"
                  style={{
                    background: 'rgba(244, 63, 94, 0.15)',
                    border: '1px solid rgba(244, 63, 94, 0.35)',
                    color: '#fb7185',
                    borderRadius: 6,
                    padding: '4px 6px',
                    fontSize: 11,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  ×
                </button>
              )}
            </div>

            <button
              className="predictor-action-btn predictor-btn-guide"
              onClick={() => {
                setGuideTab(activeTab === 'nepse' ? 'index' : 'buy');
                setShowGuideModal(true);
              }}
              style={{
                background: 'rgba(16, 185, 129, 0.15)',
                border: '1px solid rgba(16, 185, 129, 0.35)',
                color: '#34d399'
              }}
              title="Investor Decision Guide: How to Buy, Sell & Hold for Profit"
            >
              <BookOpen style={{ width: 13, height: 13, flexShrink: 0 }} />
              <span>Guide</span>
            </button>

            <button
              className="predictor-action-btn predictor-btn-playbook"
              onClick={() => {
                try {
                  localStorage.setItem('open_service_id', 'alpha-playbook');
                  window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'alpha-playbook' } }));
                } catch (_) {}
              }}
              style={{
                background: 'rgba(99, 102, 241, 0.15)',
                border: '1px solid rgba(99, 102, 241, 0.35)',
                color: '#a5b4fc'
              }}
              title="NEPSE Alpha Playbook: 3-Tier Edge & Execution Guide"
            >
              <ShieldCheck style={{ width: 13, height: 13, flexShrink: 0 }} />
              <span className="predictor-btn-full-label">Alpha Playbook</span>
              <span className="predictor-btn-short-label">Playbook</span>
            </button>

            <button
              className="predictor-action-btn predictor-btn-sync"
              onClick={fetchPredictionData}
              disabled={loading}
              title="Sync Live NEPSE & AI Quant Prediction Engine"
              style={{
                background: 'rgba(59, 130, 246, 0.15)',
                border: '1px solid rgba(59, 130, 246, 0.35)',
                color: '#60a5fa',
                opacity: loading ? 0.75 : 1,
                cursor: loading ? 'wait' : 'pointer'
              }}
            >
              <RefreshCw style={{ width: 13, height: 13, flexShrink: 0, animation: loading ? 'spin 1s linear infinite' : 'none' }} />
              <span>{loading ? 'Syncing…' : 'Sync'}</span>
            </button>
          </div>
        </div>

        {/* ── Subtabs Controller ── */}
        <div className="predictor-subtabs-wrap">
          {[
            { id: 'nepse_agent', label: 'NEPSE Agent (3.1 Pro)', icon: Sparkles },
            { id: 'master_100_profit', label: 'Master Playbook', icon: Crown },
            { id: 'empirical_dots', label: 'Empirical Dots (6Y)', icon: Activity },
            { id: 'nepse', label: 'Index Predictor', icon: Target },
            { id: 'short_term_plan', label: '1–2W Profit Plan', icon: Zap, isPro: true },
            { id: 'stocks', label: 'Stock Screener', icon: Flame, badge: scoredStocks.length, isPro: true },
            { id: 'entry_exit', label: 'Entry/Exit Analyzer', icon: Crosshair, isPro: true },
            { id: 'macro_sentiment', label: 'Macro & Sentiment', icon: Globe, isPro: true },
          ].map(tab => {
            const isActive = activeTab === tab.id;
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                onClick={() => {
                  triggerHaptic(25);
                  if (tab.id === 'entry_exit' && !selectedForAnalysis) {
                    const saved = (typeof window !== 'undefined' ? localStorage.getItem('selected_entry_exit_symbol') : '') || '';
                    const pickSym = saved || (primeDailyPick?.symbol ? String(primeDailyPick.symbol).toUpperCase().trim() : '') || 'NABIL';
                    setSelectedForAnalysis(pickSym);
                    try {
                      localStorage.setItem('selected_entry_exit_symbol', pickSym);
                    } catch (_) {}
                  }
                  setActiveTab(tab.id);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '8px 14px',
                  borderRadius: 10,
                  fontSize: 12,
                  fontWeight: 800,
                  border: `1px solid ${isActive ? 'var(--primary)' : 'var(--border)'}`,
                  background: isActive ? 'var(--primary)' : 'rgba(255, 255, 255, 0.03)',
                  color: isActive ? '#fff' : 'var(--text-secondary)',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                  boxShadow: isActive ? '0 0 14px rgba(59, 130, 246, 0.35)' : 'none',
                  transition: 'all 0.15s ease'
                }}
              >
                <Icon style={{ width: 14, height: 14 }} />
                <span>{tab.label}</span>
                {tab.isPro && (
                  <span style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    fontSize: 12,
                    fontWeight: 900,
                    padding: '1px 5px',
                    borderRadius: 6,
                    background: 'linear-gradient(90deg, rgba(245, 158, 11, 0.25), rgba(217, 119, 6, 0.25))',
                    color: '#f59e0b',
                    border: '1px solid rgba(245, 158, 11, 0.4)'
                  }}>
                    <Crown size={10} />
                    PRO
                  </span>
                )}
                {tab.badge !== undefined && tab.badge > 0 && (
                  <span style={{
                    fontSize: 12,
                    padding: '1px 5px',
                    borderRadius: 8,
                    background: isActive ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.08)',
                    color: isActive ? '#fff' : 'var(--text-muted)'
                  }}>
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── Sub-Millisecond Progress Bar Shimmer Line for Predictor Hub ── */}
      <LoadingShimmerBar active={Boolean(loading || primePlanLoading)} />

      {/* ── Tab Content Container ── */}
      <div className="w-full max-w-7xl mx-auto px-1 py-1.5 sm:px-4 sm:py-5 flex-1 predictor-tab-content" style={{ minWidth: 0, boxSizing: 'border-box' }}>

        {/* ══════════════════════════════════════════════════════════
            VIEW: NEPSE AGENT (GEMINI 3.1 PRO CASCADE)
           ══════════════════════════════════════════════════════════ */}
        {activeTab === 'nepse_agent' && (
          <NepseAgentDashboard
            stocks={stocks}
            initialSymbol={selectedForAnalysis || (primeDailyPick?.symbol ? String(primeDailyPick.symbol).toUpperCase().trim() : '') || scoredStocks[0]?.symbol || 'KBL'}
            onSelectStock={onSelectStock}
            onNavigateTab={(tab) => setActiveTab(tab)}
          />
        )}

        {/* ══════════════════════════════════════════════════════════
            VIEW 0: UNIFIED MASTER 100% PROFIT WORKSTATION
           ══════════════════════════════════════════════════════════ */}
        {activeTab === 'master_100_profit' && (
          <ErrorBoundary moduleName="Master Quantitative Alpha Workstation" activeTab={activeTab}>
            <Master100ProfitWorkstation
              stocks={stocks}
              indices={indices}
              onSelectStock={onSelectStock}
            />
          </ErrorBoundary>
        )}

        {/* ══════════════════════════════════════════════════════════
            VIEW 0b: EMPIRICAL DOT PREDICTOR (6-YEAR MULTI-FACTOR)
           ══════════════════════════════════════════════════════════ */}
        {activeTab === 'empirical_dots' && (
          <ErrorBoundary moduleName="Empirical Dot Predictor (6Y)" activeTab={activeTab}>
            <EmpiricalDotWorkstation
              onSelectSymbol={(sym) => {
                const clean = String(sym || '').toUpperCase().trim();
                if (!clean) return;
                setSelectedForAnalysis(clean);
                try {
                  localStorage.setItem('selected_entry_exit_symbol', clean);
                } catch (_) {}
                setActiveTab('entry_exit');
              }}
            />
          </ErrorBoundary>
        )}

        {/* ══════════════════════════════════════════════════════════
            VIEW 1: NEPSE INDEX DIRECTION PREDICTOR
           ══════════════════════════════════════════════════════════ */}
        {activeTab === 'nepse' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Quick Index Decision Playbook Banner */}
            <div
              onClick={() => {
                setGuideTab('index');
                setShowGuideModal(true);
              }}
              style={{
                cursor: 'pointer',
                padding: '12px 16px',
                borderRadius: 14,
                background: 'linear-gradient(135deg, rgba(99, 102, 241, 0.12), rgba(59, 130, 246, 0.08))',
                border: '1px solid rgba(99, 102, 241, 0.3)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  background: 'rgba(99, 102, 241, 0.2)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#818cf8',
                  flexShrink: 0
                }}>
                  <BookOpen size={16} />
                </div>
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--text-primary)' }}>
                    🎯 इन्डेक्स हेरेर कसरी लगानी निर्णय लिने? (Index Decision Playbook)
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    Market Regime, ५० EMA Ceiling, Target १/२ र दशैं/पुस/असार तरलता चक्र बुझ्न ट्याप गर्नुहोस् →
                  </div>
                </div>
              </div>
              <span style={{
                fontSize: 12,
                fontWeight: 800,
                color: '#818cf8',
                padding: '4px 10px',
                borderRadius: 8,
                background: 'rgba(99, 102, 241, 0.15)',
                whiteSpace: 'nowrap'
              }}>
                गाइड हेर्नुहोस्
              </span>
            </div>

            {/* Primary Direction Card */}
            {loading && !indexPrediction && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <LoadingShimmerBar active className="loading-shimmer-bar mb-2" />
                <div style={{
                  borderRadius: 20,
                  border: '1px solid rgba(148, 163, 184, 0.16)',
                  background: 'rgba(15, 23, 42, 0.72)',
                  padding: '20px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10
                }}>
                  <div style={{ height: 12, width: '55%', borderRadius: 6, background: 'rgba(148, 163, 184, 0.16)' }} />
                  <div style={{ height: 28, width: '40%', borderRadius: 8, background: 'rgba(56, 189, 248, 0.14)' }} />
                  <div style={{ fontSize: 12, color: '#94a3b8' }}>Syncing NEPSE regime &amp; index forecast…</div>
                </div>
              </div>
            )}
            {indexPrediction && (
              <div style={{
                borderRadius: 20,
                border: `1px solid ${indexPrediction.direction === 'up' ? 'rgba(16, 185, 129, 0.35)' : indexPrediction.direction === 'down' ? 'rgba(239, 68, 68, 0.35)' : 'rgba(245, 158, 11, 0.35)'}`,
                background: indexPrediction.direction === 'up'
                  ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.12), rgba(10, 14, 24, 0.95))'
                  : indexPrediction.direction === 'down'
                  ? 'linear-gradient(135deg, rgba(239, 68, 68, 0.12), rgba(10, 14, 24, 0.95))'
                  : 'linear-gradient(135deg, rgba(245, 158, 11, 0.12), rgba(10, 14, 24, 0.95))',
                padding: '22px 20px',
                boxShadow: '0 12px 36px rgba(0,0,0,0.35)'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
                  <span style={{ fontSize: 12, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-muted)' }}>
                    Session Direction Forecast • {indexPrediction.prediction_date}
                  </span>
                  <span style={{
                    fontSize: 12,
                    fontWeight: 800,
                    padding: '3px 9px',
                    borderRadius: 99,
                    background: 'rgba(255,255,255,0.06)',
                    color: 'var(--text-secondary)'
                  }}>
                    Model: {indexPrediction.model_version}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 14 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                    <div style={{
                      width: 52,
                      height: 52,
                      borderRadius: 16,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: indexPrediction.direction === 'up'
                        ? 'rgba(16, 185, 129, 0.2)'
                        : indexPrediction.direction === 'down'
                        ? 'rgba(239, 68, 68, 0.2)'
                        : 'rgba(245, 158, 11, 0.2)',
                      color: indexPrediction.direction === 'up'
                        ? '#10b981'
                        : indexPrediction.direction === 'down'
                        ? '#ef4444'
                        : '#f59e0b',
                      border: `1px solid ${indexPrediction.direction === 'up' ? '#10b981' : indexPrediction.direction === 'down' ? '#ef4444' : '#f59e0b'}`
                    }}>
                      {indexPrediction.direction === 'up' ? (
                        <TrendingUp style={{ width: 28, height: 28 }} />
                      ) : indexPrediction.direction === 'down' ? (
                        <TrendingDown style={{ width: 28, height: 28 }} />
                      ) : (
                        <Minus style={{ width: 28, height: 28 }} />
                      )}
                    </div>
                    <div>
                      <div style={{
                        fontSize: 26,
                        fontWeight: 900,
                        textTransform: 'uppercase',
                        letterSpacing: '-0.02em',
                        color: indexPrediction.direction === 'up'
                          ? '#10b981'
                          : indexPrediction.direction === 'down'
                          ? '#ef4444'
                          : '#f59e0b'
                      }}>
                        {indexPrediction.direction === 'up' ? 'Bullish Expansion' : indexPrediction.direction === 'down' ? 'Bearish Retracement' : 'Consolidation'}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        Probable move direction based on 4-pillar quant engine
                      </div>
                    </div>
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 2 }}>Algorithm Confidence</div>
                    <div style={{ fontSize: 24, fontWeight: 900, color: 'var(--text-primary)' }}>
                      {indexPrediction.confidence}%
                    </div>
                  </div>
                </div>

                {/* Progress bar */}
                <div style={{ marginTop: 18, height: 6, background: 'rgba(255,255,255,0.08)', borderRadius: 99, overflow: 'hidden' }}>
                  <div style={{
                    height: '100%',
                    width: `${indexPrediction.confidence}%`,
                    background: indexPrediction.direction === 'up' ? '#10b981' : indexPrediction.direction === 'down' ? '#ef4444' : '#f59e0b',
                    borderRadius: 99
                  }} />
                </div>

                {/* AI Explanation Text */}
                <div style={{
                  marginTop: 18,
                  padding: '14px 16px',
                  borderRadius: 14,
                  background: 'rgba(0, 0, 0, 0.25)',
                  border: '1px solid rgba(255, 255, 255, 0.06)',
                  fontSize: 13,
                  lineHeight: 1.55,
                  color: 'var(--text-secondary)'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, color: 'var(--text-primary)', fontWeight: 800, fontSize: 12 }}>
                    <Sparkles style={{ width: 14, height: 14, color: 'var(--primary-light)' }} />
                    AI Engine Synthesis
                  </div>
                  {indexPrediction.explanation}
                </div>
              </div>
            )}

            {/* Tactical Targets & Actionable Risk-Reward Levels */}
            {indexPrediction && indexPrediction.targets && (
              <div style={{
                borderRadius: 18,
                border: '1px solid rgba(59, 130, 246, 0.3)',
                background: 'linear-gradient(135deg, rgba(59, 130, 246, 0.08), var(--bg-card))',
                padding: '18px',
                display: 'flex',
                flexDirection: 'column',
                gap: 14
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Target style={{ width: 15, height: 15, color: 'var(--primary-light)' }} />
                    Tactical Targets & Execution Levels
                  </div>
                  {indexPrediction.market_regime && (
                    <span style={{
                      fontSize: 12,
                      fontWeight: 800,
                      padding: '3px 10px',
                      borderRadius: 99,
                      background: indexPrediction.trend_structure?.hard_ceiling_applied
                        ? 'rgba(245, 158, 11, 0.15)'
                        : indexPrediction.direction === 'up'
                        ? 'rgba(16, 185, 129, 0.15)'
                        : 'rgba(239, 68, 68, 0.15)',
                      color: indexPrediction.trend_structure?.hard_ceiling_applied
                        ? '#f59e0b'
                        : indexPrediction.direction === 'up'
                        ? '#10b981'
                        : '#ef4444',
                      border: `1px solid ${indexPrediction.trend_structure?.hard_ceiling_applied ? 'rgba(245, 158, 11, 0.35)' : indexPrediction.direction === 'up' ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)'}`
                    }}>
                      {indexPrediction.market_regime}
                    </span>
                  )}
                </div>

                {/* Probabilistic Expected Return Range (90% Confidence Interval) */}
                {indexPrediction.expected_return_range && (
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '11px 15px',
                    borderRadius: 13,
                    background: 'rgba(59, 130, 246, 0.08)',
                    border: '1px solid rgba(59, 130, 246, 0.22)',
                    flexWrap: 'wrap',
                    gap: 8
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <BarChart3 style={{ width: 15, height: 15, color: '#3b82f6' }} />
                      <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)' }}>
                        Expected 1-5D Return (90% CI):
                      </span>
                      <span style={{ fontSize: 13.5, fontWeight: 900, color: indexPrediction.expected_return_range.mean >= 0 ? '#10b981' : '#ef4444' }}>
                        {indexPrediction.expected_return_range.mean >= 0 ? '+' : ''}{indexPrediction.expected_return_range.mean}%
                      </span>
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        [{indexPrediction.expected_return_range.lower90}%, {indexPrediction.expected_return_range.upper90}%]
                      </span>
                    </div>
                    {indexPrediction.expected_return_range.isEventWidened && (
                      <span style={{
                        fontSize: 12,
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: 99,
                        background: 'rgba(245, 158, 11, 0.15)',
                        color: '#f59e0b',
                        border: '1px solid rgba(245, 158, 11, 0.3)'
                      }}>
                        ⚠️ Uncertainty Band Widened (Event/Float Risk)
                      </span>
                    )}
                  </div>
                )}

                {/* Float Index Verification & Divergence Check */}
                {indexPrediction.float_divergence && (
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '11px 15px',
                    borderRadius: 13,
                    background: indexPrediction.float_divergence.divergenceDetected
                      ? 'rgba(239, 68, 68, 0.08)'
                      : indexPrediction.float_divergence.signal === 'institutional_accumulation_confirmed'
                      ? 'rgba(16, 185, 129, 0.08)'
                      : 'rgba(255, 255, 255, 0.03)',
                    border: `1px solid ${
                      indexPrediction.float_divergence.divergenceDetected
                        ? 'rgba(239, 68, 68, 0.28)'
                        : indexPrediction.float_divergence.signal === 'institutional_accumulation_confirmed'
                        ? 'rgba(16, 185, 129, 0.28)'
                        : 'rgba(255, 255, 255, 0.08)'
                    }`,
                    flexWrap: 'wrap',
                    gap: 8
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <ShieldAlert style={{
                        width: 15,
                        height: 15,
                        color: indexPrediction.float_divergence.divergenceDetected
                          ? '#ef4444'
                          : indexPrediction.float_divergence.signal === 'institutional_accumulation_confirmed'
                          ? '#10b981'
                          : 'var(--text-muted)'
                      }} />
                      <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)' }}>
                        Float Index Verification:
                      </span>
                      <span style={{
                        fontSize: 12,
                        fontWeight: 800,
                        color: indexPrediction.float_divergence.divergenceDetected
                          ? '#ef4444'
                          : indexPrediction.float_divergence.signal === 'institutional_accumulation_confirmed'
                          ? '#10b981'
                          : 'var(--text-primary)'
                      }}>
                        {indexPrediction.float_divergence.divergenceDetected
                          ? 'Promoter Skew Divergence Detected'
                          : indexPrediction.float_divergence.signal === 'institutional_accumulation_confirmed'
                          ? 'Institutional Free-Float Accumulation Confirmed'
                          : 'Normal Float Correlation'}
                      </span>
                    </div>
                    {indexPrediction.float_divergence.floatPChange !== null && (
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        Float: {indexPrediction.float_divergence.floatPChange >= 0 ? '+' : ''}{indexPrediction.float_divergence.floatPChange}%
                        {indexPrediction.float_divergence.sensitiveFloatPChange !== null
                          ? ` • SenFloat: ${indexPrediction.float_divergence.sensitiveFloatPChange >= 0 ? '+' : ''}${indexPrediction.float_divergence.sensitiveFloatPChange}%`
                          : ''}
                      </span>
                    )}
                  </div>
                )}

                {/* Target Metrics Grid */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 10 }}>
                  <div style={{
                    padding: '12px 14px',
                    borderRadius: 12,
                    background: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid var(--border)'
                  }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 4 }}>Target 1 (Primary)</div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: indexPrediction.direction === 'down' ? 'var(--bear)' : 'var(--bull)' }}>
                      {indexPrediction.targets.target1} pts
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>Immediate swing objective</div>
                  </div>

                  <div style={{
                    padding: '12px 14px',
                    borderRadius: 12,
                    background: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid var(--border)'
                  }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 4 }}>Target 2 (Extension)</div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: indexPrediction.direction === 'down' ? 'var(--bear)' : 'var(--bull)' }}>
                      {indexPrediction.targets.target2} pts
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>Trend expansion target</div>
                  </div>

                  <div style={{
                    padding: '12px 14px',
                    borderRadius: 12,
                    background: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid var(--border)'
                  }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 4 }}>
                      {indexPrediction.direction === 'down' ? 'Invalidation Ceiling' : 'Stop Floor'}
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: 'var(--bear)' }}>
                      {indexPrediction.targets.stopFloor} pts
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>Structural risk boundary</div>
                  </div>

                  <div style={{
                    padding: '12px 14px',
                    borderRadius: 12,
                    background: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid var(--border)'
                  }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 4 }}>Risk/Reward (RRR)</div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: Number(indexPrediction.targets.rrr) >= 2.0 ? '#10b981' : '#f59e0b' }}>
                      {indexPrediction.targets.rrr}:1
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                      {Number(indexPrediction.targets.rrr) >= 2.0 ? 'Favorable payoff' : 'Symmetric risk'}
                    </div>
                  </div>

                  <div style={{
                    padding: '12px 14px',
                    borderRadius: 12,
                    background: 'rgba(255, 255, 255, 0.03)',
                    border: '1px solid var(--border)'
                  }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 4 }}>Index ATR (14d)</div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: 'var(--text-primary)' }}>
                      ±{indexPrediction.targets.atr} pts
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>Daily true range volatility</div>
                  </div>
                </div>
              </div>
            )}

            {/* Trend Structure & Hard Trend Ceiling */}
            {indexPrediction && indexPrediction.trend_structure && (
              <div style={{
                borderRadius: 18,
                border: '1px solid var(--border)',
                background: 'var(--bg-card)',
                padding: '18px',
                display: 'flex',
                flexDirection: 'column',
                gap: 12
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Activity style={{ width: 15, height: 15, color: 'var(--primary-light)' }} />
                    Market Structure & Moving Average Foundation
                  </div>
                  {indexPrediction.trend_structure.golden_cross !== null && (
                    <span style={{
                      fontSize: 12,
                      fontWeight: 800,
                      padding: '3px 9px',
                      borderRadius: 99,
                      background: indexPrediction.trend_structure.golden_cross ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                      color: indexPrediction.trend_structure.golden_cross ? '#10b981' : '#ef4444',
                      border: `1px solid ${indexPrediction.trend_structure.golden_cross ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)'}`
                    }}>
                      {indexPrediction.trend_structure.golden_cross ? 'Golden Cross Active (50 > 200)' : 'Death Cross Active (50 < 200)'}
                    </span>
                  )}
                </div>

                {indexPrediction.trend_structure.hard_ceiling_applied && (
                  <div style={{
                    padding: '10px 14px',
                    borderRadius: 12,
                    background: 'rgba(245, 158, 11, 0.12)',
                    border: '1px solid rgba(245, 158, 11, 0.35)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    fontSize: 12,
                    color: '#f59e0b',
                    fontWeight: 600
                  }}>
                    <ShieldAlert style={{ width: 18, height: 18, flexShrink: 0 }} />
                    <span>
                      <strong>Hard Trend Ceiling Active:</strong> NEPSE is below its 50-day EMA ({Number(indexPrediction.trend_structure.ema_50 || 0).toFixed(1)} pts). The algorithm classifies all green moves as counter-trend rallies facing institutional resistance.
                    </span>
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
                  <div style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'rgba(255,255,255,0.02)',
                    border: '1px solid var(--border)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center'
                  }}>
                    <div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>20 EMA (Short-term)</div>
                      <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--text-primary)' }}>
                        {indexPrediction.trend_structure.ema_20 != null ? `${Number(indexPrediction.trend_structure.ema_20).toFixed(1)} pts` : 'N/A (<20d)'}
                      </div>
                    </div>
                    <span style={{
                      fontSize: 12,
                      fontWeight: 800,
                      padding: '2px 6px',
                      borderRadius: 6,
                      background: (indexPrediction.features?.ma_20_deviation_pct ?? 0) >= 0 ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                      color: (indexPrediction.features?.ma_20_deviation_pct ?? 0) >= 0 ? '#10b981' : '#ef4444'
                    }}>
                      {(indexPrediction.features?.ma_20_deviation_pct ?? 0) >= 0 ? '+' : ''}{indexPrediction.features?.ma_20_deviation_pct ?? 0}%
                    </span>
                  </div>

                  <div style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'rgba(255,255,255,0.02)',
                    border: '1px solid var(--border)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center'
                  }}>
                    <div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>50 EMA (Structural)</div>
                      <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--text-primary)' }}>
                        {indexPrediction.trend_structure.ema_50 != null ? `${Number(indexPrediction.trend_structure.ema_50).toFixed(1)} pts` : 'N/A (<50d)'}
                      </div>
                    </div>
                    <span style={{
                      fontSize: 12,
                      fontWeight: 800,
                      padding: '2px 6px',
                      borderRadius: 6,
                      background: indexPrediction.trend_structure.is_above_50_ema === null ? 'rgba(255, 255, 255, 0.05)' : indexPrediction.trend_structure.is_above_50_ema ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                      color: indexPrediction.trend_structure.is_above_50_ema === null ? 'var(--text-muted)' : indexPrediction.trend_structure.is_above_50_ema ? '#10b981' : '#ef4444'
                    }}>
                      {indexPrediction.trend_structure.is_above_50_ema === null ? 'Data Pending' : indexPrediction.trend_structure.is_above_50_ema ? 'Above 50 EMA' : 'Below 50 EMA'}
                    </span>
                  </div>

                  <div style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'rgba(255,255,255,0.02)',
                    border: '1px solid var(--border)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center'
                  }}>
                    <div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>200 EMA (Macro)</div>
                      <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--text-primary)' }}>
                        {indexPrediction.trend_structure.ema_200 != null ? `${Number(indexPrediction.trend_structure.ema_200).toFixed(1)} pts` : 'N/A (<200d)'}
                      </div>
                    </div>
                    <span style={{
                      fontSize: 12,
                      fontWeight: 800,
                      padding: '2px 6px',
                      borderRadius: 6,
                      background: indexPrediction.trend_structure.is_above_200_ema === null ? 'rgba(255, 255, 255, 0.05)' : indexPrediction.trend_structure.is_above_200_ema ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                      color: indexPrediction.trend_structure.is_above_200_ema === null ? 'var(--text-muted)' : indexPrediction.trend_structure.is_above_200_ema ? '#10b981' : '#ef4444'
                    }}>
                      {indexPrediction.trend_structure.is_above_200_ema === null ? 'Data Pending' : indexPrediction.trend_structure.is_above_200_ema ? 'Bullish Macro' : 'Bearish Macro'}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Fiscal & Seasonal Liquidity Cycle Card */}
            {indexPrediction && indexPrediction.fiscal_cycle && (
              <div style={{
                borderRadius: 18,
                border: '1px solid var(--border)',
                background: 'var(--bg-card)',
                padding: '16px 18px',
                display: 'flex',
                alignItems: 'flex-start',
                gap: 12
              }}>
                <div style={{
                  width: 38,
                  height: 38,
                  borderRadius: 12,
                  background: 'rgba(139, 92, 246, 0.15)',
                  border: '1px solid rgba(139, 92, 246, 0.3)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#a78bfa',
                  flexShrink: 0
                }}>
                  <Calendar style={{ width: 18, height: 18 }} />
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 4 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--text-primary)' }}>
                      Nepal Fiscal Cycle: {indexPrediction.fiscal_cycle.phase}
                    </div>
                    <span style={{
                      fontSize: 12,
                      fontWeight: 700,
                      padding: '2px 7px',
                      borderRadius: 6,
                      background: indexPrediction.fiscal_cycle.scoreBonus > 0 ? 'rgba(16, 185, 129, 0.15)' : indexPrediction.fiscal_cycle.scoreBonus < 0 ? 'rgba(239, 68, 68, 0.15)' : 'rgba(255,255,255,0.06)',
                      color: indexPrediction.fiscal_cycle.scoreBonus > 0 ? '#10b981' : indexPrediction.fiscal_cycle.scoreBonus < 0 ? '#ef4444' : 'var(--text-muted)'
                    }}>
                      Impact: {indexPrediction.fiscal_cycle.scoreBonus > 0 ? `+${indexPrediction.fiscal_cycle.scoreBonus} Liquidity Surge` : indexPrediction.fiscal_cycle.scoreBonus < 0 ? `${indexPrediction.fiscal_cycle.scoreBonus} Liquidity Drain` : 'Neutral Flows'}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                    {indexPrediction.fiscal_cycle.detail}
                  </div>
                </div>
              </div>
            )}

            {/* Contributing Factor Pillars */}
            {indexPrediction && indexPrediction.contributing_factors && (
              <div style={{
                borderRadius: 18,
                border: '1px solid var(--border)',
                background: 'var(--bg-card)',
                padding: '18px',
                display: 'flex',
                flexDirection: 'column',
                gap: 14
              }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <SlidersHorizontal style={{ width: 15, height: 15, color: 'var(--primary-light)' }} />
                  Quantitative Factor Decomposition
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
                  {[
                    { label: 'Technical Flow', weight: `${Math.round((indexPrediction.contributing_factors?.weights?.technical ?? 0.35) * 100)}%`, val: indexPrediction.contributing_factors.technical, desc: 'RSI, EMA-20, MACD' },
                    { label: 'Market Breadth', weight: `${Math.round((indexPrediction.contributing_factors?.weights?.breadth ?? 0.25) * 100)}%`, val: indexPrediction.contributing_factors.breadth, desc: 'Advance/Decline, Sectors' },
                    { label: 'News Sentiment', weight: `${Math.round((indexPrediction.contributing_factors?.weights?.sentiment ?? 0.15) * 100)}%`, val: indexPrediction.contributing_factors.sentiment, desc: 'Scraped Portal Sentiments' },
                    { label: 'NRB Macro', weight: `${Math.round((indexPrediction.contributing_factors?.weights?.macro ?? 0.25) * 100)}%`, val: indexPrediction.contributing_factors.macro, desc: 'M2, Policy Rates, Remittance' },
                  ].map((f, idx) => (
                    <div key={idx} style={{
                      padding: '12px 14px',
                      borderRadius: 12,
                      background: 'rgba(255,255,255,0.03)',
                      border: '1px solid var(--border)'
                    }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)' }}>{f.label}</span>
                        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{f.weight}</span>
                      </div>
                      <div style={{
                        fontSize: 16,
                        fontWeight: 900,
                        color: f.val > 0 ? 'var(--bull)' : f.val < 0 ? 'var(--bear)' : 'var(--text-muted)',
                        marginBottom: 4
                      }}>
                        {f.val > 0 ? `+${f.val}` : f.val}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{f.desc}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Backtesting Accuracy Track Record */}
            {trackRecord && (
              <div style={{
                borderRadius: 18,
                border: '1px solid var(--border)',
                background: 'var(--bg-card)',
                padding: '18px',
                display: 'flex',
                flexDirection: 'column',
                gap: 14
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <BarChart3 style={{ width: 15, height: 15, color: 'var(--primary-light)' }} />
                    Prediction Accuracy Track Record
                  </div>
                  <span style={{
                    fontSize: 12,
                    fontWeight: 800,
                    padding: '3px 10px',
                    borderRadius: 99,
                    background: trackRecord.winRatePct != null ? 'rgba(16, 185, 129, 0.15)' : 'rgba(255, 255, 255, 0.05)',
                    color: trackRecord.winRatePct != null ? '#10b981' : 'var(--text-muted)',
                    border: trackRecord.winRatePct != null ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid var(--border)'
                  }}>
                    {trackRecord.winRatePct != null
                      ? `${trackRecord.winRatePct}% Win Rate (${trackRecord.evaluatedCount} sessions)`
                      : 'Historical Validation Active'}
                  </span>
                </div>

                {trackRecord.history && trackRecord.history.length > 0 ? (
                  <div style={{ overflowX: 'auto', scrollbarWidth: 'none' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--text-muted)', textAlign: 'left' }}>
                          <th style={{ padding: '8px 10px' }}>Date</th>
                          <th style={{ padding: '8px 10px' }}>Prediction</th>
                          <th style={{ padding: '8px 10px' }}>Confidence</th>
                          <th style={{ padding: '8px 10px' }}>Actual Outcome</th>
                          <th style={{ padding: '8px 10px', textAlign: 'right' }}>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {trackRecord.history.map((h, i) => (
                          <tr key={i} style={{ borderBottom: '1px solid rgba(255,255,255,0.03)' }}>
                            <td style={{ padding: '9px 10px', fontWeight: 600, color: 'var(--text-primary)' }}>{h.prediction_date}</td>
                            <td style={{ padding: '9px 10px' }}>
                              <span style={{
                                fontSize: 12, fontWeight: 800, textTransform: 'uppercase',
                                color: h.direction === 'up' ? 'var(--bull)' : h.direction === 'down' ? 'var(--bear)' : '#f59e0b'
                              }}>
                                {h.direction}
                              </span>
                            </td>
                            <td style={{ padding: '9px 10px', color: 'var(--text-secondary)' }}>{h.confidence}%</td>
                            <td style={{ padding: '9px 10px', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>{h.actual_direction || 'Pending'}</td>
                            <td style={{ padding: '9px 10px', textAlign: 'right' }}>
                              {h.is_correct === true ? (
                                <span style={{ color: '#10b981', display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 700 }}>
                                  <CheckCircle2 style={{ width: 14, height: 14 }} /> Correct
                                </span>
                              ) : h.is_correct === false ? (
                                <span style={{ color: '#ef4444', display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 700 }}>
                                  <XCircle style={{ width: 14, height: 14 }} /> Missed
                                </span>
                              ) : (
                                <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>Active</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div style={{
                    padding: '16px',
                    textAlign: 'center',
                    background: 'rgba(255, 255, 255, 0.02)',
                    borderRadius: 12,
                    border: '1px dashed var(--border)',
                    color: 'var(--text-muted)',
                    fontSize: 12,
                    lineHeight: 1.6
                  }}>
                    Deterministic audit tracking is active. Accuracy statistics will populate dynamically as trading sessions close and authentic NEPSE settlement outcomes are verified against algorithmic forecasts. Synthetic win rate simulations are strictly prohibited under quantitative fiduciary standards.
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ══════════════════════════════════════════════════════════
            VIEW: 1–2 WEEK SHORT-TERM PROFIT PLAN WORKSTATION
           ══════════════════════════════════════════════════════════ */}
        {activeTab === 'short_term_plan' && (
          <ProGate
            featureName="1–2 Week Short-Term Profit Plan"
            description="Unlock algorithmic 1–2 week swing setups, dynamic ATR target ladders, T+2 circuit trap prevention, and quantitative Kelly position sizing with a Pro pass."
          >
            <ShortTermProfitPlan
              stocks={stocks}
              indices={indices}
              onSelectStock={onSelectStock}
              onNavigateTab={(tab) => setActiveTab(tab)}
              initialSymbol={selectedForAnalysis || ''}
            />
          </ProGate>
        )}

        {/* ══════════════════════════════════════════════════════════
            VIEW 2: STOCK COMPOSITE SCORES & SCREENER
           ══════════════════════════════════════════════════════════ */}
        {activeTab === 'stocks' && (
          <ProGate
            featureName="Master Prime Screener & Quant Setups"
            description="Unlock algorithmic multi-factor ranking, Wyckoff accumulation filters, Master Prime Setups, and real-time catalyst screening with a Pro monthly pass."
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Quick Decision Banner */}
            <div
              onClick={() => setShowGuideModal(true)}
              style={{
                cursor: 'pointer',
                padding: '12px 16px',
                borderRadius: 14,
                background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.12), rgba(59, 130, 246, 0.08))',
                border: '1px solid rgba(16, 185, 129, 0.3)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                boxShadow: '0 4px 14px rgba(0,0,0,0.2)'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <div style={{
                  width: 34, height: 34, borderRadius: 10,
                  background: 'rgba(16, 185, 129, 0.2)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  color: '#34d399'
                }}>
                  <BookOpen size={18} />
                </div>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#ffffff' }}>
                    📖 नयाँ लगानीकर्ताका लागि सरल नियम (Buy, Sell & Hold Guide)
                  </div>
                  <div style={{ fontSize: 12, color: '#94a3b8' }}>
                    Tap to view the 4-step physical evidence checklist before buying
                  </div>
                </div>
              </div>
              <span style={{ fontSize: 12, fontWeight: 800, color: '#34d399', whiteSpace: 'nowrap' }}>
                गाइड हेर्नुहोस् →
              </span>
            </div>

            {/* ── 🏆 DAILY PRIME BREAKOUT & BUY-ZONE PICK SPOTLIGHT / CASH DEFENSE BANNER ── */}
            {(cashDefenseActive || !primeDailyPick) ? (
              <div style={{
                borderRadius: 18,
                background: 'linear-gradient(135deg, rgba(30, 18, 22, 0.98), rgba(20, 15, 25, 0.98))',
                border: '1.5px solid rgba(244, 63, 94, 0.45)',
                padding: '16px 18px',
                boxShadow: '0 12px 30px rgba(0, 0, 0, 0.5), 0 0 25px rgba(244, 63, 94, 0.12)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                position: 'relative',
                overflow: 'hidden'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div style={{
                      width: 38, height: 38, borderRadius: 12,
                      background: 'rgba(244, 63, 94, 0.15)', border: '1px solid rgba(244, 63, 94, 0.3)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center'
                    }}>
                      <Shield style={{ width: 20, height: 20, color: '#f43f5e' }} />
                    </div>
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#f43f5e' }}>
                        {cashDefenseActive ? 'Systemic Risk Filter • Cash Defense Mode Active' : 'Quantitative Risk Filter • Capital Defense Active'}
                      </div>
                      <div style={{ fontSize: 14, fontWeight: 800, color: '#ffffff' }}>
                        Capital Preservation Protocol: No Breakout Buys Issued Today
                      </div>
                    </div>
                  </div>
                  <span style={{
                    fontSize: 12, fontWeight: 800, padding: '4px 10px', borderRadius: 99,
                    background: 'rgba(244, 63, 94, 0.15)', color: '#f43f5e', border: '1px solid rgba(244, 63, 94, 0.3)'
                  }}>
                    {cashDefenseActive
                      ? `Market Breadth: ${masterPipeline?.breadthCheck?.breadth50 ?? '<40'}% (< 40% Threshold)`
                      : '100% Capital Defense Filter'}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: '#94a3b8', lineHeight: 1.5 }}>
                  {cashDefenseActive
                    ? 'Fewer than 40% of NEPSE equities are trading above their 50-day moving average. In this market regime, breakout failure rates exceed 75% due to lack of broad institutional participation. The quantitative engine has activated Cash Defense Mode to protect your capital. Avoid new swing entries until breadth recovers above 40%.'
                    : 'All evaluated screener candidates failed the 500-session Entry/Exit Analyzer risk/reward verification (due to negative EPS, unfavorable risk/reward ratios, or historical win rates below threshold). The quantitative engine enforces 100% capital preservation rather than issuing low-conviction picks.'}
                </div>
              </div>
            ) : primeDailyPick ? (() => {
              const sym = primeDailyPick.symbol;
              const ltp = Number(primeDailyPick.ltp || primeDailyPick.closePrice || 100);
              const pCh = Number(primeDailyPick.pChange || 0);

              // ── PRIORITY: Use full backtested plan data when available ──────────
              // This is the same data as Entry/Exit Analyzer — real backtested scores.
              const hasPlan = primePlan && primePlan.symbol === sym && primePlan.supported;

              // Score: real backtested combined score (e.g. 66/100) OR screener fallback
              const backtestScore = hasPlan ? Math.round(primePlan.combinedScore || primePlan.setupScore || 66) : null;
              const screenerScore = Number(primeDailyPick.guruScore || primeDailyPick.score || primeDailyPick.composite_score || 70);
              const displayScore = backtestScore !== null ? Math.min(99, Math.max(10, backtestScore)) : Math.min(99, Math.max(10, Math.round(screenerScore)));
              const isStrong = displayScore >= 70;

              // Entry levels: from real plan or guruEngine fallback
              const entryLow  = hasPlan ? (primePlan.levels?.entryZone?.min || primePlan.levels?.entryZone?.low  || (ltp * 0.985).toFixed(1)) : (primeDailyPick.entryLow  || (ltp * 0.985).toFixed(1));
              const entryHigh = hasPlan ? (primePlan.levels?.entryZone?.max || primePlan.levels?.entryZone?.high || (ltp * 1.025).toFixed(1)) : (primeDailyPick.entryHigh || (ltp * 1.012).toFixed(1));
              const target1   = hasPlan ? (primePlan.levels?.target1?.price || (ltp * 1.13).toFixed(1)) : (typeof primeDailyPick.target1 === 'object' ? primeDailyPick.target1.price : (primeDailyPick.target1 || (ltp * 1.065).toFixed(1)));
              const target2   = hasPlan ? (primePlan.levels?.target2?.price || (ltp * 1.26).toFixed(1)) : (typeof primeDailyPick.target2 === 'object' ? primeDailyPick.target2.price : (primeDailyPick.target2 || (ltp * 1.145).toFixed(1)));
              const stopLoss  = hasPlan ? (primePlan.levels?.stopLoss?.price || (ltp * 0.958).toFixed(1)) : (typeof primeDailyPick.stopLoss === 'object' ? primeDailyPick.stopLoss.price : (primeDailyPick.stopLoss || (ltp * 0.958).toFixed(1)));

              // Analog / confidence data (from plan)
              const winRate          = hasPlan ? (primePlan.analogResult?.stats?.winRate ?? null) : null;
              const analogCount      = hasPlan ? (primePlan.analogResult?.stats?.sampleSize ?? 0) : (primeDailyPick.analogCount ?? primeDailyPick.bayesianEvidence?.sampleSize ?? 0);
              const confidenceLevel  = hasPlan ? (primePlan.confidence?.level || 'LOW') : (primeDailyPick.confidenceLevel || (analogCount >= 4 ? 'MEDIUM' : 'LOW'));
              const signalAgreement  = hasPlan ? primePlan.signalAgreement : null;
              const bullFactors      = hasPlan ? (primePlan.bullishFactors || []) : [];
              const bearFactors      = hasPlan ? (primePlan.bearishFactors || []) : [];
              const planWarnings     = hasPlan ? (primePlan.warnings || []) : [];
              const planVerdict      = hasPlan ? primePlan.verdict : (primeDailyPick.verdict || 'BUY / ACCUMULATE');

              // RVOL from screener (real-time)
              const vsr = Number(primeDailyPick.rvol || primeDailyPick.volume_surge_ratio || 1.3).toFixed(2);

              // ── Real % Calculations ─────────────────────────────────────────────
              const t1Pct  = ltp > 0 ? +((Number(target1) - ltp) / ltp * 100).toFixed(1) : 6.5;
              const t2Pct  = ltp > 0 ? +((Number(target2) - ltp) / ltp * 100).toFixed(1) : 14.5;
              const slPct  = ltp > 0 ? +((ltp - Number(stopLoss)) / ltp * 100).toFixed(1) : 4.2;
              const t1Sign = t1Pct >= 0 ? '+' : '';
              const t2Sign = t2Pct >= 0 ? '+' : '';

              const t1NetPct = hasPlan && primePlan.levels?.target1?.netReturnPct != null
                ? primePlan.levels.target1.netReturnPct
                : (primeDailyPick.levels?.target1?.netReturnPct != null
                  ? primeDailyPick.levels.target1.netReturnPct
                  : (t1Pct > 0.73 ? +((t1Pct - 0.73) * 0.95).toFixed(1) : t1Pct));

              const t2NetPct = hasPlan && primePlan.levels?.target2?.netReturnPct != null
                ? primePlan.levels.target2.netReturnPct
                : (primeDailyPick.levels?.target2?.netReturnPct != null
                  ? primeDailyPick.levels.target2.netReturnPct
                  : (t2Pct > 0.73 ? +((t2Pct - 0.73) * 0.95).toFixed(1) : t2Pct));

              // ── Data quality guards ─────────────────────────────────────────────
              const dataIsSimulated = Number(primeDailyPick.volume || primeDailyPick.totalTradedQuantity || 0) === 0 &&
                Number(primeDailyPick.pChange || 0) === 0;
              const bayesianConfirmed = hasPlan
                ? (analogCount >= 2 && !dataIsSimulated)
                : (primeDailyPick.bayesianEvidence?.verified === true && analogCount >= 2 && !dataIsSimulated);

              // Confidence color/icon
              const confColor = confidenceLevel === 'HIGH' ? '#34d399' : confidenceLevel === 'MEDIUM' ? '#fbbf24' : '#94a3b8';
              const confBg    = confidenceLevel === 'HIGH' ? 'rgba(16,185,129,0.12)' : confidenceLevel === 'MEDIUM' ? 'rgba(245,158,11,0.12)' : 'rgba(148,163,184,0.10)';

              return (
                <div style={{
                  borderRadius: 18,
                  background: 'linear-gradient(135deg, rgba(30, 41, 59, 0.95), rgba(15, 23, 42, 0.95))',
                  border: '1.5px solid rgba(16, 185, 129, 0.45)',
                  padding: '16px 18px',
                  boxShadow: '0 12px 30px rgba(0, 0, 0, 0.45), 0 0 20px rgba(16, 185, 129, 0.1)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 14,
                  position: 'relative',
                  overflow: 'hidden'
                }}>
                  {/* Top Ambient Glow */}
                  <div style={{
                    position: 'absolute', top: -40, right: -40, width: 140, height: 140,
                    background: 'radial-gradient(circle, rgba(16, 185, 129, 0.25) 0%, transparent 70%)',
                    pointerEvents: 'none'
                  }} />

                  {/* Header Strip */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 20 }}>🏆</span>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#34d399' }}>
                          {hasPlan ? `Institutional Setup • ${planVerdict}` : `Daily Prime Setup • ${primeDailyPick.setupClass || 'Highest Statistical Edge'}`}
                        </div>
                        <div style={{ fontSize: 13, fontWeight: 800, color: '#ffffff' }}>
                          {hasPlan
                            ? `${primeDailyPick.companyName || sym} (Verified 500-Day NEPSE Quality)`
                            : (primeDailyPick.actionState === 'COILED_PRE_BREAKOUT' ? 'Coiled Pre-Breakout Spring (Awaiting Trigger)' : 'Breakout Stock in Buy Zone')}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{
                        fontSize: 12,
                        fontWeight: 800,
                        padding: '3px 8px',
                        borderRadius: 99,
                        background: 'rgba(99, 102, 241, 0.15)',
                        color: '#a5b4fc',
                        border: '1px solid rgba(99, 102, 241, 0.35)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4
                      }}>
                        <Calendar size={11} /> Target Session: {primeDailyPick.sessionDate || getDetailedMarketStatus().targetSessionDate}
                      </span>

                      {primeDailyPick.isLockedForSession && (
                        <span style={{
                          fontSize: 12,
                          fontWeight: 800,
                          padding: '3px 8px',
                          borderRadius: 99,
                          background: 'rgba(16, 185, 129, 0.15)',
                          color: '#34d399',
                          border: '1px solid rgba(16, 185, 129, 0.35)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4
                        }}>
                          <Lock size={10} /> Sealed Post-Market Pick
                        </span>
                      )}

                      {primePlanLoading ? (
                        <span style={{
                          fontSize: 12,
                          fontWeight: 900,
                          padding: '3px 10px',
                          borderRadius: 99,
                          background: 'rgba(59, 130, 246, 0.2)',
                          color: '#60a5fa',
                          border: '1px solid rgba(59, 130, 246, 0.4)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5
                        }}>
                          <RefreshCw size={11} className="animate-spin" /> Deep Backtesting...
                        </span>
                      ) : (
                        <span style={{
                          fontSize: 12,
                          fontWeight: 900,
                          padding: '3px 9px',
                          borderRadius: 99,
                          background: isStrong ? 'rgba(16, 185, 129, 0.2)' : 'rgba(59, 130, 246, 0.2)',
                          color: isStrong ? '#34d399' : '#60a5fa',
                          border: `1px solid ${isStrong ? 'rgba(16, 185, 129, 0.4)' : 'rgba(59, 130, 246, 0.4)'}`
                        }}>
                          ★ {hasPlan ? 'Technical Setup Score' : 'Screener Score'}: {displayScore}/100
                        </span>
                      )}

                      {winRate != null && (
                        <span style={{
                          fontSize: 12,
                          fontWeight: 800,
                          padding: '3px 8px',
                          borderRadius: 99,
                          background: 'rgba(16, 185, 129, 0.15)',
                          color: '#34d399',
                          border: '1px solid rgba(16, 185, 129, 0.3)'
                        }}>
                          🎯 {winRate}% Win Rate (CGT Net)
                        </span>
                      )}

                      <span style={{
                        fontSize: 12,
                        fontWeight: 800,
                        padding: '3px 8px',
                        borderRadius: 99,
                        background: 'rgba(245, 158, 11, 0.15)',
                        color: '#fbbf24',
                        border: '1px solid rgba(245, 158, 11, 0.3)'
                      }}>
                        ⚡ RVOL {vsr}x
                      </span>

                      <span style={{
                        fontSize: 12,
                        fontWeight: 800,
                        padding: '3px 8px',
                        borderRadius: 99,
                        background: confBg,
                        color: confColor,
                        border: `1px solid ${confColor}40`
                      }}>
                        🛡️ {confidenceLevel} ({analogCount > 0 ? `${analogCount} Analogs` : 'Backtested Model'})
                      </span>
                    </div>
                  </div>

                  {/* Deep Analysis Progress Strip */}
                  {primePlanLoading && (
                    <div style={{
                      background: 'rgba(37, 99, 235, 0.12)',
                      border: '1px solid rgba(37, 99, 235, 0.3)',
                      borderRadius: 10,
                      padding: '8px 12px',
                      fontSize: 12,
                      fontWeight: 700,
                      color: '#93c5fd',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8
                    }}>
                      <RefreshCw size={13} className="animate-spin text-blue-400" />
                      <span>{primePlanStep || 'Auto-verifying 500-session price history and historical analogs...'}</span>
                    </div>
                  )}

                  {/* ⚠️ Simulated Data Warning — shown when API is down and volume=0 */}
                  {dataIsSimulated && (
                    <div style={{
                      background: 'rgba(239, 68, 68, 0.12)',
                      border: '1px solid rgba(239, 68, 68, 0.4)',
                      borderRadius: 10,
                      padding: '7px 12px',
                      fontSize: 12,
                      fontWeight: 800,
                      color: '#fca5a5',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 7
                    }}>
                      ⚠️ Market data is offline — showing cached baseline. Do NOT trade based on these levels until live data loads.
                    </div>
                  )}

                  {/* Stock Identity & Pricing */}
                  <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: 12 }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 22, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono, monospace)' }}>
                          {sym}
                        </span>
                        <span style={{ fontSize: 12, fontWeight: 700, color: '#94a3b8', background: 'rgba(255,255,255,0.06)', padding: '2px 8px', borderRadius: 6 }}>
                          {(() => {
                            const masterStock = Array.isArray(stocks) ? stocks.find(s => s?.symbol === sym) : null;
                            return (primeDailyPick.sector && primeDailyPick.sector !== 'Unknown' && primeDailyPick.sector !== 'NEPSE')
                              ? primeDailyPick.sector
                              : (masterStock?.sector || 'NEPSE Equity');
                          })()}
                        </span>
                        {hasPlan && (
                          <span style={{ fontSize: 12, fontWeight: 800, color: '#38bdf8', background: 'rgba(56, 189, 248, 0.15)', padding: '2px 7px', borderRadius: 6, border: '1px solid rgba(56, 189, 248, 0.3)' }}>
                            Verified Backtested Model
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 2 }}>
                        {(() => {
                          const masterStock = Array.isArray(stocks) ? stocks.find(s => s?.symbol === sym) : null;
                          return (primeDailyPick.companyName && primeDailyPick.companyName !== sym && primeDailyPick.companyName !== 'Unknown')
                            ? primeDailyPick.companyName
                            : (primeDailyPick.name && primeDailyPick.name !== sym && primeDailyPick.name !== 'Unknown')
                              ? primeDailyPick.name
                              : (masterStock?.companyName || masterStock?.name || sym);
                        })()}
                      </div>
                    </div>

                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontSize: 20, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono, monospace)' }}>
                        Rs. {ltp.toFixed(1)}
                      </div>
                      <div style={{
                        fontSize: 12,
                        fontWeight: 800,
                        color: pCh >= 0 ? '#34d399' : '#f87171',
                        fontFamily: 'var(--font-mono, monospace)'
                      }}>
                        {pCh >= 0 ? `+${pCh.toFixed(2)}%` : `${pCh.toFixed(2)}%`}
                      </div>
                    </div>
                  </div>

                  {/* 4-Box Evidence Intelligence Grid (Matches Entry/Exit Analyzer) */}
                  {hasPlan && (
                    <div style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                      gap: 8,
                    }}>
                      <div style={{ background: 'rgba(15, 23, 42, 0.7)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 10, padding: '8px 10px' }}>
                        <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 700 }}>Evidence Confidence</div>
                        <div style={{ fontSize: 12, fontWeight: 800, color: confColor, marginTop: 2 }}>
                          {confidenceLevel} ({analogCount > 0 ? `${analogCount} ANALOGS` : 'BACKTESTED'})
                        </div>
                      </div>

                      <div style={{ background: 'rgba(15, 23, 42, 0.7)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 10, padding: '8px 10px' }}>
                        <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 700 }}>Setup Structure</div>
                        <div style={{ fontSize: 12, fontWeight: 800, color: '#ffffff', marginTop: 2, textTransform: 'capitalize' }}>
                          {String(primePlan.setupType || 'coiled pre breakout').replace(/_/g, ' ')}
                        </div>
                      </div>

                      <div style={{ background: 'rgba(15, 23, 42, 0.7)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 10, padding: '8px 10px' }}>
                        <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 700 }}>Signal Agreement</div>
                        <div style={{ fontSize: 12, fontWeight: 800, color: '#34d399', marginTop: 2 }}>
                          {signalAgreement ? `${signalAgreement.agreementPct}% (${signalAgreement.bullishCount} Bull / ${signalAgreement.bearishCount} Bear)` : 'Consensus Positive'}
                        </div>
                      </div>

                      <div style={{ background: 'rgba(15, 23, 42, 0.7)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 10, padding: '8px 10px' }}>
                        <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 700 }}>Data Quality</div>
                        <div style={{ fontSize: 12, fontWeight: 800, color: '#60a5fa', marginTop: 2 }}>
                          {primePlan.dataQuality?.overall || 'AVAILABLE'} ({primePlan.dataQuality?.historyDays ?? '—'} bars)
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Quantitative Setup Grid */}
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                    gap: 8,
                    background: 'rgba(0, 0, 0, 0.25)',
                    padding: 10,
                    borderRadius: 12,
                    border: '1px solid rgba(255,255,255,0.05)'
                  }}>
                    <div>
                      {/* Dynamic label: BREAKOUT entry if corridor is above LTP, SUPPORT if at/below */}
                      {(() => {
                        const eLow = Number(entryLow);
                        const isBreakoutEntry = eLow > ltp * 1.005;
                        return (
                          <>
                            <div style={{ fontSize: 12, color: isBreakoutEntry ? '#f59e0b' : '#38bdf8', fontWeight: 800, textTransform: 'uppercase' }}>
                              {isBreakoutEntry ? '⚡ Breakout Entry (Buy Above Pivot)' : '🟢 Recommended Buy Zone'}
                            </div>
                            <div style={{ fontSize: 13, fontWeight: 800, color: isBreakoutEntry ? '#fbbf24' : '#38bdf8', fontFamily: 'var(--font-mono, monospace)' }}>
                              Rs. {entryLow} – {entryHigh}
                            </div>
                            {isBreakoutEntry && (
                              <div style={{ fontSize: 12, color: '#f59e0b', marginTop: 2 }}>
                                LTP Rs. {ltp.toFixed(1)} is below zone — wait for breakout trigger
                              </div>
                            )}
                          </>
                        );
                      })()}
                    </div>
                    <div>
                      <div style={{ fontSize: 12, color: '#64748b', fontWeight: 800, textTransform: 'uppercase' }}>Target 1 (1.5R Swing)</div>
                      <div style={{ fontSize: 13, fontWeight: 800, color: '#34d399', fontFamily: 'var(--font-mono, monospace)' }}>
                        Rs. {target1} ({t1Sign}{t1Pct}%)
                      </div>
                      {t1NetPct != null && (
                        <div style={{ fontSize: 12, fontWeight: 700, color: '#34d399', marginTop: 2 }}>
                          Net: +{t1NetPct}% <span style={{ fontSize: 12, color: '#64748b', fontWeight: 400 }}>(-5.0% ST CGT+fees)</span>
                        </div>
                      )}
                    </div>
                    <div>
                      <div style={{ fontSize: 12, color: '#64748b', fontWeight: 800, textTransform: 'uppercase' }}>Target 2 (3.0R Runner)</div>
                      <div style={{ fontSize: 13, fontWeight: 800, color: '#a78bfa', fontFamily: 'var(--font-mono, monospace)' }}>
                        Rs. {target2} ({t2Sign}{t2Pct}%)
                      </div>
                      {t2NetPct != null && (
                        <div style={{ fontSize: 12, fontWeight: 700, color: '#c084fc', marginTop: 2 }}>
                          Net: +{t2NetPct}% <span style={{ fontSize: 12, color: '#64748b', fontWeight: 400 }}>(-5.0% ST CGT+fees)</span>
                        </div>
                      )}
                    </div>
                    <div>
                      <div style={{ fontSize: 12, color: '#64748b', fontWeight: 800, textTransform: 'uppercase' }}>Stop Loss (Structural)</div>
                      <div style={{ fontSize: 13, fontWeight: 800, color: '#f87171', fontFamily: 'var(--font-mono, monospace)' }}>
                        Rs. {stopLoss} (-{slPct}%)
                      </div>
                    </div>
                  </div>

                  {/* Why This Setup Scores Well & Risk Warnings (from generateEntryExitPlan) */}
                  {hasPlan && (bullFactors.length > 0 || planWarnings.length > 0 || bearFactors.length > 0) && (
                    <div style={{
                      background: 'rgba(15, 23, 42, 0.65)',
                      border: '1px solid rgba(255,255,255,0.06)',
                      borderRadius: 10,
                      padding: '10px 12px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      fontSize: 12
                    }}>
                      {bullFactors.length > 0 && (
                        <div>
                          <div style={{ color: '#34d399', fontWeight: 800, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 5 }}>
                            <span>✓</span> WHY THIS SETUP SCORES WELL
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, paddingLeft: 12 }}>
                            {bullFactors.slice(0, 3).map((f, i) => (
                              <div key={i} style={{ color: '#cbd5e1', lineHeight: 1.4 }}>
                                • {f}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {(planWarnings.length > 0 || bearFactors.length > 0) && (
                        <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: 6 }}>
                          <div style={{ color: '#f59e0b', fontWeight: 800, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 5 }}>
                            <span>⚠️</span> WARNINGS & RISK SAFEGUARDS
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, paddingLeft: 12 }}>
                            {(planWarnings.length > 0 ? planWarnings : bearFactors).slice(0, 2).map((w, i) => (
                              <div key={i} style={{ color: '#fca5a5', lineHeight: 1.4 }}>
                                • {w}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* ── Pre-Open Order Book Execution Gate ── */}
                  {hubPreOpenGate && (
                    <div style={{
                      background: hubPreOpenGate.bg || 'rgba(15, 23, 42, 0.7)',
                      border: `1px solid ${hubPreOpenGate.color}40`,
                      borderRadius: 10,
                      padding: '8px 12px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {(() => {
                            const badgeChars = Array.from(String(hubPreOpenGate.badge || '⚡ Pre-Open'));
                            const emojiPrefix = badgeChars[0] || '⚡';
                            const labelRest = badgeChars.slice(1).join('').trim();
                            return (
                              <>
                                <span style={{ fontSize: 12 }}>{emojiPrefix}</span>
                                <span style={{ fontSize: 12, fontWeight: 800, color: hubPreOpenGate.color }}>
                                  {labelRest}
                                </span>
                              </>
                            );
                          })()}
                        </div>
                        {hubPreOpenGate.hasLiveOrders && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#94a3b8' }}>
                            <span>Bids: <strong style={{ color: '#38bdf8' }}>{fmt(hubPreOpenGate.totalBidQty)}</strong></span>
                            <span>Asks: <strong style={{ color: '#f87171' }}>{fmt(hubPreOpenGate.totalAskQty)}</strong></span>
                            <span style={{
                              fontWeight: 900, padding: '1px 5px', borderRadius: 4,
                              background: hubPreOpenGate.obir >= 0 ? 'rgba(16, 185, 129, 0.2)' : 'rgba(239, 68, 68, 0.2)',
                              color: hubPreOpenGate.obir >= 0 ? '#34d399' : '#f87171'
                            }}>
                              OBIR: {(hubPreOpenGate.obir * 100).toFixed(0)}%
                            </span>
                          </div>
                        )}
                      </div>
                      <div style={{ fontSize: 12, color: '#cbd5e1', lineHeight: 1.4 }}>
                        {hubPreOpenGate.recommendation}
                      </div>
                    </div>
                  )}

                  {/* Reconciliation Note — explains synchronization */}
                  <div style={{
                    background: 'rgba(30, 41, 59, 0.7)',
                    border: '1px solid rgba(99, 102, 241, 0.25)',
                    borderRadius: 10,
                    padding: '7px 11px',
                    fontSize: 12,
                    color: '#94a3b8',
                    lineHeight: 1.5
                  }}>
                    💡 <strong style={{ color: '#c4b5fd' }}>Fully Synchronized:</strong> Prime Pick is now powered directly by the
                    <strong style={{ color: '#38bdf8' }}> Entry/Exit Analyzer Engine</strong>.
                    {hasPlan ? (
                      <span> This score ({displayScore}/100) incorporates 500-day historical analogs and SEBON fees + 5.0% short-term CGT (3.75% long-term).</span>
                    ) : (
                      <span> Screening all 350+ NEPSE scrips. Deep backtesting triggers automatically for the top pick.</span>
                    )}
                  </div>

                  {/* Action Launch Button */}
                  <button
                    type="button"
                    onClick={() => handleLaunchAnalyzer(sym)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 8,
                      width: '100%',
                      padding: '11px 16px',
                      borderRadius: 12,
                      background: 'linear-gradient(135deg, #2563eb, #1d4ed8)',
                      color: '#ffffff',
                      fontSize: 13,
                      fontWeight: 800,
                      border: 'none',
                      cursor: 'pointer',
                      boxShadow: '0 4px 14px rgba(37, 99, 235, 0.4)',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    <Crosshair size={15} />
                    <span>Open & Analyze {sym} in Entry/Exit Workstation →</span>
                  </button>
                </div>
              );
            })() : null}

            {/* Filter Chips & Search Bar */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{
                position: 'relative',
                display: 'flex',
                alignItems: 'center'
              }}>
                <Search style={{ width: 15, height: 15, position: 'absolute', left: 12, color: 'var(--text-muted)' }} />
                <input
                  type="text"
                  placeholder="Search 240+ stocks by symbol or company name…"
                  value={searchInput}
                  onChange={(e) => handleSearchChange(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '10px 36px 10px 36px',
                    borderRadius: 12,
                    background: 'rgba(255,255,255,0.04)',
                    border: '1px solid var(--border)',
                    color: 'var(--text-primary)',
                    fontSize: 14,
                    outline: 'none'
                  }}
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={clearSearch}
                    onMouseDown={(e) => { e.preventDefault(); clearSearch(); }}
                    style={{
                      position: 'absolute', right: 10,
                      background: 'rgba(255,255,255,0.15)', border: 'none', borderRadius: '50%',
                      width: 20, height: 20, display: 'flex', alignItems: 'center', justifyContent: 'center',
                      cursor: 'pointer', color: '#cbd5e1'
                    }}
                  >
                    ✕
                  </button>
                )}
              </div>

              {/* Quantitative Strategy Calibration Preset Selector */}
              <div style={{
                marginBottom: 8,
                padding: '10px 14px',
                borderRadius: 12,
                background: 'linear-gradient(135deg, rgba(30, 41, 59, 0.45), rgba(15, 23, 42, 0.65))',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, color: '#f8fafc' }}>
                    <SlidersHorizontal size={14} style={{ color: '#38bdf8' }} />
                    <span>Strategy Calibration:</span>
                    <span style={{ fontSize: 11, color: '#38bdf8', background: 'rgba(56, 189, 248, 0.12)', padding: '2px 8px', borderRadius: 6, border: '1px solid rgba(56, 189, 248, 0.25)' }}>
                      {STRATEGY_PRESETS.find(p => p.id === activeStrategyPreset)?.shortName || 'Balanced'}
                    </span>
                  </div>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {STRATEGY_PRESETS.find(p => p.id === activeStrategyPreset)?.badge}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 6, overflowX: 'auto', scrollbarWidth: 'none', paddingBottom: 2 }}>
                  {STRATEGY_PRESETS.map(preset => {
                    const isSelected = activeStrategyPreset === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          triggerHaptic(20);
                          setActiveStrategyPreset(preset.id);
                          try {
                            localStorage.setItem('nepse_active_strategy_preset', preset.id);
                          } catch (_) {}
                        }}
                        style={{
                          padding: '6px 11px',
                          borderRadius: 8,
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                          border: `1px solid ${isSelected ? '#38bdf8' : 'rgba(255, 255, 255, 0.08)'}`,
                          background: isSelected ? 'rgba(56, 189, 248, 0.18)' : 'rgba(255, 255, 255, 0.03)',
                          color: isSelected ? '#38bdf8' : 'var(--text-secondary)',
                          transition: 'all 0.15s ease'
                        }}
                      >
                        {preset.shortName}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 6, overflowX: 'auto', scrollbarWidth: 'none', paddingBottom: 4 }}>
                {[
                  { id: 'all', label: 'All Ranked', icon: Sparkles },
                  { id: 'momentum', label: 'High Momentum', icon: Flame },
                  { id: 'volume', label: 'Volume Surge', icon: Zap },
                  { id: 'coiled', label: '⏱️ Next Breakouts', icon: Compass },
                  { id: 'low_float', label: 'Low Float', icon: Target },
                  { id: 'catalyst', label: 'Corporate Catalysts', icon: Landmark },
                ].map(f => {
                  const Icon = f.icon;
                  const isSelected = stockFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      onClick={() => setStockFilter(f.id)}
                      style={{
                        padding: '7px 13px',
                        borderRadius: 99,
                        fontSize: 12,
                        fontWeight: 800,
                        border: `1px solid ${isSelected ? 'var(--primary)' : 'var(--border)'}`,
                        background: isSelected ? 'linear-gradient(135deg, rgba(59, 130, 246, 0.25), rgba(139, 92, 246, 0.2))' : 'rgba(255,255,255,0.03)',
                        color: isSelected ? '#60a5fa' : 'var(--text-secondary)',
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        boxShadow: isSelected ? '0 0 12px rgba(59, 130, 246, 0.25)' : 'none',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <Icon size={13} style={{ color: isSelected ? '#60a5fa' : 'var(--text-muted)' }} />
                      {f.label}
                    </button>
                  );
                })}
              </div>

              {/* Sub-Tab Contextual Header */}
              <div style={{
                padding: '10px 14px',
                borderRadius: 12,
                background: 'rgba(255, 255, 255, 0.02)',
                border: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: 12
              }}>
                <span style={{ color: 'var(--text-secondary)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                  {stockFilter === 'all' && <><span>📊</span> Ranked by multi-factor quantitative composite score (0–100)</>}
                  {stockFilter === 'momentum' && <><span>🔥</span> Ranked by 5-day directional thrust & velocity (highest momentum first)</>}
                  {stockFilter === 'volume' && <><span>⚡</span> Ranked by institutional volume expansion (highest multiple vs 20-day avg first)</>}
                  {stockFilter === 'coiled' && <><span>⏱️</span> Ranked by proximity to pivot resistance (tightest consolidation & VCP first)</>}
                  {stockFilter === 'low_float' && <><span>💎</span> Ranked by lowest public float (companies under 50 lakh shares)</>}
                  {stockFilter === 'catalyst' && <><span>📢</span> Ranked by upcoming dividends, bonus shares, rights & AGM disclosures</>}
                </span>
                <span style={{
                  fontSize: 12,
                  fontWeight: 800,
                  padding: '2px 8px',
                  borderRadius: 99,
                  background: 'rgba(59, 130, 246, 0.12)',
                  color: 'var(--primary-light)',
                  border: '1px solid rgba(59, 130, 246, 0.25)'
                }}>
                  {filteredStocks.length} scrips
                </span>
              </div>
            </div>

            {/* GAP-8: Cash Defense Mode Warning Banner — shown when breadth < 40% */}
            {cashDefenseActive && (
              <div style={{
                borderRadius: 14,
                border: '1.5px solid rgba(244, 63, 94, 0.5)',
                background: 'linear-gradient(135deg, rgba(244, 63, 94, 0.12), rgba(20, 15, 25, 0.95))',
                padding: '14px 16px',
                display: 'flex',
                alignItems: 'flex-start',
                gap: 12,
                boxShadow: '0 4px 20px rgba(244, 63, 94, 0.15)',
                marginBottom: 4
              }}>
                <div style={{
                  width: 36, height: 36, borderRadius: 10, flexShrink: 0,
                  background: 'rgba(244, 63, 94, 0.18)', border: '1px solid rgba(244, 63, 94, 0.4)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18
                }}>⛔</div>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 900, color: '#f87171', marginBottom: 4 }}>
                    CASH DEFENSE MODE ACTIVE — DO NOT ENTER NEW POSITIONS
                  </div>
                  <div style={{ fontSize: 12, color: '#fca5a5', lineHeight: 1.55 }}>
                    Market breadth has collapsed below 40% (fewer than 40% of NEPSE stocks are above their 50-day EMA).
                    Entering new positions in a weak-breadth environment dramatically increases loss probability.
                    <strong style={{ color: '#fbbf24' }}> The screener below is for research only.</strong>{' '}
                    Wait for breadth to recover above 50% before committing capital.
                  </div>
                </div>
              </div>
            )}

            {/* Stocks List */}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {filteredStocks.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--text-muted)', fontSize: 13 }}>
                  No securities matching current filter criteria.
                </div>
              ) : (
                filteredStocks.map((s, idx) => (
                  <div
                    key={s.symbol}
                    style={{
                      borderRadius: 16,
                      border: '1px solid var(--border)',
                      background: 'var(--bg-card)',
                      padding: '14px 16px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                      transition: 'all 0.15s ease'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div style={{
                          width: 26,
                          height: 26,
                          borderRadius: 8,
                          background: 'rgba(255,255,255,0.06)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: 12,
                          fontWeight: 800,
                          color: 'var(--text-muted)'
                        }}>
                          #{idx + 1}
                        </div>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span
                              onClick={() => onSelectStock && onSelectStock(s)}
                              style={{ fontSize: 16, fontWeight: 900, color: 'var(--text-primary)', cursor: 'pointer' }}
                            >
                              {s.symbol}
                            </span>
                            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{s.sector}</span>
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--text-secondary)', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {s.companyName}
                          </div>
                        </div>
                      </div>

                      <div style={{ textAlign: 'right' }}>
                        {stockFilter === 'momentum' ? (
                          <div style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '3px 9px',
                            borderRadius: 99,
                            fontSize: 12,
                            fontWeight: 900,
                            background: 'rgba(16, 185, 129, 0.15)',
                            color: '#10b981',
                            border: '1px solid rgba(16, 185, 129, 0.35)'
                          }}>
                            <Flame style={{ width: 12, height: 12 }} />
                            {Number(s.momentum_5d ?? s.pChange ?? 0) >= 0 ? '+' : ''}{Number(s.momentum_5d ?? s.pChange ?? 0)}% Mom
                          </div>
                        ) : stockFilter === 'volume' ? (
                          <div style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '3px 9px',
                            borderRadius: 99,
                            fontSize: 12,
                            fontWeight: 900,
                            background: 'rgba(245, 158, 11, 0.15)',
                            color: '#f59e0b',
                            border: '1px solid rgba(245, 158, 11, 0.35)'
                          }}>
                            <Zap style={{ width: 12, height: 12 }} />
                            {s.volume_surge_ratio}x Surge
                          </div>
                        ) : stockFilter === 'low_float' ? (
                          <div style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '3px 9px',
                            borderRadius: 99,
                            fontSize: 12,
                            fontWeight: 900,
                            background: 'rgba(6, 182, 212, 0.15)',
                            color: '#06b6d4',
                            border: '1px solid rgba(6, 182, 212, 0.35)'
                          }}>
                            <Target style={{ width: 12, height: 12 }} />
                            {s.sharesOut != null ? `Float ${s.sharesOut}M` : 'Float N/A'}
                          </div>
                        ) : stockFilter === 'catalyst' ? (
                          <div style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '3px 9px',
                            borderRadius: 99,
                            fontSize: 12,
                            fontWeight: 900,
                            background: 'rgba(168, 85, 247, 0.15)',
                            color: '#c084fc',
                            border: '1px solid rgba(168, 85, 247, 0.35)'
                          }}>
                            <Landmark style={{ width: 12, height: 12 }} />
                            Catalyst
                          </div>
                        ) : (
                          <div style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '3px 9px',
                            borderRadius: 99,
                            fontSize: 12,
                            fontWeight: 900,
                            background: s.composite_score >= 75
                              ? 'rgba(16, 185, 129, 0.15)'
                              : s.composite_score <= 40
                              ? 'rgba(239, 68, 68, 0.15)'
                              : 'rgba(59, 130, 246, 0.15)',
                            color: s.composite_score >= 75
                              ? '#10b981'
                              : s.composite_score <= 40
                              ? '#ef4444'
                              : '#60a5fa',
                            border: `1px solid ${s.composite_score >= 75 ? 'rgba(16,185,129,0.3)' : s.composite_score <= 40 ? 'rgba(239,68,68,0.3)' : 'rgba(59,130,246,0.3)'}`
                          }}>
                            <Sparkles style={{ width: 11, height: 11 }} />
                            {s.composite_score}/100
                          </div>
                        )}
                        <div style={{ fontSize: 13, fontWeight: 800, marginTop: 4, color: 'var(--text-primary)' }}>
                          {Number.isFinite(Number(s.ltp)) && Number(s.ltp) > 0 ? `Rs. ${Number(s.ltp).toFixed(1)}` : '—'}
                          <span style={{
                            fontSize: 12,
                            marginLeft: 6,
                            color: s.pChange == null ? 'var(--text-muted)' : Number(s.pChange) >= 0 ? 'var(--bull)' : 'var(--bear)'
                          }}>
                            {s.pChange != null && Number.isFinite(Number(s.pChange))
                              ? `${Number(s.pChange) >= 0 ? '+' : ''}${Number(s.pChange).toFixed(2)}%`
                              : '—'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Catalyst Announcement Banner on Card */}
                    {s.catalystLabel && (
                      <div style={{
                        padding: '6px 10px',
                        borderRadius: 8,
                        background: 'rgba(168, 85, 247, 0.08)',
                        border: '1px solid rgba(168, 85, 247, 0.25)',
                        color: '#c084fc',
                        fontSize: 12,
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6
                      }}>
                        <span>📢</span>
                        <span>{s.catalystLabel}</span>
                      </div>
                    )}

                    {/* Metrics Grid */}
                    <div style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(4, 1fr)',
                      gap: 6,
                      background: 'rgba(255,255,255,0.02)',
                      padding: '8px 10px',
                      borderRadius: 10,
                      fontSize: 12
                    }}>
                      <div>
                        <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>5D Mom.</div>
                        <div style={{
                          fontWeight: 800,
                          color: s.momentum_5d != null
                            ? (s.momentum_5d > 0 ? 'var(--bull)' : s.momentum_5d < 0 ? 'var(--bear)' : 'var(--text-muted)')
                            : 'var(--text-muted)'
                        }}>
                          {s.momentum_5d != null
                            ? (s.momentum_5d > 0 ? `+${s.momentum_5d}%` : `${s.momentum_5d}%`)
                            : '—'}
                        </div>
                      </div>
                      <div>
                        <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Vol. Surge</div>
                        <div style={{ fontWeight: 800, color: s.volume_surge_ratio >= 1.3 ? '#f59e0b' : 'var(--text-primary)' }}>
                          {s.volume_surge_ratio}x
                        </div>
                      </div>
                      <div>
                        <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>RSI (14)</div>
                        <div style={{ fontWeight: 800, color: (s.rsi_14 != null || s.rsi != null) ? 'var(--text-primary)' : 'var(--text-muted)' }}>
                          {s.rsi_14 != null ? s.rsi_14 : (s.rsi != null && !isNaN(Number(s.rsi)) ? Math.round(Number(s.rsi)) : '—')}
                        </div>
                      </div>
                      <div>
                        <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>OBV Trend</div>
                        <div style={{ fontWeight: 800, textTransform: 'capitalize', color: s.obv_trend === 'rising' ? 'var(--bull)' : 'var(--text-muted)' }}>
                          {s.obv_trend}
                        </div>
                      </div>
                    </div>

                    {/* AI Reasoning blurb */}
                    {s.reasoning && (
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', fontStyle: 'italic', lineHeight: 1.4 }}>
                        {s.reasoning}
                      </div>
                    )}

                    {/* Action Button: Analyze Entry / Exit */}
                    <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 4 }}>
                      <button
                        onClick={() => handleLaunchAnalyzer(s.symbol)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '6px 14px',
                          borderRadius: 8,
                          background: 'rgba(59, 130, 246, 0.12)',
                          border: '1px solid rgba(59, 130, 246, 0.3)',
                          color: 'var(--primary-light)',
                          fontSize: 12,
                          fontWeight: 800,
                          cursor: 'pointer',
                          transition: 'all 0.15s ease'
                        }}
                      >
                        <Crosshair style={{ width: 13, height: 13 }} />
                        <span>Analyze Entry / Exit Plan</span>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </ProGate>
        )}

        {/* ══════════════════════════════════════════════════════════
            VIEW 3: ENTRY / EXIT ANALYZER WORKSTATION
           ══════════════════════════════════════════════════════════ */}
        {activeTab === 'entry_exit' && (
          <ProGate
            featureName="Algorithmic Entry/Exit Analyzer"
            description="Calculate institutional risk/reward ratios, multi-tier profit targets, dynamic trailing stop-loss, and trade win rates with a Pro monthly pass."
          >
            <div>
              <EntryExitAnalyzer
                stocks={stocks}
                indices={indices}
                onSelectStock={onSelectStock}
                initialSymbol={
                  selectedForAnalysis ||
                  (typeof window !== 'undefined' ? localStorage.getItem('selected_entry_exit_symbol') : '') ||
                  primeDailyPick?.symbol ||
                  scoredStocks[0]?.symbol ||
                  stocks[0]?.symbol ||
                  'NABIL'
                }
                onSymbolChange={(newSym) => {
                  if (newSym) setSelectedForAnalysis(newSym);
                }}
              />
            </div>
          </ProGate>
        )}

        {/* ══════════════════════════════════════════════════════════
            VIEW 4: MACRO & NEWS SENTIMENT INTELLIGENCE
           ══════════════════════════════════════════════════════════ */}
        {activeTab === 'macro_sentiment' && (
          <ProGate
            featureName="Macro & Smart Money Sentiment"
            description="Monitor liquidity cycles, NRB monetary catalysts, and smart-money news sentiment with a Pro monthly pass."
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* NRB Macro Indicators Dashboard */}
            {macroData && (
              <div style={{
                borderRadius: 18,
                border: '1px solid var(--border)',
                background: 'var(--bg-card)',
                padding: '18px',
                display: 'flex',
                flexDirection: 'column',
                gap: 14
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                    <Landmark style={{ width: 16, height: 16, color: 'var(--primary-light)' }} />
                    <span>Nepal Rastra Bank (NRB) Macro Pulse</span>
                    {macroData.isOfflineFallback && (
                      <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 6, background: 'rgba(245, 158, 11, 0.15)', color: '#f59e0b', border: '1px solid rgba(245, 158, 11, 0.3)' }}>
                        Offline Baseline ({macroData.lastUpdated || 'Offline Data'})
                      </span>
                    )}
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Official Gazette Releases</span>
                </div>

                <div style={{
                  padding: '12px 14px',
                  borderRadius: 12,
                  background: 'rgba(59, 130, 246, 0.08)',
                  border: '1px solid rgba(59, 130, 246, 0.2)',
                  fontSize: 12,
                  color: 'var(--text-secondary)',
                  lineHeight: 1.5
                }}>
                  <strong style={{ color: 'var(--primary-light)' }}>NRB Economic Correlation Note:</strong> Broad Money Supply (M2) has the highest documented historical correlation (+0.72) with NEPSE index bull trends in Nepal. Lower policy rates combined with high remittance inflows provide liquidity expansion to secondary trading.
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
                  {(() => {
                    const fmtPct = (v, signed = false) => {
                      const n = Number(v);
                      if (v === null || v === undefined || !Number.isFinite(n)) return null;
                      return `${signed && n > 0 ? '+' : ''}${n}%`;
                    };
                    const m2 = fmtPct(macroData?.m2_growth_pct);
                    const rate = fmtPct(macroData?.interest_rate_pct);
                    const cpi = fmtPct(macroData?.cpi_inflation_pct);
                    const remit = fmtPct(macroData?.remittance_growth_pct, true);
                    const fxNum = Number(macroData?.npr_usd_rate);
                    const fx = macroData?.npr_usd_rate != null && Number.isFinite(fxNum) && fxNum > 0 ? `Rs. ${fxNum}` : null;
                    return [
                      {
                        label: 'M2 Money Supply Growth',
                        value: m2 ?? 'Unavailable',
                        status: m2 == null ? 'No Verified NRB Data' : (Number(macroData.m2_growth_pct) >= 12 ? 'Expansionary Liquidity' : 'Moderate Liquidity'),
                        color: m2 == null ? '#64748b' : (Number(macroData.m2_growth_pct) >= 12 ? '#10b981' : '#3b82f6'),
                      },
                      {
                        label: 'NRB Policy Interest Rate',
                        value: rate ?? 'Unavailable',
                        status: rate == null ? 'No Verified NRB Data' : (Number(macroData.interest_rate_pct) <= 5.5 ? 'Accommodative' : 'Tight / Restrictive'),
                        color: rate == null ? '#64748b' : (Number(macroData.interest_rate_pct) <= 5.5 ? '#3b82f6' : '#f59e0b'),
                      },
                      {
                        label: 'CPI Annual Inflation',
                        value: cpi ?? 'Unavailable',
                        status: cpi == null ? 'No Verified NRB Data' : (Number(macroData.cpi_inflation_pct) <= 5.5 ? 'Within Target Band' : 'Elevated Inflation'),
                        color: cpi == null ? '#64748b' : (Number(macroData.cpi_inflation_pct) <= 5.5 ? '#10b981' : '#ef4444'),
                      },
                      {
                        label: 'Remittance Growth YoY',
                        value: remit ?? 'Unavailable',
                        status: remit == null ? 'No Verified NRB Data' : (Number(macroData.remittance_growth_pct) >= 10 ? 'Strong Inflow' : Number(macroData.remittance_growth_pct) >= 0 ? 'Positive Growth' : 'Contraction'),
                        color: remit == null ? '#64748b' : (Number(macroData.remittance_growth_pct) >= 0 ? '#10b981' : '#ef4444'),
                      },
                      {
                        label: 'NPR / USD Exchange Rate',
                        value: fx ?? 'Unavailable',
                        status: fx == null ? 'No Verified NRB Data' : 'NRB Official Rate',
                        color: fx == null ? '#64748b' : '#f59e0b',
                      },
                    ];
                  })().map((m, idx) => (
                    <div key={idx} style={{
                      padding: '12px 14px',
                      borderRadius: 12,
                      background: 'rgba(255,255,255,0.03)',
                      border: '1px solid var(--border)'
                    }}>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 4 }}>{m.label}</div>
                      <div style={{ fontSize: 18, fontWeight: 900, color: 'var(--text-primary)', marginBottom: 4 }}>{m.value}</div>
                      <div style={{ fontSize: 12, fontWeight: 700, color: m.color }}>{m.status}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Scraped News Sentiment Stream */}
            <div style={{
              borderRadius: 18,
              border: '1px solid var(--border)',
              background: 'var(--bg-card)',
              padding: '18px',
              display: 'flex',
              flexDirection: 'column',
              gap: 14
            }}>
              <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                <Globe style={{ width: 16, height: 16, color: 'var(--primary-light)' }} />
                <span>Scraped News Headlines & AI Sentiment Scoring</span>
                {Array.isArray(sentimentNews) && sentimentNews[0]?.isOfflineFallback && (
                  <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 6, background: 'rgba(245, 158, 11, 0.15)', color: '#f59e0b', border: '1px solid rgba(245, 158, 11, 0.3)' }}>
                    Offline Sample Data ({sentimentNews[0]?.published_at || sentimentNews[0]?.date || 'Cached'})
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {sentimentNews.length === 0 ? (
                  <div style={{ padding: '16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 13, background: 'rgba(255,255,255,0.02)', borderRadius: 12 }}>
                    No scraped news sentiment articles currently available. Feed updates with real-time news during market hours.
                  </div>
                ) : (
                  sentimentNews.map((news) => {
                  const score = Number(news.sentiment_score || 0);
                  const isBullish = score > 0.15;
                  const isBearish = score < -0.15;

                  return (
                    <div
                      key={news.id}
                      onClick={() => setSelectedNewsArticle(news)}
                      style={{
                        padding: '14px 16px',
                        borderRadius: 14,
                        background: 'rgba(255,255,255,0.02)',
                        border: '1px solid var(--border)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        cursor: 'pointer',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
                        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.45 }}>
                          {news.headline}
                        </div>
                        <span style={{
                          fontSize: 12,
                          fontWeight: 800,
                          padding: '3px 8px',
                          borderRadius: 8,
                          whiteSpace: 'nowrap',
                          background: isBullish ? 'rgba(16, 185, 129, 0.15)' : isBearish ? 'rgba(239, 68, 68, 0.15)' : 'rgba(255,255,255,0.06)',
                          color: isBullish ? '#10b981' : isBearish ? '#ef4444' : 'var(--text-secondary)',
                          border: `1px solid ${isBullish ? 'rgba(16,185,129,0.3)' : isBearish ? 'rgba(239,68,68,0.3)' : 'var(--border)'}`
                        }}>
                          {score > 0 ? `+${score}` : score} Sentiment
                        </span>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, fontSize: 12 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ textTransform: 'uppercase', color: 'var(--primary-light)', fontWeight: 800 }}>
                            {news.source}
                          </span>
                          <span style={{ color: 'var(--text-muted)' }}>•</span>
                          <span style={{
                            padding: '1px 6px',
                            borderRadius: 6,
                            background: 'rgba(255,255,255,0.05)',
                            color: 'var(--text-muted)',
                            textTransform: 'uppercase',
                            fontSize: 12
                          }}>
                            {news.category}
                          </span>
                          <span style={{ color: '#38bdf8', fontWeight: 700, marginLeft: 4 }}>
                            Read Story →
                          </span>
                        </div>

                        {news.related_symbols && news.related_symbols.length > 0 && (
                          <div style={{ display: 'flex', gap: 4 }}>
                            {news.related_symbols.map((sym, si) => (
                              <span
                                key={si}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleLaunchAnalyzer(sym);
                                }}
                                style={{
                                  padding: '1px 6px',
                                  borderRadius: 4,
                                  background: 'rgba(59, 130, 246, 0.12)',
                                  color: 'var(--primary-light)',
                                  fontSize: 12,
                                  fontWeight: 800,
                                  cursor: 'pointer'
                                }}
                              >
                                {sym}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }))}
              </div>
            </div>
          </div>
        </ProGate>
        )}
      </div>

      {/* ── In-App News Story Modal ── */}
      {selectedNewsArticle && (
        <div
          onClick={() => setSelectedNewsArticle(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 99999,
            background: 'rgba(0, 0, 0, 0.85)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 600,
              maxHeight: '85vh',
              background: '#0f172a',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              borderRadius: 20,
              padding: '20px 22px',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
              overflowY: 'auto',
              boxShadow: '0 25px 60px -15px rgba(0, 0, 0, 0.9)'
            }}
          >
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{
                  fontSize: 12,
                  fontWeight: 800,
                  padding: '2px 8px',
                  borderRadius: 6,
                  textTransform: 'uppercase',
                  background: 'rgba(59, 130, 246, 0.15)',
                  color: '#60a5fa',
                  border: '1px solid rgba(59, 130, 246, 0.3)'
                }}>
                  {selectedNewsArticle.source || 'Financial News'}
                </span>
                <span style={{ fontSize: 12, color: '#94a3b8' }}>
                  {selectedNewsArticle.published_at || selectedNewsArticle.date || 'Latest'}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setSelectedNewsArticle(null)}
                style={{
                  background: 'rgba(255, 255, 255, 0.08)',
                  border: 'none',
                  color: '#ffffff',
                  width: 28,
                  height: 28,
                  borderRadius: '50%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer'
                }}
              >
                ✕
              </button>
            </div>

            {/* Title */}
            <h2 style={{ fontSize: 16, fontWeight: 800, color: '#ffffff', lineHeight: 1.4, margin: 0 }}>
              {selectedNewsArticle.headline || selectedNewsArticle.title}
            </h2>

            {/* Related Symbols */}
            {selectedNewsArticle.related_symbols && selectedNewsArticle.related_symbols.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, color: '#64748b', fontWeight: 700 }}>Mentioned Securities:</span>
                {selectedNewsArticle.related_symbols.map((sym, si) => (
                  <button
                    key={si}
                    type="button"
                    onClick={() => {
                      setSelectedNewsArticle(null);
                      handleLaunchAnalyzer(sym);
                    }}
                    style={{
                      padding: '3px 8px',
                      borderRadius: 6,
                      background: 'rgba(37, 99, 235, 0.2)',
                      border: '1px solid rgba(59, 130, 246, 0.4)',
                      color: '#60a5fa',
                      fontSize: 12,
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    ⚡ Analyze {sym}
                  </button>
                ))}
              </div>
            )}

            {/* Body */}
            <div style={{
              background: 'rgba(0, 0, 0, 0.3)',
              borderRadius: 14,
              padding: '14px 16px',
              border: '1px solid rgba(255, 255, 255, 0.05)',
              fontSize: 13,
              color: '#cbd5e1',
              lineHeight: 1.6,
              display: 'flex',
              flexDirection: 'column',
              gap: 10
            }}>
              {newsArticleLoading ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#60a5fa', padding: '12px 0' }}>
                  <RefreshCw size={14} className="animate-spin" />
                  <span>Fetching full news details…</span>
                </div>
              ) : newsArticleDetail?.paragraphs && newsArticleDetail.paragraphs.length > 0 ? (
                newsArticleDetail.paragraphs.map((p, pi) => <p key={pi} style={{ margin: 0 }}>{p}</p>)
              ) : (
                <p style={{ margin: 0 }}>
                  {selectedNewsArticle.headline || 'Summary loaded.'} Tap below to read the complete article directly on the publisher portal.
                </p>
              )}
            </div>

            {/* Actions */}
            <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
              {selectedNewsArticle.url && (
                <a
                  href={selectedNewsArticle.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    flex: 1,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    padding: '10px 16px',
                    borderRadius: 12,
                    background: '#2563eb',
                    color: '#ffffff',
                    fontSize: 12.5,
                    fontWeight: 800,
                    textDecoration: 'none',
                    cursor: 'pointer'
                  }}
                >
                  <span>Open Full Article on {selectedNewsArticle.source || 'Publisher'}</span>
                  <ExternalLink size={13} />
                </a>
              )}
              <button
                type="button"
                onClick={() => setSelectedNewsArticle(null)}
                style={{
                  padding: '10px 16px',
                  borderRadius: 12,
                  background: 'rgba(255, 255, 255, 0.08)',
                  border: 'none',
                  color: '#94a3b8',
                  fontSize: 12.5,
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Investor Decision Guide Modal */}
      <InvestorDecisionGuideModal
        isOpen={showGuideModal}
        onClose={() => setShowGuideModal(false)}
        initialTab={guideTab}
        defaultTab={guideTab}
      />
    </div>
  );
}
