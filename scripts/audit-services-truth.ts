/**
 * scripts/audit-services-truth.ts
 *
 * Layer 1 & Layer 2 Audit for all 128 Services Hub Services:
 *  - Part A: Static Wiring & Silent-Fallback Audit across all 128 services in ServicesHub.tsx
 *  - Part B: Multi-Date Express API vs SQLite Ground-Truth Reconciliation (T0, T1, T2)
 *  - Part C: Bundled Snapshot Integrity vs SQLite (broker_matrix_latest.json, broker_holdings_alltime.json, broker_matrices_historical.json)
 *
 * Outputs: audit-reports/services-truth-and-wiring-audit.json
 */

import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { spawn, type ChildProcess } from 'child_process';

const DB_PATH = path.resolve(process.cwd(), 'proxy/data/drabyashree_ledger.db');
const SERVICES_HUB_PATH = path.resolve(process.cwd(), 'src/components/ServicesHub.tsx');
const API_BASE = 'http://127.0.0.1:5000';
const OUTPUT_PATH = path.resolve(process.cwd(), 'audit-reports/services-truth-and-wiring-audit.json');

interface WiringFinding {
  id: string;
  name: string;
  cat: string;
  isHistorical: boolean;
  isPro: boolean;
  targetComponent: string;
  componentFile: string | null;
  issues: string[];
  details: string[];
}

interface TruthCheckResult {
  category: string;
  name: string;
  date: string;
  endpointOrFile: string;
  passed: boolean;
  httpStatus?: number;
  expectedSummary: any;
  actualSummary: any;
  discrepancies: string[];
}

async function fetchJson(endpoint: string, timeoutMs = 25000): Promise<{ status: number; data: any; timeMs: number }> {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${API_BASE}${endpoint}`, { signal: ctrl.signal });
    clearTimeout(timer);
    let data = null;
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

function resolveComponentFiles(hubContent: string): Record<string, string> {
  const map: Record<string, string> = {};
  const importRe = /import\s+(?:(\w+)|\{([^}]+)\})\s+from\s+['"]([^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = importRe.exec(hubContent)) !== null) {
    const relPath = m[3];
    if (!relPath.startsWith('.')) continue;
    const candidates = [
      path.resolve(process.cwd(), 'src/components', relPath + '.tsx'),
      path.resolve(process.cwd(), 'src/components', relPath + '.ts'),
      path.resolve(process.cwd(), 'src/components', relPath + '.jsx'),
      path.resolve(process.cwd(), 'src/components', relPath + '.js'),
      path.resolve(process.cwd(), 'src/components', relPath),
    ];
    const resolved = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
    if (!resolved) continue;
    if (m[1]) map[m[1]] = resolved;
    if (m[2]) {
      m[2].split(',').forEach((part) => {
        const clean = part.trim().split(/\s+as\s+/)[0].trim();
        if (clean) map[clean] = resolved;
      });
    }
  }
  const lazyRe = /const\s+(\w+)\s*=\s*retryableLazy\(\s*\(\)\s*=>\s*import\(['"]([^'"]+)['"]\)/g;
  while ((m = lazyRe.exec(hubContent)) !== null) {
    const relPath = m[2];
    const candidates = [
      path.resolve(process.cwd(), 'src/components', relPath + '.tsx'),
      path.resolve(process.cwd(), 'src/components', relPath + '.ts'),
      path.resolve(process.cwd(), 'src/components', relPath),
    ];
    const resolved = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
    if (resolved) map[m[1]] = resolved;
  }
  return map;
}

function runStaticWiringAudit(): { summary: any; findings: WiringFinding[] } {
  const content = fs.readFileSync(SERVICES_HUB_PATH, 'utf8');
  const compFileMap = resolveComponentFiles(content);

  // Extract HISTORICAL_SESSION_SERVICE_IDS
  const histMatch = content.match(/export const HISTORICAL_SESSION_SERVICE_IDS = new Set\(\[([\s\S]*?)\]\);/);
  const historicalIds = new Set<string>(
    histMatch ? Array.from(histMatch[1].matchAll(/['"]([^'"]+)['"]/g)).map((x) => x[1]) : []
  );

  // Extract PRO_SERVICE_IDS
  const proMatch = content.match(/export const PRO_SERVICE_IDS = new Set<string>\(\[([\s\S]*?)\]\);/);
  const proIds = new Set<string>(
    proMatch ? Array.from(proMatch[1].matchAll(/['"]([^'"]+)['"]/g)).map((x) => x[1]) : []
  );

  // Extract ALL_SERVICES
  const allStart = content.indexOf('const ALL_SERVICES');
  const allEnd = content.indexOf('];', allStart);
  const allBlock = content.slice(allStart, allEnd);
  const svcRe = /\{\s*id:\s*['"]([^'"]+)['"],\s*name:\s*['"]([^'"]+)['"][^}]+cat:\s*['"]([^'"]+)['"]/g;
  const services: Array<{ id: string; name: string; cat: string }> = [];
  let sm: RegExpExecArray | null;
  while ((sm = svcRe.exec(allBlock)) !== null) {
    services.push({ id: sm[1], name: sm[2], cat: sm[3] });
  }

  // Extract SERVICE_COMPONENTS lines
  const mapStart = content.indexOf('const SERVICE_COMPONENTS');
  const mapEnd = content.indexOf('\n};', mapStart);
  const mapBlock = content.slice(mapStart, mapEnd);

  const fileCache = new Map<string, string>();
  const readCached = (fp: string) => {
    if (!fileCache.has(fp)) fileCache.set(fp, fs.readFileSync(fp, 'utf8'));
    return fileCache.get(fp)!;
  };

  const findings: WiringFinding[] = [];

  for (const svc of services) {
    const entryRe = new RegExp(`['"]${svc.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]\\s*:\\s*([^\\n]+(?:\\n\\s+[^\\n'"}]+)*)`);
    const entryMatch = mapBlock.match(entryRe);
    const rhs = entryMatch ? entryMatch[1].trim() : '';

    // Identify target component name
    let compName = 'UNMAPPED';
    if (rhs.includes('UniversalScreener')) compName = 'UniversalScreener';
    else if (/^\(\s*props|\(\s*\(\{/.test(rhs)) {
      const jsxMatch = rhs.match(/<([A-Z]\w+)/);
      compName = jsxMatch ? jsxMatch[1] : 'InlineWrapper';
    } else {
      const directMatch = rhs.match(/^([A-Z]\w+)/);
      compName = directMatch ? directMatch[1] : 'InlineFn';
    }

    const compFile = compFileMap[compName] || null;
    const issues: string[] = [];
    const details: string[] = [];
    const isHistorical = historicalIds.has(svc.id);

    if (compName === 'UNMAPPED') {
      issues.push('UNMAPPED_SERVICE');
      details.push(`Service ${svc.id} has no entry in SERVICE_COMPONENTS`);
    }

    // Check inline wrapper prop forwarding
    if (rhs.includes('() =>') && rhs.includes(`<${compName}`) && !rhs.includes('...props') && compName !== 'UniversalScreener') {
      issues.push('WRAPPER_DROPS_PROPS');
      details.push(`SERVICE_COMPONENTS['${svc.id}'] wraps <${compName} /> with () => ... without forwarding selectedDate/date/stocks/onSelectStock`);
    }
    if (rhs.includes(`<${compName}`) && isHistorical && !rhs.includes('...props') && !rhs.includes('selectedDate') && !rhs.includes('date=') && compName !== 'UniversalScreener') {
      issues.push('WRAPPER_DROPS_DATE_PROP');
      details.push(`Historical service '${svc.id}' wrapper omits selectedDate/date prop when rendering <${compName}>`);
    }

    if (compFile && fs.existsSync(compFile)) {
      const src = readCached(compFile);
      // Extract the specific exported function body if file hosts multiple components (e.g. services.tsx, ShareHubScannersSuite.tsx)
      let compSrc = src;
      const fnIdx = src.indexOf(`export function ${compName}`);
      if (fnIdx !== -1) {
        const nextExport = src.indexOf('\nexport ', fnIdx + 20);
        compSrc = nextExport !== -1 ? src.slice(fnIdx, nextExport) : src.slice(fnIdx);
      }

      const readsDateProp = /\b(selectedDate|propSelectedDate|propDate|\bdate\b)\b/.test(compSrc.slice(0, 1200));
      const readsStocksProp = /\b(stocks|propStocks|rawStocks)\b/.test(compSrc.slice(0, 1200));

      if (isHistorical && !readsDateProp) {
        issues.push('IGNORES_SELECTED_DATE_PROP');
        details.push(`${compName} is in HISTORICAL_SESSION_SERVICE_IDS but does not accept/read selectedDate or date prop`);
      }
      if (compName === 'UniversalScreener' && !readsDateProp) {
        issues.push(isHistorical ? 'SCREENER_IGNORES_DATE_AND_STOCKS' : 'SCREENER_IGNORES_HUB_STOCKS');
        details.push(`UniversalScreener ignores ServicesHub stocks & selectedDate props (uses getCachedStocks/loadNepseData directly)`);
      }

      // Broken one-way date reset check: if (incoming && incoming !== ...)
      if (/if\s*\(\s*(?:incoming|nextDate|propDate)\s*&&/.test(compSrc)) {
        issues.push('ONE_WAY_DATE_RESET_BUG');
        details.push(`${compName} checks 'if (incoming && ...)' when syncing prop date, so resetting ServicesHub date to '' (Latest) is ignored`);
      }

      // Duplicate internal date selector inside component (ignore components explicitly gating behind !hideSessionDatePicker)
      if (/<SessionDateDropdown|availableDates\.map\(|availableTradingDates\.map\(/.test(compSrc) && !/!hideSessionDatePicker/.test(compSrc) && isHistorical) {
        issues.push('DUPLICATE_DATE_SELECTOR');
        details.push(`${compName} renders its own internal SessionDateDropdown/select alongside ServicesHub's header SessionDateDropdown`);
      }

      // Silent fallback to latestBrokerMatrix / getCachedStocks even when activeDate/date is requested
      if (/latestBrokerMatrix/.test(compSrc) && !/!\s*(?:targetDate|effDate|activeDate|selectedDate)/.test(compSrc)) {
        issues.push('SILENT_LATEST_MATRIX_FALLBACK');
        details.push(`${compName} references latestBrokerMatrix without strictly gating it behind !targetDate/!effDate`);
      }
      if (/getCachedStocks\(\)/.test(compSrc) && isHistorical && !/(?:incomingDate|activeDate|targetDate|effDate|selectedDate)\s*\?\s*(?:\[\]|null)\s*:\s*getCachedStocks\(\)|!(?:activeDate|targetDate|effDate|selectedDate|incomingDate)/.test(compSrc)) {
        issues.push('INIT_OR_FALLBACK_TO_TODAY_CACHE');
        details.push(`${compName} initializes or falls back to getCachedStocks() (today's live cache) even in a historical-session service`);
      }
      if (/generateDynamicStockCandles/.test(compSrc)) {
        issues.push('SYNTHETIC_CANDLE_FALLBACK');
        details.push(`${compName} falls back to synthetic generateDynamicStockCandles when history cache is unpopulated`);
      }
    }

    findings.push({
      id: svc.id,
      name: svc.name,
      cat: svc.cat,
      isHistorical,
      isPro: proIds.has(svc.id),
      targetComponent: compName,
      componentFile: compFile ? path.relative(process.cwd(), compFile) : null,
      issues: Array.from(new Set(issues)),
      details: Array.from(new Set(details)),
    });
  }

  const flagged = findings.filter((f) => f.issues.length > 0);
  const byIssue: Record<string, number> = {};
  for (const f of flagged) {
    for (const iss of f.issues) byIssue[iss] = (byIssue[iss] || 0) + 1;
  }

  return {
    summary: {
      totalServices: findings.length,
      cleanWiringCount: findings.length - flagged.length,
      flaggedWiringCount: flagged.length,
      issueCounts: byIssue,
    },
    findings,
  };
}

async function runTruthReconciliation(): Promise<{ summary: any; checks: TruthCheckResult[] }> {
  if (!fs.existsSync(DB_PATH)) {
    throw new Error(`SQLite ledger not found at ${DB_PATH}`);
  }

  let serverProc: ChildProcess | null = null;
  const ping = await fetchJson('/api/ping', 2000);
  if (ping.status === 0) {
    console.log('📡 Express server not running; spawning proxy/server.mjs...');
    serverProc = spawn('node', ['--max-old-space-size=2048', 'proxy/server.mjs'], {
      cwd: process.cwd(),
      stdio: 'ignore',
    });
    for (let i = 0; i < 45; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const p = await fetchJson('/api/ping', 1500);
      if (p.status === 200 && p.data?.warmingUp === false) {
        console.log('✅ Express server warmed up.\n');
        break;
      }
    }
  }

  const db = new Database(DB_PATH, { readonly: true });
  const checks: TruthCheckResult[] = [];

  try {
    // Get top 3 full-tape trading dates from SQLite
    const datesRows = db.prepare(`
      SELECT bl.trade_date, COUNT(*) as rows_cnt
      FROM daily_broker_ledger bl
      INNER JOIN (
        SELECT trade_date, COUNT(*) as fs_cnt
        FROM floorsheet_contracts
        WHERE COALESCE(is_quarantined, 0) = 0
        GROUP BY trade_date
        HAVING fs_cnt >= 5000
      ) fs ON bl.trade_date = fs.trade_date
      GROUP BY bl.trade_date
      ORDER BY bl.trade_date DESC
      LIMIT 3
    `).all() as Array<{ trade_date: string; rows_cnt: number }>;

    const testDates = datesRows.map((r) => r.trade_date);
    const latestDate = testDates[0];
    console.log(`📅 Reconciling against SQLite full-tape dates: ${testDates.join(', ')}`);

    // 1. Snapshot freshness & SQLite parity check (broker_matrix_latest.json)
    for (const snapPath of ['src/data/broker_matrix_latest.json', 'proxy/data/broker_matrix_latest.json']) {
      const fullSnap = path.resolve(process.cwd(), snapPath);
      const discrepancies: string[] = [];
      let snapDate = '';
      let b58Top3: any[] = [];
      if (!fs.existsSync(fullSnap)) {
        discrepancies.push('Snapshot file missing');
      } else {
        const snap = JSON.parse(fs.readFileSync(fullSnap, 'utf8'));
        snapDate = snap.businessDate || '';
        if (snapDate !== latestDate) {
          discrepancies.push(`Snapshot businessDate=${snapDate} !== SQLite latest=${latestDate}`);
        }
        const b58 = (snap.matrix || []).find((b: any) => String(b.broker).replace(/^0+/, '') === '58');
        b58Top3 = (b58?.topAccumulation || []).slice(0, 3).map((x: any) => ({ sym: x.symbol, net: Math.round(x.net ?? x.netFlow ?? 0), netQty: x.netQty }));
        const dbB58 = db.prepare(`
          SELECT UPPER(symbol) as sym, (buy_vol - sell_vol) as net_qty, ROUND(buy_amt - sell_amt) as net_amt
          FROM daily_broker_ledger
          WHERE broker_id = 58 AND trade_date = ?
          ORDER BY (buy_amt - sell_amt) DESC
          LIMIT 3
        `).all(latestDate) as any[];
        if (b58Top3.length < 3 || dbB58.length < 3) {
          discrepancies.push(`Insufficient Top 3 rows: snap=${b58Top3.length}, db=${dbB58.length}`);
        } else {
          for (let i = 0; i < 3; i++) {
            if (b58Top3[i].sym !== dbB58[i].sym || Math.abs(b58Top3[i].net - dbB58[i].net_amt) > 5) {
              discrepancies.push(`Rank #${i + 1} mismatch: snap=${b58Top3[i].sym}(${b58Top3[i].net}) vs DB=${dbB58[i].sym}(${dbB58[i].net_amt})`);
            }
          }
        }
      }
      checks.push({
        category: 'SnapshotCache',
        name: `Broker Matrix Latest Snapshot (${snapPath})`,
        date: latestDate,
        endpointOrFile: snapPath,
        passed: discrepancies.length === 0,
        expectedSummary: { latestDate },
        actualSummary: { snapDate, b58Top3 },
        discrepancies,
      });
    }

    // 2. broker_holdings_alltime.json netAmt & cumHoldQty vs SQLite
    {
      const ahPath = path.resolve(process.cwd(), 'src/data/broker_holdings_alltime.json');
      const discrepancies: string[] = [];
      let actualTop3: any[] = [];
      let dbTop3: any[] = [];
      if (fs.existsSync(ahPath)) {
        const ah = JSON.parse(fs.readFileSync(ahPath, 'utf8'));
        actualTop3 = (ah['58']?.topHoldings || []).slice(0, 3).map((x: any) => ({ sym: x.symbol, qty: x.cumHoldQty, netAmt: x.netAmt }));
        dbTop3 = db.prepare(`
          SELECT UPPER(symbol) as sym, SUM(buy_vol - sell_vol) as qty, ROUND(SUM(buy_amt - sell_amt)) as net_amt
          FROM daily_broker_ledger
          WHERE broker_id = 58
          GROUP BY UPPER(symbol)
          ORDER BY qty DESC
          LIMIT 3
        `).all() as any[];
        for (let i = 0; i < Math.min(3, actualTop3.length, dbTop3.length); i++) {
          if (actualTop3[i].sym !== dbTop3[i].sym || Math.abs(actualTop3[i].qty - dbTop3[i].qty) > 5) {
            discrepancies.push(`All-time qty mismatch #${i + 1}: json=${actualTop3[i].sym}(${actualTop3[i].qty}) vs DB=${dbTop3[i].sym}(${dbTop3[i].qty})`);
          }
          const amtDiffPct = dbTop3[i].net_amt > 0 ? Math.abs(actualTop3[i].netAmt - dbTop3[i].net_amt) / dbTop3[i].net_amt : 0;
          if (amtDiffPct > 0.01) {
            discrepancies.push(`All-time netAmt formula drift for ${actualTop3[i].sym}: json=${actualTop3[i].netAmt} vs DB SUM(buy-sell)=${dbTop3[i].net_amt}`);
          }
        }
      }
      checks.push({
        category: 'SnapshotCache',
        name: 'All-Time Holdings Seed (Broker #58)',
        date: 'ALL_TIME',
        endpointOrFile: 'src/data/broker_holdings_alltime.json',
        passed: discrepancies.length === 0,
        expectedSummary: dbTop3,
        actualSummary: actualTop3,
        discrepancies,
      });
    }

    // 3. Multi-Date Reconciliation across Smart Money, Floorsheet, and Market Endpoints
    for (const dt of testDates) {
      // 3a. /api/smart-money/broker-heatmap?days=1&date=dt
      {
        const ep = `/api/smart-money/broker-heatmap?days=1&date=${dt}`;
        const res = await fetchJson(ep, 30000);
        const discrepancies: string[] = [];
        const payload = res.data?.data || res.data || {};
        const matrix = Array.isArray(payload.matrix) ? payload.matrix : [];
        const b58 = matrix.find((b: any) => String(b.broker).replace(/^0+/, '') === '58');
        const dbB58 = db.prepare(`
          SELECT UPPER(symbol) as sym, (buy_vol - sell_vol) as net_qty, ROUND(buy_amt - sell_amt) as net_amt
          FROM daily_broker_ledger
          WHERE broker_id = 58 AND trade_date = ?
          ORDER BY (buy_amt - sell_amt) DESC
          LIMIT 5
        `).all(dt) as any[];

        if (res.status !== 200 || matrix.length === 0) {
          discrepancies.push(`HTTP ${res.status}, matrix length=${matrix.length}`);
        } else {
          if (payload.businessDate && payload.businessDate !== dt) {
            discrepancies.push(`Returned businessDate=${payload.businessDate} instead of requested ${dt}`);
          }
          const apiTop5 = (b58?.topAccumulation || []).slice(0, 5).map((x: any) => ({
            sym: x.symbol,
            net: Math.round(x.net ?? x.netFlow ?? 0),
            netQty: x.netQty,
          }));
          if (!b58 || apiTop5.length === 0) {
            discrepancies.push(`Broker #58 missing or topAccumulation empty on ${dt}`);
          } else {
            for (let i = 0; i < Math.min(3, dbB58.length, apiTop5.length); i++) {
              if (apiTop5[i].sym !== dbB58[i].sym || Math.abs(apiTop5[i].net - dbB58[i].net_amt) > 10) {
                discrepancies.push(`B58 Top #${i + 1} mismatch on ${dt}: API=${apiTop5[i].sym}(${apiTop5[i].net}) vs SQLite=${dbB58[i].sym}(${dbB58[i].net_amt})`);
              }
            }
          }
        }
        checks.push({
          category: 'SmartMoney',
          name: `Broker Heatmap & B58 Top Accumulation (${dt})`,
          date: dt,
          endpointOrFile: ep,
          passed: discrepancies.length === 0,
          httpStatus: res.status,
          expectedSummary: dbB58.slice(0, 3),
          actualSummary: { businessDate: payload.businessDate, b58Top3: (b58?.topAccumulation || []).slice(0, 3).map((x: any) => ({ sym: x.symbol, net: x.net ?? x.netFlow })) },
          discrepancies,
        });
      }

      // 3b. /api/smart-money/broker-holdings/58?date=dt
      {
        const ep = `/api/smart-money/broker-holdings/58?date=${dt}`;
        const res = await fetchJson(ep);
        const discrepancies: string[] = [];
        const payload = res.data?.data?.data || res.data?.data || res.data || {};
        const topHoldings = Array.isArray(payload.topHoldings) ? payload.topHoldings : [];
        const dbHoldings = db.prepare(`
          SELECT UPPER(symbol) as sym, SUM(buy_vol - sell_vol) as cum_qty
          FROM daily_broker_ledger
          WHERE broker_id = 58 AND trade_date <= ?
          GROUP BY UPPER(symbol)
          HAVING cum_qty > 0
          ORDER BY cum_qty DESC
          LIMIT 3
        `).all(dt) as any[];

        if (res.status !== 200 || topHoldings.length === 0) {
          discrepancies.push(`HTTP ${res.status}, topHoldings length=${topHoldings.length}`);
        } else {
          for (let i = 0; i < Math.min(3, dbHoldings.length, topHoldings.length); i++) {
            const apiQty = Number(topHoldings[i].cumHoldQty ?? topHoldings[i].netQty ?? 0);
            if (topHoldings[i].symbol !== dbHoldings[i].sym || Math.abs(apiQty - dbHoldings[i].cum_qty) > 5) {
              discrepancies.push(`Holdings #${i + 1} as-of ${dt} mismatch: API=${topHoldings[i].symbol}(${apiQty}) vs SQLite=${dbHoldings[i].sym}(${dbHoldings[i].cum_qty})`);
            }
          }
        }
        checks.push({
          category: 'SmartMoney',
          name: `Broker #58 Cumulative Holdings As-Of (${dt})`,
          date: dt,
          endpointOrFile: ep,
          passed: discrepancies.length === 0,
          httpStatus: res.status,
          expectedSummary: dbHoldings,
          actualSummary: topHoldings.slice(0, 3).map((h: any) => ({ sym: h.symbol, qty: h.cumHoldQty })),
          discrepancies,
        });
      }

      // 3c. /api/broker-analysis/NABIL?days=1&date=dt
      {
        const ep = `/api/broker-analysis/NABIL?days=1&date=${dt}`;
        const res = await fetchJson(ep);
        const discrepancies: string[] = [];
        const payload = res.data?.data || res.data || {};
        const buyers = payload.buyers || payload.topBuyers || [];
        const dbTopBuyer = db.prepare(`
          SELECT broker_id, buy_vol, sell_vol, (buy_vol - sell_vol) as net_qty
          FROM daily_broker_ledger
          WHERE symbol = 'NABIL' AND trade_date = ?
          ORDER BY buy_vol DESC
          LIMIT 1
        `).get(dt) as any;

        let verifiedSymbol = 'NABIL';
        let checkedEndpoint = ep;
        let actualTop = buyers[0] ? { broker: buyers[0].broker || buyers[0].brokerId, buyQty: buyers[0].buyQty } : null;
        let expectedTop = dbTopBuyer;

        if (!dbTopBuyer) {
          // Confirm NABIL genuinely had 0 rows and verify the top traded scrip on dt instead
          if (res.status !== 200 || buyers.length !== 0) {
            discrepancies.push(`NABIL expected 0 buyers on non-trading ${dt}, got HTTP ${res.status}, buyers=${buyers.length}`);
          }
          const activeFallback = db.prepare(`
            SELECT symbol FROM daily_broker_ledger
            WHERE trade_date = ?
            GROUP BY symbol
            ORDER BY COUNT(*) DESC LIMIT 1
          `).get(dt) as { symbol: string } | undefined;
          if (activeFallback?.symbol) {
            verifiedSymbol = activeFallback.symbol;
            checkedEndpoint = `/api/broker-analysis/${verifiedSymbol}?days=1&date=${dt}`;
            const altRes = await fetchJson(checkedEndpoint);
            const altPayload = altRes.data?.data || altRes.data || {};
            const altBuyers = altPayload.buyers || altPayload.topBuyers || [];
            expectedTop = db.prepare(`
              SELECT broker_id, buy_vol, sell_vol, (buy_vol - sell_vol) as net_qty
              FROM daily_broker_ledger
              WHERE symbol = ? AND trade_date = ?
              ORDER BY buy_vol DESC
              LIMIT 1
            `).get(verifiedSymbol, dt) as any;
            actualTop = altBuyers[0] ? { broker: altBuyers[0].broker || altBuyers[0].brokerId, buyQty: altBuyers[0].buyQty } : null;
            if (altRes.status !== 200 || altBuyers.length === 0) {
              discrepancies.push(`${verifiedSymbol} HTTP ${altRes.status}, buyers length=${altBuyers.length}`);
            } else if (expectedTop) {
              const apiBid = parseInt(String(altBuyers[0].broker || altBuyers[0].brokerId || '0'), 10);
              const apiBvol = Number(altBuyers[0].buyQty || altBuyers[0].buyVol || 0);
              if (apiBid !== Number(expectedTop.broker_id) || Math.abs(apiBvol - Number(expectedTop.buy_vol)) > 5) {
                discrepancies.push(`${verifiedSymbol} top buyer on ${dt} mismatch: API=#${apiBid}(${apiBvol}) vs SQLite=#${expectedTop.broker_id}(${expectedTop.buy_vol})`);
              }
            }
          }
        } else if (res.status !== 200 || buyers.length === 0) {
          discrepancies.push(`HTTP ${res.status}, buyers length=${buyers.length}`);
        } else {
          const apiTop = buyers[0];
          const apiBid = parseInt(String(apiTop.broker || apiTop.brokerId || '0'), 10);
          const apiBvol = Number(apiTop.buyQty || apiTop.buyVol || 0);
          if (apiBid !== Number(dbTopBuyer.broker_id) || Math.abs(apiBvol - Number(dbTopBuyer.buy_vol)) > 5) {
            discrepancies.push(`NABIL top buyer on ${dt} mismatch: API=#${apiBid}(${apiBvol}) vs SQLite=#${dbTopBuyer.broker_id}(${dbTopBuyer.buy_vol})`);
          }
        }
        checks.push({
          category: 'SmartMoney',
          name: `Broker Analysis ${verifiedSymbol} 1D (${dt})`,
          date: dt,
          endpointOrFile: checkedEndpoint,
          passed: discrepancies.length === 0,
          httpStatus: res.status,
          expectedSummary: expectedTop,
          actualSummary: actualTop,
          discrepancies,
        });
      }

      // 3d. /api/floorsheet/hub?date=dt
      {
        const ep = `/api/floorsheet/hub?date=${dt}&limit=50`;
        const res = await fetchJson(ep);
        const discrepancies: string[] = [];
        const payload = res.data || {};
        const dbFs = db.prepare(`
          SELECT COUNT(*) as total_contracts, COALESCE(SUM(kitta), 0) as total_kitta
          FROM floorsheet_contracts
          WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0
        `).get(dt) as any;
        const contracts = Array.isArray(payload.contracts) ? payload.contracts : [];
        if (res.status !== 200 || contracts.length === 0) {
          discrepancies.push(`HTTP ${res.status}, contracts=${contracts.length}`);
        } else {
          if (payload.asOfDate && payload.asOfDate !== dt) {
            discrepancies.push(`Returned asOfDate=${payload.asOfDate} instead of ${dt}`);
          }
          const apiTot = Number(payload.summary?.totalContracts || 0);
          if (apiTot > 0 && Math.abs(apiTot - Number(dbFs.total_contracts)) > 5) {
            discrepancies.push(`Floorsheet totalContracts mismatch on ${dt}: API=${apiTot} vs SQLite=${dbFs.total_contracts}`);
          }
        }
        checks.push({
          category: 'Market',
          name: `Floorsheet Hub (${dt})`,
          date: dt,
          endpointOrFile: ep,
          passed: discrepancies.length === 0,
          httpStatus: res.status,
          expectedSummary: dbFs,
          actualSummary: { asOfDate: payload.asOfDate, contractsSampled: contracts.length, summary: payload.summary },
          discrepancies,
        });
      }

      // 3e. /api/market/top-gainers?date=dt & /api/today-prices?date=dt
      {
        const ep = `/api/today-prices?date=${dt}`;
        const res = await fetchJson(ep);
        const discrepancies: string[] = [];
        const rows = Array.isArray(res.data) ? res.data : (res.data?.data || []);
        const dbRow = db.prepare(`
          SELECT symbol, close_price, total_volume
          FROM daily_stock_summary
          WHERE trade_date = ? AND symbol = 'NABIL'
        `).get(dt) as any;
        if (res.status !== 200 || rows.length === 0) {
          discrepancies.push(`HTTP ${res.status}, rows=${rows.length}`);
        } else if (dbRow) {
          const apiNabil = rows.find((r: any) => String(r.symbol).toUpperCase() === 'NABIL');
          if (!apiNabil) {
            discrepancies.push(`NABIL missing in /api/today-prices?date=${dt}`);
          } else {
            const apiLtp = Number(apiNabil.ltp || apiNabil.closePrice || 0);
            if (Math.abs(apiLtp - Number(dbRow.close_price)) > 0.5) {
              discrepancies.push(`NABIL close mismatch on ${dt}: API=${apiLtp} vs SQLite=${dbRow.close_price}`);
            }
          }
        }
        checks.push({
          category: 'Market',
          name: `Today Prices Historical Slice (${dt})`,
          date: dt,
          endpointOrFile: ep,
          passed: discrepancies.length === 0,
          httpStatus: res.status,
          expectedSummary: dbRow,
          actualSummary: { count: rows.length },
          discrepancies,
        });
      }

      // 3f. /api/market/summary?date=dt historical session totals vs SQLite
      {
        const ep = `/api/market/summary?date=${dt}`;
        const res = await fetchJson(ep);
        const discrepancies: string[] = [];
        const d = res.data?.data || {};
        const dbMkt = db.prepare(`
          SELECT SUM(total_turnover) AS turnover, SUM(total_volume) AS volume, COUNT(*) AS scrips
          FROM daily_stock_summary
          WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0
        `).get(dt) as any;
        const dbTx = db.prepare(`
          SELECT COUNT(*) AS tx
          FROM floorsheet_contracts
          WHERE trade_date = ? AND COALESCE(is_quarantined, 0) = 0
        `).get(dt) as any;

        const nptToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kathmandu' });
        if (res.status !== 200 || !res.data?.data) {
          discrepancies.push(`HTTP ${res.status} / empty summary`);
        } else if (dt !== nptToday && dbMkt) {
          if (Math.abs(Number(d.totalTurnover || 0) - Number(dbMkt.turnover || 0)) > 100) {
            discrepancies.push(`Turnover mismatch on ${dt}: API=${d.totalTurnover} vs SQLite=${dbMkt.turnover}`);
          }
          if (Math.abs(Number(d.totalTradedShares || 0) - Number(dbMkt.volume || 0)) > 5) {
            discrepancies.push(`Volume mismatch on ${dt}: API=${d.totalTradedShares} vs SQLite=${dbMkt.volume}`);
          }
          if (dbTx?.tx > 0 && Math.abs(Number(d.totalTransactions || 0) - Number(dbTx.tx || 0)) > 5) {
            discrepancies.push(`Transactions mismatch on ${dt}: API=${d.totalTransactions} vs SQLite=${dbTx.tx}`);
          }
        }
        checks.push({
          category: 'Market',
          name: `Market Summary Historical Slice (${dt})`,
          date: dt,
          endpointOrFile: ep,
          passed: discrepancies.length === 0,
          httpStatus: res.status,
          expectedSummary: { turnover: dbMkt?.turnover, volume: dbMkt?.volume, tx: dbTx?.tx },
          actualSummary: { turnover: d.totalTurnover, volume: d.totalTradedShares, tx: d.totalTransactions },
          discrepancies,
        });
      }
    }

    // 4. Flagship / Trading / Valuation endpoints
    const singleChecks = [
      { category: 'Flagship', name: 'Flowchart v3 Radar', ep: '/api/radar/flowchart-v3?maxPrice=500' },
      { category: 'SmartMoney', name: 'Broker Tracker Radar (30D)', ep: '/api/radar/broker-tracker?days=30&mode=ACCUMULATING&limit=10' },
      { category: 'SmartMoney', name: 'Early Ignition Radar', ep: '/api/radar/early-ignition?stage=PRIME_ENTRY&limit=10' },
      { category: 'Trading', name: 'Candlestick Scanner', ep: '/api/scanner/candlesticks?type=all' },
      { category: 'Trading', name: 'Technical Ratings Scanner', ep: '/api/scanner/technical-ratings' },
      { category: 'Valuation', name: 'Dividend History (NABIL)', ep: '/api/dividend-history/NABIL' },
      { category: 'Market', name: 'Market Summary', ep: '/api/market-summary' },
      { category: 'Regulatory', name: 'NRB Forex Rates', ep: '/api/forex/rates' },
    ];

    for (const sc of singleChecks) {
      const res = await fetchJson(sc.ep);
      const discrepancies: string[] = [];
      if (res.status !== 200 || !res.data) {
        discrepancies.push(`HTTP ${res.status} / empty response`);
      } else if (sc.ep.includes('dividend-history')) {
        const divs = res.data?.dividends || res.data?.data?.dividends || [];
        if (!Array.isArray(divs) || divs.length === 0) {
          discrepancies.push(`Dividend history returned 0 records (explains 'No Data Available' UI bug)`);
        }
      }
      checks.push({
        category: sc.category,
        name: sc.name,
        date: latestDate,
        endpointOrFile: sc.ep,
        passed: discrepancies.length === 0,
        httpStatus: res.status,
        expectedSummary: 'HTTP 200 with non-empty authentic data',
        actualSummary: res.data ? Object.keys(res.data).slice(0, 6) : null,
        discrepancies,
      });
    }
  } finally {
    db.close();
    if (serverProc) {
      try { serverProc.kill(); } catch {}
    }
  }

  const passedCount = checks.filter((c) => c.passed).length;
  return {
    summary: {
      totalChecks: checks.length,
      passedChecks: passedCount,
      failedChecks: checks.length - passedCount,
    },
    checks,
  };
}

async function main() {
  console.log('=======================================================================');
  console.log('🔍 DRABYASHREE NEPSE — 128-SERVICE WIRING & SQLITE TRUTH AUDIT');
  console.log('=======================================================================\n');

  const wiring = runStaticWiringAudit();
  console.log(`[Layer 2: Static Wiring] ${wiring.summary.totalServices} services | ${wiring.summary.cleanWiringCount} clean | ${wiring.summary.flaggedWiringCount} flagged`);
  console.log('Issue breakdown:', wiring.summary.issueCounts);

  const truth = await runTruthReconciliation();
  console.log(`\n[Layer 1: SQLite Truth] ${truth.summary.totalChecks} checks | ${truth.summary.passedChecks} passed | ${truth.summary.failedChecks} failed`);
  for (const c of truth.checks.filter((x) => !x.passed)) {
    console.log(`  ❌ [${c.category}] ${c.name}: ${c.discrepancies.join(' | ')}`);
  }

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify({
    auditedAt: new Date().toISOString(),
    wiringSummary: wiring.summary,
    truthSummary: truth.summary,
    truthFailures: truth.checks.filter((c) => !c.passed),
    truthAll: truth.checks,
    wiringFlagged: wiring.findings.filter((f) => f.issues.length > 0),
    wiringAll: wiring.findings,
  }, null, 2), 'utf8');

  console.log(`\n✅ Saved report to ${OUTPUT_PATH}`);
}

main().catch((err) => {
  console.error('Audit failed:', err);
  process.exit(1);
});
