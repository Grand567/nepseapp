# Requirements: Fix Live Quote Change Flicker & Stale Previous-Session Change

## 1. As Is
1. In `proxy/server.mjs`:
   - `warmMarketCache` (lines 17701-17729) writes `market-live-fast` and `today-prices` caches without `change`, `pointChange`, `pChange`, or `percentageChange`, and unconditionally overwrites `businessDate` with today's NPT date (`status.dateIso || getNptDateIso()`), even when upstream data or fallback data is from a prior session (e.g. `2026-12-08` shown on `2026-12-09`).
   - `buildSingleStockPriceResponse` (lines 10974-11005) reads `stock.pChange ?? stock.percentageChange ?? 0` and `stock.change ?? stock.pointChange ?? 0`, returning `pointChange: 0, percentageChange: 0` when `warmMarketCache` populated the cache.
   - `/api/securities/:symbol/price` historical fallback (lines 11072-11095) requests only 1 candle and hardcodes `percentageChange: 0, pointChange: 0`.
   - `/api/market/live` (lines 10810-10845) overwrites `businessDate: getNptDateIso()` on `fetchInternalMeroMarketSummary()` results even when `fetchInternalMeroMarketSummary()` fell back to `getFallbackTodayPrices()` (SQLite prior session) or returned stale prior-session data.
   - `proxy/nepseClientManager.mjs` (`getLiveOrClosingMarket`, lines 774-891) does not validate `businessDate` against today's NPT date during live hours and does not normalize Tier 3 `rumess.getTodaysPriceVolumeHistory()` rows.
2. In `proxy/utils/todayDataEngine.mjs`:
   - `ingestLiveMarketDepth` (lines 863-875) drops `previousClose`, `openPrice`, `highPrice`, `lowPrice`, and `volume` when calling `upsertTickEntry`.
   - `ingestLiveFloorsheetContracts` (lines 877-911) calls `upsertTickEntry` with `ltp` and no `prev_close`.
   - When `prevTick.quote?.prev_close` is not yet seeded, `upsertTickEntry` defaults `prevClose = ltp` and emits an SSE `tick` with `prev_close: ltp, point_change: 0, p_change: 0`.
3. In `src/components/StockDetailModal.jsx` and `src/utils/liveData.js`:
   - `StockDetailModal` `sseQuote` effect (lines 1729-1754) overwrites `previousClose`, `change`, and `pChange` with `ltp` and `0` whenever a depth/floorsheet SSE tick arrives with `prev_close === ltp` and `point_change === 0`, and fails its dedup check when `total_volume === 0`.
   - Polling (`fetchLiveStockQuote` every 2.5s) and SSE ticks race within milliseconds, flipping the displayed change badge between `0.00 (0.00%)` and `+20 (+1.51%)` (or prior-session change) across all stocks.
   - `StockDetailModal` `d` memo (lines 2026-2062) only recomputes `liveChange` if `liveChange === 0`, allowing mismatched `change` and `ltp - prevClose`.
   - `StockDetailModal` header badge (lines 4039-4053) marks stale prior-session quotes as `LIVE • <todayDate>`.
   - `fetchLiveStockQuote` in `src/utils/liveData.js` mutates `MEM_STOCKS` without syncing `prevClose` or guarding against `0` change when `ltp !== previousClose`.

## 2. To Be
1. All live stock quotes across backend caches, `/api/market/live`, `/api/today-prices`, `/api/securities/:symbol/price`, SSE tick streams, `MEM_STOCKS`, and `StockDetailModal` must maintain deterministic consistency: `change === +(ltp - prevClose).toFixed(2)` and `pChange === +(((ltp - prevClose) / prevClose) * 100).toFixed(2)` whenever `ltp > 0` and `prevClose > 0`.
2. Partial tick updates (L2 market depth and floorsheet contract streams) must preserve existing `prev_close` (or accept `previousClose`) and must never emit or overwrite `prev_close` with `ltp` (`0` change) when `prev_close` is absent.
3. Stale prior-session snapshots (`businessDate < todayIso` or SQLite fallback) must never be stamped with today's date (`todayIso`) or labeled `LIVE • <todayDate>` during an active trading session; untraded-today rows in a mixed live feed must roll `prevClose = yesterdayClose`, `change = 0`, `pChange = 0`, `volume = 0`, `turnover = 0`, `trades = 0`.
4. `StockDetailModal` and `liveData.js` must reconcile SSE ticks, polled quotes, and `allStocks` cleanly so the change badge never flickers between `0` and a non-zero change.

## 3. Requirements
- **REQ-1 (Backend Quote & Cache Consistency):** `warmMarketCache`, `/api/market/live`, `/api/today-prices`, `buildSingleStockPriceResponse`, `/api/securities/:symbol/price`, and `nepseClientManager` must always compute and preserve `prevClose`, `change`/`pointChange`, and `pChange`/`percentageChange` consistently from `ltp` and `prevClose`.
- **REQ-2 (Stale Session & Untraded-Today Guard):** Backend endpoints and `attemptLiveMarket` must not stamp `todayIso` onto prior-session fallback rows (`businessDate < todayIso` or `source === 'drabyashree_ledger_db'`). When a live trading feed has individual untraded-today rows (`businessDate < todayIso`), normalize them to today's untraded state (`prevClose = ltp`, `change = 0`, `pChange = 0`, `volume = 0`, `turnover = 0`, `trades = 0`).
- **REQ-3 (SSE Tick Engine Preservation):** `todayDataEngine.mjs` (`upsertTickEntry`, `ingestLiveMarketDepth`, `ingestLiveFloorsheetContracts`) must accept `previousClose` and preserve prior `prev_close`, `open`, `high`, `low`, `volume`, and `turnover`, flagging `has_prev_close` accurately instead of synthesizing `prev_close = ltp` and `point_change = 0`.
- **REQ-4 (Frontend SSE/Poll Reconciliation & Badge Truth):** `mergeSseQuoteTick` and `reconcileDisplayQuote` must prevent depth/floorsheet SSE ticks without `prev_close` from clobbering valid `previousClose`/`change`/`pChange`, prevent `total_volume === 0` ticks from clobbering positive volume, enforce `change = ltp - prevClose`, and prevent stale prior-session data from showing `LIVE • <todayDate>`.

## 4. Acceptance Criteria
- **AC-1:** `buildSingleStockPriceResponse` returns accurate `pointChange` and `percentageChange` even when the cached stock object omits `change`/`pChange` (as in `warmMarketCache`).
- **AC-2:** `reconcileLiveQuoteRow` and `isStaleMarketSnapshot` detect stale prior-session feeds (`businessDate < todayIso`) and normalize untraded-today rows to `change = 0, prevClose = ltp` without carrying yesterday's `+20` into today.
- **AC-3:** `ingestLiveMarketDepth` and `ingestLiveFloorsheetContracts` preserve/forward `prev_close` and never overwrite an established `prev_close` with `ltp` (`0` change); ticks without a real `prev_close` carry `has_prev_close: false`.
- **AC-4:** `mergeSseQuoteTick` ignores missing/synthetic `prev_close` (`has_prev_close === false` or `prev_close === ltp && point_change === 0` when an authentic `previousClose !== ltp` exists) and preserves `volume`/`turnover`/`trades` when SSE tick has `0`.
- **AC-5:** `reconcileDisplayQuote` guarantees `change` and `pChange` match `ltp - prevClose` and flags `isStaleSession` when `businessDate < activeSessionDate`.
- **AC-6:** All existing and new unit tests pass, and `npm run build` / `npm run audit:static` succeed.

## 5. Testing Plan
- Write failing unit tests in `tests/liveQuoteChangeStability.test.mjs` covering:
  1. `proxy/utils/liveSyncGuard.mjs`: `reconcileLiveQuoteRow` & `isStaleMarketSnapshot` (warmMarketCache omission case, stale `2026-12-08` snapshot on `2026-12-09`, untraded-today stock normalization).
  2. `proxy/utils/todayDataEngine.mjs`: `ingestLiveMarketDepth` forwarding `previousClose` and not clobbering `prev_close` with `ltp` when cold (`has_prev_close: false`) or already seeded.
  3. `src/utils/quoteReconciler.js`: `mergeSseQuoteTick` and `reconcileDisplayQuote` preventing `0` vs `20` flicker across SSE/poll races and stale date detection.
  4. `proxy/server.mjs` & `src/components/StockDetailModal.jsx` & `src/utils/liveData.js` integration invariants.

## 6. Implementation Plan
1. Add `tests/liveQuoteChangeStability.test.mjs` and confirm initial RED failure.
2. Update `proxy/utils/liveSyncGuard.mjs` with `reconcileLiveQuoteRow` and `isStaleMarketSnapshot`.
3. Update `proxy/utils/todayDataEngine.mjs` to forward/preserve `prev_close` and mark `has_prev_close`.
4. Update `proxy/nepseClientManager.mjs` and `proxy/server.mjs` (`warmMarketCache`, `buildSingleStockPriceResponse`, `/api/securities/:symbol/price`, `/api/market/live`, `/api/today-prices`, `fetchInternalMeroMarketSummary`).
5. Create `src/utils/quoteReconciler.js` and wire it into `src/utils/liveData.js` and `src/components/StockDetailModal.jsx`.
6. Run unit tests, build, and static audit to verify GREEN.
