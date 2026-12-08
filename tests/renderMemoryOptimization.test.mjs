import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Zero-Feature-Loss Render Memory Optimizations', async (t) => {
  await t.test('1. proxy/package.json sets --max-old-space-size <= 256 with --expose-gc', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('proxy', 'package.json'), 'utf8'));
    const m = String(pkg.scripts?.start || '').match(/--max-old-space-size=(\d+)/);
    assert.ok(m, 'start script must specify --max-old-space-size');
    assert.ok(Number(m[1]) <= 256, `Expected --max-old-space-size <= 256, got ${m[1]}`);
    assert.match(pkg.scripts.start, /--expose-gc/);
  });

  await t.test('2. proxy/server.mjs skips eager boot cache warmups on Render while keeping them locally', () => {
    const src = fs.readFileSync(path.resolve('proxy', 'server.mjs'), 'utf8');
    assert.match(src, /if\s*\(\s*!isRenderEnv\s*\)\s*\{[\s\S]*?warmBrokerHeatmapCacheFromSnapshot\(\)[\s\S]*?warmDualTierCache\(\)/);
  });

  await t.test('3. pollLiveNewsAndIpoAlerts batches portal scrapers (max concurrency <= 3) and preserves all portals', async () => {
    const mod = await import('../proxy/smartAlertEngine.mjs');
    let active = 0;
    let maxConcurrent = 0;
    const makeScraper = (name) => async () => {
      active++;
      maxConcurrent = Math.max(maxConcurrent, active);
      await new Promise((r) => setTimeout(r, 15));
      active--;
      return [{ id: `${name}-1`, title: `${name} headline sample article`, source: name }];
    };

    const captured = [];
    await mod.pollLiveNewsAndIpoAlerts({
      scrapeMeroLaganiAnnouncements: makeScraper('ml-ann'),
      scrapeMeroLaganiNews: makeScraper('ml'),
      scrapeShareSansarNews: makeScraper('ss'),
      fetchNepaliPaisaNews: makeScraper('np'),
      scrapeBizshalaNews: makeScraper('bz'),
      fetchKarobarNews: makeScraper('kd'),
      fetchClickmanduNews: makeScraper('cm'),
      scrapeBikashNews: makeScraper('bn'),
      scrapeArthaKendraNews: makeScraper('ak'),
      scrapeArthaSarokarNews: makeScraper('as'),
      onNewsScraped: (articles) => captured.push(...articles),
      getLiveIpoListings: async () => [],
    });

    assert.ok(maxConcurrent <= 3, `Expected max concurrent scrapers <= 3, got ${maxConcurrent}`);
    assert.equal(captured.length, 10, 'All 10 portals must still be collected');
  });

  await t.test('4. workers.mjs exports shouldRunNewsCheckAtTime keeping daytime at 3m and throttling late night', async () => {
    const workers = await import('../proxy/workers.mjs');
    assert.equal(typeof workers.shouldRunNewsCheckAtTime, 'function');

    // 14:00 NPT (08:15 UTC) -> always true regardless of tick
    assert.equal(workers.shouldRunNewsCheckAtTime(new Date('2026-12-08T08:15:00Z'), 1), true);
    assert.equal(workers.shouldRunNewsCheckAtTime(new Date('2026-12-08T08:15:00Z'), 2), true);

    // 02:00 NPT (20:15 UTC prev day) -> throttled (every 5th 3m tick = 15m)
    assert.equal(workers.shouldRunNewsCheckAtTime(new Date('2026-12-07T20:15:00Z'), 1), false);
    assert.equal(workers.shouldRunNewsCheckAtTime(new Date('2026-12-07T20:15:00Z'), 5), true);
  });
});
