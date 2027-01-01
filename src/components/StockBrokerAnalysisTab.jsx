import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  TrendingUp, TrendingDown, Layers, ShieldCheck, Filter,
  ArrowUpRight, ArrowDownRight, RefreshCw, BarChart2, PieChart, Info,
  Calendar, LayoutGrid, List, Search, RotateCcw, Download
} from 'lucide-react';
import { getBrokerName, formatBrokerAmount } from '../utils/accumulationDistributionEngine';
import { exportBrokerAnalysisReport, exportStockFloorsheet } from '../utils/floorsheetExport';
import { fetchRealBrokerAnalysis, fetchFromBackend, fetchAvailableTradingDates } from '../utils/liveData';
import { getHistoricalSubfileBrokerAnalysis } from '../utils/localLedgerManager';
import { formatNptDateIso, isMarketOpen, latestTradingSession } from '../utils/nepseCalendar';
import { SessionDateDropdown } from './SessionDateDropdown';
import { triggerHaptic } from '../utils/haptics';
import LoadingShimmerBar from './LoadingShimmerBar';
import { getCumulativeBrokerData } from '../utils/historyCache.js';
import {
  computeBrokerSideVwaps,
  computeCanonicalDailyInstNetFlow,
  buildZeroSumRows
} from '../utils/sharedBrokerAggregationEngine.js';

function safeNum(val, fallback = 0) {
  const n = Number(val);
  return isNaN(n) ? fallback : n;
}

function safeFmtInt(val) {
  return safeNum(val, 0).toLocaleString();
}

function safeFmtDec(val, digits = 2) {
  return safeNum(val, 0).toFixed(digits);
}

function formatCompactQty(val) {
  const n = Math.abs(safeNum(val, 0));
  if (n >= 10000000) return `${(n / 10000000).toFixed(1)}Cr`;
  if (n >= 100000) return `${(n / 100000).toFixed(1)}L`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return n.toLocaleString();
}

function formatShareHubCurrency(val) {
  const n = safeNum(val, 0);
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}${(abs / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e7) return `${sign}${(abs / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e5) return `${sign}${(abs / 1e5).toFixed(2)} L`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(2)} K`;
  return `${sign}Rs ${abs.toFixed(0)}`;
}

export function formatBrokerDisplay(id, name) {
  const cleanId = String(id ?? '').trim();
  if (!name || name === `Broker #${cleanId}` || name === `#${cleanId}`) return `Broker #${cleanId}`;
  // Strip any trailing duplicate "(#14)" or "(14)" before prefixing "#14 "
  const stripped = String(name)
    .replace(new RegExp(`\\s*\\(#?${cleanId}\\)\\s*$`, 'i'), '')
    .trim();
  if (!stripped) return `Broker #${cleanId}`;
  if (stripped.startsWith(`Broker #${cleanId}`) || stripped.startsWith(`#${cleanId}`)) return stripped;
  return `#${cleanId} ${stripped}`;
}

function StockBrokerAnalysisTabInner({
  brokerData = null,
  floorsheetData = [],
  symbol = '',
  ltp = 0,
  selectedDays = 1,
  selectedDate = '',
  onDaysChange = null,
  onDateChange = null,
  loading = false,
  allTimeHoldingData = null,
  availableDates: propAvailableDates = []
}) {
  const [activeSubTab, setActiveSubTab] = useState('brokers'); // 'brokers' | 'acc_dist' | 'zero_sum'
  const [chartTab, setChartTab] = useState('holdings'); // 'holdings' | 'buyers' | 'sellers'
  const [brokerRoleFilter, setBrokerRoleFilter] = useState('all'); // 'all' | 'buyers' | 'sellers' | 'holdings'
  const [viewMode, setViewMode] = useState('cards'); // 'cards' | 'compact' | 'datewise'
  const [rankingMetric, setRankingMetric] = useState('netFlow'); // 'netFlow' | 'netQty' | 'grossAmt' | 'grossQty'
  const [zeroSumUnit, setZeroSumUnit] = useState('amount'); // 'amount' | 'qty'
  const [filterQuery, setFilterQuery] = useState('');
  const [localDays, setLocalDays] = useState(selectedDays || 1);
  const [localDate, setLocalDate] = useState(selectedDate || '');
  const [localFromDate, setLocalFromDate] = useState('');
  const [localToDate, setLocalToDate] = useState('');
  const [internalBrokerData, setInternalBrokerData] = useState(null);
  const [internalLoading, setInternalLoading] = useState(false);
  const [tableHoldingView, setTableHoldingView] = useState(() => (selectedDate || selectedDays === 1 ? 'session' : 'cumulative')); // 'session' | 'cumulative'

  useEffect(() => {
    if (selectedDate || selectedDays === 1) {
      setTableHoldingView('session');
    }
  }, [selectedDate, selectedDays]);
  const [cumulativeHoldingMap, setCumulativeHoldingMap] = useState(() => {
    const cum = getCumulativeBrokerData(symbol);
    if (!cum) return {};
    const map = {};
    const posList = cum.allHoldings || cum.topHoldings || cum.topAccumulators || [];
    const negList = cum.allDistributors || cum.topDistributors || [];
    const list = [...posList, ...negList];
    for (const b of list) {
      const id = String(b.brokerId || b.broker || b.id || b.brokerNo || '').replace(/^0+/, '');
      if (!id || map[id]) continue;
      const buyQty = Number(b.buyQty ?? b.buyVol ?? b.buyKitta ?? b.volume ?? 0);
      const sellQty = Number(b.sellQty ?? b.sellVol ?? b.sellKitta ?? 0);
      const netQty = Number(b.netQty ?? b.netKitta ?? b.signedHoldQty ?? b.netVol ?? b.remainingQty ?? b.holdKitta ?? (buyQty - sellQty));
      const buyAmt = Number(b.buyAmt ?? b.buyAmount ?? b.buyTurnoverNpr ?? 0);
      const sellAmt = Number(b.sellAmt ?? b.sellAmount ?? b.sellTurnoverNpr ?? 0);
      const avgBuy = Number(b.avgBuyRate ?? b.avgBuyPrice ?? (buyQty > 0 ? buyAmt / buyQty : 0));
      const avgSell = Number(b.avgSellRate ?? b.avgSellPrice ?? (sellQty > 0 ? sellAmt / sellQty : 0));
      const holdAmt = netQty > 0 ? (b.holdAmt || b.totalHeldAmt || (buyAmt - sellAmt > 0 ? buyAmt - sellAmt : netQty * (avgBuy || ltp || 100))) : (netQty < 0 ? netQty * (avgSell || ltp || 100) : 0);
      const retention = buyQty > 0 ? Number(((Math.max(0, netQty) / buyQty) * 100).toFixed(1)) : (b.retentionPct !== undefined ? Number(b.retentionPct) : 0);
      map[id] = {
        id,
        name: b.name || b.brokerName || getBrokerName(id),
        totalHeldQty: Math.max(0, netQty),
        netQty,
        totalHeldAmt: holdAmt,
        avgBuyRate: +avgBuy.toFixed(2),
        avgSellRate: +avgSell.toFixed(2),
        retentionPct: retention,
        totalBuyQty: buyQty,
        totalSellQty: sellQty,
      };
    }
    return map;
  });
  const [zeroSumShowAll, setZeroSumShowAll] = useState(false);
  const [totalCumulativeHoldingKitta, setTotalCumulativeHoldingKitta] = useState(() => {
    const cum = getCumulativeBrokerData(symbol);
    if (!cum) return 0;
    if (cum.totalSharesHeldTillNow) return Number(cum.totalSharesHeldTillNow);
    const list = cum.allHoldings || cum.topHoldings || cum.topAccumulators || [];
    return list.reduce((sum, b) => sum + (Number(b.netQty || b.totalHeldQty || 0) > 0 ? Number(b.netQty || b.totalHeldQty || 0) : 0), 0);
  });
  const [holdingCoverage, setHoldingCoverage] = useState(() => {
    const cum = getCumulativeBrokerData(symbol);
    return cum?.coverage || allTimeHoldingData?.coverage || null;
  });
  const [allStoredDates, setAllStoredDates] = useState([]);
  const [multiDayDailyFlow, setMultiDayDailyFlow] = useState([]);
  const [dateSortOrder, setDateSortOrder] = useState('desc'); // 'desc' | 'asc'
  const [dateSortField, setDateSortField] = useState('date'); // 'date' | 'volume' | 'turnover' | 'vwap' | 'trades'
  const [tableSortField, setTableSortField] = useState('cumHoldQty'); // 'cumHoldQty' | 'id' | 'cumHoldAmt' | 'cumAvgBuy' | 'cumAvgSell' | 'cumRetentionPct'
  const [tableSortOrder, setTableSortOrder] = useState('desc'); // 'desc' | 'asc'

  // Sync props to local state
  useEffect(() => {
    if (selectedDays) setLocalDays(selectedDays);
  }, [selectedDays]);

  useEffect(() => {
    if (selectedDate !== undefined) setLocalDate(selectedDate);
  }, [selectedDate]);

  // Track active symbol and sequence counters to discard stale async broker responses
  const activeSymbolRef = useRef(symbol);
  const fetchSeqRef = useRef(0);
  useEffect(() => {
    activeSymbolRef.current = symbol;
    fetchSeqRef.current++;
  }, [symbol]);

  // Immediately hydrate all available trading dates from prop or background API
  useEffect(() => {
    if (Array.isArray(propAvailableDates) && propAvailableDates.length > 0) {
      setAllStoredDates(prev => Array.from(new Set([...prev, ...propAvailableDates])).sort().reverse());
    } else {
      fetchAvailableTradingDates().then(dates => {
        if (Array.isArray(dates) && dates.length > 0) {
          setAllStoredDates(prev => Array.from(new Set([...prev, ...dates])).sort().reverse());
        }
      }).catch(() => {});
    }
  }, [propAvailableDates]);

  const effectiveDays = onDaysChange ? selectedDays : localDays;
  const effectiveDate = onDateChange ? selectedDate : localDate;

  // Prefetch Multi-Day / 30-Day Cumulative Broker Holding Baseline Till Today & Full Month Sessions
  useEffect(() => {
    let active = true;
    let pollTimer = null;
    if (!symbol) return;

    // Immediately reset symbol-scoped holding states before hydrating the new symbol
    setInternalBrokerData(null);
    setCumulativeHoldingMap({});
    setMultiDayDailyFlow([]);
    setTotalCumulativeHoldingKitta(0);

    const parseAndSetHoldings = (bList, dateList = [], flowList = [], distList = []) => {
      if (!Array.isArray(bList) || bList.length === 0) return false;
      const map = {};
      const combined = [...bList, ...(Array.isArray(distList) ? distList : [])];
      for (const b of combined) {
        const id = String(b.brokerId || b.broker || b.id || b.brokerNo || '').replace(/^0+/, '');
        if (!id || map[id]) continue;
        const buyQty = Number(b.buyQty ?? b.buyVol ?? b.buyKitta ?? b.volume ?? 0);
        const sellQty = Number(b.sellQty ?? b.sellVol ?? b.sellKitta ?? 0);
        const netQty = Number(b.netQty ?? b.netKitta ?? b.signedHoldQty ?? b.netVol ?? b.remainingQty ?? b.holdKitta ?? (buyQty - sellQty));
        const buyAmt = Number(b.buyAmt ?? b.buyAmount ?? b.buyTurnoverNpr ?? 0);
        const sellAmt = Number(b.sellAmt ?? b.sellAmount ?? b.sellTurnoverNpr ?? 0);
        const avgBuy = Number(b.avgBuyRate ?? b.avgBuyPrice ?? (buyQty > 0 ? buyAmt / buyQty : 0));
        const avgSell = Number(b.avgSellRate ?? b.avgSellPrice ?? (sellQty > 0 ? sellAmt / sellQty : 0));
        const holdAmt = netQty > 0 ? (b.holdAmt || b.totalHeldAmt || (buyAmt - sellAmt > 0 ? buyAmt - sellAmt : netQty * (avgBuy || ltp || 100))) : (netQty < 0 ? netQty * (avgSell || ltp || 100) : 0);
        const retention = buyQty > 0 ? Number(((Math.max(0, netQty) / buyQty) * 100).toFixed(1)) : (b.retentionPct !== undefined ? Number(b.retentionPct) : 0);
        map[id] = {
          id,
          name: b.name || b.brokerName || getBrokerName(id),
          totalHeldQty: Math.max(0, netQty),
          netQty,
          totalHeldAmt: holdAmt,
          avgBuyRate: +avgBuy.toFixed(2),
          avgSellRate: +avgSell.toFixed(2),
          retentionPct: retention,
          totalBuyQty: buyQty,
          totalSellQty: sellQty,
        };
      }
      if (Object.keys(map).length > 0) {
        setCumulativeHoldingMap(map);
        if (Array.isArray(dateList) && dateList.length > 0) {
          setAllStoredDates(dateList);
        }
        if (Array.isArray(flowList) && flowList.length > 0) {
          setMultiDayDailyFlow(flowList);
        }
        return true;
      }
      return false;
    };

    // Immediate hydration from allTimeHoldingData prop or bundled cumulative ledger
    const allTimeProp = allTimeHoldingData?.data || allTimeHoldingData;
    const bundledCum = getCumulativeBrokerData(symbol);
    const bundledDist = bundledCum?.allDistributors || bundledCum?.topDistributors || [];
    if (allTimeProp) {
      const propBrokers = (Array.isArray(allTimeProp.allHoldings) && allTimeProp.allHoldings.length > 0)
        ? allTimeProp.allHoldings
        : ((Array.isArray(allTimeProp.topHoldings) && allTimeProp.topHoldings.length > 0)
            ? allTimeProp.topHoldings
            : (allTimeProp.brokers || []));
      const propDists = allTimeProp.allDistributors || allTimeProp.topDistributors || bundledDist;
      const propDates = allTimeProp.availableDates || [];
      const propFlow = allTimeProp.dailyFlow || [];
      if (propBrokers.length > 0) {
        parseAndSetHoldings(propBrokers, propDates, propFlow, propDists);
      }
      const sumPropHeld = propBrokers.reduce((sum, b) => sum + (Number(b.totalHeldQty || b.netQty || 0) > 0 ? Number(b.totalHeldQty || b.netQty || 0) : 0), 0);
      const effectivePropHeld = Number(allTimeProp.totalSharesHeldTillNow || sumPropHeld || 0);
      if (effectivePropHeld > 0) {
        setTotalCumulativeHoldingKitta(effectivePropHeld);
      }
    } else if (bundledCum) {
      const cumList = bundledCum.allHoldings || bundledCum.topHoldings || bundledCum.topAccumulators || [];
      if (cumList.length > 0) {
        parseAndSetHoldings(cumList, [], [], bundledDist);
        const sumCumHeld = cumList.reduce((sum, b) => sum + (Number(b.netQty || b.totalHeldQty || 0) > 0 ? Number(b.netQty || b.totalHeldQty || 0) : 0), 0);
        setTotalCumulativeHoldingKitta(Number(bundledCum.totalSharesHeldTillNow || sumCumHeld || 0));
      }
    }

    // Parallel fetch: All-Time Broker Vault + 30-Day Broker Analysis (with full dailyFlow) + All-Time Smart-Money endpoint + Local 5D Subfiles
    const p0 = fetchRealBrokerAnalysis(symbol, 'all', { refresh: false }).catch(() => null);
    const p1 = fetchRealBrokerAnalysis(symbol, 30, { refresh: false }).catch(() => null);
    const p2 = fetchFromBackend(`/api/stocks/${encodeURIComponent(symbol)}/smart-money?days=all`, 12000).catch(() => null);
    const pLocal = getHistoricalSubfileBrokerAnalysis(symbol, { days: 5 }).catch(() => null);

    Promise.all([p0, p1, p2, pLocal]).then(([rawResAll, rawRes30, rawResSm, resLocal]) => {
      if (!active) return;

      const resAll = rawResAll?.data || rawResAll;
      const res30 = rawRes30?.data || rawRes30;
      const resSm = rawResSm?.data || rawResSm;

      if (resAll?.coverage) setHoldingCoverage(resAll.coverage);
      else if (resSm?.coverage) setHoldingCoverage(resSm.coverage);
      else if (allTimeProp?.coverage) setHoldingCoverage(allTimeProp.coverage);

      const now = new Date();
      const nptMinutesOfDay = (now.getUTCHours() * 60 + now.getUTCMinutes() + 345) % 1440;
      const isOngoingMarketSession = (nptMinutesOfDay >= 11 * 60 && nptMinutesOfDay < 15 * 60 + 30);
      const todayNpt = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' });

      // Extract daily session flow (30 completed trading days merged with 5 authentic local subfiles)
      const localFlow = Array.isArray(resLocal?.dailyFlow) ? resLocal.dailyFlow : [];
      const rawRemoteFlow = (Array.isArray(res30?.dailyFlow) && res30.dailyFlow.length > 0)
        ? res30.dailyFlow
        : (Array.isArray(resAll?.dailyFlow) && resAll.dailyFlow.length > 0
            ? resAll.dailyFlow
            : (Array.isArray(resSm?.dailyFlow) ? resSm.dailyFlow : []));

      const combinedFlowMap = new Map();
      // Local 5D subfile seeds first, then authoritative remote flows overwrite matching dates
      localFlow.forEach(f => {
        if (f?.date) combinedFlowMap.set(f.date, f);
      });
      rawRemoteFlow.forEach(f => {
        if (f?.date) {
          const topB = f.topBuyer || f.topAccumulator;
          const topS = f.topSeller || f.topDistributor;
          const bQty = Number(topB?.buyQty || topB?.netQty || 0);
          const sQty = Number(topS?.sellQty || Math.abs(topS?.netQty || 0));
          const vol = Number(f.buyVol || f.totalVolume || 1);
          const bcr3 = Number(f.bcr3BuyPct || (vol > 0 ? +((bQty / vol) * 100).toFixed(1) : 0));
          const scr3 = Number(f.scr3SellPct || f.bcr3SellPct || (vol > 0 ? +((sQty / vol) * 100).toFixed(1) : 0));
          const sig = f.adSignal || (bcr3 > scr3 + 5 ? 'Accumulation' : (scr3 > bcr3 + 5 ? 'Distribution' : 'Neutral'));
          const net = (Array.isArray(f.brokers) && f.brokers.length > 0)
            ? computeCanonicalDailyInstNetFlow(f.brokers)
            : (f.netFlow !== undefined ? f.netFlow : (bQty - sQty));

          combinedFlowMap.set(f.date, {
            ...f,
            bcr3BuyPct: bcr3,
            scr3SellPct: scr3,
            adSignal: sig,
            netFlow: net,
            totalTrades: Number(f.totalTrades || f.trades || 0)
          });
        }
      });

      const flow = Array.from(combinedFlowMap.values())
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

      if (flow.length > 0) {
        setMultiDayDailyFlow(flow);
      }

      // Extract all stored trading dates (full multi-year floorsheet dates merged with local subfiles)
      const localDates = localFlow.map(f => f.date);
      const remoteDates = (
        (Array.isArray(resAll?.availableDates) && resAll.availableDates.length > 0) ? resAll.availableDates :
        (Array.isArray(resSm?.availableDates) && resSm.availableDates.length > 0) ? resSm.availableDates :
        (Array.isArray(res30?.availableDates) ? res30.availableDates : [])
      );
      const dates = Array.from(new Set([...localDates, ...remoteDates]));
      if (dates.length > 0) {
        setAllStoredDates(dates);
      }

      // Extract total cumulative shares held till now (authentic accumulator pool)
      const totalHeld = Number(
        resAll?.totalSharesHeldTillNow ||
        resSm?.totalSharesHeldTillNow ||
        res30?.totalSharesHeldTillNow ||
        0
      );
      if (totalHeld > 0) {
        setTotalCumulativeHoldingKitta(totalHeld);
      }

      // Extract broker list (prioritize allHoldings with authentic positive accumulator holdings)
      const listAll = (Array.isArray(resAll?.allHoldings) && resAll.allHoldings.length > 0)
        ? resAll.allHoldings
        : ((Array.isArray(resAll?.topHoldings) && resAll.topHoldings.length > 0)
            ? resAll.topHoldings
            : ((Array.isArray(resSm?.allHoldings) && resSm.allHoldings.length > 0)
                ? resSm.allHoldings
                : ((Array.isArray(resAll?.brokers) && resAll.brokers.length > 0)
                    ? resAll.brokers
                    : (Array.isArray(resSm?.brokers) ? resSm.brokers : []))));
      const listSm = Array.isArray(resSm?.allHoldings) && resSm.allHoldings.length > 0
        ? resSm.allHoldings
        : (Array.isArray(resSm?.brokers) ? resSm.brokers : []);
      const list30 = res30?.allHoldings || res30?.brokers || [];
      const primaryList = (listAll.length > 0) ? listAll : ((Array.isArray(listSm) && listSm.length > 0) ? listSm : list30);
      const distFallback = resAll?.allDistributors || resAll?.topDistributors || resSm?.allDistributors || resSm?.topDistributors || bundledDist;

      const parsed = parseAndSetHoldings(primaryList, dates, flow, distFallback);
      if (!parsed && list30.length > 0) {
        parseAndSetHoldings(list30, dates, flow, distFallback);
      }

      // If symbol's all-time historical floorsheet is still syncing in the background, poll every 4s until complete
      if (resSm && resSm.isCompleteHistory === false) {
        pollTimer = setTimeout(() => {
          if (!active) return;
          fetchFromBackend(`/api/stocks/${encodeURIComponent(symbol)}/smart-money?days=all`, 12000)
            .then(updatedSm => {
              if (active && updatedSm && updatedSm.success) {
                const updatedList = Array.isArray(updatedSm.data) ? updatedSm.data : (updatedSm.allHoldings || updatedSm.brokers || []);
                if (updatedList.length > 0) {
                  parseAndSetHoldings(updatedList, updatedSm.availableDates || dates, flow);
                }
                if (updatedSm.totalSharesHeldTillNow) {
                  setTotalCumulativeHoldingKitta(Number(updatedSm.totalSharesHeldTillNow));
                }
              }
            })
            .catch(() => {});
        }, 4000);
      }
    });

    return () => {
      active = false;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [symbol, ltp, allTimeHoldingData]);

  // Auto-fetch if brokerData is missing, empty, or from a different timeframe
  useEffect(() => {
    let active = true;
    if (!symbol) return;

    // Check if brokerData prop already matches requested timeframe and date
    const propIsMaskedLive1D = Boolean(
      brokerData &&
      (effectiveDays === 1 || Number(effectiveDays) === 1) &&
      !effectiveDate &&
      (brokerData.isBrokerMaskedIntraday || String(brokerData.source || '').startsWith('live_intraday'))
    );
    const propMatchesTimeframe = brokerData && (
      (brokerData.timeframeDays === effectiveDays || (!brokerData.timeframeDays && effectiveDays === 1)) &&
      ((Array.isArray(brokerData.brokers) && brokerData.brokers.length > 0) || propIsMaskedLive1D)
    );
    const propMatchesDate = !effectiveDate || (
      brokerData && (brokerData.businessDate === effectiveDate || brokerData.date === effectiveDate)
    );

    if (propMatchesTimeframe && propMatchesDate) {
      setInternalBrokerData(null);
      return;
    }

    // When parent provides onDateChange or onDaysChange, parent manages primary state synchronization
    if (loading || onDateChange || onDaysChange) {
      return;
    }

    setInternalLoading(true);
    fetchRealBrokerAnalysis(symbol, effectiveDays, { date: effectiveDate, refresh: isMarketOpen() && Number(effectiveDays) === 1 && !effectiveDate })
      .then(res => {
        if (active && res && (res.brokers?.length > 0 || res.topBuyers?.length > 0 || res.dailyFlow?.length > 0 || res.isBrokerMaskedIntraday || String(res.source || '').startsWith('live_intraday'))) {
          setInternalBrokerData(res);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setInternalLoading(false);
      });

    return () => { active = false; };
  }, [symbol, effectiveDays, effectiveDate, brokerData, loading, onDateChange, onDaysChange]);

  // Live 10s tick-by-tick refresh inside Broker Dominance 1D tab during open NEPSE trading hours
  useEffect(() => {
    if (!symbol || effectiveDate || Number(effectiveDays) !== 1 || !isMarketOpen()) return;
    let active = true;
    const pollId = setInterval(() => {
      if (!active || !isMarketOpen()) return;
      fetchRealBrokerAnalysis(symbol, 1, { date: '', refresh: true })
        .then(res => {
          if (active && res && activeSymbolRef.current === symbol) {
            setInternalBrokerData(res);
          }
        })
        .catch(() => {});
    }, 10000);
    return () => {
      active = false;
      clearInterval(pollId);
    };
  }, [symbol, effectiveDays, effectiveDate]);

  const activeBrokerData = useMemo(() => {
    // If effectiveDate is selected, ensure we strictly resolve data for this date
    if (effectiveDate) {
      if (internalBrokerData && (internalBrokerData.businessDate === effectiveDate || internalBrokerData.date === effectiveDate)) {
        return internalBrokerData;
      }
      if (brokerData && (brokerData.businessDate === effectiveDate || brokerData.date === effectiveDate)) {
        return brokerData;
      }
      // If dailyFlow in either dataset contains this session, extract that single session in 0ms
      const dayFromInternal = internalBrokerData?.dailyFlow?.find(df => df.date === effectiveDate);
      if (dayFromInternal && Array.isArray(dayFromInternal.brokers) && dayFromInternal.brokers.length > 0) {
        return {
          ...internalBrokerData,
          businessDate: effectiveDate,
          date: effectiveDate,
          tradingDays: 1,
          timeframeDays: 1,
          totalVolume: dayFromInternal.buyVol || dayFromInternal.totalVolume || 0,
          totalAmount: dayFromInternal.turnover || dayFromInternal.amount || 0,
          vwap: dayFromInternal.vwap || 0,
          adSignal: dayFromInternal.adSignal || 'Neutral',
          adStrength: dayFromInternal.adStrength || '',
          bcr3BuyPct: dayFromInternal.bcr3BuyPct || 0,
          bcr3SellPct: dayFromInternal.scr3SellPct || 0,
          leadAccumulator: dayFromInternal.topAccumulator,
          leadDistributor: dayFromInternal.topDistributor,
          topAccumulator: dayFromInternal.topAccumulator,
          topDistributor: dayFromInternal.topDistributor,
          brokers: dayFromInternal.brokers,
          topBuyers: dayFromInternal.brokers.filter(b => b.buyQty > 0).sort((a, b) => b.buyQty - a.buyQty),
          topSellers: dayFromInternal.brokers.filter(b => b.sellQty > 0).sort((a, b) => b.sellQty - a.sellQty),
          topAccumulators: dayFromInternal.brokers.filter(b => (b.netQty || (b.buyQty - b.sellQty)) > 0).sort((a, b) => (b.netQty || (b.buyQty - b.sellQty)) - (a.netQty || (a.buyQty - a.sellQty))),
          topDistributors: dayFromInternal.brokers.filter(b => (b.netQty || (b.buyQty - b.sellQty)) < 0).sort((a, b) => (a.netQty || (a.buyQty - a.sellQty)) - (b.netQty || (b.buyQty - b.sellQty))),
        };
      }
      const dayFromProp = brokerData?.dailyFlow?.find(df => df.date === effectiveDate);
      if (dayFromProp && Array.isArray(dayFromProp.brokers) && dayFromProp.brokers.length > 0) {
        return {
          ...brokerData,
          businessDate: effectiveDate,
          date: effectiveDate,
          tradingDays: 1,
          timeframeDays: 1,
          totalVolume: dayFromProp.buyVol || dayFromProp.totalVolume || 0,
          totalAmount: dayFromProp.turnover || dayFromProp.amount || 0,
          vwap: dayFromProp.vwap || 0,
          adSignal: dayFromProp.adSignal || 'Neutral',
          adStrength: dayFromProp.adStrength || '',
          bcr3BuyPct: dayFromProp.bcr3BuyPct || 0,
          bcr3SellPct: dayFromProp.scr3SellPct || 0,
          leadAccumulator: dayFromProp.topAccumulator,
          leadDistributor: dayFromProp.topDistributor,
          topAccumulator: dayFromProp.topAccumulator,
          topDistributor: dayFromProp.topDistributor,
          brokers: dayFromProp.brokers,
          topBuyers: dayFromProp.brokers.filter(b => b.buyQty > 0).sort((a, b) => b.buyQty - a.buyQty),
          topSellers: dayFromProp.brokers.filter(b => b.sellQty > 0).sort((a, b) => b.sellQty - a.sellQty),
          topAccumulators: dayFromProp.brokers.filter(b => (b.netQty || (b.buyQty - b.sellQty)) > 0).sort((a, b) => (b.netQty || (b.buyQty - b.sellQty)) - (a.netQty || (a.buyQty - a.sellQty))),
          topDistributors: dayFromProp.brokers.filter(b => (b.netQty || (b.buyQty - b.sellQty)) < 0).sort((a, b) => (a.netQty || (a.buyQty - a.sellQty)) - (b.netQty || (b.buyQty - b.sellQty))),
        };
      }
      const dayFromMulti = multiDayDailyFlow?.find(df => df.date === effectiveDate);
      if (dayFromMulti && Array.isArray(dayFromMulti.brokers) && dayFromMulti.brokers.length > 0) {
        return {
          symbol,
          businessDate: effectiveDate,
          date: effectiveDate,
          tradingDays: 1,
          timeframeDays: 1,
          totalVolume: dayFromMulti.buyVol || dayFromMulti.totalVolume || 0,
          totalAmount: dayFromMulti.turnover || dayFromMulti.amount || 0,
          vwap: dayFromMulti.vwap || 0,
          adSignal: dayFromMulti.adSignal || 'Neutral',
          adStrength: dayFromMulti.adStrength || '',
          bcr3BuyPct: dayFromMulti.bcr3BuyPct || 0,
          bcr3SellPct: dayFromMulti.scr3SellPct || 0,
          leadAccumulator: dayFromMulti.topAccumulator,
          leadDistributor: dayFromMulti.topDistributor,
          topAccumulator: dayFromMulti.topAccumulator,
          topDistributor: dayFromMulti.topDistributor,
          brokers: dayFromMulti.brokers,
          topBuyers: dayFromMulti.brokers.filter(b => b.buyQty > 0).sort((a, b) => b.buyQty - a.buyQty),
          topSellers: dayFromMulti.brokers.filter(b => b.sellQty > 0).sort((a, b) => b.sellQty - a.sellQty),
          topAccumulators: dayFromMulti.brokers.filter(b => (b.netQty || (b.buyQty - b.sellQty)) > 0).sort((a, b) => (b.netQty || (b.buyQty - b.sellQty)) - (a.netQty || (a.buyQty - a.sellQty))),
          topDistributors: dayFromMulti.brokers.filter(b => (b.netQty || (b.buyQty - b.sellQty)) < 0).sort((a, b) => (a.netQty || (a.buyQty - a.sellQty)) - (b.netQty || (b.buyQty - b.sellQty))),
        };
      }
      // When an explicit date is selected, NEVER return another date's data!
      return null;
    }

    if (effectiveDays === 'all' || effectiveDays === 'ALL' || Number(effectiveDays) >= 300) {
      if (internalBrokerData && (internalBrokerData.timeframe === 'ALL' || internalBrokerData.tradingDays >= 30)) {
        return internalBrokerData;
      }
      if (brokerData && (brokerData.symbol === symbol || !brokerData.symbol) && (brokerData.timeframe === 'ALL' || brokerData.tradingDays >= 30)) {
        return brokerData;
      }
      if (allTimeHoldingData && (allTimeHoldingData.symbol === symbol || !allTimeHoldingData.symbol) && (Array.isArray(allTimeHoldingData.topHoldings) || Array.isArray(allTimeHoldingData.allHoldings) || Array.isArray(allTimeHoldingData.brokers))) {
        return allTimeHoldingData;
      }
      const cum = getCumulativeBrokerData(symbol);
      if (cum) {
        const topAccs = (cum.allHoldings || cum.topHoldings || cum.topAccumulators || []).map((a) => ({
          broker: String(a.broker || a.brokerId || a.id),
          id: String(a.broker || a.brokerId || a.id),
          brokerId: String(a.broker || a.brokerId || a.id),
          name: a.name || a.brokerName || getBrokerName(String(a.broker || a.brokerId || a.id)),
          netQty: Number(a.netQty || 0),
          signedHoldQty: Number(a.netQty || 0),
          holdQty: Math.max(0, Number(a.netQty || 0)),
          totalHeldQty: Math.max(0, Number(a.netQty || 0)),
          buyQty: Number(a.buyVol || a.buyQty || a.netQty || 0),
          sellQty: Number(a.sellVol || a.sellQty || 0),
          buyAmt: (Number(a.buyVol || a.buyQty || a.netQty || 0)) * (Number(a.avgBuyRate || a.avgBuyPrice || cum.institutionalCostBasis || 100)),
          sellAmt: (Number(a.sellVol || a.sellQty || 0)) * (Number(a.avgBuyRate || a.avgBuyPrice || cum.institutionalCostBasis || 100)),
          avgBuyRate: Number(a.avgBuyRate || a.avgBuyPrice || cum.institutionalCostBasis || 0),
          avgBuyPrice: Number(a.avgBuyRate || a.avgBuyPrice || cum.institutionalCostBasis || 0),
          retentionPct: a.buyVol > 0 ? Math.round((Number(a.netQty || 0) / Number(a.buyVol)) * 100) : 100
        }));
        const topDists = (cum.allDistributors || cum.topDistributors || []).map((d) => ({
          broker: String(d.broker || d.brokerId || d.id),
          id: String(d.broker || d.brokerId || d.id),
          brokerId: String(d.broker || d.brokerId || d.id),
          name: d.name || d.brokerName || getBrokerName(String(d.broker || d.brokerId || d.id)),
          netQty: Number(d.netQty || 0),
          signedHoldQty: Number(d.netQty || 0),
          holdQty: 0,
          totalHeldQty: 0,
          buyQty: Number(d.buyVol || d.buyQty || 0),
          sellQty: Number(d.sellVol || d.sellQty || Math.abs(d.netQty || 0)),
          avgSellRate: Number(d.avgSellRate || d.avgSellPrice || cum.institutionalCostBasis || 0),
          avgSellPrice: Number(d.avgSellRate || d.avgSellPrice || cum.institutionalCostBasis || 0)
        }));
        const totalHeld = Number(cum.totalSharesHeldTillNow || 0) || topAccs.reduce((s, a) => s + (a.netQty > 0 ? a.netQty : 0), 0);
        const dynamicSessions = Number(cum.coverage?.sessionCount || cum.coverage?.tradingDays || cum.tradingDays || cum.timeframeDays || 42);
        return {
          symbol,
          timeframe: 'ALL',
          timeframeDays: dynamicSessions,
          tradingDays: dynamicSessions,
          totalSharesHeldTillNow: totalHeld,
          totalHoldQty: totalHeld,
          totalVolume: cum.totalVolume || 0,
          totalTurnover: (cum.totalVolume || 0) * (cum.institutionalCostBasis || 100),
          vwap: cum.institutionalCostBasis || 0,
          topHoldings: topAccs,
          allHoldings: topAccs,
          topBuyers: topAccs,
          topSellers: topDists,
          topAccumulators: topAccs,
          topDistributors: topDists,
          topHoldingBroker: topAccs[0] || null,
          topAccumulator: topAccs[0] || null,
          brokers: [...topAccs, ...topDists],
          allBrokers: [...topAccs, ...topDists],
          avgAccumulatorBuyPrice: cum.institutionalCostBasis || topAccs[0]?.avgBuyRate || 0,
          bcr3BuyPct: cum.bcr3Cumulative || 0,
          scr3SellPct: cum.scr3Cumulative || 0,
          smartMoneyNetFlowPct: cum.smartMoneyNetFlowPct || 0,
          adSignal: (cum.smartMoneyNetFlowPct || 0) > 5 ? 'Accumulation' : (cum.smartMoneyNetFlowPct || 0) < -5 ? 'Distribution' : 'Neutral',
          isReal: true,
          source: 'cumulative_broker_ledger_baseline',
          coverage: cum.coverage || {
            startDate: '2022-01-25',
            endDate: latestTradingSession(new Date(), !isMarketOpen(new Date())),
            sessionCount: dynamicSessions,
            tradingDays: dynamicSessions,
            isLifetime: false,
            label: `Since 2022-01-25 (${dynamicSessions} sessions)`,
            disclaimer: `Covered from 2022-01-25 to ${latestTradingSession(new Date(), !isMarketOpen(new Date()))} (${dynamicSessions} sessions). Pre-2022-01-25 baseline unknown. Unadjusted for corporate actions.`,
            isLiveIncomplete: false,
            lastUpdated: new Date().toISOString()
          }
        };
      }
    }

    if (internalBrokerData && (
      (Array.isArray(internalBrokerData.brokers) && internalBrokerData.brokers.length > 0) ||
      (Array.isArray(internalBrokerData.dailyFlow) && internalBrokerData.dailyFlow.length > 0) ||
      internalBrokerData.isBrokerMaskedIntraday ||
      String(internalBrokerData.source || '').startsWith('live_intraday')
    )) {
      const dataDays = internalBrokerData.timeframeDays || internalBrokerData.tradingDays || internalBrokerData.days || 1;
      if (effectiveDays === 'all' || effectiveDays === 'ALL') {
        if (internalBrokerData.timeframe === 'ALL' || Number(dataDays) >= 30) {
          return internalBrokerData;
        }
      } else if (Number(dataDays) === Number(effectiveDays)) {
        return internalBrokerData;
      }
    }
    if (brokerData && (brokerData.symbol === symbol || !brokerData.symbol)) {
      const parentDays = brokerData.timeframeDays || brokerData.tradingDays || brokerData.days || 1;
      if (effectiveDays === 'all' || effectiveDays === 'ALL') {
        if (brokerData.timeframe === 'ALL' || Number(parentDays) >= 30) {
          return brokerData;
        }
      } else if (Number(parentDays) === Number(effectiveDays)) {
        return brokerData;
      }
    }
    return null;
  }, [effectiveDate, effectiveDays, internalBrokerData, brokerData, multiDayDailyFlow, allTimeHoldingData, symbol]);

  const isTabLoading = Boolean(loading || internalLoading);

  const handleDaysSelect = (d) => {
    const reqSym = symbol;
    const seq = ++fetchSeqRef.current;
    setLocalDays(d);
    setLocalDate('');
    setLocalFromDate('');
    setLocalToDate('');
    // Retain internalBrokerData during fetch to eliminate transient empty / 0-shares jitter
    if (onDateChange) onDateChange('');
    if (onDaysChange) {
      setInternalLoading(false);
      onDaysChange(d);
      return;
    }
    setInternalLoading(true);
    let timeoutId;
    Promise.race([
      fetchRealBrokerAnalysis(reqSym, d, { date: '', refresh: isMarketOpen() && Number(d) === 1 }),
      new Promise((_, reject) => { timeoutId = setTimeout(() => reject(new Error('Broker fetch timeout')), 5000); })
    ])
      .then(res => { if (res && seq === fetchSeqRef.current && activeSymbolRef.current === reqSym) setInternalBrokerData(res); })
      .catch(() => {})
      .finally(() => {
        if (timeoutId) clearTimeout(timeoutId);
        if (seq === fetchSeqRef.current && activeSymbolRef.current === reqSym) setInternalLoading(false);
      });
  };

  const handleDateSelect = (dt) => {
    const reqSym = symbol;
    const seq = ++fetchSeqRef.current;
    setLocalDate(dt);
    setLocalFromDate('');
    setLocalToDate('');
    if (dt) {
      setLocalDays(1);
      if (onDaysChange) onDaysChange(1);
      setTableHoldingView('session');
    }
    // Retain internalBrokerData during fetch to eliminate transient empty / 0-shares jitter
    if (onDateChange) {
      onDateChange(dt);
    }
    // Always trigger direct offline subfile / API fetch so activeBrokerData resolves in 0ms!
    if (dt && reqSym) {
      setInternalLoading(true);
      fetchRealBrokerAnalysis(reqSym, 1, { date: dt, refresh: false })
        .then(res => { if (res && seq === fetchSeqRef.current && activeSymbolRef.current === reqSym) setInternalBrokerData(res); })
        .catch(() => {})
        .finally(() => { if (seq === fetchSeqRef.current && activeSymbolRef.current === reqSym) setInternalLoading(false); });
    }
  };

  const handleRangeApply = (fromVal = localFromDate, toVal = localToDate) => {
    if (!fromVal && !toVal) return;
    const reqSym = symbol;
    const seq = ++fetchSeqRef.current;
    setLocalDate('');
    // Retain internalBrokerData during fetch to eliminate transient empty / 0-shares jitter
    setInternalLoading(true);
    fetchRealBrokerAnalysis(reqSym, 500, { fromDate: fromVal, toDate: toVal, refresh: false })
      .then(res => { if (res && seq === fetchSeqRef.current && activeSymbolRef.current === reqSym) setInternalBrokerData(res); })
      .catch(() => {})
      .finally(() => { if (seq === fetchSeqRef.current && activeSymbolRef.current === reqSym) setInternalLoading(false); });
  };

  const handleRangeReset = () => {
    setLocalFromDate('');
    setLocalToDate('');
    handleDaysSelect(1);
  };

  // Extract available trading dates from activeBrokerData or floorsheetData
  const availableDates = useMemo(() => {
    const set = new Set();
    if (Array.isArray(propAvailableDates)) {
      propAvailableDates.forEach(d => d && set.add(String(d)));
    }
    allStoredDates.forEach(d => d && set.add(String(d)));
    const bd = activeBrokerData;
    if (Array.isArray(bd?.availableDates)) {
      bd.availableDates.forEach(d => d && set.add(String(d)));
    }
    if (Array.isArray(bd?.dailyFlow)) {
      bd.dailyFlow.forEach(df => df?.date && set.add(String(df.date)));
    }
    if (bd?.businessDate) set.add(String(bd.businessDate));
    if (bd?.date) set.add(String(bd.date));
    const fsRows = Array.isArray(floorsheetData)
      ? floorsheetData
      : (Array.isArray(floorsheetData?.rows) ? floorsheetData.rows : []);
    fsRows.forEach(r => r?.businessDate && set.add(String(r.businessDate)));
    if (Array.isArray(floorsheetData?.availableDates)) {
      floorsheetData.availableDates.forEach(d => d && set.add(String(d)));
    }
    return Array.from(set)
      .filter(Boolean)
      .sort()
      .reverse();
  }, [activeBrokerData, floorsheetData, allStoredDates, propAvailableDates]);

  // Active display date / range string
  const activeDateDisplay = useMemo(() => {
    if (effectiveDate) return effectiveDate;
    const bd = activeBrokerData;
    if (bd?.fromDate && bd?.toDate && bd.fromDate !== bd.toDate) {
      return `${bd.fromDate} → ${bd.toDate}`;
    }
    if (bd?.businessDate) return bd.businessDate;
    if (bd?.date) return bd.date;
    if (availableDates.length > 0) return availableDates[0];
    return latestTradingSession(new Date(), !isMarketOpen(new Date()));
  }, [effectiveDate, activeBrokerData, availableDates]);

  // Process broker flows from activeBrokerData or floorsheetData
  const brokerRecords = useMemo(() => {
    const map = new Map();
    const bd = activeBrokerData;

    const fsRows = Array.isArray(floorsheetData)
      ? floorsheetData
      : (Array.isArray(floorsheetData?.rows) ? floorsheetData.rows : []);

    // Priority 1: Full activeBrokerData.brokers from upgraded brokerVault
    if (bd && Array.isArray(bd.brokers) && bd.brokers.length > 0) {
      for (const b of bd.brokers) {
        const id = String(b.brokerId || b.broker || b.brokerNo || b.id || b.memberId || '').trim();
        if (!id || id === '?') continue;
        const buyQty = Number(b.buyQty ?? b.buyVol ?? b.volume ?? b.kitta ?? b.shares ?? 0);
        const rawBuyAmt = Number(b.buyAmt ?? b.buyAmount ?? b.buyTurnover ?? b.amount ?? 0);
        const buyAmt = rawBuyAmt > 0 ? rawBuyAmt : (buyQty * (Number(b.avgBuyRate || b.avgBuyPrice || ltp || 100) || 100));
        const sellQty = Number(b.sellQty ?? b.sellVol ?? b.shares ?? 0);
        const rawSellAmt = Number(b.sellAmt ?? b.sellAmount ?? b.sellTurnover ?? b.amount ?? 0);
        const sellAmt = rawSellAmt > 0 ? rawSellAmt : (sellQty * (Number(b.avgSellRate || b.avgSellPrice || ltp || 100) || 100));
        const avgBuy = Number(b.avgBuyRate || b.avgBuyPrice || (buyQty > 0 && buyAmt > 0 ? +(buyAmt / buyQty).toFixed(2) : (ltp || 0)));
        const avgSell = Number(b.avgSellRate || b.avgSellPrice || (sellQty > 0 && sellAmt > 0 ? +(sellAmt / sellQty).toFixed(2) : (ltp || 0)));
        const matchedQty = Number(b.matchedQty ?? 0);
        const matchedAmt = Number(b.matchedAmt ?? 0);
        const trades = Number(b.trades ?? b.totalTrades ?? 0);

        map.set(id, {
          id,
          name: b.name || b.brokerName || getBrokerName(id),
          buyQty,
          buyAmt,
          sellQty,
          sellAmt,
          avgBuy,
          avgSell,
          avgBuyRate: avgBuy,
          avgSellRate: avgSell,
          matchedQty,
          matchedAmt,
          trades
        });
      }
    } else if (bd && ((bd.topBuyers && bd.topBuyers.length > 0) || (bd.buyers && bd.buyers.length > 0) || (bd.topSellers && bd.topSellers.length > 0) || (bd.topHoldings && bd.topHoldings.length > 0))) {
      // Priority 2: Partial or legacy brokerData with topBuyers / topSellers / topHoldings
      const buyers = bd.topBuyers || bd.buyers || bd.topNetBuyers || [];
      const sellers = bd.topSellers || bd.sellers || bd.topNetSellers || [];
      const holdings = bd.topHoldings || [];

      for (const b of buyers) {
        const id = String(b.brokerId || b.broker || b.brokerNo || b.id || b.memberId || '').trim();
        if (!id || id === '?') continue;
        if (!map.has(id)) {
          map.set(id, { id, name: b.name || b.brokerName || getBrokerName(id), buyQty: 0, buyAmt: 0, sellQty: 0, sellAmt: 0, matchedQty: 0, trades: 0, avgBuy: 0, avgSell: 0 });
        }
        const rec = map.get(id);
        const bQty = Number(b.buyQty ?? b.buyVol ?? b.volume ?? b.kitta ?? b.shares ?? 0);
        const bRawAmt = Number(b.buyAmt ?? b.buyAmount ?? b.buyTurnover ?? b.amount ?? 0);
        const bAmt = bRawAmt > 0 ? bRawAmt : (bQty * (Number(b.avgBuyRate || b.avgBuyPrice || ltp || 100) || 100));
        rec.buyQty += bQty;
        rec.buyAmt += bAmt;
        rec.avgBuy = Number(b.avgBuyRate || b.avgBuyPrice || (rec.buyQty > 0 ? +(rec.buyAmt / rec.buyQty).toFixed(2) : (ltp || 0)));
        rec.avgBuyRate = rec.avgBuy;
        if ((b.sellQty !== undefined || b.sellVol !== undefined) && rec.sellQty === 0) rec.sellQty = Number(b.sellQty ?? b.sellVol ?? 0);
        if ((b.sellAmt !== undefined || b.sellTurnover !== undefined) && rec.sellAmt === 0) {
          const sRaw = Number(b.sellAmt ?? b.sellTurnover ?? 0);
          rec.sellAmt = sRaw > 0 ? sRaw : (rec.sellQty * (Number(b.avgSellRate || b.avgSellPrice || ltp || 100) || 100));
        }
        if (b.matchedQty !== undefined && rec.matchedQty === 0) rec.matchedQty = Number(b.matchedQty || 0);
      }

      for (const s of sellers) {
        const id = String(s.brokerId || s.broker || s.brokerNo || s.id || s.memberId || '').trim();
        if (!id || id === '?') continue;
        if (!map.has(id)) {
          map.set(id, { id, name: s.name || s.brokerName || getBrokerName(id), buyQty: 0, buyAmt: 0, sellQty: 0, sellAmt: 0, matchedQty: 0, trades: 0, avgBuy: 0, avgSell: 0 });
        }
        const rec = map.get(id);
        const sQty = Number(s.sellQty ?? s.sellVol ?? s.volume ?? s.kitta ?? s.shares ?? 0);
        const sRawAmt = Number(s.sellAmt ?? s.sellAmount ?? s.sellTurnover ?? s.amount ?? 0);
        const sAmt = sRawAmt > 0 ? sRawAmt : (sQty * (Number(s.avgSellRate || s.avgSellPrice || ltp || 100) || 100));
        if (rec.sellQty === 0) {
          rec.sellQty += sQty;
          rec.sellAmt += sAmt;
        }
        rec.avgSell = Number(s.avgSellRate || s.avgSellPrice || (rec.sellQty > 0 ? +(rec.sellAmt / rec.sellQty).toFixed(2) : (ltp || 0)));
        rec.avgSellRate = rec.avgSell;
        if ((s.buyQty !== undefined || s.buyVol !== undefined) && rec.buyQty === 0) rec.buyQty = Number(s.buyQty ?? s.buyVol ?? 0);
        if ((s.buyAmt !== undefined || s.buyTurnover !== undefined) && rec.buyAmt === 0) {
          const bRaw = Number(s.buyAmt ?? s.buyTurnover ?? 0);
          rec.buyAmt = bRaw > 0 ? bRaw : (rec.buyQty * (Number(s.avgBuyRate || s.avgBuyPrice || ltp || 100) || 100));
        }
        if (s.matchedQty !== undefined && rec.matchedQty === 0) rec.matchedQty = Number(s.matchedQty || 0);
      }

      for (const h of holdings) {
        const id = String(h.brokerId || h.broker || h.brokerNo || h.id || h.memberId || '').trim();
        if (!id || id === '?') continue;
        if (!map.has(id)) {
          const buyQ = Number(h.buyQty ?? h.buyVol ?? h.volume ?? h.kitta ?? 0);
          const sellQ = Number(h.sellQty ?? h.sellVol ?? 0);
          map.set(id, {
            id,
            name: h.name || h.brokerName || getBrokerName(id),
            buyQty: buyQ,
            buyAmt: Number(h.buyAmt ?? h.buyAmount ?? h.buyTurnover ?? (buyQ * (h.avgBuyRate || ltp || 100)) ?? 0),
            sellQty: sellQ,
            sellAmt: Number(h.sellAmt ?? h.sellAmount ?? h.sellTurnover ?? (sellQ * (h.avgSellRate || ltp || 100)) ?? 0),
            matchedQty: Number(h.matchedQty || 0),
            trades: Number(h.trades || 1)
          });
        }
      }
    } else if (fsRows.length > 0) {
      // Priority 3: Compute directly from floorsheet rows
      for (const t of fsRows) {
        const qty = Number(t.contractQuantity || t.quantity || t.qty || 0);
        const rate = Number(t.contractRate || t.rate || t.price || 0);
        const amt = Number(t.contractAmount || t.amount || (qty * rate) || 0);
        const b = String(t.buyerMemberId || t.buyer || t.buyerBroker || '').replace(/^0+/, '').trim();
        const s = String(t.sellerMemberId || t.seller || t.sellerBroker || '').replace(/^0+/, '').trim();

        if (b) {
          if (!map.has(b)) map.set(b, { id: b, name: t.buyerBrokerName || getBrokerName(b), buyQty: 0, buyAmt: 0, sellQty: 0, sellAmt: 0, matchedQty: 0, trades: 0 });
          const rec = map.get(b);
          rec.buyQty += qty;
          rec.buyAmt += amt;
          rec.trades += 1;
        }

        if (s) {
          if (!map.has(s)) map.set(s, { id: s, name: t.sellerBrokerName || getBrokerName(s), buyQty: 0, buyAmt: 0, sellQty: 0, sellAmt: 0, matchedQty: 0, trades: 0 });
          const rec = map.get(s);
          rec.sellQty += qty;
          rec.sellAmt += amt;
          if (b !== s) rec.trades += 1;
        }

        // Track internal self-matching
        if (b && s && b === s) {
          const rec = map.get(b);
          rec.matchedQty += qty;
        }
      }
    }

    // Incorporate multi-day cumulative ledger accumulators holding this scrip
    const isSingleSession = Boolean(
      (effectiveDate && effectiveDate !== 'all' && effectiveDate !== 'ALL') ||
      (effectiveDays === 1 || Number(effectiveDays) === 1)
    );
    if (!isSingleSession && cumulativeHoldingMap && typeof cumulativeHoldingMap === 'object') {
      for (const [id, c] of Object.entries(cumulativeHoldingMap)) {
        const normId = String(id).replace(/^0+/, '');
        if (!map.has(normId) && !map.has(id) && c && (c.totalHeldQty > 0 || c.netQty > 0)) {
          map.set(normId, {
            id: normId,
            name: c.name || getBrokerName(normId),
            buyQty: 0,
            buyAmt: 0,
            sellQty: 0,
            sellAmt: 0,
            matchedQty: 0,
            matchedAmt: 0,
            trades: 0,
            isHistoricalHolderOnly: true
          });
        }
      }
    }

    const totalBuyVol = Array.from(map.values()).filter(r => !r.isHistoricalHolderOnly).reduce((sum, r) => sum + r.buyQty, 0) || 1;
    const totalSellVol = Array.from(map.values()).filter(r => !r.isHistoricalHolderOnly).reduce((sum, r) => sum + r.sellQty, 0) || 1;

    const list = Array.from(map.values()).map(r => {
      const netQty = r.buyQty - r.sellQty;
      const netAmt = r.buyAmt - r.sellAmt;
      const holdQty = Math.max(0, netQty);
      const avgBuy = r.buyQty > 0 ? +(r.buyAmt / r.buyQty).toFixed(2) : 0;
      const avgSell = r.sellQty > 0 ? +(r.sellAmt / r.sellQty).toFixed(2) : 0;
      const holdAmt = netQty >= 0
        ? (r.buyAmt - r.sellAmt > 0 ? (r.buyAmt - r.sellAmt) : holdQty * (avgBuy || ltp || 100))
        : (r.buyAmt - r.sellAmt);
      const holdPctOfBuy = r.buyQty > 0 ? Math.max(0, Math.min(100, Math.round((netQty / r.buyQty) * 100))) : 0;
      const totalTrade = r.buyQty + r.sellQty;
      const buyPct = totalTrade > 0 ? Math.round((r.buyQty / totalTrade) * 100) : 0;
      const sellPct = totalTrade > 0 ? (100 - buyPct) : 0;

      const idKey = String(r.id || '').replace(/^0+/, '');
      const hasCumData = cumulativeHoldingMap && Object.keys(cumulativeHoldingMap).length > 0;
      const cum = cumulativeHoldingMap[idKey] || cumulativeHoldingMap[String(r.id)] || null;
      const rawCumHold = cum ? (cum.totalHeldQty || (cum.netQty > 0 ? cum.netQty : 0)) : 0;
      const rawCumNet = cum && cum.netQty !== undefined ? Number(cum.netQty) : (hasCumData ? 0 : undefined);
      // Invariant: TOTAL HELD TILL TODAY always reflects authentic cumulative multi-session holding from archive
      const effectiveCumHold = hasCumData
        ? rawCumHold
        : (cum ? (cum.totalHeldQty || Math.max(0, cum.netQty || 0)) : (isSingleSession ? undefined : holdQty));
      const cumAmt = cum
        ? (cum.totalHeldAmt || ((effectiveCumHold || 0) * (cum.avgBuyRate || avgBuy || ltp || 100)))
        : (effectiveCumHold !== undefined ? ((effectiveCumHold || 0) * (avgBuy || ltp || 100)) : holdAmt);
      const cumBuyPx = (cum && cum.avgBuyRate > 0) ? cum.avgBuyRate : (avgBuy || 0);
      const cumSellPx = (cum && cum.avgSellRate > 0) ? cum.avgSellRate : (avgSell || 0);
      const cumRet = (cum && cum.retentionPct !== undefined)
        ? cum.retentionPct
        : (r.buyQty > 0 ? Math.round((Math.max(0, netQty) / r.buyQty) * 100) : 0);

      return {
        ...r,
        netQty,
        netAmt,
        holdQty,
        signedHoldQty: netQty,
        holdAmt,
        holdPctOfBuy,
        buyPct,
        sellPct,
        avgBuy,
        avgSell,
        totalTrade,
        buyMktShare: +((r.buyQty / totalBuyVol) * 100).toFixed(2),
        sellMktShare: +((r.sellQty / totalSellVol) * 100).toFixed(2),
        cumHoldQty: effectiveCumHold,
        cumNetQty: rawCumNet,
        cumHoldAmt: cumAmt,
        cumAvgBuy: cumBuyPx,
        cumAvgSell: cumSellPx,
        cumRetentionPct: cumRet,
      };
    });

    // Sort by holdQty descending, then totalTrade descending
    return list.sort((a, b) => b.signedHoldQty - a.signedHoldQty || b.totalTrade - a.totalTrade);
  }, [floorsheetData, activeBrokerData, ltp, cumulativeHoldingMap, effectiveDate, effectiveDays, allStoredDates]);

  // Top Chart Data (TOP HOLDINGS | TOP BUYERS | TOP SELLERS) dynamically driven by rankingMetric (BUG-BF6)
  const chartItems = useMemo(() => {
    const isAllTimeChart = Boolean(
      !effectiveDate &&
      (effectiveDays === 'all' || effectiveDays === 'ALL' || Number(effectiveDays) >= 300)
    );
    const activeRows = brokerRecords.filter(b => isAllTimeChart || !b.isHistoricalHolderOnly);

    if (chartTab === 'holdings') {
      if (rankingMetric === 'netFlow') {
        const enriched = activeRows.map(b => ({
          ...b,
          effectiveHoldAmt: isAllTimeChart
            ? ((b.cumHoldAmt !== undefined && b.cumHoldAmt > 0) ? b.cumHoldAmt : Math.max(0, b.netAmt || 0))
            : Math.max(0, b.netAmt || 0)
        })).filter(b => b.effectiveHoldAmt > 0);
        const list = enriched.length > 0 ? enriched : activeRows;
        return [...list]
          .sort((a, b) => b.effectiveHoldAmt - a.effectiveHoldAmt)
          .slice(0, 10)
          .map(b => ({
            id: b.id,
            name: b.name,
            value: b.effectiveHoldAmt,
            displayVal: formatShareHubCurrency(b.effectiveHoldAmt),
            color: '#0284c7'
          }));
      }
      if (rankingMetric === 'grossAmt') {
        return [...activeRows]
          .sort((a, b) => (b.buyAmt + b.sellAmt) - (a.buyAmt + a.sellAmt))
          .slice(0, 10)
          .map(b => ({
            id: b.id,
            name: b.name,
            value: b.buyAmt + b.sellAmt,
            displayVal: formatShareHubCurrency(b.buyAmt + b.sellAmt),
            color: '#0284c7'
          }));
      }
      if (rankingMetric === 'grossQty') {
        return [...activeRows]
          .sort((a, b) => (b.buyQty + b.sellQty) - (a.buyQty + a.sellQty))
          .slice(0, 10)
          .map(b => ({
            id: b.id,
            name: b.name,
            value: b.buyQty + b.sellQty,
            displayVal: formatCompactQty(b.buyQty + b.sellQty),
            color: '#0284c7'
          }));
      }
      // Default: netQty (Window net kitta for 1D/5D/1M/3M/6M/1Y; cumulative pool for All-Time)
      const enriched = activeRows.map(b => ({
        ...b,
        effectiveHoldQty: isAllTimeChart
          ? ((b.cumHoldQty !== undefined && b.cumHoldQty > 0) ? b.cumHoldQty : (b.signedHoldQty > 0 ? b.signedHoldQty : (b.totalHeldQty || 0)))
          : Math.max(0, b.signedHoldQty || 0)
      })).filter(b => b.effectiveHoldQty > 0);
      const list = enriched.length > 0 ? enriched : activeRows;
      return [...list]
        .sort((a, b) => b.effectiveHoldQty - a.effectiveHoldQty)
        .slice(0, 10)
        .map(b => ({
          id: b.id,
          name: b.name,
          value: b.effectiveHoldQty,
          displayVal: `${formatCompactQty(b.effectiveHoldQty)} kitta`,
          color: '#10b981'
        }));
    }

    if (chartTab === 'buyers') {
      if (rankingMetric === 'netFlow') {
        const netBuyers = activeRows.filter(b => (b.netAmt || 0) > 0);
        return [...netBuyers]
          .sort((a, b) => b.netAmt - a.netAmt)
          .slice(0, 10)
          .map(b => ({
            id: b.id,
            name: b.name,
            value: b.netAmt,
            displayVal: `+${formatShareHubCurrency(b.netAmt)}`,
            color: '#10b981'
          }));
      }
      if (rankingMetric === 'netQty') {
        const netBuyers = activeRows.filter(b => (b.signedHoldQty || 0) > 0);
        return [...netBuyers]
          .sort((a, b) => b.signedHoldQty - a.signedHoldQty)
          .slice(0, 10)
          .map(b => ({
            id: b.id,
            name: b.name,
            value: b.signedHoldQty,
            displayVal: `+${formatCompactQty(b.signedHoldQty)}`,
            color: '#10b981'
          }));
      }
      if (rankingMetric === 'grossAmt') {
        return [...activeRows]
          .filter(b => b.buyAmt > 0)
          .sort((a, b) => b.buyAmt - a.buyAmt)
          .slice(0, 10)
          .map(b => ({
            id: b.id,
            name: b.name,
            value: b.buyAmt,
            displayVal: formatShareHubCurrency(b.buyAmt),
            color: '#10b981'
          }));
      }
      return [...activeRows]
        .filter(b => b.buyQty > 0)
        .sort((a, b) => b.buyQty - a.buyQty)
        .slice(0, 10)
        .map(b => ({
          id: b.id,
          name: b.name,
          value: b.buyQty,
          displayVal: formatCompactQty(b.buyQty),
          color: '#10b981'
        }));
    }

    // Sellers (respect Net Outflow / Net Shares vs Gross Turnover / Gross Shares)
    if (chartTab === 'sellers') {
      if (rankingMetric === 'netFlow') {
        const netSellers = activeRows.filter(b => (b.netAmt || 0) < 0);
        return [...netSellers]
          .sort((a, b) => a.netAmt - b.netAmt)
          .slice(0, 10)
          .map(b => ({
            id: b.id,
            name: b.name,
            value: Math.abs(b.netAmt),
            displayVal: `-${formatShareHubCurrency(Math.abs(b.netAmt))}`,
            color: '#f43f5e'
          }));
      }
      if (rankingMetric === 'netQty') {
        const netSellers = activeRows.filter(b => (b.signedHoldQty || 0) < 0);
        return [...netSellers]
          .sort((a, b) => a.signedHoldQty - b.signedHoldQty)
          .slice(0, 10)
          .map(b => ({
            id: b.id,
            name: b.name,
            value: Math.abs(b.signedHoldQty),
            displayVal: `-${formatCompactQty(Math.abs(b.signedHoldQty))}`,
            color: '#f43f5e'
          }));
      }
      if (rankingMetric === 'grossAmt') {
        return [...activeRows]
          .filter(b => b.sellAmt > 0)
          .sort((a, b) => b.sellAmt - a.sellAmt)
          .slice(0, 10)
          .map(b => ({
            id: b.id,
            name: b.name,
            value: b.sellAmt,
            displayVal: formatShareHubCurrency(b.sellAmt),
            color: '#f43f5e'
          }));
      }
      return [...activeRows]
        .filter(b => b.sellQty > 0)
        .sort((a, b) => b.sellQty - a.sellQty)
        .slice(0, 10)
        .map(b => ({
          id: b.id,
          name: b.name,
          value: b.sellQty,
          displayVal: formatCompactQty(b.sellQty),
          color: '#f43f5e'
        }));
    }
    return [];
  }, [brokerRecords, chartTab, rankingMetric, effectiveDate, effectiveDays]);

  const maxChartVal = useMemo(() => {
    const m = chartItems.reduce((max, item) => Math.max(max, Math.abs(item.value)), 0);
    return m > 0 ? m : 100;
  }, [chartItems]);

  // Filtered brokers for cards/table
  const filteredBrokers = useMemo(() => {
    let list = [...brokerRecords];
    const isAmountMetric = rankingMetric === 'netFlow' || rankingMetric === 'grossAmt';

    if (brokerRoleFilter === 'buyers') {
      list = list.filter(b => b.buyQty > 0);
      if (isAmountMetric) {
        list.sort((a, b) => b.buyAmt - a.buyAmt);
      } else {
        list.sort((a, b) => b.buyQty - a.buyQty);
      }
    } else if (brokerRoleFilter === 'sellers') {
      list = list.filter(b => b.sellQty > 0);
      if (isAmountMetric) {
        list.sort((a, b) => b.sellAmt - a.sellAmt);
      } else {
        list.sort((a, b) => b.sellQty - a.sellQty);
      }
    } else if (brokerRoleFilter === 'holdings') {
      list = list.filter(b => (b.signedHoldQty || b.netQty || 0) > 0);
      if (rankingMetric === 'netFlow') {
        list.sort((a, b) => b.netAmt - a.netAmt);
      } else if (rankingMetric === 'netQty') {
        list.sort((a, b) => b.signedHoldQty - a.signedHoldQty);
      } else if (rankingMetric === 'grossAmt') {
        list.sort((a, b) => (b.buyAmt + b.sellAmt) - (a.buyAmt + a.sellAmt));
      } else {
        list.sort((a, b) => (b.buyQty + b.sellQty) - (a.buyQty + a.sellQty));
      }
    } else {
      // In 'all' mode, follow the active chartTab ordering and rankingMetric
      if (chartTab === 'buyers') {
        if (isAmountMetric) {
          list.sort((a, b) => b.buyAmt - a.buyAmt || b.totalTrade - a.totalTrade);
        } else {
          list.sort((a, b) => b.buyQty - a.buyQty || b.totalTrade - a.totalTrade);
        }
      } else if (chartTab === 'sellers') {
        if (isAmountMetric) {
          list.sort((a, b) => b.sellAmt - a.sellAmt || b.totalTrade - a.totalTrade);
        } else {
          list.sort((a, b) => b.sellQty - a.sellQty || b.totalTrade - a.totalTrade);
        }
      } else {
        if (rankingMetric === 'netFlow') {
          list.sort((a, b) => b.netAmt - a.netAmt || b.totalTrade - a.totalTrade);
        } else if (rankingMetric === 'netQty') {
          list.sort((a, b) => b.signedHoldQty - a.signedHoldQty || b.totalTrade - a.totalTrade);
        } else if (rankingMetric === 'grossAmt') {
          list.sort((a, b) => (b.buyAmt + b.sellAmt) - (a.buyAmt + a.sellAmt));
        } else {
          list.sort((a, b) => (b.buyQty + b.sellQty) - (a.buyQty + a.sellQty));
        }
      }
    }

    if (filterQuery) {
      const q = filterQuery.toLowerCase().trim();
      list = list.filter(b => b.id.toLowerCase().includes(q) || b.name.toLowerCase().includes(q));
    }

    // In Session Flow view, only show brokers who actively traded in this session
    if (viewMode === 'compact' && tableHoldingView === 'session') {
      list = list.filter(b => !b.isHistoricalHolderOnly);
    }

    return list;
  }, [brokerRecords, brokerRoleFilter, chartTab, filterQuery, rankingMetric, viewMode, tableHoldingView]);

  // Summary Totals (Share Hub strip: Total Amount | Total Quantity | Total Broker Holding | Transactions)
  const totalVolume = Number(activeBrokerData?.totalVolume) || brokerRecords.reduce((s, b) => s + b.buyQty, 0);
  const totalAmount = Number(activeBrokerData?.totalAmount) || brokerRecords.reduce((s, b) => s + b.buyAmt, 0) || (totalVolume * (Number(activeBrokerData?.vwap || ltp || 100)));
  const totalTransactions = Number(activeBrokerData?.totalTrades) || (Array.isArray(floorsheetData?.rows) ? floorsheetData.totalElements || floorsheetData.rows.length : (Array.isArray(floorsheetData) ? floorsheetData.length : brokerRecords.reduce((s, b) => s + (b.trades || 0), 0)));
  const totalHold = brokerRecords.reduce((s, b) => s + b.holdQty, 0);

  // Aggregated totals across all brokers (Session & Till Today Cumulative Baseline)
  const brokerHoldingTotals = useMemo(() => {
    let sessionBuy = 0;
    let sessionSell = 0;
    let sessionMatched = 0;
    let sessionHold = 0;
    let cumHold = 0;
    let cumHoldAmt = 0;
    let cumTotalBuyAmt = 0;
    let cumTotalBuyVol = 0;
    let cumTotalSellAmt = 0;
    let cumTotalSellVol = 0;
    let totalBuyAmt = 0;
    let totalSellAmt = 0;

    for (const b of brokerRecords) {
      if (!b.isHistoricalHolderOnly) {
        sessionBuy += (b.buyQty || 0);
        sessionSell += (b.sellQty || 0);
        sessionMatched += (b.matchedQty || 0);
        if (b.signedHoldQty > 0) {
          sessionHold += b.signedHoldQty;
        }
        totalBuyAmt += (b.buyAmt || 0);
        totalSellAmt += (b.sellAmt || 0);
      }
    }

    // Authoritative cumulative sum across all accumulators holding stock till today
    if (cumulativeHoldingMap && Object.keys(cumulativeHoldingMap).length > 0) {
      for (const c of Object.values(cumulativeHoldingMap)) {
        if (c && (c.totalHeldQty > 0 || c.netQty > 0)) {
          const qty = c.totalHeldQty || Math.max(0, c.netQty || 0);
          cumHold += qty;
          cumHoldAmt += (c.totalHeldAmt || (qty * (c.avgBuyRate || ltp || 100)));
          cumTotalBuyVol += (c.totalBuyQty || qty);
          cumTotalBuyAmt += (c.totalBuyQty || qty) * (c.avgBuyRate || ltp || 100);
          cumTotalSellVol += (c.totalSellQty || 0);
          cumTotalSellAmt += (c.totalSellQty || 0) * (c.avgSellRate || c.avgBuyRate || ltp || 100);
        }
      }
    } else {
      for (const b of brokerRecords) {
        const cH = b.cumHoldQty !== undefined && b.cumHoldQty > 0 ? b.cumHoldQty : (b.isHistoricalHolderOnly ? 0 : Math.max(0, b.signedHoldQty || 0));
        if (cH > 0) {
          cumHold += cH;
          cumHoldAmt += (b.cumHoldAmt || (cH * (b.cumAvgBuy || b.avgBuy || ltp || 100)));
          cumTotalBuyVol += (b.buyQty || cH);
          cumTotalBuyAmt += (b.buyAmt || (cH * (b.avgBuy || ltp || 100)));
          cumTotalSellVol += (b.sellQty || 0);
          cumTotalSellAmt += (b.sellAmt || 0);
        }
      }
    }

    if (cumHold <= 0 && totalCumulativeHoldingKitta > 0) {
      cumHold = totalCumulativeHoldingKitta;
    }

    const sideVwaps = computeBrokerSideVwaps(brokerRecords);
    const weightedAvgBuy = sideVwaps.netAccumulatorsVwap || (sessionBuy > 0 ? +(totalBuyAmt / sessionBuy).toFixed(2) : 0);
    const weightedAvgSell = sideVwaps.netDistributorsVwap || (sessionSell > 0 ? +(totalSellAmt / sessionSell).toFixed(2) : 0);
    const marketVwap = sideVwaps.marketVwap || (sessionBuy > 0 ? +(totalBuyAmt / sessionBuy).toFixed(2) : 0);
    const overallRetention = sessionBuy > 0 ? Math.round((sessionHold / sessionBuy) * 100) : 0;

    const cumulativeWeightedAvgBuy = cumTotalBuyVol > 0 ? +(cumTotalBuyAmt / cumTotalBuyVol).toFixed(2) : 0;
    const cumulativeWeightedAvgSell = cumTotalSellVol > 0 ? +(cumTotalSellAmt / cumTotalSellVol).toFixed(2) : 0;
    const cumulativeRetention = cumTotalBuyVol > 0 ? Math.round((cumHold / cumTotalBuyVol) * 100) : 0;

    // Total locked by accumulators is the authentic cumulative pool (distinct from today's session activity)
    const effectiveTotalCumHold = (totalCumulativeHoldingKitta > 0 ? totalCumulativeHoldingKitta : (cumHold > 0 ? cumHold : sessionHold || 0));

    return {
      sessionBuy,
      sessionSell,
      sessionMatched,
      sessionHold,
      cumHold: effectiveTotalCumHold,
      cumHoldAmt,
      marketVwap,
      weightedAvgBuy,
      weightedAvgSell,
      overallRetention,
      cumulativeWeightedAvgBuy,
      cumulativeWeightedAvgSell,
      cumulativeRetention
    };
  }, [brokerRecords, cumulativeHoldingMap, totalCumulativeHoldingKitta, ltp]);

  // Daily flow records for Date-Wise Broker Buying/Selling table (Full History)
  const dailyFlowList = useMemo(() => {
    const map = new Map();
    if (Array.isArray(multiDayDailyFlow)) {
      multiDayDailyFlow.forEach(df => {
        if (df?.date && (df.buyVol > 0 || df.turnover > 0 || df.totalVolume > 0 || df.totalTrades > 0)) {
          map.set(df.date, df);
        }
      });
    }
    if (Array.isArray(activeBrokerData?.dailyFlow)) {
      activeBrokerData.dailyFlow.forEach(df => {
        if (df?.date && (df.buyVol > 0 || df.turnover > 0 || df.totalVolume > 0 || df.totalTrades > 0)) {
          map.set(df.date, df);
        }
      });
    }
    return Array.from(map.values()).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  }, [activeBrokerData, multiDayDailyFlow]);

  // Full Month Date-Wise Sorted List
  const sortedDailyFlowList = useMemo(() => {
    const list = [...dailyFlowList];
    list.sort((a, b) => {
      if (dateSortField === 'date') {
        const valA = String(a.date || '');
        const valB = String(b.date || '');
        return dateSortOrder === 'asc' ? valA.localeCompare(valB) : valB.localeCompare(valA);
      }
      let valA = 0;
      let valB = 0;
      if (dateSortField === 'volume') {
        valA = Number(a.totalVolume || a.buyVol || 0);
        valB = Number(b.totalVolume || b.buyVol || 0);
      } else if (dateSortField === 'turnover') {
        valA = Number(a.turnover || a.amount || 0);
        valB = Number(b.turnover || b.amount || 0);
      } else if (dateSortField === 'vwap') {
        valA = Number(a.vwap || 0);
        valB = Number(b.vwap || 0);
      } else if (dateSortField === 'trades') {
        valA = Number(a.totalTrades || 0);
        valB = Number(b.totalTrades || 0);
      }
      return dateSortOrder === 'asc' ? valA - valB : valB - valA;
    });
    return list;
  }, [dailyFlowList, dateSortField, dateSortOrder]);

  // Cumulative Table Sorted List (Total Holding Till Today across all accumulators)
  const sortedCumulativeBrokers = useMemo(() => {
    const isSingleSession = Boolean(
      (effectiveDate && effectiveDate !== 'all' && effectiveDate !== 'ALL') ||
      (effectiveDays === 1 || Number(effectiveDays) === 1)
    );

    if (isSingleSession || tableHoldingView === 'session') {
      let histList = filteredBrokers
        .filter(b => (b.signedHoldQty || b.netQty || 0) > 0)
        .map(b => {
          const sessNet = Number(b.signedHoldQty || b.netQty || 0);
          const bAvg = Number(b.avgBuy || b.avgBuyRate || (b.buyAmt && b.buyQty ? b.buyAmt / b.buyQty : 0) || ltp || 100);
          return {
            ...b,
            cumHoldQty: sessNet,
            holdQty: sessNet,
            signedHoldQty: sessNet,
            cumAvgBuy: bAvg,
            avgBuy: bAvg,
            cumHoldAmt: b.holdAmt || b.netAmt || (sessNet * bAvg)
          };
        });
      if (filterQuery) {
        const q = filterQuery.toLowerCase().trim();
        histList = histList.filter(b => b.id.toLowerCase().includes(q) || b.name.toLowerCase().includes(q));
      }
      return histList.sort((a, b) => b.cumHoldQty - a.cumHoldQty);
    }

    const map = new Map();
    // Seed with cumulativeHoldingMap (authoritative multi-day holdings)
    if (cumulativeHoldingMap && Object.keys(cumulativeHoldingMap).length > 0) {
      for (const [id, c] of Object.entries(cumulativeHoldingMap)) {
        if (c && (c.totalHeldQty > 0 || c.netQty > 0)) {
          const normId = String(id).replace(/^0+/, '');
          map.set(normId, {
            id: normId,
            name: c.name || getBrokerName(normId),
            buyQty: c.totalBuyQty || c.totalHeldQty || 0,
            sellQty: c.totalSellQty || 0,
            matchedQty: 0,
            signedHoldQty: c.netQty || c.totalHeldQty || 0,
            holdQty: c.totalHeldQty || 0,
            cumHoldQty: c.totalHeldQty || 0,
            cumHoldAmt: c.totalHeldAmt || (c.totalHeldQty * (c.avgBuyRate || ltp || 100)),
            cumAvgBuy: c.avgBuyRate || 0,
            cumAvgSell: c.avgSellRate || 0,
            cumRetentionPct: c.retentionPct || 0,
            avgBuy: c.avgBuyRate || 0,
            avgSell: c.avgSellRate || 0,
            holdAmt: c.totalHeldAmt || 0
          });
        }
      }
    }
    // Overlay brokers from current session to ensure today's holdings are incorporated and never under-reported
    for (const b of filteredBrokers) {
      const normId = String(b.id || '').replace(/^0+/, '');
      const sessNet = Number(b.signedHoldQty || b.netQty || 0);
      if (sessNet > 0) {
        const existing = map.get(normId);
        if (existing) {
          if (existing.cumHoldQty < sessNet) {
            existing.cumHoldQty = sessNet;
            existing.holdQty = sessNet;
            existing.signedHoldQty = sessNet;
          }
          if ((!existing.cumAvgBuy || existing.cumAvgBuy <= 0) && (b.avgBuy || b.avgBuyRate)) {
            existing.cumAvgBuy = Number(b.avgBuy || b.avgBuyRate || 0);
            existing.avgBuy = existing.cumAvgBuy;
          }
        } else {
          const bAvg = Number(b.avgBuy || b.avgBuyRate || (b.buyAmt && b.buyQty ? b.buyAmt / b.buyQty : 0) || ltp || 100);
          map.set(normId, {
            ...b,
            id: normId,
            cumHoldQty: sessNet,
            holdQty: sessNet,
            signedHoldQty: sessNet,
            cumAvgBuy: bAvg,
            avgBuy: bAvg,
            cumHoldAmt: b.cumHoldAmt || (sessNet * bAvg),
          });
        }
      }
    }

    let list = Array.from(map.values());
    if (filterQuery) {
      const q = filterQuery.toLowerCase().trim();
      list = list.filter(b => b.id.toLowerCase().includes(q) || b.name.toLowerCase().includes(q));
    }

    list.sort((a, b) => {
      let valA = 0;
      let valB = 0;
      if (tableSortField === 'id') {
        valA = Number(a.id) || 0;
        valB = Number(b.id) || 0;
      } else if (tableSortField === 'cumHoldAmt') {
        valA = Number(a.cumHoldAmt || a.holdAmt || 0);
        valB = Number(b.cumHoldAmt || b.holdAmt || 0);
      } else if (tableSortField === 'cumAvgBuy') {
        valA = Number(a.cumAvgBuy || a.avgBuy || 0);
        valB = Number(b.cumAvgBuy || b.avgBuy || 0);
      } else if (tableSortField === 'cumAvgSell') {
        valA = Number(a.cumAvgSell || a.avgSell || 0);
        valB = Number(b.cumAvgSell || b.avgSell || 0);
      } else if (tableSortField === 'cumRetentionPct') {
        valA = Number(a.cumRetentionPct || a.holdPctOfBuy || 0);
        valB = Number(b.cumRetentionPct || b.holdPctOfBuy || 0);
      } else {
        valA = Number(a.cumHoldQty || a.holdQty || 0);
        valB = Number(b.cumHoldQty || b.holdQty || 0);
      }
      return tableSortOrder === 'asc' ? valA - valB : valB - valA;
    });

    return list;
  }, [filteredBrokers, cumulativeHoldingMap, filterQuery, tableSortField, tableSortOrder, ltp, effectiveDate, effectiveDays, tableHoldingView, allStoredDates]);

  // Top 5 Accumulators displayed in the summary banner
  const topAccumulatorCards = useMemo(() => {
    const isSessionCardView = Boolean(
      (effectiveDate && effectiveDate !== 'all' && effectiveDate !== 'ALL') ||
      tableHoldingView === 'session' ||
      effectiveDays === 1 ||
      Number(effectiveDays) === 1
    );

    if (isSessionCardView) {
      let sessionList = filteredBrokers
        .filter(b => (b.signedHoldQty || b.netQty || 0) > 0)
        .map(b => {
          const sessNet = Number(b.signedHoldQty || b.netQty || 0);
          const bAvg = Number(b.avgBuy || b.avgBuyRate || (b.buyAmt && b.buyQty ? b.buyAmt / b.buyQty : 0) || ltp || 100);
          return {
            ...b,
            cumHoldQty: sessNet,
            holdQty: sessNet,
            signedHoldQty: sessNet,
            cumAvgBuy: bAvg,
            avgBuy: bAvg,
            cumHoldAmt: b.holdAmt || b.netAmt || (sessNet * bAvg)
          };
        });
      if (filterQuery) {
        const q = filterQuery.toLowerCase().trim();
        sessionList = sessionList.filter(b => b.id.toLowerCase().includes(q) || b.name.toLowerCase().includes(q));
      }
      return sessionList.sort((a, b) => b.cumHoldQty - a.cumHoldQty);
    }

    return sortedCumulativeBrokers;
  }, [filteredBrokers, sortedCumulativeBrokers, effectiveDate, tableHoldingView, effectiveDays, filterQuery, ltp]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, paddingTop: 10 }}>
      {/* ── Sub-Navigation Bar (Share Hub Reference) ── */}
      <div style={{
        background: '#111827',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        borderRadius: 14,
        padding: '6px',
        display: 'flex',
        gap: 6,
        flexWrap: 'wrap'
      }}>
        <button
          type="button"
          onClick={() => {
            triggerHaptic(25);
            setActiveSubTab('brokers');
          }}
          style={{
            flex: 1,
            padding: '9px 12px',
            borderRadius: 10,
            border: 'none',
            fontSize: 12.5,
            fontWeight: 800,
            cursor: 'pointer',
            background: activeSubTab === 'brokers' ? '#0284c7' : 'transparent',
            color: activeSubTab === 'brokers' ? '#ffffff' : '#94a3b8',
            transition: 'all 0.15s ease'
          }}
        >
          Brokers Analysis
        </button>
        <button
          type="button"
          onClick={() => {
            triggerHaptic(25);
            setActiveSubTab('acc_dist');
          }}
          style={{
            flex: 1,
            padding: '9px 12px',
            borderRadius: 10,
            border: 'none',
            fontSize: 12.5,
            fontWeight: 800,
            cursor: 'pointer',
            background: activeSubTab === 'acc_dist' ? '#0284c7' : 'transparent',
            color: activeSubTab === 'acc_dist' ? '#ffffff' : '#94a3b8',
            transition: 'all 0.15s ease'
          }}
        >
          Acc. & Dist.
        </button>
        <button
          type="button"
          onClick={() => {
            triggerHaptic(25);
            setActiveSubTab('zero_sum');
          }}
          style={{
            flex: 1,
            padding: '9px 12px',
            borderRadius: 10,
            fontSize: 12.5,
            fontWeight: 800,
            cursor: 'pointer',
            background: activeSubTab === 'zero_sum' ? 'rgba(16, 185, 129, 0.25)' : 'transparent',
            color: activeSubTab === 'zero_sum' ? '#10b981' : '#94a3b8',
            border: activeSubTab === 'zero_sum' ? '1px solid rgba(16, 185, 129, 0.4)' : '1px solid transparent',
            transition: 'all 0.15s ease'
          }}
        >
          Zero Sum Floorsheet
        </button>
      </div>

      {/* ── Sub-Millisecond Progress Bar Shimmer Line for Broker Flow ── */}
      <LoadingShimmerBar active={Boolean(isTabLoading)} />

      {/* Prominent loading status message */}
      {isTabLoading && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          background: 'rgba(2, 132, 199, 0.12)',
          border: '1px solid rgba(56, 189, 248, 0.3)',
          borderRadius: 12,
          padding: '10px 14px',
          marginBottom: 12,
          color: '#38bdf8',
          fontSize: 13,
          fontWeight: 700
        }}>
          <RefreshCw className="animate-spin" style={{ width: 16, height: 16, flexShrink: 0 }} />
          <span>
            Loading broker analysis for {effectiveDate || (String(effectiveDays).toLowerCase() === 'all' ? 'All-Time Multi-Year window' : (Number(effectiveDays) > 1 ? `${effectiveDays}-Day window` : 'latest session'))}...
          </span>
        </div>
      )}

      {/* ── Date-Wise & Multi-Day Timeframe Filter Bar (Share Hub Parity) ── */}
      <div style={{
        background: '#111827',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        borderRadius: 14,
        padding: '10px 14px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 10
      }}>
        {/* Multi-Day Session Pills */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {[
            { days: 1, label: '1D' },
            { days: 5, label: '5D' },
            { days: 15, label: '15D' },
            { days: 30, label: '1M' },
            { days: 60, label: '2M' },
            { days: 90, label: '3M' },
            { days: 180, label: '6M' },
            { days: 260, label: '1Y' },
            { days: 'all', label: '🏆 All-Time (Till Today)' }
          ].map(item => {
            const isAll = item.days === 'all' || item.days === 'ALL';
            const isActive = !effectiveDate && !localFromDate && !localToDate && (
              isAll
                ? (effectiveDays === 'all' || effectiveDays === 'ALL' || Number(effectiveDays) >= 300)
                : (Number(effectiveDays) === item.days)
            );
            return (
              <button
                key={item.days}
                type="button"
                onClick={() => {
                  triggerHaptic(25);
                  handleDaysSelect(item.days);
                }}
                style={{
                  padding: '6px 11px',
                  borderRadius: 8,
                  border: isActive ? (isAll ? '1.5px solid #10b981' : '1px solid #38bdf8') : '1px solid rgba(255,255,255,0.08)',
                  background: isActive ? (isAll ? 'rgba(16, 185, 129, 0.28)' : 'rgba(2, 132, 199, 0.25)') : (isAll ? 'rgba(16, 185, 129, 0.08)' : 'rgba(255,255,255,0.03)'),
                  color: isActive ? (isAll ? '#34d399' : '#38bdf8') : (isAll ? '#6ee7b7' : '#94a3b8'),
                  fontSize: 11.5,
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Sessions Analyzed & Volume Badge */}
        <div style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          padding: '5px 11px',
          borderRadius: 8,
          background: 'rgba(56, 189, 248, 0.1)',
          border: '1px solid rgba(56, 189, 248, 0.25)',
          color: '#38bdf8',
          fontSize: 11.5,
          fontWeight: 700
        }}>
          <span>{(() => { const dCount = activeBrokerData?.tradingDays || effectiveDays || 1; const dUnit = Number(dCount) === 1 ? 'Trading Day' : 'Trading Days'; return effectiveDate ? `Trading Session: ${effectiveDate}` : `Sessions Analyzed: ${dCount} ${dUnit} (${activeBrokerData?.fromDate || 'Latest'} → ${activeBrokerData?.toDate || 'Latest'})`; })()} • Total Volume: {(totalVolume || activeBrokerData?.totalVolume || 0).toLocaleString()} Shares</span>
        </div>

        {/* Date-Wise Picker & Custom Date Range */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {(() => {
            const actualSessionDate = String(activeBrokerData?.businessDate || activeBrokerData?.toDate || activeBrokerData?.date || availableDates[0] || '1D').slice(0, 10);
            const hasNewerMarketDate = Boolean(availableDates[0] && actualSessionDate && availableDates[0] > actualSessionDate);
            const singleDayLabel = hasNewerMarketDate ? `Latest Disclosed (${actualSessionDate})` : `Latest Session (${actualSessionDate})`;
            return (
              <SessionDateDropdown
                selectedSessionDate={effectiveDate || ''}
                onSelectDate={dt => handleDateSelect(dt)}
                availableDates={availableDates}
                latestLabel={effectiveDays > 1 ? `Multi-Day Window (${effectiveDays}D Cumulative)` : singleDayLabel}
              />
            );
          })()}

          {/* Custom Date Range Selector (From → To) */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            background: 'rgba(255,255,255,0.04)',
            border: '1px solid rgba(255,255,255,0.1)',
            borderRadius: 8,
            padding: '4px 8px',
            flexWrap: 'wrap'
          }}>
            <SessionDateDropdown
              selectedSessionDate={localFromDate}
              onSelectDate={dt => setLocalFromDate(dt)}
              availableDates={availableDates}
              label="From:"
              latestLabel="From Date"
              compact={true}
            />
            <SessionDateDropdown
              selectedSessionDate={localToDate}
              onSelectDate={dt => setLocalToDate(dt)}
              availableDates={availableDates}
              label="To:"
              latestLabel="To Date"
              compact={true}
            />
            <button
              type="button"
              onClick={() => handleRangeApply(localFromDate, localToDate)}
              style={{
                padding: '4px 9px',
                borderRadius: 6,
                background: 'rgba(56, 189, 248, 0.2)',
                border: '1px solid rgba(56, 189, 248, 0.4)',
                color: '#38bdf8',
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer'
              }}
            >
              Apply Range
            </button>
            {(localFromDate || localToDate) && (
              <button
                type="button"
                onClick={() => {
                  setLocalFromDate('');
                  setLocalToDate('');
                  handleRangeApply('', '');
                }}
                style={{
                  padding: '4px 6px',
                  borderRadius: 6,
                  background: 'rgba(244, 63, 94, 0.15)',
                  border: '1px solid rgba(244, 63, 94, 0.3)',
                  color: '#fb7185',
                  fontSize: 11,
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
                title="Clear custom date range"
              >
                ✕
              </button>
            )}
          </div>

          {effectiveDate && (
            <button
              type="button"
              onClick={() => handleDateSelect('')}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 4,
                padding: '6px 10px',
                borderRadius: 8,
                border: '1px solid rgba(244, 63, 94, 0.3)',
                background: 'rgba(244, 63, 94, 0.12)',
                color: '#fb7185',
                fontSize: 11.5,
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              <RotateCcw style={{ width: 12, height: 12 }} />
              Reset
            </button>
          )}

          {/* Broker-Wise & Date-Wise Export Buttons */}
          <button
            type="button"
            onClick={() => exportBrokerAnalysisReport({
              symbol,
              brokerData: activeBrokerData,
              selectedDays: effectiveDays,
              selectedDate: effectiveDate,
              filterQuery,
              dataset: viewMode === 'datewise' ? 'date_wise_brokers' : 'brokers',
              format: 'csv'
            })}
            title="Download Broker Buying/Selling/Holdings Summary as CSV"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '6px 10px',
              borderRadius: 8,
              border: '1px solid rgba(16, 185, 129, 0.35)',
              background: 'rgba(16, 185, 129, 0.12)',
              color: '#34d399',
              fontSize: 11.5,
              fontWeight: 800,
              cursor: 'pointer'
            }}
          >
            <Download style={{ width: 12, height: 12 }} />
            <span>CSV (Brokers)</span>
          </button>

          <button
            type="button"
            onClick={() => exportBrokerAnalysisReport({
              symbol,
              brokerData: activeBrokerData,
              selectedDays: effectiveDays,
              selectedDate: effectiveDate,
              filterQuery,
              dataset: 'date_wise_brokers',
              format: 'csv'
            })}
            title="Download Date-Wise Per-Broker Buying & Selling Matrix as CSV"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '6px 10px',
              borderRadius: 8,
              border: '1px solid rgba(168, 85, 247, 0.35)',
              background: 'rgba(168, 85, 247, 0.12)',
              color: '#c084fc',
              fontSize: 11.5,
              fontWeight: 800,
              cursor: 'pointer'
            }}
          >
            <Download style={{ width: 12, height: 12 }} />
            <span>Date-Wise CSV</span>
          </button>

          <button
            type="button"
            onClick={() => exportBrokerAnalysisReport({
              symbol,
              brokerData: activeBrokerData,
              selectedDays: effectiveDays,
              selectedDate: effectiveDate,
              filterQuery,
              dataset: 'full_workbook',
              format: 'xls'
            })}
            title="Download Full Multi-Sheet Excel Workbook (Broker Summary + Date-Wise Flow + Daily Sessions)"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '6px 10px',
              borderRadius: 8,
              border: '1px solid rgba(56, 189, 248, 0.35)',
              background: 'rgba(56, 189, 248, 0.12)',
              color: '#38bdf8',
              fontSize: 11.5,
              fontWeight: 800,
              cursor: 'pointer'
            }}
          >
            <Download style={{ width: 12, height: 12 }} />
            <span>Excel (.xls)</span>
          </button>

          {isTabLoading && (
            <span style={{ fontSize: 11, color: '#38bdf8', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <RefreshCw className="animate-spin" style={{ width: 11, height: 11 }} />
              Loading Brokers...
            </span>
          )}
        </div>
      </div>

      {/* Live Tick-by-Tick Intraday Tape when NEPSE masks broker IDs during live 1D trading hours (11:00 AM - 3:00 PM NPT) */}
      {(effectiveDays === 1 || Number(effectiveDays) === 1) && !effectiveDate && brokerRecords.length === 0 && !isTabLoading && (
        activeBrokerData?.isBrokerMaskedIntraday ||
        String(activeBrokerData?.source || '').startsWith('live_intraday') ||
        isMarketOpen()
      ) && (() => {
        const rawFsRows = Array.isArray(floorsheetData)
          ? floorsheetData
          : (Array.isArray(floorsheetData?.rows) ? floorsheetData.rows : []);
        const liveTapeRows = rawFsRows.length > 0
          ? rawFsRows
          : (Array.isArray(activeBrokerData?.recentContracts) ? activeBrokerData.recentContracts : []);
        const liveVol = Number(activeBrokerData?.totalVolume || liveTapeRows.reduce((s, r) => s + Number(r.qty || r.quantity || r.contractQuantity || 0), 0) || 0);
        const liveAmt = Number(activeBrokerData?.totalTurnover || activeBrokerData?.totalAmount || liveTapeRows.reduce((s, r) => s + Number(r.amount || r.contractAmount || 0), 0) || 0);
        const liveTradesCount = Number(activeBrokerData?.totalTrades || floorsheetData?.totalElements || liveTapeRows.length || 0);
        const liveVwap = Number(activeBrokerData?.vwap || activeBrokerData?.marketVWAP || (liveVol > 0 && liveAmt > 0 ? liveAmt / liveVol : 0) || ltp || 0);
        const settledDates = availableDates.filter(dt => dt && dt < formatNptDateIso(new Date()));
        const prevSettledDate = settledDates[0] || '';
        // Compute Tick-Rule Buy vs Sell volume from live intraday contracts
        let upTickVol = 0;
        let downTickVol = 0;
        const chronological = [...liveTapeRows].reverse();
        let lastPx = null;
        let lastSide = 'BUY';
        for (const r of chronological) {
          const px = Number(r.rate || r.contractRate || 0);
          const q = Number(r.qty || r.quantity || r.contractQuantity || 0);
          if (px <= 0 || q <= 0) continue;
          if (lastPx !== null) {
            if (px > lastPx) lastSide = 'BUY';
            else if (px < lastPx) lastSide = 'SELL';
          }
          if (lastSide === 'BUY') upTickVol += q;
          else downTickVol += q;
          lastPx = px;
        }
        const tickTot = upTickVol + downTickVol;
        const upTickPct = tickTot > 0 ? Math.round((upTickVol / tickTot) * 100) : 50;

        return (
          <div style={{
            marginBottom: 14,
            padding: '14px 16px',
            borderRadius: 14,
            background: 'linear-gradient(135deg, rgba(12, 74, 110, 0.28), rgba(15, 23, 42, 0.92))',
            border: '1px solid rgba(56, 189, 248, 0.35)',
            color: '#bae6fd',
            display: 'flex',
            flexDirection: 'column',
            gap: 12
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <div style={{ fontSize: 12, lineHeight: 1.5 }}>
                <strong style={{ color: '#38bdf8' }}>
                  ⚡ Live Tick-by-Tick Intraday Tape ({String(activeBrokerData?.businessDate || activeBrokerData?.toDate || formatNptDateIso(new Date())).slice(0, 10)}):
                </strong>{' '}
                {liveVol.toLocaleString()} sh traded
                {liveTradesCount > 0 ? ` across ${liveTradesCount.toLocaleString()} live contracts` : ''}
                {liveVwap > 0 ? ` • Live VWAP Rs. ${liveVwap.toFixed(2)}` : ''}.{' '}
                NEPSE masks individual broker IDs during live hours (11:00–15:00 NPT) and discloses them at ~3:15 PM NPT.
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => handleDaysSelect(5)}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 7,
                    background: 'rgba(56, 189, 248, 0.2)',
                    border: '1px solid rgba(56, 189, 248, 0.4)',
                    color: '#7dd3fc',
                    fontSize: 11,
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  5D Brokers
                </button>
                <button
                  type="button"
                  onClick={() => handleDaysSelect(30)}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 7,
                    background: 'rgba(16, 185, 129, 0.2)',
                    border: '1px solid rgba(16, 185, 129, 0.4)',
                    color: '#34d399',
                    fontSize: 11,
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  1M Brokers
                </button>
                {prevSettledDate && (
                  <button
                    type="button"
                    onClick={() => handleDateSelect(prevSettledDate)}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 7,
                      background: 'rgba(245, 158, 11, 0.16)',
                      border: '1px solid rgba(245, 158, 11, 0.35)',
                      color: '#fcd34d',
                      fontSize: 11,
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    Prev Settled ({prevSettledDate})
                  </button>
                )}
              </div>
            </div>

            {tickTot > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 700 }}>
                  <span style={{ color: '#34d399' }}>Uptick Buy Pressure: {upTickPct}% ({upTickVol.toLocaleString()} sh)</span>
                  <span style={{ color: '#fb7185' }}>Downtick Sell Pressure: {100 - upTickPct}% ({downTickVol.toLocaleString()} sh)</span>
                </div>
                <div style={{ height: 6, borderRadius: 4, background: 'rgba(244, 63, 94, 0.45)', overflow: 'hidden' }}>
                  <div style={{ width: `${upTickPct}%`, height: '100%', background: '#10b981' }} />
                </div>
              </div>
            )}

            {liveTapeRows.length > 0 && (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5, fontFamily: 'var(--font-mono)' }}>
                  <thead>
                    <tr style={{ color: '#94a3b8', borderBottom: '1px solid rgba(148,163,184,0.2)', textAlign: 'left' }}>
                      <th style={{ padding: '5px 6px' }}>Time</th>
                      <th style={{ padding: '5px 6px' }}>Contract</th>
                      <th style={{ padding: '5px 6px', textAlign: 'right' }}>Rate (Rs)</th>
                      <th style={{ padding: '5px 6px', textAlign: 'right' }}>Kitta</th>
                      <th style={{ padding: '5px 6px', textAlign: 'right' }}>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {liveTapeRows.slice(0, 15).map((r, idx) => {
                      const rate = Number(r.rate || r.contractRate || 0);
                      const qty = Number(r.qty || r.quantity || r.contractQuantity || 0);
                      const amt = Number(r.amount || r.contractAmount || (rate * qty));
                      const rawT = String(r.tradeTime || r.trade_time || r.time || '');
                      const tDisp = rawT.includes('T') ? rawT.split('T')[1].slice(0, 8) : (rawT.slice(0, 8) || 'LIVE');
                      return (
                        <tr key={r.contractId || r.contractNo || idx} style={{ borderBottom: '1px solid rgba(148,163,184,0.08)' }}>
                          <td style={{ padding: '4px 6px', color: '#94a3b8' }}>{tDisp}</td>
                          <td style={{ padding: '4px 6px', color: '#cbd5e1' }}>{String(r.contractId || r.contractNo || '—').slice(-8)}</td>
                          <td style={{ padding: '4px 6px', textAlign: 'right', color: '#ffffff', fontWeight: 700 }}>{rate.toFixed(1)}</td>
                          <td style={{ padding: '4px 6px', textAlign: 'right', color: '#34d399', fontWeight: 700 }}>{qty.toLocaleString()}</td>
                          <td style={{ padding: '4px 6px', textAlign: 'right', color: '#e2e8f0' }}>{formatShareHubCurrency(amt)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })()}

      {/* Notice banner when user selects a date that has no floorsheet compiled yet */}
      {effectiveDate && brokerRecords.length === 0 && !isTabLoading && (
        <div style={{
          marginBottom: 14,
          padding: '10px 14px',
          borderRadius: 10,
          background: 'rgba(245, 158, 11, 0.08)',
          border: '1px solid rgba(245, 158, 11, 0.3)',
          color: '#fbbf24',
          fontSize: 12,
          lineHeight: 1.5,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10
        }}>
          <div>
            ⚠️ No floorsheet records compiled yet for <strong>{effectiveDate}</strong> (trading session in progress or settlement pending). Showing latest completed session: <strong>{availableDates[0] || 'Latest'}</strong>.
          </div>
          <button
            type="button"
            onClick={() => handleDateSelect('')}
            style={{
              padding: '3px 8px',
              borderRadius: 6,
              background: 'rgba(245, 158, 11, 0.2)',
              border: 'none',
              color: '#fef3c7',
              fontSize: 11,
              fontWeight: 800,
              cursor: 'pointer',
              whiteSpace: 'nowrap'
            }}
          >
            Reset to Latest
          </button>
        </div>
      )}

      {/* ── Sub-tab 1: Broker Cards & Top Bar Chart Layout (Exact Share Hub Visuals) ── */}
      {activeSubTab === 'brokers' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* ── 0. Authentic All-Time Broker Holding Ledger Banner & Top Accumulators Grid ── */}
          <div style={{
            background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.98), rgba(6, 78, 59, 0.35))',
            border: '1.5px solid rgba(16, 185, 129, 0.5)',
            borderRadius: 16,
            padding: '16px 18px',
            boxShadow: '0 8px 24px rgba(0,0,0,0.4), 0 0 20px rgba(16, 185, 129, 0.12)',
            display: 'flex',
            flexDirection: 'column',
            gap: 12
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 16, fontWeight: 900, color: '#38bdf8' }}>{(effectiveDate || effectiveDays === 1 || Number(effectiveDays) === 1) ? '1D' : '🏆'}</span>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 900, color: '#ffffff', letterSpacing: '-0.01em' }}>
                    {effectiveDate
                      ? `Session Broker Flow Footprint (${effectiveDate}) — ${symbol}`
                      : (effectiveDays === 1 || Number(effectiveDays) === 1)
                        ? `Latest Session Accumulators (${activeDateDisplay || '1D'}) — ${symbol}`
                        : (effectiveDays === 'all' || effectiveDays === 'ALL' || Number(effectiveDays) >= 300)
                          ? `Total Holding Till Today: Multi-Year Accumulator Pool (${symbol})`
                          : `${effectiveDays}D Rolling Accumulator Pool (${symbol})`}
                  </div>
                  <div style={{ fontSize: 11.5, color: '#94a3b8' }}>
                    {effectiveDate
                      ? `Authentic exchange session flow for ${effectiveDate}`
                      : (effectiveDays === 1 || Number(effectiveDays) === 1)
                        ? 'Single-session NEPSE broker accumulation • Select All-Time for multi-year pool'
                        : (effectiveDays === 'all' || effectiveDays === 'ALL' || Number(effectiveDays) >= 300)
                          ? `Authentic NEPSE Floorsheet Archive • ${holdingCoverage?.label || 'Multi-Session Archive (unadjusted for bonus shares)'}`
                          : `Rolling ${effectiveDays}-day net broker accumulation`}
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{
                  background: 'rgba(16, 185, 129, 0.15)',
                  border: '1px solid rgba(16, 185, 129, 0.4)',
                  borderRadius: 10,
                  padding: '6px 14px',
                  textAlign: 'right'
                }}>
                  <div style={{ fontSize: 10, color: '#a7f3d0', fontWeight: 800, textTransform: 'uppercase' }}>
                    {(effectiveDate || tableHoldingView === 'session' || effectiveDays === 1) ? 'Session Net Accumulated' : 'Total Locked by Accumulators'}
                  </div>
                  <div style={{ fontSize: 16, fontWeight: 900, color: '#10b981', fontFamily: 'var(--font-mono)' }}>
                    +{(((effectiveDate || tableHoldingView === 'session' || effectiveDays === 1) ? brokerHoldingTotals.sessionHold : (brokerHoldingTotals.cumHold || totalCumulativeHoldingKitta || 0)) || 0).toLocaleString()} <span style={{ fontSize: 11, color: '#6ee7b7' }}>kitta</span>
                  </div>
                  {(effectiveDate || tableHoldingView === 'session' || effectiveDays === 1) && brokerHoldingTotals.cumHold > brokerHoldingTotals.sessionHold && (
                    <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 1 }}>
                      Cumulative: +{safeFmtInt(brokerHoldingTotals.cumHold)} kitta
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => handleDaysSelect('all')}
                  style={{
                    background: (effectiveDays === 'all' || effectiveDays === 'ALL' || Number(effectiveDays) >= 300) ? '#10b981' : 'rgba(16, 185, 129, 0.2)',
                    color: (effectiveDays === 'all' || effectiveDays === 'ALL' || Number(effectiveDays) >= 300) ? '#0f172a' : '#34d399',
                    border: '1px solid #10b981',
                    borderRadius: 8,
                    padding: '7px 14px',
                    fontSize: 12,
                    fontWeight: 800,
                    cursor: 'pointer',
                    transition: 'all 0.2s',
                    boxShadow: '0 2px 8px rgba(16, 185, 129, 0.25)'
                  }}
                >
                  {(effectiveDays === 'all' || effectiveDays === 'ALL' || Number(effectiveDays) >= 300) ? '✓ Viewing All-Time' : 'View All-Time Data'}
                </button>
              </div>
            </div>

            {/* Top 5 Accumulators Row */}
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              gap: 10
            }}>
              {(topAccumulatorCards || []).slice(0, 5).map((b, idx) => {
                const isSessionCardView = Boolean(
                  (effectiveDate && effectiveDate !== 'all' && effectiveDate !== 'ALL') ||
                  tableHoldingView === 'session' ||
                  effectiveDays === 1 ||
                  Number(effectiveDays) === 1
                );
                const totalHeld = safeNum(b?.cumHoldQty || b?.holdQty, 0);
                const poolTotal = isSessionCardView
                  ? safeNum(totalVolume || brokerHoldingTotals?.sessionBuy || brokerHoldingTotals?.sessionHold, 1)
                  : safeNum(brokerHoldingTotals?.cumHold || totalCumulativeHoldingKitta, 1);
                const sharePct = poolTotal > 0 ? Math.min(100, Math.max(0, (totalHeld / poolTotal) * 100)).toFixed(1) : '0.0';
                const shareLabel = isSessionCardView ? '% of session' : '% of pool';
                const rankBadge = isSessionCardView
                  ? (idx === 0 ? '👑 #1 ACCUMULATOR' : '')
                  : (idx === 0 ? '👑 #1 HOLDER' : '');
                const avgBuy = safeNum(b?.cumAvgBuy || b?.avgBuy || (totalHeld > 0 && b?.cumHoldAmt ? b.cumHoldAmt / totalHeld : 0) || (b?.avgBuyRate || ltp), 0);
                return (
                  <div
                    key={b?.id || idx}
                    onClick={() => setFilterQuery(filterQuery === b?.id ? '' : (b?.id || ''))}
                    title={`Click to filter view to Broker #${b?.id || ''}`}
                    style={{
                      background: idx === 0 ? 'rgba(16, 185, 129, 0.15)' : 'rgba(255, 255, 255, 0.04)',
                      border: idx === 0 ? '1.5px solid rgba(16, 185, 129, 0.55)' : '1px solid rgba(255, 255, 255, 0.08)',
                      borderRadius: 12,
                      padding: '11px 13px',
                      cursor: 'pointer',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <span style={{
                        fontSize: 11,
                        fontWeight: 800,
                        padding: '2px 7px',
                        borderRadius: 6,
                        background: idx === 0 ? '#10b981' : 'rgba(255, 255, 255, 0.1)',
                        color: idx === 0 ? '#064e3b' : '#ffffff'
                      }}>
                        #{b?.id} {rankBadge}
                      </span>
                      <span style={{ fontSize: 10.5, fontWeight: 700, color: '#38bdf8' }}>
                        {sharePct}{shareLabel}
                      </span>
                    </div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#f8fafc', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginBottom: 4 }}>
                      {String(b?.name || '').replace(new RegExp(`\\s*\\(#?${String(b?.id || '').trim()}\\)\\s*$`, 'i'), '').trim()}
                    </div>
                    <div style={{ fontSize: 15, fontWeight: 900, color: '#10b981', fontFamily: 'var(--font-mono)' }}>
                      +{safeFmtInt(totalHeld)} <span style={{ fontSize: 11, fontWeight: 700, color: '#a7f3d0' }}>kitta</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#94a3b8', marginTop: 4 }}>
                      <span>Avg: Rs. {avgBuy > 0 ? avgBuy.toFixed(1) : '—'}</span>
                      <span>Val: {formatShareHubCurrency(b?.cumHoldAmt || (totalHeld * (avgBuy || ltp || 100)))}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          {/* 1. Share Hub Top Bar Chart Card: TOP HOLDINGS | TOP BUYERS | TOP SELLERS + Date */}
          <div style={{
            background: '#111827',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            borderRadius: 16,
            padding: '14px 16px',
            boxShadow: '0 2px 8px rgba(0,0,0,0.3)'
          }}>
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              borderBottom: '1px solid rgba(255,255,255,0.08)',
              paddingBottom: 10,
              marginBottom: 14
            }}>
              <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
                {[
                  { id: 'holdings', label: 'TOP HOLDINGS', color: '#38bdf8' },
                  { id: 'buyers', label: 'TOP BUYERS', color: '#10b981' },
                  { id: 'sellers', label: 'TOP SELLERS', color: '#f43f5e' }
                ].map(t => {
                  const active = chartTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setChartTab(t.id)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        borderBottom: active ? `2px solid ${t.color}` : '2px solid transparent',
                        padding: '4px 2px 6px 2px',
                        fontSize: 12,
                        fontWeight: 900,
                        letterSpacing: '0.03em',
                        color: active ? t.color : '#94a3b8',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {activeDateDisplay && (
                <div style={{
                  fontSize: 11.5,
                  fontWeight: 700,
                  color: '#94a3b8',
                  fontFamily: 'var(--font-mono)'
                }}>
                  {activeDateDisplay}
                </div>
              )}
            </div>

            {/* Metric Switcher Bar (Reconciliation with ShareSansar & Idea Share Nepal) */}
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              padding: '7px 10px',
              marginBottom: 12,
              background: 'rgba(255,255,255,0.03)',
              borderRadius: 10,
              border: '1px solid rgba(255,255,255,0.06)'
            }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontSize: 10.5, fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>Metric:</span>
                {[
                  { id: 'netFlow', label: '⚡ Net Inflow (Rs.)', hint: 'Net Capital Inflow = Buy Rs. − Sell Rs.' },
                  { id: 'netQty', label: '📊 Net Shares (Kitta)', hint: 'Buy Units − Sell Units' },
                  { id: 'grossAmt', label: '💰 Gross Turnover (Rs.)', hint: 'Gross Buy / Sell Turnover in Rs.' },
                  { id: 'grossQty', label: '📦 Gross Shares (Kitta)', hint: 'Gross Traded Shares' }
                ].map(m => {
                  const active = rankingMetric === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setRankingMetric(m.id)}
                      title={m.hint}
                      style={{
                        padding: '4px 9px',
                        borderRadius: 7,
                        border: active ? '1px solid #38bdf8' : '1px solid rgba(255,255,255,0.08)',
                        background: active ? 'rgba(2, 132, 199, 0.25)' : '#0f172a',
                        color: active ? '#38bdf8' : '#94a3b8',
                        fontSize: 11,
                        fontWeight: 800,
                        cursor: 'pointer',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
              <div style={{ fontSize: 10.5, color: '#64748b', fontStyle: 'italic' }}>
                {rankingMetric === 'grossAmt'
                  ? 'Matching ShareSansar gross turnover table'
                  : rankingMetric === 'netFlow'
                    ? (chartTab === 'sellers'
                        ? 'Matching Smart Money net institutional outflow'
                        : 'Matching Smart Money net institutional inflow')
                    : (chartTab === 'sellers' ? 'Net / gross share distribution ranking' : 'Volume-based ranking')}
              </div>
            </div>

            {/* Vertical Bar Chart */}
            {chartItems.length === 0 ? (
              <div style={{ padding: '24px 0', textAlign: 'center', color: '#64748b', fontSize: 12.5 }}>
                No {chartTab} records for this session.
              </div>
            ) : (
              <div style={{
                display: 'grid',
                gridTemplateColumns: `repeat(${Math.max(chartItems.length, 5)}, minmax(0, 1fr))`,
                gap: 8,
                alignItems: 'end',
                height: 170,
                padding: '18px 6px 4px 6px',
                borderBottom: '1px solid rgba(255,255,255,0.08)'
              }}>
                {chartItems.map(item => {
                  const pct = Math.max(8, Math.round((Math.abs(item.value) / maxChartVal) * 100));
                  return (
                    <div
                      key={item.id}
                      onClick={() => setFilterQuery(filterQuery === item.id ? '' : item.id)}
                      title={`#${item.id} ${item.name}: ${item.displayVal || item.value.toLocaleString()}`}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'flex-end',
                        height: '100%',
                        cursor: 'pointer'
                      }}
                    >
                      <div style={{
                        fontSize: 8.5,
                        fontWeight: 800,
                        color: '#cbd5e1',
                        marginBottom: 4,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        maxWidth: '100%',
                        textAlign: 'center',
                        fontFamily: 'var(--font-mono)'
                      }}>
                        {item.displayVal || formatCompactQty(item.value)}
                      </div>
                      <div style={{
                        width: '68%',
                        maxWidth: 28,
                        height: `${pct}%`,
                        background: item.color,
                        borderRadius: '6px 6px 2px 2px',
                        transition: 'height 0.25s ease',
                        boxShadow: filterQuery === item.id ? `0 0 10px ${item.color}` : 'none'
                      }} />
                      <div style={{
                        fontSize: 11,
                        fontWeight: 800,
                        color: '#94a3b8',
                        marginTop: 6,
                        fontFamily: 'var(--font-mono)'
                      }}>
                        {item.id}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 2. Share Hub Summary Strip: Total Amount | Traded Quantity | Total Broker Holding (Till Today) | Transactions */}
          <div style={{
            background: '#111827',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            borderRadius: 14,
            padding: '12px 16px',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
            textAlign: 'center',
            gap: 8
          }}>
            <div style={{ borderRight: '1px solid rgba(255,255,255,0.08)' }}>
              <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 3 }}>Total Amount</div>
              <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                Rs. {formatShareHubCurrency(totalAmount).replace(/^Rs\s*/, '')}
              </div>
            </div>
            <div style={{ borderRight: '1px solid rgba(255,255,255,0.08)' }}>
              <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 3 }}>Traded Volume</div>
              <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                {safeFmtInt(totalVolume)}
              </div>
            </div>
            <div style={{ borderRight: '1px solid rgba(255,255,255,0.08)', background: 'rgba(16, 185, 129, 0.06)', borderRadius: 8, padding: '2px 4px' }}>
              <div style={{ fontSize: 11, color: '#10b981', fontWeight: 800, marginBottom: 3 }}>Total Broker Holding (Till Today)</div>
              <div style={{ fontSize: 14, fontWeight: 900, color: '#10b981', fontFamily: 'var(--font-mono)' }}>
                +{safeFmtInt(brokerHoldingTotals?.cumHold)} <span style={{ fontSize: 11, color: '#34d399', fontWeight: 700 }}>kitta</span>
              </div>
              <div style={{ fontSize: 9.5, color: '#64748b' }}>
                Session: +{safeFmtInt(brokerHoldingTotals?.sessionHold)} kitta
              </div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 3 }}>Transactions</div>
              <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                {safeFmtInt(totalTransactions)}
              </div>
            </div>
          </div>

          {/* 3. Search Bar & View Mode Toggle */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ position: 'relative', flex: 1, minWidth: 200 }}>
              <input
                type="text"
                placeholder="Search broker by name or # number..."
                value={filterQuery}
                onChange={e => setFilterQuery(e.target.value)}
                style={{
                  width: '100%',
                  background: '#111827',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: 10,
                  padding: '10px 14px',
                  color: '#ffffff',
                  fontSize: 13,
                  outline: 'none'
                }}
              />
            </div>

            <div style={{ display: 'flex', gap: 6 }}>
              {[
                { id: 'cards', label: 'Cards' },
                { id: 'compact', label: 'Table' },
                { id: 'datewise', label: 'Date-Wise' }
              ].map(m => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setViewMode(m.id)}
                  style={{
                    padding: '9px 12px',
                    borderRadius: 10,
                    border: viewMode === m.id ? '1px solid #38bdf8' : '1px solid rgba(255,255,255,0.08)',
                    background: viewMode === m.id ? 'rgba(2, 132, 199, 0.22)' : '#111827',
                    color: viewMode === m.id ? '#38bdf8' : '#94a3b8',
                    fontSize: 12,
                    fontWeight: 800,
                    cursor: 'pointer'
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {viewMode !== 'datewise' && (tableHoldingView === 'cumulative' ? sortedCumulativeBrokers.length === 0 : filteredBrokers.length === 0) && !(activeBrokerData?.isBrokerMaskedIntraday && !effectiveDate && (effectiveDays === 1 || Number(effectiveDays) === 1)) && (
            <div style={{
              background: '#111827',
              border: '1px solid rgba(255, 255, 255, 0.08)',
              borderRadius: 14,
              padding: '24px',
              textAlign: 'center',
              color: '#94a3b8'
            }}>
              No broker transaction records matching current filters.
            </div>
          )}

          {/* View Mode: Date-Wise Buying & Selling Breakdown */}
          {viewMode === 'datewise' && (
            <div style={{
              background: '#111827',
              border: '1px solid rgba(255, 255, 255, 0.08)',
              borderRadius: 16,
              padding: '16px',
              overflowX: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 12
            }}>
              {/* Header and Full Month Date Sorting Toolbar */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 800, color: '#ffffff', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span>Date-Wise Broker Sessions ({sortedDailyFlowList.length} Sessions)</span>
                    <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 9999, background: 'rgba(16, 185, 129, 0.15)', color: '#10b981', border: '1px solid rgba(16, 185, 129, 0.3)', fontWeight: 700 }}>
                      Full Month
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 2 }}>
                    Click any session row to inspect full broker transactions for that day
                  </div>
                </div>
              </div>

              {sortedDailyFlowList.length === 0 ? (
                <div style={{ padding: 20, textAlign: 'center', color: '#94a3b8', fontSize: 12.5 }}>
                  Loading full month date-wise broker sessions...
                </div>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.1)', color: '#94a3b8', fontSize: 11 }}>
                      <th
                        onClick={() => {
                          if (dateSortField === 'date') setDateSortOrder(p => p === 'desc' ? 'asc' : 'desc');
                          else { setDateSortField('date'); setDateSortOrder('desc'); }
                        }}
                        style={{ padding: '8px 6px', textAlign: 'left', cursor: 'pointer', color: dateSortField === 'date' ? '#38bdf8' : '#94a3b8' }}
                      >
                        DATE {dateSortField === 'date' ? (dateSortOrder === 'asc' ? '▲' : '▼') : '↕'}
                      </th>
                      <th
                        onClick={() => {
                          if (dateSortField === 'volume') setDateSortOrder(p => p === 'desc' ? 'asc' : 'desc');
                          else { setDateSortField('volume'); setDateSortOrder('desc'); }
                        }}
                        style={{ padding: '8px 6px', textAlign: 'right', cursor: 'pointer', color: dateSortField === 'volume' ? '#10b981' : '#94a3b8' }}
                      >
                        VOLUME {dateSortField === 'volume' ? (dateSortOrder === 'asc' ? '▲' : '▼') : '↕'}
                      </th>
                      <th
                        onClick={() => {
                          if (dateSortField === 'turnover') setDateSortOrder(p => p === 'desc' ? 'asc' : 'desc');
                          else { setDateSortField('turnover'); setDateSortOrder('desc'); }
                        }}
                        style={{ padding: '8px 6px', textAlign: 'right', cursor: 'pointer', color: dateSortField === 'turnover' ? '#38bdf8' : '#94a3b8' }}
                      >
                        AMOUNT {dateSortField === 'turnover' ? (dateSortOrder === 'asc' ? '▲' : '▼') : '↕'}
                      </th>
                      <th
                        onClick={() => {
                          if (dateSortField === 'vwap') setDateSortOrder(p => p === 'desc' ? 'asc' : 'desc');
                          else { setDateSortField('vwap'); setDateSortOrder('desc'); }
                        }}
                        style={{ padding: '8px 6px', textAlign: 'right', cursor: 'pointer', color: dateSortField === 'vwap' ? '#c084fc' : '#94a3b8' }}
                      >
                        VWAP {dateSortField === 'vwap' ? (dateSortOrder === 'asc' ? '▲' : '▼') : '↕'}
                      </th>
                      <th style={{ padding: '8px 6px', textAlign: 'left' }}>TOP BUYER</th>
                      <th style={{ padding: '8px 6px', textAlign: 'left' }}>TOP SELLER</th>
                      <th
                        onClick={() => {
                          if (dateSortField === 'trades') setDateSortOrder(p => p === 'desc' ? 'asc' : 'desc');
                          else { setDateSortField('trades'); setDateSortOrder('desc'); }
                        }}
                        style={{ padding: '8px 6px', textAlign: 'right', cursor: 'pointer', color: dateSortField === 'trades' ? '#fbbf24' : '#94a3b8' }}
                      >
                        TRADES {dateSortField === 'trades' ? (dateSortOrder === 'asc' ? '▲' : '▼') : '↕'}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedDailyFlowList.map(df => (
                      <tr
                        key={df.date}
                        onClick={() => {
                          handleDateSelect(df.date);
                          setViewMode('cards');
                        }}
                        style={{
                          borderBottom: '1px solid rgba(255,255,255,0.05)',
                          cursor: 'pointer',
                          background: effectiveDate === df.date ? 'rgba(2, 132, 199, 0.15)' : 'transparent'
                        }}
                      >
                        <td style={{ padding: '9px 6px', fontWeight: 800, color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>
                          {df.date}
                        </td>
                        <td style={{ padding: '9px 6px', textAlign: 'right', color: '#ffffff', fontWeight: 700, fontFamily: 'var(--font-mono)' }}>
                          {Number(df.buyVol || 0).toLocaleString()}
                        </td>
                        <td style={{ padding: '9px 6px', textAlign: 'right', color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>
                          {formatShareHubCurrency(df.turnover || df.amount || 0)}
                        </td>
                        <td style={{ padding: '9px 6px', textAlign: 'right', color: '#f8fafc', fontFamily: 'var(--font-mono)' }}>
                          {df.vwap ? `Rs ${df.vwap}` : '—'}
                        </td>
                        <td style={{ padding: '9px 6px', color: '#10b981', fontWeight: 700 }}>
                          {(() => {
                            const acc = df.topBuyer || df.topAccumulator;
                            const accId = acc?.broker || acc?.brokerId || acc?.id;
                            return accId ? `#${accId} (${Number(acc.buyQty || acc.netQty || 0).toLocaleString()})` : '—';
                          })()}
                        </td>
                        <td style={{ padding: '9px 6px', color: '#f43f5e', fontWeight: 700 }}>
                          {(() => {
                            const acc = df.topBuyer || df.topAccumulator;
                            const accId = String(acc?.broker || acc?.brokerId || acc?.id || '');
                            let dist = df.topSeller || df.topDistributor;
                            let distId = String(dist?.broker || dist?.brokerId || dist?.id || '');
                            // If top buyer and top seller are identical and df.brokers is available, find distinct top seller
                            if (accId && distId && accId === distId && Array.isArray(df.brokers)) {
                              const distinctSeller = df.brokers.filter(b => String(b.broker || b.brokerId || b.id) !== accId).sort((a, b) => (b.sellQty || 0) - (a.sellQty || 0))[0];
                              if (distinctSeller) {
                                dist = distinctSeller;
                                distId = String(dist.broker || dist.brokerId || dist.id);
                              }
                            }
                            return distId ? `#${distId} (${Number(dist.sellQty || Math.abs(dist.netQty || 0)).toLocaleString()})` : '—';
                          })()}
                        </td>
                        <td style={{ padding: '9px 6px', textAlign: 'right', color: '#94a3b8', fontFamily: 'var(--font-mono)' }}>
                          {(() => {
                            const trades = Number(df.totalTrades || df.trades || 0);
                            return trades > 0 ? trades.toLocaleString() : '—';
                          })()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {/* View Mode: Compact Table */}
          {viewMode === 'compact' && (tableHoldingView === 'cumulative' ? sortedCumulativeBrokers.length > 0 : filteredBrokers.length > 0) && (
            <div style={{
              background: '#111827',
              border: '1px solid rgba(255, 255, 255, 0.08)',
              borderRadius: 16,
              padding: '14px 16px',
              overflowX: 'auto',
              marginBottom: 16
            }}>
              {/* Header Switcher between Session Flow & Total Holding Till Today */}
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 12, borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 800, color: '#f8fafc' }}>
                    {tableHoldingView === 'session' ? `Session Flow (${effectiveDays}D • ${activeDateDisplay || 'Latest'})` : 'Total Broker Holding Till Today (All Time / Till Today)'}
                  </span>
                  <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 9999, background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8', border: '1px solid rgba(56, 189, 248, 0.3)', fontWeight: 700 }}>
                    {tableHoldingView === 'session' ? `${filteredBrokers.length} Brokers in Session` : `Top ${sortedCumulativeBrokers.length} Accumulators Holding Stock`}
                  </span>
                </div>

                <div style={{ display: 'inline-flex', background: '#0a0f1d', padding: 3, borderRadius: 8, border: '1px solid rgba(255,255,255,0.1)' }}>
                  <button
                    type="button"
                    onClick={() => setTableHoldingView('session')}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 6,
                      fontSize: 11,
                      fontWeight: 700,
                      background: tableHoldingView === 'session' ? '#0284c7' : 'transparent',
                      color: tableHoldingView === 'session' ? '#ffffff' : '#94a3b8',
                      border: 'none',
                      cursor: 'pointer',
                      transition: 'all 0.2s'
                    }}
                  >
                    ⚡ Session Activity ({effectiveDays}D)
                  </button>
                  <button
                    type="button"
                    onClick={() => setTableHoldingView('cumulative')}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 6,
                      fontSize: 11,
                      fontWeight: 700,
                      background: tableHoldingView === 'cumulative' ? '#059669' : 'transparent',
                      color: tableHoldingView === 'cumulative' ? '#ffffff' : '#94a3b8',
                      border: 'none',
                      cursor: 'pointer',
                      transition: 'all 0.2s'
                    }}
                  >
                    🏆 Total Holding Till Today
                  </button>
                </div>
              </div>

              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                {tableHoldingView === 'session' ? (
                  <thead>
                    <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.1)', color: '#94a3b8', fontSize: 11 }}>
                      <th style={{ padding: '8px 6px', textAlign: 'left' }}>BROKER</th>
                      <th style={{ padding: '8px 6px', textAlign: 'right' }}>BUY QTY</th>
                      <th style={{ padding: '8px 6px', textAlign: 'right' }}>SELL QTY</th>
                      <th style={{ padding: '8px 6px', textAlign: 'right' }}>MATCHED</th>
                      <th style={{ padding: '8px 6px', textAlign: 'right', color: rankingMetric === 'netFlow' || rankingMetric === 'netQty' ? '#38bdf8' : undefined }} title="Session Net Flow in Kitta and Rupee Turnover">
                        SESSION NET HOLD ({rankingMetric === 'netFlow' ? 'RS. & KITTA' : 'KITTA'})
                      </th>
                      <th style={{ padding: '8px 6px', textAlign: 'right', color: '#38bdf8' }} title="Authentic cumulative shares held across all historical sessions till today">TOTAL HELD TILL TODAY</th>
                      <th style={{ padding: '8px 6px', textAlign: 'right' }} title="Average purchase rate during this session">AVG BUY</th>
                      <th style={{ padding: '8px 6px', textAlign: 'right' }} title="Average selling rate during this session">AVG SELL</th>
                    </tr>
                  </thead>
                ) : (
                  <thead>
                    <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.1)', color: '#94a3b8', fontSize: 11 }}>
                      <th style={{ padding: '8px 6px', textAlign: 'left' }}>#</th>
                      <th
                        onClick={() => {
                          if (tableSortField === 'id') setTableSortOrder(p => p === 'desc' ? 'asc' : 'desc');
                          else { setTableSortField('id'); setTableSortOrder('asc'); }
                        }}
                        style={{ padding: '8px 6px', textAlign: 'left', cursor: 'pointer', color: tableSortField === 'id' ? '#38bdf8' : '#94a3b8' }}
                      >
                        BROKER {tableSortField === 'id' ? (tableSortOrder === 'asc' ? '▲' : '▼') : '↕'}
                      </th>
                      <th
                        onClick={() => {
                          if (tableSortField === 'cumHoldQty') setTableSortOrder(p => p === 'desc' ? 'asc' : 'desc');
                          else { setTableSortField('cumHoldQty'); setTableSortOrder('desc'); }
                        }}
                        style={{ padding: '8px 6px', textAlign: 'right', cursor: 'pointer', color: tableSortField === 'cumHoldQty' ? '#10b981' : '#10b981' }}
                      >
                        TOTAL HELD (KITTA) {tableSortField === 'cumHoldQty' ? (tableSortOrder === 'asc' ? '▲' : '▼') : '↕'}
                      </th>
                      <th
                        onClick={() => {
                          if (tableSortField === 'cumHoldAmt') setTableSortOrder(p => p === 'desc' ? 'asc' : 'desc');
                          else { setTableSortField('cumHoldAmt'); setTableSortOrder('desc'); }
                        }}
                        style={{ padding: '8px 6px', textAlign: 'right', cursor: 'pointer', color: tableSortField === 'cumHoldAmt' ? '#38bdf8' : '#38bdf8' }}
                      >
                        HOLD VALUE (RS.) {tableSortField === 'cumHoldAmt' ? (tableSortOrder === 'asc' ? '▲' : '▼') : '↕'}
                      </th>
                      <th
                        onClick={() => {
                          if (tableSortField === 'cumAvgBuy') setTableSortOrder(p => p === 'desc' ? 'asc' : 'desc');
                          else { setTableSortField('cumAvgBuy'); setTableSortOrder('desc'); }
                        }}
                        style={{ padding: '8px 6px', textAlign: 'right', cursor: 'pointer', color: tableSortField === 'cumAvgBuy' ? '#38bdf8' : '#94a3b8' }}
                      >
                        AVG BUY (TILL TODAY) {tableSortField === 'cumAvgBuy' ? (tableSortOrder === 'asc' ? '▲' : '▼') : '↕'}
                      </th>
                      <th
                        onClick={() => {
                          if (tableSortField === 'cumAvgSell') setTableSortOrder(p => p === 'desc' ? 'asc' : 'desc');
                          else { setTableSortField('cumAvgSell'); setTableSortOrder('desc'); }
                        }}
                        style={{ padding: '8px 6px', textAlign: 'right', cursor: 'pointer', color: tableSortField === 'cumAvgSell' ? '#38bdf8' : '#94a3b8' }}
                      >
                        AVG SELL (TILL TODAY) {tableSortField === 'cumAvgSell' ? (tableSortOrder === 'asc' ? '▲' : '▼') : '↕'}
                      </th>
                      <th
                        onClick={() => {
                          if (tableSortField === 'cumRetentionPct') setTableSortOrder(p => p === 'desc' ? 'asc' : 'desc');
                          else { setTableSortField('cumRetentionPct'); setTableSortOrder('desc'); }
                        }}
                        style={{ padding: '8px 6px', textAlign: 'right', cursor: 'pointer', color: tableSortField === 'cumRetentionPct' ? '#a78bfa' : '#94a3b8' }}
                      >
                        RETENTION RATE {tableSortField === 'cumRetentionPct' ? (tableSortOrder === 'asc' ? '▲' : '▼') : '↕'}
                      </th>
                    </tr>
                  </thead>
                )}
                <tbody>
                  {tableHoldingView === 'session' ? (
                    filteredBrokers.slice(0, 60).map(b => {
                      const isNetPos = b.signedHoldQty >= 0;
                      return (
                        <tr key={b.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                          <td style={{ padding: '8px 6px', color: '#ffffff', fontWeight: 700 }}>
                            {formatBrokerDisplay(b.id, b.name)}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', color: '#10b981', fontFamily: 'var(--font-mono)' }}>
                            {safeFmtInt(b.buyQty)}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', color: '#f43f5e', fontFamily: 'var(--font-mono)' }}>
                            {safeFmtInt(b.sellQty)}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>
                            {safeFmtInt(b.matchedQty)}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                            <div style={{ fontWeight: 800, color: isNetPos ? '#38bdf8' : '#f43f5e' }}>
                              {isNetPos ? '+' : ''}{safeFmtInt(b.signedHoldQty)} <span style={{ fontSize: 10, opacity: 0.7 }}>kitta</span>
                            </div>
                            <div style={{ fontSize: 10, color: isNetPos ? '#34d399' : '#fb7185' }}>
                              {formatShareHubCurrency(b.netAmt)}
                            </div>
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', fontWeight: 800, color: (b.cumNetQty !== undefined && b.cumNetQty < 0) ? '#f43f5e' : '#38bdf8', fontFamily: 'var(--font-mono)' }}>
                            {b.cumHoldQty !== undefined && b.cumHoldQty > 0
                              ? `+${safeFmtInt(b.cumHoldQty)}`
                              : (b.cumNetQty !== undefined && b.cumNetQty < 0
                                  ? safeFmtInt(b.cumNetQty)
                                  : (b.cumHoldQty === 0 ? '—' : (cumulativeHoldingMap && Object.keys(cumulativeHoldingMap).length > 0 ? '—' : '...')))}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', color: '#e2e8f0', fontFamily: 'var(--font-mono)' }}>
                            {safeNum(b.avgBuy) > 0 ? safeNum(b.avgBuy).toFixed(2) : (b.buyQty > 0 && b.buyAmt > 0 ? (b.buyAmt / b.buyQty).toFixed(2) : '—')}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', color: '#e2e8f0', fontFamily: 'var(--font-mono)' }}>
                            {safeNum(b.avgSell) > 0 ? safeNum(b.avgSell).toFixed(2) : (b.sellQty > 0 && b.sellAmt > 0 ? (b.sellAmt / b.sellQty).toFixed(2) : '—')}
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    (sortedCumulativeBrokers || []).slice(0, 80).map((b, idx) => {
                      const holdQty = safeNum(b.cumHoldQty || b.signedHoldQty, 0);
                      const avgBuy = safeNum(b.cumAvgBuy || b.avgBuy, 0);
                      const avgSell = safeNum(b.cumAvgSell || b.avgSell, 0);
                      const holdVal = safeNum(b.cumHoldAmt, holdQty * (avgBuy || ltp || 100));
                      const ret = safeNum(b.cumRetentionPct || b.holdPctOfBuy, 0);
                      return (
                        <tr key={b.id || idx} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                          <td style={{ padding: '8px 6px', color: '#64748b', fontSize: 11 }}>
                            {idx + 1}
                          </td>
                          <td style={{ padding: '8px 6px', color: '#ffffff', fontWeight: 700 }}>
                            {formatBrokerDisplay(b.id, b.name)}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', fontWeight: 900, color: '#10b981', fontFamily: 'var(--font-mono)' }}>
                            +{safeFmtInt(holdQty)}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', fontWeight: 700, color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>
                            {formatShareHubCurrency(holdVal)}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', color: '#e2e8f0', fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                            {avgBuy > 0 ? `Rs. ${avgBuy.toFixed(2)}` : '—'}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>
                            {avgSell > 0 ? `Rs. ${avgSell.toFixed(2)}` : '—'}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', color: '#a78bfa', fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
                            {ret}%
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
                {tableHoldingView === 'session' ? (
                  <tfoot>
                    <tr style={{ borderTop: '2px solid rgba(56, 189, 248, 0.4)', background: 'rgba(15, 23, 42, 0.9)', fontWeight: 800 }}>
                      <td style={{ padding: '10px 6px', color: '#38bdf8' }}>TOTAL (All Brokers)</td>
                      <td style={{ padding: '10px 6px', textAlign: 'right', color: '#10b981', fontFamily: 'var(--font-mono)' }}>{safeFmtInt(brokerHoldingTotals?.sessionBuy)}</td>
                      <td style={{ padding: '10px 6px', textAlign: 'right', color: '#f43f5e', fontFamily: 'var(--font-mono)' }}>{safeFmtInt(brokerHoldingTotals?.sessionSell)}</td>
                      <td style={{ padding: '10px 6px', textAlign: 'right', color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>{safeFmtInt(brokerHoldingTotals?.sessionMatched)}</td>
                      <td style={{ padding: '10px 6px', textAlign: 'right', color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>
                        <div>+{safeFmtInt(brokerHoldingTotals?.sessionHold)}</div>
                        <div style={{ fontSize: 9.5, color: '#94a3b8', fontWeight: 600 }}>Net: 0 (Zero-Sum)</div>
                      </td>
                      <td style={{ padding: '10px 6px', textAlign: 'right', color: '#10b981', fontWeight: 900, fontFamily: 'var(--font-mono)' }}>+{safeFmtInt(brokerHoldingTotals?.cumHold)}</td>
                      <td title="Net Accumulators Volume-Weighted Avg Buy" style={{ padding: '10px 6px', textAlign: 'right', color: '#34d399', fontFamily: 'var(--font-mono)' }}>{safeNum(brokerHoldingTotals?.weightedAvgBuy) > 0 ? safeNum(brokerHoldingTotals?.weightedAvgBuy).toFixed(2) : '—'}</td>
                      <td title="Net Distributors Volume-Weighted Avg Sell" style={{ padding: '10px 6px', textAlign: 'right', color: '#fb7185', fontFamily: 'var(--font-mono)' }}>{safeNum(brokerHoldingTotals?.weightedAvgSell) > 0 ? safeNum(brokerHoldingTotals?.weightedAvgSell).toFixed(2) : '—'}</td>
                    </tr>
                  </tfoot>
                ) : (
                  <tfoot>
                    <tr style={{ borderTop: '2px solid rgba(16, 185, 129, 0.4)', background: 'rgba(15, 23, 42, 0.9)', fontWeight: 800 }}>
                      <td style={{ padding: '10px 6px', color: '#64748b' }}>Σ</td>
                      <td style={{ padding: '10px 6px', color: '#10b981' }}>TOTAL ACCUMULATED (Till Today)</td>
                      <td style={{ padding: '10px 6px', textAlign: 'right', color: '#10b981', fontWeight: 900, fontFamily: 'var(--font-mono)' }}>+{safeFmtInt(brokerHoldingTotals?.cumHold)} kitta</td>
                      <td style={{ padding: '10px 6px', textAlign: 'right', color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>{formatShareHubCurrency(brokerHoldingTotals?.cumHoldAmt || 0)}</td>
                      <td style={{ padding: '10px 6px', textAlign: 'right', color: '#e2e8f0', fontFamily: 'var(--font-mono)' }}>{safeNum(brokerHoldingTotals?.cumulativeWeightedAvgBuy) > 0 ? 'Rs. ' + safeNum(brokerHoldingTotals?.cumulativeWeightedAvgBuy).toFixed(2) : (safeNum(brokerHoldingTotals?.weightedAvgBuy) > 0 ? 'Rs. ' + safeNum(brokerHoldingTotals?.weightedAvgBuy).toFixed(2) : '—')}</td>
                      <td style={{ padding: '10px 6px', textAlign: 'right', color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>{safeNum(brokerHoldingTotals?.weightedAvgSell) > 0 ? 'Rs. ' + safeNum(brokerHoldingTotals?.weightedAvgSell).toFixed(2) : '—'}</td>
                      <td style={{ padding: '10px 6px', textAlign: 'right', color: '#a78bfa', fontFamily: 'var(--font-mono)' }}>{safeNum(brokerHoldingTotals?.cumulativeRetention || brokerHoldingTotals?.overallRetention)}%</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}

          {/* View Mode: Share Hub Broker Cards */}
          {viewMode === 'cards' && filteredBrokers.slice(0, 40).map(b => {
            const isNetPositive = b.signedHoldQty >= 0;
            const isPureBuy = b.buyQty > 0 && b.sellQty === 0;
            const isPureSell = b.sellQty > 0 && b.buyQty === 0;

            return (
              <div
                key={b.id}
                style={{
                  background: '#111827',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: 16,
                  padding: '16px 18px',
                  boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12
                }}
              >
                {/* Card Title */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {isNetPositive ? (
                      <TrendingUp style={{ width: 16, height: 16, color: '#38bdf8' }} />
                    ) : (
                      <TrendingDown style={{ width: 16, height: 16, color: '#f43f5e' }} />
                    )}
                    <span style={{ fontSize: 14, fontWeight: 800, color: '#ffffff' }}>
                      {b.name} <span style={{ color: '#94a3b8', fontSize: 12.5 }}>(Broker No: {b.id})</span>
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {activeDateDisplay && (
                      <span style={{ fontSize: 11, color: '#64748b', fontFamily: 'var(--font-mono)' }}>
                        {activeDateDisplay}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => exportStockFloorsheet({
                        symbol,
                        date: effectiveDate || '',
                        days: effectiveDate ? 1 : effectiveDays,
                        broker: String(b.id),
                        dataset: 'transactions',
                        format: 'csv'
                      })}
                      title={`Download all floorsheet transactions where Broker #${b.id} (${b.name}) bought or sold ${symbol}`}
                      style={{
                        background: 'rgba(56, 189, 248, 0.12)',
                        border: '1px solid rgba(56, 189, 248, 0.35)',
                        borderRadius: 6,
                        padding: '3px 8px',
                        color: '#38bdf8',
                        fontSize: 10.5,
                        fontWeight: 800,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4
                      }}
                    >
                      <Download style={{ width: 11, height: 11 }} />
                      <span>#{b.id} CSV</span>
                    </button>
                  </div>
                </div>

                {/* Dual-Color Buy vs Sell Distribution Bar (Exact Share Hub labels) */}
                <div>
                  <div style={{
                    display: 'flex',
                    height: 20,
                    borderRadius: 6,
                    overflow: 'hidden',
                    fontWeight: 800,
                    fontSize: 11,
                    textAlign: 'center',
                    lineHeight: '20px'
                  }}>
                    {isPureBuy ? (
                      <div style={{ width: '100%', background: '#10b981', color: '#ffffff' }}>
                        Buy & Hold 100%
                      </div>
                    ) : isPureSell ? (
                      <div style={{ width: '100%', background: '#f43f5e', color: '#ffffff' }}>
                        Sell 100% • No Holdings
                      </div>
                    ) : (
                      <>
                        <div style={{ width: `${b.buyPct}%`, background: '#10b981', color: '#0f172a' }}>
                          {b.buyPct > 10 ? `Buy ${b.buyPct}%` : ''}
                        </div>
                        <div style={{ width: `${b.sellPct}%`, background: '#f43f5e', color: '#ffffff' }}>
                          {b.sellPct > 10 ? `Sell ${b.sellPct}%` : ''}
                        </div>
                      </>
                    )}
                  </div>

                  {/* Hold Percentage Indicator Slider */}
                  {b.buyQty > 0 && b.signedHoldQty > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 6, marginTop: 6 }}>
                      <div style={{ height: 3, flex: 1, background: 'rgba(255,255,255,0.08)', borderRadius: 2, overflow: 'hidden' }}>
                        <div style={{ width: `${b.holdPctOfBuy}%`, height: '100%', background: '#38bdf8' }} />
                      </div>
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#38bdf8' }}>
                        Hold {b.holdPctOfBuy}% of buy qty
                      </span>
                      <div style={{ height: 3, flex: 1, background: 'rgba(255,255,255,0.08)', borderRadius: 2 }} />
                    </div>
                  )}
                </div>

                {/* 3-Column Metrics Grid (Share Hub Parity) */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, 1fr)',
                  gap: '10px 8px',
                  paddingTop: 6,
                  borderTop: '1px solid rgba(255,255,255,0.06)'
                }}>
                  <div style={{
                    background: (b.cumHoldQty > 0 || b.signedHoldQty > 0) ? 'rgba(16, 185, 129, 0.1)' : ((b.cumNetQty !== undefined && b.cumNetQty < 0) ? 'rgba(244, 63, 94, 0.08)' : 'transparent'),
                    border: (b.cumHoldQty > 0 || b.signedHoldQty > 0) ? '1px solid rgba(16, 185, 129, 0.25)' : ((b.cumNetQty !== undefined && b.cumNetQty < 0) ? '1px solid rgba(244, 63, 94, 0.25)' : 'none'),
                    borderRadius: 8,
                    padding: '4px 6px'
                  }}>
                    <div style={{ fontSize: 10.5, color: (b.cumNetQty !== undefined && b.cumNetQty < 0) ? '#fb7185' : '#10b981', fontWeight: 800 }}>🏆 Total Held Till Today</div>
                    <div style={{ fontSize: 14, fontWeight: 900, color: (b.cumNetQty !== undefined && b.cumNetQty < 0) ? '#f43f5e' : '#10b981', fontFamily: 'var(--font-mono)' }}>
                      {b.cumHoldQty !== undefined && b.cumHoldQty > 0
                        ? `+${safeFmtInt(b.cumHoldQty)} kitta`
                        : (b.cumNetQty !== undefined && b.cumNetQty < 0
                            ? `${safeFmtInt(b.cumNetQty)} kitta`
                            : (b.cumHoldQty === 0 ? '0 kitta' : (effectiveDays === 'all' ? `+${safeFmtInt(Math.max(0, safeNum(b.signedHoldQty)))} kitta` : '...')))}
                    </div>
                    {b.cumHoldAmt ? (
                      <div style={{ fontSize: 9.5, color: '#cbd5e1', marginTop: 1, fontFamily: 'var(--font-mono)' }}>
                        All-Time Val: {formatShareHubCurrency(Math.abs(b.cumHoldAmt))}
                      </div>
                    ) : null}
                    {effectiveDays !== 'all' && (
                      <div style={{ fontSize: 9.5, color: '#94a3b8', marginTop: 1 }}>
                        Session: {isNetPositive ? '+' : ''}{safeFmtInt(b.signedHoldQty)}
                      </div>
                    )}
                  </div>
                  <div style={{ textAlign: 'center' }}>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>Session Net Value</div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: isNetPositive ? '#38bdf8' : '#f43f5e', fontFamily: 'var(--font-mono)' }}>
                      {safeNum(b.netAmt) > 0 ? '+' : ''}{formatShareHubCurrency(b.netAmt)}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>Matched</div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                      {safeFmtInt(b.matchedQty)}
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>Buy Volume</div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#10b981', fontFamily: 'var(--font-mono)' }}>
                      {safeFmtInt(b.buyQty)} <span style={{ fontSize: 11, color: '#10b981' }}>({b.buyMktShare}%)</span>
                    </div>
                  </div>
                  <div style={{ textAlign: 'center' }}>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>Buy Amount</div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#10b981', fontFamily: 'var(--font-mono)' }}>
                      {formatShareHubCurrency(b.buyAmt)}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>Avg Buy Price</div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#10b981', fontFamily: 'var(--font-mono)' }}>
                      {safeNum(b.avgBuy) > 0 ? `Rs. ${safeNum(b.avgBuy).toFixed(2)}` : (b.buyQty > 0 && b.buyAmt > 0 ? `Rs. ${(b.buyAmt / b.buyQty).toFixed(2)}` : '— (No Buys)')}
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>Sell Volume</div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#f43f5e', fontFamily: 'var(--font-mono)' }}>
                      {safeFmtInt(b.sellQty)} <span style={{ fontSize: 11, color: '#f43f5e' }}>({b.sellMktShare}%)</span>
                    </div>
                  </div>
                  <div style={{ textAlign: 'center' }}>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>Sell Amount</div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#f43f5e', fontFamily: 'var(--font-mono)' }}>
                      {formatShareHubCurrency(b.sellAmt)}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>Avg Sell Price</div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#f43f5e', fontFamily: 'var(--font-mono)' }}>
                      {safeNum(b.avgSell) > 0 ? `Rs. ${safeNum(b.avgSell).toFixed(2)}` : (b.sellQty > 0 && b.sellAmt > 0 ? `Rs. ${(b.sellAmt / b.sellQty).toFixed(2)}` : '— (No Sells)')}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── Sub-tab 2: Accumulation & Distribution Concentration + Date-Wise Flow ── */}
      {activeSubTab === 'acc_dist' && (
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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 15, fontWeight: 800, color: '#f8fafc' }}>
                Institutional Accumulation vs Distribution
              </div>
              <SessionDateDropdown
                selectedSessionDate={effectiveDate || ''}
                onSelectDate={dt => handleDateSelect(dt)}
                availableDates={availableDates}
                label="Session:"
                latestLabel={effectiveDays > 1 ? `Multi-Day (${effectiveDays}D)` : (availableDates[0] || 'Latest')}
                compact={true}
              />
            </div>
            {activeDateDisplay && (
              <span style={{ fontSize: 12, fontWeight: 700, color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>
                {activeDateDisplay}
              </span>
            )}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
            <div style={{ padding: 10, borderRadius: 12, background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.2)' }}>
              <div style={{ fontSize: 11, color: '#10b981', fontWeight: 700 }}>Total Buy Volume</div>
              <div style={{ fontSize: 16, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                {totalVolume.toLocaleString()} kitta
              </div>
            </div>
            <div style={{ padding: 10, borderRadius: 12, background: 'rgba(56, 189, 248, 0.08)', border: '1px solid rgba(56, 189, 248, 0.2)' }}>
              <div style={{ fontSize: 11, color: '#38bdf8', fontWeight: 700 }}>
                {effectiveDays === 'all' || effectiveDays === 'ALL' || Number(effectiveDays) >= 300
                  ? `Net Broker Accumulation (${holdingCoverage?.sessionCount ? `${holdingCoverage.sessionCount.toLocaleString()} Sessions` : 'Covered Archive'})`
                  : 'Total Net Held Float'}
              </div>
              <div style={{ fontSize: 16, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                {((effectiveDays === 'all' || effectiveDays === 'ALL' || Number(effectiveDays) >= 300)
                  ? (totalCumulativeHoldingKitta || brokerHoldingTotals?.cumHold || totalHold)
                  : totalHold
                ).toLocaleString()} kitta
              </div>
              {effectiveDays !== 'all' && effectiveDays !== 'ALL' && Number(effectiveDays) < 300 && (
                <div style={{ fontSize: 9.5, color: '#94a3b8', marginTop: 1 }}>
                  Covered Accumulation: +{safeFmtInt(totalCumulativeHoldingKitta || brokerHoldingTotals?.cumHold)} kitta
                </div>
              )}
            </div>
            <div style={{ padding: 10, borderRadius: 12, background: 'rgba(168, 85, 247, 0.08)', border: '1px solid rgba(168, 85, 247, 0.2)' }}>
              <div style={{ fontSize: 11, color: '#c084fc', fontWeight: 700 }}>Market VWAP</div>
              <div style={{ fontSize: 16, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                Rs. {safeNum(activeBrokerData?.vwap || (activeBrokerData?.totalAmount && activeBrokerData?.totalVolume ? +(activeBrokerData.totalAmount / activeBrokerData.totalVolume).toFixed(2) : brokerHoldingTotals?.marketVwap)).toFixed(2)}
              </div>
            </div>
            <div style={{ padding: 10, borderRadius: 12, background: 'rgba(59, 130, 246, 0.08)', border: '1px solid rgba(59, 130, 246, 0.2)' }}>
              <div style={{ fontSize: 11, color: '#60a5fa', fontWeight: 700 }}>Net Buyers Avg Entry</div>
              <div style={{ fontSize: 16, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                {safeNum(brokerHoldingTotals?.weightedAvgBuy) > 0 ? `Rs. ${safeNum(brokerHoldingTotals.weightedAvgBuy).toFixed(2)}` : '—'}
              </div>
            </div>
            <div style={{ padding: 10, borderRadius: 12, background: 'rgba(244, 63, 94, 0.08)', border: '1px solid rgba(244, 63, 94, 0.2)' }}>
              <div style={{ fontSize: 11, color: '#fb7185', fontWeight: 700 }}>Net Sellers Avg Exit</div>
              <div style={{ fontSize: 16, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                {safeNum(brokerHoldingTotals?.weightedAvgSell) > 0 ? `Rs. ${safeNum(brokerHoldingTotals.weightedAvgSell).toFixed(2)}` : '—'}
              </div>
            </div>
            <div style={{ padding: 10, borderRadius: 12, background: 'rgba(245, 158, 11, 0.08)', border: '1px solid rgba(245, 158, 11, 0.2)' }}>
              <div style={{ fontSize: 11, color: '#fbbf24', fontWeight: 700 }}>A/D Signal ({activeBrokerData?.period || (String(effectiveDays).toLowerCase() === 'all' ? 'All-Time' : `${effectiveDays}D`)})</div>
              <div style={{ fontSize: 14.5, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                {(() => {
                  const baseSig = activeBrokerData?.adSignal || 'Neutral';
                  const isThin1D = (effectiveDays === 1 || Number(effectiveDays) === 1 || Boolean(effectiveDate)) && totalAmount > 0 && totalAmount < 6000000;
                  const labelSig = (isThin1D && (baseSig === 'Accumulation' || baseSig === 'Distribution')) ? `Thin Vol — ${baseSig}` : baseSig;
                  const edgeSign = safeNum(activeBrokerData?.adRatio) > 0 ? '+' : (safeNum(activeBrokerData?.adRatio) < 0 ? '-' : '');
                  const rawStr = activeBrokerData?.adStrength ? String(activeBrokerData.adStrength).replace(/^[+-]/, '') : '';
                  return `${labelSig}${rawStr ? ` (Edge ${edgeSign}${rawStr})` : ''}`;
                })()}
              </div>
              {(() => {
                const b3 = safeNum(activeBrokerData?.bcr3BuyPct);
                const s3 = safeNum(activeBrokerData?.scr3SellPct ?? activeBrokerData?.bcr3SellPct);
                const acc5 = (brokerRecords || []).filter(b => safeNum(b.signedHoldQty ?? b.netQty) > 0).sort((a, b) => safeNum(b.signedHoldQty ?? b.netQty) - safeNum(a.signedHoldQty ?? a.netQty)).slice(0, 5).reduce((sum, b) => sum + safeNum(b.signedHoldQty ?? b.netQty), 0);
                const dst5 = (brokerRecords || []).filter(b => safeNum(b.signedHoldQty ?? b.netQty) < 0).sort((a, b) => safeNum(a.signedHoldQty ?? a.netQty) - safeNum(b.signedHoldQty ?? b.netQty)).slice(0, 5).reduce((sum, b) => sum + Math.abs(safeNum(b.signedHoldQty ?? b.netQty)), 0);
                const bal5 = (acc5 + dst5) > 0 ? Math.round((acc5 / (acc5 + dst5)) * 100) : null;
                if (b3 <= 0 && s3 <= 0 && bal5 == null) return null;
                return (
                  <div style={{ fontSize: 10, color: '#cbd5e1', marginTop: 2, fontFamily: 'var(--font-mono)' }}>
                    {b3 > 0 || s3 > 0 ? `Top-3 Conc: ${b3.toFixed(1)}% B vs ${s3.toFixed(1)}% S` : ''}
                    {bal5 != null ? `${(b3 > 0 || s3 > 0) ? ' • ' : ''}Net Bal: ${bal5}% B` : ''}
                  </div>
                );
              })()}
            </div>
          </div>

          {/* Explicit Coverage & Corporate Actions Notice for All-Time / Cumulative Mode */}
          {(effectiveDays === 'all' || effectiveDays === 'ALL' || Number(effectiveDays) >= 300) && (
            <div style={{
              marginTop: 10,
              marginBottom: 12,
              padding: '8px 12px',
              background: 'rgba(56, 189, 248, 0.06)',
              border: '1px solid rgba(56, 189, 248, 0.25)',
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
                <span style={{ color: '#38bdf8', fontWeight: 800 }}>
                  {holdingCoverage?.label || 'Multi-Session Archive'}
                </span>
                <span style={{ marginLeft: 6 }}>
                  • {holdingCoverage?.startDate ? `Pre-${holdingCoverage.startDate} baseline unknown` : 'Pre-archive baseline unknown'} • Unadjusted for splits / bonus shares
                </span>
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 10, color: '#64748b' }}>
                {holdingCoverage?.lastUpdated ? `Updated: ${new Date(holdingCoverage.lastUpdated).toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' })}` : ''}
              </div>
            </div>
          )}

          {/* Top 5 Accumulators vs Top 5 Distributors */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}>
            {/* Accumulators Column */}
            <div style={{
              background: 'rgba(16, 185, 129, 0.05)',
              border: '1px solid rgba(16, 185, 129, 0.2)',
              borderRadius: 12,
              padding: 12
            }}>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: '#10b981', marginBottom: 8, display: 'flex', justifyContent: 'space-between' }}>
                <span>🟢 Top Accumulators (Net Buyers)</span>
                <span>Net Shares</span>
              </div>
              {(() => {
                const accs = (brokerRecords || []).filter(b => (b.signedHoldQty ?? b.netQty ?? 0) > 0).sort((a, b) => (b.signedHoldQty ?? b.netQty) - (a.signedHoldQty ?? a.netQty)).slice(0, 5);
                if (accs.length === 0) return <div style={{ fontSize: 11.5, color: '#94a3b8', padding: '6px 0' }}>No net accumulators recorded for this period.</div>;
                return accs.map((b, idx) => (
                  <div key={b.id || idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 0', borderBottom: idx < accs.length - 1 ? '1px solid rgba(255,255,255,0.04)' : 'none' }}>
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                      <span style={{ fontSize: 12, fontWeight: 800, color: '#ffffff' }}>{formatBrokerDisplay(b.id, b.name)}</span>
                      <span style={{ fontSize: 10, color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>
                        Avg Buy: Rs. {b.avgBuy > 0 ? safeNum(b.avgBuy).toFixed(2) : (b.buyQty > 0 && b.buyAmt > 0 ? (b.buyAmt / b.buyQty).toFixed(2) : '--')} • Turnover: {formatShareHubCurrency(b.buyAmt || 0)}
                      </span>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <span style={{ fontSize: 12.5, fontWeight: 900, color: '#10b981', fontFamily: 'var(--font-mono)' }}>
                        +{Number(b.signedHoldQty ?? b.holdQty ?? b.netQty ?? 0).toLocaleString()}
                      </span>
                    </div>
                  </div>
                ));
              })()}
            </div>

            {/* Distributors Column */}
            <div style={{
              background: 'rgba(244, 63, 94, 0.05)',
              border: '1px solid rgba(244, 63, 94, 0.2)',
              borderRadius: 12,
              padding: 12
            }}>
              <div style={{ fontSize: 12.5, fontWeight: 800, color: '#f43f5e', marginBottom: 8, display: 'flex', justifyContent: 'space-between' }}>
                <span>🔴 Top Distributors (Net Sellers)</span>
                <span>Net Shares</span>
              </div>
              {(() => {
                const dists = (brokerRecords || []).filter(b => (b.signedHoldQty ?? b.netQty ?? 0) < 0).sort((a, b) => (a.signedHoldQty ?? a.netQty) - (b.signedHoldQty ?? b.netQty)).slice(0, 5);
                if (dists.length === 0) return <div style={{ fontSize: 11.5, color: '#94a3b8', padding: '6px 0' }}>No net distributors recorded for this period.</div>;
                return dists.map((b, idx) => (
                  <div key={b.id || idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 0', borderBottom: idx < dists.length - 1 ? '1px solid rgba(255,255,255,0.04)' : 'none' }}>
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                      <span style={{ fontSize: 12, fontWeight: 800, color: '#ffffff' }}>{formatBrokerDisplay(b.id, b.name)}</span>
                      <span style={{ fontSize: 10, color: '#fb7185', fontFamily: 'var(--font-mono)' }}>
                        Avg Sell: Rs. {b.avgSell > 0 ? safeNum(b.avgSell).toFixed(2) : (b.sellQty > 0 && b.sellAmt > 0 ? (b.sellAmt / b.sellQty).toFixed(2) : '--')} • Turnover: {formatShareHubCurrency(b.sellAmt || 0)}
                      </span>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <span style={{ fontSize: 12.5, fontWeight: 900, color: '#f43f5e', fontFamily: 'var(--font-mono)' }}>
                        -{Math.abs(Number(b.signedHoldQty ?? b.holdQty ?? b.netQty ?? 0)).toLocaleString()}
                      </span>
                    </div>
                  </div>
                ));
              })()}
            </div>
          </div>

          {/* Date-Wise Buying & Selling Table inside Acc. & Dist. */}
          {dailyFlowList.length > 0 && (
            <div style={{ marginTop: 4 }}>
              <div style={{ fontSize: 13.5, fontWeight: 800, color: '#e2e8f0', marginBottom: 8 }}>
                Date-Wise Buying & Selling Flow ({dailyFlowList.length} Sessions)
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.1)', color: '#94a3b8', fontSize: 11 }}>
                      <th style={{ padding: '8px 6px', textAlign: 'left' }}>DATE</th>
                      <th style={{ padding: '8px 6px', textAlign: 'right' }}>TRADED QTY</th>
                      <th style={{ padding: '8px 6px', textAlign: 'right' }}>TURNOVER</th>
                      <th style={{ padding: '8px 6px', textAlign: 'right' }}>SESSION VWAP</th>
                      <th style={{ padding: '8px 6px', textAlign: 'left' }}>TOP ACCUMULATOR</th>
                      <th style={{ padding: '8px 6px', textAlign: 'left' }}>TOP DISTRIBUTOR</th>
                      <th style={{ padding: '8px 6px', textAlign: 'center' }}>A/D SIGNAL</th>
                      <th style={{ padding: '8px 6px', textAlign: 'right' }}>NET INST. FLOW</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dailyFlowList.map(df => {
                      const net = (Array.isArray(df.brokers) && df.brokers.length > 0)
                        ? computeCanonicalDailyInstNetFlow(df.brokers)
                        : Number(df.netFlow !== undefined ? df.netFlow : ((df.topAccumulator?.netQty || df.topBuyer?.buyQty || 0) - Math.abs(df.topDistributor?.netQty || df.topDistributor?.sellQty || df.topSeller?.sellQty || 0)));
                      const isSelectedSession = effectiveDate === df.date;
                      const sessionVwap = df.vwap || (df.turnover && df.buyVol ? (df.turnover / df.buyVol).toFixed(2) : null);
                      return (
                        <tr
                          key={df.date}
                          onClick={() => {
                            handleDateSelect(df.date);
                            setTableHoldingView('session');
                          }}
                          style={{
                            borderBottom: '1px solid rgba(255,255,255,0.04)',
                            cursor: 'pointer',
                            background: isSelectedSession ? 'rgba(2, 132, 199, 0.2)' : 'transparent',
                            transition: 'background 0.15s ease'
                          }}
                        >
                          <td style={{ padding: '8px 6px', color: '#38bdf8', fontWeight: 800, fontFamily: 'var(--font-mono)' }}>
                            {df.date} {isSelectedSession && '✓'}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                            {Number(df.buyVol || 0).toLocaleString()}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', color: '#cbd5e1', fontFamily: 'var(--font-mono)' }}>
                            {formatShareHubCurrency(df.turnover || 0)}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', color: '#c084fc', fontFamily: 'var(--font-mono)' }}>
                            {sessionVwap ? `Rs. ${sessionVwap}` : '—'}
                          </td>
                          <td style={{ padding: '8px 6px', color: '#10b981', fontWeight: 700 }}>
                            {(() => {
                              const acc = df.topAccumulator || df.topHolder || df.topBuyer || (Array.isArray(df.brokers) ? [...df.brokers].sort((a,b) => (b.netQty || b.buyQty) - (a.netQty || a.buyQty))[0] : null);
                              const accId = acc?.broker || acc?.brokerId || acc?.id;
                              const accVal = acc ? (acc.netQty != null && acc.netQty !== 0 ? acc.netQty : (acc.buyQty || acc.buyVol || 0)) : 0;
                              return accId ? `#${accId} (+${formatCompactQty(Math.abs(accVal))})` : '—';
                            })()}
                          </td>
                          <td style={{ padding: '8px 6px', color: '#f43f5e', fontWeight: 700 }}>
                            {(() => {
                              const acc = df.topAccumulator || df.topHolder || df.topBuyer || (Array.isArray(df.brokers) ? [...df.brokers].sort((a,b) => (b.netQty || b.buyQty) - (a.netQty || a.buyQty))[0] : null);
                              const accId = String(acc?.broker || acc?.brokerId || acc?.id || '');
                              let dist = df.topDistributor || df.topSeller || (Array.isArray(df.brokers) ? [...df.brokers].sort((a,b) => (a.netQty || a.sellQty) - (b.netQty || b.sellQty))[0] : null);
                              let distId = String(dist?.broker || dist?.brokerId || dist?.id || '');
                              if (accId && distId && accId === distId && Array.isArray(df.brokers)) {
                                const distinctSeller = df.brokers.filter(b => String(b.broker || b.brokerId || b.id) !== accId).sort((a, b) => (b.sellQty || 0) - (a.sellQty || 0))[0];
                                if (distinctSeller) {
                                  dist = distinctSeller;
                                  distId = String(dist.broker || dist.brokerId || dist.id);
                                }
                              }
                              const distVal = dist ? (dist.netQty != null && dist.netQty < 0 ? Math.abs(dist.netQty) : (dist.sellQty || dist.sellVol || Math.abs(dist.netQty || 0))) : 0;
                              return distId ? `#${distId} (-${formatCompactQty(Math.abs(distVal))})` : '—';
                            })()}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                            {(() => {
                              const bcr = Number(df.bcr3BuyPct || 0);
                              const scr = Number(df.scr3SellPct || df.bcr3SellPct || 0);
                              const spread = Number((bcr - scr).toFixed(1));
                              const rawSig = df.adSignal || (spread > 5 ? 'Accumulation' : (spread < -5 ? 'Distribution' : 'Neutral'));
                              const isThinDay = Number(df.turnover || 0) > 0 && Number(df.turnover || 0) < 6000000;
                              const sig = (isThinDay && (rawSig === 'Accumulation' || rawSig === 'Distribution')) ? `Thin ${rawSig.slice(0, 5)}.` : rawSig;
                              const isAcc = rawSig === 'Accumulation';
                              const isDist = rawSig === 'Distribution';
                              const bg = isAcc ? 'rgba(16, 185, 129, 0.15)' : isDist ? 'rgba(244, 63, 94, 0.15)' : 'rgba(245, 158, 11, 0.15)';
                              const border = isAcc ? 'rgba(16, 185, 129, 0.3)' : isDist ? 'rgba(244, 63, 94, 0.3)' : 'rgba(245, 158, 11, 0.3)';
                              const textCol = isAcc ? '#10b981' : isDist ? '#f43f5e' : '#fbbf24';
                              return (
                                <span
                                  title={`Top-3 Buy Concentration: ${bcr}% vs Top-3 Sell Concentration: ${scr}% (Spread: ${spread > 0 ? '+' : ''}${spread}%)`}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 4,
                                    padding: '2px 8px',
                                    borderRadius: 9999,
                                    background: bg,
                                    border: `1px solid ${border}`,
                                    color: textCol,
                                    fontSize: 11,
                                    fontWeight: 800
                                  }}
                                >
                                  <span>{isAcc ? '🟢' : isDist ? '🔴' : '🟡'}</span>
                                  <span>{sig}</span>
                                  {(bcr > 0 || scr > 0) && (
                                    <span style={{ fontFamily: 'var(--font-mono)', opacity: 0.9 }}>
                                      (Δ{spread > 0 ? '+' : ''}{spread}%)
                                    </span>
                                  )}
                                </span>
                              );
                            })()}
                          </td>
                          <td style={{ padding: '8px 6px', textAlign: 'right', fontWeight: 800, color: net > 0 ? '#10b981' : net < 0 ? '#f43f5e' : '#94a3b8', fontFamily: 'var(--font-mono)' }}>
                            {net > 0 ? `+${net.toLocaleString()} sh` : net < 0 ? `${net.toLocaleString()} sh` : '0 sh'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Sub-tab 3: Zero Sum Floorsheet (Free & Unlocked!) ── */}
      {activeSubTab === 'zero_sum' && (
        <div style={{
          background: '#111827',
          border: '1px solid rgba(16, 185, 129, 0.3)',
          borderRadius: 16,
          padding: '16px 18px',
          boxShadow: '0 2px 8px rgba(0,0,0,0.3)'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <ShieldCheck style={{ width: 18, height: 18, color: '#10b981' }} />
              <span style={{ fontSize: 15, fontWeight: 900, color: '#ffffff' }}>
                Zero Sum Conservation Floorsheet
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <SessionDateDropdown
                selectedSessionDate={effectiveDate || ''}
                onSelectDate={dt => handleDateSelect(dt)}
                availableDates={availableDates}
                label="Session:"
                latestLabel={effectiveDays > 1 ? `Multi-Day (${effectiveDays}D)` : (availableDates[0] || 'Latest')}
                compact={true}
              />
              {/* Unit Toggle: Amount vs Qty */}
              <div style={{ display: 'flex', background: 'rgba(255,255,255,0.06)', borderRadius: 8, padding: 2 }}>
                <button
                  type="button"
                  onClick={() => setZeroSumUnit('amount')}
                  style={{
                    padding: '3px 8px',
                    borderRadius: 6,
                    border: 'none',
                    fontSize: 11,
                    fontWeight: 800,
                    cursor: 'pointer',
                    background: zeroSumUnit === 'amount' ? '#0284c7' : 'transparent',
                    color: zeroSumUnit === 'amount' ? '#ffffff' : '#94a3b8'
                  }}
                >
                  Amount (Rs.)
                </button>
                <button
                  type="button"
                  onClick={() => setZeroSumUnit('qty')}
                  style={{
                    padding: '3px 8px',
                    borderRadius: 6,
                    border: 'none',
                    fontSize: 11,
                    fontWeight: 800,
                    cursor: 'pointer',
                    background: zeroSumUnit === 'qty' ? '#0284c7' : 'transparent',
                    color: zeroSumUnit === 'qty' ? '#ffffff' : '#94a3b8'
                  }}
                >
                  Quantity (Kitta)
                </button>
              </div>

              {activeDateDisplay && (
                <span style={{ fontSize: 11.5, color: '#38bdf8', fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
                  {activeDateDisplay}
                </span>
              )}
              <span style={{ fontSize: 11, fontWeight: 800, padding: '2px 8px', borderRadius: 8, background: 'rgba(16, 185, 129, 0.2)', color: '#10b981' }}>
                Full Access Unlocked
              </span>
            </div>
          </div>

          <div style={{ fontSize: 12.5, color: '#cbd5e1', lineHeight: 1.5, marginBottom: 14 }}>
            In NEPSE secondary trading, every buy share has an exact matching sell share (∑ Buy = ∑ Sell).
            Zero Sum Floorsheet isolates net institutional capital inflow:
          </div>

          {(() => {
            const { rows: zsRows, hiddenCount, totals: zsTotals } = buildZeroSumRows(brokerRecords, zeroSumShowAll);
            const hasRawFloorsheet = Boolean(
              (Array.isArray(floorsheetData?.rows) && floorsheetData.rows.length > 0) ||
              (Array.isArray(floorsheetData) && floorsheetData.length > 0) ||
              zsTotals.matchedQty > 0
            );
            return (
              <>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', minWidth: 540, borderCollapse: 'collapse', fontSize: 12.5, textAlign: 'left' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.1)', color: '#94a3b8', fontSize: 11 }}>
                        <th style={{ padding: '8px 6px' }}>BROKER</th>
                        <th style={{ padding: '8px 6px', textAlign: 'right' }}>BUY {zeroSumUnit === 'amount' ? '(RS.)' : '(KITTA)'}</th>
                        <th style={{ padding: '8px 6px', textAlign: 'right' }}>SELL {zeroSumUnit === 'amount' ? '(RS.)' : '(KITTA)'}</th>
                        <th title="Same-broker self-matched trades (Buyer === Seller). Shows '—' when tick-level floorsheet is unavailable." style={{ padding: '8px 6px', textAlign: 'right' }}>SELF-MATCH</th>
                        <th style={{ padding: '8px 6px', textAlign: 'right' }}>NET FLOW {zeroSumUnit === 'amount' ? '(RS.)' : '(KITTA)'}</th>
                        <th style={{ padding: '8px 6px', textAlign: 'right' }}>STATUS</th>
                      </tr>
                    </thead>
                    <tbody>
                      {zsRows.map((b, idx) => {
                        const netQty = safeNum(b.buyQty) - safeNum(b.sellQty);
                        const isNetBuy = zeroSumUnit === 'amount' ? (safeNum(b.netAmt) >= 0) : (netQty >= 0);
                        const buyDisplay = zeroSumUnit === 'amount' ? formatShareHubCurrency(b.buyAmt) : safeFmtInt(b.buyQty);
                        const sellDisplay = zeroSumUnit === 'amount' ? formatShareHubCurrency(b.sellAmt) : safeFmtInt(b.sellQty);
                        const matchedDisplay = !hasRawFloorsheet
                          ? '—'
                          : (zeroSumUnit === 'amount'
                              ? formatShareHubCurrency(b.matchedAmt || (safeNum(b.matchedQty) * (safeNum(b.avgBuy) || ltp || 100)))
                              : safeFmtInt(b.matchedQty));
                        const netDisplay = zeroSumUnit === 'amount'
                          ? ((safeNum(b.netAmt) >= 0 ? '+' : '') + formatShareHubCurrency(b.netAmt))
                          : ((netQty >= 0 ? '+' : '') + safeFmtInt(netQty));

                        return (
                          <tr key={b.id || idx} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                            <td style={{ padding: '8px 6px', color: '#ffffff', fontWeight: 600 }}>
                              {formatBrokerDisplay(b.id, b.name)}
                            </td>
                            <td style={{ padding: '8px 6px', textAlign: 'right', color: '#10b981', fontFamily: 'var(--font-mono)' }}>
                              {buyDisplay}
                            </td>
                            <td style={{ padding: '8px 6px', textAlign: 'right', color: '#f43f5e', fontFamily: 'var(--font-mono)' }}>
                              {sellDisplay}
                            </td>
                            <td style={{ padding: '8px 6px', textAlign: 'right', color: '#94a3b8', fontFamily: 'var(--font-mono)' }}>
                              {matchedDisplay}
                            </td>
                            <td style={{ padding: '8px 6px', textAlign: 'right', fontWeight: 800, color: isNetBuy ? '#10b981' : '#f43f5e', fontFamily: 'var(--font-mono)' }}>
                              {netDisplay}
                            </td>
                            <td style={{ padding: '8px 6px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                              <span style={{
                                fontSize: 10, fontWeight: 800, padding: '2px 7px', borderRadius: 6,
                                display: 'inline-block',
                                whiteSpace: 'nowrap',
                                background: isNetBuy ? 'rgba(16, 185, 129, 0.15)' : 'rgba(244, 63, 94, 0.15)',
                                color: isNetBuy ? '#10b981' : '#f43f5e'
                              }}>
                                {isNetBuy ? 'NET BUY' : 'NET SELL'}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr style={{ borderTop: '2px solid rgba(16, 185, 129, 0.45)', background: 'rgba(15, 23, 42, 0.92)', fontWeight: 800 }}>
                        <td style={{ padding: '10px 6px', color: '#10b981' }}>
                          TOTAL (All {zsTotals.brokerCount} Brokers — Zero-Sum Proof)
                        </td>
                        <td style={{ padding: '10px 6px', textAlign: 'right', color: '#10b981', fontFamily: 'var(--font-mono)' }}>
                          {zeroSumUnit === 'amount' ? formatShareHubCurrency(zsTotals.buyAmt) : safeFmtInt(zsTotals.buyQty)}
                        </td>
                        <td style={{ padding: '10px 6px', textAlign: 'right', color: '#f43f5e', fontFamily: 'var(--font-mono)' }}>
                          {zeroSumUnit === 'amount' ? formatShareHubCurrency(zsTotals.sellAmt) : safeFmtInt(zsTotals.sellQty)}
                        </td>
                        <td style={{ padding: '10px 6px', textAlign: 'right', color: '#94a3b8', fontFamily: 'var(--font-mono)' }}>
                          {!hasRawFloorsheet ? '—' : (zeroSumUnit === 'amount' ? formatShareHubCurrency(zsTotals.matchedAmt) : safeFmtInt(zsTotals.matchedQty))}
                        </td>
                        <td style={{ padding: '10px 6px', textAlign: 'right', color: '#38bdf8', fontFamily: 'var(--font-mono)' }}>
                          {zeroSumUnit === 'amount' ? formatShareHubCurrency(Math.abs(zsTotals.netAmt) < 1 ? 0 : zsTotals.netAmt) : safeFmtInt(zsTotals.netQty)}
                        </td>
                        <td style={{ padding: '10px 6px', textAlign: 'right', color: '#10b981', fontSize: 10, whiteSpace: 'nowrap' }}>
                          {zsTotals.netQty === 0 ? '✓ BALANCED' : '∑ PARTIAL'}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                {hiddenCount > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 10, gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 11, color: '#94a3b8' }}>
                      Showing Top 15 Net Buyers &amp; Top 15 Net Sellers ({hiddenCount} mid-tier brokers hidden; Totals include all {zsTotals.brokerCount} brokers).
                    </span>
                    <button
                      type="button"
                      onClick={() => setZeroSumShowAll(true)}
                      style={{
                        padding: '5px 10px',
                        borderRadius: 7,
                        border: '1px solid rgba(56, 189, 248, 0.4)',
                        background: 'rgba(2, 132, 199, 0.2)',
                        color: '#38bdf8',
                        fontSize: 11,
                        fontWeight: 800,
                        cursor: 'pointer'
                      }}
                    >
                      Show All {zsTotals.brokerCount} Brokers
                    </button>
                  </div>
                )}
                {zeroSumShowAll && zsTotals.brokerCount > 30 && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}>
                    <button
                      type="button"
                      onClick={() => setZeroSumShowAll(false)}
                      style={{
                        padding: '5px 10px',
                        borderRadius: 7,
                        border: '1px solid rgba(148, 163, 184, 0.35)',
                        background: 'rgba(255,255,255,0.05)',
                        color: '#cbd5e1',
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer'
                      }}
                    >
                      Collapse to Top 15 Buyers / Top 15 Sellers
                    </button>
                  </div>
                )}
              </>
            );
          })()}
        </div>
      )}
    </div>
  );
}

export class StockBrokerAnalysisErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, info) {
    console.error('[StockBrokerAnalysisTab] Caught render exception:', error, info);
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && (prevProps.symbol !== this.props.symbol || prevProps.selectedDays !== this.props.selectedDays || prevProps.selectedDate !== this.props.selectedDate)) {
      this.setState({ hasError: false, error: null });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          background: '#111827',
          border: '1px solid rgba(245, 158, 11, 0.4)',
          borderRadius: 16,
          padding: 16,
          color: '#e2e8f0',
          textAlign: 'center'
        }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: '#f59e0b', marginBottom: 6 }}>
            ⚠️ Broker Flow Telemetry Recovery Mode
          </div>
          <p style={{ fontSize: 12, color: '#94a3b8', marginBottom: 12 }}>
            A temporary microstructure aggregation mismatch occurred ({this.state.error?.message || 'Incomplete broker data'}).
          </p>
          <button
            type="button"
            onClick={() => this.setState({ hasError: false, error: null })}
            style={{
              padding: '6px 14px',
              borderRadius: 8,
              border: 'none',
              background: '#0284c7',
              color: '#ffffff',
              fontSize: 12,
              fontWeight: 800,
              cursor: 'pointer'
            }}
          >
            Retry Broker Flow
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function StockBrokerAnalysisTab(props) {
  return (
    <StockBrokerAnalysisErrorBoundary symbol={props.symbol} selectedDays={props.selectedDays} selectedDate={props.selectedDate}>
      <StockBrokerAnalysisTabInner {...props} />
    </StockBrokerAnalysisErrorBoundary>
  );
}
