import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { syncLastKnownMarketFromDb } from '../proxy/utils/marketSnapshotSync.mjs';

function createTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lkm-sync-'));
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE daily_stock_summary (
      trade_date TEXT,
      symbol TEXT,
      open_price REAL,
      high_price REAL,
      low_price REAL,
      close_price REAL,
      total_volume INTEGER,
      total_turnover REAL,
      is_quarantined INTEGER DEFAULT 0
    );
  `);
  db.prepare(`
    INSERT INTO daily_stock_summary (trade_date, symbol, open_price, high_price, low_price, close_price, total_volume, total_turnover, is_quarantined)
    VALUES
      ('2026-12-03', 'SPC', 420, 425, 418, 424.9, 3621, 1529000, 0),
      ('2026-12-07', 'SPC', 418, 424, 416.1, 421.9, 3535, 1486000, 0),
      ('2026-12-07', 'NABIL', 500, 505, 498, 502, 10000, 5020000, 0)
  `).run();

  const stockmapPath = path.join(dir, 'stockmap.json');
  fs.writeFileSync(stockmapPath, JSON.stringify({
    SPC: { name: 'Samling Power Company Limited', sector: 'Hydro Power' },
    NABIL: { name: 'Nabil Bank Limited', sector: 'Commercial Banks' }
  }));

  const snapshotPath = path.join(dir, 'last_known_market.json');
  fs.writeFileSync(snapshotPath, JSON.stringify({
    date: '2026-12-03',
    timestamp: 1700000000000,
    savedAt: '2026-12-03T11:24:18.050Z',
    summary: [
      { detail: 'Total Turnover Rs:', value: 4346431093.32 },
      { detail: 'Total Market Capitalization Rs:', value: 4537470177196.5 }
    ],
    indices: [
      { id: 58, index: 'NEPSE Index', generatedTime: '2026-12-03T15:00:00', close: 2631.64, currentValue: 2624.94, change: -6.7, perChange: -0.25 }
    ],
    todayPrices: []
  }));

  return { dir, db, stockmapPath, snapshotPath };
}

test('syncLastKnownMarketFromDb updates stale snapshot to latest DB date with Chukul NEPSE index', async () => {
  const { dir, db, stockmapPath, snapshotPath } = createTempEnv();
  try {
    const mockFetchIndex = async () => ({
      data: {
        t: [
          Math.floor(Date.parse('2026-12-03T09:15:00Z') / 1000),
          Math.floor(Date.parse('2026-12-07T09:15:00Z') / 1000)
        ],
        o: [2631.64, 2624.94],
        h: [2633.33, 2630.00],
        l: [2619.31, 2605.00],
        c: [2624.94, 2610.50]
      }
    });

    const result = await syncLastKnownMarketFromDb({
      db,
      stockmapPath,
      snapshotPath,
      fetchIndexFn: mockFetchIndex
    });

    assert.equal(result.updated, true);
    assert.equal(result.date, '2026-12-07');

    const written = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
    assert.equal(written.date, '2026-12-07');
    assert.equal(written.todayPrices.length, 2);

    const spc = written.todayPrices.find(p => p.symbol === 'SPC');
    assert.equal(spc.ltp, 421.9);
    assert.equal(spc.previousClose, 424.9);
    assert.equal(spc.change, -3);
    assert.equal(spc.securityName, 'Samling Power Company Limited');

    const nepse = written.indices.find(i => i.index === 'NEPSE Index');
    assert.equal(nepse.currentValue, 2610.50);
    assert.equal(nepse.previousClose, 2624.94);
    assert.equal(nepse.generatedTime, '2026-12-07T15:00:00');

    const turnoverItem = written.summary.find(s => s.detail === 'Total Turnover Rs:');
    assert.equal(turnoverItem.value, 6506000);
    const mcapItem = written.summary.find(s => s.detail === 'Total Market Capitalization Rs:');
    assert.equal(mcapItem.value, 4537470177196.5);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('syncLastKnownMarketFromDb skips when snapshot is already at or ahead of targetDate with full todayPrices', async () => {
  const { dir, db, stockmapPath, snapshotPath } = createTempEnv();
  try {
    const existing = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
    existing.date = '2026-12-07';
    existing.indices[0].generatedTime = '2026-12-07T15:00:00';
    existing.todayPrices = Array.from({ length: 120 }, (_, i) => ({ symbol: `SYM${i}`, ltp: 100 }));
    fs.writeFileSync(snapshotPath, JSON.stringify(existing));

    const result = await syncLastKnownMarketFromDb({ db, stockmapPath, snapshotPath });
    assert.equal(result.updated, false);
    assert.equal(result.reason, 'already_up_to_date');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
