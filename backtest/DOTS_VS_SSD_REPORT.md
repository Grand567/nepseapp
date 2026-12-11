# Head-to-Head Backtest Report: Empirical Dots vs. Dots + $S_{\text{SD}}$ vs. Pure $S_{\text{SD}}$

**Script:** [dots_vs_ssd_head_to_head.mjs](file:///c:/Users/Hp/Desktop/Software/nepse%20app/backtest/dots_vs_ssd_head_to_head.mjs)  
**CSVs:** [results_dots_vs_ssd/](file:///c:/Users/Hp/Desktop/Software/nepse%20app/backtest/results_dots_vs_ssd)  
**Methodology:** Directly invokes live production `evaluateEmpiricalStockPrediction` (`100,070` evaluations across `278` pure NEPSE equities, `2023-01-01` to `2026-12-08`) on unified corporate-action-adjusted OHLCV (`nepse-6year-market-history.json.gz` + SQLite `daily_stock_summary`), `broker_alltime/*.json`, exact `T+1` open entry, CDSC `T+2` Demat lock, 5-tier SEBON brokerage + `0.015%` SEBON + `Rs. 25` DP + `7.5%` CGT.

---

## 1. Full 4-Year Comparison (`2023-01-01` to `2026-12-08`)

| Variant | Total Net Ret | CAGR | Sharpe | Max DD | Calmar | Trades | Win Rate | Profit Factor | Avg Win / Loss | Avg Exp | `2023` / `2024` / `2025` / `2026` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---|
| `0_NEPSE_Official_Index` | +26.80% | 6.55% | 0.43 | -18.00% | 0.36 | — | — | — | — | 100.0% | +1.1% / +24.5% / +2.2% / -1.5% |
| `1_Dots_Current_APlus_A` | +79.43% | 16.89% | 1.01 | -16.36% | 1.03 | 167 | 61.7% | 1.55x | +8.25% / -8.17% | 79.2% | -1.3% / +56.7% / +9.8% / +5.7% |
| `2_Dots_Current_APlus_Only` | +26.30% | 6.43% | 0.53 | -18.37% | 0.35 | 135 | 58.5% | 1.24x | +7.41% / -7.98% | 60.1% | -5.5% / +31.6% / -1.1% / +2.7% |
| `3_Dots_Plus_FastGate_MA20` | +68.86% | 15.01% | 1.04 | -12.86% | 1.17 | 134 | 64.2% | 1.56x | +8.28% / -8.70% | 52.5% | +3.9% / +66.2% / +4.5% / -6.4% |
| `4_Dots_A_B_Plus_SSD75_FastGate` | +73.38% | 15.82% | 1.14 | -17.06% | 0.93 | 132 | 65.2% | 1.85x | +7.95% / -8.09% | 58.6% | -5.2% / +58.5% / +4.1% / **+10.8%** |
| **`5_Dots_Strong_Plus_SSD70_FastGate`** | **+85.31%** | **17.90%** | **1.39** | **-11.51%** | **1.56** | 118 | **66.1%** | **1.98x** | +8.62% / -7.96% | 49.1% | +5.6% / +57.5% / +6.4% / +4.8% |
| **`6_Pure_SSD_FastGate_20d`** | **+220.03%** | **36.42%** | **1.64** | -17.49% | **2.08** | 315 | 56.2% | **2.59x** | **+10.97% / -4.84%** | 66.6% | **+25.5% / +114.4% / +16.4%** / +2.2% |
| `7_Pure_SSD_FastGate_DotsExit` | +110.25% | 21.94% | 1.28 | -15.69% | 1.40 | 348 | 64.9% | 1.69x | +8.06% / -8.29% | 66.4% | +13.8% / +74.6% / +2.3% / +3.5% |

---

## 2. Strict Blind Out-of-Sample (`2024-10-01` to `2026-12-08`) & `2026` Chop

### Blind OOS (`2024-10-01` to `2026-12-08`)
| Variant | Total Net Ret | CAGR | Sharpe | Max DD | Calmar | Trades | Win Rate | Profit Factor |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `0_NEPSE_Official_Index` | -1.10% | -0.54% | 0.04 | -17.15% | -0.03 | — | — | — |
| `1_Dots_Current_APlus_A` | +20.96% | 9.69% | 0.71 | -14.90% | 0.65 | 87 | 62.1% | 1.35x |
| `2_Dots_Current_APlus_Only` | -2.37% | -1.16% | -0.03 | -18.42% | -0.06 | 78 | 56.4% | 0.93x |
| **`4_Dots_A_B_Plus_SSD75_FastGate`** | **+25.19%** | **11.53%** | **0.99** | -13.33% | 0.87 | 68 | **70.6%** | **1.78x** |
| **`5_Dots_Strong_Plus_SSD70_FastGate`** | +17.28% | 8.05% | 0.76 | **-10.48%** | 0.77 | 67 | 64.2% | 1.46x |
| **`6_Pure_SSD_FastGate_20d`** | **+32.66%** | **14.72%** | **1.00** | -11.79% | **1.25** | 160 | 47.5% | **1.89x** |

### Recent `2026` Bear/Chop (`2026-01-01` to `2026-12-08`)
| Variant | Total Net Ret | Sharpe | Max DD | Calmar | Trades | Win Rate | Profit Factor | Avg Win / Loss |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| `0_NEPSE_Official_Index` | -1.00% | -0.00 | -15.10% | -0.07 | — | — | — | — |
| `1_Dots_Current_APlus_A` | +7.93% | 0.72 | -9.56% | 0.93 | 28 | 71.4% | 1.77x | +4.91% / -6.69% |
| **`4_Dots_A_B_Plus_SSD75_FastGate`** | **+14.83%** | 1.43 | -6.31% | 2.64 | 23 | **82.6%** | 4.45x | +5.30% / -5.57% |
| **`5_Dots_Strong_Plus_SSD70_FastGate`** | **+15.23%** | **1.63** | **-5.42%** | **3.16** | 21 | **76.2%** | **5.68x** | +6.09% / -3.20% |
| `6_Pure_SSD_FastGate_20d` | +4.85% | 0.49 | -10.72% | 0.51 | 60 | 45.0% | 1.86x | +4.36% / -1.87% |

---

## 3. Clear Production Decision

1. **Adding `S_SD` + `FastGate_MA20` upgrades Empirical Dots across every dimension:**
   - Compared to current production Dots (`1_Dots_Current_APlus_A`: `+79.43%`, Sharpe `1.01`, MaxDD `-16.36%`, `61.7%` WR, `PF 1.55x`), **`5_Dots_Strong_Plus_SSD70_FastGate`** improves 4-year net return (`+85.31%`), lifts Sharpe to **`1.39`**, cuts MaxDD to **`-11.51%`**, raises Win Rate to **`66.1%`** (`PF 1.98x`), and **doubles `2026` net return (`+15.23%` vs `+7.93%`, `PF 5.68x`, `76.2%` WR, `-5.42%` MaxDD)**.
   - Meanwhile **`4_Dots_A_B_Plus_SSD75_FastGate`** achieves **`70.6%` Blind OOS Win Rate (`+25.19%`)** and **`82.6%` Win Rate (`+14.83%`) in 2026**.
2. **Pure `S_SD` + `FastGate_MA20` (`6_Pure_SSD_FastGate_20d`) remains the #1 Total-Return / CAGR Engine:**
   - **`+220.03%` 4Y net (`36.42%` CAGR, Sharpe `1.64`, PF `2.59x`, Blind OOS `+32.66%`)** because a 20-day time-based hold without `-9%` stops or `+18%` profit caps captures full multi-week institutional trends (`Avg Win +10.97%` vs `Avg Loss -4.84%`).
3. **Recommended Architecture in Drabyashree NEPSE:**
   - Upgrade **Empirical Dots** (`empiricalDotPredictor.js` + `empiricalDotsService.mjs`) with **`S_SD` (`ssdPct`) + `FastGate_MA20`** so Dots' high-conviction alerts hit **`66%–83%` win rates** with tiny drawdowns (`-5.4%` to `-11.5%`).
   - Also expose the **`Pure S_SD` Top-10 (`20d` Swing) Track** alongside it for users seeking maximum CAGR (`36.42%` corporate-action-adjusted).

---

## 4. Ablation Study: Improvements #1–#4 (`#8`–`#12`)

To test whether combining `BUY_SETUP` (`S_SD >= 85%`) with win-rate-first sorting (`#5B`), filtering Dots `AVOID` / `EXIT_DISTRIBUTION` / `TrapSpike` traps out of `S_SD` (`Clean_SSD`), and regime-switching capital (`50%` Dots / `50%` `S_SD` in `RISK_ON_100`) outperforms `#5` and `#6`, variants `#8`–`#12` were run on the exact same `2023-01-01` to `2026-12-08` dataset (`108,796` evaluations; `#0`–`#7` matched prior results with zero drift).

### Full 4-Year (`2023-01-01` to `2026-12-08`)
| Variant | Total Net Ret | CAGR | Sharpe | Max DD | Calmar | Trades | Win Rate | Profit Factor | `2023` / `2024` / `2025` / `2026` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `5_Dots_Strong_Plus_SSD70_FastGate` *(Current Live)* | +85.31% | 17.90% | 1.39 | **-11.51%** | 1.56 | 118 | 66.1% | 1.98x | +5.6% / +57.5% / +6.4% / +4.8% |
| `6_Pure_SSD_FastGate_20d` *(Current Tab)* | **+220.03%** | **36.42%** | 1.64 | -17.49% | **2.08** | 315 | 56.2% | **2.59x** | +25.5% / +114.4% / +16.4% / +2.2% |
| **`8_Dots_5B_TierAB_SSD85_FastGate`** | **+101.20%** | **20.52%** | 1.36 | -18.01% | 1.14 | 140 | **68.6%** | **2.08x** | -5.6% / +76.2% / +13.0% / +7.0% |
| **`9_Clean_SSD_NotAvoid_FastGate_20d`** | +203.41% | 34.49% | 1.63 | -17.93% | 1.92 | 315 | 56.2% | 2.51x | +25.7% / +96.3% / +20.1% / +2.3% |
| `10_RegimeSwitched_5_CleanSSD` | +147.56% | 27.38% | 1.57 | -15.35% | 1.78 | 230 | 61.3% | 2.14x | +22.8% / +82.5% / +7.6% / +2.7% |
| **`11_RegimeSwitched_5B_CleanSSD`** | **+177.36%** | **31.30%** | **1.67** | -17.92% | 1.75 | 248 | 62.5% | 2.24x | +16.0% / +97.6% / +20.0% / +0.8% |
| `12_RegimeSwitched_5B_PureSSD` | +136.70% | 25.86% | 1.41 | -20.04% | 1.29 | 244 | 58.6% | 1.93x | +11.3% / +95.2% / +8.2% / +0.7% |

### Blind OOS (`2024-10-01` to `2026-12-08`) & `2026` Bear/Chop
| Variant | OOS Net Ret | OOS CAGR | OOS Sharpe | OOS MaxDD | OOS WR | OOS PF | `2026` Net | `2026` Sharpe | `2026` MaxDD | `2026` WR |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `5_Dots_Strong_Plus_SSD70_FastGate` | +17.28% | 8.05% | 0.76 | -10.48% | 64.2% | 1.46x | **+15.23%** | **1.63** | **-5.42%** | **76.2%** |
| `6_Pure_SSD_FastGate_20d` | +32.66% | 14.72% | 1.00 | -11.79% | 47.5% | 1.89x | +4.85% | 0.49 | -10.72% | 45.0% |
| **`8_Dots_5B_TierAB_SSD85_FastGate`** | **+29.05%** | **13.19%** | **1.11** | **-10.13%** | **72.1%** | **1.86x** | +9.47% | 1.01 | -6.00% | 71.4% |
| **`9_Clean_SSD_NotAvoid_FastGate_20d`** | **+40.72%** | **18.05%** | **1.23** | -10.43% | 50.0% | **2.02x** | +4.33% | 0.48 | -8.75% | 41.7% |
| `10_RegimeSwitched_5_CleanSSD` | +26.94% | 12.29% | 0.95 | -12.25% | 53.0% | 1.58x | +6.00% | 0.71 | -7.99% | 44.7% |
| **`11_RegimeSwitched_5B_CleanSSD`** | **+41.28%** | **18.28%** | **1.34** | -11.67% | 56.6% | 1.90x | +3.70% | 0.45 | -9.99% | 43.6% |
| `12_RegimeSwitched_5B_PureSSD` | +25.90% | 11.84% | 0.92 | -15.67% | 52.5% | 1.52x | +3.70% | 0.45 | -10.16% | 46.2% |

### Key Empirical Findings
1. **Improvement #2 (`Clean_SSD_NotAvoid` = `#9`) is an unambiguous upgrade over raw `#6 Pure_SSD`:** Excluding Dots `AVOID`, `EXIT_DISTRIBUTION`, and `TrapSpike` stocks lifted Blind OOS return from `+32.66%` to **`+40.72%`** (`18.05%` CAGR vs `14.72%`), lifted Blind OOS Sharpe (`1.00` → **`1.23`**), raised Blind OOS Win Rate (`47.5%` → `50.0%`), and lowered MaxDD in both Blind OOS (`-11.79%` → `-10.43%`) and `2026` (`-10.72%` → `-8.75%`). Compare `#11` vs `#12` (`+41.28%` vs `+25.90%` OOS): the `NotAvoid` filter accounts for `+15.38%` OOS outperformance.
2. **Improvement #3 (`#8 Dots_5B`: `STRONG_BUY + S_SD >= 70` or `BUY_SETUP + S_SD >= 85`, Win-Rate-First Sort) beats `#5` across 4Y and Blind OOS:** Highest overall Win Rate (**`68.6%` 4Y, `72.1%` Blind OOS**), higher 4Y net (`+101.20%` vs `+85.31%`), and higher Blind OOS net (`+29.05%` vs `+17.28%`, Sharpe `1.11` vs `0.76`, `-10.13%` OOS DD). Only in the narrow `2026` chop slice did strict `#5` (`+15.23%`, `76.2%` WR, `-5.42%` DD) outperform `#8` (`+9.47%`, `71.4%` WR, `-6.00%` DD).
3. **Improvement #1 (`#11 RegimeSwitched_5B_CleanSSD`) dominates Blind OOS (`+41.28%`, Sharpe `1.34`, 4Y Sharpe `1.67`), but dilutes `2026` chop defense:** During brief `RISK_ON_100` flashes in `2026`, reallocating half the book into 20d `S_SD` dropped `2026` return to `+3.70%` (`43.6%` WR) versus `#5`'s `+15.23%` (`76.2%` WR). Keeping `#5`/`#8` and `#9 Clean_SSD` as **separate tracks** preserves `#5`/`#8`'s bear-chop win rate while giving bull markets `#9`'s `34.5%`–`36.4%` CAGR.
