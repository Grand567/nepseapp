# 6-Year NEPSE Backtest: 4 Facebook Trading Videos Comparison

- **Dataset:** 278 liquid pure NEPSE equities (`2020-06-01` to `2026-12-23`, 1517 sessions) | **Blind OOS:** `2024-10-01+`
- **Signals Detected:** Video 1/4 Bull Dist+POC: **723** | Video 2 Tight-SL POC: **4193** | Video 3 Gartley 222 Bull: **949** | Video 3 Gartley 222 Bear: **729** | Video 3 Wyckoff Upthrust: **6951** | Video 4 Bear Dist+POC: **1241**

## 1. Pure Pattern Edge (0% Fees, No T+2 Lock)
| Strategy | N | Win% | TP% | SL% | Avg% | Med% | PF | Avg R:R | OOS Win% | OOS Avg% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Baseline: Random Liquid Stock (2.0R, 0-Fee) | 27393 | 41.3% | 30.4% | 49.0% | 0.83% | -4.66% | 1.22 | 2.00 | 39.3% | -0.07% |
| Video 1 & 4 (Bull): Full Distribution + POC Pullback (Struct SL/TP, 0-Fee) | 719 | 39.6% | 31.6% | 48.8% | 0.03% | -3.74% | 1.01 | 1.84 | 30.8% | -2.11% |
| Video 1 & 4 (Bull): Full Distribution + POC Pullback (2.0R, 0-Fee) | 719 | 38.1% | 27.3% | 49.2% | 0.13% | -4.16% | 1.03 | 2.00 | 30.8% | -2.17% |
| Video 2: AMD + POC Retest w/ Tight Wick SL (Struct TP, 0-Fee) | 3687 | 35.2% | 34.0% | 63.4% | -0.14% | -2.14% | 0.95 | 2.32 | 31.3% | -0.64% |
| Video 2: AMD + POC Retest w/ Tight Wick SL (3.7R Video Target, 0-Fee) | 3687 | 26.1% | 22.1% | 72.0% | 0.02% | -2.72% | 1.01 | 3.70 | 22.2% | -1.09% |
| Video 3: Gartley 222 Bullish (SL below X, TP at Thrust High A, 0-Fee) | 795 | 40.3% | 27.8% | 38.4% | -0.44% | -4.00% | 0.92 | 1.52 | 40.1% | -0.92% |
| Video 3: Gartley 222 Bullish (Tight SL below D, TP at High A, 0-Fee) | 838 | 22.6% | 20.3% | 76.4% | -0.69% | -2.71% | 0.78 | 4.44 | 27.9% | 0.04% |
| Video 3: Gartley 222 Bullish (2.0R Target, 0-Fee) | 795 | 39.1% | 19.4% | 38.5% | -0.11% | -4.14% | 0.98 | 2.00 | 38.1% | -1.37% |

## 2. Realistic NEPSE Net Execution (T+1 Open, Fees, CGT, T+2 Lock)
| Strategy | N | Win% | TP% | SL% | Avg Net% | Med% | PF | Hold(d) | Sharpe | OOS N | OOS Win% | OOS Net% | 6Yr Port% | OOS Port% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| NEPSE Baseline: Random Liquid (8% SL / 20% TP / 20d) | 27401 | 37.9% | 14.8% | 37.2% | -0.57% | -2.99% | 0.87 | 14.2 | -0.40 | 12066 | 34.8% | -1.58% | -32.9% | -15.5% |
| Video 1 & 4 (Bull): Full Dist + POC Pullback (Struct SL/TP) | 719 | 38.7% | 31.7% | 48.4% | -1.25% | -4.77% | 0.75 | 16.2 | -0.65 | 360 | 30.0% | -3.11% | -56.2% | -56.2% |
| Video 1 & 4 (Bull): Full Dist + POC Pullback (8/20/20d Swing) | 722 | 31.9% | 13.6% | 40.0% | -1.56% | -4.72% | 0.68 | 13.9 | -0.84 | 363 | 26.7% | -3.08% | -42.5% | -54.3% |
| Video 2: AMD + POC w/ Tight Wick SL (Struct TP) | 3687 | 35.4% | 34.5% | 62.8% | -1.28% | -3.22% | 0.62 | 5.5 | -1.54 | 1827 | 31.5% | -1.73% | -97.5% | -81.8% |
| Video 2: AMD + POC w/ Tight Wick SL (3.7R Target) | 3687 | 27.1% | 23.4% | 70.6% | -1.09% | -3.76% | 0.71 | 8.7 | -0.87 | 1827 | 22.7% | -2.13% | -89.3% | -76.5% |
| Video 3: Gartley 222 Bullish (SL < X, TP = High A) | 795 | 38.2% | 27.9% | 38.2% | -1.75% | -4.91% | 0.71 | 24.5 | -0.64 | 362 | 37.0% | -2.15% | -36.6% | -26.6% |
| Video 3: Gartley 222 Bullish (Tight SL < D, TP = High A) | 838 | 23.4% | 21.4% | 75.2% | -1.76% | -3.77% | 0.55 | 7.5 | -1.54 | 326 | 28.2% | -1.07% | -81.5% | -28.4% |
| Video 3: Gartley 222 Bullish (8% SL / 20% TP / 20d Swing) | 948 | 32.3% | 10.3% | 45.4% | -1.91% | -5.37% | 0.61 | 13.8 | -1.05 | 381 | 33.6% | -1.70% | -73.2% | -27.5% |
| Video 3: Gartley 222 Bullish + Uptrend (>EMA50) | 461 | 39.9% | 29.7% | 31.9% | -1.14% | -4.21% | 0.81 | 26.1 | -0.44 | 185 | 34.1% | -2.99% | -19.6% | -28.0% |
| Video 3: Gartley 222 Bullish + NEPSE Bull Regime | 129 | 27.1% | 22.5% | 37.2% | -2.99% | -7.76% | 0.59 | 27.4 | -0.81 | 17 | 5.9% | -5.02% | -12.0% | -8.5% |
| Video 3: Gartley 222 Bullish + Broker Accum (2023+) | 226 | 40.3% | 31.0% | 37.2% | -1.67% | -4.87% | 0.70 | 23.6 | -0.67 | 142 | 41.5% | -1.83% | -39.9% | -31.2% |

## 3. Bearish / Short Side (0% Fee Theoretical Short)
| Strategy | N | Win% | TP% | SL% | Avg% | PF | OOS Win% | OOS Avg% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Video 3: Gartley 222 Bearish Short (SL > X, TP = Low A, 0-Fee) | 663 | 44.0% | 16.6% | 47.2% | -1.49% | 0.73 | 49.4% | -0.43% |
| Video 3: Wyckoff Upthrust Short (SL > Wick, 2.0R, 0-Fee) | 6495 | 35.3% | 28.1% | 63.2% | -0.72% | 0.78 | 38.6% | -0.19% |
| Video 4 (Bear): Full Bear Dist + POC Pullback Short (Struct, 0-Fee) | 1227 | 43.9% | 20.0% | 49.0% | -0.52% | 0.87 | 46.1% | -0.43% |

## 4. Bearish Pattern as NEPSE Exit / Avoid Warning (Forward Long Net Returns)
| Warning Signal | N | 5d Avg% | 10d Avg% | 20d Avg% | 20d Win% |
|---|---:|---:|---:|---:|---:|
| Baseline: All Liquid Stocks (Long Forward) | 26932 | -0.82% | -0.58% | -0.01% | 41.7% |
| Video 3: Bearish Gartley 222 (Long Holder Forward) | 721 | 0.11% | 0.28% | 0.68% | 42.2% |
| Video 3: Wyckoff Upthrust (Long Holder Forward) | 6883 | -0.56% | -0.17% | 0.56% | 41.1% |
| Video 4: Bearish Dist + POC Pullback (Long Holder Forward) | 1213 | -1.49% | -1.56% | -0.53% | 43.9% |