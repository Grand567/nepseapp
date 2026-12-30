// tests/licenseR2Persistence.test.mjs
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drab-lic-r2-'));
process.env.NEPSE_DATA_DIR = tmpDir;
process.env.NODE_ENV = 'test';

const {
  generateServerLicenseKey,
  redeemServerLicenseKey,
  getServerLicenseStatus,
  hydrateProLicensesFromR2,
} = await import('../proxy/utils/licenseServerEngine.mjs');

after(() => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
});

describe('licenseServerEngine R2 persistence & boot hydration', () => {
  it('hydrates active entitlements and burned serials from R2 onto an empty Render disk', async () => {
    const devId = 'DS-ABCD-2345';
    const key = generateServerLicenseKey({ deviceId: devId, planDuration: '1m', nonce: 'WXYZ' });
    const futureExpiry = Date.now() + 30 * 86400000;

    // Simulate empty disk before hydration
    assert.equal(getServerLicenseStatus(devId).isPro, false);

    const res = await hydrateProLicensesFromR2({
      downloadFn: async () => ({
        success: true,
        data: {
          burnedSerials: ['ABCD2345-WXYZ'],
          entitlements: {
            ABCD2345: {
              isPro: true,
              tier: 'pro',
              planDuration: '1m',
              subscribedAt: Date.now() - 86400000,
              expiresAt: futureExpiry,
              source: 'license_key',
              voucherCode: 'ABCD2345-WXYZ',
              deviceId: devId,
            },
          },
        },
      }),
    });

    assert.equal(res.hydrated, true);
    assert.equal(res.entitlementsCount, 1);
    assert.equal(res.burnedCount, 1);

    const status = getServerLicenseStatus(devId);
    assert.equal(status.isPro, true);
    assert.equal(status.tier, 'pro');

    // Replay of hydrated burned serial must still be blocked
    const replay = redeemServerLicenseKey(key, devId);
    assert.equal(replay.success, false);
    assert.equal(replay.code, 'ALREADY_REDEEMED');
  });

  it('merges remote and local entitlements keeping later expiry and union of burned serials', async () => {
    const devLocal = 'DS-LMNP-6789';
    const keyLocal = generateServerLicenseKey({ deviceId: devLocal, planDuration: '3m', nonce: 'QWER' });
    const redeemed = redeemServerLicenseKey(keyLocal, devLocal);
    assert.equal(redeemed.success, true);

    const shorterExpiry = Date.now() + 5 * 86400000;
    const res = await hydrateProLicensesFromR2({
      downloadFn: async () => ({
        success: true,
        data: {
          burnedSerials: ['OTHER123-AAAA'],
          entitlements: {
            LMNP6789: {
              isPro: true,
              tier: 'pro',
              planDuration: '1m',
              subscribedAt: Date.now(),
              expiresAt: shorterExpiry,
              source: 'license_key',
              voucherCode: 'LMNP6789-OLD1',
              deviceId: devLocal,
            },
          },
        },
      }),
    });

    assert.equal(res.hydrated, true);
    assert.ok(res.burnedCount >= 3); // ABCD2345-WXYZ, LMNP6789-QWER, OTHER123-AAAA
    const merged = getServerLicenseStatus(devLocal);
    assert.equal(merged.isPro, true);
    assert.ok(merged.expiresAt > shorterExpiry + 30 * 86400000, 'Expected local 3m expiry to win over shorter remote expiry');
  });

  it('fails gracefully when R2 download throws during boot', async () => {
    const res = await hydrateProLicensesFromR2({
      downloadFn: async () => {
        throw new Error('R2 timeout');
      },
    });
    assert.equal(res.hydrated, false);
    assert.ok(res.entitlementsCount >= 2);
  });
});
