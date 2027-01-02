import React, { useState, useEffect, useRef } from 'react';
import {
  Activity,
  Zap,
  Crosshair,
  Gauge,
  LineChart,
  TrendingUp,
  TrendingDown,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Lock,
} from 'lucide-react';
import ProGate from './ProGate';
import TechnicalEdgeChart from './charts/TechnicalEdgeChart';
import StockTechnicalGaugeCard from './StockTechnicalGaugeCard';
import { useSubscription } from '../context/SubscriptionContext';
import { fetchProTechnicalEdge } from '../utils/servicesApi';
import { buildTechnicalEdgeReport } from '../utils/technicalEdgeEngine';

function fmt(n, digits = 2) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '—';
  return num.toLocaleString('en-IN', { maximumFractionDigits: digits });
}

function getTonePalette(tone) {
  if (tone === 'bullish') {
    return { color: '#34D399', bg: 'rgba(16, 185, 129, 0.14)', border: 'rgba(16, 185, 129, 0.35)' };
  }
  if (tone === 'bearish') {
    return { color: '#FB7185', bg: 'rgba(244, 63, 94, 0.14)', border: 'rgba(244, 63, 94, 0.35)' };
  }
  if (tone === 'warning') {
    return { color: '#FBBF24', bg: 'rgba(245, 158, 11, 0.14)', border: 'rgba(245, 158, 11, 0.35)' };
  }
  return { color: '#38BDF8', bg: 'rgba(56, 189, 248, 0.14)', border: 'rgba(56, 189, 248, 0.35)' };
}

function TechnicalEdgeContent({
  symbol,
  stock,
  history = [],
  brokerData = null,
  onOpenFullscreenChart = null,
}) {
  const { openSubscriptionModal } = useSubscription();
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [serverLocked, setServerLocked] = useState(false);
  const [fetchError, setFetchError] = useState(false);
  const [fibMode, setFibMode] = useState('3m'); // '3m' | '52w'
  const reqIdRef = useRef(0);

  const loadTechnicalEdge = async (forceRefresh = false) => {
    const cleanSym = String(symbol || '').toUpperCase().trim();
    if (!cleanSym) return;
    const seq = ++reqIdRef.current;
    setLoading(true);
    setServerLocked(false);
    setFetchError(false);

    try {
      const apiRes = await fetchProTechnicalEdge(cleanSym, { forceRefresh });
      if (seq !== reqIdRef.current) return;

      if (apiRes && apiRes.gated === true) {
        setServerLocked(true);
        setReport(null);
        setLoading(false);
        return;
      }

      if (apiRes && apiRes.success && apiRes.data) {
        setReport(apiRes.data);
        setLoading(false);
        return;
      }
    } catch (_) {}

    // Offline fallback for verified Pro clients using already-loaded history candles
    try {
      if (Array.isArray(history) && history.length >= 20) {
        const localReport = buildTechnicalEdgeReport(history, { symbol: cleanSym, stock });
        if (seq === reqIdRef.current) {
          setReport(localReport);
          setFetchError(false);
        }
      } else if (seq === reqIdRef.current) {
        setReport(null);
        setFetchError(true);
      }
    } catch (_) {
      if (seq === reqIdRef.current) {
        setReport(null);
        setFetchError(true);
      }
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    loadTechnicalEdge(false);
  }, [symbol]);

  // If the server request failed while history was still empty, compute locally once >= 20 candles arrive
  useEffect(() => {
    const cleanSym = String(symbol || '').toUpperCase().trim();
    if (!cleanSym || !fetchError || serverLocked || report?.supported) return;
    if (Array.isArray(history) && history.length >= 20) {
      try {
        const localReport = buildTechnicalEdgeReport(history, { symbol: cleanSym, stock });
        if (localReport?.supported) {
          setReport(localReport);
          setFetchError(false);
        }
      } catch (_) {}
    }
  }, [history?.length, fetchError, serverLocked, report?.supported, symbol]);

  if (serverLocked) {
    return (
      <div
        style={{
          background: '#0D1720',
          border: '1px solid rgba(16, 185, 129, 0.28)',
          borderRadius: 16,
          padding: 24,
          textAlign: 'center',
        }}
      >
        <Lock style={{ width: 24, height: 24, color: '#10B981', margin: '0 auto 10px' }} />
        <div style={{ fontSize: 15, fontWeight: 800, color: '#F8FAFC', marginBottom: 6 }}>
          Server License Verification Required
        </div>
        <div style={{ fontSize: 12.5, color: '#94A3B8', marginBottom: 16 }}>
          Your device license could not be verified as an active Drabyashree Pro pass on the server.
        </div>
        <button
          type="button"
          onClick={() => openSubscriptionModal('1m', 'Technical Edge')}
          style={{
            background: '#10B981',
            color: '#fff',
            border: 'none',
            borderRadius: 10,
            padding: '9px 18px',
            fontSize: 13,
            fontWeight: 800,
            cursor: 'pointer',
          }}
        >
          Manage Drabyashree Pro
        </button>
      </div>
    );
  }

  if (loading) {
    return (
      <div
        style={{
          background: '#121824',
          border: '1px solid rgba(255,255,255,0.08)',
          borderRadius: 16,
          padding: 28,
          textAlign: 'center',
          color: '#94A3B8',
          fontSize: 13,
        }}
      >
        Computing Technical Edge signals, trendlines &amp; 3-month key levels for {symbol}...
      </div>
    );
  }

  if (!report && fetchError) {
    return (
      <div
        style={{
          background: '#121824',
          border: '1px solid rgba(245, 158, 11, 0.30)',
          borderRadius: 16,
          padding: 22,
          textAlign: 'center',
        }}
      >
        <AlertTriangle style={{ width: 22, height: 22, color: '#F59E0B', margin: '0 auto 8px' }} />
        <div style={{ fontSize: 14, fontWeight: 800, color: '#F8FAFC', marginBottom: 6 }}>
          Unable to Load Technical Edge
        </div>
        <div style={{ fontSize: 12.5, color: '#94A3B8', marginBottom: 14 }}>
          The live Technical Edge request timed out or was interrupted for {symbol}.
        </div>
        <button
          type="button"
          onClick={() => loadTechnicalEdge(true)}
          style={{
            background: 'rgba(56, 189, 248, 0.16)',
            border: '1px solid rgba(56, 189, 248, 0.40)',
            color: '#38BDF8',
            borderRadius: 10,
            padding: '8px 16px',
            fontSize: 12.5,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          Retry Loading {symbol}
        </button>
      </div>
    );
  }

  if (!report || !report.supported) {
    return (
      <div
        style={{
          background: '#121824',
          border: '1px solid rgba(255,255,255,0.08)',
          borderRadius: 16,
          padding: 22,
          textAlign: 'center',
        }}
      >
        <AlertTriangle style={{ width: 22, height: 22, color: '#F59E0B', margin: '0 auto 8px' }} />
        <div style={{ fontSize: 14, fontWeight: 800, color: '#F8FAFC', marginBottom: 6 }}>
          Insufficient Price History for Technical Edge
        </div>
        <div style={{ fontSize: 12.5, color: '#94A3B8' }}>
          {report?.reason || `At least 20 trading sessions are needed to compute signals and key levels for ${symbol}.`}
        </div>
      </div>
    );
  }

  const summaryPalette = getTonePalette(report.summary?.tone);
  const pvPalette = getTonePalette(report.priceVolumeRead?.tone);
  const bo = report.signals?.breakout;
  const sw = report.signals?.swingStructure;
  const tl = report.signals?.trendline;
  const activeFib = fibMode === '52w' ? report.levels?.fibonacci52W : report.levels?.fibonacci3M;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* 1. Technical Edge Hero Header */}
      <div
        style={{
          background: 'linear-gradient(135deg, #101926 0%, #0C131E 100%)',
          border: `1px solid ${summaryPalette.border}`,
          borderRadius: 16,
          padding: '14px 16px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <div style={{ fontSize: 11, fontWeight: 800, color: '#34D399', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              Drabyashree Technical Edge · {report.asOfDate}
            </div>
            <div style={{ fontSize: 18, fontWeight: 900, color: '#F8FAFC', marginTop: 2 }}>
              {report.summary?.label || 'Technical Overview'}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div
              style={{
                background: summaryPalette.bg,
                border: `1px solid ${summaryPalette.border}`,
                borderRadius: 12,
                padding: '6px 12px',
                textAlign: 'center',
              }}
            >
              <div style={{ fontSize: 10, fontWeight: 800, color: '#94A3B8', textTransform: 'uppercase' }}>Edge Score</div>
              <div style={{ fontSize: 17, fontWeight: 900, color: summaryPalette.color, fontFamily: 'var(--font-mono)' }}>
                {report.summary?.edgeScore ?? 50}
                <span style={{ fontSize: 11, color: '#94A3B8' }}>/100</span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => loadTechnicalEdge(true)}
              style={{
                background: 'rgba(255,255,255,0.04)',
                border: '1px solid rgba(255,255,255,0.08)',
                borderRadius: 10,
                padding: 9,
                color: '#CBD5E1',
                cursor: 'pointer',
              }}
              title="Refresh Technical Edge"
            >
              <RefreshCw style={{ width: 14, height: 14 }} />
            </button>
          </div>
        </div>

        {/* Circuit & Quick Indicator Bar */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10, fontSize: 11.5, color: '#94A3B8' }}>
          <span>LTP: <strong style={{ color: '#F8FAFC' }}>Rs. {fmt(report.ltp)}</strong></span>
          {report.circuitLimits?.ceiling && (
            <span>· ±15% Band: <strong style={{ color: '#E2E8F0' }}>Rs. {fmt(report.circuitLimits.floor, 1)} – {fmt(report.circuitLimits.ceiling, 1)}</strong></span>
          )}
          {report.indicators?.rsi14 != null && (
            <span>· RSI(14): <strong style={{ color: '#38BDF8' }}>{report.indicators.rsi14}</strong></span>
          )}
          {report.indicators?.atr14 != null && (
            <span>· ATR(14): <strong style={{ color: '#F8FAFC' }}>Rs. {report.indicators.atr14} ({report.indicators.atrPct}%)</strong></span>
          )}
        </div>

        {/* Buy-Zone & Distance to Nearest Support / Resistance Strip */}
        {(() => {
          const px = Number(report.ltp || 0);
          if (!(px > 0)) return null;
          const rawSups = [
            ...(report.levels?.support || report.levels?.supports || []),
            report.levels?.pivots?.s1,
            report.levels?.pivots?.s2,
          ];
          const rawRess = [
            ...(report.levels?.resistance || report.levels?.resistances || []),
            report.levels?.pivots?.r1,
            report.levels?.pivots?.r2,
          ];
          const supports = rawSups.map((s) => Number(s?.price ?? s?.level ?? s)).filter((v) => Number.isFinite(v) && v > 0 && v <= px).sort((a, b) => b - a);
          const resistances = rawRess.map((r) => Number(r?.price ?? r?.level ?? r)).filter((v) => Number.isFinite(v) && v > px).sort((a, b) => a - b);
          const nearSup = supports[0] ?? null;
          const nearRes = resistances[0] ?? null;
          if (!nearSup && !nearRes) return null;
          const supDistPct = nearSup ? +(((px - nearSup) / px) * 100).toFixed(1) : null;
          const resDistPct = nearRes ? +(((nearRes - px) / px) * 100).toFixed(1) : null;
          let zoneLabel = 'Mid-Range Setup';
          let zoneColor = '#38BDF8';
          if (supDistPct != null && supDistPct <= 3.0 && (resDistPct == null || resDistPct >= 4.0)) {
            zoneLabel = 'Near Support — High R:R Zone';
            zoneColor = '#34D399';
          } else if (resDistPct != null && resDistPct <= 2.2) {
            zoneLabel = 'Near Overhead Resistance — Wait for Breakout/Pullback';
            zoneColor = '#FBBF24';
          }
          return (
            <div style={{
              marginTop: 10,
              padding: '8px 10px',
              borderRadius: 10,
              background: 'rgba(15, 23, 42, 0.72)',
              border: '1px solid rgba(255,255,255,0.07)',
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
              fontSize: 11.5,
            }}>
              <span style={{ fontWeight: 800, color: zoneColor }}>{zoneLabel}</span>
              <div style={{ display: 'flex', gap: 10, fontFamily: 'var(--font-mono)', flexWrap: 'wrap' }}>
                {nearSup != null && (
                  <span style={{ color: '#34D399' }}>Support: Rs. {fmt(nearSup, 1)} (-{supDistPct}%)</span>
                )}
                {nearRes != null && (
                  <span style={{ color: '#FB7185' }}>Resist: Rs. {fmt(nearRes, 1)} (+{resDistPct}%)</span>
                )}
              </div>
            </div>
          );
        })()}
      </div>

      {/* 2. Inline 3-Month Price Chart with Key Levels Drawn On */}
      <TechnicalEdgeChart
        symbol={symbol}
        candles={report.chart3M?.candles || []}
        levels={report.levels}
        trendlines={report.trendlines}
        signalMarkers={report.chart3M?.signalMarkers || []}
      />

      {/* 3. Live Breakout, Swing & Trendline Signals */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 10 }}>
        {/* Breakout Signal Card */}
        <div style={{ background: '#121824', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 14, padding: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 800, color: '#94A3B8', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Zap style={{ width: 13, height: 13, color: '#10B981' }} /> Breakout Signal
            </span>
            <span
              style={{
                fontSize: 11,
                fontWeight: 800,
                padding: '2px 8px',
                borderRadius: 999,
                background: bo?.bullTrapRisk ? 'rgba(245, 158, 11, 0.16)' : bo?.detected ? (bo.direction === 'bearish' ? 'rgba(244, 63, 94, 0.16)' : 'rgba(16, 185, 129, 0.16)') : 'rgba(255,255,255,0.06)',
                color: bo?.bullTrapRisk ? '#FBBF24' : bo?.detected ? (bo.direction === 'bearish' ? '#FB7185' : '#34D399') : '#94A3B8',
              }}
            >
              {bo?.bullTrapRisk ? 'Bull Trap Risk' : bo?.detected ? (bo.type?.replace(/_/g, ' ').toUpperCase()) : 'RANGE BOUND'}
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: '#E2E8F0', lineHeight: 1.5 }}>
            {bo?.description || 'Trading inside established support and resistance boundaries.'}
          </div>
        </div>

        {/* Swing Structure Card */}
        <div style={{ background: '#121824', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 14, padding: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 800, color: '#94A3B8', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <TrendingUp style={{ width: 13, height: 13, color: '#38BDF8' }} /> Swing Structure
            </span>
            <span
              style={{
                fontSize: 11,
                fontWeight: 800,
                padding: '2px 8px',
                borderRadius: 999,
                background: sw?.direction === 'bullish' ? 'rgba(16, 185, 129, 0.16)' : sw?.direction === 'bearish' ? 'rgba(244, 63, 94, 0.16)' : 'rgba(56, 189, 248, 0.14)',
                color: sw?.direction === 'bullish' ? '#34D399' : sw?.direction === 'bearish' ? '#FB7185' : '#38BDF8',
              }}
            >
              {sw?.structure ? sw.structure.replace(/_/g, ' ').toUpperCase() : 'NEUTRAL'}
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: '#E2E8F0', lineHeight: 1.5 }}>
            {sw?.description || 'Evaluating recent fractal swing highs and lows.'}
          </div>
          {report.signals?.candlestick?.pattern && (
            <div style={{ marginTop: 8, fontSize: 11.5, color: '#94A3B8' }}>
              Candle: <strong style={{ color: '#F8FAFC' }}>{report.signals.candlestick.pattern}</strong>
            </div>
          )}
        </div>

        {/* Trendline Signal Card */}
        <div style={{ background: '#121824', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 14, padding: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 800, color: '#94A3B8', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <LineChart style={{ width: 13, height: 13, color: '#A855F7' }} /> Trendline Read
            </span>
            <span
              style={{
                fontSize: 11,
                fontWeight: 800,
                padding: '2px 8px',
                borderRadius: 999,
                background: tl?.direction === 'bullish' ? 'rgba(16, 185, 129, 0.16)' : tl?.direction === 'bearish' ? 'rgba(244, 63, 94, 0.16)' : 'rgba(255,255,255,0.06)',
                color: tl?.direction === 'bullish' ? '#34D399' : tl?.direction === 'bearish' ? '#FB7185' : '#CBD5E1',
              }}
            >
              {tl?.label || 'Active'}
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: '#E2E8F0', lineHeight: 1.5 }}>
            {tl?.description || 'Monitoring diagonal support and resistance rays.'}
          </div>
        </div>
      </div>

      {/* 4. Price-Volume Read with Confirmation */}
      <div
        style={{
          background: '#121824',
          border: `1px solid ${pvPalette.border}`,
          borderRadius: 14,
          padding: 14,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13.5, fontWeight: 900, color: '#F8FAFC' }}>
            <Gauge style={{ width: 16, height: 16, color: pvPalette.color }} />
            <span>Price–Volume Read &amp; Confirmation</span>
          </div>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              background: pvPalette.bg,
              border: `1px solid ${pvPalette.border}`,
              color: pvPalette.color,
              borderRadius: 999,
              padding: '3px 10px',
              fontSize: 11.5,
              fontWeight: 800,
            }}
          >
            {report.priceVolumeRead?.confirmed && <CheckCircle2 style={{ width: 12, height: 12 }} />}
            <span>{report.priceVolumeRead?.label}</span>
          </span>
        </div>

        <p style={{ fontSize: 12.5, color: '#CBD5E1', margin: '0 0 12px', lineHeight: 1.5 }}>
          {report.priceVolumeRead?.summary}
        </p>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8 }}>
          <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '8px 10px' }}>
            <div style={{ fontSize: 11, color: '#94A3B8' }}>RVOL (vs 20D)</div>
            <div style={{ fontSize: 14, fontWeight: 900, color: (report.priceVolumeRead?.metrics?.rvol || 0) >= 1.3 ? '#34D399' : '#F8FAFC', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
              {report.priceVolumeRead?.metrics?.rvol ?? 1}x
            </div>
          </div>
          <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '8px 10px' }}>
            <div style={{ fontSize: 11, color: '#94A3B8' }}>OBV Trend</div>
            <div style={{ fontSize: 14, fontWeight: 900, color: report.priceVolumeRead?.metrics?.obvTrend === 'RISING' ? '#34D399' : '#FB7185', marginTop: 2 }}>
              {report.priceVolumeRead?.metrics?.obvTrend || '—'}
            </div>
          </div>
          <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '8px 10px' }}>
            <div style={{ fontSize: 11, color: '#94A3B8' }}>MFI (14)</div>
            <div style={{ fontSize: 14, fontWeight: 900, color: '#38BDF8', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
              {report.priceVolumeRead?.metrics?.mfi14 != null ? report.priceVolumeRead.metrics.mfi14 : '—'}
            </div>
          </div>
          <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '8px 10px' }}>
            <div style={{ fontSize: 11, color: '#94A3B8' }}>ADX (14) Trend</div>
            <div style={{ fontSize: 14, fontWeight: 900, color: '#F8FAFC', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
              {report.priceVolumeRead?.metrics?.adx14 != null ? `${report.priceVolumeRead.metrics.adx14}` : '—'}
            </div>
          </div>
        </div>
      </div>

      {/* 5. Support, Resistance, Pivots & Fibonacci Matrix */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
        {/* Support & Resistance Confluence */}
        <div style={{ background: '#121824', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 14, padding: 14 }}>
          <div style={{ fontSize: 13.5, fontWeight: 900, color: '#F8FAFC', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
            <Crosshair style={{ width: 15, height: 15, color: '#10B981' }} />
            <span>Support &amp; Resistance Zones</span>
          </div>

          <div style={{ fontSize: 11, fontWeight: 800, color: '#FB7185', marginBottom: 5 }}>RESISTANCE (OVERHEAD)</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 12 }}>
            {(report.levels?.resistance || []).slice(0, 3).map((r, i) => (
              <div key={`res-${i}`} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 9px', borderRadius: 8, background: 'rgba(244, 63, 94, 0.07)', fontSize: 12 }}>
                <span style={{ fontWeight: 800, color: '#F8FAFC', fontFamily: 'var(--font-mono)' }}>Rs. {fmt(r.price)}</span>
                <span style={{ color: '#FB7185', fontWeight: 700 }}>+{fmt(r.distancePct, 1)}% · Str {r.strength}</span>
              </div>
            ))}
            {(!report.levels?.resistance || report.levels.resistance.length === 0) && (
              <div style={{ fontSize: 12, color: '#64748B' }}>Trading near 3M/52W high — minimal overhead supply.</div>
            )}
          </div>

          <div style={{ fontSize: 11, fontWeight: 800, color: '#34D399', marginBottom: 5 }}>SUPPORT (DEMAND)</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {(report.levels?.support || []).slice(0, 3).map((s, i) => (
              <div key={`sup-${i}`} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 9px', borderRadius: 8, background: 'rgba(16, 185, 129, 0.07)', fontSize: 12 }}>
                <span style={{ fontWeight: 800, color: '#F8FAFC', fontFamily: 'var(--font-mono)' }}>Rs. {fmt(s.price)}</span>
                <span style={{ color: '#34D399', fontWeight: 700 }}>{fmt(s.distancePct, 1)}% · Str {s.strength}</span>
              </div>
            ))}
            {(!report.levels?.support || report.levels.support.length === 0) && (
              <div style={{ fontSize: 12, color: '#64748B' }}>No nearby historical support cluster below LTP.</div>
            )}
          </div>
        </div>

        {/* Classic Pivots + Fibonacci */}
        <div style={{ background: '#121824', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 14, padding: 14 }}>
          <div style={{ fontSize: 13.5, fontWeight: 900, color: '#F8FAFC', marginBottom: 10 }}>
            Classic Pivots (Prior Session)
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6, marginBottom: 14 }}>
            {[
              { k: 'P-R3', v: report.levels?.pivots?.R3, c: '#FB7185' },
              { k: 'P-R2', v: report.levels?.pivots?.R2, c: '#FB7185' },
              { k: 'P-R1', v: report.levels?.pivots?.R1, c: '#FDA4AF' },
              { k: 'PP', v: report.levels?.pivots?.PP ?? report.levels?.pivots?.P, c: '#38BDF8' },
              { k: 'P-S1', v: report.levels?.pivots?.S1, c: '#6EE7B7' },
              { k: 'P-S2', v: report.levels?.pivots?.S2, c: '#34D399' },
              { k: 'P-S3', v: report.levels?.pivots?.S3, c: '#10B981' },
            ].map((item) => (
              <div key={item.k} style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 8, padding: '6px 8px', textAlign: 'center' }}>
                <div style={{ fontSize: 10.5, fontWeight: 800, color: item.c }}>{item.k}</div>
                <div style={{ fontSize: 12, fontWeight: 800, color: '#F8FAFC', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                  {fmt(item.v, 1)}
                </div>
              </div>
            ))}
          </div>

          {/* Fibonacci Retracements */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <div style={{ fontSize: 13, fontWeight: 900, color: '#F8FAFC' }}>Fibonacci Retracement</div>
            <div style={{ display: 'inline-flex', gap: 3, background: '#0A0F18', padding: 2, borderRadius: 7 }}>
              {[
                { id: '3m', label: '3M Swing' },
                { id: '52w', label: '52W' },
              ].map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setFibMode(m.id)}
                  style={{
                    border: 'none',
                    borderRadius: 5,
                    padding: '3px 7px',
                    fontSize: 10.5,
                    fontWeight: 800,
                    cursor: 'pointer',
                    background: fibMode === m.id ? 'rgba(245, 158, 11, 0.22)' : 'transparent',
                    color: fibMode === m.id ? '#FBBF24' : '#64748B',
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            {activeFib?.levels &&
              [
                ['level_236', '23.6% Shallow'],
                ['level_382', '38.2% Retrace'],
                ['level_500', '50.0% Midpoint'],
                ['level_618', '61.8% Golden Pocket'],
                ['level_786', '78.6% Deep Base'],
              ].map(([key, label]) => {
                const isGolden = key === 'level_618';
                return (
                  <div
                    key={key}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 12,
                      padding: '4px 6px',
                      borderRadius: 6,
                      background: isGolden ? 'rgba(245, 158, 11, 0.1)' : 'transparent',
                    }}
                  >
                    <span style={{ color: isGolden ? '#FBBF24' : '#94A3B8', fontWeight: isGolden ? 800 : 600 }}>
                      {label}
                    </span>
                    <span style={{ color: isGolden ? '#FBBF24' : '#F8FAFC', fontWeight: 800, fontFamily: 'var(--font-mono)' }}>
                      Rs. {fmt(activeFib.levels[key])}
                    </span>
                  </div>
                );
              })}
          </div>
        </div>
      </div>

      {/* 6. Technical Rating Speedometer & Candlestick Patterns */}
      <StockTechnicalGaugeCard
        stock={stock}
        history={Array.isArray(history) && history.length > 0 ? history : (report.chart3M?.candles || [])}
        brokerData={brokerData}
      />

      {typeof onOpenFullscreenChart === 'function' && (
        <div style={{ textAlign: 'center' }}>
          <button
            type="button"
            onClick={onOpenFullscreenChart}
            style={{
              background: 'rgba(16, 185, 129, 0.12)',
              border: '1px solid rgba(16, 185, 129, 0.35)',
              borderRadius: 12,
              padding: '10px 20px',
              color: '#34D399',
              fontSize: 13,
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            Open Fullscreen Advanced Technical Chart →
          </button>
        </div>
      )}

      <div style={{ fontSize: 11, color: '#64748B', borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: 8, textAlign: 'center' }}>
        Quantitative technical signals for educational research only — not SEBON-licensed investment advice.
      </div>
    </div>
  );
}

export default function TechnicalEdgeTab({
  symbol = '',
  stock = {},
  history = [],
  brokerData = null,
  onOpenFullscreenChart = null,
}) {
  const sym = String(symbol || stock?.symbol || 'this stock').toUpperCase();
  return (
    <ProGate
      variant="spotlight"
      badgeText="DRABYASHREE PRO FEATURE"
      featureName="Technical Edge"
      description={`Every technical signal for ${sym} in one Drabyashree Pro read — breakouts, key levels and volume, plus a chart with the levels drawn on.`}
      heroIcon={Activity}
      requiredPlan="1m"
      ctaLabel="Unlock Premium"
      showCtaLockIcon={true}
      secondaryLabel="See what's included"
      secondaryPlan="3m"
      bullets={[
        { icon: Zap, text: 'Live breakout, swing & trendline signals' },
        { icon: Crosshair, text: 'Support, resistance, pivots & Fibonacci' },
        { icon: Gauge, text: 'Price–volume read with confirmation' },
        { icon: LineChart, text: 'Key levels drawn on a 3-month price chart' },
      ]}
    >
      <TechnicalEdgeContent
        symbol={sym}
        stock={stock}
        history={history}
        brokerData={brokerData}
        onOpenFullscreenChart={onOpenFullscreenChart}
      />
    </ProGate>
  );
}
