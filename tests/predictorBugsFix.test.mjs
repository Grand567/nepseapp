import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';

import {
  computeSqlBrokerSummaryMetrics,
} from '../proxy/brokerVault.mjs';
import {
  computeStockFeatures,
  computeFloatDivergence,
  getPoliticalEventFlag,
} from '../proxy/quant/featureEngine.mjs';
import {
  setMacroCache,
  getMacroCache,
  hasMacroCache,
} from '../proxy/quant/macroCache.mjs';

test('Step 1: computeSqlBrokerSummaryMetrics populates bcr3SellPct, bcr5BuyPct, adSignal, adRatio, nbar, and smartMoneyNetFlowPct', () => {
  const item = {
    totalVolume: 10000,
    allBuyers: [
      { broker: '58', buyQty: 1000, netQty: -4000 },
      { broker: '49', buyQty: 1500, netQty: -2500 },
      { broker: '44', buyQty: 1200, netQty: -1800 },
      { broker: '10', buyQty: 2200, netQty: 2200 },
      { broker: '11', buyQty: 2100, netQty: 2100 },
      { broker: '12', buyQty: 2000, netQty: 2000 },
    ],
    allSellers: [
      { broker: '58', sellQty: 5000, netQty: -4000 },
      { broker: '49', sellQty: 4000, netQty: -2500 },
      { broker: '44', sellQty: 3000, netQty: -1800 },
    ],
  };

  const out = computeSqlBrokerSummaryMetrics(item);
  assert.ok(out.bcr3BuyPct > 0);
  assert.ok(out.bcr5BuyPct > out.bcr3BuyPct);
  assert.ok(out.bcr3SellPct > 60, `Expected high sell concentration, got ${out.bcr3SellPct}`);
  assert.equal(out.adSignal, 'Distribution');
  assert.ok(out.adRatio < 0);
  assert.ok(out.smartMoneyNetFlowPct < 0);
  assert.ok(out.nbar < 1);
});

test('Step 1: computeStockFeatures reads corporate action catalyst from SQLite when Postgres pool is null', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'feat-ca-test-'));
  const dbPath = path.join(tmpDir, 'ledger.db');
  const testDb = new Database(dbPath);
  try {
    testDb.exec(`
      CREATE TABLE daily_stock_summary (
        trade_date TEXT, symbol TEXT, open_price REAL, high_price REAL, low_price REAL,
        close_price REAL, total_volume REAL, total_turnover REAL
      );
      CREATE TABLE scrip_corporate_actions (
        id INTEGER PRIMARY KEY, symbol TEXT, fiscal_year TEXT, bonus_share_pct REAL,
        cash_dividend_pct REAL, total_dividend_pct REAL, right_share_ratio TEXT,
        book_close_date TEXT, status TEXT
      );
    `);
    for (let i = 0; i < 25; i++) {
      const dt = `2026-11-${String(i + 1).padStart(2, '0')}`;
      testDb.prepare(`INSERT INTO daily_stock_summary VALUES (?, ?, 500, 505, 495, ?, 20000, 10000000)`).run(dt, 'NTC', 500 + i);
    }
    testDb.prepare(`INSERT INTO scrip_corporate_actions (symbol, fiscal_year, bonus_share_pct, cash_dividend_pct, total_dividend_pct, book_close_date, status) VALUES ('NTC', '2082/83', 10, 15, 25, '2026-11-20', 'Approved')`).run();

    const feat = await computeStockFeatures('NTC', 30, null, { sqliteDb: testDb });
    assert.ok(feat, 'Expected features for NTC');
    assert.ok(feat.corporate_action_flag, 'Expected SQLite corporate_action_flag to be populated');
  } finally {
    testDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Step 4: getPoliticalEventFlag detects regulatory/policy signals when Postgres pool is absent', async () => {
  const res = await getPoliticalEventFlag('2026-12-02', {
    skipPool: true,
    newsItems: [
      { headline: 'NRB issues new monetary policy circular tightening CD ratio rules', category: 'nrb_policy' },
      { headline: 'Market reacts to SEBON margin lending directive', category: 'regulatory' },
    ],
  });
  assert.equal(res.flagged, true);
  assert.ok(res.severity >= 1);
  assert.equal(res.source, 'news_policy_monitor');
  assert.ok(res.description.length > 0);
});

test('Step 4: computeFloatDivergence computes Float & Sensitive Float divergence from index array', () => {
  const res = computeFloatDivergence([
    { name: 'Float Index', pChange: -0.43, value: 175.2 },
    { name: 'Sensitive Float Index', pChange: -0.35, value: 142.1 },
  ], -1.45);
  assert.equal(res.floatPChange, -0.43);
  assert.equal(res.sensitiveFloatPChange, -0.35);
});

test('Step 4: setMacroCache persists NRB macro indicators to disk JSON', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'macro-persist-'));
  const file = path.join(tmpDir, 'macro.json');
  try {
    setMacroCache({ interest_rate_pct: 5.25, cpi_inflation_pct: 4.1 }, file);
    assert.equal(hasMacroCache(), true);
    const cur = getMacroCache();
    assert.equal(cur.interest_rate_pct, 5.25);
    assert.equal(cur.cpi_inflation_pct, 4.1);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.indicators.interest_rate_pct, 5.25);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
