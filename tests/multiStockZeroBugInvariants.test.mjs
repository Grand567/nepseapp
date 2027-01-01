import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { evaluateMarketDepthDecision } from '../src/utils/depthDecisionEngine.js';
import { formatDataAgeLabel, computeSectorComparison } from '../src/utils/fundamentals.js';

const require = createRequire(import.meta.url);
const Database = require(path.resolve('proxy/node_modules/better-sqlite3'));

test('evaluateMarketDepthDecision aligns T1/T2 with entryExitPlan and enforces Gate 3 Bull Trap veto', () => {
  const decision = evaluateMarketDepthDecision({
    symbol: 'GBBL',
    stock: { symbol: 'GBBL', ltp: 410.3, sector: 'Development Banks', eps: 14.5 },
    marketDepth: { isOffMarket: true, isSynthetic: true, bids: [], asks: [] },
    floorsheet: [
      { rate: 412, qty: 4545, aggressor_side: 'BUY' },
      { rate: 410, qty: 27895, aggressor_side: 'SELL' },
      { rate: 410, qty: 477, aggressor_side: 'NEUTRAL' },
    ],
    entryExitPlan: {
      verdict: 'NO TRADE (GATE 3: UPPER WICK >= 40% BULL TRAP)',
      levels: {
        target1: { price: 431.9 },
        target2: { price: 453.5 },
      },
    },
  });

  assert.equal(decision.levels.target1, 431.9);
  assert.equal(decision.levels.target2, 453.5);
  assert.ok(decision.microstructure.signedCvd.cvdPct < -70 && decision.microstructure.signedCvd.cvdPct > -72, `unexpected CVD: ${decision.microstructure.signedCvd.cvdPct}`);
  assert.ok(decision.vetoes.some(v => /Bull Trap/i.test(v)), `expected Gate 3 veto in: ${JSON.stringify(decision.vetoes)}`);
});

test('formatDataAgeLabel never appends (Annual) unless isAnnual is true', () => {
  assert.equal(formatDataAgeLabel({ fiscalYear: '083-084' }), 'FY 083-084');
  assert.equal(formatDataAgeLabel({ fiscalYear: '082-083', isAnnual: true }), 'FY 082-083 (Annual)');
  assert.equal(formatDataAgeLabel({ quarter: 'Q1 2083/84', fiscalYear: '083-084' }), 'Q1 2083/84');
});

test('computeSectorComparison returns null rank when fewer than 3 peers have valid EPS', () => {
  const all = [
    { symbol: 'GBBL', sector: 'Development Banks', eps: 14.5, pe: 28.3, pbv: 2.64 },
    { symbol: 'MNBBL', sector: 'Development Banks', eps: 20.1, pe: 18.0, pbv: 2.1 },
    { symbol: 'SHINE', sector: 'Development Banks', eps: 14.85, pe: 27.68, pbv: 2.87 },
  ];
  const res = computeSectorComparison(all, 'GBBL');
  assert.equal(res.peerCount, 2);
  assert.equal(res.pe, undefined);

  const all4 = [...all, { symbol: 'KSBBL', sector: 'Development Banks', eps: 23.94, pe: 19.2, pbv: 2.3 }];
  const res4 = computeSectorComparison(all4, 'GBBL');
  assert.equal(res4.eps.totalPeers, 4);
  assert.equal(res4.eps.rank, 4); // 14.50 is lowest of [23.94, 20.1, 14.85, 14.5]
});

test('SQLite ledger sanity across GBBL, SHINE, NABIL, SINDU', () => {
  const db = new Database(path.resolve('proxy/data/drabyashree_ledger.db'), { readonly: true });
  for (const sym of ['GBBL', 'SHINE', 'NABIL', 'SINDU']) {
    const f = db.prepare(`SELECT symbol, fiscal_quarter, eps_ttm, book_value_per_share FROM scrip_fundamentals WHERE UPPER(symbol) = ?`).get(sym);
    assert.ok(f, `missing fundamentals for ${sym}`);
    assert.equal(f.fiscal_quarter, 'Q1 2083/84', `${sym} stale quarter: ${f.fiscal_quarter}`);
    const d = db.prepare(`SELECT trade_date, close_price, total_volume FROM daily_stock_summary WHERE UPPER(symbol) = ? ORDER BY trade_date DESC LIMIT 1`).get(sym);
    assert.ok(d && d.close_price > 0 && d.total_volume > 0, `invalid latest OHLCV for ${sym}`);
  }
});
