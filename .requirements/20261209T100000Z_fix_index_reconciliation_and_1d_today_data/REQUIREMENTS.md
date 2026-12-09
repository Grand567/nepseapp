# Requirements: Fix NEPSE Index Reconciliation / Post-Close Freeze & Serve Today's Real 1D Data On-Demand

> Note: Serena and Lad MCP tools are not configured in this environment (`context7` and `playwright` only); continuing with strict local TDD verification.

## 1. As Is
1. **NEPSE Index drift & wrong change (`+0.74 pts / +0.03%`):**
   - In `src/utils/liveData.js` (`tryIntradayTicks` & `fetchMarketIndices`), `tryIntradayTicks()` falls back to `first?.open` (`2598.09`) as `prevClose` when `DEFAULT_OFFICIAL_INDICES.nepse.prevClose` is `0`. Even when an authoritative live/closing candidate for `todayIso` succeeds, `fetchMarketIndices()` overwrites `indicesData.nepse.value` with `intradayFeed.nepse.value`.
   - In `proxy/utils/indexFreshness.mjs` (`isStaleMiddayIndexSnapshot`), any snapshot marked `isClosing: true` returns `false` (fresh) even if captured at `15:00–15:04 NPT` before NEPSE settles its official closing index around `15:05 NPT`, and `isIntradayFallback: true` snapshots are not invalidated post-close.
   - In `proxy/server.mjs`, Render NOTS index timeouts (`2.2s`), NepaliPaisa date parsing (`asOfDate` only), and Fallback 1.5 `prevClose` fallback (`LAST_GOOD_INDICES.nepse.prevClose` instead of prior day's `value`) compound stale/misanchored index numbers.
2. **1D Broker Smart Money & Floorsheet showing yesterday (`2026-12-08`) after `15:00 NPT`:**
   - Because Render batch EOD sync is delegated to `.github/workflows/eod_sync.yml` (starting at `15:35 NPT`), requests right after `15:00 NPT` find `0` rows for `todayIso` in `daily_broker_ledger` / `floorsheet_contracts`.
   - `proxy/routes/stockTelemetryRoutes.mjs` (`handleStockSmartMoney`), `proxy/brokerVault.mjs` (`getOrFetchSymbolFloorsheet`), and `proxy/server.mjs` (`/api/broker-analysis/:symbol`) only run the live single-symbol floorsheet fetch during `isMarketOpen()` (`11:00–15:00 NPT`) or `isLiveToday1D`, falling back to yesterday's `2026-12-08` ledger after close when today is not yet in SQLite.

## 2. To Be
1. Authoritative same-day NEPSE index feeds (`tryNepaliPaisa`, `/api/market-indices`, `/api/indices`, `tryShareSansar`) must NEVER be overwritten by `intradayFeed.nepse.value`, `prevClose`, `change`, or `pChange`. When only `intradayFeed` is available for `todayIso`, `prevClose` must anchor to yesterday's official close before falling back.
2. Post-close (`>= 15:05 NPT`), premature `15:00–15:04 NPT` `isClosing: true` snapshots and `isIntradayFallback: true` snapshots must be treated as stale so the official close is fetched.
3. Post-close on a trading day, when `todayIso` is not yet in SQLite (`daily_broker_ledger`), 1D endpoints (`handleStockSmartMoney`, `getOrFetchSymbolFloorsheet`, `/api/broker-analysis/:symbol`) must fetch today's real single-symbol floorsheet on-demand instead of falling back to yesterday's `2026-12-08` data.
4. `.github/workflows/eod_sync.yml` primary cron should start at `15:15 NPT` (`30 9 * * 1-5`).

## 3. Requirements
- **REQ-1:** Export `reconcileMarketIndicesCandidates` in `src/utils/quoteReconciler.js` and use it in `src/utils/liveData.js` (`fetchMarketIndices` and `tryIntradayTicks`).
- **REQ-2:** Update `isStaleMiddayIndexSnapshot` in `proxy/utils/indexFreshness.mjs` to invalidate premature `< 15:05 NPT` `isClosing: true` snapshots and `isIntradayFallback: true` snapshots once `nptMinutes >= 905`.
- **REQ-3:** Update `proxy/server.mjs` (`getMarketIndicesInternal`) Render NOTS timeout (`3000/2800ms`), NepaliPaisa date parsing, and Fallback 1.5 `prevClose` / `isIntradayFallback` flag.
- **REQ-4:** Add post-close on-demand single-symbol floorsheet fetching in `proxy/brokerVault.mjs`, `proxy/routes/stockTelemetryRoutes.mjs`, and `proxy/server.mjs` when today's rows are not yet in SQLite.
- **REQ-5:** Update `.github/workflows/eod_sync.yml` schedule to `30 9`, `0 10`, `45 10` UTC (`15:15`, `15:45`, `16:30` NPT) Mon–Fri.

## 4. Acceptance Criteria
- **AC-1:** `reconcileMarketIndicesCandidates` preserves same-day authoritative `nepse.value`, `prevClose`, `change`, and `pChange`, and anchors intraday-only ticks to yesterday's close when no same-day authoritative candidate exists.
- **AC-2:** `isStaleMiddayIndexSnapshot` returns `true` at `15:20 NPT` for a `15:01 NPT` `isClosing: true` snapshot and for `isIntradayFallback: true`, while returning `false` for a `15:05 NPT` `isClosing: true` snapshot.
- **AC-3:** Post-close missing-today 1D endpoints (`stockTelemetryRoutes.mjs`, `brokerVault.mjs`, `server.mjs`) invoke on-demand today floorsheet fetching while preserving existing live-1D test invariants.
- **AC-4:** All unit tests, syntax checks, `npm run build`, and `npm run audit:static` pass.

## 5. Testing Plan
- Write `tests/indexAnd1dTodayTruth.test.mjs` testing `reconcileMarketIndicesCandidates`, `isStaleMiddayIndexSnapshot`, and structural/on-demand 1D post-close invariants + `eod_sync.yml` cron schedule.

## 6. Implementation Plan
1. Write `REQUIREMENTS.md` and `tests/indexAnd1dTodayTruth.test.mjs` (RED).
2. Update `proxy/utils/indexFreshness.mjs`, `src/utils/quoteReconciler.js`, `src/utils/liveData.js`, and `proxy/server.mjs` index handling.
3. Update `proxy/brokerVault.mjs`, `proxy/routes/stockTelemetryRoutes.mjs`, `proxy/server.mjs` (`/api/broker-analysis/:symbol`), and `.github/workflows/eod_sync.yml`.
4. Run tests, `node --check`, `npm run build`, and `npm run audit:static` (GREEN).
