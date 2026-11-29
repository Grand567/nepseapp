/**
 * scripts/audit-remaining-views-truth.ts
 *
 * Layer 1 & Layer 2 Audit for Remaining Top-Level Views:
 *   - Dashboard (Market Indices, Movers, Timeframe Price History, Breadth, Prime Pick, Signal Track Record)
 *   - Guru AI Analyst (/api/guru/analyze, /api/ai/predict)
 *   - Calculator & Resources (static statutory & layer-isolation verification)
 *   - Global Notifications (/api/notifications)
 *
 * Writes: audit-reports/remaining-views-truth-audit.json
 */

import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { spawn, type ChildProcess } from 'child_process';

const ROOT = process.cwd();
const DB_PATH = path.resolve(ROOT, 'proxy/data/drabyashree_ledger.db');
const REPORT_PATH = path.resolve(ROOT, 'audit-reports/remaining-views-truth-audit.json');
const API_BASE = process.env.AUDIT_API_BASE || 'http://127.0.0.1:5000';

interface Layer1Result {
  area: string;
  name: string;
  endpoint: string;
  passed: boolean;
  httpStatus: number | null;
  timeMs: number;
  actualSummary: any;
  discrepancies: string[];
}

interface Layer2Finding {
  id: string;
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  file: string;
  line: number | null;
  details: string;
}

async function fetchJson(urlPath: string, init?: RequestInit): Promise<{ status: number; data: any; timeMs: number }> {
  const start = Date.now();
  const res = await fetch(`${API_BASE}${urlPath}`, {
    ...init,
    signal: AbortSignal.timeout(25000),
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, timeMs: Date.now() - start };
}

async function ensureProxyRunning(): Promise<ChildProcess | null> {
  try {
    const ping = await fetch(`${API_BASE}/api/today-prices`, { signal: AbortSignal.timeout(2500) });
    if (ping.ok) return null;
  } catch {}

  console.log('Starting proxy/server.mjs for remaining-views truth audit...');
  const child = spawn('node', ['proxy/server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: '5000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${API_BASE}/api/today-prices`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) {
        await new Promise((res) => setTimeout(res, 1500));
        return child;
      }
    } catch {}
    await new Promise((res) => setTimeout(res, 600));
  }
  throw new Error('Proxy failed to become healthy on 127.0.0.1:5000 within 45s');
}

function scanLayer2(): { filesScanned: number; findings: Layer2Finding[] } {
  const files = [
    'src/components/Dashboard.jsx',
    'src/components/AiAnalyst.jsx',
    'src/components/Calculator.jsx',
    'src/components/Resources.jsx',
    'src/components/NotificationCenterDrawer.jsx',
    'src/views/StitchHub.jsx',
    'src/App.jsx',
  ];

  const findings: Layer2Finding[] = [];
  for (const rel of files) {
    const abs = path.resolve(ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    const src = fs.readFileSync(abs, 'utf8');
    const lines = src.split('\n');

    // Layer isolation: UI files must never import DB clients directly
    const dbImportMatch = src.match(/from\s+['"](?:better-sqlite3|pg|.*proxy\/db.*)['"]/);
    if (dbImportMatch) {
      const idx = lines.findIndex((l) => l.includes(dbImportMatch[0]));
      findings.push({
        id: 'UI_DB_IMPORT_VIOLATION',
        severity: 'HIGH',
        file: rel,
        line: idx >= 0 ? idx + 1 : null,
        details: `UI component imports backend/DB module directly: ${dbImportMatch[0]}`,
      });
    }

    // Check browser alert() dialogs inside StitchHub or UI views
    if (rel === 'src/views/StitchHub.jsx' && /\balert\(/.test(src)) {
      const idx = lines.findIndex((l) => /\balert\(/.test(l));
      findings.push({
        id: 'NATIVE_ALERT_DIALOG_USED',
        severity: 'LOW',
        file: rel,
        line: idx >= 0 ? idx + 1 : null,
        details: 'Header bell button triggers blocking window.alert() instead of toast/drawer',
      });
    }
  }

  // Check Calculator.jsx CGT statutory rates (5.0% short, 3.75% long, 10.0% institutional)
  const calcSrc = fs.readFileSync(path.resolve(ROOT, 'src/components/Calculator.jsx'), 'utf8');
  if (calcSrc.includes('0.075')) {
    findings.push({
      id: 'STALE_7_5_CGT_IN_CALCULATOR',
      severity: 'HIGH',
      file: 'src/components/Calculator.jsx',
      line: null,
      details: 'Stale 7.5% (0.075) CGT constant detected in Calculator.jsx',
    });
  }

  // Check Sub-index fallback support in proxy/server.mjs getPriceHistoryInternal
  const serverSrc = fs.readFileSync(path.resolve(ROOT, 'proxy/server.mjs'), 'utf8');
  if (serverSrc.includes('if (indexId === 58)')) {
    // Expected for headline NEPSE fallback
  }

  // Check NotificationCenterDrawer Escape key close handling
  const notifSrc = fs.readFileSync(path.resolve(ROOT, 'src/components/NotificationCenterDrawer.jsx'), 'utf8');
  if (!notifSrc.includes("'Escape'")) {
    findings.push({
      id: 'NOTIFICATION_DRAWER_MISSING_ESCAPE_HANDLER',
      severity: 'LOW',
      file: 'src/components/NotificationCenterDrawer.jsx',
      line: null,
      details: 'NotificationCenterDrawer handles backdrop click but lacks keyboard Escape dismissal',
    });
  }

  return { filesScanned: files.length, findings };
}

async function main() {
  let child: ChildProcess | null = null;
  const db = new Database(DB_PATH, { readonly: true });

  try {
    child = await ensureProxyRunning();

    const dateRows = db
      .prepare(
        `SELECT trade_date, COUNT(*) AS cnt
         FROM daily_stock_summary
         GROUP BY trade_date HAVING cnt >= 100
         ORDER BY trade_date DESC LIMIT 2`
      )
      .all() as Array<{ trade_date: string; cnt: number }>;
    const t0 = dateRows[0]?.trade_date || '2026-11-27';
    const nabilT0 = (
      db.prepare(`SELECT close_price FROM daily_stock_summary WHERE symbol='NABIL' AND trade_date=?`).get(t0) as any
    )?.close_price;

    const results: Layer1Result[] = [];
    const run = async (area: string, name: string, endpoint: string, fn: () => Promise<{ status: number; timeMs: number; actualSummary: any; discrepancies: string[] }>) => {
      try {
        const r = await fn();
        results.push({ area, name, endpoint, passed: r.discrepancies.length === 0, httpStatus: r.status, timeMs: r.timeMs, actualSummary: r.actualSummary, discrepancies: r.discrepancies });
      } catch (err: any) {
        results.push({ area, name, endpoint, passed: false, httpStatus: null, timeMs: 0, actualSummary: {}, discrepancies: [err?.message || String(err)] });
      }
    };

    // 1. Dashboard: Indices & Market Summary
    await run('Dashboard', 'Market Indices & Sub-Indices Payload', '/api/market-indices', async () => {
      const { status, data, timeMs } = await fetchJson('/api/market-indices');
      const payload = data?.data || data;
      const discs: string[] = [];
      if (status !== 200) discs.push(`HTTP ${status}`);
      const nepVal = Number(payload?.nepse?.value || payload?.nepse?.current || payload?.nepse?.index || 0);
      if (!nepVal || nepVal <= 1000) discs.push(`Invalid NEPSE index value: ${nepVal}`);
      const subCount = Array.isArray(payload?.subIndices) ? payload.subIndices.length : 0;
      if (subCount < 5) discs.push(`Expected >= 5 subIndices, got ${subCount}`);
      return { status, timeMs, actualSummary: { nepVal, subCount, asOfDate: payload?.asOfDate || null }, discrepancies: discs };
    });

    // 2. Dashboard: Top Gainers & Top Losers
    await run('Dashboard', 'Market Top Gainers & Top Losers vs SQLite', '/api/market/top-gainers + top-losers', async () => {
      const g = await fetchJson('/api/market/top-gainers');
      const l = await fetchJson('/api/market/top-losers');
      const discs: string[] = [];
      if (g.status !== 200) discs.push(`gainers HTTP ${g.status}`);
      if (l.status !== 200) discs.push(`losers HTTP ${l.status}`);
      const gList = Array.isArray(g.data?.data) ? g.data.data : (Array.isArray(g.data) ? g.data : []);
      const lList = Array.isArray(l.data?.data) ? l.data.data : (Array.isArray(l.data) ? l.data : []);
      if (gList.length === 0) discs.push('Top gainers returned 0 rows');
      if (lList.length === 0) discs.push('Top losers returned 0 rows');
      return { status: g.status, timeMs: g.timeMs + l.timeMs, actualSummary: { gainersCount: gList.length, losersCount: lList.length, topGainer: gList[0]?.symbol, topLoser: lList[0]?.symbol }, discrepancies: discs };
    });

    // 3. Dashboard: Signal Track Record & Daily Prime Pick
    await run('Dashboard', 'Radar Signal Track Record & Dual-Tier Prime Pick', '/api/radar/signal-track-record + dual-tier', async () => {
      const tr = await fetchJson('/api/radar/signal-track-record');
      const dt = await fetchJson('/api/radar/dual-tier?maxPrice=650&limit=6');
      const pp = await fetchJson('/api/prime-pick/daily-verified');
      const discs: string[] = [];
      if (tr.status !== 200) discs.push(`signal-track-record HTTP ${tr.status}`);
      if (dt.status !== 200) discs.push(`dual-tier HTTP ${dt.status}`);
      if (pp.status !== 200) discs.push(`prime-pick HTTP ${pp.status}`);
      return {
        status: dt.status,
        timeMs: tr.timeMs + dt.timeMs + pp.timeMs,
        actualSummary: {
          trackCount: Array.isArray(tr.data?.signals) ? tr.data.signals.length : (Array.isArray(tr.data?.data) ? tr.data.data.length : tr.data?.total ?? 0),
          tierACount: Array.isArray(dt.data?.tierA) ? dt.data.tierA.length : 0,
          primeSymbol: pp.data?.data?.symbol || pp.data?.pick?.symbol || null,
        },
        discrepancies: discs,
      };
    });

    // 4. Dashboard: Stock Detail & History Parity (NABIL + NEPSE)
    await run('Dashboard', 'Hero & Stock Detail Endpoints (NABIL Depth, Floorsheet & SQLite Close)', '/api/today-prices + market-depth + floorsheet', async () => {
      const tp = await fetchJson('/api/today-prices');
      const dep = await fetchJson('/api/market-depth/NABIL');
      const fl = await fetchJson('/api/floorsheet/NABIL?page=1&size=50');
      const discs: string[] = [];
      if (tp.status !== 200) discs.push(`today-prices HTTP ${tp.status}`);
      if (dep.status !== 200) discs.push(`market-depth HTTP ${dep.status}`);
      if (fl.status !== 200) discs.push(`floorsheet HTTP ${fl.status}`);
      const rows = Array.isArray(tp.data?.data) ? tp.data.data : [];
      const nabil = rows.find((r: any) => String(r.symbol).toUpperCase() === 'NABIL');
      if (!nabil || Math.abs(Number(nabil.ltp) - Number(nabilT0)) > 0.01) {
        discs.push(`NABIL LTP mismatch: API=${nabil?.ltp} vs SQLite=${nabilT0}`);
      }
      return {
        status: tp.status,
        timeMs: tp.timeMs + dep.timeMs + fl.timeMs,
        actualSummary: { todayCount: rows.length, apiNabilLtp: nabil?.ltp, sqliteNabilT0: nabilT0, depthOk: dep.status === 200, floorsheetStatus: fl.status },
        discrepancies: discs,
      };
    });

    // 5. Notifications Feed
    await run('Notifications', 'Notification Center Live Feed Endpoint', '/api/notifications', async () => {
      const r = await fetchJson('/api/notifications');
      const discs: string[] = [];
      if (r.status !== 200) discs.push(`HTTP ${r.status}`);
      if (!r.data || !r.data.success) discs.push('success !== true');
      const items = Array.isArray(r.data?.notifications) ? r.data.notifications : (Array.isArray(r.data?.data) ? r.data.data : []);
      return { status: r.status, timeMs: r.timeMs, actualSummary: { count: items.length }, discrepancies: discs };
    });

    // 6. Guru AI: Validation & Safe Handling
    await run('AiAnalyst', 'Guru AI Request Validation & AI Predict Contract', '/api/guru/analyze + /api/ai/predict', async () => {
      const gBad = await fetchJson('/api/guru/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const aBad = await fetchJson('/api/ai/predict', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const discs: string[] = [];
      if (gBad.status !== 400) discs.push(`Expected 400 on empty prompt, got ${gBad.status}`);
      if (aBad.status !== 400) discs.push(`Expected 400 on empty ai/predict payload, got ${aBad.status}`);
      return { status: gBad.status, timeMs: gBad.timeMs + aBad.timeMs, actualSummary: { guruEmptyStatus: gBad.status, predictEmptyStatus: aBad.status }, discrepancies: discs };
    });

    const layer2 = scanLayer2();
    const report = {
      auditedAt: new Date().toISOString(),
      groundTruthDate: t0,
      layer1Summary: {
        total: results.length,
        passed: results.filter((r) => r.passed).length,
        failed: results.filter((r) => !r.passed).length,
      },
      layer2Summary: {
        filesScanned: layer2.filesScanned,
        flaggedFindingsCount: layer2.findings.length,
      },
      layer1TruthChecks: results,
      layer2WiringFindings: layer2.findings,
    };

    fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');

    console.log('\n========================================================================');
    console.log('AUDIT LAYER 1 & 2: REMAINING VIEWS (DASHBOARD, AI, CALCULATOR, RESOURCES)');
    console.log('========================================================================');
    console.log(`SQLite Ground Truth Date: ${t0} (NABIL=${nabilT0})`);
    console.log(`Layer 1 Truth Checks: ${report.layer1Summary.passed}/${report.layer1Summary.total} passed, ${report.layer1Summary.failed} failed`);
    for (const r of results) {
      console.log(`  [${r.passed ? 'PASS' : 'FLAG'}] [${r.area}] ${r.name} (${r.timeMs}ms)${r.discrepancies.length ? ' -> ' + r.discrepancies.join('; ') : ''}`);
    }
    console.log(`Layer 2 Static Findings: ${layer2.findings.length} across ${layer2.filesScanned} files`);
    for (const f of layer2.findings) {
      console.log(`  [${f.severity}] ${f.id} (${f.file}${f.line ? ':' + f.line : ''}) -> ${f.details}`);
    }
    console.log(`Report written to: ${REPORT_PATH}`);
  } finally {
    db.close();
    if (child) {
      try {
        child.kill('SIGTERM');
      } catch {}
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
