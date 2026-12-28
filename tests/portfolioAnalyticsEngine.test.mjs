import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateWatchlistTelemetryRow,
  buildMultiStockComparisonMatrix,
  evaluateSmartAlertRule,
  computePortfolioTaxXRay,
} from '../src/utils/portfolioAnalyticsEngine.js';

test('Watchlist telemetry classifies Breakout, Strong Buyers, and Support Distance accurately', () => {
  const row = evaluateWatchlistTelemetryRow({
    symbol: 'SHIVM',
    ltp: 540,
    ema20: 520,
    sma50: 500,
    pChange: 3.2,
    volumeSurgeRatio: 1.8,
    bcr3BuyPct: 48,
    scr3SellPct: 26,
    operatorCostFloor: 525,
  });
  assert.equal(row.edgeLabel, 'Breakout');
  assert.equal(row.edgeTone, 'bullish');
  assert.equal(row.domLabel, 'Strong Buyers');
  assert.equal(row.domSpread, 22);
  assert.equal(row.nearestSupport, 525);
  assert.ok(row.supportDistPct > 2 && row.supportDistPct < 3.5);
});

test('Multi-stock comparison matrix ranks best-in-row leaders and NRB safety accurately', () => {
  const matrix = buildMultiStockComparisonMatrix([
    { symbol: 'NABIL', sector: 'Commercial Banks', ltp: 550, pChange: 1.5, eps: 28, pe: 19.6, bookValue: 220, roe: 13.2, rsi: 58, volumeSurgeRatio: 1.4, bcr3BuyPct: 45, scr3SellPct: 25, technicalScore: 76, npl: 2.1, car: 12.4, cdRatio: 82 },
    { symbol: 'WEAKBK', sector: 'Commercial Banks', ltp: 310, pChange: -1.0, eps: 12, pe: 25.8, bookValue: 160, roe: 7.5, rsi: 42, volumeSurgeRatio: 0.8, bcr3BuyPct: 22, scr3SellPct: 40, technicalScore: 44, npl: 5.8, car: 10.2, cdRatio: 89 },
  ]);
  assert.equal(matrix.stocks.length, 2);
  const epsRow = matrix.rows.find((r) => r.key === 'eps');
  assert.equal(epsRow.bestIdx, 0, 'NABIL wins EPS row');
  const peRow = matrix.rows.find((r) => r.key === 'pe');
  assert.equal(peRow.bestIdx, 0, 'Lower positive P/E wins');
  const nrbRow = matrix.rows.find((r) => r.key === 'nrbSafety');
  assert.equal(nrbRow.cells[0].display, 'Pass (NRB Safe)');
  assert.notEqual(nrbRow.cells[1].display, 'Pass (NRB Safe)');
  assert.ok(matrix.winCounts[0].wins > matrix.winCounts[1].wins);
});

test('Smart signal alert evaluator handles Price, RSI, Broker Dominance, and Near Support rules', () => {
  const stock = {
    symbol: 'CHCL',
    ltp: 510,
    rsi: 29.5,
    bcr3BuyPct: 47,
    scr3SellPct: 29,
    operatorCostFloor: 500,
  };
  assert.equal(evaluateSmartAlertRule({ dir: 'above', level: 505 }, stock).triggered, true);
  assert.equal(evaluateSmartAlertRule({ dir: 'below', level: 505 }, stock).triggered, false);
  assert.equal(evaluateSmartAlertRule({ dir: 'rsi_below', level: 32 }, stock).triggered, true);
  assert.equal(evaluateSmartAlertRule({ dir: 'rsi_above', level: 70 }, stock).triggered, false);
  assert.equal(evaluateSmartAlertRule({ dir: 'broker_buyer_control', level: 10 }, stock).triggered, true);
  assert.equal(evaluateSmartAlertRule({ dir: 'near_support', level: 3.0 }, stock).triggered, true);
});

test('Portfolio Tax X-Ray computes sector concentration, 365-day CGT savings (5%->3.75%), and ATR risk', () => {
  const holdings = [
    { symbol: 'NABIL', units: 200, wacc: 450, purchaseDate: '2026-01-15' }, // ~347 days on 2026-12-28 (19d to LT!)
    { symbol: 'CHCL', units: 100, wacc: 400, purchaseDate: '2025-05-01' },  // > 365 days -> LT eligible (3.75%)
  ];
  const market = [
    { symbol: 'NABIL', sector: 'Commercial Banks', ltp: 550, atr14: 12 },
    { symbol: 'CHCL', sector: 'Hydro Power', ltp: 500, atr14: 15 },
  ];
  const xray = computePortfolioTaxXRay(holdings, market, new Date('2026-12-28T00:00:00Z'));
  assert.equal(xray.summary.holdingsCount, 2);
  assert.equal(xray.summary.totalValue, 160000);
  assert.equal(xray.summary.totalCost, 130000);
  assert.equal(xray.summary.totalUnrealizedGain, 30000);
  // NABIL gain = 20,000; ST->LT saving = 1.25% = Rs. 250. CHCL is already LT -> 0 additional saving
  assert.equal(xray.summary.totalPotentialTaxSavingsNpr, 250);
  assert.equal(xray.soonToLongTerm.length, 1);
  assert.equal(xray.soonToLongTerm[0].symbol, 'NABIL');
  // NABIL weight = 110k / 160k = 68.8% > 35% -> concentration warning triggered
  assert.ok(xray.concentrationWarning && xray.concentrationWarning.includes('Commercial Banks'));
  // ATR risk: NABIL 200 * (1.5 * 12 = 18) = 3600; CHCL 100 * (1.5 * 15 = 22.5) = 2250 => 5850
  assert.equal(xray.summary.totalAtrRiskNpr, 5850);
});
