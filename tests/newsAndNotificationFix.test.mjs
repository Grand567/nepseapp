// tests/newsAndNotificationFix.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('TDD 1: Notification click routing opens news for news-URL alerts & avoids dead radar tab', async (t) => {
  await t.test('App.jsx does not route to non-existent "radar" tab and routes news URL alerts to InAppNewsReaderModal', () => {
    const appSrc = read('src/App.jsx');
    assert.ok(
      !appSrc.includes("setActiveTab('radar')"),
      'App.jsx must not call setActiveTab("radar") because "radar" is not a valid tab in App.jsx'
    );

    const routeBlockStart = appSrc.indexOf('const routeNotificationClick = useCallback');
    const routeBlockEnd = appSrc.indexOf('useEffect(() => {\n    if (user !== undefined', routeBlockStart);
    const routeBlock = appSrc.slice(routeBlockStart, routeBlockEnd > routeBlockStart ? routeBlockEnd : routeBlockStart + 6500);

    // Must detect news URLs (e.g. DIVIDEND_ALERT / RIGHT_SHARE_ALERT with merolagani/nepalipaisa/arthakendra URL)
    assert.match(
      routeBlock,
      /hasNewsUrl/,
      'routeNotificationClick must inspect item.url for news URLs before falling through to stock/radar'
    );

    // SmartAlertBanner onOpenCard must route through routeNotificationClick (not force InstitutionalAlertCardModal for news)
    const bannerIdx = appSrc.indexOf('<SmartAlertBanner');
    const bannerEnd = appSrc.indexOf('/>', bannerIdx);
    const bannerUsage = appSrc.slice(bannerIdx, bannerEnd > bannerIdx ? bannerEnd + 2 : bannerIdx + 800);
    assert.match(
      bannerUsage,
      /routeNotificationClick/,
      'SmartAlertBanner onOpenCard must route notifications through routeNotificationClick'
    );
  });

  await t.test('SmartAlertBanner.jsx handles news/IPO alerts cleanly without mislabeling them Institutional Entry', () => {
    const bannerSrc = read('src/components/SmartAlertBanner.jsx');
    assert.match(
      bannerSrc,
      /OPEN_NEWS|NEWS_ALERT|IPO_ALERT|Market News/i,
      'SmartAlertBanner must recognize news/IPO alerts with an appropriate badge'
    );
    assert.ok(
      !bannerSrc.includes('z-50 w-['),
      'SmartAlertBanner must use z-index above .header-bar (z-90) so header never intercepts banner clicks'
    );
  });

  await t.test('pushNotificationService.js attaches onclick to browser Notification and preserves OPEN_NEWS when news URL is present', async () => {
    const pushSrc = read('src/utils/pushNotificationService.js');
    assert.match(
      pushSrc,
      /new Notification\([\s\S]*?\.onclick\s*=/,
      'Browser Notification fallback must attach an onclick handler that focuses window and dispatches dravyashree_notification_clicked'
    );

    global.window = {
      dispatchEvent: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      location: { hostname: 'localhost' }
    };
    global.document = {
      addEventListener: () => {},
      removeEventListener: () => {},
      visibilityState: 'visible'
    };
    global.localStorage = {
      _s: {},
      getItem(k) { return this._s[k] || null; },
      setItem(k, v) { this._s[k] = String(v); },
      removeItem(k) { delete this._s[k]; }
    };

    const { normalizeNotificationItem } = await import('../src/utils/pushNotificationService.js');
    const divNews = normalizeNotificationItem({
      id: 'news_133267',
      type: 'DIVIDEND_ALERT',
      symbol: 'NEPSE',
      title: 'NEPSE Dividend Announcement',
      body: 'Himalayan Distillery Dividend',
      url: 'https://merolagani.com/NewsDetail.aspx?newsID=133267',
      created_at: new Date().toISOString()
    });
    assert.equal(divNews.action, 'OPEN_NEWS', 'Corporate news notification with external article URL must normalize action to OPEN_NEWS');
  });

  await t.test('DravyashreeAlertWorker.java preserves OPEN_NEWS when corporate news alert carries an external URL', () => {
    const workerSrc = read('android/app/src/main/java/com/smartwealth/nepse/DravyashreeAlertWorker.java');
    assert.match(
      workerSrc,
      /hasNewsUrl|url\.startsWith\("http"\)/i,
      'DravyashreeAlertWorker must preserve OPEN_NEWS when corporate alert has a news article URL'
    );
  });
});

test('TDD 2: NewsService, servicesApi, newsImpactScorer, and proxy /api/news/nepse reliability', async (t) => {
  await t.test('NewsService does not kill fetchMarketNews at 4500ms', () => {
    const svcSrc = read('src/components/services.tsx');
    const start = svcSrc.indexOf('export function NewsService()');
    const end = svcSrc.indexOf('export function SectorHeatmap', start);
    const block = svcSrc.slice(start, end > start ? end : start + 4000);
    assert.ok(
      !block.includes('setTimeout(() => resolve([]), 4500)'),
      'NewsService must not abort fetchMarketNews after 4500ms before backend/fallback completes'
    );
  });

  await t.test('StockReportsAnnouncementsCard gives fetchMarketNews >= 14000ms before timing out', () => {
    const cardSrc = read('src/components/StockReportsAnnouncementsCard.jsx');
    const newsFnStart = cardSrc.indexOf('const loadNewsAndAlerts');
    const newsFnBlock = cardSrc.slice(newsFnStart, newsFnStart + 600);
    assert.ok(
      newsFnBlock.includes('15000') && !newsFnBlock.includes('8000'),
      'StockReportsAnnouncementsCard newsTimeout must allow enough time (>=14s) for primary + fallback news fetch'
    );
  });

  await t.test('deduplicateNews preserves pre-populated otherSources on multi-portal articles', async () => {
    const { deduplicateNews } = await import('../src/utils/newsImpactScorer.js');
    const input = [
      {
        id: 'n1',
        title: 'Himalayan Distillery Declares 25 Percent Dividend for Shareholders',
        source: 'ShareSansar',
        url: 'https://www.sharesansar.com/newsdetail/1',
        otherSources: [
          { source: 'Nepali Paisa', url: 'https://www.nepalipaisa.com/news-detail/1', title: 'HDL Dividend' }
        ]
      }
    ];
    const out = deduplicateNews(input, 'all');
    assert.equal(out.length, 1);
    assert.equal(out[0].otherSources.length, 1, 'deduplicateNews must preserve pre-existing otherSources from backend');
  });

  await t.test('proxy/server.mjs bounds each news portal scraper with a timeout, fixes Clickmandu RSS timeout, and provides stale fallback', () => {
    const srvSrc = read('proxy/server.mjs');
    const newsStart = srvSrc.indexOf('async function fetchClickmanduNews()');
    const newsEnd = srvSrc.indexOf("app.get(['/api/news/read'", newsStart);
    const newsBlock = srvSrc.slice(newsStart, newsEnd);

    assert.ok(
      !newsBlock.includes("rssParser.parseURL('https://clickmandu.com/feed')"),
      'fetchClickmanduNews must use bounded axios.get + rssParser.parseString instead of unbounded rssParser.parseURL'
    );
    assert.match(
      newsBlock,
      /withScraperTimeout|Promise\.race/,
      '/api/news/nepse must bound each portal scraper with a timeout so one stalled portal cannot hang the endpoint'
    );
    assert.match(
      newsBlock,
      /lastKnownNepseNews|news-nepse-stale/,
      '/api/news/nepse must keep a stale last-known-good news cache fallback'
    );
  });

  await t.test('proxy/smartAlertEngine.mjs & proxy/workers.mjs warm the news-nepse cache from background polling', () => {
    const engineSrc = read('proxy/smartAlertEngine.mjs');
    const workersSrc = read('proxy/workers.mjs');
    assert.match(
      engineSrc + '\n' + workersSrc,
      /onNewsScraped|setNepseNewsCache/,
      'Background news poller must warm the /api/news/nepse cache so cold requests do not wait on 10 scrapers'
    );
  });
});
