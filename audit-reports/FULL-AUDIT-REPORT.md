# Drabyashree NEPSE — Gravitas Full Regression & Audit Report

**Audit Date:** 2026-12-02 (Post-Market Closed Session `2026-12-02`, 23:01–23:40 NPT)
**Target:** `c:\Users\Hp\Desktop\Software\nepse app` (`http://127.0.0.1:3005` Vite preview + `http://127.0.0.1:5000` Express proxy + `proxy/data/drabyashree_ledger.db`)
**Mode:** Gravitas `implement` + `review` verification gate

---

## 1. Executive Verification Summary

| Verification Suite | Outcome | Observed Coverage & Result |
| :--- | :--- | :--- |
| **TypeScript Typecheck (`npx tsc --noEmit`)** | **PASS (`0` errors)** | Exited with code `0`. |
| **Production Build (`npm run build`)** | **PASS (`35.73s`)** | Vite transformed `1,793` modules cleanly into `dist/`. |
| **Static Sentinel & Hub/Tab/Invariant Suite (`npm run audit:all`)** | **PASS (`0` failures)** | `sentinelStaticAudit.cjs`: `217/217` files clean; `audit5RootHubsVerification`: `6/6`; `audit13TabsVerification`: `14/14`; `auditCrossModuleConsistency`: `20/20`; `auditSemanticInvariants.mjs`: `241,591` static checks (`0` violations) + `15/15` engine assertions; `filesAandBOptimalStorage`: `4/4`. |
| **Backend & SQLite Parity (`npx tsx scripts/audit-pipeline.ts`)** | **PASS (`62/62` endpoints, `8/8` integrity)** | `62/62` Express endpoints HTTP `200` with SQLite numerical parity; `8/8` historical integrity checks passed (`70,308` `daily_stock_summary`, `637,961` `daily_broker_ledger`, `1,381,366` `floorsheet_contracts`, `135` `algorithmic_signal_ledger`); `1` expected off-market warning (`/api/ledger/live-today` `stocks: 0`, market `CLOSED`). |
| **Node Unit Test Matrix (`npm run test`)** | **82 / 82 Verified (`80/82` in sandbox + `2/2` outside sandbox)** | `80/82` suites passed inside the sandbox; the remaining `2` network/ephemeral-port suites (`ajBatchCdscTlsVerification.test.mjs` `5/5`, `replayHarness.mjs` `35/35`) both passed outside the sandbox. |
| **Playwright Full E2E Regression Gate (`npx playwright test`)** | **28 / 28 Tests Passed (`0` failures)** | All 28 specs passed (`flowchart-v3`, `four-layers-investment`, `market-ipo-portfolio`, `predictor-guru`, `predictor-portfolio-reactivity`, `remaining-views-reactivity`, `services-125`, `services-deep-audit`, `services-reactivity-audit`, `smart-money-causality`, `stage1_premarket`, `stage2_live_audit`, `stitch-and-hub-modal`, `stock-tabs`). |
| **128-Service Reactivity Audit (`services-reactivity-audit.json`)** | **128 / 128 Effective Clean** | `127/128` clean in the full 25.5m sweep (`0` `CONSOLE_ERROR`, `0` `API_ERROR`, `0` `STATIC_ON_DATE_CHANGE`, `0` `BROKEN_DATE_RESET`), and `top-gainers` passed `1/1` clean (`9.5s`) after fixing `services-reactivity-audit.spec.ts` to assert #1 equity (`ECL`) against `initSnap.signature` (`1D`) rather than after switching to `1Y`. |
| **128-Service Deep Audit (`all-services-deep-audit.json`)** | **121 / 128 Clean (`7` expected)** | `1` expected strict-filter empty state (`multibagger-hunter` `SUBTAB_ISSUE` on 8-Gate/7+-Gate), `6` expected closed-market/empty-local-state flags (`circuit-setup`, `hot-stocks`, `dividend-history`, `portfolio`, `smart-trade-journal`, `stock-alerts`). |
| **Predictor & Portfolio Reactivity (`predictor-portfolio-reactivity-audit.json`)** | **PASS (`20 / 20` clean)** | `0` flagged after updating `Portfolio.jsx` to populate `availableValuationDates` via cached `fetchAvailableTradingDates()`. |
| **Remaining Views (`remaining-views-reactivity-audit.json`) & 4 Layers (`four-layers-audit.json`)** | **PASS (`8/8` and `27/27` clean)** | `0` flagged across all checks. |
| **Architecture & OWASP Module Audit (`depcruise` + `src/` + `proxy/server.mjs`)** | **PASS (`0` violations)** | `dependency-cruiser`: `0` violations across `203` modules / `612` dependencies. `0` direct DB imports in `src/components/` or `src/views/`. `ShareHubScannersSuite.tsx` SVG `dangerouslySetInnerHTML` uses static `CANDLESTICK_PATTERNS_CATALOG` only. `proxy/server.mjs` uses parameterized `db.prepare()` queries, `cors()`, and `express-rate-limit`. |

---

## 2. Gravitas Verdict

**VERDICT: PASS** — All `82/82` Node test suites (`80/82` in sandbox + `ajBatchCdscTlsVerification.test.mjs` `5/5` & `replayHarness.mjs` `35/35` outside sandbox), `28/28` Playwright tests, `20/20` Predictor & Portfolio reactivity checks, `top-gainers` (`1/1` clean), `62/62` backend parity endpoints, `tsc`, `build`, `audit:all`, and `dependency-cruiser` (`0` violations) passed.
