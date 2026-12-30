import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

test('NavigationContext: unified LIFO stack, loops all handlers, syncs sessionStorage & popstate guard', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/context/NavigationContext.jsx'), 'utf8');

  // Must NOT register duplicate StockDetailModal priority-100 back handler inside NavigationContext
  assert.doesNotMatch(
    src,
    /if\s*\(!selectedStock\)\s*return;\s*const unregister = registerBackHandler/,
    'NavigationContext must not double-register a back handler for StockDetailModal',
  );

  // Must loop through backHandlersRef snapshot so a declined (false) handler falls through
  assert.match(src, /for\s*\(\s*const\s+\w+\s+of\s+handlersSnapshot\s*\)/, 'goBack must iterate all back handlers in priority order');

  // Must track tabHistory as structured entries supporting restoreStock and push history state on tab switch
  assert.match(src, /restoreStock/, 'NavigationContext must support restoring a stock modal on back');
  assert.match(src, /consumeDirectServiceJump/, 'NavigationContext must track direct cross-tab jumps into ServicesHub');
  assert.match(src, /pushHistoryState\(`tab:\$\{tabId\}`\)/, 'setActiveTab must push a browser history entry for WebView swipe-back');
  assert.match(src, /sessionStorage\.setItem\('nepse_active_tab',\s*prevEntry\.tab\)/, 'goBack must persist previous tab in sessionStorage');
  assert.match(src, /ensurePopStateGuard/, 'goBack must guard WebView popstate at root boundary while in-app history remains');
});

test('ServicesHub: serviceHistory stack, directJump return, isVisible gating, and clean hub entry', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/ServicesHub.tsx'), 'utf8');

  assert.match(src, /isVisible\s*=\s*true/, 'ServicesHub must accept isVisible prop');
  assert.match(
    src,
    /useBackHandler\(\(\)\s*=>\s*handleServiceBack\(false\),\s*Boolean\(isVisible\s*&&\s*selectedService\),\s*60\)/,
    'ServicesHub back handler must be gated on isVisible && selectedService',
  );
  assert.match(src, /serviceHistoryRef/, 'ServicesHub must maintain a service-to-service back history stack');
  assert.match(src, /isDirectJumpRef/, 'ServicesHub must distinguish direct cross-tab jumps from hub grid opens');
  assert.match(src, /openServiceFromHub/, 'ServicesHub grid/search opens must reset serviceHistory and directJump');
  assert.match(src, /openStockDetail\(prevEntry\.restoreStock\)/, 'Popping serviceHistory must restore any originating StockDetailModal');
});

test('App, Dashboard, and StockDetailModal wire visibility gating, priority order, and lean restore snapshots', () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
  const dashSrc = fs.readFileSync(path.join(ROOT, 'src/components/Dashboard.jsx'), 'utf8');
  const modalSrc = fs.readFileSync(path.join(ROOT, 'src/components/StockDetailModal.jsx'), 'utf8');

  assert.match(appSrc, /isVisible=\{activeTab === 'services'\}/, 'App must pass isVisible to ServicesHub');

  // App-level overlays must sit strictly above ServicesHub priority 60
  const overlayChecks = [
    ['setShowNotificationCenter', 75],
    ['setSmartAlertModal', 80],
    ['setActiveNewsArticle', 85],
    ['setShowDiagnostics', 72],
    ['setShowCalendarModal', 70],
    ['setShowFontModal', 68],
    ['setShowUserMenu', 66],
  ];
  for (const [setter, minPriority] of overlayChecks) {
    const re = new RegExp(`useBackHandler\\([\\s\\S]{0,120}${setter}[\\s\\S]{0,120},\\s*(\\d+)\\)`);
    const m = appSrc.match(re);
    assert.ok(m, `Expected useBackHandler for ${setter}`);
    assert.ok(Number(m[1]) > 60 && Number(m[1]) >= minPriority, `${setter} back priority ${m[1]} must exceed ServicesHub (60)`);
  }

  assert.match(
    dashSrc,
    /Boolean\(isVisible\s*&&\s*\(isHeroFullscreen/,
    'Dashboard local modal back handler must be gated on isVisible',
  );
  assert.match(
    dashSrc,
    /setActiveTab\('services',\s*\{\s*directServiceJump:\s*true\s*\}\)/,
    'Dashboard direct service buttons must flag directServiceJump',
  );
  assert.match(
    modalSrc,
    /setGlobalActiveTab\('services',\s*\{\s*restoreStock:\s*restoreSnapshot,\s*directServiceJump:\s*true\s*\}\)/,
    'StockDetailModal Quant Strip cross-tab jumps must pass restoreStock and directServiceJump',
  );
  assert.match(
    modalSrc,
    /setGlobalActiveTab\('entry_exit',\s*\{\s*restoreStock:\s*restoreSnapshot\s*\}\)/,
    'StockDetailModal Entry/Exit jump must pass restoreStock',
  );
  assert.match(
    modalSrc,
    /setGlobalActiveTab\('predictor',\s*\{\s*restoreStock:\s*restoreSnapshot\s*\}\)/,
    'StockDetailModal NEPSE Agent jump must pass restoreStock',
  );
});
