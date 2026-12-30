import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  Search, RefreshCw, ChevronDown, ChevronLeft, X, TrendingUp, TrendingDown,
  BarChart2, BookOpen, Activity, Zap, Target, Calculator, BrainCircuit, Sparkles,
  Layers, ArrowUpRight, ArrowDownRight, ArrowRight, Eye, Filter, CheckCircle2,
  AlertTriangle, Shield, Flame, Compass, LineChart, PieChart, Users, Clock,
  ExternalLink, ThumbsUp, MessageSquare, Share2, HelpCircle, Check,
  Maximize2, Minimize2, RotateCcw, ZoomIn, ZoomOut, Star, Calendar, Bell, Crown, Lock, Crosshair,
  ShieldCheck
} from 'lucide-react';
import { useSubscription } from '../context/SubscriptionContext';
import ProGate from './ProGate';
import {
  generateSparkline,
  SECTORS,
  getPeerStocks,
  getMarketNews
} from '../utils/calculations';
import { calculatePivotPoints, calculateFibonacci } from '../utils/indicators';
import { runStockScanners } from '../utils/quantEngine';
import { isPureNepseEquity } from '../utils/nepseEquityFilter.js';
import { calculateBuyDetails, calculateSellDetails } from '../utils/calculations';
import { formatBS } from '../utils/nepaliDate';
import * as servicesApi from '../utils/servicesApi';
import { getProxyBase, fetchStockFundamentals, getCachedIndices, saveCachedIndices, getCachedMarketSummary, getLastDataUpdateTime, getCachedRealBrokerAnalysis, getCachedRealPriceHistory, fetchPriceHistory, fetchDividendHistory, fetchRealBrokerAnalysis, fetchMarketDepth, fetchVerifiedDailyPrimePick, DEFAULT_OFFICIAL_INDICES } from '../utils/liveData';
import { getHydroSeasonality, runAmalgamatedBreakoutPipeline, evaluateMarketBreadthCashDefense, evaluatePreOpenExecutionGate, calculateOrderBookImbalanceRatio } from '../utils/quantEngine';
import { selectMasterPrimePick, isActionableBuySignal } from '../utils/guruEngine';
import { generateEntryExitPlan } from '../utils/setupAnalyzer';
import { isLockInSupplyCliffTrap, selectPrimePickOfTheDay } from '../utils/scanners';
import { getDetailedMarketStatus, formatNptDateIso, latestTradingSession, isNepseTradingDay, getNptMinutesOfDay } from '../utils/nepseCalendar';
import { triggerHaptic } from '../utils/haptics';
import LoadingShimmerBar from './LoadingShimmerBar';
import { runUnifiedFiveStepAlphaDesk } from '../utils/masterAlphaPipeline';
import { analyzeStockWithAi, generateOfflineStockReport } from '../services/aiService';
import ShareHubChart from './ShareHubChart';
import StockDetailModal from './StockDetailModal';
import AdvancedChartModal from './AdvancedChartModal';
import BreakoutAlertDialog from './BreakoutAlertDialog';
import { NRBMacroWidget } from './NRBMacroWidget';
import DualTierSniperCard from './swing/DualTierSniperCard';
import { getSniperFocusMode, SNIPER_MODE_EVENT } from '../utils/sniperModePreference.js';
import { useBackHandler, useNavigation } from '../context/NavigationContext';
import { NEPSE_UNIVERSE } from '../data/nepseUniverse';
import { getWatchlist, toggleWatchlist, isWatched } from '../utils/watchlist';
import {
  getAllWatchlistAlertConfigs,
  deriveDefaultBreakoutPlan,
  evaluateWatchlistAlerts,
  calculateStockRvol,
  deleteWatchlistAlertConfig
} from '../utils/watchlistAlerts';
import DataQualityBanner, { RiskDisclaimer } from './DataQualityBanner'; // A1+A2
import SessionFreshnessBadge from './SessionFreshnessBadge.jsx';
import { openExternalUrl } from '../utils/externalLinks';
import { computeLiveSectorMedians } from '../utils/liveSectorMedians';
import { classifySector } from '../utils/fundamentals';
import { evaluateOpenSignals, getSignalStats } from '../services/signalTracker';
import { AlgorithmicSignalTrackRecord } from './AlgorithmicSignalTrackRecord';

/* ─── Formatters & Helpers ─── */
const fmt = n => (n == null || isNaN(n)) ? '—' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const fmtCr = n => {
  if (n == null || isNaN(n) || n === 0) return '—';
  if (n >= 1000000000) return `Rs. ${(n / 1000000000).toFixed(2)}B`;
  if (n >= 10000000) return `Rs. ${(n / 10000000).toFixed(2)}Cr`;
  if (n >= 100000) return `Rs. ${(n / 100000).toFixed(2)}L`;
  return `Rs. ${fmt(n)}`;
};
const fmtM = n => (n == null || isNaN(n)) ? '—' : n >= 1000 ? `${(n / 1000).toFixed(2)}B` : `${n.toFixed(2)}M`;

const normalizeSector = (sec) => (sec || '').toLowerCase().replace(/[^a-z0-9]/g, '');


/* ─── Mini Sparkline ─── */
function Sparkline({ points, bull }) {
  if (!points?.length) return null;
  const mn = Math.min(...points), mx = Math.max(...points);
  const rng = mx - mn || 1;
  const W = 64, H = 26;
  const pts = points.map((p, i) => {
    const x = (i / (points.length - 1)) * W;
    const y = H - ((p - mn) / rng) * (H - 4) - 2;
    return `${x},${y}`;
  }).join(' ');
  return (
    <svg width={W} height={H} className="overflow-visible">
      <polyline fill="none"
        stroke={bull ? 'var(--bull)' : '#F43F5E'}
        strokeWidth="1.8" strokeLinejoin="round" points={pts} />
    </svg>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   CLEAN AREA TRADING CHART MATCHING OFFICIAL UI (IMAGE 1)
═══════════════════════════════════════════════════════════════════════════ */
function TradingChart({ 
  history, 
  onOpenTradingView, 
  onToggleFullscreen,
  isFullscreen = false, 
  symbol = "NEPSE", 
  isIntraday = true, 
  mode = 'line', 
  stock = null 
}) {
  const [hoverIndex, setHoverIndex] = useState(null);
  const [scale, setScale] = useState(1.0);
  const [panOffset, setPanOffset] = useState(0);
  const svgRef = useRef(null);

  const touchRef = useRef({
    initialDist: 0,
    initialScale: 1.0,
    initialPan: 0,
    lastMidX: 0,
    lastSingleX: 0,
    lastTap: 0
  });

  // Reset zoom on symbol or dataset timeframe change
  useEffect(() => {
    setScale(1.0);
    setPanOffset(0);
    setHoverIndex(null);
  }, [symbol, isIntraday, history?.length]);

  if (!history || history.length === 0) return null;

  // Dynamic Chart Dimensions based on fullscreen or inline
  const W = isFullscreen ? 860 : 390;
  const H = isFullscreen ? 390 : 210;
  const LEFT_AXIS = isFullscreen ? 46 : 36;
  const PLOT_W = W - LEFT_AXIS;
  const BOTTOM_AXIS = isFullscreen ? 30 : 26;
  const PLOT_H = H - BOTTOM_AXIS;

  // Zoom bounds
  const maxPan = Math.max(0, (scale - 1) * PLOT_W);
  const clampedPan = Math.max(0, Math.min(maxPan, panOffset));

  const getX = (index) => {
    if (history.length <= 1) return LEFT_AXIS + PLOT_W / 2;
    const rawX = (index / (history.length - 1)) * (PLOT_W * scale) - clampedPan;
    return LEFT_AXIS + rawX;
  };

  // Find currently visible window of data points for dynamic price scaling
  const visibleIndices = history.map((_, i) => i).filter(i => {
    const x = getX(i);
    return x >= (LEFT_AXIS - 30) && x <= (W + 30);
  });
  const visibleHistory = (visibleIndices.length >= 2) ? visibleIndices.map(i => history[i]) : history;

  const ltp = Number(stock?.ltp || history[history.length - 1]?.close || 100);
  const firstClose = history[0]?.open || history[0]?.close || ltp;
  const lastClose = history[history.length - 1]?.close || ltp;
  const isBull = isIntraday 
    ? (stock?.change != null ? (Number(stock.change) >= 0) : (stock?.pChange != null ? Number(stock.pChange) >= 0 : (lastClose >= firstClose)))
    : (lastClose >= firstClose);
  
  const mainColor = isBull ? '#10B981' : '#f43f5e';
  const highPrices = visibleHistory.map(h => h.high || h.close);
  const lowPrices = visibleHistory.map(h => h.low || h.close);
  const rawMax = Math.max(...highPrices, ltp);
  const rawMin = Math.min(...lowPrices, ltp);

  const pad = Math.max(0.5, (rawMax - rawMin) * 0.08);
  const maxPrice = rawMax + pad;
  const minPrice = Math.max(1, rawMin - pad);
  const priceRng = maxPrice - minPrice || 1;

  const getY = (price) => {
    return 12 + (1 - (price - minPrice) / priceRng) * (PLOT_H - 22);
  };

  // Generate neat price levels on the left
  const gridLevels = [];
  const steps = isFullscreen ? 7 : 5;
  for (let s = 0; s <= steps; s++) {
    const p = minPrice + (priceRng * (steps - s)) / steps;
    gridLevels.push({
      price: Math.round(p),
      y: getY(p)
    });
  }

  // Smooth line path (Fine institutional resolution)
  let lineD = '';
  history.forEach((h, i) => {
    const x = getX(i);
    const y = getY(h.close);
    if (i === 0) {
      lineD = `M ${x.toFixed(1)},${y.toFixed(1)}`;
    } else {
      lineD += ` L ${x.toFixed(1)},${y.toFixed(1)}`;
    }
  });

  const lastX = getX(history.length - 1);
  const firstX = getX(0);
  const areaD = `${lineD} L ${lastX.toFixed(1)},${PLOT_H} L ${firstX.toFixed(1)},${PLOT_H} Z`;

  const gid = `chart_grad_${symbol.replace(/[^a-zA-Z0-9]/g, '')}_${isFullscreen ? 'fs' : 'in'}`;
  const clipId = `chart_clip_${symbol.replace(/[^a-zA-Z0-9]/g, '')}_${isFullscreen ? 'fs' : 'in'}`;

  const activeIdx = hoverIndex != null ? hoverIndex : null;
  const activePt = activeIdx != null ? history[activeIdx] : null;

  const handlePointer = (clientX) => {
    if (!svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const mouseX = clientX - rect.left;
    const relX = mouseX - (rect.width * (LEFT_AXIS / W));
    const plotWidthPx = rect.width * (PLOT_W / W);
    const effectiveX = (relX + (clampedPan / PLOT_W) * plotWidthPx) / scale;
    const pct = Math.max(0, Math.min(1, effectiveX / plotWidthPx));
    const idx = Math.min(history.length - 1, Math.max(0, Math.round(pct * (history.length - 1))));
    setHoverIndex(idx);
  };

  // Two-Finger Pinch-to-Zoom and Touch Pan Handlers
  const handleTouchStart = (e) => {
    if (e.touches.length === 2) {
      e.preventDefault();
      const t0 = e.touches[0];
      const t1 = e.touches[1];
      const dist = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);
      const midX = (t0.clientX + t1.clientX) / 2;
      touchRef.current.initialDist = dist;
      touchRef.current.initialScale = scale;
      touchRef.current.initialPan = clampedPan;
      touchRef.current.lastMidX = midX;
      setHoverIndex(null);
    } else if (e.touches.length === 1) {
      const now = Date.now();
      // Double tap to zoom in or reset
      if (now - touchRef.current.lastTap < 300) {
        if (scale > 1.2) {
          setScale(1.0);
          setPanOffset(0);
        } else {
          setScale(2.2);
          const rect = svgRef.current?.getBoundingClientRect();
          if (rect) {
            const tapX = e.touches[0].clientX - rect.left;
            const targetPan = Math.max(0, Math.min(1.2 * PLOT_W, tapX * 1.2));
            setPanOffset(targetPan);
          }
        }
        setHoverIndex(null);
        touchRef.current.lastTap = 0;
        return;
      }
      touchRef.current.lastTap = now;
      touchRef.current.lastSingleX = e.touches[0].clientX;
      handlePointer(e.touches[0].clientX);
    }
  };

  const handleTouchMove = (e) => {
    if (e.touches.length === 2) {
      e.preventDefault();
      const t0 = e.touches[0];
      const t1 = e.touches[1];
      const dist = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);
      const midX = (t0.clientX + t1.clientX) / 2;

      if (touchRef.current.initialDist > 8) {
        const factor = dist / touchRef.current.initialDist;
        const newScale = Math.min(5.0, Math.max(1.0, touchRef.current.initialScale * factor));
        const maxP = (newScale - 1) * PLOT_W;
        const panDelta = (touchRef.current.lastMidX - midX) * (PLOT_W / (svgRef.current?.clientWidth || PLOT_W));
        const newPan = Math.max(0, Math.min(maxP, touchRef.current.initialPan + panDelta));
        setScale(newScale);
        setPanOffset(newPan);
      }
    } else if (e.touches.length === 1) {
      if (scale > 1.05) {
        const clientX = e.touches[0].clientX;
        const dx = (touchRef.current.lastSingleX - clientX) * (PLOT_W / (svgRef.current?.clientWidth || PLOT_W));
        touchRef.current.lastSingleX = clientX;
        setPanOffset(prev => Math.max(0, Math.min(maxPan, prev + dx)));
      }
      handlePointer(e.touches[0].clientX);
    }
  };

  const handleTouchEnd = (e) => {
    if (e.touches.length < 2) {
      touchRef.current.initialDist = 0;
    }
    if (e.touches.length === 0) {
      setHoverIndex(null);
    }
  };

  // Desktop mouse wheel zoom
  const handleWheel = (e) => {
    if (e.ctrlKey || Math.abs(e.deltaY) > 0) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      const newScale = Math.min(5.0, Math.max(1.0, scale + delta));
      const maxP = (newScale - 1) * PLOT_W;
      setScale(newScale);
      setPanOffset(prev => Math.max(0, Math.min(maxP, prev)));
    }
  };

  // Time labels based on visible slice
  const visibleStartIdx = Math.max(0, Math.min(history.length - 1, Math.round(((clampedPan) / (PLOT_W * scale)) * (history.length - 1))));
  const visibleEndIdx = Math.max(0, Math.min(history.length - 1, Math.round(((clampedPan + PLOT_W) / (PLOT_W * scale)) * (history.length - 1))));
  const startTimeLabel = history[visibleStartIdx]?.time || history[visibleStartIdx]?.date || (isIntraday ? '11:01' : 'Start');
  const endTimeLabel = history[visibleEndIdx]?.time || history[visibleEndIdx]?.date || (isIntraday ? '03:00' : 'Latest');

  return (
    <div 
      style={{ width: '100%', height: isFullscreen ? '100%' : 'auto', position: 'relative', userSelect: 'none', display: 'flex', flexDirection: 'column' }}
      onWheel={handleWheel}
    >
      {/* Floating Zoom & Gesture Pill */}
      <div style={{ position: 'absolute', top: 6, right: 6, zIndex: 15, display: 'flex', gap: 6, alignItems: 'center' }}>
        {scale > 1.05 ? (
          <div style={{
            background: 'rgba(13,21,35,0.92)', border: '1px solid rgba(16,185,129,0.5)',
            borderRadius: 20, padding: '3px 10px', fontSize: 12, fontWeight: 700, color: '#fff',
            display: 'flex', alignItems: 'center', gap: 6, backdropFilter: 'blur(6px)',
            boxShadow: '0 4px 12px rgba(0,0,0,0.6)'
          }}>
            <span style={{ color: '#10B981', fontFamily: 'var(--font-mono)' }}>🔍 {scale.toFixed(1)}x</span>
            <span style={{ color: '#8da2be', fontSize: 12 }}>• Drag to Pan</span>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setScale(1.0); setPanOffset(0); }}
              style={{
                background: 'rgba(255,255,255,0.12)', border: 'none', color: '#fff',
                borderRadius: 10, padding: '2px 7px', fontSize: 12, cursor: 'pointer', fontWeight: 800
              }}
            >
              Reset
            </button>
          </div>
        ) : (
          <div style={{
            background: 'rgba(13,21,35,0.65)', border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 12, padding: '2px 8px', fontSize: 12, color: 'rgba(255,255,255,0.4)',
            pointerEvents: 'none'
          }}>
            ✌️ 2-finger zoom
          </div>
        )}
      </div>

      {/* Interactive Tooltip on hover/touch */}
      {activePt && (
        <div style={{
          position: 'absolute', top: -28, left: '50%', transform: 'translateX(-50%)',
          background: '#131e30', border: '1px solid #10B981', borderRadius: 8,
          padding: '3px 10px', fontSize: 12, fontWeight: 700, color: '#fff',
          display: 'flex', gap: 8, alignItems: 'center', zIndex: 20, pointerEvents: 'none'
        }}>
          <span style={{ color: '#8da2be' }}>{activePt.time || activePt.date}</span>
          <span style={{ color: '#10B981', fontFamily: 'var(--font-mono)' }}>Rs. {(Number(activePt.close ?? activePt.price ?? activePt.ltp) || 0).toFixed(2)}</span>
        </div>
      )}

      {/* SVG Canvas */}
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: '100%', height: isFullscreen ? '100%' : 'auto', display: 'block', touchAction: 'none' }}
        onMouseMove={(e) => handlePointer(e.clientX)}
        onMouseLeave={() => setHoverIndex(null)}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={mainColor} stopOpacity="0.38" />
            <stop offset="65%" stopColor={mainColor} stopOpacity="0.08" />
            <stop offset="100%" stopColor={mainColor} stopOpacity="0.00" />
          </linearGradient>

          {/* Clip path so zoomed line & candles never bleed over axis labels */}
          <clipPath id={clipId}>
            <rect x={LEFT_AXIS} y={0} width={PLOT_W} height={PLOT_H} />
          </clipPath>
        </defs>

        {/* Horizontal grid lines & Left-aligned Y-axis labels */}
        {gridLevels.map((lvl, idx) => (
          <g key={idx}>
            <line
              x1={LEFT_AXIS}
              y1={lvl.y}
              x2={W}
              y2={lvl.y}
              stroke="rgba(255,255,255,0.06)"
              strokeDasharray="2 3"
            />
            <text
              x="2"
              y={lvl.y + 3.5}
              fill="rgba(255,255,255,0.5)"
              fontSize={isFullscreen ? "10.5" : "9.5"}
              fontFamily="var(--font-mono)"
              fontWeight="600"
            >
              {lvl.price}
            </text>
          </g>
        ))}

        {/* Bottom X-Axis labels matching official NEPSE trading hours (11:00 AM – 3:00 PM) */}
        {scale <= 1.25 && isIntraday ? (
          [
            { label: '11:00 AM', pct: 0 },
            { label: '12:00 PM', pct: 0.25 },
            { label: '01:00 PM', pct: 0.50 },
            { label: '02:00 PM', pct: 0.75 },
            { label: '03:00 PM', pct: 1.0 }
          ].map((m, idx, arr) => {
            const xPos = LEFT_AXIS + m.pct * (PLOT_W - 4);
            const anchor = idx === 0 ? 'start' : (idx === arr.length - 1 ? 'end' : 'middle');
            return (
              <text
                key={idx}
                x={xPos}
                y={H - (isFullscreen ? 10 : 8)}
                textAnchor={anchor}
                fill="rgba(255,255,255,0.45)"
                fontSize={isFullscreen ? "10.5" : "8.5"}
                fontFamily="var(--font-mono)"
              >
                {m.label}
              </text>
            );
          })
        ) : (
          <>
            <text
              x={LEFT_AXIS + 2}
              y={H - (isFullscreen ? 10 : 8)}
              fill="rgba(255,255,255,0.45)"
              fontSize={isFullscreen ? "10.5" : "9.5"}
              fontFamily="var(--font-mono)"
            >
              {startTimeLabel}
            </text>
            <text
              x={W - 2}
              y={H - (isFullscreen ? 10 : 8)}
              textAnchor="end"
              fill="rgba(255,255,255,0.45)"
              fontSize={isFullscreen ? "10.5" : "9.5"}
              fontFamily="var(--font-mono)"
            >
              {endTimeLabel}
            </text>
          </>
        )}

        {/* Clipped Plot Area (Supports Zooming & Panning) */}
        <g clipPath={`url(#${clipId})`}>
          {/* LINE MODE */}
          {mode === 'line' && (
            <>
              <path d={areaD} fill={`url(#${gid})`} />
              <path
                d={lineD}
                fill="none"
                stroke={mainColor}
                strokeWidth={isFullscreen ? "3" : "2.4"}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </>
          )}

          {/* CANDLESTICK MODE */}
          {mode === 'candle' && (
            history.map((h, i) => {
              const x = getX(i);
              // Cull offscreen candles
              if (x < LEFT_AXIS - 20 || x > W + 20) return null;

              const isGreen = h.close >= h.open;
              const col = isGreen ? '#10B981' : '#F43F5E';
              const yOpen = getY(h.open);
              const yClose = getY(h.close);
              const yHigh = getY(h.high);
              const yLow = getY(h.low);
              const topBody = Math.min(yOpen, yClose);
              const bodyHeight = Math.max(1.5, Math.abs(yOpen - yClose));
              const candleBarW = Math.max(3, ((PLOT_W * scale) / history.length) - 2);

              return (
                <g key={i}>
                  <line x1={x} y1={yHigh} x2={x} y2={yLow} stroke={col} strokeWidth="1.2" />
                  <rect
                    x={x - candleBarW / 2}
                    y={topBody}
                    width={candleBarW}
                    height={bodyHeight}
                    fill={col}
                    rx="1"
                  />
                </g>
              );
            })
          )}

          {/* Active Inspection Pointer */}
          {activePt && (
            <g>
              <line
                x1={getX(activeIdx)}
                y1="6"
                x2={getX(activeIdx)}
                y2={PLOT_H}
                stroke="rgba(255,255,255,0.45)"
                strokeDasharray="2 2"
                strokeWidth="1.2"
              />
              <circle
                cx={getX(activeIdx)}
                cy={getY(activePt.close)}
                r={isFullscreen ? "6" : "4.5"}
                fill="#10B981"
                stroke="#ffffff"
                strokeWidth="1.8"
              />
            </g>
          )}
        </g>
      </svg>

      {/* Inline Bottom Bar (Only when not in fullscreen mode) */}
      {!isFullscreen && (
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 14, marginTop: 12 }}>
          <button
            type="button"
            onClick={onOpenTradingView}
            style={{
              background: 'none', border: 'none', color: '#10B981',
              display: 'inline-flex', alignItems: 'center', gap: 6,
              fontSize: 12.5, fontWeight: 700, cursor: 'pointer', padding: '4px 8px'
            }}
          >
            <BarChart2 style={{ width: 14, height: 14 }} />
            View Advanced Chart &gt;
          </button>

          {onToggleFullscreen && (
            <button
              type="button"
              onClick={onToggleFullscreen}
              style={{
                background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)',
                color: 'var(--text-secondary)', borderRadius: 6,
                display: 'inline-flex', alignItems: 'center', gap: 5,
                fontSize: 12, fontWeight: 700, cursor: 'pointer', padding: '4px 10px'
              }}
              title="Open full-screen landscape view for wide detailed analysis"
            >
              <Maximize2 style={{ width: 13, height: 13, color: 'var(--bull)' }} />
              Landscape Fullscreen
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   HIGH-IMPACT NEPSE HEADLINE FILTER
   Only allows headlines that directly influence NEPSE macro sentiment,
   monetary policy, interest rates, SEBON rules, or market volatility.
═══════════════════════════════════════════════════════════════════════════ */
export const isHighImpactNepseHeadline = (title = '') => {
  if (!title || typeof title !== 'string') return false;
  const t = title.toLowerCase();

  const highImpactPatterns = [
    // Regulators & Monetary Policy
    /\bnrb\b/, /nepal\s*rastra\s*bank/, /राष्ट्र\s*बैंक/,
    /\bsebon\b/, /धितोपत्र\s*बोर्ड/, /regulatory/, /regulation/, /निर्देशिका/, /सर्कुलर/, /नियमन/,
    /monetary\s*policy/, /मौद्रिक\s*नीति/, /quarterly\s*review/, /त्रैमासिक\s*समीक्षा/,
    /interest\s*rate/, /ब्याजदर/, /base\s*rate/, /आधार\s*दर/, /policy\s*rate/,
    /cd\s*ratio/, /तरलता/, /liquidity/, /interbank/, /repo\b/, /reverse\s*repo/,
    
    // Share Loans & Regulatory Caps
    /margin\s*(?:loan|lending)/, /share\s*loan/, /सेयर\s*कर्जा/, /मार्जिन\s*कर्जा/,
    /१२\s*करोड|१५\s*करोड|२०\s*करोड|12\s*cr|15\s*cr|20\s*cr/,
    
    // Circuit Breakers & Market Mechanics
    /\bnepse\b/, /नेप्से/, /circuit\s*(?:breaker|limit)?/, /सर्किट/, /halt\b/, /कारोबार\s*स्थगन/,
    /turnover/, /कारोबार\s*रकम/, /all-time\s*high/, /bullish/, /bearish/, /बुलिस/, /बेयरिस/,
    /capital\s*gains\s*tax/, /\bcgt\b/, /पुँजीगत\s*लाभ/, /कर\s*दर/,
    
    // Macro, Banking & Corporate Catalysts
    /budget/, /बजेट/, /finance\s*ministry/, /अर्थ\s*मन्त्रालय/, /inflation/, /मुद्रास्फीति/,
    /commercial\s*bank/, /वाणिज्य\s*बैंक/, /npl\b/, /खराब\s*कर्जा/, /merger/, /गाभ्ने/, /प्राप्ति/,

    // Dividends & High-Impact Corporate Actions
    /dividend/, /लाभांश/, /bonus\s*share/, /बोनस/, /cash\s*dividend/, /नगद\s*लाभांश/,
    /book\s*clos(?:ure|e)/, /बुक\s*क्लोज/, /right\s*share/, /हकप्रद/,
    /\bagm\b/, /साधारण\s*सभा/, /special\s*general\s*meeting/, /\bsgm\b/
  ];

  return highImpactPatterns.some(p => p.test(t));
};

/* ═══════════════════════════════════════════════════════════════════════════
   NEPSE CIRCUIT DETECTION HELPER (SEBON Fourth Amendment Bylaws 2082: ±15%)
   Strict user instruction: +circuit only with 15%
═══════════════════════════════════════════════════════════════════════════ */
const isCircuitStock = (s, direction = 'any') => {
  const chg = Number(s?.pChange) || 0;
  const dateStr = s?.date || s?.businessDate || '';
  const isPreRegime = Boolean(dateStr && dateStr < '2026-04-20');
  const threshold = isPreRegime ? 9.85 : 14.85;
  const isPos = chg >= threshold || (Boolean(s?.isCircuitHit) && chg > 0);
  const isNeg = chg <= -threshold || (Boolean(s?.isCircuitHit) && chg < 0);
  if (direction === 'pos') return isPos;
  if (direction === 'neg') return isNeg;
  return isPos || isNeg;
};

/* ═══════════════════════════════════════════════════════════════════════════
   HIGH-PERFORMANCE MEMOIZED WATCHLIST ROW
   Prevents layout thrashing, DOM mutations during scrolling, and frame drops
═══════════════════════════════════════════════════════════════════════════ */
const WatchlistStockRow = React.memo(function WatchlistStockRow({
  stock,
  cfg,
  rvol,
  isPriceMet,
  isRvolMet,
  isTriggered,
  pctToPivot,
  onStockClick,
  onToggleWatchlist,
  onConfigureAlert
}) {
  const sym = stock.symbol;
  const ltp = Number(stock.ltp || 0);
  const pCh = Number(stock.pChange || 0);
  const isBull = pCh >= 0;

  return (
    <div
      onClick={() => onStockClick(stock)}
      className={`watchlist-stock-row ${isTriggered ? 'triggered' : ''}`}
      style={{
        background: isTriggered ? 'rgba(16, 185, 129, 0.08)' : '#111827',
        border: isTriggered ? '1.5px solid rgba(16, 185, 129, 0.45)' : '1px solid rgba(255, 255, 255, 0.07)',
        borderRadius: 12,
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        cursor: 'pointer',
        transition: 'all 0.15s ease',
        boxShadow: '0 1px 3px rgba(0,0,0,0.2)'
      }}
    >
      {/* Primary Row: Symbol, Star, Sector | LTP & Change */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleWatchlist(sym);
            }}
            title="Remove from Watchlist"
            style={{
              background: 'rgba(251, 191, 36, 0.12)',
              border: '1px solid rgba(251, 191, 36, 0.3)',
              borderRadius: 8,
              padding: '6px',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fbbf24',
              flexShrink: 0,
              transition: 'transform 0.15s ease'
            }}
          >
            <Star size={16} fill="#fbbf24" />
          </button>
          
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 16, fontWeight: 800, color: '#f8fafc', fontFamily: 'var(--font-mono)', letterSpacing: '-0.01em' }}>
                {sym}
              </span>
              <span style={{
                fontSize: 12,
                color: '#94a3b8',
                background: 'rgba(255,255,255,0.06)',
                padding: '2px 7px',
                borderRadius: 6,
                fontWeight: 500,
                maxWidth: 140,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis'
              }}>
                {stock.sector || 'Others'}
              </span>
            </div>
            <div style={{ fontSize: 12.5, color: '#94a3b8', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 220 }}>
              {stock.name || stock.companyName || sym}
            </div>
          </div>
        </div>

        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <div style={{ fontSize: 16, fontWeight: 800, fontFamily: 'var(--font-mono)', color: '#ffffff' }}>
            Rs. {fmt(ltp)}
          </div>
          <span style={{
            fontSize: 12.5,
            fontWeight: 700,
            fontFamily: 'var(--font-mono)',
            padding: '2px 8px',
            borderRadius: 6,
            display: 'inline-block',
            marginTop: 3,
            background: isBull ? 'rgba(16, 185, 129, 0.15)' : 'rgba(244, 63, 94, 0.15)',
            color: isBull ? '#10b981' : '#f43f5e',
            border: `1px solid ${isBull ? 'rgba(16, 185, 129, 0.3)' : 'rgba(244, 63, 94, 0.3)'}`
          }}>
            {isBull ? '+' : ''}{pCh.toFixed(2)}%
          </span>
        </div>
      </div>

      {/* Secondary Row: Clean Setup Badge & RVOL Indicator + Alert Button */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingTop: 8,
        borderTop: '1px solid rgba(255,255,255,0.05)',
        gap: 8,
        flexWrap: 'wrap'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{
            fontSize: 12,
            fontWeight: 700,
            padding: '3px 8px',
            borderRadius: 6,
            background: isTriggered ? 'rgba(16, 185, 129, 0.2)' : isPriceMet ? 'rgba(245, 158, 11, 0.15)' : 'rgba(255, 255, 255, 0.05)',
            color: isTriggered ? '#34d399' : isPriceMet ? '#fbbf24' : '#cbd5e1',
            border: isTriggered ? '1px solid rgba(16, 185, 129, 0.4)' : isPriceMet ? '1px solid rgba(245, 158, 11, 0.35)' : '1px solid rgba(255, 255, 255, 0.08)'
          }}>
            {isTriggered ? '🔥 Breakout Ready' : isPriceMet ? '⚠️ Volume Lacking' : `⏳ Base (${pctToPivot}% to pivot)`}
          </span>
          <span style={{ fontSize: 12, color: '#94a3b8' }}>
            RVOL: <strong style={{ color: isRvolMet ? '#34d399' : '#f59e0b', fontFamily: 'var(--font-mono)' }}>{Number(rvol || 1).toFixed(2)}x</strong>
          </span>
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onConfigureAlert(stock);
          }}
          title="Configure Breakout Alert"
          style={{
            background: 'rgba(56, 189, 248, 0.1)',
            border: '1px solid rgba(56, 189, 248, 0.25)',
            borderRadius: 7,
            padding: '4px 10px',
            color: '#38bdf8',
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 12,
            fontWeight: 700,
            flexShrink: 0
          }}
        >
          <Bell size={13} />
          <span>Alert</span>
        </button>
      </div>
    </div>
  );
});

/* ═══════════════════════════════════════════════════════════════════════════
   CHANGE SUMMARY MODAL
═══════════════════════════════════════════════════════════════════════════ */
function ChangeSummaryModal({ stocks, initialTab = 'advanced', onClose, onSelectStock }) {
  const [tab, setTab] = useState(initialTab);
  const [search, setSearch] = useState('');
  const [sortField, setSortField] = useState('pChange');
  const [sortAsc, setSortAsc] = useState(false);

  const filtered = useMemo(() => {
    let list = [];
    const validStocks = stocks.filter(s => isPureNepseEquity(s));
    if (tab === 'advanced') list = validStocks.filter(s => (s.pChange || 0) > 0);
    else if (tab === 'declined') list = validStocks.filter(s => (s.pChange || 0) < 0);
    else if (tab === 'unchanged') list = validStocks.filter(s => (s.pChange || 0) === 0 && ((s.volume || 0) > 0 || (s.turnover || 0) > 0));
    else if (tab === 'circuit_pos') list = validStocks.filter(s => isCircuitStock(s, 'pos'));
    else if (tab === 'circuit_neg') list = validStocks.filter(s => isCircuitStock(s, 'neg'));

    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(s => s.symbol.toLowerCase().includes(q) || (s.name && s.name.toLowerCase().includes(q)) || (s.companyName && s.companyName.toLowerCase().includes(q)));
    }

    return list.sort((a, b) => {
      if (sortField === 'symbol') {
        const sA = String(a.symbol || '');
        const sB = String(b.symbol || '');
        return sortAsc ? sA.localeCompare(sB) : sB.localeCompare(sA);
      }
      let vA = a[sortField] || 0;
      let vB = b[sortField] || 0;
      return sortAsc ? vA - vB : vB - vA;
    });
  }, [stocks, tab, search, sortField, sortAsc]);

  const pureEquities = useMemo(() => stocks.filter(s => isPureNepseEquity(s)), [stocks]);

  const handleSort = (field) => {
    if (sortField === field) setSortAsc(!sortAsc);
    else {
      setSortField(field);
      setSortAsc(false);
    }
  };

  const drawerEl = (
    <div className="drawer-overlay" onClick={onClose}>
      <div className="drawer" style={{ maxHeight: '85vh', display: 'flex', flexDirection: 'column' }} onClick={e => e.stopPropagation()}>
        <div className="drawer-handle" />

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Activity style={{ width: 18, height: 18, color: 'var(--primary-light)' }} />
            <h3 style={{ fontSize: 16, fontWeight: 900, color: 'var(--text-primary)', margin: 0 }}>Change Summary</h3>
          </div>
          <button onClick={onClose} style={{ background: 'rgba(255,255,255,0.06)', border: 'none', borderRadius: 8, padding: 6, cursor: 'pointer', color: 'var(--text-muted)' }}>
            <X style={{ width: 16, height: 16 }} />
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6, padding: '10px 14px', overflowX: 'auto', borderBottom: '1px solid var(--border)' }}>
          {[
            { id: 'advanced', label: 'Advanced', count: pureEquities.filter(s => (s.pChange || 0) > 0).length, color: 'var(--bull)' },
            { id: 'declined', label: 'Declined', count: pureEquities.filter(s => (s.pChange || 0) < 0).length, color: '#F43F5E' },
            { id: 'unchanged', label: 'Unchanged', count: pureEquities.filter(s => (s.pChange || 0) === 0 && ((s.volume || 0) > 0 || (s.turnover || 0) > 0)).length, color: 'var(--text-muted)' },
            { id: 'circuit_pos', label: '+ve Circuit (15%)', count: pureEquities.filter(s => isCircuitStock(s, 'pos')).length, color: 'var(--bull)' },
            { id: 'circuit_neg', label: '-ve Circuit (15%)', count: pureEquities.filter(s => isCircuitStock(s, 'neg')).length, color: '#F43F5E' },
          ].map(t => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              style={{
                background: tab === t.id ? 'var(--primary)' : 'rgba(255,255,255,0.04)',
                border: `1px solid ${tab === t.id ? 'var(--primary)' : 'var(--border)'}`,
                color: tab === t.id ? '#fff' : 'var(--text-secondary)',
                borderRadius: 10, padding: '6px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 6
              }}
            >
              <span>{t.label}</span>
              <span style={{ fontSize: 12, fontWeight: 900, background: 'rgba(0,0,0,0.25)', padding: '1px 6px', borderRadius: 6, color: tab === t.id ? '#fff' : t.color }}>
                {t.count}
              </span>
            </button>
          ))}
        </div>

        <div style={{ padding: '8px 14px' }}>
          <div className="search-wrap">
            <Search className="search-icon" style={{ width: 14, height: 14 }} />
            <input
              className="input"
              style={{ paddingLeft: 34, paddingRight: search ? 32 : 12, height: 36, fontSize: 12, width: '100%' }}
              placeholder="Search symbol..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && filtered.length > 0) {
                  e.preventDefault();
                  onSelectStock(filtered[0]);
                  onClose();
                }
              }}
            />
            {search && (
              <button
                type="button"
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
                style={{
                  position: 'absolute',
                  right: 10,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'rgba(255, 255, 255, 0.15)',
                  border: 'none',
                  borderRadius: '50%',
                  width: 22,
                  height: 22,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  color: '#cbd5e1',
                  fontSize: 12,
                  fontWeight: 'bold',
                  lineHeight: 1,
                  zIndex: 10,
                  transition: 'all 0.15s ease'
                }}
                aria-label="Clear search"
                title="Clear search"
              >
                ✕
              </button>
            )}
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '0 14px 14px' }}>
          <div style={{
            display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr 1fr 1fr 1fr',
            fontSize: 12, fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase',
            padding: '8px 4px', borderBottom: '1px solid var(--border)', position: 'sticky', top: 0,
            background: 'var(--bg-elevated)', zIndex: 5
          }}>
            <span onClick={() => handleSort('symbol')} style={{ cursor: 'pointer' }}>SYM</span>
            <span onClick={() => handleSort('ltp')} style={{ textAlign: 'right', cursor: 'pointer' }}>LTP</span>
            <span onClick={() => handleSort('high')} style={{ textAlign: 'right', cursor: 'pointer' }}>HIGH</span>
            <span onClick={() => handleSort('low')} style={{ textAlign: 'right', cursor: 'pointer' }}>LOW</span>
            <span onClick={() => handleSort('change')} style={{ textAlign: 'right', cursor: 'pointer' }}>CH</span>
            <span onClick={() => handleSort('pChange')} style={{ textAlign: 'right', cursor: 'pointer' }}>CH %</span>
          </div>

          {filtered.map(s => {
            const isBull = (s.pChange || 0) >= 0;
            const col = isBull ? 'var(--bull)' : '#F43F5E';
            return (
              <div
                key={s.symbol}
                onClick={() => { onSelectStock(s); onClose(); }}
                style={{
                  display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr 1fr 1fr 1fr',
                  padding: '10px 4px', borderBottom: '1px solid rgba(255,255,255,0.03)',
                  alignItems: 'center', fontSize: 12, cursor: 'pointer', transition: 'background 0.15s'
                }}
                onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.03)'}
                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
              >
                <div style={{ fontWeight: 800, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                  {s.symbol}
                  {/* C3: Liquidity badge */}
                  {s.isIlliquid && (
                    <span style={{ fontSize: 12, fontWeight: 800, padding: '1px 5px', borderRadius: 8, background: 'rgba(239,68,68,0.15)', border: '1px solid rgba(239,68,68,0.3)', color: '#f87171' }} title={s.liquidityWarning}>
                      ILLIQUID
                    </span>
                  )}
                  {!s.isIlliquid && s.liquidityClass === 'LOW' && (
                    <span style={{ fontSize: 12, fontWeight: 700, padding: '1px 5px', borderRadius: 8, background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.25)', color: '#fbbf24' }} title={s.liquidityWarning}>
                      LOW LIQ
                    </span>
                  )}
                </div>

                <div style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', fontWeight: 700 }}>{fmt(s.ltp)}</div>
                <div style={{ textAlign: 'right', color: 'var(--text-muted)' }}>{fmt(s.high || s.ltp)}</div>
                <div style={{ textAlign: 'right', color: 'var(--text-muted)' }}>{fmt(s.low || s.ltp)}</div>
                <div style={{ textAlign: 'right', color: col, fontWeight: 700 }}>{isBull ? '+' : ''}{fmt(s.change)}</div>
                <div style={{ textAlign: 'right', color: col, fontWeight: 800 }}>{isBull ? '+' : ''}{(s.pChange || 0).toFixed(2)}%</div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(drawerEl, document.body);
  }
  return drawerEl;
}

/* ═══════════════════════════════════════════════════════════════════════════
   SUB-INDICES SELECTION MODAL
═══════════════════════════════════════════════════════════════════════════ */
function SubIndicesModal({ indices, selectedIndex, onSelectIndex, onClose }) {
  const list = [
    { name: "NEPSE Index", key: "nepse", val: indices.nepse },
    { name: "Float Index", key: "float", val: indices.float },
    { name: "Sensitive Index", key: "sensitive", val: indices.sensitive },
    { name: "Sensitive Float", key: "sensitiveFloat", val: indices.sensitiveFloat },
    ...(Array.isArray(indices?.subIndices) ? indices.subIndices : []).map(s => ({ name: s.index || s.name, key: s.index || s.name, val: s }))
  ];

  const drawerEl = (
    <div className="drawer-overlay" onClick={onClose}>
      <div className="drawer" style={{ maxHeight: '80vh', display: 'flex', flexDirection: 'column' }} onClick={e => e.stopPropagation()}>
        <div className="drawer-handle" />

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
          <h3 style={{ fontSize: 16, fontWeight: 900, color: 'var(--text-primary)', margin: 0 }}>Market Indices & Sub-Indices</h3>
          <button onClick={onClose} style={{ background: 'rgba(255,255,255,0.06)', border: 'none', borderRadius: 8, padding: 6, cursor: 'pointer', color: 'var(--text-muted)' }}>
            <X style={{ width: 16, height: 16 }} />
          </button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: 14 }}>
          {list.map(item => {
            const data = item.val || {};
            const isBull = (data.pChange || 0) >= 0;
            const col = isBull ? 'var(--bull)' : '#F43F5E';
            const isSelected = selectedIndex === item.name;

            return (
              <div
                key={item.key}
                onClick={() => { onSelectIndex(item); onClose(); }}
                style={{
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                  padding: '12px 14px', marginBottom: 6, borderRadius: 12, cursor: 'pointer',
                  background: isSelected ? 'rgba(91,94,244,0.12)' : 'rgba(255,255,255,0.02)',
                  border: `1px solid ${isSelected ? 'var(--primary)' : 'var(--border)'}`
                }}
              >
                <div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: isSelected ? 'var(--primary-light)' : 'var(--text-primary)' }}>
                    {item.name}
                  </div>
                  {data.open && data.high && (Number(data.open) !== Number(data.value) || Number(data.high) !== Number(data.value)) ? (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                      Open: {fmt(data.open)} · High: {fmt(data.high)}{data.low ? ` · Low: ${fmt(data.low)}` : ''}
                    </div>
                  ) : (
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                      Sector Sub-Index
                    </div>
                  )}
                </div>

                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 13.5, fontWeight: 900, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>
                    {fmt(data.value)}
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 800, color: col }}>
                    {isBull ? '+' : ''}{fmt(data.change)} ({isBull ? '+' : ''}{(data.pChange || 0).toFixed(2)}%)
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(drawerEl, document.body);
  }
  return drawerEl;
}

/* ═══════════════════════════════════════════════════════════════════════════
   DECOUPLED ULTRA-LOW-LATENCY SEARCH BAR (0ms typing lag)
═══════════════════════════════════════════════════════════════════════════ */
const TopSearchBar = React.memo(function TopSearchBar({
  onSearchChange,
  onClear,
  unifiedSearchUniverse,
  topSearchResults,
  isSearching,
  setIsSearching,
  topSearch,
  handleStockClick,
  setActiveHeroIndex
}) {
  const [inputValue, setInputValue] = useState('');
  const debounceTimer = useRef(null);
  const searchContainerRef = useRef(null);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      const target = e.target;
      if (searchContainerRef.current && target instanceof Node && !searchContainerRef.current.contains(target)) {
        setIsSearching(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('touchstart', handleOutsideClick, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('touchstart', handleOutsideClick);
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    };
  }, [setIsSearching]);

  // Instant 0ms local filtering from inputValue so dropdown never lags or disappears behind startTransition/debounce
  const activeQuery = inputValue.trim();
  const displayResults = useMemo(() => {
    if (!activeQuery) return [];
    const q = activeQuery.toLowerCase();
    const exact = [];
    const startsWithSym = [];
    const containsSym = [];
    const startsWithName = [];
    const containsName = [];

    for (let i = 0; i < unifiedSearchUniverse.length; i++) {
      const s = unifiedSearchUniverse[i];
      if (!s) continue;
      const sym = String(s.symbol || '').trim().toLowerCase();
      const name = String(s.name || s.companyName || '').toLowerCase();
      if (sym === q) exact.push(s);
      else if (sym.startsWith(q)) startsWithSym.push(s);
      else if (sym.includes(q)) containsSym.push(s);
      else if (name.startsWith(q)) startsWithName.push(s);
      else if (name.includes(q)) containsName.push(s);
    }
    return [...exact, ...startsWithSym, ...containsSym, ...startsWithName, ...containsName].slice(0, 20);
  }, [unifiedSearchUniverse, activeQuery]);

  const onChange = (e) => {
    const val = e.target.value;
    setInputValue(val);
    if (!isSearching) setIsSearching(true);
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => {
      React.startTransition(() => {
        onSearchChange(val);
      });
    }, 180);
  };

  const handleClear = () => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    setInputValue('');
    onClear();
  };

  const handleSubmit = (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    const q = (inputValue || topSearch).trim().toLowerCase();
    if (!q) return;
    let match = displayResults[0] || unifiedSearchUniverse.find(s => s.symbol && s.symbol.toLowerCase() === q);
    if (!match && topSearchResults.length > 0) match = topSearchResults[0];
    if (!match) {
      match = unifiedSearchUniverse.find(s =>
        (s.symbol && s.symbol.toLowerCase().startsWith(q)) ||
        (s.symbol && s.symbol.toLowerCase().includes(q)) ||
        (s.name && s.name.toLowerCase().includes(q)) ||
        (s.companyName && s.companyName.toLowerCase().includes(q))
      );
    }
    if (match) {
      handleStockClick(match);
      handleClear();
      setIsSearching(false);
    }
  };

  return (
    <div ref={searchContainerRef} style={{ position: 'relative', marginBottom: 10, zIndex: 1000 }}>
      <form onSubmit={handleSubmit} action="#" style={{ width: '100%', margin: 0, padding: 0 }}>
        <div style={{
          display: 'flex', alignItems: 'center', background: '#0f172a',
          border: '1px solid var(--border)', borderRadius: 14, padding: '2px 12px',
          boxShadow: '0 4px 20px rgba(0,0,0,0.25)'
        }}>
          <Search style={{ width: 16, height: 16, color: 'var(--text-muted)', marginRight: 8, flexShrink: 0 }} />
          <input
            type="search"
            className="input"
            style={{
              border: 'none', background: 'transparent', padding: '10px 0',
              fontSize: 15, fontWeight: 600, color: 'var(--text-primary)', flex: 1, minWidth: 0, outline: 'none'
            }}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="characters"
            spellCheck={false}
            enterKeyHint="search"
            data-form-type="other"
            placeholder="Search 350+ NEPSE stocks..."
            value={inputValue}
            onChange={onChange}
            onFocus={() => setIsSearching(true)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                handleSubmit(e);
              } else if (e.key === 'Escape') {
                setIsSearching(false);
                e.currentTarget.blur();
              }
            }}
          />
          {inputValue && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleClear();
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleClear();
              }}
              style={{
                background: 'rgba(255,255,255,0.15)', border: 'none', borderRadius: '50%',
                width: 24, height: 24, display: 'flex', alignItems: 'center', justifyContent: 'center',
                cursor: 'pointer', color: '#cbd5e1', flexShrink: 0, marginLeft: 6, zIndex: 10
              }}
              title="Clear search"
              aria-label="Clear search"
            >
              <X style={{ width: 14, height: 14 }} />
            </button>
          )}
        </div>
      </form>

      {/* Instant Search Results Dropdown Overlay */}
      {isSearching && activeQuery && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 6px)', left: 0, right: 0,
          background: 'var(--bg-elevated)', border: '1px solid var(--border)',
          borderRadius: 14, zIndex: 10000, overflowX: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.95)',
          maxHeight: 360, overflowY: 'auto', WebkitOverflowScrolling: 'touch'
        }}>
          <div style={{ padding: '8px 12px', fontSize: 12, fontWeight: 800, color: 'var(--text-muted)', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span>MATCHING SECURITIES ({displayResults.length})</span>
            <span onClick={() => setIsSearching(false)} style={{ cursor: 'pointer', color: 'var(--primary-light)', fontWeight: 800 }}>Close ✕</span>
          </div>

          {displayResults.map(s => {
            const isBull = (s.pChange || 0) >= 0;
            return (
              <div
                key={s.symbol}
                onClick={() => {
                  handleStockClick(s);
                  handleClear();
                  setIsSearching(false);
                }}
                style={{
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                  padding: '10px 14px', borderBottom: '1px solid rgba(255,255,255,0.03)',
                  cursor: 'pointer', transition: 'background 0.15s'
                }}
                onMouseEnter={e => e.currentTarget.style.background = 'rgba(255,255,255,0.06)'}
                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
              >
                <div style={{ flex: 1, minWidth: 0, marginRight: 10 }}>
                  <div style={{ fontSize: 14, fontWeight: 900, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                    {s.symbol}
                    {String(s.symbol || '').trim().toLowerCase() === activeQuery.toLowerCase() && (
                      <span style={{ fontSize: 12, fontWeight: 900, padding: '1px 6px', borderRadius: 4, background: 'rgba(16, 185, 129, 0.2)', color: '#34d399', border: '1px solid rgba(16, 185, 129, 0.4)' }}>
                        EXACT MATCH
                      </span>
                    )}
                    <span className="badge badge-primary" style={{ fontSize: 12 }}>{s.sector}</span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {s.name || s.companyName}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 14, fontWeight: 900, fontFamily: 'var(--font-mono)', color: 'var(--text-primary)' }}>
                      Rs. {fmt(s.ltp)}
                    </div>
                    {s.isUntraded ? (
                      <span style={{ fontSize: 12, fontWeight: 700, padding: '1px 5px', borderRadius: 4, background: 'rgba(255,255,255,0.08)', color: 'var(--text-muted)' }}>
                        Un-traded
                      </span>
                    ) : (
                      <div style={{ fontSize: 12, fontWeight: 800, color: isBull ? 'var(--bull)' : '#F43F5E' }}>
                        {isBull ? '+' : ''}{(s.pChange || 0).toFixed(2)}%
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setActiveHeroIndex({
                        name: s.name || s.companyName || s.symbol,
                        symbol: s.symbol,
                        key: s.symbol,
                        val: {
                          value: s.ltp,
                          change: s.change,
                          pChange: s.pChange,
                          prevClose: s.prevClose,
                          turnover: s.turnover,
                          volume: s.volume
                        },
                        isStock: true
                      });
                      handleClear();
                      setIsSearching(false);
                    }}
                    style={{
                      background: 'rgba(56, 189, 248, 0.15)',
                      border: '1px solid rgba(56, 189, 248, 0.35)',
                      borderRadius: 6,
                      padding: '4px 8px',
                      fontSize: 12,
                      fontWeight: 800,
                      color: '#38bdf8',
                      cursor: 'pointer'
                    }}
                    title={`Set ${s.symbol} on Hero Chart`}
                  >
                    Hero ⚡
                  </button>
                </div>
              </div>
            );
          })}

          {displayResults.length === 0 && (
            <div style={{ padding: '24px 14px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
              No stock found matching "{activeQuery}".
            </div>
          )}
        </div>
      )}
    </div>
  );
});

/* ═══════════════════════════════════════════════════════════════════════════
   MAIN DASHBOARD COMPONENT
═══════════════════════════════════════════════════════════════════════════ */
function Dashboard({
  stocks: rawStocks = [],
  indices: rawIndices = {},
  onRefresh,
  isRefreshing,
  triggerTick,
  apiStatus,
  marketStatus,
  lastSyncTime,
  onSelectStock,
  onOpenCalendar,
  isVisible = true,
  hasOpenModal = false
}) {
  const stocks = Array.isArray(rawStocks) ? rawStocks : [];
  const indices = (rawIndices && typeof rawIndices === 'object') ? rawIndices : {};
  const [selectedStock, setSelectedStock] = useState(null);
  const [breadthModalTab, setBreadthModalTab] = useState(null);
  const [breadthFilter, setBreadthFilter] = useState(null); // 'advanced' | 'declined' | 'unchanged' | 'circuit_pos' | 'circuit_neg'
  const [showIntelligence, setShowIntelligence] = useState(false);
  const [showSubIndicesModal, setShowSubIndicesModal] = useState(false);
  const [showSignalTrackerModal, setShowSignalTrackerModal] = useState(false);
  // Local localStorage-backed stats (immediate, zero latency)
  const signalTrackerStats = useMemo(() => {
    try {
      return getSignalStats();
    } catch (_) {
      return null;
    }
  }, [stocks, showSignalTrackerModal]);

  // BUG FIX (Dashboard badge 0% Win Rate): Also load backend summary for the dashboard badge.
  // The local signalTracker uses localStorage and may show 0% when the SQLite backend has real data.
  const [backendTrackerSummary, setBackendTrackerSummary] = useState(null);
  useEffect(() => {
    let active = true;
    // Only fetch once per session (module-level cache)
    if (window._dashboardBackendWinRate != null) {
      setBackendTrackerSummary(window._dashboardBackendWinRate);
      return;
    }
    import('../utils/liveData.js').then(({ getProxyBase }) => {
      const base = getProxyBase();
      fetch(`${base}/api/radar/signal-track-record`, { cache: 'no-store' })
        .then(r => r.ok ? r.json() : null)
        .then(data => {
          if (!active || !data?.summary) return;
          const s = data.summary;
          const summary = {
            total: s.totalSignals ?? 0,
            openCount: s.openSignals ?? 0,
            closedCount: s.closedSignals ?? 0,
            winRate: s.verifiedWinRatePct != null ? Math.round(s.verifiedWinRatePct) : null,
          };
          window._dashboardBackendWinRate = summary;
          setBackendTrackerSummary(summary);
        })
        .catch(() => {});
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  // Merge: backend takes precedence for win rate display; local provides open signal count
  const effectiveTrackerStats = useMemo(() => {
    if (backendTrackerSummary && (backendTrackerSummary.total > 0 || backendTrackerSummary.closedCount > 0)) {
      return {
        ...backendTrackerSummary,
        // Fall back to local open count if backend doesn't have it
        openCount: backendTrackerSummary.openCount || signalTrackerStats?.openCount || 0,
      };
    }
    return signalTrackerStats;
  }, [backendTrackerSummary, signalTrackerStats]);
  const [showTVModal, setShowTVModal] = useState(false);
  const [isHeroFullscreen, setIsHeroFullscreen] = useState(false);

  const { setActiveTab } = useNavigation();

  // Watchlist State
  const [watchlist, setWatchlist] = useState(() => getWatchlist());

  useEffect(() => {
    if (stocks && stocks.length > 50) {
      computeLiveSectorMedians(stocks, classifySector);
      evaluateOpenSignals(stocks);
    }
  }, [stocks]);

  useEffect(() => {
    const handleWatchlistChange = () => {
      setWatchlist(getWatchlist());
    };
    window.addEventListener('nepse_watchlist_updated', handleWatchlistChange);
    window.addEventListener('watchlist_updated', handleWatchlistChange);
    return () => {
      window.removeEventListener('nepse_watchlist_updated', handleWatchlistChange);
      window.removeEventListener('watchlist_updated', handleWatchlistChange);
    };
  }, []);

  const handleToggleWatchlist = (symbol) => {
    const res = toggleWatchlist(symbol);
    if (!res.isWatched) {
      try {
        deleteWatchlistAlertConfig(symbol);
        setAlertConfigs(getAllWatchlistAlertConfigs());
      } catch (_) {}
    }
    setWatchlist(res.watchlist);
  };

  // ── Breakout Alert State & Live Evaluator ──
  const [activeBreakoutToast, setActiveBreakoutToast] = useState(null);
  const [alertModalStock, setAlertModalStock] = useState(null);
  const [alertConfigs, setAlertConfigs] = useState(() => getAllWatchlistAlertConfigs());
  const [backtestCacheVersion, setBacktestCacheVersion] = useState(0);

  useEffect(() => {
    const handleAlertsUpdated = () => {
      setAlertConfigs(getAllWatchlistAlertConfigs());
    };
    const handleAlertTriggered = (e) => {
      if (e.detail) {
        setActiveBreakoutToast(e.detail);
      }
    };
    window.addEventListener('nepse_watchlist_alerts_updated', handleAlertsUpdated);
    window.addEventListener('nepse_breakout_alert_triggered', handleAlertTriggered);
    return () => {
      window.removeEventListener('nepse_watchlist_alerts_updated', handleAlertsUpdated);
      window.removeEventListener('nepse_breakout_alert_triggered', handleAlertTriggered);
    };
  }, []);

  // Watched symbols: Strictly only scrips currently kept in user's active watchlist
  const watchedOrAlertSymbols = useMemo(() => {
    return Array.from(new Set(
      (watchlist || []).map(w => String(w).toUpperCase().trim()).filter(Boolean)
    ));
  }, [watchlist]);

  // Background warming of price history for watched stocks to guarantee accurate RVOL calculation
  useEffect(() => {
    if (!watchedOrAlertSymbols || watchedOrAlertSymbols.length === 0) return;
    let isCancelled = false;

    const warmWatchedHistories = async () => {
      let anyUpdated = false;
      for (const sym of watchedOrAlertSymbols) {
        if (isCancelled) break;
        const cached = getCachedRealPriceHistory(sym);
        if (!cached || cached.length < 5) {
          try {
            await fetchPriceHistory(sym, 60);
            anyUpdated = true;
          } catch (_) {}
        }
      }
      if (anyUpdated && !isCancelled) {
        setBacktestCacheVersion(v => v + 1);
      }
    };

    warmWatchedHistories();
    return () => { isCancelled = true; };
  }, [watchedOrAlertSymbols]);

  // Periodic evaluation of watched & alert stocks against breakout conditions
  useEffect(() => {
    if (!stocks || stocks.length === 0 || watchedOrAlertSymbols.length === 0) return;
    evaluateWatchlistAlerts(stocks, watchedOrAlertSymbols, (triggeredPayload) => {
      setActiveBreakoutToast(triggeredPayload);
    });
  }, [stocks, watchedOrAlertSymbols, backtestCacheVersion]);

  // Auto-dismiss toast after 15 seconds
  useEffect(() => {
    if (!activeBreakoutToast) return;
    const timer = setTimeout(() => setActiveBreakoutToast(null), 15000);
    return () => clearTimeout(timer);
  }, [activeBreakoutToast]);

  // ── Upper Dashboard Scrolling News & Watchlist Breakout Items ──
  const [dashboardNews, setDashboardNews] = useState([]);

  useEffect(() => {
    let isCancelled = false;
    const loadNews = async () => {
      try {
        const newsItems = await servicesApi.fetchMarketNews();
        if (!isCancelled && Array.isArray(newsItems) && newsItems.length > 0) {
          setDashboardNews(newsItems.slice(0, 15));
        }
      } catch (_) {}
    };
    loadNews();
    const timer = setInterval(loadNews, 180000);
    return () => { isCancelled = true; clearInterval(timer); };
  }, []);

  const tickerBreakoutItems = useMemo(() => {
    if (!stocks || stocks.length === 0) return [];
    
    const watchedSet = new Set((watchedOrAlertSymbols || []).map(s => String(s).toUpperCase().trim()));
    if (watchedSet.size === 0) return [];

    const breakouts = [];
    const seen = new Set();
    
    // Only Watched/Alert stocks breaking out in terms of price and volume
    for (const stock of stocks) {
      const sym = String(stock?.symbol || '').toUpperCase().trim();
      if (!watchedSet.has(sym) || seen.has(sym)) continue;
      
      const cfg = alertConfigs[sym] || deriveDefaultBreakoutPlan(stock);
      const ltp = Number(stock?.ltp || 0);
      const pChange = Number(stock?.pChange || 0);
      const rvol = calculateStockRvol(stock);
      const targetPrice = Number(cfg?.breakoutPrice || (stock?.high20 > ltp ? stock.high20 : (ltp > 0 ? +(ltp * 1.025).toFixed(1) : 100)));
      const targetRvol = Number(cfg?.rvolThreshold || 1.3);
      
      // Price condition: current price cleared target breakout price OR strong advance near high20
      const isPriceBreakout = (ltp >= targetPrice) || (pChange >= 1.5 && (Boolean(stock?.isBreakout) || (stock?.high20 && ltp >= stock.high20 * 0.99)));
      
      // Volume condition: RVOL >= target threshold, or volumeSurgeRatio >= 1.3, or volumeShocker
      const isVolumeBreakout = (rvol >= targetRvol) || (rvol >= 1.3) || (Number(stock?.volumeSurgeRatio || 0) >= 1.3) || Boolean(stock?.isVolumeShocker);
      
      const isAlertActive = Boolean(cfg?.triggeredToday) || (activeBreakoutToast?.symbol === sym);
      
      if ((isPriceBreakout && isVolumeBreakout && pChange > 0) || (isAlertActive && pChange > 0)) {
        seen.add(sym);
        breakouts.push({
          stock,
          symbol: sym,
          name: stock?.name || stock?.companyName || sym,
          ltp,
          pChange,
          rvol,
          volume: Number(stock?.volume || stock?.totalTradedQuantity || 0)
        });
      }
    }

    if (activeBreakoutToast?.symbol && !seen.has(activeBreakoutToast.symbol) && watchedSet.has(activeBreakoutToast.symbol.toUpperCase())) {
      const st = stocks.find(s => s.symbol === activeBreakoutToast.symbol) || {
        symbol: activeBreakoutToast.symbol,
        ltp: activeBreakoutToast.ltp
      };
      const ltp = Number(activeBreakoutToast.ltp || st?.ltp || 0);
      const toastPChange = Number(activeBreakoutToast?.pChange ?? st?.pChange ?? 0);
      if (toastPChange > 0) {
        seen.add(activeBreakoutToast.symbol);
        breakouts.unshift({
          stock: st,
          symbol: activeBreakoutToast.symbol,
          name: activeBreakoutToast.stockName || activeBreakoutToast.symbol,
          ltp,
          pChange: toastPChange,
          rvol: Number(activeBreakoutToast.rvol || 1.5),
          volume: Number(st?.volume || st?.totalTradedQuantity || 0)
        });
      }
    }

    return breakouts;
  }, [stocks, watchedOrAlertSymbols, alertConfigs, activeBreakoutToast]);

  const watchlistBreakoutItems = tickerBreakoutItems;

  const highImpactNews = useMemo(() => {
    if (!dashboardNews || dashboardNews.length === 0) return [];
    return dashboardNews.filter(n => isHighImpactNepseHeadline(n.title));
  }, [dashboardNews]);

  const newsTickerItems = useMemo(() => {
    if (highImpactNews.length > 0) {
      return highImpactNews.slice(0, 10).map((n, i) => ({
        id: `news_${i}`,
        type: 'news',
        title: n.title,
        source: n.source || 'NEPSE Macro',
        url: n.url || n.link || null
      }));
    }
    return [
      { id: 'def_1', type: 'macro', title: 'NRB Monetary Stance: Interbank liquidity surplus and policy rate corridors support institutional equity capital rotation', source: 'NRB Policy' },
      { id: 'def_2', type: 'sebon', title: 'SEBON Directive: Daily individual stock circuit threshold operating strictly under ±15% band', source: 'SEBON Circular' },
      { id: 'def_3', type: 'banking', title: 'Commercial Banks: CD ratio comfortably under 90% regulatory ceiling; margin loan financing active', source: 'Banking Desk' },
      { id: 'def_4', type: 'exchange', title: 'NEPSE Protocol: Dual-gate volume surge confirmation (RVOL ≥1.5x) active to filter breakout setups', source: 'Exchange Desk' }
    ];
  }, [highImpactNews]);




  // Hook back handlers for local modals
  useBackHandler(() => {
    if (isHeroFullscreen) { handleToggleHeroFullscreen(); return true; }
    if (showSignalTrackerModal) { setShowSignalTrackerModal(false); return true; }
    if (breadthModalTab) { setBreadthModalTab(null); return true; }
    if (showSubIndicesModal) { setShowSubIndicesModal(false); return true; }
    if (showTVModal) { setShowTVModal(false); return true; }
    return false;
  }, Boolean(isVisible && (isHeroFullscreen || showSignalTrackerModal || breadthModalTab || showSubIndicesModal || showTVModal)), 30);

  // Ensure fullscreen & landscape lock are always released on unmount
  useEffect(() => {
    return () => {
      try {
        if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
        if (window.screen?.orientation?.unlock) window.screen.orientation.unlock();
      } catch (_) {}
    };
  }, []);

  const [sniperFocusMode, setSniperFocusMode] = useState(() => getSniperFocusMode());
  const [showLegacyPickers, setShowLegacyPickers] = useState(false);

  useEffect(() => {
    const onSniperModeChanged = (e) => {
      if (e?.detail && typeof e.detail.enabled === 'boolean') {
        setSniperFocusMode(e.detail.enabled);
      } else {
        setSniperFocusMode(getSniperFocusMode());
      }
    };
    window.addEventListener(SNIPER_MODE_EVENT, onSniperModeChanged);
    return () => window.removeEventListener(SNIPER_MODE_EVENT, onSniperModeChanged);
  }, []);

  const primeDailyPickRef = useRef(null);

  const handleStockClick = (stock) => {
    if (!stock) return;
    const sym = String(typeof stock === 'string' ? stock : (stock.symbol || stock.scrip || '')).toUpperCase().trim();
    let targetStock = typeof stock === 'string' ? { symbol: sym } : { ...stock };
    
    const foundMaster = Array.isArray(stocks) ? stocks.find(s => String(s?.symbol || '').toUpperCase().trim() === sym) : null;
    if (foundMaster) {
      targetStock = { ...foundMaster, ...targetStock };
    }

    const currentPrimePick = primeDailyPickRef.current;
    if (currentPrimePick && String(currentPrimePick.symbol || '').toUpperCase().trim() === sym) {
      targetStock = {
        ...targetStock,
        ...currentPrimePick,
        isPlanVerified: true,
        companyName: targetStock.companyName || targetStock.name || currentPrimePick.companyName || sym,
        sector: (targetStock.sector && targetStock.sector !== 'Unknown' && targetStock.sector !== 'NEPSE') 
          ? targetStock.sector 
          : (currentPrimePick.sector && currentPrimePick.sector !== 'Unknown' ? currentPrimePick.sector : 'Commercial Banks')
      };
    }

    if (onSelectStock) {
      onSelectStock(targetStock);
    } else {
      setSelectedStock(targetStock);
    }
  };

  const handleOpenSwingScreener = useCallback(() => {
    try {
      localStorage.setItem('open_service_id', 'swing-trade-selector');
      window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'swing-trade-selector', directJump: true, fromOtherTab: true } }));
    } catch (_) {}
    setActiveTab('services', { directServiceJump: true });
  }, [setActiveTab]);

  const handleToggleHeroFullscreen = () => {
    if (!isHeroFullscreen) {
      setIsHeroFullscreen(true);
      try {
        if (document.documentElement.requestFullscreen) {
          document.documentElement.requestFullscreen().catch(() => {});
        }
        if (window.screen?.orientation?.lock) {
          window.screen.orientation.lock('landscape').catch(() => {});
        }
      } catch (e) {}
    } else {
      setIsHeroFullscreen(false);
      try {
        if (document.exitFullscreen && document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
        if (window.screen?.orientation?.unlock) {
          window.screen.orientation.unlock();
        }
      } catch (e) {}
    }
  };

  // Dynamic Nepal Standard Time (NPT) Formatter
  const formattedTimestamp = useMemo(() => {
    const d = lastSyncTime ? new Date(lastSyncTime) : new Date();
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Kathmandu',
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        hour12: true
      }).format(d);
    } catch (e) {
      return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
    }
  }, [lastSyncTime]);

  // Top Search State decoupled from fast typing in TopSearchBar
  const [topSearch, setTopSearch] = useState('');
  const [isSearching, setIsSearching] = useState(false);

  const handleSearchChange = useCallback((val) => {
    setTopSearch(val);
  }, []);

  const clearTopSearch = useCallback(() => {
    setTopSearch('');
    setIsSearching(false);
  }, []);

  // Hero Chart State
  const [heroTimeframe, setHeroTimeframe] = useState('1D');
  const [heroChartMode, setHeroChartMode] = useState('line');
  const [heroChartLoading, setHeroChartLoading] = useState(false);
  const [activeHeroIndex, setActiveHeroIndex] = useState(() => {
    const cached = getCachedIndices();
    const fallbackNepse = (cached?.nepse?.value > 0) ? cached.nepse : (DEFAULT_OFFICIAL_INDICES?.nepse || { value: 0, change: 0, pChange: 0, turnover: 0 });
    return {
      name: "NEPSE Index",
      key: "nepse",
      val: (indices?.nepse?.value > 0 && !indices?.isPlaceholder) ? indices.nepse : fallbackNepse
    };
  });

  // Synchronize activeHeroIndex when live indices or stocks prop updates
  useEffect(() => {
    if (activeHeroIndex?.isStock) return;
    if (indices && !indices.isPlaceholder) {
      if ((activeHeroIndex.key === 'nepse' || activeHeroIndex.name === 'NEPSE Index') && indices.nepse && indices.nepse.value > 0) {
        if (activeHeroIndex.val?.reconciledWithIntraday && !indices.nepse.reconciledWithIntraday && !indices.isClosing && Math.abs(Number(indices.nepse.value) - Number(activeHeroIndex.val.value)) > 0.01) {
          return;
        }
        setActiveHeroIndex(prev => {
          if (prev.key === 'nepse' && prev.name === 'NEPSE Index' &&
              prev.val?.value === indices.nepse.value &&
              prev.val?.change === indices.nepse.change &&
              prev.val?.turnover === indices.nepse.turnover) {
            return prev;
          }
          return {
            ...prev,
            name: "NEPSE Index",
            key: "nepse",
            val: indices.nepse
          };
        });
      } else if (indices[activeHeroIndex.key]) {
        const nextVal = indices[activeHeroIndex.key];
        setActiveHeroIndex(prev => {
          if (prev.val?.value === nextVal?.value && prev.val?.change === nextVal?.change && prev.val?.turnover === nextVal?.turnover) {
            return prev;
          }
          return { ...prev, val: nextVal };
        });
      } else if (Array.isArray(indices.subIndices)) {
        const found = indices.subIndices.find(s => (s.index || s.name) === activeHeroIndex.name || (s.index || s.name) === activeHeroIndex.key);
        if (found) {
          setActiveHeroIndex(prev => {
            if (prev.val?.value === found?.value && prev.val?.change === found?.change && prev.val?.turnover === found?.turnover) {
              return prev;
            }
            return { ...prev, val: found };
          });
        }
      }
    }
  }, [indices, activeHeroIndex?.isStock]);

  // Synchronize individual equity hero stock when live stocks update
  useEffect(() => {
    if (activeHeroIndex?.isStock && activeHeroIndex.symbol && Array.isArray(stocks)) {
      const sym = String(activeHeroIndex.symbol).toUpperCase().trim();
      const found = stocks.find(s => s && String(s.symbol || '').toUpperCase().trim() === sym);
      if (found) {
        setActiveHeroIndex(prev => ({
          ...prev,
          val: {
            value: found.ltp,
            change: found.change,
            pChange: found.pChange,
            prevClose: found.prevClose,
            turnover: found.turnover,
            volume: found.volume
          }
        }));
      }
    }
  }, [stocks, activeHeroIndex?.isStock, activeHeroIndex?.symbol]);

  const currentHeroValue = activeHeroIndex.val?.value || indices?.nepse?.value || getCachedIndices()?.nepse?.value || 0;

  // Real-time Hero History fetched from verified exchange records
  const [heroHistory, setHeroHistory] = useState([]);
  const heroQueryKeyRef = useRef('');
  const latestNepseIndexRef = useRef(indices?.nepse || null);
  useEffect(() => {
    if (indices?.nepse && Number(indices.nepse.value) > 0 && !indices?.isPlaceholder) {
      latestNepseIndexRef.current = indices.nepse;
    }
  }, [indices?.nepse, indices?.isPlaceholder]);

  useEffect(() => {
    let active = true;
    const queryKey = `${activeHeroIndex.key}:${activeHeroIndex.name}:${heroTimeframe}`;
    if (heroQueryKeyRef.current !== queryKey) {
      heroQueryKeyRef.current = queryKey;
      // Clear prior symbol/timeframe chart immediately to prevent cross-ticker chart flash during load
      setHeroHistory([]);
    }
    async function loadHeroHistory(forceRefresh = false) {
      if (active && !forceRefresh) setHeroChartLoading(true);
      try {
        const sym = activeHeroIndex?.isStock
          ? (activeHeroIndex.symbol || activeHeroIndex.key)
          : ((activeHeroIndex.key === 'nepse' || activeHeroIndex.name === 'NEPSE Index') ? 'NEPSE' : (activeHeroIndex.key || 'NEPSE'));
        if (heroTimeframe === '1D') {
          if (sym === 'NEPSE') {
            const officialNepse = (latestNepseIndexRef.current && Number(latestNepseIndexRef.current.value) > 0)
              ? latestNepseIndexRef.current
              : (getCachedIndices()?.nepse?.value > 0 ? getCachedIndices().nepse : null);
            const officialVal = Number(officialNepse?.value || 0);
            const officialDate = String(officialNepse?.date || officialNepse?.asOfDate || getCachedIndices()?.asOfDate || '').slice(0, 10);
            const isMarketOpenNow = Boolean(marketStatus?.isOpen);
            const now = new Date();
            const todayIso = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' });
            const minsOfDay = getNptMinutesOfDay ? getNptMinutesOfDay(now) : (now.getHours() * 60 + now.getMinutes());
            const isTradingDay = isNepseTradingDay ? isNepseTradingDay(now) : true;
            const hasTradedToday = isTradingDay && (isMarketOpenNow || minsOfDay >= 15 * 60);
            const activeSessionDate = hasTradedToday ? todayIso : (officialDate || latestTradingSession(now, true));

            let intraday = await servicesApi.fetchNepseIntradayGraph(sym, forceRefresh);
            let isValidIntraday = false;

            if (intraday && Array.isArray(intraday) && intraday.length > 1) {
              const firstPt = intraday[0];
              const lastPt = intraday[intraday.length - 1];
              const firstTs = firstPt?.timestamp;
              const ptDate = firstTs
                ? new Date(firstTs > 1e11 ? firstTs : firstTs * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' })
                : (firstPt?.date ? String(firstPt.date).slice(0, 10) : null);
              const lastClose = Number(lastPt?.close || lastPt?.value || 0);

              // Reject stale intraday series whenever ptDate does not match activeSessionDate
              // OR when last close diverges by > 60 points from officialVal (prevents vertical cliffs)
              const isDateMatch = !ptDate || ptDate === activeSessionDate;
              const isCloseConsistent = officialVal <= 0 || !lastClose || Math.abs(lastClose - officialVal) <= 60;

              if (isDateMatch && isCloseConsistent) {
                isValidIntraday = true;
              } else {
                console.warn(`[Dashboard] Rejecting stale/divergent intraday ticks for NEPSE: ptDate=${ptDate} vs expected=${activeSessionDate}, lastClose=${lastClose} vs official=${officialVal}`);
                intraday = null;
              }
            }

            if (!active) return;

            if (isValidIntraday && intraday) {
              const lastPt = intraday[intraday.length - 1];
              if (officialVal > 0 && !indices?.isPlaceholder && isMarketOpenNow) {
                const nowNpt = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kathmandu' });
                const updatedIntraday = [...intraday];
                if (lastPt && Math.abs(Number(lastPt.close) - officialVal) > 0.01 && Math.abs(Number(lastPt.close) - officialVal) < 60) {
                  if (lastPt.time === nowNpt) {
                    lastPt.close = officialVal;
                    lastPt.high = Math.max(Number(lastPt.high || officialVal), officialVal);
                    lastPt.low = Math.min(Number(lastPt.low || officialVal), officialVal);
                  } else {
                    updatedIntraday.push({
                      time: nowNpt,
                      timestamp: Math.floor(Date.now() / 1000),
                      open: officialVal,
                      high: Math.max(Number(lastPt.high || officialVal), officialVal),
                      low: Math.min(Number(lastPt.low || officialVal), officialVal),
                      close: officialVal,
                      volume: 0
                    });
                  }
                }
                setHeroHistory(updatedIntraday);
              } else if (!isMarketOpenNow && officialVal > 0) {
                let settledIntraday = intraday;
                if (lastPt && Math.abs(Number(lastPt.close) - officialVal) <= 60 && (Math.abs(Number(lastPt.close) - officialVal) > 0.01 || (lastPt.time !== '03:00 PM' && lastPt.time !== '3:00 PM'))) {
                  const updated = [...intraday];
                  if (lastPt.time === '03:00 PM' || lastPt.time === '3:00 PM') {
                    updated[updated.length - 1] = {
                      ...lastPt,
                      close: officialVal,
                      value: officialVal,
                      high: Math.max(Number(lastPt.high || officialVal), officialVal),
                      low: Math.min(Number(lastPt.low || officialVal), officialVal)
                    };
                  } else {
                    updated.push({
                      time: '03:00 PM',
                      timestamp: lastPt.timestamp ? (lastPt.timestamp > 1e11 ? lastPt.timestamp + 60000 : lastPt.timestamp + 60) : Math.floor(Date.now() / 1000),
                      open: Number(lastPt.close || officialVal),
                      high: Math.max(Number(lastPt.high || lastPt.close || officialVal), officialVal),
                      low: Math.min(Number(lastPt.low || lastPt.close || officialVal), officialVal),
                      close: officialVal,
                      value: officialVal,
                      volume: 0
                    });
                  }
                  settledIntraday = updated;
                }
                setHeroHistory(settledIntraday);
              } else {
                setHeroHistory(intraday);
              }
            } else if (!forceRefresh) {
              // Authentic 1D intraday ticks unavailable: fall back to real multi-session closes (never synthesize a 2-point straight line)
              let fallbackDaily = [];
              try {
                const hist = await fetchPriceHistory('NEPSE', 30);
                if (Array.isArray(hist) && hist.length >= 3) {
                  fallbackDaily = hist.map(item => ({
                    date: item.date || item.time,
                    time: item.date || item.time,
                    open: Number(item.open) || Number(item.close),
                    high: Number(item.high) || Number(item.close),
                    low: Number(item.low) || Number(item.close),
                    close: Number(item.close),
                    volume: Number(item.volume) || 0,
                  }));
                }
              } catch (_) {}
              if (active && fallbackDaily.length > 0) setHeroHistory(fallbackDaily);
            }

            if (!forceRefresh && officialNepse) {
              setActiveHeroIndex(prev => ({
                ...prev,
                val: officialNepse
              }));
            }
            return;
          } else {
            // For sub-indices or single scrip 1D
            let intraday = await servicesApi.fetchNepseIntradayGraph(sym, forceRefresh);
            if (intraday && Array.isArray(intraday) && intraday.length > 0) {
              if (!active) return;
              setHeroHistory(intraday);
              return;
            }
            if (forceRefresh) return;
          }
        }

        if (forceRefresh) return;
        let data = await fetchPriceHistory(sym, 500);
        // Never fabricate stock or sector historical charts by scaling NEPSE index history

        if (!active) return;
        if (data && Array.isArray(data) && data.length > 0) {
          const sorted = [...data].sort((a, b) => new Date(a.date || a.time).getTime() - new Date(b.date || b.time).getTime());
          const formatted = sorted.map(item => ({
            date: item.date || item.time,
            time: item.date || item.time,
            open: Number(item.open) || Number(item.close),
            high: Number(item.high) || Number(item.close),
            low: Number(item.low) || Number(item.close),
            close: Number(item.close),
            volume: Number(item.volume) || 0
          }));
          setHeroHistory(formatted);
        } else {
          setHeroHistory([]);
        }
      } catch (err) {
        console.warn('[Dashboard] Hero history fetch error:', err);
        if (active && !forceRefresh) setHeroHistory([]);
      } finally {
        if (active && !forceRefresh) setHeroChartLoading(false);
      }
    }
    loadHeroHistory(false);
    const livePoll = (heroTimeframe === '1D' && marketStatus?.isOpen)
      ? setInterval(() => {
          if (active && (typeof document === 'undefined' || document.visibilityState !== 'hidden')) {
            loadHeroHistory(true);
          }
        }, 15000)
      : null;
    return () => {
      active = false;
      if (livePoll) clearInterval(livePoll);
    };
  }, [activeHeroIndex.key, activeHeroIndex.name, heroTimeframe, marketStatus?.isOpen]);

  // Live 1D intraday tick appender so chart stays synced with live NOTS ticks during market hours
  useEffect(() => {
    if (heroTimeframe !== '1D' || !marketStatus?.isOpen || apiStatus === 'offline') return;
    const liveVal = activeHeroIndex?.isStock
      ? Number(activeHeroIndex?.val?.value || 0)
      : (activeHeroIndex.key === 'nepse' ? Number(indices?.nepse?.value || 0) : Number(activeHeroIndex?.val?.value || 0));
    if (!Number.isFinite(liveVal) || liveVal <= 0) return;

    setHeroHistory(prev => {
      const nowNpt = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kathmandu' });
      if (!Array.isArray(prev) || prev.length === 0) {
        return [{
          time: nowNpt,
          timestamp: Math.floor(Date.now() / 1000),
          open: liveVal,
          high: liveVal,
          low: liveVal,
          close: liveVal,
          volume: 0,
        }];
      }
      const lastPt = prev[prev.length - 1];
      if (!lastPt || Math.abs(Number(lastPt.close) - liveVal) < 0.01) return prev;
      const next = [...prev];
      if (lastPt.time === nowNpt) {
        next[next.length - 1] = {
          ...lastPt,
          close: liveVal,
          high: Math.max(Number(lastPt.high || liveVal), liveVal),
          low: Math.min(Number(lastPt.low || liveVal), liveVal),
        };
      } else {
        next.push({
          time: nowNpt,
          timestamp: Math.floor(Date.now() / 1000),
          open: Number(lastPt.close || liveVal),
          high: Math.max(Number(lastPt.close || liveVal), liveVal),
          low: Math.min(Number(lastPt.close || liveVal), liveVal),
          close: liveVal,
          volume: 0,
        });
      }
      return next;
    });
  }, [indices?.nepse?.value, activeHeroIndex?.isStock, activeHeroIndex?.key, activeHeroIndex?.val?.value, heroTimeframe, marketStatus?.isOpen, apiStatus]);

  const handleHeroTimeframeChange = (tf) => {
    triggerHaptic(25);
    setHeroTimeframe(tf);
  };

  // Movers Navigation Tab State (defaults to null — user clicks tab to view)
  const [moversTab, setMoversTab] = useState(null); // 'gainers' | 'losers' | 'turnover' | 'volume' | 'breakouts' | 'next_breakouts'

  // Breadth Statistics — dynamically harmonized with official NEPSE exchange summary
  const cachedSummaryForBreadth = getCachedMarketSummary();
  const advancedCount = useMemo(() => {
    if (cachedSummaryForBreadth?.advances != null && (cachedSummaryForBreadth.advances > 0 || cachedSummaryForBreadth.declines > 0)) {
      return cachedSummaryForBreadth.advances;
    }
    const fromStocks = stocks.filter(s => (s.pChange || 0) > 0 && isPureNepseEquity(s)).length;
    if (fromStocks > 0) return fromStocks;
    return cachedSummaryForBreadth?.advances || 0;
  }, [stocks, cachedSummaryForBreadth]);

  const declinedCount = useMemo(() => {
    if (cachedSummaryForBreadth?.declines != null && (cachedSummaryForBreadth.advances > 0 || cachedSummaryForBreadth.declines > 0)) {
      return cachedSummaryForBreadth.declines;
    }
    const fromStocks = stocks.filter(s => (s.pChange || 0) < 0 && isPureNepseEquity(s)).length;
    if (fromStocks > 0) return fromStocks;
    return cachedSummaryForBreadth?.declines || 0;
  }, [stocks, cachedSummaryForBreadth]);

  const unchangedCount = useMemo(() => {
    if (cachedSummaryForBreadth?.unchanged != null && (cachedSummaryForBreadth.advances > 0 || cachedSummaryForBreadth.declines > 0)) {
      return cachedSummaryForBreadth.unchanged;
    }
    const fromStocks = stocks.filter(s => (s.pChange || 0) === 0 && ((s.volume || 0) > 0 || (s.turnover || 0) > 0) && isPureNepseEquity(s)).length;
    if (fromStocks > 0) return fromStocks;
    return cachedSummaryForBreadth?.unchanged || 0;
  }, [stocks, cachedSummaryForBreadth]);
  const circuitPosCount = useMemo(() => stocks.filter(s => isPureNepseEquity(s) && isCircuitStock(s, 'pos')).length, [stocks]);
  const circuitNegCount = useMemo(() => stocks.filter(s => isPureNepseEquity(s) && isCircuitStock(s, 'neg')).length, [stocks]);

  // ── NEPSE Market Sentiment & Fear & Greed Index (0 - 100) ──
  const fearGreedData = useMemo(() => {
    const totalTraded = advancedCount + declinedCount + unchangedCount || 1;
    const adRatio = advancedCount / totalTraded;
    const breadthScore = adRatio * 100;
    
    // Anchor strictly to NEPSE index + cached daily NEPSE history (never currentHeroValue or 1D ticks/single stock)
    const nepseVal = Number(indices?.nepse?.value || getCachedIndices()?.nepse?.value || 0);
    let dynamicSma200 = null;
    const nepseDaily = getCachedRealPriceHistory('NEPSE');
    if (Array.isArray(nepseDaily) && nepseDaily.length >= 20) {
      const closeValues = nepseDaily.map(h => Number(h.close || h.value || 0)).filter(v => v > 0);
      if (closeValues.length >= 20) {
        const period = Math.min(200, closeValues.length);
        const slice = closeValues.slice(-period);
        dynamicSma200 = slice.reduce((a, b) => a + b, 0) / period;
      }
    }
    const sma200 = dynamicSma200 || nepseVal;
    const trendScore = (nepseVal > 0 && sma200 > 0)
      ? (nepseVal >= sma200 ? 65 + Math.min(25, (nepseVal - sma200) / 20) : 35 - Math.min(25, (sma200 - nepseVal) / 20))
      : 50;
    
    const tradedEquities = stocks.filter(s => isPureNepseEquity(s) && ((Number(s.volume) || 0) > 0 || (Number(s.turnover) || 0) > 0));
    const avgPChange = tradedEquities.length > 0 ? (tradedEquities.reduce((acc, s) => acc + (Number(s.pChange) || 0), 0) / tradedEquities.length) : 0;
    const rsiScore = 50 + (avgPChange * 12);

    const rawScore = Math.round(breadthScore * 0.35 + trendScore * 0.35 + rsiScore * 0.30);
    const score = Math.max(8, Math.min(94, rawScore));

    let label = 'Neutral';
    let color = '#fbbf24';
    let desc = 'Market is balanced between buyers and sellers.';

    if (score <= 25) {
      label = 'Extreme Fear';
      color = '#F43F5E';
      desc = 'Extreme panic selling — historically a high-probability institutional accumulation zone.';
    } else if (score <= 45) {
      label = 'Fear';
      color = '#f97316';
      desc = 'Sellers currently dominate. Look for quality stocks near key support.';
    } else if (score <= 55) {
      label = 'Neutral';
      color = '#38bdf8';
      desc = 'Market is moving sideways in balanced consolidation.';
    } else if (score <= 75) {
      label = 'Greed';
      color = 'var(--bull)';
      desc = 'Bullish momentum is active. Trail stop-losses to protect gains.';
    } else {
      label = 'Extreme Greed';
      color = '#10B981';
      desc = 'High market froth & FOMO — avoid chasing gap-ups, take partial profits.';
    }

    return { score, label, color, desc };
  }, [advancedCount, declinedCount, unchangedCount, indices?.nepse?.value, stocks]);

  // Robust Movers Data Lists
  const isDebentureOrBond = (s) => {
    if (!s) return false;
    if (!isPureNepseEquity(s)) return true;
    const sec = String(s.sector || '').toLowerCase();
    if (sec.includes('debenture') || sec.includes('bond')) return true;
    const sym = String(s.symbol || '').toUpperCase();
    if (/[A-Z0-9]+D\d{2}/i.test(sym) || sym.includes('/8') || sym.includes('/9')) return true;
    return false;
  };

  const isMutualFund = (s) => {
    if (!s) return false;
    if (!isPureNepseEquity(s)) return true;
    const sec = String(s.sector || '').toLowerCase();
    return sec.includes('mutual');
  };

  const gainers = useMemo(() => {
    return [...stocks]
      .filter(s => (Number(s.pChange) || 0) > 0 && !isDebentureOrBond(s) && !isMutualFund(s) && (Number(s.volume) || 0) >= 100)
      .sort((a, b) => (Number(b.pChange) || 0) - (Number(a.pChange) || 0))
      .slice(0, 8);
  }, [stocks]);

  const losers = useMemo(() => {
    return [...stocks]
      .filter(s => (Number(s.pChange) || 0) < 0 && !isDebentureOrBond(s) && !isMutualFund(s) && (Number(s.volume) || 0) >= 100)
      .sort((a, b) => (Number(a.pChange) || 0) - (Number(b.pChange) || 0))
      .slice(0, 8);
  }, [stocks]);

  const turnoverLeaders = useMemo(() => {
    return [...stocks]
      .filter(s => !isDebentureOrBond(s) && !isMutualFund(s))
      .sort((a, b) => {
        const tB = Number(b.turnover) || ((Number(b.ltp) || 0) * (Number(b.volume) || 1));
        const tA = Number(a.turnover) || ((Number(a.ltp) || 0) * (Number(a.volume) || 1));
        return tB - tA;
      })
      .slice(0, 8);
  }, [stocks]);

  const volumeLeaders = useMemo(() => {
    return [...stocks]
      .filter(s => !isDebentureOrBond(s) && !isMutualFund(s))
      .sort((a, b) => {
        const rB = Number(b.rvol || b.volumeSurgeRatio || 0);
        const rA = Number(a.rvol || a.volumeSurgeRatio || 0);
        if (rB !== rA && rB > 0 && rA > 0) return rB - rA;
        return (Number(b.volume) || 0) - (Number(a.volume) || 0);
      })
      .slice(0, 8);
  }, [stocks]);

  const slowAccumulationStocks = useMemo(() => {
    return [...stocks]
      .filter(s => !isDebentureOrBond(s) && !isMutualFund(s) && ((s.stealthAccumulation || 50) >= 55 || ((s.pChange || 0) >= 0 && (s.pChange || 0) <= 2.5 && (s.volumeSurgeRatio || 1) >= 1.1)))
      .sort((a, b) => (b.stealthAccumulation || 50) - (a.stealthAccumulation || 50))
      .slice(0, 8);
  }, [stocks]);

  const distributionTrapStocks = useMemo(() => {
    return [...stocks]
      .filter(s => !isDebentureOrBond(s) && !isMutualFund(s) && ((s.pumpDumpRiskScore || 40) >= 50 || ((s.pChange || 0) < 0 && (s.volumeSurgeRatio || 1) >= 1.4)))
      .sort((a, b) => (b.pumpDumpRiskScore || 40) - (a.pumpDumpRiskScore || 40))
      .slice(0, 8);
  }, [stocks]);

  // Pre-fetch historical data and broker analysis for top candidate stocks in the background
  // to prevent cold-start cache starvation for Day Prime Pick & Breakout verification
  useEffect(() => {
    if (!isVisible || hasOpenModal || !Array.isArray(stocks) || stocks.length === 0) return;
    let isMounted = true;

    // 1. Watched & alert stocks (like KBL)
    const watchedCandidates = (watchedOrAlertSymbols || [])
      .map(sym => stocks.find(s => String(s.symbol || s.scrip || '').toUpperCase().trim() === sym))
      .filter(Boolean);

    // 2. Active breakouts and high RVOL momentum scrips
    const breakoutCandidates = stocks.filter(s => {
      const ltp = Number(s.ltp || s.price || 0);
      const pCh = Number(s.pChange || 0);
      const rvol = calculateStockRvol(s);
      return ltp >= 30 && (s.isBreakout || (rvol >= 1.4 && pCh >= 0));
    });

    // 3. Top turnover liquid stocks
    const turnoverCandidates = stocks
      .filter(s => {
        const ltp = Number(s.ltp || s.price || 0);
        const turnover = Number(s.turnover || 0);
        const pCh = Number(s.pChange || 0);
        const eps = Number(s.eps || 0);
        return ltp >= 80 && turnover >= 2500000 && pCh >= -2.0 && pCh <= 12.0 && (s.eps === undefined || eps >= 0);
      })
      .sort((a, b) => Number(b.turnover || 0) - Number(a.turnover || 0))
      .slice(0, 15);

    const candidateMap = new Map();
    [...breakoutCandidates, ...watchedCandidates, ...turnoverCandidates].forEach(s => {
      const sym = String(s.symbol || s.scrip || '').toUpperCase().trim();
      if (sym && !candidateMap.has(sym)) candidateMap.set(sym, s);
    });
    const priorityCandidates = Array.from(candidateMap.values()).slice(0, 25);

    const todayStr = formatNptDateIso(new Date());
    const neededFetches = priorityCandidates.filter(s => {
      const sym = String(s.symbol || s.scrip || '').toUpperCase().trim();
      const h = getCachedRealPriceHistory(sym);
      const b = getCachedRealBrokerAnalysis(sym);
      if (!h || h.length < 60 || !b) return true;
      const lastCandle = h[h.length - 1];
      const lastDate = lastCandle?.date ? String(lastCandle.date).slice(0, 10) : '';
      return Boolean(lastDate && lastDate < todayStr);
    });

    if (neededFetches.length === 0) return;

    // Cap background pre-warming and serialize into small chunks after initial paint
    // so Chromium's 6-socket HTTP/1.1 pool is never starved when opening tabs/modals.
    const cappedFetches = neededFetches.slice(0, 10);
    let didUpdate = false;
    const warmTimer = setTimeout(async () => {
      for (let i = 0; i < cappedFetches.length; i += 2) {
        if (!isMounted) break;
        const batch = cappedFetches.slice(i, i + 2);
        await Promise.allSettled(
          batch.map(async (s) => {
            if (!isMounted) return;
            const sym = String(s.symbol || s.scrip || '').toUpperCase().trim();
            const promises = [];
            const h = getCachedRealPriceHistory(sym);
            const lastCandle = h?.[h.length - 1];
            const lastDate = lastCandle?.date ? String(lastCandle.date).slice(0, 10) : '';
            const isHistoryStale = !h || h.length < 60 || (lastDate && lastDate < todayStr);

            if (isHistoryStale) {
              promises.push(fetchPriceHistory(sym, 500));
            }
            if (!getCachedRealBrokerAnalysis(sym)) {
              promises.push(fetchRealBrokerAnalysis(sym, 30));
            }
            if (promises.length > 0) {
              await Promise.allSettled(promises);
              didUpdate = true;
            }
          })
        );
      }
      if (isMounted && didUpdate) {
        setBacktestCacheVersion(v => v + 1);
      }
    }, 1500);

    return () => {
      isMounted = false;
      clearTimeout(warmTimer);
    };
  }, [stocks, watchedOrAlertSymbols, isVisible, hasOpenModal]);

  // ── 🏆 MASTER AMALGAMATED BREAKOUT & PRIME PICK PIPELINE ──
  const verifiedSymbolsRef = useRef(new Set());
  const lastEvaluatedSessionRef = useRef(null);
  const [isEvaluatingCandidates, setIsEvaluatingCandidates] = useState(false);

  // Initialize hydratedPrimePick from localStorage if a clean BUY/ACCUMULATE plan exists
  const [hydratedPrimePick, setHydratedPrimePick] = useState(() => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const raw = localStorage.getItem('prime_pick_plan_cache');
        if (raw) {
          const parsed = JSON.parse(raw);
          const p = parsed.plan || parsed;
          const status = getDetailedMarketStatus();
          if (p && p.symbol && isActionableBuySignal(p)) {
            if (!parsed.sessionDate || parsed.sessionDate === status.targetSessionDate) {
              return {
                ...p,
                sessionDate: parsed.sessionDate || status.targetSessionDate,
                isLockedForSession: true
              };
            }
          } else {
            localStorage.removeItem('prime_pick_plan_cache');
          }
        }
      }
    } catch (_) {}
    return null;
  });

  // Cross-component sync: update hydratedPrimePick whenever Entry/Exit Analyzer evaluates a BUY/ACCUMULATE setup
  useEffect(() => {
    const handlePlanUpdated = (e) => {
      if (e?.detail?.plan && isActionableBuySignal(e.detail.plan)) {
        const newPlan = e.detail.plan;
        const status = getDetailedMarketStatus();
        setHydratedPrimePick(prev => {
          if (!prev || !isActionableBuySignal(prev)) return newPlan;
          // IMMUTABILITY: If a verified pick is already locked for the current session date,
          // do NOT let manual searches or third-party stocks overwrite it!
          if (prev.isLockedForSession && prev.sessionDate === status.targetSessionDate && prev.symbol !== newPlan.symbol) {
            return prev;
          }
          const prevScore = Number(prev.setupScore || prev.score || 0);
          const newScore = Number(newPlan.setupScore || newPlan.score || 0);
          if (newPlan.passesAll5 && !prev.passesAll5) return newPlan;
          if (newScore >= prevScore) return newPlan;
          return prev;
        });
      }
    };
    window.addEventListener('prime_pick_plan_updated', handlePlanUpdated);
    return () => window.removeEventListener('prime_pick_plan_updated', handlePlanUpdated);
  }, []);


  const masterBreakoutPipeline = useMemo(() => {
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
  }, [stocks, backtestCacheVersion, hydratedPrimePick]);

  // Cold-start hydration: fetch verified daily prime pick from backend proxy on startup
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
        } else {
          try {
            localStorage.removeItem('prime_pick_plan_cache');
          } catch (_) {}
        }
      }
    }).catch(() => {});

    return () => { isMounted = false; };
  }, []);

  const [primeMarketDepth, setPrimeMarketDepth] = useState(null);
  const [isRefreshingDepth, setIsRefreshingDepth] = useState(false);

  // Prioritize verified passing hydrated plan if available for the candidate symbol
  const primeDailyPick = useMemo(() => {
    let candidate = null;
    if (hydratedPrimePick && hydratedPrimePick.isPlanVerified && isActionableBuySignal(hydratedPrimePick)) {
      candidate = hydratedPrimePick;
    }

    if (!candidate && masterBreakoutPipeline.primeDailyPick && isActionableBuySignal(masterBreakoutPipeline.primeDailyPick)) {
      candidate = masterBreakoutPipeline.primeDailyPick;
    }

    primeDailyPickRef.current = candidate;
    return candidate;
  }, [masterBreakoutPipeline.primeDailyPick, hydratedPrimePick]);

  const nextBreakoutStocks = masterBreakoutPipeline.nextBreakouts || [];
  const cashDefenseActive = masterBreakoutPipeline.cashDefenseActive || false;

  // ── ⚡ UNIFIED 5-STEP ALPHA COMMAND DESK PIPELINE SUMMARY ──
  const alphaDeskSummary = useMemo(() => {
    if (!Array.isArray(stocks) || stocks.length === 0) return null;
    try {
      return runUnifiedFiveStepAlphaDesk({ stocks, indices });
    } catch (err) {
      console.error('[Dashboard] Error evaluating runUnifiedFiveStepAlphaDesk:', err);
      return null;
    }
  }, [stocks, indices, backtestCacheVersion]);

  // ── AUTO-ANALYSIS: Multi-candidate backtest verification against Entry/Exit Analyzer engine ──
  useEffect(() => {
    // If Cash Defense is active and we already have a verified defensive fallback with levels and candles, skip scan
    if (cashDefenseActive && primeDailyPick?.isDefensiveFallback && primeDailyPick?.levels && primeDailyPick?.candles) return;

    const status = getDetailedMarketStatus();
    // IMMUTABILITY: If primeDailyPick is ALREADY locked for targetSessionDate and passes actionable BUY/ACCUMULATE:
    // DO NOT run candidate evaluation loop! Prevents intermediate flashing and multi-stock flipping!
    if (primeDailyPick?.isPlanVerified && primeDailyPick?.isLockedForSession && primeDailyPick?.sessionDate === status.targetSessionDate && isActionableBuySignal(primeDailyPick)) {
      return;
    }

    // When market is closed (e.g. Sat, Sun, public holidays, or closed off-hours), avoid continuous re-evaluations
    if (!Array.isArray(stocks) || stocks.length === 0) return;
    if (!status.isOpen && lastEvaluatedSessionRef.current === status.targetSessionDate) {
      return;
    }

    // Collect top candidates in strict priority order to verify against quantitative setup engine
    const prioritySymbols = [];

    // 1. Any live triggered breakout toast or explicit breakout flag
    if (activeBreakoutToast?.symbol && !verifiedSymbolsRef.current.has(activeBreakoutToast.symbol)) {
      prioritySymbols.push(activeBreakoutToast.symbol);
    }
    (stocks || []).forEach(s => {
      if (s?.isBreakout && s?.symbol && !prioritySymbols.includes(s.symbol) && !verifiedSymbolsRef.current.has(s.symbol)) {
        prioritySymbols.push(s.symbol);
      }
    });

    // 2. Watched & alert symbols with non-negative momentum (like KBL)
    (watchedOrAlertSymbols || []).forEach(sym => {
      if (sym && !prioritySymbols.includes(sym) && !verifiedSymbolsRef.current.has(sym)) {
        prioritySymbols.push(sym);
      }
    });

    // 3. Active breakouts from master pipeline
    (masterBreakoutPipeline.activeBreakouts || []).forEach(s => {
      if (s?.symbol && !prioritySymbols.includes(s.symbol) && !verifiedSymbolsRef.current.has(s.symbol)) {
        prioritySymbols.push(s.symbol);
      }
    });

    // 4. Next coiled breakouts from master pipeline
    (masterBreakoutPipeline.nextBreakouts || []).forEach(s => {
      if (s?.symbol && !prioritySymbols.includes(s.symbol) && !verifiedSymbolsRef.current.has(s.symbol)) {
        prioritySymbols.push(s.symbol);
      }
    });

    // 5. Volume surge scrips (RVOL >= 1.4 & pChange >= 0)
    (stocks || [])
      .filter(s => Number(s.ltp || 0) >= 30 && Number(s.pChange || 0) >= 0 && (calculateStockRvol(s) >= 1.4 || Number(s.rvol || 0) >= 1.4))
      .sort((a, b) => (calculateStockRvol(b) || 0) - (calculateStockRvol(a) || 0))
      .slice(0, 10)
      .forEach(s => {
        if (s?.symbol && !prioritySymbols.includes(s.symbol) && !verifiedSymbolsRef.current.has(s.symbol)) {
          prioritySymbols.push(s.symbol);
        }
      });

    // 6. Top turnover liquid stocks
    (stocks || [])
      .filter(s => Number(s.turnover || 0) >= 2000000 && Number(s.ltp || 0) >= 60)
      .sort((a, b) => Number(b.turnover || 0) - Number(a.turnover || 0))
      .slice(0, 15)
      .forEach(s => {
        if (s?.symbol && !prioritySymbols.includes(s.symbol) && !verifiedSymbolsRef.current.has(s.symbol)) {
          prioritySymbols.push(s.symbol);
        }
      });

    if (prioritySymbols.length === 0) return;
    lastEvaluatedSessionRef.current = status.targetSessionDate;

    let isMounted = true;
    setIsEvaluatingCandidates(true);

    const evalTimer = setTimeout(async () => {
      const evaluatedList = [];
      const cappedSymbols = prioritySymbols.slice(0, 12); // Cap candidates and run 1 at a time to protect HTTP pool
      const BATCH_SIZE = 1;

      const evaluateSingleSymbol = async (sym) => {
        if (!isMounted) return;
        try {
          const [history, divRes, brokerRes, fundRes] = await Promise.all([
            fetchPriceHistory(sym, 500).catch(() => null),
            fetchDividendHistory(sym).catch(() => null),
            fetchRealBrokerAnalysis(sym, 30).catch(() => null),
            fetchStockFundamentals(sym).catch(() => null)
          ]);

          if (!isMounted) return;

          let candleList = Array.isArray(history) ? history : (history?.data || []);
          if (candleList.length === 0) {
            candleList = getCachedRealPriceHistory(sym) || [];
          }

          if (candleList.length >= 20) {
            verifiedSymbolsRef.current.add(sym);
            const stockObj = (stocks || []).find(s => s.symbol === sym) || { symbol: sym };
            const plan = generateEntryExitPlan(
              { ...(stockObj || {}), ...(fundRes || {}) },
              candleList,
              divRes?.dividends || [],
              { indices, maxHoldDays: 20, brokerAnalysis: brokerRes }
            );

            if (plan && plan.supported && isMounted && isActionableBuySignal(plan)) {
              const scoreVal = Number(plan.setupScore || 0);
              const lockinCheck = isLockInSupplyCliffTrap({ ...(stockObj || {}), ...(fundRes || {}) });
              const gates = plan.riskGate?.qualityGates || {};
              const isVerified = Boolean(
                gates.all5GatesPassed &&
                gates.chaseCapPassed &&
                gates.netRrr3To1Passed &&
                !lockinCheck.isTrap &&
                !plan.riskGate?.warning
              );
              const passesAll5 = Boolean(gates.all5GatesPassed && !lockinCheck.isTrap);

              const entryHighNum = Number(plan.levels?.entryZone?.max || plan.levels?.entryZone?.high || plan.ltp || stockObj.ltp || 100);
              evaluatedList.push({
                ...stockObj,
                ...plan,
                symbol: sym,
                setupScore: scoreVal,
                score: scoreVal,
                compositeScore: scoreVal,
                guruScore: scoreVal,
                isVerified,
                passesAll5,
                lockinTrap: lockinCheck.isTrap ? lockinCheck.reason : null,
                rvol: plan.technical?.volume?.rvol || stockObj.rvol || null,
                winRate: plan.analogResult?.stats?.winRate ?? null,
                analogCount: plan.analogResult?.stats?.sampleSize ?? null,
                confidenceLevel: plan.confidence?.level || 'MEDIUM',
                levels: plan.levels,
                entryLow: plan.levels?.entryZone?.min || plan.levels?.entryZone?.low,
                entryHigh: plan.levels?.entryZone?.max || plan.levels?.entryZone?.high,
                chaseCap: plan.levels?.chaseCap || +(entryHighNum * 1.025).toFixed(1),
                target1: plan.levels?.target1?.price,
                target2: plan.levels?.target2?.price,
                stopLoss: plan.levels?.stopLoss?.price,
                isPlanVerified: isVerified,
                candles: candleList
              });
            }
          }
        } catch (err) {
          console.warn(`[Dashboard] Prime pick candidate verification error for ${sym}:`, err);
        }
      };

      for (let i = 0; i < cappedSymbols.length; i += BATCH_SIZE) {
        if (!isMounted) break;
        const batch = cappedSymbols.slice(i, i + BATCH_SIZE);
        await Promise.allSettled(batch.map(sym => evaluateSingleSymbol(sym)));
      }

      if (isMounted && evaluatedList.length > 0) {
        // Strictly prioritize verified setups passing all 5 Quality Gates + Chase Cap + Net R:R >= 3:1 + Zero Lock-in Cliff
        evaluatedList.sort((a, b) => {
          if (a.isVerified !== b.isVerified) return a.isVerified ? -1 : 1;
          if (a.passesAll5 !== b.passesAll5) return a.passesAll5 ? -1 : 1;
          if (b.setupScore !== a.setupScore) return b.setupScore - a.setupScore;
          return Number(b.levels?.netRRR1 || b.levels?.rrr1 || 0) - Number(a.levels?.netRRR1 || a.levels?.rrr1 || 0);
        });
        const winner = evaluatedList[0];
        const bestPick = {
          ...winner,
          sessionDate: status.targetSessionDate,
          isLockedForSession: true,
          lockedAt: new Date().toISOString(),
          isDefensiveFallback: !winner.isVerified
        };
        setHydratedPrimePick(bestPick);
        try {
          localStorage.setItem('prime_pick_plan_cache', JSON.stringify({
            symbol: bestPick.symbol,
            sessionDate: bestPick.sessionDate,
            plan: {
              ...bestPick,
              candles: (bestPick.candles || []).slice(-100)
            },
            ts: Date.now()
          }));
        } catch (_) {}
      }

      if (isMounted) {
        setIsEvaluatingCandidates(false);
      }
    }, 800);

    return () => {
      isMounted = false;
      clearTimeout(evalTimer);
      setIsEvaluatingCandidates(false);
    };
  }, [stocks?.length, watchedOrAlertSymbols, activeBreakoutToast?.symbol, cashDefenseActive]);

  // Poll Level-2 pre-open order book during pre-open / post-market sessions for the Prime Pick
  useEffect(() => {
    const sym = primeDailyPick?.symbol;
    if (!sym) return;
    let isMounted = true;

    const loadDepth = async () => {
      try {
        const depth = await fetchMarketDepth(sym);
        if (isMounted && depth) {
          setPrimeMarketDepth(depth);
        }
      } catch (_) {}
    };

    loadDepth();

    // Poll every 10s during live market hours and every 12s during pre-open
    const status = getDetailedMarketStatus();
    let interval = null;
    if (status.isOpen || status.isPreOpen || status.session === 'PRE_OPEN' || status.session === 'PRE_OPEN_MATCH') {
      interval = setInterval(() => {
        if (typeof document === 'undefined' || !document.hidden) {
          loadDepth();
        }
      }, status.isOpen ? 10000 : 12000);
    }

    return () => {
      isMounted = false;
      if (interval) clearInterval(interval);
    };
  }, [primeDailyPick?.symbol]);

  const handleRefreshDepth = useCallback(async (e) => {
    if (e && e.stopPropagation) e.stopPropagation();
    const sym = primeDailyPick?.symbol;
    if (!sym || isRefreshingDepth) return;
    setIsRefreshingDepth(true);
    try {
      const depth = await fetchMarketDepth(sym);
      if (depth) setPrimeMarketDepth(depth);
    } catch (_) {}
    setTimeout(() => setIsRefreshingDepth(false), 500);
  }, [primeDailyPick?.symbol, isRefreshingDepth]);

  // Compute live Pre-Open Gate analysis
  const preOpenGate = useMemo(() => {
    if (!primeDailyPick) return null;
    const status = getDetailedMarketStatus();
    return evaluatePreOpenExecutionGate(primeDailyPick, primeMarketDepth, status);
  }, [primeDailyPick, primeMarketDepth]);

  const breakoutStocks = useMemo(() => {
    if (masterBreakoutPipeline.activeBreakouts && masterBreakoutPipeline.activeBreakouts.length > 0) {
      return masterBreakoutPipeline.activeBreakouts.slice(0, 8);
    }
    const list = runStockScanners(stocks, 'breakout');
    if (list && list.length > 0) return list.slice(0, 8);
    return gainers.slice(0, 8);
  }, [stocks, gainers, masterBreakoutPipeline.activeBreakouts]);

  // Unified 350+ NEPSE universe merged with live traded stock metrics
  const unifiedSearchUniverse = useMemo(() => {
    const liveMap = new Map();
    stocks.forEach(s => {
      if (s && s.symbol) {
        liveMap.set(s.symbol.toUpperCase(), s);
      }
    });

    const seen = new Set();
    const list = [];

    // 1. Add all live traded stocks first
    stocks.forEach(s => {
      if (s && s.symbol) {
        const sym = s.symbol.toUpperCase();
        seen.add(sym);
        list.push(s);
      }
    });

    // 2. Add all securities from NEPSE_UNIVERSE not yet added
    if (Array.isArray(NEPSE_UNIVERSE)) {
      NEPSE_UNIVERSE.forEach(u => {
        if (u && u.symbol) {
          const sym = u.symbol.toUpperCase();
          if (!seen.has(sym)) {
            seen.add(sym);
            list.push({
              symbol: sym,
              name: u.name || sym,
              companyName: u.name || sym,
              sector: u.sector || 'Others',
              ltp: u.basePrice || 100,
              pChange: 0,
              change: 0,
              volume: 0,
              isUntraded: true
            });
          }
        }
      });
    }

    return list;
  }, [stocks]);

  // Global Instant Search Matches (Searches across all 350+ stocks including GLBSL)
  const topSearchResults = useMemo(() => {
    if (!topSearch.trim()) return [];
    const q = topSearch.trim().toLowerCase();
    const exact = [];
    const startsWithSym = [];
    const containsSym = [];
    const startsWithName = [];
    const containsName = [];

    const candidateUniverse = unifiedSearchUniverse;

    candidateUniverse.forEach(s => {
      const sym = String(s.symbol || '').trim().toLowerCase();
      const name = String(s.name || s.companyName || '').toLowerCase();
      if (sym === q) {
        exact.push(s);
      } else if (sym.startsWith(q)) {
        startsWithSym.push(s);
      } else if (sym.includes(q)) {
        containsSym.push(s);
      } else if (name.startsWith(q)) {
        startsWithName.push(s);
      } else if (name.includes(q)) {
        containsName.push(s);
      }
    });

    return [...exact, ...startsWithSym, ...containsSym, ...startsWithName, ...containsName].slice(0, 20);
  }, [unifiedSearchUniverse, topSearch]);



  // High-Level Market Statistics & Aggregate Summary
  const marketSummaryStats = useMemo(() => {
    let totalTurnover = Number(indices?.nepse?.turnover || 0);
    let calculatedTurnover = 0;
    let totalVolume = 0;
    let totalTrades = 0;

    stocks.forEach(s => {
      const vol = Number(s.volume || s.totalTradedQuantity || 0);
      const ltp = Number(s.ltp || 0);
      const to = Number(s.turnover || s.totalTradedValue || (ltp * vol) || 0);
      calculatedTurnover += to;
      totalVolume += vol;
      totalTrades += Number(s.trades || s.transactions || s.totalTrades || 0);
    });

    if (!totalTurnover || totalTurnover <= 0) {
      totalTurnover = calculatedTurnover > 0 ? calculatedTurnover : Number(getCachedIndices()?.nepse?.turnover || 0);
    }
    if (!totalVolume || totalVolume <= 0) {
      totalVolume = stocks.reduce((sum, s) => sum + Number(s.volume || s.totalTradedQuantity || 0), 0);
    }
    if (!totalTrades || totalTrades <= 0) {
      totalTrades = Number(cachedSummaryForBreadth?.totalTransactions || 0);
    }

    const hasCachedBreadth = cachedSummaryForBreadth?.advances != null && (cachedSummaryForBreadth.advances > 0 || cachedSummaryForBreadth.declines > 0);
    const stockAdv = stocks.filter(s => (s.pChange || 0) > 0 && isPureNepseEquity(s)).length;
    const stockDec = stocks.filter(s => (s.pChange || 0) < 0 && isPureNepseEquity(s)).length;
    const stockUnc = stocks.filter(s => (s.pChange || 0) === 0 && ((s.volume || 0) > 0 || (s.turnover || 0) > 0) && isPureNepseEquity(s)).length;

    const adv = hasCachedBreadth ? cachedSummaryForBreadth.advances : (stockAdv > 0 || stockDec > 0 ? stockAdv : (cachedSummaryForBreadth?.advances || 0));
    const dec = hasCachedBreadth ? cachedSummaryForBreadth.declines : (stockAdv > 0 || stockDec > 0 ? stockDec : (cachedSummaryForBreadth?.declines || 0));
    const unc = hasCachedBreadth ? cachedSummaryForBreadth.unchanged : (stockAdv > 0 || stockDec > 0 ? stockUnc : (cachedSummaryForBreadth?.unchanged || 0));
    const breadthRatio = dec > 0 ? (adv / dec).toFixed(2) : (adv > 0 ? `${adv}:0` : '1.0');

    const floatVal = indices?.float?.value != null ? indices.float.value : null;
    const floatChg = indices?.float?.change != null ? indices.float.change : null;
    const floatPChg = indices?.float?.pChange != null ? indices.float.pChange : null;

    return {
      totalTurnover,
      totalVolume,
      totalTrades,
      adv,
      dec,
      unc,
      breadthRatio,
      floatVal,
      floatChg,
      floatPChg,
      totalScrips: stocks.length,
      tradedScrips: (adv + dec + unc)
    };
  }, [stocks, indices, cachedSummaryForBreadth]);

  // Watched & Alert Stocks list for the unified Watchlist & Alerts card
  const watchedStocks = useMemo(() => {
    const symbolMap = new Map((stocks || []).map(s => [String(s.symbol || '').toUpperCase().trim(), s]));
    let list = watchedOrAlertSymbols.map(sym => {
      const found = symbolMap.get(sym);
      if (found) return found;
      const fallback = (unifiedSearchUniverse || []).find(u => String(u.symbol || '').toUpperCase().trim() === sym);
      return fallback || { symbol: sym, ltp: 0, pChange: 0, sector: 'Others' };
    });

    if (topSearch.trim()) {
      const q = topSearch.trim().toLowerCase();
      list = list.filter(s => {
        const sym = String(s.symbol || '').toLowerCase();
        const name = String(s.name || s.companyName || '').toLowerCase();
        return sym.includes(q) || name.includes(q);
      });
    }

    return list;
  }, [stocks, watchedOrAlertSymbols, unifiedSearchUniverse, topSearch]);

  // Precompute enriched properties for watched stocks to eliminate rendering lag and scroll stutter
  const enrichedWatchedStocks = useMemo(() => {
    return watchedStocks.map(s => {
      const sym = s.symbol;
      const cfg = alertConfigs[sym] || deriveDefaultBreakoutPlan(s);
      const ltp = Number(s.ltp || 0);
      const pCh = Number(s.pChange || 0);
      const isBull = pCh >= 0;
      const rvol = calculateStockRvol(s);
      const isPriceMet = ltp >= Number(cfg.breakoutPrice);
      const isRvolMet = rvol >= Number(cfg.rvolThreshold);
      const isTriggered = isPriceMet && isRvolMet;
      const pctToPivot = ltp > 0 ? (((Number(cfg.breakoutPrice) - ltp) / ltp) * 100).toFixed(1) : 0;
      return {
        stock: s,
        sym,
        cfg,
        ltp,
        pCh,
        isBull,
        rvol,
        isPriceMet,
        isRvolMet,
        isTriggered,
        pctToPivot
      };
    });
  }, [watchedStocks, alertConfigs]);

  const cachedNepseHero = getCachedIndices()?.nepse;
  const fallbackHero = (cachedNepseHero?.value > 0) ? cachedNepseHero : (DEFAULT_OFFICIAL_INDICES?.nepse || { value: 0, change: 0, pChange: 0, turnover: 0 });
  const officialNepse = (indices?.nepse && Number(indices.nepse.value) > 0 && !indices?.isPlaceholder)
    ? indices.nepse
    : (cachedNepseHero?.value > 0 ? cachedNepseHero : null);

  const isMarketOpenNow = Boolean(marketStatus?.isOpen);
  const isClosedMarket = !isMarketOpenNow;

  let rawHeroVal = activeHeroIndex?.isStock
    ? (activeHeroIndex.val || { value: 0, change: 0, pChange: 0, turnover: 0 })
    : ((activeHeroIndex?.key === 'nepse' || activeHeroIndex?.name === 'NEPSE Index')
        ? (isClosedMarket && officialNepse?.value > 0
            ? officialNepse
            : (officialNepse || activeHeroIndex?.val || fallbackHero))
        : (activeHeroIndex?.val || fallbackHero));

  // Consistency reconciliation guard for headline index:
  // When market is closed (or indices.nepse already has an authoritative closing value and change),
  // Reconcile official close without mutating stale snapshot constants
  const hasAuthoritativeClose = isClosedMarket && Number(officialNepse?.value || 0) > 0;

  if (!hasAuthoritativeClose && !activeHeroIndex?.isStock && (activeHeroIndex?.key === 'nepse' || activeHeroIndex?.name === 'NEPSE Index') && heroTimeframe === '1D' && heroHistory && heroHistory.length > 0) {
    const lastTick = heroHistory[heroHistory.length - 1];
    const lastTickClose = Number(lastTick?.close || lastTick?.value || 0);
    if (lastTickClose > 0 && Math.abs(Number(rawHeroVal?.value || 0) - lastTickClose) > 0.01) {
      const prevC = Number(rawHeroVal?.prevClose || (rawHeroVal?.value && rawHeroVal?.change ? rawHeroVal.value - rawHeroVal.change : lastTickClose));
      const chg = +(lastTickClose - prevC).toFixed(2);
      const pchg = prevC > 0 ? +((chg / prevC) * 100).toFixed(2) : 0;
      rawHeroVal = {
        ...rawHeroVal,
        value: lastTickClose,
        change: chg,
        pChange: pchg,
        prevClose: prevC,
        reconciledWithIntraday: true
      };
    }
  }
  const heroVal = rawHeroVal;
  const isHeroBull = ((Number(heroVal.change) || 0) !== 0 ? Number(heroVal.change) : (Number(heroVal.pChange) || 0)) >= 0;

  // Slice history according to the active timeframe
  // 1W: 5 trading days, 1M: 22 trading days, 3M: 65 trading days, 6M: 130 trading days, 1Y: 245 trading days, ALL: all available
  const slicedHeroHistory = useMemo(() => {
    if (!heroHistory || !Array.isArray(heroHistory) || heroHistory.length === 0) return [];
    if (heroTimeframe === '1D') {
      const hasIntradayTicks = heroHistory.some(pt => {
        const timeStr = String(pt.time || pt.date || '');
        return /\d{1,2}:\d{2}/.test(timeStr);
      });
      let baseSeries = heroHistory;
      if (!hasIntradayTicks) {
        return heroHistory.length >= 2 ? heroHistory : [];
      }
      // Reconcile 1D chart's final point with indices.nepse.value when closed
      // Anchor curve end to settled closing value (matching headline).
      if (!activeHeroIndex?.isStock && (activeHeroIndex?.key === 'nepse' || activeHeroIndex?.name === 'NEPSE Index')) {
        const officialClose = Number(officialNepse?.value || heroVal?.value || indices?.nepse?.value || 0);
        if (isClosedMarket && officialClose > 0 && baseSeries.length > 0) {
          const lastPt = baseSeries[baseSeries.length - 1];
          const lastClose = Number(lastPt?.close || lastPt?.value || 0);
          if (Math.abs(lastClose - officialClose) <= 60 && (Math.abs(lastClose - officialClose) > 0.01 || (lastPt.time !== '03:00 PM' && lastPt.time !== '3:00 PM'))) {
            const updated = [...baseSeries];
            if (lastPt.time === '03:00 PM' || lastPt.time === '3:00 PM') {
              updated[updated.length - 1] = {
                ...lastPt,
                close: officialClose,
                value: officialClose,
                high: Math.max(Number(lastPt.high || officialClose), officialClose),
                low: Math.min(Number(lastPt.low || officialClose), officialClose)
              };
            } else {
              updated.push({
                time: '03:00 PM',
                timestamp: lastPt.timestamp ? (lastPt.timestamp > 1e11 ? lastPt.timestamp + 60000 : lastPt.timestamp + 60) : Math.floor(Date.now() / 1000),
                open: Number(lastPt.close || officialClose),
                high: Math.max(Number(lastPt.high || lastPt.close || officialClose), officialClose),
                low: Math.min(Number(lastPt.low || lastPt.close || officialClose), officialClose),
                close: officialClose,
                value: officialClose,
                volume: 0
              });
            }
            return updated;
          }
        }
      }
      return baseSeries;
    }
    const tfCounts = {
      '1W': 5,
      '1M': 22,
      '3M': 65,
      '6M': 130,
      '1Y': 245,
      'ALL': heroHistory.length
    };
    const count = tfCounts[heroTimeframe] || heroHistory.length;
    return heroHistory.slice(-count);
  }, [heroHistory, heroTimeframe, activeHeroIndex, heroVal?.value, heroVal?.change, heroVal?.prevClose, indices?.nepse?.value, marketStatus?.isOpen, officialNepse]);

  const heroTfStats = useMemo(() => {
    if (heroTimeframe === '1D' || !slicedHeroHistory || slicedHeroHistory.length < 2) {
      const c = Number(heroVal.change != null ? heroVal.change : (indices?.nepse?.change != null ? indices.nepse.change : 0));
      const prevC = Number(heroVal.prevClose || (heroVal.value && c ? heroVal.value - c : 0));
      const pc = heroVal.pChange != null
        ? Number(heroVal.pChange)
        : (indices?.nepse?.pChange != null
          ? Number(indices.nepse.pChange)
          : (prevC > 0 && c != null ? +((c / prevC) * 100).toFixed(2) : 0));
      return {
        change: c,
        pChange: pc,
        isBull: (c !== 0 ? c : pc) >= 0,
        periodLabel: '1D'
      };
    }
    const firstClose = Number(slicedHeroHistory[0]?.close || slicedHeroHistory[0]?.open || 0);
    const lastClose = Number(slicedHeroHistory[slicedHeroHistory.length - 1]?.close || 0);
    if (firstClose > 0 && lastClose > 0) {
      const diff = +(lastClose - firstClose).toFixed(2);
      const pct = +((diff / firstClose) * 100).toFixed(2);
      return {
        change: diff,
        pChange: pct,
        isBull: diff >= 0,
        periodLabel: heroTimeframe
      };
    }
    const c = Number(heroVal.change != null ? heroVal.change : (indices?.nepse?.change != null ? indices.nepse.change : 0));
    const pc = Number(heroVal.pChange != null ? heroVal.pChange : (indices?.nepse?.pChange != null ? indices.nepse.pChange : 0));
    return {
      change: c,
      pChange: pc,
      isBull: (c !== 0 ? c : pc) >= 0,
      periodLabel: '1D'
    };
  }, [heroTimeframe, slicedHeroHistory, heroVal, indices]);



  return (
    <div className="dashboard-container" style={{ width: '100%', maxWidth: '100%', margin: 0, padding: '8px 8px 80px', boxSizing: 'border-box' }}>

      {/* A1+A2: Risk disclaimer + simulated-data warning. Only visible on cold boot before live feed arrives. */}
      {(() => {
        const hasRealStocks = Array.isArray(stocks) && stocks.length > 20 && stocks.some(s => (s.volume || 0) > 0 || (s.turnover || 0) > 0 || s.isRealQuote === true);
        const summarySimulated = getCachedMarketSummary()?.isSimulated === true;
        const showSimulated = !hasRealStocks && (summarySimulated || (stocks.length > 0 && stocks.every(s => s?.isSimulated)));
        const resolvedQuality = !marketStatus?.isOpen ? 'MARKET_CLOSED' : (getCachedMarketSummary()?.dataQuality || 'CONNECTING');
        return (
          <DataQualityBanner
            isSimulated={showSimulated}
            dataQuality={showSimulated ? resolvedQuality : undefined}
            onRefresh={onRefresh}
          />
        );
      })()}

      {/* ── Live Market Sync Bar ── */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: '0 4px 6px',
        fontSize: 11,
        color: '#94a3b8'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{
            width: 7,
            height: 7,
            borderRadius: '50%',
            background: apiStatus === 'live' ? '#10b981' : '#f59e0b',
            boxShadow: apiStatus === 'live' ? '0 0 6px rgba(16, 185, 129, 0.6)' : 'none'
          }} />
          <span style={{ fontWeight: 700, color: '#e2e8f0', fontSize: 11.5 }}>
            {apiStatus === 'live' ? 'Live Market Feed' : 'Closing Snapshot'}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontFamily: 'monospace', fontSize: 11 }}>
          <Clock style={{ width: 11, height: 11, opacity: 0.7 }} />
          <span>Last updated: {formattedTimestamp}</span>
        </div>
      </div>

      {/* ── 1. PROMINENT TOP SEARCH BAR (Decoupled 0ms Latency Component) ── */}
      <TopSearchBar
        onSearchChange={handleSearchChange}
        onClear={clearTopSearch}
        unifiedSearchUniverse={unifiedSearchUniverse}
        topSearchResults={topSearchResults}
        isSearching={isSearching}
        setIsSearching={setIsSearching}
        topSearch={topSearch}
        handleStockClick={handleStockClick}
        setActiveHeroIndex={setActiveHeroIndex}
      />

      {/* ── 1B. LIVE STOCK SEARCH SPOTLIGHT CARD (Always prominently displayed when searching) ── */}
      {!isSearching && topSearch.trim() && topSearchResults.length > 0 && (() => {
        const topStock = topSearchResults[0];
        const isBull = (topStock.pChange || 0) >= 0;
        return (
          <div style={{
            background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.98), rgba(21, 25, 34, 0.98))',
            border: '1.5px solid rgba(56, 189, 248, 0.45)',
            borderRadius: 14,
            padding: '12px 14px',
            marginBottom: 12,
            boxShadow: '0 8px 30px rgba(0,0,0,0.5), 0 0 20px rgba(56, 189, 248, 0.15)',
            position: 'relative',
            overflow: 'hidden'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 17, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                    {topStock.symbol}
                  </span>
                  <span className="badge badge-primary" style={{ fontSize: 12 }}>
                    {topStock.sector}
                  </span>
                  <span style={{ fontSize: 12, fontWeight: 900, padding: '1px 6px', borderRadius: 4, background: 'rgba(56, 189, 248, 0.2)', color: '#38bdf8', border: '1px solid rgba(56, 189, 248, 0.3)' }}>
                    LIVE QUOTE
                  </span>
                </div>
                <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 2 }}>
                  {topStock.name || topStock.companyName}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 19, fontWeight: 900, fontFamily: 'var(--font-mono)', color: '#ffffff' }}>
                    Rs. {fmt(topStock.ltp)}
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 800, color: isBull ? 'var(--bull)' : '#f43f5e' }}>
                    {isBull ? '▲ +' : '▼ '}{fmt(topStock.change)} ({isBull ? '+' : ''}{(topStock.pChange || 0).toFixed(2)}%)
                  </div>
                </div>
                <button
                  type="button"
                  onClick={clearTopSearch}
                  style={{
                    background: 'rgba(255,255,255,0.1)',
                    border: '1px solid rgba(255,255,255,0.2)',
                    color: '#94a3b8',
                    borderRadius: '50%',
                    width: 26,
                    height: 26,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 13,
                    flexShrink: 0
                  }}
                  title="Dismiss spotlight card"
                  aria-label="Dismiss spotlight card"
                >
                  ✕
                </button>
              </div>
            </div>

            {/* Metrics Grid */}
            <div style={{
              display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6,
              padding: '8px 0', borderTop: '1px solid rgba(255,255,255,0.06)', borderBottom: '1px solid rgba(255,255,255,0.06)',
              marginBottom: 10, fontSize: 12
            }}>
              <div>
                <div style={{ color: '#94a3b8' }}>High</div>
                <div style={{ fontWeight: 800, color: '#e2e8f0', fontFamily: 'var(--font-mono)' }}>Rs. {fmt(topStock.high || topStock.ltp)}</div>
              </div>
              <div>
                <div style={{ color: '#94a3b8' }}>Low</div>
                <div style={{ fontWeight: 800, color: '#e2e8f0', fontFamily: 'var(--font-mono)' }}>Rs. {fmt(topStock.low || topStock.ltp)}</div>
              </div>
              <div>
                <div style={{ color: '#94a3b8' }}>Volume</div>
                <div style={{ fontWeight: 800, color: '#e2e8f0', fontFamily: 'var(--font-mono)' }}>{fmt(topStock.volume)}</div>
              </div>
              <div>
                <div style={{ color: '#94a3b8' }}>Turnover</div>
                <div style={{ fontWeight: 800, color: '#e2e8f0', fontFamily: 'var(--font-mono)' }}>{fmtCr(topStock.turnover)}</div>
              </div>
            </div>

            {/* Action Buttons */}
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => {
                  handleStockClick(topStock);
                  clearTopSearch();
                }}
                style={{
                  flex: 2,
                  background: 'linear-gradient(135deg, #0284c7, #2563eb)',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: 8,
                  padding: '8px 12px',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6
                }}
              >
                <LineChart size={14} /> Open Full Stock Detail & Analysis
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveHeroIndex({
                    name: topStock.name || topStock.companyName || topStock.symbol,
                    symbol: topStock.symbol,
                    key: topStock.symbol,
                    val: {
                      value: topStock.ltp,
                      change: topStock.change,
                      pChange: topStock.pChange,
                      prevClose: topStock.prevClose,
                      turnover: topStock.turnover,
                      volume: topStock.volume
                    },
                    isStock: true
                  });
                  clearTopSearch();
                }}
                style={{
                  flex: 1.2,
                  background: 'rgba(56, 189, 248, 0.15)',
                  color: '#38bdf8',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  borderRadius: 8,
                  padding: '8px 10px',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4
                }}
              >
                <Zap size={13} /> Hero Chart
              </button>
            </div>
          </div>
        );
      })()}

      {/* ── 2. UP DASHBOARD SCROLLING WATCHLIST BREAKOUT TICKER (PRICE & VOLUME ONLY) ── */}
      <div style={{
        position: 'relative',
        marginBottom: 10,
        borderRadius: 12,
        overflow: 'hidden',
        background: watchlistBreakoutItems.length > 0 
          ? 'linear-gradient(90deg, rgba(24, 18, 12, 0.95), rgba(15, 23, 42, 0.95), rgba(15, 23, 42, 0.95))'
          : 'linear-gradient(90deg, rgba(15, 23, 42, 0.95), rgba(21, 25, 34, 0.95))',
        border: watchlistBreakoutItems.length > 0
          ? '1.5px solid rgba(16, 185, 129, 0.5)'
          : '1px solid var(--border)',
        boxShadow: watchlistBreakoutItems.length > 0
          ? '0 4px 20px rgba(16, 185, 129, 0.15), 0 2px 6px rgba(0,0,0,0.4)'
          : '0 4px 14px rgba(0,0,0,0.2)',
        display: 'flex',
        alignItems: 'center',
        height: 40,
        zIndex: 5
      }}>
        {/* Fixed Left Header Badge - Ultra Compact */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          padding: '0 8px',
          height: '100%',
          flexShrink: 0,
          background: watchlistBreakoutItems.length > 0
            ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.22), rgba(5, 150, 105, 0.18))'
            : 'rgba(56, 189, 248, 0.08)',
          borderRight: watchlistBreakoutItems.length > 0
            ? '1px solid rgba(16, 185, 129, 0.35)'
            : '1px solid rgba(56, 189, 248, 0.2)',
          zIndex: 2
        }}>
          {watchlistBreakoutItems.length > 0 ? (
            <>
              <span style={{
                display: 'inline-block',
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: '#10b981',
                boxShadow: '0 0 6px #10b981',
                animation: 'pulse-dot-anim 1.2s infinite'
              }} />
              <Zap size={10} color="#10b981" />
              <span style={{
                fontSize: 12,
                fontWeight: 900,
                color: '#34d399',
                letterSpacing: '0.02em',
                whiteSpace: 'nowrap'
              }}>
                Alert ({watchlistBreakoutItems.length})
              </span>
            </>
          ) : (
            <>
              <Zap size={10} color="#38bdf8" />
              <span style={{
                fontSize: 12,
                fontWeight: 900,
                color: '#38bdf8',
                letterSpacing: '0.02em',
                whiteSpace: 'nowrap'
              }}>
                NEPSE
              </span>
            </>
          )}
        </div>

        {/* Scrolling Marquee Track - Brisk, Readable & High-Impact NEPSE News */}
        <div
          style={{
            flex: 1,
            overflow: 'hidden',
            position: 'relative',
            height: '100%',
            display: 'flex',
            alignItems: 'center'
          }}
        >
          <div
            className="ticker-scroll"
            style={{
              display: 'flex',
              alignItems: 'center',
              whiteSpace: 'nowrap',
              animation: (watchlistBreakoutItems.length + newsTickerItems.length) >= 4 ? 'ticker-move 38s linear infinite' : 'none',
              willChange: 'transform',
              transform: 'translate3d(0, 0, 0)',
              gap: 0,
              paddingLeft: 12
            }}
          >
            {((watchlistBreakoutItems.length + newsTickerItems.length) >= 4 ? [0, 1] : [0]).map((copyIndex) => (
              <React.Fragment key={copyIndex}>
                {/* Watchlist Breakout Stocks (Price & Volume) */}
                {watchlistBreakoutItems.map((bo) => (
                  <div
                    key={`bo_${copyIndex}_${bo.symbol}`}
                    onClick={() => handleStockClick(bo.stock)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      padding: '3px 10px',
                      marginRight: 16,
                      background: 'rgba(16, 185, 129, 0.12)',
                      border: '1px solid rgba(16, 185, 129, 0.45)',
                      borderRadius: 10,
                      cursor: 'pointer',
                      transition: 'background-color 0.15s ease'
                    }}
                    title={`Click to view ${bo.symbol} detail`}
                  >
                    <span style={{
                      background: 'linear-gradient(135deg, #10b981, #059669)',
                      color: '#ffffff',
                      fontSize: 12,
                      fontWeight: 900,
                      padding: '1px 5px',
                      borderRadius: 5,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      letterSpacing: '0.03em'
                    }}>
                      <Zap size={9} /> BREAKOUT
                    </span>
                    <strong style={{ color: '#ffffff', fontSize: 12.5, fontFamily: 'var(--font-mono)', fontWeight: 900 }}>
                      {bo.symbol}
                    </strong>
                    <span style={{ color: (Number(bo.pChange) || 0) >= 0 ? '#34d399' : '#f87171', fontSize: 12, fontWeight: 800, fontFamily: 'var(--font-mono)' }}>
                      Rs. {fmt(bo.ltp)} ({(Number(bo.pChange) || 0) > 0 ? '+' : ''}{(Number(bo.pChange) || 0).toFixed(2)}%)
                    </span>
                    <span style={{
                      color: '#fbbf24',
                      fontSize: 12,
                      fontWeight: 800,
                      background: 'rgba(245, 158, 11, 0.2)',
                      padding: '1px 5px',
                      borderRadius: 4
                    }}>
                      Vol: {bo.rvol != null && Number(bo.rvol) >= 1 ? `${(Number(bo.rvol) || 1).toFixed(1)}x` : fmt(bo.volume)}
                    </span>
                  </div>
                ))}

                {/* High-Impact NEPSE News Headlines */}
                {newsTickerItems.map((item) => (
                  <div
                    key={`news_${copyIndex}_${item.id || item.title}`}
                    onClick={() => {
                      if (item.url) openExternalUrl(item.url);
                      else setActiveTab('services');
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '3px 10px',
                      marginRight: 18,
                      background: 'rgba(56, 189, 248, 0.08)',
                      border: '1px solid rgba(56, 189, 248, 0.22)',
                      borderRadius: 10,
                      cursor: item.url ? 'pointer' : 'default',
                      transition: 'all 0.15s ease'
                    }}
                    title={item.title}
                  >
                    <span style={{
                      background: 'rgba(56, 189, 248, 0.18)',
                      color: '#38bdf8',
                      fontSize: 12,
                      fontWeight: 900,
                      padding: '1px 5px',
                      borderRadius: 4,
                      whiteSpace: 'nowrap'
                    }}>
                      {item.source || 'NEPSE'}
                    </span>
                    <span style={{
                      color: '#cbd5e1',
                      fontSize: 12,
                      fontWeight: 600,
                      maxWidth: 420,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap'
                    }}>
                      {item.title}
                    </span>
                  </div>
                ))}
              </React.Fragment>
            ))}
          </div>
        </div>

        {/* Jump to Watchlist Card Button */}
        <button
          type="button"
          onClick={() => {
            const el = document.getElementById('watchlist-card-section') || document.querySelector('.watchlist-stock-row');
            if (el) el.scrollIntoView({ behavior: 'smooth' });
          }}
          style={{
            background: 'transparent',
            border: 'none',
            borderLeft: '1px solid rgba(255, 255, 255, 0.08)',
            color: '#94a3b8',
            padding: '0 10px',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            fontSize: 12,
            fontWeight: 700,
            cursor: 'pointer',
            flexShrink: 0,
            transition: 'color 0.15s'
          }}
          onMouseEnter={e => e.currentTarget.style.color = '#38bdf8'}
          onMouseLeave={e => e.currentTarget.style.color = '#94a3b8'}
          title="Jump to Watchlist Section"
        >
          <Eye size={12} />
          <span>List</span>
        </button>
      </div>

      {/* ── 3. HERO INDEX CARD ── */}
      <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 16, padding: '12px 14px', marginBottom: 12 }}>
        
        {/* Top Header Row */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div
              onClick={() => {
                if (activeHeroIndex?.isStock) {
                  setActiveHeroIndex({
                    name: "NEPSE Index",
                    key: "nepse",
                    val: (indices?.nepse?.value > 0) ? indices.nepse : (getCachedIndices()?.nepse || DEFAULT_OFFICIAL_INDICES?.nepse || { value: 0, change: 0, pChange: 0, turnover: 0 })
                  });
                } else {
                  setShowSubIndicesModal(true);
                }
              }}
              style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
            >
              <span style={{ fontSize: 17, fontWeight: 900, color: 'var(--text-primary)' }}>
                {activeHeroIndex.name}
              </span>
              {!activeHeroIndex?.isStock && (
                <ChevronDown style={{ width: 15, height: 15, color: 'var(--text-muted)' }} />
              )}
            </div>

            {activeHeroIndex?.isStock && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveHeroIndex({
                    name: "NEPSE Index",
                    key: "nepse",
                    val: (indices?.nepse?.value > 0) ? indices.nepse : (getCachedIndices()?.nepse || DEFAULT_OFFICIAL_INDICES?.nepse || { value: 0, change: 0, pChange: 0, turnover: 0 })
                  });
                }}
                style={{
                  background: 'linear-gradient(135deg, rgba(56, 189, 248, 0.25), rgba(37, 99, 235, 0.25))',
                  border: '1.5px solid rgba(56, 189, 248, 0.6)',
                  borderRadius: 8,
                  padding: '3px 10px',
                  fontSize: 12,
                  color: '#38bdf8',
                  fontWeight: 900,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 4,
                  boxShadow: '0 2px 8px rgba(56, 189, 248, 0.2)'
                }}
                title="Return Hero Chart to NEPSE Index"
              >
                ← Return to NEPSE Index
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            {/* Line / Candle mode toggle */}
            <div style={{ display: 'flex', background: 'rgba(255,255,255,0.06)', borderRadius: 8, padding: 2 }}>
              <button
                onClick={() => setHeroChartMode('line')}
                style={{
                  background: heroChartMode === 'line' ? 'var(--bull)' : 'transparent',
                  color: heroChartMode === 'line' ? '#fff' : 'var(--text-muted)',
                  border: 'none', borderRadius: 6, padding: '4px 8px', cursor: 'pointer'
                }}
                title="Line Chart"
              >
                <TrendingUp style={{ width: 13, height: 13 }} />
              </button>
              <button
                onClick={() => setHeroChartMode('candle')}
                style={{
                  background: heroChartMode === 'candle' ? 'var(--bull)' : 'transparent',
                  color: heroChartMode === 'candle' ? '#fff' : 'var(--text-muted)',
                  border: 'none', borderRadius: 6, padding: '4px 8px', cursor: 'pointer'
                }}
                title="Candlestick Chart"
              >
                <BarChart2 style={{ width: 13, height: 13 }} />
              </button>
              <button
                type="button"
                onClick={handleToggleHeroFullscreen}
                style={{
                  background: 'transparent',
                  color: 'var(--text-muted)',
                  border: 'none', borderRadius: 6, padding: '4px 8px', cursor: 'pointer',
                  display: 'flex', alignItems: 'center'
                }}
                title="Fullscreen Landscape View"
              >
                <Maximize2 style={{ width: 13, height: 13 }} />
              </button>
            </div>
          </div>
        </div>

        {/* Prominent Institutional Price, Delta Badge & Turnover */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{
              fontSize: 26, fontWeight: 900, color: '#ffffff',
              fontFamily: 'var(--font-mono)', letterSpacing: '-0.03em'
            }}>
              {Number(heroVal.value) > 0 ? fmt(heroVal.value) : '—'}
            </span>
            <span style={{
              fontSize: 12, fontWeight: 800, padding: '4px 9px', borderRadius: 7,
              background: heroTfStats.isBull ? 'rgba(16, 185, 129, 0.15)' : 'rgba(244, 63, 94, 0.15)',
              border: heroTfStats.isBull ? '1px solid rgba(16, 185, 129, 0.4)' : '1px solid rgba(244, 63, 94, 0.4)',
              color: heroTfStats.isBull ? '#10B981' : '#fb7185',
              fontFamily: 'var(--font-mono)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4
            }}>
              <span>{heroTfStats.isBull ? '▲ +' : '▼ -'}{fmt(Math.abs(heroTfStats.change || 0))} pts</span>
              <span>({heroTfStats.isBull ? '+' : '-'}{Math.abs(heroTfStats.pChange || 0).toFixed(2)}%)</span>
              {heroTimeframe !== '1D' && <span style={{ fontSize: 12, opacity: 0.85 }}>· {heroTimeframe}</span>}
            </span>
          </div>

          <div style={{ fontSize: 12, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
            Turnover: <strong style={{ color: '#fff' }}>{(() => {
              const to = Number(activeHeroIndex?.isStock ? (heroVal.turnover || 0) : (heroVal.turnover || indices?.nepse?.turnover || 0));
              if (to >= 1e9) return `${(to / 1e9).toFixed(2)} Arba`;
              if (to > 0) return `${(to / 1e7).toFixed(2)} Cr`;
              return '—';
            })()}</strong>
          </div>
        </div>

        {/* NRB Macro Regime (liquidity) — primary driver of NEPSE direction */}
        <div style={{ marginBottom: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <NRBMacroWidget compact />
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              onClick={() => {
                setIsSearching(false);
                setShowSignalTrackerModal(true);
              }}
              style={{
                background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.12) 0%, rgba(6, 78, 59, 0.22) 100%)',
                border: '1px solid rgba(16, 185, 129, 0.35)',
                borderRadius: 20,
                padding: '5px 14px',
                fontSize: 12,
                fontWeight: 800,
                color: '#34d399',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 7,
                cursor: 'pointer',
                boxShadow: '0 2px 8px rgba(16, 185, 129, 0.12)'
              }}
            >
              <span>📊</span>
              <span>Algorithmic Signal Track Record</span>
              {(effectiveTrackerStats || signalTrackerStats) && ((effectiveTrackerStats?.total ?? signalTrackerStats?.total ?? 0) > 0 || (effectiveTrackerStats?.openCount ?? 0) > 0) && (
                <span style={{
                  background: 'rgba(16, 185, 129, 0.25)',
                  border: '1px solid rgba(16, 185, 129, 0.45)',
                  borderRadius: 12,
                  padding: '1px 8px',
                  fontSize: 11,
                  fontWeight: 900,
                  color: '#6ee7b7'
                }}>
                  {/* BUG FIX: Use backend summary win rate (effectiveTrackerStats) so the badge
                      shows real audited win rate from SQLite, not 0% from empty localStorage */}
                  {(effectiveTrackerStats?.closedCount ?? signalTrackerStats.closedCount) > 0
                    ? `${effectiveTrackerStats?.winRate ?? signalTrackerStats.winRate}% Win Rate`
                    : `${effectiveTrackerStats?.openCount ?? signalTrackerStats.openCount} Active`}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* SEBON Market-Wide Index Circuit Breaker Telemetry Alert (5% & 8% Thresholds) */}
        {!activeHeroIndex?.isStock && activeHeroIndex?.key === 'nepse' && heroTimeframe === '1D' && Math.abs(heroTfStats.pChange || 0) >= 4.0 && (
          <div style={{
            marginBottom: 10,
            padding: '7px 12px',
            borderRadius: 8,
            fontSize: 12,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            background: Math.abs(heroTfStats.pChange) >= 8.0 
              ? 'rgba(244, 63, 94, 0.2)' 
              : Math.abs(heroTfStats.pChange) >= 5.0 
                ? 'rgba(245, 158, 11, 0.2)' 
                : 'rgba(56, 189, 248, 0.15)',
            border: Math.abs(heroTfStats.pChange) >= 8.0 
              ? '1px solid #F43F5E' 
              : Math.abs(heroTfStats.pChange) >= 5.0 
                ? '1px solid #F59E0B' 
                : '1px solid #38BDF8',
            color: Math.abs(heroTfStats.pChange) >= 8.0 
              ? '#FCA5A5' 
              : Math.abs(heroTfStats.pChange) >= 5.0 
                ? '#FCD34D' 
                : '#7DD3FC'
          }}>
            <AlertTriangle style={{ width: 14, height: 14, flexShrink: 0 }} />
            <span>
              {Math.abs(heroTfStats.pChange) >= 8.0
                ? `🚨 SEBON Level 2 Circuit Breaker: Index moved ${heroTfStats.pChange > 0 ? '+' : ''}${heroTfStats.pChange.toFixed(2)}% (≥8%). Full session halt triggered.`
                : Math.abs(heroTfStats.pChange) >= 5.0
                  ? `⚠️ SEBON Level 1 Circuit Breaker: Index moved ${heroTfStats.pChange > 0 ? '+' : ''}${heroTfStats.pChange.toFixed(2)}% (≥5%). 15-minute trading suspension active.`
                  : `⚡ SEBON Circuit Radar: Index at ${heroTfStats.pChange > 0 ? '+' : ''}${heroTfStats.pChange.toFixed(2)}% is within 1% of the 5% market circuit breaker threshold.`}
            </span>
          </div>
        )}

        {/* Dedicated Responsive Timeframe Selector Bar */}
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 4,
          background: 'rgba(255,255,255,0.035)',
          border: '1px solid var(--border)',
          borderRadius: 10,
          padding: '3px',
          marginBottom: 10,
          overflowX: 'auto',
          scrollbarWidth: 'none'
        }}>
          {['1D', '1W', '1M', '3M', '6M', '1Y', 'ALL'].map(tf => (
            <button
              key={tf}
              type="button"
              onClick={() => handleHeroTimeframeChange(tf)}
              style={{
                flex: 1,
                minWidth: 36,
                background: heroTimeframe === tf ? 'var(--primary)' : 'transparent',
                color: heroTimeframe === tf ? '#fff' : 'var(--text-muted)',
                border: 'none',
                borderRadius: 7,
                padding: '6px 0',
                fontSize: 12,
                fontWeight: 800,
                cursor: 'pointer',
                textAlign: 'center',
                transition: 'all 0.15s ease'
              }}
            >
              {tf}
            </button>
          ))}
        </div>

        {/* ── Sub-Millisecond Progress Bar Shimmer Line for NEPSE Chart ── */}
        <LoadingShimmerBar active={Boolean(heroChartLoading)} />

        {/* Intraday Line/Candle Chart */}
        <ShareHubChart
          history={slicedHeroHistory}
          symbol={activeHeroIndex?.symbol || activeHeroIndex.name}
          isIndex={!activeHeroIndex?.isStock}
          isIntraday={heroTimeframe === '1D'}
          mode={heroChartMode}
          stock={{
            symbol: activeHeroIndex?.symbol || activeHeroIndex.name,
            ltp: heroVal.value,
            change: heroTfStats.change,
            pChange: heroTfStats.pChange,
            prevClose: heroVal.prevClose || indices?.nepse?.prevClose || indices?.nepse?.previousClose
          }}
          chartTimeframe={heroTimeframe}
          onTimeframeChange={handleHeroTimeframeChange}
          showTimeframeBar={false}
          showAdvancedChartBtn={true}
          onOpenTradingView={() => setShowTVModal(true)}
          onToggleFullscreen={handleToggleHeroFullscreen}
          height={240}
        />
      </div>

      {/* ── 3B. MARKET BREADTH & CIRCUIT MONITOR (Placed directly below NEPSE Chart) ── */}
      {(() => {
        const totalBreadth = (advancedCount + declinedCount + unchangedCount) || 1;
        const advPct = Math.round((advancedCount / totalBreadth) * 100);
        const decPct = Math.round((declinedCount / totalBreadth) * 100);
        const uncPct = Math.max(0, 100 - advPct - decPct);

        let filteredBreadthStocks = [];
        if (breadthFilter && Array.isArray(stocks)) {
          const eqStocks = stocks.filter(s => isPureNepseEquity(s));
          if (breadthFilter === 'advanced') filteredBreadthStocks = eqStocks.filter(s => (Number(s.pChange) || 0) > 0).sort((a, b) => (Number(b.pChange) || 0) - (Number(a.pChange) || 0));
          else if (breadthFilter === 'declined') filteredBreadthStocks = eqStocks.filter(s => (Number(s.pChange) || 0) < 0).sort((a, b) => (Number(a.pChange) || 0) - (Number(b.pChange) || 0));
          else if (breadthFilter === 'unchanged') filteredBreadthStocks = eqStocks.filter(s => (Number(s.pChange) || 0) === 0 && ((Number(s.volume) || 0) > 0 || (Number(s.turnover) || 0) > 0));
          else if (breadthFilter === 'circuit_pos') filteredBreadthStocks = eqStocks.filter(s => isCircuitStock(s, 'pos')).sort((a, b) => (Number(b.pChange) || 0) - (Number(a.pChange) || 0));
          else if (breadthFilter === 'circuit_neg') filteredBreadthStocks = eqStocks.filter(s => isCircuitStock(s, 'neg')).sort((a, b) => (Number(a.pChange) || 0) - (Number(b.pChange) || 0));
        }

        return (
          <div style={{
            background: 'var(--bg-card)',
            border: '1px solid var(--border)',
            borderRadius: 16,
            padding: '12px 14px',
            marginBottom: 12
          }}>
            {/* Header row */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <Activity style={{ width: 14, height: 14, color: 'var(--primary-light)' }} />
                <span style={{ fontSize: 13, fontWeight: 900, color: '#ffffff' }}>Market Breadth & Circuits</span>
                {(cachedSummaryForBreadth?.advances != null && (cachedSummaryForBreadth.advances > 0 || cachedSummaryForBreadth.declines > 0)) ? (
                  <span style={{ fontSize: 11, color: '#38bdf8', background: 'rgba(56, 189, 248, 0.12)', border: '1px solid rgba(56, 189, 248, 0.25)', padding: '1px 7px', borderRadius: 6, fontWeight: 700 }}>
                    Official NEPSE: {cachedSummaryForBreadth.advances} Adv / {cachedSummaryForBreadth.declines} Dec / {cachedSummaryForBreadth.unchanged} Unc
                  </span>
                ) : (advancedCount > 0 || declinedCount > 0) ? (
                  <span style={{ fontSize: 11, color: '#38bdf8', background: 'rgba(56, 189, 248, 0.12)', border: '1px solid rgba(56, 189, 248, 0.25)', padding: '1px 7px', borderRadius: 6, fontWeight: 700 }}>
                    Traded Breadth: {advancedCount} Adv / {declinedCount} Dec / {unchangedCount} Unc
                  </span>
                ) : (
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>({totalBreadth} Scrips Traded)</span>
                )}
              </div>
              <span
                onClick={() => setBreadthModalTab(breadthFilter || 'advanced')}
                style={{ fontSize: 12, color: 'var(--primary-light)', cursor: 'pointer', fontWeight: 800 }}
              >
                Full Breakdown ↗
              </span>
            </div>



            {/* Proportional Ratio Bar */}
            <div style={{
              height: 7,
              borderRadius: 4,
              overflow: 'hidden',
              display: 'flex',
              gap: 2,
              background: 'rgba(255,255,255,0.05)',
              marginBottom: 10
            }}>
              <div style={{ width: `${advPct}%`, background: 'var(--bull)' }} title={`Advanced: ${advancedCount} (${advPct}%)`} />
              <div style={{ width: `${uncPct}%`, background: 'rgba(255,255,255,0.25)' }} title={`Unchanged: ${unchangedCount} (${uncPct}%)`} />
              <div style={{ width: `${decPct}%`, background: '#F43F5E' }} title={`Declined: ${declinedCount} (${decPct}%)`} />
            </div>

            {/* Interactive Breadth Filter Chips */}
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto', scrollbarWidth: 'none', paddingBottom: 2 }}>
              {[
                { id: 'advanced', label: `▲ Advances ${advancedCount}`, sub: `${advPct}%`, col: 'var(--bull)', bg: 'rgba(16,185,129,0.1)' },
                { id: 'declined', label: `▼ Declines ${declinedCount}`, sub: `${decPct}%`, col: '#F43F5E', bg: 'rgba(244,63,94,0.1)' },
                { id: 'unchanged', label: `◼ Flat ${unchangedCount}`, sub: `${uncPct}%`, col: 'var(--text-muted)', bg: 'rgba(255,255,255,0.04)' },
                { id: 'circuit_pos', label: `⚡ +Circuit ${circuitPosCount}`, sub: '+15% Limit', col: '#10B981', bg: 'rgba(16,185,129,0.12)' },
                { id: 'circuit_neg', label: `⚡ -Circuit ${circuitNegCount}`, sub: '-15% Limit', col: '#F43F5E', bg: 'rgba(244,63,94,0.12)' },
              ].map(chip => {
                const isSelected = breadthFilter === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => setBreadthFilter(prev => prev === chip.id ? null : chip.id)}
                    style={{
                      background: isSelected ? chip.col : chip.bg,
                      color: isSelected ? (chip.id === 'unchanged' ? '#fff' : '#0B0E14') : chip.col,
                      border: isSelected ? `1.5px solid ${chip.col}` : `1px solid ${chip.col}30`,
                      borderRadius: 8,
                      padding: '5px 10px',
                      fontSize: 12,
                      fontWeight: 800,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      transition: 'background-color 0.15s ease'
                    }}
                  >
                    <span>{chip.label}</span>
                    <span style={{ fontSize: 12, opacity: 0.8 }}>({chip.sub})</span>
                  </button>
                );
              })}
            </div>

            {/* Active filter notification with interactive stock drawer */}
            {breadthFilter && (
              <div style={{ marginTop: 10 }}>
                <div style={{
                  padding: '6px 12px',
                  borderRadius: 8,
                  background: 'rgba(56, 117, 246, 0.12)',
                  border: '1px solid rgba(56, 117, 246, 0.3)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontSize: 12,
                  marginBottom: 8
                }}>
                  <span style={{ color: '#93c5fd', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span>Showing:</span>
                    <strong style={{ color: '#fff', textTransform: 'capitalize' }}>
                      {breadthFilter.replace('_', ' ')}
                    </strong>
                    <span style={{
                      background: 'rgba(255,255,255,0.15)',
                      padding: '1px 7px',
                      borderRadius: 6,
                      fontSize: 12,
                      fontWeight: 800,
                      color: '#ffffff'
                    }}>
                      {filteredBreadthStocks.length} Scrips
                    </span>
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <button
                      onClick={() => setBreadthModalTab(breadthFilter)}
                      style={{ background: 'none', border: 'none', color: '#38bdf8', cursor: 'pointer', fontWeight: 800, fontSize: 12 }}
                    >
                      Full Table ↗
                    </button>
                    <button
                      onClick={() => setBreadthFilter(null)}
                      style={{ background: 'none', border: 'none', color: '#f87171', cursor: 'pointer', fontWeight: 800, fontSize: 12 }}
                    >
                      Clear ✕
                    </button>
                  </div>
                </div>

                {/* Interactive list of matching stocks */}
                {filteredBreadthStocks.length === 0 ? (
                  <div style={{ padding: '12px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                    No scrips currently matching {breadthFilter.replace('_', ' ')} in this session.
                  </div>
                ) : (
                  <div style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    maxHeight: 280,
                    overflowY: 'auto',
                    paddingRight: 2,
                    scrollbarWidth: 'thin'
                  }}>
                    {filteredBreadthStocks.slice(0, 20).map(stock => {
                      const pCh = Number(stock.pChange || 0);
                      const isUp = pCh > 0;
                      const isDown = pCh < 0;
                      const isCircuit = isCircuitStock(stock);
                      return (
                        <div
                          key={stock.symbol}
                          onClick={() => handleStockClick(stock)}
                          style={{
                            background: 'rgba(255, 255, 255, 0.04)',
                            border: isCircuit
                              ? (isUp ? '1px solid rgba(16, 185, 129, 0.45)' : '1px solid rgba(244, 63, 94, 0.45)')
                              : '1px solid rgba(255, 255, 255, 0.06)',
                            borderRadius: 10,
                            padding: '8px 12px',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            cursor: 'pointer',
                            transition: 'background 0.15s ease'
                          }}
                        >
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span style={{ fontWeight: 900, fontSize: 13, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                                {stock.symbol}
                              </span>
                              {isCircuit && (
                                <span style={{
                                  fontSize: 12,
                                  fontWeight: 900,
                                  padding: '1px 5px',
                                  borderRadius: 4,
                                  background: isUp ? 'rgba(16, 185, 129, 0.2)' : 'rgba(244, 63, 94, 0.2)',
                                  color: isUp ? '#34d399' : '#f87171',
                                  border: isUp ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid rgba(244, 63, 94, 0.3)'
                                }}>
                                  ⚡ CIRCUIT (15%)
                                </span>
                              )}
                            </div>
                            <span style={{ fontSize: 12, color: 'var(--text-muted)', maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {stock.name || stock.companyName || stock.symbol}
                            </span>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <div style={{ textAlign: 'right' }}>
                              <div style={{ fontSize: 13, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                                Rs. {Number(stock.ltp || stock.price || 0).toLocaleString('en-IN')}
                              </div>
                              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                                {stock.turnover ? `Rs. ${(Number(stock.turnover) / 10000000).toFixed(2)}Cr` : (stock.volume ? `${Number(stock.volume).toLocaleString('en-IN')} qty` : '')}
                              </div>
                            </div>

                            <div style={{
                              minWidth: 64,
                              textAlign: 'center',
                              padding: '4px 7px',
                              borderRadius: 6,
                              fontSize: 12,
                              fontWeight: 900,
                              fontFamily: 'var(--font-mono)',
                              background: isUp ? 'rgba(16, 185, 129, 0.15)' : isDown ? 'rgba(244, 63, 94, 0.15)' : 'rgba(255, 255, 255, 0.08)',
                              color: isUp ? '#34d399' : isDown ? '#f87171' : 'var(--text-muted)',
                              border: isUp ? '1px solid rgba(16, 185, 129, 0.3)' : isDown ? '1px solid rgba(244, 63, 94, 0.3)' : '1px solid rgba(255, 255, 255, 0.1)'
                            }}>
                              {pCh > 0 ? `+${pCh.toFixed(2)}%` : `${pCh.toFixed(2)}%`}
                            </div>
                          </div>
                        </div>
                      );
                    })}

                    {filteredBreadthStocks.length > 20 && (
                      <button
                        onClick={() => setBreadthModalTab(breadthFilter)}
                        style={{
                          background: 'rgba(255, 255, 255, 0.06)',
                          border: '1px solid rgba(255, 255, 255, 0.1)',
                          borderRadius: 8,
                          padding: '7px 12px',
                          fontSize: 12,
                          fontWeight: 800,
                          color: '#38bdf8',
                          cursor: 'pointer',
                          marginTop: 4
                        }}
                      >
                        View All {filteredBreadthStocks.length} Scrips in Full Table ↗
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* ── 3C. MARKET SUMMARY & STATISTICS (Follows Market Breadth) ── */}
      <div style={{
        background: 'var(--bg-card)',
        border: '1px solid var(--border)',
        borderRadius: 16,
        padding: '14px',
        marginBottom: 12
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <BarChart2 style={{ width: 16, height: 16, color: 'var(--primary-light)' }} />
            <span style={{ fontSize: 13.5, fontWeight: 900, color: '#ffffff' }}>Market Summary & Statistics</span>
          </div>
          <span style={{ fontSize: 12, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
            NPT {marketStatus?.nptTime || '11:00 AM – 3:00 PM'}
          </span>
        </div>

        {/* 6 High-Value Institutional Metrics Grid */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 140px), 1fr))',
          gap: 8
        }}>
          {/* Total Turnover */}
          <div style={{
            background: 'rgba(255, 255, 255, 0.02)',
            border: '1px solid var(--border)',
            borderRadius: 10,
            padding: '8px 10px'
          }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 600 }}>Total Turnover</div>
            <div style={{ fontSize: 16, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
              {fmtCr(marketSummaryStats.totalTurnover)}
            </div>
          </div>

          {/* Traded Shares */}
          <div style={{
            background: 'rgba(255, 255, 255, 0.02)',
            border: '1px solid var(--border)',
            borderRadius: 10,
            padding: '8px 10px'
          }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 600 }}>Traded Shares</div>
            <div style={{ fontSize: 16, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
              {marketSummaryStats.totalVolume >= 1000000 
                ? `${(marketSummaryStats.totalVolume / 1000000).toFixed(2)}M Units` 
                : `${marketSummaryStats.totalVolume.toLocaleString()} Units`}
            </div>
          </div>

          {/* Total Transactions */}
          <div style={{
            background: 'rgba(255, 255, 255, 0.02)',
            border: '1px solid var(--border)',
            borderRadius: 10,
            padding: '8px 10px'
          }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 600 }}>Transactions</div>
            <div style={{ fontSize: 16, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
              {marketSummaryStats.totalTrades.toLocaleString()} Trades
            </div>
          </div>

          {/* Float Index */}
          <div style={{
            background: 'rgba(255, 255, 255, 0.02)',
            border: '1px solid var(--border)',
            borderRadius: 10,
            padding: '8px 10px'
          }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 600 }}>Float Index</div>
            <div style={{ fontSize: 16, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 4 }}>
              <span>{marketSummaryStats.floatVal}</span>
              <span style={{ fontSize: 12, fontWeight: 800, color: marketSummaryStats.floatChg >= 0 ? 'var(--bull)' : '#F43F5E' }}>
                {marketSummaryStats.floatChg >= 0 ? '+' : ''}{marketSummaryStats.floatChg}
              </span>
            </div>
          </div>

          {/* Market Breadth Ratio */}
          <div style={{
            background: 'rgba(255, 255, 255, 0.02)',
            border: '1px solid var(--border)',
            borderRadius: 10,
            padding: '8px 10px'
          }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 600 }}>Adv / Dec Ratio</div>
            <div style={{ fontSize: 14, fontWeight: 900, color: marketSummaryStats.adv >= marketSummaryStats.dec ? 'var(--bull)' : '#F43F5E', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
              {marketSummaryStats.breadthRatio}x ({marketSummaryStats.adv} : {marketSummaryStats.dec})
            </div>
          </div>

          {/* Traded Companies */}
          <div style={{
            background: 'rgba(255, 255, 255, 0.02)',
            border: '1px solid var(--border)',
            borderRadius: 10,
            padding: '8px 10px'
          }}>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 600 }}>Active Scrips</div>
            <div style={{ fontSize: 16, fontWeight: 800, color: '#ffffff', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
              {marketSummaryStats.tradedScrips ? `${marketSummaryStats.tradedScrips} Traded` : `${marketSummaryStats.totalScrips} Listed`}&nbsp;
              <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)' }}>({marketSummaryStats.totalScrips} Listed)</span>
            </div>
          </div>
        </div>
      </div>

      {/* ── Active Breakout Alert In-App Toast Banner ── */}
      {activeBreakoutToast && (() => {
        const isTrap = activeBreakoutToast.type === 'DISTRIBUTION_TRAP';
        const isStealth = activeBreakoutToast.type === 'STEALTH_ACCUMULATION';
        const borderColor = isTrap ? '#f43f5e' : isStealth ? '#06b6d4' : '#10B981';
        const glowColor = isTrap ? 'rgba(244, 63, 94, 0.35)' : isStealth ? 'rgba(6, 182, 212, 0.35)' : 'rgba(16, 185, 129, 0.3)';
        const iconBg = isTrap ? 'rgba(244, 63, 94, 0.2)' : isStealth ? 'rgba(6, 182, 212, 0.2)' : 'rgba(16, 185, 129, 0.2)';
        const btnGrad = isTrap ? 'linear-gradient(135deg, #e11d48, #be123c)' : isStealth ? 'linear-gradient(135deg, #0891b2, #0e7490)' : 'linear-gradient(135deg, #10B981, #059669)';
        const accentText = isTrap ? '#fb7185' : isStealth ? '#38bdf8' : '#34d399';

        return (
          <div style={{
            position: 'sticky',
            top: 10,
            zIndex: 9999,
            background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.98), rgba(21, 25, 34, 0.98))',
            border: `1.5px solid ${borderColor}`,
            borderRadius: 14,
            padding: '12px 16px',
            marginBottom: 14,
            boxShadow: `0 10px 30px rgba(0,0,0,0.6), 0 0 20px ${glowColor}`,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{
                width: 34, height: 34, borderRadius: 10,
                background: iconBg,
                border: `1px solid ${borderColor}55`,
                display: 'flex', alignItems: 'center', justifyContent: 'center'
              }}>
                {isTrap ? (
                  <AlertTriangle size={18} color={accentText} />
                ) : isStealth ? (
                  <Shield size={18} color={accentText} />
                ) : (
                  <Zap size={18} color={accentText} />
                )}
              </div>
              <div>
                <div style={{ fontSize: 13, fontWeight: 900, color: '#ffffff', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>
                    {isTrap ? '🚨 DISTRIBUTION TRAP DETECTED:' : isStealth ? '🟢 SMART MONEY STEALTH BASE:' : '🚀 BREAKOUT TRIGGERED:'}
                  </span>
                  <span style={{ color: accentText, fontFamily: 'var(--font-mono)' }}>{activeBreakoutToast.symbol}</span>
                </div>
                <div style={{ fontSize: 12, color: '#cbd5e1', marginTop: 1 }}>
                  {isTrap ? (
                    <>Heavy volume churn / operator offloading (<strong style={{ color: '#fb7185' }}>{activeBreakoutToast.pChange > 0 ? '+' : ''}{activeBreakoutToast.pChange}%</strong>, <strong style={{ color: '#ffffff' }}>{Number(activeBreakoutToast.rvol).toFixed(2)}x RVOL</strong>). Protect capital!</>
                  ) : isStealth ? (
                    <>Quiet institutional base absorption (<strong style={{ color: '#38bdf8' }}>Score: {activeBreakoutToast.stealthScore}/100</strong>, <strong style={{ color: '#ffffff' }}>{Number(activeBreakoutToast.rvol).toFixed(2)}x RVOL</strong>). Base building active.</>
                  ) : (
                    <>Price crossed <strong style={{ color: '#ffffff' }}>Rs. {activeBreakoutToast.breakoutPrice}</strong> with <strong style={{ color: '#34d399' }}>{Number(activeBreakoutToast.rvol).toFixed(2)}x RVOL</strong> surge! Dual-gate satisfied.</>
                  )}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                onClick={() => {
                  const targetStock = stocks.find(s => s.symbol === activeBreakoutToast.symbol) || { symbol: activeBreakoutToast.symbol, ltp: activeBreakoutToast.ltp };
                  handleStockClick(targetStock);
                  setActiveBreakoutToast(null);
                }}
                style={{
                  background: btnGrad,
                  border: 'none',
                  borderRadius: 8,
                  padding: '6px 14px',
                  fontSize: 12,
                  fontWeight: 800,
                  color: '#ffffff',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  boxShadow: `0 2px 8px ${glowColor}`
                }}
              >
                <span>
                  {isTrap ? `Inspect ${activeBreakoutToast.symbol} Risk →` : isStealth ? `Analyze ${activeBreakoutToast.symbol} Base →` : `View ${activeBreakoutToast.symbol} Plan →`}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setActiveBreakoutToast(null)}
                style={{
                  background: 'rgba(255, 255, 255, 0.08)',
                  border: 'none',
                  borderRadius: 8,
                  padding: '6px 10px',
                  fontSize: 12,
                  color: '#94a3b8',
                  cursor: 'pointer'
                }}
              >
                Dismiss ✕
              </button>
            </div>
          </div>
        );
      })()}

      {/* ── 4. 🎯 EOD DUAL-TIER UNBIASED SNIPER DESK (87.5% / 75.0% WR) & 4-STEP PLAYBOOK ── */}
      <DualTierSniperCard
        onSelectStock={handleStockClick}
        onOpenScreener={handleOpenSwingScreener}
      />

      {sniperFocusMode && (
        <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
          <span>
            <strong className="text-emerald-300">⚡ 7–10D Focus Mode Active:</strong> Showing Dual-Tier Sniper (87.5% WR) first and hiding overlapping heuristic pickers.
          </span>
          <button
            type="button"
            onClick={() => setShowLegacyPickers(v => !v)}
            className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-bold text-slate-200 hover:bg-slate-700 cursor-pointer shrink-0"
          >
            {showLegacyPickers
              ? 'Hide 2 Legacy Heuristic Pickers'
              : 'Show 2 Legacy Heuristic Pickers (5-Step Alpha & Prime Breakout)'}
          </button>
        </div>
      )}

      {(!sniperFocusMode || showLegacyPickers) && (
      <>
      {/* ── 4A. ⚡ UNIFIED 5-STEP ALPHA COMMAND DESK SUMMARY WIDGET ── */}
      {alphaDeskSummary && (
        <div style={{
          borderRadius: 18,
          background: alphaDeskSummary.hasVerifiedPicks
            ? 'linear-gradient(135deg, rgba(16, 185, 129, 0.1) 0%, rgba(15, 23, 42, 0.98) 55%, rgba(6, 78, 59, 0.28) 100%)'
            : 'linear-gradient(135deg, rgba(245, 158, 11, 0.08) 0%, rgba(15, 23, 42, 0.98) 55%, rgba(120, 53, 15, 0.22) 100%)',
          border: alphaDeskSummary.hasVerifiedPicks
            ? '1.5px solid rgba(16, 185, 129, 0.5)'
            : '1.5px solid rgba(245, 158, 11, 0.45)',
          padding: '16px 18px',
          marginBottom: 14,
          boxShadow: alphaDeskSummary.hasVerifiedPicks
            ? '0 12px 30px rgba(0, 0, 0, 0.5), 0 0 25px rgba(16, 185, 129, 0.12)'
            : '0 12px 30px rgba(0, 0, 0, 0.5), 0 0 25px rgba(245, 158, 11, 0.1)',
          position: 'relative',
          overflow: 'hidden'
        }}>
          {/* Subtle glow orb */}
          <div style={{
            position: 'absolute',
            top: -24,
            right: -24,
            width: 130,
            height: 130,
            borderRadius: '50%',
            background: alphaDeskSummary.hasVerifiedPicks ? 'rgba(16, 185, 129, 0.14)' : 'rgba(245, 158, 11, 0.12)',
            filter: 'blur(28px)',
            pointerEvents: 'none'
          }} />

          {/* Top Bar: Title, Stance, and 1-Click Launch Button */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', position: 'relative', zIndex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{
                width: 38,
                height: 38,
                borderRadius: 12,
                background: alphaDeskSummary.hasVerifiedPicks ? 'rgba(16, 185, 129, 0.18)' : 'rgba(245, 158, 11, 0.18)',
                border: alphaDeskSummary.hasVerifiedPicks ? '1px solid rgba(16, 185, 129, 0.4)' : '1px solid rgba(245, 158, 11, 0.4)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0
              }}>
                {alphaDeskSummary.hasVerifiedPicks ? (
                  <Crown size={20} color="#34d399" />
                ) : (
                  <Shield size={20} color="#fbbf24" />
                )}
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{
                    fontSize: 10,
                    fontWeight: 900,
                    letterSpacing: '0.06em',
                    textTransform: 'uppercase',
                    color: alphaDeskSummary.hasVerifiedPicks ? '#34d399' : '#fbbf24'
                  }}>
                    5-Step Institutional Alpha Desk
                  </span>
                  <span style={{
                    fontSize: 10,
                    padding: '1px 6px',
                    borderRadius: 4,
                    background: alphaDeskSummary.hasVerifiedPicks ? 'rgba(16, 185, 129, 0.2)' : 'rgba(245, 158, 11, 0.2)',
                    color: alphaDeskSummary.hasVerifiedPicks ? '#6ee7b7' : '#fcd34d',
                    fontWeight: 700
                  }}>
                    {alphaDeskSummary.hasVerifiedPicks ? `${alphaDeskSummary.qualifiedList.length} Qualified` : 'Cash Defense'}
                  </span>
                </div>
                <div style={{ fontSize: 15, fontWeight: 900, color: '#ffffff', marginTop: 1 }}>
                  {alphaDeskSummary.hasVerifiedPicks
                    ? `👑 ${alphaDeskSummary.qualifiedList.length} Stock${alphaDeskSummary.qualifiedList.length > 1 ? 's' : ''} Cleared All 5 Quantitative Gates`
                    : '🛡️ Capital Preservation Mode Active (100% Cash Defense)'}
                </div>
              </div>
            </div>

            {/* 1-Click Jump Button */}
            <button
              type="button"
              onClick={() => {
                try {
                  localStorage.setItem('master_guide_tab', 'alpha_desk');
                  if (alphaDeskSummary?.primePick?.symbol) {
                    localStorage.setItem('selected_entry_exit_symbol', alphaDeskSummary.primePick.symbol);
                  }
                  window.dispatchEvent(new CustomEvent('switch_predictor_tab', {
                    detail: {
                      tab: 'master_100_profit',
                      symbol: alphaDeskSummary?.primePick?.symbol
                    }
                  }));
                } catch (_) {}
                if (typeof setActiveTab === 'function') {
                  setActiveTab('master_100_profit');
                }
              }}
              style={{
                background: alphaDeskSummary.hasVerifiedPicks
                  ? 'linear-gradient(135deg, #10b981 0%, #059669 100%)'
                  : 'linear-gradient(135deg, rgba(245, 158, 11, 0.25) 0%, rgba(217, 119, 6, 0.35) 100%)',
                border: alphaDeskSummary.hasVerifiedPicks
                  ? '1px solid rgba(52, 211, 153, 0.6)'
                  : '1px solid rgba(245, 158, 11, 0.5)',
                borderRadius: 10,
                padding: '8px 14px',
                color: '#ffffff',
                fontSize: 12,
                fontWeight: 800,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                boxShadow: alphaDeskSummary.hasVerifiedPicks ? '0 4px 14px rgba(16, 185, 129, 0.35)' : 'none',
                transition: 'all 0.15s ease',
                flexShrink: 0
              }}
              title="Open the Full Unified 5-Step Alpha Command Center"
            >
              <Zap size={13} style={{ flexShrink: 0 }} />
              <span>Open Alpha Desk →</span>
            </button>
          </div>

          {/* Body Content */}
          <div style={{ marginTop: 12, position: 'relative', zIndex: 1 }}>
            {alphaDeskSummary.hasVerifiedPicks && alphaDeskSummary.primePick ? (
              <div>
                {/* Prime Pick Highlight Strip */}
                <div style={{
                  background: 'rgba(0, 0, 0, 0.35)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  borderRadius: 12,
                  padding: '12px 14px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 12
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <span
                      onClick={() => {
                        try {
                          localStorage.setItem('master_guide_tab', 'alpha_desk');
                          localStorage.setItem('selected_entry_exit_symbol', alphaDeskSummary.primePick.symbol);
                          window.dispatchEvent(new CustomEvent('switch_predictor_tab', {
                            detail: {
                              tab: 'master_100_profit',
                              symbol: alphaDeskSummary.primePick.symbol
                            }
                          }));
                        } catch (_) {}
                        setActiveTab('master_100_profit');
                      }}
                      style={{
                        fontSize: 18,
                        fontWeight: 900,
                        color: '#ffffff',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6
                      }}
                    >
                      {alphaDeskSummary.primePick.symbol}
                      <ArrowUpRight size={16} color="#34d399" />
                    </span>

                    <span style={{ fontSize: 14, fontWeight: 800, color: '#e2e8f0', fontFamily: 'var(--font-mono)' }}>
                      Rs. {fmt(alphaDeskSummary.primePick.ltp)}
                    </span>

                    <span style={{
                      fontSize: 11,
                      fontWeight: 800,
                      padding: '2px 7px',
                      borderRadius: 6,
                      background: Number(alphaDeskSummary.primePick.pChange || 0) >= 0 ? 'rgba(16, 185, 129, 0.18)' : 'rgba(244, 63, 94, 0.18)',
                      color: Number(alphaDeskSummary.primePick.pChange || 0) >= 0 ? '#34d399' : '#fb7185'
                    }}>
                      {Number(alphaDeskSummary.primePick.pChange || 0) >= 0 ? '+' : ''}{alphaDeskSummary.primePick.pChange}%
                    </span>

                    <span style={{
                      fontSize: 11,
                      fontWeight: 700,
                      padding: '2px 7px',
                      borderRadius: 6,
                      background: 'rgba(56, 189, 248, 0.15)',
                      color: '#38bdf8',
                      border: '1px solid rgba(56, 189, 248, 0.3)'
                    }}>
                      #{alphaDeskSummary.primePick.sectorRank} {alphaDeskSummary.primePick.sector}
                    </span>

                    <span style={{
                      fontSize: 11,
                      fontWeight: 800,
                      padding: '2px 7px',
                      borderRadius: 6,
                      background: 'rgba(16, 185, 129, 0.18)',
                      color: '#34d399',
                      border: '1px solid rgba(16, 185, 129, 0.35)'
                    }}>
                      Score {alphaDeskSummary.primePick.setupScore}/100
                    </span>

                    <span style={{
                      fontSize: 11,
                      fontWeight: 800,
                      padding: '2px 7px',
                      borderRadius: 6,
                      background: 'rgba(168, 85, 247, 0.18)',
                      color: '#c084fc',
                      border: '1px solid rgba(168, 85, 247, 0.3)'
                    }}>
                      ⚖️ {alphaDeskSummary.primePick.executionPlan?.netRRR1}:1 Net R:R
                    </span>
                  </div>

                  {/* Buy / Target / Stop / Sizing Details */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', fontSize: 12 }}>
                    <div>
                      <span style={{ color: '#94a3b8' }}>Buy: </span>
                      <strong style={{ color: '#ffffff' }}>Rs. {fmt(alphaDeskSummary.primePick.executionPlan?.buyZoneLow)} - {fmt(alphaDeskSummary.primePick.executionPlan?.buyZoneHigh)}</strong>
                    </div>
                    <div>
                      <span style={{ color: '#94a3b8' }}>Target: </span>
                      <strong style={{ color: '#34d399' }}>Rs. {fmt(alphaDeskSummary.primePick.executionPlan?.target1)} (+{alphaDeskSummary.primePick.executionPlan?.target1NetPct}%)</strong>
                    </div>
                    <div>
                      <span style={{ color: '#94a3b8' }}>Stop: </span>
                      <strong style={{ color: '#fb7185' }}>Rs. {fmt(alphaDeskSummary.primePick.executionPlan?.stopLoss)} (-{alphaDeskSummary.primePick.executionPlan?.stopLossPct}%)</strong>
                    </div>
                    <div>
                      <span style={{ color: '#94a3b8' }}>Size: </span>
                      <strong style={{ color: '#38bdf8' }}>{fmt(alphaDeskSummary.primePick.executionPlan?.recommendedKitta)} Kitta</strong>
                    </div>
                  </div>
                </div>

                {/* 5-Stage Verification Mini Badges */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 6, marginTop: 8 }}>
                  <div style={{ background: 'rgba(255, 255, 255, 0.03)', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 8, padding: '5px 8px', display: 'flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
                    <CheckCircle2 size={12} color="#10b981" style={{ flexShrink: 0 }} />
                    <span style={{ color: '#cbd5e1' }}>1. Sector #{alphaDeskSummary.primePick.sectorRank} Lead</span>
                  </div>
                  <div style={{ background: 'rgba(255, 255, 255, 0.03)', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 8, padding: '5px 8px', display: 'flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
                    <CheckCircle2 size={12} color="#10b981" style={{ flexShrink: 0 }} />
                    <span style={{ color: '#cbd5e1' }}>2. 8-Gate Quality Pass</span>
                  </div>
                  <div style={{ background: 'rgba(255, 255, 255, 0.03)', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 8, padding: '5px 8px', display: 'flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
                    <CheckCircle2 size={12} color="#10b981" style={{ flexShrink: 0 }} />
                    <span style={{ color: '#cbd5e1' }}>3. VDU & Flow ({alphaDeskSummary.primePick.executionPlan?.bcr3Buy}% Buy)</span>
                  </div>
                  <div style={{ background: 'rgba(255, 255, 255, 0.03)', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 8, padding: '5px 8px', display: 'flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
                    <CheckCircle2 size={12} color="#10b981" style={{ flexShrink: 0 }} />
                    <span style={{ color: '#cbd5e1' }}>4. Kelly Sized ({alphaDeskSummary.primePick.executionPlan?.netRRR1}:1)</span>
                  </div>
                  <div style={{ background: 'rgba(255, 255, 255, 0.03)', border: '1px solid rgba(255, 255, 255, 0.08)', borderRadius: 8, padding: '5px 8px', display: 'flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
                    <CheckCircle2 size={12} color="#10b981" style={{ flexShrink: 0 }} />
                    <span style={{ color: '#cbd5e1' }}>5. Circuit & Tax Cleared</span>
                  </div>
                </div>

                {/* Other Qualified Picks if any */}
                {alphaDeskSummary.qualifiedList.length > 1 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 8, fontSize: 11, color: '#94a3b8' }}>
                    <span style={{ fontWeight: 700 }}>Also Qualified:</span>
                    {alphaDeskSummary.qualifiedList.slice(1).map(q => (
                      <span
                        key={q.symbol}
                        onClick={() => {
                          try {
                            localStorage.setItem('master_guide_tab', 'alpha_desk');
                            localStorage.setItem('selected_entry_exit_symbol', q.symbol);
                            window.dispatchEvent(new CustomEvent('switch_predictor_tab', {
                              detail: { tab: 'master_100_profit', symbol: q.symbol }
                            }));
                          } catch (_) {}
                          setActiveTab('master_100_profit');
                        }}
                        style={{
                          cursor: 'pointer',
                          padding: '2px 8px',
                          borderRadius: 6,
                          background: 'rgba(16, 185, 129, 0.14)',
                          border: '1px solid rgba(16, 185, 129, 0.3)',
                          color: '#34d399',
                          fontWeight: 800
                        }}
                      >
                        {q.symbol} • Score {q.setupScore} (R:R {q.executionPlan?.netRRR1}:1)
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div>
                {/* Capital Preservation Mode View */}
                <div style={{ fontSize: 12, color: '#cbd5e1', lineHeight: 1.5 }}>
                  Zero out of 340+ NEPSE stocks satisfied all 5 institutional criteria (Sector Leadership, 8-Gate Quality, Wyckoff VDU, Smart Money Broker Absorption, and Net R:R ≥ 2.5:1). The pipeline is enforcing <strong style={{ color: '#fbbf24' }}>100% Cash Defense</strong> to protect capital from distribution traps.
                </div>

                {/* Radar Runner-ups */}
                {alphaDeskSummary.watchlistRadar && alphaDeskSummary.watchlistRadar.length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                    <span style={{ fontSize: 11, color: '#f59e0b', fontWeight: 700 }}>Radar Contenders (3-4/5 Gates):</span>
                    {alphaDeskSummary.watchlistRadar.slice(0, 4).map(r => (
                      <span
                        key={r.symbol}
                        onClick={() => {
                          try {
                            localStorage.setItem('master_guide_tab', 'alpha_desk');
                            localStorage.setItem('selected_entry_exit_symbol', r.symbol);
                            window.dispatchEvent(new CustomEvent('switch_predictor_tab', {
                              detail: { tab: 'master_100_profit', symbol: r.symbol }
                            }));
                          } catch (_) {}
                          setActiveTab('master_100_profit');
                        }}
                        style={{
                          cursor: 'pointer',
                          padding: '2px 8px',
                          borderRadius: 6,
                          background: 'rgba(255, 255, 255, 0.05)',
                          border: '1px solid rgba(255, 255, 255, 0.12)',
                          color: '#e2e8f0',
                          fontSize: 11,
                          fontWeight: 700,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4
                        }}
                      >
                        <span style={{ color: '#ffffff' }}>{r.symbol}</span>
                        <span style={{ color: '#fbbf24', fontSize: 10 }}>({r.stagesPassedCount}/5 gates • {r.setupScore} score)</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Bottom Footer: Top 3 Leading Sectors & Risk Buffer Policy */}
            <div style={{
              marginTop: 10,
              paddingTop: 8,
              borderTop: '1px solid rgba(255, 255, 255, 0.08)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
              fontSize: 11,
              color: '#94a3b8'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 700, color: '#cbd5e1' }}>Top Sectors (10D RS):</span>
                {alphaDeskSummary.marketContext?.topSectors?.slice(0, 3).map((sec, idx) => (
                  <span
                    key={sec.sector}
                    style={{
                      padding: '1px 6px',
                      borderRadius: 4,
                      background: 'rgba(255, 255, 255, 0.04)',
                      border: '1px solid rgba(255, 255, 255, 0.08)',
                      color: idx === 0 ? '#34d399' : idx === 1 ? '#38bdf8' : '#e2e8f0',
                      fontWeight: 700
                    }}
                  >
                    {idx === 0 ? '🥇' : idx === 1 ? '🥈' : '🥉'} {sec.sector} ({sec.avgPChange >= 0 ? '+' : ''}{sec.avgPChange}%)
                  </span>
                ))}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ color: '#64748b' }}>•</span>
                <span>Turnover: <strong style={{ color: '#ffffff' }}>Rs. {alphaDeskSummary.marketContext?.marketTurnoverArba} Arba</strong></span>
                <span style={{ color: '#64748b' }}>•</span>
                <span>Breadth: <strong style={{ color: alphaDeskSummary.marketContext?.breadthPassed ? '#34d399' : '#fb7185' }}>{alphaDeskSummary.marketContext?.breadthPct}%</strong></span>
                <span style={{ color: '#64748b' }}>•</span>
                <span style={{ color: '#f59e0b' }}>10% Cash Reserve Locked</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── 4B. 🏆 TODAY'S PRIME BREAKOUT & BUY-ZONE PICK / CASH DEFENSE BANNER ── */}
      {(!stocks || stocks.length === 0) ? (
        <div style={{
          borderRadius: 18,
          background: 'rgba(15, 23, 42, 0.7)',
          border: '1px solid rgba(255, 255, 255, 0.08)',
          padding: '20px',
          marginBottom: 12,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 12
        }}>
          <div style={{ width: 18, height: 18, borderRadius: '50%', border: '2px solid #3b82f6', borderTopColor: 'transparent', animation: 'spin 1s linear infinite' }} />
          <span style={{ fontSize: 13, color: '#94a3b8', fontWeight: 600 }}>Analyzing 350+ NEPSE stocks via Entry/Exit Analyzer...</span>
        </div>
      ) : (!primeDailyPick || !isActionableBuySignal(primeDailyPick)) ? (
        (isEvaluatingCandidates && getDetailedMarketStatus().isOpen) ? (
          <div style={{
            borderRadius: 18,
            background: 'rgba(15, 23, 42, 0.7)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            padding: '20px',
            marginBottom: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12
          }}>
            <div style={{ width: 18, height: 18, borderRadius: '50%', border: '2px solid #10b981', borderTopColor: 'transparent', animation: 'spin 1s linear infinite' }} />
            <span style={{ fontSize: 13, color: '#94a3b8', fontWeight: 600 }}>Evaluating NEPSE breakout setups via Entry/Exit Analyzer...</span>
          </div>
        ) : (
          <div style={{
            borderRadius: 18,
            background: 'linear-gradient(135deg, rgba(30, 18, 22, 0.98), rgba(20, 15, 25, 0.98))',
            border: '1.5px solid rgba(244, 63, 94, 0.45)',
            padding: '16px 18px',
            marginBottom: 12,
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
                  {!getDetailedMarketStatus().isOpen
                    ? `Market Closed (नेप्से बन्द छ) • Last Session ${getDetailedMarketStatus().lastClosedSessionDate || getDetailedMarketStatus().targetSessionDate} Frozen`
                    : (cashDefenseActive ? 'Systemic Risk Filter • Cash Defense Mode Active' : 'Quantitative Risk Filter • Capital Defense Active')}
                </div>
                <div style={{ fontSize: 14, fontWeight: 800, color: '#ffffff' }}>
                  {!getDetailedMarketStatus().isOpen
                    ? `Session Completed: Capital Preservation Active (${getDetailedMarketStatus().lastClosedSessionDate || getDetailedMarketStatus().targetSessionDate})`
                    : 'Capital Preservation Protocol: No Breakout Buys Issued Today'}
                </div>
              </div>
            </div>
            <span style={{
              fontSize: 12, fontWeight: 800, padding: '4px 10px', borderRadius: 99,
              background: 'rgba(244, 63, 94, 0.15)', color: '#f43f5e', border: '1px solid rgba(244, 63, 94, 0.3)'
            }}>
              {!getDetailedMarketStatus().isOpen
                ? `Session: ${getDetailedMarketStatus().lastClosedSessionDate || getDetailedMarketStatus().targetSessionDate} (Closed)`
                : ((masterBreakoutPipeline?.breadthCheck?.breadth50 < 40)
                  ? `Market Breadth: ${masterBreakoutPipeline?.breadthCheck?.breadth50}% (< 40% Threshold)`
                  : '100% Capital Defense: 0 Passing Setups')}
            </span>
          </div>
          <div style={{ fontSize: 12, color: '#94a3b8', lineHeight: 1.5 }}>
            {!getDetailedMarketStatus().isOpen
              ? `The Nepal Stock Exchange is currently closed (weekend/holiday/off-hours). The Entry/Exit Analyzer setup is locked to the last concluded session (${getDetailedMarketStatus().lastClosedSessionDate || getDetailedMarketStatus().targetSessionDate}). No active live breakout triggers will be executed until the next official trading window opens.`
              : ((masterBreakoutPipeline?.breadthCheck?.breadth50 < 40)
                ? 'Fewer than 40% of NEPSE equities are trading above their 50-day moving average. In this market regime, breakout failure rates exceed 75% due to lack of broad institutional participation. The quantitative engine has activated Cash Defense Mode to protect your capital. Avoid new swing entries until breadth recovers.'
                : 'All evaluated screener candidates failed the 500-session Entry/Exit Analyzer risk/reward verification (must have ≥55% historical analog win-rate, ≤10% downside risk, and a positive momentum setup). The quantitative engine enforced 100% capital preservation rather than issuing high-risk, low-conviction picks.')}
          </div>
          <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 }}>
            <button
              type="button"
              onClick={handleOpenSwingScreener}
              style={{
                background: 'rgba(239, 68, 68, 0.15)',
                border: '1px solid rgba(239, 68, 68, 0.4)',
                color: '#fca5a5',
                borderRadius: 8,
                padding: '6px 12px',
                fontSize: 12,
                fontWeight: 800,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6
              }}
            >
              <Target size={13} />
              <span>🎯 Swing Selector & Edge Validator (Paper Mode) →</span>
            </button>
            <button
              type="button"
              onClick={() => {
                try {
                  localStorage.setItem('open_service_id', 'alpha-playbook');
                  window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'alpha-playbook', directJump: true, fromOtherTab: true } }));
                } catch (_) {}
                setActiveTab('services', { directServiceJump: true });
              }}
              style={{
                background: 'rgba(244, 63, 94, 0.15)',
                border: '1px solid rgba(244, 63, 94, 0.35)',
                color: '#fca5a5',
                borderRadius: 8,
                padding: '6px 12px',
                fontSize: 12,
                fontWeight: 800,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6
              }}
            >
              <span>📖 Read Cash Defense Rules in Alpha Playbook →</span>
            </button>
          </div>
        </div>
      )) : (
        <div style={{
          borderRadius: 18,
          background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.98), rgba(20, 27, 45, 0.98))',
          border: primeDailyPick.isDefensiveFallback ? '1.5px solid rgba(245, 158, 11, 0.6)' : '1.5px solid rgba(16, 185, 129, 0.45)',
          padding: '16px 18px',
          marginBottom: 12,
          boxShadow: primeDailyPick.isDefensiveFallback ? '0 12px 30px rgba(0, 0, 0, 0.5), 0 0 25px rgba(245, 158, 11, 0.12)' : '0 12px 30px rgba(0, 0, 0, 0.5), 0 0 25px rgba(16, 185, 129, 0.12)',
          display: 'flex',
          flexDirection: 'column',
          gap: 13,
          position: 'relative',
          overflow: 'hidden'
        }}>
          {/* Subtle Ambient Glow */}
          <div style={{
            position: 'absolute', top: -35, right: -35, width: 130, height: 130,
            background: primeDailyPick.isDefensiveFallback ? 'radial-gradient(circle, rgba(245, 158, 11, 0.15) 0%, transparent 70%)' : 'radial-gradient(circle, rgba(16, 185, 129, 0.25) 0%, transparent 70%)',
            pointerEvents: 'none'
          }} />

          {/* Top Banner Row */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 20 }}>{primeDailyPick.isDefensiveFallback ? '📡' : '🏆'}</span>
              <div>
                <div style={{ fontSize: 12, fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.06em', color: primeDailyPick.isDefensiveFallback ? '#f59e0b' : '#34d399' }}>
                  {primeDailyPick.isDefensiveFallback ? 'Top Relative Strength Leader (Radar)' : `Daily Prime Pick • ${primeDailyPick.verdict || primeDailyPick.setupClass || 'Flagship Breakout'}`}
                </div>
                <div style={{ fontSize: 13.5, fontWeight: 800, color: '#ffffff' }}>
                  {primeDailyPick.isDefensiveFallback
                    ? `${primeDailyPick.name || primeDailyPick.symbol} (Watchlist & Awaiting Confirmation)`
                    : (preOpenGate?.phase === 'AMO_PRE_ORDER'
                      ? `${primeDailyPick.name || primeDailyPick.symbol} — Pre-Order / AMO Window Open (5:00 PM – 10:30 AM)`
                      : (preOpenGate?.phase === 'PRE_OPEN'
                        ? `${primeDailyPick.name || primeDailyPick.symbol} — Pre-Open Order Book Live Matching (10:30–11:00 AM)`
                        : (preOpenGate?.phase === 'FIRST_15M_DECISION'
                          ? `${primeDailyPick.name || primeDailyPick.symbol} — First 15-Minute Final Go/No-Go Decision (11:00–11:15 AM)`
                          : (primeDailyPick.isPlanVerified
                              ? `${primeDailyPick.name || primeDailyPick.symbol} (500-Day Backtested Edge)`
                              : (primeDailyPick.postMarketLabel || "Tomorrow's High-Conviction Opportunity (Post-3:15 Floorsheet + Historical Base)")
                            ))))}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{
                fontSize: 12, fontWeight: 900, padding: '3px 8px', borderRadius: 99,
                background: 'linear-gradient(90deg, rgba(245, 158, 11, 0.25), rgba(217, 119, 6, 0.25))',
                color: '#f59e0b', border: '1px solid rgba(245, 158, 11, 0.4)',
                display: 'inline-flex', alignItems: 'center', gap: 4
              }}>
                <Crown size={11} />
                PRO VIP
              </span>
              <span style={{
                fontSize: 12, fontWeight: 900, padding: '3px 9px', borderRadius: 99,
                background: 'rgba(16, 185, 129, 0.2)', color: '#34d399',
                border: '1px solid rgba(16, 185, 129, 0.4)'
              }}>
                ★ {primeDailyPick.isPlanVerified ? 'Technical Setup Score' : 'Screener Score'}: {Math.min(99, Math.round(primeDailyPick.setupScore || primeDailyPick.score || primeDailyPick.compositeScore || 75))}/100
              </span>
              {preOpenGate?.targetSessionDate && (
                <span style={{
                  fontSize: 12, fontWeight: 800, padding: '3px 8px', borderRadius: 99,
                  background: 'rgba(168, 85, 247, 0.15)', color: '#c084fc',
                  border: '1px solid rgba(168, 85, 247, 0.3)'
                }}>
                  🔒 Session: {preOpenGate.targetSessionDate}
                </span>
              )}
              {(primeDailyPick.passesAll5 || primeDailyPick.qualityTier === 'PRIME_5_STAR') ? (
                <span style={{
                  fontSize: 12, fontWeight: 900, padding: '3px 8px', borderRadius: 99,
                  background: 'rgba(59, 130, 246, 0.2)', color: '#60a5fa',
                  border: '1px solid rgba(59, 130, 246, 0.4)'
                }}>
                  🛡️ 5-Star Setup (All 5 Passed)
                </span>
              ) : (
                <span style={{
                  fontSize: 12, fontWeight: 900, padding: '3px 8px', borderRadius: 99,
                  background: 'rgba(245, 158, 11, 0.2)', color: '#fbbf24',
                  border: '1px solid rgba(245, 158, 11, 0.4)'
                }}>
                  ⚡ Top Scorer (2-Rule Fallback)
                </span>
              )}
              {primeDailyPick.winRate != null && (
                <span style={{
                  fontSize: 12, fontWeight: 800, padding: '3px 8px', borderRadius: 99,
                  background: 'rgba(16, 185, 129, 0.15)', color: '#34d399',
                  border: '1px solid rgba(16, 185, 129, 0.3)'
                }}>
                  🎯 {primeDailyPick.winRate}% Win Rate (CGT Net)
                </span>
              )}
              <span style={{
                fontSize: 12, fontWeight: 800, padding: '3px 8px', borderRadius: 99,
                background: 'rgba(245, 158, 11, 0.15)', color: '#fbbf24',
                border: '1px solid rgba(245, 158, 11, 0.3)'
              }}>
                ⚡ RVOL {primeDailyPick.rvol != null ? Number(primeDailyPick.rvol).toFixed(2) : (primeDailyPick.volume?.rvol != null ? Number(primeDailyPick.volume.rvol).toFixed(2) : '1.25')}x
              </span>
              {primeDailyPick.lbas != null && (
                <span style={{
                  fontSize: 12, fontWeight: 800, padding: '3px 8px', borderRadius: 99,
                  background: 'rgba(168, 85, 247, 0.15)', color: '#c084fc',
                  border: '1px solid rgba(168, 85, 247, 0.3)'
                }}>
                  🏢 LBAS {Math.round((primeDailyPick.lbas || 0) * 100)}% Block
                </span>
              )}
              <span style={{
                fontSize: 12, fontWeight: 800, padding: '3px 8px', borderRadius: 99,
                background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8',
                border: '1px solid rgba(56, 189, 248, 0.3)'
              }}>
                🛡️ {(() => {
                  const aCount = primeDailyPick.analogCount ?? primeDailyPick.bayesianEvidence?.sampleSize ?? null;
                  const cLevel = primeDailyPick.confidenceLevel || (aCount && aCount >= 4 ? 'MEDIUM' : 'LOW');
                  if (aCount != null && aCount > 0) return `${cLevel} (${aCount} Analogs)`;
                  if (primeDailyPick.isPlanVerified) return `${cLevel} (500D Backtested)`;
                  return `Base: ${primeDailyPick.sampleDepth || 120}D`;
                })()}
              </span>
            </div>
          </div>

          {primeDailyPick.isDefensiveFallback && (
            <div style={{
              background: 'rgba(245, 158, 11, 0.12)',
              border: '1px solid rgba(245, 158, 11, 0.3)',
              borderRadius: 8,
              padding: '10px 14px',
              fontSize: 12,
              color: '#fbbf24',
              lineHeight: 1.4,
              display: 'flex',
              gap: 8,
              alignItems: 'flex-start'
            }}>
              <span style={{ fontSize: 14 }}>⚠️</span>
              <div>
                <strong style={{ display: 'block', marginBottom: 2 }}>Cash Defense Mode Active: 0 Verified Breakout Buys</strong>
                Market breadth is weak and no stocks passed the strict safety requirements (Risk ≤ 10%, Win Rate ≥ 55%). This is mathematically the strongest relative stock available, but it carries high risk. Add to your watchlist and await broader market confirmation.
              </div>
            </div>
          )}

          {/* Stock Identity & Live Price */}
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            gap: 12, flexWrap: 'wrap', borderTop: '1px solid rgba(255,255,255,0.06)',
            paddingTop: 11
          }}>
            <div
              onClick={() => handleStockClick(primeDailyPick)}
              style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column' }}
              title="Click to view detailed chart and financials"
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 22, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                  {primeDailyPick.symbol}
                </span>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#94a3b8', background: 'rgba(255,255,255,0.06)', padding: '2px 8px', borderRadius: 6 }}>
                  {(() => {
                    const masterStock = Array.isArray(stocks) ? stocks.find(s => s?.symbol === primeDailyPick?.symbol) : null;
                    return (primeDailyPick.sector && primeDailyPick.sector !== 'Unknown' && primeDailyPick.sector !== 'NEPSE')
                      ? primeDailyPick.sector
                      : (masterStock?.sector || 'Commercial Banks');
                  })()}
                </span>
                {primeDailyPick.vcp?.isVCP && (
                  <span style={{ fontSize: 12, fontWeight: 800, color: '#34d399', background: 'rgba(16, 185, 129, 0.15)', padding: '2px 7px', borderRadius: 6, border: '1px solid rgba(16, 185, 129, 0.3)' }}>
                    VCP {primeDailyPick.vcp.finalDepth}%
                  </span>
                )}
              </div>
              <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 2 }}>
                {(() => {
                  const masterStock = Array.isArray(stocks) ? stocks.find(s => s?.symbol === primeDailyPick?.symbol) : null;
                  return (primeDailyPick.companyName && primeDailyPick.companyName !== primeDailyPick.symbol && primeDailyPick.companyName !== 'Unknown')
                    ? primeDailyPick.companyName
                    : (primeDailyPick.name && primeDailyPick.name !== primeDailyPick.symbol && primeDailyPick.name !== 'Unknown')
                      ? primeDailyPick.name
                      : (masterStock?.companyName || masterStock?.name || primeDailyPick.symbol);
                })()}
              </div>
            </div>

            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 21, fontWeight: 900, color: '#ffffff', fontFamily: 'var(--font-mono)' }}>
                Rs. {fmt(primeDailyPick.ltp || primeDailyPick.price)}
              </div>
              <div style={{
                fontSize: 12, fontWeight: 800,
                color: (primeDailyPick.pChange || 0) >= 0 ? '#34d399' : '#f87171',
                fontFamily: 'var(--font-mono)'
              }}>
                {(primeDailyPick.pChange || 0) >= 0 ? '+' : ''}{(primeDailyPick.pChange || 0).toFixed(2)}%
              </div>
            </div>
          </div>

          {/* ── Pre-Open Order Book Execution Gate & Quant Levels (Pro Gated) ── */}
          <ProGate
            featureName="Daily Prime Pick VIP Execution Plan"
            description="Unlock algorithmic Buy Zones, chase caps, multi-tier profit targets, stop-losses, and pre-open order book live matching with a Pro monthly pass."
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 11, width: '100%' }}>
              {preOpenGate && (
            <div style={{
              background: preOpenGate.bg || 'rgba(15, 23, 42, 0.7)',
              border: `1px solid ${preOpenGate.color}45`,
              borderRadius: 12,
              padding: '12px 14px',
              display: 'flex',
              flexDirection: 'column',
              gap: 8
            }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {(() => {
                    const badgeStr = String(preOpenGate.badge || '⚡ Pre-Open');
                    const badgeChars = Array.from(badgeStr);
                    const emojiPrefix = badgeChars[0] || '⚡';
                    const labelRest = badgeChars.slice(1).join('').trim();
                    return (
                      <>
                        <span style={{ fontSize: 13 }}>{emojiPrefix}</span>
                        <span style={{ fontSize: 12, fontWeight: 800, color: preOpenGate.color || '#38bdf8', letterSpacing: '0.02em' }}>
                          {labelRest}
                        </span>
                      </>
                    );
                  })()}
                  <button
                    type="button"
                    onClick={handleRefreshDepth}
                    title="Refresh live order book depth"
                    style={{
                      background: 'none',
                      border: 'none',
                      cursor: 'pointer',
                      padding: '2px 4px',
                      display: 'inline-flex',
                      alignItems: 'center',
                      color: '#94a3b8'
                    }}
                  >
                    <RefreshCw size={11} className={isRefreshingDepth ? 'animate-spin' : ''} />
                  </button>
                </div>
                {preOpenGate.hasLiveOrders && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12, fontWeight: 800, color: '#38bdf8' }}>
                      Bids: {fmt(preOpenGate.totalBidQty)} ({preOpenGate.bidDominancePct}%)
                    </span>
                    <span style={{ fontSize: 12, color: '#94a3b8' }}>vs</span>
                    <span style={{ fontSize: 12, fontWeight: 800, color: '#f87171' }}>
                      Asks: {fmt(preOpenGate.totalAskQty)} ({preOpenGate.askDominancePct}%)
                    </span>
                    <span style={{
                      fontSize: 12, fontWeight: 900, padding: '2px 6px', borderRadius: 4,
                      background: preOpenGate.obir >= 0 ? 'rgba(16, 185, 129, 0.2)' : 'rgba(239, 68, 68, 0.2)',
                      color: preOpenGate.obir >= 0 ? '#34d399' : '#f87171'
                    }}>
                      OBIR: {preOpenGate.obir != null && !isNaN(preOpenGate.obir) ? `${(preOpenGate.obir * 100).toFixed(0)}%` : '0%'}
                    </span>
                  </div>
                )}
              </div>

              {/* Specialized Phase Callout */}
              {preOpenGate.phase === 'FIRST_15M_DECISION' && (
                <div style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  fontSize: 12,
                  fontWeight: 700,
                  background: preOpenGate.verdict === 'GO' ? 'rgba(16, 185, 129, 0.2)' : (preOpenGate.verdict === 'NO-GO' ? 'rgba(239, 68, 68, 0.2)' : 'rgba(245, 158, 11, 0.2)'),
                  border: `1px solid ${preOpenGate.verdict === 'GO' ? '#10b981' : (preOpenGate.verdict === 'NO-GO' ? '#ef4444' : '#f59e0b')}`,
                  color: preOpenGate.verdict === 'GO' ? '#34d399' : (preOpenGate.verdict === 'NO-GO' ? '#f87171' : '#fbbf24')
                }}>
                  {preOpenGate.verdict === 'GO' && '🟢 15-MIN VERDICT: GO (Execution Confirmed — Price within Buy Zone)'}
                  {preOpenGate.verdict === 'NO-GO' && '🔴 15-MIN VERDICT: NO-GO (Stand Down — Chase Trap or Supply Dump Detected)'}
                  {preOpenGate.verdict === 'PENDING' && '🟡 15-MIN VERDICT: EVALUATING (Checking Opening Price vs Chase Cap until 11:15 AM)'}
                </div>
              )}

              {preOpenGate.phase === 'AMO_PRE_ORDER' && (
                <div style={{
                  padding: '7px 10px',
                  borderRadius: 8,
                  fontSize: 12,
                  fontWeight: 600,
                  background: 'rgba(168, 85, 247, 0.12)',
                  border: '1px solid rgba(168, 85, 247, 0.3)',
                  color: '#d8b4fe',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6
                }}>
                  <span>🌙</span>
                  <span><strong>AMO Guideline:</strong> Broker TMS accepts limit orders until 10:30 AM. Place limit buy order strictly within Buy Zone below Chase Cap.</span>
                </div>
              )}

              <div style={{ fontSize: 12, color: '#cbd5e1', lineHeight: 1.45 }}>
                {preOpenGate.recommendation}
              </div>
            </div>
          )}

          {/* Quantitative Execution Grid */}
          {(() => {
            const ltpNum = Number(primeDailyPick.ltp || primeDailyPick.price || 0);
            const rawELow = typeof primeDailyPick.entryLow === 'object'
              ? (primeDailyPick.entryLow?.price ?? primeDailyPick.entryLow?.min ?? 0)
              : (primeDailyPick.entryLow || primeDailyPick.levels?.entryZone?.min || primeDailyPick.levels?.entryZone?.low || (ltpNum > 0 ? +(ltpNum * 0.99).toFixed(1) : 0));
            const rawEHigh = typeof primeDailyPick.entryHigh === 'object'
              ? (primeDailyPick.entryHigh?.price ?? primeDailyPick.entryHigh?.max ?? 0)
              : (primeDailyPick.entryHigh || primeDailyPick.levels?.entryZone?.max || primeDailyPick.levels?.entryZone?.high || (ltpNum > 0 ? +(ltpNum * 1.015).toFixed(1) : 0));
            
            const eLow = (rawELow && !isNaN(rawELow) && Number(rawELow) > 0) ? rawELow : (ltpNum > 0 ? +(ltpNum * 0.99).toFixed(1) : 0);
            const eHigh = (rawEHigh && !isNaN(rawEHigh) && Number(rawEHigh) > 0) ? rawEHigh : (ltpNum > 0 ? +(ltpNum * 1.015).toFixed(1) : 0);
            
            const rawCCap = typeof primeDailyPick.chaseCap === 'object'
              ? (primeDailyPick.chaseCap?.price ?? primeDailyPick.chaseCap)
              : (primeDailyPick.chaseCap || primeDailyPick.levels?.chaseCap || (Number(eHigh) > 0 ? +(Number(eHigh) * 1.025).toFixed(1) : +(ltpNum * 1.025).toFixed(1)));
            const cCap = (rawCCap && !isNaN(rawCCap) && Number(rawCCap) > 0) ? rawCCap : (Number(eHigh) > 0 ? +(Number(eHigh) * 1.025).toFixed(1) : (ltpNum > 0 ? +(ltpNum * 1.025).toFixed(1) : 0));

            const isBreakout = Number(eLow || 0) > ltpNum * 1.005;

            const t1Price = (typeof primeDailyPick.target1 === 'object' ? primeDailyPick.target1?.price : null)
              || Number(primeDailyPick.target1 || primeDailyPick.levels?.target1?.price || (ltpNum > 0 ? +(ltpNum * 1.10).toFixed(1) : 0));
            const t2Price = (typeof primeDailyPick.target2 === 'object' ? primeDailyPick.target2?.price : null)
              || Number(primeDailyPick.target2 || primeDailyPick.levels?.target2?.price || (ltpNum > 0 ? +(ltpNum * 1.20).toFixed(1) : 0));
            const slPrice = (typeof primeDailyPick.stopLoss === 'object' ? primeDailyPick.stopLoss?.price : null)
              || Number(primeDailyPick.stopLoss || primeDailyPick.levels?.stopLoss?.price || (ltpNum > 0 ? +(ltpNum * 0.94).toFixed(1) : 0));

            const t1Pct = typeof primeDailyPick.target1 === 'object' && primeDailyPick.target1?.pct != null
              ? primeDailyPick.target1.pct
              : (ltpNum > 0 && t1Price > 0 ? (((t1Price - ltpNum) / ltpNum) * 100).toFixed(1) : '10.0');
            const t2Pct = typeof primeDailyPick.target2 === 'object' && primeDailyPick.target2?.pct != null
              ? primeDailyPick.target2.pct
              : (ltpNum > 0 && t2Price > 0 ? (((t2Price - ltpNum) / ltpNum) * 100).toFixed(1) : '20.0');
            const slPct = typeof primeDailyPick.stopLoss === 'object' && primeDailyPick.stopLoss?.pct != null
              ? primeDailyPick.stopLoss.pct
              : (ltpNum > 0 && slPrice > 0 ? (((ltpNum - slPrice) / ltpNum) * 100).toFixed(1) : '6.0');

            const t1NetPct = primeDailyPick.levels?.target1?.netReturnPct != null
              ? primeDailyPick.levels.target1.netReturnPct
              : (t1Pct && Number(t1Pct) > 0.73 ? +((Number(t1Pct) - 0.73) * 0.95).toFixed(1) : t1Pct);
            const t2NetPct = primeDailyPick.levels?.target2?.netReturnPct != null
              ? primeDailyPick.levels.target2.netReturnPct
              : (t2Pct && Number(t2Pct) > 0.73 ? +((Number(t2Pct) - 0.73) * 0.95).toFixed(1) : t2Pct);

            return (
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                gap: 8,
                background: 'rgba(0, 0, 0, 0.35)',
                padding: 11,
                borderRadius: 12,
                border: '1px solid rgba(255, 255, 255, 0.05)'
              }}>
                <div>
                  <div style={{ fontSize: 12, color: isBreakout ? '#f59e0b' : '#94a3b8', fontWeight: 700, textTransform: 'uppercase' }}>
                    {isBreakout ? '⚡ Breakout Buy Zone (Above Pivot)' : 'Recommended Buy Zone'}
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: isBreakout ? '#fbbf24' : '#34d399', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                    Rs. {eLow} – {eHigh}
                  </div>
                  {isBreakout && (
                    <div style={{ fontSize: 12, color: '#f59e0b', marginTop: 2 }}>
                      LTP Rs. {fmt(ltpNum)} is below zone — trigger above Rs. {eLow}
                    </div>
                  )}
                </div>

                <div>
                  <div style={{ fontSize: 12, color: '#f59e0b', fontWeight: 700, textTransform: 'uppercase' }}>Chase Cap (+2.5% Max)</div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#fbbf24', fontFamily: 'var(--font-mono)', marginTop: 2 }} title="Do NOT buy above this price due to T+2 freeze risk">
                    Rs. {cCap} <span style={{ fontSize: 12, color: '#94a3b8' }}>(Max)</span>
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 700, textTransform: 'uppercase' }}>Target 1 (1.5R - 50% Lock)</div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#60a5fa', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                    Rs. {t1Price || '—'} {t1Pct ? `(${Number(t1Pct) > 0 ? '+' : ''}${t1Pct}%)` : ''}
                  </div>
                  {t1NetPct != null && (
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#34d399', marginTop: 1 }}>
                      Net: {Number(t1NetPct) > 0 ? '+' : ''}{t1NetPct}% <span style={{ fontSize: 12, color: '#94a3b8', fontWeight: 400 }}>(-5.0% CGT+fees)</span>
                    </div>
                  )}
                </div>

                <div>
                  <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 700, textTransform: 'uppercase' }}>Target 2 (3.0R Runner)</div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#a78bfa', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                    Rs. {t2Price || '—'} {t2Pct ? `(${Number(t2Pct) > 0 ? '+' : ''}${t2Pct}%)` : ''}
                  </div>
                  {t2NetPct != null && (
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#c084fc', marginTop: 1 }}>
                      Net: {Number(t2NetPct) > 0 ? '+' : ''}{t2NetPct}% <span style={{ fontSize: 12, color: '#94a3b8', fontWeight: 400 }}>(-5.0% CGT+fees)</span>
                    </div>
                  )}
                </div>

                <div>
                  <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 700, textTransform: 'uppercase' }}>Stop Loss (Structural)</div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#f87171', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                    Rs. {slPrice || '—'} {slPct ? `(-${slPct}%)` : ''}
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Rationale & Action Buttons */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 12, color: '#94a3b8', display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              <span style={{ color: '#34d399' }}>●</span>
              <span>Catalyst: <strong style={{ color: '#e2e8f0' }}>{primeDailyPick.catalyst || 'High institutional volume & price momentum consolidation'}</strong></span>
              <button
                type="button"
                onClick={() => {
                  try {
                    localStorage.setItem('open_service_id', 'alpha-playbook');
                    window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'alpha-playbook' } }));
                  } catch (_) {}
                  setActiveTab('services');
                }}
                style={{
                  background: 'none',
                  border: 'none',
                  padding: 0,
                  color: '#fbbf24',
                  cursor: 'pointer',
                  fontSize: 12,
                  fontWeight: 700,
                  textDecoration: 'underline'
                }}
              >
                (Zero-Loss Rule: Sell 50% at Target 1, Move Stop to Entry ➔ Playbook)
              </button>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => {
                  const sym = String(primeDailyPick?.symbol || '').toUpperCase().trim();
                  try {
                    localStorage.setItem('open_service_id', 'entry-exit-analyzer');
                    if (sym) {
                      localStorage.setItem('selected_entry_exit_symbol', sym);
                    }
                    window.dispatchEvent(new CustomEvent('open_service', {
                      detail: { serviceId: 'entry-exit-analyzer', symbol: sym }
                    }));
                    if (sym) {
                      window.dispatchEvent(new CustomEvent('set_entry_exit_symbol', {
                        detail: { symbol: sym }
                      }));
                      window.dispatchEvent(new CustomEvent('switch_predictor_tab', {
                        detail: { tab: 'entry_exit', symbol: sym }
                      }));
                    }
                  } catch (_) {}
                  setActiveTab('entry_exit');
                }}
                style={{
                  background: 'linear-gradient(135deg, #059669, #10b981)',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: 10,
                  padding: '7px 13px',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  boxShadow: '0 4px 12px rgba(16, 185, 129, 0.3)'
                }}
              >
                <span>⚡ Run Entry/Exit Analyzer</span>
              </button>

              <button
                type="button"
                onClick={() => handleStockClick(primeDailyPick)}
                style={{
                  background: 'rgba(255, 255, 255, 0.08)',
                  color: '#ffffff',
                  border: '1px solid rgba(255, 255, 255, 0.15)',
                  borderRadius: 10,
                  padding: '7px 12px',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                <span>📊 View Stock Details</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  try {
                    localStorage.setItem('open_service_id', 'alpha-playbook');
                    window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'alpha-playbook' } }));
                  } catch (_) {}
                  setActiveTab('services');
                }}
                style={{
                  background: 'rgba(99, 102, 241, 0.15)',
                  color: '#a5b4fc',
                  border: '1px solid rgba(99, 102, 241, 0.35)',
                  borderRadius: 10,
                  padding: '7px 12px',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5
                }}
                title="Read the NEPSE Alpha Playbook: 3-Tier Edge & Zero-Loss Protocol"
              >
                <span>📖 Alpha Playbook</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  try {
                    localStorage.setItem('master_guide_tab', 'alpha_desk');
                    if (primeDailyPick?.symbol) {
                      localStorage.setItem('selected_entry_exit_symbol', primeDailyPick.symbol);
                    }
                    window.dispatchEvent(new CustomEvent('switch_predictor_tab', {
                      detail: {
                        tab: 'master_100_profit',
                        symbol: primeDailyPick?.symbol
                      }
                    }));
                  } catch (_) {}
                  setActiveTab('master_100_profit');
                }}
                style={{
                  background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.22), rgba(5, 150, 105, 0.25))',
                  color: '#34d399',
                  border: '1px solid rgba(16, 185, 129, 0.45)',
                  borderRadius: 10,
                  padding: '7px 12px',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5
                }}
                title="Open the Unified 5-Step Alpha Command Desk"
              >
                <Crown size={14} style={{ flexShrink: 0 }} />
                <span>👑 5-Step Alpha Desk</span>
              </button>
            </div>
          </div>
          </div>
        </ProGate>
        </div>
      )}
      </>
      )}

      {/* ── 4B. UNIFIED WATCHLIST & BREAKOUT ALERTS CARD (Single Card - Directly Below Day Prime Pick) ── */}
      <div id="watchlist-card-section" style={{
        background: 'var(--bg-card)',
        border: '1px solid var(--border)',
        borderRadius: 16,
        padding: '14px',
        marginBottom: 12
      }}>
        {/* Card Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{
              width: 32, height: 32, borderRadius: 10,
              background: 'rgba(251, 191, 36, 0.15)',
              border: '1px solid rgba(251, 191, 36, 0.35)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              color: '#fbbf24'
            }}>
              <Star size={16} fill="#fbbf24" />
            </div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 900, color: '#ffffff', display: 'flex', alignItems: 'center', gap: 6 }}>
                Watchlist & Breakout Alerts
                <span style={{
                  fontSize: 12, fontWeight: 800, padding: '2px 7px', borderRadius: 99,
                  background: 'rgba(251, 191, 36, 0.2)', color: '#fbbf24',
                  border: '1px solid rgba(251, 191, 36, 0.4)'
                }}>
                  {topSearch.trim() ? `${watchedStocks.length} / ${watchedOrAlertSymbols.length}` : watchedOrAlertSymbols.length}
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                Live price tracking, Dual-Gate breakout telemetry & custom alerts
              </div>
            </div>
          </div>

          <span style={{ fontSize: 12, color: '#94a3b8', background: 'rgba(255,255,255,0.04)', padding: '4px 8px', borderRadius: 6 }}>
            Dual-Gate: Price ≥ Pivot & RVOL ≥ Hurdle
          </span>
        </div>

        {/* Watchlist Stock Rows */}
        {watchedStocks.length === 0 ? (
          <div style={{ padding: '32px 16px', textAlign: 'center', color: 'var(--text-muted)' }}>
            <Star style={{ width: 32, height: 32, color: '#fbbf24', margin: '0 auto 8px', opacity: 0.5 }} />
            <div style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--text-primary)' }}>
              {topSearch.trim() ? `No watched stocks match "${topSearch.trim()}"` : 'Your Watchlist & Alerts list is empty'}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4, maxWidth: 360, margin: '4px auto 10px', lineHeight: 1.5 }}>
              {topSearch.trim()
                ? 'Try clearing your search query above.'
                : 'Search any stock above or tap the ⭐ star icon or 🔔 alert icon next to any stock to track it here with live price updates and breakout signals.'}
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {enrichedWatchedStocks.map(item => (
              <WatchlistStockRow
                key={item.sym}
                stock={item.stock}
                cfg={item.cfg}
                rvol={item.rvol}
                isPriceMet={item.isPriceMet}
                isRvolMet={item.isRvolMet}
                isTriggered={item.isTriggered}
                pctToPivot={item.pctToPivot}
                onStockClick={handleStockClick}
                onToggleWatchlist={handleToggleWatchlist}
                onConfigureAlert={setAlertModalStock}
              />
            ))}
          </div>
        )}
      </div>

      {/* ── 4C. QUICK NEWS FEED TICKER ── */}
      <div style={{
        background: 'rgba(15, 23, 42, 0.65)',
        border: '1px solid var(--border)',
        borderRadius: 12,
        padding: '8px 12px',
        marginBottom: 12,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        fontSize: 12
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, overflow: 'hidden', whiteSpace: 'nowrap' }}>
          <span style={{ fontSize: 13 }}>📰</span>
          <span style={{ fontWeight: 800, color: '#38bdf8' }}>NEPSE News:</span>
          <span style={{ color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            Real-time financial headlines & announcements from ShareSansar & MeroLagani
          </span>
        </div>
        <button
          type="button"
          onClick={() => {
            try {
              localStorage.setItem('open_service_id', 'news');
              window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'news' } }));
            } catch (_) {}
            setActiveTab('services');
          }}
          style={{
            background: 'rgba(56, 117, 246, 0.15)',
            border: '1px solid rgba(56, 117, 246, 0.4)',
            color: '#60a5fa',
            borderRadius: 8,
            padding: '4px 10px',
            fontSize: 12,
            fontWeight: 800,
            cursor: 'pointer',
            flexShrink: 0
          }}
        >
          Open News Feed →
        </button>
      </div>

      {/* ── 4C. COLLAPSIBLE MARKET SENTIMENT & PSYCHOLOGY GAUGE ── */}
      <div id="market-intelligence-section" style={{
        background: 'var(--bg-card)',
        border: '1px solid var(--border)',
        borderRadius: 14,
        marginBottom: 12,
        overflow: 'hidden'
      }}>
        {/* Toggle Header */}
        <div
          onClick={() => setShowIntelligence(v => !v)}
          style={{
            padding: '10px 14px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            cursor: 'pointer',
            background: showIntelligence ? 'rgba(255,255,255,0.02)' : 'transparent',
            transition: 'background 0.15s'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12.5, fontWeight: 900, color: '#ffffff', display: 'flex', alignItems: 'center', gap: 5 }}>
              <span>🧭</span> Market Sentiment
            </span>
            <span style={{
              background: `${fearGreedData.color}20`,
              color: fearGreedData.color,
              border: `1px solid ${fearGreedData.color}50`,
              borderRadius: 6,
              padding: '2px 7px',
              fontSize: 12,
              fontWeight: 800
            }}>
              {fearGreedData.label} ({fearGreedData.score}/100)
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4, color: 'var(--primary-light)', fontSize: 12, fontWeight: 800 }}>
            <span>{showIntelligence ? 'Hide' : 'View Gauge'}</span>
            <ChevronDown style={{ width: 14, height: 14, transform: showIntelligence ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s ease' }} />
          </div>
        </div>

        {/* Collapsible Content Drawer */}
        {showIntelligence && (
          <div style={{ padding: '12px 14px 14px', borderTop: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--text-secondary)' }}>Fear & Greed Index</span>
              <span style={{ fontSize: 12, fontWeight: 800, color: fearGreedData.color }}>{fearGreedData.label}</span>
            </div>
            <div style={{ display: 'flex', height: 7, borderRadius: 4, overflow: 'hidden', gap: 2 }}>
              <div style={{ flex: 25, background: '#F43F5E' }} title="Extreme Fear" />
              <div style={{ flex: 20, background: '#f97316' }} title="Fear" />
              <div style={{ flex: 10, background: '#38bdf8' }} title="Neutral" />
              <div style={{ flex: 20, background: 'var(--bull)' }} title="Greed" />
              <div style={{ flex: 25, background: '#10B981' }} title="Extreme Greed" />
            </div>
            <div style={{ position: 'relative', height: 8, marginTop: 2 }}>
              <div style={{
                position: 'absolute',
                left: `${fearGreedData.score}%`,
                transform: 'translateX(-50%)',
                width: 0, height: 0,
                borderLeft: '4px solid transparent',
                borderRight: '4px solid transparent',
                borderBottom: `6px solid ${fearGreedData.color}`
              }} />
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 6, lineHeight: 1.4 }}>
              {fearGreedData.desc}
            </div>
          </div>
        )}
      </div>

      {/* ── 5. TABBED MARKET MOVERS (CLICK TAB TO REVEAL) ── */}
      <div id="market-movers-section" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 16, padding: '12px 12px', marginBottom: 12 }}>
        
        {/* Movers Navigation Tabs */}
        <div style={{
          display: 'flex', gap: 6, overflowX: 'auto', scrollbarWidth: 'none',
          borderBottom: moversTab ? '1px solid var(--border)' : 'none',
          paddingBottom: 8,
          marginBottom: moversTab ? 10 : 0
        }}>
          {[
            { id: 'gainers',        label: 'Top Gainers',      icon: TrendingUp,   color: 'var(--bull)' },
            { id: 'losers',         label: 'Top Losers',       icon: TrendingDown, color: '#F43F5E' },
            { id: 'turnover',       label: 'Turnover Leaders', icon: Activity,     color: 'var(--primary-light)' },
            { id: 'stealth_acc',    label: '🟢 Slow Accumulation', icon: Crosshair, color: '#10b981' },
            { id: 'distribution',   label: '🚨 Distribution Trap', icon: AlertTriangle, color: '#f43f5e' },
            { id: 'breakouts',      label: '🔥 Breakouts',     icon: Flame,        color: '#f59e0b' },
            { id: 'next_breakouts', label: '⏱️ Next Breakouts', icon: Zap,          color: '#a855f7' },
            { id: 'volume',         label: 'Volume Surge',     icon: BarChart2,    color: '#38bdf8' }
          ].map(t => {
            const isActive = moversTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => {
                  triggerHaptic(25);
                  setMoversTab(prev => prev === t.id ? null : t.id);
                }}
                style={{
                  background: isActive ? 'rgba(56, 117, 246, 0.12)' : 'rgba(255,255,255,0.02)',
                  color: isActive ? '#60a5fa' : 'var(--text-muted)',
                  border: `1px solid ${isActive ? 'rgba(56, 117, 246, 0.35)' : 'var(--border)'}`,
                  borderRadius: 20, padding: '5px 12px', fontSize: 12, fontWeight: isActive ? 700 : 500,
                  cursor: 'pointer', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 5,
                  transition: 'all 0.15s'
                }}
              >
                <t.icon style={{ width: 12, height: 12, color: isActive ? '#60a5fa' : t.color, opacity: isActive ? 1 : 0.8 }} />
                <span>{t.label}</span>
                {isActive && <span style={{ fontSize: 12, opacity: 0.7, marginLeft: 2 }}>✕</span>}
              </button>
            );
          })}
        </div>

        {/* When no tab is clicked, show clean prompt */}
        {!moversTab && (
          <div style={{ padding: '8px 4px 2px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
            Tap any category above to reveal Top Gainers, Losers, Turnover, Slow Accumulation, or Traps
          </div>
        )}

        {/* Active Movers Tab Stock Cards (only when tab is clicked) */}
        {moversTab && (
          <>
            {moversTab === 'stealth_acc' && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 12px', background: 'rgba(16, 185, 129, 0.08)', border: '1px solid rgba(16, 185, 129, 0.25)', borderRadius: 10, fontSize: 12, color: '#a7f3d0', marginBottom: 8 }}>
                <span>🟢 <strong>Slow Institutional Accumulation</strong>: Quiet broker absorption inside a tight base before markup.</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        localStorage.setItem('open_service_id', 'whale-daily-archive');
                        window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'whale-daily-archive' } }));
                      } catch (_) {}
                      setActiveTab('services');
                    }}
                    style={{ background: 'rgba(16, 185, 129, 0.2)', border: '1px solid rgba(16, 185, 129, 0.4)', borderRadius: 6, padding: '2px 8px', color: '#a7f3d0', fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap' }}
                  >
                    📅 Daily Archive
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        localStorage.setItem('open_service_id', 'stealth-accumulation-tracker');
                        window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'stealth-accumulation-tracker' } }));
                      } catch (_) {}
                      setActiveTab('services');
                    }}
                    style={{ background: 'none', border: 'none', color: '#34d399', fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap' }}
                  >
                    Full Radar →
                  </button>
                </div>
              </div>
            )}
            {moversTab === 'distribution' && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 12px', background: 'rgba(244, 63, 94, 0.08)', border: '1px solid rgba(244, 63, 94, 0.25)', borderRadius: 10, fontSize: 12, color: '#fca5a5', marginBottom: 8 }}>
                <span>🚨 <strong>Distribution Traps</strong>: Elevated operator selling or retail offloading danger. Stand down!</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        localStorage.setItem('open_service_id', 'whale-daily-archive');
                        window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'whale-daily-archive' } }));
                      } catch (_) {}
                      setActiveTab('services');
                    }}
                    style={{ background: 'rgba(244, 63, 94, 0.2)', border: '1px solid rgba(244, 63, 94, 0.4)', borderRadius: 6, padding: '2px 8px', color: '#fca5a5', fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap' }}
                  >
                    📅 Daily Archive
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        localStorage.setItem('open_service_id', 'distribution-leaders');
                        window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'distribution-leaders' } }));
                      } catch (_) {}
                      setActiveTab('services');
                    }}
                    style={{ background: 'none', border: 'none', color: '#f87171', fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap' }}
                  >
                    View Radar →
                  </button>
                </div>
              </div>
            )}
            {moversTab === 'next_breakouts' && nextBreakoutStocks.length === 0 && (
              <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                Scanning 350+ NEPSE scrips: No stocks currently meet the strict pre-breakout contraction criteria (VCP &lt; 7% or BBW compression &lt; 12%).
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: 8 }}>
              {(moversTab === 'gainers' ? gainers :
                moversTab === 'losers' ? losers :
                moversTab === 'turnover' ? turnoverLeaders :
                moversTab === 'breakouts' ? breakoutStocks :
                moversTab === 'next_breakouts' ? nextBreakoutStocks :
                moversTab === 'stealth_acc' ? slowAccumulationStocks :
                moversTab === 'distribution' ? distributionTrapStocks :
                volumeLeaders).map(s => {
                const isBull = (s.pChange || 0) >= 0;
                const spark = generateSparkline(s.ltp, s.pChange);
                return (
                  <div
                    key={s.symbol}
                    onClick={() => handleStockClick(s)}
                    style={{
                      background: 'rgba(255,255,255,0.02)', border: '1px solid var(--border)',
                      borderRadius: 12, padding: '9px 11px', display: 'flex', justifyContent: 'space-between',
                      alignItems: 'center', cursor: 'pointer', transition: 'all 0.15s'
                    }}
                    onMouseEnter={e => { e.currentTarget.style.background = 'rgba(255,255,255,0.04)'; e.currentTarget.style.borderColor = 'var(--primary)'; }}
                    onMouseLeave={e => { e.currentTarget.style.background = 'rgba(255,255,255,0.02)'; e.currentTarget.style.borderColor = 'var(--border)'; }}
                  >
                    <div>
                      <div style={{ fontSize: 15, fontWeight: 800, color: '#ffffff', display: 'flex', alignItems: 'center', gap: 6 }}>
                        {s.symbol}
                        <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 600 }}>{s.sector}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                        {moversTab === 'turnover' ? `Turnover: ${fmtCr(s.turnover || s.ltp * s.volume)}` :
                         moversTab === 'volume' ? `Vol: ${(s.volume || 0).toLocaleString()} shares` :
                         moversTab === 'breakouts' ? `Pivot Rs. ${s.pivotLevel ? fmt(s.pivotLevel) : '—'} · RVOL ${s.rvol ? Number(s.rvol).toFixed(2) : 1.2}x` :
                         moversTab === 'next_breakouts' ? `Coiled ${s.distToPivotPct != null ? s.distToPivotPct + '% to pivot' : 'Base'} · Score ${s.score || s.compositeScore || 80}` :
                         `Vol: ${(s.volume || 0).toLocaleString()} shares`}
                      </div>
                    </div>

                    <div style={{ width: 46 }}>
                      <Sparkline points={spark} bull={isBull} />
                    </div>

                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontSize: 15, fontWeight: 800, fontFamily: 'var(--font-mono)', color: '#ffffff' }}>
                        Rs. {fmt(s.ltp)}
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 800, color: isBull ? 'var(--bull)' : '#F43F5E' }}>
                        {isBull ? '+' : ''}{(s.pChange || 0).toFixed(2)}%
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* ── 8. NEPSE MARKET SCHEDULE & WEEKEND STATUS (Placed cleanly at bottom) ── */}
      <div style={{
        background: 'rgba(255, 255, 255, 0.02)',
        border: '1px solid var(--border)',
        borderRadius: 14,
        padding: '12px 14px',
        marginTop: 14,
        marginBottom: 16,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        flexWrap: 'wrap'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{
            width: 34,
            height: 34,
            borderRadius: 9,
            background: marketStatus?.isEmergencyHalt
              ? 'rgba(239, 68, 68, 0.15)'
              : marketStatus?.isOpen
              ? 'rgba(16, 185, 129, 0.12)'
              : marketStatus?.isHoliday
              ? 'rgba(192, 132, 252, 0.15)'
              : marketStatus?.isWeekend
              ? 'rgba(251, 191, 36, 0.15)'
              : 'rgba(255, 255, 255, 0.05)',
            border: `1px solid ${
              marketStatus?.isEmergencyHalt
                ? 'rgba(239, 68, 68, 0.35)'
                : marketStatus?.isOpen
                ? 'rgba(16, 185, 129, 0.3)'
                : marketStatus?.isHoliday
                ? 'rgba(192, 132, 252, 0.3)'
                : marketStatus?.isWeekend
                ? 'rgba(251, 191, 36, 0.3)'
                : 'rgba(255, 255, 255, 0.1)'
            }`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0
          }}>
            <Calendar style={{
              width: 17,
              height: 17,
              color: marketStatus?.isEmergencyHalt
                ? '#ef4444'
                : marketStatus?.isOpen
                ? 'var(--bull)'
                : marketStatus?.isHoliday
                ? '#c084fc'
                : marketStatus?.isWeekend
                ? '#fbbf24'
                : 'var(--text-muted)'
            }} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 13, fontWeight: 800, color: '#ffffff' }}>
                {marketStatus?.bsFormattedNp || marketStatus?.bsFormattedEn || 'NEPSE Market Schedule'}
              </span>
              <span style={{
                fontSize: 12,
                fontWeight: 800,
                padding: '1px 7px',
                borderRadius: 4,
                background: marketStatus?.isEmergencyHalt
                  ? 'rgba(239, 68, 68, 0.2)'
                  : marketStatus?.isOpen
                  ? 'rgba(16, 185, 129, 0.15)'
                  : marketStatus?.isHoliday
                  ? 'rgba(192, 132, 252, 0.18)'
                  : marketStatus?.isWeekend
                  ? 'rgba(251, 191, 36, 0.18)'
                  : 'rgba(255, 255, 255, 0.08)',
                color: marketStatus?.isEmergencyHalt
                  ? '#f87171'
                  : marketStatus?.isOpen
                  ? 'var(--bull)'
                  : marketStatus?.isHoliday
                  ? '#c084fc'
                  : marketStatus?.isWeekend
                  ? '#fbbf24'
                  : 'var(--text-muted)'
              }}>
                {marketStatus?.statusLabel || (marketStatus?.isEmergencyHalt ? 'Emergency Halt' : marketStatus?.isOpen ? 'Market Open' : 'Market Closed')}
              </span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
              {marketStatus?.message || 'Trading Hours: 11:00 AM – 3:00 PM NPT (Official NEPSE Trading Calendar)'}
            </div>
            {/* C4: Universal Session Freshness & Staleness Badge (Phase 4 Fix 6) */}
            <div style={{ marginTop: 4 }}>
              <SessionFreshnessBadge
                lastUpdatedMs={(() => {
                  const lu = getLastDataUpdateTime?.();
                  return lu?.iso ? new Date(lu.iso).getTime() : null;
                })()}
                sessionDate={marketStatus?.isOpen ? (marketStatus?.targetSessionDate || marketStatus?.sessionDate || marketStatus?.businessDate) : (marketStatus?.lastClosedSessionDate || marketStatus?.targetSessionDate)}
              />
            </div>

          </div>
        </div>

        <button
          type="button"
          onClick={onOpenCalendar}
          style={{
            background: 'rgba(56, 117, 246, 0.12)',
            border: '1px solid rgba(56, 117, 246, 0.3)',
            borderRadius: 8,
            padding: '6px 12px',
            color: '#60a5fa',
            fontSize: 12,
            fontWeight: 700,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            whiteSpace: 'nowrap'
          }}
        >
          <span>NEPSE Calendar</span>
          <ArrowRight style={{ width: 13, height: 13 }} />
        </button>
      </div>

      {/* ── MODALS & DRAWERS ── */}
      {selectedStock && (
        <StockDetailModal
          stock={selectedStock}
          allStocks={stocks}
          selectedDate={selectedStock?.sessionDate || selectedStock?.date || ''}
          sessionDate={selectedStock?.sessionDate || selectedStock?.date || ''}
          onClose={() => setSelectedStock(null)}
          marketStatus={marketStatus}
        />
      )}

      {showSignalTrackerModal && (
        <AlgorithmicSignalTrackRecord
          isOpen={showSignalTrackerModal}
          onClose={() => setShowSignalTrackerModal(false)}
          marketStocks={stocks || []}
          onSelectStock={s => handleStockClick(s)}
        />
      )}

      {breadthModalTab && (
        <ChangeSummaryModal
          stocks={stocks}
          initialTab={breadthModalTab}
          onClose={() => setBreadthModalTab(null)}
          onSelectStock={s => handleStockClick(s)}
        />
      )}


      {showSubIndicesModal && (
        <SubIndicesModal
          indices={indices}
          selectedIndex={activeHeroIndex.name}
          onSelectIndex={item => {
            setActiveHeroIndex(item);
          }}
          onClose={() => setShowSubIndicesModal(false)}
        />
      )}

      {showTVModal && (
        <AdvancedChartModal
          symbol={activeHeroIndex.symbol || activeHeroIndex.key || 'NEPSE'}
          stock={{ ltp: heroVal.value, change: heroVal.change, pChange: heroVal.pChange, name: activeHeroIndex.name, sector: activeHeroIndex?.isStock ? (stocks.find(s => s.symbol === activeHeroIndex.symbol)?.sector || 'NEPSE Equity') : 'NEPSE Index' }}
          initialTimeframe={heroTimeframe}
          onClose={() => setShowTVModal(false)}
        />
      )}

      {/* Landscape Fullscreen Index Chart Modal */}
      {isHeroFullscreen && (
        <div className="fullscreen-chart-modal" style={{ background: '#080c14' }}>
          {/* Landscape Header */}
          <div style={{
            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
            padding: '8px 16px', background: '#151922', borderBottom: '1px solid rgba(255,255,255,0.08)',
            flexShrink: 0
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <button
                type="button"
                onClick={handleToggleHeroFullscreen}
                className="btn-secondary btn-xs"
                style={{ padding: '4px 10px', display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 800, background: 'rgba(255,255,255,0.08)', color: '#fff' }}
              >
                <Minimize2 style={{ width: 13, height: 13 }} /> Exit Fullscreen
              </button>
              <span style={{ fontSize: 16, fontWeight: 900, color: '#fff', letterSpacing: '-0.02em' }}>
                {activeHeroIndex.name}
              </span>
              <span style={{ fontSize: 15, fontWeight: 900, color: heroTfStats.isBull ? 'var(--bull)' : '#F43F5E', fontFamily: 'var(--font-mono)' }}>
                {fmt(heroVal.value)}
              </span>
              <span style={{
                fontSize: 12, fontWeight: 800,
                color: heroTfStats.isBull ? 'var(--bull)' : '#F43F5E',
                fontFamily: 'var(--font-mono)'
              }}>
                {heroTfStats.isBull ? '+' : '-'}{fmt(Math.abs(heroTfStats.change || 0))} ({heroTfStats.isBull ? '+' : '-'}{Math.abs(heroTfStats.pChange != null ? heroTfStats.pChange : heroVal.pChange || 0).toFixed(2)}%)
              </span>
              <button 
                type="button"
                onClick={onOpenCalendar}
                title="Tap to view NEPSE Calendar & Holidays"
                style={{
                  fontSize: 12, fontWeight: 900, textTransform: 'uppercase', padding: '2px 7px', borderRadius: 6,
                  border: 'none',
                  cursor: onOpenCalendar ? 'pointer' : 'default',
                  outline: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  background: marketStatus?.isEmergencyHalt
                    ? 'rgba(239,68,68,0.18)'
                    : marketStatus?.isOpen
                    ? 'rgba(16,185,129,0.15)'
                    : marketStatus?.isHoliday
                    ? 'rgba(192,132,252,0.15)'
                    : marketStatus?.isWeekend
                    ? 'rgba(251,191,36,0.15)'
                    : 'rgba(244,63,94,0.15)',
                  color: marketStatus?.isEmergencyHalt
                    ? '#f87171'
                    : marketStatus?.isOpen
                    ? 'var(--bull)'
                    : marketStatus?.isHoliday
                    ? '#c084fc'
                    : marketStatus?.isWeekend
                    ? '#fbbf24'
                    : '#f87171'
                }}
              >
                {marketStatus?.isOpen && apiStatus === 'live' && (
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.9)]" />
                  </span>
                )}
                {marketStatus?.isEmergencyHalt
                  ? 'Emergency Halt'
                  : marketStatus?.isOpen
                  ? (apiStatus === 'live' ? 'Market Open (Live)' : 'Market Open (Cached)')
                  : marketStatus?.isPreOpen
                  ? 'Pre-Open'
                  : 'Market Closed'}
              </button>
              {marketStatus?.bsFormattedNp && (
                <button 
                  type="button"
                  onClick={onOpenCalendar}
                  title="Bikram Sambat Date — Tap to view full calendar"
                  style={{
                    fontSize: 12, fontWeight: 700, padding: '2px 7px', borderRadius: 6,
                    border: 'none', outline: 'none',
                    cursor: onOpenCalendar ? 'pointer' : 'default',
                    background: 'rgba(255,255,255,0.06)', color: 'var(--text-muted)'
                  }}
                >
                  {marketStatus.bsFormattedNp}
                </button>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {/* Timeframe Selector */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 2, background: 'rgba(255,255,255,0.04)', padding: 2, borderRadius: 6 }}>
                {['1D', '1W', '1M', '3M', '6M', '1Y', 'ALL'].map(tf => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => handleHeroTimeframeChange(tf)}
                    style={{
                      background: heroTimeframe === tf ? 'var(--bull)' : 'transparent',
                      color: heroTimeframe === tf ? '#0B0E14' : 'rgba(255,255,255,0.7)',
                      border: 'none', borderRadius: 4, padding: '3px 8px', fontSize: 12, fontWeight: 800, cursor: 'pointer'
                    }}
                  >
                    {tf}
                  </button>
                ))}
              </div>

              {/* Mode Selector */}
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  type="button"
                  onClick={() => setHeroChartMode('line')}
                  style={{
                    background: heroChartMode === 'line' ? 'var(--bull)' : 'rgba(255,255,255,0.06)',
                    color: heroChartMode === 'line' ? '#0B0E14' : '#fff',
                    border: 'none', borderRadius: 6, padding: '4px 8px', fontSize: 12, fontWeight: 700, cursor: 'pointer'
                  }}
                >
                  Line
                </button>
                <button
                  type="button"
                  onClick={() => setHeroChartMode('candle')}
                  style={{
                    background: heroChartMode === 'candle' ? 'var(--bull)' : 'rgba(255,255,255,0.06)',
                    color: heroChartMode === 'candle' ? '#0B0E14' : '#fff',
                    border: 'none', borderRadius: 6, padding: '4px 8px', fontSize: 12, fontWeight: 700, cursor: 'pointer'
                  }}
                >
                  Candles
                </button>
              </div>
            </div>
          </div>

          {/* Fullscreen Chart Area */}
          <div style={{ flex: 1, position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '4px 8px', overflow: 'hidden' }}>
            <ShareHubChart
              history={slicedHeroHistory}
              symbol={activeHeroIndex.symbol || activeHeroIndex.key || 'NEPSE'}
              isIndex={!activeHeroIndex?.isStock}
              isIntraday={heroTimeframe === '1D'}
              mode={heroChartMode}
              stock={{
                symbol: activeHeroIndex?.symbol || activeHeroIndex.name,
                ltp: heroVal.value,
                change: heroTfStats.change,
                pChange: heroTfStats.pChange,
                prevClose: heroVal.prevClose || indices?.nepse?.prevClose || indices?.nepse?.previousClose
              }}
              chartTimeframe={heroTimeframe}
              onTimeframeChange={handleHeroTimeframeChange}
              showTimeframeBar={false}
              showAdvancedChartBtn={true}
              onOpenTradingView={() => setShowTVModal(true)}
              isFullscreen={true}
              height={440}
            />
          </div>

          {/* Bottom Bar with Stats */}
          <div style={{
            display: 'flex', justifyContent: 'space-around', alignItems: 'center',
            padding: '6px 16px', background: '#151922', borderTop: '1px solid rgba(255,255,255,0.06)',
            fontSize: 12, flexShrink: 0
          }}>
            <div><span style={{ color: 'var(--text-muted)' }}>Index Value: </span><strong style={{ color: '#fff', fontFamily: 'var(--font-mono)' }}>{fmt(heroVal.value)}</strong></div>
            <div><span style={{ color: 'var(--text-muted)' }}>Point Change: </span><strong style={{ color: isHeroBull ? 'var(--bull)' : '#F43F5E', fontFamily: 'var(--font-mono)' }}>{isHeroBull ? '+' : '-'}{fmt(Math.abs(heroVal.change || 0))}</strong></div>
            <div><span style={{ color: 'var(--text-muted)' }}>Percent Change: </span><strong style={{ color: isHeroBull ? 'var(--bull)' : '#F43F5E', fontFamily: 'var(--font-mono)' }}>{isHeroBull ? '+' : '-'}{Math.abs(heroVal.pChange || 0).toFixed(2)}%</strong></div>
            <div><span style={{ color: 'var(--text-muted)' }}>Turnover: </span><strong style={{ color: '#fff', fontFamily: 'var(--font-mono)' }}>{fmtCr(activeHeroIndex?.isStock ? (heroVal.turnover || 0) : (heroVal.turnover || indices?.nepse?.turnover || 0))}</strong></div>
            <div><span style={{ color: 'var(--text-muted)' }}>Market: </span><strong style={{ color: marketStatus?.isOpen ? 'var(--bull)' : '#f87171' }}>{marketStatus?.isOpen ? 'OPEN' : 'CLOSED'}</strong></div>
          </div>
        </div>
      )}

      {/* ── Watchlist Breakout Alert Configuration Modal ── */}
      {alertModalStock && (
        <BreakoutAlertDialog
          isOpen={Boolean(alertModalStock)}
          onClose={() => setAlertModalStock(null)}
          symbol={alertModalStock?.symbol}
          stock={alertModalStock}
        />
      )}
    </div>
  );
}

export default React.memo(Dashboard);
