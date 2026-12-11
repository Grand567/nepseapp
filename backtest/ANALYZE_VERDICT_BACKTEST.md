# `/analyze` Verdict Backtest Report: Old vs. New Validated Stack

**Script:** [analyze_verdict_backtest.mjs](file:///c:/Users/Hp/Desktop/Software/nepse%20app/backtest/analyze_verdict_backtest.mjs)  
**CSVs:** [results_analyze_verdict/](file:///c:/Users/Hp/Desktop/Software/nepse%20app/backtest/results_analyze_verdict)  
**Scope:** 278 pure NEPSE equities, 176 sampled sessions (`2023-01-01` to `2026-11-10`, `20,905` live Dots calls), exact `T+1` Open → `T+21` Close (20-session) net return after 5-tier SEBON brokerage, `0.015%` SEBON fee, Rs. `25` DP, and `7.5%` short-term CGT.

---

## 1. Why the Old `/analyze` Verdict Failed Investors

| Old Verdict | 4Y Samples | 4Y Net WR | 4Y Mean 20d | 4Y PF | Blind OOS WR (`24–26`) | OOS Mean 20d | OOS PF |
|---|---:|---:|---:|---:|---:|---:|---:|
| `OLD_STRONG_BUY_DOT` | 283 | 49.8% | +2.17% | 1.94x | 42.9% | -0.13% | 0.95x |
| **`OLD_APPROPRIATE_FLOWCHART`** | **2,366** | **38.8%** | **-0.05%** | **0.99x** | **32.5%** | **-1.87%** | **0.53x** |
| `OLD_ACCUM_RADAR` | 3,810 | 41.8% | +0.01% | 1.00x | 37.9% | -1.17% | 0.67x |
| `OLD_WATCHLIST_EXTENDED` | 815 | 34.5% | -2.13% | 0.68x | 29.1% | -2.82% | 0.58x |
| `OLD_NEUTRAL` | 7,880 | 44.0% | +0.37% | 1.10x | 42.1% | -0.57% | 0.84x |
| `OLD_AVOID_CHURN` | 4,874 | 40.7% | -0.49% | 0.88x | 38.3% | -1.36% | 0.68x |
| `OLD_AVOID_DUMP_SCR3` | 15,760 | 40.5% | -0.56% | 0.86x | 38.1% | -1.55% | 0.61x |
| `OLD_AVOID_ILLIQUID` *(1d turnover)* | 5,376 | 44.3% | +0.51% | 1.14x | 34.0% | -2.21% | 0.43x |

**Proof:** `OLD_APPROPRIATE_FLOWCHART` ("🟢 APPROPRIATE TO INVEST") underperformed even `OLD_NEUTRAL` over 4 years (`-0.05%` vs `+0.37%`) and collapsed to **`32.5%` WR / `-1.87%` mean / `0.53x` PF** in Blind OOS.

---

## 2. New Validated `/analyze` Verdict Stack

| New Verdict | 4Y Samples | 4Y Net WR | 4Y Mean 20d | 4Y PF | Blind OOS WR (`24–26`) | OOS Mean 20d | OOS PF |
|---|---:|---:|---:|---:|---:|---:|---:|
| **`NEW_HIGH_DEMAND_8`** *(Tier B + `S_SD ≥ 85%`)* | **136** | **58.1%** | **+3.76%** | **3.07x** | **42.9%** | **+0.68%** | **1.27x** |
| **`NEW_STRONG_BUY_5`** *(Tier A+/A + `S_SD ≥ 70%`)* | **154** | **47.4%** | **+2.00%** | **1.84x** | 37.5%* | -0.56%* | 0.79x* |
| `NEW_CLEAN_SSD_9` *(all `≥ 85%`, unranked)* | 563 | 39.3% | +0.61% | 1.17x | 32.4%† | -0.60%† | 0.82x† |
| `NEW_CASH_GATE_STANDBY` | 1,061 | 49.9% | +1.32% | 1.55x | 47.6% | +0.10% | 1.04x |
| `NEW_AVOID_DUMP_TRAP` | 21,945 | 40.7% | -0.45% | 0.89x | 38.5% | -1.40% | 0.65x |
| **`NEW_AVOID_ILLIQUID`** *(20d avg turnover)* | 2,428 | 36.1% | -1.80% | 0.56x | **28.6%** | **-3.06%** | **0.28x** |

*\*Note: Fixed 20-day exit only; with the actual **Dots 45d trailing exit** (in [DOTS_VS_SSD_REPORT.md](file:///c:/Users/Hp/Desktop/Software/nepse%20app/backtest/DOTS_VS_SSD_REPORT.md)), `#5` delivered **`66.1%` 4Y WR (`+85.31%`), `64.2%` Blind OOS WR (`+17.28%`), and `76.2%` WR in `2026` (`+15.23%`, `5.68x` PF)**.*  
*†Note: Taking only the **Top-10 ranked `#9 Clean S_SD`** with the **`+1.8%` Pre-Open Gap Cap** delivered **`+203.41%` 4Y (`56.2%` WR, `2.51x` PF) and `+40.72%` Blind OOS (`50.0%` WR, `2.02x` PF)**.*

### Key Design Conclusions Wired into `stockAnalyzeEngine.mjs`
1. **Eliminate `OLD_APPROPRIATE_FLOWCHART` completely** — it had negative expectancy (`-1.87%` OOS).
2. **Switch liquidity gate to 20-day average turnover (`< Rs. 15L`)** — cleanly isolates the worst illiquid traps (`-3.06%` OOS, `0.28x` PF).
3. **Restrict `#9 Clean S_SD` buy verdict strictly to Top-10 ranked (`ssdEntry.rank <= 10`) in `RISK_ON_100`**, enforcing the `+1.8%` gap cap.
4. **Enforce `FastGate_MA20` (`DEFENSIVE_CASH_0` → `STANDBY`)** and use **Dots Trade Plans** (no premature 50% T1 / BE ratchet) for `#5` and `#8`.
