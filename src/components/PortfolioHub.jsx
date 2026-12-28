// src/components/PortfolioHub.jsx
// Unified Portfolio & Bulk IPO Hub
// Merges Portfolio management and Bulk MeroShare IPO operations into a single tab.

import React, { useState, useEffect, Suspense } from 'react';
import { Wallet, Layers, Sparkles, TrendingUp, Sliders, CheckCircle2, PieChart } from 'lucide-react';
import Portfolio from './Portfolio';
import MeroShareHub from './MeroShareHub';
import CapitalRiskSimulatorView from './CapitalRiskSimulatorView';
import { retryableLazy } from '../utils/retryableLazy';
import { triggerHaptic } from '../utils/haptics';

const PortfolioTaxXRayService = retryableLazy(() => import('./PortfolioTaxXRayService'));

export default function PortfolioHub({
  marketStocks = [],
  userId,
  userEmail = '',
  apiStatus = 'live',
  initialSubTab = 'portfolio',
  onSelectStock
}) {
  const [subTab, setSubTab] = useState(() => {
    if (initialSubTab === 'bulk_ipo') return 'bulk_ipo';
    if (initialSubTab === 'accounts') return 'accounts';
    if (initialSubTab === 'synced') return 'synced';
    if (initialSubTab === 'simulator') return 'simulator';
    if (initialSubTab === 'tax_xray') return 'tax_xray';
    return 'portfolio';
  });

  useEffect(() => {
    if (initialSubTab === 'bulk_ipo' || initialSubTab === 'portfolio' || initialSubTab === 'accounts' || initialSubTab === 'synced' || initialSubTab === 'simulator' || initialSubTab === 'tax_xray') {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  useEffect(() => {
    const handleSubtabNav = (e) => {
      const target = e?.detail?.subTab;
      if (target === 'bulk_ipo' || target === 'portfolio' || target === 'accounts' || target === 'synced' || target === 'simulator' || target === 'tax_xray') {
        setSubTab(target);
      }
    };
    window.addEventListener('open_portfolio_subtab', handleSubtabNav);
    return () => window.removeEventListener('open_portfolio_subtab', handleSubtabNav);
  }, []);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100%', flex: 1 }}>
      {/* ── Institutional Segmented Navigation Switcher ── */}
      <div style={{
        position: 'sticky',
        top: 0,
        zIndex: 50,
        background: 'rgba(11, 14, 20, 0.95)',
        backdropFilter: 'blur(16px)',
        borderBottom: '1px solid var(--border)',
        padding: '10px 14px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center'
      }}>
        <div className="segmented-bar portfolio-segmented-bar" style={{ width: '100%', maxWidth: 520 }}>
          <button
            onClick={() => {
              triggerHaptic(25);
              setSubTab('portfolio');
            }}
            className={`segmented-pill ${subTab === 'portfolio' ? 'active' : ''}`}
            title="Consolidated Demat & Manual Portfolio"
          >
            <Wallet style={{ width: 15, height: 15 }} />
            <span>My Portfolio</span>
          </button>

          <button
            onClick={() => {
              triggerHaptic(25);
              setSubTab('bulk_ipo');
            }}
            className={`segmented-pill ${subTab === 'bulk_ipo' ? 'active' : ''}`}
            title="Bulk Apply and Verify Allotment Results"
          >
            <Sparkles style={{ width: 15, height: 15 }} />
            <span>Bulk IPO Portal</span>
          </button>

          <button
            onClick={() => {
              triggerHaptic(25);
              setSubTab('accounts');
            }}
            className={`segmented-pill ${subTab === 'accounts' ? 'active' : ''}`}
            title="Manage MeroShare BOID Credentials & DP Profiles"
          >
            <Layers style={{ width: 15, height: 15 }} />
            <span>Demat Accounts</span>
          </button>

          <button
            onClick={() => {
              triggerHaptic(25);
              setSubTab('synced');
            }}
            className={`segmented-pill ${subTab === 'synced' ? 'active' : ''}`}
            title="Cloud Synced Accounts & Portfolio Backup Status"
          >
            <CheckCircle2 style={{ width: 15, height: 15 }} />
            <span>Synced</span>
          </button>

          <button
            onClick={() => {
              triggerHaptic(25);
              setSubTab('simulator');
            }}
            className={`segmented-pill ${subTab === 'simulator' ? 'active' : ''}`}
            title="Dynamic Capital & Risk Simulator"
          >
            <Sliders style={{ width: 15, height: 15 }} />
            <span>Risk Simulator</span>
          </button>

          <button
            onClick={() => {
              triggerHaptic(25);
              setSubTab('tax_xray');
            }}
            className={`segmented-pill ${subTab === 'tax_xray' ? 'active' : ''}`}
            title="Sector Concentration, 365-Day CGT Countdown & ATR Risk X-Ray"
          >
            <PieChart style={{ width: 15, height: 15 }} />
            <span>Tax X-Ray</span>
          </button>
        </div>
      </div>

      {/* ── Tab Content ── */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
        {subTab === 'portfolio' ? (
          <Portfolio
            marketStocks={marketStocks}
            apiStatus={apiStatus}
            userId={userId}
            userEmail={userEmail}
            onSelectStock={onSelectStock}
            onSwitchToAccounts={() => setSubTab('accounts')}
            onSwitchToSimulator={() => setSubTab('simulator')}
          />
        ) : subTab === 'simulator' ? (
          <CapitalRiskSimulatorView
            onNavigateToPortfolio={() => setSubTab('portfolio')}
          />
        ) : subTab === 'tax_xray' ? (
          <div style={{ padding: '14px', maxWidth: 1120, width: '100%', margin: '0 auto' }}>
            <Suspense fallback={<div style={{ padding: 24, textAlign: 'center', color: '#94a3b8', fontSize: 12 }}>Loading Portfolio X-Ray…</div>}>
              <PortfolioTaxXRayService
                marketStocks={marketStocks}
                onSelectStock={onSelectStock}
              />
            </Suspense>
          </div>
        ) : (
          <MeroShareHub
            userId={userId}
            userEmail={userEmail}
            marketStocks={marketStocks}
            apiStatus={apiStatus}
            initialTab={subTab === 'bulk_ipo' ? 'ipo' : subTab === 'synced' ? 'synced' : 'accounts'}
            hideTopNav={true}
            onSwitchToPortfolio={() => setSubTab('portfolio')}
            onSwitchToSynced={() => setSubTab('synced')}
          />
        )}
      </div>
    </div>
  );
}
