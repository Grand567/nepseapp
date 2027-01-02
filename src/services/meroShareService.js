/**
 * CDSC MeroShare Authentic REST Client & Live Extraction Engine
 * 
 * Direct MeroShare Extraction Architecture:
 * - Direct CDSC REST endpoint: https://webbackend.cdsc.com.np/api/meroShare and /api/meroShareView
 * - F5 WAF Bypass: Uses stateless requests (clears and strips TS* cookies)
 * - Mobile User-Agent: 'Dart/2.19 (dart:io)' matching official CDSC mobile app network signature
 * - Auth: clientId MUST be sent as STRING type ("128", "174", etc.) per CDSC API spec
 * - Auth JWT: Returned in Authorization RESPONSE HEADER
 * - Live Portfolio: POST to /api/meroShareView/myPortfolio/ with { sortBy: 'script', demat: [dematId], clientCode: dpCode, page: 1, size: 200, sortAsc: true }
 * - Cross-Platform: CapacitorHttp + CapacitorCookies on Native Android/iOS, cookie-stripping reverse proxy on Web
 * - Multi-layer fallback: Direct REST -> CSV/Excel file import -> Manual scrip entry
 */

import { Capacitor, CapacitorHttp, CapacitorCookies } from '@capacitor/core';
import { getProxyBase } from '../utils/liveData.js';
import {
  normalizeScripSymbol,
  verifyWaccMath,
  parseMeroShareWaccDetailsResponse,
  matchWaccRecordsToHoldings,
  classifyWaccSyncFailure
} from './meroShareWaccService.js';

export {
  normalizeScripSymbol,
  verifyWaccMath,
  parseMeroShareWaccDetailsResponse,
  matchWaccRecordsToHoldings,
  classifyWaccSyncFailure
};

// ─── Platform Detection ────────────────────────────────────────────────────
export const isNativeMobile = Capacitor.isNativePlatform();

// Clear native cookie jar to prevent F5 WAF TS* cookie rejection
export async function clearCdscCookies() {
  if (Capacitor.isNativePlatform()) {
    try {
      await CapacitorCookies.clearAllCookies();
    } catch {}
  }
}

// On web: use Vite proxy (strips cookies, rewrites headers)
// On native Android/iOS: direct HTTPS (bypasses browser CORS + WAF cookie issue via native OkHttp/URLSession)
export const MEROSHARE_BASE = isNativeMobile
  ? 'https://webbackend.cdsc.com.np/api/meroShare'
  : `${getProxyBase()}/api/meroShare`;

export const MEROSHARE_VIEW_BASE = isNativeMobile
  ? 'https://webbackend.cdsc.com.np/api/meroShareView'
  : `${getProxyBase()}/api/meroShareView`;

export const MEROSHARE_MYPURCHASE_BASE = isNativeMobile
  ? 'https://webbackend.cdsc.com.np/api/myPurchase'
  : `${getProxyBase()}/api/myPurchase`;

export const CDSC_IPO_BASE = isNativeMobile
  ? 'https://iporesult.cdsc.com.np'
  : `${getProxyBase()}/cdsc-ipo`;

// ─── Authenticated CDSC Request Helper (raw JWT first, Bearer fallback) ──────
// MeroShare Web Angular client sends raw JWT without "Bearer " prefix.
// Omits Content-Type on GET requests to avoid F5 WAF rejections.
export async function cdscAuthRequest({ url, method = 'GET', rawToken, preferredAuth = null, data = undefined }) {
  const clean = String(rawToken || '').trim().replace(/^Bearer\s+/i, '');
  const bearer = `Bearer ${clean}`;
  const candidates = preferredAuth === bearer
    ? [bearer, clean]
    : [clean, bearer];

  let lastRes = null;
  let usedAuth = candidates[0];
  for (const authHeader of candidates) {
    usedAuth = authHeader;
    const headers = {
      'Authorization': authHeader,
      'Origin': 'https://meroshare.cdsc.com.np',
      'Referer': 'https://meroshare.cdsc.com.np/',
      'Accept': 'application/json, text/plain, */*',
    };
    if (method !== 'GET' && data !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await cdscRequest({ url, method, headers, data });
    lastRes = res;
    // Never retry auth header variants when CDSC WAF blocked the request (avoids double-hitting rate limits)
    if (res.ok || res.isWafBlocked || (res.status !== 401 && res.status !== 403)) {
      return { res, authHeader };
    }
  }
  return { res: lastRes, authHeader: usedAuth };
}

// ─── Unified Cross-Platform CDSC HTTP Client ─────────────────────────────────
export async function cdscRequest(options) {
  const method = options.method || 'GET';
  const isNative = Capacitor.isNativePlatform();

  if (isNative) {
    // Native Mobile HTTP request via Android OkHttp / Java network stack
    // Matches official CDSC mobile/web network signature
    const isWebEndpoint = options.url?.includes('myPurchase') || options.url?.includes('waccReport');
    const mobileHeaders = {
      'User-Agent': isWebEndpoint
        ? 'Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
        : 'Dart/2.19 (dart:io)',
      'Origin': 'https://meroshare.cdsc.com.np',
      'Referer': 'https://meroshare.cdsc.com.np/',
      'Accept': 'application/json, text/plain, */*',
      ...(options.headers || {})
    };
    if (options.data && !mobileHeaders['Content-Type']) {
      mobileHeaders['Content-Type'] = 'application/json';
    }

    const res = await CapacitorHttp.request({
      url: options.url,
      method,
      headers: mobileHeaders,
      data: options.data,
      connectTimeout: 20000,
      readTimeout: 25000
    });

    const status = res.status;
    let data = res.data;
    let text = '';

    if (typeof data === 'string') {
      text = data;
      try {
        data = JSON.parse(text);
      } catch {
        // Keep string data
      }
    } else {
      text = JSON.stringify(data);
    }

    const headersMap = {};
    if (res.headers) {
      for (const [k, v] of Object.entries(res.headers)) {
        headersMap[k.toLowerCase()] = String(v);
        headersMap[k] = String(v);
      }
    }

    const isWafBlocked = typeof text === 'string' && (text.includes('Request Rejected') || text.includes('The requested URL was rejected') || text.includes('support ID is:'));

    const wafMsg = 'CDSC firewall (F5 WAF) blocked automated submission from this network/device. This is not caused by wrong password or CRN — please apply directly via the official MeroShare app or website.';
    return {
      status: isWafBlocked ? 403 : status,
      ok: (status >= 200 && status < 300) && !isWafBlocked,
      isWafBlocked,
      data: isWafBlocked ? { message: wafMsg } : data,
      text: isWafBlocked ? wafMsg : text,
      headers: headersMap
    };
  } else {
    // Web browser fetch via Vite / Express proxy
    const webHeaders = {
      'Accept': 'application/json, text/plain, */*',
      ...(options.headers || {})
    };
    if (options.data && !webHeaders['Content-Type']) {
      webHeaders['Content-Type'] = 'application/json';
    }

    const fetchRes = await fetch(options.url, {
      method,
      headers: webHeaders,
      body: options.data ? (typeof options.data === 'string' ? options.data : JSON.stringify(options.data)) : undefined,
      signal: AbortSignal.timeout(25000)
    });

    const text = await fetchRes.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }

    const headersMap = {};
    fetchRes.headers.forEach((v, k) => {
      headersMap[k.toLowerCase()] = v;
      headersMap[k] = v;
    });

    const isWafBlocked = typeof text === 'string' && (text.includes('Request Rejected') || text.includes('The requested URL was rejected') || text.includes('support ID is:'));

    return {
      status: isWafBlocked ? 403 : fetchRes.status,
      ok: fetchRes.ok && !isWafBlocked,
      data: isWafBlocked ? { message: 'CDSC security firewall rejected the request (WAF). Please check bank details and credentials.' } : data,
      text: isWafBlocked ? 'CDSC security firewall rejected the request (WAF). Please check bank details and credentials.' : text,
      headers: headersMap
    };
  }
}

// ─── DP Registry (133 DPs with CDSC Internal IDs) ──────────────────────────
// id = internal CDSC database integer (string), code = 5-digit DP code
export const MEROSHARE_DP_LIST = [
  { id: '1287', code: '19000', name: '19000 - AAKASH CAPITAL LIMITED' },
  { id: '1315', code: '20600', name: '20600 - AAKASHBHAIRAB SECURITIES LIMITED' },
  { id: '128',  code: '13200', name: '13200 - ABC SECURITIES PRIVATE LIMITED' },
  { id: '129',  code: '12300', name: '12300 - AGRAWAL SECURITIES PRIVATE LIMITED' },
  { id: '130',  code: '17200', name: '17200 - AGRICULTURAL DEVELOPMENT BANK LIMITED' },
  { id: '2155', code: '22300', name: '22300 - APPLE SECURITIES PVT. LTD.' },
  { id: '2136', code: '21800', name: '21800 - ARUN SECURITIES PVT. LTD.' },
  { id: '131',  code: '11900', name: '11900 - ARYATARA INVESTMENT AND SECURITIES PRIVATE LIMITED' },
  { id: '201',  code: '17500', name: '17500 - ASIAN CAPITAL LIMITED' },
  { id: '133',  code: '14700', name: '14700 - ASIAN SECURITIES PRIVATE LIMITED' },
  { id: '2170', code: '23200', name: '23200 - BENI SECURITIES PVT. LTD.' },
  { id: '1298', code: '19100', name: '19100 - BHOLE GANESH SECURITIES LIMITED.' },
  { id: '135',  code: '15000', name: '15000 - BHRIKUTI STOCK BROKING COMPANY PRIVATE LIMITED' },
  { id: '1314', code: '20700', name: '20700 - BLUE CHIP SECURITIES LIMITED' },
  { id: '132',  code: '15600', name: '15600 - BRILLIANT SECURITIES PVT. LTD.' },
  { id: '1318', code: '20900', name: '20900 - CAPITAL HUB PVT. LTD.' },
  { id: '1292', code: '19500', name: '19500 - CAPITAL MAX SECURITIES LIMITED' },
  { id: '137',  code: '11700', name: '11700 - CITIZENS BANK INTERNATIONAL LIMITED' },
  { id: '139',  code: '13300', name: '13300 - CREATIVE SECURITIES PRIVATE LIMITED' },
  { id: '140',  code: '13400', name: '13400 - CRYSTAL KANCHANJUNGHA SECURITIES PVT. LTD' },
  { id: '141',  code: '12000', name: '12000 - DAKSHINKALI INVESTMENT AND SECURITIES PRIVATE LIMITED' },
  { id: '142',  code: '14500', name: '14500 - DEEVYAA  SECURITIES & STOCK HOUSE PRIVATE LIMITED' },
  { id: '143',  code: '11300', name: '11300 - DIPSHIKHA DHITOPATRA KAROBAR COMPANY (P.) LTD.' },
  { id: '144',  code: '14900', name: '14900 - DYNAMIC MONEY MANAGERS SECURITIES PRIVATE LIMITED' },
  { id: '1311', code: '20300', name: '20300 - ELITE MERCHANT CAPITAL LIMITED' },
  { id: '1305', code: '19800', name: '19800 - ELITE STOCK HOUSE LIMITED' },
  { id: '145',  code: '10800', name: '10800 - EVEREST BANK LTD.' },
  { id: '153',  code: '17600', name: '17600 - GARIMA CAPITAL LIMITED' },
  { id: '2137', code: '21900', name: '21900 - GARIMA SECURITIES LIMITED' },
  { id: '134',  code: '11100', name: '11100 - GLOBAL IME BANK LIMITED' },
  { id: '151',  code: '12200', name: '12200 - GLOBAL IME BANK LIMITED' },
  { id: '146',  code: '11200', name: '11200 - GLOBAL IME CAPITAL LIMITED' },
  { id: '147',  code: '16200', name: '16200 - GUHESWORI MERCHANT BANKING & FINANCE LIMITED' },
  { id: '681',  code: '18000', name: '18000 - GURKHAS FINANCE LIMITED' },
  { id: '1317', code: '20500', name: '20500 - HATEMALO FINANCIAL SERVICES PRIVATE LIMITED' },
  { id: '2164', code: '22900', name: '22900 - HIMALAYA SECURITIES BANKER LIMITED' },
  { id: '1297', code: '19600', name: '19600 - HIMALAYAN BROKERAGE COMPANY LIMITED' },
  { id: '138',  code: '10100', name: '10100 - HIMALAYAN CAPITAL LIMITED' },
  { id: '148',  code: '17700', name: '17700 - HIMALAYAN CAPITAL LIMITED' },
  { id: '2162', code: '22800', name: '22800 - HIMALAYAN INVESTMENT BANKER LIMITED' },
  { id: '149',  code: '17400', name: '17400 - ICFC FINANCE LIMITED' },
  { id: '150',  code: '13100', name: '13100 - IMPERIAL SECURITIES COMPANY LIMITED' },
  { id: '1308', code: '20000', name: '20000 - INDEX SECURITIES LIMITED' },
  { id: '1316', code: '20800', name: '20800 - INDIRA SECURITIES PVT. LTD.' },
  { id: '1306', code: '19900', name: '19900 - INFINITY SECURITIES LIMITED' },
  { id: '2167', code: '23100', name: '23100 - INVESTMENT MANAGEMENT NEPAL PVT. LTD.' },
  { id: '2169', code: '23300', name: '23300 - JF SECURITIES COMPANY PVT. LTD.' },
  { id: '402',  code: '17900', name: '17900 - JYOTI BIKASH BANK LIMITED' },
  { id: '2140', code: '22000', name: '22000 - K.B.L. SECURITIES LIMITED.' },
  { id: '1309', code: '20100', name: '20100 - KALASH STOCK MARKET PVT. LTD.' },
  { id: '1271', code: '18700', name: '18700 - KALIKA SECURITIES PVT. LTD.' },
  { id: '1182', code: '18200', name: '18200 - KAMANA SEWA BIKAS BANK LIMITED.' },
  { id: '154',  code: '14300', name: '14300 - KOHINOOR INVESTMENT & SECURITIES PRIVATE LIMITED' },
  { id: '156',  code: '15200', name: '15200 - KUMARI BANK LIMITED' },
  { id: '168',  code: '16300', name: '16300 - KUMARI BANK LIMITED' },
  { id: '195',  code: '12400', name: '12400 - LAXMI SUNRISE CAPITAL LIMITED' },
  { id: '157',  code: '10700', name: '10700 - LAXMI SUNRISE CAPITAL LIMITED' },
  { id: '158',  code: '13800', name: '13800 - LINCH STOCK MARKET  LIMITED' },
  { id: '159',  code: '16100', name: '16100 - MACHHAPUCHCHHRE BANK LIMITED' },
  { id: '155',  code: '14100', name: '14100 - MACHHAPUCHCHHRE CAPITAL LIMITED' },
  { id: '1327', code: '21400', name: '21400 - MACHHAPUCHCHHRE SECURITIES LTD.' },
  { id: '2156', code: '22200', name: '22200 - MAGNET SECURITIES AND INVESTMENT COMPANY PVT. LTD.' },
  { id: '160',  code: '16700', name: '16700 - MAHALAXMI BIKAS BANK LIMITED' },
  { id: '1281', code: '18900', name: '18900 - MANJUSHREE FINANCE LIMITED' },
  { id: '161',  code: '13600', name: '13600 - MARKET SECURITIES EXCHANGE COMPANY PVT. LTD' },
  { id: '1329', code: '21600', name: '21600 - MILKY WAY SHARE BROKER COMPANY LTD.' },
  { id: '1295', code: '19700', name: '19700 - MIYO SECURITIES PRIVATE LIMITED' },
  { id: '1325', code: '21100', name: '21100 - MONEY WORLD SHARE EXCHANGE PVT. LTD.' },
  { id: '199',  code: '12500', name: '12500 - MUKTINATH CAPITAL LIMITED' },
  { id: '163',  code: '15900', name: '15900 - NAASA SECURITIES COMPANY LTD' },
  { id: '198',  code: '16800', name: '16800 - NABIL BANK LIMITED' },
  { id: '166',  code: '15100', name: '15100 - NABIL BANK LIMITED' },
  { id: '164',  code: '10400', name: '10400 - NABIL INVESTMENT BANKING LTD.' },
  { id: '1320', code: '20400', name: '20400 - NAGARIK STOCK DEALER COMPANY LIMITED' },
  { id: '2171', code: '23400', name: '23400 - NATIONAL CAPITAL LIMITED' },
  { id: '167',  code: '15700', name: '15700 - NEPAL BANK LIMITED' },
  { id: '169',  code: '15500', name: '15500 - NEPAL DP LIMITED' },
  { id: '2182', code: '23500', name: '23500 - NEPAL INVESTMENT AND SECURITIES TRADING PVT. LTD.' },
  { id: '165',  code: '16400', name: '16400 - NEPAL LIFE CAPITAL LIMITED' },
  { id: '170',  code: '15300', name: '15300 - NEPAL SBI BANK LIMITED' },
  { id: '171',  code: '11500', name: '11500 - NEPAL STOCK HOUSE PRIVATE LIMITED' },
  { id: '174',  code: '13700', name: '13700 - NIC ASIA BANK LIMITED' },
  { id: '173',  code: '10600', name: '10600 - NIMB ACE CAPITAL LIMITED' },
  { id: '172',  code: '10200', name: '10200 - NIMB ACE CAPITAL LIMITED' },
  { id: '162',  code: '17300', name: '17300 - NIMB ACE CAPITAL LIMITED' },
  { id: '175',  code: '11000', name: '11000 - NMB CAPITAL LIMITED' },
  { id: '176',  code: '11800', name: '11800 - ONLINE SECURITIES LIMITED' },
  { id: '1324', code: '21200', name: '21200 - OPAL SECURITIES INVESTMENT PVT. LTD.' },
  { id: '177',  code: '17000', name: '17000 - OXFORD SECURITIES PVT. LTD.' },
  { id: '1328', code: '21300', name: '21300 - PAHI INVESTMENT PVT. LTD.' },
  { id: '178',  code: '13900', name: '13900 - PRABHU BANK LIMITED' },
  { id: '136',  code: '16000', name: '16000 - PRABHU BANK LIMITED' },
  { id: '179',  code: '12600', name: '12600 - PRABHU CAPITAL LIMITED' },
  { id: '2161', code: '22600', name: '22600 - PRAGYAN SECURITIES PVT. LTD.' },
  { id: '180',  code: '14800', name: '14800 - PREMIER SECURITIES COMPANY LIMITED' },
  { id: '152',  code: '15400', name: '15400 - PRIME COMMERCIAL BANK LIMITED' },
  { id: '181',  code: '16900', name: '16900 - PRIME COMMERCIAL BANK LIMITED' },
  { id: '182',  code: '12800', name: '12800 - PRIMO SECURITIES PRIVATE LIMITED' },
  { id: '1270', code: '18600', name: '18600 - PROGRESSIVE FINANCE LIMITED' },
  { id: '1293', code: '19400', name: '19400 - PROPERTY WIZARD LIMITED' },
  { id: '183',  code: '16600', name: '16600 - PROVIDENT MERCHANT BANKING LIMITED' },
  { id: '2165', code: '23000', name: '23000 - R.B.B. SECURITIES COMPANY LTD.' },
  { id: '184',  code: '16500', name: '16500 - RBB MERCHANT BANKING LIMITED' },
  { id: '2191', code: '23600', name: '23600 - RELIABLE INVESTMENT AND MERCHANT CAPITAL LIMITED' },
  { id: '2142', code: '22100', name: '22100 - ROADSHOW SECURITIES LTD.' },
  { id: '1326', code: '21500', name: '21500 - S.P.S.A. SECURITIES LTD.' },
  { id: '2134', code: '21700', name: '21700 - SAJILO BROKER LIMITED' },
  { id: '1080', code: '18100', name: '18100 - SAMPANNA CAPITAL AND ADVISORY NEPAL LIMITED' },
  { id: '185',  code: '14400', name: '14400 - SANI SECURITIES COMPANY LIMITED' },
  { id: '186',  code: '15800', name: '15800 - SANIMA BANK LTD' },
  { id: '2157', code: '22400', name: '22400 - SANIMA SECURITIES LIMITED' },
  { id: '187',  code: '11600', name: '11600 - SECURED SECURITIES LIMITED' },
  { id: '188',  code: '12700', name: '12700 - SEWA SECURITIES PRIVATE LIMITED' },
  { id: '1189', code: '18400', name: '18400 - SHANGRI-LA DEVELOPMENT BANK LIMITED' },
  { id: '1294', code: '19200', name: '19200 - SHAREPRO SECURITIES PVT.LTD.' },
  { id: '1196', code: '18500', name: '18500 - SHINE RESUNGA DEVELOPMENT BANK LIMITED' },
  { id: '1274', code: '18800', name: '18800 - SHREE INVESTMENT AND FINANCE CO. LTD.' },
  { id: '189',  code: '12900', name: '12900 - SHREE KRISHNA SECURITIES LIMITED' },
  { id: '1310', code: '20200', name: '20200 - SHUBHAKAMANA SECURITIES PVT. LTD.' },
  { id: '190',  code: '10900', name: '10900 - SIDDHARTHA CAPITAL LIMITED' },
  { id: '191',  code: '14600', name: '14600 - SIPLA SECURITIES PRIVATE LIMITED' },
  { id: '192',  code: '13000', name: '13000 - SOUTH ASIAN BULLS PRIVATE LIMITED' },
  { id: '193',  code: '14000', name: '14000 - SRI HARI SECURITIES PVT. LTD.' },
  { id: '1319', code: '21000', name: '21000 - STOXKARTS SECURITIES LIMITED' },
  { id: '194',  code: '14200', name: '14200 - SUMERU  SECURITIES  PRIVATE  LIMITED' },
  { id: '1296', code: '19300', name: '19300 - SUN SECURITIES PVT. LTD.' },
  { id: '370',  code: '17800', name: '17800 - SUNDHARA SECURITIES LIMITED' },
  { id: '2158', code: '22500', name: '22500 - SUNLIFE CAPITAL LIMITED' },
  { id: '1186', code: '18300', name: '18300 - SWARNALAXMI SECURITIES PVT. LTD.' },
  { id: '2163', code: '22700', name: '22700 - TRADEMOW SECURITIES PVT. LTD.' },
  { id: '196',  code: '11400', name: '11400 - TRISHAKTI SECURITIES LIMITED' },
  { id: '197',  code: '17100', name: '17100 - TRISHUL SECURITIES & INVESTMENT LIMITED' },
  { id: '200',  code: '13500', name: '13500 - VISION SECURITIES PVT. LTD' }
];

// ─── Resilient API Call with Exponential Backoff ───────────────────────────
export async function executeResilientApiCall(fn, maxRetries = 3) {
  let lastError = null;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt === maxRetries - 1) break;
      const jitter = 0.5 + Math.random();
      const delayMs = (Math.pow(2, attempt) + jitter) * 600;
      await new Promise(r => setTimeout(r, delayMs));
    }
  }
  throw lastError;
}

// ─── Live DP List Fetch ────────────────────────────────────────────────────
export async function fetchLiveDpList() {
  try {
    const res = await executeResilientApiCall(async () => {
      return await cdscRequest({
        url: `${MEROSHARE_BASE}/capital/`,
        method: 'GET'
      });
    }, 2);

    if (res.ok) {
      const data = res.data;
      if (Array.isArray(data) && data.length > 0) {
        return data.map(d => ({
          id: String(d.id),
          code: String(d.code),
          name: `${d.code} - ${d.name}`
        }));
      }
    }
  } catch {
    console.warn('[MeroShare] Live DP fetch failed, using embedded 133-DP registry');
  }
  return MEROSHARE_DP_LIST;
}

// ─── DP ID Resolution ─────────────────────────────────────────────────────
/**
 * Resolves the internal CDSC integer ID for a given DP.
 * CRITICAL: clientId must be STRING type in JSON payload.
 * Priority 1: Exact 5-digit code derived from 16-digit BOID (digits 4 to 8, e.g. 130[15200]...)
 * Priority 2: DP code selected in account
 * Priority 3: DP ID
 */
export async function resolveDpClientId(account) {
  const boidStr = String(account.boid || '').trim();
  const targetDp = account.dpCode || account.dpId || '';
  const targetDpStr = String(targetDp).trim();

  // 1. PRIMARY & MOST ACCURATE: Extract 5-digit DP code directly from 16-digit BOID (digits 3 to 8)
  if (boidStr.length === 16) {
    const boidDpCode = boidStr.substring(3, 8); // e.g. "15200" from "13015200..."
    const matchedByBoidCode = MEROSHARE_DP_LIST.find(d => d.code === boidDpCode);
    if (matchedByBoidCode) return String(matchedByBoidCode.id);

    const shortPrefix = boidStr.substring(3, 6) + '00';
    const matchedByShort = MEROSHARE_DP_LIST.find(d => d.code === shortPrefix);
    if (matchedByShort) return String(matchedByShort.id);
  }

  // 2. Direct match with account's saved DP ID or DP Code
  const staticMatch = MEROSHARE_DP_LIST.find(d =>
    d.id === targetDpStr ||
    d.code === targetDpStr ||
    d.id === String(account.dpId) ||
    d.code === String(account.dpCode) ||
    (account.dpName && account.dpName.toLowerCase().includes(d.code)) ||
    (account.dpName && account.dpName.toLowerCase().includes(d.name.split(' - ')[1]?.toLowerCase()))
  );
  if (staticMatch) return String(staticMatch.id);

  // 3. Fallback: Query live DP list from CDSC
  try {
    const dpList = await fetchLiveDpList();
    if (boidStr.length === 16) {
      const boidDpCode = boidStr.substring(3, 8);
      const m = dpList.find(d => d.code === boidDpCode);
      if (m) return String(m.id);
    }
    const match = dpList.find(d =>
      d.id === targetDpStr ||
      d.code === targetDpStr ||
      (account.dpName && account.dpName.toLowerCase().includes(d.code))
    );
    if (match) return String(match.id);
  } catch {}

  return targetDpStr || '156';
}

// ─── Authenticate Directly with CDSC MeroShare ──────────────────────────────
export async function authenticateMeroShare(account) {
  if (!account.username?.trim()) {
    return {
      success: false,
      messageNe: 'कृपया प्रयोगकर्ता नाम (Username) प्रविष्ट गर्नुहोस्।',
      messageEn: 'Please enter your MeroShare Username.',
      status: 'invalid_credentials'
    };
  }
  if (!account.password?.trim()) {
    return {
      success: false,
      messageNe: 'मेरोशेयर पासवर्ड आवश्यक छ। कृपया पासवर्ड प्रविष्ट गर्नुहोस्।',
      messageEn: 'MeroShare Password is required.',
      status: 'invalid_credentials'
    };
  }

  try {
    // Clear any existing cookies in native Android CookieManager
    await clearCdscCookies();

    // ── Build an ordered list of clientId candidates to attempt ──────────────
    // Priority 1: DP derived from 16-digit BOID (digits 3-8) — most reliable
    // Priority 2: All sibling DPs with the same bank name (handles merged banks)
    // Priority 3: User-saved dpId / dpCode from account settings
    const boidStr = String(account.boid || '').trim();
    const candidateIds = [];
    const seen = new Set();

    const addCandidate = (id) => {
      const s = String(id);
      if (s && !seen.has(s)) { seen.add(s); candidateIds.push(s); }
    };

    // 1. BOID-derived primary DP
    const primaryId = await resolveDpClientId(account);
    addCandidate(primaryId);

    // 2. Sibling DPs sharing a distinctive institution name (excluding generic stopwords to prevent 133-request WAF floods)
    const DP_STOPWORDS = new Set([
      'limited', 'bank', 'capital', 'securities', 'private', 'company',
      'finance', 'investment', 'merchant', 'stock', 'broker', 'broking', 'nepal', 'development', 'bikash', 'bikas'
    ]);
    const primaryEntry = MEROSHARE_DP_LIST.find(d => d.id === String(primaryId));
    if (primaryEntry) {
      const bankKeywords = (primaryEntry.name.split(' - ')[1] || '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(w => w.length > 3 && !DP_STOPWORDS.has(w));
      if (bankKeywords.length > 0) {
        MEROSHARE_DP_LIST.forEach(d => {
          if (candidateIds.length >= 3) return;
          const dname = d.name.toLowerCase();
          if (bankKeywords.some(kw => dname.includes(kw))) addCandidate(d.id);
        });
      }
    }

    // 3. User-saved DP fallback
    if (account.dpId) addCandidate(account.dpId);
    if (account.dpCode) {
      const dpByCode = MEROSHARE_DP_LIST.find(d => d.code === String(account.dpCode));
      if (dpByCode) addCandidate(dpByCode.id);
    }

    // ── Try each candidate until one returns HTTP 200 ────────────────────────
    let res = null;
    let usedClientId = primaryId;
    for (const cid of candidateIds) {
      try {
        const attempt = await cdscRequest({
          url: `${MEROSHARE_BASE}/auth/`,
          method: 'POST',
          data: {
            clientId: cid,
            username: account.username.trim(),
            password: account.password.trim()
          }
        });
        if (attempt.status === 200) {
          res = attempt;
          usedClientId = cid;
          break;
        }
        // 401 means wrong password/user — no point trying more DPs for that
        if (attempt.status === 401) {
          res = attempt;
          break;
        }
        // For any other error (server busy, 4xx/5xx), keep the last response
        // but continue trying other DPs
        if (!res) res = attempt;
      } catch (e) {
        // Network error on this candidate — skip to next
      }
    }

    // If all candidates failed with network errors
    if (!res) {
      return {
        success: false,
        messageNe: 'नेटवर्क त्रुटि: CDSC सर्भरसँग सम्पर्क हुन सकेन। इन्टरनेट जाँच गर्नुहोस्।',
        messageEn: 'Network error: Cannot reach CDSC server. Check internet connection.',
        status: 'network_error'
      };
    }


    const bodyData = res.data || {};
    const bodyText = res.text || '';

    if (res.status === 200) {
      // Check for expired account states in response body
      if (bodyData.passwordExpired) {
        return {
          success: false,
          messageNe: 'मेरोशेयर पासवर्डको म्याद सकिएको छ। meroshare.cdsc.com.np मा पासवर्ड परिवर्तन गर्नुहोस्।',
          messageEn: 'MeroShare password expired. Please reset at meroshare.cdsc.com.np.',
          status: 'password_expired'
        };
      }
      if (bodyData.accountExpired || bodyData.dematExpired) {
        return {
          success: false,
          messageNe: 'मेरोशेयर खाताको म्याद सकिएको छ। कृपया CDSC सम्पर्क गर्नुहोस्।',
          messageEn: 'MeroShare account or DEMAT has expired. Contact CDSC.',
          status: 'account_expired'
        };
      }

      // Extract JWT from Authorization HEADER (case-insensitive)
      const token = res.headers['authorization'] || res.headers['Authorization'];

      if (!token) {
        if (bodyText.includes('Request Rejected')) {
          return {
            success: false,
            messageNe: 'CDSC F5 WAF सुरक्षाले अनुरोध अस्वीकार गर्‍यो। Android APK वा CSV आयात प्रयोग गर्नुहोस्।',
            messageEn: 'CDSC WAF security blocked this request. Use Android APK or CSV import instead.',
            status: 'network_error'
          };
        }
        return {
          success: false,
          messageNe: 'सर्भरले टोकन प्रदान गरेन (अज्ञात त्रुटि)।',
          messageEn: 'Server did not return an auth token. Unknown error.',
          status: 'server_busy'
        };
      }

      // Fetch own details to get real name, verified BOID, and DP clientCode
      let realName = account.accountName || account.name || 'Demat User';
      let realBoid = account.boid;
      // Use the DP code that actually worked for auth as the authoritative clientCode
      const workingDpEntry = MEROSHARE_DP_LIST.find(d => d.id === String(usedClientId));
      let realClientCode = workingDpEntry?.code || account.dpCode || '';

      try {
        const ownRes = await cdscRequest({
          url: `${MEROSHARE_VIEW_BASE}/myDetail/${realBoid}`,
          method: 'GET',
          headers: {
            'Authorization': token.startsWith('Bearer ') ? token : `Bearer ${token}`
          }
        });
        if (ownRes.ok && ownRes.data) {
          const ownData = ownRes.data;
          if (ownData.name) realName = ownData.name;
          if (ownData.demat) realBoid = ownData.demat;
          if (ownData.dematNo) realBoid = ownData.dematNo;
          if (ownData.clientCode) realClientCode = ownData.clientCode;
        }
      } catch {}

      return {
        success: true,
        token,
        boid: realBoid,
        demat: realBoid,
        clientCode: realClientCode,
        usedClientId: String(usedClientId),
        name: realName,
        messageNe: `मेरोशेयर प्रमाणित भयो (${realName})! Live शेयर पोर्टफोलियो तान्न तयार।`,
        messageEn: `MeroShare authenticated for ${realName}! Ready to pull live portfolio.`,
        status: 'authenticated'
      };


    } else if (res.status === 401) {
      const errMsg = bodyData.message || 'Username or password invalid.';
      return {
        success: false,
        messageNe: `सीडीएससी: ${errMsg === 'Username or password invalid.' ? 'प्रयोगकर्ता नाम वा पासवर्ड मिलेन' : errMsg} (४०१)`,
        messageEn: `CDSC MeroShare: ${errMsg} (401)`,
        status: 'invalid_credentials'
      };

    } else if (res.status === 403) {
      return {
        success: false,
        messageNe: 'मेरोशेयर पासवर्डको म्याद सकिएको छ। meroshare.cdsc.com.np मा गएर परिवर्तन गर्नुहोस्।',
        messageEn: 'MeroShare password has expired. Please reset it at meroshare.cdsc.com.np.',
        status: 'password_expired'
      };

    } else {
      const errMsg = bodyData.message || `HTTP ${res.status}`;
      return {
        success: false,
        messageNe: `सीडीएससी सर्भर त्रुटि: ${errMsg}`,
        messageEn: `CDSC Server Error: ${errMsg}`,
        status: 'server_busy'
      };
    }

  } catch (error) {
    const isNetworkError = error.message?.includes('fetch') || error.message?.includes('network');
    return {
      success: false,
      messageNe: isNetworkError
        ? 'नेटवर्क त्रुटि: CDSC सर्भरसँग सम्पर्क हुन सकेन। इन्टरनेट जाँच गर्नुहोस्।'
        : `त्रुटि: ${error.message?.slice(0, 100)}`,
      messageEn: isNetworkError
        ? 'Network error: Cannot reach CDSC. Check internet.'
        : `Error: ${error.message?.slice(0, 100)}`,
      status: 'network_error'
    };
  }
}

// ─── Direct Live Portfolio Pull from MeroShare ──────────────────────────────
export async function pullMeroShareLivePortfolio(account) {
  // Step 1: Authenticate directly with CDSC
  const auth = await authenticateMeroShare(account);

  if (!auth.success || !auth.token) {
    if (account.holdings?.length) {
      return {
        success: false,
        cachedFallback: true,
        isLive: false,
        holdings: account.holdings,
        name: account.name || account.accountName,
        boid: account.boid,
        messageNe: `${account.name || account.accountName} का सुरक्षित ${account.holdings.length} वटा शेयर लोड गरियो (Offline Cache)।`,
        messageEn: `Loaded ${account.holdings.length} cached scrips for ${account.name || account.accountName} (offline).`
      };
    }
    return { success: false, cachedFallback: false, holdings: [], messageNe: auth.messageNe, messageEn: auth.messageEn };
  }

  const rawToken = auth.token.trim().replace(/^Bearer\s+/i, '');
  const dematId = auth.boid || account.boid;

  try {
    // Clear cookies before pulling portfolio to ensure clean stateless request
    await clearCdscCookies();

    // Step 2: Pull portfolio from /myPortfolio/
    // Resolve precise 5-digit DP code from verified auth clientCode or 16-digit BOID (digits 3-8)
    const boidStr = String(dematId || '').trim();
    const dpFromBoid = boidStr.length === 16 ? boidStr.substring(3, 8) : '';
    const dpCode = auth.clientCode || dpFromBoid || MEROSHARE_DP_LIST.find(d => d.id === account.dpId)?.code || account.dpCode || '10100';

    const portfolioPayload = {
      sortBy: 'script',
      demat: [dematId],
      clientCode: dpCode,
      page: 1,
      size: 500,
      sortAsc: true
    };

    // Attempt 1: Raw token on meroShareView endpoint (standard CDSC mobile spec)
    let portfolioRes = await cdscRequest({
      url: `${MEROSHARE_VIEW_BASE}/myPortfolio/`,
      method: 'POST',
      headers: {
        'Authorization': rawToken
      },
      data: portfolioPayload
    });

    // Attempt 2: If 401, retry with Bearer prefix
    if (portfolioRes.status === 401) {
      portfolioRes = await cdscRequest({
        url: `${MEROSHARE_VIEW_BASE}/myPortfolio/`,
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${rawToken}`
        },
        data: portfolioPayload
      });
    }

    // Attempt 3: If still not OK, try legacy /meroShare/myPortfolio/ endpoint
    if (!portfolioRes.ok) {
      portfolioRes = await cdscRequest({
        url: `${MEROSHARE_BASE}/myPortfolio/`,
        method: 'POST',
        headers: {
          'Authorization': rawToken
        },
        data: portfolioPayload
      });
    }

    const rawData = portfolioRes.data || {};
    const portfolioText = portfolioRes.text || '';

    if (!portfolioRes.ok) {
      if (portfolioText.includes('Request Rejected')) {
        return {
          success: false,
          cachedFallback: Boolean(account.holdings?.length),
          isLive: false,
          holdings: account.holdings || [],
          messageNe: 'CDSC WAF सुरक्षाले पोर्टफोलियो अनुरोध ब्लक गर्‍यो। कृपया १ मिनेटपछि पुनः प्रयास गर्नुहोस् वा CSV आयात गर्नुहोस्।',
          messageEn: 'CDSC WAF blocked portfolio request. Please retry in 1 minute or use CSV import.'
        };
      }
      return {
        success: false,
        cachedFallback: Boolean(account.holdings?.length),
        isLive: false,
        holdings: account.holdings || [],
        messageNe: `पोर्टफोलियो डेटा प्राप्त भएन (${portfolioRes.status})`,
        messageEn: `Could not fetch portfolio response from CDSC (${portfolioRes.status})`
      };
    }

    // Handle different response envelope shapes
    const rawScrips = rawData.meroShareViewArray || rawData.meroShareMyPortfolio ||
      rawData.portfolioViewArray ||
      rawData.dematShareDetails ||
      rawData.object ||
      rawData.data ||
      rawData.list ||
      rawData.items ||
      (Array.isArray(rawData) ? rawData : []);

    if (rawScrips.length === 0) {
      return {
        success: true,
        name: auth.name,
        boid: auth.boid,
        demat: auth.demat,
        holdings: [],
        messageNe: 'यस डिम्याट खातामा हाल कुनै शेयर छैन (Portfolio Empty)।',
        messageEn: 'No settled holdings found in this DEMAT account.'
      };
    }

    // Step 2b: Automatically query CDSC Official WACC Details Registry (POST /api/myPurchase/waccReport/)
    const declaredWaccMap = {};
    try {
      let waccReportRes = await cdscRequest({
        url: `${MEROSHARE_MYPURCHASE_BASE}/waccReport/`,
        method: 'POST',
        headers: {
          'Authorization': rawToken,
          'Origin': 'https://meroshare.cdsc.com.np',
          'Referer': 'https://meroshare.cdsc.com.np/'
        },
        data: { demat: boidStr }
      });
      if (!waccReportRes?.ok) {
        waccReportRes = await cdscRequest({
          url: `${MEROSHARE_MYPURCHASE_BASE}/waccReport/`,
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${rawToken}`,
            'Origin': 'https://meroshare.cdsc.com.np',
            'Referer': 'https://meroshare.cdsc.com.np/'
          },
          data: { demat: boidStr }
        });
      }
      if (waccReportRes?.ok && waccReportRes.data) {
        const parsed = parseMeroShareWaccDetailsResponse(waccReportRes.data);
        if (parsed.success && Array.isArray(parsed.records)) {
          parsed.records.forEach(rec => {
            if (rec.normalizedSymbol && rec.waccRate > 0) {
              declaredWaccMap[rec.normalizedSymbol] = {
                wacc: Number(rec.waccRate.toFixed(2)),
                waccRate: rec.waccRate,
                source: 'CDSC_WACC',
                waccCalculatedQuantity: rec.waccCalculatedQuantity,
                totalCostOfCapital: rec.totalCostOfCapital,
                lastModifiedDate: rec.lastModifiedDate
              };
            }
          });
        }
      }
    } catch {}

    // Step 2c: Fallback to My Holding if waccReport had no records
    try {
      const holdingPayload = {
        sortBy: 'script',
        demat: [dematId],
        clientCode: dpCode,
        page: 1,
        size: 500,
        sortAsc: true
      };
      let holdingRes = await cdscRequest({
        url: `${MEROSHARE_VIEW_BASE}/myHolding/`,
        method: 'POST',
        headers: { 'Authorization': rawToken },
        data: holdingPayload
      });
      if (!holdingRes?.ok) {
        holdingRes = await cdscRequest({
          url: `${MEROSHARE_VIEW_BASE}/myHolding/`,
          method: 'POST',
          headers: { 'Authorization': `Bearer ${rawToken}` },
          data: holdingPayload
        });
      }
      if (!holdingRes?.ok) {
        holdingRes = await cdscRequest({
          url: `${MEROSHARE_BASE}/myHolding/`,
          method: 'POST',
          headers: { 'Authorization': rawToken },
          data: { ...holdingPayload, sortBy: 'scrip' }
        });
      }

      const hList = holdingRes?.ok ? (
        holdingRes.data?.meroShareViewArray ||
        holdingRes.data?.meroShareMyHolding ||
        holdingRes.data?.holdingViewArray ||
        holdingRes.data?.object ||
        holdingRes.data?.data ||
        (Array.isArray(holdingRes.data) ? holdingRes.data : [])
      ) : [];

      if (Array.isArray(hList) && hList.length > 0) {
        hList.forEach(item => {
          const sym = String(item.scrip || item.script || item.symbol || '').toUpperCase().trim();
          const rate = Number(item.wacc || item.userPrice || item.rate || item.purchasePrice || item.costPrice || item.buyPrice || item.price || 0);
          if (sym && rate > 0) {
            declaredWaccMap[sym] = {
              wacc: Number(rate.toFixed(2)),
              source: 'CDSC_MY_HOLDING_DECLARED',
              holdingDays: Number(item.holdingDays || item.days || 0),
              holdingType: item.holdingType || (Number(item.holdingDays || 0) >= 365 ? 'LONG_TERM' : 'SHORT_TERM')
            };
          }
        });
      }
    } catch (err) {
      console.warn('[MeroShare Live Sync] Non-fatal declared WACC auto-query notice:', err.message);
    }

    // Map CDSC raw fields to unified holding structure
    const holdings = rawScrips
      .map((item) => {
        const symbol = (item.script || item.symbol || item.scrip || 'UNKNOWN').trim().toUpperCase();
        const companyName = item.scriptDesc || item.companyName || item.scriptDescription || symbol;
        const name = companyName;

        // Units
        const totalUnits = parseFloat(item.currentBalance || item.totalBalance || item.units || item.dematQty || 0);
        const freeBalance = parseFloat(item.freeBalance || item.currentBalance || 0) || totalUnits;
        const frozenBalance = parseFloat(item.freezeBalance || item.frozenBalance || 0);
        const units = totalUnits;

        // Helper for debenture/mutual fund face value fallback
        const guessBasePrice = (sym, fallback) => {
          if (fallback > 0 && fallback !== 100) return fallback;
          const s = String(sym || '').toUpperCase().trim();
          if (/D(8[0-9]|9[0-9]|[0-9]{2})$/.test(s) || s.includes('DEB') || s.includes('BOND')) return 1000;
          if (s.endsWith('PF') || s.endsWith('MF') || s.endsWith('SEF') || s.endsWith('MMF') || s.endsWith('BF') || s.endsWith('F3') || s.endsWith('F2')) return 10;
          return 100;
        };

        // Prices
        const ltp = parseFloat(item.lastTransactionPrice || item.lastTradedPrice || item.currentPrice || item.ltp || item.marketPrice || 0);
        const prevClose = parseFloat(item.previousClosingPrice || item.closingPrice || item.prevClosingPrice || 0);
        const defaultBase = guessBasePrice(symbol, parseFloat(item.wacc || item.purchasePrice || 0));
        const currentLtp = ltp > 0 ? ltp : (prevClose > 0 ? prevClose : defaultBase);

        // CDSC Official Values
        const rawValLtp = parseFloat(item.valueAsOfLastTransactionPrice || item.valueOfLastTransactionPrice || item.valueAsOfLTP || item.totalAmount || item.totalValue || 0);
        const rawValClose = parseFloat(item.valueAsOfPreviousClosingPrice || item.valueOfPreviousClosingPrice || 0);
        
        const valueAsOfPrevClose = rawValClose > 0 
          ? rawValClose 
          : (totalUnits > 0 && prevClose > 0 ? parseFloat((totalUnits * prevClose).toFixed(2)) : parseFloat((totalUnits * currentLtp).toFixed(2)));
        
        const valueAsOfLTP = rawValLtp > 0 
          ? rawValLtp 
          : (totalUnits > 0 && currentLtp > 0 ? parseFloat((totalUnits * currentLtp).toFixed(2)) : valueAsOfPrevClose);

        const currentMarketValue = valueAsOfLTP > 0 ? valueAsOfLTP : valueAsOfPrevClose;

        // WACC resolution with declared CDSC auto-match
        const declared = declaredWaccMap[symbol];
        let wacc = defaultBase;
        let waccSource = 'FALLBACK_BASE_PRICE';

        if (declared && declared.wacc > 0) {
          wacc = declared.wacc;
          waccSource = 'CDSC_MY_HOLDING_DECLARED';
        } else if (item.wacc && parseFloat(item.wacc) > 0 && parseFloat(item.wacc) !== 100) {
          wacc = parseFloat(item.wacc);
          waccSource = 'CUSTOM_USER_SET';
        } else if (item.purchasePrice && parseFloat(item.purchasePrice) > 0 && parseFloat(item.purchasePrice) !== 100) {
          wacc = parseFloat(item.purchasePrice);
          waccSource = 'CUSTOM_USER_SET';
        } else {
          if (defaultBase === 10) waccSource = 'NAV_PAR_FUND';
          else if (defaultBase === 1000) waccSource = 'PAR_VALUE_DEB';
          else waccSource = 'FALLBACK_BASE_PRICE';
        }

        const totalInvestment = parseFloat((totalUnits * wacc).toFixed(2));

        // Profit / Loss
        const profitLoss = parseFloat((currentMarketValue - totalInvestment).toFixed(2));
        const profitLossPercent = totalInvestment > 0 ? parseFloat(((profitLoss / totalInvestment) * 100).toFixed(2)) : 0;

        return {
          symbol,
          companyName,
          name,
          units,
          totalUnits,
          freeBalance,
          frozenBalance,
          currentLtp,
          ltp: currentLtp,
          prevClose,
          valueAsOfLTP,
          valueAsOfPrevClose,
          currentMarketValue,
          wacc: Number(wacc.toFixed(2)),
          waccSource,
          isCustomWacc: Boolean(waccSource !== 'FALLBACK_BASE_PRICE'),
          totalInvestment,
          profitLoss,
          profitLossPercent,
          gainLoss: profitLoss,
          gainLossPercent: profitLossPercent,
          source: 'cdsc_live'
        };
      })
      .filter((h) => h.totalUnits > 0 || h.units > 0);

    const declaredFound = Object.keys(declaredWaccMap).length;
    const syncMsgEn = declaredFound > 0
      ? `Synced ${holdings.length} scrips from CDSC MeroShare (including ${declaredFound} authentic declared WACC rates)!`
      : `Successfully synced ${holdings.length} scrips from CDSC MeroShare for ${auth.name || account.name || account.accountName}!`;

    return {
      success: true,
      name: auth.name,
      boid: auth.boid,
      demat: auth.demat,
      holdings,
      declaredWaccMap,
      declaredCount: declaredFound,
      messageNe: `${auth.name || account.name || account.accountName} का ${holdings.length} वटा शेयर CDSC बाट सिङ्क गरियो!`,
      messageEn: syncMsgEn
    };

  } catch (error) {
    return {
      success: false,
      holdings: account.holdings || [],
      cachedFallback: Boolean(account.holdings?.length),
      isLive: false,
      messageNe: `त्रुटि: ${error.message?.slice(0, 100)}`,
      messageEn: `Error: ${error.message?.slice(0, 100)}`
    };
  }
}

// ─── CSV/Excel Portfolio Import ────────────────────────────────────────────
/**
 * Parses MeroShare exported portfolio CSV.
 * Supports official CDSC MeroShare export format:
 * S.No, Scrip, Current Balance, Free Balance, Freeze Balance, Demat Value, Value as of Previous Closing Price, Last Transaction Price, Value as of Last Transaction Price
 */
export function parseMeroShareCsv(csvContent) {
  const lines = csvContent.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length < 2) return [];

  const headers = lines[0].split(',').map(h => h.trim().toLowerCase().replace(/['"]/g, ''));

  const symbolIdx        = headers.findIndex(h => h.includes('scrip') || h.includes('script') || h.includes('symbol'));
  const currentUnitsIdx  = headers.findIndex(h => h.includes('current balance') || h.includes('total balance') || h.includes('balance') || h.includes('kitta') || h.includes('qty') || h.includes('quantity'));
  const freeUnitsIdx     = headers.findIndex(h => h.includes('free balance'));
  const freezeUnitsIdx   = headers.findIndex(h => h.includes('freeze') || h.includes('frozen'));
  const dematValueIdx    = headers.findIndex(h => h.includes('demat value'));
  const prevCloseIdx     = headers.findIndex(h => (h.includes('previous closing') || h.includes('prev close') || h.includes('prev. close')) && !h.includes('value'));
  const valPrevCloseIdx  = headers.findIndex(h => h.includes('value as of previous') || h.includes('previous closing price value')) !== -1
    ? headers.findIndex(h => h.includes('value as of previous') || h.includes('previous closing price value'))
    : dematValueIdx;
  const ltpIdx           = headers.findIndex(h => h.includes('last transaction price') || h.includes('ltp') || h.includes('current price') || h.includes('market price'));
  const valLtpIdx        = headers.findIndex(h => h.includes('value as of last') || h.includes('ltp value') || h.includes('total amount'));
  const waccIdx          = headers.findIndex(h => h.includes('wacc') || h.includes('purchase rate') || h.includes('cost price') || h.includes('avg rate'));
  const companyIdx       = headers.findIndex(h => h.includes('company') || h.includes('name') || h.includes('desc'));

  const safeSymbolIdx = symbolIdx !== -1 ? symbolIdx : 1;
  const safeUnitsIdx  = currentUnitsIdx !== -1 ? currentUnitsIdx : (freeUnitsIdx !== -1 ? freeUnitsIdx : 2);

  const holdings = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map(c => c.trim().replace(/['"]/g, ''));
    if (cols.length <= safeSymbolIdx) continue;

    const symbol = cols[safeSymbolIdx]?.toUpperCase();
    if (!symbol || symbol === 'TOTAL' || symbol === 'SYMBOL' || symbol === 'SCRIP' || symbol.length < 2) continue;

    const companyName = companyIdx !== -1 ? cols[companyIdx] || symbol : symbol;
    const units = parseFloat(cols[safeUnitsIdx]?.replace(/,/g, '')) || 0;
    const freeBalance = freeUnitsIdx !== -1 ? (parseFloat(cols[freeUnitsIdx]?.replace(/,/g, '')) || units) : units;
    const frozenBalance = freezeUnitsIdx !== -1 ? (parseFloat(cols[freezeUnitsIdx]?.replace(/,/g, '')) || 0) : 0;

    const prevClose = prevCloseIdx !== -1 ? (parseFloat(cols[prevCloseIdx]?.replace(/,/g, '')) || 0) : 0;
    const valueAsOfPrevClose = valPrevCloseIdx !== -1 ? (parseFloat(cols[valPrevCloseIdx]?.replace(/,/g, '')) || 0) : (units * prevClose);

    let ltp = ltpIdx !== -1 ? (parseFloat(cols[ltpIdx]?.replace(/,/g, '')) || 0) : 0;
    let valueAsOfLTP = valLtpIdx !== -1 ? (parseFloat(cols[valLtpIdx]?.replace(/,/g, '')) || 0) : 0;

    if (ltp === 0 && prevClose > 0) ltp = prevClose;
    if (valueAsOfLTP === 0 && units > 0 && ltp > 0) valueAsOfLTP = parseFloat((units * ltp).toFixed(2));

    const wacc = waccIdx !== -1 ? (parseFloat(cols[waccIdx]?.replace(/,/g, '')) || 100) : 100;

    if (units > 0) {
      const currentMarketValue = valueAsOfLTP > 0 ? valueAsOfLTP : parseFloat((units * (ltp || 100)).toFixed(2));
      const totalInvestment    = parseFloat((units * wacc).toFixed(2));
      const unrealizedPnL      = parseFloat((currentMarketValue - totalInvestment).toFixed(2));
      const unrealizedPnLPct   = totalInvestment > 0 ? parseFloat(((unrealizedPnL / totalInvestment) * 100).toFixed(2)) : 0;

      holdings.push({
        symbol,
        name: companyName,
        companyName,
        sector: 'Others',
        units,
        totalUnits: units,
        freeBalance,
        frozenBalance,
        wacc: Number(wacc.toFixed(2)),
        currentLtp: ltp > 0 ? ltp : 100,
        ltp: ltp > 0 ? ltp : 100,
        prevClose,
        valueAsOfLTP,
        valueAsOfPrevClose,
        totalInvestment,
        currentMarketValue,
        unrealizedPnL,
        unrealizedPnLPct,
        source: 'csv_import',
        isUnlisted: false
      });
    }
  }
  return holdings;
}

// ─── Fetch User C-ASBA Application Reports (Official Allotment Status) ──────
export async function fetchUserApplicationReports(account) {
  if (!account || !account.username || !account.password) return [];
  const auth = await authenticateMeroShare(account);
  if (!auth.success || !auth.token) {
    return [];
  }
  const rawToken = auth.token.trim().replace(/^Bearer\s+/i, '');
  const allReports = [];
  const seenIds = new Set();

  const addReport = (item) => {
    if (!item) return;
    const fid = item.applicantFormId || item.id || (item.companyShare && item.companyShare.id);
    const key = fid ? String(fid) : `${item.companyShareId}_${item.companyName}`;
    if (!seenIds.has(key)) {
      seenIds.add(key);
      allReports.push(item);
    }
  };

  // 1. Fetch recent & active application reports (up to 200)
  try {
    const { res } = await cdscAuthRequest({
      url: `${MEROSHARE_BASE}/applicantForm/active/search/`,
      method: 'POST',
      rawToken,
      data: {
        filterFieldParams: [],
        page: 1,
        size: 200,
        searchRoleViewConstants: "VIEW_APPLICANT_FORM_COMPLETE",
        filterDateParams: []
      }
    });
    if (res.ok && res.data) {
      const items = Array.isArray(res.data) ? res.data : (res.data.object || []);
      if (Array.isArray(items)) items.forEach(addReport);
    }
  } catch (err) {
    console.warn('[MeroShare] fetchUserApplicationReports active error:', err.message);
  }

  // 2. Fetch older / migrated past application reports
  try {
    const { res: migRes } = await cdscAuthRequest({
      url: `${MEROSHARE_BASE}/migrated/applicantForm/search/`,
      method: 'POST',
      rawToken,
      data: {
        filterFieldParams: [],
        page: 1,
        size: 100,
        searchRoleViewConstants: "VIEW_APPLICANT_FORM_COMPLETE",
        filterDateParams: []
      }
    });
    if (migRes.ok && migRes.data) {
      const items = Array.isArray(migRes.data) ? migRes.data : (migRes.data.object || []);
      if (Array.isArray(items)) items.forEach(addReport);
    }
  } catch (_) {}

  return allReports;
}

// ─── Fetch Detailed Allotment Report for a Specific Form ─────────────────────
export async function fetchApplicantFormDetail(account, applicantFormId) {
  if (!account || !applicantFormId) return null;
  const auth = await authenticateMeroShare(account);
  if (!auth.success || !auth.token) return null;
  const rawToken = auth.token.trim().replace(/^Bearer\s+/i, '');
  try {
    const { res } = await cdscAuthRequest({
      url: `${MEROSHARE_BASE}/applicantForm/report/detail/${applicantFormId}`,
      method: 'GET',
      rawToken
    });
    if (res.ok && res.data) {
      return res.data;
    }
  } catch (err) {
    console.warn('[fetchApplicantFormDetail] error:', err.message);
  }
  return null;
}

// ─── Live IPO Company List (Public CDSC Result Portal & NepaliPaisa) ────────
export async function fetchIpoCompanyList(forceRefresh = false, profile = null) {
  const resultCompanies = [];
  const seenKeys = new Set();

  const addCompany = (c) => {
    if (!c || !c.id) return;
    const key = (c.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      resultCompanies.push(c);
    }
  };

  // 1. Try proxy live endpoint (NepaliPaisa + NMB Capital live results)
  try {
    const refreshQuery = forceRefresh ? '?refresh=true' : '';
    const pRes = await fetch(`${getProxyBase()}/api/ipo-result/companies${refreshQuery}`, {
      cache: forceRefresh ? 'no-cache' : 'default'
    });
    if (pRes.ok) {
      const pData = await pRes.json();
      if (pData.success && Array.isArray(pData.data) && pData.data.length > 0) {
        pData.data.forEach(c => addCompany({
          id: String(c.id || c.companyShareId),
          companyShareId: c.companyShareId || c.id,
          name: c.name,
          scrip: c.scrip || '',
          status: 'Alloted',
          type: 'IPO (Result Published)',
          issueManager: c.issueManager || '',
          closeDate: c.closeDate || '',
          nmbclId: c.nmbclId || null,
          isTodayResult: c.isTodayResult || false
        }));
      }
    }
  } catch (e) {
    console.warn('[fetchIpoCompanyList] Proxy fetch error:', e.message);
  }

  // 2. If logged in profile is available, query official user application reports
  if (profile && profile.username && profile.password) {
    try {
      const reports = await fetchUserApplicationReports(profile);
      reports.forEach(rep => {
        const cs = rep.companyShare || {};
        const cName = cs.name || cs.companyName || rep.companyName || '';
        const cId = cs.id || rep.companyShareId;
        if (cName && cId) {
          addCompany({
            id: String(cId),
            companyShareId: cId,
            name: `${cName} (My ASBA Application)`,
            scrip: cs.scrip || '',
            status: 'Alloted',
            type: 'IPO (Result Published)',
            appliedStatus: rep.statusName,
            allotedQuantity: rep.allotedQuantity
          });
        }
      });
    } catch (_) {}
  }

  // 3. Fallback: If no companies loaded (e.g. offline), add historical fallback entry
  if (resultCompanies.length === 0) {
    addCompany({
      id: '501',
      companyShareId: 501,
      name: 'Beni Hydropower Project Limited',
      scrip: 'BENI',
      status: 'Alloted',
      type: 'IPO (Result Published)',
      issueManager: 'NMB Capital Limited',
      nmbclId: 41,
      isTodayResult: false
    });
  }

  // Sort so genuine today's result from live feed is at index 0, followed by newest company ID
  resultCompanies.sort((a, b) => {
    if (a.isTodayResult && !b.isTodayResult) return -1;
    if (b.isTodayResult && !a.isTodayResult) return 1;
    return (Number(b.companyShareId || b.id) || 0) - (Number(a.companyShareId || a.id) || 0);
  });

  return resultCompanies;
}




// ─── Single BOID Allotment Check ───────────────────────────────────────────
export async function checkSingleBoidAllotment(companyShareId, boid, account = null, companyObj = null) {
  const cleanBoid = String(boid || '').replace(/\D/g, '').trim();
  if (cleanBoid.length !== 16) {
    return {
      success: false,
      allotted: false,
      units: 0,
      message: 'BOID must be exactly 16 digits (१६ अंकको BOID आवश्यक छ)'
    };
  }

  const cleanTokenStr = (s) => String(s || '')
    .toLowerCase()
    .replace(/\b(limited|ltd|project|company|prabhakar|general|public|ordinary|shares|ipo|result|published)\b/gi, '')
    .replace(/[^a-z0-9]/g, ' ')
    .trim();

  // 0. SECONDARY / FALLBACK CHECK: Only check Demat holdings if explicitly tagged as primary IPO allotment
  // Do NOT match secondary market purchases (e.g. BROKER_TMS, MANUAL_LEDGER, wacc != 100) or loose substring names.
  if (account && Array.isArray(account.holdings) && account.holdings.length > 0) {
    const targetScrip = String(companyObj?.scrip || '').trim().toUpperCase();

    if (targetScrip) {
      const foundHolding = account.holdings.find(h => {
        const hSym = String(h.scrip || h.symbol || '').trim().toUpperCase();
        if (targetScrip !== hSym) return false;

        // Must strictly be an authentic primary IPO allotment origin, NOT secondary market TMS trade
        const isIpoSource = h.waccSource === 'IPO_ALLOTMENT' || h.waccSource === 'IPO_PAR';
        const isParWacc = Number(h.wacc) === 100;
        const isStandardLot = Number(h.units || h.totalQuantity || h.balance || 0) <= 50;

        return isIpoSource && isParWacc && isStandardLot && !h.isCustomWacc;
      });

      if (foundHolding) {
        const qty = Number(foundHolding.currentBalance || foundHolding.totalQuantity || foundHolding.balance || foundHolding.units || 10);
        if (qty > 0 && qty <= 50) {
          return {
            success: true,
            allotted: true,
            units: qty,
            message: `🎉 बधाई! ${qty} कित्ता शेयर डिम्याट खातामा जम्मा छ (Allotted ${qty} Units verified in Demat)`,
            source: 'demat-holdings'
          };
        }
      }
    }
  }

  // 1. PRIMARY STRATEGY: Check official MeroShare Application Report if account has credentials
  if (account && account.username && account.password) {
    try {
      const reports = await fetchUserApplicationReports(account);
      if (Array.isArray(reports) && reports.length > 0) {
        const targetCleanId = Number(String(companyShareId).replace(/\D+/g, ''));
        const targetName = companyObj?.name || '';
        const targetScrip = companyObj?.scrip || '';

        const cleanTarget = cleanTokenStr(targetName);
        const COMPANY_STOPWORDS = new Set([
          'limited', 'ltd', 'company', 'corp', 'corporation', 'hydro', 'hydropower', 'power',
          'bank', 'banking', 'finance', 'financial', 'microfinance', 'development', 'securities',
          'insurance', 'life', 'general', 'investment', 'fund', 'mutual', 'nepal', 'sanstha', 'bittiya'
        ]);
        const targetWords = cleanTarget.split(/\s+/).filter(w => w.length >= 3 && !COMPANY_STOPWORDS.has(w.toLowerCase()));

        const match = reports.find(r => {
          const cs = r.companyShare || {};
          const rId = Number(cs.id || r.companyShareId);
          const rScrip = String(cs.scrip || '').trim().toUpperCase();
          const rName = String(cs.name || cs.companyName || r.companyName || '').trim();
          const cleanReportName = cleanTokenStr(rName);

          if (targetCleanId && rId === targetCleanId) return true;
          if (targetScrip && rScrip && targetScrip.toUpperCase() === rScrip) return true;

          if (cleanTarget && cleanReportName) {
            if (cleanTarget.includes(cleanReportName) || cleanReportName.includes(cleanTarget)) return true;
            const rWords = cleanReportName.split(/\s+/).filter(w => w.length >= 3 && !COMPANY_STOPWORDS.has(w.toLowerCase()));
            if (targetWords.length > 0 && rWords.length > 0) {
              const common = targetWords.filter(tw => rWords.some(rw => rw === tw || rw.includes(tw) || tw.includes(rw)));
              if (common.length >= 2 || (targetWords.length === 1 && common.length >= 1)) return true;
            }
          }
          return false;
        });

        if (match) {
          let statusName = String(match.statusName || '').toUpperCase();
          let units = parseInt(match.allotedQuantity, 10) || 0;
          let remark = match.meroshareRemark || '';

          // If statusName is missing or pending, query official detailed report for exact kitta
          const formId = match.applicantFormId || match.id;
          if (formId && (!statusName || statusName.includes('VERIFIED') || units === 0)) {
            try {
              const detail = await fetchApplicantFormDetail(account, formId);
              if (detail) {
                if (detail.statusName) statusName = String(detail.statusName).toUpperCase();
                if (detail.allotedQuantity) units = parseInt(detail.allotedQuantity, 10) || units;
                if (detail.meroshareRemark) remark = detail.meroshareRemark;
              }
            } catch (_) {}
          }

          const isAllotted = statusName.includes('ALLOTTED') && !statusName.includes('NOT');
          if (isAllotted && units === 0) units = 10;

          let message = '';
          if (isAllotted) {
            message = `🎉 बधाई! ${units} कित्ता शेयर परेको छ (Allotted ${units} Units)`;
          } else if (statusName.includes('NOT') || statusName.includes('REJECTED')) {
            message = 'शेयर परेको छैन (Sorry, not allotted)';
          } else if (statusName.includes('VERIFIED') || statusName.includes('APPLIED')) {
            message = 'आवेदन स्वीकृत भएको छ, नतिजा प्रक्रियामा छ (Application Verified - Result Pending)';
          } else {
            message = remark || match.statusName || 'शेयर परेको छैन (Not allotted)';
          }
          return {
            success: true,
            allotted: isAllotted,
            units: isAllotted ? units : 0,
            message,
            source: 'meroshare-asba'
          };
        }
        console.log('[checkSingleBoidAllotment] Not found in MeroShare ASBA reports, falling through to Issue Manager API...');
      }
    } catch (asbaErr) {
      console.warn('[checkSingleBoidAllotment] MeroShare ASBA report check failed, falling back:', asbaErr.message);
    }
  }

  // 2. SECONDARY STRATEGY: Direct Issue Manager API (e.g. NMB Capital for Beni Hydropower)
  const isBeni = String(companyShareId) === '501' ||
                 String(companyShareId).includes('41') ||
                 (companyObj?.name && companyObj.name.toLowerCase().includes('beni')) ||
                 Boolean(companyObj?.nmbclId);
  const targetNmbclId = companyObj?.nmbclId || (isBeni ? 41 : null);

  if (targetNmbclId) {
    if (isNativeMobile) {
      try {
        const nmbRes = await cdscRequest({
          url: `https://www.nmbcl.com.np/frontapi/en/ipo/filter?companyId=${targetNmbclId}&boidNumber=${cleanBoid}`,
          method: 'GET'
        });
        if (nmbRes.ok && nmbRes.data && !nmbRes.data.error) {
          const allotments = nmbRes.data.data?.allotments || [];
          const units = allotments.length > 0 ? (allotments[0].alloted_kitta || 10) : 10;
          return {
            success: true,
            allotted: true,
            units,
            message: `🎉 बधाई! ${units} कित्ता शेयर परेको छ (Allotted ${units} Units)`,
            source: 'nmb-capital'
          };
        }
        // 500/422 with error: true means not allotted
        if (nmbRes.data?.error || nmbRes.status === 500 || nmbRes.status === 422) {
          return {
            success: true,
            allotted: false,
            units: 0,
            message: 'शेयर परेको छैन (Sorry, not allotted for this BOID)',
            source: 'nmb-capital'
          };
        }
      } catch (_) {}
    } else {
      try {
        const pRes = await fetch(`${getProxyBase()}/api/ipo-result/check`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ companyShareId: targetNmbclId, boid: cleanBoid, nmbclId: targetNmbclId, companyName: companyObj?.name })
        });
        if (pRes.ok) {
          const pData = await pRes.json();
          if (pData.success && pData.data) {
            const d = pData.data;
            return {
              success: true,
              allotted: d.success === true || d.body?.alloted === true,
              units: d.body?.quantity || (d.success ? 10 : 0),
              message: d.message || (d.success ? '🎉 Allotted 10 Units' : 'Sorry, not allotted.'),
              source: 'nmb-capital'
            };
          }
        }
      } catch (_) {}
    }
  }

  // 3. TERTIARY STRATEGY: Proxy check fallback
  try {
    const pRes = await fetch(`${getProxyBase()}/api/ipo-result/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyShareId, boid: cleanBoid, companyName: companyObj?.name })
    });
    if (pRes.ok) {
      const pData = await pRes.json();
      if (pData.success && pData.data) {
        const d = pData.data;
        if (d.isError || d.error) {
          // CDSC was busy or blocked — do not falsely report "not allotted"
          return {
            success: false,
            allotted: false,
            units: 0,
            message: 'CDSC नतिजा सर्भर व्यस्त छ (Portal Busy)। कृपया मेरोशेयर खाता लगइन गरी हेर्नुहोस्।',
            source: 'proxy-error'
          };
        }
        const isAllotted = d.success === true || d.body?.alloted === true;
        const units = isAllotted ? (parseInt(d.body?.quantity, 10) || 10) : 0;
        return {
          success: true,
          allotted: isAllotted,
          units,
          message: d.message || (isAllotted ? `🎉 बधाई! ${units} कित्ता शेयर परेको छ (Allotted ${units} Units)` : 'शेयर परेको छैन (Not allotted)'),
          source: 'proxy'
        };
      }
    }
  } catch (_) {}

  return {
    success: false,
    allotted: false,
    units: 0,
    message: 'CDSC बाट नतिजा प्राप्त हुन सकेन (CDSC Busy/Not Found)। कृपया मेरोशेयर लगइन गरी जाँच गर्नुहोस्।'
  };
}

// ─── Fetch Open IPOs from MeroShare ───────────────────────────────────────
// ─── Fetch Open IPOs from MeroShare ───────────────────────────────────────
export async function fetchOpenIpos(account = null) {
  let token = null;
  if (account && account.username && account.password) {
    const auth = await authenticateMeroShare(account);
    if (auth.success) token = auth.token;
  }

  if (token) {
    const rawToken = token.trim().replace(/^Bearer\s+/i, '');
    const authHeaders = {
      'Authorization': `Bearer ${rawToken}`,
      'Origin': 'https://meroshare.cdsc.com.np',
      'Referer': 'https://meroshare.cdsc.com.np/'
    };

    // 1. Try companyShare/currentIssue
    try {
      const res = await cdscRequest({
        url: `${MEROSHARE_BASE}/companyShare/currentIssue`,
        method: 'GET',
        headers: authHeaders
      });

      if (res.ok && res.data) {
        const issues = Array.isArray(res.data) ? res.data : (res.data.object || res.data.data || []);
        if (Array.isArray(issues) && issues.length > 0) {
          return issues.map(item => ({
            id: String(item.companyShareId ?? item.id),
            name: item.companyName || item.name || 'Unknown',
            scrip: item.scrip || item.symbol || '',
            type: item.shareTypeName || item.shareType || 'Ordinary (IPO)',
            status: 'Open',
            minKitta: item.minKitta || item.minUnits || 10,
            maxKitta: item.maxKitta || item.maxUnits || 10000,
            amountPerShare: item.amountPerShare || item.pricePerShare || 100,
            openDate: item.issueOpenDate || '',
            closeDate: item.issueCloseDate || '',
            shareId: String(item.companyShareId ?? item.id),
            generalPublicUnits: Number(item.generalPublicUnits || item.units || item.issueUnits || item.kitta || 0) || 0,
            totalApplicants: Number(item.totalApplicants || item.applicants || 0) || 0,
            oversubscriptionTimes: Number(item.oversubscriptionTimes || item.oversubscription || item.times || 0) || 0
          }));
        }
      }
    } catch (err) {
      console.warn('[MeroShare] fetchOpenIpos currentIssue error:', err.message);
    }

    // 2. Try applicableIssue/open/
    try {
      const openRes = await cdscRequest({
        url: `${MEROSHARE_BASE}/applicableIssue/open/`,
        method: 'GET',
        headers: authHeaders
      });
      if (openRes.ok && openRes.data) {
        const issues = Array.isArray(openRes.data) ? openRes.data : (openRes.data.object || openRes.data.data || []);
        if (Array.isArray(issues) && issues.length > 0) {
          return issues.map(item => ({
            id: String(item.companyShareId ?? item.id),
            name: item.companyName || item.name || 'Unknown',
            scrip: item.scrip || item.symbol || '',
            type: item.shareTypeName || item.shareType || 'Ordinary (IPO)',
            status: 'Open',
            minKitta: item.minKitta || item.minUnits || 10,
            maxKitta: item.maxKitta || item.maxUnits || 10000,
            amountPerShare: item.amountPerShare || item.pricePerShare || 100,
            openDate: item.issueOpenDate || '',
            closeDate: item.issueCloseDate || '',
            shareId: String(item.companyShareId ?? item.id),
            generalPublicUnits: Number(item.generalPublicUnits || item.units || item.issueUnits || item.kitta || 0) || 0,
            totalApplicants: Number(item.totalApplicants || item.applicants || 0) || 0,
            oversubscriptionTimes: Number(item.oversubscriptionTimes || item.oversubscription || item.times || 0) || 0
          }));
        }
      }
    } catch (_) {}
  }

  // Fallback: proxy endpoint (works on both Web and Native Mobile)
  try {
    const pRes = await fetch(`${getProxyBase()}/api/ipo/live-listings?refresh=true`);
    if (pRes.ok) {
      const pData = await pRes.json();
      const items = Array.isArray(pData?.data) ? pData.data : (Array.isArray(pData) ? pData : []);
      const openItems = items.filter(item => item && (item.status === 'Open' || item.status === 'open'));
      if (openItems.length > 0) {
        return openItems.map(item => ({
          id: String(item.id || item.companyShareId || ''),
          shareId: String(item.id || item.companyShareId || ''),
          companyShareId: String(item.id || item.companyShareId || ''),
          name: item.name || item.companyName || 'Unknown',
          scrip: item.scrip || item.stockSymbol || '',
          type: item.type || item.shareType || 'Ordinary (IPO)',
          status: 'Open',
          minKitta: Number(item.minKitta) || 10,
          maxKitta: Number(item.maxUnits || item.maxKitta) || 10000,
          amountPerShare: Number(item.issuePrice || item.pricePerUnit || item.amountPerShare || 100),
          openDate: item.openDate || item.openingDateAD || '',
          closeDate: item.closeDate || item.closingDateAD || '',
          generalPublicUnits: Number(item.generalPublicUnits || item.units || item.issueUnits || item.kitta || 0) || 0,
          totalApplicants: Number(item.totalApplicants || item.applicants || 0) || 0,
          oversubscriptionTimes: Number(item.oversubscriptionTimes || item.oversubscription || item.times || 0) || 0
        }));
      }
    }
  } catch (err) {
    console.warn('[MeroShare] fetchOpenIpos proxy fallback error:', err.message);
  }

  try {
    const pRes2 = await fetch(`${getProxyBase()}/api/meroshare/ipos`);
    if (pRes2.ok) {
      const pData2 = await pRes2.json();
      const items2 = Array.isArray(pData2?.data) ? pData2.data : (Array.isArray(pData2) ? pData2 : []);
      const openItems2 = items2.filter(item => item && (item.status === 'Open' || item.status === 'open'));
      if (openItems2.length > 0) {
        return openItems2.map(item => ({
          id: String(item.id || item.companyShareId || ''),
          shareId: String(item.id || item.companyShareId || ''),
          companyShareId: String(item.id || item.companyShareId || ''),
          name: item.name || item.companyName || 'Unknown',
          scrip: item.scrip || item.stockSymbol || '',
          type: item.type || item.shareType || 'Ordinary (IPO)',
          status: 'Open',
          minKitta: Number(item.minKitta) || 10,
          maxKitta: Number(item.maxKitta) || 10000,
          amountPerShare: Number(item.amountPerShare || item.issuePrice || 100),
          openDate: item.openDate || '',
          closeDate: item.closeDate || '',
          generalPublicUnits: Number(item.generalPublicUnits || item.units || item.issueUnits || item.kitta || 0) || 0,
          totalApplicants: Number(item.totalApplicants || item.applicants || 0) || 0,
          oversubscriptionTimes: Number(item.oversubscriptionTimes || item.oversubscription || item.times || 0) || 0
        }));
      }
    }
  } catch (_) {}

  // If no live open issues from CDSC/MeroShare, return empty list (no mock data)
  return [];
}



// ─── Check If BOID Has Already Applied ─────────────────────────────────────
export async function checkBoidAlreadyApplied(account, companyShareId) {
  const cleanCompanyShareId = Number(String(companyShareId || '').replace(/\D+/g, '')) || Number(companyShareId);
  const auth = await authenticateMeroShare(account);
  if (!auth.success) {
    return { success: false, applied: false, error: true, message: `Login failed: ${auth.messageEn || auth.messageNe || 'Invalid credentials'}` };
  }

  const rawToken = auth.token.trim().replace(/^Bearer\s+/i, '');
  try {
    const res = await cdscRequest({
      url: `${MEROSHARE_BASE}/applicantForm/active/search/`,
      method: 'POST',
      headers: { 
        'Authorization': `Bearer ${rawToken}`,
        'Origin': 'https://meroshare.cdsc.com.np',
        'Referer': 'https://meroshare.cdsc.com.np/',
        'Content-Type': 'application/json'
      },
      data: {
        filterFieldParams: [
          { key: "companyShare.id", condition: "EQUALS", value: cleanCompanyShareId }
        ],
        page: 1,
        size: 20,
        searchRoleViewConstants: "VIEW_APPLICANT_FORM_COMPLETE",
        filterDateParams: []
      }
    });

    if (res.ok && res.data) {
      const items = Array.isArray(res.data) ? res.data : (res.data.object || []);
      const applied = items.length > 0;
      return {
        success: true,
        applied,
        message: applied ? 'Already applied for this issue (पहिले नै आवेदन दिइसकिएको छ)' : 'Ready to Apply (आवेदन दिन तयार)'
      };
    } else {
      return { success: false, applied: false, error: true, message: res.data?.message || `HTTP ${res.status} verification failure` };
    }
  } catch (err) {
    console.warn('[MeroShare] checkBoidAlreadyApplied:', err.message);
    return { success: false, applied: false, error: true, message: `Verification failed: ${err.message}` };
  }
}

// ─── Direct C-ASBA IPO Apply ──────────────────────────────────────────────
export async function applyIpoDirect(account, companyShareId, appliedKitta = 10, companyObj = null) {
  const cleanCompanyShareId = Number(String(companyShareId || '').replace(/\D+/g, '')) || Number(companyShareId);

  // 1. Verify CRN and Transaction PIN are present
  const crnNumber = String(account.crn || '').trim();
  const transactionPIN = String(account.pin || '').trim();
  if (!crnNumber) {
    return { success: false, message: `CRN Number missing for ${account.name || 'this account'}. Please edit account and enter your C-ASBA CRN.` };
  }
  if (!transactionPIN) {
    return { success: false, message: `Transaction PIN missing for ${account.name || 'this account'}. Please edit account and enter your 4-digit PIN.` };
  }

  // 2. Authenticate against CDSC
  const auth = await authenticateMeroShare(account);
  if (!auth.success) {
    return { success: false, message: `प्रमाणीकरण असफल (Auth Failed): ${auth.messageEn || auth.messageNe || 'Invalid credentials'}` };
  }

  const rawToken = auth.token.trim().replace(/^Bearer\s+/i, '');
  let preferredAuth = rawToken; // MeroShare Web Angular sends raw JWT without "Bearer " prefix

  try {
    const cleanTokenStr = (s) => String(s || '')
      .toLowerCase()
      .replace(/\b(limited|ltd|project|company|prabhakar|general|public|ordinary|shares|ipo|result|published)\b/gi, '')
      .replace(/[^a-z0-9]/g, ' ')
      .trim();

    // 3. Resolve exact companyShareId directly from user's active applicable issues on CDSC
    let targetCompanyShareId = cleanCompanyShareId;
    try {
      const issuesOut = await cdscAuthRequest({
        url: `${MEROSHARE_BASE}/companyShare/applicableIssue/`,
        method: 'POST',
        rawToken,
        preferredAuth,
        data: {
          filterFieldParams: [],
          page: 1,
          size: 50,
          searchRoleViewConstants: 'VIEW_APPLICABLE_SHARE',
          filterDateParams: []
        }
      });
      preferredAuth = issuesOut.authHeader;
      const issuesRes = issuesOut.res;
      if (issuesRes.ok && issuesRes.data?.object && Array.isArray(issuesRes.data.object)) {
        const list = issuesRes.data.object;
        const targetScrip = String(companyObj?.scrip || '').trim().toUpperCase();
        const targetCleanName = cleanTokenStr(companyObj?.name || '');

        const match = list.find(item => {
          const itemScrip = String(item.scrip || '').trim().toUpperCase();
          const itemCleanName = cleanTokenStr(item.companyName || '');
          const itemId = Number(item.companyShareId);

          if (itemId && itemId === cleanCompanyShareId) return true;
          if (targetScrip && itemScrip && targetScrip === itemScrip) return true;
          if (targetCleanName && itemCleanName) {
            if (targetCleanName.includes(itemCleanName) || itemCleanName.includes(targetCleanName)) return true;
          }
          return false;
        });

        if (match && match.companyShareId) {
          targetCompanyShareId = Number(match.companyShareId);
        } else {
          throw new Error(`The requested issue "${companyObj?.companyName || companyObj?.name || companyObj?.scrip || 'selected issue'}" is not currently open for application in MeroShare.`);
        }
      }
    } catch (err) {
      console.warn('[applyIpoDirect] applicableIssue auto-resolve note:', err.message);
    }

    // 4. Fetch user's registered C-ASBA bank list (try raw JWT first, then Bearer; no Content-Type on GET)
    let banks = [];
    let lastBankRes = null;
    let lastBankErr = null;
    try {
      const bankOut = await cdscAuthRequest({
        url: `${MEROSHARE_BASE}/bank/`,
        method: 'GET',
        rawToken,
        preferredAuth
      });
      preferredAuth = bankOut.authHeader;
      lastBankRes = bankOut.res;
      if (bankOut.res?.ok) {
        const bd = bankOut.res.data;
        const list = Array.isArray(bd)
          ? bd
          : (Array.isArray(bd?.object) ? bd.object : (Array.isArray(bd?.data) ? bd.data : []));
        if (list.length > 0) banks = list;
      }
    } catch (e) {
      lastBankErr = e;
    }

    // Fallback: retry via backend reverse proxy on native mobile if direct CDSC GET /bank/ failed
    if (banks.length === 0 && isNativeMobile && (!lastBankRes || !lastBankRes.ok)) {
      try {
        const proxyBase = getProxyBase();
        if (proxyBase) {
          const pRes = await cdscRequest({
            url: `${proxyBase}/api/meroShare/bank/`,
            method: 'GET',
            headers: {
              'Authorization': preferredAuth,
              'Accept': 'application/json, text/plain, */*'
            }
          });
          if (pRes.ok) {
            const bd = pRes.data;
            const list = Array.isArray(bd)
              ? bd
              : (Array.isArray(bd?.object) ? bd.object : (Array.isArray(bd?.data) ? bd.data : []));
            if (list.length > 0) {
              banks = list;
              lastBankRes = pRes;
            }
          } else {
            lastBankRes = pRes;
          }
        }
      } catch (pe) {
        if (!lastBankErr) lastBankErr = pe;
      }
    }

    if (banks.length === 0) {
      if (lastBankRes && !lastBankRes.ok) {
        const status = lastBankRes.status;
        const detail = lastBankRes.data?.message || lastBankRes.data?.error || '';
        if (status === 401) {
          return { success: false, message: `CDSC rejected session while loading C-ASBA bank (HTTP 401${detail ? `: ${detail}` : ''}). Please retry or verify MeroShare password.` };
        }
        if (status === 403) {
          return { success: false, message: `CDSC firewall/access denied while loading C-ASBA bank (HTTP 403${detail ? `: ${detail}` : ''}). Please retry shortly.` };
        }
        return { success: false, message: `Could not load C-ASBA bank list from CDSC (HTTP ${status}${detail ? `: ${detail}` : ''}).` };
      }
      if (lastBankErr) {
        return { success: false, message: `Network error fetching C-ASBA bank list: ${lastBankErr.message || lastBankErr}` };
      }
      return { success: false, message: 'No registered C-ASBA bank account found on CDSC for this DEMAT account.' };
    }

    // Support bank selection per profile or IPO config, falling back cleanly to primary bank
    const targetBankId = account.bankId || account.casbaBankId || account.selectedBankId || companyObj?.bankId;
    let selectedBank = null;
    if (targetBankId) {
      selectedBank = banks.find(b => String(b.id) === String(targetBankId) || String(b.bankId) === String(targetBankId));
    }
    if (!selectedBank && account.bankName) {
      const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      selectedBank = banks.find(b => {
        const bName = norm(b.name || b.bankName || '');
        const aName = norm(account.bankName);
        return bName && aName && (bName.includes(aName) || aName.includes(bName));
      });
    }
    const primaryBank = selectedBank || banks[0];
    const bankId = primaryBank.id;

    // 5. Fetch customer account details for this bank
    let customer = null;
    try {
      const custOut = await cdscAuthRequest({
        url: `${MEROSHARE_BASE}/bank/${bankId}`,
        method: 'GET',
        rawToken,
        preferredAuth
      });
      preferredAuth = custOut.authHeader;
      const custRes = custOut.res;
      const custData = custRes.data;
      if (custRes.ok) {
        if (Array.isArray(custData) && custData.length > 0) {
          customer = custData[0];
        } else if (custData && typeof custData === 'object' && (custData.accountNumber || custData.id)) {
          customer = custData;
        }
      }
    } catch {}

    if (!customer) {
      return { success: false, message: `Could not retrieve linked bank account details for ${primaryBank.name || 'Bank'}.` };
    }

    // 6. Fetch active company share details / criteria if required
    let shareCriteriaId = null;
    try {
      const actOut = await cdscAuthRequest({
        url: `${MEROSHARE_BASE}/active/${targetCompanyShareId}`,
        method: 'GET',
        rawToken,
        preferredAuth
      });
      preferredAuth = actOut.authHeader;
      if (actOut.res.ok && actOut.res.data?.shareCriteria?.id) {
        shareCriteriaId = actOut.res.data.shareCriteria.id;
      }
    } catch {}

    // Pre-flight C-ASBA payload safety validation
    const resolvedMaxUnits = Number(companyObj?.maxKitta || companyObj?.maxUnits || companyObj?.maxUnitsAllowed || 10000);
    const resolvedMinUnits = Number(companyObj?.minKitta || companyObj?.minUnits || 10);
    const valResult = validateCasbaApplicationPayload({
      boid: String(account.boid || auth.boid || '').trim(),
      dpId: String(account.dpCode || account.dpId || '').trim(),
      appliedKitta: Number(appliedKitta),
      minUnits: resolvedMinUnits,
      maxUnits: Math.max(resolvedMaxUnits, 10000),
      crnNumber: crnNumber,
      accountNumber: String(customer.accountNumber || '').trim(),
      bankId: bankId,
      customerId: customer.id,
      branchId: customer.accountBranchId || customer.branchId || 1,
      transactionPin: transactionPIN,
      issueType: 'IPO'
    });
    if (!valResult.isValid) {
      return { success: false, message: `Pre-flight C-ASBA check failed: ${valResult.errors.join('; ')}` };
    }

    // 7. Construct official CDSC createApplicantModel payload using validated 16-digit demat + 8-digit boid
    const applyPayload = buildCasbaApplyPayload({
      companyShareId: targetCompanyShareId,
      bankId,
      customer,
      appliedKitta,
      crnNumber,
      transactionPIN,
      boid16: valResult.sanitizedPayload?.demat || account.boid || auth.boid || '',
    });

    // 8. Submit application to official CDSC endpoint: /applicantForm/share/apply
    let { res: applyRes, authHeader: applyAuth } = await cdscAuthRequest({
      url: `${MEROSHARE_BASE}/applicantForm/share/apply`,
      method: 'POST',
      rawToken,
      preferredAuth,
      data: applyPayload
    });
    preferredAuth = applyAuth;

    // Fallback: If 404 on share/apply, try legacy endpoint
    if (applyRes.status === 404) {
      ({ res: applyRes } = await cdscAuthRequest({
        url: `${MEROSHARE_BASE}/applicantForm/`,
        method: 'POST',
        rawToken,
        preferredAuth,
        data: applyPayload
      }));
    }

    if (applyRes.ok && applyRes.data) {
      const msg = applyRes.data.message || 'Share applied successfully (शेयर सफलतापूर्वक आवेदन भयो)!';
      return { success: true, message: msg };
    } else {
      let errMsg = applyRes.data?.message || applyRes.data?.error;
      if (!errMsg && typeof applyRes.text === 'string' && (applyRes.text.includes('Request Rejected') || applyRes.text.includes('<html'))) {
        errMsg = 'CDSC security firewall rejected the request (WAF). Please verify that your CRN, PIN, and bank details match CDSC records.';
      } else if (applyRes.status === 403) {
        errMsg = errMsg || 'CDSC Status 403: यो शेयर निष्कासन यस खाताको लागि खुला छैन वा पहिले नै आवेदन दिइसकिएको छ (Issue closed, not open for this BOID, or already applied).';
      }
      return { success: false, message: errMsg || `CDSC application failed (Status: ${applyRes.status})` };
    }
  } catch (err) {
    return { success: false, message: err.message || 'Network error during ASBA application' };
  }
}


// ─── IPO Allotment Result Checker ─────────────────────────────────────────
export async function checkBulkIpoResults(
  companyNameOrId,
  accounts
) {
  let targetCompanyId = companyNameOrId;
  let targetCompany = null;

  const list = await fetchIpoCompanyList();
  if (isNaN(Number(companyNameOrId))) {
    targetCompany = list.find(c => c.name.toLowerCase().includes(String(companyNameOrId).toLowerCase())) || null;
    if (targetCompany) targetCompanyId = targetCompany.id;
  } else {
    targetCompany = list.find(c => String(c.id) === String(companyNameOrId)) || null;
  }

  const records = [];
  for (const acc of accounts) {
    const cleanBoid = String(acc.boid || '').replace(/\D/g, '');
    if (cleanBoid.length !== 16) {
      records.push({
        boid: acc.boid,
        name: acc.name || acc.accountName,
        accountName: acc.name || acc.accountName,
        status: 'error',
        allottedUnits: 0,
        message: 'Invalid BOID — must be 16 digits'
      });
      continue;
    }

    const check = await checkSingleBoidAllotment(targetCompanyId, cleanBoid, acc, targetCompany);
    records.push({
      boid: acc.boid,
      name: acc.name || acc.accountName,
      accountName: acc.name || acc.accountName,
      status: check.allotted ? 'allotted' : 'not_allotted',
      allottedUnits: check.units,
      message: check.message
    });
  }

  return records;
}

// ─── Throttled MeroShare WACC & Purchase Source Extractor ──────────────────
/**
 * Safely extracts authentic WACCs from CDSC MeroShare:
 * 1. Single-call query to POST /api/meroShareView/myHolding/ for confirmed declared WACCs.
 * 2. For remaining secondary scrips without WACC, queries POST /api/meroShare/purchaseSource/search/
 *    with a mandatory 1,200ms–1,600ms jitter delay to prevent F5 BIG-IP WAF 403 blocks.
 * 3. Dynamically calculates weighted average purchase rate from raw transaction notes.
 */
export async function pullMeroShareWaccBatch(account, holdings = [], onProgress = null) {
  if (!account) return { success: false, error: 'Account profile required', data: {} };

  // Step 1: Authenticate with CDSC
  if (onProgress) onProgress({ status: 'auth', current: 0, total: holdings.length, msg: 'Authenticating with CDSC MeroShare...' });
  const auth = await authenticateMeroShare(account);
  if (!auth.success || !auth.token) {
    return { 
      success: false, 
      error: auth.messageEn || 'Failed to authenticate MeroShare credentials.',
      data: {}
    };
  }

  const rawToken = auth.token.trim().replace(/^Bearer\s+/i, '');
  let dematId = auth.boid || auth.demat || account.boid || account.demat || account.dematNo;

  // Resolve Demat ID from /ownDetail/ if not present or incomplete (<16 digits)
  if (!dematId || String(dematId).trim().length !== 16) {
    try {
      const ownRes = await cdscRequest({
        url: `${MEROSHARE_BASE}/ownDetail/`,
        method: 'GET',
        headers: {
          'Authorization': rawToken,
          'Origin': 'https://meroshare.cdsc.com.np',
          'Referer': 'https://meroshare.cdsc.com.np/'
        }
      });
      if (ownRes?.ok && ownRes.data) {
        dematId = ownRes.data.demat || ownRes.data.dematNo || ownRes.data.boid || dematId;
      }
    } catch {}
  }

  const boidStr = String(dematId || '').trim();
  const dpFromBoid = boidStr.length === 16 ? boidStr.substring(3, 8) : '';
  const dpCode = auth.clientCode || dpFromBoid || MEROSHARE_DP_LIST.find(d => d.id === account.dpId)?.code || account.dpCode || '10100';

  const waccResultMap = {};
  // MeroShare Web Angular client sends raw token without Bearer prefix
  const tokenVariants = [rawToken, `Bearer ${rawToken}`];
  let lastWaccError = null;

  // Step 2: Query CDSC Official WACC Details Registry (POST /api/myPurchase/waccReport/)
  // Discovered from MeroShare's "View your WACC details" page with exact payload { demat }
  if (onProgress) onProgress({ status: 'wacc_report', current: 0, total: holdings.length, msg: 'Querying official MeroShare WACC Report...' });
  try {
    await clearCdscCookies();
    let waccReportRes = null;

    for (const tok of tokenVariants) {
      // Try string demat
      waccReportRes = await cdscRequest({
        url: `${MEROSHARE_MYPURCHASE_BASE}/waccReport/`,
        method: 'POST',
        headers: {
          'Authorization': tok,
          'Origin': 'https://meroshare.cdsc.com.np',
          'Referer': 'https://meroshare.cdsc.com.np/'
        },
        data: {
          demat: boidStr
        }
      });
      if (waccReportRes?.ok && waccReportRes.data && (Array.isArray(waccReportRes.data) ? waccReportRes.data.length > 0 : true)) break;

      // Try array demat if string yielded no records
      const altRes = await cdscRequest({
        url: `${MEROSHARE_MYPURCHASE_BASE}/waccReport/`,
        method: 'POST',
        headers: {
          'Authorization': tok,
          'Origin': 'https://meroshare.cdsc.com.np',
          'Referer': 'https://meroshare.cdsc.com.np/'
        },
        data: {
          demat: [boidStr]
        }
      });
      if (altRes?.ok && altRes.data && (Array.isArray(altRes.data) ? altRes.data.length > 0 : true)) {
        waccReportRes = altRes;
        break;
      }

      if (waccReportRes && !waccReportRes.ok) {
        lastWaccError = waccReportRes;
      }
    }

    if (waccReportRes?.ok && waccReportRes.data) {
      const parsed = parseMeroShareWaccDetailsResponse(waccReportRes.data);
      if (parsed.success && Array.isArray(parsed.records) && parsed.records.length > 0) {
        parsed.records.forEach(rec => {
          if (rec.normalizedSymbol && rec.waccRate > 0) {
            waccResultMap[rec.normalizedSymbol] = {
              wacc: Number(rec.waccRate.toFixed(2)),
              waccRate: rec.waccRate,
              source: 'CDSC_WACC',
              waccCalculatedQuantity: rec.waccCalculatedQuantity,
              totalCostOfCapital: rec.totalCostOfCapital,
              lastModifiedDate: rec.lastModifiedDate,
              isCostMismatch: rec.isCostMismatch,
              costMismatchNote: rec.costMismatchNote,
              holdingDays: 0,
              holdingType: 'UNVERIFIED'
            };
          }
        });
      }
    }
  } catch (err) {
    console.warn('[MeroShare WACC Sync] /myPurchase/waccReport/ query warning:', err.message);
    lastWaccError = err;
  }

  // Step 2b: Fallback to CDSC My Holding endpoint if waccReport had no records
  if (Object.keys(waccResultMap).length === 0) {
    if (onProgress) onProgress({ status: 'my_holding', current: 0, total: holdings.length, msg: 'Checking declared MeroShare holdings...' });
    try {
      await clearCdscCookies();
      let holdingRes = null;

      // Try View endpoint with both Bearer and raw token
      for (const tok of tokenVariants) {
        holdingRes = await cdscRequest({
          url: `${MEROSHARE_VIEW_BASE}/myHolding/`,
          method: 'POST',
          headers: { 'Authorization': tok },
          data: {
            sortBy: 'script',
            demat: [dematId],
            clientCode: dpCode,
            page: 1,
            size: 500,
            sortAsc: true
          }
        });
        if (holdingRes?.ok) break;
      }

      // Fallback to legacy endpoint if View endpoint failed
      if (!holdingRes?.ok) {
        for (const tok of tokenVariants) {
          holdingRes = await cdscRequest({
            url: `${MEROSHARE_BASE}/myHolding/`,
            method: 'POST',
            headers: { 'Authorization': tok },
            data: {
              sortBy: 'scrip',
              demat: [dematId],
              clientCode: dpCode,
              page: 1,
              size: 500,
              sortAsc: true
            }
          });
          if (holdingRes?.ok) break;
        }
      }

      const hList = holdingRes?.ok ? (
        holdingRes.data?.meroShareViewArray ||
        holdingRes.data?.meroShareMyHolding ||
        holdingRes.data?.holdingViewArray ||
        holdingRes.data?.object ||
        holdingRes.data?.data ||
        (Array.isArray(holdingRes.data) ? holdingRes.data : [])
      ) : [];

      if (Array.isArray(hList) && hList.length > 0) {
        hList.forEach(item => {
          const sym = normalizeScripSymbol(item.scrip || item.script || item.symbol || item.scripName || '');
          const rate = Number(item.averageBuyRate || item.wacc || item.waccRate || item.userPrice || item.rate || item.purchasePrice || item.costPrice || item.buyPrice || item.price || 0);
          const waccQty = Number(item.totalQuantity || item.waccCalculatedQuantity || item.calculatedQuantity || item.quantity || item.units || item.kitta || 0);
          const totalCost = Number(item.totalCost || item.totalCostOfCapital || item.totalAmount || (rate * (waccQty || 1)));
          const modDate = item.lastModifiedDate || item.lastModificationDate || item.modifiedDate || '';

          if (sym && rate > 0) {
            waccResultMap[sym] = {
              wacc: Number(rate.toFixed(2)),
              waccRate: rate,
              source: 'CDSC_WACC',
              waccCalculatedQuantity: waccQty,
              totalCostOfCapital: totalCost,
              lastModifiedDate: modDate,
              holdingDays: Number(item.holdingDays || item.days || 0),
              holdingType: item.holdingType || (Number(item.holdingDays || 0) >= 365 ? 'LONG_TERM' : 'SHORT_TERM')
            };
          }
        });
      }
    } catch (err) {
      console.warn('[MeroShare WACC Sync] myHolding search warning:', err.message);
    }
  }

  // Helper to identify debentures or mutual funds
  const sIsDebentureOrFund = (s) => {
    if (/D(8[0-9]|9[0-9]|[0-9]{2})$/.test(s) || s.includes('DEB') || s.includes('BOND')) return true;
    if (s.endsWith('PF') || s.endsWith('MF') || s.endsWith('SEF') || s.endsWith('MMF') || s.endsWith('BF') || s.endsWith('F3') || s.endsWith('F2')) return true;
    return false;
  };

  // Step 3: Identify scrips needing transaction-level purchase source query
  const pendingScrips = (holdings || []).filter(h => {
    const rawSym = String(h.symbol || h.scrip || '');
    const sym = normalizeScripSymbol(rawSym);
    if (!sym) return false;
    if (waccResultMap[sym] || waccResultMap[rawSym.toUpperCase().trim()]) return false;
    if (sIsDebentureOrFund(sym)) return false;
    return true;
  });

  // Step 4: Throttled serial query for pending scrips
  for (let i = 0; i < pendingScrips.length; i++) {
    const scripItem = pendingScrips[i];
    const scrip = String(scripItem.symbol || scripItem.scrip || '').toUpperCase().trim();
    if (!scrip) continue;

    if (onProgress) {
      onProgress({
        status: 'purchase_source',
        current: i + 1,
        total: pendingScrips.length,
        scrip,
        msg: `Searching purchase source for ${scrip} (${i + 1}/${pendingScrips.length})...`
      });
    }

    try {
      await clearCdscCookies();
      let psRes = null;

      // Try with Bearer token on primary endpoint
      psRes = await cdscRequest({
        url: `${MEROSHARE_BASE}/purchaseSource/search/`,
        method: 'POST',
        headers: { 'Authorization': `Bearer ${rawToken}` },
        data: { scrip, demat: dematId, clientCode: dpCode }
      });

      // Retry with raw token if 401
      if (!psRes?.ok) {
        psRes = await cdscRequest({
          url: `${MEROSHARE_BASE}/purchaseSource/search/`,
          method: 'POST',
          headers: { 'Authorization': rawToken },
          data: { scrip, demat: dematId, clientCode: dpCode }
        });
      }

      // Retry with array demat if needed
      if (!psRes?.ok) {
        psRes = await cdscRequest({
          url: `${MEROSHARE_BASE}/purchaseSource/search/`,
          method: 'POST',
          headers: { 'Authorization': `Bearer ${rawToken}` },
          data: { scrip, demat: [dematId], clientCode: dpCode }
        });
      }

      // Retry with View endpoint if needed
      if (!psRes?.ok) {
        psRes = await cdscRequest({
          url: `${MEROSHARE_VIEW_BASE}/purchaseSource/search/`,
          method: 'POST',
          headers: { 'Authorization': `Bearer ${rawToken}` },
          data: { scrip, demat: dematId, clientCode: dpCode }
        });
      }

      const txns = psRes?.ok ? (
        psRes.data?.purchaseSourceViewArray ||
        psRes.data?.purchaseSourceList ||
        psRes.data?.data ||
        psRes.data?.object ||
        psRes.data?.purchaseSources ||
        (Array.isArray(psRes.data) ? psRes.data : [])
      ) : [];

      if (Array.isArray(txns) && txns.length > 0) {
        let totalVal = 0;
        let totalQty = 0;
        let isAllIpo = true;

        txns.forEach(txn => {
          const qty = Number(txn.quantity || txn.units || txn.kitta || txn.balance || 0);
          const rate = Number(txn.userPrice || txn.effectiveRate || txn.rate || txn.purchasePrice || txn.price || txn.costPrice || txn.buyPrice || txn.transPrice || txn.adjustedPrice || 0);
          const pType = String(txn.purchaseType || txn.transactionType || txn.remark || '').toUpperCase();
          if (pType && !pType.includes('IPO') && !pType.includes('PRIMARY')) {
            isAllIpo = false;
          }
          if (qty > 0 && rate > 0) {
            totalVal += (qty * rate);
            totalQty += qty;
          }
        });

        if (totalQty > 0) {
          const calculatedWacc = Number((totalVal / totalQty).toFixed(2));
          waccResultMap[scrip] = {
            wacc: calculatedWacc,
            source: isAllIpo && calculatedWacc === 100 ? 'IPO_ALLOTMENT' : 'CDSC_PURCHASE_SOURCE_UNCONFIRMED',
            transactionCount: txns.length
          };
        }
      }
    } catch (err) {
      console.warn(`[MeroShare WACC Sync] Purchase source error for ${scrip}:`, err.message);
    }

    // MANDATORY Anti-Firewall Jitter Delay (1,200ms - 1,600ms) between scrip calls
    if (i < pendingScrips.length - 1) {
      const jitterDelay = 1200 + Math.floor(Math.random() * 400);
      await new Promise(r => setTimeout(r, jitterDelay));
    }
  }

  const matchedCount = Object.keys(waccResultMap).length;
  let declaredCount = 0;
  let purchaseSourceCount = 0;
  Object.values(waccResultMap).forEach(v => {
    if (v.source === 'CDSC_WACC' || v.source === 'CDSC_MY_HOLDING_DECLARED') declaredCount++;
    else purchaseSourceCount++;
  });

  if (onProgress) {
    onProgress({
      status: 'complete',
      current: pendingScrips.length,
      total: pendingScrips.length,
      msg: `Completed! Matched ${matchedCount} authentic WACC records (${declaredCount} declared, ${purchaseSourceCount} purchase source).`
    });
  }

  if (matchedCount === 0 && lastWaccError && lastWaccError.status && lastWaccError.status !== 200) {
    const errorMsg = lastWaccError.text || lastWaccError.data?.message || lastWaccError.message || `CDSC returned status ${lastWaccError.status}`;
    return {
      success: false,
      error: errorMsg,
      status: lastWaccError.status,
      data: {}
    };
  }

  return {
    success: true,
    data: waccResultMap,
    matchedCount,
    declaredCount,
    purchaseSourceCount,
    messageEn: `Extracted ${matchedCount} authentic WACC rates from CDSC MeroShare (${declaredCount} confirmed, ${purchaseSourceCount} from purchase transactions).`
  };
}

// ─── Pre-flight C-ASBA Validation & Session Retry Mutex (Argon P8-01 / Patch 7) ───

const activeTokenRefreshPromises = new Map(); // profileId -> Promise<newToken>

/**
 * Builds the canonical CDSC createApplicantModel JSON payload from validated inputs.
 * Keeps `demat` as the full 16-digit BOID and `boid` as the 8-digit client ID.
 */
export function buildCasbaApplyPayload({
  companyShareId,
  bankId,
  customer = {},
  appliedKitta,
  crnNumber,
  transactionPIN,
  boid16,
}) {
  const cleanDemat = String(boid16 || '').replace(/\D/g, '').trim();
  const clientBoid8 = cleanDemat.length >= 8 ? cleanDemat.slice(-8) : cleanDemat;
  return {
    demat: cleanDemat,
    boid: clientBoid8,
    accountNumber: String(customer.accountNumber || '').trim(),
    customerId: Number(customer.id),
    accountBranchId: Number(customer.accountBranchId || customer.branchId || 1),
    accountTypeId: Number(customer.accountTypeId || 1),
    appliedKitta: String(Number(appliedKitta)),
    crnNumber: String(crnNumber || '').trim(),
    transactionPIN: String(transactionPIN || '').trim(),
    companyShareId: Number(companyShareId),
    bankId: Number(bankId),
  };
}

/**
 * Pre-flight C-ASBA Safety Validator:
 * Prevents failed bank requests or bank C-ASBA rejection penalties by verifying
 * BOID (16 digits starting with 130), DP ID, CRN, Bank Account, Kitta lot multiples, and 4-digit PIN.
 */
export function validateCasbaApplicationPayload({
  boid,
  dpId,
  appliedKitta,
  minUnits = 10,
  maxUnits = 10000,
  crnNumber,
  accountNumber,
  bankId,
  customerId,
  branchId,
  transactionPin,
  issueType = 'IPO' // 'IPO' | 'FPO' | 'RIGHT'
}) {
  const errors = [];
  const cleanBoid = String(boid || '').trim();
  const cleanDp = String(dpId || '').trim();
  const cleanCrn = String(crnNumber || '').trim();
  const cleanAcc = String(accountNumber || '').trim();
  const cleanPin = String(transactionPin || '').trim();
  const kitta = Number(appliedKitta || 0);

  // 1. 16-Digit CDSC BOID Check (Must start with 130 + 5-digit DP code + 8-digit client ID)
  if (!/^130\d{13}$/.test(cleanBoid)) {
    errors.push('BOID must be an exact 16-digit CDSC Demat number starting with 130.');
  } else if (cleanDp && cleanDp.length === 5 && cleanBoid.slice(3, 8) !== cleanDp) {
    errors.push(`BOID DP prefix (${cleanBoid.slice(3, 8)}) does not match selected DP ID (${cleanDp}).`);
  }

  // 2. SEBON 10-Kitta Lot Rule (IPO/FPO must be >= 10 and strictly divisible by 10)
  if (!Number.isInteger(kitta) || kitta < minUnits || kitta > maxUnits) {
    errors.push(`Applied kitta (${kitta}) must be an integer between ${minUnits} and ${maxUnits}.`);
  } else if (issueType !== 'RIGHT' && kitta % 10 !== 0) {
    errors.push(`Applied kitta (${kitta}) must be a multiple of 10 under SEBON C-ASBA allotment rules.`);
  }

  // 3. CRN (C-ASBA Registration Number) Validation
  if (!/^[A-Za-z0-9\-/]{6,20}$/.test(cleanCrn)) {
    errors.push('Invalid CRN (C-ASBA Registration Number): must be 6–20 alphanumeric characters issued by your C-ASBA bank.');
  }

  // 4. Bank Account & Branch Metadata Validation
  if (!/^[A-Za-z0-9\-]{8,24}$/.test(cleanAcc)) {
    errors.push('Invalid Bank Account Number: must be 8–24 alphanumeric characters.');
  }
  if (!bankId || !customerId || !branchId) {
    errors.push('Missing C-ASBA Bank / Branch / Customer ID binding from MeroShare bank details.');
  }

  // 5. 4-Digit Numeric MeroShare Transaction PIN
  if (!/^\d{4}$/.test(cleanPin)) {
    errors.push('MeroShare Transaction PIN must be an exact 4-digit number.');
  }

  return {
    isValid: errors.length === 0,
    errors,
    sanitizedPayload: errors.length === 0 ? {
      demat: cleanBoid,
      boid: cleanBoid.slice(-8),
      appliedKitta: String(kitta),
      crnNumber: cleanCrn,
      accountNumber: cleanAcc,
      bankId: String(bankId),
      customerId: String(customerId),
      accountBranchId: String(branchId),
      transactionPin: cleanPin
    } : null
  };
}

/**
 * Executes a MeroShare CDSC API call with automatic, mutex-locked session token renewal on HTTP 401/403
 * and exponential jittered backoff on HTTP 429 rate-limits.
 */
export async function withMeroShareSessionRetry({
  profileId,
  apiCallFn,
  reauthenticateFn,
  getCurrentTokenFn,
  setNewTokenFn,
  maxRetries = 2
}) {
  let attempt = 0;
  while (attempt <= maxRetries) {
    try {
      const currentToken = getCurrentTokenFn(profileId);
      return await apiCallFn(currentToken);
    } catch (err) {
      const status = Number(err?.status || err?.response?.status || 0);

      // Handle expired CDSC Authorization JWT (401 / 403)
      if ((status === 401 || status === 403) && attempt < maxRetries && typeof reauthenticateFn === 'function') {
        if (!activeTokenRefreshPromises.has(profileId)) {
          const refreshPromise = (async () => {
            try {
              const freshToken = await reauthenticateFn(profileId);
              if (freshToken && typeof setNewTokenFn === 'function') {
                setNewTokenFn(profileId, freshToken);
              }
              return freshToken;
            } finally {
              activeTokenRefreshPromises.delete(profileId);
            }
          })();
          activeTokenRefreshPromises.set(profileId, refreshPromise);
        }
        await activeTokenRefreshPromises.get(profileId);
        attempt++;
        continue;
      }

      // Handle CDSC IPO rush rate-limiting (429 / 503) with jittered backoff
      if ((status === 429 || status === 503) && attempt < maxRetries) {
        const backoffMs = (800 * Math.pow(2, attempt)) + Math.floor(Math.random() * 400);
        await new Promise(resolve => setTimeout(resolve, backoffMs));
        attempt++;
        continue;
      }

      throw err;
    }
  }
}

