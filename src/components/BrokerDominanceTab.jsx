import React, { useState, useEffect, useRef } from 'react';
import {
  Crown,
  Scale,
  ListOrdered,
  Calendar,
  TrendingUp,
  TrendingDown,
  AlertTriangle,
  RefreshCw,
  ShieldAlert,
  Lock,
} from 'lucide-react';
import ProGate from './ProGate';
import { useSubscription } from '../context/SubscriptionContext';
import { fetchProBrokerDominance } from '../utils/servicesApi';
import { fetchRealBrokerAnalysis } from '../utils/liveData';
import {
  BROKER_DOMINANCE_TIMEFRAMES,
  computeBrokerDominance,
  resolveDominanceTimeframe,
} from '../utils/brokerDominanceEngine';
import { computeTopBrokerChurnPct } from '../utils/stockDecisionChecklist';

function fmtQty(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '0';
  return Math.round(num).toLocaleString('en-IN');
}

function fmtMoney(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num === 0) return 'Rs. 0';
  const abs = Math.abs(num);
  const sign = num < 0 ? '-' : '';
  if (abs >= 1e7) return `${sign}Rs. ${(abs / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e5) return `${sign}Rs. ${(abs / 1e5).toFixed(2)} L`;
  if (abs >= 1e3) return `${sign}Rs. ${(abs / 1e3).toFixed(1)} K`;
  return `${sign}Rs. ${Math.round(abs).toLocaleString('en-IN')}`;
}

function fmtPrice(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return '—';
  return `Rs. ${num.toFixed(1)}`;
}

function BrokerDominanceContent({ symbol, fallbackBrokerData = null, stockSummary = null }) {
  const { openSubscriptionModal } = useSubscription();
  const [timeframe, setTimeframe] = useState('1W'); // Default to 5D institutional view ('1D' | '3D' | '1W' | '1M')
  const [topN, setTopN] = useState(5); // 5 | 10
  const [metric, setMetric] = useState('netKitta'); // 'netKitta' (default) | 'turnover'
  const [dominance, setDominance] = useState(null);
  const [loading, setLoading] = useState(true);
  const [serverLocked, setServerLocked] = useState(false);
  const reqIdRef = useRef(0);

  const loadDominance = async (tfId = timeframe, forceRefresh = false) => {
    const cleanSym = String(symbol || '').toUpperCase().trim();
    if (!cleanSym) return;
    const seq = ++reqIdRef.current;
    setLoading(true);
    setServerLocked(false);

    try {
      const apiRes = await fetchProBrokerDominance(cleanSym, tfId, { metric: 'netKitta', forceRefresh });
      if (seq !== reqIdRef.current) return;

      if (apiRes && apiRes.gated === true) {
        setServerLocked(true);
        setDominance(null);
        setLoading(false);
        return;
      }

      if (apiRes && apiRes.success && apiRes.data) {
        setDominance(apiRes.data);
        setLoading(false);
        return;
      }
    } catch (_) {}

    // Offline / local fallback for verified Pro clients only
    try {
      const tfObj = resolveDominanceTimeframe(tfId);
      let raw = null;
      if (tfObj.tradingSessions === 1 && fallbackBrokerData && Array.isArray(fallbackBrokerData.brokers) && fallbackBrokerData.brokers.length > 0) {
        raw = fallbackBrokerData;
      } else {
        raw = await fetchRealBrokerAnalysis(cleanSym, tfObj.tradingSessions, { refresh: forceRefresh });
      }
      if (seq !== reqIdRef.current) return;
      const computed = computeBrokerDominance(raw, {
        symbol: cleanSym,
        timeframe: tfId,
        metric: 'netKitta',
        stockSummary,
      });
      setDominance(computed);
    } catch (_) {
      if (seq === reqIdRef.current) setDominance(null);
    } finally {
      if (seq === reqIdRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    loadDominance(timeframe, false);
  }, [symbol, timeframe]);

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
          onClick={() => openSubscriptionModal('1m', 'Broker Dominance')}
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

  const cohortGroup = dominance?.cohorts?.[metric] || dominance?.cohorts?.netKitta || null;
  const activeCohort = cohortGroup ? (topN === 10 ? cohortGroup.top10 : cohortGroup.top5) : null;
  const verdict = activeCohort?.verdict || null;
  const toneColor =
    verdict?.tone === 'bullish'
      ? '#10B981'
      : verdict?.tone === 'bearish'
      ? '#F43F5E'
      : verdict?.tone === 'warning'
      ? '#F59E0B'
      : '#38BDF8';
  const toneBg =
    verdict?.tone === 'bullish'
      ? 'rgba(16, 185, 129, 0.12)'
      : verdict?.tone === 'bearish'
      ? 'rgba(244, 63, 94, 0.12)'
      : verdict?.tone === 'warning'
      ? 'rgba(245, 158, 11, 0.12)'
      : 'rgba(56, 189, 248, 0.12)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Top Control Strip */}
      <div
        style={{
          background: '#121824',
          border: '1px solid rgba(255,255,255,0.08)',
          borderRadius: 14,
          padding: '12px 14px',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div
              style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                background: 'rgba(16, 185, 129, 0.15)',
                border: '1px solid rgba(16, 185, 129, 0.32)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#10B981',
              }}
            >
              <Crown style={{ width: 15, height: 15 }} />
            </div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 900, color: '#F8FAFC' }}>
                Broker Dominance · {symbol}
              </div>
              <div style={{ fontSize: 11.5, color: '#94A3B8' }}>
                Who is controlling {symbol}: Top Buyers vs. Top Sellers ({metric === 'netKitta' ? 'Net Kitta' : 'Gross Turnover'})
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => loadDominance(timeframe, true)}
            disabled={loading}
            style={{
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 8,
              padding: '6px 10px',
              color: '#CBD5E1',
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
            }}
          >
            <RefreshCw style={{ width: 12, height: 12 }} />
            <span>Refresh</span>
          </button>
        </div>

        {/* Timeframe + Cohort + Metric Pickers */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
          {/* 1D | 3D | 1W | 1M */}
          <div style={{ display: 'inline-flex', gap: 4, background: '#0A0F18', padding: 3, borderRadius: 10, border: '1px solid rgba(255,255,255,0.06)' }}>
            {BROKER_DOMINANCE_TIMEFRAMES.map((tf) => {
              const active = timeframe === tf.id;
              return (
                <button
                  key={tf.id}
                  type="button"
                  onClick={() => setTimeframe(tf.id)}
                  style={{
                    padding: '5px 11px',
                    borderRadius: 7,
                    border: 'none',
                    fontSize: 12,
                    fontWeight: 800,
                    cursor: 'pointer',
                    background: active ? '#10B981' : 'transparent',
                    color: active ? '#FFFFFF' : '#94A3B8',
                  }}
                >
                  {tf.label}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {/* Top 5 | Top 10 */}
            <div style={{ display: 'inline-flex', gap: 3, background: '#0A0F18', padding: 3, borderRadius: 10, border: '1px solid rgba(255,255,255,0.06)' }}>
              {[5, 10].map((n) => {
                const active = topN === n;
                return (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setTopN(n)}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 7,
                      border: 'none',
                      fontSize: 11.5,
                      fontWeight: 800,
                      cursor: 'pointer',
                      background: active ? 'rgba(56, 189, 248, 0.2)' : 'transparent',
                      color: active ? '#38BDF8' : '#94A3B8',
                    }}
                  >
                    Top {n}
                  </button>
                );
              })}
            </div>

            {/* Net Kitta (Default) | Turnover */}
            <div style={{ display: 'inline-flex', gap: 3, background: '#0A0F18', padding: 3, borderRadius: 10, border: '1px solid rgba(255,255,255,0.06)' }}>
              {[
                { id: 'netKitta', label: 'Net Kitta' },
                { id: 'turnover', label: 'Turnover (Rs.)' },
              ].map((m) => {
                const active = metric === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMetric(m.id)}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 7,
                      border: 'none',
                      fontSize: 11.5,
                      fontWeight: 800,
                      cursor: 'pointer',
                      background: active ? 'rgba(16, 185, 129, 0.2)' : 'transparent',
                      color: active ? '#34D399' : '#94A3B8',
                    }}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Live Hours Masked Notice */}
      {dominance?.liveNotice && (
        <div
          style={{
            background: 'rgba(245, 158, 11, 0.1)',
            border: '1px solid rgba(245, 158, 11, 0.3)',
            borderRadius: 12,
            padding: '10px 12px',
            fontSize: 12,
            color: '#FCD34D',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <AlertTriangle style={{ width: 15, height: 15, flexShrink: 0 }} />
            <span>{dominance.liveNotice}</span>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            {['3D', '1W', '1M'].map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setTimeframe(tf)}
                style={{
                  background: 'rgba(245, 158, 11, 0.18)',
                  border: '1px solid rgba(245, 158, 11, 0.4)',
                  borderRadius: 6,
                  padding: '2px 8px',
                  color: '#FDE68A',
                  fontSize: 11,
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                Check {tf}
              </button>
            ))}
          </div>
        </div>
      )}

      {loading ? (
        <div
          style={{
            background: '#121824',
            border: '1px solid rgba(255,255,255,0.06)',
            borderRadius: 14,
            padding: 28,
            textAlign: 'center',
            color: '#94A3B8',
            fontSize: 13,
          }}
        >
          Computing {timeframe} Top-{topN} broker dominance for {symbol}...
        </div>
      ) : !dominance || !dominance.supported || !activeCohort ? (
        <div
          style={{
            background: '#121824',
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 14,
            padding: 22,
            textAlign: 'center',
          }}
        >
          <ShieldAlert style={{ width: 24, height: 24, color: '#F59E0B', margin: '0 auto 8px' }} />
          <div style={{ fontSize: 14, fontWeight: 800, color: '#F8FAFC', marginBottom: 6 }}>
            {dominance?.isMaskedLive1D ? 'Live 1D Broker IDs Pending Settlement' : 'Insufficient Dominance Data'}
          </div>
          <div style={{ fontSize: 12.5, color: '#94A3B8', maxWidth: 440, margin: '0 auto 14px', lineHeight: 1.5 }}>
            {dominance?.reason || `No settled broker ledger records available for ${symbol} over ${timeframe}.`}
          </div>
          {timeframe === '1D' && (
            <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
              {['3D', '1W', '1M'].map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  style={{
                    background: 'rgba(16, 185, 129, 0.16)',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                    color: '#34D399',
                    borderRadius: 8,
                    padding: '6px 12px',
                    fontSize: 12,
                    fontWeight: 800,
                    cursor: 'pointer',
                  }}
                >
                  View {tf}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Control Verdict Hero Card */}
          <div
            style={{
              background: 'linear-gradient(135deg, #111926 0%, #0D1420 100%)',
              border: `1px solid ${toneColor}44`,
              borderRadius: 16,
              padding: '16px 16px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
              <div>
                <div style={{ fontSize: 11, fontWeight: 800, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  Control Verdict · {dominance.timeframe?.label || timeframe} ({dominance.sessionMeta?.sessionsCovered || 1} {dominance.sessionMeta?.sessionsCovered === 1 ? 'session' : 'sessions'})
                </div>
                <div style={{ fontSize: 18, fontWeight: 900, color: '#F8FAFC', marginTop: 2 }}>
                  {verdict?.headline || 'Buyer–Seller Balance'}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {(() => {
                  const combined = [
                    ...(activeCohort?.topBuyers || []),
                    ...(activeCohort?.topSellers || []),
                  ];
                  const churnVal = computeTopBrokerChurnPct(combined, topN);
                  if (churnVal == null) return null;
                  const cColor = churnVal >= 45 ? '#FB7185' : churnVal >= 35 ? '#FBBF24' : '#34D399';
                  const cBg = churnVal >= 45 ? 'rgba(244,63,94,0.14)' : churnVal >= 35 ? 'rgba(245,158,11,0.14)' : 'rgba(16,185,129,0.14)';
                  const cLabel = churnVal >= 45 ? 'High Churn' : churnVal >= 35 ? 'Moderate Churn' : 'Clean <35%';
                  return (
                    <span
                      title="Top-broker two-way turnover churn (min(buy,sell)/max(buy,sell)). <35% signals cleaner conviction accumulation."
                      style={{
                        background: cBg,
                        border: `1px solid ${cColor}55`,
                        color: cColor,
                        borderRadius: 999,
                        padding: '4px 10px',
                        fontSize: 11,
                        fontWeight: 800,
                        fontFamily: 'var(--font-mono)',
                      }}
                    >
                      Churn {churnVal}% · {cLabel}
                    </span>
                  );
                })()}
                <span
                  style={{
                    background: toneBg,
                    border: `1px solid ${toneColor}55`,
                    color: toneColor,
                    borderRadius: 999,
                    padding: '4px 11px',
                    fontSize: 11.5,
                    fontWeight: 800,
                  }}
                >
                  {verdict?.badge || 'Balanced'}
                </span>
              </div>
            </div>

            <p style={{ fontSize: 12.5, color: '#CBD5E1', margin: '0 0 14px', lineHeight: 1.5 }}>
              {verdict?.explanation}
            </p>

            {/* Tug-of-War Control Meter */}
            <div style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5, fontWeight: 800, marginBottom: 2, gap: 6 }}>
                <span style={{ color: '#34D399' }}>
                  Top {topN} Buy Conc: {activeCohort.topNBuyPct}%
                </span>
                <span style={{ color: '#FB7185' }}>
                  Top {topN} Sell Conc: {activeCohort.topNSellPct}%
                </span>
              </div>
              <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 6, color: activeCohort.deltaPct >= 0 ? '#34D399' : '#FB7185', fontFamily: 'var(--font-mono)', textAlign: 'center' }}>
                Net Bal: {activeCohort.buyerControlSharePct}% B / {activeCohort.sellerControlSharePct}% S (Edge {activeCohort.deltaPct > 0 ? '+' : ''}{activeCohort.deltaPct}pp)
              </div>
              <div style={{ fontSize: 10.5, color: '#94A3B8', marginBottom: 6 }}>
                Concentration = share held by Top {topN} brokers on each side (NOT total accumulation %). The bar below shows normalized Top-{topN} Flow Balance.
              </div>
              <div
                style={{
                  height: 10,
                  width: '100%',
                  borderRadius: 999,
                  background: 'rgba(244, 63, 94, 0.25)',
                  overflow: 'hidden',
                  display: 'flex',
                }}
              >
                <div
                  style={{
                    width: `${Math.min(100, Math.max(0, activeCohort.buyerControlSharePct))}%`,
                    height: '100%',
                    background: 'linear-gradient(90deg, #059669, #10B981)',
                    transition: 'width 0.3s ease',
                  }}
                />
                <div
                  style={{
                    width: `${Math.min(100, Math.max(0, activeCohort.sellerControlSharePct))}%`,
                    height: '100%',
                    background: 'linear-gradient(90deg, #E11D48, #F43F5E)',
                    transition: 'width 0.3s ease',
                  }}
                />
              </div>
            </div>

            {/* Key Summary Strip */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8 }}>
              <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '8px 10px' }}>
                <div style={{ fontSize: 11, color: '#94A3B8' }}>Top {topN} Buy {metric === 'netKitta' ? 'Net Kitta' : 'Turnover'}</div>
                <div style={{ fontSize: 13.5, fontWeight: 900, color: '#34D399', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                  {metric === 'netKitta' ? `+${fmtQty(activeCohort.topNBuyTotal)}` : fmtMoney(activeCohort.topNBuyTotal)}
                </div>
              </div>
              <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '8px 10px' }}>
                <div style={{ fontSize: 11, color: '#94A3B8' }}>Top {topN} Sell {metric === 'netKitta' ? 'Net Kitta' : 'Turnover'}</div>
                <div style={{ fontSize: 13.5, fontWeight: 900, color: '#FB7185', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                  {metric === 'netKitta' ? `-${fmtQty(activeCohort.topNSellTotal)}` : fmtMoney(activeCohort.topNSellTotal)}
                </div>
              </div>
              <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '8px 10px' }}>
                <div style={{ fontSize: 11, color: '#94A3B8' }}>Avg Buyer Retention</div>
                <div style={{ fontSize: 13.5, fontWeight: 900, color: '#F8FAFC', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                  {activeCohort.avgBuyerRetentionPct}%
                </div>
              </div>
              <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '8px 10px' }}>
                <div style={{ fontSize: 11, color: '#94A3B8' }}>Active Brokers</div>
                <div style={{ fontSize: 13.5, fontWeight: 900, color: '#38BDF8', fontFamily: 'var(--font-mono)', marginTop: 2 }}>
                  {dominance.sessionMeta?.activeBrokers || 0}
                </div>
              </div>
            </div>
          </div>

          {/* Side-by-Side Top-N Buyers vs Top-N Sellers */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}>
            {/* Top Buyers Column */}
            <div
              style={{
                background: '#121824',
                border: '1px solid rgba(16, 185, 129, 0.22)',
                borderRadius: 14,
                padding: 14,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 900, color: '#34D399' }}>
                  <TrendingUp style={{ width: 15, height: 15 }} />
                  <span>Top {topN} Buyers</span>
                </div>
                <span style={{ fontSize: 11, color: '#94A3B8', fontWeight: 700 }}>
                  {metric === 'netKitta' ? 'Net Kitta Share' : 'Buy Turnover Share'}
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(activeCohort.topBuyers || []).map((b) => (
                  <div
                    key={`buy-${b.id}`}
                    style={{
                      background: 'rgba(16, 185, 129, 0.05)',
                      border: '1px solid rgba(16, 185, 129, 0.14)',
                      borderRadius: 10,
                      padding: '8px 10px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                        <span
                          style={{
                            width: 20,
                            height: 20,
                            borderRadius: 6,
                            background: 'rgba(16, 185, 129, 0.2)',
                            color: '#34D399',
                            fontSize: 11,
                            fontWeight: 900,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          {b.rank}
                        </span>
                        <span style={{ fontSize: 12.5, fontWeight: 800, color: '#F8FAFC', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          #{b.id} {b.name?.replace(/\s*\(#\d+\)\s*$/, '')}
                        </span>
                      </div>
                      <span style={{ fontSize: 12.5, fontWeight: 900, color: '#34D399', fontFamily: 'var(--font-mono)', flexShrink: 0 }}>
                        {metric === 'netKitta' ? `+${fmtQty(b.netQty)}` : fmtMoney(b.amount)}
                      </span>
                    </div>

                    {/* Share bar */}
                    <div style={{ height: 4, background: 'rgba(255,255,255,0.06)', borderRadius: 4, margin: '6px 0 5px', overflow: 'hidden' }}>
                      <div style={{ width: `${Math.min(100, b.sharePct)}%`, height: '100%', background: '#10B981', borderRadius: 4 }} />
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#94A3B8' }}>
                      <span>Share: <strong style={{ color: '#E2E8F0' }}>{b.sharePct}%</strong> · Avg: {fmtPrice(b.avgRate)}</span>
                      <span>
                        Ret: <strong style={{ color: b.retentionPct >= 60 ? '#34D399' : '#F59E0B' }}>{b.retentionPct}%</strong>
                        {b.isTwoWayOverlap ? ' · 2-Way' : ''}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Top Sellers Column */}
            <div
              style={{
                background: '#121824',
                border: '1px solid rgba(244, 63, 94, 0.22)',
                borderRadius: 14,
                padding: 14,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 900, color: '#FB7185' }}>
                  <TrendingDown style={{ width: 15, height: 15 }} />
                  <span>Top {topN} Sellers</span>
                </div>
                <span style={{ fontSize: 11, color: '#94A3B8', fontWeight: 700 }}>
                  {metric === 'netKitta' ? 'Net Kitta Share' : 'Sell Turnover Share'}
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(activeCohort.topSellers || []).map((b) => (
                  <div
                    key={`sell-${b.id}`}
                    style={{
                      background: 'rgba(244, 63, 94, 0.05)',
                      border: '1px solid rgba(244, 63, 94, 0.14)',
                      borderRadius: 10,
                      padding: '8px 10px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                        <span
                          style={{
                            width: 20,
                            height: 20,
                            borderRadius: 6,
                            background: 'rgba(244, 63, 94, 0.2)',
                            color: '#FB7185',
                            fontSize: 11,
                            fontWeight: 900,
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          {b.rank}
                        </span>
                        <span style={{ fontSize: 12.5, fontWeight: 800, color: '#F8FAFC', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          #{b.id} {b.name?.replace(/\s*\(#\d+\)\s*$/, '')}
                        </span>
                      </div>
                      <span style={{ fontSize: 12.5, fontWeight: 900, color: '#FB7185', fontFamily: 'var(--font-mono)', flexShrink: 0 }}>
                        {metric === 'netKitta' ? `-${fmtQty(b.absNetQty ?? Math.abs(b.netQty))}` : fmtMoney(b.amount)}
                      </span>
                    </div>

                    {/* Share bar */}
                    <div style={{ height: 4, background: 'rgba(255,255,255,0.06)', borderRadius: 4, margin: '6px 0 5px', overflow: 'hidden' }}>
                      <div style={{ width: `${Math.min(100, b.sharePct)}%`, height: '100%', background: '#F43F5E', borderRadius: 4 }} />
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#94A3B8' }}>
                      <span>Share: <strong style={{ color: '#E2E8F0' }}>{b.sharePct}%</strong> · Avg: {fmtPrice(b.avgRate)}</span>
                      <span>
                        Offload: <strong style={{ color: '#FB7185' }}>{b.offloadPct ?? 0}%</strong>
                        {b.isTwoWayOverlap ? ' · 2-Way' : ''}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {dominance.sessionMeta?.fromDate && (
            <div style={{ fontSize: 11.5, color: '#64748B', textAlign: 'right' }}>
              Window: {dominance.sessionMeta.fromDate} → {dominance.sessionMeta.toDate} · Total Vol: {fmtQty(dominance.sessionMeta.totalVolume)} shares ({fmtMoney(dominance.sessionMeta.totalTurnover)})
            </div>
          )}
          <div style={{ fontSize: 11, color: '#64748B', borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: 8, textAlign: 'center' }}>
            Quantitative broker telemetry for educational research only — not SEBON-licensed investment advice.
          </div>
        </>
      )}
    </div>
  );
}

export default function BrokerDominanceTab({ symbol = '', brokerData = null, stockSummary = null }) {
  return (
    <ProGate
      variant="spotlight"
      featureName="Broker Dominance"
      description="Find out who is really moving this stock."
      heroIcon={Crown}
      requiredPlan="1m"
      ctaLabel="Unlock"
      bullets={[
        { icon: Scale, text: 'See if top buyers or top sellers are in control' },
        { icon: ListOrdered, text: 'The Top 5 or Top 10 brokers on each side (Net Kitta)' },
        { icon: Calendar, text: 'Check 1 day, 3 days, 1 week or 1 month' },
      ]}
    >
      <BrokerDominanceContent
        symbol={symbol}
        fallbackBrokerData={brokerData}
        stockSummary={stockSummary}
      />
    </ProGate>
  );
}
