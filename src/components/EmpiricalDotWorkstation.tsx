import React, { useEffect, useState } from 'react';
import { Activity, RefreshCw, ShieldAlert, TrendingUp, CheckCircle2, ArrowUpRight, AlertTriangle, Award, Wallet, Layers } from 'lucide-react';
import { fetchEmpiricalDotsSnapshot, fetchEmpiricalDotsTracker } from '../utils/servicesApi.js';

interface EmpiricalDotWorkstationProps {
  onSelectSymbol?: (symbol: string) => void;
}

type FilterMode = 'actionable' | 'ssd20d' | 'radar' | 'watch' | 'exits' | 'traps' | 'tracker';

function fmt(n: unknown, digits = 1, suffix = ''): string {
  const num = Number(n);
  return Number.isFinite(num) ? `${num.toFixed(digits)}${suffix}` : '—';
}

export function EmpiricalDotWorkstation({ onSelectSymbol }: EmpiricalDotWorkstationProps) {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [snapshot, setSnapshot] = useState<any>(null);
  const [tracker, setTracker] = useState<any>(null);
  const [filterMode, setFilterMode] = useState<FilterMode>('actionable');
  const [capitalNpr, setCapitalNpr] = useState<number>(100000);

  const loadAll = async (force = false) => {
    if (force) setRefreshing(true);
    else setLoading(true);
    try {
      const [snapData, trkData] = await Promise.all([
        fetchEmpiricalDotsSnapshot(force),
        fetchEmpiricalDotsTracker(force),
      ]);
      if (snapData) setSnapshot(snapData);
      if (trkData) setTracker(trkData);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadAll(false);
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
        Computing 6-year Regime-Independent Empirical Dot signals across NEPSE broker & price history...
      </div>
    );
  }

  const summary = snapshot?.summary || {};
  const topSignals: any[] = Array.isArray(snapshot?.topSignals) ? snapshot.topSignals : [];
  const ssdMomentumTop10: any[] = Array.isArray(snapshot?.ssdMomentumTop10) ? snapshot.ssdMomentumTop10 : [];
  const fastGate = snapshot?.fastGate || null;
  const stealthRadar: any[] = Array.isArray(snapshot?.stealthRadar) ? snapshot.stealthRadar : [];
  const watchList: any[] = Array.isArray(snapshot?.watchList) ? snapshot.watchList : [];
  const distributionWarnings: any[] = Array.isArray(snapshot?.distributionWarnings) ? snapshot.distributionWarnings : [];
  const trapWarnings: any[] = Array.isArray(snapshot?.trapWarnings) ? snapshot.trapWarnings : [];
  const openSignals: any[] = Array.isArray(tracker?.openSignals) ? tracker.openSignals : [];
  const closedSignals: any[] = Array.isArray(tracker?.closedSignals) ? tracker.closedSignals : [];
  const trackerSummary = tracker?.summary || {};

  const fgExposure = fastGate && Number.isFinite(Number(fastGate.exposure)) ? Number(fastGate.exposure) : 1.0;
  const fgLabel = String(fastGate?.label || 'RISK_ON_100');
  const fgMaxDots = Number.isFinite(Number(fastGate?.maxDotsSlots)) ? Number(fastGate.maxDotsSlots) : 5;
  const fgMaxSsd = Number.isFinite(Number(fastGate?.maxSsdSlots)) ? Number(fastGate.maxSsdSlots) : 10;
  const fgBadgeText =
    fgLabel === 'DEFENSIVE_CASH_0'
      ? 'DEFENSIVE CASH · 0%'
      : fgLabel === 'SELECTIVE_50'
      ? 'SELECTIVE · 50%'
      : 'RISK ON · 100%';
  const fgColor =
    fgLabel === 'DEFENSIVE_CASH_0'
      ? '#fb7185'
      : fgLabel === 'SELECTIVE_50'
      ? '#fbbf24'
      : '#34d399';
  const fgBg =
    fgLabel === 'DEFENSIVE_CASH_0'
      ? 'rgba(244, 63, 94, 0.12)'
      : fgLabel === 'SELECTIVE_50'
      ? 'rgba(245, 158, 11, 0.12)'
      : 'rgba(16, 185, 129, 0.12)';
  const activeDeployedNpr = Math.round(capitalNpr * fgExposure);

  // Sector concentration count for actionable setups (max 2 per sector guard)
  const sectorCounts: Record<string, number> = {};
  for (const s of topSignals) {
    const sec = String(s.sector || 'Other');
    sectorCounts[sec] = (sectorCounts[sec] || 0) + 1;
  }
  // Scale per-stock budget strictly by FastGate_MA20 exposure (0% cash gate = 0 kitta, 50% selective = half-sized)
  const perStockBudget = fgExposure <= 0
    ? 0
    : Math.max(10000, Math.round(activeDeployedNpr / Math.max(1, fgMaxDots)));

  const activeRows =
    filterMode === 'actionable' ? topSignals :
    filterMode === 'radar' ? stealthRadar :
    filterMode === 'watch' ? watchList :
    filterMode === 'traps' ? trapWarnings :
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
                Empirical Dot Predictor (6-Year All-Weather Engine)
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted, #94a3b8)' }}>
                Combo B3/A1 + 3d Anti-Churn + H2 Stealth Radar + Peak-MFE Trail • as of{' '}
                <strong>{snapshot?.asOfDate || 'Latest'}</strong> ({snapshot?.marketRegime || 'NEUTRAL'} regime)
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => loadAll(true)}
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
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(125px, 1fr))', gap: 10 }}>
          <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)' }}>
            <div style={{ fontSize: 11.5, color: 'var(--text-muted, #94a3b8)' }}>Pure Equities Scanned</div>
            <div style={{ fontSize: 18, fontWeight: 900, color: 'var(--text-primary, #f8fafc)' }}>{summary.scannedCount ?? 0}</div>
          </div>
          <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.4)' }}>
            <div style={{ fontSize: 11.5, color: '#fcd34d' }}>A+ Tier (Combo B3)</div>
            <div style={{ fontSize: 18, fontWeight: 900, color: '#fbbf24' }}>{summary.aPlusCount ?? 0}</div>
          </div>
          <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(16,185,129,0.09)', border: '1px solid rgba(16,185,129,0.3)' }}>
            <div style={{ fontSize: 11.5, color: '#6ee7b7' }}>Strong Buy</div>
            <div style={{ fontSize: 18, fontWeight: 900, color: '#34d399' }}>{summary.strongBuyCount ?? 0}</div>
          </div>
          <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(59,130,246,0.09)', border: '1px solid rgba(59,130,246,0.3)' }}>
            <div style={{ fontSize: 11.5, color: '#93c5fd' }}>Buy Setup</div>
            <div style={{ fontSize: 18, fontWeight: 900, color: '#60a5fa' }}>{summary.buySetupCount ?? 0}</div>
          </div>
          <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(139,92,246,0.09)', border: '1px solid rgba(139,92,246,0.3)' }}>
            <div style={{ fontSize: 11.5, color: '#ddd6fe' }}>Stealth Radar (H2)</div>
            <div style={{ fontSize: 18, fontWeight: 900, color: '#c4b5fd' }}>{summary.stealthRadarCount ?? stealthRadar.length}</div>
          </div>
          <div style={{ padding: '10px 12px', borderRadius: 12, background: 'rgba(244,63,94,0.09)', border: '1px solid rgba(244,63,94,0.3)' }}>
            <div style={{ fontSize: 11.5, color: '#fda4af' }}>Distribution Warnings</div>
            <div style={{ fontSize: 18, fontWeight: 900, color: '#fb7185' }}>{summary.exitDistributionCount ?? 0}</div>
          </div>
        </div>

        {/* FastGate_MA20 Macro Exposure Gauge */}
        {fastGate && (
          <div style={{
            padding: '10px 12px',
            borderRadius: 12,
            background: fgBg,
            border: `1px solid ${fgColor}55`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            fontSize: 12,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{
                padding: '3px 8px',
                borderRadius: 6,
                fontSize: 11.5,
                fontWeight: 900,
                background: `${fgColor}26`,
                color: fgColor,
              }}>
                FastGate_MA20: {fgBadgeText}
              </span>
              <span style={{ color: '#cbd5e1' }}>
                Breadth (&gt;20d MA): <strong>{fmt(fastGate.breadthMa20Pct, 1, '%')}</strong> · Turn 10/60: <strong>{fmt(fastGate.turnoverRatio10v60, 2, 'x')}</strong> · Index vs MA20: <strong>{fastGate.aboveMa20 ? 'Above' : 'Below'}</strong>
              </span>
            </div>
            <div style={{ color: '#e2e8f0', fontWeight: 700 }}>
              Allowed Slots: <strong style={{ color: fgColor }}>Dots {fgMaxDots} · S_SD {fgMaxSsd}</strong>
            </div>
          </div>
        )}

        {/* Portfolio Position Sizer & Sector Cap Guard */}
        <div style={{
          padding: '10px 12px',
          borderRadius: 12,
          background: 'rgba(15, 23, 42, 0.7)',
          border: '1px solid rgba(255,255,255,0.08)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          fontSize: 12,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Wallet size={14} color="#60a5fa" />
            <span style={{ fontWeight: 800, color: '#e2e8f0' }}>Position Sizer (Max 22%/Stock · Max 2/Sector):</span>
            {[100000, 250000, 500000, 1000000].map((cap) => (
              <button
                key={cap}
                type="button"
                onClick={() => setCapitalNpr(cap)}
                style={{
                  padding: '3px 8px',
                  borderRadius: 6,
                  fontSize: 11.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                  border: capitalNpr === cap ? '1px solid #3b82f6' : '1px solid rgba(255,255,255,0.12)',
                  background: capitalNpr === cap ? 'rgba(59,130,246,0.25)' : 'transparent',
                  color: capitalNpr === cap ? '#93c5fd' : '#94a3b8',
                }}
              >
                Rs.{(cap / 100000).toFixed(cap === 250000 ? 1 : 0)}L
              </button>
            ))}
          </div>
          <div style={{ color: '#94a3b8' }}>
            Deployed ({Math.round(fgExposure * 100)}%): <strong style={{ color: fgColor }}>Rs. {activeDeployedNpr.toLocaleString()}</strong> · Cap/Stock: <strong style={{ color: '#34d399' }}>Rs. {perStockBudget.toLocaleString()}</strong>
          </div>
        </div>
      </div>

      {/* Filter Tabs */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {[
          { id: 'actionable' as FilterMode, label: `Actionable Setups (${topSignals.length})`, icon: TrendingUp },
          { id: 'ssd20d' as FilterMode, label: `S_SD 20d Momentum (${ssdMomentumTop10.length})`, icon: Award },
          { id: 'radar' as FilterMode, label: `Stealth Radar (${stealthRadar.length})`, icon: Activity },
          { id: 'watch' as FilterMode, label: `Developing Watchlist (${watchList.length})`, icon: CheckCircle2 },
          { id: 'exits' as FilterMode, label: `Distribution Exit Warnings (${distributionWarnings.length})`, icon: ShieldAlert },
          { id: 'traps' as FilterMode, label: `Trap Spikes (${trapWarnings.length})`, icon: AlertTriangle },
          { id: 'tracker' as FilterMode, label: `Tracked Positions (${openSignals.length} Open)`, icon: Layers },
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

      {/* Tracked Positions & Live Win Rate View */}
      {filterMode === 'tracker' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
            <div style={{ padding: '10px 12px', borderRadius: 12, background: 'var(--bg-card, #151922)', border: '1px solid rgba(255,255,255,0.08)' }}>
              <div style={{ fontSize: 11.5, color: '#94a3b8' }}>Open Tracked Positions</div>
              <div style={{ fontSize: 18, fontWeight: 900, color: '#60a5fa' }}>{trackerSummary.openCount ?? openSignals.length}</div>
            </div>
            <div style={{ padding: '10px 12px', borderRadius: 12, background: 'var(--bg-card, #151922)', border: '1px solid rgba(255,255,255,0.08)' }}>
              <div style={{ fontSize: 11.5, color: '#94a3b8' }}>Closed Trades</div>
              <div style={{ fontSize: 18, fontWeight: 900, color: '#f8fafc' }}>{trackerSummary.closedCount ?? closedSignals.length}</div>
            </div>
            <div style={{ padding: '10px 12px', borderRadius: 12, background: 'var(--bg-card, #151922)', border: '1px solid rgba(255,255,255,0.08)' }}>
              <div style={{ fontSize: 11.5, color: '#94a3b8' }}>Realized Live Win Rate</div>
              <div style={{ fontSize: 18, fontWeight: 900, color: '#34d399' }}>
                {trackerSummary.liveWinRatePct !== null && trackerSummary.liveWinRatePct !== undefined ? `${trackerSummary.liveWinRatePct}%` : 'Tracking…'}
              </div>
            </div>
            <div style={{ padding: '10px 12px', borderRadius: 12, background: 'var(--bg-card, #151922)', border: '1px solid rgba(255,255,255,0.08)' }}>
              <div style={{ fontSize: 11.5, color: '#94a3b8' }}>Avg Realized Net PnL</div>
              <div style={{ fontSize: 18, fontWeight: 900, color: Number(trackerSummary.avgNetPnlPct || 0) >= 0 ? '#34d399' : '#fb7185' }}>
                {trackerSummary.avgNetPnlPct !== null && trackerSummary.avgNetPnlPct !== undefined
                  ? `${Number(trackerSummary.avgNetPnlPct) >= 0 ? '+' : ''}${trackerSummary.avgNetPnlPct}%`
                  : '—'}
              </div>
            </div>
          </div>

          {openSignals.length === 0 ? (
            <div style={{ padding: 20, borderRadius: 14, background: 'var(--bg-card, #151922)', border: '1px solid rgba(255,255,255,0.08)', color: '#94a3b8', fontSize: 13 }}>
              No open Empirical Dot tracked positions yet. Positions auto-open on EOD reconciliation.
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 12 }}>
              {openSignals.map((sig) => (
                <div
                  key={sig.id || sig.symbol}
                  onClick={() => onSelectSymbol && onSelectSymbol(sig.symbol)}
                  style={{
                    cursor: onSelectSymbol ? 'pointer' : 'default',
                    borderRadius: 14,
                    border: sig.conviction_tier === 'A+' ? '1px solid rgba(245, 158, 11, 0.5)' : '1px solid rgba(59, 130, 246, 0.35)',
                    background: 'var(--bg-card, #151922)',
                    padding: 13,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <strong style={{ fontSize: 15 }}>{sig.symbol}</strong>
                      <span style={{ fontSize: 11, fontWeight: 800, padding: '2px 6px', borderRadius: 6, background: sig.conviction_tier === 'A+' ? 'rgba(245,158,11,0.2)' : 'rgba(16,185,129,0.16)', color: sig.conviction_tier === 'A+' ? '#fbbf24' : '#34d399' }}>
                        {sig.conviction_tier || 'A'} Tier
                      </span>
                    </div>
                    <span style={{ fontSize: 12.5, fontWeight: 900, color: Number(sig.current_pnl_net_pct) >= 0 ? '#34d399' : '#fb7185' }}>
                      {Number(sig.current_pnl_net_pct) >= 0 ? '+' : ''}{fmt(sig.current_pnl_net_pct, 2, '%')} net
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: '#94a3b8' }}>
                    Entry: Rs.{fmt(sig.entry_price, 0)} ({sig.entry_date}) · Now: Rs.{fmt(sig.current_price, 0)} · Peak: Rs.{fmt(sig.peak_price, 0)}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 11 }}>
                    <span style={{ padding: '2px 7px', borderRadius: 6, background: 'rgba(255,255,255,0.06)', color: '#cbd5e1' }}>
                      Held: {sig.sessions_held ?? 0}d {Number(sig.sessions_held || 0) < 3 ? '(T+2 Lock)' : '(Tradable)'}
                    </span>
                    {sig.beRatchetArmed && (
                      <span style={{ padding: '2px 7px', borderRadius: 6, background: 'rgba(16,185,129,0.18)', color: '#6ee7b7', fontWeight: 700 }}>
                        BE Ratchet Armed (+1.5%)
                      </span>
                    )}
                    {sig.trailArmed && (
                      <span style={{ padding: '2px 7px', borderRadius: 6, background: 'rgba(245,158,11,0.18)', color: '#fcd34d', fontWeight: 700 }}>
                        Trail Armed (-{fmt(sig.trail_drop_pct || 4.5, 1, '%')})
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {closedSignals.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: '#e2e8f0' }}>Closed Empirical Dot Trades</div>
              {closedSignals.slice(0, 15).map((cl) => (
                <div key={cl.id} style={{
                  padding: '9px 12px',
                  borderRadius: 10,
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid rgba(255,255,255,0.07)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                  fontSize: 12,
                }}>
                  <span><strong>{cl.symbol}</strong> ({cl.entry_date} → {cl.exit_date}) · {cl.status}</span>
                  <span style={{ fontWeight: 800, color: Number(cl.current_pnl_net_pct) >= 0 ? '#34d399' : '#fb7185' }}>
                    {Number(cl.current_pnl_net_pct) >= 0 ? '+' : ''}{fmt(cl.current_pnl_net_pct, 2, '%')} net
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : filterMode === 'ssd20d' ? (
        ssdMomentumTop10.length === 0 ? (
          <div style={{
            padding: 24,
            borderRadius: 14,
            background: 'var(--bg-card, #151922)',
            border: '1px solid rgba(255,255,255,0.08)',
            textAlign: 'center',
            color: 'var(--text-muted, #94a3b8)',
            fontSize: 13,
          }}>
            No liquid non-circuit equities currently qualify for the S_SD 20d Momentum Top-10 track.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{
              padding: '10px 14px',
              borderRadius: 12,
              background: 'rgba(16, 185, 129, 0.08)',
              border: '1px solid rgba(16, 185, 129, 0.25)',
              fontSize: 12,
              color: '#cbd5e1',
            }}>
              <strong style={{ color: '#34d399' }}>5-Year Verified Clean S_SD 20d Momentum Track (#9):</strong> Excludes Dots AVOID, Distribution &amp; Trap Spikes while ranking liquid (&ge; Rs. 20L/day), non-circuit-locked equities by RS &amp; Price proximity to 60d highs + clean 10d broker accumulation + institutional ticket size + sector tailwind, minus churn &amp; crowding (+40.72% Blind OOS, 1.23 Sharpe). Execution: <strong>T+1 Open</strong> (+1.8% gap cap), <strong>T+2 Demat lock</strong>, <strong>20-session hold</strong>. Active Macro Slots: <strong>{fgMaxSsd}</strong>.
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 12 }}>
              {ssdMomentumTop10.map((item) => {
                const comp = item.components || {};
                const tp = item.tradePlan || {};
                const ltpNum = Number(item.ltp || 0);
                const ssdSlotCap = fgMaxSsd > 0 ? Math.max(10000, Math.round(activeDeployedNpr / fgMaxSsd)) : 0;
                const kitta = ltpNum > 0 && ssdSlotCap > 0 ? Math.max(10, Math.floor(ssdSlotCap / ltpNum / 10) * 10) : 0;
                const withinGate = fgMaxSsd > 0 && Number(item.rank || 99) <= fgMaxSsd;

                return (
                  <div
                    key={item.symbol}
                    onClick={() => onSelectSymbol && onSelectSymbol(item.symbol)}
                    style={{
                      cursor: onSelectSymbol ? 'pointer' : 'default',
                      borderRadius: 16,
                      border: withinGate ? '1px solid rgba(16, 185, 129, 0.45)' : '1px solid rgba(148, 163, 184, 0.22)',
                      background: 'var(--bg-card, #151922)',
                      padding: 14,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                      opacity: withinGate ? 1 : 0.72,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 12, fontWeight: 900, padding: '2px 6px', borderRadius: 6, background: 'rgba(16,185,129,0.18)', color: '#34d399' }}>
                            #{item.rank}
                          </span>
                          <span style={{ fontSize: 16, fontWeight: 900, color: 'var(--text-primary, #f8fafc)' }}>
                            {item.symbol}
                          </span>
                          <span style={{ fontSize: 11.5, color: 'var(--text-muted, #94a3b8)' }}>
                            Rs. {fmt(item.ltp, 1)}
                          </span>
                          {onSelectSymbol && <ArrowUpRight size={14} color="#60a5fa" />}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-muted, #94a3b8)' }}>
                          {item.sector || 'Equity'} · Avg Turn: Rs. {fmt(Number(item.avgTurnover20 || 0) / 100000, 1, 'L')}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: 13, fontWeight: 900, color: '#34d399' }}>
                          S_SD: {fmt(item.ssdPct, 1, '%')}
                        </div>
                        <div style={{ fontSize: 11, color: '#94a3b8' }}>
                          Dots: {item.stance} ({item.dotScore ?? 0})
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, fontSize: 11.5 }}>
                      <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                        <div style={{ color: '#64748b' }}>RS vs 60dH</div>
                        <div style={{ fontWeight: 800, color: '#34d399' }}>{fmt(Number(comp.rsDist60dHigh || 0) * 100, 1, '%')}</div>
                      </div>
                      <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                        <div style={{ color: '#64748b' }}>Px vs 60dH</div>
                        <div style={{ fontWeight: 800, color: '#e2e8f0' }}>{fmt(Number(comp.distFrom60dHigh || 0) * 100, 1, '%')}</div>
                      </div>
                      <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                        <div style={{ color: '#64748b' }}>10d Clean</div>
                        <div style={{ fontWeight: 800, color: Number(comp.cleanAccum10d) > 0 ? '#34d399' : '#e2e8f0' }}>
                          {fmt(Number(comp.cleanAccum10d || 0) * 100, 1, '%')}
                        </div>
                      </div>
                      <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                        <div style={{ color: '#64748b' }}>Ticket Z</div>
                        <div style={{ fontWeight: 800, color: Number(comp.ticketSize5dZ) > 0 ? '#34d399' : '#e2e8f0' }}>
                          {fmt(comp.ticketSize5dZ, 2, 'σ')}
                        </div>
                      </div>
                      <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                        <div style={{ color: '#64748b' }}>5d Churn</div>
                        <div style={{ fontWeight: 800, color: Number(comp.brokerOverlap5d) <= 0.25 ? '#34d399' : '#fbbf24' }}>
                          {fmt(Number(comp.brokerOverlap5d || 0) * 100, 1, '%')}
                        </div>
                      </div>
                      <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                        <div style={{ color: '#64748b' }}>10d Sector</div>
                        <div style={{ fontWeight: 800, color: Number(comp.sectorRet10d) >= 0 ? '#34d399' : '#fb7185' }}>
                          {fmt(Number(comp.sectorRet10d || 0) * 100, 1, '%')}
                        </div>
                      </div>
                    </div>

                    <div style={{
                      borderTop: '1px solid rgba(255,255,255,0.07)',
                      paddingTop: 8,
                      display: 'flex',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 6,
                      fontSize: 11.5,
                      color: '#94a3b8',
                    }}>
                      <span>Gap Cap (+1.8%): <strong style={{ color: '#e2e8f0' }}>Rs. {fmt(tp.gapCapPrice, 1)}</strong></span>
                      <span>Hold: <strong style={{ color: '#60a5fa' }}>20d (T+2 Lock)</strong></span>
                      {kitta > 0
                        ? <span>Lot: <strong style={{ color: '#34d399' }}>{kitta} kitta</strong></span>
                        : <span style={{ color: '#fb7185' }}>Gated ({fgLabel})</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )
      ) : activeRows.length === 0 ? (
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
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 12 }}>
          {activeRows.map((row) => {
            const isAPlus = row.convictionTier === 'A+';
            const isStrong = row.stance === 'STRONG_BUY';
            const isExit = row.stance === 'EXIT_DISTRIBUTION';
            const border = isAPlus
              ? 'rgba(245, 158, 11, 0.55)'
              : isStrong
              ? 'rgba(16, 185, 129, 0.4)'
              : isExit
              ? 'rgba(244, 63, 94, 0.4)'
              : 'rgba(59, 130, 246, 0.35)';
            const badgeColor = isAPlus ? '#fbbf24' : isStrong ? '#34d399' : isExit ? '#fb7185' : '#60a5fa';
            const broker = row.broker || {};
            const price = row.price || {};
            const plan = row.tradePlan || {};
            const ltpNum = Number(row.ltp || 0);
            const dipLimitPx = Number(plan.dipLimitPrice || (ltpNum > 0 ? +(ltpNum * 0.985).toFixed(2) : 0));
            const isTierBSsd85 = row.stance === 'BUY_SETUP' && Number(row.ssd?.ssdPct || 0) >= 85;
            const suggestedKitta = (ltpNum > 0 && perStockBudget > 0) ? Math.max(10, Math.floor(perStockBudget / ltpNum / 10) * 10) : 0;
            const sectorOverCap = filterMode === 'actionable' && (sectorCounts[String(row.sector || 'Other')] || 0) > 2;

            return (
              <div
                key={row.symbol}
                onClick={() => onSelectSymbol && onSelectSymbol(row.symbol)}
                style={{
                  cursor: onSelectSymbol ? 'pointer' : 'default',
                  borderRadius: 16,
                  border: `1px solid ${border}`,
                  background: isAPlus
                    ? 'linear-gradient(135deg, rgba(245, 158, 11, 0.08) 0%, var(--bg-card, #151922) 100%)'
                    : 'var(--bg-card, #151922)',
                  padding: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 16, fontWeight: 900, color: 'var(--text-primary, #f8fafc)' }}>
                        {row.symbol}
                      </span>
                      {isAPlus && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, fontWeight: 900, padding: '2px 6px', borderRadius: 6, background: 'rgba(245,158,11,0.22)', color: '#fbbf24' }}>
                          <Award size={11} /> A+ TIER
                        </span>
                      )}
                      {isTierBSsd85 && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, fontWeight: 900, padding: '2px 6px', borderRadius: 6, background: 'rgba(16,185,129,0.22)', color: '#34d399' }}>
                          #8 S_SD ≥85% · 72% OOS
                        </span>
                      )}
                      {row.isStealthRadar && !isAPlus && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, fontWeight: 800, padding: '2px 6px', borderRadius: 6, background: 'rgba(139,92,246,0.22)', color: '#ddd6fe' }}>
                          STEALTH H2
                        </span>
                      )}
                      {row.isTrapSpike && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, fontWeight: 800, padding: '2px 6px', borderRadius: 6, background: 'rgba(244,63,94,0.22)', color: '#fda4af' }}>
                          TRAP SPIKE
                        </span>
                      )}
                      <span style={{ fontSize: 11.5, color: 'var(--text-muted, #94a3b8)' }}>
                        Rs. {fmt(row.ltp, 0)}
                      </span>
                      {onSelectSymbol && <ArrowUpRight size={14} color="#60a5fa" />}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted, #94a3b8)' }}>
                      {row.sector || 'Equity'}
                      {sectorOverCap && <span style={{ color: '#fbbf24', marginLeft: 6 }}>(Cap: max 2/sector)</span>}
                    </div>
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 12, fontWeight: 900, color: badgeColor }}>
                      {row.stance}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary, #cbd5e1)' }}>
                      Dot Score: <strong>{row.dotScore ?? 0}/100</strong>
                      {row.ssd && Number.isFinite(Number(row.ssd.ssdPct)) && (
                        <span style={{ marginLeft: 6, color: Number(row.ssd.ssdPct) >= 70 ? '#34d399' : '#fbbf24', fontWeight: 700 }}>
                          · S_SD {fmt(row.ssd.ssdPct, 0, '%')}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Pattern & Regime-Proof Pills */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                  {Array.isArray(row.matchedPatterns) && row.matchedPatterns.map((p: string) => (
                    <span key={p} style={{
                      fontSize: 11,
                      fontWeight: 700,
                      padding: '2px 7px',
                      borderRadius: 6,
                      background: (p === 'A_PLUS_VCP_CORE' || p === 'D5_RESILIENT_LEADER')
                        ? 'rgba(245,158,11,0.2)'
                        : p === 'H2_REPEAT_WHALE'
                        ? 'rgba(139,92,246,0.2)'
                        : 'rgba(16, 185, 129, 0.14)',
                      color: (p === 'A_PLUS_VCP_CORE' || p === 'D5_RESILIENT_LEADER')
                        ? '#fcd34d'
                        : p === 'H2_REPEAT_WHALE'
                        ? '#ddd6fe'
                        : '#6ee7b7',
                    }}>
                      {p} · {fmt(row.historicalWinRatePct, 1, '%')} win
                    </span>
                  ))}
                  {broker.supplyVacuum && (
                    <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 6, background: 'rgba(139,92,246,0.18)', color: '#c4b5fd' }}>
                      Supply Vacuum {fmt(broker.buyerSellerHhiRatio, 1, 'x')}
                    </span>
                  )}
                  {row.preBookClose?.isPreBookCloseWindow && (
                    <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 6, background: 'rgba(59,130,246,0.18)', color: '#93c5fd' }}>
                      Pre-BookClose ({row.preBookClose.daysToExpectedBookClose}d)
                    </span>
                  )}
                  {Number(row.repeatDefyCount || 0) >= 2 && (
                    <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 6, background: 'rgba(16,185,129,0.12)', color: '#a7f3d0' }}>
                      Repeat Defier ({row.repeatDefyCount}×)
                    </span>
                  )}
                  {row.earningsBadge === 'STRONG_EARNINGS' && (
                    <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 6, background: 'rgba(34,197,94,0.14)', color: '#86efac' }}>
                      Strong EPS/ROE
                    </span>
                  )}
                  {row.earningsBadge === 'FUNDAMENTALS_STALE' && (
                    <span
                      title={row.fundamentalsFreshness?.label || 'Fundamentals quarter is stale'}
                      style={{ fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 6, background: 'rgba(245,158,11,0.16)', color: '#fcd34d' }}
                    >
                      Stale Fundamentals ({row.fundamentalsFreshness?.fiscalQuarter || 'Old Qtr'})
                    </span>
                  )}
                  {row.brokerFlip?.flipped && (
                    <span
                      title={row.brokerFlip.warning}
                      style={{ fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 6, background: 'rgba(244,63,94,0.18)', color: '#fda4af' }}
                    >
                      Defender #{row.brokerFlip.brokerId} Flipped Sell
                    </span>
                  )}
                  {row.swapParity?.isOverParityTrap && (
                    <span
                      title={row.swapParity.warning}
                      style={{ fontSize: 11, fontWeight: 700, padding: '2px 7px', borderRadius: 6, background: 'rgba(239,68,68,0.2)', color: '#fca5a5' }}
                    >
                      +{row.swapParity.premiumPct.toFixed(0)}% vs Swap Parity
                    </span>
                  )}
                </div>

                {/* Exit Warning / Trap / Rotation Reason */}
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
                {row.isTrapSpike && (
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
                    <span>
                      Unbacked +{fmt(price.dayRetPct, 1, '%')} spike (1d Top-3: {fmt(broker.bcr3Net1Pct, 1, '%')} · Churn: {fmt(broker.crossRatio1Pct, 1, '%')})
                    </span>
                  </div>
                )}

                {/* Metrics Grid */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, fontSize: 11.5 }}>
                  <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                    <div style={{ color: 'var(--text-muted, #64748b)' }}>3d Flow · Churn</div>
                    <div style={{ fontWeight: 800, color: Number(broker.bcr3Net3Pct) >= 3 && Number(broker.crossRatio3Pct) <= 22 ? '#34d399' : '#e2e8f0' }}>
                      {Number(broker.bcr3Net3Pct) > 0 ? '+' : ''}{fmt(broker.bcr3Net3Pct, 1, '%')} · {fmt(broker.crossRatio3Pct, 0, '%')}
                    </div>
                  </div>
                  <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                    <div style={{ color: 'var(--text-muted, #64748b)' }}>S/B3 · Rpt5</div>
                    <div style={{ fontWeight: 800, color: Number(broker.sbRatio3) >= 1.25 || Number(broker.repeatTop1Count5) >= 2 ? '#34d399' : '#e2e8f0' }}>
                      {fmt(broker.sbRatio3, 2, 'x')} · {Number.isFinite(Number(broker.repeatTop1Count5)) ? broker.repeatTop1Count5 : 0}d
                    </div>
                  </div>
                  <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                    <div style={{ color: 'var(--text-muted, #64748b)' }}>Whale Ret</div>
                    <div style={{ fontWeight: 800 }}>{fmt(broker.whaleRetentionPct, 0, '%')}</div>
                  </div>
                  <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                    <div style={{ color: 'var(--text-muted, #64748b)' }}>Decouple · Coil</div>
                    <div style={{ fontWeight: 800, color: Number(price.decoupleRatePct) >= 20 ? '#34d399' : '#e2e8f0' }}>
                      {fmt(price.decoupleRatePct, 0, '%')} · {fmt(price.range10Pct, 1, '%')}
                    </div>
                  </div>
                  <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                    <div style={{ color: 'var(--text-muted, #64748b)' }}>VCP Coil</div>
                    <div style={{ fontWeight: 800, color: price.isVcpDryUp ? '#34d399' : '#e2e8f0' }}>
                      {price.isVcpDryUp ? 'YES' : 'No'} ({fmt(price.volDryUpRatio, 2, 'x')})
                    </div>
                  </div>
                  <div style={{ padding: '5px 7px', borderRadius: 8, background: 'rgba(255,255,255,0.03)' }}>
                    <div style={{ color: 'var(--text-muted, #64748b)' }}>40d Net · HHI</div>
                    <div style={{ fontWeight: 800 }}>
                      {Number(broker.bcr3Net40Pct) > 0 ? '+' : ''}{fmt(broker.bcr3Net40Pct, 0, '%')} · {fmt(broker.buyerSellerHhiRatio, 1, 'x')}
                    </div>
                  </div>
                </div>

                {/* Adaptive Trade Plan & Position Size Footer */}
                {!isExit && Number(plan.entryPrice) > 0 && (
                  <div style={{
                    borderTop: '1px solid rgba(255,255,255,0.07)',
                    paddingTop: 8,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    fontSize: 11.5,
                    color: 'var(--text-secondary, #cbd5e1)',
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                      <span>Target: <strong style={{ color: '#34d399' }}>Rs.{fmt(plan.targetPrice, 0)}</strong></span>
                      <span>
                        {plan.useBreakevenRatchet
                          ? <>BE Lock: <strong style={{ color: '#fbbf24' }}>Rs.{fmt(plan.breakevenArmPrice, 0)}→{fmt(plan.breakevenStopPrice, 0)}</strong></>
                          : <>Trail: <strong style={{ color: '#fbbf24' }}>Rs.{fmt(plan.trailArmPrice, 0)}</strong></>}
                      </span>
                      <span>Stop: <strong style={{ color: '#fb7185' }}>Rs.{fmt(plan.stopLossPrice, 0)}</strong></span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, fontSize: 11, color: '#94a3b8' }}>
                      {dipLimitPx > 0 && (
                        <span style={{ color: '#6ee7b7' }}>Dip Limit (-1.5%): <strong>Rs.{fmt(dipLimitPx, 1)}</strong></span>
                      )}
                      <span>Chase Cap (+4%): <strong>Rs.{fmt(plan.chaseCapPrice, 0)}</strong></span>
                      {fgExposure <= 0
                        ? <span style={{ color: '#fb7185', fontWeight: 700 }}>Cash Gate (0%)</span>
                        : (suggestedKitta > 0 && <span>Lot Size ({Math.round(fgExposure * 100)}%): <strong style={{ color: '#93c5fd' }}>{suggestedKitta} kitta</strong></span>)}
                    </div>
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
