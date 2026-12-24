import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildUnifiedEodSelection,
  formatUnifiedEodTelegramHtml,
  formatLowCapUnder2000TelegramHtml,
} from '../proxy/utils/unifiedEodStrategy.mjs';
import {
  buildStockDeepAnalysis,
  formatStockDeepAnalysisTelegramHtml,
} from '../proxy/utils/stockAnalyzeEngine.mjs';
import {
  splitMessageIntoTelegramChunks,
  formatMorningDigestHtml,
} from '../proxy/telegramNotifier.mjs';

const ROOT = process.cwd();
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('BUG-TG1: /unified excludes FUNDAMENTAL VETO (FAIL) stocks from active Top-3 picks and lists them in veto footnote', () => {
  const selection = buildUnifiedEodSelection({
    dotSnapshot: {
      asOfDate: '2026-12-23',
      marketRegime: 'BULL',
      fastGate: { exposure: 1, exposurePct: 100, label: 'RISK_ON_100', breadthMa20Pct: 60, turnoverRatio10v60: 1.3 },
      topSignals: [
        {
          symbol: 'BADF',
          convictionTier: 'A+',
          historicalWinRatePct: 90.9,
          dotScore: 99,
          sector: 'Finance',
          ltp: 350,
          ssd: { ssdPct: 85 },
          fundamentalHealth: { status: 'FAIL', vetoes: ['Negative EPS (-8.5)', 'High NPL (12.4%)'] },
          tradePlan: { stopLossPrice: 318.5, targetPrice: 402.5, chaseCapPrice: 364 },
        },
        {
          symbol: 'GOOD',
          convictionTier: 'A',
          historicalWinRatePct: 79.3,
          dotScore: 90,
          sector: 'Development Banks',
          ltp: 410,
          ssd: { ssdPct: 88 },
          fundamentalHealth: { status: 'PASS', vetoes: [], warnings: [] },
          tradePlan: { stopLossPrice: 373.1, targetPrice: 471.5, chaseCapPrice: 426.4 },
        },
      ],
    },
  });

  assert.equal(selection.picks.some((p) => p.symbol === 'BADF'), false, 'FUNDAMENTAL VETO (FAIL) stock must NOT be ranked in active picks');
  assert.equal(selection.picks[0]?.symbol, 'GOOD', 'Healthy stock must take #1 slot');
  assert.ok(Array.isArray(selection.fundamentalVetoes) && selection.fundamentalVetoes.some((v) => v.symbol === 'BADF'), 'Vetoed stock must be tracked in fundamentalVetoes');

  const html = formatUnifiedEodTelegramHtml(selection);
  assert.match(html, /Fundamental Veto|Vetoed \(Fundamental/i, 'Formatted HTML must disclose vetoed stocks in a footnote');
});

test('BUG-TG2 & BUG-TG15: Stale-session banner appears in /unified & /lowcap when sessionDate lags, and dispatchUnifiedEod guards stale SQLite', () => {
  const staleSelection = buildUnifiedEodSelection({
    dotSnapshot: { asOfDate: '2026-12-10', marketRegime: 'NEUTRAL', topSignals: [] },
  });
  staleSelection.expectedSessionDate = '2026-12-23';
  const html = formatUnifiedEodTelegramHtml(staleSelection);
  assert.match(html, /STALE SESSION/i, '/unified must show explicit STALE SESSION warning when sessionDate lags latest trading session');

  const lcHtml = formatLowCapUnder2000TelegramHtml({
    sessionDate: '2026-12-10',
    expectedSessionDate: '2026-12-23',
    breadthPct: 45,
    breadthGatePassed: true,
    candidates: [],
  });
  assert.match(lcHtml, /STALE SESSION/i, '/lowcap must show explicit STALE SESSION warning when sessionDate lags');

  const cliSrc = readSrc('scripts/dispatchUnifiedEod.mjs');
  assert.ok(/stale_sqlite_session/.test(cliSrc), 'dispatchUnifiedEod.mjs must refuse to dispatch stale SQLite session when targetDate is newer');
});

test('BUG-TG3 & BUG-TG13: Canonical session breadth helper exported, /sniper stops using close>open, and /unified marks #8 Tier-B STANDBY at 0% Cash Gate', async () => {
  const mod = await import('../proxy/utils/unifiedEodStrategy.mjs');
  assert.equal(typeof mod.computeCanonicalSessionBreadth, 'function', 'unifiedEodStrategy must export computeCanonicalSessionBreadth');

  const notifierSrc = readSrc('proxy/telegramNotifier.mjs');
  assert.equal(/SUM\(CASE WHEN close_price > open_price THEN 1 ELSE 0 END\) as adv/.test(notifierSrc.slice(notifierSrc.indexOf("lower === '/sniper'"), notifierSrc.indexOf("lower === '/sniper'") + 1800)), false, '/sniper must not compute breadth using intraday close_price > open_price');

  const selection = buildUnifiedEodSelection({
    dotSnapshot: {
      asOfDate: '2026-12-23',
      marketRegime: 'BEAR',
      fastGate: { exposure: 0, exposurePct: 0, label: 'DEFENSIVE_CASH_0', breadthMa20Pct: 21.8, turnoverRatio10v60: 0.72 },
      topSignals: [],
      tierBSsd85: [{ symbol: 'NMB', ssd: { ssdPct: 95.7 } }],
    },
  });
  const html = formatUnifiedEodTelegramHtml(selection);
  assert.match(html, /#8 Tier-B[\s\S]{0,60}STANDBY/i, '#8 Tier-B must display STANDBY warning when FastGate exposure === 0');
});

test('BUG-TG4: /unified never contradicts Chase <= +4% with (Pullback Needed) on standard 1.4:1 Dots picks and contextualizes >=85% pattern WR', () => {
  const selection = buildUnifiedEodSelection({
    dotSnapshot: {
      asOfDate: '2026-12-23',
      marketRegime: 'BULL',
      fastGate: { exposure: 1, exposurePct: 100, label: 'RISK_ON_100', breadthMa20Pct: 55, turnoverRatio10v60: 1.2 },
      topSignals: [
        {
          symbol: 'KSBBL',
          convictionTier: 'A+',
          historicalWinRatePct: 90.9,
          dotScore: 95,
          sector: 'Development Banks',
          ltp: 470,
          ssd: { ssdPct: 80.5 },
          tradePlan: { stopLossPrice: 427.7, targetPrice: 540.5, chaseCapPrice: 488.8, trailArmPrice: 510 },
        },
      ],
    },
  });
  const html = formatUnifiedEodTelegramHtml(selection);
  assert.doesNotMatch(html, /Chase ≤ Rs\. 488\.8[\s\S]{0,120}Pullback Needed/, 'Must NOT tell investor to Chase +4% AND simultaneously say Pullback Needed');
  assert.match(html, /64\.2% OOS|OOS/, 'High pattern WR (>=85%) must include OOS baseline context');
});

test('BUG-TG5, BUG-TG10, BUG-TG11, BUG-TG12, BUG-TG14: /analyze fits single message (<4096 chars), fixes #9 gate copy, SCR3, broker name, RVOL, structure consistency, and fail-safe macro gate', () => {
  const hist = Array.from({ length: 60 }, (_, i) => {
    const dt = new Date(Date.parse('2026-12-23T00:00:00Z') - i * 86400000).toISOString().slice(0, 10);
    const c = i === 0 ? 409.9 : (409 - Math.sin(i * 0.5) * 3);
    const vol = i === 0 ? 10000 : 20000; // Prior 20D avg = 20000 -> true RVOL = 0.50x (self-diluted would be 0.51x+)
    return {
      date: dt,
      openPrice: c - 0.5,
      highPrice: c + 2,
      lowPrice: c - 2,
      closePrice: c,
      totalVolume: vol,
      totalTurnover: vol * c,
    };
  });
  const flow5 = [
    { brokerId: '14', buyVolume: 35025, sellVolume: 800, buyAmount: 35025 * 408.6, sellAmount: 800 * 408 },
    { brokerId: '20', buyVolume: 0, sellVolume: 26327, buyAmount: 0, sellAmount: 26327 * 406.7 },
    { brokerId: '58', buyVolume: 19050, sellVolume: 6065, buyAmount: 19050 * 405.3, sellAmount: 6065 * 406 },
  ];

  // 1. #9-only standby in 0% Cash Gate must say RISK-ON (100%), NOT "50% or 100%"
  const a9 = buildStockDeepAnalysis({
    sym: 'SHINE',
    compName: 'Shine Resunga Development Bank Ltd.',
    sector: 'Development Banks',
    hist,
    flow5,
    flow20: flow5,
    flow5Metrics: { leadRetentionPct: 97.7, leadChurnPct: 2.3 },
    flow20Metrics: { leadRetentionPct: 88, leadChurnPct: 12 },
    vwapData: { vwap5D: 407, vwap15D: 407.3, vwap1M: 409.8 },
    fundamentals: { eps: 16.06, bookValue: 151.16, roe: 10.62, fiscalQuarter: 'Q1 2083/84' },
    dotAudit: { stance: 'WATCH', convictionTier: 'WATCH', dotScore: 92, ssd: { ssdPct: 98.7 } },
    ssdEntry: { rank: 4, symbol: 'SHINE', ssdPct: 98.7 },
    fastGate: { exposure: 0, exposurePct: 0, label: 'DEFENSIVE_CASH_0', breadthMa20Pct: 21.8, turnoverRatio10v60: 0.72, isSufficientUniverse: true },
    brokerNames: { '14': 'Nepal Stock House Pvt. Ltd.', '20': 'Sipla Securities', '58': 'Naasa Securities' },
  });

  // BUG-TG10: Prior-20D RVOL excludes today's bar (10000 / 20000 === 0.50)
  assert.equal(a9.price.rvol, 0.5, `RVOL must exclude today from 20D avg denominator (expected 0.50, got ${a9.price.rvol})`);

  const html = formatStockDeepAnalysisTelegramHtml(a9);
  assert.ok(html.length <= 4000, `/analyze must fit cleanly in 1 Telegram message (<= 4000 chars, got ${html.length})`);
  assert.doesNotMatch(html, /flips to SELECTIVE \(50%\) or RISK-ON \(100%\)/, '#9-only stock must NOT tell user to wait for SELECTIVE (50%)');
  assert.match(html, /SCR3 Sell|SCR3/, 'Must label seller concentration as SCR3, never BCR3 Sell');
  assert.doesNotMatch(html, /BCR3 Sell/i, 'Must never print BCR3 Sell typo');
  assert.match(html, /#14 Nepal Stock House/, 'Must NOT mangle #14 Nepal Stock House into "#14 Nepal"');

  // BUG-TG14: Missing fastGate must fail-safe to STANDBY (exposure 0), not active 50% buy
  const aNoFg = buildStockDeepAnalysis({
    sym: 'GBBL',
    hist,
    flow5,
    dotAudit: { stance: 'STRONG_BUY', convictionTier: 'A+', dotScore: 95, ssd: { ssdPct: 90 } },
    fastGate: null,
  });
  assert.equal(aNoFg.fastGate.exposure, 0, 'Missing fastGate must fail-safe to exposure 0 (UNVERIFIED_STANDBY), not 0.5');

  // BUG-TG5: splitMessageIntoTelegramChunks must balance HTML tags across splits
  const longHtml = `<b>Header Block</b>\n<i>${'A'.repeat(2500)}\n\n${'B'.repeat(2500)}</i>`;
  const chunks = splitMessageIntoTelegramChunks(longHtml, 3000);
  assert.ok(chunks.length >= 2, 'Long HTML must split into multiple chunks');
  assert.ok(chunks[0].includes('</i>'), 'First chunk must auto-close open <i> tag before split');
  assert.ok(chunks[1].startsWith('<i>'), 'Second chunk must reopen <i> tag after split');
});

test('BUG-TG6 & BUG-TG7: Morning Digest respects FastGate 0% Cash Gate and /lowcap displays FastGate_MA20 status', () => {
  const htmlMorning = formatMorningDigestHtml(
    [{ symbol: 'MBL', sector: 'Commercial Banks', compositeScore: 78, executionPlan: { entryLtp: 248, entryZone: [244, 250], stopLoss: 235 } }],
    [],
    '2026-12-23',
    { fastGate: { exposure: 0, exposurePct: 0, label: 'DEFENSIVE_CASH_0', breadthMa20Pct: 21.8, turnoverRatio10v60: 0.72 } }
  );
  assert.match(htmlMorning, /DEFENSIVE CASH \(0%\)|STANDBY ONLY/i, 'Morning Digest must enforce FastGate 0% Cash Gate banner instead of pushing active buys');

  const lcHtml = formatLowCapUnder2000TelegramHtml({
    sessionDate: '2026-12-23',
    breadthPct: 45,
    breadthGatePassed: true,
    fastGate: { exposure: 0, exposurePct: 0, label: 'DEFENSIVE_CASH_0', breadthMa20Pct: 21.8, turnoverRatio10v60: 0.72 },
    candidates: [{ symbol: 'SHEL', sector: 'Hydro Power', ltp: 310, turnoverCr: 2.1, eps: 10, imb15Pct: 25, leadRet15Pct: 90, sbRatio: 1.5, repeatWhale5d: 1, range10Pct: 6, vdu3d: 0.7, rs5dPct: 1.2, ticket: { slPrice: 288.3, tp1Price: 347.2 } }],
  });
  assert.match(lcHtml, /FastGate_MA20.*DEFENSIVE CASH \(0%\)/i, '/lowcap must display FastGate_MA20 status');
  assert.match(lcHtml, /STANDBY ONLY/i, '/lowcap must put picks into STANDBY ONLY when FastGate exposure === 0');
});

test('BUG-TG8 & BUG-TG9: T+2 uses NEPSE trading days (not calendar days), LT-CGT auto-switches at >=365d, and /track rejects SL >= buyPrice', () => {
  const notifierSrc = readSrc('proxy/telegramNotifier.mjs');
  assert.ok(/countNepseTradingSessionsBetween/.test(notifierSrc), 'telegramNotifier must use countNepseTradingSessionsBetween for T+2 settlement');
  assert.ok(/0\.0375/.test(notifierSrc), 'computeHoldingT2AndNetPnl must support 3.75% LT-CGT for holdings >= 365 days');
  assert.ok(/inputStopLoss >= inputBuyPrice/.test(notifierSrc), '/track must reject invalid Stop-Loss >= Buy Price');
});
