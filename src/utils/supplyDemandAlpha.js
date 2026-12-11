/**
 * Pure Supply-Demand Alpha (S_SD) & FastGate_MA20 Macro Regime Module
 * -------------------------------------------------------------------
 * Empirically validated across 5 years of NEPSE floorsheets (2022–2026):
 *   S_SD = 0.28 r(rsDist60dHigh) + 0.20 r(distFrom60dHigh)
 *        + 0.14 r(cleanAccum10d) + 0.10 r(ticketSize5dZ) + 0.10 r(sectorRet10d)
 *        - 0.14 r(brokerOverlap5d) - 0.12 r(logTurnover20d) - 0.08 r(top1Whale5d)
 *
 * Zero database or filesystem side-effects; shared cleanly by predictor & backend service.
 */

export const SSD_MIN_TURNOVER_NPR = 2_000_000;
export const SSD_DOTS_LIQUIDITY_FLOOR_NPR = 1_500_000;
export const SSD_DOTS_MIN_PCT = 70;
export const SSD_PURE_TRACK_MIN_PCT = 85;

export const SSD_WEIGHTS = Object.freeze({
  rsDist60dHigh: 0.28,
  distFrom60dHigh: 0.20,
  cleanAccum10d: 0.14,
  ticketSize5dZ: 0.10,
  sectorRet10d: 0.10,
  brokerOverlap5d: -0.14,
  logTurnover20d: -0.12,
  top1Whale5d: -0.08,
});

function sanitizeCandles(candles = [], asOfDate = null) {
  if (!Array.isArray(candles)) return [];
  return candles
    .map((c) => {
      const date = String(c?.date || c?.d || '').slice(0, 10);
      const close = Number(c?.close ?? c?.c ?? 0);
      const open = Number(c?.open ?? c?.o ?? close) || close;
      const high = Number(c?.high ?? c?.h ?? close) || close;
      const low = Number(c?.low ?? c?.l ?? close) || close;
      const volume = Math.max(0, Number(c?.volume ?? c?.v ?? 0) || 0);
      const turnover = Math.max(0, Number(c?.turnover ?? c?.a ?? 0) || volume * close);
      return { date, open, high, low, close, volume, turnover };
    })
    .filter((c) => c.close > 0 && /^\d{4}-\d{2}-\d{2}$/.test(c.date) && (!asOfDate || c.date <= asOfDate))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function summarizeDayBroker(dayEntries) {
  if (!dayEntries || typeof dayEntries !== 'object') return null;
  let buyVol = 0;
  let overlapVol = 0;
  let totalTrades = 0;
  const posNets = [];
  const negNets = [];

  for (const arr of Object.values(dayEntries)) {
    const bq = Number(arr?.[0]) || 0;
    const sq = Number(arr?.[1]) || 0;
    const tr = Number(arr?.[4]) || 0;
    buyVol += bq;
    overlapVol += bq < sq ? bq : sq;
    totalTrades += tr;
    const nq = bq - sq;
    if (nq > 0) posNets.push(nq);
    else if (nq < 0) negNets.push(-nq);
  }
  if (buyVol <= 0) return null;
  posNets.sort((a, b) => b - a);
  negNets.sort((a, b) => b - a);
  const top1Net = posNets[0] || 0;
  const top5Buy = posNets.slice(0, 5).reduce((a, b) => a + b, 0);
  const top5Sell = negNets.slice(0, 5).reduce((a, b) => a + b, 0);

  return {
    overlapRatio: overlapVol / buyVol,
    top1NetRatio: top1Net / buyVol,
    top5NetRatio: (top5Buy - top5Sell) / buyVol,
    avgTradeQty: totalTrades > 0 ? buyVol / totalTrades : NaN,
  };
}

/**
 * Computes strictly backward-looking FastGate_MA20 exposure schedule and equal-weight
 * liquid market index series (`mktIdxByDate`) from `stockSeries`.
 */
export function computeFastGateMa20(stockSeries = [], asOfDate = null) {
  const dateStats = new Map();
  const dateSet = new Set();

  for (const item of stockSeries || []) {
    const cs = sanitizeCandles(item?.adjusted || item?.candles || [], asOfDate);
    if (cs.length < 2) continue;

    for (let i = 0; i < cs.length; i++) {
      const dt = cs[i].date;
      dateSet.add(dt);
      let st = dateStats.get(dt);
      if (!st) {
        st = { rets: [], abv20: 0, liqCnt: 0, liqTurn: 0 };
        dateStats.set(dt, st);
      }
      if (i >= 1 && cs[i - 1].close > 0) {
        const r = cs[i].close / cs[i - 1].close - 1;
        if (Math.abs(r) <= 0.165) st.rets.push(r);
      }
      if (i >= 9) {
        let tSum = 0;
        let cSum = 0;
        let cnt = 0;
        for (let k = Math.max(0, i - 19); k <= i; k++) {
          tSum += cs[k].turnover;
          cSum += cs[k].close;
          cnt += 1;
        }
        const avgTurn20 = tSum / cnt;
        const ma20 = cSum / cnt;
        if (avgTurn20 >= SSD_MIN_TURNOVER_NPR) {
          st.liqCnt += 1;
          st.liqTurn += cs[i].turnover;
          if (cs[i].close > ma20) st.abv20 += 1;
        }
      }
    }
  }

  const dates = Array.from(dateSet).sort();
  const mktIdxByDate = new Map();
  const idxSeries = [];
  const liqTurnSeries = [];
  const breadthSeries = [];
  const liqCntSeries = [];

  let mktIdx = 1.0;
  for (const dt of dates) {
    const st = dateStats.get(dt);
    let med = 0;
    if (st && st.rets.length > 0) {
      st.rets.sort((a, b) => a - b);
      med = st.rets[Math.floor(st.rets.length / 2)];
    }
    mktIdx = mktIdx * (1 + med);
    mktIdxByDate.set(dt, mktIdx);
    idxSeries.push(mktIdx);
    liqTurnSeries.push(st ? st.liqTurn : 0);
    breadthSeries.push(st && st.liqCnt > 0 ? st.abv20 / st.liqCnt : 0.5);
    liqCntSeries.push(st ? st.liqCnt : 0);
  }

  const n = dates.length;
  const lastIdx = n > 0 ? idxSeries[n - 1] : 1.0;
  const lastBreadth = n > 0 ? breadthSeries[n - 1] : 0.5;
  const lastLiqCnt = n > 0 ? liqCntSeries[n - 1] : 0;

  let s20 = 0;
  let c20 = 0;
  for (let k = Math.max(0, n - 19); k < n; k++) {
    s20 += idxSeries[k];
    c20 += 1;
  }
  const mktMa20 = c20 >= 10 ? s20 / c20 : lastIdx;

  let t10 = 0;
  let ct10 = 0;
  let t60 = 0;
  let ct60 = 0;
  for (let k = Math.max(0, n - 59); k < n; k++) {
    t60 += liqTurnSeries[k];
    ct60 += 1;
    if (k >= n - 10) {
      t10 += liqTurnSeries[k];
      ct10 += 1;
    }
  }
  const turnoverRatio10v60 = ct60 >= 20 && t60 > 0 ? (t10 / ct10) / (t60 / ct60) : 1.0;
  const aboveMa20 = lastIdx > mktMa20;
  const isSufficientUniverse = lastLiqCnt >= 10 && n >= 20;

  let exposure = 1.0;
  let label = 'RISK_ON_100';
  let maxDotsSlots = 5;
  let maxSsdSlots = 10;
  let reason = 'Bull breadth & MA20 uptrend confirmed (100% deployment)';

  if (!isSufficientUniverse) {
    reason = 'Small test/partial universe (<10 liquid scrips); baseline slots preserved';
  } else if (aboveMa20 && lastBreadth >= 0.45) {
    exposure = 1.0;
    label = 'RISK_ON_100';
    maxDotsSlots = 5;
    maxSsdSlots = 10;
    reason = `Index > MA20 & liquid breadth ${(lastBreadth * 100).toFixed(1)}% (>=45%)`;
  } else if (aboveMa20 || lastBreadth >= 0.40 || turnoverRatio10v60 >= 1.10) {
    exposure = 0.5;
    label = 'SELECTIVE_50';
    maxDotsSlots = 3;
    maxSsdSlots = 5;
    reason = `Partial breadth/turnover support (breadth ${(lastBreadth * 100).toFixed(1)}%, turn ${turnoverRatio10v60.toFixed(2)}x)`;
  } else {
    exposure = 0.0;
    label = 'DEFENSIVE_CASH_0';
    maxDotsSlots = 0;
    maxSsdSlots = 0;
    reason = `Bear drought (Index < MA20, breadth ${(lastBreadth * 100).toFixed(1)}% < 40%, turn ${turnoverRatio10v60.toFixed(2)}x)`;
  }

  return {
    asOfDate: n > 0 ? dates[n - 1] : asOfDate,
    exposure,
    exposurePct: Math.round(exposure * 100),
    label,
    maxDotsSlots,
    maxSsdSlots,
    breadthMa20Pct: +(lastBreadth * 100).toFixed(1),
    turnoverRatio10v60: +turnoverRatio10v60.toFixed(2),
    aboveMa20,
    mktIdx: +lastIdx.toFixed(4),
    mktMa20: +mktMa20.toFixed(4),
    liquidCount: lastLiqCnt,
    isSufficientUniverse,
    reason,
    mktIdxByDate,
  };
}

/**
 * Computes 10-session compounded leave-one-out peer sector return per symbol.
 */
export function computeLeaveOneOutSectorRet10(stockSeries = [], asOfDate = null) {
  const secDateAgg = new Map();
  const prepared = [];

  for (const item of stockSeries || []) {
    const sym = String(item?.sym || item?.symbol || '').toUpperCase().trim();
    const sector = String(item?.sector || 'Unknown').trim();
    const cs = sanitizeCandles(item?.adjusted || item?.candles || [], asOfDate);
    if (!sym || cs.length < 2) continue;
    prepared.push({ sym, sector, cs });

    if (sector && sector !== 'Unknown' && sector !== 'Other') {
      for (let i = 1; i < cs.length; i++) {
        if (cs[i - 1].close <= 0) continue;
        const r = cs[i].close / cs[i - 1].close - 1;
        if (Math.abs(r) <= 0.165) {
          const key = `${cs[i].date}|${sector}`;
          let agg = secDateAgg.get(key);
          if (!agg) {
            agg = { sum: 0, cnt: 0 };
            secDateAgg.set(key, agg);
          }
          agg.sum += r;
          agg.cnt += 1;
        }
      }
    }
  }

  const out = new Map();
  for (const { sym, sector, cs } of prepared) {
    if (!sector || sector === 'Unknown' || sector === 'Other') {
      out.set(sym, 0);
      continue;
    }
    const start = Math.max(1, cs.length - 10);
    let logSum = 0;
    let validCnt = 0;
    for (let i = start; i < cs.length; i++) {
      const agg = secDateAgg.get(`${cs[i].date}|${sector}`);
      if (!agg || agg.cnt < 5 || cs[i - 1].close <= 0) continue;
      const ownR = cs[i].close / cs[i - 1].close - 1;
      const loo = Math.abs(ownR) <= 0.165
        ? (agg.sum - ownR) / (agg.cnt - 1)
        : agg.sum / agg.cnt;
      logSum += Math.log1p(Math.max(-0.5, Math.min(0.5, loo)));
      validCnt += 1;
    }
    out.set(sym, validCnt >= 5 ? Math.expm1(logSum) : 0);
  }
  return out;
}

/**
 * Computes raw 8-factor Supply-Demand features for one equity up to `asOfDate`.
 */
export function computeStockSupplyDemandFeatures({
  symbol = '',
  candles = [],
  dailyRollup = {},
  mktIdxByDate = null,
  sectorRet10d = 0,
  asOfDate = null,
} = {}) {
  const sym = String(symbol || '').toUpperCase().trim();
  const cs = sanitizeCandles(candles, asOfDate);
  const n = cs.length;
  if (n < 20) {
    return {
      symbol: sym,
      isLiquid: false,
      isPureSsdEligible: false,
      isUpperCircuit: false,
      avgTurnover20: 0,
      ltp: n > 0 ? cs[n - 1].close : 0,
      components: null,
    };
  }

  const curr = cs[n - 1];
  const prev = cs[n - 2];
  const ret1d = prev.close > 0 ? curr.close / prev.close - 1 : 0;
  const cThr = curr.date >= '2026-04-01' ? 0.140 : 0.092;
  const isUpperCircuit = ret1d >= cThr && curr.close >= curr.high * 0.999;

  let turn20Sum = 0;
  let turn20Cnt = 0;
  for (let i = Math.max(0, n - 20); i < n; i++) {
    turn20Sum += cs[i].turnover;
    turn20Cnt += 1;
  }
  const avgTurnover20 = turn20Cnt > 0 ? turn20Sum / turn20Cnt : 0;
  const isLiquid = avgTurnover20 >= SSD_DOTS_LIQUIDITY_FLOOR_NPR;
  const isPureSsdEligible = avgTurnover20 >= SSD_MIN_TURNOVER_NPR && !isUpperCircuit;

  // 1. Price proximity to 60d high & RS proximity to 60d RS high
  let high60 = 0;
  let rsHigh60 = 0;
  let currRs = NaN;
  for (let i = Math.max(0, n - 60); i < n; i++) {
    if (cs[i].close > high60) high60 = cs[i].close;
    const mIdx = mktIdxByDate instanceof Map ? mktIdxByDate.get(cs[i].date) : null;
    if (mIdx && mIdx > 0) {
      const rs = cs[i].close / mIdx;
      if (rs > rsHigh60) rsHigh60 = rs;
      if (i === n - 1) currRs = rs;
    }
  }
  const distFrom60dHigh = high60 > 0 ? curr.close / high60 - 1 : 0;
  const rsDist60dHigh = Number.isFinite(currRs) && rsHigh60 > 0 ? currRs / rsHigh60 - 1 : distFrom60dHigh;

  // 2. Broker microstructure up to curr.date
  const bDates = Object.keys(dailyRollup || {})
    .filter((d) => d <= curr.date && dailyRollup[d] && typeof dailyRollup[d] === 'object')
    .sort();
  const bn = bDates.length;
  const bStats = [];
  for (let i = Math.max(0, bn - 30); i < bn; i++) {
    const s = summarizeDayBroker(dailyRollup[bDates[i]]);
    if (s) bStats.push(s);
  }

  let cleanAccum10d = 0;
  if (bStats.length >= 5) {
    const last10 = bStats.slice(-10);
    const meanTop5 = last10.reduce((a, s) => a + s.top5NetRatio, 0) / last10.length;
    const latestOv = Math.max(0, Math.min(1, last10[last10.length - 1].overlapRatio));
    cleanAccum10d = meanTop5 * (1 - latestOv);
  }

  let brokerOverlap5d = 0;
  let top1Whale5d = 0;
  if (bStats.length >= 3) {
    const last5 = bStats.slice(-5);
    brokerOverlap5d = last5.reduce((a, s) => a + s.overlapRatio, 0) / last5.length;
    top1Whale5d = last5.reduce((a, s) => a + s.top1NetRatio, 0) / last5.length;
  }

  // 30d ticket size Z-score averaged over last 5 days
  let ticketSize5dZ = 0;
  const validQty = bStats.filter((s) => Number.isFinite(s.avgTradeQty));
  if (validQty.length >= 15) {
    const meanQ = validQty.reduce((a, s) => a + s.avgTradeQty, 0) / validQty.length;
    const varQ = validQty.reduce((a, s) => a + (s.avgTradeQty - meanQ) ** 2, 0) / (validQty.length - 1);
    const sdQ = Math.sqrt(varQ);
    if (sdQ > 0) {
      const last5Q = validQty.slice(-5);
      const zSum = last5Q.reduce(
        (a, s) => a + Math.max(-5, Math.min(5, (s.avgTradeQty - meanQ) / sdQ)),
        0
      );
      ticketSize5dZ = zSum / last5Q.length;
    }
  }

  return {
    symbol: sym,
    date: curr.date,
    ltp: curr.close,
    avgTurnover20: Math.round(avgTurnover20),
    isLiquid,
    isPureSsdEligible,
    isUpperCircuit,
    components: {
      rsDist60dHigh,
      distFrom60dHigh,
      cleanAccum10d,
      ticketSize5dZ,
      sectorRet10d: Number.isFinite(sectorRet10d) ? sectorRet10d : 0,
      brokerOverlap5d,
      logTurnover20d: Math.log1p(Math.max(0, avgTurnover20)),
      top1Whale5d,
    },
  };
}

function rankMapFromEntries(entries) {
  const valid = entries.filter(([, val]) => Number.isFinite(val));
  valid.sort((a, b) => a[1] - b[1]);
  const n = valid.length;
  const out = new Map();
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && valid[j + 1][1] === valid[i][1]) j += 1;
    const pct = ((i + j) / 2 + 1) / n;
    for (let k = i; k <= j; k++) out.set(valid[k][0], pct);
    i = j + 1;
  }
  return out;
}

/**
 * Cross-sectionally ranks all liquid non-circuit equities using the exact S_SD equation.
 */
export function rankCrossSectionalSupplyDemand(featureList = []) {
  const universe = (featureList || []).filter(
    (f) => f && f.components && f.isLiquid && !f.isUpperCircuit
  );
  const rankPool = universe.length >= 2
    ? universe
    : (featureList || []).filter((f) => f && f.components);

  const factorRankMaps = {};
  for (const key of Object.keys(SSD_WEIGHTS)) {
    factorRankMaps[key] = rankMapFromEntries(
      rankPool.map((f) => [f.symbol, f.components[key]])
    );
  }

  const rawEntries = [];
  const rawBySym = new Map();
  for (const f of rankPool) {
    let score = 0;
    for (const [key, weight] of Object.entries(SSD_WEIGHTS)) {
      const p = factorRankMaps[key].get(f.symbol);
      const r = p !== undefined ? 2 * p - 1 : 0;
      score += weight * r;
    }
    rawBySym.set(f.symbol, score);
    rawEntries.push([f.symbol, score]);
  }

  const pctBySym = rankMapFromEntries(rawEntries);
  const result = new Map();
  for (const f of featureList || []) {
    const raw = rawBySym.get(f.symbol);
    const pct = pctBySym.get(f.symbol);
    result.set(f.symbol, {
      ...f,
      ssdRaw: raw !== undefined ? +raw.toFixed(4) : null,
      ssdPct: pct !== undefined ? +(pct * 100).toFixed(1) : null,
    });
  }
  return result;
}
