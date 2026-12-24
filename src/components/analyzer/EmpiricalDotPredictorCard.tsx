import React, { useEffect, useState } from 'react';
import { Target, ShieldAlert, CheckCircle2, AlertTriangle, TrendingUp, Activity, Ban, Award } from 'lucide-react';
import { fetchEmpiricalDotsForSymbol } from '../../utils/servicesApi.js';

interface EmpiricalDotPredictorCardProps {
  symbol: string;
  currentLtp?: number;
}

const STANCE_STYLE: Record<string, { label: string; bg: string; border: string; text: string }> = {
  STRONG_BUY: {
    label: 'STRONG BUY',
    bg: 'rgba(16, 185, 129, 0.16)',
    border: 'rgba(16, 185, 129, 0.45)',
    text: '#34d399',
  },
  BUY_SETUP: {
    label: 'BUY SETUP',
    bg: 'rgba(59, 130, 246, 0.16)',
    border: 'rgba(59, 130, 246, 0.45)',
    text: '#60a5fa',
  },
  WATCH: {
    label: 'WATCHLIST',
    bg: 'rgba(245, 158, 11, 0.16)',
    border: 'rgba(245, 158, 11, 0.45)',
    text: '#fbbf24',
  },
  EXIT_DISTRIBUTION: {
    label: 'EXIT · DISTRIBUTION',
    bg: 'rgba(244, 63, 94, 0.18)',
    border: 'rgba(244, 63, 94, 0.5)',
    text: '#fb7185',
  },
  AVOID: {
    label: 'AVOID / VETOED',
    bg: 'rgba(100, 116, 139, 0.16)',
    border: 'rgba(100, 116, 139, 0.4)',
    text: '#94a3b8',
  },
};

function fmtNum(val: unknown, suffix = '', digits = 1): string {
  const n = Number(val);
  return Number.isFinite(n) ? `${n.toFixed(digits)}${suffix}` : '—';
}

export function EmpiricalDotPredictorCard({ symbol }: EmpiricalDotPredictorCardProps) {
  const [loading, setLoading] = useState(false);
  const [payload, setPayload] = useState<any>(null);

  useEffect(() => {
    let isMounted = true;
    const clean = String(symbol || '').trim().toUpperCase();
    if (!clean) {
      setPayload(null);
      return;
    }
    setLoading(true);
    fetchEmpiricalDotsForSymbol(clean)
      .then((res) => {
        if (isMounted) setPayload(res);
      })
      .catch(() => {
        if (isMounted) setPayload(null);
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });
    return () => {
      isMounted = false;
    };
  }, [symbol]);

  const pred = payload?.prediction;

  if (loading && !pred) {
    return (
      <div style={{
        borderRadius: 18,
        border: '1px solid rgba(255, 255, 255, 0.08)',
        background: 'var(--bg-card, #151922)',
        padding: 14,
        fontSize: 12,
        color: 'var(--text-muted, #94a3b8)',
      }}>
        Evaluating 6-year Empirical Broker & Structure Dots for {symbol}...
      </div>
    );
  }

  if (!pred) {
    return null;
  }

  const stanceInfo = STANCE_STYLE[pred.stance] || STANCE_STYLE.AVOID;
  const broker = pred.broker || {};
  const price = pred.price || {};
  const plan = pred.tradePlan || {};
  const isExit = pred.stance === 'EXIT_DISTRIBUTION' || pred.distributionExit?.shouldExit;
  const isAPlus = pred.convictionTier === 'A+';

  const dotChecks = [
    {
      label: 'Fresh Flow (3d)',
      value: `${Number(broker.bcr3Net3Pct) > 0 ? '+' : ''}${fmtNum(broker.bcr3Net3Pct, '%', 1)} · ${fmtNum(broker.crossRatio3Pct, '%', 1)}`,
      target: '>= +3% · Churn <= 22%',
      pass: Number(broker.bcr3Net3Pct) >= 3 && Number(broker.crossRatio3Pct) <= 22,
    },
    {
      label: 'Dispersion (3d) · Rpt5',
      value: `${fmtNum(broker.sbRatio3, 'x', 2)} · ${Number.isFinite(Number(broker.repeatTop1Count5)) ? broker.repeatTop1Count5 : 0}/5d`,
      target: 'S/B>=1.25x or Rpt>=2',
      pass: Number(broker.sbRatio3) >= 1.25 || Number(broker.repeatTop1Count5) >= 2,
    },
    {
      label: 'Top-3 Flow (40d / 10d)',
      value: `${Number(broker.bcr3Net40Pct) > 0 ? '+' : ''}${fmtNum(broker.bcr3Net40Pct, '%', 1)} / ${Number(broker.bcr3Net10Pct) > 0 ? '+' : ''}${fmtNum(broker.bcr3Net10Pct, '%', 1)}`,
      target: '>= +10% (40d) · +7% (10d)',
      pass: Number(broker.bcr3Net40Pct) >= 10 || Number(broker.bcr3Net10Pct) >= 7,
    },
    {
      label: 'Whale Retention',
      value: fmtNum(broker.whaleRetentionPct, '%', 0),
      target: '>= 80%',
      pass: Number(broker.whaleRetentionPct) >= 80,
    },
    {
      label: 'Persistence & Dom (40d)',
      value: `${Number.isFinite(Number(broker.posDays10)) ? broker.posDays10 : 0}/10d · ${fmtNum(broker.buyDom40, 'x', 2)}`,
      target: '>= 6/10d · >= 1.40x',
      pass: Number(broker.posDays10) >= 6 && Number(broker.buyDom40) >= 1.3,
    },
    {
      label: 'Decouple & EMA20 Dist',
      value: `${fmtNum(price.decoupleRatePct, '%', 0)} · ${Number(price.distEma20Pct) > 0 ? '+' : ''}${fmtNum(price.distEma20Pct, '%', 1)}`,
      target: '>= 20% · <= +7%',
      pass: (!price.hasIndexData || Number(price.decoupleRatePct) >= 20) && Number(price.distEma20Pct) <= 7,
    },
    {
      label: 'VCP Dry-Up Coil',
      value: `${price.isVcpDryUp ? 'ACTIVE' : 'Off'} (${fmtNum(price.volDryUpRatio, 'x', 2)})`,
      target: 'R10<=0.75R20 · Vol<=0.88x',
      pass: Boolean(price.isVcpDryUp),
    },
    {
      label: 'Supply Vacuum (HHI)',
      value: `${fmtNum(broker.buyerSellerHhiRatio, 'x', 2)} (${broker.netSellerCount ?? 0}S/${broker.netBuyerCount ?? 0}B)`,
      target: 'HHI>=1.6x · Retail Sell',
      pass: Boolean(broker.supplyVacuum),
    },
    {
      label: 'Stage-2 Trend & 2Y Div',
      value: `${price.emaAligned ? 'EMA20>50>200' : price.ema50Rising ? 'EMA50↑' : 'Base/Dn'} · ${fmtNum(pred.pitYield2YPct, '%', 0)}`,
      target: 'Uptrend · >=10% or Window',
      pass: Boolean(price.emaAligned || price.ema50Rising || pred.preBookClose?.isPreBookCloseWindow),
    },
  ];

  return (
    <div style={{
      borderRadius: 18,
      border: `1px solid ${isAPlus ? 'rgba(245, 158, 11, 0.55)' : stanceInfo.border}`,
      background: isExit
        ? 'linear-gradient(135deg, rgba(244, 63, 94, 0.08) 0%, rgba(15, 23, 42, 0.96) 100%)'
        : isAPlus
        ? 'linear-gradient(135deg, rgba(245, 158, 11, 0.09) 0%, rgba(15, 23, 42, 0.96) 100%)'
        : 'linear-gradient(135deg, rgba(16, 185, 129, 0.06) 0%, rgba(15, 23, 42, 0.96) 100%)',
      padding: 14,
      boxShadow: '0 8px 24px rgba(0,0,0,0.28)',
      display: 'flex',
      flexDirection: 'column',
      gap: 12,
    }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{
            padding: '4px 8px',
            borderRadius: 8,
            background: 'rgba(59, 130, 246, 0.16)',
            border: '1px solid rgba(59, 130, 246, 0.35)',
            color: '#60a5fa',
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 12,
            fontWeight: 800,
          }}>
            <Activity size={13} />
            <span>Empirical Dot Footprint (6Y All-Weather)</span>
          </div>
          {isAPlus && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '3px 8px', borderRadius: 8, background: 'rgba(245,158,11,0.2)', color: '#fbbf24', fontSize: 11.5, fontWeight: 900 }}>
              <Award size={12} /> A+ CONVICTION (COMBO B3)
            </span>
          )}
          {pred.stance === 'BUY_SETUP' && Number(pred.ssd?.ssdPct || 0) >= 85 && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '3px 8px', borderRadius: 8, background: 'rgba(16,185,129,0.2)', color: '#34d399', fontSize: 11.5, fontWeight: 900 }}>
              #8 HIGH-DEMAND (S_SD ≥85% · 72% OOS WR)
            </span>
          )}
          {pred.isStealthRadar && !isAPlus && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '3px 8px', borderRadius: 8, background: 'rgba(139,92,246,0.2)', color: '#c4b5fd', fontSize: 11.5, fontWeight: 800 }}>
              STEALTH RADAR (H2)
            </span>
          )}
          {pred.isTrapSpike && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '3px 8px', borderRadius: 8, background: 'rgba(244,63,94,0.2)', color: '#fda4af', fontSize: 11.5, fontWeight: 800 }}>
              TRAP SPIKE RISK
            </span>
          )}
          {payload?.asOfDate && (
            <span style={{ fontSize: 12, color: 'var(--text-muted, #94a3b8)' }}>
              as of {payload.asOfDate}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{
            padding: '4px 10px',
            borderRadius: 999,
            background: stanceInfo.bg,
            border: `1px solid ${stanceInfo.border}`,
            color: stanceInfo.text,
            fontSize: 12,
            fontWeight: 900,
          }}>
            {stanceInfo.label} · {Number.isFinite(Number(pred.dotScore)) ? `${pred.dotScore}/100` : '—'}
          </span>
          {Array.isArray(pred.matchedPatterns) && pred.matchedPatterns.length > 0 && (
            <span style={{ fontSize: 12, fontWeight: 700, color: '#34d399' }}>
              Hist Win: {fmtNum(pred.historicalWinRatePct, '%', 1)}
            </span>
          )}
        </div>
      </div>

      {/* Exit Distribution Alert */}
      {isExit && Array.isArray(pred.distributionExit?.reasons) && pred.distributionExit.reasons.length > 0 && (
        <div style={{
          padding: '10px 12px',
          borderRadius: 12,
          background: 'rgba(244, 63, 94, 0.14)',
          border: '1px solid rgba(244, 63, 94, 0.4)',
          display: 'flex',
          alignItems: 'flex-start',
          gap: 8,
          fontSize: 12,
          color: '#fda4af',
        }}>
          <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: 1, color: '#fb7185' }} />
          <div>
            <div style={{ fontWeight: 800, color: '#fecdd3', marginBottom: 2 }}>
              Institutional Distribution Exit Gate Triggered
            </div>
            <div>{pred.distributionExit.reasons.join(' • ')}</div>
          </div>
        </div>
      )}

      {/* Trap Spike or Soft Rotation Warning */}
      {(pred.isTrapSpike || (!isExit && Array.isArray(pred.distributionExit?.softWarnings) && pred.distributionExit.softWarnings.length > 0)) && (
        <div style={{
          padding: '8px 12px',
          borderRadius: 10,
          background: pred.isTrapSpike ? 'rgba(244, 63, 94, 0.12)' : 'rgba(245, 158, 11, 0.12)',
          border: pred.isTrapSpike ? '1px solid rgba(244, 63, 94, 0.35)' : '1px solid rgba(245, 158, 11, 0.35)',
          fontSize: 12,
          color: pred.isTrapSpike ? '#fda4af' : '#fcd34d',
          display: 'flex',
          alignItems: 'center',
          gap: 7,
        }}>
          <AlertTriangle size={14} style={{ flexShrink: 0 }} />
          <span>
            {pred.isTrapSpike
              ? `Unbacked Trap Spike (+${fmtNum(price.dayRetPct, '%', 1)} with Top-3 1d flow ${fmtNum(broker.bcr3Net1Pct, '%', 1)} & churn ${fmtNum(broker.crossRatio1Pct, '%', 1)})`
              : `Rotation Watch: ${pred.distributionExit.softWarnings.join(' • ')}`}
          </span>
        </div>
      )}

      {/* Matched Pattern Pills */}
      {Array.isArray(pred.matchedPatterns) && pred.matchedPatterns.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {pred.matchedPatterns.map((pat: string) => (
            <span key={pat} style={{
              fontSize: 12,
              fontWeight: 700,
              padding: '3px 9px',
              borderRadius: 8,
              background: (pat === 'A_PLUS_VCP_CORE' || pat === 'D5_RESILIENT_LEADER')
                ? 'rgba(245, 158, 11, 0.18)'
                : pat === 'H2_REPEAT_WHALE'
                ? 'rgba(139, 92, 246, 0.18)'
                : 'rgba(16, 185, 129, 0.14)',
              border: (pat === 'A_PLUS_VCP_CORE' || pat === 'D5_RESILIENT_LEADER')
                ? '1px solid rgba(245, 158, 11, 0.45)'
                : pat === 'H2_REPEAT_WHALE'
                ? '1px solid rgba(139, 92, 246, 0.45)'
                : '1px solid rgba(16, 185, 129, 0.35)',
              color: (pat === 'A_PLUS_VCP_CORE' || pat === 'D5_RESILIENT_LEADER')
                ? '#fcd34d'
                : pat === 'H2_REPEAT_WHALE'
                ? '#ddd6fe'
                : '#6ee7b7',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}>
              <TrendingUp size={12} />
              {pat}
            </span>
          ))}
          {Number(pred.repeatDefyCount || 0) >= 2 && (
            <span style={{ fontSize: 12, fontWeight: 700, padding: '3px 9px', borderRadius: 8, background: 'rgba(139,92,246,0.16)', color: '#c4b5fd' }}>
              Repeat Market-Defier ({pred.repeatDefyCount}×)
            </span>
          )}
        </div>
      )}

      {/* 9-Dot Verification Checklist */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
        gap: 8,
      }}>
        {dotChecks.map((item) => (
          <div key={item.label} style={{
            padding: '8px 10px',
            borderRadius: 10,
            background: 'rgba(255, 255, 255, 0.03)',
            border: `1px solid ${item.pass ? 'rgba(16, 185, 129, 0.25)' : 'rgba(255, 255, 255, 0.07)'}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--text-muted, #94a3b8)' }}>
              <span>{item.label}</span>
              {item.pass ? <CheckCircle2 size={12} color="#34d399" /> : <AlertTriangle size={12} color="#94a3b8" />}
            </div>
            <div style={{ fontSize: 13.5, fontWeight: 800, color: item.pass ? '#e2e8f0' : '#94a3b8' }}>
              {item.value}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted, #64748b)' }}>
              Rule: {item.target}
            </div>
          </div>
        ))}
      </div>

      {/* Veto Reasons (including Promoter Lock-In < 90d) */}
      {Array.isArray(pred.vetoReasons) && pred.vetoReasons.length > 0 && (
        <div style={{
          padding: '8px 10px',
          borderRadius: 10,
          background: 'rgba(244, 63, 94, 0.1)',
          border: '1px solid rgba(244, 63, 94, 0.3)',
          fontSize: 12,
          color: '#fda4af',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
        }}>
          <Ban size={14} style={{ flexShrink: 0, color: '#fb7185' }} />
          <span>Vetoed: {pred.vetoReasons.join(' • ')}</span>
        </div>
      )}

      {/* Adaptive Empirical Execution Plan */}
      {(pred.stance === 'STRONG_BUY' || pred.stance === 'BUY_SETUP' || pred.stance === 'WATCH') && Number(plan.entryPrice) > 0 && (
        <div style={{
          padding: '9px 12px',
          borderRadius: 10,
          background: 'rgba(59, 130, 246, 0.08)',
          border: '1px solid rgba(59, 130, 246, 0.22)',
          display: 'flex',
          flexWrap: 'wrap',
          gap: 12,
          alignItems: 'center',
          fontSize: 12,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontWeight: 800, color: '#93c5fd' }}>
            <Target size={13} />
            <span>Adaptive Execution Plan:</span>
          </div>
          <span>Entry: <strong>Rs. {fmtNum(plan.entryPrice, '', 0)}</strong></span>
          <span style={{ color: '#6ee7b7' }}>Dip Limit (-1.5%): <strong>Rs. {fmtNum(plan.dipLimitPrice ?? (Number(plan.entryPrice) * 0.985), '', 1)}</strong></span>
          <span style={{ color: '#93c5fd' }}>Chase Cap (+4%): <strong>Rs. {fmtNum(plan.chaseCapPrice, '', 0)}</strong></span>
          <span style={{ color: '#34d399' }}>Target: <strong>Rs. {fmtNum(plan.targetPrice, '', 0)}</strong></span>
          {plan.useBreakevenRatchet && (
            <span style={{ color: '#fcd34d' }}>BE Ratchet: <strong>Rs. {fmtNum(plan.breakevenArmPrice, '', 0)}→{fmtNum(plan.breakevenStopPrice, '', 0)}</strong></span>
          )}
          <span style={{ color: '#fbbf24' }}>Trail Arm: <strong>Rs. {fmtNum(plan.trailArmPrice, '', 0)}</strong> (-{fmtNum(plan.trailDropPct, '%', 1)})</span>
          <span style={{ color: '#fb7185' }}>Stop: <strong>Rs. {fmtNum(plan.stopLossPrice, '', 0)}</strong></span>
          <span style={{ color: '#94a3b8' }}>Max: <strong>{plan.maxHoldDays || 90}d</strong></span>
        </div>
      )}
    </div>
  );
}
