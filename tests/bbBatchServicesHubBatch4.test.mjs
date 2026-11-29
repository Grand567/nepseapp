import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function readSrc(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function extractBlock(source, marker, length = 6000) {
  const idx = source.indexOf(marker);
  assert.ok(idx >= 0, `Could not find marker: ${marker}`);
  return source.slice(idx, idx + length);
}

test('Batch 4.1: MarketDepthService avoids listing identical toDate duplicate alongside Latest Session option', () => {
  const src = readSrc('src/components/services.tsx');
  const block = extractBlock(src, 'export function MarketDepthService(', 40000);
  const selectSlice = extractBlock(block, '<option value="">Latest Session', 1400);

  assert.match(
    selectSlice,
    /dt\s*!==\s*brokerAccumData\?\.toDate/,
    'MarketDepthService date dropdown should omit duplicate toDate option when Latest Session is active'
  );
  assert.match(
    selectSlice,
    /brokerAccumData\?\.toDate/,
    'Latest Session option should display active latest session date context'
  );
});

test('Batch 4.2: NepseAgentDashboard reflects selectedModel live in header badge and footer', () => {
  const src = readSrc('src/components/NepseAgentDashboard.jsx');
  const body = extractBlock(src, 'export default function NepseAgentDashboard(', 10000);

  assert.equal(
    src.includes('>GEMINI 3.1 PRO CASCADE<'),
    false,
    'NepseAgentDashboard must not hardcode static GEMINI 3.1 PRO CASCADE header badge'
  );
  assert.match(
    body,
    /MODEL_OPTIONS\.find\(\s*\(?\s*m\s*\)?\s*=>\s*m\.id\s*===\s*selectedModel/,
    'NepseAgentDashboard should resolve active MODEL_OPTIONS entry from selectedModel'
  );
  assert.match(
    body,
    /activeModelOption\.label\.toUpperCase\(\)/,
    'NepseAgentDashboard header badge should render activeModelOption.label.toUpperCase()'
  );
});

test('Batch 4.3: IPOList Allotment Result tab shows active selected company summary banner', () => {
  const src = readSrc('src/components/IPOList.jsx');
  const slice = extractBlock(src, 'value={selectedResultCompany}', 1400);

  assert.match(
    slice,
    /Selected Result Portal:/,
    'IPOList Allotment Result tab should display Selected Result Portal banner immediately when company selection changes'
  );
});

test('Batch 4.4: AlgorithmicSignalTrackRecord does not clobber localStorage hydration with isLoading=true', () => {
  const src = readSrc('src/components/AlgorithmicSignalTrackRecord.tsx');
  const hydration = extractBlock(src, '// Immediate hydration from localStorage', 1400);

  assert.match(
    hydration,
    /let\s+hydratedFromCache\s*=\s*false/,
    'AlgorithmicSignalTrackRecord should track hydratedFromCache before toggling isLoading'
  );
  assert.match(
    hydration,
    /if\s*\(\s*!hydratedFromCache\s*\)\s*setIsLoading\(true\)/,
    'AlgorithmicSignalTrackRecord must only set isLoading(true) if localStorage cache did not hydrate'
  );
});

test('Batch 4.5: scripts/audit-services-truth.ts verifies non-trading NABIL date honestly and tests active scrip fallback', () => {
  const src = readSrc('scripts/audit-services-truth.ts');
  const block = extractBlock(src, '// 3c. /api/broker-analysis/NABIL', 2400);

  assert.match(
    block,
    /if\s*\(\s*!dbTopBuyer\s*\)/,
    'audit-services-truth should handle dates where NABIL has 0 SQLite trades explicitly'
  );
  assert.match(
    block,
    /ORDER BY COUNT\(\*\) DESC LIMIT 1/,
    'When NABIL did not trade on dt, audit-services-truth should cross-check top traded symbol on dt against SQLite'
  );
});

test('Batch 4.6: AccumulationDistributionRadar aligns init floorsheet date arg and Latest Reset parity', () => {
  const src = readSrc('src/components/AccumulationDistributionRadar.tsx');
  const resetBlock = extractBlock(src, 'const handleRadarDateChange = async', 2400);
  const initBlock = extractBlock(src, 'const effInitialDate = radarDate || incomingDate', 900);

  assert.match(
    initBlock,
    /fetchRealFloorsheet\('',\s*effInitialDate \|\| undefined\)/,
    'AccumulationDistributionRadar init() must pass date as 2nd argument to fetchRealFloorsheet'
  );
  assert.match(
    resetBlock,
    /setSelectedArchiveDate\(dt \|\| latestArchiveSnap\[0\]\?\.date \|\| whaleArchive\[0\]\?\.date \|\| ''\)/,
    'handleRadarDateChange should restore archive selected date to latest archive session on reset'
  );
  assert.match(
    resetBlock,
    /if\s*\(\(dt \|\| activeTab === 'diagnostic'\) && selectedStockSymbol\)/,
    'handleRadarDateChange should not overwrite live radar map with single-symbol diagnostic on reset'
  );
  assert.match(
    src,
    /<LoadingShimmerBar active=\{Boolean\(loading \|\| isRecalculatingTimeframe/,
    'AccumulationDistributionRadar should show LoadingShimmerBar and status banner during async date switches'
  );
});

test('Batch 4.7: MarketDepthService uses single-session 1D flow when a specific historical cutoff date is picked', () => {
  const src = readSrc('src/components/services.tsx');
  const block = extractBlock(src, 'const handleBrokerDateChange = async', 600);
  assert.match(
    block,
    /const\s+days\s*=\s*dt\s*\?\s*1\s*:/,
    'Selecting an explicit snapshot date in MarketDepthService should query single-session (days = 1) broker flow'
  );
});

test('Batch 4.8: liveData isolates historical broker map caches and AccumulationDistributionRadar preserves full 91-broker maps', () => {
  const live = readSrc('src/utils/liveData.js');
  assert.match(
    live,
    /if\s*\(isLocal\s*&&\s*base\s*&&\s*typeof window !== 'undefined'/,
    'fetchFromBackend must skip relative path retry when base is empty string'
  );
  assert.match(
    live,
    /if\s*\(numDays === 1 && !options\?\.date\)\s*\{\s*marketWideBrokerSummaryMapCache = cacheEntry;\s*bulkSetCachedBrokerData\(map\);\s*\}/,
    'fetchMarketWideBrokerSummaryMap must not overwrite global T0 caches with historical date payloads'
  );
  assert.match(
    live,
    /fetchMarketWideBrokerSummaryMap\(numDays,\s*date\s*\?\s*\{\s*date\s*\}\s*:\s*\{\}\)/,
    'fetchRealBrokerAnalysis Tier 4 fallback must forward requested date option'
  );

  const radar = readSrc('src/components/AccumulationDistributionRadar.tsx');
  assert.match(
    radar,
    /const mergeRadarBrokerLayers\s*=/,
    'AccumulationDistributionRadar should share mergeRadarBrokerLayers between init and Latest Session reset'
  );
  const initBlock = extractBlock(radar, 'const effInitialDate = radarDate || incomingDate', 1500);
  assert.match(
    initBlock,
    /mergeRadarBrokerLayers\(1,\s*brokerMapRes\.status === 'fulfilled'/,
    'init() should build mergedMap via mergeRadarBrokerLayers'
  );
  const hub = readSrc('src/components/ServicesHub.tsx');
  assert.match(
    hub,
    /svc-loading-fallback/,
    'ServicesHub Suspense fallback should expose svc-loading-fallback marker for settlement gating'
  );
});

test('Batch 4.9: Dashboard pauses background 30D/500D prefetch when inactive so ServicesHub is not mutated mid-audit', () => {
  const app = readSrc('src/App.jsx');
  assert.match(
    app,
    /isVisible=\{activeTab === 'dashboard'\}/,
    'App.jsx should pass activeTab visibility flag to Dashboard'
  );
  const dash = readSrc('src/components/Dashboard.jsx');
  const block = extractBlock(dash, '// Pre-fetch historical data and broker analysis', 4200);
  assert.match(
    block,
    /if\s*\(\s*!isVisible\s*\|\|/,
    'Dashboard background pre-warmer must abort/skip when Dashboard is hidden'
  );
  assert.match(
    block,
    /\[stocks,\s*watchedOrAlertSymbols,\s*isVisible(?:,\s*hasOpenModal)?\]/,
    'Dashboard background pre-warmer effect must re-evaluate on isVisible / hasOpenModal changes'
  );
});

test('Batch 4.10: BrokerFlowDominanceService awaits stocksPromise before settling, NewsService reflects sort state, and fetchBrokerTracker retries transient nulls', () => {
  const dom = readSrc('src/components/BrokerFlowDominanceService.tsx');
  assert.match(
    dom,
    /const\s+\[loading,\s*setLoading\]\s*=\s*useState<boolean>\(true\)/,
    'BrokerFlowDominanceService should keep loading active until initial hmPromise + stocksPromise settle'
  );
  assert.match(
    dom,
    /await\s+Promise\.allSettled\(\s*\[hmPromise,\s*stocksPromise\]\s*\)/,
    'BrokerFlowDominanceService loadData must await both hmPromise and stocksPromise'
  );
  assert.match(
    dom,
    /<LoadingShimmerBar\s+active=\{Boolean\(loading\)\}\s*\/>/,
    'BrokerFlowDominanceService should expose LoadingShimmerBar while hydrating'
  );

  const svcs = readSrc('src/components/services.tsx');
  const newsBlock = extractBlock(svcs, 'Deduplication: <strong>Active</strong>', 600);
  assert.match(
    newsBlock,
    /Sort:/,
    'NewsService must reflect active sortMode in its controls card even when 0 stories are available offline'
  );

  const live = readSrc('src/utils/liveData.js');
  const trackerBlock = extractBlock(live, 'export async function fetchBrokerTracker', 1200);
  assert.match(
    trackerBlock,
    /if\s*\(\s*!res\s*\)\s*\{\s*res\s*=\s*await\s+fetchFromBackend/,
    'fetchBrokerTracker should retry once when primary request returns null'
  );
});

test('Batch 4.11: proxy writes src/data/broker_matrices_historical.json atomically and file is valid JSON', () => {
  const srv = readSrc('proxy/server.mjs');
  const wrk = readSrc('proxy/workers.mjs');
  assert.ok(
    !srv.includes('fs.promises.writeFile(srcHistPath') && !srv.includes('fs.writeFileSync(srcHistPath'),
    'proxy/server.mjs must only update broker_matrices_historical.json via atomicWriteFile / atomicWriteFileSync'
  );
  assert.ok(
    !wrk.includes('fs.writeFileSync(histPath'),
    'proxy/workers.mjs must only update broker_matrices_historical.json via atomicWriteFileSync'
  );
  const parsed = JSON.parse(readSrc('src/data/broker_matrices_historical.json'));
  assert.ok(parsed && Object.keys(parsed).length >= 3, 'src/data/broker_matrices_historical.json must be valid JSON with >=3 sessions');
});

test('Batch 4.12: MarketSummaryService, liveData market summary/indices, and proxy /api/market/summary honor historical dates without cache poisoning', () => {
  const svcs = readSrc('src/components/services.tsx');
  const mktStart = svcs.indexOf('export function MarketSummaryService');
  assert.ok(mktStart !== -1, 'MarketSummaryService must exist in src/components/services.tsx');
  const mktBlock = svcs.slice(mktStart, svcs.indexOf('export function TopPerformersService', mktStart));

  assert.match(
    mktBlock,
    /useState<boolean>\(true\)/,
    'MarketSummaryService should start loading=true until initial summary + indices fetches settle'
  );
  assert.match(
    mktBlock,
    /useEffect\(\(\)\s*=>\s*\{[\s\S]*?let cancelled = false;[\s\S]*?\[activeDate\]\)/,
    'MarketSummaryService must guard async loads against stale date switches on [activeDate]'
  );

  const live = readSrc('src/utils/liveData.js');
  const sumStart = live.indexOf('export async function fetchMarketSummary(');
  const sumEnd = live.indexOf('export async function fetchMerolaganiSummaryDirect', sumStart);
  const sumBlock = live.slice(sumStart, sumEnd);
  assert.match(
    sumBlock,
    /if\s*\(\s*!isHist\s*\)/,
    'fetchMarketSummary must guard global MEM_SUMMARY mutations and live MeroLagani fallback behind !isHist'
  );

  const saveIdxStart = live.indexOf('export function saveCachedIndices(');
  const saveIdxBlock = live.slice(saveIdxStart, saveIdxStart + 500);
  assert.match(
    saveIdxBlock,
    /indices\?\.isHistorical/,
    'saveCachedIndices must reject historical index snapshots so MEM_INDICES / localStorage stay live'
  );

  const idxStart = live.indexOf('export async function fetchMarketIndices(');
  const idxEnd = live.indexOf('export async function fetchAvailableTradingDates', idxStart);
  const idxBlock = live.slice(idxStart, idxEnd !== -1 ? idxEnd : idxStart + 6500);
  assert.match(
    idxBlock,
    /if\s*\(\s*isLive\s*\)\s*\{[\s\S]*?saveCachedIndices\(indicesData\)/,
    'fetchMarketIndices must only update MEM_SUMMARY, saveCachedIndices, and _lastIndicesFetchResult when isLive is true'
  );

  const srv = readSrc('proxy/server.mjs');
  const routeStart = srv.indexOf("app.get('/api/market/summary'");
  const routeEnd = srv.indexOf('app.get([\'/api/today-prices\'', routeStart) !== -1
    ? srv.indexOf('app.get([\'/api/today-prices\'', routeStart)
    : routeStart + 3800;
  const routeBlock = srv.slice(routeStart, Math.min(srv.length, routeStart + 3800));
  assert.match(
    routeBlock,
    /req\.query\.date/,
    '/api/market/summary must honor req.query.date for historical session queries'
  );
  assert.match(
    routeBlock,
    /isHistoricalDate/,
    '/api/market/summary must serve ledger historical daily summary when a historical date is requested'
  );
});

test('Batch 4.13: Remaining calculators auto-recalculate reactively on [form] changes and audit-services-truth reconciles historical market summary', () => {
  const calcSrc = readSrc('src/components/calculators.tsx');
  const nextFn = {
    BrokerageCalculator: 'export function DividendCalculator',
    DividendCalculator: 'export function SIPCalculator',
    SIPCalculator: 'export function RiskRewardCalculator',
    RiskRewardCalculator: 'export function BonusAdjustmentCalculator',
    BonusAdjustmentCalculator: 'export function RightAdjustmentCalculator',
    RightAdjustmentCalculator: 'export function MarginLoanCalculator',
    MarginLoanCalculator: 'export function StockSplitCalculator',
    StockSplitCalculator: 'export function WaccAveragingCalculator',
  };

  for (const [fnName, endMarker] of Object.entries(nextFn)) {
    const start = calcSrc.indexOf(`export function ${fnName}`);
    const end = calcSrc.indexOf(endMarker, start);
    assert.ok(start !== -1 && end > start, `${fnName} block not found in calculators.tsx`);
    const block = calcSrc.slice(start, end);
    assert.match(
      block,
      /useEffect\(\(\)\s*=>\s*\{\s*(?:runCalc|calc)\(form\);\s*\},\s*\[form\]\s*\)/,
      `${fnName} must auto-recalculate whenever form state changes ([form])`
    );
  }

  const rightBlock = calcSrc.slice(
    calcSrc.indexOf('export function RightAdjustmentCalculator'),
    calcSrc.indexOf('export function MarginLoanCalculator')
  );
  assert.match(
    rightBlock,
    /if\s*\(!pClose\s*\|\|\s*!rRatio\s*\|\|\s*pClose\s*<=\s*0\s*\|\|\s*rRatio\s*<=\s*0\)\s*\{\s*setResult\(null\);\s*return;\s*\}/,
    'RightAdjustmentCalculator must clear stale result on invalid inputs'
  );

  const splitBlock = calcSrc.slice(
    calcSrc.indexOf('export function StockSplitCalculator'),
    calcSrc.indexOf('export function WaccAveragingCalculator')
  );
  assert.match(
    splitBlock,
    /if\s*\(!p\s*\|\|\s*p\s*<=\s*0\s*\|\|\s*!r\s*\|\|\s*r\s*<=\s*1\)\s*\{\s*setResult\(null\);\s*return;\s*\}/,
    'StockSplitCalculator must clear stale result on invalid inputs'
  );

  const truthSrc = readSrc('scripts/audit-services-truth.ts');
  assert.match(
    truthSrc,
    /\/api\/market\/summary\?date=\$\{dt\}/,
    'scripts/audit-services-truth.ts should reconcile historical /api/market/summary?date= against SQLite'
  );
});

test('Batch 4.14: App/Dashboard pause pre-warming when a stock modal is open and proxy pre-warms Dual-Tier cache + parallelizes NRB macro lookup', () => {
  const appSrc = readSrc('src/App.jsx');
  assert.match(
    appSrc,
    /hasOpenModal=\{Boolean\(synchronizedSelectedStock\)\}/,
    'App.jsx must pass hasOpenModal to Dashboard so stock modal opens pause background socket pre-warming'
  );

  const dashSrc = readSrc('src/components/Dashboard.jsx');
  assert.match(
    dashSrc,
    /hasOpenModal\s*=\s*false/,
    'Dashboard must accept hasOpenModal prop'
  );
  assert.match(
    dashSrc,
    /if\s*\(\s*!isVisible\s*\|\|\s*hasOpenModal\s*\|\|/,
    'Dashboard background pre-warmer must abort immediately when hasOpenModal is true'
  );

  const radarSrc = readSrc('proxy/routes/radarRoutes.js');
  assert.match(
    radarSrc,
    /export\s+async\s+function\s+warmDualTierCache\b/,
    'proxy/routes/radarRoutes.js must export warmDualTierCache for cold-start elimination'
  );

  const srvSrc = readSrc('proxy/server.mjs');
  assert.match(
    srvSrc,
    /warmDualTierCache\(\)/,
    'proxy/server.mjs must pre-warm Dual-Tier radar cache on startup'
  );
  const macroBlock = srvSrc.slice(
    srvSrc.indexOf("app.get(['/api/macro/nrb-indicators'"),
    srvSrc.indexOf("app.get(['/api/commodities/bullion'")
  );
  assert.match(
    macroBlock,
    /Promise\.allSettled\(/,
    '/api/macro/nrb-indicators must query external sources in parallel rather than sequential 16s timeouts'
  );
});
