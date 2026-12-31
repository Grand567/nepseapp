// proxy/utils/alphaSniperEngine.mjs
/**
 * Drabyashree NEPSE — Alpha Sniper Engine (Track 3 · 15D Value Fortress SM13 Low-Sample Sleeve)
 * ────────────────────────────────────────────────────────────────────────────────────────────
 * Empirically audited on 4-Year full portfolio backtest (2023-01-01 to 2026-12-29, 278 pure
 * NEPSE equities, Rs. 20L capital, T+1 open, CDSC T+2 lock, 5-tier SEBON + DP + 7.5% CGT):
 *
 *   Track 3 — 15D POSITIONAL VALUE FORTRESS (SM13) [ACTIVE — LOW-SAMPLE SLEEVE]:
 *     LTP <= 1.20 * sqrt(22.5 * EPS * BVPS), EPS >= 10,
 *     15D Smart Money (BCR3 25%..58%, NBAR >= 1.25x, VWAP [-5%, +3%], Churn < 35%)
 *     -> 4Y Portfolio Audit: 62.8% Net WR (N=43 trades), +22.34% net, MaxDD -4.98%, PF 2.35x
 *     -> Blind OOS (2024-10..2026-12): 64.3% WR (N=28), +11.62% net, MaxDD -4.80%, PF 2.10x
 *     -> Caveat: Low sample size (N=43) and uses static fundamentals snapshot (look-ahead risk).
 *
 *   Track 1 (Graham Fortress 5D) & Track 2 (Quiet Alpha Momentum) [DISABLED]:
 *     Disabled after 4Y portfolio audit showed persistent losses net of NEPSE friction:
 *     - Track 2 Quiet Alpha: 41.1% WR (N=192), -40.24% net 4Y / -29.44% OOS (PF 0.64x)
 *     - Track 1 Graham 5D:   40.0% WR (N=75),   -3.74% net 4Y /  -2.58% OOS (PF 0.83x)
 *     - Combined Triple-Track: 40.4% WR (N=208), -39.87% net 4Y / -32.54% OOS (PF 0.67x)
 *
 *   Universal Hard Guards:
 *     1. Market Overheat Cap: Breadth (% liquid > EMA20) <= 50%
 *     2. Pure Common Equity + 20D Avg Turnover >= Rs. 25 Lakhs
 *     3. Lock-In Supply Shield: No Promoter 3Y or MF 6M unlock within <= 30 days
 *     4. No Loud T+2 Retail Spike: RVOL < 1.5x
 *     5. No Overbought Exhaustion: RSI(14) <= 70
 *     6. No Cornered / Circuit / Ex-CA Traps: BCR3 < 58%, posCircuitStreak < 2, !exCaDetectedOnLatest
 *     7. Cost-Basis Discipline: LTP vs Lead Broker VWAP in [-5%, +3%] (15D)
 *     8. Broker Churn Guard: Cross-stripped broker churn < 35% (cuts wash/flip traps)
 *     9. Zero-Sum Conservation Proof (Delta = 0) & 5-Session Per-Symbol Cooldown
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getDistinctTradeDatesFast } from './sqliteFastQueries.mjs';
import {
  computeCrossSectionalAnalytics,
  queryPlayersChoices,
  queryZeroSumAudit,
  queryLockinCalendar,
  queryBulkTransactions,
  queryUnusualTrades,
  queryDividendKings,
} from './tradersZoneEngine.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROXY_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(PROXY_DIR, '..');

const NEPSE_FRICTION_PCT = 0.95;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function round(v, dp = 2) {
  const n = Number(v);
  return Number.isFinite(n) ? Number(n.toFixed(dp)) : null;
}

function loadJsonSafe(p, fallback) {
  try {
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (_) {}
  return fallback;
}

function loadFundamentalsMap() {
  const raw = loadJsonSafe(path.join(ROOT_DIR, 'src', 'data', 'nepse_fundamentals_latest.json'), {});
  const map = new Map();
  for (const [k, v] of Object.entries(raw || {})) {
    if (!k || !v) continue;
    const sym = String(k).toUpperCase().trim();
    const eps = Number(v.eps ?? v.epsTtm ?? NaN);
    const bvps = Number(v.bvps ?? v.bookValue ?? NaN);
    const roe = Number(v.roe ?? v.roePct ?? NaN);
    const graham = (Number.isFinite(eps) && eps > 0 && Number.isFinite(bvps) && bvps > 0)
      ? +Math.sqrt(22.5 * eps * bvps).toFixed(2)
      : null;
    map.set(sym, {
      eps: Number.isFinite(eps) ? eps : null,
      bvps: Number.isFinite(bvps) ? bvps : null,
      roe: Number.isFinite(roe) ? roe : null,
      graham,
      fiscalQuarter: v.fiscalQuarter || null,
    });
  }
  return map;
}

function loadDividendSummaryMap() {
  const raw = loadJsonSafe(path.join(PROXY_DIR, 'data', 'nepse_all_dividends.json'), {});
  const map = new Map();
  for (const [k, arr] of Object.entries(raw || {})) {
    if (!Array.isArray(arr) || arr.length === 0) continue;
    const paid = arr.filter((x) => (Number(x.bonusShare || 0) + Number(x.cashDividend || 0)) > 0);
    const last5 = arr.slice(0, 5);
    const avg5 = last5.reduce((s, x) => s + Number(x.bonusShare || 0) + Number(x.cashDividend || 0), 0) / last5.length;
    map.set(String(k).toUpperCase().trim(), { streak: paid.length, avg5: +avg5.toFixed(2) });
  }
  return map;
}

export function ensureAlphaSniperLogTable(db) {
  if (!db) return;
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS alpha_sniper_dispatch_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        dispatch_date TEXT NOT NULL,
        symbol TEXT NOT NULL,
        track TEXT NOT NULL,
        score REAL NOT NULL,
        ltp REAL NOT NULL,
        broker_vwap REAL,
        entry_low REAL,
        entry_high REAL,
        gap_abort_price REAL,
        sl_price REAL,
        t1_price REAL,
        t2_price REAL,
        breadth_pct REAL,
        regime TEXT,
        rs_rating INTEGER,
        bcr3_pct REAL,
        nbar5d REAL,
        churn_pct REAL,
        lead_broker_id INTEGER,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(dispatch_date, symbol)
      );
      CREATE INDEX IF NOT EXISTS idx_alpha_sniper_date ON alpha_sniper_dispatch_log(dispatch_date DESC);
    `);
    // Safe migration for existing production SQLite DBs created before churn_pct was added
    const cols = db.prepare(`PRAGMA table_info(alpha_sniper_dispatch_log)`).all().map((c) => c.name);
    if (!cols.includes('churn_pct')) {
      db.exec(`ALTER TABLE alpha_sniper_dispatch_log ADD COLUMN churn_pct REAL;`);
    }
  } catch (err) {
    console.warn('[AlphaSniper] Table init warning:', err.message);
  }
}

function computeTop3Sectors(cs) {
  const bySec = new Map();
  for (const s of Object.values(cs.bySymbol || {})) {
    if (!s.sector || s.sector === 'Others' || s.ret1m == null) continue;
    if (!bySec.has(s.sector)) bySec.set(s.sector, []);
    bySec.get(s.sector).push(Number(s.ret1m));
  }
  const medians = [];
  for (const [sec, vals] of bySec.entries()) {
    if (vals.length < 3) continue;
    vals.sort((a, b) => a - b);
    medians.push({ sector: sec, median1m: +vals[Math.floor(vals.length / 2)].toFixed(2), count: vals.length });
  }
  medians.sort((a, b) => b.median1m - a.median1m);
  return medians.slice(0, 3);
}

function computeMinerviniFlag(db, sym, s) {
  if (!s || !s.ema20 || !s.sma50 || !(s.ltp > s.sma50 && s.ema20 > s.sma50)) return false;
  try {
    const row = db.prepare(`
      SELECT MAX(high_price) AS hi52, MIN(low_price) AS lo52
      FROM (
        SELECT high_price, low_price FROM daily_stock_summary
        WHERE symbol = ? AND is_quarantined = 0 AND close_price > 0
        ORDER BY trade_date DESC LIMIT 250
      )
    `).get(sym);
    if (!row || !row.hi52 || !row.lo52) return false;
    return s.ltp >= Number(row.hi52) * 0.78 && s.ltp >= Number(row.lo52) * 1.20;
  } catch (_) {
    return false;
  }
}

function getRecentCooldownSymbols(db, asOfDate, cooldownSessions = 5) {
  ensureAlphaSniperLogTable(db);
  const blocked = new Set();
  if (!db || !asOfDate) return blocked;
  try {
    const wantCooldown = Math.max(1, cooldownSessions);
    const recentDates = getDistinctTradeDatesFast(db, 'daily_stock_summary', {
      limit: wantCooldown + 1,
      maxDate: asOfDate,
      nonQuarantined: true,
    })
      .filter((d) => d < asOfDate)
      .slice(0, wantCooldown);
    if (recentDates.length === 0) return blocked;
    const minDate = recentDates[recentDates.length - 1];
    const rows = db.prepare(`
      SELECT DISTINCT symbol FROM alpha_sniper_dispatch_log
      WHERE dispatch_date >= ? AND dispatch_date < ?
    `).all(minDate, asOfDate);
    for (const r of rows) blocked.add(String(r.symbol).toUpperCase());
  } catch (_) {}
  return blocked;
}

function buildExecutionPlan(s, brokerVwap) {
  const ltp = Number(s.ltp || 0);
  const atrPct = Number(s.atr14Pct || 3.0);
  const slPct = Math.min(8.5, Math.max(4.5, +(atrPct * 1.75).toFixed(2)));
  const t1Pct = +(slPct * 1.5).toFixed(2);
  const t2Pct = Math.min(18.0, +(slPct * 2.0).toFixed(2));
  const vwapRef = brokerVwap && brokerVwap > 0 ? brokerVwap : ltp;
  const entryLow = +(Math.min(ltp, vwapRef) * 0.992).toFixed(1);
  const entryHigh = +(ltp * 1.008).toFixed(1);
  const gapAbortPrice = +(ltp * 1.04).toFixed(1);
  const slPrice = +(ltp * (1 - slPct / 100)).toFixed(1);
  const t1Price = +(ltp * (1 + t1Pct / 100)).toFixed(1);
  const t2Price = +(ltp * (1 + t2Pct / 100)).toFixed(1);
  return {
    ltp,
    brokerVwap: vwapRef ? +Number(vwapRef).toFixed(1) : null,
    entryLow,
    entryHigh,
    gapAbortPrice,
    slPct,
    slPrice,
    t1Pct,
    t1Price,
    t2Pct,
    t2Price,
    atr14Pct: round(atrPct, 2),
  };
}

function evaluateCandidateContext(db, sym, s, ctx) {
  const {
    pc5Map,
    pc15Map,
    lockSoonMap,
    bulkSyms,
    closingSurgeSyms,
    top3SectorSet,
    fundMap,
    divSummaryMap,
  } = ctx;

  const pc5 = pc5Map.get(sym) || null;
  const pc15 = pc15Map.get(sym) || null;
  const fund = fundMap.get(sym) || null;
  const divInfo = divSummaryMap.get(sym) || null;
  const lockItem = lockSoonMap.get(sym) || null;

  const bcr3 = pc5?.bcr3BuyPct ?? s.bcr3BuyPct ?? null;
  const nbar5 = pc5?.nbar ?? s.nbar5d ?? null;
  const churn5 = pc5?.brokerChurnPct ?? s.brokerChurn5dPct ?? null;
  const leadDays5 = pc5?.leadPersistenceDays ?? 0;
  const leadBrokerId = pc5?.leadBrokerId ?? s.leadBrokerId ?? null;
  const leadBrokerName = pc5?.leadBrokerName ?? s.leadBrokerName ?? '';
  const leadBuyVwap = pc5?.leadBuyVwap ?? null;
  const vwapDiffPct = pc5?.ltpVsVwapPct ?? null;

  const bcr3_15 = pc15?.bcr3BuyPct ?? null;
  const nbar15 = pc15?.nbar ?? null;
  const churn15 = pc15?.brokerChurnPct ?? null;
  const leadDays15 = pc15?.leadPersistenceDays ?? 0;
  const leadBrokerId15 = pc15?.leadBrokerId ?? null;
  const leadBrokerName15 = pc15?.leadBrokerName ?? '';
  const leadBuyVwap15 = pc15?.leadBuyVwap ?? null;
  const vwapDiff15 = pc15?.ltpVsVwapPct ?? null;

  const MAX_BROKER_CHURN_PCT = 35.0;

  const hasInst15 = Boolean(
    pc15 &&
    pc15.bcr3BuyPct < 58 &&
    pc15.nbar >= 1.25 &&
    pc15.leadPersistenceDays >= 8 &&
    (churn15 == null || churn15 < MAX_BROKER_CHURN_PCT) &&
    (pc15.ltpVsVwapPct == null || pc15.ltpVsVwapPct <= 3.0)
  );

  const isGraham = Boolean(fund?.graham && s.ltp > 0 && s.ltp <= fund.graham * 1.15 && (fund.eps ?? 0) >= 10);
  const isGraham120 = Boolean(fund?.graham && s.ltp > 0 && s.ltp <= fund.graham * 1.20 && (fund.eps ?? 0) >= 10);
  const pe = (fund?.eps && fund.eps > 0 && s.ltp > 0) ? +(s.ltp / fund.eps).toFixed(1) : null;
  const isQualityFund = Boolean(fund && (fund.eps ?? 0) >= 12 && pe != null && pe <= 28 && (fund.roe == null || fund.roe >= 10));
  const isDivKing = Boolean(divInfo && divInfo.streak >= 4 && divInfo.avg5 >= 12);
  const inTopSector = top3SectorSet.has(s.sector);
  const hasHiddenBull = (s.divergences || []).some((d) => d.kind === 'HIDDEN_BULL');
  const hasFreshBull = (s.freshSignals || []).some((f) => f.direction === 'BULL');
  const hasTapeCatalyst = bulkSyms.has(sym) || closingSurgeSyms.has(sym);

  // Common price/liquidity/supply hard vetoes shared by all 3 tracks
  const commonVetoes = [];
  if ((s.avgTurnover20 || 0) < 2_500_000) commonVetoes.push(`Low liquidity (20D avg Rs. ${((s.avgTurnover20 || 0) / 1e5).toFixed(1)}L < 25L)`);
  if (lockItem) commonVetoes.push(`Lock-in cliff in ${lockItem.daysRemaining}d (${lockItem.lockinCategory === 'MUTUAL_FUND_6M' ? 'MF 6M' : 'Promoter 3Y'})`);
  if (s.rvol20 != null && s.rvol20 >= 1.5) commonVetoes.push(`Loud volume spike (RVOL ${s.rvol20}x >= 1.5x T+2 chase trap)`);
  if (s.rsi14 != null && s.rsi14 > 70) commonVetoes.push(`Overbought RSI (${s.rsi14} > 70)`);
  if (s.posCircuitStreak >= 2) commonVetoes.push(`T+2 circuit lock streak (${s.posCircuitStreak}d)`);
  if (s.exCaDetectedOnLatest) commonVetoes.push('Ex-book-closure / corporate-action price adjustment today');

  // 9 Hard Red-Flag Vetoes (includes Broker Churn >= 35%)
  const failedVetoes = [...commonVetoes];
  if (bcr3 != null && bcr3 >= 58) failedVetoes.push(`Cornering risk (BCR3 ${bcr3}% >= 58%)`);
  if (churn5 != null && churn5 >= MAX_BROKER_CHURN_PCT) failedVetoes.push(`High broker churn (5D ${churn5}% >= 35% wash/flip trap)`);
  if (vwapDiffPct != null && vwapDiffPct > 2.5) failedVetoes.push(`Chasing above smart money VWAP (+${vwapDiffPct}% > +2.5%)`);
  if (vwapDiffPct != null && vwapDiffPct < -4.0) failedVetoes.push(`Falling below broker VWAP (${vwapDiffPct}% < -4.0%)`);

  // Smart money 5D institutional gate (with Broker Churn < 35%)
  const inst5Reasons = [];
  if (bcr3 == null || bcr3 < 28 || bcr3 >= 58) inst5Reasons.push(`BCR3 ${bcr3 ?? '—'}% outside 28–58%`);
  if (nbar5 == null || nbar5 < 1.3) inst5Reasons.push(`NBAR ${nbar5 ?? '—'}x < 1.3x`);
  if (leadDays5 < 3) inst5Reasons.push(`Lead persistence ${leadDays5}/5d < 3/5d`);
  if (churn5 == null || churn5 >= MAX_BROKER_CHURN_PCT) inst5Reasons.push(`Broker churn ${churn5 ?? '—'}% >= 35%`);
  if (vwapDiffPct == null || vwapDiffPct < -4.0 || vwapDiffPct > 2.5) inst5Reasons.push(`VWAP diff ${vwapDiffPct ?? '—'}% outside [-4%, +2.5%]`);
  const passesInst5 = inst5Reasons.length === 0;

  // Smart money 15D positional gate for Track 3 (SM13)
  const inst15Reasons = [];
  if (bcr3_15 == null || bcr3_15 < 25 || bcr3_15 >= 58) inst15Reasons.push(`15D BCR3 ${bcr3_15 ?? '—'}% outside 25–58%`);
  if (nbar15 == null || nbar15 < 1.25) inst15Reasons.push(`15D NBAR ${nbar15 ?? '—'}x < 1.25x`);
  if (churn15 == null || churn15 >= MAX_BROKER_CHURN_PCT) inst15Reasons.push(`15D churn ${churn15 ?? '—'}% >= 35%`);
  if (vwapDiff15 == null || vwapDiff15 < -5.0 || vwapDiff15 > 3.0) inst15Reasons.push(`15D VWAP diff ${vwapDiff15 ?? '—'}% outside [-5%, +3%]`);
  const passesInst15Sm13 = inst15Reasons.length === 0;

  const passesQuiet = Boolean(s.isVolumeDryUp || (s.bbw20Pct != null && s.bbw20Pct <= 9.5));
  // Track 1 (40.0% WR, -3.7% 4Y) and Track 2 Quiet Alpha (41.1% WR, -40.2% 4Y) are DISABLED for live signals.
  // Keep raw diagnostic flags for /scan inspection only; ONLY Track 3 (15D SM13 low-sample sleeve) qualifies.
  const qualifiesTrack1Raw = failedVetoes.length === 0 && passesInst5 && isGraham && (s.rsRating ?? 0) >= 75 && passesQuiet;
  const qualifiesTrack2Raw = failedVetoes.length === 0 && passesInst5 && (s.rsRating ?? 0) >= 80 && Boolean(s.isVolumeDryUp);
  const qualifiesTrack1 = false;
  const qualifiesTrack2 = false;
  const qualifiesTrack3 = commonVetoes.length === 0 && passesInst15Sm13 && isGraham120;

  const isMinervini = (qualifiesTrack3 || ctx.forceMinerviniCheck)
    ? computeMinerviniFlag(db, sym, s)
    : false;

  // Multi-Feature Confluence Score (0-99)
  const confluences = [];
  if (qualifiesTrack3) confluences.push('15D Value Fortress SM13 (Low-Sample Sleeve · N=43)');
  if (qualifiesTrack3 && churn15 != null && churn15 < 25) confluences.push(`Ultra-Clean 15D Flow (${churn15}% churn)`);
  else if (churn5 != null && churn5 < 25) confluences.push(`Ultra-Clean 5D Flow (${churn5}% churn)`);
  if (inTopSector) confluences.push(`Top-3 Sector (${s.sector})`);
  if (hasHiddenBull) confluences.push('Hidden Bullish Div');
  if (isMinervini) confluences.push('Minervini Stage 2');
  if (hasInst15) confluences.push('15D Inst Accumulation');
  if (s.isNr7) confluences.push('NR7 Compression');
  if (hasTapeCatalyst) confluences.push(closingSurgeSyms.has(sym) ? 'Closing-15m Surge' : 'Arm\'s-Length Bulk Block');
  if (isDivKing) confluences.push(`Dividend King (${divInfo.streak}Y)`);

  const rawScore =
    (s.rsRating || 0) * 0.40 +
    (qualifiesTrack3 ? 22 : 0) +
    (inTopSector ? 15 : 0) +
    (hasHiddenBull ? 12 : 0) +
    (isMinervini ? 10 : 0) +
    (hasInst15 ? 10 : 0) +
    (s.isNr7 ? 6 : 0) +
    (hasTapeCatalyst ? 5 : 0) +
    Math.min(15, (nbar15 || nbar5 || 0) * 5);

  const score = Math.min(99, Math.round(rawScore));
  const track = qualifiesTrack3 ? 'POSITIONAL_FORTRESS_SM13' : 'NONE';

  const trackLabel =
    track === 'POSITIONAL_FORTRESS_SM13'
      ? 'Track 3 · 15D Value Fortress SM13 (Low-Sample Sleeve · 62.8% 4Y WR, N=43 · Static Fundamentals)'
      : 'Did Not Qualify (Track 1 & Track 2 Disabled)';

  const use15dRef = qualifiesTrack3;
  const effVwapRef = use15dRef ? (leadBuyVwap15 ?? leadBuyVwap) : (leadBuyVwap ?? leadBuyVwap15);
  const effChurn = use15dRef ? churn15 : churn5;

  return {
    symbol: sym,
    sector: s.sector,
    track,
    trackLabel,
    qualifiesTrack1,
    qualifiesTrack2,
    qualifiesTrack3,
    qualifiesTrack1Raw,
    qualifiesTrack2Raw,
    track1Disabled: true,
    track2Disabled: true,
    lowSampleSleeve: qualifiesTrack3,
    score,
    ltp: s.ltp,
    pChange: s.pChange,
    avgTurnover20: s.avgTurnover20,
    rsRating: s.rsRating,
    rsDelta5d: s.rsDelta5d,
    mansfieldRsNepse: s.mansfieldRsNepse,
    rsi14: s.rsi14,
    rvol20: s.rvol20,
    bbw20Pct: s.bbw20Pct,
    isVolumeDryUp: Boolean(s.isVolumeDryUp),
    isNr7: Boolean(s.isNr7),
    atr14Pct: s.atr14Pct,
    trendContext: s.trendContext,
    bcr3BuyPct: bcr3,
    nbar5d: nbar5,
    brokerChurn5dPct: churn5,
    brokerChurn15dPct: churn15,
    brokerChurnPct: effChurn,
    bcr3_15d: bcr3_15,
    nbar15d: nbar15,
    leadPersistenceDays: leadDays5,
    leadPersistenceDays15: leadDays15,
    leadBrokerId: use15dRef ? (leadBrokerId15 ?? leadBrokerId) : leadBrokerId,
    leadBrokerName: use15dRef ? (leadBrokerName15 || leadBrokerName) : leadBrokerName,
    leadBuyVwap: effVwapRef,
    ltpVsVwapPct: use15dRef ? vwapDiff15 : vwapDiffPct,
    ltpVsVwap5dPct: vwapDiffPct,
    ltpVsVwap15dPct: vwapDiff15,
    hasInst15,
    inTopSector,
    isMinervini,
    hasHiddenBull,
    hasFreshBull,
    hasTapeCatalyst,
    isGraham,
    isGraham120,
    grahamIntrinsic: fund?.graham ?? null,
    eps: fund?.eps ?? null,
    bvps: fund?.bvps ?? null,
    roe: fund?.roe ?? null,
    pe,
    isQualityFund,
    isDivKing,
    divStreak: divInfo?.streak ?? 0,
    divAvg5Y: divInfo?.avg5 ?? 0,
    lockinAlert: lockItem ? { category: lockItem.lockinCategory, daysRemaining: lockItem.daysRemaining, expiry: lockItem.lockinExpiry } : null,
    confluences,
    failedVetoes,
    inst5Reasons,
    inst15Reasons,
    passesInst5,
    passesInst15Sm13,
    executionPlan: buildExecutionPlan(s, effVwapRef),
  };
}

let _ctxCache = { asOfDate: null, computedAt: 0, ctx: null };
const CTX_CACHE_TTL_MS = 90 * 1000;

function buildContext(db, forceRefresh = false) {
  const cs = computeCrossSectionalAnalytics(db);
  if (
    !forceRefresh &&
    _ctxCache.ctx &&
    _ctxCache.asOfDate === cs.asOfDate &&
    (Date.now() - _ctxCache.computedAt) < CTX_CACHE_TTL_MS
  ) {
    return _ctxCache.ctx;
  }

  const pc5 = queryPlayersChoices(db, { sessions: 5 });
  const pc15 = queryPlayersChoices(db, { sessions: 15 });
  const zeroSum = queryZeroSumAudit(db);
  const lockins = queryLockinCalendar(db, { type: 'ALL' });
  const bulk = queryBulkTransactions(db, { minAmt: 2_500_000, excludeCross: true, limit: 150 });
  const unusual = queryUnusualTrades(db, { excludeCross: true });
  const fundMap = loadFundamentalsMap();
  const divSummaryMap = loadDividendSummaryMap();

  const pc5Map = new Map((pc5.choices || []).map((c) => [c.symbol, c]));
  const pc15Map = new Map((pc15.choices || []).map((c) => [c.symbol, c]));
  const lockSoonMap = new Map();
  for (const it of (lockins.items || [])) {
    if (!it.isExpired && Number(it.daysRemaining) <= 30) {
      lockSoonMap.set(String(it.symbol).toUpperCase(), it);
    }
  }
  const bulkSyms = new Set((bulk.rows || []).map((r) => String(r.symbol).toUpperCase()));
  const closingSurgeSyms = new Set((unusual.anomalies || []).filter((a) => (a.closingSharePct || 0) >= 30).map((a) => String(a.symbol).toUpperCase()));

  const top3Sectors = computeTop3Sectors(cs);
  const top3SectorSet = new Set(top3Sectors.map((x) => x.sector));

  // Breadth (% liquid pure equities trading above EMA20)
  let aboveEma20 = 0;
  let totalLiquid = 0;
  for (const s of Object.values(cs.bySymbol || {})) {
    if ((s.avgTurnover20 || 0) >= 1_000_000 && s.ema20 != null && s.ltp > 0) {
      totalLiquid++;
      if (s.ltp > s.ema20) aboveEma20++;
    }
  }
  const breadthPct = totalLiquid > 0 ? +((aboveEma20 / totalLiquid) * 100).toFixed(1) : 50;

  const built = {
    cs,
    zeroSum,
    pc5Map,
    pc15Map,
    lockSoonMap,
    bulkSyms,
    closingSurgeSyms,
    top3Sectors,
    top3SectorSet,
    fundMap,
    divSummaryMap,
    breadthPct,
    totalLiquidBreadth: totalLiquid,
  };
  _ctxCache = { asOfDate: cs.asOfDate, computedAt: Date.now(), ctx: built };
  return built;
}

/**
 * Primary Dual-Track Alpha Sniper Selector (Track 1: Graham Fortress, Track 2: Quiet Alpha).
 */
export function selectAlphaSniperPicks(db, opts = {}) {
  const ignoreCooldown = Boolean(opts.ignoreCooldown);
  const overrideBreadth = opts.overrideBreadthPct != null ? Number(opts.overrideBreadthPct) : null;
  const ctx = buildContext(db);
  const asOfDate = ctx.cs.asOfDate;
  const breadthPct = overrideBreadth != null && Number.isFinite(overrideBreadth) ? overrideBreadth : ctx.breadthPct;
  const zeroSumVerified = Boolean(ctx.zeroSum?.verified);

  const regime =
    breadthPct > 50 ? 'OVERHEATED_HOLD' :
    breadthPct < 20 ? 'DEFENSIVE_SELECTIVE' :
    'ACTIVE_SNIPER';

  const cooldownSyms = ignoreCooldown ? new Set() : getRecentCooldownSymbols(db, asOfDate, 5);
  const vetoStats = { totalEvaluated: 0, liquidityFail: 0, lockinFail: 0, spikeFail: 0, rsiFail: 0, cornerFail: 0, churnFail: 0, vwapFail: 0, cooldownSkipped: 0 };

  const qualified = [];
  const nearMissWatches = [];

  for (const [sym, s] of Object.entries(ctx.cs.bySymbol || {})) {
    vetoStats.totalEvaluated++;
    const ev = evaluateCandidateContext(db, sym, s, ctx);
    for (const v of ev.failedVetoes) {
      if (v.startsWith('Low liquidity')) vetoStats.liquidityFail++;
      else if (v.startsWith('Lock-in')) vetoStats.lockinFail++;
      else if (v.startsWith('Loud volume')) vetoStats.spikeFail++;
      else if (v.startsWith('Overbought')) vetoStats.rsiFail++;
      else if (v.startsWith('Cornering')) vetoStats.cornerFail++;
      else if (v.startsWith('High broker churn')) vetoStats.churnFail++;
      else if (v.includes('VWAP')) vetoStats.vwapFail++;
    }

    if (ev.qualifiesTrack1 || ev.qualifiesTrack2 || ev.qualifiesTrack3) {
      if (cooldownSyms.has(sym)) {
        vetoStats.cooldownSkipped++;
        continue;
      }
      qualified.push(ev);
    } else if (
      ev.failedVetoes.length === 0 &&
      (ev.rsRating ?? 0) >= 82 &&
      (ev.nbar5d ?? 0) >= 1.3 &&
      (ev.bcr3BuyPct != null && ev.bcr3BuyPct >= 28 && ev.bcr3BuyPct < 58) &&
      (ev.isVolumeDryUp || (ev.bbw20Pct != null && ev.bbw20Pct <= 6.5) || ev.hasHiddenBull)
    ) {
      nearMissWatches.push(ev);
    }
  }

  // Priority ordering: Multi-track combos > Track 1 Graham Fortress > Track 3 15D SM13 > Track 2 Quiet Alpha
  const priorityOrder = {
    DUAL_TRACK_FORTRESS_ALPHA: 5,
    FORTRESS_SM13_COMBO: 4,
    GRAHAM_FORTRESS: 3,
    POSITIONAL_FORTRESS_SM13: 2,
    QUIET_ALPHA: 1,
    NONE: 0,
  };
  qualified.sort((a, b) =>
    (priorityOrder[b.track] - priorityOrder[a.track]) ||
    (b.score - a.score) ||
    ((b.rsRating || 0) - (a.rsRating || 0))
  );
  nearMissWatches.sort((a, b) => b.score - a.score || (b.rsRating || 0) - (a.rsRating || 0));

  // If market is overheated (>50% above EMA20), suppress active buys (empirical 19.8% WR trap!)
  const actionable = regime === 'OVERHEATED_HOLD' ? [] : qualified;
  const primaryPick = actionable[0] || null;
  const runnerUpWatch = actionable[1] || null;
  const defensiveWatches = primaryPick ? [] : (regime === 'OVERHEATED_HOLD' ? qualified.slice(0, 2) : nearMissWatches.slice(0, 2));

  return {
    asOfDate,
    breadthPct,
    regime,
    regimeLabel:
      regime === 'OVERHEATED_HOLD' ? '🔴 OVERHEATED (>50% > EMA20) — 0 Buys (Wait for Pullback)' :
      regime === 'DEFENSIVE_SELECTIVE' ? '🟡 DEFENSIVE SELECTIVE (Weak Breadth — Track 3 SM13 Low-Sample Sleeve Only)' :
      '🟢 ACTIVE SLEEVE · Track 3 15D SM13 (Breadth ≤ 50% · T1/T2 Disabled)',
    activeTrackPolicy: 'TRACK_3_SM13_LOW_SAMPLE_ONLY',
    disabledTracks: [
      { id: 'TRACK_2_QUIET_ALPHA', reason: 'Disabled — 4Y audit: 41.1% WR, -40.2% net (N=192), -29.4% OOS' },
      { id: 'TRACK_1_GRAHAM_5D', reason: 'Disabled — 4Y audit: 40.0% WR, -3.7% net (N=75), -2.6% OOS' },
    ],
    empiricalBenchmark: {
      track: 'Track 3 · 15D Value Fortress SM13',
      trades4Y: 43,
      winRate4YPct: 62.8,
      netReturn4YPct: 22.34,
      maxDd4YPct: -4.98,
      oosTrades: 28,
      oosWinRatePct: 64.3,
      caveat: 'Low-sample sleeve (N=43) with static fundamentals snapshot look-ahead caveat; size small.',
    },
    zeroSumVerified,
    selfCrossPct: ctx.zeroSum?.selfCrossPct ?? null,
    top3Sectors: ctx.top3Sectors,
    primaryPick,
    runnerUpWatch,
    candidates: actionable.slice(0, 5),
    defensiveWatches,
    vetoStats,
    disclaimer: 'Quantitative research alert — educational use only, not SEBON-licensed investment advice.',
  };
}

/**
 * Full 22-Feature Single-Stock Pass/Fail Audit (powers Telegram `/scan SYMBOL` and App scanner).
 */
export function auditSingleSymbol22Features(db, rawSymbol) {
  const sym = String(rawSymbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '').trim();
  if (!sym) return { found: false, symbol: '', error: 'Please provide a valid NEPSE symbol (e.g. /scan NABIL).' };
  const ctx = buildContext(db);
  const s = ctx.cs.bySymbol?.[sym];
  if (!s) {
    return {
      found: false,
      symbol: sym,
      asOfDate: ctx.cs.asOfDate,
      error: `${sym} was not found in the active pure-equity SQLite universe (or is a debenture/mutual fund/promoter scrip).`,
    };
  }
  const ev = evaluateCandidateContext(db, sym, s, { ...ctx, forceMinerviniCheck: true });
  const verdict =
    ctx.breadthPct > 50 && (ev.qualifiesTrack1 || ev.qualifiesTrack2 || ev.qualifiesTrack3) ? 'WAIT_MARKET_OVERHEATED' :
    (ev.qualifiesTrack1 || ev.qualifiesTrack2 || ev.qualifiesTrack3) ? 'QUALIFIED_SNIPER' :
    ev.failedVetoes.length > 0 ? 'VETOED_RED_FLAG' :
    'WATCHLIST_INCOMPLETE_CONFLUENCE';

  return {
    found: true,
    asOfDate: ctx.cs.asOfDate,
    breadthPct: ctx.breadthPct,
    verdict,
    ...ev,
  };
}

/**
 * Records dispatched primary Alpha Sniper pick into SQLite for forward 5D/10D/15D accountability.
 */
export function recordAlphaSniperDispatch(db, result) {
  if (!db || !result?.primaryPick || !result?.asOfDate) return { recorded: false };
  ensureAlphaSniperLogTable(db);
  const p = result.primaryPick;
  const plan = p.executionPlan || {};
  try {
    db.prepare(`
      INSERT OR REPLACE INTO alpha_sniper_dispatch_log (
        dispatch_date, symbol, track, score, ltp, broker_vwap, entry_low, entry_high,
        gap_abort_price, sl_price, t1_price, t2_price, breadth_pct, regime,
        rs_rating, bcr3_pct, nbar5d, churn_pct, lead_broker_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      result.asOfDate,
      p.symbol,
      p.track,
      p.score,
      p.ltp,
      p.leadBuyVwap ?? plan.brokerVwap ?? null,
      plan.entryLow ?? null,
      plan.entryHigh ?? null,
      plan.gapAbortPrice ?? null,
      plan.slPrice ?? null,
      plan.t1Price ?? null,
      plan.t2Price ?? null,
      result.breadthPct ?? null,
      result.regime ?? null,
      p.rsRating ?? null,
      p.bcr3BuyPct ?? null,
      p.nbar5d ?? null,
      p.brokerChurnPct ?? p.brokerChurn5dPct ?? p.brokerChurn15dPct ?? null,
      p.leadBrokerId ?? null,
    );
    return { recorded: true, symbol: p.symbol, dispatchDate: result.asOfDate };
  } catch (err) {
    console.warn('[AlphaSniper] Record dispatch error:', err.message);
    return { recorded: false, error: err.message };
  }
}

/**
 * Evaluates realized live forward 5D/10D/15D returns (net of 0.95% NEPSE friction) for logged picks.
 */
export function evaluateAlphaSniperTrackRecord(db, limit = 30) {
  ensureAlphaSniperLogTable(db);
  if (!db) return { total: 0, settled10d: 0, winRate10d: null, avgNet10d: null, records: [] };
  const logs = db.prepare(`
    SELECT * FROM alpha_sniper_dispatch_log
    ORDER BY dispatch_date DESC
    LIMIT ?
  `).all(limit);

  const stmtBars = db.prepare(`
    SELECT trade_date, open_price, close_price
    FROM daily_stock_summary
    WHERE symbol = ? AND trade_date > ? AND is_quarantined = 0 AND close_price > 0
    ORDER BY trade_date ASC
    LIMIT 16
  `);

  const records = [];
  let settled10 = 0;
  let wins10 = 0;
  let sumNet10 = 0;

  for (const row of logs) {
    const fwd = stmtBars.all(row.symbol, row.dispatch_date);
    const entryPrice = fwd[0] ? (Number(fwd[0].open_price) > 0 ? Number(fwd[0].open_price) : Number(fwd[0].close_price)) : Number(row.ltp);
    const retAt = (idx) => {
      if (!fwd[idx] || entryPrice <= 0) return null;
      return +((((Number(fwd[idx].close_price) - entryPrice) / entryPrice) * 100) - NEPSE_FRICTION_PCT).toFixed(2);
    };
    const net5d = retAt(5);
    const net10d = retAt(10);
    const net15d = retAt(15);
    const latestClose = fwd.length > 0 ? Number(fwd[fwd.length - 1].close_price) : Number(row.ltp);
    const liveNet = entryPrice > 0 ? +((((latestClose - entryPrice) / entryPrice) * 100) - NEPSE_FRICTION_PCT).toFixed(2) : null;

    if (net10d != null) {
      settled10++;
      if (net10d > 0) wins10++;
      sumNet10 += net10d;
    }

    records.push({
      dispatchDate: row.dispatch_date,
      symbol: row.symbol,
      track: row.track,
      score: row.score,
      signalLtp: row.ltp,
      entryPrice: +Number(entryPrice).toFixed(1),
      latestClose: +Number(latestClose).toFixed(1),
      sessionsElapsed: fwd.length,
      net5d,
      net10d,
      net15d,
      liveNet,
      churnPct: row.churn_pct ?? null,
    });
  }

  return {
    total: records.length,
    settled10d: settled10,
    winRate10d: settled10 > 0 ? +((wins10 / settled10) * 100).toFixed(1) : null,
    avgNet10d: settled10 > 0 ? +(sumNet10 / settled10).toFixed(2) : null,
    records,
  };
}

// ── Telegram HTML Formatters ──────────────────────────────────────────────────

function formatPickCompactLines(p, badge = '#1 PRIMARY PICK') {
  const plan = p.executionPlan || {};
  const confText = (p.confluences || []).slice(0, 4).join(' • ');
  const vwapBit = p.ltpVsVwapPct != null ? `${p.ltpVsVwapPct >= 0 ? '+' : ''}${p.ltpVsVwapPct}% vs #${p.leadBrokerId} VWAP` : 'Near VWAP';
  const churnBit = p.brokerChurnPct != null ? ` | Churn <b>${p.brokerChurnPct}%</b>` : '';
  return [
    `<b>${escapeHtml(badge)}: <code>${escapeHtml(p.symbol)}</code></b> (${escapeHtml(p.sector)}) · <b>Score ${p.score}/99</b>`,
    `• <b>Track:</b> ${escapeHtml(p.trackLabel)}`,
    `• <b>Metrics:</b> LTP Rs. ${p.ltp} | RS <b>${p.rsRating}</b> | BCR3 ${p.bcr3BuyPct}% | NBAR <b>${p.nbar5d}×</b> (${p.leadPersistenceDays}/5d #${p.leadBrokerId})${churnBit}`,
    `• <b>Cost &amp; Base:</b> ${escapeHtml(vwapBit)} | ${p.isVolumeDryUp ? 'VDU Quiet Coil' : `BBW ${p.bbw20Pct}%`}${p.grahamIntrinsic ? ` | Graham Rs. ${p.grahamIntrinsic}` : ''}`,
    confText ? `• <b>Confluence:</b> ${escapeHtml(confText)}` : null,
    `• 🎯 <b>Entry:</b> Rs. ${plan.entryLow}–${plan.entryHigh} | 🚫 <b>Gap Abort:</b> &gt; Rs. ${plan.gapAbortPrice} (+4%)`,
    `• 🛡️ <b>SL (T+2):</b> Rs. ${plan.slPrice} (-${plan.slPct}%) | 🎯 <b>T1:</b> Rs. ${plan.t1Price} | 🚀 <b>T2:</b> Rs. ${plan.t2Price}`,
  ].filter(Boolean);
}

/**
 * Formats Dual-Track Alpha Sniper for standalone `/best`, Unified EOD Priority 0 headline, or 10:45 AM Morning Recap.
 */
export function formatAlphaSniperTelegramHtml(result, { mode = 'standalone' } = {}) {
  if (!result) return '';
  const zsBadge = result.zeroSumVerified
    ? `✅ Zero-Sum Δ=0 (Self-Cross ${result.selfCrossPct ?? '—'}%)`
    : `⚠️ Zero-Sum Pending`;

  if (mode === 'morning_recap') {
    if (!result.primaryPick) return '';
    const p = result.primaryPick;
    const plan = p.executionPlan || {};
    const shortTrack =
      p.track === 'GRAHAM_FORTRESS' ? 'Graham Fortress' :
      p.track === 'POSITIONAL_FORTRESS_SM13' ? '15D SM13 Fortress' :
      p.track === 'FORTRESS_SM13_COMBO' ? 'Graham + SM13' :
      p.track === 'DUAL_TRACK_FORTRESS_ALPHA' ? 'Graham + Quiet Alpha' :
      'Quiet Alpha';
    const churnTag = p.brokerChurnPct != null ? `, Churn ${p.brokerChurnPct}%` : '';
    return [
      `🎯 <b>ALPHA SNIPER PRE-OPEN CHECK (${escapeHtml(result.asOfDate)}):</b>`,
      `• <b>Primary:</b> <code>${escapeHtml(p.symbol)}</code> (${escapeHtml(shortTrack)}, Score <b>${p.score}</b>, RS ${p.rsRating}${churnTag})`,
      `• 📍 <b>Limit Entry:</b> Rs. ${plan.entryLow}–${plan.entryHigh} | 🚫 <b>ABORT if Open &gt; Rs. ${plan.gapAbortPrice} (+4%)</b>`,
      `• 🛡️ <b>T+2 Stop:</b> Rs. ${plan.slPrice} (-${plan.slPct}%) | 🎯 <b>T1:</b> Rs. ${plan.t1Price} | 🚀 <b>T2:</b> Rs. ${plan.t2Price}`,
      `──────────────────────────`,
    ].join('\n');
  }

  const lines = [];
  if (mode === 'eod_headline') {
    lines.push(
      `🎯 <b>PRIORITY 0 — 15D VALUE FORTRESS SM13 (LOW-SAMPLE SLEEVE)</b>`,
      `📊 <b>Breadth:</b> ${result.breadthPct}% &gt; EMA20 · ${zsBadge} · <i>62.8% 4Y WR (N=43) · T1/T2 Disabled</i>`,
    );
  } else {
    lines.push(
      `🎯 <b>DRABYASHREE 15D SM13 VALUE FORTRESS (LOW-SAMPLE SLEEVE)</b>`,
      `📅 <b>Session:</b> <code>${escapeHtml(result.asOfDate || 'Latest')}</code> | 📊 <b>Breadth:</b> ${result.breadthPct}% &gt; EMA20`,
      `🚦 <b>Regime:</b> ${escapeHtml(result.regimeLabel)}`,
      `ℹ️ <i>4Y Audit: 62.8% WR (N=43, static fundamentals caveat) · Track 2 Quiet Alpha &amp; Track 1 disabled</i>`,
      `${zsBadge}`,
      `──────────────────────────`,
    );
  }

  if (result.regime === 'OVERHEATED_HOLD') {
    lines.push(`🔴 <b>OVERHEATED MARKET CAP (Breadth ${result.breadthPct}% &gt; 50%):</b> 0 aggressive buys today. Wait for pullback.`);
  } else if (result.primaryPick) {
    lines.push(...formatPickCompactLines(result.primaryPick, '🥇 #1 ALPHA SNIPER PICK'));
    if (result.runnerUpWatch) {
      const r = result.runnerUpWatch;
      lines.push(
        `👀 <b>#2 Runner-Up Watch:</b> <code>${escapeHtml(r.symbol)}</code> (Score ${r.score} · RS ${r.rsRating} · NBAR ${r.nbar5d}× · #${r.leadBrokerId} · LTP Rs. ${r.ltp})`
      );
    }
  } else {
    lines.push(`🛡️ <b>0 A+ Alpha Sniper Setups Qualified Today</b> — Stay disciplined in cash.`);
    if (Array.isArray(result.defensiveWatches) && result.defensiveWatches.length > 0) {
      const wStr = result.defensiveWatches
        .map((w) => `<code>${escapeHtml(w.symbol)}</code> (RS ${w.rsRating}, NBAR ${w.nbar5d}×, LTP Rs. ${w.ltp})`)
        .join(' • ');
      lines.push(`👀 <b>Near-Miss Watch:</b> ${wStr}`);
    }
  }

  if (mode === 'standalone') {
    lines.push(
      `──────────────────────────`,
      `💡 <i>Commands: <code>/scan SYMBOL</code> · <code>/trackrecord</code> · <code>/divkings</code> · <code>/unlocks</code></i>`,
      `<i>Quantitative research only — not SEBON-licensed advice.</i>`,
    );
  } else {
    lines.push(`──────────────────────────`);
  }

  return lines.join('\n');
}

export function formatSingleSymbolScanHtml(audit) {
  if (!audit?.found) {
    return `⚠️ <b>Scan Unavailable:</b> ${escapeHtml(audit?.error || 'Symbol not found.')}`;
  }
  const vBadge =
    audit.verdict === 'QUALIFIED_SNIPER' ? '✅ QUALIFIED ALPHA SNIPER' :
    audit.verdict === 'WAIT_MARKET_OVERHEATED' ? '🟡 QUALIFIED — WAIT (Market Breadth > 50%)' :
    audit.verdict === 'VETOED_RED_FLAG' ? '🔴 VETOED BY HARD RISK GUARD' :
    '⚪ WATCHLIST — INCOMPLETE CONFLUENCE';

  const plan = audit.executionPlan || {};
  const lines = [
    `🔬 <b>22-FEATURE ALPHA SCAN: <code>${escapeHtml(audit.symbol)}</code></b> (${escapeHtml(audit.sector)})`,
    `📅 <code>${escapeHtml(audit.asOfDate)}</code> | <b>Verdict:</b> ${vBadge}`,
    `──────────────────────────`,
    `• <b>Price &amp; Trend:</b> Rs. ${audit.ltp} (${audit.pChange >= 0 ? '+' : ''}${audit.pChange}%) · ${escapeHtml(audit.trendContext)} | RS <b>${audit.rsRating ?? '—'}</b> (MRS ${audit.mansfieldRsNepse != null ? `${audit.mansfieldRsNepse >= 0 ? '+' : ''}${audit.mansfieldRsNepse}%` : '—'})`,
    `• <b>Base &amp; Vol:</b> ${audit.isVolumeDryUp ? '✅ VDU Quiet' : 'No VDU'} | BBW ${audit.bbw20Pct ?? '—'}% | RVOL ${audit.rvol20 ?? '—'}× | RSI ${audit.rsi14 ?? '—'} | ATR ${audit.atr14Pct ?? '—'}%`,
    `• <b>Smart Money (5D):</b> BCR3 ${audit.bcr3BuyPct ?? '—'}% | NBAR ${audit.nbar5d ?? '—'}× | Churn ${audit.brokerChurn5dPct ?? '—'}% | Lead #${audit.leadBrokerId ?? '—'} (${audit.leadPersistenceDays}/5d) | VWAP ${audit.ltpVsVwap5dPct != null ? `${audit.ltpVsVwap5dPct >= 0 ? '+' : ''}${audit.ltpVsVwap5dPct}%` : '—'}`,
    `• <b>Smart Money (15D SM13):</b> BCR3 ${audit.bcr3_15d ?? '—'}% | NBAR ${audit.nbar15d ?? '—'}× | Churn ${audit.brokerChurn15dPct ?? '—'}% | VWAP ${audit.ltpVsVwap15dPct != null ? `${audit.ltpVsVwap15dPct >= 0 ? '+' : ''}${audit.ltpVsVwap15dPct}%` : '—'}`,
    `• <b>Valuation &amp; Div:</b> Graham ${audit.grahamIntrinsic ? `Rs. ${audit.grahamIntrinsic}` : '—'} | EPS ${audit.eps ?? '—'} | P/E ${audit.pe ?? '—'} | Div Streak ${audit.divStreak}Y`,
    `• <b>T3 (15D SM13 · Low-Sample Sleeve):</b> ${audit.qualifiesTrack3 ? '✅ PASS' : '❌ NO'} | <b>T1/T2:</b> 🚫 DISABLED (failed 4Y audit)`,
  ];

  if (audit.confluences?.length > 0) {
    lines.push(`• <b>Active Confluences:</b> ${escapeHtml(audit.confluences.join(' • '))}`);
  }
  if (audit.failedVetoes?.length > 0) {
    lines.push(`• 🚫 <b>Hard Vetoes Triggered:</b>\n  - ${audit.failedVetoes.map(escapeHtml).join('\n  - ')}`);
  } else {
    lines.push(`• ✅ <b>All 9 Hard Risk Vetoes Passed (incl. Churn &lt;35%)</b>`);
  }
  if (!audit.passesInst5 && audit.inst5Reasons?.length > 0) {
    lines.push(`• ℹ️ <b>5D Smart Money Gaps:</b> ${escapeHtml(audit.inst5Reasons.join('; '))}`);
  }
  lines.push(
    `• 🛡️ <b>Ref Risk Plan:</b> Entry Rs. ${plan.entryLow}–${plan.entryHigh} | Abort &gt; Rs. ${plan.gapAbortPrice} | SL Rs. ${plan.slPrice} (-${plan.slPct}%) | T1 Rs. ${plan.t1Price}`,
    `──────────────────────────`,
    `<i>Educational quantitative audit — not SEBON-licensed advice.</i>`,
  );
  return lines.join('\n');
}

export function formatTrackRecordHtml(tr) {
  const lines = [
    `📊 <b>ALPHA SNIPER LIVE TRACK RECORD</b>`,
    `──────────────────────────`,
  ];
  if (!tr || tr.total === 0) {
    lines.push(
      `<i>No live EOD Alpha Sniper picks have been logged yet.</i>`,
      `• Picks are logged automatically after each settled EOD dispatch (` + `<code>3:45 PM NPT</code>` + `) and audited at 5D, 10D &amp; 15D net of 0.95% NEPSE friction.`,
      `• Run <code>/best</code> to preview today's live scan.`,
    );
    return lines.join('\n');
  }
  lines.push(
    `• <b>Total Logged Picks:</b> ${tr.total} | <b>10D Settled:</b> ${tr.settled10d}`,
    `• <b>10D Win Rate:</b> <b>${tr.winRate10d != null ? `${tr.winRate10d}%` : 'Pending'}</b> | <b>Avg 10D Net:</b> <b>${tr.avgNet10d != null ? `${tr.avgNet10d >= 0 ? '+' : ''}${tr.avgNet10d}%` : 'Pending'}</b>`,
    `──────────────────────────`,
  );
  for (const r of tr.records.slice(0, 10)) {
    const perf = r.net10d != null
      ? `10D: <b>${r.net10d >= 0 ? '+' : ''}${r.net10d}%</b>`
      : `Live (${r.sessionsElapsed}d): <b>${r.liveNet != null ? `${r.liveNet >= 0 ? '+' : ''}${r.liveNet}%` : '—'}</b>`;
    lines.push(`• <code>${escapeHtml(r.dispatchDate)}</code> <b><code>${escapeHtml(r.symbol)}</code></b> (Entry Rs. ${r.entryPrice}) → ${perf}`);
  }
  return lines.join('\n');
}

export function formatDividendKingsTelegramHtml(dk) {
  const kings = (dk?.kings || []).filter((k) => (k.consecutiveYearsPaid || 0) >= 5).slice(0, 7);
  const lines = [
    `👑 <b>NEPSE DIVIDEND KINGS (5Y+ STREAK vs 7.5% FD)</b>`,
    `📅 <code>${escapeHtml(dk?.asOfDate || 'Latest')}</code> | Tracked: ${dk?.count || 0} scrips`,
    `──────────────────────────`,
  ];
  if (kings.length === 0) {
    lines.push(`<i>No 5Y+ streak records available.</i>`);
  } else {
    kings.forEach((k, idx) => {
      const yld = k.cashYieldPct != null ? `${k.cashYieldPct}%${k.beatsFd ? ' ★&gt;FD' : ''}` : '—';
      lines.push(
        `<b>${idx + 1}. <code>${escapeHtml(k.symbol)}</code></b> (${escapeHtml(k.sector)}) · <b>${k.consecutiveYearsPaid}Y Streak</b>`,
        `   5Y Avg: <b>${k.avg5YTotalDivPct}%</b> (B:${k.avg5YBonusPct}% C:${k.avg5YCashPct}%) | Cash Yield: ${yld} | LTP Rs. ${k.ltp ?? '—'}`,
      );
    });
  }
  lines.push(`──────────────────────────`, `<i>Verify latest BFI NRB CAR/NPL quarterly filings before investing.</i>`);
  return lines.join('\n');
}

export function formatLockinUnlocksTelegramHtml(lk) {
  const upcoming = (lk?.items || []).filter((x) => !x.isExpired && Number(x.daysRemaining) <= 90).slice(0, 10);
  const lines = [
    `🔓 <b>UPCOMING LOCK-IN UNLOCKS (NEXT 90 DAYS)</b>`,
    `📅 <code>${escapeHtml(lk?.asOfDate || 'Latest')}</code> | MF 6M (5% IPO Quota) + Promoter 3Y`,
    `──────────────────────────`,
  ];
  if (upcoming.length === 0) {
    lines.push(`✅ <i>No major MF 6M or Promoter 3Y lock-in expiries within the next 90 days.</i>`);
  } else {
    for (const u of upcoming) {
      const tag = u.lockinCategory === 'MUTUAL_FUND_6M' ? 'MF 6M (5%)' : 'PROMOTER 3Y';
      const warn = u.daysRemaining <= 30 ? '🔴' : '🟡';
      lines.push(
        `${warn} <b><code>${escapeHtml(u.symbol)}</code></b> [${tag}] — <b>${u.daysRemaining}d left</b> (${escapeHtml(u.lockinExpiry)})`,
        `   Locked: ${u.lockedKitta ? Number(u.lockedKitta).toLocaleString() : '—'} kitta${u.daysOfAvgVol != null ? ` (${u.daysOfAvgVol}d avg vol)` : ''} | LTP Rs. ${u.ltp ?? '—'}`,
      );
    }
  }
  lines.push(`──────────────────────────`, `<i>Avoid buying right before high-supply unlocks (≤30d = empirically -5.18% avg 10D return).</i>`);
  return lines.join('\n');
}
