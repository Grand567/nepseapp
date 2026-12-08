import React from 'react';
import {
  Bell, CheckCircle2, Shield, TrendingUp, AlertTriangle, X,
  ArrowUpRight, Share2, Copy, ExternalLink, Activity, Target, Lock, Zap
} from 'lucide-react';
import { getUserConfiguredCapital, calculateDynamicPositionSizing } from '../utils/dynamicCapitalEngine';

export interface SmartAlertData {
  id?: string;
  symbol: string;
  ltp: number;
  body?: string;
  vwap?: number;
  triggeredAt?: string;
  buyZone?: {
    low: number;
    high: number;
    statusText?: string;
  };
  dominantBrokersText?: string;
  concentrationPct?: number;
  topBuyerBrokers?: Array<{
    broker: string;
    name?: string;
    buyQty?: number;
    buyAmt?: number;
  }>;
  sellerStatus?: string;
  target1?: number;
  target2?: number;
  stopLoss?: number;
  riskRewardRatio?: number;
}

interface InstitutionalAlertCardModalProps {
  alert: SmartAlertData | null;
  isOpen: boolean;
  onClose: () => void;
  onOpenRadar?: (symbol: string) => void;
}

export const InstitutionalAlertCardModal: React.FC<InstitutionalAlertCardModalProps> = ({
  alert,
  isOpen,
  onClose,
  onOpenRadar
}) => {
  if (!isOpen || !alert || !alert.symbol) return null;

  const sym = alert.symbol;
  const ltp = Number(alert.ltp || 0);
  const buyLow = Number(alert.buyZone?.low || 0);
  const buyHigh = Number(alert.buyZone?.high || 0);
  const hasBuyZone = buyLow > 0 && buyHigh > 0;
  const isInsideBuyZone = hasBuyZone && ltp >= buyLow && ltp <= buyHigh;
  const brokersText = alert.dominantBrokersText || alert.body || 'Smart Money Accumulation Flow';
  const concentration = alert.concentrationPct || 0;
  const target1 = Number(alert.target1 || 0);
  const target2 = Number(alert.target2 || 0);
  const stopLoss = Number(alert.stopLoss || 0);
  const isValidRisk = ltp > 0 && stopLoss > 0 && ltp > stopLoss && target1 > ltp;
  const rr = alert.riskRewardRatio != null
    ? Number(alert.riskRewardRatio)
    : (isValidRisk ? +((target1 - ltp) / (ltp - stopLoss)).toFixed(2) : 0);

  const triggeredLabel = alert.triggeredAt && !isNaN(new Date(alert.triggeredAt).getTime())
    ? `${new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kathmandu', hour: '2-digit', minute: '2-digit', hour12: true }).format(new Date(alert.triggeredAt))} NPT`
    : 'Timestamp N/A';

  const copySummary = () => {
    const text = `🔔 DRAVYASHREE ALERT: ${sym} is Ready for Entry\n` +
      `LTP: NPR ${ltp > 0 ? ltp.toFixed(2) : '—'} ${hasBuyZone ? `(Inside Buy Zone: NPR ${buyLow} - ${buyHigh})` : ''}\n` +
      `${brokersText} absorbing ${concentration}% of morning float. Seller volume dry.\n` +
      `Target: ${target1 > 0 ? `NPR ${target1}${target2 > 0 ? ` - ${target2}` : ''}` : '—'} | Stop-Loss: ${stopLoss > 0 ? `NPR ${stopLoss}` : '—'} ${isValidRisk ? `(R:R ${rr}:1)` : ''}\n` +
      `Dravyashree Smart Institutional Alert`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (_) {}
      document.body.removeChild(ta);
    }
  };

  return (
    <div 
      className="fixed inset-0 z-[99995] flex items-center justify-center p-3 sm:p-4 bg-slate-950/80 backdrop-blur-md animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div 
        className="w-full max-w-lg bg-slate-900 border border-emerald-500/30 rounded-2xl shadow-2xl shadow-emerald-950/50 overflow-hidden flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 sm:p-5 bg-gradient-to-r from-emerald-950/80 via-slate-900 to-slate-900 border-b border-emerald-500/20 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400 shadow-inner">
              <Bell className="w-5 h-5 animate-pulse" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-black text-white tracking-wide">{sym}</h3>
                <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                  Ready for Entry
                </span>
              </div>
              <p className="text-xs text-slate-400">Institutional Setup Triggered</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/80 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto">
          {/* Mobile Push Notification Mockup Card */}
          <div className="p-3.5 bg-slate-950/90 rounded-xl border border-emerald-500/40 shadow-inner relative overflow-hidden">
            <div className="absolute top-0 right-0 w-24 h-24 bg-emerald-500/10 rounded-full blur-2xl pointer-events-none" />
            <div className="flex items-start gap-2.5">
              <span className="text-xl">🔔</span>
              <div className="flex-1">
                <div className="text-sm font-bold text-white flex items-center justify-between">
                  <span>Dravyashree Alert: {sym} is Ready for Entry</span>
                  <span className="text-[10px] text-slate-400 font-mono">{triggeredLabel}</span>
                </div>
                <div className="mt-1 text-xs font-semibold text-emerald-400">
                  LTP: {ltp > 0 ? `NPR ${ltp.toFixed(2)}` : '—'} {hasBuyZone ? <span className="text-slate-300 font-normal">(Buy Zone: {buyLow} - {buyHigh})</span> : null}
                </div>
                <div className="mt-1 text-xs text-slate-300 leading-relaxed">
                  {brokersText} absorbing <strong className="text-emerald-300">{concentration}%</strong> of morning float. Seller volume dry.
                </div>
                <div className="mt-1.5 text-xs font-mono font-medium text-amber-300 flex items-center gap-2">
                  <span>Target: {target1 > 0 ? `NPR ${target1}${target2 > 0 ? ` - ${target2}` : ''}` : '—'}</span>
                  <span className="text-slate-600">|</span>
                  <span className="text-rose-400">Stop-Loss: {stopLoss > 0 ? `NPR ${stopLoss}` : '—'}</span>
                </div>
              </div>
            </div>
          </div>

          {/* 3 Core Criteria Verification Badges */}
          <div className="space-y-2">
            <div className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
              3 Simultaneous Institutional Criteria Verified
            </div>

            {/* Condition 1: Price in Base */}
            <div className="p-3 rounded-xl bg-slate-800/60 border border-slate-700/60 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                {isInsideBuyZone ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                )}
                <div>
                  <div className="text-xs font-bold text-slate-200">Condition 1: Price in Base</div>
                  <div className="text-[11px] text-slate-400">
                    {hasBuyZone ? `LTP NPR ${ltp > 0 ? ltp.toFixed(2) : '—'} within [${buyLow}, ${buyHigh}] buy zone` : 'Buy zone pending verification'}
                  </div>
                </div>
              </div>
              <span className="text-xs font-bold font-mono text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                {hasBuyZone ? `${buyLow} - ${buyHigh}` : '—'}
              </span>
            </div>

            {/* Condition 2: Buyer Concentration */}
            <div className="p-3 rounded-xl bg-slate-800/60 border border-slate-700/60 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                {concentration >= 50 ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                )}
                <div>
                  <div className="text-xs font-bold text-slate-200">Condition 2: Buyer Concentration &gt; 50%</div>
                  <div className="text-[11px] text-slate-400">
                    {brokersText} dominating intraday buy tickets
                  </div>
                </div>
              </div>
              <span className="text-xs font-bold font-mono text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                {concentration}% BCR₃
              </span>
            </div>

            {/* Condition 3: Seller Volume Dry */}
            <div className="p-3 rounded-xl bg-slate-800/60 border border-slate-700/60 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                {alert.sellerStatus || alert.topBuyerBrokers ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                )}
                <div>
                  <div className="text-xs font-bold text-slate-200">Condition 3: Seller Volume Dry</div>
                  <div className="text-[11px] text-slate-400">
                    {alert.sellerStatus || 'Exhaustion at support (< 20-day average)'}
                  </div>
                </div>
              </div>
              <span className="text-xs font-bold font-mono text-cyan-400 bg-cyan-500/10 px-2 py-0.5 rounded border border-cyan-500/20">
                Supply Cleared
              </span>
            </div>
          </div>

          {/* Execution Matrix (Targets & Stop-Loss) */}
          <div className="grid grid-cols-3 gap-2 pt-1">
            <div className="p-3 rounded-xl bg-slate-800/40 border border-slate-700/50 text-center">
              <div className="text-[10px] text-slate-400 font-semibold uppercase">Stop Loss</div>
              <div className="mt-1 text-sm font-black font-mono text-rose-400">{stopLoss > 0 ? `NPR ${stopLoss}` : '—'}</div>
              <div className="text-[10px] text-rose-500/80 font-mono mt-0.5">
                {ltp > 0 && stopLoss > 0 ? `-${(((ltp - stopLoss) / ltp) * 100).toFixed(1)}%` : '—'}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-800/40 border border-emerald-500/30 text-center">
              <div className="text-[10px] text-slate-400 font-semibold uppercase">Target 1</div>
              <div className="mt-1 text-sm font-black font-mono text-emerald-400">{target1 > 0 ? `NPR ${target1}` : '—'}</div>
              <div className="text-[10px] text-emerald-500/80 font-mono mt-0.5">
                {ltp > 0 && target1 > 0 ? `+${(((target1 - ltp) / ltp) * 100).toFixed(1)}%` : '—'}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-800/40 border border-slate-700/50 text-center">
              <div className="text-[10px] text-slate-400 font-semibold uppercase">Target 2</div>
              <div className="mt-1 text-sm font-black font-mono text-emerald-300">{target2 > 0 ? `NPR ${target2}` : '—'}</div>
              <div className="text-[10px] text-emerald-500/80 font-mono mt-0.5">
                {ltp > 0 && target2 > 0 ? `+${(((target2 - ltp) / ltp) * 100).toFixed(1)}%` : '—'}
              </div>
            </div>
          </div>

          {/* Risk Reward Banner */}
          <div className="px-3.5 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-between text-xs">
            <span className="text-slate-300 font-medium">Asymmetric Risk-Reward</span>
            <span className="text-emerald-400 font-bold font-mono">{isValidRisk ? `1 : ${rr}` : '—'}</span>
          </div>

          {/* Dynamic Capital & Position Sizing Section */}
          {(() => {
            const userCap = getUserConfiguredCapital();
            const dynSizing = calculateDynamicPositionSizing({
              userCapital: userCap,
              entryPrice: ltp,
              stopLoss,
              target1,
              target2
            });
            if (!dynSizing) return null;
            return (
              <div className="p-3.5 rounded-xl bg-slate-950/70 border border-indigo-500/30 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-1.5 text-indigo-300 font-bold">
                    <Zap className="w-3.5 h-3.5 text-indigo-400" />
                    <span>Dynamic Capital Allocation ({dynSizing.tierName})</span>
                  </div>
                  <span className="text-[11px] font-mono text-emerald-400 font-bold">
                    Rs. {userCap.toLocaleString()} Portfolio
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                    <span className="text-[10px] text-slate-400 block">Recommended Order</span>
                    <span className="text-sm font-black font-mono text-white">
                      {dynSizing.finalKitta} Kitta
                    </span>
                    <span className="text-[10px] text-slate-500 block">
                      Deploy: Rs. {dynSizing.deployedCapital.toLocaleString()} ({dynSizing.capitalAllocationPct}%)
                    </span>
                  </div>

                  <div className="p-2 rounded-lg bg-slate-900 border border-slate-800">
                    <span className="text-[10px] text-slate-400 block">Max Risk &amp; Fee Tier</span>
                    <span className="text-sm font-black font-mono text-rose-400">
                      Rs. {dynSizing.actualRiskRupees.toLocaleString()}
                    </span>
                    <span className="text-[10px] text-cyan-400 font-mono block">
                      Fee: {dynSizing.commissionTierText} | CGT: {dynSizing.cgtRateText}
                    </span>
                  </div>
                </div>

                <div className="text-[11px] text-slate-300 bg-slate-900/80 p-2 rounded-lg border border-slate-800/80 flex items-center justify-between">
                  <span>🎯 <b>Scale-Out:</b> Sell {dynSizing.scaleOutKitta} Kitta at T1</span>
                  <span className="text-amber-300 font-mono">Move SL ➔ Rs. {dynSizing.breakevenStopLoss}</span>
                </div>

                <div className="text-[10px] text-slate-500 flex items-center justify-between font-mono pt-1">
                  <span>🌐 Universal Multiplier:</span>
                  <span className="text-slate-300 font-bold">{dynSizing.kittaPer1Lakh} Kitta per Rs. 1 Lakh</span>
                </div>
              </div>
            );
          })()}
        </div>

        {/* Action Buttons */}
        <div className="p-4 bg-slate-950 border-t border-slate-800 flex items-center gap-3">
          <button
            onClick={() => {
              onClose();
              if (onOpenRadar) onOpenRadar(sym);
            }}
            className="flex-1 py-3 px-4 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-900/40 transition-all active:scale-[0.98]"
          >
            <Activity className="w-4 h-4" />
            <span>Open in Accumulation Radar</span>
          </button>

          <button
            onClick={copySummary}
            className="p-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition-colors"
            title="Copy Setup Summary"
          >
            <Copy className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};

export default InstitutionalAlertCardModal;
