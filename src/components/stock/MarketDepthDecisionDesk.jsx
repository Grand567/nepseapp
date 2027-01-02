import React, { useEffect, useMemo, useState } from 'react';
import {
  ShieldAlert,
  TrendingUp,
  Layers,
  Activity,
  Briefcase,
  AlertTriangle,
  CheckCircle2,
  Clock,
  SlidersHorizontal
} from 'lucide-react';
import {
  evaluateMarketDepthDecision,
  readPortfolioHoldingForSymbol
} from '../../utils/depthDecisionEngine.js';

function fmtRs(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? `Rs. ${n.toLocaleString('en-IN', { maximumFractionDigits: 1 })}` : '—';
}

function fmtSignedPct(val, digits = 1) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0.0%';
  return `${n >= 0 ? '+' : ''}${n.toFixed(digits)}%`;
}

function fmtNum(val, digits = 2, fallback = '—') {
  const n = Number(val);
  return Number.isFinite(n) ? n.toFixed(digits) : fallback;
}

const TONE_STYLES = {
  emerald: {
    bg: 'linear-gradient(135deg, rgba(6, 78, 59, 0.55), rgba(15, 23, 42, 0.96))',
    border: 'rgba(16, 185, 129, 0.5)',
    accent: '#34d399',
    badgeBg: 'rgba(16, 185, 129, 0.2)',
  },
  amber: {
    bg: 'linear-gradient(135deg, rgba(120, 53, 15, 0.45), rgba(15, 23, 42, 0.96))',
    border: 'rgba(245, 158, 11, 0.48)',
    accent: '#fbbf24',
    badgeBg: 'rgba(245, 158, 11, 0.2)',
  },
  sky: {
    bg: 'linear-gradient(135deg, rgba(12, 74, 110, 0.48), rgba(15, 23, 42, 0.96))',
    border: 'rgba(56, 189, 248, 0.45)',
    accent: '#38bdf8',
    badgeBg: 'rgba(56, 189, 248, 0.2)',
  },
  red: {
    bg: 'linear-gradient(135deg, rgba(136, 19, 55, 0.52), rgba(15, 23, 42, 0.96))',
    border: 'rgba(244, 63, 94, 0.52)',
    accent: '#fb7185',
    badgeBg: 'rgba(244, 63, 94, 0.22)',
  },
  slate: {
    bg: 'linear-gradient(135deg, rgba(30, 41, 59, 0.8), rgba(15, 23, 42, 0.96))',
    border: 'rgba(148, 163, 184, 0.3)',
    accent: '#cbd5e1',
    badgeBg: 'rgba(148, 163, 184, 0.16)',
  },
};

function HorizonChip({ label, data }) {
  const status = data?.available ? data.status : 'LOADING';
  const color = status === 'ACCUMULATION' ? '#34d399' : status === 'DISTRIBUTION' ? '#fb7185' : '#94a3b8';
  const bg = status === 'ACCUMULATION' ? 'rgba(16,185,129,0.12)' : status === 'DISTRIBUTION' ? 'rgba(244,63,94,0.12)' : 'rgba(148,163,184,0.1)';
  const border = status === 'ACCUMULATION' ? 'rgba(16,185,129,0.35)' : status === 'DISTRIBUTION' ? 'rgba(244,63,94,0.35)' : 'rgba(148,163,184,0.22)';
  return (
    <div style={{ flex: 1, minWidth: 92, background: bg, border: `1px solid ${border}`, borderRadius: 10, padding: '7px 9px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10, fontWeight: 800, color: '#94a3b8' }}>
        <span>{label}</span>
        {data?.available && (
          <span style={{ color, fontFamily: 'var(--font-mono)' }}>
            {fmtSignedPct(data.netFlowPct, 0)}
          </span>
        )}
      </div>
      <div style={{ fontSize: 11.5, fontWeight: 900, color, marginTop: 2 }}>
        {status === 'ACCUMULATION' ? 'Accumulating' : status === 'DISTRIBUTION' ? 'Distributing' : status === 'NEUTRAL' ? 'Balanced' : 'Syncing…'}
      </div>
      {data?.available && data.retentionPct > 0 && (
        <div style={{ fontSize: 9.5, color: '#94a3b8', marginTop: 1 }}>
          Top-3 Ret: {data.retentionPct}%
        </div>
      )}
    </div>
  );
}

export default function MarketDepthDecisionDesk({
  symbol,
  stock,
  marketDepth,
  depthHistory = [],
  floorsheet = [],
  broker5D = null,
  broker15D = null,
  broker30D = null,
  candles = [],
  marketStatus = {},
  fundamentals = null,
  lockInRisk = null,
  entryExitPlan = null,
}) {
  const cleanSym = String(symbol || stock?.symbol || '').toUpperCase().trim();
  const baseLtp = Number(stock?.ltp || stock?.closePrice || marketDepth?.ltp || 0);

  const detectedHolding = useMemo(() => readPortfolioHoldingForSymbol(cleanSym), [cleanSym]);

  const [isHolding, setIsHolding] = useState(Boolean(detectedHolding.isHolding));
  const [kittaInput, setKittaInput] = useState(
    detectedHolding.isHolding ? String(detectedHolding.kitta) : '100'
  );
  const [waccInput, setWaccInput] = useState(
    detectedHolding.isHolding && detectedHolding.wacc > 0
      ? String(detectedHolding.wacc)
      : (baseLtp > 0 ? String(Number((baseLtp * 0.96).toFixed(1))) : '')
  );
  const [holdingPeriod, setHoldingPeriod] = useState(detectedHolding.holdingPeriod || 'SHORT_TERM');

  useEffect(() => {
    const h = readPortfolioHoldingForSymbol(cleanSym);
    setIsHolding(Boolean(h.isHolding));
    setKittaInput(h.isHolding ? String(h.kitta) : '100');
    setWaccInput(
      h.isHolding && h.wacc > 0
        ? String(h.wacc)
        : (baseLtp > 0 ? String(Number((baseLtp * 0.96).toFixed(1))) : '')
    );
    setHoldingPeriod(h.holdingPeriod || 'SHORT_TERM');
  }, [cleanSym]);

  const activeHolding = useMemo(() => {
    if (!isHolding) return { isHolding: false, kitta: 0, wacc: 0, holdingPeriod: 'SHORT_TERM' };
    return {
      isHolding: true,
      kitta: Math.max(10, Math.round(Number(kittaInput) || 100)),
      wacc: Math.max(0, Number(waccInput) || baseLtp),
      holdingPeriod,
    };
  }, [isHolding, kittaInput, waccInput, holdingPeriod, baseLtp]);

  const decision = useMemo(() => evaluateMarketDepthDecision({
    symbol: cleanSym,
    stock,
    marketDepth,
    depthHistory,
    floorsheet,
    broker5D,
    broker15D,
    broker30D,
    candles,
    marketStatus,
    holding: activeHolding,
    fundamentals,
    lockInRisk,
    entryExitPlan,
  }), [
    cleanSym,
    stock,
    marketDepth,
    depthHistory,
    floorsheet,
    broker5D,
    broker15D,
    broker30D,
    candles,
    marketStatus,
    activeHolding,
    fundamentals,
    lockInRisk,
    entryExitPlan,
  ]);

  const palette = TONE_STYLES[decision.tone] || TONE_STYLES.slate;
  const micro = decision.microstructure;
  const trend = decision.trend;
  const lv = decision.levels;

  const confidenceLabel =
    decision.confidence === 'HIGH'
      ? 'HIGH • Live L2 + 5D/15D/1M'
      : decision.confidence === 'OFF_MARKET_PLAN'
        ? 'OFF-MARKET • Next-Session AMO Plan'
        : 'STRUCTURE ONLY • Depth Pending';

  const confidenceColor =
    decision.confidence === 'HIGH' ? '#34d399' : decision.confidence === 'OFF_MARKET_PLAN' ? '#818cf8' : '#fbbf24';

  return (
    <div
      style={{
        background: palette.bg,
        border: `1.5px solid ${palette.border}`,
        borderRadius: 16,
        padding: 14,
        marginBottom: 14,
        boxShadow: '0 8px 28px rgba(0,0,0,0.35)',
      }}
    >
      {/* Top Title & Confidence Strip */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
          <span style={{
            display: 'inline-flex', alignItems: 'center', gap: 5,
            background: palette.badgeBg, color: palette.accent,
            border: `1px solid ${palette.border}`,
            borderRadius: 8, padding: '3px 9px', fontSize: 11, fontWeight: 900, letterSpacing: '0.02em'
          }}>
            {decision.badge}
          </span>
          <span style={{
            display: 'inline-flex', alignItems: 'center', gap: 4,
            background: 'rgba(15, 23, 42, 0.75)', color: confidenceColor,
            border: `1px solid ${confidenceColor}44`,
            borderRadius: 7, padding: '3px 8px', fontSize: 10, fontWeight: 800
          }}>
            <Clock size={11} />
            {confidenceLabel}
          </span>
        </div>

        <div style={{
          display: 'inline-flex', alignItems: 'center', gap: 6,
          background: 'rgba(15, 23, 42, 0.85)', border: '1px solid rgba(255,255,255,0.12)',
          borderRadius: 8, padding: '3px 10px', fontSize: 11, fontWeight: 800, color: '#e2e8f0'
        }}>
          <span>Confluence</span>
          <span style={{ color: palette.accent, fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>
            {decision.score}/100
          </span>
        </div>
      </div>

      {/* Pre-Open / Off-Hours Live Verification Checklist */}
      {!marketStatus?.isOpen && (
        <div style={{
          background: 'rgba(56, 189, 248, 0.08)',
          border: '1px solid rgba(56, 189, 248, 0.30)',
          borderRadius: 11,
          padding: '8px 11px',
          marginBottom: 11,
          fontSize: 11.5,
          color: '#cbd5e1',
          lineHeight: 1.5
        }}>
          <div style={{ fontWeight: 800, color: '#38bdf8', marginBottom: 3 }}>
            Next-Session Live Depth Checklist (11:00 AM – 3:00 PM NPT)
          </div>
          <div>
            1. Confirm live <strong>OBIR ≥ 1.2×</strong> (buyer support) · 2. No ask wall &gt; 3× top bid · 3. Limit order ≤{' '}
            <strong style={{ color: '#f8fafc', fontFamily: 'var(--font-mono)' }}>
              {fmtRs(entryExitPlan?.levels?.entryHigh || (baseLtp > 0 ? +(baseLtp * 1.018).toFixed(1) : 0))}
            </strong>{' '}
            (never market-chase gap-ups).
          </div>
        </div>
      )}

      {/* Interactive Fresh Entry vs Holder Toggle Bar */}
      <div style={{
        background: 'rgba(15, 23, 42, 0.72)',
        border: '1px solid rgba(255,255,255,0.08)',
        borderRadius: 11,
        padding: '8px 10px',
        marginBottom: 11,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 800, color: '#cbd5e1' }}>
            <Briefcase size={13} color="#38bdf8" />
            <span>Your Position ({cleanSym})</span>
            {detectedHolding.isHolding && (
              <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 5, background: 'rgba(16,185,129,0.18)', color: '#34d399' }}>
                Synced from Portfolio
              </span>
            )}
          </div>
          <div style={{ display: 'inline-flex', background: 'rgba(2,6,23,0.75)', borderRadius: 8, padding: 2, border: '1px solid rgba(255,255,255,0.1)' }}>
            <button
              type="button"
              onClick={() => setIsHolding(false)}
              style={{
                padding: '4px 10px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: 11, fontWeight: 800,
                background: !isHolding ? '#2563eb' : 'transparent',
                color: !isHolding ? '#ffffff' : '#94a3b8'
              }}
            >
              Fresh Entry
            </button>
            <button
              type="button"
              onClick={() => setIsHolding(true)}
              style={{
                padding: '4px 10px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: 11, fontWeight: 800,
                background: isHolding ? '#10b981' : 'transparent',
                color: isHolding ? '#052e16' : '#94a3b8'
              }}
            >
              I Hold This
            </button>
          </div>
        </div>

        {isHolding && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingTop: 4, borderTop: '1px solid rgba(255,255,255,0.07)' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: '#94a3b8', fontWeight: 700 }}>
              Kitta
              <input
                type="number"
                min="10"
                step="10"
                value={kittaInput}
                onChange={(e) => setKittaInput(e.target.value)}
                style={{ width: 68, background: '#020617', color: '#fff', border: '1px solid rgba(255,255,255,0.16)', borderRadius: 6, padding: '3px 6px', fontSize: 11.5, fontFamily: 'var(--font-mono)' }}
              />
            </label>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: '#94a3b8', fontWeight: 700 }}>
              WACC
              <input
                type="number"
                min="1"
                step="0.5"
                value={waccInput}
                onChange={(e) => setWaccInput(e.target.value)}
                style={{ width: 76, background: '#020617', color: '#fff', border: '1px solid rgba(255,255,255,0.16)', borderRadius: 6, padding: '3px 6px', fontSize: 11.5, fontFamily: 'var(--font-mono)' }}
              />
            </label>
            <div style={{ display: 'inline-flex', gap: 4 }}>
              <button
                type="button"
                onClick={() => setHoldingPeriod('SHORT_TERM')}
                style={{
                  padding: '3px 7px', borderRadius: 6, fontSize: 10, fontWeight: 800, cursor: 'pointer',
                  border: `1px solid ${holdingPeriod === 'SHORT_TERM' ? 'rgba(244,63,94,0.5)' : 'rgba(255,255,255,0.12)'}`,
                  background: holdingPeriod === 'SHORT_TERM' ? 'rgba(244,63,94,0.18)' : 'transparent',
                  color: holdingPeriod === 'SHORT_TERM' ? '#fda4af' : '#94a3b8'
                }}
              >
                5% CGT
              </button>
              <button
                type="button"
                onClick={() => setHoldingPeriod('LONG_TERM')}
                style={{
                  padding: '3px 7px', borderRadius: 6, fontSize: 10, fontWeight: 800, cursor: 'pointer',
                  border: `1px solid ${holdingPeriod === 'LONG_TERM' ? 'rgba(16,185,129,0.5)' : 'rgba(255,255,255,0.12)'}`,
                  background: holdingPeriod === 'LONG_TERM' ? 'rgba(16,185,129,0.18)' : 'transparent',
                  color: holdingPeriod === 'LONG_TERM' ? '#6ee7b7' : '#94a3b8'
                }}
              >
                3.75% CGT
              </button>
            </div>
            {decision.netPnlSummary && (
              <div style={{ marginLeft: 'auto', fontSize: 11, fontWeight: 800, fontFamily: 'var(--font-mono)', color: decision.netPnlSummary.netProfit >= 0 ? '#34d399' : '#fb7185' }}>
                Net @ Bid: {decision.netPnlSummary.netProfit >= 0 ? '+' : ''}Rs. {Math.round(decision.netPnlSummary.netProfit).toLocaleString('en-IN')} ({fmtSignedPct(decision.netPnlSummary.netPct, 1)})
              </div>
            )}
          </div>
        )}
      </div>

      {/* Announced Verdict & Guidance */}
      <div style={{ marginBottom: 12 }}>
        <div style={{ fontSize: 15, fontWeight: 900, color: palette.accent, letterSpacing: '0.01em' }}>
          {decision.title}
        </div>
        <p style={{ margin: '5px 0 0', fontSize: 12.2, lineHeight: 1.5, color: '#e2e8f0' }}>
          {decision.guidance}
        </p>
      </div>

      {/* Slippage Warning (Holders) or Spoof/Veto Alerts */}
      {decision.slippageWarning && (
        <div style={{
          display: 'flex', alignItems: 'flex-start', gap: 7, marginBottom: 10,
          background: 'rgba(245, 158, 11, 0.16)', border: '1px solid rgba(245, 158, 11, 0.45)',
          borderRadius: 10, padding: '8px 10px', fontSize: 11.5, color: '#fde68a', fontWeight: 700
        }}>
          <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1, color: '#fbbf24' }} />
          <span><strong>Exit Slippage Warning:</strong> {decision.slippageWarning}</span>
        </div>
      )}

      {/* 4 Key Execution Price Levels */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))', gap: 8, marginBottom: 12 }}>
        {(() => {
          const isAddAction = isHolding && decision.action === 'ADD_ON_RETEST';
          const showExitTile = isHolding && !isAddAction;
          return (
            <div style={{ background: 'rgba(2, 6, 23, 0.65)', border: '1px solid rgba(255,255,255,0.09)', borderRadius: 10, padding: '8px 10px' }}>
              <div style={{ fontSize: 10, fontWeight: 800, color: '#94a3b8', textTransform: 'uppercase' }}>
                {isAddAction ? 'Smart Add Limit Bid' : (showExitTile ? 'Suggested Exit / Bid' : 'Smart Limit Bid')}
              </div>
              <div style={{ fontSize: 14, fontWeight: 900, color: '#38bdf8', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                {fmtRs(showExitTile ? lv.limitSell : lv.limitBid)}
              </div>
              <div style={{ fontSize: 9.5, color: '#94a3b8', marginTop: 1 }}>
                {showExitTile ? 'T+2 settled shares only' : `Chase Cap: ${fmtRs(lv.chaseCap)}`}
              </div>
            </div>
          );
        })()}

        <div style={{ background: 'rgba(2, 6, 23, 0.65)', border: '1px solid rgba(255,255,255,0.09)', borderRadius: 10, padding: '8px 10px' }}>
          <div style={{ fontSize: 10, fontWeight: 800, color: '#94a3b8', textTransform: 'uppercase' }}>
            15D Operator Floor
          </div>
          <div style={{ fontSize: 14, fontWeight: 900, color: '#e2e8f0', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
            {fmtRs(lv.operatorFloor15D)}
          </div>
          <div style={{ fontSize: 9.5, color: lv.distFromFloorPct <= 3.5 && lv.distFromFloorPct >= -4.5 ? '#34d399' : '#fbbf24', marginTop: 1 }}>
            LTP vs Floor: {fmtSignedPct(lv.distFromFloorPct, 1)}
          </div>
        </div>

        <div style={{ background: 'rgba(2, 6, 23, 0.65)', border: '1px solid rgba(255,255,255,0.09)', borderRadius: 10, padding: '8px 10px' }}>
          <div style={{ fontSize: 10, fontWeight: 800, color: '#94a3b8', textTransform: 'uppercase' }}>
            Closing Stop-Loss
          </div>
          <div style={{ fontSize: 14, fontWeight: 900, color: '#fb7185', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
            {fmtRs(lv.closingStopLoss)}
          </div>
          <div style={{ fontSize: 9.5, color: '#94a3b8', marginTop: 1 }}>
            EOD close basis (anti-wick)
          </div>
        </div>

        <div style={{ background: 'rgba(2, 6, 23, 0.65)', border: '1px solid rgba(255,255,255,0.09)', borderRadius: 10, padding: '8px 10px' }}>
          <div style={{ fontSize: 10, fontWeight: 800, color: '#94a3b8', textTransform: 'uppercase' }}>
            Swing Target (T1 / T2)
          </div>
          <div style={{ fontSize: 14, fontWeight: 900, color: '#34d399', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
            {fmtRs(lv.target1)}
          </div>
          <div style={{ fontSize: 9.5, color: '#94a3b8', marginTop: 1 }}>
            Extended T2: {fmtRs(lv.target2)}
          </div>
        </div>
      </div>

      {/* Live Top-5 Executable Book vs Deep-Book Illusion Strip */}
      <div style={{
        background: 'rgba(2, 6, 23, 0.58)',
        border: `1px solid ${micro.isRawObirInverted || micro.wallPulledWarning ? 'rgba(245, 158, 11, 0.45)' : 'rgba(255,255,255,0.08)'}`,
        borderRadius: 11,
        padding: '9px 11px',
        marginBottom: 11,
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, fontWeight: 800, color: '#e2e8f0' }}>
            <Layers size={13} color="#38bdf8" />
            <span>{micro.hasLiveBook ? 'Top-5 Executable Depth & Spoof Audit' : 'Settled Session VAP Proxy (L2 Closed)'}</span>
          </div>
          {micro.isRawObirInverted && micro.hasLiveBook && (
            <span style={{ fontSize: 10, fontWeight: 900, padding: '2px 7px', borderRadius: 5, background: 'rgba(245,158,11,0.2)', color: '#fbbf24' }}>
              ⚠️ Deep-Book Illusion Detected
            </span>
          )}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(115px, 1fr))', gap: 8, fontSize: 11 }}>
          <div>
            <div style={{ color: '#94a3b8', fontSize: 10 }}>{micro.hasLiveBook ? 'Top-5 Executable OBIR' : 'VAP Proxy Imbalance'}</div>
            <div style={{ fontWeight: 900, fontFamily: 'var(--font-mono)', color: micro.top5Obir >= 0.15 ? '#34d399' : micro.top5Obir <= -0.15 ? '#fb7185' : '#e2e8f0' }}>
              {micro.top5Obir >= 0 ? '+' : ''}{fmtNum(micro.top5Obir, 2)} ({micro.top5BidQty.toLocaleString()} / {micro.top5AskQty.toLocaleString()})
            </div>
          </div>
          <div>
            <div style={{ color: '#94a3b8', fontSize: 10 }}>Raw Book vs Deep Parked</div>
            <div style={{ fontWeight: 800, fontFamily: 'var(--font-mono)', color: '#cbd5e1' }}>
              {micro.hasLiveBook
                ? `Raw ${micro.rawObir >= 0 ? '+' : ''}${fmtNum(micro.rawObir, 2)} • ${Math.round(Math.max(micro.deepBidIllusionPct, micro.deepAskIllusionPct))}% deep`
                : 'Closed • L2 Queue Pending'}
            </div>
          </div>
          <div>
            <div style={{ color: '#94a3b8', fontSize: 10 }}>{micro.hasLiveBook ? 'Spread / Microprice' : 'VAP Spread / Ref Price'}</div>
            <div style={{ fontWeight: 800, fontFamily: 'var(--font-mono)', color: micro.isWideSpread ? '#fb7185' : '#cbd5e1' }}>
              {fmtNum(micro.spreadPct, 2)}% • {fmtRs(micro.microPrice)}
            </div>
          </div>
          <div>
            <div style={{ color: '#94a3b8', fontSize: 10 }}>{micro.hasLiveBook ? 'Live Tape CVD' : 'Last Session Tape CVD'}</div>
            <div style={{ fontWeight: 900, fontFamily: 'var(--font-mono)', color: micro.signedCvd.cvdPct > 5 ? '#34d399' : micro.signedCvd.cvdPct < -5 ? '#fb7185' : '#94a3b8' }}>
              {micro.signedCvd.totalQty > 0 ? `${fmtSignedPct(micro.signedCvd.cvdPct, 0)} (${micro.signedCvd.totalQty.toLocaleString()} sh)` : 'Awaiting prints'}
            </div>
          </div>
        </div>
      </div>

      {/* Multi-Horizon Broker Alignment (5D / 15D / 1M) + 5 Proven Trend Factors */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        <HorizonChip label="5D Flow" data={decision.horizonAlignment.d5} />
        <HorizonChip label="15D Floor" data={decision.horizonAlignment.d15} />
        <HorizonChip label="1M (30D)" data={decision.horizonAlignment.d30} />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(105px, 1fr))', gap: 6, marginBottom: 10 }}>
        <div style={{ background: 'rgba(15,23,42,0.75)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 8, padding: '6px 8px' }}>
          <div style={{ fontSize: 9.5, color: '#94a3b8', fontWeight: 700 }}>VCP Squeeze</div>
          <div style={{ fontSize: 11.5, fontWeight: 900, color: trend.isVcpSqueeze ? '#34d399' : trend.isVolExpansion ? '#fb7185' : '#cbd5e1' }}>
            {trend.isVcpSqueeze ? `Coiled (${trend.atrRatio}x)` : trend.isVolExpansion ? `Wide (${trend.atrRatio}x)` : `${trend.atrRatio}x ATR`}
          </div>
        </div>
        <div style={{ background: 'rgba(15,23,42,0.75)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 8, padding: '6px 8px' }}>
          <div style={{ fontSize: 9.5, color: '#94a3b8', fontWeight: 700 }}>Trend Structure</div>
          <div style={{ fontSize: 11.5, fontWeight: 900, color: trend.structure === 'HH_HL' ? '#34d399' : trend.structure === 'LH_LL' ? '#fb7185' : '#38bdf8' }}>
            {trend.structure === 'HH_HL' ? 'HH / HL Bull' : trend.structure === 'LH_LL' ? 'LH / LL Bear' : 'Consolidating'}
          </div>
        </div>
        <div style={{ background: 'rgba(15,23,42,0.75)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 8, padding: '6px 8px' }}>
          <div style={{ fontSize: 9.5, color: '#94a3b8', fontWeight: 700 }}>CMF-20 Flow</div>
          <div style={{ fontSize: 11.5, fontWeight: 900, color: trend.cmf20 > 0 ? '#34d399' : trend.cmf20 < -0.05 ? '#fb7185' : '#cbd5e1' }}>
            {trend.cmf20 >= 0 ? '+' : ''}{fmtNum(trend.cmf20, 2)}
          </div>
        </div>
        <div style={{ background: 'rgba(15,23,42,0.75)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 8, padding: '6px 8px' }}>
          <div style={{ fontSize: 9.5, color: '#94a3b8', fontWeight: 700 }}>180D Overhead</div>
          <div style={{ fontSize: 11.5, fontWeight: 900, color: trend.isCleanOverhead ? '#34d399' : trend.isDeepOverheadTrap ? '#fb7185' : '#fbbf24' }}>
            {fmtSignedPct(trend.pctFromHigh180, 1)}
          </div>
        </div>
        <div style={{ background: 'rgba(15,23,42,0.75)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 8, padding: '6px 8px' }}>
          <div style={{ fontSize: 9.5, color: '#94a3b8', fontWeight: 700 }}>ADX / RSI</div>
          <div style={{ fontSize: 11.5, fontWeight: 900, color: trend.isAdxExhausted || trend.rsi14 >= 70 ? '#fbbf24' : '#cbd5e1' }}>
            {Math.round(trend.adx14)} / {Math.round(trend.rsi14)}
          </div>
        </div>
      </div>

      {/* Key Vetoes & Confluence Reasons */}
      {(decision.vetoes.length > 0 || decision.reasons.length > 0) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.2, paddingTop: 6, borderTop: '1px solid rgba(255,255,255,0.08)' }}>
          {decision.vetoes.slice(0, 3).map((v, idx) => (
            <div key={`v-${idx}`} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, color: '#fda4af', fontWeight: 700 }}>
              <ShieldAlert size={13} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{v}</span>
            </div>
          ))}
          {decision.reasons.slice(0, 4).map((r, idx) => (
            <div key={`r-${idx}`} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, color: '#cbd5e1' }}>
              <CheckCircle2 size={13} style={{ flexShrink: 0, marginTop: 2, color: '#38bdf8' }} />
              <span>{r}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
