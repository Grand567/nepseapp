import React, { useEffect, useMemo, useState } from 'react';
import { Scale, Plus, X, Crown, ShieldCheck } from 'lucide-react';
import { loadNepseData } from '../utils/liveData';
import { buildMultiStockComparisonMatrix } from '../utils/portfolioAnalyticsEngine';

export default function MultiStockCompareService({ onSelectStock }: { onSelectStock?: (s: any) => void }) {
  const [stocks, setStocks] = useState<any[]>([]);
  const [selectedSymbols, setSelectedSymbols] = useState<string[]>(['NABIL', 'NICA', 'GBIME']);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    loadNepseData()
      .then(({ stocks: list }) => {
        if (!active) return;
        const clean = Array.isArray(list) ? list : [];
        setStocks(clean);
        // Ensure default picks exist in current market universe
        const available = new Set(clean.map((s: any) => String(s.symbol || '').toUpperCase()));
        setSelectedSymbols((prev) => {
          const valid = prev.filter((sym) => available.has(sym));
          if (valid.length >= 2) return valid;
          return clean.slice(0, 3).map((s: any) => String(s.symbol).toUpperCase());
        });
        setLoading(false);
      })
      .catch(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const selectedStocks = useMemo(() => {
    const map = new Map(stocks.map((s) => [String(s.symbol || '').toUpperCase(), s]));
    return selectedSymbols.map((sym) => map.get(sym)).filter(Boolean);
  }, [stocks, selectedSymbols]);

  const comparison = useMemo(() => buildMultiStockComparisonMatrix(selectedStocks), [selectedStocks]);

  const suggestions = useMemo(() => {
    const q = query.trim().toUpperCase();
    if (!q || selectedSymbols.length >= 4) return [];
    const chosen = new Set(selectedSymbols);
    return stocks
      .filter((s) => {
        const sym = String(s.symbol || '').toUpperCase();
        const name = String(s.name || '').toUpperCase();
        return !chosen.has(sym) && (sym.includes(q) || name.includes(q));
      })
      .slice(0, 6);
  }, [query, stocks, selectedSymbols]);

  const addSymbol = (sym: string) => {
    const clean = sym.toUpperCase();
    if (selectedSymbols.length >= 4 || selectedSymbols.includes(clean)) return;
    setSelectedSymbols([...selectedSymbols, clean]);
    setQuery('');
  };

  const removeSymbol = (sym: string) => {
    setSelectedSymbols(selectedSymbols.filter((s) => s !== sym));
  };

  return (
    <div className="space-y-4 text-slate-200">
      <div className="rounded-2xl border border-sky-500/25 bg-[#101724] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400">
            <Scale className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-black text-white">Multi-Stock Fundamental &amp; Quant Matrix</h2>
            <p className="text-xs text-slate-400">
              Compare 2 to 4 NEPSE equities side-by-side across Valuation, Technical Edge, Broker Flow, and NRB Safety
            </p>
          </div>
        </div>
        <span className="text-[11px] font-bold text-sky-300 bg-sky-500/10 border border-sky-500/30 px-2.5 py-1 rounded-full">
          {selectedSymbols.length} / 4 Selected
        </span>
      </div>

      {/* Selected Symbol Chips + Quick Search */}
      <div className="rounded-2xl border border-white/10 bg-[#111827] p-3.5 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {selectedSymbols.map((sym) => {
            const winEntry = comparison.winCounts.find((w) => w.symbol === sym);
            return (
              <div
                key={sym}
                className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-bold text-white"
              >
                <button type="button" onClick={() => onSelectStock?.(selectedStocks.find((s) => s.symbol === sym) || { symbol: sym })} className="hover:underline">
                  {sym}
                </button>
                {winEntry && winEntry.wins > 0 && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] text-amber-300 font-mono">
                    <Crown className="w-3 h-3" /> {winEntry.wins}
                  </span>
                )}
                <button type="button" onClick={() => removeSymbol(sym)} className="text-slate-400 hover:text-rose-400" aria-label={`Remove ${sym}`}>
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
          {selectedSymbols.length < 4 && (
            <div className="relative flex-1 min-w-[180px]">
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Add stock symbol (e.g. SHIVM, HDL, CHCL)…"
                className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
              />
              {suggestions.length > 0 && (
                <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-xl border border-slate-700 bg-slate-950 shadow-xl overflow-hidden">
                  {suggestions.map((s) => (
                    <button
                      key={s.symbol}
                      type="button"
                      onClick={() => addSymbol(s.symbol)}
                      className="w-full flex items-center justify-between px-3 py-2 text-left text-xs hover:bg-slate-800 text-slate-200"
                    >
                      <span className="font-bold text-white">{s.symbol}</span>
                      <span className="text-[11px] text-slate-400 truncate max-w-[180px]">{s.sector || s.name}</span>
                      <Plus className="w-3.5 h-3.5 text-emerald-400" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Scorecard Matrix */}
      {loading ? (
        <div className="rounded-2xl border border-white/10 bg-[#111827] p-8 text-center text-xs text-slate-400">
          Loading NEPSE equity fundamentals &amp; broker telemetry…
        </div>
      ) : comparison.stocks.length < 2 ? (
        <div className="rounded-2xl border border-white/10 bg-[#111827] p-8 text-center text-xs text-slate-400">
          Select at least 2 NEPSE equities above to generate a side-by-side scorecard.
        </div>
      ) : (
        <div className="rounded-2xl border border-white/10 bg-[#111827] overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/10 bg-slate-900/80">
                <th className="p-3 font-bold text-slate-400 uppercase tracking-wider text-[10.5px]">Metric</th>
                {comparison.stocks.map((s: any) => (
                  <th key={s.symbol} className="p-3 text-right">
                    <button
                      type="button"
                      onClick={() => onSelectStock?.(s)}
                      className="font-black text-sm text-white hover:text-emerald-400 transition"
                    >
                      {s.symbol}
                    </button>
                    <div className="text-[10px] font-normal text-slate-400">{s.sector || 'Equity'}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {comparison.rows.map((row) => (
                <tr key={row.key} className="hover:bg-white/[0.02]">
                  <td className="p-3 font-semibold text-slate-300">{row.label}</td>
                  {row.cells.map((cell) => (
                    <td
                      key={`${row.key}-${cell.symbol}`}
                      className={`p-3 text-right font-mono font-bold ${
                        cell.isBest ? 'text-emerald-300 bg-emerald-500/[0.07]' : 'text-slate-200'
                      }`}
                    >
                      <span className="inline-flex items-center justify-end gap-1">
                        {cell.isBest && <Crown className="w-3 h-3 text-amber-400" />}
                        {cell.display}
                      </span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="rounded-xl border border-white/5 bg-slate-900/50 px-3 py-2 text-[10.5px] text-slate-400 flex items-center gap-1.5">
        <ShieldCheck className="w-3.5 h-3.5 text-sky-400 shrink-0" />
        <span>For educational comparison only — not financial advice. Gold crown indicates best quantitative value among selected peers.</span>
      </div>
    </div>
  );
}
