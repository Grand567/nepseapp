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
const _deepQuarterCache = new Map();
let _shareSansarDeepBreakerUntil = 0;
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

/**
 * Evaluates whether a NEPSE BS fiscal quarter string (e.g. "Q4 2081/82") is stale relative to refDate.
 */
export function evaluateFundamentalFreshness(fiscalQuarter, refDate = null) {
  const raw = String(fiscalQuarter || '').trim();
  if (!raw) return { fiscalQuarter: null, ageDays: null, isStale: false, label: null };
  const m = raw.match(/Q([1-4])\s*(20\d{2})\s*\/\s*(\d{2,4})/i);
  if (!m) return { fiscalQuarter: raw, ageDays: null, isStale: false, label: raw };
  const q = Number(m[1]);
  const bsStart = Number(m[2]);
  const adStart = bsStart - 57; // BS 2081/82 starts mid-July 2024 AD
  const qEndMap = {
    1: `${adStart}-10-17`,
    2: `${adStart + 1}-01-14`,
    3: `${adStart + 1}-04-13`,
    4: `${adStart + 1}-07-16`,
  };
  const qEndMs = Date.parse(`${qEndMap[q]}T00:00:00Z`);
  const refMs = refDate && /^\d{4}-\d{2}-\d{2}$/.test(String(refDate).slice(0, 10))
    ? Date.parse(`${String(refDate).slice(0, 10)}T00:00:00Z`)
    : Date.now();
  if (!Number.isFinite(qEndMs) || !Number.isFinite(refMs)) {
    return { fiscalQuarter: raw, ageDays: null, isStale: false, label: raw };
  }
  const ageDays = Math.max(0, Math.round((refMs - qEndMs) / 86400000));
  const ageMonths = Math.max(1, Math.round(ageDays / 30));
  const isStale = ageDays > 150;
  return {
    fiscalQuarter: raw,
    ageDays,
    ageMonths,
    isStale,
    label: isStale ? `${raw} — ~${ageMonths}mo old ⚠️` : raw,
  };
}

/**
 * Maps a row from SQLite `scrip_fundamentals` into the canonical quarterly summary shape.
 */
export function mapSqliteFundamentalsRow(sf) {
  if (!sf || typeof sf !== 'object') return null;
  const toOptNum = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
  const eps = toOptNum(sf.eps_ttm);
  const bookValue = toOptNum(sf.book_value_per_share ?? sf.bvps);
  if (eps === null && bookValue === null) return null;

  const rawPaidUp = Number(sf.paid_up_capital ?? sf.paid_up_capital_npr ?? 0);
  const paidUpCapital = Number.isFinite(rawPaidUp) && rawPaidUp > 0 ? rawPaidUp : null;
  const rawRoe = sf.roe_pct != null && Number(sf.roe_pct) !== 0 ? Number(sf.roe_pct) : null;
  const roe = rawRoe !== null && Number.isFinite(rawRoe)
    ? +rawRoe.toFixed(2)
    : (eps !== null && bookValue !== null && bookValue > 0 ? +((eps / bookValue) * 100).toFixed(2) : null);

  const rawDate = String(sf.release_date || sf.updated_at || '').trim();
  const reportDate = /^\d{4}-\d{2}-\d{2}/.test(rawDate) ? rawDate.slice(0, 10) : null;

  return {
    eps,
    bookValue,
    paidUpCapital,
    npl: toOptNum(sf.npl_pct),
    car: toOptNum(sf.car_pct),
    distributableEps: toOptNum(sf.distributable_eps),
    roe,
    fiscalYear: sf.fiscal_quarter || sf.fiscal_year || 'Latest Reported Period',
    reportDate,
    source: 'SQLite scrip_fundamentals',
  };
}

/**
 * Normalizes ShareSansar quarter titles like "1st Quarter 2083/2084" into "Q1 2083/84".
 */
function normalizeShareSansarQuarterLabel(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/([1-4])(?:st|nd|rd|th)?\s*Quarter\s*(20\d{2})\s*[\/\-]\s*(20)?(\d{2})/i);
  if (!m) return s || null;
  return `Q${m[1]} ${m[2]}/${m[4]}`;
}

/**
 * Parses ShareSansar's `POST /company-quarterly-report` HTML tables into structured sector ratios & financials.
 */
export function parseShareSansarQuarterlyHtml(html, sectorHint = '') {
  if (!html || typeof html !== 'string') return null;
  const $ = cheerio.load(html);
  const tables = $('table');
  if (tables.length === 0) return null;

  let fiscalYear = null;
  const out = {
    sector: sectorHint || null,
    fiscalYear: null,
    fiscalQuarter: null,
    paidUpCapital: null,
    reserves: null,
    retainedEarnings: null,
    totalEquity: null,
    longTermLoans: null,
    operatingIncome: null,
    electricitySales: null,
    impairmentCharge: null,
    financialExpenses: null,
    provisionForTax: null,
    nonOperatingIncome: null,
    netProfit: null,
    eps: null,
    bookValue: null,
    pe: null,
    pbv: null,
    roe: null,
    roa: null,
    car: null,
    cdRatio: null,
    npl: null,
    costOfFunds: null,
    interestSpread: null,
    loanLossProvisionPct: null,
    currentRatio: null,
    debtToEquity: null,
    interestCoverage: null,
    nonOperatingGainPct: null,
    source: 'ShareSansar Quarterly Statement',
  };

  tables.each((_, tbl) => {
    const headerCells = $(tbl).find('thead th, tr:first-child th').map((__, th) => $(th).text().replace(/\s+/g, ' ').trim()).get();
    const headerStr = headerCells.join(' ');
    const scale = /Rs\.?\s*in\s*'?\s*000/i.test(headerStr) ? 1000 : 1;
    if (!fiscalYear) {
      for (const h of headerCells) {
        const norm = normalizeShareSansarQuarterLabel(h);
        if (norm && /^Q[1-4]\s+20\d{2}\/\d{2}/.test(norm)) {
          fiscalYear = norm;
          break;
        }
      }
    }

    $(tbl).find('tr').each((__, tr) => {
      const cells = $(tr).find('td');
      if (cells.length < 2) return;
      const label = $(cells[0]).text().replace(/\s+/g, ' ').trim().toLowerCase();
      const val = parseNum($(cells[1]).text());
      if (val === null) return;

      if (label === 'share capital' || label === 'paid up capital') out.paidUpCapital = val * scale;
      else if (label === 'retained earnings') out.retainedEarnings = val * scale;
      else if (label === 'reserves' || label === 'reserve & surplus') out.reserves = val * scale;
      else if (label === 'total equity') out.totalEquity = val * scale;
      else if (label.includes('loans & long-term liabilities') || label === 'debt securities issued' || label === 'borrowing') {
        out.longTermLoans = (out.longTermLoans || 0) + val * scale;
      } else if (label === 'total operating income' || label === 'operating income') out.operatingIncome = val * scale;
      else if (label.includes('income from sales of electricity')) out.electricitySales = val * scale;
      else if (label.includes('impairment charge')) out.impairmentCharge = val * scale;
      else if (label === 'financial expenses') out.financialExpenses = val * scale;
      else if (label === 'provision for tax' || label === 'current tax') out.provisionForTax = val * scale;
      else if (label === 'non operating income' || label === 'income from other sources') out.nonOperatingIncome = val * scale;
      else if (label === 'profit for the period' || label === 'net profit') out.netProfit = val * scale;
      else if (label.includes('basic earnings per share') || label.includes('earnings per share')) out.eps = val;
      else if (label.includes('capital fund to rwa')) out.car = val;
      else if (label.includes('loan loss provision')) out.loanLossProvisionPct = val;
      else if (label.includes('non-performing loan') || label === 'npl' || label.includes('npl to total')) out.npl = val;
      else if (label.includes('cost of funds')) out.costOfFunds = val;
      else if (label.includes('credit to deposit ratio')) out.cdRatio = val;
      else if (label.includes('interest spread')) out.interestSpread = val;
      else if (label.includes('net worth per share') || label.includes('networth per share')) out.bookValue = val;
      else if (label.includes('p/e ratio') || label.includes('price to earning ratio')) out.pe = val;
      else if (label.includes('price to book')) out.pbv = val;
      else if (label.includes('return on equity')) out.roe = val;
      else if (label.includes('return on assets')) out.roa = val;
      else if (label.includes('current ratio')) out.currentRatio = val;
    });
  });

  out.fiscalYear = fiscalYear;
  out.fiscalQuarter = fiscalYear;

  const isBfi = out.car != null || out.cdRatio != null || /bank|finance|microfinance|laghubitta/i.test(sectorHint || '');
  const effectiveEquity = out.totalEquity ?? ((out.paidUpCapital || 0) + (out.reserves || 0) + (out.retainedEarnings || 0));
  if (!isBfi && out.longTermLoans != null && effectiveEquity > 0) {
    out.debtToEquity = +(out.longTermLoans / effectiveEquity).toFixed(2);
  }
  if (out.financialExpenses != null && out.financialExpenses > 0 && out.netProfit != null) {
    const ebit = out.netProfit + (out.provisionForTax || 0) + out.financialExpenses;
    out.interestCoverage = +(ebit / out.financialExpenses).toFixed(2);
  }
  if (out.nonOperatingIncome != null && out.netProfit != null && out.netProfit > 0) {
    out.nonOperatingGainPct = +((out.nonOperatingIncome / out.netProfit) * 100).toFixed(2);
  }

  return (out.eps !== null || out.bookValue !== null || out.netProfit !== null) ? out : null;
}

/**
 * Extracts recent corporate dilution/supply flags (right shares, promoter sales) from ShareSansar announcements JSON.
 */
export function parseShareSansarAnnouncementsJson(payload, { refDate = null, maxAgeDays = 60 } = {}) {
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const refMs = refDate && /^\d{4}-\d{2}-\d{2}/.test(String(refDate))
    ? Date.parse(`${String(refDate).slice(0, 10)}T00:00:00Z`)
    : Date.now();
  const recentNotices = [];
  let hasPendingRightShare = false;
  let hasPromoterSellNotice = false;

  for (const item of rows) {
    const pubDate = String(item?.published_date || '').slice(0, 10);
    const pubMs = pubDate ? Date.parse(`${pubDate}T00:00:00Z`) : NaN;
    if (Number.isFinite(pubMs) && (refMs - pubMs) > maxAgeDays * 86400000) continue;

    const cleanTitle = String(item?.title || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleanTitle) continue;
    const lower = cleanTitle.toLowerCase();

    const isRight = /(right\s*share|हकप्रद)/i.test(lower) && !/(allotted|listing|refund)/i.test(lower);
    const isPromoterSale = /promoter.*sell|promoter\s+share.*sale/i.test(lower);
    if (isRight) hasPendingRightShare = true;
    if (isPromoterSale) hasPromoterSellNotice = true;
    if (isRight || isPromoterSale || /quarter|profit|dividend|agm|book\s*clos/i.test(lower)) {
      recentNotices.push({ date: pubDate || null, title: cleanTitle, isRight, isPromoterSale });
    }
  }

  return {
    hasPendingRightShare,
    hasPromoterSellNotice,
    recentNotices: recentNotices.slice(0, 5),
  };
}

/**
 * Evaluates sector-aware fundamental health gates (PASS / CAUTION / FAIL) from quarterly metrics.
 */
export function evaluateFundamentalHealthGate(detail) {
  if (!detail || typeof detail !== 'object') {
    return { status: 'CAUTION', vetoes: [], warnings: ['Quarterly ratios unavailable'], flags: [] };
  }
  const vetoes = [];
  const warnings = [];
  const n = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);

  const eps = n(detail.eps);
  const npl = n(detail.npl);
  const car = n(detail.car);
  const cdRatio = n(detail.cdRatio);
  const intCov = n(detail.interestCoverage);
  const dte = n(detail.debtToEquity);
  const nonOpPct = n(detail.nonOperatingGainPct);
  const retained = n(detail.retainedEarnings);

  if (eps !== null && eps < 0) vetoes.push(`Negative EPS (Rs. ${eps})`);
  if (npl !== null && npl > 5.0) vetoes.push(`NPL ${npl}% > 5.0%`);
  if (car !== null && car < 11.0) vetoes.push(`CAR ${car}% < 11.0%`);
  if (cdRatio !== null && cdRatio > 89.5) vetoes.push(`CD Ratio ${cdRatio}% > 89.5%`);
  if (intCov !== null && intCov < 1.5) vetoes.push(`Weak Interest Coverage (${intCov}x < 1.5x)`);

  if (dte !== null && dte > 2.5) warnings.push(`High Debt/Equity (${dte}x > 2.5x)`);
  if (nonOpPct !== null && nonOpPct > 25) warnings.push(`One-Off Non-Op Gain (${nonOpPct}% of Profit)`);
  if (retained !== null && retained < 0) warnings.push('Negative Retained Earnings (Dividend Risk)');
  if (detail.hasPendingRightShare) warnings.push('Pending Right Share Dilution');
  if (detail.hasPromoterSellNotice) warnings.push('Recent Promoter Share Sale Notice');

  const status = vetoes.length > 0 ? 'FAIL' : warnings.length > 0 ? 'CAUTION' : 'PASS';
  return { status, vetoes, warnings, flags: [...vetoes, ...warnings] };
}

/**
 * Scrapes ShareSansar's full quarterly statement tables + recent corporate announcements for a symbol.
 */
export async function fetchDeepCompanyQuarterlyReport(symbol, { timeoutMs = 8000, forceRefresh = false } = {}) {
  const sym = String(symbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '').trim();
  if (!sym) return null;

  const cached = _deepQuarterCache.get(sym);
  if (!forceRefresh && cached && (Date.now() - cached.ts) < FUNDAMENTALS_CACHE_TTL_MS) {
    return cached.data;
  }
  if (Date.now() < _shareSansarDeepBreakerUntil) return null;

  try {
    const companyUrl = `https://www.sharesansar.com/company/${encodeURIComponent(sym.toLowerCase())}`;
    const page = await axios.get(companyUrl, { headers: DEFAULT_HEADERS, timeout: timeoutMs });
    const $ = cheerio.load(page.data);
    const token = $('meta[name=_token]').attr('content') || '';
    const company = $('#companyid').text().trim();
    const symField = $('#symbol').text().trim() || sym;
    const sector = $('#sector').text().trim();
    if (!token || !company) return null;

    const cookies = (page.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
    const ajaxHeaders = {
      ...DEFAULT_HEADERS,
      'X-CSRF-Token': token,
      Cookie: cookies,
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Referer: companyUrl,
    };

    const [qtrRes, annRes] = await Promise.allSettled([
      axios.post('https://www.sharesansar.com/company-quarterly-report',
        new URLSearchParams({ company, symbol: symField, sector }).toString(),
        { headers: ajaxHeaders, timeout: timeoutMs }
      ),
      axios.post('https://www.sharesansar.com/company-announcements',
        new URLSearchParams({ company, symbol: symField, draw: '1', start: '0', length: '10' }).toString(),
        { headers: ajaxHeaders, timeout: timeoutMs }
      ),
    ]);

    const parsed = qtrRes.status === 'fulfilled'
      ? parseShareSansarQuarterlyHtml(qtrRes.value?.data, sector)
      : null;
    if (!parsed) return null;

    const annFlags = annRes.status === 'fulfilled'
      ? parseShareSansarAnnouncementsJson(annRes.value?.data)
      : { hasPendingRightShare: false, hasPromoterSellNotice: false, recentNotices: [] };

    const merged = {
      ...parsed,
      ...annFlags,
      reportDate: annFlags.recentNotices?.[0]?.date || null,
    };
    merged.healthGate = evaluateFundamentalHealthGate(merged);

    _deepQuarterCache.set(sym, { ts: Date.now(), data: merged });
    return merged;
  } catch (err) {
    const status = err?.response?.status;
    if (status === 403 || status === 429) {
      _shareSansarDeepBreakerUntil = Date.now() + 5 * 60 * 1000;
    }
    return null;
  }
}

/**
 * Parses a NEPSE BS fiscal quarter string (e.g. "Q1 2083/84") into a sortable key (e.g. 20831).
 */
function parseQuarterSortKey(fiscalQuarter) {
  const m = String(fiscalQuarter || '').match(/Q([1-4])\s*(20\d{2})/i);
  if (!m) return 0;
  return Number(m[2]) * 10 + Number(m[1]);
}

/**
 * Persists a verified quarterly summary into SQLite `scrip_quarterly_history` for multi-quarter QoQ/YoY tracking.
 */
export function upsertQuarterlyHistoryRow(db, sym, detail) {
  if (!db || !sym || !detail) return false;
  const quarter = String(detail.fiscalYear || detail.fiscalQuarter || detail.quarter || '').trim();
  if (!quarter || quarter === 'Latest Reported Period') return false;
  if (detail.eps == null && detail.bookValue == null && detail.bvps == null) return false;

  try {
    const bv = detail.bookValue ?? detail.bvps ?? null;
    const paidUp = detail.paidUpCapital != null && Number(detail.paidUpCapital) > 0 ? Number(detail.paidUpCapital) : null;
    const eps = detail.eps != null && Number.isFinite(Number(detail.eps)) ? Number(detail.eps) : null;
    const netProfit = detail.netProfit != null
      ? Number(detail.netProfit)
      : (paidUp && eps != null ? +(paidUp * (eps / 100)).toFixed(1) : null);
    const detailsPayload = {
      reserves: detail.reserves ?? null,
      retainedEarnings: detail.retainedEarnings ?? null,
      operatingIncome: detail.operatingIncome ?? null,
      electricitySales: detail.electricitySales ?? null,
      impairmentCharge: detail.impairmentCharge ?? null,
      financialExpenses: detail.financialExpenses ?? null,
      nonOperatingIncome: detail.nonOperatingIncome ?? null,
      nonOperatingGainPct: detail.nonOperatingGainPct ?? null,
      cdRatio: detail.cdRatio ?? null,
      costOfFunds: detail.costOfFunds ?? null,
      interestSpread: detail.interestSpread ?? null,
      currentRatio: detail.currentRatio ?? null,
      debtToEquity: detail.debtToEquity ?? null,
      interestCoverage: detail.interestCoverage ?? null,
      hasPendingRightShare: Boolean(detail.hasPendingRightShare),
      hasPromoterSellNotice: Boolean(detail.hasPromoterSellNotice),
      recentNotices: detail.recentNotices || [],
    };

    db.prepare(`
      INSERT INTO scrip_quarterly_history (
        symbol, fiscal_quarter, report_date, eps, bvps, pe, pbv, roe, npl, car,
        distributable_eps, paid_up_capital, net_profit, source, details_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(symbol, fiscal_quarter) DO UPDATE SET
        report_date = COALESCE(excluded.report_date, scrip_quarterly_history.report_date),
        eps = COALESCE(excluded.eps, scrip_quarterly_history.eps),
        bvps = COALESCE(excluded.bvps, scrip_quarterly_history.bvps),
        pe = COALESCE(excluded.pe, scrip_quarterly_history.pe),
        pbv = COALESCE(excluded.pbv, scrip_quarterly_history.pbv),
        roe = COALESCE(excluded.roe, scrip_quarterly_history.roe),
        npl = COALESCE(excluded.npl, scrip_quarterly_history.npl),
        car = COALESCE(excluded.car, scrip_quarterly_history.car),
        distributable_eps = COALESCE(excluded.distributable_eps, scrip_quarterly_history.distributable_eps),
        paid_up_capital = COALESCE(excluded.paid_up_capital, scrip_quarterly_history.paid_up_capital),
        net_profit = COALESCE(excluded.net_profit, scrip_quarterly_history.net_profit),
        source = COALESCE(excluded.source, scrip_quarterly_history.source),
        details_json = COALESCE(excluded.details_json, scrip_quarterly_history.details_json),
        updated_at = datetime('now')
    `).run(
      String(sym).toUpperCase(),
      quarter,
      detail.reportDate || detail.lastTradedOn || null,
      eps,
      bv != null ? Number(bv) : null,
      detail.pe != null ? Number(detail.pe) : null,
      detail.pbv != null ? Number(detail.pbv) : null,
      detail.roe != null ? Number(detail.roe) : null,
      detail.npl != null ? Number(detail.npl) : null,
      detail.car != null ? Number(detail.car) : null,
      detail.distributableEps != null ? Number(detail.distributableEps) : null,
      paidUp,
      netProfit,
      detail.source || 'NEPSE Disclosure',
      JSON.stringify(detailsPayload)
    );
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Reads stored multi-quarter fundamental history for a symbol from SQLite, sorted newest-first.
 */
export function getQuarterlyHistoryRows(db, sym) {
  if (!db || !sym) return [];
  try {
    const rows = db.prepare(`
      SELECT * FROM scrip_quarterly_history
      WHERE UPPER(symbol) = ?
      ORDER BY updated_at DESC
    `).all(String(sym).toUpperCase());
    return rows
      .map((r) => {
        let extra = {};
        try {
          if (r.details_json) extra = JSON.parse(r.details_json);
        } catch (_) {}
        return {
          ...extra,
          eps: r.eps,
          bookValue: r.bvps,
          pe: r.pe,
          pbv: r.pbv,
          roe: r.roe,
          npl: r.npl,
          car: r.car,
          distributableEps: r.distributable_eps,
          paidUpCapital: r.paid_up_capital,
          netProfit: r.net_profit,
          fiscalYear: r.fiscal_quarter,
          reportDate: r.report_date,
          source: r.source || 'SQLite scrip_quarterly_history',
        };
      })
      .sort((a, b) => parseQuarterSortKey(b.fiscalYear) - parseQuarterSortKey(a.fiscalYear));
  } catch (_) {
    return [];
  }
}

/**
 * Builds the canonical `/api/company/:symbol/quarterly-reports` response payload.
 * Accepts either a single baseDetail object or an array of quarterly entries (newest-first).
 */
export function buildQuarterlyReportPayload(sym, baseDetailOrList, { refDate = null } = {}) {
  const inputList = Array.isArray(baseDetailOrList) ? baseDetailOrList : [baseDetailOrList];
  const validItems = inputList.filter((d) => d && (d.eps != null || d.bookValue != null || d.bvps != null));

  if (validItems.length === 0) {
    return {
      symbol: sym,
      quarters: [],
      latest: null,
      qoqEpsDelta: null,
      qoqEpsDeltaPct: null,
      isAuthenticOnly: true,
    };
  }

  const toOptNum = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
  const seenQuarters = new Set();
  const quarters = [];

  for (const item of validItems) {
    const quarter = item.fiscalYear || item.fiscalQuarter || item.quarter || 'Latest Reported Period';
    if (seenQuarters.has(quarter)) continue;
    seenQuarters.add(quarter);

    const eps = toOptNum(item.eps);
    const bv = toOptNum(item.bookValue ?? item.bvps);
    const paidUp = item.paidUpCapital != null && Number(item.paidUpCapital) > 0
      ? Number(item.paidUpCapital)
      : null;
    const npl = toOptNum(item.npl);
    const car = toOptNum(item.car);
    const distributableEps = toOptNum(item.distributableEps);
    const roe = toOptNum(item.roe) ?? (eps !== null && bv !== null && bv > 0 ? +((eps / bv) * 100).toFixed(2) : null);
    const pe = toOptNum(item.pe);
    const pbv = toOptNum(item.pbv ?? item.pb);
    const netProfit = item.netProfit != null
      ? Number(item.netProfit)
      : (paidUp && eps != null ? +(paidUp * (eps / 100)).toFixed(1) : null);
    const netProfitCr = item.netProfitCr != null
      ? Number(item.netProfitCr)
      : (netProfit != null && Math.abs(netProfit) >= 1e7 ? +(netProfit / 1e7).toFixed(2) : null);

    const entry = {
      quarter,
      reportDate: item.reportDate || item.lastTradedOn || null,
      eps,
      netProfit,
      netProfitCr,
      paidUp,
      netWorth: bv,
      pe,
      pbv,
      npl,
      car,
      distributableEps,
      roe,
      cdRatio: toOptNum(item.cdRatio),
      costOfFunds: toOptNum(item.costOfFunds),
      interestSpread: toOptNum(item.interestSpread),
      impairmentCharge: toOptNum(item.impairmentCharge),
      retainedEarnings: toOptNum(item.retainedEarnings),
      reserves: toOptNum(item.reserves),
      operatingIncome: toOptNum(item.operatingIncome),
      electricitySales: toOptNum(item.electricitySales),
      financialExpenses: toOptNum(item.financialExpenses),
      nonOperatingIncome: toOptNum(item.nonOperatingIncome),
      nonOperatingGainPct: toOptNum(item.nonOperatingGainPct),
      debtToEquity: toOptNum(item.debtToEquity),
      interestCoverage: toOptNum(item.interestCoverage),
      currentRatio: toOptNum(item.currentRatio),
      hasPendingRightShare: Boolean(item.hasPendingRightShare),
      hasPromoterSellNotice: Boolean(item.hasPromoterSellNotice),
      recentNotices: Array.isArray(item.recentNotices) ? item.recentNotices : [],
      freshness: evaluateFundamentalFreshness(quarter, refDate),
      source: item.source || 'Authentic NEPSE / Regulatory Disclosure',
    };
    entry.healthGate = item.healthGate || evaluateFundamentalHealthGate(entry);
    quarters.push(entry);
  }

  quarters.sort((a, b) => parseQuarterSortKey(b.quarter) - parseQuarterSortKey(a.quarter));
  const latest = quarters[0] || null;
  const prev = quarters[1] || null;
  const qoqEpsDelta = (latest?.eps != null && prev?.eps != null) ? +(latest.eps - prev.eps).toFixed(2) : null;
  const qoqEpsDeltaPct = (qoqEpsDelta !== null && prev?.eps && prev.eps !== 0)
    ? +((qoqEpsDelta / Math.abs(prev.eps)) * 100).toFixed(1)
    : null;

  return {
    symbol: sym,
    quarters,
    latest,
    qoqEpsDelta,
    qoqEpsDeltaPct,
    isAuthenticOnly: true,
  };
}
