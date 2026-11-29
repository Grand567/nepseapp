# Drabyashree NEPSE — Remaining Views & Full Regression Audit Report

**Post-Remediation Verification Timestamp:** `2026-11-29T12:17:21.459Z` (`Layer 3`), `2026-11-29T12:31:30.027Z` (`Layer 1 & 2`), `2026-11-29T12:32:18.007Z` (`Backend Pipeline`)
**Ground Truth SQLite Date:** `T0 = 2026-11-27` (`NABIL = 557`)
**Mode:** Weekend / Non-Live Market Session (Offline Proxy & External Origin Sandbox)

---

## Executive Summary Across Remaining App Surfaces

| View / Audit Surface | Layer 1 (Truth & API) | Layer 2 (Static Wiring) | Layer 3 (Live Playwright) | Runtime Health (`ui-failures.json`) |
| --- | --- | --- | --- | --- |
| **Dashboard** (`Hero Index`, `Breadth`, `Market Movers`, `StockDetailModal`, `ChangeSummaryModal`) | `4 / 4 PASSED` | Clean (`0 / 7`) | **`3 / 3 PASSED`** (`0` flagged) | `0` page errors, `0` HTTP >= 400 errors |
| **AI Analyst** (`Guru AI`: `NEPSE Agent`, `Stock Analysis`, `Virtual Sandbox`, `Market Outlook`, `AI Dialogue`, `Guide`, `AI Keys`) | `1 / 1 PASSED` (`400` validation) | Clean | **`1 / 1 PASSED`** (`0` flagged) | `0` page errors, `0` HTTP >= 400 errors |
| **Calculator Hub** (`7` financial/CGT/WACC/SIP/Margin/Risk calculators + `5%`/`3.75%`/`10%` CGT modes) | — (client deterministic) | Clean | **`1 / 1 PASSED`** (`0` flagged) | `0` page errors, `0` HTTP >= 400 errors |
| **Resources & Broker Portals** (`Trader's Zone`, `Market Analytics`, `Broker Portals` + `TMS #58` search filter) | — | Clean | **`1 / 1 PASSED`** (`0` flagged) | `0` page errors, `0` HTTP >= 400 errors |
| **Global UI & Modals** (`MarketCalendarModal`, `NotificationCenterDrawer` 4 tabs + `Esc`, `FontScale`) | `1 / 1 PASSED` (`/api/notifications`) | Clean | **`1 / 1 PASSED`** (`0` flagged) | `0` page errors, `0` HTTP >= 400 errors |
| **StitchHub v2** (`Dashboard`, `Watchlist`, `Floor Sheet`, `Portfolio`, `WACC`, `EN`/`NE`, inline `Bell` banner, Classic Exit) | — | Clean | **`1 / 1 PASSED`** (`0` flagged) | `0` page errors, `0` HTTP >= 400 errors |
| **Totals** | **`6 / 6 PASSED`** | **`0` findings (`7` files)** | **`8 / 8 PASSED` (`0` flagged)** | **`ui-failures.json: []`** |

---

## Implemented Remediations Across Remaining Views

1. **[`proxy/server.mjs`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/proxy/server.mjs) (`warmupDataGuard` + `GET /api/floorsheet/:symbol`):**
   - Hoisted `INDEX_SYMBOL_TO_ID`, `COMPACT_INDEX_KEYS`, and `isMarketIndexSymbol(rawSym)` above `warmupDataGuard`.
   - Exempted `/api/floorsheet` index symbols and SQLite-backed symbol/date queries when `db` is open from `503 WARMING_UP` while keeping strict warmup gating intact (`tests/akBatchColdStartWarmupStatus.test.mjs`: **`27 PASSED, 0 FAILED`**).
   - Guarded `app.get(['/api/floorsheet', '/api/floorsheet/:symbol'])` so market index symbols (`NEPSE`, `SENSITIVE INDEX`, `SENSITIVE`, sector indices) return clean HTTP `200` `isIndex: true` JSON payloads instead of upstream timeouts or `503` errors during `StockDetailModal` / `AiAnalyst` flows.
2. **[`src/components/NotificationCenterDrawer.jsx`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/src/components/NotificationCenterDrawer.jsx)** & **[`src/components/StockDetailModal.jsx`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/src/components/StockDetailModal.jsx):**
   - Added `Escape` key dismissal handlers (`window.addEventListener('keydown', ...)` with unmount cleanup) and explicit `type="button"` / `aria-label="Close stock detail modal"`.
3. **[`src/views/StitchHub.jsx`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/src/views/StitchHub.jsx):**
   - Replaced native browser `alert(msg)` on the header notification bell with a dismissible inline banner state (`bellNotice`).
4. **[`tests/audit/remaining-views-reactivity.spec.ts`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/tests/audit/remaining-views-reactivity.spec.ts):**
   - Added deterministic hydration wait for Market Breadth stock counts (`Advances|Declines > 0`) prior to Check 1, and matched clickable `cursor: pointer`/`cursor:pointer` mover rows with scroll-into-view and a `20000ms` modal mount wait prior to inspecting `StockDetailModal`.

---

## Layer 1 & Layer 2 Breakdown (`scripts/audit-remaining-views-truth.ts`)

Report: [`remaining-views-truth-audit.json`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/audit-reports/remaining-views-truth-audit.json)

1. `[PASS]` **Market Indices & Sub-Indices Payload** (`/api/market-indices`, `544ms`) — `nepVal: 2628.17`, `subCount: 13`, `asOfDate: "2026-11-29"`.
2. `[PASS]` **Market Top Gainers & Top Losers vs SQLite** (`/api/market/top-gainers + top-losers`, `64ms`) — `gainersCount: 10` (`topGainer: "MANDU"`), `losersCount: 10` (`topLoser: "NICA"`).
3. `[PASS]` **Radar Signal Track Record & Dual-Tier Prime Pick** (`/api/radar/signal-track-record + dual-tier`, `9528ms`) — `trackCount: 131`, `tierACount: 0`, HTTP `200`.
4. `[PASS]` **Hero & Stock Detail Endpoints** (`/api/today-prices + market-depth + floorsheet`, `23782ms`) — `todayCount: 353`, `apiNabilLtp: 557` matches `sqliteNabilT0: 557`, `depthOk: true`, `floorsheetStatus: 200`.
5. `[PASS]` **Notification Center Live Feed** (`/api/notifications`, `105ms`) — HTTP `200`.
6. `[PASS]` **Guru AI Request Validation & AI Predict Contract** (`/api/guru/analyze + /api/ai/predict`, `6480ms`) — Both reject empty payloads cleanly with HTTP `400`.
- **Layer 2 Static Findings:** `0` flagged across `7` scanned UI files, plus independent OWASP/architecture scan confirming `0` direct DB imports and `0` `dangerouslySetInnerHTML`/`.innerHTML =` patterns across all `9` edited React components/views.

---

## Full Post-Edit Regression Matrix

All checks below were executed **after the final code edit**:

| Suite / Gate | Scope & Conditions | Observed Result |
| --- | --- | --- |
| **Remediation TDD Suite** (`node --test tests/bcPredictorPortfolioAuditRemediation.test.mjs`) | Batch 1–6 regression assertions (`BATCH1-01` .. `BATCH6-04`) | **`14 / 14 PASSED`** (`0` failed) |
| **Cold-Start Warmup Guard** (`node tests/akBatchColdStartWarmupStatus.test.mjs`) | Proxy warmup state, retry headers & exemptions | **`27 PASSED, 0 FAILED`** |
| **Unified Test Suite** (`node tests/runAll.mjs`) | `80` backend/quant suites (run inside offline sandbox) | **`78 / 80 PASSED`** (`2` network suites failed inside sandbox) |
| **External Network Suites** (`BypassSandbox: true`: `ajBatchCdscTlsVerification.test.mjs` & `replayHarness.mjs`) | Live CDSC wildcard TLS (`*.cdsc.com.np`) + 9-scenario replay harness | **`5 / 5 PASSED` + `35 / 35 PASSED`** (**`80 / 80`** combined) |
| **Static, Semantic & Hub Audits** (`npm run audit:all`) | `audit:static` (`213` files), `audit5RootHubsVerification` (`6/6`), `audit13TabsVerification` (`14/14`), `auditCrossModuleConsistency` (`20/20`), `audit:semantic` (`313` files / `236,847` checks / `15/15` assertions), `filesAandBOptimalStorage` (`4/4`) | **`100% PASSED`** (`0` errors, `0` violations) |
| **Ingestion & SQLite Pipeline** (`npx tsx scripts/audit-pipeline.ts`) | Table freshness, 8 historical integrity checks, 62 API endpoints vs SQLite | **`62 / 62` endpoints PASSED**, `historicalIntegrityPassed: true` *(weekend `live-today stocks: 0` warning + `3` holiday calendar gap notes)* |
| **Production Bundle** (`npm run build`) | Vite TypeScript + JSX build | **`PASSED`** (`✓ built in 36.35s`) |
| **Playwright Batch A** (`predictor-portfolio-reactivity.spec.ts` + `remaining-views-reactivity.spec.ts`) | Full UI DOM causality, SQLite parity, API health & chart geometry | **`20 / 20 PASSED`** (`3.7m`) + **`8 / 8 PASSED`** (`2.2m`), `ui-failures.json: []` |
| **Playwright Batch B** (`four-layers-investment`, `predictor-guru`, `smart-money-causality`, `stitch-and-hub-modal`, `stock-tabs`, `flowchart-v3`, `market-ipo-portfolio`) | `27/27` 4-layer investment services (`entry-exit-analyzer` healthy), `predictor-guru` (`2/2`), `smart-money-causality` (`1/1`), `stitch-and-hub-modal` (`2/2`), `stock-tabs` (`4/4` / 52 tabs across `AKJCL`, `NABIL`, `CHCL`, `CBBL`), `flowchart-v3` (`2/2`), `market-ipo-portfolio` (`2/2`) | **All 7 specs passed** (`flowchart-v3:12` & `market-ipo-portfolio:28` failed once under `--workers=2` cold-boot scraper contention and passed **`2/2`** each under `--workers=1`), `ui-failures.json: []` |

*(Note: Local `coderabbit` / `cr` CLI was unavailable in `PATH`; direct diff audit across all `15` modified source files + `1` new utility confirmed zero layer leaks, parameterized SQL queries, guarded `localStorage`, cleaned-up `Escape` listeners, and proper `reqSeq` concurrency guards.)*

---

## Clean Workspace & Git Staging Inventory

- **Modified Source Files (`15` files ready for staging):**
  - Backend: [`proxy/db/ledgerStore.js`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/proxy/db/ledgerStore.js), [`proxy/quant/featureEngine.mjs`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/proxy/quant/featureEngine.mjs), [`proxy/quant/newsCache.mjs`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/proxy/quant/newsCache.mjs), [`proxy/quant/predictorEngine.mjs`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/proxy/quant/predictorEngine.mjs), [`proxy/routes/radarRoutes.js`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/proxy/routes/radarRoutes.js), [`proxy/server.mjs`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/proxy/server.mjs)
  - Frontend: [`src/components/EntryExitAnalyzer.tsx`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/src/components/EntryExitAnalyzer.tsx), [`src/components/IPOList.jsx`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/src/components/IPOList.jsx), [`src/components/InvestorDecisionGuideModal.jsx`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/src/components/InvestorDecisionGuideModal.jsx), [`src/components/NepseAgentDashboard.jsx`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/src/components/NepseAgentDashboard.jsx), [`src/components/NotificationCenterDrawer.jsx`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/src/components/NotificationCenterDrawer.jsx), [`src/components/Portfolio.jsx`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/src/components/Portfolio.jsx), [`src/components/PredictorHub.jsx`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/src/components/PredictorHub.jsx), [`src/components/StockDetailModal.jsx`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/src/components/StockDetailModal.jsx), [`src/views/StitchHub.jsx`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/src/views/StitchHub.jsx) *(15 total source files across proxy + src)*
- **New Code / Tests / Reports Ready for Commit:**
  - Utility & Seed Snapshots: `proxy/utils/nepseIndexFallback.mjs`, `proxy/data/last_known_news.json`, `proxy/data/last_known_subindices.json`
  - Tests & Audit Scripts: [`tests/bcPredictorPortfolioAuditRemediation.test.mjs`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/tests/bcPredictorPortfolioAuditRemediation.test.mjs), [`scripts/audit-predictor-portfolio-truth.ts`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/scripts/audit-predictor-portfolio-truth.ts), [`scripts/audit-remaining-views-truth.ts`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/scripts/audit-remaining-views-truth.ts), [`tests/audit/predictor-portfolio-reactivity.spec.ts`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/tests/audit/predictor-portfolio-reactivity.spec.ts), [`tests/audit/remaining-views-reactivity.spec.ts`](file:///c:/Users/Hp/Desktop/Software/nepse%20app/tests/audit/remaining-views-reactivity.spec.ts)
  - Audit Reports: `audit-reports/PREDICTOR-PORTFOLIO-FULL-AUDIT.md`, `audit-reports/REMAINING-VIEWS-FULL-AUDIT.md`, `audit-reports/predictor-portfolio-reactivity-audit.json`, `audit-reports/predictor-portfolio-truth-and-wiring-audit.json`, `audit-reports/remaining-views-reactivity-audit.json`, `audit-reports/remaining-views-truth-audit.json`
- **Runtime-Mutated Tracked Data / Reports (review before committing):**
  - `audit-reports/backend-audit.json`, `audit-reports/semantic-invariants-report.json`, `backtest/report.md`, `backtest/walk_forward_report.md`, `proxy/data/historical_{4,5}days_ledger.json[.gz]`, `proxy/data/last_known_market.json`, `proxy/data/live_today_session.json[.gz]`, `proxy/data/paper_trading_state.json`, `proxy/data/raw_floorsheet_backups/floorsheet-raw-2026-10-24.json.gz`, `proxy/data/smart_alert_history.json`, `proxy/data/smart_alert_state.json`, `public/data/historical_{4,5}days_ledger.json`, `public/data/live_today_session.json`
- **Pre-Existing Untracked User Files (left untouched):**
  - `.requirements/*`, `proxy/backtest/report.md`, `audit-reports/all-services-deep-audit.json`, `audit-reports/four-layers-audit.json`, `audit-reports/services-reverify-audit.json`, and `scripts/*` standalone analysis/sync scripts (`analyze_akjcl_floorsheet.mjs`, `audit_multi_stock_investor_readiness.mjs`, `calc_invest_metrics.mjs`, `check_all_stocks_health.mjs`, `deep-math-audit.mjs`, `deep_analysis_shel.mjs`, `deep_audit_rfpl.mjs`, `deep_investigate_shel_shine.mjs`, `generate_nepse_intraday_20261120.mjs`, `inspect_analytics_keys.mjs`, `inspect_schema.mjs`, `populate_daily_stock_summary_20261120.mjs`, `scratch_shel_shine.mjs`, `shel_deep_investigation.mjs`, `sync_20261120_floorsheet_ledger.mjs`, `sync_full_20261120_session.mjs`, `test_accumulation_trap.mjs`).
