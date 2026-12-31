// proxy/utils/licenseServerEngine.mjs
// Server-side cryptographic Pro License Key Engine (HMAC-SHA256 + Single-Use Burn Ledger).

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { uploadSystemJsonToR2, downloadSystemJsonFromR2 } from './cloudFloorsheetVault.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const R2_LICENSES_KEY = 'system/pro_licenses.json';

const cachedSecretsByDir = new Map();

function resolveDataDir() {
  if (process.env.NEPSE_DATA_DIR && fs.existsSync(process.env.NEPSE_DATA_DIR)) {
    return process.env.NEPSE_DATA_DIR;
  }
  return path.resolve(__dirname, '..', 'data');
}

function getLicenseStoreFile() {
  return path.join(resolveDataDir(), 'pro_licenses.json');
}

function getLicenseSecret() {
  const envSecret =
    process.env.PRO_LICENSE_SECRET ||
    process.env.ADMIN_API_KEY ||
    process.env.PROXY_ADMIN_SECRET;
  if (envSecret && String(envSecret).trim()) {
    return String(envSecret).trim();
  }

  throw new Error('License secret is not configured. Set PRO_LICENSE_SECRET, ADMIN_API_KEY, or PROXY_ADMIN_SECRET.');
}

function loadStore() {
  const file = getLicenseStoreFile();
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return {
        burnedSerials: Array.isArray(parsed?.burnedSerials) ? parsed.burnedSerials : [],
        entitlements: (parsed?.entitlements && typeof parsed.entitlements === 'object') ? parsed.entitlements : {}
      };
    }
  } catch (_) {}
  return { burnedSerials: [], entitlements: {} };
}

function saveStore(store, { skipR2Sync = false } = {}) {
  const dataDir = resolveDataDir();
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  const file = getLicenseStoreFile();
  const tmpFile = `${file}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmpFile, file);

  if (!skipR2Sync) {
    syncLicensesToR2Async(store);
  }
}

function shouldSyncToR2() {
  if (process.env.NEPSE_DATA_DIR) return false; // Never pollute prod R2 during isolated tests/custom data dirs
  if (process.env.NODE_ENV === 'test' || process.env.SUPPRESS_TEST_ALERTS === 'true') return false;
  return true;
}

function syncLicensesToR2Async(store) {
  if (!shouldSyncToR2()) return;
  try {
    uploadSystemJsonToR2(R2_LICENSES_KEY, {
      updatedAt: new Date().toISOString(),
      burnedSerials: Array.isArray(store?.burnedSerials) ? store.burnedSerials : [],
      entitlements: (store?.entitlements && typeof store.entitlements === 'object') ? store.entitlements : {},
    }).catch(() => {});
  } catch (_) {}
}

/**
 * Hydrates local pro_licenses.json from Cloudflare R2 (`system/pro_licenses.json`)
 * so server-verified Pro entitlements and single-use burned serials survive
 * Render Free container restarts and redeploys.
 */
export async function hydrateProLicensesFromR2({
  downloadFn = downloadSystemJsonFromR2,
  uploadFn = uploadSystemJsonToR2,
  skipR2 = false,
} = {}) {
  if (skipR2) {
    const local = loadStore();
    return { hydrated: false, burnedCount: local.burnedSerials.length, entitlementsCount: Object.keys(local.entitlements).length };
  }
  try {
    const res = await downloadFn(R2_LICENSES_KEY);
    const local = loadStore();
    if (!res?.success || !res?.data || typeof res.data !== 'object') {
      // Seed R2 if remote doesn't exist yet and local already has entitlements/burned serials
      if ((local.burnedSerials.length > 0 || Object.keys(local.entitlements).length > 0) && shouldSyncToR2()) {
        try {
          await uploadFn(R2_LICENSES_KEY, {
            updatedAt: new Date().toISOString(),
            burnedSerials: local.burnedSerials,
            entitlements: local.entitlements,
          });
        } catch (_) {}
      }
      return { hydrated: false, burnedCount: local.burnedSerials.length, entitlementsCount: Object.keys(local.entitlements).length };
    }

    const remoteBurned = Array.isArray(res.data.burnedSerials) ? res.data.burnedSerials : [];
    const remoteEnts = (res.data.entitlements && typeof res.data.entitlements === 'object') ? res.data.entitlements : {};

    const mergedBurned = Array.from(new Set([...remoteBurned, ...local.burnedSerials]));
    const mergedEnts = { ...remoteEnts };
    for (const [devId, localEnt] of Object.entries(local.entitlements || {})) {
      if (!localEnt || typeof localEnt !== 'object') continue;
      const remoteEnt = mergedEnts[devId];
      if (!remoteEnt || Number(localEnt.expiresAt || 0) > Number(remoteEnt.expiresAt || 0)) {
        mergedEnts[devId] = localEnt;
      }
    }

    const merged = { burnedSerials: mergedBurned, entitlements: mergedEnts };
    saveStore(merged, { skipR2Sync: true });
    console.log(`[LicenseServer] Hydrated ${Object.keys(mergedEnts).length} entitlement(s) and ${mergedBurned.length} burned serial(s) from R2 vault.`);
    return {
      hydrated: true,
      burnedCount: mergedBurned.length,
      entitlementsCount: Object.keys(mergedEnts).length,
    };
  } catch (_) {
    const local = loadStore();
    return { hydrated: false, burnedCount: local.burnedSerials.length, entitlementsCount: Object.keys(local.entitlements).length };
  }
}

export function cleanDeviceId(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^DS/, '').slice(0, 8);
}

export function formatDeviceId(clean) {
  const c = cleanDeviceId(clean);
  if (c.length < 8) return `DS-${c}`;
  return `DS-${c.slice(0, 4)}-${c.slice(4, 8)}`;
}

export function mapPlanToDays(planStr) {
  const norm = String(planStr || '1M').trim().toUpperCase();
  const MAP = {
    '1M': 30,
    '2M': 60,
    '3M': 90,
    '6M': 180,
    '12M': 365,
    '1Y': 365
  };
  if (MAP[norm]) return MAP[norm];
  const match = norm.match(/^(\d+)\s*(M|D|Y)?$/i);
  if (match) {
    const val = parseInt(match[1], 10);
    const unit = (match[2] || 'M').toUpperCase();
    if (val <= 0 || val > 60) return 30;
    if (unit === 'M') return val * 30;
    if (unit === 'D') return val;
    if (unit === 'Y') return val * 365;
  }
  return 30;
}

export function parseLicenseKey(rawKey) {
  if (!rawKey || typeof rawKey !== 'string') return null;
  let clean = rawKey.trim().toUpperCase().replace(/\s+/g, '');

  // Auto-normalize if user omitted DS<PLAN>- prefix (e.g. "L66L-AJST-QCVM-120FFD42" -> "DS12M-...")
  const fourPartPattern = /^([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4,16})$/;
  if (fourPartPattern.test(clean)) {
    // Check if matching with 12M or 1M signature
    const parts = clean.match(fourPartPattern);
    const targetClean = `${parts[1]}${parts[2]}`;
    const nonce = parts[3];
    const mac = parts[4];
    const candidatePlans = ['12M', '1M', '3M', '6M', '2M', 'VIP'];
    let matchedPlan = '12M';
    try {
      for (const cp of candidatePlans) {
        if (computeKeySignature(targetClean, cp, nonce) === mac) {
          matchedPlan = cp;
          break;
        }
      }
    } catch (_) {
      return null;
    }
    clean = `DS${matchedPlan}-${clean}`;
  } else if (/^DS-([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4,16})$/.test(clean)) {
    const rawWithoutDs = clean.replace(/^DS-/, '');
    const parts = rawWithoutDs.match(fourPartPattern);
    const targetClean = `${parts[1]}${parts[2]}`;
    const nonce = parts[3];
    const mac = parts[4];
    const candidatePlans = ['12M', '1M', '3M', '6M', '2M', 'VIP'];
    let matchedPlan = '12M';
    try {
      for (const cp of candidatePlans) {
        if (computeKeySignature(targetClean, cp, nonce) === mac) {
          matchedPlan = cp;
          break;
        }
      }
    } catch (_) {
      return null;
    }
    clean = `DS${matchedPlan}-${rawWithoutDs}`;
  }

  const regex = /^DS([0-9]+[MDY]?)-([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4,16})$/;
  const match = clean.match(regex);
  if (!match) return null;

  const planStr = match[1];
  const devChunk1 = match[2];
  const devChunk2 = match[3];
  const nonce = match[4];
  const checksum = match[5];
  const targetDeviceIdClean = `${devChunk1}${devChunk2}`;
  const targetDeviceIdFormatted = `DS-${devChunk1}-${devChunk2}`;

  return {
    rawKey: clean,
    planStr,
    planDuration: planStr.toLowerCase(),
    days: mapPlanToDays(planStr),
    targetDeviceIdClean,
    targetDeviceIdFormatted,
    nonce,
    checksum,
    serialId: `${targetDeviceIdClean}-${nonce}`
  };
}

function computeKeySignature(targetDeviceIdClean, planStr, nonce) {
  const payload = `${targetDeviceIdClean}#${planStr}#${nonce}`;
  return crypto
    .createHmac('sha256', getLicenseSecret())
    .update(payload)
    .digest('hex')
    .toUpperCase()
    .slice(0, 8);
}

/**
 * Generates an HMAC-SHA256 signed, single-use, device-bound license key on the server.
 */
export function generateServerLicenseKey({ deviceId, planDuration = '1m', nonce = null } = {}) {
  const cleanId = cleanDeviceId(deviceId);
  if (cleanId.length !== 8) {
    throw new Error(`Invalid device ID: must contain 8 alphanumeric characters. Received "${deviceId}"`);
  }

  const cleanPlan = String(planDuration || '1m').trim().toUpperCase().replace(/[^0-9MYD]/g, '') || '1M';
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let cleanNonce = '';
  if (nonce && typeof nonce === 'string' && /^[A-Z0-9]{4,}$/i.test(nonce.trim())) {
    cleanNonce = nonce.trim().toUpperCase().slice(0, 4);
  } else {
    const rnd = crypto.randomBytes(4);
    for (let i = 0; i < 4; i++) {
      cleanNonce += chars.charAt(rnd[i] % chars.length);
    }
  }

  const mac = computeKeySignature(cleanId, cleanPlan, cleanNonce);
  return `DS${cleanPlan}-${cleanId.slice(0, 4)}-${cleanId.slice(4, 8)}-${cleanNonce}-${mac}`;
}

export function buildFreeSubscription() {
  return {
    isPro: false,
    tier: 'free',
    planDuration: null,
    subscribedAt: null,
    expiresAt: 0,
    source: 'free',
    voucherCode: null
  };
}

/**
 * Verifies, burns, and activates a license key for a device on the server.
 */
export function redeemServerLicenseKey(rawKey, currentDeviceId) {
  const thisDevice = cleanDeviceId(currentDeviceId);
  if (thisDevice.length !== 8) {
    return {
      success: false,
      code: 'INVALID_DEVICE_ID',
      message: 'Valid 8-character Device License ID is required.'
    };
  }

  const parsed = parseLicenseKey(rawKey);
  if (!parsed) {
    return {
      success: false,
      code: 'INVALID_FORMAT',
      message: 'Invalid license key format. Expected DS<PLAN>-XXXX-YYYY-ZZZZ-SIGNATURE.'
    };
  }

  if (parsed.targetDeviceIdClean !== thisDevice) {
    return {
      success: false,
      code: 'DEVICE_MISMATCH',
      message: `Device mismatch: this key is bound to ${parsed.targetDeviceIdFormatted} and cannot be used on ${formatDeviceId(thisDevice)}.`
    };
  }

  let expectedMac;
  try {
    expectedMac = computeKeySignature(parsed.targetDeviceIdClean, parsed.planStr, parsed.nonce);
  } catch (err) {
    return {
      success: false,
      code: 'LICENSE_SECRET_UNCONFIGURED',
      message: err?.message || 'Server license signing secret is not configured.'
    };
  }
  const expBuf = Buffer.from(expectedMac, 'utf8');
  const actBuf = Buffer.from(parsed.checksum, 'utf8');
  if (expBuf.length !== actBuf.length || !crypto.timingSafeEqual(expBuf, actBuf)) {
    return {
      success: false,
      code: 'INVALID_SIGNATURE',
      message: 'Invalid license key signature.'
    };
  }

  const store = loadStore();
  const burned = new Set(store.burnedSerials || []);
  if (burned.has(parsed.serialId) || burned.has(parsed.rawKey)) {
    return {
      success: false,
      code: 'ALREADY_REDEEMED',
      message: 'This single-use license key has already been redeemed.'
    };
  }

  const now = Date.now();
  const existing = store.entitlements?.[thisDevice];
  const baseTime = (existing && existing.isPro && Number(existing.expiresAt) > now)
    ? Number(existing.expiresAt)
    : now;
  const expiresAt = baseTime + parsed.days * 24 * 60 * 60 * 1000;

  const subscription = {
    isPro: true,
    tier: 'pro',
    planDuration: parsed.planDuration,
    subscribedAt: (existing && existing.isPro && Number(existing.expiresAt) > now && existing.subscribedAt) ? existing.subscribedAt : now,
    expiresAt,
    source: 'license_key',
    voucherCode: parsed.serialId,
    deviceId: formatDeviceId(thisDevice)
  };

  store.burnedSerials = [...burned, parsed.serialId];
  store.entitlements[thisDevice] = subscription;
  saveStore(store);

  return {
    success: true,
    duration: parsed.planDuration,
    days: parsed.days,
    subscription,
    message: `Unlocked ${parsed.planStr} Pro access (${parsed.days} days) for ${formatDeviceId(thisDevice)}.`
  };
}

/**
 * Returns authoritative server-side subscription state for a device.
 */
export function getServerLicenseStatus(currentDeviceId) {
  const thisDevice = cleanDeviceId(currentDeviceId);
  if (thisDevice.length !== 8) {
    return buildFreeSubscription();
  }
  const store = loadStore();
  const ent = store.entitlements?.[thisDevice];
  if (!ent || !ent.isPro || Number(ent.expiresAt || 0) <= Date.now()) {
    return buildFreeSubscription();
  }
  return {
    isPro: true,
    tier: 'pro',
    planDuration: ent.planDuration || '1m',
    subscribedAt: ent.subscribedAt || Date.now(),
    expiresAt: Number(ent.expiresAt),
    source: 'license_key',
    voucherCode: ent.voucherCode || null,
    deviceId: formatDeviceId(thisDevice)
  };
}

export function revokeServerLicenseStatus(currentDeviceId) {
  const thisDevice = cleanDeviceId(currentDeviceId);
  if (thisDevice.length !== 8) {
    return buildFreeSubscription();
  }
  const store = loadStore();
  if (store.entitlements && store.entitlements[thisDevice]) {
    delete store.entitlements[thisDevice];
    saveStore(store);
  }
  return buildFreeSubscription();
}
