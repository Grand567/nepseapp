import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  upsertUserSmartAlert,
  listUserSmartAlerts,
  deleteUserSmartAlert,
  evaluateAndDispatchUserSmartAlerts,
} from '../proxy/utils/userSmartAlertsStore.mjs';
import {
  fitPlattScaling,
  applyPlattCalibration,
} from '../src/utils/walkForwardCalibration.js';
import { predictMultiHorizonProbabilities } from '../proxy/quant/predictorEngine.mjs';

test('User Smart Alerts store persists rules, enforces anti-spam cooldown, and dispatches Telegram + Push', async () => {
  const tmpFile = path.join(os.tmpdir(), `drabyashree_alerts_test_${Date.now()}.json`);
  try {
    const add1 = upsertUserSmartAlert({ id: 'a1', symbol: 'NABIL', dir: 'broker_buyer_control', level: 10 }, { filePath: tmpFile });
    const add2 = upsertUserSmartAlert({ id: 'a2', symbol: 'CHCL', dir: 'rsi_below', level: 32 }, { filePath: tmpFile });
    assert.equal(add1.ok, true);
    assert.equal(add2.ok, true);
    assert.equal(listUserSmartAlerts({ filePath: tmpFile }).length, 2);

    const tgCalls = [];
    const pushCalls = [];
    const stocks = [
      { symbol: 'NABIL', sector: 'Commercial Banks', ltp: 555, pChange: 2.1, bcr3BuyPct: 48, scr3SellPct: 28 },
      { symbol: 'CHCL', sector: 'Hydro Power', ltp: 490, pChange: -1.5, rsi: 28.4 },
    ];

    const t0 = Date.now();
    const run1 = await evaluateAndDispatchUserSmartAlerts(stocks, {
      filePath: tmpFile,
      nowMs: t0,
      sendTelegramFn: async (html) => { tgCalls.push(html); return { ok: true }; },
      dispatchPushFn: async (item) => { pushCalls.push(item); },
    });
    assert.equal(run1.triggered.length, 2, 'Both NABIL Broker Dominance and CHCL RSI Oversold trigger');
    assert.equal(run1.dispatchedTelegram, 2);
    assert.equal(run1.dispatchedPush, 2);
    assert.ok(tgCalls[0].includes('NABIL') || tgCalls[1].includes('NABIL'));

    // Immediate second run within 90m cooldown must NOT re-spam
    const run2 = await evaluateAndDispatchUserSmartAlerts(stocks, {
      filePath: tmpFile,
      nowMs: t0 + 10 * 60 * 1000,
      sendTelegramFn: async () => { tgCalls.push('SPAM'); return { ok: true }; },
      dispatchPushFn: async () => { pushCalls.push('SPAM'); },
    });
    assert.equal(run2.triggered.length, 0, 'Cooldown prevents duplicate dispatch within 90m');
    assert.equal(tgCalls.length, 2);

    // After cooldown expires (>90m), re-triggers cleanly
    const run3 = await evaluateAndDispatchUserSmartAlerts(stocks, {
      filePath: tmpFile,
      nowMs: t0 + 95 * 60 * 1000,
      sendTelegramFn: async (html) => { tgCalls.push(html); return { ok: true }; },
    });
    assert.equal(run3.triggered.length, 2);

    // Clean delete
    const del = deleteUserSmartAlert('a1', { filePath: tmpFile });
    assert.equal(del.removed, 1);
    assert.equal(listUserSmartAlerts({ filePath: tmpFile }).length, 1);
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});

test('Walk-Forward Platt Calibration fits chronological 70/30 OOS metrics and falls back cleanly on short history', () => {
  // Short history (< 20 samples) -> explicit HEURISTIC_FALLBACK
  const shortCal = fitPlattScaling([{ score: 1.0, label: 1 }, { score: -1.0, label: 0 }]);
  assert.equal(shortCal.isCalibrated, false);
  assert.equal(shortCal.mode, 'HEURISTIC_FALLBACK');
  assert.equal(shortCal.oosBrierScore, null);

  // 80 informative samples: positive score predicts label=1, negative predicts label=0
  const pairs = Array.from({ length: 80 }, (_, i) => {
    const z = i % 2 === 0 ? 1.4 : -1.4;
    const label = i % 2 === 0 ? 1 : 0;
    return { score: z, label };
  });
  const cal = fitPlattScaling(pairs, { minSamples: 20 });
  assert.equal(cal.isCalibrated, true);
  assert.equal(cal.mode, 'WALK_FORWARD_PLATT');
  assert.equal(cal.totalSamples, 80);
  assert.equal(cal.oosSampleSize, 24);
  assert.ok(cal.oosAccuracyPct >= 80, `Expected high OOS accuracy, got ${cal.oosAccuracyPct}%`);
  assert.ok(cal.oosBrierScore < 0.2, `Expected low OOS Brier score < 0.20, got ${cal.oosBrierScore}`);

  const pBull = applyPlattCalibration(1.4, cal);
  const pBear = applyPlattCalibration(-1.4, cal);
  assert.ok(pBull > 65 && pBear < 35, `Calibrated probabilities must separate bull (${pBull}) vs bear (${pBear})`);
});

test('predictMultiHorizonProbabilities integrates Walk-Forward Platt Calibration on 90-bar NEPSE series', () => {
  const candles = Array.from({ length: 90 }, (_, i) => {
    const base = 400 + i * 1.1 + Math.sin(i / 4) * 14;
    return {
      date: `2026-${String(Math.floor(i / 28) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
      open: +(base - 1).toFixed(2),
      high: +(base + 4).toFixed(2),
      low: +(base - 4).toFixed(2),
      close: +base.toFixed(2),
      volume: 15000 + (i % 7) * 2000,
    };
  });
  const res = predictMultiHorizonProbabilities(candles, { cdRatio: 81, ibor: 4.0 });
  assert.equal(res.supported, true);
  assert.equal(res.calibrationSummary.isCalibrated, true);
  assert.equal(res.calibrationSummary.mode, 'WALK_FORWARD_PLATT');
  assert.ok(res.calibrationSummary.totalSamples >= 50);
  assert.ok(res.calibrationSummary.oosSampleSize >= 15);
  assert.ok(Number.isFinite(res.calibrationSummary.oosBrierScore));
  assert.ok(res.horizons['3D'].calibration.isCalibrated);
});
