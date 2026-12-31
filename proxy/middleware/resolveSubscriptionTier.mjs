import crypto from 'crypto';
import { isLoopbackRequest } from '../utils/corsConfig.mjs';
import { getServerLicenseStatus } from '../utils/licenseServerEngine.mjs';

/**
 * Authoritative server-side subscription tier resolver for Pro-gated signal routes.
 * Never trusts client-supplied `isPro` flags. Resolves `req.subscriptionTier` ('pro' | 'free')
 * and `req.isPro` (boolean) strictly from:
 *   1. Valid admin / cron / internal API key (constant-time comparison)
 *   2. Server-verified device license (`x-device-id` -> `getServerLicenseStatus`)
 *   3. Localhost dev loopback (only when NODE_ENV !== 'production' and not strictly enforced,
 *      unless caller passes `x-simulate-tier: free` for testing)
 *
 * Always marks responses `private, no-store` with `Vary: x-device-id, Authorization, x-admin-key`
 * so CDN/proxy caches can never leak Pro payloads to Free clients.
 */
export function resolveSubscriptionTier(req, res, next) {
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.setHeader('Vary', 'x-device-id, Authorization, x-admin-key, x-cron-secret');

  const finalize = (isPro, source) => {
    req.isPro = Boolean(isPro);
    req.subscriptionTier = req.isPro ? 'pro' : 'free';
    req.subscriptionSource = source;
    res.setHeader('X-Drabyashree-Tier', req.subscriptionTier);
    return next();
  };

  // 1. Check server-configured admin / internal secrets in constant time
  const configuredSecrets = [
    process.env.ADMIN_API_KEY,
    process.env.INTERNAL_CRON_SECRET,
    process.env.CRON_SECRET,
    process.env.PROXY_ADMIN_SECRET,
  ].filter((s) => Boolean(s && String(s).trim())).map((s) => String(s).trim());

  const authHeader = req.headers?.['authorization'];
  const bearerToken =
    typeof authHeader === 'string' && /^Bearer\s+/i.test(authHeader)
      ? authHeader.replace(/^Bearer\s+/i, '').trim()
      : null;

  const providedSecret =
    req.headers?.['x-admin-key'] ||
    req.headers?.['x-cron-secret'] ||
    bearerToken;

  if (providedSecret && configuredSecrets.length > 0) {
    const providedBuf = Buffer.from(String(providedSecret));
    for (const secret of configuredSecrets) {
      const secretBuf = Buffer.from(String(secret));
      if (providedBuf.length === secretBuf.length && crypto.timingSafeEqual(providedBuf, secretBuf)) {
        return finalize(true, 'admin_secret');
      }
    }
  }

  // 2. Check authoritative server-side device license store (`x-device-id`)
  const rawDeviceId = String(req.headers?.['x-device-id'] || '').trim();
  if (rawDeviceId) {
    try {
      const status = getServerLicenseStatus(rawDeviceId);
      if (status && status.isPro === true) {
        return finalize(true, 'license_key');
      }
    } catch (_) {
      // Fail closed to free tier on license store read error
    }
  }

  // 3. Localhost dev convenience (never active in production or under ENFORCE_STRICT_PRO_GATING)
  const simulateFree = String(req.headers?.['x-simulate-tier'] || '').toLowerCase() === 'free';
  const allowLocalhostDev =
    !simulateFree &&
    isLoopbackRequest(req) &&
    process.env.NODE_ENV !== 'production' &&
    !process.env.ENFORCE_STRICT_PRO_GATING;

  if (allowLocalhostDev) {
    return finalize(true, 'local_dev');
  }

  // 4. Fail closed: unauthenticated / free / expired clients get 'free'
  return finalize(false, 'free');
}

export default resolveSubscriptionTier;
