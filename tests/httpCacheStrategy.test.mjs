import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { isStaleFallbackFresh } from '../cloudflare/worker.js';

test('1. HTTP Cache Headers - Live no-store vs Closed max-age', () => {
  function getEndpointCacheControl(isLiveSession, isHistorical = false) {
    if (isLiveSession && !isHistorical) {
      return 'no-store, no-cache, must-revalidate, proxy-revalidate';
    }
    return 'public, max-age=60, stale-while-revalidate=120';
  }

  // During active market hours: must be no-store
  const liveHeader = getEndpointCacheControl(true, false);
  assert.ok(liveHeader.includes('no-store'), 'Live market hours endpoint must return no-store');
  assert.ok(liveHeader.includes('no-cache'), 'Live market hours endpoint must return no-cache');

  // After close / weekend: can be cached
  const closedHeader = getEndpointCacheControl(false, false);
  assert.ok(closedHeader.includes('public'), 'Closed session can return public cache');
  assert.ok(closedHeader.includes('max-age='), 'Closed session must set explicit max-age');
});

test('2. Dynamic ETag Generation from Data Payload', () => {
  function computeDataETag(payload) {
    const json = JSON.stringify(payload);
    const hash = crypto.createHash('sha256').update(json).digest('hex').slice(0, 16);
    return `W/"nepse-${hash}"`;
  }

  const payloadA = { symbol: 'SHIVM', ltp: 682, volume: 25000 };
  const payloadB = { symbol: 'SHIVM', ltp: 690, volume: 85000 };
  const payloadA_copy = { symbol: 'SHIVM', ltp: 682, volume: 25000 };

  const etagA = computeDataETag(payloadA);
  const etagB = computeDataETag(payloadB);
  const etagA_copy = computeDataETag(payloadA_copy);

  // Identical payloads produce identical ETags
  assert.strictEqual(etagA, etagA_copy);
  // Different payloads produce distinct ETags (invalidating cache)
  assert.notStrictEqual(etagA, etagB);
});

test('3. Cache Key Isolation - (Stock, Window, EndSession)', () => {
  function buildScopedCacheKey(symbol, days, endSession) {
    const cleanSym = String(symbol || '').toUpperCase().trim();
    const cleanDays = String(days || '1').toLowerCase().trim();
    const cleanDate = String(endSession || '').trim() || 'latest';
    return `cache:${cleanSym}:days_${cleanDays}:session_${cleanDate}`;
  }

  const keyShivm5D = buildScopedCacheKey('SHIVM', 5, '2026-11-13');
  const keyShivm15D = buildScopedCacheKey('SHIVM', 15, '2026-11-13');
  const keyNabil5D = buildScopedCacheKey('NABIL', 5, '2026-11-13');
  const keyShivm5D_Next = buildScopedCacheKey('SHIVM', 5, '2026-11-17');

  // Invariant 1: Timeframes cannot collide
  assert.notStrictEqual(keyShivm5D, keyShivm15D);
  // Invariant 2: Stocks cannot collide
  assert.notStrictEqual(keyShivm5D, keyNabil5D);
  // Invariant 3: Session dates cannot collide
  assert.notStrictEqual(keyShivm5D, keyShivm5D_Next);
});

test('4. Cloudflare Worker Stale-Fallback Session Boundary Guard', () => {
  const indicesUrl = new URL('https://drabyashree-nepse-cdn.shreeksuwal.workers.dev/api/indices');
  const histUrl = new URL('https://drabyashree-nepse-cdn.shreeksuwal.workers.dev/api/history/NABIL');

  // Pre-open Tuesday 2026-12-01 06:12 NPT (contains yesterday 2026-11-30 close)
  const preOpenCachedAt = '2026-12-01T06:12:00+05:45';
  const liveNowMs = Date.parse('2026-12-01T11:30:00+05:45');
  const eveningNowMs = Date.parse('2026-12-01T22:15:00+05:45');

  assert.strictEqual(
    isStaleFallbackFresh(indicesUrl, preOpenCachedAt, liveNowMs),
    false,
    'Pre-open stale cache must be rejected after 10:30 NPT open'
  );
  assert.strictEqual(
    isStaleFallbackFresh(indicesUrl, preOpenCachedAt, eveningNowMs),
    false,
    'Pre-open stale cache must be rejected in evening post-close'
  );

  // Midday cache (12:30 NPT) must be rejected after 15:30 NPT EOD settlement
  const middayCachedAt = '2026-12-01T12:30:00+05:45';
  assert.strictEqual(
    isStaleFallbackFresh(indicesUrl, middayCachedAt, eveningNowMs),
    false,
    'Midday intraday cache must be rejected once EOD settlement window opens'
  );

  // Post-close cache (15:40 NPT) is fresh & valid at 22:15 NPT same trading day
  const postCloseCachedAt = '2026-12-01T15:40:00+05:45';
  assert.strictEqual(
    isStaleFallbackFresh(indicesUrl, postCloseCachedAt, eveningNowMs),
    true,
    'Post-close EOD cache on same trading day should remain valid fallback'
  );

  // Previous NPT calendar day rejected for live routes, allowed for historical routes
  const prevDayCachedAt = '2026-11-30T16:00:00+05:45';
  assert.strictEqual(isStaleFallbackFresh(indicesUrl, prevDayCachedAt, eveningNowMs), false);
  assert.strictEqual(isStaleFallbackFresh(histUrl, prevDayCachedAt, eveningNowMs), true);
});
