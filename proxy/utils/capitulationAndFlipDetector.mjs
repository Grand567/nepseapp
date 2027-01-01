// proxy/utils/capitulationAndFlipDetector.mjs
/**
 * Defending-Broker Flip Exit Warning, Read-Only Extreme Capitulation Squeeze
 * Watchlist, and Corporate-Event Swap Parity Trap Guard.
 *
 * Calibrated from the 249-session NEPSE empirical research on SINDU (2026-12-22..2027-01-01):
 *   - Single-day -10%/-15% crash catches lose badly (12.5%-18.4% WR net of T+2 lockup).
 *   - Core FastGate_MA20 and Dots #8 Churn <35% guards must NEVER be relaxed.
 *   - Instead, provide:
 *       1) Defending-broker flip exit warnings when a dominant 2D defender flips net seller.
 *       2) A read-only experimental squeeze watchlist (NEVER auto-buy / topSignals).
 *       3) Merger/acquisition swap-parity premium warnings so buyers don't chase >15% over parity.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getBrokerName } from '../brokerVault.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_SWAP_EVENTS_PATH = path.resolve(__dirname, '..', 'data', 'corporate_swap_events.json');

let _swapEventsCache = { sig: '', path: '', events: [] };

function loadCorporateSwapEvents(filePath = DEFAULT_SWAP_EVENTS_PATH) {
  try {
    if (!fs.existsSync(filePath)) return [];
    const st = fs.statSync(filePath);
    const sig = `${st.size}:${Math.trunc(st.mtimeMs)}`;
    if (_swapEventsCache.path === filePath && _swapEventsCache.sig === sig) {
      return _swapEventsCache.events;
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const events = Array.isArray(parsed?.events) ? parsed.events.filter((e) => e && e.active !== false) : [];
    _swapEventsCache = { sig, path: filePath, events };
    return events;
  } catch (_) {
    return [];
  }
}

/**
 * Extracts normalized broker tuple [buyVol, sellVol, buyAmt, sellAmt, crossVol] from dailyRollup[date][brokerId].
 */
function parseRollupTuple(val) {
  if (!Array.isArray(val)) return { buy: 0, sell: 0, buyAmt: 0, sellAmt: 0, cross: 0 };
  return {
    buy: Math.max(0, Number(val[0] || 0)),
    sell: Math.max(0, Number(val[1] || 0)),
    buyAmt: Math.max(0, Number(val[2] || 0)),
    sellAmt: Math.max(0, Number(val[3] || 0)),
    cross: Math.max(0, Number(val[4] || 0)),
  };
}

/**
 * Detects when a single dominant broker that defended/accumulated >= 25% of external
 * buy volume over the prior 2 sessions (T-2, T-1) flips to net seller on session T.
 */
export function detectDefendingBrokerFlip(dailyRollup, {
  asOfDate = null,
  minPrior2dBuySharePct = 25,
  minFlipNetKitta = 500,
  minFlipVolSharePct = 3,
} = {}) {
  if (!dailyRollup || typeof dailyRollup !== 'object') {
    return { flipped: false, defendingBroker: null };
  }
  const cutoff = asOfDate ? String(asOfDate).slice(0, 10) : null;
  const dates = Object.keys(dailyRollup)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && (!cutoff || d <= cutoff))
    .sort((a, b) => a.localeCompare(b));

  if (dates.length < 3) {
    return { flipped: false, defendingBroker: null };
  }

  const latestDate = dates[dates.length - 1];
  const priorDates = dates.slice(dates.length - 3, dates.length - 1);

  // Aggregate prior 2 sessions (cross-stripped external buy share)
  const priorByBroker = new Map();
  let priorTotalExtBuy = 0;

  for (const dt of priorDates) {
    const dayMap = dailyRollup[dt];
    if (!dayMap || typeof dayMap !== 'object') continue;
    for (const [bId, tuple] of Object.entries(dayMap)) {
      const t = parseRollupTuple(tuple);
      const extBuy = Math.max(0, t.buy - t.cross);
      priorTotalExtBuy += extBuy;
      const cur = priorByBroker.get(bId) || { buy: 0, sell: 0, buyAmt: 0, sellAmt: 0, cross: 0, extBuy: 0 };
      cur.buy += t.buy;
      cur.sell += t.sell;
      cur.buyAmt += t.buyAmt;
      cur.sellAmt += t.sellAmt;
      cur.cross += t.cross;
      cur.extBuy += extBuy;
      priorByBroker.set(bId, cur);
    }
  }

  if (priorTotalExtBuy <= 0) {
    return { flipped: false, defendingBroker: null };
  }

  let topBrokerId = null;
  let topStats = null;
  for (const [bId, st] of priorByBroker.entries()) {
    if (!topStats || st.extBuy > topStats.extBuy) {
      topBrokerId = bId;
      topStats = st;
    }
  }

  if (!topBrokerId || !topStats) {
    return { flipped: false, defendingBroker: null };
  }

  const prior2dNet = topStats.buy - topStats.sell;
  const prior2dBuySharePct = +((topStats.extBuy / priorTotalExtBuy) * 100).toFixed(1);
  const prior2dBuyVwap = topStats.buy > 0 ? +(topStats.buyAmt / topStats.buy).toFixed(2) : null;
  const brokerName = getBrokerName(topBrokerId);

  const defendingBroker = {
    brokerId: String(topBrokerId),
    brokerName,
    priorDates,
    prior2dBuySharePct,
    prior2dNet,
    prior2dBuyVwap,
  };

  if (prior2dBuySharePct < minPrior2dBuySharePct || prior2dNet <= 0) {
    return { flipped: false, defendingBroker: null };
  }

  // Evaluate latest session T for the defending broker
  const latestMap = dailyRollup[latestDate] || {};
  let todayTotalVol = 0;
  for (const tuple of Object.values(latestMap)) {
    todayTotalVol += parseRollupTuple(tuple).buy;
  }
  const todayTuple = parseRollupTuple(latestMap[topBrokerId]);
  const todayNet = todayTuple.buy - todayTuple.sell;
  const todaySellVwap = todayTuple.sell > 0 ? +(todayTuple.sellAmt / todayTuple.sell).toFixed(2) : null;
  const flipVolSharePct = todayTotalVol > 0 ? +((Math.abs(todayNet) / todayTotalVol) * 100).toFixed(1) : 0;

  const isMeaningfulFlip = todayNet < 0 && (Math.abs(todayNet) >= minFlipNetKitta || flipVolSharePct >= minFlipVolSharePct);

  if (!isMeaningfulFlip) {
    return {
      flipped: false,
      defendingBroker,
      latestDate,
      todayNet,
      todayBuyVol: todayTuple.buy,
      todaySellVol: todayTuple.sell,
    };
  }

  return {
    flipped: true,
    latestDate,
    brokerId: String(topBrokerId),
    brokerName,
    priorDates,
    prior2dBuySharePct,
    prior2dNet,
    prior2dBuyVwap,
    todayNet,
    todayBuyVol: todayTuple.buy,
    todaySellVol: todayTuple.sell,
    todaySellVwap,
    flipVolSharePct,
    defendingBroker,
    warning: `Defending broker #${topBrokerId} (${brokerName}, ${prior2dBuySharePct}% prior 2D buy share, +${prior2dNet.toLocaleString()} net) flipped net SELLER (${todayNet.toLocaleString()} kitta${todaySellVwap ? ` @ Rs. ${todaySellVwap}` : ''}) on ${latestDate}`,
  };
}

/**
 * Read-only, NON-CORE experimental watchlist detector for extreme forced-exhaustion
 * crashes (3-day drop <= -25% + RVOL >= 2.0x within recent 5 sessions).
 * NEVER emits a core STRONG_BUY/BUY_SETUP signal.
 */
export function detectExtremeCapitulationSqueeze({
  symbol,
  candles = [],
  brokerFlip = null,
  avgTurnover20 = 0,
  minDrop3dPct = -25,
  minRvol = 2.0,
  minAvgTurnover20 = 500_000,
} = {}) {
  if (!symbol || !Array.isArray(candles) || candles.length < 21) return null;
  if (Number(avgTurnover20 || 0) < minAvgTurnover20) return null;

  const n = candles.length;
  const latest = candles[n - 1];
  if (!latest || !(Number(latest.close) > 0)) return null;

  // Scan the last 5 sessions for a 3-day waterfall <= -25% (close-to-close or intraday low vs T-3 close)
  let worstRet3d = 0;
  let worstDate = null;
  let peakRvol = 0;
  const startScan = Math.max(20, n - 5);

  for (let i = startScan; i < n; i++) {
    const baseClose = Number(candles[i - 3]?.close || 0);
    const barClose = Number(candles[i]?.close || 0);
    const barLow = Number(candles[i]?.low || barClose);
    if (baseClose <= 0 || barClose <= 0) continue;

    const closeRet3d = ((barClose - baseClose) / baseClose) * 100;
    const lowRet3d = ((barLow - baseClose) / baseClose) * 100;
    const worstHere = Math.min(closeRet3d, lowRet3d);
    if (worstHere < worstRet3d) {
      worstRet3d = worstHere;
      worstDate = candles[i].date;
    }

    let sumV = 0;
    for (let k = i - 20; k < i; k++) sumV += Number(candles[k]?.volume || 0);
    const avgV20 = sumV / 20;
    const rvol = avgV20 > 0 ? Number(candles[i]?.volume || 0) / avgV20 : 0;
    if (rvol > peakRvol) peakRvol = rvol;
  }

  if (worstRet3d > minDrop3dPct || peakRvol < minRvol) return null;

  const defender = brokerFlip?.defendingBroker || null;
  const latestLow = Math.min(
    ...candles.slice(Math.max(0, n - 5)).map((c) => Number(c.low || c.close || Infinity))
  );
  const reboundFromLowPct = Number.isFinite(latestLow) && latestLow > 0
    ? +(((Number(latest.close) - latestLow) / latestLow) * 100).toFixed(1)
    : 0;

  return {
    isSqueezeWatch: true,
    symbol: String(symbol).toUpperCase(),
    latestDate: latest.date,
    crashDate: worstDate,
    ltp: +Number(latest.close).toFixed(2),
    worstRet3dPct: +worstRet3d.toFixed(1),
    peakRvol: +peakRvol.toFixed(2),
    reboundFromLowPct,
    defendingBrokerId: defender?.brokerId || null,
    defendingBrokerName: defender?.brokerName || null,
    prior2dBuySharePct: defender?.prior2dBuySharePct ?? null,
    brokerFlipDetected: Boolean(brokerFlip?.flipped),
    tag: 'EXPERIMENTAL_HIGH_RISK_TACTICAL_T3_T5',
    horizon: 'T+3 to T+5 only (small-N sleeve — NOT a core buy)',
    warning: brokerFlip?.flipped
      ? `Squeeze fuel fading: defending broker #${brokerFlip.brokerId} flipped net seller.`
      : 'Extreme forced exhaustion detected — operator squeeze risk; do not chase >+9% rebound days.',
  };
}

/**
 * Evaluates whether a stock with an active merger/acquisition swap ratio is trading
 * at a risky premium over its implied swap parity (e.g. SINDU vs 0.6x MNBBL).
 */
export function evaluateCorporateSwapParity(symbol, ltp, getPriceFn, {
  events = null,
  eventsPath = DEFAULT_SWAP_EVENTS_PATH,
  premiumWarnPct = 15,
} = {}) {
  const sym = String(symbol || '').toUpperCase().trim();
  const price = Number(ltp || 0);
  if (!sym || !(price > 0) || typeof getPriceFn !== 'function') return null;

  const list = Array.isArray(events) ? events : loadCorporateSwapEvents(eventsPath);
  const ev = list.find((e) => String(e?.targetSymbol || '').toUpperCase().trim() === sym);
  if (!ev) return null;

  const ratio = Number(ev.swapRatio || 0);
  const acquirerSym = String(ev.acquirerSymbol || '').toUpperCase().trim();
  const acquirerLtp = Number(getPriceFn(acquirerSym) || 0);
  if (!(ratio > 0) || !acquirerSym || !(acquirerLtp > 0)) return null;

  const impliedParity = +(acquirerLtp * ratio).toFixed(2);
  const premiumPct = +(((price - impliedParity) / impliedParity) * 100).toFixed(2);
  const isOverParityTrap = premiumPct >= premiumWarnPct;

  return {
    targetSymbol: sym,
    acquirerSymbol: acquirerSym,
    acquirerLtp: +acquirerLtp.toFixed(2),
    swapRatio: ratio,
    impliedParity,
    targetLtp: +price.toFixed(2),
    premiumPct,
    isOverParityTrap,
    sgmDate: ev.sgmDate || null,
    bookClosureDate: ev.bookClosureDate || null,
    source: ev.source || null,
    warning: isOverParityTrap
      ? `Trades +${premiumPct.toFixed(1)}% ABOVE ${ratio}x ${acquirerSym} swap parity (Rs. ${impliedParity})${ev.sgmDate ? ` ahead of ${ev.sgmDate} SGM` : ''}`
      : null,
  };
}
