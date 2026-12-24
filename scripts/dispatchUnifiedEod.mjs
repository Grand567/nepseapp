import path from 'path';
import { fileURLToPath } from 'url';
import { db } from '../proxy/db/ledgerStore.js';
import { getTelegramStatus } from '../proxy/telegramNotifier.mjs';
import {
  dispatchUnifiedEodStrategy,
  hasUnifiedEodDispatchedForDate,
} from '../proxy/utils/unifiedEodStrategy.mjs';
import {
  hasTelegramWindowDispatchedInDb,
  markTelegramWindowDispatchedInDb,
} from '../proxy/db.mjs';

export async function runUnifiedEodDispatchCli({
  targetDate = null,
  force = false,
  dryRun = false,
} = {}) {
  const cleanDate = targetDate ? String(targetDate).slice(0, 10) : null;

  if (!dryRun && !force && cleanDate) {
    if (hasUnifiedEodDispatchedForDate(cleanDate)) {
      console.log(`[UnifiedEodCLI] Already dispatched locally for ${cleanDate}. Skipping.`);
      return { success: true, dispatched: false, skipped: true, reason: 'already_dispatched', sessionDate: cleanDate };
    }
    if (await hasTelegramWindowDispatchedInDb(`unified_eod:${cleanDate}`)) {
      console.log(`[UnifiedEodCLI] Already dispatched in DB for ${cleanDate}. Skipping.`);
      return { success: true, dispatched: false, skipped: true, reason: 'already_dispatched_db', sessionDate: cleanDate };
    }
  }

  if (!dryRun) {
    const tgStatus = getTelegramStatus();
    if (!tgStatus?.isConfigured) {
      console.warn('[UnifiedEodCLI] Telegram credentials not configured in environment; skipping EOD Telegram dispatch.');
      return { success: true, dispatched: false, skipped: true, reason: 'telegram_not_configured', sessionDate: cleanDate };
    }
  }

  // BUG-TG2: Refuse to dispatch a stale SQLite session when a newer targetDate was explicitly requested
  if (!dryRun && !force && cleanDate && db) {
    try {
      const row = db.prepare(`SELECT MAX(trade_date) as dt FROM daily_stock_summary WHERE COALESCE(is_quarantined, 0) = 0`).get();
      const maxDbDate = row?.dt ? String(row.dt).slice(0, 10) : '';
      if (!maxDbDate || maxDbDate < cleanDate) {
        console.warn(`[UnifiedEodCLI] SQLite max trade_date (${maxDbDate || 'empty'}) lags targetDate (${cleanDate}) — refusing stale dispatch.`);
        return { success: false, dispatched: false, skipped: true, reason: 'stale_sqlite_session', sessionDate: maxDbDate || cleanDate };
      }
    } catch (_) {}
  }

  const res = await dispatchUnifiedEodStrategy({
    db,
    targetDate: cleanDate,
    dryRun,
    force,
  });

  if (res?.dispatched && !dryRun && res?.sessionDate) {
    await markTelegramWindowDispatchedInDb(`unified_eod:${res.sessionDate}`, {
      windowType: 'unified_eod',
      sessionDate: res.sessionDate,
      meta: { picksCount: res.picksCount || 0, source: 'github-actions' },
    });
  }

  return {
    success: true,
    dryRun: Boolean(dryRun),
    dispatched: Boolean(res?.dispatched),
    sessionDate: res?.sessionDate || cleanDate,
    picksCount: res?.picksCount ?? res?.selection?.picks?.length ?? 0,
    reason: res?.reason || null,
  };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const args = process.argv.slice(2);
  let targetDate = null;
  let force = false;
  let dryRun = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--date' && args[i + 1]) {
      targetDate = args[++i];
    } else if (args[i] === '--force') {
      force = true;
    } else if (args[i] === '--dry-run') {
      dryRun = true;
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(args[i]) && !targetDate) {
      targetDate = args[i];
    }
  }

  runUnifiedEodDispatchCli({ targetDate, force, dryRun })
    .then((out) => {
      console.log('[UnifiedEodCLI]', JSON.stringify(out));
      process.exit(0);
    })
    .catch((err) => {
      console.error('[UnifiedEodCLI] Fatal error:', err?.message || err);
      process.exit(1);
    });
}
