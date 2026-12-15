// tests/portfolioBellTracking.test.mjs
process.env.SUPPRESS_TEST_ALERTS = 'true';
process.env.NODE_ENV = 'test';

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

test('Portfolio & My Holdings Bell Tracking + Telegram Dispatch Audit', async (t) => {
  await t.test('[1] requirePortfolioAuth verifies Firebase 3-segment ID tokens via Google certs without firebase-admin service account', async () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const { setFirebaseCertsForTest } = await import('../proxy/syncRouter.mjs');
    const { requirePortfolioAuth } = await import('../proxy/middleware/requirePortfolioAuth.mjs');

    const projId = 'drabyashree-nepse-hub-11ef9';
    setFirebaseCertsForTest({ 'test-kid-1': publicKey }, projId);

    const now = Math.floor(Date.now() / 1000);
    const hdr = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-kid-1', typ: 'JWT' })).toString('base64url');
    const pay = Buffer.from(JSON.stringify({
      aud: projId,
      iss: `https://securetoken.googleapis.com/${projId}`,
      sub: 'fb_uid_test_123',
      email: 'investor@example.com',
      email_verified: true,
      iat: now - 10,
      exp: now + 3600,
    })).toString('base64url');
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${hdr}.${pay}`);
    const sig = signer.sign(privateKey, 'base64url');
    const jwtToken = `${hdr}.${pay}.${sig}`;

    try {
      const req = {
        ip: '198.51.100.42',
        hostname: 'drabyashree-nepse-cdn.shreeksuwal.workers.dev',
        headers: { authorization: `Bearer ${jwtToken}` },
      };
      const res = {
        statusCode: 200,
        body: null,
        status(c) { this.statusCode = c; return this; },
        json(d) { this.body = d; return this; },
      };
      let nextCalled = false;
      await new Promise((resolve) => {
        requirePortfolioAuth(req, {
          status(c) { res.statusCode = c; return this; },
          json(d) { res.body = d; resolve(); return this; },
        }, () => {
          nextCalled = true;
          resolve();
        });
      });

      assert.strictEqual(nextCalled, true, `Valid Firebase ID token must pass requirePortfolioAuth without firebase-admin (got status ${res.statusCode}: ${JSON.stringify(res.body)})`);
      assert.strictEqual(req.portfolioOwnerId, 'fb_uid_test_123');
    } finally {
      setFirebaseCertsForTest(null);
    }
  });

  await t.test('[2] proxy/server.mjs awaits sendTelegramMessage and returns honest telegramSent status on /api/portfolio/* routes', () => {
    const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'proxy', 'server.mjs'), 'utf8');
    const routeStart = serverSrc.indexOf("app.post('/api/portfolio/track-holding'");
    const routeEnd = serverSrc.indexOf("app.post('/api/telegram/test-exit-alert'");
    assert.ok(routeStart > 0 && routeEnd > routeStart, 'Portfolio tracking routes must exist in proxy/server.mjs');
    const slice = serverSrc.slice(routeStart, routeEnd);
    assert.ok(slice.includes('telegramSent'), 'Portfolio track/untrack/sync endpoints must return telegramSent status');
    assert.ok(slice.includes('await sendTelegramMessage'), 'Portfolio track/untrack/sync endpoints must await sendTelegramMessage rather than fire-and-forget');
  });

  await t.test('[3] Shared portfolioTrackingApi handles 401/403 errors visibly and surfaces Telegram delivery status', async () => {
    const apiPath = path.join(ROOT_DIR, 'src', 'utils', 'portfolioTrackingApi.js');
    assert.strictEqual(fs.existsSync(apiPath), true, 'src/utils/portfolioTrackingApi.js shared helper must exist');
    const api = await import('../src/utils/portfolioTrackingApi.js');

    const origFetch = global.fetch;
    try {
      global.fetch = async () => ({
        ok: false,
        status: 401,
        json: async () => ({ success: false, error: 'Unauthorized: Access to personal portfolio holdings requires valid authentication credentials.' }),
      });

      const unauthRes = await api.toggleHoldingTelegramTracking({
        holding: { symbol: 'NABIL', wacc: 500, currentPrice: 520, units: 100 },
        isCurrentlyTracked: false,
        proxyBase: 'http://localhost:5000',
        authHeaders: {},
      });
      assert.strictEqual(unauthRes.ok, false);
      assert.strictEqual(unauthRes.authError, true, '401/403 must set authError: true for UI prompt');
      assert.ok(unauthRes.message && /key|sign in|unauthorized/i.test(unauthRes.message), 'Must surface clear user-readable auth error message');

      global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          telegramSent: false,
          telegramError: 'Telegram Bot Token is invalid',
          item: { symbol: 'NABIL', stopLoss: 475 },
        }),
      });
      const warnRes = await api.toggleHoldingTelegramTracking({
        holding: { symbol: 'NABIL', wacc: 500, currentPrice: 520, units: 100 },
        isCurrentlyTracked: false,
        proxyBase: 'http://localhost:5000',
        authHeaders: { 'x-portfolio-key': 'test' },
      });
      assert.strictEqual(warnRes.ok, true);
      assert.strictEqual(warnRes.telegramSent, false);
      assert.ok(warnRes.message.includes('NABIL') && /telegram/i.test(warnRes.message), 'Must warn user honestly when Exit Guard armed in app but Telegram failed');
    } finally {
      global.fetch = origFetch;
    }
  });

  await t.test('[4] Portfolio.jsx shows viewport floating toast + card SL feedback + re-fetches on userId, and PortfolioAnalytics.jsx includes Bell button', () => {
    const portfolioSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'components', 'Portfolio.jsx'), 'utf8');
    const analyticsSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'views', 'PortfolioAnalytics.jsx'), 'utf8');

    assert.ok(portfolioSrc.includes('portfolioTrackingApi'), 'Portfolio.jsx must use shared portfolioTrackingApi');
    assert.ok(portfolioSrc.includes('position: \'fixed\'') || portfolioSrc.includes('position: "fixed"'), 'Portfolio.jsx must render a fixed viewport toast so scrolled-down holding clicks always show visible status');
    assert.ok(!portfolioSrc.includes("console.warn('Error toggling Telegram tracking:', err.message);\n    }"), 'handleToggleStockTelegram must not silently swallow errors without updating UI state');
    assert.ok(analyticsSrc.includes('portfolioTrackingApi') && analyticsSrc.includes('Bell'), 'PortfolioAnalytics.jsx (My Stock Holdings) must also expose working Bell tracking toggle');
  });
});
