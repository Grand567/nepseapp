import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { Activity, RefreshCw, Sparkles, Search, CheckCircle2 } from 'lucide-react';
import { fetchDivergenceSignals, fetchFreshIndicatorSignals } from '../utils/servicesApi';
import LoadingShimmerBar from './LoadingShimmerBar';

interface Props {
  initialMode?: 'divergences' | 'fresh';
  onSelectStock?: (stock: any) => void;
  stocks?: any[];
}

export default function DivergenceAndFreshSignalsService({ initialMode = 'divergences', onSelectStock, stocks = [] }: Props) {
  const [mode, setMode] = useState<'divergences' | 'fresh'>(initialMode);
  const [loading, setLoading] = useState<boolean>(true);
  const [divData, setDivData] = useState<any>(null);
  const [freshData, setFreshData] = useState<any>(null);
  const [divKind, setDivKind] = useState<string>('ALL');
  const [oscFilter, setOscFilter] = useState<string>('ALL');
  const [freshDir, setFreshDir] = useState<string>('ALL');
  const [volOnly, setVolOnly] = useState<boolean>(false);
  const [query, setQuery] = useState<string>('');

  useEffect(() => { setMode(initialMode); }, [initialMode]);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    try {
      if (mode === 'divergences') {
        const res = await fetchDivergenceSignals({}, force);
        if (res) setDivData(res);
      } else {
        const res = await fetchFreshIndicatorSignals({}, force);
        if (res) setFreshData(res);
      }
    } finally {
      setLoading(false);
    }
  }, [mode]);

  useEffect(() => { load(false); }, [load]);

  const filteredDivs = useMemo(() => {
    const q = query.trim().toUpperCase();
    return (divData?.rows || []).filter((r: any) => {
      if (divKind !== 'ALL' && r.kind !== divKind && r.direction !== divKind) return false;
      if (oscFilter !== 'ALL' && r.oscillator !== oscFilter) return false;
      if (q && !String(r.symbol || '').toUpperCase().includes(q)) return false;
      return true;
    });
  }, [divData, divKind, oscFilter, query]);

  const filteredFresh = useMemo(() => {
    const q = query.trim().toUpperCase();
    return (freshData?.rows || []).filter((r: any) => {
      if (freshDir !== 'ALL' && r.direction !== freshDir) return false;
      if (volOnly && !r.confirmedByVolume) return false;
      if (q && !String(r.symbol || '').toUpperCase().includes(q)) return false;
      return true;
    });
  }, [freshData, freshDir, volOnly, query]);

  const handleOpen = (sym: string) => {
    if (!onSelectStock) return;
    const found = stocks.find(s => String(s?.symbol || '').toUpperCase() === sym.toUpperCase());
    onSelectStock(found || { symbol: sym.toUpperCase() });
  };

  const asOfDate = mode === 'divergences' ? divData?.asOfDate : freshData?.asOfDate;

  return (
    <div className="w-full space-y-3 text-slate-100">
      <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base sm:text-lg font-black text-white flex items-center gap-2">
              {mode === 'divergences' ? <Activity className="w-4 h-4 text-sky-400" /> : <Sparkles className="w-4 h-4 text-emerald-400" />}
              {mode === 'divergences' ? 'RSI / MACD / MFI Divergence Signals' : 'Fresh Indicator Crossovers (Today)'}
              {asOfDate && (
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  {asOfDate}
                </span>
              )}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {mode === 'divergences'
                ? 'Ex-book-closure adjusted pivot divergences across liquid pure NEPSE equities (≥ Rs. 10L avg turnover). Avoids fake bonus-adjustment drops.'
                : 'Strict yesterday (T-1) → today (T) indicator inflections (RSI, MACD, EMA20/SMA50, BB, Stoch) paired with Trend Context & RVOL confirmation.'}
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
          <div className="inline-flex bg-slate-950 p-1 rounded-lg border border-slate-800">
            <button
              type="button"
              onClick={() => setMode('divergences')}
              className={`px-3 py-1 rounded-md text-xs font-bold transition ${mode === 'divergences' ? 'bg-sky-600 text-white' : 'text-slate-400 hover:text-white'}`}
            >
              📐 Divergences
            </button>
            <button
              type="button"
              onClick={() => setMode('fresh')}
              className={`px-3 py-1 rounded-md text-xs font-bold transition ${mode === 'fresh' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'}`}
            >
              ✨ Fresh Crossovers
            </button>
          </div>

          {mode === 'divergences' ? (
            <>
              {[
                { id: 'ALL', label: 'All' },
                { id: 'REGULAR_BULL', label: 'Reg Bull' },
                { id: 'HIDDEN_BULL', label: 'Hidden Bull' },
                { id: 'REGULAR_BEAR', label: 'Reg Bear' },
                { id: 'HIDDEN_BEAR', label: 'Hidden Bear' },
              ].map(k => (
                <button
                  key={k.id}
                  type="button"
                  onClick={() => setDivKind(k.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-bold border ${
                    divKind === k.id ? 'bg-sky-500/20 border-sky-500/50 text-sky-300' : 'bg-slate-950 border-slate-800 text-slate-400'
                  }`}
                >
                  {k.label}
                </button>
              ))}
              <select
                value={oscFilter}
                onChange={(e) => setOscFilter(e.target.value)}
                className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-200"
              >
                <option value="ALL">All Oscillators</option>
                <option value="RSI">RSI (14)</option>
                <option value="MACD">MACD Hist</option>
                <option value="MFI">MFI (14)</option>
              </select>
            </>
          ) : (
            <>
              {['ALL', 'BULL', 'BEAR'].map(d => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setFreshDir(d)}
                  className={`px-2.5 py-1 rounded-md text-xs font-bold border ${
                    freshDir === d ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300' : 'bg-slate-950 border-slate-800 text-slate-400'
                  }`}
                >
                  {d === 'ALL' ? 'All Signals' : d === 'BULL' ? 'Bullish Only' : 'Bearish Only'}
                </button>
              ))}
              <label className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-xs font-bold text-emerald-300 cursor-pointer">
                <input type="checkbox" checked={volOnly} onChange={(e) => setVolOnly(e.target.checked)} />
                <CheckCircle2 className="w-3.5 h-3.5" />
                Volume Confirmed (RVOL ≥ 1.2×)
              </label>
            </>
          )}

          <div className="relative flex-1 min-w-[120px] max-w-[180px]">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Filter symbol..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="w-full pl-8 pr-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
            />
          </div>
        </div>
      </div>

      <LoadingShimmerBar active={loading} />

      {mode === 'divergences' ? (
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800">
              <tr>
                <th className="px-3 py-2.5">Symbol</th>
                <th className="px-3 py-2.5">Divergence Type</th>
                <th className="px-3 py-2.5">Pivot Span (Price → Osc)</th>
                <th className="px-3 py-2.5 text-right">LTP / 1D</th>
                <th className="px-3 py-2.5 text-right">RVOL</th>
                <th className="px-3 py-2.5 text-center">Strength</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {filteredDivs.slice(0, 100).map((r: any, idx: number) => (
                <tr key={`${r.symbol}_${r.oscillator}_${r.kind}_${idx}`} onClick={() => handleOpen(r.symbol)} className="hover:bg-slate-800/50 cursor-pointer">
                  <td className="px-3 py-2.5">
                    <div className="font-black text-white">{r.symbol}</div>
                    <div className="text-[10px] text-slate-400">{r.sector}</div>
                  </td>
                  <td className="px-3 py-2.5">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                      r.direction === 'BULL' ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' : 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                    }`}>
                      {r.label}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11px] text-slate-300">
                    <div>{r.pivot1Date?.slice(5)} ({r.pivot1Price}) → {r.pivot2Date?.slice(5)} ({r.pivot2Price})</div>
                    <div className="text-[10px] text-slate-400">{r.oscillator}: {r.pivot1Osc} → {r.pivot2Osc}</div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    <div className="text-white font-bold">Rs. {Number(r.ltp || 0).toFixed(1)}</div>
                    <div className={r.pChange >= 0 ? 'text-emerald-400' : 'text-rose-400'}>{r.pChange >= 0 ? '+' : ''}{Number(r.pChange || 0).toFixed(2)}%</div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-sky-300">{r.rvol20 != null ? `${r.rvol20}x` : '—'}</td>
                  <td className="px-3 py-2.5 text-center font-mono font-black text-amber-300">{r.strength}</td>
                </tr>
              ))}
              {!loading && filteredDivs.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400">No confirmed divergences match your filters.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800">
              <tr>
                <th className="px-3 py-2.5">Symbol</th>
                <th className="px-3 py-2.5">Fresh Crossover Event</th>
                <th className="px-3 py-2.5 text-right">Prev → Today</th>
                <th className="px-3 py-2.5 text-right">LTP / 1D</th>
                <th className="px-3 py-2.5 text-right">RVOL</th>
                <th className="px-3 py-2.5 text-center">Context</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {filteredFresh.slice(0, 100).map((r: any, idx: number) => (
                <tr key={`${r.symbol}_${r.id}_${idx}`} onClick={() => handleOpen(r.symbol)} className="hover:bg-slate-800/50 cursor-pointer">
                  <td className="px-3 py-2.5">
                    <div className="font-black text-white">{r.symbol}</div>
                    <div className="text-[10px] text-slate-400">{r.sector}</div>
                  </td>
                  <td className="px-3 py-2.5">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                      r.direction === 'BULL' ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' : 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                    }`}>
                      {r.label}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-300">{r.prevVal} → <span className="text-white font-bold">{r.currVal}</span></td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    <div className="text-white font-bold">Rs. {Number(r.ltp || 0).toFixed(1)}</div>
                    <div className={r.pChange >= 0 ? 'text-emerald-400' : 'text-rose-400'}>{r.pChange >= 0 ? '+' : ''}{Number(r.pChange || 0).toFixed(2)}%</div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    <span className={r.confirmedByVolume ? 'text-emerald-400 font-bold' : 'text-slate-400'}>
                      {r.rvol20 != null ? `${r.rvol20}x` : '—'}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      r.trendContext === 'UPTREND' ? 'bg-emerald-500/15 text-emerald-300' :
                      r.trendContext === 'DOWNTREND' ? 'bg-rose-500/15 text-rose-300' : 'bg-slate-800 text-slate-300'
                    }`}>
                      {r.trendContext}
                    </span>
                  </td>
                </tr>
              ))}
              {!loading && filteredFresh.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400">No fresh indicator crossovers match your filters today.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <div className="text-[10px] text-slate-500 px-1">
        Note: Mechanical indicator crossovers work best when combined with Trend Context, Volume Confirmation &amp; Support/Resistance — not standalone buy/sell advice.
      </div>
    </div>
  );
}
