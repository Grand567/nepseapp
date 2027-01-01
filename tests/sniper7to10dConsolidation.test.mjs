import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import {
  SNIPER_MODE_STORAGE_KEY,
  SNIPER_MODE_EVENT,
  SNIPER_KIT_SERVICE_IDS,
  SNIPER_STOCK_TAB_IDS,
  getSniperFocusMode,
  setSniperFocusMode,
} from '../src/utils/sniperModePreference.js';
import { getMarketRulesAuditInventory } from '../src/constants/marketRules.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('1. Sniper Mode preference helper exports canonical IDs and defaults safely to false', () => {
  assert.equal(SNIPER_MODE_STORAGE_KEY, 'nepse_sniper_focus_mode');
  assert.equal(SNIPER_MODE_EVENT, 'dravyashree_sniper_mode_changed');
  assert.deepEqual(SNIPER_KIT_SERVICE_IDS, [
    'swing-trade-selector',
    'breakout-stocks',
    'broker-smart-flow',
    'stealth-accumulation-tracker',
    'promoter-shares',
  ]);
  assert.deepEqual(SNIPER_STOCK_TAB_IDS, [
    'overview',
    'broker_dominance',
    'technicals',
    'market_depth',
  ]);
  assert.equal(getSniperFocusMode(), false);
  assert.equal(setSniperFocusMode(true), true);
});

test('2. marketRules.js audit inventory reflects 5% / 8% two-tier index circuit breakers', () => {
  const inv = getMarketRulesAuditInventory();
  const circuitRule = inv.find((r) => /Index/i.test(r.rule) && /Circuit/i.test(r.rule));
  assert.ok(circuitRule, 'Index Circuit Breaker audit entry must exist');
  assert.ok(circuitRule.rule.includes('5%, 8%'), `Expected (5%, 8%) in rule, got: ${circuitRule.rule}`);
  assert.ok(!circuitRule.rule.includes('4%, 5%, 6%'), 'Legacy (4%, 5%, 6%) text must be removed');
});

test('3. ShortTermProfitPlan.jsx uses canonical calculateRoundTripNetReturn for netRRR and Rs. 25L / 5k liquidity floor', () => {
  const src = readRepo('src/components/ShortTermProfitPlan.jsx');
  assert.ok(
    src.includes("from '../constants/marketRules.js'") || src.includes("from '../constants/marketRules'"),
    'ShortTermProfitPlan.jsx must import calculateRoundTripNetReturn from marketRules'
  );
  assert.ok(
    src.includes('calculateRoundTripNetReturn('),
    'ShortTermProfitPlan.jsx must compute netRRR via calculateRoundTripNetReturn'
  );
  assert.ok(
    !src.includes('turnover >= 200000') && !src.includes('vol >= 800'),
    'ShortTermProfitPlan.jsx must drop weak Rs. 2L / 800-share liquidity floor'
  );
  assert.ok(
    src.includes('turnover >= 2500000') && src.includes('vol >= 5000'),
    'ShortTermProfitPlan.jsx must enforce >= Rs. 25L turnover or >= 5,000 share volume'
  );
});

test('4. SwingTradeSelectorView.tsx puts FlowchartV3Panel first and scopes NO EDGE banner to backtest-audit tab', () => {
  const src = readRepo('src/components/swing/SwingTradeSelectorView.tsx');
  const v3Idx = src.indexOf('<FlowchartV3Panel');
  const auditIdx = src.indexOf("activeTab === 'backtest-audit'");
  const noEdgeIdx = src.indexOf('NO EDGE: do not trade this system');

  assert.ok(v3Idx > 0, 'FlowchartV3Panel must be rendered in SwingTradeSelectorView');
  assert.ok(auditIdx > 0, 'backtest-audit tab must exist');
  assert.ok(noEdgeIdx > auditIdx, 'NO EDGE banner must be scoped inside backtest-audit tab, not above top tabs');
  assert.ok(src.includes('7–10D Sniper & Flowchart v3.0'), 'Top-picks tab must highlight 7-10D Sniper & Flowchart v3.0');
});

test('5. ServicesHub.tsx exposes 7-10D Sniper Kit filter tab while preserving clean-boot All Tools default', () => {
  const src = readRepo('src/components/ServicesHub.tsx');
  assert.ok(src.includes('SNIPER_KIT_SERVICE_IDS'), 'ServicesHub must import SNIPER_KIT_SERVICE_IDS');
  assert.ok(src.includes("id: 'sniper-kit'"), 'FILTER_TABS must include sniper-kit');
  assert.ok(src.includes('7–10D Sniper Kit (5)'), 'Sniper Kit tab label must be visible');
  assert.ok(
    src.includes("useState(() => (getSniperFocusMode() ? 'sniper-kit' : 'all'))") ||
      src.includes("useState('all')"),
    'Clean boot without sniper focus enabled must default activeFilter to all'
  );
  const quickIdx = src.indexOf('const QUICK_ACCESS_IDS = [');
  const quickSlice = src.slice(quickIdx, quickIdx + 260);
  assert.ok(
    quickSlice.indexOf("'swing-trade-selector'") < quickSlice.indexOf("'entry-exit-analyzer'"),
    'QUICK_ACCESS_IDS must lead with Sniper Kit tools'
  );
});

test('6. StockDetailModal.jsx adds 7-10D Sniper category, keeps all 13 tab IDs, and avoids false conflict on quiet retests', () => {
  const src = readRepo('src/components/StockDetailModal.jsx');
  assert.ok(src.includes('SNIPER_STOCK_TAB_IDS'), 'StockDetailModal must import SNIPER_STOCK_TAB_IDS');
  assert.ok(src.includes("id: 'sniper'"), 'tabCategories must include sniper category');
  assert.ok(src.includes('⚡ 7–10D Sniper'), 'tabCategories must label ⚡ 7–10D Sniper');

  const expected13Tabs = [
    'overview', 'broker_analysis', 'ai_calc', 'technicals', 'market_depth',
    'floorsheet', 'volume_profile', 'fundamentals', 'dividends', 'reports',
    'history', 'compare', 'seasonality',
  ];
  for (const tid of expected13Tabs) {
    assert.ok(src.includes(`id: '${tid}'`), `Original tab ID ${tid} must remain in allTabs`);
  }
  assert.ok(
    src.includes('QUIET RETEST / SNIPER WATCH'),
    'Overview consensus must recognize low-volume institutional retest without false conflict'
  );
});

test('7. Dashboard.jsx prioritizes DualTierSniperCard above alphaDeskSummary and DualTierSniperCard provides Focus Mode toggle', () => {
  const dash = readRepo('src/components/Dashboard.jsx');
  const dual = readRepo('src/components/swing/DualTierSniperCard.tsx');

  const dualIdx = dash.indexOf('<DualTierSniperCard');
  const alphaIdx = dash.indexOf('{alphaDeskSummary && (');
  assert.ok(dualIdx > 0 && alphaIdx > 0, 'Both DualTierSniperCard and alphaDeskSummary must exist in Dashboard.jsx');
  assert.ok(dualIdx < alphaIdx, 'DualTierSniperCard must render BEFORE alphaDeskSummary on Dashboard');
  assert.ok(dash.includes('getSniperFocusMode'), 'Dashboard.jsx must sync with sniperModePreference');

  assert.ok(dual.includes('setSniperFocusMode'), 'DualTierSniperCard must wire setSniperFocusMode toggle');
  assert.ok(dual.includes('7–10D Focus Mode'), 'DualTierSniperCard must display 7-10D Focus Mode button');
  assert.ok(dual.includes('EOD Dual-Tier Sniper Desk'), 'Preserve Playwright anchor EOD Dual-Tier Sniper Desk');
  assert.ok(dual.includes('Tier-1: 87.5% WR (n=8, 6.68x PF)'), 'Preserve Playwright anchor Tier-1: 87.5% WR (n=8, 6.68x PF)');
  assert.ok(dual.includes('4-Step Execution Rule:'), 'Preserve Playwright anchor 4-Step Execution Rule:');
});

test('8. trailing-ratchet.test.ts passes canonical statutory breakeven netProfitNpr >= 0 checks', () => {
  const res = spawnSync(process.execPath, ['--import', 'tsx', 'tests/unit/trailing-ratchet.test.ts'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `trailing-ratchet.test.ts failed:\n${res.stdout}\n${res.stderr}`);
});
