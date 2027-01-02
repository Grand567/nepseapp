import React, { useEffect, useState, useCallback } from 'react';
import { Crown, Users, Zap, RefreshCw, AlertTriangle, ShieldAlert } from 'lucide-react';
import { fetchBrokerFavouritesById, fetchPlayersChoices, fetchCircuitSetup } from '../utils/servicesApi';
import LoadingShimmerBar from './LoadingShimmerBar';

interface Props {
  initialMode?: 'broker-favourites' | 'players-choices' | 'circuit-setup';
  initialBrokerId?: string | number;
  onSelectStock?: (stock: any) => void;
  stocks?: any[];
}

const POPULAR_BROKERS = [
  { id: 58, label: '#58 Naasa Securities' },
  { id: 44, label: '#44 Dynamic Money' },
  { id: 49, label: '#49 Online Securities' },
  { id: 34, label: '#34 Vision Securities' },
  { id: 45, label: '#45 Imperial Securities' },
  { id: 56, label: '#56 Sri Hari Securities' },
  { id: 42, label: '#42 Sani Securities' },
  { id: 57, label: '#57 Aryatara Investment' },
  { id: 38, label: '#38 Dipshikha Dhitopatra' },
  { id: 14, label: '#14 Nepal Stock House' },
  { id: 17, label: '#17 ABC Securities' },
  { id: 32, label: '#32 Premier Securities' },
];

const fmtCr = (n: number | null | undefined) => {
  const v = Number(n || 0);
  if (!Number.isFinite(v) || v === 0) return '—';
  const sign = v < 0 ? '-' : '';
  const abs = Math.abs(v);
  if (abs >= 1e7) return `${sign}Rs. ${(abs / 1e7).toFixed(2)} Cr`;
  if (abs >= 1e5) return `${sign}Rs. ${(abs / 1e5).toFixed(2)} L`;
  return `${sign}Rs. ${Math.round(abs).toLocaleString('en-IN')}`;
};

export default function SmartMoneyPlayersService({ initialMode = 'players-choices', initialBrokerId, onSelectStock, stocks = [] }: Props) {
  const [mode, setMode] = useState<'broker-favourites' | 'players-choices' | 'circuit-setup'>(initialMode);
  const [brokerId, setBrokerId] = useState<string>(initialBrokerId ? String(initialBrokerId) : '58');
  const [sessions, setSessions] = useState<number>(5);
  const [sideTab, setSideTab] = useState<'buy' | 'sell'>('buy');
  const [cleanOnly, setCleanOnly] = useState<boolean>(false);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [data, setData] = useState<any>(null);

  useEffect(() => { setMode(initialMode); }, [initialMode]);
  useEffect(() => {
    if (initialBrokerId != null && String(initialBrokerId).trim() !== '') {
      setBrokerId(String(initialBrokerId).trim());
    }
  }, [initialBrokerId]);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    try {
      if (mode === 'broker-favourites') {
        const res = await fetchBrokerFavouritesById(brokerId, sessions, force);
        setData(res);
      } else if (mode === 'players-choices') {
        const res = await fetchPlayersChoices(sessions, force);
        setData(res);
      } else {
        const res = await fetchCircuitSetup(force);
        setData(res);
      }
    } finally {
      setLoading(false);
    }
  }, [mode, brokerId, sessions]);

  useEffect(() => { load(false); }, [load]);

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
            <h2 className="text-base sm:text-lg font-black text-white flex flex-wrap items-center gap-2">
              {mode === 'broker-favourites' && <Crown className="w-4 h-4 text-amber-400 shrink-0" />}
              {mode === 'players-choices' && <Users className="w-4 h-4 text-emerald-400 shrink-0" />}
              {mode === 'circuit-setup' && <Zap className="w-4 h-4 text-rose-400 shrink-0" />}
              <span>{mode === 'broker-favourites' ? 'Per-Broker Favourites (#1–#101)' :
               mode === 'players-choices' ? 'Players Choices (Multi-Day Institutional Desk)' :
               'NEPSE ±15% Circuit Setup & T+2 Trap Guard'}</span>
              {data?.asOfDate && (
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 whitespace-nowrap shrink-0">
                  {data.asOfDate}
                </span>
              )}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {mode === 'broker-favourites'
                ? 'Select any NEPSE broker (#1–#101) to inspect their cross-stripped net accumulations, VWAP cost basis & active buy days across Mon–Fri sessions.'
                : mode === 'players-choices'
                ? 'Multi-session (5D/15D) top-broker net-buy persistence, cross-stripped BCR3, operator VWAP cushion & low-float cornering risk alerts.'
                : 'Monitors ±15% circuit-locked & approaching scrips with consecutive circuit streaks and T+2 opening-gap trap warnings.'}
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

        {/* Mode Switcher */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex bg-slate-950 p-1 rounded-lg border border-slate-800">
            <button type="button" onClick={() => setMode('players-choices')} className={`px-2.5 py-1 rounded-md text-xs font-bold ${mode === 'players-choices' ? 'bg-emerald-600 text-white' : 'text-slate-400'}`}>
              Players Choices
            </button>
            <button type="button" onClick={() => setMode('broker-favourites')} className={`px-2.5 py-1 rounded-md text-xs font-bold ${mode === 'broker-favourites' ? 'bg-amber-500 text-slate-950' : 'text-slate-400'}`}>
              Broker Favourites
            </button>
            <button type="button" onClick={() => setMode('circuit-setup')} className={`px-2.5 py-1 rounded-md text-xs font-bold ${mode === 'circuit-setup' ? 'bg-rose-600 text-white' : 'text-slate-400'}`}>
              Circuit Setup (±15%)
            </button>
          </div>

          {mode === 'players-choices' && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setCleanOnly(v => !v)}
                className={`px-2.5 py-1 rounded-md text-xs font-bold border transition cursor-pointer ${
                  cleanOnly
                    ? 'bg-emerald-600 border-emerald-400 text-white shadow'
                    : 'bg-slate-950 border-slate-700 text-emerald-300 hover:border-emerald-500/60'
                }`}
                title="Hide high-churn (≥35%) and cornered stocks"
              >
                {cleanOnly ? '✓ Clean Institutional (Churn <35%)' : 'Clean Only (Churn <35%)'}
              </button>
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Filter symbol..."
                className="w-28 sm:w-36 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white placeholder-slate-500"
              />
            </div>
          )}

          {mode !== 'circuit-setup' && (
            <div className="flex items-center gap-1">
              {(mode === 'broker-favourites' ? [5, 22, 66] : [5, 15]).map(s => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSessions(s)}
                  className={`px-2.5 py-1 rounded-md text-xs font-bold border ${
                    sessions === s ? 'bg-indigo-500/20 border-indigo-500/50 text-indigo-300' : 'bg-slate-950 border-slate-800 text-slate-400'
                  }`}
                >
                  {s === 5 ? '1W (5D)' : s === 15 ? '3W (15D)' : s === 22 ? '1M (22D)' : '3M (66D)'}
                </button>
              ))}
            </div>
          )}

          {mode === 'broker-favourites' && (
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={POPULAR_BROKERS.some(b => String(b.id) === brokerId) ? brokerId : ''}
                onChange={(e) => e.target.value && setBrokerId(e.target.value)}
                className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs text-amber-300 font-bold"
              >
                <option value="">Pick Top Broker...</option>
                {POPULAR_BROKERS.map(b => <option key={b.id} value={String(b.id)}>{b.label}</option>)}
              </select>
              <input
                type="number"
                min={1}
                max={101}
                value={brokerId}
                onChange={(e) => setBrokerId(e.target.value)}
                placeholder="Broker # (1-101)"
                className="w-28 px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs font-mono text-white"
              />
              <div className="inline-flex bg-slate-950 p-0.5 rounded-lg border border-slate-800">
                <button type="button" onClick={() => setSideTab('buy')} className={`px-2.5 py-1 rounded text-xs font-bold ${sideTab === 'buy' ? 'bg-emerald-600 text-white' : 'text-slate-400'}`}>Net Buys</button>
                <button type="button" onClick={() => setSideTab('sell')} className={`px-2.5 py-1 rounded text-xs font-bold ${sideTab === 'sell' ? 'bg-rose-600 text-white' : 'text-slate-400'}`}>Net Sells</button>
              </div>
            </div>
          )}
        </div>

        {data?.isLiveBrokerMasked && mode !== 'circuit-setup' && (
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>Live trading hours (11:00–15:00 NPT): NEPSE masks broker IDs. Showing latest settled sessions through {data.asOfDate}.</span>
          </div>
        )}
      </div>

      <LoadingShimmerBar active={loading} />

      {/* View 1: Broker Favourites */}
      {mode === 'broker-favourites' && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-x-auto">
          <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between text-xs">
            <span className="font-bold text-amber-300">
              Broker #{data?.brokerId || brokerId} — {data?.brokerName || 'NEPSE Member'} ({data?.sessionsLoaded || sessions} Mon–Fri sessions)
            </span>
            <span className="text-slate-400 font-mono">{data?.fromDate} → {data?.asOfDate}</span>
          </div>
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800">
              <tr>
                <th className="px-3 py-2.5">Symbol</th>
                <th className="px-3 py-2.5 text-right">Net Kitta</th>
                <th className="px-3 py-2.5 text-right">Net Value</th>
                <th className="px-3 py-2.5 text-right">Broker VWAP</th>
                <th className="px-3 py-2.5 text-right">LTP vs VWAP</th>
                <th className="px-3 py-2.5 text-center">Active Days</th>
                <th className="px-3 py-2.5 text-center">RS</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {(sideTab === 'buy' ? (data?.favourites || []) : (data?.dumps || [])).map((r: any) => (
                <tr key={r.symbol} onClick={() => handleOpen(r.symbol)} className="hover:bg-slate-800/50 cursor-pointer">
                  <td className="px-3 py-2.5">
                    <div className="font-black text-white">{r.symbol}</div>
                    <div className="text-[10px] text-slate-400">{r.sector}</div>
                  </td>
                  <td className={`px-3 py-2.5 text-right font-mono font-bold ${r.netVol >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {r.netVol >= 0 ? '+' : ''}{Number(r.netVol || 0).toLocaleString()}
                  </td>
                  <td className={`px-3 py-2.5 text-right font-mono font-black ${r.netAmt >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                    {fmtCr(r.netAmt)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-200">
                    {r.buyVwap ? `Rs. ${r.buyVwap}` : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    {r.ltpVsVwapPct == null ? '—' : (
                      <span className={r.ltpVsVwapPct <= 3 && r.ltpVsVwapPct >= -4 ? 'text-emerald-400 font-bold' : 'text-amber-300'}>
                        {r.ltpVsVwapPct >= 0 ? '+' : ''}{r.ltpVsVwapPct}%
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-center font-mono text-sky-300">
                    {sideTab === 'buy' ? r.activeBuyDays : r.activeSellDays}/{r.windowSessions}d
                  </td>
                  <td className="px-3 py-2.5 text-center font-mono font-bold text-slate-200">{r.rsRating ?? '—'}</td>
                </tr>
              ))}
              {!loading && ((sideTab === 'buy' ? data?.favourites : data?.dumps) || []).length === 0 && (
                <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-400">No net positions recorded for Broker #{brokerId} in this window.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* View 2: Players Choices */}
      {mode === 'players-choices' && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800">
              <tr>
                <th className="px-3 py-2.5">Symbol</th>
                <th className="px-3 py-2.5">Lead Broker &amp; Persistence</th>
                <th className="px-3 py-2.5 text-right">Net Buy / VWAP</th>
                <th className="px-3 py-2.5 text-right">BCR3 / NBAR / Churn</th>
                <th className="px-3 py-2.5 text-center">Cornering Guard</th>
                <th className="px-3 py-2.5 text-center">Score</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {(data?.choices || [])
                .filter((c: any) => {
                  if (searchTerm.trim() && !String(c.symbol || '').toLowerCase().includes(searchTerm.trim().toLowerCase())) return false;
                  if (cleanOnly) {
                    if (c.corneringRisk === 'HIGH_CORNERING_RISK') return false;
                    if (c.brokerChurnPct != null && Number(c.brokerChurnPct) >= 35) return false;
                  }
                  return true;
                })
                .map((c: any) => (
                <tr key={c.symbol} onClick={() => handleOpen(c.symbol)} className="hover:bg-slate-800/50 cursor-pointer">
                  <td className="px-3 py-2.5">
                    <div className="font-black text-white flex items-center gap-1.5 flex-wrap">
                      {c.symbol}
                      {c.rsRating != null && <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-sky-500/15 text-sky-300">RS {c.rsRating}</span>}
                      {c.eps != null && Number.isFinite(Number(c.eps)) && (
                        <span className={`text-[10px] font-mono px-1.5 py-0.2 rounded ${Number(c.eps) > 0 ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/20 text-rose-300'}`}>
                          EPS {Number(c.eps).toFixed(1)}
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-slate-400">Rs. {Number(c.ltp || 0).toFixed(1)} ({c.pChange >= 0 ? '+' : ''}{c.pChange}%)</div>
                  </td>
                  <td className="px-3 py-2.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setBrokerId(String(c.leadBrokerId));
                        setMode('broker-favourites');
                      }}
                      className="font-bold text-emerald-300 hover:underline text-left cursor-pointer"
                      title={`Inspect Broker #${c.leadBrokerId} Favourites`}
                    >
                      #{c.leadBrokerId} {String(c.leadBrokerName || '').replace(/\s*\(#?\d+\)\s*$/, '')}
                    </button>
                    <div className="text-[10px] text-slate-400">Net buyer {c.leadPersistenceDays}/{c.windowSessions} sessions</div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    <div className="font-bold text-white">{fmtCr(c.leadNetAmt)}</div>
                    <div className="text-[10px] text-slate-400">
                      VWAP {c.leadBuyVwap || '—'} ({c.ltpVsVwapPct != null ? `${c.ltpVsVwapPct >= 0 ? '+' : ''}${c.ltpVsVwapPct}%` : '—'})
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    <div className="text-sky-300 font-bold">{c.bcr3BuyPct}%</div>
                    <div className="text-[10px] text-slate-400">NBAR {c.nbar}×</div>
                    {c.brokerChurnPct != null && (
                      <div className={`text-[10px] font-bold ${
                        c.brokerChurnPct >= 45 ? 'text-rose-400' :
                        c.brokerChurnPct >= 35 ? 'text-amber-300' :
                        'text-emerald-400'
                      }`}>
                        Churn {c.brokerChurnPct}%{c.brokerChurnPct >= 45 ? ' ⚠️' : ''}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    {c.corneringRisk === 'HIGH_CORNERING_RISK' ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-300 border border-rose-500/40 whitespace-nowrap">
                        <ShieldAlert className="w-3 h-3" /> Cornered
                      </span>
                    ) : c.corneringRisk === 'INSTITUTIONAL_CONCENTRATION' ? (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/15 text-sky-300 border border-sky-500/35 whitespace-nowrap">
                        Focused Inst.
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 whitespace-nowrap">
                        Institutional
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-center font-mono font-black text-amber-300">{c.playerScore}</td>
                </tr>
              ))}
              {!loading && (!data?.choices || data.choices.length === 0) && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400">No multi-session persistent institutional setups found.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* View 3: Circuit Setup (±15%) */}
      {mode === 'circuit-setup' && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800">
              <tr>
                <th className="px-3 py-2.5">Symbol</th>
                <th className="px-3 py-2.5 text-right">LTP / %</th>
                <th className="px-3 py-2.5 text-center">Circuit Zone (±{data?.circuitLimitPct || 15}%)</th>
                <th className="px-3 py-2.5 text-center">Streak</th>
                <th className="px-3 py-2.5 text-right">RVOL / Depth Queue</th>
                <th className="px-3 py-2.5 text-center">T+2 Trap Risk</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {(data?.items || []).map((it: any) => (
                <tr key={it.symbol} onClick={() => handleOpen(it.symbol)} className="hover:bg-slate-800/50 cursor-pointer">
                  <td className="px-3 py-2.5">
                    <div className="font-black text-white">{it.symbol}</div>
                    <div className="text-[10px] text-slate-400">{it.sector}</div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    <div className="font-bold text-white">Rs. {Number(it.ltp || 0).toFixed(1)}</div>
                    <div className={it.pChange >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                      {it.pChange >= 0 ? '+' : ''}{it.pChange}%
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                      it.zone.includes('POS') ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' : 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                    }`}>
                      {it.zone.replace(/_/g, ' ')}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-center font-mono font-black text-amber-300">
                    {it.consecutiveCircuitDays > 0 ? `Day ${it.consecutiveCircuitDays}` : 'Near'}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-300">
                    <div>{it.rvol20 != null ? `${it.rvol20}x RVOL` : '—'}</div>
                    <div className="text-[10px] text-slate-400">
                      {it.buyQueueKitta != null || it.sellQueueKitta != null
                        ? `Q: ${Number(it.zone.includes('POS') ? it.buyQueueKitta : it.sellQueueKitta).toLocaleString()} kitta`
                        : 'Depth: live on open'}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      it.t2TrapRisk === 'HIGH_T2_GAP_TRAP' ? 'bg-rose-500/20 text-rose-300' :
                      it.t2TrapRisk === 'MODERATE_LOCK_CHASE' ? 'bg-amber-500/20 text-amber-300' : 'bg-sky-500/15 text-sky-300'
                    }`}>
                      {it.t2TrapRisk.replace(/_/g, ' ')}
                    </span>
                  </td>
                </tr>
              ))}
              {!loading && (!data?.items || data.items.length === 0) && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-400">No scrips locked or approaching ±15% circuits in the latest session.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <div className="text-[10px] text-slate-500 px-1">
        Quantitative NEPSE microstructure analytics — not SEBON-licensed investment advice. Respect T+2 settlement lock on circuit stocks.
      </div>
    </div>
  );
}
