import { test, expect } from '@playwright/test';
import { setupAuditPage } from './audit-helpers';

const API_BASE = 'http://127.0.0.1:5000';

test.describe('Strategy Remediation & H8 Paper-Only Track UI Audit', () => {
  test('Backend H8 Paper-Track API returns valid schema and zero NaN/undefined', async ({ request }) => {
    const resp = await request.get(`${API_BASE}/api/paper-trading/h8-track`);
    expect(resp.status()).toBe(200);
    const body = await resp.json();
    expect(body.success).toBe(true);
    expect(body.data.paperTradeOnly).toBe(true);
    expect(body.data.h8.rules.tpPct).toBe(8);
    expect(body.data.h3.rules.tpPct).toBe(6);
    expect(JSON.stringify(body)).not.toMatch(/\bNaN\b|\bundefined\b/);
  });

  test('Services Hub label update and Paper Trading H8 Paper-Only Track render with zero errors', async ({ page }) => {
    const audit = await setupAuditPage(page);

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);

    // 1. Open Services Hub tab and verify updated Alpha Sniper label (no stale Triple-Track label)
    const servicesBtn = page.getByRole('button', { name: /Services/i }).first();
    if (await servicesBtn.isVisible().catch(() => false)) {
      await servicesBtn.click();
      await page.waitForTimeout(1000);
      const hubText = await page.locator('body').innerText();
      expect(hubText).not.toContain('Triple-Track Alpha Sniper');
      expect(hubText).not.toContain('81.3%');
      expect(hubText).not.toContain('93.3%');
    }

    // 2. Open Paper Trading Journal -> click H8 Paper-Only Track tab
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'paper-trading-journal' } }));
    });
    const h8Tab = page.getByRole('button', { name: /H8 Paper-Only Track/i });
    await expect(h8Tab).toBeVisible({ timeout: 20_000 });
    await h8Tab.click();

    await expect(page.getByText(/PAPER-TRADE ONLY — H8 Grand Hybrid Forward Validation/i)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/H8 Grand Hybrid \(Paper-Trade Only\)/i)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/H3 Reference \(Dots #8 \+ Churn <35%\)/i)).toBeVisible({ timeout: 15_000 });

    const journalText = await page.locator('body').innerText();
    expect(journalText).not.toMatch(/\bNaN\b|\bundefined\b/);
    expect(audit.pageErrors, `Uncaught page errors: ${audit.pageErrors.join(' | ')}`).toEqual([]);
  });
});
