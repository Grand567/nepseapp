import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { FileText, ExternalLink, Calendar, Bell, Newspaper, ChevronRight, Filter, AlertCircle, Sparkles, RefreshCw } from 'lucide-react';
import { fetchMarketNews, fetchCompanyQuarterlyReports } from '../utils/servicesApi';
import { NEPALI_NAME_TO_SYMBOL, classifyCorporateArticle } from '../services/merolaganiNewsService.js';
import { getProxyBase } from '../utils/proxyBase.js';
import { openExternalUrl } from '../utils/externalLinks';

export default function StockReportsAnnouncementsCard({ symbol = '', companyName = '', sector = '' }) {
  const [activeTab, setActiveTab] = useState('news'); // default to 'news' or 'reports'
  const [newsFilter, setNewsFilter] = useState('all'); // 'all' | 'DIVIDEND' | 'RIGHT_SHARE' | 'BOOK_CLOSURE' | 'FINANCIAL'
  const [realNews, setRealNews] = useState([]);
  const [realReports, setRealReports] = useState([]);
  const [qoqDelta, setQoqDelta] = useState(null);
  const [loadingNews, setLoadingNews] = useState(true);
  const [loadingReports, setLoadingReports] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const userPickedTabRef = useRef(false);
  const newsSeqRef = useRef(0);
  const reportsSeqRef = useRef(0);

  const sym = (symbol || 'STOCK').toUpperCase();
  const displayName = companyName || sym;
  const escapedSym = sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const symBoundaryRe = useMemo(
    () => new RegExp(`(^|[^A-Z0-9])${escapedSym}([^A-Z0-9]|$)`, 'i'),
    [escapedSym]
  );

  const loadReports = useCallback(async () => {
    if (!symbol) return;
    const seq = ++reportsSeqRef.current;
    setLoadingReports(true);
    try {
      const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 8000));
      const rep = await Promise.race([fetchCompanyQuarterlyReports(sym), timeoutPromise]);
      if (seq !== reportsSeqRef.current) return;
      const data = rep?.data || rep;
      if (data && Array.isArray(data.quarters)) {
        setRealReports(data.quarters);
        setQoqDelta(
          data.qoqEpsDelta != null
            ? { delta: data.qoqEpsDelta, pct: data.qoqEpsDeltaPct }
            : null
        );
      } else {
        setRealReports([]);
        setQoqDelta(null);
      }
    } catch (_) {
      if (seq === reportsSeqRef.current) setRealReports([]);
    } finally {
      if (seq === reportsSeqRef.current) setLoadingReports(false);
    }
  }, [symbol, sym]);

  const loadNewsAndAlerts = useCallback(async (force = false) => {
    if (!symbol) return;
    const seq = ++newsSeqRef.current;
    setLoadingNews(true);

    try {
      // 1. Fetch portal news with 15-second guard so primary + fallback endpoints complete cleanly
      const newsTimeout = new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 15000));
      const articlesPromise = Promise.race([fetchMarketNews(force), newsTimeout]).catch(() => []);

      // 2. Fetch live broadcast notifications
      const notifPromise = (async () => {
        try {
          const base = getProxyBase();
          const res = await fetch(`${base}/api/notifications?limit=50`, {
            headers: { 'Bypass-Tunnel-Reminder': 'true' },
            signal: AbortSignal.timeout(4000)
          });
          const json = await res.json();
          return (json.success && Array.isArray(json.data)) ? json.data : [];
        } catch (_) {
          return [];
        }
      })();

      const [articles, notifications] = await Promise.all([articlesPromise, notifPromise]);
      if (seq !== newsSeqRef.current) return;

      const matched = [];
      const seen = new Set();

      const addCandidate = (item) => {
        const title = (item.title || item.headline || item.body || '').trim();
        if (!title) return;
        const key = (item.url || item.link || title).toLowerCase();
        if (seen.has(key)) return;

        const text = `${title} ${item.summary || item.description || ''} ${item.body || ''}`;
        let matches = false;

        if (item.symbol && String(item.symbol).toUpperCase() === sym) {
          matches = true;
        } else if (symBoundaryRe.test(text)) {
          matches = true;
        } else if (companyName && text.toLowerCase().includes(companyName.toLowerCase())) {
          matches = true;
        } else {
          const cleanName = (companyName || '').toLowerCase().replace(/\b(limited|ltd|public limited|company|co\.|pvt|corp|corporation)\b/gi, '').replace(/[^\w\s]/g, ' ').trim();
          if (cleanName.length >= 4 && text.toLowerCase().includes(cleanName)) {
            matches = true;
          } else {
            for (const [npName, s] of Object.entries(NEPALI_NAME_TO_SYMBOL)) {
              if (s === sym && text.includes(npName)) {
                matches = true;
                break;
              }
            }
          }
        }

        if (matches) {
          seen.add(key);
          const classification = classifyCorporateArticle(item);
          matched.push({
            ...item,
            classification,
            displayTitle: title,
            pubDate: item.pubDate || item.date || item.triggeredAt || 'Recent',
            source: item.source || 'Financial Media'
          });
        }
      };

      // First prioritize notifications, then market news articles
      notifications.forEach(addCandidate);
      if (Array.isArray(articles)) articles.forEach(addCandidate);

      if (seq !== newsSeqRef.current) return;
      setRealNews(matched);
      setLastUpdated(new Date());
    } catch (e) {
      console.warn('[StockReportsAnnouncementsCard] News fetch notice:', e);
    } finally {
      if (seq === newsSeqRef.current) setLoadingNews(false);
    }
  }, [symbol, companyName, sym, symBoundaryRe]);

  // Reset symbol-scoped state and fetch fresh news & filings on symbol switch
  useEffect(() => {
    userPickedTabRef.current = false;
    setRealNews([]);
    setRealReports([]);
    loadNewsAndAlerts(false);
    loadReports(false);
    return () => {
      newsSeqRef.current++;
      reportsSeqRef.current++;
    };
  }, [loadNewsAndAlerts, loadReports]);

  // Auto-switch to Financial Reports when Company News is empty and filings exist
  useEffect(() => {
    if (!userPickedTabRef.current && !loadingNews && !loadingReports && realNews.length === 0 && realReports.length > 0 && activeTab === 'news') {
      setActiveTab('reports');
    }
  }, [loadingNews, loadingReports, realNews.length, realReports.length, activeTab]);

  // Tab switch auto-update: if switching to reports and reports empty, fetch fresh; if news and news empty, fetch fresh
  const handleTabSwitch = (newTab) => {
    userPickedTabRef.current = true;
    setActiveTab(newTab);
    if (newTab === 'reports' && realReports.length === 0) {
      loadReports(true);
    } else if (newTab === 'news' && realNews.length === 0) {
      loadNewsAndAlerts(true);
    }
  };

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    await Promise.all([loadNewsAndAlerts(true), loadReports(true)]).catch(() => {});
    setIsRefreshing(false);
  };

  // Financial Reports grouped strictly by verified filings (no fabricated fallback years)
  const reportYears = useMemo(() => {
    if (!realReports || realReports.length === 0) return [];
    const groups = {};
    for (const q of realReports) {
      const quarterLabel = q.quarter || q.period || 'Latest Period';
      const fy = q.fiscalYear || (quarterLabel.includes('FY') ? quarterLabel.split(' ').slice(0, 2).join(' ') : 'Current Fiscal Period');
      if (!groups[fy]) groups[fy] = [];
      groups[fy].push({
        title: `${sym} ${quarterLabel} Financial Report${q.eps != null ? ` (EPS: Rs ${q.eps})` : ''}`,
        date: q.reportDate || q.filingDate || 'Filing Date Pending',
        type: quarterLabel.includes('Q1') ? 'Q1' : (quarterLabel.includes('Q2') ? 'Q2' : (quarterLabel.includes('Q3') ? 'Q3' : (quarterLabel.includes('Q4') ? 'Q4' : 'Quarterly'))),
        eps: q.eps,
        netProfit: q.netProfit,
        netProfitCr: q.netProfitCr,
        paidUp: q.paidUp,
        netWorth: q.netWorth,
        pe: q.pe,
        pbv: q.pbv,
        roe: q.roe,
        npl: q.npl,
        car: q.car,
        distributableEps: q.distributableEps,
        cdRatio: q.cdRatio,
        costOfFunds: q.costOfFunds,
        interestSpread: q.interestSpread,
        impairmentCharge: q.impairmentCharge,
        retainedEarnings: q.retainedEarnings,
        reserves: q.reserves,
        operatingIncome: q.operatingIncome,
        electricitySales: q.electricitySales,
        financialExpenses: q.financialExpenses,
        nonOperatingGainPct: q.nonOperatingGainPct,
        debtToEquity: q.debtToEquity,
        interestCoverage: q.interestCoverage,
        currentRatio: q.currentRatio,
        hasPendingRightShare: q.hasPendingRightShare,
        hasPromoterSellNotice: q.hasPromoterSellNotice,
        healthGate: q.healthGate || null,
        freshness: q.freshness || null,
        source: q.source || 'NEPSE Filing'
      });
    }
    return Object.entries(groups).map(([fiscalYear, reports]) => ({ fiscalYear, reports }));
  }, [realReports, sym]);

  // News counts by corporate action category
  const filterCounts = useMemo(() => {
    const counts = { all: realNews.length, DIVIDEND: 0, RIGHT_SHARE: 0, BOOK_CLOSURE: 0, FINANCIAL: 0 };
    realNews.forEach(n => {
      const type = n.classification?.type;
      if (type && counts[type] !== undefined) {
        counts[type]++;
      }
    });
    return counts;
  }, [realNews]);

  // Filtered news items (strictly real verified articles only)
  const displayedNews = useMemo(() => {
    if (realNews.length === 0) return [];
    if (newsFilter === 'all') return realNews;
    return realNews.filter(n => n.classification?.type === newsFilter);
  }, [realNews, newsFilter]);

  // Dynamic Announcements / Corporate Disclosures strictly from verified feeds
  const announcements = useMemo(() => {
    const list = [];
    realNews.forEach(item => {
      const type = item.classification?.type;
      if (type === 'DIVIDEND' || type === 'RIGHT_SHARE' || type === 'BOOK_CLOSURE' || type === 'FINANCIAL') {
        list.push({
          title: item.displayTitle,
          date: item.pubDate,
          category: item.classification.badgeNp,
          badgeColor: item.classification.color,
          url: item.url || item.link
        });
      }
    });
    return list;
  }, [realNews]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Sub tabs: Financial Reports | Company News | Announcements */}
      <div style={{
        background: '#111827',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        borderRadius: 14,
        padding: '6px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 6,
        flexWrap: 'wrap'
      }}>
        <div style={{ display: 'flex', gap: 6, flex: 1, overflowX: 'auto' }}>
          {[
            { id: 'news', label: 'Company News', count: realNews.length > 0 ? realNews.length : null },
            { id: 'reports', label: 'Financial Reports', count: realReports.length > 0 ? realReports.length : null },
            { id: 'announcements', label: 'Announcements', count: announcements.length > 0 ? announcements.length : null }
          ].map(t => (
            <button
              key={t.id}
              type="button"
              onClick={() => handleTabSwitch(t.id)}
              style={{
                flex: 1,
                whiteSpace: 'nowrap',
                padding: '9px 12px',
                borderRadius: 10,
                border: 'none',
                fontSize: 12.5,
                fontWeight: 800,
                cursor: 'pointer',
                background: activeTab === t.id ? '#0f766e' : 'transparent',
                color: activeTab === t.id ? '#ffffff' : '#94a3b8',
                transition: 'all 0.15s ease',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6
              }}
            >
              <span>{t.label}</span>
              {t.count != null && (
                <span style={{
                  fontSize: 10,
                  padding: '1px 6px',
                  borderRadius: 999,
                  background: activeTab === t.id ? 'rgba(255,255,255,0.25)' : 'rgba(255,255,255,0.08)',
                  color: activeTab === t.id ? '#ffffff' : '#cbd5e1',
                  fontWeight: 800
                }}>
                  {t.count}
                </span>
              )}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={handleManualRefresh}
          disabled={loadingNews || loadingReports || isRefreshing}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 5,
            padding: '7px 12px',
            borderRadius: 8,
            border: '1px solid rgba(56, 189, 248, 0.3)',
            background: 'rgba(56, 189, 248, 0.08)',
            color: '#38bdf8',
            fontSize: 11.5,
            fontWeight: 700,
            cursor: (loadingNews || loadingReports || isRefreshing) ? 'not-allowed' : 'pointer',
            opacity: (loadingNews || loadingReports || isRefreshing) ? 0.7 : 1,
            whiteSpace: 'nowrap'
          }}
          title="Auto-update news and quarterly reports"
        >
          <RefreshCw className={isRefreshing ? 'animate-spin' : ''} style={{ width: 13, height: 13 }} />
          <span>{isRefreshing ? 'Updating...' : 'Update Latest'}</span>
        </button>
      </div>

      {/* Sub-tab 1: Company News & Alerts */}
      {activeTab === 'news' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* Category Filter Chips: All | Dividend | Right Share | Book Closure | Financials */}
          <div style={{
            display: 'flex',
            gap: 6,
            overflowX: 'auto',
            paddingBottom: 2
          }}>
            {[
              { id: 'all', label: 'All', count: filterCounts.all },
              { id: 'DIVIDEND', label: '💰 लाभांश / Bonus', count: filterCounts.DIVIDEND },
              { id: 'RIGHT_SHARE', label: '📈 हकप्रद / Rights', count: filterCounts.RIGHT_SHARE },
              { id: 'BOOK_CLOSURE', label: 'बुक क्लोज / AGM', count: filterCounts.BOOK_CLOSURE },
              { id: 'FINANCIAL', label: '📊 वित्तीय / Q-Reports', count: filterCounts.FINANCIAL }
            ].map(f => {
              const isSelected = newsFilter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setNewsFilter(f.id)}
                  style={{
                    padding: '5px 10px',
                    borderRadius: 8,
                    fontSize: 11,
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    cursor: 'pointer',
                    border: isSelected ? '1px solid #38bdf8' : '1px solid rgba(255,255,255,0.08)',
                    background: isSelected ? 'rgba(56, 189, 248, 0.18)' : '#1e293b',
                    color: isSelected ? '#38bdf8' : '#94a3b8',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 5,
                    transition: 'all 0.15s ease'
                  }}
                >
                  <span>{f.label}</span>
                  {f.count > 0 && (
                    <span style={{
                      fontSize: 9.5,
                      padding: '0 5px',
                      borderRadius: 999,
                      background: isSelected ? '#38bdf8' : 'rgba(255,255,255,0.1)',
                      color: isSelected ? '#0f172a' : '#cbd5e1',
                      fontWeight: 800
                    }}>
                      {f.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* News List */}
          {displayedNews.length === 0 ? (
            <div style={{
              background: '#111827',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 14,
              padding: '24px 16px',
              textAlign: 'center',
              color: '#94a3b8',
              fontSize: 12.5
            }}>
              यस वर्गमा {sym} को लागि कुनै पनि समाचार फेला परेन।
            </div>
          ) : (
            displayedNews.map((n, idx) => {
              const cls = n.classification || {
                badgeNp: '📰 कम्पनी समाचार',
                color: '#94a3b8',
                bg: 'rgba(148, 163, 184, 0.12)',
                border: 'rgba(148, 163, 184, 0.25)'
              };
              const isClickable = Boolean(n.url || n.link);

              return (
                <div
                  key={idx}
                  style={{
                    background: '#111827',
                    border: `1.5px solid ${cls.border || 'rgba(255, 255, 255, 0.08)'}`,
                    borderRadius: 14,
                    padding: '14px 16px',
                    display: 'flex',
                    gap: 14,
                    alignItems: 'flex-start',
                    cursor: isClickable ? 'pointer' : 'default',
                    transition: 'border-color 0.15s ease'
                  }}
                  onClick={() => {
                    if (isClickable) openExternalUrl(n.url || n.link);
                  }}
                >
                  <div style={{
                    width: 44,
                    height: 44,
                    borderRadius: 10,
                    background: cls.bg || 'rgba(56, 189, 248, 0.15)',
                    border: `1px solid ${cls.border || 'rgba(56, 189, 248, 0.3)'}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0
                  }}>
                    <Newspaper style={{ width: 22, height: 22, color: cls.color || '#38bdf8' }} />
                  </div>

                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 5, flexWrap: 'wrap' }}>
                      <span style={{
                        fontSize: 10.5,
                        fontWeight: 800,
                        padding: '2px 8px',
                        borderRadius: 6,
                        background: cls.bg,
                        color: cls.color,
                        border: `1px solid ${cls.border}`
                      }}>
                        {cls.badgeNp}
                      </span>
                      <span style={{ fontSize: 10.5, color: '#94a3b8', fontWeight: 700 }}>
                        {n.source || 'NEPSE / Portal'}
                      </span>
                    </div>

                    <div style={{ fontSize: 13.5, fontWeight: 800, color: '#ffffff', lineHeight: 1.45, marginBottom: 4 }}>
                      {n.displayTitle || n.titleNp || n.title || n.headline}
                    </div>

                    {n.titleEn && !n.summary && (
                      <div style={{ fontSize: 12, color: '#94a3b8', lineHeight: 1.4, marginBottom: 5 }}>
                        {n.titleEn}
                      </div>
                    )}

                    {(n.summary || n.description) && (
                      <div style={{ fontSize: 12, color: '#cbd5e1', lineHeight: 1.4, marginBottom: 6 }}>
                        {n.summary || n.description}
                      </div>
                    )}

                    <div style={{ fontSize: 11, color: '#38bdf8', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ color: '#94a3b8' }}>{n.pubDate || n.date || 'Recent'}</span>
                      {isClickable && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, fontWeight: 700 }}>
                          • पूरा समाचार पढ्नुहोस् <ExternalLink style={{ width: 12, height: 12 }} />
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Sub-tab 2: Financial Reports View */}
      {activeTab === 'reports' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {loadingReports && (
            <div style={{ textAlign: 'center', padding: '16px', color: '#94a3b8', fontSize: 12 }}>
              <div className="inline-block animate-spin mr-2">⏳</div>
              Fetching latest audited quarterly financial statements for {sym}...
            </div>
          )}

          {qoqDelta && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '9px 14px',
              borderRadius: 10,
              background: qoqDelta.delta >= 0 ? 'rgba(16, 185, 129, 0.10)' : 'rgba(244, 63, 94, 0.10)',
              border: `1px solid ${qoqDelta.delta >= 0 ? 'rgba(16, 185, 129, 0.3)' : 'rgba(244, 63, 94, 0.3)'}`,
              fontSize: 12,
              fontWeight: 700,
              color: qoqDelta.delta >= 0 ? '#34d399' : '#fb7185'
            }}>
              <span>Quarter-on-Quarter EPS Change ({realReports.length} periods tracked)</span>
              <span>
                {qoqDelta.delta >= 0 ? '+' : ''}Rs. {qoqDelta.delta}
                {qoqDelta.pct != null ? ` (${qoqDelta.pct >= 0 ? '+' : ''}${qoqDelta.pct}%)` : ''}
              </span>
            </div>
          )}

          {reportYears.length === 0 && !loadingReports ? (
            <div style={{
              background: '#111827',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 14,
              padding: '24px 16px',
              textAlign: 'center',
              color: '#94a3b8',
              fontSize: 12.5
            }}>
              No verified quarterly financial filings synced yet for {sym}.
            </div>
          ) : (
            reportYears.map((yr, idx) => (
            <div key={idx}>
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                marginBottom: 10
              }}>
                <div style={{ flex: 1, height: 1, background: 'rgba(255,255,255,0.1)' }} />
                <span style={{ fontSize: 12.5, fontWeight: 900, color: '#cbd5e1', letterSpacing: '0.04em' }}>
                  {yr.fiscalYear.split(' ')[0]}
                </span>
                <div style={{ flex: 1, height: 1, background: 'rgba(255,255,255,0.1)' }} />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {yr.reports.map((r, rIdx) => {
                  const metrics = [
                    r.eps != null ? { label: 'EPS (Annualized)', value: `Rs. ${r.eps}`, accent: '#34d399' } : null,
                    r.distributableEps != null ? { label: 'Distributable EPS', value: `Rs. ${r.distributableEps}`, accent: '#6ee7b7' } : null,
                    r.netProfitCr != null
                      ? { label: 'Net Profit (Est.)', value: `Rs. ${r.netProfitCr} Cr`, accent: '#38bdf8' }
                      : (r.netProfit != null ? { label: 'Net Profit (Est.)', value: `Rs. ${(r.netProfit / 1e5).toFixed(2)} L`, accent: '#38bdf8' } : null),
                    r.paidUp != null ? { label: 'Paid-Up Capital', value: `Rs. ${(r.paidUp / 1e7).toFixed(2)} Cr`, accent: '#cbd5e1' } : null,
                    r.netWorth != null ? { label: 'Book Value (BVPS)', value: `Rs. ${r.netWorth}`, accent: '#38bdf8' } : null,
                    r.roe != null ? { label: 'ROE', value: `${r.roe}%`, accent: r.roe >= 12 ? '#34d399' : '#fbbf24' } : null,
                    r.pe != null ? { label: 'P/E Ratio', value: `${r.pe}x`, accent: '#cbd5e1' } : null,
                    r.pbv != null ? { label: 'P/B Ratio', value: `${r.pbv}x`, accent: '#cbd5e1' } : null,
                    r.npl != null ? { label: 'NPL %', value: `${r.npl}%`, accent: r.npl > 4 ? '#f87171' : '#fbbf24' } : null,
                    r.car != null ? { label: 'CAR %', value: `${r.car}%`, accent: r.car >= 11 ? '#34d399' : '#f87171' } : null,
                    r.cdRatio != null ? { label: 'CD Ratio', value: `${r.cdRatio}%`, accent: r.cdRatio <= 89.5 ? '#38bdf8' : '#f87171' } : null,
                    r.costOfFunds != null ? { label: 'Cost of Funds', value: `${r.costOfFunds}%`, accent: '#cbd5e1' } : null,
                    r.interestSpread != null ? { label: 'Interest Spread', value: `${r.interestSpread}%`, accent: '#cbd5e1' } : null,
                    r.impairmentCharge != null ? { label: 'Impairment Charge', value: `Rs. ${(r.impairmentCharge / 1e7).toFixed(2)} Cr`, accent: '#fbbf24' } : null,
                    r.retainedEarnings != null ? { label: 'Retained Earnings', value: `Rs. ${(r.retainedEarnings / 1e7).toFixed(2)} Cr`, accent: r.retainedEarnings >= 0 ? '#34d399' : '#f87171' } : null,
                    r.reserves != null ? { label: 'Reserves & Surplus', value: `Rs. ${(r.reserves / 1e7).toFixed(2)} Cr`, accent: '#cbd5e1' } : null,
                    r.electricitySales != null ? { label: 'Electricity Sales', value: `Rs. ${(r.electricitySales / 1e7).toFixed(2)} Cr`, accent: '#38bdf8' } : (r.operatingIncome != null ? { label: 'Operating Income', value: `Rs. ${(r.operatingIncome / 1e7).toFixed(2)} Cr`, accent: '#38bdf8' } : null),
                    r.debtToEquity != null ? { label: 'Debt / Equity', value: `${r.debtToEquity}x`, accent: r.debtToEquity <= 2.5 ? '#34d399' : '#fbbf24' } : null,
                    r.interestCoverage != null ? { label: 'Interest Coverage', value: `${r.interestCoverage}x`, accent: r.interestCoverage >= 1.5 ? '#34d399' : '#f87171' } : null,
                    r.currentRatio != null ? { label: 'Current Ratio', value: `${r.currentRatio}x`, accent: r.currentRatio >= 1 ? '#34d399' : '#fbbf24' } : null,
                    r.nonOperatingGainPct != null ? { label: 'Non-Op Gain %', value: `${r.nonOperatingGainPct}%`, accent: r.nonOperatingGainPct > 25 ? '#fbbf24' : '#94a3b8' } : null,
                  ].filter(Boolean);

                  return (
                    <div
                      key={rIdx}
                      style={{
                        background: '#111827',
                        border: '1px solid rgba(255, 255, 255, 0.08)',
                        borderRadius: 12,
                        padding: '14px 16px',
                        cursor: 'pointer',
                        transition: 'border-color 0.15s ease'
                      }}
                      onClick={() => {
                        openExternalUrl(`https://nepalstock.com.np/company/detail/${sym}`);
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                          <div style={{
                            width: 34, height: 34, borderRadius: 8,
                            background: 'rgba(56, 189, 248, 0.12)',
                            border: '1px solid rgba(56, 189, 248, 0.25)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            flexShrink: 0
                          }}>
                            <FileText style={{ width: 16, height: 16, color: '#38bdf8' }} />
                          </div>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 13, fontWeight: 700, color: '#ffffff', lineHeight: 1.4, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <span>{r.title}</span>
                              {r.freshness?.isStale && (
                                <span style={{ fontSize: 10.5, padding: '2px 7px', borderRadius: 999, background: 'rgba(245, 158, 11, 0.15)', border: '1px solid rgba(245, 158, 11, 0.35)', color: '#fbbf24', fontWeight: 800 }}>
                                  {r.freshness.label}
                                </span>
                              )}
                              {r.freshness && !r.freshness.isStale && r.freshness.ageDays != null && (
                                <span style={{ fontSize: 10.5, padding: '2px 7px', borderRadius: 999, background: 'rgba(16, 185, 129, 0.14)', border: '1px solid rgba(16, 185, 129, 0.3)', color: '#34d399', fontWeight: 800 }}>
                                  Qtr Age {r.freshness.ageDays}d
                                </span>
                              )}
                              {r.healthGate && (
                                <span style={{
                                  fontSize: 10.5, padding: '2px 7px', borderRadius: 999, fontWeight: 800,
                                  background: r.healthGate.status === 'PASS' ? 'rgba(16, 185, 129, 0.14)' : r.healthGate.status === 'CAUTION' ? 'rgba(245, 158, 11, 0.15)' : 'rgba(244, 63, 94, 0.16)',
                                  border: `1px solid ${r.healthGate.status === 'PASS' ? 'rgba(16, 185, 129, 0.35)' : r.healthGate.status === 'CAUTION' ? 'rgba(245, 158, 11, 0.35)' : 'rgba(244, 63, 94, 0.4)'}`,
                                  color: r.healthGate.status === 'PASS' ? '#34d399' : r.healthGate.status === 'CAUTION' ? '#fbbf24' : '#fb7185'
                                }}>
                                  Health: {r.healthGate.status}
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: 11.5, color: '#94a3b8', marginTop: 3, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                              <span>{r.date}</span>
                              {r.source && <span style={{ color: '#64748b' }}>• {r.source}</span>}
                            </div>
                          </div>
                        </div>

                        <ExternalLink style={{ width: 16, height: 16, color: '#94a3b8', flexShrink: 0 }} />
                      </div>

                      {metrics.length > 0 && (
                        <div style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fill, minmax(125px, 1fr))',
                          gap: 8,
                          marginTop: 12,
                          paddingTop: 10,
                          borderTop: '1px solid rgba(255, 255, 255, 0.06)'
                        }}>
                          {metrics.map((m) => (
                            <div key={m.label} style={{ background: 'rgba(15, 23, 42, 0.75)', borderRadius: 8, padding: '7px 10px', border: '1px solid rgba(255,255,255,0.05)' }}>
                              <div style={{ fontSize: 10, color: '#94a3b8', fontWeight: 600 }}>{m.label}</div>
                              <div style={{ fontSize: 12.5, color: m.accent, fontWeight: 800, marginTop: 2 }}>{m.value}</div>
                            </div>
                          ))}
                        </div>
                      )}

                      {r.healthGate?.flags?.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                          {r.healthGate.flags.map((flag, fIdx) => (
                            <span key={fIdx} style={{
                              fontSize: 10.5, padding: '2px 8px', borderRadius: 6, fontWeight: 700,
                              background: (r.healthGate.vetoes || []).includes(flag) ? 'rgba(244, 63, 94, 0.14)' : 'rgba(245, 158, 11, 0.14)',
                              border: `1px solid ${(r.healthGate.vetoes || []).includes(flag) ? 'rgba(244, 63, 94, 0.35)' : 'rgba(245, 158, 11, 0.35)'}`,
                              color: (r.healthGate.vetoes || []).includes(flag) ? '#fda4af' : '#fcd34d'
                            }}>
                              {flag}
                            </span>
                          ))}
                        </div>
                      )}

                      <div style={{ fontSize: 10.5, color: '#64748b', marginTop: 8 }}>
                        Cash Flow (OCF) is omitted in portal HTML tables — click card to view official NEPSE filing PDF for full cash flow & footnotes.
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )))}
        </div>
      )}

      {/* Sub-tab 3: Announcements View */}
      {activeTab === 'announcements' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {announcements.length === 0 ? (
            <div style={{
              background: '#111827',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 14,
              padding: '24px 16px',
              textAlign: 'center',
              color: '#94a3b8',
              fontSize: 12.5
            }}>
              No verified exchange disclosures or corporate announcements found for {sym}.
            </div>
          ) : (
            announcements.map((a, idx) => (
            <div
              key={idx}
              style={{
                background: '#111827',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                borderRadius: 14,
                padding: '14px 16px',
                display: 'flex',
                gap: 12,
                alignItems: 'flex-start',
                cursor: a.url ? 'pointer' : 'default'
              }}
              onClick={() => {
                if (a.url) openExternalUrl(a.url);
              }}
            >
              <div style={{
                width: 40,
                height: 40,
                borderRadius: '50%',
                background: `${a.badgeColor || '#38bdf8'}22`,
                border: `1px solid ${a.badgeColor || '#38bdf8'}55`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                fontSize: 10,
                fontWeight: 900,
                color: a.badgeColor || '#38bdf8'
              }}>
                ALERT
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, color: '#f8fafc', lineHeight: 1.45, fontWeight: 600 }}>
                  {a.title}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                  <span style={{
                    fontSize: 11.5,
                    color: '#94a3b8',
                    fontFamily: 'var(--font-mono)'
                  }}>
                    {a.date}
                  </span>
                  <span style={{
                    fontSize: 10, fontWeight: 800, padding: '1px 7px', borderRadius: 6,
                    background: `${a.badgeColor || '#38bdf8'}22`, color: a.badgeColor || '#38bdf8',
                    border: `1px solid ${a.badgeColor || '#38bdf8'}44`
                  }}>
                    {a.category}
                  </span>
                  {a.url && (
                    <span style={{ fontSize: 11, color: '#38bdf8', display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                      Read Notice <ExternalLink style={{ width: 11, height: 11 }} />
                    </span>
                  )}
                </div>
              </div>
            </div>
          )))}
        </div>
      )}
    </div>
  );
}
