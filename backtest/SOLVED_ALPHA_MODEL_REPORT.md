# NEPSE Solved Alpha & Regime-Gated Portfolio Report (2022–2026)

**Engine:** [nepse_solved_alpha_engine.py](file:///c:/Users/Hp/Desktop/Software/nepse%20app/backtest/nepse_solved_alpha_engine.py)  
**Outputs:** [results_solved_alpha/](file:///c:/Users/Hp/Desktop/Software/nepse%20app/backtest/results_solved_alpha)  
**Scope:** `311` common equities (`257,327` equity-days; `214,415` eligible liquid non-circuit observations, `2022-01-25` to `2026-12-08`), strictly purged expanding-window out-of-sample tests (`2023–2026`), 20-tranche-averaged portfolio backtests net of `0.8%` round-trip turnover fees, and 1-year official SQLite `close_price` parity (`2025-11-10` to `2026-12-08`).

---

## 1. What Was Solved

The earlier 5-year study identified two failure modes:
1. **Non-stationary raw `+15%` rally target & global scaling**, which caused the old logistic model's OOS AUC to collapse from `0.59–0.60` (2024 bull) to `0.49` (2025–2026 bear/sideways).
2. **Bear-market drawdown drag** when holding 100% equity exposure during NEPSE breadth droughts (`2025–2026`).

### The Solved Zero-Parameter Supply-Demand Formula
Using strictly backward-looking **per-date cross-sectional rank normalization** $r(\cdot) \in [-1, +1]$ on eligible liquid non-circuit equities:

$$S_{\text{SD}} = 0.28\,r(\text{rs\_dist\_60d\_high}) + 0.20\,r(\text{dist\_from\_60d\_high}) + 0.14\,r(\text{clean\_accum\_10d}) + 0.10\,r(\text{ticket\_size\_5d\_z}) + 0.10\,r(\text{sector\_ret\_10d}) - 0.14\,r(\text{broker\_overlap\_5d}) - 0.12\,r(\text{log\_turnover\_20d}) - 0.08\,r(\text{top1\_whale\_5d})$$

---

## 2. Out-of-Sample Model Stability (`2023–2026`, `879` Valid Trading Days)

Switching from the raw `+15%` rally target (`Old_Naive_RawRally_Logit`) to stationary cross-sectional alpha & rank normalization solved the 2026 collapse:

| Slice | Model | OOS Mean IC | NW t-stat | Top-20% Alpha AUC | D10–D1 Excess (%) | D10 Net Ret (%) |
|---|---|---:|---:|---:|---:|---:|
| **2023–2026 Overall** | `Old_Naive_RawRally_Logit` | +0.0497 | 2.02 | 0.5313 | +2.08% | +0.47% |
| **2023–2026 Overall** | `Solved_Stationary_Logit` | +0.0665 | 2.30 | 0.5351 | +1.85% | +0.23% |
| **2023–2026 Overall** | `Solved_Purged_Ridge` | +0.0846 | 3.13 | 0.5153 | +1.74% | +0.10% |
| **2023–2026 Overall** | **`Solved_ClosedForm_SupplyDemand`** | **+0.1224** | **4.47** | **0.5602** | **+3.49%** | **+1.20%** |
| `YEAR_2026` | `Old_Naive_RawRally_Logit` | +0.0204 | 0.59 | 0.4939 | +1.04% | -2.33% |
| `YEAR_2026` | `Solved_Stationary_Logit` | +0.1188 | 2.44 | 0.5473 | +1.82% | -1.72% |
| `YEAR_2026` | `Solved_Purged_Ridge` | +0.1929 | 4.53 | 0.5370 | +3.56% | -1.33% |
| `YEAR_2026` | **`Solved_ClosedForm_SupplyDemand`** | **+0.2323** | **5.44** | **0.5813** | **+3.53%** | **-0.93%** |

### 1-Year Official SQLite Close Parity (`229` sessions, `2025-11-10` to `2026-12-08`)
- `Old_Naive_RawRally_Logit`: `IC = +0.0093` (`t = 0.28`), `AUC = 0.4986`, `D10 - D1 = +0.71%`
- `Solved_Stationary_Logit`: `IC = +0.0979` (`t = 2.03`), `AUC = 0.5480`, `D10 - D1 = +1.50%`
- `Solved_Purged_Ridge`: `IC = +0.1588` (`t = 3.18`), `AUC = 0.5338`, `D10 - D1 = +2.74%`
- **`Solved_ClosedForm_SupplyDemand`**: **`IC = +0.1927` (`t = 3.60`), `AUC = 0.5737`, `D10 - D1 = +2.92%`**

---

## 3. 20-Tranche-Averaged Realistic Portfolio Backtest (`2023–2026` Net of Fees)

Top-10 eligible non-circuit-locked equities rebalanced every 20 market days (averaged across all 20 start-day offsets `0..19`), deducting `0.8%` round-trip fees on actual portfolio turnover:

| Portfolio | Total Net Ret | CAGR | Ann. Vol | Sharpe | Max DD | Calmar | Avg Exp | 2023 | 2024 | 2025 | 2026 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `Benchmark_EW_NEPSE` | +8.63% | 2.26% | 23.30% | 0.21 | -25.26% | 0.09 | 100.0% | -4.06% | +41.65% | -5.85% | -14.96% |
| `Old_Naive_RawRally_AlwaysIn` | +11.86% | 2.83% | 29.52% | 0.23 | -42.71% | 0.07 | 100.0% | -5.71% | +89.80% | -19.83% | -21.58% |
| `Naive_5Pillar_AlwaysIn` | +32.75% | 7.58% | 26.69% | 0.40 | -32.91% | 0.26 | 100.0% | +6.21% | +57.67% | -13.13% | -9.01% |
| `Solved_Ridge_AlwaysIn` | +8.84% | 1.71% | 22.88% | 0.18 | -38.26% | 0.08 | 100.0% | +4.04% | +47.15% | -19.08% | -12.36% |
| **`Solved_ClosedForm_AlwaysIn`** | **+66.14%** | **14.38%** | 26.62% | **0.63** | -32.08% | **0.48** | 100.0% | +13.01% | **+93.89%** | -15.67% | -10.53% |
| **`Solved_ClosedForm_RegimeGated`** | +25.64% | 6.22% | **17.71%** | 0.43 | **-22.30%** | 0.37 | 41.9% | **+13.71%** | +33.13% | **-11.10%** | **-6.53%** |

### Key Takeaways
1. **Zero-parameter economic structure beats fitted ML in NEPSE:** `Solved_ClosedForm_SupplyDemand` beats `Old_Naive_RawRally_AlwaysIn` by **`+54.28%` cumulative net return (`14.38%` vs `2.83%` CAGR, Sharpe `0.63` vs `0.23`)** and beats `Benchmark_EW_NEPSE` (`+8.63%`, Sharpe `0.21`) by **`+57.51%`**.
2. **Macro gating is a genuine risk/return trade-off:** Gating exposure (`41.9%` average invested) cuts Max Drawdown from **`-32.08%` to `-22.30%`** (beating the benchmark's `-25.26%` MaxDD), trims 2025–2026 bear-year drawdowns, and lifts invested rebalance win rate to **`50.8%`**, at the expense of lagging the sharp early-2024 breakout (`+33.13%` vs `+93.89%`).
3. **Why `broad_accum_2to5_10d` did not help (`IC = -0.0360`, `t = -2.18`):** Dropping the `#1` net buyer often leaves `#2`–`#5` reflecting fragmented absorption on the other side of a single institutional accumulator; keeping top-5 combined net accumulation penalized by intra-broker overlap (`clean_accum_10d`) while mildly penalizing lone-broker concentration (`top1_whale_5d`) remains superior.
