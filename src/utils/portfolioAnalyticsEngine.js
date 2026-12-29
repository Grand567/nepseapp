/**
 * Drabyashree NEPSE — Investor Analytics Engine (Watchlist Telemetry, Multi-Stock Matrix,
 * Smart Signal Alerts, and Portfolio Tax & ATR Risk X-Ray).
 *
 * Pure deterministic ESM utilities (no DOM, no DB imports, safe for React & Node tests).
 */

import { evaluateNrbRegulatorySafety } from './quantEngine.js';

function num(v, fallback = null) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 1. Watchlist Live Technical Edge & Broker Dominance Row Telemetry
 */
export function evaluateWatchlistTelemetryRow(stock = {}) {
  const ltp = num(stock.ltp ?? stock.close, 0);
  const ema20 = num(stock.ema20 ?? stock.ema_20, null);
  const sma50 = num(stock.sma50 ?? stock.sma_50 ?? stock.ema50, null);
  const rsi = num(stock.rsi ?? stock.rsi14 ?? stock.rsi_14, null);
  const pChange = num(stock.pChange, 0);
  const rvol = num(stock.volumeSurgeRatio ?? stock.rvol, 1);
  const bcr3 = num(stock.bcr3BuyPct ?? stock.bcr3_buy_pct, null);
  const scr3 = num(stock.scr3SellPct ?? stock.bcr3SellPct ?? stock.scr3_sell_pct, null);
  const bbw = num(stock.bbwPct ?? stock.bollingerBandwidth, null);

  // Technical Edge compact status
  let edgeLabel = 'Range';
  let edgeTone = 'neutral';
  if (ltp > 0 && ema20 != null && ltp > ema20 && (sma50 == null || ema20 >= sma50) && rvol >= 1.35 && pChange >= 1.5) {
    edgeLabel = 'Breakout';
    edgeTone = 'bullish';
  } else if (bbw != null && bbw <= 8.5) {
    edgeLabel = 'BB Squeeze';
    edgeTone = 'info';
  } else if (ltp > 0 && ema20 != null && sma50 != null && ltp >= ema20 && ema20 > sma50) {
    edgeLabel = 'Trend Up';
    edgeTone = 'bullish';
  } else if (rsi != null && rsi <= 35) {
    edgeLabel = 'Oversold';
    edgeTone = 'info';
  } else if (rsi != null && rsi >= 72) {
    edgeLabel = 'Overbought';
    edgeTone = 'bearish';
  } else if (ltp > 0 && ema20 != null && ltp < ema20 && (sma50 == null || ema20 < sma50)) {
    edgeLabel = 'Downtrend';
    edgeTone = 'bearish';
  }

  // Broker Dominance compact status (BCR3 vs SCR3 spread)
  let domLabel = 'Unavailable';
  let domTone = 'neutral';
  let domSpread = null;
  if (bcr3 != null && scr3 != null && (bcr3 > 0 || scr3 > 0)) {
    domSpread = +(bcr3 - scr3).toFixed(1);
    if (bcr3 >= 42 && domSpread >= 10) {
      domLabel = 'Strong Buyers';
      domTone = 'bullish';
    } else if (domSpread >= 5) {
      domLabel = 'Buyer Edge';
      domTone = 'bullish';
    } else if (scr3 >= 42 && domSpread <= -10) {
      domLabel = 'Heavy Supply';
      domTone = 'bearish';
    } else if (domSpread <= -5) {
      domLabel = 'Seller Edge';
      domTone = 'bearish';
    } else {
      domLabel = 'Balanced';
      domTone = 'neutral';
    }
  }

  // Nearest verifiable support anchor below LTP
  const supportCandidates = [
    num(stock.operatorCostFloor ?? stock.operator_cost_floor, null),
    num(stock.nearestSupport ?? stock.nearest_support, null),
    sma50,
    ema20,
    num(stock.low52w ?? stock.low_52w, null),
  ].filter((v) => v != null && v > 0 && ltp > 0 && v <= ltp * 1.01);

  const nearestSupport = supportCandidates.length > 0 ? Math.max(...supportCandidates) : null;
  const supportDistPct =
    nearestSupport != null && ltp > 0 ? +(((ltp - nearestSupport) / ltp) * 100).toFixed(1) : null;

  return {
    symbol: String(stock.symbol || '').toUpperCase(),
    edgeLabel,
    edgeTone,
    domLabel,
    domTone,
    domSpread,
    nearestSupport: nearestSupport != null ? +nearestSupport.toFixed(1) : null,
    supportDistPct,
  };
}

/**
 * 2. Multi-Stock Side-by-Side Comparison Scorecard (2 to 4 stocks)
 */
export function buildMultiStockComparisonMatrix(selectedStocks = []) {
  const clean = (Array.isArray(selectedStocks) ? selectedStocks : [])
    .filter((s) => s && s.symbol)
    .slice(0, 4);

  const rows = [
    { key: 'ltp', label: 'LTP (NPR)', better: null, fmt: (s) => (num(s.ltp) != null ? `Rs. ${num(s.ltp).toFixed(1)}` : '—'), val: (s) => num(s.ltp) },
    { key: 'pChange', label: '1D Change', better: 'high', fmt: (s) => (num(s.pChange) != null ? `${num(s.pChange) >= 0 ? '+' : ''}${num(s.pChange).toFixed(2)}%` : '—'), val: (s) => num(s.pChange) },
    { key: 'eps', label: 'EPS (TTM)', better: 'high', fmt: (s) => (num(s.eps) != null ? `Rs. ${num(s.eps).toFixed(2)}` : '—'), val: (s) => num(s.eps) },
    { key: 'pe', label: 'P/E Ratio', better: 'low_pos', fmt: (s) => (num(s.pe) != null && num(s.pe) > 0 ? `${num(s.pe).toFixed(1)}×` : '—'), val: (s) => (num(s.pe) > 0 ? num(s.pe) : null) },
    { key: 'pb', label: 'P/B Ratio', better: 'low_pos', fmt: (s) => { const bv = num(s.bookValue); const ltp = num(s.ltp); const pb = num(s.pb) ?? (bv > 0 && ltp > 0 ? ltp / bv : null); return pb != null ? `${pb.toFixed(2)}×` : '—'; }, val: (s) => { const bv = num(s.bookValue); const ltp = num(s.ltp); return num(s.pb) ?? (bv > 0 && ltp > 0 ? ltp / bv : null); } },
    { key: 'roe', label: 'ROE %', better: 'high', fmt: (s) => (num(s.roe) != null ? `${num(s.roe).toFixed(1)}%` : '—'), val: (s) => num(s.roe) },
    { key: 'rsi', label: 'Wilder RSI(14)', better: null, fmt: (s) => (num(s.rsi) != null ? num(s.rsi).toFixed(1) : '—'), val: (s) => num(s.rsi) },
    { key: 'rvol', label: 'Relative Vol', better: 'high', fmt: (s) => (num(s.volumeSurgeRatio ?? s.rvol) != null ? `${num(s.volumeSurgeRatio ?? s.rvol).toFixed(2)}×` : '—'), val: (s) => num(s.volumeSurgeRatio ?? s.rvol) },
    { key: 'domEdge', label: 'Broker Flow Edge', better: 'high', fmt: (s) => { const b = num(s.bcr3BuyPct); const sel = num(s.scr3SellPct); return b != null && sel != null ? `${b - sel >= 0 ? '+' : ''}${(b - sel).toFixed(1)}%` : '—'; }, val: (s) => { const b = num(s.bcr3BuyPct); const sel = num(s.scr3SellPct); return b != null && sel != null ? +(b - sel).toFixed(1) : null; } },
    { key: 'techScore', label: 'Technical Score', better: 'high', fmt: (s) => (num(s.technicalScore) != null ? `${Math.round(num(s.technicalScore))}/100` : '—'), val: (s) => num(s.technicalScore) },
    {
      key: 'nrbSafety',
      label: 'NRB / Safety Gate',
      better: null,
      fmt: (s) => {
        const res = evaluateNrbRegulatorySafety(s);
        if (!res.isBfi) return 'Non-BFI';
        return res.passSafetyGate ? 'Pass (NRB Safe)' : res.dividendRisk || 'Caution';
      },
      val: () => null,
    },
  ];

  const matrix = rows.map((row) => {
    const values = clean.map((s) => row.val(s));
    let bestIdx = -1;
    if (clean.length >= 2 && row.better) {
      const validEntries = values
        .map((v, idx) => ({ v, idx }))
        .filter((e) => e.v != null && Number.isFinite(e.v) && (row.better !== 'low_pos' || e.v > 0));
      if (validEntries.length >= 2) {
        validEntries.sort((a, b) => (row.better === 'high' ? b.v - a.v : a.v - b.v));
        if (validEntries[0].v !== validEntries[1].v) {
          bestIdx = validEntries[0].idx;
        }
      }
    }
    return {
      key: row.key,
      label: row.label,
      bestIdx,
      cells: clean.map((s, idx) => ({
        symbol: s.symbol,
        display: row.fmt(s),
        raw: values[idx],
        isBest: idx === bestIdx,
      })),
    };
  });

  // Overall win-count tally
  const winCounts = clean.map((s, idx) => ({
    symbol: s.symbol,
    wins: matrix.filter((r) => r.bestIdx === idx).length,
  }));

  return { stocks: clean, rows: matrix, winCounts };
}

/**
 * 3. Smart Signal Alert Evaluator (Price, RSI, Broker Dominance Flip, Near Support)
 */
export function evaluateSmartAlertRule(alert = {}, stock = null) {
  if (!alert || !stock) {
    return { triggered: false, currentText: 'Unavailable', summary: '' };
  }
  const dir = String(alert.dir || 'above');
  const threshold = num(alert.level, 0);
  const ltp = num(stock.ltp ?? stock.close, 0);
  const rsi = num(stock.rsi ?? stock.rsi14 ?? stock.rsi_14, null);
  const bcr3 = num(stock.bcr3BuyPct ?? stock.bcr3_buy_pct, null);
  const scr3 = num(stock.scr3SellPct ?? stock.bcr3SellPct ?? stock.scr3_sell_pct, null);

  if (dir === 'above') {
    return {
      triggered: ltp > 0 && ltp >= threshold,
      currentText: ltp > 0 ? `LTP Rs. ${ltp.toFixed(1)}` : '—',
      summary: `LTP ≥ Rs. ${threshold}`,
    };
  }
  if (dir === 'below') {
    return {
      triggered: ltp > 0 && ltp <= threshold,
      currentText: ltp > 0 ? `LTP Rs. ${ltp.toFixed(1)}` : '—',
      summary: `LTP ≤ Rs. ${threshold}`,
    };
  }
  if (dir === 'rsi_below') {
    return {
      triggered: rsi != null && rsi <= threshold,
      currentText: rsi != null ? `RSI ${rsi.toFixed(1)}` : 'RSI N/A',
      summary: `RSI(14) ≤ ${threshold}`,
    };
  }
  if (dir === 'rsi_above') {
    return {
      triggered: rsi != null && rsi >= threshold,
      currentText: rsi != null ? `RSI ${rsi.toFixed(1)}` : 'RSI N/A',
      summary: `RSI(14) ≥ ${threshold}`,
    };
  }
  if (dir === 'broker_buyer_control') {
    const spread = bcr3 != null && scr3 != null ? +(bcr3 - scr3).toFixed(1) : null;
    const minSpread = threshold > 0 ? threshold : 8;
    return {
      triggered: bcr3 != null && bcr3 >= 40 && spread != null && spread >= minSpread,
      currentText: spread != null ? `BCR3 ${bcr3.toFixed(1)}% (${spread >= 0 ? '+' : ''}${spread}%)` : 'Broker N/A',
      summary: `Strong Buyer Control (Edge ≥ +${minSpread}%)`,
    };
  }
  if (dir === 'near_support') {
    const tel = evaluateWatchlistTelemetryRow(stock);
    const maxDist = threshold > 0 ? threshold : 3.5;
    return {
      triggered: tel.supportDistPct != null && tel.supportDistPct >= 0 && tel.supportDistPct <= maxDist,
      currentText: tel.supportDistPct != null ? `${tel.supportDistPct}% above Rs. ${tel.nearestSupport}` : 'Support N/A',
      summary: `Within ${maxDist}% of Support`,
    };
  }

  return { triggered: false, currentText: '—', summary: dir };
}

/**
 * 4. Portfolio X-Ray & Tax-Harvesting Planner
 * Computes Sector Concentration, 365-Day CGT Countdown (5.0% -> 3.75% Finance Act 2083),
 * and ATR Stop-Loss Risk Exposure across a user's holdings.
 */
export function computePortfolioTaxXRay(holdings = [], marketStocks = [], nowDate = new Date()) {
  const stockMap = new Map();
  for (const s of Array.isArray(marketStocks) ? marketStocks : []) {
    if (s?.symbol) stockMap.set(String(s.symbol).toUpperCase(), s);
  }

  const nowMs = nowDate instanceof Date ? nowDate.getTime() : new Date(nowDate).getTime();
  const ST_CGT = 0.05;
  const LT_CGT = 0.0375;

  let totalCost = 0;
  let totalValue = 0;
  let totalUnrealizedGain = 0;
  let totalPotentialTaxSavingsNpr = 0;
  let totalAtrRiskNpr = 0;

  const sectorTotals = new Map();
  const items = [];

  for (const h of Array.isArray(holdings) ? holdings : []) {
    const symbol = String(h?.symbol || h?.scrip || '').toUpperCase().trim();
    const units = num(h?.units ?? h?.kitta ?? h?.quantity, 0);
    if (!symbol || units <= 0) continue;

    const live = stockMap.get(symbol) || {};
    const wacc = num(h?.wacc ?? h?.buyPrice ?? h?.avgPrice, 100);
    const ltp = num(live.ltp ?? h?.currentLtp ?? h?.ltp, wacc);
    const sector = String(live.sector || h?.sector || 'Others').trim();
    const cost = +(units * wacc).toFixed(2);
    const value = +(units * ltp).toFixed(2);
    const unrealizedPnl = +(value - cost).toFixed(2);
    const pnlPct = cost > 0 ? +((unrealizedPnl / cost) * 100).toFixed(2) : 0;

    // Holding period & 365-day CGT countdown (5.0% ST -> 3.75% LT)
    let holdingDays = num(h?.holdingDays, null);
    if (holdingDays == null && h?.purchaseDate) {
      const pMs = new Date(h.purchaseDate).getTime();
      if (Number.isFinite(pMs)) {
        holdingDays = Math.max(0, Math.floor((nowMs - pMs) / 86_400_000));
      }
    }
    const isLongTerm = holdingDays != null ? holdingDays > 365 : false;
    const daysToLongTerm = holdingDays != null ? Math.max(0, 366 - holdingDays) : null;
    const taxableGain = Math.max(0, unrealizedPnl);
    const currentCgtRate = isLongTerm ? LT_CGT : ST_CGT;
    const currentCgtNpr = +(taxableGain * currentCgtRate).toFixed(2);
    const potentialTaxSavingsNpr = !isLongTerm && taxableGain > 0
      ? +(taxableGain * (ST_CGT - LT_CGT)).toFixed(2)
      : 0;

    // 1.5x ATR Stop Risk
    const atrPct = num(live.atrPct, 3.0);
    const atrRs = num(live.atr14, +(ltp * (atrPct / 100)).toFixed(2));
    const stopPrice = +(Math.max(1, ltp - atrRs * 1.5)).toFixed(1);
    const atrRiskNpr = +(Math.max(0, (ltp - stopPrice) * units)).toFixed(2);

    totalCost += cost;
    totalValue += value;
    totalUnrealizedGain += unrealizedPnl;
    totalPotentialTaxSavingsNpr += potentialTaxSavingsNpr;
    totalAtrRiskNpr += atrRiskNpr;

    sectorTotals.set(sector, (sectorTotals.get(sector) || 0) + value);

    items.push({
      symbol,
      sector,
      units,
      wacc: +wacc.toFixed(2),
      ltp: +ltp.toFixed(2),
      cost,
      value,
      unrealizedPnl,
      pnlPct,
      holdingDays,
      isLongTerm,
      daysToLongTerm,
      cgtStatus: holdingDays == null ? 'Purchase Date Unset' : isLongTerm ? 'Long-Term (3.75%)' : `${daysToLongTerm}d to 3.75% LT`,
      currentCgtNpr,
      potentialTaxSavingsNpr,
      atrStopPrice: stopPrice,
      atrRiskNpr,
    });
  }

  const sectorBreakdown = Array.from(sectorTotals.entries())
    .map(([sector, value]) => ({
      sector,
      value: +value.toFixed(2),
      weightPct: totalValue > 0 ? +((value / totalValue) * 100).toFixed(1) : 0,
    }))
    .sort((a, b) => b.value - a.value);

  const topSector = sectorBreakdown[0] || null;
  const concentrationWarning = topSector && topSector.weightPct > 35
    ? `High sector concentration: ${topSector.sector} accounts for ${topSector.weightPct}% of portfolio (> 35% prudent cap).`
    : null;

  const soonToLongTerm = items
    .filter((i) => !i.isLongTerm && i.daysToLongTerm != null && i.daysToLongTerm <= 45 && i.potentialTaxSavingsNpr > 0)
    .sort((a, b) => a.daysToLongTerm - b.daysToLongTerm);

  return {
    summary: {
      holdingsCount: items.length,
      totalCost: +totalCost.toFixed(2),
      totalValue: +totalValue.toFixed(2),
      totalUnrealizedGain: +totalUnrealizedGain.toFixed(2),
      totalReturnPct: totalCost > 0 ? +((totalUnrealizedGain / totalCost) * 100).toFixed(2) : 0,
      totalPotentialTaxSavingsNpr: +totalPotentialTaxSavingsNpr.toFixed(2),
      totalAtrRiskNpr: +totalAtrRiskNpr.toFixed(2),
      atrRiskPctOfPortfolio: totalValue > 0 ? +((totalAtrRiskNpr / totalValue) * 100).toFixed(2) : 0,
    },
    concentrationWarning,
    sectorBreakdown,
    soonToLongTerm,
    items: items.sort((a, b) => b.value - a.value),
  };
}
