import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  BookOpen, TrendingUp, AlertTriangle, Play, RefreshCw, CheckCircle2,
  XCircle, Clock, ShieldCheck, DollarSign, Award, Target, Flame, Filter, Zap, Bot, Anchor
} from 'lucide-react';
import { StatCard, InfoBanner, Spinner } from './ui';
import { getProxyBase } from '../utils/proxyBase.js';
import { SETTLEMENT_CYCLE } from '../constants/marketRules.js';

interface SignalAttributionItem {
  signal: string;
  tradesCount: number;
  wins: number;
  losses: number;
  winRatePct: number;
  netPnlNpr: number;
  avgReturnPct: number;
  profitFactor: number;
  edgeVerdict: 'HIGH_ALPHA_SIGNAL' | 'POSITIVE_EDGE' | 'DRAG_LOSS_SIGNAL' | 'NEUTRAL';
}

interface PaperPick {
  id: string;
  date: string;
  symbol: string;
  sector: string;
  action: 'BUY' | 'WATCH' | 'AVOID';
  compositeScore: number;
  confidence: number;
  triggers: string[];
  entryZone: [number, number];
  stopLoss: number | null;
  target1: number | null;
  target2: number | null;
  shares: number;
  rejectionReasons?: string[];
}

interface ClosedTrade {
  id: string;
  symbol: string;
  sector: string;
  entryDate: string;
  exitDate: string;
  shares: number;
  entryPrice: number;
  exitPrice: number;
  realizedPnl: number;
  returnPct: number;
  outcome: string;
  exitReason: string;
  holdSessions: number;
  triggers: string[];
  commission: number;
  cgt: number;
}

interface OpenPosition {
  id: string;
  symbol: string;
  sector: string;
  entryDate: string;
  shares: number;
  entryPrice: number;
  costBasisNpr: number;
  stopLoss: number;
  currentStopLoss?: number;
  initialStopLoss?: number;
  target1: number;
  target2: number;
  triggers: string[];
  holdSessions: number;
  t1Banked?: boolean;
  ratchetStage?: string;
}

export function PaperTradingJournalScreen() {
  const [activeTab, setActiveTab] = useState<'journal' | 'attribution' | 'picks' | 'positions' | 'h8track'>('journal');
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [h8Track, setH8Track] = useState<any>(null);
  const [h8Loading, setH8Loading] = useState<boolean>(false);
  const [h8Error, setH8Error] = useState<string | null>(null);
  const [steppingH8, setSteppingH8] = useState<boolean>(false);

  const [capital, setCapital] = useState<number>(1000000);
  const [dailyPicks, setDailyPicks] = useState<PaperPick[]>([]);
  const [openPositions, setOpenPositions] = useState<OpenPosition[]>([]);
  const [closedJournal, setClosedJournal] = useState<ClosedTrade[]>([]);
  const [attribution, setAttribution] = useState<Record<string, SignalAttributionItem>>({});
  const [botConfig, setBotConfig] = useState<{
    enabled: boolean;
    riskPerTradePct: number;
    maxConcurrentPositions: number;
    trailingRatchetPolicy: string;
  }>({
    enabled: true,
    riskPerTradePct: 1.5,
    maxConcurrentPositions: 5,
    trailingRatchetPolicy: 'DYNAMIC_RATCHET'
  });
  const [steppingBot, setSteppingBot] = useState<boolean>(false);
  const loadSeqRef = useRef<number>(0);

  const loadH8Track = useCallback(async () => {
    setH8Loading(true);
    setH8Error(null);
    try {
      const base = getProxyBase();
      const resp = await fetch(`${base}/api/paper-trading/h8-track`, { signal: AbortSignal.timeout(15000) });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const h8Data = await resp.json();
      if (h8Data?.success && h8Data.data) {
        setH8Track(h8Data.data);
      } else {
        throw new Error(h8Data?.error || 'Invalid H8 track response');
      }
    } catch (err: any) {
      setH8Error(err?.message || 'Failed to load H8 Paper-Only track.');
    } finally {
      setH8Loading(false);
    }
  }, []);

  const loadData = useCallback(async (isManualRefresh = false) => {
    const seq = ++loadSeqRef.current;
    if (isManualRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    const base = getProxyBase();
    loadH8Track();
    try {
      const [stateResp, attrResp, botResp] = await Promise.all([
        fetch(`${base}/api/paper-trading/state`, { signal: AbortSignal.timeout(12000) }),
        fetch(`${base}/api/paper-trading/attribution`, { signal: AbortSignal.timeout(12000) }),
        fetch(`${base}/api/paper-trading/bot-config`, { signal: AbortSignal.timeout(12000) }).catch(() => null),
      ]);

      if (!stateResp.ok || !attrResp.ok) {
        throw new Error(`Paper trading API error (${stateResp.status} / ${attrResp.status})`);
      }

      const [stateRes, attrRes] = await Promise.all([stateResp.json(), attrResp.json()]);
      if (seq !== loadSeqRef.current) return;

      if (stateRes?.success && stateRes.data) {
        const parsedCap = Number(stateRes.data.capital);
        setCapital(Number.isFinite(parsedCap) ? parsedCap : 1000000);
        setDailyPicks(stateRes.data.dailyPicks || []);
        setOpenPositions(stateRes.data.openPositions || []);
        setClosedJournal(stateRes.data.closedJournal || []);
      }

      if (attrRes?.success && attrRes.data?.signals) {
        setAttribution(attrRes.data.signals);
      }

      if (botResp && botResp.ok) {
        const botData = await botResp.json();
        if (botData?.success && botData.data) {
          setBotConfig(prev => ({ ...prev, ...botData.data }));
        }
      }
    } catch (err: any) {
      if (seq === loadSeqRef.current) {
        setError(err?.message || 'Failed to fetch paper trading state.');
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [loadH8Track]);

  const handleToggleBot = async (enable: boolean) => {
    const previous = botConfig;
    const updated = { ...botConfig, enabled: enable };
    setBotConfig(updated);
    setError(null);
    try {
      const base = getProxyBase();
      const resp = await fetch(`${base}/api/paper-trading/bot-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updated)
      });
      if (!resp.ok) {
        throw new Error(`Bot config update rejected (HTTP ${resp.status})`);
      }
    } catch (err: any) {
      setBotConfig(previous);
      setError(err?.message || 'Failed to update Autonomous Paper-Execution Bot state.');
    }
  };

  const handleRunBotStep = async () => {
    setSteppingBot(true);
    setError(null);
    try {
      const base = getProxyBase();
      const resp = await fetch(`${base}/api/paper-trading/auto-step`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      if (!resp.ok) {
        throw new Error(`Bot auto-step failed (HTTP ${resp.status})`);
      }
      await loadData(true);
    } catch (err: any) {
      setError(err?.message || 'Failed to execute bot step.');
    } finally {
      setSteppingBot(false);
    }
  };

  const handleRunH8Step = async () => {
    setSteppingH8(true);
    setError(null);
    try {
      const base = getProxyBase();
      const resp = await fetch(`${base}/api/paper-trading/h8-track/step`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      if (!resp.ok) {
        throw new Error(`H8 Paper-Track step failed (HTTP ${resp.status})`);
      }
      const resJson = await resp.json();
      if (resJson?.success && resJson.data) {
        setH8Track(resJson.data);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to step H8 paper-only track.');
    } finally {
      setSteppingH8(false);
    }
  };

  useEffect(() => {
    loadData(false);
    return () => { loadSeqRef.current++; };
  }, [loadData]);

  const totalPnL = closedJournal.reduce((s, t) => s + (t.realizedPnl || 0), 0);
  const winCount = closedJournal.filter(t => t.realizedPnl > 0).length;
  const winRate = closedJournal.length > 0 ? ((winCount / closedJournal.length) * 100).toFixed(1) : '0.0';

  return (
    <div className="space-y-6 pb-12">
      {/* Header Banner */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 shadow-sm">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-400">
              <BookOpen size={20} />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-white">
                Paper Trading Mode & Trade Journal
              </h1>
              <p className="text-xs text-slate-400">
                Automated forward tracking of daily selection picks with full statutory NEPSE rules (T+2 settlement & zero real money risk)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => loadData(true)}
              disabled={loading || refreshing}
              className="flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-700 disabled:opacity-50"
            >
              <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
              <span>Refresh State</span>
            </button>
          </div>
        </div>

        {/* Tab Switcher */}
        <div className="mt-5 flex border-b border-slate-800 text-xs font-medium">
          <button
            onClick={() => setActiveTab('journal')}
            className={`border-b-2 px-4 py-2.5 transition-colors ${
              activeTab === 'journal'
                ? 'border-emerald-500 text-emerald-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Trade Journal ({closedJournal.length})
          </button>
          <button
            onClick={() => setActiveTab('attribution')}
            className={`border-b-2 px-4 py-2.5 transition-colors ${
              activeTab === 'attribution'
                ? 'border-emerald-500 text-emerald-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Signal Performance Attribution
          </button>
          <button
            onClick={() => setActiveTab('positions')}
            className={`border-b-2 px-4 py-2.5 transition-colors ${
              activeTab === 'positions'
                ? 'border-emerald-500 text-emerald-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Active Holdings ({openPositions.length})
          </button>
          <button
            onClick={() => setActiveTab('picks')}
            className={`border-b-2 px-4 py-2.5 transition-colors ${
              activeTab === 'picks'
                ? 'border-emerald-500 text-emerald-400'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Logged Picks ({dailyPicks.length})
          </button>
          <button
            onClick={() => {
              setActiveTab('h8track');
              if (!h8Track && !h8Loading) loadH8Track();
            }}
            className={`border-b-2 px-4 py-2.5 transition-colors flex items-center gap-1.5 ${
              activeTab === 'h8track'
                ? 'border-amber-400 text-amber-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <span>H8 Paper-Only Track</span>
            <span className="rounded-full bg-amber-500/20 border border-amber-500/40 px-1.5 py-0.5 text-[9px] font-bold text-amber-300">
              UNVERIFIED LIVE
            </span>
          </button>
        </div>
      </div>

      {error && (
        <InfoBanner type="danger">
          <div className="font-semibold">Paper Trading Synchronization Error</div>
          <div className="text-xs text-red-300">{error}</div>
        </InfoBanner>
      )}

      {/* Auto-Bot Workstation & Ratchet Control Panel */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-sm">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3">
            <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border ${
              botConfig.enabled
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                : 'border-slate-700 bg-slate-800 text-slate-400'
            }`}>
              <Bot size={22} className={botConfig.enabled ? 'animate-pulse' : ''} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-white">Autonomous Paper-Execution Bot</h2>
                <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  botConfig.enabled
                    ? 'border border-emerald-500/30 bg-emerald-500/15 text-emerald-400'
                    : 'border border-slate-700 bg-slate-800 text-slate-400'
                }`}>
                  {botConfig.enabled ? '● Autonomous Active' : '○ Disabled'}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                Auto-executes high-conviction Minervini Stage 2 & Smart-Money signals into the journal with 4-stage trailing stop-loss ratchets.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              onClick={() => handleToggleBot(!botConfig.enabled)}
              className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors ${
                botConfig.enabled
                  ? 'border border-amber-500/30 bg-amber-500/10 text-amber-400 hover:bg-amber-500/20'
                  : 'border border-emerald-500/30 bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25'
              }`}
            >
              <Zap size={14} />
              <span>{botConfig.enabled ? 'Pause Auto-Bot' : 'Activate Auto-Bot'}</span>
            </button>

            <button
              onClick={handleRunBotStep}
              disabled={steppingBot}
              className="flex items-center gap-1.5 rounded-xl border border-sky-500/30 bg-sky-500/15 px-3.5 py-2 text-xs font-semibold text-sky-400 transition-colors hover:bg-sky-500/25 disabled:opacity-50"
            >
              <Play size={13} className={steppingBot ? 'animate-spin' : ''} />
              <span>{steppingBot ? 'Processing Ratchets...' : 'Step Engine Now'}</span>
            </button>
          </div>
        </div>

        {/* 4-Stage Trailing Ratchet Strip */}
        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-800/80 bg-slate-950/40 p-3">
            <div className="flex items-center gap-2 text-slate-300">
              <ShieldCheck size={14} className="text-red-400" />
              <span className="text-xs font-semibold text-slate-200">Stage 0: Initial Floor</span>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              Fixed stop-loss (-4% to -6%) at technical pivot point to strictly limit capital drawdown.
            </p>
          </div>

          <div className="rounded-xl border border-slate-800/80 bg-slate-950/40 p-3">
            <div className="flex items-center gap-2 text-slate-300">
              <Anchor size={14} className="text-cyan-400" />
              <span className="text-xs font-semibold text-slate-200">Stage 1: Breakeven Armor</span>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              At +1.0R gain, ratchet stop-loss to entry price + 0.6% friction buffer. Zero-loss guaranteed.
            </p>
          </div>

          <div className="rounded-xl border border-slate-800/80 bg-slate-950/40 p-3">
            <div className="flex items-center gap-2 text-slate-300">
              <DollarSign size={14} className="text-amber-400" />
              <span className="text-xs font-semibold text-slate-200">Stage 2: Bank 50% & Lock +1R</span>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              At Target 1 (+1.5R–2.0R), liquidate 50% shares to bank cash; elevate runner stop-loss to +1.0R floor.
            </p>
          </div>

          <div className="rounded-xl border border-slate-800/80 bg-slate-950/40 p-3">
            <div className="flex items-center gap-2 text-slate-300">
              <Target size={14} className="text-emerald-400" />
              <span className="text-xs font-semibold text-slate-200">Stage 3: Full Runner Exit</span>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              At Target 2 (+2.5R–3.0R), liquidate remaining runner position for maximized compound yield.
            </p>
          </div>
        </div>
      </div>

      {/* Primary KPI Stats */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard
          label="Virtual Available Cash"
          value={`Rs. ${capital.toLocaleString()}`}
          color="#38bdf8"
          subtitle="Rs. 10L baseline"
        />
        <StatCard
          label="Net Realized PnL"
          value={`${totalPnL >= 0 ? '+' : ''}Rs. ${totalPnL.toLocaleString()}`}
          color={totalPnL >= 0 ? '#10b981' : '#ef4444'}
          subtitle="Net of statutory fees"
        />
        <StatCard
          label="Journal Win Rate"
          value={`${winRate}%`}
          color={Number(winRate) >= 55 ? '#10b981' : '#f59e0b'}
          subtitle={`${winCount} Wins / ${closedJournal.length - winCount} Losses`}
        />
        <StatCard
          label="Open Positions"
          value={openPositions.length}
          color="#a855f7"
          subtitle="T+2 Settling"
        />
      </div>

      {loading && closedJournal.length === 0 ? (
        <div className="flex h-48 items-center justify-center">
          <Spinner size="lg" />
        </div>
      ) : activeTab === 'journal' ? (
        /* Trade Journal Table */
        <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/60 shadow-sm">
          <div className="border-b border-slate-800 p-4">
            <h3 className="text-sm font-bold text-white">Closed Trades Execution Journal</h3>
            <p className="text-xs text-slate-400">Chronological history of completed simulated orders with exit rationale</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-950/40 text-slate-400">
                <tr>
                  <th className="p-3">Symbol</th>
                  <th className="p-3">Entry Date</th>
                  <th className="p-3">Exit Date</th>
                  <th className="p-3">Trigger Signal</th>
                  <th className="p-3">Shares</th>
                  <th className="p-3">Entry</th>
                  <th className="p-3">Exit</th>
                  <th className="p-3">Return %</th>
                  <th className="p-3">Realized PnL</th>
                  <th className="p-3">Hold Days</th>
                  <th className="p-3">Exit Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-200">
                {closedJournal.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="p-6 text-center text-slate-500">
                      No trades closed yet. When daily market quotes hit targets or stop-loss, executions will automatically log here.
                    </td>
                  </tr>
                ) : (
                  closedJournal.map((t, idx) => (
                    <tr key={idx} className="hover:bg-slate-800/30">
                      <td className="p-3 font-bold text-white">{t.symbol}</td>
                      <td className="p-3 font-mono text-slate-400">{t.entryDate}</td>
                      <td className="p-3 font-mono text-slate-400">{t.exitDate}</td>
                      <td className="p-3">
                        <div className="flex flex-wrap gap-1">
                          {(t.triggers || []).map((tr, i) => (
                            <span key={i} className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                              {tr}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="p-3 font-mono">{t.shares}</td>
                      <td className="p-3 font-mono">Rs. {t.entryPrice}</td>
                      <td className="p-3 font-mono">Rs. {t.exitPrice}</td>
                      <td className={`p-3 font-mono font-bold ${(Number(t.returnPct) || 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        {Number.isFinite(Number(t.returnPct)) ? `${Number(t.returnPct) >= 0 ? '+' : ''}${Number(t.returnPct)}%` : '—'}
                      </td>
                      <td className={`p-3 font-mono font-bold ${(Number(t.realizedPnl) || 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        {Number.isFinite(Number(t.realizedPnl)) ? `Rs. ${Number(t.realizedPnl).toLocaleString()}` : '—'}
                      </td>
                      <td className="p-3 font-mono">{t.holdSessions}d</td>
                      <td className="p-3 text-slate-300">{t.exitReason}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : activeTab === 'attribution' ? (
        /* Signal Attribution: Which Signals Earn or Lose Money */
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
            <h3 className="text-sm font-bold text-white">Signal Performance Attribution Matrix</h3>
            <p className="mt-1 text-xs text-slate-400">
              Quantifies exactly which quantitative sub-signals create alpha vs which signals produce drag or losses.
            </p>

            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 bg-slate-950/40 text-slate-400">
                  <tr>
                    <th className="p-3">Signal Name</th>
                    <th className="p-3">Trades Triggered</th>
                    <th className="p-3">Win Rate %</th>
                    <th className="p-3">Profit Factor</th>
                    <th className="p-3">Avg Return %</th>
                    <th className="p-3">Net Realized PnL</th>
                    <th className="p-3">Quantitative Edge Verdict</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 text-slate-200">
                  {Object.keys(attribution).length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-6 text-center text-slate-500">
                        Insufficient closed trades to compute statistical signal attribution.
                      </td>
                    </tr>
                  ) : (
                    Object.values(attribution).map((item, idx) => (
                      <tr key={idx} className="hover:bg-slate-800/30">
                        <td className="p-3 font-bold text-white">
                          <span className="rounded-md border border-slate-700 bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-orange-300">
                            {item.signal}
                          </span>
                        </td>
                        <td className="p-3 font-mono">{item.tradesCount}</td>
                        <td className={`p-3 font-mono font-bold ${item.winRatePct >= 55 ? 'text-emerald-400' : 'text-amber-400'}`}>
                          {item.winRatePct}% ({item.wins}W / {item.losses}L)
                        </td>
                        <td className="p-3 font-mono">{item.profitFactor}x</td>
                        <td className={`p-3 font-mono font-bold ${(Number(item.avgReturnPct) || 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                          {Number.isFinite(Number(item.avgReturnPct)) ? `${Number(item.avgReturnPct) >= 0 ? '+' : ''}${Number(item.avgReturnPct)}%` : '—'}
                        </td>
                        <td className={`p-3 font-mono font-bold ${(Number(item.netPnlNpr) || 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                          {Number.isFinite(Number(item.netPnlNpr)) ? `Rs. ${Number(item.netPnlNpr).toLocaleString()}` : '—'}
                        </td>
                        <td className="p-3">
                          {item.edgeVerdict === 'HIGH_ALPHA_SIGNAL' && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[10px] font-bold text-emerald-400 border border-emerald-500/30">
                              🟢 High Alpha Edge
                            </span>
                          )}
                          {item.edgeVerdict === 'POSITIVE_EDGE' && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-blue-500/10 px-2.5 py-0.5 text-[10px] font-bold text-blue-400 border border-blue-500/30">
                              🔵 Positive Edge
                            </span>
                          )}
                          {item.edgeVerdict === 'DRAG_LOSS_SIGNAL' && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-red-500/10 px-2.5 py-0.5 text-[10px] font-bold text-red-400 border border-red-500/30">
                              🔴 Drag / Loss Driver
                            </span>
                          )}
                          {item.edgeVerdict === 'NEUTRAL' && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2.5 py-0.5 text-[10px] font-medium text-slate-400">
                              ⚪ Neutral
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : activeTab === 'positions' ? (
        /* Active Holdings Table */
        <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/60 shadow-sm">
          <div className="border-b border-slate-800 p-4">
            <h3 className="text-sm font-bold text-white">Open Simulated Positions</h3>
            <p className="text-xs text-slate-400">Active paper trades held under NEPSE T+2 Demat settlement rules & 4-stage trailing ratchets</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-950/40 text-slate-400">
                <tr>
                  <th className="p-3">Symbol</th>
                  <th className="p-3">Sector</th>
                  <th className="p-3">Entry Date</th>
                  <th className="p-3">Shares</th>
                  <th className="p-3">Entry Price</th>
                  <th className="p-3">Trailing Stop-Loss</th>
                  <th className="p-3">Target 1</th>
                  <th className="p-3">Target 2</th>
                  <th className="p-3">Ratchet Stage</th>
                  <th className="p-3">Hold Days</th>
                  <th className="p-3">T+2 Demat Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-200">
                {openPositions.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="p-6 text-center text-slate-500">
                      No active open positions currently held.
                    </td>
                  </tr>
                ) : (
                  openPositions.map((pos, idx) => {
                    const effectiveStop = pos.currentStopLoss ?? pos.stopLoss;
                    const stage = pos.ratchetStage || (pos.t1Banked ? 'PROFIT_LOCKED' : 'INITIAL_RISK');
                    return (
                      <tr key={idx} className="hover:bg-slate-800/30">
                        <td className="p-3 font-bold text-white">{pos.symbol}</td>
                        <td className="p-3 text-slate-400">{pos.sector}</td>
                        <td className="p-3 font-mono">{pos.entryDate}</td>
                        <td className="p-3 font-mono">
                          {pos.shares}
                          {pos.t1Banked && (
                            <span className="ml-1 text-[10px] text-amber-400 font-semibold">(50% Banked)</span>
                          )}
                        </td>
                        <td className="p-3 font-mono">Rs. {pos.entryPrice}</td>
                        <td className="p-3 font-mono font-semibold text-amber-300">
                          Rs. {effectiveStop}
                          {pos.initialStopLoss && pos.initialStopLoss !== effectiveStop && (
                            <span className="block text-[10px] font-normal text-slate-500 line-through">
                              Init: Rs. {pos.initialStopLoss}
                            </span>
                          )}
                        </td>
                        <td className="p-3 font-mono text-emerald-400">Rs. {pos.target1}</td>
                        <td className="p-3 font-mono text-emerald-300">Rs. {pos.target2}</td>
                        <td className="p-3">
                          {stage === 'BREAKEVEN_LOCKED' && (
                            <span className="inline-flex items-center gap-1 rounded bg-cyan-950/60 px-2 py-0.5 text-[10px] font-semibold text-cyan-400 border border-cyan-800">
                              <Anchor size={10} /> Breakeven Armor
                            </span>
                          )}
                          {stage === 'PROFIT_LOCKED' && (
                            <span className="inline-flex items-center gap-1 rounded bg-amber-950/60 px-2 py-0.5 text-[10px] font-semibold text-amber-400 border border-amber-800">
                              <DollarSign size={10} /> Profit Locked (+1R)
                            </span>
                          )}
                          {stage === 'RUNNER_COMPLETED' && (
                            <span className="inline-flex items-center gap-1 rounded bg-purple-950/60 px-2 py-0.5 text-[10px] font-semibold text-purple-400 border border-purple-800">
                              <Target size={10} /> Runner Exited
                            </span>
                          )}
                          {(stage === 'INITIAL_RISK' || !stage) && (
                            <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300 border border-slate-700">
                              <ShieldCheck size={10} className="text-red-400" /> Initial Risk
                            </span>
                          )}
                        </td>
                        <td className="p-3 font-mono">{pos.holdSessions ?? 0}d</td>
                        <td className="p-3">
                          {(pos.holdSessions ?? 0) >= SETTLEMENT_CYCLE.sellableDays ? (
                            <span className="inline-flex items-center gap-1 rounded bg-emerald-950/60 px-2 py-0.5 text-[10px] text-emerald-400 border border-emerald-800">
                              <CheckCircle2 size={10} /> Cleared Demat
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded bg-amber-950/60 px-2 py-0.5 text-[10px] text-amber-400 border border-amber-800">
                              <Clock size={10} /> T+{pos.holdSessions ?? 0} Lock
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : activeTab === 'picks' ? (
        /* Daily Logged Picks */
        <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/60 shadow-sm">
          <div className="border-b border-slate-800 p-4">
            <h3 className="text-sm font-bold text-white">Daily Recorded Selection Picks</h3>
            <p className="text-xs text-slate-400">Complete archive of Buy, Watch, and Avoid decisions from the scoring engine</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-950/40 text-slate-400">
                <tr>
                  <th className="p-3">Date</th>
                  <th className="p-3">Symbol</th>
                  <th className="p-3">Decision</th>
                  <th className="p-3">Composite Score</th>
                  <th className="p-3">Confidence</th>
                  <th className="p-3">Entry Zone</th>
                  <th className="p-3">Stop-Loss</th>
                  <th className="p-3">Targets (T1 / T2)</th>
                  <th className="p-3">Signals / Rejection Reasons</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-slate-200">
                {dailyPicks.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="p-6 text-center text-slate-500">
                      No picks logged yet. Run the selection engine to record daily recommendations.
                    </td>
                  </tr>
                ) : (
                  dailyPicks.map((pick, idx) => (
                    <tr key={idx} className="hover:bg-slate-800/30">
                      <td className="p-3 font-mono text-slate-400">{pick.date}</td>
                      <td className="p-3 font-bold text-white">{pick.symbol}</td>
                      <td className="p-3">
                        <span className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                          pick.action === 'BUY'
                            ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40'
                            : pick.action === 'WATCH'
                            ? 'bg-amber-500/20 text-amber-400 border border-amber-500/40'
                            : 'bg-red-500/20 text-red-400 border border-red-500/40'
                        }`}>
                          {pick.action}
                        </span>
                      </td>
                      <td className="p-3 font-mono font-bold text-slate-100">{pick.compositeScore} / 100</td>
                      <td className="p-3 font-mono text-slate-300">{pick.confidence}%</td>
                      <td className="p-3 font-mono text-slate-300">
                        {Array.isArray(pick.entryZone) && pick.entryZone.length >= 2 && pick.entryZone[0] != null && pick.entryZone[1] != null ? `Rs. ${pick.entryZone[0]} – ${pick.entryZone[1]}` : '—'}
                      </td>
                      <td className="p-3 font-mono text-red-400">{pick.stopLoss ? `Rs. ${pick.stopLoss}` : '—'}</td>
                      <td className="p-3 font-mono text-emerald-400">
                        {pick.target1 ? `Rs. ${pick.target1}${pick.target2 != null ? ` / ${pick.target2}` : ''}` : '—'}
                      </td>
                      <td className="p-3 text-[11px] text-slate-400">
                        {pick.rejectionReasons && pick.rejectionReasons.length > 0 ? (
                          <span className="text-red-400">{pick.rejectionReasons[0]}</span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {(pick.triggers || []).map((tr, i) => (
                              <span key={i} className="rounded bg-slate-800 px-1 py-0.5 text-[10px] text-slate-300">
                                {tr}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : activeTab === 'h8track' ? (
        <div className="space-y-4">
          <div className="rounded-2xl border border-amber-500/40 bg-amber-950/25 p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-amber-300 font-bold text-sm">
                <AlertTriangle size={16} />
                <span>PAPER-TRADE ONLY — H8 Grand Hybrid Forward Validation (2–3 Months Required)</span>
              </div>
              <p className="text-xs text-amber-100/80">
                H8 (Dots #8 Churn &lt;35% OR Mom RS≥67 + 5D NB3≥15% + Churn &lt;30%, +8% TP / -8% SL / 40d) was designed after viewing 2023–2026 results.
                Log it side-by-side here against H3 (Dots #8 + Churn &lt;35%, +6% TP / -10% SL) before committing real capital.
              </p>
            </div>
            <button
              onClick={handleRunH8Step}
              disabled={steppingH8}
              className="shrink-0 flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/20 px-3.5 py-2 text-xs font-bold text-amber-200 hover:bg-amber-500/30 disabled:opacity-50 cursor-pointer"
            >
              <Play size={13} className={steppingH8 ? 'animate-spin' : ''} />
              <span>{steppingH8 ? 'Stepping H8 vs H3...' : 'Run H8 Paper Step'}</span>
            </button>
          </div>

          {h8Track ? (
            <>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {[h8Track.h8, h8Track.h3].filter(Boolean).map((sl: any) => (
                  <div key={sl.id} className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-bold text-white">{sl.label}</span>
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                        Last Step: {sl.lastSteppedDate || 'Not stepped yet'}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400">{sl.rules?.entry} · <strong>{sl.rules?.exit}</strong></div>
                    <div className="grid grid-cols-4 gap-2 pt-1 text-xs font-mono">
                      <div className="rounded-lg bg-slate-950/60 p-2 border border-slate-800">
                        <div className="text-[10px] text-slate-400">Equity</div>
                        <div className="font-bold text-white">Rs. {(sl.summary?.equity || 0).toLocaleString()}</div>
                      </div>
                      <div className="rounded-lg bg-slate-950/60 p-2 border border-slate-800">
                        <div className="text-[10px] text-slate-400">Live Ret</div>
                        <div className={`font-bold ${(sl.summary?.totalReturnPct || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {(sl.summary?.totalReturnPct || 0) >= 0 ? '+' : ''}{sl.summary?.totalReturnPct ?? 0}%
                        </div>
                      </div>
                      <div className="rounded-lg bg-slate-950/60 p-2 border border-slate-800">
                        <div className="text-[10px] text-slate-400">Live WR</div>
                        <div className="font-bold text-sky-300">
                          {sl.summary?.winRatePct != null ? `${sl.summary.winRatePct}%` : '—'} ({sl.summary?.closedCount || 0})
                        </div>
                      </div>
                      <div className="rounded-lg bg-slate-950/60 p-2 border border-slate-800">
                        <div className="text-[10px] text-slate-400">Open</div>
                        <div className="font-bold text-amber-300">{sl.summary?.openCount || 0} / 5</div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/60">
                <div className="border-b border-slate-800 p-4 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-white">
                      Live H8 Paper-Only Candidates ({h8Track.asOfDate || 'Latest'})
                    </h3>
                    <p className="text-xs text-slate-400">
                      FastGate Exposure: <strong>{Math.round(Number(h8Track.fastGate?.exposure ?? 0) * 100)}%</strong> ({h8Track.fastGate?.regime || 'NEUTRAL'}) · Max 5 slots, 20% cap/stock, strict -8% stop.
                    </p>
                  </div>
                  <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                    h8Track.fastGateActive
                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                      : 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                  }`}>
                    {h8Track.fastGateActive ? 'FastGate Active (Paper Entries Open)' : 'FastGate 0% — Cash Protection (Standby Only)'}
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-800 bg-slate-950/40 text-slate-400">
                      <tr>
                        <th className="p-3">Symbol</th>
                        <th className="p-3">Sleeve</th>
                        <th className="p-3 text-right">LTP</th>
                        <th className="p-3 text-right">RS 63D</th>
                        <th className="p-3 text-right">5D NB3</th>
                        <th className="p-3 text-right">5D Churn</th>
                        <th className="p-3 text-right">H8 TP (+8%)</th>
                        <th className="p-3 text-right">H8 SL (-8%)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60 text-slate-200 font-mono">
                      {(h8Track.h8Candidates?.length > 0 ? h8Track.h8Candidates : (h8Track.standbyCandidates || [])).length === 0 ? (
                        <tr>
                          <td colSpan={8} className="p-6 text-center text-slate-500 font-sans">
                            No H8 paper candidates qualified on {h8Track.asOfDate || 'the latest session'}.
                          </td>
                        </tr>
                      ) : (
                        (h8Track.h8Candidates?.length > 0 ? h8Track.h8Candidates : h8Track.standbyCandidates).map((c: any) => (
                          <tr key={c.symbol} className="hover:bg-slate-800/30">
                            <td className="p-3 font-bold text-white font-sans">{c.symbol} <span className="text-[10px] text-slate-400 font-normal">({c.sector})</span></td>
                            <td className="p-3 font-sans">
                              <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                c.sleeve === 'DOTS8_CHURN35' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-sky-500/20 text-sky-300'
                              }`}>
                                {c.sleeve === 'DOTS8_CHURN35' ? 'Dots #8 + Churn<35%' : 'Mom RS≥67 + Broker E1'}
                              </span>
                            </td>
                            <td className="p-3 text-right text-white font-bold">Rs. {c.ltp}</td>
                            <td className="p-3 text-right text-sky-300">{c.rs63 ?? '—'}</td>
                            <td className="p-3 text-right text-emerald-300">{c.nb3_5dPct != null ? `${c.nb3_5dPct}%` : '—'}</td>
                            <td className="p-3 text-right text-emerald-400">{c.churn5dPct != null ? `${c.churn5dPct}%` : '—'}</td>
                            <td className="p-3 text-right text-emerald-400">Rs. {c.tpPriceH8}</td>
                            <td className="p-3 text-right text-rose-400">Rs. {c.slPriceH8}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          ) : h8Error ? (
            <div className="rounded-2xl border border-rose-500/30 bg-rose-950/20 p-5 text-center space-y-2">
              <div className="text-xs text-rose-300 font-semibold">Failed to load H8 Paper-Only tracker: {h8Error}</div>
              <button
                type="button"
                onClick={() => loadH8Track()}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold text-white cursor-pointer"
              >
                Retry Load
              </button>
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6 text-center text-xs text-slate-400">
              Loading H8 Paper-Only forward tracker...
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
export default PaperTradingJournalScreen;
