# Practical Playbook & App Integration Requirements

- **Timestamp (UTC):** `20261126T095656Z`
- **Status:** In Progress (Spec-First TDD)
- **Prerequisite Phase:** `20261126T090711Z_dual_tier_unbiased_engine` (Dual-Tier Unbiased Engine & Flowchart v3.0 Sector Fix)

---

## 1. Context & Verified Backtest Ground Truth

Direct production-module backtesting (`scratch/bt_verify_prod.mjs`, executed on real NEPSE market & floorsheet SQLite history) established the following audited out-of-sample statistics:

| Strategy / Channel | 1Y Sample (`N`) | 1Y Net Win Rate | Profit Factor | OOS Holdout | Operational Role in App & Bot |
| --- | --- | --- | --- | --- | --- |
| **Tier-1 Sniper (`dualTierEngine`)** | `8` (`7W / 1L`) | **87.5%** (`Wilson >= 52.9%`) | **6.68x** | `80.0%` (`4W/1L`) | **PRIME BUY** (full target size; auto-arms Exit Guard) |
| **Combined Dual-Tier (Tier-1 + Tier-2)** | `12` (`9W / 3L`) | **75.0%** (`Wilson >= 46.8%`) | **4.71x** | `71.4%` (`PF 20.45x`) | **PRIME BUY / BALANCED** (Tier-2 alone `62.5%`, `PF 3.36x`) |
| **Flowchart v3.0 (`flowchartV3Engine`)** | `242` / `117` | **45.9%** / **44.4%** | `1.13x` / `1.24x` | — | **WATCHLIST ONLY** (radar candidates; NOT auto-buy) |
| **Intraday B58 Early Ignition** | — | **~35.8%** (standalone) | — | — | **EARLY WARNING ONLY** (requires `/analyze` + EOD `/sniper`) |

---

## 2. As-Is vs. To-Be Behavior

### As-Is (Gaps)
1. `select5StepSwingPicks()` and `run5StepSwingSelectionAndDispatch()` in `proxy/telegramNotifier.mjs`, plus the 3:15 PM EOD worker in `proxy/workers.mjs`, promote any top fallback Flowchart pick to `"DRAVYASHREE TACTICAL PRIME SELECTION"`, call `setVerifiedPostMarketPrimePick()`, broadcast `INSTITUTIONAL_ENTRY`, and auto-arm `Exit Guard` (`onTrackHolding`), even when **zero** Tier-1/Tier-2 Dual-Tier Sniper candidates qualify.
2. Intraday `BROKER_58_EARLY_IGNITION` (`proxy/smartAlertEngine.mjs:2231`) and 20D `BREAKOUT` (`proxy/smartAlertEngine.mjs:2799`) notifications surface in Telegram and `src/components/SmartAlertBanner.jsx` with `"Institutional Entry"` styling instead of clearly warning users that intraday spikes are ~36% standalone win-rate early warnings pending `/analyze` and EOD `/sniper` confirmation.
3. UI strings in `src/components/swing/FlowchartV3Panel.tsx` and badge metadata in `proxy/utils/dualTierEngine.mjs` still display earlier exploratory figures (`85.7%` / `6.35x`) rather than the audited production-module figures (`87.5%` / `6.68x` Tier-1, `75.0%` / `4.71x` Combined Dual-Tier, `44.4%–45.9%` Flowchart v3.0 Watchlist).
4. `src/components/Dashboard.jsx` does not directly surface live `/api/radar/dual-tier` Sniper status, Market Regime (`NEPSE >= EMA20` & Breadth %), Cash Preservation banner, or the 4-Step Practical Execution Playbook.
5. Telegram `/start`, `/help`, greeting, and fallback menus do not yet list `/sniper`.

### To-Be (Target Architecture)
All channels (EOD Worker, `/swing`, `/sniper`, Intraday Smart Alerts, Telegram Menus, Dashboard, and Swing Screener) enforce one consistent safety & accuracy contract with zero database access from UI layers.

---

## 3. Functional Requirements

### FR-1: EOD & `/swing` Prime Buy Safety Gate + `/sniper` Discovery
- **FR-1.1 (`proxy/telegramNotifier.mjs`):** `select5StepSwingPicks()` must tag each returned candidate with:
  - `isPrimeBuy: Boolean(c.isDualTierSniper || c.isDualTierBalanced)`
  - `actionTier: c.isDualTierSniper ? 'TIER_1_SNIPER' : c.isDualTierBalanced ? 'TIER_2_BALANCED' : 'WATCHLIST_FALLBACK'`
  - Preserve `allQualified` for fallback watchlist visibility without violating existing contracts.
- **FR-1.2 (`proxy/telegramNotifier.mjs`):** `run5StepSwingSelectionAndDispatch()` must:
  - Auto-arm `onTrackHolding` **ONLY** when `topWinner?.isPrimeBuy === true`.
  - When `topWinner?.isPrimeBuy !== true`, MUST NOT call `onTrackHolding`, and MUST render `DRAVYASHREE WATCHLIST ONLY (0 Tier-1/2 Sniper Buys Today)` with an explicit cash-preservation advisory (`Hold cash / Run /analyze SYMBOL before acting`).
  - Keep `tests/auditTelegramClutterGate.test.mjs` compatibility intact (never emit `'Session: 2026-11-03'` or `'DRAVYASHREE TACTICAL PRIME SLATE'`).
- **FR-1.3 (`proxy/workers.mjs`):** At the 3:15 PM post-market dispatch, only call `setVerifiedPostMarketPrimePick(swingRes.topPick)` and `broadcastAlert({ type: 'INSTITUTIONAL_ENTRY', ... })` when `swingRes?.topPick?.isPrimeBuy === true`. Otherwise keep the verified prime pick unset/cleared or skip Prime broadcast.
- **FR-1.4 (`proxy/telegramNotifier.mjs`):** Document `/sniper` in `/start`, `/help`, greeting handlers, and the fallback command menu.

### FR-2: Intraday Early Warning Honesty (`11:45 AM – 3:00 PM`)
- **FR-2.1 (`proxy/smartAlertEngine.mjs`):** Both `BROKER_58_EARLY_IGNITION` (`processBroker58AlertTrigger`) and 20D `BREAKOUT` (`processBreakoutAlertTrigger`) payloads must include:
  - `isIntradayEarlyWarning: true`
  - `intradayWarningBanner: '⚠️ EARLY WARNING (~36% standalone WR): Run /analyze and wait for EOD /sniper before buying.'`
  - Keep calling `sendTelegramSmartAlert(...)` for routing parity.
- **FR-2.2 (`proxy/telegramNotifier.mjs`):** When formatting/sending intraday Smart Alerts flagged `isIntradayEarlyWarning`, surface the explicit early-warning caution in the Telegram HTML message.
- **FR-2.3 (`src/components/SmartAlertBanner.jsx`):** When `activeAlert.isIntradayEarlyWarning || activeAlert.type === 'BROKER_58_EARLY_IGNITION' || activeAlert.type === 'BREAKOUT'`, render an amber warning pill (`Early Warning • Verify /sniper`) and caution line instead of an emerald `"Institutional Entry"` pill; keep emerald `"Prime Entry"` / `"Institutional Entry"` styling only for confirmed EOD/Prime Sniper alerts.

### FR-3: Audited Metric Sync & Practical 4-Step Playbook Consistency
- **FR-3.1:** Update `proxy/utils/dualTierEngine.mjs`, `proxy/telegramNotifier.mjs`, and `src/components/swing/FlowchartV3Panel.tsx` so every displayed Tier-1 / Combined Dual-Tier / Flowchart v3.0 stat aligns with verified `bt_verify_prod.mjs` figures:
  - Tier-1 Sniper: `87.5%` 1Y Net WR (`6.68x` PF, `OOS 80.0%`)
  - Combined Dual-Tier: `75.0%` 1Y Net WR (`4.71x` PF)
  - Flowchart v3.0 Watchlist: `44.4%–45.9%` WR (`Watchlist Only`)
- **FR-3.2 (`src/components/swing/FlowchartV3Panel.tsx`):** Preserve existing contract strings (`Flowchart v3.0 • 7–10D Engine`, `All Prices`, `< Rs. 500`, `/api/radar/flowchart-v3`) while displaying the synced accuracy stats and a compact Practical 4-Step Execution Guide.

### FR-4: Dashboard First-Class Dual-Tier Sniper Integration
- **FR-4.1 (`src/components/swing/DualTierSniperCard.tsx`):** Create a clean React/TSX component that:
  - Fetches `/api/radar/dual-tier` via `fetchFromBackend` (from `../../utils/liveData`), with mount/sequence safety and zero direct database imports.
  - Displays current Market Regime (`NEPSE >= EMA20` & Breadth %), Tier-1 (`87.5% WR • 6.68x PF`) and Combined Dual-Tier (`75.0% WR • 4.71x PF`) candidate cards with entry/SL/T1/sector pills and click handler to inspect the stock.
  - Displays a distinct **Cash Preservation Mode (`0` Tier-1/2 Sniper Buys Today)** state when no Sniper setups qualify, with a direct button to open the Flowchart v3.0 Screener (`swing-trade-selector`) for manual watchlist research.
  - Renders a compact **4-Step Practical Playbook** checklist (Wait for EOD `/sniper` -> Confirm Regime & Clean Verdict in `/analyze` -> Trade Tier-1/2 Only with SL -> Respect Exit Guard).
- **FR-4.2 (`src/components/Dashboard.jsx`):** Mount `<DualTierSniperCard />` at Section `4A` cleanly without introducing direct DB dependencies or layout regressions.

---

## 4. Non-Functional & Security Constraints
- Strictly obey Layer Isolation: no `better-sqlite3`, Supabase, or DB model imports in `src/`.
- Escape all dynamic HTML strings in Telegram messages via `escapeHtml`.
- Preserve all unrelated docstrings/comments and existing unit/Playwright test assertions.

---

## 5. Acceptance Criteria & Verification Plan
1. **TDD RED -> GREEN (`tests/practicalPlaybookIntegration.test.mjs`):**
   - Assert `select5StepSwingPicks` attaches `isPrimeBuy` and `actionTier`.
   - Assert `run5StepSwingSelectionAndDispatch` suppresses `onTrackHolding` and outputs `WATCHLIST ONLY` + cash-preservation text on non-Sniper fallbacks.
   - Assert `/sniper` appears in Telegram `/help`, greeting, and fallback menus.
   - Assert `processBroker58AlertTrigger` & `processBreakoutAlertTrigger` emit `isIntradayEarlyWarning: true` and `SmartAlertBanner.jsx` handles `isIntradayEarlyWarning` with amber `Early Warning` UI.
   - Assert `dualTierEngine.mjs`, `FlowchartV3Panel.tsx`, and `DualTierSniperCard.tsx` reflect `87.5%` / `75.0%` audited metrics, and `DualTierSniperCard` is mounted in `Dashboard.jsx` without DB imports.
2. **Regression & Build Gates:**
   - Run `tests/dualTierUnbiasedEngine.test.mjs`, `tests/flowchartV3Engine.test.mjs`, `tests/auditTelegramClutterGate.test.mjs`, `tests/testUnifiedTelegramPruning.test.mjs`, `tests/testAdaptiveRegimeFlowchartV2.mjs`, `tests/testEliteFloatCorneringFlowchart.mjs`, `tests/swingTradeSelectorView.test.mjs`.
   - Run `npm run audit:static`, `npm run build`, and Playwright `tests/audit/flowchart-v3.spec.ts`.
