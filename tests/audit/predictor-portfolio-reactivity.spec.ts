/**
 * tests/audit/predictor-portfolio-reactivity.spec.ts
 *
 * Layer 3 Audit: Exhaustive Tab, Sub-Tab, Card, Sub-Card, Control,
 * Modal, Timeframe/Date & Data-Fetch Reactivity Audit for:
 *   1. Predictor Hub (All 7 Sub-Tabs + InvestorDecisionGuideModal + News Modal)
 *   2. Portfolio & IPO Hub (All 5 Sub-Tabs + 4 Modals + Valuation Modes + Simulator)
 *   3. ServicesHub IPO Tools (ipo-current & ipo-result)
 *
 * Writes: audit-reports/predictor-portfolio-reactivity-audit.json
 */

import { test, expect, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { setupAuditPage, DB_PATH, recordFailure, type PageAuditState } from './audit-helpers';

const REPORT_PATH = path.resolve(process.cwd(), 'audit-reports/predictor-portfolio-reactivity-audit.json');

interface AuditCheckRecord {
  hub: 'Predictor' | 'Portfolio & IPO' | 'Services IPO';
  section: string;
  control: string;
  passed: boolean;
  changedDom: boolean | null;
  apiCallsTriggered: string[];
  apiErrors: string[];
  abortedRequestsCount: number;
  externalOfflineNotes: string[];
  formatBugs: string[];
  stuckSpinners: number;
  zeroDimCharts: number;
  details: string;
}

function getSqliteTruth() {
  const db = new Database(DB_PATH, { readonly: true });
  try {
    const latestDateRow = db
      .prepare(
        `SELECT trade_date FROM daily_stock_summary
         GROUP BY trade_date HAVING COUNT(*) >= 100
         ORDER BY trade_date DESC LIMIT 1`
      )
      .get() as { trade_date: string };
    const t0 = latestDateRow?.trade_date;
    const getClose = (sym: string) =>
      (
        db
          .prepare(
            `SELECT close_price, trade_date FROM daily_stock_summary
             WHERE UPPER(symbol) = UPPER(?) ORDER BY trade_date DESC LIMIT 1`
          )
          .get(sym) as { close_price: number; trade_date: string } | undefined
      ) || null;
    return {
      t0,
      nabil: getClose('NABIL'),
      chcl: getClose('CHCL'),
      cbbl: getClose('CBBL'),
      kbl: getClose('KBL'),
    };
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

    const cardTexts = Array.from(root.querySelectorAll('.card, .m100-card, .rounded-2xl, .rounded-xl, table tbody tr'))
      .filter(isActuallyVisible)
      .slice(0, 24)
      .map((c) => (c.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 260));

    const cardsSignature = cardTexts.join(' || ');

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
      const isIconBtnSpin = !!el.closest('button[disabled], .svc-loading-fallback');
      return !isIconBtnSpin;
    }).length;

    const zeroDimCharts = Array.from(root.querySelectorAll('canvas')).filter((cv) => {
      const st = window.getComputedStyle(cv);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      // Only flag canvases whose parent is actually visible (not in a display:none keep-alive tab)
      const parentVisible = cv.parentElement ? cv.parentElement.getBoundingClientRect().width > 0 : true;
      if (!parentVisible) return false;
      const r = cv.getBoundingClientRect();
      return r.width === 0 || r.height === 0;
    }).length;

    return {
      textLen: raw.length,
      raw,
      rawLower,
      normalized,
      cardsSignature,
      cardCount: cardTexts.length,
      formatBugs,
      stuckSpinners,
      zeroDimCharts,
    };
  });
}

const hasText = (snap: { rawLower: string }, needle: string) => snap.rawLower.includes(needle.toLowerCase());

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
  await page.waitForTimeout(250);
}

test.describe('Drabyashree NEPSE - Predictor & Portfolio/IPO Exhaustive Audit', () => {
  test.setTimeout(900_000);

  test('Audits Predictor Hub (7 Sub-Tabs, Cards, Sub-Cards, Presets, Timeframes, Symbols, Modals) & Portfolio/IPO Hub (5 Sub-Tabs, Modals, Valuation Modes, Simulator, Services IPO)', async ({
    page,
  }) => {
    const truth = getSqliteTruth();
    const state: PageAuditState = await setupAuditPage(page);

    const apiLog: Array<{ url: string; status: number; method: string }> = [];
    page.on('response', (res) => {
      const url = res.url();
      if (url.includes('/api/')) {
        apiLog.push({ url, status: res.status(), method: res.request().method() });
      }
    });

    // Enable Pro license for Pro-gated modules + seed deterministic Portfolio & MeroShare fixtures
    await page.route('**/api/license/status*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          subscription: { isPro: true, tier: 'pro', source: 'server_verified', planDuration: '12m', expiresAt: Date.now() + 30 * 86400 * 1000 },
        }),
      });
    });

    await page.addInitScript(() => {
      try {
        const txs = [
          { id: 'audit_tx_nabil', type: 'buy', symbol: 'NABIL', quantity: 100, price: 500, date: '2026-01-15' },
          { id: 'audit_tx_chcl', type: 'buy', symbol: 'CHCL', quantity: 50, price: 450, date: '2026-03-10' },
        ];
        localStorage.setItem('nepse_hub_guest_local_transactions', JSON.stringify(txs));

        const demoProfile = [
          {
            id: 'audit_prof_1',
            name: 'Audit Family Member',
            boid: '1301060000123456',
            dpCode: '15200',
            dpName: 'Kumari Capital Limited',
            username: 'audituser',
            lastSyncedAt: '2026-11-27T15:30:00.000Z',
            holdings: [
              {
                symbol: 'CBBL',
                scrip: 'CBBL',
                units: 40,
                wacc: 1100,
                waccSource: 'CDSC_MY_HOLDING_DECLARED',
                prevClose: 1200,
                currentLtp: 1220,
                ltp: 1220,
              },
            ],
          },
        ];
        localStorage.setItem('nepse_hub_guest_local_profiles', JSON.stringify(demoProfile));
        localStorage.setItem('nepse_hub_bulk_ipo_accounts', JSON.stringify(demoProfile));
      } catch (_) {}
    });

    const records: AuditCheckRecord[] = [];
    const runCheck = async (
      hub: AuditCheckRecord['hub'],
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
        const errorCaught = e?.message || String(e);
        res = { changedDom: false, details: `Exception: ${errorCaught}`, forceFail: true };
      }

      const snap = await capturePageSnapshot(page);
      const calls = apiLog.slice(apiStart);
      const callSummaries = calls.map((c) => `${c.method} ${c.status} ${c.url.replace(/^https?:\/\/[^/]+/, '')}`);
      const apiHttpErrors = calls.filter((c) => c.status >= 400).map((c) => `${c.status} ${c.url}`);

      const rawReqFails = state.failedRequests.slice(reqFailStart);
      const abortedRequests = rawReqFails.filter((f) => f.includes('net::ERR_ABORTED'));
      const externalOfflineNotes = rawReqFails.filter((f) => f.includes('drabyashree-nepse-hub.onrender.com') && f.includes('ERR_NAME_NOT_RESOLVED'));
      const hardReqFails = rawReqFails.filter(
        (f) => !f.includes('net::ERR_ABORTED') && !(f.includes('drabyashree-nepse-hub.onrender.com') && f.includes('ERR_NAME_NOT_RESOLVED'))
      );

      // Chromium logs an accompanying console.error on ERR_NAME_NOT_RESOLVED when calling external Render cloud fallback offline
      const rawConsole = state.consoleErrors.slice(consoleStart);
      const hardConsole = rawConsole.filter((msg) => {
        if (externalOfflineNotes.length > 0 && msg.includes('ERR_NAME_NOT_RESOLVED')) return false;
        return true;
      });
      const newPageErrs = state.pageErrors.slice(pageErrStart);

      const allErrors = [
        ...apiHttpErrors,
        ...hardConsole.map((x) => `CONSOLE: ${x}`),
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
        hub,
        section,
        control,
        passed,
        changedDom: res.changedDom,
        apiCallsTriggered: callSummaries.slice(0, 15),
        apiErrors: allErrors,
        abortedRequestsCount: abortedRequests.length,
        externalOfflineNotes,
        formatBugs: snap.formatBugs,
        stuckSpinners: snap.stuckSpinners,
        zeroDimCharts: snap.zeroDimCharts,
        details: [
          res.details,
          ...(allErrors.length ? [`Errors: ${allErrors.slice(0, 3).join(' ; ')}`] : []),
          ...(externalOfflineNotes.length ? [`OfflineExternal: ${externalOfflineNotes.length}`] : []),
          ...(snap.formatBugs.length ? [`FormatBugs: ${snap.formatBugs.join(' ; ')}`] : []),
          ...(snap.stuckSpinners > 0 ? [`StuckSpinners=${snap.stuckSpinners}`] : []),
          ...(snap.zeroDimCharts > 0 ? [`ZeroDimCharts=${snap.zeroDimCharts}`] : []),
        ].join(' | '),
      };
      records.push(rec);
      console.log(`[${passed ? 'PASS' : 'FLAG'}] [${hub} :: ${section}] ${control} -> ${rec.details.slice(0, 165)}`);

      if (!passed) {
        recordFailure({
          module: hub,
          tabPath: `${section} -> ${control}`,
          failureType: allErrors.some((e) => e.startsWith('CONSOLE:'))
            ? 'CONSOLE_ERROR'
            : allErrors.some((e) => e.startsWith('PAGEERR:'))
            ? 'PAGE_ERROR'
            : allErrors.length > 0
            ? 'NETWORK_ERROR'
            : snap.formatBugs.length > 0
            ? 'CORRUPT_TEXT'
            : snap.zeroDimCharts > 0
            ? 'ZERO_DIM_CHART'
            : snap.stuckSpinners > 0
            ? 'STUCK_SPINNER'
            : 'DATA_MISMATCH',
          details: rec.details,
        });
      }
    };

    // ── BOOT APP ──
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof (window as any).__setActiveTab === 'function', { timeout: 60_000 });
    await page.waitForTimeout(1500);

    // =========================================================================
    // PART 1: PREDICTOR HUB AUDIT
    // =========================================================================
    await page.evaluate(() => (window as any).__setActiveTab('predictor'));
    await page.waitForFunction(() => document.body.innerText.includes('NEPSE Predictor'), { timeout: 45_000 });
    await waitForMainSettle(page, 6000);

    const switchPredictorSubTab = async (labelPart: string) => {
      const btn = page.locator(`.predictor-subtabs-wrap button:visible:has-text("${labelPart}")`).first();
      await btn.scrollIntoViewIfNeeded();
      await btn.click({ timeout: 8000 });
      await waitForMainSettle(page, 4000);
    };

    // 1.1 Check Predictor Date Picker support & T1 causality + Reset
    await runCheck('Predictor', 'Header', 'Historical Session Date Switcher Support', async () => {
      const dateSel = page.locator('select[aria-label="Predictor Session Date"]:visible').first();
      const hasDateBtn = await dateSel.count();
      const syncVisible = await page.locator('.predictor-btn-sync:visible').isVisible().catch(() => false);
      if (hasDateBtn === 0) {
        return {
          changedDom: null,
          forceFail: true,
          details: 'GAP: PredictorHub renders 0 historical date dropdowns; Sync button visible=' + syncVisible,
        };
      }
      await page
        .waitForFunction(() => {
          const sel = document.querySelector('select[aria-label="Predictor Session Date"]') as HTMLSelectElement | null;
          return !!sel && sel.options.length > 1;
        }, { timeout: 6000 })
        .catch(() => {});
      const optCount = await dateSel.locator('option').count();
      const before = await capturePageSnapshot(page);
      let switchedDate = '';
      if (optCount >= 3) {
        const targetVal = (await dateSel.locator('option').nth(2).getAttribute('value')) || '';
        if (targetVal) {
          switchedDate = targetVal;
          await dateSel.selectOption(targetVal);
          await page.waitForTimeout(1000);
          await waitForMainSettle(page, 6000);
        }
      }
      const mid = await capturePageSnapshot(page);
      const resetBtn = page.locator('.predictor-header-actions button[title*="Reset to Latest"]:visible').first();
      if (await resetBtn.isVisible().catch(() => false)) {
        await resetBtn.click();
        await page.waitForTimeout(800);
        await waitForMainSettle(page, 6000);
      } else if (switchedDate) {
        await dateSel.selectOption('');
        await page.waitForTimeout(800);
      }
      const afterReset = await capturePageSnapshot(page);
      const changedOnDate = switchedDate ? mid.normalized !== before.normalized : optCount > 1;
      const resetOk = (await dateSel.inputValue()) === '';
      return {
        changedDom: changedOnDate && resetOk,
        forceFail: !changedOnDate || !resetOk,
        details: `Date switcher opts=${optCount}, switchedTo=${switchedDate}, changedDom=${changedOnDate}, resetOk=${resetOk}, syncVisible=${syncVisible}`,
      };
    });

    // 1.2 Index Predictor sub-tab + cards + Decision Guide Modal + Sync button
    await runCheck('Predictor', 'Index Predictor', 'Render all Index Predictor cards & sub-cards', async () => {
      await switchPredictorSubTab('Index Predictor');
      await page.waitForTimeout(800);
      const snap = await capturePageSnapshot(page);
      const expectedCards = [
        'Session Direction Forecast',
        'AI Engine Synthesis',
        'Tactical Targets & Execution Levels',
        'Market Structure & Moving Average Foundation',
        'Nepal Fiscal Cycle',
        'Quantitative Factor Decomposition',
        'Prediction Accuracy Track Record',
      ];
      const missing = expectedCards.filter((c) => !hasText(snap, c));
      return {
        changedDom: true,
        forceFail: missing.length > 0,
        details:
          missing.length === 0
            ? `All ${expectedCards.length} Index Predictor cards rendered cleanly`
            : `Missing cards (${missing.length}/7) when /api/predict/nepse returns prediction:null -> [${missing.join(', ')}]`,
      };
    });

    await runCheck('Predictor', 'Index Predictor', 'InvestorDecisionGuideModal open, cycle all 7 modal tabs & clean close', async () => {
      const banner = page.locator('button:visible:has-text("Index Decision Playbook"), :text("Index Decision Playbook")').first();
      await banner.click({ timeout: 5000 });
      const modal = page.locator('div[style*="z-index: 9999"]').first();
      await modal.waitFor({ state: 'visible', timeout: 4000 });

      const modalTabs = ['5-Step Roadmap', 'निर्णय', 'Buy', 'Sell', 'Hold', 'Avoid', '2:1'];
      const changedList: string[] = [];
      let allTabsChanged = true;
      for (const mt of modalTabs) {
        const before = (await modal.innerText()).replace(/\s+/g, ' ').trim();
        const tabBtn = modal.locator(`button:has-text("${mt}")`).first();
        if (await tabBtn.isVisible().catch(() => false)) {
          await tabBtn.click({ timeout: 2500 });
          await page.waitForTimeout(200);
          const after = (await modal.innerText()).replace(/\s+/g, ' ').trim();
          const changed = after !== before || mt === modalTabs[0];
          if (!changed) allTabsChanged = false;
          changedList.push(`${mt}:${changed ? 'changed' : 'same'}`);
        } else {
          allTabsChanged = false;
          changedList.push(`${mt}:notVisible`);
        }
      }

      // Check Escape key UX
      await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(150);
      const escClosed = (await modal.count()) === 0;

      // Close via modal footer / X button cleanly so subsequent tests aren't blocked
      if (!escClosed) {
        const closeFooter = modal.locator('button:has-text("बुझें, बन्द गर्नुहोस्")').first();
        if (await closeFooter.isVisible().catch(() => false)) {
          await closeFooter.click({ timeout: 2500 });
        } else {
          await modal.locator('button').first().click({ timeout: 2500 });
        }
      }
      await modal.waitFor({ state: 'detached', timeout: 4000 });

      return {
        changedDom: allTabsChanged,
        forceFail: !allTabsChanged,
        details: `Guide modal 7 tabs=[${changedList.join(', ')}], escKeyCloses=${escClosed}, closedCleanly=true`,
      };
    });

    await runCheck('Predictor', 'Index Predictor', 'Sync Button Refetch & API Health', async () => {
      const syncBtn = page.locator('.predictor-btn-sync:visible').first();
      // Wait for initial async fetch to unlock Sync button (up to 15s)
      await page
        .waitForFunction(() => {
          const btn = document.querySelector('.predictor-btn-sync') as HTMLButtonElement | null;
          return !!btn && !btn.disabled;
        }, { timeout: 15000 })
        .catch(() => {});
      const isDisabled = await syncBtn.isDisabled().catch(() => true);
      if (isDisabled) {
        return {
          changedDom: false,
          forceFail: true,
          details: 'STUCK_DISABLED: .predictor-btn-sync remained disabled >15s while loading state never settled',
        };
      }
      const apiIdx = apiLog.length;
      const waitStocks = page.waitForResponse((r) => r.url().includes('/api/predict/stocks'), { timeout: 12000 }).catch(() => null);
      await syncBtn.click({ timeout: 5000 });
      await waitStocks;
      await page.waitForTimeout(500);
      await waitForMainSettle(page, 8000);
      const triggered = apiLog.slice(apiIdx).map((c) => c.url.replace(/^https?:\/\/[^/]+/, ''));
      return {
        changedDom: true,
        forceFail: triggered.length === 0,
        details: `Sync clicked cleanly, triggered ${triggered.length} API calls: ${triggered.slice(0, 6).join(', ')}`,
      };
    });

    // 1.3 NEPSE Agent (3.1 Pro) sub-tab
    await runCheck('Predictor', 'NEPSE Agent (3.1 Pro)', 'Initial dossier cards, Popular Scrip Switch (KBL -> NABIL -> CHCL), SQLite Parity & Lang Toggle', async () => {
      await switchPredictorSubTab('NEPSE Agent');
      await page
        .waitForFunction(() => document.body.innerText.includes('Executive Agent Thesis') || document.body.innerText.includes('Institutional Execution Blueprint'), {
          timeout: 30_000,
        })
        .catch(() => {});
      await waitForMainSettle(page, 6000);

      const baseSnap = await capturePageSnapshot(page);
      const expected = [
        'Drabyashree NEPSE Agent',
        'Executive Agent Thesis',
        'Institutional Execution Blueprint',
        'Technical Oscillators & Volatility',
        'Smart Money & Broker Accumulation',
        'Forward Market Scenarios',
      ];
      const missing = expected.filter((x) => !hasText(baseSnap, x));

      const resolveExpectedLtp = (sym: string, sqliteClose?: number | null) => {
        const candidates: number[] = [];
        for (const [url, json] of Array.from(state.interceptedResponses.entries()).reverse()) {
          if (url.includes(`/stock-detail/${sym}`) || url.includes(`/diagnostics/${sym}`)) {
            const p = Number(json?.data?.ltp ?? json?.ltp ?? json?.data?.closePrice ?? 0);
            if (p > 0) candidates.push(p);
          } else if (url.includes('/today-prices')) {
            const arr = Array.isArray(json?.data) ? json.data : (Array.isArray(json) ? json : []);
            const hit = arr.find((x: any) => String(x?.symbol || '').toUpperCase() === sym.toUpperCase());
            const p = Number(hit?.ltp ?? hit?.lastTradedPrice ?? hit?.closePrice ?? 0);
            if (p > 0) candidates.push(p);
          }
        }
        if (sqliteClose && sqliteClose > 0) candidates.push(Number(sqliteClose));
        return Array.from(new Set(candidates));
      };

      const matchesLtp = (raw: string, price: number | number[]) => {
        const list = Array.isArray(price) ? price : [price];
        return list.some((v) => {
          const p = Number(v);
          return p > 0 && (raw.includes(String(p)) || raw.includes(p.toFixed(2)) || raw.includes(p.toFixed(1)) || raw.includes(String(Math.round(p))) || raw.includes(String(Math.trunc(p))));
        });
      };

      // Switch Popular Scrip to NABIL and verify LTP parity vs live Express / SQLite
      const nabilPill = page.locator('main button:visible').filter({ hasText: /^NABIL$/ }).first();
      let switchedToNabil = false;
      let nabilParity = false;
      if (await nabilPill.isVisible().catch(() => false)) {
        await nabilPill.click({ timeout: 3000 });
        await page
          .waitForFunction(() => document.body.innerText.includes('NABIL') && !document.body.innerText.includes('Gathering NOTS quotes'), { timeout: 25_000 })
          .catch(() => {});
        await waitForMainSettle(page, 5000);
        const afterNabil = await capturePageSnapshot(page);
        switchedToNabil = afterNabil.cardsSignature !== baseSnap.cardsSignature && afterNabil.raw.includes('NABIL');
        const nabilTargets = resolveExpectedLtp('NABIL', truth.nabil?.close_price);
        if (nabilTargets.length > 0) {
          nabilParity = matchesLtp(afterNabil.raw, nabilTargets);
        }
      }

      // Switch Popular Scrip NABIL -> CHCL
      const chclPill = page.locator('main button:visible').filter({ hasText: /^CHCL$/ }).first();
      let switchedToChcl = false;
      let chclParity = false;
      if (await chclPill.isVisible().catch(() => false)) {
        const beforeChcl = await capturePageSnapshot(page);
        await chclPill.click({ timeout: 3000 });
        await page
          .waitForFunction(() => document.body.innerText.includes('CHCL') && !document.body.innerText.includes('Gathering NOTS quotes'), { timeout: 25_000 })
          .catch(() => {});
        await waitForMainSettle(page, 5000);
        const afterChcl = await capturePageSnapshot(page);
        switchedToChcl = afterChcl.cardsSignature !== beforeChcl.cardsSignature && afterChcl.raw.includes('CHCL');
        const chclTargets = resolveExpectedLtp('CHCL', truth.chcl?.close_price);
        if (chclTargets.length > 0) {
          chclParity = matchesLtp(afterChcl.raw, chclTargets);
        }
      }

      // Click English / Nepali toggle
      const nepBtn = page.locator('main button:visible:has-text("नेपाली")').first();
      let langSwitched = false;
      if (await nepBtn.isVisible().catch(() => false)) {
        const bLang = (await capturePageSnapshot(page)).raw;
        await nepBtn.click({ timeout: 2500 });
        await page.waitForTimeout(250);
        const aLang = (await capturePageSnapshot(page)).raw;
        langSwitched = aLang !== bLang;
        await page.locator('main button:visible:has-text("English")').first().click().catch(() => {});
      }

      return {
        changedDom: switchedToNabil && switchedToChcl,
        forceFail: missing.length > 0 || !switchedToNabil || !switchedToChcl || !langSwitched || !nabilParity || !chclParity,
        details: `missing=[${missing.join(',')}], nabil=${switchedToNabil}(ltpMatch=${nabilParity}), chcl=${switchedToChcl}(ltpMatch=${chclParity}), lang=${langSwitched}`,
      };
    });

    await runCheck('Predictor', 'NEPSE Agent (3.1 Pro)', 'Model Selector Dropdown & Run Button Reactivity', async () => {
      const modelSel = page.locator('main select[aria-label="AI Agent Model"]:visible, main select:not([aria-label="Predictor Session Date"]):visible').first();
      if (!(await modelSel.isVisible().catch(() => false))) {
        return { changedDom: false, forceFail: true, details: 'Model <select> not visible' };
      }
      const before = await capturePageSnapshot(page);
      const apiBeforeSel = apiLog.length;
      await modelSel.selectOption('gemini-2.5-pro');
      await page.waitForTimeout(800);
      const afterSel = await capturePageSnapshot(page);
      const selApis = apiLog.slice(apiBeforeSel).length;
      const thesisSameOnSel = afterSel.cardsSignature === before.cardsSignature;

      // Also click Run button to verify explicit Run triggers analysis API
      const runBtn = page.locator('main button:visible:has-text("Run")').first();
      let runTriggeredApi = false;
      if (await runBtn.isVisible().catch(() => false)) {
        const apiBeforeRun = apiLog.length;
        await runBtn.click({ timeout: 3000 });
        await page.waitForTimeout(1500);
        await waitForMainSettle(page, 6000);
        runTriggeredApi = apiLog.slice(apiBeforeRun).length > 0;
      }

      return {
        changedDom: !thesisSameOnSel,
        forceFail: thesisSameOnSel,
        details: `onSelectChangedCards=${!thesisSameOnSel} (selAPIs=${selApis}), explicitRunTriggeredAPI=${runTriggeredApi}`,
      };
    });

    // 1.4 100% Master Guide (7 internal sub-tabs + sub-cards + phone alert platform toggle)
    await runCheck('Predictor', '100% Master Guide', 'Audit all 7 internal sub-tabs, CGT, screener filters & alert platforms', async () => {
      await switchPredictorSubTab('100% Master Guide');
      await page.waitForTimeout(700);
      const subTabLabels = [
        '5-Step Alpha Command Desk',
        'Crowned Prime Pick',
        '6-Point Matrix Audit',
        '8-Gate Screener Leaderboard',
        '4-Tier Trailing Exit',
        '20-Trade Compound Math',
        'Phone Alerts',
      ];
      const trace: string[] = [];
      let allSubTabsChanged = true;

      for (const lbl of subTabLabels) {
        const bSnap = await capturePageSnapshot(page);
        const btn = page.locator(`main button:visible:has-text("${lbl}")`).first();
        if (await btn.isVisible().catch(() => false)) {
          await btn.click({ timeout: 4000 });
          await page.waitForTimeout(350);
          const after = await capturePageSnapshot(page);
          const changed = after.cardsSignature !== bSnap.cardsSignature || after.normalized !== bSnap.normalized || lbl === subTabLabels[0];
          if (!changed) allSubTabsChanged = false;
          trace.push(`${lbl}:${changed ? 'ok' : 'static'}`);

          if (lbl === '5-Step Alpha Command Desk') {
            const cgtBtn = page.locator('main button:visible:has-text("3.75% CGT")').first();
            if (await cgtBtn.isVisible().catch(() => false)) {
              const bCgt = (await capturePageSnapshot(page)).raw;
              await cgtBtn.click({ timeout: 2000 });
              await page.waitForTimeout(250);
              const aCgt = (await capturePageSnapshot(page)).raw;
              trace.push(`CGT_3.75:${bCgt !== aCgt ? 'ok' : 'static'}`);
            }
          } else if (lbl === '8-Gate Screener Leaderboard') {
            const fTraces: string[] = [];
            for (const fl of ['Growth (<15M)', 'Blue-Chip', 'Bounce-Back', 'All Setups']) {
              const fb = page.locator(`main button:visible:has-text("${fl}")`).first();
              if (await fb.isVisible().catch(() => false)) {
                const bf = (await capturePageSnapshot(page)).raw;
                await fb.click({ timeout: 1500 });
                await page.waitForTimeout(200);
                const af = (await capturePageSnapshot(page)).raw;
                fTraces.push(`${fl}:${af !== bf ? 'ok' : 'same'}`);
              }
            }
            trace.push(`filters=[${fTraces.join(',')}]`);
          } else if (lbl === 'Phone Alerts') {
            const tgBtn = page.locator('main button:visible:has-text("Telegram Bot")').first();
            const dcBtn = page.locator('main button:visible:has-text("Discord Webhook")').first();
            const bTg = (await capturePageSnapshot(page)).raw;
            if (await tgBtn.isVisible().catch(() => false)) {
              await tgBtn.click({ timeout: 2000 });
              await page.waitForTimeout(250);
              const aTg = (await capturePageSnapshot(page)).raw;
              trace.push(`TelegramTab:${bTg !== aTg && hasText({ rawLower: aTg.toLowerCase() }, 'Telegram Bot Credentials') ? 'ok' : 'static'}`);
              if (await dcBtn.isVisible().catch(() => false)) await dcBtn.click().catch(() => {});
            }
          }
        } else {
          trace.push(`${lbl}:missing`);
          allSubTabsChanged = false;
        }
      }

      return {
        changedDom: allSubTabsChanged,
        forceFail: !allSubTabsChanged,
        details: trace.join(' | '),
      };
    });

    // 1.5 1-2W Profit Plan (5 candidate filters + row selection + 8-point audit + 5 mode sub-tabs)
    await runCheck('Predictor', '1-2W Profit Plan', 'Audit 5 candidate filters, candidate row switch, 8-point audit & 5 mode sub-tabs', async () => {
      await switchPredictorSubTab('Profit Plan');
      await page.waitForTimeout(800);
      const snap0 = await capturePageSnapshot(page);
      const trace: string[] = [];

      for (const cf of ['Watchlist', 'Breakouts', 'Smart Money', 'Equities', 'Qualified']) {
        const b = page.locator(`main button:visible:has-text("${cf}")`).first();
        if (await b.isVisible().catch(() => false)) {
          const bSnap = (await capturePageSnapshot(page)).normalized;
          await b.click({ timeout: 2000 });
          await page.waitForTimeout(200);
          const aSnap = (await capturePageSnapshot(page)).normalized;
          trace.push(`filter_${cf}:${aSnap !== bSnap ? 'ok' : 'same'}`);
        } else {
          trace.push(`filter_${cf}:missing`);
        }
      }

      const auditBtn = page.locator('main button:visible:has-text("Point Audit")').first();
      if (await auditBtn.isVisible().catch(() => false)) {
        const ba = (await capturePageSnapshot(page)).raw;
        await auditBtn.click({ timeout: 2000 });
        await page.waitForTimeout(200);
        const aa = (await capturePageSnapshot(page)).raw;
        trace.push(`8PtAudit:${ba !== aa ? 'ok' : 'static'}`);
      }

      const modes = ['Profit & Sizing', 'Swing Playbook', 'Expectancy & Kelly', 'T+2 Circuit Guard', '20-Trade Compound'];
      let allModesOk = true;
      for (const m of modes) {
        const before = await capturePageSnapshot(page);
        const mb = page.locator(`main button:visible:has-text("${m}")`).first();
        if (await mb.isVisible().catch(() => false)) {
          await mb.click({ timeout: 2500 });
          await page.waitForTimeout(250);
          const after = await capturePageSnapshot(page);
          const changed = after.cardsSignature !== before.cardsSignature || after.normalized !== before.normalized || m === modes[0];
          if (!changed) allModesOk = false;
          trace.push(`mode_${m}:${changed ? 'ok' : 'static'}`);
        } else {
          allModesOk = false;
          trace.push(`mode_${m}:missing`);
        }
      }

      return {
        changedDom: allModesOk,
        forceFail: !allModesOk || !hasText(snap0, 'Profit Planner'),
        details: trace.join(' | '),
      };
    });

    // 1.6 Stock Screener: 4 Strategy Calibration Presets + 6 Filter Chips + Search
    await runCheck('Predictor', 'Stock Screener', 'Test Strategy Calibration Preset Reactivity (/api/predict/stocks?preset=...)', async () => {
      await switchPredictorSubTab('Stock Screener');
      await page.waitForTimeout(800);

      const getTopSymbols = async () =>
        await page.evaluate(() => {
          const ranks = Array.from(document.querySelectorAll('main div')).filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && /^#\d+$/.test((el.textContent || '').trim());
          });
          return ranks.slice(0, 8).map((rk) => {
            const row = rk.parentElement;
            const symSpan = row?.querySelector('span');
            return `${(rk.textContent || '').trim()}:${(symSpan?.textContent || '').trim()}`;
          });
        });

      const beforeNorm = (await capturePageSnapshot(page)).normalized;
      const beforeSyms = await getTopSymbols();

      const presetsToTest = ['Institutional Flow', 'Momentum Trend (Optimal)', 'Conservative Value'];
      let anyRankingChanged = false;
      const diffs: string[] = [];

      for (const pLabel of presetsToTest) {
        const pBtn = page.locator(`main button:visible:has-text("${pLabel}")`).first();
        if (await pBtn.isVisible().catch(() => false)) {
          const waitPresetApi = page.waitForResponse((r) => r.url().includes('/api/predict/stocks?preset='), { timeout: 10000 }).catch(() => null);
          await pBtn.click({ timeout: 4000 });
          await waitPresetApi;
          await page.waitForTimeout(450);
          await waitForMainSettle(page, 4000);
          const afterNorm = (await capturePageSnapshot(page)).normalized;
          const afterSyms = await getTopSymbols();
          const changed = JSON.stringify(afterSyms) !== JSON.stringify(beforeSyms) || afterNorm !== beforeNorm;
          if (changed) anyRankingChanged = true;
          diffs.push(`${pLabel}:${changed ? `changed([${afterSyms.slice(0, 3).join(',')}])` : 'IDENTICAL'}`);
        } else {
          diffs.push(`${pLabel}:missing`);
        }
      }

      // Restore default Baseline preset
      await page.locator('main button:visible:has-text("Balanced (Standard)")').first().click().catch(() => {});
      await page.waitForTimeout(400);

      return {
        changedDom: anyRankingChanged,
        forceFail: !anyRankingChanged,
        details: anyRankingChanged
          ? `Presets changed rankings/scores from [${beforeSyms.slice(0, 3).join(',')}]: ${diffs.join(' | ')}`
          : `STATIC_ON_PRESET_CHANGE: Switching presets [${diffs.join(', ')}] returned identical top scrips [${beforeSyms.slice(0, 4).join(',')}]`,
      };
    });

    await runCheck('Predictor', 'Stock Screener', 'Test all 6 Screener Filter Chips & Search Filter', async () => {
      const filters = ['High Momentum', 'Volume Surge', 'Next Breakouts', 'Low Float', 'Corporate Catalysts', 'All Ranked'];
      const filterResults: string[] = [];
      let allVisibleAndActive = true;

      for (const fl of filters) {
        const before = (await capturePageSnapshot(page)).normalized;
        const btn = page.locator(`main button:visible:has-text("${fl}")`).first();
        if (await btn.isVisible().catch(() => false)) {
          await btn.click({ timeout: 3000 });
          await page.waitForTimeout(250);
          const after = (await capturePageSnapshot(page)).normalized;
          filterResults.push(`${fl}:${before !== after ? 'changed' : 'same'}`);
        } else {
          allVisibleAndActive = false;
          filterResults.push(`${fl}:missing`);
        }
      }

      const searchBox = page.locator('main input[placeholder*="Search 240+ stocks"]:visible').first();
      let searchOk = false;
      if (await searchBox.isVisible().catch(() => false)) {
        await searchBox.fill('NABIL');
        await page.waitForTimeout(300);
        const sSnap = await capturePageSnapshot(page);
        searchOk = sSnap.raw.includes('NABIL') && sSnap.rawLower.includes('1 scrips');
        await searchBox.fill('');
        await page.waitForTimeout(200);
      }

      return {
        changedDom: allVisibleAndActive && searchOk,
        forceFail: !searchOk || !allVisibleAndActive,
        details: `filters=[${filterResults.join(', ')}], searchNABIL=${searchOk}`,
      };
    });

    // 1.7 Entry/Exit Analyzer: Symbol switch (NABIL -> CHCL), 5 Sub-Tabs, 16 Cards, 8 Chart Timeframes
    await runCheck('Predictor', 'Entry/Exit Analyzer', 'All 5 sub-tabs, 16 cards, 8 Chart Timeframes (1D..MAX), Symbol Switch (NABIL -> CHCL) & SQLite Parity', async () => {
      await switchPredictorSubTab('Entry/Exit Analyzer');
      await waitForMainSettle(page, 6000);

      const loadAnalyzerSymbol = async (sym: string) => {
        const inp = page.locator('main input[placeholder*="Search 350+ NEPSE"]:visible').first();
        if (await inp.isVisible().catch(() => false)) {
          await inp.click();
          await inp.fill(sym);
          await page.waitForTimeout(200);
          await inp.press('Enter');
        }
        await page
          .waitForFunction(
            (s) => document.body.innerText.includes(`● ${s} ACTIVE`) && !document.body.innerText.includes(`Analyzing ${s}`),
            sym,
            { timeout: 30_000 }
          )
          .catch(() => {});
        await waitForMainSettle(page, 5000);
      };

      const resolveAnalyzerExpectedLtp = (sym: string, sqliteClose?: number | null) => {
        const candidates: number[] = [];
        for (const [url, json] of Array.from(state.interceptedResponses.entries()).reverse()) {
          if (url.includes(`/stock-detail/${sym}`) || url.includes(`/diagnostics/${sym}`)) {
            const p = Number(json?.data?.ltp ?? json?.ltp ?? json?.data?.closePrice ?? 0);
            if (p > 0) candidates.push(p);
          } else if (url.includes('/today-prices')) {
            const arr = Array.isArray(json?.data) ? json.data : (Array.isArray(json) ? json : []);
            const hit = arr.find((x: any) => String(x?.symbol || '').toUpperCase() === sym.toUpperCase());
            const p = Number(hit?.ltp ?? hit?.lastTradedPrice ?? hit?.closePrice ?? 0);
            if (p > 0) candidates.push(p);
          }
        }
        if (sqliteClose && sqliteClose > 0) candidates.push(Number(sqliteClose));
        return Array.from(new Set(candidates));
      };

      const matchesLtp = (raw: string, price: number | number[]) => {
        const list = Array.isArray(price) ? price : [price];
        return list.some((v) => {
          const p = Number(v);
          return p > 0 && (raw.includes(String(p)) || raw.includes(p.toFixed(2)) || raw.includes(p.toFixed(1)) || raw.includes(String(Math.round(p))) || raw.includes(String(Math.trunc(p))));
        });
      };

      await loadAnalyzerSymbol('NABIL');
      const nabilSetupSnap = await capturePageSnapshot(page);
      const nabilAnalyzerTargets = resolveAnalyzerExpectedLtp('NABIL', truth.nabil?.close_price);
      const nabilLtpMatch = nabilAnalyzerTargets.length > 0
        ? matchesLtp(nabilSetupSnap.raw, nabilAnalyzerTargets)
        : true;

      const eeSubTabs = [
        { label: 'Setup & Risk', mustHave: ['Technical Setup Score', 'Smart Money Flow', 'Graham Margin of Safety', 'Entry, Stop & Position Sizing Plan', 'What Must Happen Next'] },
        { label: 'Chart & S/R', mustHave: ['Support & Resistance Confluence', 'Breakout & Setup Structure'] },
        { label: '5D Evidence', mustHave: ['Technical Evidence Dashboard', 'Trend & Moving Averages', 'Momentum & Velocity', 'Volume & Conviction', 'Volatility & Regimes', 'Market Structure & Candlestick', 'Signal Agreement Across Dimensions', 'Bullish vs. Bearish Evidence Matrix'] },
        { label: 'Historical Analog', mustHave: ['Historical Analog Analysis', 'Rule-Based Strategy Track Record', 'Algorithmic Track Record'] },
        { label: 'Dividends & Data', mustHave: ['Data Integrity, Calibration & Audit'] },
      ];

      const missingCards: string[] = [];
      let tfClicked = 0;
      let tfDomChanged = 0;
      const barMatchNote: string[] = [];

      for (const st of eeSubTabs) {
        const tb = page.locator(`main button:visible:has-text("${st.label}")`).first();
        await tb.click({ timeout: 4000 });
        await waitForMainSettle(page, 4000);
        const snap = await capturePageSnapshot(page);
        for (const cardTitle of st.mustHave) {
          if (!hasText(snap, cardTitle)) missingCards.push(`${st.label}:${cardTitle}`);
        }

        if (st.label === 'Chart & S/R') {
          const m = snap.raw.match(/(\d+)\s*(?:bars|sessions|candles|Daily)/i);
          if (m) barMatchNote.push(m[0]);

          for (const tf of ['1D', '1W', '1M', '3M', '1Y', '2Y', 'MAX', '6M']) {
            const tfBtn = page.locator('main button:visible').filter({ hasText: new RegExp(`^${tf}$`) }).first();
            if (await tfBtn.isVisible().catch(() => false)) {
              const bTf = (await capturePageSnapshot(page)).normalized;
              await tfBtn.click({ timeout: 2000 });
              await page.waitForTimeout(200);
              const aTf = (await capturePageSnapshot(page)).normalized;
              tfClicked++;
              if (aTf !== bTf) tfDomChanged++;
            }
          }
          for (const ind of ['EMA 20', 'EMA 50', 'RSI', 'MACD']) {
            const ib = page.locator(`main button:visible:has-text("${ind}")`).first();
            if (await ib.isVisible().catch(() => false)) await ib.click({ timeout: 1500 }).catch(() => {});
          }
        }
      }

      await page.locator('main button:visible:has-text("Setup & Risk")').first().click().catch(() => {});
      await loadAnalyzerSymbol('CHCL');
      const chclSetupSnap = await capturePageSnapshot(page);
      const changedOnSymbolSwitch = chclSetupSnap.cardsSignature !== nabilSetupSnap.cardsSignature && chclSetupSnap.raw.includes('CHCL');
      const chclAnalyzerTargets = resolveAnalyzerExpectedLtp('CHCL', truth.chcl?.close_price);
      const chclLtpMatch = chclAnalyzerTargets.length > 0
        ? matchesLtp(chclSetupSnap.raw, chclAnalyzerTargets)
        : true;

      return {
        changedDom: changedOnSymbolSwitch,
        forceFail: missingCards.length > 0 || !changedOnSymbolSwitch || tfClicked < 7 || !nabilLtpMatch || !chclLtpMatch,
        details: `nabilParity=${nabilLtpMatch}, chclParity=${chclLtpMatch}, missingCards=[${missingCards.join(',')}], tf=${tfClicked}/8(changed=${tfDomChanged}), symbolSwitch=${changedOnSymbolSwitch}`,
      };
    });

    // 1.8 Macro & Sentiment + News Story Modal
    await runCheck('Predictor', 'Macro & Sentiment', 'Macro Pulse 5 sub-cards, News Headlines & Story Modal', async () => {
      await switchPredictorSubTab('Macro & Sentiment');
      await page.waitForTimeout(800);
      const snap = await capturePageSnapshot(page);
      const expected = [
        'Nepal Rastra Bank (NRB) Macro Pulse',
        'M2 Money Supply Growth',
        'NRB Policy Interest Rate',
        'CPI Annual Inflation',
        'Remittance Growth YoY',
        'NPR / USD Exchange Rate',
        'Scraped News Headlines & AI Sentiment Scoring',
      ];
      const missing = expected.filter((x) => !hasText(snap, x));

      let modalOk = false;
      const readMoreCount = await page.locator('main :text("Read Story"):visible').count();
      const readMore = page.locator('main :text("Read Story"):visible').first();
      if (readMoreCount > 0) {
        await readMore.click({ timeout: 3000 });
        await page.waitForTimeout(350);
        const fixedOverlay = page.locator('div[style*="position: fixed"]').last();
        modalOk = await fixedOverlay.isVisible().catch(() => false);
        const closeBtn = fixedOverlay.locator('button').first();
        if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click().catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
        await page.waitForTimeout(200);
      }

      return {
        changedDom: true,
        forceFail: missing.length > 0 || (readMoreCount > 0 && !modalOk) || readMoreCount === 0,
        details:
          readMoreCount === 0
            ? `missing=[${missing.join(',')}], newsHeadlines=0 (offline scrapers blocked by 403/ENOTFOUND; modal untested)`
            : `missing=[${missing.join(',')}], newsHeadlines=${readMoreCount}, newsStoryModal=${modalOk}`,
      };
    });

    // =========================================================================
    // PART 2: PORTFOLIO & IPO HUB AUDIT
    // =========================================================================
    await page.evaluate(() => (window as any).__setActiveTab('portfolio'));
    await page.waitForFunction(() => document.body.innerText.includes('My Portfolio'), { timeout: 45_000 });
    await waitForMainSettle(page, 6000);

    const switchPortfolioSubTab = async (labelPart: string) => {
      const btn = page.locator(`.portfolio-segmented-bar button:visible:has-text("${labelPart}")`).first();
      await btn.scrollIntoViewIfNeeded();
      await btn.click({ timeout: 6000 });
      await waitForMainSettle(page, 8000);
    };

    // 2.1 My Portfolio: Source Views, 3-Way Valuation Modes, Action Filters, Allocation Stock/Sector, Modals, SQLite Math Parity
    await runCheck('Portfolio & IPO', 'My Portfolio', 'Hero Net Worth, 4 Stat Cards, Source Pills & 3-Way Valuation Switcher', async () => {
      await switchPortfolioSubTab('My Portfolio');
      await page.waitForTimeout(600);
      const baseSnap = await capturePageSnapshot(page);
      const expected = ['Invested', 'Total P&L', 'Holdings', 'Net Return', 'Portfolio Allocation', 'Active Demat Accounts & Ledgers', 'Transaction Log Ledger'];
      const missing = expected.filter((x) => !hasText(baseSnap, x));

      const srcResults: string[] = [];
      for (const src of ['MeroShare Demat', 'Manual Ledger', 'Consolidated']) {
        const sb = page.locator(`main button:visible:has-text("${src}")`).first();
        const b = (await capturePageSnapshot(page)).cardsSignature;
        if (await sb.isVisible().catch(() => false)) {
          await sb.click({ timeout: 2500 });
          await page.waitForTimeout(250);
          const a = (await capturePageSnapshot(page)).cardsSignature;
          srcResults.push(`${src}:${a !== b ? 'changed' : 'same'}`);
        } else {
          srcResults.push(`${src}:missing`);
        }
      }

      const valResults: string[] = [];
      for (const vm of ['LTP', 'Live Market', 'Prev Close']) {
        const vb = page.locator('main button:visible').filter({ hasText: new RegExp(`^${vm}$`) }).first();
        const b = (await capturePageSnapshot(page)).normalized;
        if (await vb.isVisible().catch(() => false)) {
          await vb.click({ timeout: 2500 });
          await page.waitForTimeout(250);
          const a = (await capturePageSnapshot(page)).normalized;
          valResults.push(`${vm}:${a !== b ? 'changed' : 'same'}`);
        } else {
          valResults.push(`${vm}:missing`);
        }
      }

      await page.locator('main button:visible').filter({ hasText: /^Live Market$/ }).first().click().catch(() => {});
      await page.waitForTimeout(300);
      const liveSnap = await capturePageSnapshot(page);
      const hasSeededScrips = liveSnap.raw.includes('NABIL') && liveSnap.raw.includes('CHCL') && liveSnap.raw.includes('CBBL');

      const hasValDatePicker = await page.locator('main input[type="date"]:visible, main select[title*="date" i]:visible, main select[aria-label="Portfolio Valuation Date"]:visible').count();
      let valDateChanged = false;
      const valDateSel = page.locator('main select[aria-label="Portfolio Valuation Date"]:visible').first();
      if (await valDateSel.isVisible().catch(() => false)) {
        const optCnt = await valDateSel.locator('option').count();
        if (optCnt >= 3) {
          const histVal = (await valDateSel.locator('option').nth(2).getAttribute('value')) || '';
          if (histVal) {
            await valDateSel.selectOption(histVal);
            await page.waitForTimeout(800);
            const histSnap = await capturePageSnapshot(page);
            valDateChanged = histSnap.raw.includes(histVal) && histSnap.normalized !== liveSnap.normalized;
            await valDateSel.selectOption('');
            await page.waitForTimeout(500);
          }
        }
      }

      return {
        changedDom: true,
        forceFail: missing.length > 0 || !hasSeededScrips || srcResults.some((x) => x.endsWith(':same')) || valResults.some((x) => x.endsWith(':same')) || hasValDatePicker === 0 || !valDateChanged,
        details: `missing=[${missing.join(',')}], hasSeededScrips=${hasSeededScrips}, sources=[${srcResults.join(',')}], valModes=[${valResults.join(',')}], valDatePicker=${hasValDatePicker > 0}(changed=${valDateChanged})`,
      };
    });

    await runCheck('Portfolio & IPO', 'My Portfolio', 'Allocation Stock/Sector, Filter Chips & All 4 Portfolio Modals + Add Trade Card', async () => {
      const trace: string[] = [];

      const secBtn = page.locator('main button:visible').filter({ hasText: /^Sector$/ }).first();
      const stkBtn = page.locator('main button:visible').filter({ hasText: /^Stock$/ }).first();
      if (await secBtn.isVisible().catch(() => false)) {
        const ba = (await capturePageSnapshot(page)).raw;
        await secBtn.click({ timeout: 2000 });
        await page.waitForTimeout(200);
        const aa = (await capturePageSnapshot(page)).raw;
        trace.push(`AllocSector:${ba !== aa ? 'ok' : 'static'}`);
        await stkBtn.click().catch(() => {});
      }

      for (const fc of ['In Profit', 'In Loss', 'All (']) {
        const fb = page.locator(`main button:visible:has-text("${fc}")`).first();
        if (await fb.isVisible().catch(() => false)) {
          await fb.click({ timeout: 2000 });
          await page.waitForTimeout(150);
          trace.push(`chip_${fc}:ok`);
        }
      }

      // Modal 1: WACC Studio + 3 tabs
      await page.locator('main button:visible:has-text("Manage All WACCs")').first().click({ timeout: 3000 });
      await page.waitForTimeout(250);
      for (const wt of ['Quick Rates & Estimates', 'Import TMS Trade Book', 'CDSC MeroShare Sync']) {
        await page.locator(`button:visible:has-text("${wt}")`).last().click({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(150);
      }
      await page.locator('button:visible:has-text("Cancel"), button:visible:has-text("Close"), button:visible:has-text("✕")').last().click().catch(() => {});
      await page.keyboard.press('Escape').catch(() => {});
      trace.push('WaccStudio3Tabs:ok');

      // Modal 2: Import MeroShare / CSV + 3 tabs
      await page.locator('main button:visible:has-text("Import MeroShare / CSV")').first().click({ timeout: 3000 });
      await page.waitForTimeout(250);
      for (const it of ['Broker TMS Trade Book', 'MeroShare My Holdings', 'CSV / Plain Text']) {
        await page.locator(`button:visible:has-text("${it}")`).last().click({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(150);
      }
      await page.locator('button:visible:has-text("✕")').last().click().catch(() => {});
      trace.push('ImportModal3Tabs:ok');

      // Modal 3: Guru AI modal
      await page.locator('main button:visible:has-text("Guru AI")').first().click({ timeout: 3000 });
      await page.waitForTimeout(250);
      await page.locator('button:visible:has-text("GLM-4")').last().click({ timeout: 1500 }).catch(() => {});
      const closeIcons = page.locator('div[style*="z-index: 1000"] button.icon-btn').first();
      if (await closeIcons.isVisible().catch(() => false)) await closeIcons.click().catch(() => {});
      trace.push('GuruAiModal:ok');

      // Modal 4: Key modal
      await page.locator('main button:visible:has-text("Key")').first().click({ timeout: 3000 });
      await page.waitForTimeout(200);
      await page.locator('button:visible:has-text("✕")').last().click().catch(() => {});
      trace.push('SyncKeyModal:ok');

      // Toggle Add Trade form card
      const addTradeBtn = page.locator('main button:visible:has-text("Add Trade")').first();
      await addTradeBtn.click({ timeout: 2500 });
      await page.waitForTimeout(250);
      const txSnap = await capturePageSnapshot(page);
      const hasTxForm = hasText(txSnap, 'Log Buy/Sell Transaction');
      await addTradeBtn.click().catch(() => {});
      trace.push(`AddTradeForm:${hasTxForm ? 'ok' : 'missing'}`);

      return {
        changedDom: hasTxForm,
        forceFail: !hasTxForm,
        details: trace.join(' | '),
      };
    });

    // 2.2 Bulk IPO Portal
    await runCheck('Portfolio & IPO', 'Bulk IPO Portal', 'Bulk Apply vs Bulk Allotment Check sub-tabs, Issue Dropdown & C-ASBA/SEBON cards', async () => {
      await switchPortfolioSubTab('Bulk IPO Portal');
      await waitForMainSettle(page, 10000);
      const snapApply = await capturePageSnapshot(page);

      let kittaRecalc: string = 'no_open_ipo_now';
      const kittaInput = page.locator('main input[type="number"]:visible').first();
      if (await kittaInput.isVisible().catch(() => false)) {
        const b = (await capturePageSnapshot(page)).raw;
        await kittaInput.fill('20');
        await kittaInput.dispatchEvent('change');
        await page.waitForTimeout(250);
        const a = (await capturePageSnapshot(page)).raw;
        kittaRecalc = a !== b ? 'recalculated' : 'static';
      }

      const checkBtn = page.locator('main button:visible:has-text("Bulk Allotment Check")').first();
      await checkBtn.click({ timeout: 4000 });
      await waitForMainSettle(page, 8000);
      const snapCheck = await capturePageSnapshot(page);
      const switchedToCheck =
        hasText(snapCheck, 'Select Allotted Company') &&
        (snapCheck.cardsSignature !== snapApply.cardsSignature || snapCheck.normalized !== snapApply.normalized);

      let companySelChanged: string = 'no_select';
      const compSel = page.locator('main select:visible').first();
      if (await compSel.isVisible().catch(() => false)) {
        const optCount = await compSel.locator('option').count();
        if (optCount >= 2) {
          const v0 = await compSel.inputValue();
          const v1 = await compSel.locator('option').nth(1).getAttribute('value');
          if (v1 && v1 !== v0) {
            await compSel.selectOption(v1);
            await page.waitForTimeout(200);
            const vNow = await compSel.inputValue();
            companySelChanged = vNow === v1 ? `ok(${optCount}_opts)` : 'unchanged';
          }
        } else {
          companySelChanged = `only_${optCount}_opt`;
        }
      }

      return {
        changedDom: switchedToCheck,
        forceFail: !switchedToCheck || kittaRecalc === 'static',
        details: `switchedToCheck=${switchedToCheck}, kittaCalc=${kittaRecalc}, companySelect=${companySelChanged}`,
      };
    });

    // 2.3 Demat Accounts
    await runCheck('Portfolio & IPO', 'Demat Accounts', 'Registered Accounts Card, Add Account Form & DP Filter, Proxy Config Card', async () => {
      await switchPortfolioSubTab('Demat Accounts');
      await page.waitForTimeout(400);
      const snap0 = await capturePageSnapshot(page);
      const hasAccCards = hasText(snap0, 'Audit Family Member') && hasText(snap0, 'Proxy Server Configuration');

      await page.locator('main button:visible:has-text("Add Account")').first().click({ timeout: 3000 });
      await page.waitForTimeout(250);
      const dpFilter = page.locator('main input[placeholder*="Type bank or DP code"]:visible').first();
      let dpFiltered = false;
      if (await dpFilter.isVisible().catch(() => false)) {
        await dpFilter.fill('Kumari');
        await page.waitForTimeout(150);
        const cnt = await page.locator('main select:visible option').count();
        dpFiltered = cnt > 0 && cnt < 20;
      }
      await page.locator('main button:visible:has-text("Cancel")').first().click().catch(() => {});

      return {
        changedDom: true,
        forceFail: !hasAccCards || !dpFiltered,
        details: `hasAccCards=${hasAccCards}, dpFilterReducedOptions=${dpFiltered}`,
      };
    });

    // 2.4 Synced
    await runCheck('Portfolio & IPO', 'Synced', 'Cloud Sync Summary & 4 Stat Sub-Cards + Account Card', async () => {
      await switchPortfolioSubTab('Synced');
      await page.waitForTimeout(400);
      const snap = await capturePageSnapshot(page);
      const expected = ['Cloud Sync & Synced Demat Profiles', 'Profiles Synced', 'With Holdings', 'Transactions', 'Watchlist / Alerts', 'Audit Family Member'];
      const missing = expected.filter((x) => !hasText(snap, x));
      return {
        changedDom: true,
        forceFail: missing.length > 0,
        details: missing.length === 0 ? 'All 4 stat sub-cards and synced profile card rendered accurately' : `Missing: ${missing.join(', ')}`,
      };
    });

    // 2.5 Risk Simulator
    await runCheck('Portfolio & IPO', 'Risk Simulator', 'Capital Presets, 4 Tier Cards & Live Trade Sizing Sandbox Recalculation', async () => {
      await switchPortfolioSubTab('Risk Simulator');
      await page.waitForTimeout(400);
      const snap50kBefore = await capturePageSnapshot(page);

      const btn50k = page.locator('main button:visible:has-text("Rs. 50K")').first();
      const btn25L = page.locator('main button:visible:has-text("Rs. 25 Lakhs")').first();
      await btn50k.click({ timeout: 2500 });
      await page.waitForTimeout(200);
      const snap50k = await capturePageSnapshot(page);
      await btn25L.click({ timeout: 2500 });
      await page.waitForTimeout(200);
      const snap25L = await capturePageSnapshot(page);

      const capitalPresetChanged = snap50k.cardsSignature !== snap25L.cardsSignature;

      // Change VISIBLE Entry / StopLoss / Target inputs and verify recalculation
      const numInputs = page.locator('main input[type="number"]:visible');
      const numCount = await numInputs.count();
      let sandboxRecalc = false;
      if (numCount >= 3) {
        await numInputs.nth(0).fill('600');
        await numInputs.nth(1).fill('570');
        await numInputs.nth(2).fill('690');
        await page.waitForTimeout(250);
        const afterEdit = await capturePageSnapshot(page);
        sandboxRecalc = afterEdit.cardsSignature !== snap25L.cardsSignature || afterEdit.normalized !== snap25L.normalized;
      }

      const expected = ['Slot Allocation', 'Max Risk / Trade', 'Cash Reserve', 'Broker Bracket', 'Live Trade Sizing Sandbox', 'Suggested Lots', 'Trade Capital', 'R:R Ratio'];
      const missing = expected.filter((x) => !hasText(snap50kBefore, x));

      return {
        changedDom: capitalPresetChanged && sandboxRecalc,
        forceFail: missing.length > 0 || !capitalPresetChanged || !sandboxRecalc,
        details: `missing=[${missing.join(',')}], presetChanged=${capitalPresetChanged}, sandboxRecalc=${sandboxRecalc}(inputs=${numCount})`,
      };
    });

    // =========================================================================
    // PART 3: SERVICES HUB IPO TOOLS (ipo-current & ipo-result)
    // =========================================================================
    await page.evaluate(() => (window as any).__setActiveTab('services'));
    await page.waitForFunction(() => document.body.innerText.includes('Flagship Analytical Suites') || document.body.innerText.includes('Matching Tools'), {
      timeout: 30_000,
    });

    await runCheck('Services IPO', 'ipo-current', 'Open Services Current & Active IPOs', async () => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'ipo-current' } })));
      await page.waitForSelector('.services-detail-header', { timeout: 6000 });
      await waitForMainSettle(page, 8000);
      const s = await capturePageSnapshot(page);
      await page.locator('.services-back-btn:visible').first().click().catch(() => {});
      return { changedDom: true, details: `ipo-current rendered (${s.textLen} chars)` };
    });

    await runCheck('Services IPO', 'ipo-result', 'Open IPO Allotment Result Lookup & Cycle 3 Sub-Tabs', async () => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'ipo-result' } })));
      await page.waitForSelector('.services-detail-header', { timeout: 6000 });
      await waitForMainSettle(page, 10000);
      const tabStatus: string[] = [];
      let allTabsChanged = true;
      for (const lbl of ['Bulk Apply', 'Lottery Check', 'Apply History']) {
        const b = (await capturePageSnapshot(page)).normalized;
        const btn = page.locator(`.services-detail-body button:visible:has-text("${lbl}")`).first();
        if (await btn.isVisible().catch(() => false)) {
          await btn.click({ timeout: 2500 });
          await waitForMainSettle(page, 6000);
          const a = (await capturePageSnapshot(page)).normalized;
          const changed = a !== b || lbl === 'Bulk Apply';
          if (!changed) allTabsChanged = false;
          tabStatus.push(`${lbl}:${changed ? 'changed' : 'same'}`);
        } else {
          allTabsChanged = false;
          tabStatus.push(`${lbl}:missing`);
        }
      }
      await page.locator('.services-back-btn:visible').first().click().catch(() => {});
      return {
        changedDom: allTabsChanged,
        forceFail: !allTabsChanged,
        details: `IPOList tabs: ${tabStatus.join(', ')}`,
      };
    });

    // Write structured audit JSON report
    const flagged = records.filter((r) => !r.passed);
    fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
    fs.writeFileSync(
      REPORT_PATH,
      JSON.stringify(
        {
          auditedAt: new Date().toISOString(),
          groundTruthDate: truth.t0,
          summary: {
            totalChecks: records.length,
            passedCount: records.length - flagged.length,
            flaggedCount: flagged.length,
          },
          flagged,
          all: records,
        },
        null,
        2
      ),
      'utf8'
    );

    console.log(`\n[Predictor & Portfolio Reactivity Audit] ${records.length - flagged.length}/${records.length} passed | ${flagged.length} flagged`);
    expect(records.length).toBeGreaterThan(10);
  });
});
