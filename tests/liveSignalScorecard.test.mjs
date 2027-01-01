// tests/liveSignalScorecard.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  summarizeHorizonReturns,
  evaluateSignalsAgainstPrices,
  computeLiveSignalScorecard,
  formatLiveScorecardTelegramLine,
} from '../proxy/utils/liveSignalScorecard.mjs';

const require = createRequire(import.meta.url);
const Database = require(path.resolve('proxy/node_modules/better-sqlite3'));

test('summarizeHorizonReturns computes exact WR, avg, profit factor, and drawdown', () => {
  const s = summarizeHorizonReturns([10, -5, 5, -2]);
  assert.equal(s.evaluated, 4);
  assert.equal(s.wins, 2);
  assert.equal(s.losses, 2);
  assert.equal(s.winRatePct, 50);
  assert.equal(s.avgNetRetPct, 2);
  assert.equal(s.profitFactor, 2.14); // 15 / 7 = 2.1428...
  assert.equal(s.maxDrawdownPct, 1); // 20% slot weight: +2% -> 102, then -1% -> 100.98 = 1% DD

  const empty = summarizeHorizonReturns([]);
  assert.equal(empty.evaluated, 0);
  assert.equal(empty.winRatePct, null);
  assert.equal(empty.profitFactor, null);
});

test('evaluateSignalsAgainstPrices enforces zero look-ahead and statutory fees', () => {
  const signals = [
    { signal_id: 'TEST_1', symbol: 'GBBL', strategy: 'TEST', signal_date: '2026-12-01', entry_price: 400 },
  ];
  // Only 6 future sessions after 2026-12-01 (day 0 = signal date must be ignored!)
  const prices = new Map([
    [
      'GBBL',
      [
        { trade_date: '2026-12-01', close_price: 999 }, // must NOT be included
        { trade_date: '2026-12-02', close_price: 402 },
        { trade_date: '2026-12-03', close_price: 405 },
        { trade_date: '2026-12-04', close_price: 410 },
        { trade_date: '2026-12-07', close_price: 420 },
        { trade_date: '2026-12-08', close_price: 440 }, // T+5 (+10% gross, <10% net of fees)
        { trade_date: '2026-12-09', close_price: 444 },
      ],
    ],
  ]);

  const res = evaluateSignalsAgainstPrices(signals, prices, [5, 7, 10]);
  const s = res.recentSignals[0];
  assert.equal(s.sessionsElapsed, 6);
  assert.equal(s.outcomes['T+5'].date, '2026-12-08');
  assert.equal(s.outcomes['T+5'].exitPrice, 440);
  assert.ok(s.outcomes['T+5'].netRetPct > 7.0 && s.outcomes['T+5'].netRetPct < 8.5, `Expected net return after fees + 7.5% CGT between 7-8.5%, got ${s.outcomes['T+5'].netRetPct}`);
  assert.equal(s.outcomes['T+7'], null, 'Must remain pending when fewer than 7 future sessions exist');
  assert.equal(s.outcomes['T+10'], null, 'Must remain pending when fewer than 10 future sessions exist');
  assert.equal(res.horizons['T+5'].evaluated, 1);
  assert.equal(res.horizons['T+7'].evaluated, 0);
});

test('computeLiveSignalScorecard runs cleanly against live SQLite ledger', () => {
  const db = new Database(path.resolve('proxy/data/drabyashree_ledger.db'), { readonly: true });
  try {
    const sc = computeLiveSignalScorecard(db, { maxSignals: 200 });
    assert.equal(sc.ok, true);
    assert.ok(sc.totalSignalsScanned > 0, 'Expected real signals in algorithmic_signal_ledger');
    assert.ok(sc.asOfDate >= '2027-01-01', `Expected fresh asOfDate, got ${sc.asOfDate}`);
    assert.equal(sc.feeAdjusted, true);
    const line = formatLiveScorecardTelegramLine(sc);
    assert.equal(typeof line, 'string');
  } finally {
    db.close();
  }
});
