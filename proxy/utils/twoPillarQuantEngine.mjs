// proxy/utils/twoPillarQuantEngine.mjs
/**
 * ═══════════════════════════════════════════════════════════════════════════
 * DRAVYASHREE TWO-PILLAR MATHEMATICAL QUANT ENGINE (v2.0)
 * ───────────────────────────────────────────────────────────────────────────
 * Walk-forward verified across 53 broker sessions & 250 OHLCV sessions
 * (post T+2 settlement unlock, net of 0.8% statutory fees & 5% CGT):
 *
 *   • Pillar 1 v2 — Bear-Bounce Panic Sniper (84.4% WR, PF 5.49):
 *       Fires ONLY on 2-day broad market panic (< 38% advancers both days)
 *       for oversold stocks (RSI < 40, BB %B <= 0.20) with 1D Broker Skew >= +5%,
 *       15D No-Wash Retention >= 38%, and 20D Avg Turnover >= Rs. 20 Lakhs.
 *       Ticket: TP +3.8% | Ratchet Arm +2.6% -> Lock +1.2% | SL -4.0% | Max 10D
 *       Capped at top 3 stocks to avoid panic-day correlation overload.
 *
 *   • Pillar 2 v2 — All-Weather RS Leaders (75.9% WR, PF 2.80):
 *       Active in ALL regimes (BEAR / SIDEWAYS / BULL) for relative-strength
 *       leaders (Close > 20-EMA > 50-EMA, 20D RS Alpha >= +6%, DownBeta <= 0.55,
 *       RSI 48-68, within <= 4% of 20-EMA, 15D Retention >= 38%, 15D Skew >= +5%,
 *       20D Avg Turnover >= Rs. 40 Lakhs).
 *       Ticket: TP +6.0% | Ratchet Arm +3.2% -> Lock +1.2% | SL -4.5% | Max 12D
 * ═══════════════════════════════════════════════════════════════════════════
 */

import {
  isNonEquityTicker,
  isInPromoterLockinCliff,
  getSchemaFilterClauses,
  resolveCanonicalSector,
} from './flowchartV3Engine.mjs';
import { getDistinctTradeDatesFast } from './sqliteFastQueries.mjs';

export const SUPPRESSED_LEGACY_STRATEGIES = new Set(['EARLY_IGNITION_3D']);

export function isSuppressedLegacyStrategy(payload = {}) {
  if (!payload || typeof payload !== 'object') return false;
  const candidates = [
    payload.strategy,
    payload.signalType,
    payload.signal_type,
    payload.type,
    payload.strategyType,
  ];
  return candidates.some((v) => SUPPRESSED_LEGACY_STRATEGIES.has(String(v || '').toUpperCase().trim()));
}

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

function computeIndicators(series, mktMedChgMap) {
  const n = series.length;
  const closes = series.map((r) => Number(r.close_price || 0));
  const turns = series.map((r) => Number(r.total_turnover || 0));

  const ema20 = new Array(n).fill(null);
  const ema50 = new Array(n).fill(null);
  const turn20 = new Array(n).fill(null);
  const rsi14 = new Array(n).fill(null);
  const pctB = new Array(n).fill(null);

  if (n >= 20) {
    let s20 = 0;
    let ts = 0;
    for (let i = 0; i < 20; i++) {
      s20 += closes[i];
      ts += turns[i];
    }
    ema20[19] = s20 / 20;
    turn20[19] = ts / 20;
    for (let i = 20; i < n; i++) {
      ema20[i] = closes[i] * (2 / 21) + ema20[i - 1] * (19 / 21);
      ts += turns[i] - turns[i - 20];
      turn20[i] = ts / 20;
    }
    for (let i = 19; i < n; i++) {
      let mean = 0;
      for (let j = i - 19; j <= i; j++) mean += closes[j];
      mean /= 20;
      let sq = 0;
      for (let j = i - 19; j <= i; j++) sq += (closes[j] - mean) ** 2;
      const sd = Math.sqrt(sq / 20);
      pctB[i] = sd > 0 ? (closes[i] - (mean - 2 * sd)) / (4 * sd) : 0.5;
    }
  }

  if (n >= 50) {
    let s50 = 0;
    for (let i = 0; i < 50; i++) s50 += closes[i];
    ema50[49] = s50 / 50;
    for (let i = 50; i < n; i++) {
      ema50[i] = closes[i] * (2 / 51) + ema50[i - 1] * (49 / 51);
    }
  }

  if (n > 14) {
    let g = 0;
    let l = 0;
    for (let i = 1; i <= 14; i++) {
      const d = closes[i] - closes[i - 1];
      if (d > 0) g += d;
      else l -= d;
    }
    let ag = g / 14;
    let al = l / 14;
    rsi14[14] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    for (let i = 15; i < n; i++) {
      const d = closes[i] - closes[i - 1];
      ag = (ag * 13 + (d > 0 ? d : 0)) / 14;
      al = (al * 13 + (d < 0 ? -d : 0)) / 14;
      rsi14[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    }
  }

  const lastIdx = n - 1;
  const last = series[lastIdx];
  const prev = lastIdx > 0 ? series[lastIdx - 1] : null;
  const chgPct = prev && prev.close_price > 0 ? ((last.close_price - prev.close_price) / prev.close_price) * 100 : 0;
  const ret20 = lastIdx >= 20 && series[lastIdx - 20].close_price > 0
    ? ((last.close_price - series[lastIdx - 20].close_price) / series[lastIdx - 20].close_price) * 100
    : null;

  // Downside Beta over last 20 sessions on broad market red days (median < -0.25%)
  let redDays = 0;
  let redStockSum = 0;
  let redMktSum = 0;
  if (lastIdx >= 20) {
    for (let k = lastIdx - 19; k <= lastIdx; k++) {
      const mr = mktMedChgMap.get(series[k].trade_date) ?? 0;
      if (mr < -0.25 && series[k - 1].close_price > 0) {
        redDays++;
        redMktSum += mr;
        redStockSum += ((series[k].close_price - series[k - 1].close_price) / series[k - 1].close_price) * 100;
      }
    }
  }
  const downBeta = redDays >= 3 && redMktSum !== 0 ? redStockSum / redMktSum : null;

  return {
    close: last.close_price,
    chgPct: round(chgPct, 2),
    ret20: ret20 !== null ? round(ret20, 2) : null,
    ema20: ema20[lastIdx] !== null ? round(ema20[lastIdx], 2) : null,
    ema50: ema50[lastIdx] !== null ? round(ema50[lastIdx], 2) : null,
    avgTurn20: turn20[lastIdx] || 0,
    rsi14: rsi14[lastIdx] !== null ? round(rsi14[lastIdx], 1) : null,
    pctB: pctB[lastIdx] !== null ? round(pctB[lastIdx], 2) : null,
    downBeta: downBeta !== null ? round(downBeta, 2) : null,
  };
}

function computeBroker1DAnd15D(brokerRows15D, effectiveDate) {
  if (!brokerRows15D || brokerRows15D.length === 0) return null;

  const agg15 = new Map();
  let totVol15 = 0;
  const rows1D = [];

  for (const r of brokerRows15D) {
    const bv = Number(r.buy_vol || 0);
    const sv = Number(r.sell_vol || 0);
    totVol15 += bv;
    const cur = agg15.get(r.broker_id) || { id: r.broker_id, bv: 0, sv: 0 };
    cur.bv += bv;
    cur.sv += sv;
    agg15.set(r.broker_id, cur);
    if (r.trade_date === effectiveDate) rows1D.push({ id: r.broker_id, bv, sv, net: bv - sv });
  }

  if (totVol15 <= 0) return null;
  const list15 = [...agg15.values()].map((x) => ({ ...x, net: x.bv - x.sv })).sort((a, b) => b.net - a.net);
  const top3Buy15 = list15.slice(0, 3).reduce((s, x) => s + Math.max(0, x.net), 0);
  const top3Sell15 = list15.slice(-3).reduce((s, x) => s + Math.max(0, -x.net), 0);
  const top3Gross15 = list15.slice(0, 3).reduce((s, x) => s + x.bv, 0);
  const retention15D = top3Gross15 > 0 ? (top3Buy15 / top3Gross15) * 100 : 0;
  const skew15D = ((top3Buy15 - top3Sell15) / totVol15) * 100;
  const lead15D = list15[0]?.id ?? null;

  let bcr3_1D = 0;
  let scr3_1D = 0;
  let skew1D = 0;
  let lead1D = null;
  const totVol1D = rows1D.reduce((s, r) => s + r.bv, 0);
  if (totVol1D > 0) {
    rows1D.sort((a, b) => b.net - a.net);
    const top3Buy1D = rows1D.slice(0, 3).reduce((s, x) => s + Math.max(0, x.net), 0);
    const top3Sell1D = rows1D.slice(-3).reduce((s, x) => s + Math.max(0, -x.net), 0);
    bcr3_1D = (top3Buy1D / totVol1D) * 100;
    scr3_1D = (top3Sell1D / totVol1D) * 100;
    skew1D = bcr3_1D - scr3_1D;
    lead1D = rows1D[0]?.id ?? null;
  }

  return {
    retention15D: round(retention15D, 1),
    skew15D: round(skew15D, 1),
    lead15D,
    bcr3_1D: round(bcr3_1D, 1),
    scr3_1D: round(scr3_1D, 1),
    skew1D: round(skew1D, 1),
    lead1D,
  };
}

/**
 * Evaluates Pillar 1 v2 (Bear-Bounce Panic Sniper) and Pillar 2 v2 (All-Weather RS Leaders)
 * for a given session date using verified SQLite OHLCV + floorsheet broker history.
 */
export function evaluateTwoPillarQuantScan({
  db,
  targetDate = null,
  maxPillar1 = 3,
  maxPillar2 = 3,
} = {}) {
  if (!db) {
    return {
      success: false,
      error: 'Database handle missing',
      sessionDate: targetDate || null,
      pillar1BearBounce: [],
      pillar2AllWeatherLeaders: [],
    };
  }

  const { summaryFilter, brokerFilter } = getSchemaFilterClauses(db);

  // Resolve effectiveDate
  let effectiveDate = targetDate ? String(targetDate).slice(0, 10) : null;
  if (!effectiveDate) {
    const latestRow = db
      .prepare(`SELECT MAX(trade_date) as d FROM daily_stock_summary WHERE 1=1 ${summaryFilter}`)
      .get();
    effectiveDate = latestRow?.d || null;
  }
  if (!effectiveDate) {
    return {
      success: false,
      error: 'No trading dates available',
      sessionDate: null,
      pillar1BearBounce: [],
      pillar2AllWeatherLeaders: [],
    };
  }

  // Get last 65 trading dates up to effectiveDate
  const tradingDates = getDistinctTradeDatesFast(db, 'daily_stock_summary', {
    limit: 65,
    maxDate: effectiveDate,
    nonQuarantined: summaryFilter.includes('is_quarantined'),
    excludePartialSessions: summaryFilter.includes('PARTIAL_SESSION'),
  }).reverse();
  if (tradingDates.length < 22) {
    return {
      success: false,
      error: 'Insufficient session history (< 22 trading days)',
      sessionDate: effectiveDate,
      pillar1BearBounce: [],
      pillar2AllWeatherLeaders: [],
    };
  }

  const minDate = tradingDates[0];
  const prevDate = tradingDates[tradingDates.length - 2];
  const last15Dates = tradingDates.slice(-15);
  const minBrokerDate = last15Dates[0];

  // Load OHLCV window
  const ohlcvRows = db
    .prepare(
      `SELECT symbol, trade_date, open_price, high_price, low_price, close_price, total_volume, total_turnover
       FROM daily_stock_summary
       WHERE trade_date >= ? AND trade_date <= ? ${summaryFilter}
       ORDER BY symbol, trade_date ASC`
    )
    .all(minDate, effectiveDate);

  const bySym = new Map();
  for (const r of ohlcvRows) {
    const sym = String(r.symbol || '').toUpperCase().trim();
    if (!sym) continue;
    if (!bySym.has(sym)) bySym.set(sym, []);
    bySym.get(sym).push(r);
  }

  // Load fundamentals
  const fundMap = new Map();
  try {
    const fRows = db
      .prepare(`SELECT symbol, sector, eps_ttm, book_value_per_share, promoter_unlock_date FROM scrip_fundamentals`)
      .all();
    for (const f of fRows) {
      if (f?.symbol) fundMap.set(String(f.symbol).toUpperCase().trim(), f);
    }
  } catch (_) {}

  // Compute daily market breadth & median daily return across pure equities
  const breadthByDate = new Map();
  const dailyChgsByDate = new Map();
  for (const [sym, arr] of bySym.entries()) {
    const f = fundMap.get(sym);
    if (isNonEquityTicker(sym, f?.sector) || arr.length < 22 || arr[arr.length - 1].close_price < 80) continue;
    for (let i = 1; i < arr.length; i++) {
      const d = arr[i].trade_date;
      const b = breadthByDate.get(d) || { adv: 0, dec: 0, tot: 0 };
      b.tot++;
      if (arr[i].close_price > arr[i - 1].close_price) b.adv++;
      else if (arr[i].close_price < arr[i - 1].close_price) b.dec++;
      breadthByDate.set(d, b);

      const chg = arr[i - 1].close_price > 0
        ? ((arr[i].close_price - arr[i - 1].close_price) / arr[i - 1].close_price) * 100
        : 0;
      if (!dailyChgsByDate.has(d)) dailyChgsByDate.set(d, []);
      dailyChgsByDate.get(d).push(chg);
    }
  }

  const mktMedChgMap = new Map();
  for (const [d, vals] of dailyChgsByDate.entries()) {
    vals.sort((a, b) => a - b);
    mktMedChgMap.set(d, vals[Math.floor(vals.length / 2)]);
  }

  const bToday = breadthByDate.get(effectiveDate) || { adv: 0, dec: 0, tot: 0 };
  const bPrev = breadthByDate.get(prevDate) || { adv: 0, dec: 0, tot: 0 };
  const advPctToday = bToday.tot > 0 ? round((bToday.adv / bToday.tot) * 100, 1) : 50;
  const advPctPrev = bPrev.tot > 0 ? round((bPrev.adv / bPrev.tot) * 100, 1) : 50;
  const isMarketPanic2D = bToday.tot >= 5 && bPrev.tot >= 5 && advPctToday < 38.0 && advPctPrev < 38.0;

  // Load 15D broker ledger
  const brokerRows = db
    .prepare(
      `SELECT trade_date, symbol, broker_id, buy_vol, sell_vol
       FROM daily_broker_ledger
       WHERE trade_date >= ? AND trade_date <= ? ${brokerFilter}`
    )
    .all(minBrokerDate, effectiveDate);

  const brokerBySym = new Map();
  for (const r of brokerRows) {
    const sym = String(r.symbol || '').toUpperCase().trim();
    if (!sym) continue;
    if (!brokerBySym.has(sym)) brokerBySym.set(sym, []);
    brokerBySym.get(sym).push(r);
  }

  // First pass: compute indicators for all eligible equities + compute market 20D median return & structural breadth
  const metricsBySym = new Map();
  const allRet20 = [];
  let aboveEma20Cnt = 0;
  let aboveEma50Cnt = 0;
  let eligibleStructCnt = 0;

  for (const [sym, arr] of bySym.entries()) {
    const last = arr[arr.length - 1];
    if (!last || last.trade_date !== effectiveDate || last.close_price < 80) continue;
    const f = fundMap.get(sym);
    const sector = resolveCanonicalSector(sym, f?.sector || '');
    if (isNonEquityTicker(sym, sector)) continue;
    if (arr.length < 22) continue;

    const ind = computeIndicators(arr, mktMedChgMap);
    metricsBySym.set(sym, { ind, f, sector });

    if (ind.ret20 !== null) allRet20.push(ind.ret20);
    if (ind.ema20 !== null && ind.ema50 !== null) {
      eligibleStructCnt++;
      if (ind.close > ind.ema20) aboveEma20Cnt++;
      if (ind.close > ind.ema50) aboveEma50Cnt++;
    }
  }

  allRet20.sort((a, b) => a - b);
  const marketMedianRet20 = allRet20.length > 0 ? allRet20[Math.floor(allRet20.length / 2)] : 0;
  const pctAboveEma20 = eligibleStructCnt > 0 ? round((aboveEma20Cnt / eligibleStructCnt) * 100, 1) : 0;
  const pctAboveEma50 = eligibleStructCnt > 0 ? round((aboveEma50Cnt / eligibleStructCnt) * 100, 1) : 0;

  const pillar1BearBounce = [];
  const pillar2AllWeatherLeaders = [];

  for (const [sym, { ind, f, sector }] of metricsBySym.entries()) {
    const lockin = isInPromoterLockinCliff(sym, {
      asOfDate: effectiveDate,
      unlockDate: f?.promoter_unlock_date || null,
    });
    if (lockin?.isCliff) continue;

    const brk = computeBroker1DAnd15D(brokerBySym.get(sym), effectiveDate);
    if (!brk) continue;

    const eps = f?.eps_ttm !== null && f?.eps_ttm !== undefined ? Number(f.eps_ttm) : null;

    // ── PILLAR 1 v2: Bear-Bounce Panic Sniper ──
    if (
      isMarketPanic2D &&
      ind.avgTurn20 >= 2000000 &&
      ind.rsi14 !== null &&
      ind.rsi14 < 40 &&
      ind.pctB !== null &&
      ind.pctB <= 0.20 &&
      brk.skew1D >= 5.0 &&
      brk.retention15D >= 38.0
    ) {
      const entry = ind.close;
      const score = round(
        brk.skew1D * 1.2 + brk.retention15D * 0.5 + (40 - ind.rsi14) * 1.5 + (eps && eps > 0 ? 15 : 0),
        1
      );
      pillar1BearBounce.push({
        symbol: sym,
        sector,
        ltp: entry,
        chgPct: ind.chgPct,
        rsi14: ind.rsi14,
        pctB: ind.pctB,
        skew1D: brk.skew1D,
        bcr3_1D: brk.bcr3_1D,
        retention15D: brk.retention15D,
        leadBroker1D: brk.lead1D,
        eps,
        score,
        ticket: {
          entry,
          tpPct: 3.8,
          tpPrice: round(entry * 1.038, 1),
          ratchetArmPct: 2.6,
          ratchetArmPrice: round(entry * 1.026, 1),
          ratchetLockPct: 1.2,
          ratchetLockPrice: round(entry * 1.012, 1),
          slPct: 4.0,
          slPrice: round(entry * 0.96, 1),
          maxHoldDays: 10,
        },
      });
    }

    // ── PILLAR 2 v2: All-Weather RS Leaders ──
    if (
      ind.avgTurn20 >= 4000000 &&
      ind.ema20 !== null &&
      ind.ema50 !== null &&
      ind.ret20 !== null &&
      ind.close > ind.ema20 &&
      ind.ema20 > ind.ema50
    ) {
      const rsAlpha = round(ind.ret20 - marketMedianRet20, 2);
      const distEma20Pct = round(((ind.close - ind.ema20) / ind.ema20) * 100, 2);
      if (
        rsAlpha >= 6.0 &&
        ind.downBeta !== null &&
        ind.downBeta <= 0.55 &&
        ind.rsi14 !== null &&
        ind.rsi14 >= 48 &&
        ind.rsi14 <= 68 &&
        distEma20Pct <= 4.0 &&
        brk.retention15D >= 38.0 &&
        brk.skew15D >= 5.0
      ) {
        const entry = ind.close;
        const score = round(
          rsAlpha * 2.0 + (0.6 - ind.downBeta) * 20 + brk.retention15D * 0.4 + brk.skew15D * 0.8 + (eps && eps > 0 ? 10 : 0),
          1
        );
        pillar2AllWeatherLeaders.push({
          symbol: sym,
          sector,
          ltp: entry,
          chgPct: ind.chgPct,
          ret20: ind.ret20,
          rsAlpha,
          downBeta: ind.downBeta,
          rsi14: ind.rsi14,
          distEma20Pct,
          retention15D: brk.retention15D,
          skew15D: brk.skew15D,
          leadBroker15D: brk.lead15D,
          eps,
          score,
          ticket: {
            entry,
            tpPct: 6.0,
            tpPrice: round(entry * 1.06, 1),
            ratchetArmPct: 3.2,
            ratchetArmPrice: round(entry * 1.032, 1),
            ratchetLockPct: 1.2,
            ratchetLockPrice: round(entry * 1.012, 1),
            slPct: 4.5,
            slPrice: round(entry * 0.955, 1),
            maxHoldDays: 12,
          },
        });
      }
    }
  }

  pillar1BearBounce.sort((a, b) => b.score - a.score);
  pillar2AllWeatherLeaders.sort((a, b) => b.score - a.score);

  return {
    success: true,
    sessionDate: effectiveDate,
    marketBreadth: {
      advToday: bToday.adv,
      decToday: bToday.dec,
      totalToday: bToday.tot,
      advPctToday,
      advPctPrev,
      isMarketPanic2D,
      marketMedianRet20: round(marketMedianRet20, 2),
      pctAboveEma20,
      pctAboveEma50,
      structuralRegime: pctAboveEma20 >= 50 ? 'RECOVERY_OR_BULL' : 'BEAR',
    },
    pillar1BearBounce: pillar1BearBounce.slice(0, maxPillar1),
    pillar2AllWeatherLeaders: pillar2AllWeatherLeaders.slice(0, maxPillar2),
  };
}

/**
 * Formats the Two-Pillar Mathematical Quant Scan into clean, mobile-first Telegram HTML.
 */
export function formatTwoPillarTelegramHtml(scan, options = {}) {
  if (!scan || !scan.success) {
    return `⚠️ <b>DRAVYASHREE TWO-PILLAR QUANT SCANNER</b>\nUnable to compute scan: ${escapeHtml(scan?.error || 'Unknown error')}`;
  }

  const b = scan.marketBreadth;
  const fg = options?.fastGate || null;
  const isCashGate = Boolean(fg && typeof fg.exposure === 'number' && fg.exposure === 0);
  const fgLine = fg && typeof fg.exposure === 'number'
    ? `🚦 <b>FastGate_MA20:</b> ${isCashGate ? '🛡️ DEFENSIVE CASH (0%) — STANDBY ONLY' : (fg.exposure >= 1 ? '🟢 RISK-ON (100%)' : '⚖️ SELECTIVE (50%)')}`
    : null;
  const lines = [
    `📐 <b>DRAVYASHREE TWO-PILLAR QUANT REPORT</b>`,
    `📅 <b>Session:</b> ${escapeHtml(scan.sessionDate)} | <b>Regime:</b> ${escapeHtml(b.structuralRegime)}`,
    ...(fgLine ? [fgLine] : []),
    `📊 <b>Breadth:</b> ${b.advToday} Adv / ${b.decToday} Dec (${b.advPctToday}%) | &gt;20-EMA: ${b.pctAboveEma20}%`,
    `──────────────────────────`,
  ];

  // Pillar 1 v2 Section
  if (b.isMarketPanic2D) {
    lines.push(`🔥 <b>PILLAR 1 v2: BEAR-BOUNCE PANIC SNIPER</b> <i>(2D Panic Active: ${b.advPctPrev}% → ${b.advPctToday}%)</i>`);
    if (scan.pillar1BearBounce.length > 0) {
      for (const p of scan.pillar1BearBounce) {
        const epsTag = p.eps !== null && p.eps > 0 ? ` | EPS ${p.eps}` : '';
        lines.push(
          `• <b><code>$${escapeHtml(p.symbol)}</code></b> @ <b>Rs. ${p.ltp}</b> (${p.chgPct >= 0 ? '+' : ''}${p.chgPct}%)`,
          `  RSI ${p.rsi14} | %B ${p.pctB} | 1D Skew +${p.skew1D}% | 15D Ret ${p.retention15D}% (#${escapeHtml(p.leadBroker1D ?? 'N/A')})${escapeHtml(epsTag)}`,
          `  🎯 TP: <b>${p.ticket.tpPrice}</b> (+3.8%) | 🔒 Ratchet: Arm ${p.ticket.ratchetArmPrice} → Lock ${p.ticket.ratchetLockPrice} | 🛑 SL: ${p.ticket.slPrice} (-4%)`
        );
      }
      lines.push(`<i>⚠️ Cap exposure to max 2–3 stocks on a panic day (10–15% size each).</i>`);
    } else {
      lines.push(`• No oversold stocks passed the 1D Skew &amp; 15D No-Wash Retention filter today.`);
    }
    lines.push(`──────────────────────────`);
  }

  // Pillar 2 v2 Section
  lines.push(
    isCashGate
      ? `🟡 <b>PILLAR 2 v2: RS LEADERS (STANDBY — Cash Gate 0%, Do Not Chase)</b>`
      : `👑 <b>PILLAR 2 v2: ALL-WEATHER RS LEADERS</b> <i>(Verify FastGate ≥ 50%)</i>`
  );
  if (scan.pillar2AllWeatherLeaders.length > 0) {
    for (const p of scan.pillar2AllWeatherLeaders) {
      const epsTag = p.eps !== null && p.eps > 0 ? ` | EPS ${p.eps}` : '';
      lines.push(
        `• <b><code>$${escapeHtml(p.symbol)}</code></b> (${escapeHtml(p.sector)}) @ <b>Rs. ${p.ltp}</b>`,
        `  20D: +${p.ret20}% (RS Alpha <b>+${p.rsAlpha}%</b>) | DownBeta ${p.downBeta} | RSI ${p.rsi14} (+${p.distEma20Pct}% vs EMA20)`,
        `  🏦 15D Ret ${p.retention15D}% | Skew +${p.skew15D}% | Lead #${escapeHtml(p.leadBroker15D ?? 'N/A')}${escapeHtml(epsTag)}`,
        `  🎯 TP: <b>${p.ticket.tpPrice}</b> (+6%) | 🔒 <b>Ratchet: Arm ${p.ticket.ratchetArmPrice} (+3.2%) → Lock ${p.ticket.ratchetLockPrice}</b> | 🛑 SL: ${p.ticket.slPrice} (-4.5%)`
      );
    }
  } else {
    lines.push(`• No RS Leaders in ideal 20-EMA entry zone today. <b>Hold Cash.</b>`);
  }

  lines.push(
    `──────────────────────────`,
    `<i>🛡️ Verified Post T+2 Lockup | Mandatory Ratchet &amp; Hard SL | EARLY_IGNITION_3D disabled.</i>`
  );

  return lines.join('\n');
}
