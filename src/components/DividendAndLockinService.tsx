import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { Award, Lock, RefreshCw, Search, AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';
import { fetchDividendKings, fetchLockinCalendar } from '../utils/servicesApi';
import LoadingShimmerBar from './LoadingShimmerBar';

interface Props {
  initialMode?: 'dividends' | 'mf-unlock';
  onSelectStock?: (stock: any) => void;
  stocks?: any[];
}

export default function DividendAndLockinService({ initialMode = 'dividends', onSelectStock, stocks = [] }: Props) {
  const [mode, setMode] = useState<'dividends' | 'mf-unlock'>(initialMode);
  const [loading, setLoading] = useState<boolean>(true);
  const [divData, setDivData] = useState<any>(null);
  const [lockData, setLockData] = useState<any>(null);
  const [lockFilter, setLockFilter] = useState<'ALL' | 'MUTUAL_FUND_6M' | 'PROMOTER_3Y'>(initialMode === 'mf-unlock' ? 'MUTUAL_FUND_6M' : 'ALL');
  const [query, setQuery] = useState<string>('');
  const [minStreak, setMinStreak] = useState<number>(0);
  const [expandedSym, setExpandedSym] = useState<string | null>(null);

  useEffect(() => {
    setMode(initialMode);
    if (initialMode === 'mf-unlock') setLockFilter('MUTUAL_FUND_6M');
  }, [initialMode]);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    try {
      if (mode === 'dividends') {
        const res = await fetchDividendKings(force);
        if (res) setDivData(res);
      } else {
        const res = await fetchLockinCalendar('ALL', force);
        if (res) setLockData(res);
      }
    } finally {
      setLoading(false);
    }
  }, [mode]);

  useEffect(() => { load(false); }, [load]);

  const filteredKings = useMemo(() => {
    const q = query.trim().toUpperCase();
    return (divData?.kings || []).filter((k: any) => {
      if (minStreak > 0 && (k.consecutiveYearsPaid || 0) < minStreak) return false;
      if (q && !String(k.symbol || '').toUpperCase().includes(q) && !String(k.sector || '').toUpperCase().includes(q)) return false;
      return true;
    });
  }, [divData, minStreak, query]);

  const filteredLocks = useMemo(() => {
    const q = query.trim().toUpperCase();
    return (lockData?.items || []).filter((it: any) => {
      if (lockFilter !== 'ALL' && it.lockinCategory !== lockFilter) return false;
      if (q && !String(it.symbol || '').toUpperCase().includes(q) && !String(it.name || '').toUpperCase().includes(q)) return false;
      return true;
    });
  }, [lockData, lockFilter, query]);

  const handleOpen = (sym: string) => {
    if (!onSelectStock || !sym) return;
    const found = stocks.find(s => String(s?.symbol || '').toUpperCase() === sym.toUpperCase());
    onSelectStock(found || { symbol: sym.toUpperCase() });
  };

  return (
    <div className="w-full space-y-3 text-slate-100">
      <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base sm:text-lg font-black text-white flex items-center gap-2">
              {mode === 'dividends' ? <Award className="w-4 h-4 text-amber-400" /> : <Lock className="w-4 h-4 text-purple-400" />}
              {mode === 'dividends' ? 'NEPSE Dividend Kings (197-Scrip History)' : 'Mutual Fund 6M & Promoter 3Y Unlock Calendar'}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {mode === 'dividends'
                ? 'Ranked by consecutive dividend-paying years, 5Y average Bonus + Cash payout, live cash yield vs 7.5% Bank FD & BFI NRB CAR/NPL guard.'
                : 'SEBON statutory lock-in expiries: 6-Month 5% Mutual Fund IPO Quota Unlocks & 3-Year Promoter Lock-In Supply Cliffs.'}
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
            <button type="button" onClick={() => setMode('dividends')} className={`px-3 py-1 rounded-md text-xs font-bold ${mode === 'dividends' ? 'bg-amber-500 text-slate-950' : 'text-slate-400'}`}>
              👑 Dividend Kings
            </button>
            <button type="button" onClick={() => setMode('mf-unlock')} className={`px-3 py-1 rounded-md text-xs font-bold ${mode === 'mf-unlock' ? 'bg-purple-600 text-white' : 'text-slate-400'}`}>
              🔓 Lock-In Unlocks (MF 6M + Promoter 3Y)
            </button>
          </div>

          {mode === 'dividends' ? (
            <div className="flex items-center gap-1.5">
              {[
                { label: 'All (197)', val: 0 },
                { label: '3Y+ Streak', val: 3 },
                { label: '5Y+ Streak', val: 5 },
              ].map(f => (
                <button
                  key={f.val}
                  type="button"
                  onClick={() => setMinStreak(f.val)}
                  className={`px-2.5 py-1 rounded-md text-xs font-bold border ${
                    minStreak === f.val ? 'bg-amber-500/20 border-amber-500/50 text-amber-300' : 'bg-slate-950 border-slate-800 text-slate-400'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              {[
                { id: 'MUTUAL_FUND_6M', label: `MF 6M Quota (${lockData?.mfCount || 0})` },
                { id: 'PROMOTER_3Y', label: `Promoter 3Y (${lockData?.promoterCount || 0})` },
                { id: 'ALL', label: 'All Unlocks' },
              ].map(f => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setLockFilter(f.id as any)}
                  className={`px-2.5 py-1 rounded-md text-xs font-bold border ${
                    lockFilter === f.id ? 'bg-purple-500/20 border-purple-500/50 text-purple-300' : 'bg-slate-950 border-slate-800 text-slate-400'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}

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

      {mode === 'dividends' ? (
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800">
              <tr>
                <th className="px-3 py-2.5">Symbol</th>
                <th className="px-3 py-2.5 text-center">Streak</th>
                <th className="px-3 py-2.5 text-right">5Y Avg Div (Bonus / Cash)</th>
                <th className="px-3 py-2.5 text-right">Latest FY</th>
                <th className="px-3 py-2.5 text-right">Cash Yield vs FD</th>
                <th className="px-3 py-2.5 text-center">King Score</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {filteredKings.slice(0, 120).map((k: any) => {
                const isExp = expandedSym === k.symbol;
                const hist = Array.isArray(k.history) ? k.history : [];
                return (
                  <React.Fragment key={k.symbol}>
                    <tr onClick={() => handleOpen(k.symbol)} className="hover:bg-slate-800/50 cursor-pointer">
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1.5">
                          {hist.length > 0 && (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); setExpandedSym(isExp ? null : k.symbol); }}
                              className="p-0.5 rounded bg-slate-800 hover:bg-slate-700 text-amber-300"
                              title={isExp ? 'Hide dividend history' : 'Show multi-year dividend history'}
                            >
                              {isExp ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                            </button>
                          )}
                          <div>
                            <div className="font-black text-white">{k.symbol}</div>
                            <div className="text-[10px] text-slate-400">{k.sector} {k.ltp ? `· Rs. ${Number(k.ltp).toFixed(1)}` : ''}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <span className="px-2 py-0.5 rounded-full font-mono font-bold text-[11px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          {k.consecutiveYearsPaid}Y
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono">
                        <div className="font-black text-amber-300">{k.avg5YTotalDivPct}%</div>
                        <div className="text-[10px] text-slate-400">B: {k.avg5YBonusPct}% · C: {k.avg5YCashPct}%</div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono">
                        <div className="text-white font-bold">{k.latestTotalDivPct}% ({k.latestFiscalYear})</div>
                        <div className="text-[10px] text-slate-400">{k.latestBookClosure || '—'}</div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono">
                        {k.cashYieldPct != null ? (
                          <span className={k.beatsFd ? 'text-emerald-400 font-bold' : 'text-slate-300'}>
                            {k.cashYieldPct}% {k.beatsFd ? '★ >FD' : ''}
                          </span>
                        ) : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-center font-mono font-black text-sky-300">{k.kingScore}</td>
                    </tr>
                    {isExp && hist.length > 0 && (
                      <tr className="bg-slate-950/90">
                        <td colSpan={6} className="px-4 py-2.5">
                          <div className="text-[10px] font-bold text-amber-300 uppercase mb-1.5">{k.symbol} Year-by-Year Dividend Track Record ({hist.length} FYs)</div>
                          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-1.5">
                            {hist.map((h: any, hi: number) => (
                              <div key={`${k.symbol}_h_${hi}`} className="p-2 rounded-lg bg-slate-900 border border-slate-800 text-[10px] font-mono">
                                <div className="text-slate-400 font-bold">{h.fiscalYear || h.fy || '—'}</div>
                                <div className="text-amber-300 font-black">{Number(h.totalPct ?? h.total ?? ((Number(h.bonusPct ?? h.bonusShare ?? 0)) + (Number(h.cashPct ?? h.cashDividend ?? 0)))).toFixed(2)}%</div>
                                <div className="text-slate-400">B:{Number(h.bonusPct ?? h.bonusShare ?? 0).toFixed(1)} · C:{Number(h.cashPct ?? h.cashDividend ?? 0).toFixed(1)}</div>
                                {(h.bookClosure || h.book_close_date) && <div className="text-[9px] text-slate-500 mt-0.5">{String(h.bookClosure || h.book_close_date).slice(0, 10)}</div>}
                              </div>
                            ))}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
              {!loading && filteredKings.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400">No dividend kings match your filter.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800">
              <tr>
                <th className="px-3 py-2.5">Symbol &amp; Lock-In Type</th>
                <th className="px-3 py-2.5 text-center">Unlock Date</th>
                <th className="px-3 py-2.5 text-center">Countdown</th>
                <th className="px-3 py-2.5 text-right">Locked Kitta</th>
                <th className="px-3 py-2.5 text-right">Days of 20D Vol</th>
                <th className="px-3 py-2.5 text-center">Supply Risk</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {filteredLocks.map((it: any, idx: number) => (
                <tr key={`${it.symbol}_${it.lockinCategory}_${idx}`} onClick={() => handleOpen(it.symbol)} className="hover:bg-slate-800/50 cursor-pointer">
                  <td className="px-3 py-2.5">
                    <div className="font-black text-white flex items-center gap-1.5">
                      {it.symbol}
                      <span className={`text-[9px] px-1.5 py-0.5 rounded font-bold ${
                        it.lockinCategory === 'MUTUAL_FUND_6M' ? 'bg-purple-500/20 text-purple-300' : 'bg-amber-500/20 text-amber-300'
                      }`}>
                        {it.lockinCategory === 'MUTUAL_FUND_6M' ? 'MF 6M (5%)' : 'PROMOTER 3Y'}
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-400 truncate max-w-[200px]">{it.name}</div>
                  </td>
                  <td className="px-3 py-2.5 text-center font-mono text-slate-200">{it.lockinExpiry || '—'}</td>
                  <td className="px-3 py-2.5 text-center font-mono font-bold">
                    {it.isExpired ? (
                      <span className="text-slate-400">Unlocked</span>
                    ) : (
                      <span className={it.daysRemaining <= 30 ? 'text-rose-400' : it.daysRemaining <= 90 ? 'text-amber-300' : 'text-emerald-400'}>
                        {it.daysRemaining}d left
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-200">
                    {it.lockedKitta ? Number(it.lockedKitta).toLocaleString() : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-sky-300">
                    {it.daysOfAvgVol != null ? `${it.daysOfAvgVol}d vol` : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                      it.riskLevel === 'High' ? 'bg-rose-500/15 text-rose-300 border-rose-500/40' :
                      it.riskLevel === 'Medium' ? 'bg-amber-500/15 text-amber-300 border-amber-500/40' :
                      'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    }`}>
                      {it.status}
                    </span>
                  </td>
                </tr>
              ))}
              {!loading && filteredLocks.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400">No lock-in unlock records match your filter.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex items-center gap-1.5 text-[10px] text-slate-500 px-1">
        <AlertTriangle className="w-3 h-3 shrink-0" />
        <span>Historical dividend payouts &amp; lock-in calendars do not guarantee future performance or distributions — verify official SEBON/NEPSE circulars.</span>
      </div>
    </div>
  );
}
