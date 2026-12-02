import React, { useEffect, useState } from 'react';
import { Activity, RefreshCw, ShieldAlert, TrendingUp, CheckCircle2, ArrowUpRight, AlertTriangle } from 'lucide-react';
import { fetchEmpiricalDotsSnapshot } from '../utils/servicesApi.js';

interface EmpiricalDotWorkstationProps {
  onSelectSymbol?: (symbol: string) => void;
}

type FilterMode = 'actionable' | 'watch' | 'exits';

function fmt(n: unknown, digits = 1, suffix = ''): string {
  const num = Number(n);
  return Number.isFinite(num) ? `${num.toFixed(digits)}${suffix}` : '—';
}

export function EmpiricalDotWorkstation({ onSelectSymbol }: EmpiricalDotWorkstationProps) {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [snapshot, setSnapshot] = useState<any>(null);
  const [filterMode, setFilterMode] = useState<FilterMode>('actionable');

  const loadSnapshot = async (force = false) => {
    if (force) setRefreshing(true);
    else setLoading(true);
    try {
      const data = await fetchEmpiricalDotsSnapshot(force);
      if (data) setSnapshot(data);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadSnapshot(false);
  }, []);

  if (loading && !snapshot) {
    return (
      <div style={{
        padding: 28,
        borderRadius: 18,
        border: '1px solid var(--border, rgba(255,255,255,0.08))',
        background: 'var(--bg-card, #151922)',
        textAlign: 'center',
        color: 'var(--text-muted, #94a3b8)',
        fontSize: 13,
      }}>
        Computing 6-year Empirical Dot signals across NEPSE broker & price history...
      </div>
    );
  }

  const summary = snapshot?.summary || {};
  const topSignals: any[] = Array.isArray(snapshot?.topSignals) ? snapshot.topSignals : [];
  const watchList: any[] = Array.isArray(snapshot?.watchList) ? snapshot.watchList : [];
  const distributionWarnings: any[] = Array.isArray(snapshot?.distributionWarnings) ? snapshot.distributionWarnings : [];

  const activeRows =
    filterMode === 'actionable' ? topSignals :
    filterMode === 'watch' ? watchList :
    distributionWarnings;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Header Banner */}
      <div style={{
        borderRadius: 18,
        border: '1px solid rgba(16, 185, 129, 0.35)',
        background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.1) 0%, rgba(15, 23, 42, 0.96) 100%)',
        padding: 16,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              background: 'rgba(16, 185, 129, 0.2)',
              border: '1px solid rgba(16, 185, 129, 0.45)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#34d399',
              flexShrink: 0,
            }}>
              <Activity size={18} />
            </div>
            <div>
              <div style={{ fontSize: 15, fontWeight: 900, color: 'var(--text-primary, #f8fafc)' }}>
                Empirical Dot Predictor (6-Year Multi-Factor Engine)
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted, #94a3b8)' }}>
                Connects low-churn broker accumulation, whale retention, coiled consolidation & 2Y dividend cushion • as of{' '}
                <strong>{snapshot?.asOfDate || 'Latest'}</strong> ({snapshot?.marketRegime || 'NEUTRAL'} regime)
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => loadSnapshot(true)}
            disabled={refreshing}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '7px 12px',
              borderRadius: 10,
              border: '1px solid rgba(59, 130, 246, 0.4)',
              background: 'rgba(59, 130, 246, 0.16)',
              color: '#93c5fd',
              fontSize: 12,
              fontWeight: 800,
              cursor: refreshing ? 'wait' : 'pointer',
            }}
          >
            <RefreshCw size={13} style={{ animation: refreshing ? 'spin 1s linear infinite' : 'none' }} />
            <span>{refreshing ? 'Scanning…' : 'Rescan Market'}</span>
          </button>
        </div>

        {/* Summary KPI Strip */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: 10 }}>
          <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)' }}>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted, #94a3b8)' }}>Pure Equities Scanned</div>
            <div style={{ fontSize: 18, fontWeight: 900, color: 'var(--text-primary, #f8fafc)' }}>{summary.scannedCount ?? 0}</div>
          </div>
          <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(16,185,129,0.09)', border: '1px solid rgba(16,185,129,0.3)' }}>
            <div style={{ fontSize: 11.5, color: '#6ee7b7' }}>Strong Buy (79.3% Hist)</div>
            <div style={{ fontSize: 18, fontWeight: 900, color: '#34d399' }}>{summary.strongBuyCount ?? 0}</div>
          </div>
          <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(59,130,246,0.09)', border: '1px solid rgba(59,130,246,0.3)' }}>
            <div style={{ fontSize: 11.5, color: '#93c5fd' }}>Buy Setup</div>
            <div style={{ fontSize: 18, fontWeight: 900, color: '#60a5fa' }}>{summary.buySetupCount ?? 0}</div>
          </div>
          <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(244,63,94,0.09)', border: '1px solid rgba(244,63,94,0.3)' }}>
            <div style={{ fontSize: 11.5, color: '#fda4af' }}>Distribution Warnings</div>
            <div style={{ fontSize: 18, fontWeight: 900, color: '#fb7185' }}>{summary.exitDistributionCount ?? 0}</div>
          </div>
        </div>
      </div>

      {/* Filter Tabs */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {[
          { id: 'actionable' as FilterMode, label: `Actionable Setups (${topSignals.length})`, icon: TrendingUp },
          { id: 'watch' as FilterMode, label: `Developing Watchlist (${watchList.length})`, icon: CheckCircle2 },
          { id: 'exits' as FilterMode, label: `Distribution Exit Warnings (${distributionWarnings.length})`, icon: ShieldAlert },
        ].map((btn) => {
          const Icon = btn.icon;
          const active = filterMode === btn.id;
          return (
            <button
              key={btn.id}
              type="button"
              onClick={() => setFilterMode(btn.id)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '8px 14px',
                borderRadius: 10,
                fontSize: 12.5,
                fontWeight: 800,
                cursor: 'pointer',
                border: active ? '1px solid var(--primary, #3b82f6)' : '1px solid rgba(255,255,255,0.1)',
                background: active ? 'var(--primary, #3b82f6)' : 'rgba(255,255,255,0.03)',
                color: active ? '#fff' : 'var(--text-secondary, #cbd5e1)',
              }}
            >
              <Icon size={14} />
              <span>{btn.label}</span>
            </button>
          );
        })}
      </div>

      {/* Results List */}
      {activeRows.length === 0 ? (
        <div style={{
          padding: 24,
          borderRadius: 14,
          background: 'var(--bg-card, #151922)',
          border: '1px solid rgba(255,255,255,0.08)',
          textAlign: 'center',
          color: 'var(--text-muted, #94a3b8)',
          fontSize: 13,
        }}>
          No equities currently match this empirical dot bucket.
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(310px, 1fr))', gap: 12 }}>
          {activeRows.map((row) => {
            const isStrong = row.stance === 'STRONG_BUY';
            const isExit = row.stance === 'EXIT_DISTRIBUTION';
            const border = isStrong
              ? 'rgba(16, 185, 129, 0.4)'
              : isExit
              ? 'rgba(244, 63, 94, 0.4)'
              : 'rgba(59, 130, 246, 0.35)';
            const badgeColor = isStrong ? '#34d399' : isExit ? '#fb7185' : '#60a5fa';
            const broker = row.broker || {};
            const price = row.price || {};
            const plan = row.tradePlan || {};

            return (
              <div
                key={row.symbol}
                onClick={() => onSelectSymbol && onSelectSymbol(row.symbol)}
                style={{
                  cursor: onSelectSymbol ? 'pointer' : 'default',
                  borderRadius: 16,
                  border: `1px solid ${border}`,
                  background: 'var(--bg-card, #151922)',
                  padding: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  transition: 'transform 0.12s ease',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 16, fontWeight: 900, color: 'var(--text-primary, #f8fafc)' }}>
                        {row.symbol}
                      </span>
                      <span style={{ fontSize: 11.5, color: 'var(--text-muted, #94a3b8)' }}>
                        Rs. {fmt(row.ltp, 0)}
                      </span>
                      {onSelectSymbol && <ArrowUpRight size={14} color="#60a5fa" />}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted, #94a3b8)' }}>
                      {row.sector || 'Equity'}
                    </div>
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 12, fontWeight: 900, color: badgeColor }}>
                      {row.stance}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary, #cbd5e1)' }}>
                      Dot Score: <strong>{row.dotScore ?? 0}/100</strong>
                    </div>
                  </div>
                </div>

                {/* Pattern Badges */}
                {Array.isArray(row.matchedPatterns) && row.matchedPatterns.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    {row.matchedPatterns.map((p: string) => (
                      <span key={p} style={{
                        fontSize: 11,
                        fontWeight: 700,
                        padding: '2px 7px',
                        borderRadius: 6,
                        background: 'rgba(16, 185, 129, 0.14)',
                        color: '#6ee7b7',
                      }}>
                        {p} · {fmt(row.historicalWinRatePct, 1, '%')} win
                      </span>
                    ))}
                  </div>
                )}

                {/* Exit Warning Reason */}
                {isExit && Array.isArray(row.distributionExit?.reasons) && row.distributionExit.reasons.length > 0 && (
                  <div style={{
                    fontSize: 11.5,
                    color: '#fda4af',
                    background: 'rgba(244,63,94,0.1)',
                    padding: '6px 8px',
                    borderRadius: 8,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}>
                    <AlertTriangle size={13} style={{ flexShrink: 0 }} />
                    <span>{row.distributionExit.reasons[0]}</span>
                  </div>
                )}

                {/* Metrics Grid */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, fontSize: 11.5 }}>
                  <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                    <div style={{ color: 'var(--text-muted, #64748b)' }}>Churn 10d</div>
                    <div style={{ fontWeight: 800 }}>{fmt(broker.crossRatio10Pct, 1, '%')}</div>
                  </div>
                  <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                    <div style={{ color: 'var(--text-muted, #64748b)' }}>40d Net</div>
                    <div style={{ fontWeight: 800, color: Number(broker.bcr3Net40Pct) >= 10 ? '#34d399' : '#e2e8f0' }}>
                      {Number(broker.bcr3Net40Pct) > 0 ? '+' : ''}{fmt(broker.bcr3Net40Pct, 1, '%')}
                    </div>
                  </div>
                  <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                    <div style={{ color: 'var(--text-muted, #64748b)' }}>Whale Ret</div>
                    <div style={{ fontWeight: 800 }}>{fmt(broker.whaleRetentionPct, 0, '%')}</div>
                  </div>
                  <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                    <div style={{ color: 'var(--text-muted, #64748b)' }}>Buy Dom</div>
                    <div style={{ fontWeight: 800 }}>{fmt(broker.buyDom40, 2, 'x')}</div>
                  </div>
                  <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                    <div style={{ color: 'var(--text-muted, #64748b)' }}>10d Coil</div>
                    <div style={{ fontWeight: 800 }}>{fmt(price.range10Pct, 1, '%')}</div>
                  </div>
                  <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                    <div style={{ color: 'var(--text-muted, #64748b)' }}>2Y Div</div>
                    <div style={{ fontWeight: 800 }}>{fmt(row.pitYield2YPct, 0, '%')}</div>
                  </div>
                </div>

                {/* Trade Plan Footer */}
                {!isExit && Number(plan.entryPrice) > 0 && (
                  <div style={{
                    borderTop: '1px solid rgba(255,255,255,0.07)',
                    paddingTop: 8,
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: 11.5,
                    color: 'var(--text-secondary, #cbd5e1)',
                  }}>
                    <span>Target: <strong style={{ color: '#34d399' }}>Rs.{fmt(plan.targetPrice, 0)}</strong></span>
                    <span>Trail: <strong style={{ color: '#fbbf24' }}>Rs.{fmt(plan.trailArmPrice, 0)}</strong></span>
                    <span>Stop: <strong style={{ color: '#fb7185' }}>Rs.{fmt(plan.stopLossPrice, 0)}</strong></span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
