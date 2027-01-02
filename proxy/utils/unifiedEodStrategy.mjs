// proxy/utils/unifiedEodStrategy.mjs
/**
 * ═══════════════════════════════════════════════════════════════════════════
 * DRAVYASHREE UNIFIED 3-TIER EOD STOCK-SELECTION STRATEGY
 * ───────────────────────────────────────────────────────────────────────────
 * Replaces fragmented 3:15 PM+ EOD Telegram dispatches with ONE ranked,
 * deduplicated shortlist (Top 3 + optional 1 Hydro Rotation) in priority order:
 *
 *   Priority 1: Empirical Dot Predictor v3 — Tier A+ / A (75.0% OOS / 70.5–90.9% WR)
 *   Priority 2: Two-Pillar Quant v2.0 — Pillar 1 Panic (84.4% WR) & Pillar 2 RS (75.9% WR)
 *   Priority 3: 6-Stage Floorsheet Strategy — Tier 1 Only (69.6% WR; Tier 2 removed)
 * ═══════════════════════════════════════════════════════════════════════════
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { isPureNepseEquity } from '../../src/utils/nepseEquityFilter.js';
import { NEPSE_UNIVERSE } from '../../src/data/nepseUniverse.js';
import { latestTradingSession } from '../../src/utils/nepseCalendar.js';
import { getDistinctTradeDatesFast } from './sqliteFastQueries.mjs';
import { syncNepseIndexSeries } from './nepseIndexSync.mjs';
import { evaluateFundamentalFreshness, evaluateFundamentalHealthGate, fetchDeepCompanyQuarterlyReport, upsertQuarterlyHistoryRow } from './liveFundamentalsFetcher.mjs';
import { calculateNepseNetReturn } from '../db/signalTrackerStore.js';
import {
  selectAlphaSniperPicks,
  formatAlphaSniperTelegramHtml,
  recordAlphaSniperDispatch,
} from './alphaSniperEngine.mjs';
import { stepH8PaperTrack } from './h8PaperTrackEngine.mjs';
import { computeLiveSignalScorecard, formatLiveScorecardTelegramLine } from './liveSignalScorecard.mjs';
import { scanStrictFiveGateDesk, formatFiveGateDeskTelegramHtml } from './fiveGateDeskEngine.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROXY_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(PROXY_DIR, '..');
const DISPATCH_STATE_PATH = path.join(PROXY_DIR, 'data', 'unified_eod_dispatch_state.json');

function loadJsonSafe(filePath, fallback = null) {
  try {
    if (filePath && fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (_) {}
  return fallback;
}

function getDefaultStockMap() {
  return loadJsonSafe(path.join(PROXY_DIR, 'stockmap.json'), {});
}

function getDefaultFundamentalsMap() {
  const raw = loadJsonSafe(path.join(ROOT_DIR, 'src', 'data', 'nepse_fundamentals_latest.json'), {});
  const map = new Map();
  for (const [k, v] of Object.entries(raw || {})) {
    if (k && v) map.set(k.toUpperCase().trim(), v);
  }
  return map;
}

function getPromoterLockinMap() {
  const raw = loadJsonSafe(path.join(PROXY_DIR, 'data', 'promoter_lockin_registry.json'), []);
  const map = new Map();
  for (const item of Array.isArray(raw) ? raw : []) {
    const sym = String(item?.symbol || '').toUpperCase().trim();
    if (sym && item?.lockinExpiry) map.set(sym, String(item.lockinExpiry).slice(0, 10));
  }
  return map;
}

function isInLockinCliff(sym, refDate, lockinMap) {
  const expiry = lockinMap.get(sym);
  if (!expiry || !refDate) return false;
  const diffDays = Math.round((new Date(expiry) - new Date(refDate)) / 86400000);
  return diffDays >= -30 && diffDays <= 45;
}

const UNIVERSE_BY_SYM = new Map(
  (Array.isArray(NEPSE_UNIVERSE) ? NEPSE_UNIVERSE : []).map((u) => [
    String(u.symbol || '').toUpperCase().trim(),
    u,
  ])
);

const EXCLUDED_LOWCAP_SECTORS = new Set([
  'Commercial Banks',
  'Mutual Fund',
  'Mutual Funds',
  'Corporate Debenture',
  'Promoter Share',
  'Preferred Stock',
]);

function calcEmaSimple(vals = [], period = 20) {
  if (!Array.isArray(vals) || vals.length < period) return null;
  let ema = vals.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const k = 2 / (period + 1);
  for (let i = period; i < vals.length; i++) ema = vals[i] * k + ema * (1 - k);
  return ema;
}

/**
 * Canonical 1-Day NEPSE Pure-Equity Breadth (BUG-TG3 & BUG-TG13):
 * Single source of truth shared across /unified, /lowcap, /sniper, and /nepse.
 * Compares close vs previous settled close across pure equities (`adv / (adv + dec)`).
 */
export function computeCanonicalSessionBreadth(db, targetDate = null) {
  if (!db) return null;
  try {
    let summaryFilter = '';
    try {
      const sumCols = new Set(db.prepare(`PRAGMA table_info(daily_stock_summary)`).all().map((c) => c.name));
      if (sumCols.has('calendar_status')) summaryFilter += ` AND calendar_status != 'PARTIAL_SESSION'`;
      if (sumCols.has('is_quarantined')) summaryFilter += ` AND COALESCE(is_quarantined, 0) = 0`;
    } catch (_) {}

    const dates = getDistinctTradeDatesFast(db, 'daily_stock_summary', {
      limit: 3,
      maxDate: targetDate ? String(targetDate).slice(0, 10) : undefined,
      nonQuarantined: summaryFilter.includes('is_quarantined'),
      excludePartialSessions: summaryFilter.includes('PARTIAL_SESSION'),
    }).map((d) => String(d).slice(0, 10));
    if (dates.length < 2) return null;

    const dToday = dates[0];
    const dPrev1 = dates[1];
    const dPrev2 = dates[2] || null;
    const ph = dates.map(() => '?').join(',');
    const rows = db.prepare(`
      SELECT symbol, trade_date, close_price
      FROM daily_stock_summary
      WHERE trade_date IN (${ph}) ${summaryFilter}
    `).all(...dates);

    const bySym = new Map();
    for (const r of rows) {
      const sym = String(r.symbol || '').toUpperCase().trim();
      if (!sym || !isPureNepseEquity(sym)) continue;
      const c = Number(r.close_price || 0);
      if (c <= 0) continue;
      if (!bySym.has(sym)) bySym.set(sym, {});
      bySym.get(sym)[String(r.trade_date).slice(0, 10)] = c;
    }

    let advToday = 0;
    let decToday = 0;
    let unchToday = 0;
    let advPrev = 0;
    let decPrev = 0;
    for (const map of bySym.values()) {
      const cT = map[dToday];
      const c1 = map[dPrev1];
      const c2 = dPrev2 ? map[dPrev2] : null;
      if (cT > 0 && c1 > 0) {
        if (cT > c1) advToday++;
        else if (cT < c1) decToday++;
        else unchToday++;
      }
      if (c1 > 0 && c2 > 0) {
        if (c1 > c2) advPrev++;
        else if (c1 < c2) decPrev++;
      }
    }
    const advPctToday = (advToday + decToday) > 0 ? round((advToday / (advToday + decToday)) * 100, 1) : 50;
    const advPctPrev = (advPrev + decPrev) > 0 ? round((advPrev / (advPrev + decPrev)) * 100, 1) : 50;
    const isMarketPanic2D = advPctToday < 28 && advPctPrev < 28;
    const structuralRegime = isMarketPanic2D ? 'BEAR' : (advPctToday >= 55 ? 'BULL' : 'NEUTRAL');
    return {
      sessionDate: dToday,
      prevDate: dPrev1,
      advToday,
      decToday,
      unchToday,
      advPctToday,
      advPctPrev,
      isMarketPanic2D,
      structuralRegime,
    };
  } catch (_) {
    return null;
  }
}

function isSessionStale(sessionDate, expectedDate) {
  if (!sessionDate || !expectedDate) return false;
  const s = String(sessionDate).slice(0, 10);
  const e = String(expectedDate).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !/^\d{4}-\d{2}-\d{2}$/.test(e)) return false;
  const diffDays = Math.round((Date.parse(`${e}T00:00:00Z`) - Date.parse(`${s}T00:00:00Z`)) / 86400000);
  return diffDays >= 2;
}

/**
 * Upgraded Low-Cap / Low-Float Operator Coil Scanner (LTP <= Rs. 2,000)
 * Empirically verified on 48 NEPSE floorsheet sessions (66.7% WR, 1.51x PF deduplicated):
 *   - 15D Operator Footprint: Top-3 Buy >= 20%, Lead Retention >= 70%, Match < 15%, SCR3 < 55%
 *   - Add 1: Tight 10D Coil (<= 8.5%) + 3D Volume Dry-Up (VDU <= 0.85x)
 *   - Add 2: Uptrend Stack (Close > 20-EMA > 50-EMA) + 5D RS >= 0
 *   - Add 3: Seller Dispersion (Top3 Buy/Sell >= 1.25x) OR Repeat Top-1 Whale (>= 2 in 5D)
 *   - Add 4: Market Breadth >= 40% Gate + Scaled Exit (-7% SL, 50% @ +12% + 50% Trail -5.5%)
 */
export function scanLowCapUnder2000Candidates({
  db,
  targetDate = null,
  maxLtp = 2000,
  minTurnover = 2_500_000,
  limit = 5,
} = {}) {
  if (!db) return { success: false, candidates: [], error: 'db_unavailable' };
  const stockMap = getDefaultStockMap();
  const fundMap = getDefaultFundamentalsMap();
  const lockinMap = getPromoterLockinMap();

  let summaryFilter = '';
  let brokerFilter = '';
  try {
    const sumCols = new Set(db.prepare(`PRAGMA table_info(daily_stock_summary)`).all().map((c) => c.name));
    if (sumCols.has('calendar_status')) summaryFilter += ` AND calendar_status != 'PARTIAL_SESSION'`;
    if (sumCols.has('is_quarantined')) summaryFilter += ` AND COALESCE(is_quarantined, 0) = 0`;
    const brkCols = new Set(db.prepare(`PRAGMA table_info(daily_broker_ledger)`).all().map((c) => c.name));
    if (brkCols.has('calendar_status')) brokerFilter += ` AND calendar_status != 'PARTIAL_SESSION'`;
    if (brkCols.has('is_quarantined')) brokerFilter += ` AND COALESCE(is_quarantined, 0) = 0`;
  } catch (_) {}

  const datesDesc = getDistinctTradeDatesFast(db, 'daily_stock_summary', {
    limit: 65,
    nonQuarantined: summaryFilter.includes('is_quarantined'),
    excludePartialSessions: summaryFilter.includes('PARTIAL_SESSION'),
  }).map((d) => String(d).slice(0, 10));
  if (datesDesc.length < 52) return { success: false, candidates: [], error: 'insufficient_history' };

  const effectiveDate = targetDate && datesDesc.includes(targetDate) ? targetDate : datesDesc[0];
  const effIdx = datesDesc.indexOf(effectiveDate);
  const datesAsc = [...datesDesc.slice(effIdx, effIdx + 60)].reverse();
  if (datesAsc.length < 52) return { success: false, candidates: [], error: 'insufficient_window' };

  const dToday = datesAsc[datesAsc.length - 1];
  const dPrev1 = datesAsc[datesAsc.length - 2];
  const dPrev5 = datesAsc[datesAsc.length - 6];
  const d15List = datesAsc.slice(-15);
  const d5Set = new Set(datesAsc.slice(-5));

  const ph = datesAsc.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT symbol, trade_date, open_price, high_price, low_price, close_price, total_volume, total_turnover
    FROM daily_stock_summary
    WHERE trade_date IN (${ph}) ${summaryFilter}
    ORDER BY trade_date ASC
  `).all(...datesAsc);

  const candlesBySym = new Map();
  for (const r of rows) {
    const sym = String(r.symbol || '').toUpperCase().trim();
    if (!sym || !isPureNepseEquity(sym)) continue;
    const c = Number(r.close_price || 0);
    if (c <= 0) continue;
    if (!candlesBySym.has(sym)) candlesBySym.set(sym, new Map());
    candlesBySym.get(sym).set(String(r.trade_date).slice(0, 10), {
      o: Number(r.open_price || c),
      h: Number(r.high_price || c),
      l: Number(r.low_price || c),
      c,
      v: Number(r.total_volume || 0),
      a: Number(r.total_turnover || 0),
    });
  }

  // Market breadth & 5D liquid median return
  let adv = 0;
  let dec = 0;
  const rets5 = [];
  for (const [, cMap] of candlesBySym.entries()) {
    const cT = cMap.get(dToday);
    const c1 = cMap.get(dPrev1);
    const c5 = cMap.get(dPrev5);
    if (cT && c1) {
      if (cT.c > c1.c) adv++;
      else if (cT.c < c1.c) dec++;
    }
    if (cT && c5 && cT.a >= minTurnover && c5.c > 0) rets5.push((cT.c - c5.c) / c5.c);
  }
  const breadthPct = (adv + dec) > 0 ? round((adv / (adv + dec)) * 100, 1) : 50;
  rets5.sort((a, b) => a - b);
  const med5 = rets5.length > 0 ? rets5[Math.floor(rets5.length / 2)] : 0;

  // 15D Broker Ledger
  const ph15 = d15List.map(() => '?').join(',');
  const brkRows = db.prepare(`
    SELECT symbol, trade_date, broker_id, buy_vol, sell_vol
    FROM daily_broker_ledger
    WHERE trade_date IN (${ph15}) ${brokerFilter}
  `).all(...d15List);

  const brkBySymDate = new Map();
  for (const r of brkRows) {
    const sym = String(r.symbol || '').toUpperCase().trim();
    const dt = String(r.trade_date).slice(0, 10);
    if (!brkBySymDate.has(sym)) brkBySymDate.set(sym, new Map());
    const dm = brkBySymDate.get(sym);
    if (!dm.has(dt)) dm.set(dt, []);
    dm.get(dt).push({ br: String(r.broker_id), buy: Number(r.buy_vol || 0), sell: Number(r.sell_vol || 0) });
  }

  // Same-broker matching on dToday
  const matchVolBySym = new Map();
  const fsTotBySym = new Map();
  try {
    const fsRows = db.prepare(`
      SELECT UPPER(symbol) as sym, SUM(kitta) as tot,
             SUM(CASE WHEN buyer_broker = seller_broker THEN kitta ELSE 0 END) as mvol
      FROM floorsheet_contracts
      WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0 AND buyer_broker > 0 AND seller_broker > 0
      GROUP BY UPPER(symbol)
    `).all(dToday);
    for (const r of fsRows) {
      fsTotBySym.set(r.sym, Number(r.tot || 0));
      matchVolBySym.set(r.sym, Number(r.mvol || 0));
    }
  } catch (_) {}

  const candidates = [];
  for (const [sym, cMap] of candlesBySym.entries()) {
    const uni = UNIVERSE_BY_SYM.get(sym);
    const sector = stockMap[sym]?.sector || uni?.sector || 'Others';
    if (EXCLUDED_LOWCAP_SECTORS.has(sector)) continue;

    const oT = cMap.get(dToday);
    const o5 = cMap.get(dPrev5);
    if (!oT || !o5 || oT.c > maxLtp || oT.a < minTurnover) continue;
    if (isInLockinCliff(sym, dToday, lockinMap)) continue;

    const fund = fundMap.get(sym);
    const eps = fund && Number.isFinite(Number(fund.eps)) ? Number(fund.eps) : null;
    if (eps !== null && eps <= 0) continue;

    // Anti-trap: matching < 15% & 1D SCR3 < 55%
    const fsTot = fsTotBySym.get(sym) || 0;
    if (fsTot > 0 && (matchVolBySym.get(sym) || 0) / fsTot >= 0.15) continue;
    const dm = brkBySymDate.get(sym);
    if (!dm) continue;
    const todayBrks = dm.get(dToday) || [];
    const scr3Today = oT.v > 0
      ? todayBrks.map((x) => x.sell).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0) / oT.v
      : 1;
    if (scr3Today >= 0.55) continue;

    // 15D Operator Footprint + Repeat Top-1 Whale (5D)
    let tot15 = 0;
    const buy15 = new Map();
    const sell15 = new Map();
    const top1Counts5d = new Map();
    for (const dt of d15List) {
      const bar = cMap.get(dt);
      if (!bar || bar.v <= 0) continue;
      tot15 += bar.v;
      const dayNet = new Map();
      for (const { br, buy, sell } of dm.get(dt) || []) {
        buy15.set(br, (buy15.get(br) || 0) + buy);
        sell15.set(br, (sell15.get(br) || 0) + sell);
        dayNet.set(br, (dayNet.get(br) || 0) + (buy - sell));
      }
      if (d5Set.has(dt) && dayNet.size > 0) {
        let bestBr = null;
        let bestNet = -Infinity;
        for (const [br, v] of dayNet.entries()) {
          if (v > bestNet) { bestNet = v; bestBr = br; }
        }
        if (bestBr && bestNet / bar.v >= 0.12) {
          top1Counts5d.set(bestBr, (top1Counts5d.get(bestBr) || 0) + 1);
        }
      }
    }
    if (tot15 <= 0) continue;

    const allBrs = new Set([...buy15.keys(), ...sell15.keys()]);
    const posNets = [];
    const negNets = [];
    for (const br of allBrs) {
      const net = (buy15.get(br) || 0) - (sell15.get(br) || 0);
      if (net > 0) posNets.push([net, br]);
      else if (net < 0) negNets.push([Math.abs(net), br]);
    }
    posNets.sort((a, b) => b[0] - a[0]);
    negNets.sort((a, b) => b[0] - a[0]);
    const top3Buy15 = posNets.slice(0, 3).reduce((a, x) => a + x[0], 0);
    const top3Sell15 = negNets.slice(0, 3).reduce((a, x) => a + x[0], 0);
    const top3Share15 = top3Buy15 / tot15;
    const leadBr = posNets[0]?.[1] || null;
    const leadRet15 = leadBr && (buy15.get(leadBr) || 0) > 0 ? posNets[0][0] / buy15.get(leadBr) : 0;

    if (top3Share15 < 0.20 || leadRet15 < 0.70) continue;

    // Add 3: Seller Dispersion >= 1.25x OR Repeat Top-1 Whale >= 2 in 5D
    const sbRatio = top3Sell15 > 0 ? top3Buy15 / top3Sell15 : 2.0;
    const maxRepeatWhale = Math.max(0, ...top1Counts5d.values());
    if (sbRatio < 1.25 && maxRepeatWhale < 2) continue;

    // Add 1: Tight 10D Coil <= 8.5% + 3D VDU <= 0.85x
    const series = datesAsc.map((dt) => cMap.get(dt)).filter(Boolean);
    if (series.length < 52) continue;
    const h10 = series.slice(-10);
    const h15 = series.slice(-15);
    const lo10 = Math.min(...h10.map((x) => x.l));
    const hi10 = Math.max(...h10.map((x) => x.h));
    const range10 = lo10 > 0 ? (hi10 - lo10) / lo10 : 1;
    const avgV15 = h15.slice(0, -1).reduce((s, x) => s + x.v, 0) / Math.max(1, h15.length - 1);
    const vdu3d = avgV15 > 0 ? (h10.slice(-3).reduce((s, x) => s + x.v, 0) / 3) / avgV15 : 1;
    if (range10 > 0.085 || vdu3d > 0.85) continue;

    // Add 2: Uptrend Stack (Close > 20-EMA > 50-EMA) + 5D RS >= 0
    const closes = series.map((x) => x.c);
    const e20 = calcEmaSimple(closes, 20);
    const e50 = calcEmaSimple(closes, 50);
    const rs5 = o5.c > 0 ? (oT.c - o5.c) / o5.c - med5 : -1;
    if (!e20 || !e50 || !(oT.c > e20 && e20 > e50) || rs5 < 0) continue;

    const sharesOutM = Number(uni?.sharesOut || 0);
    const publicPct = Number(fund?.publicSharePct || 30);
    const floatM = sharesOutM > 0 ? round(sharesOutM * (publicPct / 100), 2) : null;
    const mcapArba = sharesOutM > 0 ? round((sharesOutM * oT.c) / 1000, 2) : null;
    const isMicroFloat = floatM !== null && floatM <= 1.0;

    const score = round(
      top3Share15 * 100 + rs5 * 100 + (sbRatio >= 1.5 ? 10 : 5) + (maxRepeatWhale >= 2 ? 8 : 0) + (isMicroFloat ? 6 : 0),
      1
    );

    candidates.push({
      symbol: sym,
      sector,
      ltp: oT.c,
      turnoverCr: round(oT.a / 1e7, 2),
      sharesOutM: sharesOutM > 0 ? round(sharesOutM, 2) : null,
      floatM,
      mcapArba,
      isMicroFloat,
      eps,
      imb15Pct: round(top3Share15 * 100, 1),
      leadRet15Pct: round(leadRet15 * 100, 0),
      sbRatio: round(sbRatio, 2),
      repeatWhale5d: maxRepeatWhale,
      range10Pct: round(range10 * 100, 1),
      vdu3d: round(vdu3d, 2),
      rs5dPct: round(rs5 * 100, 2),
      score,
      ticket: {
        slPrice: round(oT.c * 0.93, 1),
        tp1Price: round(oT.c * 1.12, 1),
        trailNote: 'Book 50% @ +12% | Trail 50% (-5.5%) | 20D Max',
      },
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  return {
    success: true,
    sessionDate: dToday,
    breadthPct,
    breadthGatePassed: breadthPct >= 40.0,
    candidates: candidates.slice(0, limit),
  };
}

export function formatLowCapUnder2000TelegramHtml(scan) {
  const dt = escapeHtml(scan?.sessionDate || 'Latest');
  const brPct = scan?.breadthPct !== undefined ? `${scan.breadthPct}%` : '—';
  const brPass = scan?.breadthGatePassed !== false;
  const fg = scan?.fastGate || null;
  const isCashGate = Boolean(fg && Number(fg.exposure) === 0);
  const isSelectiveGate = Boolean(fg && Number(fg.exposure) > 0 && Number(fg.exposure) < 1);
  const staleWarn = isSessionStale(scan?.sessionDate, scan?.expectedSessionDate)
    ? `⚠️ <b>STALE SESSION DATA:</b> Showing <code>${dt}</code> (latest settled: <code>${escapeHtml(scan.expectedSessionDate)}</code>)`
    : null;
  const lines = [
    ...(staleWarn ? [staleWarn] : []),
    `💎 <b>LOW-CAP OPERATOR COIL RADAR (LTP ≤ Rs. 2,000)</b>`,
    `📅 <b>Session:</b> <code>${dt}</code> | <b>Breadth:</b> ${brPct} ${brPass ? '✅ (≥ 40%)' : '⚠️ (&lt; 40% Conditional)'}`,
  ];
  if (fg) {
    const fgBadge = isCashGate
      ? `🛡️ <b>DEFENSIVE CASH (0%)</b> — Auto-entries paused`
      : isSelectiveGate
        ? `⚖️ <b>SELECTIVE (50%)</b> — Half-Risk Sizing`
        : `🟢 <b>RISK-ON (100%)</b>`;
    lines.push(`🚦 <b>FastGate_MA20:</b> ${fgBadge}${fg.breadthMa20Pct != null ? ` (MA20 Breadth ${round(fg.breadthMa20Pct, 1)}%, Turn ${round(fg.turnoverRatio10v60, 2)}x)` : ''}`);
  }
  lines.push(
    `<i>66.7% WR • 1.51x PF (Deduplicated) • 15D Operator + 10D Coil ≤ 8.5% + VDU + EMA Stack + Dispersion</i>`,
    `──────────────────────────`,
  );
  if (!scan?.candidates || scan.candidates.length === 0) {
    lines.push(
      `🛡️ <b>No Qualified Operator Coil Setups Today</b>`,
      `<i>Zero non-bank stocks under Rs. 2,000 cleared all Operator Coil gates (TO ≥ 25L, 15D Top3 ≥ 20%, Coil ≤ 8.5%, VDU ≤ 0.85x, EMA20 &gt; EMA50, Dispersion ≥ 1.25x, Match &lt; 15%, SCR3 &lt; 55%, 5D RS ≥ 0, EPS &gt; 0).</i>`
    );
  } else {
    if (isCashGate) {
      lines.push(`🟡 <b>STANDBY ONLY (Cash Gate 0% — Do Not Enter Until FastGate ≥ 50%)</b>`);
    }
    const planLabel = isCashGate ? 'Standby Ref' : 'Plan';
    scan.candidates.forEach((c, i) => {
      const microTag = c.isMicroFloat ? ' ⚡ <b>[MICRO-FLOAT ≤ 10L]</b>' : '';
      const epsTag = c.eps !== null ? ` | EPS ${c.eps}` : '';
      const floatInfo = c.floatM !== null ? `Float ${c.floatM}M | ` : '';
      lines.push(
        `<b>#${i + 1} <code>$${escapeHtml(c.symbol)}</code></b> (${escapeHtml(c.sector)}) — <b>Rs. ${c.ltp}</b>${microTag}`,
        `• ${floatInfo}TO Rs. ${c.turnoverCr} Cr | Coil ${c.range10Pct}% | VDU ${c.vdu3d}x | 5D RS +${c.rs5dPct}%${epsTag}`,
        `• Operator: 15D Top3 <b>+${c.imb15Pct}%</b> (${c.leadRet15Pct}% Ret) | Disp <b>${c.sbRatio}x</b>${c.repeatWhale5d >= 2 ? ` | Repeat Whale ${c.repeatWhale5d}x` : ''}`,
        `• ${planLabel}: SL <b>Rs. ${c.ticket.slPrice}</b> (-7%) | Book 50% @ <b>Rs. ${c.ticket.tp1Price}</b> (+12%) | Trail 50% (-5.5%)`,
        ``
      );
    });
    if (!brPass && !isCashGate) {
      lines.push(`⚠️ <b>Breadth Gate (&lt; 40%):</b> <i>Wait until 11:45 AM for NEPSE breadth ≥ 40% before entering.</i>`);
    }
  }
  lines.push(
    `──────────────────────────`,
    `<i>⚠️ Excludes Commercial Banks • Respect CDSC T+2 Lockup &amp; Hard -7% SL.</i>`
  );
  return lines.join('\n');
}

export async function dispatchLowCapUnder2000({
  db = null,
  targetDate = null,
  chatId = null,
  dryRun = false,
  sendMessage = null,
} = {}) {
  let activeDb = db;
  if (!activeDb) {
    try {
      const mod = await import('../db/ledgerStore.js');
      activeDb = mod.db;
    } catch (_) {}
  }
  if (!activeDb) return { dispatched: false, reason: 'db_unavailable' };
  const scan = scanLowCapUnder2000Candidates({ db: activeDb, targetDate });
  // Attach canonical FastGate_MA20 + session freshness metadata (BUG-TG7 & BUG-TG15)
  try {
    const { getEmpiricalDotsSnapshotWithFallback } = await import('./empiricalDotsService.mjs');
    const snap = getEmpiricalDotsSnapshotWithFallback({ db: activeDb, forceRefresh: false });
    if (snap?.fastGate) scan.fastGate = snap.fastGate;
  } catch (_) {}
  scan.expectedSessionDate = targetDate || latestTradingSession(new Date(), true);
  const html = formatLowCapUnder2000TelegramHtml(scan);
  if (dryRun) return { dispatched: false, dryRun: true, scan, html };
  let sendFn = sendMessage;
  if (!sendFn) {
    const { sendTelegramMessage } = await import('../telegramNotifier.mjs');
    sendFn = sendTelegramMessage;
  }
  const res = await sendFn(html, chatId ? { chatId } : {});
  return { dispatched: Boolean(res?.success), scan, telegramResult: res };
}

function calcRsi14Simple(closes = []) {
  if (!Array.isArray(closes) || closes.length <= 14) return null;
  let g = 0;
  let l = 0;
  for (let i = 1; i <= 14; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) g += d;
    else l -= d;
  }
  let ag = g / 14;
  let al = l / 14;
  for (let i = 15; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * 13 + (d > 0 ? d : 0)) / 14;
    al = (al * 13 + (d < 0 ? -d : 0)) / 14;
  }
  return al === 0 ? 100 : round(100 - 100 / (1 + ag / al), 2);
}

/**
 * Computes the dynamic 3-Line Market Regime & Next-Session Outlook:
 *   Line 1: Regime, Breadth, Turnover & Bulk Buy/Sell Ratio (trades >= Rs. 5L)
 *   Line 2: 5D & 1M Slope, 14D RSI, and 20D Support Floor
 *   Line 3: Next-Session Stance & Time-Scaled Entry Gate (11:45 AM, >=40% breadth, 1.25x 20D turnover)
 */
/**
 * Queries open positions in `empirical_dot_signals` against FastGate's max Dots slot cap.
 */
export function computeOpenSlotSummary(db, fastGate = null) {
  const maxDotsSlots = fastGate?.maxDotsSlots ?? (fastGate?.exposure === 0 ? 0 : (fastGate?.exposure >= 1 ? 5 : 3));
  if (!db) return null;
  try {
    const row = db.prepare(`SELECT COUNT(*) AS c FROM empirical_dot_signals WHERE status = 'OPEN'`).get();
    const openCount = Number(row?.c || 0);
    return {
      openCount,
      maxDotsSlots,
      freeDotsSlots: Math.max(0, maxDotsSlots - openCount),
    };
  } catch (_) {
    return null;
  }
}

/**
 * Computes NEPSE 10-share-lot position sizing for 1% account risk, scaled by FastGate exposure.
 * Handles high-priced stocks gracefully when calculated kitta < 10.
 */
export function computeRiskKittaDisplay(ltp, slPrice, capital, exposure = 1.0) {
  const entry = Number(ltp);
  const sl = Number(slPrice);
  const riskPerShare = entry - sl;
  const effExp = Number.isFinite(Number(exposure)) ? Math.max(0, Number(exposure)) : 1.0;
  if (!(entry > 0 && sl > 0 && riskPerShare > 0 && effExp > 0)) return '—';
  const riskBudget = capital * 0.01 * effExp;
  const rawShares = riskBudget / riskPerShare;
  const lotShares = Math.floor(rawShares / 10) * 10;
  if (lotShares < 10) {
    const minCostK = round((10 * entry) / 1000, 1);
    return `Min 10 (~Rs. ${minCostK}k)`;
  }
  const cappedShares = Math.min(lotShares, Math.floor((capital * 0.35) / entry / 10) * 10);
  const finalShares = Math.max(10, cappedShares);
  return `${finalShares} kitta`;
}

/**
 * Empirically Validated NEPSE Index Bounce-Back Radar (2017–2026 & 2022–2026 Backtested):
 *   1. O'Neil Follow-Through Day (FTD): Day 4–10 after 20d low, +1.2%, Vol↑, Adv≥60% (+5.6% 20d, 75% WR, 8.3% false bottom)
 *   2. 10D Breadth Thrust (B1): adv% EMA10 surging <40% -> >60% within 10 sessions (+3.1% 20d, 8.3% false bottom)
 *   3. 2-Day NEPSE MA20 Reclaim (N1): 2 consecutive closes > MA20 (+1.5% 20d, 5.6% OOS false bottom vs 76.1% below MA20)
 */
export function computeNepseBounceRadar({
  db = null,
  targetDate = null,
  indexSeries = null,
  breadth = null,
} = {}) {
  let series = Array.isArray(indexSeries) ? [...indexSeries] : [];
  if (series.length === 0) {
    const baseline = loadJsonSafe(path.join(ROOT_DIR, 'src', 'data', 'nepse_index_baseline.json'), []);
    if (Array.isArray(baseline)) {
      series = baseline
        .map((r) => ({
          date: String(r.date || r.trade_date || '').slice(0, 10),
          close: Number(r.close ?? r.value ?? r.currentValue ?? 0),
          low: Number(r.low ?? r.close ?? r.value ?? 0),
          turnover: Number(r.turnover ?? r.totalTurnover ?? 0),
        }))
        .filter((r) => r.date && r.close > 0)
        .sort((a, b) => a.date.localeCompare(b.date));
    }
  }
  if (targetDate && series.length > 0) {
    const cleanTarget = String(targetDate).slice(0, 10);
    const filtered = series.filter((r) => r.date <= cleanTarget);
    if (filtered.length > 0) series = filtered;
  }
  if (series.length < 20) return null;

  const n = series.length;
  const last = series[n - 1];
  const ma20Arr = new Array(n).fill(null);
  let sum20 = 0;
  for (let i = 0; i < n; i++) {
    sum20 += series[i].close;
    if (i >= 20) sum20 -= series[i - 20].close;
    if (i >= 19) ma20Arr[i] = sum20 / 20;
  }
  const ma20 = ma20Arr[n - 1] !== null ? round(ma20Arr[n - 1], 1) : null;
  const distMa20Pct = ma20 && ma20 > 0 ? round(((last.close - ma20) / ma20) * 100, 2) : null;
  const ptsToMa20 = ma20 !== null ? round(ma20 - last.close, 1) : null;

  let consecAboveMa20 = 0;
  for (let i = n - 1; i >= 19; i--) {
    if (ma20Arr[i] !== null && series[i].close > ma20Arr[i]) consecAboveMa20++;
    else break;
  }
  const ma20Reclaimed2d = consecAboveMa20 >= 2;

  // 20D Support Low & days since 20D low (for O'Neil FTD rally attempt tracking)
  const winStart = Math.max(0, n - 20);
  let low20Idx = winStart;
  let low20Val = Infinity;
  for (let i = winStart; i < n; i++) {
    const lo = series[i].low > 0 ? series[i].low : series[i].close;
    if (lo <= low20Val) {
      low20Val = lo;
      low20Idx = i;
    }
  }
  const supportFloor = Number.isFinite(low20Val) ? round(low20Val, 0) : null;
  const distSupportPct = supportFloor && supportFloor > 0 ? round(((last.close - supportFloor) / supportFloor) * 100, 2) : null;
  const low20Date = series[low20Idx]?.date || null;
  const daysSinceLow20 = (n - 1) - low20Idx;

  // Pure-equity daily advance% series (last 35 sessions) for 10D Breadth Thrust & FTD
  const advPctByDate = new Map();
  const advSeries = [];
  if (db) {
    try {
      let summaryFilter = '';
      const sumCols = new Set(db.prepare(`PRAGMA table_info(daily_stock_summary)`).all().map((c) => c.name));
      if (sumCols.has('calendar_status')) summaryFilter += ` AND calendar_status != 'PARTIAL_SESSION'`;
      if (sumCols.has('is_quarantined')) summaryFilter += ` AND COALESCE(is_quarantined, 0) = 0`;

      const cleanTarget = targetDate ? String(targetDate).slice(0, 10) : last.date;
      const dates = getDistinctTradeDatesFast(db, 'daily_stock_summary', {
        limit: 36,
        maxDate: cleanTarget,
        nonQuarantined: summaryFilter.includes('is_quarantined'),
        excludePartialSessions: summaryFilter.includes('PARTIAL_SESSION'),
      }).map((d) => String(d).slice(0, 10)).reverse();
      if (dates.length >= 2) {
        const ph = dates.map(() => '?').join(',');
        const rows = db.prepare(`
          SELECT symbol, trade_date, close_price
          FROM daily_stock_summary
          WHERE trade_date IN (${ph}) AND close_price > 0 ${summaryFilter}
        `).all(...dates);
        const bySym = new Map();
        for (const r of rows) {
          const sym = String(r.symbol || '').toUpperCase().trim();
          if (!sym || !isPureNepseEquity(sym)) continue;
          if (!bySym.has(sym)) bySym.set(sym, new Map());
          bySym.get(sym).set(String(r.trade_date).slice(0, 10), Number(r.close_price));
        }
        let ema10 = null;
        for (let i = 1; i < dates.length; i++) {
          let adv = 0;
          let dec = 0;
          for (const m of bySym.values()) {
            const c0 = m.get(dates[i]);
            const c1 = m.get(dates[i - 1]);
            if (c0 > 0 && c1 > 0 && Math.abs(c0 / c1 - 1) <= 0.165) {
              if (c0 > c1) adv++;
              else if (c0 < c1) dec++;
            }
          }
          if (adv + dec >= 30) {
            const pct = (adv / (adv + dec)) * 100;
            ema10 = ema10 === null ? pct : pct * (2 / 11) + ema10 * (9 / 11);
            advPctByDate.set(dates[i], pct);
            advSeries.push({ date: dates[i], advPct: pct, ema10 });
          }
        }
      }
    } catch (_) {}
  }

  // Breadth Thrust B1: adv% EMA10 dipped <40% within last 10 sessions, then crossed >60%
  const latestAdvEma10 = advSeries.length > 0 ? round(advSeries[advSeries.length - 1].ema10, 1) : null;
  let btArmed = false;
  let btConfirmed = false;
  let btConfirmedDate = null;
  if (advSeries.length >= 2) {
    const recent10 = advSeries.slice(-10);
    btArmed = recent10.some((pt) => pt.ema10 < 40);
    for (let i = Math.max(1, advSeries.length - 10); i < advSeries.length; i++) {
      if (advSeries[i].ema10 > 60 && advSeries[i - 1].ema10 <= 60) {
        const hadDip = advSeries.slice(Math.max(0, i - 10), i).some((pt) => pt.ema10 < 40);
        if (hadDip) {
          btConfirmed = true;
          btConfirmedDate = advSeries[i].date;
        }
      }
    }
  }

  // O'Neil Follow-Through Day (FTD) check over last 10 sessions (Day 4-10 after 20d low, +1.2%, Vol↑, Adv≥60%)
  let ftdConfirmed = false;
  let ftdConfirmedDate = null;
  for (let i = Math.max(25, n - 10); i < n; i++) {
    const ret = series[i - 1].close > 0 ? series[i].close / series[i - 1].close - 1 : 0;
    const volUp = series[i].turnover > 0 && series[i - 1].turnover > 0
      ? series[i].turnover > series[i - 1].turnover
      : true;
    const advToday = advPctByDate.get(series[i].date);
    const advOk = advToday !== undefined ? advToday >= 60 : true;
    if (ret < 0.012 || !volUp || !advOk) continue;
    for (let p = Math.max(19, i - 10); p <= i - 4; p++) {
      const pLow = series[p].low > 0 ? series[p].low : series[p].close;
      let is20Low = true;
      for (let k = p - 19; k <= p; k++) {
        const kLow = series[k].low > 0 ? series[k].low : series[k].close;
        if (kLow < pLow) { is20Low = false; break; }
      }
      if (!is20Low) continue;
      let held = true;
      for (let k = p + 1; k <= i; k++) {
        const kLow = series[k].low > 0 ? series[k].low : series[k].close;
        if (kLow < pLow) { held = false; break; }
      }
      if (held) {
        ftdConfirmed = true;
        ftdConfirmedDate = series[i].date;
        break;
      }
    }
  }

  const ftdArmed = !ftdConfirmed && daysSinceLow20 >= 1 && daysSinceLow20 <= 10;
  const isSupportBreach = Boolean(breadth?.isMarketPanic2D) || (supportFloor !== null && last.close < supportFloor);

  let status = 'WATCHING';
  let statusBadge = '⏳ No Bounce Confirmed Yet';
  if (ftdConfirmed || btConfirmed) {
    status = 'BOUNCE_CONFIRMED';
    const tags = [
      ftdConfirmed ? `FTD ${ftdConfirmedDate}` : null,
      btConfirmed ? `Breadth Thrust ${btConfirmedDate}` : null,
    ].filter(Boolean).join(' + ');
    statusBadge = `🟢 BOUNCE CONFIRMED (${tags} • 8% false-bottom rate)`;
  } else if (ma20Reclaimed2d) {
    status = 'EARLY_RECLAIM';
    statusBadge = `🟢 2D > MA20 Reclaimed (${ma20} • 6%–16% false-bottom rate)`;
  } else if (consecAboveMa20 === 1) {
    status = 'EARLY_RECLAIM';
    statusBadge = `🟡 Day 1 > MA20 (${ma20}) — needs 1 more close > ${ma20} to confirm`;
  } else if (isSupportBreach) {
    status = 'SUPPORT_BREACH';
    statusBadge = `🔴 Support Breach (&lt; ${supportFloor})`;
  }

  const detailBits = [];
  if (ftdConfirmed) {
    detailBits.push(`FTD ✅`);
  } else if (ftdArmed) {
    detailBits.push(`FTD Armed (Day ${daysSinceLow20}/10 off ${supportFloor} low: need +1.2%, Vol↑, Adv≥60%)`);
  } else {
    detailBits.push(`FTD Watching`);
  }
  if (latestAdvEma10 !== null) {
    detailBits.push(
      btConfirmed
        ? `10D Breadth EMA ${latestAdvEma10}% (Thrust ✅)`
        : `10D Breadth EMA ${latestAdvEma10}%${btArmed ? ' (Armed <40% → Thrust >60%)' : ' (Thrust >60%)'}`
    );
  }

  return {
    asOfDate: last.date,
    close: round(last.close, 2),
    ma20,
    distMa20Pct,
    ptsToMa20,
    consecAboveMa20,
    ma20Reclaimed2d,
    supportFloor,
    distSupportPct,
    low20Date,
    daysSinceLow20,
    advEma10: latestAdvEma10,
    btArmed,
    btConfirmed,
    btConfirmedDate,
    ftdConfirmed,
    ftdConfirmedDate,
    ftdArmed,
    status,
    statusBadge,
    detailLine: detailBits.join(' | '),
  };
}

export function computeDynamicNepseOutlook({
  db = null,
  targetDate = null,
  breadth = null,
  indexSeries = null,
} = {}) {
  let series = Array.isArray(indexSeries) ? [...indexSeries] : [];
  if (series.length === 0) {
    const baseline = loadJsonSafe(path.join(ROOT_DIR, 'src', 'data', 'nepse_index_baseline.json'), []);
    if (Array.isArray(baseline)) {
      series = baseline
        .map((r) => ({
          date: String(r.date || r.trade_date || '').slice(0, 10),
          close: Number(r.close ?? r.value ?? r.currentValue ?? 0),
          low: Number(r.low ?? r.close ?? r.value ?? 0),
          turnover: Number(r.turnover ?? r.totalTurnover ?? 0),
        }))
        .filter((r) => r.date && r.close > 0)
        .sort((a, b) => a.date.localeCompare(b.date));
    }
  }
  if (targetDate && series.length > 0) {
    const filtered = series.filter((r) => r.date <= targetDate);
    if (filtered.length > 0) series = filtered;
  }

  // Fallback daily market turnover from SQLite if index series lacks turnover
  let todayTurnover = 0;
  let avg20Turnover = 0;
  let bulkBuyAmt = 0;
  let bulkSellAmt = 0;

  if (db && targetDate) {
    let summaryFilter = '';
    try {
      const sumCols = new Set(db.prepare(`PRAGMA table_info(daily_stock_summary)`).all().map((c) => c.name));
      if (sumCols.has('calendar_status')) summaryFilter += ` AND calendar_status != 'PARTIAL_SESSION'`;
      if (sumCols.has('is_quarantined')) summaryFilter += ` AND COALESCE(is_quarantined, 0) = 0`;
    } catch (_) {}

    try {
      const mktRows = db.prepare(`
        SELECT trade_date, SUM(total_turnover) as mkt_to
        FROM daily_stock_summary
        WHERE trade_date <= ? ${summaryFilter}
        GROUP BY trade_date
        ORDER BY trade_date DESC
        LIMIT 20
      `).all(targetDate);
      if (mktRows.length > 0) {
        todayTurnover = Number(mktRows[0].mkt_to || 0);
        avg20Turnover = mktRows.reduce((s, r) => s + Number(r.mkt_to || 0), 0) / mktRows.length;
      }
    } catch (_) {}

    try {
      // Use floorsheet aggressor_side (excluding internal crosses & neutral prints) instead of daily close>=open proxy
      const fsCols = new Set(db.prepare(`PRAGMA table_info(floorsheet_contracts)`).all().map((c) => c.name));
      if (fsCols.has('aggressor_side')) {
        const crossClause = fsCols.has('is_internal_cross') ? ` AND COALESCE(is_internal_cross, 0) = 0` : '';
        const bulkRow = db.prepare(`
          SELECT
            SUM(CASE WHEN UPPER(aggressor_side) = 'BUY' THEN amount ELSE 0 END) as buy_amt,
            SUM(CASE WHEN UPPER(aggressor_side) = 'SELL' THEN amount ELSE 0 END) as sell_amt
          FROM floorsheet_contracts
          WHERE trade_date = ? AND amount >= 500000 AND COALESCE(is_quarantined, 0) = 0${crossClause}
        `).get(targetDate);
        if (bulkRow) {
          bulkBuyAmt = Number(bulkRow.buy_amt || 0);
          bulkSellAmt = Number(bulkRow.sell_amt || 0);
        }
      } else {
        const bulkRow = db.prepare(`
          SELECT
            SUM(CASE WHEN close_price > open_price THEN amount ELSE 0 END) as buy_amt,
            SUM(CASE WHEN close_price < open_price THEN amount ELSE 0 END) as sell_amt
          FROM (
            SELECT fc.amount, ds.open_price, ds.close_price
            FROM floorsheet_contracts fc
            JOIN daily_stock_summary ds
              ON UPPER(fc.symbol) = UPPER(ds.symbol) AND fc.trade_date = ds.trade_date
            WHERE fc.trade_date = ? AND fc.amount >= 500000 AND COALESCE(fc.is_quarantined, 0) = 0
              AND ds.close_price != ds.open_price
          )
        `).get(targetDate);
        if (bulkRow) {
          bulkBuyAmt = Number(bulkRow.buy_amt || 0);
          bulkSellAmt = Number(bulkRow.sell_amt || 0);
        }
      }
    } catch (_) {}
  }

  const last = series[series.length - 1] || null;
  const prev1 = series[series.length - 2] || null;
  const prev5 = series[Math.max(0, series.length - 6)] || null;
  const prev20 = series[Math.max(0, series.length - 21)] || null;

  const nepseClose = last ? round(last.close, 2) : null;
  const indexAsOfDate = last ? last.date : null;
  const isIndexFresh = !targetDate || (Boolean(indexAsOfDate) && indexAsOfDate >= String(targetDate).slice(0, 10));
  const chgPts = last && prev1 ? round(last.close - prev1.close, 2) : null;
  const chgPct = last && prev1 && prev1.close > 0 ? round(((last.close - prev1.close) / prev1.close) * 100, 2) : null;
  const slope5d = last && prev5 && series.length >= 6 ? round((last.close - prev5.close) / 5, 2) : null;
  const slope1m = last && prev20 && series.length >= 21 ? round((last.close - prev20.close) / 20, 2) : null;
  const rsi14 = calcRsi14Simple(series.map((r) => r.close));

  const recent20 = series.slice(-20);
  const supportFloor = recent20.length > 0
    ? round(Math.min(...recent20.map((r) => (r.low > 0 ? r.low : r.close))), 0)
    : null;

  if (todayTurnover <= 0 && last?.turnover > 0) todayTurnover = last.turnover;
  if (avg20Turnover <= 0 && recent20.length > 0) {
    const validTo = recent20.map((r) => r.turnover).filter((v) => v > 0);
    if (validTo.length > 0) avg20Turnover = validTo.reduce((a, b) => a + b, 0) / validTo.length;
  }

  const turnoverArba = todayTurnover > 0 ? round(todayTurnover / 1e9, 2) : null;
  const breakdownTriggerArba = avg20Turnover > 0
    ? round((avg20Turnover * 1.25) / 1e9, 2)
    : (turnoverArba ? round(turnoverArba * 1.25, 2) : null);

  let bulkRatioText = null;
  if (bulkBuyAmt > 0 && bulkSellAmt > 0) {
    if (bulkSellAmt >= bulkBuyAmt) {
      bulkRatioText = `Bulk Sell ${round(bulkSellAmt / bulkBuyAmt, 1)}x > Buy`;
    } else {
      bulkRatioText = `Bulk Buy ${round(bulkBuyAmt / bulkSellAmt, 1)}x > Sell`;
    }
  }

  const advPct = Number(breadth?.advPctToday ?? 50);
  const isBearishPressure = (slope5d !== null && slope5d < 0) || advPct < 45;
  const isBreakdown = Boolean(breadth?.isMarketPanic2D) || (nepseClose && supportFloor && nepseClose < supportFloor);

  let stanceLabel = 'Normal Entry';
  if (isBreakdown) stanceLabel = 'Hold Cash';
  else if (isBearishPressure) stanceLabel = 'Conditional Entry';

  const regimeLabel = isBreakdown
    ? 'Bearish Breakdown'
    : isBearishPressure
      ? 'Sideways-to-Bearish'
      : 'Bullish / Constructive';

  const gateText = isBreakdown
    ? `Hold Cash — wait for breadth ≥ 40% & reclaim above ${supportFloor ?? '20D support'} after 11:45 AM.`
    : isBearishPressure
      ? `Confirm ${supportFloor ?? '20D support'} holds & breadth ≥ 40% after 11:45 AM; if ${supportFloor ?? 'support'} breaks on time-scaled turnover > Rs. ${breakdownTriggerArba ?? '1.25x'} Arba, stay in cash.`
      : `Enter after 11:45 AM if breadth stays ≥ 40% & ${supportFloor ?? '20D support'} holds.`;

  const bounceRadar = computeNepseBounceRadar({ db, targetDate, indexSeries: series, breadth });

  return {
    regimeLabel,
    nepseClose,
    indexAsOfDate,
    isIndexFresh,
    chgPts,
    chgPct,
    turnoverArba,
    bulkRatioText,
    slope5d,
    slope1m,
    rsi14,
    ma20: bounceRadar?.ma20 ?? null,
    distMa20Pct: bounceRadar?.distMa20Pct ?? null,
    ptsToMa20: bounceRadar?.ptsToMa20 ?? null,
    supportFloor,
    breakdownTriggerArba,
    stanceLabel,
    gateText,
    bounceRadar,
  };
}

let inFlightUnifiedEodDate = null;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function round(val, digits = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function readDispatchState() {
  try {
    if (fs.existsSync(DISPATCH_STATE_PATH)) {
      return JSON.parse(fs.readFileSync(DISPATCH_STATE_PATH, 'utf8'));
    }
  } catch (_) {}
  return {};
}

export function hasUnifiedEodDispatchedForDate(targetDate) {
  if (!targetDate) return false;
  const state = readDispatchState();
  return state.lastDispatchedDate === String(targetDate).slice(0, 10);
}

export function markUnifiedEodDispatchedForDate(targetDate, meta = {}) {
  const cleanDate = String(targetDate || '').slice(0, 10);
  if (!cleanDate) return;
  try {
    fs.mkdirSync(path.dirname(DISPATCH_STATE_PATH), { recursive: true });
    fs.writeFileSync(
      DISPATCH_STATE_PATH,
      JSON.stringify({
        lastDispatchedDate: cleanDate,
        dispatchedAt: new Date().toISOString(),
        ...meta,
      }, null, 2)
    );
  } catch (_) {}
}

/**
 * Priority 3 Scanner: 6-Stage Floorsheet Strategy (Tier 1 Only — Tier 2 dropped).
 * Enforces Stage 2 liquidity/price/lock-in, Stage 3 rolling Top-5 Lead Brokers,
 * Stage 4 10D/15D accumulation + SCR3 + matching + VWAP gates, and Stage 5 Tier 1
 * tight base (10D range <= 8%, within 4% of 10D SMA, 5D RS >= 0).
 */
export function scanSixStageTier1Candidates({
  db,
  targetDate = null,
  stockMap: customStockMap = null,
  fundamentalsMap: customFundMap = null,
} = {}) {
  if (!db) return { success: false, candidates: [], error: 'db_unavailable' };
  const stockMap = customStockMap || getDefaultStockMap();
  const fundMap = customFundMap || getDefaultFundamentalsMap();
  const lockinMap = getPromoterLockinMap();
  let summaryFilter = '';
  let brokerFilter = '';
  try {
    const sumCols = new Set(db.prepare(`PRAGMA table_info(daily_stock_summary)`).all().map((c) => c.name));
    if (sumCols.has('calendar_status')) summaryFilter += ` AND calendar_status != 'PARTIAL_SESSION'`;
    if (sumCols.has('is_quarantined')) summaryFilter += ` AND COALESCE(is_quarantined, 0) = 0`;
    const brkCols = new Set(db.prepare(`PRAGMA table_info(daily_broker_ledger)`).all().map((c) => c.name));
    if (brkCols.has('calendar_status')) brokerFilter += ` AND calendar_status != 'PARTIAL_SESSION'`;
    if (brkCols.has('is_quarantined')) brokerFilter += ` AND COALESCE(is_quarantined, 0) = 0`;
  } catch (_) {}

  const datesDesc = getDistinctTradeDatesFast(db, 'daily_stock_summary', {
    limit: 30,
    nonQuarantined: summaryFilter.includes('is_quarantined'),
    excludePartialSessions: summaryFilter.includes('PARTIAL_SESSION'),
  }).map((d) => String(d).slice(0, 10));
  if (datesDesc.length < 15) {
    return { success: false, candidates: [], error: 'insufficient_history' };
  }

  const effectiveDate = targetDate && datesDesc.includes(targetDate) ? targetDate : datesDesc[0];
  const effIdx = datesDesc.indexOf(effectiveDate);
  const windowDesc = datesDesc.slice(effIdx, effIdx + 20);
  if (windowDesc.length < 15) {
    return { success: false, candidates: [], error: 'insufficient_window' };
  }
  const datesAsc = [...windowDesc].reverse(); // oldest -> effectiveDate
  const dToday = datesAsc[datesAsc.length - 1];
  const dPrev5 = datesAsc[datesAsc.length - 6];
  const d10Start = datesAsc[datesAsc.length - 10];
  const d15Start = datesAsc[datesAsc.length - 15];
  const d5Start = datesAsc[datesAsc.length - 5];

  const phWindow = datesAsc.map(() => '?').join(',');
  const summaryRows = db.prepare(`
    SELECT symbol, trade_date, open_price, high_price, low_price, close_price, total_volume, total_turnover
    FROM daily_stock_summary
    WHERE trade_date IN (${phWindow}) ${summaryFilter}
    ORDER BY trade_date ASC
  `).all(...datesAsc);

  const candlesBySym = new Map();
  const turnoversBySym = new Map();
  for (const r of summaryRows) {
    const sym = String(r.symbol || '').toUpperCase().trim();
    if (!sym || !isPureNepseEquity(sym)) continue;
    const c = Number(r.close_price || 0);
    if (c <= 0) continue;
    if (!candlesBySym.has(sym)) candlesBySym.set(sym, new Map());
    candlesBySym.get(sym).set(String(r.trade_date).slice(0, 10), {
      o: Number(r.open_price || c),
      h: Number(r.high_price || c),
      l: Number(r.low_price || c),
      c,
      v: Number(r.total_volume || 0),
      a: Number(r.total_turnover || 0),
    });
    if (!turnoversBySym.has(sym)) turnoversBySym.set(sym, []);
    turnoversBySym.get(sym).push(Number(r.total_turnover || 0));
  }

  // 5D liquid-equity median return for 5D Relative Strength >= 0
  const rets5d = [];
  for (const [, cMap] of candlesBySym.entries()) {
    const cT = cMap.get(dToday);
    const c5 = cMap.get(dPrev5);
    if (cT && c5 && cT.a >= 5_000_000 && c5.c > 0) {
      rets5d.push((cT.c - c5.c) / c5.c);
    }
  }
  rets5d.sort((a, b) => a - b);
  const med5dRet = rets5d.length > 0 ? rets5d[Math.floor(rets5d.length / 2)] : 0;

  // Broker ledger over 15D window
  const d15List = datesAsc.slice(-15);
  const ph15 = d15List.map(() => '?').join(',');
  const brokerRows = db.prepare(`
    SELECT symbol, trade_date, broker_id, buy_vol, sell_vol
    FROM daily_broker_ledger
    WHERE trade_date IN (${ph15}) ${brokerFilter}
  `).all(...d15List);

  const brokerBySymDate = new Map(); // sym -> date -> [{br, buy, sell}]
  for (const r of brokerRows) {
    const sym = String(r.symbol || '').toUpperCase().trim();
    const dt = String(r.trade_date).slice(0, 10);
    if (!brokerBySymDate.has(sym)) brokerBySymDate.set(sym, new Map());
    const dMap = brokerBySymDate.get(sym);
    if (!dMap.has(dt)) dMap.set(dt, []);
    dMap.get(dt).push({
      br: String(r.broker_id),
      buy: Number(r.buy_vol || 0),
      sell: Number(r.sell_vol || 0),
    });
  }

  // Today's same-broker matching % from floorsheet_contracts (optional if table populated)
  const matchVolBySym = new Map();
  const totalFsVolBySym = new Map();
  try {
    const fsRows = db.prepare(`
      SELECT UPPER(symbol) as sym,
             SUM(kitta) as tot_vol,
             SUM(CASE WHEN buyer_broker = seller_broker THEN kitta ELSE 0 END) as match_vol
      FROM floorsheet_contracts
      WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0 AND buyer_broker > 0 AND seller_broker > 0
      GROUP BY UPPER(symbol)
    `).all(dToday);
    for (const r of fsRows) {
      matchVolBySym.set(r.sym, Number(r.match_vol || 0));
      totalFsVolBySym.set(r.sym, Number(r.tot_vol || 0));
    }
  } catch (_) {}

  // Stage 3: Rolling Top-5 Smart-Money Lead Brokers (3-session forward spread over prior window)
  const leadBrokers = new Set();
  if (datesAsc.length >= 10) {
    const buyRets = new Map();
    const sellRets = new Map();
    for (let i = 0; i <= datesAsc.length - 4; i++) {
      const dt = datesAsc[i];
      const dtFwd = datesAsc[i + 3];
      for (const [sym, cMap] of candlesBySym.entries()) {
        const oT = cMap.get(dt);
        const oF = cMap.get(dtFwd);
        if (!oT || !oF || oT.a < 5_000_000 || oT.v <= 0) continue;
        const brList = brokerBySymDate.get(sym)?.get(dt);
        if (!brList) continue;
        const fwdRet = (oF.c - oT.c) / oT.c;
        for (const { br, buy, sell } of brList) {
          const netPct = (buy - sell) / oT.v;
          if (netPct >= 0.10) {
            if (!buyRets.has(br)) buyRets.set(br, []);
            buyRets.get(br).push(fwdRet);
          } else if (netPct <= -0.10) {
            if (!sellRets.has(br)) sellRets.set(br, []);
            sellRets.get(br).push(fwdRet);
          }
        }
      }
    }
    const spreads = [];
    for (const [br, bArr] of buyRets.entries()) {
      const sArr = sellRets.get(br) || [];
      if (bArr.length >= 5 && sArr.length >= 5) {
        const sp = bArr.reduce((a, b) => a + b, 0) / bArr.length - sArr.reduce((a, b) => a + b, 0) / sArr.length;
        spreads.push({ br, sp });
      }
    }
    spreads.sort((a, b) => b.sp - a.sp);
    for (const s of spreads.slice(0, 5)) leadBrokers.add(s.br);
  }

  const candidates = [];
  for (const [sym, cMap] of candlesBySym.entries()) {
    const oToday = cMap.get(dToday);
    const oPrev5 = cMap.get(dPrev5);
    if (!oToday || !oPrev5) continue;

    // Stage 2: Liquidity & Price Tier + Promoter Lock-In Shield
    if (oToday.a < 5_000_000 || oToday.c > 1000) continue;
    if (oToday.c > 500) {
      const tArr = [...(turnoversBySym.get(sym) || [])].sort((a, b) => a - b);
      const medTo = tArr.length > 0 ? tArr[Math.floor(tArr.length / 2)] : 0;
      if (medTo > 40_000_000) continue; // Low-float proxy for 501..1000 band
    }
    if (isInLockinCliff(sym, dToday, lockinMap)) continue;

    const fund = fundMap.get(sym);
    if (fund && Number.isFinite(Number(fund.eps)) && Number(fund.eps) <= 0) continue;

    const hist10 = [];
    for (let i = datesAsc.length - 10; i < datesAsc.length; i++) {
      const bar = cMap.get(datesAsc[i]);
      if (bar) hist10.push(bar);
    }
    if (hist10.length < 8) continue;

    // Stage 4: Multi-Day Broker Accumulation & Anti-Trap Gates
    const dMap = brokerBySymDate.get(sym);
    if (!dMap) continue;

    const calcTop5Imb = (startDt) => {
      let tv = 0;
      const net = new Map();
      for (const dt of datesAsc) {
        if (dt < startDt) continue;
        const bar = cMap.get(dt);
        if (!bar) continue;
        tv += bar.v;
        for (const { br, buy, sell } of dMap.get(dt) || []) {
          net.set(br, (net.get(br) || 0) + (buy - sell));
        }
      }
      if (tv <= 0) return 0;
      const top5 = Array.from(net.values()).sort((a, b) => b - a).slice(0, 5).reduce((a, b) => a + b, 0);
      return top5 / tv;
    };

    const imb10 = calcTop5Imb(d10Start);
    const imb15 = calcTop5Imb(d15Start);
    if (imb10 < 0.10 || imb15 <= 0) continue;

    const calcScr3 = (dt) => {
      const bar = cMap.get(dt);
      if (!bar || bar.v <= 0) return 1;
      const sells = (dMap.get(dt) || []).map((x) => x.sell).sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
      return sells / bar.v;
    };
    const scr3_1d = calcScr3(dToday);
    const d5Slice = datesAsc.filter((dt) => dt >= d5Start);
    const scr3_5d = d5Slice.reduce((s, dt) => s + calcScr3(dt), 0) / Math.max(1, d5Slice.length);
    if (scr3_5d >= 0.45 || scr3_1d >= 0.55) continue;

    // Same-broker matching < 15%
    const fsTot = totalFsVolBySym.get(sym) || 0;
    const matchPct = fsTot > 0 ? (matchVolBySym.get(sym) || 0) / fsTot : 0;
    if (matchPct >= 0.15) continue;

    // Session control: Close >= VWAP (within 0.5%)
    const vwap = oToday.v > 0 ? oToday.a / oToday.v : oToday.c;
    if (oToday.c < vwap * 0.995) continue;

    // Stage 5: Tier 1 Strict Entry ONLY (Tier 2 removed)
    const hi10 = Math.max(...hist10.map((x) => x.h));
    const lo10 = Math.min(...hist10.map((x) => x.l));
    const range10 = lo10 > 0 ? (hi10 - lo10) / lo10 : 1;
    const sma10 = hist10.reduce((s, x) => s + x.c, 0) / hist10.length;
    const distSma10 = sma10 > 0 ? Math.abs(oToday.c - sma10) / sma10 : 1;
    const ret5d = oPrev5.c > 0 ? (oToday.c - oPrev5.c) / oPrev5.c : -1;
    const rs5d = ret5d - med5dRet;

    if (range10 > 0.08 || distSma10 > 0.04 || rs5d < 0) continue;

    const leadBuying = (dMap.get(dToday) || []).some(
      ({ br, buy, sell }) => leadBrokers.has(br) && oToday.v > 0 && (buy - sell) / oToday.v >= 0.05
    );
    const score = round(imb10 * 100 + (leadBuying ? 5 : 0) + rs5d * 100, 1);
    const sector = stockMap[sym]?.sector || 'Others';

    candidates.push({
      symbol: sym,
      sector,
      ltp: oToday.c,
      imb10Pct: round(imb10 * 100, 1),
      rs5dPct: round(rs5d * 100, 2),
      leadBuying,
      score,
      ticket: {
        entry: oToday.c,
        slPrice: round(oToday.c * 0.96, 1),
        tpPrice: round(oToday.c * 1.09, 1),
        trailNote: 'SL -4% / TP +9% (7–15D)',
      },
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  return {
    success: true,
    sessionDate: dToday,
    candidates,
  };
}

/**
 * Merges Priority 1 (Dot A+/A) -> Priority 2 (Two-Pillar v2) -> Priority 3 (6-Stage T1 Only)
 * into a single deduplicated Top 3 (+ optional 1 Hydro Rotation) selection.
 */
export function computeTradeMathMetrics({
  ltp,
  slPrice,
  tpPrice,
  dipLimitPrice = null,
  h3TpPrice = null,
  exposure = 1.0,
  priority = 1,
} = {}) {
  const px = Number(ltp || 0);
  const sl = Number(slPrice || 0);
  const tp = Number(tpPrice || 0);
  if (!(px > 0 && sl > 0 && tp > px && sl < px)) return null;

  const tpRes = calculateNepseNetReturn(px, tp, 250000, 0.05);
  const slRes = calculateNepseNetReturn(px, sl, 250000, 0.05);
  const netWinPct = Number(tpRes?.netReturnPct || 0);
  const netLossAbs = Math.abs(Number(slRes?.netReturnPct || 0));
  if (!(netWinPct > 0 && netLossAbs > 0)) return null;

  const netRR = round(netWinPct / netLossAbs, 2);
  const breakEvenWrPct = round((1 / (1 + netWinPct / netLossAbs)) * 100, 1);

  // Honest, realized Blind Out-of-Sample (2024-10-01 to 2026-12-29) stats from
  // backtest/results_master_unified/master_comparison.json (includes trailing exits,
  // time-stops, SEBON brokerage, DP, 7.5% CGT & T+2 lock — NEVER assumes 100% full-TP hits!)
  const oosStats = priority === 1
    ? {
        mktWr: 63.8, mktAvgWin: 6.44, mktAvgLoss: 7.86, // P2 Dots+S_SD>=70 Blind OOS
        dipWr: 79.2, dipAvgWin: 6.52, dipAvgLoss: 8.48, // H5 -1.5% Dip Limit Blind OOS (~53% fill)
      }
    : {
        mktWr: 58.0, mktAvgWin: 5.75, mktAvgLoss: 7.55,
        dipWr: 66.0, dipAvgWin: 6.00, dipAvgLoss: 7.80,
      };

  const pMkt = oosStats.mktWr / 100;
  const pDip = oosStats.dipWr / 100;
  const evMktPct = round(pMkt * oosStats.mktAvgWin - (1 - pMkt) * oosStats.mktAvgLoss, 2);
  const evDipPct = round(pDip * oosStats.dipAvgWin - (1 - pDip) * oosStats.dipAvgLoss, 2);

  // Realized payoff ratio & Quarter-Kelly cap (clamped to 20% * exposure)
  const bRealized = oosStats.mktAvgWin / oosStats.mktAvgLoss;
  const fullKellyMktPct = Math.max(0, ((bRealized * pMkt - (1 - pMkt)) / bRealized) * 100);
  const bDip = oosStats.dipAvgWin / oosStats.dipAvgLoss;
  const fullKellyDipPct = Math.max(0, ((bDip * pDip - (1 - pDip)) / bDip) * 100);
  const effExp = Number(exposure) > 0 ? Math.min(1, Number(exposure)) : 0.5;
  const quarterKellyPct = round(Math.min(20 * effExp, fullKellyMktPct * 0.25), 1);
  const quarterKellyDipPct = round(Math.min(20 * effExp, fullKellyDipPct * 0.25), 1);

  const dipPx = Number(dipLimitPrice || px * 0.985);
  let dipNetRR = netRR;
  if (dipPx > sl && dipPx < tp) {
    const dTp = calculateNepseNetReturn(dipPx, tp, 250000, 0.05);
    const dSl = calculateNepseNetReturn(dipPx, sl, 250000, 0.05);
    const dLoss = Math.abs(Number(dSl?.netReturnPct || 0));
    if (dLoss > 0 && dTp?.netReturnPct > 0) dipNetRR = round(dTp.netReturnPct / dLoss, 2);
  }

  return {
    netWinPct: round(netWinPct, 1),
    netLossPct: round(-netLossAbs, 1),
    netRR,
    dipNetRR,
    breakEvenWrPct,
    wrEdgePp: round(oosStats.mktWr - breakEvenWrPct, 1),
    mktCalibratedWrPct: oosStats.mktWr,
    dipCalibratedWrPct: oosStats.dipWr,
    evMktPct,
    evDipPct,
    quarterKellyPct,
    quarterKellyDipPct,
    h3TpPrice: h3TpPrice ?? Math.round(px * 1.06 * 10) / 10,
  };
}

export function loadSqliteFundamentalsMap(db, symbols = []) {
  const out = new Map();
  if (!db || !Array.isArray(symbols) || symbols.length === 0) return out;
  const clean = [...new Set(symbols.map((s) => String(s || '').toUpperCase().trim()).filter(Boolean))];
  if (clean.length === 0) return out;
  try {
    const ph = clean.map(() => '?').join(',');
    const rows = db.prepare(`
      SELECT symbol, sector, fiscal_quarter, eps_ttm, book_value_per_share, roe_pct, npl_pct, car_pct, release_date
      FROM scrip_fundamentals
      WHERE UPPER(symbol) IN (${ph})
    `).all(...clean);
    for (const r of rows) {
      const sym = String(r.symbol || '').toUpperCase().trim();
      if (!sym) continue;
      const toOpt = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
      out.set(sym, {
        symbol: sym,
        sector: r.sector || null,
        fiscalQuarter: r.fiscal_quarter || null,
        eps: toOpt(r.eps_ttm),
        bookValue: toOpt(r.book_value_per_share),
        roe: toOpt(r.roe_pct),
        npl: toOpt(r.npl_pct),
        car: toOpt(r.car_pct),
        releaseDate: r.release_date || null,
      });
    }
  } catch (_) {}
  return out;
}

export function loadTop5DBuyingBrokersMap(db, symbols = [], maxDate = null) {
  const out = new Map();
  if (!db || !Array.isArray(symbols) || symbols.length === 0) return out;
  const clean = [...new Set(symbols.map((s) => String(s || '').toUpperCase().trim()).filter(Boolean))];
  if (clean.length === 0) return out;
  try {
    const dates = getDistinctTradeDatesFast(db, 'daily_broker_ledger', {
      limit: 5,
      maxDate: maxDate ? String(maxDate).slice(0, 10) : undefined,
      nonQuarantined: true,
    });
    if (!dates || dates.length === 0) return out;
    const dPh = dates.map(() => '?').join(',');
    const sPh = clean.map(() => '?').join(',');
    const rows = db.prepare(`
      SELECT UPPER(TRIM(symbol)) AS symbol, broker_id,
             SUM(buy_vol) AS buy_vol, SUM(sell_vol) AS sell_vol
      FROM daily_broker_ledger
      WHERE trade_date IN (${dPh})
        AND UPPER(TRIM(symbol)) IN (${sPh})
        AND COALESCE(is_quarantined, 0) = 0
      GROUP BY UPPER(TRIM(symbol)), broker_id
    `).all(...dates, ...clean);
    const bySym = new Map();
    for (const r of rows) {
      const netVol = Number(r.buy_vol || 0) - Number(r.sell_vol || 0);
      if (netVol <= 0) continue;
      if (!bySym.has(r.symbol)) bySym.set(r.symbol, []);
      bySym.get(r.symbol).push({ id: String(r.broker_id), netVol });
    }
    for (const [sym, list] of bySym.entries()) {
      list.sort((a, b) => b.netVol - a.netVol);
      out.set(sym, list.slice(0, 3).map((b) => `#${b.id}`));
    }
  } catch (_) {}
  return out;
}

export function buildUnifiedEodSelection({
  db = null,
  dotSnapshot = null,
  twoPillarScan = null,
  sixStageScan = null,
  lowCapScan = null,
  outlook = null,
  openSlots = null,
  lockinMap: customLockinMap = null,
  sqliteFundMap: customFundMap = null,
  topBuyersMap: customTopBuyersMap = null,
  maxPicks = 3,
  maxLtp = 0, // Backtest-verified: no Rs. 1,000 cap on #5/#8 (+31% to +46% 4Y net; +6.9% OOS WR on #8)
  maxSsdLtp = 1000, // Backtest-verified: keep Rs. 1,000 cap on #9 Clean S_SD (+47.5% vs +44.3% OOS)
  maxBrokerChurnPct = 35, // Backtest-verified: Broker Churn <35% cuts Dots #8 4Y MaxDD -16.4% -> -10.9% & lifts WR 64.5% -> 70.8%
} = {}) {
  const lockinMap = customLockinMap || getPromoterLockinMap();
  const refDate = dotSnapshot?.asOfDate || twoPillarScan?.sessionDate || sixStageScan?.sessionDate || null;
  const allCandidateSyms = [
    ...(Array.isArray(dotSnapshot?.topSignals) ? dotSnapshot.topSignals.map((s) => s?.symbol) : []),
    ...(Array.isArray(dotSnapshot?.tierBSsd85) ? dotSnapshot.tierBSsd85.map((s) => s?.symbol) : []),
    ...(Array.isArray(dotSnapshot?.ssdMomentumTop10) ? dotSnapshot.ssdMomentumTop10.map((s) => s?.symbol) : []),
  ].filter(Boolean);
  const sqliteFundMap = customFundMap || (db ? loadSqliteFundamentalsMap(db, allCandidateSyms) : new Map());
  const topBuyersMap = customTopBuyersMap || (db ? loadTop5DBuyingBrokersMap(db, allCandidateSyms, refDate) : new Map());
  const bySym = new Map();
  const addPick = (item) => {
    const sym = String(item.symbol || '').toUpperCase().trim();
    const ltpVal = Number(item.ltp || 0);
    if (!sym) return;
    if (maxLtp > 0 && ltpVal > maxLtp) return;
    if (!bySym.has(sym)) {
      const uniSector = UNIVERSE_BY_SYM.get(sym)?.sector;
      const resolvedSector = (uniSector && uniSector !== 'Others') ? uniSector : (item.sector || 'Others');
      bySym.set(sym, { ...item, symbol: sym, sector: resolvedSector, engines: [item.engineLabel] });
    } else {
      const existing = bySym.get(sym);
      if (!existing.engines.includes(item.engineLabel)) {
        existing.engines.push(item.engineLabel);
      }
    }
  };

  // Priority 1: Empirical Dot Tier A+ / A (enforces S_SD >= 70% when S_SD is available)
  const snapTick = (px) => {
    const n = Number(px);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : null;
  };
  const computePickNetRR = (ltp, slPrice, tpPrice) => {
    if (!(ltp > 0 && slPrice > 0 && tpPrice > ltp && slPrice < ltp)) return null;
    const tpRes = calculateNepseNetReturn(ltp, tpPrice, 250000, 0.05);
    const slRes = calculateNepseNetReturn(ltp, slPrice, 250000, 0.05);
    const lossAbs = Math.abs(slRes?.netReturnPct || 0);
    if (!(lossAbs > 0) || !(tpRes?.netReturnPct > 0)) return null;
    return round(tpRes.netReturnPct / lossAbs, 2);
  };

  const dotTop = Array.isArray(dotSnapshot?.topSignals) ? dotSnapshot.topSignals : [];
  const filterStats = { highPriceCount: 0, lowSsdCount: 0, fundamentalVetoCount: 0, lockinVetoCount: 0, churnVetoCount: 0 };
  const fundamentalVetoes = [];
  const seenVetoSyms = new Set();
  const recordVeto = (symbol, reason, extra = {}, category = 'FUNDAMENTAL') => {
    const sym = String(symbol || '').toUpperCase().trim();
    if (!sym || seenVetoSyms.has(sym)) return;
    seenVetoSyms.add(sym);
    fundamentalVetoes.push({ symbol: sym, category, reasons: Array.isArray(reason) ? reason : [reason], ...extra });
  };

  // Shared safety gate for #5, #8, #9 (fundamental health FAIL + promoter lock-in cliff + Broker Churn <35% guard)
  const passesSafetyGates = (s, { checkHealth = true, checkChurn = false, extra = {} } = {}) => {
    const sym = String(s?.symbol || '').toUpperCase().trim();
    if (!sym) return false;
    if (isInLockinCliff(sym, refDate, lockinMap)) {
      filterStats.lockinVetoCount += 1;
      recordVeto(sym, 'Promoter lock-in cliff', extra, 'LOCKIN');
      return false;
    }
    if (checkChurn && maxBrokerChurnPct > 0) {
      const churnVal = s?.brokerChurn5dPct ?? s?.broker?.brokerChurn5dPct ?? null;
      if (churnVal !== null && Number.isFinite(Number(churnVal)) && Number(churnVal) >= maxBrokerChurnPct) {
        filterStats.churnVetoCount += 1;
        recordVeto(sym, `High 5D broker churn (${round(churnVal, 1)}% >= ${maxBrokerChurnPct}%)`, extra, 'CHURN');
        return false;
      }
    }
    if (checkHealth) {
      const fh = s.fundamentalHealth || (s.fundamentals ? evaluateFundamentalHealthGate(s.fundamentals) : null);
      if (fh?.status === 'FAIL') {
        filterStats.fundamentalVetoCount += 1;
        recordVeto(sym, (fh.vetoes || []).concat(fh.warnings || []), extra, 'FUNDAMENTAL');
        return false;
      }
    }
    return true;
  };

  const fgRef = dotSnapshot?.fastGate || null;
  const resolveHealthForSym = (s) => {
    if (s?.fundamentalHealth) return s.fundamentalHealth;
    const symKey = String(s?.symbol || '').toUpperCase().trim();
    const sq = sqliteFundMap.get(symKey);
    if (sq && (sq.eps !== null || sq.npl !== null || sq.car !== null)) {
      return evaluateFundamentalHealthGate(sq);
    }
    return s?.fundamentals ? evaluateFundamentalHealthGate(s.fundamentals) : null;
  };

  let qualifiedP1Count = 0;
  for (const s of dotTop) {
    if (s.convictionTier !== 'A+' && s.convictionTier !== 'A') continue;
    const ssdVal = s.ssd?.ssdPct != null && Number.isFinite(Number(s.ssd.ssdPct)) ? Number(s.ssd.ssdPct) : null;
    if (ssdVal !== null && ssdVal < 70) {
      filterStats.lowSsdCount += 1;
      continue;
    }
    const ltp = Number(s.ltp || 0);
    if (maxLtp > 0 && ltp > maxLtp) {
      filterStats.highPriceCount += 1;
      continue;
    }
    const symKey = String(s.symbol || '').toUpperCase().trim();
    const sqFund = sqliteFundMap.get(symKey) || null;
    const tp = s.tradePlan || {};
    const slPrice = snapTick(tp.stopLossPrice ?? tp.stopLoss ?? ltp * 0.91);
    const tpPrice = snapTick(tp.targetPrice ?? ltp * 1.15);
    const h3TpPrice = snapTick(ltp * 1.06);
    const trailArmPrice = snapTick(tp.trailArmPrice);
    const trailArmPct = tp.trailArmPct != null && Number.isFinite(Number(tp.trailArmPct))
      ? round(Number(tp.trailArmPct), 1)
      : (trailArmPrice && ltp > 0 ? round(((trailArmPrice / ltp) - 1) * 100, 1) : 10);
    const trailDropPct = tp.trailDropPct != null ? Number(tp.trailDropPct) : 5;
    const chaseCapPrice = snapTick(tp.chaseCapPrice);
    const dipLimitPrice = snapTick(ltp * 0.985); // Optional -1.5% dip entry (79.2% OOS WR, +3.40% EV, ~53% fill rate)
    const maxHoldDays = tp.maxHoldDays != null ? Number(tp.maxHoldDays) : 50;
    const math = computeTradeMathMetrics({
      ltp,
      slPrice,
      tpPrice,
      dipLimitPrice,
      h3TpPrice,
      exposure: fgRef ? Number(fgRef.exposure) : 1.0,
      priority: 1,
    });
    const netRR = math?.netRR ?? computePickNetRR(ltp, slPrice, tpPrice);
    const effectiveQuarter = s.fiscalQuarter || sqFund?.fiscalQuarter || null;
    const fundamentalFreshness = s.fundamentalFreshness
      || (effectiveQuarter ? evaluateFundamentalFreshness(effectiveQuarter, refDate) : null);
    const fundamentalHealth = resolveHealthForSym(s);

    // BUG-TG1 + Broker Churn <35% Guard: Hard-exclude FUNDAMENTAL VETO (FAIL), lock-in cliff, & high churn (>=35%)
    if (!passesSafetyGates({ ...s, fundamentalHealth }, {
      checkChurn: true,
      extra: {
        trailArmPct,
        trailArmPrice,
        chaseCapPrice,
        exitNote: `+${trailArmPct}% → -${trailDropPct}% Trail | ${maxHoldDays}d`,
      },
    })) {
      continue;
    }

    // BUG-TG4: Standard Dots (-9% SL / +15% TP) has ~1.40:1 statutory Net R:R; only flag Pullback Needed if Net R:R < 1.35 or LTP > Chase Cap
    const needsPullback = (netRR !== null && netRR < 1.35) || (chaseCapPrice !== null && ltp > chaseCapPrice);

    qualifiedP1Count += 1;
    addPick({
      symbol: s.symbol,
      sector: s.sector || 'Others',
      ltp,
      priority: 1,
      engineLabel: `Dot Tier ${s.convictionTier}`,
      winRatePct: Number(s.historicalWinRatePct || (s.convictionTier === 'A+' ? 75.0 : 79.3)),
      score: Number(s.dotScore || 0),
      ssdPct: ssdVal,
      brokerChurn5dPct: s.brokerChurn5dPct ?? s.broker?.brokerChurn5dPct ?? null,
      topBuyers5d: topBuyersMap.get(symKey) || [],
      slPrice,
      tpPrice,
      h3TpPrice,
      h3SlPrice: snapTick(ltp * 0.90),
      trailArmPrice,
      trailArmPct,
      chaseCapPrice,
      dipLimitPrice,
      netRR,
      math,
      needsPullback,
      fundamentalFreshness,
      fundamentalHealth,
      sqliteFund: sqFund,
      deepMetrics: s.deepMetrics || null,
      exitNote: `+${trailArmPct}% → -${trailDropPct}% Trail | ${maxHoldDays}d`,
    });
  }

  // Priority 2: Two-Pillar Quant v2 (Pillar 1 Panic + Pillar 2 RS)
  for (const p of twoPillarScan?.pillar1BearBounce || []) {
    addPick({
      symbol: p.symbol,
      sector: p.sector || 'Others',
      ltp: p.ltp,
      priority: 2,
      engineLabel: 'Two-Pillar P1 Panic',
      winRatePct: 84.4,
      score: Number(p.score || 0),
      slPrice: p.ticket?.slPrice,
      tpPrice: p.ticket?.tpPrice,
      exitNote: `+2.6% → +1.2% Lock (10D)`,
    });
  }
  for (const p of twoPillarScan?.pillar2AllWeatherLeaders || []) {
    addPick({
      symbol: p.symbol,
      sector: p.sector || 'Others',
      ltp: p.ltp,
      priority: 2,
      engineLabel: 'Two-Pillar P2 RS',
      winRatePct: 75.9,
      score: Number(p.score || 0),
      slPrice: p.ticket?.slPrice,
      tpPrice: p.ticket?.tpPrice,
      exitNote: `+3.2% → +1.2% Lock (12D)`,
    });
  }

  // Priority 3: 6-Stage Tier 1 Only (Tier 2 removed)
  for (const c of sixStageScan?.candidates || []) {
    addPick({
      symbol: c.symbol,
      sector: c.sector || 'Others',
      ltp: c.ltp,
      priority: 3,
      engineLabel: '6-Stage Tier 1',
      winRatePct: 69.6,
      score: Number(c.score || 0),
      slPrice: c.ticket?.slPrice,
      tpPrice: c.ticket?.tpPrice,
      exitNote: c.ticket?.trailNote || 'SL -4% / TP +9% (7–15D)',
    });
  }

  const ranked = Array.from(bySym.values()).sort(
    (a, b) =>
      a.priority - b.priority ||
      b.engines.length - a.engines.length ||
      b.winRatePct - a.winRatePct ||
      ((b.math?.evDipPct ?? b.math?.evMktPct ?? -99) - (a.math?.evDipPct ?? a.math?.evMktPct ?? -99)) ||
      (b.ssdPct ?? 0) - (a.ssdPct ?? 0) ||
      b.score - a.score
  );

  const picks = ranked.slice(0, maxPicks);
  if (picks.length > 0 && !picks.some((p) => String(p.sector).toLowerCase().includes('hydro'))) {
    const hydro = ranked.slice(maxPicks).find((p) => String(p.sector).toLowerCase().includes('hydro'));
    if (hydro) picks.push({ ...hydro, isHydroRotation: true });
  }

  const pickSyms = new Set(picks.map((p) => p.symbol));
  const dotHealthBySym = new Map();
  for (const s of dotTop) {
    const sym = String(s?.symbol || '').toUpperCase().trim();
    if (sym && s.fundamentalHealth) dotHealthBySym.set(sym, s.fundamentalHealth);
  }

  // Informational sector overlap summary (NO hard sector cap — NEPSE thrives on sector rotation)
  const sectorCounts = new Map();
  for (const p of picks) {
    const sec = p.sector || 'Others';
    sectorCounts.set(sec, (sectorCounts.get(sec) || 0) + 1);
  }
  const sectorOverlaps = Array.from(sectorCounts.entries())
    .filter(([, cnt]) => cnt >= 2)
    .map(([sector, count]) => ({ sector, count }));

  const rawTierB = Array.isArray(dotSnapshot?.tierBSsd85)
    ? dotSnapshot.tierBSsd85
    : dotTop.filter((s) => s.stance === 'BUY_SETUP' && Number(s.ssd?.ssdPct || 0) >= 85);
  const tierBSsd85 = rawTierB.filter((s) => {
    const sym = String(s?.symbol || '').toUpperCase().trim();
    if (!sym || pickSyms.has(sym)) return false;
    const ltpVal = Number(s.ltp || 0);
    if (maxLtp > 0 && ltpVal > maxLtp) return false;
    const health = s.fundamentalHealth || dotHealthBySym.get(sym) || resolveHealthForSym(s);
    return passesSafetyGates({ ...s, fundamentalHealth: health }, { checkChurn: true });
  });

  const rawSsdPool = Array.isArray(dotSnapshot?.ssdMomentumTop10) ? dotSnapshot.ssdMomentumTop10 : [];
  const ssdPool = rawSsdPool
    .filter((r) => {
      const sym = String(r?.symbol || '').toUpperCase().trim();
      if (!sym || pickSyms.has(sym)) return false;
      const ltpVal = Number(r.ltp || 0);
      if (maxSsdLtp > 0 && ltpVal > maxSsdLtp) return false;
      const health = r.fundamentalHealth || dotHealthBySym.get(sym) || resolveHealthForSym(r);
      return passesSafetyGates({ ...r, fundamentalHealth: health });
    })
    .slice(0, 5);

  const fg = dotSnapshot?.fastGate || null;
  const allowActiveSsd = !fg || Number(fg.exposure) >= 1.0;
  const cleanSsdTop5 = allowActiveSsd ? ssdPool : [];
  const standbySsdTop5 = allowActiveSsd ? [] : ssdPool;

  return {
    sessionDate: refDate,
    marketRegime: dotSnapshot?.marketRegime || twoPillarScan?.marketBreadth?.structuralRegime || 'NEUTRAL',
    fastGate: fg,
    openSlots,
    breadth: twoPillarScan?.marketBreadth || null,
    outlook,
    sectorOverlaps,
    counts: {
      p1Dot: qualifiedP1Count,
      p2TwoPillar:
        (twoPillarScan?.pillar1BearBounce?.length || 0) +
        (twoPillarScan?.pillar2AllWeatherLeaders?.length || 0),
      p3SixStage: sixStageScan?.candidates?.length || 0,
      tierBSsd85: tierBSsd85.length,
      cleanSsd: ssdPool.length,
    },
    picks,
    fundamentalVetoes,
    filterStats,
    tierBSsd85,
    cleanSsdTop5,
    standbySsdTop5,
    suppressedSsdCount: standbySsdTop5.length,
    lowCapSpotlight: Array.isArray(lowCapScan?.candidates) && lowCapScan.candidates.length > 0
      ? lowCapScan.candidates[0]
      : null,
  };
}

export function formatUnifiedEodTelegramHtml(selection) {
  const dt = escapeHtml(selection?.sessionDate || 'Latest');
  const regime = escapeHtml(selection?.marketRegime || 'NEUTRAL');
  const b = selection?.breadth;
  const o = selection?.outlook;
  const fg = selection?.fastGate;
  const breadthStr = b ? `1D Adv/Dec: ${b.advToday} Adv / ${b.decToday} Dec (${b.advPctToday}%)` : '';
  const hasLegacyStacks = (selection?.counts?.p2TwoPillar || 0) > 0 || (selection?.counts?.p3SixStage || 0) > 0;

  const staleWarn = isSessionStale(selection?.sessionDate, selection?.expectedSessionDate)
    ? `⚠️ <b>STALE SESSION DATA:</b> Showing <code>${dt}</code> (latest settled: <code>${escapeHtml(selection.expectedSessionDate)}</code>)`
    : null;

  const lines = [
    ...(staleWarn ? [staleWarn] : []),
    `🎯 <b>DRAVYASHREE UNIFIED EOD PICKS</b>`,
    `📅 <b>Session:</b> <code>${dt}</code> | <b>Regime:</b> ${o ? escapeHtml(o.regimeLabel) : regime}`,
  ];

  // Clean 1-Line Investor Traffic-Light Verdict + Exact Capital Plan
  if (fg) {
    const dotsSlots = fg.maxDotsSlots ?? (fg.exposure === 0 ? 0 : (fg.exposure >= 1 ? 5 : 3));
    const ssdSlots = fg.maxSsdSlots ?? (fg.exposure >= 1 ? 10 : 0);
    const verdictLine = fg.exposure === 0
      ? `🔴 <b>VERDICT: HOLD CASH (0%)</b> — <i>Keep 100% cash safe; picks below are watchlist-only</i>`
      : fg.exposure < 1
        ? `🟡 <b>VERDICT: INVEST HALF (50%)</b> — <i>Up to 50% cash in max ${dotsSlots} #5/#8 Dots (skip #9 S_SD)</i>`
        : `🟢 <b>VERDICT: INVEST FULL (100%)</b> — <i>50% in max ${dotsSlots} #5/#8 Dots + 50% in max ${ssdSlots} #9 Clean S_SD ≤1K</i>`;
    const fgBadge = fg.exposure === 0
      ? `🛡️ <b>DEFENSIVE CASH (0%)</b> — Auto-entries paused`
      : fg.exposure === 0.5
        ? `⚖️ <b>SELECTIVE (50%)</b> — Max ${dotsSlots} Dots / ${ssdSlots} S_SD`
        : `🟢 <b>RISK-ON (100%)</b> — Max ${dotsSlots} Dots / ${ssdSlots} S_SD`;
    lines.push(
      verdictLine,
      `🚦 <b>FastGate_MA20:</b> ${fgBadge} (MA20 Breadth ${round(fg.breadthMa20Pct, 1)}%, Turn ${round(fg.turnoverRatio10v60, 2)}x)`
    );
  }

  if (selection?.openSlots) {
    const os = selection.openSlots;
    if (os.maxDotsSlots === 0) {
      lines.push(`📂 <b>System Tracker:</b> ${os.openCount} open signals (Cash Gate: 0 new allowed)`);
    } else {
      const slotNote = os.freeDotsSlots === 0 ? `⚠️ Full — wait for an exit` : `${os.freeDotsSlots} free`;
      lines.push(`📂 <b>Open Slots:</b> ${os.openCount}/${os.maxDotsSlots} Dots used → ${slotNote}`);
    }
  }

  if (o) {
    const staleTag = (o.isIndexFresh === false && o.indexAsOfDate)
      ? `, as of ${escapeHtml(o.indexAsOfDate)}`
      : '';
    const pxStr = o.nepseClose !== null
      ? `NEPSE ${o.nepseClose}${o.chgPct !== null ? ` (${o.chgPct >= 0 ? '+' : ''}${o.chgPct}%${staleTag})` : (staleTag ? ` (${staleTag.slice(2)})` : '')}`
      : '';
    const toStr = o.turnoverArba !== null ? `Turn Rs. ${o.turnoverArba} Arba` : '';
    const bulkStr = o.bulkRatioText ? `${escapeHtml(o.bulkRatioText)}` : '';
    const regimeFlowParts = [pxStr, toStr, breadthStr, bulkStr].filter(Boolean).join(' | ');
    const br = o.bounceRadar || null;
    const ma20Str = o.ma20 !== null
      ? `MA20: <b>${o.ma20}</b> (${o.distMa20Pct >= 0 ? '+' : ''}${o.distMa20Pct}%${o.ptsToMa20 > 0 ? `, +${o.ptsToMa20} pts` : ''}) | `
      : '';
    const gateLine = fg && fg.exposure === 0
      ? `Hold Cash until SELECTIVE_50 unlocks (any 1): Turn ≥ 1.10x (now ${round(fg.turnoverRatio10v60, 2)}x) OR Index > MA20${o.ma20 ? ` (${o.ma20})` : ''} OR MA20 Breadth ≥ 40% (now ${round(fg.breadthMa20Pct, 1)}%) | Support ${o.supportFloor ?? '20D'}.`
      : o.gateText;
    const stanceDisp = fg && fg.exposure === 0 ? 'Hold Cash (0%)' : o.stanceLabel;
    lines.push(
      `1️⃣ <b>Regime &amp; Flow:</b> ${regimeFlowParts}`,
      `2️⃣ <b>Technicals:</b> ${ma20Str}5D (${o.slope5d ?? '—'} pts/d) | 1M (${o.slope1m ?? '—'} pts/d) | 14D RSI: ${o.rsi14 ?? '—'} | Support: <b>${o.supportFloor ?? '—'}</b>`,
      ...(br ? [
        `🔄 <b>Bounce Radar:</b> ${br.statusBadge}`,
        `   • <i>${escapeHtml(br.detailLine)}</i>`,
      ] : []),
      `3️⃣ <b>Next-Session (${escapeHtml(stanceDisp)}):</b> ${escapeHtml(gateLine)}`,
    );
  } else if (breadthStr) {
    lines.push(`📊 <b>Breadth:</b> ${breadthStr}`);
  }
  if (!o && fg && fg.exposure === 0) {
    lines.push(`3️⃣ <b>Unlock Trigger:</b> Turn ≥ 1.10x OR Index &gt; MA20 OR MA20 Breadth ≥ 40%.`);
  }

  lines.push(
    hasLegacyStacks
      ? `<i>Stack: P0 15D SM13 Sleeve → P1 Dot A+/A (Churn &lt;35%) → P2 Two-Pillar v2 → P3 6-Stage T1</i>`
      : `<i>Stack: P0 15D SM13 Low-Sample (62.8% 4Y WR, N=43) → Combined Book (#5/#8 Dots Churn &lt;35% • #9 Clean S_SD ≤1K)</i>`,
    `──────────────────────────`,
  );

  if (selection?.alphaSniper) {
    const p0Block = formatAlphaSniperTelegramHtml(selection.alphaSniper, { mode: 'eod_headline' });
    if (p0Block) lines.push(p0Block);
  }

  if (selection?.fiveGateDesk) {
    const deskBlock = formatFiveGateDeskTelegramHtml(selection.fiveGateDesk, {
      canonicalBreadthEma20: selection?.alphaSniper?.breadthPct ?? null,
    });
    if (deskBlock) lines.push(deskBlock, `──────────────────────────`);
  }

  if (fg && fg.exposure === 0 && selection?.picks?.length > 0) {
    lines.push(`🟡 <b>WATCHLIST / STANDBY ONLY (Cash Gate 0% — Do Not Chase)</b>`);
  } else if (fg && fg.exposure === 0.5 && selection?.picks?.length > 0) {
    lines.push(`⚖️ <b>SELECTIVE MODE — Half-Risk Sizing (0.5%–0.75% max risk per trade)</b>`);
  }

  if (!selection?.picks || selection.picks.length === 0) {
    const fsStats = selection?.filterStats;
    const filterParts = [];
    if (fsStats?.highPriceCount > 0) filterParts.push(`${fsStats.highPriceCount} (&gt; Rs. 1,000)`);
    if (fsStats?.lowSsdCount > 0) filterParts.push(`${fsStats.lowSsdCount} (S_SD &lt; 70%)`);
    if (fsStats?.fundamentalVetoCount > 0) filterParts.push(`${fsStats.fundamentalVetoCount} (Fundamental Veto)`);
    if (fsStats?.lockinVetoCount > 0) filterParts.push(`${fsStats.lockinVetoCount} (Lock-in Cliff)`);
    if (fsStats?.churnVetoCount > 0) filterParts.push(`${fsStats.churnVetoCount} (Broker Churn ≥35%)`);
    const filterLine = filterParts.length > 0 ? `\n<i>Filtered: ${filterParts.join(', ')}</i>` : '';
    lines.push(
      `🛡️ <b>NO ENTRY TODAY — Hold Cash</b>`,
      (hasLegacyStacks
        ? `<i>Zero stocks cleared Empirical Dot Tier A+/A, Two-Pillar v2, or 6-Stage Tier 1 gates.</i>`
        : `<i>Zero stocks cleared #5 Empirical Dot Tier A+/A + S_SD ≥ 70% today.</i>`) + filterLine
    );
  } else {
    const isCashGate = Boolean(fg && fg.exposure === 0);
    const planLabel = isCashGate ? 'Standby Ref' : 'Plan';
    const sizingExp = fg ? (Number(fg.exposure) > 0 ? Number(fg.exposure) : 0.5) : 1.0;
    const sizingPrefix = isCashGate ? `If Unlocked (${sizingExp}x)` : `Sizing (1% risk${sizingExp < 1 ? ', 0.5x' : ''})`;
    selection.picks.forEach((p, idx) => {
      const conf = p.engines.length > 1 ? ` | 🔥 <b>${p.engines.length}/3 Confluence</b>` : '';
      const ssdTag = p.ssdPct != null && Number.isFinite(Number(p.ssdPct)) ? ` | S_SD ${round(p.ssdPct, 1)}%` : '';
      const churnTag = p.brokerChurn5dPct != null && Number.isFinite(Number(p.brokerChurn5dPct)) ? ` | Churn ${round(p.brokerChurn5dPct, 1)}%` : '';
      const buyersTag = Array.isArray(p.topBuyers5d) && p.topBuyers5d.length > 0
        ? ` | 5D Buyers ${escapeHtml(p.topBuyers5d.join(', '))}`
        : '';
      const hydroTag = p.isHydroRotation ? ` <i>[Hydro Rotation]</i>` : '';
      const vetoHeaderTag = p.fundamentalHealth?.status === 'FAIL' ? ` 🔴 <b>[FUNDAMENTAL VETO]</b>` : '';
      const hasChaseCap = p.chaseCapPrice != null && Number.isFinite(Number(p.chaseCapPrice)) && Number(p.chaseCapPrice) > 0;
      const hasTrailPx = p.trailArmPrice != null && Number.isFinite(Number(p.trailArmPrice)) && Number(p.trailArmPrice) > 0;
      const hasDipPx = p.dipLimitPrice != null && Number.isFinite(Number(p.dipLimitPrice)) && Number(p.dipLimitPrice) > 0;
      const hasNetRR = p.netRR != null && Number.isFinite(Number(p.netRR)) && Number(p.netRR) > 0;
      const chaseTag = p.needsPullback
        ? ` | Pullback ≤ Rs. ${round(p.ltp * 0.985, 1)}`
        : (hasChaseCap ? ` | Chase ≤ Rs. ${p.chaseCapPrice}` : '');
      const trailPxTag = hasTrailPx ? ` | Trail Rs. ${p.trailArmPrice}` : '';
      const rrTag = hasNetRR
        ? ` | Net R:R ${round(p.netRR, 2)}:1${p.needsPullback ? ' (⚠️ Pullback Needed)' : ''}`
        : '';
      const m = p.math || null;
      const mathLine = m
        ? `\n• 📐 OOS EV: <b>+${m.evDipPct}%</b> Dip / <b>+${m.evMktPct}%</b> Mkt | BE ${m.breakEvenWrPct}% | K/4 ${m.quarterKellyPct}%–${m.quarterKellyDipPct}%`
        : '';
      const tp1Tag = m?.h3TpPrice ? ` | TP1 ${m.h3TpPrice}` : '';
      const dipLine = hasDipPx
        ? `\n• 🎯 Dip Limit: <b>≤ Rs. ${p.dipLimitPrice}</b> (-1.5%, ${m?.dipCalibratedWrPct ?? 79.2}% WR, ~53% fill)`
        : '';
      const k1L = computeRiskKittaDisplay(p.ltp, p.slPrice, 100000, sizingExp);
      const k5L = computeRiskKittaDisplay(p.ltp, p.slPrice, 500000, sizingExp);
      const sizingLine = k1L !== '—'
        ? ` | ${isCashGate ? 'If Open:' : (sizingExp < 1 ? 'Sizing (1% risk, 0.5x):' : 'Sizing (1% risk):')} 1L:${k1L} 5L:${k5L}`
        : '';
      const wrDisp = Number(p.winRatePct) >= 85 && p.priority === 1
        ? `<b>${round(p.winRatePct, 1)}% pat</b> • 63.8% OOS`
        : `<b>${round(p.winRatePct, 1)}% WR</b>`;
      const freshTag = p.fundamentalFreshness?.isStale
        ? `\n• ⚠️ <i>Stale: ${escapeHtml(p.fundamentalFreshness.label)}</i>`
        : '';
      const sq = p.sqliteFund || null;
      const dm = p.deepMetrics || null;
      const fundBits = [];
      if (sq?.eps != null) fundBits.push(`EPS ${round(sq.eps, 1)}`);
      if (sq?.bookValue != null) fundBits.push(`BV ${round(sq.bookValue, 0)}`);
      if (sq?.roe != null) fundBits.push(`ROE ${round(sq.roe, 1)}%`);
      const effNpl = dm?.npl ?? sq?.npl;
      const effCar = dm?.car ?? sq?.car;
      if (effNpl != null) fundBits.push(`NPL ${round(effNpl, 2)}%`);
      if (effCar != null) fundBits.push(`CAR ${round(effCar, 1)}%`);
      if (dm?.cdRatio != null) fundBits.push(`CD ${round(dm.cdRatio, 1)}%`);
      if (dm?.debtToEquity != null) fundBits.push(`D/E ${round(dm.debtToEquity, 2)}x`);
      if (dm?.interestCoverage != null) fundBits.push(`IntCov ${round(dm.interestCoverage, 1)}x`);
      const fundQLabel = dm?.fiscalQuarter || sq?.fiscalQuarter || 'Q-Report';
      let healthTag = '';
      if (p.fundamentalHealth) {
        const fh = p.fundamentalHealth;
        const ratioStr = fundBits.length > 0 ? ` (${fundBits.join(' • ')})` : '';
        if (fh.status === 'FAIL') {
          healthTag = `\n• 🔴 <b>VETO (${escapeHtml(fundQLabel)}):</b> ${escapeHtml((fh.vetoes || []).concat(fh.warnings || []).join('; '))}${escapeHtml(ratioStr)}`;
        } else if (fh.status === 'CAUTION') {
          healthTag = `\n• ⚠️ ${escapeHtml(fundQLabel)} CAUTION:${escapeHtml(ratioStr)} — ${escapeHtml((fh.warnings || []).join('; '))}`;
        } else if (fundBits.length > 0) {
          healthTag = `\n• 📊 ${escapeHtml(fundQLabel)} PASS: ${escapeHtml(fundBits.join(' • '))}`;
        }
      } else if (fundBits.length > 0) {
        healthTag = `\n• 📊 ${escapeHtml(fundQLabel)}: ${escapeHtml(fundBits.join(' • '))}`;
      }
      const deepUrl = `https://drabyashree-nepse-hub.onrender.com/?stock=${encodeURIComponent(p.symbol)}&tab=overview`;
      lines.push(
        `<b>#${idx + 1} <a href="${deepUrl}"><code>$${escapeHtml(p.symbol)}</code></a></b> (${escapeHtml(p.sector)})${hydroTag}${vetoHeaderTag}`,
        `• ${escapeHtml(p.engineLabel)} (${wrDisp}${ssdTag}${churnTag}${buyersTag})${conf}`,
        `• <b>${planLabel}:</b> Rs. ${p.ltp}${chaseTag} | SL ${p.slPrice}${tp1Tag}${trailPxTag} | TP ${p.tpPrice}${rrTag}${mathLine}${dipLine}${sizingLine}${freshTag}${healthTag}`,
        ``
      );
    });
    if (Array.isArray(selection?.sectorOverlaps) && selection.sectorOverlaps.length > 0) {
      const ovText = selection.sectorOverlaps.map((o) => `${o.count} picks in ${escapeHtml(o.sector)}`).join(', ');
      lines.push(`ℹ️ <b>Sector Overlap:</b> ${ovText} (<i>info only — no hard cap</i>)`);
    }
  }

  if (Array.isArray(selection?.fundamentalVetoes) && selection.fundamentalVetoes.length > 0) {
    const inferCat = (v) => {
      if (v.category) return v.category;
      const msg = (v.reasons || []).join(' ').toLowerCase();
      if (msg.includes('churn')) return 'CHURN';
      if (msg.includes('lock-in') || msg.includes('lockin')) return 'LOCKIN';
      return 'FUNDAMENTAL';
    };
    const fundList = selection.fundamentalVetoes.filter((v) => inferCat(v) === 'FUNDAMENTAL');
    const lockList = selection.fundamentalVetoes.filter((v) => inferCat(v) === 'LOCKIN');
    const churnList = selection.fundamentalVetoes.filter((v) => inferCat(v) === 'CHURN');

    if (fundList.length > 0) {
      const vetoStr = fundList
        .slice(0, 4)
        .map((v) => `<code>$${escapeHtml(v.symbol)}</code> [FUNDAMENTAL VETO]${v.reasons?.length ? ` (${escapeHtml(v.reasons[0])})` : ''}`)
        .join(', ');
      lines.push(`🚫 <b>Vetoed (Fundamental Risk):</b> ${vetoStr}`);
    }
    if (lockList.length > 0) {
      const lockStr = lockList
        .slice(0, 4)
        .map((v) => `<code>$${escapeHtml(v.symbol)}</code> [LOCK-IN VETO]${v.reasons?.length ? ` (${escapeHtml(v.reasons[0])})` : ''}`)
        .join(', ');
      lines.push(`🔒 <b>Vetoed (Lock-In Cliff):</b> ${lockStr}`);
    }
    if (churnList.length > 0) {
      const churnStr = churnList
        .slice(0, 4)
        .map((v) => `<code>$${escapeHtml(v.symbol)}</code>${v.reasons?.length ? ` (${escapeHtml(v.reasons[0])})` : ''}`)
        .join(', ');
      lines.push(`🔄 <b>Held Back (Churn ≥35% — re-qualifies if &lt;35%):</b> ${churnStr}`);
    }
  }

  if (Array.isArray(selection?.tierBSsd85) && selection.tierBSsd85.length > 0) {
    const tbList = selection.tierBSsd85.slice(0, 4).map(
      (s) => `<code>$${escapeHtml(s.symbol)}</code> (${round(s.ssd?.ssdPct, 1)}%)`
    );
    const tbHeader = fg && fg.exposure === 0
      ? `🟡 <b>#8 Tier-B S_SD ≥ 85% · Churn &lt;35% (STANDBY — Cash Gate 0%):</b>`
      : `⚡ <b>#8 Tier-B S_SD ≥ 85% · Churn &lt;35% (70.8% 4Y WR):</b>`;
    lines.push(`${tbHeader} ${tbList.join(', ')}`);
  }

  if (Array.isArray(selection?.cleanSsdTop5) && selection.cleanSsdTop5.length > 0) {
    const ssdLine = selection.cleanSsdTop5.map(
      (r) => `<code>$${escapeHtml(r.symbol)}</code> ${round(r.ssdPct, 1)}% (Cap ≤ ${round(r.tradePlan?.gapCapPrice, 1)})`
    );
    lines.push(`🚀 <b>#9 Clean S_SD 20d (Excl. AVOID • +1.8% Cap, 20d Hold):</b> ${ssdLine.join(' • ')}`);
  } else if (Array.isArray(selection?.standbySsdTop5) && selection.standbySsdTop5.length > 0) {
    const sbLine = selection.standbySsdTop5.map((r) => `<code>$${escapeHtml(r.symbol)}</code>`);
    lines.push(`🟡 <b>#9 Clean S_SD (STANDBY — Needs RISK-ON 100%):</b> ${sbLine.join(', ')}`);
  }

  if (selection?.lowCapSpotlight) {
    const lc = selection.lowCapSpotlight;
    const microBadge = lc.isMicroFloat ? ' ⚡[≤10L Float]' : '';
    const tp1 = lc.ticket?.tp1Price ?? lc.ticket?.tpPrice;
    lines.push(
      `──────────────────────────`,
      `💎 <b>Low-Cap Operator Coil Spotlight (≤ Rs. 2,000 • 66.7% WR):</b>`,
      `• <b><code>$${escapeHtml(lc.symbol)}</code></b> (${escapeHtml(lc.sector)}) @ <b>Rs. ${lc.ltp}</b>${microBadge} | 15D Top3 +${lc.imb15Pct ?? lc.imb10Pct}% | SL ${lc.ticket.slPrice} / 50% @ ${tp1}`
    );
  }

  const scorecardLine = formatLiveScorecardTelegramLine(selection?.liveScorecard);
  lines.push(
    `──────────────────────────`,
    ...(scorecardLine ? [scorecardLine] : []),
    hasLegacyStacks
      ? `<i>P1: ${selection?.counts?.p1Dot || 0} | P2: ${selection?.counts?.p2TwoPillar || 0} | P3: ${selection?.counts?.p3SixStage || 0} • Post T+2 Lockup</i>`
      : `<i>#5 Dots: ${selection?.counts?.p1Dot || 0} | #8 Tier-B S_SD: ${selection?.counts?.tierBSsd85 || 0} | #9 Clean S_SD: ${selection?.counts?.cleanSsd || 0} • T+2 Lockup</i>`
  );
  return lines.join('\n');
}

/**
 * Runs and dispatches the single unified 3-Tier EOD Telegram alert once per session.
 */
export async function dispatchUnifiedEodStrategy({
  db = null,
  targetDate = null,
  chatId = null,
  dryRun = false,
  force = false,
  skipDeepFundamentals = false,
  sendMessage = null,
} = {}) {
  let activeDb = db;
  if (!activeDb) {
    try {
      const mod = await import('../db/ledgerStore.js');
      activeDb = mod.db;
    } catch (_) {}
  }
  if (!activeDb) return { dispatched: false, reason: 'db_unavailable' };

  // BUG-TG3 & BUG-TG13: Use lightweight canonical pure-equity breadth instead of running full legacy Two-Pillar scan and discarding its picks
  const canonicalBreadth = computeCanonicalSessionBreadth(activeDb, targetDate);
  const effectiveDate = canonicalBreadth?.sessionDate || targetDate;

  if (!dryRun && !force && !chatId && effectiveDate) {
    if (hasUnifiedEodDispatchedForDate(effectiveDate)) {
      return { dispatched: false, reason: 'already_dispatched', sessionDate: effectiveDate };
    }
    if (inFlightUnifiedEodDate === effectiveDate) {
      return { dispatched: false, reason: 'in_flight', sessionDate: effectiveDate };
    }
    inFlightUnifiedEodDate = effectiveDate;
  }

  try {
    let syncedIndexSeries = null;
    try {
      const idxSync = await syncNepseIndexSeries({
        targetDate: effectiveDate,
        persist: !dryRun,
      });
      if (Array.isArray(idxSync?.series) && idxSync.series.length > 0) {
        syncedIndexSeries = idxSync.series;
      }
    } catch (idxErr) {
      console.warn('[UnifiedEod] Live NEPSE index sync warning:', idxErr?.message || idxErr);
    }

    let dotSnapshot = null;
    try {
      const { getEmpiricalDotsSnapshotWithFallback } = await import('./empiricalDotsService.mjs');
      dotSnapshot = getEmpiricalDotsSnapshotWithFallback({ db: activeDb, forceRefresh: true });
      if (dotSnapshot && Array.isArray(dotSnapshot.topSignals) && activeDb) {
        const stmt = activeDb.prepare(`SELECT fiscal_quarter FROM scrip_fundamentals WHERE UPPER(symbol) = ? LIMIT 1`);
        const lockinMap = getPromoterLockinMap();
        const refDt = dotSnapshot.asOfDate || effectiveDate;
        // Sort & filter eligibility BEFORE slicing top 6 so deep quarterly reports always cover actual ranked picks
        const p1Shortlist = dotSnapshot.topSignals
          .filter((sig) => (sig.convictionTier === 'A+' || sig.convictionTier === 'A')
            && (sig.ssd?.ssdPct == null || Number(sig.ssd.ssdPct) >= 70)
            && !isInLockinCliff(String(sig.symbol || '').toUpperCase().trim(), refDt, lockinMap))
          .sort((a, b) =>
            Number(b.historicalWinRatePct || 0) - Number(a.historicalWinRatePct || 0)
            || Number(b.ssd?.ssdPct || 0) - Number(a.ssd?.ssdPct || 0)
            || Number(b.dotScore || 0) - Number(a.dotScore || 0))
          .slice(0, 6);
        // Fill any remaining deep-fetch slots with #8 Tier-B S_SD >= 85% candidates
        if (p1Shortlist.length < 6) {
          const usedSyms = new Set(p1Shortlist.map((s) => String(s.symbol || '').toUpperCase()));
          const tierBPool = dotSnapshot.topSignals
            .filter((sig) => sig.stance === 'BUY_SETUP' && Number(sig.ssd?.ssdPct || 0) >= 85
              && !usedSyms.has(String(sig.symbol || '').toUpperCase())
              && !isInLockinCliff(String(sig.symbol || '').toUpperCase().trim(), refDt, lockinMap));
          for (const tb of tierBPool) {
            if (p1Shortlist.length >= 6) break;
            p1Shortlist.push(tb);
          }
        }
        const deepMap = new Map();
        if (!skipDeepFundamentals && p1Shortlist.length > 0) {
          const deepRes = await Promise.allSettled(
            p1Shortlist.map((sig) => fetchDeepCompanyQuarterlyReport(sig.symbol, { timeoutMs: 4500 }))
          );
          for (let k = 0; k < p1Shortlist.length; k++) {
            const val = deepRes[k].status === 'fulfilled' ? deepRes[k].value : null;
            if (val) {
              deepMap.set(String(p1Shortlist[k].symbol).toUpperCase(), val);
              upsertQuarterlyHistoryRow(activeDb, p1Shortlist[k].symbol, val);
            }
          }
        }
        for (const sig of dotSnapshot.topSignals) {
          if (!sig?.symbol) continue;
          const symKey = String(sig.symbol).toUpperCase();
          const deep = deepMap.get(symKey);
          if (deep) {
            sig.fiscalQuarter = deep.fiscalQuarter || sig.fiscalQuarter;
            sig.fundamentalFreshness = evaluateFundamentalFreshness(deep.fiscalQuarter, dotSnapshot.asOfDate);
            sig.fundamentalHealth = deep.healthGate || evaluateFundamentalHealthGate(deep);
            sig.deepMetrics = deep;
            continue;
          }
          if (!sig.fundamentalFreshness) {
            try {
              const row = stmt.get(symKey);
              if (row?.fiscal_quarter) {
                sig.fundamentalFreshness = evaluateFundamentalFreshness(row.fiscal_quarter, dotSnapshot.asOfDate);
              }
            } catch (_) {}
          }
        }
      }
    } catch (_) {}

    let sendFn = sendMessage;
    if (!sendFn && !dryRun) {
      const { sendTelegramMessage } = await import('../telegramNotifier.mjs');
      sendFn = sendTelegramMessage;
    }

    const outlook = computeDynamicNepseOutlook({
      db: activeDb,
      targetDate: effectiveDate,
      breadth: canonicalBreadth || null,
      indexSeries: syncedIndexSeries,
    });
    const cleanBreadthOnlyScan = canonicalBreadth
      ? {
          sessionDate: effectiveDate,
          marketBreadth: canonicalBreadth,
          pillar1BearBounce: [],
          pillar2AllWeatherLeaders: [],
        }
      : null;
    const openSlots = computeOpenSlotSummary(activeDb, dotSnapshot?.fastGate || null);
    const selection = buildUnifiedEodSelection({
      db: activeDb,
      dotSnapshot,
      twoPillarScan: cleanBreadthOnlyScan,
      sixStageScan: null,
      lowCapScan: null,
      outlook,
      openSlots,
    });
    selection.expectedSessionDate = targetDate || latestTradingSession(new Date(), true);
    try {
      selection.alphaSniper = selectAlphaSniperPicks(activeDb, { ignoreCooldown: Boolean(chatId || dryRun) });
    } catch (asErr) {
      console.warn('[UnifiedEod] Alpha Sniper P0 evaluation notice:', asErr?.message || asErr);
    }
    try {
      selection.fiveGateDesk = scanStrictFiveGateDesk(activeDb, { targetDate: effectiveDate || null, limit: 3 });
    } catch (fgErr) {
      console.warn('[UnifiedEod] Strict 5-Gate Desk evaluation notice:', fgErr?.message || fgErr);
    }
    try {
      selection.liveScorecard = computeLiveSignalScorecard(activeDb, { maxSignals: 250 });
    } catch (scErr) {
      console.warn('[UnifiedEod] Live scorecard computation notice:', scErr?.message || scErr);
    }
    const html = formatUnifiedEodTelegramHtml(selection);

    if (dryRun) {
      return { dispatched: false, dryRun: true, selection, html };
    }

    const res = await sendFn(html, chatId ? { chatId } : {});
    if (res?.success && !chatId && effectiveDate) {
      markUnifiedEodDispatchedForDate(effectiveDate, {
        picks: selection.picks.map((p) => p.symbol),
        alphaSniperPick: selection.alphaSniper?.primaryPick?.symbol || null,
      });
      if (selection.alphaSniper?.primaryPick) {
        recordAlphaSniperDispatch(activeDb, selection.alphaSniper);
      }
      try {
        stepH8PaperTrack(activeDb, { dotSnapshot });
      } catch (h8Err) {
        console.warn('[UnifiedEod] H8 paper-only forward step notice:', h8Err?.message || h8Err);
      }
    }
    return {
      dispatched: Boolean(res?.success),
      sessionDate: selection.sessionDate,
      picksCount: selection.picks.length,
      telegramResult: res,
    };
  } finally {
    if (inFlightUnifiedEodDate === effectiveDate) {
      inFlightUnifiedEodDate = null;
    }
  }
}
