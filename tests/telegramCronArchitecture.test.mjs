import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Scheduled Telegram Hybrid Architecture (GitHub Actions EOD + Cloudflare Cron -> Render)', async (t) => {
  await t.test('1. proxy/db.mjs exports PostgreSQL dispatch-log helpers that degrade cleanly without DATABASE_URL', async () => {
    const dbMod = await import('../proxy/db.mjs');
    assert.equal(typeof dbMod.hasTelegramWindowDispatchedInDb, 'function');
    assert.equal(typeof dbMod.markTelegramWindowDispatchedInDb, 'function');

    const exists = await dbMod.hasTelegramWindowDispatchedInDb('market_pulse:2099-01-01_12pm');
    assert.equal(typeof exists, 'boolean');
  });

  await t.test('2. runScheduledTelegramCronTick handles NPT windows, skips weekends, and deduplicates', async () => {
    const workers = await import('../proxy/workers.mjs');
    assert.equal(typeof workers.runScheduledTelegramCronTick, 'function');

    // Saturday 12:00 PM NPT -> closed weekend, nothing dispatched
    const satRes = await workers.runScheduledTelegramCronTick({
      now: new Date('2026-11-28T06:15:00Z'),
      dryRun: true,
    });
    assert.equal(satRes.isTradingDay, false);
    assert.equal(satRes.dispatched.length, 0);

    // Monday 12:00 PM NPT (2026-11-30 06:15 UTC) -> 12pm market pulse active
    const monNoon = new Date('2026-11-30T06:15:00Z');
    const first = await workers.runScheduledTelegramCronTick({
      now: monNoon,
      dryRun: true,
      stocks: [{ symbol: 'NABIL', ltp: 520, pChange: 1.2, turnover: 10000000 }],
      indexSnapshot: { nepse: { value: 2600, pChange: 0.5 } },
    });
    assert.equal(first.isTradingDay, true);
    assert.ok(first.dispatched.some((d) => d.window === 'market_pulse:2026-11-30_12pm'));

    // Repeat call in same window must deduplicate
    const second = await workers.runScheduledTelegramCronTick({
      now: monNoon,
      dryRun: true,
    });
    assert.equal(second.dispatched.some((d) => d.window === 'market_pulse:2026-11-30_12pm'), false);
  });

  await t.test('3. proxy/server.mjs exposes POST /api/telegram/cron-tick guarded by requireAdminSecret', () => {
    const src = fs.readFileSync(path.resolve('proxy', 'server.mjs'), 'utf8');
    assert.match(src, /app\.post\(\s*['"]\/api\/telegram\/cron-tick['"]\s*,\s*requireAdminSecret/);
  });

  await t.test('4. cloudflare/worker.js triggers /api/telegram/cron-tick only inside NPT windows when CRON_SECRET is set', async () => {
    const workerSrc = fs.readFileSync(path.resolve('cloudflare', 'worker.js'), 'utf8');
    assert.match(workerSrc, /export function isScheduledTelegramTickWindow/);
    assert.match(workerSrc, /\/api\/telegram\/cron-tick/);
    assert.match(workerSrc, /x-cron-secret/);

    const cfMod = await import('../cloudflare/worker.js');
    assert.equal(typeof cfMod.isScheduledTelegramTickWindow, 'function');
    // Mon 12:02 PM NPT (06:17 UTC) -> active
    assert.equal(cfMod.isScheduledTelegramTickWindow(Date.parse('2026-11-30T06:17:00Z')), true);
    // Mon 03:00 AM NPT (21:15 UTC prev day) -> inactive
    assert.equal(cfMod.isScheduledTelegramTickWindow(Date.parse('2026-11-29T21:15:00Z')), false);
    // Sat 12:02 PM NPT -> inactive
    assert.equal(cfMod.isScheduledTelegramTickWindow(Date.parse('2026-11-28T06:17:00Z')), false);
  });

  await t.test('5. scripts/dispatchUnifiedEod.mjs supports dryRun and skips gracefully without credentials', async () => {
    const cliMod = await import('../scripts/dispatchUnifiedEod.mjs');
    assert.equal(typeof cliMod.runUnifiedEodDispatchCli, 'function');

    const res = await cliMod.runUnifiedEodDispatchCli({
      targetDate: '2026-12-08',
      dryRun: true,
    });
    assert.equal(res.success, true);
    assert.equal(res.dryRun, true);
  });

  await t.test('6. .github/workflows/eod_sync.yml uses Node >= 22, dispatches unified EOD Telegram, and persists state file', () => {
    const yml = fs.readFileSync(path.resolve('.github', 'workflows', 'eod_sync.yml'), 'utf8');
    assert.match(yml, /node-version:\s*['"]?24['"]?/);
    assert.match(yml, /scripts\/dispatchUnifiedEod\.mjs/);
    assert.match(yml, /unified_eod_dispatch_state\.json/);
    assert.match(yml, /TELEGRAM_BOT_TOKEN/);
    assert.match(yml, /TELEGRAM_CHAT_ID/);
    assert.doesNotMatch(yml, /^\s*proxy\/data\/broker_vault\s*\\?$/m);
    assert.match(yml, /git checkout -- \.\s*\r?\n\s*git pull --rebase origin main/);
  });

  await t.test('7. proxy/db.mjs persists Telegram cron dedup across restarts via local JSON + Cloudflare R2 fallback when DATABASE_URL is absent', async () => {
    const cloudMod = await import('../proxy/utils/cloudFloorsheetVault.mjs');
    assert.equal(typeof cloudMod.uploadSystemJsonToR2, 'function');
    assert.equal(typeof cloudMod.downloadSystemJsonFromR2, 'function');

    const dbMod = await import('../proxy/db.mjs');
    assert.equal(typeof dbMod.setTelegramDispatchFallbackDepsForTests, 'function');
    assert.equal(typeof dbMod.resetTelegramDispatchFallbackStateForTests, 'function');

    let mockRemoteStore = null;
    const os = await import('node:os');
    const tmpStateFile = path.join(os.tmpdir(), `tg-dispatch-test-${Date.now()}.json`);
    try {
      dbMod.setTelegramDispatchFallbackDepsForTests({
        stateFilePath: tmpStateFile,
        isR2ConfiguredFn: () => true,
        downloadJsonFn: async () => mockRemoteStore ? { success: true, data: structuredClone(mockRemoteStore) } : { success: false, reason: 'not_found' },
        uploadJsonFn: async (_key, payload) => {
          mockRemoteStore = structuredClone(payload);
          return { success: true };
        },
      });
      dbMod.resetTelegramDispatchFallbackStateForTests();

      const key = 'market_pulse:2099-05-05_12pm';
      assert.equal(await dbMod.hasTelegramWindowDispatchedInDb(key), false);

      const saved = await dbMod.markTelegramWindowDispatchedInDb(key, {
        windowType: 'market_pulse',
        sessionDate: '2099-05-05',
        meta: { windowId: '12pm' },
      });
      assert.equal(saved, true);
      assert.ok(mockRemoteStore?.entries?.[key], 'Must upload window state to R2');

      // Simulate cold Render restart (wipe memory + delete ephemeral disk file)
      dbMod.resetTelegramDispatchFallbackStateForTests();
      if (fs.existsSync(tmpStateFile)) fs.unlinkSync(tmpStateFile);

      assert.equal(
        await dbMod.hasTelegramWindowDispatchedInDb(key),
        true,
        'Must restore dispatched window key from R2 after simulated container restart'
      );
    } finally {
      dbMod.setTelegramDispatchFallbackDepsForTests(null);
      dbMod.resetTelegramDispatchFallbackStateForTests();
      try { if (fs.existsSync(tmpStateFile)) fs.unlinkSync(tmpStateFile); } catch (_) {}
    }
  });
});
