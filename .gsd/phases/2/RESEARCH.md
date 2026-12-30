---
mode: research
phase: 2
level: 2
title: Competitor Feature Parity & NEPSE Market Implementation Research
status: complete
date: 2026-12-30
baseline: .gsd/phases/1/RESEARCH.md
scope: 31 competitor features across "AD FREE + PREMIUM" (Rs. 560) and "Trader's Zone" (Rs. 1750)
---

# Phase 2 Research — Competitor Feature Parity & NEPSE Market Implementation

**Mode:** `research` | **Phase:** `2` | **Discovery Level:** `2`  
**Objective:** Audit all 31 features from the competitor NEPSE app's two subscription packages against the live Drabyashree NEPSE codebase, define NEPSE-specific statutory and microstructure adaptations (post-April 2026 regime), evaluate performance/tiering architecture, and produce a prioritized implementation roadmap.

---

## Executive Summary

Drabyashree NEPSE **already exposes route IDs for 28 of the 31 competitor features** inside `src/components/ServicesHub.tsx` and has **already landed several critical Phase 1 fixes** in this worktree (including dimensionally consistent `isChurnDistribution`, real `evaluateParallelChannel` & `evaluateVolumeSpread` evaluators, Wilder RSI/ATR/SMA-seeded EMA-20/SMA-200 in `todayDataEngine.mjs`, real `sma20`/`sma50` in `liveData.js`, `bcr3BuyPct` absorption pass-through, `crossVol` mapping in `brokerDominanceEngine.js`, T+2/MTM drawdown fixes in `backtestCore.js`, honest 0-trade empty state in `StrategyLabService.tsx`, and `"Master Quantitative Alpha Engine"` renaming).

However, inspecting the **actual implementations** (not just menu labels) reveals substantial depth, semantic, and NEPSE-adaptation gaps:

| Classification | Count | Features |
|---|---|---|
| **`COMPLETE_REAL`** | **8 / 31** | #1 Broker Analysis, #5 Stocks By Market Cap, #6 Advanced Charts, #10 Price vs Volume, #14 Breakout Stocks, #19 Support & Resistance, #24 Candlestick Patterns, #28 Backtesting |
| **`PARTIAL_NEEDS_UPGRADE`** | **14 / 31** | #4 Hot Stocks, #7 Promoter Shares Unlock, #11 Fundamentals Pro, #12 Zero Sum Floorsheet, #15 Consolidating Stocks, #16 Volume Shockers, #18 Technical Ratings, #20 Players Choices, #22 Circuit Setup, #23 Relative Strength, #25 Trend Signals, #29 Technical Screener, #30 Volatile Stocks, #31 Volume Scan |
| **`SHALLOW_OR_BUGGY`** | **6 / 31** | #2 Broker Favourites, #3 Stockwise Analysis, #8 Mutual Funds Unlock, #9 Dividend Kings, #17 Fresh Indicator Signals, #21 Unusual Trades |
| **`MISSING`** | **3 / 31** | #13 Bulk Mkt Transactions, #26 Divergence Signals, #27 Relative Strength Rating / Ranking |

### Top 5 High-Alpha Findings
1. **3 True Missing Trader's Zone Features**: There is no market-wide **Bulk Market Transactions** screen (only per-scrip `bulkTransactions` inside `proxy/server.mjs:6075,6247,6365`), no dedicated **RSI/MACD/MFI Divergence Signals** scanner across the NEPSE board (only internal ADL/OBV divergence in `accumulationDistributionEngine.ts:316-336,608-670`), and no **IBD-style 1–99 cross-sectional RS Rating** leaderboard (`quantEngine.js:515` only computes a crude clamped single-stock ratio).
2. **Semantic Mismatch on "Mutual Funds Unlock" & "Unusual Trades"**: `MutualFundsService` (`src/components/services.tsx:5206-5390`) tracks closed-end NAV discounts/premiums and guesses `10Y/7Y Scheme` from name substrings — it does **not** track the **5% mutual fund IPO quota 6-month SEBON lock-in unlock calendar**. `unusual-trades` (`src/components/ServicesHub.tsx:597-619`) claims "Block trades above Rs. 1 Crore. Wired to /floorsheet" while actually filtering *total daily scrip turnover* `> 10,000,000`.
3. **Shallow Single-Day Proxies in High-Demand Scanners**: `fresh-indicators` (`ServicesHub.tsx:557-562`) filters `(rsi < 35 || rsi > 65) && pChange > 0` with zero crossover/inflection detection; `dividend-kings` (`ServicesHub.tsx:802-809`) ignores `proxy/data/nepse_all_dividends.json` (197 scrips); `broker-favourites` (`services.tsx:4120,4131`) retains the old `(pChg > 6 && vSurge > 2.2) || pChg > 12` churn veto and clamps dominance to `[20, 95]`.
4. **Zero-Sum Floorsheet & Promoter Data Gaps**: `FloorsheetServiceTab.tsx` does not display an explicit **Zero-Sum Proof panel** (`Σ Buy Kitta === Σ Sell Kitta`, `Δ = 0`) and has a whale-threshold label mismatch (`≥500 kitta / Rs 5L` UI vs `≥200 kitta / Rs 1L` in `floorsheetHubEngine.ts:254`). `proxy/data/promoter_lockin_registry.json` holds only **18 entries**, and `promoterLockinEngine.mjs:115-116` falls back to fabricated `51.0% / 49.0%` ratios for unlisted symbols.
5. **Recommended Monetization/Tiering Model**: Introduce a **server-resolved 3-tier entitlement (`free` | `premium` | `traders_zone`)** mapped cleanly onto `resolveSubscriptionTier.mjs` and `ProGate.jsx`, keeping existing active `pro` license keys grandfathered into `traders_zone` so zero current subscribers lose access.

---

## Questions Investigated

1. **Current Codebase Gap Analysis (31 features):** Audit each feature across `ServicesHub.tsx`, `services.tsx`, `scannerEvaluators.js`, `scanners.js`, `StockDetailModal.jsx`, `StrategyLabService.tsx`, `PromoterSharesService.tsx`, `BrokerFlowDominanceService.tsx`, `TradingViewChartService.tsx`, `FloorsheetServiceTab.tsx`, `FloorSheetTape.jsx`, `candlestickPatterns.js`, `backtestCore.js`, `indicators.js`, `quantEngine.js`, and `proxy/server.mjs`.
2. **NEPSE-Specific Market Rules & Data Reality:** Adapt each feature to NEPSE's post-April 2026 regime (Mon–Fri, ±15% circuit, ±5% pre-open, T+2 settlement / T+3 sellable, 5-slab SEBON fees, CGT, low-float cornering, cross-trades, 3-year promoter / 6-month MF lock-in, dividend book-closure adjustment, Rs. 100 par) and verify actual SQLite schema / `proxy/data/` assets.
3. **Architecture & Performance Integration:** Preserve 0ms tab switching via `retryableLazy`, server-side SQLite precomputation, single-source JSON/API contracts, and evaluate 3-tier vs single-Pro gating in `SubscriptionContext.jsx`, `SubscriptionModal.jsx`, `ProGate.jsx`, and `resolveSubscriptionTier.mjs`.
4. **Prioritized Phased Implementation Roadmap:** Organize into P0 (data/math/semantic trust fixes), P1 (high-alpha missing/weak NEPSE features), and P2 (tiering/UX polish).
5. **Key Risks, Regulatory Disclaimers & Anti-Patterns:** SEBON non-advisory compliance, small-N statistical honesty, and performance budgets.

---

## Phase 1 Remediation Delta (Live Worktree Verification)

Because commit `411cc4c5` / `67421e39` / `7146ee8b` are already applied in this worktree, the following Phase 1 items were **re-verified as FIXED** vs **STILL OPEN**:

- **FIXED in live code:**
  - `proxy/utils/todayDataEngine.mjs:260-310`: Now uses `calculateWilderATR`, `calculateWilderRSI`, `calculateCanonicalEMA(closes, 20)`, `calculateCanonicalSMA(closes, 50/200)` (no longer aliases SMA-20 as `ema_20` or SMA-100 as `sma_200`).
  - `src/utils/liveData.js:1335-1342`: Computes genuine `sma20`/`sma50` from `cachedCloses` when sufficient bars exist.
  - `src/components/services.tsx:457-473`: `isChurnDistribution` now computes `_candleBodyRs = Math.abs(c - o)` in Rupees divided by `_range` in Rupees, removing the `% / Rs.` unit bug and `+6%` circuit false positive.
  - `src/utils/sharedBrokerAggregationEngine.js:1096-1102`: Now passes `bcr3BuyPct` into `evaluateOrderFlowVeto`, enabling the institutional absorption carve-out.
  - `src/utils/brokerDominanceEngine.js:66`: Now reads `raw.crossVol ?? raw.matchedQty ?? raw.crossQty ?? 0`.
  - `src/utils/backtestCore.js:112-227`: Now enforces T+2 settlement (`minHoldBars = 2`), gap-aware SL/TP, calendar-day CGT (`> 365` days = 3.75%), and mark-to-market intraday drawdown.
  - `src/components/StrategyLabService.tsx:266-299`: No longer falls back to hardcoded preset benchmark win rates when 0 trades trigger; uses realized `avgWinPct` / `avgLossPct`.
  - `src/components/ServicesHub.tsx:276,926-937,1167-1169,1197-1208`: Renamed `master-100-profit` label to `Master Quantitative Alpha Engine`; wired `evaluateVolumeSpread` and `evaluateParallelChannel` in `scannerEvaluators.js:744-838`; fixed `pivot-points` color polarity (`R1` rose `#fb7185`, `S1` emerald `#34d399`).
  - `src/utils/calculations.js:35-50`: `adjustForBonusShare` now returns both `economicWacc` (Rs. 0) and `statutoryCdsWacc` (Rs. 100 par) with `options.useCdsParValue`.
  - `src/utils/quantEngine.js:3381-3462`: `evaluateMinerviniTemplate` now uses canonical SMA-50/150/200 and `+30% / -25%` 52W bounds with strict `8/8` labeling.
  - `src/components/StockDetailModal.jsx:3193`: Now maps `'1W': 5, '1M': 22, '2M': 44, '3M': 66, '6M': 132, '1Y': 250`.

- **STILL OPEN in live code (directly affecting Phase 2 features):**
  - `src/components/services.tsx:188,248`: `sliceZScore` assumes `stdDev = avgVolInSlice * 0.5`; `fallbackZScore` fabricates `(fallbackSurge - 1.0) * 2.0`.
  - `src/components/services.tsx:4018-4027,4403-4413`: `BrokerFavouritesService` and `BrokerAnalysisService` still map calendar days (`'1W': 7, '1M': 30, '3M': 90`) instead of Mon–Fri trading sessions (`5, 22, 66`).
  - `src/components/services.tsx:4120-4131`: `BrokerFavouritesService` `isStockChurn` still flags `(pChg > 6 && vSurge > 2.2) || pChg > 12`, and `netDominancePct` clamps to `[20, 95]`.
  - `src/utils/candlestickPatterns.js:748,830,864-868,891-905`: `calculateRsiFromCloses` returns `100` on flat series; Speedometer clamps RSI to `[10, 95]`, falls back to 52W high/low under `Stochastic %K (14)` label, uses `pChange` instead of `+DI/-DI` for ADX direction, and uses `CCI ±25` instead of `±100`.
  - `src/components/ServicesHub.tsx:1167-1169,1213,1783`: `pivot-points` uses live intraday H/L/LTP instead of prior-session H/L/C; `trend-continuation` column says `"EMA20/50 Spread"` while formula/banner use `EMA-20 > SMA-50`; `sniper-kit` subtitle cites `(87.5% WR)` without disclosing `N = 8`.
  - `src/utils/quantEngine.js:731`: Uniform `car < 11.0` penalty applied across BFI tiers instead of Class A `11%`, Class B/C `10%`, Class D `8%`.
  - `src/utils/sharedBrokerAggregationEngine.js:973,977`: Fallback `bcr5BuyPct` still synthesizes `bcr3BuyPct / 0.77` when raw trades are absent.

---

## 31-Feature Competitor Parity Matrix

### Package A: "AD FREE + PREMIUM" (Rs. 560 / package)

| # | Competitor Feature | Existing Route / Module | Status | Gap Summary & Evidence (`file:line`) |
|---|---|---|---|---|
| 1 | **Broker Analysis** | `broker-analysis`, `broker-dominance`, `broker-flow` (`BrokerAnalysisService`, `BrokerFlowDominanceService.tsx`, `BrokerDominanceTab.jsx`) | **`COMPLETE_REAL`** | Authentic VWAP, net kitta, BCR3/SCR3, cross-trade strip (`brokerDominanceEngine.js:66`), live-hours 11:00–15:00 NPT masking guard, absorption veto fix (`sharedBrokerAggregationEngine.js:1096-1102`). Minor gap: `services.tsx:4403-4413` uses calendar days `7/30/90` instead of `5/22/66`. |
| 2 | **Broker Favourites** | `broker-favourites` (`services.tsx:3989-4340`) | **`SHALLOW_OR_BUGGY`** | Default `smart-flow` sub-tab embeds real `BrokerSmartFlowTracker`, but `classic` Broker Favourites view uses calendar days (`services.tsx:4018-4027`), retains stale churn rule `(pChg > 6 && vSurge > 2.2) || pChg > 12` (`services.tsx:4120`), clamps dominance `[20, 95]` (`services.tsx:4131`), and lacks a true **per-broker historical favourites picker** (pick Broker #58 → rank its top accumulated scrips by net kitta/value/holding days). |
| 3 | **Stockwise Analysis** | `stockwise-analysis` (`ServicesHub.tsx:763-767`) | **`SHALLOW_OR_BUGGY`** | Merely renders `UniversalScreener` sorted by `technicalScore` with 1 `Rating` column. Full stockwise deep-dive only opens on click in `StockDetailModal.jsx` — lacks a unified sortable **Technical + Fundamental + Broker Flow + Dividend + Lock-In** snapshot matrix. |
| 4 | **Hot Stocks** | `hot-stocks` (`ServicesHub.tsx:844-848`); sibling `hot-trending-stock` (`ServicesHub.tsx:747-758`) | **`PARTIAL_NEEDS_UPGRADE`** | Simple `pChange > 3 && volumeSurgeRatio > 1.5` sorted by `pChange`. Lacks turnover floor, ±15% circuit-lock tag, RVOL percentile, and catalyst/news link. |
| 5 | **Stocks By Market Cap** | `stocks-by-market-cap`, `stock-capitalization` (`ServicesHub.tsx:768-793`) | **`COMPLETE_REAL`** | Real `marketCap` ranking with Mega (≥50B) / Large (≥20B) / Mid (≥7B) / Small Cap tiers and sector column. Minor gap: show listed-shares source & post-bonus/right adjustment timestamp. |
| 6 | **Advanced Charts** | `advanced-charts` (`TradingViewChartService.tsx:9-210`, `StockCandlestickChart`) | **`COMPLETE_REAL`** | Interactive Lightweight Charts with Entry/SL/TP/S-R levels and NepseAlpha Web Terminal launcher. Minor enhancement: persisted drawing annotations, indicator presets, and multi-symbol compare overlay. |
| 7 | **Promoter Shares Unlock** | `promoter-shares`, `lockin-tracker` (`PromoterSharesService.tsx:26-361`, `GET /api/market/promoter-shares` `proxy/server.mjs:17034`) | **`PARTIAL_NEEDS_UPGRADE`** | Strong UI, dynamic countdowns, supply-shock ratio, and SEBON 3-year rule. Gaps: `proxy/data/promoter_lockin_registry.json` has only **18 entries**; `promoterLockinEngine.mjs:115-116` falls back to fabricated `51.0% / 49.0%` defaults; lacks **local-affected (10%)** & **employee share** lock-in sub-categories. |
| 8 | **Mutual Funds Unlock** | `mutual-funds-unlock` (`services.tsx:5206-5390`, `GET /api/mutual-funds` `proxy/server.mjs:10370-10460`) | **`SHALLOW_OR_BUGGY`** | Shows closed-end fund NAV vs LTP discount/premium, **NOT** the **SEBON 6-month IPO Mutual Fund 5% quota lock-in unlock calendar**! Also `server.mjs:10406-10429` falls back to 23 hardcoded NAVs on ShareSansar 1.5s timeout, and `services.tsx:5355-5362` guesses `10Y/7Y Scheme` from name substrings. |
| 9 | **Dividend Kings** | `dividend-kings` (`ServicesHub.tsx:802-809`); sibling `dividend-history` (`DividendHistoryPanel.tsx`) | **`SHALLOW_OR_BUGGY`** | Filters `eps >= 14 || dividendYield > 3 || bonusShare > 0` on a single snapshot — does **not** use `proxy/data/nepse_all_dividends.json` (197 scrips) or `dividendHistory.js` to rank by **consecutive dividend-paying years, 5Y avg total dividend %, cash vs bonus split, and yield vs 7.5% FD**. |
| 10 | **Price vs Volume** | `price-vs-volume` (`ServicesHub.tsx:850-860`) → `evaluatePriceVolumeConfirm` (`scannerEvaluators.js:521-546`) | **`COMPLETE_REAL`** | Genuine RVOL ≥ 1.25× + OBV/MFI confirmation. Minor note: also surface bearish distribution confirmation (price down + high RVOL) as a toggleable tab. |
| 11 | **Fundamentals Pro** | `fundamentals-pro` (`ServicesHub.tsx:820-828`) | **`PARTIAL_NEEDS_UPGRADE`** | Only filters `pe <= 35 && (eps >= 12 || bookValue >= 90)` with 4 columns (`P/E, EPS, BVPS, P/B`). Missing ROE, sector-relative P/E, BFI CAR/NPL/CD (`fundamentals.js`), YoY/QoQ EPS growth from `scrip_quarterly_history` (`ledgerStore.js:444`), and distributable EPS. |
| 12 | **Zero Sum Floorsheet** | `zero-sum-floorsheet`, `floor-sheet` (`ServicesHub.tsx:871-873`, `FloorsheetServiceTab.tsx:19-437`, `floorsheetHubEngine.ts`) | **`PARTIAL_NEEDS_UPGRADE`** | Real tick-test aggressor, whale filter, self-cross wash toggle, and broker summary. Missing: explicit **Zero-Sum Audit Panel** (`Σ Broker Buy Kitta === Σ Broker Sell Kitta`, `Σ Buy Amt === Σ Sell Amt`, `Δ = 0` verification badge) & reconciles whale threshold mismatch (`≥200 kitta / Rs 1L` in `floorsheetHubEngine.ts:254` vs `≥500 kitta / Rs 5L` label in `FloorsheetServiceTab.tsx:125,187`). |

### Package B: "Trader's Zone" (Rs. 1750 / package — includes Premium)

| # | Competitor Feature | Existing Route / Module | Status | Gap Summary & Evidence (`file:line`) |
|---|---|---|---|---|
| 13 | **Bulk Mkt Transactions** | *None* (only scrip-scoped `bulkTransactions` inside `proxy/server.mjs:6075,6247,6365` & `floorsheetExport.js:343`) | **`MISSING`** | No dedicated market-wide `bulk-transactions` service ID or UI view filtering **single-contract** large prints (`≥ Rs. 5L / 10L / 25L / 1 Cr` or `≥ 1,000 / 5,000 kitta`) across all NEPSE scrips with buyer→seller broker pair, self-cross badge, and `% of daily vol`. |
| 14 | **Breakout Stocks** | `breakout-stocks` (`BreakoutTrapRadar.tsx`), `next-breakouts` (`ServicesHub.tsx:954-964`), `trendline-breakout` (`ServicesHub.tsx:966-974`) | **`COMPLETE_REAL`** | Volatility-buffered breakouts, retest entries, T+2 bull-trap guard, and diagonal trendline breakouts with volume confirmation. |
| 15 | **Consolidating Stocks** | `consolidating-stocks` (`ServicesHub.tsx:524-540`); sibling `consolidating-picks` (`ServicesHub.tsx:545-556`) | **`PARTIAL_NEEDS_UPGRADE`** | `consolidating-stocks` uses a shallow 1-day filter `|pChange| < 1 && volume > 5000`; `consolidating-picks` already uses real multi-day `evaluateConsolidation` BBW squeeze. Should merge/upgrade `consolidating-stocks` to multi-day range contraction (5D/10D/20D range %, BBW ≤ 7.5%, NR7/NR4, volume dry-up). |
| 16 | **Volume Shockers** | `volume-shockers` (`ServicesHub.tsx:467-476`) | **`PARTIAL_NEEDS_UPGRADE`** | Real UI and Z-score sorting, but `services.tsx:188,248` still approximates `sliceZScore = (dailyVol - avg) / (avg * 0.5)` and `fallbackZScore = (surge - 1.0) * 2.0`. Needs true 20D sample stdDev excluding current bar + minimum liquidity floor. |
| 17 | **Fresh Indicator Signals** | `fresh-indicators` (`ServicesHub.tsx:557-562`) | **`SHALLOW_OR_BUGGY`** | Literally `s.rsi != null && (s.rsi < 35 || s.rsi > 65) && s.pChange > 0`! Zero day-over-day **fresh event** detection (RSI crossing 30/50/70 today, MACD signal cross today, EMA-20/SMA-50 cross today, BB band break today, Stoch/MFI cross). |
| 18 | **Technical Ratings** | `technical-ratings` (`ShareHubScannersSuite.tsx:299-499`, `candlestickPatterns.js:730-915`, `GET /api/scanner/technical-ratings` `proxy/server.mjs:17620`) | **`PARTIAL_NEEDS_UPGRADE`** | Strong consensus UI + SQLite backend MA check. Remaining math bugs in `candlestickPatterns.js`: flat RSI returns `100` (`line 748`), RSI clamped `[10, 95]` (`line 830`), 52W range masquerades as `Stochastic %K (14)` (`lines 864-868`), ADX direction uses `pChange` instead of `+DI/-DI` (`line 891`), CCI triggers at `±25` instead of `±100` (`line 900`). |
| 19 | **Support and Resistance** | `support-resistance` (`ServicesHub.tsx:563-596`), `magnetic-support`, `breakable-resistance`, `pivot-points`, `fibonacci-levels` | **`COMPLETE_REAL`** | Multi-touch swing pivot clustering + verified 52W anchors (`evaluateSupportResistanceLevels`). Minor fix: `ServicesHub.tsx:1167-1169` `pivot-points` should use **prior completed session** H/L/C rather than live intraday H/L/LTP. |
| 20 | **Players Choices** | `players-choices` (`ServicesHub.tsx:478-488`) | **`PARTIAL_NEEDS_UPGRADE`** | Real pure-equity + `≥Rs. 50L` turnover + broker filter (`nbar`, `adRatio`, `bcr3BuyPct`, `stealth`). Missing: **multi-session persistence (3D/5D/15D)** counting how many days top-10 institutional brokers held net-buy, operator entry VWAP vs LTP cushion, and cross-trade wash exclusion. |
| 21 | **Unusual Trades** | `unusual-trades` (`ServicesHub.tsx:597-619`) | **`SHALLOW_OR_BUGGY`** | Claims `"Block trades above Rs. 1 Crore. Wired to /floorsheet."` but filters `s.turnover > 10000000` (total daily scrip turnover, not unusual trade anomaly!). Needs statistical anomalies: single print ≥ 5× avg ticket, ticket size Z-score ≥ 2.5σ, closing-15-min spike, cross-trade surge, or abnormal turnover/float ratio. |
| 22 | **Circuit Setup** | `circuit-setup` (`ServicesHub.tsx:489-523`) | **`PARTIAL_NEEDS_UPGRADE`** | Uses April 2026 `±15%` daily limit correctly. Missing NEPSE alpha: **5-depth order book lock queue** (unmet buy/sell kitta from `market_depth_cache`), **consecutive circuit streak** (Day 1 / Day 2 / Day 3+ T+2 trap risk), **approaching circuit zone** (`±9% to ±12%`), and historical circuit reopen rate. |
| 23 | **Relative Strength** | `relative-strength` (`ServicesHub.tsx:621-635`); unused `calculateMansfieldRS` (`quantEngine.js:3494`) | **`PARTIAL_NEEDS_UPGRADE`** | Currently sorts by single-day `rsSpread = pChange - nepsePChange`. `calculateMansfieldRS` already exists in `quantEngine.js:3494` (used only in `setupAnalyzer.js:1724`) — needs to be wired into `relative-strength` with multi-horizon alpha (`1W/1M/3M/6M/1Y`) vs NEPSE & Sector sub-index. |
| 24 | **Candlestick Patterns** | `candlestick-patterns` (`ShareHubScannersSuite.tsx:22-294`, `candlestickPatterns.js:504-729`, `GET /api/scanner/candlesticks` `proxy/server.mjs:17540`) | **`COMPLETE_REAL`** | Full 28-pattern SVG library with 5-bar trend context gating on client. Minor parity note: backend `/api/scanner/candlesticks` only scans 9 single-bar patterns and skips prior-trend gating on Hammer/Shooting Star/Engulfing. |
| 25 | **Trend Signals** | `trend-continuation` (`1209-1218`), `strong-trend` (`1219-1228`), `dow-signals` (`1187-1196`), `ema-scanner`, `ema-sma-scanner`, `macd-signal` | **`PARTIAL_NEEDS_UPGRADE`** | Multiple real trend scanners exist separately, but lack a unified **Trend Signals** consensus view (SuperTrend + EMA stack + ADX/+DI/-DI + Dow HH/HL + freshness `"Flipped Today"` vs `"Trending"`). Minor label fix: `ServicesHub.tsx:1213` says `"EMA20/50 Spread"` while formula/banner use `EMA-20 > SMA-50`. |
| 26 | **Divergence Signals** | *None* (only internal ADL/OBV divergence in `accumulationDistributionEngine.ts:316-336,608-670`) | **`MISSING`** | No dedicated `divergence-signals` scanner for **Regular/Hidden Bullish & Bearish RSI(14) Divergence**, **MACD Histogram Divergence**, or **MFI(14) Divergence** across pivot highs/lows on the NEPSE board. |
| 27 | **Relative Strength Rating / Ranking** | *None* (only single-stock clamped `rsRating` in `quantEngine.js:515`) | **`MISSING`** | No IBD/O'Neil-style **1–99 cross-sectional percentile RS Rating** leaderboard (`0.4×3M + 0.2×6M + 0.2×9M + 0.2×12M` return ranked across all pure NEPSE equities) — also required to properly satisfy Minervini SEPA Criterion #8 (`RS ≥ 70`). |
| 28 | **Backtesting** | `strategy-lab` (`StrategyLabService.tsx`), `backtest-report` (`BacktestReportScreen.tsx`), `backtestCore.js` | **`COMPLETE_REAL`** | T+2 lock, gap-aware SL/TP, MTM drawdown, calendar-day CGT (`>365d` = 3.75%), 5-slab SEBON fees, zero fake 0-trade benchmarks. Minor enhancements: daily equity-curve Sharpe/Sortino verification, corporate-action adjusted backtest OHLC input, and multi-scrip portfolio mode. |
| 29 | **Technical Screener** | `stock-selection-screener` (`StockSelectionScreener.tsx:1-555`), `evaluateCustomStrategyRule` (`scannerEvaluators.js:711`) | **`PARTIAL_NEEDS_UPGRADE`** | Strong scoring-based screener, **but** no user-facing **boolean multi-condition rule builder** (`AND`/`OR` rules across RSI, MACD, EMA/SMA, BBW, RVOL, ADX, Sector, P/E, EPS, Market Cap, BCR3, Lock-In) exposing `evaluateCustomStrategyRule` with saved presets. |
| 30 | **Volatile Stocks** | `volatile-stocks` (`ServicesHub.tsx:722-745`) | **`PARTIAL_NEEDS_UPGRADE`** | Filters 1-day intraday range `(high - low) / ltp >= 3.0%`. Missing **ATR(14)%**, **20D/30D Historical Volatility (HV)**, **Average Daily Range (ADR%)**, and **Beta vs NEPSE** to distinguish sustained swing volatility from single-day spikes. |
| 31 | **Volume Scan** | `volume-scanner` (`ServicesHub.tsx:1158-1161`); sibling `volume-spread` (`926-937`) | **`PARTIAL_NEEDS_UPGRADE`** | `volume-scanner` is just Top-30 raw share count (`b.volume - a.volume`), heavily biasing cheap hydropower stocks. Needs **RVOL (20D)**, **Turnover-weighted volume**, **Volume dry-up / contraction scan** (VCP prep), and **Up-Vol / Down-Vol ratio (10D/20D)**. |

---

## NEPSE-Specific Market Rules & Data Reality

### 1. Post-April 2026 NEPSE Statutory Constraints (Must Govern All 31 Features)
Per `src/utils/nepseRules.js:16-60` and `.gsd/phases/1/RESEARCH.md`:
- **Schedule:** Mon–Fri trading sessions (`1W = 5`, `1M = 22`, `2M = 44`, `3M = 66`, `6M = 132`, `1Y = 250` sessions). Standardize `BrokerFavouritesService` and `BrokerAnalysisService` away from `7/30/90`.
- **Circuit Limits:** `±15.0%` daily limit (effective `2026-04-20`, `±10.0%` for prior historical dates via `resolveEffectiveCircuitPct`), `±5.0%` pre-open (10:30–10:45 NPT), two-tier index halts (`5%` = 15 min, `8%` = day halt).
- **Settlement:** `T+2` rolling settlement / `T+3` demat sellable. Backtests and Circuit Setup trap guards **must** treat Day 0 and Day 1 entries as illiquid against exits.
- **Transaction Costs & Taxes:** 5-slab SEBON brokerage (`0.36/0.33/0.31/0.27/0.24%`, min Rs. 10), `0.015%` SEBON fee, `Rs. 25/leg` CDSC DP fee, CGT (`5.0%` ST ≤365d, `3.75%` LT >365d per codebase Finance Act 2083 schedule — note external gazette verification boundary).
- **Live Broker Masking:** Continuous trading (11:00–15:00 NPT) hides broker IDs on NEPSE floorsheet; all broker-attributed features (`Broker Favourites`, `Players Choices`, `Zero Sum Floorsheet`, `Bulk Mkt Transactions`) must fall back to the latest settled post-close session with an explicit `asOf` banner during market hours.
- **Corporate Actions & Par Value:** Rs. 100 par value statutory CDSC bonus share WACC vs Rs. 0 economic dilution; ex-book-closure price adjustment `(P_cum + R*S) / (1 + B + R)` must be applied before divergence, RS Rating, consolidation, and backtesting windows to prevent false breakdowns/gaps.
- **Pure-Equity Filtering:** Always apply `isPureNepseEquity(s)` so mutual funds, debentures, and promoter scrips (e.g., `NABILP`) do not pollute technical scanners, RS Ratings, or volume shockers.

### 2. Feature-Specific NEPSE Adaptations
- **Mutual Funds Unlock (#8):** Split into two tabs: (a) **NAV Discount / Premium** (closed-end funds vs monthly/weekly NAV) and (b) **IPO 5% MF Quota Lock-In Unlock** (SEBON 6-month post-allotment lock-in expiry calendar with supply-overhang % of public float).
- **Promoter Shares Unlock (#7):** Track **3-year statutory promoter lock-in**, **local project-affected (10%) lock-in**, and **employee quota lock-in** with `unlockSupplyRatio = unlockingShares / publicFloatShares` and T-90/T-30 cliff alert badges.
- **Zero Sum Floorsheet (#12):** Display exact exchange conservation check (`Σ Buy Kitta === Σ Sell Kitta`, `Σ Buy Amt === Σ Sell Amt`, `Δ = 0`), plus separate **Internal Self-Cross (`buyer === seller`)** vs **Arm's-Length External Flow**.
- **Bulk Mkt Transactions (#13) & Unusual Trades (#21):** NEPSE trades have smaller rupee tickets than NSE/NYSE — provide Nepal-calibrated thresholds: **Institutional Print ≥ Rs. 5L (or ≥ 1,000 kitta)**, **Block Deal ≥ Rs. 25L**, **Mega Block ≥ Rs. 1 Cr**, plus **Cross-Trade Wash Flag** and **% of Scrip Daily Volume** (crucial on low-float cornered microfinance/hydropower counters).
- **Players Choices (#20) & Broker Favourites (#2):** Exclude broker-id cross trades before ranking, distinguish **institutional/high-ticket brokers** (e.g., persistent multi-day accumulation with low intraday flip ratio) from **retail/churning brokers**, and display operator VWAP vs LTP spread.
- **Circuit Setup (#22):** Integrate `market_depth_cache` order-book imbalance (unmet Buy Queue ÷ Daily Volume), flag **Consecutive Circuit Day 2+** as high T+2 opening-gap trap risk, and differentiate news/dividend-driven lock vs low-float cornering (BCR3 ≥ 60%).
- **RS Rating (#27) & Relative Strength (#23):** Rank across **pure NEPSE equities only** (min liquidity floor ≥ Rs. 1L/day avg turnover to exclude dormant illiquid scrips jumping on 10-kitta prints) and compare vs both **NEPSE Index** and **Sector Sub-Index** (crucial during hydropower/microfinance rotation cycles).
- **Dividend Kings (#9):** Combine `Bonus % + Cash %` total payout, penalize one-off dividend spikes, distinguish **BFI NRB dividend caps** (CAR/NPL compliance required before payout approval), and display book-closure countdown & historical post-book-closure drop recovery.
- **Divergence Signals (#26):** Require **minimum liquidity** and **corporate-action-adjusted closes** — an unadjusted bonus/right book-closure drop creates massive fake bullish RSI divergence!

### 3. Verified Data Reality (`proxy/data/` & SQLite Schema)
- **Live DB absence in worktree:** `proxy/data/drabyashree_ledger.db` is **not** committed in this worktree (`Test-Path` returned `False`; only `.tmp-shm` / `.tmp-wal` exist). Row counts and live table population must be verified on the Render/local production host.
- **Available SQLite tables** (`proxy/db/ledgerStore.js:256-470`):
  - `daily_stock_summary` (OHLC, `total_volume`, `total_turnover`, `calendar_status`, `tape_scope`) — sufficient for **RS Rating, Divergence Signals, Fresh Indicator Signals, Volatility (ATR%/HV/ADR), Multi-day Consolidation, and Volume Scan**.
  - `daily_broker_ledger` (`buy_vol`, `sell_vol`, `buy_amt`, `sell_amt`, `cross_vol`) — sufficient for **Broker Favourites, Players Choices, and Zero-Sum Broker Conservation**.
  - `floorsheet_contracts` (`contract_no`, `buyer_broker`, `seller_broker`, `kitta`, `rate`, `amount`, `aggressor_side`, `is_internal_cross`, `is_whale_print`) — sufficient for **Bulk Mkt Transactions, Unusual Trades, and exact Zero-Sum Tape Audit**.
  - `market_depth_cache` / `market_depth_history` — supports **Circuit Setup** unmet queue analytics.
  - `scrip_quarterly_history` (`eps`, `bvps`, `pe`, `pbv`, `roe`, `npl`, `car`, `distributable_eps`, `net_profit`) — supports **Fundamentals Pro** QoQ/YoY growth.
- **Bundled static/seed JSONs in `proxy/data/`:**
  - `nepse_all_dividends.json`: **197 scrip keys** (powers Dividend Kings upgrade immediately).
  - `promoter_lockin_registry.json`: **18 entries** (insufficient for full market coverage — needs automated SEBON/ShareSansar sync or CSV import pipeline + MF 6-month unlock records).
  - `ledger_seed_snapshot.json.gz` (6.08 MB), `nepse-1year-market-history.json.gz` (1.29 MB), `today_static_analytics.json.gz` (168 KB), `broker_matrix_latest.json` (8.95 MB).

---

## Architecture, Performance & Tier-Gating Integration

### 1. Performance Architecture (Zero Main-Thread Freeze)
- **Preserve `retryableLazy` + `ErrorBoundary`:** `ServicesHub.tsx:25-78` already lazy-loads heavy workstations (`BreakoutTrapRadar`, `StrategyLabService`, `PromoterSharesService`, `BrokerFlowDominanceService`, `StockSelectionScreener`). Every new view (`BulkTransactionsService`, `DivergenceSignalsService`, `RsRatingLeaderboardService`, `MutualFundsUnlockTab`, `CustomScreenerBuilder`) **must** be its own `retryableLazy` chunk — never added inline to the 7,230-line `services.tsx`.
- **Precompute on Proxy (`todayDataEngine.mjs` / SQLite), Don't Re-Scan in React:**
  - RS Rating (1–99 percentile), Fresh Indicator Crossovers, Divergence Signals, Multi-day Volatility (`ATR%`, `HV20`, `ADR%`), and Multi-day Consolidation (`NR7`, `BBW`, `range10Pct`) require 60–250 bars × ~250 equities. Computing them inside `UniversalScreener` on tab click would freeze the UI thread.
  - **Pattern:** Compute once per EOD/refresh cycle inside `proxy/utils/todayDataEngine.mjs` into `today_static_analytics.json` (single compact payload, gzipped) + expose targeted SQLite endpoints:
    - `GET /api/floorsheet/bulk-transactions?minAmt=&minKitta=&excludeCross=&date=` (queries `floorsheet_contracts` indexed on `trade_date, amount`)
    - `GET /api/floorsheet/unusual-trades?date=&minZ=` (contract ticket-size Z-score + turnover anomalies)
    - `GET /api/floorsheet/zero-sum-audit?date=` (`SUM(buy_vol), SUM(sell_vol), SUM(buy_amt), SUM(sell_amt), delta`)
    - `GET /api/broker/favourites/:brokerId?sessions=5|22|66` (queries `daily_broker_ledger` indexed on `broker_id, symbol`)
    - `GET /api/market/rs-ratings` (precomputed 1–99 IBD percentile + Mansfield RS)
    - `GET /api/market/dividend-kings` (aggregated from `nepse_all_dividends.json` + live LTP yield)
- **Single-Source Payload Rule:** Avoid sending duplicate full JSON arrays (do not duplicate `broker_matrix_latest.json` across endpoints).

### 2. Subscription Tier-Gating Evaluation (`Free` vs `Premium` vs `Trader's Zone`)
Current state (`src/utils/subscription.js:14-142`, `src/context/SubscriptionContext.jsx:23-140`, `src/components/ProGate.jsx:1-160`, `proxy/middleware/resolveSubscriptionTier.mjs:1-86`, `src/components/ServicesHub.tsx:111-147`):
- Today, Drabyashree uses a **binary tier** (`free` vs `pro`) enforced server-side via `resolveSubscriptionTier.mjs` (`x-device-id` → `getServerLicenseStatus`, `Cache-Control: private, no-store`) and client-side via `PRO_SERVICE_IDS` (`ServicesHub.tsx:111-147`).
- Pricing is currently duration-based single tier: `1m = Rs. 499`, `3m = Rs. 1,299`, `12m = Rs. 3,999` (`subscription.js:14-66`).
- **Recommendation — Adopt Optional 3-Tier Schema (`free` | `premium` | `traders_zone`) with Full Backwards Compatibility:**
  - Map competitor feature parity cleanly if launching dual packages:
    - **`free`:** Basic market summary, live board, calculators, IPOs, regulatory hub, glossary, limited previews.
    - **`premium` (Investor Pack — beats Rs. 560 competitor):** Unlocks all 12 Package A features (Broker Analysis, Broker Favourites, Stockwise Analysis, Hot Stocks, Market Cap, Advanced Charts, Promoter & MF Unlock, Dividend Kings, Price vs Volume, Fundamentals Pro, Zero Sum Floorsheet).
    - **`traders_zone` (Full Alpha Pack — beats Rs. 1,750 competitor):** Includes everything in `premium` + all 19 Package B features (Bulk Mkt Transactions, Breakout/Trap Radar, Consolidating, Volume Shockers, Fresh Signals, Technical Ratings, S/R, Players Choices, Unusual Trades, Circuit Setup, RS + RS Rating, Candlesticks, Trend Signals, Divergence Signals, Backtesting, Custom Screener, Volatile Stocks, Volume Scan) + AI/Dual-Tier Sniper workstations.
  - **Migration Rule:** Keep `isPro === true` as true for both `premium` and `traders_zone`, and **grandfather all existing `'pro'` license keys to `'traders_zone'`** in `normalizeSubscription` (`subscription.js:116`) and `resolveSubscriptionTier.mjs:21-26` so existing paying users lose zero access.
  - Add a `requiredTier = 'premium' | 'traders_zone'` prop to `ProGate.jsx` (defaulting to `'premium'`) and replace the flat `PRO_SERVICE_IDS` `Set` with `SERVICE_REQUIRED_TIER: Record<string, 'premium' | 'traders_zone'>`.

---

## Prioritized Phased Implementation Roadmap

### Wave P0 — Trust, Math, Data & Semantic Fixes (Blocking Parity)
1. **Fix `candlestickPatterns.js` Speedometer math:** Flat RSI → `50` (`line 748`), remove `[10, 95]` clamp (`line 830`), require 14 bars for Stochastic %K (or relabel fallback `52W Range Pos`) (`line 864`), compute real `+DI/-DI` direction for ADX (`line 891`), and change CCI trigger to Lambert `±100` (`line 900`).
2. **Fix `services.tsx` timeframe & Z-score leaks:** Switch `BrokerFavouritesService` (`4018-4027`) and `BrokerAnalysisService` (`4403-4413`) to Mon–Fri sessions (`5/22/66`); fix `BrokerFavouritesService` stale churn rule (`4120`) & `[20, 95]` clamp (`4131`); replace synthetic `sliceZScore`/`fallbackZScore` (`188,248`) with true 20D sample stdDev excluding current bar (or `null`).
3. **Fix Floorsheet Zero-Sum threshold & `ServicesHub` labels:** Align whale print threshold (`floorsheetHubEngine.ts:254` vs `FloorsheetServiceTab.tsx:125,187`); fix `pivot-points` (`ServicesHub.tsx:1167-1169`) to use prior-session H/L/C; fix `trend-continuation` `"EMA20/50 Spread"` → `"EMA20/SMA50 Spread"` (`ServicesHub.tsx:1213`); add `N = 8` sample size disclosure to `ServicesHub.tsx:1783` sniper-kit subtitle.
4. **Fix remaining Phase 1 leftovers:** Sector-specific NRB CAR in `quantEngine.js:731` (11% / 10% / 8%); remove synthetic `bcr3BuyPct / 0.77` fallback (`sharedBrokerAggregationEngine.js:973,977`); remove fabricated `51%/49%` default in `promoterLockinEngine.mjs:115-116`.

### Wave P1 — High-Alpha Missing & Weak NEPSE Features
1. **Build Missing #13 `Bulk Mkt Transactions` & Upgrade #21 `Unusual Trades`:** Add indexed SQLite endpoints `/api/floorsheet/bulk-transactions` and `/api/floorsheet/unusual-trades` + lazy-loaded `BulkTransactionsService.tsx` (block size tiers Rs. 5L/25L/1Cr, broker pair, cross-trade wash filter, % daily volume, ticket Z-score anomaly).
2. **Build Missing #27 `RS Rating (1–99)` & Upgrade #23 `Relative Strength`:** Precompute cross-sectional weighted 4-quarter percentile rank (`1–99`) + `calculateMansfieldRS` vs NEPSE & sector sub-index in `todayDataEngine.mjs`; wire into `MinerviniLeaderboard` Criterion #8 and new `RsRatingService.tsx`.
3. **Build Missing #26 `Divergence Signals`:** Create `evaluateDivergences` (corporate-action-adjusted pivot highs/lows, regular & hidden bullish/bearish RSI-14, MACD Hist, MFI-14) precomputed server-side + lazy-loaded `DivergenceSignalsService.tsx`.
4. **Upgrade #17 `Fresh Indicator Signals`:** Precompute yesterday-vs-today crossover events (`RSI 30/50/70 cross`, `MACD signal cross`, `EMA20/SMA50 Golden/Death cross`, `BB break`, `Stoch cross`) in `todayDataEngine.mjs`.
5. **Upgrade #12 `Zero Sum Floorsheet`:** Add explicit `GET /api/floorsheet/zero-sum-audit` reconciliation banner (`Σ Buy Kitta === Σ Sell Kitta`, `Δ = 0`) + self-cross vs arm's-length breakdown.
6. **Upgrade #8 `Mutual Funds Unlock` & #7 `Promoter Shares Unlock`:** Add SEBON 6-month MF 5% quota lock-in unlock tab (separate from NAV discount/premium); expand `promoter_lockin_registry.json` with automated ShareSansar/SEBON sync and remove hardcoded 23-fund NAV fallback.
7. **Upgrade #9 `Dividend Kings` & #2 `Broker Favourites`:** Power `dividend-kings` from `proxy/data/nepse_all_dividends.json` (197 scrips) with consecutive-year streak, 5Y avg yield, and bonus/cash split; add per-broker selector (`#1–#101`) to `BrokerFavouritesService` querying `/api/broker/favourites/:brokerId`.
8. **Upgrade #20 `Players Choices`, #22 `Circuit Setup`, #15 `Consolidating`, #30 `Volatile Stocks`, #31 `Volume Scan`:** Multi-day broker persistence + VWAP cushion; `market_depth_cache` lock queue + consecutive circuit streak; multi-day BBW/NR7 contraction; `ATR(14)% + HV20 + ADR% + Beta`; turnover-normalized RVOL + volume dry-up scan.

### Wave P2 — Screener UX, Unified Views & Tiering Polish
1. **Upgrade #3 `Stockwise Analysis`, #11 `Fundamentals Pro`, #25 `Trend Signals`, #29 `Technical Screener`:** Build unified multi-domain Stockwise table; add QoQ/YoY EPS growth from `scrip_quarterly_history` + sector-relative P/E; unify Trend Signals board with flip-freshness; expose `evaluateCustomStrategyRule` as a visual `AND`/`OR` Custom Screener builder with saved presets.
2. **Optional 3-Tier Subscription Launch:** Implement `tier: 'free' | 'premium' | 'traders_zone'` with server-verified `resolveSubscriptionTier.mjs`, grandfathering existing `pro` keys to `traders_zone`, and update `ProGate.jsx` + `SubscriptionModal.jsx` comparison table.
3. **Add Non-Advisory Disclaimers & Calendar Consistency:** Ensure every new scanner footer includes explicit SEBON non-advisory disclaimer and `asOf` session badge (marking live-hours broker-masked state).

---

## Decisions Made, Patterns, Anti-Patterns & Risks

### Decisions Made
- **Precompute-First Architecture:** All multi-bar cross-sectional scans (RS Rating, Fresh Signals, Divergence, HV20, NR7) run server-side inside `todayDataEngine.mjs` / SQLite — zero full-board loops inside React render paths.
- **Keep Existing Pro Users Whole:** Any tier split into `premium` / `traders_zone` must grandfather existing `pro` licenses to `traders_zone`.
- **Corporate-Action Adjustment Gate:** Divergence, RS Rating, Backtesting, and Multi-day Consolidation **must** consume ex-adjusted OHLC so Rs. 100 bonus/right book-closure drops never trigger false signals.

### Patterns to Follow
- Centralize NEPSE rules in `src/utils/nepseRules.js` (`±15%` post-2026-04-20, `T+2`, `Mon–Fri`).
- Filter equity scanners with `isPureNepseEquity(s)` and liquidity floor `hasActionableNepseLiquidity(s)`.
- Lazy-load every new feature screen via `retryableLazy` + `ErrorBoundary` in `ServicesHub.tsx`.
- Authorize Pro/tier routes strictly via `resolveSubscriptionTier.mjs` with `Cache-Control: private, no-store`.

### Anti-Patterns to Avoid
- Never alias missing indicators (e.g., 52W range as `Stochastic %K (14)`, `pChange` as `ADX` direction, or fabricated `51%/49%` promoter splits).
- Never label total scrip turnover as `"Block trades / Floorsheet unusual trades"`.
- Never mix calendar-day counts (`7/30/90`) into Mon–Fri trading-session queries (`5/22/66`).
- Never append large new React views into `src/components/services.tsx` (already 7,230 lines).
- Never display historical win rates without sample size `N` and out-of-sample date window, or use profit-guaranteeing marketing language.

### Key Risks & Unknowns
1. **Live SQLite Availability (`drabyashree_ledger.db`):** Not present in this git worktree; exact historical depth (how many sessions of `floorsheet_contracts`, `scrip_quarterly_history`, and `market_depth_history` exist in production) could not be verified locally.
2. **External Lock-In & MF Unlock Data Sourcing:** Automated scraping of ShareSansar/SEBON promoter & 6-month MF lock-in disclosures can break on HTML changes or rate-limits; requires caching + admin CSV upload fallback + clear `dataUpdatedAt` timestamp.
3. **Low-Float NEPSE Manipulation Noise:** RS Rating, Unusual Trades, and Circuit Setup can surface cornered micro-caps with <50k public float. Mitigate with mandatory liquidity floors, `BCR3/SCR3` cornering badges, and explicit risk warnings.
4. **Regulatory / SEBON Non-Advisory Compliance:** Screens like `Players Choices`, `Dividend Kings`, `Technical Ratings`, and `Fresh Indicator Signals` must be framed strictly as **algorithmic quantitative filters / educational analytics** — never buy/sell recommendations — with visible disclaimer footers.
5. **External Verification of Sept 2026 CGT (`5.0%/3.75%`):** Unchanged from Phase 1 unknown; codebase enforces `5.0%/3.75%` Finance Act 2083 schedule, which requires independent IRD circular verification outside static code analysis.

---

## Ready for Planning

- All 31 competitor features mapped to exact codebase files & lines (`8 COMPLETE_REAL`, `14 PARTIAL_NEEDS_UPGRADE`, `6 SHALLOW_OR_BUGGY`, `3 MISSING`).
- Phase 1 remediation delta verified directly against live worktree code (no stale findings carried forward).
- SQLite schema tables & `proxy/data/` static assets verified.
- Performance & 3-tier gating integration points documented.
- Phased P0 / P1 / P2 implementation waves ready for `/plan-phase 2`.
