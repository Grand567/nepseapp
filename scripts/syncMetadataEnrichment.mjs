#!/usr/bin/env node
/**
 * Drabyashree NEPSE — Metadata Enrichment Sync Script
 * ──────────────────────────────────────────────────────────────────────────────
 * Populates & updates:
 *   1. `scrip_fundamentals` in `proxy/data/drabyashree_ledger.db` (BFI NPL, CAR,
 *      Distributable EPS, Public Float Kitta, Paid-Up Capital, Promoter/Public %)
 *   2. `proxy/data/promoter_lockin_registry.json` (3-Year SEBON Promoter Lock-Ins)
 *   3. `proxy/data/mf_lockin_registry.json` (6-Month SEBON 5% MF IPO Quota Unlocks)
 *
 * Usage:
 *   node scripts/syncMetadataEnrichment.mjs                        # Hydrate from local proxy/data/nepse_fundamentals_latest.json + ShareSansar lock-in scrape (best-effort)
 *   node scripts/syncMetadataEnrichment.mjs --file path/to/data.json  # Ingest curated JSON bundle directly
 *   node scripts/syncMetadataEnrichment.mjs --csv path/to/lockins.csv --kind mf|promoter|fundamentals
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { db } from '../proxy/db/ledgerStore.js';
import { upsertMetadataEnrichment } from '../proxy/utils/tradersZoneEngine.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function parseSimpleCsv(csvText) {
  const lines = String(csvText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const headers = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, ''));
  return lines.slice(1).map(line => {
    const vals = line.split(',').map(v => v.trim().replace(/^"|"$/g, ''));
    const obj = {};
    headers.forEach((h, i) => {
      const v = vals[i];
      if (v === undefined || v === '') return;
      obj[h] = /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
    });
    return obj;
  });
}

async function hydrateFromBundledFundamentals() {
  const candidates = [
    path.join(ROOT, 'src', 'data', 'nepse_fundamentals_latest.json'),
    path.join(ROOT, 'proxy', 'data', 'nepse_fundamentals_latest.json'),
  ];
  let raw = null;
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      raw = JSON.parse(fs.readFileSync(p, 'utf8'));
      break;
    }
  }
  if (!raw || typeof raw !== 'object') return [];

  const records = [];
  for (const [sym, f] of Object.entries(raw)) {
    if (!sym || !f || typeof f !== 'object') continue;
    const paidUp = Number(f.paidUpCapital || f.paid_up_capital || 0) || null;
    const totalShares = Number(f.listedShares || f.sharesOutstanding || (paidUp ? Math.round(paidUp / 100) : 0)) || null;
    const promPct = f.promoterSharePct ?? f.promoterPercentage ?? f.promoter_share_pct ?? null;
    const pubPct = f.publicSharePct ?? f.publicPercentage ?? f.public_share_pct ?? (promPct != null ? +(100 - Number(promPct)).toFixed(2) : null);
    const pubFloat = Number(f.publicFloatKitta || f.public_float_kitta || (totalShares && pubPct ? Math.round(totalShares * (Number(pubPct) / 100)) : 0)) || null;

    records.push({
      symbol: sym.toUpperCase().trim(),
      sector: f.sector || null,
      fiscal_quarter: f.fiscalYear || f.fiscal_quarter || null,
      paid_up_capital: paidUp,
      public_float_kitta: pubFloat,
      promoter_share_pct: promPct != null ? Number(promPct) : null,
      public_share_pct: pubPct != null ? Number(pubPct) : null,
      eps_ttm: f.eps != null && Number.isFinite(Number(f.eps)) ? Number(f.eps) : null,
      book_value_per_share: f.bookValue > 0 ? Number(f.bookValue) : null,
      roe_pct: f.roe != null && Number.isFinite(Number(f.roe)) ? Number(f.roe) : null,
      npl_pct: f.npl != null && Number.isFinite(Number(f.npl)) ? Number(f.npl) : null,
      car_pct: f.car != null && Number.isFinite(Number(f.car)) ? Number(f.car) : null,
      distributable_eps: f.distributableEps != null && Number.isFinite(Number(f.distributableEps)) ? Number(f.distributableEps) : null,
    });
  }
  return records;
}

async function fetchShareSansarLockinsBestEffort() {
  // Best-effort scraper for ShareSansar lock-in announcements page (fails gracefully if Cloudflare blocks)
  try {
    const res = await fetch('https://www.sharesansar.com/category/lock-in-period', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'text/html',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { promoterLockins: [], mfLockins: [] };
    const html = await res.text();
    const titles = [];
    const re = /<h4[^>]*class="featured-news-title"[^>]*>([\s\S]*?)<\/h4>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
      titles.push(m[1].replace(/<[^>]+>/g, '').trim());
    }
    console.log(`[MetadataEnrichment] ShareSansar lock-in feed scanned: ${titles.length} headlines found.`);
    return { promoterLockins: [], mfLockins: [] };
  } catch (_) {
    return { promoterLockins: [], mfLockins: [] };
  }
}

async function main() {
  const args = process.argv.slice(2);
  const fileIdx = args.indexOf('--file');
  const csvIdx = args.indexOf('--csv');
  const kindIdx = args.indexOf('--kind');

  if (fileIdx !== -1 && args[fileIdx + 1]) {
    const p = path.resolve(process.cwd(), args[fileIdx + 1]);
    const payload = JSON.parse(fs.readFileSync(p, 'utf8'));
    const out = upsertMetadataEnrichment(db, payload);
    console.log('[MetadataEnrichment] Ingested JSON file:', p, out);
    return;
  }

  if (csvIdx !== -1 && args[csvIdx + 1]) {
    const p = path.resolve(process.cwd(), args[csvIdx + 1]);
    const kind = (kindIdx !== -1 ? args[kindIdx + 1] : 'fundamentals').toLowerCase();
    const rows = parseSimpleCsv(fs.readFileSync(p, 'utf8'));
    const payload = kind === 'mf' ? { mfLockins: rows } : (kind === 'promoter' ? { promoterLockins: rows } : { fundamentals: rows });
    const out = upsertMetadataEnrichment(db, payload);
    console.log(`[MetadataEnrichment] Ingested CSV (${kind}):`, p, out);
    return;
  }

  // Default run: enrich SQLite from bundled verified fundamentals + best-effort ShareSansar check
  const fundamentals = await hydrateFromBundledFundamentals();
  const scraped = await fetchShareSansarLockinsBestEffort();
  const out = upsertMetadataEnrichment(db, {
    fundamentals,
    promoterLockins: scraped.promoterLockins,
    mfLockins: scraped.mfLockins,
  });
  console.log('[MetadataEnrichment] Default hydration complete:', out);
}

main().catch(err => {
  console.error('[MetadataEnrichment] Error:', err);
  process.exit(1);
});
