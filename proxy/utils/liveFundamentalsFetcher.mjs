import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import axios from 'axios';
import * as cheerio from 'cheerio';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CACHE_DIR = (process.env.NEPSE_DATA_DIR && fs.existsSync(process.env.NEPSE_DATA_DIR))
  ? process.env.NEPSE_DATA_DIR
  : path.resolve(__dirname, '../data');
const DISK_FUND_CACHE_PATH = path.join(CACHE_DIR, 'live_fundamentals_cache.json');

const FUNDAMENTALS_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const NEWS_FEED_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const _fundCache = new Map();
let _diskCacheLoaded = false;
let _newsFeedCache = { ts: 0, items: [] };

function loadDiskFundCacheOnce() {
  if (_diskCacheLoaded) return;
  _diskCacheLoaded = true;
  try {
    if (fs.existsSync(DISK_FUND_CACHE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(DISK_FUND_CACHE_PATH, 'utf8'));
      if (raw && typeof raw === 'object') {
        const now = Date.now();
        for (const [k, v] of Object.entries(raw)) {
          if (v && v.data && Number(v.ts || 0) > 0 && (now - Number(v.ts)) < FUNDAMENTALS_CACHE_TTL_MS) {
            _fundCache.set(k.toUpperCase(), { ts: Number(v.ts), data: v.data });
          }
        }
      }
    }
  } catch (_) {}
}

function saveDiskFundCache() {
  try {
    if (!fs.existsSync(CACHE_DIR)) return;
    const obj = {};
    const now = Date.now();
    for (const [k, v] of _fundCache.entries()) {
      if (v && v.data && (now - v.ts) < FUNDAMENTALS_CACHE_TTL_MS) {
        obj[k] = v;
      }
    }
    fs.writeFileSync(DISK_FUND_CACHE_PATH, JSON.stringify(obj), 'utf8');
  } catch (_) {}
}

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
};

function parseNum(str) {
  if (str === undefined || str === null) return null;
  const cleaned = String(str).replace(/,/g, '').replace(/%/g, '').trim();
  if (!cleaned || cleaned === '-' || cleaned === 'N/A') return null;
  const m = cleaned.match(/-?\d+(\.\d+)?/);
  if (!m) return null;
  const val = Number(m[0]);
  return Number.isFinite(val) ? val : null;
}

/**
 * Parses MeroLagani's `(FY:083-084, Q:1)` or `(FY: 082/83, Q: 4)` into `"Q1 2083/84"`.
 */
export function parseMeroLaganiFiscalQuarter(rawText) {
  const s = String(rawText || '').trim();
  const fyMatch = s.match(/FY\s*[:\-]?\s*0?(\d{2,4})\s*[\/\-]\s*0?(\d{2,4})/i);
  const qMatch = s.match(/Q\s*[:\-]?\s*([1-4])/i);
  if (!fyMatch) return null;
  let y1 = fyMatch[1];
  let y2 = fyMatch[2];
  if (y1.length === 2) y1 = `20${y1}`;
  if (y1.length === 3) y1 = `2${y1}`;
  if (y2.length >= 4) y2 = y2.slice(-2);
  if (y2.length === 1) y2 = `0${y2}`;
  const fyLabel = `${y1}/${y2}`;
  return qMatch ? `Q${qMatch[1]} ${fyLabel}` : `FY ${fyLabel}`;
}

/**
 * Converts a fiscal year label like "FY 2082/83" into a comparable integer key (e.g. 2082083).
 */
function parseFySortKey(fyLabel) {
  const m = String(fyLabel || '').match(/(20\d{2})\s*[\/\-]\s*(\d{2,4})/);
  if (!m) return 0;
  return Number(m[1]) * 100 + Number(m[2].slice(-2));
}

/**
 * Resolves the latest fiscal year dividend breakdown without merging components from different years.
 */
export function resolveLatestDividendSummary(fund = null) {
  if (!fund || typeof fund !== 'object') return null;
  const cash = Number(fund.dividend || 0);
  const bonus = Number(fund.bonus || 0);
  if (cash <= 0 && bonus <= 0) return null;

  const cashFy = fund.cashFy || fund.dividendFy || null;
  const bonusFy = fund.bonusFy || fund.dividendFy || null;
  const cashKey = parseFySortKey(cashFy);
  const bonusKey = parseFySortKey(bonusFy);

  if (cashKey > 0 && bonusKey > 0 && cashKey !== bonusKey) {
    if (cashKey > bonusKey) {
      return { cash, bonus: 0, fy: cashFy };
    }
    return { cash: 0, bonus, fy: bonusFy };
  }
  const fy = cashKey >= bonusKey ? (cashFy || bonusFy) : bonusFy;
  return {
    cash: cash > 0 ? cash : 0,
    bonus: bonus > 0 ? bonus : 0,
    fy: fy || null,
  };
}

/**
 * Fetches latest live quarterly fundamentals for a symbol from MeroLagani (primary)
 * with ShareSansar fallback, matching the Stock Overview & Quarterly Reports tabs.
 */
export async function fetchLiveCompanyFundamentals(symbol, { timeoutMs = 4500, forceRefresh = false, skipDiskWrite = false } = {}) {
  const sym = String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '').trim();
  if (!sym) return null;

  loadDiskFundCacheOnce();
  const cached = _fundCache.get(sym);
  if (!forceRefresh && cached && (Date.now() - cached.ts) < FUNDAMENTALS_CACHE_TTL_MS) {
    return cached.data;
  }

  const out = {
    symbol: sym,
    eps: null,
    pe: null,
    bookValue: null,
    bvps: null,
    pbv: null,
    roe: null,
    npl: null,
    car: null,
    paidUpCapital: null,
    sharesOutstanding: null,
    marketCap: null,
    marketPrice: null,
    lastTradedOn: null,
    dividend: null,
    bonus: null,
    cashFy: null,
    bonusFy: null,
    dividendFy: null,
    fiscalQuarter: null,
    fiscalYear: null,
    sector: null,
    source: null,
  };

  try {
    const resp = await axios.get(`https://merolagani.com/CompanyDetail.aspx?symbol=${encodeURIComponent(sym)}`, {
      headers: DEFAULT_HEADERS,
      timeout: timeoutMs,
    });
    const $ = cheerio.load(resp.data);

    $('table tr').each((_, el) => {
      const th = $(el).find('th').first();
      const tds = $(el).find('td');
      const labelEl = th.length ? th : tds.first();
      const valueEl = th.length ? tds.first() : tds.eq(1);
      if (!labelEl.length || !valueEl.length) return;

      const label = labelEl.text().replace(/\s+/g, ' ').trim().toLowerCase();
      const valueStr = valueEl.text().replace(/\s+/g, ' ').trim();
      const val = parseNum(valueStr);

      if ((label === 'eps' || label.startsWith('eps') || label.includes('earning per share')) && val !== null) {
        out.eps = val;
        const fq = parseMeroLaganiFiscalQuarter(valueStr);
        if (fq) {
          out.fiscalQuarter = fq;
          out.fiscalYear = fq;
        }
      } else if ((label.includes('p/e') || label === 'pe' || label.includes('price earning')) && val !== null && val > 0) {
        out.pe = val;
      } else if ((label.includes('book value') || label.includes('net worth per share')) && val !== null && val > 0) {
        out.bookValue = val;
        out.bvps = val;
      } else if ((label === 'pbv' || label.includes('p/b') || label.includes('price to book')) && val !== null && val > 0) {
        out.pbv = val;
      } else if (label.includes('roe') && val !== null) {
        out.roe = val;
      } else if (label.includes('npl') && val !== null) {
        out.npl = val;
      } else if ((label === 'market price' || label === 'ltp') && val !== null && val > 0) {
        out.marketPrice = val;
      } else if (label.includes('last traded') && valueStr) {
        const dtM = valueStr.match(/(\d{4})[\/\-](\d{2})[\/\-](\d{2})/);
        if (dtM) out.lastTradedOn = `${dtM[1]}-${dtM[2]}-${dtM[3]}`;
      } else if (label.includes('market cap') && val !== null && val > 0) {
        out.marketCap = val;
      } else if ((label.includes('shares outstanding') || label.includes('listed shares')) && val !== null && val > 0) {
        out.sharesOutstanding = out.sharesOutstanding || val;
      } else if ((label.includes('paid up') || label.includes('paid-up')) && val !== null && val > 0) {
        out.paidUpCapital = val;
      } else if ((label.includes('% dividend') || label.includes('cash dividend')) && val !== null) {
        out.dividend = val;
        const fy = parseMeroLaganiFiscalQuarter(valueStr);
        if (fy) {
          out.cashFy = fy;
          out.dividendFy = fy;
        }
      } else if (label.includes('% bonus') && !label.includes('right') && val !== null) {
        out.bonus = val;
        const fy = parseMeroLaganiFiscalQuarter(valueStr);
        if (fy) {
          out.bonusFy = fy;
          if (!out.dividendFy) out.dividendFy = fy;
        }
      } else if (label === 'sector' && valueStr && valueStr !== '-') {
        out.sector = valueStr;
      }
    });

    if (out.eps !== null || out.bookValue !== null) {
      out.source = 'MeroLagani Live Quarterly';
    }
  } catch (_) {}

  // Fallback to ShareSansar if MeroLagani had no EPS/Book Value
  if (out.eps === null && out.bookValue === null) {
    try {
      const resp = await axios.get(`https://www.sharesansar.com/company/${encodeURIComponent(sym.toLowerCase())}`, {
        headers: DEFAULT_HEADERS,
        timeout: timeoutMs,
      });
      const $ = cheerio.load(resp.data);
      $('dl dt, table tr').each((_, el) => {
        let label = '';
        let valueStr = '';
        if (el.tagName === 'dt') {
          label = $(el).text().trim().toLowerCase();
          valueStr = $(el).next('dd').text().trim();
        } else {
          const tds = $(el).find('td');
          if (tds.length < 2) return;
          label = $(tds[0]).text().trim().toLowerCase();
          valueStr = $(tds[1]).text().trim();
        }
        const val = parseNum(valueStr);
        if (label.includes('eps') && val !== null && out.eps === null) out.eps = val;
        if ((label.includes('book value') || label.includes('net worth')) && val !== null && val > 0 && out.bookValue === null) {
          out.bookValue = val;
          out.bvps = val;
        }
        if ((label.includes('p/e') || label === 'pe') && val !== null && val > 0 && out.pe === null) out.pe = val;
      });
      if (out.eps !== null || out.bookValue !== null) {
        out.source = 'ShareSansar Live';
      }
    } catch (_) {}
  }

  if (out.roe === null && out.eps !== null && out.bookValue !== null && out.bookValue > 0) {
    out.roe = +((out.eps / out.bookValue) * 100).toFixed(2);
  }
  if (!out.paidUpCapital && out.sharesOutstanding) {
    out.paidUpCapital = out.sharesOutstanding * 100;
  }

  if (out.eps !== null || out.bookValue !== null || out.pe !== null) {
    _fundCache.set(sym, { ts: Date.now(), data: out });
    if (!skipDiskWrite) saveDiskFundCache();
    return out;
  }
  return null;
}

/**
 * Fetches/reads live quarterly fundamentals for sector peers in parallel so peer P/E comparisons
 * never mix fresh live Q1 ratios against year-old static JSON baseline numbers.
 */
export async function fetchSectorPeersLiveFundamentals(peerSymbols = [], { maxFetch = 10, timeoutMs = 2500 } = {}) {
  loadDiskFundCacheOnce();
  const out = {};
  const toFetch = [];
  for (const raw of peerSymbols) {
    const sym = String(raw || '').toUpperCase().trim();
    if (!sym) continue;
    const cached = _fundCache.get(sym);
    if (cached && cached.data && (Date.now() - cached.ts) < FUNDAMENTALS_CACHE_TTL_MS) {
      out[sym] = cached.data;
    } else if (toFetch.length < maxFetch) {
      toFetch.push(sym);
    }
  }
  if (toFetch.length > 0) {
    const results = await Promise.allSettled(
      toFetch.map((sym) => fetchLiveCompanyFundamentals(sym, { timeoutMs, skipDiskWrite: true }))
    );
    for (let i = 0; i < toFetch.length; i++) {
      if (results[i].status === 'fulfilled' && results[i].value) {
        out[toFetch[i]] = results[i].value;
      }
    }
    saveDiskFundCache();
  }
  return out;
}

/**
 * Merges live quarterly fundamentals over static baseline, preventing stale NPL/CAR ratios from an
 * older static quarter from masquerading as the live reported quarter.
 */
export function mergeFundamentalsWithLive(staticFund = null, liveFund = null) {
  if (!staticFund && !liveFund) return null;
  if (!liveFund) return staticFund;
  const base = staticFund && typeof staticFund === 'object' ? { ...staticFund } : {};
  const merged = { ...base };
  const liveQuarter = liveFund.fiscalQuarter || liveFund.fiscalYear || null;
  const staticQuarter = base.fiscalQuarter || base.fiscalYear || null;
  if (liveQuarter && staticQuarter && liveQuarter !== staticQuarter) {
    merged.npl = null;
    merged.car = null;
  }
  for (const key of [
    'sector', 'eps', 'pe', 'bookValue', 'bvps', 'pbv', 'roe', 'npl', 'car',
    'paidUpCapital', 'sharesOutstanding', 'marketCap', 'marketPrice', 'lastTradedOn',
    'dividend', 'bonus', 'cashFy', 'bonusFy', 'dividendFy', 'fiscalQuarter', 'fiscalYear', 'source',
  ]) {
    if (liveFund[key] !== undefined && liveFund[key] !== null) {
      merged[key] = liveFund[key];
    }
  }
  merged.latestDividend = resolveLatestDividendSummary(merged);
  if (liveFund.eps !== null && liveFund.bookValue !== null && liveFund.bookValue > 0 && (liveFund.roe === null || liveFund.roe === undefined)) {
    merged.roe = +((liveFund.eps / liveFund.bookValue) * 100).toFixed(2);
    merged.roePct = merged.roe;
  } else if (merged.roe !== undefined && merged.roe !== null) {
    merged.roePct = merged.roe;
  }
  return merged;
}

/**
 * Fetches live corporate dividend / book-close records from local proxy /api/dividends/:symbol.
 */
export async function fetchLiveStockDividends(symbol, { localPort = process.env.PORT || 5000, timeoutMs = 2500 } = {}) {
  const sym = String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '').trim();
  if (!sym) return [];
  try {
    const resp = await axios.get(`http://127.0.0.1:${localPort}/api/dividends/${encodeURIComponent(sym)}`, {
      timeout: timeoutMs,
    });
    const list = resp?.data?.data?.dividends || resp?.data?.data?.data || [];
    return Array.isArray(list) ? list : [];
  } catch (_) {
    return [];
  }
}

/**
 * Matches stock-specific news & corporate announcements from the proxy's 10-portal `/api/news/nepse`
 * feed (with direct MeroLagani fallback) using exact symbol or distinctive company-name tokens.
 */
export async function fetchStockSpecificNews(symbol, compName = '', { localPort = process.env.PORT || 5000, timeoutMs = 3000 } = {}) {
  const sym = String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '').trim();
  if (!sym) return [];

  let allNews = [];
  if ((Date.now() - _newsFeedCache.ts) < NEWS_FEED_CACHE_TTL_MS && _newsFeedCache.items.length > 0) {
    allNews = _newsFeedCache.items;
  } else {
    // 1. Fast local loopback hit to /api/news/nepse (10 portals already aggregated & cached in proxy)
    try {
      const resp = await axios.get(`http://127.0.0.1:${localPort}/api/news/nepse`, { timeout: Math.min(timeoutMs, 2000) });
      if (resp.data && Array.isArray(resp.data.data) && resp.data.data.length > 0) {
        allNews = resp.data.data;
        _newsFeedCache = { ts: Date.now(), items: allNews };
      }
    } catch (_) {}

    // 2. Direct fallback to MeroLagani Announcements + Corporate News if local cache was empty
    if (allNews.length === 0) {
      try {
        const urls = [
          'https://merolagani.com/AnnouncementList.aspx',
          'https://merolagani.com/NewsList.aspx?id=17&type=latest',
        ];
        const results = await Promise.allSettled(
          urls.map((u) => axios.get(u, { headers: DEFAULT_HEADERS, timeout: timeoutMs }))
        );
        const parsed = [];
        const seen = new Set();
        for (const r of results) {
          if (r.status !== 'fulfilled' || !r.value?.data) continue;
          const $ = cheerio.load(r.value.data);
          $('a[href*="NewsDetail.aspx"], a[href*="AnnouncementDetail.aspx"]').each((_, el) => {
            const title = $(el).text().replace(/\s+/g, ' ').trim();
            if (title.length > 12 && !seen.has(title)) {
              seen.add(title);
              const parent = $(el).closest('.media-body, .media, div.panel-body, tr, div');
              const dtText = parent.find('span[id*="Date"], .date, .time, small').first().text().trim() || '';
              parsed.push({ title, date: dtText, source: 'MeroLagani' });
            }
          });
        }
        if (parsed.length > 0) {
          allNews = parsed;
          _newsFeedCache = { ts: Date.now(), items: allNews };
        }
      } catch (_) {}
    }
  }

  if (allNews.length === 0) return [];

  const symRe = new RegExp(`\\b${sym}\\b`, 'i');
  const stopWords = new Set(['limited', 'ltd', 'bank', 'nepal', 'hydropower', 'hydro', 'company', 'finance', 'insurance', 'microfinance', 'laghubitta', 'bikas', 'development', 'capital', 'investment', 'power', 'energy', 'industries', 'hotel', 'public', 'co']);
  const nameTokens = String(compName || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !stopWords.has(w));
  const distinctPhrase = nameTokens.slice(0, 2).join(' ');
  const primaryTokenRe = nameTokens[0] ? new RegExp(`\\b${nameTokens[0]}\\b`, 'i') : null;

  const nowMs = Date.now();
  const maxAgeMs = 30 * 86400 * 1000;
  const matched = [];
  for (const item of allNews) {
    const title = String(item?.title || item?.headline || '').trim();
    if (!title) continue;
    const hitSym = symRe.test(title);
    const hitPhrase = distinctPhrase.length >= 6 && title.toLowerCase().includes(distinctPhrase);
    const hitPrimary = Boolean(primaryTokenRe && nameTokens[0].length >= 5 && primaryTokenRe.test(title));
    if (hitSym || hitPhrase || hitPrimary) {
      const rawDate = String(item?.date || item?.pubDate || '').trim();
      const parsedMs = rawDate ? Date.parse(rawDate) : NaN;
      if (Number.isFinite(parsedMs) && (nowMs - parsedMs) > maxAgeMs) continue;
      matched.push({
        title,
        date: rawDate,
        source: String(item?.source || 'NEPSE News').trim(),
        _ts: Number.isFinite(parsedMs) ? parsedMs : 0,
      });
    }
  }
  matched.sort((a, b) => b._ts - a._ts);
  return matched.slice(0, 3).map(({ title, date, source }) => ({ title, date, source }));
}
