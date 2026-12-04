/**
 * Shared backend invariants for session date truth, broker ID sanitization,
 * persistent SQLite bootstrap safety, and cold-boot cache guards.
 */

export function getNptDateIso(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' });
}

export function parseValidBrokerId(val) {
  if (typeof val === 'number') {
    return Number.isFinite(val) && val > 0 ? Math.round(val) : 0;
  }
  const str = String(val ?? '').trim();
  if (!str || !/\d/.test(str)) return 0;
  // Reject values containing non-digit mask tokens like "***" or "--"
  if (/[^0-9]/.test(str)) return 0;
  const parsed = parseInt(str, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function shouldRestoreBootstrapGz({
  existingDbSize = 0,
  existingLatestDate = null,
  seedLatestDate = null,
  appliedStamp = '',
  targetGzSig = '',
  hasPersistentDisk = false,
} = {}) {
  if (existingDbSize < 100_000) return true;
  if (hasPersistentDisk && existingLatestDate && seedLatestDate && existingLatestDate >= seedLatestDate) {
    return false;
  }
  if (!appliedStamp || appliedStamp !== targetGzSig) return true;
  return false;
}

export function shouldSeedBootPriceCache({
  fallbackTradeDate = '',
  currentSessionDate = '',
  isMarketOpenNow = false,
} = {}) {
  const fb = String(fallbackTradeDate || '').slice(0, 10);
  const cur = String(currentSessionDate || '').slice(0, 10);
  if (!fb) return false;
  if (isMarketOpenNow && cur && fb < cur) return false;
  return true;
}
