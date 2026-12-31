import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  getDistinctTradeDatesFast,
  getCutoffTradeDateFast,
  buildLatestDatesSkipScanSubquery,
} from '../proxy/utils/sqliteFastQueries.mjs';

function makeFixtureDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE daily_broker_ledger (
      trade_date TEXT NOT NULL,
      symbol TEXT NOT NULL,
      broker_id INTEGER NOT NULL,
      is_quarantined INTEGER DEFAULT 0,
      PRIMARY KEY (trade_date, symbol, broker_id)
    );
    CREATE TABLE daily_stock_summary (
      trade_date TEXT NOT NULL,
      symbol TEXT NOT NULL,
      is_quarantined INTEGER DEFAULT 0,
      calendar_status TEXT DEFAULT 'VALID',
      PRIMARY KEY (trade_date, symbol)
    );
    CREATE TABLE floorsheet_contracts (
      contract_no TEXT PRIMARY KEY,
      trade_date TEXT NOT NULL,
      symbol TEXT NOT NULL,
      is_quarantined INTEGER DEFAULT 0
    );
    CREATE INDEX idx_fc_date ON floorsheet_contracts(trade_date DESC);
  `);
  return db;
}

describe('sqliteFastQueries skip-scan helpers', () => {
  it('returns empty array on empty tables and rejects unknown tables', () => {
    const db = makeFixtureDb();
    assert.deepEqual(getDistinctTradeDatesFast(db, 'daily_broker_ledger', { limit: 10 }), []);
    assert.equal(getCutoffTradeDateFast(db, 'daily_broker_ledger', 5), null);
    assert.throws(() => getDistinctTradeDatesFast(db, 'users; DROP TABLE x;'));
    db.close();
  });

  it('matches SELECT DISTINCT exactly across quarantined, partial, and maxDate filters', () => {
    const db = makeFixtureDb();
    const insB = db.prepare('INSERT INTO daily_broker_ledger VALUES (?, ?, ?, ?)');
    insB.run('2026-12-01', 'NABIL', 1, 0);
    insB.run('2026-12-02', 'NABIL', 1, 1); // quarantined only
    insB.run('2026-12-03', 'NABIL', 1, 0);
    insB.run('2026-12-03', 'HDL', 2, 1);   // mixed day (still valid)
    insB.run('2026-12-04', 'NABIL', 1, 1); // quarantined head
    insB.run('2026-12-05', 'NABIL', 1, 0);

    const insS = db.prepare('INSERT INTO daily_stock_summary VALUES (?, ?, ?, ?)');
    insS.run('2026-12-01', 'NABIL', 0, 'VALID');
    insS.run('2026-12-02', 'NABIL', 0, 'PARTIAL_SESSION');
    insS.run('2026-12-03', 'NABIL', 1, 'VALID');
    insS.run('2026-12-04', 'NABIL', 0, 'VALID');
    insS.run('2026-12-05', 'NABIL', 0, 'VALID');

    const expectedAll = db.prepare('SELECT DISTINCT trade_date FROM daily_broker_ledger ORDER BY trade_date DESC LIMIT 10').all().map((r) => r.trade_date);
    assert.deepEqual(getDistinctTradeDatesFast(db, 'daily_broker_ledger', { limit: 10 }), expectedAll);

    const expectedNonQ = db.prepare('SELECT DISTINCT trade_date FROM daily_broker_ledger WHERE COALESCE(is_quarantined, 0) = 0 ORDER BY trade_date DESC LIMIT 2').all().map((r) => r.trade_date);
    assert.deepEqual(getDistinctTradeDatesFast(db, 'daily_broker_ledger', { limit: 2, nonQuarantined: true }), expectedNonQ);

    const expectedMax = db.prepare('SELECT DISTINCT trade_date FROM daily_broker_ledger WHERE trade_date <= ? AND COALESCE(is_quarantined, 0) = 0 ORDER BY trade_date DESC LIMIT 5').all('2026-12-03').map((r) => r.trade_date);
    assert.deepEqual(getDistinctTradeDatesFast(db, 'daily_broker_ledger', { limit: 5, maxDate: '2026-12-03', nonQuarantined: true }), expectedMax);

    const expectedSummary = db.prepare("SELECT DISTINCT trade_date FROM daily_stock_summary WHERE calendar_status != 'PARTIAL_SESSION' AND COALESCE(is_quarantined, 0) = 0 ORDER BY trade_date DESC LIMIT 10").all().map((r) => r.trade_date);
    assert.deepEqual(
      getDistinctTradeDatesFast(db, 'daily_stock_summary', { limit: 10, nonQuarantined: true, excludePartialSessions: true }),
      expectedSummary
    );

    assert.equal(getCutoffTradeDateFast(db, 'daily_broker_ledger', 2, { nonQuarantined: true }), '2026-12-03');
    db.close();
  });

  it('produces exact parity on the real drabyashree_ledger.db', () => {
    const db = new Database('proxy/data/drabyashree_ledger.db', { readonly: true });
    try {
      const origL = db.prepare('SELECT DISTINCT trade_date FROM daily_broker_ledger WHERE COALESCE(is_quarantined, 0) = 0 ORDER BY trade_date DESC LIMIT 30').all().map((r) => r.trade_date);
      const fastL = getDistinctTradeDatesFast(db, 'daily_broker_ledger', { limit: 30, nonQuarantined: true });
      assert.deepEqual(fastL, origL);

      const origC = db.prepare('SELECT DISTINCT trade_date FROM floorsheet_contracts ORDER BY trade_date DESC LIMIT 5').all().map((r) => r.trade_date);
      const fastC = getDistinctTradeDatesFast(db, 'floorsheet_contracts', { limit: 5 });
      assert.deepEqual(fastC, origC);

      const subSql = buildLatestDatesSkipScanSubquery('floorsheet_contracts', 5);
      const subDates = db.prepare(`SELECT dt FROM ${subSql}`).all().map((r) => r.dt);
      assert.deepEqual(subDates, origC);

      const origS = db.prepare("SELECT DISTINCT trade_date FROM daily_stock_summary WHERE calendar_status != 'PARTIAL_SESSION' AND COALESCE(is_quarantined, 0) = 0 ORDER BY trade_date DESC LIMIT 40").all().map((r) => r.trade_date);
      const fastS = getDistinctTradeDatesFast(db, 'daily_stock_summary', { limit: 40, nonQuarantined: true, excludePartialSessions: true });
      assert.deepEqual(fastS, origS);
    } finally {
      db.close();
    }
  });
});
