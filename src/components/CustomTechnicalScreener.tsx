import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { Sliders, Plus, Trash2, Save, RefreshCw, Search, Layers } from 'lucide-react';
import { fetchTradersZoneMetrics } from '../utils/servicesApi';
import { isPureNepseEquity } from '../utils/nepseEquityFilter';
import LoadingShimmerBar from './LoadingShimmerBar';

interface Props {
  initialMode?: 'screener' | 'stockwise' | 'volatility' | 'consolidation' | 'volume-scan';
  stocks?: any[];
  onSelectStock?: (stock: any) => void;
}

interface FilterRule {
  id: string;
  field: string;
  op: '>' | '>=' | '<' | '<=';
  value: number;
}

const FIELDS = [
  { key: 'rsRating', label: 'RS Rating (1–99)' },
  { key: 'rsi14', label: 'RSI (14)' },
  { key: 'rvol20', label: 'RVOL (20D)' },
  { key: 'volZScore20', label: 'Volume Z-Score (20D)' },
  { key: 'pChange', label: '1D Change (%)' },
  { key: 'ltp', label: 'LTP (Rs.)' },
  { key: 'turnover', label: 'Daily Turnover (Rs.)' },
  { key: 'atr14Pct', label: 'ATR(14) %' },
  { key: 'hv20Pct', label: 'Historical Volatility 20D %' },
  { key: 'bbw20Pct', label: 'Bollinger Width %' },
  { key: 'range10Pct', label: '10D Price Range %' },
  { key: 'upDownVolRatio10', label: 'Up/Down Vol Ratio (10D)' },
  { key: 'pe', label: 'P/E Ratio' },
  { key: 'eps', label: 'EPS (TTM)' },
  { key: 'bcr3BuyPct', label: 'Broker BCR3 Buy %' },
  { key: 'nbar5d', label: 'Broker NBAR (5D)' },
  { key: 'brokerChurn5dPct', label: 'Broker Churn 5D % (<35 clean)' },
];

const STARTER_PRESETS: Array<{ name: string; combinator: 'AND' | 'OR'; rules: FilterRule[] }> = [
  {
    name: 'Low-Churn Smart Money + RS Leader (SM8: Churn < 35%)',
    combinator: 'AND',
    rules: [
      { id: 'r1', field: 'rsRating', op: '>=', value: 70 },
      { id: 'r2', field: 'bcr3BuyPct', op: '>=', value: 28 },
      { id: 'r3', field: 'nbar5d', op: '>=', value: 1.3 },
      { id: 'r4', field: 'brokerChurn5dPct', op: '<', value: 35 },
    ],
  },
  {
    name: '15D Value Fortress (SM13 proxy: EPS≥10, P/E≤22, Churn<35%)',
    combinator: 'AND',
    rules: [
      { id: 'r1', field: 'eps', op: '>=', value: 10 },
      { id: 'r2', field: 'pe', op: '<=', value: 22 },
      { id: 'r3', field: 'pe', op: '>', value: 0 },
      { id: 'r4', field: 'brokerChurn5dPct', op: '<', value: 35 },
      { id: 'r5', field: 'nbar5d', op: '>=', value: 1.25 },
      { id: 'r6', field: 'rsi14', op: '<=', value: 70 },
    ],
  },
  {
    name: 'Smart Money + RS Leader (RS ≥ 70 + BCR3 ≥ 35% + NBAR ≥ 1.3)',
    combinator: 'AND',
    rules: [
      { id: 'r1', field: 'rsRating', op: '>=', value: 70 },
      { id: 'r2', field: 'bcr3BuyPct', op: '>=', value: 35 },
      { id: 'r3', field: 'nbar5d', op: '>=', value: 1.3 },
    ],
  },
  {
    name: 'Minervini Leader (RS ≥ 75 + Uptrend)',
    combinator: 'AND',
    rules: [
      { id: 'r1', field: 'rsRating', op: '>=', value: 75 },
      { id: 'r2', field: 'rsi14', op: '>=', value: 52 },
      { id: 'r3', field: 'turnover', op: '>=', value: 5_000_000 },
    ],
  },
  {
    name: 'Tight VCP Squeeze (BBW ≤ 8% + Dry-Up)',
    combinator: 'AND',
    rules: [
      { id: 'r1', field: 'bbw20Pct', op: '<=', value: 8 },
      { id: 'r2', field: 'range10Pct', op: '<=', value: 7 },
      { id: 'r3', field: 'rsRating', op: '>=', value: 60 },
    ],
  },
  {
    name: 'Institutional Volume Breakout',
    combinator: 'AND',
    rules: [
      { id: 'r1', field: 'rvol20', op: '>=', value: 1.8 },
      { id: 'r2', field: 'volZScore20', op: '>=', value: 1.5 },
      { id: 'r3', field: 'pChange', op: '>=', value: 2 },
    ],
  },
  {
    name: 'Value + Quality (P/E ≤ 25, EPS ≥ 15)',
    combinator: 'AND',
    rules: [
      { id: 'r1', field: 'pe', op: '<=', value: 25 },
      { id: 'r2', field: 'pe', op: '>', value: 0 },
      { id: 'r3', field: 'eps', op: '>=', value: 15 },
    ],
  },
];

const SAVED_PRESETS_KEY = 'drabyashree_custom_screener_presets_v1';

export default function CustomTechnicalScreener({ initialMode = 'screener', stocks = [], onSelectStock }: Props) {
  const [mode, setMode] = useState<'screener' | 'stockwise' | 'volatility' | 'consolidation' | 'volume-scan'>(initialMode);
  const [metricsMap, setMetricsMap] = useState<Record<string, any>>({});
  const [asOfDate, setAsOfDate] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [combinator, setCombinator] = useState<'AND' | 'OR'>('AND');
  const [rules, setRules] = useState<FilterRule[]>(STARTER_PRESETS[0].rules);
  const [volumeSubMode, setVolumeSubMode] = useState<'rvol' | 'turnover' | 'dryup' | 'updown'>('rvol');
  const [query, setQuery] = useState<string>('');
  const [sectorFilter, setSectorFilter] = useState<string>('ALL');
  const [sortKey, setSortKey] = useState<string>('rsRating');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [showSavePreset, setShowSavePreset] = useState<boolean>(false);
  const [presetNameInput, setPresetNameInput] = useState<string>('');
  const [savedPresets, setSavedPresets] = useState<typeof STARTER_PRESETS>(() => {
    try {
      const raw = localStorage.getItem(SAVED_PRESETS_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch { return []; }
  });

  useEffect(() => { setMode(initialMode); }, [initialMode]);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const res = await fetchTradersZoneMetrics(force);
      if (res?.metrics) {
        setMetricsMap(res.metrics);
        setAsOfDate(res.asOfDate || '');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(false); }, [load]);

  const enrichedRows = useMemo(() => {
    const out: any[] = [];
    for (const s of (stocks || [])) {
      if (!s?.symbol || !isPureNepseEquity(s)) continue;
      const sym = String(s.symbol).toUpperCase().trim();
      const m = metricsMap[sym] || {};
      out.push({
        ...s,
        symbol: sym,
        rsRating: m.rsRating ?? null,
        rsDelta5d: m.rsDelta5d ?? null,
        mansfieldRsNepse: m.mansfieldRsNepse ?? null,
        rvol20: m.rvol20 ?? s.volumeSurgeRatio ?? null,
        volZScore20: m.volZScore20 ?? s.volumeZScore ?? null,
        upDownVolRatio10: m.upDownVolRatio10 ?? null,
        isVolumeDryUp: Boolean(m.isVolumeDryUp),
        atr14Pct: m.atr14Pct ?? null,
        hv20Pct: m.hv20Pct ?? null,
        adr20Pct: m.adr20Pct ?? null,
        range5Pct: m.range5Pct ?? null,
        range10Pct: m.range10Pct ?? null,
        range20Pct: m.range20Pct ?? null,
        bbw20Pct: m.bbw20Pct ?? null,
        isNr7: Boolean(m.isNr7),
        rsi14: m.rsi14 ?? s.rsi ?? null,
        trendContext: m.trendContext || 'NEUTRAL',
        freshCount: m.freshCount || 0,
        divCount: m.divCount || 0,
        avgTurnover20: m.avgTurnover20 ?? s.turnover ?? 0,
        bcr3BuyPct: m.bcr3BuyPct ?? null,
        nbar5d: m.nbar5d ?? null,
        brokerChurn5dPct: m.brokerChurn5dPct ?? null,
        leadBrokerId: m.leadBrokerId ?? null,
        leadBrokerName: m.leadBrokerName ?? null,
      });
    }
    return out;
  }, [stocks, metricsMap]);

  const sectors = useMemo(() => {
    const set = new Set<string>();
    for (const r of enrichedRows) {
      if (r.sector) set.add(String(r.sector));
    }
    return ['ALL', ...Array.from(set).sort()];
  }, [enrichedRows]);

  const evalRule = (row: any, r: FilterRule) => {
    const raw = row[r.field];
    if (raw == null || raw === '' || !Number.isFinite(Number(raw))) return false;
    const v = Number(raw);
    if (r.op === '>') return v > r.value;
    if (r.op === '>=') return v >= r.value;
    if (r.op === '<') return v < r.value;
    return v <= r.value;
  };

  const results = useMemo(() => {
    const q = query.trim().toUpperCase();
    let list = enrichedRows.filter(r => {
      if (sectorFilter !== 'ALL' && String(r.sector || '') !== sectorFilter) return false;
      if (q && !r.symbol.includes(q) && !String(r.sector || '').toUpperCase().includes(q)) return false;
      return true;
    });

    if (mode === 'screener') {
      if (rules.length > 0) {
        list = list.filter(row =>
          combinator === 'AND' ? rules.every(r => evalRule(row, r)) : rules.some(r => evalRule(row, r))
        );
      }
    } else if (mode === 'volatility') {
      list = list.filter(r => (r.atr14Pct != null || r.hv20Pct != null) && (r.avgTurnover20 || 0) >= 1_000_000);
    } else if (mode === 'consolidation') {
      list = list.filter(r => (r.bbw20Pct != null && r.bbw20Pct <= 11) || (r.range10Pct != null && r.range10Pct <= 8) || r.isNr7);
    } else if (mode === 'volume-scan') {
      if (volumeSubMode === 'dryup') {
        list = list.filter(r => r.isVolumeDryUp && (r.avgTurnover20 || 0) >= 1_000_000);
      } else if (volumeSubMode === 'updown') {
        list = list.filter(r => (r.upDownVolRatio10 ?? 0) >= 1.3 && (r.avgTurnover20 || 0) >= 1_000_000);
      } else if (volumeSubMode !== 'turnover') {
        list = list.filter(r => (r.rvol20 ?? 0) >= 1.2 && (r.turnover || 0) >= 1_000_000);
      }
    }

    const activeSortKey =
      sortKey !== 'rsRating' ? sortKey :
      mode === 'volatility' ? 'hv20Pct' :
      mode === 'consolidation' ? 'bbw20Pct' :
      mode === 'volume-scan' ? (volumeSubMode === 'turnover' ? 'turnover' : volumeSubMode === 'updown' ? 'upDownVolRatio10' : 'rvol20') :
      'rsRating';
    const activeDir = (sortKey === 'rsRating' && (mode === 'consolidation' || (mode === 'volume-scan' && volumeSubMode === 'dryup')))
      ? 'asc'
      : sortDir;

    return [...list].sort((a, b) => {
      if (activeSortKey === 'symbol') {
        return activeDir === 'asc'
          ? String(a.symbol).localeCompare(String(b.symbol))
          : String(b.symbol).localeCompare(String(a.symbol));
      }
      const av = a[activeSortKey];
      const bv = b[activeSortKey];
      const aNum = av != null && Number.isFinite(Number(av)) ? Number(av) : (activeDir === 'asc' ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY);
      const bNum = bv != null && Number.isFinite(Number(bv)) ? Number(bv) : (activeDir === 'asc' ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY);
      if (aNum !== bNum) return activeDir === 'asc' ? aNum - bNum : bNum - aNum;
      return (b.turnover || 0) - (a.turnover || 0);
    });
  }, [enrichedRows, mode, rules, combinator, query, sectorFilter, volumeSubMode, sortKey, sortDir]);

  const toggleSort = (key: string) => {
    if (sortKey === key) setSortDir(prev => prev === 'desc' ? 'asc' : 'desc');
    else { setSortKey(key); setSortDir(key === 'bbw20Pct' || key === 'symbol' ? 'asc' : 'desc'); }
  };

  const sortIndicator = (key: string) => sortKey === key ? (sortDir === 'desc' ? ' ↓' : ' ↑') : '';

  const addRule = () => {
    setRules(prev => [...prev, { id: `r_${Date.now()}`, field: 'rvol20', op: '>=', value: 1.5 }]);
  };

  const confirmSavePreset = () => {
    const trimmed = presetNameInput.trim();
    if (!trimmed) return;
    const next = [...savedPresets, { name: trimmed, combinator, rules }];
    setSavedPresets(next);
    setPresetNameInput('');
    setShowSavePreset(false);
    try { localStorage.setItem(SAVED_PRESETS_KEY, JSON.stringify(next)); } catch (_) {}
  };

  const deleteSavedPreset = (idx: number) => {
    const next = savedPresets.filter((_, i) => i !== idx);
    setSavedPresets(next);
    try { localStorage.setItem(SAVED_PRESETS_KEY, JSON.stringify(next)); } catch (_) {}
  };

  return (
    <div className="w-full space-y-3 text-slate-100">
      <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base sm:text-lg font-black text-white flex items-center gap-2">
              {mode === 'stockwise' ? <Layers className="w-4 h-4 text-sky-400" /> : <Sliders className="w-4 h-4 text-emerald-400" />}
              {mode === 'screener' ? 'Custom Multi-Factor Technical Screener' :
               mode === 'stockwise' ? 'Stockwise 6-Pillar Analysis Matrix' :
               mode === 'volatility' ? 'Multi-Day Volatility Desk (ATR% · HV20 · ADR%)' :
               mode === 'consolidation' ? 'Multi-Day Consolidation & VCP Squeeze (BBW · NR7)' :
               'Institutional Volume Scan (RVOL · Turnover · Dry-Up)'}
              {asOfDate && (
                <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  {asOfDate}
                </span>
              )}
            </h2>
          </div>
          <button type="button" onClick={() => load(true)} disabled={loading} className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-bold text-white flex items-center gap-1.5">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'screener', label: '🎛️ Rule Builder' },
            { id: 'stockwise', label: '📊 Stockwise Matrix' },
            { id: 'consolidation', label: '🗜️ Consolidation (NR7/BBW)' },
            { id: 'volatility', label: '📈 Volatility (ATR%/HV20)' },
            { id: 'volume-scan', label: '🔊 Volume Scan' },
          ].map(m => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMode(m.id as any)}
              className={`px-2.5 py-1 rounded-md text-xs font-bold border ${
                mode === m.id ? 'bg-indigo-600 border-indigo-500 text-white' : 'bg-slate-950 border-slate-800 text-slate-400'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {mode === 'screener' && (
          <div className="space-y-2 pt-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {STARTER_PRESETS.map((p, idx) => (
                <button
                  key={`starter_${idx}`}
                  type="button"
                  onClick={() => { setCombinator(p.combinator); setRules(p.rules); }}
                  className="px-2 py-1 rounded bg-slate-950 border border-slate-700 hover:border-sky-500 text-[11px] font-semibold text-sky-300"
                >
                  {p.name}
                </button>
              ))}
              {savedPresets.map((p, idx) => (
                <div key={`saved_${idx}`} className="inline-flex items-center rounded bg-indigo-950/60 border border-indigo-500/40 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => { setCombinator(p.combinator); setRules(p.rules); }}
                    className="px-2 py-1 text-[11px] font-semibold text-indigo-200 hover:text-white"
                  >
                    ★ {p.name}
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteSavedPreset(idx)}
                    title="Delete preset"
                    className="px-1.5 py-1 text-[11px] font-bold text-rose-300 hover:bg-rose-500/20"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-400 font-bold">Match:</span>
              <button type="button" onClick={() => setCombinator('AND')} className={`px-2 py-0.5 rounded font-bold ${combinator === 'AND' ? 'bg-emerald-600 text-white' : 'bg-slate-950 text-slate-400'}`}>ALL (AND)</button>
              <button type="button" onClick={() => setCombinator('OR')} className={`px-2 py-0.5 rounded font-bold ${combinator === 'OR' ? 'bg-amber-600 text-white' : 'bg-slate-950 text-slate-400'}`}>ANY (OR)</button>
              <button type="button" onClick={addRule} className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-emerald-300 font-bold flex items-center gap-1">
                <Plus className="w-3 h-3" /> Add Rule
              </button>
              {showSavePreset ? (
                <div className="inline-flex items-center gap-1">
                  <input
                    type="text"
                    value={presetNameInput}
                    onChange={(e) => setPresetNameInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') confirmSavePreset(); if (e.key === 'Escape') setShowSavePreset(false); }}
                    placeholder="Preset name..."
                    className="w-36 px-2 py-1 rounded bg-slate-950 border border-sky-500/60 text-xs text-white"
                  />
                  <button type="button" onClick={confirmSavePreset} className="px-2 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white font-bold">Save</button>
                  <button type="button" onClick={() => { setShowSavePreset(false); setPresetNameInput(''); }} className="px-1.5 py-1 rounded bg-slate-800 text-slate-300">×</button>
                </div>
              ) : (
                <button type="button" onClick={() => setShowSavePreset(true)} className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-sky-300 font-bold flex items-center gap-1">
                  <Save className="w-3 h-3" /> Save Preset
                </button>
              )}
            </div>

            <div className="space-y-1.5">
              {rules.map((r) => (
                <div key={r.id} className="flex flex-wrap items-center gap-1.5 text-xs">
                  <select
                    value={r.field}
                    onChange={(e) => setRules(prev => prev.map(x => x.id === r.id ? { ...x, field: e.target.value } : x))}
                    className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-white"
                  >
                    {FIELDS.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
                  </select>
                  <select
                    value={r.op}
                    onChange={(e) => setRules(prev => prev.map(x => x.id === r.id ? { ...x, op: e.target.value as any } : x))}
                    className="px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-amber-300"
                  >
                    <option value=">=">&ge;</option>
                    <option value=">">&gt;</option>
                    <option value="<=">&le;</option>
                    <option value="<">&lt;</option>
                  </select>
                  <input
                    type="number"
                    step="any"
                    value={r.value}
                    onChange={(e) => setRules(prev => prev.map(x => x.id === r.id ? { ...x, value: Number(e.target.value) } : x))}
                    className="w-28 px-2 py-1 rounded bg-slate-950 border border-slate-700 font-mono text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setRules(prev => prev.filter(x => x.id !== r.id))}
                    className="p-1 rounded bg-rose-500/15 text-rose-300 hover:bg-rose-500/30"
                    title="Remove rule"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {mode === 'volume-scan' && (
          <div className="flex flex-wrap gap-1.5">
            {[
              { id: 'rvol', label: '🔥 RVOL Surge (≥1.2×)' },
              { id: 'turnover', label: '💰 Rupee Turnover Leaders' },
              { id: 'dryup', label: '🤫 Volume Dry-Up (VCP Prep)' },
              { id: 'updown', label: '⚖️ Up/Down Vol Ratio ≥ 1.3' },
            ].map(v => (
              <button
                key={v.id}
                type="button"
                onClick={() => setVolumeSubMode(v.id as any)}
                className={`px-2.5 py-1 rounded-md text-xs font-bold border ${
                  volumeSubMode === v.id ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300' : 'bg-slate-950 border-slate-800 text-slate-400'
                }`}
              >
                {v.label}
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 flex-1">
            <div className="relative flex-1 min-w-[140px] max-w-[220px]">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Filter symbol or sector..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="w-full pl-8 pr-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
              />
            </div>
            <select
              value={sectorFilter}
              onChange={(e) => setSectorFilter(e.target.value)}
              className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-200"
            >
              {sectors.map(sec => <option key={sec} value={sec}>{sec === 'ALL' ? 'All Sectors' : sec}</option>)}
            </select>
          </div>
          <span className="text-xs font-mono text-slate-400">{results.length} matches</span>
        </div>
      </div>

      <LoadingShimmerBar active={loading} />

      <div className="bg-slate-900/90 border border-slate-800 rounded-xl overflow-x-auto">
        <table className="w-full text-xs text-left">
          <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] border-b border-slate-800">
            <tr>
              <th onClick={() => toggleSort('symbol')} className="px-3 py-2.5 cursor-pointer hover:text-white select-none">Symbol{sortIndicator('symbol')}</th>
              <th onClick={() => toggleSort('pChange')} className="px-3 py-2.5 text-right cursor-pointer hover:text-white select-none">LTP / 1D{sortIndicator('pChange')}</th>
              <th onClick={() => toggleSort('rsRating')} className="px-3 py-2.5 text-center cursor-pointer hover:text-white select-none">RS (1–99){sortIndicator('rsRating')}</th>
              <th onClick={() => toggleSort('rvol20')} className="px-3 py-2.5 text-right cursor-pointer hover:text-white select-none">RSI / RVOL{sortIndicator('rvol20')}</th>
              {mode === 'volatility' ? (
                <>
                  <th onClick={() => toggleSort('atr14Pct')} className="px-3 py-2.5 text-right cursor-pointer hover:text-white select-none">ATR(14)%{sortIndicator('atr14Pct')}</th>
                  <th onClick={() => toggleSort('hv20Pct')} className="px-3 py-2.5 text-right cursor-pointer hover:text-white select-none">HV(20D)%{sortIndicator('hv20Pct')}</th>
                  <th onClick={() => toggleSort('adr20Pct')} className="px-3 py-2.5 text-right cursor-pointer hover:text-white select-none">ADR(20D)%{sortIndicator('adr20Pct')}</th>
                </>
              ) : mode === 'consolidation' ? (
                <>
                  <th onClick={() => toggleSort('bbw20Pct')} className="px-3 py-2.5 text-right cursor-pointer hover:text-white select-none">BBW %{sortIndicator('bbw20Pct')}</th>
                  <th onClick={() => toggleSort('range10Pct')} className="px-3 py-2.5 text-right cursor-pointer hover:text-white select-none">10D Range{sortIndicator('range10Pct')}</th>
                  <th className="px-3 py-2.5 text-center">NR7 / Dry-Up</th>
                </>
              ) : (
                <>
                  <th onClick={() => toggleSort('bcr3BuyPct')} className="px-3 py-2.5 text-right cursor-pointer hover:text-white select-none">BCR3 / NBAR{sortIndicator('bcr3BuyPct')}</th>
                  <th onClick={() => toggleSort('pe')} className="px-3 py-2.5 text-right cursor-pointer hover:text-white select-none">P/E · EPS{sortIndicator('pe')}</th>
                  <th className="px-3 py-2.5 text-center">Trend</th>
                </>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {results.slice(0, 100).map((r: any) => (
              <tr key={r.symbol} onClick={() => onSelectStock?.(r)} className="hover:bg-slate-800/50 cursor-pointer">
                <td className="px-3 py-2.5">
                  <div className="font-black text-white">{r.symbol}</div>
                  <div className="text-[10px] text-slate-400">{r.sector}</div>
                </td>
                <td className="px-3 py-2.5 text-right font-mono">
                  <div className="font-bold text-white">Rs. {Number(r.ltp || 0).toFixed(1)}</div>
                  <div className={r.pChange >= 0 ? 'text-emerald-400' : 'text-rose-400'}>{r.pChange >= 0 ? '+' : ''}{Number(r.pChange || 0).toFixed(2)}%</div>
                </td>
                <td className="px-3 py-2.5 text-center font-mono font-black text-sky-300">{r.rsRating ?? '—'}</td>
                <td className="px-3 py-2.5 text-right font-mono">
                  <div className="text-slate-200">{r.rsi14 != null ? Number(r.rsi14).toFixed(1) : '—'}</div>
                  <div className="text-[10px] text-amber-300">{r.rvol20 != null ? `${r.rvol20}x` : '—'}</div>
                </td>
                {mode === 'volatility' ? (
                  <>
                    <td className="px-3 py-2.5 text-right font-mono text-amber-300 font-bold">{r.atr14Pct != null ? `${r.atr14Pct}%` : '—'}</td>
                    <td className="px-3 py-2.5 text-right font-mono text-rose-300 font-bold">{r.hv20Pct != null ? `${r.hv20Pct}%` : '—'}</td>
                    <td className="px-3 py-2.5 text-right font-mono text-slate-200">{r.adr20Pct != null ? `${r.adr20Pct}%` : '—'}</td>
                  </>
                ) : mode === 'consolidation' ? (
                  <>
                    <td className="px-3 py-2.5 text-right font-mono text-emerald-300 font-bold">{r.bbw20Pct != null ? `${r.bbw20Pct}%` : '—'}</td>
                    <td className="px-3 py-2.5 text-right font-mono text-slate-200">{r.range10Pct != null ? `${r.range10Pct}%` : '—'}</td>
                    <td className="px-3 py-2.5 text-center">
                      {r.isNr7 && <span className="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 text-[10px] font-bold mr-1">NR7</span>}
                      {r.isVolumeDryUp && <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">VDU</span>}
                    </td>
                  </>
                ) : (
                  <>
                    <td className="px-3 py-2.5 text-right font-mono">
                      <div className="text-sky-300 font-bold">{r.bcr3BuyPct != null ? `${r.bcr3BuyPct}%` : '—'}</div>
                      <div className="text-[10px] text-slate-400">{r.nbar5d != null ? `NBAR ${r.nbar5d}×` : (r.volZScore20 != null ? `${r.volZScore20}σ` : '—')}</div>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-slate-300">
                      <div>{r.pe > 0 ? Number(r.pe).toFixed(1) : '—'}</div>
                      <div className="text-[10px] text-slate-400">EPS {r.eps != null ? Number(r.eps).toFixed(1) : '—'}</div>
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                        r.trendContext === 'UPTREND' ? 'bg-emerald-500/15 text-emerald-300' :
                        r.trendContext === 'DOWNTREND' ? 'bg-rose-500/15 text-rose-300' : 'bg-slate-800 text-slate-300'
                      }`}>
                        {r.trendContext}
                      </span>
                    </td>
                  </>
                )}
              </tr>
            ))}
            {!loading && results.length === 0 && (
              <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-400">No stocks match your screening criteria.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
