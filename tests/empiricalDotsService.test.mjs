import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';

import {
  buildEmpiricalDotsSnapshot,
  getEmpiricalDotForSymbol,
  exportEmpiricalDotsSnapshot,
  clearEmpiricalDotsCache,
} from '../proxy/utils/empiricalDotsService.mjs';

function makeTempFixture() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emp-dots-test-'));
  const dbPath = path.join(tmpDir, 'ledger.db');
  const brokerDir = path.join(tmpDir, 'broker_alltime');
  const divPath = path.join(tmpDir, 'nepse_all_dividends.json');
  const nepseBaselinePath = path.join(tmpDir, 'nepse_index_baseline.json');
  const outSnapshotPath = path.join(tmpDir, 'empirical_dots_latest.json');
  fs.mkdirSync(brokerDir, { recursive: true });

  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE daily_stock_summary (
      trade_date TEXT NOT NULL,
      symbol TEXT NOT NULL,
      open_price REAL,
      high_price REAL,
      low_price REAL,
      close_price REAL,
      total_volume REAL,
      total_turnover REAL,
      is_quarantined INTEGER DEFAULT 0,
      PRIMARY KEY (trade_date, symbol)
    );
    CREATE TABLE scrip_fundamentals (
      symbol TEXT PRIMARY KEY,
      sector TEXT,
      eps_ttm REAL,
      roe_pct REAL,
      npl_pct REAL,
      car_pct REAL
    );
    CREATE TABLE scrip_corporate_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      fiscal_year TEXT,
      bonus_share_pct REAL,
      cash_dividend_pct REAL,
      total_dividend_pct REAL,
      right_share_ratio TEXT,
      book_close_date TEXT,
      status TEXT
    );
    CREATE TABLE daily_broker_ledger (
      trade_date TEXT NOT NULL,
      symbol TEXT NOT NULL,
      broker_id TEXT NOT NULL,
      buy_vol REAL DEFAULT 0,
      sell_vol REAL DEFAULT 0,
      buy_amt REAL DEFAULT 0,
      sell_amt REAL DEFAULT 0,
      trades_count INTEGER DEFAULT 0,
      PRIMARY KEY (trade_date, symbol, broker_id)
    );
  `);

  // Generate 75 trading dates ending 2026-12-01
  const dates = [];
  const start = new Date('2026-08-10T00:00:00Z');
  while (dates.length < 75) {
    const dow = start.getUTCDay();
    if (dow !== 5 && dow !== 6) {
      dates.push(start.toISOString().slice(0, 10));
    }
    start.setUTCDate(start.getUTCDate() + 1);
  }

  const insertSummary = db.prepare(`
    INSERT INTO daily_stock_summary (trade_date, symbol, open_price, high_price, low_price, close_price, total_volume, total_turnover, is_quarantined)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
  `);

  const nepseBars = [];
  const acmeRollup = {};
  const dumpRollup = {};

  const populate = db.transaction(() => {
    for (let i = 0; i < dates.length; i++) {
      const d = dates[i];
      const idxClose = 2600 - (i * 1.2); // Mild market pullback
      nepseBars.push({ date: d, open: idxClose, high: idxClose + 5, low: idxClose - 5, close: idxClose });
      insertSummary.run(d, 'NEPSE', idxClose, idxClose + 5, idxClose - 5, idxClose, 1000000, 500000000);

      // ACME: tight coiled accumulation decoupling from falling market, Rs 25M/day turnover
      const acmeBase = i < 55 ? 400 + (i * 0.4) : 422 + ((i - 55) * 0.5);
      const acmeHigh = acmeBase + 4;
      const acmeLow = acmeBase - 3;
      const acmeVol = 60000;
      const acmeTurnover = acmeVol * acmeBase; // ~25.5M
      insertSummary.run(d, 'ACME', acmeBase, acmeHigh, acmeLow, acmeBase, acmeVol, acmeTurnover);

      // Non-equity bond must be filtered out
      insertSummary.run(d, 'ACMED89', 1000, 1005, 995, 1000, 5000, 5000000);

      // DISTX: earlier accumulation by whales, followed by heavy distribution into retail
      const dumpClose = 350 - (i > 60 ? (i - 60) * 1.5 : 0);
      insertSummary.run(d, 'DISTX', dumpClose, dumpClose + 5, dumpClose - 5, dumpClose, 30000, 10000000);

      if (i >= 25) {
        acmeRollup[d] = {
          '58': [25000, 500, 25000 * acmeBase, 500 * acmeBase, 40],
          '49': [12000, 500, 12000 * acmeBase, 500 * acmeBase, 20],
          '44': [9000, 500, 9000 * acmeBase, 500 * acmeBase, 15],
          '10': [0, 7500, 0, 7500 * acmeBase, 0],
          '11': [0, 7500, 0, 7500 * acmeBase, 0],
          '12': [0, 7500, 0, 7500 * acmeBase, 0],
          '13': [0, 7500, 0, 7500 * acmeBase, 0],
          '14': [0, 7500, 0, 7500 * acmeBase, 0],
          '15': [0, 7000, 0, 7000 * acmeBase, 0],
        };
        if (i < 55) {
          dumpRollup[d] = {
            '58': [12000, 0, 12000 * dumpClose, 0, 15],
            '49': [9000, 0, 9000 * dumpClose, 0, 12],
            '44': [7000, 0, 7000 * dumpClose, 0, 10],
            '22': [0, 14000, 0, 14000 * dumpClose, 0],
            '23': [0, 14000, 0, 14000 * dumpClose, 0],
          };
        } else {
          dumpRollup[d] = {
            '58': [0, 12000, 0, 12000 * dumpClose, 0],
            '49': [0, 9000, 0, 9000 * dumpClose, 0],
            '44': [0, 7000, 0, 7000 * dumpClose, 0],
            '22': [5000, 0, 5000 * dumpClose, 0, 8],
            '23': [5000, 0, 5000 * dumpClose, 0, 8],
            '24': [5000, 0, 5000 * dumpClose, 0, 8],
            '25': [5000, 0, 5000 * dumpClose, 0, 8],
            '26': [4000, 0, 4000 * dumpClose, 0, 6],
            '27': [4000, 0, 4000 * dumpClose, 0, 6],
          };
        }
      }
    }
  });
  populate();

  db.prepare(`INSERT INTO scrip_fundamentals (symbol, sector, eps_ttm, roe_pct, npl_pct, car_pct) VALUES (?, ?, ?, ?, ?, ?)`)
    .run('ACME', 'Commercial Banks', 32, 16, 1.8, 13.5);
  db.prepare(`INSERT INTO scrip_fundamentals (symbol, sector, eps_ttm, roe_pct, npl_pct, car_pct) VALUES (?, ?, ?, ?, ?, ?)`)
    .run('DISTX', 'Hydropower', 10, 8, null, null);

  fs.writeFileSync(path.join(brokerDir, 'ACME.json'), JSON.stringify({
    symbol: 'ACME',
    latestDate: dates[dates.length - 1],
    dailyRollup: acmeRollup,
  }));
  fs.writeFileSync(path.join(brokerDir, 'DISTX.json'), JSON.stringify({
    symbol: 'DISTX',
    latestDate: dates[dates.length - 1],
    dailyRollup: dumpRollup,
  }));

  fs.writeFileSync(divPath, JSON.stringify({
    ACME: [
      { fiscalYear: '2081/82', bonusShare: 15, cashDividend: 5, bookClosure: '2026-01-15' },
    ],
  }));
  fs.writeFileSync(nepseBaselinePath, JSON.stringify(nepseBars));

  return {
    tmpDir,
    db,
    brokerDir,
    divPath,
    nepseBaselinePath,
    outSnapshotPath,
    latestDate: dates[dates.length - 1],
    cleanup() {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('buildEmpiricalDotsSnapshot scans pure equities, excludes debentures, ranks ACME as STRONG_BUY and flags DISTX', () => {
  clearEmpiricalDotsCache();
  const fx = makeTempFixture();
  try {
    const snap = buildEmpiricalDotsSnapshot({
      db: fx.db,
      brokerAllTimeDir: fx.brokerDir,
      dividendsPath: fx.divPath,
      nepseBaselinePath: fx.nepseBaselinePath,
      forceRefresh: true,
    });

    assert.equal(snap.success, true);
    assert.equal(snap.modelVersion, 'empirical-dots-v1');
    assert.equal(snap.asOfDate, fx.latestDate);
    assert.equal(snap.summary.scannedCount, 2, 'Debenture ACMED89 must be excluded');
    assert.ok(snap.stocks.ACME, 'ACME prediction should exist');
    assert.equal(snap.stocks.ACMED89, undefined, 'Debenture must not appear in snapshot');
    assert.equal(snap.stocks.ACME.stance, 'STRONG_BUY');
    assert.ok(snap.stocks.ACME.matchedPatterns.includes('M1_CORE_DOTS'));
    assert.equal(snap.stocks.ACME.sector, 'Commercial Banks');

    assert.ok(snap.topSignals.some((s) => s.symbol === 'ACME'));
    assert.equal(snap.stocks.DISTX.stance, 'EXIT_DISTRIBUTION');
    assert.ok(snap.distributionWarnings.some((w) => w.symbol === 'DISTX'));
  } finally {
    fx.cleanup();
  }
});

test('getEmpiricalDotForSymbol handles symbol sanitization and unknown symbols safely', () => {
  clearEmpiricalDotsCache();
  const fx = makeTempFixture();
  try {
    const res = getEmpiricalDotForSymbol(' acme ', {
      db: fx.db,
      brokerAllTimeDir: fx.brokerDir,
      dividendsPath: fx.divPath,
      nepseBaselinePath: fx.nepseBaselinePath,
      forceRefresh: true,
    });
    assert.equal(res.found, true);
    assert.equal(res.prediction.symbol, 'ACME');
    assert.equal(res.prediction.stance, 'STRONG_BUY');

    const missing = getEmpiricalDotForSymbol('NONEXISTENT', {
      db: fx.db,
      brokerAllTimeDir: fx.brokerDir,
      dividendsPath: fx.divPath,
      nepseBaselinePath: fx.nepseBaselinePath,
    });
    assert.equal(missing.found, false);
    assert.equal(missing.prediction, null);
  } finally {
    fx.cleanup();
  }
});

test('exportEmpiricalDotsSnapshot writes compact atomic JSON file', () => {
  clearEmpiricalDotsCache();
  const fx = makeTempFixture();
  try {
    const result = exportEmpiricalDotsSnapshot({
      db: fx.db,
      brokerAllTimeDir: fx.brokerDir,
      dividendsPath: fx.divPath,
      nepseBaselinePath: fx.nepseBaselinePath,
      outputPath: fx.outSnapshotPath,
      forceRefresh: true,
    });
    assert.equal(fs.existsSync(fx.outSnapshotPath), true);
    const parsed = JSON.parse(fs.readFileSync(fx.outSnapshotPath, 'utf8'));
    assert.equal(parsed.asOfDate, fx.latestDate);
    assert.ok(parsed.stocks.ACME);
    assert.equal(result.outputPath, fx.outSnapshotPath);
  } finally {
    fx.cleanup();
  }
});
