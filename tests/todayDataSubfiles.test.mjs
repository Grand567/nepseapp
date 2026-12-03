// tests/todayDataSubfiles.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import zlib from 'zlib';
import {
  compileTodayStaticAnalytics,
  readTodayStaticAnalytics,
  initTodayTickStream,
  readTodayTickStream,
  ingestLiveTick,
  ingestLiveMarketSnapshotTicks,
  tickEventEmitter,
  TODAY_STATIC_ANALYTICS_JSON,
  TODAY_STATIC_ANALYTICS_GZ,
  TODAY_TICK_BY_TICK_JSON,
  TODAY_TICK_BY_TICK_GZ
} from '../proxy/utils/todayDataEngine.mjs';
import { formatNptDateIso, isNepseTradingDay, latestTradingSession } from '../src/utils/nepseCalendar.js';

test('Today Data Sub-Files: Compilation, Persistence & Statistical Precision', async (t) => {
  await t.test('Sub-File 1: today_static_analytics.json exists and has valid short/long term schemas', () => {
    const staticData = readTodayStaticAnalytics();
    assert.ok(staticData, 'Static analytics data must exist');
    assert.equal(staticData.file_type, 'TODAY_STATIC_ANALYTICS_SUBFILE');
    assert.ok(staticData.total_scrips > 0, 'Must contain compiled scrips');

    // Verify BARUN as canonical benchmark
    const barun = staticData.scrips.BARUN;
    assert.ok(barun, 'BARUN must be present in static analytics');
    
    // Check Short-Term Static
    const st = barun.short_term_static;
    assert.ok(st, 'Short term static object must exist');
    assert.ok(st.eod_price_reference.prev_close > 0, 'prev_close must be positive');
    assert.ok(st.eod_price_reference.circuit_ceiling > st.eod_price_reference.prev_close, 'Circuit ceiling must exceed prev_close');
    assert.ok(st.eod_price_reference.statistical_calculation, 'Calculation formula must be provided');
    assert.ok(st.eod_price_reference.interpretation, 'Interpretation must be provided');

    // Check Pivots
    assert.ok(st.pivot_points.classic.pp > 0, 'Classic pivot must exist');
    assert.ok(st.pivot_points.classic.r1 >= st.pivot_points.classic.pp, 'R1 must exceed PP');
    assert.ok(st.pivot_points.classic.s1 <= st.pivot_points.classic.pp, 'S1 must be below PP');
    assert.ok(st.pivot_points.camarilla.h4 > 0, 'Camarilla H4 must exist');

    // Check Oscillators & Risk
    assert.ok(st.volatility_and_risk.atr_14 > 0, 'ATR 14 must be positive');
    assert.ok(st.volatility_and_risk.min_stop_loss_distance > 0, 'Stop loss distance must be positive');
    assert.ok(st.daily_oscillators.rsi_14 >= 0 && st.daily_oscillators.rsi_14 <= 100, 'RSI must be between 0 and 100');
    assert.ok(st.daily_oscillators.ema_20 > 0, 'EMA 20 must be positive');

    // Check Smart Money 5D
    assert.ok(st.smart_money_5d_flow.bcr3_buy_pct >= 0, 'BCR3 must be defined');
    assert.ok(st.smart_money_5d_flow.operator_cost_floor > 0, 'Operator floor must be defined');
    assert.ok(st.smart_money_5d_flow.volume_profile_5d.poc_price > 0, 'POC price must be defined');

    // Check Long-Term Static
    const lt = barun.long_term_static;
    assert.ok(lt, 'Long term static object must exist');
    assert.equal(lt.corporate_capital_structure.face_value_npr, 100, 'Face value must be 100');
    assert.ok(lt.corporate_capital_structure.paid_up_capital_npr > 0, 'Paid up capital must be positive');
    assert.ok(lt.audited_quarterly_fundamentals.book_value_per_share > 0, 'BVPS must be positive');
    assert.ok(lt.valuation_models.graham_intrinsic_value > 0, 'Graham intrinsic value must be positive');
    assert.equal(lt.macro_10y_seasonality.seasonality_matrix_12m.length, 12, '12-month BS seasonality must be present');
    assert.ok(lt.statutory_regulatory_fees.sebon_fee_pct === 0.015, 'SEBON fee must be 0.015%');
    assert.ok(lt.statutory_regulatory_fees.circuit_limit_pct === 15.0, 'Circuit limit must be 15%');
  });

  await t.test('Sub-File 2: today_tick_by_tick.json handles dynamic ticks and level-2 depth', () => {
    initTodayTickStream();
    ingestLiveTick('NABIL', {
      ltp: 548.0,
      open: 545.0,
      high: 550.0,
      low: 544.0,
      prev_close: 544.0,
      volume: 45000,
      turnover: 24650000,
      trades: 350,
      bids: [{ price: 548.0, qty: 1000, orders: 2 }],
      asks: [{ price: 549.0, qty: 800, orders: 1 }],
      contracts: [{ contract_no: 101, buyer_broker: 58, seller_broker: 34, rate: 548.0, qty: 1000, amount: 548000 }]
    });

    const stream = readTodayTickStream();
    assert.equal(stream.file_type, 'TODAY_TICK_BY_TICK_STREAM_SUBFILE');
    const nabilTick = stream.ticks.NABIL;
    assert.ok(nabilTick, 'NABIL tick must be recorded');
    assert.equal(nabilTick.quote.ltp, 548.0);
    assert.equal(nabilTick.level2_depth.spread_npr, 1.0);
    assert.equal(nabilTick.recent_contract_stream[0].trade_type, 'Whale');
  });

  await t.test('SSE Real-Time EventEmitter broadcasts live ticks', (context, done) => {
    const testSymbol = 'HDL';
    const listener = (tickObj) => {
      if (tickObj.symbol === testSymbol) {
        assert.equal(tickObj.quote.ltp, 1285.0);
        tickEventEmitter.off('tick', listener);
        done();
      }
    };
    tickEventEmitter.on('tick', listener);

    ingestLiveTick(testSymbol, {
      ltp: 1285.0,
      open: 1270.0,
      prev_close: 1275.0,
      volume: 12000,
      turnover: 15400000
    });
  });

  await t.test('Both sub-files exist on disk in uncompressed and .gz formats', () => {
    assert.ok(fs.existsSync(TODAY_STATIC_ANALYTICS_JSON), 'today_static_analytics.json exists');
    assert.ok(fs.existsSync(TODAY_STATIC_ANALYTICS_GZ), 'today_static_analytics.json.gz exists');
    assert.ok(fs.existsSync(TODAY_TICK_BY_TICK_JSON), 'today_tick_by_tick.json exists');
    assert.ok(fs.existsSync(TODAY_TICK_BY_TICK_GZ), 'today_tick_by_tick.json.gz exists');
  });

  await t.test('Stale tick stream session_date rolls over automatically to active trading session', () => {
    const now = new Date();
    const expectedSession = isNepseTradingDay(now)
      ? formatNptDateIso(now)
      : latestTradingSession(now, false);

    // Seed a stale tick stream from a past session date (simulating cold-start / missed 10:45 AM pre-market window)
    initTodayTickStream('2026-11-17');
    const stalePayload = JSON.parse(fs.readFileSync(TODAY_TICK_BY_TICK_JSON, 'utf8'));
    assert.equal(stalePayload.session_date, '2026-11-17');

    // Reading the tick stream must detect the stale session_date and roll over automatically
    const freshStream = readTodayTickStream();
    assert.equal(freshStream.session_date, expectedSession, 'Stale tick stream must roll over to active session_date');
    assert.deepEqual(freshStream.ticks, {}, 'Rolled-over tick stream must start with empty ticks');

    // Persisted disk files must also reflect the rolled-over session_date
    const diskJson = JSON.parse(fs.readFileSync(TODAY_TICK_BY_TICK_JSON, 'utf8'));
    const diskGz = JSON.parse(zlib.gunzipSync(fs.readFileSync(TODAY_TICK_BY_TICK_GZ)).toString('utf8'));
    assert.equal(diskJson.session_date, expectedSession);
    assert.equal(diskGz.session_date, expectedSession);
  });

  await t.test('ingestLiveMarketSnapshotTicks ingests changed scrips and skips unchanged duplicates', () => {
    initTodayTickStream();
    const first = ingestLiveMarketSnapshotTicks([
      { symbol: 'NABIL', ltp: 556.1, open: 552, high: 558, low: 550, prevClose: 553, volume: 12000, turnover: 6673200 },
      { symbol: 'SHIVM', ltp: 540, open: 535, high: 542, low: 534, prevClose: 536, volume: 25000, turnover: 13500000 },
      { symbol: '', ltp: 0 },
    ]);
    assert.equal(first.updatedCount, 2);

    const stream1 = readTodayTickStream();
    assert.equal(stream1.active_scrips_count, 2);
    assert.equal(stream1.total_ticks_ingested, 2);
    assert.equal(stream1.ticks.NABIL.quote.ltp, 556.1);

    // Unchanged snapshot must not double-count ticks
    const second = ingestLiveMarketSnapshotTicks([
      { symbol: 'NABIL', ltp: 556.1, open: 552, high: 558, low: 550, prevClose: 553, volume: 12000, turnover: 6673200 },
      { symbol: 'SHIVM', ltp: 540, open: 535, high: 542, low: 534, prevClose: 536, volume: 25000, turnover: 13500000 },
    ]);
    assert.equal(second.updatedCount, 0);

    // Changed NABIL tick must update only NABIL
    const third = ingestLiveMarketSnapshotTicks([
      { symbol: 'NABIL', ltp: 557.0, open: 552, high: 558, low: 550, prevClose: 553, volume: 12500, turnover: 6951700 },
      { symbol: 'SHIVM', ltp: 540, open: 535, high: 542, low: 534, prevClose: 536, volume: 25000, turnover: 13500000 },
    ]);
    assert.equal(third.updatedCount, 1);
    const stream2 = readTodayTickStream();
    assert.equal(stream2.total_ticks_ingested, 3);
    assert.equal(stream2.ticks.NABIL.quote.ltp, 557.0);
  });
});
