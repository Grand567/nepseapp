// tests/testTelegramConfigResilience.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('Telegram Config Loading & Fallback Resilience', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepse-tg-resilience-'));
  const origTgDataDir = process.env.NEPSE_TELEGRAM_DATA_DIR;
  const origChatId = process.env.TELEGRAM_CHAT_ID;
  const origIsTest = process.env.TELEGRAM_IS_TEST_SERVER;
  process.env.NEPSE_TELEGRAM_DATA_DIR = tmpDir;

  const { getTelegramStatus, saveTelegramConfig } = await import('../proxy/telegramNotifier.mjs');

  t.after(() => {
    if (origChatId !== undefined) process.env.TELEGRAM_CHAT_ID = origChatId;
    else delete process.env.TELEGRAM_CHAT_ID;

    if (origIsTest !== undefined) process.env.TELEGRAM_IS_TEST_SERVER = origIsTest;
    else delete process.env.TELEGRAM_IS_TEST_SERVER;

    if (origTgDataDir !== undefined) process.env.NEPSE_TELEGRAM_DATA_DIR = origTgDataDir;
    else delete process.env.NEPSE_TELEGRAM_DATA_DIR;

    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  });

  await t.test('1. Fallback to process.env.TELEGRAM_CHAT_ID when fileConfig.chatId is empty string', async () => {
    process.env.TELEGRAM_CHAT_ID = '999888777';
    saveTelegramConfig({ botToken: '123456789:TEST_FAKE_TOKEN_RESILIENCE_ONLY', chatId: '', enabled: true, isTestServer: false });

    const internalStatus = await getTelegramStatus({ includeChatId: true });
    assert.strictEqual(internalStatus.chatId, '999888777', 'chatId must fall back to process.env.TELEGRAM_CHAT_ID when fileConfig.chatId is empty string');
    assert.strictEqual(internalStatus.hasChatId, true, 'hasChatId must be true when env fallback provides valid chatId');

    const publicStatus = await getTelegramStatus();
    assert.strictEqual(publicStatus.chatId, undefined, 'default public status must not expose raw chatId');
    assert.ok(publicStatus.maskedChatId && publicStatus.maskedChatId.includes('*'), 'default public status must expose maskedChatId');
  });

  await t.test('2. Recognize TELEGRAM_IS_TEST_SERVER environment flag', async () => {
    process.env.TELEGRAM_IS_TEST_SERVER = 'true';
    saveTelegramConfig({ isTestServer: undefined });

    const status = await getTelegramStatus();
    assert.strictEqual(status.isTestServer, true, 'isTestServer must recognize TELEGRAM_IS_TEST_SERVER=true in env');
  });
});
