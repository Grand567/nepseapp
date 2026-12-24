# NEPSE 5-Year Empirical Causality Report (2022–2026)

**Script:** [nepse_5yr_causality_backtest.py](file:///c:/Users/Hp/Desktop/Software/nepse%20app/backtest/nepse_5yr_causality_backtest.py)  
**Outputs:** [results_5yr_causality/](file:///c:/Users/Hp/Desktop/Software/nepse%20app/backtest/results_5yr_causality)  
**Dataset:** `311` common equities (`104` debentures, mutual funds, and promoter shares excluded from `415` files in `proxy/data/broker_alltime/`), **`257,041` equity-days** across **`1,121` market sessions** (`2022-01-25` to `2026-12-08`), with **`214,195` eligible liquid non-circuit observations** (`>= NPR 2,000,000` 20d avg turnover). Forward returns use market-calendar alignment, corporate-action gap masking (`263` gaps flagged), and `-0.8%` (`0.008`) round-trip trading costs.

---

## 1. What Actually Causes Stocks to Move Upwards in NEPSE

### A. Simultaneous Multivariate Causality (20-Day Fama-MacBeth OLS, `1,081` days)
Controlling for all 14 non-collinear factors simultaneously isolates **independent** causal drivers from correlated proxies:

| Factor | Mechanism | Slope (bps / +1 SD) | Newey-West t-stat | % Days Positive | Verdict |
|---|---|---:|---:|---:|---|
| `dist_from_60d_high` | Proximity to 60d High (low overhead supply) | **+66.39** | **+3.26** | 69.2% | **#1 Primary Structural Driver** |
| `clean_accum_10d` | 10d Top-5 Broker Net Accum (churn-adjusted) | **+29.67** | **+3.06** | 60.0% | **#1 Independent Floorsheet Driver** |
| `ticket_size_z` | 30d Trade-Size Z-Score (block/whale sizing) | **+20.60** | **+3.28** | 57.6% | **Strongest t-stat Institutional Footprint** |
| `sector_ret_20d` | 20d Leave-One-Out Sector Momentum | **+25.79** | +1.82 | 52.0% | **Earliest Macro/Rotation Tailwind** |
| `vcp_vol_tightness` | 10d vs 40d Volatility Contraction | +8.95 | +1.07 | 57.0% | Supporting base only (weak alone) |
| `rs_20d` | 20d Relative Strength | -0.31 | -0.01 | 46.0% | Absorbed by `dist_from_60d_high` |
| `ret_5d` | 5d Short-Term Chasing | -5.55 | -0.67 | 49.4% | Not an independent driver |
| `rvol_20d` | Relative Volume Surge | -9.08 | -1.17 | 45.9% | Volume without structure/accum fades |
| `log_turnover_20d` | Turnover Size Effect | **-39.90** | **-2.52** | 39.7% | Crowded mega-turnover names lag |
| `accum_persistence_10d` | Positive Accum Day Count | **-24.31** | **-2.77** | 40.1% | Frequent tiny net-buys without size revert |
| `top1_whale_5d` | Single-Broker Cornering | **-32.92** | **-3.22** | 43.7% | Single-broker concentration reverses once controlled |
| `broker_overlap_ratio` | Intra-Broker Churn / Wash Ratio | **-21.12** | **-3.37** | 39.5% | **#1 Negative Microstructure Trap** |

---

### B. Top Univariate Single-Factor Predictors (`20d` Horizon, `1,077`–`1,092` days)

| Pillar | Feature | Mean Daily IC | NW t-stat | Q5-Q1 Excess (%) | Q5 Net Ret (%) | Q5 vs Q1 Rally Rate (%) |
|---|---|---:|---:|---:|---:|---:|
| Relative Strength | `rs_dist_60d_high` | **+0.1087** | **+4.12** | +2.08% | +0.16% | 8.36% vs 7.36% |
| Price Structure | `dist_from_60d_high` | **+0.0955** | **+3.34** | +1.81% | -0.03% | 8.24% vs 7.66% |
| Price Structure | `close_vs_ma50` | +0.0567 | +2.14 | +1.81% | +0.09% | 10.39% vs 6.90% |
| Price Structure | `close_vs_ma20` | +0.0518 | +2.15 | +1.67% | -0.13% | 10.12% vs 6.95% |
| Broker / Floorsheet | `top1_whale_5d` | +0.0443 | +2.50 | +0.73% | -0.53% | 7.66% vs 7.59% |
| Sector Rotation | `sector_ret_10d` | +0.0350 | +1.52 | +1.23% | -0.38% | 8.41% vs 5.75% |
| Broker / Floorsheet | `ticket_size_z` | +0.0202 | +2.51 | +0.68% | -0.42% | 8.88% vs 6.57% |
| Broker / Floorsheet | `top5_net_accum_1d` | +0.0185 | +2.47 | +0.83% | -0.37% | 8.48% vs 6.53% |
| Broker / Floorsheet | `buyer_vwap_prem_5d` | -0.0165 | -1.99 | +0.02% | -0.82% | 9.04% vs 7.57% |
| Volume & Liquidity | `log_turnover_20d` | **-0.0501** | **-2.24** | -1.05% | -1.37% | 7.37% vs 8.42% |
| Broker / Floorsheet | `broker_overlap_ratio` | **-0.0629** | **-4.29** | -0.97% | -1.38% | 7.78% vs 7.62% |

*(Note: At `5d`, `rs_dist_60d_high` reaches `NW t = 5.19`, `top5_net_accum_1d` reaches `NW t = 4.17`, `buyer_vwap_prem_5d` hits `NW t = -5.36`, and `broker_overlap_ratio` hits `NW t = -7.03`.)*

---

## 2. Pillar Alignment & Broker Ablation (`20d` Net Returns)

| Regime | Observations | Avg 20d Net Ret (%) | Avg 20d Excess Ret (%) | +15% Rally Hit Rate (%) |
|---|---:|---:|---:|---:|
| Baseline (All Eligible Liquid Equities) | 206,241 | -0.76% | +1.59% | 7.19% |
| Low 5d Return + Tight Vol (Quiet Base Alone) | 38,818 | -1.32% | +1.16% | 6.45% |
| Price Structure Trend Only (Top 30%) | 31,216 | -0.08% | +2.19% | 6.86% |
| Broker Accumulation Only (Top 30%) | 52,510 | -0.40% | +1.93% | 8.64% |
| Relative Strength Only (Top 30%) | 54,923 | -0.03% | +2.37% | 8.19% |
| Non-Broker 4 Pillars (PriceTrend + Vol + RS + Sector >=70%) | 2,421 | -0.00% | +2.37% | 7.72% |
| **ALL 5 Pillars (+ Broker >=70%)** | **1,093** | **+0.70%** | **+2.95%** | **8.78%** |
| Trap Check: Chasing Hot 5d Spike (Top 20% `ret_5d` + `rvol_20d`) | 17,545 | -0.38% | +2.05% | 10.20% |

Adding the Broker Accumulation pillar on top of Price Structure + Volume + RS + Sector improves 20-day net returns from **`0.00%` to `+0.70%`** (`+58 bps` excess return) and raises the +15% rally hit rate from **`7.72%` to `8.78%`**.

---

## 3. Chronological Pre-Rally Sequence (`1,735` Cooled-Down Rallies, `t-20` to `t-1`)

1. **`t-20` to `t-10` — Sector Rotation Leads First:** `sector_ret_20d` climbs steadily from `50.54` percentile at `t-20` to its peak of **`54.32`** percentile at `t-10`.
2. **`t-12` to `t-8` — Relative Volume & RS Ignition:** `rvol_20d` surges from `51.21` (`t-20`) to **`54.28`** (`t-8`), while `rs_20d` rises from `51.14` (`t-20`) to **`54.45`** (`t-2`).
3. **`t-6` to `t-1` — Steady Multi-Broker Persistence:** `accum_persistence_10d` holds elevated at `52.0`–`52.4` percentile while short-term `ret_5d` cools back down to `49.82` by `t-1` right before the rally triggers. Meanwhile, `top1_whale_5d` stays below median (`44.67`–`47.22`), confirming true sustainable rallies are **not** single-broker cornering plays.

---

## 4. Regime Stability, Walk-Forward OOS, & 1-Year Official OHLCV Parity

- **Bull vs Bear/Sideways:** `rs_dist_60d_high` works in both **Bull** (`IC = +0.1207`, `t = 2.84`, `232` days) and **Bear/Sideways** (`IC = +0.1054`, `t = 3.42`, `850` days). By contrast, `asymmetry_5d` flips sign across regimes (`+0.0685` in Bull vs `-0.0381` in Bear/Sideways; `+0.1337` in 2024 vs `-0.1169` in 2026).
- **Purged Walk-Forward OOS (L2 Logistic Regression):** OOS ROC-AUC was **`0.6000`** in 2024 (`14.59%` rally rate), **`0.5318`** in 2025 (`4.67%` rally rate), and **`0.5140`** in 2026 (`1.64%` rally rate).
- **1-Year Official SQLite Close vs VWAP Parity (`229` overlapping sessions, `2025-11-10` to `2026-12-08`):**
  - `rs_dist_60d_high`: Official Close `IC = +0.2123` (`t = 3.92`) vs VWAP `IC = +0.2010` (`t = 3.81`)
  - `dist_from_60d_high`: Official Close `IC = +0.2011` (`t = 3.45`) vs VWAP `IC = +0.1908` (`t = 3.34`)
  - `broker_overlap_ratio`: Official Close `IC = -0.0698` (`t = -2.05`) vs VWAP `IC = -0.0668` (`t = -1.99`)
