import test from 'node:test';
import assert from 'node:assert/strict';
import { isCachedPriceHistoryFresh } from '../src/utils/sessionFreshness.js';

test('isCachedPriceHistoryFresh rejects stale cache ending 2026-10-30 when expected session is 2026-12-11', () => {
  const staleCache = [
    { date: '2026-10-28', close: 500 },
    { date: '2026-10-29', close: 505 },
    { date: '2026-10-30', close: 510 },
  ];
  assert.equal(isCachedPriceHistoryFresh(staleCache, '2026-12-11'), false);
});

test('isCachedPriceHistoryFresh rejects stitched cache with 42-day gap (2026-10-30 -> 2026-12-11)', () => {
  const stitchedCache = [
    { date: '2026-10-28', close: 500 },
    { date: '2026-10-29', close: 505 },
    { date: '2026-10-30', close: 510 },
    { date: '2026-12-11', close: 520, isToday: true },
  ];
  assert.equal(isCachedPriceHistoryFresh(stitchedCache, '2026-12-11'), false);
});

test('isCachedPriceHistoryFresh accepts continuous up-to-date cache including normal holiday gaps', () => {
  const continuousCache = [
    { date: '2026-11-05', close: 500 },
    { date: '2026-11-06', close: 502 },
    { date: '2026-11-13', close: 505 }, // 7-day Tihar holiday gap (valid)
    { date: '2026-11-17', close: 508 },
    { date: '2026-11-24', close: 510 },
    { date: '2026-12-02', close: 512 },
    { date: '2026-12-09', close: 515 },
    { date: '2026-12-10', close: 518 },
    { date: '2026-12-11', close: 520 },
  ];
  assert.equal(isCachedPriceHistoryFresh(continuousCache, '2026-12-11'), true);
});
