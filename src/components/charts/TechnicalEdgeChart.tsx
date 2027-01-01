import React, { useEffect, useRef, useState } from 'react';
import {
  createChart,
  ColorType,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createSeriesMarkers,
  type IChartApi,
} from 'lightweight-charts';

interface TechnicalEdgeChartProps {
  symbol: string;
  candles: Array<{
    date: string;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }>;
  levels?: {
    support?: Array<{ price: number; strength?: number }>;
    resistance?: Array<{ price: number; strength?: number }>;
    pivots?: Record<string, number> | null;
    fibonacci3M?: {
      levels?: Record<string, number>;
    } | null;
  };
  trendlines?: {
    supportTrendline?: {
      startDate: string;
      startPrice: number;
      endDate: string;
      endPrice: number;
    } | null;
    resistanceTrendline?: {
      startDate: string;
      startPrice: number;
      endDate: string;
      endPrice: number;
    } | null;
  };
  signalMarkers?: Array<{
    date: string;
    position: 'aboveBar' | 'belowBar';
    color: string;
    shape: 'arrowUp' | 'arrowDown' | 'circle';
    text: string;
  }>;
}

export default function TechnicalEdgeChart({
  symbol,
  candles = [],
  levels = {},
  trendlines = {},
  signalMarkers = [],
}: TechnicalEdgeChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  const [showSR, setShowSR] = useState(true);
  const [showTrendlines, setShowTrendlines] = useState(true);
  const [showFib, setShowFib] = useState(true);
  const [showPivots, setShowPivots] = useState(false);
  const [hoverCandle, setHoverCandle] = useState<any>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !Array.isArray(candles) || candles.length < 2) return;

    const initialWidth = Math.max(280, el.clientWidth || 340);
    const chart = createChart(el, {
      width: initialWidth,
      height: 300,
      layout: {
        background: { type: ColorType.Solid, color: '#0B1018' },
        textColor: '#94A3B8',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(148, 163, 184, 0.06)' },
        horzLines: { color: 'rgba(148, 163, 184, 0.08)' },
      },
      crosshair: {
        vertLine: { color: 'rgba(56, 189, 248, 0.4)', width: 1, style: LineStyle.Dashed },
        horzLine: { color: 'rgba(56, 189, 248, 0.4)', width: 1, style: LineStyle.Dashed },
      },
      rightPriceScale: {
        borderColor: 'rgba(255, 255, 255, 0.08)',
        minimumWidth: 68,
        scaleMargins: { top: 0.1, bottom: 0.28 },
      },
      timeScale: {
        borderColor: 'rgba(255, 255, 255, 0.08)',
        timeVisible: false,
        rightOffset: 3,
        fixRightEdge: false,
      },
      handleScroll: {
        mouseWheel: false,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
      handleScale: {
        mouseWheel: false,
        axisPressedMouseMove: false,
        pinch: true,
      },
    });
    chartRef.current = chart;

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#10B981',
      downColor: '#F43F5E',
      borderVisible: false,
      wickUpColor: '#10B981',
      wickDownColor: '#F43F5E',
    });

    const formattedCandles = candles
      .filter((c) => c && c.date && Number.isFinite(Number(c.close)) && Number(c.close) > 0)
      .map((c) => ({
        time: c.date,
        open: Number(c.open || c.close),
        high: Number(c.high || c.close),
        low: Number(c.low || c.close),
        close: Number(c.close),
      }));

    if (formattedCandles.length < 2) {
      chart.remove();
      return;
    }

    candleSeries.setData(formattedCandles);

    // Volume histogram at bottom
    const volSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.8, bottom: 0 },
    });
    volSeries.setData(
      candles
        .filter((c) => c && c.date && Number.isFinite(Number(c.close)) && Number(c.close) > 0)
        .map((c) => ({
          time: c.date,
          value: Math.max(0, Number(c.volume || 0)),
          color: Number(c.close) >= Number(c.open || c.close) ? 'rgba(16, 185, 129, 0.35)' : 'rgba(244, 63, 94, 0.35)',
        }))
    );

    // Compute visible 3M price bounds to avoid plotting far-out outlier lines that squash candles
    const minLow = Math.min(...formattedCandles.map((c) => c.low));
    const maxHigh = Math.max(...formattedCandles.map((c) => c.high));
    const pad = Math.max(1, (maxHigh - minLow) * 0.25);
    const inViewport = (price: number) =>
      Number.isFinite(price) && price > 0 && price >= minLow - pad && price <= maxHigh + pad;

    // 1. Support & Resistance price lines
    if (showSR) {
      (levels.support || []).slice(0, 2).forEach((s, idx) => {
        const p = Number(s.price);
        if (!inViewport(p)) return;
        candleSeries.createPriceLine({
          price: p,
          color: idx === 0 ? '#10B981' : 'rgba(16, 185, 129, 0.6)',
          lineWidth: idx === 0 ? 2 : 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `S${idx + 1}`,
        });
      });
      (levels.resistance || []).slice(0, 2).forEach((r, idx) => {
        const p = Number(r.price);
        if (!inViewport(p)) return;
        candleSeries.createPriceLine({
          price: p,
          color: idx === 0 ? '#F43F5E' : 'rgba(244, 63, 94, 0.6)',
          lineWidth: idx === 0 ? 2 : 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: `R${idx + 1}`,
        });
      });
    }

    // 2. 3M Fibonacci retracement lines (key ratios: 38.2%, 50%, 61.8%)
    if (showFib && levels.fibonacci3M?.levels) {
      const f = levels.fibonacci3M.levels;
      const fibSpecs = [
        { key: 'level_382', label: 'F38', color: 'rgba(168, 85, 247, 0.65)' },
        { key: 'level_500', label: 'F50', color: 'rgba(192, 132, 252, 0.7)' },
        { key: 'level_618', label: 'F61', color: '#F59E0B' },
      ];
      fibSpecs.forEach(({ key, label, color }) => {
        const p = Number(f[key]);
        if (!inViewport(p)) return;
        candleSeries.createPriceLine({
          price: p,
          color,
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: label,
        });
      });
    }

    // 3. Prior-session Classic Pivot lines (PP, R1, S1)
    if (showPivots && levels.pivots) {
      const pv = levels.pivots;
      const pivotSpecs = [
        { val: pv.PP ?? pv.P, title: 'PP', color: '#38BDF8' },
        { val: pv.R1 ?? pv.r1, title: 'P-R1', color: 'rgba(251, 113, 133, 0.75)' },
        { val: pv.S1 ?? pv.s1, title: 'P-S1', color: 'rgba(52, 211, 153, 0.75)' },
      ];
      pivotSpecs.forEach(({ val, title, color }) => {
        const p = Number(val);
        if (!inViewport(p)) return;
        candleSeries.createPriceLine({
          price: p,
          color,
          lineWidth: 1,
          lineStyle: LineStyle.SparseDotted,
          axisLabelVisible: true,
          title,
        });
      });
    }

    // 4. Diagonal Trendlines (ascending support & descending resistance)
    const validDateSet = new Set(formattedCandles.map((c) => c.time));
    if (showTrendlines) {
      const supTL = trendlines?.supportTrendline;
      if (supTL && validDateSet.has(supTL.startDate) && validDateSet.has(supTL.endDate) && supTL.startDate < supTL.endDate) {
        const supLine = chart.addSeries(LineSeries, {
          color: '#34D399',
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          lastValueVisible: false,
          priceLineVisible: false,
        });
        supLine.setData([
          { time: supTL.startDate, value: Number(supTL.startPrice) },
          { time: supTL.endDate, value: Number(supTL.endPrice) },
        ]);
      }

      const resTL = trendlines?.resistanceTrendline;
      if (resTL && validDateSet.has(resTL.startDate) && validDateSet.has(resTL.endDate) && resTL.startDate < resTL.endDate) {
        const resLine = chart.addSeries(LineSeries, {
          color: '#FB7185',
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          lastValueVisible: false,
          priceLineVisible: false,
        });
        resLine.setData([
          { time: resTL.startDate, value: Number(resTL.startPrice) },
          { time: resTL.endDate, value: Number(resTL.endPrice) },
        ]);
      }
    }

    // 5. Breakout / Trendline Signal Markers
    const validMarkers = (signalMarkers || [])
      .filter((m) => m && validDateSet.has(m.date))
      .map((m) => ({
        time: m.date,
        position: m.position,
        color: m.color,
        shape: m.shape,
        text: m.text,
      }));
    if (validMarkers.length > 0) {
      createSeriesMarkers(candleSeries, validMarkers);
    }

    // Crosshair hover OHLCV readout
    const candleByDate = new Map(candles.map((c) => [c.date, c]));
    chart.subscribeCrosshairMove((param) => {
      if (!param || !param.time) {
        setHoverCandle(null);
        return;
      }
      const found = candleByDate.get(String(param.time));
      setHoverCandle(found || null);
    });

    chart.timeScale().fitContent();

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        if (w > 100 && chartRef.current) {
          chartRef.current.applyOptions({ width: w });
        }
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [candles, levels, trendlines, signalMarkers, showSR, showTrendlines, showFib, showPivots]);

  const latest = candles[candles.length - 1] || null;
  const activeBar = hoverCandle || latest;

  return (
    <div
      style={{
        background: '#0F1520',
        border: '1px solid rgba(16, 185, 129, 0.24)',
        borderRadius: 16,
        padding: 12,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
        <div>
          <div style={{ fontSize: 13.5, fontWeight: 900, color: '#F8FAFC' }}>
            3-Month Key Levels Chart · {symbol}
          </div>
          {activeBar && (
            <div style={{ fontSize: 11.5, color: '#94A3B8', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
              {activeBar.date} · O {Number(activeBar.open).toFixed(1)} · H {Number(activeBar.high).toFixed(1)} · L {Number(activeBar.low).toFixed(1)} · C{' '}
              <strong style={{ color: '#F8FAFC' }}>{Number(activeBar.close).toFixed(1)}</strong>
            </div>
          )}
        </div>

        {/* Overlay Layer Pills */}
        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
          {[
            { label: 'S/R', active: showSR, toggle: () => setShowSR((v) => !v), color: '#10B981' },
            { label: 'Trendlines', active: showTrendlines, toggle: () => setShowTrendlines((v) => !v), color: '#34D399' },
            { label: 'Fib 3M', active: showFib, toggle: () => setShowFib((v) => !v), color: '#F59E0B' },
            { label: 'Pivots', active: showPivots, toggle: () => setShowPivots((v) => !v), color: '#38BDF8' },
          ].map((pill) => (
            <button
              key={pill.label}
              type="button"
              onClick={pill.toggle}
              style={{
                padding: '4px 9px',
                borderRadius: 8,
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
                border: pill.active ? `1px solid ${pill.color}66` : '1px solid rgba(255,255,255,0.08)',
                background: pill.active ? `${pill.color}22` : 'rgba(255,255,255,0.03)',
                color: pill.active ? pill.color : '#64748B',
              }}
            >
              {pill.label}
            </button>
          ))}
        </div>
      </div>

      <div
        ref={containerRef}
        style={{
          width: '100%',
          height: 300,
          minHeight: 280,
          borderRadius: 10,
          overflow: 'hidden',
          touchAction: 'pan-y',
        }}
      />
    </div>
  );
}
