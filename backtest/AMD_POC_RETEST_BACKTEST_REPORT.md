# Backtest Report: Accumulation → Manipulation → FRVP POC Retest Strategy

- **Source Reel:** Arthur Feyman — *"The Easiest Way to Find High-Probability Entries"* (`https://www.facebook.com/share/r/1BFxwkxPxR/`)
- **Claimed Win Rate in Reel Promo:** `90%` (Gold / Forex Telegram CTA)
- **Dataset:** 278 corporate-action-adjusted pure NEPSE equities (avg 20d turnover ≥ NPR 15 Lakhs)
- **Full Backtest Window:** `2020-06-01` to `2026-12-23` (1517 trading sessions, 6+ years covering bull, bear, and sideways cycles)
- **Blind OOS Split:** `2024-10-01` onwards
- **Detected Setups:** **4361** strictly causal Bullish AMD+POC Retests, **4588** Bearish AMD+POC Retests
- **Methodology:** 24-bin Fixed Range Volume Profile across 10/15/20-day accumulation box (3–20% range, low drift), downward sweep below box low, close back above POC, then pullback retest & hold at POC. Zero look-ahead bias.

## 1. Raw Chart Pattern Win Rate (0% Fees, No T+2 Lock — Pure Pattern Edge Test)

| Variant | N | Win% | TP% | SL% | Avg% | Med% | PF | Avg Win% | Avg Loss% | Avg R:R | Avg Risk% | OOS Win% | OOS Avg% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Reel Exact: Structure SL + Nearest Swing High TP (Next Open, 0-Fee) | 4263 | 44.0% | 37.8% | 44.5% | 0.39% | -2.27% | 1.11 | 8.85% | -6.26% | 1.63 | 6.88% | 41.7% | -0.18% |
| Reel Exact: Structure SL + Nearest Swing High TP (Causal Limit @ POC, 0-Fee) | 3602 | 43.5% | 39.6% | 50.6% | 0.20% | -2.38% | 1.07 | 7.59% | -5.48% | 1.69 | 5.53% | 45.1% | 0.31% |
| Reel Video R:R (2.6R): SL below Manip Low, TP = 2.6R (0-Fee) | 4263 | 39.0% | 26.8% | 51.3% | 0.93% | -3.28% | 1.24 | 12.35% | -6.38% | 2.60 | 6.88% | 35.4% | -0.45% |
| Reel Modified (2.0R): SL below Manip Low, TP = 2.0R (0-Fee) | 4263 | 41.3% | 32.2% | 48.2% | 0.57% | -2.93% | 1.15 | 10.46% | -6.39% | 2.00 | 6.88% | 38.7% | -0.37% |
| Reel Modified (1.5R): SL below Manip Low, TP = 1.5R (0-Fee) | 4263 | 44.9% | 38.9% | 43.7% | 0.39% | -2.17% | 1.11 | 8.65% | -6.35% | 1.50 | 6.88% | 43.2% | -0.18% |
| Reel Modified (1.0R): SL below Manip Low, TP = 1.0R (0-Fee) | 4263 | 52.7% | 49.7% | 38.7% | 0.30% | 2.00% | 1.09 | 6.49% | -6.61% | 1.00 | 6.88% | 52.4% | 0.07% |
| Random Liquid Baseline: 2.6R (6% SL / 15.6% TP, 0-Fee) | 27393 | 37.6% | 25.9% | 54.9% | 0.94% | -4.77% | 1.24 | 13.02% | -6.34% | 2.60 | 6.55% | 35.6% | -0.28% |
| Random Liquid Baseline: 1.5R (6% SL / 9.0% TP, 0-Fee) | 27393 | 45.2% | 38.8% | 46.5% | 0.60% | -2.59% | 1.18 | 8.90% | -6.24% | 1.50 | 6.55% | 44.0% | 0.17% |
| Random Liquid Baseline: 1.0R (6% SL / 6.0% TP, 0-Fee) | 27393 | 53.1% | 50.3% | 41.0% | 0.48% | 3.86% | 1.16 | 6.58% | -6.42% | 1.00 | 6.55% | 52.8% | 0.35% |

## 2. Realistic NEPSE Execution (T+1 Open + 0.15% Slippage + SEBON/DP/CGT + T+2 Lock + Circuit Guards)

| Strategy / Filter | N | Win% | TP% | SL% | Avg Net% | Med% | PF | Avg Win% | Avg Loss% | Hold(d) | Sharpe | OOS N | OOS Win% | OOS Net% | OOS PF |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| NEPSE Baseline: Random Liquid (8% SL / 20% TP / 20d) | 27401 | 37.9% | 14.8% | 37.2% | -0.57% | -2.99% | 0.87 | 9.79% | -6.89% | 14.2 | -0.40 | 12066 | 34.8% | -1.58% | 0.61 |
| NEPSE Reel Exact: Structure SL + Nearest Swing High TP | 4263 | 42.4% | 37.6% | 44.6% | -0.84% | -3.26% | 0.79 | 7.58% | -7.04% | 13.1 | -0.61 | 2135 | 39.9% | -1.36% | 0.66 |
| NEPSE Reel Video 2.6R: Structure SL + 2.6R TP | 4263 | 37.6% | 26.9% | 51.1% | -0.40% | -4.26% | 0.91 | 10.84% | -7.17% | 18.6 | -0.31 | 2135 | 33.3% | -1.66% | 0.63 |
| NEPSE Reel 2.0R: Structure SL + 2.0R TP | 4263 | 39.6% | 32.1% | 48.1% | -0.71% | -3.93% | 0.84 | 9.10% | -7.15% | 15.7 | -0.47 | 2135 | 36.5% | -1.56% | 0.63 |
| NEPSE Reel 1.5R: Structure SL + 1.5R TP | 4263 | 43.2% | 38.6% | 44.0% | -0.85% | -3.22% | 0.79 | 7.40% | -7.12% | 12.9 | -0.61 | 2135 | 41.2% | -1.37% | 0.65 |
| NEPSE Reel Standard Swing (8% SL / 20% TP / 20d) | 4352 | 39.4% | 13.7% | 33.0% | -0.32% | -2.37% | 0.92 | 9.28% | -6.55% | 15.0 | -0.30 | 2187 | 37.0% | -1.27% | 0.67 |
| Filter: Reel + Bullish Retest Candle (Close >= Open) | 2271 | 42.4% | 36.7% | 42.8% | -0.81% | -3.19% | 0.81 | 7.93% | -7.25% | 13.9 | -0.56 | 1182 | 38.5% | -1.57% | 0.63 |
| Filter: Reel + Stock Uptrend (Close > EMA50) | 2468 | 43.6% | 37.8% | 42.4% | -0.64% | -3.32% | 0.85 | 8.32% | -7.55% | 13.9 | -0.46 | 1092 | 40.1% | -1.57% | 0.65 |
| Filter: Reel + NEPSE Bull Market Regime | 728 | 40.0% | 36.0% | 47.8% | -0.89% | -4.74% | 0.81 | 9.66% | -7.91% | 12.8 | -0.51 | 151 | 21.2% | -4.47% | 0.30 |
| Filter: Reel + Stock > EMA50 + Bull Market + Bull Candle | 310 | 42.6% | 36.8% | 42.3% | -0.56% | -4.14% | 0.88 | 10.11% | -8.48% | 14.6 | -0.33 | 54 | 16.7% | -5.81% | 0.19 |
| Filter: Reel + High Volume Retest (RVOL >= 1.2) | 1723 | 42.5% | 36.4% | 41.1% | -0.95% | -3.19% | 0.79 | 8.22% | -7.74% | 14.7 | -0.61 | 835 | 37.6% | -1.92% | 0.58 |
| Filter: Reel + NEPSE Broker Accum (2023+ Floorsheet) | 1415 | 42.4% | 38.0% | 45.7% | -1.05% | -3.24% | 0.74 | 6.94% | -6.93% | 12.6 | -0.77 | 890 | 41.5% | -1.28% | 0.68 |
| Filter: Reel + Broker Accum + Bull Regime (2023+) | 152 | 32.9% | 28.9% | 55.3% | -1.98% | -5.83% | 0.63 | 10.35% | -8.02% | 13.8 | -0.98 | 41 | 24.4% | -3.80% | 0.36 |
| Filter: Reel + NEPSE Bear Market Regime (Control) | 3535 | 42.9% | 38.0% | 43.9% | -0.83% | -3.01% | 0.79 | 7.19% | -6.86% | 13.1 | -0.64 | 1984 | 41.3% | -1.12% | 0.71 |

## 3. Fixed-Horizon Event Study (Forward Net Returns After Entry)

| Group | N (20d) | 5d Win% | 5d Avg% | 10d Win% | 10d Avg% | 20d Win% (Net) | 20d Avg (Net) | 20d Win% (Gross) | 40d Avg% | Bull 20d% | Bear 20d% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Baseline: All Liquid Stocks (10d sample) | 26932 | 37.9% | -0.82% | 39.5% | -0.58% | 41.7% | -0.01% | 45.9% | 1.16% | -0.22% | 0.05% |
| Reel Bullish AMD+POC Retest (Raw) | 4240 | 36.4% | -0.96% | 39.3% | -0.61% | 41.7% | -0.02% | 46.1% | 1.66% | -0.32% | 0.04% |
| Reel Bullish AMD+POC + >EMA50 + Bull Market | 634 | 36.8% | -0.51% | 35.5% | -0.46% | 35.6% | -0.46% | 39.1% | 1.59% | -0.46% | 0.00% |
| Reel Bullish AMD+POC + Broker Accum (2023+) | 1393 | 37.8% | -0.94% | 40.3% | -0.80% | 42.0% | -0.48% | 46.3% | 0.21% | -2.60% | -0.22% |
| Reel Bearish AMD+POC (Long Holder Forward Return) | 4483 | 34.0% | -1.10% | 37.5% | -0.83% | 40.4% | -0.50% | 45.9% | 1.14% | -1.88% | -0.28% |

## 4. Bearish AMD+POC Setup (Theoretical Short-Side Win Rate, 0% Fees)

| Variant | N | Win% | TP% | SL% | Avg% | Med% | PF | OOS Win% | OOS Avg% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Bearish AMD+POC Short: Structure SL + Nearest Swing Low (0-Fee) | 4427 | 44.9% | 21.8% | 46.6% | -0.44% | -2.26% | 0.89 | 48.1% | -0.09% |
| Bearish AMD+POC Short: 2.6R Target (0-Fee) | 4427 | 39.7% | 9.4% | 54.2% | -0.62% | -4.11% | 0.86 | 43.5% | -0.30% |
| Bearish AMD+POC Short: 1.5R Target (0-Fee) | 4427 | 45.0% | 22.0% | 46.5% | -0.46% | -2.30% | 0.88 | 47.9% | -0.13% |
| Bearish AMD+POC Short: 1.0R Target (0-Fee) | 4427 | 50.4% | 37.3% | 42.3% | -0.32% | 0.26% | 0.91 | 53.0% | 0.13% |

## 5. Year-by-Year Stability (NEPSE Reel Exact Structure SL/TP)

| Year | N | Win% | TP% | SL% | Avg Net% | Med% | PF |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2020 | 165 | 70.3% | 63.6% | 21.8% | 4.34% | 5.60% | 3.34 |
| 2021 | 308 | 47.1% | 43.5% | 39.9% | 0.67% | -1.44% | 1.16 |
| 2022 | 398 | 33.7% | 29.4% | 54.3% | -2.42% | -5.41% | 0.56 |
| 2023 | 594 | 31.5% | 28.6% | 60.6% | -2.76% | -5.50% | 0.45 |
| 2024 | 894 | 55.8% | 49.9% | 33.0% | 1.40% | 3.34% | 1.45 |
| 2025 | 915 | 45.7% | 39.9% | 38.8% | -0.61% | -2.38% | 0.83 |
| 2026 | 989 | 31.2% | 27.0% | 52.2% | -2.62% | -4.29% | 0.42 |

## 6. 10-Slot Equal-Weight Portfolio Simulation (Rs. 20 Lakhs Starting Capital)

| Strategy | 6Yr Trades | 6Yr Ret% | 6Yr MaxDD% | 6Yr Sharpe | 2023+ Ret% | OOS (2024-10+) Trades | OOS Ret% | OOS MaxDD% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| NEPSE Baseline: Random Liquid (8% SL / 20% TP / 20d) | 1156 | -32.9% | 64.9% | -0.75 | -44.4% | 340 | -15.5% | 33.3% |
| NEPSE Reel Exact: Structure SL + Nearest Swing High TP | 868 | -60.3% | 75.4% | -1.31 | -52.9% | 334 | -48.1% | 52.2% |
| NEPSE Reel Video 2.6R: Structure SL + 2.6R TP | 707 | -58.9% | 76.9% | -1.65 | -61.3% | 250 | -53.1% | 56.9% |
| NEPSE Reel 1.5R: Structure SL + 1.5R TP | 907 | -62.1% | 77.0% | -1.37 | -55.8% | 356 | -45.7% | 52.8% |
| Filter: Reel + NEPSE Bull Market Regime | 346 | -10.9% | 37.2% | -0.82 | -22.3% | 56 | -19.9% | 21.2% |
| Filter: Reel + Stock > EMA50 + Bull Market + Bull Candle | 217 | -13.3% | 36.7% | -1.18 | -31.1% | 44 | -22.9% | 24.0% |
| Filter: Reel + NEPSE Broker Accum (2023+ Floorsheet) | 494 | -48.3% | 49.8% | -1.64 | -48.3% | 306 | -39.5% | 44.8% |
