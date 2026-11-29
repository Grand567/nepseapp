/**
 * tests/audit/smart-money-causality.spec.ts
 *
 * Focused end-to-end Playwright verification for Batch 1 & Batch 2 fixes:
 *  - Broker #58 / #45 across Pillars (Market, By Broker Desk: Top 10 & Holding Till Now, By Stock)
 *  - Date switching (Latest T0 -> Historical T1 -> Reset back to Latest T0)
 *  - SQLite ledger tally on both T0 and T1
 *  - Snapshot file non-poisoning guard (broker_matrix_latest.json must stay T0 after T1 queries)
 *  - 2-way reset & zero duplicate date pickers across all Smart Money + Stealth + Floorsheet services
 */

import { test, expect, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { setupAuditPage, DB_PATH } from './audit-helpers';

function getSqliteTruth() {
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
    const t1 = dates[1];
    const topByBroker = (bId: number, dt: string) =>
      (db.prepare(`
        SELECT UPPER(symbol) as sym, ROUND(buy_amt - sell_amt) as net_amt
        FROM daily_broker_ledger
        WHERE broker_id = ? AND trade_date = ?
        ORDER BY (buy_amt - sell_amt) DESC
        LIMIT 3
      `).all(bId, dt) as Array<{ sym: string; net_amt: number }>);

    return {
      t0,
      t1,
      b58T0: topByBroker(58, t0),
      b58T1: topByBroker(58, t1),
      b45T1: topByBroker(45, t1),
    };
  } finally {
    db.close();
  }
}

async function waitDetailReady(page: Page) {
  await page.waitForSelector('.services-detail-header', { timeout: 10_000 });
  await page.waitForFunction(() => {
    const body = document.querySelector('.services-detail-body') as HTMLElement | null;
    if (!body) return false;
    const txt = (body.innerText || '').trim();
    if (txt.length < 40) return false;
    if (body.querySelector('.loading-shimmer-bar, .animate-spin, .skeleton')) return false;
    if (/(Aggregating Real-Time|Scanning 32-day broker|Calculating \d+D|Constructing Broker Heatmap|Syncing Tape\.\.\.|Fetching real dividend)/i.test(txt)) return false;
    if (/^(Loading )/i.test(txt)) return false;
    return true;
  }, { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(350);
}

async function getBodyRowsSignature(page: Page): Promise<string> {
  return await page.evaluate(() => {
    const body = document.querySelector('.services-detail-body') as HTMLElement | null;
    if (!body) return '';
    const rows = Array.from(body.querySelectorAll('tbody tr, .svc-row'))
      .slice(0, 8)
      .map((tr) => (tr.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120));
    if (rows.length > 0) return rows.join(' || ');
    return Array.from(body.querySelectorAll('.rounded-xl, .rounded-2xl'))
      .slice(0, 8)
      .map((c) => (c.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120))
      .join(' || ');
  });
}

test.describe('Batch 1 & Batch 2 Smart Money Causality & Ledger Reconciliation', () => {
  test('Verifies Broker Dominance multi-pillar/broker/date causality, reset, and cache non-poisoning', async ({ page }) => {
    test.setTimeout(240_000);
    const truth = getSqliteTruth();
    const state = await setupAuditPage(page);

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

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof (window as any).__setActiveTab === 'function', { timeout: 60_000 });
    await page.evaluate(() => (window as any).__setActiveTab('services'));
    await page.waitForFunction(() => document.body.innerText.includes('Flagship Analytical Suites'), { timeout: 60_000 });

    // 1. Deep multi-pillar, multi-broker, multi-date check on broker-dominance
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'broker-dominance' } })));
    await waitDetailReady(page);

    // No duplicate "Latest Session" dropdown inside body
    const dupInnerCount = await page.locator('.services-detail-body button[title*="Latest Session"], .services-detail-body button[title*="Filtered to session"]').count();
    expect(dupInnerCount, 'broker-dominance must not render duplicate SessionDateDropdown inside body when hub controls date').toBe(0);

    // Switch to Pillar 2 -> Broker #58 -> Today's Top 10
    await page.locator('.services-detail-body button').filter({ hasText: /2\. By Broker Desk/i }).first().click();
    await page.locator('.services-detail-body button').filter({ hasText: /Top 10 Buys & Sells/i }).first().click();
    await page.locator('.services-detail-body button').filter({ hasText: /#58 Naasa/i }).first().click();
    await page.waitForTimeout(600);
    await waitDetailReady(page);

    const b58T0Text = await page.locator('.services-detail-body').innerText();
    expect(b58T0Text).toMatch(new RegExp(`\\b${truth.b58T0[0].sym}\\b`));

    // Switch Hub Header date to T1
    const headerDateBtn = page.locator('.services-detail-header button[title*="Latest Session"], .services-detail-header button[title*="Filtered to session"]').first();
    await headerDateBtn.click();
    await page.locator('.services-detail-header button').filter({ hasText: truth.t1 }).first().click();
    await page.waitForTimeout(900);
    await waitDetailReady(page);

    const b58T1Text = await page.locator('.services-detail-body').innerText();
    expect(b58T1Text).toMatch(new RegExp(`\\b${truth.b58T1[0].sym}\\b`));

    // Switch broker pill from #58 to #45 while staying on T1 -> rows MUST change & show Broker #45 T1 leader
    await page.locator('.services-detail-body button').filter({ hasText: /#45 Imperial/i }).first().click();
    await page.waitForTimeout(500);
    const b45T1Text = await page.locator('.services-detail-body').innerText();
    expect(b45T1Text).not.toEqual(b58T1Text);
    expect(b45T1Text).toMatch(new RegExp(`\\b${truth.b45T1[0].sym}\\b`));

    // Switch sub-tab to "Top 10 Stocks Held" -> switch back to #58 -> verify holds change when switching #58 vs #45 on T1
    await page.locator('.services-detail-body button').filter({ hasText: /Top 10 Stocks Held/i }).first().click();
    await page.waitForTimeout(900);
    const b45HoldT1 = await page.locator('.services-detail-body').innerText();
    await page.locator('.services-detail-body button').filter({ hasText: /#58 Naasa/i }).first().click();
    await page.waitForTimeout(900);
    const b58HoldT1 = await page.locator('.services-detail-body').innerText();
    expect(b58HoldT1).not.toEqual(b45HoldT1);
    expect(b58HoldT1).toContain(truth.t1);
    expect(b58HoldT1).toMatch(/\bGHL\b/);

    // Reset Hub Header back to Latest (T0) -> switch to Top 10 Buys & Sells -> MUST show T0 CITY (not stuck on T1 MEN!)
    await page.locator('.services-detail-header button[title="Reset to Latest Session"]').first().click();
    await page.waitForTimeout(900);
    await waitDetailReady(page);
    await page.locator('.services-detail-body button').filter({ hasText: /Top 10 Buys & Sells/i }).first().click();
    await page.waitForTimeout(500);
    const b58ResetText = await page.locator('.services-detail-body').innerText();
    expect(b58ResetText).toMatch(new RegExp(`\\b${truth.b58T0[0].sym}\\b`));

    // 2. Verify broker_matrix_latest.json on disk WAS NOT POISONED to T1 after viewing T1!
    for (const rel of ['src/data/broker_matrix_latest.json', 'proxy/data/broker_matrix_latest.json']) {
      const parsedSnap = JSON.parse(fs.readFileSync(path.join(process.cwd(), rel), 'utf8'));
      expect(parsedSnap?.businessDate, `${rel} must remain ${truth.t0} after T1 queries`).toBe(truth.t0);
    }

    // Back out of broker-dominance
    await page.locator('.services-back-btn').click();
    await page.waitForSelector('.services-detail-header', { state: 'detached' });

    // 3. Date Reactivity & Reset check across all affected historical services
    const targetIds = [
      'broker-smart-flow',
      'whale-daily-archive',
      'broker-analysis',
      'broker-top10',
      'distribution-leaders',
      'broker-heatmap',
      'broker-favourites',
      'broker-flow',
      'stealth-accumulation-tracker',
      'floor-sheet',
      'sector-heatmap',
    ];

    for (const sid of targetIds) {
      const tStart = Date.now();
      console.log(`[Causality] -> opening ${sid}`);
      await page.evaluate((id) => window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: id } })), sid);
      await waitDetailReady(page);

      const sigT0 = await getBodyRowsSignature(page);
      const hBtn = page.locator('.services-detail-header button[title*="Latest Session"], .services-detail-header button[title*="Filtered to session"]').first();
      await hBtn.click();
      const t1Opt = page.locator('.services-detail-header button').filter({ hasText: truth.t1 }).first();
      await t1Opt.click();
      await page.waitForTimeout(1000);
      await waitDetailReady(page);
      const sigT1 = await getBodyRowsSignature(page);

      // Reset to Latest
      const resetX = page.locator('.services-detail-header button[title="Reset to Latest Session"]').first();
      if (await resetX.isVisible().catch(() => false)) {
        await resetX.click();
        await page.waitForTimeout(1000);
        await waitDetailReady(page);
      }
      const sigReset = await getBodyRowsSignature(page);
      console.log(`[Causality] <- ${sid} (${Date.now() - tStart}ms) T0=${sigT0.length} T1=${sigT1.length} Reset=${sigReset.length}`);

      expect(sigT1, `${sid} should render content on ${truth.t1}`).not.toBe('');
      expect(sigReset, `${sid} Reset to Latest should restore T0 rows and not stay stuck on T1`).not.toBe('');
      expect(sigT1, `${sid} MUST change table/card rows when switching from Latest (${truth.t0}) to ${truth.t1}`).not.toEqual(sigT0);
      expect(sigReset, `${sid} stayed stuck on T1 after resetting to Latest!`).not.toBe(sigT1);

      // Close back
      await page.locator('.services-back-btn').click();
      await page.waitForSelector('.services-detail-header', { state: 'detached' });
    }

    expect(state.pageErrors.length, `Page errors detected: ${state.pageErrors.join(' | ')}`).toBe(0);
  });
});
