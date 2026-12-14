/**
 * tests/audit/services-reactivity-audit.spec.ts
 *
 * Layer 3 Audit: Causality, Sub-Tab/Card/Sub-Card/Date Reactivity & SQLite Ledger Tally
 * across ALL 128 ServicesHub services (or filtered via ONLY_SERVICES / ONLY_CATEGORY).
 *
 * Writes: audit-reports/services-reactivity-audit.json
 */

import { test, expect, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { setupAuditPage, DB_PATH } from './audit-helpers';
import { getAllServices } from './services-registry';
import { isPureNepseEquity } from '../../src/utils/nepseEquityFilter.js';

const SKIP_BTN_RE = /^(refresh|reload|export|csv|excel|pdf|print|copy|share|back|close|delete|remove|reset|clear|add|save|submit|buy|sell|fetch|analyze|calculate|run|scan|×|✕|\+|−|-|hide|collapse|expand)$/i;
const SKIP_ACTION_RE = /export|download|refresh|reload|reset|clear|delete|remove|copy|share|print|pdf|csv|excel|add |open full|open stock modal|view detail|ask guru|trade|buy|sell|re-sync|re-evaluate|restore|import/i;

function getGroundTruth() {
  const db = new Database(DB_PATH, { readonly: true });
  try {
    const dates = (db.prepare(`
      SELECT bl.trade_date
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
    `).all() as Array<{ trade_date: string }>).map((r) => r.trade_date);

    const t0 = dates[0];
    const t1 = dates[1] || dates[0];

    const getB58Top = (dt: string) =>
      (db.prepare(`
        SELECT UPPER(symbol) as sym, (buy_vol - sell_vol) as net_qty, ROUND(buy_amt - sell_amt) as net_amt
        FROM daily_broker_ledger
        WHERE broker_id = 58 AND trade_date = ?
        ORDER BY (buy_amt - sell_amt) DESC
        LIMIT 5
      `).all(dt) as Array<{ sym: string; net_qty: number; net_amt: number }>);

    const getB45Top = (dt: string) =>
      (db.prepare(`
        SELECT UPPER(symbol) as sym, (buy_vol - sell_vol) as net_qty, ROUND(buy_amt - sell_amt) as net_amt
        FROM daily_broker_ledger
        WHERE broker_id = 45 AND trade_date = ?
        ORDER BY (buy_amt - sell_amt) DESC
        LIMIT 5
      `).all(dt) as Array<{ sym: string; net_qty: number; net_amt: number }>);

    const getTopGainer = (dt: string, prevDt: string) =>
      (db.prepare(`
        SELECT UPPER(cur.symbol) as sym, cur.close_price, prev.close_price as prev_close,
               ((cur.close_price - prev.close_price) / prev.close_price) * 100 as pct
        FROM daily_stock_summary cur
        INNER JOIN daily_stock_summary prev ON UPPER(prev.symbol) = UPPER(cur.symbol) AND prev.trade_date = ?
        WHERE cur.trade_date = ? AND prev.close_price > 0 AND cur.close_price > 0
        ORDER BY pct DESC
        LIMIT 30
      `).all(prevDt, dt) as Array<{ sym: string; close_price: number; pct: number }>)
        .filter((r) => isPureNepseEquity({ symbol: r.sym, ltp: r.close_price }))
        .slice(0, 5);

    return {
      t0,
      t1,
      b58T0: getB58Top(t0),
      b58T1: getB58Top(t1),
      b45T0: getB45Top(t0),
      topGainersT0: getTopGainer(t0, t1),
    };
  } finally {
    db.close();
  }
}

async function captureSignature(page: Page) {
  return await page.evaluate(() => {
    const body = document.querySelector('.services-detail-body') as HTMLElement | null;
    if (!body) {
      return { exists: false, textLen: 0, signature: '', rowsSignature: '', firstRows: [] as string[], hasEmptyNotice: false, formatBugs: [] as string[] };
    }
    const raw = (body.innerText || '').replace(/\s+/g, ' ').trim();
    const normalized = raw
      .replace(/Synced\s+\d{1,2}:\d{2}:\d{2}\s*(?:AM|PM)?/gi, 'Synced <TIME>')
      .replace(/\d{1,2}:\d{2}:\d{2}\s*(?:AM|PM)?\s*NPT/gi, '<TIME> NPT')
      .replace(/\b202\d-\d{2}-\d{2}\b/g, '<DATE>');

    const firstRows = Array.from(body.querySelectorAll('tbody tr, .svc-row'))
      .slice(0, 12)
      .map((tr) => (tr.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 140));

    // Include key summary/data cards alongside table rows so multi-section pages (e.g. Order Book + Broker Cards) are fully captured
    const cardTexts = Array.from(body.querySelectorAll('.rounded-xl, .rounded-2xl'))
      .slice(0, 8)
      .map((c) => (c.textContent || '').replace(/\s+/g, ' ').trim().replace(/\b202\d-\d{2}-\d{2}\b/g, '<DATE>').slice(0, 120));

    const rowsSignature = (firstRows.length > 0 ? [...firstRows, ...cardTexts] : cardTexts).join(' || ');
    const hasEmptyNotice = /no floorsheet records|no stocks match|no records found|no data available|nothing matched|no all-time/i.test(raw);

    const formatBugs: string[] = [];
    const checks: Array<{ re: RegExp; label: string }> = [
      { re: /\bNaN\b/, label: 'NaN' },
      { re: /\bundefined\b/, label: 'undefined' },
      { re: /\[object Object\]/, label: '[object Object]' },
      { re: /(?:\d|\))%%/, label: 'Double %%' },
      { re: /\bInfinity%|\bRs\.?\s*Infinity\b/, label: 'Infinity' },
    ];
    for (const c of checks) {
      const m = raw.match(c.re);
      if (m) {
        const idx = m.index ?? 0;
        formatBugs.push(`${c.label}: "${raw.slice(Math.max(0, idx - 15), idx + 30)}"`);
      }
    }

    return {
      exists: true,
      textLen: raw.length,
      signature: normalized,
      rowsSignature,
      firstRows,
      hasEmptyNotice,
      formatBugs,
    };
  });
}

async function waitDetailSettle(page: Page, maxMs = 25000) {
  await page.waitForFunction(() => {
    const body = document.querySelector('.services-detail-body') as HTMLElement | null;
    if (!body) return false;
    const txt = (body.innerText || '').trim();
    if (txt.length < 30) return false;
    if (/(Scanning 32-day broker|Calculating \d+D|Calculating\.\.\.|Loading |Constructing Broker Heatmap|Fetching real dividend|Scanning |Aggregating Real-Time|Syncing Tape)/i.test(txt)) return false;
    if (body.querySelector('.animate-spin, .loading-shimmer-bar, .skeleton, .svc-loading-fallback')) return false;
    return true;
  }, { timeout: maxMs }).catch(() => {});
  await page.waitForTimeout(150);
}

test.describe('Drabyashree NEPSE - 128 Services Reactivity & Ledger Tally Audit', () => {
  test('Audits date causality, sub-tab/card/dropdown reactivity, and SQLite tally across ServicesHub', async ({ page }) => {
    test.setTimeout(3_600_000);

    const onlyServices = process.env.ONLY_SERVICES
      ? new Set(process.env.ONLY_SERVICES.split(',').map((s) => s.trim()).filter(Boolean))
      : null;
    const onlyCategory = process.env.ONLY_CATEGORY?.trim() || null;

    let allServices = getAllServices();
    if (onlyServices) allServices = allServices.filter((s) => onlyServices.has(s.id));
    if (onlyCategory) allServices = allServices.filter((s) => s.cat === onlyCategory);

    const truth = getGroundTruth();
    console.log(`[ReactivityAudit] Ground truth dates: T0=${truth.t0}, T1=${truth.t1}`);
    console.log(`[ReactivityAudit] B58 T0 top3: ${truth.b58T0.slice(0, 3).map((x) => x.sym).join(', ')}`);
    console.log(`[ReactivityAudit] B58 T1 top3: ${truth.b58T1.slice(0, 3).map((x) => x.sym).join(', ')}`);
    console.log(`[ReactivityAudit] Auditing ${allServices.length} services...`);

    const state = await setupAuditPage(page);
    const apiRequests: Array<{ serviceId: string; url: string; status: number }> = [];
    let currentServiceId = 'boot';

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

    page.on('response', (res) => {
      const url = res.url();
      if (url.includes('/api/')) {
        apiRequests.push({ serviceId: currentServiceId, url, status: res.status() });
      }
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof (window as any).__setActiveTab === 'function', { timeout: 60_000 });
    await page.evaluate(() => (window as any).__setActiveTab('services'));
    await page.waitForFunction(() => {
      const txt = document.body.innerText;
      return txt.includes('Flagship Analytical Suites') || txt.includes('Matching Tools');
    }, { timeout: 60_000 });

    const results: any[] = [];

    for (let svcIdx = 0; svcIdx < allServices.length; svcIdx++) {
      const svc = allServices[svcIdx];
      currentServiceId = svc.id;
      const reqStartIdx = apiRequests.length;
      const consoleStartIdx = state.consoleErrors.length;
      const pageErrStartIdx = state.pageErrors.length;
      if (svcIdx === 0 || (svcIdx + 1) % 10 === 0) {
        console.log(`[ReactivityAudit] Progress ${svcIdx + 1}/${allServices.length} (${svc.cat}/${svc.id})...`);
      }

      await page.evaluate((id) => {
        window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: id } }));
      }, svc.id);

      let headerOk = true;
      try {
        await page.waitForSelector('.services-detail-header', { timeout: 15000 });
      } catch {
        headerOk = false;
      }

      if (headerOk) await waitDetailSettle(page);
      const initSnap = await captureSignature(page);

      const flags: string[] = [];
      const flagDetails: string[] = [];

      if (!headerOk || !initSnap.exists) {
        flags.push('MISSING_HEADER_OR_BODY');
      } else if (initSnap.textLen < 50) {
        flags.push('BLANK_BODY');
      }
      if (initSnap.formatBugs.length > 0) {
        flags.push('FORMAT_BUG');
        flagDetails.push(...initSnap.formatBugs);
      }

      // ── 1. CHECK HEADER HISTORICAL DATE CAUSALITY & RESET (ROW-LEVEL!) ──
      const headerDateBtn = page.locator('.services-detail-header button[title*="Latest Session"], .services-detail-header button[title*="Filtered to session"]').first();
      const hasHeaderDatePicker = (await headerDateBtn.count()) > 0 && (await headerDateBtn.isVisible().catch(() => false));
      let dateTest: any = { supported: hasHeaderDatePicker, t1RowsChanged: null, resetRestoredInitial: null };

      if (hasHeaderDatePicker && headerOk) {
        try {
          const reqBeforeDate = apiRequests.length;
          await headerDateBtn.click({ timeout: 5000 });
          await page.waitForTimeout(200);
          const t1Opt = page.locator('.services-detail-header button').filter({ hasText: truth.t1 }).first();
          if (await t1Opt.isVisible().catch(() => false)) {
            await t1Opt.click({ timeout: 5000 });
            await page.waitForTimeout(1000);
            await waitDetailSettle(page);
            const t1Snap = await captureSignature(page);
            const dateApiCalls = apiRequests.slice(reqBeforeDate).map((r) => r.url);
            const rowsSameAsInit = t1Snap.rowsSignature === initSnap.rowsSignature;
            dateTest.t1RowsChanged = !rowsSameAsInit;
            dateTest.dateApiCallsCount = dateApiCalls.length;
            dateTest.t1HasEmptyNotice = t1Snap.hasEmptyNotice;

            if (rowsSameAsInit && !t1Snap.hasEmptyNotice) {
              flags.push('STATIC_ON_DATE_CHANGE');
              flagDetails.push(`Switching ServicesHub date to ${truth.t1} left table/card rows identical (apiCalls=${dateApiCalls.length})`);
            }

            // Reset back to Latest Session
            const resetX = page.locator('.services-detail-header button[title="Reset to Latest Session"]').first();
            if (await resetX.isVisible().catch(() => false)) {
              await resetX.click({ timeout: 5000 });
            } else {
              await headerDateBtn.click({ timeout: 5000 }).catch(() => {});
              const latestOpt = page.locator('.services-detail-header button').filter({ hasText: 'Latest Session (Live)' }).first();
              if (await latestOpt.isVisible().catch(() => false)) await latestOpt.click({ timeout: 5000 });
            }
            await page.waitForTimeout(1000);
            await waitDetailSettle(page);
            const resetSnap = await captureSignature(page);
            const extractLeadSymbols = (rows: string[]) => rows
              .map((r) => (r.match(/\b([A-Z]{2,10})\b/) || [])[1] || '')
              .filter(Boolean)
              .slice(0, 5);
            const initLeadSyms = extractLeadSymbols(initSnap.firstRows);
            const resetLeadSyms = extractLeadSymbols(resetSnap.firstRows);
            const leadSymsOverlap = initLeadSyms.length > 0 && initLeadSyms.some((s) => resetLeadSyms.includes(s));
            const restoredToInitial = resetSnap.rowsSignature === initSnap.rowsSignature || leadSymsOverlap;
            const stuckOnT1 = !rowsSameAsInit && resetSnap.rowsSignature === t1Snap.rowsSignature;
            dateTest.resetRestoredInitial = restoredToInitial;
            if (stuckOnT1 || (!rowsSameAsInit && !restoredToInitial)) {
              flags.push('BROKEN_DATE_RESET');
              flagDetails.push(`Resetting date from ${truth.t1} back to Latest Session did not restore initial rows (stuckOnT1=${stuckOnT1})`);
            }
          } else {
            await page.keyboard.press('Escape').catch(() => {});
            await headerDateBtn.click({ timeout: 1000 }).catch(() => {});
          }
        } catch (e: any) {
          dateTest.error = e?.message;
        }
      }

      // ── 2. CHECK INTERNAL DUPLICATE DATE SELECTOR IF PRESENT ──
      if (headerOk) {
        const innerDateBtn = page.locator('.services-detail-body button[title*="Latest Session"], .services-detail-body button[title*="Filtered to session"]').first();
        if ((await innerDateBtn.count()) > 0 && (await innerDateBtn.isVisible().catch(() => false))) {
          dateTest.hasDuplicateInnerDateDropdown = true;
          if (hasHeaderDatePicker) {
            flags.push('DUPLICATE_DATE_PICKER');
            flagDetails.push('Service renders an internal SessionDateDropdown alongside ServicesHub header date picker');
          }
          try {
            const beforeInner = await captureSignature(page);
            await innerDateBtn.click({ timeout: 1500 });
            await page.waitForTimeout(200);
            const t1Inner = page.locator('.services-detail-body button').filter({ hasText: truth.t1 }).first();
            if (await t1Inner.isVisible().catch(() => false)) {
              await t1Inner.click({ timeout: 1500 });
              await page.waitForTimeout(1000);
              await waitDetailSettle(page);
              const afterInner = await captureSignature(page);
              dateTest.innerT1RowsChanged = afterInner.rowsSignature !== beforeInner.rowsSignature;
              if (afterInner.rowsSignature === beforeInner.rowsSignature && !afterInner.hasEmptyNotice) {
                flags.push('STATIC_ON_INNER_DATE_CHANGE');
                flagDetails.push(`Internal date picker -> ${truth.t1} left rows identical`);
              }
              const resetInner = page.locator('.services-detail-body button[title="Reset to Latest Session"]').first();
              if (await resetInner.isVisible().catch(() => false)) {
                await resetInner.click({ timeout: 1500 });
                await page.waitForTimeout(600);
              }
            } else {
              await page.keyboard.press('Escape').catch(() => {});
            }
          } catch {}
        }
      }

      // ── 3. SWEEP SUB-TABS, PILLS, BUTTONS & SELECT DROPDOWNS ──
      const controlFindings: any[] = [];
      let controlsTested = 0;

      if (headerOk) {
        // Prioritize tabs/pills first, skip repetitive stock ticker chips (all-caps 3-6 letters) after 2
        const btnLocators = (await page.locator(
          '.services-detail-body [role="tab"], .services-detail-body button'
        ).all()).slice(0, 32);

        const seenLabels = new Set<string>();
        let tickerChipCount = 0;
        for (const btn of btnLocators) {
          if (controlsTested >= 8) break;
          try {
            if (!(await btn.isVisible({ timeout: 150 }))) continue;
            if (await btn.isDisabled({ timeout: 150 })) continue;
            const label = ((await btn.innerText({ timeout: 150 })) || '').replace(/\s+/g, ' ').trim();
            if (!label || label.length > 48 || seenLabels.has(label)) continue;
            if (SKIP_BTN_RE.test(label) || SKIP_ACTION_RE.test(label)) continue;
            if (/^[A-Z]{3,6}$/.test(label)) {
              tickerChipCount++;
              if (tickerChipCount > 2) continue;
            }
            seenLabels.add(label);

            const beforeClick = await captureSignature(page);
            await btn.click({ timeout: 1200 });
            controlsTested++;
            await page.waitForTimeout(250);
            await waitDetailSettle(page, 1800);
            const afterClick = await captureSignature(page);

            const changed = afterClick.rowsSignature !== beforeClick.rowsSignature || afterClick.signature !== beforeClick.signature;
            if (afterClick.formatBugs.length > 0) {
              flags.push('SUBTAB_FORMAT_BUG');
              flagDetails.push(`Control "${label}" rendered format bug: ${afterClick.formatBugs.join(', ')}`);
            }
            controlFindings.push({ type: 'button', label, changed });
          } catch {}
        }

        // Clear any search query or Reset Filters triggered by a prior button click (e.g. ticker pill) before testing <select> controls
        const resetFilterBtn = page.locator('.services-detail-body button').filter({ hasText: /^Reset(?: Filters)?$/i }).first();
        if (await resetFilterBtn.isVisible({ timeout: 150 }).catch(() => false)) {
          await resetFilterBtn.click({ timeout: 500 }).catch(() => {});
          await page.waitForTimeout(200);
        }

        // Test <select> dropdowns inside body independently (restoring baseline option after each check)
        const selects = await page.locator('.services-detail-body select').all();
        for (let si = 0; si < Math.min(selects.length, 3); si++) {
          const sel = selects[si];
          try {
            if (!(await sel.isVisible())) continue;
            const opts = await sel.locator('option').all();
            if (opts.length < 2) continue;
            const curVal = await sel.inputValue({ timeout: 1500 });
            let targetVal = '';
            let targetLabel = '';
            for (let oi = 0; oi < Math.min(opts.length, 6); oi++) {
              const v = await opts[oi].getAttribute('value', { timeout: 1000 });
              if (v !== null && v !== curVal && v !== '') {
                targetVal = v;
                targetLabel = ((await opts[oi].innerText({ timeout: 1000 })) || v).trim();
                break;
              }
            }
            if (!targetVal) continue;
            const beforeSel = await captureSignature(page);
            await sel.selectOption(targetVal, { timeout: 2000 });
            controlsTested++;
            await page.waitForTimeout(450);
            await waitDetailSettle(page, 2000);
            const afterSel = await captureSignature(page);
            const changed = afterSel.rowsSignature !== beforeSel.rowsSignature;
            if (!changed && !afterSel.hasEmptyNotice) {
              flags.push('STATIC_DROPDOWN_CHANGE');
              flagDetails.push(`Changing <select> #${si} to "${targetLabel}" (${targetVal}) produced 0 row/card change`);
            }
            controlFindings.push({ type: 'select', label: targetLabel, value: targetVal, changed });
            await sel.selectOption(curVal, { timeout: 1500 }).catch(() => {});
            await page.waitForTimeout(200);
          } catch {}
        }

        const nonFirstBtns = controlFindings.filter((c) => c.type === 'button');
        if (nonFirstBtns.length >= 2 && nonFirstBtns.every((c) => !c.changed)) {
          flags.push('ALL_CONTROLS_STATIC');
          flagDetails.push(`All ${nonFirstBtns.length} tested buttons produced 0 DOM change`);
        }
      }

      // ── 4. SPECIFIC MULTI-DATE LEDGER TALLY ON BROKER-TOP10 & TOP-GAINERS ──
      if (headerOk && svc.id === 'broker-top10') {
        try {
          // Ensure "2. By Broker Desk" -> "Today's Top 10" -> Broker #58
          const byDeskBtn = page.locator('.services-detail-body button').filter({ hasText: /2\. By Broker Desk/i }).first();
          if (await byDeskBtn.isVisible().catch(() => false)) await byDeskBtn.click({ timeout: 2000 });
          const todayBtn = page.locator('.services-detail-body button').filter({ hasText: /Top 10 Buys & Sells/i }).first();
          if (await todayBtn.isVisible().catch(() => false)) await todayBtn.click({ timeout: 2000 });
          const b58Pill = page.locator('.services-detail-body button').filter({ hasText: /#58 Naasa/i }).first();
          if (await b58Pill.isVisible().catch(() => false)) await b58Pill.click({ timeout: 2000 });
          await page.waitForTimeout(400);
          await waitDetailSettle(page, 2500);

          const txtT0 = await page.locator('.services-detail-body').innerText().catch(() => '');
          const t0Syms = truth.b58T0.slice(0, 3).map((x) => x.sym);
          const t1Syms = truth.b58T1.slice(0, 3).map((x) => x.sym);
          const hasT0 = t0Syms.some((sym) => new RegExp(`\\b${sym}\\b`).test(txtT0));
          if (!hasT0) {
            flags.push('LEDGER_TALLY_MISMATCH');
            flagDetails.push(`Broker #58 T0 (${truth.t0}) missing SQLite leaders ${t0Syms.join(',')}`);
          }

          // Switch to T1 via header date dropdown and verify T1 symbols appear
          if (hasHeaderDatePicker) {
            await headerDateBtn.click({ timeout: 2000 });
            const t1Opt = page.locator('.services-detail-header button').filter({ hasText: truth.t1 }).first();
            if (await t1Opt.isVisible().catch(() => false)) {
              await t1Opt.click({ timeout: 2000 });
              await page.waitForTimeout(1000);
              await waitDetailSettle(page);
              const txtT1 = await page.locator('.services-detail-body').innerText().catch(() => '');
              const hasT1 = t1Syms.some((sym) => new RegExp(`\\b${sym}\\b`).test(txtT1));
              if (!hasT1) {
                flags.push('HISTORICAL_LEDGER_TALLY_MISMATCH');
                flagDetails.push(`Broker #58 switched to ${truth.t1} did NOT display SQLite ${truth.t1} leaders (${t1Syms.join(',')})`);
              }
            }
          }
        } catch {}
      }

      if (headerOk && svc.id === 'top-gainers' && truth.topGainersT0.length > 0) {
        const txt = initSnap.signature || '';
        const topSym = truth.topGainersT0[0].sym;
        let matched = new RegExp(`\\b${topSym}\\b`).test(txt);
        if (!matched) {
          for (const [url, json] of Array.from(state.interceptedResponses.entries()).reverse()) {
            if (url.includes('/today-prices')) {
              const arr = (Array.isArray(json?.data) ? json.data : (Array.isArray(json) ? json : []))
                .filter((x: any) => isPureNepseEquity(x) && Number(x?.percentChange ?? x?.pChange ?? 0) > 0)
                .sort((a: any, b: any) => Number(b?.percentChange ?? b?.pChange ?? 0) - Number(a?.percentChange ?? a?.pChange ?? 0));
              if (arr.length > 0) {
                const liveTopSym = String(arr[0]?.symbol || '').toUpperCase();
                if (liveTopSym && new RegExp(`\\b${liveTopSym}\\b`).test(txt)) {
                  matched = true;
                  break;
                }
              }
            }
          }
        }
        if (!matched) {
          flags.push('LEDGER_TALLY_MISMATCH');
          flagDetails.push(`Top Gainers missing SQLite #1 gainer ${topSym} on ${truth.t0}`);
        }
      }

      const svcApis = apiRequests.slice(reqStartIdx);
      const apiErrors = svcApis.filter((r) => r.status >= 400).map((r) => `${r.status} ${r.url}`);
      const newConsole = state.consoleErrors.slice(consoleStartIdx);
      const newPageErrs = state.pageErrors.slice(pageErrStartIdx);

      if (apiErrors.length > 0) {
        flags.push('API_ERROR');
        flagDetails.push(...apiErrors.slice(0, 5));
      }
      if (newConsole.length > 0) flags.push('CONSOLE_ERROR');
      if (newPageErrs.length > 0) flags.push('PAGE_ERROR');

      const entry = {
        id: svc.id,
        name: svc.name,
        cat: svc.cat,
        textLen: initSnap.textLen,
        dateTest,
        controlsTested,
        controlFindings,
        flags: Array.from(new Set(flags)),
        flagDetails,
        apiErrorsCount: apiErrors.length,
        consoleErrorsCount: newConsole.length,
        pageErrorsCount: newPageErrs.length,
      };
      results.push(entry);

      if (entry.flags.length > 0) {
        console.log(`[FLAG] [${svc.cat}] ${svc.id}: ${entry.flags.join(',')} | ${flagDetails.slice(0, 2).join(' ; ')}`);
      }

      await page.keyboard.press('Escape').catch(() => {});
      await page.evaluate(() => {
        const resetBtn = document.querySelector('.services-detail-header button[title="Reset to Latest Session"]') as HTMLElement | null;
        if (resetBtn) resetBtn.click();
        const backBtn = document.querySelector('.services-back-btn') as HTMLElement | null;
        if (backBtn) backBtn.click();
      });
      await page.waitForSelector('.services-detail-header', { state: 'detached', timeout: 4000 }).catch(() => {});

      if ((svcIdx + 1) % 15 === 0) {
        const outNamePartial = (onlyServices || onlyCategory)
          ? 'audit-reports/services-reactivity-filtered.json'
          : 'audit-reports/services-reactivity-audit.json';
        const partialPath = path.resolve(process.cwd(), outNamePartial);
        fs.mkdirSync(path.dirname(partialPath), { recursive: true });
        const flaggedSoFar = results.filter((r) => r.flags.length > 0);
        const countsSoFar: Record<string, number> = {};
        for (const r of flaggedSoFar) for (const f of r.flags) countsSoFar[f] = (countsSoFar[f] || 0) + 1;
        fs.writeFileSync(partialPath, JSON.stringify({
          auditedAt: new Date().toISOString(),
          inProgress: true,
          groundTruthDates: { t0: truth.t0, t1: truth.t1 },
          totalServices: results.length,
          cleanCount: results.length - flaggedSoFar.length,
          flaggedCount: flaggedSoFar.length,
          flagCounts: countsSoFar,
          flagged: flaggedSoFar,
          all: results,
        }, null, 2), 'utf8');
      }
    }

    const outName = (onlyServices || onlyCategory)
      ? 'audit-reports/services-reactivity-filtered.json'
      : 'audit-reports/services-reactivity-audit.json';
    const outPath = path.resolve(process.cwd(), outName);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });

    const flagged = results.filter((r) => r.flags.length > 0);
    const flagCounts: Record<string, number> = {};
    for (const r of flagged) {
      for (const f of r.flags) flagCounts[f] = (flagCounts[f] || 0) + 1;
    }

    fs.writeFileSync(outPath, JSON.stringify({
      auditedAt: new Date().toISOString(),
      groundTruthDates: { t0: truth.t0, t1: truth.t1 },
      totalServices: results.length,
      cleanCount: results.length - flagged.length,
      flaggedCount: flagged.length,
      flagCounts,
      flagged,
      all: results,
    }, null, 2), 'utf8');

    console.log(`\n[ReactivityAudit] COMPLETE: ${results.length} audited | ${results.length - flagged.length} clean | ${flagged.length} flagged`);
    console.log('[ReactivityAudit] Flag breakdown:', flagCounts);
    expect(results.length).toBeGreaterThan(0);
  });
});
