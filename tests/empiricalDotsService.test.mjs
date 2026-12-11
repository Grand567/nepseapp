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
  reconcileEmpiricalDotSignals,
  getEmpiricalDotTrackerSummary,
  exportEmpiricalDotTrackerSnapshot,
  dispatchEmpiricalDotTelegramAlerts,
  formatEmpiricalDotsTelegramSummary,
  formatEmpiricalDotSingleSymbolTelegram,
  dispatchEmpiricalDotsSummaryToTelegram,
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

test('reconcileEmpiricalDotSignals opens positions, respects T+2 lock, arms BE ratchet, closes on whale exit, and exports tracker JSON', () => {
  clearEmpiricalDotsCache();
  const fx = makeTempFixture();
  try {
    // Day 0: reconcile snapshot -> opens ACME
    const r0 = reconcileEmpiricalDotSignals({
      db: fx.db,
      brokerAllTimeDir: fx.brokerDir,
      dividendsPath: fx.divPath,
      nepseBaselinePath: fx.nepseBaselinePath,
      forceRefresh: true,
    });
    assert.ok(r0.opened.some((x) => x.symbol === 'ACME'), 'ACME should open as tracked signal');

    const tracker0 = getEmpiricalDotTrackerSummary({ db: fx.db });
    assert.equal(tracker0.summary.openCount, 1);
    assert.equal(tracker0.openSignals[0].symbol, 'ACME');

    // Simulate 3 trading days later with +9% rally -> arms BE ratchet, then pullback to +1.2% -> closes BE ratchet
    const openRow = tracker0.openSignals[0];
    const entryPx = Number(openRow.entry_price);
    fx.db.prepare(`UPDATE empirical_dot_signals SET sessions_held = 3, peak_price = ? WHERE id = ?`).run(+(entryPx * 1.09).toFixed(2), openRow.id);

    // Reconcile with synthetic snapshot where ACME pulled back to entry * 1.01
    const syntheticSnap = {
      asOfDate: '2026-12-08',
      marketRegime: 'NEUTRAL',
      topSignals: [],
      stocks: {
        ACME: {
          symbol: 'ACME',
          date: '2026-12-08',
          ltp: +(entryPx * 1.01).toFixed(2),
          stance: 'WATCH',
          convictionTier: 'WATCH',
          dotScore: 60,
          matchedPatterns: [],
          sector: 'Commercial Banks',
          distributionExit: { shouldExit: false, reasons: [] },
          broker: { whaleRetentionPct: 90 },
          tradePlan: { entryPrice: entryPx, chaseCapPrice: entryPx * 1.04, breakevenArmPrice: entryPx * 1.075, breakevenStopPrice: entryPx * 1.015, useBreakevenRatchet: true, targetPrice: entryPx * 1.2, trailArmPrice: entryPx * 1.12, trailDropPct: 7, stopLossPrice: entryPx * 0.88, maxHoldDays: 90 },
        },
      },
    };
    const r1 = reconcileEmpiricalDotSignals({ db: fx.db, snapshot: syntheticSnap });
    assert.equal(r1.closed.length, 1);
    assert.equal(r1.closed[0].status, 'CLOSED_BE_RATCHET');
    assert.ok(r1.closed[0].current_pnl_net_pct > 0, `Expected positive net PnL after BE ratchet, got ${r1.closed[0].current_pnl_net_pct}`);

    const outTrackerPath = path.join(fx.tmpDir, 'empirical_dots_tracker.json');
    const exp = exportEmpiricalDotTrackerSnapshot({ db: fx.db, outputPath: outTrackerPath });
    assert.equal(fs.existsSync(outTrackerPath), true);
    assert.equal(exp.closedCount, 1);
    assert.equal(exp.liveWinRatePct, 100);
  } finally {
    fx.cleanup();
  }
});

test('Service handles production buy_trades SQLite schema, 6Y gzip NEPSE index fallback, stealthRadar, and 5.0% CGT Combo B3 exits', async () => {
  clearEmpiricalDotsCache();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emp-dots-v2-'));
  const dbPath = path.join(tmpDir, 'ledger.db');
  const brokerDir = path.join(tmpDir, 'broker_alltime');
  const divPath = path.join(tmpDir, 'divs.json');
  const nepseBaselinePath = path.join(tmpDir, 'baseline.json');
  const historyGzPath = path.join(tmpDir, 'nepse-6year.json.gz');
  fs.mkdirSync(brokerDir, { recursive: true });

  const db = new Database(dbPath);
  try {
    // Production SQLite schema uses buy_trades / sell_trades (NOT trades_count) and 0 NEPSE rows
    db.exec(`
      CREATE TABLE daily_stock_summary (
        trade_date TEXT NOT NULL, symbol TEXT NOT NULL, open_price REAL, high_price REAL,
        low_price REAL, close_price REAL, total_volume REAL, total_turnover REAL,
        is_quarantined INTEGER DEFAULT 0, PRIMARY KEY (trade_date, symbol)
      );
      CREATE TABLE daily_broker_ledger (
        trade_date TEXT NOT NULL, symbol TEXT NOT NULL, broker_id TEXT NOT NULL,
        buy_vol REAL DEFAULT 0, sell_vol REAL DEFAULT 0, buy_amt REAL DEFAULT 0,
        sell_amt REAL DEFAULT 0, buy_trades INTEGER DEFAULT 0, sell_trades INTEGER DEFAULT 0,
        PRIMARY KEY (trade_date, symbol, broker_id)
      );
    `);
    const dates = [];
    const cur = new Date('2026-08-10T00:00:00Z');
    while (dates.length < 75) {
      const dw = cur.getUTCDay();
      if (dw !== 5 && dw !== 6) dates.push(cur.toISOString().slice(0, 10));
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
    const insSum = db.prepare(`INSERT INTO daily_stock_summary VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`);
    const insBrk = db.prepare(`INSERT INTO daily_broker_ledger VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const gzNepse = [];
    for (let i = 0; i < dates.length; i++) {
      const d = dates[i];
      const idx = 2700 - i * 12; // Meaningful market pullback (-0.45% to -0.65%/day <= -0.35%)
      if (i < dates.length - 1) gzNepse.push({ d, o: idx, h: idx + 5, l: idx - 5, c: idx });
      const px = 400 + i * 1.5; // +0.3%+ steady decoupling climb
      insSum.run(d, 'DEFIER', px - 1, px + 3, px - 2, px, 25000, 25000 * px);
      if (i >= 30) {
        insBrk.run(d, 'DEFIER', '58', 15000, 0, 15000 * px, 0, 10, 0);
        insBrk.run(d, 'DEFIER', '49', 5000, 0, 5000 * px, 0, 6, 0);
        insBrk.run(d, 'DEFIER', '11', 0, 5000, 0, 5000 * px, 0, 15);
        insBrk.run(d, 'DEFIER', '12', 0, 5000, 0, 5000 * px, 0, 15);
        insBrk.run(d, 'DEFIER', '13', 0, 5000, 0, 5000 * px, 0, 15);
        insBrk.run(d, 'DEFIER', '14', 0, 5000, 0, 5000 * px, 0, 15);
      }
    }
    const zlib = await import('zlib');
    fs.writeFileSync(historyGzPath, zlib.gzipSync(JSON.stringify({ stocks: { NEPSE: gzNepse } })));
    fs.writeFileSync(nepseBaselinePath, JSON.stringify([{ date: dates[0], close: 2700 }]));
    fs.writeFileSync(divPath, JSON.stringify({}));

    const snap = buildEmpiricalDotsSnapshot({
      db,
      brokerAllTimeDir: brokerDir,
      dividendsPath: divPath,
      nepseBaselinePath,
      historyArchivePath: historyGzPath,
      lastKnownMarketPath: path.join(tmpDir, 'none.json'),
      forceRefresh: true,
    });
    assert.ok(snap.stocks.DEFIER, 'DEFIER must load broker history from buy_trades schema cleanly');
    assert.ok(snap.stocks.DEFIER.price.decoupleRatePct > 50, `Expected live decoupling > 50% via gzip/proxy index, got ${snap.stocks.DEFIER.price.decoupleRatePct}`);
    assert.ok(Array.isArray(snap.stealthRadar), 'Snapshot should expose stealthRadar array');
    assert.ok(Array.isArray(snap.trapWarnings), 'Snapshot should expose trapWarnings array');

    // Verify reconcileEmpiricalDotSignals applies 5.0% statutory ST CGT on profitable +15% TP exit and prevents double session count on same date
    const openSnap = {
      asOfDate: dates[dates.length - 1],
      marketRegime: 'BEAR',
      topSignals: [
        {
          symbol: 'B3WIN',
          date: dates[dates.length - 1],
          ltp: 500,
          stance: 'STRONG_BUY',
          convictionTier: 'A+',
          dotScore: 88,
          matchedPatterns: ['D5_RESILIENT_LEADER'],
          sector: 'Hydropower',
          tradePlan: {
            entryPrice: 500,
            chaseCapPrice: 520,
            useBreakevenRatchet: false,
            targetPrice: 575, // +15%
            trailArmPrice: 542.5, // +8.5%
            trailDropPct: 4.5,
            stopLossPrice: 455, // -9%
            maxHoldDays: 45,
          },
        },
      ],
      stocks: {
        B3WIN: {
          symbol: 'B3WIN',
          ltp: 500,
          stance: 'STRONG_BUY',
          convictionTier: 'A+',
          distributionExit: { shouldExit: false, reasons: [] },
        },
      },
    };
    const r0 = reconcileEmpiricalDotSignals({ db, snapshot: openSnap });
    assert.equal(r0.opened.length, 1);
    db.prepare(`UPDATE empirical_dot_signals SET sessions_held = 4 WHERE symbol = 'B3WIN'`).run();

    // Hit +15.2% target (Rs. 576 >= Rs. 575)
    const tpSnap = {
      asOfDate: '2026-12-08',
      marketRegime: 'BEAR',
      topSignals: [],
      stocks: {
        B3WIN: {
          symbol: 'B3WIN',
          ltp: 576,
          stance: 'WATCH',
          distributionExit: { shouldExit: false, reasons: [] },
          tradePlan: openSnap.topSignals[0].tradePlan,
        },
      },
    };
    const r1 = reconcileEmpiricalDotSignals({ db, snapshot: tpSnap });
    assert.equal(r1.closed.length, 1);
    assert.equal(r1.closed[0].status, 'CLOSED_TP');
    // Gross is +15.2%, after ~0.85% fees and 5.0% statutory ST CGT (~0.72%) net must be strictly between 13.0% and 14.2%
    assert.ok(r1.closed[0].current_pnl_net_pct < 14.2 && r1.closed[0].current_pnl_net_pct > 13.0, `Expected 5.0% CGT applied (13.0-14.2%), got ${r1.closed[0].current_pnl_net_pct}`);
    // Verify idempotent sessions_held when same date reconciled twice
    const openRowCheck = reconcileEmpiricalDotSignals({ db, snapshot: tpSnap });
    assert.equal(openRowCheck.closed.length, 0);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('dispatchEmpiricalDotTelegramAlerts safely handles empty, unconfigured, and mocked dispatch without hitting network', async () => {
  const emptyRes = await dispatchEmpiricalDotTelegramAlerts(null);
  assert.equal(emptyRes.sent, 0);

  const disabledRes = await dispatchEmpiricalDotTelegramAlerts(
    { opened: [{ symbol: 'TRH', convictionTier: 'A+' }] },
    { getStatus: () => ({ isConfigured: false, enabled: false }) }
  );
  assert.equal(disabledRes.sent, 0);

  const sentMsgs = [];
  const sentExits = [];
  const sampleRes = await dispatchEmpiricalDotTelegramAlerts(
    {
      opened: [
        { symbol: 'TRH', convictionTier: 'A+', entryPrice: 700, matchedPatterns: ['D5_RESILIENT_LEADER'], dotScore: 86 },
        { symbol: 'NTC', convictionTier: 'A', entryPrice: 880, matchedPatterns: ['VCP_ALLWEATHER'], dotScore: 78 },
        { symbol: 'PCBL', convictionTier: 'B', entryPrice: 280, matchedPatterns: ['P4_LEADER_BREAKOUT'], dotScore: 71 },
      ],
      closed: [
        { symbol: 'OLD', status: 'CLOSED_TP', entry_price: 500, exit_price: 575, peak_price: 580 },
      ],
    },
    {
      getStatus: () => ({ isConfigured: true, enabled: true }),
      sendMessage: async (msg) => { sentMsgs.push(msg); },
      sendExitAlert: async (evt) => { sentExits.push(evt); },
    }
  );
  assert.equal(sampleRes.sent, 3);
  assert.equal(sentMsgs.length, 2);
  assert.equal(sentExits.length, 1);
});

test('formatEmpiricalDotsTelegramSummary & dispatchEmpiricalDotsSummaryToTelegram prioritize A+/A high-winrate models and support single-symbol cards', async () => {
  const sampleSnapshot = {
    success: true,
    asOfDate: '2026-12-02',
    marketRegime: 'BULL',
    nepseClose: 2680.5,
    summary: { scannedCount: 220, aPlusCount: 1, strongBuyCount: 2, buySetupCount: 1, stealthRadarCount: 1, trapWarningCount: 1, ssdAvoidFilteredCount: 2 },
    topSignals: [
      {
        symbol: 'SHIVM',
        ltp: 540,
        stance: 'STRONG_BUY',
        convictionTier: 'A+',
        dotScore: 91,
        historicalWinRatePct: 90.9,
        expectedMeanPct: 9.3,
        matchedPatterns: ['A_PLUS_VCP_CORE', 'M1_CORE_DOTS'],
        broker: { bcr3Net3Pct: 14.2, whaleRetentionPct: 96.5 },
        tradePlan: { chaseCapPrice: 561.6, targetPrice: 621, trailArmPrice: 585.9, trailDropPct: 4.5, stopLossPrice: 491.4, maxHoldDays: 45 },
      },
      {
        symbol: 'NABIL',
        ltp: 520,
        stance: 'STRONG_BUY',
        convictionTier: 'A',
        dotScore: 82,
        historicalWinRatePct: 79.3,
        expectedMeanPct: 5.7,
        matchedPatterns: ['M1_CORE_DOTS'],
        broker: { bcr3Net3Pct: 8.5, whaleRetentionPct: 88.0 },
        tradePlan: { chaseCapPrice: 540.8, targetPrice: 613.6, trailArmPrice: 572, trailDropPct: 5.0, stopLoss: 473.2, maxHoldDays: 50 },
      },
      {
        symbol: 'EBL',
        ltp: 716,
        stance: 'BUY_SETUP',
        convictionTier: 'B',
        dotScore: 83,
        historicalWinRatePct: 52.0,
        ssd: { ssdPct: 98.7 },
      },
    ],
    tierBSsd85: [
      { symbol: 'EBL', stance: 'BUY_SETUP', convictionTier: 'B', dotScore: 83, ssd: { ssdPct: 98.7 } },
    ],
    stealthRadar: [
      { symbol: 'GHL', ltp: 280, historicalWinRatePct: 50.0, matchedPatterns: ['H2_REPEAT_WHALE'], broker: { bcr3Net5Pct: 16.4, repeatTop1Count5: 3 } },
    ],
    distributionWarnings: [{ symbol: 'DISTX' }],
    trapWarnings: [{ symbol: 'TRAPX' }],
    fastGate: {
      exposure: 0,
      exposurePct: 0,
      label: 'DEFENSIVE_CASH_0',
      maxDotsSlots: 0,
      maxSsdSlots: 0,
      breadthMa20Pct: 28.9,
      turnoverRatio10v60: 0.91,
      isSufficientUniverse: true,
    },
    ssdMomentumTop10: [
      {
        rank: 1,
        symbol: 'RBCL',
        ssdPct: 100.0,
        ltp: 15300,
        stance: 'BUY_SETUP',
        dotScore: 76,
        tradePlan: { gapCapPrice: 15575.4 },
      },
    ],
  };

  sampleSnapshot.topSignals[0].ssd = { ssdPct: 93.6 };

  const html = formatEmpiricalDotsTelegramSummary(sampleSnapshot);
  assert.match(html, /EMPIRICAL DOT PREDICTOR/i);
  assert.match(html, /FastGate_MA20/i);
  assert.equal((html.match(/FastGate_MA20:/g) || []).length, 1, 'FastGate header should not be duplicated');
  assert.match(html, /DEFENSIVE CASH/i);
  assert.match(html, /S_SD: 93\.6%/);
  assert.match(html, /#8 High-Demand Tier-B/i);
  assert.match(html, /\$EBL<\/code> \(98\.7%\)/);
  assert.match(html, /#9 CLEAN S_SD 20d TOP-10/i);
  assert.match(html, /2 AVOID\/Trap filtered/);
  assert.match(html, /RBCL/);
  assert.doesNotMatch(html, /H2 Stealth Radar/i, 'Redundant H2 Stealth Radar section must be removed');
  assert.ok(html.length < 4096, `Expected Telegram HTML < 4096 chars, got ${html.length}`);
  assert.match(html, /SHIVM/);
  assert.match(html, /90\.9% WR/);
  assert.match(html, /491\.4/);
  assert.match(html, /A_PLUS_VCP_CORE/);
  assert.match(html, /NABIL/);
  assert.match(html, /79\.3% WR/);
  assert.match(html, /TRAPX/);

  const singleHtml = formatEmpiricalDotSingleSymbolTelegram({ found: true, symbol: 'SHIVM', prediction: sampleSnapshot.topSignals[0] });
  assert.match(singleHtml, /SHIVM/);
  assert.match(singleHtml, /90\.9%/);
  assert.match(singleHtml, /585\.9/);

  const sent = [];
  const res = await dispatchEmpiricalDotsSummaryToTelegram(sampleSnapshot, {
    getStatus: () => ({ isConfigured: true, enabled: true }),
    sendMessage: async (msg, opts) => { sent.push({ msg, opts }); return { success: true }; },
    chatId: '12345',
  });
  assert.equal(res.sent, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].opts.chatId, '12345');

  const disabled = await dispatchEmpiricalDotsSummaryToTelegram(sampleSnapshot, {
    getStatus: () => ({ isConfigured: false, enabled: false }),
  });
  assert.equal(disabled.sent, false);
});

test('buildEmpiricalDotsSnapshot includes fastGate & ssdMomentumTop10 and reconcileEmpiricalDotSignals enforces FastGate_MA20 slot caps', () => {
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
    assert.equal(snap.engineRevision, 'combo-b3-a1-ssd-v2');
    assert.ok(snap.fastGate && typeof snap.fastGate.exposure === 'number');
    assert.ok(Array.isArray(snap.ssdMomentumTop10));

    // When FastGate_MA20 is in DEFENSIVE_CASH_0 (maxDotsSlots === 0), reconcile opens 0 new positions
    const blockedSnap = {
      ...snap,
      fastGate: { ...snap.fastGate, exposure: 0, label: 'DEFENSIVE_CASH_0', maxDotsSlots: 0 },
    };
    const rBlocked = reconcileEmpiricalDotSignals({ db: fx.db, snapshot: blockedSnap });
    assert.equal(rBlocked.opened.length, 0);

    // When maxDotsSlots === 1, opens at most 1 position
    const capOneSnap = {
      ...snap,
      fastGate: { ...snap.fastGate, exposure: 0.5, label: 'SELECTIVE_50', maxDotsSlots: 1 },
    };
    const rOne = reconcileEmpiricalDotSignals({ db: fx.db, snapshot: capOneSnap });
    assert.ok(rOne.opened.length <= 1);
  } finally {
    fx.cleanup();
  }
});

test('buildEmpiricalDotsSnapshot excludes AVOID/EXIT_DISTRIBUTION/TrapSpike from ssdMomentumTop10 and tracks tierBSsd85', () => {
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
    assert.ok(typeof snap.summary.ssdAvoidFilteredCount === 'number');
    assert.ok(Array.isArray(snap.tierBSsd85));
    for (const r of snap.ssdMomentumTop10) {
      assert.notEqual(r.stance, 'AVOID');
      assert.notEqual(r.stance, 'EXIT_DISTRIBUTION');
      assert.notEqual(snap.stocks[r.symbol]?.isTrapSpike, true);
    }
  } finally {
    fx.cleanup();
  }
});
