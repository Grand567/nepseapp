# Drabyashree NEPSE — Full Verification & Audit Report

**Audit Date:** 2026-12-13 (Post-Market Closed Session, latest EOD `2026-12-11`)
**Workspace:** `c:\Users\Hp\Desktop\Software\nepse app`

---

## 1. Root-Cause Fixes Applied & Verified in This Session

1. **Floorsheet Phase Invariant Test Alignment** ([adBrokerFloorsheetAudit.test.mjs](file:///c:/Users/Hp/Desktop/Software/nepse%20app/tests/adBrokerFloorsheetAudit.test.mjs#L643-L648))
   - Updated Test 13 (`Smart Money Direction & Label Consistency Invariant`) to recognize `ACTIVE_MARKUP` alongside `STEALTH_ACCUMULATION` and `INSTITUTIONAL_ACCUMULATION` as a valid `Accumulation` phase defined in [sharedBrokerAggregationEngine.js](file:///c:/Users/Hp/Desktop/Software/nepse%20app/src/utils/sharedBrokerAggregationEngine.js).
2. **Pure-Equity Filtering for Top-10 Broker Aggregation & Matrix Parity** ([brokerVault.mjs](file:///c:/Users/Hp/Desktop/Software/nepse%20app/proxy/brokerVault.mjs), [server.mjs](file:///c:/Users/Hp/Desktop/Software/nepse%20app/proxy/server.mjs))
   - Applied `isPureNepseEquity(s.symbol)` filtering when ranking `topAccumulation`, `topDistribution`, `topByNetQty`, `topByGrossBuyAmt`, `topByGrossBuyQty`, `topDistByNetQty`, `topDistByGrossSellAmt`, and `topDistByGrossSellQty`, while preserving all instruments inside `b.scrips` for zero-sum broker totals.
   - Regenerated `proxy/data/broker_matrix_latest.json`, `src/data/broker_matrix_latest.json`, and `2026-12-11` inside `src/data/broker_matrices_historical.json` from the verified SQLite `floorsheet_contracts` session (`32,096` trades, `91` brokers; Broker 58 #1 net qty is `NFS` instead of mutual fund `HLICF`).
3. **Playwright Reliability Under Parallel Load** ([server.mjs](file:///c:/Users/Hp/Desktop/Software/nepse%20app/proxy/server.mjs#L17605-L17610), [FlowchartV3Panel.tsx](file:///c:/Users/Hp/Desktop/Software/nepse%20app/src/components/swing/FlowchartV3Panel.tsx#L110-L116), [services.tsx](file:///c:/Users/Hp/Desktop/Software/nepse%20app/src/components/services.tsx#L2358-L2380), [news-and-notifications.spec.ts](file:///c:/Users/Hp/Desktop/Software/nepse%20app/tests/audit/news-and-notifications.spec.ts#L152-L165))
   - Pre-warmed `warmDualTierCache()` and `warmFlowchartV3Cache()` right after `seedFromDiskVault()` so `/api/radar/flowchart-v3` does not cold-block behind `rebuildHotCache()`, and raised `FlowchartV3Panel` request timeouts to `15000ms`.
   - Updated `SectorHeatmapService` to trigger loading state whenever `activeDate` / `timeframe` scope changes (so async waiters do not read stale `T0` rows) and raised its `Promise.race` guard from `2500ms` to `10000ms`.
   - Fixed strict-mode Playwright locators in `news-and-notifications.spec.ts` using `.first()` where headlines appear in both the breaking ticker marquee and the news list.
4. **Disk Intraday Fixture Single-Session Invariant** ([intraday-freshness.test.ts](file:///c:/Users/Hp/Desktop/Software/nepse%20app/tests/unit/intraday-freshness.test.ts#L85-L98))
   - Updated Test 3 from a hardcoded `2026-11-20` literal to verify non-empty valid `YYYY-MM-DD` NPT dates (`2026-11-20` .. today) and single-session first/last tick consistency on `proxy/data/nepse_intraday_latest.json` (currently `2026-12-11`).

---

## 2. Observed Verification Results

| Check | Outcome | Exact Observed Result |
| :--- | :--- | :--- |
| **1. Static Sentinel Audit (`npm run audit:static`)** | **PASS** | `222` files scanned, `0` syntax errors, `0` missing import files, `0` undeclared identifiers. |
| **2. Vite Production Build (`npm run build`)** | **PASS** | `1,797` modules transformed cleanly into `dist/`. |
| **3. Full Test Runner (`node tests/runAll.mjs`)** | **PASS (`82 / 82` suites)** | All `82` suites passed (`0` failed), including `adBrokerFloorsheetAudit.test.mjs` (`17/17`). |
| **4. TypeScript Unit Tests (`npx tsx --test tests/unit/*.test.ts`)** | **PASS (`48 / 48` tests)** | `48` passed, `0` failed across `2` suites (`intraday-freshness.test.ts`, `sync-auth.test.ts`). |
| **5. Hubs, 13 Tabs, Consistency & Semantic Invariants** | **PASS** | `audit5RootHubs` (`6/6`), `audit13Tabs` (`14/14`), `auditCrossModuleConsistency` (`20/20`), `audit:semantic` (`100%`, `0` contradictions), `filesAandBOptimalStorage` (`4/4`). |
| **6. Data Parity Audit (`node tests/auditDataParity.mjs`)** | **PASS (`4 / 4`)** | Temporal parity, Broker 58 Top 10 equity net buy parity (`NFS`), AST import check, calendar continuity all passed. |
| **7. Production Render & Cloudflare CORS Check** | **PASS (`204`)** | Render `/api/health` returned `HEALTHY` (`latestTradeDate: 2026-12-11`, `70,600` stock rows, `713,041` broker rows); OPTIONS preflight (`Origin: https://localhost`) returned HTTP `204` + `Access-Control-Allow-Origin: https://localhost` on both Cloudflare Worker & Render. |
| **8. Live Production Runtime Audit (`npm run audit:prod`)** | **PASS (`39 / 39`)** | `100.0%` pass rate against `https://drabyashree-nepse-cdn.shreeksuwal.workers.dev` (`54` JS chunks `0` secret leaks). |
| **9. Ingestion & SQLite/Express Parity (`npx tsx scripts/audit-pipeline.ts`)** | **PASS (`62 / 62`)** | `62/62` endpoints HTTP `200` + SQLite parity (`2026-12-11`: `70,600` summary, `713,041` broker ledger, `178,281` contracts, `0` rollup violations). |
| **10. Local End-to-End API Audit (`npm run audit:app`)** | **PASS (`39 / 39`)** | `100.0%` pass rate against warmed local `http://localhost:5000` (`13.72s`). |
| **11. Playwright Full UI Crawler (`npx playwright test`)** | **28/29 + 1/1 PASS** | Full run: `28/29` passed (`flowchart-v3.spec.ts`, `smart-money-causality.spec.ts`, `services-reactivity-audit.spec.ts` `128/128` clean, `stock-tabs.spec.ts`, `services-deep-audit.spec.ts`, `predictor-guru.spec.ts`, `market-ipo-portfolio.spec.ts`). After strict-mode locator `.first()` fix in `news-and-notifications.spec.ts` only (no app code change), `news-and-notifications.spec.ts` passed `1/1` (`12.6s`). |
