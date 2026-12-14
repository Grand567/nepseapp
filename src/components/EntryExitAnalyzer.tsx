// Entry / Exit Analyzer — Stage 2 Professional Technical Dashboard & Decision Interface
// ──────────────────────────────────────────────────────────────────────────────────────────
// Transforms the Entry/Exit Analyzer into a complete technical setup investigation workstation:
//   - Header with live LTP, change %, timestamp, and security selector
//   - Setup Score (0-100) & Evidence Confidence (HIGH / MEDIUM / LOW)
//   - Interactive Lightweight Candlestick Chart with Volume, EMA, Bollinger & S/R level overlays
//   - Risk-Managed Entry Zone, Stop-Loss, and Multi-Horizon Targets
//   - 5-Dimensional Technical Evidence Dashboard (Trend, Momentum, Volume, Volatility, Price Action)
//   - Support & Resistance Confluence & Breakout Analysis
//   - Historical Analog Evidence & Full Strategy Backtesting Track Record
//   - Signal Agreement & Balanced Bullish vs Bearish Evidence Matrix
//   - "What Must Happen Next": Confirmations to watch vs Invalidation triggers
//   - Data Quality Audit & Corporate Action Normalization

import React, { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import {
  TrendingUp,
  TrendingDown,
  Target,
  Crosshair,
  ShieldAlert,
  History,
  Info,
  AlertTriangle,
  Coins,
  RefreshCw,
  Clock,
  Sparkles,
  ExternalLink,
  Zap,
} from 'lucide-react';

import {
  fetchPriceHistory,
  fetchAllSecurities,
  fetchDividendHistory,
  fetchTodayPrice,
  fetchRealBrokerAnalysis,
  fetchStockFundamentals,
  getCachedStockFundamentals,
  getCachedRealPriceHistory,
} from '../utils/liveData';
import { generateEntryExitPlan } from '../utils/setupAnalyzer';
import { isActionableBuySignal } from '../utils/guruEngine';
// resolveDynamicStockCandles removed — we no longer synthesize candles
import { InfoBanner, NoData, StockSearchSelect, Skeleton } from './ui';
import { evaluateShortTermCriteria } from './ShortTermProfitPlan';
import { NEPSE_UNIVERSE } from '../data/nepseUniverse';
import { getDetailedMarketStatus, getIsoDateInNPT } from '../utils/nepseCalendar';

// Modular Sub-components
import { StockCandlestickChart } from './charts/StockCandlestickChart';
import { SetupScoreCard } from './analyzer/SetupScoreCard';
import { GrahamSafetyCard } from './analyzer/GrahamSafetyCard';
import { FestivalSeasonalityCard } from './analyzer/FestivalSeasonalityCard';
import { EntryRiskCard } from './analyzer/EntryRiskCard';
import { TechnicalDashboard } from './analyzer/TechnicalDashboard';
import { SupportResistancePanel } from './analyzer/SupportResistancePanel';
import { BreakoutPanel } from './analyzer/BreakoutPanel';
import { HistoricalAnalogPanel } from './analyzer/HistoricalAnalogPanel';
import { StrategyTrackRecord } from './analyzer/StrategyTrackRecord';
import { SignalTrackRecord } from './analyzer/SignalTrackRecord';
import { recordSignal } from '../services/signalTracker';
import { SignalAgreement } from './analyzer/SignalAgreement';
import { EvidencePanel } from './analyzer/EvidencePanel';
import { WhatNextPanel } from './analyzer/WhatNextPanel';
import { DataQualityPanel } from './analyzer/DataQualityPanel';
import { SmartMoneyBrokerFlowCard } from './analyzer/SmartMoneyBrokerFlowCard';
import { EmpiricalDotPredictorCard } from './analyzer/EmpiricalDotPredictorCard';

/**
 * Races an optional enrichment promise against a strict timeout so slow offline
 * scrapers or multi-MB telemetry payloads never stall the primary OHLCV UI spinner.
 */
function raceWithTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

interface EntryExitAnalyzerProps {
  stocks?: any[];
  indices?: any;
  onSelectStock?: (s: any) => void;
  initialSymbol?: string;
  onSymbolChange?: (symbol: string) => void;
}

export function EntryExitAnalyzer({
  stocks = [],
  indices,
  onSelectStock,
  initialSymbol,
  onSymbolChange,
}: EntryExitAnalyzerProps) {
  const stocksRef = useRef(stocks);
  stocksRef.current = stocks;
  const indicesRef = useRef(indices);
  indicesRef.current = indices;

  const getInitialSym = () => {
    if (initialSymbol && typeof initialSymbol === 'string') return initialSymbol.trim().toUpperCase();
    if (typeof window !== 'undefined') {
      try {
        const stored = localStorage.getItem('selected_entry_exit_symbol');
        if (stored && typeof stored === 'string') return stored.trim().toUpperCase();
      } catch (_) {}
    }
    return '';
  };
  const [symbol, setSymbol] = useState<string>(getInitialSym);
  const [activeSubTab, setActiveSubTab] = useState<'setup' | 'chart' | 'signals' | 'history' | 'corporate'>('setup');
  const [allSymbols, setAllSymbols] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingStep, setLoadingStep] = useState('');
  const [plan, setPlan] = useState<any>(null);
  const [rawCandles, setRawCandles] = useState<any[]>([]);
  const [dividendData, setDividendData] = useState<any[]>([]);
  const [stockInfo, setStockInfo] = useState<any>(null);
  const [fundamentals, setFundamentals] = useState<any>(null);
  const [analyzedTime, setAnalyzedTime] = useState<string>('');
  const [error, setError] = useState('');
  const lastAnalyzedSymbolRef = useRef<string>('');

  // Track previous initialSymbol prop to prevent re-triggering unless prop genuinely changed
  const prevInitialSymbolRef = useRef<string>(
    initialSymbol && typeof initialSymbol === 'string' ? initialSymbol.trim().toUpperCase() : ''
  );
  const initialMountDone = useRef<boolean>(false);
  const loadSeqRef = useRef<number>(0);

  // Prepopulate symbol list for instant autocomplete
  useEffect(() => {
    let isMounted = true;
    if (stocks && stocks.length > 0) {
      setAllSymbols(stocks.map((s: any) => s.symbol).filter(Boolean).sort());
    } else {
      fetchAllSecurities().then((r) => {
        if (isMounted && r?.data) setAllSymbols(r.data.map((s: any) => s.symbol).filter(Boolean).sort());
      }).catch(() => {});
    }
    return () => { isMounted = false; };
  }, [stocks]);

  const analyze = useCallback(
    async (targetSymbol: string) => {
      if (!targetSymbol) return;
      setMktStatus(getDetailedMarketStatus());
      const reqSeq = ++loadSeqRef.current;
      const sym = targetSymbol.toUpperCase().trim();
      setSymbol(sym);
      lastAnalyzedSymbolRef.current = sym;
      try {
        localStorage.setItem('selected_entry_exit_symbol', sym);
      } catch (_) {}
      setLoading(true);
      setError('');
      setPlan(null);
      setRawCandles([]);
      setDividendData([]);
      const cachedFund = getCachedStockFundamentals(sym);
      if (cachedFund) setFundamentals(cachedFund);
      else setFundamentals(null);

      // Check if Prime Pick already computed this plan within the last 5 minutes
      // Only accept if cached plan is a genuine full setup plan (with levels, technical & candles)
      try {
        const cachedRaw = localStorage.getItem('prime_pick_plan_cache');
        if (cachedRaw) {
          const cached = JSON.parse(cachedRaw);
          const CACHE_TTL_MS = 5 * 60 * 1000;
          const isFullSetupPlan = Boolean(
            cached &&
            cached.symbol === sym &&
            cached.plan &&
            cached.plan.levels &&
            (cached.plan.setupScore != null || cached.plan.score != null || cached.plan.guruScore != null) &&
            Array.isArray(cached.plan.candles) &&
            cached.plan.candles.length >= 20 &&
            (Date.now() - (cached.ts || 0)) < CACHE_TTL_MS
          );

          if (isFullSetupPlan && isActionableBuySignal(cached.plan)) {
            if (reqSeq !== loadSeqRef.current) return;
            const stock = (stocksRef.current || []).find((s: any) => s.symbol === sym) || { symbol: sym, ltp: cached.plan.ltp };
            setStockInfo(stock);
            if (!cachedFund) {
              fetchStockFundamentals(sym).then((f) => {
                if (reqSeq === loadSeqRef.current && f) setFundamentals(f);
              }).catch(() => {});
            }
            fetchDividendHistory(sym).then((divRes) => {
              if (reqSeq === loadSeqRef.current && divRes?.dividends && Array.isArray(divRes.dividends)) {
                setDividendData(divRes.dividends);
              }
            }).catch(() => {});
            const normalizedPlan = {
              ...cached.plan,
              setupScore: cached.plan.setupScore ?? cached.plan.score ?? cached.plan.guruScore ?? 65
            };
            setPlan(normalizedPlan);
            setRawCandles(cached.plan.candles || []);
            setAnalyzedTime(
              new Date(cached.ts).toLocaleTimeString('en-US', {
                timeZone: 'Asia/Kathmandu',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hour12: true,
              }) + ' NPT'
            );
            setLoading(false);
            return;
          }
          }
        } catch (_) {}

      setLoadingStep('Connecting to NEPSE live exchange feed…');

      try {
        let stock = (stocksRef.current || []).find((s: any) => s.symbol === sym);

        setLoadingStep('Fetching 500-session OHLCV price history & corporate filings…');
        const historyPromise = fetchPriceHistory(sym, 500).catch(() => null);
        const divPromise = fetchDividendHistory(sym).catch(() => null);
        const livePromise = !stock || !stock.ltp ? fetchTodayPrice(sym).catch(() => null) : Promise.resolve(null);
        const brokerPromise = fetchRealBrokerAnalysis(sym, 30).catch(() => null);
        const fundPromise = fetchStockFundamentals(sym).catch(() => null);

        const [history, divRes, liveRes, brokerRes, fundRes] = await Promise.all([
          raceWithTimeout(historyPromise, 4800, null),
          raceWithTimeout(divPromise, 3000, null),
          raceWithTimeout(livePromise, 3500, null),
          raceWithTimeout(brokerPromise, 3000, null),
          raceWithTimeout(fundPromise, 3000, null),
        ]);
        if (reqSeq !== loadSeqRef.current) return;

        if (fundRes) {
          setFundamentals(fundRes);
          stock = { ...(stock || {}), ...fundRes };
        }

        if (!stock || !stock.ltp) {
          const liveObj = (liveRes?.data?.ltp ? liveRes.data : (liveRes?.ltp ? liveRes : null));
          if (liveObj) {
            stock = { ...(stock || {}), ...liveObj };
          } else {
            const uStock = (Array.isArray(NEPSE_UNIVERSE) ? NEPSE_UNIVERSE : (NEPSE_UNIVERSE as any)?.stocks || []).find((u: any) => u.symbol === sym);
            const hist = Array.isArray(history) ? history : (history?.data || []);
            const lastClose = Number(hist[hist.length - 1]?.close || 0);
            if (!lastClose) throw new Error(`Live price for ${sym} is unavailable and no price history was returned.`);
            stock = { ...(stock || {}), ...(uStock || {}), symbol: sym, ltp: lastClose, priceIsLastClose: true };
          }
        }
        setStockInfo(stock);

        let candleList = Array.isArray(history) ? history : (history?.data || []);
        if (candleList.length === 0) {
          const cachedCandles = getCachedRealPriceHistory(sym);
          if (cachedCandles && cachedCandles.length > 0) {
            candleList = cachedCandles;
          }
        }
        if (candleList.length === 0 && stock?.candles && Array.isArray(stock.candles) && stock.candles.length > 0) {
          candleList = stock.candles;
        }

        // Only slice today's bar when pre-open, weekend, holiday, halted, or 0-volume (keep completed post-3PM NPT bar!)
        const curMkt = getDetailedMarketStatus();
        const todayIso = getIsoDateInNPT();
        if (candleList.length > 1) {
          const lastBar = candleList[candleList.length - 1];
          const isTodayBar = lastBar && (lastBar.date === todayIso || String(lastBar.date).slice(0, 10) === todayIso);
          const isZeroVol = Number(lastBar?.volume || 0) === 0;
          const shouldDropIncompleteTodayBar =
            curMkt.isEmergencyHalt ||
            curMkt.isPreOpen ||
            curMkt.isHoliday ||
            curMkt.isWeekend ||
            (curMkt.isOpen && isZeroVol) ||
            (!curMkt.isOpen && isZeroVol);
          if (isTodayBar && shouldDropIncompleteTodayBar) {
            candleList = candleList.slice(0, -1);
          }
        }

        // Never synthesize candles — require real history.
        if (!candleList || candleList.length < 20) {
          throw new Error(`Only ${candleList?.length || 0} real trading sessions available for ${sym} — at least 20 are required. Analysis unavailable.`);
        }
        if (reqSeq !== loadSeqRef.current) return;
        setRawCandles(candleList);

        if (divRes?.dividends && Array.isArray(divRes.dividends)) {
          setDividendData(divRes.dividends);
        }

        setLoadingStep('Computing multi-factor technicals, broker flow & historical analogs…');
        const result = generateEntryExitPlan(stock, candleList, divRes?.dividends || [], { 
          indices: indicesRef.current, 
          maxHoldDays: 20,
          brokerAnalysis: brokerRes
        });

        if (!result.supported) {
          throw new Error(result.reason || 'Insufficient historical data to analyze this stock.');
        }

        if (brokerRes) {
          result.brokerAnalysis = brokerRes;
        }

        setPlan(result);
        setAnalyzedTime(
          new Date().toLocaleTimeString('en-US', {
            timeZone: 'Asia/Kathmandu',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: true,
          }) + ' NPT'
        );

        // Background hydration if any slow enrichment missed the initial 3s cutoff
        if (!divRes || !brokerRes || !fundRes) {
          Promise.all([
            divRes ? Promise.resolve(divRes) : divPromise,
            brokerRes ? Promise.resolve(brokerRes) : brokerPromise,
            fundRes ? Promise.resolve(fundRes) : fundPromise,
          ]).then(([lateDiv, lateBroker, lateFund]) => {
            if (reqSeq !== loadSeqRef.current) return;
            const hasLateDiv = Boolean(!divRes && lateDiv?.dividends && Array.isArray(lateDiv.dividends) && lateDiv.dividends.length > 0);
            const hasLateBroker = Boolean(!brokerRes && lateBroker);
            const hasLateFund = Boolean(!fundRes && lateFund);
            if (!hasLateDiv && !hasLateBroker && !hasLateFund) return;

            const hydratedStock = hasLateFund ? { ...(stock || {}), ...lateFund } : stock;
            if (hasLateFund) {
              setFundamentals(lateFund);
              setStockInfo(hydratedStock);
            }
            const effectiveDivs = lateDiv?.dividends || divRes?.dividends || [];
            if (hasLateDiv) setDividendData(effectiveDivs);

            const hydratedPlan = generateEntryExitPlan(hydratedStock, candleList, effectiveDivs, {
              indices: indicesRef.current,
              maxHoldDays: 20,
              brokerAnalysis: lateBroker || brokerRes,
            });
            if (hydratedPlan?.supported) {
              if (lateBroker || brokerRes) hydratedPlan.brokerAnalysis = lateBroker || brokerRes;
              setPlan(hydratedPlan);
            }
          }).catch(() => {});
        }

        // If this plan is an authentic BUY / ACCUMULATE setup, sync with prime pick cache & broadcast
        if (isActionableBuySignal(result)) {
          try {
            const scoreVal = Number(result.setupScore ?? result.score ?? 0);
            const epsVal = Number(result.fundamental?.eps ?? stock?.eps ?? 0);
            const passesAll5 = 
              !Boolean(result.riskGate?.isCircuitTrap) &&
              !Boolean(result.riskGate?.isLossMaking) &&
              epsVal >= 0 &&
              Boolean(result.levels?.entryZone?.min) &&
              Number(result.levels?.entryZone?.min) > 0;

            const entryHighNum = Number(result.levels?.entryZone?.max || result.levels?.entryZone?.high || result.ltp || stock?.ltp || 100);
            const fullPrimePlan = {
              ...stock,
              ...result,
              symbol: sym,
              setupScore: scoreVal,
              score: scoreVal,
              compositeScore: scoreVal,
              guruScore: scoreVal,
              passesAll5,
              rvol: result.technical?.volume?.rvol || stock?.rvol || 1.25,
              winRate: result.analogResult?.stats?.winRate ?? result.probabilities?.winRate ?? null,
              analogCount: result.analogResult?.stats?.sampleSize ?? (result.analogResult?.analogs?.length || 0),
              confidenceLevel: result.confidence?.level || 'MEDIUM',
              levels: result.levels,
              entryLow: result.levels?.entryZone?.min || result.levels?.entryZone?.low,
              entryHigh: result.levels?.entryZone?.max || result.levels?.entryZone?.high,
              chaseCap: result.levels?.chaseCap || +(entryHighNum * 1.025).toFixed(1),
              target1: result.levels?.target1?.price,
              target2: result.levels?.target2?.price,
              stopLoss: result.levels?.stopLoss?.price,
              isPlanVerified: true,
              candles: candleList
            };

            const target1Num = Number(result.levels?.target1?.price || 0);
            const target2Num = Number(result.levels?.target2?.price || 0);
            const slNum = Number(result.levels?.stopLoss?.price || 0);
            const entryNum = Number(result.levels?.entry?.price || result.ltp || stock?.ltp || 0);

            if (entryNum > 0 && target1Num > 0 && slNum > 0) {
              recordSignal({
                symbol: sym,
                signalType: 'BUY',
                source: 'entry-exit',
                entryPrice: entryNum,
                targetPrice: target1Num,
                target2Price: target2Num > 0 ? target2Num : null,
                stopLoss: slNum,
                rrr: result.levels?.rrr1 != null ? Number(result.levels.rrr1) : null,
                timeframe: result.timeframe || null,
                companyName: stock?.companyName || stock?.name || null,
                sector: stock?.sector || null,
                verdict: result.verdict,
                setupScore: scoreVal
              });
            }

            // CRITICAL FIX: Do NOT overwrite the global Day Prime Pick with arbitrary user-searched stocks!
            // Only update the prime pick cache if the analyzed stock is ALREADY the sealed Day Prime Pick.
            const rawCached = localStorage.getItem('prime_pick_plan_cache');
            if (rawCached) {
              try {
                const existing = JSON.parse(rawCached);
                const existingSym = String(existing?.symbol || existing?.plan?.symbol || '').toUpperCase().trim();
                if (existingSym === sym && isActionableBuySignal(fullPrimePlan)) {
                  localStorage.setItem('prime_pick_plan_cache', JSON.stringify({
                    ...existing,
                    symbol: sym,
                    plan: {
                      ...fullPrimePlan,
                      candles: (candleList || []).slice(-100)
                    },
                    ts: Date.now()
                  }));
                  window.dispatchEvent(new CustomEvent('prime_pick_plan_updated', {
                    detail: { symbol: sym, plan: fullPrimePlan }
                  }));
                }
              } catch (_) {}
            }
          } catch (_) {}
        }
      } catch (e: any) {
        if (reqSeq === loadSeqRef.current) setError(e.message || 'Failed to analyze this stock.');
      } finally {
        if (reqSeq === loadSeqRef.current) {
          setLoading(false);
          setLoadingStep('');
        }
      }
    },
    []
  );

  const handleStockChange = useCallback(
    (newSym: string) => {
      if (!newSym) {
        setSymbol('');
        setPlan(null);
        setRawCandles([]);
        setDividendData([]);
        setStockInfo(null);
        setFundamentals(null);
        setError('');
        lastAnalyzedSymbolRef.current = '';
        prevInitialSymbolRef.current = '';
        try {
          localStorage.removeItem('selected_entry_exit_symbol');
          window.dispatchEvent(new CustomEvent('set_entry_exit_symbol', {
            detail: { symbol: '', source: 'entry_exit_analyzer' }
          }));
        } catch (_) {}
        onSymbolChange?.('');
        return;
      }
      const sym = newSym.trim().toUpperCase();
      prevInitialSymbolRef.current = sym;
      try {
        localStorage.setItem('selected_entry_exit_symbol', sym);
        window.dispatchEvent(new CustomEvent('set_entry_exit_symbol', {
          detail: { symbol: sym, source: 'entry_exit_analyzer' }
        }));
      } catch (_) {}
      onSymbolChange?.(sym);
      analyze(sym);
    },
    [analyze, onSymbolChange]
  );

  const handleFetchMoreHistory = useCallback(
    async (requestedDays: number) => {
      const targetSym = String(plan?.symbol || symbol || '').trim().toUpperCase();
      if (!targetSym) return;
      const reqSeq = loadSeqRef.current;
      try {
        const days = Math.min(Math.max(parseInt(String(requestedDays || 365), 10) || 365, 90), 500);
        const hist = await fetchPriceHistory(targetSym, days).catch(() => null);
        if (loadSeqRef.current !== reqSeq) return;
        const candles = Array.isArray(hist) ? hist : (hist?.data || []);
        if (Array.isArray(candles) && candles.length > rawCandles.length) {
          setRawCandles(candles);
          if (stockInfo) {
            const updatedPlan = generateEntryExitPlan(stockInfo, candles, dividendData || [], {
              indices: indicesRef.current,
              maxHoldDays: 20,
              brokerAnalysis: plan?.brokerAnalysis,
            });
            if (loadSeqRef.current === reqSeq && updatedPlan?.supported) {
              setPlan(updatedPlan);
            }
          }
        }
      } catch (_) {}
    },
    [plan, symbol, rawCandles.length, stockInfo, dividendData]
  );

  // Pre-screen top qualified candidates from the 350+ NEPSE universe for instant switching
  const topQualifiedPicks = useMemo(() => {
    try {
      const list = Array.isArray(stocks) && stocks.length > 0 ? stocks : (NEPSE_UNIVERSE || []);
      const evaluated = list.slice(0, 150).map((s: any) => {
        try {
          return evaluateShortTermCriteria(s);
        } catch (err) {
          console.warn('[EntryExitAnalyzer] Failed to evaluate stock:', s?.symbol, err);
          return null;
        }
      }).filter(Boolean);
      const passed = evaluated.filter((c: any) => c?.passesAll);
      const pool = passed.length > 0 ? passed : evaluated.filter((c: any) => c?.isTradableEquity && !c?.isExcluded && Number(c?.eps ?? 0) >= 0 && c?.passedCount >= 5);
      pool.sort((a: any, b: any) => (b?.compositeRankScore || 0) - (a?.compositeRankScore || 0));
      return pool.slice(0, 4);
    } catch (e) {
      console.error('[EntryExitAnalyzer] topQualifiedPicks memo failed:', e);
      return [];
    }
  }, [stocks]);

  // 1. Mount effect: Run once on component mount
  useEffect(() => {
    if (initialMountDone.current) return;
    initialMountDone.current = true;

    let target = (
      (initialSymbol && typeof initialSymbol === 'string' ? initialSymbol.trim() : '') ||
      (typeof window !== 'undefined' ? localStorage.getItem('selected_entry_exit_symbol') || '' : '')
    ).toUpperCase().trim();

    if (!target) {
      if (topQualifiedPicks.length > 0) {
        target = topQualifiedPicks[0].symbol;
      } else if (stocksRef.current && stocksRef.current.length > 0) {
        target = stocksRef.current[0].symbol;
      }
    }

    if (target && target !== lastAnalyzedSymbolRef.current) {
      prevInitialSymbolRef.current = target;
      analyze(target);
    }
  }, [analyze, topQualifiedPicks]);

  // 2. Prop change effect: Only triggers if initialSymbol prop genuinely changed from external caller
  useEffect(() => {
    if (!initialSymbol || typeof initialSymbol !== 'string') return;
    const clean = initialSymbol.trim().toUpperCase();
    if (!clean) return;

    if (clean !== prevInitialSymbolRef.current) {
      prevInitialSymbolRef.current = clean;
      if (clean !== lastAnalyzedSymbolRef.current) {
        analyze(clean);
      }
    }
  }, [initialSymbol, analyze]);

  // 3. Listen to external window events (e.g. user clicked "Analyze" elsewhere in app)
  useEffect(() => {
    const handleSymbolEvent = (e: any) => {
      if (e?.detail?.source === 'entry_exit_analyzer') return;
      const sym = e?.detail?.symbol;
      if (sym && typeof sym === 'string') {
        const clean = sym.trim().toUpperCase();
        if (clean && clean !== lastAnalyzedSymbolRef.current) {
          prevInitialSymbolRef.current = clean;
          analyze(clean);
        }
      }
    };

    window.addEventListener('open_service', handleSymbolEvent);
    window.addEventListener('set_entry_exit_symbol', handleSymbolEvent);

    return () => {
      window.removeEventListener('open_service', handleSymbolEvent);
      window.removeEventListener('set_entry_exit_symbol', handleSymbolEvent);
    };
  }, [analyze]);

  // 4. Live price ticks: update stockInfo quote when stocks change without wiping plan or resetting symbol
  useEffect(() => {
    const currentSym = symbol || lastAnalyzedSymbolRef.current;
    if (currentSym && stocks && stocks.length > 0) {
      const updated = stocks.find((s: any) => s.symbol === currentSym);
      if (updated && updated.ltp) {
        setStockInfo((prev: any) => ({ ...(prev || {}), ...updated }));
      }
    }
  }, [stocks, symbol]);

  // Derive active change metrics
  const livePrice = stockInfo?.ltp || stockInfo?.closePrice || plan?.ltp || plan?.levels?.entryZone?.low || 0;
  const pChange = Number(stockInfo?.pChange || stockInfo?.percentageChange || 0);
  const changeVal = Number(stockInfo?.change || 0);
  const companyName = stockInfo?.name || stockInfo?.companyName || symbol;

  const [mktStatus, setMktStatus] = useState(() => getDetailedMarketStatus());
  useEffect(() => {
    const id = setInterval(() => setMktStatus(getDetailedMarketStatus()), 60000);
    return () => clearInterval(id);
  }, []);

  return (
    <div className="w-full max-w-7xl mx-auto px-1 py-1.5 sm:px-4 sm:py-5 space-y-3 sm:space-y-5 font-sans text-slate-100">
      {/* ── Top Header Banner ── */}
      <InfoBanner type="info">
        <strong>Entry / Exit Analyzer Workstation:</strong> Quantitative decision engine combining
        Benjamin Graham’s Margin of Safety, moving-average structures, momentum velocity, volume confirmation,
        S/R clustering, and 500-session historical analog backtesting (net of SEBON brokerage &amp; 5.0% Short-Term (≤365d) / 3.75% Long-Term (&gt;365d) Retail CGT).
      </InfoBanner>

      {/* ── Market Halt / Session Locking Notice ── */}
      {(mktStatus.isEmergencyHalt || !mktStatus.isOpen) && (
        <div style={{
          borderRadius: 14,
          background: mktStatus.isEmergencyHalt ? 'rgba(239, 68, 68, 0.12)' : 'rgba(245, 158, 11, 0.12)',
          border: mktStatus.isEmergencyHalt ? '1px solid rgba(239, 68, 68, 0.35)' : '1px solid rgba(245, 158, 11, 0.35)',
          padding: '12px 16px',
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          color: mktStatus.isEmergencyHalt ? '#fca5a5' : '#fcd34d',
          fontSize: 12.5,
          fontWeight: 600,
          lineHeight: 1.5,
          boxShadow: '0 4px 12px rgba(0,0,0,0.2)'
        }}>
          <AlertTriangle size={18} className="shrink-0" style={{ color: mktStatus.isEmergencyHalt ? '#ef4444' : '#f59e0b' }} />
          <div>
            <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 2 }}>
              {mktStatus.isEmergencyHalt
                ? '⏸️ NEPSE Emergency Market Halt (आकस्मिक बजार बन्द) Active'
                : `🔴 NEPSE Market Closed (${mktStatus.statusLabel})`}
            </div>
            <div style={{ fontSize: 12, opacity: 0.9 }}>
              {mktStatus.isEmergencyHalt
                ? `Trading is officially suspended today (${mktStatus.holidayName || 'Data Center Incident'}). Technical setups, volume verification, and entry/exit targets are locked to the last completed trading session to prevent false 0-volume distortion.`
                : 'Market is currently closed. Analysis and price actions are evaluated on the last completed trading session.'}
            </div>
          </div>
        </div>
      )}

      {/* ── SECTION A: Stock Header & Search Bar ── */}
      <div style={{
        borderRadius: 18,
        border: '1px solid rgba(255, 255, 255, 0.08)',
        background: 'var(--bg-card, #151922)',
        padding: '14px 14px',
        boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
        marginBottom: 16
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <label style={{ fontSize: 12, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#94a3b8', margin: 0 }}>
            Select or Search NEPSE Security
          </label>
          {symbol && (
            <span style={{ fontSize: 12, fontWeight: 800, color: '#34d399', background: 'rgba(16,185,129,0.12)', border: '1px solid rgba(16,185,129,0.3)', padding: '2px 8px', borderRadius: 99 }}>
              ● {symbol} ACTIVE
            </span>
          )}
        </div>

        {/* Search Input + Analyze Button */}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%', marginBottom: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <StockSearchSelect
              value={symbol}
              onChange={handleStockChange}
              placeholder="Search 350+ NEPSE securities…"
              stocks={stocks}
            />
          </div>
          <button
            type="button"
            onClick={() => analyze(symbol)}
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
            {loading ? <RefreshCw size={14} className="animate-spin" /> : <Crosshair size={14} />}
            {loading ? 'Analyzing…' : 'Analyze Setup'}
          </button>
        </div>

        {/* Quick Selector: Top Verified Short-Term Setups */}
        {topQualifiedPicks && topQualifiedPicks.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, marginBottom: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, fontWeight: 800, color: '#94a3b8', display: 'flex', alignItems: 'center', gap: 4 }}>
              <Sparkles size={12} color="#f59e0b" /> Best Short-Term Setups:
            </span>
            {topQualifiedPicks.map((p: any) => (
              <button
                key={p.symbol}
                type="button"
                onClick={() => handleStockChange(p.symbol)}
                style={{
                  fontSize: 12,
                  fontWeight: 800,
                  padding: '3px 9px',
                  borderRadius: 6,
                  background: symbol === p.symbol ? '#2563eb' : 'rgba(255, 255, 255, 0.05)',
                  color: symbol === p.symbol ? '#ffffff' : '#cbd5e1',
                  border: symbol === p.symbol ? '1px solid #3b82f6' : '1px solid rgba(255, 255, 255, 0.08)',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5
                }}
              >
                <span>{p.symbol}</span>
                <span style={{ fontSize: 12, color: symbol === p.symbol ? '#bfdbfe' : '#34d399', fontWeight: 900 }}>
                  {p.score}/100
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Active Stock Ticker Strip (if selected) */}
        {symbol && livePrice > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 14, paddingTop: 12, borderTop: '1px solid rgba(255, 255, 255, 0.08)', flexWrap: 'wrap' }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 18, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono, monospace)' }}>{symbol}</span>
                <span style={{ fontSize: 12, color: '#94a3b8', fontWeight: 600 }}>({companyName})</span>
              </div>
              <div style={{ fontSize: 12, color: '#64748b', marginTop: 2, display: 'flex', alignItems: 'center', gap: 4 }}>
                <Clock size={12} />
                <span>Updated: <strong style={{ color: '#94a3b8' }}>{analyzedTime || 'Just now'}</strong></span>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, textAlign: 'right', flexShrink: 0 }}>
              <div>
                <div style={{ fontSize: 12, color: '#64748b', textTransform: 'uppercase', fontWeight: 700 }}>Market Price</div>
                <div style={{ fontSize: 18, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono, monospace)' }}>
                  Rs. {Number(livePrice).toFixed(2)}
                </div>
              </div>

              <div style={{
                fontSize: 12,
                fontWeight: 800,
                padding: '4px 8px',
                borderRadius: 8,
                fontFamily: 'var(--font-mono, monospace)',
                background: (pChange === 0 && changeVal === 0) ? 'rgba(148,163,184,0.12)' : ((changeVal !== 0 ? changeVal : pChange) > 0 ? 'rgba(16, 185, 129, 0.15)' : 'rgba(244, 63, 94, 0.15)'),
                color: (pChange === 0 && changeVal === 0) ? '#94a3b8' : ((changeVal !== 0 ? changeVal : pChange) > 0 ? '#34d399' : '#fb7185'),
                border: (pChange === 0 && changeVal === 0) ? '1px solid rgba(148,163,184,0.3)' : ((changeVal !== 0 ? changeVal : pChange) > 0 ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid rgba(244, 63, 94, 0.3)')
              }}>
                {(() => {
                  const isNeutral = pChange === 0 && changeVal === 0;
                  if (isNeutral) return '0.0 (0.00%)';
                  const isPositive = (changeVal !== 0 ? changeVal : pChange) > 0;
                  return isPositive
                    ? `+${Math.abs(changeVal).toFixed(1)} (+${Math.abs(pChange).toFixed(2)}%)`
                    : `-${Math.abs(changeVal).toFixed(1)} (-${Math.abs(pChange).toFixed(2)}%)`;
                })()}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ── Multi-Step Loading Skeleton ── */}
      {loading && (
        <div style={{
          borderRadius: 18,
          border: '1px solid rgba(255, 255, 255, 0.08)',
          background: 'var(--bg-card, #151922)',
          padding: '32px 16px',
          textAlign: 'center',
          boxShadow: '0 8px 24px rgba(0,0,0,0.3)'
        }}>
          <div style={{ width: 38, height: 38, borderRadius: '50%', border: '3px solid #334155', borderTopColor: '#3b82f6', margin: '0 auto 14px', animation: 'spin 1s linear infinite' }} />
          <h3 style={{ fontSize: 15, fontWeight: 800, color: '#ffffff', margin: '0 0 6px' }}>Analyzing {symbol}…</h3>
          <p style={{ fontSize: 12, color: '#60a5fa', fontFamily: 'var(--font-mono, monospace)', margin: 0 }}>{loadingStep}</p>
          <div style={{ maxWidth: 320, margin: '14px auto 0', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <Skeleton height="h-3.5" width="w-full" />
            <Skeleton height="h-3.5" width="w-3/4" className="mx-auto" />
          </div>
        </div>
      )}

      {/* ── Error State ── */}
      {!loading && error && <NoData message={error} />}

      {/* ── Empty State (Before stock selected) ── */}
      {!loading && !plan && !error && (
        <div style={{
          borderRadius: 18,
          border: '1px dashed rgba(255, 255, 255, 0.12)',
          background: 'rgba(21, 25, 34, 0.4)',
          padding: '40px 16px',
          textAlign: 'center'
        }}>
          <div style={{ width: 48, height: 48, borderRadius: 14, background: 'rgba(59, 130, 246, 0.12)', border: '1px solid rgba(59, 130, 246, 0.25)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#60a5fa', margin: '0 auto 12px' }}>
            <Target size={24} />
          </div>
          <h3 style={{ fontSize: 16, fontWeight: 800, color: '#ffffff', margin: '0 0 6px' }}>Select a NEPSE Security</h3>
          <p style={{ fontSize: 12, color: '#94a3b8', maxWidth: 420, margin: '0 auto', lineHeight: 1.5 }}>
            Search or pick any listed security to inspect its full market structure, support/resistance
            clusters, moving-average trends, volume expansion, and verified historical analog trade outcomes.
          </p>
        </div>
      )}

      {/* ── MAIN DASHBOARD (When Plan is Loaded) ── */}
      {!loading && plan && (
        <div>
          {/* ── SUB-TABS NAVIGATION BAR ── */}
          <div style={{
            display: 'flex',
            gap: 6,
            overflowX: 'auto',
            scrollbarWidth: 'none',
            WebkitOverflowScrolling: 'touch',
            padding: '2px 2px 10px',
            borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
            marginBottom: 16
          }}>
            {[
              { id: 'setup', label: 'Setup & Risk', icon: Target },
              { id: 'chart', label: 'Chart & S/R', icon: TrendingUp },
              { id: 'signals', label: '5D Evidence', icon: Zap },
              { id: 'history', label: 'Historical Analog', icon: History },
              { id: 'corporate', label: 'Dividends & Data', icon: Coins },
            ].map((tab) => {
              const Icon = tab.icon;
              const isActive = activeSubTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveSubTab(tab.id as any)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '8px 14px',
                    borderRadius: 10,
                    background: isActive ? '#2563eb' : 'rgba(255, 255, 255, 0.04)',
                    border: isActive ? '1px solid #3b82f6' : '1px solid rgba(255, 255, 255, 0.08)',
                    color: isActive ? '#ffffff' : '#94a3b8',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    boxShadow: isActive ? '0 2px 12px rgba(37, 99, 235, 0.35)' : 'none',
                    transition: 'all 0.15s ease'
                  }}
                >
                  <Icon size={14} color={isActive ? '#ffffff' : '#94a3b8'} />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* ── SUB-TAB 1: Setup & Risk ── */}
          {activeSubTab === 'setup' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <SetupScoreCard
                score={plan.setupScore ?? plan.score ?? plan.guruScore ?? 50}
                verdict={plan.verdict}
                confidence={plan.confidence}
                setupType={plan.setupType}
                signalAgreement={plan.signalAgreement}
                dataQuality={plan.dataQuality}
                bullishFactors={plan.bullishFactors}
                bearishFactors={plan.bearishFactors}
                warnings={plan.warnings}
                confirmations={plan.confirmations}
                t2Risk={plan.t2Risk}
                quantMetrics={plan.quantMetrics}
              />

              <SmartMoneyBrokerFlowCard
                symbol={plan.symbol || symbol}
                brokerAnalysis={plan.brokerAnalysis || stockInfo?.brokerAnalysis}
                quantMetrics={plan.quantMetrics}
                pChange={pChange}
                ltp={livePrice}
              />

              <EmpiricalDotPredictorCard
                symbol={plan.symbol || symbol}
                currentLtp={livePrice}
              />

              <FestivalSeasonalityCard
                festivalSeason={plan.festivalSeason}
                rvol={plan.volume?.rvol ?? plan.technical?.volume?.rvol}
              />

              <GrahamSafetyCard
                symbol={plan.symbol || symbol}
                ltp={livePrice}
                fundamentals={fundamentals || stockInfo || (plan as any)?.fundamentals || (plan as any)?.fundamental}
                setupScore={plan.setupScore ?? plan.score ?? plan.guruScore ?? 50}
                verdict={plan.verdict}
                loading={loading}
              />

              <EntryRiskCard
                levels={plan.levels}
                currentPrice={livePrice}
                quantMetrics={plan.quantMetrics}
                verdict={plan.verdict}
                setupScore={plan.setupScore ?? plan.score ?? plan.guruScore ?? 50}
                riskGate={plan.riskGate}
                symbol={plan.symbol || symbol}
                sector={(plan as any)?.sector || stockInfo?.sector}
              />

              <WhatNextPanel
                confirmations={plan.confirmations}
                warnings={plan.warnings}
                levels={plan.levels}
                breakout={plan.breakout}
              />
            </div>
          )}

          {/* ── SUB-TAB 2: Chart & S/R ── */}
          {activeSubTab === 'chart' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <StockCandlestickChart
                candles={plan.candles || rawCandles}
                levels={{
                  entryZone: plan.levels?.entryZone,
                  stopLoss: plan.levels?.stopLoss,
                  target1: plan.levels?.target1,
                  target2: plan.levels?.target2,
                  support: plan.supportResistance?.support,
                  resistance: plan.supportResistance?.resistance,
                }}
                symbol={plan.symbol || symbol}
                ltp={livePrice}
                onFetchMore={handleFetchMoreHistory}
              />

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
                <SupportResistancePanel
                  support={plan.supportResistance?.support}
                  resistance={plan.supportResistance?.resistance}
                  currentPrice={livePrice}
                />
                <BreakoutPanel breakout={plan.breakout} setupType={plan.setupType} />
              </div>
            </div>
          )}

          {/* ── SUB-TAB 3: 5D Evidence & Signals ── */}
          {activeSubTab === 'signals' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <TechnicalDashboard
                trend={plan.trend}
                momentum={plan.momentum}
                volume={plan.volume}
                volatility={plan.volatility}
                priceAction={plan.priceAction}
              />

              <SignalAgreement signalAgreement={plan.signalAgreement} />

              <EvidencePanel
                bullishFactors={plan.bullishFactors}
                bearishFactors={plan.bearishFactors}
              />
            </div>
          )}

          {/* ── SUB-TAB 4: Historical Analog & Backtesting ── */}
          {activeSubTab === 'history' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <HistoricalAnalogPanel analogResult={plan.analogResult} />
              <StrategyTrackRecord strategyTrackRecord={plan.strategyTrackRecord} />
              <SignalTrackRecord symbol={plan.symbol} livePrice={plan.ltp} allStocks={stocks} />
            </div>
          )}

          {/* ── SUB-TAB 5: Corporate Dividends & Filings ── */}
          {activeSubTab === 'corporate' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {dividendData && dividendData.length > 0 && (
                <div style={{
                  borderRadius: 16,
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  background: 'var(--bg-card, #151922)',
                  padding: 16,
                  boxShadow: '0 4px 20px rgba(0,0,0,0.3)'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 10, borderBottom: '1px solid rgba(255, 255, 255, 0.08)', marginBottom: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <div style={{ borderRadius: 8, padding: 6, background: 'rgba(234, 179, 8, 0.15)', border: '1px solid rgba(234, 179, 8, 0.3)', color: '#facc15' }}>
                        <Coins size={16} />
                      </div>
                      <div>
                        <h3 style={{ margin: 0, fontSize: 13, fontWeight: 800, color: '#ffffff', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                          Corporate Distribution History
                        </h3>
                        <p style={{ margin: '2px 0 0', fontSize: 12, color: '#94a3b8' }}>
                          Official declared dividends and rights issues from exchange records
                        </p>
                      </div>
                    </div>
                    <span style={{ fontSize: 12, color: '#94a3b8', fontWeight: 700 }}>
                      {dividendData.length} FY tracked
                    </span>
                  </div>

                  <div style={{ overflowX: 'auto', borderRadius: 10, border: '1px solid rgba(255, 255, 255, 0.08)' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 12, fontFamily: 'var(--font-mono, monospace)' }}>
                      <thead style={{ background: 'rgba(255, 255, 255, 0.04)', color: '#94a3b8', borderBottom: '1px solid rgba(255, 255, 255, 0.08)', fontSize: 12 }}>
                        <tr>
                          <th style={{ padding: '8px 12px', fontFamily: 'var(--font-sans)' }}>Fiscal Year</th>
                          <th style={{ padding: '8px 8px', textAlign: 'right' }}>Cash Div</th>
                          <th style={{ padding: '8px 8px', textAlign: 'right' }}>Bonus Share</th>
                          <th style={{ padding: '8px 8px', textAlign: 'right' }}>Right Share</th>
                          <th style={{ padding: '8px 12px', textAlign: 'right', fontFamily: 'var(--font-sans)' }}>Book Closure</th>
                        </tr>
                      </thead>
                      <tbody>
                        {dividendData.map((d: any, idx: number) => (
                          <tr key={idx} style={{ borderBottom: '1px solid rgba(255, 255, 255, 0.04)' }}>
                            <td style={{ padding: '8px 12px', fontFamily: 'var(--font-sans)', fontWeight: 800, color: '#ffffff' }}>{d.fiscalYear}</td>
                            <td style={{ padding: '8px 8px', textAlign: 'right', color: '#34d399', fontWeight: 700 }}>
                              {d.cashDividend > 0 ? `${Number(d.cashDividend).toFixed(2)}%` : '—'}
                            </td>
                            <td style={{ padding: '8px 8px', textAlign: 'right', color: '#c084fc', fontWeight: 700 }}>
                              {d.bonusShare > 0 ? `${Number(d.bonusShare).toFixed(2)}%` : '—'}
                            </td>
                            <td style={{ padding: '8px 8px', textAlign: 'right', color: '#38bdf8', fontWeight: 700 }}>
                              {d.rightShare > 0 ? `${Number(d.rightShare).toFixed(2)}%` : '—'}
                            </td>
                            <td style={{ padding: '8px 12px', textAlign: 'right', color: '#94a3b8', fontFamily: 'var(--font-sans)' }}>
                              {d.bookClosure || 'Verified Filing'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <DataQualityPanel
                dataQuality={plan.dataQuality}
                unavailableFactors={plan.unavailableFactors}
              />
            </div>
          )}

          {/* ── Bottom Stock Detail Modal Trigger ── */}
          {onSelectStock && (
            <button
              type="button"
              onClick={() => onSelectStock({ symbol: plan.symbol || symbol })}
              style={{
                width: '100%',
                borderRadius: 14,
                border: '1px solid rgba(255, 255, 255, 0.1)',
                background: 'rgba(255, 255, 255, 0.04)',
                padding: '12px 16px',
                fontSize: 13,
                fontWeight: 800,
                color: '#e2e8f0',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                marginTop: 16,
                transition: 'all 0.15s ease'
              }}
            >
              <ExternalLink size={15} />
              <span>Open {plan.symbol} Complete Financial & Technical Dossier</span>
            </button>
          )}

          {/* ── Regulatory / Educational Disclaimer ── */}
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 12, color: '#64748b', padding: '12px 8px', borderTop: '1px solid rgba(255, 255, 255, 0.06)', marginTop: 14 }}>
            <ShieldAlert size={14} style={{ flexShrink: 0, marginTop: 2, color: '#64748b' }} />
            <p style={{ margin: 0, lineHeight: 1.5 }}>
              <strong>Educational analysis only, not investment advice.</strong> Historical performance,
              moving averages, and analog outcomes do not guarantee future market returns. Always manage risk,
              confirm volume participation, and consult your licensed broker before executing orders.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
