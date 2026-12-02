// scripts/syncAllDividendsArchive.mjs
/**
 * Fetches full historical dividend, bonus share, and right share records (with AD book-closure dates)
 * for all pure NEPSE equities from ShareSansar and saves to:
 *   - proxy/data/nepse_all_dividends.json
 *   - SQLite table scrip_corporate_actions
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { wrapper } from 'axios-cookiejar-support';
import { CookieJar } from 'tough-cookie';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';
import { isPureNepseEquity } from '../src/utils/nepseEquityFilter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OHLCV_GZ = path.join(ROOT_DIR, 'proxy', 'data', 'nepse-6year-market-history.json.gz');
const OUT_JSON = path.join(ROOT_DIR, 'proxy', 'data', 'nepse_all_dividends.json');
const DB_PATH = path.join(ROOT_DIR, 'proxy', 'data', 'drabyashree_ledger.db');

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9'
};

function normalizeDividendFy(raw, fallbackDate = null) {
  if (raw) {
    const s = String(raw).trim().replace(/^FY:?\s*/i, '').replace(/[()]/g, '').trim();
    const m = s.match(/(\d{2,4})\s*[-–\/]\s*(\d{2,4})/);
    if (m) {
      let y1 = parseInt(m[1], 10);
      let y2 = parseInt(m[2], 10);
      if (y1 > 2000) y1 %= 100;
      if (y2 > 2000) y2 %= 100;
      if (y1 > 100) y1 %= 100;
      if (y2 > 100) y2 %= 100;
      if (y1 >= 60 && y1 <= 99) {
        return `${String(2000 + y1)}/${String(y2).padStart(2, '0')}`;
      }
    }
  }
  if (fallbackDate) {
    const d = new Date(fallbackDate);
    if (!Number.isNaN(d.getTime())) {
      const year = d.getFullYear();
      const month = d.getMonth() + 1;
      const day = d.getDate();
      const bsYear = month > 7 || (month === 7 && day >= 16) ? year + 57 : year + 56;
      return `${bsYear}/${String((bsYear + 1) % 100).padStart(2, '0')}`;
    }
  }
  return 'UNKNOWN';
}

async function fetchShareSansarCorporateActions(symbol) {
  const jar = new CookieJar();
  const client = wrapper(axios.create({ jar, headers: HEADERS, timeout: 8000 }));
  const fyMap = new Map();

  const getEntry = (rawFy, fallbackDate = null) => {
    const fy = normalizeDividendFy(rawFy, fallbackDate);
    if (!fyMap.has(fy)) {
      fyMap.set(fy, { fiscalYear: fy, cashDividend: 0, bonusShare: 0, rightShare: 0, rightRatio: null, bookClosure: '', announcementDate: '' });
    }
    return fyMap.get(fy);
  };

  try {
    const page = await client.get(`https://www.sharesansar.com/company/${encodeURIComponent(symbol)}`);
    const $ = cheerio.load(page.data || '');
    const token = $('meta[name=_token]').attr('content');
    const companyId = $('#companyid').html()?.trim();
    if (!companyId || !token) return [];

    const dtParams = new URLSearchParams({
      draw: '1',
      start: '0',
      length: '50',
      'search[value]': '',
      'search[regex]': 'false',
      company: companyId
    }).toString();

    const postHeaders = {
      'X-CSRF-Token': token,
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
    };

    try {
      const divResp = await client.post('https://www.sharesansar.com/company-dividend', dtParams, { headers: postHeaders });
      for (const row of divResp.data?.data || []) {
        const bc = String(row.bookclose_date || '').replace(/\[.*?\]/g, '').trim();
        const ann = String(row.announcement_date || '').replace(/\[.*?\]/g, '').trim();
        const entry = getEntry(row.year, bc || ann);
        const cash = parseFloat(row.cash_dividend) || 0;
        const bonus = parseFloat(row.bonus_share) || 0;
        if (cash > 0) entry.cashDividend = Math.max(entry.cashDividend, cash);
        if (bonus > 0) entry.bonusShare = Math.max(entry.bonusShare, bonus);
        if (/^\d{4}-\d{2}-\d{2}/.test(bc)) entry.bookClosure = bc.slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}/.test(ann)) entry.announcementDate = ann.slice(0, 10);
      }
    } catch {}

    for (const rightUrl of ['https://www.sharesansar.com/company-rightshare', 'https://www.sharesansar.com/company-right-share']) {
      try {
        const rResp = await client.post(rightUrl, dtParams, { headers: postHeaders });
        const rows = rResp.data?.data || [];
        if (rows.length > 0) {
          for (const row of rows) {
            const rawRatio = String(row.ratio_value || row.right_ratio || '').trim();
            let rightPct = 0;
            const m = rawRatio.match(/(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/);
            if (m && parseFloat(m[1]) > 0) {
              rightPct = (parseFloat(m[2]) / parseFloat(m[1])) * 100;
            } else {
              rightPct = parseFloat(rawRatio || row.percentage || '') || 0;
            }
            const bc = String(row.closing_date || row.bookclose_date || row.opening_date || row.listing_date || '').replace(/\[.*?\]/g, '').trim();
            const entry = getEntry(row.year || null, bc);
            if (rightPct > 0) {
              entry.rightShare = Math.max(entry.rightShare, +rightPct.toFixed(2));
              if (m) entry.rightRatio = `${m[1]}:${m[2]}`;
            }
            if (/^\d{4}-\d{2}-\d{2}/.test(bc) && !entry.bookClosure) entry.bookClosure = bc.slice(0, 10);
          }
          break;
        }
      } catch {}
    }
  } catch {}

  return Array.from(fyMap.values())
    .filter((e) => e.cashDividend > 0 || e.bonusShare > 0 || e.rightShare > 0)
    .sort((a, b) => b.fiscalYear.localeCompare(a.fiscalYear));
}

async function main() {
  const ohlcv = JSON.parse(zlib.gunzipSync(fs.readFileSync(OHLCV_GZ)).toString('utf8'));
  const symbols = Object.keys(ohlcv.stocks || {}).filter((s) => s !== 'NEPSE' && isPureNepseEquity(s)).sort();
  console.log(`Fetching corporate actions for ${symbols.length} pure NEPSE equities...`);

  const outMap = {};
  let withEvents = 0;
  let totalEvents = 0;
  const CONCURRENCY = 6;

  for (let i = 0; i < symbols.length; i += CONCURRENCY) {
    const batch = symbols.slice(i, i + CONCURRENCY);
    const res = await Promise.all(batch.map(async (sym) => ({ sym, rows: await fetchShareSansarCorporateActions(sym) })));
    for (const { sym, rows } of res) {
      if (rows.length > 0) {
        outMap[sym] = rows;
        withEvents++;
        totalEvents += rows.length;
      }
    }
    const done = Math.min(i + batch.length, symbols.length);
    process.stdout.write(`\rProgress: ${done}/${symbols.length} | Symbols w/ events: ${withEvents} | Total records: ${totalEvents} `);
    await new Promise((r) => setTimeout(r, 150));
  }

  console.log(`\nSaved ${totalEvents} corporate action records across ${withEvents} equities to ${OUT_JSON}`);
  fs.writeFileSync(OUT_JSON, JSON.stringify(outMap, null, 2), 'utf8');

  if (fs.existsSync(DB_PATH) && withEvents > 0) {
    const db = new Database(DB_PATH);
    try {
      const delStmt = db.prepare('DELETE FROM scrip_corporate_actions WHERE symbol = ?');
      const insStmt = db.prepare(`
        INSERT INTO scrip_corporate_actions (
          symbol, fiscal_year, bonus_share_pct, cash_dividend_pct, total_dividend_pct, right_share_ratio, book_close_date, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'APPROVED')
      `);
      const tx = db.transaction(() => {
        for (const [sym, rows] of Object.entries(outMap)) {
          delStmt.run(sym);
          for (const r of rows) {
            const tot = +(Number(r.bonusShare || 0) + Number(r.cashDividend || 0)).toFixed(2);
            insStmt.run(sym, r.fiscalYear, r.bonusShare || 0, r.cashDividend || 0, tot, r.rightRatio || null, r.bookClosure || null);
          }
        }
      });
      tx();
      console.log('SQLite scrip_corporate_actions updated cleanly.');
    } finally {
      db.close();
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
