import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function createTempDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-eod-test-'));
}

test('render.yaml and proxy/render.yaml set NEPSE_SKIP_STATIC_EXPORTS=1', () => {
  for (const yamlPath of ['render.yaml', 'proxy/render.yaml']) {
    const content = fs.readFileSync(yamlPath, 'utf8');
    assert.match(content, /key:\s*NEPSE_SKIP_STATIC_EXPORTS[\s\S]*value:\s*"?1"?/, `${yamlPath} must set NEPSE_SKIP_STATIC_EXPORTS=1`);
  }
});

test('syncBrokerAllTimeAndVaultFiles and exportCumulativeBrokerLedger skip static exports on RENDER', async () => {
  const prevRender = process.env.RENDER;
  const prevSkip = process.env.NEPSE_SKIP_STATIC_EXPORTS;
  process.env.RENDER = '1';
  delete process.env.NEPSE_SKIP_STATIC_EXPORTS;

  try {
    const mod = await import(`../proxy/utils/dailyFloorsheetCollector.mjs?t=${Date.now()}`);
    assert.equal(typeof mod.shouldSkipStaticExports, 'function', 'shouldSkipStaticExports must be exported');
    assert.equal(mod.shouldSkipStaticExports(), true);

    const syncRes = mod.syncBrokerAllTimeAndVaultFiles();
    assert.deepEqual(syncRes, { updatedAlltime: 0, updatedVault: 0, skipped: true, reason: 'RENDER_MEMORY_GUARD' });

    const expRes = mod.exportCumulativeBrokerLedger();
    assert.equal(expRes, null);
  } finally {
    if (prevRender === undefined) delete process.env.RENDER; else process.env.RENDER = prevRender;
    if (prevSkip === undefined) delete process.env.NEPSE_SKIP_STATIC_EXPORTS; else process.env.NEPSE_SKIP_STATIC_EXPORTS = prevSkip;
  }
});

test('ingestDailyFloorsheetAsync yields event loop across chunks and preserves cross-chunk tick aggressor parity + hasSessionLedgerParity ignores non-equity rows', async () => {
  const tmpDir = createTempDataDir();
  const prevDataDir = process.env.NEPSE_DATA_DIR;
  const prevSkipR2 = process.env.SKIP_R2_LEDGER_BOOTSTRAP;
  const prevSkipStatic = process.env.NEPSE_SKIP_STATIC_EXPORTS;
  process.env.NEPSE_DATA_DIR = tmpDir;
  process.env.SKIP_R2_LEDGER_BOOTSTRAP = '1';
  process.env.NEPSE_SKIP_STATIC_EXPORTS = '1';

  try {
    const ledgerStore = await import(`../proxy/db/ledgerStore.js?isolated=${Date.now()}`);
    const collector = await import(`../proxy/utils/dailyFloorsheetCollector.mjs?isolated=${Date.now()}`);

    assert.equal(typeof ledgerStore.ingestDailyFloorsheetAsync, 'function', 'ingestDailyFloorsheetAsync must be exported');
    assert.equal(typeof collector.hasSessionLedgerParity, 'function', 'hasSessionLedgerParity must be exported');

    const tradeDate = '2099-12-03';
    // Build 260 pure-equity trades for NABIL (with ascending/descending ticks crossing chunk boundary 100 & 200)
    // plus 5 non-equity mutual fund trades (NIBLPF)
    const trades = [];
    for (let i = 0; i < 260; i++) {
      const rate = 550 + (i < 105 ? (i % 3) : (i === 105 ? 5 : 2)); // chunk boundary 100 falls inside sequence
      const sec = String(10 + (i % 50)).padStart(2, '0');
      const min = String(Math.floor(i / 50) + 10).padStart(2, '0');
      trades.push({
        contractId: `20991203010${String(i).padStart(5, '0')}`,
        stockSymbol: 'NABIL',
        businessDate: tradeDate,
        tradeTime: `11:${min}:${sec}`,
        buyerMemberId: String((i % 5) + 1),
        sellerMemberId: String(((i + 2) % 5) + 1),
        contractQuantity: 100,
        contractRate: rate,
        contractAmount: 100 * rate
      });
    }
    for (let j = 0; j < 5; j++) {
      trades.push({
        contractId: `20991203999${j}`,
        stockSymbol: 'NIBLPF',
        businessDate: tradeDate,
        tradeTime: `12:00:1${j}`,
        buyerMemberId: '1',
        sellerMemberId: '2',
        contractQuantity: 500,
        contractRate: 10,
        contractAmount: 5000
      });
    }

    let timerTicksDuringIngest = 0;
    let running = true;
    const pulse = () => {
      if (!running) return;
      timerTicksDuringIngest++;
      setTimeout(pulse, 2);
    };
    setTimeout(pulse, 1);

    const ingested = await ledgerStore.ingestDailyFloorsheetAsync(tradeDate, trades, { chunkSize: 100, yieldMs: 8 });
    running = false;

    assert.equal(ingested, 1, '1 equity symbol (NABIL) ingested');
    assert.ok(timerTicksDuringIngest >= 2, `Expected event-loop yields during chunked ingest, observed ${timerTicksDuringIngest}`);

    const fcCount = ledgerStore.db.prepare('SELECT COUNT(*) as c FROM floorsheet_contracts WHERE trade_date = ?').get(tradeDate).c;
    assert.equal(fcCount, 260, 'All 260 pure-equity contracts must be inserted (excluding 5 NIBLPF mutual fund rows)');

    // Parity check must pass even though raw trades length is 265 (260 equity + 5 non-equity)
    assert.equal(collector.hasSessionLedgerParity(ledgerStore.db, tradeDate, trades), true);

    // Contract #105 has rate 555 > prevRate (550 + 104%3 = 552) across chunk boundary 100 -> must be BUY
    const row105 = ledgerStore.db.prepare('SELECT aggressor_side FROM floorsheet_contracts WHERE contract_no = ?').get('2099120301000105');
    assert.equal(row105.aggressor_side, 'BUY');
  } finally {
    if (prevDataDir === undefined) delete process.env.NEPSE_DATA_DIR; else process.env.NEPSE_DATA_DIR = prevDataDir;
    if (prevSkipR2 === undefined) delete process.env.SKIP_R2_LEDGER_BOOTSTRAP; else process.env.SKIP_R2_LEDGER_BOOTSTRAP = prevSkipR2;
    if (prevSkipStatic === undefined) delete process.env.NEPSE_SKIP_STATIC_EXPORTS; else process.env.NEPSE_SKIP_STATIC_EXPORTS = prevSkipStatic;
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
});

test('aggregateMarketFloorsheet executes sub-second and avoids full-table ledger scan under RENDER', async () => {
  const prevRender = process.env.RENDER;
  process.env.RENDER = '1';
  try {
    const bv = await import(`../proxy/brokerVault.mjs?renderAgg=${Date.now()}`);
    const trades = [
      {
        stockSymbol: 'NABIL',
        businessDate: '2026-12-03',
        buyerMemberId: '58',
        sellerMemberId: '44',
        contractQuantity: 1000,
        contractRate: 556,
        contractAmount: 556000
      }
    ];
    const t0 = Date.now();
    const res = bv.aggregateMarketFloorsheet(trades, '2026-12-03');
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 500, `Expected < 500ms on RENDER, got ${elapsed}ms`);
    assert.equal(res.topBrokers.includes('58'), true);
    assert.equal(res.topNetBoughtScripsWholeDay[0].symbol, 'NABIL');
  } finally {
    if (prevRender === undefined) delete process.env.RENDER; else process.env.RENDER = prevRender;
  }
});

test('brokerCacheGuard rejects stale prior-day cached payloads once SQLite advances and caps pending EOD cache TTL', async () => {
  const mod = await import(`../proxy/utils/brokerCacheGuard.mjs?t=${Date.now()}`);
  assert.equal(typeof mod.isStaleBrokerSessionPayload, 'function');
  assert.equal(typeof mod.getBrokerCacheTtlMs, 'function');
  assert.equal(typeof mod.shouldCompileStaticSubfiles, 'function');

  // Unpinned request cached at 2026-12-02 must be evicted once SQLite has 2026-12-03
  assert.equal(
    mod.isStaleBrokerSessionPayload({
      payloadDate: '2026-12-02',
      latestStoredDate: '2026-12-03',
      explicitDate: ''
    }),
    true
  );

  // Explicit historical date lookup must NOT be evicted even if SQLite has newer dates
  assert.equal(
    mod.isStaleBrokerSessionPayload({
      payloadDate: '2026-12-02',
      latestStoredDate: '2026-12-03',
      explicitDate: '2026-12-02'
    }),
    false
  );

  // Matching latest stored date is fresh
  assert.equal(
    mod.isStaleBrokerSessionPayload({
      payloadDate: '2026-12-03',
      latestStoredDate: '2026-12-03',
      explicitDate: ''
    }),
    false
  );

  // Post-close pending cache (2026-12-02 cached while 2026-12-03 close already happened) capped to 30s
  assert.equal(
    mod.getBrokerCacheTtlMs({
      payloadDate: '2026-12-02',
      expectedSessionDate: '2026-12-03',
      isLiveOrSettlement: false,
      isPostCloseTradingDay: true,
      defaultTtlMs: 10 * 60 * 1000
    }),
    30 * 1000
  );

  // Render constrained host skips heavy background subfile compilation by default
  assert.equal(mod.shouldCompileStaticSubfiles({ RENDER: '1' }), false);
  assert.equal(mod.shouldCompileStaticSubfiles({ RENDER: '1', FORCE_SUBFILE_COMPILE: '1' }), true);
  assert.equal(mod.shouldCompileStaticSubfiles({}), true);

  // Verify server.mjs imports getNptMinutesOfDay whenever used
  const serverSrc = fs.readFileSync('proxy/server.mjs', 'utf8');
  if (serverSrc.includes('getNptMinutesOfDay(')) {
    assert.match(serverSrc, /import\s*\{[^}]*\bgetNptMinutesOfDay\b[^}]*\}\s*from\s*['"]\.\.\/src\/utils\/nepseCalendar\.js['"]/);
  }
});

test('getCachedRealBrokerAnalysis rejects stale prior-day 1D entries', async () => {
  const ld = await import(`../src/utils/liveData.js?t=${Date.now()}`);
  ld.realBrokerAnalysisCache.set('JBBL', {
    symbol: 'JBBL',
    days: 1,
    businessDate: '2020-01-01',
    brokers: [{ id: '44' }]
  });
  const res = ld.getCachedRealBrokerAnalysis('JBBL', 1);
  assert.ok(res === null || String(res.businessDate || res.date || '') !== '2020-01-01');

  const hc = await import(`../src/utils/historyCache.js?t=${Date.now()}`);
  hc.brokerDataCache.set('STALETEST', {
    symbol: 'STALETEST',
    days: 1,
    businessDate: '2020-01-01',
    brokers: [{ id: '44' }]
  });
  assert.equal(hc.getCachedBrokerData('STALETEST'), null);
});

test('rebuildHotCache deduplicates redundant rebuilds when ledger version is unchanged', async () => {
  const ls = await import(`../proxy/db/ledgerStore.js?t=${Date.now()}`);
  await ls.rebuildHotCache({ force: true });
  const countAfterFirst = Number(ls.HOT_CACHE._buildCount || 0);
  assert.ok(countAfterFirst >= 1, 'Expected initial forced rebuild to increment _buildCount');

  await ls.rebuildHotCache();
  assert.equal(
    Number(ls.HOT_CACHE._buildCount || 0),
    countAfterFirst,
    'Second back-to-back rebuildHotCache() call with no SQLite writes must be skipped'
  );
});

test('Render memory guard skips redundant cold-boot EOD rescans and 5D proxy expansion in evaluatePortfolioShield', async () => {
  const guard = await import(`../proxy/utils/brokerCacheGuard.mjs?t=${Date.now()}`);
  assert.equal(typeof guard.shouldRunPostCloseHeavyScans, 'function');

  // Render cold boot with session already synced in SQLite and RSS near cap skips heavy scan
  assert.equal(
    guard.shouldRunPostCloseHeavyScans({
      isRenderConstrained: true,
      alreadyInSqlite: true,
      force: false,
      rssMb: 255,
      maxRssMb: 245,
    }),
    false
  );

  // Forced manual/cron run or fresh unsynced EOD within budget still runs
  assert.equal(
    guard.shouldRunPostCloseHeavyScans({
      isRenderConstrained: true,
      alreadyInSqlite: false,
      force: false,
      rssMb: 210,
      maxRssMb: 245,
    }),
    true
  );

  const radarSrc = fs.readFileSync('proxy/routes/radarRoutes.js', 'utf8');
  assert.doesNotMatch(
    radarSrc,
    /const radarList = HOT_CACHE\.radarByTimeframe\[validDays\]/,
    'evaluatePortfolioShield must not trigger on-demand full-universe computeRadarForTimeframe(5) on Render via HOT_CACHE.radarByTimeframe[validDays]'
  );
});
