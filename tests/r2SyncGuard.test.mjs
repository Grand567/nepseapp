import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('R2 Sync Guard & Cloud Warmup Catch-Up (TDD)', async (t) => {
  const {
    resolveMissingCloudWarmupDates,
    shouldUploadR2Snapshot,
  } = await import('../proxy/utils/r2SyncGuard.mjs');

  await t.test('1. resolveMissingCloudWarmupDates catches Render up when SQLite is at 2026-12-11 and R2 cloud has 2026-12-14', () => {
    const missing = resolveMissingCloudWarmupDates({
      sqlLatestBrokerDate: '2026-12-11',
      hasContracts: true,
      cloudDates: ['2026-12-14', '2026-12-11', '2026-12-10', '2026-12-09'],
      maxSessions: 5,
    });
    assert.deepEqual(missing, ['2026-12-14']);
  });

  await t.test('2. resolveMissingCloudWarmupDates returns missing multi-day gaps oldest-to-newest capped by maxSessions', () => {
    const missing = resolveMissingCloudWarmupDates({
      sqlLatestBrokerDate: '2026-12-08',
      hasContracts: true,
      cloudDates: ['2026-12-14', '2026-12-11', '2026-12-10', '2026-12-09', '2026-12-08', '2026-12-07'],
      maxSessions: 5,
    });
    assert.deepEqual(missing, ['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-14']);
  });

  await t.test('3. resolveMissingCloudWarmupDates returns empty when SQLite is already caught up to latest cloud date', () => {
    const missing = resolveMissingCloudWarmupDates({
      sqlLatestBrokerDate: '2026-12-14',
      hasContracts: true,
      cloudDates: ['2026-12-14', '2026-12-11', '2026-12-10'],
    });
    assert.deepEqual(missing, []);
  });

  await t.test('4. resolveMissingCloudWarmupDates hydrates latest cloud date on completely empty ledger', () => {
    const missing = resolveMissingCloudWarmupDates({
      sqlLatestBrokerDate: null,
      hasContracts: false,
      cloudDates: ['2026-12-14', '2026-12-11'],
    });
    assert.deepEqual(missing, ['2026-12-14']);
  });

  await t.test('5. shouldUploadR2Snapshot blocks stale/test/constrained uploads that could overwrite R2', () => {
    assert.equal(shouldUploadR2Snapshot({
      sqlLatestDate: '2026-12-11',
      targetDate: '2026-12-14',
      latestCloudDate: '2026-12-14',
      isRenderConstrained: false,
      nodeEnv: 'production',
    }).allowed, false);

    assert.equal(shouldUploadR2Snapshot({
      sqlLatestDate: '2026-12-11',
      targetDate: '2026-12-11',
      latestCloudDate: '2026-12-14',
      isRenderConstrained: false,
      nodeEnv: 'production',
    }).allowed, false);

    assert.equal(shouldUploadR2Snapshot({
      sqlLatestDate: '2026-12-14',
      targetDate: '2026-12-14',
      latestCloudDate: '2026-12-14',
      isRenderConstrained: false,
      nodeEnv: 'test',
    }).allowed, false);

    assert.equal(shouldUploadR2Snapshot({
      sqlLatestDate: '2026-12-14',
      targetDate: '2026-12-14',
      latestCloudDate: '2026-12-14',
      isRenderConstrained: true,
      nodeEnv: 'production',
    }).allowed, false);

    assert.equal(shouldUploadR2Snapshot({
      sqlLatestDate: '2026-12-14',
      targetDate: '2026-12-14',
      latestCloudDate: '2026-12-14',
      isRenderConstrained: false,
      nodeEnv: 'production',
    }).allowed, true);
  });

  await t.test('6. proxy/workers.mjs never falls back to stale un-packed drabyashree_ledger.db.gz after exportLedgerSnapshotGzAsync', () => {
    const workersSrc = fs.readFileSync(path.resolve('proxy', 'workers.mjs'), 'utf8');
    assert.match(workersSrc, /shouldUploadR2Snapshot/);
    assert.doesNotMatch(workersSrc, /exportLedgerSnapshotGzAsync[\s\S]{0,350}drabyashree_ledger\.db\.gz[\s\S]{0,120}uploadLedgerSnapshotToR2/);
  });

  await t.test('7. proxy/server.mjs autoWarmupCloudLedger catches up missing recent cloud dates even when hasContracts is true', () => {
    const serverSrc = fs.readFileSync(path.resolve('proxy', 'server.mjs'), 'utf8');
    assert.match(serverSrc, /resolveMissingCloudWarmupDates/);
    assert.match(serverSrc, /ingestContractsToLedgerAsync/);
  });
});
