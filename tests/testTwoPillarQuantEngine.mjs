import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  evaluateTwoPillarQuantScan,
  formatTwoPillarTelegramHtml,
  isSuppressedLegacyStrategy,
} from '../proxy/utils/twoPillarQuantEngine.mjs';

function createSyntheticDb() {
  const db = new DatabaseSync(':memory:');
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
    CREATE TABLE daily_broker_ledger (
      trade_date TEXT,
      symbol TEXT,
      broker_id INTEGER,
      buy_vol INTEGER,
      sell_vol INTEGER,
      buy_amt REAL,
      sell_amt REAL,
      cross_vol INTEGER DEFAULT 0,
      is_quarantined INTEGER DEFAULT 0
    );
    CREATE TABLE scrip_fundamentals (
      symbol TEXT PRIMARY KEY,
      sector TEXT,
      eps_ttm REAL,
      book_value_per_share REAL,
      promoter_unlock_date TEXT
    );
  `);
  return db;
}

function seedMarket(db, { panicLast2Days = false } = {}) {
  const insertSum = db.prepare(`
    INSERT INTO daily_stock_summary (trade_date, symbol, open_price, high_price, low_price, close_price, total_volume, total_turnover, is_quarantined)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
  `);
  const insertBrk = db.prepare(`
    INSERT INTO daily_broker_ledger (trade_date, symbol, broker_id, buy_vol, sell_vol, buy_amt, sell_amt, cross_vol, is_quarantined)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)
  `);
  const insertFund = db.prepare(`
    INSERT INTO scrip_fundamentals (symbol, sector, eps_ttm, book_value_per_share, promoter_unlock_date)
    VALUES (?, ?, ?, ?, NULL)
  `);

  // Generate 60 sequential weekday dates ending on 2026-12-01
  const dates = [];
  const start = new Date('2026-09-01T00:00:00Z');
  for (let i = 0; dates.length < 60; i++) {
    const d = new Date(start.getTime() + i * 86400000);
    const wd = d.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    dates.push(d.toISOString().slice(0, 10));
  }

  // 10 baseline market stocks to control broad market breadth & median return
  for (let m = 1; m <= 10; m++) {
    const sym = `MKT${String.fromCharCode(64 + m)}`;
    insertFund.run(sym, 'Hydro Power', 10.0, 120.0);
    let p = 300;
    for (let i = 0; i < dates.length; i++) {
      // Gradual bear drift, plus sharp red on last 2 days if panicLast2Days
      const isLast2 = i >= dates.length - 2;
      const delta = panicLast2Days && isLast2 ? -0.02 : (i % 3 === 0 ? -0.008 : 0.002);
      p = +(p * (1 + delta)).toFixed(2);
      insertSum.run(dates[i], sym, p, +(p * 1.01).toFixed(2), +(p * 0.99).toFixed(2), p, 20000, p * 20000);
    }
  }

  // Stock A: LEADX — Textbook Pillar 2 v2 All-Weather RS Leader
  // Steady uptrend above EMA20 > EMA50, resilient on red days, RSI ~60, within 2% of EMA20, strong 15D retention
  insertFund.run('LEADX', 'Hydro Power', 15.5, 140.0);
  let pLead = 380;
  for (let i = 0; i < dates.length; i++) {
    // Realistic uptrend with pullbacks so RSI lands in 55-65 sweet spot while 20D return ~+7%
    const isLast2 = i >= dates.length - 2;
    const step = isLast2 ? 0.0005 : (i >= 35 ? (i % 2 === 0 ? 0.011 : -0.0065) : 0.001);
    pLead = +(pLead * (1 + step)).toFixed(2);
    const vol = 15000;
    insertSum.run(dates[i], 'LEADX', pLead, +(pLead * 1.01).toFixed(2), +(pLead * 0.99).toFixed(2), pLead, vol, pLead * vol);
    if (i >= dates.length - 15) {
      // Top 3 brokers accumulate and HOLD (retention ~90%, positive 15D skew vs dispersed retail selling)
      insertBrk.run(dates[i], 'LEADX', 58, 5000, 300, 5000 * pLead, 300 * pLead);
      insertBrk.run(dates[i], 'LEADX', 33, 3500, 200, 3500 * pLead, 200 * pLead);
      insertBrk.run(dates[i], 'LEADX', 42, 2500, 200, 2500 * pLead, 200 * pLead);
      for (let sIdx = 0; sIdx < 6; sIdx++) {
        insertBrk.run(dates[i], 'LEADX', 80 + sIdx, 666, 2383, 666 * pLead, 2383 * pLead);
      }
    }
  }

  // Stock B: BNCEQ — Textbook Pillar 1 v2 Bear-Bounce Panic Sniper
  // Oversold (RSI < 35, BB %B <= 0.15) with positive 1D skew & 15D retention >= 38%
  insertFund.run('BNCEQ', 'Finance', 8.2, 115.0);
  let pBnc = 420;
  for (let i = 0; i < dates.length; i++) {
    const isDrop = i >= dates.length - 8;
    pBnc = +(pBnc * (isDrop ? 0.985 : 1.001)).toFixed(2);
    const vol = 12000;
    insertSum.run(dates[i], 'BNCEQ', pBnc, +(pBnc * 1.01).toFixed(2), +(pBnc * 0.99).toFixed(2), pBnc, vol, pBnc * vol);
    if (i >= dates.length - 15) {
      // Strong 1D skew on final day + clean 15D retention vs dispersed retail selling
      insertBrk.run(dates[i], 'BNCEQ', 17, 5500, 200, 5500 * pBnc, 200 * pBnc);
      insertBrk.run(dates[i], 'BNCEQ', 45, 2500, 200, 2500 * pBnc, 200 * pBnc);
      insertBrk.run(dates[i], 'BNCEQ', 22, 1500, 100, 1500 * pBnc, 100 * pBnc);
      for (let sIdx = 0; sIdx < 6; sIdx++) {
        insertBrk.run(dates[i], 'BNCEQ', 80 + sIdx, 416, 1916, 416 * pBnc, 1916 * pBnc);
      }
    }
  }

  // Stock C: USHLD — Illiquid Trap (only 400 kitta/day -> < Rs. 20L avg turnover, MUST BE BLOCKED!)
  insertFund.run('USHLD', 'Hydro Power', 5.0, 105.0);
  let pIll = 300;
  for (let i = 0; i < dates.length; i++) {
    pIll = +(pIll * (i >= dates.length - 8 ? 0.985 : 1.001)).toFixed(2);
    insertSum.run(dates[i], 'USHLD', pIll, pIll * 1.01, pIll * 0.99, pIll, 400, pIll * 400);
    if (i >= dates.length - 15) {
      insertBrk.run(dates[i], 'USHLD', 85, 390, 0, 390 * pIll, 0);
      insertBrk.run(dates[i], 'USHLD', 10, 10, 400, 10 * pIll, 400 * pIll);
    }
  }

  // Stock D: WASHX — Circular Wash-Churn Trap (AKJCL-style: 15D retention < 38%, MUST BE BLOCKED!)
  insertFund.run('WASHX', 'Hydro Power', 6.0, 105.0);
  let pWash = 350;
  for (let i = 0; i < dates.length; i++) {
    pWash = +(pWash * (i >= dates.length - 8 ? 0.985 : 1.001)).toFixed(2);
    insertSum.run(dates[i], 'WASHX', pWash, pWash * 1.01, pWash * 0.99, pWash, 20000, pWash * 20000);
    if (i >= dates.length - 15) {
      // Brokers buy 10000 and sell 8500 -> retention only 15% (< 38%!)
      insertBrk.run(dates[i], 'WASHX', 58, 10000, 8500, 10000 * pWash, 8500 * pWash);
      insertBrk.run(dates[i], 'WASHX', 44, 6000, 5200, 6000 * pWash, 5200 * pWash);
      insertBrk.run(dates[i], 'WASHX', 12, 4000, 6300, 4000 * pWash, 6300 * pWash);
    }
  }

  return dates[dates.length - 1];
}

// TEST 1: On a 2-Day Market Panic day, BOTH Pillar 1 v2 (BNCEQ) and Pillar 2 v2 (LEADX) fire; USHLD & WASHX are blocked
{
  const db = createSyntheticDb();
  const lastDate = seedMarket(db, { panicLast2Days: true });
  const res = evaluateTwoPillarQuantScan({ db, targetDate: lastDate });

  assert.equal(res.success, true);
  assert.equal(res.marketBreadth.isMarketPanic2D, true, 'Should detect 2-day market panic');

  const p1Syms = res.pillar1BearBounce.map(x => x.symbol);
  const p2Syms = res.pillar2AllWeatherLeaders.map(x => x.symbol);

  assert.ok(p1Syms.includes('BNCEQ'), `Expected BNCEQ in Pillar 1 v2, got: ${p1Syms}`);
  assert.ok(!p1Syms.includes('USHLD'), 'Illiquid USHLD must be blocked');
  assert.ok(!p1Syms.includes('WASHX'), 'Wash-churn WASHX must be blocked');
  assert.ok(p2Syms.includes('LEADX'), `Expected LEADX in Pillar 2 v2, got: ${p2Syms}`);

  // Verify ticket geometry & ratchet levels
  const p1Ticket = res.pillar1BearBounce.find(x => x.symbol === 'BNCEQ');
  assert.equal(p1Ticket.ticket.tpPct, 3.8);
  assert.equal(p1Ticket.ticket.ratchetArmPct, 2.6);
  assert.equal(p1Ticket.ticket.ratchetLockPct, 1.2);
  assert.equal(p1Ticket.ticket.slPct, 4.0);

  const p2Ticket = res.pillar2AllWeatherLeaders.find(x => x.symbol === 'LEADX');
  assert.equal(p2Ticket.ticket.tpPct, 6.0);
  assert.equal(p2Ticket.ticket.ratchetArmPct, 3.2);
  assert.equal(p2Ticket.ticket.ratchetLockPct, 1.2);
  assert.equal(p2Ticket.ticket.slPct, 4.5);

  // Verify Telegram HTML formatting (no NaN, undefined, null)
  const html = formatTwoPillarTelegramHtml(res);
  assert.ok(html.includes('BNCEQ'));
  assert.ok(html.includes('LEADX'));
  assert.ok(!/NaN|undefined|\bnull\b/.test(html), `HTML contains invalid tokens:\n${html}`);
  console.log('✅ Test 1 passed: Panic day triggers Pillar 1 v2 & Pillar 2 v2, blocks illiquid & wash-churn traps.');
}

// TEST 2: On a NON-panic day, Pillar 1 v2 MUST stay silent, while Pillar 2 v2 still surfaces LEADX
{
  const db = createSyntheticDb();
  const lastDate = seedMarket(db, { panicLast2Days: false });
  const res = evaluateTwoPillarQuantScan({ db, targetDate: lastDate });

  assert.equal(res.marketBreadth.isMarketPanic2D, false, 'Should NOT detect panic on non-panic day');
  assert.equal(res.pillar1BearBounce.length, 0, 'Pillar 1 v2 must stay silent on non-panic days');
  assert.ok(res.pillar2AllWeatherLeaders.some(x => x.symbol === 'LEADX'), 'Pillar 2 v2 must still find LEADX');
  console.log('✅ Test 2 passed: Non-panic day silences Pillar 1 v2 while keeping Pillar 2 v2 active.');
}

// TEST 3: EARLY_IGNITION_3D legacy suppression helper
{
  assert.equal(isSuppressedLegacyStrategy({ strategy: 'EARLY_IGNITION_3D' }), true);
  assert.equal(isSuppressedLegacyStrategy({ signalType: 'EARLY_IGNITION_3D' }), true);
  assert.equal(isSuppressedLegacyStrategy({ type: 'EARLY_IGNITION_3D' }), true);
  assert.equal(isSuppressedLegacyStrategy({ strategy: 'SYNDICATE_ROTATION' }), false);
  assert.equal(isSuppressedLegacyStrategy({ type: 'PILLAR_2_RS_LEADER' }), false);
  console.log('✅ Test 3 passed: EARLY_IGNITION_3D legacy suppression verified.');
}

console.log('\n🎉 ALL TWO-PILLAR QUANT ENGINE TESTS PASSED!');
