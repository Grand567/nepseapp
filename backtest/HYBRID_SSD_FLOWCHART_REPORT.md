# NEPSE Hybrid Backtest Report: $S_{\text{SD}}$ Selection + Flowchart v2.0 Execution (`2023–2026`)

**Engine:** [nepse_hybrid_ssd_flowchart_backtest.py](file:///c:/Users/Hp/Desktop/Software/nepse%20app/backtest/nepse_hybrid_ssd_flowchart_backtest.py)  
**Outputs:** [results_hybrid_ssd/](file:///c:/Users/Hp/Desktop/Software/nepse%20app/backtest/results_hybrid_ssd)  
**Execution & Frictions:** Next-day entry (`T+1`), `+1.8%` Pre-Open Gap Veto, circuit-lock veto, CDSC `T+2` Demat lock (`sessions_held >= 2`), 5-tier SEBON brokerage + `0.015%` SEBON fee + `Rs. 25` DP fee + `7.5%` short-term CGT, Rs. 2,000,000 starting capital, max 10 slots (`S_SD >= 85th` pct, 5-session cooldown).

---

## 1. Key Discovery: Tight `-3.5%` Stops Hurt $S_{\text{SD}}$, While 20-Day Hold / Wide Trail + `MA20` Breadth Gate Excels

Testing all `3 Exit Modes × 4 Macro Regime Gates` over `2023-01-01` to `2026-12-08` revealed a decisive execution truth:

| Variant | Exit Mode | Regime Gate | Total Net Ret | CAGR | Sharpe | Max DD | Calmar | Trades | Win Rate | Profit Factor | Avg Win / Loss | 2023 | 2024 | 2025 | 2026 |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|
| **`Fixed_20d_Hold + FastGate_MA20`** | 20d Hold | MA20 + Breadth | **+72.67%** | **15.72%** | **0.93** | -17.12% | **0.92** | 325 | 48.3% | **1.54x** | +9.77% / -5.39% | +20.39% | +40.49% | **+0.88%** | **+1.21%** |
| **`Fixed_20d_Hold + HardGate_MA50`** | 20d Hold | MA50 + Breadth | **+71.64%** | **15.53%** | **0.94** | **-16.14%** | **0.96** | 285 | **48.8%** | **1.59x** | +9.77% / -5.21% | **+20.74%** | **+56.89%** | -9.52% | +0.15% |
| `Fixed_20d_Hold + SmoothGate_MA50` | 20d Hold | MA50 (25% floor) | +43.68% | 10.17% | 0.65 | -20.73% | 0.49 | 312 | 48.1% | 1.33x | +9.01% / -5.61% | +15.03% | +41.68% | -10.24% | -1.78% |
| `Fixed_20d_Hold + AlwaysIn_100` | 20d Hold | Always 100% | +24.26% | 5.98% | 0.40 | -35.88% | 0.17 | 445 | 44.9% | 1.13x | +8.74% / -5.81% | +1.06% | +60.10% | -7.41% | -17.05% |
| `Swing_Trail_Uncapped + SmoothGate_MA50` | -6% SL / +8% T1 / 7% Trail | MA50 (25% floor) | +11.80% | 3.03% | 0.31 | -18.53% | 0.16 | 407 | 47.9% | 1.08x | +7.07% / -5.82% | +3.40% | +21.30% | -2.41% | -8.66% |
| `Swing_Trail_Uncapped + HardGate_MA50` | -6% SL / +8% T1 / 7% Trail | MA50 + Breadth | +10.14% | 2.62% | 0.28 | -18.21% | 0.14 | 374 | 48.4% | 1.08x | +6.98% / -5.87% | +1.66% | +19.68% | -2.29% | -7.35% |
| `Flowchart_v2_Exact + FastGate_MA20` | -3.5% SL / +2.2% BE / +15% T2 | MA20 + Breadth | -13.59% | -3.83% | -0.26 | -35.20% | -0.11 | 652 | 41.0% | 0.93x | +6.07% / -4.50% | +11.39% | +6.73% | -10.97% | -18.36% |
| `Flowchart_v2_Exact + AlwaysIn_100` | -3.5% SL / +2.2% BE / +15% T2 | Always 100% | -39.83% | -12.70% | -0.76 | -47.16% | -0.27 | 1,072 | 39.8% | 0.85x | +5.67% / -4.43% | -3.28% | +8.70% | -22.57% | -26.09% |

*(Note: Compounded daily median-stock NEPSE return `Benchmark_EW_NEPSE` over the same `2023–2026` dates was `-59.65%`, `-64.73%` MaxDD; the eligible liquid equal-weight 20-day basket from the prior study returned `+8.63%`.)*

### Why `Flowchart_v2_Exact` Underperformed `Fixed_20d_Hold`
- In [hybrid_5yr_exit_breakdown.csv](file:///c:/Users/Hp/Desktop/Software/nepse%20app/backtest/results_hybrid_ssd/hybrid_5yr_exit_breakdown.csv), **`605` of `1,072` trades (`56.4%`)** in `Flowchart_v2_Exact + AlwaysIn_100` hit the `-3.5%` stop-loss (`-4.62%` net after fees, avg `5.5` sessions), and **`84` trades** exited early on the `+2.2%` ratchet (`+0.89%` net).
- Normal NEPSE swing volatility (`-4%` to `-6%` noise) whipsaws `-3.5%` stops before the 20-day $S_{\text{SD}}$ supply-demand edge resolves, turning `1,072` trades into excessive fee drag (`~0.7%`/round-trip).
- Removing tight intra-hold stops (`Fixed_20d_Hold` with `exp_FastGate_MA20` or `exp_HardGate_MA50`) cut trade count by **~70%** (`285–325` trades), boosted average win to **`+9.77%`**, raised Profit Factor to **`1.54x–1.59x`**, and achieved **`+71.6%` to `+72.7%` net return (`15.5%–15.7%` CAGR, Sharpe `0.93–0.94`, MaxDD `-16.1%` to `-17.1%`)**.

---

## 2. 1-Year Official SQLite OHLCV Verification (`2025-11-11` to `2026-12-09`)

Tested on exact exchange `open_price`, `high_price`, `low_price`, `close_price` during a severe bear year (`Benchmark_EW_NEPSE` median index `-24.35%`, `-27.22%` MaxDD):

| Variant | Total Net Ret | Sharpe | Max DD | Trades | Win Rate | Profit Factor | Avg Exposure |
|---|---:|---:|---:|---:|---:|---:|---:|
| **`Swing_Trail_Uncapped + exp_FastGate_MA20`** | **+3.49%** | **+0.39** | **-10.08%** | 96 | **54.2%** | **1.15x** | 57.0% |
| `Swing_Trail_Uncapped + exp_SmoothGate_MA50` | -0.35% | +0.01 | -11.21% | 87 | 48.3% | 0.98x | 57.3% |
| `Fixed_20d_Hold + exp_FastGate_MA20` | -1.53% | -0.08 | **-7.97%** | 80 | 40.0% | 0.90x | 60.8% |
| `Fixed_20d_Hold + exp_AlwaysIn_100` | -3.38% | -0.12 | -16.54% | 120 | 44.2% | 0.92x | 94.4% |
| `Flowchart_v2_Exact + exp_FastGate_MA20` | -4.41% | -0.38 | -11.68% | 141 | 44.0% | 0.88x | 48.1% |
| `Flowchart_v2_Exact + exp_AlwaysIn_100` | -23.78% | -2.01 | -29.44% | 234 | 41.0% | 0.54x | 85.1% |
| `Benchmark_EW_NEPSE` | -24.35% | -1.80 | -27.22% | — | — | — | 100.0% |

---

## 3. Final Recommended Production Configuration for Drabyashree NEPSE

1. **Selection:** **`S_SD >= 85th` percentile** (`rs_dist_60d_high`, `dist_from_60d_high`, `clean_accum_10d`, `ticket_size_5d_z`, `sector_ret_10d`, minus `broker_overlap_5d`, `log_turnover_20d`, `top1_whale_5d`), liquid (`>= NPR 2M/day`), non-circuit-locked.
2. **Macro Regime Gate:** **`FastGate_MA20`** (`100%` when `mkt_idx > mkt_ma20` & `breadth_ma20 >= 45%`; `50%` when `mkt_idx > mkt_ma20` OR `breadth_ma20 >= 40%` OR `turnover_ratio >= 1.10`; `0%` cash otherwise).
3. **Execution & Exit Rule:**
   - **T+1 Open entry** with `+1.8%` Pre-Open Gap Veto & CDSC `T+2` Demat lock.
   - **Do NOT use `-3.5%` stops or `+2.2%` ratchets** on `S_SD` entries.
   - **Default (`Fixed_20d_Hold` + `FastGate_MA20`)**: Hold the 20-day `S_SD` horizon (`+72.67%` 4-yr net, `15.72%` CAGR, Sharpe `0.93`, MaxDD `-17.12%`, positive in all 4 years `2023–2026`).
   - **Bear-Market Defensive Option (`Swing_Trail_Uncapped` + `FastGate_MA20`)**: `-6.0%` stop-loss, `+8.0%` partial 50% scale-out, and `7.0%` trailing stop up to 25 sessions—generated **`+3.49%` net profit** on official exchange OHLCV during the `-24.35%` 2025–2026 bear year.
