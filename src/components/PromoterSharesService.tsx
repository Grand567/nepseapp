import React, { useState, useEffect, useMemo } from 'react';
import { Shield, AlertTriangle, Clock, Search, Lock, Unlock, CheckCircle2, ChevronRight, Layers } from 'lucide-react';
import { loadNepseData } from '../utils/liveData';
import { fetchPromoterShares } from '../utils/servicesApi';
import { isPureNepseEquity } from '../utils/nepseEquityFilter.js';
import { NEPSE_UNIVERSE } from '../data/nepseUniverse';
import { StatCard, InfoBanner, Insight, Spinner } from './ui';

interface PromoterStock {
  symbol: string;
  name: string;
  sector: string;
  ltp: number;
  promoterPct: number | null;
  publicPct: number | null;
  sharesOutstanding: number;
  promoterShares: number;
  publicShares: number;
  lockInStatus: 'Locked' | 'Critical Supply Shock' | 'Expiring Soon' | 'Unlocked';
  lockInExpiryDate: string;
  daysRemaining: number;
  unlockSupplyRatio: number;
  riskLevel: 'Low' | 'Medium' | 'High';
}

export function PromoterSharesService({ onSelectStock }: { onSelectStock?: (stock: any) => void } = {}) {
  const [stocks, setStocks] = useState<PromoterStock[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [selectedFilter, setSelectedFilter] = useState<'all' | 'critical' | 'safe' | 'locked' | 'expiring' | 'high_float'>('all');

  useEffect(() => {
    let isMounted = true;
    const timeoutFallback = new Promise<[any, { stocks: any[] }]>((resolve) => {
      setTimeout(() => resolve([null, { stocks: [] }]), 5000);
    });

    Promise.race([
      Promise.all([
        fetchPromoterShares().catch(() => null),
        loadNepseData().catch(() => ({ stocks: [] }))
      ]),
      timeoutFallback
    ]).then(([apiLockin, { stocks: liveStocks }]) => {
      if (!isMounted) return;
      const lockinMap = new Map<string, any>();
      const lockinList = Array.isArray(apiLockin) ? apiLockin : (Array.isArray(apiLockin?.data) ? apiLockin.data : []);
      lockinList.forEach((item: any) => {
        if (item?.symbol) lockinMap.set(item.symbol.toUpperCase(), item);
      });

      // Combine live stocks with any additional listed securities in the lockin registry
      const symbolSet = new Set<string>();
      const combinedStocks: any[] = [];
      (liveStocks || []).filter(isPureNepseEquity).forEach(s => {
        const sym = (s.symbol || '').toUpperCase();
        if (sym && !symbolSet.has(sym)) {
          symbolSet.add(sym);
          combinedStocks.push(s);
        }
      });
      lockinList.forEach(item => {
        const sym = (item.symbol || '').toUpperCase();
        if (sym && !symbolSet.has(sym)) {
          symbolSet.add(sym);
          const parsedTotal = item.totalShares ? parseInt(String(item.totalShares).replace(/,/g, ''), 10) : NaN;
          combinedStocks.push({
            symbol: sym,
            name: item.name,
            sector: item.sector,
            promoterHolding: item.promoterRatio ?? item.promoter_share_pct,
            ltp: Number(item.ltp || item.close || 0),
            sharesOut: Number.isFinite(parsedTotal) && parsedTotal > 0 ? parsedTotal / 1e6 : 0
          });
        }
      });

      const processed: PromoterStock[] = combinedStocks.map((s) => {
        const sym = (s.symbol || '').toUpperCase();
        const apiItem = lockinMap.get(sym);
        const ltp = Number(s.ltp || s.closePrice || 0);
        const sec = apiItem?.sector || s.sector || 'Others';

        // Authentic promoter holding: prioritize official filing disclosures, then live stock holding (no fabricated 51%/49% defaults)
        let promoterPct: number | null = null;
        const rawPromoter = apiItem?.promoterRatio ?? apiItem?.promoter_share_pct ?? s.promoterHolding ?? s.promoterSharePct ?? s.promoter_share_pct;
        if (rawPromoter != null && rawPromoter !== '' && Number.isFinite(Number(rawPromoter)) && Number(rawPromoter) > 0) {
          promoterPct = Math.min(99, Math.max(1, +Number(rawPromoter).toFixed(1)));
        }

        const publicPct: number | null = promoterPct != null ? +(100 - promoterPct).toFixed(1) : null;

        const parsedApiTotal = apiItem?.totalShares ? parseInt(String(apiItem.totalShares).replace(/,/g, ''), 10) : NaN;
        const rawSharesM = Number(s.sharesOut) > 0
          ? Number(s.sharesOut)
          : (Number.isFinite(parsedApiTotal) && parsedApiTotal > 0
              ? parsedApiTotal / 1e6
              : (Number(s.listedShares) > 0 ? Number(s.listedShares) / 1e6 : 0));
        const totalShares = Number.isFinite(rawSharesM) && rawSharesM > 0 ? Math.round(rawSharesM * 1e6) : 0;
        const promoterShares = promoterPct != null ? Math.round(totalShares * (promoterPct / 100)) : 0;
        const publicShares = promoterPct != null ? (totalShares - promoterShares) : 0;

        // Authentic lock-in tracking from verified filings
        let lockInStatus: 'Locked' | 'Critical Supply Shock' | 'Expiring Soon' | 'Unlocked' = 'Unlocked';
        let daysRemaining = 0;
        let lockInExpiryDate = 'Unlocked';

        const rawExpiry = apiItem?.lockinExpiry || apiItem?.promoter_unlock_date || s.promoter_unlock_date;
        if (apiItem || rawExpiry) {
          lockInExpiryDate = rawExpiry || 'Unlocked';
          const parsedExpiryMs = rawExpiry && rawExpiry !== 'Unlocked' ? Date.parse(String(rawExpiry)) : NaN;
          if (Number.isFinite(parsedExpiryMs)) {
            daysRemaining = Math.ceil((parsedExpiryMs - Date.now()) / (1000 * 60 * 60 * 24));
          } else {
            daysRemaining = Number(apiItem?.daysRemaining || 0);
          }
          if (apiItem?.isExpired || lockInExpiryDate === 'Unlocked' || daysRemaining <= 0) {
            lockInStatus = 'Unlocked';
            daysRemaining = 0;
            lockInExpiryDate = 'Unlocked';
          } else if (daysRemaining <= 60 && daysRemaining > 0) {
            lockInStatus = 'Critical Supply Shock';
          } else if (daysRemaining <= 90 && daysRemaining > 0) {
            lockInStatus = 'Expiring Soon';
          } else if (daysRemaining > 90) {
            lockInStatus = 'Locked';
          } else {
            lockInStatus = 'Unlocked';
            daysRemaining = 0;
          }
        } else {
          // For all seasoned securities without active restriction, honestly display Unlocked
          lockInStatus = 'Unlocked';
          daysRemaining = 0;
          lockInExpiryDate = 'Unlocked';
        }

        const unlockSupplyRatio = Number((promoterShares / Math.max(1, publicShares)).toFixed(1));

        const riskLevel: 'Low' | 'Medium' | 'High' =
          lockInStatus === 'Critical Supply Shock' || lockInStatus === 'Expiring Soon'
            ? 'High'
            : (publicPct != null && publicPct > 45)
            ? 'Medium'
            : 'Low';

        return {
          symbol: sym,
          name: s.companyName || s.name || apiItem?.name || sym,
          sector: sec,
          ltp,
          promoterPct,
          publicPct,
          sharesOutstanding: totalShares,
          promoterShares,
          publicShares,
          lockInStatus,
          lockInExpiryDate,
          daysRemaining,
          unlockSupplyRatio,
          riskLevel,
        };
      });

      // Sort with upcoming expiring and active locks first, followed by high float
      processed.sort((a, b) => {
        if (a.lockInStatus === 'Critical Supply Shock' && b.lockInStatus !== 'Critical Supply Shock') return -1;
        if (b.lockInStatus === 'Critical Supply Shock' && a.lockInStatus !== 'Critical Supply Shock') return 1;
        if (a.lockInStatus === 'Expiring Soon' && b.lockInStatus !== 'Expiring Soon') return -1;
        if (b.lockInStatus === 'Expiring Soon' && a.lockInStatus !== 'Expiring Soon') return 1;
        if (a.lockInStatus === 'Locked' && b.lockInStatus === 'Unlocked') return -1;
        if (b.lockInStatus === 'Locked' && a.lockInStatus === 'Unlocked') return 1;
        if (a.daysRemaining > 0 && b.daysRemaining > 0) return a.daysRemaining - b.daysRemaining;
        return (b.publicPct ?? -1) - (a.publicPct ?? -1);
      });

      setStocks(processed);
      setLoading(false);
    }).catch(() => {
      setLoading(false);
    });
  }, []);

  const filteredStocks = useMemo(() => {
    return stocks.filter((s) => {
      const matchSearch = !search || s.symbol.toLowerCase().includes(search.toLowerCase()) || s.name.toLowerCase().includes(search.toLowerCase());
      if (!matchSearch) return false;
      if (selectedFilter === 'critical') return s.lockInStatus === 'Critical Supply Shock';
      if (selectedFilter === 'safe') return s.lockInStatus === 'Unlocked' || s.lockInStatus === 'Locked';
      if (selectedFilter === 'locked') return s.lockInStatus === 'Locked';
      if (selectedFilter === 'expiring') return s.lockInStatus === 'Expiring Soon' || s.lockInStatus === 'Critical Supply Shock';
      if (selectedFilter === 'high_float') return s.publicPct != null && s.publicPct >= 40;
      return true;
    });
  }, [stocks, search, selectedFilter]);

  const criticalCount = useMemo(() => stocks.filter(s => s.lockInStatus === 'Critical Supply Shock').length, [stocks]);
  const expiringCount = useMemo(() => stocks.filter(s => s.lockInStatus === 'Expiring Soon' || s.lockInStatus === 'Critical Supply Shock').length, [stocks]);
  const avgPromoterHolding = useMemo(() => {
    const valid = stocks.filter(s => s.promoterPct != null && Number.isFinite(s.promoterPct));
    if (!valid.length) return 'N/A';
    return (valid.reduce((acc, s) => acc + Number(s.promoterPct), 0) / valid.length).toFixed(1);
  }, [stocks]);

  if (loading) return <Spinner text="Loading Promoter vs Public Shareholding Board…" />;

  return (
    <div className="w-full max-w-7xl mx-auto px-1 py-1.5 sm:px-4 sm:py-5 space-y-3 sm:space-y-4">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between bg-slate-900/80 p-2.5 sm:p-3.5 rounded-xl sm:rounded-2xl border border-slate-800">
        <div>
          <h3 className="text-base font-bold text-white tracking-wide">Promoter Shares &amp; Lock-In Tracker</h3>
          <p className="text-xs text-slate-400">Promoter vs public holding ratio and 3-year statutory lock-in expiry countdowns.</p>
        </div>
        <div className="relative w-full sm:w-64">
          <Search size={14} className="absolute left-3 top-3 text-slate-400" />
          <input
            type="text"
            placeholder="Search stock symbol…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3.5 py-2 rounded-xl border border-slate-700 bg-slate-950 text-xs text-white placeholder:text-slate-500 outline-none focus:border-blue-500"
          />
        </div>
      </div>

      {/* Metric Cards */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <StatCard label="Avg Promoter Holding" value={avgPromoterHolding === 'N/A' ? 'N/A' : `${avgPromoterHolding}%`} big color="#3b82f6" />
        <StatCard label="Critical Shock (≤60D)" value={criticalCount} subtitle="Severe Supply Flood" color="#ef4444" big />
        <StatCard label="Lock-in Expiring (≤90D)" value={expiringCount} subtitle="Supply Overhang" color="#f59e0b" />
        <StatCard label="Mandatory Hydro Lock-in" value="3 Years" subtitle="SEBON Statutory Rule" />
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {[
          { id: 'all', label: `All Scrips (${stocks.length})` },
          { id: 'critical', label: `Critical Shock ≤60D (${criticalCount})` },
          { id: 'safe', label: 'Safe to Buy (>90D / Unlocked)' },
          { id: 'expiring', label: `Expiring ≤90D (${expiringCount})` },
          { id: 'locked', label: 'Locked Promoters' },
          { id: 'high_float', label: 'High Public Float (>40%)' },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setSelectedFilter(tab.id as any)}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap ${
              selectedFilter === tab.id
                ? 'bg-blue-600 text-white shadow'
                : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {selectedFilter === 'expiring' && (
        <InfoBanner type="warning">
          ⚠️ <strong>Supply Shock Alert:</strong> Stocks with upcoming 3-year lock-in expirations often face significant selling pressure as promoters, directors, and institutional early backers liquidate shares in bulk. Exercise extreme caution.
        </InfoBanner>
      )}

      {/* Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-950/60 shadow-inner">
        <div className="max-h-[540px] overflow-y-auto overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-slate-800 bg-slate-900/95 text-[11px] font-bold uppercase tracking-wider text-slate-400 backdrop-blur">
              <tr>
                <th className="p-2.5 sm:p-3">Symbol</th>
                <th className="p-2.5 sm:p-3 text-center">Lock-In</th>
                <th className="p-2.5 sm:p-3 text-right">LTP</th>
                <th className="p-2.5 sm:p-3">Ratio (Prom / Pub)</th>
                <th className="p-2.5 sm:p-3 text-right hidden sm:table-cell">Promoter %</th>
                <th className="p-2.5 sm:p-3 text-right hidden sm:table-cell">Public %</th>
                <th className="p-2.5 sm:p-3 text-right">Supply Risk</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/40 font-mono">
              {filteredStocks.map((s) => (
                <tr
                  key={s.symbol}
                  onClick={() => onSelectStock?.({
                    symbol: s.symbol,
                    name: s.name,
                    sector: s.sector,
                    ltp: s.ltp,
                    daysToLockInExpiry: s.daysRemaining > 0 ? s.daysRemaining : null,
                    promoterLockInDays: s.daysRemaining > 0 ? s.daysRemaining : null,
                    promoterUnlockDate: s.lockInExpiryDate !== 'Unlocked' ? s.lockInExpiryDate : null,
                    promoterHolding: s.promoterPct,
                  })}
                  className={`transition hover:bg-slate-900/60 ${onSelectStock ? 'cursor-pointer' : ''}`}
                >
                  <td className="p-2.5 sm:p-3">
                    <div className="font-bold text-white text-sm tracking-wide flex items-center gap-1.5">
                      <span>{s.symbol}</span>
                      {s.daysRemaining > 0 && s.daysRemaining <= 45 && (
                        <span className="px-1.5 py-0.5 rounded text-[9px] font-black bg-rose-600/30 text-rose-300 border border-rose-500/50">
                          VETO
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-slate-400 font-sans truncate max-w-[110px] sm:max-w-[170px]">{s.name}</div>
                  </td>
                  <td className="p-2.5 sm:p-3 text-center font-sans whitespace-nowrap">
                    {s.lockInStatus === 'Critical Supply Shock' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-rose-600/30 border border-rose-500/60 px-2 py-0.5 text-[10px] font-black text-rose-300 animate-pulse">
                        <AlertTriangle size={10} /> {s.daysRemaining}d
                      </span>
                    ) : s.lockInStatus === 'Expiring Soon' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/20 px-2 py-0.5 text-[10px] font-bold text-rose-300">
                        <AlertTriangle size={10} /> {s.daysRemaining}d left
                      </span>
                    ) : s.lockInStatus === 'Locked' ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                        <Lock size={10} /> {s.lockInExpiryDate || 'Locked'}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-400">
                        <Unlock size={10} /> Unlocked
                      </span>
                    )}
                  </td>
                  <td className="p-2.5 sm:p-3 text-right font-black text-white whitespace-nowrap">
                    {s.ltp > 0 ? `Rs. ${s.ltp.toLocaleString()}` : '—'}
                  </td>
                  <td className="p-2.5 sm:p-3 min-w-[110px] sm:w-40">
                    {s.promoterPct != null && s.publicPct != null ? (
                      <>
                        <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                          <div
                            className="bg-blue-500 h-full"
                            style={{ width: `${s.promoterPct}%` }}
                            title={`Promoter: ${s.promoterPct}%`}
                          />
                          <div
                            className="bg-emerald-500 h-full"
                            style={{ width: `${s.publicPct}%` }}
                            title={`Public: ${s.publicPct}%`}
                          />
                        </div>
                        <div className="flex justify-between gap-2 text-[9px] text-slate-400 mt-1 font-sans whitespace-nowrap">
                          <span className="text-blue-400">Prom {s.promoterPct}%</span>
                          <span className="text-emerald-400">Pub {s.publicPct}%</span>
                        </div>
                      </>
                    ) : (
                      <div className="text-[10px] text-slate-500 font-sans italic">Disclosure N/A</div>
                    )}
                  </td>
                  <td className="p-2.5 sm:p-3 text-right font-bold text-blue-400 hidden sm:table-cell">
                    {s.promoterPct != null ? `${s.promoterPct}%` : 'N/A'}
                  </td>
                  <td className="p-2.5 sm:p-3 text-right font-bold text-emerald-400 hidden sm:table-cell">
                    {s.publicPct != null ? `${s.publicPct}%` : 'N/A'}
                  </td>
                  <td className="p-2.5 sm:p-3 text-right whitespace-nowrap">
                    <div>
                      <span className={`text-[11px] font-bold ${s.riskLevel === 'High' ? 'text-rose-400' : s.riskLevel === 'Medium' ? 'text-amber-400' : 'text-emerald-400'}`}>
                        {s.riskLevel} Risk
                      </span>
                      {s.unlockSupplyRatio > 0 && s.daysRemaining > 0 && (
                        <div className="text-[9px] text-slate-500 font-sans mt-0.5">
                          {s.unlockSupplyRatio}x Float Flood
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Insight>
        SEBON regulations mandate a 3-year lock-in on promoter shares following an IPO. When this lock-in ends, the tradable supply typically increases by 200–300%, frequently causing institutional distribution ahead of the expiry date.
      </Insight>
    </div>
  );
}
