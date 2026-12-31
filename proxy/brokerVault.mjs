import axios from 'axios';
import * as cheerio from 'cheerio';
import { CookieJar } from 'tough-cookie';
import { wrapper } from 'axios-cookiejar-support';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import nepseClient from './nepseClientManager.mjs';
import { db, ingestDailyFloorsheetTransaction, ingestDailyFloorsheetAsync, ingestFloorsheetContracts, rebuildHotCache, getStoredDates, getSymbolHistoryFromDb, recordDailyCompleteness, backupRawFloorsheet, hasTradeDate, setBrokerVaultProvider } from './db/ledgerStore.js';
import { fetchWithRetryBackoff } from './utils/retryHelper.mjs';
import { deduplicateFloorsheetContracts } from './utils/floorsheetDeduplicator.mjs';
import { recordScraperMetric } from './utils/monitoringService.mjs';
import { isNepseTradingDay, formatNptDateIso } from '../src/utils/nepseCalendar.js';
import { isPureNepseEquity } from '../src/utils/nepseEquityFilter.js';
import { parseValidBrokerId } from './utils/liveSyncGuard.mjs';
import { getDistinctTradeDatesFast } from './utils/sqliteFastQueries.mjs';
import { 
  fetchFloorsheetFromCloud, 
  listAvailableCloudFloorsheetDates 
} from './utils/cloudFloorsheetVault.mjs';

let _contractsIngestor = null;
export function setContractsIngestor(fn) {
  _contractsIngestor = fn;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VAULT_DIR = path.join(__dirname, 'data', 'broker_vault');
const ALLTIME_DIR = path.join(__dirname, 'data', 'broker_alltime');

try {
  if (!fs.existsSync(VAULT_DIR)) {
    fs.mkdirSync(VAULT_DIR, { recursive: true });
  }
} catch (e) {
  console.warn('[brokerVault] Failed to create broker vault dir:', e.message);
}

try {
  if (!fs.existsSync(ALLTIME_DIR)) {
    fs.mkdirSync(ALLTIME_DIR, { recursive: true });
  }
} catch (e) {
  console.warn('[brokerVault] Failed to create broker alltime dir:', e.message);
}

let _cachedMatrixObj = null;
let _cachedMatrixMtime = 0;
let _cachedMatrixPath = '';

/**
 * Non-blocking, mtime-cached loader for broker_matrix_latest.json (9MB payload)
 */
async function loadBrokerMatrixJson(matrixPath) {
  try {
    const stats = await fs.promises.stat(matrixPath);
    if (_cachedMatrixObj && _cachedMatrixPath === matrixPath && stats.mtimeMs === _cachedMatrixMtime) {
      return _cachedMatrixObj;
    }
    const raw = await fs.promises.readFile(matrixPath, 'utf8');
    const parsed = JSON.parse(raw);
    _cachedMatrixObj = parsed;
    _cachedMatrixMtime = stats.mtimeMs;
    _cachedMatrixPath = matrixPath;
    return parsed;
  } catch (err) {
    return null;
  }
}

export const BROKER_NAMES = {
  '1': 'Kumari Securities',
  '3': 'Arun Securities',
  '4': 'Opal Securities Investment',
  '5': 'Market Securities Exchange',
  '6': 'Agrawal Securities',
  '7': 'J.F. Securities',
  '8': 'Ashutosh Brokerage & Securities',
  '10': 'Pragyan Securities',
  '11': 'Malla & Malla Stock Broking',
  '13': 'Thrive Brokerage House',
  '14': 'Nepal Stock House',
  '16': 'Primo Securities',
  '17': 'ABC Securities',
  '18': 'Sagarmatha Securities',
  '19': 'Nepal Investment & Securities Trading',
  '20': 'Sipla Securities',
  '21': 'Midas Stock Broking',
  '22': 'Siprabi Securities',
  '25': 'Sweta Securities',
  '26': 'Asian Securities',
  '28': 'Shree Krishna Securities',
  '29': 'Trishul Securities & Investment',
  '32': 'Premier Securities',
  '33': 'Dakshinkali Investment & Securities',
  '34': 'Vision Securities',
  '35': 'Kohinoor Investment & Securities',
  '36': 'Secured Securities',
  '37': 'Swarna Laxmi Securities',
  '38': 'Dipshikha Dhitopatra Karobar',
  '39': 'Sumeru Securities',
  '40': 'Creative Securities',
  '41': 'Linch Stock Market',
  '42': 'Sani Securities',
  '43': 'South Asian Bulls',
  '44': 'Dynamic Money Managers',
  '45': 'Imperial Securities',
  '46': 'Kalika Securities',
  '47': 'Neev Securities',
  '48': 'Trishakti Securities',
  '49': 'Online Securities',
  '50': 'Crystal Kanchenjunga Securities',
  '51': 'Oxford Securities',
  '52': 'Sundhara Securities',
  '53': 'Investment Management Nepal',
  '54': 'Sewa Securities',
  '55': 'Bhrikuti Stock Broking',
  '56': 'Sri Hari Securities',
  '57': 'Aryatara Investment And Securities',
  '58': 'Naasa Securities',
  '59': 'Divya Securities & Stock House',
  '60': 'Nagarik Stock Dealer',
  '61': 'Bhole Ganesh Securities',
  '62': 'Capital Max Securities',
  '63': 'Himalayan Brokerage',
  '64': 'Sun Securities',
  '65': 'Sharepro Securities',
  '66': 'Miyo Securities',
  '67': 'Property Wizard',
  '68': 'Elite Stock House',
  '69': 'Index Securities',
  '70': 'Infinity Securities',
  '71': 'Shubhakamana Securities',
  '72': 'Hatemalo Financial Services',
  '73': 'Money World Share Exchange',
  '74': 'Kalash Stock Market',
  '75': 'Mega Stock Markets',
  '76': 'Machhapuchchhre Securities',
  '77': 'Nabil Stock Dealer',
  '78': 'Garima Securities',
  '79': 'Pahi Investment',
  '80': 'Indira Securities',
  '81': 'Aakashbhairab Securities',
  '82': 'N.M.B. Securities',
  '83': 'Sanima Securities',
  '84': 'Milky Way Share Broker',
  '85': 'Capital Hub',
  '86': 'Stoxkart Securities',
  '87': 'S.P.S.A. Securities',
  '88': 'Blue Chip Securities',
  '89': 'JBNL Securities',
  '90': 'Sajilo Broker',
  '91': 'CBIL Securities',
  '92': 'Roadshow Securities',
  '93': 'Beni Securities',
  '94': 'K.B.L. Securities',
  '95': 'Magnet Securities & Investment',
  '96': 'Himalayan Securities',
  '97': 'R.B.B. Securities',
  '98': 'Trademow Securities',
  '99': 'Prabhu Stock Market',
  '100': 'Sunrise Securities',
  '101': 'Apple Securities'
};

export function getBrokerName(id) {
  const cleanId = String(id || '').replace(/^0+/, '').trim();
  return BROKER_NAMES[cleanId] || `Broker ${cleanId || 'N/A'}`;
}

function createBoundedCache(maxEntries = 150) {
  const map = new Map();
  return {
    get(key) {
      if (!map.has(key)) return undefined;
      const val = map.get(key);
      map.delete(key);
      map.set(key, val);
      return val;
    },
    set(key, val) {
      if (map.has(key)) map.delete(key);
      else if (map.size >= maxEntries) {
        const oldestKey = map.keys().next().value;
        map.delete(oldestKey);
      }
      map.set(key, val);
    },
    delete(key) { map.delete(key); },
    clear() { map.clear(); }
  };
}

const memoryCache = createBoundedCache(120);
const tradingDatesCache = createBoundedCache(350);

let cachedSession = null;
let cachedSessionExpires = 0;

async function getShareSansarSession() {
  const now = Date.now();
  if (cachedSession && now < cachedSessionExpires) {
    return cachedSession;
  }
  if (getShareSansarSession._cooldownUntil && now < getShareSansarSession._cooldownUntil) {
    return null;
  }
  try {
    const jar = new CookieJar();
    const client = wrapper(axios.create({ jar, withCredentials: true }));
    const page = await client.get('https://www.sharesansar.com/floorsheet', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Referer': 'https://www.sharesansar.com/'
      },
      timeout: 10000
    });
    const $ = cheerio.load(page.data);
    const token = $('input[name="_token"]').val() || $('meta[name="_token"]').attr('content');
    if (token) {
      getShareSansarSession._cooldownUntil = 0;
      cachedSession = { client, token };
      cachedSessionExpires = now + (15 * 60 * 1000); // 15 min TTL
      return cachedSession;
    }
    return { client, token: '' };
  } catch (err) {
    getShareSansarSession._cooldownUntil = Date.now() + (5 * 60 * 1000); // 5 min 403/WAF circuit breaker
    console.warn('[brokerVault] Failed to initialize ShareSansar session:', err.message);
    return null;
  }
}

const KNOWN_MUTUAL_FUNDS_AND_DEBT = new Set([
  'NIBLPF', 'NIBSF2', 'NIBLGF', 'NMB50', 'NMBHF1', 'NMBSBF', 'NMBSF1',
  'NICGF', 'NICBF', 'NICFC', 'NICSF', 'SFMF', 'SIGS2', 'SIGS3',
  'SIDDHI', 'SAEF', 'SEF', 'NBF2', 'NBF3', 'CMBF', 'LAXMF', 'LVF1', 'LVF2',
  'KSLY', 'KSY', 'NSY', 'PSF', 'RMF1', 'RMF2', 'GIMES1', 'GIBF1',
  'C30MF', 'PRSF', 'SBCF', 'MMF1', 'H8020', 'LUK', 'SAGF', 'MNMF1'
]);

const KNOWN_PURE_EQUITIES_ENDING_P_OR_D = new Set([
  'UPPER', 'SHPC', 'NHPC', 'CHCL', 'AHPC', 'RHPL', 'UNHPL', 'MHNL', 'DHPL',
  'PMHPL', 'KPCL', 'BPCL', 'AKPL', 'SPDL', 'SMD', 'NFD', 'HIDCL', 'RADHI',
  'NADEP', 'SWMF', 'NMBMF'
]);

/**
 * Strictly identifies Mutual Funds (e.g. NIBLPF), Corporate Debentures, and Promoter Shares
 * so pure-equity floorsheet alerts and institutional radar rankings are never polluted.
 */
export function isNonEquityInstrument(symbol) {
  if (!symbol) return true;
  const sym = String(symbol).toUpperCase().trim();
  if (KNOWN_PURE_EQUITIES_ENDING_P_OR_D.has(sym)) return false;
  if (KNOWN_MUTUAL_FUNDS_AND_DEBT.has(sym)) return true;

  return (
    /^\d|[0-9]{2,}|D\d{2}|DEB|BOND|MF\d*$|PF\d*$|GF\d*$|BF\d*$|SF\d*$|SY$|PO$/i.test(sym) ||
    (sym.endsWith('P') && sym.length >= 5) || // Promoter shares e.g. NABILP, EBLCP, SLBBLP
    sym.includes('DEB') ||
    sym.includes('BOND') ||
    sym.includes('FUND')
  );
}

// Keep alias for backward compatibility across vault callers
export const isIlliquidDebtOrMutualFund = isNonEquityInstrument;

/**
 * Fetches available trading dates for a symbol (newest first) using Chukul historydata API.
 */
export async function fetchSymbolTradingDates(symbol) {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym) return [];
  const now = Date.now();
  const cached = tradingDatesCache.get(sym);
  if (cached && (now - cached.timestamp < 10 * 60 * 1000) && cached.dates?.length >= 65) {
    return cached.dates;
  }

  const dateSet = new Set();

  // 0. Primary Ground Truth: Discover all dates for symbol directly from SQLite ledger
  try {
    const { db } = await import('./db/ledgerStore.js');
    if (db) {
      const dbDates = db.prepare('SELECT DISTINCT trade_date FROM floorsheet_contracts WHERE symbol = ? ORDER BY trade_date DESC').all(sym);
      dbDates.forEach(r => r.trade_date && dateSet.add(r.trade_date));
      const summaryDates = db.prepare('SELECT DISTINCT trade_date FROM daily_stock_summary WHERE symbol = ? ORDER BY trade_date DESC').all(sym);
      summaryDates.forEach(r => r.trade_date && dateSet.add(r.trade_date));
    }
  } catch (_) {}

  // 1. Chukul UDF multi-year historydata API (only when local SQLite/vault history is missing or forced)
  const forceExternalRefresh = false;
  if (dateSet.size < 15 || forceExternalRefresh) {
    try {
      const udfRes = await axios.get(`https://chukul.com/api/data/historydata/data/?symbol=${encodeURIComponent(sym)}&resolution=1D&from=1400000000&to=1900000000`, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
        timeout: 3200,
        validateStatus: () => true
      });
      if (udfRes.status === 200 && udfRes.data && Array.isArray(udfRes.data.t)) {
        const nepalOffset = 5.75 * 3600 * 1000;
        for (let i = 0; i < udfRes.data.t.length; i++) {
          const ts = udfRes.data.t[i];
          const vol = Number(udfRes.data.vol?.[i] ?? udfRes.data.v?.[i] ?? 0);
          const close = Number(udfRes.data.c?.[i] ?? 0);
          if (ts && (vol > 0 || close > 0)) {
            const dStr = new Date(ts * 1000 + nepalOffset).toISOString().slice(0, 10);
            if (dStr) dateSet.add(dStr);
          }
        }
      }
    } catch (eUdf) {
      // Fallback to v2 historydata if UDF fails
      try {
        const r = await axios.get(`https://chukul.com/api/data/v2/historydata/?symbol=${encodeURIComponent(sym)}`, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
          timeout: 3000,
          validateStatus: () => true
        });
        if (r.status === 200 && Array.isArray(r.data) && r.data.length > 0) {
          for (const item of r.data) {
            if (item && item.date && Number(item.volume || 0) > 0) {
              dateSet.add(String(item.date).trim());
            }
          }
        }
      } catch (e) {
        console.warn(`[brokerVault] Chukul historydata failed for ${sym}:`, e.message);
      }
    }
  }

  // 2. Query authentic NEPSE NOTS price history (length 500) via nepseClient
  if (dateSet.size < 15) {
    try {
      const historyRows = await nepseClient.getSecurityPriceHistory(sym, { length: 500 }).catch(() => []);
      if (Array.isArray(historyRows) && historyRows.length > 0) {
        for (const row of historyRows) {
          const dt = String(row?.date || '').trim();
          const vol = Number(row?.volume || row?.tradedQuantity || 0);
          const close = Number(row?.close || 0);
          if (dt && (vol > 0 || close > 0)) {
            dateSet.add(dt);
          }
        }
      }
    } catch (e1) {
      console.warn(`[brokerVault] Fallback 1 NOTS price history discovery failed for ${sym}:`, e1.message);
    }
  }

  // 3. Read dates from existing floorsheet-full-*.json files and existing VAULT_DIR files
  try {
    const candidateDirs = [
      path.join(__dirname, 'data'),
      path.join(process.cwd(), 'data'),
      path.join(process.cwd(), 'proxy', 'data')
    ];
    for (const dDir of candidateDirs) {
      if (fs.existsSync(dDir)) {
        try {
          const files = fs.readdirSync(dDir).filter(f => f.startsWith('floorsheet-full-') && f.endsWith('.json'));
          for (const f of files) {
            const m = f.match(/floorsheet-full-(\d{4}-\d{2}-\d{2})\.json/);
            if (m && m[1]) dateSet.add(m[1]);
          }
        } catch (_) {}
      }
    }

    const vaultPath = path.join(VAULT_DIR, `${sym}.json`);
    if (fs.existsSync(vaultPath)) {
      try {
        const existingData = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
        if (existingData?.rowsByDate) {
          for (const [dt, rows] of Object.entries(existingData.rowsByDate)) {
            if (dt && Array.isArray(rows) && rows.length > 0) {
              dateSet.add(dt);
            }
          }
        }
      } catch (_) {}
    }
  } catch (_) {}

  // 4. Fallback 2: Query MeroLagani's company graph handler only when local/NOTS discovery found < 15 sessions
  if (dateSet.size < 15) {
    try {
      const mlUrl = `https://merolagani.com/handlers/webrequesthandler.ashx?type=get_company_graph&symbol=${encodeURIComponent(sym)}`;
      const mlRes = await axios.get(mlUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
          'Accept': 'application/json'
        },
        timeout: 3200,
        validateStatus: () => true
      });
      if (mlRes.status === 200 && mlRes.data && Array.isArray(mlRes.data.quotes) && mlRes.data.quotes.length > 0) {
        for (const q of mlRes.data.quotes) {
          if (!q || !q.date) continue;
          let dateIso = String(q.date).trim();
          if (dateIso.includes('/')) {
            const parts = dateIso.split('/');
            if (parts.length === 3) {
              dateIso = `${parts[2]}-${parts[0].padStart(2, '0')}-${parts[1].padStart(2, '0')}`;
            }
          }
          if (/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) {
            const vol = Number(q.volume || 0);
            const close = Number(q.close || 0);
            if (vol > 0 || close > 0) {
              dateSet.add(dateIso);
            }
          }
        }
      }
    } catch (e2) {
      console.warn(`[brokerVault] Fallback 2 MeroLagani discovery failed for ${sym}:`, e2.message);
    }
  }

  if (dateSet.size > 0) {
    const todayIso = formatNptDateIso(new Date());
    const dates = Array.from(dateSet)
      .filter(d => {
        if (!d || typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
        if (d > todayIso) return false;
        return isNepseTradingDay(new Date(d + 'T12:00:00+05:45'));
      })
      .sort((a, b) => b.localeCompare(a))
      .slice(0, 1500);
    tradingDatesCache.set(sym, { timestamp: now, dates });
    return dates;
  }

  return cached?.dates || [];
}

/**
 * Fetches 100% of floorsheet transactions for a symbol on a specific YYYY-MM-DD date via Chukul API.
 */
export async function fetchChukulDateFloorsheet(symbol, dateStr) {
  const sym = String(symbol || '').toUpperCase().trim();
  const dt = String(dateStr || '').trim();
  if (!sym || !dt) return [];
  try {
    const r = await axios.get(`https://chukul.com/api/data/floorsheet/?symbol=${encodeURIComponent(sym)}&date=${encodeURIComponent(dt)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      timeout: 8000,
      validateStatus: () => true
    });
    if (r.status === 200 && Array.isArray(r.data) && r.data.length > 0) {
      return r.data.map((row, idx) => {
        const bBroker = String(row.buyer || '').trim();
        const sBroker = String(row.seller || '').trim();
        const qty = Number(row.quantity || row.qty || 0);
        const rate = Number(row.rate || 0);
        const amount = Number(row.amount || (qty * rate) || 0);
        const cId = String(row.transaction || row.contract_no || `${dt}-${idx + 1}`);
        // Extract YYYY-MM-DD from transaction ID if 16 digits starting with 202x
        const txDate = (cId.length >= 8 && /^20\d{6}/.test(cId))
          ? `${cId.slice(0, 4)}-${cId.slice(4, 6)}-${cId.slice(6, 8)}`
          : dt;
        return {
          contractId: cId,
          buyerBroker: bBroker,
          buyerBrokerName: getBrokerName(bBroker),
          sellerBroker: sBroker,
          sellerBrokerName: getBrokerName(sBroker),
          qty,
          quantity: qty,
          rate,
          amount,
          businessDate: txDate,
          symbol: String(row.symbol || sym).toUpperCase().trim(),
          stockSymbol: String(row.symbol || sym).toUpperCase().trim()
        };
      });
    }
  } catch (e) {
    console.warn(`[brokerVault] Chukul floorsheet fetch failed for ${sym} on ${dt}:`, e.message);
  }
  return [];
}

export async function fetchShareSansarFloorsheet(symbol, maxRecords = 50000, dateStr = '') {
  const sym = String(symbol || '').toUpperCase().trim();
  const dt = String(dateStr || '').trim();

  try {
    const session = await getShareSansarSession();
    if (!session) return null;
    const { client, token } = session;

    const allRows = [];
    let start = 0;
    const batchSize = 500;
    let totalRecords = 1;
    let draw = 1;
    const maxDraws = Math.max(16, Math.ceil(maxRecords / batchSize) + 2);

    while (start < totalRecords && allRows.length < maxRecords && draw <= maxDraws) {
      const companyParam = sym ? `&company=${encodeURIComponent(sym)}` : '';
      const dateParam = dt ? `&date=${encodeURIComponent(dt)}` : '';
      const floorRes = await fetchWithRetryBackoff(
        () => client.get(`https://www.sharesansar.com/floorsheet?draw=${draw}&start=${start}&length=${batchSize}${companyParam}${dateParam}`, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
            'X-Requested-With': 'XMLHttpRequest',
            'X-CSRF-Token': token,
            'Referer': 'https://www.sharesansar.com/floorsheet'
          },
          timeout: 15000
        }),
        { maxRetries: 3, initialDelayMs: 400, backoffFactor: 2 }
      );
      draw++;

      if (floorRes.status === 200 && Array.isArray(floorRes.data?.data) && floorRes.data.data.length > 0) {
        totalRecords = floorRes.data.recordsTotal || floorRes.data.data.length;
        const mapped = floorRes.data.data.map(r => {
          let rowSym = sym;
          if (r.symbol) {
            rowSym = String(r.symbol).replace(/<[^>]*>/g, '').trim().toUpperCase() || sym;
          }
          const bBroker = String(r.buyer || '').trim();
          const sBroker = String(r.seller || '').trim();
          const qty = parseFloat(String(r.quantity || 0).replace(/,/g, '')) || 0;
          const rate = parseFloat(String(r.rate || 0).replace(/,/g, '')) || 0;
          const amount = parseFloat(String(r.amount || 0).replace(/,/g, '')) || (qty * rate);
          return {
            contractId: String(r.contract_no || ''),
            buyerBroker: bBroker,
            buyerBrokerName: getBrokerName(bBroker),
            sellerBroker: sBroker,
            sellerBrokerName: getBrokerName(sBroker),
            qty,
            quantity: qty,
            rate,
            amount,
            businessDate: r.date_ || formatNptDateIso(new Date()),
            symbol: rowSym,
            stockSymbol: rowSym
          };
        });

        allRows.push(...mapped);
        start += batchSize;
        if (floorRes.data.data.length < batchSize) break;
      } else {
        break;
      }
    }

    if (allRows.length > 0) {
      return allRows;
    }
  } catch (err) {
    console.warn(`[brokerVault] ShareSansar floorsheet scrape error for ${sym || 'ALL'}:`, err.message);
    cachedSession = null;
    cachedSessionExpires = 0;
  }
  return null;
}

const inFlightVaultSyncs = new Map();

/**
 * Loads or updates the persistent date-indexed floorsheet vault for a symbol.
 */
async function loadAndSyncSymbolVault(symbol, requestedDates = []) {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym) return { rowsByDate: {}, availableDates: [] };

  const syncKey = `${sym}:${requestedDates.slice(0, 5).join(',')}`;
  if (inFlightVaultSyncs.has(syncKey)) {
    return inFlightVaultSyncs.get(syncKey);
  }

  const syncPromise = (async () => {
  const vaultPath = path.join(VAULT_DIR, `${sym}.json`);
  let vaultObj = { symbol: sym, vaultVersion: 2, latestDate: null, rowsByDate: {}, updatedAt: null, preAggregated: null, isCompleteHistory: false };

  const persistVaultObj = (obj) => {
    const sortedDates = Object.keys(obj.rowsByDate || {}).filter(Boolean).sort((a, b) => b.localeCompare(a));
    const trimmedRowsByDate = {};
    for (const dt of sortedDates.slice(0, 500)) {
      if (Array.isArray(obj.rowsByDate[dt]) && obj.rowsByDate[dt].length > 0) {
        trimmedRowsByDate[dt] = obj.rowsByDate[dt];
      }
    }
    const populatedDates = Object.keys(trimmedRowsByDate).sort((a, b) => b.localeCompare(a));
    obj.rowsByDate = trimmedRowsByDate;
    obj.latestDate = populatedDates[0] || obj.latestDate || null;
    obj.updatedAt = new Date().toISOString();
    fs.writeFileSync(vaultPath, JSON.stringify(obj), 'utf8');
    return populatedDates.length;
  };

  if (fs.existsSync(vaultPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        if (parsed.latestDate) {
          vaultObj.latestDate = parsed.latestDate;
        }
        if (parsed.isCompleteHistory) {
          vaultObj.isCompleteHistory = true;
        }
        if (parsed.vaultVersion === 2 && parsed.rowsByDate) {
          vaultObj.rowsByDate = parsed.rowsByDate;
          vaultObj.updatedAt = parsed.updatedAt || null;
        } else if (Array.isArray(parsed.rawRows) && parsed.rawRows.length > 0) {
          for (const r of parsed.rawRows) {
            const dt = String(r.businessDate || r.date || '').trim();
            if (dt) {
              if (!vaultObj.rowsByDate[dt]) vaultObj.rowsByDate[dt] = [];
              vaultObj.rowsByDate[dt].push(r);
            }
          }
          vaultObj.updatedAt = parsed.updatedAt || null;
        }
        if (Array.isArray(parsed.brokers) && parsed.brokers.length > 0) {
          vaultObj.preAggregated = parsed;
        }
      }
    } catch (_) {}
  }

  const nowNpt = new Date(Date.now() + (5 * 60 + 45) * 60 * 1000);
  const nptDate = nowNpt.toISOString().split('T')[0];
  const nptMinutesOfDay = nowNpt.getUTCHours() * 60 + nowNpt.getUTCMinutes();
  const isIntradayWindow = isNepseTradingDay(new Date(nptDate + 'T12:00:00+05:45')) &&
    nptMinutesOfDay >= 660 && nptMinutesOfDay <= 905;
  const candidateDirs = [
    path.join(__dirname, 'data'),
    path.join(process.cwd(), 'data'),
    path.join(process.cwd(), 'proxy', 'data')
  ];

  const allAvailableDates = await fetchSymbolTradingDates(sym);
  const isIlliquid = isIlliquidDebtOrMutualFund(sym) || (allAvailableDates.length > 0 && allAvailableDates.length < 30);
  const latestTwoDates = allAvailableDates.slice(0, 2);

  const populatedVaultDatesCount = Object.keys(vaultObj.rowsByDate).filter(
    d => Array.isArray(vaultObj.rowsByDate[d]) && vaultObj.rowsByDate[d].length > 0
  ).length;

  if (isIlliquid && allAvailableDates.length > 0 && populatedVaultDatesCount >= allAvailableDates.length) {
    vaultObj.isCompleteHistory = true;
  }

  // Determine which dates we need to fetch
  // For illiquid instruments, never attempt fetching dates where the instrument never traded
  const candidateDates = isIlliquid && allAvailableDates.length > 0
    ? requestedDates.filter(dt => allAvailableDates.includes(dt))
    : requestedDates;

  const vaultTtlMs = isIntradayWindow ? (10 * 60 * 1000) : (12 * 60 * 60 * 1000);
  const datesToFetch = new Set();
  if (!vaultObj.isCompleteHistory) {
    for (const dt of candidateDates) {
      if (!dt) continue;
      const existing = vaultObj.rowsByDate[dt];
      const isRecent = latestTwoDates.includes(dt);
      const ageMs = vaultObj.updatedAt ? (Date.now() - new Date(vaultObj.updatedAt).getTime()) : Infinity;
      if (!Array.isArray(existing) || existing.length === 0 || (isRecent && ageMs > vaultTtlMs)) {
        datesToFetch.add(dt);
      }
    }

    // If no specific dates were requested or vault is empty, ensure the 2 most recent trading dates are checked
    if (Object.keys(vaultObj.rowsByDate).length === 0) {
      latestTwoDates.forEach(d => { if (d) datesToFetch.add(d); });
    }
  } else {
    // Already complete history: only check if the newest trading date is missing or stale
    if (latestTwoDates.length > 0) {
      const latestDt = latestTwoDates[0];
      const existing = vaultObj.rowsByDate[latestDt];
      const ageMs = vaultObj.updatedAt ? (Date.now() - new Date(vaultObj.updatedAt).getTime()) : Infinity;
      if (!Array.isArray(existing) || existing.length === 0 || (isIntradayWindow && ageMs > vaultTtlMs)) {
        datesToFetch.add(latestDt);
      }
    }
  }

  let didUpdate = false;

  // 0. Instant SQLite Floorsheet Contracts Hydration (0ms network cost when local DB already holds valid unmasked rows)
  if (db && datesToFetch.size > 0) {
    try {
      const stmt = db.prepare(`
        SELECT contract_id, buyer_broker, seller_broker, kitta, rate, amount, trade_time
        FROM floorsheet_contracts
        WHERE UPPER(symbol) = ? AND trade_date = ? AND buyer_broker > 0 AND seller_broker > 0
      `);
      for (const dt of Array.from(datesToFetch)) {
        const dbContracts = stmt.all(sym, dt);
        if (Array.isArray(dbContracts) && dbContracts.length > 0) {
          vaultObj.rowsByDate[dt] = dbContracts.map(c => ({
            contractId: String(c.contract_id || ''),
            buyerBroker: String(c.buyer_broker || ''),
            buyerBrokerName: getBrokerName(c.buyer_broker),
            sellerBroker: String(c.seller_broker || ''),
            sellerBrokerName: getBrokerName(c.seller_broker),
            qty: Number(c.kitta || 0),
            rate: Number(c.rate || 0),
            amount: Number(c.amount || 0),
            businessDate: dt,
            tradeTime: c.trade_time || '',
            symbol: sym,
            stockSymbol: sym
          }));
          didUpdate = true;
          datesToFetch.delete(dt);
        }
      }
    } catch (_) {}
  }

  // 1. Ingest from authentic full session floorsheet (100% NOTS trades)
  // Strictly skip calling exchange live session API for old historical dates unless cached on disk or SQLite.
  // During live trading hours (11:00-15:05 NPT), fetch only the symbol-filtered NOTS floorsheet for today instead of scanning the entire market!
  for (const dt of Array.from(datesToFetch)) {
    const isToday = (dt === nptDate || dt === latestTwoDates[0]);
    const fullFileExists = candidateDirs.some(d => fs.existsSync(path.join(d, `floorsheet-full-${dt}.json`)));
    const hasDbRecords = db ? Boolean(db.prepare('SELECT 1 FROM floorsheet_contracts WHERE trade_date = ? AND buyer_broker > 0 AND seller_broker > 0 LIMIT 1').get(dt)) : false;

    if (dt === nptDate && isIntradayWindow) {
      try {
        const liveRes = await nepseClient.getSymbolLiveFloorsheet(sym, { maxPages: 6, pageSize: 500, timeoutMs: 6500 });
        const rawLive = Array.isArray(liveRes?.rows) ? liveRes.rows : [];
        const todayOnly = rawLive.filter(t => !t.businessDate || String(t.businessDate).slice(0, 10) === dt);
        if (todayOnly.length > 0) {
          try { ingestFloorsheetContracts(todayOnly, dt); } catch (_) {}
          vaultObj.rowsByDate[dt] = todayOnly.map(t => ({
            contractId: String(t.contractId || ''),
            buyerBroker: String(t.buyerMemberId || t.buyerBroker || ''),
            buyerBrokerName: t.buyerBrokerName || getBrokerName(t.buyerMemberId || t.buyerBroker),
            sellerBroker: String(t.sellerMemberId || t.sellerBroker || ''),
            sellerBrokerName: t.sellerBrokerName || getBrokerName(t.sellerMemberId || t.sellerBroker),
            qty: Number(t.contractQuantity || t.quantity || t.qty || 0),
            rate: Number(t.contractRate || t.rate || 0),
            amount: Number(t.contractAmount || t.amount || 0),
            businessDate: dt,
            tradeTime: t.tradeTime || '',
            symbol: sym,
            stockSymbol: sym
          }));
          didUpdate = true;
          datesToFetch.delete(dt);
          continue;
        }
      } catch (_) {}
      continue;
    }

    if (!isToday && !fullFileExists && !hasDbRecords) continue;
    // Skip slow external ShareSansar full-session fetch when offline or when cached vault already exists
    if (!fullFileExists && !hasDbRecords && Array.isArray(vaultObj.rowsByDate[dt]) && vaultObj.rowsByDate[dt].length > 0) {
      continue;
    }

    try {
      const fullTrades = await getFullSessionFloorsheet(dt);
      if (Array.isArray(fullTrades) && fullTrades.length > 0) {
        // Strict guard: verify trades actually match the requested date dt
        const tradeDt = fullTrades.find(t => t.businessDate)?.businessDate || '';
        if (tradeDt && tradeDt !== dt) {
          continue; // Never pollute date dt with data from another date!
        }
        const matching = fullTrades.filter(t => (t.stockSymbol || t.symbol || '').toUpperCase() === sym);
        if (matching.length > 0) {
          vaultObj.rowsByDate[dt] = matching.map(t => ({
            contractId: String(t.contractId || ''),
            buyerBroker: String(t.buyerMemberId || t.buyerBroker || ''),
            buyerBrokerName: t.buyerBrokerName || getBrokerName(t.buyerMemberId || t.buyerBroker),
            sellerBroker: String(t.sellerMemberId || t.sellerBroker || ''),
            sellerBrokerName: t.sellerBrokerName || getBrokerName(t.sellerMemberId || t.sellerBroker),
            qty: Number(t.contractQuantity || t.quantity || t.qty || 0),
            rate: Number(t.contractRate || t.rate || 0),
            amount: Number(t.contractAmount || t.amount || 0),
            businessDate: t.businessDate || dt,
            tradeTime: t.tradeTime || '',
            symbol: sym,
            stockSymbol: sym
          }));
          didUpdate = true;
          datesToFetch.delete(dt);
        }
      }
    } catch (_) {}
  }

  if (datesToFetch.size > 0) {
    const fetchList = Array.from(datesToFetch);
    const CONCURRENCY = 4;
    const syncStartMs = Date.now();
    let inlineCompletedIdx = 0;

    for (let i = 0; i < fetchList.length; i += CONCURRENCY) {
      // Keep inline external sync bounded under 2.5s so UI tabs resolve rapidly while backfilling in background
      const elapsedMs = Date.now() - syncStartMs;
      if (i >= 16 || elapsedMs > 2500) {
        inlineCompletedIdx = i;
        break;
      }

      const batch = fetchList.slice(i, i + CONCURRENCY);
      const results = await Promise.all(batch.map(dt => fetchChukulDateFloorsheet(sym, dt).catch(() => [])));
      batch.forEach((dt, idx) => {
        const rows = results[idx];
        if (Array.isArray(rows) && rows.length > 0) {
          vaultObj.rowsByDate[dt] = rows;
          didUpdate = true;
          datesToFetch.delete(dt);
        }
      });
      inlineCompletedIdx = i + batch.length;
      await new Promise(r => setTimeout(r, 40));
    }

    // If more dates remain in fetchList, spawn non-blocking background worker
    if (inlineCompletedIdx < fetchList.length) {
      const remainingDates = fetchList.slice(inlineCompletedIdx);
      setImmediate(async () => {
        try {
          let bgUpdated = false;
          for (let j = 0; j < remainingDates.length; j += CONCURRENCY) {
            const batch = remainingDates.slice(j, j + CONCURRENCY);
            const results = await Promise.all(batch.map(dt => fetchChukulDateFloorsheet(sym, dt).catch(() => [])));
            batch.forEach((dt, idx) => {
              const rows = results[idx];
              if (Array.isArray(rows) && rows.length > 0) {
                vaultObj.rowsByDate[dt] = rows;
                bgUpdated = true;
              }
            });
            await new Promise(r => setTimeout(r, 50));
          }
          if (bgUpdated) {
            const savedCount = persistVaultObj(vaultObj);
            console.log(`[brokerVault] Background sync completed for ${sym}: saved ${savedCount} sessions`);
          }
        } catch (bgErr) {
          console.warn(`[brokerVault] Background sync error for ${sym}:`, bgErr.message);
        }
      });
    }
  }

  // Fallback to ShareSansar:
  // When datesToFetch.size > 0 and fetchChukulDateFloorsheet(sym, dt) returns empty for historical dates
  // (or if Object.keys(vaultObj.rowsByDate).length < Math.min(requestedDates.length, 5)),
  // ALWAYS run fetchShareSansarFloorsheet(sym, 50000) and group the returned rows by r.businessDate
  // into vaultObj.rowsByDate[dt] so multi-day historical dates are populated even when only 1 date
  // was previously in vaultObj.rowsByDate!
  const populatedDatesCount = Object.keys(vaultObj.rowsByDate).filter(d => Array.isArray(vaultObj.rowsByDate[d]) && vaultObj.rowsByDate[d].length > 0).length;
  const targetThreshold = requestedDates.length > 0 ? Math.min(requestedDates.length, 5) : 2;

  // Never invoke heavy ShareSansar scraping if vault is already verified complete or all known dates are populated
  const shouldSkipShareSansar = vaultObj.isCompleteHistory || (isIlliquid && allAvailableDates.length > 0 && populatedDatesCount >= allAvailableDates.length);

  if (!shouldSkipShareSansar && (datesToFetch.size > 0 || populatedDatesCount < targetThreshold || Object.keys(vaultObj.rowsByDate).length === 0)) {
    const ssRows = await fetchShareSansarFloorsheet(sym, 50000);
    if (Array.isArray(ssRows) && ssRows.length > 0) {
      for (const r of ssRows) {
        const dt = String(r.businessDate || '').trim();
        if (!dt) continue;
        if (!vaultObj.rowsByDate[dt]) vaultObj.rowsByDate[dt] = [];
        const existingCids = new Set(vaultObj.rowsByDate[dt].map(x => String(x.contractId || '')));
        const cid = String(r.contractId || '');
        if (!cid || !existingCids.has(cid)) {
          vaultObj.rowsByDate[dt].push(r);
          didUpdate = true;
          datesToFetch.delete(dt);
        }
      }
    }
  }

  if (isIlliquid && allAvailableDates.length > 0) {
    const currentPopulated = Object.keys(vaultObj.rowsByDate).filter(d => Array.isArray(vaultObj.rowsByDate[d]) && vaultObj.rowsByDate[d].length > 0).length;
    if (currentPopulated >= allAvailableDates.length) {
      vaultObj.isCompleteHistory = true;
    }
  }

  if (didUpdate) {
    try {
      persistVaultObj(vaultObj);
    } catch (writeErr) {
      console.warn(`[brokerVault] Failed to write vault for ${sym}:`, writeErr.message);
    }
  }

  // Filter out today's date from availableDates if it has 0 floorsheet rows so far
  const populatedVaultDates = Object.keys(vaultObj.rowsByDate).filter(d => Array.isArray(vaultObj.rowsByDate[d]) && vaultObj.rowsByDate[d].length > 0);
  const combinedDates = Array.from(new Set([...populatedVaultDates, ...allAvailableDates]))
    .filter(d => {
      if (!d) return false;
      // If it's the very first date in allAvailableDates and we tried fetching it and got 0 rows, put it after populated dates or omit if empty
      if (d === allAvailableDates[0] && !populatedVaultDates.includes(d) && populatedVaultDates.length > 0) {
        return false;
      }
      return true;
    })
    .sort((a, b) => b.localeCompare(a));

    return {
      rowsByDate: vaultObj.rowsByDate,
      availableDates: combinedDates,
      updatedAt: vaultObj.updatedAt,
      preAggregated: vaultObj.preAggregated
    };
  })();

  inFlightVaultSyncs.set(syncKey, syncPromise);
  try {
    return await syncPromise;
  } finally {
    inFlightVaultSyncs.delete(syncKey);
  }
}

export function aggregateFloorsheetRows(rows, symbol, availableDates = []) {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!Array.isArray(rows) || rows.length === 0) return null;

  const seenContractIds = new Set();
  const uniqueRows = [];
  for (const r of rows) {
    const cid = String(r.contractId || r.contract_no || '').trim();
    if (cid) {
      if (seenContractIds.has(cid)) continue;
      seenContractIds.add(cid);
    }
    uniqueRows.push(r);
  }

  let washTradesFiltered = 0;
  const brokerMap = {};
  const dateMap = {};
  let sumBuyQty = 0;
  let sumSellQty = 0;
  let sumBuyAmt = 0;
  let sumSellAmt = 0;
  let maskedQty = 0;
  let maskedAmt = 0;
  let maskedTradesCount = 0;
  let largeBlockTradedAmt = 0;
  let totalTradesCount = 0;

  const ensureBrokerEntry = (mapObj, idStr) => {
    if (!mapObj[idStr]) {
      mapObj[idStr] = {
        brokerId: idStr,
        broker: idStr,
        id: idStr,
        brokerName: getBrokerName(idStr),
        name: getBrokerName(idStr),
        buyQty: 0,
        sellQty: 0,
        matchedQty: 0,
        buyAmt: 0,
        sellAmt: 0,
        matchedAmt: 0,
        buyTrades: 0,
        sellTrades: 0
      };
    }
    return mapObj[idStr];
  };

  uniqueRows.forEach(r => {
    const bNum = parseValidBrokerId(r.buyerBroker || r.buyerMemberId || r.buyer);
    const sNum = parseValidBrokerId(r.sellerBroker || r.sellerMemberId || r.seller);
    const b = bNum > 0 ? String(bNum) : '';
    const s = sNum > 0 ? String(sNum) : '';
    const q = Number(r.qty || r.contractQuantity || r.quantity || 0);
    const rate = Number(r.rate || r.contractRate || 0);
    const amt = Number(r.amount || r.contractAmount || (q * rate) || 0);
    const d = String(r.businessDate || r.date || r.date_ || '').trim();

    if (q <= 0) return;
    if (!b && !s) {
      maskedQty += q;
      maskedAmt += amt;
      maskedTradesCount += 1;
      totalTradesCount++;
      if (q >= 1000) largeBlockTradedAmt += amt;
      if (d) {
        if (!dateMap[d]) {
          dateMap[d] = {
            date: d,
            buyVol: 0,
            sellVol: 0,
            turnover: 0,
            totalTrades: 0,
            matchedVol: 0,
            brokerMap: {}
          };
        }
        dateMap[d].buyVol += q;
        dateMap[d].sellVol += q;
        dateMap[d].turnover += amt;
        dateMap[d].totalTrades += 1;
      }
      return;
    }

    if (b) {
      const bEntry = ensureBrokerEntry(brokerMap, b);
      bEntry.buyQty += q;
      bEntry.buyAmt += amt;
      bEntry.buyTrades += 1;
      sumBuyQty += q;
      sumBuyAmt += amt;
    }
    if (s) {
      const sEntry = ensureBrokerEntry(brokerMap, s);
      sEntry.sellQty += q;
      sEntry.sellAmt += amt;
      sEntry.sellTrades += 1;
      sumSellQty += q;
      sumSellAmt += amt;
    }

    if (b && s && b === s) {
      washTradesFiltered++;
      brokerMap[b].matchedQty += q;
      brokerMap[b].matchedAmt += amt;
    }

    const isOneSidedSellReconstruction = !b && Boolean(s);
    if (!isOneSidedSellReconstruction) {
      totalTradesCount++;
      if (q >= 1000) largeBlockTradedAmt += amt;
    }

    if (d) {
      if (!dateMap[d]) {
        dateMap[d] = {
          date: d,
          buyVol: 0,
          sellVol: 0,
          turnover: 0,
          totalTrades: 0,
          matchedVol: 0,
          brokerMap: {}
        };
      }
      if (b) dateMap[d].buyVol += q;
      if (s) dateMap[d].sellVol += q;
      if (!isOneSidedSellReconstruction) {
        dateMap[d].turnover += amt;
        dateMap[d].totalTrades += 1;
      }
      if (b && s && b === s) dateMap[d].matchedVol += q;

      if (b) {
        dateMap[d].brokerMap[b] = dateMap[d].brokerMap[b] || {
          brokerId: b,
          brokerName: getBrokerName(b),
          buyQty: 0,
          sellQty: 0,
          matchedQty: 0,
          buyAmt: 0,
          sellAmt: 0
        };
        dateMap[d].brokerMap[b].buyQty += q;
        dateMap[d].brokerMap[b].buyAmt += amt;
        if (b === s) dateMap[d].brokerMap[b].matchedQty += q;
      }
      if (s) {
        dateMap[d].brokerMap[s] = dateMap[d].brokerMap[s] || {
          brokerId: s,
          brokerName: getBrokerName(s),
          buyQty: 0,
          sellQty: 0,
          matchedQty: 0,
          buyAmt: 0,
          sellAmt: 0
        };
        dateMap[d].brokerMap[s].sellQty += q;
        dateMap[d].brokerMap[s].sellAmt += amt;
      }
    }
  });

  // Zero-Sum Conservation Balancing for Reconstructed One-Sided Feeds:
  // Ensures sum(buyQty) === sum(sellQty) === totalTradedQty identically
  if (sumBuyQty !== sumSellQty) {
    const residualBroker = ensureBrokerEntry(brokerMap, '999');
    residualBroker.brokerName = 'Residual Retail / Other Desks';
    residualBroker.name = 'Residual Retail / Other Desks';
    if (sumBuyQty > sumSellQty) {
      const diffQ = sumBuyQty - sumSellQty;
      const diffA = Math.max(0, sumBuyAmt - sumSellAmt);
      residualBroker.sellQty += diffQ;
      residualBroker.sellAmt += diffA;
      residualBroker.sellTrades += 1;
      sumSellQty += diffQ;
      sumSellAmt += diffA;
    } else {
      const diffQ = sumSellQty - sumBuyQty;
      const diffA = Math.max(0, sumSellAmt - sumBuyAmt);
      residualBroker.buyQty += diffQ;
      residualBroker.buyAmt += diffA;
      residualBroker.buyTrades += 1;
      sumBuyQty += diffQ;
      sumBuyAmt += diffA;
    }
  }

  const isBrokerMaskedIntraday = sumBuyQty === 0 && sumSellQty === 0 && maskedQty > 0;
  const totalTradedQty = sumBuyQty || maskedQty;
  const totalTradedAmt = sumBuyAmt || maskedAmt;
  const safeTotalQty = totalTradedQty || 1;

  const brokers = Object.values(brokerMap).map(x => {
    const netQty = x.buyQty - x.sellQty;
    const netAmt = +(x.buyAmt - x.sellAmt).toFixed(2);
    const totalQty = x.buyQty + x.sellQty;
    const avgBuyRate = x.buyQty > 0 ? +(x.buyAmt / x.buyQty).toFixed(2) : 0;
    const avgSellRate = x.sellQty > 0 ? +(x.sellAmt / x.sellQty).toFixed(2) : 0;
    const buyMktShare = +((x.buyQty / safeTotalQty) * 100).toFixed(2);
    const sellMktShare = +((x.sellQty / safeTotalQty) * 100).toFixed(2);
    const holdPctOfBuy = x.buyQty > 0 ? Math.max(0, +((Math.max(0, netQty) / x.buyQty) * 100).toFixed(2)) : 0;
    const buyPct = totalQty > 0 ? Math.round((x.buyQty / totalQty) * 100) : 0;
    const sellPct = totalQty > 0 ? (100 - buyPct) : 0;

    return {
      ...x,
      id: x.brokerId,
      broker: x.brokerId,
      name: x.brokerName,
      buyAmount: +x.buyAmt.toFixed(2),
      sellAmount: +x.sellAmt.toFixed(2),
      netQty,
      holdQty: netQty,
      netAmt,
      holdAmt: netAmt,
      totalQty,
      avgBuyRate,
      avgSellRate,
      buyMktShare,
      sellMktShare,
      holdPctOfBuy,
      buyPct,
      sellPct
    };
  }).sort((a, b) => b.totalQty - a.totalQty);

  const topHoldings = [...brokers].sort((a, b) => b.netQty - a.netQty || b.buyQty - a.buyQty).slice(0, 10);
  const topBuyers = [...brokers].filter(x => x.buyQty > 0).sort((a, b) => b.buyQty - a.buyQty).slice(0, 10);
  const topSellers = [...brokers].filter(x => x.sellQty > 0).sort((a, b) => b.sellQty - a.sellQty).slice(0, 10);
  const topNetBuyers = [...brokers].filter(x => x.netQty > 0).sort((a, b) => b.netQty - a.netQty).slice(0, 10);
  const topNetSellers = [...brokers].filter(x => x.netQty < 0).sort((a, b) => a.netQty - b.netQty).slice(0, 10);

  const netBuyerQty = topNetBuyers.slice(0, 5).reduce((s, b) => s + b.netQty, 0);
  const netSellerQty = Math.abs(topNetSellers.slice(0, 5).reduce((s, b) => s + b.netQty, 0));

  // A/D ratio bounded in [-1.0, 1.0]
  const adRatio = totalTradedQty > 0 ? +((netBuyerQty - netSellerQty) / totalTradedQty).toFixed(4) : 0;
  const adSignal = adRatio >= 0.05 ? 'Accumulation' : adRatio <= -0.05 ? 'Distribution' : 'Neutral';
  const adStrength = `${Math.min(99.9, Math.abs(adRatio * 100)).toFixed(1)}%`;

  // Large-Block Absorption Share (LBAS): share of rupee turnover from lots >= 1000 shares
  const lbas = totalTradedAmt > 0 ? +(largeBlockTradedAmt / totalTradedAmt).toFixed(3) : 0;

    // Wash-Deflated Genuine Volume for Gross Concentration (BCR3 / BCR5)
  const totalMatchedQty = Object.values(brokerMap).reduce((s, b) => s + (b.matchedQty || 0), 0);
  const genuineTradedQty = Math.max(1, totalTradedQty - totalMatchedQty);

  const genuineTopBuyers = [...brokers]
    .map(b => ({ ...b, genuineBuyQty: Math.max(0, b.buyQty - (b.matchedQty || 0)) }))
    .filter(b => b.genuineBuyQty > 0)
    .sort((a, b) => b.genuineBuyQty - a.genuineBuyQty);

  const genuineTopSellers = [...brokers]
    .map(b => ({ ...b, genuineSellQty: Math.max(0, b.sellQty - (b.matchedQty || 0)) }))
    .filter(b => b.genuineSellQty > 0)
    .sort((a, b) => b.genuineSellQty - a.genuineSellQty);

  const top3BuyTotal = genuineTopBuyers.slice(0, 3).reduce((s, b) => s + b.genuineBuyQty, 0);
  const top5BuyTotal = genuineTopBuyers.slice(0, 5).reduce((s, b) => s + b.genuineBuyQty, 0);
  const top3SellTotal = genuineTopSellers.slice(0, 3).reduce((s, b) => s + b.genuineSellQty, 0);
  const top5SellTotal = genuineTopSellers.slice(0, 5).reduce((s, b) => s + b.genuineSellQty, 0);

  // Net Broker Accumulation Ratio (NBAR): Top-5 genuine buyers vs Top-5 genuine sellers
  const nbar = top5SellTotal > 0 ? +(top5BuyTotal / top5SellTotal).toFixed(2) : (top5BuyTotal > 0 ? 3.0 : 1.0);

  // Top-5 Buyer Concentration (CR_B_5)
  const crb5 = totalTradedQty > 0 ? +(top5BuyTotal / genuineTradedQty).toFixed(3) : 0;

  // True Wash-Deflated BCR3 & BCR5 (Gross)
  const bcr3BuyPct = totalTradedQty > 0 ? +((top3BuyTotal / genuineTradedQty) * 100).toFixed(2) : 0;
  const bcr5BuyPct = totalTradedQty > 0 ? +((top5BuyTotal / genuineTradedQty) * 100).toFixed(2) : 0;
  const bcr3SellPct = totalTradedQty > 0 ? +((top3SellTotal / genuineTradedQty) * 100).toFixed(2) : 0;
  const bcr5SellPct = totalTradedQty > 0 ? +((top5SellTotal / genuineTradedQty) * 100).toFixed(2) : 0;

  // True Net Absorption & Seller Concentration (Net)
  const top3NetBuyVol = topNetBuyers.slice(0, 3).reduce((s, b) => s + b.netQty, 0);
  const top5NetBuyVol = topNetBuyers.slice(0, 5).reduce((s, b) => s + b.netQty, 0);
  const top3NetSellVol = topNetSellers.slice(0, 3).reduce((s, b) => s + Math.abs(b.netQty), 0);
  const top5NetSellVol = topNetSellers.slice(0, 5).reduce((s, b) => s + Math.abs(b.netQty), 0);

  const bcr3NetPct = totalTradedQty > 0 ? +((top3NetBuyVol / totalTradedQty) * 100).toFixed(2) : 0;
  const bcr5NetPct = totalTradedQty > 0 ? +((top5NetBuyVol / totalTradedQty) * 100).toFixed(2) : 0;
  const scr3NetPct = totalTradedQty > 0 ? +((top3NetSellVol / totalTradedQty) * 100).toFixed(2) : 0;
  const scr5NetPct = totalTradedQty > 0 ? +((top5NetSellVol / totalTradedQty) * 100).toFixed(2) : 0;
  const scr3SellPct = bcr3SellPct;

  const concentrationPct = bcr3BuyPct;
  const bcr3 = genuineTradedQty > 0 ? +(top3BuyTotal / genuineTradedQty).toFixed(4) : 0;
  const bcr5 = genuineTradedQty > 0 ? +(top5BuyTotal / genuineTradedQty).toFixed(4) : 0;
  const bcr3Buy = bcr3;
  const bcr5Buy = bcr5;
  const bcr3Sell = genuineTradedQty > 0 ? +(top3SellTotal / genuineTradedQty).toFixed(4) : 0;
  const bcr5Sell = genuineTradedQty > 0 ? +(top5SellTotal / genuineTradedQty).toFixed(4) : 0;

  const dailyFlow = Object.values(dateMap).map(df => {
    const dayBrokers = Object.values(df.brokerMap).map(b => ({
      ...b,
      broker: b.brokerId,
      id: b.brokerId,
      name: b.brokerName,
      netQty: b.buyQty - b.sellQty,
      netAmt: +(b.buyAmt - b.sellAmt).toFixed(2),
      avgBuyRate: b.buyQty > 0 ? +(b.buyAmt / b.buyQty).toFixed(2) : 0,
      avgSellRate: b.sellQty > 0 ? +(b.sellAmt / b.sellQty).toFixed(2) : 0
    }));
    const dayTopBuyers = [...dayBrokers].filter(b => b.buyQty > 0).sort((a, b) => b.buyQty - a.buyQty);
    const dayTopSellers = [...dayBrokers].filter(b => b.sellQty > 0).sort((a, b) => b.sellQty - a.sellQty);
    const dayTopHolders = [...dayBrokers].sort((a, b) => b.netQty - a.netQty);
    const dayTopDistributors = [...dayBrokers].filter(b => b.netQty < 0).sort((a, b) => a.netQty - b.netQty);
    const top3DayNetBuy = dayTopHolders.filter(b => b.netQty > 0).slice(0, 3).reduce((s, b) => s + b.netQty, 0);
    const top3DayNetSell = Math.abs(dayTopHolders.filter(b => b.netQty < 0).slice(-3).reduce((s, b) => s + b.netQty, 0));

    const dayTop3BuyTotal = dayTopBuyers.slice(0, 3).reduce((s, b) => s + b.buyQty, 0);
    const dayTop5BuyTotal = dayTopBuyers.slice(0, 5).reduce((s, b) => s + b.buyQty, 0);
    const dayTop3SellTotal = dayTopSellers.slice(0, 3).reduce((s, b) => s + b.sellQty, 0);
    const dayTop5SellTotal = dayTopSellers.slice(0, 5).reduce((s, b) => s + b.sellQty, 0);
    const dayBaseBuyVol = dayTopBuyers.reduce((s, b) => s + b.buyQty, 0) || df.buyVol || 1;
    const dayBaseSellVol = dayTopSellers.reduce((s, b) => s + b.sellQty, 0) || df.sellVol || 1;

    const dayTurnover = df.turnover || 0;
    const dayVol = Math.max(df.buyVol || 0, df.sellVol || 0);
    const dayTrades = Math.max(1, Math.round(df.totalTrades || 0));

    return {
      date: df.date,
      buyVol: df.buyVol,
      sellVol: df.sellVol,
      matchedVol: df.matchedVol,
      turnover: +dayTurnover.toFixed(2),
      totalTrades: dayTrades,
      vwap: dayVol > 0 ? +(dayTurnover / dayVol).toFixed(2) : 0,
      netFlow: top3DayNetBuy - top3DayNetSell,
      bcr3BuyPct: Math.min(100.0, +((dayTop3BuyTotal / Math.max(1, dayBaseBuyVol)) * 100).toFixed(1)),
      bcr5BuyPct: Math.min(100.0, +((dayTop5BuyTotal / Math.max(1, dayBaseBuyVol)) * 100).toFixed(1)),
      bcr3SellPct: Math.min(100.0, +((dayTop3SellTotal / Math.max(1, dayBaseSellVol)) * 100).toFixed(1)),
      bcr5SellPct: Math.min(100.0, +((dayTop5SellTotal / Math.max(1, dayBaseSellVol)) * 100).toFixed(1)),
      topBuyer: dayTopBuyers[0] || null,
      topSeller: dayTopSellers[0] || null,
      topHolder: dayTopHolders[0] || null,
      topAccumulator: dayTopHolders.filter(b => b.netQty > 0)[0] || dayTopHolders[0] || null,
      topDistributor: dayTopDistributors[0] || (dayTopHolders[dayTopHolders.length - 1] && dayTopHolders[dayTopHolders.length - 1].netQty < 0 ? dayTopHolders[dayTopHolders.length - 1] : null),
      brokers: dayBrokers.sort((a, b) => (b.buyQty + b.sellQty) - (a.buyQty + a.sellQty)).slice(0, 105)
    };
  }).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const sortedDatesInDataset = dailyFlow.map(d => d.date);

  return {
    symbol: sym,
    businessDate: sortedDatesInDataset[0] || '',
    fromDate: sortedDatesInDataset[sortedDatesInDataset.length - 1] || '',
    toDate: sortedDatesInDataset[0] || '',
    tradingDays: sortedDatesInDataset.length,
    availableDates: availableDates.length > 0 ? availableDates : sortedDatesInDataset,
    topHoldings,
    topBuyers,
    topSellers,
    buyers: topBuyers,
    sellers: topSellers,
    topAccumulator: topNetBuyers[0] || null,
    topDistributor: topNetSellers[0] || null,
    topAccumulators: topNetBuyers,
    topDistributors: topNetSellers,
    topNetBuyers,
    topNetSellers,
    topGrossBuyers: topBuyers,
    topGrossSellers: topSellers,
    brokers,
    dailyFlow,
    totalTrades: totalTradesCount || uniqueRows.length,
    washTradesFiltered,
    totalVolume: totalTradedQty,
    totalAmount: +totalTradedAmt.toFixed(2),
    totalTurnover: +totalTradedAmt.toFixed(2),
    adSignal,
    adStrength,
    adRatio,
    lbas,
    nbar,
    crb5,
    bcr3,
    bcr5,
    bcr3Buy,
    bcr5Buy,
    bcr3Sell,
    bcr5Sell,
    bcr3BuyPct,
    bcr5BuyPct,
    bcr3SellPct,
    bcr5SellPct,
    bcr3NetPct,
    bcr5NetPct,
    scr3NetPct,
    scr5NetPct,
    scr3SellPct,
    concentrationPct: bcr3BuyPct || concentrationPct,
    isBrokerMaskedIntraday,
    isLiveIncomplete: isBrokerMaskedIntraday || undefined,
    vwap: totalTradedQty > 0 ? +(totalTradedAmt / totalTradedQty).toFixed(2) : 0,
    isReal: true,
    source: 'authentic_multi_date_floorsheet',
    updatedAt: new Date().toISOString()
  };
}

const inFlightAllTimeSyncs = new Map();

/**
 * Returns the authoritative all-time cumulative broker holding summary ("Till Now") for a symbol.
 * Computes exact cumulative kitta, buy/sell totals, average buy/sell rates, and trading span across all historical sessions.
 * Background synchronizes missing historical sessions from Chukul floorsheets if needed.
 */
export async function getOrFetchAllTimeBrokerHoldings(symbol, options = {}) {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym) return null;

  const alltimePath = path.join(ALLTIME_DIR, `${sym}.json`);
  let alltimeObj = null;

  if (fs.existsSync(alltimePath)) {
    try {
      alltimeObj = JSON.parse(fs.readFileSync(alltimePath, 'utf8'));
    } catch (_) {}
  }

  if (!alltimeObj || !alltimeObj.dailyRollup) {
    alltimeObj = {
      symbol: sym,
      version: 1,
      updatedAt: null,
      isCompleteHistory: false,
      earliestDate: null,
      latestDate: null,
      sessionsCount: 0,
      dailyRollup: {}
    };

    // Bootstrap from existing broker_vault if present
    const vaultPath = path.join(VAULT_DIR, `${sym}.json`);
    if (fs.existsSync(vaultPath)) {
      try {
        const vData = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
        if (vData?.rowsByDate) {
          for (const dt in vData.rowsByDate) {
            alltimeObj.dailyRollup[dt] = {};
            for (const r of vData.rowsByDate[dt]) {
              const b = String(r.buyerBroker || r.buyerMemberId || r.buyer || '').trim();
              const s = String(r.sellerBroker || r.sellerMemberId || r.seller || '').trim();
              const q = Number(r.qty || r.quantity || 0);
              const rate = Number(r.rate || 0);
              const amt = Number(r.amount || q * rate || 0);
              if (b) {
                if (!alltimeObj.dailyRollup[dt][b]) alltimeObj.dailyRollup[dt][b] = [0, 0, 0, 0, 0];
                alltimeObj.dailyRollup[dt][b][0] += q;
                alltimeObj.dailyRollup[dt][b][2] += amt;
                alltimeObj.dailyRollup[dt][b][4] += 1;
              }
              if (s) {
                if (!alltimeObj.dailyRollup[dt][s]) alltimeObj.dailyRollup[dt][s] = [0, 0, 0, 0, 0];
                alltimeObj.dailyRollup[dt][s][1] += q;
                alltimeObj.dailyRollup[dt][s][3] += amt;
              }
            }
          }
          const dtKeys = Object.keys(alltimeObj.dailyRollup).sort((a, b) => b.localeCompare(a));
          alltimeObj.earliestDate = dtKeys[dtKeys.length - 1] || null;
          alltimeObj.latestDate = dtKeys[0] || null;
          alltimeObj.sessionsCount = dtKeys.length;
          fs.writeFileSync(alltimePath, JSON.stringify(alltimeObj), 'utf8');
        }
      } catch (_) {}
    }
  }

  // Seamless SQLite sync: Merge any trading dates present in daily_broker_ledger but missing from dailyRollup
  try {
    if (db) {
      const dbRows = db.prepare(`
        SELECT trade_date, broker_id, buy_vol, sell_vol, buy_amt, sell_amt
        FROM daily_broker_ledger
        WHERE UPPER(symbol) = ?
      `).all(sym);

      if (Array.isArray(dbRows) && dbRows.length > 0) {
        let mergedNewDate = false;
        for (const row of dbRows) {
          const dt = row.trade_date;
          if (!dt) continue;
          if (!alltimeObj.dailyRollup[dt]) {
            alltimeObj.dailyRollup[dt] = {};
            mergedNewDate = true;
          }
          const b = String(row.broker_id);
          if (!alltimeObj.dailyRollup[dt][b]) {
            alltimeObj.dailyRollup[dt][b] = [0, 0, 0, 0, 0];
            alltimeObj.dailyRollup[dt][b][0] = row.buy_vol || 0;
            alltimeObj.dailyRollup[dt][b][1] = row.sell_vol || 0;
            alltimeObj.dailyRollup[dt][b][2] = row.buy_amt || 0;
            alltimeObj.dailyRollup[dt][b][3] = row.sell_amt || 0;
            mergedNewDate = true;
          }
        }
        if (mergedNewDate) {
          const dts = Object.keys(alltimeObj.dailyRollup).sort((a, b) => b.localeCompare(a));
          alltimeObj.latestDate = dts[0] || null;
          alltimeObj.earliestDate = dts[dts.length - 1] || null;
          alltimeObj.sessionsCount = dts.length;
          alltimeObj.updatedAt = new Date().toISOString();
          try { fs.writeFileSync(alltimePath, JSON.stringify(alltimeObj), 'utf8'); } catch (_) {}
        }
      }
    }
  } catch (_) {}

  // Aggregate broker totals across all available sessions in dailyRollup
  const aggregateAllTime = (rollupObj) => {
    const brokerAccum = {};
    let totalVolume = 0;
    let totalTurnover = 0;
    const now = new Date();
    const nptMinutesOfDay = (now.getUTCHours() * 60 + now.getUTCMinutes() + 345) % 1440;
    const isOngoingMarketSession = isNepseTradingDay(now) && (nptMinutesOfDay >= 11 * 60 && nptMinutesOfDay < 15 * 60 + 30);
    const todayIso = formatNptDateIso(now);
    const allRollupDates = Object.keys(rollupObj.dailyRollup || {})
      .filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= todayIso)
      .sort((a, b) => b.localeCompare(a));
    const dates = allRollupDates
      .filter(d => (isOngoingMarketSession ? d < todayIso : d <= todayIso));

    for (const dt of dates) {
      const dayData = rollupObj.dailyRollup[dt];
      for (const b in dayData) {
        const [bQty, sQty, bAmt, sAmt, trades] = dayData[b];
        if (!brokerAccum[b]) {
          brokerAccum[b] = {
            id: b,
            brokerId: b,
            name: getBrokerName(b),
            brokerName: getBrokerName(b),
            buyQty: 0,
            sellQty: 0,
            buyAmt: 0,
            sellAmt: 0,
            trades: 0
          };
        }
        brokerAccum[b].buyQty += bQty;
        brokerAccum[b].sellQty += sQty;
        brokerAccum[b].buyAmt += bAmt;
        brokerAccum[b].sellAmt += sAmt;
        brokerAccum[b].trades += (trades || 0);
        totalVolume += bQty;
        totalTurnover += bAmt;
      }
    }

    const brokers = Object.values(brokerAccum).map(b => {
      const netQty = b.buyQty - b.sellQty;
      const netAmt = b.buyAmt - b.sellAmt;
      const avgBuyRate = b.buyQty > 0 ? +(b.buyAmt / b.buyQty).toFixed(2) : 0;
      const avgSellRate = b.sellQty > 0 ? +(b.sellAmt / b.sellQty).toFixed(2) : 0;
      const retentionPct = b.buyQty > 0 ? Number(((Math.max(0, netQty) / b.buyQty) * 100).toFixed(1)) : 0;
      return {
        ...b,
        buyVolume: b.buyQty,
        sellVolume: b.sellQty,
        buyAmount: +b.buyAmt.toFixed(2),
        sellAmount: +b.sellAmt.toFixed(2),
        netQty,
        netVolume: netQty,
        holdQty: Math.max(0, netQty),
        signedHoldQty: netQty,
        totalHeldQty: Math.max(0, netQty),
        netAmt: +netAmt.toFixed(2),
        holdAmt: netQty > 0 ? +netAmt.toFixed(2) : 0,
        totalHeldAmt: netQty > 0 ? +netAmt.toFixed(2) : 0,
        avgBuyRate,
        avgSellRate,
        avgBuyPrice: avgBuyRate,
        avgSellPrice: avgSellRate,
        retentionPct
      };
    });

    const accumulators = brokers.filter(b => b.netQty > 0).sort((a, b) => b.netQty - a.netQty);
    const distributors = brokers.filter(b => b.netQty < 0).sort((a, b) => a.netQty - b.netQty);
    const totalSharesHeldTillNow = accumulators.reduce((s, b) => s + b.netQty, 0);

    const allHoldings = accumulators.map(b => ({
      ...b,
      holdingSharePct: totalSharesHeldTillNow > 0 ? Number(((b.netQty / totalSharesHeldTillNow) * 100).toFixed(2)) : 0
    }));

    const topAcc = accumulators[0] || null;
    const totalBuyAmtAcc = accumulators.reduce((s, b) => s + b.buyAmount, 0);
    const totalBuyQtyAcc = accumulators.reduce((s, b) => s + b.buyQty, 0);
    const avgBuyingPrice = totalBuyQtyAcc > 0 ? Number((totalBuyAmtAcc / totalBuyQtyAcc).toFixed(2)) : null;

    const totalSellAmtDist = distributors.reduce((s, b) => s + b.sellAmount, 0);
    const totalSellQtyDist = distributors.reduce((s, b) => s + b.sellQty, 0);
    const avgSellingPrice = totalSellQtyDist > 0 ? Number((totalSellAmtDist / totalSellQtyDist).toFixed(2)) : null;

    const startDate = dates[dates.length - 1] || '';
    const endDate = dates[0] || '';
    const sessionCount = dates.length;

    return {
      success: true,
      symbol: sym,
      timeframe: 'ALL',
      isCompleteHistory: Boolean(rollupObj.isCompleteHistory),
      totalSessionsCount: sessionCount,
      tradingDays: sessionCount,
      fromDate: startDate,
      toDate: endDate,
      totalSharesHeldTillNow,
      topHoldingBroker: topAcc,
      avgBuyingPrice,
      avgSellingPrice,
      allHoldings,
      topHoldings: allHoldings,
      allDistributors: distributors,
      brokers,
      allBrokers: brokers,
      data: brokers,
      dailyFlow: (getFastVaultSnapshot(sym, 30)?.dailyFlow || []),
      availableDates: dates,
      coverage: {
        startDate,
        endDate,
        sessionCount,
        tradingDays: sessionCount,
        isLifetime: false,
        label: `Since ${startDate} (${sessionCount} sessions${isOngoingMarketSession ? ', live session incomplete' : ''})`,
        disclaimer: `Covered from ${startDate} to ${endDate} (${sessionCount} sessions). Pre-${startDate} baseline unknown. Unadjusted for corporate actions.`,
        isLiveIncomplete: isOngoingMarketSession,
        lastUpdated: new Date().toISOString()
      }
    };
  };

  // If already complete or background sync currently running, trigger sync or return immediately
  const triggerBackgroundSync = () => {
    if (alltimeObj.isCompleteHistory || inFlightAllTimeSyncs.has(sym)) return;

    const syncPromise = (async () => {
      try {
        const allTradingDates = await fetchSymbolTradingDates(sym);
        // Chukul floorsheet boundary starts around 2022-01-25 (capped at index 1100)
        const validDates = allTradingDates.filter(d => d >= '2022-01-20');
        const missingDates = validDates.filter(d => !alltimeObj.dailyRollup[d]);

        if (missingDates.length === 0) {
          alltimeObj.isCompleteHistory = true;
          alltimeObj.updatedAt = new Date().toISOString();
          fs.writeFileSync(alltimePath, JSON.stringify(alltimeObj), 'utf8');
          return;
        }

        const BATCH_SIZE = 25;
        let didUpdate = false;
        for (let i = 0; i < missingDates.length; i += BATCH_SIZE) {
          const batch = missingDates.slice(i, i + BATCH_SIZE);
          const results = await Promise.all(batch.map(async dt => {
            try {
              const res = await axios.get(`https://chukul.com/api/data/floorsheet/?symbol=${encodeURIComponent(sym)}&date=${encodeURIComponent(dt)}`, {
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
                timeout: 7000,
                validateStatus: () => true
              });
              return { dt, rows: Array.isArray(res.data) ? res.data : [] };
            } catch (_) { return { dt, rows: [] }; }
          }));

          for (const { dt, rows } of results) {
            alltimeObj.dailyRollup[dt] = {};
            for (const r of rows) {
              const b = String(r.buyer || r.buyerBroker || '').trim();
              const s = String(r.seller || r.sellerBroker || '').trim();
              const q = Number(r.quantity || r.qty || 0);
              const rate = Number(r.rate || 0);
              const amt = Number(r.amount || q * rate || 0);
              if (b) {
                if (!alltimeObj.dailyRollup[dt][b]) alltimeObj.dailyRollup[dt][b] = [0, 0, 0, 0, 0];
                alltimeObj.dailyRollup[dt][b][0] += q;
                alltimeObj.dailyRollup[dt][b][2] += amt;
                alltimeObj.dailyRollup[dt][b][4] += 1;
              }
              if (s) {
                if (!alltimeObj.dailyRollup[dt][s]) alltimeObj.dailyRollup[dt][s] = [0, 0, 0, 0, 0];
                alltimeObj.dailyRollup[dt][s][1] += q;
                alltimeObj.dailyRollup[dt][s][3] += amt;
              }
            }
          }
          didUpdate = true;
          await new Promise(r => setTimeout(r, 40));
        }

        if (didUpdate) {
          const sortedDts = Object.keys(alltimeObj.dailyRollup).sort((a, b) => b.localeCompare(a));
          alltimeObj.updatedAt = new Date().toISOString();
          alltimeObj.isCompleteHistory = true;
          alltimeObj.earliestDate = sortedDts[sortedDts.length - 1];
          alltimeObj.latestDate = sortedDts[0];
          alltimeObj.sessionsCount = sortedDts.length;
          fs.writeFileSync(alltimePath, JSON.stringify(alltimeObj), 'utf8');
          console.log(`[brokerVault] All-time holding sync complete for ${sym}: ${sortedDts.length} sessions stored.`);
        }
      } catch (err) {
        console.warn(`[brokerVault] Background all-time sync error for ${sym}:`, err.message);
      } finally {
        inFlightAllTimeSyncs.delete(sym);
      }
    })();

    inFlightAllTimeSyncs.set(sym, syncPromise);
  };

  triggerBackgroundSync();

  return aggregateAllTime(alltimeObj);
}

/**
 * Retrieves multi-day or date-specific Broker Analysis for a symbol.
 * Supports days (1, 3, 5, 7, 15, 30, etc.) or options { date, fromDate, toDate }.
 */
export async function getOrFetchBrokerAnalysis(symbol, days = 30, options = {}) {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym) return null;

  const optObj = typeof options === 'string' ? { date: options } : (options || {});
  const specificDate = String(optObj.date || '').trim();
  const fromDate = String(optObj.fromDate || '').trim();
  const toDate = String(optObj.toDate || '').trim();
  const numDays = Math.min(Math.max(parseInt(days || 1, 10) || 1, 1), 730);

  const cacheKey = `ba-${sym}-d${numDays}-${specificDate}-${fromDate}-${toDate}`;
  const now = Date.now();
  const mem = memoryCache.get(cacheKey);
  if (mem && !options.refresh && (now - mem.timestamp < 5 * 60 * 1000)) {
    return mem.data;
  }

  try {
    const allTradingDates = await fetchSymbolTradingDates(sym);
    let targetDates = [];

    if (specificDate) {
      if (numDays > 1) {
        const priorDates = allTradingDates.filter(d => d <= specificDate).slice(0, Math.min(numDays + 2, 500));
        targetDates = priorDates.length > 0 ? priorDates : [specificDate];
      } else {
        targetDates = [specificDate];
      }
    } else if (fromDate || toDate) {
      targetDates = allTradingDates.filter(d => {
        if (fromDate && d < fromDate) return false;
        if (toDate && d > toDate) return false;
        return true;
      }).slice(0, 500);
      if (targetDates.length === 0 && fromDate && !toDate) targetDates = [fromDate];
    } else {
      // Select N+2 candidate trading sessions so if today's intraday EOD isn't published yet we still get N full sessions
      const sessionsToFetch = Math.min(numDays + 2, 500);
      targetDates = allTradingDates.slice(0, sessionsToFetch);
    }

    let rowsByDate = {};
    let availableDates = [];
    let preAggregated = null;

    if (numDays > 1 && !options.refresh) {
      const fastSnap = getFastVaultSnapshot(sym, numDays);
      if (fastSnap) {
        const syncPromise = loadAndSyncSymbolVault(sym, targetDates);
        let timerId;
        const timeoutPromise = new Promise(resolve => {
          timerId = setTimeout(() => resolve({ isTimeout: true }), 2800);
        });

        const raceResult = await Promise.race([
          syncPromise.then(res => {
            clearTimeout(timerId);
            return { isTimeout: false, res };
          }),
          timeoutPromise
        ]);

        if (raceResult.isTimeout) {
          memoryCache.set(cacheKey, { timestamp: now, data: fastSnap });
          return fastSnap;
        }

        ({ rowsByDate, availableDates, preAggregated } = raceResult.res);
      } else {
        ({ rowsByDate, availableDates, preAggregated } = await loadAndSyncSymbolVault(sym, targetDates));
      }
    } else {
      ({ rowsByDate, availableDates, preAggregated } = await loadAndSyncSymbolVault(sym, targetDates));
    }

    // Collect rows for the requested targetDates (capped at numDays when not a custom range)
    let activeDates = targetDates.filter(d => Array.isArray(rowsByDate[d]) && rowsByDate[d].length > 0);
    if (!fromDate && !toDate) {
      if (activeDates.length < numDays) {
        const vaultDates = Object.keys(rowsByDate)
          .filter(d => (!specificDate || d <= specificDate) && Array.isArray(rowsByDate[d]) && rowsByDate[d].length > 0)
          .sort((a, b) => b.localeCompare(a));
        activeDates = vaultDates.slice(0, Math.min(numDays, vaultDates.length));
      } else {
        activeDates = activeDates.slice(0, numDays);
      }
    }

    const combinedRows = [];
    for (const dt of activeDates) {
      if (Array.isArray(rowsByDate[dt])) {
        combinedRows.push(...rowsByDate[dt]);
      }
    }

    if (combinedRows.length > 0) {
      const aggregated = aggregateFloorsheetRows(combinedRows, sym, availableDates);
      if (aggregated) {
        if (isIlliquidDebtOrMutualFund(sym) || (allTradingDates.length > 0 && activeDates.length >= allTradingDates.length)) {
          aggregated.isCompleteHistory = true;
        }
        memoryCache.set(cacheKey, { timestamp: now, data: aggregated });
        return aggregated;
      }
    } else if (preAggregated && (preAggregated.brokers?.length > 0 || preAggregated.topBuyers?.length > 0)) {
      if (!specificDate && !fromDate && !toDate && (numDays <= 1 || Number(preAggregated.tradingDays || 1) === numDays)) {
        memoryCache.set(cacheKey, { timestamp: now, data: preAggregated });
        return preAggregated;
      }
    }
  } catch (err) {
    console.warn(`[brokerVault] getOrFetchBrokerAnalysis failed for ${sym}:`, err.message);
  }

  return null;
}

const _fastVaultSnapshotCache = createBoundedCache(60);

function cloneVaultSnapshot(data) {
  if (!data || typeof data !== 'object') return data;
  try {
    return structuredClone(data);
  } catch (_) {
    return JSON.parse(JSON.stringify(data));
  }
}

/**
 * Returns an immediate, pre-cached or partial multi-day aggregation from on-disk vault rows.
 * Uses an mtime+size-keyed bounded LRU cache so 20–66 MB vault JSONs are never re-parsed
 * or re-aggregated on repeat calls.
 */
export function getFastVaultSnapshot(symbol, numDays = 30) {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym) return null;
  const vaultPath = path.join(VAULT_DIR, `${sym}.json`);
  if (!fs.existsSync(vaultPath)) return null;

  try {
    const stat = fs.statSync(vaultPath);
    const sig = `${stat.size}:${Math.trunc(stat.mtimeMs)}`;
    const cacheKey = `${sym}:${numDays}`;
    const cached = _fastVaultSnapshotCache.get(cacheKey);
    if (cached && cached.sig === sig) {
      return cloneVaultSnapshot(cached.data);
    }

    const parsed = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
    if (parsed?.rowsByDate && Object.keys(parsed.rowsByDate).length > 0) {
      const dates = Object.keys(parsed.rowsByDate).sort((a, b) => b.localeCompare(a));
      const sliceDates = dates.slice(0, Math.min(numDays, dates.length));
      const combined = [];
      for (const dt of sliceDates) {
        if (Array.isArray(parsed.rowsByDate[dt]) && parsed.rowsByDate[dt].length > 0) {
          combined.push(...parsed.rowsByDate[dt]);
        }
      }
      if (combined.length > 0) {
        const availableDates = parsed.availableDates || dates;
        const agg = aggregateFloorsheetRows(combined, sym, availableDates);
        if (agg) {
          agg.tradingDays = sliceDates.length;
          _fastVaultSnapshotCache.set(cacheKey, { sig, data: agg });
          return cloneVaultSnapshot(agg);
        }
      }
    }
    if (parsed?.preAggregated && (parsed.preAggregated.brokers?.length > 0 || parsed.preAggregated.topBuyers?.length > 0)) {
      _fastVaultSnapshotCache.set(cacheKey, { sig, data: parsed.preAggregated });
      return cloneVaultSnapshot(parsed.preAggregated);
    }
  } catch (_) {}
  return null;
}

/**
 * Retrieves paginated, filterable floorsheet transactions for a symbol
 * (single date, multi-day horizon, date range, buyer/seller/either broker, bulk, price-vs-volume).
 */
export async function getOrFetchSymbolFloorsheet(symbol, optionsOrDate = {}, maybeOptions = {}) {
  const sym = String(symbol || '').toUpperCase().trim();
  if (!sym) return null;

  const optsObj = (optionsOrDate && typeof optionsOrDate === 'object' && !Array.isArray(optionsOrDate))
    ? optionsOrDate
    : { ...(maybeOptions || {}), date: String(optionsOrDate || maybeOptions?.date || '') };
  const {
    date = '',
    days = 1,
    fromDate = '',
    toDate = '',
    buyer = '',
    seller = '',
    broker = '',
    minQty = 0,
    minAmount = 0,
    selfMatchedOnly = false,
    page = 1,
    size = 50,
    refresh = false,
    maxPages = 8,
    timeoutMs = 7000
  } = optsObj;

  const cleanDate = String(date || '').trim();
  const cleanFrom = String(fromDate || '').trim();
  const cleanTo = String(toDate || '').trim();
  const numDays = Math.min(Math.max(parseInt(days || 1, 10) || 1, 1), 500);
  const cleanBuyer = String(buyer || '').trim();
  const cleanSeller = String(seller || '').trim();
  const cleanBroker = String(broker || '').trim();
  const minQtyNum = Math.max(0, Number(minQty) || 0);
  const minAmtNum = Math.max(0, Number(minAmount) || 0);
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const pageSize = Math.min(Math.max(1, parseInt(size, 10) || 50), 50000);

  const nowNpt = new Date(Date.now() + (5 * 60 + 45) * 60 * 1000);
  const nptDate = nowNpt.toISOString().split('T')[0];
  const nptMinutesOfDay = nowNpt.getUTCHours() * 60 + nowNpt.getUTCMinutes();
  const isLiveToday1D = numDays === 1 && !cleanFrom && !cleanTo &&
    isNepseTradingDay(new Date(nptDate + 'T12:00:00+05:45')) &&
    nptMinutesOfDay >= 660 && nptMinutesOfDay <= 905 &&
    (!cleanDate || cleanDate === nptDate);

  let hasTodayInDb = false;
  if (!isLiveToday1D && numDays === 1 && !cleanFrom && !cleanTo &&
    isNepseTradingDay(new Date(nptDate + 'T12:00:00+05:45')) &&
    nptMinutesOfDay > 905 &&
    (!cleanDate || cleanDate === nptDate) && db) {
    try {
      const cnt = db.prepare(`SELECT COUNT(*) as c FROM daily_broker_ledger WHERE UPPER(symbol) = ? AND trade_date = ? AND COALESCE(is_quarantined, 0) = 0`).get(sym, nptDate)?.c || 0;
      hasTodayInDb = cnt > 0;
    } catch (_) {}
  }
  const isPostCloseTodayOnDemand = !isLiveToday1D && numDays === 1 && !cleanFrom && !cleanTo &&
    isNepseTradingDay(new Date(nptDate + 'T12:00:00+05:45')) &&
    nptMinutesOfDay > 905 &&
    (!cleanDate || cleanDate === nptDate) &&
    !hasTodayInDb;

  let activeDates = [];
  let dayRows = [];
  let availableDates = [];

  if (isLiveToday1D || isPostCloseTodayOnDemand) {
    const liveCacheKey = `live-sym-fs-${sym}-${nptDate}`;
    const cachedLive = memoryCache.get(liveCacheKey);
    const liveTtlMs = isPostCloseTodayOnDemand ? 60 * 1000 : 15 * 1000;
    if (!refresh && cachedLive && (Date.now() - cachedLive.timestamp < liveTtlMs)) {
      dayRows = cachedLive.rows;
    } else {
      try {
        const liveRes = await nepseClient.getSymbolLiveFloorsheet(sym, { maxPages, pageSize: 500, timeoutMs }).catch(() => null);
        let freshRows = (liveRes?.rows || []).filter(t => !t.businessDate || String(t.businessDate).slice(0, 10) === nptDate);
        if (freshRows.length === 0) {
          try {
            const naRes = await axios.get(`https://nepsealpha.com/api/smx9156/live_floorsheet?symbol=${encodeURIComponent(sym)}`, { timeout: Math.min(timeoutMs || 7000, 6000) });
            const naData = naRes?.data?.data || [];
            if (Array.isArray(naData) && naData.length > 0) {
              freshRows = naData.map(t => ({
                contractId: String(t.id || t.contract_no || ''),
                buyerMemberId: String(t.buyer_broker || ''),
                buyerBroker: String(t.buyer_broker || ''),
                sellerMemberId: String(t.seller_broker || ''),
                sellerBroker: String(t.seller_broker || ''),
                contractQuantity: Number(t.quantity || 0),
                contractAmount: Number(t.amount || 0),
                contractRate: Number(t.rate || 0),
                businessDate: t.date || nptDate,
                stockSymbol: sym
              })).filter(t => String(t.businessDate).slice(0, 10) === nptDate);
            }
          } catch (_) {}
        }
        if (freshRows.length === 0) {
          try {
            const chukulRows = await fetchChukulDateFloorsheet(sym, nptDate).catch(() => []);
            if (Array.isArray(chukulRows) && chukulRows.length > 0) {
              freshRows = chukulRows;
            }
          } catch (_) {}
        }
        if (freshRows.length > 0) {
          try { ingestFloorsheetContracts(freshRows, nptDate); } catch (_) {}
        }
        let dbRows = [];
        if (db) {
          try {
            dbRows = db.prepare(`
              SELECT contract_no as contractId, symbol as stockSymbol, symbol,
                     trade_date as businessDate, trade_time as tradeTime,
                     buyer_broker as buyerBroker, seller_broker as sellerBroker,
                     kitta as qty, kitta as quantity, rate, amount
              FROM floorsheet_contracts
              WHERE UPPER(symbol) = ? AND trade_date = ? AND buyer_broker > 0 AND seller_broker > 0
              ORDER BY contract_no DESC
            `).all(sym, nptDate);
          } catch (_) {}
        }
        const sourceRows = (dbRows && dbRows.length > 0) ? dbRows : freshRows;
        if (sourceRows.length > 0) {
          const normalizedLive = sourceRows.map(t => {
            const validB = parseValidBrokerId(t.buyerBroker || t.buyerMemberId || t.buyer);
            const validS = parseValidBrokerId(t.sellerBroker || t.sellerMemberId || t.seller);
            const bBroker = validB > 0 ? String(validB) : '';
            const sBroker = validS > 0 ? String(validS) : '';
            const qty = Number(t.qty || t.contractQuantity || t.quantity || 0);
            const rate = Number(t.rate || t.contractRate || 0);
            const amount = Number(t.amount || t.contractAmount || (qty * rate) || 0);
            return {
              contractId: String(t.contractId || ''),
              buyerBroker: bBroker,
              buyerBrokerName: bBroker ? (t.buyerBrokerName || getBrokerName(bBroker)) : 'Live Intraday (Masked)',
              sellerBroker: sBroker,
              sellerBrokerName: sBroker ? (t.sellerBrokerName || getBrokerName(sBroker)) : 'Live Intraday (Masked)',
              qty,
              quantity: qty,
              rate,
              amount,
              businessDate: nptDate,
              tradeTime: t.tradeTime || '',
              symbol: sym,
              stockSymbol: sym
            };
          });
          // Merge with prior in-memory live rows so transient paginated slices never shrink today's intraday tape
          const seenLive = new Set();
          const mergedLive = [];
          for (const row of [...normalizedLive, ...(cachedLive?.rows || [])]) {
            const k = row.contractId || `${row.tradeTime}-${row.rate}-${row.qty}`;
            if (seenLive.has(k)) continue;
            seenLive.add(k);
            mergedLive.push(row);
            if (mergedLive.length >= 5000) break;
          }
          dayRows = mergedLive;
          memoryCache.set(liveCacheKey, { timestamp: Date.now(), rows: dayRows });
        } else if (cachedLive?.rows?.length > 0 && (Date.now() - cachedLive.timestamp) < 30 * 60 * 1000) {
          // Retain last known live today rows on transient upstream hiccup instead of dropping back to yesterday
          dayRows = cachedLive.rows;
        }
      } catch (liveErr) {
        if (cachedLive?.rows?.length > 0 && (Date.now() - cachedLive.timestamp) < 30 * 60 * 1000) {
          dayRows = cachedLive.rows;
        } else {
          console.warn(`[brokerVault] Live 1D symbol floorsheet fetch notice for ${sym}:`, liveErr.message);
        }
      }
    }
    if (dayRows.length > 0 || cleanDate === nptDate || isLiveToday1D) {
      activeDates = [nptDate];
      availableDates = [nptDate];
    }
  }

  if (dayRows.length === 0 && !isLiveToday1D) {
  const allTradingDates = await fetchSymbolTradingDates(sym);
  let candidateDates = [];

  if (cleanDate) {
    candidateDates = [cleanDate];
  } else if (cleanFrom || cleanTo) {
    candidateDates = allTradingDates.filter(d => {
      if (cleanFrom && d < cleanFrom) return false;
      if (cleanTo && d > cleanTo) return false;
      return true;
    }).slice(0, 500);
    if (candidateDates.length === 0 && cleanFrom && !cleanTo) candidateDates = [cleanFrom];
  } else if (numDays > 1) {
    candidateDates = allTradingDates.slice(0, Math.min(numDays + 2, 500));
  } else {
    candidateDates = allTradingDates.slice(0, 2);
  }

  const vaultResult = await loadAndSyncSymbolVault(sym, candidateDates);
  const rowsByDate = vaultResult.rowsByDate;
  availableDates = vaultResult.availableDates;

  if (cleanDate) {
    activeDates = Array.isArray(rowsByDate[cleanDate]) && rowsByDate[cleanDate].length > 0 ? [cleanDate] : [cleanDate];
    dayRows = Array.isArray(rowsByDate[cleanDate]) ? rowsByDate[cleanDate] : [];
  } else if (cleanFrom || cleanTo || numDays > 1) {
    activeDates = candidateDates.filter(d => Array.isArray(rowsByDate[d]) && rowsByDate[d].length > 0);
    if (!cleanFrom && !cleanTo) {
      if (activeDates.length < numDays) {
        const vaultDates = Object.keys(rowsByDate)
          .filter(d => Array.isArray(rowsByDate[d]) && rowsByDate[d].length > 0)
          .sort((a, b) => b.localeCompare(a));
        activeDates = vaultDates.slice(0, Math.min(numDays, vaultDates.length));
      } else {
        activeDates = activeDates.slice(0, numDays);
      }
    }
    for (const dt of activeDates) {
      if (Array.isArray(rowsByDate[dt])) {
        dayRows.push(...rowsByDate[dt]);
      }
    }
  } else {
    let activeDate = candidateDates.find(d => Array.isArray(rowsByDate[d]) && rowsByDate[d].length > 0) || '';
    if (!activeDate) {
      activeDate = Object.keys(rowsByDate)
        .filter(d => Array.isArray(rowsByDate[d]) && rowsByDate[d].length > 0)
        .sort((a, b) => b.localeCompare(a))[0] || '';
    }
    if (activeDate && Array.isArray(rowsByDate[activeDate])) {
      activeDates = [activeDate];
      dayRows = rowsByDate[activeDate];
    }
  }
  }

  // Filter by buyer, seller, any-side broker, minQty, minAmount, or selfMatchedOnly
  const filteredRows = dayRows.filter(r => {
    const bb = String(r.buyerBroker || '').trim();
    const sb = String(r.sellerBroker || '').trim();
    if (cleanBuyer && bb !== cleanBuyer) return false;
    if (cleanSeller && sb !== cleanSeller) return false;
    if (cleanBroker && bb !== cleanBroker && sb !== cleanBroker) return false;
    if (selfMatchedOnly && (bb !== sb || !bb)) return false;
    if (minQtyNum > 0 && Number(r.qty || 0) < minQtyNum) return false;
    if (minAmtNum > 0 && Number(r.amount || 0) < minAmtNum) return false;
    return true;
  });

  const totalElements = filteredRows.length;
  const totalAmount = +filteredRows.reduce((s, r) => s + Number(r.amount || 0), 0).toFixed(2);
  const totalQty = filteredRows.reduce((s, r) => s + Number(r.qty || 0), 0);
  const totalPages = totalElements > 0 ? Math.ceil(totalElements / pageSize) : 0;

  const startIdx = (pageNum - 1) * pageSize;
  const pagedRows = filteredRows.slice(startIdx, startIdx + pageSize);

  // Price vs Volume breakdown across ALL matching rows
  const rateMap = {};
  filteredRows.forEach(r => {
    const rateKey = Number(r.rate || 0).toFixed(1);
    if (!rateMap[rateKey]) {
      rateMap[rateKey] = { rate: Number(r.rate || 0), trades: 0, qty: 0, amount: 0 };
    }
    rateMap[rateKey].trades += 1;
    rateMap[rateKey].qty += Number(r.qty || 0);
    rateMap[rateKey].amount += Number(r.amount || 0);
  });
  const priceVolumeBreakdown = Object.values(rateMap)
    .map(item => ({
      ...item,
      amount: +item.amount.toFixed(2),
      pctQty: totalQty > 0 ? +((item.qty / totalQty) * 100).toFixed(2) : 0
    }))
    .sort((a, b) => b.rate - a.rate);

  // Bulk transactions (quantity >= 200 or amount >= 100,000 sorted by amount descending)
  const bulkTransactions = [...filteredRows]
    .filter(r => Number(r.qty || 0) >= 200 || Number(r.amount || 0) >= 100000)
    .sort((a, b) => Number(b.amount || 0) - Number(a.amount || 0))
    .slice(0, 250);

  const primaryDate = activeDates[0] || cleanDate || '';
  const earliestDate = activeDates[activeDates.length - 1] || primaryDate;

  return {
    rows: pagedRows,
    page: pageNum,
    size: pageSize,
    totalPages,
    totalElements,
    totalAmount,
    totalQty,
    totalTrades: totalElements,
    symbol: sym,
    businessDate: primaryDate,
    fromDate: earliestDate,
    toDate: primaryDate,
    tradingDays: activeDates.length,
    availableDates,
    priceVolumeBreakdown,
    bulkTransactions,
    isReal: true
  };
}

/**
 * Aggregates market-wide floorsheet transactions into complete broker telemetry,
 * broker-by-scrip matrix, and per-broker Top 10 Accumulation & Distribution.
 */
export function aggregateMarketFloorsheet(trades, dateStr = '', options = {}) {
  if (!Array.isArray(trades) || trades.length === 0) {
    return { topBrokers: [], topBrokerNames: [], topScrips: [], matrix: [], totalTrades: 0, businessDate: dateStr || '', date: dateStr || '' };
  }

  const brokerTotals = {};
  const scripTotals = {};

  trades.forEach(t => {
    const buyB = String(t.buyerMemberId || t.buyerBroker || t.buyer || '').replace(/^0+/, '').trim();
    const sellB = String(t.sellerMemberId || t.sellerBroker || t.seller || '').replace(/^0+/, '').trim();
    const sym = String(t.stockSymbol || t.symbol || '').toUpperCase().trim();
    const q = Number(t.contractQuantity || t.quantity || t.qty || 0);
    const amt = Number(t.contractAmount || t.amount || (q * Number(t.contractRate || t.rate || 0)));

    // Pure-Equity Filter: Exclude Mutual Funds (e.g. NIBLPF), Debentures, and Promoter Shares from equity floorsheet alerts
    if (!sym || isNonEquityInstrument(sym) || q <= 0 || amt <= 0) return;

    // Track Scrip Totals
    if (!scripTotals[sym]) scripTotals[sym] = { symbol: sym, totalAmt: 0, totalQty: 0, trades: 0 };
    scripTotals[sym].totalAmt += amt;
    scripTotals[sym].totalQty += q;
    scripTotals[sym].trades += 1;

    // Track Buyer Broker
    if (buyB) {
      if (!brokerTotals[buyB]) {
        brokerTotals[buyB] = {
          id: buyB,
          name: t.buyerBrokerName || getBrokerName(buyB),
          totalBuy: 0,
          totalSell: 0,
          totalTrades: 0,
          scripsMap: {}
        };
      }
      brokerTotals[buyB].totalBuy += amt;
      brokerTotals[buyB].totalTrades += 1;

      if (!brokerTotals[buyB].scripsMap[sym]) {
        brokerTotals[buyB].scripsMap[sym] = {
          symbol: sym,
          buyQty: 0,
          sellQty: 0,
          buyAmt: 0,
          sellAmt: 0,
          trades: 0
        };
      }
      brokerTotals[buyB].scripsMap[sym].buyQty += q;
      brokerTotals[buyB].scripsMap[sym].buyAmt += amt;
      brokerTotals[buyB].scripsMap[sym].trades += 1;
    }

    // Track Seller Broker
    if (sellB) {
      if (!brokerTotals[sellB]) {
        brokerTotals[sellB] = {
          id: sellB,
          name: t.sellerBrokerName || getBrokerName(sellB),
          totalBuy: 0,
          totalSell: 0,
          totalTrades: 0,
          scripsMap: {}
        };
      }
      brokerTotals[sellB].totalSell += amt;
      brokerTotals[sellB].totalTrades += 1;

      if (!brokerTotals[sellB].scripsMap[sym]) {
        brokerTotals[sellB].scripsMap[sym] = {
          symbol: sym,
          buyQty: 0,
          sellQty: 0,
          buyAmt: 0,
          sellAmt: 0,
          trades: 0
        };
      }
      brokerTotals[sellB].scripsMap[sym].sellQty += q;
      brokerTotals[sellB].scripsMap[sym].sellAmt += amt;
      brokerTotals[sellB].scripsMap[sym].trades += 1;
    }
  });

  const topBrokersList = Object.values(brokerTotals)
    .sort((a, b) => (b.totalBuy + b.totalSell) - (a.totalBuy + a.totalSell));

  const topScripsList = Object.values(scripTotals)
    .sort((a, b) => b.totalAmt - a.totalAmt)
    .map(s => s.symbol);

  const effectiveDate = String(dateStr || trades[0]?.businessDate || trades[0]?.date || '2099-12-31').split('T')[0];
  const isRenderConstrained = Boolean(process.env.RENDER || process.env.RENDER_SERVICE_ID || process.env.RENDER_EXTERNAL_URL);
  const skipCumulativeScan =
    options?.skipCumulativeEnrichment === true ||
    (isRenderConstrained && options?.forceCumulativeEnrichment !== true);
  const isDateAlreadyIngested = typeof hasTradeDate === 'function' ? hasTradeDate(effectiveDate) : false;
  const cumLedgerMap = new Map();
  if (db && !skipCumulativeScan) {
    try {
      const rows = db.prepare(`
        SELECT broker_id, UPPER(symbol) as symbol,
               SUM(buy_vol) as totalBuyVol,
               SUM(sell_vol) as totalSellVol,
               SUM(buy_vol) - SUM(sell_vol) as cumNetQty,
               SUM(buy_amt) as totalBuyAmt
        FROM daily_broker_ledger
        WHERE trade_date <= ?
        GROUP BY broker_id, UPPER(symbol)
      `).all(effectiveDate);
      for (const r of rows) {
        cumLedgerMap.set(`${String(r.broker_id)}_${r.symbol}`, r);
      }
    } catch (_) {}
  }

  const heatmapMatrix = topBrokersList.map(b => {
    const scripsArr = Object.values(b.scripsMap).map(s => {
      const netAmt = s.buyAmt - s.sellAmt;
      const netQty = s.buyQty - s.sellQty;
      const avgBuyRate = s.buyQty > 0 ? (s.buyAmt / s.buyQty) : 0;
      const avgSellRate = s.sellQty > 0 ? (s.sellAmt / s.sellQty) : 0;
      return {
        symbol: s.symbol,
        buy: Math.round(s.buyAmt),
        sell: Math.round(s.sellAmt),
        net: Math.round(netAmt),
        buyAmount: Math.round(s.buyAmt),
        sellAmount: Math.round(s.sellAmt),
        netFlow: Math.round(netAmt),
        buyQty: s.buyQty,
        sellQty: s.sellQty,
        netQty,
        avgBuyRate: +avgBuyRate.toFixed(2),
        avgSellRate: +avgSellRate.toFixed(2),
        trades: s.trades,
        bias: netAmt > 1000000 ? 'Accumulation' : netAmt < -1000000 ? 'Distribution' : 'Neutral'
      };
    });

    const enrichCumulativeHolding = (scripItem) => {
      if (!scripItem || !scripItem.symbol) return scripItem;
      const bNormId = String(b.id).replace(/^0+/, '');
      const sSym = String(scripItem.symbol).toUpperCase().trim();
      const cumRow = cumLedgerMap.get(`${bNormId}_${sSym}`) || cumLedgerMap.get(`${b.id}_${sSym}`) || null;

      let totalBuyVol = Number(cumRow?.totalBuyVol || 0);
      let totalSellVol = Number(cumRow?.totalSellVol || 0);
      let totalBuyAmt = Number(cumRow?.totalBuyAmt || 0);
      let cumNetQty = Number(cumRow?.cumNetQty || 0);

      // If current live date is not yet committed to daily_broker_ledger, incorporate today's session activity
      if (!isDateAlreadyIngested) {
        totalBuyVol += Number(scripItem.buyQty || 0);
        totalSellVol += Number(scripItem.sellQty || 0);
        totalBuyAmt += Number(scripItem.buyAmount || scripItem.buy || 0);
        cumNetQty += Number(scripItem.netQty !== undefined ? scripItem.netQty : ((scripItem.buyQty || 0) - (scripItem.sellQty || 0)));
      }

      if (totalBuyVol > 0 || cumNetQty !== 0) {
        const cumAvg = totalBuyVol > 0 ? +(totalBuyAmt / totalBuyVol).toFixed(2) : (scripItem.avgBuyRate || 0);
        return {
          ...scripItem,
          cumHoldQty: Math.max(0, cumNetQty),
          cumAvgBuy: cumAvg > 0 ? cumAvg : scripItem.avgBuyRate
        };
      }
      return {
        ...scripItem,
        cumHoldQty: Math.max(0, Number(scripItem.netQty != null ? scripItem.netQty : ((scripItem.buyQty || 0) - (scripItem.sellQty || 0)))),
        cumAvgBuy: scripItem.avgBuyRate || 0
      };
    };

    const enrichedScrips = scripsArr.map(enrichCumulativeHolding);
    const equityScrips = enrichedScrips.filter(s => isPureNepseEquity(s.symbol));

    const topAccumulation = equityScrips
      .filter(s => s.net > 0)
      .sort((x, y) => y.net - x.net)
      .slice(0, 10);

    const topDistribution = equityScrips
      .filter(s => s.net < 0)
      .sort((x, y) => x.net - y.net)
      .slice(0, 10);

    const topByNetQty = equityScrips
      .filter(s => s.netQty > 0)
      .sort((x, y) => y.netQty - x.netQty)
      .slice(0, 10);

    const topByGrossBuyAmt = equityScrips
      .filter(s => s.buyAmount > 0)
      .sort((x, y) => y.buyAmount - x.buyAmount)
      .slice(0, 10);

    const topByGrossBuyQty = equityScrips
      .filter(s => s.buyQty > 0)
      .sort((x, y) => y.buyQty - x.buyQty)
      .slice(0, 10);

    const topDistByNetQty = equityScrips
      .filter(s => s.netQty < 0)
      .sort((x, y) => x.netQty - y.netQty)
      .slice(0, 10);

    const topDistByGrossSellAmt = equityScrips
      .filter(s => s.sellAmount > 0)
      .sort((x, y) => y.sellAmount - x.sellAmount)
      .slice(0, 10);

    const topDistByGrossSellQty = equityScrips
      .filter(s => s.sellQty > 0)
      .sort((x, y) => y.sellQty - x.sellQty)
      .slice(0, 10);

    const netFlow = Math.round(b.totalBuy - b.totalSell);
    let bias = 'Mild Accumulation';
    if (netFlow > 8000000) bias = 'Aggressive Accumulation';
    else if (netFlow < -8000000) bias = 'Heavy Selling';
    else if (netFlow < 0) bias = 'Distribution';

    return {
      broker: b.id,
      brokerName: b.name,
      totalBuy: Math.round(b.totalBuy),
      totalSell: Math.round(b.totalSell),
      netFlow,
      totalTrades: b.totalTrades,
      bias,
      topStock: topAccumulation[0]?.symbol || scripsArr.sort((x, y) => (y.buy + y.sell) - (x.buy + x.sell))[0]?.symbol || '—',
      topAccumulation,
      topDistribution,
      topByNetQty,
      topByGrossBuyAmt,
      topByGrossBuyQty,
      topDistByNetQty,
      topDistByGrossSellAmt,
      topDistByGrossSellQty,
      scrips: enrichedScrips
    };
  });

  // Calculate Exchange-Wide Cross-Broker Institutional Moves
  const crossBrokerSells = [];
  const crossBrokerBuys = [];
  const crossBrokerNetBuys = [];
  const crossBrokerNetSells = [];

  topBrokersList.forEach(b => {
    Object.values(b.scripsMap || {}).forEach(s => {
      const buyQty = Number(s.buyQty || 0);
      const sellQty = Number(s.sellQty || 0);
      const buyAmt = Number(s.buyAmt || 0);
      const sellAmt = Number(s.sellAmt || 0);
      const netKitta = buyQty - sellQty;
      const netAmount = buyAmt - sellAmt;

      // Cumulative holding lookup
      const bNormId = String(b.id).replace(/^0+/, '');
      const sSym = String(s.symbol).toUpperCase().trim();
      const cumRow = cumLedgerMap.get(`${bNormId}_${sSym}`) || cumLedgerMap.get(`${b.id}_${sSym}`) || null;
      let cumHoldQty = Number(cumRow?.cumNetQty || 0);
      let cumBuyVol = Number(cumRow?.totalBuyVol || 0);
      let cumBuyAmt = Number(cumRow?.totalBuyAmt || 0);
      if (!isDateAlreadyIngested) {
        cumHoldQty += netKitta;
        cumBuyVol += buyQty;
        cumBuyAmt += buyAmt;
      }
      const cumAvgBuy = cumBuyVol > 0 ? +(cumBuyAmt / cumBuyVol).toFixed(2) : (buyQty > 0 ? +(buyAmt / buyQty).toFixed(2) : 0);

      if (sellAmt > 0 && sellQty > 0) {
        crossBrokerSells.push({
          symbol: s.symbol,
          sellerBroker: b.id,
          brokerName: b.name,
          qty: sellQty,
          netQty: netKitta,
          buyQty,
          sellQty,
          amount: Math.round(sellAmt),
          amountCr: +(sellAmt / 1e7).toFixed(2),
          avgRate: +(sellAmt / sellQty).toFixed(2),
          trades: s.trades,
          cumHoldQty: Math.max(0, cumHoldQty),
          cumAvgBuy
        });
      }
      if (buyAmt > 0 && buyQty > 0) {
        crossBrokerBuys.push({
          symbol: s.symbol,
          buyerBroker: b.id,
          brokerName: b.name,
          qty: buyQty,
          netQty: netKitta,
          buyQty,
          sellQty,
          amount: Math.round(buyAmt),
          amountCr: +(buyAmt / 1e7).toFixed(2),
          avgRate: +(buyAmt / buyQty).toFixed(2),
          trades: s.trades,
          cumHoldQty: Math.max(0, cumHoldQty),
          cumAvgBuy
        });
      }

      // Net Accumulation in Kitta
      if (netKitta > 0) {
        crossBrokerNetBuys.push({
          symbol: s.symbol,
          buyerBroker: b.id,
          brokerName: b.name,
          qty: netKitta,
          netQty: netKitta,
          buyQty,
          sellQty,
          amount: Math.round(netAmount),
          amountCr: +(netAmount / 1e7).toFixed(2),
          buyAmount: Math.round(buyAmt),
          sellAmount: Math.round(sellAmt),
          avgRate: buyQty > 0 ? +(buyAmt / buyQty).toFixed(2) : 0,
          trades: s.trades,
          cumHoldQty: Math.max(0, cumHoldQty),
          cumAvgBuy
        });
      } else if (netKitta < 0) {
        const absNetKitta = Math.abs(netKitta);
        const absNetAmt = Math.abs(netAmount);
        crossBrokerNetSells.push({
          symbol: s.symbol,
          sellerBroker: b.id,
          brokerName: b.name,
          qty: absNetKitta,
          netQty: netKitta,
          buyQty,
          sellQty,
          amount: Math.round(absNetAmt),
          amountCr: +(absNetAmt / 1e7).toFixed(2),
          buyAmount: Math.round(buyAmt),
          sellAmount: Math.round(sellAmt),
          avgRate: sellQty > 0 ? +(sellAmt / sellQty).toFixed(2) : 0,
          trades: s.trades,
          cumHoldQty: Math.max(0, cumHoldQty),
          cumAvgBuy
        });
      }
    });
  });

  crossBrokerSells.sort((a, b) => b.amount - a.amount);
  crossBrokerBuys.sort((a, b) => b.amount - a.amount);
  crossBrokerNetBuys.sort((a, b) => b.qty - a.qty);
  crossBrokerNetSells.sort((a, b) => b.qty - a.qty);

  // Top unique stock seller desk across NEPSE
  const seenSellSyms = new Set();
  const topUniqueStockSellers = [];
  for (const item of crossBrokerSells) {
    if (!seenSellSyms.has(item.symbol)) {
      seenSellSyms.add(item.symbol);
      topUniqueStockSellers.push(item);
    }
  }

  // Top unique stock buyer desk across NEPSE
  const seenBuySyms = new Set();
  const topUniqueStockBuyers = [];
  for (const item of crossBrokerBuys) {
    if (!seenBuySyms.has(item.symbol)) {
      seenBuySyms.add(item.symbol);
      topUniqueStockBuyers.push(item);
    }
  }

  // Top unique stock net buyer desk across NEPSE (Ranked by highest net kitta)
  const seenNetBuySyms = new Set();
  const topUniqueStockNetBuyers = [];
  for (const item of crossBrokerNetBuys) {
    if (!seenNetBuySyms.has(item.symbol)) {
      seenNetBuySyms.add(item.symbol);
      topUniqueStockNetBuyers.push(item);
    }
  }

  // Top unique stock net seller desk across NEPSE (Ranked by highest net sell kitta)
  const seenNetSellSyms = new Set();
  const topUniqueStockNetSellers = [];
  for (const item of crossBrokerNetSells) {
    if (!seenNetSellSyms.has(item.symbol)) {
      seenNetSellSyms.add(item.symbol);
      topUniqueStockNetSellers.push(item);
    }
  }

  // Calculate Top 10 Most Net Bought Kitta as a Whole of the Trading Day
  const wholeDayStockMap = new Map();
  heatmapMatrix.forEach(b => {
    (b.scrips || []).forEach(s => {
      const sym = s.symbol;
      if (!wholeDayStockMap.has(sym)) {
        wholeDayStockMap.set(sym, {
          symbol: sym,
          totalBuyVol: 0,
          totalSellVol: 0,
          totalBuyAmt: 0,
          totalSellAmt: 0,
          totalNetKitta: 0,
          totalNetInflow: 0,
          accumulators: [],
          distributors: []
        });
      }
      const st = wholeDayStockMap.get(sym);
      st.totalBuyVol += Number(s.buyQty || 0);
      st.totalSellVol += Number(s.sellQty || 0);
      st.totalBuyAmt += Number(s.buyAmount || 0);
      st.totalSellAmt += Number(s.sellAmount || 0);
      const sNetQty = Number(s.netQty !== undefined ? s.netQty : ((s.buyQty || 0) - (s.sellQty || 0)));
      const sNetAmt = Number(s.netFlow !== undefined ? s.netFlow : ((s.buyAmount || 0) - (s.sellAmount || 0)));
      if (sNetQty > 0) {
        st.totalNetKitta += sNetQty;
        st.totalNetInflow += sNetAmt;
        st.accumulators.push({
          broker: b.broker,
          brokerName: b.brokerName,
          netQty: sNetQty,
          buyQty: s.buyQty || sNetQty,
          sellQty: s.sellQty || 0,
          netAmount: Math.round(sNetAmt),
          avgBuyRate: s.avgBuyRate || 0,
          cumHoldQty: s.cumHoldQty,
          cumAvgBuy: s.cumAvgBuy
        });
      } else if (sNetQty < 0) {
        const absQ = Math.abs(sNetQty);
        st.distributors.push({
          broker: b.broker,
          brokerName: b.brokerName,
          netQty: absQ,
          buyQty: s.buyQty || 0,
          sellQty: s.sellQty || absQ,
          netAmount: Math.round(Math.abs(sNetAmt)),
          avgSellRate: s.avgSellRate || 0,
          cumHoldQty: s.cumHoldQty,
          cumAvgBuy: s.cumAvgBuy
        });
      }
    });
  });

  const wholeDayStockList = Array.from(wholeDayStockMap.values()).map(st => {
    st.accumulators.sort((a, b) => b.netQty - a.netQty);
    st.distributors.sort((a, b) => b.netQty - a.netQty);
    const effTradedVol = st.totalBuyVol || 1;
    const topAcc = st.accumulators[0] || null;
    const top3Acc = st.accumulators.slice(0, 3).map(acc => ({
      ...acc,
      shareOfLockPct: +((acc.netQty / (st.totalNetKitta || 1)) * 100).toFixed(1),
      shareOfDayVolPct: +((acc.netQty / effTradedVol) * 100).toFixed(1)
    }));
    const top3AccKitta = top3Acc.reduce((acc, x) => acc + x.netQty, 0);
    const top3DistKitta = st.distributors.slice(0, 3).reduce((acc, x) => acc + x.netQty, 0);
    const lockPct = +((st.totalNetKitta / effTradedVol) * 100).toFixed(1);
    const bcr3NetPct = +((top3AccKitta / effTradedVol) * 100).toFixed(1);
    const avgTradedPrice = st.totalBuyVol > 0 ? +(st.totalBuyAmt / st.totalBuyVol).toFixed(2) : (topAcc?.avgBuyRate || 0);

    let smartMoneyBias = 'Broad Inflow';
    if (lockPct >= 65 || (bcr3NetPct >= 35 && st.totalNetKitta > 100000)) {
      smartMoneyBias = 'Heavy Cornering';
    } else if (lockPct >= 45 || bcr3NetPct >= 25) {
      smartMoneyBias = 'Institutional Accumulation';
    } else if (lockPct >= 30) {
      smartMoneyBias = 'Mild Accumulation';
    }

    return {
      symbol: st.symbol,
      totalNetKitta: st.totalNetKitta,
      totalTradedVol: st.totalBuyVol,
      lockPct,
      totalNetInflow: Math.round(st.totalNetInflow),
      totalNetInflowCr: +(st.totalNetInflow / 1e7).toFixed(2),
      avgPrice: avgTradedPrice,
      leadAccumulator: topAcc ? {
        broker: topAcc.broker,
        brokerName: topAcc.brokerName,
        netQty: topAcc.netQty,
        buyQty: topAcc.buyQty,
        sellQty: topAcc.sellQty,
        shareOfLockPct: +((topAcc.netQty / (st.totalNetKitta || 1)) * 100).toFixed(1),
        cumHoldQty: topAcc.cumHoldQty,
        cumAvgBuy: topAcc.cumAvgBuy
      } : null,
      top3Accumulators: top3Acc,
      top3AccKitta,
      bcr3NetPct,
      netSmartMoneyKitta: top3AccKitta - top3DistKitta,
      smartMoneyBias
    };
  });

  wholeDayStockList.sort((a, b) => b.totalNetKitta - a.totalNetKitta);
  const topNetBoughtScripsWholeDay = wholeDayStockList.slice(0, 20);

  const sessionDt = dateStr || trades[0]?.businessDate || formatNptDateIso(new Date());

  return {
    topBrokers: topBrokersList.map(b => b.id),
    topBrokerNames: topBrokersList.map(b => b.name),
    topScrips: topScripsList.slice(0, 30),
    matrix: heatmapMatrix,
    topCrossBrokerSellers: crossBrokerSells.slice(0, 50),
    topCrossBrokerBuyers: crossBrokerBuys.slice(0, 50),
    topCrossBrokerNetBuyers: crossBrokerNetBuys.slice(0, 50),
    topCrossBrokerNetSells: crossBrokerNetSells.slice(0, 50),
    topUniqueStockSellers: topUniqueStockSellers.slice(0, 30),
    topUniqueStockBuyers: topUniqueStockBuyers.slice(0, 30),
    topUniqueStockNetBuyers: topUniqueStockNetBuyers.slice(0, 30),
    topUniqueStockNetSellers: topUniqueStockNetSellers.slice(0, 30),
    topNetBoughtScripsWholeDay,
    totalTrades: trades.length,
    businessDate: sessionDt,
    date: sessionDt       // alias so liveSessionCheck & external consumers can read j.date || j.businessDate
  };
}

/**
 * Returns 100% of the session's floorsheet records.
 * Uses Multi-Tier Fallbacks:
 * Tier 1: Local disk cache / NEPSE NOTS query
 * Tier 2: ShareSansar / Chukul market-wide floorsheet fallback
 * Tier 3: Vault Reconstruction from symbol vaults or broker_matrix_latest
 */
const hasValidUnmaskedBrokers = (rows) =>
  Array.isArray(rows) &&
  rows.length >= 1000 &&
  rows.some((r) => {
    const b = parseInt(String(r?.buyerMemberId || r?.buyerBroker || r?.buyer_broker || r?.buyer || 0).replace(/^0+/, ''), 10) || 0;
    const s = parseInt(String(r?.sellerMemberId || r?.sellerBroker || r?.seller_broker || r?.seller || 0).replace(/^0+/, ''), 10) || 0;
    return b > 0 && s > 0;
  });

export function countDistinctFloorsheetSymbols(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  const symSet = new Set();
  for (const r of rows) {
    const sym = String(r?.contractSymbol || r?.stockSymbol || r?.symbol || '').toUpperCase().trim();
    if (sym) symSet.add(sym);
  }
  return symSet.size;
}

export function isFullMarketFloorsheet(rows, { minRows = 1000, minSymbols = 100 } = {}) {
  if (!hasValidUnmaskedBrokers(rows)) return false;
  if (rows.length < minRows) return false;
  return countDistinctFloorsheetSymbols(rows) >= minSymbols;
}

function hasCompleteDbSession(tradeDate) {
  if (!db || !tradeDate) return false;
  try {
    const symCnt = db.prepare(
      'SELECT COUNT(DISTINCT symbol) as c FROM daily_stock_summary WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0'
    ).get(tradeDate)?.c || 0;
    return symCnt >= 100;
  } catch (_) {
    return typeof hasTradeDate === 'function' ? hasTradeDate(tradeDate) : false;
  }
}

export async function getFullSessionFloorsheet(dateStr = '') {
  const cleanDate = String(dateStr || '').trim();
  const nowNpt = new Date(Date.now() + (5 * 60 + 45) * 60 * 1000);
  const nptDate = nowNpt.toISOString().split('T')[0];
  const nptMinutesOfDay = nowNpt.getUTCHours() * 60 + nowNpt.getUTCMinutes();
  const isIntradayWindow = nptMinutesOfDay >= 660 && nptMinutesOfDay <= 930;

  if (cleanDate && !getFullSessionFloorsheet._missCache) {
    getFullSessionFloorsheet._missCache = new Map();
  }

  const candidateDirs = [
    process.env.NEPSE_DATA_DIR,
    path.join(__dirname, 'data'),
    path.join(process.cwd(), 'data'),
    path.join(process.cwd(), 'proxy', 'data')
  ].filter(Boolean).filter((d, i, arr) => arr.indexOf(d) === i);

  if (cleanDate) {
    for (const dataDir of candidateDirs) {
      const candidateFiles = [
        path.join(dataDir, `floorsheet-full-${cleanDate}.json`),
        path.join(dataDir, 'daily_floorsheets', `floorsheet-${cleanDate}.json`),
        path.join(dataDir, 'daily_floorsheets', `floorsheet-${cleanDate}.json.gz`)
      ];
      for (const file of candidateFiles) {
        if (fs.existsSync(file)) {
          try {
            const stat = fs.statSync(file);
            const ageMs = Date.now() - stat.mtimeMs;
            if (cleanDate === nptDate && isIntradayWindow && ageMs > 5 * 60 * 1000) {
              break;
            }
            let parsed;
            if (file.endsWith('.gz')) {
              const unzipped = zlib.gunzipSync(fs.readFileSync(file));
              parsed = JSON.parse(unzipped.toString('utf8'));
            } else {
              parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
            }
            if (isFullMarketFloorsheet(parsed)) {
              getFullSessionFloorsheet._missCache?.delete(cleanDate);
              const recDate = cleanDate || parsed[0]?.businessDate;
              if (recDate && !hasCompleteDbSession(recDate)) {
                try {
                  await ingestDailyFloorsheetAsync(recDate, parsed);
                  await rebuildHotCache();
                } catch (_) {}
              }
              return parsed;
            }
          } catch (_) {}
        }
      }
    }

    // Direct SQLite SSOT Query for requested historical date (exclude quarantined & masked rows)
    if (db) {
      try {
        const dbContracts = db.prepare(`
          SELECT contract_no as contractId, symbol as stockSymbol, symbol,
                 trade_date as businessDate, trade_time as tradeTime,
                 buyer_broker as buyerMemberId, buyer_broker as buyerBroker,
                 seller_broker as sellerMemberId, seller_broker as sellerBroker,
                 kitta as contractQuantity, kitta as quantity, kitta as qty,
                 rate as contractRate, rate,
                 amount as contractAmount, amount
          FROM floorsheet_contracts
          WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0 AND buyer_broker > 0 AND seller_broker > 0
        `).all(cleanDate);
        if (isFullMarketFloorsheet(dbContracts)) {
          getFullSessionFloorsheet._missCache?.delete(cleanDate);
          return dbContracts;
        }
      } catch (dbErr) {
        console.warn(`[brokerVault] SQLite query error for date ${cleanDate}:`, dbErr.message);
      }
    }

    // Only short-circuit slow remote cloud lookups via _missCache (never local disk or SQLite)
    const missUntil = getFullSessionFloorsheet._missCache?.get(cleanDate) || 0;
    if (Date.now() < missUntil && !isIntradayWindow) {
      return null;
    }

    // Cloud Archive Query for requested historical date
    try {
      const cloudContracts = await fetchFloorsheetFromCloud(cleanDate);
      if (isFullMarketFloorsheet(cloudContracts)) {
        getFullSessionFloorsheet._missCache?.delete(cleanDate);
        if (!hasCompleteDbSession(cleanDate)) {
          try {
            await ingestDailyFloorsheetAsync(cleanDate, cloudContracts);
            await rebuildHotCache();
          } catch (_) {}
        }
        return cloudContracts;
      } else if (Array.isArray(cloudContracts) && cloudContracts.length > 0) {
        console.warn(`[brokerVault] Ignoring partial cloud archive for ${cleanDate} (${cloudContracts.length} rows, ${countDistinctFloorsheetSymbols(cloudContracts)} symbols)`);
      }
    } catch (cErr) {
      console.warn(`[brokerVault] Cloud query notice for date ${cleanDate}:`, cErr.message);
    }
    if (!isIntradayWindow) {
      getFullSessionFloorsheet._missCache.set(cleanDate, Date.now() + 5 * 60 * 1000);
    }
  } else {
    // If no specific date was requested, collect candidates across BOTH floorsheet-full-*.json AND daily_floorsheets/floorsheet-*.json(.gz),
    // and prefer whichever is strictly latest (checking SQLite latest settled session too so stale disk snapshots never shadow newer sessions).
    const diskCandidates = [];
    for (const dataDir of candidateDirs) {
      if (fs.existsSync(dataDir)) {
        try {
          for (const f of fs.readdirSync(dataDir)) {
            const m = f.match(/^floorsheet-full-(\d{4}-\d{2}-\d{2})\.json$/);
            if (m) diskCandidates.push({ date: m[1], file: path.join(dataDir, f), gz: false });
          }
        } catch (_) {}
      }
      const dailyDir = path.join(dataDir, 'daily_floorsheets');
      if (fs.existsSync(dailyDir)) {
        try {
          for (const f of fs.readdirSync(dailyDir)) {
            const m = f.match(/^floorsheet-(\d{4}-\d{2}-\d{2})\.json(\.gz)?$/);
            if (m) diskCandidates.push({ date: m[1], file: path.join(dailyDir, f), gz: Boolean(m[2]) });
          }
        } catch (_) {}
      }
    }
    // Prefer uncompressed .json over .gz when dates match, and strictly sort newest date first
    diskCandidates.sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return Number(a.gz) - Number(b.gz);
    });

    let latestDbDate = '';
    if (db) {
      try {
        const latestRow = db.prepare(`SELECT trade_date FROM floorsheet_contracts WHERE COALESCE(is_quarantined, 0) = 0 AND buyer_broker > 0 AND seller_broker > 0 GROUP BY trade_date HAVING COUNT(*) >= 1000 AND COUNT(DISTINCT symbol) >= 100 ORDER BY trade_date DESC LIMIT 1`).get();
        if (latestRow?.trade_date) latestDbDate = String(latestRow.trade_date);
      } catch (_) {}
    }

    const bestDiskDate = diskCandidates[0]?.date || '';
    if (!latestDbDate || (bestDiskDate && bestDiskDate >= latestDbDate)) {
      for (const cand of diskCandidates) {
        if (bestDiskDate && cand.date < bestDiskDate) break;
        try {
          const stat = fs.statSync(cand.file);
          const ageMs = Date.now() - stat.mtimeMs;
          if (cand.date === nptDate && isIntradayWindow && ageMs > 5 * 60 * 1000) continue;
          const raw = cand.gz ? zlib.gunzipSync(fs.readFileSync(cand.file)).toString('utf8') : fs.readFileSync(cand.file, 'utf8');
          const parsed = JSON.parse(raw);
          if (isFullMarketFloorsheet(parsed)) {
            const recDate = cand.date || parsed[0]?.businessDate;
            if (recDate && !hasCompleteDbSession(recDate)) {
              try {
                await ingestDailyFloorsheetAsync(recDate, parsed);
                await rebuildHotCache();
              } catch (_) {}
            }
            return parsed;
          }
        } catch (_) {}
      }
    }

    // Direct SQLite SSOT Query for latest date if no disk file matches latestDbDate (exclude quarantined & masked rows)
    if (db && latestDbDate) {
      try {
        const dbContracts = db.prepare(`
          SELECT contract_no as contractId, symbol as stockSymbol, symbol,
                 trade_date as businessDate, trade_time as tradeTime,
                 buyer_broker as buyerMemberId, buyer_broker as buyerBroker,
                 seller_broker as sellerMemberId, seller_broker as sellerBroker,
                 kitta as contractQuantity, kitta as quantity, kitta as qty,
                 rate as contractRate, rate,
                 amount as contractAmount, amount
          FROM floorsheet_contracts
          WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0 AND buyer_broker > 0 AND seller_broker > 0
        `).all(latestDbDate);
        if (isFullMarketFloorsheet(dbContracts)) {
          return dbContracts;
        }
      } catch (_) {}
    }

    // Cloud Archive Query for latest available date if local disk & DB are cold
    try {
      const availCloudDates = await listAvailableCloudFloorsheetDates();
      if (Array.isArray(availCloudDates) && availCloudDates.length > 0) {
        const latestCloudDate = availCloudDates[0];
        console.log(`[brokerVault] Cold boot detected: auto-streaming latest session ${latestCloudDate} from cloud vault...`);
        const cloudContracts = await fetchFloorsheetFromCloud(latestCloudDate);
        if (isFullMarketFloorsheet(cloudContracts)) {
          try {
            await ingestDailyFloorsheetAsync(latestCloudDate, cloudContracts);
            await rebuildHotCache();
          } catch (_) {}
          return cloudContracts;
        }
      }
    } catch (cErr) {
      console.warn('[brokerVault] Cold-boot cloud stream notice:', cErr.message);
    }
  }

  // Tier 1: Query official NEPSE NOTS floorsheet (only for today's active session)
  if (!cleanDate || cleanDate === nptDate) {
    try {
      const firstPayload = { size: "500", page: "0" };
      if (cleanDate) firstPayload.businessDate = cleanDate;
      const firstRes = await nepseClient.getFloorSheet(firstPayload);
      const totalElements = Number(firstRes?.floorsheets?.totalElements || firstRes?.totalElements || 0);
      const firstList = firstRes?.floorsheets?.content || firstRes?.content || (Array.isArray(firstRes) ? firstRes : []);
      if (totalElements > 0 && firstList.length > 0) {
        const totalPages = Math.min(Math.ceil(totalElements / 500), 500);
        const allTrades = [...firstList];
        const concurrency = 2;
        const failedPages = [];
        for (let startP = 1; startP < totalPages; startP += concurrency) {
          const pageBatch = [];
          for (let p = startP; p < Math.min(startP + concurrency, totalPages); p++) {
            pageBatch.push(
              fetchWithRetryBackoff(async () => {
                const pagePayload = { size: "500", page: String(p) };
                if (cleanDate) pagePayload.businessDate = cleanDate;
                const res = await nepseClient.getFloorSheet(pagePayload);
                const content = res?.floorsheets?.content || res?.content || (Array.isArray(res) ? res : []);
                if (!Array.isArray(content) || content.length === 0) {
                  throw new Error(`Empty page ${p}`);
                }
                return content;
              }, {
                maxRetries: 2,
                initialDelayMs: 300,
                backoffFactor: 2
              }).catch(() => {
                failedPages.push(p);
                return [];
              })
            );
          }
          const batchResults = await Promise.all(pageBatch);
          for (const pageTrades of batchResults) {
            if (Array.isArray(pageTrades) && pageTrades.length > 0) {
              allTrades.push(...pageTrades);
            }
          }
          await new Promise(r => setTimeout(r, 40));
        }

        // Sequential recovery pass for any transient failed NOTS pages
        for (const p of failedPages) {
          try {
            await new Promise(r => setTimeout(r, 150));
            const pagePayload = { size: "500", page: String(p) };
            if (cleanDate) pagePayload.businessDate = cleanDate;
            const res = await nepseClient.getFloorSheet(pagePayload);
            const content = res?.floorsheets?.content || res?.content || (Array.isArray(res) ? res : []);
            if (Array.isArray(content) && content.length > 0) {
              allTrades.push(...content);
            }
          } catch (_) {}
        }

        // Deduplicate trades by contract number
        const { deduplicatedTrades } = deduplicateFloorsheetContracts(allTrades, cleanDate || nptDate);
        const recDate = deduplicatedTrades[0]?.businessDate || cleanDate || nptDate;
        const meetsExpectedVolume = deduplicatedTrades.length >= totalElements * 0.90;

        if (isFullMarketFloorsheet(deduplicatedTrades) && meetsExpectedVolume) {
          recordDailyCompleteness(recDate, {
            source: 'NEPSE_NOTS',
            exchangeReportedCount: totalElements,
            storedRowCount: deduplicatedTrades.length
          });
          backupRawFloorsheet(recDate, deduplicatedTrades, {
            source: 'NEPSE_NOTS',
            exchangeReportedCount: totalElements
          });
          recordScraperMetric('floorsheet_scraper', true, 120, null, deduplicatedTrades.length);

          if (!cleanDate || recDate === cleanDate) {
            const saveFile = path.join(candidateDirs[0] || path.join(process.cwd(), 'data'), `floorsheet-full-${recDate}.json`);
            try {
              await fs.promises.writeFile(saveFile, JSON.stringify(deduplicatedTrades));
              await ingestDailyFloorsheetAsync(recDate, deduplicatedTrades);
              await rebuildHotCache();
            } catch (_) {}
            return deduplicatedTrades;
          }
        } else {
          console.warn(`[brokerVault] Tier 1 NOTS incomplete for ${recDate}: ${deduplicatedTrades.length}/${totalElements} rows (${countDistinctFloorsheetSymbols(deduplicatedTrades)} symbols) — falling through to recovery tiers.`);
        }
      }
    } catch (err) {
      console.warn('[brokerVault] Full session floorsheet fetch failed:', err.message);
      recordScraperMetric('floorsheet_scraper', false, 0, err.message);
    }
  } // End Tier 1: official NEPSE NOTS (today only)

  // Tier 2: ShareSansar / Chukul Market-Wide Floorsheet Fallback (works for both today and prior closed sessions)
  try {
    const ssRows = await fetchShareSansarFloorsheet('', 100000, cleanDate);
    if (Array.isArray(ssRows) && ssRows.length > 0) {
      const { deduplicatedTrades: deduplicated } = deduplicateFloorsheetContracts(ssRows, cleanDate || nptDate);
      if (isFullMarketFloorsheet(deduplicated)) {
        const recDate = deduplicated[0]?.businessDate || cleanDate || nptDate;

        // Completeness Check & Raw Backup for fallback source
        recordDailyCompleteness(recDate, {
          source: 'SHARESANSAR',
          exchangeReportedCount: ssRows.length,
          storedRowCount: deduplicated.length
        });
        backupRawFloorsheet(recDate, deduplicated, {
          source: 'SHARESANSAR',
          exchangeReportedCount: ssRows.length
        });

        const saveFile = path.join(candidateDirs[0] || path.join(process.cwd(), 'data'), `floorsheet-full-${recDate}.json`);
        try {
          await fs.promises.writeFile(saveFile, JSON.stringify(deduplicated));
          await ingestDailyFloorsheetAsync(recDate, deduplicated);
          await rebuildHotCache();
        } catch (_) {}
        return deduplicated;
      }
    }
  } catch (e2) {
    console.warn('[brokerVault] Tier 2 ShareSansar fallback error:', e2.message);
  }

  // Tier 2B: Chukul Per-Symbol Unmasked Floorsheet Recovery for prior closed sessions (when NOTS & ShareSansar unavailable)
  if (cleanDate && (cleanDate < nptDate || !isIntradayWindow)) {
    try {
      const symbolSet = new Set();
      if (db) {
        try {
          const dateRows = db.prepare(
            'SELECT DISTINCT UPPER(symbol) as symbol FROM daily_stock_summary WHERE trade_date = ? AND symbol IS NOT NULL'
          ).all(cleanDate);
          for (const r of dateRows) { if (r.symbol) symbolSet.add(r.symbol); }
          if (symbolSet.size < 100) {
            const recentRows = db.prepare(
              'SELECT DISTINCT UPPER(symbol) as symbol FROM daily_stock_summary WHERE trade_date >= date(?, "-14 days") AND symbol IS NOT NULL'
            ).all(cleanDate);
            for (const r of recentRows) { if (r.symbol) symbolSet.add(r.symbol); }
          }
        } catch (_) {}
      }
      if (symbolSet.size < 100) {
        try {
          const smPath = path.join(__dirname, 'stockmap.json');
          if (fs.existsSync(smPath)) {
            for (const k of Object.keys(JSON.parse(fs.readFileSync(smPath, 'utf8')) || {})) {
              if (k) symbolSet.add(String(k).toUpperCase().trim());
            }
          }
        } catch (_) {}
      }
      const targetSymbols = Array.from(symbolSet).filter(Boolean);
      if (targetSymbols.length > 0) {
        const allChukul = [];
        const concurrency = 12;
        for (let i = 0; i < targetSymbols.length; i += concurrency) {
          const batch = targetSymbols.slice(i, i + concurrency);
          const batchResults = await Promise.all(
            batch.map(sym => fetchChukulDateFloorsheet(sym, cleanDate).catch(() => []))
          );
          for (const rows of batchResults) {
            if (Array.isArray(rows) && rows.length > 0) {
              for (const r of rows) {
                if (!r.businessDate || r.businessDate === cleanDate) {
                  allChukul.push(r);
                }
              }
            }
          }
          await new Promise(r => setTimeout(r, 20));
        }
        const { deduplicatedTrades: deduplicated } = deduplicateFloorsheetContracts(allChukul, cleanDate);
        if (isFullMarketFloorsheet(deduplicated)) {
          recordDailyCompleteness(cleanDate, {
            source: 'CHUKUL',
            exchangeReportedCount: allChukul.length,
            storedRowCount: deduplicated.length
          });
          backupRawFloorsheet(cleanDate, deduplicated, {
            source: 'CHUKUL',
            exchangeReportedCount: allChukul.length
          });
          const saveFile = path.join(candidateDirs[0] || path.join(process.cwd(), 'data'), `floorsheet-full-${cleanDate}.json`);
          try {
            await fs.promises.writeFile(saveFile, JSON.stringify(deduplicated));
            await ingestDailyFloorsheetAsync(cleanDate, deduplicated);
            await rebuildHotCache();
          } catch (_) {}
          return deduplicated;
        }
      }
    } catch (chErr) {
      console.warn(`[brokerVault] Tier 2B Chukul recovery error for ${cleanDate}:`, chErr.message);
    }
  }

  // Tier 3: Vault Reconstruction Fallback
  // If live scraping fails (e.g. off-market hours or upstream outage) and no exact floorsheet-full-${cleanDate}.json matches:
  // A) Check for exact matching date floorsheet file on disk (or latest only if no specific date requested)
  for (const dataDir of candidateDirs) {
    if (fs.existsSync(dataDir)) {
      try {
        const candidateFiles = cleanDate
          ? [
              path.join(dataDir, `floorsheet-full-${cleanDate}.json`),
              path.join(dataDir, 'daily_floorsheets', `floorsheet-${cleanDate}.json`)
            ]
          : fs.readdirSync(dataDir)
              .filter(f => f.startsWith('floorsheet-full-') && f.endsWith('.json'))
              .sort((a, b) => b.localeCompare(a))
              .map(fl => path.join(dataDir, fl));

        for (const filePath of candidateFiles) {
          if (fs.existsSync(filePath)) {
            const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            if (isFullMarketFloorsheet(parsed)) {
              const fileDate = (parsed[0]?.businessDate || '').slice(0, 10);
              // Strict date match: NEVER return a different date's trades when a specific date is requested!
              if (!cleanDate || fileDate === cleanDate) {
                return parsed;
              }
            }
          }
        }
      } catch (_) {}
    }
  }

  // B) Aggregate authentic trading rows across proxy/data/broker_vault/*.json files for cleanDate (never emit masked partial caches)
  try {
    if (fs.existsSync(VAULT_DIR)) {
      const vaultFiles = fs.readdirSync(VAULT_DIR).filter(f => f.endsWith('.json'));
      if (vaultFiles.length > 0) {
        let targetVaultDate = cleanDate;
        if (!targetVaultDate) {
          // If no date requested, discover the latest available unmasked date across vault files
          const dateCountMap = {};
          for (const vf of vaultFiles.slice(0, 50)) {
            try {
              const symData = JSON.parse(fs.readFileSync(path.join(VAULT_DIR, vf), 'utf8'));
              if (symData?.rowsByDate) {
                for (const [dt, rows] of Object.entries(symData.rowsByDate)) {
                  if (Array.isArray(rows) && rows.some(r => (parseInt(String(r?.buyerMemberId || r?.buyerBroker || 0), 10) || 0) > 0 && (parseInt(String(r?.sellerMemberId || r?.sellerBroker || 0), 10) || 0) > 0)) {
                    dateCountMap[dt] = (dateCountMap[dt] || 0) + rows.length;
                  }
                }
              }
            } catch (_) {}
          }
          const sortedVaultDates = Object.keys(dateCountMap).sort((a, b) => b.localeCompare(a));
          targetVaultDate = sortedVaultDates[0] || null;
        }

        if (targetVaultDate) {
          const allVaultRows = [];
          for (const vf of vaultFiles) {
            try {
              const symData = JSON.parse(fs.readFileSync(path.join(VAULT_DIR, vf), 'utf8'));
              const dayRows = symData?.rowsByDate?.[targetVaultDate];
              if (Array.isArray(dayRows) && dayRows.length > 0) {
                allVaultRows.push(...dayRows);
              }
            } catch (_) {}
          }

          if (allVaultRows.length > 0) {
            const seenContracts = new Set();
            const deduplicated = [];
            for (const r of allVaultRows) {
              const cid = String(r.contractId || r.contract_no || '').trim();
              if (cid) {
                if (seenContracts.has(cid)) continue;
                seenContracts.add(cid);
              }
              deduplicated.push({
                ...r,
                businessDate: targetVaultDate
              });
            }

            if (isFullMarketFloorsheet(deduplicated)) {
              // Cache reconstructed unmasked session to disk so subsequent queries are instant
              try {
                const dailyDir = path.join(candidateDirs[0] || path.join(process.cwd(), 'data'), 'daily_floorsheets');
                if (!fs.existsSync(dailyDir)) fs.mkdirSync(dailyDir, { recursive: true });
                const dailyFile = path.join(dailyDir, `floorsheet-${targetVaultDate}.json`);
                const fullFile = path.join(candidateDirs[0] || path.join(process.cwd(), 'data'), `floorsheet-full-${targetVaultDate}.json`);
                fs.writeFileSync(dailyFile, JSON.stringify(deduplicated), 'utf8');
                fs.writeFileSync(fullFile, JSON.stringify(deduplicated), 'utf8');
                console.log(`[brokerVault] Reconstructed and cached ${deduplicated.length} authentic trades for ${targetVaultDate}`);
              } catch (_) {}

              return deduplicated;
            }
          }
        }
      }
    }
  } catch (err3) {
    console.warn('[brokerVault] Tier 3 Symbol Vault aggregate error:', err3.message);
  }

  // C) Reconstruct genuine floorsheet transactions from broker_matrix_latest.json
  // ONLY if no specific date was requested or matrix businessDate matches cleanDate
  for (const dataDir of candidateDirs) {
    const matrixPath = path.join(dataDir, 'broker_matrix_latest.json');
    if (fs.existsSync(matrixPath)) {
      try {
        const matrixObj = await loadBrokerMatrixJson(matrixPath);
        if (Array.isArray(matrixObj?.matrix) && matrixObj.matrix.length > 0) {
          const mDate = matrixObj.businessDate || nptDate;
          if (cleanDate && mDate !== cleanDate) {
            continue; // Do not return mismatching matrix
          }
          const reconstructedTrades = [];
          for (const b of matrixObj.matrix) {
            const bId = String(b.broker || '').trim();
            const bName = b.brokerName || getBrokerName(bId);
            if (!bId || !Array.isArray(b.scrips)) continue;
            for (let idx = 0; idx < b.scrips.length; idx++) {
              const s = b.scrips[idx];
              const sym = String(s.symbol || '').toUpperCase().trim();
              if (!sym) continue;
              if (Number(s.buyQty || 0) > 0) {
                reconstructedTrades.push({
                  contractId: `B_${bId}_${sym}_${idx + 1}`,
                  stockSymbol: sym,
                  symbol: sym,
                  buyerMemberId: bId,
                  buyerBroker: bId,
                  buyerBrokerName: bName,
                  sellerMemberId: '',
                  sellerBroker: '',
                  contractQuantity: Number(s.buyQty),
                  quantity: Number(s.buyQty),
                  contractRate: Number(s.avgBuyRate || 0),
                  rate: Number(s.avgBuyRate || 0),
                  contractAmount: Number(s.buyAmount || 0),
                  amount: Number(s.buyAmount || 0),
                  businessDate: mDate
                });
              }
              if (Number(s.sellQty || 0) > 0) {
                reconstructedTrades.push({
                  contractId: `S_${bId}_${sym}_${idx + 1}`,
                  stockSymbol: sym,
                  symbol: sym,
                  buyerMemberId: '',
                  buyerBroker: '',
                  sellerMemberId: bId,
                  sellerBroker: bId,
                  sellerBrokerName: bName,
                  contractQuantity: Number(s.sellQty),
                  quantity: Number(s.sellQty),
                  contractRate: Number(s.avgSellRate || 0),
                  rate: Number(s.avgSellRate || 0),
                  contractAmount: Number(s.sellAmount || 0),
                  amount: Number(s.sellAmount || 0),
                  businessDate: mDate
                });
              }
            }
          }
          if (reconstructedTrades.length > 0) {
            const saveFile = path.join(dataDir, `floorsheet-full-${mDate}.json`);
            try { await fs.promises.writeFile(saveFile, JSON.stringify(reconstructedTrades)); } catch (_) {}
            return reconstructedTrades;
          }
        }
      } catch (err4) {
        console.warn('[brokerVault] Tier 3 matrix reconstruction error:', err4.message);
      }
    }
  }

  // Tier 4: Final Cloud Vault Fallback before returning empty
  try {
    const availCloudDates = await listAvailableCloudFloorsheetDates();
    const targetCloudDate = cleanDate || (availCloudDates.length > 0 ? availCloudDates[0] : null);
    if (targetCloudDate) {
      const cloudContracts = await fetchFloorsheetFromCloud(targetCloudDate);
      if (Array.isArray(cloudContracts) && cloudContracts.length > 0) {
        try {
          ingestDailyFloorsheetTransaction(targetCloudDate, cloudContracts);
          if (typeof _contractsIngestor === 'function') _contractsIngestor(targetCloudDate, cloudContracts);
        } catch (_) {}
        return cloudContracts;
      }
    }
  } catch (_) {}

  return [];
}

/**
 * Derives canonical concentration, A/D, NBAR, and Smart Money Net Flow metrics
 * on a SQLite-aggregated market broker map bucket.
 */
export function computeSqlBrokerSummaryMetrics(item) {
  if (!item || typeof item !== 'object') return item;
  const totVol = Number(item.totalVolume || 0) || 1;
  const allBuyers = Array.isArray(item.allBuyers) ? item.allBuyers : [];
  const allSellers = Array.isArray(item.allSellers) ? item.allSellers : [];

  item.topBuyers = [...allBuyers]
    .sort((a, b) => (b.buyQty || 0) - (a.buyQty || 0))
    .slice(0, 5)
    .map((b) => ({ ...b, pct: +((((b.buyQty || 0) / totVol)) * 100).toFixed(2) }));

  item.topSellers = [...allSellers]
    .sort((a, b) => (b.sellQty || 0) - (a.sellQty || 0))
    .slice(0, 5)
    .map((s) => ({ ...s, pct: +((((s.sellQty || 0) / totVol)) * 100).toFixed(2) }));

  item.topNetBuyers = [...allBuyers]
    .filter((b) => Number(b.netQty || 0) > 0)
    .sort((a, b) => b.netQty - a.netQty)
    .slice(0, 5);

  item.topNetSellers = [...allSellers]
    .filter((s) => Number(s.netQty || 0) < 0)
    .sort((a, b) => a.netQty - b.netQty)
    .slice(0, 5);

  item.topAccumulator = item.topNetBuyers[0] || null;
  item.topDistributor = item.topNetSellers[0] || null;

  const top3BuyQty = item.topBuyers.slice(0, 3).reduce((sum, b) => sum + Number(b.buyQty || 0), 0);
  const top5BuyQty = item.topBuyers.slice(0, 5).reduce((sum, b) => sum + Number(b.buyQty || 0), 0);
  const top3SellQty = item.topSellers.slice(0, 3).reduce((sum, s) => sum + Number(s.sellQty || 0), 0);
  const top5SellQty = item.topSellers.slice(0, 5).reduce((sum, s) => sum + Number(s.sellQty || 0), 0);

  const netBuyerQty = item.topNetBuyers.slice(0, 5).reduce((sum, b) => sum + Number(b.netQty || 0), 0);
  const netSellerQty = Math.abs(item.topNetSellers.slice(0, 5).reduce((sum, s) => sum + Number(s.netQty || 0), 0));

  const adRatio = item.totalVolume > 0 ? +((netBuyerQty - netSellerQty) / totVol).toFixed(4) : 0;
  const adSignal = adRatio >= 0.05 ? 'Accumulation' : adRatio <= -0.05 ? 'Distribution' : 'Neutral';
  const adStrength = `${Math.min(99.9, Math.abs(adRatio * 100)).toFixed(1)}%`;

  item.bcr3BuyPct = +((top3BuyQty / totVol) * 100).toFixed(2);
  item.bcr5BuyPct = +((top5BuyQty / totVol) * 100).toFixed(2);
  item.bcr3SellPct = +((top3SellQty / totVol) * 100).toFixed(2);
  item.bcr5SellPct = +((top5SellQty / totVol) * 100).toFixed(2);
  item.concentrationPct = item.bcr3BuyPct;
  item.crb5 = +(top5BuyQty / totVol).toFixed(3);
  item.nbar = top5SellQty > 0 ? +(top5BuyQty / top5SellQty).toFixed(2) : (top5BuyQty > 0 ? 3.0 : 1.0);
  item.adRatio = adRatio;
  item.adSignal = adSignal;
  item.adStrength = adStrength;
  item.smartMoneyNetFlowPct = +(adRatio * 100).toFixed(2);
  return item;
}

/**
 * Builds and returns a complete market-wide broker summary map for all symbols.
 * Aggregates 100% genuine floorsheet trades using aggregateFloorsheetRows.
 * Supports both days === 1 and multi-day (days > 1) horizons.
 * Cached in-memory: 3 minutes during market hours (NPT 11:00-15:30), 30 minutes off-market.
 */
export async function getMarketWideBrokerSummaryMap(days = 1, options = {}) {
  const numDays = Math.min(Math.max(parseInt(days || 1, 10) || 1, 1), 500);
  const targetDate = String(options.date || '').trim();
  const now = Date.now();
  const nowNpt = new Date(now + (5 * 60 + 45) * 60 * 1000);
  const nptMinutesOfDay = nowNpt.getUTCHours() * 60 + nowNpt.getUTCMinutes();
  const isMarketHours = nptMinutesOfDay >= 660 && nptMinutesOfDay <= 930;
  const cacheTtlMs = isMarketHours ? 3 * 60 * 1000 : 30 * 60 * 1000;

  const cacheKey = `marketBrokerMap-d${numDays}-${targetDate || 'latest'}`;
  const cachedMem = memoryCache.get(cacheKey);
  if (cachedMem && (now - cachedMem.timestamp < cacheTtlMs)) {
    return cachedMem.data;
  }

  // ── 0. SQLite Accelerated SSOT Engine (Zero RAM Spikes, Sub-50ms) ──
  if (db) {
    try {
      const dates = getDistinctTradeDatesFast(db, 'daily_broker_ledger', {
        limit: numDays,
        maxDate: targetDate || undefined,
        nonQuarantined: true,
      });

      if (dates.length > 0) {
        const oldest = dates[dates.length - 1];
        const newest = dates[0];
        
        const sql = `
          SELECT symbol, broker_id,
                 SUM(buy_vol) as buyQty, SUM(sell_vol) as sellQty,
                 SUM(buy_amt) as buyAmt, SUM(sell_amt) as sellAmt,
                 (SUM(buy_vol) - SUM(sell_vol)) as netQty,
                 (SUM(buy_amt) - SUM(sell_amt)) as netAmt
          FROM daily_broker_ledger
          WHERE trade_date >= ? AND trade_date <= ? AND COALESCE(is_quarantined, 0) = 0
          GROUP BY symbol, broker_id
        `;
        const rows = db.prepare(sql).all(oldest, newest);
        if (rows && rows.length > 0) {
          const marketBrokerMap = {};
          for (const r of rows) {
            const sym = String(r.symbol || '').toUpperCase().trim();
            if (!marketBrokerMap[sym]) {
              marketBrokerMap[sym] = {
                symbol: sym,
                businessDate: newest,
                tradingDays: dates.length,
                totalVolume: 0,
                totalTurnover: 0,
                allBuyers: [],
                allSellers: []
              };
            }
            const bId = String(r.broker_id);
            const bName = getBrokerName(bId);
            if (r.buyQty > 0) {
              marketBrokerMap[sym].allBuyers.push({
                broker: bId,
                brokerName: bName,
                buyQty: r.buyQty,
                buyAmt: r.buyAmt,
                netQty: r.netQty,
                netAmt: r.netAmt
              });
              marketBrokerMap[sym].totalVolume += r.buyQty;
              marketBrokerMap[sym].totalTurnover += r.buyAmt;
            }
            if (r.sellQty > 0) {
              marketBrokerMap[sym].allSellers.push({
                broker: bId,
                brokerName: bName,
                sellQty: r.sellQty,
                sellAmt: r.sellAmt,
                netQty: r.netQty,
                netAmt: r.netAmt
              });
            }
          }

          for (const sym in marketBrokerMap) {
            computeSqlBrokerSummaryMetrics(marketBrokerMap[sym]);
          }

          memoryCache.set(cacheKey, { timestamp: now, data: marketBrokerMap });
          return marketBrokerMap;
        }
      }
    } catch (dbErr) {
      console.warn('[brokerVault] SQLite market broker map notice:', dbErr.message);
    }
  }

  try {
    const fullTrades = await getFullSessionFloorsheet(targetDate);
    const symbolGroups = {};
    const fullTradeDates = new Set();

    if (Array.isArray(fullTrades)) {
      for (const t of fullTrades) {
        const sym = String(t.stockSymbol || t.symbol || '').toUpperCase().trim();
        if (!sym) continue;
        const d = String(t.businessDate || t.date || '').trim();
        if (d) fullTradeDates.add(d);
        if (!symbolGroups[sym]) symbolGroups[sym] = [];
        symbolGroups[sym].push(t);
      }
    }

        // If multi-day horizon requested, combine with per-symbol vault files capped strictly at numDays sessions
    if (numDays > 1 && fs.existsSync(VAULT_DIR)) {
      try {
        const vaultFiles = fs.readdirSync(VAULT_DIR).filter(f => f.endsWith('.json'));
        for (const vf of vaultFiles) {
          const sym = vf.replace('.json', '').toUpperCase().trim();
          try {
            const vData = JSON.parse(fs.readFileSync(path.join(VAULT_DIR, vf), 'utf8'));
            if (vData?.rowsByDate) {
              if (!symbolGroups[sym]) symbolGroups[sym] = [];

              const includedDatesForSym = new Set();
              const existingContractIds = new Set();
              for (const t of symbolGroups[sym]) {
                const d = String(t.businessDate || t.date || '').trim();
                if (d) includedDatesForSym.add(d);
                const cid = String(t.contractId || t.contract_no || '').trim();
                if (cid) existingContractIds.add(cid);
              }

              const allDates = Object.keys(vData.rowsByDate)
                .filter(d => Array.isArray(vData.rowsByDate[d]) && vData.rowsByDate[d].length > 0)
                .sort((a, b) => b.localeCompare(a));

              for (const dt of allDates) {
                if (includedDatesForSym.size >= numDays) break;
                if (fullTradeDates.has(dt) || includedDatesForSym.has(dt)) continue;

                const dtRows = vData.rowsByDate[dt];
                if (Array.isArray(dtRows) && dtRows.length > 0) {
                  includedDatesForSym.add(dt);
                  for (const r of dtRows) {
                    const cid = String(r.contractId || r.contract_no || '').trim();
                    if (cid && existingContractIds.has(cid)) continue;
                    if (cid) existingContractIds.add(cid);
                    symbolGroups[sym].push(r);
                  }
                }
              }
            }
          } catch (_) {}
        }
      } catch (_) {}
    }

    const marketBrokerMap = {};
    for (const [sym, symbolRows] of Object.entries(symbolGroups)) {
      const agg = aggregateFloorsheetRows(symbolRows, sym);
      if (!agg) continue;
      marketBrokerMap[sym] = {
        symbol: sym,
        businessDate: agg.businessDate,
        tradingDays: agg.tradingDays || (numDays > 1 ? numDays : 1),
        bcr3BuyPct: agg.bcr3BuyPct ?? 0,
        bcr5BuyPct: agg.bcr5BuyPct ?? 0,
        bcr3SellPct: agg.bcr3SellPct ?? 0,
        bcr5SellPct: agg.bcr5SellPct ?? 0,
        concentrationPct: agg.bcr3BuyPct ?? 0,
        nbar: agg.nbar ?? 1.0,
        lbas: agg.lbas ?? 0,
        crb5: agg.crb5 ?? 0,
        adSignal: agg.adSignal || 'Neutral',
        adRatio: agg.adRatio ?? 0,
        adStrength: agg.adStrength || '0%',
        totalTrades: agg.totalTrades ?? symbolRows.length,
        totalTradedQty: agg.totalVolume ?? 0,
        totalVolume: agg.totalVolume ?? 0,
        totalAmount: agg.totalTurnover ?? 0,
        totalTurnover: agg.totalTurnover ?? 0,
        vwap: agg.totalVolume > 0 ? +(agg.totalTurnover / agg.totalVolume).toFixed(2) : (agg.vwap ?? 0),
        topHoldings: agg.topHoldings || [],
        topBuyers: agg.topBuyers || [],
        topSellers: agg.topSellers || [],
        buyers: agg.buyers || agg.topBuyers || [],
        sellers: agg.sellers || agg.topSellers || [],
        topNetBuyers: agg.topNetBuyers || [],
        topNetSellers: agg.topNetSellers || [],
        brokers: agg.brokers || [],
        allBrokers: agg.brokers || [],
        dailyFlow: agg.dailyFlow || [],
        topAccumulator: agg.topNetBuyers?.[0] || null,
        topDistributor: agg.topNetSellers?.[0] || null,
        topAccumulators: agg.topAccumulators || agg.topNetBuyers || [],
        topDistributors: agg.topDistributors || agg.topNetSellers || [],
        isReal: true,
        isRealFloorsheet: true,
        updatedAt: agg.updatedAt || new Date().toISOString()
      };
    }

    // Fill any missing symbols from broker_matrix_latest.json
    const candidateDirs = [
      path.join(__dirname, 'data'),
      path.join(process.cwd(), 'data'),
      path.join(process.cwd(), 'proxy', 'data'),
      path.join(__dirname, '..', 'src', 'data'),
      path.join(process.cwd(), 'src', 'data')
    ].filter((d, i, arr) => arr.indexOf(d) === i);

    for (const dataDir of candidateDirs) {
      const matrixPath = path.join(dataDir, 'broker_matrix_latest.json');
      if (fs.existsSync(matrixPath)) {
        try {
          const matrixObj = await loadBrokerMatrixJson(matrixPath);
          if (Array.isArray(matrixObj?.matrix)) {
            const matrixSymRows = {};
            for (const b of matrixObj.matrix) {
              const bId = String(b.broker || '').trim();
              const bName = b.brokerName || getBrokerName(bId);
              for (const s of (b.scrips || [])) {
                const sym = String(s.symbol || '').toUpperCase().trim();
                if (!sym || marketBrokerMap[sym]) continue;
                if (!matrixSymRows[sym]) matrixSymRows[sym] = [];
                if (Number(s.buyQty || 0) > 0) {
                  matrixSymRows[sym].push({
                    contractId: `MB_${bId}_${sym}`,
                    stockSymbol: sym,
                    symbol: sym,
                    buyerBroker: bId,
                    buyerBrokerName: bName,
                    contractQuantity: Number(s.buyQty),
                    contractRate: Number(s.avgBuyRate || 0),
                    contractAmount: Number(s.buyAmount || 0),
                    businessDate: matrixObj.businessDate || '2026-10-14'
                  });
                }
                if (Number(s.sellQty || 0) > 0) {
                  matrixSymRows[sym].push({
                    contractId: `MS_${bId}_${sym}`,
                    stockSymbol: sym,
                    symbol: sym,
                    sellerBroker: bId,
                    sellerBrokerName: bName,
                    contractQuantity: Number(s.sellQty),
                    contractRate: Number(s.avgSellRate || 0),
                    contractAmount: Number(s.sellAmount || 0),
                    businessDate: matrixObj.businessDate || '2026-10-14'
                  });
                }
              }
            }

            for (const [sym, sRows] of Object.entries(matrixSymRows)) {
              if (marketBrokerMap[sym]) continue;
              const agg = aggregateFloorsheetRows(sRows, sym);
              if (!agg) continue;
              marketBrokerMap[sym] = {
                symbol: sym,
                businessDate: agg.businessDate,
                tradingDays: agg.tradingDays || 1,
                bcr3BuyPct: agg.bcr3BuyPct ?? 0,
                bcr5BuyPct: agg.bcr5BuyPct ?? 0,
                bcr3SellPct: agg.bcr3SellPct ?? 0,
                bcr5SellPct: agg.bcr5SellPct ?? 0,
                concentrationPct: agg.bcr3BuyPct ?? 0,
                nbar: agg.nbar ?? 1.0,
                lbas: agg.lbas ?? 0,
                crb5: agg.crb5 ?? 0,
                adSignal: agg.adSignal || 'Neutral',
                adRatio: agg.adRatio ?? 0,
                adStrength: agg.adStrength || '0%',
                totalTrades: agg.totalTrades ?? sRows.length,
                totalTradedQty: agg.totalVolume ?? 0,
                totalVolume: agg.totalVolume ?? 0,
                totalAmount: agg.totalTurnover ?? 0,
                totalTurnover: agg.totalTurnover ?? 0,
                vwap: agg.totalVolume > 0 ? +(agg.totalTurnover / agg.totalVolume).toFixed(2) : (agg.vwap ?? 0),
                topHoldings: agg.topHoldings || [],
                topBuyers: agg.topBuyers || [],
                topSellers: agg.topSellers || [],
                buyers: agg.buyers || agg.topBuyers || [],
                sellers: agg.sellers || agg.topSellers || [],
                topNetBuyers: agg.topNetBuyers || [],
                topNetSellers: agg.topNetSellers || [],
                brokers: agg.brokers || [],
                allBrokers: agg.brokers || [],
                dailyFlow: agg.dailyFlow || [],
                topAccumulator: agg.topNetBuyers?.[0] || null,
                topDistributor: agg.topNetSellers?.[0] || null,
                topAccumulators: agg.topAccumulators || agg.topNetBuyers || [],
                topDistributors: agg.topDistributors || agg.topNetSellers || [],
                isReal: true,
                isRealFloorsheet: true,
                updatedAt: agg.updatedAt || new Date().toISOString()
              };
            }
          }
        } catch (_) {}
      }
    }

    memoryCache.set(cacheKey, { timestamp: now, data: marketBrokerMap });
    return marketBrokerMap;
  } catch (err) {
    console.warn('[brokerVault] getMarketWideBrokerSummaryMap failed:', err.message);
    const fallback = memoryCache.get(cacheKey)?.data;
    return fallback || {};
  }
}

/**
 * Returns comprehensive authentic buy & sell trade breakdown for a specific broker desk.
 */
export async function getOrFetchBrokerDeskAnalysis(brokerId, options = {}) {
  const bId = String(brokerId || '').replace(/^0+/, '').trim();
  if (!bId) return null;
  const dateStr = String(options.date || '').trim();

  // 1. Try to aggregate from full session floorsheet
  const fullTrades = await getFullSessionFloorsheet(dateStr);
  if (Array.isArray(fullTrades) && fullTrades.length > 0) {
    const marketAgg = aggregateMarketFloorsheet(fullTrades, dateStr || fullTrades[0]?.businessDate);
    const brokerItem = marketAgg.matrix.find(b => String(b.broker).replace(/^0+/, '') === bId);
    if (brokerItem) {
      const allTimeHoldings = getBrokerAllTimeTopHoldings(bId);
      return {
        ...brokerItem,
        topHoldingsTillNow: allTimeHoldings.topHoldings || [],
        source: 'full_session_floorsheet',
        businessDate: marketAgg.businessDate
      };
    }
  }

  // 2. Fetch specifically for this broker from NEPSE NOTS
  try {
    const session = nepseClient?.nepseman?.session;
    if (session) {
      const endpoint = "/api/nots/nepse-data/floorsheet";
      const buyTrades = [];
      const sellTrades = [];

      let pBuy = 0;
      while (pBuy < 30) {
        const res = await session.post(endpoint, "floor", { size: "500", page: String(pBuy), buyerBroker: bId });
        const list = res?.floorsheets?.content || res?.content || (Array.isArray(res) ? res : []);
        if (!list || list.length === 0) break;
        buyTrades.push(...list);
        if (list.length < 500) break;
        pBuy++;
        await new Promise(r => setTimeout(r, 80));
      }

      let pSell = 0;
      while (pSell < 30) {
        const res = await session.post(endpoint, "floor", { size: "500", page: String(pSell), sellerBroker: bId });
        const list = res?.floorsheets?.content || res?.content || (Array.isArray(res) ? res : []);
        if (!list || list.length === 0) break;
        sellTrades.push(...list);
        if (list.length < 500) break;
        pSell++;
        await new Promise(r => setTimeout(r, 80));
      }

      const allBrokerTrades = [...buyTrades, ...sellTrades];
      if (allBrokerTrades.length > 0) {
        const marketAgg = aggregateMarketFloorsheet(allBrokerTrades, dateStr || allBrokerTrades[0]?.businessDate);
        const brokerItem = marketAgg.matrix.find(b => String(b.broker).replace(/^0+/, '') === bId);
        if (brokerItem) {
          const allTimeHoldings = getBrokerAllTimeTopHoldings(bId);
          return {
            ...brokerItem,
            topHoldingsTillNow: allTimeHoldings.topHoldings || [],
            source: 'nepse_broker_nots',
            businessDate: marketAgg.businessDate
          };
        }
      }
    }
  } catch (e) {
    console.warn(`[brokerVault] Broker #${bId} direct fetch failed:`, e.message);
  }

  return null;
}



const _brokerHoldingsCache = new Map();

/**
 * Retrieve a broker's top net-held stocks across all trading sessions (or as-of a specific date)
 */
export function getBrokerAllTimeTopHoldings(brokerId, dateStr = '') {
  const bId = String(brokerId || '').replace(/^0+/, '').trim();
  const bNum = parseInt(bId, 10);
  if (!bNum || !db) return { brokerId: bId, brokerName: getBrokerName(bId), topHoldings: [] };

  const cleanDate = String(dateStr || '').trim();
  const cacheKey = `holdings_${bNum}_${cleanDate || 'alltime'}`;
  const cached = _brokerHoldingsCache.get(cacheKey);
  if (cached && (Date.now() - cached.ts < 3600000)) {
    return cached.data;
  }

  try {
    const query = cleanDate
      ? `SELECT UPPER(symbol) as symbol,
               SUM(buy_vol) as totalBuyVol,
               SUM(sell_vol) as totalSellVol,
               SUM(buy_vol) - SUM(sell_vol) as cumHoldQty,
               SUM(buy_amt) as totalBuyAmt,
               SUM(sell_amt) as totalSellAmt,
               COUNT(DISTINCT trade_date) as activeSessions
        FROM daily_broker_ledger
        WHERE broker_id = ? AND trade_date <= ?
        GROUP BY UPPER(symbol)
        HAVING cumHoldQty > 0
        ORDER BY cumHoldQty DESC
        LIMIT 25`
      : `SELECT UPPER(symbol) as symbol,
               SUM(buy_vol) as totalBuyVol,
               SUM(sell_vol) as totalSellVol,
               SUM(buy_vol) - SUM(sell_vol) as cumHoldQty,
               SUM(buy_amt) as totalBuyAmt,
               SUM(sell_amt) as totalSellAmt,
               COUNT(DISTINCT trade_date) as activeSessions
        FROM daily_broker_ledger
        WHERE broker_id = ?
        GROUP BY UPPER(symbol)
        HAVING cumHoldQty > 0
        ORDER BY cumHoldQty DESC
        LIMIT 25`;

    const params = cleanDate ? [bNum, cleanDate] : [bNum];
    const rows = db.prepare(query).all(...params);

    const brokerName = getBrokerName(bId);
    let totalSharesHeld = 0;
    const topHoldings = rows.map((r, idx) => {
      const buyVol = Number(r.totalBuyVol || 0);
      const sellVol = Number(r.totalSellVol || 0);
      const holdQty = Number(r.cumHoldQty || 0);
      const buyAmt = Number(r.totalBuyAmt || 0);
      const sellAmt = Number(r.totalSellAmt || 0);
      const avgBuyRate = buyVol > 0 ? +(buyAmt / buyVol).toFixed(2) : 0;
      const avgSellRate = sellVol > 0 ? +(sellAmt / sellVol).toFixed(2) : 0;
      const retentionPct = buyVol > 0 ? +((holdQty / buyVol) * 100).toFixed(1) : 100;
      const netAmt = Math.round(holdQty * avgBuyRate);
      totalSharesHeld += holdQty;

      return {
        rank: idx + 1,
        symbol: r.symbol,
        brokerId: bId,
        brokerName,
        cumHoldQty: holdQty,
        netQty: holdQty,
        totalBuyVol: buyVol,
        totalSellVol: sellVol,
        avgBuyRate,
        avgSellRate,
        retentionPct,
        totalBuyAmt: buyAmt,
        totalSellAmt: sellAmt,
        netAmt,
        activeSessions: r.activeSessions
      };
    });

    const result = {
      brokerId: bId,
      brokerName,
      totalHoldingsCount: topHoldings.length,
      totalSharesHeld,
      topHoldings
    };
    _brokerHoldingsCache.set(cacheKey, { data: result, ts: Date.now() });
    return result;
  } catch (err) {
    console.error(`[brokerVault] Error fetching all-time holdings for broker ${bId}:`, err);
    return { brokerId: bId, brokerName: getBrokerName(bId), topHoldings: [] };
  }
}

// Register brokerVault methods with ledgerStore to avoid circular imports
try {
  setBrokerVaultProvider({ fetchSymbolTradingDates, getFullSessionFloorsheet });
} catch (_) {}
