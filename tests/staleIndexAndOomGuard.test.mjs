import test from 'node:test';
import assert from 'node:assert/strict';

import { isStaleMiddayIndexSnapshot, extractIndexSnapshotDate } from '../proxy/utils/indexFreshness.mjs';

test('isStaleMiddayIndexSnapshot rejects prior-day closing index snapshot when queried for today', () => {
  const priorDayClosing = {
    nepse: { value: 2616.64, change: -11.53, pChange: -0.43, prevClose: 2628.18 },
    asOfDate: '2026-11-30',
    isClosing: true,
    timestamp: Date.parse('2026-11-30T09:33:51.000Z'),
  };

  assert.equal(
    isStaleMiddayIndexSnapshot(priorDayClosing, '2026-12-03', {
      now: new Date('2026-12-03T09:35:00.000Z'),
      marketStatus: { isOpen: false, isPreOpen: false },
    }),
    true
  );
});

test('isStaleMiddayIndexSnapshot rejects snapshot with missing asOfDate or mismatched timestamp date', () => {
  assert.equal(
    isStaleMiddayIndexSnapshot({ nepse: { value: 2616.64 }, isClosing: true }, '2026-12-03'),
    true
  );

  assert.equal(
    isStaleMiddayIndexSnapshot({
      nepse: { value: 2616.64 },
      asOfDate: '2026-12-03',
      isClosing: true,
      timestamp: Date.parse('2026-11-30T09:33:51.000Z'),
    }, '2026-12-03'),
    true
  );
});

test('isStaleMiddayIndexSnapshot rejects midday snapshot after market close and accepts valid post-close snapshot', () => {
  const postCloseNow = new Date('2026-12-03T09:35:00.000Z'); // 15:20 NPT
  const middaySnap = {
    nepse: { value: 2621.13 },
    asOfDate: '2026-12-03',
    isClosing: false,
    timestamp: Date.parse('2026-12-03T08:15:00.000Z'), // 14:00 NPT
  };
  assert.equal(
    isStaleMiddayIndexSnapshot(middaySnap, '2026-12-03', {
      now: postCloseNow,
      marketStatus: { isOpen: false, isPreOpen: false },
    }),
    true
  );

  const validCloseSnap = {
    nepse: { value: 2624.94 },
    asOfDate: '2026-12-03',
    isClosing: true,
    timestamp: Date.parse('2026-12-03T09:20:00.000Z'), // 15:05 NPT
  };
  assert.equal(
    isStaleMiddayIndexSnapshot(validCloseSnap, '2026-12-03', {
      now: postCloseNow,
      marketStatus: { isOpen: false, isPreOpen: false },
    }),
    false
  );
});

test('extractIndexSnapshotDate reads generatedTime date from NEPSE index rows', () => {
  assert.equal(
    extractIndexSnapshotDate([{ index: 'NEPSE Index', generatedTime: '2026-11-30T15:18:51.19' }]),
    '2026-11-30'
  );
  assert.equal(extractIndexSnapshotDate([]), null);
});
