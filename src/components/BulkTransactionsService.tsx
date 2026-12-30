import React, { useEffect, useState, useCallback } from 'react';
import { ShieldCheck, Zap, RefreshCw, AlertTriangle, Search, Filter } from 'lucide-react';
import { fetchBulkTransactions, fetchUnusualTrades } from '../utils/servicesApi';
import LoadingShimmerBar from './LoadingShimmerBar';

interface Props {
  initialMode?: 'bulk' | 'unusual';
  onSelectStock?: (stock: any) => void;
  stocks?: any[];
}

const fmtNpr = (val: number | null | undefined) => {
  const n = Number(val || 0);
  if (!Number.isFinite(n) || n === 0) return '—';
  if (n >= 1e7) return `Rs. ${(n / 1e7).toFixed(2)} Cr`;
  if (n >= 1e5) return `Rs. ${(n / 1e5).toFixed(2)} L`;
  return `Rs. ${Math.round(n).toLocaleString('en-IN')}`;
};

export default function BulkTransactionsService({ initialMode = 'bulk', onSelectStock, stocks = [] }: Props) {
  const [mode, setMode] = useState<'bulk' | 'unusual'>(initialMode);
  const [minAmt, setMinAmt] = useState<number>(2_500_000);
  const [excludeCross, setExcludeCross] = useState<boolean>(true);
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [searchSym, setSearchSym] = useState<string>('');
  const [brokerFilter, setBrokerFilter] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [bulkData, setBulkData] = useState<any>(null);
  const [unusualData, setUnusualData] = useState<any>(null);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      if (mode === 'bulk') {
        const res = await fetchBulkTransactions({
          date: selectedDate,
          minAmt,
          excludeCross,
          symbol: searchSym,
          broker: brokerFilter,
          limit: 150,
        }, force);
        if (!res) throw new Error('Unable to load bulk market transactions.');
        setBulkData(res);
      } else {
        const res = await fetchUnusualTrades({
          date: selectedDate,
          excludeCross,
          minZ: 2.5,
        }, force);
        if (!res) throw new Error('Unable to load unusual trade anomalies.');
        setUnusualData(res);
      }
    } catch (e: any) {
      setError(e?.message || 'Failed to load floorsheet intelligence.');
    } finally {
      setLoading(false);
    }
  }, [mode, selectedDate, minAmt, excludeCross, searchSym, brokerFilter]);

  useEffect(() => {
    const t = setTimeout(() => { load(false); }, 120);
    return () => clearTimeout(t);
  }, [load]);

  const handleOpen = (sym: string) => {
    if (!onSelectStock || !sym) return;
    const found = stocks.find(s => String(s?.symbol || '').toUpperCase() === sym.toUpperCase());
    onSelectStock(found || { symbol: sym.toUpperCase() });
  };

  const openBroker = (e: React.MouseEvent, id: number | string) => {
    e.stopPropagation();
    const bid = parseInt(String(id || '').replace(/^0+/, ''), 10);
    if (!bid) return;
    window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'broker-favourites', brokerId: bid } }));
  };

  const summary = bulkData?.summary;
  const activeDate = mode === 'bulk' ? bulkData?.asOfDate : unusualData?.asOfDate;
  const isMasked = mode === 'bulk' ? bulkData?.isLiveBrokerMasked : unusualData?.isLiveBrokerMasked;
  const filteredAnomalies = (unusualData?.anomalies || []).filter((a: any) =>
    !searchSym.trim() || String(a.symbol || '').toUpperCase().includes(searchSym.trim().toUpperCase())
  );

  return (
    <div className="w-full space-y-3 text-slate-100">
      {/* Header & Mode Switcher */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base sm:text-lg font-black text-white flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-400" />
              {mode === 'bulk' ? 'Bulk Market Transactions' : 'Unusual Trades Anomaly Radar'}
              {activeDate && (
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  Session: {activeDate}
                </span>
              )}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {mode === 'bulk'
                ? 'Tick-level NEPSE institutional block prints with automatic Broker Self-Cross wash detection.'
                : 'Statistical floorsheet anomalies: Ticket Size Z-Score ≥ 2.5σ, ≥5× Avg Print, Closing-15m Surge & 3× Turnover.'}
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

        {/* Mode Toggle */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex bg-slate-950 p-1 rounded-lg border border-slate-800">
            <button
              type="button"
              onClick={() => setMode('bulk')}
              className={`px-3 py-1 rounded-md text-xs font-bold transition ${mode === 'bulk' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'}`}
            >
              🏛️ Bulk Deals
            </button>
            <button
              type="button"
              onClick={() => setMode('unusual')}
              className={`px-3 py-1 rounded-md text-xs font-bold transition ${mode === 'unusual' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'}`}
            >
              ⚡ Unusual Anomalies
            </button>
          </div>

          <label className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs font-bold text-emerald-300 cursor-pointer">
            <input
              type="checkbox"
              checked={excludeCross}
              onChange={(e) => setExcludeCross(e.target.checked)}
            />
            <ShieldCheck className="w-3.5 h-3.5" />
            Hide Self-Cross Transfers
          </label>

          {Array.isArray(bulkData?.availableDates) && bulkData.availableDates.length > 0 && (
            <select
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs font-semibold text-indigo-300"
            >
              <option value="">Latest Settled ({bulkData.asOfDate})</option>
              {bulkData.availableDates.map((d: string) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          )}
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-2">
          {mode === 'bulk' && (
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { label: '≥ 10L', val: 1_000_000 },
                { label: '≥ 25L (Bulk)', val: 2_500_000 },
                { label: '≥ 50L', val: 5_000_000 },
                { label: '≥ 1 Cr (Mega)', val: 10_000_000 },
              ].map(t => (
                <button
                  key={t.val}
                  type="button"
                  onClick={() => setMinAmt(t.val)}
                  className={`px-2.5 py-1 rounded-md text-xs font-bold border transition ${
                    minAmt === t.val
                      ? 'bg-amber-500/20 border-amber-500/60 text-amber-300'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}

          <div className="relative flex-1 min-w-[130px] max-w-[200px]">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Filter Symbol..."
              value={searchSym}
              onChange={(e) => setSearchSym(e.target.value)}
              className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
            />
          </div>

          {mode === 'bulk' && (
            <div className="relative w-28">
              <Filter className="w-3 h-3 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="number"
                placeholder="Broker #"
                value={brokerFilter}
                onChange={(e) => setBrokerFilter(e.target.value)}
                className="w-full pl-7 pr-2 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
              />
            </div>
          )}
        </div>

        {isMasked && (
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>NEPSE hides broker IDs during live 11:00–15:00 NPT trading. Showing latest settled session ({activeDate}).</span>
          </div>
        )}
      </div>

      <LoadingShimmerBar active={loading} />

      {/* Summary Strip for Bulk Deals */}
      {mode === 'bulk' && summary && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
            <div className="text-slate-400">Arm's-Length Blocks</div>
            <div className="text-base font-black text-emerald-400 mt-0.5">{summary.armsLengthCount} prints</div>
            <div className="text-[11px] text-slate-400 font-mono">{fmtNpr(summary.armsLengthAmount)}</div>
          </div>
          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
            <div className="text-slate-400">Self-Cross Filtered</div>
            <div className="text-base font-black text-amber-400 mt-0.5">{summary.selfCrossCount} prints</div>
            <div className="text-[11px] text-slate-400 font-mono">{fmtNpr(summary.selfCrossAmount)} ({summary.selfCrossValuePct}%)</div>
          </div>
          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
            <div className="text-slate-400">Total Bulk Value</div>
            <div className="text-base font-black text-white mt-0.5">{fmtNpr(summary.totalAmount)}</div>
            <div className="text-[11px] text-slate-400">{summary.totalCount} contracts ≥ {fmtNpr(minAmt)}</div>
          </div>
          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
            <div className="text-slate-400">Self-Cross Guard</div>
            <div className="text-base font-black text-sky-400 mt-0.5">{excludeCross ? 'ACTIVE' : 'SHOWING ALL'}</div>
            <div className="text-[11px] text-slate-400">Strips buyer = seller washes</div>
          </div>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">{error}</div>
      )}

      {/* Table: Bulk Deals */}
      {mode === 'bulk' && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800">
              <tr>
                <th className="px-3 py-2.5">Symbol</th>
                <th className="px-3 py-2.5">Buyer → Seller</th>
                <th className="px-3 py-2.5 text-right">Kitta</th>
                <th className="px-3 py-2.5 text-right">Rate</th>
                <th className="px-3 py-2.5 text-right">Value</th>
                <th className="px-3 py-2.5 text-right">% Day Vol</th>
                <th className="px-3 py-2.5 text-center">Flow Type</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {(bulkData?.rows || []).map((r: any) => (
                <tr
                  key={`${r.contractNo}_${r.symbol}`}
                  onClick={() => handleOpen(r.symbol)}
                  className="hover:bg-slate-800/50 cursor-pointer transition"
                >
                  <td className="px-3 py-2.5 font-black text-white">
                    <div>{r.symbol}</div>
                    <div className="text-[10px] font-mono text-slate-500">{r.tradeTime || r.tradeDate}</div>
                  </td>
                  <td className="px-3 py-2.5">
                    <button
                      type="button"
                      onClick={(e) => openBroker(e, r.buyerBroker)}
                      className="font-mono font-bold text-emerald-400 hover:underline cursor-pointer"
                      title={`View Broker #${r.buyerBroker} Favourites`}
                    >
                      #{r.buyerBroker}
                    </button>
                    <span className="text-slate-500 mx-1">→</span>
                    <button
                      type="button"
                      onClick={(e) => openBroker(e, r.sellerBroker)}
                      className="font-mono font-bold text-rose-400 hover:underline cursor-pointer"
                      title={`View Broker #${r.sellerBroker} Favourites`}
                    >
                      #{r.sellerBroker}
                    </button>
                    <div className="text-[10px] text-slate-400 truncate max-w-[160px]">{r.buyerName}</div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-200">{Number(r.kitta || 0).toLocaleString()}</td>
                  <td className="px-3 py-2.5 text-right font-mono text-slate-300">{Number(r.rate || 0).toFixed(1)}</td>
                  <td className="px-3 py-2.5 text-right font-mono font-black text-amber-300">
                    {fmtNpr(r.amount)}
                    {r.ticketMultiple && <div className="text-[10px] text-slate-400">{r.ticketMultiple}× avg</div>}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-sky-300">{r.pctOfDailyVol != null ? `${r.pctOfDailyVol}%` : '—'}</td>
                  <td className="px-3 py-2.5 text-center">
                    {r.isSelfCross ? (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/40">
                        SELF-CROSS
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/40">
                        ARM'S LENGTH
                      </span>
                    )}
                  </td>
                </tr>
              ))}
              {!loading && (!bulkData?.rows || bulkData.rows.length === 0) && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                    No bulk transactions match these filters for this session. Try lowering the threshold to ≥ 10L.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Table: Unusual Anomalies */}
      {mode === 'unusual' && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800">
              <tr>
                <th className="px-3 py-2.5">Symbol</th>
                <th className="px-3 py-2.5 text-right">LTP / %</th>
                <th className="px-3 py-2.5 text-right">Largest Print</th>
                <th className="px-3 py-2.5 text-right">Ticket Z / Mult</th>
                <th className="px-3 py-2.5">Broker Pair</th>
                <th className="px-3 py-2.5">Anomaly Triggers</th>
                <th className="px-3 py-2.5 text-center">Score</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {filteredAnomalies.map((a: any) => (
                <tr
                  key={`${a.symbol}_${a.contractNo}`}
                  onClick={() => handleOpen(a.symbol)}
                  className="hover:bg-slate-800/50 cursor-pointer transition"
                >
                  <td className="px-3 py-2.5 font-black text-white">
                    <div>{a.symbol}</div>
                    <div className="text-[10px] text-slate-400">{a.sector}</div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    <div className="text-white font-bold">Rs. {Number(a.ltp || 0).toFixed(1)}</div>
                    <div className={a.pChange >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                      {a.pChange >= 0 ? '+' : ''}{Number(a.pChange || 0).toFixed(2)}%
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    <div className="font-bold text-amber-300">{fmtNpr(a.printAmount)}</div>
                    <div className="text-[10px] text-slate-400">{Number(a.printKitta || 0).toLocaleString()} kitta ({a.pctOfDailyVol}%)</div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">
                    <div className="font-bold text-sky-300">{a.ticketZScore}σ</div>
                    <div className="text-[10px] text-slate-400">{a.ticketMultiple}× avg</div>
                  </td>
                  <td className="px-3 py-2.5 font-mono">
                    <button
                      type="button"
                      onClick={(e) => openBroker(e, a.buyerBroker)}
                      className="text-emerald-400 font-bold hover:underline cursor-pointer"
                      title={`View Broker #${a.buyerBroker} Favourites`}
                    >
                      #{a.buyerBroker}
                    </button>
                    <span className="text-slate-500 mx-1">→</span>
                    <button
                      type="button"
                      onClick={(e) => openBroker(e, a.sellerBroker)}
                      className="text-rose-400 font-bold hover:underline cursor-pointer"
                      title={`View Broker #${a.sellerBroker} Favourites`}
                    >
                      #{a.sellerBroker}
                    </button>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap gap-1">
                      {(a.flags || []).map((f: string) => (
                        <span key={f} className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                          {f}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    <span className="px-2 py-0.5 rounded-full font-mono font-black text-[11px] bg-amber-500/20 text-amber-300 border border-amber-500/40">
                      {a.anomalyScore}
                    </span>
                  </td>
                </tr>
              ))}
              {!loading && filteredAnomalies.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                    No unusual trade anomalies detected for current filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <div className="text-[10px] text-slate-500 px-1">
        Educational quantitative floorsheet analytics — not SEBON-licensed investment advice.
      </div>
    </div>
  );
}
