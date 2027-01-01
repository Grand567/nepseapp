// PRODUCTION-GRADE NEPSE SERVICES HUB — FIXED & FULLY WIRED (90+ services)
// Fix summary vs original ServicesHub.jsx:
// 1. Every filter now runs on ENRICHED data (dpi, rsi, macd, technicalScore,
//    volumeZScore, stealthAccumulation, candlestickPattern…) computed in liveData.ts
// 2. All fetchers (fetchLiveMarket, fetchMarketSummary, …) hit real NEPSE routes
//    with CORS-proxy + timeout, then fall back to deterministic simulation —
//    so no tab ever renders blank.
// 3. Missing mappings fixed: Dividend/SIP calculators, pe-ranking, live-market,
//    market-summary, top-volume/turnover/transactions, sector-rotation, api-status…
// 4. Detail view + hub view use Tailwind (no inline-style fragility).
import './servicesHub.css';
import { useMemo, useState, useEffect, useRef, Suspense, type ComponentType } from 'react';
import { retryableLazy } from '../utils/retryableLazy';
import {
  Search, ChevronLeft, ChevronDown, Check, Activity, TrendingUp, TrendingDown,
  Zap, Flame, Award, Users, Radio, Compass, Layers, Shield,
  ArrowLeftRight, ArrowUp, DollarSign, Target, PieChart, Calculator,
  Wallet, Newspaper, Building2, Briefcase, Sparkles, Rocket, Percent,
  FileText, Eye, Calendar, Landmark, Coins, Receipt, BookOpen, RefreshCw,
  Crown, Heart, Scale, SlidersHorizontal, Clock, Bell, Lock,
  LayoutGrid, Gauge, Crosshair, Brain, Gem, Banknote, Filter, Settings,
  GitBranch, BellRing, ScanLine, LayoutDashboard, ShieldCheck, Bot, BarChart3,
  ExternalLink, AlertTriangle,
} from 'lucide-react';
const NepseAgentDashboard = retryableLazy(() => import('./NepseAgentDashboard')) as unknown as ComponentType<any>;
const MultiStockCompareService = retryableLazy(() => import('./MultiStockCompareService')) as unknown as ComponentType<any>;
const PortfolioTaxXRayService = retryableLazy(() => import('./PortfolioTaxXRayService')) as unknown as ComponentType<any>;
const AlgorithmicSignalTrackRecord = retryableLazy(() => import('./AlgorithmicSignalTrackRecord').then(m => ({ default: m.AlgorithmicSignalTrackRecord }))) as unknown as ComponentType<any>;
import { FloorsheetServiceTab } from './FloorsheetServiceTab';
import type { LucideIcon } from 'lucide-react';
import { triggerHaptic } from '../utils/haptics';
import {
  UniversalScreener, StockMomentumAnalyzer, MarketSummaryService, TopPerformersService,
  IPOTracker, NewsService, SectorHeatmap, FloorSheetService, CompareStocks,
  PortfolioTool, WatchlistTool, TradeNotesTool, AlertsTool,
  ApiStatusService, BrokersDirectoryService, IPOPipelineService, MutualFundsService,
  LiveFloorsheetService, SectorHeatmapService, BrokerAnalysisService,
  BrokerHeatmapService, BrokerFavouritesService, MarketDepthService, PrimePickService,
} from './services';
import IPOList from './IPOList';
import { useBackHandler, useNavigation } from '../context/NavigationContext';
import {
  SNIPER_KIT_SERVICE_IDS,
  getSniperFocusMode,
  setSniperFocusMode,
  SNIPER_MODE_EVENT,
} from '../utils/sniperModePreference.js';
import { GrahamValuation, BrokerageCalculator, DividendCalculator, SIPCalculator, RiskRewardCalculator, BonusAdjustmentCalculator, RightAdjustmentCalculator, MarginLoanCalculator, StockSplitCalculator, WaccAveragingCalculator } from './calculators';
import { NEPSE_UNIVERSE } from '../data/nepseUniverse';
const EntryExitAnalyzer = retryableLazy(() => import('./EntryExitAnalyzer').then(m => ({ default: m.EntryExitAnalyzer }))) as unknown as ComponentType<any>;
const ShortTermProfitPlan = retryableLazy(() => import('./ShortTermProfitPlan')) as unknown as ComponentType<any>;
const DividendHistoryPanel = retryableLazy(() => import('./DividendHistoryPanel').then(m => ({ default: m.DividendHistoryPanel }))) as unknown as ComponentType<any>;
const RegulatoryHub = retryableLazy(() => import('./RegulatoryHub').then(m => ({ default: m.RegulatoryHub }))) as unknown as ComponentType<any>;
const TradingViewChartService = retryableLazy(() => import('./TradingViewChartService').then(m => ({ default: m.TradingViewChartService }))) as unknown as ComponentType<any>;
import { isPureNepseEquity } from '../utils/nepseEquityFilter.js';
const FibonacciCalculatorService = retryableLazy(() => import('./FibonacciCalculatorService').then(m => ({ default: m.FibonacciCalculatorService }))) as unknown as ComponentType<any>;
const SeasonalityAnalyticsService = retryableLazy(() => import('./SeasonalityAnalyticsService').then(m => ({ default: m.SeasonalityAnalyticsService }))) as unknown as ComponentType<any>;
const PromoterSharesService = retryableLazy(() => import('./PromoterSharesService').then(m => ({ default: m.PromoterSharesService }))) as unknown as ComponentType<any>;
const StrategyLabService = retryableLazy(() => import('./StrategyLabService').then(m => ({ default: m.StrategyLabService }))) as unknown as ComponentType<any>;
const BacktestReportScreen = retryableLazy(() => import('./BacktestReportScreen').then(m => ({ default: m.BacktestReportScreen }))) as unknown as ComponentType<any>;
const PaperTradingJournalScreen = retryableLazy(() => import('./PaperTradingJournalScreen').then(m => ({ default: m.PaperTradingJournalScreen }))) as unknown as ComponentType<any>;
const SwingTradeSelectorView = retryableLazy(() => import('./swing/SwingTradeSelectorView')) as unknown as ComponentType<any>;
import { ErrorBoundary } from './ErrorBoundary';
const StockSelectionScreener = retryableLazy(() => import('./StockSelectionScreener').then(m => ({ default: m.StockSelectionScreener }))) as unknown as ComponentType<any>;
const BrokerAccumulationView = retryableLazy(() => import('./BrokerAccumulationView').then(m => ({ default: m.BrokerAccumulationView }))) as unknown as ComponentType<any>;
import { WatchlistEntryAlertModal } from './WatchlistEntryAlertModal';
import { getProxyBase } from '../utils/proxyBase.js';
import { getHistoricalSubfileDirect } from '../utils/localLedgerManager';
import { PreferencesSettingsService } from './PreferencesSettingsService';
import { GlossaryGuideService } from './GlossaryGuideService';
const BrokerFlowDominanceService = retryableLazy(() => import('./BrokerFlowDominanceService').then(m => ({ default: m.BrokerFlowDominanceService }))) as unknown as ComponentType<any>;
import { AlphaPlaybookService } from './AlphaPlaybookService';
const AccumulationDistributionRadar = retryableLazy(() => import('./AccumulationDistributionRadar').then(m => ({ default: m.AccumulationDistributionRadar }))) as unknown as ComponentType<any>;
import BrokerSmartFlowTracker from './BrokerSmartFlowTracker';
const BreakoutTrapRadar = retryableLazy(() => import('./BreakoutTrapRadar').then(m => ({ default: m.BreakoutTrapRadar }))) as unknown as ComponentType<any>;
import { MultibaggerHunterService } from './MultibaggerHunterService';
import { MinerviniLeaderboard } from './MinerviniLeaderboard';
const Master100ProfitWorkstation = retryableLazy(() => import('./Master100ProfitWorkstation').then(m => ({ default: m.Master100ProfitWorkstation }))) as unknown as ComponentType<any>;
const BulkTransactionsService = retryableLazy(() => import('./BulkTransactionsService')) as unknown as ComponentType<any>;
const RsRatingService = retryableLazy(() => import('./RsRatingService')) as unknown as ComponentType<any>;
const DivergenceAndFreshSignalsService = retryableLazy(() => import('./DivergenceAndFreshSignalsService')) as unknown as ComponentType<any>;
const SmartMoneyPlayersService = retryableLazy(() => import('./SmartMoneyPlayersService')) as unknown as ComponentType<any>;
const DividendAndLockinService = retryableLazy(() => import('./DividendAndLockinService')) as unknown as ComponentType<any>;
const CustomTechnicalScreener = retryableLazy(() => import('./CustomTechnicalScreener')) as unknown as ComponentType<any>;
const AlphaSniperService = retryableLazy(() => import('./AlphaSniperService')) as unknown as ComponentType<any>;
import {
  CandlestickPatternScannerService,
  TechnicalRatingsGaugeService,
  GdpVsNepseMacroService
} from './ShareHubScannersSuite';
import ProGate from './ProGate';
import SectorWiseADService from './SectorWiseADService';
import { fetchMarketWideBrokerSummaryMap, fetchAvailableTradingDates, fetchLiveMarketData, getCachedRealPriceHistory } from '../utils/liveData';
import {
  evaluateBollingerScan,
  evaluateEmaSmaCross,
  evaluateDowSignal,
  evaluateSupportSetup,
  evaluateConsolidation,
  evaluateNextBreakout,
  evaluateTrendlineBreakout,
  evaluateStrongTrend,
  evaluatePriceVolumeConfirm,
  evaluateSupportResistanceLevels,
  evaluateSipQuality,
  evaluateReversalSetup,
  evaluateParallelChannel,
  evaluateVolumeSpread,
} from '../utils/scannerEvaluators';
import CapitalRiskSimulatorView from './CapitalRiskSimulatorView';

const getCachedCandlesFor = (s: any) => {
  const sym = String(s?.symbol || '').toUpperCase().trim();
  if (Array.isArray(s?.history) && s.history.length >= 10) return s.history;
  return sym ? getCachedRealPriceHistory(sym) : null;
};

export const PRO_SERVICE_IDS = new Set<string>([
  'alpha-sniper',
  'broker-smart-flow',
  'master-100-profit',
  'multibagger-hunter',
  'minervini-leaderboard',
  'short-term-profit-plan',
  'daily-prime-pick',
  'prime-breakout-pick',
  'entry-exit-analyzer',
  'stock-momentum',
  'stealth-accumulation-tracker',
  'graham-intrinsic',
  'decision-probability',
  'broker-analysis',
  'broker-favourites',
  'zero-sum-floorsheet',
  'broker-flow',
  'broker-heatmap',
  'broker-dominance',
  'aggressive-accumulators',
  'aggressive-holdings',
  'distribution-leaders',
  'strategy-lab',
  'ai-momentum',
  'breakout-stocks',
  'volume-shockers',
  'circuit-setup',
  'ai-agent-dossier',
  'signals-track-record',
  'magnetic-support',
  'breakable-resistance',
  'breakdown-stocks',
  'volatile-stocks',
  'smart-trade-journal',
  'hot-trending-stock',
  'bulk-transactions',
  'unusual-trades',
  'players-choices',
  'rs-rating',
  'relative-strength',
  'divergence-signals',
  'fresh-indicators',
  'custom-screener',
  'dividend-kings',
  'mutual-funds-unlock',
  'stockwise-analysis',
  'consolidating-stocks',
  'volume-scanner',
]);

// ── Shared colors (solid, no gradients) ──
const COLORS: Record<string, { bg: string; border: string; text: string }> = {
  emerald: { bg: 'rgba(16,185,129,0.12)', border: 'rgba(16,185,129,0.35)', text: '#34d399' },
  rose: { bg: 'rgba(244,63,94,0.12)', border: 'rgba(244,63,94,0.35)', text: '#fb7185' },
  yellow: { bg: 'rgba(234,179,8,0.12)', border: 'rgba(234,179,8,0.35)', text: '#facc15' },
  purple: { bg: 'rgba(168,85,247,0.14)', border: 'rgba(168,85,247,0.35)', text: '#c084fc' },
  cyan: { bg: 'rgba(6,182,212,0.12)', border: 'rgba(6,182,212,0.35)', text: '#22d3ee' },
  pink: { bg: 'rgba(236,72,153,0.12)', border: 'rgba(236,72,153,0.35)', text: '#f472b6' },
  teal: { bg: 'rgba(20,184,166,0.12)', border: 'rgba(20,184,166,0.35)', text: '#2dd4bf' },
  blue: { bg: 'rgba(59,130,246,0.14)', border: 'rgba(59,130,246,0.35)', text: '#60a5fa' },
  orange: { bg: 'rgba(249,115,22,0.12)', border: 'rgba(249,115,22,0.35)', text: '#fb923c' },
  amber: { bg: 'rgba(245,158,11,0.12)', border: 'rgba(245,158,11,0.35)', text: '#fbbf24' },
  indigo: { bg: 'rgba(99,102,241,0.14)', border: 'rgba(99,102,241,0.35)', text: '#818cf8' },
};

const CATEGORY_MAP: Record<string, string> = {
  'featured': 'trading',
  'traders': 'trading',
  'trade-lab': 'trading',
  'scanner': 'trading',
  'analytics': 'valuation',
  'trade-tools': 'calculators',
  'live-data': 'market',
  'information': 'market',
  'smart-money': 'smart-money',
  'regulatory': 'regulatory',
  'desk': 'desk',
  'system': 'market',
};

export const getServiceCategory = (s: { id: string; cat: string }): string => {
  if (['swing-trade-selector', 'master-100-profit', 'multibagger-hunter', 'minervini-leaderboard', 'daily-prime-pick', 'short-term-profit-plan', 'entry-exit-analyzer', 'stock-momentum', 'decision-probability', 'stealth-accumulation-tracker', 'graham-intrinsic', 'dividend-history', 'seasonality', 'gdp-vs-nepse', 'strategy-lab', 'backtest-report', 'paper-trading-journal', 'stock-selection-screener', 'stock-screener', 'broker-accumulation-view', 'watchlist-entry-alerts', 'ai-agent-dossier', 'signals-track-record', 'alpha-playbook'].includes(s.id)) {
    return 'flagship';
  }
  if (['regulatory-hub', 'nrb-safety-shield', 'nrb-forex', 'bullion-rates', 'regulatory-circulars', 'nrb-indicators'].includes(s.id)) {
    return 'regulatory';
  }
  if (['broker-smart-flow', 'broker-analysis', 'broker-favourites', 'zero-sum-floorsheet', 'broker-flow', 'broker-heatmap', 'broker-dominance', 'broker-top10', 'aggressive-accumulators', 'aggressive-holdings', 'distribution-leaders', 'matching-buy-sell', 'slow-accumulation', 'unusual-trades', 'sector-wise-ad', 'smart-money', 'players-choices', 'whale-daily-archive', 'daily-whale-tracker'].includes(s.id)) {
    return 'smart-money';
  }
  if (s.id === 'calculator' || s.id === 'margin-loan' || s.id.includes('calc') || s.id.includes('adjustment') || s.id === 'stock-split' || s.id === 'wacc-averaging' || s.id === 'risk-reward' || s.id === 'capital-simulator' || s.id === 'compare-stocks' || s.id === 'sip-in-stocks') {
    return 'calculators';
  }
  if (['portfolio', 'watchlist', 'trade-notes', 'smart-trade-journal', 'stock-alerts', 'smart-portfolio', 'target-alert', 'credentials', 'apply-history', 'edit', 'preferences', 'system-health'].includes(s.id)) {
    return 'desk';
  }
  if (['live-market', 'market-summary', 'sector-heatmap', 'sector-rotation', 'market-indices', 'top-gainers', 'top-losers', 'volume-leaders', 'top-volume', 'turnover-leaders', 'top-turnover', 'top-transactions', 'top-traded', 'live-nepse', '52w-high', '52w-low', 'floor-sheet', 'market-depth', 'ipo-current', 'ipo-fpo-alert', 'ipo-result', 'ipo-results', 'ipo-pipeline', 'news', 'nepse-news', 'brokers', 'mero-share', 'beginners-guide', 'api-status'].includes(s.id)) {
    return 'market';
  }
  if (['dividend-kings', 'fundamentals-pro', 'pe-ranking', 'float-analytics', 'dividend-leaders', 'fundamental-scanner', 'stock-capitalization', 'comparable-stock', 'investment-picks', 'stocks-by-market-cap', 'promoter-shares', 'mutual-funds-unlock', 'lynch-garp', 'equity-risk-premium', 'stockwise-analysis'].includes(s.id)) {
    return 'valuation';
  }
  return 'trading';
};

// Services where historical date filtering and multi-session interpretation are strictly necessary.
// For all other services (calculators, tools, IPO portals, current screeners, notes), the date filter is omitted
// and the tool cleanly renders the verified latest session data only.
export const HISTORICAL_SESSION_SERVICE_IDS = new Set([
  // Core Floor Sheet & Order Tape
  'floor-sheet',
  'zero-sum-floorsheet',
  'floorsheet-hub',
  'unusual-trades',
  'whale-scanner',
  // Smart Money & Broker Intelligence
  'broker-flow',
  'broker-smart-flow',
  'broker-analysis',
  'broker-dominance',
  'broker-top10',
  'broker-heatmap',
  'broker-favourites',
  'whale-daily-archive',
  'daily-whale-tracker',
  'matching-buy-sell',
  'aggressive-accumulators',
  'aggressive-holdings',
  'distribution-leaders',
  'slow-accumulation',
  'stealth-accumulation',
  'stealth-accumulation-tracker',
  'sector-wise-ad',
  // Market Session Summaries & Leaderboards
  'live-market',
  'market-summary',
  'today-prices',
  'top-gainers',
  'top-losers',
  'top-volume',
  'volume-leaders',
  'top-turnover',
  'turnover-leaders',
  'top-transactions',
  // Sector Dynamics
  'sector-rotation',
  'sector-heatmap',
]);

const FILTER_TABS = [
  { id: 'all', label: 'All Tools', icon: Sparkles },
  { id: 'sniper-kit', label: '7–10D Sniper Kit (5)', icon: Crosshair },
  { id: 'flagship', label: 'Flagship Suites', icon: Sparkles },
  { id: 'smart-money', label: 'Smart Money', icon: Crown },
  { id: 'trading', label: 'Trading & Setups', icon: TrendingUp },
  { id: 'valuation', label: 'Valuation & Picks', icon: Award },
  { id: 'regulatory', label: 'NRB & Regulatory', icon: Landmark },
  { id: 'market', label: 'Market & Primary', icon: Activity },
  { id: 'calculators', label: 'Calculators', icon: Calculator },
  { id: 'desk', label: 'My Desk', icon: Briefcase },
];

const CATEGORIES = [
  { id: 'flagship', title: '⭐ Flagship Analytical Suites', subtitle: 'Core decision-making powerhouses: Multi-Timeframe Momentum, Entry/Exit Target Analyzer, Stealth Accumulation & Benjamin Graham Valuation.' },
  { id: 'smart-money', title: 'Smart Money & Institutional Flow', subtitle: 'Stealth accumulation tracking, broker dominance, aggressive buy/sell & live contract flows.' },
  { id: 'trading', title: 'Trading & Technical Setups', subtitle: 'Breakout scanners, AI momentum setups, pattern recognition, circuit radars & support/resistance.' },
  { id: 'valuation', title: 'Valuation & Fundamental Picks', subtitle: 'Intrinsic value models, PE rankings, dividend kings, corporate dividend history & balance sheet scanners.' },
  { id: 'regulatory', title: 'NRB & SEBON Regulatory Hub', subtitle: 'Live NRB Forex rates & converter, central bank monetary policy indicators, bullion benchmark & official circulars.' },
  { id: 'market', title: 'Market Data & Primary Market', subtitle: 'Live floor sheets, sector heatmaps, market depth, active IPOs, pipeline queue & live market news.' },
  { id: 'calculators', title: 'Trading Calculators', subtitle: 'SEBON brokerage, NRB margin lending, dividend yield, bonus/right adjustments & SIP.' },
  { id: 'desk', title: 'Your Personal Desk', subtitle: 'Custom watchlists, portfolio tracker, trade journal notes & price alerts.' },
];

interface ServiceDef { id: string; name: string; icon: LucideIcon; color: string; cat: string; star?: boolean; }

const ALL_SERVICES: ServiceDef[] = [
  // ── 1. Flagship Analytical Suites (15 Tools) ──
  { id: 'swing-trade-selector',       name: '🎯 Short-Term Swing Selector & Edge Validator', icon: Target,             color: 'rose',    cat: 'flagship', star: true },
  { id: 'alpha-sniper',               name: 'Alpha Sniper · 15D SM13',                      icon: Crosshair,          color: 'emerald', cat: 'flagship', star: true },
  { id: 'master-100-profit',          name: '👑 Master Quantitative Alpha Engine',          icon: Crown,              color: 'emerald', cat: 'flagship', star: true },
  { id: 'multibagger-hunter',         name: '🎯 8-Gate Multibagger Hunter Screener',        icon: Target,             color: 'rose',    cat: 'flagship', star: true },
  { id: 'minervini-leaderboard',      name: '🏆 Minervini Stage 2 Leader Board + OAMI',     icon: Award,              color: 'purple',  cat: 'flagship', star: true },
  { id: 'daily-prime-pick',           name: 'Daily Prime Breakout & Buy-Zone Pick',          icon: Flame,              color: 'emerald', cat: 'flagship', star: true },
  { id: 'short-term-profit-plan',     name: '1–2W Short-Term Profit Plan',                  icon: Zap,                color: 'yellow',  cat: 'flagship', star: true },
  { id: 'entry-exit-analyzer',        name: 'Entry/Exit Analyzer & Target Matrix',          icon: Target,             color: 'emerald', cat: 'flagship', star: true },
  { id: 'stock-momentum',             name: 'Multi-Timeframe Momentum Analyzer',            icon: Clock,              color: 'yellow',  cat: 'flagship', star: true },
  { id: 'stealth-accumulation-tracker', name: 'Accumulation & Distribution Radar',          icon: Crosshair,          color: 'emerald', cat: 'flagship', star: true },
  { id: 'graham-intrinsic',           name: 'Graham Intrinsic Value Calculator',            icon: Award,              color: 'blue',    cat: 'flagship', star: true },
  { id: 'gdp-vs-nepse',               name: 'GDP vs NEPSE (Buffett Indicator)',             icon: Landmark,           color: 'cyan',    cat: 'flagship', star: true },
  { id: 'decision-probability',       name: 'Decision Probability Index (DPI 0–100)',       icon: Target,             color: 'purple',  cat: 'flagship', star: true },
  { id: 'seasonality',                name: 'NEPSE 10-Year Seasonality Analytics',          icon: Calendar,           color: 'cyan',    cat: 'flagship', star: true },
  { id: 'strategy-lab',               name: 'Strategy Lab Backtesting Engine',              icon: Brain,              color: 'orange',  cat: 'flagship', star: true },
  { id: 'backtest-report',            name: 'Backtest Engine & Walk-Forward Report',        icon: BarChart3,          color: 'orange',  cat: 'flagship', star: true },
  { id: 'paper-trading-journal',      name: 'Paper Trading Mode & Trade Journal',           icon: BookOpen,           color: 'emerald', cat: 'flagship', star: true },
  { id: 'stock-selection-screener',   name: 'Stock Selection Screener & Scoring',          icon: Filter,             color: 'emerald', cat: 'flagship', star: true },
  { id: 'broker-accumulation-view',   name: 'Broker Accumulation & CR5 Telemetry',          icon: Users,              color: 'purple',  cat: 'flagship', star: true },
  { id: 'watchlist-entry-alerts',     name: 'Watchlist Entry & Risk Alerts',                icon: BellRing,           color: 'rose',    cat: 'flagship', star: true },
  { id: 'ai-agent-dossier',           name: 'Autonomous AI Scrip Intelligence Agent',      icon: Bot,                color: 'emerald', cat: 'flagship', star: true },
  { id: 'signals-track-record',       name: 'Algorithmic Signal Track Record & Audit',       icon: ShieldCheck,        color: 'teal',    cat: 'flagship', star: true },
  { id: 'alpha-playbook',             name: '⚡ Alpha Playbook: 5-Step Edge Execution Plan',  icon: BookOpen,           color: 'emerald', cat: 'flagship', star: true },

  // ── 2. Smart Money & Institutional Flow (10 Flagship Tools) ──
  { id: 'broker-smart-flow',          name: '⚡ Broker Smart Flow & Early Ignition Workstation', icon: Zap,    color: 'emerald', cat: 'smart-money', star: true },
  { id: 'bulk-transactions',          name: '🏛️ Bulk Market Transactions (Self-Cross Guard)', icon: Layers,     color: 'amber',   cat: 'smart-money', star: true },
  { id: 'whale-daily-archive',        name: 'Daily Top 5 Whale Archive (दैनिक ह्वेल)',       icon: Calendar,           color: 'emerald', cat: 'smart-money', star: true },
  { id: 'unusual-trades',             name: '⚡ Unusual Trades Anomaly Radar (Z ≥ 2.5σ)',     icon: Zap,                color: 'yellow',  cat: 'smart-money', star: true },
  { id: 'players-choices',            name: 'Smart Money / Big Players Choices',            icon: Crown,              color: 'yellow',  cat: 'smart-money', star: true },
  { id: 'broker-analysis',            name: 'Broker A/D Flow Analysis',                     icon: Users,              color: 'purple',  cat: 'smart-money', star: true },
  { id: 'broker-dominance',           name: 'Broker Dominance & Cornering (BCR3)',          icon: Award,              color: 'blue',    cat: 'smart-money', star: true },
  { id: 'distribution-leaders',       name: '🚨 Distribution Leaders & Smart Money Exit Radar', icon: AlertTriangle, color: 'rose', cat: 'smart-money', star: true },
  { id: 'broker-top10',               name: 'Broker Top 10 Stocks (Brokers 58, 45, 34)',    icon: BarChart3,          color: 'amber',   cat: 'smart-money', star: true },
  { id: 'broker-heatmap',             name: 'Broker Network Heatmap',                       icon: LayoutGrid,         color: 'purple',  cat: 'smart-money', star: true },
  { id: 'broker-favourites',          name: 'Broker Historical Favourites',                 icon: Heart,              color: 'pink',    cat: 'smart-money', star: true },
  { id: 'broker-flow',                name: 'Institutional Broker Flow Telemetry',          icon: Activity,           color: 'blue',    cat: 'smart-money', star: true },
  { id: 'sector-wise-ad',             name: 'Sector-Wise Accumulation / Distribution',      icon: Layers,             color: 'emerald', cat: 'smart-money', star: true },

  // ── 3. Trading & Technical Setups (35 Tools) ──
  { id: 'candlestick-patterns',       name: '28 Candlestick Patterns Scanner',              icon: Compass,            color: 'pink',    cat: 'trading', star: true },
  { id: 'technical-ratings',          name: 'Technical Speedometer (12 Indicators)',        icon: Gauge,              color: 'emerald', cat: 'trading', star: true },
  { id: 'breakout-stocks',            name: 'Breakout & Trap Radar',                        icon: Zap,                color: 'purple',  cat: 'trading', star: true },
  { id: 'next-breakouts',             name: 'Coiling Under Resistance (Pre-Breakout)',      icon: Target,             color: 'emerald', cat: 'trading', star: true },
  { id: 'breakout-tradable',          name: 'Real-Time Breakout Scanner',                   icon: Flame,              color: 'rose',    cat: 'trading', star: true },
  { id: 'trendline-breakout',         name: 'Trendline Breakout with Volume',               icon: TrendingUp,         color: 'cyan',    cat: 'trading', star: true },
  { id: 'consolidating-stocks',       name: 'Consolidating & Coiling Base',                 icon: Layers,             color: 'teal',    cat: 'trading', star: true },
  { id: 'consolidating-picks',        name: 'Ultra-Tight Volatility Contraction Picks',     icon: SlidersHorizontal,  color: 'blue',    cat: 'trading', star: true },
  { id: 'circuit-setup',              name: 'Circuit Setup Radar (±15% Daily Limit)',       icon: Radio,              color: 'cyan',    cat: 'trading', star: true },
  { id: 'volume-shockers',            name: 'Volume Shockers & Z-Score Anomaly',            icon: Zap,                color: 'yellow',  cat: 'trading', star: true },
  { id: 'relative-strength',          name: 'Relative Strength (Mansfield Alpha vs NEPSE)', icon: TrendingUp,         color: 'emerald', cat: 'trading', star: true },
  { id: 'rs-rating',                  name: '🏆 IBD Relative Strength Rating (1–99 Ranking)', icon: Award,              color: 'emerald', cat: 'trading', star: true },
  { id: 'divergence-signals',         name: '📐 Divergence Signals (RSI · MACD · MFI)',       icon: Activity,           color: 'sky',     cat: 'trading', star: true },
  { id: 'fresh-indicators',           name: '✨ Fresh Indicator Crossovers (T-1 → Today)',    icon: Activity,           color: 'cyan',    cat: 'trading', star: true },
  { id: 'custom-screener',            name: '🎛️ Custom Technical Screener (AND/OR Builder)',  icon: Filter,             color: 'indigo',  cat: 'trading', star: true },
  { id: 'support-resistance',         name: '52W Support & Resistance Radar',               icon: Crosshair,          color: 'rose',    cat: 'trading', star: true },
  { id: 'support-setups',             name: 'Basing Near Support (Swing Setups)',           icon: Shield,             color: 'emerald', cat: 'trading', star: true },
  { id: 'magnetic-support',           name: 'Drabyashree Magnetic Support Anchors',         icon: Target,             color: 'emerald', cat: 'trading', star: true },
  { id: 'breakable-resistance',       name: 'Drabyashree Breakable Resistance Radar',       icon: Zap,                color: 'yellow',  cat: 'trading', star: true },
  { id: 'breakdown-stocks',           name: 'Drabyashree Breakdown & Selloff Radar',       icon: TrendingDown,       color: 'rose',    cat: 'trading', star: true },
  { id: 'volatile-stocks',            name: 'Drabyashree High Volatility & ATR Movers',    icon: Activity,           color: 'purple',  cat: 'trading', star: true },
  { id: 'hot-trending-stock',         name: 'Drabyashree Hot Trending Velocity Screener',   icon: Flame,              color: 'orange',  cat: 'trading', star: true },
  { id: 'ai-momentum',                name: 'AI Momentum with Volume Confirmation',         icon: Zap,                color: 'emerald', cat: 'trading', star: true },
  { id: 'hot-stocks',                 name: 'Hot Stocks Today (Turnover + Surge)',          icon: Flame,              color: 'yellow',  cat: 'trading', star: true },
  { id: 'price-vs-volume',            name: 'Price Rise Confirmed by Volume (PVA)',         icon: TrendingUp,         color: 'teal',    cat: 'trading', star: true },
  { id: 'volume-spread',              name: 'Volume Spread Analysis (VSA Wyckoff)',         icon: BarChart3,          color: 'cyan',    cat: 'trading', star: true },
  { id: 'rsi-filter',                 name: 'Full-Board Multi-Zone RSI Scanner',            icon: Compass,            color: 'blue',    cat: 'trading', star: true },
  { id: 'macd-signal',                name: 'MACD Bullish Momentum Expansion',              icon: Activity,           color: 'purple',  cat: 'trading', star: true },
  { id: 'ema-scanner',                name: 'EMA-20 Short-Term Trend Confirmation',         icon: TrendingUp,         color: 'emerald', cat: 'trading', star: true },
  { id: 'ema-sma-scanner',            name: 'Golden Cross Scanner (EMA-20 > SMA-50)',       icon: SlidersHorizontal,  color: 'yellow',  cat: 'trading', star: true },
  { id: 'bollinger-scanner',          name: 'Bollinger Bands Squeeze & Expansion',          icon: Layers,             color: 'pink',    cat: 'trading', star: true },
  { id: 'volume-scanner',             name: 'Top 30 High-Volume Board',                     icon: Activity,           color: 'cyan',    cat: 'trading', star: true },
  { id: 'pivot-points',               name: 'Classic Floor Pivot Points (R1/S1/P)',         icon: Target,             color: 'rose',    cat: 'trading', star: true },
  { id: 'fibonacci-levels',           name: 'Fibonacci Retracement & Extension Levels',     icon: SlidersHorizontal,  color: 'purple',  cat: 'trading', star: true },
  { id: 'dow-signals',                name: 'Dow Theory Trend Confirmation (HH/HL)',        icon: TrendingUp,         color: 'blue',    cat: 'trading', star: true },
  { id: 'parallel-channel',           name: 'Regression & Parallel Channel Scanner',        icon: Layers,             color: 'teal',    cat: 'trading', star: true },
  { id: 'trend-continuation',         name: 'Trend Continuation (Flags & Pennants)',        icon: TrendingUp,         color: 'emerald', cat: 'trading', star: true },
  { id: 'strong-trend',               name: 'Strong Directional Trend Leaders',             icon: Flame,              color: 'orange',  cat: 'trading', star: true },
  { id: 'reversal-scanner',           name: 'Bullish Reversal & Oversold Bounce Scanner',   icon: TrendingUp,         color: 'emerald', cat: 'trading', star: true },
  { id: 'advanced-charts',            name: 'Interactive TradingView Charting Engine',      icon: BarChart3,          color: 'cyan',    cat: 'trading', star: true },

  // ── 4. Valuation & Fundamental Picks (16 Tools) ──
  { id: 'dividend-history',           name: 'Corporate Dividend Track Record',              icon: TrendingUp,         color: 'emerald', cat: 'valuation', star: true },
  { id: 'dividend-kings',             name: 'Dividend Kings & High Yield Compounders',      icon: Award,              color: 'emerald', cat: 'valuation', star: true },
  { id: 'dividend-leaders',           name: 'Top Earnings Capacity Dividend Leaders',       icon: Coins,              color: 'yellow',  cat: 'valuation', star: true },
  { id: 'fundamentals-pro',           name: 'Pro-Grade Fundamentals & Solvency Filter',     icon: Award,              color: 'blue',    cat: 'valuation', star: true },
  { id: 'fundamental-scanner',        name: 'Undervalued Fundamental Growth Scanner',       icon: Shield,             color: 'emerald', cat: 'valuation', star: true },
  { id: 'pe-ranking',                 name: 'P/E & PBV Sector Valuation Ranking',           icon: Percent,            color: 'blue',    cat: 'valuation', star: true },
  { id: 'lynch-garp',                 name: 'Peter Lynch Growth-At-A-Reasonable-Price',     icon: Target,             color: 'purple',  cat: 'valuation', star: true },
  { id: 'equity-risk-premium',        name: 'Equity Risk Premium vs Bank FD (> 7.5%)',      icon: Scale,              color: 'cyan',    cat: 'valuation', star: true },
  { id: 'promoter-shares',            name: '🔒 Promoter Share Lock-in Expiry Countdown', icon: Lock,               color: 'rose',    cat: 'valuation', star: true },
  { id: 'mutual-funds-unlock',        name: '🔓 Mutual Funds 6M Unlock & Lock-In Calendar', icon: Lock,               color: 'purple',  cat: 'valuation', star: true },
  { id: 'mutual-funds-nav',           name: 'Mutual Funds Portfolio & NAV Analysis',        icon: PieChart,           color: 'cyan',    cat: 'valuation', star: true },
  { id: 'float-analytics',            name: 'Public Float & Free-Float Turnover Analysis',  icon: PieChart,           color: 'teal',    cat: 'valuation', star: true },
  { id: 'stocks-by-market-cap',       name: 'Total Market Capitalization Ladder',           icon: Layers,             color: 'blue',    cat: 'valuation', star: true },
  { id: 'stock-capitalization',       name: 'Tier-Based Capitalization Screener',           icon: SlidersHorizontal,  color: 'yellow',  cat: 'valuation', star: true },
  { id: 'stockwise-analysis',         name: 'Stock-by-Stock Fundamental Matrix',            icon: FileText,           color: 'purple',  cat: 'valuation', star: true },
  { id: 'investment-picks',           name: 'Long-Term Value & Defensive Picks',            icon: Award,              color: 'emerald', cat: 'valuation', star: true },
  { id: 'sip-in-stocks',              name: 'SIP In Stocks (Quality Compounders)',          icon: PieChart,           color: 'teal',    cat: 'valuation', star: true },
  { id: 'compare-stocks',             name: 'Compare Stocks Side-by-Side',                  icon: ArrowLeftRight,     color: 'cyan',    cat: 'valuation', star: true },

  // ── 5. NRB & SEBON Regulatory Hub (6 Tools) ──
  { id: 'regulatory-hub',             name: 'Unified NRB & SEBON Regulatory Center',        icon: Landmark,           color: 'blue',    cat: 'regulatory', star: true },
  { id: 'nrb-safety-shield',          name: 'NRB Safety Shield (CAR ≥ 11.5%, NPL ≤ 3.5%)',  icon: Shield,             color: 'emerald', cat: 'regulatory', star: true },
  { id: 'nrb-forex',                  name: 'Live NRB Forex Rates & Currency Converter',    icon: DollarSign,         color: 'cyan',    cat: 'regulatory', star: true },
  { id: 'bullion-rates',              name: 'Federation Bullion Benchmark (Gold & Silver)', icon: Coins,              color: 'yellow',  cat: 'regulatory', star: true },
  { id: 'regulatory-circulars',       name: 'Central Bank & SEBON Directives & Circulars',  icon: FileText,           color: 'orange',  cat: 'regulatory', star: true },
  { id: 'nrb-indicators',             name: 'Macroeconomic & Monetary Policy Indicators',   icon: Activity,           color: 'purple',  cat: 'regulatory', star: true },

  // ── 6. Market Data & Primary Market (21 Tools) ──
  { id: 'live-market',                name: 'Live Market Real-Time Trading Board',          icon: Activity,           color: 'teal',    cat: 'market', star: true },
  { id: 'market-summary',             name: 'Market Summary, Breadth & Indices',            icon: LayoutDashboard,    color: 'blue',    cat: 'market', star: true },
  { id: 'sector-heatmap',             name: 'Sector Performance & Rotation Heatmap',        icon: LayoutGrid,         color: 'emerald', cat: 'market', star: true },
  { id: 'market-depth',               name: 'Real-Time 5-Depth Market Order Book',          icon: Layers,             color: 'blue',    cat: 'market', star: true },
  { id: 'floor-sheet',                name: 'Official Floor Sheet & Live Trade Tape',       icon: LayoutGrid,         color: 'purple',  cat: 'market', star: true },
  { id: 'top-gainers',                name: 'Top Percentage Gainers',                       icon: TrendingUp,         color: 'emerald', cat: 'market', star: true },
  { id: 'top-losers',                 name: 'Top Percentage Losers',                        icon: TrendingDown,       color: 'rose',    cat: 'market', star: true },
  { id: 'volume-leaders',             name: 'Volume Turnover Leaders',                      icon: BarChart3,          color: 'cyan',    cat: 'market', star: true },
  { id: 'turnover-leaders',           name: 'Rupee Turnover Leaders',                       icon: Coins,              color: 'yellow',  cat: 'market', star: true },
  { id: 'top-transactions',           name: 'Transaction Count Leaders',                    icon: Activity,           color: 'orange',  cat: 'market', star: true },
  { id: '52w-high',                   name: '52-Week High Breakout Watch',                  icon: TrendingUp,         color: 'emerald', cat: 'market', star: true },
  { id: '52w-low',                    name: '52-Week Low Oversold Rebound Watch',           icon: TrendingDown,       color: 'rose',    cat: 'market', star: true },
  { id: 'ipo-pipeline',               name: 'SEBON IPO, FPO & Right Share Pipeline',        icon: Layers,             color: 'pink',    cat: 'market', star: true },
  { id: 'ipo-current',                name: 'Current & Active IPOs / Debentures',           icon: Sparkles,           color: 'emerald', cat: 'market', star: true },
  { id: 'ipo-result',                 name: 'IPO Allotment Result Lookup',                  icon: Award,              color: 'purple',  cat: 'market', star: true },
  { id: 'mero-share',                 name: 'MeroShare Apply Portal Integration',           icon: ExternalLink,       color: 'blue',    cat: 'market', star: true },
  { id: 'apply-history',              name: 'IPO Application History & Verification',       icon: FileText,           color: 'cyan',    cat: 'market', star: true },
  { id: 'brokers',                    name: 'NEPSE Licensed Stockbrokers Directory (1–101)', icon: Users,             color: 'orange',  cat: 'market', star: true },
  { id: 'news',                       name: 'Real-Time Financial News & Scrip Announcements', icon: Newspaper,       color: 'cyan',    cat: 'market', star: true },
  { id: 'beginners-guide',            name: 'NEPSE Beginner\'s Glossary & Trading Guide',   icon: BookOpen,           color: 'yellow',  cat: 'market', star: true },
  { id: 'api-status',                 name: 'Core API & Proxy Telemetry Health Status',     icon: ShieldCheck,        color: 'teal',    cat: 'market', star: true },

  // ── 7. Trading Calculators (10 Tools) ──
  { id: 'calculator',                 name: 'SEBON Brokerage & Net P&L Calculator',         icon: Calculator,         color: 'orange',  cat: 'calculators', star: true },
  { id: 'margin-loan',                name: 'Margin Loan (NRB 70% LTV Valuation)',          icon: Scale,              color: 'rose',    cat: 'calculators', star: true },
  { id: 'bonus-adjustment',           name: 'Bonus Share Book-Closure Price Adjustment',    icon: Percent,            color: 'emerald', cat: 'calculators', star: true },
  { id: 'right-adjustment',           name: 'Right Share Book-Closure Price Adjustment',    icon: Percent,            color: 'teal',    cat: 'calculators', star: true },
  { id: 'stock-split',                name: '✂️ Stock Split & Par Value Adjustment',          icon: Percent,            color: 'blue',    cat: 'calculators', star: true },
  { id: 'wacc-averaging',             name: '⚖️ Multi-Lot Buy Averaging & Blended WACC',    icon: Scale,              color: 'indigo',  cat: 'calculators', star: true },
  { id: 'dividend-calculator',        name: 'Cash & Stock Dividend Yield Calculator',       icon: Coins,              color: 'yellow',  cat: 'calculators', star: true },
  { id: 'sip-calculator',             name: 'SIP Wealth & Compounding Simulator',           icon: PieChart,           color: 'cyan',    cat: 'calculators', star: true },
  { id: 'risk-reward',                name: 'Position Sizing & Risk/Reward Calculator',     icon: Target,             color: 'purple',  cat: 'calculators', star: true },
  { id: 'capital-simulator',          name: 'Dynamic Capital & Risk Simulator',             icon: SlidersHorizontal,  color: 'indigo',  cat: 'calculators', star: true },

  // ── 8. Your Personal Desk (6 Tools) ──
  { id: 'portfolio',                  name: 'Portfolio Tracker & Real P&L',                 icon: Briefcase,          color: 'cyan',    cat: 'desk', star: true },
  { id: 'portfolio-tax-xray',         name: 'Portfolio X-Ray & 365D CGT Tax Planner',       icon: PieChart,           color: 'amber',   cat: 'desk', star: true },
  { id: 'multi-stock-compare',        name: 'Multi-Stock Side-by-Side Quant Matrix',        icon: Scale,              color: 'cyan',    cat: 'valuation', star: true },
  { id: 'watchlist',                  name: 'Watchlist & Telemetry Alerts',                 icon: Eye,                color: 'purple',  cat: 'desk', star: true },
  { id: 'smart-trade-journal',        name: 'Drabyashree Smart Trade Journal & Setup Notes', icon: BookOpen,           color: 'emerald', cat: 'desk', star: true },
  { id: 'stock-alerts',               name: 'Real-Time Price Target & Stop Alerts',         icon: Bell,               color: 'yellow',  cat: 'desk', star: true },
  { id: 'credentials',                name: 'Credentials & Local Vault Storage',            icon: Lock,               color: 'rose',    cat: 'desk', star: true },
  { id: 'edit',                       name: 'Preferences, Themes & Settings',               icon: Settings,           color: 'teal',    cat: 'desk', star: true },
];


// ── EVERY service wired. No orphan IDs. ──
const SERVICE_COMPONENTS: Record<string, ComponentType> = {
  'swing-trade-selector': (({ stocks, indices, onSelectStock }: { stocks?: any[]; indices?: any; onSelectStock?: (s: any) => void }) => (
    <SwingTradeSelectorView stocks={stocks || []} indices={indices} onSelectStock={onSelectStock} />
  )) as ComponentType,
  'master-100-profit':     Master100ProfitWorkstation as ComponentType,
  'multibagger-hunter':    MultibaggerHunterService as ComponentType,
  'minervini-leaderboard': MinerviniLeaderboard     as ComponentType,
  'ai-agent-dossier':      NepseAgentDashboard as unknown as ComponentType,
  'signals-track-record': (({ stocks, onSelectStock }: { stocks?: any[]; onSelectStock?: (s: any) => void }) => (
    <div className="py-2">
      <AlgorithmicSignalTrackRecord inlineMode={true} marketStocks={stocks || []} onSelectStock={onSelectStock} />
    </div>
  )) as ComponentType,
  'stock-momentum': StockMomentumAnalyzer,
  'price-history': StockMomentumAnalyzer,
  'advanced-charts': TradingViewChartService,
  'entry-exit-analyzer': EntryExitAnalyzer,
  'short-term-profit-plan': ShortTermProfitPlan as ComponentType,
  'dividend-history': DividendHistoryPanel as ComponentType,
  'advanced-chart': TradingViewChartService,
  'api-status': ApiStatusService,
  'gdp-vs-nepse': GdpVsNepseMacroService as ComponentType,

  // Trader's Zone
  'decision-probability': (props: any) => (
    <UniversalScreener {...props} sortFn={(a, b) => (b.dpi || 0) - (a.dpi || 0)} filterFn={(s) => (s.dpi || 0) >= 50}
      customCols={[
        { key: 'dpi', label: 'DPI', align: 'right', bold: true, format: (v) => (v != null ? `${Number(v).toFixed(0)}/100` : '50/100'), colorFn: (v) => (v >= 70 ? '#16a34a' : v >= 50 ? '#38bdf8' : '#d97706') },
        { key: 'dpiDecision', label: 'Verdict', align: 'left', bold: true, colorFn: (v) => (v?.includes('Buy') ? '#16a34a' : v?.includes('Sell') ? '#dc2626' : '#94a3b8') },
      ]}
      banner={{ type: 'success', text: 'AI Decision Probability Index — 15+ quantitative signals (Smart Money flow, Technical momentum, Fundamentals, and Lock-in supply risk) fused into a 0–100 probability index.' }}
      insight="Stocks scoring above 70 DPI demonstrate high probability of positive follow-through. Combine with strict 5–7% stop-loss." />
  ),
  'ai-momentum': (props: any) => (
    <UniversalScreener {...props} filterFn={(s) => s.pChange >= 2 && s.volumeSurgeRatio >= 1.3}
      sortFn={(a, b) => (b.pChange * (b.volumeSurgeRatio || 1)) - (a.pChange * (a.volumeSurgeRatio || 1))}
      customCols={[{ key: 'volumeSurgeRatio', label: 'Vol ×', align: 'right', bold: true, format: (v) => (v ? `${v.toFixed(1)}×` : '1.0×') }]}
      banner={{ type: 'success', text: 'Momentum with volume confirmation. Wired to /top-gainer + /PriceVolume.' }}
      insight="Momentum + 2× volume often continues for 3–5 sessions. Trail stops under prior-day low." />
  ),
  'breakout-stocks': BreakoutTrapRadar,
  'breakout-trap-radar': BreakoutTrapRadar,
  'volume-shockers': (props: any) => (
    <UniversalScreener {...props} filterFn={(s) => s.isVolumeShocker} sortFn={(a, b) => b.volumeZScore - a.volumeZScore}
      customCols={[
        { key: 'volumeSurgeRatio', label: 'Vol Surge', align: 'right', bold: true, format: (v) => (v ? `${Number(v).toFixed(1)}×` : '1.0×') },
        { key: 'volumeZScore', label: 'Z-Score', align: 'right', bold: true, format: (v) => (v != null ? `${Number(v).toFixed(1)}σ` : '0.0σ'), colorFn: (v) => (Number(v) >= 2.0 ? '#16a34a' : '#d97706') }
      ]}
      banner={{ type: 'warning', text: 'Unusual volume often precedes major moves. Wired to /trade-qty + Z-score engine.' }}
      insight="Z-score above 2σ = 95% statistical significance. Check news + broker flow before chasing." />
  ),
  'technical-ratings': TechnicalRatingsGaugeService as ComponentType,
  'bulk-transactions': (props: any) => <BulkTransactionsService {...props} initialMode="bulk" />,
  'players-choices': (props: any) => <SmartMoneyPlayersService {...props} initialMode="players-choices" />,
  'circuit-setup': (props: any) => <SmartMoneyPlayersService {...props} initialMode="circuit-setup" />,
  'candlestick-patterns': CandlestickPatternScannerService as ComponentType,
  'candlestick-pattern': CandlestickPatternScannerService as ComponentType,
  'consolidating-stocks': (props: any) => <CustomTechnicalScreener {...props} initialMode="consolidation" />,
  'consolidating': (props: any) => <CustomTechnicalScreener {...props} initialMode="consolidation" />,
  'consolidating-picks': (props: any) => <CustomTechnicalScreener {...props} initialMode="consolidation" />,
  'fresh-indicators': (props: any) => <DivergenceAndFreshSignalsService {...props} initialMode="fresh" />,
  'divergence-signals': (props: any) => <DivergenceAndFreshSignalsService {...props} initialMode="divergences" />,
  'alpha-sniper': AlphaSniperService,
  'rs-rating': RsRatingService,
  'custom-screener': (props: any) => <CustomTechnicalScreener {...props} initialMode="screener" />,
  'support-resistance': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => evaluateSupportResistanceLevels(s, getCachedCandlesFor(s)).matched}
      customCols={[
        { key: 'srSupport', label: 'Nearest Support', align: 'right', format: (_v, s) => { const sr = evaluateSupportResistanceLevels(s, getCachedCandlesFor(s)); return sr.support != null ? `Rs. ${sr.support.toLocaleString()}` : '—'; }, colorFn: () => '#34d399' },
        { key: 'srResistance', label: 'Nearest Resistance', align: 'right', format: (_v, s) => { const sr = evaluateSupportResistanceLevels(s, getCachedCandlesFor(s)); return sr.resistance != null ? `Rs. ${sr.resistance.toLocaleString()}` : '—'; }, colorFn: () => '#fb7185' },
        {
          key: 'distResPct',
          label: 'To Resistance',
          align: 'right',
          bold: true,
          format: (_v, s) => {
            const sr = evaluateSupportResistanceLevels(s, getCachedCandlesFor(s));
            return sr.distResPct != null ? `+${sr.distResPct}%` : '—';
          },
          colorFn: (_v, s) => {
            const sr = evaluateSupportResistanceLevels(s, getCachedCandlesFor(s));
            return sr.distResPct != null && sr.distResPct <= 5 ? '#10b981' : '#94a3b8';
          }
        },
      ]}
      banner={{ type: 'info', text: 'Clustered Support & Resistance zones (multi-touch swing pivots + verified 52W anchors — zero synthetic estimates).' }}
      insight="Trade confirmed bounces off demand support or volume-backed breaks above resistance." />
  ),
  'support-resistance-scanner': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => evaluateSupportResistanceLevels(s, getCachedCandlesFor(s)).matched}
      customCols={[
        { key: 'srSupport', label: 'Support', align: 'right', format: (_v, s) => { const sr = evaluateSupportResistanceLevels(s, getCachedCandlesFor(s)); return sr.support != null ? `Rs. ${sr.support}` : '—'; }, colorFn: () => '#34d399' },
        { key: 'srResistance', label: 'Resistance', align: 'right', format: (_v, s) => { const sr = evaluateSupportResistanceLevels(s, getCachedCandlesFor(s)); return sr.resistance != null ? `Rs. ${sr.resistance}` : '—'; }, colorFn: () => '#fb7185' },
      ]}
      banner={{ text: 'Verified Support & Resistance scan across the NEPSE board.' }}
      insight="Use clustered S/R zones to anchor stops and profit targets." />
  ),
  'unusual-trades': (props: any) => <BulkTransactionsService {...props} initialMode="unusual" />,
  'relative-strength': RsRatingService,
  'magnetic-support': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => {
        const lowDist = s.low52w && s.ltp ? ((s.ltp - s.low52w) / s.low52w) * 100 : 999;
        return (lowDist <= 8 || (s.rsi && s.rsi >= 30 && s.rsi <= 45)) && (!s.isChurnDistribution);
      }}
      sortFn={(a, b) => {
        const aDist = a.low52w && a.ltp ? ((a.ltp - a.low52w) / a.low52w) * 100 : 999;
        const bDist = b.low52w && b.ltp ? ((b.ltp - b.low52w) / b.low52w) * 100 : 999;
        return aDist - bDist;
      }}
      customCols={[
        { key: 'low52w', label: '52W Base Support', align: 'right', format: (v) => v ? `Rs. ${Number(v).toLocaleString()}` : '—' },
        {
          key: 'distSupport',
          label: 'Cushion Above Support',
          align: 'right',
          bold: true,
          format: (_, s) => {
            const dist = s.low52w && s.ltp ? (((s.ltp - s.low52w) / s.low52w) * 100).toFixed(1) : '—';
            return dist !== '—' ? `+${dist}%` : '—';
          },
          colorFn: () => '#10b981'
        },
        { key: 'rsi', label: 'RSI', align: 'right', format: (v) => v != null ? Number(v).toFixed(1) : '—' }
      ]}
      banner={{ type: 'success', text: 'Drabyashree Pro Magnetic Support — Identifies resilient scrips coiling right above major demand floors with institutional volume absorption.' }}
      insight="Buying within 3–6% of verified magnetic support provides asymmetric 3:1+ reward-to-risk setups."
    />
  ),
  'breakable-resistance': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => {
        const highDist = s.high52w && s.ltp ? ((s.high52w - s.ltp) / s.high52w) * 100 : 999;
        return highDist >= 0 && highDist <= 6 && (s.volumeSurgeRatio >= 1.2 || s.pChange > 0);
      }}
      sortFn={(a, b) => {
        const aDist = a.high52w && a.ltp ? ((a.high52w - a.ltp) / a.high52w) * 100 : 999;
        const bDist = b.high52w && b.ltp ? ((b.high52w - b.ltp) / b.high52w) * 100 : 999;
        return aDist - bDist;
      }}
      customCols={[
        { key: 'high52w', label: '52W Resistance', align: 'right', format: (v) => v ? `Rs. ${Number(v).toLocaleString()}` : '—' },
        {
          key: 'distRes',
          label: 'Gap to Breakout',
          align: 'right',
          bold: true,
          format: (_, s) => {
            const dist = s.high52w && s.ltp ? (((s.high52w - s.ltp) / s.high52w) * 100).toFixed(1) : '—';
            return dist !== '—' ? `-${dist}%` : '—';
          },
          colorFn: () => '#f59e0b'
        },
        { key: 'volumeSurgeRatio', label: 'Vol Pressure', align: 'right', bold: true, format: (v) => `${Number(v || 1).toFixed(1)}×`, colorFn: (v) => v >= 1.5 ? '#10b981' : '#38bdf8' }
      ]}
      banner={{ type: 'warning', text: 'Drabyashree Pro Breakable Resistance — Detects scrips actively chewing through heavy supply barriers with elevated volume momentum.' }}
      insight="Repeated tests of resistance with higher lows indicate supply exhaustion. Watch for explosive volume follow-through."
    />
  ),
  'breakdown-stocks': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => s.pChange <= -2.5 || (s.rsi && s.rsi < 35 && s.pChange < 0)}
      sortFn={(a, b) => a.pChange - b.pChange}
      customCols={[
        { key: 'pChange', label: 'Selloff %', align: 'right', bold: true, format: (v) => `${Number(v).toFixed(2)}%`, colorFn: () => '#f43f5e' },
        { key: 'rsi', label: 'RSI (14)', align: 'right', format: (v) => v != null ? Number(v).toFixed(1) : '—', colorFn: (v) => v < 30 ? '#10b981' : '#f43f5e' },
        { key: 'turnover', label: 'Panic Turnover', align: 'right', format: (v) => v ? `Rs. ${(Number(v) / 1e5).toFixed(1)} L` : '—' }
      ]}
      banner={{ type: 'warning', text: 'Drabyashree Breakdown Radar — Alerts on scrips cracking below support or undergoing aggressive distribution selloffs.' }}
      insight="Avoid catching falling knives during early breakdown stages. Wait for climactic washouts and RSI bullish divergence."
    />
  ),
  'volatile-stocks': (props: any) => <CustomTechnicalScreener {...props} initialMode="volatility" />,
  'hot-trending-stock': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => s.pChange >= 2.5 && (s.volumeSurgeRatio >= 1.2 || s.turnover >= 5000000)}
      sortFn={(a, b) => (b.pChange * (b.volumeSurgeRatio || 1)) - (a.pChange * (a.volumeSurgeRatio || 1))}
      customCols={[
        { key: 'pChange', label: 'Velocity %', align: 'right', bold: true, format: (v) => `+${Number(v).toFixed(2)}%`, colorFn: () => '#10b981' },
        { key: 'volumeSurgeRatio', label: 'Vol Surge', align: 'right', bold: true, format: (v) => `${Number(v || 1).toFixed(1)}×`, colorFn: (v) => v >= 1.5 ? '#10b981' : '#38bdf8' },
        { key: 'technicalScore', label: 'Tech Score', align: 'right', bold: true, format: (v) => `${v || 50}/100`, colorFn: (v) => v >= 70 ? '#10b981' : '#f59e0b' }
      ]}
      banner={{ type: 'success', text: 'Drabyashree Pro Hot Trending — Fast-moving momentum scrips surging with institutional volume and high technical velocity.' }}
      insight="Trend velocity leaders often lead sector rallies for 3–5 consecutive trading sessions. Ride with trailing stops."
    />
  ),

  // Analytics
  'graham-intrinsic': GrahamValuation,
  'broker-analysis': BrokerAnalysisService,
  'stockwise-analysis': (props: any) => <CustomTechnicalScreener {...props} initialMode="stockwise" />,
  'stocks-by-market-cap': (props: any) => (
    <UniversalScreener {...props} hideTimeframe={true} sortFn={(a, b) => b.marketCap - a.marketCap}
      customCols={[
        { key: 'marketCap', label: 'Market Cap', align: 'right', bold: true, format: (v) => (v ? `Rs. ${(v / 1e9).toFixed(2)}B` : '—') },
        { key: 'sector', label: 'Sector', align: 'left', format: (v) => (v || '—') },
        {
          key: 'capTier',
          label: 'Tier',
          align: 'center',
          format: (_, s) => {
            const mc = Number(s.marketCap) || 0;
            if (mc >= 50e9) return 'Mega Cap';
            if (mc >= 20e9) return 'Large Cap';
            if (mc >= 7e9) return 'Mid Cap';
            return 'Small Cap';
          },
          colorFn: (_, s) => {
            const mc = Number(s.marketCap) || 0;
            if (mc >= 20e9) return '#38bdf8';
            if (mc >= 7e9) return '#a855f7';
            return '#94a3b8';
          }
        }
      ]}
      banner={{ text: 'All stocks ranked by market capitalization.' }}
      insight="Large caps = lower risk; small caps = higher growth potential." />
  ),
  'stock-capitalization': (props: any) => (
    <UniversalScreener {...props} hideTimeframe={true} sortFn={(a, b) => b.marketCap - a.marketCap}
      customCols={[
        { key: 'marketCap', label: 'Market Cap', align: 'right', bold: true, format: (v) => (v ? `Rs. ${(v / 1e9).toFixed(2)}B` : '—') },
        { key: 'sector', label: 'Sector', align: 'left', format: (v) => (v || '—') },
      ]}
      banner={{ text: 'Capitalization ladder — from NTC giants to micro-caps.' }}
      insight="Allocate core to large caps, satellite to vetted small caps." />
  ),
  'promoter-shares': PromoterSharesService,
  'lockin-tracker': PromoterSharesService,
  'dividend-kings': (props: any) => <DividendAndLockinService {...props} initialMode="dividends" />,
  'dividend-leaders': (props: any) => (
    <UniversalScreener {...props} hideTimeframe={true} filterFn={(s) => ((s.eps && s.eps >= 12) || (s.dividendYield && s.dividendYield > 0))} sortFn={(a, b) => (b.eps || 0) - (a.eps || 0)}
      customCols={[
        { key: 'eps', label: 'EPS', align: 'right', bold: true, format: (v) => (v ? `Rs. ${Number(v).toFixed(1)}` : '—') },
        { key: 'dividendYield', label: 'Yield', align: 'right', bold: true, format: (v) => (v ? `${Number(v).toFixed(1)}%` : '—'), colorFn: () => '#10b981' },
        { key: 'pe', label: 'P/E', align: 'right', format: (v) => (v ? Number(v).toFixed(1) : '—') },
      ]}
      banner={{ type: 'success', text: 'High EPS = strong dividend capacity. Wired to /CompanyDetails fundamentals.' }}
      insight="High EPS + low P/E = value + income combo." />
  ),
  'fundamentals-pro': (props: any) => (
    <UniversalScreener {...props} hideTimeframe={true} filterFn={(s) => s.pe > 0 && s.pe <= 35 && (s.eps >= 12 || s.bookValue >= 90)} sortFn={(a, b) => a.pe - b.pe}
      customCols={[
        { key: 'pe', label: 'P/E', align: 'right', format: (v) => (v ? Number(v).toFixed(1) : '—') },
        { key: 'eps', label: 'EPS', align: 'right', format: (v) => (v ? `Rs. ${Number(v).toFixed(1)}` : '—') },
        { key: 'bookValue', label: 'BVPS', align: 'right', format: (v) => (v ? `Rs. ${Number(v).toFixed(1)}` : '—') },
        { key: 'pb', label: 'P/B', align: 'right', format: (v) => (v ? Number(v).toFixed(2) : '—') },
      ]}
      banner={{ type: 'success', text: 'Pro-grade fundamental filter for long-term investors.' }}
      insight="Quality + reasonable price beats cheap + weak, every cycle." />
  ),
  'fundamental-scanner': (props: any) => (
    <UniversalScreener {...props} hideTimeframe={true} filterFn={(s) => s.pe > 0 && s.pe <= 35 && (s.eps >= 10 || s.bookValue >= 80)} sortFn={(a, b) => a.pe - b.pe}
      customCols={[
        { key: 'pe', label: 'P/E', align: 'right', format: (v) => (v ? Number(v).toFixed(1) : '—') },
        { key: 'eps', label: 'EPS', align: 'right', format: (v) => (v ? `Rs. ${Number(v).toFixed(1)}` : '—') },
        { key: 'bookValue', label: 'BVPS', align: 'right', format: (v) => (v ? `Rs. ${Number(v).toFixed(1)}` : '—') },
      ]}
      banner={{ type: 'success', text: 'Fundamentally strong + undervalued. Wired to /fundamental-ratios.' }}
      insight="Low P/E + high EPS = value + growth combo." />
  ),
  'broker-favourites': (props: any) => <SmartMoneyPlayersService {...props} initialMode="broker-favourites" />,
  'hot-stocks': (props: any) => (
    <UniversalScreener {...props} filterFn={(s) => s.pChange > 3 && s.volumeSurgeRatio > 1.5} sortFn={(a, b) => b.pChange - a.pChange}
      banner={{ type: 'warning', text: 'Hottest stocks today — momentum + volume surge.' }}
      insight="Hot stocks can turn cold fast — always use a stop-loss." />
  ),
  'mutual-funds-unlock': (props: any) => <DividendAndLockinService {...props} initialMode="mf-unlock" />,
  'mutual-funds-nav': MutualFundsService,
  'price-vs-volume': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => evaluatePriceVolumeConfirm(s, getCachedCandlesFor(s)).matched}
      sortFn={(a, b) => (b.pChange * (b.volumeSurgeRatio || 1)) - (a.pChange * (a.volumeSurgeRatio || 1))}
      customCols={[
        { key: 'pvRvol', label: 'RVOL', align: 'right', bold: true, format: (_v, s) => `${evaluatePriceVolumeConfirm(s, getCachedCandlesFor(s)).rvol.toFixed(2)}×`, colorFn: () => '#34d399' },
        { key: 'pvObv', label: 'OBV Trend', align: 'center', bold: true, format: (_v, s) => evaluatePriceVolumeConfirm(s, getCachedCandlesFor(s)).obvTrend, colorFn: (_v, s) => evaluatePriceVolumeConfirm(s, getCachedCandlesFor(s)).obvTrend === 'RISING' ? '#10b981' : '#94a3b8' },
      ]}
      banner={{ type: 'success', text: 'Price–Volume Confirmation (PVA): Positive price thrust backed by ≥1.25× RVOL and rising OBV / MFI.' }}
      insight="Price expansion backed by elevated RVOL and rising OBV confirms genuine buyer conviction." />
  ),
  'price-volume': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => evaluatePriceVolumeConfirm(s, getCachedCandlesFor(s)).matched}
      customCols={[
        { key: 'pvRvol', label: 'RVOL', align: 'right', bold: true, format: (_v, s) => `${evaluatePriceVolumeConfirm(s, getCachedCandlesFor(s)).rvol.toFixed(2)}×`, colorFn: () => '#34d399' },
        { key: 'pvObv', label: 'OBV Trend', align: 'center', format: (_v, s) => evaluatePriceVolumeConfirm(s, getCachedCandlesFor(s)).obvTrend },
      ]}
      banner={{ text: 'Price rise confirmed by volume (RVOL + OBV confirmation).' }}
      insight="Best trades have both price and volume confirmation." />
  ),
  'zero-sum-floorsheet': (props: any) => (
    <FloorsheetServiceTab {...props} onSelectSymbol={(sym) => props?.onSelectStock?.({ symbol: sym })} />
  ),
  'floor-sheet': (props: any) => (
    <FloorsheetServiceTab {...props} onSelectSymbol={(sym) => props?.onSelectStock?.({ symbol: sym })} />
  ),
  'floorsheet-hub': (props: any) => (
    <FloorsheetServiceTab {...props} onSelectSymbol={(sym) => props?.onSelectStock?.({ symbol: sym })} />
  ),
  'whale-scanner': (props: any) => (
    <FloorsheetServiceTab {...props} onSelectSymbol={(sym) => props?.onSelectStock?.({ symbol: sym })} />
  ),
  'pe-ranking': (props: any) => (
    <UniversalScreener {...props} hideTimeframe={true} filterFn={(s) => s.pe > 0 && isPureNepseEquity(s)} sortFn={(a, b) => a.pe - b.pe}
      customCols={[
        { key: 'pe', label: 'P/E', align: 'right', bold: true, format: (v) => (v != null && Number.isFinite(Number(v)) ? Number(v).toFixed(2) : '—'), colorFn: (v) => (v < 15 ? '#16a34a' : v > 30 ? '#dc2626' : '#d97706') },
        { key: 'eps', label: 'EPS', align: 'right', format: (v) => (v ? `Rs. ${Number(v).toFixed(1)}` : '—') },
        { key: 'sector', label: 'Sector', align: 'left', format: (v) => (v || '—') },
      ]}
      banner={{ text: 'Every stock ranked by P/E — cheapest earnings first. Wired to /fundamental-ratios.' }}
      insight="Lower P/E = cheaper per rupee of earnings. Always compare within sector." />
  ),
  'float-analytics': (props: any) => (
    <UniversalScreener {...props} sortFn={(a, b) => (Number(b.floatTurnoverPct) || 0) - (Number(a.floatTurnoverPct) || 0)}
      customCols={[
        { key: 'promoterHolding', label: 'Promoter %', align: 'right', format: (v) => (v != null && Number(v) > 0 ? `${Number(v).toFixed(1)}%` : '—') },
        { key: 'publicFloat', label: 'Public Float %', align: 'right', format: (_, s) => { const prom = s.promoterHolding != null && Number(s.promoterHolding) > 0 ? Number(s.promoterHolding) : null; return prom != null ? `${(100 - prom).toFixed(1)}%` : '—'; } },
        { key: 'floatTurnoverPct', label: 'Float Turnover Today', align: 'right', bold: true, format: (v) => (v != null ? `${Number(v).toFixed(2)}%` : '—'), colorFn: (v) => (Number(v) >= 2.0 ? '#16a34a' : '#d97706') }
      ]}
      banner={{ type: 'info', text: 'What % of free float traded today. Wired to /supplydemand.' }}
      insight="Float turnover above 2% = unusually high activity — something is happening." />
  ),
  'stealth-accumulation': AccumulationDistributionRadar,

  // Live data
  'live-market': (props: any) => (
    <UniversalScreener {...props} includeNonEquities={true} sortFn={(a, b) => b.turnover - a.turnover}
      banner={{ text: 'All actively trading NEPSE securities. Wired to /today-price (live) with fallback.' }}
      insight="Sort by turnover for liquidity; filter by % change for momentum." />
  ),
  'market-summary': MarketSummaryService,
  'live-nepse': MarketSummaryService,
  'market-indices': MarketSummaryService,
  'sector-heatmap': SectorHeatmapService,
  'sector-rotation': SectorHeatmapService,
  'sector-wise-ad': SectorWiseADService as ComponentType,
  'broker-heatmap': BrokerHeatmapService,
  'top-gainers': (props: any) => <TopPerformersService type="gainers" {...props} />,
  'top-losers': (props: any) => <TopPerformersService type="losers" {...props} />,
  'volume-leaders': (props: any) => <TopPerformersService type="volume" {...props} />,
  'top-volume': (props: any) => <TopPerformersService type="volume" {...props} />,
  'turnover-leaders': (props: any) => <TopPerformersService type="turnover" {...props} />,
  'top-turnover': (props: any) => <TopPerformersService type="turnover" {...props} />,
  'top-transactions': (props: any) => <TopPerformersService type="transactions" {...props} />,
  'top-traded': (props: any) => <TopPerformersService type="transactions" {...props} />,
  'market-depth': MarketDepthService,
  'volume-spread': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => evaluateVolumeSpread(s, getCachedCandlesFor(s)).matched}
      sortFn={(a, b) => (evaluateVolumeSpread(b, getCachedCandlesFor(b)).rvol || 0) - (evaluateVolumeSpread(a, getCachedCandlesFor(a)).rvol || 0)}
      customCols={[
        { key: 'vsaSig', label: 'VSA Regime', align: 'left', bold: true, format: (_v, s) => evaluateVolumeSpread(s, getCachedCandlesFor(s)).vsaSignal.replace(/_/g, ' '), colorFn: (_v, s) => evaluateVolumeSpread(s, getCachedCandlesFor(s)).vsaSignal === 'UPTHRUST_SUPPLY' ? '#f43f5e' : '#10b981' },
        { key: 'vsaSpread', label: 'Spread %', align: 'right', format: (_v, s) => `${evaluateVolumeSpread(s, getCachedCandlesFor(s)).spreadPct ?? 0}%` },
        { key: 'vsaClv', label: 'CLV', align: 'right', bold: true, format: (_v, s) => `${evaluateVolumeSpread(s, getCachedCandlesFor(s)).clv ?? 0}`, colorFn: (_v, s) => (evaluateVolumeSpread(s, getCachedCandlesFor(s)).clv ?? 0) >= 0 ? '#34d399' : '#fb7185' },
      ]}
      banner={{ type: 'info', text: 'Wyckoff Volume Spread Analysis (VSA) — Classifies Bullish Markup, Stopping Absorption, No-Supply Tests & Upthrust Supply via Spread × RVOL × CLV.' }}
      insight="Narrow spread + high RVOL + positive CLV signals institutional absorption; wide spread + high RVOL + negative CLV warns of upthrust supply." />
  ),
  'broker-flow': (props: any) => <BrokerFlowDominanceService mode="flow" {...props} />,

  // Trade lab
  'support-setups': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => evaluateSupportSetup(s, getCachedCandlesFor(s)).matched}
      sortFn={(a, b) => (evaluateSupportSetup(a, getCachedCandlesFor(a)).cushionPct ?? 99) - (evaluateSupportSetup(b, getCachedCandlesFor(b)).cushionPct ?? 99)}
      customCols={[
        { key: 'supPrice', label: 'Support Zone', align: 'right', bold: true, format: (_v, s) => { const e = evaluateSupportSetup(s, getCachedCandlesFor(s)); return e.nearestSupport != null ? `Rs. ${e.nearestSupport}` : '—'; }, colorFn: () => '#34d399' },
        { key: 'supCushion', label: 'Cushion', align: 'right', bold: true, format: (_v, s) => { const e = evaluateSupportSetup(s, getCachedCandlesFor(s)); return e.cushionPct != null ? `+${e.cushionPct}%` : '—'; }, colorFn: () => '#38bdf8' },
      ]}
      banner={{ type: 'success', text: 'Verified Support Setups — Scrips basing 0–6.5% above clustered demand support or 52W floor without distribution.' }}
      insight="Entering right above verified support caps downside risk cleanly below the demand floor." />
  ),
  'next-breakouts': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => evaluateNextBreakout(s, getCachedCandlesFor(s)).matched}
      sortFn={(a, b) => (evaluateNextBreakout(a, getCachedCandlesFor(a)).gapToBreakoutPct ?? 99) - (evaluateNextBreakout(b, getCachedCandlesFor(b)).gapToBreakoutPct ?? 99)}
      customCols={[
        { key: 'resLevel', label: 'Resistance', align: 'right', bold: true, format: (_v, s) => { const e = evaluateNextBreakout(s, getCachedCandlesFor(s)); return e.resistancePrice != null ? `Rs. ${e.resistancePrice}` : '—'; }, colorFn: () => '#f59e0b' },
        { key: 'gapBo', label: 'To Breakout', align: 'right', bold: true, format: (_v, s) => { const e = evaluateNextBreakout(s, getCachedCandlesFor(s)); return e.gapToBreakoutPct != null ? `-${e.gapToBreakoutPct}%` : '—'; }, colorFn: () => '#10b981' },
      ]}
      banner={{ type: 'success', text: 'Pre-Breakout Coil — Scrips tightly compressed within 0.3–6% beneath overhead resistance with rising volume.' }}
      insight="Watch for a decisive close above the listed resistance level backed by ≥1.3× RVOL." />
  ),
  'breakout-tradable': BreakoutTrapRadar,
  'trendline-breakout': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => evaluateTrendlineBreakout(s, getCachedCandlesFor(s)).matched}
      sortFn={(a, b) => (b.volumeSurgeRatio || 1) - (a.volumeSurgeRatio || 1)}
      customCols={[
        { key: 'tlSignal', label: 'Signal', align: 'left', bold: true, format: (_v, s) => evaluateTrendlineBreakout(s, getCachedCandlesFor(s)).label, colorFn: () => '#34d399' },
        { key: 'tlLevel', label: 'Breach Level', align: 'right', format: (_v, s) => { const e = evaluateTrendlineBreakout(s, getCachedCandlesFor(s)); return e.level != null ? `Rs. ${e.level}` : '—'; } },
      ]}
      banner={{ type: 'success', text: 'Algorithmic Trendline & Resistance Breakouts — Powered by Drabyashree geometric trendline detector + volume confirmation.' }}
      insight="Diagonal trendline breaks backed by ≥1.25× volume frequently initiate multi-week trend reversals." />
  ),
  'investment-picks': (props: any) => (
    <UniversalScreener {...props} hideTimeframe={true} filterFn={(s) => s.pe && s.pe < 20 && s.pe > 0} sortFn={(a, b) => a.pe - b.pe}
      banner={{ type: 'success', text: 'Low-P/E value picks for long horizons.' }}
      insight="Buy quality at reasonable prices; hold through cycles." />
  ),
  'sip-in-stocks': (props: any) => (
    <UniversalScreener {...props} hideTimeframe={true}
      filterFn={(s) => evaluateSipQuality(s).matched}
      sortFn={(a, b) => evaluateSipQuality(b).sipScore - evaluateSipQuality(a).sipScore}
      customCols={[
        { key: 'sipGrade', label: 'SIP Grade', align: 'center', bold: true, format: (_v, s) => evaluateSipQuality(s).grade, colorFn: () => '#10b981' },
        { key: 'eps', label: 'EPS', align: 'right', format: (v) => (v ? `Rs. ${Number(v).toFixed(1)}` : '—') },
        { key: 'pe', label: 'P/E', align: 'right', format: (v) => (v ? Number(v).toFixed(1) : '—') },
      ]}
      banner={{ type: 'success', text: 'NEPSE Equity SIP Quality Compounders — Pure equities with EPS ≥ 15, P/E ≤ 26, BV ≥ 115, strong ROE/dividends & NRB BFI safety checks.' }}
      insight="Accumulate high-grade compounders systematically each month to smooth NEPSE cyclical swings." />
  ),

  // Trade tools
  'calculator': BrokerageCalculator,
  'margin-loan': MarginLoanCalculator,
  'bonus-adjustment': BonusAdjustmentCalculator,
  'right-adjustment': RightAdjustmentCalculator,
  'stock-split': StockSplitCalculator,
  'wacc-averaging': WaccAveragingCalculator,
  'dividend-calculator': DividendCalculator,
  'sip-calculator': SIPCalculator,
  'risk-reward': RiskRewardCalculator,
  'capital-simulator': CapitalRiskSimulatorView,

  // Regulatory Telemetry Hub & Macro
  'regulatory-hub': RegulatoryHub,
  'nrb-forex': () => <RegulatoryHub initialTab="forex" />,
  'bullion-rates': () => <RegulatoryHub initialTab="bullion" />,
  'regulatory-circulars': () => <RegulatoryHub initialTab="circulars" />,
  'nrb-indicators': () => <RegulatoryHub initialTab="macro" />,
  'nrb-safety-shield': (props: any) => (
    <UniversalScreener {...props}
      hideTimeframe={true}
      filterFn={(s) => {
        const isBank = (s.sector || '').toLowerCase().includes('bank') || (s.sector || '').toLowerCase().includes('finance');
        if (!isBank || !isPureNepseEquity(s)) return false;
        const nplValid = s.npl != null && Number.isFinite(Number(s.npl)) && Number(s.npl) <= 3.5;
        const carValid = s.car != null && Number.isFinite(Number(s.car)) && Number(s.car) >= 11.5;
        const cdValid = s.cdRatio == null || (Number.isFinite(Number(s.cdRatio)) && Number(s.cdRatio) <= 88.0);
        const derivedRoe = s.roe != null ? Number(s.roe) : (s.eps > 0 && s.bookValue > 0 ? (Number(s.eps) / Number(s.bookValue)) * 100 : null);
        const roeValid = derivedRoe != null && Number.isFinite(derivedRoe) && derivedRoe >= 10.0;
        return nplValid && carValid && cdValid && roeValid;
      }}
      sortFn={(a, b) => (b.roe || b.eps || 0) - (a.roe || a.eps || 0)}
      customCols={[
        { key: 'car', label: 'CAR', align: 'right', format: (v) => (v != null ? `${Number(v).toFixed(1)}%` : '—'), colorFn: (v) => (v != null && Number(v) >= 11.5 ? '#10b981' : undefined) },
        { key: 'npl', label: 'NPL', align: 'right', format: (v) => (v != null ? `${Number(v).toFixed(1)}%` : '—'), colorFn: (v) => (v != null && Number(v) <= 3.5 ? '#10b981' : '#f43f5e') },
        { key: 'roe', label: 'ROE', align: 'right', bold: true, format: (v, s) => (v != null ? `${Number(v).toFixed(1)}%` : (s?.eps && s?.bookValue && Number(s.bookValue) > 0 ? `${((s.eps / s.bookValue) * 100).toFixed(1)}%` : '—')) },
      ]}
      banner={{ type: 'success', text: 'NRB Regulatory Safety Shield — Screens for commercial banks & BFIs with CAR ≥ 11.5%, NPL ≤ 3.5%, and ROE ≥ 10% (CD Ratio ≤ 88% when reported) to eliminate dividend freeze risks.' }}
      insight="Banks meeting all NRB capital buffer thresholds have the highest dividend distribution safety."
    />
  ),
  'lynch-garp': (props: any) => (
    <UniversalScreener {...props}
      hideTimeframe={true}
      filterFn={(s) => {
        if (!isPureNepseEquity(s)) return false;
        const pe = Number(s.pe || 0);
        const eps = Number(s.eps || 0);
        const roeGrowth = Number(s.roe || (eps > 0 && Number(s.bookValue || 0) > 0 ? (eps / Number(s.bookValue)) * 100 : 0));
        const g = Number(s.epsGrowth || s.profitGrowth || roeGrowth || 0);
        if (pe <= 0 || eps < 10 || g <= 0) return false;
        const peg = pe / g;
        return peg <= 1.2 && pe <= 30;
      }}
      sortFn={(a, b) => {
        const gA = Number(a.epsGrowth || a.profitGrowth || a.roe || (a.eps > 0 && a.bookValue > 0 ? (a.eps / a.bookValue) * 100 : 0));
        const gB = Number(b.epsGrowth || b.profitGrowth || b.roe || (b.eps > 0 && b.bookValue > 0 ? (b.eps / b.bookValue) * 100 : 0));
        const pegA = gA > 0 ? (Number(a.pe) / gA) : 99;
        const pegB = gB > 0 ? (Number(b.pe) / gB) : 99;
        return pegA - pegB;
      }}
      customCols={[
        { key: 'pe', label: 'P/E', align: 'right', format: (v) => (v ? Number(v).toFixed(1) : '—') },
        { key: 'eps', label: 'EPS', align: 'right', format: (v) => (v ? `Rs. ${Number(v).toFixed(1)}` : '—') },
        {
          key: 'peg',
          label: 'PEG (P/E ÷ ROE)',
          align: 'right',
          bold: true,
          format: (_, s) => {
            const pe = Number(s.pe || 0);
            const g = Number(s.epsGrowth || s.profitGrowth || s.roe || (s.eps > 0 && s.bookValue > 0 ? (s.eps / s.bookValue) * 100 : 0));
            return pe > 0 && g > 0 ? (pe / g).toFixed(2) : '—';
          },
          colorFn: (_, s) => {
            const pe = Number(s.pe || 0);
            const g = Number(s.epsGrowth || s.profitGrowth || s.roe || (s.eps > 0 && s.bookValue > 0 ? (s.eps / s.bookValue) * 100 : 0));
            const peg = pe > 0 && g > 0 ? pe / g : 99;
            return peg <= 1.0 ? '#10b981' : peg <= 1.2 ? '#34d399' : '#d97706';
          }
        }
      ]}
      banner={{ type: 'success', text: 'Peter Lynch Growth-At-A-Reasonable-Price (GARP) — Screens for companies with PEG ≤ 1.2 (using EPS growth or ROE-implied compounding) and EPS ≥ Rs. 10.' }}
      insight="Lynch’s rule: PEG ≤ 1.0 identifies undervalued compounders without paying speculative bubble prices."
    />
  ),
  'equity-risk-premium': (props: any) => (
    <UniversalScreener {...props}
      hideTimeframe={true}
      filterFn={(s) => isPureNepseEquity(s) && s.eps && s.ltp && ((s.eps / s.ltp) * 100) > 7.5}
      sortFn={(a, b) => ((b.eps / b.ltp) * 100) - ((a.eps / a.ltp) * 100)}
      customCols={[
        { key: 'eps', label: 'Earnings Yield', align: 'right', bold: true, format: (_, s) => s?.eps && s?.ltp ? `${((s.eps / s.ltp) * 100).toFixed(1)}%` : '—', colorFn: () => '#10b981' },
        { key: 'pe', label: 'P/E', align: 'right', format: (v) => (v ? Number(v).toFixed(1) : '—') },
      ]}
      banner={{ type: 'success', text: 'Equity Risk Premium vs Bank FD — Stocks whose Earnings Yield (EPS/Price) exceeds prevailing 7.5% commercial bank fixed deposit rates.' }}
      insight="Never accept equity risk for yields below the risk-free bank FD rate."
    />
  ),
  'compare-stocks': CompareStocks,
  'smart-portfolio': PortfolioTool,
  'seasonality': SeasonalityAnalyticsService,
  'target-alert': AlertsTool,

  // Information
  '52w-high': (props: any) => (
    <UniversalScreener {...props} hideTimeframe={true} filterFn={(s) => s.high52w && s.ltp && s.ltp / s.high52w > 0.95} sortFn={(a, b) => b.ltp / b.high52w - a.ltp / a.high52w}
      customCols={[{ key: 'high52w', label: '52W High', align: 'right', format: (v) => `Rs. ${v}` }]}
      banner={{ type: 'success', text: 'Trading within 5% of 52-week highs — leadership board.' }}
      insight="Breaking a 52W high on 2× volume often starts a new leg up." />
  ),
  '52w-low': (props: any) => (
    <UniversalScreener {...props} hideTimeframe={true} filterFn={(s) => s.low52w && s.ltp && s.ltp / s.low52w < 1.05} sortFn={(a, b) => a.ltp / a.low52w - b.ltp / b.low52w}
      customCols={[{ key: 'low52w', label: '52W Low', align: 'right', format: (v) => `Rs. ${v}` }]}
      banner={{ type: 'warning', text: 'Within 5% of 52-week lows — value or value-trap?' }}
      insight="Check fundamentals first: falling knife vs coiled value." />
  ),
  'mero-share': (props: any) => <IPOList {...props} initialTab="apply" />,
  'ipolist': (props: any) => <IPOList {...props} initialTab="apply" />,
  'credentials': (props: any) => <PreferencesSettingsService {...props} initialTab="credentials" />,
  'apply-history': (props: any) => <IPOList {...props} initialTab="my-applications" />,
  'brokers': BrokersDirectoryService,
  'ipo-result': (props: any) => <IPOList {...props} initialTab="result" />,
  'ipo-results': (props: any) => <IPOList {...props} initialTab="result" />,
  'ipo-current': () => <IPOTracker type="current" />,
  'ipo-fpo-alert': () => <IPOTracker type="current" />,
  'ipo-pipeline': IPOPipelineService,
  'daily-prime-pick': PrimePickService,
  'prime-breakout-pick': PrimePickService,
  'alpha-playbook': AlphaPlaybookService,
  'nepse-playbook': AlphaPlaybookService,
  'news': NewsService,
  'nepse-news': NewsService,
  'beginners-guide': GlossaryGuideService,

  // Scanner
  'rsi-filter': (props: any) => (
    <UniversalScreener {...props} filterFn={(s) => s.rsi != null} sortFn={(a, b) => a.rsi - b.rsi}
      customCols={[{ key: 'rsi', label: 'RSI', align: 'right', bold: true, format: (v) => v?.toFixed(1), colorFn: (v) => (v < 30 ? '#16a34a' : v > 70 ? '#dc2626' : '#d97706') }]}
      banner={{ text: 'Full-board RSI scan. Wired to /technical-signals.' }}
      insight="RSI below 30 = oversold bounce zone; above 70 = overheated — wait for pullback." />
  ),
  'ema-scanner': (props: any) => (
    <UniversalScreener {...props} filterFn={(s) => s.ltp && s.ema20 && s.ltp > s.ema20} sortFn={(a, b) => b.pChange - a.pChange}
      customCols={[{ key: 'ema20', label: 'EMA-20', align: 'right', format: (v) => `Rs. ${v}` }]}
      banner={{ text: 'Stocks holding above EMA-20 — short-term bullish structure.' }}
      insight="Above EMA-20 + rising EMA-20 = uptrend intact." />
  ),
  'ema-sma-scanner': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => evaluateEmaSmaCross(s, getCachedCandlesFor(s)).matched}
      sortFn={(a, b) => (evaluateEmaSmaCross(b, getCachedCandlesFor(b)).spreadPct ?? -99) - (evaluateEmaSmaCross(a, getCachedCandlesFor(a)).spreadPct ?? -99)}
      customCols={[
        { key: 'ema20', label: 'EMA-20', align: 'right', format: (_v, s) => { const e = evaluateEmaSmaCross(s, getCachedCandlesFor(s)); return e.ema20 != null ? `Rs. ${e.ema20}` : '—'; } },
        { key: 'sma50', label: 'SMA-50', align: 'right', format: (_v, s) => { const e = evaluateEmaSmaCross(s, getCachedCandlesFor(s)); return e.sma50 != null ? `Rs. ${e.sma50}` : '—'; } },
        { key: 'emaAlign', label: 'Spread', align: 'right', bold: true, format: (_v, s) => { const e = evaluateEmaSmaCross(s, getCachedCandlesFor(s)); return e.spreadPct != null ? `+${e.spreadPct}%` : '—'; }, colorFn: () => '#10b981' },
      ]}
      banner={{ type: 'success', text: 'Verified Golden Cross & Bullish Alignment: Actual LTP ≥ Rising EMA-20 > True SMA-50 (distribution-filtered).' }}
      insight="Rising EMA-20 above true SMA-50 with positive liquidity confirms institutional trend alignment." />
  ),
  'bollinger-scanner': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => evaluateBollingerScan(s, getCachedCandlesFor(s)).matched}
      sortFn={(a, b) => (evaluateBollingerScan(a, getCachedCandlesFor(a)).bbwPct ?? 99) - (evaluateBollingerScan(b, getCachedCandlesFor(b)).bbwPct ?? 99)}
      customCols={[
        { key: 'bbState', label: 'Band Signal', align: 'center', bold: true, format: (_v, s) => evaluateBollingerScan(s, getCachedCandlesFor(s)).state.replace(/_/g, ' '), colorFn: (_v, s) => evaluateBollingerScan(s, getCachedCandlesFor(s)).isSqueeze ? '#2dd4bf' : '#a855f7' },
        { key: 'bbwPct', label: 'BB Width %', align: 'right', bold: true, format: (_v, s) => { const e = evaluateBollingerScan(s, getCachedCandlesFor(s)); return e.bbwPct != null ? `${e.bbwPct}%` : '—'; } },
        { key: 'bbPercentB', label: '%B Pos', align: 'right', format: (_v, s) => { const e = evaluateBollingerScan(s, getCachedCandlesFor(s)); return e.percentB != null ? `${e.percentB}%` : '—'; }, colorFn: (_v, s) => { const p = evaluateBollingerScan(s, getCachedCandlesFor(s)).percentB; return p != null && p >= 95 ? '#10b981' : p != null && p <= 10 ? '#38bdf8' : '#94a3b8'; } },
      ]}
      banner={{ type: 'info', text: 'Real Bollinger Bands (20, 2σ) Scanner — Adaptive BBW Squeeze Percentile, %B Band Position & Volume-Confirmed Breakouts.' }}
      insight="Tight BB Width squeezes precede explosive directional breakouts — confirm direction with RVOL and %B > 100%." />
  ),
  'volume-scanner': (props: any) => <CustomTechnicalScreener {...props} initialMode="volume-scan" />,
  'pivot-points': (props: any) => {
    const getPriorBar = (r: any) => {
      const candles = getCachedCandlesFor(r);
      if (Array.isArray(candles) && candles.length >= 2) {
        const prev = candles[candles.length - 2];
        const h = Number(prev?.high || 0);
        const l = Number(prev?.low || 0);
        const c = Number(prev?.close || 0);
        if (h > 0 && l > 0 && c > 0) return { h, l, c };
      }
      const c = Number(r.prevClose || r.previousClose || r.ltp || 0);
      const h = Number(r.prevHigh || r.high || c);
      const l = Number(r.prevLow || r.low || c);
      return { h, l, c };
    };
    return (
      <UniversalScreener {...props} filterFn={(s) => s.high && s.low && s.ltp} hideTimeframe={true}
        customCols={[
          { key: 'prevH', label: 'Prior H', align: 'right', format: (_v, r) => getPriorBar(r).h.toFixed(2) },
          { key: 'prevL', label: 'Prior L', align: 'right', format: (_v, r) => getPriorBar(r).l.toFixed(2) },
          { key: 'pivotP', label: 'Pivot (P)', align: 'right', bold: true, format: (_v, r) => { const b = getPriorBar(r); return ((b.h + b.l + b.c) / 3).toFixed(2); } },
          { key: 'pivotR1', label: 'R1', align: 'right', format: (_v, r) => { const b = getPriorBar(r); const p = (b.h + b.l + b.c) / 3; return (2 * p - b.l).toFixed(2); }, colorFn: () => '#fb7185' },
          { key: 'pivotS1', label: 'S1', align: 'right', format: (_v, r) => { const b = getPriorBar(r); const p = (b.h + b.l + b.c) / 3; return (2 * p - b.h).toFixed(2); }, colorFn: () => '#34d399' },
        ]}
        banner={{ text: 'Classic Floor Trader Pivot Points (P, R1, S1) computed strictly from the prior completed NEPSE session High, Low, and Close.' }}
        insight="Trade rejections at prior-session pivots; trade breaks only with volume confirmation." />
    );
  },
  'macd-signal': (props: any) => (
    <UniversalScreener {...props} filterFn={(s) => s.macd && s.macd.histogram > 0} sortFn={(a, b) => b.macd.histogram - a.macd.histogram}
      customCols={[{ key: 'macd', label: 'MACD Hist', align: 'right', bold: true, format: (v) => v?.histogram?.toFixed(2) }]}
      banner={{ text: 'MACD bullish regime — histogram above zero.' }}
      insight="Rising positive histogram = momentum building; flattening = take partial." />
  ),
  'fibonacci-levels': FibonacciCalculatorService,
  'dow-signals': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => evaluateDowSignal(s, getCachedCandlesFor(s)).matched}
      sortFn={(a, b) => (evaluateDowSignal(b, getCachedCandlesFor(b)).strength ?? 0) - (evaluateDowSignal(a, getCachedCandlesFor(a)).strength ?? 0)}
      customCols={[
        { key: 'dowLabel', label: 'Dow Structure', align: 'left', bold: true, format: (_v, s) => evaluateDowSignal(s, getCachedCandlesFor(s)).label, colorFn: () => '#34d399' },
      ]}
      banner={{ type: 'success', text: 'Dow Theory Confirmation — Verified Higher Highs & Higher Lows (HH/HL) market structure.' }}
      insight="Confirmed HH/HL trends deserve trailing stops beneath the most recent higher low." />
  ),
  'parallel-channel': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => evaluateParallelChannel(s, getCachedCandlesFor(s)).matched}
      sortFn={(a, b) => (evaluateParallelChannel(a, getCachedCandlesFor(a)).posPct ?? 50) - (evaluateParallelChannel(b, getCachedCandlesFor(b)).posPct ?? 50)}
      customCols={[
        { key: 'chSig', label: 'Channel State', align: 'left', bold: true, format: (_v, s) => evaluateParallelChannel(s, getCachedCandlesFor(s)).signal.replace(/_/g, ' '), colorFn: (_v, s) => evaluateParallelChannel(s, getCachedCandlesFor(s)).signal === 'UPPER_RAIL_BREAK' ? '#10b981' : '#38bdf8' },
        { key: 'chPos', label: 'Rail Pos', align: 'right', bold: true, format: (_v, s) => { const p = evaluateParallelChannel(s, getCachedCandlesFor(s)).posPct; return p != null ? `${p}%` : '—'; } },
      ]}
      banner={{ type: 'info', text: 'Linear-Regression Parallel Channel Scanner — Identifies lower-rail bounce zones, ascending channels, and upper-rail breakouts.' }}
      insight="Buy near lower rail (≤22% position) in ascending channels with tight stops below the rail, or ride confirmed upper-rail breakouts." />
  ),
  'trend-continuation': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => evaluateStrongTrend(s, getCachedCandlesFor(s)).matchedContinuation}
      sortFn={(a, b) => (evaluateStrongTrend(b, getCachedCandlesFor(b)).emaSpreadPct ?? -99) - (evaluateStrongTrend(a, getCachedCandlesFor(a)).emaSpreadPct ?? -99)}
      customCols={[
        { key: 'tcSpread', label: 'EMA20/SMA50 Spread', align: 'right', bold: true, format: (_v, s) => { const e = evaluateStrongTrend(s, getCachedCandlesFor(s)); return e.emaSpreadPct != null ? `+${e.emaSpreadPct}%` : '—'; }, colorFn: () => '#10b981' },
        { key: 'rsi', label: 'RSI', align: 'right', format: (v) => (v != null ? Number(v).toFixed(1) : '—') },
      ]}
      banner={{ type: 'success', text: 'Trend Continuation — Bullish EMA-20 > SMA-50 stack with healthy RSI (50–74) without overextension.' }}
      insight="Ride confirmed trends with trailing stops under EMA-20." />
  ),
  'strong-trend': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => evaluateStrongTrend(s, getCachedCandlesFor(s)).matchedStrongTrend}
      sortFn={(a, b) => (evaluateStrongTrend(b, getCachedCandlesFor(b)).adx ?? b.pChange ?? 0) - (evaluateStrongTrend(a, getCachedCandlesFor(a)).adx ?? a.pChange ?? 0)}
      customCols={[
        { key: 'stAdx', label: 'ADX (14)', align: 'right', bold: true, format: (_v, s) => { const e = evaluateStrongTrend(s, getCachedCandlesFor(s)); return e.adx != null ? `${e.adx}` : '—'; }, colorFn: () => '#f59e0b' },
        { key: 'stAlign', label: 'EMA Stack', align: 'center', format: (_v, s) => evaluateStrongTrend(s, getCachedCandlesFor(s)).alignment.replace(/_/g, ' '), colorFn: () => '#34d399' },
      ]}
      banner={{ type: 'success', text: 'Strong Directional Trend Leaders — Aligned EMA stack backed by ADX(14) ≥ 25 or confirmed volume expansion.' }}
      insight="Trade with confirmed directional strength, never against the dominant trend." />
  ),
  'reversal-scanner': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => evaluateReversalSetup(s, getCachedCandlesFor(s)).matched}
      sortFn={(a, b) => (evaluateReversalSetup(a, getCachedCandlesFor(a)).rsi ?? 99) - (evaluateReversalSetup(b, getCachedCandlesFor(b)).rsi ?? 99)}
      customCols={[
        { key: 'revTrigger', label: 'Reversal Trigger', align: 'left', bold: true, format: (_v, s) => evaluateReversalSetup(s, getCachedCandlesFor(s)).trigger, colorFn: () => '#34d399' },
        { key: 'revRsi', label: 'RSI (14)', align: 'right', bold: true, format: (_v, s) => { const r = evaluateReversalSetup(s, getCachedCandlesFor(s)).rsi; return r != null ? r.toFixed(1) : '—'; }, colorFn: () => '#38bdf8' },
      ]}
      banner={{ type: 'success', text: 'Bullish Reversal Scanner — Detects oversold RSI (≤38) rebounds, bullish candlestick reversals & lower-band/support bounces.' }}
      insight="Confirm reversals with a green close above prior-day midpoint and avoid active broker distribution." />
  ),
  'comparable-stock': CompareStocks,
  'strategy-lab': StrategyLabService,
  'backtest-report': BacktestReportScreen,
  'paper-trading-journal': PaperTradingJournalScreen,
  'stock-selection-screener': (props: any) => <StockSelectionScreener stocks={props?.stocks} onSelectSymbol={props?.onSelectStock} />,
  'stock-screener': (props: any) => <StockSelectionScreener stocks={props?.stocks} onSelectSymbol={props?.onSelectStock} />,
  'broker-accumulation-view': (props: any) => <BrokerAccumulationView initialSymbol={props?.initialSymbol || props?.selectedStock || 'SHIVM'} />,
  'watchlist-entry-alerts': (props: any) => <WatchlistEntryAlertModal onSelectStock={props?.onSelectStock} />,
  'smart-money': (props: any) => (
    <UniversalScreener {...props}
      filterFn={(s) => s.turnover > 10000000 && (s.nbar || 1) >= 1.05 && (s.adRatio != null ? s.adRatio >= 0.05 : (s.bcr3BuyPct || 0) >= 30)}
      sortFn={(a, b) => b.turnover - a.turnover}
      customCols={[
        { key: 'bcr3BuyPct', label: 'BCR3 Buy %', align: 'right', bold: true, format: (v) => (Number(v) > 0 ? `${v}%` : '—'), colorFn: (v) => (Number(v) >= 35 ? '#10b981' : '#38bdf8') },
        { key: 'topAccumulator', label: 'Top Accumulator', align: 'left', format: (v) => { if (!v) return '—'; const id = typeof v === 'object' ? (v.broker || v.brokerId || v.brokerNo || v.id) : v; const qty = typeof v === 'object' ? Number(v.netQty ?? v.netVol ?? v.kitta ?? 0) : 0; return id ? ('#' + id + (qty > 0 ? ' (+' + qty.toLocaleString() + ')' : '')) : '—'; } }
      ]}
      banner={{ text: 'Where smart money flowed today — Rs. 1 Cr+ turnover names with confirmed broker accumulation.' }}
      insight="High turnover + positive broker net flow = verified institutional sponsorship." />
  ),

  // Desk
  'portfolio': PortfolioTool,
  'portfolio-tax-xray': PortfolioTaxXRayService,
  'multi-stock-compare': MultiStockCompareService,
  'watchlist': WatchlistTool,
  'trade-notes': TradeNotesTool,
  'smart-trade-journal': TradeNotesTool,
  'stock-alerts': AlertsTool,
  'edit': () => <PreferencesSettingsService initialTab="preferences" />,
  'preferences': () => <PreferencesSettingsService initialTab="preferences" />,
  'system-health': () => <PreferencesSettingsService initialTab="system-health" />,

  // Smart money
  'broker-smart-flow': (props: any) => <BrokerSmartFlowTracker {...props} />,
  'stealth-accumulation-tracker': AccumulationDistributionRadar,
  'whale-daily-archive': (props: any) => <AccumulationDistributionRadar {...props} initialTab="archive" />,
  'daily-whale-tracker': (props: any) => <AccumulationDistributionRadar {...props} initialTab="archive" />,
  'aggressive-accumulators': (props: any) => <BrokerSmartFlowTracker {...props} defaultTimeframe={5} />,
  'distribution-leaders': (props: any) => <AccumulationDistributionRadar {...props} initialStage="DISTRIBUTION" />,
  'broker-dominance': (props: any) => <BrokerFlowDominanceService mode="dominance" {...props} />,
  'broker-top10': (props: any) => <BrokerFlowDominanceService mode="top10" {...props} />,
  'aggressive-holdings': (props: any) => <BrokerSmartFlowTracker {...props} defaultTimeframe={15} />,
  'matching-buy-sell': (props: any) => <BrokerFlowDominanceService mode="matching" {...props} />,
  'slow-accumulation': (props: any) => <BrokerSmartFlowTracker {...props} defaultTimeframe={30} />,
};


export const scrollToTop = () => {
  const doScroll = () => {
    try {
      const mainEl = document.querySelector('main');
      if (mainEl) mainEl.scrollTop = 0;
      const scrollables = document.querySelectorAll('.overflow-y-auto');
      scrollables.forEach((el) => { (el as HTMLElement).scrollTop = 0; });
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    } catch (_) {}
  };
  doScroll();
  requestAnimationFrame(doScroll);
  setTimeout(doScroll, 50);
};

interface ServicesHubProps {
  stocks?: any[];
  indices?: any;
  apiStatus?: string;
  userId?: string;
  isVisible?: boolean;
  onNavigateTab?: (tab: string) => void;
  onSelectStock?: (stock: any) => void;
  onAskGuruAi?: (stock: any) => void;
}

interface ServiceHistoryEntry {
  service: ServiceDef;
  symbol: string;
  brokerId: string;
  restoreStock: any | null;
}

function SessionDateDropdown({
  selectedSessionDate,
  onSelectDate,
  availableDates,
}: {
  selectedSessionDate: string;
  onSelectDate: (d: string) => void;
  availableDates: string[];
}) {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent | TouchEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('touchstart', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, [isOpen]);

  return (
    <div ref={dropdownRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          background: selectedSessionDate ? 'rgba(56, 189, 248, 0.14)' : 'rgba(255, 255, 255, 0.06)',
          border: selectedSessionDate ? '1px solid rgba(56, 189, 248, 0.45)' : '1px solid rgba(255, 255, 255, 0.12)',
          borderRadius: 8,
          padding: '4px 9px',
          color: selectedSessionDate ? '#38bdf8' : '#e2e8f0',
          fontSize: 11,
          fontWeight: 800,
          cursor: 'pointer',
          outline: 'none',
          whiteSpace: 'nowrap',
          transition: 'all 0.15s ease',
        }}
        title={selectedSessionDate ? `Filtered to session ${selectedSessionDate}` : 'Viewing Latest Session'}
      >
        <Calendar size={12} color={selectedSessionDate ? '#38bdf8' : '#94a3b8'} />
        <span>{selectedSessionDate || 'Latest Session'}</span>
        <ChevronDown size={11} color={selectedSessionDate ? '#38bdf8' : '#94a3b8'} style={{ transform: isOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }} />
      </button>

      {selectedSessionDate && (
        <button
          type="button"
          onClick={() => onSelectDate('')}
          style={{
            background: 'none',
            border: 'none',
            color: '#f43f5e',
            fontSize: 12,
            fontWeight: 900,
            cursor: 'pointer',
            padding: '2px 4px',
            marginLeft: 2,
          }}
          title="Reset to Latest Session"
        >
          ×
        </button>
      )}

      {isOpen && (
        <div
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            left: 0,
            zIndex: 9999,
            minWidth: 220,
            maxWidth: 'calc(100vw - 24px)',
            maxHeight: 280,
            overflowY: 'auto',
            background: '#0B0E14',
            border: '1px solid rgba(255, 255, 255, 0.16)',
            borderRadius: 12,
            boxShadow: '0 16px 36px rgba(0, 0, 0, 0.85)',
            padding: 6,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          <div style={{ padding: '6px 10px', fontSize: 10, fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            Select Trading Session
          </div>
          <button
            type="button"
            onClick={() => { onSelectDate(''); setIsOpen(false); }}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '8px 10px',
              borderRadius: 8,
              background: !selectedSessionDate ? 'rgba(56, 189, 248, 0.15)' : 'transparent',
              color: !selectedSessionDate ? '#38bdf8' : '#e2e8f0',
              border: 'none',
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
              textAlign: 'left',
              width: '100%',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#10b981' }} />
              <span>Latest Session (Live)</span>
            </div>
            {!selectedSessionDate && <Check size={14} color="#38bdf8" />}
          </button>

          <div style={{ height: 1, background: 'rgba(255,255,255,0.06)', margin: '4px 0' }} />

          {availableDates.map(dt => (
            <button
              key={dt}
              type="button"
              onClick={() => { onSelectDate(dt); setIsOpen(false); }}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '7px 10px',
                borderRadius: 8,
                background: selectedSessionDate === dt ? 'rgba(56, 189, 248, 0.15)' : 'transparent',
                color: selectedSessionDate === dt ? '#38bdf8' : '#cbd5e1',
                border: 'none',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                textAlign: 'left',
                width: '100%',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <Calendar size={12} color="#64748b" />
                <span>{dt}</span>
              </div>
              {selectedSessionDate === dt && <Check size={14} color="#38bdf8" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function resolveServiceDef(sId: string | null | undefined): ServiceDef | null {
  if (!sId) return null;
  const found = ALL_SERVICES.find((s) => s.id === sId);
  if (found) return found;
  if (SERVICE_COMPONENTS[sId]) {
    const formattedName = sId.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    return { id: sId, name: formattedName, icon: Activity, color: 'emerald', cat: 'flagship', star: false };
  }
  return null;
}

export default function ServicesHub({
  stocks = [],
  indices,
  apiStatus,
  userId,
  isVisible = true,
  onNavigateTab,
  onSelectStock,
  onAskGuruAi,
}: ServicesHubProps = {}) {
  const { pushHistoryState, consumeDirectServiceJump, openStockDetail, goBack } = useNavigation();
  const [activeFilter, setActiveFilter] = useState(() => (getSniperFocusMode() ? 'sniper-kit' : 'all'));
  const [search, setSearch] = useState('');

  useEffect(() => {
    const onSniperModeChanged = (e: any) => {
      const enabled = e?.detail && typeof e.detail.enabled === 'boolean' ? e.detail.enabled : getSniperFocusMode();
      setActiveFilter(enabled ? 'sniper-kit' : 'all');
    };
    window.addEventListener(SNIPER_MODE_EVENT, onSniperModeChanged);
    return () => window.removeEventListener(SNIPER_MODE_EVENT, onSniperModeChanged);
  }, []);
  const [selectedSessionDate, setSelectedSessionDate] = useState<string>('');
  const [availableTradingDates, setAvailableTradingDates] = useState<string[]>([]);
  const [dateStocks, setDateStocks] = useState<any[]>([]);
  const [dateStocksLoading, setDateStocksLoading] = useState<boolean>(false);

  const [dateSubfile, setDateSubfile] = useState<any>(null);

  useEffect(() => {
    // 1. Fetch available trading sessions Network-First from live proxy, falling back to bundled subfiles offline
    const loadManifest = async () => {
      const base = getProxyBase();
      const candidates = [
        base ? `${base}/api/ledger/subfiles/index` : '/api/ledger/subfiles/index',
        './data/subfiles/historical_subfiles_index.json',
        '/data/subfiles/historical_subfiles_index.json',
      ];
      for (const p of candidates) {
        try {
          const res = await fetch(p);
          if (res.ok) {
            const manifest = await res.json();
            if (manifest?.available_sessions && Array.isArray(manifest.available_sessions) && manifest.available_sessions.length > 0) {
              setAvailableTradingDates(prev =>
                Array.from(new Set([...(prev || []), ...manifest.available_sessions])).sort((a, b) => b.localeCompare(a))
              );
              return;
            }
          }
        } catch (_) {}
      }
    };
    loadManifest();

    // 2. Also merge available trading dates from legacy endpoint (sorted newest-first)
    fetchAvailableTradingDates().then(dates => {
      if (Array.isArray(dates) && dates.length > 0) {
        setAvailableTradingDates(prev =>
          Array.from(new Set([...(prev || []), ...dates])).sort((a, b) => b.localeCompare(a))
        );
      }
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedSessionDate) {
      setDateStocks([]);
      setDateSubfile(null);
      return;
    }
    let active = true;
    setDateStocksLoading(true);

    // Fast Path: Check dedicated sub-file via getHistoricalSubfileDirect (< 2ms)
    getHistoricalSubfileDirect(selectedSessionDate).then((subfile: any) => {
      if (!active) return;
      if (subfile && subfile.scrips) {
        const mapped = Object.values(subfile.scrips).map((s: any) => ({
            symbol: s.symbol,
            companyName: s.company_name,
            name: s.company_name,
            sector: s.sector,
            ltp: s.card_1_quote?.ltp,
            closePrice: s.card_1_quote?.ltp,
            pChange: s.card_1_quote?.p_change,
            percentageChange: s.card_1_quote?.p_change,
            open: s.card_1_quote?.open,
            high: s.card_1_quote?.high,
            low: s.card_1_quote?.low,
            volume: s.card_1_quote?.volume,
            totalTradedQuantity: s.card_1_quote?.volume,
            turnover: s.card_1_quote?.turnover,
            totalTurnover: s.card_1_quote?.turnover,
            vwap: s.card_1_quote?.vwap,
            pivots: s.card_2_pivot_points,
            rsi: s.card_3_oscillators_risk?.rsi_14,
            atr: s.card_3_oscillators_risk?.atr_14,
            leadBroker: s.card_4_broker_smart_flow?.lead_accumulator,
            topAccumulator: s.card_4_broker_smart_flow?.lead_accumulator?.broker_id,
            bcr3BuyPct: s.card_4_broker_smart_flow?.concentration?.bcr3_buy_pct,
            brokerAnalysis: s.card_4_broker_smart_flow,
            stealthAccumulation: s.card_5_wyckoff_and_dump_guard?.wyckoff_phase,
            isTrap: s.card_5_wyckoff_and_dump_guard?.is_trap,
            trapAudit: s.card_5_wyckoff_and_dump_guard,
            tacticalLevels: s.card_6_tactical_execution,
            date: selectedSessionDate,
            businessDate: selectedSessionDate,
            subfileScrip: s
          }));
          if (active && mapped.length > 0) {
            setDateStocks(mapped);
            setDateSubfile(subfile);
            setDateStocksLoading(false);
            return;
          }
        }
        // Fallback to fetchLiveMarketData
        fetchLiveMarketData(selectedSessionDate).then(data => {
          const stockArr = Array.isArray(data) ? data : (data?.stocks || data?.data || []);
          if (active && Array.isArray(stockArr) && stockArr.length > 0) {
            setDateStocks(stockArr);
          }
        }).catch(() => {}).finally(() => {
          if (active) setDateStocksLoading(false);
        });
      }).catch(() => {
        fetchLiveMarketData(selectedSessionDate).then(data => {
          const stockArr = Array.isArray(data) ? data : (data?.stocks || data?.data || []);
          if (active && Array.isArray(stockArr) && stockArr.length > 0) {
            setDateStocks(stockArr);
          }
        }).catch(() => {}).finally(() => {
          if (active) setDateStocksLoading(false);
        });
      });

    return () => { active = false; };
  }, [selectedSessionDate]);

  const activeStocks = selectedSessionDate ? dateStocks : stocks;
  const [selectedService, setSelectedService] = useState<ServiceDef | null>(() => {
    try {
      const openId = typeof window !== 'undefined' ? localStorage.getItem('open_service_id') : null;
      if (openId) {
        const found = resolveServiceDef(openId);
        if (found) {
          localStorage.removeItem('open_service_id');
          return found;
        }
      }
    } catch (_) {}
    return null;
  });
  const [serviceHistory, setServiceHistory] = useState<ServiceHistoryEntry[]>([]);
  const [isDirectJump, setIsDirectJump] = useState<boolean>(() => {
    try {
      return Boolean(consumeDirectServiceJump && consumeDirectServiceJump());
    } catch (_) {
      return false;
    }
  });
  const [serviceInitialSymbol, setServiceInitialSymbol] = useState<string>(() => {
    try {
      return (typeof window !== 'undefined' ? localStorage.getItem('selected_entry_exit_symbol') : '') || '';
    } catch (_) {
      return '';
    }
  });
  const [serviceInitialBrokerId, setServiceInitialBrokerId] = useState<string>(() => {
    try {
      const bId = typeof window !== 'undefined' ? localStorage.getItem('open_service_broker_id') : '';
      if (bId) {
        localStorage.removeItem('open_service_broker_id');
        return bId;
      }
    } catch (_) {}
    return '';
  });

  const selectedServiceRef = useRef<ServiceDef | null>(selectedService);
  const serviceHistoryRef = useRef<ServiceHistoryEntry[]>(serviceHistory);
  const isDirectJumpRef = useRef<boolean>(isDirectJump);
  const serviceInitialSymbolRef = useRef<string>(serviceInitialSymbol);
  const serviceInitialBrokerIdRef = useRef<string>(serviceInitialBrokerId);

  useEffect(() => { selectedServiceRef.current = selectedService; }, [selectedService]);
  useEffect(() => { serviceHistoryRef.current = serviceHistory; }, [serviceHistory]);
  useEffect(() => { isDirectJumpRef.current = isDirectJump; }, [isDirectJump]);
  useEffect(() => { serviceInitialSymbolRef.current = serviceInitialSymbol; }, [serviceInitialSymbol]);
  useEffect(() => { serviceInitialBrokerIdRef.current = serviceInitialBrokerId; }, [serviceInitialBrokerId]);

  const openServiceFromHub = (svc: ServiceDef) => {
    serviceHistoryRef.current = [];
    setServiceHistory([]);
    isDirectJumpRef.current = false;
    setIsDirectJump(false);
    serviceInitialBrokerIdRef.current = '';
    setServiceInitialBrokerId('');
    selectedServiceRef.current = svc;
    setSelectedService(svc);
    scrollToTop();
  };

  // Pre-warm the verified market-wide broker summary map so all child services have fresh broker data
  useEffect(() => {
    fetchMarketWideBrokerSummaryMap(1).catch(() => {});
  }, []);

  useEffect(() => {
    const handleOpenService = (e: any) => {
      const sId = e?.detail?.serviceId || (typeof window !== 'undefined' ? localStorage.getItem('open_service_id') : null);
      const sym = e?.detail?.symbol || (typeof window !== 'undefined' ? localStorage.getItem('selected_entry_exit_symbol') : '');
      const bId = e?.detail?.brokerId ?? (typeof window !== 'undefined' ? localStorage.getItem('open_service_broker_id') : '');
      const directJumpFlag = Boolean(
        e?.detail?.directJump ||
        e?.detail?.fromOtherTab ||
        (consumeDirectServiceJump && consumeDirectServiceJump())
      );
      if (sId) {
        const found = resolveServiceDef(sId);
        if (found) {
          const prev = selectedServiceRef.current;
          if (e?.detail?.fromOtherTab) {
            serviceHistoryRef.current = [];
            setServiceHistory([]);
            isDirectJumpRef.current = true;
            setIsDirectJump(true);
          } else if (prev && prev.id !== found.id) {
            const nextHist: ServiceHistoryEntry[] = [
              ...serviceHistoryRef.current.slice(-14),
              {
                service: prev,
                symbol: serviceInitialSymbolRef.current || '',
                brokerId: serviceInitialBrokerIdRef.current || '',
                restoreStock: e?.detail?.restoreStock || null,
              },
            ];
            serviceHistoryRef.current = nextHist;
            setServiceHistory(nextHist);
            if (typeof pushHistoryState === 'function') {
              pushHistoryState(`service:${found.id}`);
            }
          } else if (directJumpFlag) {
            isDirectJumpRef.current = true;
            setIsDirectJump(true);
          }

          selectedServiceRef.current = found;
          setSelectedService(found);
          if (sym) {
            serviceInitialSymbolRef.current = sym;
            setServiceInitialSymbol(sym);
          }
          if (bId != null && String(bId).trim() !== '') {
            const cleanBid = String(bId).trim();
            serviceInitialBrokerIdRef.current = cleanBid;
            setServiceInitialBrokerId(cleanBid);
          } else if (prev && prev.id !== found.id) {
            serviceInitialBrokerIdRef.current = '';
            setServiceInitialBrokerId('');
          }
          try {
            localStorage.removeItem('open_service_id');
            localStorage.removeItem('open_service_broker_id');
          } catch (_) {}
          scrollToTop();
        }
      }
    };

    const handleSetSymbol = (e: any) => {
      const sym = e?.detail?.symbol;
      if (sym && typeof sym === 'string') {
        const cleanSym = sym.trim().toUpperCase();
        serviceInitialSymbolRef.current = cleanSym;
        setServiceInitialSymbol(cleanSym);
      }
    };

    window.addEventListener('open_service', handleOpenService);
    window.addEventListener('set_entry_exit_symbol', handleSetSymbol);
    return () => {
      window.removeEventListener('open_service', handleOpenService);
      window.removeEventListener('set_entry_exit_symbol', handleSetSymbol);
    };
  }, [consumeDirectServiceJump, pushHistoryState]);

  const handleServiceBack = (fromHeaderClick = false): boolean => {
    if (!selectedServiceRef.current) return false;

    if (serviceHistoryRef.current.length > 0) {
      const nextHist = serviceHistoryRef.current.slice(0, -1);
      const prevEntry = serviceHistoryRef.current[serviceHistoryRef.current.length - 1];
      serviceHistoryRef.current = nextHist;
      setServiceHistory(nextHist);

      selectedServiceRef.current = prevEntry.service;
      setSelectedService(prevEntry.service);
      serviceInitialSymbolRef.current = prevEntry.symbol || '';
      setServiceInitialSymbol(prevEntry.symbol || '');
      serviceInitialBrokerIdRef.current = prevEntry.brokerId || '';
      setServiceInitialBrokerId(prevEntry.brokerId || '');

      if (prevEntry.restoreStock && typeof openStockDetail === 'function') {
        openStockDetail(prevEntry.restoreStock);
      }
      scrollToTop();
      return true;
    }

    if (isDirectJumpRef.current) {
      isDirectJumpRef.current = false;
      setIsDirectJump(false);
      selectedServiceRef.current = null;
      setSelectedService(null);
      serviceInitialBrokerIdRef.current = '';
      setServiceInitialBrokerId('');
      if (fromHeaderClick && typeof goBack === 'function') {
        goBack();
        return true;
      }
      // Return false so NavigationContext.goBack() immediately returns to the previous tab (& modal)
      return false;
    }

    selectedServiceRef.current = null;
    setSelectedService(null);
    serviceInitialBrokerIdRef.current = '';
    setServiceInitialBrokerId('');
    scrollToTop();
    return true;
  };

  useBackHandler(() => handleServiceBack(false), Boolean(isVisible && selectedService), 60);

  useEffect(() => {
    scrollToTop();
  }, [selectedService, activeFilter]);

  const matchingTools = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return ALL_SERVICES.filter((s) => {
      const nameMatch = s.name.toLowerCase().includes(q);
      const idMatch = s.id.toLowerCase().includes(q);
      const resolvedCat = getServiceCategory(s).toLowerCase();
      const catMatch = resolvedCat.includes(q) || s.cat.toLowerCase().includes(q);
      const isSip = (q === 'sip' || q.includes('systematic')) && s.id.includes('sip');
      const isBroker = (q === 'broker' || q === 'tms') && (s.id.includes('broker') || s.id === 'calculator');
      const isDiv = (q.startsWith('div') || q === 'bonus' || q === 'right') && (s.id.includes('div') || s.id.includes('bonus') || s.id.includes('right'));
      const isChart = (q === 'chart' || q === 'candlestick') && (s.id.includes('chart') || s.id.includes('candlestick') || s.id === 'stock-momentum');
      const isEntry = (q.startsWith('ent') || q.startsWith('exi')) && s.id.includes('entry');
      return nameMatch || idMatch || catMatch || isSip || isBroker || isDiv || isChart || isEntry;
    });
  }, [search]);

  const matchingStocks = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q || q.length < 1) return [];

    const livePriceMap = new Map<string, any>();
    if (Array.isArray(stocks)) {
      for (const s of stocks) {
        if (s?.symbol) livePriceMap.set(String(s.symbol).toUpperCase(), s);
      }
    }

    const matched = NEPSE_UNIVERSE.filter((sec) => {
      if (!isPureNepseEquity(sec)) return false;
      const sym = sec.symbol.toLowerCase();
      const name = (sec.name || '').toLowerCase();
      const secSector = (sec.sector || '').toLowerCase();
      return sym.includes(q) || name.includes(q) || secSector.includes(q);
    });

    return matched.map((sec) => {
      const live = livePriceMap.get(sec.symbol.toUpperCase());
      const ltp = live?.ltp ?? live?.lastTradedPrice ?? live?.close ?? live?.closePrice ?? live?.closingPrice ?? null;
      const pChange = live?.percentageChange ?? live?.pChange ?? (live?.previousClose && ltp ? ((ltp - live.previousClose) / live.previousClose) * 100 : 0);
      const turnover = live?.totalTurnover ?? live?.turnover ?? 0;
      return {
        ...sec,
        ltp: ltp != null ? Number(ltp) : null,
        pChange: pChange != null ? Number(pChange) : null,
        turnover: Number(turnover) || 0,
        isLive: !!live,
      };
    }).sort((a, b) => {
      const aSym = a.symbol.toLowerCase();
      const bSym = b.symbol.toLowerCase();
      if (aSym === q) return -1;
      if (bSym === q) return 1;
      if (aSym.startsWith(q) && !bSym.startsWith(q)) return -1;
      if (!aSym.startsWith(q) && bSym.startsWith(q)) return 1;
      return 0;
    });
  }, [search, stocks]);

  const groups = useMemo(() => {
    const g: Record<string, ServiceDef[]> = {};
    CATEGORIES.forEach((cat) => { g[cat.id] = []; });
    g['sniper-kit'] = SNIPER_KIT_SERVICE_IDS
      .map((id) => ALL_SERVICES.find((s) => s.id === id))
      .filter(Boolean) as ServiceDef[];
    ALL_SERVICES.forEach((s) => {
      const resolvedCat = getServiceCategory(s);
      if (g[resolvedCat]) {
        g[resolvedCat].push(s);
      } else if (g['trading']) {
        g['trading'].push(s);
      }
    });
    return g;
  }, []);

  const currentCategoryList = useMemo(() => {
    if (activeFilter === 'sniper-kit') {
      return [
        {
          id: 'sniper-kit',
          title: '🎯 7–10D Sniper Kit (5 High-Signal Tools)',
          subtitle: 'Empirically validated 7–10 day NEPSE workflow: Dual-Tier Sniper (87.5% WR, N=8), Breakout Trap Radar, 15D Smart Flow, Stealth Accumulation & Promoter Lock-In Shield.',
        },
      ];
    }
    if (activeFilter === 'all') return CATEGORIES;
    return CATEGORIES.filter((c) => c.id === activeFilter);
  }, [activeFilter]);


  // Top Flagship Tools for Quick Access Carousel (7-10D Sniper Kit led)
  const QUICK_ACCESS_IDS = [
    'alpha-sniper',
    'swing-trade-selector',
    'breakout-stocks',
    'broker-smart-flow',
    'stealth-accumulation-tracker',
    'promoter-shares',
    'entry-exit-analyzer',
    'short-term-profit-plan',
    'sip-calculator',
  ];
  const quickAccessServices = useMemo(() => {
    return QUICK_ACCESS_IDS.map((id) => ALL_SERVICES.find((s) => s.id === id)).filter(Boolean) as ServiceDef[];
  }, []);

  if (selectedService) {
    const s = selectedService;
    const style = COLORS[s.color] || COLORS.blue;
    const Icon = s.icon;
    const Component = SERVICE_COMPONENTS[s.id];
    return (
      <div style={{ minHeight: '100%', flex: '1 0 auto', display: 'flex', flexDirection: 'column', background: 'var(--bg-base, #0B0E14)', color: '#ffffff' }}>
        <div className="services-detail-header">
          <button
            onClick={() => handleServiceBack(true)}
            className="services-back-btn"
            aria-label={
              serviceHistory.length > 0
                ? `Back to ${serviceHistory[serviceHistory.length - 1].service.name}`
                : isDirectJump
                  ? 'Back to previous screen'
                  : 'Back to Services'
            }
            title={
              serviceHistory.length > 0
                ? `Back to ${serviceHistory[serviceHistory.length - 1].service.name}`
                : isDirectJump
                  ? 'Back to previous screen'
                  : 'Back to Services'
            }
          >
            <ChevronLeft size={22} color="white" />
          </button>
          <div style={{ display: 'flex', width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 12, background: style.bg, border: `1px solid ${style.border}`, flexShrink: 0 }}>
            <Icon size={18} color={style.text} />
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <h2 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: '#ffffff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.name}</h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-muted, #94a3b8)', marginTop: 2 }}>
              <span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: '50%', background: '#10B981' }} />
              <span>NEPSE Feed</span>
              <span>•</span>
              <span style={{ textTransform: 'capitalize' }}>{s.cat.replace('-', ' ')}</span>
            </div>
          </div>
          {HISTORICAL_SESSION_SERVICE_IDS.has(s.id) ? (
            <SessionDateDropdown
              selectedSessionDate={selectedSessionDate}
              onSelectDate={setSelectedSessionDate}
              availableDates={availableTradingDates}
            />
          ) : (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                background: 'rgba(16, 185, 129, 0.1)',
                border: '1px solid rgba(16, 185, 129, 0.3)',
                borderRadius: 8,
                padding: '4px 9px',
                color: '#10b981',
                fontSize: 11,
                fontWeight: 800,
                whiteSpace: 'nowrap',
              }}
              title="This service displays the verified latest live session data and interpretation."
            >
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#10b981' }} />
              <span>Latest Session</span>
            </div>
          )}
        </div>
        <div className="services-detail-body">
          <div className="services-detail-card">
            {Component ? (() => {
              const isHistorical = HISTORICAL_SESSION_SERVICE_IDS.has(s.id);
              const effDate = isHistorical ? selectedSessionDate : '';
              const effStocks = (isHistorical && selectedSessionDate && dateStocks.length > 0) ? dateStocks : stocks;
              const effAvailDates = isHistorical ? availableTradingDates : [];
              const handleStockSelect = (stk: any) => {
                if (!onSelectStock) return;
                if (typeof stk === 'object' && stk) {
                  onSelectStock({
                    ...stk,
                    sessionDate: effDate || selectedSessionDate || stk.sessionDate,
                    date: effDate || selectedSessionDate || stk.date,
                  });
                } else {
                  onSelectStock(stk);
                }
              };

              const serviceProps: any = {
                stocks: effStocks,
                selectedDate: effDate,
                date: effDate,
                availableDates: effAvailDates,
                onDateChange: isHistorical ? setSelectedSessionDate : undefined,
                hideSessionDatePicker: isHistorical,
                onSelectStock: handleStockSelect,
                indices,
                apiStatus,
                userId,
                onNavigateTab,
                onAskGuruAi,
                initialSymbol: serviceInitialSymbol || (typeof window !== 'undefined' ? localStorage.getItem('selected_entry_exit_symbol') : '') || '',
                initialBrokerId: serviceInitialBrokerId || undefined,
                onSymbolChange: (newSym: string) => {
                  if (newSym) setServiceInitialSymbol(newSym);
                },
              };

              return (
                <ErrorBoundary moduleName={s.name} resetKey={s.id}>
                  <Suspense fallback={<div className="p-8 text-center text-sm text-slate-400 animate-pulse svc-loading-fallback">Loading {s.name}...</div>}>
                  {PRO_SERVICE_IDS.has(s.id) ? (
                    <ProGate
                      featureName={s.name}
                      description={`Unlock full institutional quantitative analytics, live floor sheet data, and smart-money signals for ${s.name} with a Pro monthly pass.`}
                    >
                      <Component key={s.id} {...serviceProps} />
                    </ProGate>
                  ) : (
                    <Component key={s.id} {...serviceProps} />
                  )}
                  </Suspense>
                </ErrorBoundary>
              );
            })() : (
              <div style={{ padding: '48px 16px', textAlign: 'center', color: 'var(--text-muted, #94a3b8)' }}>
                <Activity size={40} color="#64748b" style={{ margin: '0 auto 16px' }} />
                <h3 style={{ color: '#ffffff', fontSize: 18, fontWeight: 800 }}>{s.name}</h3>
                <p style={{ color: 'var(--text-muted, #94a3b8)', fontSize: 14 }}>This service is coming soon.</p>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ minHeight: '100%', flex: '1 0 auto', display: 'flex', flexDirection: 'column', background: 'var(--bg-base, #0B0E14)', color: '#ffffff', fontFamily: 'var(--font-sans)' }}>
      {/* ── STICKY RESPONSIVE MOBILE HEADER ── */}
      <div className="services-mobile-header">
        {/* Tier 1: Title + Counter + Status */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h1 style={{ margin: 0, fontSize: 19, fontWeight: 900, color: '#ffffff', letterSpacing: '-0.02em' }}>Services Hub</h1>
            <span className="badge-pro">PRO</span>
            <span className="badge-count">{ALL_SERVICES.length} tools</span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div className="badge-live">
              <span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: '50%', background: '#10B981' }} />
              <span>LIVE</span>
            </div>
          </div>
        </div>

        {/* Tier 2: Dedicated Full-Width Search Input with Clear Button */}
        <div className="services-graceful-search-box">
          <Search size={16} color="#64748b" style={{ position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} />
          <input
            id="services-hub-search-input"
            name="services_search_query"
            type="search"
            inputMode="search"
            className="services-graceful-search-input"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            data-form-type="other"
            data-lpignore="true"
            data-1p-ignore="true"
            style={{ caretColor: '#38bdf8' }}
            placeholder={`Search ${ALL_SERVICES.length} tools & 350+ NEPSE stocks...`}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                if (matchingTools.length > 0) {
                  e.preventDefault();
                  openServiceFromHub(matchingTools[0]);
                  e.currentTarget.blur();
                } else if (matchingStocks.length > 0) {
                  e.preventDefault();
                  if (onSelectStock) {
                    onSelectStock(matchingStocks[0]);
                  } else {
                    const svc = ALL_SERVICES.find((s) => s.id === 'stock-momentum');
                    if (svc) openServiceFromHub(svc);
                  }
                  e.currentTarget.blur();
                }
              }
            }}
          />
          {search && (
            <button
              type="button"
              className="services-graceful-clear-btn"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setSearch('');
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setSearch('');
              }}
              aria-label="Clear search"
              title="Clear search"
            >
              ✕
            </button>
          )}
        </div>

        {/* Tier 3: Category Pills Carousel (shown when not searching) */}
        {!search && (
          <div className="services-tabs-bar">
            {FILTER_TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => {
                    triggerHaptic(25);
                    setActiveFilter(tab.id);
                    if (tab.id === 'sniper-kit') {
                      setSniperFocusMode(true);
                    } else if (tab.id === 'all' && getSniperFocusMode()) {
                      setSniperFocusMode(false);
                    }
                    scrollToTop();
                  }}
                  className={`services-tab-pill ${isActive ? 'active' : ''}`}
                >
                  {Icon && <Icon size={13} color={isActive ? '#ffffff' : '#94a3b8'} />}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* ── DUAL SEARCH RESULTS VIEW (when search is active) ── */}
      {search.trim().length > 0 ? (
        <div style={{ padding: '0 14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 0 10px', fontSize: 13, color: '#94a3b8' }}>
            <span>
              Results for "<strong style={{ color: '#ffffff' }}>{search}</strong>"
            </span>
            <span style={{ fontSize: 12, color: 'var(--primary-light, #60a5fa)', fontWeight: 600 }}>
              {matchingTools.length} tools · {matchingStocks.length} stocks
            </span>
          </div>

          {/* Section 1: Matching NEPSE Stocks (Prioritized for instant discovery) */}
          {matchingStocks.length > 0 && (
            <div className="services-search-panel" style={{ margin: '0 0 20px 0' }}>
              <div className="services-search-panel-title">
                <span>Matching NEPSE Stocks ({matchingStocks.length})</span>
                <span style={{ fontSize: 12, textTransform: 'none', color: '#64748b' }}>Live NEPSE Universe</span>
              </div>
              <div className="services-stock-results-grid">
                {matchingStocks.map((stk) => {
                  const isUp = (stk.pChange ?? 0) > 0;
                  const isDown = (stk.pChange ?? 0) < 0;
                  const isExact = stk.symbol.toLowerCase() === search.trim().toLowerCase();
                  return (
                    <div
                      key={stk.symbol}
                      onClick={() => {
                        if (onSelectStock) {
                          onSelectStock(stk);
                        } else {
                          const svc = ALL_SERVICES.find((s) => s.id === 'stock-momentum');
                          if (svc) openServiceFromHub(svc);
                        }
                      }}
                      className="services-stock-result-row"
                    >
                      <div style={{ minWidth: 0, flex: 1, paddingRight: 10 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                          <span style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: 13, fontWeight: 900, color: '#ffffff' }}>
                            {stk.symbol}
                          </span>
                          {isExact && (
                            <span style={{ fontSize: 12, fontWeight: 900, padding: '1px 6px', borderRadius: 4, background: 'rgba(16, 185, 129, 0.2)', color: '#34d399', border: '1px solid rgba(16, 185, 129, 0.4)' }}>
                              EXACT MATCH
                            </span>
                          )}
                          <span style={{ fontSize: 12, padding: '1px 6px', borderRadius: 4, background: 'rgba(255, 255, 255, 0.08)', color: '#94a3b8', fontWeight: 600 }}>
                            {stk.sector}
                          </span>
                        </div>
                        <div style={{ fontSize: 12, color: '#94a3b8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 2 }}>
                          {stk.name}
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                        {stk.ltp != null ? (
                          <div style={{ textAlign: 'right' }}>
                            <div style={{ fontSize: 12.5, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono, monospace)' }}>
                              Rs. {stk.ltp.toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 2 })}
                            </div>
                            <div style={{
                              fontSize: 12,
                              fontWeight: 700,
                              color: isUp ? '#34d399' : isDown ? '#f87171' : '#94a3b8',
                              fontFamily: 'var(--font-mono, monospace)',
                            }}>
                              {isUp ? '+' : ''}{(stk.pChange ?? 0).toFixed(2)}%
                            </div>
                          </div>
                        ) : (
                          <div style={{ textAlign: 'right' }}>
                            <span style={{ fontSize: 12, padding: '2px 6px', borderRadius: 4, background: 'rgba(255, 255, 255, 0.06)', color: '#64748b' }}>
                              Un-traded
                            </span>
                          </div>
                        )}

                        <span style={{ color: 'var(--primary-light, #60a5fa)', fontSize: 12, fontWeight: 800 }}>→</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Section 2: Matching Analytical Tools */}
          {matchingTools.length > 0 && (
            <div className="services-search-panel" style={{ margin: '0 0 20px 0' }}>
              <div className="services-search-panel-title">
                <span>Matching Tools & Calculators ({matchingTools.length})</span>
              </div>
              <div className="services-graceful-grid">
                {matchingTools.map((s) => {
                  const cardStyle = COLORS[s.color] || COLORS.blue;
                  const Icon = s.icon;
                  return (
                    <div
                      key={s.id}
                      onClick={() => openServiceFromHub(s)}
                      className="services-graceful-card"
                    >
                      <div
                        className="services-icon-box"
                        style={{
                          background: cardStyle.bg,
                          border: `1px solid ${cardStyle.border}`,
                        }}
                      >
                        <Icon size={19} color={cardStyle.text} strokeWidth={2.2} />
                      </div>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{
                          fontSize: 12.5,
                          fontWeight: 800,
                          lineHeight: 1.25,
                          color: '#ffffff',
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden'
                        }}>
                          {s.name}
                        </div>
                        <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 3, textTransform: 'capitalize' }}>
                          {getServiceCategory(s).replace('-', ' ')}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}


          {matchingTools.length === 0 && matchingStocks.length === 0 && (
            <div style={{ padding: '60px 20px', textAlign: 'center', color: '#94a3b8' }}>
              <Search size={40} color="#334155" style={{ margin: '0 auto 14px' }} />
              <h3 style={{ color: '#ffffff', fontSize: 16, fontWeight: 800, margin: '0 0 6px' }}>No matches found</h3>
              <p style={{ fontSize: 12, color: '#64748b', margin: 0 }}>Try searching by stock symbol, company name, or tool name.</p>
            </div>
          )}
        </div>
      ) : (
        /* ── BROWSING VIEW (when not searching) ── */
        <>
          {/* Flagship Carousel */}
          {activeFilter === 'all' && (
            <div style={{ padding: '12px 14px 4px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, fontWeight: 800, color: 'var(--text-secondary, #cbd5e1)', marginBottom: 8 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Sparkles size={14} color="#f59e0b" />
                  <span>Flagship Analytical Suites</span>
                </span>
                <span style={{ fontSize: 12, color: 'var(--text-muted, #94a3b8)' }}>Quick Launch</span>
              </div>

              <div className="services-featured-carousel" tabIndex={0} role="region" aria-label="Featured analytical suites carousel">
                {quickAccessServices.map((qs) => {
                  const qStyle = COLORS[qs.color] || COLORS.blue;
                  const QIcon = qs.icon;
                  return (
                    <div
                      key={qs.id}
                      onClick={() => {
                        triggerHaptic(25);
                        openServiceFromHub(qs);
                      }}
                      className="services-featured-card"
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                        <div style={{ width: 32, height: 32, borderRadius: 10, background: qStyle.bg, border: `1px solid ${qStyle.border}`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          <QIcon size={16} color={qStyle.text} />
                        </div>
                        {PRO_SERVICE_IDS.has(qs.id) ? (
                          <span style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                            fontSize: 12,
                            fontWeight: 900,
                            padding: '2px 6px',
                            borderRadius: 4,
                            background: 'linear-gradient(90deg, rgba(245, 158, 11, 0.25), rgba(217, 119, 6, 0.25))',
                            color: '#f59e0b',
                            border: '1px solid rgba(245, 158, 11, 0.4)'
                          }}>
                            <Crown size={10} />
                            PRO
                          </span>
                        ) : (
                          <span style={{ fontSize: 12, fontWeight: 800, padding: '2px 6px', borderRadius: 4, background: 'rgba(255,255,255,0.06)', color: 'var(--text-muted)' }}>
                            FLAGSHIP
                          </span>
                        )}
                      </div>
                      <div>
                        <div style={{ fontSize: 12.5, fontWeight: 800, color: '#ffffff', marginBottom: 2 }}>{qs.name}</div>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-muted)' }}>
                          <span>Live Engine</span>
                          <span style={{ color: 'var(--primary-light, #60a5fa)', fontWeight: 800 }}>Open →</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Real-time NEPSE Universe Status Strip */}
          <div style={{ margin: '6px 14px 14px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, background: 'var(--bg-card, #151922)', border: '1px solid var(--border, rgba(255,255,255,0.07))', borderRadius: 12, padding: '8px 12px', fontSize: 12, color: 'var(--text-muted, #94a3b8)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: '50%', background: '#10B981' }} />
              <span style={{ fontWeight: 800, color: '#ffffff' }}>NEPSE Universe:</span>
              <span><strong style={{ color: 'var(--primary-light, #60a5fa)' }}>{NEPSE_UNIVERSE.length}</strong> Securities</span>
              <span>•</span>
              <span>13 Sectors</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <span style={{ borderRadius: 99, background: 'rgba(16,185,129,0.12)', border: '1px solid rgba(16,185,129,0.3)', padding: '2px 8px', fontWeight: 800, color: '#34d399' }}>
                {ALL_SERVICES.length} Tools Live
              </span>
            </div>
          </div>

          {/* Category Sections */}
          <div style={{ padding: '0 12px' }}>
            {currentCategoryList.map((group) => {
              const svcs = groups[group.id];
              if (!svcs || svcs.length === 0) return null;
              return (
                <div key={group.id} style={{ marginBottom: 24 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 4px', marginBottom: 4 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                      <span style={{ fontSize: 14, fontWeight: 800, color: '#ffffff' }}>{group.title}</span>
                      <span style={{ fontSize: 12, fontWeight: 700, padding: '1px 7px', borderRadius: 99, background: 'rgba(255,255,255,0.08)', color: '#94a3b8' }}>
                        {svcs.length}
                      </span>
                    </div>
                  </div>
                  <p style={{ margin: '0 0 10px 4px', fontSize: 12, color: '#94a3b8', lineHeight: 1.4 }}>{group.subtitle}</p>
                  
                  <div className="services-graceful-grid">
                    {svcs.map((s) => {
                      const cardStyle = COLORS[s.color] || COLORS.blue;
                      const Icon = s.icon;
                      return (
                        <div
                          key={s.id}
                          onClick={() => {
                            triggerHaptic(25);
                            openServiceFromHub(s);
                          }}
                          className="services-graceful-card"
                        >
                          <div
                            className="services-icon-box"
                            style={{
                              background: cardStyle.bg,
                              border: `1px solid ${cardStyle.border}`,
                            }}
                          >
                            <Icon size={19} color={cardStyle.text} strokeWidth={2.2} />
                          </div>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{
                              fontSize: 12.5,
                              fontWeight: 800,
                              lineHeight: 1.25,
                              color: '#ffffff',
                              display: '-webkit-box',
                              WebkitLineClamp: 2,
                              WebkitBoxOrient: 'vertical',
                              overflow: 'hidden'
                            }}>
                              {s.name}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginTop: 3 }}>
                              <div style={{ fontSize: 12, color: '#94a3b8', textTransform: 'capitalize' }}>
                                {getServiceCategory(s).replace('-', ' ')}
                              </div>
                              {PRO_SERVICE_IDS.has(s.id) && (
                                <span style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 2.5,
                                  fontSize: 12,
                                  fontWeight: 900,
                                  padding: '1px 5px',
                                  borderRadius: 4,
                                  background: 'linear-gradient(90deg, rgba(245, 158, 11, 0.25), rgba(217, 119, 6, 0.25))',
                                  color: '#f59e0b',
                                  border: '1px solid rgba(245, 158, 11, 0.4)'
                                }}>
                                  <Crown size={9} />
                                  PRO
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {/* Footer information */}
            <div style={{ maxWidth: 640, margin: '24px auto 0', borderRadius: 16, border: '1px solid var(--border, rgba(255,255,255,0.08))', background: 'var(--bg-card, #151922)', padding: '16px', textAlign: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, marginBottom: 6 }}>
                <span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: '50%', background: '#10B981' }} />
                <span style={{ fontSize: 12, fontWeight: 800, color: '#34d399' }}>NEPSE Official Data Feed — Live</span>
              </div>
              <p style={{ margin: 0, fontSize: 12, lineHeight: 1.5, color: '#94a3b8' }}>
                Market hours: <strong style={{ color: '#ffffff' }}>Mon–Fri 11:00 AM – 3:00 PM NPT</strong>
                {' '} · Live prices & indicators powered by <strong style={{ color: '#ffffff' }}>NEPSE NOTS API</strong>
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// Silence unused-import warnings for intentionally varied icon set
void [Wallet, Coins, Receipt, RefreshCw, Crown, Heart, Crosshair, Brain, Gem, Banknote, Filter, Settings, GitBranch, BellRing, ScanLine, LayoutDashboard, Sparkles, Rocket, Percent, Landmark, BookOpen, SlidersHorizontal, Gauge];
