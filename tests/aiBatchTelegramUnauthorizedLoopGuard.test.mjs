// tests/aiBatchTelegramUnauthorizedLoopGuard.test.mjs
import fs from 'fs';
import os from 'os';
import path from 'path';
import { 
  pollIncomingTelegramCommands, 
  sendTelegramMessage, 
  isTelegramTokenInvalid, 
  resetTelegramAuthError,
  saveTelegramConfig 
} from '../proxy/telegramNotifier.mjs';

let pass = 0;
let fail = 0;

const ok = (condition, message) => {
  if (condition) {
    pass++;
    console.log(`  ✓ PASS: ${message}`);
  } else {
    fail++;
    console.error(`  ✗ FAIL: ${message}`);
  }
};

console.log('▶ [SUITE] aiBatchTelegramUnauthorizedLoopGuard.test.mjs\n');

const dummyBadToken = '9999999999:AAFakeTokenForTestOnly9999999999';
const origTgDataDir = process.env.NEPSE_TELEGRAM_DATA_DIR;
const origLive = process.env.TEST_LIVE_TELEGRAM;
const origBotToken = process.env.TELEGRAM_BOT_TOKEN;
const origChatId = process.env.TELEGRAM_CHAT_ID;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-tg-loopguard-'));
process.env.NEPSE_TELEGRAM_DATA_DIR = tmpDir;

try {
  console.log('[TEST 1] Initial Clean State');
  saveTelegramConfig({
    botToken: dummyBadToken,
    chatId: '12345678',
    enabled: true,
    isTestServer: false
  });
  resetTelegramAuthError();
  ok(isTelegramTokenInvalid() === false, 'Notifier starts with isTokenInvalid: false');

  console.log('\n[TEST 2] Single Warning & Token Secrecy Guard');
  const loggedWarnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => {
    loggedWarnings.push(args.join(' '));
    origWarn(...args);
  };

  // Force live call with invalid token & mock 401 from Telegram API to prevent external network flakiness
  process.env.TEST_LIVE_TELEGRAM = 'true';
  process.env.TELEGRAM_BOT_TOKEN = dummyBadToken;
  process.env.TELEGRAM_CHAT_ID = '12345678';

  const origFetch = global.fetch;
  global.fetch = async (url) => {
    if (String(url).includes('api.telegram.org')) {
      return {
        ok: false,
        status: 401,
        json: async () => ({ ok: false, error_code: 401, description: 'Unauthorized: invalid bot token' })
      };
    }
    return origFetch ? origFetch(url) : { ok: false, json: async () => ({}) };
  };

  // First poll with bad token -> will encounter 401 Unauthorized
  await pollIncomingTelegramCommands();

  console.warn = origWarn;
  global.fetch = origFetch;

  ok(isTelegramTokenInvalid() === true, 'isTokenInvalid flagged true after 401 Unauthorized');
  ok(loggedWarnings.length === 1, `Logged exactly one warning on 401 Unauthorized (count: ${loggedWarnings.length})`);
  ok(
    loggedWarnings[0].includes('Telegram Bot Token is invalid or revoked (HTTP 401 Unauthorized)'),
    'Warning message clearly identifies 401 Unauthorized and suspension of retries'
  );
  ok(
    !loggedWarnings[0].includes(dummyBadToken),
    'Strict Security Guard: Secret bot token is NEVER printed in logs or warning'
  );

  console.log('\n[TEST 3] Loop Halting Guard (Zero Additional Requests on Subsequent Polls)');
  let repeatedWarnings = 0;
  console.warn = () => { repeatedWarnings++; };

  // Call pollIncomingTelegramCommands 5 times in rapid succession
  for (let i = 0; i < 5; i++) {
    await pollIncomingTelegramCommands();
  }

  // Call sendTelegramMessage
  const sendRes = await sendTelegramMessage('Test alert during invalid token state');

  console.warn = origWarn;

  ok(repeatedWarnings === 0, 'No repeated warning spam produced during loop calls');
  ok(sendRes.success === false, 'sendTelegramMessage safely failed early without retrying');
  ok(sendRes.reason.includes('HTTP 401 Unauthorized'), 'sendTelegramMessage returned clear suspension reason');

  console.log('\n[TEST 4] Configuration Update & Error State Recovery');
  saveTelegramConfig({ botToken: '123456:NewTokenTest', chatId: '123456', enabled: true, isTestServer: false });
  ok(isTelegramTokenInvalid() === false, 'Updating telegram config resets isTokenInvalid flag to allow clean recovery');

  // Clean up test artifacts and environment
  if (origLive !== undefined) process.env.TEST_LIVE_TELEGRAM = origLive;
  else delete process.env.TEST_LIVE_TELEGRAM;
  if (origBotToken !== undefined) process.env.TELEGRAM_BOT_TOKEN = origBotToken;
  else delete process.env.TELEGRAM_BOT_TOKEN;
  if (origChatId !== undefined) process.env.TELEGRAM_CHAT_ID = origChatId;
  else delete process.env.TELEGRAM_CHAT_ID;
  if (origTgDataDir !== undefined) process.env.NEPSE_TELEGRAM_DATA_DIR = origTgDataDir;
  else delete process.env.NEPSE_TELEGRAM_DATA_DIR;
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}

  console.log(`\n======================================================`);
  console.log(` RESULTS: ${pass} PASSED, ${fail} FAILED`);
  console.log(`======================================================`);

  if (fail > 0) process.exit(1);
} catch (err) {
  if (origTgDataDir !== undefined) process.env.NEPSE_TELEGRAM_DATA_DIR = origTgDataDir;
  else delete process.env.NEPSE_TELEGRAM_DATA_DIR;
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  console.error('Fatal test error:', err);
  process.exit(1);
}
