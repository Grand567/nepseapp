# Drabyashree NEPSE — ServicesHub 128-Service Full Audit Report

**Baseline Audit:** `2026-11-28T01:23Z` (`128 / 128` services across `8` categories)
**Post-Remediation Verification (`fbe0030`):** `2026-11-29T02:10Z` (`128 / 128` clean + full-app Playwright `15 / 15` passed)
**Post-Batch-6 Re-Stamp (`2d5f571`):** `2026-11-29T12:53:58Z` (`audit-services-truth.ts`: `128 / 128 clean` wiring, `29 / 29 passed` truth) & `2026-11-29T13:22:24Z` (`services-reactivity-audit.spec.ts`: `128 / 128 clean`, `0` flagged, `28.1m`, `ui-failures.json: []`)
**Verification Layers:**
1. **Layer 1 — SQLite Ledger & Cache Truth (`scripts/audit-services-truth.ts`):** `audit-reports/services-truth-and-wiring-audit.json` (`29 / 29 PASSED`, `0 FAILED`)
2. **Layer 2 — Static Source & Prop-Wiring Analysis (`scripts/audit-services-truth.ts`):** `audit-reports/services-truth-and-wiring-audit.json` (`128 / 128 CLEAN`, `0 FLAGGED`)
3. **Layer 3 — Live Playwright Full-App & 128-Service Suite:** `audit-reports/services-reactivity-audit.json` (`128 / 128 CLEAN`, `0 FLAGGED`), `audit-reports/ui-failures.json` (`[]`)
4. **Backend Ingestion & Distribution Pipeline (`scripts/audit-pipeline.ts`):** `audit-reports/backend-audit.json` (`62 / 62 Endpoints`, `historicalIntegrityPassed: true`)

---

## Final Post-Remediation Verification Status

| Check Suite | Scope | Latest Post-Edit Result |
| --- | --- | --- |
| **Layer 3 Full Playwright E2E Suite** (`flowchart-v3`, `four-layers-investment`, `market-ipo-portfolio`, `predictor-guru`, `stock-tabs`, `stitch-and-hub-modal`, `smart-money-causality`, `services-reactivity-audit`) | Full app + all `128` ServicesHub services (date causality `2026-11-27` -> `2026-11-26` -> Reset, sub-tabs, dropdowns, 13 stock tabs x 4 symbols, 7 Stitch views, 14 Telemetry Hub tabs) | **`15 / 15 passed (30.0m)`**, **`128 audited | 128 clean | 0 flagged`**, `ui-failures.json: []` |
| **Layer 1 + Layer 2 Truth & Wiring Audit** (`scripts/audit-services-truth.ts`) | Static prop wiring (`128` services) + SQLite ledger reconciliation (`2026-11-27`, `2026-11-26`, `2026-11-25`) incl. historical `/api/market/summary` | **`Layer 2: 128/128 clean | 0 flagged`**, **`Layer 1: 29/29 passed | 0 failed`** |
| **Pipeline & Ingestion Audit** (`scripts/audit-pipeline.ts`) | SQLite table freshness, integrity rollups (`2026-11-27`), and Express API parity | **`62 / 62 endpoints passed`**, `0` integrity violations (`violations=3` holiday calendar continuity note; `live-today` off-hours warn) |
| **Full Node Suite + TDD Batches** (`npm run test` + `bbBatchServicesHubBatch*`) | `80` Node suites (`78/80` sandbox + `2/2` network outside sandbox) + `Batch 1–4` (`Batch 4.1..4.14`) | **`80 / 80 passed`**, **`28 / 28 passed` (`0` failed)** |
| **Static, Semantic & Optimal Storage Audits** (`npm run audit:all`) | Static sentinel (`213` files), Root Hubs (`6/6`), 13 Tabs (`14/14`), Cross-Module (`20/20`), Semantic (`236,184` checks / `15/15`), File A/B (`4/4`) + layer isolation | **`0` syntax/import/undeclared errors**, **`0` DB client leaks** |
| **Production Bundle (`npm run build`)** | Vite + TypeScript production bundle | **`1790` modules transformed, built in `14.87s`** |

---

## Executive Summary (Baseline Pre-Fix Snapshot)

| Category | Total | Layer 2 Wiring Flagged | Layer 3 UI Reactivity Flagged | Union Flagged (L2 ∪ L3) |
| --- | ---: | ---: | ---: | ---: |
| `flagship` | 22 | 2 | 3 | **4** (`18.2%`) |
| `smart-money` | 11 | 10 | 10 | **11** (`100.0%`) |
| `trading` | 36 | 32 | 0 | **32** (`88.9%`) |
| `valuation` | 16 | 12 | 0 | **12** (`75.0%`) |
| `regulatory` | 6 | 1 | 0 | **1** (`16.7%`) |
| `market` | 21 | 5 | 3 | **7** (`33.3%`) |
| `calculators` | 10 | 0 | 3 | **3** (`30.0%`) |
| `desk` | 6 | 0 | 0 | **0** (`0.0%`) |
| **Total** | **128** | **62** | **19** | **70 (`54.7%`)** |

---

## Layer 1: SQLite Ledger & Snapshot Cache Truth (`22 / 26 PASSED`, `4 FAILED`)

Verified against SQLite `proxy/data/drabyashree_ledger.db` across full-tape sessions `2026-11-27` (`T0`), `2026-11-26` (`T1`), and `2026-11-25` (`T2`):

1. **CRITICAL — Server Historical Query Corrupts `broker_matrix_latest.json` (`src/data/broker_matrix_latest.json` & `proxy/data/broker_matrix_latest.json`)**
   - **Location:** `proxy/server.mjs:8608-8620` (`computeBrokerHeatmapPayload`).
   - **Root Cause:** Whenever any request asks for a historical `businessDate` (e.g., `/api/smart-money/broker-heatmap?days=1&date=2026-11-26`) and `fullTrades` loads from the archive/vault, `setImmediate(...)` **unconditionally overwrites both `proxy/data/broker_matrix_latest.json` and `src/data/broker_matrix_latest.json` with that historical date's matrix**.
   - **Observed Impact:** During this audit run, `broker_matrix_latest.json` became `businessDate = 2026-11-26` (`MEN`, `LBBL`, `RFPL`) even though SQLite's latest session `2026-11-27` has `CITY (55,113,542)`, `LSL (19,031,608)`, `NICA (15,757,770)` for Broker #58. Every UI fallback reading `latestBrokerMatrix` silently served `2026-11-26` data labeled as "Latest".

2. **All-Time Cumulative Holdings Formula Drift (`src/data/broker_holdings_alltime.json`)**
   - **Observed Impact:** `cumHoldQty` matches SQLite (`GHL`: `2,719,490`, `GVL`: `533,881`, `PCBL`: `444,472`), but `netAmt` is computed using `holdQty * avgBuyRate` instead of net ledger cash flow `SUM(buy_amt - sell_amt)`:
     - `GHL`: seed `801,379,313` vs SQLite `SUM(buy_amt - sell_amt)` = `780,687,409`
     - `GVL`: seed `301,877,673` vs SQLite = `305,256,898`
     - `PCBL`: seed `117,833,972` vs SQLite = `114,983,148`

3. **Non-Trading Day Symbol Case (`Broker Analysis NABIL 1D 2026-11-25`)**
   - `/api/broker-analysis/NABIL?days=1&date=2026-11-25` returned HTTP `200` with `buyers = []`. SQLite verification confirmed `NABIL` genuinely had `0` rows in both `daily_broker_ledger` and `floorsheet_contracts` on `2026-11-25` (whereas `292` other symbols traded, led by `HURJA` with `84` rows).

4. **Verified Passing APIs vs SQLite:**
   - `/api/smart-money/broker-heatmap?days=1&date=...` matched SQLite 100% on `2026-11-27`, `2026-11-26`, and `2026-11-25`.
   - `/api/smart-money/broker-holdings/58?date=...` matched SQLite 100% on `2026-11-27`, `2026-11-26`, and `2026-11-25`.
   - `/api/floorsheet/hub?date=...` matched SQLite contract counts and total kitta 100% across `2026-11-27` (`42,821`), `2026-11-26` (`49,806`), and `2026-11-25` (`50,638`).
   - `/api/today-prices?date=...`, `/api/radar/flowchart-v3`, `/api/radar/broker-tracker`, `/api/radar/early-ignition`, `/api/scanner/candlesticks`, `/api/scanner/technical-ratings`, `/api/dividend-history/NABIL`, `/api/market-summary`, and `/api/forex/rates` all returned HTTP `200` with verified data.

---

## Layer 2 & Layer 3 Root-Cause Clusters Across All 8 Categories

### Cluster A — `smart-money` (`11 / 11` services affected — `100%`)
1. **One-Way Date Reset Bug (`ONE_WAY_DATE_RESET_BUG`, `BROKEN_DATE_RESET`, `stuckOnT1=true`)**
   - **Affected:** `broker-dominance`, `broker-top10`, `broker-flow` (`BrokerFlowDominanceService.tsx`); `stealth-accumulation-tracker`, `whale-daily-archive`, `distribution-leaders` (`AccumulationDistributionRadar.tsx`); `broker-analysis` (`BrokerAnalysisService` in `services.tsx`).
   - **Root Cause:** Parent-to-child date sync checks `if (incoming && ...)` — so switching `ServicesHub` from `Latest` -> `2026-11-26` works, but clicking **"Reset to Latest Session"** (`incoming = ""`) is silently ignored, leaving the screen stuck on `2026-11-26`!
2. **Duplicate Conflicting Date Pickers (`DUPLICATE_DATE_PICKER`, `STATIC_ON_INNER_DATE_CHANGE`)**
   - **Affected:** `broker-dominance`, `broker-top10`, `broker-flow` (`BrokerFlowDominanceService.tsx`) and `floor-sheet` (`FloorsheetServiceTab.tsx`).
   - **Root Cause:** Service renders a second `SessionDateDropdown` inside the body alongside `ServicesHub`'s header `SessionDateDropdown`; Playwright confirmed switching the inner date picker to `2026-11-26` produced **zero row change** in `broker-dominance`, `broker-top10`, and `broker-flow`.
3. **Zero Date Prop / Silent Latest Cache Fallback (`WRAPPER_DROPS_DATE_PROP`, `STATIC_ON_DATE_CHANGE`, `SILENT_LATEST_MATRIX_FALLBACK`)**
   - **Affected:**
     - `broker-smart-flow` (`BrokerSmartFlowTracker.tsx`): Wrapper omits `selectedDate` prop -> switching date triggers `0` API calls and keeps identical rows (`STATIC_ON_DATE_CHANGE`).
     - `broker-favourites` (`BrokerFavouritesService`): Falls back to `latestBrokerMatrix`; switching date triggers `0` API calls and keeps identical rows (`STATIC_ON_DATE_CHANGE`).
     - `unusual-trades` (`UniversalScreener`): Historical service ignores `selectedDate` and falls back to `getCachedStocks()` (`STATIC_ON_DATE_CHANGE`, `apiCalls=0`).
     - `broker-heatmap` (`BrokerHeatmapService`): References `latestBrokerMatrix` without strict `!effDate` isolation.
4. **Disconnected Sub-Tabs / Broker Selection**
   - `BrokerFlowDominanceService`: Clicking `By Broker Desk` (`selectedTop10BrokerId`) vs `By Stock` (`selectedRetentionBrokerId`) vs `Retention` leaves separate local broker states unlinked and non-reactive when inner controls are clicked (`3/9` controls static in `broker-dominance`/`broker-flow`, `2/9` in `broker-top10`).

### Cluster B — `UniversalScreener` Prop Bypass (`50` services across `trading`, `valuation`, `flagship`, `regulatory`, `market`)
- **Affected (`50` services):**
  - `trading` (`32`): `next-breakouts`, `breakout-tradable`, `trendline-breakout`, `consolidating-stocks`, `consolidating-picks`, `circuit-setup`, `volume-shockers`, `relative-strength`, `fresh-indicators`, `support-resistance`, `support-setups`, `magnetic-support`, `breakable-resistance`, `breakdown-stocks`, `volatile-stocks`, `hot-trending-stock`, `ai-momentum`, `hot-stocks`, `price-vs-volume`, `volume-spread`, `rsi-filter`, `macd-signal`, `ema-scanner`, `ema-sma-scanner`, `bollinger-scanner`, `volume-scanner`, `pivot-points`, `dow-signals`, `parallel-channel`, `trend-continuation`, `strong-trend` (+ `unusual-trades`).
  - `valuation` (`12`): `dividend-kings`, `dividend-leaders`, `fundamentals-pro`, `fundamental-scanner`, `pe-ranking`, `lynch-garp`, `equity-risk-premium`, `float-analytics`, `stocks-by-market-cap`, `stock-capitalization`, `stockwise-analysis`, `investment-picks`.
  - `flagship` (`1`): `decision-probability`.
  - `regulatory` (`1`): `nrb-safety-shield`.
  - `market` (`3`): `live-market` (historical!), `52w-high`, `52w-low`.
- **Root Cause:** `UniversalScreener` (`src/components/services.tsx`) does **not accept `stocks` or `selectedDate` props** from `ServicesHub.tsx` and calls `getCachedStocks()` / `loadNepseData()` directly, bypassing historical session slicing (`dateStocks`) and live date changes.

### Cluster C — `flagship` Dropdown & Filter Issues (`4` flagged + `6` multi-static control reviews)
- `stealth-accumulation-tracker` (`AccumulationDistributionRadar.tsx`): `BROKEN_DATE_RESET` + `INIT_OR_FALLBACK_TO_TODAY_CACHE`.
- `decision-probability`: `UniversalScreener` ignores `ServicesHub` `stocks`/`selectedDate`.
- `ai-agent-dossier` (`NepseAgentDashboard`): Changing `<select>` #0 model (`Gemini 3 Pro (Fast Reasoning)`) leaves DOM unchanged (`STATIC_DROPDOWN_CHANGE`, `5/8` controls static before clicking Ask Agent).
- `signals-track-record` (`AlgorithmicSignalTrackRecord.tsx`): `<select>` #1 (`All Wins (T1, T2, Ratchet)`) and `<select>` #2 (`Commercial Banks`) produced `0` row/card change in Layer 3 (`STATIC_DROPDOWN_CHANGE`).
- **Additional UI/Empty-State observations from `controlFindings`:**
  - `multibagger-hunter`: `7/8` filter buttons (`All`, `7+ Gates`, `6+ Gates`, `Hydro`, `Banks`, `Finance`, `Micro`) keep showing `"No stocks match the current filters."` when live scrape is offline/empty (`+ 400` from `/api/telegram/config`).
  - `minervini-leaderboard` (`4/8` static) & `strategy-lab` (`4/8` parameter pills static until clicking "Run Simulation").

### Cluster D — `market` & `trading` Data/Widget Issues
- `market/sector-heatmap` (`SectorHeatmapService` in `services.tsx`): Marked historical but initializes/falls back to `getCachedStocks()`.
- `market/floor-sheet` (`FloorsheetServiceTab.tsx`): Renders duplicate `<select>` date picker (`DUPLICATE_DATE_SELECTOR`) + `<select>` #0 selecting `2026-11-27` mirrors latest (`""`) without distinction.
- `market/market-depth`: Same `<select>` #0 `"2026-11-27"` == `"Latest"` no-op (`STATIC_DROPDOWN_CHANGE`).
- `market/ipo-result`: Selecting `"Mount Everest Power Development Limited"` does not display result until BOID check (`STATIC_DROPDOWN_CHANGE`).
- `trading/breakout-stocks` (`BreakoutTrapRadar.tsx`): Contains synthetic candle fallback `generateDynamicStockCandles` when history cache is unpopulated (`SYNTHETIC_CANDLE_FALLBACK`).

### Cluster E — `calculators` (`3` form-gated UIs)
- `calculators/calculator` (`BrokerageCalc`): Changing CGT (`holdingType`) or Brokerage slab (`slabType`) updates form state only; computed result card does NOT auto-recalculate until clicking `Calculate` (`STATIC_DROPDOWN_CHANGE`).
- `calculators/margin-loan` (`MarginLoanCalc`): Changing `borrowerType` (`Individual` -> `Institutional`) does not recalculate output until clicking `Calculate` (`STATIC_DROPDOWN_CHANGE`).
- `calculators/risk-reward` (`RiskRewardCalculator`): `5/5` quick/preset controls produced `0` result DOM change before clicking `Calculate` (`ALL_CONTROLS_STATIC`).

---

## Prioritized Fix Roadmap (Proposed Batches)

1. **Batch 1 — Server Cache & Truth Integrity (`proxy/server.mjs`, `brokerVault.mjs` / seed builder)**
   - Guard `proxy/server.mjs:8612-8631` so `broker_matrix_latest.json` is ONLY written when `!businessDate || businessDate === latestTradingDate`, never when a historical date is requested. Regenerate `broker_matrix_latest.json` from SQLite `2026-11-27`.
   - Fix `netAmt` in `broker_holdings_alltime.json` builder to use SQL `SUM(buy_amt - sell_amt)` instead of `holdQty * avgBuyRate`.
2. **Batch 2 — `ServicesHub` + `smart-money` (`11 / 11` services)**
   - Fix one-way reset (`useEffect` syncing `propSelectedDate` unconditionally including `''` reset) in `BrokerFlowDominanceService`, `AccumulationDistributionRadar`, and `BrokerAnalysisService`.
   - Remove duplicate inner `SessionDateDropdown` inside `BrokerFlowDominanceService` & `FloorsheetServiceTab` when `ServicesHub` controls date, or strictly wire two-way sync via callback.
   - Pass `selectedDate` to `BrokerSmartFlowTracker`, disable silent `latestBrokerMatrix` / `getCachedStocks()` fallbacks when a historical `selectedDate` is active across `BrokerHeatmapService`, `BrokerFavouritesService`, `SectorHeatmapService`, and `AccumulationDistributionRadar`, and unify broker selection state across all 3 pillars of `BrokerFlowDominanceService`.
3. **Batch 3 — `UniversalScreener` (`50` services across `trading`, `valuation`, `flagship`, `regulatory`, `market`)**
   - Thread `stocks` and `selectedDate` from `ServicesHub` into `UniversalScreener` and support historical `dateStocks` cleanly (including removing `getCachedStocks()` overwrite on `live-market` / `unusual-trades` when historical date is selected).
4. **Batch 4 — `flagship` & `calculators` Interactive Controls**
   - Wire instant recalculation / reactive state updates on `<select>` change (when result exists) in `calculators.tsx` (`BrokerageCalc`, `MarginLoanCalc`, `RiskRewardCalculator`), verify filter bindings in `AlgorithmicSignalTrackRecord.tsx` and `NepseAgentDashboard`, and remove synthetic candle fallback from `BreakoutTrapRadar.tsx`.
   - Add multi-date + control-causality assertions to CI (`npx playwright test tests/audit/services-reactivity-audit.spec.ts` & `npx tsx scripts/audit-services-truth.ts`) and run CodeRabbit review before any commit.
