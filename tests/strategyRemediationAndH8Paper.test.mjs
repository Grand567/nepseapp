import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { db } from '../proxy/db/ledgerStore.js';
import { selectAlphaSniperPicks, auditSingleSymbol22Features } from '../proxy/utils/alphaSniperEngine.mjs';
import { compute5dBrokerChurnMetrics } from '../proxy/utils/empiricalDotsService.mjs';
import { buildUnifiedEodSelection, formatUnifiedEodTelegramHtml } from '../proxy/utils/unifiedEodStrategy.mjs';
import { getH8PaperTrackSnapshot, stepH8PaperTrack } from '../proxy/utils/h8PaperTrackEngine.mjs';

const ROOT = process.cwd();

test('Step 1: Alpha Sniper disables Track 2 (Quiet Alpha) & Track 1, removes 81.3%/93.3% badges, and flags StrategyLab EMA20/50', () => {
  const res = selectAlphaSniperPicks(db, { ignoreCooldown: true });
  assert.equal(res.activeTrackPolicy, 'TRACK_3_SM13_LOW_SAMPLE_ONLY');
  assert.ok(Array.isArray(res.disabledTracks) && res.disabledTracks.some((t) => t.id === 'TRACK_2_QUIET_ALPHA'));
  for (const cand of res.candidates || []) {
    assert.equal(cand.qualifiesTrack1, false);
    assert.equal(cand.qualifiesTrack2, false);
    assert.equal(cand.qualifiesTrack3, true);
  }
  const scan = auditSingleSymbol22Features(db, 'GBIME');
  assert.equal(scan.qualifiesTrack1, false);
  assert.equal(scan.qualifiesTrack2, false);
  assert.equal(scan.track2Disabled, true);

  const engineSrc = fs.readFileSync(path.join(ROOT, 'proxy/utils/alphaSniperEngine.mjs'), 'utf8');
  const uiSrc = fs.readFileSync(path.join(ROOT, 'src/components/AlphaSniperService.tsx'), 'utf8');
  const labSrc = fs.readFileSync(path.join(ROOT, 'src/components/StrategyLabService.tsx'), 'utf8');
  assert.ok(!/81\.3%|93\.3%/.test(engineSrc), 'alphaSniperEngine must not contain hardcoded 81.3% / 93.3% badges');
  assert.ok(!/81\.3%|93\.3%/.test(uiSrc), 'AlphaSniperService must not display hardcoded 81.3% / 93.3% badges');
  assert.ok(labSrc.includes('empiricalWarning') && labSrc.includes('-61.8%'), 'StrategyLabService must flag EMA20/50 preset with empirical loss warning');
  assert.ok(!/better-sqlite3|ledgerStore/.test(labSrc), 'StrategyLabService respects UI layer isolation');
});

test('Step 2: compute5dBrokerChurnMetrics & buildUnifiedEodSelection enforce Broker Churn < 35% on Dots #5 and #8', () => {
  const cleanRollup = {
    '2026-12-20': { '58': [1000, 0], '34': [0, 1000] },
    '2026-12-21': { '58': [1000, 0], '34': [0, 1000] },
    '2026-12-22': { '58': [1000, 0], '34': [0, 1000] },
    '2026-12-23': { '58': [1000, 0], '34': [0, 1000] },
    '2026-12-24': { '58': [1000, 0], '34': [0, 1000] },
  };
  const mClean = compute5dBrokerChurnMetrics(cleanRollup, '2026-12-24');
  assert.equal(mClean.brokerChurn5dPct, 0);
  assert.equal(mClean.nb3_5dPct, 100);

  const churnyRollup = {
    '2026-12-20': { '58': [500, 450], '34': [450, 500] },
    '2026-12-21': { '58': [500, 450], '34': [450, 500] },
    '2026-12-22': { '58': [500, 450], '34': [450, 500] },
    '2026-12-23': { '58': [500, 450], '34': [450, 500] },
    '2026-12-24': { '58': [500, 450], '34': [450, 500] },
  };
  const mChurn = compute5dBrokerChurnMetrics(churnyRollup, '2026-12-24');
  assert.ok(mChurn.brokerChurn5dPct >= 90, `Expected high churn >= 90%, got ${mChurn.brokerChurn5dPct}`);

  const sel = buildUnifiedEodSelection({
    lockinMap: new Map(),
    dotSnapshot: {
      asOfDate: '2026-12-29',
      marketRegime: 'NEUTRAL',
      topSignals: [
        { symbol: 'CLEAN1', convictionTier: 'A+', stance: 'STRONG_BUY', historicalWinRatePct: 75, dotScore: 88, ltp: 400, ssd: { ssdPct: 82 }, brokerChurn5dPct: 22.4, tradePlan: { stopLossPrice: 364, targetPrice: 460 } },
        { symbol: 'CHURNY1', convictionTier: 'A+', stance: 'STRONG_BUY', historicalWinRatePct: 80, dotScore: 92, ltp: 420, ssd: { ssdPct: 88 }, brokerChurn5dPct: 41.2, tradePlan: { stopLossPrice: 382, targetPrice: 483 } },
      ],
      tierBSsd85: [
        { symbol: 'TB_CLEAN', convictionTier: 'B', stance: 'BUY_SETUP', ltp: 300, ssd: { ssdPct: 90 }, brokerChurn5dPct: 28.0 },
        { symbol: 'TB_CHURN', convictionTier: 'B', stance: 'BUY_SETUP', ltp: 310, ssd: { ssdPct: 92 }, brokerChurn5dPct: 37.5 },
      ],
    },
  });

  assert.deepEqual(sel.picks.map((p) => p.symbol), ['CLEAN1'], 'High-churn P1 Dots pick must be vetoed');
  assert.deepEqual(sel.tierBSsd85.map((p) => p.symbol), ['TB_CLEAN'], 'High-churn Tier-B #8 pick must be vetoed');
  assert.equal(sel.filterStats.churnVetoCount, 2, 'Two high-churn symbols counted in churnVetoCount');
  const html = formatUnifiedEodTelegramHtml(sel);
  assert.ok(html.includes('Churn 22.4%'), 'Unified HTML shows 5D churn on passing pick');
  assert.ok(!html.includes('76–81% WR'), 'Hardcoded 76-81% WR label removed from Unified EOD HTML');
});

test('Step 3: H8 Paper-Trade Only track evaluates live SQLite & steps cleanly in isolated state without touching real money', () => {
  const tmpState = path.join(os.tmpdir(), `h8_paper_test_${Date.now()}.json`);
  try {
    const snap = getH8PaperTrackSnapshot(db, { statePath: tmpState });
    assert.equal(snap.paperTradeOnly, true);
    assert.ok(snap.asOfDate, 'asOfDate resolved from live SQLite');
    assert.ok(Array.isArray(snap.h8Candidates));
    assert.ok(Array.isArray(snap.h3Candidates));
    assert.equal(snap.h8.rules.tpPct, 8);
    assert.equal(snap.h8.rules.slPct, 8);
    assert.equal(snap.h3.rules.tpPct, 6);
    assert.equal(snap.h3.rules.slPct, 10);

    const stepped = stepH8PaperTrack(db, { statePath: tmpState });
    assert.equal(stepped.stepped, true);
    assert.equal(stepped.h8.lastSteppedDate, snap.asOfDate);
    assert.equal(stepped.h3.lastSteppedDate, snap.asOfDate);

    // Idempotency check on same date
    const second = stepH8PaperTrack(db, { statePath: tmpState });
    assert.equal(second.stepped, false, 'Must not double-step the same session date');

    const journalUi = fs.readFileSync(path.join(ROOT, 'src/components/PaperTradingJournalScreen.tsx'), 'utf8');
    assert.ok(journalUi.includes('H8 Paper-Only Track') && journalUi.includes('PAPER-TRADE ONLY'));
    assert.ok(!/better-sqlite3|ledgerStore/.test(journalUi), 'PaperTradingJournalScreen respects UI layer isolation');

    const unifiedSrc = fs.readFileSync(path.join(ROOT, 'proxy/utils/unifiedEodStrategy.mjs'), 'utf8');
    assert.ok(unifiedSrc.includes('stepH8PaperTrack(activeDb, { dotSnapshot })'), 'Unified EOD must auto-step H8 vs H3 paper tracker after live EOD settlement');
  } finally {
    try { if (fs.existsSync(tmpState)) fs.unlinkSync(tmpState); } catch (_) {}
  }
});
