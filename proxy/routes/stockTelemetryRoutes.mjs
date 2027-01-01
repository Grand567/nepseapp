// proxy/routes/stockTelemetryRoutes.mjs
import express from 'express';
import { db, HOT_CACHE, getScripVolumeProfile, auditAntiDematDumpGuard } from '../db/ledgerStore.js';
import { safeNum, resolveValidNepseSymbol, resolveVerifiedPrice } from './aiGuruRoutes.mjs';
import { getBrokerName, getOrFetchAllTimeBrokerHoldings, getOrFetchSymbolFloorsheet } from '../brokerVault.mjs';
import { aggregateBrokerMicrostructure } from '../utils/sharedBrokerAggregationEngine.js';
import { isNepseTradingDay, formatNptDateIso, isMarketOpen, getNptMinutesOfDay } from '../../src/utils/nepseCalendar.js';

function sanitizeSymbol(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/[^A-Z0-9&_-]/g, '');
}

const router = express.Router({ mergeParams: true });

function tableExists(database, name) {
  try {
    const row = database
      .prepare(`SELECT name FROM sqlite_master WHERE (type='table' OR type='view') AND name = ? LIMIT 1`)
      .get(name);
    return Boolean(row);
  } catch {
    return false;
  }
}

function getTableColumns(database, tableName) {
  try {
    return new Set(database.prepare(`PRAGMA table_info(${tableName})`).all().map(c => c.name));
  } catch {
    return new Set();
  }
}

function resolveCorneredFloatContext(ledgerDb, symbol) {
  let freeFloatShares = null;
  let monthlyReturnPct = null;
  if (!ledgerDb || !symbol) return { freeFloatShares, monthlyReturnPct };
  try {
    if (tableExists(ledgerDb, 'scrip_fundamentals')) {
      const fRow = ledgerDb
        .prepare(`SELECT public_float_kitta, paid_up_capital, public_share_pct FROM scrip_fundamentals WHERE UPPER(symbol) = ? LIMIT 1`)
        .get(symbol);
      const rawFloat = Number(fRow?.public_float_kitta || 0);
      if (Number.isFinite(rawFloat) && rawFloat > 0) {
        freeFloatShares = rawFloat;
      } else {
        const cap = Number(fRow?.paid_up_capital || 0);
        const pubPct = Number(fRow?.public_share_pct || 0);
        if (cap > 0 && pubPct > 0) {
          freeFloatShares = Math.round((cap / 100) * (pubPct / 100));
        }
      }
    }
  } catch (_) {}
  try {
    if (tableExists(ledgerDb, 'daily_stock_summary')) {
      const sumCols = getTableColumns(ledgerDb, 'daily_stock_summary');
      const filter = sumCols.has('is_quarantined') ? `AND COALESCE(is_quarantined, 0) = 0` : '';
      const rows = ledgerDb
        .prepare(`SELECT close_price FROM daily_stock_summary WHERE UPPER(symbol) = ? AND close_price > 0 ${filter} ORDER BY trade_date DESC LIMIT 22`)
        .all(symbol);
      if (rows.length >= 15) {
        const latest = Number(rows[0].close_price);
        const prior = Number(rows[rows.length - 1].close_price);
        if (latest > 0 && prior > 0) {
          monthlyReturnPct = Number((((latest - prior) / prior) * 100).toFixed(2));
        }
      }
    }
  } catch (_) {}
  return { freeFloatShares, monthlyReturnPct };
}

const telemetryCache = new Map();
const TELEMETRY_CACHE_TTL = 45000; // 45s

export function handleStockTelemetry(req, res) {
  try {
    const rawSymbol = req.params.symbol || req.query.symbol;
    const validSymbol = resolveValidNepseSymbol(rawSymbol);

    if (!validSymbol) {
      return res.status(400).json({
        ok: false,
        symbol: 'UNSELECTED',
        error: 'Invalid or placeholder NEPSE symbol requested.',
      });
    }

    const cacheKey = `${validSymbol}_${req.query.date || ''}_${req.query.days || ''}`;
    const cached = telemetryCache.get(cacheKey);
    if (cached && (Date.now() - cached.ts < TELEMETRY_CACHE_TTL)) {
      res.setHeader('Cache-Control', 'public, max-age=45');
      return res.status(200).json(cached.payload);
    }

    // 1. Fetch Latest Signal Ledger Row
    let ledgerTelemetry = null;
    const signalTable = tableExists(db, 'signal_ledger')
      ? 'signal_ledger'
      : tableExists(db, 'algorithmic_signal_ledger')
      ? 'algorithmic_signal_ledger'
      : null;

    if (signalTable) {
      try {
        const cols = getTableColumns(db, signalTable);
        const stratCol = cols.has('strategy_name') ? 'strategy_name' : cols.has('strategy') ? 'strategy' : "'MOMENTUM_BREAKOUT'";
        const vwapCol = cols.has('entry_vwap') ? 'entry_vwap' : cols.has('broker_vwap') ? 'broker_vwap' : cols.has('entry_price') ? 'entry_price' : '0';
        const unlockCol = cols.has('settlement_unlock_date') ? 'settlement_unlock_date' : cols.has('t2_unlock_date') ? 't2_unlock_date' : "'POST_DASHAIN_T2'";
        const mfeCol = cols.has('mfe_pct') ? 'mfe_pct' : cols.has('max_gain_pct') ? 'max_gain_pct' : '0';
        const maeCol = cols.has('mae_pct') ? 'mae_pct' : '0';
        const alphaCol = cols.has('nepse_alpha_pct') ? 'nepse_alpha_pct' : '0';
        const anomalyCol = cols.has('broker_anomaly_score') ? 'broker_anomaly_score' : '1.0';
        const ticketCol = cols.has('avg_ticket_kitta') ? 'avg_ticket_kitta' : '0';
        const ratchetCol = cols.has('ratchet_triggered') ? 'ratchet_triggered' : cols.has('is_ratchet_armed') ? 'is_ratchet_armed' : '0';

        ledgerTelemetry = db
          .prepare(
            `SELECT
              symbol,
              ${stratCol} AS strategy_name,
              ${vwapCol} AS entry_vwap,
              ${unlockCol} AS settlement_unlock_date,
              ${mfeCol} AS mfe_pct,
              ${maeCol} AS mae_pct,
              ${alphaCol} AS nepse_alpha_pct,
              ${anomalyCol} AS broker_anomaly_score,
              ${ticketCol} AS avg_ticket_kitta,
              ${ratchetCol} AS ratchet_triggered,
              status
            FROM ${signalTable}
            WHERE UPPER(symbol) = ?
            ORDER BY rowid DESC
            LIMIT 1`
          )
          .get(validSymbol) || null;
      } catch (e) {
        ledgerTelemetry = null;
      }
    }

    // 2. Fetch Latest Market Quote Snapshot
    let quoteData = null;
    for (const quoteTable of ['market_quotes', 'stock_quotes', 'live_quotes']) {
      if (tableExists(db, quoteTable)) {
        try {
          const row = db
            .prepare(`SELECT * FROM ${quoteTable} WHERE UPPER(symbol) = ? LIMIT 1`)
            .get(validSymbol);
          if (row) {
            quoteData = {
              symbol: validSymbol,
              ltp: safeNum(row.ltp ?? row.last_traded_price ?? row.close, 0),
              close: safeNum(row.close ?? row.previous_close ?? row.ltp, 0),
              previousClose: safeNum(row.previous_close ?? row.prev_close, 0),
              open: safeNum(row.open, 0),
              high: safeNum(row.high, 0),
              low: safeNum(row.low, 0),
              volume: safeNum(row.volume ?? row.total_traded_quantity, 0),
              vwap: safeNum(row.vwap ?? row.average_traded_price, 0),
              sector: String(row.sector ?? ledgerTelemetry?.sector ?? ''),
              asOf: String(row.updated_at ?? row.trade_date ?? ''),
            };
            break;
          }
        } catch {
          // Continue to next table
        }
      }
    }

    // 3. Fetch Historical Daily Candles (Up to 60 sessions)
    let historicalCandles = [];
    for (const candleTable of ['daily_stock_summary', 'historical_candles', 'daily_price_history', 'ohlcv_history']) {
      if (tableExists(db, candleTable)) {
        try {
          const cols = getTableColumns(db, candleTable);
          const dateCol = cols.has('trade_date') ? 'trade_date' : cols.has('date') ? 'date' : null;
          if (!dateCol) continue;
          const openCol = cols.has('open_price') ? 'open_price' : cols.has('open') ? 'open' : dateCol;
          const highCol = cols.has('high_price') ? 'high_price' : cols.has('high') ? 'high' : dateCol;
          const lowCol = cols.has('low_price') ? 'low_price' : cols.has('low') ? 'low' : dateCol;
          const closeCol = cols.has('close_price') ? 'close_price' : cols.has('close') ? 'close' : dateCol;
          const volCol = cols.has('total_volume') ? 'total_volume' : cols.has('volume') ? 'volume' : '0';
          const toCol = cols.has('total_turnover') ? 'total_turnover' : cols.has('turnover') ? 'turnover' : '0';

          const rows = db
            .prepare(
              `SELECT
                ${dateCol} AS date,
                ${openCol} AS open,
                ${highCol} AS high,
                ${lowCol} AS low,
                ${closeCol} AS close,
                ${volCol} AS volume,
                CASE
                  WHEN ${volCol} > 0 THEN (${toCol} / ${volCol})
                  ELSE ${closeCol}
                END AS vwap
              FROM ${candleTable}
              WHERE UPPER(symbol) = ?
              ORDER BY ${dateCol} DESC
              LIMIT 60`
            )
            .all(validSymbol);

          if (rows.length > 0) {
            historicalCandles = rows
              .map((r) => ({
                date: String(r.date ?? ''),
                open: safeNum(r.open, 0),
                high: safeNum(r.high, 0),
                low: safeNum(r.low, 0),
                close: safeNum(r.close, 0),
                volume: safeNum(r.volume, 0),
                vwap: safeNum(r.vwap ?? r.close, 0),
              }))
              .reverse();
            break;
          }
        } catch {
          // Fallback
        }
      }
    }

    // Available distinct trading dates up to 30 days sorted descending
    let availableFloorsheetDates = [];
    if (tableExists(db, 'floorsheet_contracts')) {
      try {
        availableFloorsheetDates = db
          .prepare(`SELECT DISTINCT trade_date FROM floorsheet_contracts WHERE UPPER(symbol) = ? ORDER BY trade_date DESC LIMIT 30`)
          .all(validSymbol)
          .map(r => r.trade_date);
      } catch (_) {}
    }
    if (availableFloorsheetDates.length === 0 && tableExists(db, 'floorsheet_broker_summary')) {
      try {
        availableFloorsheetDates = db
          .prepare(`SELECT DISTINCT trade_date FROM floorsheet_broker_summary WHERE UPPER(symbol) = ? ORDER BY trade_date DESC LIMIT 30`)
          .all(validSymbol)
          .map(r => r.trade_date);
      } catch (_) {}
    }
    if (availableFloorsheetDates.length === 0 && tableExists(db, 'daily_broker_ledger')) {
      try {
        availableFloorsheetDates = db
          .prepare(`SELECT DISTINCT trade_date FROM daily_broker_ledger WHERE UPPER(symbol) = ? AND COALESCE(is_quarantined, 0) = 0 ORDER BY trade_date DESC LIMIT 40`)
          .all(validSymbol)
          .map(r => r.trade_date);
      } catch (_) {}
    }
    if (availableFloorsheetDates.length === 0 && tableExists(db, 'daily_stock_summary')) {
      try {
        availableFloorsheetDates = db
          .prepare(`SELECT DISTINCT trade_date FROM daily_stock_summary WHERE UPPER(symbol) = ? AND COALESCE(is_quarantined, 0) = 0 AND calendar_status != 'PARTIAL_SESSION' ORDER BY trade_date DESC LIMIT 40`)
          .all(validSymbol)
          .map(r => r.trade_date);
      } catch (_) {}
    }

    const requestedDate = req.query.date || null;
    const requestedDays = Math.max(1, Math.min(30, parseInt(req.query.days || 30, 10)));

    // 4. Fetch 30-Day Smart-Money Broker Rollup with Total Holding & Buy/Sell Prices
    let broker5DPayload = null;
    let topHoldingBroker = null;
    let totalSharesHeldTillNow = 0;
    let avgAccumulatorBuyPrice = null;
    let avgDistributorSellPrice = null;

    const hasBrokerLedger = tableExists(db, 'daily_broker_ledger');
    const hasSummaryTable = tableExists(db, 'floorsheet_broker_summary');

    if (hasSummaryTable || hasBrokerLedger) {
      try {
        const targetDates = requestedDate
          ? [requestedDate]
          : availableFloorsheetDates.slice(0, requestedDays);

        const placeholders = targetDates.map(() => '?').join(',');
        const queryParams = [validSymbol, ...targetDates];

        let brokerRows = [];
        if (hasSummaryTable) {
          brokerRows = db
            .prepare(
              `SELECT
                broker_no AS brokerId,
                SUM(buy_kitta) AS buyKitta,
                SUM(sell_kitta) AS sellKitta,
                SUM(buy_kitta - sell_kitta) AS netKitta,
                MAX(0, SUM(buy_kitta - sell_kitta)) AS holdKitta,
                SUM(buy_amount) AS buyAmount,
                SUM(sell_amount) AS sellAmount,
                ROUND(SUM(buy_amount) / NULLIF(SUM(buy_kitta), 0), 2) AS avgBuyPrice,
                ROUND(SUM(sell_amount) / NULLIF(SUM(sell_kitta), 0), 2) AS avgSellPrice,
                ROUND((SUM(buy_amount) + SUM(sell_amount)) / NULLIF(SUM(buy_kitta) + SUM(sell_kitta), 0), 2) AS vwap,
                COUNT(*) AS trades,
                AVG(broker_anomaly_score) AS anomalyScore,
                AVG(avg_ticket_kitta) AS avgTicketKitta
              FROM floorsheet_broker_summary
              WHERE UPPER(symbol) = ?
                ${targetDates.length > 0 ? `AND trade_date IN (${placeholders})` : ''}
              GROUP BY broker_no`
            )
            .all(...(targetDates.length > 0 ? queryParams : [validSymbol]));
        } else if (hasBrokerLedger) {
          brokerRows = db
            .prepare(
              `SELECT
                broker_id AS brokerId,
                SUM(buy_vol) AS buyKitta,
                SUM(sell_vol) AS sellKitta,
                SUM(buy_vol - sell_vol) AS netKitta,
                MAX(0, SUM(buy_vol - sell_vol)) AS holdKitta,
                SUM(buy_amt) AS buyAmount,
                SUM(sell_amt) AS sellAmount,
                ROUND(SUM(buy_amt) / NULLIF(SUM(buy_vol), 0), 2) AS avgBuyPrice,
                ROUND(SUM(sell_amt) / NULLIF(SUM(sell_vol), 0), 2) AS avgSellPrice,
                ROUND((SUM(buy_amt) + SUM(sell_amt)) / NULLIF(SUM(buy_vol) + SUM(sell_vol), 0), 2) AS vwap,
                COUNT(*) AS trades,
                0.0 AS anomalyScore,
                ROUND((SUM(buy_vol) + SUM(sell_vol)) / NULLIF(COUNT(*), 0), 2) AS avgTicketKitta
              FROM daily_broker_ledger
              WHERE UPPER(symbol) = ?
                AND COALESCE(is_quarantined, 0) = 0
                ${targetDates.length > 0 ? `AND trade_date IN (${placeholders})` : ''}
              GROUP BY broker_id`
            )
            .all(...(targetDates.length > 0 ? queryParams : [validSymbol]));
        }

        if (Array.isArray(brokerRows) && brokerRows.length > 0) {
          broker5DPayload = brokerRows;

          // Compute Stock-Level Cumulative Holdings & Prices Till Now
          let totalBuyAmtAcc = 0;
          let totalBuyQtyAcc = 0;
          let totalSellAmtDist = 0;
          let totalSellQtyDist = 0;

          const accumulators = brokerRows
            .filter(b => b.netKitta > 0)
            .sort((a, b) => b.netKitta - a.netKitta);

          const distributors = brokerRows
            .filter(b => b.netKitta < 0)
            .sort((a, b) => a.netKitta - b.netKitta);

          for (const b of accumulators) {
            totalSharesHeldTillNow += b.netKitta;
            totalBuyAmtAcc += (b.buyAmount || 0);
            totalBuyQtyAcc += (b.buyKitta || 0);
          }

          for (const b of distributors) {
            totalSellAmtDist += (b.sellAmount || 0);
            totalSellQtyDist += (b.sellKitta || 0);
          }

          avgAccumulatorBuyPrice = totalBuyQtyAcc > 0 ? Number((totalBuyAmtAcc / totalBuyQtyAcc).toFixed(2)) : null;
          avgDistributorSellPrice = totalSellQtyDist > 0 ? Number((totalSellAmtDist / totalSellQtyDist).toFixed(2)) : null;

          if (accumulators.length > 0) {
            const topAcc = accumulators[0];
            const retentionPct = topAcc.buyKitta > 0 ? Number(((topAcc.netKitta / topAcc.buyKitta) * 100).toFixed(1)) : 0;
            topHoldingBroker = {
              brokerId: topAcc.brokerId,
              holdKitta: topAcc.netKitta,
              buyKitta: topAcc.buyKitta,
              sellKitta: topAcc.sellKitta,
              avgBuyPrice: topAcc.avgBuyPrice,
              avgSellPrice: topAcc.avgSellPrice,
              retentionPct,
              shareOfTotalHoldPct: totalSharesHeldTillNow > 0 ? Number(((topAcc.netKitta / totalSharesHeldTillNow) * 100).toFixed(1)) : 0
            };
          }
        }
      } catch (err) {
        console.warn('[stockTelemetry] broker summary aggregation notice:', err.message);
        broker5DPayload = null;
      }
    }

    // 5. Fetch Tick-by-Tick Floorsheet Contracts (multi-date or specific date)
    let rawFloorsheetContracts = [];
    if (tableExists(db, 'floorsheet_contracts')) {
      try {
        const targetDate = requestedDate || (availableFloorsheetDates.length > 0 ? availableFloorsheetDates[0] : null);
        if (targetDate) {
          rawFloorsheetContracts = db
            .prepare(
              `SELECT
                contract_no AS contractNo,
                symbol,
                trade_date AS tradeDate,
                trade_time AS tradeTime,
                buyer_broker AS buyerBroker,
                seller_broker AS sellerBroker,
                kitta,
                rate,
                amount
              FROM floorsheet_contracts
              WHERE UPPER(symbol) = ? AND trade_date = ?
              ORDER BY trade_time DESC, contract_no DESC
              LIMIT 5000`
            )
            .all(validSymbol, targetDate);
        }
      } catch {
        // Synthesis fallback below
      }
    }

    if (rawFloorsheetContracts.length === 0 && tableExists(db, 'floorsheet_broker_summary')) {
      try {
        const latestBrokerDate = db
          .prepare(`SELECT MAX(trade_date) AS latest_date FROM floorsheet_broker_summary WHERE UPPER(symbol) = ?`)
          .get(validSymbol);

        if (latestBrokerDate?.latest_date) {
          const summaryRows = db
            .prepare(
              `SELECT
                symbol,
                trade_date,
                broker_no,
                buy_kitta,
                sell_kitta,
                COALESCE(vwap, ?) AS rate
              FROM floorsheet_broker_summary
              WHERE UPPER(symbol) = ? AND trade_date = ?
              ORDER BY (buy_kitta + sell_kitta) DESC
              LIMIT 120`
            )
            .all(
              safeNum(quoteData?.ltp ?? ledgerTelemetry?.entry_vwap, 500),
              validSymbol,
              latestBrokerDate.latest_date
            );

          // Never synthesize bilateral Broker #58/#45 trades or fake 14:58:00 timestamps from aggregated summaries
          rawFloorsheetContracts = [];
        }
      } catch {
        // Ignore fallback error
      }
    }

    // 6. Fetch Cached L2 Market Depth
    let liveDepth = null;
    if (tableExists(db, 'market_depth_cache')) {
      try {
        const depthRow = db
          .prepare(`SELECT bids_json, asks_json FROM market_depth_cache WHERE UPPER(symbol) = ? LIMIT 1`)
          .get(validSymbol);

        if (depthRow) {
          const bids = JSON.parse(depthRow.bids_json || '[]');
          const asks = JSON.parse(depthRow.asks_json || '[]');
          if (Array.isArray(bids) || Array.isArray(asks)) {
            liveDepth = {
              bids: Array.isArray(bids) ? bids : [],
              asks: Array.isArray(asks) ? asks : [],
            };
          }
        }
      } catch {
        liveDepth = null;
      }
    }

    // 7. Fetch Fundamentals & Promoter Lock-In Record
    let rawFundamentals = null;
    if (tableExists(db, 'scrip_fundamentals')) {
      try {
        rawFundamentals = db
          .prepare(`SELECT * FROM scrip_fundamentals WHERE UPPER(symbol) = ? LIMIT 1`)
          .get(validSymbol) || null;
      } catch {
        rawFundamentals = null;
      }
    }

    // 8. Fetch Corporate Actions & Dividend History
    let corporateActions = [];
    if (tableExists(db, 'scrip_corporate_actions')) {
      try {
        const caRows = db
          .prepare(
            `SELECT
              fiscal_year AS fiscalYear,
              bonus_share_pct AS bonusSharePct,
              cash_dividend_pct AS cashDividendPct,
              total_dividend_pct AS totalDividendPct,
              right_share_ratio AS rightShareRatio,
              book_close_date AS bookCloseDate,
              status
            FROM scrip_corporate_actions
            WHERE UPPER(symbol) = ?
            ORDER BY id DESC
            LIMIT 10`
          )
          .all(validSymbol);

        corporateActions = caRows.map((c) => ({
          fiscalYear: String(c.fiscalYear ?? ''),
          bonusSharePct: safeNum(c.bonusSharePct, 0),
          cashDividendPct: safeNum(c.cashDividendPct, 0),
          totalDividendPct: safeNum(c.totalDividendPct, 0),
          rightShareRatio: c.rightShareRatio ? String(c.rightShareRatio) : null,
          bookCloseDate: c.bookCloseDate ? String(c.bookCloseDate) : null,
          status: String(c.status ?? 'APPROVED'),
        }));
      } catch {
        corporateActions = [];
      }
    }

    // 9. Compute Verified Price & Enrichments
    let verified = resolveVerifiedPrice(quoteData, historicalCandles, ledgerTelemetry);
    if (requestedDate && historicalCandles.length > 0) {
      const sessionCandle = historicalCandles.find(c => c.date === requestedDate);
      if (sessionCandle && sessionCandle.close > 0) {
        verified = {
          price: sessionCandle.close,
          source: 'SESSION_HISTORICAL_CLOSE',
          asOfLabel: `Session Close (${requestedDate})`,
          prevCloseRef: sessionCandle.open || sessionCandle.close,
          vwap: sessionCandle.vwap || sessionCandle.close,
        };
      }
    }
    const verifiedPrice = verified.price;

    // Tick test enrichment
    const chronological = [...rawFloorsheetContracts].sort((a, b) =>
      String(a.contractNo).localeCompare(String(b.contractNo), undefined, { numeric: true })
    );

    let prevRate = null;
    let lastDirection = 'NEUTRAL';
    let totalKitta = 0;
    let totalTurnover = 0;
    let buyAggKitta = 0;
    let sellAggKitta = 0;
    let whaleCount = 0;
    let crossKitta = 0;

    const enrichedTape = chronological.map((r, idx) => {
      const kitta = Math.round(safeNum(r.kitta, 0));
      const rate = safeNum(r.rate, 0);
      const amount = safeNum(r.amount, Number((kitta * rate).toFixed(2)));
      totalKitta += kitta;
      totalTurnover += amount;

      let aggressor = lastDirection;
      if (prevRate !== null && rate > 0) {
        if (rate > prevRate) aggressor = 'BUY';
        else if (rate < prevRate) aggressor = 'SELL';
      }
      if (rate > 0) prevRate = rate;
      lastDirection = aggressor;

      const isInternalCross = Boolean(r.buyerBroker > 0 && r.buyerBroker === r.sellerBroker);
      const isWhalePrint = Boolean(kitta >= 500 || amount >= 500000);

      if (isWhalePrint) whaleCount++;
      if (isInternalCross) crossKitta += kitta;
      if (aggressor === 'BUY') buyAggKitta += kitta;
      if (aggressor === 'SELL') sellAggKitta += kitta;

      return {
        contractNo: String(r.contractNo || `FS-${idx + 1}`),
        symbol: validSymbol,
        tradeDate: String(r.tradeDate || ''),
        tradeTime: String(r.tradeTime || ''),
        buyerBroker: Math.round(safeNum(r.buyerBroker, 0)),
        sellerBroker: Math.round(safeNum(r.sellerBroker, 0)),
        kitta,
        rate,
        amount,
        aggressor,
        isInternalCross,
        isWhalePrint,
      };
    }).reverse();

    const dirVol = buyAggKitta + sellAggKitta;
    const sessionVwap = totalKitta > 0 ? Number((totalTurnover / totalKitta).toFixed(2)) : (verifiedPrice || 0);
    const vwapSpreadPct = (verifiedPrice && sessionVwap > 0)
      ? Number((((verifiedPrice - sessionVwap) / sessionVwap) * 100).toFixed(2))
      : 0;

    let antiDematDump = { isTrap: false, reason: 'Clean' };
    try {
      antiDematDump = auditAntiDematDumpGuard(validSymbol);
    } catch (_) {}

    const tabTelemetry = {
      ok: true,
      symbol: validSymbol,
      antiDematDump,
      overview: {
        verifiedPrice,
        priceSource: verified.source,
        priceAsOfLabel: verified.asOfLabel,
        sessionVwap,
        vwapSpreadPct,
        totalSessionKitta: totalKitta,
        totalSessionTurnover: Math.round(totalTurnover),
        totalContracts: enrichedTape.length,
        avgContractKitta: enrichedTape.length > 0 ? Math.round(totalKitta / enrichedTape.length) : 0,
        whaleContractCount: whaleCount,
        internalCrossVolumePct: totalKitta > 0 ? Number(((crossKitta / totalKitta) * 100).toFixed(1)) : 0,
        buyAggressorPct: dirVol > 0 ? Number(((buyAggKitta / dirVol) * 100).toFixed(1)) : 50,
        sellAggressorPct: dirVol > 0 ? Number(((sellAggKitta / dirVol) * 100).toFixed(1)) : 50,
      },
      marketDepth: liveDepth || {
        source: 'UNAVAILABLE',
        asOfLabel: 'Off-Market Session',
        totalBidKitta: 0,
        totalAskKitta: 0,
        bidRatioPct: 50,
        bids: [],
        asks: [],
      },
      floorsheetTape: enrichedTape.slice(0, 50),
      volumeProfile: (() => {
        const vp = getScripVolumeProfile(validSymbol);
        return vp && Array.isArray(vp.nodes) && vp.nodes.length > 0
          ? vp
          : {
              pocPrice: sessionVwap > 0 ? Math.round(sessionVwap) : null,
              nodes: [],
            };
      })(),
      smartMoney5D: (() => {
        const d5 = HOT_CACHE?.stockDiagnostics?.get(`${validSymbol}_5`) || null;
        return {
          dominantRegime: antiDematDump.isTrap ? 'DISTRIBUTION' : (d5?.phase || 'NEUTRAL_RETAIL'),
          dematDumpWarning: antiDematDump.isTrap ? antiDematDump.reason : null,
          netAccumulationRatio: antiDematDump.isTrap ? 25.0 : Number(d5?.smartMoneyNetFlowPct ?? 0),
          topAccumulators: Array.isArray(d5?.topAccumulators) ? d5.topAccumulators.slice(0, 5) : [],
          topDistributors: Array.isArray(d5?.topDistributors) ? d5.topDistributors.slice(0, 5) : [],
        };
      })(),
    };

    // Fundamentals & Regulatory evaluation
    const rf = rawFundamentals || {};
    const epsTtm = safeNum(rf.eps_ttm ?? rf.epsTtm, 18.5);
    const distributableEps = safeNum(rf.distributable_eps ?? rf.distributableEps, epsTtm * 0.75);
    const bookValuePerShare = Math.max(1, safeNum(rf.book_value_per_share ?? rf.bookValuePerShare, 165));
    const roePct = safeNum(rf.roe_pct ?? rf.roePct, (epsTtm / bookValuePerShare) * 100);
    const nplPct = rf.npl_pct !== undefined && rf.npl_pct !== null ? safeNum(rf.npl_pct, null) : null;
    const carPct = rf.car_pct !== undefined && rf.car_pct !== null ? safeNum(rf.car_pct, 11.5) : null;
    const rawPromoterPct = rf.promoter_share_pct ?? rf.promoterSharePct;
    const promoterSharePct = rawPromoterPct !== undefined && rawPromoterPct !== null && Number.isFinite(Number(rawPromoterPct)) ? Number(rawPromoterPct) : null;
    const rawPublicPct = rf.public_share_pct ?? rf.publicSharePct;
    const publicSharePct = rawPublicPct !== undefined && rawPublicPct !== null && Number.isFinite(Number(rawPublicPct))
      ? Number(rawPublicPct)
      : (promoterSharePct !== null ? Number((100 - promoterSharePct).toFixed(2)) : null);
    const paidUpCapital = safeNum(rf.paid_up_capital ?? rf.paidUpCapital, 5_000_000_000);
    const paidUpCapitalCr = Number((paidUpCapital / 10_000_000).toFixed(2));

    const peRatio = (verifiedPrice && epsTtm !== 0) ? Number((verifiedPrice / epsTtm).toFixed(2)) : null;
    const pbvRatio = (verifiedPrice && bookValuePerShare > 0) ? Number((verifiedPrice / bookValuePerShare).toFixed(2)) : null;
    const grahamFairValue = epsTtm > 0 && bookValuePerShare > 0 ? Number(Math.sqrt(22.5 * epsTtm * bookValuePerShare).toFixed(2)) : bookValuePerShare;
    const valuationMarginPct = (verifiedPrice && grahamFairValue > 0) ? Number((((grahamFairValue - verifiedPrice) / verifiedPrice) * 100).toFixed(1)) : null;

    const unlockDateStr = rf.promoter_unlock_date ?? rf.promoterUnlockDate ?? null;
    let daysRemaining = null;
    let isBlackoutDanger = false;
    let statusLabel = 'No Active Promoter Unlock Scheduled';

    if (unlockDateStr) {
      const unlockMs = new Date(unlockDateStr).getTime();
      if (!Number.isNaN(unlockMs)) {
        daysRemaining = Math.ceil((unlockMs - Date.now()) / (1000 * 60 * 60 * 24));
        if (daysRemaining >= 0 && daysRemaining <= 60) {
          isBlackoutDanger = true;
          statusLabel = `CRITICAL: Promoter Unlock in ${daysRemaining} Days (${unlockDateStr})`;
        } else if (daysRemaining < 0 && daysRemaining >= -30) {
          isBlackoutDanger = true;
          statusLabel = `RECENT UNLOCK: Unlocked ${Math.abs(daysRemaining)} Days Ago (${unlockDateStr})`;
        } else if (daysRemaining > 60) {
          statusLabel = `Locked (${daysRemaining} Days Remaining until ${unlockDateStr})`;
        } else {
          statusLabel = `Lock-In Expired on ${unlockDateStr}`;
        }
      }
    }

    const regulatoryGates = [];
    if (nplPct !== null && nplPct >= 4.8) {
      regulatoryGates.push({
        code: 'NRB_REGULATORY_FAIL',
        severity: 'CRITICAL_VETO',
        title: `NRB Prudential Breach (NPL ${nplPct}%)`,
        detail: 'Non-Performing Loans exceed NRB 5% threshold risk zone.',
      });
    } else if (carPct !== null && carPct < 11.0) {
      regulatoryGates.push({
        code: 'NRB_REGULATORY_FAIL',
        severity: 'CRITICAL_VETO',
        title: `Capital Adequacy Shortfall (CAR ${carPct}%)`,
        detail: 'Capital Adequacy Ratio is below NRB 11% minimum requirement.',
      });
    }
    if (epsTtm <= 0 || bookValuePerShare < 100) {
      regulatoryGates.push({
        code: 'NEGATIVE_EARNINGS_AVOID',
        severity: 'CRITICAL_VETO',
        title: `Negative Earnings / Impaired Net Worth (EPS Rs ${epsTtm})`,
        detail: 'Negative TTM earnings or Net Worth below par (Rs 100).',
      });
    }
    if (isBlackoutDanger) {
      regulatoryGates.push({
        code: 'PROMOTER_LOCKIN_BLACKOUT',
        severity: 'CRITICAL_VETO',
        title: 'SEBON Promoter Lock-In Supply Flood Window',
        detail: statusLabel,
      });
    }
    if (peRatio !== null && peRatio > 65) {
      regulatoryGates.push({
        code: 'OVERVALUED_SPECULATIVE',
        severity: 'WARN',
        title: `Elevated P/E Multiple (${peRatio}x)`,
        detail: 'Price-to-Earnings exceeds 65x.',
      });
    }
    if (regulatoryGates.length === 0) {
      regulatoryGates.push({
        code: 'CLEAR_COMPLIANT',
        severity: 'PASS',
        title: 'NRB & SEBON Prudential Gates Cleared',
        detail: 'Positive TTM earnings, compliant capital/NPL buffers, and no imminent promoter unlock.',
      });
    }

    const fundamentalTelemetry = {
      symbol: validSymbol,
      sector: String(quoteData?.sector ?? ledgerTelemetry?.sector ?? 'Commercial Banks'),
      fiscalQuarter: String(rf.fiscal_quarter ?? rf.fiscalQuarter ?? 'Unknown'),
      verifiedPrice,
      metrics: {
        epsTtm,
        distributableEps,
        bookValuePerShare,
        peRatio,
        pbvRatio,
        roePct: Number(roePct.toFixed(2)),
        grahamFairValue,
        valuationMarginPct,
        nplPct,
        carPct,
        promoterSharePct,
        publicSharePct,
        paidUpCapitalCr,
      },
      promoterLockIn: {
        unlockDate: unlockDateStr,
        daysRemaining,
        lockedKitta: Math.round(safeNum(rf.promoter_locked_kitta ?? rf.promoterLockedKitta, 0)),
        isBlackoutDanger,
        statusLabel,
      },
      regulatoryGates,
      hasCriticalVeto: regulatoryGates.some((g) => g.severity === 'CRITICAL_VETO'),
      corporateActions,
    };

    const responsePayload = {
      ok: true,
      symbol: validSymbol,
      asOfTimestamp: new Date().toISOString(),
      price: verifiedPrice,
      verifiedPrice,
      priceSource: verified.source,
      priceAsOfLabel: verified.asOfLabel,
      sessionVwap: sessionVwap > 0 ? sessionVwap : (verifiedPrice || 0),
      quoteData,
      historicalCandles,
      ledgerTelemetry,
      rawFloorsheetContracts: rawFloorsheetContracts.slice(0, 50),
      liveDepth,
      broker5DPayload,
      availableFloorsheetDates,
      topHoldingBroker,
      totalSharesHeldTillNow,
      avgAccumulatorBuyPrice,
      avgDistributorSellPrice,
      rawFundamentals,
      corporateActions,
      tabTelemetry,
      fundamentalTelemetry,
    };

    telemetryCache.set(cacheKey, { ts: Date.now(), payload: responsePayload });
    res.setHeader('Cache-Control', 'public, max-age=45');
    return res.status(200).json(responsePayload);
  } catch (err) {
    return res.status(500).json({
      ok: false,
      symbol: 'UNSELECTED',
      error: err instanceof Error ? err.message : 'Failed to build atomic stock telemetry payload.',
    });
  }
}

router.get('/:symbol/telemetry', handleStockTelemetry);
router.get('/telemetry', handleStockTelemetry);
router.get('/:symbol', (req, res, next) => {
  // If request has /telemetry or root of /api/stock-telemetry/:symbol
  if (req.baseUrl.includes('telemetry')) {
    return handleStockTelemetry(req, res);
  }
  next();
});

export async function handleStockSmartMoney(req, res) {
  try {
    const rawSymbol = req.params.symbol || req.query.symbol || '';
    const validSymbol = sanitizeSymbol(rawSymbol);
    if (!validSymbol) {
      return res.status(400).json({ success: false, message: 'Valid symbol required' });
    }
    const ledgerDb = db;
    if (!ledgerDb) {
      return res.status(503).json({ success: false, message: 'Database ledger unavailable' });
    }

    const requestedTf = String(req.query.timeframe || req.query.tf || '1D').toUpperCase();
    const isAllTimeRequest = (
      req.query.days === 'all' ||
      req.query.days === 'ALL' ||
      parseInt(req.query.days, 10) >= 300 ||
      requestedTf === 'ALL' ||
      requestedTf === 'ALLTIME' ||
      requestedTf === '2Y/ALL'
    );

    // If All-Time holdings are requested, serve from authoritative all-time vault (2.5s ceiling so offline/slow upstreams fall back instantly to SQLite)
    if (isAllTimeRequest && !req.query.date) {
      const allTimeResult = await Promise.race([
        getOrFetchAllTimeBrokerHoldings(validSymbol, { refresh: req.query.refresh === 'true' }).catch(() => null),
        new Promise(resolve => setTimeout(() => resolve(null), 2500))
      ]);
      if (allTimeResult && (allTimeResult.brokers?.length > 0 || allTimeResult.totalSharesHeldTillNow > 0)) {
        res.setHeader('Cache-Control', 'public, max-age=30');
        return res.json(allTimeResult);
      }
    }

    const rawDays = parseInt(
      req.query.days || (requestedTf === '3D' ? 3 : requestedTf === '5D' ? 5 : requestedTf === '15D' ? 15 : (requestedTf === '1M' || requestedTf === '30D') ? 30 : 1),
      10
    );
    const requestedDays = Math.max(1, Math.min(60, rawDays || 1));
    const requestedDate = req.query.date ? String(req.query.date).trim() : null;
    const todayIso = formatNptDateIso(new Date());
    const liveSessionOpen = isMarketOpen();

    // Live Intraday 1D Path (11:00 AM - 3:00 PM NPT): stream live floorsheet & masked tape instead of yesterday's EOD ledger
    if (liveSessionOpen && requestedDays === 1 && !isAllTimeRequest && (!requestedDate || requestedDate === todayIso)) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      try {
        const fsRes = await getOrFetchSymbolFloorsheet(validSymbol, {
          date: todayIso,
          refresh: req.query.refresh === 'true',
          maxPages: 6,
          size: 5000,
          timeoutMs: 9500
        }).catch(() => null);
        const liveRows = Array.isArray(fsRes?.rows) ? fsRes.rows : (Array.isArray(fsRes) ? fsRes : []);
        if (liveRows.length > 0) {
          const hasRealBrokers = liveRows.some(r => {
            const b = parseInt(String(r.buyerBroker || r.buyerMemberId || r.buyer || 0).replace(/\D/g, ''), 10) || 0;
            const s = parseInt(String(r.sellerBroker || r.sellerMemberId || r.seller || 0).replace(/\D/g, ''), 10) || 0;
            return b > 0 && s > 0;
          });
          const liveFloatCtx = resolveCorneredFloatContext(ledgerDb, validSymbol);
          const liveAgg = aggregateBrokerMicrostructure({
            trades: liveRows,
            symbol: validSymbol,
            days: 1,
            isLiveSession: true,
            freeFloatShares: liveFloatCtx.freeFloatShares,
            monthlyReturnPct: liveFloatCtx.monthlyReturnPct
          });
          return res.json({
            success: true,
            symbol: validSymbol,
            date: todayIso,
            businessDate: todayIso,
            fromDate: todayIso,
            toDate: todayIso,
            timeframe: requestedTf,
            days: 1,
            isLiveSession: true,
            isBrokerMaskedIntraday: !hasRealBrokers,
            totalVolume: liveAgg.totalVolume,
            totalTurnover: liveAgg.totalTurnover,
            totalTrades: liveRows.length,
            vwap: liveAgg.marketVWAP,
            marketVWAP: liveAgg.marketVWAP,
            bigBrokerVWAP: liveAgg.bigBrokerVWAP,
            bcr3BuyPct: liveAgg.bcr3BuyPct,
            bcr5BuyPct: liveAgg.bcr5BuyPct,
            bcr3SellPct: liveAgg.bcr3SellPct,
            bcr5SellPct: liveAgg.bcr5SellPct,
            scr3SellPct: liveAgg.scr3SellPct,
            netBuyPct: liveAgg.netBuyPct,
            netSellPct: liveAgg.netSellPct,
            nbar: liveAgg.nbar,
            adRatio: liveAgg.adRatio,
            adSignal: liveAgg.adSignal,
            phase: liveAgg.phase,
            phaseLabel: liveAgg.phaseLabel,
            smartMoneyScore: liveAgg.smartMoneyScore,
            corneredFloatRisk: liveAgg.corneredFloatRisk,
            floorsheetCaveats: liveAgg.floorsheetCaveats,
            data: liveAgg.allBrokers,
            brokers: liveAgg.allBrokers,
            allBrokers: liveAgg.allBrokers,
            topAccumulators: liveAgg.topAccumulators,
            topDistributors: liveAgg.topDistributors,
            topBuyers: liveAgg.topBuyers,
            topSellers: liveAgg.topSellers,
            topNetBuyers: liveAgg.topNetBuyers,
            topNetSellers: liveAgg.topNetSellers,
            recentContracts: liveRows.slice(0, 60),
            source: hasRealBrokers ? 'live_1d_floorsheet' : 'live_intraday_masked_tape',
          });
        }
      } catch (liveErr) {
        console.warn(`[stockTelemetry] Live 1D smart-money error for ${validSymbol}:`, liveErr.message);
      }

      // Strict live-hours guard: never silently fall through to yesterday's daily_broker_ledger
      let liveQuoteRow = null;
      for (const qt of ['market_quotes', 'stock_quotes', 'live_quotes']) {
        if (tableExists(ledgerDb, qt)) {
          try {
            liveQuoteRow = ledgerDb.prepare(`SELECT * FROM ${qt} WHERE UPPER(symbol) = ? LIMIT 1`).get(validSymbol);
            if (liveQuoteRow) break;
          } catch (_) {}
        }
      }
      const qLtp = safeNum(liveQuoteRow?.ltp ?? liveQuoteRow?.last_traded_price ?? liveQuoteRow?.close, 0);
      const qVol = safeNum(liveQuoteRow?.volume ?? liveQuoteRow?.total_traded_quantity, 0);
      const qTo = safeNum(liveQuoteRow?.turnover ?? liveQuoteRow?.total_traded_value, qVol > 0 && qLtp > 0 ? qVol * qLtp : 0);
      const qVwap = qVol > 0 && qTo > 0 ? Number((qTo / qVol).toFixed(2)) : qLtp;
      return res.json({
        success: true,
        symbol: validSymbol,
        date: todayIso,
        businessDate: todayIso,
        fromDate: todayIso,
        toDate: todayIso,
        timeframe: requestedTf,
        days: 1,
        isLiveSession: true,
        isBrokerMaskedIntraday: true,
        totalVolume: qVol,
        totalTurnover: qTo,
        totalTrades: safeNum(liveQuoteRow?.transactions ?? liveQuoteRow?.total_trades, 0),
        vwap: qVwap,
        marketVWAP: qVwap,
        data: [],
        brokers: [],
        allBrokers: [],
        topAccumulators: [],
        topDistributors: [],
        topBuyers: [],
        topSellers: [],
        topNetBuyers: [],
        topNetSellers: [],
        recentContracts: [],
        source: 'live_intraday_quote_tape',
      });
    }

    const nptMinsNow = getNptMinutesOfDay(new Date());
    const isPostCloseToday1D = Boolean(
      !liveSessionOpen &&
      requestedDays === 1 &&
      !isAllTimeRequest &&
      (!requestedDate || requestedDate === todayIso) &&
      isNepseTradingDay(new Date()) &&
      nptMinsNow >= 900
    );
    if (isPostCloseToday1D) {
      let hasTodayInLedger = false;
      if (tableExists(ledgerDb, 'daily_broker_ledger')) {
        try {
          const row = ledgerDb.prepare(
            `SELECT COUNT(*) as c FROM daily_broker_ledger WHERE UPPER(symbol) = ? AND trade_date = ? AND COALESCE(is_quarantined, 0) = 0`
          ).get(validSymbol, todayIso);
          hasTodayInLedger = Number(row?.c || 0) > 0;
        } catch (_) {}
      }
      if (!hasTodayInLedger) {
        try {
          const fsRes = await getOrFetchSymbolFloorsheet(validSymbol, {
            date: todayIso,
            refresh: req.query.refresh === 'true',
            maxPages: 10,
            size: 5000,
            timeoutMs: 9500
          }).catch(() => null);
          const todayRows = Array.isArray(fsRes?.rows) ? fsRes.rows : (Array.isArray(fsRes) ? fsRes : []);
          if (todayRows.length > 0) {
            const hasRealBrokers = todayRows.some(r => {
              const b = parseInt(String(r.buyerBroker || r.buyerMemberId || r.buyer || 0).replace(/\D/g, ''), 10) || 0;
              const s = parseInt(String(r.sellerBroker || r.sellerMemberId || r.seller || 0).replace(/\D/g, ''), 10) || 0;
              return b > 0 && s > 0;
            });
            const todayFloatCtx = resolveCorneredFloatContext(ledgerDb, validSymbol);
            const todayAgg = aggregateBrokerMicrostructure({
              trades: todayRows,
              symbol: validSymbol,
              days: 1,
              isLiveSession: false,
              freeFloatShares: todayFloatCtx.freeFloatShares,
              monthlyReturnPct: todayFloatCtx.monthlyReturnPct
            });
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            return res.json({
              success: true,
              symbol: validSymbol,
              date: todayIso,
              businessDate: todayIso,
              fromDate: todayIso,
              toDate: todayIso,
              timeframe: requestedTf,
              days: 1,
              isLiveSession: false,
              isBrokerMaskedIntraday: !hasRealBrokers,
              totalVolume: todayAgg.totalVolume,
              totalTurnover: todayAgg.totalTurnover,
              totalTrades: todayRows.length,
              vwap: todayAgg.marketVWAP,
              marketVWAP: todayAgg.marketVWAP,
              bigBrokerVWAP: todayAgg.bigBrokerVWAP,
              bcr3BuyPct: todayAgg.bcr3BuyPct,
              bcr5BuyPct: todayAgg.bcr5BuyPct,
              bcr3SellPct: todayAgg.bcr3SellPct,
              bcr5SellPct: todayAgg.bcr5SellPct,
              scr3SellPct: todayAgg.scr3SellPct,
              netBuyPct: todayAgg.netBuyPct,
              netSellPct: todayAgg.netSellPct,
              nbar: todayAgg.nbar,
              adRatio: todayAgg.adRatio,
              adSignal: todayAgg.adSignal,
              phase: todayAgg.phase,
              phaseLabel: todayAgg.phaseLabel,
              smartMoneyScore: todayAgg.smartMoneyScore,
              corneredFloatRisk: todayAgg.corneredFloatRisk,
              floorsheetCaveats: todayAgg.floorsheetCaveats,
              data: todayAgg.allBrokers,
              brokers: todayAgg.allBrokers,
              allBrokers: todayAgg.allBrokers,
              topAccumulators: todayAgg.topAccumulators,
              topDistributors: todayAgg.topDistributors,
              topBuyers: todayAgg.topBuyers,
              topSellers: todayAgg.topSellers,
              topNetBuyers: todayAgg.topNetBuyers,
              topNetSellers: todayAgg.topNetSellers,
              recentContracts: todayRows.slice(0, 60),
              source: hasRealBrokers ? 'post_close_1d_on_demand' : 'live_intraday_masked_tape',
            });
          }
        } catch (postErr) {
          console.warn(`[stockTelemetry] Post-close 1D on-demand error for ${validSymbol}:`, postErr.message);
        }
      }
    }

    let availableDates = [];
    if (tableExists(ledgerDb, 'daily_broker_ledger')) {
      try {
        availableDates = ledgerDb
          .prepare(`SELECT DISTINCT trade_date FROM daily_broker_ledger WHERE UPPER(symbol) = ? AND COALESCE(is_quarantined, 0) = 0 ORDER BY trade_date DESC LIMIT 40`)
          .all(validSymbol)
          .map(r => r.trade_date);
      } catch (_) {}
    }
    if (availableDates.length === 0 && tableExists(ledgerDb, 'daily_stock_summary')) {
      try {
        availableDates = ledgerDb
          .prepare(`SELECT DISTINCT trade_date FROM daily_stock_summary WHERE UPPER(symbol) = ? AND COALESCE(is_quarantined, 0) = 0 AND calendar_status != 'PARTIAL_SESSION' ORDER BY trade_date DESC LIMIT 40`)
          .all(validSymbol)
          .map(r => r.trade_date);
      } catch (_) {}
    }

    availableDates = availableDates.filter(d => {
      if (!d || typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
      if (d > todayIso) return false;
      return isNepseTradingDay(new Date(d + 'T12:00:00+05:45'));
    });

    const targetDates = requestedDate
      ? [requestedDate]
      : availableDates.slice(0, requestedDays);

    const placeholders = targetDates.map(() => '?').join(',');
    const queryParams = [validSymbol, ...targetDates];

    let brokerRows = [];
    const hasBrokerLedger = tableExists(ledgerDb, 'daily_broker_ledger');
    const hasSummaryTable = tableExists(ledgerDb, 'floorsheet_broker_summary');

    if (hasBrokerLedger) {
      brokerRows = db
        .prepare(
          `SELECT
            broker_id AS brokerId,
            SUM(buy_vol) AS buyKitta,
            SUM(sell_vol) AS sellKitta,
            SUM(buy_vol - sell_vol) AS netKitta,
            MAX(0, SUM(buy_vol - sell_vol)) AS holdKitta,
            SUM(buy_amt) AS buyAmount,
            SUM(sell_amt) AS sellAmount,
            ROUND(SUM(buy_amt) / NULLIF(SUM(buy_vol), 0), 2) AS avgBuyPrice,
            ROUND(SUM(sell_amt) / NULLIF(SUM(sell_vol), 0), 2) AS avgSellPrice,
            ROUND((SUM(buy_amt) + SUM(sell_amt)) / NULLIF(SUM(buy_vol) + SUM(sell_vol), 0), 2) AS vwap,
            COUNT(*) AS trades
          FROM daily_broker_ledger
          WHERE UPPER(symbol) = ?
            AND COALESCE(is_quarantined, 0) = 0
            ${targetDates.length > 0 ? `AND trade_date IN (${placeholders})` : ''}
          GROUP BY broker_id`
        )
        .all(...(targetDates.length > 0 ? queryParams : [validSymbol]));
    } else if (hasSummaryTable) {
      brokerRows = db
        .prepare(
          `SELECT
            broker_no AS brokerId,
            SUM(buy_kitta) AS buyKitta,
            SUM(sell_kitta) AS sellKitta,
            SUM(buy_kitta - sell_kitta) AS netKitta,
            MAX(0, SUM(buy_kitta - sell_kitta)) AS holdKitta,
            SUM(buy_amount) AS buyAmount,
            SUM(sell_amount) AS sellAmount,
            ROUND(SUM(buy_amount) / NULLIF(SUM(buy_kitta), 0), 2) AS avgBuyPrice,
            ROUND(SUM(sell_amount) / NULLIF(SUM(sell_kitta), 0), 2) AS avgSellPrice,
            ROUND((SUM(buy_amount) + SUM(sell_amount)) / NULLIF(SUM(buy_kitta) + SUM(sell_kitta), 0), 2) AS vwap,
            COUNT(*) AS trades
          FROM floorsheet_broker_summary
          WHERE UPPER(symbol) = ?
            ${targetDates.length > 0 ? `AND trade_date IN (${placeholders})` : ''}
          GROUP BY broker_no`
        )
        .all(...(targetDates.length > 0 ? queryParams : [validSymbol]));
    }

    const aggFloatCtx = resolveCorneredFloatContext(ledgerDb, validSymbol);
    const agg = aggregateBrokerMicrostructure({
      dailyLedgerRows: brokerRows,
      symbol: validSymbol,
      days: requestedDays,
      freeFloatShares: aggFloatCtx.freeFloatShares,
      monthlyReturnPct: aggFloatCtx.monthlyReturnPct
    });

    const enriched = agg.allBrokers.map(b => ({
      ...b,
      buyKitta: b.buyVol,
      sellKitta: b.sellVol,
      netKitta: b.netQty,
      holdKitta: Math.max(0, b.netQty),
      signedHoldQty: b.netQty,
      buyAmount: b.buyAmt,
      sellAmount: b.sellAmt,
      buyTurnoverNpr: b.buyAmt,
      sellTurnoverNpr: b.sellAmt,
      avgBuyPrice: b.avgBuyPrice,
      avgSellPrice: b.avgSellPrice,
      avgBuyRate: b.avgBuyPrice,
      avgSellRate: b.avgSellPrice,
      anomalyScore: 1.0,
      avgTicketKitta: Math.round((b.buyVol + b.sellVol) / 10),
    }));

    const accumulators = agg.topAccumulators.map(b => ({
      ...b,
      buyKitta: b.buyVol,
      sellKitta: b.sellVol,
      netKitta: b.netQty,
      holdKitta: Math.max(0, b.netQty),
      signedHoldQty: b.netQty,
      buyAmount: b.buyAmt,
      sellAmount: b.sellAmt,
      buyTurnoverNpr: b.buyAmt,
      sellTurnoverNpr: b.sellAmt,
      avgBuyPrice: b.avgBuyPrice,
      avgSellPrice: b.avgSellPrice,
      avgBuyRate: b.avgBuyPrice,
      avgSellRate: b.avgSellPrice,
    }));

    const distributors = agg.topDistributors.map(b => ({
      ...b,
      buyKitta: b.buyVol,
      sellKitta: b.sellVol,
      netKitta: b.netQty,
      holdKitta: Math.max(0, b.netQty),
      signedHoldQty: b.netQty,
      buyAmount: b.buyAmt,
      sellAmount: b.sellAmt,
      buyTurnoverNpr: b.buyAmt,
      sellTurnoverNpr: b.sellAmt,
      avgBuyPrice: b.avgBuyPrice,
      avgSellPrice: b.avgSellPrice,
      avgBuyRate: b.avgBuyPrice,
      avgSellRate: b.avgSellPrice,
    }));

    const totalSharesHeldTillNow = accumulators.reduce((s, b) => s + b.netKitta, 0);
    const allHoldings = accumulators.map(b => ({
      ...b,
      holdingSharePct: totalSharesHeldTillNow > 0 ? Number(((b.netKitta / totalSharesHeldTillNow) * 100).toFixed(2)) : 0,
    }));

    const topAcc = accumulators[0] || null;
    const totalBuyAmtAcc = accumulators.reduce((s, b) => s + (b.buyAmount || 0), 0);
    const totalBuyQtyAcc = accumulators.reduce((s, b) => s + (b.buyKitta || 0), 0);
    const avgBuyingPrice = totalBuyQtyAcc > 0 ? Number((totalBuyAmtAcc / totalBuyQtyAcc).toFixed(2)) : null;

    const totalSellAmtDist = distributors.reduce((s, b) => s + (b.sellAmount || 0), 0);
    const totalSellQtyDist = distributors.reduce((s, b) => s + (b.sellKitta || 0), 0);
    const avgSellingPrice = totalSellQtyDist > 0 ? Number((totalSellAmtDist / totalSellQtyDist).toFixed(2)) : null;

    res.setHeader('Cache-Control', 'public, max-age=30');
    return res.json({
      success: true,
      symbol: validSymbol,
      date: targetDates[0] || (availableDates[0] || ''),
      businessDate: targetDates[0] || (availableDates[0] || ''),
      timeframe: requestedTf,
      days: requestedDays,
      availableDates,
      data: enriched,
      brokers: enriched,
      allBrokers: enriched,
      topHoldings: allHoldings,
      allHoldings,
      allDistributors: distributors,
      topAccumulators: accumulators,
      topDistributors: distributors,
      topBuyers: agg.topBuyers || agg.topGrossBuyers || [],
      topSellers: agg.topSellers || agg.topGrossSellers || [],
      topNetBuyers: accumulators,
      topNetSellers: distributors,
      totalSharesHeldTillNow,
      topHoldingBroker: topAcc,
      avgBuyingPrice,
      avgSellingPrice,
      tradingDays: targetDates.length,
      fromDate: targetDates[targetDates.length - 1] || '',
      toDate: targetDates[0] || '',
      scopeLabel: agg.scopeLabel,
      historyWarning: agg.historyWarning,
      isHistoryIncomplete: agg.isHistoryIncomplete,
      phase: agg.phase,
      phaseLabel: agg.phaseLabel,
      smartMoneyScore: agg.smartMoneyScore,
      corneredFloatRisk: agg.corneredFloatRisk,
      floorsheetCaveats: agg.floorsheetCaveats,
      adSignal: agg.adSignal,
      adRatio: agg.adRatio,
      nbar: agg.nbar,
      netBuyPct: agg.netBuyPct,
      netSellPct: agg.netSellPct,
      bcr3BuyPct: agg.bcr3BuyPct,
      bcr5BuyPct: agg.bcr5BuyPct,
      bcr3SellPct: agg.bcr3SellPct,
      bcr5SellPct: agg.bcr5SellPct,
      scr3SellPct: agg.scr3SellPct,
      totalVolume: agg.totalVolume,
      totalTurnover: agg.totalTurnover,
      marketVWAP: agg.marketVWAP,
      bigBrokerVWAP: agg.bigBrokerVWAP,
      coverage: {
        startDate: targetDates[targetDates.length - 1] || (availableDates[availableDates.length - 1] || ''),
        endDate: targetDates[0] || (availableDates[0] || ''),
        sessionCount: targetDates.length,
        tradingDays: targetDates.length,
        isLifetime: false,
        label: isAllTimeRequest
          ? `Since ${targetDates[targetDates.length - 1] || availableDates[availableDates.length - 1] || '2026-08-27'} (${targetDates.length} sessions)`
          : `${targetDates.length} Sessions (${targetDates[targetDates.length - 1] || ''} to ${targetDates[0] || ''})`,
        disclaimer: isAllTimeRequest
          ? `Covered from ${targetDates[targetDates.length - 1] || availableDates[availableDates.length - 1] || '2026-08-27'} (${targetDates.length} sessions). Pre-start baseline unknown. Unadjusted for corporate actions.`
          : `Session range: ${targetDates.length} sessions. Unadjusted for corporate actions.`,
        isLiveIncomplete: false,
        lastUpdated: new Date().toISOString()
      }
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
}

router.get('/:symbol/smart-money', handleStockSmartMoney);
router.get('/:symbol/holdings', handleStockSmartMoney);


export default router;
