import React, { useEffect, useState } from 'react';
import { TrendingUp, Users, Activity, Sparkles, Lock } from 'lucide-react';
import { fetchTradersZoneMetrics, fetchLockinCalendar } from '../utils/servicesApi';

interface Props {
  symbol?: string;
  onJumpService?: (serviceId: string, opts?: { brokerId?: number | string; symbol?: string }) => void;
}

export default function StockTradersZoneStrip({ symbol, onJumpService }: Props) {
  const sym = String(symbol || '').toUpperCase().trim();
  const [metrics, setMetrics] = useState<any>(null);
  const [lockItem, setLockItem] = useState<any>(null);

  useEffect(() => {
    if (!sym) return;
    let active = true;
    fetchTradersZoneMetrics(false)
      .then((res) => {
        if (active && res?.metrics?.[sym]) {
          setMetrics(res.metrics[sym]);
        } else if (active) {
          setMetrics(null);
        }
      })
      .catch(() => {});

    fetchLockinCalendar('ALL', false)
      .then((res) => {
        if (!active || !Array.isArray(res?.items)) return;
        const hit = res.items.find(
          (x: any) => String(x?.symbol || '').toUpperCase() === sym && !x.isExpired && Number(x.daysRemaining) <= 120
        );
        setLockItem(hit || null);
      })
      .catch(() => {});

    return () => { active = false; };
  }, [sym]);

  if (!metrics && !lockItem) return null;

  const jump = (serviceId: string, extra: { brokerId?: number | string } = {}) => {
    if (onJumpService) {
      onJumpService(serviceId, { ...extra, symbol: sym });
    } else {
      window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId, symbol: sym, ...extra } }));
    }
  };

  const rs = metrics?.rsRating;
  const rsDelta = metrics?.rsDelta5d;
  const mRs = metrics?.mansfieldRsNepse;
  const bcr3 = metrics?.bcr3BuyPct;
  const nbar = metrics?.nbar5d;
  const leadId = metrics?.leadBrokerId;
  const topDiv = metrics?.topDivergence;
  const topFresh = metrics?.topFreshSignal;

  const rsColor =
    rs >= 85 ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' :
    rs >= 70 ? 'bg-sky-500/15 text-sky-300 border-sky-500/40' :
    rs >= 50 ? 'bg-amber-500/15 text-amber-300 border-amber-500/35' :
    'bg-rose-500/15 text-rose-300 border-rose-500/35';

  return (
    <div
      data-testid="stock-traders-zone-strip"
      className="flex flex-wrap items-center gap-1.5 px-2.5 py-2 rounded-xl bg-slate-900/80 border border-slate-800/90 text-[11px]"
    >
      {rs != null && (
        <button
          type="button"
          onClick={() => jump('rs-rating')}
          className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border font-bold cursor-pointer hover:brightness-110 transition ${rsColor}`}
          title="IBD Cross-Sectional RS Rating (1-99) — click to open full leaderboard"
        >
          <TrendingUp className="w-3 h-3" />
          <span>RS {rs}</span>
          {rsDelta != null && rsDelta !== 0 && (
            <span className="opacity-80 font-mono">({rsDelta > 0 ? `+${rsDelta}` : rsDelta})</span>
          )}
          {mRs != null && (
            <span className="hidden sm:inline opacity-75 font-mono">· MRS {mRs >= 0 ? `+${mRs}` : mRs}%</span>
          )}
        </button>
      )}

      {bcr3 != null && (
        <button
          type="button"
          onClick={() => jump(leadId ? 'broker-favourites' : 'players-choices', leadId ? { brokerId: leadId } : {})}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border bg-indigo-500/15 text-indigo-300 border-indigo-500/35 font-bold cursor-pointer hover:brightness-110 transition"
          title="5-Session Cross-Stripped Smart Money Concentration — click to inspect lead broker"
        >
          <Users className="w-3 h-3" />
          <span>BCR3 {bcr3}%</span>
          {nbar != null && <span className="opacity-80 font-mono">· NBAR {nbar}×</span>}
          {leadId != null && <span className="text-amber-300 font-mono">#{leadId}</span>}
        </button>
      )}

      {topDiv && (
        <button
          type="button"
          onClick={() => jump('divergence-signals')}
          className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border font-bold cursor-pointer hover:brightness-110 transition ${
            topDiv.direction === 'BULL'
              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
              : 'bg-rose-500/15 text-rose-300 border-rose-500/35'
          }`}
          title="Ex-Book-Closure Adjusted Divergence — click to open Divergence Scanner"
        >
          <Activity className="w-3 h-3" />
          <span>{topDiv.label}</span>
        </button>
      )}

      {topFresh && (
        <button
          type="button"
          onClick={() => jump('fresh-indicators')}
          className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border font-bold cursor-pointer hover:brightness-110 transition ${
            topFresh.direction === 'BULL'
              ? 'bg-teal-500/15 text-teal-300 border-teal-500/35'
              : 'bg-orange-500/15 text-orange-300 border-orange-500/35'
          }`}
          title="Strict T-1 → T Fresh Indicator Crossover — click to open Fresh Signals"
        >
          <Sparkles className="w-3 h-3" />
          <span>{topFresh.label}</span>
        </button>
      )}

      {lockItem && (
        <button
          type="button"
          onClick={() => jump('mutual-funds-unlock')}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border bg-purple-500/15 text-purple-300 border-purple-500/35 font-bold cursor-pointer hover:brightness-110 transition"
          title={`${lockItem.lockinCategory === 'MUTUAL_FUND_6M' ? 'MF 6M 5% IPO Quota' : 'Promoter 3Y'} Lock-In Expiry: ${lockItem.lockinExpiry}`}
        >
          <Lock className="w-3 h-3" />
          <span>
            {lockItem.lockinCategory === 'MUTUAL_FUND_6M' ? 'MF Unlock' : 'Promoter Unlock'} {lockItem.daysRemaining}d
          </span>
        </button>
      )}

      {metrics?.exCaDetectedOnLatest && (
        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border bg-amber-500/15 text-amber-300 border-amber-500/40 font-bold">
          Ex-CA Adj
        </span>
      )}
    </div>
  );
}
