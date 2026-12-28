import React, { useEffect, useMemo, useState } from 'react';
import { PieChart, CalendarClock, ShieldAlert, TrendingUp, AlertTriangle, IndianRupee } from 'lucide-react';
import { loadNepseData } from '../utils/liveData';
import { computePortfolioTaxXRay } from '../utils/portfolioAnalyticsEngine';

function loadSavedHoldings(): any[] {
  try {
    const keys = ['nepse_portfolio', 'nepse_meroshare_holdings', 'nepse_holdings_v1'];
    for (const k of keys) {
      const raw = localStorage.getItem(k);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
    // Check scoped user holdings keys
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) || '';
      if (k.includes('portfolio_holdings') || k.includes('meroshare_holdings')) {
        const parsed = JSON.parse(localStorage.getItem(k) || '[]');
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    }
  } catch (_) {}
  return [];
}

export default function PortfolioTaxXRayService({
  holdings: externalHoldings,
  marketStocks: externalStocks,
  onSelectStock,
}: {
  holdings?: any[];
  marketStocks?: any[];
  onSelectStock?: (s: any) => void;
}) {
  const [stocks, setStocks] = useState<any[]>(Array.isArray(externalStocks) ? externalStocks : []);
  const [holdings, setHoldings] = useState<any[]>(() =>
    Array.isArray(externalHoldings) && externalHoldings.length > 0 ? externalHoldings : loadSavedHoldings()
  );
  const [purchaseDates, setPurchaseDates] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem('drabyashree_lot_dates_v1') || '{}');
    } catch (_) {
      return {};
    }
  });

  useEffect(() => {
    if (Array.isArray(externalHoldings) && externalHoldings.length > 0) {
      setHoldings(externalHoldings);
    }
  }, [externalHoldings]);

  useEffect(() => {
    if (Array.isArray(externalStocks) && externalStocks.length > 0) {
      setStocks(externalStocks);
      return;
    }
    loadNepseData()
      .then(({ stocks: list }) => setStocks(Array.isArray(list) ? list : []))
      .catch(() => {});
  }, [externalStocks]);

  const enrichedHoldings = useMemo(() => {
    return holdings.map((h) => {
      const sym = String(h.symbol || h.scrip || '').toUpperCase();
      return {
        ...h,
        symbol: sym,
        purchaseDate: purchaseDates[sym] || h.purchaseDate || h.buyDate || null,
      };
    });
  }, [holdings, purchaseDates]);

  const xray = useMemo(() => computePortfolioTaxXRay(enrichedHoldings, stocks), [enrichedHoldings, stocks]);

  const updateLotDate = (sym: string, iso: string) => {
    const next = { ...purchaseDates, [sym]: iso };
    setPurchaseDates(next);
    try {
      localStorage.setItem('drabyashree_lot_dates_v1', JSON.stringify(next));
    } catch (_) {}
  };

  return (
    <div className="space-y-4 text-slate-200">
      <div className="rounded-2xl border border-emerald-500/25 bg-[#101724] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <PieChart className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-black text-white">Portfolio X-Ray &amp; Tax-Harvesting Planner</h2>
            <p className="text-xs text-slate-400">
              Sector concentration audit, 365-day CGT countdown (5.0% → 3.75% Finance Act 2083), and 1.5× ATR risk exposure
            </p>
          </div>
        </div>
      </div>

      {xray.items.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-[#111827] p-8 text-center space-y-2">
          <div className="text-sm font-bold text-white">No Portfolio Holdings Found Yet</div>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Add stocks or sync your MeroShare Demat holdings in the Portfolio tab to inspect sector concentration, 365-day CGT tax savings, and ATR stop-loss risk.
          </p>
        </div>
      ) : (
        <>
          {/* KPI Summary Strip */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="rounded-xl border border-white/10 bg-[#111827] p-3">
              <div className="text-[10.5px] text-slate-400 uppercase font-bold">Market Value</div>
              <div className="text-base font-black text-white font-mono mt-0.5">
                Rs. {Math.round(xray.summary.totalValue).toLocaleString('en-IN')}
              </div>
              <div className={`text-[11px] font-bold ${xray.summary.totalUnrealizedGain >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {xray.summary.totalUnrealizedGain >= 0 ? '+' : ''}{xray.summary.totalReturnPct}% Net P&amp;L
              </div>
            </div>
            <div className="rounded-xl border border-amber-500/25 bg-amber-500/[0.06] p-3">
              <div className="text-[10.5px] text-amber-300 uppercase font-bold flex items-center gap-1">
                <CalendarClock className="w-3.5 h-3.5" /> Potential LT Tax Saving
              </div>
              <div className="text-base font-black text-amber-300 font-mono mt-0.5">
                Rs. {Math.round(xray.summary.totalPotentialTaxSavingsNpr).toLocaleString('en-IN')}
              </div>
              <div className="text-[10.5px] text-slate-400">Holding &gt;365d drops CGT 5% → 3.75%</div>
            </div>
            <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.06] p-3">
              <div className="text-[10.5px] text-rose-300 uppercase font-bold flex items-center gap-1">
                <ShieldAlert className="w-3.5 h-3.5" /> 1.5× ATR Capital at Risk
              </div>
              <div className="text-base font-black text-rose-300 font-mono mt-0.5">
                Rs. {Math.round(xray.summary.totalAtrRiskNpr).toLocaleString('en-IN')}
              </div>
              <div className="text-[10.5px] text-slate-400">{xray.summary.atrRiskPctOfPortfolio}% of portfolio equity</div>
            </div>
            <div className="rounded-xl border border-white/10 bg-[#111827] p-3">
              <div className="text-[10.5px] text-slate-400 uppercase font-bold">Diversification</div>
              <div className="text-base font-black text-white font-mono mt-0.5">
                {xray.sectorBreakdown.length} Sectors
              </div>
              <div className="text-[10.5px] text-slate-400">{xray.summary.holdingsCount} active scrips</div>
            </div>
          </div>

          {xray.concentrationWarning && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>{xray.concentrationWarning}</span>
            </div>
          )}

          {/* Sector Concentration Bars */}
          <div className="rounded-2xl border border-white/10 bg-[#111827] p-4 space-y-2.5">
            <div className="text-xs font-black text-white uppercase tracking-wider">Sector Concentration</div>
            <div className="space-y-2">
              {xray.sectorBreakdown.map((sec) => (
                <div key={sec.sector} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="font-semibold text-slate-200">{sec.sector}</span>
                    <span className="font-mono text-slate-300">
                      {sec.weightPct}% · Rs. {Math.round(sec.value).toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${sec.weightPct > 35 ? 'bg-amber-400' : 'bg-emerald-500'}`}
                      style={{ width: `${Math.min(100, sec.weightPct)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Per-Holding 365-Day CGT Countdown & ATR Stop Table */}
          <div className="rounded-2xl border border-white/10 bg-[#111827] overflow-x-auto">
            <div className="p-3.5 border-b border-white/10 flex items-center justify-between">
              <span className="text-xs font-black text-white uppercase tracking-wider">
                365-Day CGT Countdown &amp; 1.5× ATR Stop Risk
              </span>
              <span className="text-[10.5px] text-slate-400">Set purchase date to unlock exact LT tax countdown</span>
            </div>
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-white/10 bg-slate-900/70 text-[10.5px] text-slate-400 uppercase">
                  <th className="p-2.5">Scrip</th>
                  <th className="p-2.5 text-right">Units / LTP</th>
                  <th className="p-2.5 text-right">Unrealized P&amp;L</th>
                  <th className="p-2.5">Buy Date</th>
                  <th className="p-2.5">CGT Status</th>
                  <th className="p-2.5 text-right">LT Tax Save</th>
                  <th className="p-2.5 text-right">1.5× ATR Stop</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {xray.items.map((item) => (
                  <tr key={item.symbol} className="hover:bg-white/[0.02]">
                    <td className="p-2.5">
                      <button
                        type="button"
                        onClick={() => onSelectStock?.({ symbol: item.symbol })}
                        className="font-black text-white hover:text-emerald-400"
                      >
                        {item.symbol}
                      </button>
                      <div className="text-[10px] text-slate-400">{item.sector}</div>
                    </td>
                    <td className="p-2.5 text-right font-mono">
                      <div>{item.units}</div>
                      <div className="text-[10px] text-slate-400">Rs. {item.ltp}</div>
                    </td>
                    <td className={`p-2.5 text-right font-mono font-bold ${item.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {item.unrealizedPnl >= 0 ? '+' : ''}{Math.round(item.unrealizedPnl).toLocaleString('en-IN')}
                      <div className="text-[10px]">{item.pnlPct >= 0 ? '+' : ''}{item.pnlPct}%</div>
                    </td>
                    <td className="p-2.5">
                      <input
                        type="date"
                        value={purchaseDates[item.symbol] || ''}
                        onChange={(e) => updateLotDate(item.symbol, e.target.value)}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
                      />
                    </td>
                    <td className="p-2.5">
                      <span
                        className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold border ${
                          item.isLongTerm
                            ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                            : item.daysToLongTerm != null && item.daysToLongTerm <= 45
                            ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                            : 'bg-slate-800 border-slate-700 text-slate-300'
                        }`}
                      >
                        {item.cgtStatus}
                      </span>
                    </td>
                    <td className="p-2.5 text-right font-mono font-bold text-amber-300">
                      {item.potentialTaxSavingsNpr > 0 ? `Rs. ${Math.round(item.potentialTaxSavingsNpr).toLocaleString('en-IN')}` : '—'}
                    </td>
                    <td className="p-2.5 text-right font-mono text-rose-300">
                      <div>Rs. {item.atrStopPrice}</div>
                      <div className="text-[10px] text-slate-400">Risk Rs. {Math.round(item.atrRiskNpr).toLocaleString('en-IN')}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <div className="rounded-xl border border-white/5 bg-slate-900/50 px-3 py-2 text-[10.5px] text-slate-400">
        For educational tax &amp; risk planning only — not tax or investment advice. Always verify exact CDSC MeroShare holding dates and IRD CGT deductions prior to order execution.
      </div>
    </div>
  );
}
