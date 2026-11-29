// tests/bcPredictorPortfolioAuditRemediation.test.mjs
// TDD verification gate for Predictor, Portfolio & IPO audit remediation (Batches 1-4).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.join(__dirname, '..');

const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── Batch 1: 500-Bar History, NEPSE Index Baseline Fallback & PredictorHub Sync/Fallback ──

test('BATCH1-01: loadLocalNepseIndexHistory returns >= 220 authentic ascending index candles', async () => {
  const mod = await import('../proxy/utils/nepseIndexFallback.mjs');
  assert.equal(typeof mod.loadLocalNepseIndexHistory, 'function');

  const bars = mod.loadLocalNepseIndexHistory({ length: 220 });
  assert.ok(Array.isArray(bars) && bars.length === 220, `Expected 220 index bars, got ${bars?.length}`);
  assert.ok(bars[0].date < bars[bars.length - 1].date, 'Bars must be sorted oldest -> newest');
  assert.ok(bars.every((b) => Number(b.close) > 100), 'Every bar must have positive NEPSE close');
});

test('BATCH1-02: predictIndexDirection produces valid prediction & track record using local NEPSE fallback', async () => {
  const { loadLocalNepseIndexHistory } = await import('../proxy/utils/nepseIndexFallback.mjs');
  const { predictIndexDirection } = await import('../proxy/quant/predictorEngine.mjs');

  const bars = loadLocalNepseIndexHistory({ length: 220 });
  const result = await predictIndexDirection({
    memoryHistory: bars,
    memoryCloses: bars.map((b) => b.close),
    memorySummary: { advances: 140, declines: 80, totalTurnover: 4500000000 },
  });

  assert.equal(result.success, true);
  assert.ok(result.prediction && ['up', 'down', 'consolidate'].includes(result.prediction.direction));
  assert.ok(result.trackRecord && result.trackRecord.evaluatedCount > 0, 'Track record must evaluate >= 1 session');
});

test('BATCH1-03: proxy/server.mjs does not cap SQLite getSymbolHistoryFromDb at 30 bars and wires NEPSE baseline fallback', () => {
  const serverSrc = readSrc('proxy/server.mjs');
  assert.equal(
    serverSrc.includes('getSymbolHistoryFromDb(rawSymbol, Math.min(length, 30))'),
    false,
    'SQLite price history must not be hardcoded to Math.min(length, 30)'
  );
  assert.ok(
    serverSrc.includes('loadLocalNepseIndexHistory'),
    'proxy/server.mjs must invoke loadLocalNepseIndexHistory when live index history endpoints fail'
  );
});

test('BATCH1-04: PredictorHub.jsx falls back when /api/predict/nepse returns 200 with prediction:null and fetches predict feeds concurrently', () => {
  const hubSrc = readSrc('src/components/PredictorHub.jsx');
  assert.ok(
    hubSrc.includes('gotServerPrediction') || hubSrc.includes('!json?.prediction'),
    'PredictorHub must trigger deterministic fallback even when HTTP 200 has prediction:null'
  );
  assert.ok(
    hubSrc.includes('Promise.all(') && hubSrc.includes('/api/predict/nepse') && hubSrc.includes('/api/predict/stocks'),
    'PredictorHub fetchPredictionData must dispatch /api/predict/* requests in parallel'
  );
});

// ── Batch 2: Stock Screener Presets & Historical Date Support ───────────────────────────────

test('BATCH2-01: scoreAllStocks differentiates scores/signals across STRATEGY_PRESETS and respects targetDate cutoff', async () => {
  const { scoreAllStocks } = await import('../proxy/quant/predictorEngine.mjs');

  // Stock A: strong momentum/tech, weak broker concentration
  // Stock B: neutral tech, strong institutional broker accumulation
  const sampleStocks = [
    {
      symbol: 'NABIL',
      sector: 'Commercial Banks',
      ltp: 557,
      pChange: 4.5,
      volume: 120000,
      turnover: 66840000,
      volumeSurgeRatio: 2.3,
      rsi: 62,
      pe: 12,
      eps: 22,
      ema50: 520,
      bcr3BuyPct: 22,
      bcr3SellPct: 20,
      adSignal: 'Neutral',
    },
    {
      symbol: 'CHCL',
      sector: 'Hydropower',
      ltp: 331,
      pChange: 0.4,
      volume: 55000,
      turnover: 18205000,
      volumeSurgeRatio: 1.05,
      rsi: 54,
      pe: 11,
      eps: 26,
      ema50: 315,
      bcr3BuyPct: 52,
      bcr3SellPct: 16,
      nbar: 1.45,
      adSignal: 'Accumulation',
    },
  ];

  const base = await scoreAllStocks(sampleStocks, { preset: 'PRESET_A_BASELINE' });
  const mom = await scoreAllStocks(sampleStocks, { preset: 'PRESET_C_MOMENTUM_TREND' });
  const flow = await scoreAllStocks(sampleStocks, { preset: 'PRESET_B_FLOW_HEAVY' });
  const val = await scoreAllStocks(sampleStocks, { preset: 'PRESET_D_CONSERVATIVE_VALUE', targetDate: '2026-11-26' });

  const scoreDiffers =
    base.some((s, i) => s.composite_score !== mom.find((m) => m.symbol === s.symbol)?.composite_score) ||
    flow.some((s) => s.composite_score !== mom.find((m) => m.symbol === s.symbol)?.composite_score) ||
    val.some((s) => s.composite_score !== base.find((b) => b.symbol === s.symbol)?.composite_score);

  assert.ok(scoreDiffers, 'Switching presets must yield distinct composite scores across stocks');
  assert.equal(mom[0].activePreset, 'PRESET_C_MOMENTUM_TREND');
  assert.equal(val[0].score_date, '2026-11-26');
});

test('BATCH2-02: server.mjs /api/predict/stocks parses req.query.preset & req.query.date and featureEngine supports targetDate cutoff', () => {
  const serverSrc = readSrc('proxy/server.mjs');
  const featSrc = readSrc('proxy/quant/featureEngine.mjs');
  const hubSrc = readSrc('src/components/PredictorHub.jsx');

  assert.ok(serverSrc.includes('req.query.preset'), '/api/predict/stocks must pass req.query.preset to scoreAllStocks');
  assert.ok(serverSrc.includes('getHistoricalStocksSnapshot'), 'Server should share getHistoricalStocksSnapshot helper across today-prices & predict/stocks');
  assert.ok(featSrc.includes('trade_date <= ?'), 'computeStockFeatures must clamp SQLite queries to targetDate when provided');
  assert.ok(hubSrc.includes('selectedSessionDate') && hubSrc.includes('fetchAvailableTradingDates'), 'PredictorHub must expose historical trading-date switcher');
});

// ── Batch 3: MeroShare Unauthenticated 403 Fix, Persistent News Cache & Guide Modal UX ─────────

test('BATCH3-01: POST /api/meroshare/ipos checks missing auth before primeSession & IPOList avoids password-less POST', () => {
  const serverSrc = readSrc('proxy/server.mjs');
  const ipoListSrc = readSrc('src/components/IPOList.jsx');

  const routeStart = serverSrc.indexOf("app.post('/api/meroshare/ipos'");
  const routeSlice = serverSrc.slice(routeStart, routeStart + 1600);
  const authCheckIdx = routeSlice.indexOf('getLiveIpoListings');
  const primeIdx = routeSlice.indexOf('primeSession(');
  assert.ok(authCheckIdx > 0 && (primeIdx === -1 || authCheckIdx < primeIdx), 'Unauthenticated getLiveIpoListings fallback must execute BEFORE primeSession()');
  assert.ok(ipoListSrc.includes('local[0]?.password'), 'IPOList must check password availability before POST /api/meroshare/ipos');
});

test('BATCH3-02: newsCache persists/hydrates disk snapshot when scraped and Guide Modal handles Escape + backdrop close', () => {
  const newsSrc = readSrc('proxy/quant/newsCache.mjs');
  const modalSrc = readSrc('src/components/InvestorDecisionGuideModal.jsx');

  assert.ok(newsSrc.includes('last_known_news.json'), 'newsCache should hydrate/persist real scraped news to proxy/data/last_known_news.json');
  assert.ok(modalSrc.includes("e.key === 'Escape'") && modalSrc.includes('e.target === e.currentTarget'), 'InvestorDecisionGuideModal must dismiss on Escape and backdrop click');
});

// ── Batch 4: EntryExitAnalyzer onFetchMore & Portfolio Valuation Date Replay ───────────────────

test('BATCH4-01: EntryExitAnalyzer wires onFetchMore to StockCandlestickChart and Portfolio supports valuationDate selector', () => {
  const analyzerSrc = readSrc('src/components/EntryExitAnalyzer.tsx');
  const portfolioSrc = readSrc('src/components/Portfolio.jsx');

  assert.ok(analyzerSrc.includes('onFetchMore='), 'EntryExitAnalyzer must pass onFetchMore prop to StockCandlestickChart');
  assert.ok(
    portfolioSrc.includes('valuationDate') && portfolioSrc.includes('/api/today-prices?date='),
    'Portfolio must support optional historical valuationDate replay via /api/today-prices?date=...'
  );
});

// ── Batch 5: Offline / Blocked News Reader Graceful Fallback (Zero HTTP 500) ───────────────────

test('BATCH5-01: GET /api/news/read degrades to HTTP 200 offline/blocked fallback with cachedMeta instead of HTTP 500', () => {
  const serverSrc = readSrc('proxy/server.mjs');
  const routeStart = serverSrc.indexOf("app.get(['/api/news/read', '/api/news/article']");
  assert.ok(routeStart > 0, '/api/news/read route must exist in proxy/server.mjs');
  const routeEnd = serverSrc.indexOf("app.get(['/api/forex/rates'", routeStart);
  assert.ok(routeEnd > routeStart, '/api/news/read route boundary must be locatable');

  const routeSlice = serverSrc.slice(routeStart, routeEnd);
  assert.equal(
    routeSlice.includes('res.status(500)'),
    false,
    '/api/news/read catch block must NOT return HTTP 500 when upstream news portal blocks or is offline'
  );
  assert.ok(
    routeSlice.includes('res.status(200).json') && routeSlice.includes('offline: true') && routeSlice.includes('getNewsCache('),
    '/api/news/read catch block must return HTTP 200 with offline: true and cached metadata lookup from getNewsCache'
  );
});

// ── Batch 6: EntryExitAnalyzer Non-Blocking Secondary Enrichment (Stuck-Spinner Prevention) ─

test('BATCH6-01: EntryExitAnalyzer bounds secondary dividend/broker/fundamental promises with raceWithTimeout', () => {
  const analyzerSrc = readSrc('src/components/EntryExitAnalyzer.tsx');
  assert.ok(
    analyzerSrc.includes('raceWithTimeout'),
    'EntryExitAnalyzer must define and use raceWithTimeout around secondary metadata fetches so slow upstream scrapers/5MB payloads never hang the primary loading spinner'
  );
  const analyzeStart = analyzerSrc.indexOf('const analyze = useCallback');
  const analyzeSlice = analyzerSrc.slice(analyzeStart, analyzeStart + 4500);
  assert.ok(
    analyzeSlice.includes('raceWithTimeout(divPromise') &&
      analyzeSlice.includes('raceWithTimeout(brokerPromise') &&
      analyzeSlice.includes('raceWithTimeout(fundPromise'),
    'analyze() must apply bounded timeout races to divPromise, brokerPromise, and fundPromise'
  );
});

test('BATCH6-02: /api/diagnostics/:symbol avoids blocking cold requests on rebuildHotCache or duplicating multi-MB blobs', () => {
  const radarSrc = readSrc('proxy/routes/radarRoutes.js');
  const routeStart = radarSrc.indexOf('router.get("/diagnostics/:symbol"');
  const routeEnd = radarSrc.indexOf('router.get(["/health/ledger-status"', routeStart);
  assert.ok(routeStart > 0 && routeEnd > routeStart, '/diagnostics/:symbol route must exist');
  const routeSlice = radarSrc.slice(routeStart, routeEnd);

  assert.equal(
    routeSlice.includes('await ensureHotCacheReady()'),
    false,
    '/diagnostics/:symbol must NOT await full-universe ensureHotCacheReady() before serving single-symbol SQLite diagnostics'
  );
  assert.ok(
    routeSlice.includes('includeAllTimeframes'),
    '/diagnostics/:symbol must only compute/serialize redundant allTimeframes blobs when explicitly requested via includeAllTimeframes'
  );

  const serverSrc = readSrc('proxy/server.mjs');
  const enrichStart = serverSrc.indexOf('function enrichWithMicrostructure');
  const enrichSlice = serverSrc.slice(enrichStart, enrichStart + 3600);
  assert.equal(
    enrichSlice.includes('microstructure30d: diag30 || diag'),
    false,
    'enrichWithMicrostructure must store compact scalar summary in microstructure30d rather than duplicating the full multi-MB diag30 payload'
  );
});

test('BATCH6-03: /api/floorsheet/:symbol and warmupDataGuard short-circuit market index symbols cleanly without HTTP 503', () => {
  const serverSrc = readSrc('proxy/server.mjs');
  const routeStart = serverSrc.indexOf("app.get(['/api/floorsheet', '/api/floorsheet/:symbol']");
  assert.ok(routeStart > 0, '/api/floorsheet/:symbol route must exist');
  const routeSlice = serverSrc.slice(routeStart, routeStart + 1200);
  assert.ok(
    routeSlice.includes('isMarketIndexSymbol('),
    '/api/floorsheet/:symbol must check isMarketIndexSymbol(req.params.symbol) early to return clean JSON instead of 503 for indices like SENSITIVE INDEX'
  );
  const guardStart = serverSrc.indexOf('export function warmupDataGuard');
  const guardSlice = serverSrc.slice(guardStart, guardStart + 900);
  assert.ok(
    guardSlice.includes('isMarketIndexSymbol('),
    'warmupDataGuard must allow index-symbol /api/floorsheet requests through so they return clean JSON instead of 503 WARMING_UP'
  );
});

test('BATCH6-04: Portfolio.jsx guards AI engine & API key localStorage.setItem writes against QuotaExceededError', () => {
  const portfolioSrc = readSrc('src/components/Portfolio.jsx');
  const keys = [
    'nepse_hub_preferred_ai_engine',
    'nepse_hub_glm_api_key',
    'nepse_hub_gemini_api_key',
    'nepse_hub_groq_api_key',
  ];
  for (const k of keys) {
    const lineMatch = portfolioSrc.split(/\r?\n/).find((l) => l.includes(`localStorage.setItem('${k}'`));
    assert.ok(lineMatch, `Expected localStorage.setItem for ${k} in Portfolio.jsx`);
    assert.ok(lineMatch.includes('try {') && lineMatch.includes('catch'), `localStorage.setItem('${k}') must be wrapped in try/catch to avoid QuotaExceededError`);
  }
});
