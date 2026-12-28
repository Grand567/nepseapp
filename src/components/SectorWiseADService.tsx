import React, { useEffect, useState } from 'react';
import { Layers, TrendingUp, TrendingDown, RefreshCw, Activity } from 'lucide-react';
import { fetchSectorAD } from '../utils/servicesApi';

interface SectorADRow {
  sector: string;
  adl?: number;
  valueFlow?: number;
  normalizedADL?: number;
  normalizedValueFlow?: number;
  strength?: number | string;
  totalVolume?: number;
  totalVol?: number;
  totalTurnover?: number;
  advances?: number;
  declines?: number;
  unchanged?: number;
  signal?: string;
  status?: string;
  stocks?: string[];
}

function fmtTurnover(amt: number) {
  const n = Math.abs(Number(amt) || 0);
  if (n >= 1e7) return `Rs. ${(n / 1e7).toFixed(2)} Cr`;
  if (n >= 1e5) return `Rs. ${(n / 1e5).toFixed(1)} L`;
  return `Rs. ${Math.round(n).toLocaleString('en-IN')}`;
}

export default function SectorWiseADService({
  onSelectStock,
}: {
  onSelectStock?: (stock: any) => void;
}) {
  const [rows, setRows] = useState<SectorADRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchSectorAD();
      const list = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
      setRows(list);
    } catch (err: any) {
      setError(err?.message || 'Unable to load Sector-Wise Accumulation/Distribution.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  return (
    <div className="space-y-4 text-slate-200">
      <div className="rounded-2xl border border-emerald-500/25 bg-[#101724] p-4 flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <Layers className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-black text-white">Sector-Wise Accumulation / Distribution</h2>
            <p className="text-xs text-slate-400">
              Pure-equity, circuit-adjusted Daily (1-Session) Turnover-Weighted Sector CLV &amp; breadth across every NEPSE sector
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={loadData}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-white/10"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-white/10 bg-[#101724] p-8 text-center text-xs text-slate-400">
          Loading live NEPSE sector A/D telemetry...
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-950/20 p-6 text-center text-xs text-rose-300">
          {error}
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-[#101724] p-8 text-center text-xs text-slate-400">
          No sector A/D records available for the current session.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {rows.map((sec) => {
            const normVal = Number(sec.normalizedValueFlow ?? sec.normalizedADL ?? 0);
            const flowPct = +(normVal * 100).toFixed(1);
            const vol = Number(sec.totalVolume ?? sec.totalVol ?? 0);
            const turnover = Number(sec.totalTurnover ?? 0);
            const adv = Number(sec.advances || 0);
            const dec = Number(sec.declines || 0);
            const unch = Number(sec.unchanged || 0);
            const total = Math.max(1, adv + dec + unch);
            const advPct = Math.round((adv / total) * 100);
            const isAcc = normVal > 0.12;
            const isDist = normVal < -0.12;
            const label = sec.signal || sec.status || (isAcc ? 'Accumulation' : isDist ? 'Distribution' : 'Neutral');

            return (
              <div
                key={sec.sector}
                className="rounded-2xl border border-white/10 bg-[#111827] p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-black text-white">{sec.sector}</div>
                    <div className="text-[11px] text-slate-400">
                      {adv} Adv · {dec} Dec · {unch} Flat · {turnover > 0 ? fmtTurnover(turnover) : `Vol ${Math.round(vol).toLocaleString('en-IN')}`}
                    </div>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-extrabold border ${
                      isAcc
                        ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                        : isDist
                        ? 'bg-rose-500/15 border-rose-500/35 text-rose-300'
                        : 'bg-slate-800 border-slate-700 text-slate-300'
                    }`}
                  >
                    {isAcc ? <TrendingUp className="w-3 h-3" /> : isDist ? <TrendingDown className="w-3 h-3" /> : <Activity className="w-3 h-3" />}
                    <span>{label}</span>
                  </span>
                </div>

                {/* Advance / Decline Breadth + Normalized Money Flow */}
                <div>
                  <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                    <span>Breadth: <strong className="text-emerald-400">{advPct}% Advancing</strong></span>
                    <span className="font-mono font-bold" style={{ color: flowPct > 0 ? '#34D399' : flowPct < 0 ? '#FB7185' : '#94A3B8' }}>
                      Flow Intensity: {flowPct > 0 ? '+' : ''}{flowPct}%
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-rose-500/25 overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 rounded-full"
                      style={{ width: `${advPct}%` }}
                    />
                  </div>
                </div>

                {Array.isArray(sec.stocks) && sec.stocks.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {sec.stocks.slice(0, 8).map((sym) => (
                      <button
                        key={sym}
                        type="button"
                        onClick={() => onSelectStock?.({ symbol: sym })}
                        className="rounded-md bg-white/5 hover:bg-emerald-500/20 border border-white/10 px-2 py-0.5 text-[11px] font-mono font-bold text-slate-200"
                      >
                        {sym}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="rounded-xl border border-white/5 bg-slate-900/50 px-3 py-2 text-[10.5px] text-slate-400">
        For educational &amp; informational analysis only — not financial or investment advice. Single-session sector CLV reflects closing price position within the daily High–Low range weighted by equity turnover.
      </div>
    </div>
  );
}
