import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import {
  mapSqliteFundamentalsRow,
  buildQuarterlyReportPayload
} from '../proxy/utils/liveFundamentalsFetcher.mjs';

test('mapSqliteFundamentalsRow maps canonical scrip_fundamentals columns accurately', () => {
  const row = {
    symbol: 'NABIL',
    sector: 'Commercial Banks',
    fiscal_quarter: 'Q4 2081/82',
    paid_up_capital: 27056997000,
    eps_ttm: 21.24,
    book_value_per_share: 157.16,
    roe_pct: 13.51,
    npl_pct: 1.42,
    car_pct: 12.85,
    distributable_eps: 14.5,
    release_date: '2025-08-10',
    updated_at: '2026-10-30 00:58:42'
  };

  const mapped = mapSqliteFundamentalsRow(row);
  assert.ok(mapped);
  assert.equal(mapped.eps, 21.24);
  assert.equal(mapped.bookValue, 157.16);
  assert.equal(mapped.paidUpCapital, 27056997000);
  assert.equal(mapped.roe, 13.51);
  assert.equal(mapped.npl, 1.42);
  assert.equal(mapped.car, 12.85);
  assert.equal(mapped.distributableEps, 14.5);
  assert.equal(mapped.fiscalYear, 'Q4 2081/82');
  assert.equal(mapped.reportDate, '2025-08-10');
  assert.equal(mapped.source, 'SQLite scrip_fundamentals');
});

test('mapSqliteFundamentalsRow handles zero paid_up_capital without fabricating 0 netProfit', () => {
  const row = {
    symbol: 'MANDU',
    fiscal_quarter: 'Q4 2081/82',
    paid_up_capital: 0,
    eps_ttm: 21.24,
    book_value_per_share: 157.16,
    roe_pct: 0,
    npl_pct: null,
    updated_at: '2026-10-30 00:58:42'
  };

  const mapped = mapSqliteFundamentalsRow(row);
  assert.equal(mapped.paidUpCapital, null);
  assert.equal(mapped.roe, 13.51);

  const payload = buildQuarterlyReportPayload('MANDU', mapped, { refDate: '2026-12-13' });
  assert.equal(payload.quarters.length, 1);
  assert.equal(payload.latest.quarter, 'Q4 2081/82');
  assert.equal(payload.latest.netWorth, 157.16);
  assert.equal(payload.latest.netProfit, null);
  assert.equal(payload.latest.reportDate, '2026-10-30');
  assert.equal(payload.latest.freshness?.isStale, true);
});

test('buildQuarterlyReportPayload carries valuation, BFI ratios and fresh vs stale flags', () => {
  const payload = buildQuarterlyReportPayload('NABIL', {
    eps: 26.4,
    pe: 19.5,
    bookValue: 210.2,
    pbv: 2.45,
    roe: 12.56,
    npl: 1.18,
    car: 13.1,
    distributableEps: 16.2,
    paidUpCapital: 27056997000,
    fiscalQuarter: 'Q1 2083/84',
    lastTradedOn: '2026-12-11',
    source: 'MeroLagani Live Quarterly'
  }, { refDate: '2026-12-13' });

  const q = payload.latest;
  assert.equal(q.quarter, 'Q1 2083/84');
  assert.equal(q.pe, 19.5);
  assert.equal(q.pbv, 2.45);
  assert.equal(q.roe, 12.56);
  assert.equal(q.npl, 1.18);
  assert.equal(q.car, 13.1);
  assert.equal(q.distributableEps, 16.2);
  assert.ok(q.netProfitCr > 0);
  assert.equal(q.freshness?.isStale, false);
});

test('mapSqliteFundamentalsRow works on real MANDU row from drabyashree_ledger.db', () => {
  const db = new Database('proxy/data/drabyashree_ledger.db', { readonly: true });
  const row = db.prepare('SELECT * FROM scrip_fundamentals WHERE UPPER(symbol) = ? LIMIT 1').get('MANDU');
  db.close();

  const mapped = mapSqliteFundamentalsRow(row);
  assert.ok(mapped);
  assert.equal(mapped.eps, 21.24);
  assert.equal(mapped.bookValue, 157.16);
  assert.equal(mapped.fiscalYear, 'Q4 2081/82');
  assert.equal(mapped.roe, 13.51);
});

test('mapSqliteFundamentalsRow returns null when both eps and book_value_per_share are missing', () => {
  assert.equal(mapSqliteFundamentalsRow(null), null);
  assert.equal(mapSqliteFundamentalsRow({ symbol: 'TEST', eps_ttm: null, book_value_per_share: null }), null);
});

test('StockReportsAnnouncementsCard displays enriched quarterly fields and staleness warning', () => {
  const src = fs.readFileSync(new URL('../src/components/StockReportsAnnouncementsCard.jsx', import.meta.url), 'utf8');
  for (const field of ['netProfit', 'paidUp', 'roe', 'npl', 'freshness', 'distributableEps']) {
    assert.ok(src.includes(field), `StockReportsAnnouncementsCard should wire ${field}`);
  }
});


test('buildQuarterlyReportPayload supports multi-quarter history with QoQ EPS delta', () => {
  const payload = buildQuarterlyReportPayload('NABIL', [
    {
      fiscalYear: 'Q1 2083/84',
      reportDate: '2026-11-15',
      eps: 26.4,
      bookValue: 210.2,
      roe: 12.56,
      npl: 1.18,
      source: 'MeroLagani Live Quarterly',
    },
    {
      fiscalYear: 'Q4 2082/83',
      reportDate: '2026-08-12',
      eps: 24.0,
      bookValue: 204.0,
      roe: 11.76,
      npl: 1.30,
      source: 'SQLite scrip_quarterly_history',
    },
  ], { refDate: '2026-12-13' });

  assert.equal(payload.quarters.length, 2);
  assert.equal(payload.latest.quarter, 'Q1 2083/84');
  assert.equal(payload.qoqEpsDelta, 2.4);
  assert.equal(payload.qoqEpsDeltaPct, 10.0);
});
