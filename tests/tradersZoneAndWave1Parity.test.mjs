import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

import { calculateTechnicalSpeedometer } from '../src/utils/candlestickPatterns.js';
import { evaluateNrbRegulatorySafety } from '../src/utils/quantEngine.js';
import { getScripPromoterLockin } from '../proxy/utils/promoterLockinEngine.mjs';
import { db } from '../proxy/db/ledgerStore.js';
import {
  adjustCandlesForBookClosures,
  computeCrossSectionalAnalytics,
  queryBulkTransactions,
  queryUnusualTrades,
  queryZeroSumAudit,
  queryBrokerFavourites,
  queryPlayersChoices,
  queryDividendKings,
  queryLockinCalendar,
  queryCircuitSetup,
} from '../proxy/utils/tradersZoneEngine.mjs';
import tradersZoneRouter from '../proxy/routes/tradersZoneRoutes.mjs';

const ROOT = process.cwd();

test('Wave 1: calculateTechnicalSpeedometer — flat series RSI=50, unclamped uptrend RSI>95, 52W Range Pos relabel', () => {
  // 1. Flat 30-day series -> RSI must be 50 (not 100)
  const flatHistory = Array.from({ length: 30 }, (_, i) => ({
    date: `2026-10-${String(i + 1).padStart(2, '0')}`,
    open: 500, high: 500, low: 500, close: 500, volume: 10000,
  }));
  const flatRes = calculateTechnicalSpeedometer({ symbol: 'FLAT', ltp: 500, pChange: 0 }, flatHistory);
  const flatRsi = flatRes.oscItems.find((o) => o.label === 'RSI (14)');
  assert.ok(flatRsi, 'RSI (14) oscillator row present');
  assert.equal(Number(flatRsi.value), 50, `Flat series RSI must be 50, got ${flatRsi.value}`);

  // 2. Pure monotonic rally -> RSI must exceed 95 (unclamped)
  const rallyHistory = Array.from({ length: 30 }, (_, i) => ({
    date: `2026-10-${String(i + 1).padStart(2, '0')}`,
    open: 100 + i * 10, high: 105 + i * 10, low: 99 + i * 10, close: 102 + i * 10, volume: 25000,
  }));
  const rallyRes = calculateTechnicalSpeedometer({ symbol: 'RALLY', ltp: 392, pChange: 2.6 }, rallyHistory);
  const rallyRsi = rallyRes.oscItems.find((o) => o.label === 'RSI (14)');
  assert.ok(Number(rallyRsi.value) > 95, `Monotonic rally RSI should be >95 (unclamped), got ${rallyRsi.value}`);

  // 3. Short history (<14 bars) must label '52W Range Pos', NOT 'Stochastic %K (14)'
  const shortRes = calculateTechnicalSpeedometer(
    { symbol: 'SHORT', ltp: 450, high52w: 500, low52w: 300, pChange: 1.0 },
    flatHistory.slice(0, 5),
  );
  assert.ok(
    shortRes.oscItems.some((o) => o.label === '52W Range Pos'),
    'Short history must relabel 52W proxy as "52W Range Pos"',
  );
  assert.ok(
    !shortRes.oscItems.some((o) => o.label === 'Stochastic %K (14)'),
    'Short history must NOT mislabel 52W proxy as "Stochastic %K (14)"',
  );

  // 4. Strong downtrend (-DI > +DI) with a +1% bounce day: ADX must NOT flip to Buy from 1D pChange
  const downHistory = Array.from({ length: 40 }, (_, i) => {
    const base = 1000 - i * 15;
    const close = i === 39 ? base + 5 : base; // minor +1% dead-cat bounce on last bar
    return { date: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`, open: base + 4, high: base + 8, low: base - 8, close, volume: 15000 };
  });
  const downRes = calculateTechnicalSpeedometer({ symbol: 'DOWN', ltp: 420, pChange: 1.2 }, downHistory);
  const adxRow = downRes.oscItems.find((o) => o.label === 'ADX (14)');
  assert.ok(adxRow, 'ADX (14) row present');
  assert.notEqual(adxRow.action, 'Buy', `Strong downtrend ADX must not report Buy on a dead-cat bounce (got ${adxRow.action})`);

  // 5. CCI (20) uses Lambert +-100 threshold (value 45 must be Neutral, not Buy)
  const cciRes = calculateTechnicalSpeedometer({ symbol: 'CCITEST', ltp: 500, pChange: 0.5, cci: 45 }, flatHistory.slice(0, 5));
  const cciRow = cciRes.oscItems.find((o) => o.label === 'CCI (20)');
  assert.equal(cciRow.action, 'Neutral', `CCI 45 must be Neutral under Lambert +-100 (got ${cciRow.action})`);
});

test('Wave 1: NRB sector-specific CAR minimums (Commercial 11%, DevBank/Finance 10%, Microfinance 8%)', () => {
  const commLow = evaluateNrbRegulatorySafety({ symbol: 'NABIL', sector: 'Commercial Banks', car: 10.5, npl: 2.0, cdRatio: 82, roe: 15 });
  const devPass = evaluateNrbRegulatorySafety({ symbol: 'GBBL', sector: 'Development Banks', car: 10.5, npl: 2.0, cdRatio: 82, roe: 15 });
  const finPass = evaluateNrbRegulatorySafety({ symbol: 'MFIL', sector: 'Finance', car: 10.5, npl: 2.0, cdRatio: 82, roe: 15 });
  const mfPass = evaluateNrbRegulatorySafety({ symbol: 'CBBL', sector: 'Microfinance', car: 8.5, npl: 2.0, cdRatio: 82, roe: 15 });
  const mfFail = evaluateNrbRegulatorySafety({ symbol: 'WEAKMF', sector: 'Microfinance', car: 7.5, npl: 2.0, cdRatio: 82, roe: 15 });

  assert.equal(commLow.passSafetyGate, false, 'Commercial bank CAR 10.5% must breach 11% minimum');
  assert.ok(commLow.issues.some((f) => /11\.0%/.test(f)), 'Commercial bank issue cites 11.0% minimum');
  assert.equal(devPass.passSafetyGate, true, `Dev bank CAR 10.5% must pass 10% floor (issues: ${devPass.issues.join('; ')})`);
  assert.equal(finPass.passSafetyGate, true, `Finance CAR 10.5% must pass 10% floor (issues: ${finPass.issues.join('; ')})`);
  assert.equal(mfPass.passSafetyGate, true, `Microfinance CAR 8.5% must pass 8% floor (issues: ${mfPass.issues.join('; ')})`);
  assert.equal(mfFail.passSafetyGate, false, 'Microfinance CAR 7.5% must breach 8% minimum');
  assert.ok(mfFail.issues.some((f) => /8\.0%/.test(f)), 'Microfinance issue cites 8.0% minimum');
});

test('Wave 1: promoterLockinEngine returns null (no fabricated 51/49) for unlisted symbols', () => {
  const res = getScripPromoterLockin('UNLISTED_XYZ_TEST');
  assert.equal(res.isVerifiedRegistry, false);
  assert.equal(res.promoterRatio, null);
  assert.equal(res.publicRatio, null);
  assert.equal(res.unlockSupplyRatio, null);
});

test('Wave 1 & 3: Architecture guard + floorsheet whale parity + unified PRO wiring', () => {
  const hubEngineSrc = fs.readFileSync(path.join(ROOT, 'src/services/floorsheet/floorsheetHubEngine.ts'), 'utf8');
  assert.match(hubEngineSrc, /kitta >= 500 \|\| amount >= 500_000/, 'isWhalePrint aligned to 500 kitta / Rs. 5L');
  assert.match(hubEngineSrc, /kitta >= 1000 \|\| amount >= 2_500_000/, 'isMegaBlock aligned to 1000 kitta / Rs. 25L');

  const servicesHubSrc = fs.readFileSync(path.join(ROOT, 'src/components/ServicesHub.tsx'), 'utf8');
  for (const id of ['bulk-transactions', 'unusual-trades', 'rs-rating', 'divergence-signals', 'fresh-indicators', 'players-choices', 'custom-screener', 'dividend-kings', 'mutual-funds-unlock']) {
    assert.ok(servicesHubSrc.includes(`'${id}'`), `ServicesHub includes ${id}`);
  }
  // Architecture guard: UI components must never import better-sqlite3 or proxy/db
  const newComponents = [
    'BulkTransactionsService.tsx',
    'RsRatingService.tsx',
    'DivergenceAndFreshSignalsService.tsx',
    'SmartMoneyPlayersService.tsx',
    'DividendAndLockinService.tsx',
    'CustomTechnicalScreener.tsx',
    'StockTradersZoneStrip.tsx',
  ];
  for (const file of newComponents) {
    const src = fs.readFileSync(path.join(ROOT, 'src/components', file), 'utf8');
    assert.ok(!/better-sqlite3|ledgerStore/.test(src), `${file} respects UI layer isolation`);
  }
  const screenerSrc = fs.readFileSync(path.join(ROOT, 'src/components/CustomTechnicalScreener.tsx'), 'utf8');
  assert.ok(!/window\.prompt\s*\(/.test(screenerSrc), 'CustomTechnicalScreener must not use window.prompt (Capacitor WebView safe)');
  const modalSrc = fs.readFileSync(path.join(ROOT, 'src/components/StockDetailModal.jsx'), 'utf8');
  assert.ok(!/\bonNavigateTab\b/.test(modalSrc), 'StockDetailModal must use setGlobalActiveTab, never undefined onNavigateTab');
});

test('Wave 2: adjustCandlesForBookClosures normalizes bonus-share ex-date cliff', () => {
  const raw = [
    { date: '2026-01-10', open: 1000, high: 1010, low: 990, close: 1000, volume: 10000 },
    { date: '2026-01-11', open: 1000, high: 1020, low: 995, close: 1005, volume: 11000 },
    // 50% bonus share book closure on 2026-01-12 -> price drops by 1/1.5 = 0.6667
    { date: '2026-01-12', open: 670, high: 675, low: 665, close: 670, volume: 12000 },
  ];
  const adj = adjustCandlesForBookClosures(raw, [{ bookClosure: '2026-01-12', bonusShare: 50, rightShare: 0 }]);
  assert.ok(Math.abs(adj[1].close - 670) < 1.0, `Pre-closure close adjusted from 1005 -> ~670 (got ${adj[1].close})`);
  assert.equal(adj[2].close, 670, 'Post-closure close remains unadjusted');
});

test('Wave 2: tradersZoneEngine live SQLite queries & invariants', () => {
  const cs = computeCrossSectionalAnalytics(db, { forceRefresh: true });
  assert.ok(cs.asOfDate, 'asOfDate present');
  assert.ok(cs.computedMs < 3000, `Cross-sectional precompute fast (<3s, got ${cs.computedMs}ms)`);
  assert.ok(cs.rsRatings.length >= 200, `At least 200 RS-ranked equities (got ${cs.rsRatings.length})`);
  for (const r of cs.rsRatings) {
    assert.ok(r.rsRating >= 1 && r.rsRating <= 99, `RS Rating in 1..99 for ${r.symbol}`);
    assert.ok(Number.isFinite(r.ltp) && r.ltp > 0, `Valid LTP for ${r.symbol}`);
  }
  // RSML IPO debut circuit distortion fix: RSML (negative 3M Mansfield RS) must not stay at RS 99
  const rsmlRow = cs.rsRatings.find((r) => r.symbol === 'RSML');
  if (rsmlRow && rsmlRow.mansfieldRsNepse != null && rsmlRow.mansfieldRsNepse < 0) {
    assert.ok(rsmlRow.rsRating < 90, `RSML with negative Mansfield RS (${rsmlRow.mansfieldRsNepse}%) must not be RS 99 (got ${rsmlRow.rsRating})`);
  }
  // 5D broker concentration hydrated on cross-sectional universe
  const withBcr3 = Object.values(cs.bySymbol).filter((s) => s.bcr3BuyPct != null && s.nbar5d != null);
  assert.ok(withBcr3.length >= 100, `5D BCR3 & NBAR hydrated on >=100 symbols (got ${withBcr3.length})`);

  // Zero-sum conservation exact invariant
  const zs = queryZeroSumAudit(db);
  assert.equal(zs.verified, true, 'Exchange zero-sum verified');
  assert.equal(zs.kittaDelta, 0, 'Zero kitta conservation delta');
  assert.equal(zs.amtDelta, 0, 'Zero rupee conservation delta');
  assert.ok(Number.isFinite(zs.selfCrossPct) && zs.selfCrossPct >= 0 && zs.selfCrossPct <= 100);

  // Bulk transactions self-cross filter & clean HH:MM:SS tradeTime
  const bulk = queryBulkTransactions(db, { minAmt: 2_500_000, excludeCross: true });
  assert.ok(Array.isArray(bulk.rows));
  for (const row of bulk.rows) {
    assert.notEqual(row.buyerBroker, row.sellerBroker, 'Self-cross stripped when excludeCross=true');
    assert.ok(row.amount >= 2_500_000, 'Honors minAmt filter');
    if (row.tradeTime) {
      assert.ok(!/^\d{4}-\d{2}-\d{2}T/.test(row.tradeTime), `tradeTime formatted cleanly as HH:MM:SS (got ${row.tradeTime})`);
    }
  }

  // Unusual trades (ISO closing-15m surge bug fix)
  const unusual = queryUnusualTrades(db, { excludeCross: true });
  assert.ok(Array.isArray(unusual.anomalies) && unusual.anomalies.length > 0, 'Unusual trades detected');
  let sawClosing = false;
  for (const u of unusual.anomalies) {
    assert.ok(Number.isFinite(u.ticketZScore), `Finite ticket Z-score for ${u.symbol}`);
    if (u.closingSharePct > 0) sawClosing = true;
    if (u.tradeTime) {
      assert.ok(!/^\d{4}-\d{2}-\d{2}T/.test(u.tradeTime), `Unusual tradeTime formatted cleanly (got ${u.tradeTime})`);
    }
  }
  assert.ok(sawClosing, 'Closing 15m share must be >0 on real ISO timestamped floorsheet trades');

  // Broker favourites (Broker #58, 5 sessions)
  const bf = queryBrokerFavourites(db, 58, { sessions: 5 });
  assert.equal(bf.brokerId, 58);
  assert.equal(bf.sessionsLoaded, 5);
  assert.ok(Array.isArray(bf.favourites) && bf.favourites.length > 0);

  // Players choices (5 sessions)
  const pc = queryPlayersChoices(db, { sessions: 5 });
  assert.equal(pc.sessionsLoaded, 5);
  assert.ok(Array.isArray(pc.choices) && pc.choices.length > 0);
  for (const st of pc.choices) {
    assert.ok(st.playerScore >= 0 && st.playerScore <= 100, `Valid Players Choice score for ${st.symbol}`);
  }

  // Dividend Kings
  const dk = queryDividendKings(db);
  assert.ok(dk.kings.length >= 150, `Dividend Kings hydrated (${dk.kings.length} scrips)`);

  // Lock-in calendar (both Promoter 3Y and MF 6M)
  const lock = queryLockinCalendar(db, { type: 'ALL' });
  assert.ok(lock.promoterCount >= 1, 'Promoter 3Y lock-ins present');
  assert.ok(lock.mfCount >= 1, 'Mutual Fund 6M lock-ins present');

  // Circuit setup (15% post-April-2026 regime + Ex-CA cliff exclusion)
  const csCircuit = queryCircuitSetup(db);
  assert.equal(csCircuit.circuitLimitPct, 15, 'Post-April-2026 NEPSE circuit limit is 15%');
  assert.ok(Array.isArray(csCircuit.exCaExcluded), 'exCaExcluded list present');
  for (const item of csCircuit.items) {
    assert.ok(
      Math.abs(item.pChange) <= csCircuit.circuitLimitPct + 0.75,
      `Circuit item ${item.symbol} (${item.pChange}%) must be within statutory ±${csCircuit.circuitLimitPct}% band`,
    );
  }
});

test('Wave 2: Express tradersZoneRoutes enforces unified PRO gating & Admin protection', async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', tradersZoneRouter);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // Free tier must be rejected with 403 on PRO routes
    const freeRs = await fetch(`${base}/api/market/rs-ratings`, { headers: { 'x-simulate-tier': 'free' } });
    assert.equal(freeRs.status, 403);
    const freeRsJson = await freeRs.json();
    assert.equal(freeRsJson.proRequired, true);

    const freeZs = await fetch(`${base}/api/floorsheet/zero-sum-audit`, { headers: { 'x-simulate-tier': 'free' } });
    assert.equal(freeZs.status, 403);

    // Admin route must reject unauthenticated POST with 401
    const unauthAdmin = await fetch(`${base}/api/admin/metadata-enrichment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(unauthAdmin.status, 401);

    // Pro tier receives 200 + private, no-store on all endpoints
    const proEndpoints = [
      '/api/floorsheet/bulk-transactions?minAmt=2500000&excludeCross=true',
      '/api/floorsheet/unusual-trades?excludeCross=true',
      '/api/floorsheet/zero-sum-audit',
      '/api/broker/favourites/58?sessions=5',
      '/api/market/players-choices?sessions=5',
      '/api/market/rs-ratings',
      '/api/market/divergences',
      '/api/market/fresh-signals',
      '/api/market/dividend-kings',
      '/api/market/lockin-calendar?type=ALL',
      '/api/market/circuit-setup',
      '/api/market/traders-zone-metrics',
    ];
    for (const ep of proEndpoints) {
      const res = await fetch(`${base}${ep}`, { headers: { 'x-simulate-tier': 'pro' } });
      assert.equal(res.status, 200, `${ep} must return 200 for PRO`);
      const cc = res.headers.get('cache-control') || '';
      assert.match(cc, /no-store/i, `${ep} sets Cache-Control: no-store`);
      const body = await res.json();
      assert.equal(body.success, true, `${ep} returns success:true`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
