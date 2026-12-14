import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';

import { calculateStockMetrics } from '../src/utils/stockMetrics.js';
import { calculateFundamentalSummary } from '../src/utils/fundamentals.js';
import { analyzeOrderBookMicrostructure } from '../src/utils/depthDecisionEngine.js';
import { normalizeDividendApiPayload } from '../src/utils/dividendHistory.js';

test('1. normalizeDividendApiPayload handles both unwrapped _proxyFetch payloads and {success, data} envelopes', () => {
  assert.equal(typeof normalizeDividendApiPayload, 'function', 'dividendHistory.js must export normalizeDividendApiPayload');

  const unwrapped = normalizeDividendApiPayload('SHINE', {
    symbol: 'SHINE',
    dividends: [
      { fiscalYear: 'FY 082-083', cashDividend: 10, bonusShare: 6, rightShare: 0, totalYield: 16, source: 'sharesansar' }
    ],
    totalEntries: 1,
    fetchedAt: '2026-12-14T01:37:00Z'
  });
  assert.equal(unwrapped.real, true);
  assert.equal(unwrapped.dividends.length, 1);
  assert.equal(unwrapped.error, null);

  const wrapped = normalizeDividendApiPayload('SHINE', {
    success: true,
    data: {
      symbol: 'SHINE',
      dividends: [
        { fiscalYear: 'FY 081-082', cashDividend: 10, bonusShare: 3, rightShare: 0, totalYield: 13 }
      ]
    }
  });
  assert.equal(wrapped.real, true);
  assert.equal(wrapped.dividends.length, 1);
});

test('2. calculateStockMetrics always returns integer kitta for listedShares (never fractional shares like 53232910.94)', () => {
  const m1 = calculateStockMetrics({
    symbol: 'SHINE',
    ltp: 408,
    listedShares: 53232910.94,
    paidUpCapital: 5323291200,
    promoterShares: 27148785,
    publicShares: 26084127,
    promoterPercentage: 51,
    publicPercentage: 49,
  }, []);
  assert.equal(Number.isInteger(m1.listedShares), true, `listedShares must be an integer, got ${m1.listedShares}`);
  assert.equal(m1.listedShares, 53232912);

  const m2 = calculateStockMetrics({
    symbol: 'FRACTEST',
    ltp: 500,
    listedShares: 12345678.64,
  }, []);
  assert.equal(Number.isInteger(m2.listedShares), true);
  assert.equal(m2.listedShares, 12345679);
});

test('3. calculateFundamentalSummary keeps bookValue/bvps consistent and derives dividendYield from cashDiv when absent', () => {
  const summary = calculateFundamentalSummary({
    symbol: 'SHINE',
    sector: 'Development Banks',
    ltp: 408,
    eps: 14.85,
    bookValue: 143.35,
    bvps: 156.3, // Stale bvps must not override canonical bookValue
    cashDiv: 10,
    bonusShare: 6,
  });
  assert.equal(summary.bvps, 143.35);
  assert.equal(summary.pbv, 2.85);
  assert.equal(summary.roe, 10.36);
  assert.ok(summary.divYield > 2.4 && summary.divYield < 2.5, `Expected cash dividend yield ~2.45%, got ${summary.divYield}`);
});

test('4. analyzeOrderBookMicrostructure never produces false -100% Live Tape CVD on synthetic closed-market VAP depth with asks=[]', () => {
  const micro = analyzeOrderBookMicrostructure(
    {
      isOffMarket: true,
      isSynthetic: true,
      source: 'floorsheet_vap_depth',
      bids: [
        { price: 408, qty: 1059, orders: 8 },
        { price: 407, qty: 4693, orders: 11 },
      ],
      asks: [],
      ltp: 408,
    },
    [
      { rate: 406, qty: 500 },
      { rate: 407, qty: 800 },
      { rate: 408, qty: 1000 },
    ],
    408
  );
  assert.equal(micro.hasLiveBook, false);
  assert.ok(micro.signedCvd.cvdPct > -50, `Rising/mixed prices on closed book must never yield fake -100% CVD, got ${micro.signedCvd.cvdPct}`);
});

test('5. UI components enforce consistency invariants across tabs and eliminate known mislabels', () => {
  const servicesSrc = fs.readFileSync('src/components/services.tsx', 'utf8');
  assert.equal(/BCR3 Sell:/.test(servicesSrc), false, 'services.tsx must label SCR3 Sell, never BCR3 Sell');

  const yanSrc = fs.readFileSync('src/components/StockYanAnalyticsCard.jsx', 'utf8');
  assert.ok(/scr3|isInstitutionalDumping|totalSell/i.test(yanSrc), 'StockYanAnalyticsCard must account for seller concentration (SCR3) before declaring Float Cornering');

  const reportsSrc = fs.readFileSync('src/components/StockReportsAnnouncementsCard.jsx', 'utf8');
  assert.equal(/Recent \(\{r\.freshness\.ageDays\}d\)/.test(reportsSrc), false, 'Should label quarter-end age unambiguously instead of Recent (Xd)');

  const detailSrc = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');
  assert.ok(/bvps:\s*bookValue/.test(detailSrc), 'StockDetailModal resolvedStock must synchronize bvps with canonical bookValue');
  assert.ok(/Piotroski \{piotroskiScore\.totalCriteria \|\| 9\}-Point Financial Health Score/.test(detailSrc), 'Piotroski header must reflect dynamic totalCriteria (9 or 10)');
  assert.ok(/VAP Liquidity Proxy \(Ask Closed\)/.test(detailSrc), 'Market Depth closed synthetic book must not falsely claim Demand Heavy with asks=[]');

  const hubSrc = fs.readFileSync('src/components/StockInformationHubModal.tsx', 'utf8');
  assert.ok(/isMarketOpen\(\)\s*\?\s*0\s*:\s*1/.test(hubSrc), 'Volume Profile must default to Day 1 Settled EOD when market is closed');

  const brokerTabSrc = fs.readFileSync('src/components/StockBrokerAnalysisTab.jsx', 'utf8');
  assert.ok(/isSessionCardView[\s\S]{0,200}(totalVolume|sessionBuy)/.test(brokerTabSrc), 'Top 5 session cards must use session traded volume denominator consistently');
});

test('6. Candlesticks and multi-year Price History default to all trading dates and allow >500 days', () => {
  const gaugeSrc = fs.readFileSync('src/components/StockTechnicalGaugeCard.jsx', 'utf8');
  assert.ok(/useState\(['"]all_dates['"]\)/.test(gaugeSrc), 'Candlestick Pattern Recognition should default to all_dates so non-pattern trading dates are visible');

  const serverSrc = fs.readFileSync('proxy/server.mjs', 'utf8');
  assert.equal(/Math\.min\(Math\.max\(parseInt\(req\.query\.length \|\| '365', 10\), 1\), 500\)/.test(serverSrc), false, '/api/price-history must not cap requested length at 500 days');

  const detailSrc = fs.readFileSync('src/components/StockDetailModal.jsx', 'utf8');
  assert.equal(/historyTimeframe === '2Y' \|\| historyTimeframe === 'All'\) days = 500/.test(detailSrc), false, 'Price History 2Y/All must not truncate at 500 days');
});
