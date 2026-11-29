/**
 * scripts/audit-predictor-portfolio-truth.ts
 *
 * Layer 1 & Layer 2 Audit for Predictor Hub & Portfolio / IPO Hub:
 *  - Part A (Layer 1): Multi-Date SQLite Ground-Truth & Express API Parity Reconciliation
 *      Tests /api/predict/*, /api/agent/stock/:symbol, /api/stock/:symbol/predict,
 *      /api/price-history/:symbol, /api/dividend-history/:symbol, /api/today-prices?date=...,
 *      /api/broker-analysis/*, /api/signals/track-record, /api/ipo/*, /api/meroshare/dp-list,
 *      /api/portfolio/calculate, /api/telegram/status, /api/discord/status.
 *  - Part B (Layer 2): Static Source, Prop/Date-Wiring, Layer Isolation & Fallback Audit
 *      Inspects PredictorHub, NepseAgentDashboard, Master100ProfitWorkstation,
 *      AlphaCommandCenter, ShortTermProfitPlan, EntryExitAnalyzer (+ analyzer sub-cards,
 *      StockCandlestickChart), InvestorDecisionGuideModal, PortfolioHub, Portfolio,
 *      MeroShareHub, CapitalRiskSimulatorView, CapitalRiskSimulatorBar, IPOList.
 *
 * Outputs: audit-reports/predictor-portfolio-truth-and-wiring-audit.json
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { spawn, type ChildProcess } from 'child_process';

const DB_PATH = path.resolve(process.cwd(), 'proxy/data/drabyashree_ledger.db');
const API_BASE = 'http://127.0.0.1:5000';
const OUTPUT_PATH = path.resolve(process.cwd(), 'audit-reports/predictor-portfolio-truth-and-wiring-audit.json');

interface TruthCheckResult {
  area: 'Predictor' | 'Agent' | 'EntryExit' | 'ProfitPlan' | 'MacroSentiment' | 'Portfolio' | 'IPO';
  name: string;
  date: string;
  endpoint: string;
  passed: boolean;
  httpStatus: number;
  timeMs: number;
  expectedSummary: any;
  actualSummary: any;
  discrepancies: string[];
}

interface StaticWiringFinding {
  file: string;
  area: string;
  issues: string[];
  severity: 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
  details: string[];
}

async function fetchJson(
  endpoint: string,
  opts: { method?: string; body?: any; timeoutMs?: number } = {}
): Promise<{ status: number; data: any; timeMs: number }> {
  const { method = 'GET', body, timeoutMs = 30000 } = opts;
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${API_BASE}${endpoint}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    let data: any = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { status: res.status, data, timeMs: Date.now() - t0 };
  } catch (err: any) {
    clearTimeout(timer);
    return { status: 0, data: { error: err?.message || 'fetch failed' }, timeMs: Date.now() - t0 };
  }
}

function getSqliteGroundTruth() {
  const db = new Database(DB_PATH, { readonly: true });
  try {
    const dates = (
      db
        .prepare(
          `SELECT trade_date
           FROM daily_stock_summary
           GROUP BY trade_date
           HAVING COUNT(*) >= 100
           ORDER BY trade_date DESC
           LIMIT 3`
        )
        .all() as Array<{ trade_date: string }>
    ).map((r) => r.trade_date);

    const t0 = dates[0];
    const t1 = dates[1] || dates[0];
    const t2 = dates[2] || t1;

    const getBenchmark = (dt: string) =>
      db
        .prepare(
          `SELECT trade_date, total_volume, total_turnover, total_transactions
           FROM official_exchange_benchmarks WHERE trade_date = ?`
        )
        .get(dt) as any;

    const getStockOnDate = (sym: string, dt: string) =>
      db
        .prepare(
          `SELECT UPPER(symbol) as symbol, trade_date, open_price, high_price, low_price, close_price, total_volume, total_turnover
           FROM daily_stock_summary WHERE UPPER(symbol) = UPPER(?) AND trade_date = ?`
        )
        .get(sym, dt) as any;

    const getHistoryCount = (sym: string) =>
      (
        db
          .prepare(
            `SELECT COUNT(*) as cnt, MIN(trade_date) as minDate, MAX(trade_date) as maxDate
             FROM daily_stock_summary WHERE UPPER(symbol) = UPPER(?)`
          )
          .get(sym) as any
      ) || { cnt: 0 };

    const getLatestMacro = () => {
      try {
        return db.prepare(`SELECT * FROM nrb_macro_indicators ORDER BY updated_at DESC LIMIT 1`).get();
      } catch {
        return null;
      }
    };

    const getLatestNewsCount = () => {
      try {
        return (db.prepare(`SELECT COUNT(*) as cnt FROM news_sentiment_articles`).get() as any)?.cnt ?? 0;
      } catch {
        return null;
      }
    };

    return {
      t0,
      t1,
      t2,
      benchT0: getBenchmark(t0),
      benchT1: getBenchmark(t1),
      nabilT0: getStockOnDate('NABIL', t0),
      nabilT1: getStockOnDate('NABIL', t1),
      chclT0: getStockOnDate('CHCL', t0),
      chclT1: getStockOnDate('CHCL', t1),
      cbblT0: getStockOnDate('CBBL', t0),
      kblT0: getStockOnDate('KBL', t0),
      nabilHist: getHistoryCount('NABIL'),
      macroRow: getLatestMacro(),
      newsCount: getLatestNewsCount(),
    };
  } finally {
    db.close();
  }
}

async function runLayer1TruthChecks(truth: ReturnType<typeof getSqliteGroundTruth>): Promise<TruthCheckResult[]> {
  const results: TruthCheckResult[] = [];
  const checkCorruptStrings = (obj: any, label: string, discrepancies: string[]) => {
    const s = JSON.stringify(obj);
    if (/"NaN"|:\s*null\b/.test(s) && /"price":\s*null/.test(s)) {
      // Only flag literal string "NaN" / "undefined" / "[object Object]"
    }
    if (/"NaN"|"undefined"|\[object Object\]|"Infinity"/.test(s)) {
      discrepancies.push(`${label} payload contains corrupt serialized string literal`);
    }
  };

  // 1. /api/predict/nepse (latest + date param check)
  {
    const r0 = await fetchJson('/api/predict/nepse');
    const r1 = await fetchJson(`/api/predict/nepse?date=${encodeURIComponent(truth.t1)}`);
    const disc: string[] = [];
    if (r0.status !== 200 || !r0.data?.prediction) {
      disc.push(`HTTP ${r0.status} or missing prediction object`);
    } else {
      const p = r0.data.prediction;
      if (!Number.isFinite(Number(p.confidence)) || p.confidence < 0 || p.confidence > 100) {
        disc.push(`Invalid confidence: ${p.confidence}`);
      }
      if (!p.direction || !['up', 'down', 'consolidate'].includes(p.direction)) {
        disc.push(`Invalid direction: ${p.direction}`);
      }
      if (!p.targets?.target1 || !p.targets?.stopFloor) {
        disc.push('Missing targets (target1 / stopFloor)');
      }
      checkCorruptStrings(r0.data, 'predict/nepse', disc);
      // Compare with historical query param
      if (r1.status === 200 && r1.data?.prediction) {
        const sameDate = r1.data.prediction.prediction_date === p.prediction_date;
        const sameTarget = r1.data.prediction.targets?.target1 === p.targets?.target1;
        if (sameDate && sameTarget) {
          disc.push(
            `HIST_DATE_UNSUPPORTED: /api/predict/nepse?date=${truth.t1} returned identical prediction_date (${p.prediction_date}) and target1 (${p.targets?.target1}) as Latest`
          );
        }
      }
    }
    results.push({
      area: 'Predictor',
      name: 'NEPSE Index Predictor & Multi-Date Query',
      date: `${truth.t0} vs ${truth.t1}`,
      endpoint: '/api/predict/nepse',
      passed: disc.length === 0,
      httpStatus: r0.status,
      timeMs: r0.timeMs,
      expectedSummary: { latestBench: truth.benchT0?.trade_date, historicalTested: truth.t1 },
      actualSummary: {
        direction: r0.data?.prediction?.direction,
        confidence: r0.data?.prediction?.confidence,
        predictionDate: r0.data?.prediction?.prediction_date,
        t1DateReturned: r1.data?.prediction?.prediction_date,
      },
      discrepancies: disc,
    });
  }

  // 2. /api/predict/stocks across presets & filters
  {
    const base = await fetchJson('/api/predict/stocks?preset=PRESET_A_BASELINE');
    const momPreset = await fetchJson('/api/predict/stocks?preset=PRESET_C_MOMENTUM_TREND');
    const valPreset = await fetchJson('/api/predict/stocks?preset=PRESET_D_CONSERVATIVE_VALUE');
    const fMom = await fetchJson('/api/predict/stocks?filter=momentum');
    const fVol = await fetchJson('/api/predict/stocks?filter=volume');
    const fCat = await fetchJson('/api/predict/stocks?filter=catalyst');
    const t1Stocks = await fetchJson(`/api/predict/stocks?date=${encodeURIComponent(truth.t1)}`);

    const disc: string[] = [];
    if (base.status !== 200 || !Array.isArray(base.data?.data) || base.data.data.length === 0) {
      disc.push(`HTTP ${base.status} or empty screener list`);
    } else {
      const topBase = base.data.data.slice(0, 5).map((x: any) => `${x.symbol}:${x.composite_score}`);
      const topMom = Array.isArray(momPreset.data?.data)
        ? momPreset.data.data.slice(0, 5).map((x: any) => `${x.symbol}:${x.composite_score}`)
        : [];
      const topVal = Array.isArray(valPreset.data?.data)
        ? valPreset.data.data.slice(0, 5).map((x: any) => `${x.symbol}:${x.composite_score}`)
        : [];
      if (JSON.stringify(topBase) === JSON.stringify(topMom) && JSON.stringify(topBase) === JSON.stringify(topVal)) {
        disc.push(
          `PRESET_IGNORED_BY_SERVER: /api/predict/stocks?preset=... returned identical top-5 rankings & scores across PRESET_A_BASELINE, PRESET_C_MOMENTUM_TREND, and PRESET_D_CONSERVATIVE_VALUE (${topBase.join(', ')})`
        );
      }
      if (Array.isArray(t1Stocks.data?.data)) {
        const topT1 = t1Stocks.data.data.slice(0, 5).map((x: any) => `${x.symbol}:${x.composite_score}`);
        if (JSON.stringify(topBase) === JSON.stringify(topT1)) {
          disc.push(`HIST_DATE_UNSUPPORTED: /api/predict/stocks?date=${truth.t1} returned identical scores to Latest`);
        }
      }
      const nabilItem = base.data.data.find((x: any) => String(x.symbol).toUpperCase() === 'NABIL');
      if (nabilItem && truth.nabilT0?.close_price && Math.abs(Number(nabilItem.ltp) - Number(truth.nabilT0.close_price)) > 0.5) {
        disc.push(`NABIL LTP mismatch: API=${nabilItem.ltp} vs SQLite(${truth.t0})=${truth.nabilT0.close_price}`);
      }
      checkCorruptStrings(base.data.data.slice(0, 15), 'predict/stocks', disc);
    }

    results.push({
      area: 'Predictor',
      name: 'Composite Stock Screener Presets & Filters',
      date: truth.t0,
      endpoint: '/api/predict/stocks?preset=...',
      passed: disc.length === 0,
      httpStatus: base.status,
      timeMs: base.timeMs,
      expectedSummary: { nabilCloseT0: truth.nabilT0?.close_price, distinctPresets: 3 },
      actualSummary: {
        baseCount: base.data?.count,
        momFilterCount: fMom.data?.count,
        volFilterCount: fVol.data?.count,
        catFilterCount: fCat.data?.count,
        top3Base: base.data?.data?.slice(0, 3).map((x: any) => ({ s: x.symbol, sc: x.composite_score })),
        top3MomPreset: momPreset.data?.data?.slice(0, 3).map((x: any) => ({ s: x.symbol, sc: x.composite_score })),
      },
      discrepancies: disc,
    });
  }

  // 3. /api/predict/macro, /api/predict/sentiment, /api/predict/events
  {
    const macroRes = await fetchJson('/api/predict/macro');
    const sentRes = await fetchJson('/api/predict/sentiment');
    const evtRes = await fetchJson('/api/predict/events');
    const disc: string[] = [];

    if (macroRes.status !== 200 || !macroRes.data?.data) {
      disc.push(`Macro endpoint HTTP ${macroRes.status}`);
    } else {
      const m = macroRes.data.data;
      if (m.m2_growth_pct == null && m.interest_rate_pct == null && m.cpi_inflation_pct == null) {
        disc.push('Macro payload has all null indicators');
      }
      if (m.isOfflineFallback) {
        disc.push('Macro endpoint flagged isOfflineFallback=true');
      }
    }

    if (sentRes.status !== 200 || !Array.isArray(sentRes.data?.data) || sentRes.data.data.length === 0) {
      disc.push(`Sentiment feed HTTP ${sentRes.status} or empty (${sentRes.data?.data?.length ?? 0} articles)`);
    } else {
      const badScores = sentRes.data.data.filter(
        (n: any) => !Number.isFinite(Number(n.sentiment_score)) || Number(n.sentiment_score) < -1 || Number(n.sentiment_score) > 1
      );
      if (badScores.length > 0) disc.push(`${badScores.length} news articles have out-of-range sentiment_score`);
    }

    if (evtRes.status !== 200) disc.push(`Events endpoint HTTP ${evtRes.status}`);

    results.push({
      area: 'MacroSentiment',
      name: 'NRB Macro Pulse, News Sentiment & Event Flags',
      date: truth.t0,
      endpoint: '/api/predict/macro + sentiment + events',
      passed: disc.length === 0,
      httpStatus: macroRes.status,
      timeMs: macroRes.timeMs + sentRes.timeMs + evtRes.timeMs,
      expectedSummary: { sqliteNewsCount: truth.newsCount },
      actualSummary: {
        macroKeys: macroRes.data?.data ? Object.keys(macroRes.data.data) : [],
        newsCount: sentRes.data?.data?.length ?? 0,
        sampleHeadline: sentRes.data?.data?.[0]?.headline?.slice(0, 60),
      },
      discrepancies: disc,
    });
  }

  // 4. /api/agent/stock/:symbol & /api/stock/:symbol/predict (NABIL, CHCL, KBL)
  for (const sym of ['NABIL', 'CHCL', 'KBL']) {
    const dbRow = sym === 'NABIL' ? truth.nabilT0 : sym === 'CHCL' ? truth.chclT0 : truth.kblT0;
    const agRes = await fetchJson(`/api/agent/stock/${sym}`);
    const predRes = await fetchJson(`/api/stock/${sym}/predict`);
    const disc: string[] = [];

    if (agRes.status !== 200 || !agRes.data?.data?.quote) {
      disc.push(`/api/agent/stock/${sym} HTTP ${agRes.status} or missing quote`);
    } else {
      const ltp = Number(agRes.data.data.quote.ltp);
      if (dbRow?.close_price && Math.abs(ltp - Number(dbRow.close_price)) > 0.5) {
        disc.push(`Agent quote LTP (${ltp}) differs from SQLite ${truth.t0} close (${dbRow.close_price})`);
      }
      checkCorruptStrings(agRes.data.data, `agent/stock/${sym}`, disc);
    }

    if (predRes.status !== 200 || !predRes.data?.prediction) {
      disc.push(`/api/stock/${sym}/predict HTTP ${predRes.status} or missing prediction`);
    } else {
      checkCorruptStrings(predRes.data, `stock/${sym}/predict`, disc);
    }

    results.push({
      area: 'Agent',
      name: `NEPSE Agent Dossier & 1D/3D/5D Prediction (${sym})`,
      date: truth.t0,
      endpoint: `/api/agent/stock/${sym} + /api/stock/${sym}/predict`,
      passed: disc.length === 0,
      httpStatus: agRes.status,
      timeMs: agRes.timeMs + predRes.timeMs,
      expectedSummary: { sqliteClose: dbRow?.close_price },
      actualSummary: {
        agentLtp: agRes.data?.data?.quote?.ltp,
        agentStance: agRes.data?.data?.executionPlan?.stance,
        setupScore: agRes.data?.data?.executionPlan?.setupScore,
        h1dUp: predRes.data?.prediction?.horizons?.['1d']?.upProb,
      },
      discrepancies: disc,
    });
  }

  // 5. Entry/Exit Analyzer endpoints: /api/price-history/:symbol, /api/dividend-history/:symbol, /api/signals/track-record
  for (const sym of ['NEPSE', 'NABIL', 'CHCL']) {
    const len = sym === 'NEPSE' ? 220 : 500;
    const hRes = await fetchJson(`/api/price-history/${sym}?length=${len}`);
    const disc: string[] = [];
    const rows = Array.isArray(hRes.data?.data) ? hRes.data.data : Array.isArray(hRes.data) ? hRes.data : [];

    if (hRes.status !== 200 || rows.length === 0) {
      disc.push(`/api/price-history/${sym}?length=${len} returned HTTP ${hRes.status} with ${rows.length} rows`);
    } else {
      const sorted = [...rows].sort((a, b) => String(a.date || a.trade_date || '').localeCompare(String(b.date || b.trade_date || '')));
      const last = sorted[sorted.length - 1];
      const lastClose = Number(last.close ?? last.closePrice ?? 0);
      const expectedLastClose =
        sym === 'NEPSE'
          ? 0
          : sym === 'NABIL'
          ? Number(truth.nabilT0?.close_price || 0)
          : Number(truth.chclT0?.close_price || 0);
      if (expectedLastClose > 0 && Math.abs(lastClose - expectedLastClose) > 1.0) {
        disc.push(`Latest history bar close (${lastClose} on ${last.date || last.trade_date}) vs SQLite (${expectedLastClose} on ${truth.t0})`);
      }
      if (sym !== 'NEPSE' && len >= 200 && rows.length <= 30) {
        disc.push(`HISTORY_TRUNCATED_TO_30_BARS: Requested ${len} sessions for ${sym} (needed for 50/200-EMA, 1Y/2Y chart, 500d analog), got only ${rows.length} bars (SQLite rows=${sym === 'NABIL' ? truth.nabilHist?.cnt : '?'})`);
      }
    }

    if (sym !== 'NEPSE') {
      const dRes = await fetchJson(`/api/dividend-history/${sym}`);
      const sRes = await fetchJson(`/api/signals/track-record?symbol=${sym}`);
      if (dRes.status !== 200) disc.push(`/api/dividend-history/${sym} HTTP ${dRes.status}`);
      if (sRes.status !== 200) disc.push(`/api/signals/track-record?symbol=${sym} HTTP ${sRes.status}`);
    }

    results.push({
      area: 'EntryExit',
      name: `OHLCV History, Dividends & Signal Track Record (${sym})`,
      date: truth.t0,
      endpoint: `/api/price-history/${sym}?length=${len}`,
      passed: disc.length === 0,
      httpStatus: hRes.status,
      timeMs: hRes.timeMs,
      expectedSummary: {
        expectedClose: sym === 'NEPSE' ? 'index-history' : sym === 'NABIL' ? truth.nabilT0?.close_price : truth.chclT0?.close_price,
        requestedBars: len,
        sqliteRowsNabil: truth.nabilHist?.cnt,
      },
      actualSummary: { barCount: rows.length, latestDate: rows[rows.length - 1]?.date || rows[0]?.date },
      discrepancies: disc,
    });
  }

  // 6. Portfolio & IPO endpoints + Multi-date today-prices parity
  {
    const tpT0 = await fetchJson(`/api/today-prices?date=${encodeURIComponent(truth.t0)}`);
    const tpT1 = await fetchJson(`/api/today-prices?date=${encodeURIComponent(truth.t1)}`);
    const ipoLive = await fetchJson('/api/ipo/live-listings');
    const ipoResComp = await fetchJson('/api/ipo-result/companies');
    const dpList = await fetchJson('/api/meroshare/dp-list');
    const calcRes = await fetchJson('/api/portfolio/calculate', {
      method: 'POST',
      body: { holdings: [{ symbol: 'NABIL', quantity: 100, avgPrice: 500 }] },
    });
    const tgStat = await fetchJson('/api/telegram/status');
    const dcStat = await fetchJson('/api/discord/status');

    const disc: string[] = [];
    const list0 = Array.isArray(tpT0.data?.data) ? tpT0.data.data : [];
    const list1 = Array.isArray(tpT1.data?.data) ? tpT1.data.data : [];
    const nab0 = list0.find((x: any) => String(x.symbol).toUpperCase() === 'NABIL');
    const nab1 = list1.find((x: any) => String(x.symbol).toUpperCase() === 'NABIL');
    if (truth.nabilT0?.close_price && (!nab0 || Math.abs(Number(nab0.ltp ?? nab0.closePrice) - Number(truth.nabilT0.close_price)) > 0.5)) {
      disc.push(`today-prices T0 NABIL mismatch: api=${nab0?.ltp} vs db=${truth.nabilT0.close_price}`);
    }
    if (truth.nabilT1?.close_price && (!nab1 || Math.abs(Number(nab1.ltp ?? nab1.closePrice) - Number(truth.nabilT1.close_price)) > 0.5)) {
      disc.push(`today-prices T1 NABIL mismatch: api=${nab1?.ltp} vs db=${truth.nabilT1.close_price}`);
    }
    if (ipoLive.status !== 200) disc.push(`/api/ipo/live-listings HTTP ${ipoLive.status}`);
    if (ipoResComp.status !== 200 || !Array.isArray(ipoResComp.data?.data)) disc.push(`/api/ipo-result/companies HTTP ${ipoResComp.status}`);
    if (dpList.status !== 200) disc.push(`/api/meroshare/dp-list HTTP ${dpList.status}`);
    if (calcRes.status !== 200 || !calcRes.data?.data?.holdings) disc.push(`/api/portfolio/calculate HTTP ${calcRes.status} or missing data.holdings`);
    if (tgStat.status !== 200) disc.push(`/api/telegram/status HTTP ${tgStat.status}`);
    if (dcStat.status !== 200) disc.push(`/api/discord/status HTTP ${dcStat.status}`);

    results.push({
      area: 'Portfolio',
      name: 'Today-Prices Multi-Date Parity & Portfolio/Alert APIs',
      date: `${truth.t0} vs ${truth.t1}`,
      endpoint: '/api/today-prices + /api/portfolio/calculate + telegram/discord status',
      passed: disc.length === 0,
      httpStatus: tpT0.status,
      timeMs: tpT0.timeMs + calcRes.timeMs,
      expectedSummary: { dbNabilT0: truth.nabilT0?.close_price, dbNabilT1: truth.nabilT1?.close_price },
      actualSummary: {
        apiNabilT0: nab0?.ltp ?? nab0?.closePrice,
        apiNabilT1: nab1?.ltp ?? nab1?.closePrice,
        calcHoldingsCount: calcRes.data?.data?.holdings?.length ?? 0,
        telegramConfigured: tgStat.data?.isConfigured,
        discordConfigured: dcStat.data?.isConfigured,
      },
      discrepancies: disc,
    });

    results.push({
      area: 'IPO',
      name: 'IPO Live Listings, Allotment Companies & MeroShare DP List',
      date: 'live',
      endpoint: '/api/ipo/live-listings + /api/ipo-result/companies + /api/meroshare/dp-list',
      passed: ipoLive.status === 200 && ipoResComp.status === 200 && dpList.status === 200,
      httpStatus: ipoLive.status,
      timeMs: ipoLive.timeMs + ipoResComp.timeMs + dpList.timeMs,
      expectedSummary: { http200Required: true },
      actualSummary: {
        liveListingsCount: ipoLive.data?.count ?? ipoLive.data?.data?.length ?? 0,
        liveListingsStale: Boolean(ipoLive.data?.isStale),
        resultCompaniesCount: ipoResComp.data?.data?.length ?? 0,
        dpListStatus: dpList.status,
      },
      discrepancies: [
        ...(ipoLive.status !== 200 ? [`live-listings HTTP ${ipoLive.status}`] : []),
        ...(ipoResComp.status !== 200 ? [`ipo-result/companies HTTP ${ipoResComp.status}`] : []),
        ...(dpList.status !== 200 ? [`dp-list HTTP ${dpList.status}`] : []),
      ],
    });
  }

  return results;
}

function runLayer2StaticWiringAudit(): StaticWiringFinding[] {
  const findings: StaticWiringFinding[] = [];
  const root = process.cwd();
  const readRel = (rel: string) => {
    const fp = path.resolve(root, rel);
    return fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8') : '';
  };

  // Check Layer Isolation across all Predictor & Portfolio/IPO UI files
  const targetFiles: Array<{ rel: string; area: string }> = [
    { rel: 'src/components/PredictorHub.jsx', area: 'PredictorHub' },
    { rel: 'src/components/NepseAgentDashboard.jsx', area: 'Predictor / NEPSE Agent' },
    { rel: 'src/components/Master100ProfitWorkstation.tsx', area: 'Predictor / 100% Master Guide' },
    { rel: 'src/components/AlphaCommandCenter.tsx', area: 'Predictor / 5-Step Alpha Command Desk' },
    { rel: 'src/components/ShortTermProfitPlan.jsx', area: 'Predictor / 1-2W Profit Plan' },
    { rel: 'src/components/EntryExitAnalyzer.tsx', area: 'Predictor / Entry-Exit Analyzer' },
    { rel: 'src/components/charts/StockCandlestickChart.tsx', area: 'Predictor / Candlestick Chart' },
    { rel: 'src/components/InvestorDecisionGuideModal.jsx', area: 'Predictor / Decision Guide Modal' },
    { rel: 'src/components/PortfolioHub.jsx', area: 'Portfolio & IPO Hub' },
    { rel: 'src/components/Portfolio.jsx', area: 'Portfolio / My Portfolio' },
    { rel: 'src/components/MeroShareHub.jsx', area: 'Portfolio / MeroShare & Bulk IPO' },
    { rel: 'src/components/CapitalRiskSimulatorView.jsx', area: 'Portfolio / Risk Simulator' },
    { rel: 'src/components/CapitalRiskSimulatorBar.jsx', area: 'Portfolio / Risk Simulator Bar' },
    { rel: 'src/components/IPOList.jsx', area: 'Services / IPOList' },
  ];

  const analyzerDir = path.resolve(root, 'src/components/analyzer');
  if (fs.existsSync(analyzerDir)) {
    for (const f of fs.readdirSync(analyzerDir)) {
      if (f.endsWith('.tsx') || f.endsWith('.jsx')) {
        targetFiles.push({ rel: `src/components/analyzer/${f}`, area: `Analyzer / ${f}` });
      }
    }
  }

  for (const tf of targetFiles) {
    const code = readRel(tf.rel);
    if (!code) continue;
    const issues: string[] = [];
    const details: string[] = [];

    if (/better-sqlite3|from ['"]pg['"]|require\(['"]pg['"]\)/.test(code)) {
      issues.push('LAYER_ISOLATION_DB_IMPORT');
      details.push('Direct database client import detected inside UI component');
    }
    if (/generateDynamicStockCandles|createFakePrices|mockHoldings/i.test(code)) {
      issues.push('SYNTHETIC_FALLBACK_REFERENCE');
      details.push('References synthetic/mock fallback helpers');
    }
    findings.push({
      file: tf.rel,
      area: tf.area,
      issues,
      severity: issues.length > 0 ? 'HIGH' : 'INFO',
      details,
    });
  }

  // Deep check 1: PredictorHub preset param vs proxy/server.mjs
  const predHub = readRel('src/components/PredictorHub.jsx');
  const srv = readRel('proxy/server.mjs');
  if (predHub.includes('/api/predict/stocks?preset=') && !/req\.query\.preset/.test(srv.slice(srv.indexOf('/api/predict/stocks'), srv.indexOf('/api/predict/sentiment')))) {
    findings.push({
      file: 'src/components/PredictorHub.jsx + proxy/server.mjs',
      area: 'Predictor / Stock Screener',
      issues: ['PRESET_QUERY_PARAM_IGNORED'],
      severity: 'HIGH',
      details: [
        'PredictorHub.jsx sends ?preset=${activeStrategyPreset} to /api/predict/stocks, but proxy/server.mjs does not read req.query.preset (always calls scoreAllStocks(stockList) with fixed default weights).',
      ],
    });
  }

  // Deep check 2: Historical Date Support in PredictorHub & PortfolioHub vs ServicesHub
  const hasPredictorDatePicker = /SessionDateDropdown|selectedSessionDate|selectedDate/.test(predHub);
  if (!hasPredictorDatePicker) {
    findings.push({
      file: 'src/components/PredictorHub.jsx',
      area: 'PredictorHub',
      issues: ['NO_HISTORICAL_DATE_SELECTOR'],
      severity: 'MEDIUM',
      details: [
        'PredictorHub has no SessionDateDropdown or date prop; users cannot switch historical trading sessions across Index Predictor, Stock Screener, 1-2W Profit Plan, Master Guide, or NEPSE Agent.',
      ],
    });
  }

  const portHub = readRel('src/components/PortfolioHub.jsx') + '\n' + readRel('src/components/Portfolio.jsx');
  if (!/SessionDateDropdown|selectedSessionDate|selectedDate|valuationDate/.test(portHub)) {
    findings.push({
      file: 'src/components/PortfolioHub.jsx',
      area: 'PortfolioHub',
      issues: ['NO_PORTFOLIO_VALUATION_DATE_SELECTOR'],
      severity: 'LOW',
      details: [
        'PortfolioHub valuation switcher supports Prev Close / LTP / Live Market feeds, without a historical session date dropdown (unlike ServicesHub).',
      ],
    });
  }

  // Deep check 3: EntryExitAnalyzer StockCandlestickChart vs onFetchMore wiring
  const eeCode = readRel('src/components/EntryExitAnalyzer.tsx');
  if (eeCode.includes('<StockCandlestickChart') && !eeCode.includes('onFetchMore=')) {
    findings.push({
      file: 'src/components/EntryExitAnalyzer.tsx',
      area: 'EntryExitAnalyzer / Chart & S/R',
      issues: ['MISSING_CHART_ONFETCHMORE_PROP'],
      severity: 'LOW',
      details: [
        'EntryExitAnalyzer does not pass onFetchMore prop to StockCandlestickChart (relies on initial 500-session preload, so MAX button (>500 days) will not trigger additional historical fetch).',
      ],
    });
  }

  // Deep check 4: getPriceHistoryInternal 30-bar cap & NEPSE index offline gap
  const phStart = srv.indexOf('export async function getPriceHistoryInternal');
  const phEnd = srv.indexOf("app.get('/api/price-history/:symbol'", phStart);
  const phSlice = phStart >= 0 && phEnd > phStart ? srv.slice(phStart, phEnd) : '';
  if (phSlice.includes('Math.min(length, 30)')) {
    findings.push({
      file: 'proxy/server.mjs',
      area: 'EntryExit / Predictor / Chart History API',
      issues: ['PRICE_HISTORY_CAPPED_AT_30_BARS_WHEN_IN_SQLITE'],
      severity: 'HIGH',
      details: [
        'getPriceHistoryInternal() queries getSymbolHistoryFromDb(rawSymbol, Math.min(length, 30)) and returns immediately if >= 3 rows exist, short-circuiting full 220/500-day NEPSE/ShareSansar history even when length=500 is requested.',
      ],
    });
  }
  if (!phSlice.includes('loadLocalNepseIndexHistory') && phSlice.includes('getSymbolHistoryFromDb(rawSymbol')) {
    findings.push({
      file: 'proxy/server.mjs',
      area: 'Predictor / Index Predictor',
      issues: ['NO_LOCAL_NEPSE_INDEX_HISTORY_FALLBACK'],
      severity: 'HIGH',
      details: [
        'When /api/nots/index/history/58 is unavailable (offline/rate-limited/cold cache), getPriceHistoryInternal("NEPSE", 220) falls back to daily_stock_summary where symbol="NEPSE" has 0 rows, causing /api/predict/nepse to fail with insufficient_history.',
      ],
    });
  }

  return findings;
}

async function main() {
  console.log('========================================================================');
  console.log('AUDIT LAYER 1 & 2: PREDICTOR + PORTFOLIO/IPO SQLITE TRUTH & WIRING');
  console.log('========================================================================');

  let serverProc: ChildProcess | null = null;
  const ping0 = await fetchJson('/api/ping', { timeoutMs: 2000 });
  if (ping0.status === 0) {
    console.log('Starting proxy/server.mjs for truth audit...');
    serverProc = spawn('node', ['--max-old-space-size=2048', 'proxy/server.mjs'], {
      cwd: process.cwd(),
      stdio: 'ignore',
    });
    for (let i = 0; i < 45; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const p = await fetchJson('/api/ping', { timeoutMs: 1500 });
      if (p.status === 200 && p.data?.warmingUp === false) break;
    }
  }

  try {
    const truth = getSqliteGroundTruth();
    console.log(`SQLite dates: T0=${truth.t0}, T1=${truth.t1}, T2=${truth.t2}`);

    const truthChecks = await runLayer1TruthChecks(truth);
    const wiringFindings = runLayer2StaticWiringAudit();
    const wiringIssues = wiringFindings.filter((f) => f.issues.length > 0);

    const passedTruth = truthChecks.filter((t) => t.passed).length;
    const failedTruth = truthChecks.length - passedTruth;

    fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
    fs.writeFileSync(
      OUTPUT_PATH,
      JSON.stringify(
        {
          auditedAt: new Date().toISOString(),
          groundTruthDates: { t0: truth.t0, t1: truth.t1, t2: truth.t2 },
          layer1Summary: {
            total: truthChecks.length,
            passed: passedTruth,
            failed: failedTruth,
          },
          layer2Summary: {
            filesScanned: wiringFindings.length,
            flaggedFindingsCount: wiringIssues.length,
          },
          layer1TruthChecks: truthChecks,
          layer2WiringFindings: wiringIssues,
        },
        null,
        2
      ),
      'utf8'
    );

    console.log(`\nLayer 1 Truth Checks: ${passedTruth}/${truthChecks.length} passed, ${failedTruth} failed`);
    for (const tc of truthChecks) {
      console.log(`  [${tc.passed ? 'PASS' : 'FLAG'}] [${tc.area}] ${tc.name} (${tc.timeMs}ms)${tc.discrepancies.length ? ' -> ' + tc.discrepancies.join(' | ') : ''}`);
    }
    console.log(`\nLayer 2 Static Wiring: ${wiringIssues.length} flagged findings across ${wiringFindings.length} checks`);
    for (const wf of wiringIssues) {
      console.log(`  [${wf.severity}] ${wf.file}: ${wf.issues.join(', ')} -> ${wf.details[0]}`);
    }
    console.log(`\nReport written to: ${OUTPUT_PATH}`);
  } finally {
    if (serverProc) {
      serverProc.kill();
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
