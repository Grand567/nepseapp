// File: src/components/stock/BrokerSmartMoneyCard.tsx
import React, { Component, ErrorInfo, ReactNode, useEffect, useMemo, useState } from 'react';
import { getProxyBase } from '../../utils/liveData';
import { getBrokerName } from '../../utils/accumulationDistributionEngine';
import { computeTopBrokerSideVwap } from '../../utils/sharedBrokerAggregationEngine';
import { formatNptDateIso, isMarketOpen, latestTradingSession, getNptMinutesOfDay } from '../../utils/nepseCalendar';

export type SmartMoneyTimeframe = '1D' | '5D' | '1M' | 'ALL';

export interface RawBrokerFlowItem {
  brokerId?: number | string;
  broker_id?: number | string;
  brokerNo?: number | string;
  brokerName?: string;
  date?: string;
  buyVolume?: number;
  buy_volume?: number;
   buyKitta?: number;
  sellVolume?: number;
  sell_volume?: number;
  sellKitta?: number;
  buyTrades?: number;
  buy_trades_count?: number;
  buyTransactions?: number;
  sellTrades?: number;
  sell_trades_count?: number;
  buyAmount?: number;
  buy_turnover_npr?: number;
  sellAmount?: number;
  sell_turnover_npr?: number;
  avgBuyPrice?: number;
  avgSellPrice?: number;
}

export interface AuditedBrokerFlow {
  brokerId: number;
  buyVolume: number;
  sellVolume: number;
  netVolume: number;
  totalVolume: number;
  buyTradesCount: number;
  sellTradesCount: number;
  buyTurnoverNpr: number;
  sellTurnoverNpr: number;
  netTurnoverNpr: number;
  buyVwap: number;
  sellVwap: number;
  avgBuyTicketKitta: number;
  stockAccumulationSharePct: number;
  anomalyScore: number;
  footprintType: 'INSTITUTIONAL' | 'HNI_MIX' | 'RETAIL_HERD';
}

export interface BrokerSmartMoneyCardProps {
  symbol: string;
  currentPrice?: number;
  /** Optional pre-loaded data keyed by timeframe or raw array */
  initialData?: any;
  /** Optional custom fetcher; defaults to /api/stocks/{symbol}/smart-money?timeframe={tf}&days={days} */
  onFetchSmartMoney?: (
    symbol: string,
    timeframe: SmartMoneyTimeframe,
    days: number
  ) => Promise<any>;
  /** Optional 30D baseline market share map (brokerId -> ratio 0..1) */
  brokerBaselineShares?: Record<number, number>;
  /** Optional external active timeframe sync (e.g., 1, 5, 15, 30, 'all') */
  selectedDays?: number | string;
  /** Callback fired when user changes timeframe inside the card */
  onTimeframeChange?: (timeframe: SmartMoneyTimeframe, days: number | string) => void;
  /** Optional live intraday floorsheet rows for real-time tick-by-tick tape while NEPSE masks broker IDs */
  floorsheetRows?: any[];
}

/**
 * Default NEPSE 30-Day Broker Market Share Baselines (Ratio of total market volume)
 * Prevents high-volume retail brokers (e.g., #58, #45, #49) from triggering false
 * smart-money alerts unless their buying in this specific stock is a true outlier.
 */
const DEFAULT_NEPSE_BROKER_BASELINES: Record<number, number> = {
  58: 0.082, // Naasa Securities (~8.2% retail-heavy baseline)
  45: 0.048, // Imperial Securities
  49: 0.044, // Online Securities
  34: 0.036, // Vision Securities
  42: 0.033, // Sani Securities
  38: 0.031, // Dipshikha Dhitopatra
  57: 0.029, // Aryatara的投资
  28: 0.026, // Shree Krishna Securities
  17: 0.025, // ABC Securities
  50: 0.022, // Crista Securities
};

const safeNum = (val: unknown, fallback = 0): number => {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
};

const formatInt = (val: unknown): string =>
  Math.round(safeNum(val, 0)).toLocaleString('en-IN');

const formatPrice = (val: unknown): string => {
  const n = safeNum(val, 0);
  return n > 0 ? `Rs ${n.toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 2 })}` : '—';
};

const formatLakhs = (npr: unknown): string => {
  const val = safeNum(npr, 0);
  const absVal = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (absVal >= 10000000) {
    return `${sign}Rs ${(absVal / 10000000).toFixed(2)} Cr`;
  }
  if (absVal >= 100000) {
    return `${sign}Rs ${(absVal / 100000).toFixed(2)} L`;
  }
  return `${sign}Rs ${Math.round(absVal).toLocaleString('en-IN')}`;
};

/**
 * Defensive Normalizer & Multi-Day Aggregator
 * Extracts arrays from any backend payload shape and rolls up multi-day (5D/1M) rows
 * by brokerId so duplicate broker entries across dates never break keys or math.
 */
export function normalizeAndAggregateBrokerData(
  payload: any,
  timeframe: SmartMoneyTimeframe,
  customBaselines?: Record<number, number>
): AuditedBrokerFlow[] {
  if (!payload) return [];

  const tfUpper = timeframe.toUpperCase();
  const tfLower = timeframe.toLowerCase();
  const daysKey = timeframe === 'ALL' ? 'all' : (timeframe === '5D' ? '5' : timeframe === '1M' ? '30' : '1');

  // 1. Extract raw array from any nested structure
  let rawList: RawBrokerFlowItem[] = [];
  if (Array.isArray(payload)) {
    rawList = payload;
  } else if (typeof payload === 'object') {
    const candidate =
      payload[tfUpper] ??
      payload[tfLower] ??
      payload[`days_${daysKey}`] ??
      payload?.data?.[tfUpper] ??
      payload?.data?.[tfLower] ??
      payload?.data?.allBrokers ??
      payload?.data?.brokers ??
      payload?.allBrokers ??
      payload?.brokers ??
      payload?.data?.allHoldings ??
      payload?.allHoldings ??
      ((Array.isArray(payload?.data?.topHoldings) || Array.isArray(payload?.topHoldings)) && (Array.isArray(payload?.data?.allDistributors) || Array.isArray(payload?.allDistributors))
        ? [...(payload?.data?.topHoldings || payload?.topHoldings || []), ...(payload?.data?.allDistributors || payload?.allDistributors || [])]
        : null) ??
      payload?.data?.topHoldings ??
      payload?.data?.topNetBuyers ??
      payload?.topHoldings ??
      payload?.topNetBuyers ??
      (Array.isArray(payload?.data) ? payload.data : null) ??
      payload?.rows ??
      payload?.items;

    if (Array.isArray(candidate)) {
      rawList = candidate;
    }
  }

  if (!rawList.length) return [];

  // 2. Roll up by brokerId (handles both pre-aggregated and raw multi-day floor-sheet rows)
  const rollupMap = new Map<
    number,
    {
      buyVol: number;
      sellVol: number;
      buyTrades: number;
      sellTrades: number;
      buyTurnover: number;
      sellTurnover: number;
      fallbackBuyPx: number;
      fallbackSellPx: number;
    }
  >();

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const brokerId = safeNum(item.brokerId ?? item.broker_id ?? item.brokerNo ?? item.broker ?? item.id, 0);
    if (brokerId <= 0) continue;

    // Support canonical and alternative field names from both live floorsheet and historical backend
    const buyVol = Math.max(0, safeNum(item.buyVolume ?? item.buy_volume ?? item.buyKitta ?? item.buyQty ?? item.volume, 0));
    const sellVol = Math.max(0, safeNum(item.sellVolume ?? item.sell_volume ?? item.sellKitta ?? item.sellQty, 0));

    const avgBuyPx = Math.max(0, safeNum(item.avgBuyPrice ?? item.avgBuyRate ?? item.buyVwap ?? item.vwap ?? item.rate ?? item.price, 0));
    const avgSellPx = Math.max(0, safeNum(item.avgSellPrice ?? item.avgSellRate ?? item.sellVwap ?? item.vwap ?? item.rate ?? item.price, 0));

    const rawBuyAmt = safeNum(item.buyAmount ?? item.buy_turnover_npr ?? item.buyAmt, 0);
    const buyTurnover = rawBuyAmt > 0 ? rawBuyAmt : (buyVol * avgBuyPx);

    const rawSellAmt = safeNum(item.sellAmount ?? item.sell_turnover_npr ?? item.sellAmt, 0);
    const sellTurnover = rawSellAmt > 0 ? rawSellAmt : (sellVol * avgSellPx);

    // Transaction tickets count
    const rawBuyTrades = safeNum(
      item.buyTrades ?? item.buy_trades_count ?? item.buyTransactions ?? item.trades,
      0
    );
    const rawSellTrades = safeNum(item.sellTrades ?? item.sell_trades_count, 0);

    const buyTrades = rawBuyTrades;
    const sellTrades = rawSellTrades;

    const existing = rollupMap.get(brokerId) || {
      buyVol: 0,
      sellVol: 0,
      buyTrades: 0,
      sellTrades: 0,
      buyTurnover: 0,
      sellTurnover: 0,
      fallbackBuyPx: 0,
      fallbackSellPx: 0,
    };

    existing.buyVol += buyVol;
    existing.sellVol += sellVol;
    existing.buyTrades += buyTrades;
    existing.sellTrades += sellTrades;
    existing.buyTurnover += buyTurnover;
    existing.sellTurnover += sellTurnover;
    if (avgBuyPx > 0) existing.fallbackBuyPx = avgBuyPx;
    if (avgSellPx > 0) existing.fallbackSellPx = avgSellPx;

    rollupMap.set(brokerId, existing);
  }

  // Total stock volume across all brokers in the timeframe
  let totalStockBuyVol = 0;
  for (const v of rollupMap.values()) {
    totalStockBuyVol += v.buyVol;
  }
  if (totalStockBuyVol <= 0) totalStockBuyVol = 1;

  const baselines = { ...DEFAULT_NEPSE_BROKER_BASELINES, ...(customBaselines || {}) };

  // 3. Compute Audited Metrics, VWAP, Ticket Size & Anomaly Score
  const auditedList: AuditedBrokerFlow[] = [];

  for (const [brokerId, agg] of rollupMap.entries()) {
    const netVolume = agg.buyVol - agg.sellVol;
    const totalVolume = agg.buyVol + agg.sellVol;
    if (totalVolume <= 0) continue;

    const buyVwap = agg.buyVol > 0 && agg.buyTurnover > 0
      ? agg.buyTurnover / agg.buyVol
      : (agg.fallbackBuyPx > 0 ? agg.fallbackBuyPx : 0);
    const sellVwap = agg.sellVol > 0 && agg.sellTurnover > 0
      ? agg.sellTurnover / agg.sellVol
      : (agg.fallbackSellPx > 0 ? agg.fallbackSellPx : 0);
    const avgBuyTicketKitta =
      agg.buyVol > 0 && agg.buyTrades > 0 ? agg.buyVol / agg.buyTrades : 0;

    // Positive accumulation share vs total stock volume
    const netAccumulationShare = Math.max(0, netVolume) / totalStockBuyVol;
    const brokerBaselineShare = Math.max(0.009, baselines[brokerId] ?? 0.016);
    const rawAnomalyRatio = netAccumulationShare / brokerBaselineShare;

    // Weight by Ticket Size (Institutional >= 250 kitta vs Retail < 45 kitta)
    const ticketMultiplier =
      agg.buyTrades <= 0
        ? 1.0
        : avgBuyTicketKitta >= 300
        ? 1.35
        : avgBuyTicketKitta >= 140
        ? 1.05
        : avgBuyTicketKitta < 45
        ? 0.45
        : 0.78;

    const anomalyScore = Number((rawAnomalyRatio * ticketMultiplier).toFixed(2));

    const avgBuyTicketNpr = agg.buyTrades > 0 ? agg.buyTurnover / agg.buyTrades : 0;
    const footprintType: AuditedBrokerFlow['footprintType'] =
      agg.buyTrades > 0 && ((avgBuyTicketKitta >= 250 && anomalyScore >= 2.0) || avgBuyTicketNpr >= 500000)
        ? 'INSTITUTIONAL'
        : agg.buyTrades > 0 && (avgBuyTicketKitta >= 250 || avgBuyTicketNpr >= 150000)
        ? 'HNI_MIX'
        : 'RETAIL_HERD';

    auditedList.push({
      brokerId,
      buyVolume: agg.buyVol,
      sellVolume: agg.sellVol,
      netVolume,
      totalVolume,
      buyTradesCount: agg.buyTrades,
      sellTradesCount: agg.sellTrades,
      buyTurnoverNpr: agg.buyTurnover,
      sellTurnoverNpr: agg.sellTurnover,
      netTurnoverNpr: agg.buyTurnover - agg.sellTurnover,
      buyVwap: Number(buyVwap.toFixed(2)),
      sellVwap: Number(sellVwap.toFixed(2)),
      avgBuyTicketKitta: Number(avgBuyTicketKitta.toFixed(1)),
      stockAccumulationSharePct: Number(((agg.buyVol / totalStockBuyVol) * 100).toFixed(1)),
      anomalyScore,
      footprintType,
    });
  }

  return auditedList;
}

/**
 * Dedicated Error Boundary so any unexpected runtime issue inside the Broker Card
 * never triggers an app-level "Retry Render" screen crash.
 */
interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

interface BrokerSmartMoneyErrorBoundaryProps {
  children: ReactNode;
  onReset: () => void;
}

class BrokerSmartMoneyErrorBoundary extends Component<
  BrokerSmartMoneyErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: BrokerSmartMoneyErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected floor-sheet aggregation error.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[BrokerSmartMoneyCard] Caught render exception:', error, info);
  }

  componentDidUpdate(prevProps: BrokerSmartMoneyErrorBoundaryProps) {
    if (this.state.hasError && (prevProps.children !== this.props.children)) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="bg-slate-900/90 border border-amber-500/40 rounded-2xl p-5 text-slate-200 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-bold text-amber-300">
              ⚠️ Floor-Sheet Telemetry Recovery Mode
            </span>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, errorMessage: '' });
                this.props.onReset();
              }}
              className="px-3 py-1 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white transition"
            >
              Reset to 1D Session
            </button>
          </div>
          <p className="text-xs text-slate-400">
            The selected multi-day floor-sheet slice contained incomplete broker records (
            {this.state.errorMessage}). Click above to restore verified session data.
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}

/**
 * Main Inner Component
 */
function BrokerSmartMoneyCardInner({
  symbol,
  currentPrice = 0,
  initialData,
  onFetchSmartMoney,
  brokerBaselineShares,
  selectedDays,
  onTimeframeChange,
  floorsheetRows = [],
}: BrokerSmartMoneyCardProps) {
  const cleanSymbol = (symbol || '').trim().toUpperCase();

  const initialTf: SmartMoneyTimeframe = (() => {
    if (selectedDays != null) {
      const sDays = String(selectedDays).toLowerCase();
      if (sDays === 'all' || Number(selectedDays) >= 300) return 'ALL';
      if (Number(selectedDays) >= 15) return '1M';
      if (Number(selectedDays) >= 5) return '5D';
    }
    return '1D';
  })();

  const isInitialMultiDay = Boolean(
    (initialData as any)?.tradingDays > 1 || 
    (initialData as any)?.timeframeDays > 1 || 
    (initialData as any)?.timeframe === '30D' || 
    (initialData as any)?.timeframe === '15D' ||
    (initialData as any)?.timeframe === '5D' ||
    (initialData as any)?.timeframe === 'ALL'
  );

  const isInitialMatchingTf = (tf: SmartMoneyTimeframe, data: any) => {
    if (!data || typeof data !== 'object') return false;
    const days = Number(data.tradingDays || data.timeframeDays || 0);
    const tfProp = String(data.timeframe || '').toUpperCase();
    if (tf === '1D') {
      return !isInitialMultiDay && (days === 1 || tfProp === '1D' || (!days && !tfProp));
    }
    if (tf === '5D') {
      return tfProp === '5D' || days === 5;
    }
    if (tf === '1M') {
      return tfProp === '30D' || (days >= 20 && days <= 40);
    }
    if (tf === 'ALL') {
      return tfProp === 'ALL' || days > 100;
    }
    return false;
  };

  const isPayloadBrokerMaskedIntraday = (payload: any) => {
    if (!payload || typeof payload !== 'object') return false;
    const hasBrokers = Array.isArray(payload.brokers) && payload.brokers.length > 0;
    const hasBuyers = Array.isArray(payload.topNetBuyers) && payload.topNetBuyers.length > 0;
    if (payload.isBrokerMaskedIntraday === true && !hasBrokers && !hasBuyers) return true;
    const src = String(payload.source || '');
    return (
      (src === 'live_intraday_floorsheet' || src === 'live_intraday_masked_tape' || src === 'live_intraday_quote_tape') &&
      !hasBrokers &&
      !hasBuyers
    );
  };

  const [timeframe, setTimeframe] = useState<SmartMoneyTimeframe>(initialTf);
  const [rawPayload, setRawPayload] = useState<any>(() => {
    if (initialData && isInitialMatchingTf(initialTf, initialData)) {
      return initialData;
    }
    return null;
  });
  const [cached1DPayload, setCached1DPayload] = useState<any>(() => {
    if (initialData && !isInitialMultiDay) {
      return initialData;
    }
    return null;
  });
  const [loading, setLoading] = useState<boolean>(false);
  const [showAllHolders, setShowAllHolders] = useState<boolean>(false);
  const [warningBanner, setWarningBanner] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState<number>(0);

  // Sync external timeframe change (e.g. from BeginnerConfidenceCard)
  useEffect(() => {
    if (selectedDays != null) {
      const sDays = String(selectedDays).toLowerCase();
      let nextTf: SmartMoneyTimeframe = '1D';
      if (sDays === 'all' || Number(selectedDays) >= 300) {
        nextTf = 'ALL';
      } else if (Number(selectedDays) >= 15) {
        nextTf = '1M';
      } else if (Number(selectedDays) >= 5) {
        nextTf = '5D';
      } else {
        nextTf = '1D';
      }
      if (nextTf !== timeframe) {
        setTimeframe(nextTf);
      }
    }
  }, [selectedDays]);

  const handleSelectTimeframe = (tf: SmartMoneyTimeframe) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate(25);
      }
    } catch (_) {}
    setLoadError(null);
    setWarningBanner(null);
    setTimeframe(tf);
    const dVal = tf === 'ALL' ? 'all' : (tf === '5D' ? 5 : tf === '1M' ? 30 : 1);
    if (onTimeframeChange) {
      onTimeframeChange(tf, dVal);
    }
  };

  useEffect(() => {
    setCached1DPayload(null);
    setRawPayload(null);
    setLoadError(null);
    setWarningBanner(null);
  }, [cleanSymbol]);

  useEffect(() => {
    if (initialData && timeframe === '1D' && !isInitialMultiDay) {
      setCached1DPayload(initialData);
      setRawPayload(initialData);
    } else if (initialData && !rawPayload) {
      if (isInitialMatchingTf(timeframe, initialData)) {
        setRawPayload(initialData);
      }
    }
  }, [initialData, timeframe]);

  useEffect(() => {
    if (!cleanSymbol) return;
    let isMounted = true;
    const abortController = new AbortController();

    async function loadTimeframeData() {
      setLoadError(null);
      // If returning to 1D and we have cached authentic 1D data, immediately present it to prevent flickering/confusion
      if (timeframe === '1D' && cached1DPayload) {
        setRawPayload(cached1DPayload);
      }

      // If initialData already contains the requested timeframe key or matches requested timeframe, use it immediately
      // EXCEPT during live open hours for 1D if initialData is from a prior session date or a live poll tick fired!
      const tfUpper = timeframe.toUpperCase();
      const tfLower = timeframe.toLowerCase();
      const todayIso = formatNptDateIso(new Date());
      const initDate = String((initialData as any)?.businessDate || (initialData as any)?.toDate || (initialData as any)?.date || '').slice(0, 10);
      const isStaleInitial1D = timeframe === '1D' && isMarketOpen() && (!initDate || initDate < todayIso || retryCount > 0);
      if (!isStaleInitial1D && isInitialMatchingTf(timeframe, initialData)) {
        setRawPayload(initialData);
        setWarningBanner(null);
        setLoading(false);
        return;
      }
      if (
        !isStaleInitial1D &&
        initialData &&
        typeof initialData === 'object' &&
        !Array.isArray(initialData) &&
        (Array.isArray(initialData[tfUpper]) || Array.isArray(initialData[tfLower]))
      ) {
        setRawPayload(initialData[tfUpper] ?? initialData[tfLower]);
        setWarningBanner(null);
        setLoading(false);
        return;
      }

      setLoading(true);
      setWarningBanner(null);

      const days: any = timeframe === 'ALL' ? 'all' : (timeframe === '5D' ? 5 : timeframe === '1M' ? 30 : 1);

      try {
        let responseData: any;

        if (onFetchSmartMoney) {
          responseData = await (onFetchSmartMoney as any)(cleanSymbol, timeframe, days, abortController.signal);
        } else {
          // Standard fetch with both timeframe=5D and days=5 query params for backend compatibility
          const res = await fetch(
            `${(typeof getProxyBase === "function" ? getProxyBase() : "") || ""}/api/stocks/${encodeURIComponent(
              cleanSymbol
            )}/smart-money?timeframe=${timeframe}&tf=${tfLower}&days=${days}`,
            {
              headers: { Accept: 'application/json' },
              signal: abortController.signal
            }
          );

          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          responseData = await res.json();
        }

        if (!isMounted || abortController.signal.aborted) return;

        const normalizedCheck = normalizeAndAggregateBrokerData(
          responseData,
          timeframe,
          brokerBaselineShares
        );

        const respDays = Number(responseData?.tradingDays || responseData?.timeframeDays || 0);
        const isMultiDayResponse = respDays >= 6;
        const isMasked1D = timeframe === '1D' && isPayloadBrokerMaskedIntraday(responseData);

        if (isMasked1D) {
          setRawPayload(responseData);
          setCached1DPayload(responseData);
        } else if (normalizedCheck.length === 0) {
          if (timeframe === '1M' || timeframe === 'ALL') {
            setLoadError(`${timeframe === '1M' ? '1M (30D)' : 'All-time'} broker ledger unavailable offline — Tap Retry`);
            setRawPayload(null);
          } else {
            const validInitial = (timeframe === '1D' && isInitialMultiDay) ? null : (isInitialMatchingTf(timeframe, initialData) ? initialData : null);
            const fallbackPayload = (timeframe === '1D' ? cached1DPayload : null) || validInitial || null;
            if (timeframe !== '1D') {
              setWarningBanner(
                `${timeframe} multi-day floor-sheet rollup is compiling for ${cleanSymbol}. Displaying verified session telemetry.`
              );
            }
            if (fallbackPayload) {
              setRawPayload(fallbackPayload);
            } else {
              setRawPayload(null);
            }
          }
        } else {
          if (timeframe === '1M' && respDays > 0 && respDays < 20) {
            setWarningBanner(`1M Ledger synced ${respDays} trading session${respDays === 1 ? '' : 's'} (partial lookback available).`);
          }
          setRawPayload(responseData);
          if (timeframe === '1D' && normalizedCheck.length > 0) {
            setCached1DPayload(responseData);
          }
        }
      } catch (err: any) {
        if (!isMounted || abortController.signal.aborted || err?.name === 'AbortError') return;
        if (timeframe === '1M' || timeframe === 'ALL') {
          setLoadError(`${timeframe === '1M' ? '1M (30D)' : 'All-time'} broker ledger unavailable offline — Tap Retry`);
          setRawPayload(null);
        } else {
          const validInitial = (timeframe === '1D' && isInitialMultiDay) ? null : (isInitialMatchingTf(timeframe, initialData) ? initialData : null);
          const fallbackPayload = (timeframe === '1D' ? cached1DPayload : null) || validInitial || null;
          if (fallbackPayload) {
            if (timeframe !== '1D') {
              setWarningBanner(
                `Could not fetch live ${timeframe} floor-sheet rollup. Displaying verified session telemetry.`
              );
            }
            setRawPayload(fallbackPayload);
          } else {
            setRawPayload(null);
          }
        }
      } finally {
        if (isMounted && !abortController.signal.aborted) setLoading(false);
      }
    }

    loadTimeframeData();
    // Auto-poll live 1D broker flow every 12s during active market hours if component owns its feed
    const livePollTimer = (timeframe === '1D' && isMarketOpen())
      ? setInterval(() => {
          if (isMounted && isMarketOpen()) {
            setRetryCount(c => c + 1);
          }
        }, 12000)
      : null;
    return () => {
      isMounted = false;
      abortController.abort();
      if (livePollTimer) clearInterval(livePollTimer);
    };
  }, [cleanSymbol, timeframe, onFetchSmartMoney, brokerBaselineShares, retryCount]);

  // Normalize and split into Top Accumulators vs Top Distributors
  const {
    topAccumulators,
    topDistributors,
    allHoldersList,
    summaryMetrics,
  } = useMemo(() => {
    const allBrokers = normalizeAndAggregateBrokerData(
      rawPayload,
      timeframe,
      brokerBaselineShares
    );

    const accumulators = [...allBrokers]
      .filter((b) => b.netVolume > 0)
      .sort((a, b) => b.netVolume - a.netVolume)
      .slice(0, 5);

    const distributors = [...allBrokers]
      .filter((b) => b.netVolume < 0)
      .sort((a, b) => a.netVolume - b.netVolume) // Most negative first
      .slice(0, 5);

    const top5NetBuyVol = accumulators.reduce((s, b) => s + b.netVolume, 0);
    const top5NetSellVol = Math.abs(distributors.reduce((s, b) => s + b.netVolume, 0));
    const totalTop5Flow = top5NetBuyVol + top5NetSellVol;

    const accumulationPressurePct =
      totalTop5Flow > 0 ? Math.round((top5NetBuyVol / totalTop5Flow) * 100) : 50;

    // Canonical Top-5 Net Accumulator Buy VWAP (shared single source of truth with Broker Footprint Ledger)
    const canonicalBuyVwap = computeTopBrokerSideVwap(allBrokers, 'buy', 5);
    const smartMoneyBuyVwap =
      canonicalBuyVwap > 0
        ? canonicalBuyVwap
        : (accumulators[0]?.buyVwap > 0 ? accumulators[0].buyVwap : (currentPrice || 0));

    // Highest Anomaly Broker among top accumulators
    const leadSmartBroker =
      [...accumulators].sort((a, b) => b.anomalyScore - a.anomalyScore)[0] || null;

    // Top Holding Broker & Total Shares Held scoped to timeframe
    const matchingInitial = isInitialMatchingTf(timeframe, initialData) ? initialData : null;
    const rawAllTimeHeld = Number(
      (rawPayload as any)?.totalSharesHeldTillNow ||
      (rawPayload as any)?.data?.totalSharesHeldTillNow ||
      (matchingInitial as any)?.totalSharesHeldTillNow ||
      0
    );
    const calculatedHeld = allBrokers
      .filter((b) => b.netVolume > 0)
      .reduce((s, b) => s + b.netVolume, 0);
    // In ALL-TIME view, reflect authentic multi-year accumulator pool.
    // In 1D / 5D / 1M session windows, reflect the net accumulation volume within that exact timeframe window.
    const totalSharesHeldTillNow = timeframe === 'ALL'
      ? Math.max(rawAllTimeHeld, calculatedHeld)
      : calculatedHeld;

    const topHoldingBroker = accumulators[0] || null;

    // Canonical Top-5 Net Distributor Sell VWAP (shared single source of truth with Broker Footprint Ledger)
    const canonicalSellVwap = computeTopBrokerSideVwap(allBrokers, 'sell', 5);
    const smartMoneySellVwap =
      canonicalSellVwap > 0
        ? canonicalSellVwap
        : (distributors[0]?.sellVwap > 0 ? distributors[0].sellVwap : (currentPrice || 0));

    // Total window turnover (for thin-liquidity gating on 1D sessions)
    const totalWindowTurnoverNpr = Number(
      (rawPayload as any)?.totalTurnover ||
      (rawPayload as any)?.totalAmount ||
      allBrokers.reduce((s, b) => s + b.buyTurnoverNpr, 0)
    );
    const isThinLiquidity1D = timeframe === '1D' && totalWindowTurnoverNpr > 0 && totalWindowTurnoverNpr < 6000000;

    // Profit cushion of smart money relative to current LTP
    const vwapCushionPct =
      currentPrice > 0 && smartMoneyBuyVwap > 0
        ? Number((((currentPrice - smartMoneyBuyVwap) / smartMoneyBuyVwap) * 100).toFixed(2))
        : null;

    const allHoldersList = allBrokers
      .filter((b) => b.netVolume > 0)
      .sort((a, b) => b.netVolume - a.netVolume)
      .map((b) => {
        const retentionRatePct = b.buyVolume > 0
          ? Math.max(0, Math.min(100, Math.round((b.netVolume / b.buyVolume) * 100)))
          : (b.netVolume > 0 ? 100 : 0);
        return {
          ...b,
          shareOfHoldPct: totalSharesHeldTillNow > 0 ? Number(((b.netVolume / totalSharesHeldTillNow) * 100).toFixed(1)) : 0,
          holdValueRs: b.netVolume * (currentPrice || b.buyVwap || 100),
          retentionRatePct,
        };
      });

    return {
      topAccumulators: accumulators,
      topDistributors: distributors,
      allHoldersList,
      summaryMetrics: {
        top5NetBuyVol,
        top5NetSellVol,
        totalSharesHeldTillNow,
        topHoldingBroker,
        smartMoneySellVwap,
        accumulationPressurePct,
        smartMoneyBuyVwap,
        vwapCushionPct,
        leadSmartBroker,
        totalActiveBrokers: allBrokers.length,
        isThinLiquidity1D,
      },
    };
  }, [rawPayload, timeframe, brokerBaselineShares, currentPrice, initialData]);

  const isMaskedIntraday1D = timeframe === '1D' && isPayloadBrokerMaskedIntraday(rawPayload);
  const maskedLiveStats = useMemo(() => {
    if (!isMaskedIntraday1D || !rawPayload) return null;
    const row = Array.isArray((rawPayload as any).dailyFlow) ? (rawPayload as any).dailyFlow[0] : null;
    const totalVolume = Number((rawPayload as any).totalVolume || row?.totalVolume || 0);
    const totalTurnover = Number((rawPayload as any).totalTurnover || (rawPayload as any).totalAmount || row?.totalAmount || 0);
    const totalTrades = Number((rawPayload as any).totalTrades || row?.totalTrades || 0);
    const marketVWAP = Number(
      (rawPayload as any).vwap ||
      row?.vwap ||
      (totalVolume > 0 && totalTurnover > 0 ? (totalTurnover / totalVolume).toFixed(2) : 0) ||
      currentPrice ||
      0
    );
    const sessionDate = String(
      (rawPayload as any).businessDate ||
      (rawPayload as any).toDate ||
      (rawPayload as any).date ||
      row?.date ||
      ''
    ).slice(0, 10);
    return { totalVolume, totalTurnover, totalTrades, marketVWAP, sessionDate };
  }, [isMaskedIntraday1D, rawPayload, currentPrice]);

  return (
    <div className="bg-slate-950 border border-slate-800/90 rounded-2xl p-4 md:p-5 text-slate-100 shadow-xl space-y-4">
      {/* 1. HEADER & 1D / 5D / 1M TIMEFRAME SWITCHER */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800/80 pb-3.5">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-base md:text-lg font-bold text-white tracking-tight flex items-center gap-2">
              <span className="relative flex h-2.5 w-2.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500"></span>
              </span>
              Broker Smart Money Flow ({cleanSymbol || 'NEPSE'})
            </h3>
            <span className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
              30D Baseline Normalized
            </span>
            {(() => {
              const now = new Date();
              const latestDateStr = latestTradingSession(now, !isMarketOpen(now));
              const liveDateStr = latestTradingSession(now, false);
              const matchingInitial = isInitialMatchingTf(timeframe, initialData) ? initialData : null;
              const pDate = (rawPayload as any)?.date || (rawPayload as any)?.businessDate || (rawPayload as any)?.toDate || (matchingInitial as any)?.date || (matchingInitial as any)?.businessDate || latestDateStr;
              const fromDate = (rawPayload as any)?.fromDate || (rawPayload as any)?.startDate || (matchingInitial as any)?.fromDate || (matchingInitial as any)?.startDate || '';
              const toDate = (rawPayload as any)?.toDate || (rawPayload as any)?.endDate || (matchingInitial as any)?.toDate || (matchingInitial as any)?.endDate || pDate;

              let badgeText = `Session: ${pDate}`;
              if (timeframe === 'ALL') {
                badgeText = fromDate && toDate ? `All-Time Ledger (${fromDate} → ${toDate})` : `All-Time Ledger (Through ${toDate})`;
              } else if ((timeframe === '5D' || timeframe === '1M') && fromDate && toDate && fromDate !== toDate) {
                badgeText = `Window: ${fromDate} → ${toDate}`;
              } else if (timeframe !== '1D') {
                badgeText = `${timeframe} Flow (Latest: ${toDate})`;
              }

              const isPrecedingLive = timeframe === '1D' && pDate && pDate < liveDateStr;

              return (
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="px-2.5 py-0.5 text-[10px] font-mono font-bold rounded-full bg-slate-800/90 text-cyan-300 border border-cyan-800/40 flex items-center gap-1.5 shadow-inner">
                    <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse"></span>
                    {badgeText}
                  </span>
                  {isPrecedingLive && (
                    <span className="px-2.5 py-0.5 text-[10px] font-mono font-bold rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/35 flex items-center gap-1.5 shadow-inner">
                      {isMarketOpen(new Date()) || getNptMinutesOfDay(new Date()) < 915
                      ? `Prior EOD: ${pDate} • Live session settles post-3:15 PM NPT`
                      : `Reconciled EOD: ${pDate} • ${liveDateStr} Floorsheet Sync Pending`}
                    </span>
                  )}
                </div>
              );
            })()}
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Detects institutional floor-sheet accumulation vs. retail herd volume using anomaly multiples &amp; ticket sizes.
          </p>
        </div>

        {/* Timeframe Selector Pills */}
        <div className="inline-flex items-center bg-slate-900 p-1 rounded-xl border border-slate-800 self-start sm:self-auto">
          {(['1D', '5D', '1M', 'ALL'] as SmartMoneyTimeframe[]).map((tf) => {
            const isActive = timeframe === tf;
            return (
              <button
                key={tf}
                type="button"
                onClick={() => handleSelectTimeframe(tf)}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  isActive
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
                }`}
              >
                {tf === '1D' ? '1D (Session)' : tf === '5D' ? '5D (Weekly)' : tf === '1M' ? '1M (30D)' : '🏆 All-Time (Till Today)'}
              </button>
            );
          })}
        </div>
      </div>

      {/* High-speed millisecond sync progress line */}
      {loading && (
        <div className="h-0.5 w-full bg-slate-900 rounded-full overflow-hidden">
          <div className="h-full bg-gradient-to-r from-emerald-400 via-cyan-400 to-emerald-400 animate-pulse w-full"></div>
        </div>
      )}

      {/* Optional Warning Banner when 5D/1M falls back gracefully */}
      {warningBanner && (
        <div className="bg-amber-500/10 border border-amber-500/30 text-amber-300 px-3.5 py-2 rounded-xl text-xs flex items-center justify-between gap-2">
          <span>ℹ️ {warningBanner}</span>
          <button
            type="button"
            onClick={() => setWarningBanner(null)}
            className="text-amber-200 hover:text-white text-xs font-bold"
          >
            ✕
          </button>
        </div>
      )}

      {/* 1M / ALL Offline or Unavailable Error Banner with Tap Retry */}
      {loadError && (
        <div className="bg-rose-500/10 border border-rose-500/30 text-rose-300 px-3.5 py-2.5 rounded-xl text-xs flex items-center justify-between gap-3 shadow-sm">
          <div className="flex items-center gap-2">
            <span className="text-sm">⚠️</span>
            <span className="font-medium">{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setLoadError(null);
              setRetryCount((c) => c + 1);
            }}
            className="px-3 py-1 bg-rose-600/30 hover:bg-rose-600/50 text-rose-200 hover:text-white border border-rose-500/40 rounded-lg font-bold text-xs transition cursor-pointer flex-shrink-0"
          >
            🔄 Tap Retry
          </button>
        </div>
      )}

      {/* 2. SMART-MONEY SUMMARY TELEMETRY STRIP */}
      {isMaskedIntraday1D && maskedLiveStats ? (
        <div className="space-y-3">
          <div className="bg-sky-500/10 border border-sky-500/30 text-sky-200 px-3.5 py-2.5 rounded-xl text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <span className="font-bold text-sky-300">Live Intraday ({maskedLiveStats.sessionDate || 'Today'}):</span>{' '}
              NEPSE masks broker IDs until market close (3:00 PM NPT). Switch to <strong>5D</strong> or <strong>1M</strong> to inspect active broker desks.
            </div>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              <button
                type="button"
                onClick={() => handleSelectTimeframe('5D')}
                className="px-2.5 py-1 rounded-lg bg-sky-500/20 hover:bg-sky-500/35 text-sky-200 border border-sky-400/30 font-bold text-[11px] cursor-pointer transition"
              >
                Switch to 5D
              </button>
              <button
                type="button"
                onClick={() => handleSelectTimeframe('1M')}
                className="px-2.5 py-1 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/35 text-indigo-200 border border-indigo-400/30 font-bold text-[11px] cursor-pointer transition"
              >
                Switch to 1M
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-slate-900/80 border border-sky-500/30 rounded-xl p-3">
              <div className="text-[11px] uppercase tracking-wider text-sky-400 font-semibold">
                Live Session Date
              </div>
              <div className="text-base md:text-lg font-bold font-mono text-white mt-1">
                {maskedLiveStats.sessionDate || 'Live'}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                {maskedLiveStats.totalTrades > 0 ? `${formatInt(maskedLiveStats.totalTrades)} live trades` : 'Intraday floorsheet stream'}
              </div>
            </div>

            <div className="bg-slate-900/80 border border-emerald-500/30 rounded-xl p-3">
              <div className="text-[11px] uppercase tracking-wider text-emerald-400 font-semibold">
                Live Volume (1D)
              </div>
              <div className="text-base md:text-lg font-bold font-mono text-emerald-400 mt-1">
                {formatInt(maskedLiveStats.totalVolume)} kitta
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Matched live exchange shares
              </div>
            </div>

            <div className="bg-slate-900/80 border border-slate-800/90 rounded-xl p-3">
              <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                Live Turnover (1D)
              </div>
              <div className="text-base md:text-lg font-bold font-mono text-white mt-1">
                {formatLakhs(maskedLiveStats.totalTurnover)}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Gross traded value today
              </div>
            </div>

            <div className="bg-slate-900/80 border border-purple-500/30 rounded-xl p-3">
              <div className="text-[11px] uppercase tracking-wider text-purple-300 font-semibold">
                Market VWAP (1D)
              </div>
              <div className="text-base md:text-lg font-bold font-mono text-white mt-1">
                {formatPrice(maskedLiveStats.marketVWAP)}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                {currentPrice > 0 && maskedLiveStats.marketVWAP > 0
                  ? `LTP vs VWAP: ${(((currentPrice - maskedLiveStats.marketVWAP) / maskedLiveStats.marketVWAP) * 100 >= 0 ? '+' : '')}${(((currentPrice - maskedLiveStats.marketVWAP) / maskedLiveStats.marketVWAP) * 100).toFixed(2)}%`
                  : 'Intraday volume-weighted avg'}
              </div>
            </div>
          </div>

          {(() => {
            const liveTicks = (Array.isArray(floorsheetRows) && floorsheetRows.length > 0)
              ? floorsheetRows.slice(0, 6)
              : (Array.isArray((rawPayload as any)?.recentContracts) ? (rawPayload as any).recentContracts.slice(0, 6) : []);
            if (liveTicks.length === 0) return null;
            return (
              <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-3">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-sky-300">
                    ⚡ Live Tick-by-Tick Prints (Latest {liveTicks.length})
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono">
                    Streaming live session
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {liveTicks.map((t: any, idx: number) => {
                    const rate = safeNum(t.rate ?? t.contractRate, 0);
                    const qty = safeNum(t.qty ?? t.quantity ?? t.contractQuantity, 0);
                    const amt = safeNum(t.amount ?? t.contractAmount, rate * qty);
                    const rawTime = String(t.tradeTime || t.trade_time || t.time || '');
                    const timeStr = rawTime.includes('T') ? rawTime.split('T')[1].slice(0, 8) : rawTime.slice(0, 8);
                    return (
                      <div key={t.contractId || t.contractNo || idx} className="flex items-center justify-between text-[11px] bg-slate-950/70 border border-slate-800/80 rounded-lg px-2.5 py-1.5 font-mono">
                        <span className="text-slate-400">{timeStr || `#${idx + 1}`}</span>
                        <span className="text-white font-bold">Rs {rate.toFixed(1)}</span>
                        <span className="text-emerald-400 font-semibold">{formatInt(qty)} sh</span>
                        <span className="text-slate-300">{formatLakhs(amt)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}
        </div>
      ) : (
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {/* Top Holding Broker Till Now */}
        <div className="bg-slate-900/80 border border-sky-500/30 rounded-xl p-3 relative group">
          <div className="flex items-center justify-between">
            <div className="text-[11px] uppercase tracking-wider text-sky-400 font-semibold">
              {timeframe === 'ALL' ? 'Top Holding Broker (ALL)' : `Top Net Buyer (${timeframe})`}
            </div>
            {allHoldersList && allHoldersList.length > 0 && (
              <button
                type="button"
                onClick={() => setShowAllHolders(!showAllHolders)}
                className="text-[10px] font-bold px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 hover:bg-sky-500/30 border border-sky-500/30 transition"
              >
                {showAllHolders ? 'Hide All' : `View All (${allHoldersList.length})`}
              </button>
            )}
          </div>
          <div className="text-base md:text-lg font-bold text-white mt-1">
            {summaryMetrics.topHoldingBroker
              ? `Broker #${summaryMetrics.topHoldingBroker.brokerId} (${getBrokerName(summaryMetrics.topHoldingBroker.brokerId)})`
              : '—'}
          </div>
          <div className="text-[11px] text-sky-300 mt-0.5 font-medium">
            {summaryMetrics.topHoldingBroker
              ? `+${formatInt(summaryMetrics.topHoldingBroker.netVolume)} kitta ${timeframe === 'ALL' ? 'held' : 'net'} • Avg: Rs ${summaryMetrics.topHoldingBroker.buyVwap > 0 ? summaryMetrics.topHoldingBroker.buyVwap : (currentPrice > 0 ? currentPrice : '—')}`
              : 'No net accumulators'}
          </div>
        </div>

        {/* Total Shares Held Till Now */}
        <div className="bg-slate-900/80 border border-emerald-500/30 rounded-xl p-3">
          <div className="text-[11px] uppercase tracking-wider text-emerald-400 font-semibold">
            {timeframe === 'ALL' ? 'Total Locked (All-Time)' : `All Net Buyers (${timeframe})`}
          </div>
          <div className="text-base md:text-lg font-bold font-mono text-emerald-400 mt-1">
            +{formatInt(summaryMetrics.totalSharesHeldTillNow)} kitta
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            Top-5 Net: +{formatInt(summaryMetrics.top5NetBuyVol)} kitta
          </div>
        </div>

        {/* Smart-Money Buy VWAP */}
        <div className="bg-slate-900/80 border border-slate-800/90 rounded-xl p-3">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">
            Avg Buying Price (Top-5 VWAP)
          </div>
          <div className="text-base md:text-lg font-bold font-mono text-white mt-1">
            {formatPrice(summaryMetrics.smartMoneyBuyVwap)}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {summaryMetrics.vwapCushionPct !== null ? (
              <span>
                LTP vs VWAP:{' '}
                <strong
                  className={
                    summaryMetrics.vwapCushionPct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                  }
                >
                  {summaryMetrics.vwapCushionPct >= 0 ? '+' : ''}
                  {summaryMetrics.vwapCushionPct}%
                </strong>
              </span>
            ) : (
              'Top-5 accumulator cost basis'
            )}
          </div>
        </div>

        {/* Smart-Money Sell VWAP */}
        <div className="bg-slate-900/80 border border-slate-800/90 rounded-xl p-3">
          <div className="text-[11px] uppercase tracking-wider text-rose-400 font-semibold">
            Avg Selling Price (Top-5 VWAP)
          </div>
          <div className="text-base md:text-lg font-bold font-mono text-rose-400 mt-1">
            {formatPrice(summaryMetrics.smartMoneySellVwap)}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            Top-5 Net Dump: -{formatInt(summaryMetrics.top5NetSellVol)} kitta
          </div>
        </div>
      </div>
      )}

      {/* 2B. COMPREHENSIVE ALL BROKER HOLDINGS TILL NOW TABLE */}
      {showAllHolders && allHoldersList && allHoldersList.length > 0 && (
        <div className="bg-slate-900/95 border border-sky-500/30 rounded-xl p-3.5 space-y-2.5">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2">
            <div>
              <span className="text-sm font-bold text-sky-300">
                All Brokers Holding Till Now ({timeframe} Window)
              </span>
              <span className="text-xs text-slate-400 ml-2">
                Total Held: <strong className="text-emerald-400">+{formatInt(summaryMetrics.totalSharesHeldTillNow)} kitta</strong> across {allHoldersList.length} brokers
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowAllHolders(false)}
              className="text-xs text-slate-400 hover:text-white px-2 py-1 rounded bg-slate-800"
            >
              ✕ Close
            </button>
          </div>
          <div className="overflow-x-auto max-h-64 overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950/80 text-slate-400 sticky top-0 border-b border-slate-800">
                <tr>
                  <th className="py-1.5 px-2">#</th>
                  <th className="py-1.5 px-2">Broker</th>
                  <th className="py-1.5 px-2 text-right">Held Kitta</th>
                  <th className="py-1.5 px-2 text-right">% of Total</th>
                  <th className="py-1.5 px-2 text-right">Hold Value</th>
                  <th className="py-1.5 px-2 text-right">Avg Buy</th>
                  <th className="py-1.5 px-2 text-right">Avg Sell</th>
                  <th className="py-1.5 px-2 text-right">Retention</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono">
                {allHoldersList.map((b, idx) => (
                  <tr key={b.brokerId} className="hover:bg-slate-800/40">
                    <td className="py-1.5 px-2 text-slate-500">{idx + 1}</td>
                    <td className="py-1.5 px-2 font-sans font-medium text-white">
                      Broker #{b.brokerId} <span className="text-slate-400 text-[11px]">({getBrokerName(b.brokerId)})</span>
                    </td>
                    <td className="py-1.5 px-2 text-right font-bold text-emerald-400">
                      +{formatInt(b.netVolume)}
                    </td>
                    <td className="py-1.5 px-2 text-right text-sky-300 font-semibold">
                      {b.shareOfHoldPct}%
                    </td>
                    <td className="py-1.5 px-2 text-right text-slate-200">
                      Rs {(b.holdValueRs / 100000).toFixed(2)} L
                    </td>
                    <td className="py-1.5 px-2 text-right text-emerald-300">
                      {b.buyVwap > 0 ? `Rs ${b.buyVwap}` : '—'}
                    </td>
                    <td className="py-1.5 px-2 text-right text-rose-300">
                      {b.sellVwap > 0 ? `Rs ${b.sellVwap}` : '—'}
                    </td>
                    <td className="py-1.5 px-2 text-right text-indigo-300">
                      {b.retentionRatePct}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 3. ACCUMULATION VS DISTRIBUTION PRESSURE GAUGE */}
      <div className="bg-slate-900/60 border border-slate-800/80 rounded-xl p-3 space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-emerald-400">
            Accumulation Pressure: {summaryMetrics.accumulationPressurePct}%
          </span>
          <span className="text-[11px] text-slate-400 font-medium">
            {(() => {
              const leadDistPct = Number(topDistributors?.[0]?.shareOfVolumePct ?? 0);
              const scr3 = Number((rawPayload as any)?.scr3SellPct ?? (rawPayload as any)?.bcr3SellPct ?? 0);
              const bcr3 = Number((rawPayload as any)?.bcr3BuyPct ?? 0);
              if (leadDistPct >= 25 || (scr3 >= 55 && scr3 > bcr3 + 4)) {
                return '🚨 Heavy Whale Offload (Seller-Dominated)';
              }
              if (summaryMetrics.accumulationPressurePct >= 62) {
                return summaryMetrics.isThinLiquidity1D
                  ? '💧 Concentrated Buying (Thin Liquidity)'
                  : '🔥 Strong Institutional Absorption';
              }
              if (summaryMetrics.accumulationPressurePct <= 38) return '⚠️ Heavy Floor-Sheet Distribution';
              return '⚖️ Balanced Two-Way Rotation';
            })()}
          </span>
          <span className="font-semibold text-rose-400">
            Distribution: {100 - summaryMetrics.accumulationPressurePct}%
          </span>
        </div>
        <div className="w-full h-2.5 bg-rose-500/30 rounded-full overflow-hidden flex">
          <div
            className="h-full bg-gradient-to-r from-emerald-600 to-teal-400 transition-all duration-300"
            style={{ width: `${summaryMetrics.accumulationPressurePct}%` }}
          />
        </div>
      </div>

      {/* 3b. CORNERED-FLOAT + 20% MONTHLY RALLY DUMP-RISK WARNING */}
      {rawPayload?.corneredFloatRisk && rawPayload.corneredFloatRisk.tier !== 'UNKNOWN_FLOAT' && rawPayload.corneredFloatRisk.tier !== 'NORMAL' && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
            rawPayload.corneredFloatRisk.isHighDumpRisk
              ? 'bg-rose-950/35 border-rose-500/45 text-rose-200'
              : rawPayload.corneredFloatRisk.tier === 'ELEVATED_CONCENTRATION'
              ? 'bg-amber-950/30 border-amber-500/40 text-amber-200'
              : 'bg-emerald-950/25 border-emerald-500/35 text-emerald-200'
          }`}
        >
          <div className="space-y-0.5">
            <div className="font-bold">
              {rawPayload.corneredFloatRisk.isHighDumpRisk
                ? '🚨 Cornered-Float Dump Risk (≥16% Float + ≥20% Monthly Run-Up)'
                : rawPayload.corneredFloatRisk.tier === 'ELEVATED_CONCENTRATION'
                ? '⚠️ Elevated Free-Float Concentration'
                : '🟢 Quiet Free-Float Accumulation (Flat Price)'}
            </div>
            {rawPayload.corneredFloatRisk.warning && (
              <div className="text-[11px] opacity-90">{rawPayload.corneredFloatRisk.warning}</div>
            )}
          </div>
          <span className="font-mono text-[11px] opacity-90 whitespace-nowrap">
            Float Held: {rawPayload.corneredFloatRisk.topBrokerFloatPct ?? '—'}%
            {rawPayload.corneredFloatRisk.monthlyReturnPct != null
              ? ` • 1M: ${rawPayload.corneredFloatRisk.monthlyReturnPct >= 0 ? '+' : ''}${rawPayload.corneredFloatRisk.monthlyReturnPct}%`
              : ''}
          </span>
        </div>
      )}

      {/* 4. SPLIT VIEW: TOP 5 ACCUMULATORS VS TOP 5 DISTRIBUTORS */}
      {loading ? (
        <div className="py-12 text-center text-xs text-slate-400 animate-pulse">
          Aggregating {timeframe} floor-sheet transactions &amp; broker anomaly scores for{' '}
          {cleanSymbol}...
        </div>
      ) : loadError ? (
        <div className="py-12 text-center text-xs text-slate-400 border border-dashed border-rose-900/40 rounded-xl space-y-3">
          <p className="text-rose-300 font-medium">{loadError}</p>
          <button
            type="button"
            onClick={() => {
              setLoadError(null);
              setRetryCount((c) => c + 1);
            }}
            className="px-3.5 py-1.5 bg-rose-600/20 hover:bg-rose-600/40 text-rose-200 border border-rose-500/30 rounded-lg font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer transition"
          >
            🔄 Retry Loading {timeframe}
          </button>
        </div>
      ) : isMaskedIntraday1D ? null : topAccumulators.length === 0 && topDistributors.length === 0 ? (
        <div className="py-10 text-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-xl">
          No floor-sheet broker records found for <strong>{cleanSymbol}</strong> in the{' '}
          {timeframe} window.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* LEFT: TOP 5 ACCUMULATORS (SMART MONEY BUYING) */}
          <div className="border border-emerald-500/20 bg-slate-900/40 rounded-xl overflow-hidden">
            <div className="bg-emerald-950/30 border-b border-emerald-500/20 px-3.5 py-2.5 flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                Top 5 Accumulators ({timeframe} Net Buyers)
              </span>
              <span className="text-[11px] text-slate-400">Anomaly &bull; Ticket Size</span>
            </div>

            <div className="divide-y divide-slate-800/60">
              {topAccumulators.map((b) => (
                <div
                  key={`acc-${b.brokerId}`}
                  className="p-3 hover:bg-slate-800/40 transition flex items-center justify-between gap-2"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sm text-white">
                        Broker #{b.brokerId}
                      </span>
                      <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                        {b.anomalyScore}x Share
                      </span>
                      {b.buyTradesCount > 0 && b.avgBuyTicketKitta > 0 && (
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border ${
                            b.footprintType === 'INSTITUTIONAL'
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : b.footprintType === 'HNI_MIX'
                              ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                              : 'bg-slate-800 text-slate-400 border-slate-700'
                          }`}
                        >
                          {b.avgBuyTicketKitta} kitta/tx (
                          {b.footprintType === 'INSTITUTIONAL'
                            ? 'Inst.'
                            : b.footprintType === 'HNI_MIX'
                            ? 'HNI'
                            : 'Retail'}
                          )
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono">
                      Buy: {formatInt(b.buyVolume)} &bull; Sell: {formatInt(b.sellVolume)} &bull; Buy VWAP:{' '}
                      <span className="text-slate-200">{formatPrice(b.buyVwap > 0 ? b.buyVwap : (currentPrice || 0))}</span>
                    </div>
                  </div>

                  <div className="text-right font-mono whitespace-nowrap">
                    <div className="text-sm font-bold text-emerald-400">
                      +{formatInt(b.netVolume)} kitta
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {formatLakhs(b.netTurnoverNpr !== 0 ? b.netTurnoverNpr : (b.netVolume * (b.buyVwap || currentPrice || 100)))}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* RIGHT: TOP 5 DISTRIBUTORS (SUPPLY DUMPING) */}
          <div className="border border-rose-500/20 bg-slate-900/40 rounded-xl overflow-hidden">
            <div className="bg-rose-950/30 border-b border-rose-500/20 px-3.5 py-2.5 flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-rose-400">
                Top 5 Distributors ({timeframe} Net Sellers)
              </span>
              <span className="text-[11px] text-slate-400">Exit VWAP &bull; Net Supply</span>
            </div>

            <div className="divide-y divide-slate-800/60">
              {topDistributors.map((b) => (
                <div
                  key={`dist-${b.brokerId}`}
                  className="p-3 hover:bg-slate-800/40 transition flex items-center justify-between gap-2"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-sm text-white">
                        Broker #{b.brokerId}
                      </span>
                      {b.sellTradesCount > 0 && (
                        <span className="text-[11px] text-slate-400">
                          ({b.sellTradesCount} sell tickets)
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono">
                      Sell: {formatInt(b.sellVolume)} &bull; Buy: {formatInt(b.buyVolume)} &bull; Sell VWAP:{' '}
                      <span className="text-slate-200">{formatPrice(b.sellVwap > 0 ? b.sellVwap : (currentPrice || 0))}</span>
                    </div>
                  </div>

                  <div className="text-right font-mono whitespace-nowrap">
                    <div className="text-sm font-bold text-rose-400">
                      {formatInt(b.netVolume)} kitta
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {formatLakhs(b.netTurnoverNpr !== 0 ? b.netTurnoverNpr : (b.netVolume * (b.sellVwap || currentPrice || 100)))}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 5. FLOORSHEET INTERPRETATION CAVEATS */}
      <div className="rounded-xl border border-slate-800/80 bg-slate-950/50 px-3.5 py-2 text-[11px] text-slate-400 space-y-0.5">
        {(Array.isArray(rawPayload?.floorsheetCaveats) && rawPayload.floorsheetCaveats.length > 0
          ? rawPayload.floorsheetCaveats
          : [
              'BO-to-BO off-market transfers do not appear on the public NEPSE floorsheet.',
              'A single broker ID aggregates hundreds of distinct retail and institutional client accounts.',
            ]
        ).map((caveat: string, idx: number) => (
          <div key={`cav-${idx}`}>• {caveat}</div>
        ))}
      </div>
    </div>
  );
}

/**
 * Exported Wrapper with Built-In Error Boundary Protection
 */
export function BrokerSmartMoneyCard(props: BrokerSmartMoneyCardProps) {
  const [resetKey, setResetKey] = useState(0);

  return (
    <BrokerSmartMoneyErrorBoundary onReset={() => setResetKey((k) => k + 1)}>
      <BrokerSmartMoneyCardInner key={`${props.symbol}-${resetKey}`} {...props} />
    </BrokerSmartMoneyErrorBoundary>
  );
}

