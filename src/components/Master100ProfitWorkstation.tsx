import React, { useState, useMemo, useEffect } from 'react';
import {
  Crown, Target, Shield, ShieldAlert, ShieldCheck, Zap, Flame, Award,
  TrendingUp, TrendingDown, Clock, CheckCircle2, XCircle, AlertTriangle,
  Copy, Check, Calculator, DollarSign, ArrowUpRight, ArrowDownRight,
  RefreshCw, BarChart3, HelpCircle, Layers, FileText, ChevronRight,
  ExternalLink, Compass, Activity, Eye, Info, Sparkles, Filter, Lock,
  Bell, Send, MessageSquare
} from 'lucide-react';

import {
  runMasterGuideAudit,
  evaluateMasterStock,
  calculateNetTradeGain,
  computeMasterPositionSizing,
  type MasterStockEvaluation,
  type MasterAuditReport
} from '../utils/masterProfitEngine';

import { getDetailedMarketStatus } from '../utils/nepseCalendar';
import { getProxyBase, fetchMarketWideBrokerSummaryMap } from '../utils/liveData';
import { AlphaCommandCenter } from './AlphaCommandCenter';
import { Capacitor } from '@capacitor/core';
import { openExternalUrl } from '../utils/externalLinks';
import { addToWatchlist } from '../utils/watchlist';

interface Master100ProfitWorkstationProps {
  stocks?: any[];
  indices?: any;
  onSelectStock?: (stock: any) => void;
}

const CAPITAL_PRESETS = [100000, 50000, 200000, 500000];

export function Master100ProfitWorkstation({
  stocks: rawStocks = [],
  indices: rawIndices = {},
  onSelectStock
}: Master100ProfitWorkstationProps) {
  const stocks = Array.isArray(rawStocks) ? rawStocks : [];
  const indices = (rawIndices && typeof rawIndices === 'object') ? rawIndices : {};
  // Sizing & Portfolio capital (default to 1 Lakh / NPR 100,000)
  const [portfolioCapital, setPortfolioCapital] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('master_guide_capital');
      if (saved) return Number(saved) || 100000;
    } catch (_) {}
    return 100000;
  });

  const [riskTolerancePct, setRiskTolerancePct] = useState<number>(1.5); // Strict 1.5% risk default (Rs. 1,500 on 100K)
  const [selectedStockSymbol, setSelectedStockSymbol] = useState<string | null>(null);
  const [copySuccess, setCopySuccess] = useState(false);
  const [watchlistSuccess, setWatchlistSuccess] = useState(false);
  const [activeViewTab, setActiveViewTab] = useState<'alpha_desk' | 'blueprint' | 'matrix' | 'leaderboard' | 'exits' | 'simulator' | 'telegram'>('alpha_desk');
  const [leaderboardTrackFilter, setLeaderboardTrackFilter] = useState<'all' | 'growth' | 'bluechip' | 'bounce'>('all');

  // Telegram Alert State
  const [telegramStatus, setTelegramStatus] = useState<{ isConfigured: boolean; enabled: boolean; maskedToken: string; hasChatId?: boolean; maskedChatId?: string; chatId?: string } | null>(null);
  const [telegramToken, setTelegramToken] = useState('');
  const [telegramAdminKey, setTelegramAdminKey] = useState('');
  const [telegramChatId, setTelegramChatId] = useState(() => {
    try {
      return localStorage.getItem('drabyashree_telegram_chat_id') || '';
    } catch {
      return '';
    }
  });
  const [telegramTesting, setTelegramTesting] = useState(false);
  const [telegramTestMsg, setTelegramTestMsg] = useState<{ type: 'success' | 'error'; text: string; link?: string; linkText?: string } | null>(null);
  const [telegramSaving, setTelegramSaving] = useState(false);

  const buildTelegramHeaders = () => ({
    'Content-Type': 'application/json',
    ...(telegramAdminKey.trim() ? { 'x-admin-key': telegramAdminKey.trim() } : {})
  });

  const cleanBotToken = (raw: string) => {
    if (!raw) return '';
    return raw.replace(/\s+/g, '').replace(/^bot/i, '').replace(/["']/g, '');
  };

  useEffect(() => {
    // Purge any legacy plaintext bot token left in browser storage
    try { localStorage.removeItem('drabyashree_telegram_token'); } catch {}

    const fetchTgStatus = async () => {
      try {
        const base = getProxyBase();
        const res = await fetch(`${base}/api/telegram/status`);
        const text = await res.text();
        if (text) {
          const data = JSON.parse(text);
          if (data && data.success) {
            setTelegramStatus(data);
            if (data.chatId && !telegramChatId) {
              setTelegramChatId(String(data.chatId));
              try { localStorage.setItem('drabyashree_telegram_chat_id', String(data.chatId)); } catch {}
            }
          }
        }
      } catch (_) {}
    };
    fetchTgStatus();
  }, []);

  const handleSaveTelegram = async () => {
    setTelegramTestMsg(null);
    const token = cleanBotToken(telegramToken);
    const chat = String(telegramChatId || '').trim();

    // Persist only non-secret Chat ID locally; bot token stays memory-only until saved on server
    try {
      if (chat) localStorage.setItem('drabyashree_telegram_chat_id', chat);
    } catch {}

    if (!token && !telegramStatus?.isConfigured) {
      setTelegramTestMsg({ type: 'error', text: '⚠️ Please enter your Bot Token from @BotFather before saving.' });
      return;
    }

    setTelegramSaving(true);

    try {
      const base = getProxyBase();
      const payload: any = { chatId: chat, enabled: true };
      if (token) payload.botToken = token;
      const res = await fetch(`${base}/api/telegram/config`, {
        method: 'POST',
        headers: buildTelegramHeaders(),
        body: JSON.stringify(payload)
      });
      const text = await res.text();
      let data: any = null;
      try { data = text ? JSON.parse(text) : null; } catch {}
      if (data && data.success) {
        setTelegramToken('');
        setTelegramTestMsg({ type: 'success', text: data.message || '✅ Telegram Bot configuration saved successfully!' });
        try {
          const sRes = await fetch(`${base}/api/telegram/status`);
          const sText = await sRes.text();
          const sData = JSON.parse(sText);
          if (sData?.success) setTelegramStatus(sData);
        } catch {}
      } else {
        const errMsg = data?.error || data?.message || 'Failed to save configuration on server.';
        setTelegramTestMsg({ type: 'error', text: `⚠️ ${errMsg}` });
      }
    } catch (err: any) {
      setTelegramTestMsg({ type: 'error', text: `⚠️ Could not reach server: ${err.message || 'Network error'}` });
    } finally {
      setTelegramSaving(false);
    }
  };

  const handleTestTelegram = async () => {
    setTelegramTesting(true);
    setTelegramTestMsg(null);
    const token = cleanBotToken(telegramToken);
    const chat = String(telegramChatId || '').trim();

    const effectiveToken = token || (telegramStatus?.isConfigured ? 'SERVER_CONFIGURED' : '');
    const effectiveChat = chat || telegramStatus?.chatId || ((telegramStatus?.hasChatId || telegramStatus?.isConfigured) ? 'SERVER_CONFIGURED' : '');

    if (!effectiveToken || !effectiveChat) {
      setTelegramTestMsg({
        type: 'error',
        text: '⚠️ Both Bot Token and Chat ID are required. Please paste your token and click Auto-Detect.'
      });
      setTelegramTesting(false);
      return;
    }

    // Route test ping through secure backend proxy (prevents bot token leakage in URLs or client network traces)
    try {
      const base = getProxyBase();
      const payload: any = {};
      if (token) payload.botToken = token;
      if (chat) payload.chatId = chat;
      const res = await fetch(`${base}/api/telegram/test`, {
        method: 'POST',
        headers: buildTelegramHeaders(),
        body: JSON.stringify(payload)
      });
      const text = await res.text();
      let data: any = null;
      try { data = JSON.parse(text); } catch {}

      if (data && data.success) {
        setTelegramTestMsg({ type: 'success', text: '✅ Ping received on Telegram! Check your phone.' });
      } else {
        const errMsg = data?.error || data?.message || '';
        if (errMsg.toLowerCase().includes('unauthorized')) {
          setTelegramTestMsg({
            type: 'error',
            text: '❌ Telegram "Unauthorized": Bot Token is invalid or expired. Please check your token in @BotFather.'
          });
        } else if (errMsg.toLowerCase().includes('chat not found') || errMsg.toLowerCase().includes('forbidden')) {
          setTelegramTestMsg({
            type: 'error',
            text: '⚠️ Chat not found. Please open your bot on Telegram and tap START first so the bot can message you.'
          });
        } else {
          setTelegramTestMsg({
            type: 'error',
            text: errMsg || 'Failed to dispatch ping. Please confirm your bot token and chat ID.'
          });
        }
      }
    } catch (err: any) {
      setTelegramTestMsg({
        type: 'error',
        text: `⚠️ Network error: ${err.message || 'Unable to reach backend proxy'}. Please ensure the server is active.`
      });
    } finally {
      setTelegramTesting(false);
    }
  };

  const handleSendSampleAlert = async () => {
    setTelegramTesting(true);
    setTelegramTestMsg(null);
    try {
      const base = getProxyBase();
      const res = await fetch(`${base}/api/telegram/test-alert`, {
        method: 'POST',
        headers: buildTelegramHeaders(),
        body: JSON.stringify({
          symbol: inspectedStock?.symbol || 'HATHY',
          ltp: inspectedStock?.ltp || 420
        })
      });
      const text = await res.text();
      let data: any = null;
      try { data = JSON.parse(text); } catch {}
      if (data && data.success) {
        setTelegramTestMsg({ type: 'success', text: '🚀 Sample 100K Smart Alert sent to your Telegram!' });
      } else {
        setTelegramTestMsg({ type: 'error', text: data?.message || data?.error || 'Failed to dispatch sample alert.' });
      }
    } catch (err: any) {
      setTelegramTestMsg({ type: 'error', text: err.message || 'Failed to dispatch sample alert.' });
    } finally {
      setTelegramTesting(false);
    }
  };

  const handleSendMorningDigest = async () => {
    setTelegramTesting(true);
    setTelegramTestMsg(null);
    try {
      const base = getProxyBase();
      const res = await fetch(`${base}/api/telegram/dispatch-morning-digest`, {
        method: 'POST',
        headers: buildTelegramHeaders(),
        body: JSON.stringify({})
      });
      const text = await res.text();
      let data: any = null;
      try { data = JSON.parse(text); } catch {}
      if (data && data.success) {
        setTelegramTestMsg({
          type: 'success',
          text: `🌅 Morning Trading Digest dispatched! (${data.buyPicksCount || 0} BUY picks for ${data.sessionDate})`
        });
      } else {
        setTelegramTestMsg({ type: 'error', text: data?.reason || data?.error || 'Failed to dispatch morning digest.' });
      }
    } catch (err: any) {
      setTelegramTestMsg({ type: 'error', text: err.message || 'Failed to dispatch morning digest.' });
    } finally {
      setTelegramTesting(false);
    }
  };

  const [telegramDetecting, setTelegramDetecting] = useState(false);

  const handleAutoDetectChatId = async () => {
    setTelegramDetecting(true);
    setTelegramTestMsg(null);
    const token = cleanBotToken(telegramToken);

    if (!token) {
      setTelegramTestMsg({
        type: 'error',
        text: '⚠️ Please paste your Bot Token from @BotFather in the box above first.'
      });
      setTelegramDetecting(false);
      return;
    }

    // Route chat detection through backend proxy (prevents bot token leakage in URLs or client network traces)
    try {
      const base = getProxyBase();
      const res = await fetch(`${base}/api/telegram/detect-chat-id`, {
        method: 'POST',
        headers: buildTelegramHeaders(),
        body: JSON.stringify({ botToken: token })
      });
      const text = await res.text();
      let data: any = null;
      try { data = text ? JSON.parse(text) : null; } catch {}

      if (data && data.success && data.chatId) {
        const strId = String(data.chatId);
        setTelegramChatId(strId);
        try { localStorage.setItem('drabyashree_telegram_chat_id', strId); } catch {}
        setTelegramTestMsg({
          type: 'success',
          text: `🎯 Successfully detected Chat ID: ${strId}! Click "Save Settings" below.`
        });
      } else if (data && data.error) {
        setTelegramTestMsg({
          type: 'error',
          text: data.error,
          link: data.botLink || undefined,
          linkText: data.botUsername ? `👉 Open @${data.botUsername} in Telegram` : undefined
        });
      } else {
        setTelegramTestMsg({
          type: 'error',
          text: 'Please open your bot on Telegram, send "hello" or tap START, then tap Auto-Detect again!'
        });
      }
    } catch (err: any) {
      setTelegramTestMsg({
        type: 'error',
        text: err.message || 'Error connecting to Telegram. Please check your bot token.'
      });
    } finally {
      setTelegramDetecting(false);
    }
  };

  // Discord Alert State (100% Free - No SMS Fees)
  const [discordStatus, setDiscordStatus] = useState<{ isConfigured: boolean; enabled: boolean; maskedUrl: string } | null>(null);
  const [discordWebhookUrl, setDiscordWebhookUrl] = useState('');
  const [discordTesting, setDiscordTesting] = useState(false);
  const [discordTestMsg, setDiscordTestMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [discordSaving, setDiscordSaving] = useState(false);
  const [alertPlatformTab, setAlertPlatformTab] = useState<'discord' | 'telegram'>('discord');

  useEffect(() => {
    const fetchDiscordStatus = async () => {
      try {
        const base = getProxyBase();
        const res = await fetch(`${base}/api/discord/status`);
        const data = await res.json();
        if (data && data.success) {
          setDiscordStatus(data);
        }
      } catch (_) {}
    };
    fetchDiscordStatus();
  }, []);

  const handleSaveDiscord = async () => {
    setDiscordSaving(true);
    setDiscordTestMsg(null);
    const url = discordWebhookUrl.trim();
    if (url && !/^https:\/\/(canary\.|ptb\.)?discord\.com\/api\/webhooks\//i.test(url)) {
      setDiscordTestMsg({ type: 'error', text: '⚠️ Invalid Discord Webhook URL. It must begin with https://discord.com/api/webhooks/...' });
      setDiscordSaving(false);
      return;
    }
    try {
      const base = getProxyBase();
      const payload: any = { enabled: true };
      if (url) payload.webhookUrl = url;
      const res = await fetch(`${base}/api/discord/config`, {
        method: 'POST',
        headers: buildTelegramHeaders(),
        body: JSON.stringify(payload)
      });
      const text = await res.text();
      let data: any = null;
      try { data = text ? JSON.parse(text) : null; } catch {}
      if (res.ok && data?.success) {
        setDiscordWebhookUrl('');
        setDiscordTestMsg({ type: 'success', text: '✅ Discord Webhook saved successfully!' });
        try {
          const sRes = await fetch(`${base}/api/discord/status`);
          const sText = await sRes.text();
          const sData = sText ? JSON.parse(sText) : null;
          if (sData?.success) setDiscordStatus(sData);
        } catch {}
      } else {
        setDiscordTestMsg({ type: 'error', text: data?.message || data?.error || 'Failed to save Discord webhook.' });
      }
    } catch (err: any) {
      setDiscordTestMsg({ type: 'error', text: err.message || 'Network error saving settings.' });
    } finally {
      setDiscordSaving(false);
    }
  };

  const handleTestDiscord = async () => {
    setDiscordTesting(true);
    setDiscordTestMsg(null);
    try {
      const base = getProxyBase();
      const res = await fetch(`${base}/api/discord/test`, {
        method: 'POST',
        headers: buildTelegramHeaders(),
        body: JSON.stringify({ webhookUrl: discordWebhookUrl || undefined })
      });
      const text = await res.text();
      let data: any = null;
      try { data = text ? JSON.parse(text) : null; } catch {}
      if (res.ok && data?.success) {
        setDiscordTestMsg({ type: 'success', text: '✅ Test ping received on Discord! Check your mobile app.' });
      } else {
        setDiscordTestMsg({ type: 'error', text: data?.error || data?.message || 'Failed to send test ping to Discord.' });
      }
    } catch (err: any) {
      setDiscordTestMsg({ type: 'error', text: err.message || 'Connection error.' });
    } finally {
      setDiscordTesting(false);
    }
  };

  const handleSendSampleDiscordAlert = async () => {
    setDiscordTesting(true);
    setDiscordTestMsg(null);
    try {
      const base = getProxyBase();
      const res = await fetch(`${base}/api/discord/test-alert`, {
        method: 'POST',
        headers: buildTelegramHeaders(),
        body: JSON.stringify({
          symbol: inspectedStock?.symbol || 'HATHY',
          ltp: inspectedStock?.ltp || 420
        })
      });
      const text = await res.text();
      let data: any = null;
      try { data = text ? JSON.parse(text) : null; } catch {}
      if (res.ok && data?.success) {
        setDiscordTestMsg({ type: 'success', text: '🚀 Sample 100K Alert sent to your Discord channel!' });
      } else {
        setDiscordTestMsg({ type: 'error', text: data?.message || data?.error || 'Failed to dispatch Discord sample alert.' });
      }
    } catch (err: any) {
      setDiscordTestMsg({ type: 'error', text: err.message || 'Failed to dispatch Discord sample alert.' });
    } finally {
      setDiscordTesting(false);
    }
  };

  // Hydrate authentic market-wide broker summary map so mobile and PC have identical broker data
  const [brokerMapLoaded, setBrokerMapLoaded] = useState(false);

  useEffect(() => {
    let isMounted = true;
    fetchMarketWideBrokerSummaryMap(1).then((map: any) => {
      if (isMounted && map && Object.keys(map).length > 0) {
        setBrokerMapLoaded(true);
      }
    }).catch(() => {});
    return () => { isMounted = false; };
  }, []);

  // Run full master quantitative audit across universe
  const auditReport: MasterAuditReport = useMemo(() => {
    return runMasterGuideAudit(stocks, indices);
  }, [stocks, indices, brokerMapLoaded]);

  // Active inspected stock (defaults to crowned winner, or selected runner-up)
  const inspectedStock: MasterStockEvaluation | null = useMemo(() => {
    if (selectedStockSymbol) {
      const found = stocks.find(s => String(s?.symbol || s?.scrip).toUpperCase() === selectedStockSymbol);
      if (found) {
        return evaluateMasterStock(found, auditReport.macroGate.breadthPassed, auditReport.macroGate.season?.scoreBonus || 0);
      }
    }
    return auditReport.crownedWinner;
  }, [selectedStockSymbol, auditReport, stocks]);

  // Derived Position Sizing for inspected stock with NEPSE 10-kitta min-lot, 5% ADV Liquidity, and Capital Outlay Cap
  const sizing = useMemo(() => {
    if (!inspectedStock) return null;
    return computeMasterPositionSizing({
      ltp: inspectedStock.ltp,
      stopLoss: inspectedStock.stopLoss,
      target1Gross: inspectedStock.target1Gross,
      portfolioCapital,
      riskTolerancePct,
      adv20: Number(inspectedStock.adv20 || inspectedStock.volume || 15000)
    });
  }, [inspectedStock, portfolioCapital, riskTolerancePct]);

  const handleCopyTms = () => {
    if (!inspectedStock || !sizing) return;
    const capNote = sizing.isBelowMinLot
      ? ` [Below 10-kitta NEPSE minimum lot for budget/risk]`
      : sizing.isLiquidityCapped
        ? ` [Capped to 5% Daily Vol: ${sizing.maxLiquidityShares} units]`
        : sizing.isCapitalCapped
          ? ` [Capped to Portfolio Capital: ${sizing.allowedShares} units]`
          : '';
    const trackNote = inspectedStock.track === 'BLUE_CHIP_COMPOUNDER' ? '🏛️ Institutional Blue-Chip' : '🚀 High-Growth Momentum';
    const setupNote = inspectedStock.setupArchetype === 'SUPPORT_BOUNCE' ? '🔄 Support Bounce' : inspectedStock.setupArchetype;
    const text = `NEPSE TMS ORDER BLUEPRINT:\nScrip: ${inspectedStock.symbol} | Type: LIMIT ORDER\nTrack: ${trackNote} | Setup: ${setupNote}\nEntry Limit: Rs. ${inspectedStock.entryLow} (Chase Cap: Rs. ${inspectedStock.chaseCap})\nAllocated Qty: ${sizing.allowedShares} Shares (Capital: Rs. ${sizing.capitalOutlay.toLocaleString()})${capNote}\nStop-Loss Floor: Rs. ${inspectedStock.stopLoss} (-${inspectedStock.stopLossPct}%)\nTarget 1: Rs. ${inspectedStock.target1Gross} (+${inspectedStock.target1NetPct}% Net after 5.0% CGT)`;

    navigator.clipboard.writeText(text).then(() => {
      setCopySuccess(true);
      setTimeout(() => setCopySuccess(false), 2500);
    }).catch(() => {});
  };

  const handleAddToWatchlist = () => {
    if (!inspectedStock?.symbol) return;
    try {
      addToWatchlist(inspectedStock.symbol);
      setWatchlistSuccess(true);
      setTimeout(() => setWatchlistSuccess(false), 2500);
    } catch (_) {}
  };

  const handleDownloadPdf = async () => {
    const pdfUrl = '/NEPSE_100_Percent_Profit_Master_Guide.pdf';
    const filename = 'NEPSE_100_Percent_Profit_Master_Guide.pdf';

    const isNative = typeof Capacitor !== 'undefined' && typeof Capacitor.isNativePlatform === 'function' && Capacitor.isNativePlatform();

    if (isNative && (window as any)?.NepseAndroidDownloader && typeof (window as any).NepseAndroidDownloader.saveFile === 'function') {
      try {
        const response = await fetch(pdfUrl);
        const blob = await response.blob();
        const reader = new FileReader();
        reader.onloadend = () => {
          const dataUrl = reader.result as string;
          (window as any).NepseAndroidDownloader.saveFile(dataUrl, filename, 'application/pdf');
        };
        reader.readAsDataURL(blob);
        return;
      } catch (err) {
        console.warn('[PDF] Native download error, fallback to browser handover:', err);
      }
    }

    try {
      openExternalUrl(pdfUrl);
    } catch (_) {
      window.open(pdfUrl, '_blank');
    }
  };

  return (
    <div className="w-full max-w-7xl mx-auto px-1 py-1.5 sm:px-4 sm:py-5 flex flex-col gap-3 sm:gap-4 text-slate-100 font-sans box-border">
      <style>{`
        .m100-card { padding: 12px 10px !important; border-radius: 14px !important; }
        @media (min-width: 640px) { .m100-card { padding: 18px 20px !important; border-radius: 18px !important; } }
      `}</style>
      {/* ── TOP HEADER & MACRO SHIELD ── */}
      <div className="m100-card" style={{
        background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.95) 0%, rgba(30, 41, 59, 0.90) 100%)',
        border: '1px solid rgba(255, 255, 255, 0.10)',
        boxShadow: '0 8px 30px rgba(0,0,0,0.4)',
        display: 'flex',
        flexDirection: 'column',
        gap: 12
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 0 20px rgba(16, 185, 129, 0.4)'
            }}>
              <Crown style={{ width: 24, height: 24, color: '#fff' }} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <h1 style={{ margin: 0, fontSize: 19, fontWeight: 800, color: '#fff', letterSpacing: '-0.02em' }}>
                  Master Quantitative Alpha Engine
                </h1>
                <span style={{
                  fontSize: 12,
                  fontWeight: 800,
                  padding: '2px 8px',
                  borderRadius: 6,
                  background: 'rgba(16, 185, 129, 0.2)',
                  color: '#34d399',
                  border: '1px solid rgba(16, 185, 129, 0.4)'
                }}>
                  SEBON 2082/2083 COMPLIANT
                </span>
              </div>
              <p style={{ margin: '4px 0 0 0', fontSize: 12, color: '#94a3b8' }}>
                Automated 8-Gate Screener &bull; 6-Point Matrix &bull; Half-Kelly Compounding (&plusmn;15% Circuits | 5.0% Short-Term CGT)
              </p>
            </div>
          </div>

          <button
            onClick={handleDownloadPdf}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              background: 'rgba(255, 255, 255, 0.06)',
              border: '1px solid rgba(255, 255, 255, 0.15)',
              borderRadius: 10,
              padding: '8px 14px',
              color: '#38bdf8',
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
              transition: 'all 0.2s ease'
            }}
          >
            <FileText style={{ width: 14, height: 14 }} />
            Download Master PDF
          </button>
        </div>

        {/* Real-Time Session Status Banner */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          padding: '10px 14px',
          borderRadius: 12,
          background: auditReport.marketSession.canExecuteNow ? 'rgba(16, 185, 129, 0.12)' : 'rgba(255, 255, 255, 0.04)',
          border: `1px solid ${auditReport.marketSession.badgeColor}40`
        }}>
          <Clock style={{ width: 18, height: 18, color: auditReport.marketSession.badgeColor, shrink: 0 }} />
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 12, fontWeight: 800, color: auditReport.marketSession.badgeColor }}>
              {auditReport.marketSession.title}
            </div>
            <div style={{ fontSize: 12, color: '#94a3b8' }}>
              {auditReport.marketSession.description}
            </div>
          </div>
          <div style={{
            fontSize: 12,
            fontWeight: 800,
            padding: '4px 10px',
            borderRadius: 8,
            background: `${auditReport.marketSession.badgeColor}25`,
            color: auditReport.marketSession.badgeColor,
            whiteSpace: 'nowrap'
          }}>
            {auditReport.marketSession.canExecuteNow ? '● LIVE EXECUTION' : 'PAUSED'}
          </div>
        </div>

        {/* Macro Liquidity & Breadth Guard */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
          gap: 10,
          fontSize: 12
        }}>
          <div style={{
            background: 'rgba(0,0,0,0.25)',
            border: '1px solid rgba(255,255,255,0.06)',
            borderRadius: 10,
            padding: '8px 12px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center'
          }}>
            <span style={{ color: '#94a3b8' }}>10-Yr Seasonality:</span>
            <span style={{ fontWeight: 800, color: auditReport.macroGate.seasonPassed ? '#34d399' : '#f59e0b' }}>
              {auditReport.macroGate.season?.phase || 'Current Cycle'} ({(() => {
                const rawHwr = String(auditReport.macroGate.season?.historicalWinRate || '65%');
                const cleanHwr = rawHwr.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s*Win Rate\s*/gi, '').trim();
                const noteMatch = rawHwr.match(/\(([^)]+)\)/);
                return `${cleanHwr.includes('%') ? cleanHwr : `${cleanHwr}%`} WR${noteMatch ? ` · ${noteMatch[1]}` : ''}`;
              })()})
            </span>
          </div>

          <div style={{
            background: 'rgba(0,0,0,0.25)',
            border: '1px solid rgba(255,255,255,0.06)',
            borderRadius: 10,
            padding: '8px 12px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center'
          }}>
            <span style={{ color: '#94a3b8' }}>Market Breadth Gate:</span>
            <span style={{ fontWeight: 800, color: auditReport.macroGate.breadthPassed ? '#34d399' : '#ef4444' }}>
              {auditReport.macroGate.breadthPassed ? 'Normal Breadth (Safe to Swing)' : 'Cash Defense (Breadth < 40%)'}
            </span>
          </div>
        </div>
      </div>

      {/* ── WORKSTATION SUB-TABS NAVIGATION ── */}
      <div style={{
        display: 'flex',
        gap: 6,
        overflowX: 'auto',
        paddingBottom: 4,
        borderBottom: '1px solid rgba(255,255,255,0.08)'
      }}>
        {[
          { id: 'alpha_desk', label: '5-Step Alpha Desk', icon: Zap },
          { id: 'blueprint', label: 'Prime Pick', icon: Crown },
          { id: 'matrix', label: '6-Point Matrix Audit', icon: ShieldCheck },
          { id: 'leaderboard', label: '8-Gate Leaderboard', icon: Filter },
          { id: 'exits', label: '4-Tier Trailing Exit', icon: TrendingUp },
          { id: 'simulator', label: '20-Trade Compound Math', icon: Calculator },
          { id: 'telegram', label: 'Phone Alerts', icon: Bell }
        ].map(t => {
          const isActive = activeViewTab === t.id;
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              onClick={() => setActiveViewTab(t.id as any)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '8px 14px',
                borderRadius: 10,
                border: isActive ? '1px solid #10b981' : '1px solid transparent',
                background: isActive ? 'rgba(16, 185, 129, 0.15)' : 'rgba(255, 255, 255, 0.04)',
                color: isActive ? '#34d399' : '#94a3b8',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                transition: 'all 0.15s ease'
              }}
            >
              <Icon style={{ width: 14, height: 14 }} />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* ── VIEW 0: UNIFIED 5-STEP ALPHA COMMAND DESK ── */}
      {activeViewTab === 'alpha_desk' && (
        <AlphaCommandCenter
          stocks={stocks}
          indices={indices}
          onSelectStock={onSelectStock}
        />
      )}

      {/* ── VIEW 1: CROWNED HERO BLUEPRINT & SIZING ── */}
      {activeViewTab === 'blueprint' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Runner-Up Active Inspection Notice Banner */}
          {selectedStockSymbol && selectedStockSymbol !== auditReport.crownedWinner?.symbol && inspectedStock && (
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              background: 'rgba(56, 189, 248, 0.10)',
              border: '1px solid rgba(56, 189, 248, 0.35)',
              borderRadius: 12,
              padding: '10px 16px',
              flexWrap: 'wrap',
              gap: 8
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                <Info style={{ width: 16, height: 16, color: '#38bdf8', flexShrink: 0 }} />
                <span>Viewing diagnostic blueprint for runner-up: <b style={{ color: '#fff' }}>{inspectedStock.symbol}</b></span>
              </div>
              <button
                onClick={() => setSelectedStockSymbol(null)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  background: '#10b981',
                  border: 'none',
                  borderRadius: 8,
                  padding: '6px 12px',
                  color: '#0f172a',
                  fontSize: 12,
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                <Crown style={{ width: 14, height: 14 }} />
                Back to #1 Prime Pick ({auditReport.crownedWinner?.symbol || 'Prime Pick'})
              </button>
            </div>
          )}

          {inspectedStock ? (
            <>
              {/* Crowned Hero Card */}
              <div className="m100-card" style={{
                background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.08) 0%, rgba(15, 23, 42, 0.95) 100%)',
                border: '1px solid rgba(16, 185, 129, 0.40)',
                boxShadow: '0 12px 35px rgba(0,0,0,0.45)',
                display: 'flex',
                flexDirection: 'column',
                gap: 16
              }}>
                {/* Title & Badges */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 24, fontWeight: 900, color: '#fff', letterSpacing: '-0.02em' }}>
                        {inspectedStock.symbol}
                      </span>
                      <span style={{
                        fontSize: 12,
                        fontWeight: 800,
                        padding: '4px 10px',
                        borderRadius: 8,
                        background: inspectedStock.symbol === auditReport.crownedWinner?.symbol ? 'rgba(234, 179, 8, 0.2)' : 'rgba(56, 189, 248, 0.2)',
                        color: inspectedStock.symbol === auditReport.crownedWinner?.symbol ? '#facc15' : '#38bdf8',
                        border: inspectedStock.symbol === auditReport.crownedWinner?.symbol ? '1px solid rgba(234, 179, 8, 0.4)' : '1px solid rgba(56, 189, 248, 0.4)'
                      }}>
                        {inspectedStock.symbol === auditReport.crownedWinner?.symbol ? '👑 #1 CROWNED PICK' : '🔍 RUNNER-UP'}
                      </span>
                      <span style={{
                        fontSize: 12,
                        fontWeight: 800,
                        padding: '4px 10px',
                        borderRadius: 8,
                        background: '#10b98125',
                        color: '#34d399',
                        border: '1px solid #10b98150'
                      }}>
                        {inspectedStock.stance}
                      </span>
                      <span style={{
                        fontSize: 12,
                        fontWeight: 800,
                        padding: '4px 10px',
                        borderRadius: 8,
                        background: 'rgba(255,255,255,0.06)',
                        color: '#94a3b8'
                      }}>
                        {inspectedStock.sector}
                      </span>
                      <span style={{
                        fontSize: 12,
                        fontWeight: 800,
                        padding: '4px 10px',
                        borderRadius: 8,
                        background: inspectedStock.track === 'BLUE_CHIP_COMPOUNDER' ? 'rgba(56, 189, 248, 0.15)' : 'rgba(168, 85, 247, 0.15)',
                        color: inspectedStock.track === 'BLUE_CHIP_COMPOUNDER' ? '#38bdf8' : '#c084fc',
                        border: inspectedStock.track === 'BLUE_CHIP_COMPOUNDER' ? '1px solid rgba(56, 189, 248, 0.4)' : '1px solid rgba(168, 85, 247, 0.4)'
                      }}>
                        {inspectedStock.track === 'BLUE_CHIP_COMPOUNDER' ? '🏛️ BLUE-CHIP' : '🚀 GROWTH'}
                      </span>
                      {inspectedStock.isBounceBack && (
                        <span style={{
                          fontSize: 12,
                          fontWeight: 800,
                          padding: '4px 10px',
                          borderRadius: 8,
                          background: 'rgba(234, 179, 8, 0.2)',
                          color: '#facc15',
                          border: '1px solid rgba(234, 179, 8, 0.45)'
                        }}>
                          🔄 SUPPORT BOUNCE
                        </span>
                      )}
                      <span style={{
                        fontSize: 12,
                        fontWeight: 800,
                        padding: '4px 10px',
                        borderRadius: 8,
                        background: inspectedStock.isBrokerVerified ? 'rgba(16, 185, 129, 0.12)' : 'rgba(245, 158, 11, 0.12)',
                        color: inspectedStock.isBrokerVerified ? '#34d399' : '#fbbf24',
                        border: inspectedStock.isBrokerVerified ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid rgba(245, 158, 11, 0.3)'
                      }}>
                        {inspectedStock.isBrokerVerified ? '🟢 BCR3 Live' : '🟡 BCR3 Est.'}
                      </span>
                      <span style={{
                        fontSize: 12,
                        fontWeight: 800,
                        padding: '4px 10px',
                        borderRadius: 8,
                        background: inspectedStock.dataConfidence === 'FULLY_VERIFIED' ? 'rgba(16, 185, 129, 0.15)' : inspectedStock.dataConfidence === 'PARTIALLY_VERIFIED' ? 'rgba(234, 179, 8, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                        color: inspectedStock.dataConfidence === 'FULLY_VERIFIED' ? '#34d399' : inspectedStock.dataConfidence === 'PARTIALLY_VERIFIED' ? '#facc15' : '#f87171',
                        border: inspectedStock.dataConfidence === 'FULLY_VERIFIED' ? '1px solid rgba(16,185,129,0.3)' : inspectedStock.dataConfidence === 'PARTIALLY_VERIFIED' ? '1px solid rgba(234,179,8,0.3)' : '1px solid rgba(239,68,68,0.3)'
                      }}>
                        {inspectedStock.dataConfidence === 'FULLY_VERIFIED' ? '🛡️ FULLY VERIFIED' : inspectedStock.dataConfidence === 'PARTIALLY_VERIFIED' ? '⚠️ PARTIAL DATA' : '❓ DATA UNCONFIRMED'}
                      </span>
                    </div>
                    <div style={{ fontSize: 13, color: '#94a3b8', marginTop: 4 }}>
                      {inspectedStock.name} &bull; Public Float: <b style={{ color: '#fff' }}>{inspectedStock.publicFloatM}M</b> sh &bull; Promoter: <b style={{ color: inspectedStock.promoterHoldingKnown ? '#fff' : '#fbbf24' }}>{inspectedStock.promoterHoldingKnown ? `${inspectedStock.promoterHolding}%` : 'Unknown ⚠️'}</b>
                   </div>
                    {inspectedStock.isPromoterLockinNear && (
                      <div style={{
                        marginTop: 8,
                        background: 'rgba(239, 68, 68, 0.15)',
                        border: '1px solid rgba(239, 68, 68, 0.4)',
                        borderRadius: 10,
                        padding: '8px 12px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        color: '#fca5a5',
                        fontSize: 12,
                        fontWeight: 700
                      }}>
                        <AlertTriangle style={{ width: 15, height: 15, color: '#f87171', flexShrink: 0 }} />
                        <span>⚠️ 3-Year Promoter Share Lockup Expiry in <b>{inspectedStock.daysToLockin} days</b>! High supply dump hazard.</span>
                      </div>
                    )}
                    {!inspectedStock.promoterHoldingKnown && (
                      <div style={{
                        marginTop: 6,
                        background: 'rgba(245, 158, 11, 0.10)',
                        border: '1px solid rgba(245, 158, 11, 0.35)',
                        borderRadius: 10,
                        padding: '7px 12px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        color: '#fcd34d',
                        fontSize: 12,
                        fontWeight: 700
                      }}>
                        <span>⚠️ Promoter holding data unavailable — Gate 2 unverified. Treat as <b>WATCHLIST</b> until confirmed from NEPSE/company disclosure.</span>
                      </div>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    {onSelectStock && (
                      <button
                        onClick={() => {
                          const rawStock = stocks.find(s => String(s?.symbol || s?.scrip).toUpperCase() === inspectedStock.symbol);
                          onSelectStock(rawStock || { symbol: inspectedStock.symbol, scrip: inspectedStock.symbol, ltp: inspectedStock.ltp, name: inspectedStock.name });
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          background: 'rgba(255, 255, 255, 0.08)',
                          border: '1px solid rgba(255, 255, 255, 0.15)',
                          borderRadius: 10,
                          padding: '8px 14px',
                          color: '#e2e8f0',
                          fontSize: 12,
                          fontWeight: 700,
                          cursor: 'pointer'
                        }}
                      >
                        <BarChart3 style={{ width: 14, height: 14 }} />
                        Detailed Chart
                      </button>
                    )}

                    <button
                      onClick={handleCopyTms}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        background: copySuccess ? '#10b981' : 'rgba(255, 255, 255, 0.08)',
                        border: '1px solid rgba(255, 255, 255, 0.15)',
                        borderRadius: 10,
                        padding: '8px 14px',
                        color: copySuccess ? '#fff' : '#e2e8f0',
                        fontSize: 12,
                        fontWeight: 700,
                        cursor: 'pointer'
                      }}
                    >
                      {copySuccess ? <Check style={{ width: 14, height: 14 }} /> : <Copy style={{ width: 14, height: 14 }} />}
                      {copySuccess ? 'Copied to Clipboard!' : 'Copy for TMS'}
                    </button>

                    <button
                      onClick={handleAddToWatchlist}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        background: watchlistSuccess ? '#10b981' : 'rgba(16, 185, 129, 0.15)',
                        border: '1px solid rgba(16, 185, 129, 0.3)',
                        borderRadius: 10,
                        padding: '8px 14px',
                        color: watchlistSuccess ? '#fff' : '#34d399',
                        fontSize: 12,
                        fontWeight: 700,
                        cursor: 'pointer'
                      }}
                    >
                      {watchlistSuccess ? <Check style={{ width: 14, height: 14 }} /> : <Eye style={{ width: 14, height: 14 }} />}
                      {watchlistSuccess ? 'Added to Radar!' : 'Track in Watchlist'}
                    </button>
                  </div>
                </div>

                {/* Quantitative Score Pill Bar */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                  gap: 10,
                  background: 'rgba(0,0,0,0.3)',
                  border: '1px solid rgba(255,255,255,0.06)',
                  borderRadius: 14,
                  padding: '12px'
                }}>
                  <div>
                    <div style={{ fontSize: 12, color: '#94a3b8' }}>SETUP SCORE</div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: '#34d399' }}>
                      {inspectedStock.setupScore} <span style={{ fontSize: 12, color: '#94a3b8' }}>/ 100</span>
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 12, color: '#94a3b8' }}>SMART MONEY BCR3</div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: '#38bdf8' }}>
                      {inspectedStock.bcr3}% <span style={{ fontSize: 12, color: '#94a3b8' }}>buy share</span>
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 12, color: '#94a3b8' }}>NET RISK : REWARD</div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: '#fbbf24' }}>
                      {inspectedStock.netRRR} : 1 <span style={{ fontSize: 12, color: '#94a3b8' }}>net 5.0% CGT</span>
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 12, color: '#94a3b8' }}>ANALOG WIN RATE</div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: '#c084fc' }}>
                      {inspectedStock.analogWinRate}% <span style={{ fontSize: 12, color: '#94a3b8' }}>(500 sessions)</span>
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 12, color: '#94a3b8' }}>WYCKOFF PHASE</div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#fff', marginTop: 4 }}>
                      {typeof inspectedStock.wyckoffStage === 'string'
                        ? inspectedStock.wyckoffStage
                        : (inspectedStock.wyckoffStage as any)?.stage || '🟢 STEALTH_ACCUMULATION'}
                    </div>
                  </div>
                </div>

                {/* TMS Execution Price Corridor */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                  gap: 12
                }}>
                  <div style={{
                    background: 'rgba(255,255,255,0.03)',
                    border: '1px solid rgba(255,255,255,0.08)',
                    borderRadius: 14,
                    padding: '12px'
                  }}>
                    <div style={{ fontSize: 12, color: '#94a3b8', fontWeight: 700 }}>🎯 ENTRY LIMIT CORRIDOR</div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: '#fff', marginTop: 4 }}>
                      Rs. {inspectedStock.entryLow} &ndash; {inspectedStock.entryHigh}
                    </div>
                    <div style={{ fontSize: 12, color: '#f59e0b', marginTop: 2 }}>
                      Chase Cap: Rs. {inspectedStock.chaseCap} (+2.5% max)
                    </div>
                  </div>

                  <div style={{
                    background: 'rgba(239, 68, 68, 0.06)',
                    border: '1px solid rgba(239, 68, 68, 0.25)',
                    borderRadius: 14,
                    padding: '12px'
                  }}>
                    <div style={{ fontSize: 12, color: '#f87171', fontWeight: 700 }}>🛑 STOP-LOSS FLOOR</div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: '#f87171', marginTop: 4 }}>
                      Rs. {inspectedStock.stopLoss}
                    </div>
                    <div style={{ fontSize: 12, color: '#94a3b8', marginTop: 2 }}>
                      Strict Risk Floor: -{inspectedStock.stopLossPct}%
                    </div>
                  </div>

                  <div style={{
                    background: 'rgba(16, 185, 129, 0.06)',
                    border: '1px solid rgba(16, 185, 129, 0.25)',
                    borderRadius: 14,
                    padding: '12px'
                  }}>
                    <div style={{ fontSize: 12, color: '#34d399', fontWeight: 700 }}>🏆 NET TARGET 1 (25% EXIT)</div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: '#34d399', marginTop: 4 }}>
                      Rs. {inspectedStock.target1Gross}
                    </div>
                    <div style={{ fontSize: 12, color: '#34d399', marginTop: 2 }}>
                      +{inspectedStock.target1NetPct}% Net (after 5.0% CGT)
                    </div>
                  </div>

                  <div style={{
                    background: 'rgba(56, 189, 248, 0.06)',
                    border: '1px solid rgba(56, 189, 248, 0.25)',
                    borderRadius: 14,
                    padding: '12px'
                  }}>
                    <div style={{ fontSize: 12, color: '#38bdf8', fontWeight: 700 }}>🚀 NET TARGET 2 (SWING)</div>
                    <div style={{ fontSize: 18, fontWeight: 900, color: '#38bdf8', marginTop: 4 }}>
                      Rs. {inspectedStock.target2Net}
                    </div>
                    <div style={{ fontSize: 12, color: '#38bdf8', marginTop: 2 }}>
                      +{inspectedStock.target2NetPct}% Net (trail to T1)
                    </div>
                  </div>
                </div>

                {/* Pre-Open OBIR Gauge */}
                <div style={{
                  padding: '12px 14px',
                  borderRadius: 12,
                  background: 'rgba(0,0,0,0.3)',
                  border: '1px solid rgba(255,255,255,0.06)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  flexWrap: 'wrap'
                }}>
                  <div style={{ fontSize: 12, color: '#94a3b8' }}>
                    <b style={{ color: '#fff' }}>10:30 &ndash; 11:00 AM Pre-Open OBIR Meter:</b> Buyer pressure ratio &gt; 1.8x confirms morning demand.
                  </div>
                  <div style={{
                    marginLeft: 'auto',
                    fontSize: 12,
                    fontWeight: 800,
                    color: inspectedStock.obir != null && inspectedStock.obir > 0 ? '#34d399' : '#94a3b8',
                    background: inspectedStock.obir != null && inspectedStock.obir > 0 ? 'rgba(16, 185, 129, 0.15)' : 'rgba(255, 255, 255, 0.06)',
                    padding: '3px 8px',
                    borderRadius: 6
                  }}>
                    {inspectedStock.obir != null
                      ? `OBIR ${inspectedStock.obir >= 0 ? '+' : ''}${inspectedStock.obir.toFixed(2)} (${inspectedStock.obir >= 0.2 ? 'Positive Matching Depth' : 'Neutral Depth'})`
                      : 'OBIR: Pre-Open Only (10:30–11:00)'}
                  </div>
                </div>
              </div>

              {/* Sizing & Capital Allocation Card */}
              {sizing && (
                <div className="m100-card" style={{
                  background: 'rgba(15, 23, 42, 0.7)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 14
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Calculator style={{ width: 18, height: 18, color: '#38bdf8' }} />
                      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: '#fff' }}>
                        Friction-Adjusted Position Sizer (Half-Kelly {riskTolerancePct}% Risk)
                      </h3>
                    </div>
                    <div style={{ fontSize: 12, color: '#94a3b8' }}>
                      Tiered Broker Fees + SEBON 0.015% + 5.0% CGT Included
                    </div>
                  </div>

                  {/* Capital Presets */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12, color: '#94a3b8' }}>Your Capital:</span>
                    {CAPITAL_PRESETS.map(cap => (
                      <button
                        key={cap}
                        onClick={() => {
                          setPortfolioCapital(cap);
                          try { localStorage.setItem('master_guide_capital', String(cap)); } catch (_) {}
                        }}
                        style={{
                          background: portfolioCapital === cap ? '#38bdf8' : 'rgba(255,255,255,0.06)',
                          color: portfolioCapital === cap ? '#0f172a' : '#cbd5e1',
                          border: 'none',
                          borderRadius: 8,
                          padding: '4px 10px',
                          fontSize: 12,
                          fontWeight: 700,
                          cursor: 'pointer'
                        }}
                      >
                        Rs. {(cap / 100000).toFixed(cap >= 100000 ? 1 : 2)} L
                      </button>
                    ))}
                  </div>

                  {/* Sizing Outputs */}
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                    gap: 12,
                    background: 'rgba(0,0,0,0.25)',
                    border: '1px solid rgba(255,255,255,0.05)',
                    borderRadius: 14,
                    padding: '14px'
                  }}>
                    <div>
                      <div style={{ fontSize: 12, color: '#94a3b8' }}>MAX ALLOWABLE SHARES</div>
                      <div style={{ fontSize: 20, fontWeight: 900, color: sizing.isBelowMinLot ? '#f59e0b' : '#38bdf8', marginTop: 2 }}>
                        {sizing.allowedShares.toLocaleString()} <span style={{ fontSize: 12, color: '#94a3b8' }}>kitta</span>
                      </div>
                      {sizing.isBelowMinLot && (
                        <div style={{ fontSize: 11, color: '#f59e0b', marginTop: 2 }}>
                          Below 10-kitta NEPSE min lot for budget/risk
                        </div>
                      )}
                    </div>

                    <div>
                      <div style={{ fontSize: 12, color: '#94a3b8' }}>CAPITAL OUTLAY & ALLOCATION</div>
                      <div style={{ fontSize: 20, fontWeight: 900, color: '#fff', marginTop: 2 }}>
                        Rs. {sizing.capitalOutlay.toLocaleString()} <span style={{ fontSize: 12, color: '#94a3b8' }}>({sizing.allocationPct}%)</span>
                      </div>
                    </div>

                    <div>
                      <div style={{ fontSize: 12, color: '#94a3b8' }}>MAX PORTFOLIO RISK ({riskTolerancePct}%)</div>
                      <div style={{ fontSize: 20, fontWeight: 900, color: '#f87171', marginTop: 2 }}>
                        Rs. {sizing.maxRiskCapital.toLocaleString()}
                      </div>
                    </div>

                    <div>
                      <div style={{ fontSize: 12, color: '#94a3b8' }}>TAKE-HOME NET TARGET 1 PROFIT</div>
                      <div style={{ fontSize: 20, fontWeight: 900, color: '#34d399', marginTop: 2 }}>
                        Rs. {sizing.netDetails.netRealizedGain.toLocaleString()}
                      </div>
                      <div style={{ fontSize: 12, color: '#94a3b8' }}>
                        Breakeven price: Rs. {sizing.netDetails.statutoryBreakevenPrice}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : stocks.length === 0 ? (
            /* Loading State */
            <div style={{
              background: 'linear-gradient(135deg, rgba(15, 23, 42, 0.8) 0%, rgba(30, 41, 59, 0.8) 100%)',
              border: '1px solid rgba(255, 255, 255, 0.10)',
              borderRadius: 20,
              padding: '40px 20px',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 14
            }}>
              <RefreshCw style={{ width: 42, height: 42, color: '#38bdf8', animation: 'spin 2s linear infinite' }} />
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#fff' }}>
                Screening NEPSE Universe across 8 Institutional Gates...
              </h2>
              <p style={{ margin: 0, fontSize: 13, color: '#94a3b8', maxWidth: 520, lineHeight: 1.5 }}>
                Aggregating live price feeds, historical 365-day candles, and broker floor sheet concentrations.
              </p>
            </div>
          ) : (
            /* Capital Defense Active Card */
            <div style={{
              background: 'linear-gradient(135deg, rgba(239, 68, 68, 0.08) 0%, rgba(15, 23, 42, 0.95) 100%)',
              border: '1px solid rgba(239, 68, 68, 0.40)',
              borderRadius: 20,
              padding: '30px',
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 14
            }}>
              <ShieldAlert style={{ width: 48, height: 48, color: '#ef4444' }} />
              <h2 style={{ margin: 0, fontSize: 20, fontWeight: 900, color: '#fff' }}>
                Capital Defense Mode Active (Zero Buy Orders)
              </h2>
              <p style={{ margin: 0, fontSize: 13, color: '#cbd5e1', maxWidth: 620, lineHeight: 1.6 }}>
                Market breadth is currently hostile or zero scrips safely passed all 6 matrix gates. In NEPSE, <b>80% of net profitability comes from not buying during market corrections</b>. Hold 70&ndash;80% cash. No new swing positions should be initiated today.
              </p>
            </div>
          )}
        </div>
      )}

      {/* ── VIEW 2: 6-POINT MATRIX AUDIT GRID ── */}
      {activeViewTab === 'matrix' && inspectedStock && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ fontSize: 13, color: '#94a3b8' }}>
            Diagnostic audit of <b style={{ color: '#fff' }}>{inspectedStock.symbol}</b> across the 6 non-negotiable gates:
          </div>

          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
            gap: 12
          }}>
            {inspectedStock.matrixChecks.map((check, idx) => (
              <div
                key={check.id}
                style={{
                  background: check.passed ? 'rgba(16, 185, 129, 0.05)' : 'rgba(239, 68, 68, 0.05)',
                  border: `1px solid ${check.passed ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)'}`,
                  borderRadius: 14,
                  padding: '14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#fff' }}>
                    {check.name}
                  </div>
                  <span style={{
                    fontSize: 12,
                    fontWeight: 800,
                    padding: '2px 8px',
                    borderRadius: 6,
                    background: check.passed ? '#10b98125' : '#ef444425',
                    color: check.passed ? '#34d399' : '#f87171'
                  }}>
                    {check.passed ? '✔ PASS' : '❌ FAIL'}
                  </span>
                </div>

                <div style={{ fontSize: 12, color: '#94a3b8' }}>
                  <b>Rule:</b> {check.rule}
                </div>

                <div style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: check.passed ? '#34d399' : '#f87171',
                  background: 'rgba(0,0,0,0.25)',
                  padding: '6px 10px',
                  borderRadius: 8
                }}>
                  Current Reading: {check.actual}
                </div>

                {!check.passed && check.rejectReason && (
                  <div style={{
                    fontSize: 12,
                    color: '#fcd34d',
                    background: 'rgba(234, 179, 8, 0.08)',
                    border: '1px solid rgba(234, 179, 8, 0.22)',
                    padding: '5px 10px',
                    borderRadius: 8
                  }}>
                    💡 {check.rejectReason}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── VIEW 3: 8-GATE SCREENER LEADERBOARD ── */}
      {activeViewTab === 'leaderboard' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ fontSize: 12, color: '#94a3b8' }}>
              Showing top-ranked scrips evaluated across the 8 institutional gates:
            </div>
            {/* Screener Track Filters */}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {[
                { id: 'all', label: '⭐ All Setups' },
                { id: 'growth', label: '🚀 Growth (<15M)' },
                { id: 'bluechip', label: '🏛️ Blue-Chip' },
                { id: 'bounce', label: '🔄 Bounce-Back' }
              ].map(f => (
                <button
                  key={f.id}
                  onClick={() => setLeaderboardTrackFilter(f.id as any)}
                  style={{
                    background: leaderboardTrackFilter === f.id ? '#10b981' : 'rgba(255,255,255,0.06)',
                    color: leaderboardTrackFilter === f.id ? '#0f172a' : '#cbd5e1',
                    border: '1px solid ' + (leaderboardTrackFilter === f.id ? '#10b981' : 'rgba(255,255,255,0.1)'),
                    borderRadius: 8,
                    padding: '4px 10px',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease'
                  }}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {(() => {
            const rawCandidates = [inspectedStock, ...auditReport.runnerUps]
              .filter(Boolean)
              .filter((s: any, idx, arr) => arr.findIndex((x: any) => x?.symbol === s?.symbol) === idx);

            const filteredCandidates = rawCandidates.filter((s: any) => {
              if (leaderboardTrackFilter === 'growth') return s.track === 'MOMENTUM_RUNNER' || s.publicFloatM <= 15;
              if (leaderboardTrackFilter === 'bluechip') return s.track === 'BLUE_CHIP_COMPOUNDER' || s.publicFloatM > 15;
              if (leaderboardTrackFilter === 'bounce') return s.isBounceBack || s.setupArchetype === 'SUPPORT_BOUNCE';
              return true;
            });

            return (
              <div style={{
                overflowX: 'auto',
                borderRadius: 14,
                border: '1px solid rgba(255,255,255,0.08)',
                background: 'rgba(15, 23, 42, 0.6)'
              }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, textAlign: 'left' }}>
                  <thead>
                    <tr style={{ background: 'rgba(0,0,0,0.4)', color: '#94a3b8', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
                      <th style={{ padding: '10px 14px' }}>Symbol</th>
                      <th style={{ padding: '10px' }}>Setup / Track</th>
                      <th style={{ padding: '10px' }}>LTP</th>
                      <th style={{ padding: '10px' }}>Float</th>
                      <th style={{ padding: '10px' }}>P/E</th>
                      <th style={{ padding: '10px' }}>RVOL</th>
                      <th style={{ padding: '10px' }}>BCR3</th>
                      <th style={{ padding: '10px' }}>Gates</th>
                      <th style={{ padding: '10px' }}>Setup Score</th>
                      <th style={{ padding: '10px 14px' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCandidates.length === 0 ? (
                      <tr>
                        <td colSpan={10} style={{ padding: '24px', textAlign: 'center', color: '#94a3b8' }}>
                          No setups found matching the "{leaderboardTrackFilter}" filter.
                        </td>
                      </tr>
                    ) : (
                      filteredCandidates.map((s: any, idx) => (
                        <tr
                          key={s.symbol + idx}
                          style={{
                            borderBottom: '1px solid rgba(255,255,255,0.04)',
                            background: selectedStockSymbol === s.symbol ? 'rgba(16, 185, 129, 0.1)' : 'transparent'
                          }}
                        >
                          <td style={{ padding: '10px 14px', fontWeight: 800, color: '#fff' }}>
                            {s.symbol}
                            <span style={{ display: 'block', fontSize: 12, color: '#94a3b8' }}>{s.sector}</span>
                          </td>
                          <td style={{ padding: '10px' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <span style={{
                                padding: '1px 6px',
                                borderRadius: 4,
                                fontSize: 12,
                                fontWeight: 800,
                                width: 'fit-content',
                                background: s.track === 'BLUE_CHIP_COMPOUNDER' ? 'rgba(56, 189, 248, 0.15)' : 'rgba(168, 85, 247, 0.15)',
                                color: s.track === 'BLUE_CHIP_COMPOUNDER' ? '#38bdf8' : '#c084fc'
                              }}>
                                {s.track === 'BLUE_CHIP_COMPOUNDER' ? '🏛️ Blue-Chip' : '🚀 Growth'}
                              </span>
                              {s.isBounceBack && (
                                <span style={{
                                  padding: '1px 6px',
                                  borderRadius: 4,
                                  fontSize: 12,
                                  fontWeight: 800,
                                  width: 'fit-content',
                                  background: 'rgba(234, 179, 8, 0.15)',
                                  color: '#facc15'
                                }}>
                                  🔄 Bounce
                                </span>
                              )}
                            </div>
                          </td>
                          <td style={{ padding: '10px', color: '#fff' }}>Rs. {s.ltp}</td>
                          <td style={{ padding: '10px', color: s.publicFloatM <= 15 ? '#34d399' : (s.track === 'BLUE_CHIP_COMPOUNDER' ? '#38bdf8' : '#f87171') }}>
                            {s.publicFloatM}M
                          </td>
                          <td style={{ padding: '10px', color: '#cbd5e1' }}>{s.pe > 0 ? `${s.pe}x` : '—'}</td>
                          <td style={{ padding: '10px', color: s.rvol >= 1.4 ? '#34d399' : '#cbd5e1' }}>{s.rvol}x</td>
                          <td style={{ padding: '10px', color: s.bcr3 >= 40 ? '#38bdf8' : '#cbd5e1', fontWeight: 700 }}>
                            {s.bcr3}%
                            {s.isBrokerVerified && <span style={{ fontSize: 12, color: '#34d399', display: 'block' }}>Verified</span>}
                          </td>
                          <td style={{ padding: '10px' }}>
                            <span style={{
                              padding: '2px 6px',
                              borderRadius: 6,
                              background: s.gatesPassedCount >= 8 ? '#10b98125' : s.gatesPassedCount >= 6 ? 'rgba(234,179,8,0.18)' : 'rgba(239,68,68,0.18)',
                              color: s.gatesPassedCount >= 8 ? '#34d399' : s.gatesPassedCount >= 6 ? '#facc15' : '#f87171',
                              fontWeight: 800
                            }}>
                              {s.gatesPassedCount} / 8
                            </span>
                            <span style={{
                              display: 'block',
                              fontSize: 10,
                              marginTop: 3,
                              fontWeight: 700,
                              color: s.dataConfidence === 'FULLY_VERIFIED' ? '#34d399' : s.dataConfidence === 'PARTIALLY_VERIFIED' ? '#fbbf24' : '#f87171'
                            }}>
                              {s.dataConfidence === 'FULLY_VERIFIED' ? '🟢 Verified' : s.dataConfidence === 'PARTIALLY_VERIFIED' ? '🟡 Partial' : '🔴 Unconfirmed'}
                            </span>
                          </td>
                          <td style={{ padding: '10px', fontWeight: 800, color: s.setupScore >= 70 ? '#34d399' : '#f59e0b' }}>
                            {s.setupScore}
                          </td>
                          <td style={{ padding: '10px 14px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <button
                                onClick={() => {
                                  setSelectedStockSymbol(s.symbol);
                                  setActiveViewTab('blueprint');
                                }}
                                style={{
                                  background: 'rgba(56, 189, 248, 0.15)',
                                  border: '1px solid rgba(56, 189, 248, 0.40)',
                                  borderRadius: 6,
                                  padding: '4px 8px',
                                  color: '#38bdf8',
                                  fontSize: 12,
                                  fontWeight: 700,
                                  cursor: 'pointer'
                                }}
                              >
                                Inspect
                              </button>
                              {onSelectStock && (
                                <button
                                  onClick={() => {
                                    const rawStock = stocks.find(st => String(st?.symbol || st?.scrip).toUpperCase() === s.symbol);
                                    onSelectStock(rawStock || { symbol: s.symbol, scrip: s.symbol, ltp: s.ltp, name: s.name });
                                  }}
                                  title="View Technical Chart"
                                  style={{
                                    background: 'rgba(255, 255, 255, 0.06)',
                                    border: '1px solid rgba(255, 255, 255, 0.10)',
                                    borderRadius: 6,
                                    padding: '4px 6px',
                                    color: '#cbd5e1',
                                    cursor: 'pointer'
                                  }}
                                >
                                  <BarChart3 style={{ width: 12, height: 12 }} />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            );
          })()}
        </div>
      )}

      {/* ── VIEW 4: 4-TIER TRAILING PROFIT & EXIT PLAYBOOK ── */}
      {activeViewTab === 'exits' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="m100-card" style={{
            background: 'rgba(15, 23, 42, 0.8)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            display: 'flex',
            flexDirection: 'column',
            gap: 14
          }}>
            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#fff' }}>
              The 4-Tier Trailing Profit Protocol
            </h3>
            <p style={{ margin: 0, fontSize: 12, color: '#94a3b8', lineHeight: 1.5 }}>
              Disciplined exits protect gains against T+2 delivery lock-ins. Execute in exact stages:
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{
                background: 'rgba(16, 185, 129, 0.08)',
                border: '1px solid rgba(16, 185, 129, 0.3)',
                borderRadius: 12,
                padding: '12px 14px'
              }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: '#34d399' }}>
                  Stage 1: Target 1 Reached (+8% to +10% Net) &bull; Zero-Loss Mode
                </div>
                <div style={{ fontSize: 12, color: '#cbd5e1', marginTop: 4 }}>
                  &bull; <b>Action:</b> Sell 25% to 50% of your shares.<br />
                  &bull; <b>Stop-Loss Switch:</b> Immediately adjust Stop-Loss on remaining shares to your <b>Entry Breakeven Price</b>.<br />
                  &bull; <i>Outcome: The trade is now mathematically immune to capital loss.</i>
                </div>
              </div>

              <div style={{
                background: 'rgba(56, 189, 248, 0.08)',
                border: '1px solid rgba(56, 189, 248, 0.3)',
                borderRadius: 12,
                padding: '12px 14px'
              }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: '#38bdf8' }}>
                  Stage 2: Target 2 Reached (+18% to +25% Net) &bull; Profit Lock
                </div>
                <div style={{ fontSize: 12, color: '#cbd5e1', marginTop: 4 }}>
                  &bull; <b>Action:</b> Sell an additional 25% of your original position.<br />
                  &bull; <b>Stop-Loss Switch:</b> Trail Stop-Loss on remainder up to the <b>Target 1 Price</b>.<br />
                  &bull; <i>Outcome: High double-digit profit locked into portfolio equity.</i>
                </div>
              </div>

              <div style={{
                background: 'rgba(168, 85, 247, 0.08)',
                border: '1px solid rgba(168, 85, 247, 0.3)',
                borderRadius: 12,
                padding: '12px 14px'
              }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: '#c084fc' }}>
                  Stage 3: Multibagger Runner (+35% to +100%) &bull; Trend Riding
                </div>
                <div style={{ fontSize: 12, color: '#cbd5e1', marginTop: 4 }}>
                  &bull; <b>Action:</b> Hold the remaining 25% to 50% runner.<br />
                  &bull; <b>Stop-Loss Switch:</b> Trail with a <b>2-day consecutive close below the 20-day EMA</b>.<br />
                  &bull; <i>Outcome: Allows major winners to compound fully without arbitrary caps.</i>
                </div>
              </div>

              <div style={{
                background: 'rgba(239, 68, 68, 0.08)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                borderRadius: 12,
                padding: '12px 14px'
              }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: '#f87171' }}>
                  Emergency Hard Veto Exits (Cut 100% Immediately Same Day)
                </div>
                <div style={{ fontSize: 12, color: '#cbd5e1', marginTop: 4 }}>
                  Exit 100% without hesitation if:<br />
                  1. Original buyer brokers (e.g. Broker #58 or #45) appear as #1 and #2 net sellers on the live floorsheet.<br />
                  2. Accumulation Radar switches to <code>⚠️ EUPHORIA_DISTRIBUTION</code> or <code>🔴 ACTIVE_DUMP</code>.<br />
                  3. Price closes below your designated stop-loss floor (-4.5% to -5.0%).
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── VIEW 5: 20-TRADE COMPOUNDING SIMULATOR ── */}
      {activeViewTab === 'simulator' && (
        <div className="m100-card" style={{
          background: 'rgba(15, 23, 42, 0.8)',
          border: '1px solid rgba(255, 255, 255, 0.08)',
          display: 'flex',
          flexDirection: 'column',
          gap: 16
        }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#fff' }}>
              The 20-Trade Half-Kelly Compounding Trajectory
            </h3>
            <p style={{ margin: '4px 0 0 0', fontSize: 12, color: '#94a3b8' }}>
              Mathematical proof that 100%+ profit is achieved through disciplined compounding, not speculative penny lotteries.
            </p>
          </div>

          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            gap: 12
          }}>
            <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 12, padding: '14px' }}>
              <div style={{ fontSize: 12, color: '#94a3b8' }}>STARTING CAPITAL</div>
              <div style={{ fontSize: 22, fontWeight: 900, color: '#fff', marginTop: 2 }}>
                Rs. {auditReport.compoundSimulation.startingCapital.toLocaleString()}
              </div>
            </div>

            <div style={{ background: 'rgba(16, 185, 129, 0.1)', border: '1px solid rgba(16, 185, 129, 0.3)', borderRadius: 12, padding: '14px' }}>
              <div style={{ fontSize: 12, color: '#34d399' }}>PROJECTED EQUITY (20 TRADES)</div>
              <div style={{ fontSize: 22, fontWeight: 900, color: '#34d399', marginTop: 2 }}>
                Rs. {auditReport.compoundSimulation.endingCapital.toLocaleString()}
              </div>
              <div style={{ fontSize: 12, color: '#34d399', marginTop: 2 }}>
                +{auditReport.compoundSimulation.netReturnPct}% Net Realized Return
              </div>
            </div>

            <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 12, padding: '14px' }}>
              <div style={{ fontSize: 12, color: '#94a3b8' }}>WIN RATE & PAYOFF</div>
              <div style={{ fontSize: 22, fontWeight: 900, color: '#38bdf8', marginTop: 2 }}>
                {auditReport.compoundSimulation.winRate}% <span style={{ fontSize: 12, color: '#94a3b8' }}>at 2.5 : 1 R:R</span>
              </div>
            </div>

            <div style={{ background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 12, padding: '14px' }}>
              <div style={{ fontSize: 12, color: '#94a3b8' }}>EXPECTED OUTCOME</div>
              <div style={{ fontSize: 22, fontWeight: 900, color: '#fbbf24', marginTop: 2 }}>
                {auditReport.compoundSimulation.expectedWins} Wins <span style={{ fontSize: 12, color: '#94a3b8' }}>/ {auditReport.compoundSimulation.expectedLosses} Losses</span>
              </div>
            </div>
          </div>

          {/* Sequential 20-Trade Half-Kelly Growth Milestones */}
          <div style={{
            background: 'rgba(0,0,0,0.25)',
            border: '1px solid rgba(255,255,255,0.06)',
            borderRadius: 14,
            padding: '14px',
            display: 'flex',
            flexDirection: 'column',
            gap: 10
          }}>
            <div style={{ fontSize: 12, fontWeight: 800, color: '#fff' }}>
              Sequential 20-Trade Half-Kelly Compounding Milestones (Doubling Roadmap):
            </div>
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
              gap: 10
            }}>
              {(() => {
                const startCap = Number(auditReport.compoundSimulation.startingCapital || 100000);
                const endCap = Number(auditReport.compoundSimulation.endingCapital || startCap);
                const totalGrowth = endCap / Math.max(1, startCap);
                const fmtStep = (stepIdx: number) => {
                  const factor = Math.pow(totalGrowth, stepIdx / 5);
                  const eq = Math.round(startCap * factor);
                  const pct = +((factor - 1) * 100).toFixed(1);
                  return { eq: `Rs. ${eq.toLocaleString('en-IN')}`, pct: `+${pct}% Net` };
                };
                const s1 = fmtStep(1), s2 = fmtStep(2), s3 = fmtStep(3), s4 = fmtStep(4);
                return [
                  { stage: 'Start', trades: 'Trade 0', equity: `Rs. ${startCap.toLocaleString('en-IN')}`, gain: 'Base Capital', color: '#94a3b8' },
                  { stage: 'Milestone 1', trades: 'Trade 4', equity: s1.eq, gain: s1.pct, color: '#38bdf8' },
                  { stage: 'Milestone 2', trades: 'Trade 8', equity: s2.eq, gain: s2.pct, color: '#38bdf8' },
                  { stage: 'Milestone 3', trades: 'Trade 12', equity: s3.eq, gain: s3.pct, color: '#fbbf24' },
                  { stage: 'Milestone 4', trades: 'Trade 16', equity: s4.eq, gain: s4.pct, color: '#34d399' },
                  { stage: 'Target Achieved', trades: 'Trade 20', equity: `Rs. ${endCap.toLocaleString('en-IN')}`, gain: `+${auditReport.compoundSimulation.netReturnPct}% Net 👑`, color: '#10b981' }
                ];
              })().map(m => (
                <div key={m.stage} style={{
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid rgba(255,255,255,0.06)',
                  borderRadius: 10,
                  padding: '10px 12px'
                }}>
                  <div style={{ fontSize: 12, color: '#94a3b8', display: 'flex', justifyContent: 'space-between' }}>
                    <span>{m.stage}</span>
                    <span style={{ color: '#64748b' }}>{m.trades}</span>
                  </div>
                  <div style={{ fontSize: 14, fontWeight: 800, color: '#fff', marginTop: 4 }}>
                    {m.equity}
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: m.color, marginTop: 2 }}>
                    {m.gain}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div style={{
            fontSize: 12,
            color: '#94a3b8',
            background: 'rgba(0,0,0,0.2)',
            padding: '12px 14px',
            borderRadius: 10,
            lineHeight: 1.6
          }}>
            <b>Mathematical Expectancy:</b>{' '}
            {auditReport.crownedWinner ? (
              <>
                E = ({(auditReport.compoundSimulation.winRate / 100).toFixed(2)} &times; Rs.&nbsp;
                {Math.round((auditReport.crownedWinner.ltp * (auditReport.crownedWinner.target1NetPct / 100)) * auditReport.crownedWinner.kellyShares).toLocaleString()}) &minus;{' '}
                ({((100 - auditReport.compoundSimulation.winRate) / 100).toFixed(2)} &times; Rs.&nbsp;
                {Math.round((auditReport.crownedWinner.ltp - auditReport.crownedWinner.stopLoss) * auditReport.crownedWinner.kellyShares).toLocaleString()}) = <b>derived from {auditReport.crownedWinner.symbol} trade levels</b>.
              </>
            ) : (
              <span>No active trade setup meets all 8 quantitative gates. Mathematical expectancy cannot be computed without a confirmed setup (100% Capital Defense).</span>
            )}
            <br />
            Deploying Half-Kelly (&asymp; 25% of capital per position) across 20 sequential trades produces approximately{' '}
            <b>Rs. {auditReport.compoundSimulation.netProfitAmount.toLocaleString()} net profit on Rs. {Number(auditReport.compoundSimulation.startingCapital || 100000).toLocaleString('en-IN')} capital (+{auditReport.compoundSimulation.netReturnPct}%)</b> in 6 to 10 months.<br />
            <span style={{ color: '#f59e0b', fontSize: 12 }}>
              ⚠️ Win rate is a composite scoring estimate, not a verified historical backtest. Use EntryExitAnalyzer for symbol-specific backtested rates before committing capital.
            </span>
          </div>
        </div>
      )}

      {/* ── VIEW 6: REAL-TIME SMARTPHONE ALERTS (DISCORD 100% FREE / TELEGRAM) ── */}
      {activeViewTab === 'telegram' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Header & Platform Selector */}
          <div className="m100-card" style={{
            background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.12) 0%, rgba(15, 23, 42, 0.95) 100%)',
            border: '1px solid rgba(16, 185, 129, 0.3)',
            display: 'flex',
            flexDirection: 'column',
            gap: 12
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{
                  width: 40,
                  height: 40,
                  borderRadius: 12,
                  background: 'rgba(16, 185, 129, 0.2)',
                  border: '1px solid rgba(16, 185, 129, 0.4)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#10b981'
                }}>
                  <Bell style={{ width: 20, height: 20 }} />
                </div>
                <div>
                  <div style={{ fontSize: 16, fontWeight: 800, color: '#fff' }}>
                    Smartphone Real-Time Alert Dispatcher
                  </div>
                  <div style={{ fontSize: 12, color: '#94a3b8' }}>
                    Institutional flow alerts & 3:45 PM Post-Market Setups with strict NPR 100,000 position sizing
                  </div>
                </div>
              </div>

              {/* Status Badge */}
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 12px',
                borderRadius: 20,
                fontSize: 12,
                fontWeight: 800,
                background: (alertPlatformTab === 'discord' ? discordStatus?.isConfigured : telegramStatus?.isConfigured) ? 'rgba(16, 185, 129, 0.2)' : 'rgba(245, 158, 11, 0.2)',
                color: (alertPlatformTab === 'discord' ? discordStatus?.isConfigured : telegramStatus?.isConfigured) ? '#34d399' : '#f59e0b',
                border: (alertPlatformTab === 'discord' ? discordStatus?.isConfigured : telegramStatus?.isConfigured) ? '1px solid rgba(16, 185, 129, 0.4)' : '1px solid rgba(245, 158, 11, 0.4)'
              }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: (alertPlatformTab === 'discord' ? discordStatus?.isConfigured : telegramStatus?.isConfigured) ? '#10b981' : '#f59e0b' }} />
                {(alertPlatformTab === 'discord' ? discordStatus?.isConfigured : telegramStatus?.isConfigured) ? 'ACTIVE & CONNECTED' : 'SETUP REQUIRED'}
              </div>
            </div>

            {/* Platform Tab Buttons */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
              <button
                onClick={() => setAlertPlatformTab('discord')}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 16px',
                  borderRadius: 10,
                  fontSize: 13,
                  fontWeight: 800,
                  cursor: 'pointer',
                  border: alertPlatformTab === 'discord' ? '1px solid #10b981' : '1px solid rgba(255,255,255,0.1)',
                  background: alertPlatformTab === 'discord' ? '#10b981' : 'rgba(255,255,255,0.05)',
                  color: alertPlatformTab === 'discord' ? '#0f172a' : '#cbd5e1',
                  transition: 'all 0.15s ease'
                }}
              >
                🎮 Discord Webhook (100% Free • No SMS Fees • Recommended)
              </button>
              <button
                onClick={() => setAlertPlatformTab('telegram')}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 16px',
                  borderRadius: 10,
                  fontSize: 13,
                  fontWeight: 800,
                  cursor: 'pointer',
                  border: alertPlatformTab === 'telegram' ? '1px solid #38bdf8' : '1px solid rgba(255,255,255,0.1)',
                  background: alertPlatformTab === 'telegram' ? '#38bdf8' : 'rgba(255,255,255,0.05)',
                  color: alertPlatformTab === 'telegram' ? '#0f172a' : '#cbd5e1',
                  transition: 'all 0.15s ease'
                }}
              >
                📱 Telegram Bot
              </button>
            </div>
          </div>

          {/* ── TAB OPTION 1: DISCORD (100% FREE, NO PHONE NUMBERS, NO SMS) ── */}
          {alertPlatformTab === 'discord' && (
            <>
              <div className="m100-card" style={{
                background: 'rgba(15, 23, 42, 0.7)',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                display: 'flex',
                flexDirection: 'column',
                gap: 14
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ fontSize: 14, fontWeight: 800, color: '#fff', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Zap style={{ width: 16, height: 16, color: '#10b981' }} />
                    Discord Webhook Link (Zero Telecom Fees • Free Forever)
                  </div>
                  <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 8px', borderRadius: 6, background: 'rgba(16, 185, 129, 0.15)', color: '#34d399', border: '1px solid rgba(16, 185, 129, 0.3)' }}>
                    No Phone Number Required
                  </span>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#cbd5e1', marginBottom: 6 }}>
                    Discord Channel Webhook URL
                  </label>
                  <input
                    type="text"
                    placeholder={discordStatus?.maskedUrl ? `Saved: ${discordStatus.maskedUrl}` : "https://discord.com/api/webhooks/..."}
                    value={discordWebhookUrl}
                    onChange={(e) => setDiscordWebhookUrl(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: 10,
                      background: 'rgba(0,0,0,0.3)',
                      border: '1px solid rgba(255,255,255,0.12)',
                      color: '#fff',
                      fontSize: 13,
                      fontFamily: 'monospace',
                      outline: 'none'
                    }}
                  />
                </div>

                {discordTestMsg && (
                  <div style={{
                    padding: '10px 14px',
                    borderRadius: 10,
                    fontSize: 12,
                    fontWeight: 700,
                    background: discordTestMsg.type === 'success' ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                    color: discordTestMsg.type === 'success' ? '#34d399' : '#f87171',
                    border: discordTestMsg.type === 'success' ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid rgba(239, 68, 68, 0.3)'
                  }}>
                    {discordTestMsg.text}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 4 }}>
                  <button
                    onClick={handleSaveDiscord}
                    disabled={discordSaving}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '9px 18px',
                      borderRadius: 10,
                      background: '#10b981',
                      color: '#0f172a',
                      border: 'none',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: 'pointer',
                      opacity: discordSaving ? 0.7 : 1
                    }}
                  >
                    <CheckCircle2 style={{ width: 16, height: 16 }} />
                    {discordSaving ? 'Saving...' : 'Save Webhook'}
                  </button>

                  <button
                    onClick={handleTestDiscord}
                    disabled={discordTesting}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '9px 18px',
                      borderRadius: 10,
                      background: 'rgba(56, 189, 248, 0.15)',
                      color: '#38bdf8',
                      border: '1px solid rgba(56, 189, 248, 0.4)',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: 'pointer',
                      opacity: discordTesting ? 0.7 : 1
                    }}
                  >
                    <RefreshCw style={{ width: 16, height: 16, animation: discordTesting ? 'spin 1s linear infinite' : 'none' }} />
                    {discordTesting ? 'Testing...' : 'Send Test Ping'}
                  </button>

                  <button
                    onClick={handleSendSampleDiscordAlert}
                    disabled={discordTesting}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '9px 18px',
                      borderRadius: 10,
                      background: 'rgba(245, 158, 11, 0.15)',
                      color: '#fbbf24',
                      border: '1px solid rgba(245, 158, 11, 0.4)',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    <Zap style={{ width: 16, height: 16 }} />
                    Trigger Sample 100K Alert
                  </button>
                </div>
              </div>

              {/* Fast 30-Second Discord Setup */}
              <div style={{
                background: 'rgba(0,0,0,0.25)',
                border: '1px solid rgba(255,255,255,0.06)',
                borderRadius: 16,
                padding: '18px',
                display: 'flex',
                flexDirection: 'column',
                gap: 12
              }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: '#fff' }}>
                  ⚡ How to Get Your Free Discord Webhook (30 Seconds):
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
                  <div style={{ background: 'rgba(255,255,255,0.03)', padding: '12px', borderRadius: 10, fontSize: 12, lineHeight: 1.5 }}>
                    <b style={{ color: '#34d399' }}>1. Download Discord App:</b><br />
                    Download Discord on your phone (Google Play Store). Sign up for free using only your <b>Email address</b> (No phone SMS needed).
                  </div>
                  <div style={{ background: 'rgba(255,255,255,0.03)', padding: '12px', borderRadius: 10, fontSize: 12, lineHeight: 1.5 }}>
                    <b style={{ color: '#34d399' }}>2. Create a Free Server:</b><br />
                    Tap the <b>+</b> button on the left sidebar → tap <b>Create My Own</b> → Name it <i>NEPSE Alerts</i>.
                  </div>
                  <div style={{ background: 'rgba(255,255,255,0.03)', padding: '12px', borderRadius: 10, fontSize: 12, lineHeight: 1.5 }}>
                    <b style={{ color: '#34d399' }}>3. Copy Webhook URL:</b><br />
                    Tap the gear icon on the <code>#general</code> channel → tap <b>Integrations</b> → <b>Webhooks</b> → tap <b>Copy Webhook URL</b>. Paste it above and tap <b>Save</b>!
                  </div>
                </div>
              </div>
            </>
          )}

          {/* ── TAB OPTION 2: TELEGRAM BOT ── */}
          {alertPlatformTab === 'telegram' && (
            <>
              <div className="m100-card" style={{
                background: 'rgba(15, 23, 42, 0.7)',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                display: 'flex',
                flexDirection: 'column',
                gap: 14
              }}>
                <div style={{ fontSize: 14, fontWeight: 800, color: '#fff', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Bell style={{ width: 16, height: 16, color: '#38bdf8' }} />
                  Telegram Bot Credentials
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#cbd5e1', marginBottom: 6 }}>
                      Telegram Bot Token (from @BotFather)
                    </label>
                    <input
                      type="password"
                      autoCapitalize="off"
                      autoCorrect="off"
                      autoComplete="off"
                      spellCheck="false"
                      placeholder={telegramStatus?.maskedToken ? `Saved: ${telegramStatus.maskedToken}` : "e.g. 7123456789:AAHq_xyz..."}
                      value={telegramToken}
                      onChange={(e) => {
                        const val = e.target.value.replace(/\s+/g, '');
                        setTelegramToken(val);
                      }}
                      style={{
                        width: '100%',
                        padding: '10px 12px',
                        borderRadius: 10,
                        background: 'rgba(0,0,0,0.3)',
                        border: '1px solid rgba(255,255,255,0.12)',
                        color: '#fff',
                        fontSize: 13,
                        fontFamily: 'monospace',
                        outline: 'none'
                      }}
                    />
                    <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 4 }}>
                      Open Telegram ➔ search <b>@BotFather</b> ➔ send <code style={{ color: '#38bdf8' }}>/mybots</code> ➔ choose bot ➔ <b>API Token</b>
                    </div>
                  </div>

                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <label style={{ fontSize: 12, fontWeight: 700, color: '#cbd5e1' }}>
                        Your Personal Chat ID
                      </label>
                      <button
                        type="button"
                        onClick={handleAutoDetectChatId}
                        disabled={telegramDetecting}
                        style={{
                          background: 'rgba(56, 189, 248, 0.15)',
                          border: '1px solid rgba(56, 189, 248, 0.4)',
                          color: '#38bdf8',
                          padding: '3px 8px',
                          borderRadius: 6,
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer'
                        }}
                      >
                        {telegramDetecting ? 'Detecting...' : '🎯 Auto-Detect My ID'}
                      </button>
                    </div>
                    <input
                      type="text"
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck="false"
                      placeholder={telegramStatus?.maskedChatId ? `Saved: ${telegramStatus.maskedChatId} (enter to override)` : 'e.g. 1234567890 (or click Auto-Detect above)'}
                      value={telegramChatId}
                      onChange={(e) => {
                        const val = e.target.value;
                        setTelegramChatId(val);
                        try { localStorage.setItem('drabyashree_telegram_chat_id', val); } catch {}
                      }}
                      style={{
                        width: '100%',
                        padding: '10px 12px',
                        borderRadius: 10,
                        background: 'rgba(0,0,0,0.3)',
                        border: '1px solid rgba(255,255,255,0.12)',
                        color: '#fff',
                        fontSize: 13,
                        fontFamily: 'monospace',
                        outline: 'none'
                      }}
                    />
                    <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 4 }}>
                      Open your bot on Telegram ➔ tap <b>START</b> or send "hello" ➔ tap <b>Auto-Detect My ID</b>
                    </div>
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#cbd5e1', marginBottom: 6 }}>
                      Proxy Admin Key (Optional, Session-Only)
                    </label>
                    <input
                      type="password"
                      autoCapitalize="off"
                      autoCorrect="off"
                      autoComplete="off"
                      spellCheck="false"
                      placeholder="ADMIN_API_KEY (never saved to browser storage)"
                      value={telegramAdminKey}
                      onChange={(e) => setTelegramAdminKey(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '10px 12px',
                        borderRadius: 10,
                        background: 'rgba(0,0,0,0.3)',
                        border: '1px solid rgba(255,255,255,0.12)',
                        color: '#fff',
                        fontSize: 13,
                        fontFamily: 'monospace',
                        outline: 'none'
                      }}
                    />
                  </div>
                </div>

                {telegramTestMsg && (
                  <div style={{
                    padding: '10px 14px',
                    borderRadius: 10,
                    fontSize: 12,
                    fontWeight: 700,
                    background: telegramTestMsg.type === 'success' ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                    color: telegramTestMsg.type === 'success' ? '#34d399' : '#f87171',
                    border: telegramTestMsg.type === 'success' ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid rgba(239, 68, 68, 0.3)',
                    whiteSpace: 'pre-line'
                  }}>
                    <div>{telegramTestMsg.text}</div>
                    {telegramTestMsg.link && (
                      <div style={{ marginTop: 8 }}>
                        <button
                          type="button"
                          onClick={() => {
                            if (/^https?:\/\//i.test(telegramTestMsg.link!)) {
                              openExternalUrl(telegramTestMsg.link!);
                            }
                          }}
                          style={{
                            display: 'inline-block',
                            padding: '6px 12px',
                            background: '#38bdf8',
                            color: '#0f172a',
                            borderRadius: 6,
                            fontWeight: 800,
                            fontSize: 12,
                            border: 'none',
                            cursor: 'pointer'
                          }}
                        >
                          {telegramTestMsg.linkText || 'Open Bot in Telegram'}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 4 }}>
                  <button
                    onClick={handleSaveTelegram}
                    disabled={telegramSaving}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '9px 18px',
                      borderRadius: 10,
                      background: '#10b981',
                      color: '#0f172a',
                      border: 'none',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: 'pointer',
                      opacity: telegramSaving ? 0.7 : 1
                    }}
                  >
                    <CheckCircle2 style={{ width: 16, height: 16 }} />
                    {telegramSaving ? 'Saving...' : 'Save Settings'}
                  </button>

                  <button
                    onClick={handleTestTelegram}
                    disabled={telegramTesting}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '9px 18px',
                      borderRadius: 10,
                      background: 'rgba(56, 189, 248, 0.15)',
                      color: '#38bdf8',
                      border: '1px solid rgba(56, 189, 248, 0.4)',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: 'pointer',
                      opacity: telegramTesting ? 0.7 : 1
                    }}
                  >
                    <RefreshCw style={{ width: 16, height: 16, animation: telegramTesting ? 'spin 1s linear infinite' : 'none' }} />
                    {telegramTesting ? 'Testing...' : 'Send Test Ping'}
                  </button>

                  <button
                    onClick={handleSendSampleAlert}
                    disabled={telegramTesting}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '9px 18px',
                      borderRadius: 10,
                      background: 'rgba(245, 158, 11, 0.15)',
                      color: '#fbbf24',
                      border: '1px solid rgba(245, 158, 11, 0.4)',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    <Zap style={{ width: 16, height: 16 }} />
                    Trigger Sample 100K Alert
                  </button>

                  <button
                    onClick={handleSendMorningDigest}
                    disabled={telegramTesting}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '9px 18px',
                      borderRadius: 10,
                      background: 'rgba(168, 85, 247, 0.15)',
                      color: '#c084fc',
                      border: '1px solid rgba(168, 85, 247, 0.4)',
                      fontSize: 13,
                      fontWeight: 800,
                      cursor: 'pointer'
                    }}
                  >
                    <Send style={{ width: 16, height: 16 }} />
                    Dispatch Morning Digest
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
