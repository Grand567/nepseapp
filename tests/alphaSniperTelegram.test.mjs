import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

import { db } from '../proxy/db/ledgerStore.js';
import {
  selectAlphaSniperPicks,
  auditSingleSymbol22Features,
  recordAlphaSniperDispatch,
  evaluateAlphaSniperTrackRecord,
  formatAlphaSniperTelegramHtml,
  formatSingleSymbolScanHtml,
  formatTrackRecordHtml,
  formatDividendKingsTelegramHtml,
  formatLockinUnlocksTelegramHtml,
} from '../proxy/utils/alphaSniperEngine.mjs';
import { queryDividendKings, queryLockinCalendar } from '../proxy/utils/tradersZoneEngine.mjs';
import { dispatchUnifiedEodStrategy } from '../proxy/utils/unifiedEodStrategy.mjs';
import { formatMorningDigestHtml } from '../proxy/telegramNotifier.mjs';
import tradersZoneRouter from '../proxy/routes/tradersZoneRoutes.mjs';

const ROOT = process.cwd();

test('Alpha Sniper: live SQLite selector, Overheat Guard (>50% breadth), and zero corrupt values', () => {
  const res = selectAlphaSniperPicks(db, { ignoreCooldown: true });
  assert.ok(res.asOfDate, 'asOfDate present');
  assert.equal(res.zeroSumVerified, true, 'Zero-sum verified on live DB');
  assert.ok(Number.isFinite(res.breadthPct) && res.breadthPct >= 0 && res.breadthPct <= 100);
  assert.ok(Array.isArray(res.top3Sectors) && res.top3Sectors.length >= 1);

  // If primaryPick exists, verify Track 1 & Track 2 are disabled and only Track 3 SM13 low-sample sleeve qualifies
  if (res.primaryPick) {
    const p = res.primaryPick;
    assert.equal(p.qualifiesTrack1, false, 'Track 1 Graham 5D must be disabled');
    assert.equal(p.qualifiesTrack2, false, 'Track 2 Quiet Alpha must be disabled');
    assert.equal(p.qualifiesTrack3, true, 'Only Track 3 SM13 low-sample sleeve qualifies');
    assert.equal(p.lowSampleSleeve, true, 'Primary pick must carry lowSampleSleeve flag');
    assert.ok(p.avgTurnover20 >= 2_500_000, 'Liquidity >= 25L');
    assert.ok(p.lockinAlert == null, 'No lock-in within 30d');
    assert.ok(p.rvol20 == null || p.rvol20 < 1.5, 'No loud RVOL >= 1.5x spike');
    assert.ok(p.rsi14 == null || p.rsi14 <= 70, 'No overbought RSI > 70');
    assert.ok(p.brokerChurnPct == null || p.brokerChurnPct < 35, `Broker churn must be < 35% (got ${p.brokerChurnPct})`);
    assert.ok(p.bcr3_15d >= 25 && p.bcr3_15d < 58, 'Non-cornered 15D BCR3 in [25%, 58%)');
    assert.ok(p.nbar15d >= 1.25, '15D NBAR >= 1.25x');
    assert.ok(p.brokerChurn15dPct < 35, '15D broker churn < 35%');
    assert.ok(p.executionPlan.gapAbortPrice > p.ltp, 'Gap abort price set above LTP');
    assert.ok(p.executionPlan.slPrice < p.ltp && p.executionPlan.t1Price > p.ltp, 'Valid SL & T1 bracket');
  }

  // Overheat Guard test: breadth > 50% MUST suppress active primary pick
  const overheated = selectAlphaSniperPicks(db, { ignoreCooldown: true, overrideBreadthPct: 62.5 });
  assert.equal(overheated.regime, 'OVERHEATED_HOLD');
  assert.equal(overheated.primaryPick, null, 'Overheated breadth (>50%) must suppress primary buy pick');
});

test('Alpha Sniper: 22-Feature single-symbol /scan audit & HTML formatters (<3800 chars, zero NaN/undefined)', () => {
  const scanGbime = auditSingleSymbol22Features(db, 'GBIME');
  assert.equal(scanGbime.found, true);
  assert.equal(scanGbime.symbol, 'GBIME');
  assert.ok(Number.isFinite(scanGbime.rsRating));
  assert.ok(Array.isArray(scanGbime.failedVetoes));

  const scanHtml = formatSingleSymbolScanHtml(scanGbime);
  assert.ok(scanHtml.length > 100 && scanHtml.length < 3800, 'Scan HTML bounded for Telegram');
  assert.ok(!/\bNaN\b|\bundefined\b/.test(scanHtml), 'Zero NaN/undefined in scan HTML');

  const scanBad = auditSingleSymbol22Features(db, 'NOT_A_REAL_SCRIP_999');
  assert.equal(scanBad.found, false);

  const sniperRes = selectAlphaSniperPicks(db, { ignoreCooldown: true });
  const standaloneHtml = formatAlphaSniperTelegramHtml(sniperRes, { mode: 'standalone' });
  assert.ok(standaloneHtml.length > 100 && standaloneHtml.length < 3800);
  assert.ok(!/\bNaN\b|\bundefined\b/.test(standaloneHtml));

  const dkHtml = formatDividendKingsTelegramHtml(queryDividendKings(db));
  assert.ok(dkHtml.includes('DIVIDEND KINGS') && dkHtml.length < 3800 && !/\bNaN\b|\bundefined\b/.test(dkHtml));

  const lkHtml = formatLockinUnlocksTelegramHtml(queryLockinCalendar(db, { type: 'ALL' }));
  assert.ok(lkHtml.includes('LOCK-IN UNLOCKS') && lkHtml.length < 3800 && !/\bNaN\b|\bundefined\b/.test(lkHtml));
});

test('Alpha Sniper: SQLite dispatch log + forward track record round-trip (cleaned up after test)', () => {
  const syntheticDate = '2026-10-05';
  const syntheticResult = {
    asOfDate: syntheticDate,
    breadthPct: 34.2,
    regime: 'ACTIVE_SNIPER',
    primaryPick: {
      symbol: 'GBIME',
      track: 'GRAHAM_FORTRESS',
      score: 88,
      ltp: 240,
      leadBuyVwap: 239,
      rsRating: 86,
      bcr3BuyPct: 36.4,
      nbar5d: 1.8,
      leadBrokerId: 58,
      executionPlan: { entryLow: 237, entryHigh: 242, gapAbortPrice: 249.6, slPrice: 228, t1Price: 258, t2Price: 264 },
    },
  };

  try {
    const rec = recordAlphaSniperDispatch(db, syntheticResult);
    assert.equal(rec.recorded, true);
    const tr = evaluateAlphaSniperTrackRecord(db, 10);
    assert.ok(tr.total >= 1);
    const found = tr.records.find((r) => r.dispatchDate === syntheticDate && r.symbol === 'GBIME');
    assert.ok(found, 'Logged pick returned by evaluateAlphaSniperTrackRecord');
    assert.ok(found.net10d != null && Number.isFinite(found.net10d), 'Realized 10D net return computed from SQLite');
    assert.ok('churnPct' in found, 'churnPct field present in track record');
    const trHtml = formatTrackRecordHtml(tr);
    assert.ok(trHtml.includes('GBIME') && !/\bNaN\b|\bundefined\b/.test(trHtml));
  } finally {
    db.prepare(`DELETE FROM alpha_sniper_dispatch_log WHERE dispatch_date = ? AND symbol = ?`).run(syntheticDate, 'GBIME');
  }
});

test('Option A: Unified EOD Priority 0 integration + Morning Digest Gap-Abort box (dryRun, zero live spam)', async () => {
  const dry = await dispatchUnifiedEodStrategy({ db, dryRun: true, skipDeepFundamentals: true });
  assert.equal(dry.dryRun, true);
  assert.ok(dry.selection?.alphaSniper, 'Unified EOD attaches selection.alphaSniper');
  assert.ok(dry.html.includes('PRIORITY 0 — 15D VALUE FORTRESS SM13 (LOW-SAMPLE SLEEVE)'), 'Unified EOD HTML includes Priority 0 Low-Sample Sleeve headline');
  assert.ok(!/81\.3%|93\.3%/.test(dry.html), 'Unified EOD HTML must not contain unverified 81.3% / 93.3% badges');
  assert.ok(!/\bNaN\b|\bundefined\b/.test(dry.html), 'Unified EOD HTML free of NaN/undefined');

  const morningHtml = formatMorningDigestHtml([], [], '2026-12-30', {
    alphaSniper: {
      asOfDate: '2026-12-29',
      primaryPick: {
        symbol: 'SHL',
        track: 'QUIET_ALPHA',
        score: 84,
        rsRating: 89,
        executionPlan: { entryLow: 452, entryHigh: 461, gapAbortPrice: 476, slPrice: 434.8, slPct: 5.0, t1Price: 492, t2Price: 503 },
      },
    },
  });
  assert.ok(morningHtml.includes('ALPHA SNIPER PRE-OPEN CHECK'), 'Morning digest includes Alpha Sniper Gap-Abort box');
  assert.ok(morningHtml.includes('ABORT if Open &gt; Rs. 476'), 'Morning digest includes +4% Gap-Open Abort ceiling');
});

test('Option A: Express PRO gating on /api/market/alpha-sniper & /api/market/alpha-scan/:symbol + UI isolation', async () => {
  const uiSrc = fs.readFileSync(path.join(ROOT, 'src/components/AlphaSniperService.tsx'), 'utf8');
  assert.ok(!/better-sqlite3|ledgerStore/.test(uiSrc), 'AlphaSniperService respects UI layer isolation');

  const app = express();
  app.use('/api', tradersZoneRouter);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const freeRes = await fetch(`${base}/api/market/alpha-sniper`, { headers: { 'x-simulate-tier': 'free' } });
    assert.equal(freeRes.status, 403, 'Free tier rejected with 403 on /api/market/alpha-sniper');

    const proRes = await fetch(`${base}/api/market/alpha-sniper`, { headers: { 'x-simulate-tier': 'pro' } });
    assert.equal(proRes.status, 200);
    const proBody = await proRes.json();
    assert.equal(proBody.success, true);
    assert.ok(proBody.asOfDate);

    const scanRes = await fetch(`${base}/api/market/alpha-scan/GBIME`, { headers: { 'x-simulate-tier': 'pro' } });
    assert.equal(scanRes.status, 200);
    const scanBody = await scanRes.json();
    assert.equal(scanBody.found, true);
    assert.equal(scanBody.symbol, 'GBIME');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
