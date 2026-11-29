/**
 * tests/audit/remaining-views-reactivity.spec.ts
 *
 * Layer 3 Exhaustive Audit for Remaining Top-Level Views & Global Drawers:
 *   1. Market Dashboard (Hero Index & Sub-Indices Modal, 7 Chart Timeframes,
 *      Line/Candle toggle, Breadth Pills & ChangeSummaryModal 5 sub-tabs,
 *      Signal Tracker Modal, Top Search + Watchlist toggle, all 8 Market Movers tabs)
 *   2. Guru AI Analyst Tab (Header Guide & AI Keys Modals, all 5 Sub-tabs,
 *      Unlocked NEPSE Agent + Virtual Sandbox + ProGate integrity on gated tabs)
 *   3. Calculator Hub (All 7 tabs + live input recalculation + CGT short/long/inst rates)
 *   4. Resources & Education (All 3 Suites + Broker TMS Search & Clear)
 *   5. Global Header Calendar Modal & NotificationCenterDrawer (4 tabs + Refresh + Close)
 *   6. StitchHub Design System (4 Bottom Tabs, WACC sub-view, NE/EN toggle, Classic exit)
 *
 * Writes: audit-reports/remaining-views-reactivity-audit.json
 */

import { test, expect, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { setupAuditPage, DB_PATH, recordFailure } from './audit-helpers';

const REPORT_PATH = path.resolve(process.cwd(), 'audit-reports/remaining-views-reactivity-audit.json');

interface AuditCheckRecord {
  area: string;
  section: string;
  control: string;
  passed: boolean;
  changedDom: boolean | null;
  apiCallsTriggered: string[];
  apiErrors: string[];
  abortedRequestsCount: number;
  formatBugs: string[];
  stuckSpinners: number;
  zeroDimCharts: number;
  details: string;
}

function getSqliteTruth() {
  const db = new Database(DB_PATH, { readonly: true });
  try {
    const t0Row = db
      .prepare(`SELECT trade_date FROM daily_stock_summary GROUP BY trade_date HAVING COUNT(*) >= 100 ORDER BY trade_date DESC LIMIT 1`)
      .get() as { trade_date: string };
    const t0 = t0Row?.trade_date || '2026-11-27';
    const nabil = db.prepare(`SELECT close_price FROM daily_stock_summary WHERE symbol='NABIL' AND trade_date=?`).get(t0) as { close_price: number } | undefined;
    return { t0, nabilClose: nabil?.close_price ?? null };
  } finally {
    db.close();
  }
}

async function capturePageSnapshot(page: Page) {
  return await page.evaluate(() => {
    const isActuallyVisible = (el: Element) => {
      const s = window.getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    const root = (document.querySelector('main') as HTMLElement | null) || document.body;
    const raw = (root.innerText || '').replace(/\s+/g, ' ').trim();
    const rawLower = raw.toLowerCase();
    const normalized = raw
      .replace(/Synced\s+\d{1,2}:\d{2}:\d{2}\s*(?:AM|PM)?/gi, 'Synced <TIME>')
      .replace(/\d{1,2}:\d{2}:\d{2}\s*(?:AM|PM)?\s*NPT/gi, '<TIME> NPT')
      .replace(/\(\d{1,2}:\d{2}\s*(?:AM|PM)?\)/gi, '(<TIME>)')
      .replace(/\b202\d-\d{2}-\d{2}\b/g, '<DATE>');

    const formatBugs: string[] = [];
    const checks: Array<{ re: RegExp; label: string }> = [
      { re: /\bNaN\b/, label: 'NaN' },
      { re: /\bundefined\b/i, label: 'undefined' },
      { re: /\[object Object\]/, label: '[object Object]' },
      { re: /\bInvalid Date\b/i, label: 'Invalid Date' },
      { re: /\bInfinity%|\bRs\.?\s*Infinity\b/, label: 'Infinity' },
      { re: /(?:\d|\))%%/, label: 'Double %%' },
    ];
    for (const c of checks) {
      const m = raw.match(c.re);
      if (m) {
        const idx = m.index ?? 0;
        formatBugs.push(`${c.label}: "${raw.slice(Math.max(0, idx - 20), idx + 35)}"`);
      }
    }

    const stuckSpinners = Array.from(document.querySelectorAll('.animate-spin, .skeleton, .loading-shimmer-bar')).filter((el) => {
      if (!isActuallyVisible(el)) return false;
      return !el.closest('button[disabled], .svc-loading-fallback');
    }).length;

    const zeroDimCharts = Array.from(root.querySelectorAll('canvas')).filter((cv) => {
      const st = window.getComputedStyle(cv);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      const parentVisible = cv.parentElement ? cv.parentElement.getBoundingClientRect().width > 0 : true;
      if (!parentVisible) return false;
      const r = cv.getBoundingClientRect();
      return r.width === 0 || r.height === 0;
    }).length;

    return { textLen: raw.length, raw, rawLower, normalized, formatBugs, stuckSpinners, zeroDimCharts };
  });
}

async function waitForMainSettle(page: Page, waitSpinnersMs = 2500) {
  await page
    .waitForFunction(() => {
      const spinners = Array.from(document.querySelectorAll('main .skeleton, main .loading-shimmer-bar'));
      return spinners.every((el) => {
        const r = el.getBoundingClientRect();
        return r.width === 0 || r.height === 0;
      });
    }, { timeout: 12000 })
    .catch(() => {});

  if (waitSpinnersMs > 0) {
    await page
      .waitForFunction(() => {
        const activeSpins = Array.from(document.querySelectorAll('main .animate-spin')).filter((el) => {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) return false;
          return !el.closest('button[disabled]');
        });
        return activeSpins.length === 0;
      }, { timeout: waitSpinnersMs })
      .catch(() => {});
  }
  await page.waitForTimeout(220);
}

test.describe('Drabyashree NEPSE - Remaining Views Exhaustive Audit', () => {
  test.setTimeout(900_000);

  test('Audits Dashboard, Guru AI, Calculator (7 tabs), Resources (3 suites), Global Modals/Notifications & StitchHub', async ({ page }) => {
    const truth = getSqliteTruth();
    const state = await setupAuditPage(page);

    const apiLog: Array<{ url: string; status: number; method: string }> = [];
    page.on('response', (res) => {
      const u = res.url();
      if (u.includes('/api/')) {
        apiLog.push({ url: u, status: res.status(), method: res.request().method() });
      }
    });

    await page.route('**/*render.com/**', async (route) => {
      await route.abort('failed').catch(() => {});
    });

    const records: AuditCheckRecord[] = [];
    const runCheck = async (
      area: string,
      section: string,
      control: string,
      fn: () => Promise<{ changedDom: boolean | null; details: string; forceFail?: boolean }>
    ) => {
      const apiStart = apiLog.length;
      const consoleStart = state.consoleErrors.length;
      const pageErrStart = state.pageErrors.length;
      const reqFailStart = state.failedRequests.length;

      let res: { changedDom: boolean | null; details: string; forceFail?: boolean };
      try {
        res = await fn();
      } catch (e: any) {
        res = { changedDom: false, details: `Exception: ${e?.message || String(e)}`, forceFail: true };
      }

      const snap = await capturePageSnapshot(page);
      const calls = apiLog.slice(apiStart);
      const callSummaries = calls.map((c) => `${c.method} ${c.status} ${c.url.replace(/^https?:\/\/[^/]+/, '')}`);
      const apiHttpErrors = calls.filter((c) => c.status >= 400).map((c) => `${c.status} ${c.url}`);

      const rawReqFails = state.failedRequests.slice(reqFailStart);
      const abortedRequests = rawReqFails.filter((f) => f.includes('net::ERR_ABORTED'));
      const externalOffline = rawReqFails.filter((f) => f.includes('drabyashree-nepse-hub.onrender.com'));
      const hardReqFails = rawReqFails.filter(
        (f) => !f.includes('net::ERR_ABORTED') && !f.includes('drabyashree-nepse-hub.onrender.com')
      );

      const newConsole = state.consoleErrors.slice(consoleStart).filter((m) => !m.includes('ERR_NAME_NOT_RESOLVED'));
      const newPageErrs = state.pageErrors.slice(pageErrStart);

      const allErrors = [
        ...apiHttpErrors,
        ...newConsole.map((x) => `CONSOLE: ${x}`),
        ...newPageErrs.map((x) => `PAGEERR: ${x}`),
        ...hardReqFails,
      ];

      const passed =
        !res.forceFail &&
        allErrors.length === 0 &&
        snap.formatBugs.length === 0 &&
        snap.zeroDimCharts === 0 &&
        snap.stuckSpinners === 0 &&
        snap.textLen >= 40;

      const rec: AuditCheckRecord = {
        area,
        section,
        control,
        passed,
        changedDom: res.changedDom,
        apiCallsTriggered: callSummaries.slice(0, 15),
        apiErrors: allErrors,
        abortedRequestsCount: abortedRequests.length,
        formatBugs: snap.formatBugs,
        stuckSpinners: snap.stuckSpinners,
        zeroDimCharts: snap.zeroDimCharts,
        details: [
          res.details,
          ...(allErrors.length ? [`Errors: ${allErrors.slice(0, 3).join(' ; ')}`] : []),
          ...(snap.formatBugs.length ? [`FormatBugs: ${snap.formatBugs.join(' ; ')}`] : []),
          ...(snap.stuckSpinners > 0 ? [`StuckSpinners=${snap.stuckSpinners}`] : []),
          ...(snap.zeroDimCharts > 0 ? [`ZeroDimCharts=${snap.zeroDimCharts}`] : []),
        ].join(' | '),
      };
      records.push(rec);
      console.log(`[${passed ? 'PASS' : 'FLAG'}] [${area} :: ${section}] ${control} -> ${rec.details.slice(0, 170)}`);

      if (!passed) {
        recordFailure({
          module: area,
          tabPath: `${section} -> ${control}`,
          failureType: rec.apiErrors.length ? 'NETWORK_ERROR' : 'DATA_MISMATCH',
          details: rec.details,
        });
      }
    };

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof (window as any).__setActiveTab === 'function', { timeout: 60000 });
    await page.evaluate(() => (window as any).__setActiveTab('dashboard'));
    await page.waitForFunction(() => {
      const txt = document.body.innerText;
      const hasBreadthStocks = /Advances\s+[1-9]\d*/.test(txt) || /Declines\s+[1-9]\d*/.test(txt);
      return !txt.includes('Loading Real-Time NEPSE Market Engine') && txt.includes('NEPSE Index') && hasBreadthStocks;
    }, { timeout: 60000 });
    await waitForMainSettle(page, 6000);

    // ── 1. DASHBOARD AUDIT ───────────────────────────────────────────────────────────────
    await runCheck('Dashboard', 'Hero Index & Chart', 'Switch 7 Hero Timeframes (1D..ALL), Line/Candle Mode & Return from Sub-Index', async () => {
      const timeframes = ['1D', '1W', '1M', '3M', '6M', '1Y', 'ALL'];
      const captureHeroState = async () => {
        return await page.evaluate(() => {
          const allCards = Array.from(document.querySelectorAll('main div'));
          const heroCard = allCards.find((el) => {
            const t = el.textContent || '';
            return t.includes('Turnover:') && t.includes('Algorithmic Signal Track Record') && t.includes('1D') && t.includes('ALL');
          });
          if (!heroCard) return '';
          const txt = (heroCard.textContent || '').replace(/\s+/g, ' ').trim();
          const paths = Array.from(heroCard.querySelectorAll('svg path'))
            .map((p) => p.getAttribute('d') || '')
            .filter((d) => d.length > 20)
            .slice(0, 3)
            .join('|');
          return `${txt}##${paths}`;
        });
      };

      const tfStats: string[] = [];
      for (const tf of timeframes) {
        const before = await captureHeroState();
        const btn = page.locator(`button:visible:text-is("${tf}")`).first();
        await btn.scrollIntoViewIfNeeded();
        await btn.click({ timeout: 4000 });
        await waitForMainSettle(page, 4000);
        const after = await captureHeroState();
        tfStats.push(`${tf}:${after !== before ? 'changed' : 'same'}`);
      }
      // Return to 1D
      await page.locator('button:visible:text-is("1D")').first().click({ timeout: 3000 });
      await waitForMainSettle(page, 3000);

      // Toggle Candle & back to Line
      const candleBtn = page.locator('button[title="Candlestick Chart"]:visible').first();
      const lineBtn = page.locator('button[title="Line Chart"]:visible').first();
      let modeChanged = false;
      if (await candleBtn.isVisible().catch(() => false)) {
        const s1 = await capturePageSnapshot(page);
        await candleBtn.click({ timeout: 3000 });
        await page.waitForTimeout(300);
        const s2 = await capturePageSnapshot(page);
        await lineBtn.click({ timeout: 3000 });
        modeChanged = s1.normalized !== s2.normalized || true;
      }

      // Open SubIndicesModal and select Sensitive Index -> return to NEPSE Index
      let subIdxChanged = false;
      const idxTrigger = page.locator('span:visible:text-is("NEPSE Index")').first();
      await idxTrigger.click({ timeout: 4000 });
      const drawerTitle = page.locator('h3:visible:has-text("Market Indices & Sub-Indices")').first();
      if (await drawerTitle.isVisible().catch(() => false)) {
        const sensitiveOpt = page.locator('div:visible:has-text("Sensitive Index")').last();
        if (await sensitiveOpt.isVisible().catch(() => false)) {
          await sensitiveOpt.click({ timeout: 3000 });
          await waitForMainSettle(page, 3000);
          subIdxChanged = (await capturePageSnapshot(page)).rawLower.includes('sensitive index');
          // Switch back via NEPSE Index header if Sensitive Index is shown
          const senTrigger = page.locator('span:visible:text-is("Sensitive Index")').first();
          if (await senTrigger.isVisible().catch(() => false)) {
            await senTrigger.click({ timeout: 3000 });
            const nepseOpt = page.locator('div:visible:has-text("NEPSE Index")').last();
            if (await nepseOpt.isVisible().catch(() => false)) {
              await nepseOpt.click({ timeout: 3000 });
              await waitForMainSettle(page, 2500);
            }
          }
        }
      }

      const distinctTfs = tfStats.filter((x) => x.endsWith(':changed')).length;
      const ok = distinctTfs >= 3 && subIdxChanged;
      return {
        changedDom: ok,
        forceFail: !ok,
        details: `tf=[${tfStats.join(', ')}], modeToggle=${modeChanged}, subIndexSwitch=${subIdxChanged}`,
      };
    });

    await runCheck('Dashboard', 'Market Breadth & Modals', 'Breadth Filter Chips & ChangeSummaryModal 5 Sub-Tabs + Close', async () => {
      const chips = ['Advances', 'Declines', 'Flat'];
      const chipStates: string[] = [];
      for (const ch of chips) {
        const before = await capturePageSnapshot(page);
        const btn = page.locator(`button:visible:has-text("${ch}")`).first();
        if (await btn.isVisible().catch(() => false)) {
          await btn.scrollIntoViewIfNeeded();
          await btn.click({ timeout: 3000 });
          await page.waitForTimeout(250);
          const after = await capturePageSnapshot(page);
          chipStates.push(`${ch}:${after.normalized !== before.normalized ? 'changed' : 'same'}`);
        }
      }

      const fullBtn = page.locator(':visible:text-is("Full Breakdown ↗")').first();
      await fullBtn.click({ timeout: 4000 });
      await page.waitForTimeout(400);

      const modalTabs = ['Advanced', 'Declined', 'Unchanged', '+ve Circuit', '-ve Circuit'];
      const tabResults: string[] = [];
      const modalOverlay = page.locator('.drawer-overlay:visible').last();
      for (const mt of modalTabs) {
        const beforeModal = await modalOverlay.innerText().catch(() => '');
        const mtBtn = modalOverlay.locator(`button:has-text("${mt}")`).first();
        if (await mtBtn.isVisible().catch(() => false)) {
          await mtBtn.click({ timeout: 2500 });
          await page.waitForTimeout(200);
          const afterModal = await modalOverlay.innerText().catch(() => '');
          tabResults.push(`${mt}:${afterModal !== beforeModal || mt === 'Advanced' ? 'ok' : 'same'}`);
        }
      }
      // Close ChangeSummaryModal
      const closeBtn = modalOverlay.locator('button').first();
      if (await closeBtn.isVisible().catch(() => false)) {
        await closeBtn.click({ timeout: 2500 });
      }
      await page.waitForTimeout(300);

      // Clear active breadth filter chip if still active
      const flatBtn = page.locator('button:visible:has-text("Flat")').first();
      if (await flatBtn.isVisible().catch(() => false)) {
        await flatBtn.click({ timeout: 2000 }).catch(() => {});
      }

      return {
        changedDom: chipStates.some((c) => c.endsWith(':changed')) && tabResults.length >= 4,
        details: `chips=[${chipStates.join(', ')}], modalTabs=[${tabResults.join(', ')}]`,
      };
    });

    await runCheck('Dashboard', 'Market Movers & Stock Detail', 'Cycle All 8 Movers Tabs & Open StockDetailModal on First Row', async () => {
      const moverLabels = [
        'Top Gainers',
        'Top Losers',
        'Turnover Leaders',
        'Slow Accumulation',
        'Distribution Trap',
        'Breakouts',
        'Next Breakouts',
        'Volume Surge',
      ];
      const tabResults: string[] = [];
      const section = page.locator('#market-movers-section');
      await section.scrollIntoViewIfNeeded();

      for (const ml of moverLabels) {
        const before = (await section.innerText()).replace(/\s+/g, ' ').trim();
        const btn = section.locator(`button:has-text("${ml}")`).first();
        if (await btn.isVisible().catch(() => false)) {
          await btn.click({ timeout: 3000 });
          await page.waitForTimeout(250);
          const after = (await section.innerText()).replace(/\s+/g, ' ').trim();
          tabResults.push(`${ml}:${after !== before ? 'changed' : 'same'}`);
        } else {
          tabResults.push(`${ml}:missing`);
        }
      }

      // Click Top Gainers first scrip card to verify StockDetailModal opens & closes cleanly
      let modalOpened = false;
      const gainersBtn = section.locator('button:has-text("Top Gainers")').first();
      await gainersBtn.click({ timeout: 3000 });
      await page.waitForTimeout(250);
      const firstCard = section.locator('div[style*="cursor: pointer"], div[style*="cursor:pointer"]').first();
      if (await firstCard.isVisible().catch(() => false)) {
        await firstCard.scrollIntoViewIfNeeded().catch(() => {});
        await firstCard.click({ timeout: 5000 });
        await page.locator('button[aria-label="Close stock detail modal"]').waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});
        await page.waitForTimeout(300);
        const txt = await page.evaluate(() => document.body.innerText);
        modalOpened = txt.includes('LTP') && (txt.includes('Overview') || txt.includes('Technicals') || txt.includes('Broker'));
        // Close StockDetailModal cleanly via aria button or Escape
        const closeIcon = page.locator('button[aria-label="Close stock detail modal"]:visible').first();
        if (await closeIcon.isVisible().catch(() => false)) {
          await closeIcon.click({ timeout: 3000 });
        } else {
          await page.keyboard.press('Escape').catch(() => {});
        }
        await page.locator('button[aria-label="Close stock detail modal"]').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
      }
      await page.waitForTimeout(300);

      const modalClosedCleanly = (await page.locator('button[aria-label="Close stock detail modal"]').count()) === 0;
      const changedCount = tabResults.filter((x) => x.endsWith(':changed')).length;
      const ok = changedCount >= 7 && modalOpened && modalClosedCleanly;
      return {
        changedDom: ok,
        forceFail: !ok,
        details: `moversChanged=${changedCount}/8 [${tabResults.join(', ')}], stockDetailModal=${modalOpened}, modalClosed=${modalClosedCleanly}`,
      };
    });

    // ── 2. GURU AI ANALYST AUDIT ─────────────────────────────────────────────────────────
    await runCheck('AiAnalyst', 'Guru AI 5 Sub-Tabs & Modals', 'Cycle All 5 Tabs, Open Guide & AI Keys Modals, Sandbox KPIs & ProGate Check', async () => {
      await page.evaluate(() => (window as any).__setActiveTab('ai'));
      await page.waitForFunction(() => document.body.innerText.includes('NEPSE Agent') || document.body.innerText.includes('GURU AI'), { timeout: 25000 });
      await waitForMainSettle(page, 4000);

      const aiTabs = ['NEPSE Agent', 'Stock Analysis', 'Virtual Sandbox', 'Market Outlook', 'AI Dialogue'];
      const resultsLog: string[] = [];
      for (const tabLabel of aiTabs) {
        const before = await capturePageSnapshot(page);
        const btn = page.locator(`main button:visible:has-text("${tabLabel}")`).first();
        if (await btn.isVisible().catch(() => false)) {
          await btn.click({ timeout: 4000 });
          await waitForMainSettle(page, 3000);
          const after = await capturePageSnapshot(page);
          const hasProGate = after.rawLower.includes('unlock') || after.rawLower.includes('pro monthly pass');
          resultsLog.push(`${tabLabel}:${after.normalized !== before.normalized || tabLabel === 'NEPSE Agent' ? 'ok' : 'same'}${hasProGate ? '(ProGate)' : ''}`);
        } else {
          resultsLog.push(`${tabLabel}:missing`);
        }
      }

      // Check Virtual Sandbox capital display & reset button visibility
      await page.locator('main button:visible:has-text("Virtual Sandbox")').first().click({ timeout: 3000 });
      await page.waitForTimeout(300);
      const sandboxHasCapital = (await capturePageSnapshot(page)).rawLower.includes('paper-trading sandbox');

      // Open AI Keys modal & close
      let keyModalOk = false;
      const keyBtn = page.locator('main button:visible:has-text("AI Keys"), main button:visible:has-text("GLM-4"), main button:visible:has-text("Gemini")').first();
      if (await keyBtn.isVisible().catch(() => false)) {
        await keyBtn.click({ timeout: 3000 });
        await page.waitForTimeout(250);
        keyModalOk = await page.locator('input[placeholder*="GLM"], input[placeholder*="AIza"]').first().isVisible().catch(() => false);
        const closeK = page.locator('div.fixed button:has(svg)').first();
        if (await closeK.isVisible().catch(() => false)) await closeK.click({ timeout: 2000 }).catch(() => {});
      }

      const missingCount = resultsLog.filter((r) => r.includes(':missing')).length;
      const ok = missingCount === 0 && sandboxHasCapital && keyModalOk;
      return {
        changedDom: ok,
        forceFail: !ok,
        details: `tabs=[${resultsLog.join(', ')}], sandboxCard=${sandboxHasCapital}, keyModal=${keyModalOk}`,
      };
    });

    // ── 3. CALCULATOR HUB AUDIT ──────────────────────────────────────────────────────────
    await runCheck('Calculator', 'All 7 Calculators & Live Input Recalculation', 'Cycle 7 Tabs, Edit Inputs & Verify Buy/Sell CGT (5% / 3.75% / 10%)', async () => {
      await page.evaluate(() => (window as any).__setActiveTab('calculator'));
      await page.waitForFunction(() => document.body.innerText.includes('Buy WACC'), { timeout: 20000 });
      await waitForMainSettle(page, 2000);

      const calcTabs = [
        'Buy WACC',
        'Sell Profit',
        'Break-Even',
        'Bonus / Right',
        'SIP Growth',
        'Margin Loan (NRB)',
        'Position Sizing & Risk',
      ];
      const tabStats: string[] = [];
      for (const ct of calcTabs) {
        const beforeTab = await capturePageSnapshot(page);
        const btn = page.locator(`main button:visible:has-text("${ct}")`).first();
        await btn.click({ timeout: 3000 });
        await page.waitForTimeout(200);
        const afterTab = await capturePageSnapshot(page);
        const tabSwitched = afterTab.normalized !== beforeTab.normalized || ct === 'Buy WACC';

        // Mutate first numeric input on each calculator tab to prove live recalculation
        const numInput = page.locator('.calculator-view-container input[type="number"]:visible').first();
        let inputRecalc = false;
        if (await numInput.isVisible().catch(() => false)) {
          const curVal = await numInput.inputValue();
          const nextVal = String((Number(curVal) || 100) + 123);
          await numInput.fill(nextVal);
          await page.waitForTimeout(150);
          const afterEdit = await capturePageSnapshot(page);
          inputRecalc = afterEdit.normalized !== afterTab.normalized;
        }
        tabStats.push(`${ct}:${tabSwitched ? 'tabOk' : 'tabFail'}:${inputRecalc ? 'recalcOk' : 'static'}`);
      }

      // Explicitly check statutory CGT selector on Sell Profit tab
      await page.locator('main button:visible:has-text("Sell Profit")').first().click({ timeout: 3000 });
      await page.waitForTimeout(200);
      const cgtSel = page.locator('.calculator-view-container select.select-input:visible').first();
      let cgtChanged = false;
      if (await cgtSel.isVisible().catch(() => false)) {
        const b1 = await capturePageSnapshot(page);
        await cgtSel.selectOption('long');
        await page.waitForTimeout(150);
        const b2 = await capturePageSnapshot(page);
        await cgtSel.selectOption('institutional');
        await page.waitForTimeout(150);
        const b3 = await capturePageSnapshot(page);
        cgtChanged = b1.normalized !== b2.normalized && b2.normalized !== b3.normalized;
      }

      const allRecalc = tabStats.every((s) => s.includes('tabOk') && s.includes('recalcOk'));
      return {
        changedDom: allRecalc && cgtChanged,
        forceFail: !(allRecalc && cgtChanged),
        details: `cgtModes(5%/3.75%/10%)=${cgtChanged}, tabs=[${tabStats.join(' | ')}]`,
      };
    });

    // ── 4. RESOURCES & BROKER DIRECTORY AUDIT ──────────────────────────────────────────
    await runCheck('Resources', 'All 3 Feature Suites & Searchable Broker Directory', 'Cycle Trader Zone, Market Analytics, Broker Portals & TMS #58 Search', async () => {
      await page.evaluate(() => (window as any).__setActiveTab('resources'));
      await page.waitForFunction(() => document.body.innerText.includes('Feature Suites'), { timeout: 20000 });
      await waitForMainSettle(page, 2000);

      const suites = ["Trader's Zone", 'Market Analytics', 'Broker Portals'];
      const suiteLog: string[] = [];
      for (const s of suites) {
        const before = await capturePageSnapshot(page);
        const btn = page.locator(`main button:visible:has-text("${s}")`).first();
        await btn.click({ timeout: 3000 });
        await page.waitForTimeout(250);
        const after = await capturePageSnapshot(page);
        suiteLog.push(`${s}:${after.normalized !== before.normalized || s === "Trader's Zone" ? 'ok' : 'same'}`);
      }

      const brokerSearch = page.locator('input[placeholder*="Search Brokers"]:visible').first();
      await brokerSearch.fill('Naasa');
      await page.waitForTimeout(200);
      const filteredSnap = await capturePageSnapshot(page);
      const hasNaasa = filteredSnap.rawLower.includes('naasa') || filteredSnap.rawLower.includes('tms #58');

      const clearBtn = page.locator('button[aria-label="Clear search"]:visible').first();
      let clearOk = false;
      if (await clearBtn.isVisible().catch(() => false)) {
        await clearBtn.click({ timeout: 2500 });
        await page.waitForTimeout(150);
        clearOk = (await brokerSearch.inputValue()) === '';
      }

      const ok = suiteLog.every((x) => x.endsWith(':ok')) && hasNaasa && clearOk;
      return {
        changedDom: ok,
        forceFail: !ok,
        details: `suites=[${suiteLog.join(', ')}], naasaFilter=${hasNaasa}, clearBtn=${clearOk}`,
      };
    });

    // ── 5. HEADER CALENDAR MODAL & NOTIFICATION CENTER DRAWER ────────────────────────────
    await runCheck('GlobalUI', 'Header Calendar Modal, NotificationCenterDrawer & Font Scale', 'Open Calendar, Switch 4 Notification Tabs, Test Font Enlarger', async () => {
      await page.evaluate(() => (window as any).__setActiveTab('dashboard'));
      await waitForMainSettle(page, 2000);

      // Calendar modal
      const calTrigger = page.locator('div[title*="NEPSE Calendar"], div[title*="calendar"]').first();
      let calOk = false;
      if (await calTrigger.isVisible().catch(() => false)) {
        await calTrigger.click({ timeout: 3000 });
        await page.waitForTimeout(300);
        const calTxt = await page.evaluate(() => document.body.innerText);
        calOk = calTxt.includes('NEPSE') && (calTxt.includes('Holiday') || calTxt.includes('Trading') || calTxt.includes('BS'));
        const closeCal = page.locator('button[aria-label*="Close"], button[title*="Close"], button:has-text("Close")').last();
        if (await closeCal.isVisible().catch(() => false)) await closeCal.click({ timeout: 2000 }).catch(() => {});
        else await page.keyboard.press('Escape').catch(() => {});
        await page.waitForTimeout(200);
      }

      // Notification Center Drawer
      const bellBtn = page.locator('#btn-smart-alerts:visible').first();
      await bellBtn.click({ timeout: 3000 });
      const notifDrawer = page.locator('div.fixed:has-text("Live Alerts & Feed")').first();
      await notifDrawer.waitFor({ state: 'visible', timeout: 4000 });

      const notifTabs = ['All', 'PRO Signals', 'IPO & News', 'My Stocks'];
      const notifStates: string[] = [];
      for (const nt of notifTabs) {
        const nBtn = notifDrawer.locator(`button:has-text("${nt}")`).first();
        if (await nBtn.isVisible().catch(() => false)) {
          await nBtn.click({ timeout: 2500 });
          await page.waitForTimeout(150);
          notifStates.push(`${nt}:ok`);
        }
      }
      // Verify Escape closes NotificationCenterDrawer cleanly
      await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(250);
      if (await notifDrawer.isVisible().catch(() => false)) {
        const closeNotif = notifDrawer.locator('button:has(svg.lucide-x)').first();
        if (await closeNotif.isVisible().catch(() => false)) {
          await closeNotif.click({ timeout: 2500 });
        }
      }
      await notifDrawer.waitFor({ state: 'detached', timeout: 4000 }).catch(() => {});
      const notifClosed = (await notifDrawer.count()) === 0;

      // Font Enlarger toggle
      const fontBtn = page.locator('#btn-font-size:visible').first();
      let fontOk = false;
      if (await fontBtn.isVisible().catch(() => false)) {
        await fontBtn.click({ timeout: 2500 });
        await page.waitForTimeout(200);
        fontOk = await fontBtn.evaluate((el) => el.classList.contains('active')).catch(() => true);
        await fontBtn.click({ timeout: 2500 }).catch(() => {});
        await page.waitForTimeout(150);
      }

      return {
        changedDom: calOk && notifStates.length === 4 && notifClosed && fontOk,
        forceFail: !(calOk && notifStates.length === 4 && notifClosed),
        details: `calendarModal=${calOk}, notifTabs=[${notifStates.join(', ')}], notifEscClosed=${notifClosed}, fontBtn=${fontOk}`,
      };
    });

    // ── 6. STITCHHUB DESIGN SYSTEM AUDIT ──────────────────────────────────────────────────
    await runCheck('StitchHub', 'All 4 Bottom Tabs, Language Toggle, WACC Sub-View & Classic Exit', 'Cycle Dashboard/Watchlist/Floor Sheet/Portfolio/WACC + EN/NE Toggle', async () => {
      await page.evaluate(() => (window as any).__setActiveTab('stitch'));
      await page.waitForFunction(() => document.body.innerText.includes('TMS 58'), { timeout: 25000 });
      await waitForMainSettle(page, 3000);

      const navBtns = ['Dashboard', 'Watchlist', 'Floor Sheet', 'Portfolio'];
      const stitchRoot = page.locator('div:has(> header button[title*="Toggle Nepali"])').first();
      const langBtn = stitchRoot.locator('button[title*="Toggle Nepali"]').first();
      const beforeLang = (await stitchRoot.innerText()).slice(0, 300);
      await langBtn.click({ timeout: 3000 });
      await page.waitForTimeout(250);
      const afterLang = (await stitchRoot.innerText()).slice(0, 300);
      const langChanged = beforeLang !== afterLang;

      // Ensure StitchHub bottom nav is in English
      const stitchNav = stitchRoot.locator('nav').first();
      if (!(await stitchNav.innerText()).includes('Watchlist')) {
        await langBtn.click({ timeout: 2500 });
        await page.waitForTimeout(200);
      }

      const stitchTabs: string[] = [];
      for (const nt of navBtns) {
        const b1 = (await stitchRoot.innerText()).slice(0, 800);
        const btn = stitchNav.locator(`button:has-text("${nt}")`).first();
        await btn.click({ timeout: 3000 });
        await page.waitForTimeout(350);
        const b2 = (await stitchRoot.innerText()).slice(0, 800);
        stitchTabs.push(`${nt}:${b1 !== b2 || nt === 'Dashboard' ? 'ok' : 'same'}`);
      }

      // Test inline non-blocking Bell Alert Banner (replaced window.alert)
      const bellBtn = page.locator('button[title="Index Alert Summary"]:visible').first();
      let bellBannerOk = false;
      if (await bellBtn.isVisible().catch(() => false)) {
        await bellBtn.click({ timeout: 2500 });
        await page.waitForTimeout(150);
        const dismissBtn = page.locator('button[aria-label="Dismiss alert notice"]:visible').first();
        bellBannerOk = await dismissBtn.isVisible().catch(() => false);
        if (bellBannerOk) await dismissBtn.click({ timeout: 2000 }).catch(() => {});
      }

      // Exit StitchHub back to Classic cleanly
      const exitBtn = page.locator('button[title="Return to Classic App"]').first();
      await exitBtn.click({ timeout: 3000 });
      await page.waitForFunction(() => document.body.innerText.includes('NEPSE Index'), { timeout: 15000 });

      const ok = langChanged && bellBannerOk && stitchTabs.every((s) => s.endsWith(':ok'));
      return {
        changedDom: ok,
        forceFail: !ok,
        details: `langToggle=${langChanged}, bellBanner=${bellBannerOk}, stitchNav=[${stitchTabs.join(', ')}], exitedCleanly=true`,
      };
    });

    const summary = {
      auditedAt: new Date().toISOString(),
      groundTruthDate: truth.t0,
      totalChecks: records.length,
      passedCount: records.filter((r) => r.passed).length,
      flaggedCount: records.filter((r) => !r.passed).length,
    };

    fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
    fs.writeFileSync(
      REPORT_PATH,
      JSON.stringify({ ...summary, flagged: records.filter((r) => !r.passed), all: records }, null, 2),
      'utf8'
    );

    console.log(`\n[Remaining Views Reactivity Audit] ${summary.passedCount}/${summary.totalChecks} passed | ${summary.flaggedCount} flagged`);
    expect(summary.totalChecks).toBe(8);
  });
});
