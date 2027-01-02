import React, { useEffect, useState, useCallback } from 'react';
import { Crosshair, RefreshCw, ShieldCheck, Search, AlertTriangle, CheckCircle2, XCircle } from 'lucide-react';
import { fetchAlphaSniperPicks, fetchAlphaSymbolScan } from '../utils/servicesApi';
import { computeRiskPositionSize } from '../utils/stockDecisionChecklist';
import LoadingShimmerBar from './LoadingShimmerBar';

interface Props {
  onSelectStock?: (stock: any) => void;
  stocks?: any[];
}

export default function AlphaSniperService({ onSelectStock, stocks = [] }: Props) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [scanInput, setScanInput] = useState<string>('');
  const [scanResult, setScanResult] = useState<any>(null);
  const [scanning, setScanning] = useState<boolean>(false);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const res = await fetchAlphaSniperPicks(force);
      if (res) setData(res);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(false); }, [load]);

  const handleScan = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const sym = scanInput.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!sym) return;
    setScanning(true);
    try {
      const res = await fetchAlphaSymbolScan(sym, false);
      setScanResult(res);
    } finally {
      setScanning(false);
    }
  };

  const handleOpenStock = (sym: string) => {
    if (!onSelectStock || !sym) return;
    const found = stocks.find((s) => String(s?.symbol || '').toUpperCase() === sym.toUpperCase());
    onSelectStock(found || { symbol: sym.toUpperCase() });
  };

  const openBroker = (e: React.MouseEvent, id: number | string) => {
    e.stopPropagation();
    const bid = parseInt(String(id || '').replace(/^0+/, ''), 10);
    if (!bid) return;
    window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'broker-favourites', brokerId: bid } }));
  };

  const primary = data?.primaryPick || null;
  const runnerUp = data?.runnerUpWatch || null;
  const watches = data?.defensiveWatches || [];
  const tr = data?.trackRecord || null;

  return (
    <div className="w-full space-y-3 text-slate-100">
      {/* Header & Regime Proof Strip */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3 sm:p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base sm:text-lg font-black text-white flex flex-wrap items-center gap-2">
              <Crosshair className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Alpha Sniper · 15D SM13 Low-Sample Sleeve (@Drabyashreebot Sync)</span>
              {data?.asOfDate && (
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 whitespace-nowrap shrink-0">
                  {data.asOfDate}
                </span>
              )}
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 whitespace-nowrap shrink-0">
                LOW-SAMPLE SLEEVE (N=43)
              </span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Active: <strong>Track 3 · 15D Value Fortress SM13</strong> (4Y Audit: <strong>62.8% WR, N=43</strong> · OOS 64.3% WR, N=28 · static fundamentals caveat) guarded by <strong>Broker Churn &lt;35%</strong>.{' '}
              <span className="text-rose-300/90">Track 2 (Quiet Alpha: -40.2% 4Y) &amp; Track 1 (-3.7% 4Y) disabled.</span>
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

        {data && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className={`px-2.5 py-1 rounded-lg font-bold border ${
              data.regime === 'OVERHEATED_HOLD'
                ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                : data.regime === 'DEFENSIVE_SELECTIVE'
                ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
            }`}>
              {data.regimeLabel}
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 font-mono text-slate-200">
              Breadth: <strong>{data.breadthPct}%</strong> &gt; EMA20
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 font-mono text-emerald-300 flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5" />
              {data.zeroSumVerified ? `Zero-Sum Δ=0 (Cross ${data.selfCrossPct ?? '—'}%)` : 'Zero-Sum Pending'}
            </span>
          </div>
        )}
      </div>

      <LoadingShimmerBar active={loading} />

      {/* Primary Pick Card */}
      {primary ? (
        <div
          onClick={() => handleOpenStock(primary.symbol)}
          className="bg-gradient-to-br from-emerald-950/50 via-slate-900 to-slate-900 border border-emerald-500/40 rounded-xl p-4 space-y-3 cursor-pointer hover:border-emerald-400 transition"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                  🥇 #1 PRIMARY ALPHA PICK
                </span>
                <span className="text-lg font-black text-white">{primary.symbol}</span>
                <span className="text-xs text-slate-400">{primary.sector}</span>
              </div>
              <div className="text-xs text-emerald-300 font-semibold mt-0.5">{primary.trackLabel}</div>
            </div>
            <div className="text-right font-mono">
              <div className="text-lg font-black text-white">Rs. {Number(primary.ltp || 0).toFixed(1)}</div>
              <div className="text-xs text-amber-300 font-bold">Confluence Score: {primary.score}/99</div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono">
            <div className="p-2.5 rounded-lg bg-slate-950/80 border border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase">Entry &amp; Gap Abort</div>
              <div className="font-bold text-white mt-0.5">Rs. {primary.executionPlan?.entryLow}–{primary.executionPlan?.entryHigh}</div>
              <div className="text-[10px] text-rose-300">Abort &gt; Rs. {primary.executionPlan?.gapAbortPrice} (+4%)</div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-950/80 border border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase">T+2 Stop-Loss</div>
              <div className="font-bold text-rose-300 mt-0.5">Rs. {primary.executionPlan?.slPrice}</div>
              <div className="text-[10px] text-slate-400">-{primary.executionPlan?.slPct}% (1.75× ATR)</div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-950/80 border border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase">Targets (T1 / T2)</div>
              <div className="font-bold text-emerald-300 mt-0.5">Rs. {primary.executionPlan?.t1Price} / {primary.executionPlan?.t2Price}</div>
              <div className="text-[10px] text-slate-400">+1.5R / +2.0R</div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-950/80 border border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase">Smart Money &amp; Churn</div>
              <div className="font-bold text-sky-300 mt-0.5">BCR3 {primary.bcr3BuyPct}% · {primary.nbar5d}×</div>
              <div className="flex items-center justify-between gap-1 text-[10px] mt-0.5">
                <button
                  type="button"
                  onClick={(e) => openBroker(e, primary.leadBrokerId)}
                  className="text-amber-300 hover:underline cursor-pointer"
                >
                  Lead #{primary.leadBrokerId} ({primary.leadPersistenceDays}/5d)
                </button>
                {primary.brokerChurnPct != null && (
                  <span className={primary.brokerChurnPct < 35 ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                    Ch {primary.brokerChurnPct}%
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(primary.confluences || []).map((c: string) => (
              <span key={c} className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/15 text-indigo-300 border border-indigo-500/35">
                {c}
              </span>
            ))}
          </div>

          {(() => {
            const s1 = computeRiskPositionSize(primary.ltp, primary.executionPlan?.slPrice, 100000, 1.0);
            const s5 = computeRiskPositionSize(primary.ltp, primary.executionPlan?.slPrice, 500000, 1.0);
            if (!s1 || s1.kitta <= 0) return null;
            return (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-950/90 border border-emerald-500/25 text-[11px] font-mono">
                <span className="text-slate-300 font-sans font-bold">1% Risk Position Size (10-kitta lots):</span>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-emerald-300 font-bold">Rs. 1L → {s1.kitta} kitta (Max Loss Rs. {s1.maxRiskNpr.toLocaleString()})</span>
                  {s5 && s5.kitta > 0 && (
                    <span className="text-sky-300 font-bold">Rs. 5L → {s5.kitta} kitta</span>
                  )}
                </div>
              </div>
            );
          })()}
        </div>
      ) : !loading && (
        <div className="bg-slate-900/90 border border-amber-500/30 rounded-xl p-4 space-y-2">
          <div className="flex items-center gap-2 text-sm font-black text-amber-300">
            <AlertTriangle className="w-4 h-4" />
            {data?.regime === 'OVERHEATED_HOLD'
              ? `Overheated Market Guard Active (${data.breadthPct}% > 50% EMA20) — 0 Aggressive Buys Today`
              : '0 A+ Alpha Sniper Setups Qualified Today — Cash Discipline Protected'}
          </div>
          <p className="text-xs text-slate-400">
            All 9 hard red-flag vetoes (Liquidity ≥ 25L, Lock-In &gt; 30d, RVOL &lt; 1.5×, RSI ≤ 70, Non-Cornered BCR3 28–58%, NBAR ≥ 1.3×, Lead ≥ 3/5d, VWAP [-4%, +2.5%], and Broker Churn &lt; 35%) are strictly enforced.
          </p>
          {watches.length > 0 && (
            <div className="pt-1 space-y-1.5">
              <div className="text-[11px] font-bold text-sky-300 uppercase">Near-Miss Institutional Watches (Click to Inspect):</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {watches.map((w: any) => (
                  <div
                    key={w.symbol}
                    onClick={() => handleOpenStock(w.symbol)}
                    className="p-2.5 rounded-lg bg-slate-950 border border-slate-800 hover:border-sky-500/50 cursor-pointer flex items-center justify-between text-xs"
                  >
                    <div>
                      <div className="font-black text-white">{w.symbol} <span className="text-slate-400 font-normal">({w.sector})</span></div>
                      <div className="text-[10px] text-slate-400">RS {w.rsRating} · BCR3 {w.bcr3BuyPct}% · NBAR {w.nbar5d}× · BBW {w.bbw20Pct}%</div>
                    </div>
                    <div className="text-right font-mono">
                      <div className="font-bold text-white">Rs. {w.ltp}</div>
                      <div className="text-[10px] text-amber-300">Score {w.score}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Runner-Up Watch */}
      {runnerUp && (
        <div
          onClick={() => handleOpenStock(runnerUp.symbol)}
          className="bg-slate-900/90 border border-slate-800 hover:border-sky-500/40 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 cursor-pointer text-xs"
        >
          <div>
            <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 font-bold text-[10px] mr-2">👀 #2 RUNNER-UP WATCH</span>
            <strong className="text-white">{runnerUp.symbol}</strong> ({runnerUp.sector}) — RS {runnerUp.rsRating} · BCR3 {runnerUp.bcr3BuyPct}% · NBAR {runnerUp.nbar5d}×
          </div>
          <div className="font-mono font-bold text-amber-300">Rs. {runnerUp.ltp} · Score {runnerUp.score}/99</div>
        </div>
      )}

      {/* Interactive 22-Feature Symbol Veto Scanner (Mirrors /scan SYMBOL on Telegram) */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-black text-white">🔬 22-Feature Single-Stock Veto Scanner (Mirrors Telegram <code>/scan SYMBOL</code>)</h3>
            <p className="text-[11px] text-slate-400">Check any NEPSE scrip against Track 3 (15D SM13 Low-Sample Sleeve) and all 9 Hard Red-Flag Vetoes (incl. Broker Churn &lt;35%) before buying.</p>
          </div>
          <form onSubmit={handleScan} className="flex items-center gap-1.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                placeholder="e.g. NABIL, GBIME..."
                className="w-40 pl-8 pr-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white uppercase font-mono"
              />
            </div>
            <button
              type="submit"
              disabled={scanning}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white cursor-pointer"
            >
              {scanning ? 'Scanning...' : 'Run Scan'}
            </button>
          </form>
        </div>

        {scanResult && (
          <div data-testid="alpha-scan-result" className="p-3 rounded-lg bg-slate-950 border border-slate-800 space-y-2 text-xs">
            {!scanResult.found ? (
              <div className="text-amber-300">{scanResult.error}</div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => handleOpenStock(scanResult.symbol)} className="font-black text-sm text-white hover:underline cursor-pointer">
                      {scanResult.symbol}
                    </button>
                    <span className="text-slate-400">{scanResult.sector}</span>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                      scanResult.verdict === 'QUALIFIED_SNIPER'
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                        : scanResult.verdict === 'VETOED_RED_FLAG'
                        ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                        : 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                    }`}>
                      {scanResult.verdict}
                    </span>
                  </div>
                  <div className="font-mono text-white font-bold">Rs. {scanResult.ltp} · RS {scanResult.rsRating ?? '—'} · Score {scanResult.score}</div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono text-[11px]">
                  <div>T1 (Graham): <strong className="text-rose-400">DISABLED (-3.7% 4Y)</strong></div>
                  <div>T2 (Quiet): <strong className="text-rose-400">DISABLED (-40.2% 4Y)</strong></div>
                  <div>T3 (15D SM13): <strong className={scanResult.qualifiesTrack3 ? 'text-emerald-400' : 'text-slate-400'}>{scanResult.qualifiesTrack3 ? 'PASS (N=43 Sleeve)' : 'NO'}</strong></div>
                  <div>5D BCR3 / NBAR: <strong className="text-sky-300">{scanResult.bcr3BuyPct ?? '—'}% / {scanResult.nbar5d ?? '—'}×</strong></div>
                  <div>Churn (5D / 15D): <strong className={(scanResult.brokerChurn5dPct ?? 0) < 35 ? 'text-emerald-400' : 'text-rose-400'}>{scanResult.brokerChurn5dPct ?? '—'}% / {scanResult.brokerChurn15dPct ?? '—'}%</strong></div>
                  <div>Graham / EPS: <strong className="text-amber-300">{scanResult.grahamIntrinsic ? `Rs. ${scanResult.grahamIntrinsic}` : '—'} / {scanResult.eps ?? '—'}</strong></div>
                </div>
                {scanResult.failedVetoes?.length > 0 ? (
                  <div className="space-y-1 text-[11px] text-rose-300">
                    {scanResult.failedVetoes.map((v: string) => (
                      <div key={v} className="flex items-center gap-1.5"><XCircle className="w-3.5 h-3.5 shrink-0" /> {v}</div>
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 text-[11px] text-emerald-400 font-semibold">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Passed all 9 Hard Risk Vetoes (incl. Broker Churn &lt;35%)
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Live Track Record Summary Table */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-x-auto">
        <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between text-xs">
          <span className="font-bold text-white">📊 Live Alpha Sniper Dispatch Track Record</span>
          <span className="font-mono text-slate-400">
            Logged: {tr?.total ?? 0} · 10D WR: {tr?.winRate10d != null ? `${tr.winRate10d}%` : '—'}
          </span>
        </div>
        <table className="w-full text-xs text-left">
          <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800">
            <tr>
              <th className="px-3 py-2">Date</th>
              <th className="px-3 py-2">Symbol</th>
              <th className="px-3 py-2">Track</th>
              <th className="px-3 py-2 text-right">Churn</th>
              <th className="px-3 py-2 text-right">Entry</th>
              <th className="px-3 py-2 text-right">10D Net</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {tr?.records?.length > 0 ? tr.records.map((r: any) => (
              <tr key={`${r.dispatchDate}_${r.symbol}`} onClick={() => handleOpenStock(r.symbol)} className="hover:bg-slate-800/50 cursor-pointer">
                <td className="px-3 py-2 font-mono text-slate-400">{r.dispatchDate}</td>
                <td className="px-3 py-2 font-black text-white">{r.symbol}</td>
                <td className="px-3 py-2 text-slate-300">{r.track}</td>
                <td className={`px-3 py-2 text-right font-mono ${r.churnPct != null && r.churnPct >= 35 ? 'text-rose-400' : 'text-emerald-400'}`}>
                  {r.churnPct != null ? `${r.churnPct}%` : '—'}
                </td>
                <td className="px-3 py-2 text-right font-mono text-slate-200">Rs. {r.entryPrice}</td>
                <td className={`px-3 py-2 text-right font-mono font-bold ${(r.net10d ?? r.liveNet ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {r.net10d != null ? `${r.net10d >= 0 ? '+' : ''}${r.net10d}%` : (r.liveNet != null ? `${r.liveNet >= 0 ? '+' : ''}${r.liveNet}% (${r.sessionsElapsed}d)` : '—')}
                </td>
              </tr>
            )) : (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-slate-400">
                  Live EOD picks are automatically logged here after 3:45 PM NPT settlement (use Telegram <code>/best</code> or <code>/trackrecord</code>).
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
