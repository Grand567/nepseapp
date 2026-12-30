// proxy/routes/tradersZoneRoutes.mjs
/**
 * Drabyashree NEPSE — Traders Zone & Smart Money Pro Routes
 * All Pro-gated endpoints enforce server-side `resolveSubscriptionTier` with
 * `Cache-Control: private, no-store` so Free clients never receive Pro payloads.
 */

import express from 'express';
import crypto from 'crypto';
import { db } from '../db/ledgerStore.js';
import { resolveSubscriptionTier } from '../middleware/resolveSubscriptionTier.mjs';
import {
  computeCrossSectionalAnalytics,
  queryBulkTransactions,
  queryUnusualTrades,
  queryZeroSumAudit,
  queryBrokerFavourites,
  queryPlayersChoices,
  queryDividendKings,
  queryLockinCalendar,
  queryCircuitSetup,
  upsertMetadataEnrichment,
} from '../utils/tradersZoneEngine.mjs';
import {
  selectAlphaSniperPicks,
  auditSingleSymbol22Features,
  evaluateAlphaSniperTrackRecord,
} from '../utils/alphaSniperEngine.mjs';

const router = express.Router();

const SEBON_DISCLAIMER = 'Algorithmic quantitative analytics for educational & research use only — not SEBON-licensed investment advice.';

function requireProAccess(req, res, next) {
  if (!req.isPro) {
    return res.status(403).json({
      success: false,
      proRequired: true,
      tier: req.subscriptionTier || 'free',
      error: 'Drabyashree PRO subscription required to access this institutional analytics feed.',
    });
  }
  return next();
}

function requireAdminKey(req, res, next) {
  const secrets = [process.env.ADMIN_API_KEY, process.env.PROXY_ADMIN_SECRET, process.env.INTERNAL_CRON_SECRET].filter(Boolean);
  const authHeader = String(req.headers?.authorization || '');
  const bearer = /^Bearer\s+/i.test(authHeader) ? authHeader.replace(/^Bearer\s+/i, '').trim() : '';
  const provided = String(req.headers?.['x-admin-key'] || bearer || '').trim();
  if (!provided || secrets.length === 0) {
    return res.status(401).json({ success: false, error: 'Admin authorization required.' });
  }
  const pBuf = Buffer.from(provided);
  for (const s of secrets) {
    const sBuf = Buffer.from(String(s));
    if (pBuf.length === sBuf.length && crypto.timingSafeEqual(pBuf, sBuf)) {
      return next();
    }
  }
  return res.status(403).json({ success: false, error: 'Invalid admin key.' });
}

// 1. Bulk Market Transactions (Self-Cross Stripped by Default)
router.get('/floorsheet/bulk-transactions', resolveSubscriptionTier, requireProAccess, (req, res) => {
  try {
    const data = queryBulkTransactions(db, {
      date: req.query.date,
      minAmt: req.query.minAmt,
      minKitta: req.query.minKitta,
      excludeCross: req.query.excludeCross,
      symbol: req.query.symbol,
      broker: req.query.broker,
      limit: req.query.limit,
    });
    res.json({ success: true, disclaimer: SEBON_DISCLAIMER, ...data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Unusual Trades (Statistical Floorsheet Ticket-Size Z-Score + Turnover Anomalies)
router.get('/floorsheet/unusual-trades', resolveSubscriptionTier, requireProAccess, (req, res) => {
  try {
    const data = queryUnusualTrades(db, {
      date: req.query.date,
      excludeCross: req.query.excludeCross,
      minZ: req.query.minZ,
    });
    res.json({ success: true, disclaimer: SEBON_DISCLAIMER, ...data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Zero-Sum Exchange Conservation Audit (Σ Buy === Σ Sell, Δ = 0)
router.get('/floorsheet/zero-sum-audit', resolveSubscriptionTier, requireProAccess, (req, res) => {
  try {
    const data = queryZeroSumAudit(db, req.query.date || null);
    res.json({ success: true, disclaimer: SEBON_DISCLAIMER, ...data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Per-Broker Favourites (#1-#101 across strict 5D/22D/66D Mon-Fri trading sessions)
router.get('/broker/favourites/:brokerId', resolveSubscriptionTier, requireProAccess, (req, res) => {
  try {
    const data = queryBrokerFavourites(db, req.params.brokerId, {
      sessions: req.query.sessions || req.query.days || 5,
    });
    res.json({ success: true, disclaimer: SEBON_DISCLAIMER, ...data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Multi-Session Players Choices (5D/15D Persistence + Cross-Stripped BCR3 + VWAP Cushion)
router.get('/market/players-choices', resolveSubscriptionTier, requireProAccess, (req, res) => {
  try {
    const data = queryPlayersChoices(db, {
      sessions: req.query.sessions || req.query.days || 5,
      minAvgTurnover: req.query.minAvgTurnover,
    });
    res.json({ success: true, disclaimer: SEBON_DISCLAIMER, ...data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. IBD 1-99 Cross-Sectional RS Rating & Mansfield RS Leaderboard
router.get('/market/rs-ratings', resolveSubscriptionTier, requireProAccess, (req, res) => {
  try {
    const cs = computeCrossSectionalAnalytics(db);
    const minRs = Number(req.query.minRs || 0);
    const sector = String(req.query.sector || '').trim().toLowerCase();
    const risingOnly = String(req.query.risingOnly || '') === 'true';
    let rows = cs.rsRatings;
    if (minRs > 0) rows = rows.filter(r => r.rsRating >= minRs);
    if (sector && sector !== 'all') rows = rows.filter(r => String(r.sector || '').toLowerCase().includes(sector));
    if (risingOnly) rows = rows.filter(r => (r.rsDelta5d || 0) > 0);
    res.json({
      success: true,
      disclaimer: SEBON_DISCLAIMER,
      asOfDate: cs.asOfDate,
      computedMs: cs.computedMs,
      rsRankedCount: cs.rsRankedCount,
      count: rows.length,
      rows,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7. RSI / MACD / MFI Divergence Signals (Ex-Book-Closure Adjusted)
router.get('/market/divergences', resolveSubscriptionTier, requireProAccess, (req, res) => {
  try {
    const cs = computeCrossSectionalAnalytics(db);
    const kind = String(req.query.kind || 'ALL').toUpperCase();
    const osc = String(req.query.oscillator || 'ALL').toUpperCase();
    let rows = cs.divergences;
    if (kind !== 'ALL') rows = rows.filter(r => r.kind === kind || r.direction === kind);
    if (osc !== 'ALL') rows = rows.filter(r => r.oscillator === osc);
    res.json({
      success: true,
      disclaimer: SEBON_DISCLAIMER,
      asOfDate: cs.asOfDate,
      count: rows.length,
      rows,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 8. Fresh Indicator Signals (Strict T-1 -> T Crossovers)
router.get('/market/fresh-signals', resolveSubscriptionTier, requireProAccess, (req, res) => {
  try {
    const cs = computeCrossSectionalAnalytics(db);
    const dir = String(req.query.direction || 'ALL').toUpperCase();
    const volOnly = String(req.query.volConfirmed || '') === 'true';
    let rows = cs.freshSignals;
    if (dir === 'BULL' || dir === 'BEAR') rows = rows.filter(r => r.direction === dir);
    if (volOnly) rows = rows.filter(r => r.confirmedByVolume);
    res.json({
      success: true,
      disclaimer: SEBON_DISCLAIMER,
      asOfDate: cs.asOfDate,
      count: rows.length,
      rows,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9. Dividend Kings (197-scrip nepse_all_dividends.json + Live Yield vs 7.5% FD)
router.get('/market/dividend-kings', resolveSubscriptionTier, (req, res) => {
  try {
    const data = queryDividendKings(db);
    // Free users see top 15 preview; PRO users see full 197-scrip leaderboard
    const rows = req.isPro ? data.kings : data.kings.slice(0, 15);
    res.json({
      success: true,
      disclaimer: SEBON_DISCLAIMER,
      isPro: req.isPro,
      asOfDate: data.asOfDate,
      fdBenchmarkPct: data.fdBenchmarkPct,
      totalAvailable: data.count,
      count: rows.length,
      kings: rows,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 10. Unified Lock-In Calendar (Promoter 3Y + Mutual Fund 5% IPO Quota 6-Month Unlock)
router.get('/market/lockin-calendar', resolveSubscriptionTier, (req, res) => {
  try {
    const data = queryLockinCalendar(db, { type: req.query.type || 'ALL' });
    res.json({ success: true, disclaimer: SEBON_DISCLAIMER, ...data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 11. Circuit Setup (±15% Post-April 2026 + Consecutive Streak + Queue Depth)
router.get('/market/circuit-setup', resolveSubscriptionTier, requireProAccess, (req, res) => {
  try {
    const data = queryCircuitSetup(db);
    res.json({ success: true, disclaimer: SEBON_DISCLAIMER, ...data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 12. Compact Full-Board Precomputed Metrics Snapshot (for Volatility, Consolidation, Volume Scan, Custom Screener, Stockwise)
router.get('/market/traders-zone-metrics', resolveSubscriptionTier, (req, res) => {
  try {
    const cs = computeCrossSectionalAnalytics(db);
    const compact = {};
    for (const [sym, s] of Object.entries(cs.bySymbol)) {
      compact[sym] = {
        rsRating: s.rsRating,
        rsDelta5d: s.rsDelta5d,
        mansfieldRsNepse: s.mansfieldRsNepse,
        avgTurnover20: s.avgTurnover20,
        rvol20: s.rvol20,
        volZScore20: s.volZScore20,
        upDownVolRatio10: s.upDownVolRatio10,
        isVolumeDryUp: s.isVolumeDryUp,
        atr14Pct: s.atr14Pct,
        hv20Pct: s.hv20Pct,
        adr20Pct: s.adr20Pct,
        range5Pct: s.range5Pct,
        range10Pct: s.range10Pct,
        range20Pct: s.range20Pct,
        bbw20Pct: s.bbw20Pct,
        isNr7: s.isNr7,
        posCircuitStreak: s.posCircuitStreak,
        negCircuitStreak: s.negCircuitStreak,
        rsi14: s.rsi14,
        ema20: s.ema20,
        sma50: s.sma50,
        trendContext: s.trendContext,
        freshCount: s.freshSignals?.length || 0,
        divCount: s.divergences?.length || 0,
        bcr3BuyPct: s.bcr3BuyPct ?? null,
        nbar5d: s.nbar5d ?? null,
        leadBrokerId: s.leadBrokerId ?? null,
        leadBrokerName: s.leadBrokerName ?? null,
        exCaDetectedOnLatest: Boolean(s.exCaDetectedOnLatest),
        topDivergence: s.divergences?.[0]
          ? {
              label: s.divergences[0].label,
              direction: s.divergences[0].direction,
              oscillator: s.divergences[0].oscillator,
              strength: s.divergences[0].strength,
            }
          : null,
        topFreshSignal: s.freshSignals?.[0]
          ? {
              label: s.freshSignals[0].label,
              direction: s.freshSignals[0].direction,
              confirmedByVolume: Boolean(s.freshSignals[0].confirmedByVolume),
            }
          : null,
      };
    }
    res.json({
      success: true,
      disclaimer: SEBON_DISCLAIMER,
      asOfDate: cs.asOfDate,
      computedMs: cs.computedMs,
      count: Object.keys(compact).length,
      metrics: compact,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 13. Admin Metadata Enrichment Upsert (Promoter 3Y, MF 6M Lock-Ins, BFI NPL/CAR/Float)
router.post('/admin/metadata-enrichment', requireAdminKey, (req, res) => {
  try {
    const out = upsertMetadataEnrichment(db, req.body || {});
    res.json({ success: true, ...out });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 14. Dual-Track Alpha Sniper (Unified PRO — Single Source of Truth with @Drabyashreebot)
router.get('/market/alpha-sniper', resolveSubscriptionTier, requireProAccess, (req, res) => {
  try {
    const result = selectAlphaSniperPicks(db, { ignoreCooldown: true });
    const trackRecord = evaluateAlphaSniperTrackRecord(db, 20);
    res.json({
      success: true,
      disclaimer: SEBON_DISCLAIMER,
      ...result,
      trackRecord,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 15. Full 22-Feature Single-Stock Alpha Scan & 8-Veto Scorecard (mirrors /scan SYMBOL)
router.get('/market/alpha-scan/:symbol', resolveSubscriptionTier, requireProAccess, (req, res) => {
  try {
    const audit = auditSingleSymbol22Features(db, req.params.symbol);
    res.json({
      success: true,
      disclaimer: SEBON_DISCLAIMER,
      ...audit,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
