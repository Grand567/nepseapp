import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function readSrc(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function extractBlock(source, marker, length = 8500) {
  const idx = source.indexOf(marker);
  assert.ok(idx >= 0, `Could not find marker: ${marker}`);
  return source.slice(idx, idx + length);
}

test('Batch 3.1: UniversalScreener forwards stocks, selectedDate/date, onSelectStock and guards Today cache', () => {
  const src = readSrc('src/components/services.tsx');
  const block = extractBlock(src, 'export function UniversalScreener(', 16000);

  // Must accept stocks, selectedDate, date, and onSelectStock props
  assert.match(block, /stocks\s*:\s*\w+/, 'UniversalScreener should accept stocks prop');
  assert.match(block, /selectedDate\s*:/, 'UniversalScreener should accept selectedDate prop');
  assert.match(block, /date\s*:/, 'UniversalScreener should accept date prop');
  assert.match(block, /onSelectStock/, 'UniversalScreener should accept onSelectStock prop');

  // Must guard getCachedStocks() when activeDate is set and pass activeDate to loadNepseData + timeframe metrics
  assert.match(
    block,
    /const\s+activeDate\s*=\s*String\(propSelectedDate\s*\|\|\s*propDate\s*\|\|\s*''\)\.trim\(\)/,
    'UniversalScreener should normalize activeDate from selectedDate || date'
  );
  assert.match(
    block,
    /!\s*activeDate\s*&&[\s\S]{0,180}getCachedStocks\(/,
    'UniversalScreener must guard getCachedStocks() behind !activeDate'
  );
  assert.match(
    block,
    /loadNepseData\(activeDate\)/,
    'UniversalScreener must pass activeDate to loadNepseData(activeDate)'
  );
  assert.match(
    block,
    /computeStockTimeframeMetrics\(stock,\s*activeDate\)/,
    'UniversalScreener must pass activeDate to computeStockTimeframeMetrics'
  );
  assert.match(
    block,
    /\},\s*\[\s*timeframe\s*,\s*hideTimeframe\s*,\s*activeDate\s*,\s*propStocks\s*\]\s*\)/,
    'UniversalScreener effect must depend on timeframe, hideTimeframe, activeDate, and propStocks'
  );
  assert.match(
    block,
    /<TimeframeFilterBar[\s\S]{0,220}asOf=\{activeDate \|\| undefined\}/,
    'UniversalScreener should pass asOf to TimeframeFilterBar'
  );
  assert.match(
    block,
    /<DataTable[\s\S]{0,120}onRowClick=\{onSelectStock\}/,
    'UniversalScreener should wire onRowClick={onSelectStock} on DataTable'
  );
});

test('Batch 3.2: ServicesHub forwards props to every UniversalScreener wrapper', () => {
  const hubSrc = readSrc('src/components/ServicesHub.tsx');
  const bareWrappers = hubSrc.match(/\(\s*\)\s*=>\s*\(\s*<UniversalScreener/g) || [];
  assert.equal(
    bareWrappers.length,
    0,
    `Expected 0 un-forwarded () => (<UniversalScreener wrappers in ServicesHub.tsx, found ${bareWrappers.length}`
  );

  const screenerTags = hubSrc.match(/<UniversalScreener\b/g) || [];
  const forwardedTags = hubSrc.match(/<UniversalScreener\s+\{\.\.\.props\}/g) || [];
  assert.ok(screenerTags.length >= 50, `Expected at least 50 UniversalScreener entries, got ${screenerTags.length}`);
  assert.equal(
    forwardedTags.length,
    screenerTags.length,
    `Every <UniversalScreener> in ServicesHub.tsx (${screenerTags.length}) must spread {...props} (found ${forwardedTags.length})`
  );
  assert.match(
    hubSrc,
    /date:\s*selectedSessionDate,\s*\r?\n\s*businessDate:\s*selectedSessionDate/,
    'ServicesHub should tag historical subfile mapped stocks with date and businessDate'
  );
});

test('Batch 3.3: BreakoutTrapRadar removes generateDynamicStockCandles synthetic fallback and honors stocks/date props', () => {
  const radarSrc = readSrc('src/components/BreakoutTrapRadar.tsx');
  assert.equal(
    /generateDynamicStockCandles/.test(radarSrc),
    false,
    'BreakoutTrapRadar must not import or invoke generateDynamicStockCandles synthetic candle generator'
  );

  const headBlock = radarSrc.slice(0, 4800);
  assert.match(headBlock, /stocks\?:\s*any\[\]/, 'BreakoutTrapRadarProps should accept stocks');
  assert.match(headBlock, /selectedDate\?:\s*string/, 'BreakoutTrapRadarProps should accept selectedDate');
  assert.match(headBlock, /date\?:\s*string/, 'BreakoutTrapRadarProps should accept date');
  assert.match(
    headBlock,
    /const\s+activeDate\s*=\s*String\(propSelectedDate\s*\|\|\s*propDate\s*\|\|\s*''\)\.trim\(\)/,
    'BreakoutTrapRadar should compute activeDate'
  );
  assert.match(headBlock, /loadNepseData\(activeDate\)/, 'BreakoutTrapRadar should pass activeDate to loadNepseData');
});

test('Batch 3.4: Calculators recalculate immediately on dropdown/risk changes and reflect NRB cap / risk budget', () => {
  const calcSrc = readSrc('src/components/calculators.tsx');

  const brokBlock = extractBlock(calcSrc, 'export function BrokerageCalculator', 7500);
  assert.match(
    brokBlock,
    /holdingType:[\s\S]{0,120}runCalc\(next\)/,
    'BrokerageCalculator holdingType select should call runCalc(next)'
  );
  assert.match(
    brokBlock,
    /slabType:[\s\S]{0,120}runCalc\(next\)/,
    'BrokerageCalculator slabType select should call runCalc(next)'
  );

  const rrBlock = extractBlock(calcSrc, 'export function RiskRewardCalculator', 10000);
  assert.match(rrBlock, /inputRiskPct:\s*rPct/, 'RiskRewardCalculator should persist inputRiskPct in result');
  assert.match(
    rrBlock,
    /result\.maxCashRisk[\s\S]{0,160}result\.inputRiskPct|result\.inputRiskPct[\s\S]{0,160}result\.maxCashRisk/,
    'RiskRewardCalculator should display Risk Budget (inputRiskPct + maxCashRisk) in result output'
  );

  const marginBlock = extractBlock(calcSrc, 'export function MarginLoanCalculator', 10000);
  assert.match(
    marginBlock,
    /borrowerType:[\s\S]{0,120}runCalc\(next\)/,
    'MarginLoanCalculator borrowerType select should call runCalc(next)'
  );
  assert.match(
    marginBlock,
    /Single-Obligor Cap:[\s\S]{0,160}result\.ceiling/,
    'MarginLoanCalculator should render active NRB Single-Obligor Cap unconditionally in summary subtitle'
  );
});

test('Batch 3.5: AlgorithmicSignalTrackRecord zeroes filtered scorecard instead of falling back to unfiltered serverSummary', () => {
  const sigSrc = readSrc('src/components/AlgorithmicSignalTrackRecord.tsx');
  const summaryBlock = extractBlock(sigSrc, 'const computedPortfolioSummary = useMemo(', 2600);

  assert.match(
    summaryBlock,
    /hasActiveFilter/,
    'computedPortfolioSummary should track whether filters are active'
  );
  assert.match(
    summaryBlock,
    /if\s*\(closedTradable\.length\s*===\s*0\)\s*\{\s*if\s*\(hasActiveFilter\)\s*\{\s*return\s*\{[\s\S]*?totalClosed:\s*0/,
    'When active filter leaves 0 closed trades, computedPortfolioSummary must return zeroed summary instead of unfiltered serverSummary'
  );
});
