import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import * as dualTierMod from '../proxy/utils/dualTierEngine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createSeededCoilDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE daily_stock_summary (
      trade_date TEXT,
      symbol TEXT,
      open_price REAL,
      high_price REAL,
      low_price REAL,
      close_price REAL,
      total_volume REAL,
      total_turnover REAL
    );
    CREATE TABLE daily_broker_ledger (
      trade_date TEXT,
      symbol TEXT,
      broker_id INTEGER,
      buy_vol REAL,
      sell_vol REAL,
      buy_amt REAL,
      sell_amt REAL
    );
    CREATE TABLE scrip_fundamentals (
      symbol TEXT PRIMARY KEY,
      sector TEXT,
      eps_ttm REAL,
      book_value_per_share REAL
    );
  `);

  db.prepare(`INSERT INTO scrip_fundamentals (symbol, sector, eps_ttm, book_value_per_share) VALUES (?, ?, ?, ?)`).run(
    'TESTCOIL',
    'Hydro Power',
    18.5,
    145.0
  );

  // Build 35 quiet coiled accumulation sessions with zero breakout spike (so smc.isBreakAndRetest === false)
  // Strong positive CMF20 (>= 0.25) via high CLV closes in tight band [344..351], latest RVOL <= 0.50
  const insertSum = db.prepare(
    `INSERT INTO daily_stock_summary (trade_date, symbol, open_price, high_price, low_price, close_price, total_volume, total_turnover)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertBrk = db.prepare(
    `INSERT INTO daily_broker_ledger (trade_date, symbol, broker_id, buy_vol, sell_vol, buy_amt, sell_amt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );

  const start = new Date('2026-09-01T00:00:00Z');
  for (let i = 0; i < 35; i++) {
    const d = new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10);
    const isLast = i === 34;
    const baseClose = 348 + ((i % 4) * 0.5);
    const open = baseClose - 1.5;
    const low = baseClose - 2.0;
    const high = baseClose + 0.5;
    const close = isLast ? 350.0 : baseClose;
    // Prior 20 avg vol ~ 24,000; latest session = 10,000 (RVOL = 0.42 <= 0.60, >= 8,000)
    const vol = isLast ? 10000 : 24000;
    const turn = vol * close; // >= 35L (> 25L min)
    insertSum.run(d, 'TESTCOIL', open, high, low, close, vol, turn);

    // 15D & 10D institutional accumulation: Brokers #58, #33, #45 absorb > 55% with >= 85% retention
    insertBrk.run(d, 'TESTCOIL', 58, vol * 0.28, vol * 0.02, vol * 0.28 * close, vol * 0.02 * close);
    insertBrk.run(d, 'TESTCOIL', 33, vol * 0.20, vol * 0.02, vol * 0.20 * close, vol * 0.02 * close);
    insertBrk.run(d, 'TESTCOIL', 45, vol * 0.14, vol * 0.02, vol * 0.14 * close, vol * 0.02 * close);
    // Retail dispersed sellers across #10..#19 (~9% each => SCR3 <= 28% <= 32%)
    for (let b = 10; b <= 19; b++) {
      insertBrk.run(d, 'TESTCOIL', b, vol * 0.038, vol * 0.094, vol * 0.038 * close, vol * 0.094 * close);
    }
  }

  return db;
}

test('1. dualTierEngine exports TIER3_COIL_METRICS and TIER_SIZING_LADDER', () => {
  const { TIER3_COIL_METRICS, TIER_SIZING_LADDER } = dualTierMod;
  assert.ok(TIER3_COIL_METRICS, 'TIER3_COIL_METRICS must be exported');
  assert.equal(TIER3_COIL_METRICS.winRatePct, 50.0);
  assert.equal(TIER3_COIL_METRICS.profitFactor, 1.87);
  assert.equal(TIER3_COIL_METRICS.combined3TierWinRatePct, 64.7);
  assert.equal(TIER3_COIL_METRICS.combined3TierProfitFactor, 2.39);
  assert.equal(TIER3_COIL_METRICS.recommendedAllocationPct, 15);
  assert.equal(TIER3_COIL_METRICS.regimeRequirement, 'BULL_ONLY');

  assert.ok(TIER_SIZING_LADDER, 'TIER_SIZING_LADDER must be exported');
  assert.ok(TIER_SIZING_LADDER.TIER_1_SNIPER);
  assert.ok(TIER_SIZING_LADDER.TIER_2_BALANCED);
  assert.ok(TIER_SIZING_LADDER.TIER_3_BULL_COIL);
  assert.equal(TIER_SIZING_LADDER.TIER_3_BULL_COIL.recommendedPct, 15);
});

test('2. Tier-3 Bull Coil is strictly MUTED in CHOP and ACTIVATED at 15% Half Size in BULL', () => {
  const memDb = createSeededCoilDb();
  try {
    const chopRes = dualTierMod.evaluateDualTierCandidate('TESTCOIL', {
      db: memDb,
      marketRegime: 'CHOP',
      includeBullCoil: true,
    });
    assert.equal(chopRes.qualified, false, 'Tier-3 Coiled Ignition must be strictly muted in CHOP');

    const bullRes = dualTierMod.evaluateDualTierCandidate('TESTCOIL', {
      db: memDb,
      marketRegime: 'BULL',
      includeBullCoil: true,
    });
    assert.equal(bullRes.qualified, true, `Expected TESTCOIL to qualify in BULL, got: ${bullRes.failReason}`);
    assert.equal(bullRes.tier, 'TIER_3_BULL_COIL');
    assert.equal(bullRes.recommendedAllocationPct, 15);
    assert.equal(bullRes.allocationLabel, 'Half Size (15% • Bull Only)');
    assert.equal(bullRes.backtestWinRatePct, 50);
  } finally {
    memDb.close();
  }
});

test('3. Real DB smoke check: scanDualTierCandidates returns MUTED_IN_CHOP with 0 Tier-3 picks on 2026-11-27', () => {
  const dbPath = path.join(ROOT, 'proxy', 'data', 'drabyashree_ledger.db');
  if (!fs.existsSync(dbPath)) return;
  const realDb = new Database(dbPath, { readonly: true });
  try {
    const res = dualTierMod.scanDualTierCandidates({
      db: realDb,
      targetDate: '2026-11-27',
      maxPrice: 650,
    });
    assert.equal(res.marketRegime, 'CHOP');
    assert.equal(res.tier3Status, 'MUTED_IN_CHOP');
    assert.ok(Array.isArray(res.tier3BullCoil));
    assert.equal(res.tier3BullCoil.length, 0);
  } finally {
    realDb.close();
  }
});

test('4. DualTierSniperCard.tsx and FlowchartV3Panel.tsx surface Tier-3 Bull Coil & allocation sizing ladder', () => {
  const card = readRepo('src/components/swing/DualTierSniperCard.tsx');
  const panel = readRepo('src/components/swing/FlowchartV3Panel.tsx');

  assert.ok(card.includes('TIER_3_BULL_COIL'), 'DualTierSniperCard must handle TIER_3_BULL_COIL');
  assert.ok(card.includes('allocationLabel'), 'DualTierSniperCard must display allocationLabel');
  assert.ok(card.includes('Tier-3 Bull Coil: MUTED IN CHOP'), 'DualTierSniperCard must show MUTED IN CHOP badge');
  assert.ok(card.includes('EOD Dual-Tier Sniper Desk'), 'Preserve Playwright anchor EOD Dual-Tier Sniper Desk');
  assert.ok(card.includes('Tier-1: 87.5% WR (6.68x PF)'), 'Preserve Playwright anchor Tier-1: 87.5% WR (6.68x PF)');
  assert.ok(card.includes('4-Step Execution Rule:'), 'Preserve Playwright anchor 4-Step Execution Rule:');

  assert.ok(panel.includes('TIER_3_BULL_COIL'), 'FlowchartV3Panel must handle TIER_3_BULL_COIL');
  assert.ok(panel.includes('allocationLabel'), 'FlowchartV3Panel must display allocationLabel');
});
