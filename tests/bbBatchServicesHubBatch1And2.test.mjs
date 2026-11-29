// tests/bbBatchServicesHubBatch1And2.test.mjs
// TDD gate for Batch 1 (Server Cache & Seed Truth) and Batch 2 (ServicesHub + Smart Money 11/11 Reactivity & Reset)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, '..');
const DB_PATH = path.join(ROOT, 'proxy/data/drabyashree_ledger.db');

// ── Batch 1: Server Snapshot Cache & All-Time Seed Formula ──────────────────

test('BATCH1-01: shouldWriteLatestBrokerMatrixSnapshot blocks historical overwrite & downgrades', async () => {
  const mod = await import('../proxy/utils/snapshotGuard.mjs');
  assert.equal(typeof mod.shouldWriteLatestBrokerMatrixSnapshot, 'function');

  // Historical request must NEVER overwrite broker_matrix_latest.json
  assert.equal(
    mod.shouldWriteLatestBrokerMatrixSnapshot({
      requestedDate: '2026-11-26',
      aggBusinessDate: '2026-11-26',
      latestDbDate: '2026-11-27',
      existingLatestDate: '2026-11-27',
    }),
    false,
    'Historical date 2026-11-26 must not overwrite 2026-11-27 latest snapshot'
  );

  // Older computed payload must NEVER downgrade newer snapshot
  assert.equal(
    mod.shouldWriteLatestBrokerMatrixSnapshot({
      requestedDate: '',
      aggBusinessDate: '2026-11-26',
      latestDbDate: '2026-11-27',
      existingLatestDate: '2026-11-27',
    }),
    false,
    'Stale aggBusinessDate must not downgrade existingLatestDate'
  );

  // Latest DB date matches -> allowed
  // Valid latest session snapshot write should be allowed
  assert.equal(
    mod.shouldWriteLatestBrokerMatrixSnapshot({
      requestedDate: '2026-11-27',
      aggBusinessDate: '2026-11-27',
      latestDbDate: '2026-11-27',
      existingLatestDate: '2026-11-26',
    }),
    true,
    'Valid latest session snapshot write should be allowed'
  );

  // Fast tail scanner must locate businessDate even near EOF of multi-MB snapshot JSON
  const detectedLatest = mod.readExistingSnapshotBusinessDate(path.join(ROOT, 'src/data/broker_matrix_latest.json'));
  assert.match(detectedLatest, /^\d{4}-\d{2}-\d{2}$/, 'readExistingSnapshotBusinessDate must extract date near EOF');

  // Same-date read must skip redundant disk rewrite unless allowSameDateOverwrite is true
  assert.equal(
    mod.shouldWriteLatestBrokerMatrixSnapshot({
      requestedDate: '',
      aggBusinessDate: '2026-11-27',
      latestDbDate: '2026-11-27',
      existingLatestDate: '2026-11-27',
    }),
    false,
    'Read-only request on already-current date must skip redundant 4.7MB overwrite'
  );
  assert.equal(
    mod.shouldWriteLatestBrokerMatrixSnapshot({
      requestedDate: '',
      aggBusinessDate: '2026-11-27',
      latestDbDate: '2026-11-27',
      existingLatestDate: '2026-11-27',
      allowSameDateOverwrite: true,
    }),
    true
  );
});

test('BATCH1-02: proxy/server.mjs guards broker_matrix_latest.json writes against historical dates', () => {
  const src = fs.readFileSync(path.join(ROOT, 'proxy/server.mjs'), 'utf8');
  assert.ok(
    src.includes('shouldWriteLatestBrokerMatrixSnapshot'),
    'proxy/server.mjs computeBrokerHeatmapPayload must guard latest snapshot writes with shouldWriteLatestBrokerMatrixSnapshot'
  );
});

test('BATCH1-03: src/data/broker_matrix_latest.json matches SQLite latest trading date and Broker #58 Top 3', () => {
  const db = new Database(DB_PATH, { readonly: true });
  try {
    const latestRow = db.prepare(`
      SELECT bl.trade_date
      FROM daily_broker_ledger bl
      INNER JOIN (
        SELECT trade_date, COUNT(*) as fs_cnt
        FROM floorsheet_contracts
        WHERE COALESCE(is_quarantined, 0) = 0
        GROUP BY trade_date
        HAVING fs_cnt >= 5000
      ) fs ON bl.trade_date = fs.trade_date
      GROUP BY bl.trade_date
      ORDER BY bl.trade_date DESC
      LIMIT 1
    `).get();
    const expectedDate = latestRow.trade_date;
    const expectedB58 = db.prepare(`
      SELECT UPPER(symbol) as sym, ROUND(buy_amt - sell_amt) as net_amt
      FROM daily_broker_ledger
      WHERE broker_id = 58 AND trade_date = ?
      ORDER BY (buy_amt - sell_amt) DESC
      LIMIT 3
    `).all(expectedDate);

    for (const rel of ['src/data/broker_matrix_latest.json', 'proxy/data/broker_matrix_latest.json']) {
      const snap = JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
      assert.equal(snap.businessDate, expectedDate, `${rel} businessDate must be ${expectedDate}`);
      const b58 = (snap.matrix || []).find((b) => String(b.broker || b.brokerId) === '58');
      assert.ok(b58 && Array.isArray(b58.topAccumulation), `${rel} must contain Broker 58 topAccumulation`);
      for (let i = 0; i < 3; i++) {
        assert.equal(String(b58.topAccumulation[i]?.symbol).toUpperCase(), expectedB58[i].sym, `${rel} B58 rank #${i + 1}`);
      }
    }
  } finally {
    db.close();
  }
});

test('BATCH1-04: broker_holdings_alltime.json & builder use SUM(buy_amt - sell_amt) for netAmt', () => {
  const collectorSrc = fs.readFileSync(path.join(ROOT, 'proxy/utils/dailyFloorsheetCollector.mjs'), 'utf8');
  assert.ok(
    collectorSrc.includes('const netAmt = Math.round(buyAmt - sellAmt)'),
    'exportBrokerHoldingsAllTimeSeed must compute netAmt = Math.round(buyAmt - sellAmt)'
  );
  assert.ok(
    !collectorSrc.includes('const netAmt = Math.round(holdQty * avgBuyRate)'),
    'Old holdQty * avgBuyRate formula must be removed'
  );

  const db = new Database(DB_PATH, { readonly: true });
  try {
    const row = db.prepare(`
      SELECT ROUND(SUM(buy_amt - sell_amt)) as net_amt, (SUM(buy_vol) - SUM(sell_vol)) as qty
      FROM daily_broker_ledger
      WHERE broker_id = 58 AND UPPER(symbol) = 'GHL'
    `).get();
    const seed = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/broker_holdings_alltime.json'), 'utf8'));
    const ghl = seed['58']?.topHoldings?.find((h) => String(h.symbol).toUpperCase() === 'GHL');
    assert.ok(ghl, 'Broker 58 GHL entry must exist in broker_holdings_alltime.json');
    assert.equal(ghl.cumHoldQty, row.qty);
    assert.ok(
      Math.abs(ghl.netAmt - row.net_amt) <= 10,
      `GHL netAmt (${ghl.netAmt}) must match SQLite SUM(buy_amt - sell_amt) (${row.net_amt})`
    );
  } finally {
    db.close();
  }
});

// ── Batch 2: ServicesHub + Smart Money 11/11 Wiring & Reset Causality ──────

test('BATCH2-01: ServicesHub forwards props & onDateChange to BrokerSmartFlowTracker wrappers', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/ServicesHub.tsx'), 'utf8');
  const legacyMatches = src.match(/<BrokerSmartFlowTracker\s+onSelectStock=\{props\?\.onSelectStock\}/g);
  assert.equal(
    legacyMatches,
    null,
    'All BrokerSmartFlowTracker entries in ServicesHub must forward {...props} including selectedDate/date'
  );
  assert.ok(
    src.includes('onDateChange:') || src.includes('onDateChange={setSelectedSessionDate}'),
    'ServicesHub must pass onDateChange callback to synchronize internal date changes'
  );
});

test('BATCH2-02: BrokerSmartFlowTracker + liveData + radarRoutes accept & slice historical date', () => {
  const trackerSrc = fs.readFileSync(path.join(ROOT, 'src/components/BrokerSmartFlowTracker.tsx'), 'utf8');
  assert.ok(trackerSrc.includes('selectedDate?: string'), 'BrokerSmartFlowTrackerProps must accept selectedDate');
  assert.ok(trackerSrc.includes('date: activeDate'), 'fetchBrokerTracker/fetchEarlyIgnition must pass activeDate');

  const liveDataSrc = fs.readFileSync(path.join(ROOT, 'src/utils/liveData.js'), 'utf8');
  assert.ok(
    liveDataSrc.includes('if (date) queryObj.date = date'),
    'fetchBrokerTracker/fetchEarlyIgnition in liveData.js must forward date query param'
  );

  const radarRoutesSrc = fs.readFileSync(path.join(ROOT, 'proxy/routes/radarRoutes.js'), 'utf8');
  assert.ok(
    radarRoutesSrc.includes('req.query.date') && radarRoutesSrc.includes('computeRadarForTimeframe(validDays, requestedDate'),
    '/api/radar/broker-tracker must compute date-sliced ledger data when req.query.date is set'
  );
});

test('BATCH2-03: BrokerFlowDominanceService fixes 2-way reset, circular effDate lock, duplicate picker & broker retention date sync', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/BrokerFlowDominanceService.tsx'), 'utf8');

  // 1) No one-way reset ignoring ''
  assert.ok(
    !/if\s*\(\s*incoming\s*&&\s*incoming\s*!==\s*sessionDateFilter\s*\)/.test(src),
    'BrokerFlowDominanceService must allow incoming empty string to reset sessionDateFilter'
  );

  // 2) No circular effDate fallback locking '' back onto stale sessionDate (heatmapData.businessDate)
  assert.ok(
    !/const\s+effDate\s*=\s*targetDate\s*\|\|\s*sessionDate/.test(src),
    'loadData must NOT fall back targetDate || sessionDate when resetting to Latest'
  );

  // 3) Do not initialize heatmapData to latestBrokerMatrix when selectedDate/date is explicitly historical
  assert.ok(
    !/useState<any>\(\(\)\s*=>\s*latestBrokerMatrix\s*\|\|\s*null\)/.test(src),
    'Initial heatmapData must not seed latestBrokerMatrix when a historical selectedDate prop is passed'
  );

  // 4) No duplicate inner SessionDateDropdown when hub manages date (onDateChange / hideSessionDatePicker)
  assert.ok(
    src.includes('hideSessionDatePicker') || src.includes('onDateChange'),
    'BrokerFlowDominanceService must respect hub date control instead of rendering unlinked duplicate date pickers'
  );

  // 5) By Broker Retention must always pass sessionDateFilter (never bare loadBrokerRetention(id))
  const bareCalls = src.match(/loadBrokerRetention\(\s*(?:selectedRetentionBrokerId|e\.target\.value|pill\.id)\s*\)/g);
  assert.equal(bareCalls, null, 'All loadBrokerRetention calls in UI handlers must include sessionDateFilter');
});

test('BATCH2-04: AccumulationDistributionRadar fixes 2-way reset and avoids historical getCachedStocks() contamination', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/AccumulationDistributionRadar.tsx'), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(
    !/if\s*\(\s*nextDate\s*&&\s*nextDate\s*!==\s*radarDate\s*\)/.test(src),
    'AccumulationDistributionRadar must sync nextDate="" back to latest (not gated on truthy nextDate)'
  );
  assert.ok(
    src.includes('return incomingDate ? [] : getCachedStocks();'),
    'AccumulationDistributionRadar must not fall back to getCachedStocks() when initialized on a historical date'
  );
});

test('BATCH2-05: services.tsx guards latestBrokerMatrix / getCachedStocks fallbacks on BrokerHeatmap, BrokerFavourites, BrokerAnalysis, SectorHeatmap', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/services.tsx'), 'utf8');

  // BrokerFavouritesService must pass selectedDate into BrokerSmartFlowTracker
  assert.ok(
    /<BrokerSmartFlowTracker\s+[^>]*selectedDate=\{activeDate\}/.test(src),
    'BrokerFavouritesService must pass selectedDate={activeDate} to BrokerSmartFlowTracker'
  );

  // BrokerFavouritesService must guard latestBrokerMatrix behind !activeDate
  assert.ok(
    src.includes('if (!activeDate && latestBrokerMatrix && Array.isArray((latestBrokerMatrix as any)?.matrix))'),
    'BrokerFavouritesService must gate latestBrokerMatrix fallback behind !activeDate'
  );

  // BrokerHeatmapService must gate latestBrokerMatrix fallback behind !activeDate
  assert.ok(
    !/if\s*\(\s*latestBrokerMatrix\s*&&\s*Array\.isArray\(\(latestBrokerMatrix as any\)\?\.matrix\)\s*\)\s*\{\s*setData\(latestBrokerMatrix\)/m.test(src),
    'BrokerHeatmapService catch/fallback blocks must gate latestBrokerMatrix behind !activeDate'
  );

  // BrokerAnalysisService cache check must pass timeframe & date options
  assert.ok(
    !/const cached = getCachedRealBrokerAnalysis\(sym\);/.test(src),
    'BrokerAnalysisService must pass (sym, days, { date: activeDate }) to getCachedRealBrokerAnalysis'
  );

  // SectorHeatmapService must not initialize from today getCachedStocks() when activeDate is set
  assert.ok(
    !/const \[sectors, setSectors\] = useState<any\[\]>\(\(\) => \{\s*const cached = getCachedStocks\(\);/m.test(src),
    'SectorHeatmapService must not seed sectors from today getCachedStocks() when activeDate is set'
  );
});
