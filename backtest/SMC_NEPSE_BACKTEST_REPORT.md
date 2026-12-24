# SMC / ICT Concepts Deterministic Backtest — Drabyashree NEPSE

- **Period:** `2023-01-01` to `2026-12-23` (909 trading sessions)
- **Blind OOS Split:** `2024-10-01` onwards
- **Universe:** 277 pure NEPSE equities with avg 20d turnover ≥ NPR 15 Lakhs
- **Execution:** Strictly causal pivots (`L=5, R=3`), `T+1 Open` fill (+0.15% slippage each leg), circuit-lock entry & exit guards (±10% pre-2026-04-01, ±15% post-2026-04-01), **T+2 settlement exit lock**, 5-tier SEBON brokerage + 0.015% SEBON fee + Rs. 25 DP charge + 7.5% short-term CGT
- **Portfolio Sim:** 10 equal-weight slots, Rs. 20,00,000 starting capital, risk-free rate 6.5%

## 1. Fixed-Horizon Event Study (Net % Returns After All Fees & CGT)

| Signal | N (20d) | Win% | Avg 10d | Avg 20d | Avg 40d | Med 20d | PF | Sharpe | OOS N | OOS 20d% | Bull 20d% | Bear 20d% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Baseline A: All Liquid Stocks (5d sample) | 37575 | 39.9% | -0.82% | -0.56% | 0.15% | -1.84% | 0.86 | -0.35 | 22829 | -1.57% | -1.66% | -0.33% |
| Baseline B: EMA20>EMA50 + RSI(45-70) | 13062 | 39.0% | -0.69% | -0.46% | 0.17% | -2.47% | 0.90 | -0.28 | 6586 | -1.98% | -1.94% | 0.31% |
| Baseline C: Broker Accum (BCR3>=48, SCR3<30) | 1200 | 46.1% | 0.20% | 1.16% | 3.24% | -0.55% | 1.39 | 0.21 | 788 | -0.53% | -1.37% | 1.45% |
| SMC: Raw Bullish BOS | 3719 | 38.1% | -0.81% | -0.45% | -0.20% | -2.94% | 0.91 | -0.25 | 1986 | -3.17% | -0.75% | -0.19% |
| SMC: Bullish BOS + Broker Accum | 1300 | 39.4% | -0.36% | -0.17% | 0.49% | -2.63% | 0.97 | -0.18 | 682 | -2.80% | -0.49% | 0.04% |
| Control: Bullish BOS + Broker Dump | 264 | 36.0% | -1.49% | -0.89% | -0.27% | -2.23% | 0.79 | -0.48 | 154 | -3.53% | -1.22% | -0.68% |
| SMC: Counter-Trend Bullish CHoCH (<EMA50) | 955 | 32.0% | -2.39% | -2.29% | -1.11% | -4.00% | 0.56 | -0.90 | 638 | -3.34% | -1.75% | -2.46% |
| Warning: Bearish CHoCH (Exit Signal) | 3453 | 41.1% | -1.34% | -0.79% | 0.09% | -1.40% | 0.79 | -0.48 | 2028 | -1.24% | -6.30% | -0.45% |
| SMC: Raw Bullish AMD Sweep (Spring) | 3850 | 40.2% | -1.37% | -0.83% | -0.08% | -1.66% | 0.78 | -0.51 | 2582 | -1.27% | -4.77% | -0.64% |
| SMC: Bullish AMD Sweep + Broker Flow | 2127 | 39.2% | -1.35% | -0.94% | -0.03% | -1.85% | 0.76 | -0.53 | 1387 | -1.44% | -5.05% | -0.70% |
| Control: Bullish AMD Sweep + Broker Dump | 883 | 41.2% | -1.54% | -1.05% | -0.25% | -1.51% | 0.71 | -0.62 | 616 | -1.71% | -4.75% | -0.94% |
| SMC: Bullish FVG Pullback Retest | 3219 | 35.8% | -1.02% | -0.95% | -0.71% | -2.75% | 0.78 | -0.47 | 1971 | -2.48% | -2.11% | -0.55% |
| SMC: Raw Bullish Order Block Retest | 3141 | 35.9% | -1.15% | -1.25% | -0.10% | -2.73% | 0.71 | -0.60 | 1868 | -2.56% | -1.87% | -1.11% |
| SMC: Vol+Broker Filtered OB Retest | 880 | 35.9% | -1.05% | -1.50% | -0.74% | -2.96% | 0.68 | -0.67 | 517 | -2.96% | -1.54% | -1.50% |

## 2. Daily Fair Value Gap (FVG) Fill-Rate Study

| Group | Count | Avg Gap% | Touch 20d% | Full Fill 20d% | Touch 40d% | Full Fill 40d% | Touch 60d% | Full Fill 60d% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Bullish FVG — Normal | 12129 | 1.84% | 87.2% | 32.3% | 90.4% | 33.4% | 92.3% | 34.0% |
| Bullish FVG — Circuit/Big Gap | 1609 | 6.46% | 77.9% | 14.8% | 83.3% | 15.8% | 87.0% | 16.6% |
| Bearish FVG — Normal | 10620 | 1.31% | 89.4% | 48.8% | 92.1% | 50.4% | 93.4% | 51.1% |
| Bearish FVG — Circuit/Big Gap | 406 | 9.58% | 72.9% | 20.2% | 79.6% | 21.4% | 80.0% | 21.7% |

## 3. Trade-Level Simulation (8% SL / 20% TP / 20d Max Hold, T+2 Locked)

| Strategy | N | Win% | Avg Net% | Med% | PF | Avg Win% | Avg Loss% | Max Loss% | Avg Hold | Trade Sharpe | OOS N | OOS Avg% | OOS PF | OOS Sharpe | Exits |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Base: EMA+RSI Trend (8/20/20d) | 13263 | 37.1% | -0.62% | -3.45% | 0.86 | 10.19% | -6.99% | -43.85% | 14.1 | -0.42 | 6787 | -2.02% | 0.56 | -1.15 | `SL:5047 TIME:6113 TP:2103` |
| Base: Broker Accum (8/20/20d) | 1242 | 43.2% | 0.41% | -1.00% | 1.13 | 8.22% | -5.54% | -16.81% | 16.1 | 0.00 | 830 | -0.81% | 0.75 | -0.65 | `TIME:786 TP:161 SL:295` |
| SMC: Raw BOS (8/20/20d) | 3746 | 35.5% | -0.78% | -4.66% | 0.84 | 11.28% | -7.41% | -42.93% | 12.9 | -0.47 | 2013 | -2.83% | 0.46 | -1.56 | `SL:1594 TIME:1481 TP:671` |
| SMC: BOS + Broker (8/20/20d) | 1312 | 38.0% | -0.18% | -3.78% | 0.96 | 11.59% | -7.40% | -23.49% | 12.7 | -0.21 | 694 | -2.26% | 0.56 | -1.22 | `TIME:517 TP:259 SL:536` |
| SMC: BOS + Broker + CHoCH Exit | 1312 | 37.4% | -0.17% | -3.99% | 0.96 | 11.73% | -7.27% | -23.49% | 12.3 | -0.21 | 694 | -2.20% | 0.57 | -1.22 | `TIME:414 TP:259 SL:486 CHOCH_EXIT:153` |
| SMC: BOS + Broker + FVG TP | 1312 | 38.6% | -0.19% | -3.71% | 0.96 | 11.28% | -7.41% | -23.49% | 12.4 | -0.22 | 694 | -2.25% | 0.56 | -1.24 | `TIME:494 TP:249 SL:533 FVG_TP:36` |
| SMC: Raw Bullish AMD (8/20/20d) | 4103 | 36.6% | -1.22% | -2.16% | 0.68 | 7.12% | -6.04% | -32.26% | 15.4 | -0.81 | 2835 | -1.52% | 0.59 | -1.03 | `SL:1261 TIME:2528 TP:314` |
| SMC: AMD + Broker Flow (8/20/20d) | 2255 | 36.2% | -1.27% | -2.43% | 0.68 | 7.38% | -6.18% | -24.98% | 15.2 | -0.82 | 1515 | -1.60% | 0.59 | -1.06 | `SL:739 TIME:1343 TP:173` |
| Control: AMD + Broker Dump | 977 | 36.9% | -1.44% | -1.91% | 0.62 | 6.25% | -5.92% | -30.42% | 15.4 | -0.96 | 710 | -1.94% | 0.47 | -1.39 | `TIME:629 TP:66 SL:282` |
| SMC: Bullish FVG Retest (8/20/20d) | 3263 | 33.7% | -1.20% | -3.44% | 0.72 | 9.23% | -6.52% | -36.43% | 15.0 | -0.71 | 2015 | -2.43% | 0.46 | -1.40 | `SL:1161 TIME:1713 TP:389` |
| SMC: Raw Bullish OB (8/20/20d) | 3190 | 34.1% | -1.29% | -3.44% | 0.70 | 8.91% | -6.58% | -43.51% | 15.0 | -0.77 | 1917 | -2.46% | 0.45 | -1.53 | `TP:355 SL:1131 TIME:1704` |
| SMC: Vol+Broker OB (8/20/20d) | 890 | 35.3% | -1.31% | -3.47% | 0.70 | 8.78% | -6.82% | -27.50% | 14.9 | -0.78 | 527 | -2.50% | 0.46 | -1.47 | `TP:104 SL:326 TIME:460` |

## 4. 10-Slot Equal-Weight Portfolio Simulation (Realized Equity Curve)

| Strategy | Full Trades | Full Ret% | Full MaxDD% | Full Sharpe | OOS Trades | OOS Ret% | OOS MaxDD% | OOS Sharpe |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Base: EMA+RSI Trend (8/20/20d) | 616 | -41.87% | 48.38% | -1.26 | 331 | -25.88% | 38.10% | -1.67 |
| Base: Broker Accum (8/20/20d) | 492 | 10.85% | 28.02% | -0.27 | 294 | -14.98% | 32.20% | -1.18 |
| SMC: Raw BOS (8/20/20d) | 536 | -60.81% | 65.87% | -1.87 | 263 | -59.72% | 60.15% | -3.19 |
| SMC: BOS + Broker (8/20/20d) | 521 | -36.81% | 49.57% | -1.28 | 257 | -52.34% | 56.17% | -2.68 |
| SMC: BOS + Broker + CHoCH Exit | 529 | -35.35% | 48.77% | -1.22 | 262 | -51.72% | 55.38% | -2.62 |
| SMC: BOS + Broker + FVG TP | 528 | -35.93% | 50.18% | -1.25 | 263 | -51.09% | 56.55% | -2.62 |
| SMC: Raw Bullish AMD (8/20/20d) | 389 | -76.58% | 76.31% | -2.85 | 285 | -53.99% | 59.53% | -3.49 |
| SMC: AMD + Broker Flow (8/20/20d) | 392 | -73.96% | 73.72% | -2.74 | 281 | -50.24% | 54.90% | -2.97 |
| Control: AMD + Broker Dump | 367 | -49.77% | 48.93% | -2.05 | 229 | -42.20% | 43.92% | -3.15 |
| SMC: Bullish FVG Retest (8/20/20d) | 494 | -57.51% | 60.57% | -1.95 | 270 | -46.58% | 52.50% | -2.80 |
| SMC: Raw Bullish OB (8/20/20d) | 560 | -32.99% | 47.94% | -1.17 | 285 | -34.21% | 40.67% | -2.07 |
| SMC: Vol+Broker OB (8/20/20d) | 442 | -57.14% | 58.61% | -2.05 | 244 | -48.95% | 54.66% | -3.24 |
