import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  calculateRSI,
  calculateEMA,
  calculateSMA,
  calculateATR,
  calculateMACD,
  calculateADX,
  calculateBollingerBands,
} from '../src/utils/indicators.js';
import {
  evaluateParallelChannel,
  evaluateVolumeSpread,
} from '../src/utils/scannerEvaluators.js';
import { computeBrokerDominance } from '../src/utils/brokerDominanceEngine.js';
import { aggregateBrokerMicrostructure } from '../src/utils/sharedBrokerAggregationEngine.js';
import {
  adjustForBonusShare,
  calculateWacc,
  calculateNepseNetTrade,
  calculateNepseStatutoryTrade,
} from '../src/utils/calculations.js';
import {
  evaluateNrbRegulatorySafety,
  evaluateMinerviniTemplate,
  simulateCompoundExpectancy,
} from '../src/utils/quantEngine.js';
import { runOHLCVBacktest } from '../src/utils/backtestCore.js';

// ── WAVE 1: INDICATOR MATH, CHURN DIMENSION, PARALLEL CHANNEL & VSA ───────────

test('Wave 1: Canonical Wilder RSI/ATR, SMA-seeded EMA-20, and true SMA-200 guard', () => {
  // 25 alternating candles to verify Wilder RSI differs from naive 14-bar Cutler RSI
  const closes = [
    100, 102, 101, 104, 103, 106, 105, 108, 107, 110,
    109, 112, 111, 114, 113, 116, 115, 118, 117, 120,
    118, 115, 117, 116, 119,
  ];
  const rsi = calculateRSI(closes, 14);
  assert.ok(Number.isFinite(rsi) && rsi > 50 && rsi < 90, `Wilder RSI valid: ${rsi}`);

  const ema20 = calculateEMA(closes, 20);
  const sma20 = calculateSMA(closes, 20);
  assert.equal(ema20[19], sma20[19], 'EMA(20) must be seeded by exact SMA(20) at index 19');
  assert.notEqual(ema20[ema20.length - 1], sma20[sma20.length - 1], 'EMA(20) must diverge from SMA(20) after seed');

  // SMA(200) must flag isApproximate=true when < 200 bars (and todayDataEngine guards closes.length >= 200 -> null)
  const sma200Short = calculateSMA(closes, 200);
  assert.equal(sma200Short.isApproximate, true, 'SMA(200) must mark isApproximate=true for < 200 closes');

  // Wilder ATR on known constant-range bars
  const ohlc = Array.from({ length: 25 }, (_, i) => ({
    high: 110 + i,
    low: 100 + i,
    close: 105 + i,
  }));
  const atr = calculateATR(ohlc, 14);
  assert.ok(atr !== null && Math.abs(atr - 10) < 0.01, `Wilder ATR(14) should be 10, got ${atr}`);

  // Bollinger Bands middle equals SMA-20
  const bb = calculateBollingerBands(closes, 20, 2);
  assert.ok(bb && Math.abs(bb.middle - sma20[sma20.length - 1]) < 0.05, 'Bollinger middle matches SMA-20');

  // Verify todayDataEngine & technicalAnalysisEngine import canonical Wilder modules
  const todaySrc = fs.readFileSync(path.resolve('proxy/utils/todayDataEngine.mjs'), 'utf8');
  assert.ok(todaySrc.includes('calculateWilderRSI'), 'todayDataEngine uses Wilder RSI');
  assert.ok(todaySrc.includes('calculateWilderATR'), 'todayDataEngine uses Wilder ATR');
  assert.ok(todaySrc.includes('middle_sma20: bbMiddle'), 'todayDataEngine uses true SMA-20 bbMiddle');
  assert.ok(todaySrc.includes('LIMIT 210'), 'todayDataEngine loads 210 sessions so SMA-200 can compute');

  const techSrc = fs.readFileSync(path.resolve('src/utils/technicalAnalysisEngine.js'), 'utf8');
  assert.ok(techSrc.includes('calculateWilderATR'), 'technicalAnalysisEngine uses canonical Wilder ATR');

  const liveDataSrc = fs.readFileSync(path.resolve('src/utils/liveData.js'), 'utf8');
  assert.ok(!liveDataSrc.includes('(surge - 1) * 1.5'), 'liveData no longer fabricates volumeZScore via (surge-1)*1.5');

  const servicesSrc = fs.readFileSync(path.resolve('src/components/services.tsx'), 'utf8');
  assert.ok(servicesSrc.includes('const body = Math.abs(c - o)'), 'isChurnDistribution uses dimensionless candle body/range');
  assert.ok(!servicesSrc.includes('Math.abs(pChange) / range'), 'dimensional mismatch pChange/range removed');
});

test('Wave 1: evaluateParallelChannel & evaluateVolumeSpread compute real OLS & Wyckoff VSA signals', () => {
  const ascendingCandles = Array.from({ length: 25 }, (_, i) => ({
    close: 400 + i * 2 + (i % 2 === 0 ? -3 : 3),
    high: 405 + i * 2,
    low: 396 + i * 2,
  }));
  // Breakout above upper rail
  const breakoutStock = { symbol: 'SHIVM', ltp: 465, volume: 25000, turnover: 11_000_000, scr3SellPct: 20 };
  const chBreak = evaluateParallelChannel(breakoutStock, ascendingCandles);
  assert.equal(chBreak.matched, true);
  assert.equal(chBreak.signal, 'UPPER_RAIL_BREAK');
  assert.ok(chBreak.upper > chBreak.lower);

  // Illiquid junk filtered out
  const junk = evaluateParallelChannel({ symbol: 'JUNK', ltp: 465, volume: 10, turnover: 4650 }, ascendingCandles);
  assert.equal(junk.matched, false);
  assert.equal(junk.signal, 'UNAVAILABLE');

  // VSA Bullish Markup: high RVOL + wide spread + strong close (CLV >= 0.4)
  const vsaMarkup = evaluateVolumeSpread({
    symbol: 'NABIL',
    ltp: 548,
    high: 550,
    low: 520,
    pChange: 4.5,
    volume: 40000,
    turnover: 21_500_000,
    volumeSurgeRatio: 2.1,
    atrPct: 2.5,
  });
  assert.equal(vsaMarkup.matched, true);
  assert.equal(vsaMarkup.vsaSignal, 'BULLISH_MARKUP');
  assert.ok(vsaMarkup.clv >= 0.4);

  // VSA Upthrust Supply: high RVOL + wide spread + weak close near low (CLV <= -0.4)
  const vsaUpthrust = evaluateVolumeSpread({
    symbol: 'NABIL',
    ltp: 522,
    high: 552,
    low: 520,
    pChange: -0.5,
    volume: 45000,
    turnover: 24_000_000,
    volumeSurgeRatio: 2.3,
    atrPct: 2.5,
  });
  assert.equal(vsaUpthrust.matched, true);
  assert.equal(vsaUpthrust.vsaSignal, 'UPTHRUST_SUPPLY');
  assert.ok(vsaUpthrust.clv <= -0.4);
});

// ── WAVE 2: BROKER VETO CARVE-OUT, CROSSVOL, STATUTORY WACC, CGT 3.75%, NRB CAR ──

test('Wave 2: aggregateBrokerMicrostructure passes bcr3BuyPct so 2-way institutional absorption is not falsely vetoed', () => {
  // High 2-way institutional block exchange: Top 3 buyers buy 55% AND Top 3 sellers sell 50% (BCR3 >= SCR3)
  const rows = [
    { brokerId: 58, buyVol: 25000, sellVol: 0, buyAmt: 12_500_000, sellAmt: 0, trades: 20 },
    { brokerId: 42, buyVol: 18000, sellVol: 0, buyAmt: 9_000_000, sellAmt: 0, trades: 15 },
    { brokerId: 34, buyVol: 12000, sellVol: 0, buyAmt: 6_000_000, sellAmt: 0, trades: 12 },
    { brokerId: 19, buyVol: 0, sellVol: 22000, buyAmt: 0, sellAmt: 11_000_000, trades: 18 },
    { brokerId: 14, buyVol: 0, sellVol: 16000, buyAmt: 0, sellAmt: 8_000_000, trades: 14 },
    { brokerId: 28, buyVol: 0, sellVol: 12000, buyAmt: 0, sellAmt: 6_000_000, trades: 10 },
    // Diffuse rest of market (45,000 shares each side)
    ...Array.from({ length: 15 }, (_, idx) => ({
      brokerId: 60 + idx,
      buyVol: 3000,
      sellVol: 3333,
      buyAmt: 1_500_000,
      sellAmt: 1_666_500,
      trades: 15,
    })),
  ];

  const agg = aggregateBrokerMicrostructure(rows, { symbol: 'SHIVM', ltp: 500, pChange: 1.8 });
  assert.equal(agg.orderFlowVeto?.isVetoed, false, 'High 2-way institutional absorption (BCR3 >= SCR3) must not be vetoed');
  assert.notEqual(agg.phase, 'BULL_TRAP');
  assert.notEqual(agg.phase, 'DISTRIBUTION_DANGER');
});

test('Wave 2: computeBrokerDominance strips crossVol self-matched trades in turnover mode', () => {
  const rows = [
    { brokerId: 58, buyVol: 15000, sellVol: 10000, buyAmt: 7_500_000, sellAmt: 5_000_000, crossVol: 10000 },
    { brokerId: 42, buyVol: 8000, sellVol: 1000, buyAmt: 4_000_000, sellAmt: 500_000, crossVol: 0 },
    { brokerId: 19, buyVol: 500, sellVol: 12500, buyAmt: 250_000, sellAmt: 6_250_000, crossVol: 0 },
  ];
  const res = computeBrokerDominance({ symbol: 'SHIVM', brokers: rows }, { metric: 'turnover', timeframe: '1D' });
  assert.equal(res.supported, true);
  const cohort = res.cohorts.turnover.top5;
  const b58Buy = cohort.topBuyers.find(b => Number(b.id) === 58);
  assert.ok(b58Buy, 'Broker 58 present in top buyers');
  assert.equal(b58Buy.qty, 5000, '10,000 crossVol must be excluded from Broker 58 external buy qty (15000 - 10000 = 5000)');
  assert.equal(cohort.topSellers.find(s => Number(s.id) === 58), undefined, 'Broker 58 external sell qty becomes 0 after crossVol exclusion');
});

test('Wave 2: Bonus WACC exposes both economicWacc & statutoryCdsWacc (Rs. 100 par) and CGT preserves 3.75%', () => {
  // 100 kitta bought at Rs. 500 + 20% bonus share (20 kitta)
  const bonus = adjustForBonusShare(100, 500, 20);
  assert.equal(bonus.newUnits, 120);
  assert.equal(bonus.economicWacc, 416.67, 'Economic WACC = 50,000 / 120 = 416.67');
  assert.equal(bonus.statutoryCdsWacc, 433.33, 'Statutory CDSC WACC = (50,000 + 20 * 100) / 120 = 433.33');
  assert.equal(bonus.newWacc, 416.67, 'Default newWacc remains backward-compatible economicWacc');

  const bonusStatutory = adjustForBonusShare(100, 500, 20, { useCdsParValue: true });
  assert.equal(bonusStatutory.newWacc, 433.33, 'useCdsParValue=true selects statutoryCdsWacc as primary');

  const waccRes = calculateWacc([{ quantity: 100, price: 500 }], [{ type: 'bonus', bonusPercent: 20 }]);
  assert.ok(waccRes.statutoryCdsWacc > waccRes.wacc, 'calculateWacc statutoryCdsWacc > economic wacc after bonus');

  // Long-term individual CGT (> 365 days) must be exact 3.75%, never 3.8%
  const pnl1 = calculateNepseNetTrade({ buyPrice: 400, sellPrice: 600, quantity: 100, holdingDays: 400 });
  assert.equal(pnl1.cgtRatePct, 3.75);
  const pnl2 = calculateNepseStatutoryTrade({ buyPrice: 400, sellPrice: 600, quantity: 100, holdingDays: 400 });
  assert.equal(pnl2.cgtRatePct, 3.75);
});

test('Wave 2: evaluateNrbRegulatorySafety enforces class-specific NRB CAR minimums (11% / 10% / 8%)', () => {
  const commercialFail = evaluateNrbRegulatorySafety({ sector: 'Commercial Banks', npl: 2.5, car: 10.5, cdRatio: 82, roe: 14 });
  assert.equal(commercialFail.passSafetyGate, false, 'Class A Commercial Bank must fail CAR 10.5% < 11.0%');

  const devBankPass = evaluateNrbRegulatorySafety({ sector: 'Development Banks', npl: 2.5, car: 10.5, cdRatio: 82, roe: 14 });
  assert.equal(devBankPass.passSafetyGate, true, 'Class B Development Bank passes CAR 10.5% >= 10.0%');

  const financeFail = evaluateNrbRegulatorySafety({ sector: 'Finance', npl: 2.5, car: 9.8, cdRatio: 82, roe: 14 });
  assert.equal(financeFail.passSafetyGate, false, 'Class C Finance must fail CAR 9.8% < 10.0%');

  const microfinancePass = evaluateNrbRegulatorySafety({ sector: 'Microfinance', npl: 2.5, car: 9.0, cdRatio: 82, roe: 16 });
  assert.equal(microfinancePass.passSafetyGate, true, 'Class D Microfinance passes CAR 9.0% >= 8.0%');

  const microfinanceFail = evaluateNrbRegulatorySafety({ sector: 'Microfinance', npl: 2.5, car: 7.5, cdRatio: 82, roe: 16 });
  assert.equal(microfinanceFail.passSafetyGate, false, 'Class D Microfinance must fail CAR 7.5% < 8.0%');
});

// ── WAVE 3: BACKTEST T+2 HOLD, MTM DRAWDOWN, DAILY SHARPE & UI SEMANTICS ──────

test('Wave 3: runOHLCVBacktest enforces T+2 hold, tracks intraday MTM drawdown, and computes daily equity Sharpe', () => {
  // 65 candles: flat warmup (0..35), Trade 1 BUY at i=35 -> entry at i=36 open=100.
  // At i=37 (T+1 after entry): low plunges to 90 (below 5% SL=95), then closes 92.
  // At i=38 (T+2 after entry): low stays 96, high=102, close=101 (T+2 hold survives T+1 flash dip!).
  // At i=40: high surges to 120 (hits 15% TP=115).
  // Trade 2 BUY at i=45 -> entry at i=46 open=100, exits at TP on i=52 so trades.length === 2 -> daily MTM Sharpe computed!
  const candles = Array.from({ length: 65 }, (_, i) => {
    const date = `2026-05-${String((i % 28) + 1).padStart(2, '0')}`;
    if (i === 37) return { date, open: 98, high: 99, low: 90, close: 92, volume: 10000 };
    if (i === 38) return { date, open: 97, high: 102, low: 96, close: 101, volume: 10000 };
    if (i === 40) return { date, open: 105, high: 120, low: 104, close: 118, volume: 15000 };
    if (i === 48) return { date, open: 102, high: 106, low: 101, close: 105, volume: 12000 };
    if (i === 52) return { date, open: 108, high: 120, low: 107, close: 118, volume: 15000 };
    return { date, open: 100, high: 101, low: 99, close: 100, volume: 10000 };
  });

  const buyTwice = (closes) => (closes.length === 36 || closes.length === 46 ? 'BUY' : 'HOLD');

  // With default NEPSE T+2 lock: T+1 (i=37) dip cannot exit -> exits at TP on i=40, AND maxDrawdownPct > 0!
  const resT2 = runOHLCVBacktest(candles, buyTwice, { stopLossPct: 5, takeProfitPct: 15, riskPerTradePct: 2 });
  assert.equal(resT2.totalTrades, 2);
  assert.equal(resT2.trades[0].exitReason, 'Take-Profit', 'T+2 lock prevents illegal T+1 stop-out');
  assert.ok(resT2.trades[0].holdingDays >= 2, `Holding days must be >= 2 under T+2 lock, got ${resT2.trades[0].holdingDays}`);
  assert.ok(resT2.maxDrawdownPct > 0, `MTM intra-bar drawdown must capture unrealized T+1 dip (> 0%), got ${resT2.maxDrawdownPct}%`);
  assert.ok(Number.isFinite(resT2.sharpeRatio), `Daily MTM equity Sharpe Ratio must be finite, got ${resT2.sharpeRatio}`);

  // With enforceT2Settlement: false: T+1 (i=37) immediately triggers Stop-Loss on Trade 1
  const resT1 = runOHLCVBacktest(candles, buyTwice, { stopLossPct: 5, takeProfitPct: 15, enforceT2Settlement: false });
  assert.equal(resT1.trades[0].exitReason, 'Stop-Loss', 'Disabling T+2 lock allows T+1 exit');
});

test('Wave 3: UI semantic hygiene checks (StrategyLab zero-trade, Mon-Fri daysMap, disclaimers, no 100% profit claims)', () => {
  const stratLab = fs.readFileSync(path.resolve('src/components/StrategyLabService.tsx'), 'utf8');
  assert.ok(
    stratLab.includes('if (hasEmpiricalTrades) return displayResult.winRate;\n    return 0;'),
    'StrategyLab returns 0 win rate when 0 empirical trades fired'
  );

  const modal = fs.readFileSync(path.resolve('src/components/StockDetailModal.jsx'), 'utf8');
  assert.ok(modal.includes("'1W': 5") && modal.includes("'1M': 22"), 'StockDetailModal uses Mon-Fri trading session counts');
  assert.ok(!modal.includes("cgtRatePct.toFixed(1)"), 'StockDetailModal does not round 3.75% CGT to 1 decimal place');

  const subModal = fs.readFileSync(path.resolve('src/components/SubscriptionModal.jsx'), 'utf8');
  assert.ok(!subModal.includes('100% Profit'), 'SubscriptionModal contains no guaranteed 100% Profit claim');

  const bdTab = fs.readFileSync(path.resolve('src/components/BrokerDominanceTab.jsx'), 'utf8');
  const teTab = fs.readFileSync(path.resolve('src/components/TechnicalEdgeTab.jsx'), 'utf8');
  assert.ok(/not financial advice|informational|educational/i.test(bdTab), 'BrokerDominanceTab displays risk/educational disclaimer');
  assert.ok(/not financial advice|informational|educational/i.test(teTab), 'TechnicalEdgeTab displays risk/educational disclaimer');
});

// ── TRACK A: MACD WARMUP, ADX SEED DX, MINERVINI SMA, GEOMETRIC COMPOUNDING, SORTINO ──

test('Track A: MACD signal warmup guard, ADX 28-bar seed DX, Minervini SMA-50/150/200, Geometric Compounding & Sortino', () => {
  // 1. MACD requires validMacd.length >= 9 before emitting signal/histogram
  const prices30 = Array.from({ length: 30 }, (_, i) => 100 + i * 0.5);
  const macd30 = calculateMACD(prices30, 12, 26, 9);
  assert.ok(macd30.macd !== null, 'MACD line is valid at 30 bars');
  assert.equal(macd30.signal, null, 'MACD signal must be null until 9 valid MACD points exist (34+ bars)');
  assert.equal(macd30.histogram, null, 'MACD histogram must be null before signal warmup completes');

  const prices40 = Array.from({ length: 40 }, (_, i) => 100 + i * 0.5);
  const macd40 = calculateMACD(prices40, 12, 26, 9);
  assert.ok(macd40.signal !== null && macd40.histogram !== null, 'MACD signal & histogram valid at 40 bars');

  // 2. ADX(14) produces valid finite ADX on exactly 28 (2*period) trending candles
  const candles28 = Array.from({ length: 28 }, (_, i) => ({
    high: 105 + i * 2,
    low: 98 + i * 2,
    close: 103 + i * 2,
  }));
  const adx28 = calculateADX(candles28, 14);
  assert.ok(adx28.adx !== null && adx28.adx > 25, `ADX(14) on 28 trending bars must be finite > 25, got ${adx28.adx}`);

  // 3. Minervini SEPA does NOT auto-pass C2 on < 150 bars, and passes 8/8 on true 220-bar Stage 2 uptrend
  const shortCandles = Array.from({ length: 80 }, (_, i) => ({ close: 100 + i * 2 }));
  const sepaShort = evaluateMinerviniTemplate(shortCandles);
  assert.equal(sepaShort.criteria.find(c => c.id === 2)?.passed, false, 'Minervini C2 must not auto-pass with < 150 bars');

  const stage2Candles = Array.from({ length: 220 }, (_, i) => ({ close: 100 + i * 1.2 }));
  const sepaFull = evaluateMinerviniTemplate(stage2Candles);
  assert.equal(sepaFull.passedCount, 8, `220-bar linear uptrend should pass 8/8 Minervini SEPA, got ${sepaFull.passedCount}`);
  assert.equal(sepaFull.isStage2Uptrend, true);

  // 4. Geometric compounding diverges from linear addition
  const comp = simulateCompoundExpectancy(100000, 20, 60, 5000, 2500);
  assert.equal(comp.compoundingModel, 'geometric');
  assert.ok(comp.projectedFinalCapital > comp.linearFinalCapital, 'Positive expectancy geometric compounding > linear');

  // 5. Sortino Ratio returned alongside daily MTM Sharpe in runOHLCVBacktest
  const btCandles = Array.from({ length: 65 }, (_, i) => {
    const date = `2026-05-${String((i % 28) + 1).padStart(2, '0')}`;
    if (i === 37) return { date, open: 98, high: 99, low: 90, close: 92, volume: 10000 };
    if (i === 40) return { date, open: 105, high: 120, low: 104, close: 118, volume: 15000 };
    if (i === 52) return { date, open: 108, high: 120, low: 107, close: 118, volume: 15000 };
    return { date, open: 100, high: 101, low: 99, close: 100, volume: 10000 };
  });
  const btRes = runOHLCVBacktest(btCandles, (c) => (c.length === 36 || c.length === 46 ? 'BUY' : 'HOLD'));
  assert.ok(Number.isFinite(btRes.sortinoRatio), `Sortino ratio must be finite, got ${btRes.sortinoRatio}`);

  // 6. Track A2 UI checks: SectorWiseAD disclaimer, WaccTaxCalculator CDSC toggle, TechnicalEdge S3, zero 100% Profit Engine
  const secAd = fs.readFileSync(path.resolve('src/components/SectorWiseADService.tsx'), 'utf8');
  assert.ok(secAd.includes('Daily (1-Session) Turnover-Weighted Sector CLV'), 'SectorWiseAD clarifies 1-session scope');
  assert.ok(/not financial/i.test(secAd), 'SectorWiseAD includes risk disclaimer');

  const waccCalc = fs.readFileSync(path.resolve('src/views/WaccTaxCalculator.jsx'), 'utf8');
  assert.ok(!waccCalc.includes('IRD 2081/82'), 'Stale IRD 2081/82 badge removed');
  assert.ok(waccCalc.includes('CDSC Statutory (Rs. 100)') && waccCalc.includes('Economic (Rs. 0)'), 'WaccTaxCalculator exposes CDSC vs Economic toggle');

  const teTabSrc = fs.readFileSync(path.resolve('src/components/TechnicalEdgeTab.jsx'), 'utf8');
  assert.ok(teTabSrc.includes("k: 'S3'"), 'TechnicalEdgeTab displays S3 Classic Pivot');

  const riskSrc = fs.readFileSync(path.resolve('src/utils/riskManagement.js'), 'utf8');
  assert.ok(riskSrc.includes("cgtLabel = 'Long-term >365 days (3.75%)'"), 'riskManagement.js fixes >365 days label');
  assert.ok(riskSrc.includes("toFixed(2))}%"), 'riskManagement.js preserves 3.75% CGT precision');
});
