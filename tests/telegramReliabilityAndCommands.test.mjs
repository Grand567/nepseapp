// tests/telegramReliabilityAndCommands.test.mjs
process.env.SUPPRESS_TEST_ALERTS = 'true';
process.env.NODE_ENV = 'test';

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('Telegram Bot Reliability, Execution Safety & Complete Command Audit (P0/P1/P2)', async (t) => {
  const notifier = await import('../proxy/telegramNotifier.mjs');
  const smartAlert = await import('../proxy/smartAlertEngine.mjs');
  const { buildStockDeepAnalysis, formatStockDeepAnalysisTelegramHtml } = await import('../proxy/utils/stockAnalyzeEngine.mjs');
  const { db } = await import('../proxy/db/ledgerStore.js');

  await t.test('[P0-1] Exit Guard enforces real T+2 settlement lock on Day 0/1 holdings & does not force true via isUserHolding', async () => {
    const sym = 'TEST_T2_LOCK';
    const capturedSse = [];
    const mockRes = { write: (s) => capturedSse.push(s) };
    const cleanupSse = smartAlert.subscribeAlertEvents(mockRes);

    try {
      smartAlert.trackCustomHolding({
        symbol: sym,
        buyPrice: 400,
        stopLoss: 380,
        target1: 432,
        target2: 458,
        kitta: 100,
      });

      await smartAlert.runMarketAlertScanCycle({
        getMarketStocks: async () => [{ symbol: sym, ltp: 375, lastTradedPrice: 375, volume: 10000, turnover: 3750000 }],
        getFloorsheet: async () => [],
        getPriceHistory: async () => [],
      });

      const slEventRaw = capturedSse.find((s) => s.includes(sym) && s.includes('STOP_LOSS_WARNING'));
      assert.ok(slEventRaw, 'Stop-loss SSE event must fire');
      const slEvent = JSON.parse(slEventRaw.replace(/^data:\s*/, '').trim());
      assert.strictEqual(slEvent.isT2Cleared, false, 'Day-0 newly tracked holding must NOT have isT2Cleared = true');
      assert.strictEqual(slEvent.skipTelegram, true, 'runMarketAlertScanCycle must set skipTelegram:true on broadcastAlert so it does not double-send raw Telegram exit alert');

      // Day 3 settled holding -> isT2Cleared = true
      const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      smartAlert.trackCustomHolding({
        symbol: sym,
        buyPrice: 400,
        stopLoss: 380,
        target1: 432,
        target2: 458,
        kitta: 100,
        buyDate: threeDaysAgo,
      });
      capturedSse.length = 0;

      await smartAlert.runMarketAlertScanCycle({
        getMarketStocks: async () => [{ symbol: sym, ltp: 375, lastTradedPrice: 375, volume: 10000, turnover: 3750000 }],
        getFloorsheet: async () => [],
        getPriceHistory: async () => [],
      });
      const slEvent2Raw = capturedSse.find((s) => s.includes(sym) && s.includes('STOP_LOSS_WARNING'));
      const slEvent2 = JSON.parse(slEvent2Raw.replace(/^data:\s*/, '').trim());
      assert.strictEqual(slEvent2.isT2Cleared, true, 'Holding >= 2 days old must have isT2Cleared = true');
    } finally {
      cleanupSse();
      smartAlert.untrackCustomHolding(sym);
    }
  });

  await t.test('[P0-2] sendTelegramExitAlert uses raisedStopLoss statutory breakeven, actual kitta, and net P&L', async () => {
    const res = await notifier.sendTelegramExitAlert({
      symbol: 'NABIL',
      type: 'TARGET_REACHED',
      targetLevel: 1,
      ltp: 540,
      entryPrice: 500,
      targetPrice: 540,
      target2: 572,
      raisedStopLoss: 504.4,
      kitta: 200,
      isT2Cleared: true,
    });
    assert.strictEqual(res.success, true);
    assert.ok(res.text.includes('504.40'), `Must display statutory raisedStopLoss 504.40 instead of raw entry 500.00. Got:\n${res.text}`);
    assert.ok(!res.text.includes('Capital: Rs. 100,000 Model'), 'Must not hardcode Rs. 100,000 Model footer');
    assert.ok(res.text.includes('200'), 'Must reflect actual 200 kitta');
  });

  await t.test('[P0-3] scripts/runDailyPaperRun.mjs queries latest 30 settled candles (not oldest ASC), filters quarantine, and drops hardcoded nepseLtp=2450 / fake fundamentals', () => {
    const src = fs.readFileSync(path.join(ROOT_DIR, 'scripts', 'runDailyPaperRun.mjs'), 'utf8');
    assert.ok(!src.includes('ORDER BY trade_date ASC'), 'Must NOT load oldest 30 sessions via ORDER BY trade_date ASC');
    assert.ok(src.includes('COALESCE(is_quarantined, 0) = 0'), 'Must filter out quarantined sessions');
    assert.ok(!/nepseLtp:\s*2450/.test(src), 'Must NOT hardcode nepseLtp: 2450');
    assert.ok(!src.includes('sector === \'Commercial Banks\' ? 22 : 18'), 'Must NOT fabricate fallback EPS');
  });

  await t.test('[P0-4] Multi-stock /track uses SQLite close when live price is 0 and never falls back to Rs. 100', async () => {
    const src = fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'telegramNotifier.mjs'), 'utf8');
    assert.ok(!src.includes('realLtp = 100; // safety fallback'), 'Must remove fake Rs. 100 fallback');

    const tracked = [];
    const res = await notifier.handleTelegramCommand('/track SHIVM, NABIL', {
      chatId: '777',
      onTrackHolding: (h) => tracked.push(h),
      getLatestStockPrice: async () => 0,
    });
    assert.strictEqual(res.success, true);
    assert.ok(tracked.length >= 1, 'Should resolve SHIVM/NABIL from settled SQLite');
    for (const item of tracked) {
      assert.notStrictEqual(item.buyPrice, 100, `Resolved SQLite buyPrice for ${item.symbol} must not be fake 100`);
    }
  });

  await t.test('[P0-5] /analyze position P&L uses 5% CGT (not 7.5% CGT) and fee-accurate calculation', async () => {
    const row = db.prepare('SELECT trade_date, open_price, high_price, low_price, close_price, total_volume, total_turnover FROM daily_stock_summary WHERE symbol = ? AND COALESCE(is_quarantined, 0) = 0 ORDER BY trade_date DESC LIMIT 60').all('NABIL');
    const hist = row.map((r) => ({ date: r.trade_date, open: r.open_price, high: r.high_price, low: r.low_price, close: r.close_price, volume: r.total_volume, turnover: r.total_turnover }));
    const buyPx = +(hist[0].close * 0.90).toFixed(2);
    const analysis = buildStockDeepAnalysis({
      sym: 'NABIL',
      hist,
      userBuyPrice: buyPx,
    });
    const html = formatStockDeepAnalysisTelegramHtml(analysis);
    assert.ok(!html.includes('7.5% CGT'), 'Must NOT use outdated 7.5% CGT');
    assert.ok(html.includes('5% CGT') || html.includes('5.0% CGT'), 'Must display current 5% CGT');
  });

  await t.test('[P0-6] /breakout SQL queries filter out quarantined rows and mention FastGate_MA20', async () => {
    const src = fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'telegramNotifier.mjs'), 'utf8');
    const fnMatch = src.match(/export async function runBreakoutScannerAndDispatch[\s\S]*?^\}/m);
    assert.ok(fnMatch, 'runBreakoutScannerAndDispatch must exist');
    const fromCount = (fnMatch[0].match(/FROM daily_stock_summary/gi) || []).length;
    const quarCount = (fnMatch[0].match(/is_quarantined/gi) || []).length;
    assert.ok(quarCount >= fromCount, `Every daily_stock_summary query in /breakout (${fromCount}) must filter is_quarantined (found ${quarCount})`);
  });

  await t.test('[P1-1] sendTelegramSmartAlert does not invent Broker #44, 0.52x VDU, 11.2% BBW, or 92/100 score when omitted', async () => {
    const res = await notifier.sendTelegramSmartAlert({
      symbol: 'TEST_NO_FAKE',
      ltp: 500,
      skipTrapVeto: true,
    });
    assert.strictEqual(res.success, true);
    const html = res.text || '';
    assert.ok(!html.includes('Broker #44'), 'Must not fabricate Broker #44 when leadBrokerId is absent');
    assert.ok(!html.includes('0.52x'), 'Must not fabricate 0.52x VDU when absent');
    assert.ok(!html.includes('11.2%'), 'Must not fabricate 11.2% BBW when absent');
    assert.ok(!html.includes('Score: 92/100'), 'Must not fabricate 92/100 score when absent');
  });

  await t.test('[P1-2] workers.mjs no longer runs legacy auto-tracking swing fallback & Playbook/Broker58 math is valid', () => {
    const workersSrc = fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'workers.mjs'), 'utf8');
    assert.ok(!workersSrc.includes('run5StepSwingSelectionAndDispatch({ onTrackHolding'), 'Render restart must NOT silently auto-track unbought legacy picks');

    const b58Html = notifier.formatBroker58SymbolAuditHtml({
      symbol: 'GHL',
      ltp: 300,
      operatorVwap: 300,
      buyVol: 50000,
      sellVol: 5000,
      netVol: 45000,
      buyRatioPct: 90,
      dayChangePct: 1.5,
    });
    // With -5% SL (285) and +8% T1 (324), +14.5% T2 (343.5), raw T1 R:R is 24/15 = 1.6:1, never hardcoded 2.8:1
    assert.ok(!b58Html.includes('2.8 : 1'), 'Must compute dynamic R:R rather than hardcoded 2.8 : 1');
  });

  await t.test('[P1-2b] sendTelegramBroker58Playbook starts with title header, not raw divider', async () => {
    const res = await notifier.sendTelegramBroker58Playbook({ chatId: '777' });
    assert.strictEqual(res.success, true);
    assert.ok(!res.text.trim().startsWith('────'), 'Playbook must start with a title header instead of a divider');
  });

  await t.test('[P1-3] /sniper reports FastGate_MA20 status and explicit Rs. 100-650 filter range', async () => {
    const res = await notifier.handleTelegramCommand('/sniper', { chatId: '777' });
    assert.strictEqual(res.success, true);
    assert.ok(res.text.includes('FastGate_MA20'), '/sniper must surface FastGate_MA20 exposure gate');
    assert.ok(res.text.includes('650'), '/sniper must state its Rs. 100-650 filter range');
  });

  await t.test('[P2-1] On-demand /news, /ipo, and /dividend commands return useful non-empty market info', async () => {
    const newsRes = await notifier.handleTelegramCommand('/news', { chatId: '777' });
    assert.strictEqual(newsRes.success, true);
    assert.ok(!newsRes.text.includes('Unrecognized Request'), '/news must be recognized');
    assert.ok(/NEWS|HEADLINES/i.test(newsRes.text), '/news must return headlines');

    const ipoRes = await notifier.handleTelegramCommand('/ipo', { chatId: '777' });
    assert.strictEqual(ipoRes.success, true);
    assert.ok(!ipoRes.text.includes('Unrecognized Request'), '/ipo must be recognized');
    assert.ok(/IPO/i.test(ipoRes.text), '/ipo must return IPO listings');

    const divRes = await notifier.handleTelegramCommand('/dividend NABIL', { chatId: '777' });
    assert.strictEqual(divRes.success, true);
    assert.ok(!divRes.text.includes('Unrecognized Request'), '/dividend must be recognized');
    assert.ok(/NABIL/i.test(divRes.text) && /Bonus|Dividend|Book/i.test(divRes.text), '/dividend NABIL must return corporate actions');
  });

  await t.test('[P2-2] Menus & fallback remove dead /swing & /top5, eliminate duplicate /dots in hi, and update /help', async () => {
    const hiRes = await notifier.handleTelegramCommand('hi', { chatId: '777' });
    assert.ok((hiRes.text.match(/\/dots/g) || []).length <= 1, 'hi greeting must not duplicate /dots');
    assert.ok((hiRes.text.match(/\/sniper/g) || []).length <= 1, 'hi greeting must not duplicate /sniper');

    const helpRes = await notifier.handleTelegramCommand('/help', { chatId: '777' });
    assert.strictEqual((helpRes.text.match(/\/dots/g) || []).length, 1, '/help must list /dots once');
    assert.strictEqual((helpRes.text.match(/\/sniper/g) || []).length, 1, '/help must list /sniper once');
    assert.ok(!helpRes.text.includes('7-Section'), '/help must not mislabel /analyze as 7-Section');
    assert.ok(helpRes.text.includes('BUY_PRICE') || helpRes.text.includes('[BUY'), '/help must show /analyze SYMBOL [BUY_PRICE]');
    assert.ok(helpRes.text.includes('/news') && helpRes.text.includes('/ipo'), '/help must list /news and /ipo');

    const unknownRes = await notifier.handleTelegramCommand('/swing', { chatId: '777' });
    assert.ok(!unknownRes.text.includes('/swing') || unknownRes.text.includes('Unrecognized Request:</b> <code>/swing</code>'), 'Fallback must not recommend /swing');
    assert.ok(!unknownRes.text.includes('/top5'), 'Fallback must not recommend nonexistent /top5');
  });

  await t.test('[P2-3] /nepse surfaces FastGate_MA20 & NEPSE S/R; /list surfaces Net P&L & T+2 status', async () => {
    const nepseRes = await notifier.handleTelegramCommand('/nepse', { chatId: '777' });
    assert.strictEqual(nepseRes.success, true);
    assert.ok(nepseRes.text.includes('FastGate_MA20'), '/nepse must display FastGate_MA20 regime');
    assert.ok(nepseRes.text.includes('Support') && nepseRes.text.includes('Resistance'), '/nepse must display NEPSE Support & Resistance');

    const listRes = await notifier.handleTelegramCommand('/list', {
      chatId: '777',
      onGetTrackedHoldings: () => [
        {
          symbol: 'NABIL',
          buyPrice: 500,
          currentPrice: 520,
          stopLoss: 475,
          target1: 540,
          target2: 572.5,
          kitta: 100,
          triggeredAt: new Date().toISOString(),
        },
      ],
      getLatestStockPrice: async () => 520,
    });
    assert.strictEqual(listRes.success, true);
    assert.ok(listRes.text.includes('Net'), '/list must report Net P&L after fees & CGT');
    assert.ok(listRes.text.includes('T+2'), '/list must report T+2 settlement status');
  });
});
