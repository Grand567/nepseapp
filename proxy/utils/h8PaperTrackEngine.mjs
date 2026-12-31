// proxy/utils/h8PaperTrackEngine.mjs
/**
 * Drabyashree NEPSE — H8 Grand Hybrid "PAPER-TRADE ONLY" Forward Tracker
 * ───────────────────────────────────────────────────────────────────────────
 * Tracks the experimental H8 Grand Hybrid side-by-side against the proven
 * H3 (Dots #8 + Churn <35% + TP +6% / SL -10%) baseline in a zero-risk virtual
 * paper ledger before any real capital is risked (recommended: 2-3 months live).
 *
 * Rules:
 *   - H8 (Paper-Trade Only): FastGate active + (Dots #8 with Churn <35% OR
 *       Mom RS>=67 + 5D NB3>=15% + 5D Churn<30%), max 5 slots (20%/slot),
 *       TP +8%, SL -8%, 40-session max hold, CDSC T+2 lock, SEBON + DP + 7.5% CGT.
 *   - H3 (Reference Sleeve): FastGate active + Dots #8 with Churn <35%,
 *       max 5 slots (20%/slot), TP +6%, SL -10%, 40-session max hold, T+2 lock.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { isPureNepseEquity } from '../../src/utils/nepseEquityFilter.js';
import { getEmpiricalDotsSnapshotWithFallback } from './empiricalDotsService.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROXY_DIR = path.resolve(__dirname, '..');
const DEFAULT_STATE_PATH = path.join(PROXY_DIR, 'data', 'h8_paper_track_state.json');

const INITIAL_CAPITAL = 1_000_000; // Rs. 10 Lakhs virtual capital per sleeve
const SHORT_TERM_CGT = 0.075;
const MAX_SLOTS = 5;

function calcNepseLegFee(amountNpr, isSell) {
  if (!(amountNpr > 0)) return 0;
  let rate = 0.0024;
  if (amountNpr <= 50_000) rate = 0.0036;
  else if (amountNpr <= 500_000) rate = 0.0033;
  else if (amountNpr <= 2_000_000) rate = 0.0031;
  else if (amountNpr <= 10_000_000) rate = 0.0027;
  return Math.max(10, amountNpr * rate) + amountNpr * 0.00015 + (isSell ? 25 : 0);
}

function round(v, dp = 2) {
  const n = Number(v);
  return Number.isFinite(n) ? Number(n.toFixed(dp)) : null;
}

function createEmptySleeve(id, label, rules) {
  return {
    id,
    label,
    paperTradeOnly: true,
    rules,
    initialCapital: INITIAL_CAPITAL,
    cash: INITIAL_CAPITAL,
    openPositions: [],
    closedTrades: [],
    lastSteppedDate: null,
  };
}

export function loadH8PaperState(statePath = DEFAULT_STATE_PATH) {
  try {
    if (statePath && fs.existsSync(statePath)) {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (parsed?.h8 && parsed?.h3) return parsed;
    }
  } catch (_) {}
  return {
    version: 1,
    notice: 'PAPER-TRADE ONLY — H8 was designed after inspecting 2023-2026 data. Forward-test live for 2-3 months alongside H3 before using real money.',
    createdAt: new Date().toISOString(),
    h8: createEmptySleeve('H8_GRAND_HYBRID_PAPER', 'H8 Grand Hybrid (Paper-Trade Only)', {
      entry: 'FastGate active + (Dots #8 Churn <35% OR Mom RS>=67 + 5D NB3>=15% + Churn<30%)',
      exit: 'TP +8% / SL -8% / 40d max hold (T+2 lock)',
      tpPct: 8.0,
      slPct: 8.0,
      maxHoldSessions: 40,
      maxSlots: MAX_SLOTS,
    }),
    h3: createEmptySleeve('H3_DOTS8_CHURN35_REF', 'H3 Reference (Dots #8 + Churn <35%)', {
      entry: 'FastGate active + Dots #8 (STRONG_BUY & S_SD>=70 or BUY_SETUP & S_SD>=85) + Churn <35%',
      exit: 'TP +6% / SL -10% / 40d max hold (T+2 lock)',
      tpPct: 6.0,
      slPct: 10.0,
      maxHoldSessions: 40,
      maxSlots: MAX_SLOTS,
    }),
  };
}

function saveH8PaperState(state, statePath = DEFAULT_STATE_PATH) {
  if (!statePath) return;
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const tmpFile = `${statePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmpFile, statePath);
}

/**
 * Evaluates live H8 & H3 candidates on the latest settled SQLite session.
 */
export function evaluateH8PaperCandidates(db, { dotSnapshot = null } = {}) {
  if (!db) {
    return {
      asOfDate: null,
      fastGate: null,
      h8Candidates: [],
      h3Candidates: [],
      quotesBySym: {},
    };
  }

  const snap = dotSnapshot || getEmpiricalDotsSnapshotWithFallback({ db, forceRefresh: false });
  const fastGate = snap?.fastGate || { exposure: 0.5, regime: 'NEUTRAL' };

  const dateRows = db.prepare(`
    SELECT DISTINCT trade_date FROM daily_stock_summary
    WHERE COALESCE(is_quarantined, 0) = 0 AND close_price > 0
    ORDER BY trade_date DESC LIMIT 70
  `).all();
  const datesDesc = dateRows.map((r) => String(r.trade_date).slice(0, 10));
  const asOfDate = snap?.asOfDate || datesDesc[0] || null;
  if (!asOfDate || datesDesc.length < 5) {
    return { asOfDate, fastGate, h8Candidates: [], h3Candidates: [], quotesBySym: {} };
  }

  // Pull latest quotes + 63d returns + 20d avg turnover
  const dLatest = datesDesc[0];
  const d63 = datesDesc[Math.min(63, datesDesc.length - 1)];
  const d20List = datesDesc.slice(0, Math.min(20, datesDesc.length));
  const d5List = datesDesc.slice(0, Math.min(5, datesDesc.length));

  const latestRows = db.prepare(`
    SELECT UPPER(TRIM(symbol)) AS symbol, open_price, high_price, low_price, close_price, total_turnover
    FROM daily_stock_summary
    WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0 AND close_price > 0
  `).all(dLatest);
  const quotesBySym = {};
  for (const r of latestRows) {
    quotesBySym[r.symbol] = {
      open: Number(r.open_price || r.close_price),
      high: Number(r.high_price || r.close_price),
      low: Number(r.low_price || r.close_price),
      close: Number(r.close_price),
      turnover: Number(r.total_turnover || 0),
    };
  }

  const prev63Rows = db.prepare(`
    SELECT UPPER(TRIM(symbol)) AS symbol, close_price
    FROM daily_stock_summary
    WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0 AND close_price > 0
  `).all(d63);
  const close63 = new Map(prev63Rows.map((r) => [r.symbol, Number(r.close_price)]));

  const ph20 = d20List.map(() => '?').join(',');
  const turnRows = db.prepare(`
    SELECT UPPER(TRIM(symbol)) AS symbol, AVG(total_turnover) AS avg_turn
    FROM daily_stock_summary
    WHERE trade_date IN (${ph20}) AND COALESCE(is_quarantined, 0) = 0 AND close_price > 0
    GROUP BY UPPER(TRIM(symbol))
  `).all(...d20List);
  const avgTurn20 = new Map(turnRows.map((r) => [r.symbol, Number(r.avg_turn || 0)]));

  // 5D Broker NB3 & Churn from daily_broker_ledger
  const ph5 = d5List.map(() => '?').join(',');
  const brkRows = db.prepare(`
    SELECT UPPER(TRIM(symbol)) AS symbol, broker_id, SUM(buy_vol) AS buy_vol, SUM(sell_vol) AS sell_vol
    FROM daily_broker_ledger
    WHERE trade_date IN (${ph5}) AND COALESCE(is_quarantined, 0) = 0
    GROUP BY UPPER(TRIM(symbol)), broker_id
  `).all(...d5List);
  const brkBySym = new Map();
  for (const r of brkRows) {
    let arr = brkBySym.get(r.symbol);
    if (!arr) { arr = []; brkBySym.set(r.symbol, arr); }
    arr.push([Number(r.buy_vol || 0), Number(r.sell_vol || 0)]);
  }
  const broker5dMap = new Map();
  for (const [sym, list] of brkBySym.entries()) {
    let tb = 0, matched = 0;
    const nets = [];
    for (const [bq, sq] of list) {
      tb += bq;
      matched += bq < sq ? bq : sq;
      nets.push(bq - sq);
    }
    if (tb <= 0) continue;
    nets.sort((a, b) => b - a);
    const top3Pos = Math.max(0, nets[0] || 0) + Math.max(0, nets[1] || 0) + Math.max(0, nets[2] || 0);
    const nb3Pct = Math.min(100, (top3Pos / tb) * 100);
    const churnPct = Math.min(100, (matched / tb) * 100);
    broker5dMap.set(sym, { nb3Pct: round(nb3Pct, 1), churnPct: round(churnPct, 1) });
  }

  // Cross-sectional 63d RS percentile among liquid pure equities
  const retList = [];
  for (const [sym, q] of Object.entries(quotesBySym)) {
    if (!isPureNepseEquity(sym)) continue;
    const t20 = avgTurn20.get(sym) || 0;
    const c63 = close63.get(sym);
    if (t20 >= 1_500_000 && q.close >= 50 && c63 > 0) {
      retList.push([sym, q.close / c63 - 1]);
    }
  }
  retList.sort((a, b) => a[1] - b[1]);
  const rsMap = new Map();
  const denom = Math.max(1, retList.length - 1);
  retList.forEach(([sym], idx) => rsMap.set(sym, round((idx / denom) * 100, 1)));

  // Sleeve A: Dots #8 + Churn < 35% (STRONG_BUY & S_SD>=70 OR BUY_SETUP & S_SD>=85)
  const dotsPool = [
    ...(Array.isArray(snap?.topSignals) ? snap.topSignals : []),
    ...(Array.isArray(snap?.tierBSsd85) ? snap.tierBSsd85 : []),
  ];
  const seenDots = new Set();
  const h3Candidates = [];
  for (const s of dotsPool) {
    const sym = String(s?.symbol || '').toUpperCase().trim();
    if (!sym || seenDots.has(sym)) continue;
    const ssdPct = Number(s?.ssd?.ssdPct ?? 0);
    const qualifiesDots8 =
      (s.stance === 'STRONG_BUY' && ssdPct >= 70) ||
      (s.stance === 'BUY_SETUP' && ssdPct >= 85);
    if (!qualifiesDots8) continue;
    const b5 = broker5dMap.get(sym);
    const churnPct = s.brokerChurn5dPct ?? b5?.churnPct ?? null;
    if (churnPct != null && churnPct >= 35) continue;
    seenDots.add(sym);
    const ltp = Number(quotesBySym[sym]?.close || s.ltp || 0);
    if (!(ltp > 0)) continue;
    h3Candidates.push({
      symbol: sym,
      sector: s.sector || 'Equity',
      sleeve: 'DOTS8_CHURN35',
      ltp,
      ssdPct: round(ssdPct, 1),
      rs63: rsMap.get(sym) ?? null,
      churn5dPct: churnPct,
      nb3_5dPct: s.nb3_5dPct ?? b5?.nb3Pct ?? null,
      avgTurnover20: avgTurn20.get(sym) || 0,
      tpPriceH8: round(ltp * 1.08, 1),
      slPriceH8: round(ltp * 0.92, 1),
      tpPriceH3: round(ltp * 1.06, 1),
      slPriceH3: round(ltp * 0.90, 1),
      paperTradeOnly: true,
    });
  }
  h3Candidates.sort((a, b) => (b.ssdPct || 0) - (a.ssdPct || 0));

  // Sleeve B: Mom RS >= 67 + 5D NB3 >= 15% + 5D Churn < 30%
  const momCandidates = [];
  for (const [sym, rs] of rsMap.entries()) {
    if (seenDots.has(sym)) continue;
    if (rs < 67) continue;
    const b5 = broker5dMap.get(sym);
    if (!b5 || b5.nb3Pct < 15 || b5.churnPct >= 30) continue;
    const ltp = Number(quotesBySym[sym]?.close || 0);
    if (!(ltp > 0)) continue;
    momCandidates.push({
      symbol: sym,
      sector: snap?.stocksMap?.[sym]?.sector || 'Equity',
      sleeve: 'MOM_RS67_BROKER_E1',
      ltp,
      ssdPct: snap?.stocksMap?.[sym]?.ssd?.ssdPct ?? null,
      rs63: rs,
      churn5dPct: b5.churnPct,
      nb3_5dPct: b5.nb3Pct,
      avgTurnover20: avgTurn20.get(sym) || 0,
      tpPriceH8: round(ltp * 1.08, 1),
      slPriceH8: round(ltp * 0.92, 1),
      paperTradeOnly: true,
    });
  }
  momCandidates.sort((a, b) => b.avgTurnover20 - a.avgTurnover20);

  // H8 combines Sleeve A (prioritized) + Sleeve B, gated by FastGate
  const fastGateActive = Number(fastGate?.exposure ?? 0) > 0;
  const h8Candidates = fastGateActive ? [...h3Candidates, ...momCandidates].slice(0, 8) : [];
  const activeH3 = fastGateActive ? h3Candidates.slice(0, 5) : [];

  return {
    asOfDate,
    fastGate,
    fastGateActive,
    h8Candidates,
    h3Candidates: activeH3,
    standbyCandidates: fastGateActive ? [] : [...h3Candidates, ...momCandidates].slice(0, 5),
    quotesBySym,
  };
}

function summarizeSleeve(sleeve, quotesBySym = {}) {
  const closed = sleeve.closedTrades || [];
  const wins = closed.filter((t) => t.netPnlNpr > 0);
  const losses = closed.filter((t) => t.netPnlNpr <= 0);
  const realizedPnl = closed.reduce((s, t) => s + (t.netPnlNpr || 0), 0);
  const openMtm = (sleeve.openPositions || []).reduce((s, p) => {
    const px = Number(quotesBySym[p.symbol]?.close || p.lastClose || p.entryPrice);
    return s + p.shares * px;
  }, 0);
  const equity = sleeve.cash + openMtm;
  const gw = wins.reduce((s, t) => s + t.netPnlNpr, 0);
  const gl = Math.abs(losses.reduce((s, t) => s + t.netPnlNpr, 0));
  return {
    equity: round(equity, 0),
    cash: round(sleeve.cash, 0),
    totalReturnPct: round(((equity - sleeve.initialCapital) / sleeve.initialCapital) * 100, 2),
    realizedPnlNpr: round(realizedPnl, 0),
    openCount: (sleeve.openPositions || []).length,
    closedCount: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRatePct: closed.length > 0 ? round((wins.length / closed.length) * 100, 1) : null,
    profitFactor: gl > 0 ? round(gw / gl, 2) : (gw > 0 ? 99 : null),
  };
}

function stepSingleSleeve(sleeve, candidates, quotesBySym, asOfDate, fastGateExposure) {
  if (!asOfDate || sleeve.lastSteppedDate === asOfDate) return { stepped: false };
  const tpMult = 1 + sleeve.rules.tpPct / 100;
  const slMult = 1 - sleeve.rules.slPct / 100;
  const maxHold = sleeve.rules.maxHoldSessions || 40;

  // 1. Mark-to-market & exit open positions (CDSC T+2 lock: sessionsHeld >= 2)
  const stillOpen = [];
  for (const pos of sleeve.openPositions) {
    const q = quotesBySym[pos.symbol];
    if (!q) {
      pos.sessionsHeld += 1;
      stillOpen.push(pos);
      continue;
    }
    pos.lastClose = q.close;
    let exitPrice = null;
    let exitReason = null;
    if (pos.sessionsHeld >= 2) {
      if (q.low <= pos.stopPrice) {
        exitPrice = q.open <= pos.stopPrice ? q.open : pos.stopPrice;
        exitReason = 'STOP_LOSS';
      } else if (q.high >= pos.targetPrice) {
        exitPrice = q.open >= pos.targetPrice ? q.open : pos.targetPrice;
        exitReason = 'TARGET_PROFIT';
      } else if (pos.sessionsHeld >= maxHold - 1) {
        exitPrice = q.close;
        exitReason = 'MAX_HOLD_EXIT';
      }
    }
    if (exitPrice !== null) {
      const gross = pos.shares * exitPrice;
      const fee = calcNepseLegFee(gross, true);
      const preCgt = gross - fee - pos.costBasisNpr;
      const cgt = Math.max(0, preCgt) * SHORT_TERM_CGT;
      const netPnl = preCgt - cgt;
      sleeve.cash += gross - fee - cgt;
      sleeve.closedTrades.unshift({
        symbol: pos.symbol,
        sector: pos.sector,
        sleeve: pos.sleeve,
        entryDate: pos.entryDate,
        exitDate: asOfDate,
        shares: pos.shares,
        entryPrice: pos.entryPrice,
        exitPrice: round(exitPrice, 2),
        netPnlNpr: round(netPnl, 2),
        netReturnPct: round((netPnl / pos.costBasisNpr) * 100, 2),
        sessionsHeld: pos.sessionsHeld + 1,
        exitReason,
      });
    } else {
      pos.sessionsHeld += 1;
      stillOpen.push(pos);
    }
  }
  sleeve.openPositions = stillOpen;

  // 2. Open new paper positions up to slot cap when FastGate allows
  const gate = Math.max(0, Math.min(1, Number(fastGateExposure || 0)));
  const targetSlots = gate === 0 ? 0 : Math.max(1, Math.round(sleeve.rules.maxSlots * gate));
  let freeSlots = Math.max(0, targetSlots - sleeve.openPositions.length);
  if (freeSlots > 0 && candidates.length > 0) {
    const openMtm = sleeve.openPositions.reduce((s, p) => s + p.shares * (quotesBySym[p.symbol]?.close || p.entryPrice), 0);
    const eq = sleeve.cash + openMtm;
    const slotBudget = (eq * gate) / Math.max(1, targetSlots);

    for (const c of candidates) {
      if (freeSlots <= 0) break;
      if (sleeve.openPositions.some((p) => p.symbol === c.symbol)) continue;
      const entryPrice = Number(quotesBySym[c.symbol]?.close || c.ltp || 0);
      if (!(entryPrice > 0)) continue;
      const qty = Math.floor((Math.min(slotBudget, sleeve.cash) * 0.994) / entryPrice);
      if (qty < 10) continue;
      const gross = qty * entryPrice;
      const fee = calcNepseLegFee(gross, false);
      const totalCost = gross + fee;
      if (totalCost > sleeve.cash) continue;
      sleeve.cash -= totalCost;
      sleeve.openPositions.push({
        symbol: c.symbol,
        sector: c.sector,
        sleeve: c.sleeve,
        entryDate: asOfDate,
        shares: qty,
        entryPrice: round(entryPrice, 2),
        lastClose: round(entryPrice, 2),
        costBasisNpr: round(totalCost, 2),
        stopPrice: round(entryPrice * slMult, 1),
        targetPrice: round(entryPrice * tpMult, 1),
        sessionsHeld: 0,
      });
      freeSlots -= 1;
    }
  }

  sleeve.lastSteppedDate = asOfDate;
  return { stepped: true };
}

export function getH8PaperTrackSnapshot(db, { statePath = DEFAULT_STATE_PATH, dotSnapshot = null } = {}) {
  const state = loadH8PaperState(statePath);
  const evalRes = evaluateH8PaperCandidates(db, { dotSnapshot });
  return {
    paperTradeOnly: true,
    notice: state.notice,
    asOfDate: evalRes.asOfDate,
    fastGate: evalRes.fastGate,
    fastGateActive: evalRes.fastGateActive,
    h8Candidates: evalRes.h8Candidates,
    h3Candidates: evalRes.h3Candidates,
    standbyCandidates: evalRes.standbyCandidates,
    h8: { ...state.h8, summary: summarizeSleeve(state.h8, evalRes.quotesBySym) },
    h3: { ...state.h3, summary: summarizeSleeve(state.h3, evalRes.quotesBySym) },
    backtestReference: {
      h8: { winRate4Y: 69.8, net4Y: 132.35, oosWinRate: 63.2, oosNet: 33.54, oosMaxDd: -7.81, sharpe4Y: 1.78, caveat: 'Designed after viewing 2023-2026 results — unverified live' },
      h3: { winRate4Y: 78.0, net4Y: 67.14, oosWinRate: 70.0, oosNet: 13.38, oosMaxDd: -7.74, sharpe4Y: 1.55, caveat: 'Dots #8 + Churn <35% High-WR benchmark' },
    },
  };
}

export function stepH8PaperTrack(db, { statePath = DEFAULT_STATE_PATH, dotSnapshot = null, force = false } = {}) {
  const state = loadH8PaperState(statePath);
  const evalRes = evaluateH8PaperCandidates(db, { dotSnapshot });
  if (force) {
    state.h8.lastSteppedDate = null;
    state.h3.lastSteppedDate = null;
  }
  const exposure = evalRes.fastGate?.exposure ?? 0;
  const h8Step = stepSingleSleeve(state.h8, evalRes.h8Candidates, evalRes.quotesBySym, evalRes.asOfDate, exposure);
  const h3Step = stepSingleSleeve(state.h3, evalRes.h3Candidates, evalRes.quotesBySym, evalRes.asOfDate, exposure);
  saveH8PaperState(state, statePath);
  return {
    stepped: h8Step.stepped || h3Step.stepped,
    ...getH8PaperTrackSnapshot(db, { statePath, dotSnapshot }),
  };
}
