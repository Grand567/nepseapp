import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

test('Slim Render Architecture & SQLite Contract Pruning', async (t) => {
  await t.test('1. proxy/package.json and render.yaml configure MALLOC_ARENA_MAX=2 and compact semi-space heap', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('proxy', 'package.json'), 'utf8'));
    assert.match(String(pkg.scripts?.start || ''), /--max-old-space-size=240/);
    assert.match(String(pkg.scripts?.start || ''), /--max-semi-space-size=\d+/);
    assert.match(String(pkg.scripts?.['start:render'] || ''), /MALLOC_ARENA_MAX=2/);
    assert.match(String(pkg.scripts?.['start:render'] || ''), /--max-old-space-size=240/);

    const renderYaml = fs.readFileSync(path.resolve('render.yaml'), 'utf8');
    assert.match(renderYaml, /startCommand:\s*npm run start:render/);
    assert.match(renderYaml, /key:\s*MALLOC_ARENA_MAX[\s\S]*?value:\s*"?2"?/);

    const proxyRenderYaml = fs.readFileSync(path.resolve('proxy', 'render.yaml'), 'utf8');
    assert.match(proxyRenderYaml, /startCommand:\s*npm run start:render/);
    assert.match(proxyRenderYaml, /key:\s*MALLOC_ARENA_MAX[\s\S]*?value:\s*"?2"?/);
  });

  await t.test('2. scripts/pack_ledger_gz.mjs exports pruneSnapshotDbForCloud keeping latest N floorsheet_contracts sessions and preserving summary/ledger history', async () => {
    const packSrc = fs.readFileSync(path.resolve('scripts', 'pack_ledger_gz.mjs'), 'utf8');
    assert.match(packSrc, /export function pruneSnapshotDbForCloud/);
    assert.match(packSrc, /VACUUM/);

    const { pruneSnapshotDbForCloud } = await import('../scripts/pack_ledger_gz.mjs');
    assert.equal(typeof pruneSnapshotDbForCloud, 'function');

    const tmpFile = path.join(os.tmpdir(), `nepse-prune-test-${Date.now()}.db`);
    const snapDb = new Database(tmpFile);
    try {
      snapDb.exec(`
        CREATE TABLE daily_stock_summary (trade_date TEXT, symbol TEXT, close_price REAL);
        CREATE TABLE daily_broker_ledger (trade_date TEXT, symbol TEXT, broker_id INTEGER);
        CREATE TABLE floorsheet_contracts (contract_no TEXT, trade_date TEXT, symbol TEXT);
      `);
      const dates = [
        '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04',
        '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09'
      ];
      for (const d of dates) {
        snapDb.prepare('INSERT INTO daily_stock_summary VALUES (?, ?, ?)').run(d, 'NABIL', 500);
        snapDb.prepare('INSERT INTO daily_broker_ledger VALUES (?, ?, ?)').run(d, 'NABIL', 58);
        snapDb.prepare('INSERT INTO floorsheet_contracts VALUES (?, ?, ?)').run(`${d}-1`, d, 'NABIL');
      }

      const result = pruneSnapshotDbForCloud(snapDb, 5);
      assert.equal(result.keptContractDates, 5);
      assert.equal(result.removedContracts, 3);

      const remainingContractDates = snapDb
        .prepare('SELECT DISTINCT trade_date FROM floorsheet_contracts ORDER BY trade_date ASC')
        .all()
        .map((r) => r.trade_date);
      assert.deepEqual(remainingContractDates, ['2026-12-04', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09']);

      const summaryDates = snapDb.prepare('SELECT COUNT(DISTINCT trade_date) AS c FROM daily_stock_summary').get().c;
      const ledgerDates = snapDb.prepare('SELECT COUNT(DISTINCT trade_date) AS c FROM daily_broker_ledger').get().c;
      assert.equal(summaryDates, 8, 'Summary history must remain intact');
      assert.equal(ledgerDates, 8, 'Broker ledger history must remain intact');
    } finally {
      snapDb.close();
      try { fs.unlinkSync(tmpFile); } catch (_) {}
    }
  });

  await t.test('3. proxy/db/ledgerStore.js caps floorsheet_contracts retention at <= 5 sessions', () => {
    const ls = fs.readFileSync(path.resolve('proxy', 'db', 'ledgerStore.js'), 'utf8');
    assert.match(ls, /const\s+MAX_FLOORSHEET_CONTRACT_SESSIONS\s*=\s*5\s*;/);
    assert.match(ls, /contractDatesCount\s*>\s*MAX_FLOORSHEET_CONTRACT_SESSIONS/);
  });

  await t.test('4. proxy/server.mjs delegates EOD collector/reconciler & keep-alive off Render unless fallback explicitly enabled', () => {
    const serverSrc = fs.readFileSync(path.resolve('proxy', 'server.mjs'), 'utf8');
    assert.match(serverSrc, /const shouldRunRenderEodJobs = !isRenderHost \|\| process\.env\.ENABLE_RENDER_EOD_FALLBACK === '1';/);
    assert.match(serverSrc, /if\s*\(\s*shouldRunRenderEodJobs\s*\)\s*\{\s*startEodReconciliationScheduler\(\)/);
    assert.match(serverSrc, /if\s*\(\s*shouldRunRenderEodJobs\s*\)\s*\{[\s\S]*?setInterval\(runPostMarketFloorsheetCollector,\s*60 \* 1000\)/);
    assert.match(serverSrc, /if\s*\(\s*!isRenderHost\s*\|\|\s*process\.env\.ENABLE_RENDER_SELF_PING === '1'\s*\)\s*\{[\s\S]*?setInterval\(async \(\) => \{[\s\S]*?keepAliveUrl/);
  });

  await t.test('5. proxy/workers.mjs skips redundant EOD/hourly loops on Render and throttles off-market NewsIpo checks', async () => {
    const workersSrc = fs.readFileSync(path.resolve('proxy', 'workers.mjs'), 'utf8');
    assert.match(workersSrc, /const runEodBatchLoopsOnThisHost = !IS_RENDER_CONSTRAINED \|\| process\.env\.ENABLE_RENDER_EOD_FALLBACK === '1';/);
    assert.match(workersSrc, /if\s*\(\s*runEodBatchLoopsOnThisHost\s*\)\s*\{[\s\S]*?aggregateFloorsheetData/);
    assert.match(workersSrc, /if\s*\(\s*runEodBatchLoopsOnThisHost\s*\)\s*\{[\s\S]*?runPostMarketCloseAnalysis/);

    const workers = await import('../proxy/workers.mjs');
    // Render-constrained host: 14:00 NPT (08:15 UTC) stays 3-min; 07:00 NPT (01:15 UTC) & 20:00 NPT (14:15 UTC) throttle to 15-min (every 5th tick)
    assert.equal(workers.shouldRunNewsCheckAtTime(new Date('2026-12-08T08:15:00Z'), 1, { isRenderConstrained: true }), true);
    assert.equal(workers.shouldRunNewsCheckAtTime(new Date('2026-12-09T01:15:00Z'), 1, { isRenderConstrained: true }), false);
    assert.equal(workers.shouldRunNewsCheckAtTime(new Date('2026-12-09T01:15:00Z'), 5, { isRenderConstrained: true }), true);
    assert.equal(workers.shouldRunNewsCheckAtTime(new Date('2026-12-08T14:15:00Z'), 2, { isRenderConstrained: true }), false);
    assert.equal(workers.shouldRunNewsCheckAtTime(new Date('2026-12-08T14:15:00Z'), 10, { isRenderConstrained: true }), true);

    // Unconstrained local host keeps full daytime polling at 07:00 NPT and 20:00 NPT
    assert.equal(workers.shouldRunNewsCheckAtTime(new Date('2026-12-09T01:15:00Z'), 1, { isRenderConstrained: false }), true);
    assert.equal(workers.shouldRunNewsCheckAtTime(new Date('2026-12-08T14:15:00Z'), 2, { isRenderConstrained: false }), true);
  });
});
