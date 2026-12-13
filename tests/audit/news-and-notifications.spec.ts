import { test, expect } from '@playwright/test';
import { setupAuditPage } from './audit-helpers';

const MOCK_NEWS = [
  {
    id: 'ss-1',
    title: 'Himalayan Distillery Declares 25% Dividend for Fiscal Year',
    source: 'ShareSansar',
    url: 'https://www.sharesansar.com/newsdetail/hdl-dividend',
    pubDate: 'Today',
    summary: 'HDL board proposed 20% bonus and 5% cash dividend.'
  },
  {
    id: 'ml-1',
    title: 'NEPSE Gains 12 Points Amid Banking Sector Buying',
    source: 'MeroLagani',
    url: 'https://merolagani.com/NewsDetail.aspx?newsID=133267',
    pubDate: 'Today',
    summary: 'Commercial banks led turnover across NEPSE.'
  },
  {
    id: 'np-1',
    title: 'NRB Liquidity Update Boosts Hydropower Sentiment',
    source: 'Nepali Paisa',
    url: 'https://www.nepalipaisa.com/news-detail/97276',
    pubDate: 'Today',
    summary: 'Interbank rates ease further this week.'
  },
  {
    id: 'cm-1',
    title: 'Clickmandu Report: Capital Market Reforms Accelerating',
    source: 'Clickmandu',
    url: 'https://clickmandu.com/news/reforms',
    pubDate: 'Today',
    summary: 'SEBON speeds up regulatory approvals.'
  },
  {
    id: 'kd-1',
    title: 'Karobar Daily: Insurance Companies Expand Investment Portfolio',
    source: 'Karobar Daily',
    url: 'https://www.karobardaily.com/news/insurance',
    pubDate: 'Today',
    summary: 'Life insurers allocate more funds to equities.'
  },
  {
    id: 'bz-1',
    title: 'Bizshala Analysis: Cement Stocks Show Margin Recovery',
    source: 'Bizshala',
    url: 'https://bizshala.com/article/cement-recovery',
    pubDate: 'Today',
    summary: 'Lower coal costs improve quarterly earnings.'
  },
  {
    id: 'bn-1',
    title: 'BikashNews: Development Banks Report Strong Deposit Growth',
    source: 'BikashNews',
    url: 'https://bikashnews.com/story/dev-banks',
    pubDate: 'Today',
    summary: 'CD ratios remain comfortably below NRB limit.'
  },
  {
    id: 'ak-1',
    title: 'ArthaKendra: Right Share Guidelines Updated by Regulator',
    source: 'ArthaKendra',
    url: 'https://arthakendra.com/news/5542',
    pubDate: 'Today',
    summary: 'Microfinance and hydro companies qualify under new rules.'
  },
  {
    id: 'as-1',
    title: 'Artha Sarokar: Retail Investors Return to Mid-Cap Scrips',
    source: 'Artha Sarokar',
    url: 'https://arthasarokar.com/2026/12/retail-return',
    pubDate: 'Today',
    summary: 'Mid-cap turnover rises 18% week-over-week.'
  },
  {
    id: 'ml-2',
    title: 'MeroLagani Announcements: CBBL Book Closure Notice',
    source: 'MeroLagani Announcements',
    url: 'https://merolagani.com/AnnouncementDetail.aspx?id=68743',
    pubDate: 'Today',
    summary: 'Chhimek Laghubitta sets AGM and book closure date.'
  }
];

const MOCK_NOTIFICATIONS = [
  {
    id: 'news_133267',
    type: 'DIVIDEND_ALERT',
    category: 'pro',
    title: '💰 NEPSE Dividend Announcement',
    body: 'हिमालयन डिष्टिलरीको लाभांश घोषणा, साधारण सभा कहिले?',
    symbol: 'NEPSE',
    url: 'https://merolagani.com/NewsDetail.aspx?newsID=133267',
    source: 'Artha Kendra, Nepali Paisa, MeroLagani',
    action: 'OPEN_RADAR',
    triggeredAt: new Date().toISOString(),
    created_at: new Date().toISOString(),
    created_at_ms: Date.now(),
    timestamp: new Date().toISOString()
  }
];

test.describe('News Portals & Notification Click Verification', () => {
  test('Services News sub-tab renders all portals and notification clicks open InAppNewsReaderModal', async ({ page }) => {
    const state = await setupAuditPage(page);

    await page.route('**/api/news/nepse*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, count: MOCK_NEWS.length, data: MOCK_NEWS })
      });
    });

    await page.route('**/api/news/read*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            title: 'हिमालयन डिष्टिलरीको लाभांश घोषणा, साधारण सभा कहिले?',
            date: 'Dec 07, 2026',
            source: 'MeroLagani',
            url: 'https://merolagani.com/NewsDetail.aspx?newsID=133267',
            paragraphs: ['Himalayan Distillery Limited declared 25% dividend for shareholders.']
          }
        })
      });
    });

    await page.route('**/api/notifications*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, count: MOCK_NOTIFICATIONS.length, total: MOCK_NOTIFICATIONS.length, data: MOCK_NOTIFICATIONS })
      });
    });

    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof (window as any).__setActiveTab === 'function', { timeout: 60000 });

    // 1. Open Services -> News sub-tab and verify all portals render news
    await page.evaluate(() => {
      localStorage.setItem('open_service_id', 'news');
      (window as any).__setActiveTab('services');
      window.dispatchEvent(new CustomEvent('open_service', { detail: { serviceId: 'news' } }));
    });

    await expect(page.getByText('Nepali Economic & Financial News Feed')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Himalayan Distillery Declares 25% Dividend for Fiscal Year').first()).toBeVisible({ timeout: 15000 });

    for (const portal of ['ShareSansar', 'MeroLagani', 'Nepali Paisa', 'Clickmandu', 'Karobar Daily', 'Bizshala', 'BikashNews', 'Artha Kendra', 'Artha Sarokar']) {
      await expect(page.getByRole('button', { name: new RegExp(portal, 'i') }).first()).toBeVisible();
    }

    // Filter to BikashNews portal and verify its story renders
    await page.getByRole('button', { name: /BikashNews/i }).first().click();
    await expect(page.getByText('BikashNews: Development Banks Report Strong Deposit Growth').first()).toBeVisible();

    // Click article to verify InAppNewsReaderModal opens
    await page.getByText('BikashNews: Development Banks Report Strong Deposit Growth').first().click();
    await expect(page.getByText('Dravyashree In-App News Reader')).toBeVisible();
    await page.getByRole('button', { name: 'बन्द गर्नुहोस् (Back)' }).click();

    // 2. Open Notification Center Drawer and click the DIVIDEND_ALERT (symbol: 'NEPSE', action: 'OPEN_RADAR', with news URL)
    await page.locator('#btn-smart-alerts').click();
    await expect(page.getByText('Live Alerts & Feed')).toBeVisible();
    await page.getByText('हिमालयन डिष्टिलरीको लाभांश घोषणा, साधारण सभा कहिले?').click();

    await expect(page.getByText('Dravyashree In-App News Reader')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Himalayan Distillery Limited declared 25% dividend for shareholders.')).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: 'बन्द गर्नुहोस् (Back)' }).click();

    // 3. Trigger SmartAlertBanner popup for a news notification with a symbol and click it
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('dravyashree_smart_alert_received', {
        detail: {
          id: 'news_cbbl_banner',
          type: 'DIVIDEND_ALERT',
          category: 'pro',
          symbol: 'CBBL',
          title: '💰 CBBL Dividend / Bonus Announced',
          body: 'Chhimek Laghubitta announces 11.96% bonus shares.',
          url: 'https://merolagani.com/NewsDetail.aspx?newsID=133267',
          source: 'MeroLagani',
          action: 'OPEN_STOCK'
        }
      }));
    });

    await expect(page.getByText('💰 Dividend News')).toBeVisible();
    await page.getByText('Chhimek Laghubitta announces 11.96% bonus shares.').click();
    await expect(page.getByText('Dravyashree In-App News Reader')).toBeVisible({ timeout: 10000 });

    expect(state.pageErrors, `Page errors detected: ${state.pageErrors.join(', ')}`).toEqual([]);
  });
});
