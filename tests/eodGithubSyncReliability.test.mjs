import test from 'node:test';
import assert from 'node:assert/strict';
import { isScheduledEodDispatchWindow } from '../cloudflare/worker.js';
import { getGitHubMirrorRepos, getGitHubRepo } from '../proxy/utils/cloudFloorsheetVault.mjs';
import { formatNptDateIso, isNepseTradingDay, latestTradingSession, getNptMinutesOfDay } from '../src/utils/nepseCalendar.js';

function resolveSettledTargetDate(now) {
  const today = formatNptDateIso(now);
  const nptMins = getNptMinutesOfDay(now);
  const todayIsTrading = isNepseTradingDay(now);
  return (todayIsTrading && nptMins >= 915) ? today : latestTradingSession(now, true);
}

test('isScheduledEodDispatchWindow fires only in Mon-Fri post-close NPT windows', () => {
  // Friday 2026-12-11 15:20 NPT -> true
  assert.equal(isScheduledEodDispatchWindow(Date.parse('2026-12-11T15:20:00+05:45')), true);
  // Friday 2026-12-11 15:50 NPT -> true
  assert.equal(isScheduledEodDispatchWindow(Date.parse('2026-12-11T15:50:00+05:45')), true);
  // Friday 2026-12-11 16:35 NPT -> true
  assert.equal(isScheduledEodDispatchWindow(Date.parse('2026-12-11T16:35:00+05:45')), true);

  // Friday 2026-12-11 09:35 NPT (morning, pre-open) -> false
  assert.equal(isScheduledEodDispatchWindow(Date.parse('2026-12-11T09:35:00+05:45')), false);
  // Friday 2026-12-11 14:55 NPT (intraday) -> false
  assert.equal(isScheduledEodDispatchWindow(Date.parse('2026-12-11T14:55:00+05:45')), false);
  // Saturday 2026-12-12 15:20 NPT (weekend) -> false
  assert.equal(isScheduledEodDispatchWindow(Date.parse('2026-12-12T15:20:00+05:45')), false);
  // Sunday 2026-12-13 15:20 NPT (weekend under Mon-Fri regime) -> false
  assert.equal(isScheduledEodDispatchWindow(Date.parse('2026-12-13T15:20:00+05:45')), false);
});

test('EOD settled-session guard prevents pre-open morning cron from targeting un-opened day', () => {
  // Delayed Thursday cron running Friday morning 09:38 NPT -> must target 2026-12-10
  const morningFri = new Date('2026-12-11T09:38:00+05:45');
  assert.equal(resolveSettledTargetDate(morningFri), '2026-12-10');

  // Normal Friday post-close 15:20 NPT -> must target 2026-12-11
  const postCloseFri = new Date('2026-12-11T15:20:00+05:45');
  assert.equal(resolveSettledTargetDate(postCloseFri), '2026-12-11');
});

test('getGitHubMirrorRepos parses comma-separated mirrors and deduplicates primary repo', () => {
  const prevRepo = process.env.GITHUB_REPO;
  const prevMirrors = process.env.GITHUB_MIRROR_REPOS;
  try {
    process.env.GITHUB_REPO = 'Grand567/Drabyashree-Nepse-Hub';
    process.env.GITHUB_MIRROR_REPOS = 'Grand567/nepseapp, Grand567/Drabyashree-Nepse-Hub, ';
    assert.equal(getGitHubRepo(), 'Grand567/Drabyashree-Nepse-Hub');
    assert.deepEqual(getGitHubMirrorRepos(), ['Grand567/nepseapp']);

    delete process.env.GITHUB_MIRROR_REPOS;
    assert.deepEqual(getGitHubMirrorRepos(), []);
  } finally {
    if (prevRepo === undefined) delete process.env.GITHUB_REPO;
    else process.env.GITHUB_REPO = prevRepo;
    if (prevMirrors === undefined) delete process.env.GITHUB_MIRROR_REPOS;
    else process.env.GITHUB_MIRROR_REPOS = prevMirrors;
  }
});
