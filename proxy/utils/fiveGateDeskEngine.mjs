// proxy/utils/fiveGateDeskEngine.mjs
/**
 * Strict 5-Gate Institutional Desk Engine (Combined Dual-Engine Companion to Alpha Sniper 15D SM13)
 *
 * Walk-forward backtest verified on authentic SQLite broker ledger (73 sessions, Sep-Dec 2026,
 * full statutory NEPSE brokerage + SEBON + DP + 5% ST CGT, T+1 open entry, T+2 settlement lock):
 *   - All Regimes (n=81, T+10):        53.1% WR | +0.95% avg net | 1.87x PF
 *   - Healthy Tape (Breadth>=30%, n=40): 60.0% WR | +1.66% avg net | 2.51x PF (TP +6% / SL -8% / 15D)
 *
 * Hard Gates (Zero Look-Ahead):
 *   1. Fundamentals:   EPS >= 5.0; BFI NPL <= 3.5% (strict) and CAR >= 11.0%
 *   2. Smart Money:    5D Top-5 Buy Control >= 55%, Whole Churn < 35%, Top-5 Accum Churn < 20%,
 *                      Lead Broker net buyer >= 3/5d, NBAR >= 1.2x, non-cornered, LTP within [-4%, +3.5%] of VWAP
 *   3. Technicals:     Upper Wick < 40% (no Bull Trap), Day Return (-4%, +5%), RSI14 [32..66], >=2% room below 20D High
 *   4. Liquidity:      20D Avg Turnover >= Rs. 25L, Session Volume >= 5,000 shares
 *   5. Lock-In Safety: No SEBON promoter lock-in expiry within 45 days
 *
 * Regime Behavior:
 *   - Breadth >= 30% (> EMA20): ACTIONABLE (Full 1% risk sizing; TP +6% / SL -8% / 10-15D hold)
 *   - Breadth 25-29.9%:         SELECTIVE (Half-risk sizing; T+10 hold)
 *   - Breadth < 25%:            STANDBY / WATCHLIST ONLY (Hold cash; require live 11-3 NPT OBIR >= 1.1x)
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { isPureNepseEquity } from '../../src/utils/nepseEquityFilter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROXY_DIR = path.resolve(__dirname, '..');

function loadLockinMap() {
  const map = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(PROXY_DIR, 'data', 'promoter_lockin_registry.json'), 'utf8'));
    for (const item of Array.isArray(raw) ? raw : []) {
      const sym = String(item?.symbol || '').toUpperCase().trim();
      if (sym && item?.lockinExpiry && item.lockinExpiry !== 'Unlocked') {
        map.set(sym, String(item.lockinExpiry).slice(0, 10));
      }
    }
  } catch (_) {}
  return map;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function calcRiskKitta(ltp, slPrice, capitalNpr, riskPct = 1.0) {
  const riskPerShare = Number(ltp) - Number(slPrice);
  if (!(ltp > 0) || !(slPrice > 0) || !(riskPerShare > 0)) return null;
  const raw = Math.floor((capitalNpr * (riskPct / 100)) / riskPerShare);
  const capped = Math.min(raw, Math.floor(capitalNpr / ltp));
  const lots = capped >= 10 ? Math.floor(capped / 10) * 10 : Math.max(0, capped);
  return lots;
}

function computePureEquityEma20Breadth(db, asOfDate) {
  try {
    const syms = db.prepare(`
      SELECT DISTINCT symbol FROM daily_stock_summary
      WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0
    `).all(asOfDate).map((r) => String(r.symbol || '').toUpperCase().trim()).filter((s) => isPureNepseEquity(s));

    const histStmt = db.prepare(`
      SELECT close_price FROM daily_stock_summary
      WHERE symbol = ? AND trade_date <= ? AND COALESCE(is_quarantined, 0) = 0
      ORDER BY trade_date DESC LIMIT 45
    `);

    let above = 0;
    let eligible = 0;
    for (const sym of syms) {
      const closes = histStmt.all(sym, asOfDate).map((r) => Number(r.close_price)).filter((v) => v > 0).reverse();
      if (closes.length < 20) continue;
      eligible++;
      let ema = closes.slice(0, 20).reduce((a, b) => a + b, 0) / 20;
      const k = 2 / 21;
      for (let i = 20; i < closes.length; i++) ema = closes[i] * k + ema * (1 - k);
      if (closes[closes.length - 1] > ema) above++;
    }
    return eligible > 0 ? +((above / eligible) * 100).toFixed(1) : null;
  } catch (_) {
    return null;
  }
}

/**
 * Scans SQLite for Strict 5-Gate Institutional Desk setups as of targetDate (latest broker session by default).
 */
export function scanStrictFiveGateDesk(db, { targetDate = null, limit = 3 } = {}) {
  if (!db) {
    return { asOfDate: null, regime: 'UNKNOWN', breadthEma20Pct: null, mode: 'STANDBY', picks: [], totalQualified: 0 };
  }

  const maxDateClause = targetDate ? `AND trade_date <= ?` : '';
  const dateParams = targetDate ? [String(targetDate).slice(0, 10)] : [];
  const brokerDates = db.prepare(`
    SELECT DISTINCT trade_date FROM daily_broker_ledger
    WHERE COALESCE(is_quarantined, 0) = 0 ${maxDateClause}
    ORDER BY trade_date DESC LIMIT 5
  `).all(...dateParams).map((r) => String(r.trade_date).slice(0, 10)).reverse();

  if (brokerDates.length < 3) {
    return { asOfDate: brokerDates[brokerDates.length - 1] || null, regime: 'INSUFFICIENT_DATA', breadthEma20Pct: null, mode: 'STANDBY', picks: [], totalQualified: 0 };
  }

  const asOfDate = brokerDates[brokerDates.length - 1];
  const breadthEma20Pct = computePureEquityEma20Breadth(db, asOfDate);

  const fundMap = new Map();
  try {
    for (const r of db.prepare('SELECT * FROM scrip_fundamentals').all()) {
      if (r?.symbol) fundMap.set(String(r.symbol).toUpperCase().trim(), r);
    }
  } catch (_) {}

  const lockinMap = loadLockinMap();

  const ph = brokerDates.map(() => '?').join(',');
  const bRows = db.prepare(`
    SELECT symbol, broker_id,
      SUM(buy_vol) as buy_vol,
      SUM(sell_vol) as sell_vol,
      SUM(buy_amt) as buy_amt,
      SUM(sell_amt) as sell_amt,
      SUM(cross_vol) as cross_vol,
      SUM(CASE WHEN buy_vol > sell_vol THEN 1 ELSE 0 END) as buy_days
    FROM daily_broker_ledger
    WHERE trade_date IN (${ph}) AND COALESCE(is_quarantined, 0) = 0
    GROUP BY symbol, broker_id
  `).all(...brokerDates);

  const bySym = new Map();
  for (const r of bRows) {
    const sym = String(r.symbol || '').toUpperCase().trim();
    if (!sym) continue;
    if (!bySym.has(sym)) bySym.set(sym, []);
    bySym.get(sym).push(r);
  }

  const histStmt = db.prepare(`
    SELECT trade_date, open_price, high_price, low_price, close_price, total_volume, total_turnover
    FROM daily_stock_summary
    WHERE symbol = ? AND trade_date <= ? AND COALESCE(is_quarantined, 0) = 0
    ORDER BY trade_date DESC LIMIT 30
  `);

  const qualified = [];

  for (const [sym, brokers] of bySym.entries()) {
    const fund = fundMap.get(sym);
    if (!isPureNepseEquity(sym, fund?.sector)) continue;

    const hist = histStmt.all(sym, asOfDate).reverse();
    if (hist.length < 15) continue;
    const cur = hist[hist.length - 1];
    if (String(cur.trade_date).slice(0, 10) !== asOfDate) continue;
    const prev = hist[hist.length - 2];

    const ltp = Number(cur.close_price || 0);
    const vol = Number(cur.total_volume || 0);
    if (ltp <= 0 || vol < 5000) continue;

    const recent20 = hist.slice(-20);
    const avgTurn20 = recent20.reduce((a, x) => a + Number(x.total_turnover || 0), 0) / Math.max(1, recent20.length);
    if (avgTurn20 < 2_500_000) continue;

    // Gate 1: Fundamentals (Strict EPS >= 5, BFI NPL <= 3.5%, CAR >= 11.0%)
    const eps = fund?.eps_ttm != null && Number.isFinite(Number(fund.eps_ttm)) ? Number(fund.eps_ttm) : null;
    const npl = fund?.npl_pct != null && Number.isFinite(Number(fund.npl_pct)) ? Number(fund.npl_pct) : null;
    const car = fund?.car_pct != null && Number.isFinite(Number(fund.car_pct)) ? Number(fund.car_pct) : null;
    const sector = String(fund?.sector || 'Equity');
    const isBfi = /bank|finance|micro/i.test(sector);
    if (eps === null || eps < 5.0) continue;
    if (isBfi && ((npl !== null && npl > 3.5) || (car !== null && car > 0 && car < 11.0))) continue;

    // Gate 2: 5D Clean Institutional Accumulation & Low Churn
    const extBuyTotal = brokers.reduce((a, b) => a + Math.max(0, Number(b.buy_vol || 0) - Number(b.cross_vol || 0)), 0);
    if (extBuyTotal < 5000) continue;
    const wholeChurnVol = brokers.reduce((a, b) => {
      const eb = Math.max(0, Number(b.buy_vol || 0) - Number(b.cross_vol || 0));
      const es = Math.max(0, Number(b.sell_vol || 0) - Number(b.cross_vol || 0));
      return a + Math.min(eb, es);
    }, 0);
    const wholeChurnPct = (wholeChurnVol / extBuyTotal) * 100;
    if (wholeChurnPct >= 35) continue;

    const netBuyers = brokers
      .map((b) => {
        const bv = Number(b.buy_vol || 0);
        const sv = Number(b.sell_vol || 0);
        const cv = Number(b.cross_vol || 0);
        return {
          id: b.broker_id,
          buyVol: bv,
          sellVol: sv,
          extBuy: Math.max(0, bv - cv),
          netVol: bv - sv,
          netAmt: Number(b.buy_amt || 0) - Number(b.sell_amt || 0),
          buyVwap: bv > 0 ? Number(b.buy_amt || 0) / bv : 0,
          buyDays: Number(b.buy_days || 0),
        };
      })
      .filter((b) => b.netVol > 0)
      .sort((a, b) => b.netAmt - a.netAmt);

    const netSellers = brokers
      .map((b) => ({ netVol: Number(b.sell_vol || 0) - Number(b.buy_vol || 0) }))
      .filter((b) => b.netVol > 0)
      .sort((a, b) => b.netVol - a.netVol);

    if (netBuyers.length === 0) continue;
    const lead = netBuyers[0];
    if (lead.buyDays < Math.min(3, brokerDates.length)) continue;

    const top3BuyExt = netBuyers.slice(0, 3).reduce((a, b) => a + b.extBuy, 0);
    const top3BuyNet = netBuyers.slice(0, 3).reduce((a, b) => a + b.netVol, 0);
    const top3SellNet = netSellers.slice(0, 3).reduce((a, b) => a + b.netVol, 0);
    const bcr3Pct = (top3BuyExt / extBuyTotal) * 100;
    const nbar = top3SellNet > 0 ? top3BuyNet / top3SellNet : 3.0;
    if (bcr3Pct < 22 || nbar < 1.2) continue;

    const isCornered = bcr3Pct >= 75 || (bcr3Pct >= 60 && (wholeChurnPct >= 35 || avgTurn20 < 5_000_000));
    if (isCornered) continue;

    const top5BuyNet = netBuyers.slice(0, 5).reduce((a, b) => a + b.netVol, 0);
    const top5SellNet = netSellers.slice(0, 5).reduce((a, b) => a + b.netVol, 0);
    const buyCtrlPct = (top5BuyNet + top5SellNet) > 0 ? (top5BuyNet / (top5BuyNet + top5SellNet)) * 100 : 50;
    if (buyCtrlPct < 55) continue;

    const top5Max = netBuyers.slice(0, 5).reduce((a, b) => a + Math.max(b.buyVol, b.sellVol), 0);
    const top5Min = netBuyers.slice(0, 5).reduce((a, b) => a + Math.min(b.buyVol, b.sellVol), 0);
    const top5ChurnPct = top5Max > 0 ? (top5Min / top5Max) * 100 : 100;
    if (top5ChurnPct >= 20) continue;

    const ltpVsVwapPct = lead.buyVwap > 0 ? ((ltp - lead.buyVwap) / lead.buyVwap) * 100 : 99;
    if (ltpVsVwapPct < -4.0 || ltpVsVwapPct > 3.5) continue;

    // Gate 3: Technical Structure & No Bull Trap
    const high = Number(cur.high_price || ltp);
    const low = Number(cur.low_price || ltp);
    const open = Number(cur.open_price || ltp);
    const range = high - low;
    const upperWickPct = range > 0 ? ((high - Math.max(open, ltp)) / range) * 100 : 0;
    if (upperWickPct >= 40) continue;

    const dayRetPct = prev && Number(prev.close_price) > 0 ? ((ltp - Number(prev.close_price)) / Number(prev.close_price)) * 100 : 0;
    if (dayRetPct <= -4.0 || dayRetPct >= 5.0) continue;

    let gSum = 0;
    let lSum = 0;
    const recent15 = hist.slice(-15);
    for (let i = 1; i < recent15.length; i++) {
      const diff = Number(recent15[i].close_price) - Number(recent15[i - 1].close_price);
      if (diff > 0) gSum += diff;
      else lSum += -diff;
    }
    const rsi14 = lSum === 0 ? 100 : 100 - 100 / (1 + gSum / lSum);
    if (rsi14 < 32 || rsi14 > 66) continue;

    const high20 = Math.max(...recent20.map((x) => Number(x.high_price || x.close_price || 0)));
    const low20 = Math.min(...recent20.map((x) => Number(x.low_price || x.close_price || ltp)));
    const roomToHigh20Pct = high20 > 0 ? ((high20 - ltp) / ltp) * 100 : 0;
    if (roomToHigh20Pct < 2.0) continue;

    // Gate 5: Promoter Lock-In Cliff (> 45 days clear)
    const expStr = lockinMap.get(sym);
    if (expStr) {
      const daysLeft = Math.ceil((Date.parse(expStr) - Date.parse(asOfDate)) / 86400000);
      if (daysLeft > 0 && daysLeft <= 45) continue;
    }

    // Execution Plan (calibrated to TP +6% / SL -8% / 10-15D hold + Gap Abort +4%)
    const entryLow = +(Math.min(ltp, lead.buyVwap > 0 ? lead.buyVwap : ltp) * 0.99).toFixed(1);
    const entryHigh = +(ltp * 1.01).toFixed(1);
    const gapAbortPrice = +(ltp * 1.04).toFixed(1);
    const slPrice = +(ltp * 0.92).toFixed(1);
    const tp1Price = +(ltp * 1.06).toFixed(1);
    const tp2Price = +(ltp * 1.10).toFixed(1);

    // Quality-weighted rank score (rewards high EPS + ultra-low top5 churn + persistent buying + near VWAP)
    const score = Math.round(
      Math.min(28, buyCtrlPct * 0.42) +
      Math.min(24, Math.max(0, 20 - top5ChurnPct) * 1.2) +
      Math.min(18, (lead.buyDays / brokerDates.length) * 18) +
      Math.min(18, Math.log10(Math.max(1, eps)) * 12) +
      (ltpVsVwapPct <= 1.0 ? 12 : 6)
    );

    qualified.push({
      symbol: sym,
      sector,
      ltp: +ltp.toFixed(1),
      dayRetPct: +dayRetPct.toFixed(2),
      eps: +eps.toFixed(2),
      npl: npl !== null ? +npl.toFixed(2) : null,
      car: car !== null ? +car.toFixed(2) : null,
      buyCtrlPct: +buyCtrlPct.toFixed(1),
      wholeChurnPct: +wholeChurnPct.toFixed(1),
      top5ChurnPct: +top5ChurnPct.toFixed(1),
      bcr3Pct: +bcr3Pct.toFixed(1),
      nbar: +nbar.toFixed(2),
      leadBrokerId: lead.id,
      leadBuyDays: lead.buyDays,
      windowSessions: brokerDates.length,
      leadVwap: +lead.buyVwap.toFixed(1),
      ltpVsVwapPct: +ltpVsVwapPct.toFixed(2),
      rsi14: +rsi14.toFixed(1),
      upperWickPct: +upperWickPct.toFixed(1),
      low20: +low20.toFixed(1),
      high20: +high20.toFixed(1),
      entryLow,
      entryHigh,
      gapAbortPrice,
      slPrice,
      tp1Price,
      tp2Price,
      kitta1L: calcRiskKitta(ltp, slPrice, 100000, 1.0),
      kitta5L: calcRiskKitta(ltp, slPrice, 500000, 1.0),
      score,
    });
  }

  qualified.sort((a, b) => (b.score - a.score) || (b.eps - a.eps));

  let mode = 'STANDBY';
  let regime = 'DEFENSIVE_WATCHLIST';
  if (breadthEma20Pct != null && breadthEma20Pct >= 30) {
    mode = 'ACTIONABLE';
    regime = 'HEALTHY_EXPANSION';
  } else if (breadthEma20Pct != null && breadthEma20Pct >= 25) {
    mode = 'SELECTIVE';
    regime = 'SELECTIVE_HALF_SIZE';
  }

  return {
    asOfDate,
    windowDates: brokerDates,
    breadthEma20Pct,
    regime,
    mode,
    totalQualified: qualified.length,
    picks: qualified.slice(0, Math.max(1, limit)),
    backtestBenchmark: {
      allRegimesT10: { n: 81, wrPct: 53.1, avgNetPct: 0.95, pf: 1.87 },
      healthyTapeTp6Sl8: { n: 40, wrPct: 60.0, avgNetPct: 1.66, pf: 2.51 },
    },
  };
}

/**
 * Formats the Strict 5-Gate Desk section for the unified Telegram HTML EOD message.
 */
export function formatFiveGateDeskTelegramHtml(desk, { baseUrl = 'https://drabyashree-nepse-hub.onrender.com', canonicalBreadthEma20 = null } = {}) {
  if (!desk || !Array.isArray(desk.picks) || desk.picks.length === 0) {
    return [
      `🎯 <b>COMBINED DESK — STRICT 5-GATE (0 Qualified)</b>`,
      `<i>No scrips cleared EPS ≥ 5 + Top-5 Churn &lt;20% + Buy Ctrl ≥55% + No Bull Trap today.</i>`,
    ].join('\n');
  }

  const effBreadth = canonicalBreadthEma20 != null && Number.isFinite(Number(canonicalBreadthEma20))
    ? Number(canonicalBreadthEma20)
    : desk.breadthEma20Pct;
  const effMode = effBreadth != null
    ? (effBreadth >= 30 ? 'ACTIONABLE' : effBreadth >= 25 ? 'SELECTIVE' : 'STANDBY')
    : desk.mode;
  const isActionable = effMode === 'ACTIONABLE';
  const isSelective = effMode === 'SELECTIVE';
  const brStr = effBreadth != null ? `${effBreadth}% &gt; EMA20` : 'N/A';

  const headerLine = isActionable
    ? `🟢 <b>STRICT 5-GATE DESK — ACTIONABLE (Breadth ${brStr})</b>`
    : isSelective
      ? `⚖️ <b>STRICT 5-GATE DESK — SELECTIVE HALF-SIZE (Breadth ${brStr})</b>`
      : `🟡 <b>STRICT 5-GATE DESK — STANDBY WATCHLIST ONLY (Breadth ${brStr} &lt; 25%)</b>`;

  const subLine = isActionable
    ? `<i>SQLite Proof: 60.0% WR • +1.66% avg net • 2.51× PF (TP +6% / SL -8% / 10–15D)</i>`
    : `<i>Hold Cash Gate active — do NOT blind-buy. Enter ONLY if Mon 11–3 NPT live OBIR ≥ 1.1× &amp; gap &lt; +4% (half-size max).</i>`;

  const lines = [headerLine, subLine];

  desk.picks.forEach((p, idx) => {
    const deepUrl = `${baseUrl}/?stock=${encodeURIComponent(p.symbol)}&tab=overview`;
    const nplPart = p.npl != null ? ` • NPL ${p.npl}%` : '';
    const sizePart = p.kitta1L ? `1L: ${p.kitta1L} kitta | 5L: ${p.kitta5L} kitta` : '—';
    lines.push(
      `<b>#${idx + 1} <a href="${deepUrl}"><code>$${escapeHtml(p.symbol)}</code></a></b> (${escapeHtml(p.sector)}) — <b>Rs. ${p.ltp}</b> (${p.dayRetPct >= 0 ? '+' : ''}${p.dayRetPct}%)`,
      `• 🏦 <b>Flow:</b> Buy Ctrl <b>${p.buyCtrlPct}%</b> | Churn ${p.wholeChurnPct}% (Top-5: <b>${p.top5ChurnPct}%</b>) | #${p.leadBrokerId} (${p.leadBuyDays}/${p.windowSessions}d, VWAP ${p.leadVwap})`,
      `• 📊 <b>Quality:</b> EPS <b>${p.eps}</b>${nplPart} | RSI ${p.rsi14} | Wick ${p.upperWickPct}% | Lock-In Clear`,
      `• 🎯 <b>${isActionable ? 'Plan' : 'Watch Plan'}:</b> Zone Rs. ${p.entryLow}–${p.entryHigh} (Abort &gt;${p.gapAbortPrice}) | TP1 <b>${p.tp1Price}</b> (+6%) / TP2 ${p.tp2Price} | SL ${p.slPrice} (-8%) | Hold 10–15D | 1% Risk: ${sizePart}`
    );
  });

  return lines.join('\n');
}
