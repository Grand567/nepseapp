// proxy/routes/proAnalyticsRoutes.mjs
// Modular Express router for Drabyashree Pro gated stock intelligence endpoints:
//   - GET /api/pro/broker-dominance/:symbol
//   - GET /api/pro/technical-edge/:symbol
// Strictly enforces server-side subscription verification via resolveSubscriptionTier (req.isPro).

import express from 'express';
import { resolveSubscriptionTier } from '../middleware/resolveSubscriptionTier.mjs';
import {
  gateBrokerDominanceResponse,
  gateTechnicalEdgeResponse,
} from '../utils/proSignalGate.mjs';
import {
  computeBrokerDominance,
  resolveDominanceTimeframe,
} from '../../src/utils/brokerDominanceEngine.js';
import { buildTechnicalEdgeReport } from '../../src/utils/technicalEdgeEngine.js';

export function createProAnalyticsRouter({
  sanitizeSymbol,
  getSymbolHistoryFromDb,
  calculateMultiDayDiagnostics,
  enrichWithMicrostructure,
  getOrFetchBrokerAnalysis,
  isLiveOrPostCloseSettlementWindow,
  formatNptDateIso,
  getPriceHistoryInternal,
  db,
}) {
  const router = express.Router();

  router.get('/broker-dominance/:symbol', resolveSubscriptionTier, async (req, res) => {
    try {
      const symbol = sanitizeSymbol(req.params.symbol);
      if (!symbol) {
        return res.status(400).json({ success: false, error: 'Invalid stock symbol', data: null });
      }
      const tf = resolveDominanceTimeframe(req.query.timeframe || req.query.days || '1D');
      const metric = String(req.query.metric || 'netKitta').trim() === 'turnover' ? 'turnover' : 'netKitta';

      if (!req.isPro) {
        return res.json(gateBrokerDominanceResponse({ success: true, symbol, timeframe: tf }, { isPro: false }));
      }

      let rawBrokerData = null;
      let source = 'sqlite_ledger_verified';

      // 1. Primary: SQLite daily_broker_ledger history sliced to exact trading sessions
      try {
        const fullHistory = getSymbolHistoryFromDb(symbol, Math.max(30, tf.tradingSessions + 5));
        if (Array.isArray(fullHistory) && fullHistory.length > 0) {
          const sliced = fullHistory.slice(0, tf.tradingSessions);
          const diag = calculateMultiDayDiagnostics(sliced, sliced.length);
          if (diag && (diag.brokers?.length > 0 || diag.allBrokers?.length > 0)) {
            rawBrokerData = enrichWithMicrostructure(symbol, tf.tradingSessions, diag, '');
          }
        }
      } catch (dbErr) {
        console.warn(`[pro/broker-dominance] SQLite lookup warning for ${symbol}:`, dbErr.message);
      }

      // 2. Fallback: Multi-date Broker Vault if SQLite did not have enough sessions
      if (!rawBrokerData) {
        try {
          const vault = await Promise.race([
            getOrFetchBrokerAnalysis(symbol, tf.tradingSessions, { refresh: req.query.refresh === 'true' }).catch(() => null),
            new Promise((resolve) => setTimeout(() => resolve(null), 4000)),
          ]);
          if (vault && (vault.brokers?.length > 0 || vault.topBuyers?.length > 0)) {
            rawBrokerData = enrichWithMicrostructure(symbol, tf.tradingSessions, vault, '');
            source = 'broker_vault_verified';
          }
        } catch (_) {}
      }

      const isLiveSession = isLiveOrPostCloseSettlementWindow();
      const todayIso = formatNptDateIso(new Date());
      const dataDate = String(rawBrokerData?.businessDate || rawBrokerData?.toDate || rawBrokerData?.date || '').slice(0, 10);
      const isShowingPriorSettledDuringLive = Boolean(isLiveSession && tf.tradingSessions === 1 && dataDate && dataDate < todayIso);

      const dominance = computeBrokerDominance(rawBrokerData, {
        symbol,
        timeframe: tf.id,
        metric,
      });

      if (isShowingPriorSettledDuringLive && dominance?.sessionMeta) {
        dominance.liveNotice = `Live broker IDs settle after 3:00 PM NPT · Showing last settled session (${dataDate}).`;
      }

      return res.json(
        gateBrokerDominanceResponse(
          {
            success: true,
            symbol,
            timeframe: tf,
            source,
            data: dominance,
          },
          { isPro: true }
        )
      );
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message, data: null });
    }
  });

  router.get('/technical-edge/:symbol', resolveSubscriptionTier, async (req, res) => {
    try {
      const symbol = sanitizeSymbol(req.params.symbol);
      if (!symbol) {
        return res.status(400).json({ success: false, error: 'Invalid stock symbol', data: null });
      }

      if (!req.isPro) {
        return res.json(gateTechnicalEdgeResponse({ success: true, symbol }, { isPro: false }));
      }

      const candles = await getPriceHistoryInternal(symbol, 365);

      let corporateActions = [];
      try {
        if (db) {
          const rows = db.prepare(`
            SELECT fiscal_year, bonus_share_pct, cash_dividend_pct, right_share_pct, book_close_date
            FROM scrip_corporate_actions
            WHERE UPPER(symbol) = ?
            ORDER BY book_close_date DESC
            LIMIT 25
          `).all(symbol);
          if (Array.isArray(rows)) {
            corporateActions = rows.map((r) => ({
              fiscalYear: r.fiscal_year,
              bonus: Number(r.bonus_share_pct || 0),
              cash: Number(r.cash_dividend_pct || 0),
              right: Number(r.right_share_pct || 0),
              bookCloseDate: r.book_close_date || null,
            }));
          }
        }
      } catch (_) {}

      const report = buildTechnicalEdgeReport(candles || [], {
        symbol,
        corporateActions,
      });

      return res.json(
        gateTechnicalEdgeResponse(
          {
            success: true,
            symbol,
            source: 'nepse_sqlite_verified',
            data: report,
          },
          { isPro: true }
        )
      );
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message, data: null });
    }
  });

  return router;
}

export default createProAnalyticsRouter;
