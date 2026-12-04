import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeOrderBookMicrostructure,
  computeTrendStructureMetrics,
  evaluateMarketDepthDecision,
} from '../src/utils/depthDecisionEngine.js';

function makeCandles({ count = 90, startPrice = 340, mode = 'quiet_coil' } = {}) {
  const out = [];
  let px = startPrice;
  for (let i = 0; i < count; i++) {
    let chg = 0;
    let range = 0.024;
    let vol = 35000;
    let clvPos = 0.65;

    if (mode === 'quiet_coil') {
      // Uptrend -> mild pullback -> tight VCP coil with drying volume (healthy RSI 45-58)
      if (i < count - 20) {
        chg = (i % 3 === 0 ? -0.003 : 0.004);
        range = 0.028;
        vol = 55000;
        clvPos = 0.72;
      } else if (i < count - 12) {
        chg = -0.0035;
        range = 0.022;
        vol = 40000;
        clvPos = 0.55;
      } else {
        chg = (i % 2 === 0 ? 0.001 : -0.001);
        range = 0.011; // VCP ATR contraction!
        vol = 20000;   // Quiet seller dry-up!
        clvPos = 0.75; // Positive CMF
      }
    } else if (mode === 'lh_ll_downtrend') {
      chg = (i % 4 === 0 ? 0.006 : -0.009);
      range = 0.035;
      vol = 55000;
      clvPos = 0.25;
    } else if (mode === 'adx_overbought_rally') {
      chg = i < count - 20 ? 0.001 : 0.018;
      range = 0.025;
      vol = 75000;
      clvPos = i === count - 1 ? 0.30 : 0.85;
    } else if (mode === 'breakdown_10d_low') {
      if (i < count - 10) {
        chg = 0.001;
        range = 0.018;
        vol = 30000;
        clvPos = 0.55;
      } else {
        chg = -0.016;
        range = 0.032;
        vol = 65000;
        clvPos = 0.15;
      }
    }

    const open = px;
    const close = +(px * (1 + chg)).toFixed(2);
    const high = +(Math.max(open, close) * (1 + range * (1 - clvPos * 0.5))).toFixed(2);
    const low = +(Math.min(open, close) * (1 - range * (clvPos * 0.5 + 0.15))).toFixed(2);
    const d = new Date(Date.UTC(2026, 5, 1) + i * 86400000).toISOString().slice(0, 10);
    out.push({ date: d, open, high, low, close, volume: vol, turnover: Math.round(vol * close) });
    px = close;
  }
  return out;
}

test('analyzeOrderBookMicrostructure exposes Deep-Book Illusion on real NABIL & CHCL live shapes', () => {
  // Real NABIL shape observed 2026-12-04 13:38 NPT: Raw OBIR -0.583, Top-5 actually +0.45 Bullish with 27-order support at 550
  const nabilDepth = {
    totalBidQty: 11856,
    totalAskQty: 45068,
    bids: [
      { price: 552, quantity: 46, orders: 2 },
      { price: 551, quantity: 315, orders: 3 },
      { price: 550.2, quantity: 10, orders: 1 },
      { price: 550.1, quantity: 300, orders: 1 },
      { price: 550, quantity: 4577, orders: 27 },
    ],
    asks: [
      { price: 554, quantity: 85, orders: 2 },
      { price: 554.6, quantity: 150, orders: 2 },
      { price: 554.7, quantity: 1000, orders: 1 },
      { price: 554.9, quantity: 50, orders: 1 },
      { price: 555, quantity: 695, orders: 7 },
    ],
  };
  const mNabil = analyzeOrderBookMicrostructure({ marketDepth: nabilDepth, ltp: 553 });
  assert.ok(mNabil.rawObir < -0.5, 'Raw OBIR should reflect heavy deep ask book');
  assert.ok(mNabil.top5Obir > 0.4, 'Top-5 executable OBIR must detect bullish near-touch book');
  assert.equal(mNabil.isRawObirInverted, true, 'Must flag Raw OBIR inversion');
  assert.equal(mNabil.organicBidSupport?.price, 550, 'Must identify 27-order organic bid support at 550');

  // Real CHCL shape: Raw OBIR +0.506, Top-5 actually -0.29 Bearish
  const chclDepth = {
    totalBidQty: 46557,
    totalAskQty: 15275,
    bids: [
      { price: 328.9, quantity: 500, orders: 1 },
      { price: 328.8, quantity: 512, orders: 2 },
      { price: 328.7, quantity: 25, orders: 1 },
      { price: 328.6, quantity: 500, orders: 1 },
      { price: 328.5, quantity: 850, orders: 3 },
    ],
    asks: [
      { price: 329.6, quantity: 291, orders: 1 },
      { price: 329.7, quantity: 200, orders: 1 },
      { price: 329.8, quantity: 344, orders: 2 },
      { price: 329.9, quantity: 290, orders: 2 },
      { price: 330, quantity: 3195, orders: 8 },
    ],
  };
  const mChcl = analyzeOrderBookMicrostructure({ marketDepth: chclDepth, ltp: 329 });
  assert.ok(mChcl.rawObir > 0.45);
  assert.ok(mChcl.top5Obir < -0.25);
  assert.equal(mChcl.isRawObirInverted, true);
  assert.equal(mChcl.organicAskResistance?.price, 330);
});

test('analyzeOrderBookMicrostructure detects single-order ask cap and wall-pull spoof in depthHistory', () => {
  const depth = {
    totalBidQty: 15000,
    totalAskQty: 12000,
    bids: [
      { price: 359, quantity: 210, orders: 2 },
      { price: 358, quantity: 400, orders: 4 },
      { price: 357.5, quantity: 800, orders: 3 },
    ],
    asks: [
      { price: 360, quantity: 2496, orders: 1 },
      { price: 361, quantity: 360, orders: 2 },
    ],
  };
  const prevSnap = {
    ts: Date.now() - 40000,
    bids: [
      { price: 359, quantity: 210, orders: 2 },
      { price: 358, quantity: 400, orders: 4 },
      { price: 357.5, quantity: 10500, orders: 2 }, // Huge bid wall vanished from 10500 -> 800!
    ],
    asks: depth.asks,
  };
  const m = analyzeOrderBookMicrostructure({
    marketDepth: depth,
    depthHistory: [prevSnap],
    floorsheet: [
      { rate: 359, qty: 300 },
      { rate: 359, qty: 200 },
    ],
    ltp: 359,
  });
  assert.ok(m.askWalls.length >= 1 && m.askWalls[0].price === 360, 'Must detect 1-order 2496-share ask cap at 360');
  assert.equal(m.wallPulledWarning, true, 'Must detect vanished 10,500 bid wall');
  assert.ok(m.signedCvd.netQty < 0, 'Trades hitting bestBid 359 must register negative signed CVD');
});

test('evaluateMarketDepthDecision announces BUY_NOW for A+ Tier-A Fresh Entry and DO_NOT_BUY on 5D Distribution or LH/LL', () => {
  const candles = makeCandles({ mode: 'quiet_coil', startPrice: 340 });
  const ltp = candles[candles.length - 1].close;
  const goodDepth = {
    totalBidQty: 18000,
    totalAskQty: 12000,
    isOffMarket: false,
    bids: [
      { price: +(ltp - 0.5).toFixed(1), quantity: 1200, orders: 6 },
      { price: +(ltp - 1.0).toFixed(1), quantity: 4200, orders: 14 },
    ],
    asks: [
      { price: +(ltp + 0.5).toFixed(1), quantity: 600, orders: 4 },
      { price: +(ltp + 1.0).toFixed(1), quantity: 900, orders: 5 },
    ],
  };
  const broker5D = { bcr3BuyPct: 42, bcr3SellPct: 24, smartMoneyNetFlowPct: 16, avgBuyingPrice: ltp * 0.995, top3RetentionPct: 68 };
  const broker15D = { bcr3BuyPct: 45, bcr3SellPct: 25, smartMoneyNetFlowPct: 14, avgBuyingPrice: ltp * 0.99, top3RetentionPct: 58 };
  const broker30D = { bcr3BuyPct: 40, bcr3SellPct: 26, smartMoneyNetFlowPct: 10, avgBuyingPrice: ltp * 0.98, top3RetentionPct: 52 };

  const resBuy = evaluateMarketDepthDecision({
    symbol: 'JBBL',
    stock: { symbol: 'JBBL', ltp, volume: 22000, turnover: 8000000, sector: 'Development Bank' },
    marketDepth: goodDepth,
    floorsheet: [{ rate: +(ltp + 0.5).toFixed(1), qty: 800 }, { rate: +(ltp + 0.5).toFixed(1), qty: 500 }],
    broker5D,
    broker15D,
    broker30D,
    candles,
    marketStatus: { isOpen: true, session: 'CONTINUOUS' },
    holding: { isHolding: false },
    fundamentals: { eps: 18.5 },
  });
  assert.equal(resBuy.action, 'BUY_NOW', `Expected BUY_NOW, got ${resBuy.action}: ${resBuy.reasons.join('; ')}`);
  assert.equal(resBuy.confidence, 'HIGH');
  assert.ok(resBuy.levels.limitBid > 0 && resBuy.levels.closingStopLoss < ltp);

  // Veto test 1: 5D Distribution must force DO_NOT_BUY even if 15D looks bullish
  const resDist = evaluateMarketDepthDecision({
    symbol: 'JBBL',
    stock: { symbol: 'JBBL', ltp, volume: 22000, turnover: 8000000, sector: 'Development Bank' },
    marketDepth: goodDepth,
    broker5D: { bcr3BuyPct: 20, bcr3SellPct: 48, smartMoneyNetFlowPct: -22, avgBuyingPrice: ltp },
    broker15D,
    broker30D,
    candles,
    marketStatus: { isOpen: true, session: 'CONTINUOUS' },
    holding: { isHolding: false },
    fundamentals: { eps: 18.5 },
  });
  assert.equal(resDist.action, 'DO_NOT_BUY');

  // Veto test 2: LH/LL Downtrend must block BUY_NOW
  const downCandles = makeCandles({ mode: 'lh_ll_downtrend', startPrice: 400 });
  const downLtp = downCandles[downCandles.length - 1].close;
  const resDown = evaluateMarketDepthDecision({
    symbol: 'JBBL',
    stock: { symbol: 'JBBL', ltp: downLtp, volume: 40000, turnover: 9000000, sector: 'Development Bank' },
    marketDepth: goodDepth,
    broker5D,
    broker15D: { ...broker15D, avgBuyingPrice: downLtp },
    broker30D,
    candles: downCandles,
    marketStatus: { isOpen: true, session: 'CONTINUOUS' },
    holding: { isHolding: false },
    fundamentals: { eps: 18.5 },
  });
  assert.notEqual(resDown.action, 'BUY_NOW', 'LH/LL downtrend must not announce BUY_NOW');
});

test('evaluateMarketDepthDecision announces TRIM_PARTIAL, FULL_EXIT (with slippage warning), and ADD_ON_RETEST for holders', () => {
  // 1. Overbought ADX > 40 / RSI >= 70 -> TRIM_PARTIAL
  const rallyCandles = makeCandles({ mode: 'adx_overbought_rally', startPrice: 300 });
  const rallyLtp = rallyCandles[rallyCandles.length - 1].close;
  const resTrim = evaluateMarketDepthDecision({
    symbol: 'CHCL',
    stock: { symbol: 'CHCL', ltp: rallyLtp, volume: 75000, turnover: 25000000, sector: 'Hydropower' },
    marketDepth: {
      totalBidQty: 15000, totalAskQty: 15000, isOffMarket: false,
      bids: [{ price: rallyLtp - 1, quantity: 3000, orders: 10 }],
      asks: [{ price: rallyLtp + 1, quantity: 3500, orders: 8 }],
    },
    broker5D: { bcr3BuyPct: 35, bcr3SellPct: 30, smartMoneyNetFlowPct: 5, avgBuyingPrice: rallyLtp * 0.89 },
    broker15D: { bcr3BuyPct: 40, bcr3SellPct: 26, smartMoneyNetFlowPct: 12, avgBuyingPrice: rallyLtp * 0.88, top3RetentionPct: 50 },
    candles: rallyCandles,
    marketStatus: { isOpen: true, session: 'CONTINUOUS' },
    holding: { isHolding: true, kitta: 500, wacc: 310, holdingPeriod: 'SHORT_TERM' },
    fundamentals: { eps: 22 },
  });
  assert.equal(resTrim.action, 'TRIM_PARTIAL');
  assert.ok(resTrim.netPnlSummary.netProfit > 0, 'Must compute net profit after NEPSE fees & CGT');

  // 2. 5D Distribution + Breakdown below 10D Low + CMF < 0 -> FULL_EXIT + Slippage warning for large kitta
  const breakCandles = makeCandles({ mode: 'breakdown_10d_low', startPrice: 360 });
  const breakLtp = breakCandles[breakCandles.length - 1].close;
  const resExit = evaluateMarketDepthDecision({
    symbol: 'JBBL',
    stock: { symbol: 'JBBL', ltp: breakLtp, volume: 65000, turnover: 20000000, sector: 'Development Bank' },
    marketDepth: {
      totalBidQty: 1200, totalAskQty: 9000, isOffMarket: false,
      bids: [{ price: breakLtp - 1, quantity: 400, orders: 3 }],
      asks: [{ price: breakLtp + 1, quantity: 5000, orders: 6 }],
    },
    broker5D: { bcr3BuyPct: 18, bcr3SellPct: 52, smartMoneyNetFlowPct: -24, avgBuyingPrice: breakLtp * 1.06 },
    broker15D: { bcr3BuyPct: 25, bcr3SellPct: 44, smartMoneyNetFlowPct: -12, avgBuyingPrice: breakLtp * 1.07, top3RetentionPct: 30 },
    candles: breakCandles,
    marketStatus: { isOpen: true, session: 'CONTINUOUS' },
    holding: { isHolding: true, kitta: 2000, wacc: 350, holdingPeriod: 'SHORT_TERM' },
    fundamentals: { eps: 15 },
  });
  assert.equal(resExit.action, 'FULL_EXIT');
  assert.ok(resExit.slippageWarning, 'Holding 2000 kitta vs 400 top-5 bid depth must trigger slippage warning');

  // 3. Holder in profit on quiet Tier-A retest -> ADD_ON_RETEST
  const coilCandles = makeCandles({ mode: 'quiet_coil', startPrice: 340 });
  const coilLtp = coilCandles[coilCandles.length - 1].close;
  const resAdd = evaluateMarketDepthDecision({
    symbol: 'JBBL',
    stock: { symbol: 'JBBL', ltp: coilLtp, volume: 18000, turnover: 6500000, sector: 'Development Bank' },
    marketDepth: {
      totalBidQty: 18000, totalAskQty: 12000, isOffMarket: false,
      bids: [{ price: +(coilLtp - 0.5).toFixed(1), quantity: 3500, orders: 12 }],
      asks: [{ price: +(coilLtp + 0.5).toFixed(1), quantity: 1000, orders: 4 }],
    },
    broker5D: { bcr3BuyPct: 42, bcr3SellPct: 24, smartMoneyNetFlowPct: 16, avgBuyingPrice: coilLtp * 0.995, top3RetentionPct: 68 },
    broker15D: { bcr3BuyPct: 45, bcr3SellPct: 25, smartMoneyNetFlowPct: 14, avgBuyingPrice: coilLtp * 0.99, top3RetentionPct: 58 },
    broker30D: { bcr3BuyPct: 40, bcr3SellPct: 26, smartMoneyNetFlowPct: 10, avgBuyingPrice: coilLtp * 0.98, top3RetentionPct: 52 },
    candles: coilCandles,
    marketStatus: { isOpen: true, session: 'CONTINUOUS' },
    holding: { isHolding: true, kitta: 300, wacc: +(coilLtp * 0.96).toFixed(1), holdingPeriod: 'SHORT_TERM' },
    fundamentals: { eps: 18.5 },
  });
  assert.equal(resAdd.action, 'ADD_ON_RETEST', `Expected ADD_ON_RETEST, got ${resAdd.action}`);

  // 4. Non-equity debenture must be vetoed cleanly
  const resDeb = evaluateMarketDepthDecision({
    symbol: 'RBBD89',
    stock: { symbol: 'RBBD89', ltp: 1020, sector: 'Corporate Debenture' },
    marketDepth: { bids: [], asks: [], isOffMarket: true },
    candles: makeCandles({ mode: 'quiet_coil', startPrice: 1000 }),
    marketStatus: { isOpen: false, session: 'POST_MARKET' },
    holding: { isHolding: false },
  });
  assert.equal(resDeb.action, 'DO_NOT_BUY');
  assert.equal(resDeb.sessionMode, 'OFF_MARKET_AMO');
});
