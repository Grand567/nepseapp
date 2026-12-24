# Flowchart v3.0 Swing Engine (7–10 Day Profit Booking) — Requirements

## 1. As Is
1. `proxy/telegramNotifier.mjs` (`extract5DayBrokerFlowMetrics`, `auditMultiSessionTrapRisk`, `select5StepSwingPicks`) primarily evaluates **5-day net-sorted** broker accumulation (`>= 55%` retention) and 5-day VWAP gap (`-3.0%` to `+4.5%`). Sorting by net buyers first allows circular wash-trading traps (e.g., `AKJCL` where top gross buyer #58 had `< 30%` retention over 15–35 sessions) to slip past retention gates if a smaller broker shows high net retention.
2. Neither `select5StepSwingPicks` nor `trackBSyndicateEngine.mjs` checks `proxy/data/promoter_lockin_registry.json` or `scrip_fundamentals.promoter_unlock_date` for the `-30d` to `+45d` lock-in unlock cliff (`-15.9%` empirical drawdown).
3. `proxy/trackBSyndicateEngine.mjs:285` queries nonexistent columns (`company_name`, `total_shares`) from `scrip_fundamentals`, failing silently inside `try/catch` and losing `eps_ttm`, `public_float_kitta`, and `promoter_unlock_date`.
4. Neither `proxy/routes/radarRoutes.js` nor the in-app swing screeners (`src/components/StockSelectionScreener.tsx`, `src/components/swing/SwingTradeSelectorView.tsx`) expose the empirically validated 6-Gate Flowchart v3.0 Floor-Turn shortlist (`88.7%` hit rate for `>= +5%` and `66.0%` for `>= +7%` over `T+3..T+10`, `-1.53%` avg DD across `1,729` authentic samples).

## 2. To Be
1. Create a shared, deterministic backend engine `proxy/utils/flowchartV3Engine.mjs` encapsulating:
   - **Promoter Lock-In Expiry Shield**: Cross-references `scrip_fundamentals.promoter_unlock_date` and `proxy/data/promoter_lockin_registry.json`, rejecting stocks within `-30` to `+45` calendar days of lock-in expiry.
   - **15D & 5D Gross-Mover Anti-Wash Audit**: Computes broker metrics ranked by **gross buy volume** (`grossTop3RetentionPct`, `minTop2GrossRetentionPct`) alongside net-hoarder 15D VWAP (`vwap15D`) and BCR3 concentration spread (`bcr3Buy - bcr3Sell`). Rejects circular wash churn when 15D Top-3 gross retention `< 42%` or either of Top-2 gross buyers `< 32%`.
   - **6-Gate Flowchart v3.0 Evaluator & Scorer (`evaluateFlowchartV3Candidate` / `scanFlowchartV3SwingCandidates`)**:
     - Gate 1: Equity & Liquidity (`LTP >= 100`, optional `maxPrice` e.g. `500`, `turnover >= 8,000,000`, `EPS > 0`, Lock-In Shield clear, excludes Mutual Funds / Debentures / Promoters).
     - Gate 2: Dual-Window Gross-Mover No-Wash (`15D GrossTop3Ret >= 38%` strict `42%` in Floor mode, `MinTop2GrossRet >= 28%` strict `32%`).
     - Gate 3: 15D Hoarder Pocket Proximity (`-4.5% <= vwapGap15 <= +3.8%`, Floor-Turn sweet spot `<= +1.8%`).
     - Gate 4: Anti-Exhaustion RSI Sweet Spot (`38 <= RSI(14) <= 65`; Floor-Turn `38..62`; hard veto `RSI > 70`).
     - Gate 5: Wyckoff Volume Dry-Up (`VDU <= 0.65x`), Overhead Upper-Wick Memory (`<= 4` sessions with `>= 38%` upper wick in trailing 10D), and T+2 Anti-Demat-Dump check.
     - Gate 6: Quiet Ignition Turn (`-0.5% <= dayChg <= +4.3%`, `CLV >= 0.50`) + 7–10 Day Execution Ticket (`entryLow`, `entryHigh`, `chaseCap`, `stopLoss`, `target1`, `target2`, `riskRewardRatio`, `modeBadge`).
2. Integrate `flowchartV3Engine.mjs` into:
   - `proxy/telegramNotifier.mjs`: upgrade `auditMultiSessionTrapRisk` (add Promoter Lock-In Expiry + 15D Gross-Mover wash-churn veto), enhance `select5StepSwingPicks` with 15D Gross-Mover & Flowchart v3.0 Floor-Turn priority scoring (favoring `< Rs. 500` clean setups without breaking existing v2 contract/exports), and tag upgraded Telegram headers/summaries accurately.
   - `proxy/trackBSyndicateEngine.mjs`: fix `scrip_fundamentals` SQL query to use live columns (`sector, paid_up_capital, public_float_kitta, promoter_share_pct, public_share_pct, eps_ttm, book_value_per_share, promoter_unlock_date`), enforce Promoter Lock-In Expiry veto, and guard against Top-2 gross buyer wash churn.
   - `proxy/routes/radarRoutes.js`: expose `GET /api/radar/flowchart-v3` (and alias `/api/swing/flowchart-v3`) supporting `?maxPrice=500` (default `500` or `0` for all), returning top Flowchart v3.0 candidates, vetoed traps, and 6-gate telemetry with 60s caching.
   - `src/components/StockSelectionScreener.tsx` & `src/components/swing/SwingTradeSelectorView.tsx`: fetch `/api/radar/flowchart-v3` via `fetchFromBackend` (preserving strict layer isolation) and display an interactive **Flowchart v3.0 (7–10D Swing Engine)** panel/filter showing Floor-Turn candidates (`< Rs. 500` toggle), 15D Gross Retention, 15D Hoarder VWAP gap, RSI, VDU, and 7–10D execution ticket.

## 3. Requirements & Acceptance Criteria
- **FR-1 (Shared Flowchart v3.0 Engine)**: `proxy/utils/flowchartV3Engine.mjs` exports `isInPromoterLockinCliff`, `computeMultiWindowGrossAndNetMetrics`, `evaluateFlowchartV3Candidate`, and `scanFlowchartV3SwingCandidates`.
  - *AC-1.1*: Given an in-memory SQLite DB with a circular wash-churn stock (Top-2 gross buyers retain `< 32%` while #3 net buyer holds `100%`), `evaluateFlowchartV3Candidate` rejects it under `GROSS_MOVER_WASH_CHURN`.
  - *AC-1.2*: Given a stock within `-30` to `+45` days of promoter lock-in expiry, `isInPromoterLockinCliff` flags it and `evaluateFlowchartV3Candidate` rejects it.
  - *AC-1.3*: Given a `< Rs. 500` stock matching all 6 Floor-Turn gates (`EPS > 0`, `15D GrossRet >= 42%`, `MinTop2 >= 32%`, `-4.5% <= Gap15 <= +1.8%`, `38 <= RSI <= 62`, `VDU <= 0.65`, `-0.2% <= dayChg <= +3.5%`, `CLV >= 0.52`), it scores `>= 80`, classifies as `FLOWCHART_V3_FLOOR_TURN`, and emits valid `entryLow..entryHigh`, `chaseCap`, `stopLoss`, `target1`, `target2` with `R:R >= 2.0`.
- **FR-2 (Fix Live Schema & Track B Integration)**: `proxy/trackBSyndicateEngine.mjs` queries valid columns on `scrip_fundamentals`, enforces promoter lock-in veto, and retains compatibility with `tests/testTrackBSpecialTelegramDispatch.test.mjs`.
  - *AC-2.1*: `tests/testTrackBSpecialTelegramDispatch.test.mjs` passes 100%.
- **FR-3 (Telegram Bot Integration)**: `proxy/telegramNotifier.mjs` incorporates Promoter Lock-In Expiry + 15D Gross-Mover anti-wash checks into `auditMultiSessionTrapRisk` and `select5StepSwingPicks`.
  - *AC-3.1*: `tests/testAdaptiveRegimeFlowchartV2.mjs` and `tests/testEliteFloatCorneringFlowchart.mjs` pass 100%.
  - *AC-3.2*: New unit/integration tests verify `select5StepSwingPicks` excludes 15D gross-mover wash traps and scores `< Rs. 500` Flowchart v3.0 candidates cleanly on live/mock DB.
- **FR-4 (Backend API Endpoint)**: `proxy/routes/radarRoutes.js` serves `GET /api/radar/flowchart-v3` cleanly without network calls during offline execution.
  - *AC-4.1*: Endpoint handler returns `{ success: true, methodology: 'FLOWCHART_V3_6_GATE', topPick, candidates, vetoed, totalScanned }` cleanly for both `maxPrice=500` and `maxPrice=0`.
- **FR-5 (In-App Screener UI Integration)**: `StockSelectionScreener.tsx` and `SwingTradeSelectorView.tsx` display the Flowchart v3.0 panel using `fetchFromBackend` (zero DB client imports in UI), clean loading/empty/error states, clickable stock drill-down, and `npm run build` succeeds with zero TypeScript/Vite errors.

## 4. Testing Plan (TDD First)
1. Write failing test suite `tests/flowchartV3Engine.test.mjs` covering:
   - Lock-in cliff veto (`-30d`..`+45d` from registry & DB `promoter_unlock_date`).
   - Gross-mover wash-churn loophole trap rejection (`AKJCL`-pattern synthetic stock with #3 net hoarder at `100%` but Top-2 gross buyers at `20%` retention).
   - Valid Flowchart v3.0 Floor-Turn candidate (`MBJC`/`MNBBL`-pattern) scoring & execution geometry (`R:R >= 2.0`, `chaseCap <= ltp * 1.018`).
   - High-RSI (`> 70`) and extended (`> +4.5%` VWAP gap) chase rejections.
   - `trackBSyndicateEngine.mjs` live schema alignment + lock-in check.
   - `auditMultiSessionTrapRisk` rejecting 15D gross wash trap & lock-in cliff.
   - `radarRoutes.js` `/radar/flowchart-v3` endpoint behavior.
2. Run test -> observe initial FAIL (module not yet implemented).
3. Implement in minimal atomic steps:
   - Step 1: Implement `proxy/utils/flowchartV3Engine.mjs` -> verify engine tests pass.
   - Step 2: Update `proxy/trackBSyndicateEngine.mjs` -> verify Track B + new schema tests pass.
   - Step 3: Update `proxy/telegramNotifier.mjs` -> verify Flowchart v2/v3 + Telegram tests pass.
   - Step 4: Add `/radar/flowchart-v3` to `proxy/routes/radarRoutes.js` -> verify route test passes.
   - Step 5: Integrate UI panel in `src/components/StockSelectionScreener.tsx` and `src/components/swing/SwingTradeSelectorView.tsx` -> run `npm run build`, existing test suites, Playwright smoke verification, and local CodeRabbit review.
