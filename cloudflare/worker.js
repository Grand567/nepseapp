/**
 * Drabyashree NEPSE - Cloudflare Edge CDN & Reverse Proxy Worker
 * 
 * Target Origin: https://drabyashree-nepse-hub.onrender.com
 * 
 * Architecture & Features:
 *  1. Zero Render Bandwidth: Edge caches market data globally (including Kathmandu KTM node).
 *  2. 100% Free Forever: Cloudflare gives unlimited outbound bandwidth & 100,000 req/day for free.
 *  3. Dynamic NEPSE Market Schedule:
 *     - Intraday Market Hours (Mon-Fri 11:00 AM – 3:00 PM NPT): 3-5 seconds cache.
 *     - Off-Market Hours, Nights, Weekends, Holidays: 1 hour – 24 hours edge cache.
 *     - Authenticated Routes (/portfolio, /meroshare, /admin): strictly NO-STORE (zero caching).
 *  4. Cold-Start Shield (Stale-While-Revalidate / Stale-If-Error):
 *     If Render is asleep (returning 502/503 during cold boot), Cloudflare serves cached data instantly.
 *  5. Sub-1ms CORS Preflight:
 *     Handles HTTP OPTIONS directly at the edge without querying Render.
 */

const DEFAULT_TARGET_ORIGIN = 'https://drabyashree-nepse-hub.onrender.com';

const ALLOWED_ORIGIN_PATTERNS = [
  /^https?:\/\/localhost(:\d+)?$/,
  /^https?:\/\/127\.0\.0\.1(:\d+)?$/,
  /^https:\/\/[a-z0-9-]+\.vercel\.app$/,
  /^https:\/\/[a-z0-9-]+\.firebaseapp\.com$/,
  /^https:\/\/[a-z0-9-]+\.web\.app$/,
  /^capacitor:\/\/localhost$/,
  /^http:\/\/localhost$/
];

function isAllowedOrigin(origin) {
  if (!origin) return false;
  return ALLOWED_ORIGIN_PATTERNS.some(pat => pat.test(origin));
}

function getCorsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const allowOrigin = isAllowedOrigin(origin) ? origin : '*';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS, HEAD',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-api-key, x-openrouter-key, x-glm-key, x-no-compression, x-portfolio-key, x-admin-key, x-cron-secret, x-device-id, x-simulate-tier, If-None-Match, If-Modified-Since, Cache-Control, Pragma, Expires, Bypass-Tunnel-Reminder, X-Requested-With, Accept, Origin',
    'Access-Control-Allow-Credentials': allowOrigin === '*' ? 'false' : 'true',
    'Access-Control-Max-Age': '86400'
  };
}

function getNptTimeInfo(nowMs = Date.now()) {
  const nptOffset = (5 * 60 + 45) * 60 * 1000;
  const npt = new Date(nowMs + nptOffset);
  const day = npt.getUTCDay(); // 0: Sun, 1: Mon, ..., 5: Fri, 6: Sat
  const mins = npt.getUTCHours() * 60 + npt.getUTCMinutes();
  const secs = npt.getUTCSeconds();
  const dateIso = npt.toISOString().slice(0, 10);
  return { day, mins, secs, dateIso };
}

function isNepseTradingHours() {
  const { day, mins } = getNptTimeInfo();
  // Mon to Fri (April 2026 regime): include Pre-Open (10:30) through Odd-Lot close (15:05)
  if (day === 0 || day === 6) return false;
  return mins >= 630 && mins <= 905;
}

function isPostCloseSettlementWindow() {
  const { day, mins } = getNptTimeInfo();
  if (day === 0 || day === 6) return false;
  // Cover full EOD unmasking + GitHub Actions EOD sync (15:35 / 16:20 NPT) + Render deploy through 17:00 NPT
  return mins > 905 && mins <= 1020;
}

function secondsUntilNextPreOpen() {
  const { day, mins, secs } = getNptTimeInfo();
  const isWeekday = day >= 1 && day <= 5;
  if (isWeekday && mins < 630) {
    return Math.max(5, (630 - mins) * 60 - secs);
  }
  let daysAhead = 1;
  while (((day + daysAhead) % 7) === 0 || ((day + daysAhead) % 7) === 6) {
    daysAhead++;
  }
  const secsLeftToday = (24 * 60 - mins) * 60 - secs;
  return Math.max(5, secsLeftToday + (daysAhead - 1) * 86400 + 630 * 60);
}

function isPrivateOrStreamRoute(pathname) {
  return (
    pathname.includes('/portfolio') ||
    pathname.includes('/meroshare') ||
    pathname.includes('/admin') ||
    pathname.includes('/auth') ||
    pathname.includes('/license') ||
    pathname.includes('/signals') ||
    pathname.includes('/radar/dual-tier') ||
    pathname.includes('/swing/dual-tier') ||
    pathname.includes('/telegram') ||
    pathname.includes('/notifications') ||
    pathname.includes('/stream') ||
    pathname.includes('/sync')
  );
}

function isHealthOrPingRoute(pathname) {
  return (
    pathname === '/health' ||
    pathname === '/api/health' ||
    pathname === '/ping' ||
    pathname === '/api/ping'
  );
}

function buildOriginHeaders(request, url, targetOrigin, isPrivate) {
  const originHeaders = new Headers();
  const forwardAllowlist = [
    'accept',
    'accept-encoding',
    'accept-language',
    'cache-control',
    'pragma',
    'content-type',
    'if-none-match',
    'if-modified-since',
    'authorization',
    'x-api-key',
    'x-openrouter-key',
    'x-glm-key',
    'x-no-compression',
    'x-portfolio-key',
    'x-admin-key',
    'x-cron-secret',
    'x-device-id',
    'x-simulate-tier',
    'origin',
    'referer',
  ];
  if (isPrivate) {
    forwardAllowlist.push('cookie');
  }
  for (const h of forwardAllowlist) {
    const val = request.headers.get(h);
    if (val) originHeaders.set(h, val);
  }
  originHeaders.set(
    'User-Agent',
    request.headers.get('User-Agent') || 'Mozilla/5.0 (compatible; DrabyashreeNepseCDN/1.0)'
  );
  originHeaders.set('Host', new URL(targetOrigin).hostname);
  originHeaders.set('X-Forwarded-Host', url.hostname);
  originHeaders.set('X-Forwarded-Proto', url.protocol.replace(':', ''));
  const clientIp = request.headers.get('cf-connecting-ip') || request.headers.get('x-real-ip') || '';
  if (clientIp) {
    originHeaders.set('X-Forwarded-For', clientIp);
  }
  return originHeaders;
}

function prepareCacheHeaders(sourceHeaders, ttlSeconds) {
  const h = new Headers(sourceHeaders);
  // Strip Vary/Set-Cookie/Pragma/Expires from edge cache entries so Express cors() Vary: Origin never splits or breaks staleKey lookups
  h.delete('Vary');
  h.delete('Set-Cookie');
  h.delete('Pragma');
  h.delete('Expires');
  h.set('Cache-Control', `public, max-age=${ttlSeconds}, s-maxage=${ttlSeconds}`);
  return h;
}

function applyClientResponseHeaders(headers, request, corsHeaders) {
  Object.entries(corsHeaders).forEach(([k, v]) => headers.set(k, v));
  if (isAllowedOrigin(request.headers.get('Origin') || '')) {
    headers.set('Vary', 'Origin');
  }
  return headers;
}

function isLiveSingleSessionRequest(url) {
  const pathname = url.pathname;
  const sp = url.searchParams;
  const daysRaw = String(sp.get('days') || '').trim().toLowerCase();
  const tfRaw = String(sp.get('timeframe') || sp.get('tf') || '').trim().toUpperCase();
  const dateRaw = String(sp.get('date') || '').trim();
  const fromDateRaw = String(sp.get('fromDate') || '').trim();
  const toDateRaw = String(sp.get('toDate') || '').trim();

  if (fromDateRaw || toDateRaw) return false;
  if (daysRaw && daysRaw !== '1') return false;
  if (tfRaw && tfRaw !== '1D') return false;

  // Match today's date in NPT if a specific date was passed
  if (dateRaw) {
    const now = new Date();
    const nptOffset = (5 * 60 + 45) * 60 * 1000;
    const todayIso = new Date(now.getTime() + nptOffset).toISOString().slice(0, 10);
    if (dateRaw !== todayIso) return false;
  }

  return (
    pathname.includes('/floorsheet') ||
    pathname.includes('/broker-analysis') ||
    pathname.includes('/smart-money') ||
    pathname.includes('/diagnostics') ||
    pathname.includes('/market-depth')
  );
}

function isExplicitBypassRequest(url, request) {
  const sp = url.searchParams;
  const reqCc = String(request.headers.get('Cache-Control') || '').toLowerCase();
  return (
    sp.get('refresh') === 'true' ||
    sp.has('sinceContractId') ||
    sp.has('afterContractNo') ||
    reqCc.includes('no-cache') ||
    reqCc.includes('no-store')
  );
}

export function getCacheTtlSeconds(url, request) {
  const pathname = url.pathname;

  // 1. Authenticated, user-private, SSE stream, or explicit refresh routes: NEVER CACHE
  if (isPrivateOrStreamRoute(pathname) || isExplicitBypassRequest(url, request)) {
    return 0;
  }

  const isLive = isNepseTradingHours();
  const isSettlement = isPostCloseSettlementWindow();
  const maxOffHoursTtl = isLive ? Infinity : secondsUntilNextPreOpen();
  const nowNpt = new Date(Date.now() + (5 * 60 + 45) * 60 * 1000);
  const todayIso = nowNpt.toISOString().slice(0, 10);
  const dateParam = String(url.searchParams.get('date') || '').trim();
  const toParam = String(url.searchParams.get('toDate') || '').trim();
  const isExplicitPastDate = Boolean((dateParam && dateParam < todayIso) || (toParam && toParam < todayIso));

  // 1b. Market status: strictly no-store during live/settlement windows (zero edge/browser cache)
  if (pathname.includes('/market-status') || pathname.includes('/market/status')) {
    return (isLive || isSettlement) ? 0 : Math.min(300, maxOffHoursTtl);
  }

  // 2. High-frequency live quotes, order book depth, intraday ticks, live-today ledger & radar
  if (
    pathname.includes('/live-market') ||
    pathname.includes('/market/live') ||
    pathname.includes('/market-summary') ||
    pathname.includes('/market/summary') ||
    pathname.includes('/today-prices') ||
    pathname.includes('/live-index') ||
    pathname.includes('/intraday-graph') ||
    pathname.includes('/market-depth') ||
    pathname.includes('/ledger/live-today') ||
    pathname.includes('/today/') ||
    pathname.includes('/radar/') ||
    /^\/api\/securities\/[^/]+\/price$/i.test(pathname) ||
    isLiveSingleSessionRequest(url)
  ) {
    if (isLive) return 3;
    if (isSettlement) return 10;
    return Math.min(300, maxOffHoursTtl);
  }

  // 3. Multi-day / historical ledgers, dividends, macro & news
  if (
    pathname.includes('/history') ||
    pathname.includes('/ledger') ||
    pathname.includes('/dividends') ||
    pathname.includes('/broker') ||
    pathname.includes('/smart-money') ||
    pathname.includes('/macro') ||
    pathname.includes('/news') ||
    pathname.includes('/seasonality')
  ) {
    if (isSettlement) return 60;
    // Only cache for 24h when querying immutable past dates or static reference calendars
    if (isExplicitPastDate || pathname.includes('/dividends') || pathname.includes('/seasonality')) {
      return isLive ? 300 : Math.min(86400, maxOffHoursTtl);
    }
    return isLive ? 120 : Math.min(300, maxOffHoursTtl);
  }

  // 4. Health checks & ping
  if (isHealthOrPingRoute(pathname)) {
    return 10;
  }

  return isLive ? 10 : (isSettlement ? 20 : Math.min(300, maxOffHoursTtl));
}

function buildStaleBackupKey(url) {
  const cleanSearch = new URLSearchParams(url.searchParams);
  cleanSearch.delete('refresh');
  const qs = cleanSearch.toString();
  return new Request(`https://${url.hostname}/__stale_cache${url.pathname}${qs ? `?${qs}` : ''}`, {
    method: 'GET'
  });
}

function isStaleFallbackFresh(url, cachedAtRaw, nowMs = Date.now()) {
  const { day: nowDay, mins: nowMins, dateIso: todayNptIso } = getNptTimeInfo(nowMs);
  const dateParam = String(url.searchParams.get('date') || '').trim();
  const isHistoricalRoute = Boolean(
    (dateParam && dateParam < todayNptIso) ||
    url.searchParams.has('fromDate') ||
    url.searchParams.has('toDate') ||
    url.pathname.includes('/history') ||
    url.pathname.includes('/dividends') ||
    url.pathname.includes('/seasonality') ||
    url.pathname.includes('/holidays')
  );
  if (isHistoricalRoute || !cachedAtRaw) return true;

  const cachedMs = Date.parse(cachedAtRaw);
  if (!Number.isFinite(cachedMs)) return true;

  const { mins: cachedMins, dateIso: cachedNptIso } = getNptTimeInfo(cachedMs);
  if (cachedNptIso !== todayNptIso) return false;

  const isTradingWeekday = nowDay >= 1 && nowDay <= 5;
  if (isTradingWeekday) {
    // Reject pre-open cache (before 10:30 NPT) once today's session has opened: it holds yesterday's close
    if (nowMins >= 630 && cachedMins < 630) return false;
    // Reject midday/pre-close cache once today's EOD settlement window (15:30+ NPT) begins
    if (nowMins >= 930 && cachedMins < 900) return false;
    // Reject >30m old live-session stale fallback
    if (nowMins >= 630 && nowMins <= 905 && (nowMs - cachedMs > 30 * 60 * 1000)) return false;
  }

  if ((url.pathname.includes('/market-status') || url.pathname.includes('/market/status')) && (nowMs - cachedMs > 15 * 60 * 1000)) {
    return false;
  }

  return true;
}

export { isHealthOrPingRoute, buildOriginHeaders, prepareCacheHeaders, applyClientResponseHeaders, isStaleFallbackFresh };

export function isScheduledTelegramTickWindow(nowMs = Date.now()) {
  const { day, mins } = getNptTimeInfo(nowMs);
  // Daily evening news digest (8:00 PM - 8:15 PM NPT)
  if (mins >= 1200 && mins < 1215) return true;
  // Trading weekdays (Mon-Fri): 10:30-10:55 AM, 12:00-12:10 PM, 2:00-2:10 PM NPT
  if (day === 0 || day === 6) return false;
  return (
    (mins >= 630 && mins < 655) ||
    (mins >= 720 && mins < 730) ||
    (mins >= 840 && mins < 850)
  );
}

/**
 * Exact-timing EOD workflow_dispatch windows (Mon-Fri NPT) for 10-minute Cloudflare Cron.
 * Bypasses GitHub Actions `schedule:` queue delays (which can slip 12-18 hours).
 * Fires once per window at 15:15-15:24, 15:45-15:54, and 16:30-16:39 NPT.
 */
export function isScheduledEodDispatchWindow(nowMs = Date.now()) {
  const { day, mins } = getNptTimeInfo(nowMs);
  if (day === 0 || day === 6) return false;
  return (
    (mins >= 915 && mins < 925) ||
    (mins >= 945 && mins < 955) ||
    (mins >= 990 && mins < 1000)
  );
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const corsHeaders = getCorsHeaders(request);
    const targetOrigin = (env?.TARGET_ORIGIN || DEFAULT_TARGET_ORIGIN).replace(/\/$/, '');

    // ── Handle CORS Preflight (OPTIONS) ──
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: applyClientResponseHeaders(new Headers(), request, corsHeaders)
      });
    }

    const isSseStream = url.pathname.includes('/stream');
    const isPrivate = isPrivateOrStreamRoute(url.pathname);
    const isHealthProbe = isHealthOrPingRoute(url.pathname);
    const isDeltaPoll = url.searchParams.has('sinceContractId') || url.searchParams.has('afterContractNo');
    const cacheTtl = getCacheTtlSeconds(url, request);
    const isCacheable = request.method === 'GET' && cacheTtl > 0;
    const allowStaleShield = request.method === 'GET' && !isPrivate && !isDeltaPoll && !isHealthProbe;
    const cache = caches.default;
    const cacheKey = new Request(url.toString(), { method: 'GET' });
    const staleKey = allowStaleShield ? buildStaleBackupKey(url) : null;

    // ── Check Edge Cache ──
    if (isCacheable) {
      const cachedResponse = await cache.match(cacheKey);
      if (cachedResponse) {
        const newHeaders = applyClientResponseHeaders(new Headers(cachedResponse.headers), request, corsHeaders);
        newHeaders.set('X-Edge-Cache', 'HIT');
        newHeaders.set('X-Edge-Node', 'Cloudflare-CDN');
        return new Response(cachedResponse.body, {
          status: cachedResponse.status,
          statusText: cachedResponse.statusText,
          headers: newHeaders
        });
      }
    }

    // ── Build Clean Origin Request ──
    const originUrl = new URL(url.pathname + url.search, targetOrigin);
    const originHeaders = buildOriginHeaders(request, url, targetOrigin, isPrivate);

    const serveStaleFallback = async (reason) => {
      if (staleKey) {
        const staleResp = await cache.match(staleKey);
        if (staleResp) {
          const cachedAtRaw = staleResp.headers.get('X-Data-Cached-At') || staleResp.headers.get('Date');
          if (!isStaleFallbackFresh(url, cachedAtRaw)) {
            return null;
          }
          const staleHeaders = applyClientResponseHeaders(new Headers(staleResp.headers), request, corsHeaders);
          staleHeaders.set('X-Edge-Cache', 'STALE');
          staleHeaders.set('X-Edge-Node', 'Cloudflare-CDN');
          staleHeaders.set('X-Origin-Status', String(reason));
          // Prevent browsers/Vercel from caching emergency stale fallbacks for 24h
          staleHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate');
          return new Response(staleResp.body, {
            status: staleResp.status,
            statusText: staleResp.statusText,
            headers: staleHeaders
          });
        }
      }
      return null;
    };

    let originResponse;
    try {
      const fetchInit = {
        method: request.method,
        headers: originHeaders,
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
        redirect: 'follow'
      };
      // Never apply short request timeout to SSE streams; allow 35s for cold-booting Render origin
      if (!isSseStream) {
        fetchInit.signal = AbortSignal.timeout(35000);
      }
      originResponse = await fetch(originUrl.toString(), fetchInit);
    } catch (err) {
      const stale = await serveStaleFallback(`error:${err?.name || 'timeout'}`);
      if (stale) return stale;
      return new Response(
        JSON.stringify({
          error: 'Backend gateway waking up. Please retry in a few seconds.',
          code: 'RENDER_COLD_START',
          details: err.message
        }),
        {
          status: 503,
          headers: applyClientResponseHeaders(new Headers({
            'Content-Type': 'application/json',
            'Retry-After': '15'
          }), request, corsHeaders)
        }
      );
    }

    // Serve stale shield when origin returns transient 429 challenge or 502/503/504 during cold starts or OOM restarts
    if (originResponse.status === 429 || (originResponse.status >= 502 && originResponse.status <= 504)) {
      const stale = await serveStaleFallback(`http_${originResponse.status}`);
      if (stale) return stale;
    }

    // Prepare client response headers
    const responseHeaders = applyClientResponseHeaders(new Headers(originResponse.headers), request, corsHeaders);
    responseHeaders.set('X-Edge-Cache', isCacheable ? 'MISS' : 'BYPASS');
    responseHeaders.set('X-Edge-Node', 'Cloudflare-CDN');
    responseHeaders.set('X-Data-Cached-At', new Date().toISOString());

    if (originResponse.status === 200) {
      if (isCacheable) {
        const edgeCacheHeaders = prepareCacheHeaders(responseHeaders, cacheTtl);
        responseHeaders.set('Cache-Control', `public, max-age=${cacheTtl}, s-maxage=${cacheTtl}`);
        const cacheClone = originResponse.clone();
        const responseToCache = new Response(cacheClone.body, {
          status: originResponse.status,
          statusText: originResponse.statusText,
          headers: edgeCacheHeaders
        });
        ctx.waitUntil(cache.put(cacheKey, responseToCache));
      } else if (isPrivate || isExplicitBypassRequest(url, request) || cacheTtl === 0) {
        responseHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      }

      // Persist long-lived stale fallback copy for public GET requests (Vary-stripped so staleKey always matches)
      if (staleKey) {
        const staleCacheHeaders = prepareCacheHeaders(responseHeaders, 86400);
        const staleClone = originResponse.clone();
        const staleToCache = new Response(staleClone.body, {
          status: originResponse.status,
          statusText: originResponse.statusText,
          headers: staleCacheHeaders
        });
        ctx.waitUntil(cache.put(staleKey, staleToCache));
      }
    } else if (originResponse.status === 429) {
      responseHeaders.set('X-Origin-Status', 'http_429');
    }

    return new Response(originResponse.body, {
      status: originResponse.status,
      statusText: originResponse.statusText,
      headers: responseHeaders
    });
  },

  /**
   * Cloudflare Cron Trigger (every 10 minutes):
   * Keeps the single primary Render origin awake 24/7 without relying on throttled GitHub Actions crons
   * and without exceeding Render's 750 free instance hours/month (only pings TARGET_ORIGIN).
   */
  async scheduled(event, env, ctx) {
    const targetOrigin = (env && env.TARGET_ORIGIN ? env.TARGET_ORIGIN : DEFAULT_TARGET_ORIGIN).replace(/\/+$/, '');
    const pingUrl = `${targetOrigin}/api/ping`;

    const doPing = async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 25000);
      try {
        const res = await fetch(pingUrl, {
          method: 'GET',
          signal: controller.signal,
          headers: {
            'User-Agent': 'Drabyashree-Cloudflare-KeepAlive/1.0',
            'Cache-Control': 'no-cache'
          }
        });
        console.log(`[Cron Keep-Alive] ${pingUrl} -> HTTP ${res.status} (${event.cron || 'scheduled'})`);
      } catch (err) {
        console.warn(`[Cron Keep-Alive] ${pingUrl} error: ${err?.message || err}`);
      } finally {
        clearTimeout(timeoutId);
      }
    };

    const tasks = [doPing()];

    const cronSecret = env && env.CRON_SECRET ? String(env.CRON_SECRET).trim() : '';
    const scheduledMs = event && event.scheduledTime ? Number(event.scheduledTime) : Date.now();
    if (cronSecret && isScheduledTelegramTickWindow(scheduledMs)) {
      const cronUrl = `${targetOrigin}/api/telegram/cron-tick`;
      const doTelegramTick = async () => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 25000);
        try {
          const res = await fetch(cronUrl, {
            method: 'POST',
            signal: controller.signal,
            headers: {
              'Content-Type': 'application/json',
              'x-cron-secret': cronSecret,
              'User-Agent': 'Drabyashree-Cloudflare-CronTick/1.0'
            },
            body: JSON.stringify({ source: 'cloudflare-cron' })
          });
          console.log(`[Cron Telegram Tick] ${cronUrl} -> HTTP ${res.status}`);
        } catch (err) {
          console.warn(`[Cron Telegram Tick] ${cronUrl} error: ${err?.message || err}`);
        } finally {
          clearTimeout(timeoutId);
        }
      };
      tasks.push(doTelegramTick());
    }

    const ghDispatchToken = env && env.GH_DISPATCH_TOKEN ? String(env.GH_DISPATCH_TOKEN).trim() : '';
    const ghDispatchRepo = (env && env.GH_DISPATCH_REPO ? String(env.GH_DISPATCH_REPO).trim() : 'Grand567/Drabyashree-Nepse-Hub');
    if (ghDispatchToken && isScheduledEodDispatchWindow(scheduledMs)) {
      const dispatchUrl = `https://api.github.com/repos/${ghDispatchRepo}/actions/workflows/eod_sync.yml/dispatches`;
      const doEodDispatch = async () => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000);
        try {
          const res = await fetch(dispatchUrl, {
            method: 'POST',
            signal: controller.signal,
            headers: {
              'Authorization': `Bearer ${ghDispatchToken}`,
              'Accept': 'application/vnd.github+json',
              'Content-Type': 'application/json',
              'X-GitHub-Api-Version': '2022-11-28',
              'User-Agent': 'Drabyashree-Cloudflare-EodDispatch/1.0'
            },
            body: JSON.stringify({ ref: 'main' })
          });
          console.log(`[Cron EOD Dispatch] ${ghDispatchRepo} eod_sync.yml -> HTTP ${res.status}`);
        } catch (err) {
          console.warn(`[Cron EOD Dispatch] ${ghDispatchRepo} error: ${err?.message || err}`);
        } finally {
          clearTimeout(timeoutId);
        }
      };
      tasks.push(doEodDispatch());
    }

    ctx.waitUntil(Promise.allSettled(tasks));
  }
};
