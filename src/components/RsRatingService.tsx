import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { TrendingUp, RefreshCw, Search, ArrowUpRight } from 'lucide-react';
import { fetchRsRatings } from '../utils/servicesApi';
import LoadingShimmerBar from './LoadingShimmerBar';

interface Props {
  onSelectStock?: (stock: any) => void;
  stocks?: any[];
}

export default function RsRatingService({ onSelectStock, stocks = [] }: Props) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [minRs, setMinRs] = useState<number>(0);
  const [risingOnly, setRisingOnly] = useState<boolean>(false);
  const [sector, setSector] = useState<string>('ALL');
  const [query, setQuery] = useState<string>('');

  const load = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const res = await fetchRsRatings({ minRs: 0 }, force);
      if (res) setData(res);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(false); }, [load]);

  const sectors = useMemo(() => {
    const set = new Set<string>();
    for (const r of (data?.rows || [])) {
      if (r.sector) set.add(r.sector);
    }
    return ['ALL', ...Array.from(set).sort()];
  }, [data]);

  const filtered = useMemo(() => {
    const q = query.trim().toUpperCase();
    return (data?.rows || []).filter((r: any) => {
      if (minRs > 0 && (r.rsRating || 0) < minRs) return false;
      if (risingOnly && (r.rsDelta5d || 0) <= 0) return false;
      if (sector !== 'ALL' && r.sector !== sector) return false;
      if (q && !String(r.symbol || '').toUpperCase().includes(q) && !String(r.sector || '').toUpperCase().includes(q)) return false;
      return true;
    });
  }, [data, minRs, risingOnly, sector, query]);

  const handleOpen = (sym: string) => {
    if (!onSelectStock) return;
    const found = stocks.find(s => String(s?.symbol || '').toUpperCase() === sym.toUpperCase());
    onSelectStock(found || { symbol: sym.toUpperCase() });
  };

  const rsBadgeColor = (rs: number) => {
    if (rs >= 85) return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50';
    if (rs >= 70) return 'bg-sky-500/20 text-sky-300 border-sky-500/50';
    if (rs >= 50) return 'bg-amber-500/20 text-amber-300 border-amber-500/40';
    return 'bg-rose-500/15 text-rose-300 border-rose-500/40';
  };

  return (
    <div className="w-full space-y-3 text-slate-100">
      <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base sm:text-lg font-black text-white flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-emerald-400" />
              IBD Relative Strength Rating (1–99) &amp; Mansfield RS
              {data?.asOfDate && (
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  {data.asOfDate}
                </span>
              )}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Cross-sectional 4-quarter weighted percentile rank (40% 3M + 20% 6M + 20% 9M + 20% 1Y) across {data?.rsRankedCount || '—'} liquid pure NEPSE equities (ex-book-closure adjusted).
            </p>
          </div>
          <button
            type="button"
            onClick={() => load(true)}
            disabled={loading}
            className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {[
            { label: 'All (1–99)', val: 0 },
            { label: 'Minervini Leaders (RS ≥ 70)', val: 70 },
            { label: 'Elite Top Decile (RS ≥ 90)', val: 90 },
          ].map(p => (
            <button
              key={p.val}
              type="button"
              onClick={() => setMinRs(p.val)}
              className={`px-2.5 py-1 rounded-md text-xs font-bold border transition ${
                minRs === p.val
                  ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                  : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
              }`}
            >
              {p.label}
            </button>
          ))}

          <label className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-sky-500/10 border border-sky-500/30 text-xs font-bold text-sky-300 cursor-pointer">
            <input type="checkbox" checked={risingOnly} onChange={(e) => setRisingOnly(e.target.checked)} />
            <ArrowUpRight className="w-3.5 h-3.5" />
            RS Rising (5D Δ &gt; 0)
          </label>

          <select
            value={sector}
            onChange={(e) => setSector(e.target.value)}
            className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-200"
          >
            {sectors.map(s => <option key={s} value={s}>{s === 'ALL' ? 'All Sectors' : s}</option>)}
          </select>

          <div className="relative flex-1 min-w-[130px] max-w-[190px]">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search symbol..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="w-full pl-8 pr-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
            />
          </div>
        </div>
      </div>

      <LoadingShimmerBar active={loading} />

      <div className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-x-auto">
        <table className="w-full text-xs text-left">
          <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800">
            <tr>
              <th className="px-3 py-2.5">Symbol</th>
              <th className="px-3 py-2.5 text-center">RS Rating</th>
              <th className="px-3 py-2.5 text-right">5D Δ</th>
              <th className="px-3 py-2.5 text-right">Mansfield RS</th>
              <th className="px-3 py-2.5 text-right">LTP / 1D</th>
              <th className="px-3 py-2.5 text-right">1M %</th>
              <th className="px-3 py-2.5 text-right">3M %</th>
              <th className="px-3 py-2.5 text-right">1Y %</th>
              <th className="px-3 py-2.5 text-center">Trend</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {filtered.slice(0, 120).map((r: any) => (
              <tr
                key={r.symbol}
                onClick={() => handleOpen(r.symbol)}
                className="hover:bg-slate-800/50 cursor-pointer transition"
              >
                <td className="px-3 py-2.5">
                  <div className="font-black text-white flex items-center gap-1.5">
                    {r.symbol}
                    {r.partialHistory && (
                      <span className="text-[9px] px-1 py-0.5 rounded bg-slate-800 text-slate-400 font-semibold" title="Fewer than 240 trading sessions">IPO</span>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-400">{r.sector}</div>
                </td>
                <td className="px-3 py-2.5 text-center">
                  <span className={`px-2.5 py-0.5 rounded-full font-mono font-black border ${rsBadgeColor(r.rsRating)}`}>
                    {r.rsRating}
                  </span>
                </td>
                <td className="px-3 py-2.5 text-right font-mono font-bold">
                  {r.rsDelta5d == null ? '—' : (
                    <span className={r.rsDelta5d > 0 ? 'text-emerald-400' : r.rsDelta5d < 0 ? 'text-rose-400' : 'text-slate-400'}>
                      {r.rsDelta5d > 0 ? `+${r.rsDelta5d}` : r.rsDelta5d}
                    </span>
                  )}
                </td>
                <td className="px-3 py-2.5 text-right font-mono font-bold">
                  {r.mansfieldRsNepse == null ? '—' : (
                    <span className={r.mansfieldRsNepse >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                      {r.mansfieldRsNepse >= 0 ? '+' : ''}{r.mansfieldRsNepse}%
                    </span>
                  )}
                </td>
                <td className="px-3 py-2.5 text-right font-mono">
                  <div className="text-white font-bold">Rs. {Number(r.ltp || 0).toFixed(1)}</div>
                  <div className={r.pChange >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                    {r.pChange >= 0 ? '+' : ''}{Number(r.pChange || 0).toFixed(2)}%
                  </div>
                </td>
                <td className={`px-3 py-2.5 text-right font-mono ${r.ret1m >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {r.ret1m != null ? `${r.ret1m >= 0 ? '+' : ''}${r.ret1m}%` : '—'}
                </td>
                <td className={`px-3 py-2.5 text-right font-mono ${r.ret3m >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {r.ret3m != null ? `${r.ret3m >= 0 ? '+' : ''}${r.ret3m}%` : '—'}
                </td>
                <td className={`px-3 py-2.5 text-right font-mono ${r.ret1y >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {r.ret1y != null ? `${r.ret1y >= 0 ? '+' : ''}${r.ret1y}%` : '—'}
                </td>
                <td className="px-3 py-2.5 text-center">
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                    r.trendContext === 'UPTREND' ? 'bg-emerald-500/15 text-emerald-300' :
                    r.trendContext === 'DOWNTREND' ? 'bg-rose-500/15 text-rose-300' :
                    'bg-slate-800 text-slate-300'
                  }`}>
                    {r.trendContext}
                  </span>
                </td>
              </tr>
            ))}
            {!loading && filtered.length === 0 && (
              <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-400">No stocks match the selected RS filters.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="text-[10px] text-slate-500 px-1">
        Quantitative relative strength ranking (min 20D avg turnover Rs. 5L) — educational research tool, not investment advice.
      </div>
    </div>
  );
}
