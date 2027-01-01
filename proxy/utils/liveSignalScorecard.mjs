// proxy/utils/liveSignalScorecard.mjs
/**
 * Auto-Graded Live Signal Scorecard (T+5 / T+7 / T+10 / T+15)
 * ───────────────────────────────────────────────────────────────────────────
 * Zero look-ahead evaluation of signals in `algorithmic_signal_ledger` against
 * subsequent settled OHLCV closes in `daily_stock_summary`, net of statutory
 * NEPSE round-trip fees via `calculateNepseNetReturn`.
 */

import { calculateNepseNetReturn } from '../db/signalTrackerStore.js';

export const DEFAULT_SCORECARD_HORIZONS = [5, 7, 10, 15];

function round2(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : null;
}

function tableExists(db, name) {
  try {
    return Boolean(
      db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name = ? LIMIT 1`).get(name)
    );
  } catch {
    return false;
  }
}

/**
 * Pure aggregation over an array of fee-adjusted percentage returns.
 * Uses a 20% per-slot equity curve so overlapping signals do not produce
 * misleading 100%-sequential compounding drawdowns.
 */
export function summarizeHorizonReturns(returnsPct = [], slotWeight = 0.2) {
  const vals = returnsPct.filter((v) => Number.isFinite(v));
  const evaluated = vals.length;
  if (evaluated === 0) {
    return {
      evaluated: 0,
      wins: 0,
      losses: 0,
      winRatePct: null,
      avgNetRetPct: null,
      profitFactor: null,
      maxDrawdownPct: null,
      slotWeightPct: Math.round(slotWeight * 100),
    };
  }

  let wins = 0;
  let losses = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let sum = 0;
  let equity = 100;
  let peak = 100;
  let maxDd = 0;

  for (const r of vals) {
    sum += r;
    if (r > 0) {
      wins += 1;
      grossWin += r;
    } else if (r < 0) {
      losses += 1;
      grossLoss += Math.abs(r);
    }
    equity *= 1 + (r * slotWeight) / 100;
    if (equity > peak) peak = equity;
    const dd = ((peak - equity) / peak) * 100;
    if (dd > maxDd) maxDd = dd;
  }

  const pf = grossLoss > 0 ? round2(grossWin / grossLoss) : (grossWin > 0 ? 99.99 : 0);

  return {
    evaluated,
    wins,
    losses,
    winRatePct: round2((wins / evaluated) * 100),
    avgNetRetPct: round2(sum / evaluated),
    profitFactor: pf,
    maxDrawdownPct: round2(maxDd),
    slotWeightPct: Math.round(slotWeight * 100),
  };
}

/**
 * Pure zero-look-ahead evaluator given signals and a price-history map.
 * priceSeriesBySymbol: Map<symbol, Array<{ trade_date: string, close_price: number }>> (ASC)
 */
export function evaluateSignalsAgainstPrices(signals = [], priceSeriesBySymbol = new Map(), horizons = DEFAULT_SCORECARD_HORIZONS) {
  const buckets = new Map(horizons.map((h) => [h, []]));
  const gradedSignals = [];

  for (const sig of signals) {
    const symbol = String(sig?.symbol || '').toUpperCase().trim();
    const signalDate = String(sig?.signal_date || '').slice(0, 10);
    const entryPrice = Number(sig?.entry_price || 0);
    if (!symbol || !signalDate || !(entryPrice > 0)) continue;

    const series = priceSeriesBySymbol.get(symbol) || [];
    // Strictly subsequent settled sessions (zero look-ahead: trade_date > signalDate)
    const future = series.filter((bar) => bar.trade_date > signalDate && Number(bar.close_price) > 0);

    const outcomes = {};
    for (const h of horizons) {
      if (future.length >= h) {
        const exitBar = future[h - 1];
        const feeCalc = calculateNepseNetReturn(entryPrice, Number(exitBar.close_price), 100);
        const netRet = round2(feeCalc?.netReturnPct ?? (((Number(exitBar.close_price) - entryPrice) / entryPrice) * 100));
        outcomes[`T+${h}`] = {
          date: exitBar.trade_date,
          exitPrice: Number(exitBar.close_price),
          netRetPct: netRet,
        };
        buckets.get(h).push(netRet);
      } else {
        outcomes[`T+${h}`] = null; // Pending — fewer than h future settled sessions
      }
    }

    const latestBar = future.length > 0 ? future[future.length - 1] : null;
    const latestNet = latestBar
      ? round2(calculateNepseNetReturn(entryPrice, Number(latestBar.close_price), 100)?.netReturnPct)
      : null;

    gradedSignals.push({
      signalId: sig.signal_id || `${symbol}_${signalDate}`,
      symbol,
      strategy: sig.strategy || sig.signal_type || 'UNKNOWN',
      signalDate,
      entryPrice: round2(entryPrice),
      sessionsElapsed: future.length,
      latestDate: latestBar?.trade_date || null,
      latestClose: latestBar ? Number(latestBar.close_price) : null,
      latestNetRetPct: latestNet,
      outcomes,
    });
  }

  const byHorizon = {};
  for (const h of horizons) {
    byHorizon[`T+${h}`] = summarizeHorizonReturns(buckets.get(h));
  }

  const stratBuckets = new Map();
  for (const g of gradedSignals) {
    if (!stratBuckets.has(g.strategy)) stratBuckets.set(g.strategy, []);
    if (g.outcomes['T+10']?.netRetPct != null) {
      stratBuckets.get(g.strategy).push(g.outcomes['T+10'].netRetPct);
    }
  }
  const byStrategyT10 = {};
  for (const [k, arr] of stratBuckets.entries()) {
    byStrategyT10[k] = summarizeHorizonReturns(arr);
  }

  return {
    totalSignalsScanned: signals.length,
    horizons: byHorizon,
    byStrategyT10,
    recentSignals: gradedSignals.slice(0, 30),
  };
}

/**
 * Computes the live auto-graded signal scorecard directly from SQLite.
 */
export function computeLiveSignalScorecard(db, { horizons = DEFAULT_SCORECARD_HORIZONS, maxSignals = 250, strategy = null } = {}) {
  if (!db || !tableExists(db, 'algorithmic_signal_ledger') || !tableExists(db, 'daily_stock_summary')) {
    return {
      ok: false,
      asOfDate: null,
      totalSignalsScanned: 0,
      horizons: Object.fromEntries(horizons.map((h) => [`T+${h}`, summarizeHorizonReturns([])])),
      recentSignals: [],
    };
  }

  const limit = Math.max(10, Math.min(500, Number(maxSignals) || 250));
  const strat = strategy ? String(strategy).trim().toUpperCase() : null;

  const asOfRow = db
    .prepare(`SELECT MAX(trade_date) AS mx FROM daily_stock_summary WHERE COALESCE(is_quarantined, 0) = 0`)
    .get();
  const asOfDate = asOfRow?.mx || null;

  const signals = strat
    ? db
        .prepare(
          `SELECT signal_id, symbol, strategy, signal_type, signal_date, entry_price
           FROM algorithmic_signal_ledger
           WHERE UPPER(COALESCE(strategy, signal_type, '')) = ?
             AND entry_price > 0
           ORDER BY signal_date DESC
           LIMIT ?`
        )
        .all(strat, limit)
    : db
        .prepare(
          `SELECT signal_id, symbol, strategy, signal_type, signal_date, entry_price
           FROM algorithmic_signal_ledger
           WHERE entry_price > 0
           ORDER BY signal_date DESC
           LIMIT ?`
        )
        .all(limit);

  if (signals.length === 0) {
    return {
      ok: true,
      asOfDate,
      totalSignalsScanned: 0,
      horizons: Object.fromEntries(horizons.map((h) => [`T+${h}`, summarizeHorizonReturns([])])),
      recentSignals: [],
    };
  }

  const minDate = signals.reduce((m, s) => (s.signal_date < m ? s.signal_date : m), signals[0].signal_date);
  const symbols = [...new Set(signals.map((s) => String(s.symbol || '').toUpperCase().trim()).filter(Boolean))];
  const placeholders = symbols.map(() => '?').join(',');

  const barRows = db
    .prepare(
      `SELECT UPPER(symbol) AS symbol, trade_date, close_price
       FROM daily_stock_summary
       WHERE UPPER(symbol) IN (${placeholders})
         AND trade_date > ?
         AND close_price > 0
         AND COALESCE(is_quarantined, 0) = 0
       ORDER BY symbol ASC, trade_date ASC`
    )
    .all(...symbols, minDate);

  const priceMap = new Map();
  for (const row of barRows) {
    if (!priceMap.has(row.symbol)) priceMap.set(row.symbol, []);
    priceMap.get(row.symbol).push({ trade_date: row.trade_date, close_price: Number(row.close_price) });
  }

  const result = evaluateSignalsAgainstPrices(signals, priceMap, horizons);
  return {
    ok: true,
    asOfDate,
    strategyFilter: strat || 'ALL',
    feeAdjusted: true,
    ...result,
  };
}

/**
 * Formats a compact one-line summary suitable for Telegram EOD footer.
 */
export function formatLiveScorecardTelegramLine(scorecard) {
  if (!scorecard?.horizons) return '';
  const parts = [];
  for (const key of ['T+5', 'T+10', 'T+15']) {
    const h = scorecard.horizons[key];
    if (h && h.evaluated >= 3 && h.winRatePct != null) {
      parts.push(`${key}: ${h.winRatePct}% WR (${h.avgNetRetPct >= 0 ? '+' : ''}${h.avgNetRetPct}%, PF ${h.profitFactor}, n=${h.evaluated})`);
    }
  }
  return parts.length > 0 ? `📈 <b>Legacy Ledger Scorecard (Net of Fees+CGT):</b> ${parts.join(' | ')}` : '';
}
