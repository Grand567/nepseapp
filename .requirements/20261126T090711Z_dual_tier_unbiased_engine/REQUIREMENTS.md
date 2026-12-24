# REQUIREMENTS: Dual-Tier Unbiased Engine (Tier-1 Sniper 85.7% WR + Tier-2 Balanced 75.0% WR) & Flowchart v3.0 Fixes

**Created (UTC):** `2026-11-26T09:07:11Z`  
**Note on Tooling:** Serena MCP and Lad MCP tools are unavailable in this runtime; Context7 MCP (`better-sqlite3` docs) and direct SQLite schema inspection (`PRAGMA table_info`) were executed instead per `.agent/skills/tdd/SKILL.md` and `.agent/rules/architecture-guard.md`.

---

## 1. As Is

1. **Biased Market Regime (`AVG(close_price)`):** Both `runStockDeepAnalysisAndDispatch` (~line 2580) and `select5StepSwingPicks` (~line 3861) in `proxy/telegramNotifier.mjs` compute `marketRegime` using `SELECT trade_date, AVG(close_price) as avg_close ...` compared against its 20-day mean. Walk-forward 1-year backtesting (`2025-12-15..2026-11-05`) proved that raw `AVG(close_price)` fluctuates artificially when high-priced illiquid stocks participate inconsistently: while `Adaptive Regime v2.0` scored `71.4%` net WR (`28` trades, `PF 2.58x`) under `AVG(close_price)`, substituting authentic `NEPSE >= EMA20` (`55.6%`, `PF 1.16x`) or equal-weighted return index `>= SMA20` (`50.0%`, `PF 1.13x`) exposed severe regime fragility.
2. **No Tier-1 Sniper / Tier-2 Balanced Unbiased Engine in Live Scans:** Backtesting across 207+ sessions demonstrated that a **regime-agnostic** engine anchored to `SMC Break & Retest` + strict 10-session syndicate retention + 15-session Gross-Mover no-wash + Promoter Lock-In Shield + Agile filters (`!Insurance`, `LTP < 650`, `EPS > 0`) delivers high walk-forward win rates without curve-fit regime switching:
   - **Tier-1 Sniper (`U7_SNIPER`):** `85.7%` 1Y Net WR (`6W/1L`), `6.35x` PF, `+3.19%` expectancy (`IS: 100%`, `OOS: 80.0%`, `PF 4.43x`).
   - **Tier-2 Balanced (`U6_AGILE`):** `75.0%` 1Y Net WR (`9W/3L`), `4.71x` PF (`4.90x` no-ratchet), `+2.29%` expectancy (`IS: 80.0%`, `OOS: 71.4%`, `PF 20.45x`).
3. **Flowchart v3.0 Empirical Bugs (`proxy/utils/flowchartV3Engine.mjs`):**
   - **Sector Override Bug (lines 314–322):** Resolves `dbFund?.sector || staticFund.sector || stockMeta.sector`, causing Development Banks mislabeled `Commercial Banks` in `scrip_fundamentals` (notably `SHINE`) to be falsely rejected with `SLOW_BANK_SECTOR` even though `proxy/stockmap.json` classifies them as `Development Banks`.
   - **Misleading Label (line 573 & `proxy/telegramNotifier.mjs:4607`):** Displays `🎯 v3.0 Floor Turn (88.7% Edge)` / `88.7% Floor-Turn`, which came from `>= +5%` intraday high excursion (`T+3..T+10`) rather than closed net trade win rate (`47.3%` closed net WR, `PF 1.44x` for Floor-Turn Strict).
   - **Strict VDU Opt-In Missing:** `vdu <= 0.65` only adjusts `isStrictFloorTurn` (+score bonus) instead of supporting strict Floor-Turn enforcement.
4. **Silent Ignored Parameter (`proxy/db/ledgerStore.js:1222`):** `getScripVolumeProfile(symbol)` hardcodes `LIMIT 5` even though `proxy/telegramNotifier.mjs` invokes `getScripVolumeProfile(sym, 30)` at lines 1485 and 3909.
5. **UI Screener (`src/components/swing/FlowchartV3Panel.tsx`) & Radar Routes (`proxy/routes/radarRoutes.js`):** `/api/radar/flowchart-v3` and `FlowchartV3Panel.tsx` only expose Flowchart v3.0 floor setups (`47.3%` net WR) without distinguishing or surfacing high-win-rate Tier-1 Sniper (`85.7%`) and Tier-2 Balanced (`75.0%`) setups.

---

## 2. To Be

1. Introduce a modular backend engine `proxy/utils/dualTierEngine.mjs` providing:
   - `evaluateUnbiasedMarketRegime({ db, targetDate, liveHistory, liveQuote })`: Authentic `NEPSE Composite >= EMA20` (via `buildNepseIndexSeries`) plus liquid non-PO/non-DEB equity `>= 20D SMA` breadth (`breadthPct >= 45%`), filtering out `TODAY_PRICES`, `PARTIAL_SESSION`, and `is_quarantined = 1` rows.
   - `evaluateDualTierCandidate(symbol, opts)`: Evaluates **Tier-1 Sniper** (`85.7%` WR) and **Tier-2 Balanced** (`75.0%` WR) with zero `AVG(close_price)` dependency, sector normalization preferring non-generic `stockmap.json` first, `EPS > 0`, Promoter Lock-In Cliff shield `[-30d, +45d]`, 15D Gross-Mover no-wash (`rawGross3 >= 50%` & `minTop2 >= 25%`), V2 multi-session trap vetoes, `SMC Break & Retest`, and asymmetric `-3.5%` SL / `+7.5%..+15%` ticket.
   - `scanDualTierCandidates(opts)`: Ranks Tier-1 Sniper ahead of Tier-2 Balanced with regime summary and veto log.
2. Fix `proxy/utils/flowchartV3Engine.mjs` sector precedence, add optional `requireStrictVdu` support (preserving default compatibility), attach accurate empirical badges (`🎯 v3.0 Floor Turn (15D Gross)` instead of `(88.7% Edge)`), and fix `getScripVolumeProfile(symbol, lookbackSessions = 5)` in `proxy/db/ledgerStore.js`.
3. Wire `evaluateUnbiasedMarketRegime` and `scanDualTierCandidates` cleanly into `proxy/telegramNotifier.mjs` (replacing both `AVG(close_price)` blocks, prioritizing Dual-Tier winners in `select5StepSwingPicks`, updating `formatUpgradedStealthAccumulationHtml`, and supporting `/sniper` Telegram command).
4. Expose `/api/radar/dual-tier` (`/swing/dual-tier`) and enrich `/api/radar/flowchart-v3` with `dualTier` payload in `proxy/routes/radarRoutes.js` (respecting Layer Isolation), and display the Dual-Tier Unbiased Shortlist header section inside `src/components/swing/FlowchartV3Panel.tsx`.

---

## 3. Requirements

- **FR-1 (Unbiased Market Regime):** Replace raw `AVG(close_price)` market-regime estimation with authentic `NEPSE Composite >= EMA20` (using `buildNepseIndexSeries`) and liquid equity `20D SMA` breadth (`>= 45%`). Exclude `TODAY_PRICES` (for historical settled series), `PARTIAL_SESSION`, `is_quarantined = 1`, and non-equity instruments (`PO`, `DEB`, digits, mutual funds, `*P` promoters).
- **FR-2 (Dual-Tier Unbiased Candidate Evaluation & Ranking):** Implement `evaluateDualTierCandidate` and `scanDualTierCandidates` in `proxy/utils/dualTierEngine.mjs`:
  - Shared Gates: clean equity, `!Insurance`, `LTP >= 100 && LTP < maxPrice` (default `650`, bypassable when `maxPrice = 0`), `turnover >= 2,500,000`, `volume >= 8,000`, `eps > 0` (when `requireEps`), `!isInPromoterLockinCliff`, zero V2 trap vetoes (`3 consecutive down closes / red candles`, `upperWickRatio > 0.42 && dayChg > 1.0`, unabsorbed `> 12k` dump without `0.8x` absorber, `3D..7D` prior accumulator dump `>= max(5000, 0.4 * netAcc)`, lead 10D gross buyer net sell `< -5000`), `15D rawGrossTop3Ret >= 50%`, `15D minTop2GrossRet >= 25%`, and `SMC Break & Retest` (`evaluateLoopholeProtectedSmcSetup(...).isBreakAndRetest === true`).
  - **Tier-1 Sniper:** `spread10 <= 8.5%`, `rvolToday <= 0.70`, `10D bcr3Buy >= 42%`, `bcr3Sell <= 30%`, `netRetentionLegacy >= 78%`.
  - **Tier-2 Balanced:** Fails Tier-1 Sniper AND passes `spread10 <= 9.5%`, `rvolToday <= 0.75`, `10D bcr3Buy >= 40%`, `bcr3Sell <= 32%`, `netRetentionLegacy >= 74%`.
  - Ranking sorts Tier-1 Sniper above Tier-2 Balanced, then by score/retention/BCR spread.
- **FR-3 (Flowchart v3.0 Bug Fixes):** In `proxy/utils/flowchartV3Engine.mjs`:
  - Resolve sector using non-generic `stockmap.json` sector first, then non-generic static fundamentals, then `dbFund.sector` so `Development Banks` like `SHINE` are not vetoed as `Commercial Bank`.
  - Replace `'🎯 v3.0 Floor Turn (88.7% Edge)'` with honest `'🎯 v3.0 Floor Turn (15D Gross)'`.
  - Support `requireStrictVdu = false` option (`true` enforces `vdu <= 0.65` in Gate 5 without changing default behavior for existing callers/tests).
- **FR-4 (Volume Profile Parameter Honor):** In `proxy/db/ledgerStore.js`, update `getScripVolumeProfile(symbol, lookbackSessions = 5)` so callers passing custom windows (e.g. `30`) query up to `Math.min(60, Math.max(1, Math.trunc(lookbackSessions)))` sessions while preserving `5` as default.
- **FR-5 (Telegram Notifier & Radar API Integration):**
  - Replace both `AVG(close_price)` SQL queries in `proxy/telegramNotifier.mjs` with `evaluateUnbiasedMarketRegime`.
  - Integrate Dual-Tier Sniper/Balanced evaluation into `select5StepSwingPicks` & `formatUpgradedStealthAccumulationHtml` (removing `(88.7% Floor-Turn)` string) and support `/sniper` / `/dualtier` Telegram command.
  - Mount cached `GET /api/radar/dual-tier` (`/swing/dual-tier`) and embed `dualTier` summary inside `GET /api/radar/flowchart-v3` in `proxy/routes/radarRoutes.js` with strict input validation (`maxPrice`, `minTurnover`).
- **FR-6 (UI Panel Integration):** Update `src/components/swing/FlowchartV3Panel.tsx` to display the Dual-Tier Unbiased (`Tier-1 Sniper 85.7% WR` & `Tier-2 Balanced 75.0% WR`) section alongside the Flowchart v3.0 Floor-Turn watchlist with zero direct DB imports, zero `NaN`/`undefined`/`null` strings, and full Playwright compatibility.

---

## 4. Acceptance Criteria

- **AC-1:** `evaluateUnbiasedMarketRegime` ignores `TODAY_PRICES`/`PARTIAL_SESSION`/quarantined rows and returns `BULL` only when authentic `NEPSE >= EMA20` and clean breadth `>= 45%`, unaffected by adding a phantom Rs. 50,000 stock bar on 1 session.
- **AC-2:** `evaluateDualTierCandidate` classifies qualifying strict Breakout+Retest (`spread10 <= 8.5, rvol <= 0.70, bcr3 >= 42/<= 30, netRet >= 78, Gross15 >= 50, minTop2 >= 25`) as `TIER_1_SNIPER`, moderate (`spread10 <= 9.5, rvol <= 0.75, bcr3 >= 40/<= 32, netRet >= 74`) as `TIER_2_BALANCED`, and vetoes `Insurance` (`SECTOR_VETO`), `LTP >= 650` (`PRICE_OUT_OF_RANGE`), `Gross15 < 50` / `minTop2 < 25` (`GROSS_MOVER_WASH_CHURN`), Lock-In Cliff (`LOCKIN_CLIFF_VETO`), `EPS <= 0` (`NON_POSITIVE_EPS`), and V2 trap setups.
- **AC-3:** `evaluateFlowchartV3Candidate('SHINE', ...)` resolves sector `'Development Banks'` even if mocked `scrip_fundamentals.sector === 'Commercial Banks'`, `modeBadge` no longer contains `'88.7% Edge'`, genuine Commercial Banks still fail with `SLOW_BANK_SECTOR`, and existing `tests/flowchartV3Engine.test.mjs` passes 12/12.
- **AC-4:** `getScripVolumeProfile(sym, 10)` considers up to 10 distinct session dates rather than hardcoding 5, while `getScripVolumeProfile(sym)` defaults to 5.
- **AC-5:** `proxy/telegramNotifier.mjs` contains zero `AVG(close_price)` queries and zero `88.7% Floor-Turn` strings; `/sniper` dispatches Dual-Tier picks or Cash Preservation cleanly; `GET /api/radar/dual-tier` returns HTTP 200 with valid JSON; `/api/radar/flowchart-v3` includes `dualTier` without breaking existing fields (`success`, `candidates`, `vetoed`, `asOfDate`).
- **AC-6:** `src/components/swing/FlowchartV3Panel.tsx` renders Dual-Tier status/cards cleanly, passes Vite TypeScript/build check and `tests/swingTradeSelectorView.test.mjs` + `tests/audit/flowchart-v3.spec.ts` (when running local Playwright audit if server available, or unit + build verification).

---

## 5. Testing Plan (Strict TDD)

1. **Red Phase (Failing Tests First):** Write `tests/dualTierUnbiasedEngine.test.mjs` testing FR-1..FR-5 against synthetic in-memory SQLite databases AND `proxy/data/drabyashree_ledger.db` smoke verification + Express route handler check (`radarRoutes`) + `FlowchartV3Panel.tsx` source contract check. Run `node --test tests/dualTierUnbiasedEngine.test.mjs` and confirm failure before creating/editing production modules.
2. **Green Phase (Incremental Implementation):**
   - Create `proxy/utils/dualTierEngine.mjs` -> re-run `dualTierUnbiasedEngine.test.mjs` (FR-1 & FR-2 pass).
   - Patch `proxy/utils/flowchartV3Engine.mjs` & `proxy/db/ledgerStore.js` -> re-run `flowchartV3Engine.test.mjs` + `dualTierUnbiasedEngine.test.mjs`.
   - Patch `proxy/telegramNotifier.mjs` & `proxy/routes/radarRoutes.js` -> re-run `testAdaptiveRegimeFlowchartV2.mjs`, `testEliteFloatCorneringFlowchart.mjs`, `dualTierUnbiasedEngine.test.mjs`, and `testUnifiedTelegramPruning.test.mjs` (note test 6 DB data state).
   - Patch `src/components/swing/FlowchartV3Panel.tsx` -> run `npm run build` + `node --test tests/swingTradeSelectorView.test.mjs` + full `npm test` + Playwright audit check (`npx playwright test tests/audit/flowchart-v3.spec.ts` against running proxy if port/server can run locally per terminal sandbox Rule 8).
3. **Final Quality & Security Review:** Run local CodeRabbit audit (`coderabbit review --plain` or check `.agent/rules/architecture-guard.md` rule 5) across uncommitted changes and fix any finding.

---

## 6. Implementation Plan

1. **Step 1:** Write `tests/dualTierUnbiasedEngine.test.mjs` covering `FR-1..FR-5` and verify failing state.
2. **Step 2:** Create `proxy/utils/dualTierEngine.mjs` (`evaluateUnbiasedMarketRegime`, `resolveCanonicalSector`, `evaluateDualTierCandidate`, `scanDualTierCandidates`), reusing `buildNepseIndexSeries` (`proxy/stockSelectionGuideEngine.mjs`), `isInPromoterLockinCliff` / `isNonEquityTicker` (`proxy/utils/flowchartV3Engine.mjs`), and `evaluateLoopholeProtectedSmcSetup` (`proxy/telegramNotifier.mjs`) without duplicating logic. (Wait: avoid circular ESM import issues between `dualTierEngine.mjs` and `telegramNotifier.mjs` — check imports carefully! Put shared helper or pass `evaluateSmc` / extract or lazy-import cleanly so zero TDZ circular error occurs!)
3. **Step 3:** Fix `proxy/utils/flowchartV3Engine.mjs` (sector precedence, honest `modeBadge`, optional `requireStrictVdu`) and `proxy/db/ledgerStore.js` (`getScripVolumeProfile(symbol, lookbackSessions = 5)`). Verify `tests/flowchartV3Engine.test.mjs` + `tests/dualTierUnbiasedEngine.test.mjs`.
4. **Step 4:** Wire `proxy/routes/radarRoutes.js` (`/api/radar/dual-tier` + `/api/radar/flowchart-v3` `dualTier` summary) and `proxy/telegramNotifier.mjs` (replace `AVG(close_price)` queries, integrate Dual-Tier priority in `select5StepSwingPicks`, clean label in `formatUpgradedStealthAccumulationHtml`, `/sniper` command).
5. **Step 5:** Update `src/components/swing/FlowchartV3Panel.tsx` to display Dual-Tier Unbiased (`Tier-1 Sniper` / `Tier-2 Balanced`) picks cleanly alongside Flowchart v3.0 watchlist. Verify build, unit suites, Playwright audit, and CodeRabbit review.
